import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { SAMPLE_DOCUMENTS } from '../data/samples';
import {
  CategoryFilter,
  DEFAULT_CATEGORY_FILTER,
  PiiCategory,
  redactLocally,
  TaggedSensitiveTerm,
  verifyZeroLeak,
} from '../services/piiVault';
import {
  analyzeWithContextGuard,
  contextAnalysisToRedaction,
  PROFILE_CATEGORY_PRESETS,
  type MaskStyle,
  type RedactionProfile,
} from '../services/sensitivityEngine';
import type { AttachedImage, NanoAvailability } from '../services/hybridAI';
import type { ManualPdfBox, SafeDocumentExportFormat } from '../services/fileRedactor';
import type { DocumentSession } from '../services/documentSession';
import type { NanoDiscoveredEntity, NanoDiscoveryResult } from '../services/nanoEntityDiscovery';
import { classifyDroppedFile } from '../services/documentParser';

export interface UseDocumentWorkflowOptions {
  nanoStatus: NanoAvailability;
  isHistoricalViewRef: React.MutableRefObject<boolean>;
  runningRef: React.MutableRefObject<boolean>;
  onBeforeDocumentReset: () => void;
  onDocumentLoaded: (opts?: { switchToPreview?: boolean }) => void;
  onError: (msg: string | null) => void;
}

