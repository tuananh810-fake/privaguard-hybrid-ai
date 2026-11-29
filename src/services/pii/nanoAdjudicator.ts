import type { ClassifiedEntity, NanoAdjudicationResult } from './contextScorer.ts';

// ---------------------------------------------------------------------------
// Tier 2: Async On-Device Gemini Nano Contextual Adjudicator (Bounded + Cached)
// ---------------------------------------------------------------------------

interface NanoAdjudicationDecision {
  text: string;
  sensitive: boolean;
  reason?: string;
}

const MAX_ADJUDICATION_CACHE = 32;
const adjudicationCache = new Map<string, Map<string, { sensitive: boolean; reason: string }>>();

function fingerprintAdjudication(rawText: string, candidates: ClassifiedEntity[]): string {
  const sample = rawText.slice(0, 240) + '|' + rawText.slice(-120) + '|' + rawText.length;
  const items = candidates.map((c) => `${c.category}:${c.original}`).join(',');
  return `${sample}::${items}`;
}

function parseNanoAdjudicationJson(raw: string): NanoAdjudicationDecision[] {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  let candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  candidate = candidate.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
  try {
    const parsed = JSON.parse(candidate);
    if (!Array.isArray(parsed)) return [];
    const out: NanoAdjudicationDecision[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { text?: unknown }).text === 'string' &&
        typeof (item as { sensitive?: unknown }).sensitive === 'boolean'
      ) {
        const obj = item as { text: string; sensitive: boolean; reason?: unknown };
        out.push({
          text: obj.text.trim(),
          sensitive: obj.sensitive,
          reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 80) : undefined,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Tier-2 On-Device Gemini Nano adjudicator for ambiguous entities ONLY (0.35 <= confidence <= 0.75).
 * Respects Hard-Override Safety Invariant: Nano can NEVER downgrade `isHardSecret === true`.
 * Always degrades cleanly to Tier-1 decisions when Nano is unavailable or times out.
 */
export async function adjudicateAmbiguousWithNano(
  rawText: string,
  entities: ClassifiedEntity[],
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<NanoAdjudicationResult> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const timeoutMs = options.timeoutMs ?? 6_000;
  const candidates = entities.filter(
    (e) => !e.isHardSecret && e.confidence >= 0.35 && e.confidence <= 0.75
  );

  if (candidates.length === 0) {
    return {
      entities,
      usedNano: false,
      cached: false,
      timedOut: false,
      latencyMs: 0,
    };
  }

  const cacheKey = fingerprintAdjudication(rawText, candidates);
  const cachedMap = adjudicationCache.get(cacheKey);
  if (cachedMap) {
    const updated = entities.map((e) => {
      if (e.isHardSecret) return e;
      const hit = cachedMap.get(e.original.toLowerCase());
      if (!hit) return e;
      return {
        ...e,
        decision: hit.sensitive ? ('MASK_REQUIRED' as const) : ('KEEP_SAFE_CONTEXT' as const),
        confidence: hit.sensitive ? 0.88 : 0.16,
        reason:
          hit.reason ||
          (hit.sensitive ? 'Confirmed sensitive by on-device Nano' : 'Confirmed benign by on-device Nano'),
      };
    });
    return {
      entities: updated,
      usedNano: true,
      cached: true,
      timedOut: false,
      latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
    };
  }

  const g = globalThis as unknown as {
    LanguageModel?: {
      availability?: (opts?: unknown) => Promise<string>;
      create?: (opts?: unknown) => Promise<{
        prompt: (text: string, opts?: { signal?: AbortSignal }) => Promise<string>;
        destroy?: () => void;
      }>;
    };
  };

  if (!g.LanguageModel?.availability || !g.LanguageModel?.create) {
    return { entities, usedNano: false, cached: false, timedOut: false, latencyMs: 0 };
  }

  let status = '';
  try {
    status = (await g.LanguageModel.availability({ expectedOutputs: [{ type: 'text', languages: ['en'] }] })).toLowerCase();
  } catch {
    try {
      status = (await g.LanguageModel.availability()).toLowerCase();
    } catch {
      return { entities, usedNano: false, cached: false, timedOut: false, latencyMs: 0 };
    }
  }
  if (status !== 'available' && status !== 'readily') {
    return { entities, usedNano: false, cached: false, timedOut: false, latencyMs: 0 };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let session: { prompt: (text: string, opts?: { signal?: AbortSignal }) => Promise<string>; destroy?: () => void } | null = null;
  try {
    session = await g.LanguageModel.create({
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
      initialPrompts: [
        {
          role: 'system',
          content:
            'You are a strict local privacy classifier. Decide if each candidate string is REAL private/confidential data (sensitive: true) OR benign homework/tutorial/public/placeholder data (sensitive: false). Reply ONLY with a JSON array: [{"text":"...","sensitive":true,"reason":"short reason"}].',
        },
      ],
    });

    const snippet = rawText.slice(0, 1400);
    const list = candidates.map((c) => `- (${c.category}) "${c.original}"`).join('\n');
    const prompt = `Context snippet:\n"""\n${snippet}\n"""\n\nCandidates:\n${list}\n\nJSON array:`;
    const rawOut = await session.prompt(prompt, { signal: controller.signal });
    const parsed = parseNanoAdjudicationJson(rawOut);

    const decisionMap = new Map<string, { sensitive: boolean; reason: string }>();
    for (const d of parsed) {
      decisionMap.set(d.text.toLowerCase(), {
        sensitive: d.sensitive,
        reason: d.reason || (d.sensitive ? 'Confirmed sensitive (Nano)' : 'Benign context (Nano)'),
      });
    }

    if (decisionMap.size > 0) {
      if (adjudicationCache.size >= MAX_ADJUDICATION_CACHE) {
        const firstKey = adjudicationCache.keys().next().value;
        if (firstKey) adjudicationCache.delete(firstKey);
      }
      adjudicationCache.set(cacheKey, decisionMap);
    }

    const updated = entities.map((e) => {
      if (e.isHardSecret) return e;
      const hit = decisionMap.get(e.original.toLowerCase());
      if (!hit) return e;
      return {
        ...e,
        decision: hit.sensitive ? ('MASK_REQUIRED' as const) : ('KEEP_SAFE_CONTEXT' as const),
        confidence: hit.sensitive ? 0.88 : 0.16,
        reason: hit.reason,
      };
    });

    return {
      entities: updated,
      usedNano: true,
      cached: false,
      timedOut: false,
      latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
    };
  } catch {
    return {
      entities,
      usedNano: false,
      cached: false,
      timedOut,
      latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
    try {
      session?.destroy?.();
    } catch {
      // ignore
    }
  }
}
