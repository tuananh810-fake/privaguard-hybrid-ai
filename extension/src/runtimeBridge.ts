/**
 * Zero-error MV3 Chrome messaging & native C++ fast Base64 bridge.
 * Guarantees chrome.runtime.lastError is ALWAYS consumed so Chrome never logs
 * "Unchecked runtime.lastError: ... message channel closed before a response was received".
 */

function consumeLastError(): string | null {
  try {
    const err = (chrome.runtime as unknown as { lastError?: { message?: string } }).lastError;
    return err?.message ?? null;
  } catch {
    return null;
  }
}

export interface SafeMessageResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export function safeSendMessage<T = unknown>(
  payload: Record<string, unknown>,
  timeoutMs = 25_000
): Promise<SafeMessageResult<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: SafeMessageResult<T>) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(res);
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            finish({ ok: false, error: 'Extension worker timed out — please retry.' });
          }, timeoutMs)
        : null;

    try {
      chrome.runtime.sendMessage(payload, (response?: unknown) => {
        const lastErr = consumeLastError();
        if (lastErr) {
          finish({ ok: false, error: lastErr });
          return;
        }
        if (response === undefined) {
          finish({ ok: false, error: 'No response from extension worker' });
          return;
        }
        finish({ ok: true, data: response as T });
      });
    } catch (err) {
      finish({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * Fire-and-forget notification. Always passes a callback that consumes chrome.runtime.lastError,
 * and background listeners for fire-and-forget messages MUST return false.
 */
export function safeNotify(payload: Record<string, unknown>): void {
  try {
    chrome.runtime.sendMessage(payload, () => {
      void consumeLastError();
    });
  } catch {
    // ignore outside extension context or after reload
  }
}

/**
 * Fast Base64 encoder: uses native C++ FileReader for buffers >= 16 KB (5-10x faster than JS loops),
 * and tight chunked btoa for tiny payloads.
 */
export async function bytesToBase64Fast(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength >= 16_384 && typeof FileReader !== 'undefined' && typeof Blob !== 'undefined') {
    const copy = new Uint8Array(bytes);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('FileReader base64 encode failed'));
      reader.readAsDataURL(new Blob([copy.buffer], { type: 'application/octet-stream' }));
    });
    const comma = dataUrl.indexOf(',');
    return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  }

  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * Fast Base64 decoder: uses Chrome's native C++ data-URL fetch decoder for strings >= 24 KB,
 * avoiding slow byte-by-byte JS loops on multi-MB PDFs.
 */
export async function base64ToBytesFast(b64: string): Promise<Uint8Array> {
  if (!b64) return new Uint8Array(0);
  if (b64.length >= 24_576 && typeof fetch === 'function') {
    try {
      const res = await fetch(`data:application/octet-stream;base64,${b64}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      // Fallback to sync atob below
    }
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
