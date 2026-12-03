import type { ErpCompanyProfile } from './types';
import { DEFAULT_COMPANY_PROFILE } from './codeGenerator';

export interface SimpleDocTable {
  title?: string;
  headers: string[];
  rows: string[][];
}

export interface ExtractedSupplierRequisites {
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
}

function cleanDigits(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/^BG\s*/i, '')
    .replace(/\D/g, '');
}

function cleanSpaces(raw?: string | null): string {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

function normalizeIbanClean(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw)
    .replace(/\s+(?:bic|swift|бик|банка|bank|валута|при)(?=$|[\s:.,;#№/-]).*$/i, '')
    .trim();
  const s = trimmed.replace(/\s+/g, '').toUpperCase();
  if (s.startsWith('BG')) {
    const bgMatch = s.match(/^(BG\d{2}[A-Z]{4}[A-Z0-9]{14})$/);
    return bgMatch ? bgMatch[1] : undefined;
  }
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return s;
  return undefined;
}

function normalizeBicClean(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const s = String(raw).replace(/\s+/g, '').toUpperCase();
  if (/^[A-Z]{6}[A-Z0-9]{2,5}$/.test(s)) return s;
  return undefined;
}

/**
 * Проверява дали даден текст, име или ЕИК принадлежи на купувача/получателя (Артекс Инженеринг АД),
 * за да не бъде никога объркан с доставчика по входяща фактура.
 */
export function isBuyerOwnCompanyIdentity(
  candidate: {
    name?: string | null;
    eik?: string | null;
    vatNumber?: string | null;
    iban?: string | null;
  },
  companyProfile?: Partial<ErpCompanyProfile>
): boolean {
  const buyerEik = cleanDigits(companyProfile?.eik || DEFAULT_COMPANY_PROFILE.eik);
  const buyerIban = normalizeIbanClean(companyProfile?.iban || DEFAULT_COMPANY_PROFILE.iban);
  const candEik = cleanDigits(candidate.eik || candidate.vatNumber);
  if (buyerEik && candEik && candEik === buyerEik) {
    return true;
  }
  const candIban = normalizeIbanClean(candidate.iban);
  if (buyerIban && candIban && candIban === buyerIban) {
    return true;
  }
  const nameLow = cleanSpaces(candidate.name).toLowerCase();
  if (!nameLow) return false;
  if (/артекс\s+инженеринг|\barteks\s+engineering\b|^артекс\s+(?:ад|еоод|оод)$/i.test(nameLow)) {
    return true;
  }
  const customBuyerName = cleanSpaces(companyProfile?.legalName).toLowerCase();
  if (customBuyerName && customBuyerName.length >= 5 && nameLow === customBuyerName) {
    return true;
  }
  return false;
}

const SUPPLIER_HEADER_RX =
  /^(?:доставчик|изпълнител|продавач|издател|оферент|supplier|vendor|seller)(?=$|[\s:.,;#№/-])\s*[:.-]?\s*(.*)$/i;
const BUYER_HEADER_RX =
  /^(?:получател|купувач|възложител|клиент|платец|buyer|customer|recipient|client)(?=$|[\s:.,;#№/-])\s*[:.-]?\s*(.*)$/i;
const ITEMS_SECTION_START_RX =
  /^(?:№\s*(?:по\s*ред)?(?=$|[\s:.,;#/-])|код\s*(?:на\s*артикул|[;|])|наименование\s+на\s+стоката|описание\s+на\s+стоките|стока\s*\/\s*услуга|данъчна\s+основа\s*[:=]|сума\s+за\s+плащане\s*[:=])/i;

function extractColumnFromTwoColumnTables(tables: SimpleDocTable[]): string[] {
  const collected: string[] = [];
  for (const tbl of tables) {
    const allRows = [tbl.headers, ...tbl.rows].filter((r) => Array.isArray(r) && r.length >= 2);
    if (allRows.length === 0) continue;

    let supplierCol = -1;
    let buyerCol = -1;
    let headerRowIdx = -1;

    for (let r = 0; r < Math.min(allRows.length, 8); r += 1) {
      const row = allRows[r];
      for (let c = 0; c < row.length; c += 1) {
        const cell = cleanSpaces(row[c]);
        if (SUPPLIER_HEADER_RX.test(cell)) supplierCol = c;
        if (BUYER_HEADER_RX.test(cell)) buyerCol = c;
      }
      if (supplierCol >= 0 && buyerCol >= 0 && supplierCol !== buyerCol) {
        headerRowIdx = r;
        break;
      }
      supplierCol = -1;
      buyerCol = -1;
    }

    if (supplierCol >= 0 && headerRowIdx >= 0) {
      const headerCell = cleanSpaces(allRows[headerRowIdx][supplierCol]);
      const inlineAfterHeader = headerCell.replace(SUPPLIER_HEADER_RX, '$1').trim();
      if (inlineAfterHeader) {
        collected.push(inlineAfterHeader);
      }
      for (let r = headerRowIdx + 1; r < allRows.length; r += 1) {
        const rowJoined = allRows[r].map((x) => cleanSpaces(x)).join(' ');
        if (ITEMS_SECTION_START_RX.test(rowJoined)) break;
        const cellVal = cleanSpaces(allRows[r][supplierCol]);
        if (cellVal) collected.push(cellVal);
      }
    }
  }
  return collected;
}

function isolateSupplierLinesFromText(fullText: string): {
  supplierLines: string[];
  footerBankLines: string[];
} {
  const rawLines = String(fullText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const supplierLines: string[] = [];
  const footerBankLines: string[] = [];

  let mode: 'neutral' | 'supplier' | 'buyer' | 'items' = 'neutral';
  let sideBySideSupplierIdx: number | null = null;
  let sideBySideSeparator: RegExp | null = null;

  for (const line of rawLines) {
    const pipeParts = line.includes('|')
      ? line
          .split('|')
          .map((p) => p.trim())
          .filter((p, idx, arr) => !(p === '' && (idx === 0 || idx === arr.length - 1)))
      : null;
    const tabParts = !pipeParts && line.includes('\t') ? line.split('\t').map((p) => p.trim()) : null;
    const wideSpaceParts =
      !pipeParts && !tabParts && /\S\s{3,}\S/.test(line)
        ? line.split(/\s{3,}/).map((p) => p.trim())
        : null;

    const cols = pipeParts || tabParts || wideSpaceParts;
    if (cols && cols.length >= 2) {
      const supIdx = cols.findIndex((c) => SUPPLIER_HEADER_RX.test(c));
      const buyIdx = cols.findIndex((c) => BUYER_HEADER_RX.test(c));
      if (supIdx >= 0 && buyIdx >= 0 && supIdx !== buyIdx) {
        sideBySideSupplierIdx = supIdx;
        sideBySideSeparator = pipeParts ? /\|/ : tabParts ? /\t/ : /\s{3,}/;
        const afterHdr = cols[supIdx].replace(SUPPLIER_HEADER_RX, '$1').trim();
        if (afterHdr && afterHdr !== '---') {
          supplierLines.push(afterHdr);
        }
        mode = 'supplier';
        continue;
      }

      if (sideBySideSupplierIdx !== null && sideBySideSeparator) {
        if (cols.every((c) => /^-+$/.test(c))) continue;
        if (ITEMS_SECTION_START_RX.test(cols[0]) || (cols.length >= 4 && /мярка|к-во|количество|ед\.?\s*цена/i.test(line))) {
          sideBySideSupplierIdx = null;
          sideBySideSeparator = null;
          mode = 'items';
          continue;
        }
        if (cols[sideBySideSupplierIdx]) {
          supplierLines.push(cols[sideBySideSupplierIdx]);
          continue;
        }
      }
    }

    if (SUPPLIER_HEADER_RX.test(line)) {
      mode = 'supplier';
      sideBySideSupplierIdx = null;
      const rest = line.replace(SUPPLIER_HEADER_RX, '$1').trim();
      if (rest) supplierLines.push(rest);
      continue;
    }

    if (BUYER_HEADER_RX.test(line)) {
      mode = 'buyer';
      sideBySideSupplierIdx = null;
      continue;
    }

    if (ITEMS_SECTION_START_RX.test(line) || (line.includes(';') && /мярка|количество|стойност/i.test(line))) {
      mode = 'items';
      sideBySideSupplierIdx = null;
      continue;
    }

    if (mode === 'supplier') {
      supplierLines.push(line);
    } else if (mode === 'items' || mode === 'neutral') {
      if (/(?:iban|bic|swift|банка|банкова\s+сметка|тел\.?|телефон|имейл|e-?mail)/i.test(line)) {
        footerBankLines.push(line);
      }
    }
  }

  return { supplierLines, footerBankLines };
}

function stripTrailingRequisiteLabels(rawName: string): string {
  return rawName
    .replace(
      /\s*[,;|·]\s*(?:еик|булстат|ид\.?\s*№|ддс|зддс|vat|адрес|седалище|мол)(?=$|[\s:.,;#№/-]).*$/i,
      ''
    )
    .replace(/^[:.\-\s]+|[,;:\s]+$/g, '')
    .trim();
}

/**
 * Детерминирано извличане на пълните реквизити на ДОСТАВЧИКА от текст и таблици на фактура,
 * със строга изолация от секцията ПОЛУЧАТЕЛ („АРТЕКС ИНЖЕНЕРИНГ“ АД).
 */
export function extractSupplierRequisitesFromText(
  fullText: string,
  allTables: SimpleDocTable[] = [],
  companyProfile?: Partial<ErpCompanyProfile>
): ExtractedSupplierRequisites {
  const tableSupplierLines = extractColumnFromTwoColumnTables(allTables);
  const { supplierLines, footerBankLines } = isolateSupplierLinesFromText(fullText);

  const primaryBlockLines = [...tableSupplierLines, ...supplierLines].filter(
    (l) => !isBuyerOwnCompanyIdentity({ name: l, eik: l, iban: l }, companyProfile)
  );

  // Ако в документа няма изричен етикет "ДОСТАВЧИК:", филтрираме всички редове извън купувача Артекс
  const fallbackFilteredLines =
    primaryBlockLines.length > 0
      ? []
      : String(fullText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(
            (l) =>
              l.length > 0 &&
              !BUYER_HEADER_RX.test(l) &&
              !isBuyerOwnCompanyIdentity({ name: l, eik: l, iban: l }, companyProfile)
          );

  const supText = [...primaryBlockLines, ...fallbackFilteredLines].join('\n');
  const supAndFooterText = [...primaryBlockLines, ...fallbackFilteredLines, ...footerBankLines].join('\n');

  // 1. Име на доставчика
  let supplierName: string | undefined;
  if (primaryBlockLines.length > 0) {
    for (const ln of primaryBlockLines) {
      if (
        /^(?:еик|булстат|ид\.?\s*№|ддс|зддс|vat|адрес|седалище|мол|тел\.?|телефон|имейл|e-?mail|банка|iban|bic)(?=$|[\s:.,;#№/-])/i.test(
          ln
        )
      ) {
        continue;
      }
      const cleaned = stripTrailingRequisiteLabels(ln.replace(/^(?:фирма|наименование)\s*[:.-]\s*/i, ''));
      if (cleaned.length >= 3 && !isBuyerOwnCompanyIdentity({ name: cleaned }, companyProfile)) {
        supplierName = cleaned;
        break;
      }
    }
  }
  if (!supplierName) {
    const inlineMatch = String(fullText || '').match(
      /(?:доставчик|изпълнител|продавач|издател|оферент)\s*[:.-]\s*([^\n\r|;]{3,100})/i
    );
    if (inlineMatch?.[1]) {
      const cand = stripTrailingRequisiteLabels(inlineMatch[1]);
      if (cand.length >= 3 && !isBuyerOwnCompanyIdentity({ name: cand }, companyProfile)) {
        supplierName = cand;
      }
    }
  }
  if (!supplierName && fallbackFilteredLines.length > 0) {
    const legalEntityLine = fallbackFilteredLines.find(
      (ln) =>
        /(?:^|[^а-яa-z0-9])(?:еоод|оод|еад|ад|ет|дззд)(?=$|[^а-яa-z0-9])/i.test(ln) &&
        !/^(?:получател|купувач|възложител|обект|фактура|оферта|договор)(?=$|[\s:.,;#№/-])/i.test(ln) &&
        !isBuyerOwnCompanyIdentity({ name: ln }, companyProfile)
    );
    if (legalEntityLine) {
      const cand = stripTrailingRequisiteLabels(legalEntityLine);
      if (cand.length >= 3) supplierName = cand;
    }
  }

  // 2. ЕИК на доставчика (9 или 13 цифри, никога на Артекс)
  let supplierEik: string | undefined;
  const eikRegex = /(?:еик|булстат|еик\s*\/\s*булстат|uic|eik)\s*[:.#№/-]*\s*((?:BG\s*)?[\d\s]{9,17})/gi;
  let m: RegExpExecArray | null;
  while ((m = eikRegex.exec(supText)) !== null) {
    const digits = cleanDigits(m[1]);
    if ((digits.length === 9 || digits.length === 13) && !isBuyerOwnCompanyIdentity({ eik: digits }, companyProfile)) {
      supplierEik = digits;
      break;
    }
  }

  // 3. ИД № по ЗДДС (ДДС номер)
  let supplierVatNumber: string | undefined;
  const vatRegex =
    /(?:ид\.?\s*№?\s*по\s*зддс|ин\s*по\s*зддс|ддс\s*(?:№|номер|ид)?|зддс\s*№?|vat(?:\s*(?:no|id)\.?)?)\s*[:.#№/-]*\s*(BG\s*[\d\s]{9,15}|[A-Z]{2}\s*[A-Z0-9]{8,12})\b/gi;
  while ((m = vatRegex.exec(supText)) !== null) {
    const rawPart = m[1].replace(/\s+(?:iban|bic|swift|мол|тел|eik|uic)\b.*$/i, '');
    const compact = rawPart.replace(/\s+/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const vatMatch = compact.startsWith('BG')
      ? compact.match(/^(BG\d{9,13})$/)
      : compact.match(/^([A-Z]{2}[A-Z0-9]{8,12})$/);
    if (vatMatch?.[1] && !isBuyerOwnCompanyIdentity({ vatNumber: vatMatch[1] }, companyProfile)) {
      supplierVatNumber = vatMatch[1];
      break;
    }
  }
  if (!supplierVatNumber) {
    const bareBgVat = supText.match(/\b(BG\s*\d{9,10})\b/i);
    if (bareBgVat?.[1]) {
      const compact = bareBgVat[1].replace(/\s+/g, '').toUpperCase();
      if (!isBuyerOwnCompanyIdentity({ vatNumber: compact }, companyProfile)) {
        supplierVatNumber = compact;
      }
    }
  }
  if (!supplierEik && supplierVatNumber && /^BG\d{9,13}$/.test(supplierVatNumber)) {
    supplierEik = supplierVatNumber.slice(2);
  }
  if (!supplierVatNumber && supplierEik && (supplierEik.length === 9 || supplierEik.length === 13)) {
    if (/зддс|ддс\s*20\s*%|начислен\s+ддс/i.test(fullText)) {
      supplierVatNumber = `BG${supplierEik}`;
    }
  }

  // 4. Адрес по регистрация
  let supplierAddress: string | undefined;
  const addrMatch = supText.match(
    /(?:адрес(?:\s+по\s+регистрация|\s+на\s+управление)?|седалище(?:\s+и\s+адрес(?:\s+на\s+управление)?)?)\s*[:.-]\s*([^\n\r|;]{4,140})/i
  );
  if (addrMatch?.[1]) {
    const cleanAddr = cleanSpaces(
      addrMatch[1].replace(
        /\s*[,;]\s*(?:мол|тел\.?|телефон|имейл|e-?mail|банка|iban)(?=$|[\s:.,;#№/-]).*$/i,
        ''
      )
    );
    if (cleanAddr.length >= 4 && !/климент\s+охридски/i.test(cleanAddr)) {
      supplierAddress = cleanAddr;
    }
  } else if (primaryBlockLines.length > 0) {
    const cityLine = primaryBlockLines.find(
      (ln) =>
        /^(?:гр\.|с\.|бул\.|ул\.|ж\.к\.|кв\.)\s*/i.test(ln) &&
        !/климент\s+охридски/i.test(ln)
    );
    if (cityLine) supplierAddress = cleanSpaces(cityLine);
  }

  // 5. МОЛ
  let supplierMol: string | undefined;
  const molMatch = supText.match(
    /(?:мол|м\.о\.л\.?|материално\s+отговорно\s+лице|управител|представляващ)\s*[:.-]\s*([^\n\r|;]{3,90})/i
  );
  if (molMatch?.[1]) {
    const cleanMol = cleanSpaces(
      molMatch[1].replace(
        /\s*[,;]\s*(?:тел\.?|телефон|имейл|e-?mail|банка|iban)(?=$|[\s:.,;#№/-]).*$/i,
        ''
      )
    );
    if (cleanMol.length >= 3 && !/пламен\s+мирянов/i.test(cleanMol)) {
      supplierMol = cleanMol;
    }
  }

  // 6. Телефон
  let supplierPhone: string | undefined;
  const phoneMatch = supAndFooterText.match(
    /(?:тел\.?|телефон|моб\.?|gsm|phone)\s*[:.-]?\s*(\+?\d[\d\s()/.-]{6,22}\d)/i
  );
  if (phoneMatch?.[1]) {
    const candPhone = cleanSpaces(phoneMatch[1]);
    if (!candPhone.replace(/\D/g, '').endsWith('29625588')) {
      supplierPhone = candPhone;
    }
  }

  // 7. Имейл
  let supplierEmail: string | undefined;
  const emailRegex = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
  while ((m = emailRegex.exec(supAndFooterText)) !== null) {
    const em = m[1].trim().toLowerCase();
    if (!em.endsWith('@arteks.net') && !em.endsWith('@arteks.bg')) {
      supplierEmail = em;
      break;
    }
  }

  // 8. IBAN, BIC и Банка
  let supplierIban: string | undefined;
  const ibanLabeledRegex =
    /(?:iban|банкова\s+сметка|разплащателна\s+сметка)\s*[:.#№-]?\s*(BG\s*\d{2}\s*[A-Z]{4}(?:\s*[A-Z0-9]){14}|[A-Z]{2}\s*\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?)\b/gi;
  while ((m = ibanLabeledRegex.exec(supAndFooterText)) !== null) {
    const normIban = normalizeIbanClean(m[1]);
    if (normIban && !isBuyerOwnCompanyIdentity({ iban: normIban }, companyProfile)) {
      supplierIban = normIban;
      break;
    }
  }
  if (!supplierIban) {
    const bareBgIbanRegex = /\b(BG\d{2}\s*[A-Z]{4}(?:\s*[A-Z0-9]){14})\b/g;
    while ((m = bareBgIbanRegex.exec(supAndFooterText)) !== null) {
      const normIban = normalizeIbanClean(m[1]);
      if (normIban && !isBuyerOwnCompanyIdentity({ iban: normIban }, companyProfile)) {
        supplierIban = normIban;
        break;
      }
    }
  }

  let supplierBic: string | undefined;
  const bicMatch = supAndFooterText.match(/(?:bic|swift|бик)\s*[:.-]?\s*([A-Z]{6}[A-Z0-9]{2,5})\b/i);
  if (bicMatch?.[1]) {
    supplierBic = normalizeBicClean(bicMatch[1]);
  }

  let supplierBankName: string | undefined;
  const bankMatch = supAndFooterText.match(
    /(?:обслужваща\s+банка|при\s+банка|банка|bank)\s*[:.-]\s*([^\n\r|;]{3,90})/i
  );
  if (bankMatch?.[1]) {
    const cleanBank = cleanSpaces(
      bankMatch[1].replace(/\s*[,;]?\s*(?:iban|bic|swift|сметка)(?=$|[\s:.,;#№/-]).*$/i, '')
    );
    if (cleanBank.length >= 3) {
      supplierBankName = cleanBank;
    }
  }

  return {
    supplierName,
    supplierEik,
    supplierVatNumber,
    supplierAddress,
    supplierMol,
    supplierPhone,
    supplierEmail,
    supplierBankName,
    supplierIban,
    supplierBic,
  };
}
