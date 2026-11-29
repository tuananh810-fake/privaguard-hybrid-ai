import { getFileExtension, reconstructPdfPageText, type RawPdfTextItem } from './documentParser.ts';
import type { VaultEntry } from './piiVault.ts';
import type {
  DocxCachedSession,
  PdfCachedSession,
  SharedPdfDocumentProxy,
  SharedPdfPageProxy,
  XlsxCachedSession,
} from './documentSession.ts';
import {
  analyzeWithContextGuard,
  formatTextWithMaskStyle,
  type ContextGuardAnalysis,
  type ContextGuardOptions,
} from './sensitivityEngine.ts';
import {
  redactCsvTextPreservingStructure,
  redactDocxBuffer,
  redactJsonTextPreservingSyntax,
  replaceWithVault,
} from './lightFileRedactor.ts';
import { buildCleanPdfBytes, buildNativeDocxBytes } from './reportExporter.ts';

export {
  redactCsvTextPreservingStructure,
  redactDocxBuffer,
  redactJsonTextPreservingSyntax,
  replaceWithVault,
};

export interface ManualPdfBox {
  id: string;
  pageNum: number;
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
  label?: string;
}

export type SafeDocumentExportFormat = 'original' | 'pdf' | 'docx' | 'md' | 'txt' | 'json';

export interface RedactedFileResult {
  blob: Blob;
  fileName: string;
  mimeType: string;
  formatPreserved: boolean;
  contextAnalysis: ContextGuardAnalysis;
  metadataStripped: boolean;
  processingMs: number;
  exportWarning?: string;
}

export interface PdfTextSpanItem {
  str: string;
  transform: number[]; // [a, b, c, d, tx, ty]
  width: number;
  height: number;
}

