import {
  analyzeWithContextGuard,
  formatTextWithMaskStyle,
  type ContextGuardAnalysis,
  type ContextGuardOptions,
  type MaskStyle,
} from './sensitivityEngine.ts';
import { buildTabularSchemaRules, parseCsvRows } from './lightFileRedactor.ts';
import type { VaultEntry } from './piiVault.ts';

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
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

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function colRefToIndex(cellRef: string): number {
  const letters = cellRef.replace(/\d+$/, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function extractTextFromSharedItem(siInnerXml: string): string {
  const parts: string[] = [];
  const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(siInnerXml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('');
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    strings.push(extractTextFromSharedItem(m[1]));
  }
  return strings;
}

function buildVaultReplacer(vault: VaultEntry[]): (text: string) => string {
  const sorted = [...vault]
    .filter((v) => v.original && v.original.length >= 2)
    .sort((a, b) => b.original.length - a.original.length);
  if (sorted.length === 0) return (t) => t;

  const exactMap = new Map<string, string>();
  const lowerMap = new Map<string, string>();
  const branches: string[] = [];

  for (const entry of sorted) {
    if (!exactMap.has(entry.original)) exactMap.set(entry.original, entry.token);
    const lower = entry.original.toLowerCase();
    if (!lowerMap.has(lower)) lowerMap.set(lower, entry.token);

    const escaped = escapeRegExp(entry.original);
    const isNumericOrDate = /^[\d/\-.\s]+$/.test(entry.original);
    if (isNumericOrDate) {
      branches.push(`(?<!\\d)${escaped}(?!\\d)`);
    } else if (entry.category !== 'SECRET') {
      const pre = /^[A-Za-z0-9]/.test(entry.original) ? '(?<![A-Za-z0-9])' : '';
      const post = /[A-Za-z0-9]$/.test(entry.original) ? '(?![A-Za-z0-9])' : '';
      branches.push(`${pre}${escaped}${post}`);
    } else {
      branches.push(escaped);
    }
  }

  const combined = new RegExp(`(\\[[A-Z]+_\\d+\\])|(?:${branches.join('|')})`, 'gi');
  return (text: string) => {
    if (!text) return text;
    return text.replace(combined, (matched, existingToken: string | undefined) => {
      if (existingToken) return existingToken;
      return exactMap.get(matched) ?? lowerMap.get(matched.toLowerCase()) ?? matched;
    });
  };
}

export interface ExtractedXlsxResult {
  csvText: string;
  sheetCount: number;
  rowCount: number;
}

/**
 * Extracts all sheets of an Excel (.xlsx) workbook locally in browser RAM using JSZip
 * (zero extra runtime dependencies) into clean RFC-4180 CSV text for instant table preview & PII analysis.
 */
export async function extractXlsxBufferToCsv(buffer: ArrayBuffer): Promise<ExtractedXlsxResult> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);

  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsFile
    ? parseSharedStrings(await sharedStringsFile.async('string'))
    : [];

  const sheetPaths = Object.keys(zip.files)
    .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
      const nb = Number(b.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
      return na - nb;
    });

  const csvLines: string[] = [];
  let totalRows = 0;

  for (const sheetPath of sheetPaths) {
    const sheetXml = await zip.file(sheetPath)!.async('string');
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rowRegex.exec(sheetXml)) !== null) {
      const rowXml = rm[1];
      const cells: string[] = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRegex.exec(rowXml)) !== null) {
        const attrs = cm[1];
        const inner = cm[2];
        const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : cells.length;
        const typeMatch = attrs.match(/\bt="([^"]+)"/i);
        const cellType = typeMatch ? typeMatch[1] : '';

        let val = '';
        if (cellType === 's') {
          const vMatch = inner.match(/<v>(\d+)<\/v>/);
          if (vMatch) {
            val = sharedStrings[Number(vMatch[1])] ?? '';
          }
        } else if (cellType === 'inlineStr') {
          val = extractTextFromSharedItem(inner);
        } else {
          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          if (vMatch) {
            val = decodeXmlEntities(vMatch[1]);
          }
        }

        while (cells.length < colIdx) cells.push('');
        cells[colIdx] = val;
      }

      if (cells.some((c) => c.trim().length > 0)) {
        csvLines.push(cells.map(escapeCsvCell).join(','));
        totalRows += 1;
      }
    }
  }

  return {
    csvText: csvLines.join('\n'),
    sheetCount: sheetPaths.length,
    rowCount: totalRows,
  };
}

