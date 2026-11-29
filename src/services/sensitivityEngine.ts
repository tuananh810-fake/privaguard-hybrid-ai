import {
  countVaultBySource,
  DEFAULT_CATEGORY_FILTER,
  redactLocally,
  verifyZeroLeak,
  type CategoryBreakdown,
  type PiiCategory,
  type RedactionResult,
  type SensitiveTermInput,
  type VaultEntry,
} from './piiVault.ts';
import {
  assessQuasiIdentifierRisk,
  buildSummaryLabel,
  classifySingleEntity,
  PROFILE_CATEGORY_PRESETS,
  scoreContextText,
  type ClassifiedEntity,
  type ContextGuardAnalysis,
  type ContextGuardOptions,
  type DocumentContextKind,
  type MaskStyle,
  type NanoAdjudicationResult,
  type RedactionProfile,
  type SensitivityDecision,
} from './pii/contextScorer.ts';
import {
  extractConfidentialAmounts,
  extractContextualIds,
  extractDatesOfBirth,
  extractLabeledPersonNames,
  extractPersonAliases,
  extractPrivateOrganizations,
  extractStreetAddresses,
  extractVietnamesePersonNames,
} from './pii/entityExtractors.ts';

export {
  classifyIpAddress,
  computeShannonEntropy,
  isBenignEmail,
  isBenignId,
  isBenignPhone,
  isBenignPlaceholderName,
  isKnownTestCard,
  isPlaceholderSecret,
  isValidLuhn,
  type IpClassification,
} from './pii/heuristics.ts';
export {
  extractConfidentialAmounts,
  extractContextualIds,
  extractDatesOfBirth,
  extractLabeledPersonNames,
  extractPersonAliases,
  extractPrivateOrganizations,
  extractStreetAddresses,
  extractVietnamesePersonNames,
} from './pii/entityExtractors.ts';
export { assessQuasiIdentifierRisk, PROFILE_CATEGORY_PRESETS } from './pii/contextScorer.ts';
export { adjudicateAmbiguousWithNano } from './pii/nanoAdjudicator.ts';
export type {
  ClassifiedEntity,
  ContextGuardAnalysis,
  ContextGuardOptions,
  DocumentContextKind,
  MaskStyle,
  NanoAdjudicationResult,
  RedactionProfile,
  SensitivityDecision,
};

/**
 * Formats tokenized safe text according to the user's preferred MaskStyle:
 * - 'token' (default): preserves semantic tokens like [PERSON_1], [EMAIL_1] for AI continuity & peek
 * - 'blackout': replaces tokens with fixed-width solid blocks ('██████') so even entity type/length stays hidden
 */
export function formatTextWithMaskStyle(redactedText: string, maskStyle: MaskStyle = 'token'): string {
  if (maskStyle !== 'blackout' || !redactedText) return redactedText;
  return redactedText.replace(/\[[A-Z]+_\d+\]/g, '██████');
}

const TEXT_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applySelectiveRedaction(
  rawText: string,
  activeEntities: ClassifiedEntity[],
  existingVault: VaultEntry[] = []
): { redactedText: string; activeVault: VaultEntry[] } {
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

  const register = (entity: ClassifiedEntity): string => {
    const trimmed = entity.original.trim();
    const prev = seen.get(trimmed);
    if (prev) return prev;
    counters[entity.category] = (counters[entity.category] || 0) + 1;
    const token = `[${entity.category}_${counters[entity.category]}]`;
    seen.set(trimmed, token);
    vault.push({
      token,
      category: entity.category,
      original: trimmed,
      source: entity.source,
    });
    return token;
  };

  // Single-pass O(L) combined longest-first alternation RegExp protecting existing [TOKEN_N] spans
  const sorted = [...activeEntities].sort((a, b) => b.original.length - a.original.length);
  if (sorted.length === 0) {
    return { redactedText: rawText, activeVault: vault };
  }

  const exactMap = new Map<string, { token: string; source: VaultEntry['source'] }>();
  const lowerMap = new Map<string, { token: string; source: VaultEntry['source'] }>();
  const branches: string[] = [];

  for (const entity of sorted) {
    const token = register(entity);
    if (!exactMap.has(entity.original)) exactMap.set(entity.original, { token, source: entity.source });
    const lower = entity.original.toLowerCase();
    if (!lowerMap.has(lower)) lowerMap.set(lower, { token, source: entity.source });

    const escaped = escapeRegExp(entity.original);
    const startsWord = /^[A-Za-z0-9_]/.test(entity.original);
    const endsWord = /[A-Za-z0-9_]$/.test(entity.original);
    if (entity.category === 'IP') {
      branches.push(
        `(?<![vV\\d.])${escaped}(?!-(?:rc|alpha|beta|dev|snapshot)[0-9a-zA-Z.-]*\\b)(?!\\.\\d)`
      );
    } else if (entity.category !== 'SECRET') {
      const pre = startsWord ? '(?<![A-Za-z0-9_])' : '';
      const post = endsWord ? '(?![A-Za-z0-9_])' : '';
      branches.push(`${pre}${escaped}${post}`);
    } else {
      branches.push(escaped);
    }
  }

  const combined = new RegExp(`(\\[[A-Z]+_\\d+\\])|(?:${branches.join('|')})`, 'gi');
  const redacted = rawText.replace(combined, (matched, existingToken: string | undefined) => {
    if (existingToken) return existingToken;
    const exact = exactMap.get(matched);
    if (exact) return exact.token;
    const ci = lowerMap.get(matched.toLowerCase());
    if (ci && ci.source !== 'regex') return ci.token;
    return matched;
  });

  return { redactedText: redacted, activeVault: vault };
}

