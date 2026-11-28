import React, { lazy, memo, Suspense, useRef, useState } from 'react';
import {
  Download,
  FileText,
  Image as ImageIcon,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { SAMPLE_DOCUMENTS } from '../data/samples';
import { AttachedImage } from '../services/hybridAI';
import { RedactionResult } from '../services/piiVault';
import type { ManualPdfBox } from '../services/fileRedactor';
import type { DocumentSession } from '../services/documentSession';

const DocumentPreviewPane = lazy(() =>
  import('./DocumentPreviewPane').then((m) => ({ default: m.DocumentPreviewPane }))
);

let docEnginesPrefetched = false;
function prefetchDocumentEngines(): void {
  if (docEnginesPrefetched) return;
  docEnginesPrefetched = true;
  void import('../services/documentSession').catch(() => {});
  void import('./DocumentPreviewPane').catch(() => {});
}

export type SourceTabKey = 'preview' | 'text';

interface DocumentInputPanelProps {
  rawText: string;
  onRawTextChange: (val: string) => void;
  onSelectSample: (content: string) => void;
  onTextFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onImageUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onFileDrop: (file: File) => void;
  extractingFile: boolean;
  fileMeta: string | null;
  onClearFileMeta: () => void;
  originalFile?: File | null;
  documentSession?: DocumentSession | null;
  sourceTab: SourceTabKey;
  onSourceTabChange: (tab: SourceTabKey) => void;
  redaction: RedactionResult;
  smartContextGuard: boolean;
  onToggleSmartContextGuard: () => void;
  contextGuardSummary: string;
  keptSafeCount: number;
  ignoredValues: string[];
  onWhitelistValue: (value: string) => void;
  onRestoreWhitelisted: (value: string) => void;
  manualPdfBoxes: ManualPdfBox[];
  onAddManualBox: (box: ManualPdfBox) => void;
  onRemoveManualBox: (id: string) => void;
  attachedImage: AttachedImage | null;
  imageMaskCount: number;
  onOpenImageRedactor: () => void;
  onRemoveImage: () => void;
  previewScrollRef?: React.RefObject<HTMLDivElement | null>;
  onPreviewScrollSync?: (scrollTop: number) => void;
}

export const DocumentInputPanel: React.FC<DocumentInputPanelProps> = memo(
  ({
    rawText,
    onRawTextChange,
    onSelectSample,
    onTextFileUpload,
    onImageUpload,
    onFileDrop,
    extractingFile,
    fileMeta,
    onClearFileMeta,
    originalFile = null,
    documentSession = null,
    sourceTab,
    onSourceTabChange,
    redaction,
    smartContextGuard,
    onToggleSmartContextGuard,
    contextGuardSummary,
    keptSafeCount,
    ignoredValues,
    onWhitelistValue,
    onRestoreWhitelisted,
    manualPdfBoxes,
    onAddManualBox,
    onRemoveManualBox,
    attachedImage,
    imageMaskCount,
    onOpenImageRedactor,
    onRemoveImage,
    previewScrollRef,
    onPreviewScrollSync,
  }) => {
    const textFileRef = useRef<HTMLInputElement>(null);
    const imageFileRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const [isDragging, setIsDragging] = useState(false);
    const [loadingSample, setLoadingSample] = useState<'pdf' | 'image' | null>(null);

    const originalFileExt = originalFile?.name.split('.').pop()?.toLowerCase() || '';

    function handleDownloadRedactedImage() {
      if (!attachedImage?.previewUrl) return;
      const baseName = attachedImage.name.replace(/\.[^.]+$/, '') || 'image';
      const ext =
        attachedImage.mimeType === 'image/png'
          ? 'png'
          : attachedImage.mimeType === 'image/jpeg'
            ? 'jpg'
            : 'webp';
      const a = document.createElement('a');
      a.href = attachedImage.previewUrl;
      a.download = `safe-${baseName}.${ext}`;
      a.click();
    }

    async function handleLoadSampleFile(kind: 'pdf' | 'image') {
      if (loadingSample || extractingFile) return;
      setLoadingSample(kind);
      try {
        const url = kind === 'pdf' ? '/samples/nda-sample.pdf' : '/samples/id-card-sample.png';
        const fileName = kind === 'pdf' ? 'nda-sample.pdf' : 'id-card-sample.png';
        const mimeType = kind === 'pdf' ? 'application/pdf' : 'image/png';
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch ${fileName} (${res.status})`);
        const blob = await res.blob();
        const file = new File([blob], fileName, { type: blob.type || mimeType });
        onFileDrop(file);
      } catch (err) {
        console.error('Failed to load sample file:', err);
      } finally {
        setLoadingSample(null);
      }
    }

    function handleDragEnter(e: React.DragEvent) {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current += 1;
      if (e.dataTransfer.types.includes('Files')) {
        setIsDragging(true);
        prefetchDocumentEngines();
      }
    }

    function handleDragOver(e: React.DragEvent) {
      e.preventDefault();
      e.stopPropagation();
    }

    function handleDragLeave(e: React.DragEvent) {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDragging(false);
    }

    function handleDrop(e: React.DragEvent) {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) onFileDrop(file);
    }

    return (
      <section
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="relative flex min-h-[480px] min-w-0 flex-col bg-[var(--n-bg)] px-5 py-4 sm:px-7 lg:h-full lg:min-h-0 lg:overflow-hidden lg:border-r lg:border-[var(--n-border)] lg:px-7"
      >
        <input
          id="attach-doc-file"
          name="attachDocFile"
          ref={textFileRef}
          type="file"
          accept=".pdf,.docx,.txt,.md,.log,.json,.env,.csv"
          onChange={onTextFileUpload}
          className="hidden"
        />
        <input
          id="attach-img-file"
          name="attachImgFile"
          ref={imageFileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={onImageUpload}
          className="hidden"
        />

        {/* Drag & Drop Overlay */}
        {isDragging && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--n-accent)] bg-[var(--n-bg)]/95 p-6 text-center">
            <Upload className="mb-2.5 h-6 w-6 text-[var(--n-accent)]" />
            <p className="text-[14.5px] font-medium text-[var(--n-text)]">
              Drop PDF, Word, CSV, text, or image — stays 100% on this device
            </p>
            <p className="mt-1 text-[12.5px] text-[var(--n-muted)]">
              Instant local protection with zero server upload
            </p>
          </div>
        )}

        {/* Header Row: Title + Primary Upload Actions */}
        <div className="mb-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[20px] font-bold tracking-tight text-[var(--n-text)]">Source</h2>
            <div className="flex items-center gap-1.5">
              {!originalFile && rawText.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => onRawTextChange('')}
                  title="Clear text editor to paste your own document"
                  className="rounded-md px-2 py-1.5 text-[12px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => textFileRef.current?.click()}
                onPointerEnter={prefetchDocumentEngines}
                onFocus={prefetchDocumentEngines}
                disabled={extractingFile}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)] disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5 text-[var(--n-accent)]" />
                Upload file
              </button>
              <button
                type="button"
                onClick={() => imageFileRef.current?.click()}
                disabled={extractingFile}
                title="Mask private regions on a screenshot or ID image locally"
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--n-border)] bg-[var(--n-bg)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] disabled:opacity-50"
              >
                <ImageIcon className="h-3.5 w-3.5" />
                Mask image
              </button>
            </div>
          </div>

          {/* Compact Sample Row */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-[12px] text-[var(--n-muted)]">Try:</span>
            {SAMPLE_DOCUMENTS.map((s) => (
              <button
                type="button"
                key={s.id}
                onClick={() => onSelectSample(s.content)}
                className="min-h-[28px] rounded-md bg-[var(--n-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)]"
              >
                {s.label
                  .replace(' Incident Log', ' log')
                  .replace(' Patient Note', ' note')
                  .replace(' & Payout', '')}
              </button>
            ))}
            <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-[var(--n-border)] sm:inline-block" />
            <button
              type="button"
              onClick={() => handleLoadSampleFile('pdf')}
              onPointerEnter={prefetchDocumentEngines}
              onFocus={prefetchDocumentEngines}
              disabled={extractingFile || loadingSample !== null}
              aria-label="NDA PDF — try sample PDF processed locally"
              className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-[var(--n-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)] disabled:opacity-50"
            >
              {loadingSample === 'pdf' ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : (
                <FileText className="h-3 w-3 text-[var(--n-accent)]" />
              )}
              {loadingSample === 'pdf' ? 'Loading…' : 'NDA PDF'}
            </button>
            <button
              type="button"
              onClick={() => handleLoadSampleFile('image')}
              disabled={extractingFile || loadingSample !== null}
              aria-label="ID image — try sample local OCR image redaction"
              className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-[var(--n-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)] disabled:opacity-50"
            >
              {loadingSample === 'image' ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : (
                <ImageIcon className="h-3 w-3 text-[var(--n-accent)]" />
              )}
              {loadingSample === 'image' ? 'Loading…' : 'ID image'}
            </button>
          </div>
        </div>

        {/* File Tab Bar (shown ONLY when an actual file is uploaded) */}
        {originalFile && (
          <div className="mb-2 flex shrink-0 items-center justify-between gap-2 border-b border-[var(--n-border)] pb-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onSourceTabChange('preview')}
                className={`inline-flex min-h-[28px] items-center gap-1.5 rounded-md px-2.5 py-1 text-[12.5px] font-medium transition ${
                  sourceTab === 'preview'
                    ? 'bg-[var(--n-surface)] text-[var(--n-text)]'
                    : 'text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
                }`}
              >
                <FileText className="h-3.5 w-3.5 text-[var(--n-accent)]" />
                Original{originalFileExt ? ` (.${originalFileExt})` : ''}
              </button>
              <button
                type="button"
                onClick={() => onSourceTabChange('text')}
                className={`min-h-[28px] rounded-md px-2.5 py-1 text-[12.5px] font-medium transition ${
                  sourceTab === 'text'
                    ? 'bg-[var(--n-surface)] text-[var(--n-text)]'
                    : 'text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
                }`}
              >
                Extracted text
              </button>
            </div>

            {fileMeta && !extractingFile && (
              <div className="flex min-w-0 items-center gap-1 text-[11.5px] text-[var(--n-muted)]">
                <span className="truncate">{fileMeta}</span>
                <button
                  type="button"
                  onClick={onClearFileMeta}
                  aria-label="Remove uploaded file"
                  className="inline-flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-md p-1.5 hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Smart Context Guard Notice (only shown when lab/sample items are preserved or overridden) */}
        {(keptSafeCount > 0 || !smartContextGuard) && (
          <div
            role="status"
            aria-live="polite"
            className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2.5 py-1 text-[12px] text-[var(--n-text)]"
          >
            <span className="min-w-0">
              {smartContextGuard
                ? `Smart Context Guard · ${contextGuardSummary}`
                : 'Strict mode · masking lab/sample values too'}
            </span>
            <button
              type="button"
              onClick={onToggleSmartContextGuard}
              className="min-h-[26px] shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium text-[var(--n-accent)] transition hover:bg-[var(--n-bg)]"
            >
              {smartContextGuard ? 'Mask all' : 'Enable smart filter'}
            </button>
          </div>
        )}

        {extractingFile && (
          <div
            aria-live="polite"
            className="mb-2 flex shrink-0 items-center gap-2 rounded-md bg-[var(--n-surface)] px-3 py-1.5 text-[12.5px] text-[var(--n-text)]"
          >
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--n-accent)]" />
            Reading file locally…
          </div>
        )}

        {/* Main Source Surface */}
        <div className="flex min-h-0 flex-1 flex-col">
          {originalFile && sourceTab === 'preview' ? (
            <Suspense
              fallback={
                <div className="flex min-h-[180px] items-center justify-center gap-2 text-[13px] text-[var(--n-muted)]">
                  <RefreshCw className="h-4 w-4 animate-spin text-[var(--n-accent)]" />
                  Loading original layout…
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
                lockedVisualMode="leaks"
                allowDrawBox
                showPageStrip
                scrollContainerRef={previewScrollRef}
                onScrollSync={onPreviewScrollSync}
                onAddManualBox={onAddManualBox}
                onRemoveManualBox={onRemoveManualBox}
                onWhitelistValue={onWhitelistValue}
                onRestoreWhitelisted={onRestoreWhitelisted}
              />
            </Suspense>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <textarea
                id="document-input"
                name="documentInput"
                aria-label="Source document text"
                value={rawText}
                onChange={(e) => onRawTextChange(e.target.value)}
                rows={8}
                placeholder="Paste any confidential text here, or drop a PDF, Word (.docx), CSV, JSON, or image…"
                className="min-h-[180px] w-full flex-1 resize-none overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)]/45 p-3.5 text-[14px] leading-[1.65] text-[var(--n-text)] placeholder:text-[var(--n-muted)] focus:border-[var(--n-accent)] focus:bg-[var(--n-bg)] focus:outline-none"
              />
              {!originalFile && !rawText.trim() && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
                  <div className="pointer-events-auto flex max-w-xs flex-col items-center rounded-xl border border-dashed border-[var(--n-border-strong)] bg-[var(--n-bg)]/90 px-6 py-5">
                    <Upload className="mb-2 h-5 w-5 text-[var(--n-accent)]" />
                    <p className="text-[13.5px] font-medium text-[var(--n-text)]">
                      Drop a file or paste text to protect
                    </p>
                    <p className="mt-1 text-[12px] text-[var(--n-muted)]">
                      PDF, Word (.docx), CSV, JSON, Markdown, or images — 100% local in RAM
                    </p>
                    <button
                      type="button"
                      onClick={() => textFileRef.current?.click()}
                      onPointerEnter={prefetchDocumentEngines}
                      className="mt-3 inline-flex min-h-[30px] items-center gap-1.5 rounded-md bg-[var(--n-accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Choose file
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Attached Image Strip */}
          {attachedImage && (
            <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2 text-[12.5px]">
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src={attachedImage.previewUrl}
                  alt={attachedImage.name}
                  width={32}
                  height={32}
                  className="h-8 w-8 shrink-0 rounded object-cover"
                />
                <div className="min-w-0">
                  <div className="truncate font-medium text-[var(--n-text)]">{attachedImage.name}</div>
                  <div className="text-[11.5px] text-[var(--n-muted)]">
                    {imageMaskCount > 0
                      ? `${imageMaskCount} area${imageMaskCount > 1 ? 's' : ''} masked locally`
                      : 'Click Mask areas to redact text on image'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {imageMaskCount > 0 && (
                  <button
                    type="button"
                    onClick={handleDownloadRedactedImage}
                    className="inline-flex items-center gap-1 rounded-md bg-[var(--n-accent)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)]"
                  >
                    <Download className="h-3 w-3" />
                    Download safe
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenImageRedactor}
                  className="rounded-md border border-[var(--n-border)] bg-[var(--n-bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)]"
                >
                  Mask areas
                </button>
                <button
                  type="button"
                  onClick={onRemoveImage}
                  className="rounded p-1 text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-danger)]"
                  aria-label="Remove image"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
);

DocumentInputPanel.displayName = 'DocumentInputPanel';
