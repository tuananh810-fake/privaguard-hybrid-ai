import type { PiiCategory, SensitiveTermInput, VaultEntry } from './piiVault.ts';
import {
  analyzeWithContextGuard,
  formatTextWithMaskStyle,
  type ContextGuardAnalysis,
  type ContextGuardOptions,
  type MaskStyle,
} from './sensitivityEngine.ts';

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Single-pass O(L) multi-pattern vault replacer:
 * Compiles one longest-first combined RegExp protecting existing [TOKEN_N] spans in the same linear pass,
 * replacing O(N * L) repeated regex scans with a single O(L) pass.
 */
export function replaceWithVault(text: string, vault: VaultEntry[]): string {
  if (!text || vault.length === 0) return text;
  const sorted = [...vault]
    .filter((e) => e.original && e.original.length >= 2)
    .sort((a, b) => b.original.length - a.original.length);
  if (sorted.length === 0) return text;

  const exactMap = new Map<string, VaultEntry>();
  const lowerMap = new Map<string, VaultEntry>();
  const branches: string[] = [];

  for (const entry of sorted) {
    if (!exactMap.has(entry.original)) exactMap.set(entry.original, entry);
    const lower = entry.original.toLowerCase();
    if (!lowerMap.has(lower)) lowerMap.set(lower, entry);

    const escaped = escapeRegExp(entry.original);
    const startsWord = /^[A-Za-z0-9_]/.test(entry.original);
    const endsWord = /[A-Za-z0-9_]$/.test(entry.original);

    if (entry.category === 'IP') {
      branches.push(
        `(?<![vV\\d.])${escaped}(?!-(?:rc|alpha|beta|dev|snapshot)[0-9a-zA-Z.-]*\\b)(?!\\.\\d)`
      );
    } else if (entry.category !== 'SECRET') {
      const pre = startsWord ? '(?<![A-Za-z0-9_])' : '';
      const post = endsWord ? '(?![A-Za-z0-9_])' : '';
      branches.push(`${pre}${escaped}${post}`);
    } else {
      branches.push(escaped);
    }
  }

  const combined = new RegExp(`(\\[[A-Z]+_\\d+\\])|(?:${branches.join('|')})`, 'gi');
  return text.replace(combined, (matched, existingToken: string | undefined) => {
    if (existingToken) return existingToken;
    const exact = exactMap.get(matched);
    if (exact) return exact.token;
    const ci = lowerMap.get(matched.toLowerCase());
    if (ci && ci.source !== 'regex') return ci.token;
    return matched;
  });
}

// ---------------------------------------------------------------------------
// 1. Syntax-Safe JSON Redactor (Keys + String & Numeric PII + Blackout Style)
// ---------------------------------------------------------------------------

const JSON_NUMERIC_PII_KEY_REGEX =
  /^(?:phone|mobile|tel|telephone|sdt|so_dien_thoai|cccd|cmnd|ssn|national_id|citizen_id|student_?id|mssv|msv|employee_?id|mnv|tax_?id|mst|bank_?account|account_?no|account_?number|stk|card_?number|pan|bhyt|passport)$/i;
const JSON_STRICT_AMOUNT_KEY_REGEX =
  /^(?:salary|base_?salary|compensation|luong|muc_?luong|bid_?price|deal_?value|payout|wire_?amount)$/i;