export interface PdfRedactionBox {
  x: number;
  y: number;
  width: number;
  height: number;
  token: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Estimates relative proportional glyph width so substring redaction boxes align accurately
 * on proportional PDF fonts (Helvetica/Arial/Times) instead of drifting left/right on narrow
 * prefixes like "IBAN: " or wide suffixes like "m" / "@".
 */
function charWidthWeight(ch: string): number {
  if (ch === ' ') return 0.36;
  if ("ilI1tfjr.,:;'|!()[]".includes(ch)) return 0.44;
  if ('mwMW@%#'.includes(ch)) return 1.42;
  if (ch >= 'A' && ch <= 'Z') return 1.14;
  if (ch >= '0' && ch <= '9') return 1.04;
  return 0.96;
}

function measureSliceWeight(str: string, start: number, end: number): number {
  let w = 0;
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.min(str.length, end);
  for (let i = clampedStart; i < clampedEnd; i++) {
    w += charWidthWeight(str[i]);
  }
  return w;
}

/**
 * Pure helper mapping PDF text items (including multi-item adjacent spans)
 * against activeVault originals to produce exact PDF-space redaction boxes.
 */
export function matchPdfTextItemsToVault(
  items: PdfTextSpanItem[],
  activeVault: VaultEntry[]
): PdfRedactionBox[] {
  if (items.length === 0 || activeVault.length === 0) return [];

  const spans: Array<{ item: PdfTextSpanItem; start: number; end: number }> = [];
  let joined = '';
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item.str) continue;
    if (joined.length > 0 && !joined.endsWith(' ') && !item.str.startsWith(' ')) {
      const prev = spans[spans.length - 1]?.item;
      const sameLine = prev && Math.abs((prev.transform[5] || 0) - (item.transform[5] || 0)) < 3;
      const prevRight = prev ? (prev.transform[4] || 0) + (prev.width || 0) : 0;
      const gap = (item.transform[4] || 0) - prevRight;
      if (!sameLine || gap > 1.5) {
        joined += ' ';
      }
    }
    const start = joined.length;
    joined += item.str;
    spans.push({ item, start, end: joined.length });
  }

  const boxes: PdfRedactionBox[] = [];
  const sorted = [...activeVault].sort((a, b) => b.original.length - a.original.length);
  const lowerJoined = joined.toLowerCase();
  const coveredCharSpans: Array<{ start: number; end: number }> = [];

  for (const entry of sorted) {
    if (!entry.original || entry.original.length < 2) continue;
    // Fast-skip secrets not present on this page (avoids 90%+ RegExp compilations on multi-page PDFs)
    if (entry.source === 'regex') {
      if (!joined.includes(entry.original)) continue;
    } else if (!lowerJoined.includes(entry.original.toLowerCase())) {
      continue;
    }
    const escaped = escapeRegExp(entry.original);
    const isNumericOrDate = entry.category === 'DOB' || entry.category === 'ID' || /^\d/.test(entry.original);
    const pattern = isNumericOrDate
      ? `${/^\d/.test(entry.original) ? '(?<!\\d)' : '(?<![A-Za-z0-9_])'}${escaped}${/\d$/.test(entry.original) ? '(?!\\d)' : '(?![A-Za-z0-9_])'}`
      : escaped;
    const rgx = new RegExp(pattern, entry.source === 'regex' ? 'g' : 'gi');
    let m: RegExpExecArray | null;
    while ((m = rgx.exec(joined)) !== null) {
      const mStart = m.index;
      const mEnd = mStart + m[0].length;
      if (coveredCharSpans.some((c) => mStart >= c.start && mEnd <= c.end)) continue;
      coveredCharSpans.push({ start: mStart, end: mEnd });
      const matchedSpans = spans.filter((s) => s.end > mStart && s.start < mEnd);
      if (matchedSpans.length === 0) continue;

      const lineGroups: Array<typeof matchedSpans> = [];
      for (const sp of matchedSpans) {
        const y = sp.item.transform[5] || 0;
        const group = lineGroups.find((g) => Math.abs((g[0].item.transform[5] || 0) - y) < 5);
        if (group) group.push(sp);
        else lineGroups.push([sp]);
      }

      for (const group of lineGroups) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const sp of group) {
          const item = sp.item;
          const baseX = item.transform[4] || 0;
          const baseY = item.transform[5] || 0;
          const fontH = Math.max(
            item.height || 0,
            Math.hypot(item.transform[2] || 0, item.transform[3] || 0),
            10
          );
          const itemW = Math.max(item.width || item.str.length * fontH * 0.55, 6);

          const itemLen = Math.max(1, item.str.length);
          const localStart = Math.max(0, mStart - sp.start);
          const localEnd = Math.min(itemLen, mEnd - sp.start);
          const totalWeight = Math.max(0.5, measureSliceWeight(item.str, 0, itemLen));
          const prefixWeight = measureSliceWeight(item.str, 0, localStart);
          const matchWeight = Math.max(0.5, measureSliceWeight(item.str, localStart, localEnd));
          // Proportional horizontal interpolation + small PDF-space safety pad so 0 edge glyphs peek out
          const edgePad = Math.max(2.5, fontH * 0.28);
          const subX = Math.max(0, baseX + (prefixWeight / totalWeight) * itemW - edgePad);
          const subW = Math.max(8, (matchWeight / totalWeight) * itemW + edgePad * 2);

          minX = Math.min(minX, subX);
          minY = Math.min(minY, baseY - fontH * 0.28);
          maxX = Math.max(maxX, subX + subW);
          maxY = Math.max(maxY, baseY + fontH * 1.08);
        }

        if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
          boxes.push({
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            token: entry.token,
          });
        }
      }
    }
  }

  return boxes;
}

