import React, { lazy, memo, Suspense } from 'react';
import { AlertTriangle, ArrowRight, Download, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { rehydrateLocally, type RedactionResult, type VaultEntry } from '../../services/piiVault';
import { formatTextWithMaskStyle, type MaskStyle } from '../../services/sensitivityEngine';
import type { AttachedImage } from '../../services/hybridAI';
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
  attachedImage: AttachedImage | null;
  imageMaskCount: number;
  onOpenImageRedactor: () => void;
  redaction: RedactionResult;
  maskStyle: MaskStyle;
  quasiRiskWarning?: string | null;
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
    attachedImage,
    imageMaskCount,
    onOpenImageRedactor,
    redaction,
    maskStyle,
    quasiRiskWarning,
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
    function handleDownloadSafeImage() {
      if (!attachedImage) return;
      const a = document.createElement('a');
      a.href = attachedImage.previewUrl;
      const stem = attachedImage.name.replace(/\.[^.]+$/, '');
      a.download = stem.toLowerCase().startsWith('safe-') ? `${stem}.png` : `safe-${stem}.png`;
      a.click();
    }

    return (
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
        {(documentSession?.warning || quasiRiskWarning) && (
          <div
            role="status"
            className="mb-2.5 flex shrink-0 items-start gap-2 rounded-lg border border-[var(--n-warn-border)] bg-[var(--n-warn-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--n-warn)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{documentSession?.warning || quasiRiskWarning}</span>
          </div>
        )}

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
                  : formatTextWithMaskStyle(redaction.redactedText, maskStyle)
              }
              vaultLookup={vaultLookup}
            />
          </div>
        ) : attachedImage ? (
          <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center gap-3 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)]/40 p-4 text-center">
            <img
              src={attachedImage.previewUrl}
              alt={`Safe preview of ${attachedImage.name}`}
              className="max-h-[340px] max-w-full rounded-md border border-[var(--n-border)] object-contain"
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleDownloadSafeImage}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md bg-[var(--n-accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                Download safe PNG
              </button>
              <button
                type="button"
                onClick={onOpenImageRedactor}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md border border-[var(--n-border)] bg-[var(--n-bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)]"
              >
                {imageMaskCount > 0 ? `Edit masks (${imageMaskCount})` : 'Auto-detect / mask areas'}
              </button>
            </div>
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

        {hasContent && attachedImage && (
          <div className="mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1.5 text-[12px]">
            <span className="truncate text-[var(--n-text)]">
              Safe image: <strong>{attachedImage.name}</strong>
              {imageMaskCount > 0 ? ` · ${imageMaskCount} masked` : ' · not masked yet'}
            </span>
            <button
              type="button"
              onClick={handleDownloadSafeImage}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--n-accent)] transition hover:opacity-90"
            >
              <Download className="h-3 w-3" />
              Download PNG
            </button>
          </div>
        )}

        {hasContent && (
          <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--n-border)] pt-2 text-[12px]">
            <span className="text-[var(--n-muted)]">
              Optional: check compliance risks on masked tokens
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

