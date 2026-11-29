import React, { memo, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type { PartialStructuredAudit, StructuredAuditReport } from '../../services/hybridAI';
import { rehydrateLocally, type VaultEntry } from '../../services/piiVault';
import { HighlightedRedactedText } from '../RichOutput';

const SEVERITY_BADGE: Record<string, string> = {
  CRITICAL: 'bg-[var(--n-danger-soft)] text-[var(--n-danger)]',
  HIGH: 'bg-[var(--n-warn-soft)] text-[var(--n-warn)]',
  MEDIUM: 'bg-[var(--n-warn-soft)] text-[var(--n-warn)]',
  LOW: 'bg-[var(--n-accent-soft)] text-[var(--n-accent)]',
};

export interface StructuredAuditViewProps {
  report: StructuredAuditReport | PartialStructuredAudit;
  rehydrate: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
  streaming?: boolean;
}

export const StructuredAuditView: React.FC<StructuredAuditViewProps> = memo(
  ({ report, rehydrate, vault, vaultLookup, streaming = false }) => {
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
  }
);

StructuredAuditView.displayName = 'StructuredAuditView';
