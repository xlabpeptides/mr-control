/**
 * UNIVERSAL CLIENT-SIDE BUSINESS DOCUMENT READER (100% Static-Export Compatible)
 *
 * Supports reading, previewing, and extracting structured ERP items & metadata from:
 * - Excel / OpenDocument Spreadsheets (.xlsx, .xls, .ods) — multi-sheet + formula evaluation
 * - CSV / TSV (.csv, .tsv) — automatic UTF-8 / Windows-1251 & delimiter (; , \t) detection
 * - Word (.docx) — full Cyrillic paragraph + embedded <w:tbl> / <w:tr> / <w:tc> table extraction
 * - PDF & Images (.pdf, .jpg, .jpeg, .png, .webp, .heic, .bmp) — visual preview + AI Vision ready
 * - RTF & Plain Text (.rtf, .txt) — Cyrillic text & delimited line extraction
 */

import * as XLSX from 'xlsx';
import * as CFB from 'cfb';
import { BGN_TO_EUR_RATE } from './geminiClient';
import type { RawKssInputRow, ScheduleImportRowInput } from './kssMapping';
import { matchOfferLineToCatalog, normalizeSkuCode } from './offerMatcher';
import { extractSupplierRequisitesFromText } from './supplierExtractor';
import type {
  ErpCompanyProfile,
  ErpKssMappingRule,
  ErpMaterial,
  ErpSite,
  ErpSubcontractor,
  ErpSupplier,
  ErpWarehouse,
  MaterialCategory,
} from './types';

export const ACCEPT_ALL_BUSINESS_DOCS =
  '.pdf,.jpg,.jpeg,.png,.webp,.heic,.bmp,.xlsx,.xls,.ods,.csv,.tsv,.docx,.rtf,.txt,application/pdf,image/*,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/csv,text/plain';

export type UniversalDocFormat =
  | 'pdf'
  | 'image'
  | 'excel'
  | 'csv'
  | 'docx'
  | 'rtf'
  | 'txt';

export interface UniversalDocTable {
  title?: string;
  headers: string[];
  rows: string[][];
  rawObjects: Record<string, unknown>[];
}

export interface UniversalParsedSheet extends UniversalDocTable {
  name: string;
  index: number;
}

export interface UniversalExtractedLine {
  rowNo: number;
  rawCode?: string;
  rawDescription: string;
  unit: string;
  quantity: number;
  unitPriceEur: number;
  originalUnitPrice: number;
  originalCurrency: 'EUR' | 'BGN';
  lineTotalEur: number;
  wbsCode?: string;
  levelLabel?: string;
  discipline?: string;
  matchedMaterialId?: string;
  matchedMaterialCode?: string;
  matchedMaterialName?: string;
  matchConfidence: number;
}

export interface UniversalExtractedMeta {
  docNumber?: string;
  docDate?: string;
  validUntil?: string;
  supplierName?: string;
  supplierEik?: string;
  supplierVatNumber?: string;
  supplierAddress?: string;
  supplierMol?: string;
  supplierPhone?: string;
  supplierEmail?: string;
  supplierBankName?: string;
  supplierIban?: string;
  supplierBic?: string;
  matchedSupplierId?: string;
  matchedSubcontractorId?: string;
  siteCode?: string;
  matchedSiteId?: string;
  warehouseCode?: string;
  matchedWarehouseId?: string;
  plateNumber?: string;
  batchNo?: string;
  currency: 'EUR' | 'BGN';
  convertedFromBgn: boolean;
  priceMode: 'excl_vat' | 'incl_vat';
  netAmount?: number;
  vatAmount?: number;
  grossAmount?: number;
  deliveryDays?: number;
  paymentTerms?: string;
  paymentTermsDays?: number;
  incoterms?: string;
  advancePct?: number;
  retentionPct?: number;
  notes?: string;
}

export interface UniversalParsedDocument {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  format: UniversalDocFormat;
  activeSheetIndex: number;
  sheets: UniversalParsedSheet[];
  paragraphs: string[];
  tables: UniversalDocTable[];
  previewTable?: UniversalDocTable;
  rawObjects: Record<string, unknown>[];
  extractedText: string;
  extractedMeta: UniversalExtractedMeta;
  extractedLines: UniversalExtractedLine[];
}

export interface UniversalCatalogContext {
  materials?: ErpMaterial[];
  kssMappingRules?: ErpKssMappingRule[];
  suppliers?: ErpSupplier[];
  subcontractors?: ErpSubcontractor[];
  sites?: ErpSite[];
  warehouses?: ErpWarehouse[];
  companyProfile?: Partial<ErpCompanyProfile>;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function parseFlexibleNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let str = String(val ?? '')
    .replace(/\u00A0/g, ' ')
    .replace(/€|eur|евро|лв\.?|bgn|%/gi, '')
    .trim();
  if (!str) return 0;
  // Strip spaces used as thousands separators ("1 250,50")
  str = str.replace(/\s+/g, '');
  // Keep optional leading minus and digits/dots/commas
  const match = str.match(/^-?\d[\d.,]*/);
  if (!match) return 0;
  str = match[0];

  if (str.includes(',') && str.includes('.')) {
    if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (str.includes(',')) {
    // Distinguish decimal comma ("12,50" or "0,5") vs thousands comma ("12,500" when 3 digits? In BG/EU comma is almost always decimal)
    str = str.replace(',', '.');
  }
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

function looksLikeNumericString(val: string): boolean {
  const clean = val
    .replace(/\u00A0/g, ' ')
    .replace(/€|eur|евро|лв\.?|bgn/gi, '')
    .trim();
  return /^-?\d+(?:[\s.,]\d+)*$/.test(clean);
}

/**
 * Decodes UTF-8 or Windows-1251 (CP1251 Cyrillic) automatically without garbled characters.
 */
export function decodeTextBytes(bytes: Uint8Array): string {
  if (!bytes || bytes.length === 0) return '';
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1251').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export function detectDocumentFormat(
  fileName: string,
  mimeType = '',
  bytes?: Uint8Array
): UniversalDocFormat {
  const lowerName = (fileName || '').trim().toLowerCase();
  const lowerMime = (mimeType || '').trim().toLowerCase();

  if (
    lowerName.endsWith('.pdf') ||
    lowerMime === 'application/pdf' ||
    (bytes &&
      bytes.length >= 4 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46)
  ) {
    return 'pdf';
  }

  if (
    /\.(jpg|jpeg|png|webp|heic|bmp|gif|svg)$/i.test(lowerName) ||
    lowerMime.startsWith('image/')
  ) {
    return 'image';
  }

  if (
    lowerName.endsWith('.docx') ||
    lowerMime.includes('wordprocessingml.document')
  ) {
    return 'docx';
  }

  if (
    /\.(xlsx|xls|ods)$/i.test(lowerName) ||
    lowerMime.includes('spreadsheetml') ||
    lowerMime.includes('ms-excel') ||
    lowerMime.includes('opendocument.spreadsheet')
  ) {
    return 'excel';
  }

  if (
    /\.(csv|tsv)$/i.test(lowerName) ||
    lowerMime === 'text/csv' ||
    lowerMime === 'application/csv' ||
    lowerMime === 'text/tab-separated-values'
  ) {
    return 'csv';
  }

  if (lowerName.endsWith('.rtf') || lowerMime.includes('rtf')) {
    return 'rtf';
  }

  // Magic-byte ZIP check if extension was missing
  if (bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      const cfb = CFB.read(bytes, { type: 'array' });
      const paths = (cfb.FullPaths || []).map((p) => p.toLowerCase());
      if (paths.some((p) => p.includes('word/document.xml'))) return 'docx';
      if (paths.some((p) => p.includes('xl/workbook.xml') || p.includes('content.xml'))) {
        return 'excel';
      }
    } catch {
      // Fall through
    }
  }

  return 'txt';
}

/* ============================================================================
 * SAFE LIGHTWEIGHT EXCEL FORMULA EVALUATOR (when cached .v is absent)
 * ========================================================================== */
function colLettersToIndex(letters: string): number {
  let n = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    n = n * 26 + (up.charCodeAt(i) - 64);
  }
  return n - 1;
}

