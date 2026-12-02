import * as XLSX from 'xlsx';
import type {
  ErpMaterial,
  ErpOfferLineItem,
  ErpStateSnapshot,
} from './types';

export const BGN_PER_EUR = 1.95583;

export function normalizeSkuCode(code: string): string {
  // Normalize Cyrillic homoglyphs in SKU prefixes (e.g. АРМ-0001 -> ARM-0001, ЕЛК -> ELK, СТР -> STR, БЕТ -> BET)
  const map: Record<string, string> = {
    а: 'a',
    в: 'b',
    е: 'e',
    к: 'k',
    м: 'm',
    н: 'h',
    о: 'o',
    р: 'p',
    с: 'c',
    т: 't',
    х: 'x',
  };
  return String(code || '')
    .trim()
    .toLowerCase()
    .replace(/[авекмнорстх]/g, (ch) => map[ch] || ch)
    .replace(/\s+/g, '');
}

function normalizeText(input: string): string {
  return String(input || '')
    .toLowerCase()
    // Normalize steel grades Cyrillic В500В / В500С -> b500b / b500c
    .replace(/[вb]\s*500\s*в\b/g, 'b500b')
    .replace(/[вb]\s*500\s*[сc]\b/g, 'b500c')
    .replace(/в500/g, 'b500')
    // Normalize concrete classes Cyrillic С25/30 -> c25/30
    .replace(/(?:^|\s)[сc]\s*(\d{2}\/\d{2})\b/g, ' c$1')
    // Normalize diameters: Ф12, ф 12, Ø12, φ12, d12 -> f12
    .replace(/(?:ф|ø|φ)\s*(\d+(?:[.,]\d+)?)/g, ' f$1 ')
    .replace(/\bd\s*(\d{1,2})\b/g, ' f$1 ')
    .replace(/м³/g, 'm3')
    .replace(/м3/g, 'm3')
    .replace(/м²/g, 'm2')
    .replace(/м2/g, 'm2')
    // Normalize cable cross-sections & dimensions: 3х2,5 / 3 x 2.5 -> 3x2.5
    .replace(/(\d+)\s*[хx×*]\s*(\d+(?:[.,]\d+)?)/g, (_, a: string, b: string) => `${a}x${b.replace(',', '.')}`)
    // Normalize millimeter/centimeter thicknesses: 120 мм / 12,5мм -> 120mm / 12.5mm
    .replace(/(\d+(?:[.,]\d+)?)\s*(?:мм|mm)\b/g, (_, n: string) => `${n.replace(',', '.')}mm`)
    .replace(/(\d+(?:[.,]\d+)?)\s*(?:см|cm)\b/g, (_, n: string) => `${n.replace(',', '.')}cm`)
    .replace(/х/g, 'x')
    .replace(/×/g, 'x')
    .replace(/[^\p{L}\p{N}./-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface CriticalMaterialSpecs {
  diameters: string[];
  steelGrades: string[];
  concreteClasses: string[];
  cableSpecs: string[];
  dimensions: string[];
}

function extractCriticalSpecs(normText: string): CriticalMaterialSpecs {
  const tokens = normText.split(' ').filter(Boolean);
  const diameters = Array.from(
    new Set(tokens.filter((t) => /^f\d+(?:\.\d+)?$/.test(t)))
  );
  const steelGrades = Array.from(
    new Set(tokens.filter((t) => /^b500[bc]$|^b420[bc]?$|^s235$|^s355$/.test(t)))
  );
  const concreteClasses = Array.from(
    new Set(tokens.filter((t) => /^c\d{2}\/\d{2}$/.test(t)))
  );
  const cableSpecs = Array.from(
    new Set(tokens.filter((t) => /^\d+x\d+(?:\.\d+)?$/.test(t)))
  );
  const dimensions = Array.from(
    new Set(tokens.filter((t) => /^\d+(?:\.\d+)?(?:mm|cm)$/.test(t)))
  );
  return { diameters, steelGrades, concreteClasses, cableSpecs, dimensions };
}

function hasDisjointSpecGroup(rawList: string[], matList: string[]): boolean {
  if (rawList.length === 0 || matList.length === 0) return false;
  return !rawList.some((r) => matList.includes(r));
}

/**
 * Returns true if the input line and candidate material explicitly specify
 * incompatible technical parameters (e.g. Ф16 vs Ф12, B500B vs B500C, 3x2.5 vs 5x2.5, C25/30 vs C30/37, 120mm vs 100mm).
 */
export function hasConflictingTechnicalSpecs(
  rawNorm: string,
  matNorm: string
): boolean {
  const r = extractCriticalSpecs(rawNorm);
  const m = extractCriticalSpecs(matNorm);
  if (hasDisjointSpecGroup(r.diameters, m.diameters)) return true;
  if (hasDisjointSpecGroup(r.steelGrades, m.steelGrades)) return true;
  if (hasDisjointSpecGroup(r.concreteClasses, m.concreteClasses)) return true;
  if (hasDisjointSpecGroup(r.cableSpecs, m.cableSpecs)) return true;
  if (hasDisjointSpecGroup(r.dimensions, m.dimensions)) return true;
  return false;
}

function containsAllTokens(haystackNorm: string, needleNorm: string): boolean {
  if (!needleNorm) return false;
  const hayTokens = new Set(haystackNorm.split(' ').filter(Boolean));
  const needleTokens = needleNorm.split(' ').filter(Boolean);
  if (needleTokens.length === 0) return false;
  return needleTokens.every((nt) => hayTokens.has(nt));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenize(input: string): string[] {
  return normalizeText(input)
    .split(' ')
    .filter((t) => t.length >= 2);
}

/**
 * Resolves the currently active reference price for a material in ARTEKS ERP.
 * Priority: Active Framework Contract > Selected Offer > Catalog Base Price.
 */
export function resolveActiveBaselinePrice(
  state: Pick<ErpStateSnapshot, 'materials' | 'contracts' | 'offers'>,
  materialId: string,
  excludeOfferId?: string
): { priceEur: number; source: string } {
  const todayIso = new Date().toISOString().slice(0, 10);

  for (const c of state.contracts) {
    if (
      c.archived ||
      c.kind !== 'supplier_framework' ||
      c.status !== 'active' ||
      (c.endDate && c.endDate < todayIso)
    ) {
      continue;
    }
    const found = c.items?.find((it) => it.materialId === materialId);
    if (found && found.unitPriceEur > 0) {
      return {
        priceEur: Number(found.unitPriceEur.toFixed(2)),
        source: `Договор ${c.code}`,
      };
    }
  }

  for (const off of state.offers) {
    if (
      off.archived ||
      off.id === excludeOfferId ||
      off.status !== 'selected' ||
      (off.validUntil && off.validUntil < todayIso)
    ) {
      continue;
    }
    if (off.items && off.items.length > 0) {
      const it = off.items.find((x) => x.materialId === materialId);
      if (it && it.offeredUnitPriceEur > 0) {
        return {
          priceEur: Number(it.offeredUnitPriceEur.toFixed(2)),
          source: `Оферта ${off.code}`,
        };
      }
    } else if (off.materialId === materialId && off.unitPriceEur > 0) {
      return {
        priceEur: Number(off.unitPriceEur.toFixed(2)),
        source: `Оферта ${off.code}`,
      };
    }
  }

  const mat = state.materials.find((m) => m.id === materialId);
  return {
    priceEur: Number((mat?.unitPriceEur || 0).toFixed(2)),
    source: 'Каталог',
  };
}

/**
 * Builds a complete ErpOfferLineItem with live variance against the active price list.
 * Positive lineSavingsEur = gain/savings (offered < active); negative = more expensive.
 */
export function buildComparedOfferLine(
  state: Pick<ErpStateSnapshot, 'materials' | 'contracts' | 'offers'>,
  input: {
    lineId?: string;
    rawDescription?: string;
    materialId?: string;
    materialName?: string;
    unit?: string;
    quantity: number;
    offeredUnitPriceEur: number;
    matchConfidence?: number;
    note?: string;
    excludeOfferId?: string;
  }
): ErpOfferLineItem {
  const mat = input.materialId
    ? state.materials.find((m) => m.id === input.materialId)
    : undefined;
  const qty = Math.max(0, Number(input.quantity || 0));
  const offered = Math.max(0, Number(Number(input.offeredUnitPriceEur || 0).toFixed(2)));
  const baseline = mat
    ? resolveActiveBaselinePrice(state, mat.id, input.excludeOfferId)
    : { priceEur: offered, source: 'Няма в каталога' };

  const activePrice = baseline.priceEur;
  const variancePerUnit = Number((offered - activePrice).toFixed(2));
  const variancePct =
    activePrice > 0 ? Number((((offered - activePrice) / activePrice) * 100).toFixed(1)) : 0;
  const lineOfferedTotal = Number((qty * offered).toFixed(2));
  const lineActiveTotal = Number((qty * activePrice).toFixed(2));
  const lineSavings = Number((lineActiveTotal - lineOfferedTotal).toFixed(2));

  return {
    lineId:
      input.lineId ||
      `OFL-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    rawDescription: input.rawDescription,
    materialId: mat?.id,
    materialCode: mat?.code,
    materialName: mat?.name || input.materialName || input.rawDescription || 'Неидентифициран артикул',
    unit: mat?.unit || input.unit || 'бр.',
    quantity: qty,
    offeredUnitPriceEur: offered,
    activePriceEur: activePrice,
    activePriceSource: baseline.source,
    varianceEurPerUnit: variancePerUnit,
    variancePct,
    lineOfferedTotalEur: lineOfferedTotal,
    lineActiveTotalEur: lineActiveTotal,
    lineSavingsEur: lineSavings,
    matchConfidence: input.matchConfidence ?? (mat ? 100 : 0),
    note: input.note,
  };
}

/**
 * Matches a free-text supplier offer/invoice line description to an ERP catalog material.
 * Priority:
 *  1) Exact SKU code match (`ARM-0001`, `ARM-0002`, `ELK-0001`, etc.) -> 100% match, NEVER overridden by fuzzy rules.
 *  2) Exact / full catalog material name match (with strict diameter/spec compatibility).
 *  3) Supplier alias & KSS mapping dictionary match (with strict diameter/spec compatibility & token boundary check).
 *  4) Token + technical spec scoring (HARD-REJECTING any conflicting diameter/class/cross-section/thickness).
 */
export function matchOfferLineToCatalog(
  rawDescription: string,
  state: Pick<ErpStateSnapshot, 'materials'> & { kssMappingRules?: ErpStateSnapshot['kssMappingRules'] },
  explicitSkuCode?: string
): { material?: ErpMaterial; confidence: number } {
  const combinedRaw = [explicitSkuCode, rawDescription].filter(Boolean).join(' ').trim();
  const normRaw = normalizeText(combinedRaw);
  if (!normRaw) return { confidence: 0 };

  const activeMats = state.materials.filter((m) => !m.archived);

  // 1) ABSOLUTE PRIORITY: Exact SKU code match
  if (explicitSkuCode && explicitSkuCode.trim()) {
    const cleanExplicit = normalizeSkuCode(explicitSkuCode);
    const exactByCode = activeMats.find((m) => normalizeSkuCode(m.code) === cleanExplicit);
    if (exactByCode) {
      return { material: exactByCode, confidence: 100 };
    }
  }

  const rawHomoglyphNorm = normalizeSkuCode(combinedRaw);
  for (const m of activeMats) {
    const codeClean = normalizeSkuCode(m.code);
    if (!codeClean) continue;
    const boundedRx = new RegExp(`(^|[^a-z0-9])${escapeRegExp(codeClean)}([^a-z0-9]|$)`, 'i');
    if (boundedRx.test(combinedRaw) || boundedRx.test(rawHomoglyphNorm)) {
      return { material: m, confidence: 100 };
    }
  }

  // 2) Exact or full catalog material name match (respecting technical specs like Ф12 vs Ф16, B500B vs B500C)
  const exactNameCandidates = activeMats
    .map((m) => ({ mat: m, normName: normalizeText(m.name) }))
    .filter(
      ({ normName }) =>
        normName.length >= 4 &&
        !hasConflictingTechnicalSpecs(normRaw, normName) &&
        (normRaw === normName || containsAllTokens(normRaw, normName))
    )
    .sort((a, b) => b.normName.length - a.normName.length);

  if (exactNameCandidates.length > 0) {
    return { material: exactNameCandidates[0].mat, confidence: 99 };
  }

  // 3) Material supplier mappings + KSS mapping rules dictionary match (guarded by technical specs & token boundaries)
  for (const m of activeMats) {
    const normMatFull = normalizeText(`${m.name} ${m.code}`);
    if (hasConflictingTechnicalSpecs(normRaw, normMatFull)) continue;
    for (const supAlias of m.supplierMappings || []) {
      const normAl = normalizeText(supAlias);
      if (
        normAl &&
        !hasConflictingTechnicalSpecs(normRaw, normAl) &&
        (containsAllTokens(normRaw, normAl) || containsAllTokens(normAl, normRaw))
      ) {
        return { material: m, confidence: 96 };
      }
    }
  }

  for (const rule of state.kssMappingRules || []) {
    const targetMat = activeMats.find(
      (x) =>
        (rule.targetMaterialId && x.id === rule.targetMaterialId) ||
        (rule.targetSkuCode && normalizeSkuCode(x.code) === normalizeSkuCode(rule.targetSkuCode))
    );
    if (!targetMat) continue;
    const normTargetMat = normalizeText(`${targetMat.name} ${targetMat.code}`);
    if (hasConflictingTechnicalSpecs(normRaw, normTargetMat)) continue;

    const patterns = [rule.rawPattern, ...(rule.aliases || [])];
    for (const pat of patterns) {
      const normPat = normalizeText(pat);
      if (
        normPat &&
        !hasConflictingTechnicalSpecs(normRaw, normPat) &&
        (containsAllTokens(normRaw, normPat) || containsAllTokens(normPat, normRaw))
      ) {
        return { material: targetMat, confidence: 94 };
      }
    }
  }

  // 4) Token + key technical spec scoring (HARD-REJECTING conflicting specs like Ф16 vs Ф12)
  const rawTokens = tokenize(combinedRaw);
  const rawSet = new Set(rawTokens);
  const specRegex =
    /^(?:f\d+(?:\.\d+)?|c\d{2}\/\d{2}|b500[bc]?|\d+x\d+(?:\.\d+)?|\d+(?:\.\d+)?(?:mm|cm)|mp75|w8)$/i;

  let bestMat: ErpMaterial | undefined;
  let bestScore = 0;

  for (const m of activeMats) {
    const normMatFull = normalizeText(`${m.name} ${m.code}`);
    if (hasConflictingTechnicalSpecs(normRaw, normMatFull)) {
      continue;
    }

    const matTokens = tokenize(`${m.name} ${m.code} ${m.category}`);
    const matSet = new Set(matTokens);
    let overlap = 0;
    let specBonus = 0;

    for (const rt of rawSet) {
      if (matSet.has(rt)) {
        overlap += 1;
        if (specRegex.test(rt)) specBonus += 2.5;
      } else if (!specRegex.test(rt)) {
        // partial prefix match for Bulgarian stems (арматур*, бетон*, кабел*, ват*, тухл*) — never on spec tokens!
        const stemMatch = matTokens.some(
          (mt) =>
            !specRegex.test(mt) &&
            mt.length >= 4 &&
            rt.length >= 4 &&
            (mt.startsWith(rt.slice(0, 4)) || rt.startsWith(mt.slice(0, 4)))
        );
        if (stemMatch) overlap += 0.65;
      }
    }

    const denom = Math.max(1, Math.min(rawSet.size, matSet.size) + 1.2);
    const score = (overlap + specBonus) / denom;
    if (score > bestScore) {
      bestScore = score;
      bestMat = m;
    }
  }

  if (bestMat && bestScore >= 0.42) {
    const confidence = Math.min(95, Math.max(58, Math.round(52 + bestScore * 36)));
    return { material: bestMat, confidence };
  }
  return { confidence: 0 };
}

function parseLocalizedNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let str = String(val ?? '')
    .replace(/€|eur|евро|лв\.?|bgn/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!str) return 0;
  // Handle "1.250,50" vs "1,250.50" vs "18,40"
  if (str.includes(',') && str.includes('.')) {
    if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (str.includes(',')) {
    str = str.replace(',', '.');
  }
  const n = Number(str);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parses supplier offer lines from pasted text / CSV / extracted PDF text and matches them to catalog.
 * Supported line formats:
 *   "Арматура B500B Ф12; 45; т; 845"
 *   "Бетон C30/37 помпен | 120 | м3 | 106.50 EUR"
 *   "Каменна вата 120мм - 200 м2 - 34.50 лв"
 */
export function parseOfferRowsFromText(
  rawText: string,
  state: Pick<ErpStateSnapshot, 'materials' | 'contracts' | 'offers'> & {
    kssMappingRules?: ErpStateSnapshot['kssMappingRules'];
  },
  defaultCurrency: 'EUR' | 'BGN' = 'EUR'
): ErpOfferLineItem[] {
  const rows = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && !/^(?:№|#|артикул|описание|материал|наименование)\b/i.test(l));

  const results: ErpOfferLineItem[] = [];

  rows.forEach((line, idx) => {
    const isBgn =
      /(?:^|[\s\d])(?:лв\.?|bgn)(?:$|[\s,;.)])/i.test(line) ||
      (defaultCurrency === 'BGN' && !/(?:€|(?:^|[\s\d])eur(?:$|[\s,;.)]))/i.test(line));
    const divider = line.includes(';')
      ? ';'
      : line.includes('\t')
        ? '\t'
        : line.includes('|')
          ? '|'
          : null;

    let rawDesc = '';
    let qty = 1;
    let unit = 'бр.';
    let rawPrice = 0;

    if (divider) {
      const cols = line.split(divider).map((c) => c.trim());
      if (cols.length >= 4) {
        rawDesc = cols[0];
        qty = parseLocalizedNumber(cols[1]) || 1;
        unit = cols[2] || 'бр.';
        rawPrice = parseLocalizedNumber(cols[3]);
      } else if (cols.length === 3) {
        rawDesc = cols[0];
        qty = parseLocalizedNumber(cols[1]) || 1;
        rawPrice = parseLocalizedNumber(cols[2]);
      } else if (cols.length === 2) {
        rawDesc = cols[0];
        rawPrice = parseLocalizedNumber(cols[1]);
      }
    } else {
      // Free-form text extraction (e.g. copied from PDF/email): "... 45 т 845.00 EUR"
      const m = line.match(
        /^(.+?)\s+(\d+(?:[.,]\d+)?)\s*(т|кг|м3|м³|м2|м²|л\.м\.|м|бр\.?|торб[аи]|палет[аи]?)\s*(?:[-–×x@]\s*)?(\d+(?:[\s.,]\d+)?)\s*(?:€|eur|лв\.?|bgn)?/i
      );
      if (m) {
        rawDesc = m[1].replace(/[-–:|]+$/, '').trim();
        qty = parseLocalizedNumber(m[2]) || 1;
        unit = m[3];
        rawPrice = parseLocalizedNumber(m[4]);
      } else {
        const nums = [...line.matchAll(/\d+(?:[.,]\d+)?/g)].map((x) => parseLocalizedNumber(x[0]));
        rawDesc = line.replace(/\d+(?:[.,]\d+)?\s*(?:€|eur|лв\.?|bgn)?/gi, ' ').replace(/\s+/g, ' ').trim();
        if (nums.length >= 2) {
          qty = nums[nums.length - 2] || 1;
          rawPrice = nums[nums.length - 1] || 0;
        } else if (nums.length === 1) {
          rawPrice = nums[0];
        }
      }
    }

    if (!rawDesc || rawPrice <= 0) return;
    const priceEur = isBgn ? Number((rawPrice / BGN_PER_EUR).toFixed(2)) : Number(rawPrice.toFixed(2));
    const match = matchOfferLineToCatalog(rawDesc, state);

    results.push(
      buildComparedOfferLine(state, {
        lineId: `AI-${idx + 1}-${Date.now().toString(36).slice(-4)}`,
        rawDescription: rawDesc,
        materialId: match.material?.id,
        materialName: match.material?.name || rawDesc,
        unit: match.material?.unit || unit,
        quantity: qty,
        offeredUnitPriceEur: priceEur,
        matchConfidence: match.confidence,
        note: isBgn ? `Конвертирано от ${rawPrice} лв.` : undefined,
      })
    );
  });

  return results;
}

/**
 * Parses an uploaded Excel (.xlsx/.xls) or CSV workbook into matched ErpOfferLineItems.
 */
export function parseOfferRowsFromWorkbook(
  buffer: ArrayBuffer,
  state: Pick<ErpStateSnapshot, 'materials' | 'contracts' | 'offers'> & {
    kssMappingRules?: ErpStateSnapshot['kssMappingRules'];
  }
): ErpOfferLineItem[] {
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
  if (rawMatrix.length === 0) return [];

  // Smart header row detection
  let headerIdx = 0;
  let codeCol = -1;
  let descCol = 0;
  let qtyCol = -1;
  let unitCol = -1;
  let priceCol = -1;
  let currCol = -1;

  for (let r = 0; r < Math.min(15, rawMatrix.length); r += 1) {
    const row = rawMatrix[r].map((c) => String(c || '').toLowerCase().trim());
    const dIdx = row.findIndex(
      (c) =>
        /артикул|материал|описание|наименование|позиция|стока|description|item/.test(c) &&
        !/код/.test(c)
    );
    const pIdx = row.findIndex((c) => /ед\.?\s*цена|цена|price|unit\s*price|стойност/.test(c));
    if (dIdx >= 0 && pIdx >= 0) {
      headerIdx = r;
      codeCol = row.findIndex((c) => /(?:^|[\s.,/-])код(?:$|[\s.,/-])|sku|шифър|каталож/.test(c));
      descCol = dIdx;
      priceCol = pIdx;
      qtyCol = row.findIndex((c) => /к-во|количество|qty|quantity|обем/.test(c));
      unitCol = row.findIndex((c) => /мярка|ме\b|ед\.?$|unit|uom/.test(c));
      currCol = row.findIndex((c) => /валута|currency/.test(c));
      break;
    }
  }

  const lines: ErpOfferLineItem[] = [];
  const startRow = priceCol >= 0 ? headerIdx + 1 : 0;

  for (let r = startRow; r < rawMatrix.length; r += 1) {
    const row = rawMatrix[r];
    if (!row || row.length === 0) continue;
    const rawCode = codeCol >= 0 ? String(row[codeCol] ?? '').trim() : '';
    const rawDesc = String(row[descCol] ?? '').trim();
    if (!rawDesc || /^(?:общо|всичко|ддс|сума|total)/i.test(rawDesc)) continue;

    const rawPriceCell = priceCol >= 0 ? row[priceCol] : row[row.length - 1];
    const rawPrice = parseLocalizedNumber(rawPriceCell);
    if (rawPrice <= 0) continue;

    const qty = qtyCol >= 0 ? parseLocalizedNumber(row[qtyCol]) || 1 : 1;
    const unit = unitCol >= 0 ? String(row[unitCol] || 'бр.').trim() : 'бр.';
    const currText = currCol >= 0 ? String(row[currCol] || '') : String(rawPriceCell || '');
    const isBgn = /лв|bgn/i.test(currText);
    const priceEur = isBgn ? Number((rawPrice / BGN_PER_EUR).toFixed(2)) : Number(rawPrice.toFixed(2));
    const match = matchOfferLineToCatalog(rawDesc, state, rawCode || undefined);

    lines.push(
      buildComparedOfferLine(state, {
        lineId: `XLS-${r}-${Date.now().toString(36).slice(-4)}`,
        rawDescription: rawDesc,
        materialId: match.material?.id,
        materialName: match.material?.name || rawDesc,
        unit: match.material?.unit || unit,
        quantity: qty,
        offeredUnitPriceEur: priceEur,
        matchConfidence: match.confidence,
        note: isBgn ? `От Excel (${rawPrice} лв.)` : undefined,
      })
    );
  }

  return lines;
}

export interface OfferPriceComparisonSummary {
  totalOfferedEur: number;
  totalActiveBaselineEur: number;
  netSavingsEur: number;
  netSavingsPct: number;
  winningLinesCount: number;
  losingLinesCount: number;
  equalLinesCount: number;
  unmatchedCount: number;
}

export function computeOfferPriceComparisonSummary(
  lines: ErpOfferLineItem[]
): OfferPriceComparisonSummary {
  const totalOfferedEur = Number(lines.reduce((s, l) => s + l.lineOfferedTotalEur, 0).toFixed(2));
  const totalActiveBaselineEur = Number(
    lines.reduce((s, l) => s + l.lineActiveTotalEur, 0).toFixed(2)
  );
  const netSavingsEur = Number((totalActiveBaselineEur - totalOfferedEur).toFixed(2));
  const netSavingsPct =
    totalActiveBaselineEur > 0
      ? Number(((netSavingsEur / totalActiveBaselineEur) * 100).toFixed(1))
      : 0;

  let winningLinesCount = 0;
  let losingLinesCount = 0;
  let equalLinesCount = 0;
  let unmatchedCount = 0;

  for (const l of lines) {
    if (!l.materialId) {
      unmatchedCount += 1;
      continue;
    }
    if (l.lineSavingsEur > 0.01) winningLinesCount += 1;
    else if (l.lineSavingsEur < -0.01) losingLinesCount += 1;
    else equalLinesCount += 1;
  }

  return {
    totalOfferedEur,
    totalActiveBaselineEur,
    netSavingsEur,
    netSavingsPct,
    winningLinesCount,
    losingLinesCount,
    equalLinesCount,
    unmatchedCount,
  };
}

export const DEMO_SUPPLIER_OFFER_TEXT = `Арматура B500B Ф12; 45; т; 865.00
Арматура B500B Ф16; 32; т; 945.00
Бетон C30/37 помпен; 180; м³; 106.50
Каменна вата фасадна 120мм; 420; м²; 21.40
Силов кабел N2XH-J 3x2.5; 1500; л.м.; 1.72
Тухла Wienerberger Porotherm 25 Light; 3200; бр.; 2.18`;
