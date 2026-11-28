import { redactPdfBuffer } from '../../src/services/fileRedactor';
import { base64ToBytesFast, bytesToBase64Fast } from './runtimeBridge';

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
      const inputBytes = await base64ToBytesFast(req.base64Bytes || '');
      const pdfWorkerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');
      const res = await redactPdfBuffer(inputBytes, {
        smartContextGuard: req.smartContextGuard !== false,
        pdfWorkerSrc,
        scale: 1.25,
        jpegQuality: 0.78,
        skipRenderIfClean: true,
      });

      const outBase64 =
        res.pagesRedacted === 0 && res.boxesDrawn === 0
          ? req.base64Bytes || ''
          : await bytesToBase64Fast(res.bytes);

      safeRespond({
        ok: true,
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