function indexToColLetters(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function safeEvalArithmeticExpr(expr: string): number | null {
  const sanitized = expr.replace(/\s+/g, '');
  if (!sanitized || !/^[0-9.+\-*/()]+$/.test(sanitized)) return null;
  // Simple recursive-descent arithmetic parser (NO eval / Function!)
  let pos = 0;

  const parseExpr = (): number => {
    let val = parseTerm();
    while (pos < sanitized.length && (sanitized[pos] === '+' || sanitized[pos] === '-')) {
      const op = sanitized[pos++];
      const right = parseTerm();
      val = op === '+' ? val + right : val - right;
    }
    return val;
  };

  const parseTerm = (): number => {
    let val = parseFactor();
    while (pos < sanitized.length && (sanitized[pos] === '*' || sanitized[pos] === '/')) {
      const op = sanitized[pos++];
      const right = parseFactor();
      val = op === '*' ? val * right : right !== 0 ? val / right : 0;
    }
    return val;
  };

  const parseFactor = (): number => {
    if (sanitized[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (sanitized[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    if (sanitized[pos] === '(') {
      pos++;
      const inner = parseExpr();
      if (sanitized[pos] === ')') pos++;
      return inner;
    }
    const start = pos;
    while (pos < sanitized.length && /[0-9.]/.test(sanitized[pos])) pos++;
    const num = Number(sanitized.slice(start, pos));
    return Number.isFinite(num) ? num : 0;
  };

  const result = parseExpr();
  if (pos !== sanitized.length || !Number.isFinite(result)) return null;
  return result;
}

function evaluateWorksheetFormulas(ws: XLSX.WorkSheet): void {
  const visited = new Set<string>();

  const getNumericCell = (addr: string): number => {
    const cleanAddr = addr.replace(/\$/g, '').toUpperCase();
    const cell = ws[cleanAddr] as XLSX.CellObject | undefined;
    if (!cell) return 0;
    if (cell.f && (cell.v === undefined || cell.v === null || cell.v === '')) {
      if (!visited.has(cleanAddr)) {
        visited.add(cleanAddr);
        const computed = evalFormulaString(cell.f);
        if (computed !== null) {
          cell.v = round4(computed);
          cell.t = 'n';
        }
        visited.delete(cleanAddr);
      }
    }
    if (typeof cell.v === 'number') return Number.isFinite(cell.v) ? cell.v : 0;
    return parseFlexibleNumber(cell.v ?? cell.w ?? 0);
  };

  const expandRangeSum = (startAddr: string, endAddr: string): number => {
    const m1 = startAddr.replace(/\$/g, '').match(/^([A-Z]+)(\d+)$/i);
    const m2 = endAddr.replace(/\$/g, '').match(/^([A-Z]+)(\d+)$/i);
    if (!m1 || !m2) return 0;
    const c1 = colLettersToIndex(m1[1]);
    const r1 = Number(m1[2]);
    const c2 = colLettersToIndex(m2[1]);
    const r2 = Number(m2[2]);
    let sum = 0;
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
        sum += getNumericCell(`${indexToColLetters(c)}${r}`);
      }
    }
    return sum;
  };

  const evalFormulaString = (rawFormula: string): number | null => {
    let f = rawFormula.trim().replace(/^=/, '');
    // Replace SUM(A1:B5) or SUM(A1,B1)
    f = f.replace(/SUM\(([^()]+)\)/gi, (_, inner: string) => {
      const parts = inner.split(/[,;]/);
      let total = 0;
      for (const p of parts) {
        const rangeParts = p.trim().split(':');
        if (rangeParts.length === 2) {
          total += expandRangeSum(rangeParts[0].trim(), rangeParts[1].trim());
        } else if (rangeParts[0]) {
          total += /^[A-Za-z]+\d+$/.test(rangeParts[0].replace(/\$/g, ''))
            ? getNumericCell(rangeParts[0])
            : parseFlexibleNumber(rangeParts[0]);
        }
      }
      return String(total);
    });
    // Replace ROUND(expr, digits)
    f = f.replace(/ROUND\(([^,]+),\s*(\d+)\)/gi, (_, exprPart: string, digStr: string) => {
      const sub = evalFormulaString(exprPart);
      if (sub === null) return '0';
      const factor = 10 ** Number(digStr || 2);
      return String(Math.round(sub * factor) / factor);
    });
    // Replace cell references ($C$2, D15, etc.)
    f = f.replace(/\$?[A-Za-z]{1,3}\$?\d{1,6}/g, (ref) => String(getNumericCell(ref)));
    f = f.replace(/,/g, '.');
    return safeEvalArithmeticExpr(f);
  };

  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const cell = ws[key] as XLSX.CellObject | undefined;
    if (cell && cell.f && (cell.v === undefined || cell.v === null || cell.v === '')) {
      visited.clear();
      visited.add(key.toUpperCase());
      const val = evalFormulaString(cell.f);
      if (val !== null) {
        cell.v = round4(val);
        cell.t = 'n';
      }
    }
  }
}

/* ============================================================================
 * TABLE BUILDER HELPERS
 * ========================================================================== */
const HEADER_KEYWORDS = [
  'код',
  'sku',
  'шифър',
  'наименование',
  'описание',
  'артикул',
  'материал',
  'стока',
  'смр',
  'видове работи',
  'позиция',
  'мярка',
  'м.ед',
  'мед',
  'ед.',
  'количество',
  'к-во',
  'кол.',
  'ед. цена',
  'единична',
  'цена',
  'стойност',
  'сума',
  'общо',
  'wbs',
  'етап',
  'ниво',
  'кота',
  'name',
  'description',
  'unit',
  'qty',
  'quantity',
  'price',
  'total',
  'amount',
];

function findHeaderRowIndex(matrix: string[][]): number {
  let bestIdx = 0;
  let bestScore = -1;
  const limit = Math.min(matrix.length, 20);
  for (let i = 0; i < limit; i++) {
    const row = matrix[i] || [];
    const nonEmpty = row.filter((c) => c.trim().length > 0);
    if (nonEmpty.length < 2) continue;
    let score = 0;
    for (const cell of nonEmpty) {
      const low = cell.toLowerCase().trim();
      if (HEADER_KEYWORDS.some((kw) => low.includes(kw))) {
        score += 3;
      } else if (!looksLikeNumericString(low)) {
        score += 0.5;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestScore >= 3 ? bestIdx : 0;
}

function buildTableFromMatrix(matrix: string[][], title?: string): UniversalDocTable {
  const cleanedMatrix = matrix
    .map((row) => row.map((c) => String(c ?? '').trim()))
    .filter((row) => row.some((c) => c.length > 0));

  if (cleanedMatrix.length === 0) {
    return { title, headers: [], rows: [], rawObjects: [] };
  }

  const maxCols = Math.max(...cleanedMatrix.map((r) => r.length));
  const padded = cleanedMatrix.map((r) => {
    if (r.length >= maxCols) return r;
    return [...r, ...Array(maxCols - r.length).fill('')];
  });

  const headerIdx = findHeaderRowIndex(padded);
  const rawHeaders = padded[headerIdx];
  const headers = rawHeaders.map((h, idx) => h || `Колона ${idx + 1}`);
  const dataRows = padded.slice(headerIdx + 1);

  const rawObjects: Record<string, unknown>[] = dataRows.map((row) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, colIdx) => {
      obj[h] = row[colIdx] ?? '';
    });
    return obj;
  });

  return {
    title,
    headers,
    rows: dataRows,
    rawObjects,
  };
}

function tableToMarkdown(table: UniversalDocTable): string {
  if (!table.headers.length && !table.rows.length) return '';
  const lines: string[] = [];
  if (table.title) lines.push(`### ${table.title}`);
  if (table.headers.length > 0) {
    lines.push(`| ${table.headers.join(' | ')} |`);
    lines.push(`| ${table.headers.map(() => '---').join(' | ')} |`);
  }
  for (const row of table.rows.slice(0, 200)) {
    lines.push(`| ${row.join(' | ')} |`);
  }
  return lines.join('\n');
}

/* ============================================================================
 * CSV / TSV PARSER (UTF-8 & Windows-1251 + Auto-Delimiter ; , \t)
 * ========================================================================== */
export function detectCsvDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 10);

  if (sampleLines.length === 0) return ';';

  const candidates = [';', '\t', ',', '|'];
  let bestDelim = ';';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') i++;
          else inQuotes = !inQuotes;
        } else if (!inQuotes && ch === delim) {
          count++;
        }
      }
      return count;
    });
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;
    const avg = counts.reduce((s, c) => s + c, 0) / sampleLines.length;
    const consistent = nonZero.every((c) => c === nonZero[0]) ? 1.5 : 1;
    // Slight preference for ';' and '\t' over ',' when tied (avoids decimal comma ambiguity)
    const tieBonus = delim === ';' || delim === '\t' ? 0.2 : 0;
    const score = avg * consistent + tieBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }
  return bestDelim;
}

export function parseCsvMatrix(text: string, explicitDelimiter?: string): string[][] {
  const delim = explicitDelimiter || detectCsvDelimiter(text);
  const rows: string[][] = [];
  let curRow: string[] = [];
  let curCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          curCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        curCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      curRow.push(curCell.trim());
      curCell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      curRow.push(curCell.trim());
      if (curRow.some((c) => c.length > 0)) {
        rows.push(curRow);
      }
      curRow = [];
      curCell = '';
    } else {
      curCell += ch;
    }
  }
  if (curCell.length > 0 || curRow.length > 0) {
    curRow.push(curCell.trim());
    if (curRow.some((c) => c.length > 0)) {
      rows.push(curRow);
    }
  }
  return rows;
}

/* ============================================================================
 * WORD (.DOCX) PARSER — FULL CYRILLIC PARAGRAPHS + EMBEDDED <w:tbl> TABLES
 * ========================================================================== */
function decodeXmlEntities(xmlText: string): string {
  return xmlText
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
}

function extractWordParagraphText(pXml: string): string {
  const withBreaks = pXml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
  const parts: string[] = [];
  const tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|(\t|\n)/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(withBreaks)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeXmlEntities(m[1]));
    } else if (m[2]) {
      parts.push(m[2]);
    }
  }
  return parts.join('').replace(/[ \u00A0]+/g, ' ').trim();
}

function extractWordTable(tblXml: string, tableIdx: number): UniversalDocTable {
  const rowMatches = tblXml.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || [];
  const matrix: string[][] = [];
  for (const trXml of rowMatches) {
    const cellMatches = trXml.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) || [];
    const rowCells = cellMatches.map((tcXml) => {
      const pList = tcXml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || [];
      if (pList.length === 0) return extractWordParagraphText(tcXml);
      return pList
        .map((p) => extractWordParagraphText(p))
        .filter((t) => t.length > 0)
        .join(' ');
    });
    if (rowCells.some((c) => c.length > 0)) {
      matrix.push(rowCells);
    }
  }
  return buildTableFromMatrix(matrix, `Таблица ${tableIdx + 1}`);
}

export function parseDocxBytes(bytes: Uint8Array): {
  paragraphs: string[];
  tables: UniversalDocTable[];
  extractedText: string;
} {
  const cfb = CFB.read(bytes, { type: 'array' });
  let docEntry =
    CFB.find(cfb, '/word/document.xml') || CFB.find(cfb, 'word/document.xml');
  if (!docEntry && Array.isArray(cfb.FullPaths)) {
    const idx = cfb.FullPaths.findIndex((p) =>
      p.toLowerCase().endsWith('word/document.xml')
    );
    if (idx >= 0) docEntry = cfb.FileIndex[idx];
  }
  if (!docEntry || !docEntry.content) {
    throw new Error('Невалиден .docx файл (липсва word/document.xml).');
  }
  const xmlContent =
    docEntry.content instanceof Uint8Array
      ? docEntry.content
      : new Uint8Array(docEntry.content as number[]);
  const xml = new TextDecoder('utf-8').decode(xmlContent);

  const bodyMatch = xml.match(/<w:body[\s>]([\s\S]*?)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : xml;

  const paragraphs: string[] = [];
  const tables: UniversalDocTable[] = [];
  const markdownBlocks: string[] = [];

  // Walk top-level <w:tbl> blocks vs <w:p> paragraphs outside tables in exact document order
  const tblRegex = /<w:tbl[\s>][\s\S]*?<\/w:tbl>/g;
  let lastIndex = 0;
  let tblMatch: RegExpExecArray | null;
  let tblIdx = 0;

  const flushParagraphSegment = (segmentXml: string) => {
    const pMatches = segmentXml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || [];
    for (const pXml of pMatches) {
      const txt = extractWordParagraphText(pXml);
      if (txt) {
        paragraphs.push(txt);
        markdownBlocks.push(txt);
      }
    }
  };

  while ((tblMatch = tblRegex.exec(bodyXml)) !== null) {
    if (tblMatch.index > lastIndex) {
      flushParagraphSegment(bodyXml.slice(lastIndex, tblMatch.index));
    }
    const parsedTbl = extractWordTable(tblMatch[0], tblIdx++);
    if (parsedTbl.headers.length > 0 || parsedTbl.rows.length > 0) {
      tables.push(parsedTbl);
      markdownBlocks.push(tableToMarkdown(parsedTbl));
    }
    lastIndex = tblMatch.index + tblMatch[0].length;
  }

  if (lastIndex < bodyXml.length) {
    flushParagraphSegment(bodyXml.slice(lastIndex));
  }

  return {
    paragraphs,
    tables,
    extractedText: markdownBlocks.join('\n\n'),
  };
}

/* ============================================================================
 * RTF STRIPPER WITH WINDOWS-1251 CYRILLIC HEX ESCAPES (\'c0..\'ff)
 * ========================================================================== */
function parseRtfText(bytes: Uint8Array): string {
  const rawAscii = new TextDecoder('latin1').decode(bytes);
  const win1251Decoder = (() => {
    try {
      return new TextDecoder('windows-1251');
    } catch {
      return new TextDecoder('utf-8');
    }
  })();

  let text = rawAscii
    .replace(/\\cell\b/g, '\t')
    .replace(/\\row\b/g, '\n')
    .replace(/\\(?:par|line)\b/g, '\n')
    .replace(/\\tab\b/g, '\t')
    .replace(/\\u(-?\d+)\??/g, (_, codeStr: string) => {
      let code = parseInt(codeStr, 10);
      if (code < 0) code += 65536;
      return String.fromCodePoint(code);
    })
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) => {
      const b = new Uint8Array([parseInt(hex, 16)]);
      return win1251Decoder.decode(b);
    })
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}/g, '')
    .replace(/\\[a-zA-Z]+-?\d*\s?/g, '')
    .replace(/[{}]/g, '');

  text = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join('\n');
  return text;
}

