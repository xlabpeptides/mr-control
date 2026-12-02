/**
 * ARTEKS ENGINEERING ERP — Bulgarian VAT (ЗДДС) Calculation,
 * Accounting CSV Export (Microinvest / Ajur / Business Navigator / Plus Minus),
 * and Real Bank File Import/Parser (CSV + ISO 20022 camt.053 XML).
 */

import type {
  ErpAct19,
  ErpCompanyProfile,
  ErpInvoice,
  ErpOrder,
  ErpSite,
  ErpStateSnapshot,
  ErpSubcontractor,
  ErpSupplier,
  ErpTaxRegimeConfig,
  InvoiceDocType,
  InvoicePriceMode,
  InvoiceVatRegime,
} from './types';
import { defaultVatNumberFromEik } from './codeGenerator';

export function roundEur(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export const INVOICE_DOC_TYPE_META: Record<
  InvoiceDocType,
  { code: '01' | '02' | '03'; label: string; shortLabel: string }
> = {
  '01_invoice': { code: '01', label: '01 · Фактура', shortLabel: 'Фактура (01)' },
  '02_debit_note': { code: '02', label: '02 · Дебитно известие', shortLabel: 'ДИ (02)' },
  '03_credit_note': { code: '03', label: '03 · Кредитно известие', shortLabel: 'КИ (03)' },
};

export const DEFAULT_TAX_REGIMES: ErpTaxRegimeConfig[] = [
  {
    id: '20_standard',
    label: 'Стандартна ставка по ЗДДС (20%)',
    shortLabel: '20% ЗДДС',
    accountingCode: 'ЗДДС-20',
    vatRatePct: 20,
    active: true,
  },
  {
    id: '9_reduced',
    label: 'Намалена ставка (9%)',
    shortLabel: '9% Намалена',
    accountingCode: 'ЗДДС-09',
    vatRatePct: 9,
    active: true,
  },
  {
    id: '0_art163a_reverse',
    label: 'Обратно начисляване чл. 163а (скрап и отпадъци)',
    shortLabel: '0% чл. 163а',
    accountingCode: 'ЧЛ163А-0',
    vatRatePct: 0,
    active: true,
  },
  {
    id: '0_eu_vop',
    label: 'Директен внос от ЕС (ВОП)',
    shortLabel: '0% ВОП (ЕС)',
    accountingCode: 'ВОП-ЧЛ117',
    vatRatePct: 0,
    selfAssessProtocol117: true,
    active: true,
  },
  {
    id: '0_third_country_import',
    label: 'Внос от трети страни (извън ЕС)',
    shortLabel: '0% Внос (ЕАД)',
    accountingCode: 'ЕАД-ВНОС',
    vatRatePct: 0,
    customsVatPct: 20,
    customsDutyPct: 3.5,
    active: true,
  },
  {
    id: 'exempt_no_vat',
    label: 'Доставчик нерегистриран по ЗДДС',
    shortLabel: 'Без ДДС (0%)',
    accountingCode: 'НЕРЕГ-0',
    vatRatePct: 0,
    isExemptNoVat: true,
    active: true,
  },
];

export const INVOICE_VAT_REGIME_META: Record<
  string,
  { rate: number; label: string; shortLabel: string; csvLabel: string }
> = {
  '20_standard': {
    rate: 20,
    label: '20% Стандартна ставка (ЗДДС)',
    shortLabel: '20% ЗДДС',
    csvLabel: '20% Стандартна (ЗДДС)',
  },
  '9_reduced': {
    rate: 9,
    label: '9% Намалена ставка (ЗДДС)',
    shortLabel: '9% Намалена',
    csvLabel: '9% Намалена (ЗДДС)',
  },
  '0_art163a_reverse': {
    rate: 0,
    label: '0% чл. 163а Обратно начисляване (скрап)',
    shortLabel: '0% чл. 163а',
    csvLabel: '0% чл. 163а ЗДДС',
  },
  '0_eu_vop': {
    rate: 0,
    label: '0% Директен внос от ЕС (ВОП)',
    shortLabel: '0% ВОП/Внос',
    csvLabel: '0% ВОП / Внос',
  },
  '0_third_country_import': {
    rate: 0,
    label: '0% Внос от трети страни (ЕАД)',
    shortLabel: '0% Внос (ЕАД)',
    csvLabel: '0% Внос извън ЕС (ЕАД)',
  },
  exempt_no_vat: {
    rate: 0,
    label: 'Без ДДС (нерег. по ЗДДС)',
    shortLabel: 'Без ДДС',
    csvLabel: 'Без ДДС (нерег.)',
  },
};

export function resolveTaxRegimeMeta(
  regime: InvoiceVatRegime | undefined,
  customRegimes?: ErpTaxRegimeConfig[]
): {
  id: InvoiceVatRegime;
  rate: number;
  label: string;
  shortLabel: string;
  csvLabel: string;
  accountingCode: string;
  selfAssessProtocol117: boolean;
  customsVatPct: number;
  customsDutyPct: number;
  isExemptNoVat: boolean;
} {
  const key = regime || '20_standard';
  const configured = (customRegimes || []).find((r) => r.id === key);
  const defCfg = DEFAULT_TAX_REGIMES.find((r) => r.id === key);
  const legacyMeta = INVOICE_VAT_REGIME_META[key];
  const src = configured || defCfg;

  const rate =
    src && Number.isFinite(src.vatRatePct)
      ? Math.max(0, Number(src.vatRatePct))
      : legacyMeta?.rate ?? 20;
  return {
    id: key,
    rate,
    label: src?.label || legacyMeta?.label || `${rate}% Данъчен режим`,
    shortLabel: src?.shortLabel || legacyMeta?.shortLabel || `${rate}% ДДС`,
    csvLabel:
      legacyMeta?.csvLabel && !configured
        ? legacyMeta.csvLabel
        : `${src?.accountingCode ? `${src.accountingCode} · ` : ''}${src?.label || `${rate}% ДДС`}`,
    accountingCode: src?.accountingCode || 'ЗДДС-20',
    selfAssessProtocol117: Boolean(src?.selfAssessProtocol117),
    customsVatPct: Number(src?.customsVatPct ?? 0),
    customsDutyPct: Number(src?.customsDutyPct ?? 0),
    isExemptNoVat: Boolean(src?.isExemptNoVat || key === 'exempt_no_vat'),
  };
}

export function getActiveTaxRegimes(customRegimes?: ErpTaxRegimeConfig[]): ErpTaxRegimeConfig[] {
  const list = customRegimes && customRegimes.length > 0 ? customRegimes : DEFAULT_TAX_REGIMES;
  const active = list.filter((r) => r.active !== false);
  return active.length > 0 ? active : [DEFAULT_TAX_REGIMES[0]];
}

export function getVatRateForRegime(
  regime: InvoiceVatRegime | undefined,
  customRegimes?: ErpTaxRegimeConfig[]
): number {
  return resolveTaxRegimeMeta(regime, customRegimes).rate;
}

export interface InvoiceVatBreakdown {
  priceMode: InvoicePriceMode;
  vatRegime: InvoiceVatRegime;
  vatRate: number;
  netAmount: number;
  vatAmount: number;
  grossAmount: number;
  /** Стойност за склад / КСС себестойност / Тройна сверка: Данъчна основа (+ мито при внос от трети страни, или Общо при нерег. по ЗДДС) */
  costingAmount: number;
  customsDutyAmountEur: number;
  customsVatAmountEur: number;
  selfAssessedVat117Eur: number;
}

/**
 * Computes deterministic 2-decimal Bulgarian VAT breakdown (plus EU VOP art. 117 & Third-Country EAD duties/VAT).
 */
export function computeInvoiceVatBreakdown(
  enteredAmountEur: number,
  priceMode: InvoicePriceMode = 'excl_vat',
  vatRegime: InvoiceVatRegime = '20_standard',
  customRegimes?: ErpTaxRegimeConfig[]
): InvoiceVatBreakdown {
  const safeEntered = Number.isFinite(enteredAmountEur) ? roundEur(enteredAmountEur) : 0;
  const meta = resolveTaxRegimeMeta(vatRegime, customRegimes);
  const vatRate = meta.rate;
  let netAmount: number;
  let vatAmount: number;
  let grossAmount: number;

  if (vatRate === 0) {
    netAmount = safeEntered;
    vatAmount = 0;
    grossAmount = safeEntered;
  } else if (priceMode === 'incl_vat') {
    grossAmount = safeEntered;
    netAmount = roundEur(grossAmount / (1 + vatRate / 100));
    vatAmount = roundEur(grossAmount - netAmount);
  } else {
    netAmount = safeEntered;
    vatAmount = roundEur(netAmount * (vatRate / 100));
    grossAmount = roundEur(netAmount + vatAmount);
  }

  const customsDutyAmountEur =
    meta.customsDutyPct > 0 ? roundEur(netAmount * (meta.customsDutyPct / 100)) : 0;
  const customsVatAmountEur =
    meta.customsVatPct > 0
      ? roundEur((netAmount + customsDutyAmountEur) * (meta.customsVatPct / 100))
      : 0;
  const selfAssessedVat117Eur = meta.selfAssessProtocol117
    ? roundEur(netAmount * 0.2)
    : 0;

  const costingAmount = meta.isExemptNoVat ? grossAmount : netAmount;
  return {
    priceMode,
    vatRegime: meta.id,
    vatRate,
    netAmount,
    vatAmount,
    grossAmount,
    costingAmount,
    customsDutyAmountEur,
    customsVatAmountEur,
    selfAssessedVat117Eur,
  };
}

export function addDaysIso(isoDate: string | undefined, days: number): string {
  const base = isoDate && /^\d{4}-\d{2}-\d{2}/.test(isoDate) ? isoDate.slice(0, 10) : '2026-11-15';
  const dt = new Date(`${base}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return base;
  dt.setUTCDate(dt.getUTCDate() + Math.max(0, Math.round(days || 0)));
  return dt.toISOString().slice(0, 10);
}

/**
 * Guarantees every invoice (including legacy stored records) has complete, valid, non-NaN ЗДДС fields.
 */
export function normalizeInvoiceVat(
  inv: ErpInvoice,
  paymentTermsDays = 30,
  customRegimes?: ErpTaxRegimeConfig[]
): ErpInvoice {
  const docType: InvoiceDocType =
    inv.docType && INVOICE_DOC_TYPE_META[inv.docType] ? inv.docType : '01_invoice';
  const meta = resolveTaxRegimeMeta(inv.vatRegime, customRegimes);
  const vatRegime: InvoiceVatRegime = inv.vatRegime ? meta.id : '20_standard';
  const priceMode: InvoicePriceMode =
    inv.priceMode === 'incl_vat' ? 'incl_vat' : 'excl_vat';
  const vatRate =
    typeof inv.vatRate === 'number' && Number.isFinite(inv.vatRate)
      ? inv.vatRate
      : getVatRateForRegime(vatRegime, customRegimes);

  const hasValidNumbers =
    typeof inv.netAmount === 'number' &&
    Number.isFinite(inv.netAmount) &&
    typeof inv.vatAmount === 'number' &&
    Number.isFinite(inv.vatAmount) &&
    typeof inv.grossAmount === 'number' &&
    Number.isFinite(inv.grossAmount) &&
    inv.grossAmount >= inv.netAmount - 0.01;

  let netAmount: number;
  let vatAmount: number;
  let grossAmount: number;
  if (hasValidNumbers) {
    netAmount = roundEur(inv.netAmount!);
    vatAmount = roundEur(inv.vatAmount!);
    grossAmount = roundEur(inv.grossAmount!);
  } else {
    const baseNet = Number.isFinite(inv.totalAmountEur) ? inv.totalAmountEur : 0;
    const calc = computeInvoiceVatBreakdown(baseNet, 'excl_vat', vatRegime, customRegimes);
    netAmount = calc.netAmount;
    vatAmount = calc.vatAmount;
    grossAmount = calc.grossAmount;
  }

  const issuedDate = (inv.issuedAt || '2026-11-15').slice(0, 10);
  const taxEventDate = inv.taxEventDate && /^\d{4}-\d{2}-\d{2}/.test(inv.taxEventDate)
    ? inv.taxEventDate.slice(0, 10)
    : issuedDate;
  const dueDate = inv.dueDate && /^\d{4}-\d{2}-\d{2}/.test(inv.dueDate)
    ? inv.dueDate.slice(0, 10)
    : addDaysIso(issuedDate, paymentTermsDays);

  return {
    ...inv,
    docType,
    priceMode,
    vatRegime,
    vatRate,
    netAmount,
    vatAmount,
    grossAmount,
    taxEventDate,
    dueDate,
    // totalAmountEur remains the Net / Costing amount so 3-Way Match & KSS costing stay consistent
    totalAmountEur: Number.isFinite(inv.totalAmountEur) ? roundEur(inv.totalAmountEur) : netAmount,
  };
}

export function getInvoiceNetAmount(inv: ErpInvoice): number {
  if (typeof inv.netAmount === 'number' && Number.isFinite(inv.netAmount)) {
    return roundEur(inv.netAmount);
  }
  return roundEur(inv.totalAmountEur || 0);
}

export function getInvoiceVatAmount(inv: ErpInvoice): number {
  if (typeof inv.vatAmount === 'number' && Number.isFinite(inv.vatAmount)) {
    return roundEur(inv.vatAmount);
  }
  const rate = getVatRateForRegime(inv.vatRegime);
  return roundEur(getInvoiceNetAmount(inv) * (rate / 100));
}

export function getInvoiceGrossAmount(inv: ErpInvoice): number {
  if (typeof inv.grossAmount === 'number' && Number.isFinite(inv.grossAmount)) {
    return roundEur(inv.grossAmount);
  }
  return roundEur(getInvoiceNetAmount(inv) + getInvoiceVatAmount(inv));
}

/** Amount used for warehouse receipt, KSS costing, and 3-Way Match */
export function getInvoiceCostingAmount(inv: ErpInvoice): number {
  if (inv.vatRegime === 'exempt_no_vat') {
    return getInvoiceGrossAmount(inv);
  }
  return getInvoiceNetAmount(inv);
}

export function formatInvoiceDocTypeCode(docType?: InvoiceDocType): '01' | '02' | '03' {
  return INVOICE_DOC_TYPE_META[docType || '01_invoice']?.code || '01';
}

/**
 * Formats an invoice number into a standard Bulgarian 10-digit accounting document number
 * (e.g. `Ф-2026-1184` -> `0020261184`).
 */
export function formatInvoiceTenDigitNumber(rawNumber: string): string {
  const digits = (rawNumber || '').replace(/\D+/g, '');
  if (!digits) return '0000000000';
  if (digits.length >= 10) return digits.slice(-10);
  return digits.padStart(10, '0');
}

function csvCell(value: string | number | undefined | null, delimiter: ';' | ',' = ';'): string {
  const s = String(value ?? '');
  if (s.includes(delimiter) || s.includes(';') || s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function fmtCsvDecimal(num: number): string {
  return roundEur(num).toFixed(2);
}

/**
 * Generates a UTF-8 BOM (`\uFEFF`) semicolon-delimited (`;`) accounting CSV ready for
 * Microinvest, Ajur, Business Navigator, and Plus Minus (17 mandatory ЗДДС columns).
 */
export function generateZddsAccountingCsv(params: {
  invoices: ErpInvoice[];
  suppliers: ErpSupplier[];
  sites: ErpSite[];
  orders: ErpOrder[];
  taxRegimes?: ErpTaxRegimeConfig[];
  delimiter?: ';' | ',';
  defaultPaymentTermsDays?: number;
  companyProfile?: ErpCompanyProfile;
}): string {
  const supMap = new Map(params.suppliers.map((s) => [s.id, s]));
  const siteMap = new Map(params.sites.map((s) => [s.id, s]));
  const ordMap = new Map(params.orders.map((o) => [o.id, o]));
  const sep: ';' | ',' = params.delimiter || ';';
  const defTerms = params.defaultPaymentTermsDays ?? 30;

  const headers = [
    'Вид документ',
    '10-цифрен номер',
    'Дата документ',
    'Дата дан. събитие',
    'Падеж',
    'Контрагент',
    'ЕИК',
    'ДДС №',
    'IBAN',
    'Код обект',
    'КСС / Група',
    'ДДС режим',
    'Данъчна основа (EUR)',
    'ДДС ставка (%)',
    'Сума ДДС (EUR)',
    'Общо с ДДС (EUR)',
    'Свързана поръчка',
  ];

  const lines: string[] = [headers.map((h) => csvCell(h, sep)).join(sep)];

  for (const rawInv of params.invoices) {
    if (rawInv.archived) continue;
    const sup = supMap.get(rawInv.supplierId);
    const inv = normalizeInvoiceVat(
      rawInv,
      sup?.paymentTermsDays ?? defTerms,
      params.taxRegimes
    );
    const ord = inv.orderId ? ordMap.get(inv.orderId) : undefined;
    const primarySiteId = inv.siteAllocations?.[0]?.siteId || ord?.siteId;
    const site = primarySiteId ? siteMap.get(primarySiteId) : undefined;
    const siteCodes =
      inv.siteAllocations && inv.siteAllocations.length > 0
        ? inv.siteAllocations
            .map((a) => siteMap.get(a.siteId)?.code || a.siteId)
            .join(' / ')
        : site?.code || 'WH-CS';
    const kssGroup =
      sup?.category ||
      inv.lineItems?.[0]?.materialName ||
      ord?.items?.[0]?.materialName ||
      'Строителни материали';
    const vatMeta = resolveTaxRegimeMeta(inv.vatRegime || '20_standard', params.taxRegimes);
    const vatNumber = vatMeta.isExemptNoVat
      ? ''
      : sup?.vatNumber || defaultVatNumberFromEik(sup?.eik);

    const row = [
      formatInvoiceDocTypeCode(inv.docType),
      formatInvoiceTenDigitNumber(inv.number),
      (inv.issuedAt || '').slice(0, 10),
      inv.taxEventDate || (inv.issuedAt || '').slice(0, 10),
      inv.dueDate || addDaysIso(inv.issuedAt, sup?.paymentTermsDays ?? defTerms),
      sup?.name || inv.supplierId,
      sup?.eik || '',
      vatNumber,
      sup?.iban || '',
      siteCodes,
      kssGroup,
      vatMeta.csvLabel,
      fmtCsvDecimal(getInvoiceNetAmount(inv)),
      String(inv.vatRate ?? vatMeta.rate),
      fmtCsvDecimal(getInvoiceVatAmount(inv)),
      fmtCsvDecimal(getInvoiceGrossAmount(inv)),
      ord?.code || inv.orderId || '',
    ];
    lines.push(row.map((c) => csvCell(c, sep)).join(sep));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}

export interface ParsedBankRowInput {
  txDate?: string;
  bankRef: string;
  counterparty: string;
  iban: string;
  amountEur: number;
  reasonText: string;
  matchedInvoiceIds?: string[];
  allocationType?: 'exact' | 'group' | 'partial' | 'unmatched';
}

/**
 * Generates an Excel-ready UTF-8 BOM (`\uFEFF`) semicolon-delimited CSV template
 * that users can edit in Excel and upload back to „Банков файл и плащания“.
 */
export function generateBankImportCsvTemplate(
  invoices: ErpInvoice[] = [],
  suppliers: ErpSupplier[] = []
): string {
  const supMap = new Map(suppliers.map((s) => [s.id, s]));
  const headers = [
    'Дата',
    'Банкова референция',
    'Контрагент',
    'IBAN',
    'Основание',
    'Сума EUR',
  ];
  const sampleInv = invoices.find((i) => !i.archived && i.paymentStatus !== 'paid_bank');
  const sampleSup = sampleInv ? supMap.get(sampleInv.supplierId) : suppliers[0];
  const sampleGross = sampleInv ? getInvoiceGrossAmount(sampleInv) : 8971.2;

  const rows: string[][] = [
    [
      '2026-11-23',
      'FT2632700101',
      sampleSup?.name || 'Метал Инвест АД',
      sampleSup?.iban || 'BG18UNCR70001522114488',
      `Плащане по фактура ${sampleInv?.number || 'Ф-2026-1184'} с вкл. ДДС`,
      fmtCsvDecimal(sampleGross),
    ],
    [
      '2026-11-23',
      'FT2632700102',
      'Бетон Груп ЕООД',
      'BG44STSA93000011882244',
      'Плащане по фактура Ф-2026-1172 (бетон OBJ-004)',
      '11558.40',
    ],
    [
      '2026-11-23',
      'FT2632700103',
      'Непознат Доставчик ЕООД',
      'BG91RZBB91551000998877',
      'Авансов превод без регистрирана фактура',
      '2450.00',
    ],
  ];

  return `\uFEFF${[headers, ...rows].map((r) => r.map((c) => csvCell(c)).join(';')).join('\r\n')}`;
}

/**
 * Parses flexible European/US numeric strings (e.g. `8 971,20`, `8,971.20`, `8971.20`, `€ 1 200,50`).
 */
export function parseFlexibleAmountEur(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw
    .replace(/[€$£BGNLEVEUR\s\u00A0]/gi, '')
    .trim();
  if (!cleaned) return 0;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma > -1 && lastDot > -1) {
    // Both present: whichever comes last is the decimal separator
    if (lastComma > lastDot) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    // Only comma: treat as decimal separator if 1-2 digits follow, else thousands
    const decimals = cleaned.length - lastComma - 1;
    normalized = decimals <= 2 ? cleaned.replace(',', '.') : cleaned.replace(/,/g, '');
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? roundEur(Math.abs(n)) : 0;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function detectCsvDelimiter(firstLine: string): string {
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  if (tabCount > semiCount && tabCount > commaCount) return '\t';
  if (semiCount >= commaCount && semiCount > 0) return ';';
  return ',';
}

function extractXmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i'));
  return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

/**
 * Parses ISO 20022 `camt.053` XML statement into normalized bank rows.
 */
export function parseCamt053Xml(xmlContent: string): ParsedBankRowInput[] {
  const rows: ParsedBankRowInput[] = [];
  const entryRegex = /<(?:[a-zA-Z0-9_]+:)?Ntry(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?Ntry>/gi;
  let match: RegExpExecArray | null;
  let idx = 1;
  while ((match = entryRegex.exec(xmlContent)) !== null) {
    const block = match[1];
    const amtRaw = extractXmlTag(block, 'Amt');
    const amountEur = parseFlexibleAmountEur(amtRaw);
    if (amountEur <= 0) continue;

    const bookgBlock = extractXmlTag(block, 'BookgDt') || extractXmlTag(block, 'ValDt');
    const dtMatch = bookgBlock.match(/\d{4}-\d{2}-\d{2}/);
    const txDate = dtMatch ? dtMatch[0] : new Date().toISOString().slice(0, 10);

    const bankRef =
      extractXmlTag(block, 'AcctSvcrRef') ||
      extractXmlTag(block, 'EndToEndId') ||
      extractXmlTag(block, 'NtryRef') ||
      extractXmlTag(block, 'TxId') ||
      `CAMT-${String(idx).padStart(4, '0')}`;

    const cdtrBlock = block.match(/<(?:[a-zA-Z0-9_]+:)?Cdtr(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?Cdtr>/i)?.[1] || '';
    const dbtrBlock = block.match(/<(?:[a-zA-Z0-9_]+:)?Dbtr(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?Dbtr>/i)?.[1] || '';
    const counterparty =
      extractXmlTag(cdtrBlock, 'Nm') ||
      extractXmlTag(dbtrBlock, 'Nm') ||
      extractXmlTag(block, 'Nm') ||
      'Неизвестен контрагент (XML)';

    const cdtrAcct = block.match(/<(?:[a-zA-Z0-9_]+:)?CdtrAcct(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?CdtrAcct>/i)?.[1] || '';
    const iban =
      extractXmlTag(cdtrAcct, 'IBAN') ||
      extractXmlTag(block, 'IBAN') ||
      'BG00XXXX00000000000000';

    const reasonText =
      extractXmlTag(block, 'Ustrd') ||
      extractXmlTag(block, 'AddtlNtryInf') ||
      extractXmlTag(block, 'AddtlTxInf') ||
      `Банков превод ${bankRef}`;

    rows.push({
      txDate,
      bankRef,
      counterparty,
      iban,
      amountEur,
      reasonText,
    });
    idx++;
  }
  return rows;
}

/**
 * Parses either ISO 20022 `camt.053` XML (`.xml`) OR flexible `;` / `,` CSV/TXT bank statement files.
 */
export function parseBankStatementFile(
  fileName: string,
  rawContent: string
): { format: 'camt053_xml' | 'csv'; rows: ParsedBankRowInput[] } {
  const content = (rawContent || '').replace(/^\uFEFF/, '').trim();
  if (!content) return { format: 'csv', rows: [] };

  const isXml =
    /\.xml$/i.test(fileName) ||
    content.startsWith('<?xml') ||
    /<(?:[a-zA-Z0-9_]+:)?(Document|BkToCstmrStmt|Ntry)\b/i.test(content);

  if (isXml) {
    return {
      format: 'camt053_xml',
      rows: parseCamt053Xml(content),
    };
  }

  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return { format: 'csv', rows: [] };

  const delimiter = detectCsvDelimiter(lines[0]);
  const firstCells = splitDelimitedLine(lines[0], delimiter);
  const firstLower = firstCells.map((c) => c.toLowerCase());
  const isHeaderRow = firstLower.some((c) =>
    /(дата|date|референц|ref|контрагент|counterparty|iban|основание|reason|сума|amount)/i.test(c)
  );

  // Column index resolver
  let idxDate = 0;
  let idxRef = 1;
  let idxPartner = 2;
  let idxIban = 3;
  let idxReason = 4;
  let idxAmount = 5;

  if (isHeaderRow) {
    const findCol = (re: RegExp, fallback: number) => {
      const idx = firstLower.findIndex((c) => re.test(c));
      return idx >= 0 ? idx : fallback;
    };
    idxDate = findCol(/(дата|date|value\s*date)/i, 0);
    idxRef = findCol(/(референц|ref|номер|ft)/i, 1);
    idxPartner = findCol(/(контрагент|получател|доставчик|counterparty|beneficiary|name)/i, 2);
    idxIban = findCol(/(iban|сметка|account)/i, 3);
    idxReason = findCol(/(основание|описание|reason|remittance|details)/i, 4);
    idxAmount = findCol(/(сума|amount|eur|стойност)/i, firstCells.length - 1);
  }

  const startIdx = isHeaderRow ? 1 : 0;
  const parsed: ParsedBankRowInput[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitDelimitedLine(lines[i], delimiter);
    if (cols.length < 3) continue;

    // Support 5-column legacy CSV without Date (Ref;Counterparty;IBAN;Reason;Amount)
    let txDate = '';
    let bankRef = '';
    let counterparty = '';
    let iban = '';
    let reasonText = '';
    let amountEur = 0;

    if (!isHeaderRow && cols.length === 5 && !/^\d{4}-\d{2}-\d{2}$/.test(cols[0])) {
      txDate = new Date().toISOString().slice(0, 10);
      bankRef = cols[0] || `CSV-${i}`;
      counterparty = cols[1] || 'Неизвестен контрагент';
      iban = cols[2] || 'BG00XXXX00000000000000';
      reasonText = cols[3] || '';
      amountEur = parseFlexibleAmountEur(cols[4]);
    } else {
      txDate = cols[idxDate] || new Date().toISOString().slice(0, 10);
      bankRef = cols[idxRef] || `CSV-${String(i).padStart(4, '0')}`;
      counterparty = cols[idxPartner] || 'Неизвестен контрагент';
      iban = cols[idxIban] || 'BG00XXXX00000000000000';
      reasonText = cols[idxReason] || '';
      amountEur = parseFlexibleAmountEur(cols[idxAmount]);
    }

    if (amountEur <= 0) continue;
    parsed.push({
      txDate,
      bankRef,
      counterparty,
      iban,
      amountEur,
      reasonText,
    });
  }

  return { format: 'csv', rows: parsed };
}

/**
 * Generates 4 realistic bank statement transactions tailored to current ERP invoices
 * exercising all 4 mandatory automated compliance checks:
 * 1. Clean exact match against an approved unpaid invoice with physical original (ready to book)
 * 2. Payment to an invoice missing physical original (alarm: missing_original)
 * 3. Payment with amount mismatch vs invoice grossAmount (alarm: amount_mismatch)
 * 4. Payment to an unknown counterparty / blocked claim (critical alarm)
 */
export function buildDemoBankStatementRows(
  state: Pick<ErpStateSnapshot, 'invoices' | 'suppliers'>
): ParsedBankRowInput[] {
  const today = new Date().toISOString().slice(0, 10);
  const supMap = new Map(state.suppliers.map((s) => [s.id, s]));
  const activeInvoices = state.invoices.filter((i) => !i.archived);
  const suffix = String(Date.now()).slice(-4);

  // 1) Clean match: approved/urgent unpaid invoice with physical original
  const cleanInv =
    activeInvoices.find(
      (i) =>
        i.paymentStatus !== 'paid_bank' &&
        i.paymentStatus !== 'blocked_claim' &&
        i.threeWayMatch.status === 'matched' &&
        (i.approvalStatus === 'approved' || i.approvalStatus === 'urgent_approved') &&
        i.physicalOriginalReceived !== false
    ) ||
    activeInvoices.find((i) => i.id === 'INV-2026-1184') ||
    activeInvoices[0];

  // 2) Missing physical original invoice
  const missingOrigInv =
    activeInvoices.find(
      (i) =>
        i.id !== cleanInv?.id &&
        i.threeWayMatch.status === 'matched' &&
        i.approvalStatus !== 'unapproved' &&
        i.approvalStatus !== 'rejected' &&
        i.paymentStatus !== 'paid_bank' &&
        i.paymentStatus !== 'blocked_claim' &&
        (i.physicalOriginalReceived === false || i.receiptPhase === 'phase1_operational')
    ) ||
    activeInvoices.find((i) => i.id === 'INV-2026-1172');

  // 3) Amount mismatch invoice (paid +245.50 EUR over grossAmount on an approved invoice)
  const mismatchAmountInv =
    activeInvoices.find(
      (i) =>
        i.id !== cleanInv?.id &&
        i.id !== missingOrigInv?.id &&
        i.threeWayMatch.status === 'matched' &&
        i.approvalStatus !== 'unapproved' &&
        i.approvalStatus !== 'rejected' &&
        i.paymentStatus !== 'blocked_claim'
    ) ||
    cleanInv ||
    activeInvoices[0];

  // 4) Blocked claim or unknown counterparty
  const blockedInv = activeInvoices.find((i) => i.paymentStatus === 'blocked_claim');

  const rows: ParsedBankRowInput[] = [];

  if (cleanInv) {
    const sup = supMap.get(cleanInv.supplierId);
    rows.push({
      txDate: today,
      bankRef: `SEPA-${suffix}-01`,
      counterparty: sup?.name || 'Метал Инвест АД',
      iban: sup?.iban || 'BG18UNCR70001522114488',
      amountEur: getInvoiceGrossAmount(cleanInv),
      reasonText: `Плащане по фактура ${cleanInv.number} (точно съвпадение с ДДС)`,
      matchedInvoiceIds: [cleanInv.id],
      allocationType: 'exact',
    });
  }

  if (missingOrigInv) {
    const sup = supMap.get(missingOrigInv.supplierId);
    rows.push({
      txDate: today,
      bankRef: `SEPA-${suffix}-02`,
      counterparty: sup?.name || 'Бетон Груп ЕООД',
      iban: sup?.iban || 'BG44STSA93000011882244',
      amountEur: getInvoiceGrossAmount(missingOrigInv),
      reasonText: `Плащане по фактура ${missingOrigInv.number} (без получен хартиен оригинал)`,
      matchedInvoiceIds: [missingOrigInv.id],
      allocationType: 'exact',
    });
  }

  if (mismatchAmountInv) {
    const sup = supMap.get(mismatchAmountInv.supplierId);
    const overpaid = roundEur(getInvoiceGrossAmount(mismatchAmountInv) + 245.5);
    rows.push({
      txDate: today,
      bankRef: `SEPA-${suffix}-03`,
      counterparty: sup?.name || 'Метал Инвест АД',
      iban: sup?.iban || 'BG18UNCR70001522114488',
      amountEur: overpaid,
      reasonText: `Плащане по фактура ${mismatchAmountInv.number} (разминаване в сумата +€245.50)`,
      matchedInvoiceIds: [mismatchAmountInv.id],
      allocationType: 'exact',
    });
  }

  if (blockedInv) {
    const sup = supMap.get(blockedInv.supplierId);
    rows.push({
      txDate: today,
      bankRef: `SEPA-${suffix}-04`,
      counterparty: sup?.name || 'Термопанел Системс ООД',
      iban: sup?.iban || 'BG55FINV91501016442290',
      amountEur: getInvoiceGrossAmount(blockedInv),
      reasonText: `КРИТИЧНО: Превод към блокирана по рекламация фактура ${blockedInv.number}`,
      matchedInvoiceIds: [blockedInv.id],
      allocationType: 'exact',
    });
  } else {
    rows.push({
      txDate: today,
      bankRef: `SEPA-${suffix}-04`,
      counterparty: 'Офшор Строй Консулт ЕООД (Непознат)',
      iban: 'BG91RZBB91551000998877',
      amountEur: 5480.0,
      reasonText: 'Превод към непознат контрагент без фактура в ERP',
      matchedInvoiceIds: [],
      allocationType: 'unmatched',
    });
  }

  return rows;
}

// ============================================================================
// ПАКЕТ 2: ISO 20022 pain.001.001.03 (SEPA Credit Transfer), ПАДЕЖИ, ЕИК / ДДС
// ============================================================================

/** Екраниране на XML специални символи (& < > " ') */
export function escapeXml(value: string | number | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeIban(iban: string | undefined): string {
  return (iban || '').replace(/\s+/g, '').toUpperCase();
}

/** Базова проверка за формат на IBAN (2 букви държава + 2 контролни цифри + 11..30 знака) */
export function isIbanFormatValid(iban: string | undefined): boolean {
  return /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(normalizeIban(iban));
}

export interface SepaPaymentInput {
  /** Уникален идентификатор от край до край (напр. номер на фактура / Акт 19) */
  endToEndId: string;
  creditorName: string;
  creditorIban: string;
  creditorBic?: string;
  amountEur: number;
  /** Основание за плащане (номер на фактура или Акт 19) */
  remittance: string;
}

/**
 * Генерира XML файл за електронно банкиране по ISO 20022 `pain.001.001.03`
 * (SEPA Credit Transfer Initiation) в EUR.
 */
export function generateSepaPain001Xml(input: {
  company: ErpCompanyProfile;
  payments: SepaPaymentInput[];
  messageId?: string;
  executionDate?: string;
  createdAt?: string;
}): string {
  const debtorIban = normalizeIban(input.company?.iban);
  if (!debtorIban || !isIbanFormatValid(debtorIban)) {
    throw new Error('Липсва или е невалиден IBAN на наредителя (фирмен профил → Настройки).');
  }
  const payments = (input.payments || []).filter((p) => roundEur(Number(p.amountEur)) > 0);
  if (payments.length === 0) {
    throw new Error('Няма плащания с положителна сума за SEPA файла.');
  }
  const missingIban = payments.filter((p) => !isIbanFormatValid(p.creditorIban));
  if (missingIban.length > 0) {
    throw new Error(
      `Липсва или е невалиден IBAN на получател: ${missingIban.map((p) => `${p.creditorName} (${p.endToEndId})`).join(', ')}.`
    );
  }

  const createdAt = (input.createdAt || new Date().toISOString()).slice(0, 19);
  const execDate = (input.executionDate || createdAt).slice(0, 10);
  const msgId = (input.messageId || `ARTEKS-${createdAt.replace(/[^0-9]/g, '').slice(0, 14)}`).slice(0, 35);
  const ctrlSum = roundEur(payments.reduce((s, p) => s + roundEur(Number(p.amountEur)), 0));
  const fmt = (n: number) => roundEur(n).toFixed(2);
  const debtorName = (input.company.legalName || 'АРТЕКС ИНЖЕНЕРИНГ').slice(0, 70);

  const txXml = payments
    .map((p) => {
      const bic = (p.creditorBic || '').trim();
      return [
        '      <CdtTrfTxInf>',
        `        <PmtId><EndToEndId>${escapeXml(p.endToEndId.slice(0, 35))}</EndToEndId></PmtId>`,
        `        <Amt><InstdAmt Ccy="EUR">${fmt(Number(p.amountEur))}</InstdAmt></Amt>`,
        bic ? `        <CdtrAgt><FinInstnId><BIC>${escapeXml(bic)}</BIC></FinInstnId></CdtrAgt>` : '',
        `        <Cdtr><Nm>${escapeXml(p.creditorName.slice(0, 70))}</Nm></Cdtr>`,
        `        <CdtrAcct><Id><IBAN>${escapeXml(normalizeIban(p.creditorIban))}</IBAN></Id></CdtrAcct>`,
        `        <RmtInf><Ustrd>${escapeXml(p.remittance.slice(0, 140))}</Ustrd></RmtInf>`,
        '      </CdtTrfTxInf>',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    '  <CstmrCdtTrfInitn>',
    '    <GrpHdr>',
    `      <MsgId>${escapeXml(msgId)}</MsgId>`,
    `      <CreDtTm>${escapeXml(createdAt)}</CreDtTm>`,
    `      <NbOfTxs>${payments.length}</NbOfTxs>`,
    `      <CtrlSum>${fmt(ctrlSum)}</CtrlSum>`,
    `      <InitgPty><Nm>${escapeXml(debtorName)}</Nm></InitgPty>`,
    '    </GrpHdr>',
    '    <PmtInf>',
    `      <PmtInfId>${escapeXml(`${msgId}-01`.slice(0, 35))}</PmtInfId>`,
    '      <PmtMtd>TRF</PmtMtd>',
    '      <BtchBookg>true</BtchBookg>',
    `      <NbOfTxs>${payments.length}</NbOfTxs>`,
    `      <CtrlSum>${fmt(ctrlSum)}</CtrlSum>`,
    '      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>',
    `      <ReqdExctnDt>${escapeXml(execDate)}</ReqdExctnDt>`,
    `      <Dbtr><Nm>${escapeXml(debtorName)}</Nm></Dbtr>`,
    `      <DbtrAcct><Id><IBAN>${escapeXml(debtorIban)}</IBAN></Id><Ccy>EUR</Ccy></DbtrAcct>`,
    input.company.bic
      ? `      <DbtrAgt><FinInstnId><BIC>${escapeXml(input.company.bic.trim())}</BIC></FinInstnId></DbtrAgt>`
      : '      <DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>',
    '      <ChrgBr>SLEV</ChrgBr>',
    txXml,
    '    </PmtInf>',
    '  </CstmrCdtTrfInitn>',
    '</Document>',
    '',
  ].join('\n');
}

/** Остатък за плащане по фактура (с ДДС) */
export function getInvoiceRemainingEur(inv: ErpInvoice): number {
  if (inv.paymentStatus === 'paid_bank') return 0;
  if (inv.remainingAmountEur !== undefined && inv.remainingAmountEur !== null) {
    return roundEur(Number(inv.remainingAmountEur));
  }
  return roundEur(getInvoiceGrossAmount(inv) - Number(inv.paidAmountEur || 0));
}

function isInvoiceApprovedForPaymentLocal(inv: ErpInvoice): boolean {
  if (inv.threeWayMatch?.status !== 'matched' && inv.approvalStatus !== 'approved' && inv.approvalStatus !== 'urgent_approved') {
    return false;
  }
  if (inv.paymentStatus === 'blocked_claim') return false;
  if (inv.approvalStatus === 'approved' || inv.approvalStatus === 'urgent_approved') return true;
  return inv.approvalStatus === undefined && inv.paymentStatus === 'urgent';
}

export type PayablesAgingBucketKey = 'overdue' | 'due7' | 'due14' | 'due30' | 'dueLater';

export interface PayablesAgingDoc {
  kind: 'invoice' | 'act19';
  id: string;
  number: string;
  partnerId: string;
  dueDate: string;
  daysToDue: number;
  amountEur: number;
}

export interface PayablesAgingBucket {
  key: PayablesAgingBucketKey;
  label: string;
  totalEur: number;
  count: number;
  docs: PayablesAgingDoc[];
}

export const PAYABLES_AGING_LABELS: Record<PayablesAgingBucketKey, string> = {
  overdue: 'Просрочени',
  due7: 'До 7 дни',
  due14: '8–14 дни',
  due30: '15–30 дни',
  dueLater: 'Над 30 дни',
};

function daysDiffIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/**
 * Възрастов анализ на задълженията: одобрени неплатени/частично платени фактури (по остатък с ДДС)
 * и одобрени неплатени Акт 19 (по нето за плащане) в 5 кошници по падеж.
 */
export function computePayablesAging(input: {
  invoices: ErpInvoice[];
  act19List: ErpAct19[];
  todayIso: string;
  /** Срок за плащане на одобрен Акт 19 (дни от одобрението), по подразбиране 30 */
  act19TermsDays?: number;
}): { buckets: Record<PayablesAgingBucketKey, PayablesAgingBucket>; totalEur: number } {
  const keys: PayablesAgingBucketKey[] = ['overdue', 'due7', 'due14', 'due30', 'dueLater'];
  const buckets = Object.fromEntries(
    keys.map((k) => [k, { key: k, label: PAYABLES_AGING_LABELS[k], totalEur: 0, count: 0, docs: [] }])
  ) as unknown as Record<PayablesAgingBucketKey, PayablesAgingBucket>;
  const today = input.todayIso.slice(0, 10);
  const place = (doc: PayablesAgingDoc) => {
    const d = doc.daysToDue;
    const key: PayablesAgingBucketKey =
      d < 0 ? 'overdue' : d <= 7 ? 'due7' : d <= 14 ? 'due14' : d <= 30 ? 'due30' : 'dueLater';
    const b = buckets[key];
    b.docs.push(doc);
    b.count += 1;
    b.totalEur = roundEur(b.totalEur + doc.amountEur);
  };

  for (const inv of input.invoices || []) {
    if (inv.archived || inv.approvalStatus === 'rejected') continue;
    if (inv.paymentStatus === 'paid_bank') continue;
    if (!isInvoiceApprovedForPaymentLocal(inv)) continue;
    const amount = getInvoiceRemainingEur(inv);
    if (amount <= 0) continue;
    const due = (inv.dueDate || addDaysIso(inv.issuedAt, 30)).slice(0, 10);
    place({
      kind: 'invoice',
      id: inv.id,
      number: inv.number,
      partnerId: inv.supplierId,
      dueDate: due,
      daysToDue: daysDiffIso(today, due),
      amountEur: amount,
    });
  }
  const terms = input.act19TermsDays ?? 30;
  for (const act of input.act19List || []) {
    if (act.status !== 'approved') continue;
    const amount = roundEur(Number(act.netPayableEur || 0));
    if (amount <= 0) continue;
    const due = addDaysIso((act.approvedAt || act.createdAt).slice(0, 10), terms);
    place({
      kind: 'act19',
      id: act.id,
      number: act.code,
      partnerId: act.subcontractorId,
      dueDate: due,
      daysToDue: daysDiffIso(today, due),
      amountEur: amount,
    });
  }
  for (const k of keys) buckets[k].docs.sort((a, b) => a.daysToDue - b.daysToDue);
  const totalEur = roundEur(keys.reduce((s, k) => s + buckets[k].totalEur, 0));
  return { buckets, totalEur };
}

/**
 * Сглобява SEPA плащания за всички одобрени неплатени фактури и одобрени неплатени Акт 19.
 */
export function buildSepaPaymentsFromPayables(input: {
  invoices: ErpInvoice[];
  act19List: ErpAct19[];
  suppliers: ErpSupplier[];
  subcontractors: ErpSubcontractor[];
  invoiceIds?: string[];
  act19Ids?: string[];
}): SepaPaymentInput[] {
  const supMap = new Map(input.suppliers.map((s) => [s.id, s]));
  const subMap = new Map(input.subcontractors.map((s) => [s.id, s]));
  const out: SepaPaymentInput[] = [];
  for (const inv of input.invoices) {
    if (input.invoiceIds && !input.invoiceIds.includes(inv.id)) continue;
    if (inv.archived || inv.paymentStatus === 'paid_bank' || !isInvoiceApprovedForPaymentLocal(inv)) continue;
    const amount = getInvoiceRemainingEur(inv);
    if (amount <= 0) continue;
    const sup = supMap.get(inv.supplierId);
    out.push({
      endToEndId: inv.number,
      creditorName: sup?.name || inv.supplierId,
      creditorIban: sup?.iban || '',
      creditorBic: sup?.bic,
      amountEur: amount,
      remittance: `Плащане по фактура ${inv.number}`,
    });
  }
  for (const act of input.act19List) {
    if (input.act19Ids && !input.act19Ids.includes(act.id)) continue;
    if (act.status !== 'approved' || Number(act.netPayableEur || 0) <= 0) continue;
    const sub = subMap.get(act.subcontractorId);
    out.push({
      endToEndId: act.code,
      creditorName: sub?.name || act.subcontractorId,
      creditorIban: sub?.iban || '',
      creditorBic: sub?.bic,
      amountEur: roundEur(act.netPayableEur),
      remittance: `Плащане по Акт 19 ${act.code} (${act.period})`,
    });
  }
  return out;
}

/**
 * Проверка на български ЕИК (БУЛСТАТ) по официалния алгоритъм с контролна цифра (9 и 13 цифри).
 */
export function validateBulgarianEik(eik: string): { valid: boolean; normalized: string; error?: string } {
  const normalized = (eik || '').replace(/\s+/g, '').replace(/^BG/i, '');
  if (!/^\d+$/.test(normalized) || (normalized.length !== 9 && normalized.length !== 13)) {
    return { valid: false, normalized, error: 'ЕИК трябва да съдържа точно 9 или 13 цифри.' };
  }
  const d = normalized.split('').map(Number);
  const check9 = (): number => {
    let s = 0;
    for (let i = 0; i < 8; i++) s += d[i] * (i + 1);
    let r = s % 11;
    if (r === 10) {
      s = 0;
      for (let i = 0; i < 8; i++) s += d[i] * (i + 3);
      r = s % 11;
      if (r === 10) r = 0;
    }
    return r;
  };
  if (check9() !== d[8]) {
    return { valid: false, normalized, error: 'Невалидна контролна цифра на ЕИК.' };
  }
  if (normalized.length === 13) {
    const w1 = [2, 7, 3, 5];
    const w2 = [4, 9, 5, 7];
    let s = 0;
    for (let i = 0; i < 4; i++) s += d[8 + i] * w1[i];
    let r = s % 11;
    if (r === 10) {
      s = 0;
      for (let i = 0; i < 4; i++) s += d[8 + i] * w2[i];
      r = s % 11;
      if (r === 10) r = 0;
    }
    if (r !== d[12]) {
      return { valid: false, normalized, error: 'Невалидна контролна цифра на 13-цифрения ЕИК.' };
    }
  }
  return { valid: true, normalized };
}

/** Формати на ДДС номера в ЕС (опростени, по държава) */
const EU_VAT_PATTERNS: Record<string, RegExp> = {
  AT: /^U\d{8}$/, BE: /^[01]\d{9}$/, CY: /^\d{8}[A-Z]$/, CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/,
  EE: /^\d{9}$/, EL: /^\d{9}$/, ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^\d{8}$/, FR: /^[A-Z0-9]{2}\d{9}$/,
  HR: /^\d{11}$/, HU: /^\d{8}$/, IE: /^\d[A-Z0-9+*]\d{5}[A-Z]{1,2}$/, IT: /^\d{11}$/, LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/, LV: /^\d{11}$/, MT: /^\d{8}$/, NL: /^\d{9}B\d{2}$/, PL: /^\d{10}$/, PT: /^\d{9}$/,
  RO: /^\d{2,10}$/, SE: /^\d{12}$/, SI: /^\d{8}$/, SK: /^\d{10}$/,
};

/**
 * Проверка на ДДС номер: `BG` + валиден ЕИК (по желание съвпадащ с подадения ЕИК)
 * или валиден формат на ДДС номер от друга държава членка на ЕС.
 */
export function validateVatNumber(
  vatNo: string,
  eik?: string
): { valid: boolean; normalized: string; error?: string } {
  const normalized = (vatNo || '').replace(/[\s.-]+/g, '').toUpperCase();
  if (!normalized) return { valid: false, normalized, error: 'Липсва ДДС номер.' };
  const cc = normalized.slice(0, 2);
  const rest = normalized.slice(2);
  if (cc === 'BG') {
    const eikCheck = validateBulgarianEik(rest);
    if (!eikCheck.valid) {
      return { valid: false, normalized, error: `ДДС номерът не съдържа валиден ЕИК: ${eikCheck.error}` };
    }
    if (eik && validateBulgarianEik(eik).normalized !== eikCheck.normalized) {
      return { valid: false, normalized, error: 'ДДС номерът не съответства на ЕИК на контрагента.' };
    }
    return { valid: true, normalized };
  }
  const pattern = EU_VAT_PATTERNS[cc];
  if (!pattern) return { valid: false, normalized, error: 'Непознат префикс на държава за ДДС номер.' };
  return pattern.test(rest)
    ? { valid: true, normalized }
    : { valid: false, normalized, error: `Невалиден формат на ДДС номер за ${cc}.` };
}

/** Линкове за бърза проверка на фирма по ЕИК / ДДС номер */
export function buildCompanyLookupLinks(eik: string, vatNo?: string): { registryUrl: string; viesUrl: string } {
  const normalized = (eik || '').replace(/\D+/g, '');
  const vat = (vatNo || (normalized ? `BG${normalized}` : '')).replace(/\s+/g, '').toUpperCase();
  return {
    registryUrl: `https://portal.registryagency.bg/CR/Reports/VerificationPersonOrg?uic=${encodeURIComponent(normalized)}`,
    viesUrl: `https://ec.europa.eu/taxation_customs/vies/#/vat-validation-result?memberStateCode=${encodeURIComponent(vat.slice(0, 2))}&number=${encodeURIComponent(vat.slice(2))}`,
  };
}
