import {
  classifyDroppedFile,
  MAX_PDF_PAGES,
  reconstructPdfPageText,
  type RawPdfTextItem,
} from './documentParser';
import { safeSanitizeDocumentHtml } from './safeHtml';
import type { PdfTextSpanItem } from './fileRedactor';

/** Minimal duck-typed subset of pdfjs-dist PDFDocumentProxy used across preview & export. */
export interface SharedPdfPageProxy {
  getViewport: (params: { scale: number }) => {
    width: number;
    height: number;
    convertToViewportPoint: (x: number, y: number) => [number, number];
  };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: unknown;
    canvas?: HTMLCanvasElement;
  }) => { promise: Promise<void> };
  getTextContent: () => Promise<{ items: unknown[] }>;
}

export interface SharedPdfDocumentProxy {
  numPages: number;
  getPage: (pageNum: number) => Promise<SharedPdfPageProxy>;
}

export interface CachedPdfPreviewPage {
  pageNum: number;
  dataUrl: string;
  isObjectUrl: boolean;
  width: number;
  height: number;
  items: PdfTextSpanItem[];
  toPercentRect: (x: number, y: number, w: number, h: number) => {
    xPct: number;
    yPct: number;
    wPct: number;
    hPct: number;
  };
}

export interface PdfCachedSession {
  pdfProxy: SharedPdfDocumentProxy;
  loadingTask: { destroy: () => Promise<void> };
  /** Clean copy of the original PDF bytes for pdf-lib vector copy & export. */
  bytes: Uint8Array;
  totalPages: number;
  pageCount: number;
  /** Number of pages with 0 extractable text characters (likely scanned image pages). */
  scannedPagesCount: number;
  /** True when the PDF exceeded MAX_PDF_PAGES and remaining pages were trimmed. */
  isTruncated: boolean;
  pageTexts: string[];
  pageItems: PdfTextSpanItem[][];
  fullText: string;
  /** Shared rendered page images (blob: URLs) reused by both Source & Safe Document panes (0 duplicate renders!). */
  renderedPages: Map<number, CachedPdfPreviewPage>;
  /** Deduplicates concurrent page render requests across dual panes. */
  inFlightRenders: Map<number, Promise<CachedPdfPreviewPage | null>>;
}

export interface DocxCachedSession {
  arrayBuffer: ArrayBuffer;
  sanitizedHtml: string;
}

export interface XlsxCachedSession {
  arrayBuffer: ArrayBuffer;
  sheetCount: number;
  rowCount: number;
}

export interface DocumentSession {
  id: string;
  file: File;
  kind: 'pdf' | 'docx' | 'xlsx' | 'text';
  text: string;
  meta: string;
  /** Honest user-facing warning when a document is a scanned PDF (0 text layer) or truncated > 25 pages. */
  warning?: string | null;
  pdf?: PdfCachedSession;
  docx?: DocxCachedSession;
  xlsx?: XlsxCachedSession;
  dispose: () => void;
}

/**
 * Single-parse local document session (100% RAM-only).
 * Opens and parses PDF/DOCX files ONCE on drop/upload and shares the live handle,
 * extracted page text items (with coordinates), and sanitized HTML across
 * Preview, Context Guard, and Safe File Export — eliminating 2-3x redundant parsing.
 */