/* ============================================================================
 * DETERMINISTIC BUSINESS METADATA & LINE-ITEM EXTRACTOR
 * ========================================================================== */
function normalizeDateIso(raw: string): string | undefined {
  const trimmed = raw.trim();
  const isoMatch = trimmed.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const bgMatch = trimmed.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b/);
  if (bgMatch) {
    return `${bgMatch[3]}-${bgMatch[2].padStart(2, '0')}-${bgMatch[1].padStart(2, '0')}`;
  }
  return undefined;
}

const SUMMARY_ROW_REGEX =
  /^(?:общо|всичко|сума\s+без\s+ддс|данъчна\s+основа|до(?:$|[\s:.,%-])|ддс(?:$|[\s:.,0-9%-])|начислен\s+ддс|общо\s+с\s+ддс|сума\s+за\s+плащане|всичко\s+с\s+ддс|гаранционна\s+удръжка|удръжка|аванс|приспадане|total|subtotal|vat\b|grand\s+total)/i;

export function resolveSiteAndWarehouseFromText(
  rawText: string,
  sites: ErpSite[] = [],
  warehouses: ErpWarehouse[] = []
): { matchedSite?: ErpSite; matchedWarehouse?: ErpWarehouse } {
  const activeSites = sites.filter((s) => !s.archived);
  const activeWarehouses = warehouses.filter((w) => !w.archived);
  const norm = String(rawText || '')
    .toLowerCase()
    .replace(/[_]+/g, ' ');
  if (!norm.trim()) return {};

  let matchedWarehouse: ErpWarehouse | undefined;
  for (const w of activeWarehouses) {
    const wCode = w.code.toLowerCase();
    const wCodeSpaced = wCode.replace('-', ' ');
    if (
      norm.includes(wCode) ||
      norm.includes(wCodeSpaced) ||
      (w.id === 'WH-CS' && /централен\s+склад|\bцс\b/.test(norm)) ||
      (w.name && w.name.length >= 6 && norm.includes(w.name.toLowerCase()))
    ) {
      matchedWarehouse = w;
      break;
    }
  }

  let matchedSite: ErpSite | undefined;
  // 1) Explicit site code (OBJ-003, OBJ 003, ОБЖ-003)
  for (const s of activeSites) {
    const codeLow = s.code.toLowerCase();
    const numSuffix = codeLow.match(/obj-(\d{3})/)?.[1];
    if (
      norm.includes(codeLow) ||
      (numSuffix && new RegExp(`(?:obj|обж)[-\\s_]*${numSuffix}\\b`, 'i').test(norm))
    ) {
      matchedSite = s;
      break;
    }
  }

  // 2) Known site aliases (Cyrillic + Latin transliteration in file names) & site name stem
  if (!matchedSite) {
    const siteKeywordMap: Array<{ rx: RegExp; code: string; id: string }> = [
      { rx: /авигея|avigeya|avigea/i, code: 'OBJ-003', id: 'SITE-AVIGEA' },
      { rx: /златен\s*век|zlaten\s*vek/i, code: 'OBJ-001', id: 'SITE-AV01' },
      { rx: /диамант|diamant/i, code: 'OBJ-002', id: 'SITE-AV02' },
      { rx: /витания|vitaniya|vitania/i, code: 'OBJ-004', id: 'SITE-AV03' },
    ];
    for (const kw of siteKeywordMap) {
      if (kw.rx.test(norm)) {
        matchedSite = activeSites.find((s) => s.id === kw.id || s.code === kw.code);
        if (matchedSite) break;
      }
    }
  }

  if (!matchedSite) {
    for (const s of activeSites) {
      const fullLow = s.name.toLowerCase();
      const stem = fullLow.split(/[·\-–,(]/)[0].trim();
      const shortStem = stem.replace(/^сграда\s+/i, '').trim();
      if (
        norm.includes(fullLow) ||
        (stem.length >= 4 && norm.includes(stem)) ||
        (shortStem.length >= 5 && norm.includes(shortStem))
      ) {
        matchedSite = s;
        break;
      }
    }
  }

  // Cross-link site <-> warehouse
  if (matchedWarehouse && !matchedSite && matchedWarehouse.siteId) {
    matchedSite = activeSites.find((s) => s.id === matchedWarehouse!.siteId);
  }
  if (matchedSite && !matchedWarehouse) {
    matchedWarehouse =
      activeWarehouses.find((w) => w.id === matchedSite!.warehouseId) ||
      activeWarehouses.find((w) => w.siteId === matchedSite!.id);
  }

  return { matchedSite, matchedWarehouse };
}

export function extractCleanDocumentNumber(
  fullText: string,
  rawEik?: string,
  fileName?: string
): string | undefined {
  const eikDigits = (rawEik || '').replace(/\D/g, '');
  // Scrub EIK / BULSTAT / VAT / IBAN / Phone tokens so they are NEVER mistaken for an offer/invoice number
  const scrubbed = String(fullText || '')
    .replace(
      /(?:еик|булстат|ддс\s*(?:№|номер)?|идент\.?\s*№|vat(?:\s*no\.?)?|eik|iban|bic|тел\.?|телефон)\s*[:.#№/-]*\s*(?:BG\s*)?[A-Z0-9-]{6,26}/gi,
      ' '
    )
    .replace(/\bBG\d{9,10}\b/gi, ' ');

  const isInvalidDocCandidate = (cand: string): boolean => {
    const clean = cand.trim().replace(/[.,;:)(\]]+$/, '');
    if (clean.length < 3) return true;
    const onlyDigits = clean.replace(/\D/g, '');
    if (eikDigits && onlyDigits === eikDigits) return true;
    if (/^BG\d{9,10}$/i.test(clean)) return true;
    // Bare 9-digit numbers in BG documents are almost always EIK (tax invoices have 10 digits)
    if (/^\d{9}$/.test(clean)) return true;
    if (/^(?:еик|булстат|ддс|iban|eur|bgn|обект|склад|дата)$/i.test(clean)) return true;
    return false;
  };

  const patterns: RegExp[] = [
    /(?:оферта|фактура|договор|протокол|акт\s*19|стокова\s+разписка|разписка|invoice|offer)\s*(?:№|no\.?|номер|#|:)\s*([A-ZА-Я0-9][A-ZА-Я0-9/_-]{2,26})/i,
    /(?:№|no\.?)\s*((?:ОФ|OFR|OF|Ф|INV|ПОР|РД|ДОГ|АКТ|СР)[A-ZА-Я0-9/_-]{2,24})/i,
    /\b((?:ОФ|OFR|OF|Ф|INV|ПОР|РД|ДОГ|СР)-\d{2,4}-[A-ZА-Я0-9_-]{1,16})\b/i,
    /\b(\d{10})\b/,
  ];

  for (const rx of patterns) {
    const m = scrubbed.match(rx);
    if (m && m[1]) {
      const cand = m[1].trim().replace(/[.,;:)(\]]+$/, '');
      if (!isInvalidDocCandidate(cand)) return cand;
    }
  }

  if (fileName) {
    const base = fileName.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
    const codeInName = base.match(/\b((?:ОФ|OFR|OF|Ф|INV)-\d{2,4}-[A-Z0-9_-]+)\b/i);
    if (codeInName) return codeInName[1];
  }

  return undefined;
}

export function extractBusinessDataFromTableAndText(
  table: UniversalDocTable | undefined,
  fullText: string,
  allTables: UniversalDocTable[],
  ctx: UniversalCatalogContext = {},
  fileName?: string
): {
  meta: UniversalExtractedMeta;
  lines: UniversalExtractedLine[];
} {
  const materials = ctx.materials || [];
  const suppliers = ctx.suppliers || [];
  const subcontractors = ctx.subcontractors || [];
  const sites = ctx.sites || [];
  const warehouses = ctx.warehouses || [];

  const combinedSearchText = [fullText, fileName || ''].filter(Boolean).join('\n');
  const textLower = combinedSearchText.toLowerCase();
  const hasBgnWord = /\b(?:bgn|лв\.?|лева)\b/i.test(fullText);
  const hasEurWord = /(?:€|\beur\b|евро)/i.test(fullText);
  const currency: 'EUR' | 'BGN' = hasBgnWord && !hasEurWord ? 'BGN' : 'EUR';
  const convertedFromBgn = currency === 'BGN';

  const hasInclVat = /цени\s+с\s+(?:вкл\.?\s*)?ддс|единична\s+цена\s+с\s+ддс/i.test(fullText);
  const priceMode: 'excl_vat' | 'incl_vat' = hasInclVat ? 'incl_vat' : 'excl_vat';

  // Extract complete supplier requisites strictly isolated from BUYER ("АРТЕКС ИНЖЕНЕРИНГ" АД)
  const supReq = extractSupplierRequisitesFromText(
    fullText,
    allTables,
    ctx.companyProfile
  );

  // Fallback EIK only if not already resolved from supplier block (excluding buyer EIK)
  const fallbackEikMatch = !supReq.supplierEik
    ? fullText.match(/(?:еик|булстат|ддс\s*№?|vat|eik)\s*[:.#№-]?\s*((?:BG)?\d{9,13})/i) ||
      fullText.match(/\b(BG\d{9,10})\b/i)
    : null;
  const fallbackEikCandidate = fallbackEikMatch
    ? fallbackEikMatch[1].replace(/^BG/i, '').trim()
    : undefined;
  const buyerEikClean = (ctx.companyProfile?.eik || '121011576').replace(/\D/g, '');
  const rawEik =
    supReq.supplierEik ||
    (fallbackEikCandidate && fallbackEikCandidate !== buyerEikClean
      ? fallbackEikCandidate
      : undefined);

  // Extract Document Number safely (ignoring both supplier & buyer EIK)
  const docNumber = extractCleanDocumentNumber(
    fullText.replace(new RegExp(`\\b(?:BG)?${buyerEikClean}\\b`, 'gi'), ' '),
    rawEik,
    fileName
  );

  // Extract Dates
  const dateLabelMatch = fullText.match(
    /(?:дата|издадена\s+на|date)\s*[:.-]?\s*(\d{1,2}[./-]\d{1,2}[./-]20\d{2}|20\d{2}-\d{2}-\d{2})/i
  );
  const anyDateMatch = fullText.match(
    /\b(\d{1,2}[./-]\d{1,2}[./-]20\d{2}|20\d{2}-\d{2}-\d{2})\b/
  );
  const docDate = normalizeDateIso(dateLabelMatch?.[1] || anyDateMatch?.[1] || '');

  const validMatch = fullText.match(
    /(?:валидност|валидна\s+до|срок\s+на\s+офертата|valid\s+until)\s*[:.-]?\s*(\d{1,2}[./-]\d{1,2}[./-]20\d{2}|20\d{2}-\d{2}-\d{2})/i
  );
  const validUntil = validMatch ? normalizeDateIso(validMatch[1]) : undefined;

  // Match supplier or subcontractor (including Latin transliteration hints in filenames like MetalInvest / MonolitStroy)
  let matchedSup = rawEik
    ? suppliers.find((s) => s.eik.replace(/\D/g, '') === rawEik)
    : undefined;
  if (!matchedSup && !rawEik) {
    matchedSup = suppliers.find((s) => {
      const sLow = s.name.toLowerCase();
      const sStem = sLow.replace(/\b(?:еоод|оод|ад|еад)\b/gi, '').trim();
      return (
        textLower.includes(sLow) ||
        (sStem.length >= 5 && textLower.includes(sStem)) ||
        (sLow.includes('метал инвест') && /metal\s*invest/i.test(combinedSearchText))
      );
    });
  }
  let matchedSub = rawEik
    ? subcontractors.find((s) => s.eik.replace(/\D/g, '') === rawEik)
    : undefined;
  if (!matchedSub && !rawEik) {
    matchedSub = subcontractors.find((s) => {
      const sLow = s.name.toLowerCase();
      const sStem = sLow.replace(/\b(?:еоод|оод|ад|еад)\b/gi, '').trim();
      return (
        textLower.includes(sLow) ||
        (sStem.length >= 5 && textLower.includes(sStem)) ||
        (sLow.includes('монолит') && /monolit/i.test(combinedSearchText))
      );
    });
  }

  const supplierName =
    matchedSup?.name ||
    matchedSub?.name ||
    supReq.supplierName;
  const supplierEik = rawEik || matchedSup?.eik || matchedSub?.eik;

  // Match Site & Warehouse (OBJ-003, Авигея, WH-003, etc.)
  const { matchedSite, matchedWarehouse } = resolveSiteAndWarehouseFromText(
    combinedSearchText,
    sites,
    warehouses
  );

  // Extract Vehicle Plate & Batch No
  const plateMatch = fullText.match(
    /\b((?:CB|CA|PB|TX|PA|PK|KH|EH|OB|PP|CC|CH|CM|CO|CT|EB|B|A|C|E|H|K|M|P|T|X|Y)\s*\d{4}\s*[A-ZА-Я]{1,2})\b/
  );
  const plateNumber = plateMatch ? plateMatch[1].replace(/\s+/g, ' ').trim() : undefined;

  const batchMatch = fullText.match(/(?:партида|шаржа|лот|batch|lot)\s*[:#№-]?\s*([A-ZА-Я0-9-]{3,20})/i);
  const batchNo = batchMatch ? batchMatch[1].trim() : undefined;

  // Terms: delivery days, payment terms, incoterms, advance, retention
  const delivDaysMatch = fullText.match(
    /(?:срок\s+на\s+доставка|доставка\s+до)\s*[:.-]?\s*(\d{1,3})\s*(?:работни\s+)?дни/i
  );
  const payDaysMatch = fullText.match(
    /(?:отложено\s+плащане|плащане\s+до|срок\s+на\s+плащане)\s*[:.-]?\s*(\d{1,3})\s*дни/i
  );
  const incotermsMatch = fullText.match(/\b(DDP[^,\n;|]{0,25}|EXW[^,\n;|]{0,25}|FCA[^,\n;|]{0,25}|Франко[^,\n;|]{0,25})\b/i);
  const advanceMatch = fullText.match(/аванс(?:ово\s+плащане)?\s*[:.-]?\s*(\d{1,2}(?:[.,]\d+)?)\s*%/i);
  const retentionMatch = fullText.match(
    /(?:гаранционна\s+удръжка|удръжка\s+гаранция|retention)\s*[:.-]?\s*(\d{1,2}(?:[.,]\d+)?)\s*%/i
  );

  let netAmount: number | undefined;
  let vatAmount: number | undefined;
  let grossAmount: number | undefined;

  const netMatch = fullText.match(
    /(?:данъчна\s+основа|сума\s+без\s+ддс|\bдо\b)\s*[:=-]?\s*(-?\d[\d\s.,]*)/i
  );
  if (netMatch) netAmount = parseFlexibleNumber(netMatch[1]);
  const vatMatch = fullText.match(
    /(?:начислен\s+ддс|ддс\s*20\s*%|сума\s+ддс)\s*[:=-]?\s*(-?\d[\d\s.,]*)/i
  );
  if (vatMatch) vatAmount = parseFlexibleNumber(vatMatch[1]);
  const grossMatch = fullText.match(
    /(?:сума\s+за\s+плащане|общо\s+с\s+ддс|всичко\s+с\s+ддс|обща\s+сума\s+с\s+ддс)\s*[:=-]?\s*(-?\d[\d\s.,]*)/i
  );
  if (grossMatch) grossAmount = parseFlexibleNumber(grossMatch[1]);

  // Extract Line Items from candidate tables
  const candidateTables =
    allTables.length > 0 ? allTables : table ? [table] : [];

  const extractedLines: UniversalExtractedLine[] = [];

  for (const tbl of candidateTables) {
    if (!tbl.headers.length || !tbl.rows.length) continue;
    const hLow = tbl.headers.map((h) => h.toLowerCase().trim());

    const findCol = (patterns: RegExp[], exclude?: RegExp): number =>
      hLow.findIndex(
        (h) =>
          patterns.some((rx) => rx.test(h)) && (!exclude || !exclude.test(h))
      );

    const codeCol = findCol([/(?:^|[\s.,/-])код(?:$|[\s.,/-])/, /sku/, /шифър/, /каталож/, /арт\.\s*№/]);
    const wbsCol = findCol([/wbs/, /етап/]);
    const levelCol = findCol([/ниво/, /кота/, /етаж/]);
    const discCol = findCol([/част/, /специалност/, /дисциплина/]);
    let descCol = findCol(
      [
        /наименование/,
        /описание/,
        /артикул/,
        /материал/,
        /стока/,
        /смр/,
        /видове\s+работи/,
        /услуга/,
        /позиция/,
        /name/,
        /description/,
        /item/,
      ],
      /код|мярка|цена|сума/
    );
    const unitCol = findCol([/мярка/, /м\.?\s*ед/, /мед/, /^ед\.?$/, /мерна/, /unit/, /uom/]);
    const qtyCol = findCol([
      /количество/,
      /к-во/,
      /^кол\.?$/,
      /обем/,
      /прието/,
      /изпълнено/,
      /поръчано/,
      /qty/,
      /quantity/,
    ]);
    const priceCol = findCol(
      [/ед\.?\s*цена/, /единична/, /офертна\s*цена/, /цена/, /unit\s*price/, /price/],
      /общо|сума|стойност/
    );
    const totalCol = findCol([/стойност/, /сума/, /общо/, /total/, /amount/], /ед\.?\s*цена/);

    if (descCol < 0) {
      // Pick first non-numeric text column that isn't code/unit
      descCol = tbl.headers.findIndex((_, idx) => {
        if (idx === codeCol || idx === unitCol || idx === qtyCol || idx === priceCol || idx === totalCol) {
          return false;
        }
        return tbl.rows.some((r) => (r[idx] || '').trim().length >= 3 && !looksLikeNumericString(r[idx] || ''));
      });
    }
    if (descCol < 0) continue;

    for (let rIdx = 0; rIdx < tbl.rows.length; rIdx++) {
      const row = tbl.rows[rIdx];
      const rawCode = codeCol >= 0 ? (row[codeCol] || '').trim() : '';
      const rawDesc = (row[descCol] || '').trim();
      const combinedLabel = [rawCode, rawDesc].filter(Boolean).join(' ').trim();
      if (!combinedLabel) continue;

      // Harvest footer/summary rows into metadata instead of line items
      if (SUMMARY_ROW_REGEX.test(rawDesc) || SUMMARY_ROW_REGEX.test(rawCode)) {
        const nums = row.map((c) => parseFlexibleNumber(c)).filter((n) => n > 0);
        const lastNum = nums[nums.length - 1];
        if (lastNum) {
          if (/(?:данъчна\s+основа|без\s+ддс|(?:^|\s)до(?:$|\s|:)|subtotal)/i.test(combinedLabel)) {
            netAmount = netAmount ?? lastNum;
          } else if (/(?:^ддс|начислен\s+ддс|\bvat\b)/i.test(combinedLabel)) {
            vatAmount = vatAmount ?? lastNum;
          } else if (/(?:с\s+ддс|за\s+плащане|grand\s+total)/i.test(combinedLabel)) {
            grossAmount = grossAmount ?? lastNum;
          } else if (/удръжка|retention/i.test(combinedLabel) && lastNum <= 30) {
            // Percentage retention row
          } else if (netAmount === undefined) {
            netAmount = lastNum;
          }
        }
        continue;
      }

      const rawUnit = unitCol >= 0 && row[unitCol]?.trim() ? row[unitCol].trim() : '';
      const qtyVal = qtyCol >= 0 ? parseFlexibleNumber(row[qtyCol]) : 0;
      const rawPriceVal = priceCol >= 0 ? parseFlexibleNumber(row[priceCol]) : 0;
      const rawTotalVal = totalCol >= 0 ? parseFlexibleNumber(row[totalCol]) : 0;

      // Skip pure section headers that have neither code, qty, price, nor total
      if (qtyVal <= 0 && rawPriceVal <= 0 && rawTotalVal <= 0 && !rawCode) {
        continue;
      }

      const effectiveQty = qtyVal > 0 ? qtyVal : 1;
      const origUnitPrice =
        rawPriceVal > 0
          ? rawPriceVal
          : rawTotalVal > 0 && effectiveQty > 0
            ? round4(rawTotalVal / effectiveQty)
            : 0;

      const matchRes =
        materials.length > 0
          ? matchOfferLineToCatalog(
              rawDesc || rawCode,
              {
                materials,
                kssMappingRules: ctx.kssMappingRules,
              },
              rawCode || undefined
            )
          : { confidence: 0 };

      const unitPriceEur =
        origUnitPrice > 0
          ? convertedFromBgn
            ? round4(origUnitPrice / BGN_TO_EUR_RATE)
            : round4(origUnitPrice)
          : matchRes.material?.unitPriceEur ?? 0;

      const lineTotalEur =
        rawTotalVal > 0
          ? convertedFromBgn
            ? round2(rawTotalVal / BGN_TO_EUR_RATE)
            : round2(rawTotalVal)
          : round2(effectiveQty * unitPriceEur);

      extractedLines.push({
        rowNo: extractedLines.length + 1,
        rawCode: rawCode || undefined,
        rawDescription: rawDesc || rawCode,
        unit: rawUnit || matchRes.material?.unit || 'бр.',
        quantity: Number(effectiveQty.toFixed(3)),
        unitPriceEur: round2(unitPriceEur),
        originalUnitPrice: round2(origUnitPrice || unitPriceEur),
        originalCurrency: currency,
        lineTotalEur,
        wbsCode: wbsCol >= 0 && row[wbsCol]?.trim() ? row[wbsCol].trim() : undefined,
        levelLabel: levelCol >= 0 && row[levelCol]?.trim() ? row[levelCol].trim() : undefined,
        discipline: discCol >= 0 && row[discCol]?.trim() ? row[discCol].trim() : undefined,
        matchedMaterialId: matchRes.material?.id,
        matchedMaterialCode: matchRes.material?.code,
        matchedMaterialName: matchRes.material?.name,
        matchConfidence: matchRes.confidence,
      });
    }

    if (extractedLines.length > 0) break;
  }

  // Fallback for plain text / delimited paragraphs when no structured table yielded lines
  if (extractedLines.length === 0 && fullText.trim().length > 0) {
    const rawLines = fullText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 4 && /[;|\t]/.test(l));
    if (rawLines.length >= 1) {
      const matrix = parseCsvMatrix(rawLines.join('\n'));
      if (matrix.length >= 2) {
        const fallbackTbl = buildTableFromMatrix(matrix);
        const sub = extractBusinessDataFromTableAndText(
          fallbackTbl,
          '',
          [fallbackTbl],
          ctx
        );
        extractedLines.push(...sub.lines);
      }
    }
  }

  if (netAmount === undefined && extractedLines.length > 0) {
    const sumLines = round2(extractedLines.reduce((s, l) => s + l.lineTotalEur, 0));
    if (sumLines > 0) {
      if (priceMode === 'incl_vat') {
        grossAmount = grossAmount ?? sumLines;
        netAmount = round2(sumLines / 1.2);
        vatAmount = round2(sumLines - netAmount);
      } else {
        netAmount = sumLines;
        if (vatAmount !== undefined && grossAmount === undefined) {
          grossAmount = round2(netAmount + vatAmount);
        }
      }
    }
  }

  if (convertedFromBgn) {
    if (netAmount !== undefined) netAmount = round2(netAmount / BGN_TO_EUR_RATE);
    if (vatAmount !== undefined) vatAmount = round2(vatAmount / BGN_TO_EUR_RATE);
    if (grossAmount !== undefined) grossAmount = round2(grossAmount / BGN_TO_EUR_RATE);
  }

  return {
    meta: {
      docNumber,
      docDate,
      validUntil,
      supplierName,
      supplierEik,
      supplierVatNumber:
        matchedSup?.vatNumber ||
        matchedSub?.vatNumber ||
        supReq.supplierVatNumber,
      supplierAddress:
        matchedSup?.registeredAddress ||
        matchedSub?.registeredAddress ||
        supReq.supplierAddress,
      supplierMol:
        matchedSup?.molName ||
        matchedSub?.molName ||
        supReq.supplierMol,
      supplierPhone:
        matchedSup?.phone ||
        matchedSub?.phone ||
        supReq.supplierPhone,
      supplierEmail:
        matchedSup?.email ||
        supReq.supplierEmail,
      supplierBankName:
        matchedSup?.bankName ||
        matchedSub?.bankName ||
        supReq.supplierBankName,
      supplierIban:
        matchedSup?.iban ||
        matchedSub?.iban ||
        supReq.supplierIban,
      supplierBic:
        matchedSup?.bic ||
        matchedSub?.bic ||
        supReq.supplierBic,
      matchedSupplierId: matchedSup?.id,
      matchedSubcontractorId: matchedSub?.id,
      siteCode: matchedSite?.code,
      matchedSiteId: matchedSite?.id,
      warehouseCode: matchedWarehouse?.code,
      matchedWarehouseId: matchedWarehouse?.id,
      plateNumber,
      batchNo,
      currency,
      convertedFromBgn,
      priceMode,
      netAmount,
      vatAmount,
      grossAmount,
      deliveryDays: delivDaysMatch ? Number(delivDaysMatch[1]) : undefined,
      paymentTerms: payDaysMatch ? `Отложено ${payDaysMatch[1]} дни` : undefined,
      paymentTermsDays: payDaysMatch ? Number(payDaysMatch[1]) : undefined,
      incoterms: incotermsMatch ? incotermsMatch[1].trim() : undefined,
      advancePct: advanceMatch ? parseFlexibleNumber(advanceMatch[1]) : undefined,
      retentionPct: retentionMatch ? parseFlexibleNumber(retentionMatch[1]) : undefined,
    },
    lines: extractedLines,
  };
}

/* ============================================================================
 * MAIN ENTRY POINTS: READ ANY FILE / BYTES & SWITCH EXCEL SHEETS
 * ========================================================================== */
export function parseUniversalDocumentBytes(opts: {
  bytes: Uint8Array;
  fileName: string;
  mimeType?: string;
  sheetIndex?: number;
  catalogContext?: UniversalCatalogContext;
}): UniversalParsedDocument {
  const { bytes, fileName, mimeType = '', sheetIndex = 0, catalogContext = {} } = opts;
  const format = detectDocumentFormat(fileName, mimeType, bytes);

  if (format === 'excel') {
    const wb = XLSX.read(bytes, {
      type: 'array',
      cellFormula: true,
      cellDates: true,
      cellNF: false,
    });
    const sheets: UniversalParsedSheet[] = wb.SheetNames.map((sheetName, idx) => {
      const ws = wb.Sheets[sheetName];
      evaluateWorksheetFormulas(ws);
      const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        raw: true,
        defval: '',
      });
      const strMatrix: string[][] = rawMatrix.map((row) =>
        (Array.isArray(row) ? row : []).map((cell) => {
          if (cell instanceof Date) return cell.toISOString().slice(0, 10);
          if (typeof cell === 'number') {
            return Number.isInteger(cell) ? String(cell) : String(round4(cell));
          }
          return String(cell ?? '').trim();
        })
      );
      const tbl = buildTableFromMatrix(strMatrix, sheetName);
      return {
        ...tbl,
        name: sheetName,
        index: idx,
      };
    });

    const safeIdx = Math.min(Math.max(0, sheetIndex), Math.max(0, sheets.length - 1));
    const activeSheet = sheets[safeIdx];
    const sheetMarkdown = activeSheet ? tableToMarkdown(activeSheet) : '';
    const allSheetPreHeaderText = (() => {
      if (!wb.SheetNames[safeIdx]) return sheetMarkdown;
      const ws = wb.Sheets[wb.SheetNames[safeIdx]];
      const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
      const topLines = rawMatrix
        .slice(0, 12)
        .map((r) => (Array.isArray(r) ? r.filter(Boolean).join(' ') : ''))
        .filter(Boolean)
        .join('\n');
      return `${topLines}\n\n${sheetMarkdown}`.trim();
    })();

    const extracted = extractBusinessDataFromTableAndText(
      activeSheet,
      allSheetPreHeaderText,
      activeSheet ? [activeSheet] : [],
      catalogContext,
      fileName
    );

    return {
      fileName,
      mimeType:
        mimeType ||
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: bytes.length,
      format: 'excel',
      activeSheetIndex: safeIdx,
      sheets,
      paragraphs: [],
      tables: activeSheet ? [activeSheet] : [],
      previewTable: activeSheet,
      rawObjects: activeSheet?.rawObjects || [],
      extractedText: allSheetPreHeaderText,
      extractedMeta: extracted.meta,
      extractedLines: extracted.lines,
    };
  }

  if (format === 'csv') {
    const text = decodeTextBytes(bytes);
    const explicitDelim = fileName.toLowerCase().endsWith('.tsv') ? '\t' : undefined;
    const matrix = parseCsvMatrix(text, explicitDelim);
    const tbl = buildTableFromMatrix(matrix, fileName);
    const sheet: UniversalParsedSheet = {
      ...tbl,
      name: 'CSV Данни',
      index: 0,
    };
    const md = `${text.split(/\r?\n/).slice(0, 8).join('\n')}\n\n${tableToMarkdown(tbl)}`.trim();
    const extracted = extractBusinessDataFromTableAndText(
      tbl,
      text,
      [tbl],
      catalogContext,
      fileName
    );

    return {
      fileName,
      mimeType: mimeType || 'text/csv',
      sizeBytes: bytes.length,
      format: 'csv',
      activeSheetIndex: 0,
      sheets: [sheet],
      paragraphs: [],
      tables: [tbl],
      previewTable: tbl,
      rawObjects: tbl.rawObjects,
      extractedText: md,
      extractedMeta: extracted.meta,
      extractedLines: extracted.lines,
    };
  }

  if (format === 'docx') {
    const docx = parseDocxBytes(bytes);
    const bestTable =
      docx.tables.reduce<UniversalDocTable | undefined>((best, cur) => {
        if (!best) return cur;
        return cur.rows.length * Math.max(1, cur.headers.length) >
          best.rows.length * Math.max(1, best.headers.length)
          ? cur
          : best;
      }, undefined) || docx.tables[0];

    const extracted = extractBusinessDataFromTableAndText(
      bestTable,
      docx.extractedText,
      docx.tables,
      catalogContext,
      fileName
    );

    return {
      fileName,
      mimeType:
        mimeType ||
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: bytes.length,
      format: 'docx',
      activeSheetIndex: 0,
      sheets: docx.tables.map((t, idx) => ({
        ...t,
        name: t.title || `Таблица ${idx + 1}`,
        index: idx,
      })),
      paragraphs: docx.paragraphs,
      tables: docx.tables,
      previewTable: bestTable,
      rawObjects: bestTable?.rawObjects || [],
      extractedText: docx.extractedText,
      extractedMeta: extracted.meta,
      extractedLines: extracted.lines,
    };
  }

  if (format === 'rtf' || format === 'txt') {
    const text = format === 'rtf' ? parseRtfText(bytes) : decodeTextBytes(bytes);
    const paragraphs = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const delimitedLines = paragraphs.filter((l) => /[;\t|]/.test(l));
    const tbl =
      delimitedLines.length >= 2
        ? buildTableFromMatrix(parseCsvMatrix(delimitedLines.join('\n')), fileName)
        : undefined;
    const extracted = extractBusinessDataFromTableAndText(
      tbl,
      text,
      tbl ? [tbl] : [],
      catalogContext,
      fileName
    );

    return {
      fileName,
      mimeType: mimeType || 'text/plain',
      sizeBytes: bytes.length,
      format,
      activeSheetIndex: 0,
      sheets: tbl ? [{ ...tbl, name: 'Текст таблица', index: 0 }] : [],
      paragraphs,
      tables: tbl ? [tbl] : [],
      previewTable: tbl,
      rawObjects: tbl?.rawObjects || [],
      extractedText: text,
      extractedMeta: extracted.meta,
      extractedLines: extracted.lines,
    };
  }

  // PDF or Image — visual preview + Gemini Vision ready (with filename hint matching for site/warehouse/supplier)
  const hintExtracted = extractBusinessDataFromTableAndText(
    undefined,
    '',
    [],
    catalogContext,
    fileName
  );
  return {
    fileName,
    mimeType: mimeType || (format === 'pdf' ? 'application/pdf' : 'image/jpeg'),
    sizeBytes: bytes.length,
    format,
    activeSheetIndex: 0,
    sheets: [],
    paragraphs: [],
    tables: [],
    rawObjects: [],
    extractedText: '',
    extractedMeta: hintExtracted.meta,
    extractedLines: [],
  };
}

export async function readUniversalBusinessDocument(
  file: File | Blob,
  opts: {
    fileName?: string;
    sheetIndex?: number;
    catalogContext?: UniversalCatalogContext;
  } = {}
): Promise<UniversalParsedDocument> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const resolvedName =
    opts.fileName || ('name' in file && typeof file.name === 'string' ? file.name : 'document');
  return parseUniversalDocumentBytes({
    bytes,
    fileName: resolvedName,
    mimeType: file.type || '',
    sheetIndex: opts.sheetIndex ?? 0,
    catalogContext: opts.catalogContext,
  });
}

export function selectSheetFromParsedDoc(
  doc: UniversalParsedDocument,
  sheetIndex: number,
  catalogContext: UniversalCatalogContext = {}
): UniversalParsedDocument {
  if (!doc.sheets.length) return doc;
  const safeIdx = Math.min(Math.max(0, sheetIndex), doc.sheets.length - 1);
  const sheet = doc.sheets[safeIdx];
  const md = tableToMarkdown(sheet);
  const extracted = extractBusinessDataFromTableAndText(
    sheet,
    md,
    [sheet],
    catalogContext
  );
  return {
    ...doc,
    activeSheetIndex: safeIdx,
    tables: [sheet],
    previewTable: sheet,
    rawObjects: sheet.rawObjects,
    extractedText: md,
    extractedMeta: {
      ...doc.extractedMeta,
      ...extracted.meta,
      docNumber: doc.extractedMeta.docNumber || extracted.meta.docNumber,
      supplierName: doc.extractedMeta.supplierName || extracted.meta.supplierName,
      matchedSupplierId:
        doc.extractedMeta.matchedSupplierId || extracted.meta.matchedSupplierId,
    },
    extractedLines: extracted.lines,
  };
}

/* ============================================================================
 * SMART BULGARIAN BULK IMPORT MAPPER & ACT 19 META EXTRACTOR
 * ========================================================================== */
export type BulkImportTarget = 'materials' | 'suppliers' | 'kss' | 'sites' | 'schedule';

export interface MappedBulkMaterialRow {
  code: string;
  name: string;
  category: MaterialCategory;
  categoryRaw: string;
  unit: string;
  packagingLabel?: string;
  unitPriceEur: number;
  minStockAlert: number;
  buyerRoleOwner: string;
}

export interface MappedBulkSupplierRow {
  code?: string;
  name: string;
  eik: string;
  vatNumber?: string;
  molName?: string;
  category: string;
  contactName: string;
  phone: string;
  email: string;
  iban?: string;
  bankName?: string;
  address?: string;
  paymentTermsDays: number;
}

export interface MappedBulkSiteBalanceRow {
  siteCodeOrId: string;
  siteName?: string;
  address?: string;
  budgetEur?: number;
  warehouseCodeOrId?: string;
  materialCodeOrName?: string;
  openingQty: number;
}

export interface BulkImportAnalysis {
  target: BulkImportTarget;
  resolvedSiteId?: string;
  materials: MappedBulkMaterialRow[];
  suppliers: MappedBulkSupplierRow[];
  kssRows: RawKssInputRow[];
  siteBalances: MappedBulkSiteBalanceRow[];
  scheduleRows: ScheduleImportRowInput[];
  previewHeaders: string[];
  previewRows: string[][];
  validCount: number;
  skippedCount: number;
  skipReasonSummary?: string;
}

function normColKey(key: string): string {
  return String(key || '')
    .toLowerCase()
    .replace(/\u00a0/g, ' ')
    .replace(/[()[\].,:;€/_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickRowField(
  row: Record<string, unknown>,
  matchers: Array<(normKey: string, rawKey: string) => boolean>
): string {
  const entries = Object.entries(row);
  for (const matcher of matchers) {
    for (const [rawKey, val] of entries) {
      const nk = normColKey(rawKey);
      if (!nk) continue;
      if (matcher(nk, rawKey)) {
        const s = String(val ?? '').trim();
        if (s !== '') return s;
      }
    }
  }
  return '';
}

function isSummaryOrEmptyRow(row: Record<string, unknown>): boolean {
  const vals = Object.values(row)
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  if (vals.length === 0) return true;
  const first = vals[0];
  return /^(общо|обща сума|всичко|сума без ддс|ддс|контролни суми|тотал|total)\b/iu.test(first);
}

export function normalizeMaterialCategoryBg(raw?: string): MaterialCategory {
  const s = (raw || '').toLowerCase().trim();
  if (
    s === 'rebar' ||
    s === 'concrete' ||
    s === 'cables' ||
    s === 'fasteners' ||
    s === 'formwork' ||
    s === 'dma_item' ||
    s === 'materials'
  ) {
    return s;
  }
  if (/арматур|стоман|заготовк|мреж/.test(s)) return 'rebar';
  if (/бетон|разтвор|замазк|цимент/.test(s)) return 'concrete';
  if (/електро|кабел|осветлен|табл|проводник|ел\b/.test(s)) return 'cables';
  if (/крепеж|анкер|болт|винт|дюбел|шпилк/.test(s)) return 'fasteners';
  if (/кофраж|скеле|подпор|трегер|шперплат/.test(s)) return 'formwork';
  if (/дма|машин|инструмент|генератор|резач|къртач/.test(s)) return 'dma_item';
  return 'materials';
}

export function inferBulkTargetFromSheetName(
  sheetName: string,
  headers: string[] = []
): BulkImportTarget | null {
  const s = (sheetName || '').toLowerCase();
  const h = headers.map((x) => normColKey(x)).join(' | ');
  if (/номенклатур|материал|каталог|артикул/.test(s)) return 'materials';
  if (/ксс|лимит/.test(s)) return 'kss';
  if (/доставчиц|контрагент/.test(s)) return 'suppliers';
  if (/обект|салд|наличност/.test(s)) return 'sites';
  if (/график|ms project|етап/.test(s)) return 'schedule';

  if (h.includes('ксс код') || h.includes('лимит по ксс') || h.includes('количество ксс')) {
    return 'kss';
  }
  if (h.includes('отговорен баер') || h.includes('мин наличност') || h.includes('разфасовка')) {
    return 'materials';
  }
  if (h.includes('еик') || h.includes('булстат')) return 'suppliers';
  if (h.includes('начално салдо') || h.includes('openingqty')) return 'sites';
  return null;
}

export function analyzeBulkImportRows(
  target: BulkImportTarget,
  rawRows: Array<Record<string, unknown>>,
  opts: {
    sites?: ErpSite[];
    warehouses?: ErpWarehouse[];
    defaultSiteId?: string;
    fileName?: string;
    sheetTitle?: string;
  } = {}
): BulkImportAnalysis {
  const sites = opts.sites || [];
  const warehouses = opts.warehouses || [];
  const nonEmptyRows = rawRows.filter((r) => !isSummaryOrEmptyRow(r));

  // Resolve site hint from sheet title, fileName, or explicit "Обект" column in rows
  let siteSignal = `${opts.sheetTitle || ''} ${opts.fileName || ''}`;
  for (const r of nonEmptyRows.slice(0, 10)) {
    const rowSite = pickRowField(r, [
      (nk) => nk === 'обект' || nk === 'код обект' || nk === 'site' || nk === 'sitecode' || nk === 'siteid',
    ]);
    if (rowSite) {
      siteSignal = `${rowSite} ${siteSignal}`;
      break;
    }
  }
  const detectedSite = resolveSiteAndWarehouseFromText(siteSignal, sites, warehouses);
  const resolvedSiteId =
    detectedSite.matchedSite?.id ||
    (opts.defaultSiteId && opts.defaultSiteId !== 'all' && opts.defaultSiteId !== 'WH-CS'
      ? opts.defaultSiteId
      : sites.find((s) => !s.archived)?.id);

  if (target === 'materials') {
    const materials: MappedBulkMaterialRow[] = [];
    let skippedCount = 0;
    const reasons = new Set<string>();

    for (const r of nonEmptyRows) {
      const rawCode = pickRowField(r, [
        (nk) =>
          nk === 'код' ||
          nk === 'код артикул' ||
          nk === 'код на артикул' ||
          nk === 'код материал' ||
          nk === 'каталожен код' ||
          nk === 'каталожен номер' ||
          nk === 'шифър' ||
          nk === 'sku' ||
          nk === 'sku код' ||
          nk === 'code' ||
          nk === 'materialcode',
      ]);
      const name = pickRowField(r, [
        (nk) =>
          nk === 'наименование' ||
          nk === 'наименование на артикул' ||
          nk === 'материал' ||
          nk === 'артикул' ||
          nk === 'описание' ||
          nk === 'стока' ||
          nk === 'name' ||
          nk === 'description',
      ]);
      if (!rawCode || !name) {
        skippedCount += 1;
        reasons.add(!rawCode && !name ? 'липсват Код и Наименование' : !rawCode ? 'липсва Код' : 'липсва Наименование');
        continue;
      }
      const categoryRaw = pickRowField(r, [
        (nk) => nk === 'категория' || nk === 'група' || nk === 'стокова група' || nk === 'category',
      ]);
      const unit =
        pickRowField(r, [
          (nk) =>
            nk === 'основна мярка' ||
            nk === 'мярка' ||
            nk === 'м ед' ||
            nk === 'ед' ||
            nk === 'мерна единица' ||
            nk === 'unit',
        ]) || 'бр.';
      const packagingLabel =
        pickRowField(r, [
          (nk) =>
            nk.includes('опаковка') ||
            nk.includes('разфасовка') ||
            nk === 'packaginglabel' ||
            nk === 'packaging' ||
            nk === 'pack',
        ]) || undefined;
      const priceStr = pickRowField(r, [
        (nk) =>
          nk.includes('базова цена') ||
          nk.includes('ед цена') ||
          nk.includes('единична цена') ||
          nk === 'цена' ||
          nk === 'unitpriceeur' ||
          nk === 'price',
      ]);
      const minStockStr = pickRowField(r, [
        (nk) =>
          nk.includes('мин наличност') ||
          nk.includes('минимална наличност') ||
          nk.includes('мин запас') ||
          nk === 'мин праг' ||
          nk === 'minstockalert',
      ]);
      const buyerRoleOwner =
        pickRowField(r, [
          (nk) =>
            nk.includes('отговорен баер') ||
            nk === 'баер' ||
            nk === 'отговорник' ||
            nk === 'ресор' ||
            nk === 'buyerroleowner',
        ]) || 'Баер в ПТО';

      const parsedPrice = priceStr ? parseFlexibleNumber(priceStr) : 0;
      const parsedMin = minStockStr ? parseFlexibleNumber(minStockStr) : 10;

      materials.push({
        code: normalizeSkuCode(rawCode) || rawCode.toUpperCase(),
        name,
        category: normalizeMaterialCategoryBg(categoryRaw || name),
        categoryRaw: categoryRaw || 'Строителни материали',
        unit,
        packagingLabel,
        unitPriceEur: parsedPrice > 0 ? round2(parsedPrice) : 1,
        minStockAlert: parsedMin >= 0 ? round2(parsedMin) : 10,
        buyerRoleOwner,
      });
    }

    return {
      target,
      resolvedSiteId,
      materials,
      suppliers: [],
      kssRows: [],
      siteBalances: [],
      scheduleRows: [],
      previewHeaders: ['Код', 'Наименование', 'Категория', 'Мярка', 'Опаковка', 'Базова цена €', 'Мин. ЦС', 'Отговорен Баер'],
      previewRows: materials.slice(0, 20).map((m) => [
        m.code,
        m.name,
        m.categoryRaw,
        m.unit,
        m.packagingLabel || '—',
        m.unitPriceEur.toFixed(2),
        String(m.minStockAlert),
        m.buyerRoleOwner,
      ]),
      validCount: materials.length,
      skippedCount,
      skipReasonSummary: reasons.size ? Array.from(reasons).join('; ') : undefined,
    };
  }

  if (target === 'suppliers') {
    const suppliers: MappedBulkSupplierRow[] = [];
    let skippedCount = 0;
    const reasons = new Set<string>();

    for (const r of nonEmptyRows) {
      const code =
        pickRowField(r, [(nk) => nk === 'код' || nk === 'код доставчик' || nk === 'code']) || undefined;
      const name = pickRowField(r, [
        (nk) =>
          nk === 'наименование' ||
          nk === 'доставчик' ||
          nk === 'фирма' ||
          nk === 'контрагент' ||
          nk === 'име' ||
          nk === 'name',
      ]);
      const rawEik = pickRowField(r, [
        (nk) => nk.includes('еик') || nk.includes('булстат') || nk === 'eik',
      ]);
      const cleanEik = rawEik.replace(/^BG/i, '').replace(/\D+/g, '');
      if (!name || !cleanEik) {
        skippedCount += 1;
        reasons.add(!name ? 'липсва Наименование на доставчик' : 'липсва валиден ЕИК');
        continue;
      }
      const vatNumber =
        pickRowField(r, [(nk) => nk.includes('ддс') || nk.includes('зддс') || nk === 'vatnumber']) ||
        `BG${cleanEik}`;
      const molName =
        pickRowField(r, [(nk) => nk === 'мол' || nk === 'управител' || nk === 'molname']) || undefined;
      const category =
        pickRowField(r, [(nk) => nk === 'категория' || nk === 'група' || nk === 'category']) ||
        'Строителни материали';
      const contactName =
        pickRowField(r, [
          (nk) => nk.includes('контакт') || nk.includes('лице') || nk === 'contactname',
        ]) ||
        molName ||
        'Търговски отдел';
      const phone =
        pickRowField(r, [(nk) => nk.includes('телефон') || nk === 'тел' || nk === 'phone']) ||
        '+359 2 000 000';
      const email =
        pickRowField(r, [
          (nk) => nk.includes('имейл') || nk.includes('поща') || nk.includes('email') || nk === 'mail',
        ]) || 'office@supplier.bg';
      const iban =
        pickRowField(r, [(nk) => nk === 'iban' || nk.includes('банкова сметка')]) || undefined;
      const bankName =
        pickRowField(r, [(nk) => nk === 'банка' || nk === 'bankname']) || undefined;
      const address =
        pickRowField(r, [(nk) => nk.includes('адрес') || nk.includes('седалище') || nk === 'address']) ||
        undefined;
      const termsStr = pickRowField(r, [
        (nk) => nk.includes('отложено') || nk.includes('срок') || nk.includes('дни') || nk === 'paymenttermsdays',
      ]);
      const terms = termsStr ? Math.max(0, Math.round(parseFlexibleNumber(termsStr))) : 30;

      suppliers.push({
        code,
        name,
        eik: cleanEik,
        vatNumber,
        molName,
        category,
        contactName,
        phone,
        email,
        iban,
        bankName,
        address,
        paymentTermsDays: terms,
      });
    }

    return {
      target,
      resolvedSiteId,
      materials: [],
      suppliers,
      kssRows: [],
      siteBalances: [],
      scheduleRows: [],
      previewHeaders: ['Наименование', 'ЕИК', 'ДДС №', 'Категория', 'Контакт / МОЛ', 'Телефон', 'Срок (дни)'],
      previewRows: suppliers.slice(0, 20).map((s) => [
        s.name,
        s.eik,
        s.vatNumber || `BG${s.eik}`,
        s.category,
        s.contactName,
        s.phone,
        String(s.paymentTermsDays),
      ]),
      validCount: suppliers.length,
      skippedCount,
      skipReasonSummary: reasons.size ? Array.from(reasons).join('; ') : undefined,
    };
  }

  if (target === 'kss') {
    const kssRows: RawKssInputRow[] = [];
    let skippedCount = 0;
    const reasons = new Set<string>();

    nonEmptyRows.forEach((r, idx) => {
      const wbsCode =
        pickRowField(r, [
          (nk) =>
            nk === 'ксс код' ||
            nk === 'код ксс' ||
            nk.includes('wbs') ||
            nk === 'ksscode' ||
            nk === 'stageid',
        ]) || undefined;
      const siteHint =
        pickRowField(r, [
          (nk) => nk === 'обект' || nk === 'код обект' || nk === 'site' || nk === 'sitecode' || nk === 'siteid',
        ]) || undefined;
      const levelLabel =
        pickRowField(r, [
          (nk) =>
            nk !== 'ксс код' &&
            !nk.includes('wbs') &&
            (nk.includes('ниво') || nk.includes('кота') || nk.includes('етап') || nk === 'levelcode' || nk === 'levellabel'),
        ]) || undefined;
      const discipline =
        pickRowField(r, [
          (nk) => nk.includes('проектна част') || nk === 'част' || nk.includes('дисциплина') || nk === 'discipline',
        ]) || undefined;
      const providedSku =
        pickRowField(r, [
          (nk) =>
            nk !== 'ксс код' &&
            nk !== 'код ксс' &&
            nk !== 'код обект' &&
            (nk === 'код' ||
              nk === 'код артикул' ||
              nk === 'код материал' ||
              nk === 'каталожен код' ||
              nk === 'sku' ||
              nk === 'sku код' ||
              nk === 'materialcode'),
        ]) || undefined;
      const providedMatId =
        pickRowField(r, [(nk) => nk === 'materialid']) || undefined;
      const desc = pickRowField(r, [
        (nk) =>
          nk.includes('сурово описание') ||
          nk.includes('описание на смр') ||
          nk.includes('вид смр') ||
          nk === 'наименование' ||
          nk === 'материал' ||
          nk === 'артикул' ||
          nk.includes('описание') ||
          nk === 'позиция' ||
          nk === 'ксс позиция' ||
          nk === 'rawdescription' ||
          nk === 'categoryname' ||
          nk === 'name',
      ]);
      const rawUnit =
        pickRowField(r, [
          (nk) =>
            nk === 'основна мярка' ||
            nk === 'мярка' ||
            nk === 'м ед' ||
            nk === 'ед' ||
            nk === 'rawunit' ||
            nk === 'unit',
        ]) || 'бр.';
      const qtyStr = pickRowField(r, [
        (nk) =>
          nk.includes('лимит по ксс') ||
          nk.includes('количество') ||
          nk.includes('кол ксс') ||
          nk === 'к во' ||
          nk.includes('общо по ксс') ||
          nk === 'лимит' ||
          nk === 'rawqty' ||
          nk === 'limitqty' ||
          nk === 'qty',
      ]);
      const priceStr = pickRowField(r, [
        (nk) =>
          nk.includes('базова цена') ||
          nk.includes('планова цена') ||
          nk.includes('ед цена') ||
          nk === 'цена' ||
          nk === 'plannedpriceeur' ||
          nk === 'unitpriceeur' ||
          nk === 'price',
      ]);
      const modeRaw = pickRowField(r, [
        (nk) => nk.includes('режим') || nk.includes('контрол') || nk === 'limitmode',
      ]).toLowerCase();

      const qty = qtyStr ? parseFlexibleNumber(qtyStr) : 0;
      const price = priceStr ? parseFlexibleNumber(priceStr) : 0;
      const finalDesc = desc || providedSku || '';

      if (!finalDesc || !(qty > 0)) {
        skippedCount += 1;
        reasons.add(!finalDesc ? 'липсва Наименование / Описание' : 'липсва валиден Лимит по КСС (> 0)');
        return;
      }

      kssRows.push({
        rowNo: idx + 1,
        wbsCode,
        siteHint,
        levelLabel,
        discipline,
        rawDescription: finalDesc,
        rawUnit,
        rawQty: qty,
        providedSku: providedSku ? normalizeSkuCode(providedSku) || providedSku : undefined,
        providedMaterialId: providedMatId,
        providedUnitPriceEur: price > 0 ? round2(price) : undefined,
        limitMode:
          modeRaw === 'hard' || modeRaw.includes('твърд')
            ? 'hard'
            : modeRaw === 'soft' || modeRaw.includes('мек')
              ? 'soft'
              : undefined,
      });
    });

    return {
      target,
      resolvedSiteId,
      materials: [],
      suppliers: [],
      kssRows,
      siteBalances: [],
      scheduleRows: [],
      previewHeaders: ['КСС Код', 'Обект', 'Ниво / Етап', 'Код артикул', 'Наименование / Позиция', 'Мярка', 'Лимит по КСС', 'Планова цена €'],
      previewRows: kssRows.slice(0, 20).map((k) => [
        k.wbsCode || '—',
        k.siteHint || resolvedSiteId || '—',
        k.levelLabel || '—',
        k.providedSku || 'Авто',
        k.rawDescription,
        k.rawUnit,
        String(k.rawQty),
        k.providedUnitPriceEur ? k.providedUnitPriceEur.toFixed(2) : 'По каталог',
      ]),
      validCount: kssRows.length,
      skippedCount,
      skipReasonSummary: reasons.size ? Array.from(reasons).join('; ') : undefined,
    };
  }

  if (target === 'sites') {
    const siteBalances: MappedBulkSiteBalanceRow[] = [];
    let skippedCount = 0;
    const reasons = new Set<string>();

    for (const r of nonEmptyRows) {
      const siteCodeOrId = pickRowField(r, [
        (nk) => nk === 'обект' || nk === 'код обект' || nk === 'sitecode' || nk === 'siteid' || nk === 'site',
      ]);
      const siteName =
        pickRowField(r, [(nk) => nk === 'име на обект' || nk === 'наименование обект' || nk === 'sitename']) ||
        undefined;
      const warehouseCodeOrId =
        pickRowField(r, [(nk) => nk === 'склад' || nk === 'код склад' || nk === 'warehouseid' || nk === 'warehouse']) ||
        undefined;
      const materialCodeOrName =
        pickRowField(r, [
          (nk) =>
            nk === 'код артикул' ||
            nk === 'код материал' ||
            nk === 'код' ||
            nk === 'материал' ||
            nk === 'артикул' ||
            nk === 'sku' ||
            nk === 'materialcode',
        ]) || undefined;
      const qtyStr = pickRowField(r, [
        (nk) =>
          nk.includes('салдо') ||
          nk.includes('наличност') ||
          nk.includes('количество') ||
          nk === 'к во' ||
          nk === 'openingqty' ||
          nk === 'qty',
      ]);
      const address =
        pickRowField(r, [(nk) => nk.includes('адрес') || nk === 'address']) || undefined;
      const budgetStr = pickRowField(r, [(nk) => nk.includes('бюджет') || nk === 'budgeteur']);
      const openingQty = qtyStr ? parseFlexibleNumber(qtyStr) : 0;
      const budgetEur = budgetStr ? parseFlexibleNumber(budgetStr) : undefined;

      if (!siteCodeOrId && !siteName && !warehouseCodeOrId) {
        skippedCount += 1;
        reasons.add('липсва Код на обект / Склад');
        continue;
      }
      if (!siteName && (!materialCodeOrName || !(openingQty >= 0))) {
        skippedCount += 1;
        reasons.add('липсва Код артикул или Начално салдо');
        continue;
      }

      siteBalances.push({
        siteCodeOrId: siteCodeOrId || resolvedSiteId || 'OBJ-003',
        siteName,
        address,
        budgetEur,
        warehouseCodeOrId,
        materialCodeOrName,
        openingQty: Math.max(0, openingQty),
      });
    }

    return {
      target,
      resolvedSiteId,
      materials: [],
      suppliers: [],
      kssRows: [],
      siteBalances,
      scheduleRows: [],
      previewHeaders: ['Обект', 'Име на обект', 'Склад', 'Артикул', 'Начално салдо'],
      previewRows: siteBalances.slice(0, 20).map((sb) => [
        sb.siteCodeOrId,
        sb.siteName || 'Съществуващ обект',
        sb.warehouseCodeOrId || 'Авто (към обекта)',
        sb.materialCodeOrName || '—',
        String(sb.openingQty),
      ]),
      validCount: siteBalances.length,
      skippedCount,
      skipReasonSummary: reasons.size ? Array.from(reasons).join('; ') : undefined,
    };
  }

  // Schedule
  const scheduleRows: ScheduleImportRowInput[] = [];
  let skippedCount = 0;
  const reasons = new Set<string>();
  nonEmptyRows.forEach((r, idx) => {
    const name = pickRowField(r, [
      (nk) => nk === 'етап' || nk === 'задача' || nk === 'дейност' || nk === 'наименование' || nk === 'name' || nk === 'stagename',
    ]);
    const plannedStart = pickRowField(r, [
      (nk) => nk.includes('начало') || nk === 'планово начало' || nk === 'plannedstart' || nk === 'start',
    ]);
    const plannedEnd =
      pickRowField(r, [
        (nk) => nk.includes('край') || nk === 'планов край' || nk === 'plannedend' || nk === 'finish' || nk === 'end',
      ]) || plannedStart;
    if (!name || !plannedStart) {
      skippedCount += 1;
      reasons.add('липсва Етап или Начална дата');
      return;
    }
    const wbs =
      pickRowField(r, [(nk) => nk.includes('wbs') || nk === 'код' || nk === 'code' || nk === 'wbscode']) ||
      `ET-${idx + 1}`;
    const forecastEnd =
      pickRowField(r, [(nk) => nk.includes('прогноза') || nk === 'forecastend']) || plannedEnd;
    const levelCode =
      pickRowField(r, [(nk) => nk.includes('ниво') || nk.includes('кота') || nk === 'levelcode']) || undefined;
    scheduleRows.push({
      wbsCode: wbs,
      code: wbs,
      name,
      plannedStart,
      plannedEnd,
      forecastEnd,
      levelCode,
    });
  });

  return {
    target,
    resolvedSiteId,
    materials: [],
    suppliers: [],
    kssRows: [],
    siteBalances: [],
    scheduleRows,
    previewHeaders: ['WBS', 'Етап', 'Ниво', 'Начало', 'Край', 'Прогноза'],
    previewRows: scheduleRows.slice(0, 20).map((st) => [
      st.wbsCode || st.code || '—',
      st.name,
      st.levelCode || '—',
      st.plannedStart,
      st.plannedEnd,
      st.forecastEnd || st.plannedEnd,
    ]),
    validCount: scheduleRows.length,
    skippedCount,
    skipReasonSummary: reasons.size ? Array.from(reasons).join('; ') : undefined,
  };
}

export function getBulkImportTemplateRows(target: BulkImportTarget): {
  fileBaseName: string;
  sheetName: string;
  rows: Array<Record<string, string | number>>;
} {
  if (target === 'materials') {
    return {
      fileBaseName: 'arteks_shablon_nomenklaturi',
      sheetName: 'Номенклатури за импорт',
      rows: [
        {
          Код: 'ARM-0010',
          Наименование: 'Арматура B500B Ф14',
          Категория: 'Арматура',
          'Основна мярка': 'т',
          'Опаковка / Разфасовка': 'Връзка 2.0 т (12 м)',
          'Базова цена (€ без ДДС)': 895.0,
          'Мин. наличност ЦС': 15,
          'Отговорен Баер': 'инж. П. Николов (Група Конструкции)',
        },
        {
          Код: 'ELK-0015',
          Наименование: 'Силов кабел СВТ 3x2.5 мм² мед',
          Категория: 'Електро и кабели',
          'Основна мярка': 'м',
          'Опаковка / Разфасовка': 'Ролка 100 м',
          'Базова цена (€ без ДДС)': 1.48,
          'Мин. наличност ЦС': 500,
          'Отговорен Баер': 'инж. М. Стоянова (ОВК / Електро)',
        },
      ],
    };
  }
  if (target === 'suppliers') {
    return {
      fileBaseName: 'arteks_shablon_dostavchici',
      sheetName: 'Доставчици',
      rows: [
        {
          Наименование: 'Балкан Метал Инженеринг ООД',
          ЕИК: '204556677',
          'ДДС №': 'BG204556677',
          Категория: 'Арматура и стомана',
          МОЛ: 'Георги Стоянов',
          'Контактно лице': 'Иван Петров',
          Телефон: '+359 888 412 500',
          Имейл: 'sales@balkanmetal.bg',
          IBAN: 'BG18UNCR70001522990011',
          'Отложено плащане (дни)': 30,
        },
      ],
    };
  }
  if (target === 'kss') {
    return {
      fileBaseName: 'arteks_shablon_kss_limiti',
      sheetName: 'КСС Лимити',
      rows: [
        {
          'КСС Код': 'AVG-S01-ARM12',
          Обект: 'OBJ-003',
          'Ниво / Етап': 'AVG-S01 · Сутерен к. -3.60',
          'Код артикул': 'ARM-0001',
          Наименование: 'Арматура B500B Ф12',
          'Основна мярка': 'т',
          'Лимит по КСС': 24.5,
          'Базова цена (€ без ДДС)': 890.0,
          Режим: 'Твърд',
        },
        {
          'КСС Код': 'AVG-S01-ARM16',
          Обект: 'OBJ-003',
          'Ниво / Етап': 'AVG-S01 · Сутерен к. -3.60',
          'Код артикул': 'ARM-0002',
          Наименование: 'Арматура B500B Ф16',
          'Основна мярка': 'т',
          'Лимит по КСС': 32.0,
          'Базова цена (€ без ДДС)': 885.0,
          Режим: 'Мек',
        },
      ],
    };
  }
  if (target === 'sites') {
    return {
      fileBaseName: 'arteks_shablon_obekti_salda',
      sheetName: 'Обекти и салда',
      rows: [
        {
          Обект: 'OBJ-003',
          'Име на обект': 'Сграда Авигея',
          Склад: 'WH-003',
          'Код артикул': 'ARM-0001',
          'Начално салдо': 12.5,
        },
      ],
    };
  }
  return {
    fileBaseName: 'arteks_shablon_lineen_grafik',
    sheetName: 'Линеен график',
    rows: [
      {
        WBS: 'AVG-S01-GRB',
        Етап: 'Фундиране и Подложен бетон к. -3.60',
        Ниво: 'AVG-S01',
        Начало: '2026-10-01',
        Край: '2026-10-20',
        Прогноза: '2026-10-20',
      },
      {
        WBS: 'AVG-P01-GRB',
        Етап: 'Плоча на кота ±0.00 (Партер)',
        Ниво: 'AVG-P01',
        Начало: '2026-11-29',
        Край: '2026-12-23',
        Прогноза: '2026-12-23',
      },
    ],
  };
}

export function extractAct19SummaryMeta(
  doc: UniversalParsedDocument,
  sites: ErpSite[] = [],
  fileName = ''
): {
  siteId?: string;
  materialsDeductedEur?: number;
  advanceRecoveryEur?: number;
} {
  const fullSignal = `${fileName || doc.fileName || ''}\n${doc.extractedMeta.siteCode || ''}\n${doc.extractedText || ''}`;
  const siteMatch = resolveSiteAndWarehouseFromText(fullSignal, sites, []);

  let materialsDeductedEur: number | undefined;
  let advanceRecoveryEur: number | undefined;

  const scanRowCells = (cells: string[]) => {
    const rowJoined = cells.join(' | ');
    if (
      materialsDeductedEur === undefined &&
      /(?:удръжк[аи]\s*(?:за\s*)?(?:доставени\s*)?материал|приспаднати\s*материал|удържани\s*материал|материали\s*(?:от\s*)?(?:възложител|артекс))/iu.test(
        rowJoined
      )
    ) {
      for (let i = cells.length - 1; i >= 0; i--) {
        const val = Math.abs(parseFlexibleNumber(cells[i]));
        if (val > 0) {
          materialsDeductedEur = round2(val);
          break;
        }
      }
    }
    if (
      advanceRecoveryEur === undefined &&
      /(?:възстановяване\s*на\s*аванс|приспаднат\s*аванс|удръжк[аи]\s*(?:за\s*)?аванс)/iu.test(
        rowJoined
      )
    ) {
      for (let i = cells.length - 1; i >= 0; i--) {
        const val = Math.abs(parseFlexibleNumber(cells[i]));
        if (val > 0 && val !== 19) {
          advanceRecoveryEur = round2(val);
          break;
        }
      }
    }
  };

  for (const sh of doc.sheets) {
    scanRowCells(sh.headers);
    for (const r of sh.rows) scanRowCells(r);
  }
  for (const line of (doc.extractedText || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(/[|;\t]/).map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 2) {
      scanRowCells(parts);
    } else {
      const mMat = line.match(
        /(?:удръжк[аи]\s*(?:за\s*)?(?:доставени\s*)?материали?|приспаднати\s*материали?|удържани\s*материали?)\s*[:=-]?\s*[-€\s]*(\d[\d\s]*(?:[.,]\d+)?)/iu
      );
      if (mMat && materialsDeductedEur === undefined) {
        const v = Math.abs(parseFlexibleNumber(mMat[1]));
        if (v > 0) materialsDeductedEur = round2(v);
      }
      const mAdv = line.match(
        /(?:възстановяване\s*на\s*аванс|приспаднат\s*аванс|удръжк[аи]\s*(?:за\s*)?аванс)\s*[:=-]?\s*[-€\s]*(\d[\d\s]*(?:[.,]\d+)?)/iu
      );
      if (mAdv && advanceRecoveryEur === undefined) {
        const v = Math.abs(parseFlexibleNumber(mAdv[1]));
        if (v > 0) advanceRecoveryEur = round2(v);
      }
    }
  }

  return {
    siteId: siteMatch.matchedSite?.id || doc.extractedMeta.matchedSiteId,
    materialsDeductedEur,
    advanceRecoveryEur,
  };
}
