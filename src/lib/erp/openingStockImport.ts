/**
 * Начална наличност от външна складова програма (справка „Наличност в текущия обект“).
 *
 * Чист парсер без достъп до базата: разчита редовете на Excel справката,
 * нормализира мерните единици и отделя инвентарния номер на машините и
 * радиаторите („1320, ПОМПА…“, „№ 23 JAGA…“), който се записва след името
 * на артикула и се задава като негов баркод.
 */

export type OpeningStockItemKind = 'material' | 'dma';

export interface OpeningStockItem {
  /** Номер на реда в справката (1 = първи артикул) */
  rowNo: number;
  /** Оригиналното наименование от файла */
  sourceName: string;
  /** Наименование за номенклатурата (с номера след името, ако има такъв) */
  name: string;
  /** Баркод (инвентарен номер), ако артикулът има номер отпред */
  barcode?: string;
  unit: string;
  qty: number;
  itemKind: OpeningStockItemKind;
}

export interface OpeningStockParseResult {
  sourceWarehouseLabel?: string;
  companyLabel?: string;
  items: OpeningStockItem[];
  skipped: Array<{ rowNo: number; reason: string; raw: string }>;
  totalQty: number;
  numberedCount: number;
  dmaCount: number;
  /** Баркодове, които се повтарят между различни артикули */
  duplicateBarcodes: string[];
}

const HEADER_NAME_RX = /^(?:име|наименование|артикул|стока)$/i;
const HEADER_UNIT_RX = /^(?:мярка|м\.?\s*ед\.?|мерна\s+единица)$/i;
const HEADER_QTY_RX = /^(?:количество|к-во|наличност)$/i;
const TOTAL_ROW_RX = /^(?:всичко|общо|total)(?=$|[\s:.,;/-])/i;

/** „1320, ПОМПА…“, „2303 ВИБРАТОР…“, „№ 23 JAGA…“, „№13 JAGA…“ */
const NUMBER_PREFIX_RX = /^\s*(№\s*)?(\d{1,7})\s*(?:[,;.]\s*|\s+)(\S.*)$/;

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

function toNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = cellText(v).replace(/\s/g, '').replace(',', '.');
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

/** Уеднаквява мерните единици от справката (бр / БР / бр. / бр, → бр; m → м) */
export function normalizeOpeningStockUnit(raw: unknown): string {
  const s = cellText(raw).toLowerCase().replace(/[.,;]+$/, '');
  if (!s) return 'бр';
  if (s === 'бр' || s === 'брой' || s === 'броя' || s === 'pcs') return 'бр';
  if (s === 'm' || s === 'м' || s === 'мл' || s === 'л.м' || s === 'лм') return 'м';
  if (s === 'm2' || s === 'м2' || s === 'кв.м') return 'м²';
  if (s === 'kg' || s === 'кг') return 'кг';
  return s;
}

/**
 * Отделя инвентарния номер в началото на наименованието.
 * „1320, ПОМПА ПОТОПЯЕМА“ → { baseName: „ПОМПА ПОТОПЯЕМА“, number: „1320“, isNumberSign: false }
 * „№ 23 JAGA MINI“ → { baseName: „JAGA MINI“, number: „23“, isNumberSign: true }
 */
export function splitLeadingInventoryNumber(
  sourceName: string
): { baseName: string; number: string; isNumberSign: boolean } | null {
  const m = NUMBER_PREFIX_RX.exec(sourceName);
  if (!m) return null;
  const baseName = m[3].replace(/\s+/g, ' ').trim();
  // Пазим се от наименования, които започват с размер или количество (напр. „100 мм тръба“)
  if (!m[1] && /^(?:мм|см|м|бр|кг|л|mm|cm|kg|x|х)(?:$|[\s.,])/i.test(baseName)) return null;
  if (baseName.length < 2) return null;
  return { baseName, number: m[2], isNumberSign: Boolean(m[1]) };
}

/** Строи финалното наименование и баркод за артикул с номер отпред */
export function buildNumberedArticle(
  sourceName: string
): { name: string; barcode?: string; itemKind: OpeningStockItemKind } {
  const split = splitLeadingInventoryNumber(sourceName);
  if (!split) {
    return { name: sourceName.replace(/\s+/g, ' ').trim(), itemKind: 'material' };
  }
  if (split.isNumberSign) {
    // Радиатори JAGA и др. с „№“: стока, баркод „№38“
    const barcode = `№${split.number}`;
    return { name: `${split.baseName} - ${barcode}`, barcode, itemKind: 'material' };
  }
  // Машини и инструменти с инвентарен номер: ДМА / Инвентар, баркод = номера
  return { name: `${split.baseName} - ${split.number}`, barcode: split.number, itemKind: 'dma' };
}

