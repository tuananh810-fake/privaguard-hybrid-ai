// Lazy-loaded ES module for Chrome Extension content scripts (via web_accessible_resources).
// Bundles pdf.worker.min.mjs directly into globalThis.pdfjsWorker so pdfjs-dist v6 runs
// in-process with ZERO nested Web Workers, ZERO offscreen.html IPC, ZERO Base64, and ZERO timeouts.
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs';
import { redactPdfBuffer } from '../../src/services/fileRedactor';

(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

export { redactPdfBuffer };
