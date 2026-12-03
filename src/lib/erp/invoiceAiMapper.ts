import {
  type ActorContext,
  type ErpBrigade,
  type ErpCompanyProfile,
  type ErpMaterial,
  type ErpOrder,
  type ErpSite,
  type ErpStateSnapshot,
  type ErpSupplier,
  type ErpWarehouse,
  ValidationError,
} from './types';
import type { AiInvoiceParseResult, AiParsedInvoiceLine } from './geminiClient';
import { findDuplicateEik } from './codeGenerator';
import { type ErpEngine, getDocumentLines } from './engine';
import { matchOfferLineToCatalog } from './offerMatcher';
import { isBuyerOwnCompanyIdentity } from './supplierExtractor';
import { resolveSiteAndWarehouseFromText } from './universalDocReader';
import { validateBulgarianEik } from './vatAndBank';

export interface UnknownSupplierDraft {
  name: string;
  eik: string;
  vatNumber?: string;
  registeredAddress?: string;
  molName?: string;
  phone?: string;
  email?: string;
  bankName?: string;
  iban?: string;
  bic?: string;
}

export interface MappedInvoiceLineDraft {
  materialId: string;
  vendorSkuCode?: string;
  vendorDescription: string;
  vendorUnit: string;
  isServiceLine: boolean;
  qty: number;
  qtyOrdered: number;
  qtyRemaining: number;
  qtyReceived: number;
  unitPriceEur: number;
  lineTotalEur: number;
  originalUnitPrice?: number;
  originalCurrency?: 'EUR' | 'BGN';
  aiRawDescription: string;
  aiConfidencePct: number;
}

export interface ReconciledInvoiceResult {
  supplierId: string;
  matchedSupplier?: ErpSupplier;
  unknownSupplierDraft: UnknownSupplierDraft | null;
  orderId: string;
  matchedOrder?: ErpOrder;
  siteId: string;
  warehouseId: string;
  levelCode?: string;
  brigadeId?: string;
  siteUnspecifiedWarning: boolean;
  documentNumber?: string;
  docDateIso?: string;
  docDateBg?: string;
  mappedLines: MappedInvoiceLineDraft[];
}

/**
 * Нормализира ЕИК / ДДС № до чисти цифри (без префикс BG, интервали или тирета).
 */
export function normalizeEikDigits(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/^BG\s*/i, '')
    .replace(/\D/g, '');
}

/**
 * Почиства фирмено наименование от кавички и правна форма за точно сравнение по име.
 */
