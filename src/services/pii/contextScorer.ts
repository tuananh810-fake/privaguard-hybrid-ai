import type { CategoryFilter, SensitiveTermInput, SourceCounts, VaultEntry } from '../piiVault.ts';
import {
  classifyIpAddress,
  isBenignEmail,
  isBenignId,
  isBenignPhone,
  isBenignPlaceholderName,
  isKnownTestCard,
  isPlaceholderSecret,
  isValidLuhn,
} from './heuristics.ts';

// ---------------------------------------------------------------------------
// Tier 1: Multi-Domain Windowed Contextual Risk Scorer (< 1 ms, EN + VI)
// ---------------------------------------------------------------------------

export type SensitivityDecision = 'MASK_REQUIRED' | 'MASK_SUGGESTED' | 'KEEP_SAFE_CONTEXT';

export type DocumentContextKind =
  | 'SENSITIVE_REAL'
  | 'EDUCATIONAL_SYNTHETIC'
  | 'MIXED_HYBRID'
  | 'CLEAN';

export interface ClassifiedEntity extends VaultEntry {
  decision: SensitivityDecision;
  confidence: number; // 0.0 (definitely benign) -> 1.0 (definitely sensitive)
  reason: string;
  isHardSecret: boolean;
}

export interface ContextGuardOptions {
  extraSensitiveTerms?: SensitiveTermInput[];
  enabledCategories?: CategoryFilter;
  smartContextGuard?: boolean;
  existingVault?: VaultEntry[];
  /** Explicit originals forced to mask or keep safe by user override */
  forceMaskOriginals?: string[];
  forceKeepOriginals?: string[];
  /** Session-scoped user-whitelisted exact values (case-insensitive) */
  ignoredValues?: string[];
}

export interface ContextGuardAnalysis {
  contextKind: DocumentContextKind;
  entities: ClassifiedEntity[];
  maskedByDefault: ClassifiedEntity[];
  keptSafeByContext: ClassifiedEntity[];
  ambiguousEntities: ClassifiedEntity[];
  redactedText: string;
  activeVault: VaultEntry[];
  bytesShielded: number;
  leaksFound: number;
  sourceCounts: SourceCounts;
  summaryLabel: string;
  analysisTimeMs: number;
}

export interface NanoAdjudicationResult {
  entities: ClassifiedEntity[];
  usedNano: boolean;
  cached: boolean;
  timedOut: boolean;
  latencyMs: number;
}

interface ContextSignalRule {
  pattern: RegExp;
  weight: number;
  label: string;
}

const BENIGN_CONTEXT_RULES: ContextSignalRule[] = [
  {
    pattern:
      /\b(?:homework|assignment|exercise|problem\s+\d+|question\s+\d+|quiz|exam|textbook|syllabus|worksheet|classwork|lab\s*\d*|solve\s+for|calculate\s+the)\b/gi,
    weight: 2.0,
    label: 'academic exercise',
  },
  {
    pattern:
      /(?:bài\s*tập|bài\s*lab|đề\s*bài|giả\s*sử|cho\s*biết|hãy\s*tính|hướng\s*dẫn\s*giải|ôn\s*tập|giáo\s*trình|thực\s*hành)/gi,
    weight: 2.0,
    label: 'bài tập / thực hành',
  },
  {
    pattern:
      /\b(?:cisco|packet\s*tracer|gns3|ccna|ccnp|ospf|eigrp|bgp|vlan|subnet(?:ting|mask)?|cidr|router\s+r\d+|switch\s+s\d+|interface\s+(?:g|gi|fa|eth)\d|routing\s+table|dhcp\s+pool|nat\s+config|wireshark\s+lab|ip\s+route)\b/gi,
    weight: 2.4,
    label: 'networking lab',
  },
  {
    pattern:
      /\b(?:tutorial|documentation|readme|for\s+example|e\.g\.|mock(?:ed|ing)?|dummy|fixture|unit\s+test|test\s+case|placeholder|sample\s+(?:data|input|output|payload|config|json)|fictional|hypothetical|sandbox|demo\s+only)\b/gi,
    weight: 1.8,
    label: 'tutorial / synthetic sample',
  },
  {
    pattern: /(?:ví\s*dụ|dữ\s*liệu\s*mẫu|mẫu\s*thử|giả\s*lập|mô\s*phỏng|kiểm\s*thử|thử\s*nghiệm)/gi,
    weight: 1.8,
    label: 'dữ liệu mẫu / mô phỏng',
  },
  {
    pattern:
      /\b(?:wikipedia|biography|historical|public\s+figure|textbook\s+case|case\s+study\s+example)\b/gi,
    weight: 1.5,
    label: 'public / reference context',
  },
];