/**
 * Разчита суровите редове (масив от масиви) на справката за наличност.
 * Търси заглавния ред „Име / Мярка / Количество“ и спира на реда „Всичко“.
 */
export function parseOpeningStockRows(rows: unknown[][]): OpeningStockParseResult {
  const result: OpeningStockParseResult = {
    items: [],
    skipped: [],
    totalQty: 0,
    numberedCount: 0,
    dmaCount: 0,
    duplicateBarcodes: [],
  };

  let headerIdx = -1;
  let nameCol = 0;
  let unitCol = 1;
  let qtyCol = 2;

  for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
    const r = (rows[i] || []).map(cellText);
    const first = r[0] || '';
    if (/^склад\s*:/i.test(first)) {
      result.sourceWarehouseLabel = first.replace(/^склад\s*:\s*/i, '').trim();
    }
    if (/^фирма\s*:/i.test(first)) {
      result.companyLabel = first.replace(/^фирма\s*:\s*/i, '').trim();
    }
    const n = r.findIndex((c) => HEADER_NAME_RX.test(c));
    const q = r.findIndex((c) => HEADER_QTY_RX.test(c));
    if (n >= 0 && q >= 0) {
      headerIdx = i;
      nameCol = n;
      qtyCol = q;
      const u = r.findIndex((c) => HEADER_UNIT_RX.test(c));
      unitCol = u >= 0 ? u : n + 1;
      break;
    }
  }

  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0;
  const barcodeOwners = new Map<string, number>();
  const seenNames = new Map<string, OpeningStockItem>();

  for (let i = startIdx; i < rows.length; i += 1) {
    const r = rows[i] || [];
    const sourceName = cellText(r[nameCol]);
    const rowNo = i - startIdx + 1;
    if (!sourceName) continue;
    if (TOTAL_ROW_RX.test(sourceName)) break;

    const qty = toNumber(r[qtyCol]);
    if (!Number.isFinite(qty)) {
      result.skipped.push({ rowNo, reason: 'Липсва количество', raw: sourceName });
      continue;
    }
    if (qty <= 0) {
      result.skipped.push({ rowNo, reason: 'Нулево или отрицателно количество', raw: sourceName });
      continue;
    }

    const built = buildNumberedArticle(sourceName);
    const unit = normalizeOpeningStockUnit(r[unitCol]);
    const key = built.name.toLowerCase();
    const existing = seenNames.get(key);
    if (existing) {
      // Еднакъв артикул на два реда: сумираме количеството
      existing.qty = Math.round((existing.qty + qty) * 1000) / 1000;
      result.totalQty += qty;
      continue;
    }

    const item: OpeningStockItem = {
      rowNo,
      sourceName,
      name: built.name,
      barcode: built.barcode,
      unit,
      qty: Math.round(qty * 1000) / 1000,
      itemKind: built.itemKind,
    };
    seenNames.set(key, item);
    result.items.push(item);
    result.totalQty += qty;
    if (item.barcode) {
      result.numberedCount += 1;
      barcodeOwners.set(item.barcode, (barcodeOwners.get(item.barcode) || 0) + 1);
    }
    if (item.itemKind === 'dma') result.dmaCount += 1;
  }

  result.totalQty = Math.round(result.totalQty * 1000) / 1000;
  result.duplicateBarcodes = Array.from(barcodeOwners.entries())
    .filter(([, c]) => c > 1)
    .map(([b]) => b);
  return result;
}

/** Груба категоризация за номенклатурата според наименованието */
export function guessOpeningStockCategory(
  item: Pick<OpeningStockItem, 'name' | 'itemKind'>
): 'materials' | 'fasteners' | 'cables' | 'dma_item' {
  if (item.itemKind === 'dma') return 'dma_item';
  const n = item.name.toLowerCase();
  if (/^(?:кабел|проводник|гофре)/.test(n)) return 'cables';
  if (/^(?:щифт|винт|дюбел|болт|гайка|шайба|анкер|нит|скоба|щипка|пирон)/.test(n)) return 'fasteners';
  return 'materials';
}