function canRenderCanvasInEnvironment(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.9): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
    );
    if (blob) {
      return new Uint8Array(await blob.arrayBuffer());
    }
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function redactPdfBuffer(
  buffer: ArrayBuffer | Uint8Array,
  options: ContextGuardOptions & {
    maxPages?: number;
    scale?: number;
    jpegQuality?: number;
    skipRenderIfClean?: boolean;
    pdfWorkerSrc?: string;
    manualBoxes?: ManualPdfBox[];
    cachedPdf?: PdfCachedSession;
  } = {}
): Promise<{
  bytes: Uint8Array;
  analysis: ContextGuardAnalysis;
  pagesRedacted: number;
  totalPages: number;
  boxesDrawn: number;
  metadataStripped: boolean;
}> {
  const maxPages = options.maxPages ?? 120;
  const scale = options.scale ?? 1.6;
  const jpegQuality = options.jpegQuality ?? 0.88;
  const manualBoxes = options.manualBoxes ?? [];
  const cachedPdf = options.cachedPdf;
  const isBrowserEnv = typeof window !== 'undefined';
  const legacyPdfjsId = 'pdfjs-dist/legacy/build/pdf.mjs';

  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');

  let srcPdf: SharedPdfDocumentProxy;
  let ownedLoadingTask: { destroy: () => Promise<void> } | null = null;
  let bytesCopy: Uint8Array;
  let pageCount: number;
  let pageItemsList: PdfTextSpanItem[][];
  let pageTexts: string[];
  let cachedPageProxies: Array<SharedPdfPageProxy | null>;

  const extractSinglePdfPage = async (pdf: SharedPdfDocumentProxy, pageNum: number) => {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const items: PdfTextSpanItem[] = [];
    for (const rawItem of content.items) {
      if (
        rawItem &&
        typeof rawItem === 'object' &&
        'str' in rawItem &&
        typeof (rawItem as { str?: unknown }).str === 'string' &&
        (rawItem as { str: string }).str
      ) {
        const ri = rawItem as {
          str: string;
          transform?: number[];
          width?: number;
          height?: number;
        };
        items.push({
          str: ri.str,
          transform: Array.isArray(ri.transform) ? ri.transform : [1, 0, 0, 1, 0, 0],
          width: typeof ri.width === 'number' ? ri.width : 0,
          height: typeof ri.height === 'number' ? ri.height : 0,
        });
      }
    }
    return {
      page,
      items,
      text: reconstructPdfPageText(content.items as RawPdfTextItem[]),
    };
  };

  if (cachedPdf && cachedPdf.pageCount > 0) {
    // Zero re-parse for already-cached preview pages, plus seamless extraction of remaining pages
    // beyond the 25-page preview cap so multi-page contracts export completely without truncation.
    srcPdf = cachedPdf.pdfProxy;
    bytesCopy = cachedPdf.bytes;
    const totalPdfPages = srcPdf.numPages || cachedPdf.pageCount;
    pageCount = Math.min(totalPdfPages, maxPages);
    const cachedCount = Math.min(cachedPdf.pageItems.length, pageCount);
    pageItemsList = cachedPdf.pageItems.slice(0, cachedCount);
    pageTexts = cachedPdf.pageTexts.slice(0, cachedCount);
    cachedPageProxies = Array.from({ length: cachedCount }, () => null);

    if (pageCount > cachedCount) {
      const extraPages = await Promise.all(
        Array.from({ length: pageCount - cachedCount }, (_, idx) =>
          extractSinglePdfPage(srcPdf, cachedCount + idx + 1)
        )
      );
      for (const ep of extraPages) {
        pageItemsList.push(ep.items);
        pageTexts.push(ep.text);
        cachedPageProxies.push(ep.page);
      }
    }
  } else {
    const pdfjsLib = isBrowserEnv
      ? await import('pdfjs-dist')
      : await import(/* @vite-ignore */ legacyPdfjsId);

    if (options.pdfWorkerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = options.pdfWorkerSrc;
    } else if (isBrowserEnv && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      try {
        const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
      } catch {
        // ignore in non-Vite / Node test environments
      }
    }

    bytesCopy = buffer instanceof Uint8Array ? new Uint8Array(buffer) : new Uint8Array(buffer);
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytesCopy), useSystemFonts: true });
    ownedLoadingTask = loadingTask;
    srcPdf = (await loadingTask.promise) as unknown as SharedPdfDocumentProxy;

    pageCount = Math.min(srcPdf.numPages, maxPages);

    // Extract text spans across all pages in parallel for 2-3x faster scanning
    const extractedPages = await Promise.all(
      Array.from({ length: pageCount }, (_, idx) => extractSinglePdfPage(srcPdf, idx + 1))
    );

    pageItemsList = extractedPages.map((ep) => ep.items);
    pageTexts = extractedPages.map((ep) => ep.text);
    cachedPageProxies = extractedPages.map((ep) => ep.page);
  }

  const totalPages = srcPdf.numPages || pageCount;

  const fullText = pageTexts.filter(Boolean).join('\n\n');
  const analysis = analyzeWithContextGuard(fullText, options);

  // Ultra-fast path for extension interception on clean/educational PDFs: skip heavy canvas rasterization!
  if (
    options.skipRenderIfClean &&
    analysis.activeVault.length === 0 &&
    manualBoxes.length === 0
  ) {
    if (ownedLoadingTask) await ownedLoadingTask.destroy();
    return {
      bytes: bytesCopy,
      analysis,
      pagesRedacted: 0,
      totalPages,
      boxesDrawn: 0,
      metadataStripped: false,
    };
  }

  const outPdf = await PDFDocument.create();
  outPdf.setTitle('');
  outPdf.setAuthor('');
  outPdf.setSubject('');
  outPdf.setKeywords([]);
  outPdf.setCreator('PrivaGuard AI');
  outPdf.setProducer('PrivaGuard AI Local Redactor');

  let boxesDrawn = 0;

  if (canRenderCanvasInEnvironment()) {
    // Selective Dirty-Page Algorithm:
    // - Clean pages (0 detected boxes & 0 manual boxes): copy original vector page via pdf-lib (~1 ms/page!)
    // - Dirty pages (>= 1 secret): rasterize & burn solid-black [TOKEN_N] boxes in parallel batches of 3 (0 hidden text!)
    const pageVaultBoxes = pageItemsList.map((items) =>
      matchPdfTextItemsToVault(items, analysis.activeVault)
    );
    const pageManualBoxLists = Array.from({ length: pageCount }, (_, i) =>
      manualBoxes.filter((mb) => mb.pageNum === i + 1)
    );

    const dirtyIndices: number[] = [];
    let hasCleanPages = false;
    for (let i = 0; i < pageCount; i++) {
      if (pageVaultBoxes[i].length > 0 || pageManualBoxLists[i].length > 0) {
        dirtyIndices.push(i);
      } else {
        hasCleanPages = true;
      }
    }

    let srcPdfLibDoc: Awaited<ReturnType<typeof PDFDocument.load>> | null = null;
    if (hasCleanPages) {
      try {
        srcPdfLibDoc = await PDFDocument.load(bytesCopy, { ignoreEncryption: true });
      } catch {
        // Fallback: if pdf-lib cannot parse source directly, rasterize all pages cleanly
        srcPdfLibDoc = null;
        dirtyIndices.length = 0;
        for (let i = 0; i < pageCount; i++) dirtyIndices.push(i);
      }
    }

    const renderedMap = new Map<
      number,
      { width: number; height: number; jpgBytes: Uint8Array; boxes: number }
    >();
    const BATCH_SIZE = 3;

    for (let start = 0; start < dirtyIndices.length; start += BATCH_SIZE) {
      const slice = dirtyIndices.slice(start, start + BATCH_SIZE);
      const batchResults = await Promise.all(
        slice.map(async (pIdx) => {
          const page = cachedPageProxies[pIdx] ?? (await srcPdf.getPage(pIdx + 1));
          const baseViewport = page.getViewport({ scale: 1 });
          const renderViewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(renderViewport.width));
          canvas.height = Math.max(1, Math.round(renderViewport.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          await page.render({
            canvasContext: ctx,
            viewport: renderViewport,
            canvas,
          }).promise;

          const isBlackout = options.maskStyle === 'blackout';
          let localBoxes = 0;
          for (const box of pageVaultBoxes[pIdx]) {
            const p1 = renderViewport.convertToViewportPoint(box.x, box.y);
            const p2 = renderViewport.convertToViewportPoint(box.x + box.width, box.y + box.height);
            const rx = Math.max(0, Math.min(p1[0], p2[0]) - 3);
            const ry = Math.max(0, Math.min(p1[1], p2[1]) - 2);
            const rw = Math.max(18, Math.abs(p2[0] - p1[0]) + 6);
            const rh = Math.max(14, Math.abs(p2[1] - p1[1]) + 4);

            ctx.fillStyle = '#09090b';
            ctx.fillRect(rx, ry, rw, rh);

            if (!isBlackout) {
              const fontSize = Math.max(9, Math.min(13, Math.round(rh * 0.62)));
              ctx.fillStyle = '#ffffff';
              ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
              ctx.textBaseline = 'middle';
              ctx.fillText(box.token, rx + 4, ry + rh / 2, Math.max(10, rw - 8));
            }
            localBoxes += 1;
          }

          for (const mb of pageManualBoxLists[pIdx]) {
            const mx = Math.max(0, Math.round(mb.xRatio * canvas.width));
            const my = Math.max(0, Math.round(mb.yRatio * canvas.height));
            const mw = Math.max(16, Math.round(mb.wRatio * canvas.width));
            const mh = Math.max(14, Math.round(mb.hRatio * canvas.height));
            ctx.fillStyle = '#09090b';
            ctx.fillRect(mx, my, mw, mh);
            if (!isBlackout) {
              const fontSize = Math.max(9, Math.min(13, Math.round(mh * 0.45)));
              ctx.fillStyle = '#ffffff';
              ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
              ctx.textBaseline = 'middle';
              ctx.fillText(mb.label || '[HIDDEN]', mx + 4, my + mh / 2, Math.max(10, mw - 8));
            }
            localBoxes += 1;
          }

          const jpgBytes = await canvasToJpegBytes(canvas, jpegQuality);
          return {
            pIdx,
            width: baseViewport.width,
            height: baseViewport.height,
            jpgBytes,
            boxes: localBoxes,
          };
        })
      );

      for (const item of batchResults) {
        if (item) renderedMap.set(item.pIdx, item);
      }
      // Yield cooperatively between dirty-page batches so Web App & Chrome Extension tabs never freeze
      if (start + BATCH_SIZE < dirtyIndices.length) {
        await yieldToMain();
      }
    }

    for (let pIdx = 0; pIdx < pageCount; pIdx++) {
      const dirty = renderedMap.get(pIdx);
      if (dirty) {
        boxesDrawn += dirty.boxes;
        const embedded = await outPdf.embedJpg(dirty.jpgBytes);
        const outPage = outPdf.addPage([dirty.width, dirty.height]);
        outPage.drawImage(embedded, {
          x: 0,
          y: 0,
          width: dirty.width,
          height: dirty.height,
        });
      } else if (srcPdfLibDoc && pIdx < srcPdfLibDoc.getPageCount()) {
        const [copiedPage] = await outPdf.copyPages(srcPdfLibDoc, [pIdx]);
        outPdf.addPage(copiedPage);
      }
    }
  } else {
    const font = await outPdf.embedFont(StandardFonts.Helvetica);
    for (let p = 0; p < pageCount; p++) {
      const boxes = matchPdfTextItemsToVault(pageItemsList[p], analysis.activeVault);
      boxesDrawn += boxes.length + manualBoxes.filter((mb) => mb.pageNum === p + 1).length;
      const sanitizedPageText = replaceWithVault(pageTexts[p] || '', analysis.activeVault);
      const outPage = outPdf.addPage([612, 792]);
      const asciiSafe = sanitizedPageText.replace(/[^\x20-\x7E\n]/g, ' ');
      const lines = asciiSafe.match(/.{1,82}/g) || [''];
      let y = 750;
      for (const line of lines.slice(0, 48)) {
        outPage.drawText(line, { x: 42, y, size: 10, font, color: rgb(0.1, 0.1, 0.1) });
        y -= 14;
      }
    }
  }

  if (ownedLoadingTask) await ownedLoadingTask.destroy();
  const outBytes = await outPdf.save({ useObjectStreams: false });

  return {
    bytes: outBytes,
    analysis,
    pagesRedacted: pageCount,
    totalPages,
    boxesDrawn,
    metadataStripped: true,
  };
}

