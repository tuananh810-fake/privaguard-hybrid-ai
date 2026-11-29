import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RemoteSettings } from '../firebase';
import {
  buildVaultLookup,
  CategoryFilter,
  computeRawPiiBytes,
  findLeakedOriginals,
  redactLocally,
  RedactionResult,
  rehydrateLocally,
  TaggedSensitiveTerm,
  VaultEntry,
} from '../services/piiVault';
import { analyzeWithContextGuard, contextAnalysisToRedaction } from '../services/sensitivityEngine';
import {
  buildTaskPrompt,
  FAST_CLOUD_MODEL,
  type AnalysisTask,
  type PartialStructuredAudit,
} from '../services/hybridHelpers';
import type {
  AttachedImage,
  FollowUpMessage,
  HybridResponse,
  ModeKey,
  NanoAvailability,
} from '../services/hybridAI';
import type { NanoDiscoveredEntity } from '../services/nanoEntityDiscovery';
import type { SavedAnalysis } from '../services/historyStore';
import type { OutputTabKey, RunMetrics } from '../components/AnalysisOutputPanel';

export interface UseHybridAnalysisOptions {
  rawText: string;
  deferredRawText: string;
  redaction: RedactionResult;
  aiDiscoveredEntities: NanoDiscoveredEntity[];
  nanoTaggedTerms: TaggedSensitiveTerm[];
  categories: CategoryFilter;
  smartContextGuard: boolean;
  ignoredValues: string[];
  attachedImage: AttachedImage | null;
  nanoStatus: NanoAvailability;
  isOnDeviceMode: boolean;
  effectiveInferenceMode: ModeKey;
  remoteSettings: RemoteSettings;
  resolveNanoEntities: (signal: AbortSignal) => Promise<NanoDiscoveredEntity[]>;
  onOutputTabChange: (tab: OutputTabKey) => void;
  outputContainerRef: React.RefObject<HTMLDivElement | null>;
}

