import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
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
import type { RemoteSettings } from './firebase';
import {
  checkChromeNanoAvailability,
  FAST_CLOUD_MODEL,
  type NanoAvailability,
} from './services/hybridHelpers';
import type { ModeKey } from './services/hybridAI';
import { DocumentInputPanel, SourceTabKey } from './components/DocumentInputPanel';
import { AnalysisOutputPanel, OutputTabKey } from './components/AnalysisOutputPanel';
import { useDocumentWorkflow } from './hooks/useDocumentWorkflow';
import { useHybridAnalysis } from './hooks/useHybridAnalysis';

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

  // 2-Mode architecture: persisted preference; On-Device mode blocks all background network traffic
  const [appMode, setAppMode] = useState<AppMode>(() => {
    if (typeof localStorage === 'undefined') return 'hybrid';
    return localStorage.getItem('privaguard_mode') === 'on_device' ? 'on_device' : 'hybrid';
  });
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
  const [showRulesDrawer, setShowRulesDrawer] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [swUpdateReady, setSwUpdateReady] = useState(false);

  // Localhost App Check helper (never exposed on production)
  const [showDebugModal, setShowDebugModal] = useState(false);
  const [debugTokenInput, setDebugTokenInput] = useState(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem('privaguard_appcheck_debug') || '' : ''
  );

  // Refs shared cleanly across hooks & dual-pane scroll sync
  const outputContainerRef = useRef<HTMLDivElement>(null);
  const leftPreviewScrollRef = useRef<HTMLDivElement>(null);
  const rightPreviewScrollRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef<'left' | 'right' | null>(null);
  const runningBridgeRef = useRef(false);
  const isHistoricalBridgeRef = useRef(false);
  const resetAnalysisRef = useRef<() => void>(() => {});
  const setErrorRef = useRef<(msg: string | null) => void>(() => {});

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

  useEffect(() => {
    try {
      localStorage.setItem('privaguard_mode', appMode);
    } catch {
      // ignore storage errors
    }
  }, [appMode]);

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

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('privaguard:sw-updated', onSwUpdated);
    };
  }, []);

  useEffect(() => {
    if (isOnDeviceMode) return;
    let cancelled = false;
    import('./firebase')
      .then((m) => m.loadRemoteSettings())
      .then((cfg) => {
        if (!cancelled) setRemoteSettings(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOnDeviceMode]);

  const handleBeforeDocumentReset = useCallback(() => {
    resetAnalysisRef.current();
  }, []);

  const handleDocumentLoaded = useCallback((opts?: { switchToPreview?: boolean }) => {
    if (opts?.switchToPreview) setSourceTab('preview');
    setOutputTab('safe_doc');
  }, []);

  const handleDocumentError = useCallback((msg: string | null) => {
    setErrorRef.current(msg);
  }, []);

  const doc = useDocumentWorkflow({
    nanoStatus,
    isHistoricalViewRef: isHistoricalBridgeRef,
    runningRef: runningBridgeRef,
    onBeforeDocumentReset: handleBeforeDocumentReset,
    onDocumentLoaded: handleDocumentLoaded,
    onError: handleDocumentError,
  });

  const ai = useHybridAnalysis({
    rawText: doc.rawText,
    deferredRawText: doc.deferredRawText,
    redaction: doc.redaction,
    aiDiscoveredEntities: doc.aiDiscoveredEntities,
    nanoTaggedTerms: doc.nanoTaggedTerms,
    categories: doc.categories,
    smartContextGuard: doc.smartContextGuard,
    ignoredValues: doc.ignoredValues,
    attachedImage: doc.attachedImage,
    nanoStatus,
    isOnDeviceMode,
    effectiveInferenceMode,
    remoteSettings,
    resolveNanoEntities: doc.resolveNanoEntities,
    onOutputTabChange: setOutputTab,
    outputContainerRef,
  });

  runningBridgeRef.current = ai.running;
  isHistoricalBridgeRef.current = ai.isHistoricalView;
  resetAnalysisRef.current = ai.resetAnalysis;
  setErrorRef.current = ai.setErrorMsg;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!ai.running && doc.rawText.trim()) {
          void ai.handleRunPipeline();
        }
      } else if (e.key === 'Escape' && showDebugModal) {
        setShowDebugModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ai.running, doc.rawText, ai.handleRunPipeline, showDebugModal]);

  const handleSwitchToHybrid = useCallback(() => setAppMode('hybrid'), []);

  function saveLocalDebugToken() {
    const trimmed = debugTokenInput.trim();
    if (trimmed) localStorage.setItem('privaguard_appcheck_debug', trimmed);
    else localStorage.removeItem('privaguard_appcheck_debug');
    window.location.reload();
  }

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

            <div
              role="group"
              aria-label="Privacy mode"
              className="inline-flex items-center rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] p-0.5"
            >
              <button
                type="button"
                disabled={ai.running || !isOnline}
                aria-pressed={!isOnDeviceMode}
                onClick={() => setAppMode('hybrid')}
                title="Fastest optimal Hybrid AI: local redaction + on-device Nano + Gemini Cloud on masked tokens"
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
                disabled={ai.running}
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
              title={`Protection rules (${doc.redaction.vault.length} hidden in local vault)`}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] sm:gap-1.5 sm:px-2"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Rules</span>
              {doc.redaction.vault.length > 0 && (
                <span className="rounded bg-[var(--n-accent-soft)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--n-accent)]">
                  {doc.redaction.vault.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowHistoryDrawer(true)}
              title={`History (${ai.history.length} saved snapshots)`}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] sm:gap-1.5 sm:px-2"
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">History</span>
              {ai.history.length > 0 && (
                <span className="rounded bg-[var(--n-surface)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--n-text)]">
                  {ai.history.length}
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
            rawText={doc.rawText}
            onRawTextChange={doc.handleRawTextChange}
            onSelectSample={doc.handleSelectSample}
            onTextFileUpload={doc.handleTextFileUpload}
            onImageUpload={doc.handleImageUpload}
            onFileDrop={doc.handleFileDrop}
            extractingFile={doc.extractingFile}
            fileMeta={doc.fileMeta}
            onClearFileMeta={doc.handleClearFileMeta}
            originalFile={doc.originalFile}
            documentSession={doc.documentSession}
            sourceTab={sourceTab}
            onSourceTabChange={setSourceTab}
            redaction={doc.redaction}
            smartContextGuard={doc.smartContextGuard}
            onToggleSmartContextGuard={doc.handleToggleSmartContextGuard}
            contextGuardSummary={doc.contextAnalysis.summaryLabel}
            keptSafeCount={doc.contextAnalysis.keptSafeByContext.length}
            ignoredValues={doc.ignoredValues}
            onWhitelistValue={doc.handleWhitelistValue}
            onRestoreWhitelisted={doc.handleRestoreWhitelisted}
            manualPdfBoxes={doc.manualPdfBoxes}
            onAddManualBox={doc.handleAddManualBox}
            onRemoveManualBox={doc.handleRemoveManualBox}
            attachedImage={doc.attachedImage}
            imageMaskCount={doc.imageMaskCount}
            onOpenImageRedactor={doc.handleOpenImageRedactor}
            onRemoveImage={doc.handleRemoveImage}
            previewScrollRef={leftPreviewScrollRef}
            onPreviewScrollSync={handleLeftPreviewScroll}
          />

          <div ref={outputContainerRef} className="flex min-w-0 flex-col lg:h-full lg:min-h-0">
            <AnalysisOutputPanel
              outputTab={outputTab}
              onOutputTabChange={setOutputTab}
              rawText={doc.rawText}
              originalFile={doc.originalFile}
              documentSession={doc.documentSession}
              attachedImage={doc.attachedImage}
              imageMaskCount={doc.imageMaskCount}
              onOpenImageRedactor={doc.handleOpenImageRedactor}
              redaction={doc.redaction}
              maskStyle={doc.maskStyle}
              quasiRiskWarning={doc.contextAnalysis.quasiRiskWarning}
              leakCheck={doc.leakCheck}
              ignoredValues={doc.ignoredValues}
              manualPdfBoxes={doc.manualPdfBoxes}
              onWhitelistValue={doc.handleWhitelistValue}
              onRestoreWhitelisted={doc.handleRestoreWhitelisted}
              outgoingPrompt={ai.outgoingPrompt}
              task={ai.task}
              onTaskChange={ai.setTask}
              isOnDeviceMode={isOnDeviceMode}
              nanoFoundCount={doc.redaction.sourceCounts.nano}
              result={ai.result}
              streamingAudit={ai.streamingAudit}
              runMetrics={ai.runMetrics}
              isHistoricalView={ai.isHistoricalView}
              displayedMarkdown={ai.displayedMarkdown}
              running={ai.running}
              errorMsg={ai.errorMsg}
              vault={ai.combinedVault}
              vaultLookup={ai.vaultLookup}
              rehydrate={ai.rehydrate}
              onToggleRehydrate={ai.handleToggleRehydrate}
              savingHistory={ai.savingHistory}
              savedNotice={ai.savedNotice}
              onSaveToFirestore={ai.handleSaveToFirestore}
              copied={ai.copied}
              onCopyReport={ai.handleCopyReport}
              exportingSafeFile={doc.exportingSafeFile}
              exportNotice={doc.exportNotice}
              onExportSafeDocument={doc.handleExportSafeDocument}
              onRunPipeline={ai.handleRunPipeline}
              onStop={ai.handleStop}
              onSwitchToHybrid={handleSwitchToHybrid}
              followUps={ai.followUps}
              followUpStreaming={ai.followUpStreaming}
              followUpRunning={ai.followUpRunning}
              onSendFollowUp={ai.handleSendFollowUp}
              previewScrollRef={rightPreviewScrollRef}
              onPreviewScrollSync={handleRightPreviewScroll}
            />
          </div>
        </div>
      </main>

      {showHistoryDrawer && (
        <Suspense fallback={null}>
          <HistoryDrawer
            history={ai.history}
            firestoreError={ai.firestoreError}
            onSelect={ai.handleSelectHistory}
            onDelete={ai.handleDeleteHistory}
            onClose={() => setShowHistoryDrawer(false)}
          />
        </Suspense>
      )}

      {showRulesDrawer && (
        <Suspense fallback={null}>
          <ProtectionDrawer
            redactionProfile={doc.redactionProfile}
            onSelectProfile={doc.handleSelectProfile}
            maskStyle={doc.maskStyle}
            onSelectMaskStyle={doc.setMaskStyle}
            categories={doc.categories}
            onToggleCategory={doc.handleToggleCategory}
            smartContextGuard={doc.smartContextGuard}
            onToggleSmartContextGuard={doc.handleToggleSmartContextGuard}
            customTerms={doc.customTerms}
            onAddCustomTerm={doc.handleAddCustomTerm}
            onRemoveCustomTerm={doc.handleRemoveCustomTerm}
            redaction={doc.redaction}
            ignoredValues={doc.ignoredValues}
            onWhitelistValue={doc.handleWhitelistValue}
            onRestoreWhitelisted={doc.handleRestoreWhitelisted}
            nanoStatus={nanoStatus}
            isLocalhost={isLocalhost}
            onOpenDebugModal={() => setShowDebugModal(true)}
            onClose={() => setShowRulesDrawer(false)}
          />
        </Suspense>
      )}

      {doc.showImageRedactor && doc.attachedImage && (
        <Suspense fallback={null}>
          <ImageRedactorModal
            image={doc.attachedImage}
            extraTerms={doc.extraTerms}
            categories={doc.categories}
            onApply={doc.handleApplyImageRedaction}
            onClose={doc.handleCloseImageRedactor}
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