export function normalizeCompanyStem(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .toLowerCase()
    .replace(/[„“"«»'`’]/g, ' ')
    .replace(/[.,;:()[\]/\\|-]+/g, ' ')
    .replace(
      /\b(еоод|оод|еад|ад|ет|дззд|сд|кд|кооперация|eood|ood|ead|ad|ltd|llc|gmbh|inc)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Форматира ISO дата (YYYY-MM-DD) или произволен валиден низ в български формат ДД.ММ.ГГГГ,
 * независимо от системния локал на браузъра/ОС.
 */
export function formatDateBg(raw?: string | null): string {
  if (!raw) return '';
  const iso = parseDateBgToIso(raw);
  if (iso) {
    const [yyyy, mm, dd] = iso.split('-');
    return `${dd}.${mm}.${yyyy}`;
  }
  return String(raw).trim();
}

/**
 * Преобразува дата от ДД.ММ.ГГГГ (или ДД/ММ/ГГГГ, YYYY-MM-DD, ISO timestamp) към YYYY-MM-DD.
 */
export function parseDateBgToIso(raw?: string | null): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // ISO YYYY-MM-DD or YYYY-MM-DDTHH:mm...
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  // BG DD.MM.YYYY / DD/MM/YYYY / DD-MM-YYYY
  const bgMatch = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (bgMatch) {
    const d = Number(bgMatch[1]);
    const m = Number(bgMatch[2]);
    const y = Number(bgMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  return null;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Търси доставчик в справочника ПЪРВО по нормализиран ЕИК (без BG и интервали),
 * и СЛЕД ТОВА по име (само ако няма конфликт с друг ЕИК).
 */
export function matchSupplierFromInvoice(
  suppliers: ErpSupplier[],
  extractedName?: string,
  extractedEik?: string
): ErpSupplier | undefined {
  const active = suppliers.filter((s) => !s.archived);
  const cleanEik = normalizeEikDigits(extractedEik);

  // 1) Абсолютен приоритет: съвпадение по нормализиран ЕИК / ДДС №
  if (cleanEik.length >= 8) {
    const byEik = active.find(
      (s) =>
        normalizeEikDigits(s.eik) === cleanEik ||
        normalizeEikDigits(s.vatNumber) === cleanEik
    );
    if (byEik) return byEik;
  }

  // 2) Съвпадение по почистено фирмено име САМО ако фактурата няма различен ЕИК
  const targetStem = normalizeCompanyStem(extractedName);
  if (targetStem.length < 3) return undefined;

  return active.find((s) => {
    const supEik = normalizeEikDigits(s.eik);
    // Ако от фактурата е разчетен валиден ЕИК и доставчикът в базата има ДРУГ ЕИК, не ги приравняваме по име!
    if (cleanEik.length >= 8 && supEik.length >= 8 && cleanEik !== supEik) {
      return false;
    }
    const supStem = normalizeCompanyStem(s.name);
    if (!supStem || supStem.length < 3) return false;
    if (supStem === targetStem) return true;
    if (supStem.length >= 5 && targetStem.length >= 5) {
      const supWords = supStem.split(' ');
      const targetWords = targetStem.split(' ');
      const allSupInTarget = supWords.every((w) => targetWords.includes(w));
      const allTargetInSup = targetWords.every((w) => supWords.includes(w));
      return allSupInTarget || allTargetInSup;
    }
    return false;
  });
}

/**
 * Разпознава транспортни, товаро-разтоварни и съпътстващи услуги във фактура,
 * които не трябва да се приравняват сляпо към физически строителни материали.
 */
export function isTransportOrServiceDescription(
  rawDescription: string,
  unit?: string
): boolean {
  const desc = String(rawDescription || '').toLowerCase();
  const u = String(unit || '').toLowerCase().trim();
  if (u === 'усл.' || u === 'усл' || u === 'услуга' || u === 'курс') {
    return true;
  }
  return /(?:^|[^а-яa-z])(транспорт|транспортна\s+услуга|транспортни\s+услуги|автотранспорт|превоз|доставка\s+с\s+кран|услуга\s+с\s+кран|манипулация\s+с\s+кран|товаро\s*-?\s*разтовар|разтоварване|куриерска\s+услуга|логистична\s+услуга)(?:$|[^а-яa-z])/i.test(
    desc
  );
}

function normalizeUnitFamily(rawUnit?: string): string {
  const u = String(rawUnit || '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, '')
    .trim();
  if (['бр', 'бр.', 'брой', 'броя', 'pcs', 'pc'].includes(u)) return 'pcs';
  if (['т', 'тон', 'тона', 't'].includes(u)) return 'ton';
  if (['кг', 'kg'].includes(u)) return 'kg';
  if (['м2', 'м²', 'квм', 'm2'].includes(u)) return 'm2';
  if (['м3', 'м³', 'кубм', 'm3'].includes(u)) return 'm3';
  if (['м', 'лм', 'мл', 'm', 'lm'].includes(u)) return 'lm';
  if (['торба', 'торби', 'чувал'].includes(u)) return 'bag';
  if (['палет', 'палета', 'палети', 'pal'].includes(u)) return 'pallet';
  if (['ролка', 'ролки', 'руло'].includes(u)) return 'roll';
  return u || 'pcs';
}

function areUnitsCompatibleForAutoMatch(
  invoiceUnit: string | undefined,
  mat: ErpMaterial
): boolean {
  if (!invoiceUnit || !invoiceUnit.trim()) return true;
  const invFam = normalizeUnitFamily(invoiceUnit);
  const matFam = normalizeUnitFamily(mat.unit);
  if (invFam === matFam) return true;
  if (mat.secondaryUnit && normalizeUnitFamily(mat.secondaryUnit) === invFam) return true;
  // кг <-> т са съвместими при арматура/метали само ако артикулът е същият
  if ((invFam === 'kg' && matFam === 'ton') || (invFam === 'ton' && matFam === 'kg')) {
    return true;
  }
  return false;
}

/**
 * Прецизно мапване на ред от входяща фактура към каталога БЕЗ сляпо приравняване към
 * несвързан артикул (напр. ARM-0001) и без грешно мапване на транспортни услуги.
 */
export function matchInvoiceLineToCatalogStrict(
  item: {
    skuCode?: string;
    rawDescription: string;
    unit?: string;
    confidencePct?: number;
  },
  state: Pick<ErpStateSnapshot, 'materials'> & {
    kssMappingRules?: ErpStateSnapshot['kssMappingRules'];
  }
): {
  material?: ErpMaterial;
  isServiceLine: boolean;
  confidence: number;
} {
  const isService = isTransportOrServiceDescription(item.rawDescription, item.unit);
  const activeMats = state.materials.filter((m) => !m.archived);

  // 1) Ако има точен наш вътрешен SKU код (напр. ARM-0001), мапваме директно
  if (item.skuCode && item.skuCode.trim()) {
    const cleanSku = item.skuCode.trim().toUpperCase();
    const exactCodeMat = activeMats.find((m) => m.code.trim().toUpperCase() === cleanSku);
    if (exactCodeMat) {
      return {
        material: exactCodeMat,
        isServiceLine: false,
        confidence: 100,
      };
    }
  }

  // Транспортните/логистични услуги не се приравняват към строителни материали
  if (isService) {
    return {
      material: undefined,
      isServiceLine: true,
      confidence: item.confidencePct ?? 95,
    };
  }

  // 2) Проверка през речника (supplierMappings / kssMappingRules / точно име), но САМО при висока сигурност!
  // Подаваме само rawDescription ако skuCode е външен доставчиков номер (напр. "104521"), за да не пречи на токените
  const matched = matchOfferLineToCatalog(item.rawDescription, state, item.skuCode);
  if (!matched.material) {
    return {
      material: undefined,
      isServiceLine: false,
      confidence: item.confidencePct ?? 90,
    };
  }

  // Приемаме директни съвпадения от речник / точно име / SKU (confidence >= 94)
  if (matched.confidence >= 94) {
    if (matched.confidence < 100 && !areUnitsCompatibleForAutoMatch(item.unit, matched.material)) {
      return {
        material: undefined,
        isServiceLine: false,
        confidence: item.confidencePct ?? 88,
      };
    }
    return {
      material: matched.material,
      isServiceLine: false,
      confidence: Math.min(100, Math.round((matched.confidence + (item.confidencePct ?? 95)) / 2)),
    };
  }

  // За размито (fuzzy) съвпадение изискваме поне 2 смислови думи с точно припокриване и съвместима мярка,
  // за да не се приравнява сляпо напр. "Лепило за топлоизолация" към "Топлоизолация EPS" или непозната тухла към друга!
  const stopWords = new Set(['за', 'на', 'от', 'със', 'без', 'тип', 'клас', 'размер', 'брой', 'палет']);
  const extractWords = (txt: string) =>
    txt
      .toLowerCase()
      .replace(/[^a-zа-я0-9]+/gi, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w));

  const rawWords = extractWords(item.rawDescription);
  const matWords = extractWords(matched.material.name);
  const exactWordHits = matWords.filter((mw) => rawWords.includes(mw)).length;
  const headNounMatches =
    rawWords.length > 0 &&
    matWords.length > 0 &&
    rawWords[0].slice(0, 5) === matWords[0].slice(0, 5);

  if (
    matched.confidence >= 84 &&
    exactWordHits >= 2 &&
    headNounMatches &&
    areUnitsCompatibleForAutoMatch(item.unit, matched.material)
  ) {
    return {
      material: matched.material,
      isServiceLine: false,
      confidence: Math.min(92, matched.confidence),
    };
  }

  return {
    material: undefined,
    isServiceLine: false,
    confidence: item.confidencePct ?? 90,
  };
}

function isNegatedSiteHint(raw?: string): boolean {
  if (!raw) return true;
  const s = raw.trim();
  if (!s) return true;
  return /^(?:няма|не\s+е\s+посоч\w*|непосоч\w*|липсва|неизвест\w*|няма\s+данни|none|null|n\/a|unspecified|-)$/i.test(
    s
  );
}

function extractExplicitOrderCodeFromInvoice(parsed: AiInvoiceParseResult): string | null {
  const candidates = [parsed.explicitOrderNumber, parsed.notes].filter(Boolean) as string[];
  for (const text of candidates) {
    const m = text.match(/\b(ПОР-[A-ZА-Я0-9-]+)\b/iu);
    if (m?.[1]) return m[1].toUpperCase();
  }
  return null;
}

/**
 * Основна чиста функция за съпоставяне на AI разчетена входяща фактура със състоянието на ERP:
 * 1) Търси доставчик по ЕИК (без BG/интервали), после по име; ако е непознат -> изчиства supplierId и orderId и връща unknownSupplierDraft.
 * 2) При смяна на доставчик (или нов доставчик) откача старата поръчка, освен ако във фактурата няма изричен ПОР-... за същия доставчик.
 * 3) Проверява дали във фактурата е изрично посочен наш строителен обект/склад; ако не е -> вдига siteUnspecifiedWarning = true.
 * 4) Запазва всички редове (20+ позиции, вкл. транспорт) с точния им код, описание, мярка, к-во, ед. цена и сума без сляп fallback.
 */
export function reconcileParsedInvoiceWithState(
  parsed: AiInvoiceParseResult,
  current: {
    supplierId: string;
    orderId: string;
    siteId: string;
    warehouseId: string;
    lockedSiteId?: string | null;
  },
  state: {
    suppliers: ErpSupplier[];
    orders: ErpOrder[];
    sites: ErpSite[];
    warehouses: ErpWarehouse[];
    materials: ErpMaterial[];
    kssMappingRules?: ErpStateSnapshot['kssMappingRules'];
    brigades?: ErpBrigade[];
    companyProfile?: Partial<ErpCompanyProfile>;
  }
): ReconciledInvoiceResult {
  const isBuyerMistake = isBuyerOwnCompanyIdentity(
    {
      name: parsed.supplierName,
      eik: parsed.supplierEik,
      vatNumber: parsed.supplierVatNumber,
      iban: parsed.supplierIban,
    },
    state.companyProfile
  );

  const safeSupplierName = isBuyerMistake ? '' : (parsed.supplierName || '').trim();
  const cleanEik = isBuyerMistake
    ? ''
    : normalizeEikDigits(parsed.supplierEik || parsed.supplierVatNumber);

  const matchedSupplier = matchSupplierFromInvoice(
    state.suppliers,
    safeSupplierName,
    cleanEik || (isBuyerMistake ? undefined : parsed.supplierEik)
  );

  // 1. Доставчик: ако НЕ е намерен в справочника -> ЗАДЪЛЖИТЕЛНО изчистваме supplierId!
  const nextSupplierId = matchedSupplier ? matchedSupplier.id : '';
  const hasExtractedSupplierIdentity = Boolean(safeSupplierName || cleanEik);

  const normalizedVat = !isBuyerMistake && parsed.supplierVatNumber
    ? parsed.supplierVatNumber.replace(/\s+/g, '').toUpperCase()
    : cleanEik
      ? `BG${cleanEik}`
      : undefined;
  const normalizedIban = !isBuyerMistake && parsed.supplierIban
    ? parsed.supplierIban.replace(/\s+/g, '').toUpperCase()
    : undefined;
  const normalizedBic = !isBuyerMistake && parsed.supplierBic
    ? parsed.supplierBic.replace(/\s+/g, '').toUpperCase()
    : undefined;

  const unknownSupplierDraft: UnknownSupplierDraft | null =
    !matchedSupplier && hasExtractedSupplierIdentity
      ? {
          name: (safeSupplierName || `Доставчик ЕИК ${cleanEik}`).trim(),
          eik: cleanEik,
          vatNumber: normalizedVat || undefined,
          registeredAddress: !isBuyerMistake ? parsed.supplierAddress?.trim() || undefined : undefined,
          molName: !isBuyerMistake ? parsed.supplierMol?.trim() || undefined : undefined,
          phone: !isBuyerMistake ? parsed.supplierPhone?.trim() || undefined : undefined,
          email: !isBuyerMistake ? parsed.supplierEmail?.trim() || undefined : undefined,
          bankName: !isBuyerMistake ? parsed.supplierBankName?.trim() || undefined : undefined,
          iban: normalizedIban || undefined,
          bic: normalizedBic || undefined,
        }
      : null;

  // 2. Строителен обект и склад: проверяваме САМО изрично извлечените полета от фактурата (НЕ и свободните AI бележки!)
  const explicitSiteText = [
    !isNegatedSiteHint(parsed.siteCodeOrName) ? parsed.siteCodeOrName : '',
    !isNegatedSiteHint(parsed.warehouseCode) ? parsed.warehouseCode : '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const { matchedSite, matchedWarehouse } = explicitSiteText
    ? resolveSiteAndWarehouseFromText(explicitSiteText, state.sites, state.warehouses)
    : { matchedSite: undefined, matchedWarehouse: undefined };

  let nextSiteId = current.siteId;
  let nextWarehouseId = current.warehouseId;
  let nextLevelCode: string | undefined;
  let nextBrigadeId: string | undefined;
  let siteUnspecifiedWarning = false;

  if (matchedSite && (!current.lockedSiteId || current.lockedSiteId === matchedSite.id)) {
    nextSiteId = matchedSite.id;
    if (matchedWarehouse) {
      nextWarehouseId = matchedWarehouse.id;
    } else if (matchedSite.warehouseId) {
      nextWarehouseId = matchedSite.warehouseId;
    }
    if (matchedSite.levels?.[0]?.code) {
      nextLevelCode = matchedSite.levels[0].code;
    }
    const br = (state.brigades || []).find((b) => b.siteId === matchedSite.id && !b.archived);
    if (br) nextBrigadeId = br.id;
  } else if (matchedWarehouse) {
    nextWarehouseId = matchedWarehouse.id;
    if (matchedWarehouse.siteId && (!current.lockedSiteId || current.lockedSiteId === matchedWarehouse.siteId)) {
      nextSiteId = matchedWarehouse.siteId;
    }
  } else {
    // Обектът НЕ е изрично посочен във фактурата -> не го приемаме тихомълком!
    siteUnspecifiedWarning = true;
  }

  // 3. Поръчка: ако доставчикът е непознат/нов ИЛИ се е сменил, откачаме старата поръчка,
  // освен ако във фактурата няма изричен номер на поръчка (ПОР-...) за СЪЩИЯ доставчик!
  let nextOrderId = '';
  let matchedOrder: ErpOrder | undefined;

  if (matchedSupplier) {
    const explicitOrderCode = extractExplicitOrderCodeFromInvoice(parsed);
    if (explicitOrderCode) {
      const byExplicitCode = state.orders.find(
        (o) =>
          !o.archived &&
          o.code.toUpperCase() === explicitOrderCode &&
          o.supplierId === matchedSupplier.id
      );
      if (byExplicitCode) {
        nextOrderId = byExplicitCode.id;
        matchedOrder = byExplicitCode;
      }
    }

    if (!nextOrderId && current.orderId && matchedSupplier.id === current.supplierId) {
      const prevOrd = state.orders.find((o) => o.id === current.orderId && !o.archived);
      if (prevOrd && prevOrd.supplierId === matchedSupplier.id) {
        nextOrderId = prevOrd.id;
        matchedOrder = prevOrd;
      }
    }
  }

  // 4. Многоредов мапинг на всички позиции от фактурата (20+ реда, вкл. транспортни услуги)
  const ordLines = matchedOrder ? getDocumentLines(matchedOrder, state.materials) : [];
  const mappedLines: MappedInvoiceLineDraft[] = (parsed.items || []).map((it: AiParsedInvoiceLine) => {
    const matchRes = matchInvoiceLineToCatalogStrict(it, state);
    const mat = matchRes.material;
    const ordLine = mat ? ordLines.find((ol) => ol.materialId === mat.id) : undefined;

    const cleanSku = it.skuCode?.trim() || undefined;
    const rawDesc = it.rawDescription.trim();
    const displayRaw =
      cleanSku && !rawDesc.toLowerCase().includes(cleanSku.toLowerCase())
        ? `${cleanSku} · ${rawDesc}`
        : rawDesc;

    const unitPriceEur =
      it.unitPriceEur > 0 ? it.unitPriceEur : mat?.unitPriceEur || 0;
    const computedTotal = Number((it.quantity * unitPriceEur).toFixed(2));
    const lineTotalEur =
      it.lineTotalEur > 0 && Math.abs(it.lineTotalEur - computedTotal) <= 0.05
        ? Number(it.lineTotalEur.toFixed(2))
        : computedTotal;

    return {
      materialId: mat?.id || '',
      vendorSkuCode: cleanSku,
      vendorDescription: rawDesc,
      vendorUnit: (it.unit || mat?.unit || 'бр.').trim(),
      isServiceLine: matchRes.isServiceLine,
      qty: it.quantity,
      qtyOrdered: ordLine?.qtyOrdered || 0,
      qtyRemaining: ordLine
        ? Math.max(0, Number(((ordLine.qtyOrdered || 0) - (ordLine.qtyDelivered || 0)).toFixed(3)))
        : 0,
      qtyReceived: it.quantity,
      unitPriceEur,
      lineTotalEur,
      originalUnitPrice: it.originalUnitPrice,
      originalCurrency: it.originalCurrency,
      aiRawDescription: displayRaw,
      aiConfidencePct: matchRes.confidence,
    };
  });

  const docDateIso = parseDateBgToIso(parsed.documentDate) || undefined;
  const docDateBg = docDateIso ? formatDateBg(docDateIso) : undefined;

  return {
    supplierId: nextSupplierId,
    matchedSupplier,
    unknownSupplierDraft,
    orderId: nextOrderId,
    matchedOrder,
    siteId: nextSiteId,
    warehouseId: nextWarehouseId,
    levelCode: nextLevelCode,
    brigadeId: nextBrigadeId,
    siteUnspecifiedWarning,
    documentNumber: parsed.documentNumber?.trim() || undefined,
    docDateIso,
    docDateBg,
    mappedLines,
  };
}

export interface SupplierDraftValidationResult {
  ok: boolean;
  cleanEik: string;
  normalizedVatNumber?: string;
  normalizedIban?: string;
  eikChecksumValid: boolean;
  duplicateSupplier?: ErpSupplier;
  errorBg?: string;
}

/**
 * Валидира черновата на нов доставчик преди потвърждение от оператора:
 * - задължително фирмено име;
 * - валиден български ЕИК (9 или 13 цифри + официална контролна цифра);
 * - защита от въвеждане на ЕИК на получателя (Артекс Инженеринг АД);
 * - защита от дублиран ЕИК спрямо наличните доставчици в справочника.
 */
export function validateSupplierDraftForConfirmation(
  draft: UnknownSupplierDraft,
  existingSuppliers: ErpSupplier[],
  companyProfile?: Partial<ErpCompanyProfile>,
  opts?: { allowInvalidChecksum?: boolean }
): SupplierDraftValidationResult {
  const cleanName = (draft.name || '').trim();
  const cleanEik = normalizeEikDigits(draft.eik);
  const normalizedVatNumber = draft.vatNumber?.trim()
    ? draft.vatNumber.replace(/\s+/g, '').toUpperCase()
    : cleanEik
      ? `BG${cleanEik}`
      : undefined;
  const normalizedIban = draft.iban?.trim()
    ? draft.iban.replace(/\s+/g, '').toUpperCase()
    : undefined;

  if (!cleanName) {
    return {
      ok: false,
      cleanEik,
      normalizedVatNumber,
      normalizedIban,
      eikChecksumValid: false,
      errorBg: 'Въведете име на доставчика преди потвърждение.',
    };
  }

  if (!/^(\d{9}|\d{13})$/.test(cleanEik)) {
    return {
      ok: false,
      cleanEik,
      normalizedVatNumber,
      normalizedIban,
      eikChecksumValid: false,
      errorBg: 'Въведете валиден 9- или 13-цифрен български ЕИК на доставчика.',
    };
  }

  if (
    isBuyerOwnCompanyIdentity(
      {
        name: cleanName,
        eik: cleanEik,
        vatNumber: normalizedVatNumber,
        iban: normalizedIban,
      },
      companyProfile
    )
  ) {
    return {
      ok: false,
      cleanEik,
      normalizedVatNumber,
      normalizedIban,
      eikChecksumValid: false,
      errorBg: 'Посоченият ЕИК принадлежи на получателя по фактурата, а не на доставчика.',
    };
  }

  const dup = findDuplicateEik(cleanEik, existingSuppliers);
  if (dup) {
    return {
      ok: false,
      cleanEik,
      normalizedVatNumber,
      normalizedIban,
      eikChecksumValid: true,
      duplicateSupplier: dup,
      errorBg: `Доставчик с ЕИК ${cleanEik} вече съществува в справочника (${dup.code || dup.id} · ${dup.name}).`,
    };
  }

  const eikCheck = validateBulgarianEik(cleanEik);
  if (!eikCheck.valid && !opts?.allowInvalidChecksum) {
    return {
      ok: false,
      cleanEik,
      normalizedVatNumber,
      normalizedIban,
      eikChecksumValid: false,
      errorBg: `Невалиден български ЕИК (${eikCheck.error || 'грешна контролна цифра'}). Проверете цифрите от фактурата.`,
    };
  }

  return {
    ok: true,
    cleanEik,
    normalizedVatNumber,
    normalizedIban,
    eikChecksumValid: eikCheck.valid,
  };
}

/**
 * Помощен генератор на входни данни за eng.createSupplier при потвърдено създаване от фактура.
 */
export function buildSupplierCreateInputFromDraft(
  draft: UnknownSupplierDraft,
  defaultPaymentTermsDays: number = 30
) {
  const cleanEik = normalizeEikDigits(draft.eik);
  const vatNum = draft.vatNumber?.trim()
    ? draft.vatNumber.replace(/\s+/g, '').toUpperCase()
    : cleanEik
      ? `BG${cleanEik}`
      : undefined;
  const cleanIban = draft.iban?.trim()
    ? draft.iban.replace(/\s+/g, '').toUpperCase()
    : undefined;
  const cleanBic = draft.bic?.trim()
    ? draft.bic.replace(/\s+/g, '').toUpperCase()
    : undefined;
  return {
    code: 'AUTO',
    name: draft.name.trim(),
    eik: cleanEik || draft.eik.trim(),
    vatNumber: vatNum,
    vatRegistered: Boolean(vatNum),
    molName: draft.molName?.trim() || undefined,
    registeredAddress: draft.registeredAddress?.trim() || undefined,
    bankName: draft.bankName?.trim() || undefined,
    iban: cleanIban || undefined,
    bic: cleanBic || undefined,
    category: 'Строителни материали',
    contactName: draft.molName?.trim() || 'Търговски отдел',
    phone: draft.phone?.trim() || '',
    email: draft.email?.trim() || '',
    notes: 'Автоматично създаден от входяща фактура след потвърждение от оператор',
    paymentTermsDays: defaultPaymentTermsDays,
  };
}

/**
 * Потвърждава и създава нов доставчик от AI-разчетена фактура (Human-in-the-Loop):
 * валидира ЕИК и уникалност, записва през ErpEngine с автоматичен код SUP-XXXX
 * и отбелязва aiAssisted: true в одитния журнал (erp_audit).
 */
export async function confirmAiUnknownSupplierCreation(opts: {
  engine: ErpEngine;
  ctx: ActorContext;
  draft: UnknownSupplierDraft;
  existingSuppliers: ErpSupplier[];
  companyProfile?: Partial<ErpCompanyProfile>;
  defaultPaymentTermsDays?: number;
  aiModel?: string;
  aiConfidencePct?: number;
  allowInvalidChecksum?: boolean;
}): Promise<ErpSupplier> {
  const check = validateSupplierDraftForConfirmation(
    opts.draft,
    opts.existingSuppliers,
    opts.companyProfile,
    { allowInvalidChecksum: opts.allowInvalidChecksum }
  );
  if (!check.ok) {
    throw new ValidationError(check.errorBg || 'Невалидни данни за нов доставчик.');
  }
  const payload = buildSupplierCreateInputFromDraft(
    opts.draft,
    opts.defaultPaymentTermsDays ?? 30
  );
  const aiCtx: ActorContext = {
    ...opts.ctx,
    aiAssisted: true,
    ...(opts.aiModel ? { aiModel: opts.aiModel } : {}),
    ...(opts.aiConfidencePct !== undefined ? { aiConfidencePct: opts.aiConfidencePct } : {}),
  };
  return opts.engine.createSupplier(aiCtx, payload);
}