/**
 * In-place OpenXML redaction for Excel (.xlsx) workbooks in browser RAM:
 * - Redacts `xl/sharedStrings.xml`, inline strings, string/numeric PII cells in `xl/worksheets/sheet*.xml`
 *   (safely converting redacted numeric cells to `t="inlineStr"` so Excel opens with 0 repair warnings!),
 *   and worksheet comments.
 * - Scrubs author/company metadata in `docProps/core.xml` and `docProps/app.xml`.
 */
export async function redactXlsxBuffer(
  buffer: ArrayBuffer,
  options: ContextGuardOptions = {}
): Promise<{
  bytes: Uint8Array;
  analysis: ContextGuardAnalysis;
  metadataStripped: boolean;
}> {
  const { csvText } = await extractXlsxBufferToCsv(buffer);
  const { rows } = parseCsvRows(csvText);
  const schema = buildTabularSchemaRules(rows, options);
  const mergedOptions: ContextGuardOptions = {
    ...options,
    extraSensitiveTerms: [...(options.extraSensitiveTerms ?? []), ...schema.extraTerms],
    forceKeepOriginals: [...(options.forceKeepOriginals ?? []), ...schema.exemptValues],
  };

  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);

  // Also include workbook sheet tab names, definedNames, and inline chart labels in analysis
  // so PII embedded outside main grid cells (tabs, charts, named ranges) is detected & redacted
  const wbFile = zip.file('xl/workbook.xml');
  const wbXmlOriginal = wbFile ? await wbFile.async('string') : null;
  const extraWorkbookStrings: string[] = [];
  if (wbXmlOriginal) {
    const tabRgx = /<sheet\b[^>]*\bname="([^"]+)"/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tabRgx.exec(wbXmlOriginal)) !== null) {
      if (tm[1]) extraWorkbookStrings.push(decodeXmlEntities(tm[1]));
    }
    const defNameRgx = /<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/gi;
    let dm: RegExpExecArray | null;
    while ((dm = defNameRgx.exec(wbXmlOriginal)) !== null) {
      const nameAttr = dm[1].match(/\bname="([^"]+)"/i);
      if (nameAttr?.[1]) extraWorkbookStrings.push(decodeXmlEntities(nameAttr[1]));
      if (dm[2]) extraWorkbookStrings.push(decodeXmlEntities(dm[2]));
    }
  }
  const chartPaths = Object.keys(zip.files).filter((p) => /^xl\/charts\/chart\d+\.xml$/i.test(p));
  const chartXmlCache = new Map<string, string>();
  for (const chartPath of chartPaths) {
    const cXml = await zip.file(chartPath)!.async('string');
    chartXmlCache.set(chartPath, cXml);
    const chartTextRgx = /<(?:a:t|c:v)(?:\s[^>]*)?>([\s\S]*?)<\/(?:a:t|c:v)>/g;
    let cm: RegExpExecArray | null;
    while ((cm = chartTextRgx.exec(cXml)) !== null) {
      if (cm[1]) extraWorkbookStrings.push(decodeXmlEntities(cm[1]));
    }
  }
  const analysisInput =
    extraWorkbookStrings.length > 0 ? `${csvText}\n${extraWorkbookStrings.join('\n')}` : csvText;
  const analysis = analyzeWithContextGuard(analysisInput, mergedOptions);
  const maskStyle: MaskStyle = options.maskStyle ?? 'token';
  const rawReplacer = buildVaultReplacer(analysis.activeVault);
  const replaceVault = (text: string) => {
    const replaced = rawReplacer(text);
    return replaced === text ? text : formatTextWithMaskStyle(replaced, maskStyle);
  };

  if (analysis.activeVault.length > 0) {
    // 1. Redact sharedStrings.xml (merging fragmented <r><t> runs inside <si> if modified)
    const ssFile = zip.file('xl/sharedStrings.xml');
    if (ssFile) {
      const ssXml = await ssFile.async('string');
      const nextSsXml = ssXml.replace(/<si(\s[^>]*)?>([\s\S]*?)<\/si>/g, (full, attrs = '', inner: string) => {
        const plain = extractTextFromSharedItem(inner);
        const redacted = replaceVault(plain);
        if (redacted === plain) return full;
        return `<si${attrs}><t xml:space="preserve">${encodeXmlEntities(redacted)}</t></si>`;
      });
      zip.file('xl/sharedStrings.xml', nextSsXml);
    }

    // 2. Redact inline strings, numeric/string literal <v> cells, and cached formula string outputs
    const sheetPaths = Object.keys(zip.files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p));
    for (const sheetPath of sheetPaths) {
      const sheetXml = await zip.file(sheetPath)!.async('string');
      const nextSheetXml = sheetXml.replace(/<c\b([^>]*)>([\s\S]*?)<\/c>/g, (full, attrs: string, inner: string) => {
        const typeMatch = attrs.match(/\bt="([^"]+)"/i);
        const cellType = typeMatch ? typeMatch[1] : '';
        if (cellType === 's') return full; // already handled via sharedStrings.xml

        if (cellType === 'inlineStr') {
          const plain = extractTextFromSharedItem(inner);
          const redacted = replaceVault(plain);
          if (redacted === plain) return full;
          return `<c${attrs}><is><t xml:space="preserve">${encodeXmlEntities(redacted)}</t></is></c>`;
        }

        // Check literal <v> value AND formula <f> text so cached formula outputs (t="str") never leak PII
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        const fMatch = inner.match(/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/);
        const plainV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        const plainF = fMatch ? decodeXmlEntities(fMatch[1]) : '';
        const redactedV = plainV ? replaceVault(plainV) : '';
        const formulaLeaks = plainF ? replaceVault(plainF) !== plainF : false;
        if (redactedV === plainV && !formulaLeaks) return full;

        const safeDisplay = redactedV !== plainV ? redactedV : replaceVault(plainF);
        // Convert to inlineStr (dropping leaking <f> if present) so Excel opens cleanly with 0 leaks
        const cleanedAttrs = attrs.replace(/\s*\bt="[^"]*"/i, '');
        return `<c${cleanedAttrs} t="inlineStr"><is><t xml:space="preserve">${encodeXmlEntities(safeDisplay)}</t></is></c>`;
      });
      zip.file(sheetPath, nextSheetXml);
    }

    // 3. Redact worksheet comments if present
    const commentPaths = Object.keys(zip.files).filter((p) => /^xl\/comments\d*\.xml$/i.test(p));
    for (const commentPath of commentPaths) {
      const cXml = await zip.file(commentPath)!.async('string');
      const nextCXml = cXml.replace(/<t(\s[^>]*)?>([\s\S]*?)<\/t>/g, (full, attrs = '', inner: string) => {
        const plain = decodeXmlEntities(inner);
        const redacted = replaceVault(plain);
        if (redacted === plain) return full;
        return `<t${attrs}>${encodeXmlEntities(redacted)}</t>`;
      });
      zip.file(commentPath, nextCXml);
    }

    // 4. Redact PII embedded inside Excel sheet tab names & <definedNames> (xl/workbook.xml)
    if (wbXmlOriginal) {
      let tabIdx = 0;
      let nextWbXml = wbXmlOriginal.replace(
        /(<sheet\b[^>]*\bname=")([^"]+)(")/gi,
        (full, pre: string, rawName: string, post: string) => {
          tabIdx += 1;
          const decoded = decodeXmlEntities(rawName);
          const redacted = replaceVault(decoded);
          if (redacted === decoded) return full;
          // Excel forbids [ ] : \ / ? * in sheet tab names and caps length at 31 chars
          const excelSafe =
            redacted.replace(/[\[\]:\\/?*]/g, '').trim().slice(0, 31) || `Sheet_${tabIdx}`;
          return `${pre}${encodeXmlEntities(excelSafe)}${post}`;
        }
      );
      nextWbXml = nextWbXml.replace(
        /<definedName(\b[^>]*)>([\s\S]*?)<\/definedName>/gi,
        (full, attrs: string, inner: string) => {
          let nextAttrs = attrs;
          const attrNameMatch = attrs.match(/(\bname=")([^"]+)(")/i);
          if (attrNameMatch) {
            const decodedAttr = decodeXmlEntities(attrNameMatch[2]);
            const redactedAttr = replaceVault(decodedAttr);
            if (redactedAttr !== decodedAttr) {
              const safeName =
                redactedAttr.replace(/[^A-Za-z0-9_.]/g, '_').replace(/^[^A-Za-z_]/, '_').slice(0, 64) ||
                'SafeRange';
              nextAttrs = attrs.replace(attrNameMatch[0], `${attrNameMatch[1]}${encodeXmlEntities(safeName)}${attrNameMatch[3]}`);
            }
          }
          const decodedInner = decodeXmlEntities(inner);
          const redactedInner = replaceVault(decodedInner);
          if (nextAttrs === attrs && redactedInner === decodedInner) return full;
          return `<definedName${nextAttrs}>${encodeXmlEntities(redactedInner)}</definedName>`;
        }
      );
      if (nextWbXml !== wbXmlOriginal) {
        zip.file('xl/workbook.xml', nextWbXml);
      }
    }

    // 5. Redact PivotTable string caches (xl/pivotCache/*.xml) if present
    const pivotPaths = Object.keys(zip.files).filter((p) => /^xl\/pivotCache\/.*\.xml$/i.test(p));
    for (const pivotPath of pivotPaths) {
      const pXml = await zip.file(pivotPath)!.async('string');
      const nextPXml = pXml.replace(/(<s\b[^>]*\bv=")([^"]+)(")/g, (full, pre: string, val: string, post: string) => {
        const plain = decodeXmlEntities(val);
        const redacted = replaceVault(plain);
        if (redacted === plain) return full;
        return `${pre}${encodeXmlEntities(redacted)}${post}`;
      });
      if (nextPXml !== pXml) {
        zip.file(pivotPath, nextPXml);
      }
    }

    // 6. Redact inline chart titles & string literals (xl/charts/chart*.xml) if present
    for (const [chartPath, cXml] of chartXmlCache.entries()) {
      const nextCXml = cXml.replace(
        /(<(?:a:t|c:v)(?:\s[^>]*)?>)([\s\S]*?)(<\/(?:a:t|c:v)>)/g,
        (full, openTag: string, inner: string, closeTag: string) => {
          const plain = decodeXmlEntities(inner);
          const redacted = replaceVault(plain);
          if (redacted === plain) return full;
          return `${openTag}${encodeXmlEntities(redacted)}${closeTag}`;
        }
      );
      if (nextCXml !== cXml) {
        zip.file(chartPath, nextCXml);
      }
    }
  }

  // 4. Scrub author/company metadata in docProps/core.xml & app.xml
  let metadataStripped = false;
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    const coreXml = await coreFile.async('string');
    const scrubbed = coreXml
      .replace(/<dc:creator>[\s\S]*?<\/dc:creator>/g, '<dc:creator></dc:creator>')
      .replace(/<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>/g, '<cp:lastModifiedBy></cp:lastModifiedBy>')
      .replace(/<dc:title>[\s\S]*?<\/dc:title>/g, '<dc:title></dc:title>')
      .replace(/<dc:subject>[\s\S]*?<\/dc:subject>/g, '<dc:subject></dc:subject>')
      .replace(/<dc:description>[\s\S]*?<\/dc:description>/g, '<dc:description></dc:description>');
    zip.file('docProps/core.xml', scrubbed);
    metadataStripped = true;
  }
  const appFile = zip.file('docProps/app.xml');
  if (appFile) {
    const appXml = await appFile.async('string');
    const scrubbed = appXml
      .replace(/<Company>[\s\S]*?<\/Company>/g, '<Company></Company>')
      .replace(/<Manager>[\s\S]*?<\/Manager>/g, '<Manager></Manager>');
    zip.file('docProps/app.xml', scrubbed);
    metadataStripped = true;
  }

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return { bytes, analysis, metadataStripped };
}
