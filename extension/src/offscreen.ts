import { redactPdfBuffer } from '../../src/services/fileRedactor';
import { base64ToBytesFast, bytesToBase64Fast } from './runtimeBridge';

// Pre-load pdf.worker.min.mjs directly into globalThis.pdfjsWorker so pdfjs-dist v6
// uses its in-process #mainThreadWorkerMessageHandler instead of spawning a nested
// Module Web Worker (which hangs indefinitely inside Chrome MV3 Offscreen Documents!).
let workerInitPromise: Promise<void> | null = null;

function ensureInProcessPdfWorker(): Promise<void> {
  if (workerInitPromise) return workerInitPromise;
  workerInitPromise = (async () => {
    const g = globalThis as unknown as { pdfjsWorker?: { WorkerMessageHandler?: unknown } };
    if (g.pdfjsWorker?.WorkerMessageHandler) return;
    const workerUrl = chrome.runtime.getURL('pdf.worker.min.mjs');
    const mod = (await import(/* @vite-ignore */ workerUrl)) as { WorkerMessageHandler?: unknown };
    g.pdfjsWorker = mod;
  })().catch(() => {
    workerInitPromise = null;
  });
  return workerInitPromise;
}

// Kick off worker module load immediately on offscreen boot (zero wait when first PDF drops!)
void ensureInProcessPdfWorker();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const req = message as {
    target?: string;
    type?: string;
    base64Bytes?: string;
    smartContextGuard?: boolean;
  };

  if (req.target !== 'offscreen') return false;

  if (req.type === 'OFFSCREEN_PING') {
    sendResponse({ ok: true });
    return false;
  }

  if (req.type !== 'OFFSCREEN_REDACT_PDF') return false;

  let responded = false;
  const safeRespond = (payload: unknown) => {
    if (responded) return;
    responded = true;
    try {
      sendResponse(payload);
    } catch {
      // ignore closed channel
    }
  };

  void (async () => {
    try {
      const [inputBytes] = await Promise.all([
        base64ToBytesFast(req.base64Bytes || ''),
        ensureInProcessPdfWorker(),
      ]);
      const pdfWorkerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');
      const res = await redactPdfBuffer(inputBytes, {
        smartContextGuard: req.smartContextGuard !== false,
        pdfWorkerSrc,
        scale: 1.25,
        jpegQuality: 0.78,
        skipRenderIfClean: true,
      });

      if (res.pagesRedacted === 0 && res.boxesDrawn === 0) {
        safeRespond({
          ok: true,
          unchanged: true,
          analysis: res.analysis,
          pagesRedacted: 0,
          boxesDrawn: 0,
          metadataStripped: false,
        });
        return;
      }

      const outBase64 = await bytesToBase64Fast(res.bytes);
      safeRespond({
        ok: true,
        unchanged: false,
        base64Bytes: outBase64,
        analysis: res.analysis,
        pagesRedacted: res.pagesRedacted,
        boxesDrawn: res.boxesDrawn,
        metadataStripped: res.metadataStripped,
      });
    } catch (err) {
      safeRespond({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