export function redactJsonTextPreservingSyntax(
  rawJson: string,
  options: ContextGuardOptions = {}
): { redactedText: string; analysis: ContextGuardAnalysis; validJson: boolean } {
  const analysis = analyzeWithContextGuard(rawJson, options);
  const maskStyle: MaskStyle = options.maskStyle ?? 'token';
  const isStrict = options.redactionProfile === 'strict';
  const maskStr = (s: string) => formatTextWithMaskStyle(replaceWithVault(s, analysis.activeVault), maskStyle);

  try {
    const parsed: unknown = JSON.parse(rawJson);
    const vault = analysis.activeVault;
    const vaultByOriginal = new Map<string, string>();
    for (const v of vault) {
      vaultByOriginal.set(v.original.trim(), v.token);
    }

    const transform = (node: unknown, parentKey = ''): unknown => {
      if (typeof node === 'string') {
        return maskStr(node);
      }
      if (typeof node === 'number' && Number.isFinite(node)) {
        const asStr = String(node);
        const exactToken = vaultByOriginal.get(asStr);
        if (exactToken) {
          return formatTextWithMaskStyle(exactToken, maskStyle);
        }
        if (
          asStr.length >= 6 &&
          (JSON_NUMERIC_PII_KEY_REGEX.test(parentKey) ||
            (isStrict && JSON_STRICT_AMOUNT_KEY_REGEX.test(parentKey)))
        ) {
          const fallbackToken = /phone|mobile|tel|sdt/i.test(parentKey)
            ? '[PHONE_1]'
            : JSON_STRICT_AMOUNT_KEY_REGEX.test(parentKey)
              ? '[CUSTOM_1]'
              : '[ID_1]';
          return formatTextWithMaskStyle(fallbackToken, maskStyle);
        }
        return node;
      }
      if (Array.isArray(node)) {
        return node.map((item) => transform(item, parentKey));
      }
      if (node && typeof node === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          const safeKey = maskStr(k);
          out[safeKey] = transform(v, k);
        }
        return out;
      }
      return node;
    };

    const indent = rawJson.includes('\n') ? 2 : undefined;
    const redactedText = JSON.stringify(transform(parsed), null, indent);
    return { redactedText, analysis, validJson: true };
  } catch {
    return {
      redactedText: formatTextWithMaskStyle(analysis.redactedText, maskStyle),
      analysis,
      validJson: false,
    };
  }
}

// ---------------------------------------------------------------------------
// 1b. Schema-Aware Column Classifier + RFC-4180 Quote-Safe CSV Redactor
// ---------------------------------------------------------------------------

export type TabularColumnKind =
  | 'PERSON'
  | 'DOB'
  | 'ID'
  | 'ADDRESS'
  | 'FINANCIAL'
  | 'ANALYTICAL_DATE'
  | 'NEUTRAL';

export function classifyTableColumnHeader(header: string): TabularColumnKind {
  const h = header.trim().toLowerCase();
  if (!h) return 'NEUTRAL';
  if (
    /^(?:họ\s*(?:và\s*)?tên|tên\s*(?:sinh\s*viên|nhân\s*viên|khách\s*hàng|bệnh\s*nhân|đầy\s*đủ)|người\s*(?:nhận|đại\s*diện|ký)|full\s*name|person\s*name|student\s*name|employee\s*name|patient\s*name|customer\s*name|client\s*name|beneficiary)$/i.test(
      h
    )
  ) {
    return 'PERSON';
  }
  if (/^(?:ngày\s*sinh|năm\s*sinh|dob|date\s*of\s*birth|birth\s*date|birthday)$/i.test(h)) {
    return 'DOB';
  }
  if (
    /^(?:mã\s*sv|mssv|msv|mã\s*sinh\s*viên|student\s*id|mã\s*nv|mnv|employee\s*id|cccd|cmnd|ssn|mst|mã\s*số\s*thuế|tax\s*id|stk|số\s*tài\s*khoản|account\s*(?:no\.?|number)|bhyt|passport|hộ\s*chiếu|mrn)$/i.test(
      h
    )
  ) {
    return 'ID';
  }
  if (/^(?:địa\s*chỉ|nơi\s*ở|thường\s*trú|quê\s*quán|address|home\s*address|street\s*address)$/i.test(h)) {
    return 'ADDRESS';
  }
  if (
    /(?:lương|học\s*phí|doanh\s*thu|chi\s*phí|tổng\s*tiền|số\s*tiền|thành\s*tiền|giá\s*trị|số\s*dư|salary|tuition|compensation|amount|total|price|revenue|fee|cost|balance|budget)/i.test(
      h
    )
  ) {
    return 'FINANCIAL';
  }
  if (
    /(?:ngày\s*(?:ký|lập|cấp|tạo|hiệu\s*lực|hết\s*hạn|nhập\s*học|khám|xuất|thanh\s*toán)|hạn\s*nộp|effective|signed|expir|deadline|due\s*date|order\s*date|invoice\s*date|created|updated)/i.test(
      h
    )
  ) {
    return 'ANALYTICAL_DATE';
  }
  return 'NEUTRAL';
}

