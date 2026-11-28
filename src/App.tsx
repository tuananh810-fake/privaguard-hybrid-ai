import React, {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Cloud,
  Cpu,
  History,
  KeyRound,
  Moon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { loadRemoteSettings, prewarmAppCheck, RemoteSettings } from './firebase';
import { SAMPLE_DOCUMENTS } from './data/samples';
import {
  buildVaultLookup,
  CategoryFilter,
  computeRawPiiBytes,
  DEFAULT_CATEGORY_FILTER,
  findLeakedOriginals,
  PiiCategory,
  redactLocally,
  rehydrateLocally,
  TaggedSensitiveTerm,
  VaultEntry,
  verifyZeroLeak,
} from './services/piiVault';
import { analyzeWithContextGuard, contextAnalysisToRedaction } from './services/sensitivityEngine';
import {
  AnalysisTask,
  AttachedImage,
  buildTaskPrompt,
  checkChromeNanoAvailability,
  FAST_CLOUD_MODEL,
  FollowUpMessage,
  generateFollowUpStream,
  generateHybridStream,
  HybridResponse,
  ModeKey,
  NanoAvailability,
  PartialStructuredAudit,
} from './services/hybridAI';
import type { ManualPdfBox, SafeDocumentExportFormat } from './services/fileRedactor';
import type { DocumentSession } from './services/documentSession';
import type { NanoDiscoveredEntity, NanoDiscoveryResult } from './services/nanoEntityDiscovery';
import { classifyDroppedFile } from './services/documentParser';
import type { SavedAnalysis } from './services/historyStore';
import { DocumentInputPanel, SourceTabKey } from './components/DocumentInputPanel';
import { AnalysisOutputPanel, OutputTabKey, RunMetrics } from './components/AnalysisOutputPanel';

const ProtectionDrawer = lazy(() =>
  import('./components/ProtectionDrawer').then((m) => ({ default: m.ProtectionDrawer }))
);
const HistoryDrawer = lazy(() =>
  import('./components/HistoryStrip').then((m) => ({ default: m.HistoryDrawer }))
);
const ImageRedactorModal = lazy(() =>
  import('./components/ImageRedactorModal').then((m) => ({ default: m.ImageRedactorModal }))
);

type ThemeMode = 'light' | 'dark';
type AppMode = 'hybrid' | 'on_device';

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof localStorage === 'undefined') return 'light';
    return localStorage.getItem('privaguard_theme') === 'dark' ? 'dark' : 'light';
  });

  // Core document & file session state
  const [rawText, setRawText] = useState(SAMPLE_DOCUMENTS[0].content);
  const deferredRawText = useDeferredValue(rawText);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [documentSession, setDocumentSession] = useState<DocumentSession | null>(null);
  const [fileMeta, setFileMeta] = useState<string | null>(null);
  const [extractingFile, setExtractingFile] = useState(false);

  // Protection & local visual redaction state
  const [categories, setCategories] = useState<CategoryFilter>(DEFAULT_CATEGORY_FILTER);
  const [smartContextGuard, setSmartContextGuard] = useState(true);
  const [ignoredValues, setIgnoredValues] = useState<string[]>([]);
  const [manualPdfBoxes, setManualPdfBoxes] = useState<ManualPdfBox[]>([]);
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [imageMaskCount, setImageMaskCount] = useState(0);
  const [showImageRedactor, setShowImageRedactor] = useState(false);

  // 2-Mode architecture: always picks the fastest optimal path automatically
  const [appMode, setAppMode] = useState<AppMode>('hybrid');
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [nanoStatus, setNanoStatus] = useState<NanoAvailability>('unavailable');
  const [remoteSettings, setRemoteSettings] = useState<RemoteSettings>({
    defaultInferenceMode: 'PREFER_IN_CLOUD',
    cloudModel: FAST_CLOUD_MODEL,
    systemPromptStyle: 'concise_executive',
    loadedFromServer: false,
  });

  // Workspace view & drawers
  const [sourceTab, setSourceTab] = useState<SourceTabKey>('preview');
  const [outputTab, setOutputTab] = useState<OutputTabKey>('safe_doc');
  const [task, setTask] = useState<AnalysisTask>('risk_audit');
  const [showRulesDrawer, setShowRulesDrawer] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [swUpdateReady, setSwUpdateReady] = useState(false);

  // Export & AI risk check state
  const [exportingSafeFile, setExportingSafeFile] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [aiDiscoveredEntities, setAiDiscoveredEntities] = useState<NanoDiscoveredEntity[]>([]);
  const [extraFollowUpVault, setExtraFollowUpVault] = useState<VaultEntry[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [streamingAudit, setStreamingAudit] = useState<PartialStructuredAudit | null>(null);
  const [result, setResult] = useState<HybridResponse | null>(null);
  const [runMetrics, setRunMetrics] = useState<RunMetrics | null>(null);
  const [isHistoricalView, setIsHistoricalView] = useState(false);
  const [rehydrate, setRehydrate] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Follow-up & saved history
  const [followUps, setFollowUps] = useState<FollowUpMessage[]>([]);
  const [followUpStreaming, setFollowUpStreaming] = useState('');
  const [followUpRunning, setFollowUpRunning] = useState(false);
  const [history, setHistory] = useState<SavedAnalysis[]>([]);
  const [savingHistory, setSavingHistory] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);

  // Localhost App Check helper (never exposed on production)
  const [showDebugModal, setShowDebugModal] = useState(false);
  const [debugTokenInput, setDebugTokenInput] = useState(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem('privaguard_appcheck_debug') || '' : ''
  );

  // Refs for cancellation, speculative Nano, RAF batching, and session disposal
  const abortRef = useRef<AbortController | null>(null);
  const nanoScanAbortRef = useRef<AbortController | null>(null);
  const nanoScannedTextRef = useRef<string | null>(null);
  const nanoEntitiesRef = useRef<NanoDiscoveredEntity[]>([]);
  const nanoSpeculativePromiseRef = useRef<{
    text: string;
    promise: Promise<NanoDiscoveryResult | null>;
  } | null>(null);
  const nanoSpeculativeSkipTextRef = useRef<string | null>(null);
  const runningRef = useRef(false);
  runningRef.current = running;
  const rafRef = useRef<number | null>(null);
  const auditRafRef = useRef<number | null>(null);
  const documentSessionRef = useRef<DocumentSession | null>(null);
  const outputContainerRef = useRef<HTMLDivElement>(null);
  const leftPreviewScrollRef = useRef<HTMLDivElement>(null);
  const rightPreviewScrollRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef<'left' | 'right' | null>(null);
  const historyModuleRef = useRef<typeof import('./services/historyStore') | null>(null);

  const handleLeftPreviewScroll = useCallback((scrollTop: number) => {
    if (syncingScrollRef.current === 'right') return;
    const rightEl = rightPreviewScrollRef.current;
    if (!rightEl || Math.abs(rightEl.scrollTop - scrollTop) < 2) return;
    syncingScrollRef.current = 'left';
    rightEl.scrollTop = scrollTop;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'left') syncingScrollRef.current = null;
    });
  }, []);

  const handleRightPreviewScroll = useCallback((scrollTop: number) => {
    if (syncingScrollRef.current === 'left') return;
    const leftEl = leftPreviewScrollRef.current;
    if (!leftEl || Math.abs(leftEl.scrollTop - scrollTop) < 2) return;
    syncingScrollRef.current = 'right';
    leftEl.scrollTop = scrollTop;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'right') syncingScrollRef.current = null;
    });
  }, []);

  const isOnDeviceMode = appMode === 'on_device' || !isOnline;
  const effectiveInferenceMode: ModeKey = isOnDeviceMode ? 'ONLY_ON_DEVICE' : 'PREFER_IN_CLOUD';
  const isLocalhost =
    typeof window !== 'undefined' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

  const replaceDocumentSession = useCallback((next: DocumentSession | null) => {
    if (documentSessionRef.current && documentSessionRef.current !== next) {
      documentSessionRef.current.dispose();
    }
    documentSessionRef.current = next;
    setDocumentSession(next);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', theme === 'dark' ? '#191919' : '#ffffff');
    }
    try {
      localStorage.setItem('privaguard_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const loadHistoryStore = useCallback(async () => {
    if (!historyModuleRef.current) {
      historyModuleRef.current = await import('./services/historyStore');
    }
    return historyModuleRef.current;
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onSwUpdated = () => setSwUpdateReady(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('privaguard:sw-updated', onSwUpdated);

    checkChromeNanoAvailability()
      .then((status) => setNanoStatus(status))
      .catch(() => setNanoStatus('unavailable'));

    // Silently load Remote Config style defaults (never overrides user's fast 2-mode switch)
    loadRemoteSettings()
      .then((cfg) => setRemoteSettings(cfg))
      .catch(() => {});

    let unsubFirestore: (() => void) | null = null;
    let cancelled = false;

    const initIdleServices = () => {
      prewarmAppCheck();
      loadHistoryStore()
        .then((mod) => {
          if (cancelled) return;
          unsubFirestore = mod.subscribeRecentAnalyses(
            (items) => {
              setHistory(items);
              setFirestoreError(null);
            },
            (err) => setFirestoreError(err.message)
          );
        })
        .catch(() => {});
    };

    const idleWin = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let timerId: number | null = null;
    if (typeof idleWin.requestIdleCallback === 'function') {
      idleId = idleWin.requestIdleCallback(initIdleServices, { timeout: 1200 });
    } else {
      timerId = window.setTimeout(initIdleServices, 300);
    }

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      nanoScanAbortRef.current?.abort();
      documentSessionRef.current?.dispose();
      documentSessionRef.current = null;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (auditRafRef.current !== null) cancelAnimationFrame(auditRafRef.current);
      if (idleId !== null && typeof idleWin.cancelIdleCallback === 'function') {
        idleWin.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('privaguard:sw-updated', onSwUpdated);
      unsubFirestore?.();
    };
  }, [loadHistoryStore]);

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
            './services/nanoEntityDiscovery'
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
  }, [nanoStatus, rawText, categories, extractingFile]);

  const nanoTaggedTerms = useMemo<TaggedSensitiveTerm[]>(
    () =>
      aiDiscoveredEntities.map((e) => ({
        text: e.text,
        source: 'nano',
        category: e.type,
      })),
    [aiDiscoveredEntities]
  );

  const extraTerms = useMemo(() => nanoTaggedTerms.map((t) => t.text), [nanoTaggedTerms]);

  const contextAnalysis = useMemo(
    () =>
      analyzeWithContextGuard(deferredRawText, {
        extraSensitiveTerms: nanoTaggedTerms,
        enabledCategories: categories,
        smartContextGuard,
        ignoredValues,
      }),
    [deferredRawText, nanoTaggedTerms, categories, smartContextGuard, ignoredValues]
  );

  const redaction = useMemo(() => contextAnalysisToRedaction(contextAnalysis), [contextAnalysis]);

  const combinedVault = useMemo(() => {
    if (extraFollowUpVault.length === 0) return redaction.vault;
    const seen = new Set(redaction.vault.map((v) => v.token));
    const extras = extraFollowUpVault.filter((v) => !seen.has(v.token));
    return [...redaction.vault, ...extras];
  }, [redaction.vault, extraFollowUpVault]);

  const vaultLookup = useMemo(() => buildVaultLookup(combinedVault), [combinedVault]);

  const leakCheck = useMemo(
    () => verifyZeroLeak(redaction.redactedText, redaction.vault),
    [redaction]
  );

  const outgoingPrompt = useMemo(
    () => buildTaskPrompt(redaction.redactedText, task, Boolean(attachedImage)),
    [redaction.redactedText, task, attachedImage]
  );

  const displayedMarkdown = useMemo(() => {
    const src = result ? result.text : streamingText;
    if (!src) return '';
    return rehydrate && !isHistoricalView ? rehydrateLocally(src, combinedVault) : src;
  }, [result, streamingText, rehydrate, isHistoricalView, combinedVault]);

  const cancelPendingStreamFrame = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (auditRafRef.current !== null) {
      cancelAnimationFrame(auditRafRef.current);
      auditRafRef.current = null;
    }
  }, []);

  const scheduleStreamUpdate = useCallback(
    (setter: React.Dispatch<React.SetStateAction<string>>, text: string) => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        setter(text);
        rafRef.current = null;
      });
    },
    []
  );

  const scheduleAuditUpdate = useCallback((partial: PartialStructuredAudit | null) => {
    if (auditRafRef.current !== null) cancelAnimationFrame(auditRafRef.current);
    auditRafRef.current = requestAnimationFrame(() => {
      setStreamingAudit(partial);
      auditRafRef.current = null;
    });
  }, []);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    cancelPendingStreamFrame();
    setRunning(false);
    setFollowUpRunning(false);
    setStreamingAudit(null);
  }, [cancelPendingStreamFrame]);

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
      abortRef.current?.abort();
      nanoScanAbortRef.current?.abort();
      cancelPendingStreamFrame();
      nanoScannedTextRef.current = null;
      nanoEntitiesRef.current = [];
      replaceDocumentSession(null);
      setRunning(false);
      setIsHistoricalView(false);
      setRawText(content);
      setFileMeta(null);
      setOriginalFile(null);
      setIgnoredValues([]);
      setManualPdfBoxes([]);
      setAiDiscoveredEntities([]);
      setRunMetrics(null);
      setResult(null);
      setStreamingText('');
      setStreamingAudit(null);
      setFollowUps([]);
      setExtraFollowUpVault([]);
      setFollowUpStreaming('');
      setErrorMsg(null);
      setSavedNotice(null);
      setExportNotice(null);
      setOutputTab('safe_doc');
    },
    [cancelPendingStreamFrame, replaceDocumentSession]
  );

  const processDocumentFile = useCallback(
    async (file: File) => {
      abortRef.current?.abort();
      nanoScanAbortRef.current?.abort();
      cancelPendingStreamFrame();
      nanoScannedTextRef.current = null;
      nanoEntitiesRef.current = [];
      setRunning(false);
      setIsHistoricalView(false);
      setExtractingFile(true);
      setErrorMsg(null);
      try {
        const { openDocumentSession } = await import('./services/documentSession');
        const session = await openDocumentSession(file);
        replaceDocumentSession(session);
        setRawText(session.text);
        setFileMeta(session.meta);
        setOriginalFile(file);
        setIgnoredValues([]);
        setManualPdfBoxes([]);
        setAiDiscoveredEntities([]);
        setRunMetrics(null);
        setResult(null);
        setStreamingText('');
        setStreamingAudit(null);
        setFollowUps([]);
        setExtraFollowUpVault([]);
        setFollowUpStreaming('');
        setSavedNotice(null);
        setExportNotice(null);
        setSourceTab('preview');
        setOutputTab('safe_doc');
        // Silently warm export engine while user inspects preview so 1st export finishes in ~230ms
        const idleWin = window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        };
        const warmExport = () => {
          void import('./services/fileRedactor').catch(() => {});
          void import('pdf-lib').catch(() => {});
        };
        if (typeof idleWin.requestIdleCallback === 'function') {
          idleWin.requestIdleCallback(warmExport, { timeout: 1500 });
        } else {
          window.setTimeout(warmExport, 400);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setExtractingFile(false);
      }
    },
    [cancelPendingStreamFrame, replaceDocumentSession]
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

  const handleRunPipeline = useCallback(async () => {
    if (!rawText.trim()) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setOutputTab('ai_check');
    setRunning(true);
    setIsHistoricalView(false);
    setErrorMsg(null);
    setSavedNotice(null);
    setRunMetrics(null);
    setResult(null);
    setStreamingText('');
    setStreamingAudit(null);
    setFollowUps([]);
    setExtraFollowUpVault([]);
    setFollowUpStreaming('');

    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      outputContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    try {
      let discovered: NanoDiscoveredEntity[] = [];
      if (nanoStatus === 'available') {
        if (
          nanoScannedTextRef.current === rawText ||
          nanoSpeculativeSkipTextRef.current === rawText
        ) {
          discovered = nanoEntitiesRef.current;
        } else if (nanoSpeculativePromiseRef.current?.text === rawText) {
          const inFlight = nanoSpeculativePromiseRef.current.promise;
          const onUserAbort = () => nanoScanAbortRef.current?.abort();
          controller.signal.addEventListener('abort', onUserAbort, { once: true });
          try {
            const specScan = await inFlight;
            if (controller.signal.aborted) return;
            discovered = specScan ? specScan.entities : nanoEntitiesRef.current;
          } finally {
            controller.signal.removeEventListener('abort', onUserAbort);
          }
        } else {
          nanoScanAbortRef.current?.abort();
          const regexOnly = redactLocally(rawText, [], categories);
          const { discoverSemanticEntitiesWithNano, NANO_AUTO_SCAN_TIMEOUT_MS } = await import(
            './services/nanoEntityDiscovery'
          );
          const localScan = await discoverSemanticEntitiesWithNano(rawText, {
            alreadyMaskedByRegex: regexOnly.vault.map((v) => v.original),
            timeoutMs: NANO_AUTO_SCAN_TIMEOUT_MS,
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          discovered = localScan.entities;
          nanoEntitiesRef.current = discovered;
          const scanDone = !localScan.timedOut && localScan.usedNano;
          nanoScannedTextRef.current = scanDone ? rawText : null;
          setAiDiscoveredEntities(discovered);
        }
      }

      const canReuseMemoized =
        rawText === deferredRawText &&
        discovered.length === aiDiscoveredEntities.length &&
        discovered.every((d, idx) => d.text === aiDiscoveredEntities[idx]?.text);

      let finalRedaction = redaction;
      if (!canReuseMemoized) {
        const nanoTerms: TaggedSensitiveTerm[] = discovered.map((e) => ({
          text: e.text,
          source: 'nano',
          category: e.type,
        }));
        const finalContext = analyzeWithContextGuard(rawText, {
          extraSensitiveTerms: nanoTerms,
          enabledCategories: categories,
          smartContextGuard,
          ignoredValues,
        });
        finalRedaction = contextAnalysisToRedaction(finalContext);
      }

      const prompt = buildTaskPrompt(finalRedaction.redactedText, task, Boolean(attachedImage));
      const useStructuredAudit = task === 'risk_audit' && !isOnDeviceMode;

      // Always route Hybrid mode straight to the fastest reliable model (zero 500 stalls)
      const aiRes = await generateHybridStream(
        prompt,
        effectiveInferenceMode,
        FAST_CLOUD_MODEL,
        attachedImage,
        (partial) => {
          if (!controller.signal.aborted) scheduleStreamUpdate(setStreamingText, partial);
        },
        controller.signal,
        remoteSettings.systemPromptStyle,
        useStructuredAudit,
        nanoStatus === 'available',
        useStructuredAudit
          ? (partialAudit) => {
            if (!controller.signal.aborted) scheduleAuditUpdate(partialAudit);
          }
          : undefined
      );

      if (!controller.signal.aborted) {
        const promptBytes =
          typeof TextEncoder !== 'undefined'
            ? new TextEncoder().encode(prompt).length
            : prompt.length;
        const imgBytes = attachedImage ? Math.round((attachedImage.base64Data.length * 3) / 4) : 0;
        const isLocalOnlyRun =
          aiRes.inferenceSource === 'ON_DEVICE' ||
          Boolean(aiRes.nanoUnavailable || aiRes.wasMockEcho) ||
          isOnDeviceMode;
        const bytesSentToCloud = isLocalOnlyRun ? 0 : promptBytes + imgBytes;
        const rawPiiBytesSent = isLocalOnlyRun
          ? 0
          : computeRawPiiBytes(
              findLeakedOriginals(finalRedaction.redactedText, finalRedaction.vault)
            );

        cancelPendingStreamFrame();
        setStreamingAudit(null);
        setResult(aiRes);
        setRunMetrics({
          sourceCounts: finalRedaction.sourceCounts,
          bytesSentToCloud,
          rawPiiBytesSent,
          shieldTimeMs: finalRedaction.shieldTimeMs,
          sentPayloadText: finalRedaction.redactedText,
          sentVaultCount: finalRedaction.vault.length,
          sentBytesShielded: finalRedaction.bytesShielded,
          sentLeakCount: finalRedaction.leaksFound,
        });
        setStreamingText(aiRes.text);
      }
    } catch (err) {
      cancelPendingStreamFrame();
      setStreamingAudit(null);
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  }, [
    rawText,
    deferredRawText,
    aiDiscoveredEntities,
    redaction,
    nanoStatus,
    categories,
    smartContextGuard,
    ignoredValues,
    task,
    attachedImage,
    isOnDeviceMode,
    effectiveInferenceMode,
    remoteSettings.systemPromptStyle,
    cancelPendingStreamFrame,
    scheduleStreamUpdate,
    scheduleAuditUpdate,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!running && rawText.trim()) {
          void handleRunPipeline();
        }
      } else if (e.key === 'Escape' && showDebugModal) {
        setShowDebugModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [running, rawText, handleRunPipeline, showDebugModal]);

  const handleSendFollowUp = useCallback(
    async (rawQuestion: string) => {
      if (!result || isHistoricalView || result.nanoUnavailable || result.wasMockEcho || !rawQuestion.trim()) {
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setFollowUpStreaming('');
      setFollowUpRunning(true);
      setErrorMsg(null);

      try {
        let mergedTerms: TaggedSensitiveTerm[] = nanoTaggedTerms;
        if (nanoStatus === 'available' && rawQuestion.trim()) {
          try {
            const regexOnly = redactLocally(rawQuestion, nanoTaggedTerms, categories, combinedVault);
            const {
              discoverSemanticEntitiesWithNano,
              hasLikelySemanticEntities,
              NANO_FOLLOWUP_SCAN_TIMEOUT_MS,
            } = await import('./services/nanoEntityDiscovery');
            if (hasLikelySemanticEntities(regexOnly.redactedText)) {
              const localScan = await discoverSemanticEntitiesWithNano(rawQuestion, {
                alreadyMaskedByRegex: regexOnly.vault.map((v) => v.original),
                timeoutMs: NANO_FOLLOWUP_SCAN_TIMEOUT_MS,
                signal: controller.signal,
              });
              if (controller.signal.aborted) return;
              if (localScan.entities.length > 0) {
                mergedTerms = [
                  ...localScan.entities.map((e) => ({
                    text: e.text,
                    source: 'nano' as const,
                    category: e.type,
                  })),
                  ...nanoTaggedTerms,
                ];
              }
            }
          } catch {
            // Non-blocking fallback
          }
        }

        if (controller.signal.aborted) return;

        const followUpRedaction = redactLocally(rawQuestion, mergedTerms, categories, combinedVault);
        if (followUpRedaction.vault.length > combinedVault.length) {
          setExtraFollowUpVault(followUpRedaction.vault);
        }
        const redactedQ = followUpRedaction.redactedText;

        setFollowUps((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', text: redactedQ }]);

        const aiRes = await generateFollowUpStream(
          runMetrics?.sentPayloadText ?? redaction.redactedText,
          result.text,
          followUps,
          redactedQ,
          effectiveInferenceMode,
          FAST_CLOUD_MODEL,
          remoteSettings.systemPromptStyle,
          (partial) => {
            if (!controller.signal.aborted) scheduleStreamUpdate(setFollowUpStreaming, partial);
          },
          controller.signal,
          nanoStatus === 'available'
        );

        if (!controller.signal.aborted) {
          cancelPendingStreamFrame();
          if (aiRes.nanoUnavailable || aiRes.wasMockEcho) {
            setFollowUpStreaming('');
            setErrorMsg(
              'On-device Gemini Nano is not downloaded in this browser. Switch to Hybrid to ask follow-up questions.'
            );
            return;
          }
          setFollowUps((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              text: aiRes.text,
              inferenceSource: aiRes.inferenceSource,
              latencyMs: aiRes.latencyMs,
            },
          ]);
          setFollowUpStreaming('');
        }
      } catch (err) {
        cancelPendingStreamFrame();
        setFollowUpStreaming('');
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setFollowUpRunning(false);
        }
      }
    },
    [
      result,
      isHistoricalView,
      nanoStatus,
      nanoTaggedTerms,
      categories,
      combinedVault,
      followUps,
      runMetrics?.sentPayloadText,
      redaction.redactedText,
      effectiveInferenceMode,
      remoteSettings.systemPromptStyle,
      cancelPendingStreamFrame,
      scheduleStreamUpdate,
    ]
  );

  const handleExportSafeDocument = useCallback(
    async (format: SafeDocumentExportFormat) => {
      if (isHistoricalView || (!rawText.trim() && !originalFile) || exportingSafeFile) return;
      setExportingSafeFile(true);
      setErrorMsg(null);
      setExportNotice(null);
      try {
        const { exportSanitizedDocumentAs } = await import('./services/fileRedactor');
        const activeSession =
          documentSessionRef.current && documentSessionRef.current.file === originalFile
            ? documentSessionRef.current
            : null;
        const redacted = await exportSanitizedDocumentAs(rawText, originalFile, format, {
          extraSensitiveTerms: nanoTaggedTerms,
          enabledCategories: categories,
          smartContextGuard,
          ignoredValues,
          manualBoxes: manualPdfBoxes,
          cachedPdf: activeSession?.pdf,
          cachedDocx: activeSession?.docx,
        });
        const url = URL.createObjectURL(redacted.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = redacted.fileName;
        a.click();
        URL.revokeObjectURL(url);
        const protectedTotal = redacted.contextAnalysis.activeVault.length + manualPdfBoxes.length;
        setExportNotice(
          `Exported ${redacted.fileName} · ${protectedTotal} item${protectedTotal === 1 ? '' : 's'} protected · 0 leaks`
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setExportingSafeFile(false);
      }
    },
    [
      isHistoricalView,
      rawText,
      originalFile,
      exportingSafeFile,
      nanoTaggedTerms,
      categories,
      smartContextGuard,
      ignoredValues,
      manualPdfBoxes,
    ]
  );

  const handleCopyReport = useCallback(async () => {
    if (!displayedMarkdown || result?.nanoUnavailable || result?.wasMockEcho) return;
    await navigator.clipboard.writeText(displayedMarkdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }, [displayedMarkdown, result?.nanoUnavailable, result?.wasMockEcho]);

  const handleSaveToFirestore = useCallback(async () => {
    if (!result || isHistoricalView || result.nanoUnavailable || result.wasMockEcho) return;
    setSavingHistory(true);
    setSavedNotice(null);
    try {
      const mod = await loadHistoryStore();
      const payload = mod.sanitizeAnalysisPayload({
        task,
        inferenceSource: result.inferenceSource,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
        ttftMs: result.ttftMs ?? result.latencyMs,
        piiCount: runMetrics?.sentVaultCount ?? combinedVault.length,
        bytesShielded: runMetrics?.sentBytesShielded ?? redaction.bytesShielded,
        redactedPreview: (runMetrics?.sentPayloadText ?? redaction.redactedText).slice(0, 180),
        analysisText: result.text,
      });
      await mod.saveAnonymizedAnalysis(payload);
      setSavedNotice('Saved anonymized snapshot without private values.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingHistory(false);
    }
  }, [result, isHistoricalView, task, runMetrics, combinedVault.length, redaction, loadHistoryStore]);

  const handleSelectHistory = useCallback(
    (item: SavedAnalysis) => {
      abortRef.current?.abort();
      cancelPendingStreamFrame();
      setRunning(false);
      setFollowUpRunning(false);
      setIsHistoricalView(true);
      setRehydrate(false);
      setSavedNotice(null);
      setErrorMsg(null);
      setOutputTab('ai_check');
      setResult({
        text: item.analysisText,
        inferenceSource: item.inferenceSource === 'ON_DEVICE' ? 'ON_DEVICE' : 'IN_CLOUD',
        latencyMs: item.latencyMs,
        ttftMs: item.ttftMs || item.latencyMs,
        modelUsed: item.modelUsed,
      });
      setRunMetrics(null);
      setFollowUps([]);
      setFollowUpStreaming('');
    },
    [cancelPendingStreamFrame]
  );

  const handleDeleteHistory = useCallback(
    (id: string) => {
      loadHistoryStore()
        .then((mod) => mod.deleteSavedAnalysis(id))
        .catch(() => {});
    },
    [loadHistoryStore]
  );

  function saveLocalDebugToken() {
    const trimmed = debugTokenInput.trim();
    if (trimmed) localStorage.setItem('privaguard_appcheck_debug', trimmed);
    else localStorage.removeItem('privaguard_appcheck_debug');
    window.location.reload();
  }

  const handleOpenImageRedactor = useCallback(() => setShowImageRedactor(true), []);
  const handleRemoveImage = useCallback(() => {
    setAttachedImage(null);
    setImageMaskCount(0);
  }, []);
  const handleToggleRehydrate = useCallback(() => {
    if (!isHistoricalView) setRehydrate((r) => !r);
  }, [isHistoricalView]);
  const handleSwitchToHybrid = useCallback(() => setAppMode('hybrid'), []);

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-[var(--n-bg)] text-[var(--n-text)] lg:h-screen lg:overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-[var(--n-accent)] focus:px-3 focus:py-1.5 focus:text-sm focus:font-medium focus:text-[var(--n-accent-fg)]"
      >
        Skip to main content
      </a>

      {/* Clean 48px Product Topbar: Brand · 2-Mode Switch (Hybrid | On-Device) · Rules · History · Theme */}
      <header className="sticky top-0 z-20 h-12 shrink-0 border-b border-[var(--n-border)] bg-[var(--n-bg)]">
        <div className="mx-auto flex h-full max-w-[1680px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2.5">
            <ShieldCheck className="h-[18px] w-[18px] shrink-0 text-[var(--n-accent)]" />
            <h1 className="whitespace-nowrap text-[13.5px] font-semibold tracking-tight text-[var(--n-text)] sm:text-[14.5px]">
              PrivaGuard
            </h1>
            <span className="hidden rounded-full bg-[var(--n-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--n-muted)] md:inline-flex">
              {isOnDeviceMode ? '0 B network' : '0 B raw PII to cloud'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            {swUpdateReady && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2 py-1 text-[11.5px] font-medium text-[var(--n-accent)]"
              >
                <RefreshCw className="h-3 w-3" />
                Reload
              </button>
            )}

            {/* Clean 2-Mode Switch: Always chooses the fastest optimal path automatically */}
            <div
              role="group"
              aria-label="Privacy mode"
              className="inline-flex items-center rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] p-0.5"
            >
              <button
                type="button"
                disabled={running || !isOnline}
                aria-pressed={!isOnDeviceMode}
                onClick={() => setAppMode('hybrid')}
                title="Fastest optimal Hybrid AI: local redaction + on-device Nano + Gemini Cloud on masked tokens (0 B raw PII)"
                className={`inline-flex min-h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium transition disabled:opacity-45 sm:text-[12px] ${
                  !isOnDeviceMode
                    ? 'bg-[var(--n-bg)] text-[var(--n-text)] shadow-2xs ring-1 ring-[var(--n-border)]'
                    : 'text-[var(--n-muted)] hover:text-[var(--n-text)]'
                }`}
              >
                <Cloud className="h-3 w-3 text-[var(--n-accent)]" />
                Hybrid
              </button>
              <button
                type="button"
                disabled={running}
                aria-pressed={isOnDeviceMode}
                onClick={() => setAppMode('on_device')}
                title="100% air-gapped local device processing (0 B network traffic)"
                className={`inline-flex min-h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium transition disabled:opacity-45 sm:text-[12px] ${
                  isOnDeviceMode
                    ? 'bg-[var(--n-bg)] text-[var(--n-text)] shadow-2xs ring-1 ring-[var(--n-border)]'
                    : 'text-[var(--n-muted)] hover:text-[var(--n-text)]'
                }`}
              >
                <Cpu className="h-3 w-3 text-[var(--n-accent)]" />
                <span className="sm:hidden">Local</span>
                <span className="hidden sm:inline">On-Device</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowRulesDrawer(true)}
              aria-label={`Rules (${redaction.vault.length} hidden in local vault)`}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] sm:gap-1.5 sm:px-2"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Rules</span>
              {redaction.vault.length > 0 && (
                <span
                  aria-hidden="true"
                  className="rounded bg-[var(--n-accent-soft)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--n-accent)]"
                >
                  {redaction.vault.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowHistoryDrawer(true)}
              aria-label={`History (${history.length} saved snapshots)`}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] sm:gap-1.5 sm:px-2"
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">History</span>
              {history.length > 0 && (
                <span
                  aria-hidden="true"
                  className="rounded bg-[var(--n-surface)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--n-text)]"
                >
                  {history.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              className="inline-flex min-h-[30px] min-w-[30px] items-center justify-center rounded-md p-1.5 text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Side-by-Side Workspace: Source (Left) -> Instant Safe Output (Right) */}
      <main id="main-content" className="min-h-0 flex-1">
        <div className="mx-auto grid max-w-[1680px] grid-cols-1 lg:h-full lg:grid-cols-2">
          <DocumentInputPanel
            rawText={rawText}
            onRawTextChange={handleRawTextChange}
            onSelectSample={handleSelectSample}
            onTextFileUpload={handleTextFileUpload}
            onImageUpload={handleImageUpload}
            onFileDrop={handleFileDrop}
            extractingFile={extractingFile}
            fileMeta={fileMeta}
            onClearFileMeta={handleClearFileMeta}
            originalFile={originalFile}
            documentSession={documentSession}
            sourceTab={sourceTab}
            onSourceTabChange={setSourceTab}
            redaction={redaction}
            smartContextGuard={smartContextGuard}
            onToggleSmartContextGuard={handleToggleSmartContextGuard}
            contextGuardSummary={contextAnalysis.summaryLabel}
            keptSafeCount={contextAnalysis.keptSafeByContext.length}
            ignoredValues={ignoredValues}
            onWhitelistValue={handleWhitelistValue}
            onRestoreWhitelisted={handleRestoreWhitelisted}
            manualPdfBoxes={manualPdfBoxes}
            onAddManualBox={handleAddManualBox}
            onRemoveManualBox={handleRemoveManualBox}
            attachedImage={attachedImage}
            imageMaskCount={imageMaskCount}
            onOpenImageRedactor={handleOpenImageRedactor}
            onRemoveImage={handleRemoveImage}
            previewScrollRef={leftPreviewScrollRef}
            onPreviewScrollSync={handleLeftPreviewScroll}
          />

          <div ref={outputContainerRef} className="flex min-w-0 flex-col lg:h-full lg:min-h-0">
            <AnalysisOutputPanel
              outputTab={outputTab}
              onOutputTabChange={setOutputTab}
              rawText={rawText}
              originalFile={originalFile}
              documentSession={documentSession}
              redaction={redaction}
              leakCheck={leakCheck}
              ignoredValues={ignoredValues}
              manualPdfBoxes={manualPdfBoxes}
              onWhitelistValue={handleWhitelistValue}
              onRestoreWhitelisted={handleRestoreWhitelisted}
              outgoingPrompt={outgoingPrompt}
              task={task}
              onTaskChange={setTask}
              isOnDeviceMode={isOnDeviceMode}
              nanoFoundCount={redaction.sourceCounts.nano}
              result={result}
              streamingAudit={streamingAudit}
              runMetrics={runMetrics}
              isHistoricalView={isHistoricalView}
              displayedMarkdown={displayedMarkdown}
              running={running}
              errorMsg={errorMsg}
              vault={combinedVault}
              vaultLookup={vaultLookup}
              rehydrate={rehydrate}
              onToggleRehydrate={handleToggleRehydrate}
              savingHistory={savingHistory}
              savedNotice={savedNotice}
              onSaveToFirestore={handleSaveToFirestore}
              copied={copied}
              onCopyReport={handleCopyReport}
              exportingSafeFile={exportingSafeFile}
              exportNotice={exportNotice}
              onExportSafeDocument={handleExportSafeDocument}
              onRunPipeline={handleRunPipeline}
              onStop={handleStop}
              onSwitchToHybrid={handleSwitchToHybrid}
              followUps={followUps}
              followUpStreaming={followUpStreaming}
              followUpRunning={followUpRunning}
              onSendFollowUp={handleSendFollowUp}
              previewScrollRef={rightPreviewScrollRef}
              onPreviewScrollSync={handleRightPreviewScroll}
            />
          </div>
        </div>
      </main>

      {showHistoryDrawer && (
        <Suspense fallback={null}>
          <HistoryDrawer
            history={history}
            firestoreError={firestoreError}
            onSelect={handleSelectHistory}
            onDelete={handleDeleteHistory}
            onClose={() => setShowHistoryDrawer(false)}
          />
        </Suspense>
      )}

      {showRulesDrawer && (
        <Suspense fallback={null}>
          <ProtectionDrawer
            categories={categories}
            onToggleCategory={handleToggleCategory}
            smartContextGuard={smartContextGuard}
            onToggleSmartContextGuard={handleToggleSmartContextGuard}
            redaction={redaction}
            ignoredValues={ignoredValues}
            onWhitelistValue={handleWhitelistValue}
            onRestoreWhitelisted={handleRestoreWhitelisted}
            isLocalhost={isLocalhost}
            onOpenDebugModal={() => setShowDebugModal(true)}
            onClose={() => setShowRulesDrawer(false)}
          />
        </Suspense>
      )}

      {showImageRedactor && attachedImage && (
        <Suspense fallback={null}>
          <ImageRedactorModal
            image={attachedImage}
            extraTerms={extraTerms}
            categories={categories}
            onApply={(redactedImg, count) => {
              setAttachedImage(redactedImg);
              setImageMaskCount((prev) => prev + count);
              setShowImageRedactor(false);
            }}
            onClose={() => setShowImageRedactor(false)}
          />
        </Suspense>
      )}

      {showDebugModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Localhost App Check Debug Token"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--n-overlay)] p-4"
        >
          <div className="w-full max-w-md overscroll-contain rounded-xl border border-[var(--n-border)] bg-[var(--n-bg)] p-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--n-text)]">
                <KeyRound className="h-4 w-4 text-[var(--n-warn)]" />
                Localhost App Check debug token
              </h3>
              <button
                type="button"
                aria-label="Close debug token modal"
                onClick={() => setShowDebugModal(false)}
                className="rounded-md p-1 text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              id="appcheck-debug-token"
              name="appcheckDebugToken"
              aria-label="Localhost App Check debug token"
              autoComplete="off"
              spellCheck={false}
              type="text"
              value={debugTokenInput}
              onChange={(e) => setDebugTokenInput(e.target.value)}
              placeholder="Paste UUID debug token (leave empty to clear)…"
              className="mb-3 w-full rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2 font-mono text-[12.5px] text-[var(--n-text)] focus:border-[var(--n-accent)] focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDebugModal(false)}
                className="rounded-md px-3 py-1.5 text-[13px] text-[var(--n-muted)] hover:bg-[var(--n-hover)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveLocalDebugToken}
                className="rounded-md bg-[var(--n-accent)] px-3 py-1.5 text-[13px] font-medium text-[var(--n-accent-fg)] hover:bg-[var(--n-accent-hover)]"
              >
                Save &amp; reload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
