export type PiiCategory =
  | 'SECRET'
  | 'CARD'
  | 'ID'
  | 'DOB'
  | 'EMAIL'
  | 'PHONE'
  | 'IP'
  | 'PERSON'
  | 'ORG'
  | 'ADDRESS'
  | 'LOCATION'
  | 'CUSTOM';

export type VaultSource = 'regex' | 'nano' | 'manual';

export interface VaultEntry {
  token: string;
  category: PiiCategory;
  original: string;
  source: VaultSource;
}

export interface TaggedSensitiveTerm {
  text: string;
  source: VaultSource;
  category?: PiiCategory;
}

export type SensitiveTermInput = string | TaggedSensitiveTerm;

export interface CategoryBreakdown {
  category: PiiCategory;
  count: number;
}

export interface SourceCounts {
  regex: number;
  nano: number;
  manual: number;
}

export interface RedactionResult {
  redactedText: string;
  vault: VaultEntry[];
  bytesShielded: number;
  leaksFound: number;
  breakdown: CategoryBreakdown[];
  sourceCounts: SourceCounts;
  privacyScore: number; // 0-100 risk exposure before shielding
  shieldTimeMs: number;
}

export type CategoryFilter = Record<PiiCategory, boolean>;

export const DEFAULT_CATEGORY_FILTER: CategoryFilter = {
  SECRET: true,
  CARD: true,
  ID: true,
  DOB: true,
  EMAIL: true,
  PHONE: true,
  IP: true,
  PERSON: true,
  ORG: true,
  ADDRESS: true,
  LOCATION: true,
  CUSTOM: true,
};

interface PatternRule {
  category: PiiCategory;
  regex: RegExp;
  validate?: (match: string) => boolean;
}

const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
// Matches valid IPv4 (0-255 octets) with optional :port, while skipping v1.2.3.4 and 1.2.3.4-rc1 / -alpha / -beta / -dev / -snapshot
const IPV4_REGEX = new RegExp(
  `(?<![vV\\d.])\\b(?:${IPV4_OCTET}\\.){3}${IPV4_OCTET}(?::\\d{2,5})?\\b(?!-(?:rc|alpha|beta|dev|snapshot)[0-9a-zA-Z.-]*\\b)(?!\\.\\d)`,
  'gi'
);

