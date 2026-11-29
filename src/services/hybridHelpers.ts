export type AnalysisTask = 'executive' | 'risk_audit' | 'action_plan' | 'quick_offline';

export type NanoAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export const FAST_CLOUD_MODEL = 'gemini-3.5-flash-lite';
export const CLOUD_TTFT_TIMEOUT_MS = 6_000;
export const STALLED_MODEL_COOLDOWN_MS = 3 * 60_000;

const NANO_AVAILABILITY_OPTIONS = {
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

/**
 * Checks Chrome Built-in Gemini Nano availability directly via the browser Prompt API
 * without loading Firebase SDKs (0 network requests, safe in strict On-Device mode).
 */
export async function checkChromeNanoAvailability(): Promise<NanoAvailability> {
  try {
    const g = globalThis as unknown as {
      LanguageModel?: { availability?: (opts?: unknown) => Promise<string> };
      ai?: { languageModel?: { capabilities?: () => Promise<{ available: string }> } };
    };
    if (g.LanguageModel?.availability) {
      let rawStatus: string;
      try {
        rawStatus = await g.LanguageModel.availability(NANO_AVAILABILITY_OPTIONS);
      } catch {
        rawStatus = await g.LanguageModel.availability();
      }
      const status = rawStatus.toLowerCase();
      if (status === 'available' || status === 'readily') return 'available';
      if (status === 'downloading') return 'downloading';
      if (status === 'downloadable' || status === 'after-download') return 'downloadable';
    }
    if (g.ai?.languageModel?.capabilities) {
      const caps = await g.ai.languageModel.capabilities();
      if (caps.available === 'readily') return 'available';
      if (caps.available === 'after-download') return 'downloadable';
    }
  } catch {
    // Ignore unsupported browser errors
  }
  return 'unavailable';
}

export function markCloudModelStalled(
  stalledModels: Map<string, number>,
  model: string,
  now = Date.now()
): void {
  stalledModels.set(model, now);
}

export function buildResponseCacheKey(
  prompt: string,
  modeKey: string,
  effectiveCloudModel: string,
  style: string,
  useStructured: boolean,
  imgSig: string
): string {
  return `${modeKey}|${effectiveCloudModel}|${style}|${useStructured ? 'json' : 'md'}|${imgSig}|${prompt}`;
}

export function shouldCacheHybridResponse(entry: {
  wasMockEcho?: boolean;
  nanoUnavailable?: boolean;
  fallbackUsed?: boolean;
}): boolean {
  return !entry.wasMockEcho && !entry.nanoUnavailable && !entry.fallbackUsed;
}

export function isCloudModelCoolingDown(
  stalledModels: Map<string, number>,
  model: string,
  ttlMs = STALLED_MODEL_COOLDOWN_MS,
  now = Date.now()
): boolean {
  const stalledAt = stalledModels.get(model);
  if (stalledAt === undefined) return false;
  if (now - stalledAt < ttlMs) return true;
  stalledModels.delete(model);
  return false;
}

export function shouldApplyCloudTtftTimeout(
  modeKey: string,
  cloudModel: string,
  fallbackModel: string,
  nanoAvailable: boolean
): boolean {
  if (cloudModel === fallbackModel || modeKey === 'ONLY_ON_DEVICE') {
    return false;
  }
  return (
    modeKey === 'PREFER_IN_CLOUD' ||
    modeKey === 'ONLY_IN_CLOUD' ||
    (modeKey === 'PREFER_ON_DEVICE' && !nanoAvailable)
  );
}

const MOCK_NANO_ECHO_REGEX = /on-device model is not available in chromium|this api is just echoing back|not available in chromium.*echoing back/i;
const MOCK_NANO_ECHO_PREFIX = 'on-device model is not available in chromium';

export function isMockNanoEcho(text: string): boolean {
  if (!text) return false;
  return MOCK_NANO_ECHO_REGEX.test(text);
}

export function isPossibleMockNanoEchoPrefix(text: string): boolean {
  const trimmed = text.trimStart().toLowerCase();
  if (!trimmed) return false;
  if (MOCK_NANO_ECHO_REGEX.test(trimmed)) return true;
  return trimmed.length < MOCK_NANO_ECHO_PREFIX.length && MOCK_NANO_ECHO_PREFIX.startsWith(trimmed);
}

export function sanitizeNanoResult<
  T extends {
    text: string;
    inferenceSource: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
    latencyMs: number;
    ttftMs: number;
    modelUsed: string;
    wasMockEcho?: boolean;
    nanoUnavailable?: boolean;
    structuredAudit?: StructuredAuditReport | null;
  },
>(res: T): T {
  const unavailable = Boolean(res.nanoUnavailable || res.wasMockEcho || isMockNanoEcho(res.text));
  if (!unavailable) {
    return {
      ...res,
      wasMockEcho: false,
      nanoUnavailable: false,
    };
  }
  return {
    ...res,
    text: '',
    inferenceSource: 'UNKNOWN',
    latencyMs: 0,
    ttftMs: 0,
    modelUsed: 'Gemini Nano (Unavailable)',
    wasMockEcho: true,
    nanoUnavailable: true,
    structuredAudit: null,
  };
}

export function shouldEmitStreamChunk(accumulated: string, useStructuredAudit: boolean): boolean {
  if (isPossibleMockNanoEchoPrefix(accumulated)) return false;
  if (!useStructuredAudit) return true;
  const trimmed = accumulated.trimStart();
  if (!trimmed) return false;
  return !trimmed.startsWith('{') && !trimmed.startsWith('```');
}

export function resolveEffectiveCloudModel(
  requestedModel: string,
  fallbackModel: string,
  modeKey: string,
  stalledModels: Map<string, number>,
  now = Date.now(),
  ttlMs = STALLED_MODEL_COOLDOWN_MS
): { model: string; bypassedToFallback: boolean } {
  if (
    modeKey !== 'ONLY_ON_DEVICE' &&
    requestedModel !== fallbackModel &&
    isCloudModelCoolingDown(stalledModels, requestedModel, ttlMs, now)
  ) {
    return { model: fallbackModel, bypassedToFallback: true };
  }
  return { model: requestedModel, bypassedToFallback: false };
}

export interface StructuredFinding {
  title: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  detail: string;
}

export interface StructuredRemediation {
  step: string;
  priority: 'IMMEDIATE' | 'SHORT_TERM' | 'LONG_TERM';
}

export interface StructuredAuditReport {
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskScore: number;
  summary: string;
  complianceFrameworks: string[];
  findings: StructuredFinding[];
  remediations: StructuredRemediation[];
}

export interface PartialStructuredAudit {
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskScore?: number;
  summary?: string;
  complianceFrameworks: string[];
  findings: StructuredFinding[];
  remediations: StructuredRemediation[];
  isPartial: true;
}

function decodePartialJsonString(
  src: string,
  openQuoteIdx: number
): { value: string; endIndex: number; closed: boolean } {
  let out = '';
  let i = openQuoteIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      return { value: out, endIndex: i + 1, closed: true };
    }
    if (ch === '\\') {
      if (i + 1 >= src.length) break;
      const next = src[i + 1];
      if (next === '"' || next === '\\' || next === '/') {
        out += next;
        i += 2;
      } else if (next === 'n') {
        out += '\n';
        i += 2;
      } else if (next === 'r') {
        out += '\r';
        i += 2;
      } else if (next === 't') {
        out += '\t';
        i += 2;
      } else if (next === 'u') {
        if (i + 6 > src.length) break;
        const hex = src.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          break;
        }
      } else {
        out += next;
        i += 2;
      }
    } else {
      out += ch;
      i += 1;
    }
  }
  return { value: out, endIndex: i, closed: false };
}

