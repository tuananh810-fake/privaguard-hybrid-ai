import { adjudicateAmbiguousWithNano, type ClassifiedEntity } from '../../src/services/sensitivityEngine';
import { safeSendMessage } from './runtimeBridge';

export interface ExtensionSettings {
  enabled: boolean;
  smartContextGuard: boolean;
  shieldedCount: number;
}

interface DiscoveredEntity {
  text: string;
  type: 'PERSON' | 'ORG' | 'ADDRESS' | 'LOCATION';
}

const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  smartContextGuard: true,
  shieldedCount: 0,
};

const VALID_TYPES = new Set<DiscoveredEntity['type']>(['PERSON', 'ORG', 'ADDRESS', 'LOCATION']);

let cachedNanoStatus: { value: { available: boolean; status: string }; expiresAt: number } | null = null;
const NANO_STATUS_TTL_MS = 5 * 60_000;

async function getSettings(): Promise<ExtensionSettings> {
  try {
    const stored = await chrome.storage.local.get(['privaguard_settings']);
    const saved = stored.privaguard_settings as Partial<ExtensionSettings> | undefined;
    return {
      enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : DEFAULT_SETTINGS.enabled,
      smartContextGuard:
        typeof saved?.smartContextGuard === 'boolean'
          ? saved.smartContextGuard
          : DEFAULT_SETTINGS.smartContextGuard,
      shieldedCount: typeof saved?.shieldedCount === 'number' ? saved.shieldedCount : 0,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next: ExtensionSettings = { ...current, ...patch };
  try {
    await chrome.storage.local.set({ privaguard_settings: next });
  } catch {
    // ignore storage errors
  }
  return next;
}

type ChromeLanguageModelSession = {
  prompt: (text: string, opts?: { signal?: AbortSignal }) => Promise<string>;
  clone?: () => Promise<ChromeLanguageModelSession>;
  destroy?: () => void;
};

type ChromeLanguageModelApi = {
  availability?: (opts?: unknown) => Promise<string>;
  create?: (opts?: unknown) => Promise<ChromeLanguageModelSession>;
};

let warmNanoBaseSession: ChromeLanguageModelSession | null = null;

function getLanguageModelApi(): ChromeLanguageModelApi | null {
  const g = globalThis as unknown as { LanguageModel?: ChromeLanguageModelApi };
  return g.LanguageModel ?? null;
}

async function checkNanoStatus(forceRefresh = false): Promise<{ available: boolean; status: string }> {
  const now = Date.now();
  if (!forceRefresh && cachedNanoStatus && now < cachedNanoStatus.expiresAt) {
    return cachedNanoStatus.value;
  }
  try {
    const lm = getLanguageModelApi();
    if (!lm?.availability) {
      const value = { available: false, status: 'unavailable' };
      cachedNanoStatus = { value, expiresAt: now + NANO_STATUS_TTL_MS };
      return value;
    }
    let status = '';
    try {
      status = (
        await lm.availability({ expectedOutputs: [{ type: 'text', languages: ['en'] }] })
      ).toLowerCase();
    } catch {
      status = (await lm.availability()).toLowerCase();
    }
    const value = {
      available: status === 'available' || status === 'readily',
      status,
    };
    cachedNanoStatus = { value, expiresAt: now + NANO_STATUS_TTL_MS };
    return value;
  } catch {
    return { available: false, status: 'unavailable' };
  }
}

function parseDiscoveredEntities(
  rawOutput: string,
  sourceText: string,
  alreadyMasked: string[]
): DiscoveredEntity[] {
  const fenced = rawOutput.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
  let candidate = fenced ? fenced[1].trim() : rawOutput.trim();
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  candidate = candidate.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');

  try {
    const parsed = JSON.parse(candidate);
    if (!Array.isArray(parsed)) return [];
    const maskedSet = new Set(alreadyMasked.map((s) => s.toLowerCase()));
    const seen = new Set<string>();
    const results: DiscoveredEntity[] = [];

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { text?: unknown; type?: unknown };
      if (typeof obj.text !== 'string' || typeof obj.type !== 'string') continue;
      const text = obj.text.trim();
      const type = obj.type.trim().toUpperCase() as DiscoveredEntity['type'];
      if (text.length < 2 || text.length > 80 || !VALID_TYPES.has(type)) continue;
      if (!sourceText.includes(text)) continue;
      const key = text.toLowerCase();
      if (maskedSet.has(key) || seen.has(key)) continue;
      seen.add(key);
      results.push({ text, type });
    }
    return results;
  } catch {
    return [];
  }
}

async function getOrCreateNanoBaseSession(lm: ChromeLanguageModelApi): Promise<ChromeLanguageModelSession | null> {
  if (warmNanoBaseSession) return warmNanoBaseSession;
  if (!lm.create) return null;
  warmNanoBaseSession = await lm.create({
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
    initialPrompts: [
      {
        role: 'system',
        content:
          'Extract private PERSON names, private ORG names, and street ADDRESSES from the text. Skip public famous figures, generic placeholders (John Doe, Nguyen Van A), and technical terms. Reply ONLY with a JSON array: [{"text":"exact substring","type":"PERSON|ORG|ADDRESS|LOCATION"}].',
      },
    ],
  });
  return warmNanoBaseSession;
}

async function discoverSemanticEntitiesLocal(
  rawText: string,
  alreadyMasked: string[],
  timeoutMs = 12_000
): Promise<{ entities: DiscoveredEntity[]; usedNano: boolean; timedOut: boolean }> {
  const lm = getLanguageModelApi();
  const status = await checkNanoStatus();
  if (!lm?.create || !status.available || !rawText.trim()) {
    return { entities: [], usedNano: false, timedOut: false };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let runSession: ChromeLanguageModelSession | null = null;
  let shouldDestroyRun = false;
  try {
    const base = await getOrCreateNanoBaseSession(lm);
    if (!base) return { entities: [], usedNano: false, timedOut: false };
    if (typeof base.clone === 'function') {
      runSession = await base.clone();
      shouldDestroyRun = true;
    } else {
      runSession = base;
    }
    const out = await runSession.prompt(rawText.slice(0, 1800), { signal: controller.signal });
    const entities = parseDiscoveredEntities(out, rawText, alreadyMasked);
    return { entities, usedNano: true, timedOut: false };
  } catch {
    try {
      warmNanoBaseSession?.destroy?.();
    } catch {
      // ignore
    }
    warmNanoBaseSession = null;
    return { entities: [], usedNano: false, timedOut };
  } finally {
    clearTimeout(timer);
    if (shouldDestroyRun) {
      try {
        runSession?.destroy?.();
      } catch {
        // ignore
      }
    }
  }
}

let offscreenCreating: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  if (offscreenCreating) return offscreenCreating;

  offscreenCreating = (async () => {
    try {
      const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (existing.length > 0) return;
    } catch {
      // Fallback if getContexts unavailable
    }
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['DOM_PARSER'],
        justification:
          'Render PDF pages to local Canvas and strip hidden text streams without host-page CSP interference.',
      });
    } catch {
      // Ignore already-created race
    }
  })();

  try {
    await offscreenCreating;
  } finally {
    offscreenCreating = null;
  }
}

