import React, { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Cloud,
  Code2,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FileWarning,
  Lock,
  Play,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  AnalysisTask,
  extractRiskBanner,
  FollowUpMessage,
  HybridResponse,
  PartialStructuredAudit,
  StructuredAuditReport,
} from '../services/hybridAI';
import { RedactionResult, rehydrateLocally, SourceCounts, VaultEntry } from '../services/piiVault';
import type { ManualPdfBox, SafeDocumentExportFormat } from '../services/fileRedactor';
import type { DocumentSession } from '../services/documentSession';
import { HighlightedRedactedText, RichOutput } from './RichOutput';
import { ExportMenuButton, ExportMenuOption } from './ExportMenuButton';

const DocumentPreviewPane = lazy(() =>
  import('./DocumentPreviewPane').then((m) => ({ default: m.DocumentPreviewPane }))
);

let exportEnginesPrefetched = false;
function prefetchExportEngines(): void {
  if (exportEnginesPrefetched) return;
  exportEnginesPrefetched = true;
  void import('../services/fileRedactor').catch(() => {});
  void import('pdf-lib').catch(() => {});
}

export type OutputTabKey = 'safe_doc' | 'ai_check';

export const TASK_OPTIONS: { key: AnalysisTask; label: string }[] = [
  { key: 'risk_audit', label: 'Risk audit' },
  { key: 'executive', label: 'Summary' },
  { key: 'action_plan', label: 'Action plan' },
];

export interface RunMetrics {
  sourceCounts: SourceCounts;
  bytesSentToCloud: number;
  rawPiiBytesSent: number;
  shieldTimeMs: number;
  sentPayloadText: string;
  sentVaultCount: number;
  sentBytesShielded: number;
  sentLeakCount: number;
}

