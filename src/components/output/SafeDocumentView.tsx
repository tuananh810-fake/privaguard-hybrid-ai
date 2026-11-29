import React, { lazy, memo, Suspense } from 'react';
import { ArrowRight, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { rehydrateLocally, type RedactionResult, type VaultEntry } from '../../services/piiVault';
import type { ManualPdfBox } from '../../services/fileRedactor';
import type { DocumentSession } from '../../services/documentSession';
import { HighlightedRedactedText } from '../RichOutput';

const DocumentPreviewPane = lazy(() =>
  import('../DocumentPreviewPane').then((m) => ({ default: m.DocumentPreviewPane }))
);

export interface SafeDocumentViewProps {
  rawText: string;
  originalFile: File | null;
  documentSession: DocumentSession | null;
  redaction: RedactionResult;
  ignoredValues: string[];
  manualPdfBoxes: ManualPdfBox[];
  onWhitelistValue: (val: string) => void;
  onRestoreWhitelisted: (val: string) => void;
  hasContent: boolean;
  effectiveRehydrate: boolean;
  vault: VaultEntry[];
  vaultLookup: Record<string, VaultEntry>;
  hasResult: boolean;
  running: boolean;
  onOpenAiCheck: () => void;
  onPrefetchAiView?: () => void;
  previewScrollRef?: React.RefObject<HTMLDivElement | null>;
  onPreviewScrollSync?: (scrollTop: number) => void;
}

export const SafeDocumentView: React.FC<SafeDocumentViewProps> = memo(
  ({
    rawText,
    originalFile,
    documentSession,
    redaction,
    ignoredValues,
    manualPdfBoxes,
    onWhitelistValue,
    onRestoreWhitelisted,
    hasContent,
    effectiveRehydrate,
    vault,
    vaultLookup,
    hasResult,
    running,
    onOpenAiCheck,
    onPrefetchAiView,
    previewScrollRef,
    onPreviewScrollSync,
  }) => {
    return (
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

        {hasContent && (
          <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--n-border)] pt-2 text-[12px]">
            <span className="text-[var(--n-muted)]">
              Optional: check compliance risks on masked tokens (0 B raw PII)
            </span>
            <button
              type="button"
              onMouseEnter={onPrefetchAiView}
              onFocus={onPrefetchAiView}
              onClick={onOpenAiCheck}
              disabled={!rawText.trim() || running}
              className="inline-flex min-h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:border-[var(--n-accent)] hover:text-[var(--n-accent)] disabled:opacity-40"
            >
              <Sparkles className="h-3 w-3 text-[var(--n-accent)]" />
              {hasResult ? 'View AI risk check' : 'Run AI risk check'}
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    );
  }
);

SafeDocumentView.displayName = 'SafeDocumentView';