function extractPartialJsonStringField(src: string, key: string): { value: string; closed: boolean } | null {
  const re = new RegExp(`"${key}"\\s*:\\s*"`);
  const m = re.exec(src);
  if (!m) return null;
  const openQuoteIdx = m.index + m[0].length - 1;
  const decoded = decodePartialJsonString(src, openQuoteIdx);
  return { value: decoded.value, closed: decoded.closed };
}

function extractPartialStringArray(src: string, key: string): string[] {
  const re = new RegExp(`"${key}"\\s*:\\s*\\[`);
  const m = re.exec(src);
  if (!m) return [];
  const items: string[] = [];
  let i = m.index + m[0].length;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ']') break;
    if (ch === '"') {
      const dec = decodePartialJsonString(src, i);
      if (dec.closed && dec.value.trim()) {
        items.push(dec.value.trim());
      }
      i = dec.endIndex;
      if (!dec.closed) break;
    } else {
      i += 1;
    }
  }
  return items;
}

function extractPartialObjectSlices(src: string, key: string): string[] {
  const re = new RegExp(`"${key}"\\s*:\\s*\\[`);
  const m = re.exec(src);
  if (!m) return [];
  const slices: string[] = [];
  let i = m.index + m[0].length;
  let inStr = false;
  let escape = false;
  let depth = 0;
  let objStart = -1;

  while (i < src.length) {
    const ch = src[i];
    if (inStr) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inStr = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      i += 1;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) depth -= 1;
      if (depth === 0 && objStart !== -1) {
        slices.push(src.slice(objStart, i + 1));
        objStart = -1;
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
    i += 1;
  }

  // Include the currently streaming object slice if still open
  if (depth > 0 && objStart !== -1) {
    slices.push(src.slice(objStart));
  }
  return slices;
}

