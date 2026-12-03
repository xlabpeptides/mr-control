import type { ErpDmaAsset } from './types';

export interface VitaniaMachineRow {
  code: string;
  name: string;
  category: string;
  unit: string;
  expectedQty: number;
}

export interface VitaniaMachineParseResult {
  items: VitaniaMachineRow[];
  excluded: Array<{ name: string; reason: string }>;
  totalQty: number;
}

const EXCLUDED_NAME_RX = /(?:машина\s+за\s+чембероване|стойка\s+за\s+чемберлента)/i;
const NO_CODE_RX = /^(?:без\s*код|-|—|n\/a|няма)$/i;

function cleanCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

/** Разчита лист „Машини - Ревизия“ и изключва позициите без инвентарен код */
export function parseVitaniaMachinesRows(rows: unknown[][]): VitaniaMachineParseResult {
  const items: VitaniaMachineRow[] = [];
  const excluded: Array<{ name: string; reason: string }> = [];

  let headerIdx = -1;
  let codeCol = 1;
  let catCol = 2;
  let nameCol = 3;
  let unitCol = 4;
  let qtyCol = 5;

  for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
    const r = (rows[i] || []).map(cleanCell);
    const cIdx = r.findIndex((c) => /^инв\.?\s*код$/i.test(c));
    const nIdx = r.findIndex((c) => /пълно\s+име/i.test(c));
    if (cIdx >= 0 && nIdx >= 0) {
      headerIdx = i;
      codeCol = cIdx;
      nameCol = nIdx;
      const kIdx = r.findIndex((c) => /^категория$/i.test(c));
      if (kIdx >= 0) catCol = kIdx;
      const uIdx = r.findIndex((c) => /^мярка$/i.test(c));
      if (uIdx >= 0) unitCol = uIdx;
      const qIdx = r.findIndex((c) => /налично\s+по\s+система/i.test(c));
      if (qIdx >= 0) qtyCol = qIdx;
      break;
    }
  }

  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0;
  for (let i = startIdx; i < rows.length; i += 1) {
    const r = rows[i] || [];
    const first = cleanCell(r[0]);
    if (/^(?:общо|обобщение)/i.test(first)) break;

    const code = cleanCell(r[codeCol]);
    const name = cleanCell(r[nameCol]);
    const category = cleanCell(r[catCol]) || 'Други машини';
    const unit = cleanCell(r[unitCol]) || 'бр.';
    const rawQty = Number(String(r[qtyCol] ?? '').replace(',', '.'));
    const expectedQty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;

    if (!name && !code) continue;
    if (!code || NO_CODE_RX.test(code)) {
      excluded.push({ name: name || first || `Ред ${i + 1}`, reason: 'Без инвентарен код' });
      continue;
    }
    if (EXCLUDED_NAME_RX.test(name)) {
      excluded.push({ name, reason: 'Изключена опаковъчна позиция' });
      continue;
    }

    items.push({
      code,
      name,
      category,
      unit: unit === 'бр' ? 'бр.' : unit,
      expectedQty,
    });
  }

  const totalQty = items.reduce((s, x) => s + x.expectedQty, 0);
  return { items, excluded, totalQty };
}

/** Определя вътрешната ДМА категория на база текстовата категория от справката */
export function mapVitaniaMachineDmaCategory(category: string): ErpDmaAsset['category'] {
  const low = category.toLowerCase();
  if (low.includes('електроинструмент') || low.includes('нивелир')) return 'tool';
  return 'machine';
}

const CYR_TO_LAT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sht',
  ъ: 'a',
  ь: 'y',
  ю: 'yu',
  я: 'ya',
};

/** Нормализира текст за търсене по код и име (малки букви + кирилица/латиница) */
export function normalizeMachineSearchText(text: string): string {
  const low = (text || '').toLowerCase().trim();
  const latinized = Array.from(low)
    .map((ch) => CYR_TO_LAT[ch] ?? ch)
    .join('');
  return `${low} ${latinized}`;
}