const PII_RULES: PatternRule[] = [
  // PEM Private Keys, DB connection URIs, JWTs, API keys, cloud/webhook/bot tokens, Basic Auth, .env/URL secrets
  {
    category: 'SECRET',
    regex:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:\b(?:postgres|postgresql|mongodb(?:\+srv)?|mysql|redis):\/\/[^\s'"`<>]+)|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|\b(?:AIza[0-9A-Za-z\-_]{20,}|sk-ant-[A-Za-z0-9\-_]{20,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9\-_]{16,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pou]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|whsec_[A-Za-z0-9]{20,}|SG\.[A-Za-z0-9\-_]{16,}\.[A-Za-z0-9\-_]{16,}|hf_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|Bearer\s+[A-Za-z0-9\-._~+/]+=*|Basic\s+[A-Za-z0-9+/]{12,}={0,2}|AKIA[0-9A-Z]{16}|\d{8,10}:AA[A-Za-z0-9_-]{30,})\b|(?<=[?&](?:token|api_key|apikey|access_token|sig|signature|secret)=)[A-Za-z0-9\-._~%+/]{12,}|(?<=["']?(?:PASSWORD|DB_PASS|DB_PASSWORD|SECRET_KEY|CLIENT_SECRET|AWS_SECRET_ACCESS_KEY|SUPABASE_SERVICE_ROLE_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN)["']?\s*[:=]\s*["']?)[A-Za-z0-9!@#$%^&*+=._~/-]{8,128}/g,
  },
  // Credit cards (16-digit PAN, 15-digit AMEX) & IBANs
  {
    category: 'CARD',
    regex:
      /\b(?:\d{4}[-\s]?){3}\d{4}\b|\b3[47]\d{2}[-\s]?\d{6}[-\s]?\d{5}\b|\b[A-Z]{2}\d{2}[A-Z0-9]{11,26}\b/g,
  },
  // SSN / National ID / Patient ID / Vietnam 12-digit CCCD
  {
    category: 'ID',
    regex: /\b\d{3}-\d{2}-\d{4}\b|\b(?:MRN|PID|CCCD|CMND|ID)[#:\s-]*\d{5,12}\b|\b0\d{11}\b/gi,
  },
  // Email addresses
  {
    category: 'EMAIL',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  // Phone numbers (international & local, including +84 912-345-678 and VN landlines 028-3822-1234; excludes dotted-quads like 999.999.999.999)
  {
    category: 'PHONE',
    regex:
      /(?<!\d\.)(?<!\d)(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{3,4}(?!\.\d)(?!\d)|(?<!\d\.)\b0\d{2,3}[\s.-]?\d{3}[\s.-]?\d{3,4}(?!\.\d)(?!\d)|(?<!\d\.)\b0\d{2}[\s.-]\d{4}[\s.-]\d{4}(?!\.\d)(?!\d)/g,
  },
  // Valid IPv4 (strict 0-255 octets, skips v1.2.3.4 and 1.2.3.4-rc1 versions)
  {
    category: 'IP',
    regex: IPV4_REGEX,
  },
];

const CATEGORY_WEIGHT: Record<PiiCategory, number> = {
  SECRET: 35,
  CARD: 30,
  ID: 25,
  DOB: 12,
  EMAIL: 10,
  PHONE: 12,
  IP: 12,
  PERSON: 10,
  ORG: 8,
  ADDRESS: 12,
  LOCATION: 8,
  CUSTOM: 10,
};

const EXISTING_TOKEN_SPAN_REGEX = /\[[A-Z]+_\d+\]/g;
const TEXT_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getProtectedTokenSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  EXISTING_TOKEN_SPAN_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EXISTING_TOKEN_SPAN_REGEX.exec(text)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

export function countVaultBySource(vault: VaultEntry[]): SourceCounts {
  const counts: SourceCounts = { regex: 0, nano: 0, manual: 0 };
  for (const entry of vault) {
    if (entry.source === 'nano') counts.nano += 1;
    else if (entry.source === 'manual') counts.manual += 1;
    else counts.regex += 1;
  }
  return counts;
}

export function redactLocally(
  rawText: string,
  extraSensitiveTerms: SensitiveTermInput[] = [],
  enabledCategories: CategoryFilter = DEFAULT_CATEGORY_FILTER,
  existingVault: VaultEntry[] = []
): RedactionResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let redacted = rawText;

  // Inherit existing vault entries & token counters so follow-up Q&A never collides with document tokens
  const vault: VaultEntry[] = existingVault.map((e) => ({ ...e, source: e.source ?? 'regex' }));
  const seen = new Map<string, string>();
  const counters: Record<string, number> = {};

  for (const entry of vault) {
    seen.set(entry.original, entry.token);
    const numMatch = entry.token.match(/_(\d+)\]$/);
    if (numMatch) {
      const idx = Number(numMatch[1]);
      counters[entry.category] = Math.max(counters[entry.category] || 0, idx);
    }
  }

  const registerToken = (original: string, category: PiiCategory, source: VaultSource): string => {
    const trimmed = original.trim();
    if (!trimmed) return original;
    const existing = seen.get(trimmed);
    if (existing) return existing;
    counters[category] = (counters[category] || 0) + 1;
    const token = `[${category}_${counters[category]}]`;
    seen.set(trimmed, token);
    vault.push({ token, category, original: trimmed, source });
    return token;
  };

  for (const rule of PII_RULES) {
    if (!enabledCategories[rule.category]) continue;
    rule.regex.lastIndex = 0;
    redacted = redacted.replace(rule.regex, (match) => {
      if (rule.validate && !rule.validate(match)) return match;
      return registerToken(match, rule.category, 'regex');
    });
  }

  if (
    enabledCategories.ID ||
    enabledCategories.DOB ||
    enabledCategories.CARD ||
    enabledCategories.PERSON ||
    enabledCategories.ORG ||
    enabledCategories.ADDRESS ||
    enabledCategories.LOCATION ||
    enabledCategories.CUSTOM
  ) {
    // Normalize string and tagged regex/Nano/manual terms, keeping longest matches first
    const normalizedTerms: Array<{ text: string; source: VaultSource; category: PiiCategory }> = [];
    const dedup = new Set<string>();

    for (const item of extraSensitiveTerms) {
      const raw = typeof item === 'string' ? item : item.text;
      const trimmed = raw.trim();
      if (trimmed.length < 2 || trimmed.startsWith('[') || trimmed.endsWith(']')) continue;
      const source: VaultSource = typeof item === 'string' ? 'manual' : item.source;
      const category: PiiCategory =
        typeof item === 'string' ? 'PERSON' : (item.category ?? (source === 'manual' ? 'CUSTOM' : 'PERSON'));
      if (enabledCategories[category] === false) continue;

      const key = trimmed.toLowerCase();
      if (dedup.has(key)) continue;
      dedup.add(key);
      normalizedTerms.push({ text: trimmed, source, category });
    }

    normalizedTerms.sort((a, b) => b.text.length - a.text.length);

    if (normalizedTerms.length > 0) {
      const termByLower = new Map<string, { source: VaultSource; category: PiiCategory }>();
      const patterns: string[] = [];
      const lowerRedacted = redacted.toLowerCase();

      for (const term of normalizedTerms) {
        const lower = term.text.toLowerCase();
        if (!lowerRedacted.includes(lower)) continue;
        if (!termByLower.has(lower)) {
          termByLower.set(lower, { source: term.source, category: term.category });
          const escaped = escapeRegExp(term.text);
          // Prevent numeric/date/ID substrings (e.g. "4/1/2006" inside "14/1/2006") from partial-matching
          if (term.category === 'DOB' || term.category === 'ID' || /^\d/.test(term.text)) {
            const pre = /^\d/.test(term.text) ? '(?<!\\d)' : '(?<![A-Za-z0-9_])';
            const post = /\d$/.test(term.text) ? '(?!\\d)' : '(?![A-Za-z0-9_])';
            patterns.push(`${pre}${escaped}${post}`);
          } else {
            patterns.push(escaped);
          }
        }
      }

      if (patterns.length > 0) {
        const combinedRgx = new RegExp(patterns.join('|'), 'gi');
        const tokenSpans = getProtectedTokenSpans(redacted);
        // Single-pass O(L) match preserving exact matched casing for lossless local re-hydration,
        // while never corrupting already-inserted [TOKEN_N] placeholders.
        redacted = redacted.replace(combinedRgx, (matched, offset: number) => {
          const end = offset + matched.length;
          if (tokenSpans.some((s) => offset < s.end && end > s.start)) {
            return matched;
          }
          const meta = termByLower.get(matched.toLowerCase());
          if (!meta) return matched;
          return registerToken(matched, meta.category, meta.source);
        });
      }
    }
  }

  const bytesShielded = vault.reduce(
    (acc, item) => acc + (TEXT_ENCODER ? TEXT_ENCODER.encode(item.original).length : item.original.length),
    0
  );
  const leaksFound = verifyZeroLeak(redacted, vault);

  const breakdownMap = new Map<PiiCategory, number>();
  let rawScore = 0;
  for (const entry of vault) {
    breakdownMap.set(entry.category, (breakdownMap.get(entry.category) || 0) + 1);
    rawScore += CATEGORY_WEIGHT[entry.category] || 10;
  }

  const breakdown: CategoryBreakdown[] = Array.from(breakdownMap.entries()).map(
    ([category, count]) => ({ category, count })
  );
  const sourceCounts = countVaultBySource(vault);

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;

  return {
    redactedText: redacted,
    vault,
    bytesShielded,
    leaksFound,
    breakdown,
    sourceCounts,
    privacyScore: Math.min(100, rawScore),
    shieldTimeMs: Number(elapsed.toFixed(2)),
  };
}

/**
 * Boundary-aware Zero-Leak inspector: returns exact original strings still present
 * in payload, while avoiding false positives when an IP like 1.2.3.4 is in the vault
 * and a version string like v1.2.3.4 or 1.2.3.4-rc1 legitimately remains in the text.
 */
export function findLeakedOriginals(
  payload: string,
  vault: Array<Pick<VaultEntry, 'token' | 'category' | 'original'>>
): string[] {
  if (!payload || vault.length === 0) return [];
  const leaks: string[] = [];
  for (const entry of vault) {
    if (entry.original.length < 2) continue;
    // O(L) fast-path: skip regex compilation completely when exact substring is absent (99.9% of cases)
    if (!payload.includes(entry.original)) continue;
    const escaped = escapeRegExp(entry.original);
    const startsWord = /^[A-Za-z0-9_]/.test(entry.original);
    const endsWord = /[A-Za-z0-9_]$/.test(entry.original);

    let pattern = escaped;
    if (entry.category === 'IP') {
      pattern = `(?<![vV\\d.])${escaped}(?!-(?:rc|alpha|beta|dev|snapshot)[0-9a-zA-Z.-]*\\b)(?!\\.\\d)`;
    } else {
      const pre = startsWord ? '(?<![A-Za-z0-9_])' : '';
      const post = endsWord ? '(?![A-Za-z0-9_])' : '';
      pattern = `${pre}${escaped}${post}`;
    }

    if (new RegExp(pattern).test(payload)) {
      leaks.push(entry.original);
    }
  }
  return leaks;
}

/**
 * Returns the number of leaked vault originals found in payload.
 */
export function verifyZeroLeak(
  payload: string,
  vault: Array<Pick<VaultEntry, 'token' | 'category' | 'original'>>
): number {
  return findLeakedOriginals(payload, vault).length;
}

/**
 * Computes exact UTF-8 byte length of any leaked PII strings (0 when clean).
 */
export function computeRawPiiBytes(leaks: string[]): number {
  if (leaks.length === 0) return 0;
  let total = 0;
  for (const item of leaks) {
    total += TEXT_ENCODER ? TEXT_ENCODER.encode(item).length : item.length;
  }
  return total;
}

export const GENERIC_TOKEN_REGEX = /\[[A-Z][A-Z0-9]*_\d+\]/g;

export function findUnknownTokens(text: string, vault: VaultEntry[]): string[] {
  const known = new Set(vault.map((v) => v.token));
  const unknown = new Set<string>();
  GENERIC_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = GENERIC_TOKEN_REGEX.exec(text)) !== null) {
    if (!known.has(match[0])) {
      unknown.add(match[0]);
    }
  }
  return Array.from(unknown);
}

export function rehydrateWithAudit(
  text: string,
  vault: VaultEntry[]
): { text: string; unknownTokens: string[] } {
  const unknownTokens = findUnknownTokens(text, vault);
  return {
    text: rehydrateLocally(text, vault),
    unknownTokens,
  };
}

export function rehydrateLocally(text: string, vault: VaultEntry[]): string {
  if (!text || vault.length === 0) return text;
  const byToken = new Map<string, string>();
  for (const entry of vault) {
    byToken.set(entry.token, entry.original);
  }
  // Single-pass O(L) replacement — eliminates O(V*L) intermediate string copies and prevents cascading replacement
  return text.replace(GENERIC_TOKEN_REGEX, (tok) => byToken.get(tok) ?? tok);
}

export function buildVaultLookup(vault: VaultEntry[]): Record<string, VaultEntry> {
  const map: Record<string, VaultEntry> = {};
  for (const entry of vault) {
    map[entry.token] = entry;
  }
  return map;
}