export function buildTabularSchemaRules(
  rows: string[][],
  options: ContextGuardOptions = {}
): {
  columnKinds: TabularColumnKind[];
  extraTerms: SensitiveTermInput[];
  exemptValues: string[];
} {
  if (rows.length < 2) return { columnKinds: [], extraTerms: [], exemptValues: [] };
  const headers = rows[0];
  const columnKinds = headers.map(classifyTableColumnHeader);
  const enabled = options.enabledCategories;
  const isStrict = options.redactionProfile === 'strict';
  const extraTerms: SensitiveTermInput[] = [];
  const exemptValues: string[] = [];
  const seenExtra = new Set<string>();
  const seenExempt = new Set<string>();

  const pushExtra = (text: string, category: PiiCategory) => {
    const clean = text.trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seenExtra.has(key)) return;
    seenExtra.add(key);
    extraTerms.push({ text: clean, source: 'regex', category });
  };

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < columnKinds.length && c < row.length; c++) {
      const kind = columnKinds[c];
      const cell = (row[c] || '').trim();
      if (!cell || cell.length < 2) continue;

      if (kind === 'PERSON' && enabled?.PERSON !== false) {
        if (!/^\d+$/.test(cell)) pushExtra(cell, 'PERSON');
      } else if (kind === 'DOB' && enabled?.DOB !== false) {
        if (/\d/.test(cell)) pushExtra(cell, 'DOB');
      } else if (kind === 'ID' && enabled?.ID !== false) {
        if (cell.length >= 4 && /\d/.test(cell)) pushExtra(cell, 'ID');
      } else if (kind === 'ADDRESS' && enabled?.ADDRESS !== false) {
        if (cell.length >= 5) pushExtra(cell, 'ADDRESS');
      } else if (kind === 'FINANCIAL') {
        if (isStrict && enabled?.CUSTOM !== false && /\d/.test(cell)) {
          pushExtra(cell, 'CUSTOM');
        } else if (!isStrict && /^[\d.,\s]+(?:\s*(?:vnđ|vnd|đ|usd|eur|\$|%))?$/i.test(cell)) {
          const key = cell.toLowerCase();
          if (!seenExempt.has(key)) {
            seenExempt.add(key);
            exemptValues.push(cell);
          }
        }
      } else if (kind === 'ANALYTICAL_DATE') {
        if (!isStrict && /^\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4}$/.test(cell)) {
          const key = cell.toLowerCase();
          if (!seenExempt.has(key)) {
            seenExempt.add(key);
            exemptValues.push(cell);
          }
        }
      }
    }
  }

  return { columnKinds, extraTerms, exemptValues };
}