/**
 * Incrementally extracts structured audit fields from an incomplete streaming JSON response
 * so the UI paints Risk Level, Score, Summary, Findings, and Remediations live as tokens arrive.
 */
export function parsePartialStructuredAudit(rawPartial: string): PartialStructuredAudit | null {
  if (!rawPartial) return null;
  const cleaned = rawPartial.trimStart().replace(/^```(?:json)?\s*/i, '');
  if (!cleaned.startsWith('{')) return null;

  const full = parseStructuredAudit(cleaned);
  if (full) {
    return {
      ...full,
      isPartial: true,
    };
  }

  const levelField = extractPartialJsonStringField(cleaned, 'riskLevel');
  const levelCandidate = levelField?.closed ? levelField.value.toUpperCase() : '';
  const riskLevel = (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(levelCandidate)
    ? levelCandidate
    : undefined) as PartialStructuredAudit['riskLevel'];

  const scoreMatch = /"riskScore"\s*:\s*(\d{1,3})(?=[\s,}\]])/.exec(cleaned);
  const riskScore = scoreMatch
    ? Math.max(0, Math.min(100, Number(scoreMatch[1])))
    : undefined;

  const summaryField = extractPartialJsonStringField(cleaned, 'summary');
  const summary = summaryField && summaryField.value.length > 0 ? summaryField.value : undefined;

  const complianceFrameworks = extractPartialStringArray(cleaned, 'complianceFrameworks').slice(0, 6);

  const findings: StructuredFinding[] = [];
  for (const slice of extractPartialObjectSlices(cleaned, 'findings').slice(0, 8)) {
    const titleF = extractPartialJsonStringField(slice, 'title');
    const detailF = extractPartialJsonStringField(slice, 'detail');
    const sevF = extractPartialJsonStringField(slice, 'severity');
    const title = titleF?.value.trim() || '';
    const detail = detailF?.value || '';
    if (!title && !detail) continue;
    const sevUp = sevF?.closed ? sevF.value.toUpperCase() : 'MEDIUM';
    const severity = (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(sevUp)
      ? sevUp
      : 'MEDIUM') as StructuredFinding['severity'];
    findings.push({ title: title || 'Analyzing finding…', severity, detail });
  }

  const remediations: StructuredRemediation[] = [];
  for (const slice of extractPartialObjectSlices(cleaned, 'remediations').slice(0, 8)) {
    const stepF = extractPartialJsonStringField(slice, 'step');
    const prioF = extractPartialJsonStringField(slice, 'priority');
    const step = stepF?.value || '';
    if (!step.trim()) continue;
    const prioUp = prioF?.closed ? prioF.value.toUpperCase() : 'IMMEDIATE';
    const priority = (['IMMEDIATE', 'SHORT_TERM', 'LONG_TERM'].includes(prioUp)
      ? prioUp
      : 'IMMEDIATE') as StructuredRemediation['priority'];
    remediations.push({ step, priority });
  }

  if (
    !riskLevel &&
    riskScore === undefined &&
    !summary &&
    complianceFrameworks.length === 0 &&
    findings.length === 0 &&
    remediations.length === 0
  ) {
    return null;
  }

  return {
    riskLevel,
    riskScore,
    summary,
    complianceFrameworks,
    findings,
    remediations,
    isPartial: true,
  };
}

export interface ParsedRiskBanner {
  level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  summary: string;
}

export function parseStructuredAudit(rawJson: string): StructuredAuditReport | null {
  try {
    const cleaned = rawJson
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    const parsed = JSON.parse(cleaned) as Partial<StructuredAuditReport>;
    if (
      !parsed ||
      typeof parsed.summary !== 'string' ||
      !Array.isArray(parsed.findings) ||
      !Array.isArray(parsed.remediations)
    ) {
      return null;
    }
    const level = String(parsed.riskLevel || 'MEDIUM').toUpperCase();
    const riskLevel = (
      ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(level) ? level : 'MEDIUM'
    ) as StructuredAuditReport['riskLevel'];
    const score = Math.max(0, Math.min(100, Math.round(Number(parsed.riskScore ?? 50))));
    return {
      riskLevel,
      riskScore: score,
      summary: parsed.summary,
      complianceFrameworks: Array.isArray(parsed.complianceFrameworks)
        ? parsed.complianceFrameworks.map(String).slice(0, 6)
        : [],
      findings: parsed.findings.slice(0, 8).map((f) => ({
        title: String(f.title || 'Finding'),
        severity: (['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(String(f.severity).toUpperCase())
          ? String(f.severity).toUpperCase()
          : 'MEDIUM') as StructuredFinding['severity'],
        detail: String(f.detail || ''),
      })),
      remediations: parsed.remediations.slice(0, 8).map((r) => ({
        step: String(r.step || ''),
        priority: (['IMMEDIATE', 'SHORT_TERM', 'LONG_TERM'].includes(
          String(r.priority).toUpperCase()
        )
          ? String(r.priority).toUpperCase()
          : 'IMMEDIATE') as StructuredRemediation['priority'],
      })),
    };
  } catch {
    return null;
  }
}

export function structuredAuditToMarkdown(report: StructuredAuditReport): string {
  const frameworks =
    report.complianceFrameworks.length > 0
      ? `\n**Compliance Frameworks:** ${report.complianceFrameworks.join(', ')}\n`
      : '';
  const findingsMd = report.findings
    .map((f) => `- **[${f.severity}] ${f.title}:** ${f.detail}`)
    .join('\n');
  const remMd = report.remediations
    .map((r, i) => `${i + 1}. **[${r.priority}]** ${r.step}`)
    .join('\n');

  return [
    `### Risk Level`,
    `**${report.riskLevel}** (Score: ${report.riskScore}/100) — ${report.summary}`,
    frameworks,
    `### Top Security & Compliance Findings`,
    findingsMd,
    `\n### Immediate Remediation Checklist`,
    remMd,
  ]
    .filter(Boolean)
    .join('\n');
}