async function waitForOffscreenReady(): Promise<boolean> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const ping = await safeSendMessage<{ ok?: boolean }>(
      { target: 'offscreen', type: 'OFFSCREEN_PING' },
      1_500
    );
    if (ping.ok && ping.data?.ok) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

chrome.runtime.onInstalled.addListener(() => {
  void getSettings().then((s) => saveSettings(s));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const req = message as {
    target?: string;
    type?: string;
    patch?: Partial<ExtensionSettings>;
    delta?: number;
    rawText?: string;
    alreadyMasked?: string[];
    entities?: ClassifiedEntity[];
    base64Bytes?: string;
    smartContextGuard?: boolean;
  };

  // Ignore messages addressed to the offscreen document so background never claims them
  if (req.target === 'offscreen') return false;

  // Fire-and-forget actions MUST return false so Chrome never keeps an unused async channel open
  if (req.type === 'INCREMENT_SHIELDED') {
    const delta = Math.max(0, Math.min(500, Number(req.delta || 0)));
    if (delta > 0) {
      void getSettings().then((cur) => saveSettings({ shieldedCount: cur.shieldedCount + delta }));
    }
    return false;
  }

  if (req.type === 'WARMUP_OFFSCREEN') {
    void ensureOffscreenDocument();
    return false;
  }

  let responded = false;
  const safeRespond = (payload: unknown) => {
    if (responded) return;
    responded = true;
    try {
      sendResponse(payload);
    } catch {
      // ignore if caller tab closed before async response
    }
  };

  if (req.type === 'GET_SETTINGS') {
    void getSettings()
      .then((settings) => safeRespond({ ok: true, settings }))
      .catch(() => safeRespond({ ok: true, settings: { ...DEFAULT_SETTINGS } }));
    return true;
  }

  if (req.type === 'SET_SETTINGS') {
    void saveSettings(req.patch || {})
      .then((settings) => safeRespond({ ok: true, settings }))
      .catch(() => safeRespond({ ok: false }));
    return true;
  }

  if (req.type === 'CHECK_NANO') {
    void checkNanoStatus()
      .then((nano) => safeRespond({ ok: true, nano }))
      .catch(() => safeRespond({ ok: true, nano: { available: false, status: 'unavailable' } }));
    return true;
  }

  if (req.type === 'NANO_SCAN') {
    const rawText = typeof req.rawText === 'string' ? req.rawText : '';
    const alreadyMasked = Array.isArray(req.alreadyMasked) ? req.alreadyMasked : [];
    const existingEntities = Array.isArray(req.entities) ? req.entities : [];

    void (async () => {
      try {
        const hasAmbiguous = existingEntities.some(
          (e) => !e.isHardSecret && e.confidence >= 0.35 && e.confidence <= 0.75
        );
        const semantic = await discoverSemanticEntitiesLocal(rawText, alreadyMasked, 12_000);
        const adjudicated = hasAmbiguous
          ? await adjudicateAmbiguousWithNano(rawText, existingEntities, { timeoutMs: 6_000 })
          : { entities: existingEntities, usedNano: false, timedOut: false };

        safeRespond({
          ok: true,
          discovered: semantic.entities,
          adjudicated: adjudicated.entities,
          usedNano: semantic.usedNano || adjudicated.usedNano,
          timedOut: semantic.timedOut || adjudicated.timedOut,
        });
      } catch (err) {
        safeRespond({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (req.type === 'ENSURE_OFFSCREEN') {
    void (async () => {
      try {
        await ensureOffscreenDocument();
        const ready = await waitForOffscreenReady();
        safeRespond({ ok: ready, error: ready ? undefined : 'Offscreen PDF worker failed to start' });
      } catch (err) {
        safeRespond({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (req.type === 'REDACT_PDF_FILE') {
    void (async () => {
      try {
        await ensureOffscreenDocument();
        await waitForOffscreenReady();
        const res = await safeSendMessage<Record<string, unknown>>(
          {
            target: 'offscreen',
            type: 'OFFSCREEN_REDACT_PDF',
            base64Bytes: req.base64Bytes,
            smartContextGuard: req.smartContextGuard !== false,
          },
          30_000
        );
        if (!res.ok || !res.data) {
          safeRespond({ ok: false, error: res.error || 'Offscreen PDF redactor did not respond' });
          return;
        }
        safeRespond(res.data);
      } catch (err) {
        safeRespond({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  return false;
});
