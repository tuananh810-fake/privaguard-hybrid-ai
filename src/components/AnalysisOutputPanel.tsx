import React, { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FileWarning,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  AnalysisTask,
  AttachedImage,
  FollowUpMessage,
  HybridResponse,
  PartialStructuredAudit,
} from '../services/hybridAI';
import type { RedactionResult, VaultEntry } from '../services/piiVault';
import { formatTextWithMaskStyle, type MaskStyle } from '../services/sensitivityEngine';
import type { ManualPdfBox, SafeDocumentExportFormat } from '../services/fileRedactor';
import type { DocumentSession } from '../services/documentSession';
import { ExportMenuButton, ExportMenuOption } from './ExportMenuButton';
import { SafeDocumentView } from './output/SafeDocumentView';
import type { RunMetrics } from './output/AiCheckView';

const AiCheckView = lazy(() =>
  import('./output/AiCheckView').then((m) => ({ default: m.AiCheckView }))
);

let exportEnginesPrefetched = false;
function prefetchExportEngines(): void {
  if (exportEnginesPrefetched) return;
  exportEnginesPrefetched = true;
  void import('../services/fileRedactor').catch(() => {});
  void import('pdf-lib').catch(() => {});
}

let aiViewPrefetched = false;
function prefetchAiCheckView(): void {
  if (aiViewPrefetched) return;
  aiViewPrefetched = true;
  void import('./output/AiCheckView').catch(() => {});
  void import('../services/hybridAI').catch(() => {});
}

export type OutputTabKey = 'safe_doc' | 'ai_check';
export type { RunMetrics };

export interface AnalysisOutputPanelProps {
  outputTab: OutputTabKey;
  onOutputTabChange: (tab: OutputTabKey) => void;
  rawText: string;
  originalFile: File | null;
  documentSession: DocumentSession | null;
  attachedImage: AttachedImage | null;
  imageMaskCount: number;
  onOpenImageRedactor: () => void;
  redaction: RedactionResult;
  maskStyle: MaskStyle;
  quasiRiskWarning?: string | null;
  leakCheck: number;
  ignoredValues: string[];
  manualPdfBoxes: ManualPdfBox[];
  onWhitelistValue: (val: string) => void;
  onRestoreWhitelisted: (val: string) => void;
  outgoingPrompt: string;
  task: AnalysisTask;
  onTaskChange: (t: AnalysisTask) => void;
  isOnDeviceMode: boolean;
  nanoFoundCount: number;
  result: HybridResponse | null;
  streamingAudit: PartialStructuredAudit | null;
  runMetrics: RunMetrics | null;
  isHistoricalView: boolean;
  displayedMarkdown: string;
  running: boolean;
  errorMsg: string | null;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
  rehydrate: boolean;
  onToggleRehydrate: () => void;
  savingHistory: boolean;
  savedNotice: string | null;
  onSaveToFirestore: () => void;
  copied: boolean;
  onCopyReport: () => void;
  exportingSafeFile: boolean;
  exportNotice: string | null;
  onExportSafeDocument: (format: SafeDocumentExportFormat) => void;
  onRunPipeline: () => void;
  onStop: () => void;
  onSwitchToHybrid: () => void;
  followUps: FollowUpMessage[];
  followUpStreaming: string;
  followUpRunning: boolean;
  onSendFollowUp: (question: string) => void;
  previewScrollRef?: React.RefObject<HTMLDivElement | null>;
  onPreviewScrollSync?: (scrollTop: number) => void;
}

