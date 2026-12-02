/**
 * ARTEKS ENGINEERING ERP — Фаза 2: КСС по нива, Мапинг речник и BOM рецепти,
 * Живо остойностяване в EUR, Контрол на Nivo_Razbivka и Линеен график с поетапно отключване.
 *
 * 100% чиста TypeScript логика без сървърни API routes (съвместима с Next.js `output: 'export'`).
 */

import type { ParsedSchedule } from './msProjectParser';
import {
  hasConflictingTechnicalSpecs,
  matchOfferLineToCatalog,
  normalizeSkuCode,
} from './offerMatcher';
import type {
  ErpInventoryBalance,
  ErpKssLimit,
  ErpKssMappingRule,
  ErpMaterial,
  ErpScheduleStage,
  ErpSiteLevel,
  ErpStateSnapshot,
  KssLineMappingStatus,
  KssMappingKind,
  ScheduleUnlockPhase,
} from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ============================================================================
// 1. НОРМАЛИЗАЦИЯ НА ТЕКСТ, ПРАВОПИСНИ АЛИАСИ И РЕГЕКС ЗА КОТИ / НИВА
// ============================================================================

/**
 * Поправен регекс за коти/нива (ТЗ v7.2 Фаза 2):
 * Хваща както „кота“, така и съкращението „к.“ (със или без интервал,
 * знаци +, -, ±, и десетична точка или запетая: напр. „Кота -0,06“,
 * „Вертикали к. -0,06“, „Бордове на к.+11.68“, „кота ±0.00“).
 */
export const LEVEL_ELEVATION_REGEX = /(?:кота|к\.)\s*([+±-]?)\s*(\d+(?:[.,]\d+)?)/gi;

export interface ExtractedElevation {
  raw: string;
  elevationM: number;
  label: string;
}

/** Извлича всички споменати коти от описание на задача или КСС ред */
export function extractElevationsFromText(text: string): ExtractedElevation[] {
  if (!text) return [];
  const results: ExtractedElevation[] = [];
  const rx = new RegExp(LEVEL_ELEVATION_REGEX.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const signChar = m[1] || '';
    const numStr = m[2].replace(',', '.');
    const absVal = Number(numStr);
    if (!Number.isFinite(absVal)) continue;
    const signed = signChar === '-' ? -absVal : absVal;
    const normalizedVal = Object.is(signed, -0) ? 0 : round2(signed);
    const formatted =
      normalizedVal === 0
        ? 'к. ±0.00'
        : normalizedVal > 0
          ? `к. +${normalizedVal.toFixed(2)}`
          : `к. ${normalizedVal.toFixed(2)}`;
    results.push({
      raw: m[0].trim(),
      elevationM: normalizedVal,
      label: formatted,
    });
  }
  return results;
}