/** Точните 95 позиции от лист „Машини - Ревизия“ на Машини_Ревизия_95бр.xlsx */
export const VITANIA_MACHINES_95: VitaniaMachineRow[] = [
  { code: '147', category: 'Електроинструменти и акумулаторни', name: '147, РЕЗАЧКА MAKITA - 147', unit: 'бр.', expectedQty: 1 },
  { code: '290', category: 'Електроинструменти и акумулаторни', name: '290, ПЕРФОРАТОР HILTI TE-2', unit: 'бр.', expectedQty: 1 },
  { code: '1164', category: 'Електроинструменти и акумулаторни', name: '1164, КЪРТАЧ BOSCH-GSH 11 E ГОЛЯМ', unit: 'бр.', expectedQty: 1 },
  { code: '1167', category: 'Електроинструменти и акумулаторни', name: '1167, КЪРТАЧ BOSCH-GSH 11 E ГОЛЯМ', unit: 'бр.', expectedQty: 1 },
  { code: '1611', category: 'Електроинструменти и акумулаторни', name: '1611, БОРМАШИНА ГОЛЯМА SPARKY', unit: 'бр.', expectedQty: 1 },
  { code: '1635', category: 'Електроинструменти и акумулаторни', name: 'ВИНТОВЕРТ АКУМУЛАТОРEН Milwaukee M18 - 1635', unit: 'бр.', expectedQty: 1 },
  { code: '1635 А', category: 'Електроинструменти и акумулаторни', name: 'БАТЕРИЯ MILWAUKEE 5Ah, 1635 А', unit: 'бр.', expectedQty: 1 },
  { code: '1635 B', category: 'Електроинструменти и акумулаторни', name: 'БАТЕРИЯ MILWAUKEE 5Ah, 1635 B', unit: 'бр.', expectedQty: 1 },
  { code: '1635 C', category: 'Електроинструменти и акумулаторни', name: 'ЗАРЯДНО MILWAUKEE М12-18FC - 1635 C', unit: 'бр.', expectedQty: 1 },
  { code: '1645', category: 'Електроинструменти и акумулаторни', name: '1645, ЪГЛОШЛАЙФ BOSCH ГОЛЯМ GWS 22-230JH', unit: 'бр.', expectedQty: 1 },
  { code: '1679', category: 'Електроинструменти и акумулаторни', name: '1679, ВИНТОВЕРТ HITACHI- Hikoki DS18DD 18V акумулаторен', unit: 'бр.', expectedQty: 1 },
  { code: '1977', category: 'Електроинструменти и акумулаторни', name: 'ЪГЛОШЛАЙФ МАЛЪК DEWALT DWE 4257QS -1977', unit: 'бр.', expectedQty: 1 },
  { code: '2338', category: 'Електроинструменти и акумулаторни', name: '2338, ГАЙКОВЕРТ МАКИТА ЕЛЕКТРИЧЕСКИTW0200 ударен', unit: 'бр.', expectedQty: 1 },
  { code: '7999', category: 'Електроинструменти и акумулаторни', name: '7999 Пистолет за хим. дюбел Hilti HDM 500 голям', unit: 'бр.', expectedQty: 1 },
  { code: '8031', category: 'Електроинструменти и акумулаторни', name: '8031, МИКСЕР COLLOMIX C-mix M1400', unit: 'бр.', expectedQty: 1 },
  { code: '2258', category: 'Вибратори и вибраторни станции', name: '2258, ВИБРАТОРНА СТАНЦИЯ FAST VERDINI 380V/42V', unit: 'бр.', expectedQty: 1 },
  { code: '2258А', category: 'Вибратори и вибраторни станции', name: '2258А, ВИБРАТОР FAST VERDINI 42V тънко', unit: 'бр.', expectedQty: 1 },
  { code: '2263', category: 'Вибратори и вибраторни станции', name: '2263, ВИБРАТОРНА СТАНЦИЯ WACKER FUE 2/042/200w', unit: 'бр.', expectedQty: 1 },
  { code: '2276', category: 'Вибратори и вибраторни станции', name: '2276, ВИБРАТОР ИГЛЕН WACKER NEUSON IREN 45/42/5', unit: 'бр.', expectedQty: 1 },
  { code: '2277', category: 'Вибратори и вибраторни станции', name: '2277, ВИБРАТОР ИГЛЕН WACKER NEUSON IREN 58/42/5', unit: 'бр.', expectedQty: 1 },
  { code: '2278', category: 'Вибратори и вибраторни станции', name: '2278, ВИБРАТОР ИГЛЕН WACKER NEUSON IREN 58/42/5', unit: 'бр.', expectedQty: 1 },
  { code: '2279', category: 'Вибратори и вибраторни станции', name: '2279, ВИБРАТОР ИГЛЕН WACKER NEUSON IREN 65/42/5', unit: 'бр.', expectedQty: 1 },
  { code: '2288', category: 'Вибратори и вибраторни станции', name: '2288, ВИБРАТОР ИГЛЕН WACKER NEUSON IRFU 58 /230 / 5', unit: 'бр.', expectedQty: 1 },
  { code: '2304', category: 'Вибратори и вибраторни станции', name: '2304 ВИБРАТОР ИГЛЕН IRFU58/230/5', unit: 'бр.', expectedQty: 1 },
  { code: '2306', category: 'Вибратори и вибраторни станции', name: 'ВИБРАТОР ИГЛЕН HILTI NCV 4-22 , акум , 2306', unit: 'бр.', expectedQty: 1 },
  { code: '2307', category: 'Вибратори и вибраторни станции', name: 'ВИБРАТОР ИГЛЕН HILTI NCV 10-22 , акум , 2307', unit: 'бр.', expectedQty: 1 },
  { code: '2307 А', category: 'Вибратори и вибраторни станции', name: 'ВИБРАТОР ИГЛЕН HILTI NCV 58х5000-2.25х16 , 2307 А', unit: 'бр.', expectedQty: 1 },
  { code: '901', category: 'Помпи, водоструйки и пръскачки', name: '901, ПАРОСТРУЙКА KARCKER HDS 8/18С', unit: 'бр.', expectedQty: 1 },
  { code: '1004', category: 'Помпи, водоструйки и пръскачки', name: '1004, ВОДОСТРУЙКА KARCHER HD 10/25-4 S ST Classic', unit: 'бр.', expectedQty: 1 },
  { code: '1286', category: 'Помпи, водоструйки и пръскачки', name: '1286, ПОМПА ЗА КОФРАЖНО МАСЛО PERI', unit: 'бр.', expectedQty: 1 },
  { code: '1297', category: 'Помпи, водоструйки и пръскачки', name: 'ПРЪСКАЧКА ЗА КОФРАЖНА ТЕЧНОСТ - 1297', unit: 'бр.', expectedQty: 1 },
  { code: '1327', category: 'Помпи, водоструйки и пръскачки', name: '1327, ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ PUMP SPEED 50M-1.2-13,3м3/ч,8-1м 11/4', unit: 'бр.', expectedQty: 1 },
  { code: '1336', category: 'Помпи, водоструйки и пръскачки', name: 'ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ PUMP SPEED 70M-1.2-15.6м3/ч,10-2м 11/4 - 1336', unit: 'бр.', expectedQty: 1 },
  { code: '1337', category: 'Помпи, водоструйки и пръскачки', name: 'ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ SPEED MOP 50M 1 1/4 - 1337', unit: 'бр.', expectedQty: 1 },
  { code: '1338', category: 'Помпи, водоструйки и пръскачки', name: 'ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ SPEED MOP 50M 1 1/4 - 1338', unit: 'бр.', expectedQty: 1 },
  { code: '1399', category: 'Помпи, водоструйки и пръскачки', name: 'ПОМПА ПОТОПЯЕМА ЗА КЛАДЕНЦИ PUMP SPEED 70M-1.2-15.6м3/ч,10-2м 11/4 - 1399', unit: 'бр.', expectedQty: 1 },
  { code: '8203', category: 'Помпи, водоструйки и пръскачки', name: '8203, ПОМПА DRENO COMPATTA 55M-1,5kw', unit: 'бр.', expectedQty: 1 },
  { code: '8204', category: 'Помпи, водоструйки и пръскачки', name: '8204, ПОМПА DRENO COMPATTA 55M-1,5kw', unit: 'бр.', expectedQty: 1 },
  { code: '8209', category: 'Помпи, водоструйки и пръскачки', name: '8209, ПОМПА DRENO COMPATTA 55M-1.5kw', unit: 'бр.', expectedQty: 1 },
  { code: '652', category: 'Машини за рязане (тухли)', name: '652, МАШИНА ЗА РЯЗАНЕ НА ТУХЛИ-NORTON - водно', unit: 'бр.', expectedQty: 1 },
  { code: '654', category: 'Машини за рязане (тухли)', name: '654, МАШИНА ЗА РЯЗАНЕ НА ТУХЛИ-NORTON - водно-Jumbo 651', unit: 'бр.', expectedQty: 1 },
  { code: '656', category: 'Машини за рязане (тухли)', name: '656, МАШИНА ЗА РЯЗАНЕ НА ТУХЛИ-NORTON - водно-Jumbo 651', unit: 'бр.', expectedQty: 1 },
  { code: '79', category: 'Заваръчна техника и маски', name: '79, ТЕЛОПОДАВАЩО УСТРОЙСТВО HARCO-MIG200-Profi ГОЛЯМО', unit: 'бр.', expectedQty: 1 },
  { code: '273', category: 'Заваръчна техника и маски', name: '273, МАСКА СОЛАРНА ЗА ЗАВАРЯВАНЕ  XR936H', unit: 'бр.', expectedQty: 1 },
  { code: '322', category: 'Заваръчна техника и маски', name: 'МАСКА СОЛАРНА ЗА ЗАВАРЯВАНЕ RAIDER - 322', unit: 'бр.', expectedQty: 1 },
  { code: '2453', category: 'Заваръчна техника и маски', name: '2453, ЕЛЕКТРОЖЕН ИНВЕРТОРЕН PARWELD XTS 204', unit: 'бр.', expectedQty: 1 },
  { code: '1499', category: 'Компресори, вентилатори и отоплители', name: 'ОТОПЛИТЕЛ КОНВЕКТОРЕН ПОДОВ DIPLOMAT - 1499', unit: 'бр.', expectedQty: 1 },
  { code: '1521', category: 'Компресори, вентилатори и отоплители', name: 'Отоплител конвектор STIEBEL ELTRON CNS 200 Trend-2kw , 1521', unit: 'бр.', expectedQty: 1 },
  { code: '1524', category: 'Компресори, вентилатори и отоплители', name: 'Отоплител конвектор AIRELEC BASIC PRO A693878-2.5kw , 1524', unit: 'бр.', expectedQty: 1 },
  { code: '2404', category: 'Компресори, вентилатори и отоплители', name: 'КОМПРЕСОР БУТАЛЕН,FINI ВК119-270-7.5Т 400V , 2404', unit: 'бр.', expectedQty: 1 },
  { code: '2651', category: 'Компресори, вентилатори и отоплители', name: 'Промишлен вентилатор Master - 2651', unit: 'бр.', expectedQty: 1 },
  { code: '2652', category: 'Компресори, вентилатори и отоплители', name: 'Промишлен вентилатор Master - 2652', unit: 'бр.', expectedQty: 1 },
  { code: '64', category: 'Нивелири и геодезически комплекти', name: '64, ОПТИЧЕН НИВЕЛИР SOKKI?-C3 30-D10367 с тринога и лата', unit: 'бр.', expectedQty: 1 },
  { code: '575', category: 'Нивелири и геодезически комплекти', name: 'ЛАЗЕРЕН РОТАЦИОНЕН НИВЕЛИР BOSCH-GRL 650 CHVG - 575', unit: 'бр.', expectedQty: 1 },
  { code: '575А', category: 'Нивелири и геодезически комплекти', name: 'ЛАТА BOSCH GR 24 - 575А', unit: 'бр.', expectedQty: 1 },
  { code: '575 B', category: 'Нивелири и геодезически комплекти', name: 'ТРИНОГА ЗА НИВЕЛИР BOSCH BT300HD , 575 B', unit: 'бр.', expectedQty: 1 },
  { code: '575С', category: 'Нивелири и геодезически комплекти', name: 'БАТЕРИЯ BOSCH 4Ah - 575С', unit: 'бр.', expectedQty: 1 },
  { code: '217', category: 'Подемно-транспортна техника и кюбели', name: '217, КЮБЕЛ ЗА НАСИПНИ МАТЕРИАЛИ BOSCARO A-150D', unit: 'бр.', expectedQty: 1 },
  { code: '218', category: 'Подемно-транспортна техника и кюбели', name: '218, КЮБЕЛ BOSCARO CТ-80 800л', unit: 'бр.', expectedQty: 1 },
  { code: '228', category: 'Подемно-транспортна техника и кюбели', name: '228, КЮБЕЛ ЗА НАСИПНИ МАТЕРИАЛИ BOSCARO A-150D - син', unit: 'бр.', expectedQty: 1 },
  { code: '253', category: 'Подемно-транспортна техника и кюбели', name: '253, КЮБЕЛ ЗА НАСИПНИ МАТЕРИАЛИ BOSCARO A-150D - жълт', unit: 'бр.', expectedQty: 1 },
  { code: '256', category: 'Подемно-транспортна техника и кюбели', name: '256, КЮБЕЛ BOSCARO СТ 150N 1500л', unit: 'бр.', expectedQty: 1 },
  { code: '285', category: 'Подемно-транспортна техника и кюбели', name: 'КЮБЕЛ ЗА НАСИПНИ МАТЕРИАЛИ BOSCARO A-150D - син - 285', unit: 'бр.', expectedQty: 1 },
  { code: '730', category: 'Подемно-транспортна техника и кюбели', name: '730, ТОВАРНА ПЛАТФОРМА STRUMIN', unit: 'бр.', expectedQty: 1 },
  { code: '733', category: 'Подемно-транспортна техника и кюбели', name: '733, ТОВАРНА ПЛАТФОРМА STRUMIN', unit: 'бр.', expectedQty: 1 },
  { code: '734', category: 'Подемно-транспортна техника и кюбели', name: '734, ТОВАРНА ПЛАТФОРМА STRUMIN', unit: 'бр.', expectedQty: 1 },
  { code: '737', category: 'Подемно-транспортна техника и кюбели', name: '737, ТОВАРНА ПЛАТФОРМА STRUMIN', unit: 'бр.', expectedQty: 1 },
  { code: '742', category: 'Подемно-транспортна техника и кюбели', name: '742, ТОВАРНА ПЛАТФОРМА STRUMIN', unit: 'бр.', expectedQty: 1 },
  { code: '6307', category: 'Подемно-транспортна техника и кюбели', name: 'ВИЛИЦА ПАЛЕТНА ЗА КРАН BOSCARO MBRA-20 - 6307', unit: 'бр.', expectedQty: 1 },
  { code: '8115', category: 'Подемно-транспортна техника и кюбели', name: '8115, ПАЛЕТНА КОЛИЧКА VI HPT GS 25-115 PUR/PUR стандартна', unit: 'бр.', expectedQty: 1 },
  { code: '8117', category: 'Подемно-транспортна техника и кюбели', name: '8117, ПАЛЕТНА КОЛИЧКА VI HPT GS 25-115 PUR/PUR стандартна', unit: 'бр.', expectedQty: 1 },
  { code: '8125', category: 'Подемно-транспортна техника и кюбели', name: '8125, ПАЛЕТНА КОЛИЧКА VI HPT GS EVO 25-115 PUR/PUR стандартна', unit: 'бр.', expectedQty: 1 },
  { code: '8128', category: 'Подемно-транспортна техника и кюбели', name: '8128, ПАЛЕТНА КОЛИЧКА VI HPT GS EVO 25-115 PUR/PUR стандартна', unit: 'бр.', expectedQty: 1 },
  { code: '442', category: 'Кулокран и хаспел (основни)', name: '442, ХАСПЕЛ SAECLIMBER E20 товаро-пътнически ПС 01068', unit: 'бр.', expectedQty: 1 },
  { code: '442 A', category: 'Кулокран и хаспел (основни)', name: 'Дистанционно за хаспел SAECLIMBER - 442 A', unit: 'бр.', expectedQty: 1 },
  { code: '2240-А', category: 'Кулокран и хаспел (основни)', name: '2240-А, ДИСТАНЦИОННО ЗА КУЛОКРАН IMET', unit: 'бр.', expectedQty: 1 },
  { code: '6335', category: 'Кулокран и хаспел (основни)', name: '6335, КУЛОКРАН - LINDEN КОМАНС-5LC 5010, 15413', unit: 'бр.', expectedQty: 1 },
  { code: '2513', category: 'Радиостанции', name: '2513, РАДИОСТАНЦИЯ KENWOOD TK-D340E', unit: 'бр.', expectedQty: 1 },
  { code: '2533', category: 'Радиостанции', name: '2533, РАДИОСТАНЦИЯ KENWOOD TK-D340E', unit: 'бр.', expectedQty: 1 },
  { code: '2536', category: 'Радиостанции', name: '2536, РАДИОСТАНЦИЯ KENWOOD TK-D340E', unit: 'бр.', expectedQty: 1 },
  { code: '2539', category: 'Радиостанции', name: '2539, РАДИОСТАНЦИЯ KENWOOD TK-D340E', unit: 'бр.', expectedQty: 1 },
  { code: '2541', category: 'Радиостанции', name: '2541, РАДИОСТАНЦИЯ KENWOOD TK-D340E', unit: 'бр.', expectedQty: 1 },
  { code: '2553', category: 'Радиостанции', name: '2553, РАДИОСТАНЦИЯ IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2554', category: 'Радиостанции', name: '2554, РАДИОСТАНЦИЯ IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2560', category: 'Радиостанции', name: '2560, РАДИОСТАНЦИЯ IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2563', category: 'Радиостанции', name: '2563, РАДИОСТАНЦИЯ IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2580', category: 'Радиостанции', name: '2580 Радиостанция IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2581', category: 'Радиостанции', name: '2581 Радиостанция IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2583', category: 'Радиостанции', name: '2583 Радиостанция IC-F29SE2', unit: 'бр.', expectedQty: 1 },
  { code: '2587', category: 'Радиостанции', name: '2587 Радиостанция IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '2588', category: 'Радиостанции', name: '2588 Радиостанция IC-F29SR2', unit: 'бр.', expectedQty: 1 },
  { code: '3506', category: 'Радиостанции', name: 'Радиостанция IC-F29SR2- 3506', unit: 'бр.', expectedQty: 1 },
  { code: '3507', category: 'Радиостанции', name: 'Радиостанция IC-F29SR2- 3507', unit: 'бр.', expectedQty: 1 },
  { code: '3508', category: 'Радиостанции', name: 'Радиостанция IC-F29SR2- 3508', unit: 'бр.', expectedQty: 1 },
  { code: '3509', category: 'Радиостанции', name: 'Радиостанция IC-F29SR2- 3509', unit: 'бр.', expectedQty: 1 },
];
