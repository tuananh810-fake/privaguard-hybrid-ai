import type { VaultEntry } from './piiVault.ts';
import {
  analyzeWithContextGuard,
  type ContextGuardAnalysis,
  type ContextGuardOptions,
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
// 1. Syntax-Safe JSON Redactor
// ---------------------------------------------------------------------------

export function redactJsonTextPreservingSyntax(
  rawJson: string,
  options: ContextGuardOptions = {}
): { redactedText: string; analysis: ContextGuardAnalysis; validJson: boolean } {
  const analysis = analyzeWithContextGuard(rawJson, options);

  try {
    const parsed: unknown = JSON.parse(rawJson);
    const vault = analysis.activeVault;

    const transform = (node: unknown): unknown => {
      if (typeof node === 'string') {
        return replaceWithVault(node, vault);
      }
      if (Array.isArray(node)) {
        return node.map(transform);
      }
      if (node && typeof node === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          out[k] = transform(v);
        }
        return out;
      }
      return node;
    };

    const indent = rawJson.includes('\n') ? 2 : undefined;
    const redactedText = JSON.stringify(transform(parsed), null, indent);
    return { redactedText, analysis, validJson: true };
  } catch {
    return { redactedText: analysis.redactedText, analysis, validJson: false };
  }
}

// ---------------------------------------------------------------------------
// 1b. RFC-4180 Quote-Safe CSV Cell-Level Redactor
// ---------------------------------------------------------------------------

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
  const analysis = analyzeWithContextGuard(rawCsv, options);
  const { rows, delimiter } = parseCsvRows(rawCsv);
  const redactedRows = rows.map((row) =>
    row.map((cell) => replaceWithVault(cell, analysis.activeVault))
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

function applyVaultToDocxXml(xml: string, vault: VaultEntry[]): string {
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
        edits.push({ start, end, replacement: entry.token });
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

  let xmlFilesTouched = 0;
  for (const [path, content] of xmlContents.entries()) {
    let updated = applyVaultToDocxXml(content, analysis.activeVault);
    if (updated !== content) {
      if (visualHighlightTokens) {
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