export function parseCsvRows(rawCsv: string): { rows: string[][]; delimiter: ',' | ';' } {
  if (!rawCsv) return { rows: [], delimiter: ',' };
  const firstLine = rawCsv.split(/\r?\n/, 1)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delimiter: ',' | ';' = semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < rawCsv.length; i++) {
    const ch = rawCsv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (rawCsv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (rawCsv[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return { rows, delimiter };
}

function serializeCsvCell(value: string, delimiter: ',' | ';'): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function redactCsvTextPreservingStructure(
  rawCsv: string,
  options: ContextGuardOptions = {}
): {
  redactedText: string;
  analysis: ContextGuardAnalysis;
  rows: string[][];
  delimiter: ',' | ';';
} {
  const { rows, delimiter } = parseCsvRows(rawCsv);
  const schema = buildTabularSchemaRules(rows, options);
  const mergedOptions: ContextGuardOptions = {
    ...options,
    extraSensitiveTerms: [...(options.extraSensitiveTerms ?? []), ...schema.extraTerms],
    forceKeepOriginals: [...(options.forceKeepOriginals ?? []), ...schema.exemptValues],
  };
  const analysis = analyzeWithContextGuard(rawCsv, mergedOptions);
  const maskStyle: MaskStyle = options.maskStyle ?? 'token';
  const redactedRows = rows.map((row, rowIdx) =>
    row.map((cell) => {
      if (rowIdx === 0) return cell; // preserve table column headers intact
      return formatTextWithMaskStyle(replaceWithVault(cell, analysis.activeVault), maskStyle);
    })
  );
  const redactedText = redactedRows
    .map((row) => row.map((cell) => serializeCsvCell(cell, delimiter)).join(delimiter))
    .join('\n');
  return { redactedText, analysis, rows: redactedRows, delimiter };
}

// ---------------------------------------------------------------------------
// 2. Format-Preserving Word (.docx) OpenXML In-Place Redactor (Run-Merging)
// ---------------------------------------------------------------------------

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface XmlTextRun {
  fullStart: number;
  fullEnd: number;
  openTag: string;
  decoded: string;
  charStart: number;
  charEnd: number;
}

function extractParagraphRuns(paragraphXml: string): { runs: XmlTextRun[]; mergedText: string } {
  const runs: XmlTextRun[] = [];
  const wtRegex = /(<w:t(?:\s+[^>]*)?>)([\s\S]*?)<\/w:t>/g;
  let merged = '';
  let m: RegExpExecArray | null;

  while ((m = wtRegex.exec(paragraphXml)) !== null) {
    const decoded = decodeXmlEntities(m[2]);
    const charStart = merged.length;
    merged += decoded;
    runs.push({
      fullStart: m.index,
      fullEnd: m.index + m[0].length,
      openTag: m[1],
      decoded,
      charStart,
      charEnd: merged.length,
    });
  }

  return { runs, mergedText: merged };
}

function ensurePreserveSpaceTag(openTag: string, value: string): string {
  if (!value || (!/^\s/.test(value) && !/\s$/.test(value))) {
    return openTag;
  }
  if (/xml:space\s*=/.test(openTag)) return openTag;
  return openTag.replace(/^<w:t/, '<w:t xml:space="preserve"');
}

function applyVaultToDocxXml(
  xml: string,
  vault: VaultEntry[],
  maskStyle: MaskStyle = 'token'
): string {
  if (!xml || vault.length === 0) return xml;
  const pRegex = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;

  return xml.replace(pRegex, (paragraphXml) => {
    const { runs, mergedText } = extractParagraphRuns(paragraphXml);
    if (runs.length === 0 || !mergedText.trim()) return paragraphXml;

    const replaced = replaceWithVault(mergedText, vault);
    if (replaced === mergedText) return paragraphXml;

    const sorted = [...vault].sort((a, b) => b.original.length - a.original.length);
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    const occupied: Array<{ start: number; end: number }> = [];

    for (const entry of sorted) {
      if (!entry.original || entry.original.length < 2) continue;
      const escaped = escapeRegExp(entry.original);
      const startsWord = /^[A-Za-z0-9_]/.test(entry.original);
      const endsWord = /[A-Za-z0-9_]$/.test(entry.original);
      let pattern = escaped;
      if (entry.category === 'IP') {
        pattern = `(?<![vV\\d.])${escaped}(?!-(?:rc|alpha|beta|dev|snapshot)[0-9a-zA-Z.-]*\\b)(?!\\.\\d)`;
      } else if (entry.category !== 'SECRET') {
        const pre = startsWord ? '(?<![A-Za-z0-9_])' : '';
        const post = endsWord ? '(?![A-Za-z0-9_])' : '';
        pattern = `${pre}${escaped}${post}`;
      }
      const flags = entry.source === 'regex' ? 'g' : 'gi';
      const rgx = new RegExp(pattern, flags);
      let match: RegExpExecArray | null;
      while ((match = rgx.exec(mergedText)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (occupied.some((o) => start < o.end && end > o.start)) continue;
        occupied.push({ start, end });
        edits.push({
          start,
          end,
          replacement: maskStyle === 'blackout' ? '██████' : entry.token,
        });
      }
    }

    if (edits.length === 0) return paragraphXml;

    const runTexts = runs.map((r) => r.decoded);
    edits.sort((a, b) => b.start - a.start);

    for (const edit of edits) {
      let inserted = false;
      for (let i = 0; i < runs.length; i++) {
        const r = runs[i];
        if (edit.end <= r.charStart || edit.start >= r.charEnd) continue;
        const localStart = Math.max(0, edit.start - r.charStart);
        const localEnd = Math.min(r.decoded.length, edit.end - r.charStart);
        const cur = runTexts[i];
        const prefix = cur.slice(0, localStart);
        const suffix = cur.slice(localEnd);
        if (!inserted) {
          runTexts[i] = prefix + edit.replacement + suffix;
          inserted = true;
        } else {
          runTexts[i] = prefix + suffix;
        }
      }
    }

    let rebuilt = paragraphXml;
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i];
      if (runTexts[i] === r.decoded) continue;
      const newOpen = ensurePreserveSpaceTag(r.openTag, runTexts[i]);
      const encoded = encodeXmlEntities(runTexts[i]);
      rebuilt = rebuilt.slice(0, r.fullStart) + `${newOpen}${encoded}</w:t>` + rebuilt.slice(r.fullEnd);
    }
    return rebuilt;
  });
}

function highlightTokensInDocxRunXml(xml: string): string {
  // Style any <w:r> containing a [TOKEN_N] placeholder cleanly by splitting token substrings
  // into shaded bold white runs without altering surrounding non-token text styling.
  const runRegex = /<w:r\b([^>]*)>([\s\S]*?)<\/w:r>/g;
  const tokenSplitRegex = /(\[[A-Z]+_\d+\])/g;

  return xml.replace(runRegex, (fullRun, runAttrs: string, runBody: string) => {
    if (!/\[[A-Z]+_\d+\]/.test(runBody)) return fullRun;
    const wtMatch = runBody.match(/^(\s*(?:<w:rPr>[\s\S]*?<\/w:rPr>)?\s*)(<w:t(?:\s+[^>]*)?>)([\s\S]*?)<\/w:t>(\s*)$/);
    if (!wtMatch) return fullRun;

    const rPrBlock = wtMatch[1] || '';
    const openWt = wtMatch[2];
    const decoded = decodeXmlEntities(wtMatch[3]);
    const tail = wtMatch[4] || '';
    const parts = decoded.split(tokenSplitRegex).filter((p) => p.length > 0);
    if (parts.length === 0) return fullRun;

    return parts
      .map((part) => {
        if (/^\[[A-Z]+_\d+\]$/.test(part)) {
          return `<w:r${runAttrs}><w:rPr><w:b/><w:color w:val="FFFFFF"/><w:shd w:val="clear" w:color="auto" w:fill="18181B"/></w:rPr><w:t xml:space="preserve"> ${encodeXmlEntities(part)} </w:t></w:r>`;
        }
        const safeOpen = ensurePreserveSpaceTag(openWt, part);
        return `<w:r${runAttrs}>${rPrBlock}${safeOpen}${encodeXmlEntities(part)}</w:t>${tail}</w:r>`;
      })
      .join('');
  });
}

function scrubDocxCoreXml(coreXml: string): string {
  return coreXml
    .replace(/<dc:creator\b[^>]*>[\s\S]*?<\/dc:creator>/gi, '<dc:creator>PrivaGuard AI</dc:creator>')
    .replace(/<cp:lastModifiedBy\b[^>]*>[\s\S]*?<\/cp:lastModifiedBy>/gi, '<cp:lastModifiedBy></cp:lastModifiedBy>')
    .replace(/<dc:title\b[^>]*>[\s\S]*?<\/dc:title>/gi, '<dc:title></dc:title>')
    .replace(/<dc:subject\b[^>]*>[\s\S]*?<\/dc:subject>/gi, '<dc:subject></dc:subject>')
    .replace(/<dc:description\b[^>]*>[\s\S]*?<\/dc:description>/gi, '<dc:description></dc:description>');
}

function scrubDocxAppXml(appXml: string): string {
  return appXml
    .replace(/<Company\b[^>]*>[\s\S]*?<\/Company>/gi, '<Company></Company>')
    .replace(/<Manager\b[^>]*>[\s\S]*?<\/Manager>/gi, '<Manager></Manager>');
}

function extractPlainTextFromDocxXml(xml: string): string {
  const pRegex = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  const paragraphs: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pRegex.exec(xml)) !== null) {
    const { mergedText } = extractParagraphRuns(m[0]);
    if (mergedText.trim()) paragraphs.push(mergedText);
  }
  return paragraphs.join('\n');
}