export const AnalysisOutputPanel: React.FC<AnalysisOutputPanelProps> = memo(
  ({
    outputTab,
    onOutputTabChange,
    rawText,
    originalFile,
    documentSession,
    attachedImage,
    imageMaskCount,
    onOpenImageRedactor,
    redaction,
    maskStyle,
    quasiRiskWarning,
    leakCheck,
    ignoredValues,
    manualPdfBoxes,
    onWhitelistValue,
    onRestoreWhitelisted,
    outgoingPrompt,
    task,
    onTaskChange,
    isOnDeviceMode,
    nanoFoundCount,
    result,
    streamingAudit,
    runMetrics,
    isHistoricalView,
    displayedMarkdown,
    running,
    errorMsg,
    vault,
    vaultLookup,
    rehydrate,
    onToggleRehydrate,
    savingHistory,
    savedNotice,
    onSaveToFirestore,
    copied,
    onCopyReport,
    exportingSafeFile,
    exportNotice,
    onExportSafeDocument,
    onRunPipeline,
    onStop,
    onSwitchToHybrid,
    followUps,
    followUpStreaming,
    followUpRunning,
    onSendFollowUp,
    previewScrollRef,
    onPreviewScrollSync,
  }) => {
    const [safeCopied, setSafeCopied] = useState(false);

    const isNanoUnavailable = Boolean(result?.nanoUnavailable || result?.wasMockEcho);
    const hasVaultItems = vault.length > 0;
    const totalProtected = redaction.vault.length + manualPdfBoxes.length;
    const effectiveRehydrate = rehydrate && hasVaultItems && !isHistoricalView && !isNanoUnavailable;

    const originalFileName = originalFile?.name ?? null;
    const originalFileExt = originalFileName?.split('.').pop()?.toLowerCase() || '';

    async function handleCopySafeText() {
      if (!redaction.redactedText) return;
      try {
        await navigator.clipboard.writeText(formatTextWithMaskStyle(redaction.redactedText, maskStyle));
        setSafeCopied(true);
        setTimeout(() => setSafeCopied(false), 1800);
      } catch {
        // ignore clipboard permission errors
      }
    }

    const handleOpenAiCheck = useCallback(() => {
      onOutputTabChange('ai_check');
      if (!result && !running && rawText.trim()) {
        onRunPipeline();
      }
    }, [onOutputTabChange, result, running, rawText, onRunPipeline]);

    const safeDocumentExportOptions = useMemo<ExportMenuOption[]>(() => {
      const ext = originalFileExt;
      const opts: ExportMenuOption[] = [];
      if (originalFileName && ext) {
        opts.push({
          id: 'original',
          label: `Keep original (.${ext})`,
          hint:
            ext === 'pdf'
              ? 'Original PDF layout · solid redaction bars · 0 hidden text'
              : ext === 'docx'
                ? 'Original Word layout · shaded tokens · metadata scrubbed'
                : ext === 'xlsx'
                  ? 'Original Excel workbook · cells redacted · metadata scrubbed'
                  : ext === 'csv'
                    ? 'Original CSV table · RFC-4180 cell-safe redaction'
                    : `Format-preserved safe-${originalFileName}`,
          highlight: true,
        });
      }
      opts.push(
        {
          id: 'pdf',
          label: 'Export as .pdf',
          hint: 'Clean redacted PDF · 0 hidden text layer',
          highlight: !originalFileName,
        },
        {
          id: 'docx',
          label: 'Export as .docx',
          hint: 'Sanitized Word document with shaded safe tokens',
        },
        { id: 'md', label: 'Export as .md', hint: 'Sanitized Markdown' },
        { id: 'txt', label: 'Export as .txt', hint: 'Sanitized plain text' },
        { id: 'json', label: 'Export as .json', hint: 'Syntax-safe JSON' }
      );
      return opts;
    }, [originalFileName, originalFileExt]);

    const hasContent = Boolean(rawText.trim() || originalFile);
    const canExport = Boolean(hasContent && !isHistoricalView);
    const isScannedPdfUnmasked = Boolean(
      documentSession?.pdf &&
        documentSession.pdf.scannedPagesCount === documentSession.pdf.pageCount &&
        documentSession.pdf.pageCount > 0 &&
        manualPdfBoxes.length === 0
    );

    return (
      <section className="flex min-h-[520px] min-w-0 flex-col bg-[var(--n-bg)] px-5 py-4 sm:px-7 lg:h-full lg:min-h-0 lg:overflow-hidden lg:px-7">
        {/* Hero Safe Output Header + Always-Active 1-Click Export Bar */}
        <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="text-[20px] font-bold tracking-tight text-[var(--n-text)]">
              Safe Output
            </h2>
            {hasContent &&
              (isScannedPdfUnmasked ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--n-warn-border)] bg-[var(--n-warn-soft)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--n-warn)]">
                  <AlertTriangle className="h-3 w-3" />
                  Scanned PDF · use Cover area
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--n-accent)]">
                  <CheckCircle2 className="h-3 w-3" />
                  {totalProtected} hidden · {leakCheck === 0 ? '0 leaks' : `${leakCheck} left`}
                </span>
              ))}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopySafeText}
              disabled={!redaction.redactedText}
              title="Copy sanitized safe text to paste anywhere"
              className="inline-flex min-h-[30px] items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {safeCopied ? (
                <Check className="h-3.5 w-3.5 text-[var(--n-accent)]" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-[var(--n-muted)]" />
              )}
              {safeCopied ? 'Copied' : 'Copy safe'}
            </button>

            <ExportMenuButton
              label="Export safe file"
              variant="primary"
              options={safeDocumentExportOptions}
              busy={exportingSafeFile}
              disabled={!canExport}
              align="right"
              placement="down"
              onPrefetch={prefetchExportEngines}
              title="Download your sanitized document immediately in your chosen format"
              onSelect={(fmt) => onExportSafeDocument(fmt as SafeDocumentExportFormat)}
            />
          </div>
        </div>

        {/* 2 Clean Tabs: Safe Document (Primary) | AI Risk Check (Optional Hybrid AI) */}
        <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--n-border)] pb-2">
          <div className="flex items-center gap-1" role="tablist" aria-label="Safe output view">
            <button
              type="button"
              role="tab"
              aria-selected={outputTab === 'safe_doc'}
              onClick={() => onOutputTabChange('safe_doc')}
              className={`inline-flex min-h-[28px] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12.5px] font-medium transition ${
                outputTab === 'safe_doc'
                  ? 'bg-[var(--n-accent-soft)] text-[var(--n-accent)]'
                  : 'text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Safe document
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={outputTab === 'ai_check'}
              onMouseEnter={prefetchAiCheckView}
              onFocus={prefetchAiCheckView}
              onClick={() => onOutputTabChange('ai_check')}
              className={`inline-flex min-h-[28px] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-[12.5px] font-medium transition ${
                outputTab === 'ai_check'
                  ? 'bg-[var(--n-surface)] text-[var(--n-text)]'
                  : 'text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--n-accent)]" />
              AI risk check
              {running && <RefreshCw className="h-3 w-3 animate-spin text-[var(--n-accent)]" />}
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-[var(--n-muted)]">
            {outputTab === 'safe_doc' && !originalFile && hasVaultItems && hasContent && (
              <button
                type="button"
                onClick={onToggleRehydrate}
                className="inline-flex min-h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)]"
              >
                {effectiveRehydrate ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                {effectiveRehydrate ? 'Hide originals' : 'Peek all'}
              </button>
            )}
            {nanoFoundCount > 0 && hasContent && (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--n-surface)] px-1.5 py-0.5 text-[11px] text-[var(--n-text)]">
                <Cpu className="h-3 w-3 text-[var(--n-accent)]" />+{nanoFoundCount} Nano
              </span>
            )}
            {hasContent && (
              <span className="font-mono tabular-nums">
                {redaction.shieldTimeMs < 1 ? '<1ms' : `${redaction.shieldTimeMs}ms`} local
              </span>
            )}
          </div>
        </div>

        {/* Export / Save confirmation notice */}
        {(exportNotice || savedNotice) && (
          <div
            aria-live="polite"
            className="mb-2.5 flex shrink-0 flex-wrap items-center gap-3 rounded-md border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-3 py-1.5 text-[12px] text-[var(--n-accent)]"
          >
            {exportNotice && (
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {exportNotice}
              </span>
            )}
            {savedNotice && (
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {savedNotice}
              </span>
            )}
          </div>
        )}

        {/* Error Callout */}
        {errorMsg && (
          <div
            role="alert"
            className="mb-2.5 shrink-0 rounded-lg border border-[var(--n-danger-border)] bg-[var(--n-danger-soft)] p-3 text-[13px] text-[var(--n-danger)]"
          >
            <div className="mb-0.5 flex items-center gap-1.5 font-semibold">
              <FileWarning className="h-4 w-4" />
              Something went wrong
            </div>
            <p className="leading-relaxed">{errorMsg}</p>
          </div>
        )}

        {outputTab === 'safe_doc' ? (
          <SafeDocumentView
            rawText={rawText}
            originalFile={originalFile}
            documentSession={documentSession}
            attachedImage={attachedImage}
            imageMaskCount={imageMaskCount}
            onOpenImageRedactor={onOpenImageRedactor}
            redaction={redaction}
            maskStyle={maskStyle}
            quasiRiskWarning={quasiRiskWarning}
            ignoredValues={ignoredValues}
            manualPdfBoxes={manualPdfBoxes}
            onWhitelistValue={onWhitelistValue}
            onRestoreWhitelisted={onRestoreWhitelisted}
            hasContent={hasContent}
            effectiveRehydrate={effectiveRehydrate}
            vault={vault}
            vaultLookup={vaultLookup}
            hasResult={Boolean(result)}
            running={running}
            onOpenAiCheck={handleOpenAiCheck}
            onPrefetchAiView={prefetchAiCheckView}
            previewScrollRef={previewScrollRef}
            onPreviewScrollSync={onPreviewScrollSync}
          />
        ) : (
          <Suspense
            fallback={
              <div className="flex min-h-[200px] flex-1 items-center justify-center gap-2 text-[13px] text-[var(--n-muted)]">
                <RefreshCw className="h-4 w-4 animate-spin text-[var(--n-accent)]" />
                Loading AI risk check…
              </div>
            }
          >
            <AiCheckView
              rawText={rawText}
              outgoingPrompt={outgoingPrompt}
              task={task}
              onTaskChange={onTaskChange}
              isOnDeviceMode={isOnDeviceMode}
              result={result}
              streamingAudit={streamingAudit}
              runMetrics={runMetrics}
              isHistoricalView={isHistoricalView}
              displayedMarkdown={displayedMarkdown}
              running={running}
              vault={vault}
              vaultLookup={vaultLookup}
              effectiveRehydrate={effectiveRehydrate}
              hasVaultItems={hasVaultItems}
              onToggleRehydrate={onToggleRehydrate}
              savingHistory={savingHistory}
              onSaveToFirestore={onSaveToFirestore}
              copied={copied}
              onCopyReport={onCopyReport}
              onRunPipeline={onRunPipeline}
              onStop={onStop}
              onSwitchToHybrid={onSwitchToHybrid}
              followUps={followUps}
              followUpStreaming={followUpStreaming}
              followUpRunning={followUpRunning}
              onSendFollowUp={onSendFollowUp}
            />
          </Suspense>
        )}
      </section>
    );
  }
);

AnalysisOutputPanel.displayName = 'AnalysisOutputPanel';
