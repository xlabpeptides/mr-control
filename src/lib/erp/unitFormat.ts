/**
 * Pure non-JSX unit & currency formatting helpers shared between ERP UI and Node unit tests.
 */

export function fmtEur(val: number): string {
  return `€${Number(val || 0).toLocaleString('bg-BG', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtScopedEur(val: number, canSeePrices: boolean): string {
  return canSeePrices ? fmtEur(val) : '•••• €';
}

/**
 * Изписва единичната цена ВИНАГИ заедно с мерната единица:
 * напр. `€890 / т`, `€1,85 / л.м.`, `€112 / м³`, `€8,8 / лист`.
 */
export function fmtUnitPricePerUom(
  priceEur: number,
  unit?: string,
  canSeePrices = true
): string {
  const u = fmtUnitBg(unit) || 'бр.';
  if (!canSeePrices) return `•••• € / ${u}`;
  return `${fmtEur(priceEur)} / ${u}`;
}

/**
 * Връща ясен етикет за разфасовка/опаковка от модела на номенклатурата
 * (напр. `Ролка (50 м)`, `Макара 500 л.м.`, `1 т = 112 пръти`).
 */
export function fmtMaterialPackagingBadge(mat?: {
  unit: string;
  secondaryUnit?: string;
  conversionFactor?: number;
  packagingLabel?: string;
} | null): string {
  if (!mat) return '';
  if (mat.packagingLabel && mat.packagingLabel.trim()) {
    return mat.packagingLabel.trim();
  }
  return fmtUnitConversionLabel(mat);
}

export function fmtUnitBg(unit?: string, verbose = false): string {
  if (!unit) return '';
  const raw = unit.trim();
  const lower = raw.toLowerCase();
  if (lower === 't' || lower === 'т') return verbose ? 'т (тона)' : 'т';
  if (lower === 'm' || lower === 'м' || lower === 'л.м.' || lower === 'л.м') return 'л.м.';
  if (lower === 'm3' || lower === 'м3' || lower === 'м³') return 'м³';
  if (lower === 'm2' || lower === 'м2' || lower === 'м²') return 'м²';
  if (lower === 'l' || lower === 'л') return 'л';
  if (lower === 'kg' || lower === 'кг') return 'кг';
  if (lower === 'mm' || lower === 'мм') return 'мм';
  if (lower === 'бр' || lower === 'бр.') return 'бр.';
  return raw;
}

/**
 * Определя дали secondaryUnit е ПОДЕДИНИЦА на основната мерна единица
 * (напр. 1 т = 112 пръти, 1 м² = 40 тухли) или транспортна ОПАКОВКА
 * (напр. 1 палет = 48 торби, 1 макара = 500 м).
 */
export function isSubdivisionSecondaryUnit(unit?: string, secondaryUnit?: string): boolean {
  if (!unit || !secondaryUnit) return false;
  const u = fmtUnitBg(unit).toLowerCase();
  const s = secondaryUnit.trim().toLowerCase();
  if (
    /палет|макара|ролка|миксер|кутия|кашон|кофа|торба|пакет|връзка|кангал|туба|бака|биг/.test(
      s
    )
  ) {
    return false;
  }
  if (u === 'т' || u === 't') {
    return /пръти|прът|бр\.?|кг|листа|парчета|елемент|м/.test(s);
  }
  return /пръти|прът|кг|листа|парчета/.test(s);
}

/**
 * Коректен етикет за конверсия:
 * - За подединици (арматура в т / пръти): `1 т = 112 пръти`
 * - За опаковки (палет / макара / ролка): `1 макара = 500 м`
 */
export function fmtUnitConversionLabel(mat?: {
  unit: string;
  secondaryUnit?: string;
  conversionFactor?: number;
} | null): string {
  if (!mat || !mat.secondaryUnit || !mat.conversionFactor || mat.conversionFactor <= 0) {
    return '';
  }
  const u = fmtUnitBg(mat.unit);
  if (isSubdivisionSecondaryUnit(mat.unit, mat.secondaryUnit)) {
    return `1 ${u} = ${mat.conversionFactor} ${mat.secondaryUnit}`;
  }
  return `1 ${mat.secondaryUnit} = ${mat.conversionFactor} ${u}`;
}

/**
 * За арматура / тонаж показва тонове + килограми в скоби (напр. `1.200 т (1 200 кг)`).
 */
export function fmtDualQtyWithKg(qty: number, unit: string): string {
  const u = fmtUnitBg(unit);
  const n = Number(qty || 0);
  if (u === 'т') {
    const kg = Math.round(n * 1000);
    return `${n.toFixed(3)} т (${kg.toLocaleString('bg-BG')} кг)`;
  }
  return `${n.toLocaleString('bg-BG', { maximumFractionDigits: 3 })} ${u}`;
}

export function fmtPackBreakdown(
  qty: number,
  mat?: { unit: string; secondaryUnit?: string; conversionFactor?: number } | null
): string {
  if (!mat || !mat.secondaryUnit || !mat.conversionFactor || mat.conversionFactor <= 0) {
    return '';
  }
  const factor = mat.conversionFactor;
  const u = fmtUnitBg(mat.unit);
  const pack = mat.secondaryUnit;
  const safeQty = Math.max(0, Number(qty) || 0);
  if (isSubdivisionSecondaryUnit(mat.unit, pack)) {
    const subCount = Math.round(safeQty * factor);
    return `≈ ${subCount.toLocaleString('bg-BG')} ${pack} (1 ${u} = ${factor} ${pack})`;
  }
  const wholePacks = Math.floor((safeQty + 1e-9) / factor);
  const openRemainder = Number(Math.max(0, safeQty - wholePacks * factor).toFixed(2));
  const totalPacks = (safeQty / factor).toFixed(2);
  if (openRemainder > 0) {
    return `${wholePacks} ${pack} + ${openRemainder} ${u} отворена (общо ${totalPacks} ${pack})`;
  }
  return `${wholePacks} цели ${pack} (общо ${totalPacks} ${pack} × ${factor} ${u})`;
}

export function fmtMatOption(m: {
  name: string;
  code: string;
  unit: string;
  secondaryUnit?: string;
  conversionFactor?: number;
}): string {
  const u = fmtUnitBg(m.unit);
  const convLabel = fmtUnitConversionLabel(m);
  const packHint = convLabel ? ` [${convLabel}]` : '';
  return `${m.name} (${m.code}) - ${u}${packHint}`;
}

export function fmtMappingKindBg(kind?: string): string {
  switch (kind) {
    case 'direct_sku':
      return 'Директен артикул';
    case 'unit_conversion':
      return 'Преобразуване на мярка';
    case 'bom_recipe':
      return 'Разходна рецепта';
    case 'service_smr':
      return 'СМР услуга (без склад)';
    default:
      return kind || '-';
  }
}

export function fmtRevisionLabelBg(label?: string, version?: number): string {
  if (version === 1 || label === 'Baseline v1') return 'Базова версия 1';
  if (label && /^Rev v(\d+)$/i.test(label)) {
    return `Ревизия ${label.replace(/^Rev v/i, '')}`;
  }
  if (version && version > 1) return `Ревизия ${version}`;
  return label || 'Базова версия 1';
}

export function fmtCountBg(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}
