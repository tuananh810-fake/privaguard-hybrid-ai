import React, { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  Code2,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Lock,
  Play,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  AnalysisTask,
  extractRiskBanner,
  FollowUpMessage,
  HybridResponse,
  PartialStructuredAudit,
} from '../../services/hybridAI';
import type { SourceCounts, VaultEntry } from '../../services/piiVault';
import { RichOutput } from '../RichOutput';
import { StructuredAuditView } from './StructuredAuditView';
import { FollowUpThread } from './FollowUpThread';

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

const EMPTY_VAULT: VaultEntry[] = [];
const EMPTY_VAULT_LOOKUP: Record<string, VaultEntry> = {};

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

export interface AiCheckViewProps {
  rawText: string;
  outgoingPrompt: string;
  task: AnalysisTask;
  onTaskChange: (t: AnalysisTask) => void;
  isOnDeviceMode: boolean;
  result: HybridResponse | null;
  streamingAudit: PartialStructuredAudit | null;
  runMetrics: RunMetrics | null;
  isHistoricalView: boolean;
  displayedMarkdown: string;
  running: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
  effectiveRehydrate: boolean;
  hasVaultItems: boolean;
  onToggleRehydrate: () => void;
  savingHistory: boolean;
  onSaveToFirestore: () => void;
  copied: boolean;
  onCopyReport: () => void;
  onRunPipeline: () => void;
  onStop: () => void;
  onSwitchToHybrid: () => void;
  followUps: FollowUpMessage[];
  followUpStreaming: string;
  followUpRunning: boolean;
  onSendFollowUp: (question: string) => void;
}

export const AiCheckView: React.FC<AiCheckViewProps> = memo(
  ({
    rawText,
    outgoingPrompt,
    task,
    onTaskChange,
    isOnDeviceMode,
    result,
    streamingAudit,
    runMetrics,
    isHistoricalView,
    displayedMarkdown,
    running,
    vault,
    vaultLookup,
    effectiveRehydrate,
    hasVaultItems,
    onToggleRehydrate,
    savingHistory,
    onSaveToFirestore,
    copied,
    onCopyReport,
    onRunPipeline,
    onStop,
    onSwitchToHybrid,
    followUps,
    followUpStreaming,
    followUpRunning,
    onSendFollowUp,
  }) => {
    const [question, setQuestion] = useState('');
    const [showPayload, setShowPayload] = useState(false);

    const isNanoUnavailable = Boolean(result?.nanoUnavailable || result?.wasMockEcho);
    const effectiveVaultLookup = isHistoricalView || isNanoUnavailable ? undefined : vaultLookup;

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

    return (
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
    );
  }
);

AiCheckView.displayName = 'AiCheckView';