export function useHybridAnalysis({
  rawText,
  deferredRawText,
  redaction,
  aiDiscoveredEntities,
  nanoTaggedTerms,
  categories,
  smartContextGuard,
  ignoredValues,
  attachedImage,
  nanoStatus,
  isOnDeviceMode,
  effectiveInferenceMode,
  remoteSettings,
  resolveNanoEntities,
  onOutputTabChange,
  outputContainerRef,
}: UseHybridAnalysisOptions) {
  const [task, setTask] = useState<AnalysisTask>('risk_audit');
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

  const [followUps, setFollowUps] = useState<FollowUpMessage[]>([]);
  const [followUpStreaming, setFollowUpStreaming] = useState('');
  const [followUpRunning, setFollowUpRunning] = useState(false);
  const [history, setHistory] = useState<SavedAnalysis[]>([]);
  const [savingHistory, setSavingHistory] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  runningRef.current = running;
  const rafRef = useRef<number | null>(null);
  const auditRafRef = useRef<number | null>(null);
  const historyModuleRef = useRef<typeof import('../services/historyStore') | null>(null);

  const loadHistoryStore = useCallback(async () => {
    if (!historyModuleRef.current) {
      historyModuleRef.current = await import('../services/historyStore');
    }
    return historyModuleRef.current;
  }, []);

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

  useEffect(() => {
    if (isOnDeviceMode) return;

    let unsubFirestore: (() => void) | null = null;
    let cancelled = false;

    const initIdleServices = () => {
      import('../firebase')
        .then((m) => m.prewarmAppCheck())
        .catch(() => {});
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
      cancelPendingStreamFrame();
      if (idleId !== null && typeof idleWin.cancelIdleCallback === 'function') {
        idleWin.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
      unsubFirestore?.();
    };
  }, [isOnDeviceMode, loadHistoryStore, cancelPendingStreamFrame]);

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

  const combinedVault = useMemo(() => {
    if (extraFollowUpVault.length === 0) return redaction.vault;
    const seen = new Set(redaction.vault.map((v) => v.token));
    const extras = extraFollowUpVault.filter((v) => !seen.has(v.token));
    return [...redaction.vault, ...extras];
  }, [redaction.vault, extraFollowUpVault]);

  const vaultLookup = useMemo(() => buildVaultLookup(combinedVault), [combinedVault]);

  const outgoingPrompt = useMemo(
    () => buildTaskPrompt(redaction.redactedText, task, Boolean(attachedImage)),
    [redaction.redactedText, task, attachedImage]
  );

  const displayedMarkdown = useMemo(() => {
    const src = result ? result.text : streamingText;
    if (!src) return '';
    return rehydrate && !isHistoricalView ? rehydrateLocally(src, combinedVault) : src;
  }, [result, streamingText, rehydrate, isHistoricalView, combinedVault]);

  const resetAnalysis = useCallback(() => {
    abortRef.current?.abort();
    cancelPendingStreamFrame();
    setRunning(false);
    setFollowUpRunning(false);
    setIsHistoricalView(false);
    setRunMetrics(null);
    setResult(null);
    setStreamingText('');
    setStreamingAudit(null);
    setFollowUps([]);
    setExtraFollowUpVault([]);
    setFollowUpStreaming('');
    setErrorMsg(null);
    setSavedNotice(null);
  }, [cancelPendingStreamFrame]);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    cancelPendingStreamFrame();
    setRunning(false);
    setFollowUpRunning(false);
    setStreamingAudit(null);
  }, [cancelPendingStreamFrame]);

  const effectiveCloudModel = remoteSettings.cloudModel || FAST_CLOUD_MODEL;

  const handleRunPipeline = useCallback(async () => {
    if (!rawText.trim()) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    onOutputTabChange('ai_check');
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
      const discovered = await resolveNanoEntities(controller.signal);
      if (controller.signal.aborted) return;

      const canReuseMemoized =
        rawText === deferredRawText &&
        discovered.length === aiDiscoveredEntities.length &&
        discovered.every((d, idx) => d.text === aiDiscoveredEntities[idx]?.text);

      let finalRedaction = redaction;
      if (!canReuseMemoized) {
        const manualTerms = nanoTaggedTerms.filter((t) => t.source === 'manual');
        const nanoTerms: TaggedSensitiveTerm[] = [
          ...manualTerms,
          ...discovered.map((e) => ({
            text: e.text,
            source: 'nano' as const,
            category: e.type,
          })),
        ];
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

      const { generateHybridStream } = await import('../services/hybridAI');
      if (controller.signal.aborted) return;

      const aiRes = await generateHybridStream(
        prompt,
        effectiveInferenceMode,
        effectiveCloudModel,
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
    nanoTaggedTerms,
    redaction,
    nanoStatus,
    categories,
    smartContextGuard,
    ignoredValues,
    task,
    attachedImage,
    isOnDeviceMode,
    effectiveInferenceMode,
    effectiveCloudModel,
    remoteSettings.systemPromptStyle,
    resolveNanoEntities,
    onOutputTabChange,
    outputContainerRef,
    cancelPendingStreamFrame,
    scheduleStreamUpdate,
    scheduleAuditUpdate,
  ]);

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
            } = await import('../services/nanoEntityDiscovery');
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

        const { generateFollowUpStream } = await import('../services/hybridAI');
        if (controller.signal.aborted) return;

        const aiRes = await generateFollowUpStream(
          runMetrics?.sentPayloadText ?? redaction.redactedText,
          result.text,
          followUps,
          redactedQ,
          effectiveInferenceMode,
          effectiveCloudModel,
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
      effectiveCloudModel,
      remoteSettings.systemPromptStyle,
      cancelPendingStreamFrame,
      scheduleStreamUpdate,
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
      onOutputTabChange('ai_check');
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
    [cancelPendingStreamFrame, onOutputTabChange]
  );

  const handleDeleteHistory = useCallback(
    (id: string) => {
      loadHistoryStore()
        .then((mod) => mod.deleteSavedAnalysis(id))
        .catch(() => {});
    },
    [loadHistoryStore]
  );

  const handleToggleRehydrate = useCallback(() => {
    if (!isHistoricalView) setRehydrate((r) => !r);
  }, [isHistoricalView]);

  return {
    task,
    setTask,
    result,
    streamingAudit,
    runMetrics,
    isHistoricalView,
    rehydrate,
    running,
    runningRef,
    errorMsg,
    setErrorMsg,
    copied,
    followUps,
    followUpStreaming,
    followUpRunning,
    history,
    savingHistory,
    savedNotice,
    firestoreError,
    combinedVault,
    vaultLookup,
    outgoingPrompt,
    displayedMarkdown,
    resetAnalysis,
    handleRunPipeline,
    handleStop,
    handleSendFollowUp,
    handleCopyReport,
    handleSaveToFirestore,
    handleSelectHistory,
    handleDeleteHistory,
    handleToggleRehydrate,
  };
}