function safeOutputName(originalName: string): string {
  const clean = originalName.trim() || 'document.txt';
  return clean.toLowerCase().startsWith('safe-') ? clean : `safe-${clean}`;
}

export async function redactFileLocally(
  file: File,
  options: ContextGuardOptions & {
    pdfWorkerSrc?: string;
    manualBoxes?: ManualPdfBox[];
    cachedPdf?: PdfCachedSession;
    cachedDocx?: DocxCachedSession;
    cachedXlsx?: XlsxCachedSession;
  } = {}
): Promise<RedactedFileResult> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ext = getFileExtension(file.name);
  const mime = (file.type || '').toLowerCase();

  if (
    ext === 'xlsx' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    const buffer = options.cachedXlsx?.arrayBuffer ?? (await file.arrayBuffer());
    const { redactXlsxBuffer } = await import('./xlsxRedactor.ts');
    const res = await redactXlsxBuffer(buffer, options);
    const outMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const blob = new Blob([res.bytes.buffer as ArrayBuffer], { type: outMime });
    return {
      blob,
      fileName: safeOutputName(file.name),
      mimeType: outMime,
      formatPreserved: true,
      contextAnalysis: res.analysis,
      metadataStripped: res.metadataStripped,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  if (
    ext === 'docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const buffer = options.cachedDocx?.arrayBuffer ?? (await file.arrayBuffer());
    const res = await redactDocxBuffer(buffer, options);
    const outMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const blob = new Blob([res.bytes.buffer as ArrayBuffer], { type: outMime });
    return {
      blob,
      fileName: safeOutputName(file.name),
      mimeType: outMime,
      formatPreserved: true,
      contextAnalysis: res.analysis,
      metadataStripped: res.metadataStripped,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  if (ext === 'pdf' || mime === 'application/pdf') {
    const buffer = options.cachedPdf ? options.cachedPdf.bytes : await file.arrayBuffer();
    const res = await redactPdfBuffer(buffer, options);
    const outMime = 'application/pdf';
    const blob = new Blob([res.bytes.buffer as ArrayBuffer], { type: outMime });
    const exportWarning =
      res.totalPages > res.pagesRedacted
        ? `Exported first ${res.pagesRedacted} of ${res.totalPages} pages`
        : undefined;
    return {
      blob,
      fileName: safeOutputName(file.name),
      mimeType: outMime,
      formatPreserved: true,
      contextAnalysis: res.analysis,
      metadataStripped: res.metadataStripped,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
      ...(exportWarning ? { exportWarning } : {}),
    };
  }

  if (ext === 'json' || mime === 'application/json') {
    const raw = await file.text();
    const res = redactJsonTextPreservingSyntax(raw, options);
    const outMime = 'application/json;charset=utf-8';
    const blob = new Blob([res.redactedText], { type: outMime });
    return {
      blob,
      fileName: safeOutputName(file.name),
      mimeType: outMime,
      formatPreserved: res.validJson,
      contextAnalysis: res.analysis,
      metadataStripped: false,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  if (ext === 'csv' || mime === 'text/csv') {
    const raw = await file.text();
    const res = redactCsvTextPreservingStructure(raw, options);
    const outMime = 'text/csv;charset=utf-8';
    const blob = new Blob([res.redactedText], { type: outMime });
    return {
      blob,
      fileName: safeOutputName(file.name),
      mimeType: outMime,
      formatPreserved: true,
      contextAnalysis: res.analysis,
      metadataStripped: false,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  const raw = await file.text();
  const analysis = analyzeWithContextGuard(raw, options);
  const formattedOut = formatTextWithMaskStyle(analysis.redactedText, options.maskStyle);
  const outMime =
    ext === 'md'
      ? 'text/markdown;charset=utf-8'
      : 'text/plain;charset=utf-8';
  const blob = new Blob([formattedOut], { type: outMime });

  return {
    blob,
    fileName: safeOutputName(file.name),
    mimeType: outMime,
    formatPreserved: true,
    contextAnalysis: analysis,
    metadataStripped: false,
    processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
  };
}

/**
 * Exports the user's sanitized document in any desired format:
 * - 'original': preserves the uploaded file's native format (.docx OpenXML, .pdf visual-redacted, .csv, .json, etc.)
 * - 'pdf' / 'docx' / 'md' / 'txt' / 'json': converts sanitized content cleanly into the requested format in RAM,
 *   preserving Word tables/headings/Unicode when converting DOCX/CSV/MD/JSON -> Redacted PDF.
 */
export async function exportSanitizedDocumentAs(
  rawText: string,
  originalFile: File | null,
  targetFormat: SafeDocumentExportFormat,
  options: ContextGuardOptions & {
    pdfWorkerSrc?: string;
    manualBoxes?: ManualPdfBox[];
    cachedPdf?: PdfCachedSession;
    cachedDocx?: DocxCachedSession;
    cachedXlsx?: XlsxCachedSession;
  } = {}
): Promise<RedactedFileResult> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (targetFormat === 'original' && originalFile) {
    return redactFileLocally(originalFile, options);
  }

  const origExt = originalFile ? getFileExtension(originalFile.name) : '';

  // If user chose the same format as originalFile (.docx, .pdf, .json), preserve exact native layout!
  if (originalFile) {
    if (
      (targetFormat === 'docx' && origExt === 'docx') ||
      (targetFormat === 'pdf' && origExt === 'pdf') ||
      (targetFormat === 'json' && origExt === 'json')
    ) {
      return redactFileLocally(originalFile, options);
    }
  }

  const baseStem = originalFile
    ? originalFile.name.replace(/\.[^.]+$/, '')
    : `privaguard-safe-${Date.now()}`;
  const safeStem = baseStem.toLowerCase().startsWith('safe-') ? baseStem : `safe-${baseStem}`;

  // Cross-format DOCX -> Redacted PDF (preserves Word headings, tables, bold, lists, images & Unicode, zero PrivaGuard chrome!)
  if (targetFormat === 'pdf' && originalFile && origExt === 'docx') {
    const buffer = options.cachedDocx?.arrayBuffer ?? (await originalFile.arrayBuffer());
    const redactedDocx = await redactDocxBuffer(buffer, {
      ...options,
      visualHighlightTokens: false,
    });
    const { renderRedactedDocxToPdfBytes } = await import('./richPdfRenderer.ts');
    const pdfBytes = await renderRedactedDocxToPdfBytes(
      redactedDocx.bytes,
      safeStem,
      redactedDocx.analysis.activeVault.length,
      false
    );
    const mimeType = 'application/pdf';
    return {
      blob: new Blob([pdfBytes.buffer as ArrayBuffer], { type: mimeType }),
      fileName: `${safeStem}.pdf`,
      mimeType,
      formatPreserved: true,
      contextAnalysis: redactedDocx.analysis,
      metadataStripped: true,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  const analysis = analyzeWithContextGuard(rawText, options);
  const formattedSafeText = formatTextWithMaskStyle(analysis.redactedText, options.maskStyle);

  if (targetFormat === 'docx') {
    const bytes = await buildNativeDocxBytes('', formattedSafeText, false);
    const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    return {
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
      fileName: `${safeStem}.docx`,
      mimeType,
      formatPreserved: true,
      contextAnalysis: analysis,
      metadataStripped: true,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  if (targetFormat === 'pdf') {
    const structuredKind: 'md' | 'csv' | 'json' | 'txt' =
      origExt === 'csv' || origExt === 'xlsx'
        ? 'csv'
        : origExt === 'json'
          ? 'json'
          : origExt === 'md' || origExt === 'markdown'
            ? 'md'
            : 'txt';
    const textForPdf =
      structuredKind === 'csv'
        ? redactCsvTextPreservingStructure(rawText, options).redactedText
        : structuredKind === 'json'
          ? redactJsonTextPreservingSyntax(rawText, options).redactedText
          : formattedSafeText;
    let bytes: Uint8Array;
    if (typeof document !== 'undefined') {
      const { renderStructuredTextToPdfBytes } = await import('./richPdfRenderer.ts');
      bytes = await renderStructuredTextToPdfBytes(
        structuredKind,
        textForPdf,
        safeStem,
        analysis.activeVault.length,
        false
      );
    } else {
      bytes = await buildCleanPdfBytes('', textForPdf, false);
    }
    const mimeType = 'application/pdf';
    return {
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
      fileName: `${safeStem}.pdf`,
      mimeType,
      formatPreserved: true,
      contextAnalysis: analysis,
      metadataStripped: true,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  if (targetFormat === 'json') {
    const jsonRes = redactJsonTextPreservingSyntax(rawText, options);
    const outText = jsonRes.validJson
      ? jsonRes.redactedText
      : JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          contextKind: analysis.contextKind,
          maskedCount: analysis.activeVault.length,
          safeText: formattedSafeText,
        },
        null,
        2
      );
    const mimeType = 'application/json;charset=utf-8';
    return {
      blob: new Blob([outText], { type: mimeType }),
      fileName: `${safeStem}.json`,
      mimeType,
      formatPreserved: true,
      contextAnalysis: analysis,
      metadataStripped: false,
      processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
    };
  }

  const isMd = targetFormat === 'md';
  const mimeType = isMd ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
  return {
    blob: new Blob([formattedSafeText], { type: mimeType }),
    fileName: `${safeStem}.${isMd ? 'md' : 'txt'}`,
    mimeType,
    formatPreserved: true,
    contextAnalysis: analysis,
    metadataStripped: false,
    processingMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(1)),
  };
}