/**
 * Runs the fast Tier 0 + Tier 1 + Tier 1.5 Context-Aware Sensitivity Engine (< 1 ms/doc).
 * Does NOT modify or break `redactLocally()` in piiVault.ts.
 */
export function analyzeWithContextGuard(
  rawText: string,
  options: ContextGuardOptions = {}
): ContextGuardAnalysis {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const {
    extraSensitiveTerms = [],
    enabledCategories = DEFAULT_CATEGORY_FILTER,
    redactionProfile = 'standard',
    smartContextGuard = redactionProfile !== 'strict',
    existingVault = [],
    forceMaskOriginals = [],
    forceKeepOriginals = [],
    ignoredValues = [],
  } = options;
  const effectiveSmartGuard = redactionProfile === 'strict' ? false : smartContextGuard;

  const autoTerms: SensitiveTermInput[] = [];
  const existingLower = new Set(
    extraSensitiveTerms.map((t) => (typeof t === 'string' ? t : t.text).trim().toLowerCase())
  );
  const pushAuto = (text: string, category: PiiCategory) => {
    const key = text.trim().toLowerCase();
    if (!key || existingLower.has(key)) return;
    existingLower.add(key);
    autoTerms.push({ text: text.trim(), source: 'regex', category });
  };

  if (enabledCategories.ADDRESS !== false) {
    for (const addr of extractStreetAddresses(rawText)) pushAuto(addr, 'ADDRESS');
  }
  if (enabledCategories.ORG !== false) {
    for (const org of extractPrivateOrganizations(rawText)) pushAuto(org, 'ORG');
  }
  const detectedPersons: string[] = [];
  if (enabledCategories.PERSON !== false) {
    for (const name of extractLabeledPersonNames(rawText)) {
      pushAuto(name, 'PERSON');
      detectedPersons.push(name);
    }
    for (const vnName of extractVietnamesePersonNames(rawText)) {
      pushAuto(vnName, 'PERSON');
      detectedPersons.push(vnName);
    }
    for (const term of extraSensitiveTerms) {
      if (typeof term !== 'string' && term.category === 'PERSON' && term.text.trim()) {
        detectedPersons.push(term.text.trim());
      }
    }
    // Coreference / alias propagation: catch short names after honorifics ("anh Tuấn Anh") and @handles
    for (const linked of extractPersonAliases(rawText, detectedPersons)) {
      pushAuto(linked.alias, 'PERSON');
    }
  }
  if (enabledCategories.ID !== false) {
    for (const idVal of extractContextualIds(rawText)) pushAuto(idVal, 'ID');
  }
  if (enabledCategories.DOB !== false) {
    for (const dob of extractDatesOfBirth(rawText)) pushAuto(dob, 'DOB');
  }
  if (redactionProfile === 'strict' && enabledCategories.CUSTOM !== false) {
    for (const amt of extractConfidentialAmounts(rawText)) pushAuto(amt, 'CUSTOM');
  }

  const mergedExtraTerms =
    autoTerms.length > 0 ? [...extraSensitiveTerms, ...autoTerms] : extraSensitiveTerms;

  const base = redactLocally(rawText, mergedExtraTerms, enabledCategories, existingVault);
  const existingTokenSet = new Set(existingVault.map((e) => e.token));
  const candidates = base.vault.filter((e) => !existingTokenSet.has(e.token));

  if (candidates.length === 0) {
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
    const quasiRiskWarning = assessQuasiIdentifierRisk(base.redactedText);
    return {
      contextKind: 'CLEAN',
      entities: [],
      maskedByDefault: [],
      keptSafeByContext: [],
      ambiguousEntities: [],
      redactedText: base.redactedText,
      activeVault: base.vault,
      bytesShielded: base.bytesShielded,
      leaksFound: base.leaksFound,
      sourceCounts: base.sourceCounts,
      summaryLabel: 'No sensitive data detected',
      quasiRiskWarning,
      analysisTimeMs: Number(elapsed.toFixed(2)),
    };
  }

  const docScores = scoreContextText(rawText);
  const forceMaskSet = new Set(forceMaskOriginals.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const forceKeepSet = new Set(
    [...forceKeepOriginals, ...ignoredValues].map((s) => s.trim().toLowerCase()).filter(Boolean)
  );

  const entities = candidates.map((entry) => {
    const lowerOriginal = entry.original.trim().toLowerCase();
    if (forceKeepSet.has(lowerOriginal) && !forceMaskSet.has(lowerOriginal)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT' as SensitivityDecision,
        confidence: 0.05,
        reason: 'Whitelisted by user',
        isHardSecret: false,
      };
    }
    return effectiveSmartGuard
      ? classifySingleEntity(entry, rawText, docScores, forceMaskSet, forceKeepSet)
      : {
          ...entry,
          decision: 'MASK_REQUIRED' as SensitivityDecision,
          confidence: 0.95,
          reason: 'Strict mode — all detected PII masked',
          isHardSecret: entry.category === 'SECRET',
        };
  });

  const maskedByDefault = entities.filter((e) => e.decision !== 'KEEP_SAFE_CONTEXT');
  const keptSafeByContext = entities.filter((e) => e.decision === 'KEEP_SAFE_CONTEXT');
  const ambiguousEntities = entities.filter((e) => e.confidence >= 0.35 && e.confidence <= 0.75);

  const contextKind: DocumentContextKind =
    maskedByDefault.length > 0 && keptSafeByContext.length > 0
      ? 'MIXED_HYBRID'
      : keptSafeByContext.length > 0
        ? 'EDUCATIONAL_SYNTHETIC'
        : 'SENSITIVE_REAL';

  // Fast path: if every candidate is masked, reuse base.redactedText directly with zero extra work
  let redactedText = base.redactedText;
  let activeVault = base.vault;
  if (keptSafeByContext.length > 0) {
    const selective = applySelectiveRedaction(rawText, maskedByDefault, existingVault);
    redactedText = selective.redactedText;
    activeVault = selective.activeVault;
  }

  const bytesShielded = activeVault.reduce(
    (acc, item) => acc + (TEXT_ENCODER ? TEXT_ENCODER.encode(item.original).length : item.original.length),
    0
  );
  const leaksFound = verifyZeroLeak(redactedText, activeVault);
  const sourceCounts = countVaultBySource(activeVault);
  const quasiRiskWarning = assessQuasiIdentifierRisk(redactedText);
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;

  return {
    contextKind,
    entities,
    maskedByDefault,
    keptSafeByContext,
    ambiguousEntities,
    redactedText,
    activeVault,
    bytesShielded,
    leaksFound,
    sourceCounts,
    summaryLabel: buildSummaryLabel(
      contextKind,
      maskedByDefault.length,
      keptSafeByContext.length,
      docScores.topBenignLabel
    ),
    quasiRiskWarning,
    analysisTimeMs: Number(elapsed.toFixed(2)),
  };
}

/**
 * Projects a ContextGuardAnalysis into the canonical RedactionResult shape
 * so existing UI panels & metrics consume it seamlessly with zero breaking changes.
 */
export function contextAnalysisToRedaction(analysis: ContextGuardAnalysis): RedactionResult {
  const breakdownMap = new Map<PiiCategory, number>();
  for (const entry of analysis.activeVault) {
    breakdownMap.set(entry.category, (breakdownMap.get(entry.category) || 0) + 1);
  }
  const breakdown: CategoryBreakdown[] = Array.from(breakdownMap.entries()).map(
    ([category, count]) => ({ category, count })
  );
  const rawScore = analysis.activeVault.reduce(
    (sum, e) => sum + (e.category === 'SECRET' ? 35 : e.category === 'CARD' ? 30 : e.category === 'ID' ? 25 : 10),
    0
  );
  return {
    redactedText: analysis.redactedText,
    vault: analysis.activeVault,
    bytesShielded: analysis.bytesShielded,
    leaksFound: analysis.leaksFound,
    breakdown,
    sourceCounts: analysis.sourceCounts,
    privacyScore: Math.min(100, rawScore),
    shieldTimeMs: analysis.analysisTimeMs,
  };
}