const SENSITIVE_CONTEXT_RULES: ContextSignalRule[] = [
  {
    pattern:
      /\b(?:production|prod\b|incident|outage|post-?mortem|breach|leaked|compromised|key\s+rotation|firewall\s+lock|staging\s+config|live\s+server|upstream)\b/gi,
    weight: 2.2,
    label: 'production / incident',
  },
  {
    pattern:
      /\b(?:confidential|nda|non-?disclosure|addendum|contractor|payout|invoice|payroll|salary|bank\s+account|wire\s+transfer|patient|mrn|diagnosis|prescription|hipaa|gdpr|soc2|pci-?dss|internal\s+only|do\s+not\s+share)\b/gi,
    weight: 2.2,
    label: 'confidential / regulated doc',
  },
  {
    pattern:
      /(?:sự\s*cố|rò\s*rỉ|bảo\s*mật|tối\s*mật|nội\s*bộ|hợp\s*đồng|khách\s*hàng|nhân\s*viên|bảng\s*lương|thanh\s*toán|chuyển\s*khoản|bệnh\s*nhân|hồ\s*sơ\s*y\s*tế|bệnh\s*án|căn\s*cước|không\s*được\s*chia\s*sẻ)/gi,
    weight: 2.2,
    label: 'tài liệu nội bộ / nhạy cảm',
  },
];

export interface ContextScores {
  benignScore: number;
  sensitiveScore: number;
  topBenignLabel: string | null;
  topSensitiveLabel: string | null;
}

export function scoreContextText(text: string): ContextScores {
  let benignScore = 0;
  let sensitiveScore = 0;
  let topBenignWeight = 0;
  let topBenignLabel: string | null = null;
  let topSensitiveWeight = 0;
  let topSensitiveLabel: string | null = null;

  for (const rule of BENIGN_CONTEXT_RULES) {
    rule.pattern.lastIndex = 0;
    const matches = text.match(rule.pattern);
    if (matches && matches.length > 0) {
      const contribution = rule.weight * Math.min(3, matches.length);
      benignScore += contribution;
      if (contribution > topBenignWeight) {
        topBenignWeight = contribution;
        topBenignLabel = rule.label;
      }
    }
  }

  for (const rule of SENSITIVE_CONTEXT_RULES) {
    rule.pattern.lastIndex = 0;
    const matches = text.match(rule.pattern);
    if (matches && matches.length > 0) {
      const contribution = rule.weight * Math.min(3, matches.length);
      sensitiveScore += contribution;
      if (contribution > topSensitiveWeight) {
        topSensitiveWeight = contribution;
        topSensitiveLabel = rule.label;
      }
    }
  }

  return { benignScore, sensitiveScore, topBenignLabel, topSensitiveLabel };
}

function getSurroundingWindow(rawText: string, needle: string, radius = 95): string {
  const idx = rawText.indexOf(needle);
  if (idx === -1) return rawText.slice(0, Math.min(rawText.length, radius * 2));
  const start = Math.max(0, idx - radius);
  const end = Math.min(rawText.length, idx + needle.length + radius);
  return rawText.slice(start, end);
}

function clamp01(n: number): number {
  return Number(Math.max(0, Math.min(1, n)).toFixed(2));
}