/** Нормализира правописни грешки в имена на задачи от графици и КСС, запазвайки четимия вид */
export function normalizeScheduleTaskName(text: string): string {
  if (!text) return '';
  return text
    .replace(/(?<![\p{L}\p{N}])Пдложен/gu, 'Подложен')
    .replace(/(?<![\p{L}\p{N}])пдложен/gu, 'подложен')
    .replace(/(?<![\p{L}\p{N}])Асасньорн/gu, 'Асансьорн')
    .replace(/(?<![\p{L}\p{N}])асасньорн/gu, 'асансьорн')
    .replace(/(?<![\p{L}\p{N}])Асасньор/gu, 'Асансьор')
    .replace(/(?<![\p{L}\p{N}])асасньор/gu, 'асансьор')
    .replace(/(?<![\p{L}\p{N}])Поалгане/gu, 'Полагане')
    .replace(/(?<![\p{L}\p{N}])поалгане/gu, 'полагане')
    .replace(/(?<![\p{L}\p{N}])Изкп(?![\p{L}\p{N}])/gu, 'Изкоп')
    .replace(/(?<![\p{L}\p{N}])изкп(?![\p{L}\p{N}])/gu, 'изкоп')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Канонична нормализация за сравнение на сурови КСС описания с Мапинг речника:
 * - коригира правописни грешки („пдложен“, „асасньорна“, „поалгане“, „изкп“);
 * - уеднаквява кирилица/латиница при класове бетон и арматура (С30/37 -> c30/37, В500С -> b500c, В8 -> w8);
 * - уеднаквява диаметри (d12 / Ф12 / ф12 -> f12) и размери (3х2.5 -> 3x2.5).
 */
export function normalizeKssText(text: string): string {
  if (!text) return '';
  let out = normalizeScheduleTaskName(text).toLowerCase();
  // Кирилица -> латиница за строителни класове и размери
  out = out
    .replace(/в500с/g, 'b500c')
    .replace(/в500в/g, 'b500b')
    .replace(/в500/g, 'b500')
    .replace(/b500в/g, 'b500b')
    .replace(/b500с/g, 'b500c')
    .replace(/с(\d{2}\/\d{2})/g, 'c$1')
    .replace(/(?<![\p{L}\p{N}])в8(?![\p{L}\p{N}])/gu, 'w8')
    .replace(/[фd]\s*(\d{1,2})(?![\p{L}\p{N}])/giu, 'f$1')
    .replace(/(\d)\s*[х*×]\s*(\d)/g, '$1x$2')
    .replace(/2к(?![\p{L}\p{N}])/gu, '2k')
    .replace(/[„“"']/g, '')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

/** Нормализира мерната единица до каноничен български запис (предотвратява kg vs кг, m3 vs м³ и др.) */
export function normalizeUnit(unit: string | undefined | null): string {
  const raw = String(unit || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  if (!raw) return '';
  if (raw === 'kg' || raw === 'кг' || raw === 'кг.' || raw === 'килограм' || raw === 'килограма') {
    return 'кг';
  }
  if (raw === 't' || raw === 'т' || raw === 'т.' || raw === 'тон' || raw === 'тона') {
    return 'т';
  }
  if (raw === 'm3' || raw === 'м3' || raw === 'm³' || raw === 'м³' || raw === 'куб.м' || raw === 'куб.м.') {
    return 'м³';
  }
  if (raw === 'm2' || raw === 'м2' || raw === 'm²' || raw === 'м²' || raw === 'кв.м' || raw === 'кв.м.') {
    return 'м²';
  }
  if (raw === 'm' || raw === 'м' || raw === 'м.' || raw === 'л.м' || raw === 'л.м.' || raw === 'м.л' || raw === 'м.л.' || raw === 'ml') {
    return raw.includes('л') ? 'л.м.' : 'м';
  }
  if (raw === 'бр' || raw === 'бр.' || raw === 'pcs' || raw === 'брой' || raw === 'броя') {
    return 'бр.';
  }
  if (raw === 'торба' || raw === 'торби' || raw === 'bag' || raw === 'bags') {
    return 'торба';
  }
  if (raw === 'компл' || raw === 'компл.' || raw === 'комплект' || raw === 'к-т') {
    return 'компл.';
  }
  if (raw === 'лист' || raw === 'листа') return 'лист';
  return String(unit || '').trim();
}

/** Връща истина ако единицата е линейни метри (м / л.м. / м.л.) */
function isLinearMeterUnit(u: string): boolean {
  const n = normalizeUnit(u);
  return n === 'м' || n === 'л.м.';
}

/**
 * Задължително правило за конверсия на мерни единици (ТЗ v7.2 Фаза 2):
 * Ако КСС е в „кг“/„kg“, а материалът в ERP е в „т“, коефициентът винаги е 0.001!
 */
export function resolveUnitConversionFactor(
  rawUnit: string,
  targetErpUnit: string,
  ruleFactor?: number
): { factor: number; isKgToTon: boolean } {
  const src = normalizeUnit(rawUnit);
  const dst = normalizeUnit(targetErpUnit);
  if (src === 'кг' && dst === 'т') {
    return { factor: 0.001, isKgToTon: true };
  }
  if (src === 'т' && dst === 'кг') {
    return { factor: 1000, isKgToTon: false };
  }
  const f = ruleFactor !== undefined && Number.isFinite(ruleFactor) && ruleFactor > 0 ? ruleFactor : 1;
  return { factor: f, isKgToTon: false };
}

/** Форматира двойна визуализация при конверсия (напр. „421 467 кг → 421.47 т“) */
export function formatDualUnitConversion(
  rawQty: number,
  rawUnit: string,
  erpQty: number,
  erpUnit: string
): string {
  const rUnit = normalizeUnit(rawUnit) || rawUnit;
  const eUnit = normalizeUnit(erpUnit) || erpUnit;
  const fmtRaw = Number.isInteger(rawQty)
    ? rawQty.toLocaleString('bg-BG').replace(/\u00a0/g, ' ')
    : round2(rawQty).toLocaleString('bg-BG', { maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ');
  const fmtErp = round2(erpQty).toFixed(2);
  if (rUnit === eUnit && Math.abs(rawQty - erpQty) < 0.001) {
    return `${fmtRaw} ${eUnit}`;
  }
  return `${fmtRaw} ${rUnit} → ${fmtErp} ${eUnit}`;
}

/** Свързва текст/кота с най-подходящото ниво от структурата на обекта */
export function matchSiteLevelFromText(
  text: string,
  levels: ErpSiteLevel[] = []
): ErpSiteLevel | undefined {
  if (!text || levels.length === 0) return undefined;
  const lower = text.toLowerCase();

  // 1) Директно съвпадение по код на нивото (напр. AVG-S01, AVG-P01, AVG-E02)
  const byCode = levels.find((lvl) => lower.includes(lvl.code.toLowerCase()));
  if (byCode) return byCode;

  // 2) По кота (използвайки LEVEL_ELEVATION_REGEX за „кота“ и „к.“)
  const elevations = extractElevationsFromText(text);
  if (elevations.length > 0) {
    const targetElev = elevations[0].elevationM;
    const exact = levels.find((l) => Math.abs(l.elevationM - targetElev) <= 0.15);
    if (exact) return exact;
    // Най-близко ниво при леки разлики в проектните коти (напр. -0.06 -> Партер/Сутерен)
    let best: ErpSiteLevel | undefined;
    let bestDiff = Infinity;
    for (const l of levels) {
      const d = Math.abs(l.elevationM - targetElev);
      if (d < bestDiff) {
        bestDiff = d;
        best = l;
      }
    }
    if (best && bestDiff <= 2.2) return best;
  }

  // 3) По номер на етаж (Етаж 2 / Ет. 17)
  const floorMatch = lower.match(/(?:етаж|ет\.?)\s*(\d{1,2})\b/);
  if (floorMatch) {
    const num = Number(floorMatch[1]);
    const code = `AVG-E${String(num).padStart(2, '0')}`;
    const hit = levels.find((l) => l.code.toUpperCase() === code);
    if (hit) return hit;
  }

  // 4) Ключови думи Сутерен / Фундиране / Партер
  if (lower.includes('сутерен') || lower.includes('фундир') || lower.includes('подзем')) {
    return levels.find((l) => l.elevationM < 0) || levels[0];
  }
  if (lower.includes('партер') || lower.includes('фоайе')) {
    return levels.find((l) => Math.abs(l.elevationM) < 0.1);
  }
  return undefined;
}

// ============================================================================
// 2. СТРУКТУРА НА „СГРАДА АВИГЕЯ“ (19 НИВА, 27 190 М² РЗП) И SEED ДАННИ
// ============================================================================

export const AVIGEA_SITE_LEVELS: ErpSiteLevel[] = [
  {
    code: 'AVG-S01',
    name: 'Сутерен и Подземна улица',
    elevationM: -3.6,
    elevationLabel: 'к. -3.60 м',
    section: 'Секция А + Б',
    rzpSqm: 3200,
    wallsSqm: 1480,
    screedSqm: 2950,
    facadeSqm: 480,
  },
  {
    code: 'AVG-P01',
    name: 'Партер - Търговски',
    elevationM: 0.0,
    elevationLabel: 'кота ±0.00 м',
    section: 'Секция А + Б',
    rzpSqm: 1750,
    wallsSqm: 1150,
    screedSqm: 1250,
    facadeSqm: 640,
  },
  ...Array.from({ length: 15 }, (_, idx): ErpSiteLevel => {
    const floorNo = idx + 2; // E02 .. E16
    const elev = round2(4.2 + idx * 3.0);
    return {
      code: `AVG-E${String(floorNo).padStart(2, '0')}`,
      name: `Етаж ${floorNo} - Типов`,
      elevationM: elev,
      elevationLabel: `к. +${elev.toFixed(2)} м`,
      section: 'Секция А + Б',
      rzpSqm: 1380,
      wallsSqm: 1928,
      screedSqm: 1180,
      facadeSqm: 553,
    };
  }),
  {
    code: 'AVG-E17',
    name: 'Етаж 17 - Панорамен VIP',
    elevationM: 49.2,
    elevationLabel: 'к. +49.20 м',
    section: 'Секция А',
    rzpSqm: 860,
    wallsSqm: 1120,
    screedSqm: 740,
    facadeSqm: 440,
    isVip: true,
  },
  {
    code: 'AVG-E18',
    name: 'Етаж 18 - Пентхаус VIP',
    elevationM: 52.2,
    elevationLabel: 'к. +52.20 м',
    section: 'Секция А',
    rzpSqm: 680,
    wallsSqm: 890,
    screedSqm: 590,
    facadeSqm: 380,
    isVip: true,
  },
];

/**
 * Пълен готов Мапинг речник + BOM рецепти от Таб 2 на Arteks_Avigea_Live_Mapping_i_Ostoinostiavane.xlsx,
 * допълнен с C16/20, C30/37, Армировка B500 и СМР услуги (Изкоп / Кофраж) от КСС_Авигея_оригинал_demo.xlsx.
 */
export const AVIGEA_SEED_MAPPING_RULES: ErpKssMappingRule[] = [
  {
    id: 'MAP-01',
    rawPattern: 'Пдложен бетон C12/15 под фундаментна плоча',
    aliases: ['Подложен бетон C12/15', 'Бетон C12/15', 'пдложен бетон'],
    sourceUnit: 'м³',
    mappingKind: 'direct_sku',
    targetSkuCode: 'BET-0005',
    targetMaterialId: 'MAT-17',
    targetUnit: 'м³',
    conversionFactor: 1,
    notes: 'Авто-корекция на правописна грешка „Пдложен“ -> Подложен бетон C12/15',
  },
  {
    id: 'MAP-02',
    rawPattern: 'Бетон водоплътен C30/37 В8 сутерен и подземна улица',
    aliases: [
      'Бетон C30/37 за фундаменти',
      'Бетон C30/37 за сутеренни стени',
      'Бетон C30/37 за шайби',
      'Бетон C30/37 за колони',
      'Бетон C30/37 за греди',
      'Бетон C30/37 за плочи',
      'Бетон C30/37 за стълби',
      'Бетон C30/37',
    ],
    sourceUnit: 'м³',
    mappingKind: 'direct_sku',
    targetSkuCode: 'BET-0004',
    targetMaterialId: 'MAT-16',
    targetUnit: 'м³',
    conversionFactor: 1,
    notes: '1:1 мапинг към водоплътен конструктивен бетон C30/37 W8',
  },
  {
    id: 'MAP-03',
    rawPattern: 'Бетон C25/30 S4 помпа (плочи, колони, асасньорна шахта)',
    aliases: ['Бетон C25/30 S4 помпа', 'Бетон C25/30', 'асасньорна шахта'],
    sourceUnit: 'м³',
    mappingKind: 'direct_sku',
    targetSkuCode: 'BET-0003',
    targetMaterialId: 'MAT-15',
    targetUnit: 'м³',
    conversionFactor: 1,
    notes: 'Коригира „асасньорна“ -> конструктивен бетон C25/30 S4',
  },
  {
    id: 'MAP-04',
    rawPattern: 'Бетон С16/20 за подложен бетон/2*5cm/',
    aliases: ['Подложен бетон C16/20', 'Бетон C16/20'],
    sourceUnit: 'м³',
    mappingKind: 'direct_sku',
    targetSkuCode: 'BET-0006',
    targetMaterialId: 'MAT-18',
    targetUnit: 'м³',
    conversionFactor: 1,
    notes: 'Подложен бетон C16/20 от КСС Авигея оригинал',
  },
  {
    id: 'MAP-05',
    rawPattern: 'Арматурна стомана B500C Ф20 (по спецификация)',
    aliases: ['Арматура Ф20', 'B500C Ф20'],
    sourceUnit: 'кг',
    mappingKind: 'unit_conversion',
    targetSkuCode: 'ARM-0006',
    targetMaterialId: 'MAT-22',
    targetUnit: 'т',
    conversionFactor: 0.001,
    notes: 'КРИТИЧНО: КСС идва в кг, ERP складът е в тонове -> автоматично / 1000',
  },
  {
    id: 'MAP-06',
    rawPattern: 'Арм. стомана В500С Ф16 - колони и греди',
    aliases: ['Арматура Ф16', 'B500C Ф16'],
    sourceUnit: 'кг',
    mappingKind: 'unit_conversion',
    targetSkuCode: 'ARM-0005',
    targetMaterialId: 'MAT-21',
    targetUnit: 'т',
    conversionFactor: 0.001,
    notes: 'Конверсия кг -> т (x0.001) + кирилица В500С -> B500C',
  },
  {
    id: 'MAP-07',
    rawPattern: 'Желязо армировъчно В500С d12 (плочи и шайби)',
    aliases: ['Армировка B500', 'Арматура B500', 'Арматура Ф12', 'B500C d12'],
    sourceUnit: 'кг',
    mappingKind: 'unit_conversion',
    targetSkuCode: 'ARM-0004',
    targetMaterialId: 'MAT-20',
    targetUnit: 'т',
    conversionFactor: 0.001,
    notes: 'Конверсия кг -> т (x0.001) без загуба на точност (вкл. сборна Армировка B500)',
  },
  {
    id: 'MAP-08',
    rawPattern: 'Армировка Ф8 стремена B500C',
    aliases: ['Арматура Ф8', 'B500C Ф8'],
    sourceUnit: 'кг',
    mappingKind: 'unit_conversion',
    targetSkuCode: 'ARM-0003',
    targetMaterialId: 'MAT-19',
    targetUnit: 'т',
    conversionFactor: 0.001,
    notes: 'Конверсия кг -> т (x0.001)',
  },
  {
    id: 'MAP-09',
    rawPattern: 'Тухлена зидария външни стени 25 см (Поротерм 25)',
    aliases: ['Тухлена зидария 25 см', 'Поротерм 25'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0006',
    targetMaterialId: 'MAT-23',
    targetUnit: 'бр.',
    conversionFactor: 10.7,
    notes: '1 м² зидария 25 см = 10.70 бр. тухли Porotherm 25',
  },
  {
    id: 'MAP-10',
    rawPattern: 'Преградни тухлени стени 12 см (Поротерм 12)',
    aliases: ['Тухлена зидария 12 см', 'Поротерм 12'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0007',
    targetMaterialId: 'MAT-24',
    targetUnit: 'бр.',
    conversionFactor: 8,
    notes: '1 м² преградна стена = 8.00 бр. тухли Porotherm 12',
  },
  {
    id: 'MAP-11',
    rawPattern: 'Зидарски разтвор за тухлена зидария (25 и 12 см)',
    aliases: ['Зидарски разтвор MM50'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0008',
    targetMaterialId: 'MAT-25',
    targetUnit: 'торба',
    conversionFactor: 0.52,
    notes: 'Усреднена разходна норма 0.52 торби MM50 на м² обща зидария',
  },
  {
    id: 'MAP-12',
    rawPattern: 'Битумна хидроизолация 2 пласта SBS сутерен',
    aliases: ['Битумна хидроизолация SBS 2 пласта'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0009',
    targetMaterialId: 'MAT-26',
    targetUnit: 'м²',
    conversionFactor: 2,
    notes: 'Двупластова хидроизолация = 2.00 м² руло на 1 м² площ',
  },
  {
    id: 'MAP-13',
    rawPattern: 'Мазана хидроизолация бани и тераси 2К',
    aliases: ['Мазана хидроизолация 2К'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0010',
    targetMaterialId: 'MAT-27',
    targetUnit: 'компл.',
    conversionFactor: 0.14,
    notes: '0.14 комплекта 24 кг на 1 м² мокри помещения/тераси',
  },
  {
    id: 'MAP-14',
    rawPattern: 'Фасадна топлоизолация каменна вата 12 см',
    aliases: ['Каменна вата 12 см', 'Каменна вата 120 мм'],
    sourceUnit: 'м²',
    mappingKind: 'direct_sku',
    targetSkuCode: 'STR-0011',
    targetMaterialId: 'MAT-28',
    targetUnit: 'м²',
    conversionFactor: 1,
    notes: '1.00 м² каменна вата 120 мм (+5% брак от каталога)',
  },
  {
    id: 'MAP-15',
    rawPattern: 'Лепило и шпакловка за фасадна вата (10 кг/м²)',
    aliases: ['Лепило за фасадна вата', 'ProContact 25кг'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0013',
    targetMaterialId: 'MAT-30',
    targetUnit: 'торба',
    conversionFactor: 0.4,
    notes: '10 кг/м² = 0.40 торби 25 кг Baumit ProContact на м² фасада',
  },
  {
    id: 'MAP-16',
    rawPattern: 'Топлоизолация цокъл и сутерен XPS 100 мм',
    aliases: ['XPS 100 мм'],
    sourceUnit: 'м²',
    mappingKind: 'direct_sku',
    targetSkuCode: 'STR-0012',
    targetMaterialId: 'MAT-29',
    targetUnit: 'м²',
    conversionFactor: 1,
    notes: '1.00 м² XPS 100 мм',
  },
  {
    id: 'MAP-17',
    rawPattern: 'Машинна гипсова мазилка стени и тавани 15 мм',
    aliases: ['Гипсова мазилка Knauf MP75', 'Машинна мазилка MP75'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0014',
    targetMaterialId: 'MAT-31',
    targetUnit: 'торба',
    conversionFactor: 0.55,
    notes: '16.5 кг/м² = 0.55 торби Knauf MP75 (30 кг) на 1 м² стени/тавани',
  },
  {
    id: 'MAP-18',
    rawPattern: 'Грундиране на бетонни повърхности преди мазилка',
    aliases: ['Бетонконтакт грунд'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0015',
    targetMaterialId: 'MAT-32',
    targetUnit: 'кг',
    conversionFactor: 0.28,
    notes: '0.28 кг бетонконтакт на 1 м² бетон',
  },
  {
    id: 'MAP-19',
    rawPattern: 'Циментова армирана замазка 4 см по подове',
    aliases: ['Циментова замазка Solido E225'],
    sourceUnit: 'м²',
    mappingKind: 'bom_recipe',
    targetSkuCode: 'STR-0016',
    targetMaterialId: 'MAT-33',
    targetUnit: 'торба',
    conversionFactor: 3.2,
    notes: '80 кг/м² = 3.20 торби 25 кг Baumit Solido E225 на 1 м² под',
  },
  {
    id: 'MAP-20',
    rawPattern: 'Шумоизолационна подложка EPS-T 30 мм под замазка',
    aliases: ['EPS-T 30 мм'],
    sourceUnit: 'м²',
    mappingKind: 'direct_sku',
    targetSkuCode: 'STR-0017',
    targetMaterialId: 'MAT-34',
    targetUnit: 'м²',
    conversionFactor: 1,
    notes: '1.00 м² подложка EPS-T 30 мм под замазка',
  },
  {
    id: 'MAP-21',
    rawPattern: 'Силов кабел СВТ-с 3х2.5 контакти (по Ел. проект)',
    aliases: ['Кабел СВТ 3х2.5'],
    sourceUnit: 'м',
    mappingKind: 'direct_sku',
    targetSkuCode: 'ELK-0002',
    targetMaterialId: 'MAT-35',
    targetUnit: 'м',
    conversionFactor: 1,
    notes: 'Изписване в метри от макари по 100 м',
  },
  {
    id: 'MAP-22',
    rawPattern: 'Силов кабел СВТ-с 3х1.5 осветление',
    aliases: ['Кабел СВТ 3х1.5'],
    sourceUnit: 'м',
    mappingKind: 'direct_sku',
    targetSkuCode: 'ELK-0003',
    targetMaterialId: 'MAT-36',
    targetUnit: 'м',
    conversionFactor: 1,
    notes: 'Изписване в метри от макари по 100 м',
  },
  {
    id: 'MAP-23',
    rawPattern: 'Гофрирана тръба Ф20 труднозапалима',
    aliases: ['Гофре Ф20'],
    sourceUnit: 'м',
    mappingKind: 'direct_sku',
    targetSkuCode: 'ELK-0004',
    targetMaterialId: 'MAT-37',
    targetUnit: 'м',
    conversionFactor: 1,
    notes: 'Изписване в метри от кангали по 50 м',
  },
  {
    id: 'MAP-24',
    rawPattern: 'Водопроводни тръби PPR Ф25 с фибровлакно',
    aliases: ['Тръба PPR Ф25'],
    sourceUnit: 'м',
    mappingKind: 'direct_sku',
    targetSkuCode: 'VIK-0003',
    targetMaterialId: 'MAT-38',
    targetUnit: 'м',
    conversionFactor: 1,
    notes: 'Изписване в метри',
  },
  {
    id: 'MAP-25',
    rawPattern: 'Медна изолирана тръба Ф12 за климатизация',
    aliases: ['Медна тръба Ф12'],
    sourceUnit: 'м',
    mappingKind: 'direct_sku',
    targetSkuCode: 'VIK-0004',
    targetMaterialId: 'MAT-39',
    targetUnit: 'м',
    conversionFactor: 1,
    notes: 'Изписване в метри от ролки по 50 м (Hard режим)',
  },
  {
    id: 'MAP-26',
    rawPattern: 'Подова настилка гранитогрес 60х60 общи части/фоайе',
    aliases: ['Гранитогрес 60х60'],
    sourceUnit: 'м²',
    mappingKind: 'direct_sku',
    targetSkuCode: 'STR-0018',
    targetMaterialId: 'MAT-40',
    targetUnit: 'м²',
    conversionFactor: 1,
    notes: '1.00 м² гранитогрес (+8% срязване от каталога)',
  },
  {
    id: 'MAP-27',
    rawPattern: 'Доставка и монтаж входни блиндирани врати апартаменти',
    aliases: ['Входна блиндирана врата Solid'],
    sourceUnit: 'бр.',
    mappingKind: 'direct_sku',
    targetSkuCode: 'STR-0019',
    targetMaterialId: 'MAT-41',
    targetUnit: 'бр.',
    conversionFactor: 1,
    notes: '1:1 бройка по апартаменти (Hard режим)',
  },
  // СМР услуги / труд без складово изписване (от КСС_Авигея_оригинал_demo.xlsx)
  {
    id: 'MAP-SMR-01',
    rawPattern: 'Изкоп машинен за фундаменти/без разбухване/',
    aliases: ['Изкоп машинен', 'Машинен изкоп', 'Направа на изкоп'],
    sourceUnit: 'м³',
    mappingKind: 'service_smr',
    conversionFactor: 1,
    serviceUnitPriceEur: 18.5,
    notes: 'СМР услуга / механизация без складов материал — влиза само в бюджета на обекта',
  },
  {
    id: 'MAP-SMR-02',
    rawPattern: 'Кофраж на плочи',
    aliases: [
      'Кофраж на подложен бетон',
      'Кофраж на фундаменти',
      'Кофраж на сутеренни стени',
      'Кофраж на шайби',
      'Кофраж на колони',
      'Кофраж на греди',
      'Кофраж на стълби',
      'Направа на кофраж',
    ],
    sourceUnit: 'м²',
    mappingKind: 'service_smr',
    conversionFactor: 1,
    serviceUnitPriceEur: 24.0,
    notes: 'СМР труд/кофражна услуга в м² — без складово изписване на консуматив',
  },
];

// ============================================================================
// 3. ПАРСЕР ЗА EXCEL / CSV С ИНТЕЛИГЕНТНО ОТКРИВАНЕ НА ЗАГЛАВЕН РЕД
// ============================================================================

export interface RawKssInputRow {
  rowNo: number;
  wbsCode?: string;
  levelLabel?: string;
  discipline?: string;
  rawDescription: string;
  rawUnit: string;
  rawQty: number;
  providedSku?: string;
  providedMaterialId?: string;
  providedUnitPriceEur?: number;
  limitMode?: 'soft' | 'hard';
  siteHint?: string;
  levelDistribution?: Record<string, number>;
}

const HEADER_TOKENS = [
  'ксс код',
  'наименование',
  'описание',
  'вид смр',
  'позиция',
  'материал',
  'артикул',
  'основна мярка',
  'мярка',
  'м.ед',
  'лимит по ксс',
  'лимит',
  'количество',
  'к-во',
  'кол.',
  'wbs',
  'ниво',
  'етап',
  'кота',
  'обект',
  'проектна част',
  'базова цена',
  'планова цена',
  'ед.цена',
  'ед. цена',
  'цена',
  'код',
  'sku',
  'ksscode',
  'materialid',
  'limitqty',
  'categoryname',
];

const FOOTER_SKIP_PATTERNS = [
  /^общо(?![\p{L}\p{N}])/iu,
  /^обща\s+сума/iu,
  /^20%\s*ддс/iu,
  /^ддс(?![\p{L}\p{N}])/iu,
  /^контролни\s+суми/iu,
  /^сума\s+без\s+ддс/iu,
  /^всичко(?![\p{L}\p{N}])/iu,
];

function parseNumericCell(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .replace(/[^0-9.-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Интелигентно открива заглавния ред в 2D таблица (от XLSX/CSV с произволни шапки),
 * вместо сляпо да приема ред 0 за заглавен!
 */
export function detectHeaderRowIndex(aoa: unknown[][], maxScanRows = 25): number {
  let bestIdx = 0;
  let bestScore = -1;

  const limit = Math.min(aoa.length, maxScanRows);
  for (let i = 0; i < limit; i++) {
    const row = aoa[i];
    if (!Array.isArray(row)) continue;
    const cells = row.map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean);
    if (cells.length < 2) continue;

    let score = 0;
    for (const cell of cells) {
      for (const tok of HEADER_TOKENS) {
        if (cell === tok || cell.includes(tok)) {
          score += tok.length >= 4 ? 3 : 2;
          break;
        }
      }
      if (cell === '№' || cell === '#' || cell === 'no') score += 1;
    }
    // Редове с 1 огромно заглавие ("СУРОВО ПРОЕКТАНТСКО КСС...") получават наказание
    if (cells.length === 1) score -= 5;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestScore > 0 ? bestIdx : 0;
}

/**
 * Парсва 2D таблица (от `XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })` или CSV)
 * до чисти `RawKssInputRow[]`, поддържайки файлове със заглавни шапки, празни редове и ДДС суми.
 */
export function parseSmartKssSheet(aoa: unknown[][]): {
  headerRowIndex: number;
  headers: string[];
  rows: RawKssInputRow[];
} {
  if (!aoa.length) return { headerRowIndex: 0, headers: [], rows: [] };

  const headerRowIndex = detectHeaderRowIndex(aoa);
  const rawHeaders = (aoa[headerRowIndex] || []).map((c) => String(c ?? '').trim());
  const lowerHeaders = rawHeaders.map((h) => h.toLowerCase());

  const findCol = (preds: Array<(h: string, idx: number) => boolean>): number => {
    for (const p of preds) {
      const idx = lowerHeaders.findIndex((h, i) => p(h, i));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const colNo = findCol([(h) => h === '№' || h === '#' || h === 'no']);
  const colWbs = findCol([
    (h) => h.includes('ксс код') || h.includes('код ксс') || h.includes('wbs') || h === 'ksscode',
    (h) => h === 'етап' || h === 'stageid',
  ]);
  const colSite = findCol([
    (h) => h === 'обект' || h.includes('код обект') || h === 'site' || h === 'siteid' || h === 'sitecode',
  ]);
  const colLevel = findCol([
    (h, idx) => idx !== colWbs && (h.includes('ниво') || h.includes('кота') || h.includes('етап')),
  ]);
  const colDisc = findCol([(h) => h.includes('проектна част') || h.includes('част') || h.includes('дисциплина')]);
  const colSku = findCol([
    (h, idx) =>
      idx !== colWbs &&
      idx !== colSite &&
      (h === 'sku' ||
        h.includes('sku код') ||
        h === 'код' ||
        h.includes('код артикул') ||
        h.includes('код материал') ||
        h.includes('каталожен код') ||
        h === 'materialcode' ||
        h === 'materialid' ||
        h === 'code'),
  ]);
  const colDesc = findCol([
    (h) => h.includes('сурово описание') || h.includes('описание на смр'),
    (h) => h.includes('вид смр'),
    (h) =>
      h.includes('наименование') ||
      h.includes('материал') ||
      h.includes('артикул') ||
      h.includes('описание') ||
      h.includes('позиция') ||
      h.includes('categoryname') ||
      h === 'name',
  ]);
  const colUnit = findCol([
    (h) => h.includes('основна мярка') || h.includes('мярка') || h.includes('м.ед') || h === 'ед.' || h === 'unit',
  ]);
  const colQty = findCol([
    (h) =>
      h.includes('лимит по ксс') ||
      h.includes('количество') ||
      h.includes('кол. ксс') ||
      h.includes('к-во') ||
      h.includes('общо по ксс') ||
      h.includes('лимит'),
    (h) => h === 'limitqty' || h === 'qty' || h.startsWith('кол'),
  ]);
  const colPrice = findCol([
    (h) =>
      h.includes('базова цена') ||
      h.includes('планова цена') ||
      h.includes('ед.цена') ||
      h.includes('ед. цена') ||
      h.includes('цена') ||
      h === 'plannedpriceeur' ||
      h === 'unitpriceeur' ||
      h === 'price',
  ]);
  const colMode = findCol([(h) => h.includes('режим') || h.includes('контрол') || h === 'limitmode']);

  // Откриване на евентуални колони за разбивка по нива (напр. „к. -3.60 (Сутерен)“, „к. +4.20 (Ет. 2)“)
  const levelColIndices: Array<{ idx: number; label: string }> = [];
  rawHeaders.forEach((h, idx) => {
    if (idx === colLevel) return;
    if (/(?:кота|к\.)\s*[+±-]?\s*\d/i.test(h) || /^AVG-[SPE]\d{2}/i.test(h)) {
      levelColIndices.push({ idx, label: h });
    }
  });

  const rows: RawKssInputRow[] = [];
  let seq = 0;

  for (let r = headerRowIndex + 1; r < aoa.length; r++) {
    const row = aoa[r];
    if (!Array.isArray(row)) continue;

    const desc = colDesc >= 0 ? String(row[colDesc] ?? '').trim() : '';
    const joinedNonEmpty = row.map((c) => String(c ?? '').trim()).filter(Boolean);
    if (joinedNonEmpty.length === 0) continue;

    // Пропускане на сумарни / ДДС / контролни редове
    const checkText = desc || joinedNonEmpty[0] || '';
    if (FOOTER_SKIP_PATTERNS.some((rx) => rx.test(checkText))) {
      continue;
    }

    const qty = colQty >= 0 ? parseNumericCell(row[colQty]) : 0;
    const unit = colUnit >= 0 ? String(row[colUnit] ?? '').trim() : '';
    if (!desc || qty <= 0) continue;

    seq += 1;
    const rowNoVal = colNo >= 0 ? parseNumericCell(row[colNo]) : seq;
    const wbsCode = colWbs >= 0 ? String(row[colWbs] ?? '').trim() || undefined : undefined;
    const siteHint = colSite >= 0 ? String(row[colSite] ?? '').trim() || undefined : undefined;
    const levelLabel = colLevel >= 0 ? String(row[colLevel] ?? '').trim() || undefined : undefined;
    const discipline = colDisc >= 0 ? String(row[colDisc] ?? '').trim() || undefined : undefined;
    const skuCell = colSku >= 0 ? String(row[colSku] ?? '').trim() || undefined : undefined;
    const priceCell = colPrice >= 0 ? parseNumericCell(row[colPrice]) : 0;
    const modeCell = colMode >= 0 ? String(row[colMode] ?? '').trim().toLowerCase() : '';

    let levelDistribution: Record<string, number> | undefined;
    if (levelColIndices.length > 0) {
      levelDistribution = {};
      for (const lc of levelColIndices) {
        const cellRaw = row[lc.idx];
        if (cellRaw !== '' && cellRaw !== null && cellRaw !== undefined) {
          levelDistribution[lc.label] = parseNumericCell(cellRaw);
        }
      }
    }

    rows.push({
      rowNo: rowNoVal > 0 ? rowNoVal : seq,
      wbsCode,
      siteHint,
      levelLabel,
      discipline,
      rawDescription: desc,
      rawUnit: unit || 'бр.',
      rawQty: qty,
      providedSku: skuCell,
      providedUnitPriceEur: priceCell > 0 ? priceCell : undefined,
      limitMode:
        modeCell === 'hard' || modeCell.includes('твърд')
          ? 'hard'
          : modeCell === 'soft' || modeCell.includes('мек')
            ? 'soft'
            : undefined,
      levelDistribution,
    });
  }

  return { headerRowIndex, headers: rawHeaders, rows };
}

// ============================================================================
// 4. МАПИНГ ДВИГАТЕЛ И ЖИВО ОСТОЙНОСТЯВАНЕ В EUR (НУЛЕВ FALLBACK КЪМ MAT-01!)
// ============================================================================

export interface EvaluatedKssRow {
  rowNo: number;
  wbsCode?: string;
  levelCode?: string;
  levelLabel?: string;
  discipline: string;
  rawDescription: string;
  normalizedDescription: string;
  rawUnit: string;
  rawQty: number;
  status: KssLineMappingStatus;
  mappingKind?: KssMappingKind;
  mappingRuleId?: string;
  materialId: string; // '' при service_smr или unmapped — НИКОГА fallback към MAT-01!
  skuCode?: string;
  materialName?: string;
  erpUnit: string;
  conversionFactor: number;
  isKgToTon: boolean;
  erpBaseQty: number;
  wastePct: number;
  limitQtyWithWaste: number;
  unitPriceEur: number;
  estimatedBudgetEur: number;
  limitMode: 'soft' | 'hard';
  dualQtyDisplay: string;
  notes?: string;
  levelDistribution?: Record<string, number>;
}

export interface DisciplineBudgetRow {
  discipline: string;
  linesCount: number;
  budgetEur: number;
  sharePct: number;
}

export interface KssLiveValuationReport {
  rows: EvaluatedKssRow[];
  totalLines: number;
  mappedCount: number;
  serviceSmrCount: number;
  unmappedCount: number;
  autoMapPct: number;
  totalBudgetEur: number;
  byDiscipline: DisciplineBudgetRow[];
  /** Строго групирани количества по мерна единица (НИКОГА смесване на м³ + м² + кг!) */
  totalsByUnit: Record<string, number>;
}

const SERVICE_SMR_REGEX =
  /(?<![\p{L}\p{N}])(изкоп|кофраж|демонтаж|разрушаване|извозване на земни маси|уплътняване|обратен насип|обратна засипка|механизиран труд|услуга)(?![\p{L}\p{N}])/iu;

function findBestMappingRule(
  row: RawKssInputRow,
  rules: ErpKssMappingRule[],
  matByCode?: Map<string, ErpMaterial>,
  matById?: Map<string, ErpMaterial>
): ErpKssMappingRule | undefined {
  const normDesc = normalizeKssText(row.rawDescription);
  const normUnit = normalizeUnit(row.rawUnit);

  const ruleConflictsWithSpecs = (rule: ErpKssMappingRule): boolean => {
    if (rule.mappingKind === 'service_smr') return false;
    const targetMat =
      (rule.targetSkuCode && matByCode?.get(normalizeSkuCode(rule.targetSkuCode))) ||
      (rule.targetMaterialId && matById?.get(rule.targetMaterialId.toUpperCase()));
    if (!targetMat) return false;
    return hasConflictingTechnicalSpecs(row.rawDescription, `${targetMat.code} ${targetMat.name}`);
  };

  // 1) Точно съвпадение по нормализиран rawPattern
  for (const rule of rules) {
    if (normalizeKssText(rule.rawPattern) === normDesc && !ruleConflictsWithSpecs(rule)) {
      return rule;
    }
  }

  // 2) Точно съвпадение по някой от алиасите
  for (const rule of rules) {
    if (
      rule.aliases?.some((al) => normalizeKssText(al) === normDesc) &&
      !ruleConflictsWithSpecs(rule)
    ) {
      return rule;
    }
  }

  // 3) Частично включване (най-дълъг съвпадащ шаблон/алиас, със строга защита на техническите размери/марки)
  let bestRule: ErpKssMappingRule | undefined;
  let bestScore = 0;
  for (const rule of rules) {
    if (ruleConflictsWithSpecs(rule)) continue;
    const candidates = [rule.rawPattern, ...(rule.aliases || [])]
      .map(normalizeKssText)
      .filter((c) => c.length >= 6);
    for (const cand of candidates) {
      if (normDesc.includes(cand) || cand.includes(normDesc)) {
        let score = Math.min(cand.length, normDesc.length);
        // Бонус при съвпадение на изходната мерна единица
        const rSrc = normalizeUnit(rule.sourceUnit);
        if (rSrc === normUnit || (isLinearMeterUnit(rSrc) && isLinearMeterUnit(normUnit))) {
          score += 8;
        }
        if (score > bestScore) {
          bestScore = score;
          bestRule = rule;
        }
      }
    }
  }
  return bestScore >= 10 ? bestRule : undefined;
}

/**
 * Оценява и остойностява в EUR набор от сурови КСС редове.
 * - ГАРАНТИРА 0 fallback към materials[0] / MAT-01!
 * - Прилага конверсия кг -> т (x0.001) и BOM рецепти.
 * - Включва % технологичен брак от номенклатурата.
 * - Групира сумите по мерни единици без смесване на м³ + м² + кг.
 */
export function evaluateRawKssRows(
  rawRows: RawKssInputRow[],
  materials: ErpMaterial[],
  rules: ErpKssMappingRule[],
  siteLevels: ErpSiteLevel[] = []
): KssLiveValuationReport {
  const matById = new Map<string, ErpMaterial>();
  const matByCode = new Map<string, ErpMaterial>();
  for (const m of materials) {
    if (m.archived) continue;
    matById.set(m.id.toUpperCase(), m);
    matByCode.set(normalizeSkuCode(m.code), m);
    matByCode.set(m.code.toUpperCase(), m);
  }

  const evaluated: EvaluatedKssRow[] = [];
  let mappedCount = 0;
  let serviceSmrCount = 0;
  let unmappedCount = 0;
  let totalBudgetCents = 0;
  const totalsByUnit: Record<string, number> = {};
  const discAcc = new Map<string, { linesCount: number; budgetCents: number }>();

  for (const row of rawRows) {
    const normDesc = normalizeKssText(row.rawDescription);
    const normRawUnit = normalizeUnit(row.rawUnit) || row.rawUnit;
    const discipline = row.discipline?.trim() || 'Общи СМР';
    const matchedLevel = matchSiteLevelFromText(
      `${row.levelLabel || ''} ${row.wbsCode || ''} ${row.rawDescription}`,
      siteLevels
    );

    // Стъпка А: Провери дали редът има изрично подаден валиден SKU или materialId
    let resolvedMat: ErpMaterial | undefined;
    if (row.providedMaterialId) {
      resolvedMat = matById.get(row.providedMaterialId.trim().toUpperCase());
    }
    if (!resolvedMat && row.providedSku) {
      const cleanSku = normalizeSkuCode(row.providedSku);
      resolvedMat =
        matByCode.get(cleanSku) ||
        matByCode.get(row.providedSku.trim().toUpperCase()) ||
        matById.get(row.providedSku.trim().toUpperCase());
    }

    // Стъпка Б: Провери Мапинг речника / BOM рецептите (запазва разходните норми торби/м², със защита от конфликт Ф12/Ф16/B500B)
    const matchedRule = !resolvedMat
      ? findBestMappingRule(row, rules, matByCode, matById)
      : undefined;
    if (!resolvedMat && matchedRule && matchedRule.mappingKind !== 'service_smr') {
      if (matchedRule.targetSkuCode) {
        resolvedMat =
          matByCode.get(normalizeSkuCode(matchedRule.targetSkuCode)) ||
          matByCode.get(matchedRule.targetSkuCode.toUpperCase());
      }
      if (!resolvedMat && matchedRule.targetMaterialId) {
        resolvedMat = matById.get(matchedRule.targetMaterialId.toUpperCase());
      }
    }

    // Стъпка В: Ако няма BOM правило, провери директен мач към каталожните артикули (със строга защита на размери/диаметри)
    if (!resolvedMat && !matchedRule) {
      const catMatch = matchOfferLineToCatalog(
        row.rawDescription,
        { materials, kssMappingRules: [] },
        row.providedSku
      );
      if (catMatch.material && catMatch.confidence >= 85) {
        resolvedMat = matById.get(catMatch.material.id.toUpperCase()) || catMatch.material;
      }
    }

    // Резултат 1: СМР услуга / труд без складов материал (service_smr)
    const isServiceByRule = matchedRule?.mappingKind === 'service_smr';
    const isServiceByText = !resolvedMat && !matchedRule && SERVICE_SMR_REGEX.test(normDesc);
    if (isServiceByRule || isServiceByText) {
      serviceSmrCount += 1;
      const unitPrice =
        row.providedUnitPriceEur && row.providedUnitPriceEur > 0
          ? round2(row.providedUnitPriceEur)
          : round2(matchedRule?.serviceUnitPriceEur ?? (normDesc.includes('изкоп') ? 18.5 : 24.0));
      const budgetCents = Math.round(row.rawQty * unitPrice * 100);
      totalBudgetCents += budgetCents;
      const budgetEur = budgetCents / 100;

      totalsByUnit[normRawUnit] = round3((totalsByUnit[normRawUnit] || 0) + row.rawQty);
      const dEntry = discAcc.get(discipline) || { linesCount: 0, budgetCents: 0 };
      dEntry.linesCount += 1;
      dEntry.budgetCents += budgetCents;
      discAcc.set(discipline, dEntry);

      evaluated.push({
        rowNo: row.rowNo,
        wbsCode: row.wbsCode,
        levelCode: matchedLevel?.code,
        levelLabel: row.levelLabel || matchedLevel?.elevationLabel,
        discipline,
        rawDescription: row.rawDescription,
        normalizedDescription: normalizeScheduleTaskName(row.rawDescription),
        rawUnit: normRawUnit,
        rawQty: row.rawQty,
        status: 'service_smr',
        mappingKind: 'service_smr',
        mappingRuleId: matchedRule?.id,
        materialId: '',
        erpUnit: normRawUnit,
        conversionFactor: 1,
        isKgToTon: false,
        erpBaseQty: round3(row.rawQty),
        wastePct: 0,
        limitQtyWithWaste: round3(row.rawQty),
        unitPriceEur: unitPrice,
        estimatedBudgetEur: budgetEur,
        limitMode: row.limitMode || 'soft',
        dualQtyDisplay: formatDualUnitConversion(row.rawQty, normRawUnit, row.rawQty, normRawUnit),
        notes: matchedRule?.notes || 'СМР услуга / труд без складово изписване',
        levelDistribution: row.levelDistribution,
      });
      continue;
    }

    // Резултат 2: Успешно мапнат към складов SKU (mapped)
    if (resolvedMat) {
      mappedCount += 1;
      const erpUnit = normalizeUnit(resolvedMat.unit) || resolvedMat.unit;
      const { factor, isKgToTon } = resolveUnitConversionFactor(
        normRawUnit,
        erpUnit,
        matchedRule?.conversionFactor
      );
      const erpBaseQty = round3(row.rawQty * factor);
      const wastePct = resolvedMat.allowedBracPct ?? 0;
      const limitQtyWithWaste = round3(erpBaseQty * (1 + wastePct / 100));
      const unitPrice =
        row.providedUnitPriceEur && row.providedUnitPriceEur > 0
          ? round2(row.providedUnitPriceEur)
          : round2(resolvedMat.unitPriceEur);
      const budgetCents = Math.round(limitQtyWithWaste * unitPrice * 100);
      totalBudgetCents += budgetCents;
      const budgetEur = budgetCents / 100;

      totalsByUnit[erpUnit] = round3((totalsByUnit[erpUnit] || 0) + limitQtyWithWaste);
      const dEntry = discAcc.get(discipline) || { linesCount: 0, budgetCents: 0 };
      dEntry.linesCount += 1;
      dEntry.budgetCents += budgetCents;
      discAcc.set(discipline, dEntry);

      const resolvedKind: KssMappingKind = matchedRule?.mappingKind
        ? matchedRule.mappingKind
        : isKgToTon
          ? 'unit_conversion'
          : factor !== 1
            ? 'bom_recipe'
            : 'direct_sku';

      evaluated.push({
        rowNo: row.rowNo,
        wbsCode: row.wbsCode,
        levelCode: matchedLevel?.code,
        levelLabel: row.levelLabel || matchedLevel?.elevationLabel,
        discipline,
        rawDescription: row.rawDescription,
        normalizedDescription: normalizeScheduleTaskName(row.rawDescription),
        rawUnit: normRawUnit,
        rawQty: row.rawQty,
        status: 'mapped',
        mappingKind: resolvedKind,
        mappingRuleId: matchedRule?.id,
        materialId: resolvedMat.id,
        skuCode: resolvedMat.code,
        materialName: resolvedMat.name,
        erpUnit,
        conversionFactor: factor,
        isKgToTon,
        erpBaseQty,
        wastePct,
        limitQtyWithWaste,
        unitPriceEur: unitPrice,
        estimatedBudgetEur: budgetEur,
        limitMode: row.limitMode || (resolvedMat.hardModeDefault ? 'hard' : 'soft'),
        dualQtyDisplay: formatDualUnitConversion(row.rawQty, normRawUnit, erpBaseQty, erpUnit),
        notes: matchedRule?.notes,
        levelDistribution: row.levelDistribution,
      });
      continue;
    }

    // Резултат 3: Немапнат ред -> Мапинг опашка (НИКОГА fallback към MAT-01!)
    unmappedCount += 1;
    totalsByUnit[normRawUnit] = round3((totalsByUnit[normRawUnit] || 0) + row.rawQty);
    const dEntry = discAcc.get(discipline) || { linesCount: 0, budgetCents: 0 };
    dEntry.linesCount += 1;
    discAcc.set(discipline, dEntry);

    evaluated.push({
      rowNo: row.rowNo,
      wbsCode: row.wbsCode,
      levelCode: matchedLevel?.code,
      levelLabel: row.levelLabel || matchedLevel?.elevationLabel,
      discipline,
      rawDescription: row.rawDescription,
      normalizedDescription: normalizeScheduleTaskName(row.rawDescription),
      rawUnit: normRawUnit,
      rawQty: row.rawQty,
      status: 'unmapped',
      materialId: '',
      erpUnit: normRawUnit,
      conversionFactor: 1,
      isKgToTon: false,
      erpBaseQty: round3(row.rawQty),
      wastePct: 0,
      limitQtyWithWaste: round3(row.rawQty),
      unitPriceEur: 0,
      estimatedBudgetEur: 0,
      limitMode: row.limitMode || 'soft',
      dualQtyDisplay: formatDualUnitConversion(row.rawQty, normRawUnit, row.rawQty, normRawUnit),
      notes: 'Нова позиция - чака избор на артикул в Позиции за свързване.',
      levelDistribution: row.levelDistribution,
    });
  }

  const totalBudgetEur = totalBudgetCents / 100;
  const totalLines = evaluated.length;
  const autoMapPct =
    totalLines > 0 ? round2(((mappedCount + serviceSmrCount) / totalLines) * 100) : 0;

  const byDiscipline: DisciplineBudgetRow[] = Array.from(discAcc.entries()).map(
    ([discipline, acc]) => ({
      discipline,
      linesCount: acc.linesCount,
      budgetEur: acc.budgetCents / 100,
      sharePct:
        totalBudgetCents > 0 ? round2((acc.budgetCents / totalBudgetCents) * 100) : 0,
    })
  );

  return {
    rows: evaluated,
    totalLines,
    mappedCount,
    serviceSmrCount,
    unmappedCount,
    autoMapPct,
    totalBudgetEur,
    byDiscipline,
    totalsByUnit,
  };
}

// ============================================================================
// 5. КОНТРОЛ НА РАЗБИВКА ПО НИВА (NIVO_RAZBIVKA) — БЕЗ СМЕСВАНЕ НА МЕРНИ ЕДИНИЦИ
// ============================================================================

export type LevelBreakdownStatus = 'empty_ready' | 'ok' | 'mismatch_error';

export interface LevelBreakdownRowInput {
  id?: string;
  description: string;
  unit: string;
  totalQty: number;
  levelValues: Record<string, number | '' | null | undefined>;
}

export interface LevelBreakdownValidationResult {
  id?: string;
  description: string;
  unit: string;
  totalQty: number;
  sumByLevels: number;
  diff: number;
  status: LevelBreakdownStatus;
  statusLabelBg: string;
  isBlockingError: boolean;
  readyForAutoRzp: boolean;
  levelValues: Record<string, number>;
}

export interface UnitGroupedLevelSummary {
  unit: string;
  rowCount: number;
  totalKssQty: number;
  totalDistributedQty: number;
  byLevel: Record<string, number>;
}

/**
 * Валидира разбивка по нива:
 * - Всички нива празни/0 -> `empty_ready` (НЕ е грешка! Готовност за „Авто-разпределение по РЗП“)
 * - Сума == общо КСС (±0.01) -> `ok`
 * - Сума > 0 и != общо КСС -> `mismatch_error` (Блокираща грешка с показана разлика)
 */
export function validateLevelBreakdownRow(
  row: LevelBreakdownRowInput
): LevelBreakdownValidationResult {
  const cleanUnit = normalizeUnit(row.unit) || row.unit;
  const numericLevels: Record<string, number> = {};
  let sum = 0;
  let hasAnyNonZero = false;

  for (const [lvlKey, rawVal] of Object.entries(row.levelValues || {})) {
    if (rawVal === '' || rawVal === null || rawVal === undefined) continue;
    const n = Number(rawVal);
    if (Number.isFinite(n) && n > 0) {
      numericLevels[lvlKey] = round3(n);
      sum += n;
      hasAnyNonZero = true;
    } else if (Number.isFinite(n) && n === 0) {
      numericLevels[lvlKey] = 0;
    }
  }

  const sumByLevels = round3(sum);
  const diff = round3(sumByLevels - row.totalQty);

  if (!hasAnyNonZero && row.totalQty > 0) {
    return {
      id: row.id,
      description: row.description,
      unit: cleanUnit,
      totalQty: round3(row.totalQty),
      sumByLevels: 0,
      diff: round3(-row.totalQty),
      status: 'empty_ready',
      statusLabelBg: 'Празно разпределение - готово за „Авто-разпределение по РЗП“',
      isBlockingError: false,
      readyForAutoRzp: true,
      levelValues: numericLevels,
    };
  }

  if (Math.abs(diff) <= 0.01) {
    return {
      id: row.id,
      description: row.description,
      unit: cleanUnit,
      totalQty: round3(row.totalQty),
      sumByLevels,
      diff: 0,
      status: 'ok',
      statusLabelBg: 'Разпределено 100% (OK)',
      isBlockingError: false,
      readyForAutoRzp: false,
      levelValues: numericLevels,
    };
  }

  return {
    id: row.id,
    description: row.description,
    unit: cleanUnit,
    totalQty: round3(row.totalQty),
    sumByLevels,
    diff,
    status: 'mismatch_error',
    statusLabelBg: `Частично/грешно разпределение (разлика ${diff > 0 ? '+' : ''}${diff} ${cleanUnit})`,
    isBlockingError: true,
    readyForAutoRzp: false,
    levelValues: numericLevels,
  };
}

/**
 * Обобщава разбивката по нива СТРОГО ГРУПИРАНО ПО МЕРНА ЕДИНИЦА.
 * Гарантира, че НИКОГА не се сумират м³ + м² + кг в едно общо число!
 */
export function summarizeLevelBreakdownByUnit(
  rows: LevelBreakdownRowInput[]
): {
  validatedRows: LevelBreakdownValidationResult[];
  byUnit: Record<string, UnitGroupedLevelSummary>;
  hasBlockingErrors: boolean;
  emptyReadyCount: number;
  mismatchErrorCount: number;
  okCount: number;
} {
  const validatedRows = rows.map(validateLevelBreakdownRow);
  const byUnit: Record<string, UnitGroupedLevelSummary> = {};

  for (const r of validatedRows) {
    if (!byUnit[r.unit]) {
      byUnit[r.unit] = {
        unit: r.unit,
        rowCount: 0,
        totalKssQty: 0,
        totalDistributedQty: 0,
        byLevel: {},
      };
    }
    const bucket = byUnit[r.unit];
    bucket.rowCount += 1;
    bucket.totalKssQty = round3(bucket.totalKssQty + r.totalQty);
    bucket.totalDistributedQty = round3(bucket.totalDistributedQty + r.sumByLevels);
    for (const [lvl, val] of Object.entries(r.levelValues)) {
      bucket.byLevel[lvl] = round3((bucket.byLevel[lvl] || 0) + val);
    }
  }

  const emptyReadyCount = validatedRows.filter((r) => r.status === 'empty_ready').length;
  const mismatchErrorCount = validatedRows.filter((r) => r.status === 'mismatch_error').length;
  const okCount = validatedRows.filter((r) => r.status === 'ok').length;

  return {
    validatedRows,
    byUnit,
    hasBlockingErrors: mismatchErrorCount > 0,
    emptyReadyCount,
    mismatchErrorCount,
    okCount,
  };
}

/** Автоматично разпределя количество по нивата на обекта пропорционално на РЗП/стени/замазка/фасада */
export function autoDistributeBySiteLevels(
  totalQty: number,
  levels: ErpSiteLevel[],
  basis: 'rzpSqm' | 'wallsSqm' | 'screedSqm' | 'facadeSqm' = 'rzpSqm'
): Record<string, number> {
  if (totalQty <= 0 || levels.length === 0) return {};
  const weights = levels.map((l) => Math.max(0, Number(l[basis] || l.rzpSqm || 0)));
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (totalWeight <= 0) return {};

  const out: Record<string, number> = {};
  let runningSum = 0;
  let maxIdx = 0;
  for (let i = 0; i < levels.length; i++) {
    if (weights[i] > weights[maxIdx]) maxIdx = i;
    const share = round2((totalQty * weights[i]) / totalWeight);
    out[levels[i].code] = share;
    runningSum = round2(runningSum + share);
  }
  // Корекция на закръгляне към най-голямото ниво, така че сумата да е точно 100% от totalQty
  const remainder = round2(totalQty - runningSum);
  if (Math.abs(remainder) > 0) {
    out[levels[maxIdx].code] = round2((out[levels[maxIdx].code] || 0) + remainder);
  }
  return out;
}

// ============================================================================
// 6. ЛИНЕЕН ГРАФИК: ПАРСЕР (EXCEL/CSV/XML/MPP), ПОЕТАПНО ОТКЛЮЧВАНЕ И 14-ДНЕВЕН РАДАР
// ============================================================================

export interface ScheduleImportRowInput {
  wbsCode?: string;
  code?: string;
  name: string;
  plannedStart: string;
  plannedEnd: string;
  forecastEnd?: string;
  durationDays?: number;
  isSummary?: boolean;
  outlineLevel?: number;
  isCompleted?: boolean;
  progressPct?: number;
  linkedMaterialIds?: string[];
  levelCode?: string;
}

function isoDateDaysDiff(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/**
 * Изчислява статуса на поетапно отключване спрямо контролна дата (ТЗ v7.2 т. 12.1 - 12.3):
 * - Приключен / Активен етап -> ОТКЛЮЧЕН (100%)
 * - Предстоящ до 14 дни -> ОТКЛЮЧЕН (Подготовка ≤14д, 100%) + активира 14-дневния радар към ПТО
 * - Бъдещ етап (> 14 дни) -> ЗАКЛЮЧЕН (0%)
 */
export function evaluateScheduleUnlockPhase(
  plannedStart: string,
  plannedEnd: string,
  controlDateIso: string,
  isCompleted = false,
  horizonDays = 14
): {
  unlockPhase: ScheduleUnlockPhase;
  unlockPct: number;
  daysUntilStart: number;
  triggerRadar: boolean;
  status: ErpScheduleStage['status'];
  labelBg: string;
} {
  const ctrl = controlDateIso.slice(0, 10);
  const start = plannedStart.slice(0, 10);
  const end = plannedEnd.slice(0, 10);
  const daysUntilStart = isoDateDaysDiff(ctrl, start);

  if (isCompleted || end < ctrl) {
    return {
      unlockPhase: 'completed_unlocked',
      unlockPct: 100,
      daysUntilStart,
      triggerRadar: false,
      status: 'completed',
      labelBg: 'ОТКЛЮЧЕН (Приключен етап)',
    };
  }
  if (start <= ctrl && ctrl <= end) {
    return {
      unlockPhase: 'active_unlocked',
      unlockPct: 100,
      daysUntilStart,
      triggerRadar: false,
      status: 'on_track',
      labelBg: 'ОТКЛЮЧЕН (Активен етап)',
    };
  }
  if (daysUntilStart >= 0 && daysUntilStart <= horizonDays) {
    return {
      unlockPhase: 'upcoming_14d_unlocked',
      unlockPct: 100,
      daysUntilStart,
      triggerRadar: true,
      status: 'watch',
      labelBg: `ОТКЛЮЧЕН (Подготовка · старт след ${daysUntilStart} д.)`,
    };
  }
  return {
    unlockPhase: 'future_locked',
    unlockPct: 0,
    daysUntilStart,
    triggerRadar: false,
    status: 'on_track',
    labelBg: `ЗАКЛЮЧЕН (Бъдещ етап · старт след ${daysUntilStart} д.)`,
  };
}

/** Преобразува `ParsedSchedule` (от `.mpp` или MS Project `.xml`) в редове за импорт в ERP графика */
export function convertParsedMppToScheduleInputs(
  parsed: ParsedSchedule,
  siteLevels: ErpSiteLevel[] = []
): ScheduleImportRowInput[] {
  const hasNestedChildren = parsed.tasks.some((x) => x.outlineLevel > 0);
  const out: ScheduleImportRowInput[] = [];
  for (const t of parsed.tasks) {
    // Пропускаме само коренния summary wrapper (outlineLevel 0 + isSummary), когато има вложени подзадачи
    if (t.outlineLevel === 0 && t.isSummary && hasNestedChildren) continue;
    const start = (t.start || parsed.startDate || new Date().toISOString()).slice(0, 10);
    const end = (t.finish || t.start || parsed.finishDate || start).slice(0, 10);
    const normName = normalizeScheduleTaskName(t.name);
    const lvl = matchSiteLevelFromText(normName, siteLevels);
    out.push({
      wbsCode: t.wbs,
      code: `WBS-${t.wbs}`,
      name: normName,
      plannedStart: start,
      plannedEnd: end,
      forecastEnd: end,
      durationDays: t.durationDays,
      isSummary: t.isSummary,
      outlineLevel: t.outlineLevel,
      levelCode: lvl?.code,
    });
  }
  return out;
}

/** Интелигентен парсер за Excel/CSV таблица с Линеен график (Шаблон 5) */
export function parseSmartScheduleSheet(
  aoa: unknown[][],
  siteLevels: ErpSiteLevel[] = []
): ScheduleImportRowInput[] {
  if (!aoa.length) return [];

  let headerIdx = 0;
  let bestScore = -1;
  const schedTokens = ['wbs', 'код', 'етап', 'задача', 'име', 'name', 'начало', 'край', 'plannedstart', 'plannedend', 'start', 'finish', 'прогноза', 'ниво'];
  for (let i = 0; i < Math.min(aoa.length, 20); i++) {
    const row = aoa[i];
    if (!Array.isArray(row)) continue;
    const cells = row.map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean);
    let score = 0;
    for (const c of cells) {
      if (schedTokens.some((t) => c === t || c.includes(t))) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      headerIdx = i;
    }
  }

  const headers = (aoa[headerIdx] || []).map((c) => String(c ?? '').trim().toLowerCase());
  const findCol = (preds: Array<(h: string) => boolean>) => {
    for (const p of preds) {
      const idx = headers.findIndex(p);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const colWbs = findCol([(h) => h.includes('wbs') || h === 'код' || h === 'code' || h === 'stagecode']);
  const colName = findCol([(h) => h.includes('етап') || h.includes('задача') || h.includes('име') || h === 'name' || h === 'stagename']);
  const colStart = findCol([(h) => h.includes('начало') || h === 'plannedstart' || h === 'start']);
  const colEnd = findCol([(h) => h.includes('край') || h === 'plannedend' || h === 'finish' || h === 'end']);
  const colForecast = findCol([(h) => h.includes('прогноза') || h === 'forecastend']);
  const colLevel = findCol([(h) => h.includes('ниво') || h.includes('кота') || h === 'levelcode']);
  const colCompleted = findCol([(h) => h.includes('приключен') || h === 'status' || h === 'статус']);

  const normalizeDateCell = (val: unknown): string => {
    if (typeof val === 'number' && val > 25569) {
      // Excel serial date
      const ms = Math.round((val - 25569) * 86400000);
      return new Date(ms).toISOString().slice(0, 10);
    }
    const s = String(val ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const bgMatch = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (bgMatch) {
      return `${bgMatch[3]}-${bgMatch[2].padStart(2, '0')}-${bgMatch[1].padStart(2, '0')}`;
    }
    return '';
  };

  const rows: ScheduleImportRowInput[] = [];
  for (let r = headerIdx + 1; r < aoa.length; r++) {
    const row = aoa[r];
    if (!Array.isArray(row)) continue;
    const rawName = colName >= 0 ? String(row[colName] ?? '').trim() : '';
    const wbs = colWbs >= 0 ? String(row[colWbs] ?? '').trim() : '';
    const start = colStart >= 0 ? normalizeDateCell(row[colStart]) : '';
    const end = colEnd >= 0 ? normalizeDateCell(row[colEnd]) : start;
    if (!rawName || !start) continue;

    const forecast = (colForecast >= 0 ? normalizeDateCell(row[colForecast]) : '') || end || start;
    const levelCell = colLevel >= 0 ? String(row[colLevel] ?? '').trim() : '';
    const statusCell = colCompleted >= 0 ? String(row[colCompleted] ?? '').trim().toLowerCase() : '';
    const normName = normalizeScheduleTaskName(rawName);
    const matchedLvl = matchSiteLevelFromText(`${levelCell} ${wbs} ${normName}`, siteLevels);

    rows.push({
      wbsCode: wbs || undefined,
      code: wbs || `ET-${r}`,
      name: normName,
      plannedStart: start,
      plannedEnd: end || start,
      forecastEnd: forecast,
      levelCode: matchedLvl?.code || levelCell || undefined,
      isCompleted: statusCell === 'completed' || statusCell.includes('приключ'),
    });
  }
  return rows;
}

export interface RadarPtoAlertItem {
  stageId: string;
  stageCode: string;
  wbsCode?: string;
  stageName: string;
  plannedStart: string;
  daysUntilStart: number;
  unlockPhase: ScheduleUnlockPhase;
  materials: Array<{
    kssId: string;
    kssCode: string;
    materialId: string;
    materialName: string;
    unit: string;
    requiredQty: number;
    freeBufferAvailableQty: number;
    centralStockQty: number;
    netPurchaseNeededQty: number;
    useFreeBufferFirst: boolean;
  }>;
}

/**
 * 14-дневен прогнозен радар към ПТО по контролна дата (ТЗ v7.2 т. 12.3):
 * Връща всички предстоящи до `horizonDays` етапи, свързаните с тях КСС материали
 * и автоматична проверка за наличност в „Свободен буфер“ (`WH-BUF`) и ЦС (`WH-CS`).
 */
export function compute14DayScheduleRadar(
  state: Pick<ErpStateSnapshot, 'scheduleStages' | 'kssLimits' | 'materials' | 'inventory'>,
  siteId: string,
  controlDateIso: string,
  horizonDays = 14
): RadarPtoAlertItem[] {
  const siteStages = state.scheduleStages.filter((s) => s.siteId === siteId);
  const siteKss = state.kssLimits.filter(
    (k) => k.siteId === siteId && !k.archived && k.mappingStatus !== 'service_smr' && k.materialId
  );
  const matById = new Map<string, ErpMaterial>();
  state.materials.forEach((m) => matById.set(m.id, m));

  const bufInvByMat = new Map<string, number>();
  const csInvByMat = new Map<string, number>();
  state.inventory.forEach((inv: ErpInventoryBalance) => {
    const avail = Math.max(0, inv.qty - (inv.reservedQty || 0));
    if (inv.warehouseId === 'WH-BUF') {
      bufInvByMat.set(inv.materialId, round3((bufInvByMat.get(inv.materialId) || 0) + avail));
    } else if (inv.warehouseId === 'WH-CS') {
      csInvByMat.set(inv.materialId, round3((csInvByMat.get(inv.materialId) || 0) + avail));
    }
  });

  const alerts: RadarPtoAlertItem[] = [];
  for (const st of siteStages) {
    const evalPhase = evaluateScheduleUnlockPhase(
      st.plannedStart,
      st.plannedEnd,
      controlDateIso,
      st.status === 'completed',
      horizonDays
    );
    if (!evalPhase.triggerRadar) continue;

    const linkedKss = siteKss.filter(
      (k) =>
        k.stageId === st.id ||
        (st.wbsCode && k.wbsCode && k.wbsCode.toUpperCase() === st.wbsCode.toUpperCase()) ||
        (st.code && k.wbsCode && k.wbsCode.toUpperCase() === st.code.toUpperCase())
    );

    const materialsList = linkedKss.map((k: ErpKssLimit) => {
      const mat = matById.get(k.materialId);
      const requiredQty = round3(Math.max(0, (k.limitQtyWithWaste ?? k.limitQty) - k.consumedQty - k.committedQty));
      const freeBufferAvailableQty = bufInvByMat.get(k.materialId) || 0;
      const centralStockQty = csInvByMat.get(k.materialId) || 0;
      const netPurchaseNeededQty = round3(Math.max(0, requiredQty - freeBufferAvailableQty));
      return {
        kssId: k.id,
        kssCode: k.kssCode,
        materialId: k.materialId,
        materialName: mat?.name || k.categoryName,
        unit: k.unit,
        requiredQty,
        freeBufferAvailableQty,
        centralStockQty,
        netPurchaseNeededQty,
        useFreeBufferFirst: freeBufferAvailableQty > 0,
      };
    });

    alerts.push({
      stageId: st.id,
      stageCode: st.code,
      wbsCode: st.wbsCode,
      stageName: st.name,
      plannedStart: st.plannedStart,
      daysUntilStart: evalPhase.daysUntilStart,
      unlockPhase: evalPhase.unlockPhase,
      materials: materialsList,
    });
  }

  return alerts.sort((a, b) => a.daysUntilStart - b.daysUntilStart);
}

// ============================================================================
// 7. ДЕМО НАБОРИ ЗА БЪРЗО ДЕМО НА ЖИВО И АВТОМАТИЧНИ ТЕСТОВЕ (АВИГЕЯ)
// ============================================================================

/** Точните 31 сурови реда от Avigea_Surowo_KSS_Bez_Ceni_i_SKU.xlsx (БЕЗ SKU и БЕЗ цени!) */
export const AVIGEA_RAW_KSS_31_ROWS: RawKssInputRow[] = [
  { rowNo: 1, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част К (Конструкции)', rawDescription: 'Пдложен бетон C12/15 под фундаментна плоча', rawUnit: 'м³', rawQty: 320 },
  { rowNo: 2, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон водоплътен C30/37 В8 сутерен и подземна улица', rawUnit: 'м³', rawQty: 1664 },
  { rowNo: 3, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част К (Конструкции)', rawDescription: 'Арматурна стомана B500C Ф20 (по спецификация)', rawUnit: 'кг', rawQty: 48000 },
  { rowNo: 4, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част К (Конструкции)', rawDescription: 'Арм. стомана В500С Ф16 - колони и греди', rawUnit: 'кг', rawQty: 64000 },
  { rowNo: 5, wbsCode: 'AVG-S01-HID', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част А (Архитектура)', rawDescription: 'Битумна хидроизолация 2 пласта SBS сутерен', rawUnit: 'м²', rawQty: 3200 },
  { rowNo: 6, wbsCode: 'AVG-S01-HID', levelLabel: 'к. -3.60 (Сутерен и Подземна улица)', discipline: 'Част А (Архитектура)', rawDescription: 'Топлоизолация цокъл и сутерен XPS 100 мм', rawUnit: 'м²', rawQty: 1450 },
  { rowNo: 7, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер - Търговски)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон C25/30 S4 помпа (плочи, колони, асасньорна шахта)', rawUnit: 'м³', rawQty: 703 },
  { rowNo: 8, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер - Търговски)', discipline: 'Част К (Конструкции)', rawDescription: 'Желязо армировъчно В500С d12 (плочи и шайби)', rawUnit: 'кг', rawQty: 44400 },
  { rowNo: 9, wbsCode: 'AVG-P01-DOV', levelLabel: 'кота ±0.00 (Партер - Търговски)', discipline: 'Част А (Архитектура)', rawDescription: 'Подова настилка гранитогрес 60х60 общи части/фоайе', rawUnit: 'м²', rawQty: 1250 },
  { rowNo: 10, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 до к. +46.20 (Ет. 2–16)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон C25/30 S4 помпа (плочи, колони, асасньорна шахта)', rawUnit: 'м³', rawQty: 7860 },
  { rowNo: 11, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 до к. +46.20 (Ет. 2–16)', discipline: 'Част К (Конструкции)', rawDescription: 'Желязо армировъчно В500С d12 (плочи и шайби)', rawUnit: 'кг', rawQty: 496800 },
  { rowNo: 12, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 до к. +46.20 (Ет. 2–16)', discipline: 'Част К (Конструкции)', rawDescription: 'Арм. стомана В500С Ф16 - колони и греди', rawUnit: 'кг', rawQty: 372600 },
  { rowNo: 13, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 до к. +46.20 (Ет. 2–16)', discipline: 'Част К (Конструкции)', rawDescription: 'Армировка Ф8 стремена B500C', rawUnit: 'кг', rawQty: 248400 },
  { rowNo: 14, wbsCode: 'AVG-E02-ZID', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Тухлена зидария външни стени 25 см (Поротерм 25)', rawUnit: 'м²', rawQty: 953 },
  { rowNo: 15, wbsCode: 'AVG-E02-ZID', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Преградни тухлени стени 12 см (Поротерм 12)', rawUnit: 'м²', rawQty: 975 },
  { rowNo: 16, wbsCode: 'AVG-E02-ZID', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Зидарски разтвор за тухлена зидария (25 и 12 см)', rawUnit: 'м²', rawQty: 1928 },
  { rowNo: 17, wbsCode: 'AVG-E02-ELV', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част ЕЛ', rawDescription: 'Силов кабел СВТ-с 3х2.5 контакти (по Ел. проект)', rawUnit: 'м', rawQty: 4690 },
  { rowNo: 18, wbsCode: 'AVG-E02-ELV', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част ЕЛ', rawDescription: 'Силов кабел СВТ-с 3х1.5 осветление', rawUnit: 'м', rawQty: 3035 },
  { rowNo: 19, wbsCode: 'AVG-E02-ELV', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част ЕЛ', rawDescription: 'Гофрирана тръба Ф20 труднозапалима', rawUnit: 'м', rawQty: 6210 },
  { rowNo: 20, wbsCode: 'AVG-E02-ELV', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част ВиК / ОВК', rawDescription: 'Водопроводни тръби PPR Ф25 с фибровлакно', rawUnit: 'м', rawQty: 828 },
  { rowNo: 21, wbsCode: 'AVG-E02-ELV', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част ВиК / ОВК', rawDescription: 'Медна изолирана тръба Ф12 за климатизация', rawUnit: 'м', rawQty: 966 },
  { rowNo: 22, wbsCode: 'AVG-E02-MAZ', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Машинна гипсова мазилка стени и тавани 15 мм', rawUnit: 'м²', rawQty: 3450 },
  { rowNo: 23, wbsCode: 'AVG-E02-MAZ', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Грундиране на бетонни повърхности преди мазилка', rawUnit: 'м²', rawQty: 3450 },
  { rowNo: 24, wbsCode: 'AVG-E02-ZAM', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Циментова армирана замазка 4 см по подове', rawUnit: 'м²', rawQty: 1180 },
  { rowNo: 25, wbsCode: 'AVG-E02-ZAM', levelLabel: 'к. +4.20 (Етаж 2 - Типов)', discipline: 'Част А (Архитектура)', rawDescription: 'Шумоизолационна подложка EPS-T 30 мм под замазка', rawUnit: 'м²', rawQty: 1180 },
  { rowNo: 26, wbsCode: 'AVG-E02-HID', levelLabel: 'к. +4.20 (Етаж 2 - Бани/Тераси)', discipline: 'Част А (Архитектура)', rawDescription: 'Мазана хидроизолация бани и тераси 2К', rawUnit: 'м²', rawQty: 420 },
  { rowNo: 27, wbsCode: 'AVG-FAS-01', levelLabel: 'Фасада (Етажи 1–6)', discipline: 'Част А (Фасада)', rawDescription: 'Фасадна топлоизолация каменна вата 12 см', rawUnit: 'м²', rawQty: 3320 },
  { rowNo: 28, wbsCode: 'AVG-FAS-01', levelLabel: 'Фасада (Етажи 1–6)', discipline: 'Част А (Фасада)', rawDescription: 'Лепило и шпакловка за фасадна вата (10 кг/м²)', rawUnit: 'м²', rawQty: 3320 },
  { rowNo: 29, wbsCode: 'AVG-DOV-02', levelLabel: 'к. +4.20 до к. +10.20 (Ет. 2–4)', discipline: 'Част А (Врати)', rawDescription: 'Доставка и монтаж входни блиндирани врати апартаменти', rawUnit: 'бр.', rawQty: 36 },
  { rowNo: 30, wbsCode: 'AVG-E17-VIP', levelLabel: 'к. +49.20 (Етаж 17 - Панорамен VIP)', discipline: 'Част А (VIP)', rawDescription: 'Алуминиев парапет триплекс 10.10.2 (НОВ АРТИКУЛ)', rawUnit: 'м.л.', rawQty: 145 },
  { rowNo: 31, wbsCode: 'AVG-E18-VIP', levelLabel: 'к. +52.20 (Етаж 18 - Пентхаус VIP)', discipline: 'Част ОВК (VIP)', rawDescription: 'Термопомпа въздух-вода 16 kW Daikin Altherma (НОВ)', rawUnit: 'бр.', rawQty: 4 },
];

/** Точните 18 реда от КСС_Авигея_оригинал_demo.xlsx (вкл. Изкоп, Кофражи, Бетон C16/20, C30/37 и 421 467 кг Армировка B500) */
export const AVIGEA_ORIGINAL_KSS_18_ROWS: RawKssInputRow[] = [
  { rowNo: 1, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Изкоп машинен за фундаменти/без разбухване/', rawUnit: 'м3', rawQty: 7200 },
  { rowNo: 2, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на подложен бетон', rawUnit: 'м2', rawQty: 36.97 },
  { rowNo: 3, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С16/20 за подложен бетон/2*5cm/', rawUnit: 'м3', rawQty: 108.94 },
  { rowNo: 4, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на фундаменти', rawUnit: 'м2', rawQty: 403.94 },
  { rowNo: 5, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за фундаменти', rawUnit: 'м3', rawQty: 1236.84 },
  { rowNo: 6, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на сутеренни стени', rawUnit: 'м2', rawQty: 2142.48 },
  { rowNo: 7, wbsCode: 'AVG-S01-GRB', levelLabel: 'к. -3.60 (Сутерен)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за сутеренни стени', rawUnit: 'м3', rawQty: 314.37 },
  { rowNo: 8, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на шайби', rawUnit: 'м2', rawQty: 1827.95 },
  { rowNo: 9, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за шайби', rawUnit: 'м3', rawQty: 235.78 },
  { rowNo: 10, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на колони', rawUnit: 'м2', rawQty: 2364.06 },
  { rowNo: 11, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за колони', rawUnit: 'м3', rawQty: 233.38 },
  { rowNo: 12, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на греди', rawUnit: 'м2', rawQty: 1491.75 },
  { rowNo: 13, wbsCode: 'AVG-P01-GRB', levelLabel: 'кота ±0.00 (Партер)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за греди', rawUnit: 'м3', rawQty: 158.08 },
  { rowNo: 14, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 (Етаж 2)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на плочи', rawUnit: 'м2', rawQty: 19037.66 },
  { rowNo: 15, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 (Етаж 2)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за плочи', rawUnit: 'м3', rawQty: 1661.59 },
  { rowNo: 16, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 (Етаж 2)', discipline: 'Част К (Конструкции)', rawDescription: 'Кофраж на стълби', rawUnit: 'м2', rawQty: 233.7 },
  { rowNo: 17, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 (Етаж 2)', discipline: 'Част К (Конструкции)', rawDescription: 'Бетон С30/37 за стълби', rawUnit: 'м3', rawQty: 46.1 },
  { rowNo: 18, wbsCode: 'AVG-E02-GRB', levelLabel: 'к. +4.20 (Етаж 2)', discipline: 'Част К (Конструкции)', rawDescription: 'Армировка B500 ', rawUnit: 'kg', rawQty: 421467 },
];

/** 4-те контролни реда от Таб Nivo_Razbivka_Kontrol на Avigea_Surowo_KSS_Bez_Ceni_i_SKU.xlsx */
export const AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS: LevelBreakdownRowInput[] = [
  {
    id: 'NR-1',
    description: 'Бетон C25/30 S4 помпа (Ет. 1–4 извадка)',
    unit: 'м³',
    totalQty: 2275,
    levelValues: { 'AVG-S01': 0, 'AVG-P01': 703, 'AVG-E02': 524, 'AVG-E03': 524, 'AVG-E04': 524 },
  },
  {
    id: 'NR-2',
    description: 'Машинна гипсова мазилка стени и тавани 15 мм',
    unit: 'м²',
    totalQty: 10350,
    levelValues: {}, // Празно разпределение -> готово за Авто-разпределение по РЗП
  },
  {
    id: 'NR-3',
    description: 'Тухлена зидария външни стени 25 см (Поротерм 25)',
    unit: 'м²',
    totalQty: 2859,
    levelValues: { 'AVG-S01': 0, 'AVG-P01': 0, 'AVG-E02': 953, 'AVG-E03': 953 }, // Частично: 1906 != 2859 (-953)
  },
  {
    id: 'NR-4',
    description: 'Желязо армировъчно В500С d12 (Ет. 1–4 извадка)',
    unit: 'кг',
    totalQty: 143760,
    levelValues: { 'AVG-S01': 0, 'AVG-P01': 44400, 'AVG-E02': 33120, 'AVG-E03': 33120, 'AVG-E04': 33120 },
  },
];