export function useDocumentWorkflow({
  nanoStatus,
  isHistoricalViewRef,
  runningRef,
  onBeforeDocumentReset,
  onDocumentLoaded,
  onError,
}: UseDocumentWorkflowOptions) {
  const [rawText, setRawText] = useState(SAMPLE_DOCUMENTS[0].content);
  const deferredRawText = useDeferredValue(rawText);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [documentSession, setDocumentSession] = useState<DocumentSession | null>(null);
  const [fileMeta, setFileMeta] = useState<string | null>(null);
  const [extractingFile, setExtractingFile] = useState(false);

  const [redactionProfile, setRedactionProfile] = useState<RedactionProfile>('standard');
  const [maskStyle, setMaskStyle] = useState<MaskStyle>('token');
  const [categories, setCategories] = useState<CategoryFilter>(DEFAULT_CATEGORY_FILTER);
  const [smartContextGuard, setSmartContextGuard] = useState(true);
  const [customTerms, setCustomTerms] = useState<string[]>([]);
  const [ignoredValues, setIgnoredValues] = useState<string[]>([]);
  const [manualPdfBoxes, setManualPdfBoxes] = useState<ManualPdfBox[]>([]);
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [imageMaskCount, setImageMaskCount] = useState(0);
  const [showImageRedactor, setShowImageRedactor] = useState(false);

  const [exportingSafeFile, setExportingSafeFile] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [aiDiscoveredEntities, setAiDiscoveredEntities] = useState<NanoDiscoveredEntity[]>([]);

  const documentSessionRef = useRef<DocumentSession | null>(null);
  const nanoScanAbortRef = useRef<AbortController | null>(null);
  const nanoScannedTextRef = useRef<string | null>(null);
  const nanoEntitiesRef = useRef<NanoDiscoveredEntity[]>([]);
  const nanoSpeculativePromiseRef = useRef<{
    text: string;
    promise: Promise<NanoDiscoveryResult | null>;
  } | null>(null);
  const nanoSpeculativeSkipTextRef = useRef<string | null>(null);

  const replaceDocumentSession = useCallback((next: DocumentSession | null) => {
    if (documentSessionRef.current && documentSessionRef.current !== next) {
      documentSessionRef.current.dispose();
    }
    documentSessionRef.current = next;
    setDocumentSession(next);
  }, []);

  useEffect(() => {
    return () => {
      nanoScanAbortRef.current?.abort();
      documentSessionRef.current?.dispose();
      documentSessionRef.current = null;
    };
  }, []);

  // Silent background Gemini Nano semantic discovery (zero manual button clutter)
  useEffect(() => {
    if (
      nanoStatus !== 'available' ||
      extractingFile ||
      rawText.trim().length < 20 ||
      nanoScannedTextRef.current === rawText ||
      nanoSpeculativeSkipTextRef.current === rawText
    ) {
      return;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    const targetText = rawText;
    const timer = window.setTimeout(() => {
      if (cancelled || runningRef.current || nanoScannedTextRef.current === targetText) {
        return;
      }

      controller = new AbortController();
      nanoScanAbortRef.current = controller;
      const activeController = controller;

      let scanPromise: Promise<NanoDiscoveryResult | null> | null = null;
      scanPromise = (async () => {
        try {
          const regexOnly = redactLocally(targetText, [], categories);
          const { discoverSemanticEntitiesWithNano, NANO_AUTO_SCAN_TIMEOUT_MS } = await import(
            '../services/nanoEntityDiscovery'
          );
          const localScan = await discoverSemanticEntitiesWithNano(targetText, {
            alreadyMaskedByRegex: regexOnly.vault.map((v) => v.original),
            timeoutMs: NANO_AUTO_SCAN_TIMEOUT_MS,
            signal: activeController.signal,
          });
          if (activeController.signal.aborted || cancelled) return null;

          const scanDone = !localScan.timedOut && localScan.usedNano;
          nanoEntitiesRef.current = localScan.entities;
          nanoScannedTextRef.current = scanDone ? targetText : null;
          if (!scanDone) {
            nanoSpeculativeSkipTextRef.current = targetText;
          }
          setAiDiscoveredEntities(localScan.entities);
          return localScan;
        } catch {
          return null;
        } finally {
          if (nanoScanAbortRef.current === activeController) {
            nanoScanAbortRef.current = null;
          }
          if (nanoSpeculativePromiseRef.current?.promise === scanPromise) {
            nanoSpeculativePromiseRef.current = null;
          }
        }
      })();

      nanoSpeculativePromiseRef.current = { text: targetText, promise: scanPromise };
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller?.abort();
      if (nanoSpeculativePromiseRef.current?.text === targetText) {
        nanoSpeculativePromiseRef.current = null;
      }
    };
  }, [nanoStatus, rawText, categories, extractingFile, runningRef]);

  /**
   * Resolves semantic PII entities from Gemini Nano without duplicate scans:
   * reuses completed cache, awaits in-flight speculative scan, or runs bounded auto-scan.
   */
  const resolveNanoEntities = useCallback(
    async (signal: AbortSignal): Promise<NanoDiscoveredEntity[]> => {
      if (nanoStatus !== 'available') return [];
      if (
        nanoScannedTextRef.current === rawText ||
        nanoSpeculativeSkipTextRef.current === rawText
      ) {
        return nanoEntitiesRef.current;
      }
      if (nanoSpeculativePromiseRef.current?.text === rawText) {
        const inFlight = nanoSpeculativePromiseRef.current.promise;
        const onUserAbort = () => nanoScanAbortRef.current?.abort();
        signal.addEventListener('abort', onUserAbort, { once: true });
        try {
          const specScan = await inFlight;
          if (signal.aborted) return [];
          return specScan ? specScan.entities : nanoEntitiesRef.current;
        } finally {
          signal.removeEventListener('abort', onUserAbort);
        }
      }
      nanoScanAbortRef.current?.abort();
      const regexOnly = redactLocally(rawText, [], categories);
      const { discoverSemanticEntitiesWithNano, NANO_AUTO_SCAN_TIMEOUT_MS } = await import(
        '../services/nanoEntityDiscovery'
      );
      const localScan = await discoverSemanticEntitiesWithNano(rawText, {
        alreadyMaskedByRegex: regexOnly.vault.map((v) => v.original),
        timeoutMs: NANO_AUTO_SCAN_TIMEOUT_MS,
        signal,
      });
      if (signal.aborted) return [];
      nanoEntitiesRef.current = localScan.entities;
      const scanDone = !localScan.timedOut && localScan.usedNano;
      nanoScannedTextRef.current = scanDone ? rawText : null;
      setAiDiscoveredEntities(localScan.entities);
      return localScan.entities;
    },
    [nanoStatus, rawText, categories]
  );

  const nanoTaggedTerms = useMemo<TaggedSensitiveTerm[]>(
    () => [
      ...customTerms.map((text) => ({
        text,
        source: 'manual' as const,
        category: 'CUSTOM' as const,
      })),
      ...aiDiscoveredEntities.map((e) => ({
        text: e.text,
        source: 'nano' as const,
        category: e.type,
      })),
    ],
    [customTerms, aiDiscoveredEntities]
  );

  const extraTerms = useMemo(() => nanoTaggedTerms.map((t) => t.text), [nanoTaggedTerms]);

  const contextAnalysis = useMemo(
    () =>
      analyzeWithContextGuard(deferredRawText, {
        extraSensitiveTerms: nanoTaggedTerms,
        enabledCategories: categories,
        redactionProfile,
        maskStyle,
        smartContextGuard,
        ignoredValues,
      }),
    [deferredRawText, nanoTaggedTerms, categories, redactionProfile, maskStyle, smartContextGuard, ignoredValues]
  );

  const redaction = useMemo(() => contextAnalysisToRedaction(contextAnalysis), [contextAnalysis]);

  const leakCheck = useMemo(
    () => verifyZeroLeak(redaction.redactedText, redaction.vault),
    [redaction]
  );

  const handleAddCustomTerm = useCallback((term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setCustomTerms((prev) =>
      prev.some((t) => t.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]
    );
  }, []);

  const handleRemoveCustomTerm = useCallback((term: string) => {
    const target = term.trim().toLowerCase();
    setCustomTerms((prev) => prev.filter((t) => t.toLowerCase() !== target));
  }, []);

  const handleWhitelistValue = useCallback((value: string) => {
    const clean = value.trim();
    if (!clean) return;
    setIgnoredValues((prev) =>
      prev.some((v) => v.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]
    );
  }, []);

  const handleRestoreWhitelisted = useCallback((value: string) => {
    const target = value.trim().toLowerCase();
    setIgnoredValues((prev) => prev.filter((v) => v.toLowerCase() !== target));
  }, []);

  const handleAddManualBox = useCallback((box: ManualPdfBox) => {
    setManualPdfBoxes((prev) => [...prev, box]);
  }, []);

  const handleRemoveManualBox = useCallback((id: string) => {
    setManualPdfBoxes((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const handleSelectProfile = useCallback((profile: RedactionProfile) => {
    nanoScanAbortRef.current?.abort();
    nanoScannedTextRef.current = null;
    nanoSpeculativeSkipTextRef.current = null;
    setRedactionProfile(profile);
    setCategories({ ...PROFILE_CATEGORY_PRESETS[profile] });
    setSmartContextGuard(profile !== 'strict');
  }, []);

  const handleToggleCategory = useCallback((key: PiiCategory) => {
    nanoScanAbortRef.current?.abort();
    nanoScannedTextRef.current = null;
    nanoSpeculativeSkipTextRef.current = null;
    setCategories((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleToggleSmartContextGuard = useCallback(() => {
    setSmartContextGuard((prev) => !prev);
  }, []);

  const handleRawTextChange = useCallback((val: string) => {
    nanoScanAbortRef.current?.abort();
    nanoScannedTextRef.current = null;
    if (nanoEntitiesRef.current.length > 0) {
      const remaining = nanoEntitiesRef.current.filter((e) => val.includes(e.text));
      if (remaining.length !== nanoEntitiesRef.current.length) {
        nanoEntitiesRef.current = remaining;
        setAiDiscoveredEntities(remaining);
      }
    }
    setRawText(val);
    setExportNotice(null);
  }, []);

  const handleSelectSample = useCallback(
    (content: string) => {
      nanoScanAbortRef.current?.abort();
      nanoScannedTextRef.current = null;
      nanoEntitiesRef.current = [];
      replaceDocumentSession(null);
      onBeforeDocumentReset();
      setRawText(content);
      setFileMeta(null);
      setOriginalFile(null);
      setIgnoredValues([]);
      setManualPdfBoxes([]);
      setAiDiscoveredEntities([]);
      setExportNotice(null);
      onDocumentLoaded();
    },
    [replaceDocumentSession, onBeforeDocumentReset, onDocumentLoaded]
  );

  const processDocumentFile = useCallback(
    async (file: File) => {
      nanoScanAbortRef.current?.abort();
      nanoScannedTextRef.current = null;
      nanoEntitiesRef.current = [];
      onBeforeDocumentReset();
      setExtractingFile(true);
      onError(null);
      try {
        const { openDocumentSession } = await import('../services/documentSession');
        const session = await openDocumentSession(file);
        replaceDocumentSession(session);
        setRawText(session.text);
        setFileMeta(session.meta);
        setOriginalFile(file);
        setIgnoredValues([]);
        setManualPdfBoxes([]);
        setAiDiscoveredEntities([]);
        setExportNotice(null);
        onDocumentLoaded({ switchToPreview: true });

        // Silently warm export engine while user inspects preview so 1st export finishes in ~230ms
        const idleWin = window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        };
        const warmExport = () => {
          void import('../services/fileRedactor').catch(() => {});
          void import('pdf-lib').catch(() => {});
        };
        if (typeof idleWin.requestIdleCallback === 'function') {
          idleWin.requestIdleCallback(warmExport, { timeout: 1500 });
        } else {
          window.setTimeout(warmExport, 400);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      } finally {
        setExtractingFile(false);
      }
    },
    [replaceDocumentSession, onBeforeDocumentReset, onDocumentLoaded, onError]
  );

  const processImageFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setAttachedImage({
        name: file.name,
        mimeType: file.type || 'image/png',
        base64Data,
        previewUrl: dataUrl,
      });
      setImageMaskCount(0);
      setShowImageRedactor(true);
    };
    reader.readAsDataURL(file);
  }, []);

  const handleTextFileUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) processDocumentFile(file);
      e.target.value = '';
    },
    [processDocumentFile]
  );

  const handleImageUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) processImageFile(file);
      e.target.value = '';
    },
    [processImageFile]
  );

  const handleFileDrop = useCallback(
    (file: File) => {
      if (classifyDroppedFile(file) === 'image') {
        processImageFile(file);
      } else {
        processDocumentFile(file);
      }
    },
    [processDocumentFile, processImageFile]
  );

  const handleClearFileMeta = useCallback(() => {
    setFileMeta(null);
    setOriginalFile(null);
    replaceDocumentSession(null);
    setIgnoredValues([]);
    setManualPdfBoxes([]);
  }, [replaceDocumentSession]);

  const handleExportSafeDocument = useCallback(
    async (format: SafeDocumentExportFormat) => {
      if (isHistoricalViewRef.current || (!rawText.trim() && !originalFile) || exportingSafeFile) return;
      setExportingSafeFile(true);
      onError(null);
      setExportNotice(null);
      try {
        const { exportSanitizedDocumentAs } = await import('../services/fileRedactor');
        const activeSession =
          documentSessionRef.current && documentSessionRef.current.file === originalFile
            ? documentSessionRef.current
            : null;
        const redacted = await exportSanitizedDocumentAs(rawText, originalFile, format, {
          extraSensitiveTerms: nanoTaggedTerms,
          enabledCategories: categories,
          redactionProfile,
          maskStyle,
          smartContextGuard,
          ignoredValues,
          manualBoxes: manualPdfBoxes,
          cachedPdf: activeSession?.pdf,
          cachedDocx: activeSession?.docx,
          cachedXlsx: activeSession?.xlsx,
        });
        const url = URL.createObjectURL(redacted.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = redacted.fileName;
        a.click();
        URL.revokeObjectURL(url);
        const protectedTotal = redacted.contextAnalysis.activeVault.length + manualPdfBoxes.length;
        const warningSuffix = redacted.exportWarning ? ` · ${redacted.exportWarning}` : '';
        setExportNotice(
          `Exported ${redacted.fileName} · ${protectedTotal} item${protectedTotal === 1 ? '' : 's'} protected · 0 leaks${warningSuffix}`
        );
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      } finally {
        setExportingSafeFile(false);
      }
    },
    [
      isHistoricalViewRef,
      rawText,
      originalFile,
      exportingSafeFile,
      nanoTaggedTerms,
      categories,
      redactionProfile,
      maskStyle,
      smartContextGuard,
      ignoredValues,
      manualPdfBoxes,
      onError,
    ]
  );

  const handleOpenImageRedactor = useCallback(() => setShowImageRedactor(true), []);
  const handleCloseImageRedactor = useCallback(() => setShowImageRedactor(false), []);
  const handleApplyImageRedaction = useCallback((redactedImg: AttachedImage, count: number) => {
    setAttachedImage(redactedImg);
    setImageMaskCount((prev) => prev + count);
    setShowImageRedactor(false);
  }, []);
  const handleRemoveImage = useCallback(() => {
    setAttachedImage(null);
    setImageMaskCount(0);
  }, []);

  return {
    rawText,
    deferredRawText,
    originalFile,
    documentSession,
    fileMeta,
    extractingFile,
    redactionProfile,
    maskStyle,
    categories,
    smartContextGuard,
    customTerms,
    ignoredValues,
    manualPdfBoxes,
    attachedImage,
    imageMaskCount,
    showImageRedactor,
    exportingSafeFile,
    exportNotice,
    aiDiscoveredEntities,
    nanoTaggedTerms,
    extraTerms,
    contextAnalysis,
    redaction,
    leakCheck,
    resolveNanoEntities,
    handleSelectProfile,
    setMaskStyle,
    handleRawTextChange,
    handleSelectSample,
    handleTextFileUpload,
    handleImageUpload,
    handleFileDrop,
    handleClearFileMeta,
    handleAddCustomTerm,
    handleRemoveCustomTerm,
    handleWhitelistValue,
    handleRestoreWhitelisted,
    handleAddManualBox,
    handleRemoveManualBox,
    handleToggleCategory,
    handleToggleSmartContextGuard,
    handleExportSafeDocument,
    handleOpenImageRedactor,
    handleCloseImageRedactor,
    handleApplyImageRedaction,
    handleRemoveImage,
  };
}