export function classifySingleEntity(
  entry: VaultEntry,
  rawText: string,
  docScores: ContextScores,
  forceMaskSet: Set<string>,
  forceKeepSet: Set<string>
): ClassifiedEntity {
  const norm = entry.original.trim().toLowerCase();

  if (forceMaskSet.has(norm)) {
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 1.0,
      reason: 'Forced masked by user',
      isHardSecret: false,
    };
  }
  if (forceKeepSet.has(norm)) {
    return {
      ...entry,
      decision: 'KEEP_SAFE_CONTEXT',
      confidence: 0.0,
      reason: 'Marked safe by user',
      isHardSecret: false,
    };
  }

  // User manual mark always respected
  if (entry.source === 'manual') {
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 1.0,
      reason: 'Manually marked sensitive',
      isHardSecret: true,
    };
  }

  const windowText = getSurroundingWindow(rawText, entry.original, 95);
  const winScores = scoreContextText(windowText);
  const totalBenign = docScores.benignScore + winScores.benignScore * 1.3;
  const totalSensitive = docScores.sensitiveScore + winScores.sensitiveScore * 1.3;
  const isEducationalContext = totalBenign >= 2.0 && totalBenign > totalSensitive * 1.25;
  const benignLabel = winScores.topBenignLabel ?? docScores.topBenignLabel ?? 'educational/sample context';

  // --- SECRET ---
  if (entry.category === 'SECRET') {
    if (isPlaceholderSecret(entry.original)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.12,
        reason: 'Placeholder or test-mode secret',
        isHardSecret: false,
      };
    }
    // Hard-override invariant: real high-entropy secrets ALWAYS stay masked even in homework/tutorials
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 0.98,
      reason: 'Live high-entropy secret / credential',
      isHardSecret: true,
    };
  }

  // --- CARD / IBAN ---
  if (entry.category === 'CARD') {
    const isIban = /^[A-Z]{2}\d{2}[A-Z0-9]{11,26}$/.test(entry.original.trim());
    if (isIban) {
      if (/0000000000/.test(entry.original)) {
        return {
          ...entry,
          decision: 'KEEP_SAFE_CONTEXT',
          confidence: 0.12,
          reason: 'Placeholder IBAN',
          isHardSecret: false,
        };
      }
      return {
        ...entry,
        decision: 'MASK_REQUIRED',
        confidence: 0.95,
        reason: 'Valid IBAN bank identifier',
        isHardSecret: true,
      };
    }
    if (isKnownTestCard(entry.original)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.08,
        reason: 'Standard payment sandbox test card',
        isHardSecret: false,
      };
    }
    if (!isValidLuhn(entry.original)) {
      const hasCardCue = /\b(?:card|visa|mastercard|credit|debit|payment|billing|payout)\b|(?:số\s*thẻ|thẻ\s*tín\s*dụng|thanh\s*toán)/i.test(
        windowText
      );
      if (hasCardCue && totalSensitive > 0 && !isEducationalContext) {
        return {
          ...entry,
          decision: 'MASK_SUGGESTED',
          confidence: 0.68,
          reason: 'Labeled payment card in confidential doc (Luhn unverified)',
          isHardSecret: false,
        };
      }
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.14,
        reason: 'Failed Luhn checksum — likely non-card ID/SKU',
        isHardSecret: false,
      };
    }
    // Valid non-test Luhn card: hard-override invariant
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 0.96,
      reason: 'Luhn-valid payment card number',
      isHardSecret: true,
    };
  }

  // --- NATIONAL ID / SSN / CCCD / MRN ---
  if (entry.category === 'ID') {
    if (isBenignId(entry.original)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.1,
        reason: 'Placeholder national ID / SSN',
        isHardSecret: false,
      };
    }
    const isBare12Digits = /^0\d{11}$/.test(entry.original.trim());
    if (
      isBare12Digits &&
      /\b(?:sku|order|tracking|barcode|serial|mã\s*đơn|vận\s*đơn)\b/i.test(windowText) &&
      !/(?:cccd|cmnd|căn\s*cước|citizen|national\s*id)/i.test(windowText)
    ) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.18,
        reason: 'Order/SKU number rather than national ID',
        isHardSecret: false,
      };
    }
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 0.93,
      reason: 'Personal government / medical identifier',
      isHardSecret: true,
    };
  }

  // --- DATE OF BIRTH ---
  if (entry.category === 'DOB') {
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 0.92,
      reason: 'Personal date of birth',
      isHardSecret: false,
    };
  }

  // --- IP ADDRESS ---
  if (entry.category === 'IP') {
    const ipKind = classifyIpAddress(entry.original);
    if (ipKind === 'LOOPBACK_MASK_DNS' || ipKind === 'BENCHMARK_DOC') {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.08,
        reason:
          ipKind === 'BENCHMARK_DOC'
            ? 'IETF RFC 5737 documentation IP'
            : 'Loopback / subnet mask / public DNS IP',
        isHardSecret: false,
      };
    }
    if (ipKind === 'RFC1918_PRIVATE') {
      if (isEducationalContext) {
        return {
          ...entry,
          decision: 'KEEP_SAFE_CONTEXT',
          confidence: 0.14,
          reason: `Private IP in ${benignLabel}`,
          isHardSecret: false,
        };
      }
      if (totalSensitive >= 1.5) {
        return {
          ...entry,
          decision: 'MASK_REQUIRED',
          confidence: 0.88,
          reason: 'Internal infrastructure IP in operational context',
          isHardSecret: false,
        };
      }
      return {
        ...entry,
        decision: 'MASK_SUGGESTED',
        confidence: 0.58,
        reason: 'Private IP — ambiguous context',
        isHardSecret: false,
      };
    }
    // PUBLIC_IP
    if (isEducationalContext && totalSensitive === 0) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.22,
        reason: `IP used in ${benignLabel}`,
        isHardSecret: false,
      };
    }
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: 0.86,
      reason: 'Public IP address',
      isHardSecret: false,
    };
  }

  // --- EMAIL ---
  if (entry.category === 'EMAIL') {
    if (isBenignEmail(entry.original)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.09,
        reason: 'RFC 2606 / placeholder example email',
        isHardSecret: false,
      };
    }
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: clamp01(0.84 + (totalSensitive > 0 ? 0.1 : 0)),
      reason: 'Personal or organizational email address',
      isHardSecret: false,
    };
  }

  // --- PHONE ---
  if (entry.category === 'PHONE') {
    if (isBenignPhone(entry.original)) {
      return {
        ...entry,
        decision: 'KEEP_SAFE_CONTEXT',
        confidence: 0.1,
        reason: 'Fictional / placeholder phone number',
        isHardSecret: false,
      };
    }
    return {
      ...entry,
      decision: 'MASK_REQUIRED',
      confidence: clamp01(0.84 + (totalSensitive > 0 ? 0.1 : 0)),
      reason: 'Real phone number',
      isHardSecret: false,
    };
  }

  // --- SEMANTIC ENTITIES (PERSON / ORG / ADDRESS / LOCATION / CUSTOM) ---
  if (isBenignPlaceholderName(entry.original)) {
    return {
      ...entry,
      decision: 'KEEP_SAFE_CONTEXT',
      confidence: 0.1,
      reason: 'Placeholder example name / organization',
      isHardSecret: false,
    };
  }

  if (isEducationalContext && totalSensitive === 0) {
    return {
      ...entry,
      decision: 'MASK_SUGGESTED',
      confidence: 0.55,
      reason: `Entity in ${benignLabel} — verify sensitivity`,
      isHardSecret: false,
    };
  }

  return {
    ...entry,
    decision: 'MASK_REQUIRED',
    confidence: 0.85,
    reason: 'Semantic personal / organizational entity',
    isHardSecret: false,
  };
}

export function buildSummaryLabel(
  contextKind: DocumentContextKind,
  maskedCount: number,
  keptCount: number,
  topBenignLabel: string | null
): string {
  if (contextKind === 'CLEAN') return 'No sensitive data detected';
  if (contextKind === 'EDUCATIONAL_SYNTHETIC') {
    const label = topBenignLabel ? ` (${topBenignLabel})` : '';
    return `${keptCount} non-sensitive item${keptCount === 1 ? '' : 's'} kept intact${label}`;
  }
  if (contextKind === 'MIXED_HYBRID') {
    return `${keptCount} sample/lab item${keptCount === 1 ? '' : 's'} kept · ${maskedCount} real secret${maskedCount === 1 ? '' : 's'} masked`;
  }
  return `${maskedCount} sensitive item${maskedCount === 1 ? '' : 's'} masked locally`;
}