export function extractRiskBanner(markdown: string): ParsedRiskBanner | null {
  const match = markdown.match(
    /(?:###\s*Risk Level[\s\S]{0,40}?|\*\*Risk Level\*\*[:\s]*)\b(Critical|High|Medium|Low)\b([^\n]*)/i
  );
  if (!match) return null;
  const level = match[1].toUpperCase() as ParsedRiskBanner['level'];
  const summary = match[2].replace(/^[\s:—–-]+/, '').trim();
  return { level, summary };
}

export function buildTaskPrompt(redactedText: string, task: AnalysisTask, hasImage = false): string {
  const keepTokensRule =
    'IMPORTANT: Preserve all bracketed placeholders exactly as written (e.g., [EMAIL_1], [PERSON_1], [SECRET_1], [CARD_1], [PHONE_1], [IP_1]) without modifying or guessing their values.';
  const imageHint = hasImage
    ? '\nAlso analyze the attached image and incorporate key findings (do not repeat any raw PII).'
    : '';

  switch (task) {
    case 'quick_offline':
      return `${keepTokensRule}${imageHint}\nGive a crisp 3-bullet summary and 1-sentence tone assessment of the following anonymized note:\n\n${redactedText}`;
    case 'risk_audit':
      return `${keepTokensRule}${imageHint}\nYou are a Senior Security & Legal Auditor. Analyze this anonymized document for security & compliance risks (SOC2, GDPR, HIPAA, PCI-DSS, OWASP). Be concise and high-signal: return at most 3 top findings (1-2 sentences each) and 3 concrete remediation steps, referencing exact placeholders.\n\nDocument:\n${redactedText}`;
    case 'action_plan':
      return `${keepTokensRule}${imageHint}\nExtract a prioritized Action Plan in Markdown from this anonymized document:\n### Urgent Next Steps (24h)\n### Owners & Deliverables\n### Follow-up Checklist\n\nDocument:\n${redactedText}`;
    case 'executive':
    default:
      return `${keepTokensRule}${imageHint}\nProvide a concise Executive Brief in Markdown of this anonymized document:\n### TL;DR\n### Key Facts & Decisions\n### Recommended Next Action\n\nDocument:\n${redactedText}`;
  }
}