export async function openDocumentSession(file: File): Promise<DocumentSession> {
  const kind = classifyDroppedFile(file);
  const id = `${file.name}:${file.size}:${file.lastModified}:${Date.now()}`;

  if (kind === 'pdf') {
    const [pdfjsLib, workerMod, rawBuf] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      file.arrayBuffer(),
    ]);
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    }

    // Keep an intact byte copy for pdf-lib export since pdfjs-dist may transfer/detach its input buffer.
    const bytes = new Uint8Array(rawBuf.slice(0));
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(rawBuf),
      useSystemFonts: true,
    });
    const pdfProxy = (await loadingTask.promise) as unknown as SharedPdfDocumentProxy;

    const totalPages = pdfProxy.numPages;
    const pageCount = Math.min(totalPages, MAX_PDF_PAGES);

    // Parallel page text + coordinate extraction (2-3x faster than sequential loop)
    const extracted = await Promise.all(
      Array.from({ length: pageCount }, async (_, idx) => {
        const page = await pdfProxy.getPage(idx + 1);
        const content = await page.getTextContent();
        const rawItems = content.items as RawPdfTextItem[];
        const items: PdfTextSpanItem[] = [];
        for (const rawItem of rawItems) {
          if (typeof rawItem.str === 'string' && rawItem.str) {
            items.push({
              str: rawItem.str,
              transform: Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0],
              width: typeof rawItem.width === 'number' ? rawItem.width : 0,
              height: typeof rawItem.height === 'number' ? rawItem.height : 0,
            });
          }
        }
        const body = reconstructPdfPageText(rawItems);
        return {
          items,
          body,
          displayChunk: body ? (pageCount > 1 ? `--- Page ${idx + 1} ---\n${body}` : body) : '',
        };
      })
    );

    const pageItems = extracted.map((e) => e.items);
    const pageTexts = extracted.map((e) => e.body);
    const scannedPagesCount = pageTexts.filter((t) => t.trim().length < 5).length;
    const isTruncated = totalPages > MAX_PDF_PAGES;
    const displayText = extracted
      .map((e) => e.displayChunk)
      .filter(Boolean)
      .join('\n\n');
    const fullText = pageTexts.filter(Boolean).join('\n\n');

    const truncatedNote = isTruncated
      ? ` (trimmed at page ${MAX_PDF_PAGES} of ${totalPages})`
      : '';

    const warnings: string[] = [];
    if (scannedPagesCount === pageCount && pageCount > 0) {
      warnings.push(
        'Scanned / image-only PDF detected (no selectable text layer). Auto-text redaction cannot read image pixels — use "Cover area" on the left preview to mask sensitive regions before exporting.'
      );
    } else if (scannedPagesCount > 0) {
      warnings.push(
        `${scannedPagesCount} of ${pageCount} pages have no selectable text (likely scanned images). Inspect those pages and use "Cover area" if needed.`
      );
    }
    if (isTruncated) {
      warnings.push(
        `This PDF has ${totalPages} pages; only the first ${MAX_PDF_PAGES} pages were scanned for text PII. Check pages ${MAX_PDF_PAGES + 1}–${totalPages} before sharing.`
      );
    }

    const renderedPages = new Map<number, CachedPdfPreviewPage>();
    const inFlightRenders = new Map<number, Promise<CachedPdfPreviewPage | null>>();

    let disposed = false;
    return {
      id,
      file,
      kind: 'pdf',
      text: displayText,
      meta: `${file.name} · ${pageCount} page${pageCount === 1 ? '' : 's'} extracted locally${truncatedNote}`,
      warning: warnings.length > 0 ? warnings.join(' ') : null,
      pdf: {
        pdfProxy,
        loadingTask,
        bytes,
        totalPages,
        pageCount,
        scannedPagesCount,
        isTruncated,
        pageTexts,
        pageItems,
        fullText,
        renderedPages,
        inFlightRenders,
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (const page of renderedPages.values()) {
          if (page.isObjectUrl) {
            try {
              URL.revokeObjectURL(page.dataUrl);
            } catch {
              // ignore revoke errors
            }
          }
        }
        renderedPages.clear();
        inFlightRenders.clear();
        loadingTask.destroy().catch(() => {});
      },
    };
  }

  if (kind === 'docx') {
    const [mammothMod, arrayBuffer] = await Promise.all([import('mammoth'), file.arrayBuffer()]);
    const mammoth = mammothMod.default ?? mammothMod;

    // Extract plain text + sanitized HTML in parallel from the single ArrayBuffer read.
    const [rawRes, htmlRes] = await Promise.all([
      mammoth.extractRawText({ arrayBuffer }),
      mammoth.convertToHtml({ arrayBuffer }),
    ]);

    const cleaned = (rawRes.value || '').replace(/\n{3,}/g, '\n\n').trim();
    const wordCount = cleaned ? cleaned.split(/\s+/).length : 0;
    const sanitizedHtml = safeSanitizeDocumentHtml(htmlRes.value || '<p>(Empty Word document)</p>');

    return {
      id,
      file,
      kind: 'docx',
      text: cleaned,
      meta: `${file.name} · ${wordCount.toLocaleString()} words extracted locally`,
      docx: {
        arrayBuffer,
        sanitizedHtml,
      },
      dispose: () => {},
    };
  }

  if (kind === 'xlsx') {
    const [{ extractXlsxBufferToCsv }, arrayBuffer] = await Promise.all([
      import('./xlsxRedactor'),
      file.arrayBuffer(),
    ]);
    const extracted = await extractXlsxBufferToCsv(arrayBuffer);
    return {
      id,
      file,
      kind: 'xlsx',
      text: extracted.csvText,
      meta: `${file.name} · ${extracted.sheetCount} sheet${extracted.sheetCount === 1 ? '' : 's'} · ${extracted.rowCount.toLocaleString()} rows extracted locally`,
      xlsx: {
        arrayBuffer,
        sheetCount: extracted.sheetCount,
        rowCount: extracted.rowCount,
      },
      dispose: () => {},
    };
  }

  if (kind === 'text') {
    const text = await file.text();
    const kb = Math.max(1, Math.round(file.size / 1024));
    return {
      id,
      file,
      kind: 'text',
      text,
      meta: `${file.name} · ${kb} KB loaded locally`,
      dispose: () => {},
    };
  }

  throw new Error(
    `Unsupported file type "${file.name}". Please drop a PDF, Word (.docx), Excel (.xlsx), CSV, JSON, Markdown, text, or PNG/JPG/WebP image.`
  );
}