export async function redactDocxBuffer(
  buffer: ArrayBuffer | Uint8Array,
  options: ContextGuardOptions & { visualHighlightTokens?: boolean } = {}
): Promise<{
  bytes: Uint8Array;
  analysis: ContextGuardAnalysis;
  xmlFilesTouched: number;
  metadataStripped: boolean;
}> {
  const jszipMod = await import('jszip');
  const JSZip = jszipMod.default ?? jszipMod;
  const zip = await JSZip.loadAsync(buffer);

  const xmlTargetPaths = Object.keys(zip.files).filter((p) =>
    /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i.test(p)
  );

  const xmlContents = new Map<string, string>();
  const allTexts: string[] = [];
  for (const path of xmlTargetPaths) {
    const entry = zip.file(path);
    if (!entry) continue;
    const content = await entry.async('string');
    xmlContents.set(path, content);
    const extracted = extractPlainTextFromDocxXml(content);
    if (extracted) allTexts.push(extracted);
  }

  const fullDocText = allTexts.join('\n\n');
  const analysis = analyzeWithContextGuard(fullDocText, options);
  const visualHighlightTokens = options.visualHighlightTokens ?? true;
  const maskStyle: MaskStyle = options.maskStyle ?? 'token';

  let xmlFilesTouched = 0;
  for (const [path, content] of xmlContents.entries()) {
    let updated = applyVaultToDocxXml(content, analysis.activeVault, maskStyle);
    if (updated !== content) {
      if (visualHighlightTokens && maskStyle !== 'blackout') {
        updated = highlightTokensInDocxRunXml(updated);
      }
      zip.file(path, updated);
      xmlFilesTouched += 1;
    }
  }

  let metadataStripped = false;
  const coreEntry = zip.file('docProps/core.xml');
  if (coreEntry) {
    const coreXml = await coreEntry.async('string');
    const scrubbed = scrubDocxCoreXml(coreXml);
    zip.file('docProps/core.xml', scrubbed);
    metadataStripped = true;
  }
  const appEntry = zip.file('docProps/app.xml');
  if (appEntry) {
    const appXml = await appEntry.async('string');
    const scrubbed = scrubDocxAppXml(appXml);
    zip.file('docProps/app.xml', scrubbed);
    metadataStripped = true;
  }

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return { bytes, analysis, xmlFilesTouched, metadataStripped };
}