interface AnalysisOutputPanelProps {
  outputTab: OutputTabKey;
  onOutputTabChange: (tab: OutputTabKey) => void;
  rawText: string;
  originalFile: File | null;
  documentSession: DocumentSession | null;
  redaction: RedactionResult;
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

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatEngineLabel(result: HybridResponse): string {
  if (result.inferenceSource === 'ON_DEVICE') {
    return 'On-Device (Gemini Nano)';
  }
  const cleanModel = result.modelUsed.replace(/\s*\(Cloud\)\s*$/i, '').trim() || 'gemini-3.5-flash-lite';
  return `Hybrid Cloud (${cleanModel})`;
}

const EMPTY_VAULT: VaultEntry[] = [];
const EMPTY_VAULT_LOOKUP: Record<string, VaultEntry> = {};

const SEVERITY_BADGE: Record<string, string> = {
  CRITICAL: 'bg-[var(--n-danger-soft)] text-[var(--n-danger)]',
  HIGH: 'bg-[var(--n-warn-soft)] text-[var(--n-warn)]',
  MEDIUM: 'bg-[var(--n-warn-soft)] text-[var(--n-warn)]',
  LOW: 'bg-[var(--n-accent-soft)] text-[var(--n-accent)]',
};

const StructuredAuditView: React.FC<{
  report: StructuredAuditReport | PartialStructuredAudit;
  rehydrate: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
  streaming?: boolean;
}> = memo(({ report, rehydrate, vault, vaultLookup, streaming = false }) => {
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  useEffect(() => {
    if (!streaming) setChecked({});
  }, [report, streaming]);
  const completedCount = Object.values(checked).filter(Boolean).length;
  const format = (s: string) => (rehydrate ? rehydrateLocally(s, vault) : s);

  const score = report.riskScore ?? 0;
  const hasScore = report.riskScore !== undefined;
  const barColor =
    score >= 75
      ? 'bg-[var(--n-danger)]'
      : score >= 40
        ? 'bg-[var(--n-warn)]'
        : 'bg-[var(--n-accent)]';

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--n-text)]">
            <ShieldAlert className="h-4 w-4 text-[var(--n-warn)]" />
            <span>Risk level:</span>
            {report.riskLevel ? (
              <span
                className={`rounded px-2 py-0.5 text-[12px] font-medium ${SEVERITY_BADGE[report.riskLevel]}`}
              >
                {report.riskLevel.charAt(0) + report.riskLevel.slice(1).toLowerCase()}
              </span>
            ) : (
              <span className="rounded bg-[var(--n-border)] px-2 py-0.5 text-[12px] font-normal text-[var(--n-muted)]">
                Evaluating…
              </span>
            )}
          </div>
          <span className="font-mono text-[12.5px] tabular-nums text-[var(--n-muted)]">
            {hasScore ? `Score ${score}/100` : 'Scoring…'}
          </span>
        </div>

        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--n-border)]">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${hasScore ? score : 25}%` }}
          />
        </div>

        {report.summary ? (
          <div className="mt-3 text-[14px] leading-[1.6] text-[var(--n-text)]">
            <HighlightedRedactedText text={format(report.summary)} vaultLookup={vaultLookup} />
            {streaming && report.findings.length === 0 && (
              <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-[var(--n-accent)] align-middle" />
            )}
          </div>
        ) : streaming ? (
          <div className="mt-3 h-4 w-3/4 animate-pulse rounded bg-[var(--n-border)]" />
        ) : null}

        {report.complianceFrameworks.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {report.complianceFrameworks.map((fw) => (
              <span
                key={fw}
                className="rounded border border-[var(--n-border)] bg-[var(--n-bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--n-muted)]"
              >
                {fw}
              </span>
            ))}
          </div>
        )}
      </div>

      {(report.findings.length > 0 || streaming) && (
        <div>
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-semibold tracking-tight text-[var(--n-text)]">
              Key findings
            </h3>
            {streaming && (
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--n-accent)]">
                <RefreshCw className="h-3 w-3 animate-spin" />
                Streaming live…
              </span>
            )}
          </div>
          {report.findings.length > 0 ? (
            <div className="space-y-3">
              {report.findings.map((f, idx) => (
                <div
                  key={idx}
                  className="border-b border-[var(--n-border)] pb-3 last:border-b-0 last:pb-0"
                >
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words text-[14px] font-medium text-[var(--n-text)]">
                      <HighlightedRedactedText text={format(f.title)} vaultLookup={vaultLookup} inline />
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${SEVERITY_BADGE[f.severity]}`}
                    >
                      {f.severity.charAt(0) + f.severity.slice(1).toLowerCase()}
                    </span>
                  </div>
                  {f.detail && (
                    <div className="min-w-0 break-words text-[13.5px] leading-[1.6] text-[var(--n-muted)]">
                      <HighlightedRedactedText text={format(f.detail)} vaultLookup={vaultLookup} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="h-4 w-2/3 animate-pulse rounded bg-[var(--n-border)]" />
              <div className="h-3.5 w-full animate-pulse rounded bg-[var(--n-border)]/70" />
            </div>
          )}
        </div>
      )}

      {report.remediations.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[15px] font-semibold tracking-tight text-[var(--n-text)]">
              Recommended next steps
            </h3>
            <span className="font-mono text-[12px] tabular-nums text-[var(--n-muted)]">
              {completedCount}/{report.remediations.length} done
            </span>
          </div>
          <div className="space-y-1.5">
            {report.remediations.map((r, idx) => {
              const isDone = Boolean(checked[idx]);
              return (
                <label
                  key={idx}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-[14px] transition hover:bg-[var(--n-surface)] ${
                    isDone ? 'text-[var(--n-muted)] line-through' : 'text-[var(--n-text)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isDone}
                    onChange={() => setChecked((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    className="mt-1 h-4 w-4 rounded accent-[var(--n-accent)]"
                  />
                  <div className="flex-1 leading-[1.55]">
                    <HighlightedRedactedText text={format(r.step)} vaultLookup={vaultLookup} />
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});

StructuredAuditView.displayName = 'StructuredAuditView';

const FollowUpThread: React.FC<{
  followUps: FollowUpMessage[];
  followUpStreaming: string;
  rehydrate: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
}> = memo(({ followUps, followUpStreaming, rehydrate, vault, vaultLookup }) => {
  if (followUps.length === 0 && !followUpStreaming) return null;

  return (
    <div className="mt-6 space-y-4 border-t border-[var(--n-border)] pt-5">
      {followUps.map((msg) => {
        const text = rehydrate ? rehydrateLocally(msg.text, vault) : msg.text;
        return (
          <div key={msg.id}>
            {msg.role === 'user' ? (
              <p className="rounded-lg bg-[var(--n-surface)] px-3.5 py-2 text-[13.5px] font-medium text-[var(--n-text)]">
                {text}
              </p>
            ) : (
              <div className="pl-1">
                <RichOutput markdown={text} vaultLookup={vaultLookup} />
              </div>
            )}
          </div>
        );
      })}
      {followUpStreaming && (
        <div className="pl-1">
          <RichOutput
            markdown={rehydrate ? rehydrateLocally(followUpStreaming, vault) : followUpStreaming}
            vaultLookup={vaultLookup}
          />
        </div>
      )}
    </div>
  );
});

FollowUpThread.displayName = 'FollowUpThread';

export const AnalysisOutputPanel: React.FC<AnalysisOutputPanelProps> = memo(
  ({
    outputTab,
    onOutputTabChange,
    rawText,
    originalFile,
    documentSession,
    redaction,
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
    const [question, setQuestion] = useState('');
    const [safeCopied, setSafeCopied] = useState(false);
    const [showPayload, setShowPayload] = useState(false);

    const isNanoUnavailable = Boolean(result?.nanoUnavailable || result?.wasMockEcho);
    const hasVaultItems = vault.length > 0;
    const totalProtected = redaction.vault.length + manualPdfBoxes.length;
    const effectiveRehydrate = rehydrate && hasVaultItems && !isHistoricalView && !isNanoUnavailable;
    const effectiveVaultLookup = isHistoricalView || isNanoUnavailable ? undefined : vaultLookup;

    const originalFileName = originalFile?.name ?? null;
    const originalFileExt = originalFileName?.split('.').pop()?.toLowerCase() || '';

    async function handleCopySafeText() {
      if (!redaction.redactedText) return;
      try {
        await navigator.clipboard.writeText(redaction.redactedText);
        setSafeCopied(true);
        setTimeout(() => setSafeCopied(false), 1800);
      } catch {
        // ignore clipboard permission errors
      }
    }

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

    const riskBanner = useMemo(
      () =>
        !isNanoUnavailable && !result?.structuredAudit && displayedMarkdown
          ? extractRiskBanner(displayedMarkdown)
          : null,
      [isNanoUnavailable, result?.structuredAudit, displayedMarkdown]
    );

    function handleFollowUpSubmit(e: React.FormEvent) {
      e.preventDefault();
      const q = question.trim();
      if (!q || followUpRunning || running || isHistoricalView || isNanoUnavailable) return;
      setQuestion('');
      onSendFollowUp(q);
    }

    const hasContent = Boolean(rawText.trim() || originalFile);
    const canExport = Boolean(hasContent && !isHistoricalView);

    return (
      <section className="flex min-h-[520px] min-w-0 flex-col bg-[var(--n-bg)] px-5 py-4 sm:px-7 lg:h-full lg:min-h-0 lg:overflow-hidden lg:px-7">
        {/* Hero Safe Output Header + Always-Active 1-Click Export Bar */}
        <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="text-[20px] font-bold tracking-tight text-[var(--n-text)]">
              Safe Output
            </h2>
            {hasContent && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--n-accent)]">
                <CheckCircle2 className="h-3 w-3" />
                {totalProtected} hidden · {leakCheck === 0 ? '0 leaks' : `${leakCheck} left`}
              </span>
            )}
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

        {/* TAB 1: SAFE DOCUMENT (Instant Redacted File / Text Preview — Zero AI Wait!) */}
        {outputTab === 'safe_doc' ? (
          <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
            {originalFile ? (
              <Suspense
                fallback={
                  <div className="flex min-h-[180px] items-center justify-center gap-2 text-[13px] text-[var(--n-muted)]">
                    <RefreshCw className="h-4 w-4 animate-spin text-[var(--n-accent)]" />
                    Preparing redacted preview…
                  </div>
                }
              >
                <DocumentPreviewPane
                  file={originalFile}
                  documentSession={documentSession}
                  rawText={rawText}
                  vault={redaction.vault}
                  ignoredValues={ignoredValues}
                  manualPdfBoxes={manualPdfBoxes}
                  lockedVisualMode="redacted"
                  allowDrawBox={false}
                  showPageStrip={false}
                  scrollContainerRef={previewScrollRef}
                  onScrollSync={onPreviewScrollSync}
                  onWhitelistValue={onWhitelistValue}
                  onRestoreWhitelisted={onRestoreWhitelisted}
                />
              </Suspense>
            ) : hasContent ? (
              <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)]/45 p-3.5 text-[14px] leading-[1.65] text-[var(--n-text)]">
                <HighlightedRedactedText
                  text={
                    effectiveRehydrate
                      ? rehydrateLocally(redaction.redactedText, vault)
                      : redaction.redactedText
                  }
                  vaultLookup={vaultLookup}
                />
              </div>
            ) : (
              <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-[var(--n-border)] bg-[var(--n-surface)]/30 px-6 text-center">
                <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--n-accent-soft)] text-[var(--n-accent)]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <h3 className="text-[14.5px] font-semibold text-[var(--n-text)]">
                  Ready to sanitize locally
                </h3>
                <p className="mt-1 max-w-xs text-[12.5px] leading-relaxed text-[var(--n-muted)]">
                  Upload a file or paste confidential text on the left. Your redacted document will appear here immediately for 1-click export.
                </p>
              </div>
            )}

            {/* Subtle Footer Prompt for Optional AI Risk Check (only when content exists) */}
            {hasContent && (
              <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--n-border)] pt-2 text-[12px]">
                <span className="text-[var(--n-muted)]">
                  Optional: check compliance risks on masked tokens (0 B raw PII)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onOutputTabChange('ai_check');
                    if (!result && !running && rawText.trim()) {
                      onRunPipeline();
                    }
                  }}
                  disabled={!rawText.trim() || running}
                  className="inline-flex min-h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:border-[var(--n-accent)] hover:text-[var(--n-accent)] disabled:opacity-40"
                >
                  <Sparkles className="h-3 w-3 text-[var(--n-accent)]" />
                  {result ? 'View AI risk check' : 'Run AI risk check'}
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        ) : (
          /* TAB 2: OPTIONAL ON-DEMAND HYBRID AI RISK CHECK */
          <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
            {/* Compact AI Control Bar */}
            <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2">
              <div className="flex items-center gap-1">
                {TASK_OPTIONS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    disabled={running}
                    onClick={() => onTaskChange(t.key)}
                    className={`rounded px-2 py-0.5 text-[12px] font-medium transition ${
                      task === t.key
                        ? 'bg-[var(--n-bg)] text-[var(--n-text)] shadow-2xs ring-1 ring-[var(--n-border)]'
                        : 'text-[var(--n-muted)] hover:text-[var(--n-text)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowPayload((v) => !v)}
                  title="Inspect the exact 0-PII text sent to Gemini"
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] font-medium transition ${
                    showPayload
                      ? 'bg-[var(--n-bg)] text-[var(--n-text)]'
                      : 'text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  Payload
                </button>

                {running ? (
                  <button
                    type="button"
                    onClick={onStop}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--n-danger-border)] bg-[var(--n-danger-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-danger)]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onRunPipeline}
                    disabled={!rawText.trim()}
                    title="Shortcut: Ctrl + Enter"
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--n-accent)] px-3 py-1 text-[12px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)] disabled:opacity-45"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    {result ? 'Re-check' : 'Run check'}
                  </button>
                )}
              </div>
            </div>

            {/* Collapsible Zero-PII Outgoing Payload Proof */}
            {showPayload && (
              <div className="mb-3 max-h-40 shrink-0 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--n-text)]">
                <div className="mb-1.5 flex items-center justify-between font-sans text-[11.5px] font-medium text-[var(--n-accent)]">
                  <span>Exact AI payload (0 B raw PII):</span>
                  <button
                    type="button"
                    onClick={() => setShowPayload(false)}
                    className="text-[var(--n-muted)] hover:text-[var(--n-text)]"
                  >
                    Hide
                  </button>
                </div>
                <pre className="whitespace-pre-wrap break-words">{outgoingPrompt}</pre>
              </div>
            )}

            {/* Historical Snapshot Banner */}
            {result && isHistoricalView && (
              <div
                role="status"
                className="mb-2.5 flex shrink-0 items-center gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-1.5 text-[12px] text-[var(--n-muted)]"
              >
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--n-accent)]" />
                <span>Saved anonymized snapshot · Original secrets were never persisted</span>
              </div>
            )}

            {/* Compact Telemetry Strip */}
            {result && runMetrics && !isHistoricalView && !isNanoUnavailable && (
              <div className="mb-3 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2 text-[11.5px] text-[var(--n-muted)]">
                <span className="inline-flex items-center gap-1 font-medium text-[var(--n-text)]">
                  {result.inferenceSource === 'ON_DEVICE' ? (
                    <Cpu className="h-3.5 w-3.5 text-[var(--n-accent)]" />
                  ) : (
                    <Cloud className="h-3.5 w-3.5 text-[var(--n-accent)]" />
                  )}
                  {formatEngineLabel(result)}
                </span>
                <span className="font-mono tabular-nums">
                  TTFT {formatDuration(result.ttftMs)} · Total {formatDuration(result.latencyMs)}
                </span>
                <span className="font-mono tabular-nums text-[var(--n-accent)]">
                  Raw PII sent: {runMetrics.rawPiiBytesSent} B
                </span>
                {result.cached && (
                  <span className="rounded bg-[var(--n-accent-soft)] px-1.5 py-0.2 text-[var(--n-accent)]">
                    Cached
                  </span>
                )}
              </div>
            )}

            {/* On-Device Nano Unavailable Notice */}
            {isNanoUnavailable && (
              <div
                role="status"
                className="mb-3 shrink-0 rounded-lg border border-[var(--n-warn-border)] bg-[var(--n-warn-soft)] p-3.5 text-[13px] text-[var(--n-warn)]"
              >
                <div className="mb-1 flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  On-device Gemini Nano is not downloaded in this browser
                </div>
                <p className="leading-relaxed">
                  <strong>On-Device</strong> mode blocked all network traffic (<strong>0 B</strong> sent).
                  Your safe file export still works 100% offline — or switch to <strong>Hybrid</strong> to run the AI check on masked tokens.
                </p>
                <button
                  type="button"
                  onClick={onSwitchToHybrid}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-[var(--n-accent)] px-3 py-1 text-[12px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)]"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  Switch to Hybrid
                </button>
              </div>
            )}

            {riskBanner && (
              <div className="mb-2.5 flex shrink-0 items-start gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3.5 py-2.5 text-[13.5px]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--n-warn)]" />
                <div>
                  <span className="font-semibold text-[var(--n-text)]">
                    Risk level: {riskBanner.level.charAt(0) + riskBanner.level.slice(1).toLowerCase()}
                  </span>
                  {riskBanner.summary && (
                    <span className="ml-1.5 text-[var(--n-muted)]">{riskBanner.summary}</span>
                  )}
                </div>
              </div>
            )}

            {/* Scrollable AI Reading Area */}
            <div className="min-h-0 flex-1 overflow-y-auto pb-2">
              {isNanoUnavailable ? null : result?.structuredAudit ? (
                <>
                  <StructuredAuditView
                    report={result.structuredAudit}
                    rehydrate={effectiveRehydrate}
                    vault={isHistoricalView ? EMPTY_VAULT : vault}
                    vaultLookup={effectiveVaultLookup ?? EMPTY_VAULT_LOOKUP}
                  />
                  <FollowUpThread
                    followUps={followUps}
                    followUpStreaming={followUpStreaming}
                    rehydrate={effectiveRehydrate}
                    vault={isHistoricalView ? EMPTY_VAULT : vault}
                    vaultLookup={effectiveVaultLookup ?? EMPTY_VAULT_LOOKUP}
                  />
                </>
              ) : running && streamingAudit ? (
                <StructuredAuditView
                  report={streamingAudit}
                  rehydrate={effectiveRehydrate}
                  vault={isHistoricalView ? EMPTY_VAULT : vault}
                  vaultLookup={effectiveVaultLookup ?? EMPTY_VAULT_LOOKUP}
                  streaming
                />
              ) : displayedMarkdown ? (
                <>
                  <RichOutput
                    markdown={displayedMarkdown}
                    vaultLookup={effectiveVaultLookup}
                    isHistorical={isHistoricalView}
                  />
                  {running && (
                    <span className="mt-2 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-[var(--n-accent)]" />
                  )}
                  <FollowUpThread
                    followUps={followUps}
                    followUpStreaming={followUpStreaming}
                    rehydrate={effectiveRehydrate}
                    vault={isHistoricalView ? EMPTY_VAULT : vault}
                    vaultLookup={effectiveVaultLookup ?? EMPTY_VAULT_LOOKUP}
                  />
                </>
              ) : running ? (
                <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 text-center">
                  <RefreshCw className="h-5 w-5 animate-spin text-[var(--n-accent)]" />
                  <p className="text-[14px] font-medium text-[var(--n-text)]">
                    Shielded {vault.length} private item{vault.length === 1 ? '' : 's'} on this device
                  </p>
                  <p className="text-[12.5px] text-[var(--n-muted)]">
                    {isOnDeviceMode ? 'Running on-device Gemini Nano…' : 'Streaming AI risk brief on masked tokens…'}
                  </p>
                </div>
              ) : (
                <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-4 text-center">
                  <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--n-accent-soft)] text-[var(--n-accent)]">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <h3 className="text-[15.5px] font-semibold text-[var(--n-text)]">
                    Optional Hybrid AI Risk Check
                  </h3>
                  <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-[var(--n-muted)]">
                    Your safe file is already ready to export. Run an AI check anytime to flag compliance traps and remediation steps with <strong>0 B raw PII</strong> leaving your device.
                  </p>
                  <button
                    type="button"
                    onClick={onRunPipeline}
                    disabled={!rawText.trim()}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[var(--n-accent)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)] disabled:opacity-45"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Run AI risk check
                  </button>
                </div>
              )}
            </div>

            {/* AI Secondary Actions + Follow-Up Input */}
            {result && !isNanoUnavailable && (
              <div className="mt-3 shrink-0 space-y-2.5 border-t border-[var(--n-border)] pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onToggleRehydrate}
                    disabled={isHistoricalView || !hasVaultItems}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] font-medium transition disabled:opacity-45 ${
                      effectiveRehydrate
                        ? 'bg-[var(--n-warn-soft)] text-[var(--n-warn)]'
                        : 'text-[var(--n-text)] hover:bg-[var(--n-hover)]'
                    }`}
                  >
                    {effectiveRehydrate ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {effectiveRehydrate ? 'Hide real values' : 'Show real values'}
                  </button>

                  <button
                    type="button"
                    onClick={onSaveToFirestore}
                    disabled={savingHistory || isHistoricalView}
                    className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] disabled:opacity-45"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingHistory ? 'Saving…' : 'Save snapshot'}
                  </button>

                  <button
                    type="button"
                    onClick={onCopyReport}
                    className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-[var(--n-accent)]" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? 'Copied' : 'Copy brief'}
                  </button>
                </div>

                {!running && (
                  <form
                    onSubmit={handleFollowUpSubmit}
                    className={`flex items-center gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-1.5 ${
                      isHistoricalView ? 'opacity-65' : 'focus-within:border-[var(--n-accent)]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--n-muted)]" />
                    <input
                      id="followup-question"
                      name="followupQuestion"
                      aria-label="Follow-up question"
                      autoComplete="off"
                      type="text"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      disabled={followUpRunning || isHistoricalView}
                      placeholder={
                        isHistoricalView
                          ? 'Saved snapshot · open a document to ask follow-ups'
                          : 'Ask a follow-up question (private details auto-hidden)…'
                      }
                      className="min-w-0 flex-1 bg-transparent py-0.5 text-[13px] text-[var(--n-text)] placeholder:text-[var(--n-muted)] focus:outline-none disabled:cursor-not-allowed"
                    />
                    <button
                      type="submit"
                      disabled={!question.trim() || followUpRunning || isHistoricalView}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--n-accent)] transition hover:bg-[var(--n-hover)] disabled:opacity-40"
                    >
                      {followUpRunning ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      Ask
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }
);

AnalysisOutputPanel.displayName = 'AnalysisOutputPanel';
