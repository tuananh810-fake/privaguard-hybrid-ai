// ---------------------------------------------------------------------------
// Tier 0: Deterministic Structural, Cryptographic & Standard Benign Validators
// ---------------------------------------------------------------------------

const KNOWN_TEST_CARDS = new Set([
  '4242424242424242',
  '4000000000000002',
  '4000056655665556',
  '4012888888881881',
  '4111111111111111',
  '5555555555554444',
  '5105105105105100',
  '5200828282828210',
  '378282246310005',
  '371449635398431',
  '6011111111111117',
  '6011000990139424',
  '3530111333300000',
  '1234567812345678',
  '0000000000000000',
]);

const BENIGN_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'example.vn',
  'localhost',
  'test.local',
  'invalid',
  'domain.com',
  'yourdomain.com',
  'sample.com',
  'dummy.com',
  'test.com',
]);

const BENIGN_EMAIL_LOCALS = new Set([
  'user',
  'test',
  'demo',
  'foo',
  'bar',
  'john.doe',
  'jane.doe',
  'name',
  'your.email',
  'email',
  'sample',
  'placeholder',
  'student',
  'alice',
  'bob',
]);

const BENIGN_PLACEHOLDER_NAMES = new Set([
  'john doe',
  'jane doe',
  'john smith',
  'jane smith',
  'alice',
  'bob',
  'charlie',
  'nguyen van a',
  'nguyễn văn a',
  'tran thi b',
  'trần thị b',
  'le van c',
  'lê văn c',
  'abc corp',
  'xyz corp',
  'example inc',
  'example corp',
  'acme example',
]);

const PLACEHOLDER_SECRET_STEM =
  /(?:example|sample|dummy|mock|fake|placeholder|your[_-]|replace[_-]?me|changeme|password123|secret123|testpass|mysecret|test[_-]?key|demo[_-]?key|12345678|abcdef12|00000000|xxxxxxxx)/i;

const EXPLICIT_TEST_SECRET_PREFIX = /^(?:sk_test_|pk_test_|sk-test-)/i;

const DUMMY_DB_URI_PATTERN =
  /^(?:postgres|postgresql|mongodb(?:\+srv)?|mysql|redis):\/\/(?:(?:user|root|admin|postgres|mysql|mongo|demo|test|guest):(?:pass|password|secret|root|admin|postgres|demo|test|1234|123456)@)?(?:localhost|127\.0\.0\.1|example\.com|db\.example\.org|host|myhost)(?::\d+)?/i;

/**
 * Standard Luhn mod-10 checksum validation for payment cards (13-19 digits).
 */
export function isValidLuhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function isKnownTestCard(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (KNOWN_TEST_CARDS.has(digits)) return true;
  if (digits.length >= 13 && /^(\d)\1+$/.test(digits)) return true;
  return false;
}

/**
 * Computes Shannon entropy (bits per character) to distinguish high-entropy live secrets
 * from low-entropy placeholders or repeated dummy strings.
 */
export function computeShannonEntropy(value: string): number {
  if (!value) return 0;
  const freq = new Map<string, number>();
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  const len = value.length;
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(3));
}

function extractSecretPayload(raw: string): string {
  return raw
    .replace(/^Bearer\s+/i, '')
    .replace(/^(?:AIza|sk-proj-|sk-live-|sk-test-|sk_|pk_|ghp_|gho_|ghu_|xox[baprs]-|AKIA)/i, '');
}

export function isPlaceholderSecret(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(trimmed)) {
    return /(?:EXAMPLE|DUMMY|FAKE|PLACEHOLDER|SAMPLE)/i.test(trimmed);
  }
  if (EXPLICIT_TEST_SECRET_PREFIX.test(trimmed)) return true;
  if (DUMMY_DB_URI_PATTERN.test(trimmed)) return true;
  if (PLACEHOLDER_SECRET_STEM.test(trimmed)) return true;

  // Check payload entropy for token/key secrets (skip DB URIs & JWTs which have structured delimiters)
  if (!trimmed.includes('://') && !trimmed.startsWith('eyJ')) {
    const payload = extractSecretPayload(trimmed);
    if (payload.length >= 12 && computeShannonEntropy(payload) < 2.95) {
      return true;
    }
  }
  return false;
}

export type IpClassification =
  | 'LOOPBACK_MASK_DNS'
  | 'BENCHMARK_DOC'
  | 'RFC1918_PRIVATE'
  | 'PUBLIC_IP';

export function classifyIpAddress(raw: string): IpClassification {
  const host = raw.split(':')[0].trim();
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return 'PUBLIC_IP';
  }
  const [a, b, c] = parts;

  // Loopback, unspecified, subnet/wildcard masks, well-known public DNS
  if (
    a === 127 ||
    host === '0.0.0.0' ||
    a === 255 ||
    host === '8.8.8.8' ||
    host === '8.8.4.4' ||
    host === '1.1.1.1' ||
    host === '1.0.0.1' ||
    host === '9.9.9.9'
  ) {
    return 'LOOPBACK_MASK_DNS';
  }

  // IETF RFC 5737 documentation ranges & RFC 2544 benchmark range
  if (
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 198 && (b === 18 || b === 19))
  ) {
    return 'BENCHMARK_DOC';
  }

  // RFC 1918 private & link-local ranges
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  ) {
    return 'RFC1918_PRIVATE';
  }

  return 'PUBLIC_IP';
}

export function isBenignEmail(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0) return false;
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  if (BENIGN_EMAIL_DOMAINS.has(domain)) return true;
  if (domain.endsWith('.example') || domain.endsWith('.invalid') || domain.endsWith('.test')) {
    return true;
  }
  if (BENIGN_EMAIL_LOCALS.has(local) && /(?:example|test|sample|demo|company|domain)\./i.test(domain)) {
    return true;
  }
  return false;
}

export function isBenignPhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (/^(\d)\1{6,}$/.test(digits)) return true;
  if (digits === '0123456789' || digits === '1234567890' || digits === '0000000000') return true;
  // NANP fictional 555-0100 through 555-0199
  if (/^1?\d{3}55501\d{2}$/.test(digits) || /^55501\d{2}$/.test(digits)) return true;
  return false;
}

export function isBenignId(raw: string): boolean {
  const upper = raw.trim().toUpperCase();
  if (
    upper === '123-45-6789' ||
    upper === '000-00-0000' ||
    upper === '111-11-1111' ||
    upper === '999-99-9999' ||
    /^000-\d{2}-\d{4}$/.test(upper)
  ) {
    return true;
  }
  const digits = upper.replace(/\D/g, '');
  if (digits === '000000000000' || digits === '012345678901') return true;
  return false;
}

export function isBenignPlaceholderName(raw: string): boolean {
  return BENIGN_PLACEHOLDER_NAMES.has(raw.trim().toLowerCase());
}
