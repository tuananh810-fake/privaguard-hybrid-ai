import {
  analyzeWithContextGuard,
  type ContextGuardAnalysis,
} from '../../src/services/sensitivityEngine';
import {
  redactCsvTextPreservingStructure,
  redactDocxBuffer,
  redactJsonTextPreservingSyntax,
} from '../../src/services/lightFileRedactor';
import type { redactPdfBuffer as RedactPdfBufferFn } from '../../src/services/fileRedactor';

export interface PendingFileIntercept {
  originalFile: File;
  sanitizedFile: File | null;
  analysis: ContextGuardAnalysis | null;
  formatPreserved: boolean;
  metadataStripped: boolean;
  processing: boolean;
  processingMs: number | null;
  autoAttached: boolean;
  isImage: boolean;
  errorMsg: string | null;
  sourceKind: 'input' | 'drop';
  inputEl: HTMLInputElement | null;
  dropTarget: EventTarget | null;
}

let pdfRedactorModPromise: Promise<{ redactPdfBuffer: typeof RedactPdfBufferFn }> | null = null;

async function loadLocalPdfRedactor(): Promise<{ redactPdfBuffer: typeof RedactPdfBufferFn }> {
  if (!pdfRedactorModPromise) {
    const file = 'pdfRedactor.js';
    const url =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL(file)
        : `${window.location.origin}/${file}`;
    pdfRedactorModPromise = import(/* @vite-ignore */ url) as Promise<{
      redactPdfBuffer: typeof RedactPdfBufferFn;
    }>;
  }
  try {
    return await pdfRedactorModPromise;
  } catch (err) {
    pdfRedactorModPromise = null;
    throw err;
  }
}

const TEXT_EXTS = new Set(['txt', 'md', 'log', 'env', 'csv', 'json']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);

export const bypassedEvents = new WeakSet<Event>();
export const bypassedInputs = new WeakSet<HTMLInputElement>();

export function getExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function safeFileName(name: string): string {
  const clean = name.trim() || 'document.txt';
  return clean.toLowerCase().startsWith('safe-') ? clean : `safe-${clean}`;
}

export function isSupportedInterceptFile(file: File): boolean {
  const ext = getExt(file.name);
  const mime = (file.type || '').toLowerCase();
  return (
    ext === 'docx' ||
    ext === 'pdf' ||
    TEXT_EXTS.has(ext) ||
    IMAGE_EXTS.has(ext) ||
    mime === 'application/pdf' ||
    mime === 'application/json' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime.startsWith('text/') ||
    mime.startsWith('image/')
  );
}

export function downloadBlobFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  URL.revokeObjectURL(url);
}

export function dispatchFileToHost(file: File, pending: PendingFileIntercept): void {
  const dt = new DataTransfer();
  dt.items.add(file);

  if (pending.sourceKind === 'input' && pending.inputEl) {
    const input = pending.inputEl;
    bypassedInputs.add(input);
    input.files = dt.files;
    const changeEvt = new Event('change', { bubbles: true });
    bypassedEvents.add(changeEvt);
    input.dispatchEvent(changeEvt);
    const inputEvt = new Event('input', { bubbles: true });
    bypassedEvents.add(inputEvt);
    input.dispatchEvent(inputEvt);
    window.setTimeout(() => bypassedInputs.delete(input), 50);
    return;
  }

  if (pending.sourceKind === 'drop' && pending.dropTarget) {
    const dropEvt = new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
    });
    bypassedEvents.add(dropEvt);
    pending.dropTarget.dispatchEvent(dropEvt);
  }
}

export async function sanitizeInterceptedFile(
  pending: PendingFileIntercept,
  smartContextGuard: boolean,
  onUpdate: () => void,
  onPassthroughUnsupported: () => void
): Promise<void> {
  const started = performance.now();
  const file = pending.originalFile;
  const ext = getExt(file.name);
  const mime = (file.type || '').toLowerCase();

  try {
    if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) {
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      pending.isImage = true;
      onUpdate();
      return;
    }

    if (
      ext === 'docx' ||
      mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      const buf = await file.arrayBuffer();
      const res = await redactDocxBuffer(buf, { smartContextGuard });
      const outMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      pending.sanitizedFile = new File([res.bytes.buffer as ArrayBuffer], safeFileName(file.name), {
        type: outMime,
      });
      pending.analysis = res.analysis;
      pending.formatPreserved = true;
      pending.metadataStripped = res.metadataStripped;
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      onUpdate();
      return;
    }

    if (ext === 'pdf' || mime === 'application/pdf') {
      // Zero-IPC, Zero-Base64, Zero-Timeout in-process PDF redaction via lazy web_accessible_resource!
      const [buf, { redactPdfBuffer }] = await Promise.all([
        file.arrayBuffer(),
        loadLocalPdfRedactor(),
      ]);
      const res = await redactPdfBuffer(buf, {
        smartContextGuard,
        scale: 1.25,
        jpegQuality: 0.78,
        skipRenderIfClean: true,
      });

      const outBytes = res.pagesRedacted === 0 && res.boxesDrawn === 0 ? new Uint8Array(buf) : res.bytes;
      pending.sanitizedFile = new File([outBytes.buffer as ArrayBuffer], safeFileName(file.name), {
        type: 'application/pdf',
      });
      pending.analysis = res.analysis;
      pending.formatPreserved = true;
      pending.metadataStripped = res.metadataStripped;
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      onUpdate();
      return;
    }

    if (ext === 'json' || mime === 'application/json') {
      const raw = await file.text();
      const res = redactJsonTextPreservingSyntax(raw, { smartContextGuard });
      pending.sanitizedFile = new File([res.redactedText], safeFileName(file.name), {
        type: 'application/json',
      });
      pending.analysis = res.analysis;
      pending.formatPreserved = res.validJson;
      pending.metadataStripped = false;
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      onUpdate();
      return;
    }

    if (ext === 'csv' || mime === 'text/csv') {
      const raw = await file.text();
      const res = redactCsvTextPreservingStructure(raw, { smartContextGuard });
      pending.sanitizedFile = new File([res.redactedText], safeFileName(file.name), {
        type: 'text/csv',
      });
      pending.analysis = res.analysis;
      pending.formatPreserved = true;
      pending.metadataStripped = false;
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      onUpdate();
      return;
    }

    if (TEXT_EXTS.has(ext) || mime.startsWith('text/')) {
      const raw = await file.text();
      const analysis = analyzeWithContextGuard(raw, { smartContextGuard });
      const outMime = ext === 'md' ? 'text/markdown' : 'text/plain';
      pending.sanitizedFile = new File([analysis.redactedText], safeFileName(file.name), {
        type: outMime,
      });
      pending.analysis = analysis;
      pending.formatPreserved = true;
      pending.metadataStripped = false;
      pending.processing = false;
      pending.processingMs = Math.round(performance.now() - started);
      onUpdate();
      return;
    }

    onPassthroughUnsupported();
  } catch (err) {
    pending.processing = false;
    pending.processingMs = Math.round(performance.now() - started);
    const rawMsg = err instanceof Error ? err.message : String(err);
    pending.errorMsg = /Extension context invalidated/i.test(rawMsg)
      ? 'Extension was reloaded — refresh this tab (F5) and drop your file again.'
      : rawMsg;
    onUpdate();
  }
}
