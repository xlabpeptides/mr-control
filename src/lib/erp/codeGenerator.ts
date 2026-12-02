/**
 * ARTEKS ENGINEERING ERP — Unified Automatic Nomenclature Code Generator
 * & Safe State Migration Reference Maps (Tranche 1).
 *
 * Standardized codes:
 * - Sites: OBJ-001, OBJ-002, OBJ-003, OBJ-004, OBJ-005...
 * - Warehouses: WH-CS (Central), WH-BUF (Free Buffer), WH-001..WH-004... (matched to OBJ-001..OBJ-004)
 * - Materials: [CAT]-0001 (ARM, BET, ELK, VIK, STR, KRP, KOF, DMA)
 * - DMA Assets: DMA-MCH-0001, DMA-INS-0001, DMA-KOF-0001, DMA-VEH-0001
 * - Counterparties: SUP-0001 (Supplier), SUB-0001 (Subcontractor) + unique EIK validation
 */

import type {
  CameraMismatchType,
  ErpAct19,
  ErpCameraEvent,
  ErpClaim,
  ErpCompanyProfile,
  ErpDelivery,
  ErpDmaAsset,
  ErpInspectionItem,
  ErpInvoice,
  ErpMaterial,
  ErpNotification,
  ErpNumberingPrefixes,
  ErpOrder,
  ErpSite,
  ErpStateSnapshot,
  ErpStockMovement,
  ErpSubcontractor,
  ErpSupplier,
  ErpUser,
  ErpVipChange,
  ErpWarehouse,
  MaterialCategory,
} from './types';

export const ERP_SCHEMA_VERSION = 5;

export const DEFAULT_COMPANY_PROFILE: ErpCompanyProfile = {
  legalName: 'Артекс Инженеринг АД',
  eik: '121011576',
  vatRegistered: true,
  vatNumber: 'BG121011576',
  molName: 'арх. Пламен Мирянов',
  registeredAddress: 'гр. София 1700, бул. „Св. Климент Охридски“ № 46',
  bankName: 'УниКредит Булбанк АД',
  iban: 'BG18UNCR70001522110099',
  bic: 'UNCRBGSF',
  baseCurrency: 'EUR',
  email: 'office@arteks.net',
  phone: '+359 2 962 55 88',
};

export const DEFAULT_NUMBERING_PREFIXES: ErpNumberingPrefixes = {
  site: 'OBJ',
  warehouse: 'WH',
  request: 'ЗП',
  order: 'ПОР',
  delivery: 'ДОС',
  invoice: 'Ф',
  act19: 'А19',
  supplier: 'SUP',
  subcontractor: 'SUB',
  dma: 'DMA',
};

export type MaterialCodePrefix = 'ARM' | 'BET' | 'ELK' | 'VIK' | 'STR' | 'KRP' | 'KOF' | 'DMA';

export const MATERIAL_CODE_PREFIX_INFO: Record<
  MaterialCodePrefix,
  { prefix: MaterialCodePrefix; label: string; sample: string }
> = {
  ARM: { prefix: 'ARM', label: 'Арматура и стомана', sample: 'ARM-0001' },
  BET: { prefix: 'BET', label: 'Бетонови смеси', sample: 'BET-0001' },
  ELK: { prefix: 'ELK', label: 'Кабели и ел. материали', sample: 'ELK-0001' },
  VIK: { prefix: 'VIK', label: 'ВиК и ОВК инсталации', sample: 'VIK-0001' },
  STR: { prefix: 'STR', label: 'Общо строителни материали', sample: 'STR-0001' },
  KRP: { prefix: 'KRP', label: 'Крепежи и анкери', sample: 'KRP-0001' },
  KOF: { prefix: 'KOF', label: 'Кофражни елементи', sample: 'KOF-0001' },
  DMA: { prefix: 'DMA', label: 'ДМА / Инвентар', sample: 'DMA-0001' },
};

/** Legacy site business codes -> unified OBJ-NNN codes */
export const LEGACY_SITE_CODE_MAP: Record<string, string> = {
  'AV-01': 'OBJ-001',
  'AV-02': 'OBJ-002',
  'AVG-01': 'OBJ-003',
  'AV-03': 'OBJ-004',
};

/** Canonical metadata by stable internal site ID */
export const CANONICAL_SITE_BY_ID: Record<
  string,
  {
    code: string;
    name: string;
    abbr: string;
    location?: string;
    address?: string;
  }
> = {
  'SITE-AV01': {
    code: 'OBJ-001',
    name: 'Златен Век',
    abbr: 'ЗВ',
  },
  'SITE-AV02': {
    code: 'OBJ-002',
    name: 'Диамант 2',
    abbr: 'Д2',
  },
  'SITE-AVIGEA': {
    code: 'OBJ-003',
    name: 'Сграда Авигея · ж.к. Дружба',
    abbr: 'АВГ',
  },
  'SITE-AV03': {
    code: 'OBJ-004',
    name: 'Витания',
    abbr: 'ВТ',
    location: 'София · кв. Витоша (ул. Емануил Попдимитров)',
    address: 'ул. Емануил Попдимитров, кв. Витоша, София',
  },
};

/** Canonical warehouse code & name by stable internal warehouse ID */
export const CANONICAL_WAREHOUSE_BY_ID: Record<
  string,
  {
    code: string;
    name?: string;
    location?: string;
  }
> = {
  'WH-CS': { code: 'WH-CS' },
  'WH-BUF': { code: 'WH-BUF' },
  'WH-AV01': { code: 'WH-001', name: 'Приобектов склад · Златен Век' },
  'WH-AV02': { code: 'WH-002', name: 'Приобектов склад · Диамант 2' },
  'WH-AVIGEA': { code: 'WH-003', name: 'Приобектов склад · Сграда Авигея' },
  'WH-AV03': {
    code: 'WH-004',
    name: 'Приобектов склад · Витания',
    location: 'София · кв. Витоша (Склад ВТ)',
  },
};

/** Legacy warehouse codes -> unified WH-NNN */
export const LEGACY_WAREHOUSE_CODE_MAP: Record<string, string> = {
  'WH-01': 'WH-001',
  'WH-02': 'WH-002',
  'WH-04': 'WH-003',
  'WH-03': 'WH-004',
};

/** Legacy material SKU codes -> unified [CAT]-0001 codes (all 41 seed SKUs) */
export const LEGACY_MATERIAL_CODE_MAP: Record<string, string> = {
  // ARM (rebar)
  'ARM-B500B-12': 'ARM-0001',
  'ARM-B500B-16': 'ARM-0002',
  'ARM-B500-F08': 'ARM-0003',
  'ARM-B500-F12': 'ARM-0004',
  'ARM-B500-F16': 'ARM-0005',
  'ARM-B500-F20': 'ARM-0006',
  // BET (concrete)
  'CON-C3037': 'BET-0001',
  'CON-C2530': 'BET-0002',
  'BET-C2530': 'BET-0003',
  'BET-C3037-W8': 'BET-0004',
  'BET-C1215': 'BET-0005',
  'BET-C1620': 'BET-0006',
  // ELK (cables)
  'CAB-N2XH-325': 'ELK-0001',
  'ELK-SVT-3X25': 'ELK-0002',
  'ELK-SVT-3X15': 'ELK-0003',
  'ELK-GOFR-20': 'ELK-0004',
  // KOF (formwork)
  'FRM-PAN-270': 'KOF-0001',
  // KRP (fasteners)
  'FST-ANC-12140': 'KRP-0001',
  // VIK (ВиК / ОВК)
  'PIP-PPR-32': 'VIK-0001',
  'HVAC-CU-12': 'VIK-0002',
  'VIK-PPR-25': 'VIK-0003',
  'OVK-CU-12': 'VIK-0004',
  // STR (общо строителни)
  'INS-MW-120': 'STR-0001',
  'BRK-WNR-25': 'STR-0002',
  'GYP-STD-125': 'STR-0003',
  'HYD-MEM-45': 'STR-0004',
  'ADH-FLEX-25': 'STR-0005',
  'ZID-WBG-25': 'STR-0006',
  'ZID-WBG-12': 'STR-0007',
  'ZID-MORT-25': 'STR-0008',
  'HID-BIT-45': 'STR-0009',
  'HID-LIQ-2K': 'STR-0010',
  'TOI-MW-120': 'STR-0011',
  'TOI-XPS-100': 'STR-0012',
  'TOI-ADH-25': 'STR-0013',
  'MAZ-GYP-30': 'STR-0014',
  'MAZ-GRUNT-20': 'STR-0015',
  'ZAM-CEM-25': 'STR-0016',
  'ZAM-EPS-30': 'STR-0017',
  'DOV-TILE-60': 'STR-0018',
  'DOV-DOOR-ENT': 'STR-0019',
};

/** Canonical material code by stable internal ID MAT-01..MAT-41 */
export const CANONICAL_MATERIAL_CODE_BY_ID: Record<string, string> = {
  'MAT-01': 'ARM-0001',
  'MAT-02': 'ARM-0002',
  'MAT-03': 'ELK-0001',
  'MAT-04': 'BET-0001',
  'MAT-05': 'BET-0002',
  'MAT-06': 'STR-0001',
  'MAT-07': 'KOF-0001',
  'MAT-08': 'KRP-0001',
  'MAT-09': 'STR-0002',
  'MAT-10': 'STR-0003',
  'MAT-11': 'VIK-0001',
  'MAT-12': 'STR-0004',
  'MAT-13': 'VIK-0002',
  'MAT-14': 'STR-0005',
  'MAT-15': 'BET-0003',
  'MAT-16': 'BET-0004',
  'MAT-17': 'BET-0005',
  'MAT-18': 'BET-0006',
  'MAT-19': 'ARM-0003',
  'MAT-20': 'ARM-0004',
  'MAT-21': 'ARM-0005',
  'MAT-22': 'ARM-0006',
  'MAT-23': 'STR-0006',
  'MAT-24': 'STR-0007',
  'MAT-25': 'STR-0008',
  'MAT-26': 'STR-0009',
  'MAT-27': 'STR-0010',
  'MAT-28': 'STR-0011',
  'MAT-29': 'STR-0012',
  'MAT-30': 'STR-0013',
  'MAT-31': 'STR-0014',
  'MAT-32': 'STR-0015',
  'MAT-33': 'STR-0016',
  'MAT-34': 'STR-0017',
  'MAT-35': 'ELK-0002',
  'MAT-36': 'ELK-0003',
  'MAT-37': 'ELK-0004',
  'MAT-38': 'VIK-0003',
  'MAT-39': 'VIK-0004',
  'MAT-40': 'STR-0018',
  'MAT-41': 'STR-0019',
};

/** Legacy DMA inventoryNo -> unified DMA-[TYPE]-0001 */
export const LEGACY_DMA_CODE_MAP: Record<string, string> = {
  'МА-00418': 'DMA-MCH-0001',
  'МА-00302': 'DMA-MCH-0002',
  'МА-00277': 'DMA-MCH-0003',
  'ИН-00810': 'DMA-INS-0001',
  'КФ-00105': 'DMA-KOF-0001',
};

/** Canonical seed supplier codes, VAT numbers & IBANs */
export const CANONICAL_SUPPLIER_META_BY_ID: Record<
  string,
  { code: string; vatNumber: string; iban: string }
> = {
  'SUP-01': {
    code: 'SUP-0001',
    vatNumber: 'BG131456789',
    iban: 'BG18UNCR70001522114488',
  },
  'SUP-02': {
    code: 'SUP-0002',
    vatNumber: 'BG201987654',
    iban: 'BG44STSA93000011882244',
  },
  'SUP-03': {
    code: 'SUP-0003',
    vatNumber: 'BG175334412',
    iban: 'BG72UBBS80021044551100',
  },
  'SUP-04': {
    code: 'SUP-0004',
    vatNumber: 'BG203661188',
    iban: 'BG55FINV91501016442290',
  },
};

export const CANONICAL_SUBCONTRACTOR_META_BY_ID: Record<
  string,
  { code: string; vatNumber: string; iban: string }
> = {
  'SUB-01': {
    code: 'SUB-0001',
    vatNumber: 'BG121889900',
    iban: 'BG31UNCR70001523991104',
  },
  'SUB-02': {
    code: 'SUB-0002',
    vatNumber: 'BG204771234',
    iban: 'BG66STSA93000022447710',
  },
  'SUB-03': {
    code: 'SUB-0003',
    vatNumber: 'BG200552211',
    iban: 'BG19UBBS80021077883322',
  },
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseMaxSeq(codes: Array<string | undefined>, regex: RegExp): number {
  let max = 0;
  for (const raw of codes) {
    if (!raw) continue;
    const m = raw.trim().toUpperCase().match(regex);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

/**
 * Generates the next paired site + site-warehouse code (`OBJ-005` & `WH-005`, or custom configured prefixes).
 */
export function nextSiteAndWarehouseCode(
  sites: Pick<ErpSite, 'code'>[],
  warehouses: Pick<ErpWarehouse, 'code'>[] = [],
  customPrefixes?: Partial<ErpNumberingPrefixes>
): { siteCode: string; warehouseCode: string; seq: number } {
  const sitePref =
    customPrefixes?.site?.trim().toUpperCase() || DEFAULT_NUMBERING_PREFIXES.site;
  const whPref =
    customPrefixes?.warehouse?.trim().toUpperCase() || DEFAULT_NUMBERING_PREFIXES.warehouse;
  const maxSite = Math.max(
    parseMaxSeq(sites.map((s) => s.code), /^OBJ-(\d+)$/),
    parseMaxSeq(sites.map((s) => s.code), new RegExp(`^${escapeRegExp(sitePref)}-(\\d+)$`))
  );
  const maxWh = Math.max(
    parseMaxSeq(warehouses.map((w) => w.code), /^WH-(\d+)$/),
    parseMaxSeq(warehouses.map((w) => w.code), new RegExp(`^${escapeRegExp(whPref)}-(\\d+)$`))
  );
  const nextSeq = Math.max(maxSite, maxWh, sites.length) + 1;
  const padded = String(nextSeq).padStart(3, '0');
  return {
    siteCode: `${sitePref}-${padded}`,
    warehouseCode: `${whPref}-${padded}`,
    seq: nextSeq,
  };
}

/**
 * Resolves the 3-letter unified material code prefix (`ARM`, `BET`, `ELK`, `VIK`, `STR`, `KRP`, `KOF`, `DMA`).
 */
export function resolveMaterialCodePrefix(
  category: MaterialCategory,
  productGroup?: string,
  name?: string
): MaterialCodePrefix {
  switch (category) {
    case 'rebar':
      return 'ARM';
    case 'concrete':
      return 'BET';
    case 'cables':
      return 'ELK';
    case 'formwork':
      return 'KOF';
    case 'fasteners':
      return 'KRP';
    case 'dma_item':
      return 'DMA';
    case 'materials':
    default: {
      const probe = `${productGroup || ''} ${name || ''}`.toLowerCase();
      if (
        /(вик|овк|ppr|ппр|водопровод|канализац|климатиз|медна тръб|тръба|отоплен|вентилац|hvac|pip)/i.test(
          probe
        )
      ) {
        return 'VIK';
      }
      return 'STR';
    }
  }
}

/**
 * Generates the next sequential material SKU code for the given category/group (e.g. `ARM-0007`).
 */
export function nextMaterialCode(
  materials: Pick<ErpMaterial, 'code'>[],
  category: MaterialCategory,
  productGroup?: string,
  name?: string,
  explicitPrefix?: MaterialCodePrefix
): string {
  const prefix = explicitPrefix || resolveMaterialCodePrefix(category, productGroup, name);
  const regex = new RegExp(`^${prefix}-(\\d+)$`);
  const maxSeq = parseMaxSeq(
    materials.map((m) => m.code),
    regex
  );
  return `${prefix}-${String(maxSeq + 1).padStart(4, '0')}`;
}

export function resolveDmaTypeSegment(category: ErpDmaAsset['category']): 'MCH' | 'INS' | 'KOF' | 'VEH' {
  switch (category) {
    case 'tool':
      return 'INS';
    case 'formwork':
      return 'KOF';
    case 'vehicle':
      return 'VEH';
    case 'machine':
    default:
      return 'MCH';
  }
}

/**
 * Generates the next DMA inventory code (`DMA-MCH-0001`, `DMA-INS-0001`, `DMA-KOF-0001`, `DMA-VEH-0001`).
 */
export function nextDmaCode(
  dmaAssets: Pick<ErpDmaAsset, 'inventoryNo'>[],
  category: ErpDmaAsset['category'],
  customPrefixes?: Partial<ErpNumberingPrefixes>
): string {
  const dmaPref =
    customPrefixes?.dma?.trim().toUpperCase() || DEFAULT_NUMBERING_PREFIXES.dma;
  const seg = resolveDmaTypeSegment(category);
  const maxSeq = Math.max(
    parseMaxSeq(dmaAssets.map((d) => d.inventoryNo), new RegExp(`^DMA-${seg}-(\\d+)$`)),
    parseMaxSeq(
      dmaAssets.map((d) => d.inventoryNo),
      new RegExp(`^${escapeRegExp(dmaPref)}-${seg}-(\\d+)$`)
    )
  );
  return `${dmaPref}-${seg}-${String(maxSeq + 1).padStart(4, '0')}`;
}

/**
 * Generates the next supplier code (`SUP-0001`, `SUP-0002`, ...).
 */
export function nextSupplierCode(
  suppliers: Array<Pick<ErpSupplier, 'code' | 'id'>>,
  customPrefixes?: Partial<ErpNumberingPrefixes>
): string {
  const supPref =
    customPrefixes?.supplier?.trim().toUpperCase() || DEFAULT_NUMBERING_PREFIXES.supplier;
  const maxSeq = Math.max(
    parseMaxSeq(suppliers.map((s) => s.code), /^SUP-(\d+)$/),
    parseMaxSeq(suppliers.map((s) => s.code), new RegExp(`^${escapeRegExp(supPref)}-(\\d+)$`))
  );
  const next = Math.max(maxSeq, suppliers.length) + 1;
  return `${supPref}-${String(next).padStart(4, '0')}`;
}

/**
 * Generates the next subcontractor code (`SUB-0001`, `SUB-0002`, ...).
 */
export function nextSubcontractorCode(
  subcontractors: Array<Pick<ErpSubcontractor, 'code' | 'id'>>,
  customPrefixes?: Partial<ErpNumberingPrefixes>
): string {
  const subPref =
    customPrefixes?.subcontractor?.trim().toUpperCase() ||
    DEFAULT_NUMBERING_PREFIXES.subcontractor;
  const maxSeq = Math.max(
    parseMaxSeq(subcontractors.map((s) => s.code), /^SUB-(\d+)$/),
    parseMaxSeq(
      subcontractors.map((s) => s.code),
      new RegExp(`^${escapeRegExp(subPref)}-(\\d+)$`)
    )
  );
  const next = Math.max(maxSeq, subcontractors.length) + 1;
  return `${subPref}-${String(next).padStart(4, '0')}`;
}

/**
 * Normalizes a Bulgarian EIK/BULSTAT string to digits only (strips spaces and leading `BG`).
 */
export function normalizeEik(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/^BG/, '')
    .replace(/\D+/g, '');
}

/**
 * Checks whether an EIK already exists in the counterparty registry (excluding `excludeId`).
 */
export function findDuplicateEik<T extends { id: string; name: string; eik: string; archived?: boolean }>(
  eik: string,
  list: T[],
  excludeId?: string
): T | undefined {
  const norm = normalizeEik(eik);
  if (!norm) return undefined;
  return list.find(
    (item) =>
      !item.archived &&
      item.id !== excludeId &&
      normalizeEik(item.eik) === norm
  );
}

/**
 * Formats a default Bulgarian VAT number from EIK (`BG` + digits).
 */
export function defaultVatNumberFromEik(eik: string | undefined): string {
  const norm = normalizeEik(eik);
  return norm ? `BG${norm}` : '';
}

/**
 * Maps any legacy SKU code to its canonical unified code (or returns trimmed original if already modern/custom).
 */
export function migrateMaterialCode(code: string | undefined, materialId?: string): string {
  if (materialId && CANONICAL_MATERIAL_CODE_BY_ID[materialId]) {
    return CANONICAL_MATERIAL_CODE_BY_ID[materialId];
  }
  if (!code) return '';
  const trimmed = code.trim();
  const upper = trimmed.toUpperCase();
  return LEGACY_MATERIAL_CODE_MAP[upper] || LEGACY_MATERIAL_CODE_MAP[trimmed] || trimmed;
}

/**
 * Replaces any leftover occurrences of the removed fictional site "Космос" and legacy site codes
 * (`AV-01`..`AV-03`, `AVG-01`) inside free-text strings (notifications, GPS labels, descriptions).
 */
export function replaceLegacySiteText(text: string): string {
  if (!text) return text;
  return text
    .replace(/Космос/gi, 'Витания')
    .replace(/\bAV-01\b/g, 'OBJ-001')
    .replace(/\bAV01\b/g, 'OBJ-001')
    .replace(/\bAV-02\b/g, 'OBJ-002')
    .replace(/\bAV02\b/g, 'OBJ-002')
    .replace(/\bAVG-01\b/g, 'OBJ-003')
    .replace(/\bAV-03\b/g, 'OBJ-004')
    .replace(/\bAV03\b/g, 'OBJ-004');
}

/**
 * Full Master-Data ("Библията на Артекс") canonical enrichment for Suppliers (Schema v3).
 */
export const CANONICAL_SUPPLIER_MASTER_BY_ID: Record<
  string,
  Partial<ErpSupplier>
> = {
  'SUP-01': {
    code: 'SUP-0001',
    vatNumber: 'BG131456789',
    vatRegistered: true,
    molName: 'Борислав Георгиев Аврамов',
    registeredAddress: 'гр. София 1528, бул. Искърско шосе №19, ет. 4',
    warehouseAddress: 'гр. София, Промишлена зона Искър, Складова база „Метал Инвест“',
    iban: 'BG18UNCR70001522114488',
    bankName: 'УниКредит Булбанк АД',
    bic: 'UNCRBGSF',
    creditLimitEur: 250000,
    incoterms: 'Франко строителен обект на Артекс (с кран/автотранспорт на доставчика)',
    logisticsContactName: 'Димитър Колев (Експедиция и кантар)',
    logisticsPhone: '+359 888 214 559',
    accountingContactName: 'Светлана Маркова',
    accountingPhone: '+359 888 214 562',
    accountingEmail: 'invoices@metalinvest.bg',
    notes: 'Основен доставчик по рамков договор за арматурна стомана B500B и кофражни системи.',
  },
  'SUP-02': {
    code: 'SUP-0002',
    vatNumber: 'BG201987654',
    vatRegistered: true,
    molName: 'инж. Красимир Тодоров Христов',
    registeredAddress: 'гр. София 1784, бул. Цариградско шосе №115Г',
    warehouseAddress: 'гр. София, кв. Враждебна, Бетонов възел „Бетон Груп“ №1 и №2',
    iban: 'BG44STSA93000011882244',
    bankName: 'Банка ДСК АД',
    bic: 'STSABGSF',
    creditLimitEur: 180000,
    incoterms: 'Франко обект с бетоновоз и бетонпомпа (36м / 42м / 52м)',
    logisticsContactName: 'Николай Стефанов (Главен диспечер бетонов възел)',
    logisticsPhone: '+359 887 510 125',
    accountingContactName: 'Ренета Павлова',
    accountingPhone: '+359 887 510 128',
    accountingEmail: 'accounting@betongroup.bg',
    notes: 'Задължителен сертификат за партида и 7/28-дневни лабораторни проби към всяка бетонова партида.',
  },
  'SUP-03': {
    code: 'SUP-0003',
    vatNumber: 'BG175334412',
    vatRegistered: true,
    molName: 'Валентин Стоянов Димитров',
    registeredAddress: 'гр. София 1407, бул. Черни връх №51Б',
    warehouseAddress: 'гр. София, кв. Военна рампа, Логистичен център „Ел-Кабел“',
    iban: 'BG72UBBS80021044551100',
    bankName: 'Обединена българска банка АД (ОББ)',
    bic: 'UBBSBGSF',
    creditLimitEur: 120000,
    incoterms: 'Франко обект / Централен склад при поръчка над € 1 000',
    logisticsContactName: 'Ивайло Захариев (Склад макари и крепежи)',
    logisticsPhone: '+359 899 742 335',
    accountingContactName: 'Даниела Костова',
    accountingPhone: '+359 899 742 339',
    accountingEmail: 'billing@elkabel.bg',
    notes: 'Макарите се доставят с уникален партиден номер и протокол за метраж.',
  },
  'SUP-04': {
    code: 'SUP-0004',
    vatNumber: 'BG203661188',
    vatRegistered: true,
    molName: 'Пламен Йорданов Стоев',
    registeredAddress: 'гр. София 1618, бул. Братя Бъкстон №85',
    warehouseAddress: 'гр. Божурище, Индустриален парк, Склад „Термопанел“',
    iban: 'BG55FINV91501016442290',
    bankName: 'Първа инвестиционна банка АД (Fibank)',
    bic: 'FINVBGSF',
    creditLimitEur: 95000,
    incoterms: 'Франко строителен обект на палети с фолио защита',
    logisticsContactName: 'Станимир Добрев (Логистика фасади)',
    logisticsPhone: '+359 886 301 995',
    accountingContactName: 'Камелия Илиева',
    accountingPhone: '+359 886 301 998',
    accountingEmail: 'fin@termopanel.bg',
    notes: 'При разтоварване на каменна вата домакинът задължително проверява за целостта на палетното фолио.',
  },
};

/**
 * Full Master-Data ("Библията на Артекс") canonical enrichment for Subcontractors (Schema v3).
 */
export const CANONICAL_SUBCONTRACTOR_MASTER_BY_ID: Record<
  string,
  Partial<ErpSubcontractor>
> = {
  'SUB-01': {
    code: 'SUB-0001',
    vatNumber: 'BG121889900',
    vatRegistered: true,
    molName: 'инж. Веселин Николов Николов',
    registeredAddress: 'гр. София 1113, ул. Николай Хайтов №3А, ет. 2',
    iban: 'BG31UNCR70001523991104',
    bankName: 'УниКредит Булбанк АД',
    bic: 'UNCRBGSF',
    ksbRegistrationNo: 'КСБ-I-004128 (Първа група, І-ва категория)',
    ksbValidUntil: '2027-12-31',
    retentionPct: 5,
    workersCount: 44,
    email: 'office@monolitstroy.bg',
    notes: 'Изпълнител груб строеж Секция А и Б · Златен Век. Пълен комплект ЗУТ актове 7 и 12.',
  },
  'SUB-02': {
    code: 'SUB-0002',
    vatNumber: 'BG204771234',
    vatRegistered: true,
    molName: 'инж. Георги Стефанов Митев',
    registeredAddress: 'гр. София 1700, Студентски град, ул. Акад. Стефан Младенов №46',
    iban: 'BG66STSA93000022447710',
    bankName: 'Банка ДСК АД',
    bic: 'STSABGSF',
    ksbRegistrationNo: 'КСБ-III-001894 (Трета група — Енергийна и ел. инфраструктура)',
    ksbValidUntil: '2027-06-30',
    retentionPct: 5,
    workersCount: 19,
    email: 'projects@elektroproekt.bg',
    notes: 'Изпълнител силнотокови и слаботокови трасета · Диамант 2.',
  },
  'SUB-03': {
    code: 'SUB-0003',
    vatNumber: 'BG200552211',
    vatRegistered: true,
    molName: 'Калоян Христов Стоичков',
    registeredAddress: 'гр. София 1309, бул. Константин Величков №157',
    iban: 'BG19UBBS80021077883322',
    bankName: 'Обединена българска банка АД (ОББ)',
    bic: 'UBBSBGSF',
    ksbRegistrationNo: 'КСБ-I-005921 (Първа група, ІІ-ра категория)',
    ksbValidUntil: '2027-09-30',
    retentionPct: 7,
    workersCount: 28,
    email: 'office@buildconstruct.bg',
    notes: 'Зидарии, машинни мазилки и фасадни скелета · Витания.',
  },
};

function makeStaffAvatarSvg(initials: string, bgHex: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bgHex}"/><circle cx="32" cy="23" r="10" fill="rgba(255,255,255,0.92)"/><path d="M14 55c2-11 9-16 18-16s16 5 18 16" fill="rgba(255,255,255,0.88)"/><text x="54" y="16" font-family="system-ui,sans-serif" font-size="10" font-weight="700" text-anchor="end" fill="#ffffff">${initials}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Canonical staff master data by user ID (`USR-01`..`USR-16`) so every site (`OBJ-001`..`OBJ-004`)
 * and `WH-CS` has a real Technical Manager and Storekeeper in `state.users` with valid Bulgarian mobile phone numbers.
 */
export const CANONICAL_USER_MASTER_BY_ID: Record<
  string,
  Partial<ErpUser>
> = {
  'USR-01': {
    jobTitle: 'Ръководител отдел ОКД (Контрол и дигитализация)',
    phone: '+359 888 100 001',
    primarySiteId: 'WH-CS',
    assignedSiteIds: ['WH-CS', 'SITE-AV01', 'SITE-AV02', 'SITE-AV03', 'SITE-AVIGEA'],
    assignedDmaIds: ['DMA-04'],
    emergencyContact: 'Мария Георгиева · +359 888 900 101',
    employmentStatus: 'active',
  },
  'USR-02': {
    jobTitle: 'Изпълнителен директор',
    phone: '+359 888 100 002',
    primarySiteId: 'SITE-AV01',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AVIGEA', 'SITE-AV03'],
    assignedDmaIds: [],
    emergencyContact: 'Секретариат Изпълнително ръководство · +359 2 962 1100',
    employmentStatus: 'active',
  },
  'USR-03': {
    jobTitle: 'Оператор фактуриране и 3-Way Match',
    phone: '+359 888 100 003',
    primarySiteId: 'WH-CS',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AV03', 'SITE-AVIGEA'],
    assignedDmaIds: [],
    emergencyContact: 'Тодор Тодоров · +359 887 611 003',
    employmentStatus: 'active',
  },
  'USR-04': {
    jobTitle: 'Водещ Баер ПТО — Конструкции, Стомана и Бетон',
    phone: '+359 888 100 004',
    primarySiteId: 'SITE-AV01',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AVIGEA', 'SITE-AV03'],
    assignedDmaIds: [],
    emergencyContact: 'Десислава Стоянова (Заместник) · +359 888 100 042',
    employmentStatus: 'active',
  },
  'USR-04B': {
    jobTitle: 'Баер ПТО — Електро, ВиК, ОВК и Механизация',
    phone: '+359 888 100 042',
    primarySiteId: 'SITE-AV02',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AVIGEA', 'SITE-AV03'],
    assignedDmaIds: [],
    emergencyContact: 'Николай Василев · +359 888 100 004',
    employmentStatus: 'active',
  },
  'USR-05': {
    jobTitle: 'Главен инженер ПТО, КСС и Чертежи',
    phone: '+359 888 100 005',
    primarySiteId: 'SITE-AVIGEA',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AVIGEA', 'SITE-AV03'],
    assignedDmaIds: [],
    emergencyContact: 'Елена Петрова · +359 889 412 005',
    employmentStatus: 'active',
  },
  'USR-06': {
    jobTitle: 'Началник Централен склад (WH-CS)',
    phone: '+359 888 300 006',
    primarySiteId: 'WH-CS',
    assignedSiteIds: ['WH-CS'],
    assignedDmaIds: ['DMA-04'],
    emergencyContact: 'Георги Колев · +359 887 300 906',
    employmentStatus: 'active',
  },
  'USR-07': {
    jobTitle: 'Домакин приобектов склад — Сграда Авигея (WH-003)',
    phone: '+359 888 303 302',
    primarySiteId: 'SITE-AVIGEA',
    assignedSiteIds: ['SITE-AV01', 'SITE-AVIGEA'],
    assignedDmaIds: [],
    emergencyContact: 'инж. Ивайло Георгиев · +359 888 303 301',
    employmentStatus: 'active',
  },
  'USR-08': {
    name: 'инж. Петър Димитров',
    jobTitle: 'Технически ръководител — Златен Век (OBJ-001)',
    department: 'Техническо ръководство — Златен Век (OBJ-001)',
    phone: '+359 888 301 101',
    primarySiteId: 'SITE-AV01',
    assignedSiteIds: ['SITE-AV01'],
    assignedDmaIds: ['DMA-01', 'DMA-05'],
    emergencyContact: 'Радослав Николов (Домакин ЗВ) · +359 888 301 102',
    employmentStatus: 'active',
  },
  'USR-09': {
    jobTitle: 'Инспектор ОКД — Качество, ДМА и Ревизии',
    phone: '+359 888 100 009',
    primarySiteId: 'SITE-AV01',
    assignedSiteIds: ['SITE-AV01', 'SITE-AV02', 'SITE-AV03', 'SITE-AVIGEA'],
    assignedDmaIds: [],
    emergencyContact: 'Евгени Георгиев · +359 888 100 001',
    employmentStatus: 'active',
  },
  'USR-10': {
    jobTitle: 'Главен счетоводител и ЗДДС обмен',
    phone: '+359 888 100 010',
    primarySiteId: 'WH-CS',
    assignedSiteIds: ['WH-CS', 'SITE-AV01', 'SITE-AV02', 'SITE-AVIGEA', 'SITE-AV03'],
    assignedDmaIds: [],
    emergencyContact: 'Мария Тодорова · +359 888 100 003',
    employmentStatus: 'active',
  },
};

/**
 * Dedicated site Technical Managers & Storekeepers added in Schema v3
 * so all 4 construction sites have real live personnel records in `state.users`.
 */
export const CANONICAL_EXTRA_SITE_STAFF_USERS: ErpUser[] = [
  {
    id: 'USR-11',
    name: 'Радослав Николов',
    email: 'r.nikolov@arteks.bg',
    role: 'storekeeper',
    jobTitle: 'Домакин приобектов склад — Златен Век (WH-001)',
    department: 'Приобектов склад · Златен Век (WH-001)',
    phone: '+359 888 301 102',
    primarySiteId: 'SITE-AV01',
    assignedSiteIds: ['SITE-AV01'],
    assignedDmaIds: ['DMA-01'],
    chipId: 'NFC-1356-0211',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет Киоск (Android)',
    tabletSerial: 'TAB-ZV-01',
    photoUrl: makeStaffAvatarSvg('РН', '#1d4ed8'),
    pinCode: '1111',
    emergencyContact: 'инж. Петър Димитров · +359 888 301 101',
    employmentStatus: 'active',
    active: true,
  },
  {
    id: 'USR-12',
    name: 'инж. Мирослав Иванов',
    email: 'm.ivanov@arteks.bg',
    role: 'site_manager',
    jobTitle: 'Технически ръководител — Диамант 2 (OBJ-002)',
    department: 'Техническо ръководство — Диамант 2 (OBJ-002)',
    phone: '+359 888 302 201',
    primarySiteId: 'SITE-AV02',
    assignedSiteIds: ['SITE-AV02'],
    assignedDmaIds: ['DMA-02'],
    chipId: 'NFC-1356-0212',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет / Телефон (Android)',
    tabletSerial: 'TAB-D2-02',
    photoUrl: makeStaffAvatarSvg('МИ', '#0369a1'),
    pinCode: '3032',
    emergencyContact: 'Христо Ангелов (Домакин Д2) · +359 888 302 202',
    employmentStatus: 'active',
    active: true,
  },
  {
    id: 'USR-13',
    name: 'Христо Ангелов',
    email: 'h.angelov@arteks.bg',
    role: 'storekeeper',
    jobTitle: 'Домакин приобектов склад — Диамант 2 (WH-002)',
    department: 'Приобектов склад · Диамант 2 (WH-002)',
    phone: '+359 888 302 202',
    primarySiteId: 'SITE-AV02',
    assignedSiteIds: ['SITE-AV02'],
    assignedDmaIds: [],
    chipId: 'NFC-1356-0213',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет Киоск (Android)',
    tabletSerial: 'TAB-D2-01',
    photoUrl: makeStaffAvatarSvg('ХА', '#1e40af'),
    pinCode: '1012',
    emergencyContact: 'инж. Мирослав Иванов · +359 888 302 201',
    employmentStatus: 'active',
    active: true,
  },
  {
    id: 'USR-14',
    name: 'инж. Ивайло Георгиев',
    email: 'i.georgiev@arteks.bg',
    role: 'site_manager',
    jobTitle: 'Технически ръководител — Сграда Авигея (OBJ-003)',
    department: 'Техническо ръководство — Сграда Авигея (OBJ-003)',
    phone: '+359 888 303 301',
    primarySiteId: 'SITE-AVIGEA',
    assignedSiteIds: ['SITE-AVIGEA'],
    assignedDmaIds: [],
    chipId: 'NFC-1356-0214',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет / Телефон (Android)',
    tabletSerial: 'TAB-AVG-02',
    photoUrl: makeStaffAvatarSvg('ИГ', '#0284c7'),
    pinCode: '3033',
    emergencyContact: 'Стоян Николов (Домакин Авигея) · +359 888 303 302',
    employmentStatus: 'active',
    active: true,
  },
  {
    id: 'USR-15',
    name: 'инж. Александър Георгиев',
    email: 'a.georgiev@arteks.bg',
    role: 'site_manager',
    jobTitle: 'Технически ръководител — Витания (OBJ-004)',
    department: 'Техническо ръководство — Витания (OBJ-004)',
    phone: '+359 888 304 401',
    primarySiteId: 'SITE-AV03',
    assignedSiteIds: ['SITE-AV03'],
    assignedDmaIds: ['DMA-03'],
    chipId: 'NFC-1356-0215',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет / Телефон (Android)',
    tabletSerial: 'TAB-VT-02',
    photoUrl: makeStaffAvatarSvg('АГ', '#0f766e'),
    pinCode: '3034',
    emergencyContact: 'Димитър Стоянов (Домакин Витания) · +359 888 304 402',
    employmentStatus: 'active',
    active: true,
  },
  {
    id: 'USR-16',
    name: 'Димитър Стоянов',
    email: 'd.stoyanov@arteks.bg',
    role: 'storekeeper',
    jobTitle: 'Домакин приобектов склад — Витания (WH-004)',
    department: 'Приобектов склад · Витания (WH-004)',
    phone: '+359 888 304 402',
    primarySiteId: 'SITE-AV03',
    assignedSiteIds: ['SITE-AV03'],
    assignedDmaIds: [],
    chipId: 'NFC-1356-0216',
    chipFreq: '13.56 MHz',
    deviceType: 'Таблет Киоск (Android)',
    tabletSerial: 'TAB-VT-01',
    photoUrl: makeStaffAvatarSvg('ДС', '#1e3a8a'),
    pinCode: '1014',
    emergencyContact: 'инж. Александър Георгиев · +359 888 304 401',
    employmentStatus: 'active',
    active: true,
  },
];

/**
 * Full Master-Data ("Библията на Артекс") canonical enrichment for Construction Sites (`OBJ-001`..`OBJ-004`).
 */
export const CANONICAL_SITE_MASTER_BY_ID: Record<
  string,
  Partial<ErpSite>
> = {
  'SITE-AV01': {
    code: 'OBJ-001',
    name: 'Златен Век',
    abbr: 'ЗВ',
    technicalManager: 'инж. Петър Димитров',
    technicalManagerUserId: 'USR-08',
    technicalManagerPhone: '+359 888 301 101',
    storekeeperUserId: 'USR-11',
    storekeeperName: 'Радослав Николов',
    storekeeperPhone: '+359 888 301 102',
    responsiblePersons: 'инж. Петър Димитров (ТР), Радослав Николов (Домакин)',
    chiefArchitect: 'арх. Весела Мирянова / Студио Артекс Про',
    upiNumber: 'УПИ I-142, кв. 18, м. Лозенец, РС №142/2025',
    constructionStage: 'Груб строеж ниво 14 и фасадни системи',
  },
  'SITE-AV02': {
    code: 'OBJ-002',
    name: 'Диамант 2',
    abbr: 'Д2',
    technicalManager: 'инж. Мирослав Иванов',
    technicalManagerUserId: 'USR-12',
    technicalManagerPhone: '+359 888 302 201',
    storekeeperUserId: 'USR-13',
    storekeeperName: 'Христо Ангелов',
    storekeeperPhone: '+359 888 302 202',
    responsiblePersons: 'инж. Мирослав Иванов (ТР), Христо Ангелов (Домакин)',
    chiefArchitect: 'арх. Калин Тодоров / Артекс Инженеринг',
    upiNumber: 'УПИ IV-612, кв. 24, м. Изток-Дианабад, РС №88/2025',
    constructionStage: 'Инсталации ниво 05 (Електро, ВиК и ОВК)',
  },
  'SITE-AVIGEA': {
    code: 'OBJ-003',
    name: 'Сграда Авигея · ж.к. Дружба',
    abbr: 'АВГ',
    technicalManager: 'инж. Ивайло Георгиев',
    technicalManagerUserId: 'USR-14',
    technicalManagerPhone: '+359 888 303 301',
    storekeeperUserId: 'USR-07',
    storekeeperName: 'Стоян Николов',
    storekeeperPhone: '+359 888 303 302',
    responsiblePersons: 'инж. Ивайло Георгиев (ТР), Стоян Николов (Домакин)',
    chiefArchitect: 'арх. Весела Мирянова / Артекс Архитектура',
    upiNumber: 'УПИ II-1084, кв. 41, м. Дружба-1, РС №219/2026',
    constructionStage: 'Фундиране и Сутерен (к. -3.60 м)',
  },
  'SITE-AV03': {
    code: 'OBJ-004',
    name: 'Витания',
    abbr: 'ВТ',
    location: 'София · кв. Витоша (ул. Емануил Попдимитров)',
    address: 'ул. Емануил Попдимитров, кв. Витоша, София',
    technicalManager: 'инж. Александър Георгиев',
    technicalManagerUserId: 'USR-15',
    technicalManagerPhone: '+359 888 304 401',
    storekeeperUserId: 'USR-16',
    storekeeperName: 'Димитър Стоянов',
    storekeeperPhone: '+359 888 304 402',
    responsiblePersons: 'инж. Александър Георгиев (ТР), Димитър Стоянов (Домакин)',
    chiefArchitect: 'арх. Даниел Марков / Студио Артекс',
    upiNumber: 'УПИ VII-892, кв. 63, м. Витоша-ВЕЦ Симеоново, РС №17/2026',
    constructionStage: 'Груб строеж секция B · плоча кота +12.40',
  },
};

export interface SiteResponsibleContactInfo {
  siteId: string;
  siteCode: string;
  siteName: string;
  warehouseCode: string;
  storekeeperUser?: ErpUser;
  storekeeperName: string;
  storekeeperPhone: string;
  technicalManagerUser?: ErpUser;
  technicalManagerName: string;
  technicalManagerPhone: string;
  storekeeper: {
    userId?: string;
    name: string;
    jobTitle: string;
    phone: string;
    email?: string;
    chipId?: string;
  };
  technicalManager: {
    userId?: string;
    name: string;
    jobTitle: string;
    phone: string;
    email?: string;
    chipId?: string;
  };
}

/**
 * Single Source of Truth resolver for site / warehouse responsible contacts (Storekeeper & Technical Manager).
 * Always pulls the live phone number, name, and jobTitle from `state.users` so any edit in "Персонал и NFC чипове"
 * immediately reflects in ANPR ("Периметър и камери"), OKD Inspections ("Ревизии на обекти"), and Sites ("Строителни обекти").
 */
export function resolveSiteResponsibleContacts(
  state: Pick<ErpStateSnapshot, 'sites' | 'warehouses' | 'users'>,
  siteOrWarehouseId: string
): SiteResponsibleContactInfo {
  if (siteOrWarehouseId === 'WH-CS') {
    const csWh = state.warehouses.find((w) => w.id === 'WH-CS');
    const csUser =
      state.users.find((u) => u.id === 'USR-06') ||
      state.users.find((u) => u.role === 'cs' && u.active) ||
      state.users.find((u) => u.primarySiteId === 'WH-CS');
    const okdUser =
      state.users.find((u) => u.id === 'USR-01') ||
      state.users.find((u) => u.role === 'okd' && u.active);
    const skName = csUser?.name || csWh?.managerName || 'Стефан Колев';
    const skPhone = csUser?.phone || '+359 888 300 006';
    const tmName = okdUser?.name || 'Евгени Георгиев';
    const tmPhone = okdUser?.phone || '+359 888 100 001';
    return {
      siteId: 'WH-CS',
      siteCode: 'WH-CS',
      siteName: csWh?.name || 'Централен склад',
      warehouseCode: 'WH-CS',
      storekeeperUser: csUser,
      storekeeperName: skName,
      storekeeperPhone: skPhone,
      technicalManagerUser: okdUser,
      technicalManagerName: tmName,
      technicalManagerPhone: tmPhone,
      storekeeper: {
        userId: csUser?.id,
        name: skName,
        jobTitle: csUser?.jobTitle || 'Началник Централен склад (WH-CS)',
        phone: skPhone,
        email: csUser?.email,
        chipId: csUser?.chipId,
      },
      technicalManager: {
        userId: okdUser?.id,
        name: tmName,
        jobTitle: okdUser?.jobTitle || 'Ръководител отдел ОКД',
        phone: tmPhone,
        email: okdUser?.email,
        chipId: okdUser?.chipId,
      },
    };
  }

  const matchedWh = state.warehouses.find((w) => w.id === siteOrWarehouseId);
  const resolvedSiteId = matchedWh?.siteId || siteOrWarehouseId;
  const site =
    state.sites.find((s) => s.id === resolvedSiteId || s.code === resolvedSiteId) ||
    state.sites[0];
  const siteId = site?.id || resolvedSiteId;
  const siteWh =
    state.warehouses.find((w) => w.siteId === siteId || w.id === site?.warehouseId) || matchedWh;
  const canonSite = CANONICAL_SITE_MASTER_BY_ID[siteId];

  // 1) Look up Storekeeper in state.users by explicit storekeeperUserId, primarySiteId, or assignedSiteIds
  const storekeeperUser =
    (site?.storekeeperUserId
      ? state.users.find((u) => u.id === site.storekeeperUserId)
      : undefined) ||
    (canonSite?.storekeeperUserId
      ? state.users.find((u) => u.id === canonSite.storekeeperUserId)
      : undefined) ||
    state.users.find(
      (u) => u.role === 'storekeeper' && u.primarySiteId === siteId && u.active !== false
    ) ||
    state.users.find(
      (u) =>
        u.role === 'storekeeper' &&
        (u.assignedSiteIds || []).includes(siteId) &&
        u.active !== false
    );

  // 2) Look up Technical Manager in state.users by explicit technicalManagerUserId, primarySiteId, or assignedSiteIds
  const techManagerUser =
    (site?.technicalManagerUserId
      ? state.users.find((u) => u.id === site.technicalManagerUserId)
      : undefined) ||
    (canonSite?.technicalManagerUserId
      ? state.users.find((u) => u.id === canonSite.technicalManagerUserId)
      : undefined) ||
    state.users.find(
      (u) => u.role === 'site_manager' && u.primarySiteId === siteId && u.active !== false
    ) ||
    state.users.find(
      (u) =>
        u.role === 'site_manager' &&
        (u.assignedSiteIds || []).includes(siteId) &&
        u.active !== false
    );

  const skName =
    storekeeperUser?.name ||
    site?.storekeeperName ||
    siteWh?.managerName ||
    canonSite?.storekeeperName ||
    'Радослав Николов';
  const skPhone =
    storekeeperUser?.phone ||
    site?.storekeeperPhone ||
    canonSite?.storekeeperPhone ||
    '+359 888 301 102';
  const tmName =
    techManagerUser?.name ||
    site?.technicalManager ||
    canonSite?.technicalManager ||
    'инж. Петър Димитров';
  const tmPhone =
    techManagerUser?.phone ||
    site?.technicalManagerPhone ||
    canonSite?.technicalManagerPhone ||
    '+359 888 301 101';

  return {
    siteId,
    siteCode: site?.code || canonSite?.code || 'OBJ-001',
    siteName: site?.name || canonSite?.name || 'Златен Век',
    warehouseCode: siteWh?.code || 'WH-001',
    storekeeperUser,
    storekeeperName: skName,
    storekeeperPhone: skPhone,
    technicalManagerUser: techManagerUser,
    technicalManagerName: tmName,
    technicalManagerPhone: tmPhone,
    storekeeper: {
      userId: storekeeperUser?.id || site?.storekeeperUserId || canonSite?.storekeeperUserId,
      name: skName,
      jobTitle:
        storekeeperUser?.jobTitle ||
        `Домакин приобектов склад — ${site?.name || canonSite?.name || ''} (${siteWh?.code || 'WH-001'})`,
      phone: skPhone,
      email: storekeeperUser?.email,
      chipId: storekeeperUser?.chipId,
    },
    technicalManager: {
      userId: techManagerUser?.id || site?.technicalManagerUserId || canonSite?.technicalManagerUserId,
      name: tmName,
      jobTitle:
        techManagerUser?.jobTitle ||
        `Технически ръководител — ${site?.name || canonSite?.name || ''} (${site?.code || 'OBJ-001'})`,
      phone: tmPhone,
      email: techManagerUser?.email,
      chipId: techManagerUser?.chipId,
    },
  };
}

/**
 * Gates / ANPR cameras available per construction site or Central Warehouse (`WH-CS`).
 */
export const ANPR_GATES_BY_SITE: Record<string, string[]> = {
  'SITE-AV01': [
    'Портал 1 - Главна рампа (ул. Сребърна)',
    'Камера 2 - Склад материали WH-001',
    'Бариера Юг - Бетонов подход',
  ],
  'SITE-AV02': [
    'Портал 1 - Главна рампа (ул. Тинтява)',
    'Камера 2 - Приобектов склад WH-002',
    'Портал 2 - Източен подход (Контейнери)',
  ],
  'SITE-AVIGEA': [
    'Портал 1 - Главна рампа (бул. Искърско шосе)',
    'Камера 2 - Приобектов склад WH-003',
    'Бариера Сутерен к. -3.60 м',
  ],
  'SITE-AV03': [
    'Портал 1 - Главна рампа (кв. Витоша)',
    'Камера 2 - Приобектов склад WH-004',
    'Бариера Секция B - Бетонпомпа',
  ],
  'WH-CS': [
    'Портал ЦС - Главен вход/кантар (Враждебна)',
    'Камера Рампа А - Експедиция към обекти',
    'Камера Зона Свободен буфер (WH-BUF)',
  ],
};

/**
 * Checks if a recognized ANPR license plate belongs to a known supplier or company GPS vehicle.
 */
export function resolveKnownVehicleOwner(
  plateRaw: string,
  state?: Pick<ErpStateSnapshot, 'deliveries' | 'concreteBatches' | 'gpsUnits' | 'suppliers'>
): string {
  const norm = (plateRaw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!norm) return '';

  const builtInMap: Record<string, string> = {
    'CB 4821 KP': 'Метал Инвест АД / Вътрешен транспорт Артекс (Товарен камион)',
    'CA 1194 TX': 'Ел-Кабел Трейд ООД / Контейнеровоз',
    'CB 7753 AH': 'Бетон Груп ЕООД (Бетоновоз 9 м³)',
    'CB 4418 KM': 'Собствен автопарк Артекс (Самосвал)',
    'СА 9145 НХ': 'Хидробетон ООД (Бетоновоз 9 м³)',
    'CA 9145 HX': 'Хидробетон ООД (Бетоновоз 9 м³)',
  };
  if (builtInMap[norm]) return builtInMap[norm];

  if (state) {
    const gpsHit = state.gpsUnits.find(
      (g) => g.plateOrCode.trim().toUpperCase().replace(/\s+/g, ' ') === norm
    );
    if (gpsHit) {
      return `${gpsHit.kind} · Водач: ${gpsHit.driver}`;
    }
    const delHit = state.deliveries.find(
      (d) => (d.anprPlate || '').trim().toUpperCase().replace(/\s+/g, ' ') === norm
    );
    if (delHit && delHit.supplierId) {
      const sup = state.suppliers.find((s) => s.id === delHit.supplierId);
      if (sup) return `Познат транспорт на доставчик: ${sup.name}`;
    }
  }
  return 'Външен / Непознат автомобил (изисква проверка от домакина)';
}

/**
 * Built-in 6 construction sections (20 specific checklist items) for OKD Site Inspections ("Ревизии на обекти").
 */
export const OKD_20_POINT_CHECKLIST_SECTIONS: Array<{
  sectionCode: string;
  sectionTitle: string;
  points: Array<{ label: string; defaultSeverity: 'medium' | 'critical' }>;
}> = [
  {
    sectionCode: 'SEC-1',
    sectionTitle: '1. Складиране и съхранение (5 точки)',
    points: [
      {
        label: 'Арматурата е складирана върху подложки (без директен контакт със земя/вода)',
        defaultSeverity: 'medium',
      },
      {
        label: 'Цимент, лепила, гипсокартон и вата са покрити и защитени от влага/дъжд',
        defaultSeverity: 'critical',
      },
      {
        label: 'Кабелните макари и ВиК тръби са в обособена и заключена зона',
        defaultSeverity: 'critical',
      },
      {
        label: 'Налични са етикети по партиди и обекти в приобектовия склад',
        defaultSeverity: 'medium',
      },
      {
        label: 'Свободен буфер / остатъци са отделени и описани',
        defaultSeverity: 'medium',
      },
    ],
  },
  {
    sectionCode: 'SEC-2',
    sectionTitle: '2. Складова дисциплина и документи (4 точки)',
    points: [
      {
        label: 'Всички доставки от деня имат прикачени стокови разписки / кантарни бележки и снимки',
        defaultSeverity: 'critical',
      },
      {
        label: 'Няма разтоварени материали на рампата без въведено приемане в ERP',
        defaultSeverity: 'critical',
      },
      {
        label: 'Сертификатите за качество (бетон / арматура) са прикачени към партидите',
        defaultSeverity: 'critical',
      },
      {
        label: 'Издаването към бригади и подизпълнители се извършва само срещу разписка / чип',
        defaultSeverity: 'critical',
      },
    ],
  },
  {
    sectionCode: 'SEC-3',
    sectionTitle: '3. Техническа документация и КСС (3 точки)',
    points: [
      {
        label: 'На обекта се работи само по текуща ревизия на чертежите (без остарели хартиени копия)',
        defaultSeverity: 'critical',
      },
      {
        label: 'Няма преразход над КСС лимитите без одобрен VIP / анекс',
        defaultSeverity: 'critical',
      },
      {
        label: 'Количествата в Акт 19 отговарят на реално изпълнените СМР на място',
        defaultSeverity: 'critical',
      },
    ],
  },
  {
    sectionCode: 'SEC-4',
    sectionTitle: '4. ДМА, кофраж и механизация (3 точки)',
    points: [
      {
        label: 'Кофражните панели и подпори са почистени, смазани и подредени на палети/стелажи',
        defaultSeverity: 'medium',
      },
      {
        label: 'Наличните машини и инструменти отговарят на зачислените в ERP по QR / NFC',
        defaultSeverity: 'critical',
      },
      {
        label: 'Няма неизползвана механизация под наем в престой на обекта',
        defaultSeverity: 'medium',
      },
    ],
  },
  {
    sectionCode: 'SEC-5',
    sectionTitle: '5. Периметър, достъп и отпадъци (2 точки)',
    points: [
      {
        label: 'Порталът, оградата и ANPR камерите функционират с чиста видимост',
        defaultSeverity: 'critical',
      },
      {
        label: 'Контейнерите за скрап и строителен отпадък се извозват само с кантарна бележка и снимка',
        defaultSeverity: 'critical',
      },
    ],
  },
  {
    sectionCode: 'SEC-6',
    sectionTitle: '6. ЗБУТ и организация (3 точки)',
    points: [
      {
        label: 'Персоналът и подизпълнителите са с ЛПС (каски, жилетки, обувки) и активни чипове',
        defaultSeverity: 'critical',
      },
      {
        label: 'Обезопасени са всички технологични отвори, асансьорни шахти и конзоли',
        defaultSeverity: 'critical',
      },
      {
        label: 'Проходите, рампите и евакуационните пътища са чисти и проходими',
        defaultSeverity: 'medium',
      },
    ],
  },
];

/**
 * Builds the initial 20-point OKD inspection checklist items with pre-filled site responsible contact.
 */
export function buildInitialOkd20PointChecklist(
  optsOrSiteId?:
    | {
        responsibleName?: string;
        responsibleUserId?: string;
        responsiblePhone?: string;
        defaultDeadline?: string;
      }
    | string,
  optionalState?: Pick<ErpStateSnapshot, 'sites' | 'warehouses' | 'users'>
): ErpInspectionItem[] {
  let opts: {
    responsibleName?: string;
    responsibleUserId?: string;
    responsiblePhone?: string;
    defaultDeadline?: string;
  } = {};
  if (typeof optsOrSiteId === 'string') {
    if (optionalState) {
      const contacts = resolveSiteResponsibleContacts(optionalState, optsOrSiteId);
      opts = {
        responsibleName: contacts.technicalManagerName,
        responsibleUserId: contacts.technicalManager.userId,
        responsiblePhone: contacts.technicalManagerPhone,
      };
    }
  } else if (optsOrSiteId) {
    opts = optsOrSiteId;
  }
  const deadline = opts.defaultDeadline || '2026-11-28';
  const items: ErpInspectionItem[] = [];
  let idx = 1;
  for (const sec of OKD_20_POINT_CHECKLIST_SECTIONS) {
    for (const pt of sec.points) {
      items.push({
        id: `CHK-${String(idx).padStart(2, '0')}`,
        itemId: `CHK-${String(idx).padStart(2, '0')}`,
        sectionCode: sec.sectionCode,
        sectionTitle: sec.sectionTitle,
        section: sec.sectionTitle,
        label: pt.label,
        result: 'ok',
        checkState: 'ok',
        passed: true,
        severity: pt.defaultSeverity,
        responsibleName: opts.responsibleName || '',
        responsibleUserId: opts.responsibleUserId,
        responsiblePhone: opts.responsiblePhone,
        deadline,
        deadlineDate: deadline,
        dueDate: deadline,
        prescriptionStatus: 'open',
      });
      idx += 1;
    }
  }
  return items;
}

/**
 * Форматира ISO дата/час ("2026-11-13T09:42:00Z" или "2026-11-13") до чист български вид:
 * "13.11.2026 · 09:42 ч." (0 сурови ISO T...Z низове).
 */
export function formatBgTimestamp(iso?: string): string {
  const s = (iso || '').trim();
  if (!s) return '—';
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
  if (m) {
    const [, yyyy, mm, dd, hh, min] = m;
    return hh && min ? `${dd}.${mm}.${yyyy} · ${hh}:${min} ч.` : `${dd}.${mm}.${yyyy}`;
  }
  return s;
}

/**
 * Превежда техническите кодове на портални зони до чист български език (0 "unloading_ramp").
 */
export function formatDirectionZoneBg(zone?: string): string {
  const z = (zone || '').trim();
  if (!z || z === 'entry') return 'Вход';
  if (z === 'exit') return 'Изход';
  if (z === 'unloading_ramp') return 'Рампа за разтоварване';
  return z
    .replace(/\bunloading_ramp\b/gi, 'Рампа за разтоварване')
    .replace(/\bentry\b/gi, 'Вход')
    .replace(/\bexit\b/gi, 'Изход');
}

/**
 * Премахва латински мерки, кодове и технически чуждици от текстове на събития и аларми.
 */
export function sanitizeAlarmTextBg(text?: string): string {
  if (!text) return '';
  return text
    .replace(/\bKSS\s+Baseline\s+v(\d+)\b/gi, 'КСС Базова версия $1')
    .replace(/\bBaseline\s+v(\d+)\b/gi, 'Базова версия $1')
    .replace(/Мапнати\s*:/gi, 'Свързани позиции:')
    .replace(/\bмапнати\b/gi, 'свързани')
    .replace(/\b3-Way\s*Match\b/gi, 'Тройна сверка')
    .replace(/\b3-Way\b/gi, 'Тройна сверка')
    .replace(/\s*\(ANPR\)/gi, '')
    .replace(/\bANPR\s+детекцията\b/gi, 'детекцията от камерата')
    .replace(/\bANPR\s+аларма\b/gi, 'Портална аларма')
    .replace(/\bANPR\s+събитие(то)?\b/gi, 'Камерно събитие$1')
    .replace(/\bANPR\s+Вход\b/gi, 'Портален вход')
    .replace(/\bANPR\b/g, 'Камера / Периметър')
    .replace(/\bunloading_ramp\b/gi, 'Рампа за разтоварване')
    .replace(/\bSOFT\s*\/\s*HARD\b/gi, 'Мек / Твърд')
    .replace(/\(SOFT\)/gi, '(Мек)')
    .replace(/\(HARD\)/gi, '(Твърд)')
    .replace(/\bDEL-(\d+)\b/g, 'ДОС-$1')
    .replace(/\b(\d+)\.(\d+)\s*(?:t|т)(?![\p{L}])/giu, '$1,$2 т')
    .replace(/\b(\d+(?:,\d+)?)\s*t(?![\p{L}])/giu, '$1 т')
    .replace(/\b(\d+(?:[.,]\d+)?)\s*m3(?![\p{L}\p{N}])/giu, (_, num: string) => `${num.replace('.', ',')} м³`);
}

export function formatDeliveryCodeBg(
  deliveryIdOrCode: string | undefined,
  deliveries: Pick<ErpDelivery, 'id' | 'code'>[] = []
): string {
  if (!deliveryIdOrCode) return '';
  const found = deliveries.find(
    (d) => d.id === deliveryIdOrCode || d.code === deliveryIdOrCode
  );
  if (found?.code) return sanitizeAlarmTextBg(found.code);
  return deliveryIdOrCode.replace(/^DEL-/, 'ДОС-');
}

/**
 * Гарантира 100% синхронизирани структурирани полета в ErpCameraEvent
 * за таблицата „Периметър и камери“ и „Картон на Камера / Портал събитие“
 * без НИКАКВО противоречие между документ и поръчка!
 */
export function normalizeCameraEventStructured(
  rawCam: ErpCameraEvent,
  orders: ErpOrder[] = [],
  deliveries: ErpDelivery[] = []
): ErpCameraEvent {
  const cleanTitle = sanitizeAlarmTextBg(rawCam.eventTitle || 'Портално събитие');
  const cleanGate = sanitizeAlarmTextBg(rawCam.gate || 'Портал 01');
  const cleanLoad = sanitizeAlarmTextBg(rawCam.recognizedLoad || 'Строителен транспорт');

  const directionZone =
    rawCam.directionZone ??
    (rawCam.id === 'CAM-02' ? 'exit' : rawCam.id === 'CAM-01' ? 'unloading_ramp' : 'entry');

  // Resolve real order by id OR code; for CAM-01 link to canonical ORD-01 (ПОР-2026-0301) ONLY when hasDocument !== false
  const explicitNoDoc =
    rawCam.mismatchType === 'no_document' ||
    rawCam.eventType === 'unloading_no_doc' ||
    (rawCam.hasDocument === false && !rawCam.orderId);

  let resolvedOrd: ErpOrder | undefined;
  if (!explicitNoDoc) {
    const candidateOrdRef =
      rawCam.orderId && rawCam.orderId !== 'NONE'
        ? rawCam.orderId
        : rawCam.id === 'CAM-01'
          ? 'ORD-01'
          : undefined;
    if (candidateOrdRef) {
      resolvedOrd = orders.find(
        (o) =>
          o.id === candidateOrdRef ||
          o.code === candidateOrdRef ||
          (candidateOrdRef === 'ORD-2026-301' && (o.id === 'ORD-01' || o.code === 'ПОР-2026-0301'))
      );
    }
  }

  const effectiveOrderId = explicitNoDoc ? undefined : resolvedOrd?.id || (rawCam.orderId !== 'NONE' ? rawCam.orderId : undefined);
  const effectiveHasDocument = explicitNoDoc
    ? false
    : Boolean(resolvedOrd || rawCam.deliveryId || rawCam.hasDocument !== false);

  const deliveryLabel = formatDeliveryCodeBg(rawCam.deliveryId, deliveries);
  const ordItemSummary = resolvedOrd?.items?.length
    ? resolvedOrd.items
        .map((it) => `${String(it.qtyOrdered).replace('.', ',')} ${it.unit} ${it.materialName}`)
        .join('; ')
    : '';

  let mismatchType: CameraMismatchType = rawCam.mismatchType || 'none';
  if (rawCam.status === 'mismatch') {
    if (rawCam.mismatchType && rawCam.mismatchType !== 'none') {
      mismatchType = rawCam.mismatchType;
    } else if (rawCam.eventType === 'after_hours_entry') {
      mismatchType = 'after_hours';
    } else if (rawCam.eventType === 'load_mismatch' || rawCam.eventType === 'cargo_mismatch') {
      mismatchType = 'material_mismatch';
    } else if (!effectiveHasDocument || rawCam.eventType === 'unloading_no_doc') {
      mismatchType = 'no_document';
    } else {
      mismatchType = 'quantity_mismatch';
    }
  } else {
    mismatchType = 'none';
  }

  const expectedSummary =
    rawCam.expectedSummary
      ? sanitizeAlarmTextBg(rawCam.expectedSummary)
      : mismatchType === 'no_document' || !effectiveHasDocument
        ? 'Няма активна поръчка / стокова разписка за този курс'
        : resolvedOrd
          ? `По поръчка ${resolvedOrd.code}${ordItemSummary ? `: ${sanitizeAlarmTextBg(ordItemSummary)}` : ''}`
          : deliveryLabel
            ? `По стокова разписка / доставка ${deliveryLabel}`
            : 'Оторизиран курс по дневен график на обекта';

  const detectedSummary = rawCam.detectedSummary
    ? sanitizeAlarmTextBg(rawCam.detectedSummary)
    : `Засечено на ${cleanGate} (${formatDirectionZoneBg(directionZone).toLowerCase()}): ${cleanLoad} (МПС ${rawCam.plate})`;

  const deviationSummary = rawCam.deviationSummary
    ? sanitizeAlarmTextBg(rawCam.deviationSummary)
    : rawCam.status === 'mismatch'
      ? mismatchType === 'no_document'
        ? 'Неоторизирано разтоварване без отворена поръчка или документ в ERP'
        : mismatchType === 'after_hours'
          ? 'Влизане на МПС извън разрешеното работно време на обекта'
          : mismatchType === 'material_mismatch'
            ? sanitizeAlarmTextBg(rawCam.notes || 'Разминаване във вида на доставения товар спрямо поръчката')
            : sanitizeAlarmTextBg(rawCam.notes || 'Отклонение в доставеното количество спрямо поръчаното по документ')
      : rawCam.status === 'awaiting_video'
        ? 'Очаква потвърждение от видео преглед / домакин на рампата'
        : 'Пълно съответствие между кантар / портал и документ';

  return {
    ...rawCam,
    eventTitle: cleanTitle,
    gate: cleanGate,
    directionZone,
    recognizedLoad: cleanLoad,
    orderId: effectiveOrderId,
    hasDocument: effectiveHasDocument,
    mismatchType,
    expectedSummary,
    detectedSummary,
    deviationSummary,
    notes: rawCam.notes ? sanitizeAlarmTextBg(rawCam.notes) : undefined,
  };
}

export type ApprovalEntityKind = 'storno' | 'invoice' | 'claim' | 'act19' | 'vip';

export function buildCanonicalClaimAlarmDesc(
  claim: ErpClaim,
  ctx: {
    sites: ErpSite[];
    suppliers: ErpSupplier[];
    subcontractors: ErpSubcontractor[];
    materials: ErpMaterial[];
    deliveries: ErpDelivery[];
  }
): { title: string; desc: string } {
  const site = ctx.sites.find((s) => s.id === claim.siteId);
  const deliv = claim.deliveryId ? ctx.deliveries.find((d) => d.id === claim.deliveryId) : undefined;
  const supId = claim.supplierId || deliv?.supplierId;
  const sup = supId ? ctx.suppliers.find((s) => s.id === supId) : undefined;
  const sub = claim.subcontractorId
    ? ctx.subcontractors.find((s) => s.id === claim.subcontractorId)
    : undefined;
  const matId = claim.materialId || claim.items?.[0]?.materialId;
  const mat = matId ? ctx.materials.find((m) => m.id === matId) : undefined;
  const counterparty = sup?.name || sub?.name || 'По обект';
  const siteLabel = site ? site.name.split('·')[0].trim() : claim.siteId;
  const delivPart = deliv ? ` · ${formatDeliveryCodeBg(deliv.code)}` : '';
  const matPart = mat ? ` · ${mat.name}` : '';
  const amtFmt = `€ ${Number(claim.amountEur || 0).toLocaleString('bg-BG')}`;
  const holdPart = claim.holdPayment ? `задържано плащане ${amtFmt}` : amtFmt;
  return {
    title: `Рекламация ${claim.code} очаква одобрение`,
    desc: sanitizeAlarmTextBg(
      `${siteLabel} · ${counterparty}${delivPart}${matPart} · ${claim.reason} · ${holdPart}`
    ),
  };
}

export function buildCanonicalInvoiceMismatchAlarmDesc(
  inv: ErpInvoice,
  ctx: { sites: ErpSite[]; suppliers: ErpSupplier[] }
): { title: string; desc: string } {
  const siteId = inv.siteAllocations?.[0]?.siteId;
  const site = siteId ? ctx.sites.find((s) => s.id === siteId) : undefined;
  const sup = ctx.suppliers.find((s) => s.id === inv.supplierId);
  const siteLabel = site ? site.name.split('·')[0].trim() : 'Централен обхват';
  const supLabel = sup?.name || inv.supplierId;
  const variance = Math.abs(Number(inv.threeWayMatch.varianceEur || 0));
  return {
    title: `Задържана фактура ${inv.number} (Тройна сверка)`,
    desc: sanitizeAlarmTextBg(
      `${siteLabel} · ${supLabel} · отклонение € ${variance.toLocaleString('bg-BG')} — ${inv.threeWayMatch.notes}`
    ),
  };
}

export function buildCanonicalAct19AlarmDesc(
  act: ErpAct19,
  ctx: { sites: ErpSite[]; subcontractors: ErpSubcontractor[] }
): { title: string; desc: string } {
  const site = ctx.sites.find((s) => s.id === act.siteId);
  const sub = ctx.subcontractors.find((s) => s.id === act.subcontractorId);
  const siteLabel = site ? site.name.split('·')[0].trim() : act.siteId;
  const subLabel = sub?.name || act.subcontractorId;
  return {
    title: `Акт 19 · ${act.code} е готов за одобрение`,
    desc: sanitizeAlarmTextBg(
      `${siteLabel} · ${subLabel} · нето за плащане € ${Number(act.netPayableEur || 0).toLocaleString('bg-BG')}`
    ),
  };
}

export function buildCanonicalVipAlarmDesc(
  vip: ErpVipChange,
  ctx: { sites: ErpSite[] }
): { title: string; desc: string } {
  const site = ctx.sites.find((s) => s.id === vip.siteId);
  const siteLabel = site ? site.name.split('·')[0].trim() : vip.siteId;
  return {
    title: `VIP промяна ${vip.code} очаква одобрение`,
    desc: sanitizeAlarmTextBg(
      `${siteLabel} · ${vip.propertyUnit} (${vip.clientName}) · делта € ${Number(vip.costDeltaEur || 0).toLocaleString('bg-BG')}`
    ),
  };
}

export function buildCanonicalStornoAlarmDesc(
  mov: ErpStockMovement,
  ctx: { sites: ErpSite[]; materials: ErpMaterial[] }
): { title: string; desc: string } {
  const site = mov.siteId ? ctx.sites.find((s) => s.id === mov.siteId) : undefined;
  const mat = ctx.materials.find((m) => m.id === mov.materialId);
  const siteLabel = site ? site.name.split('·')[0].trim() : 'Централен склад';
  const ref = mov.referenceDoc || mov.id;
  return {
    title: `Чакащо 2-степенно сторно ${ref} за одобрение`,
    desc: sanitizeAlarmTextBg(
      `${siteLabel} · ${mat?.name || mov.materialId} · заявено от ${mov.actorName} — ${mov.reason}`
    ),
  };
}

/**
 * Unifies internal claim fields (such as РК-2026-320 where reason was edited to "мокра вата"
 * while materialId/deliveryId pointed to rebar ДОС-2594) so claim & alarm never contradict.
 */
export function normalizeClaimConsistency(
  claim: ErpClaim,
  materials: ErpMaterial[],
  deliveries: ErpDelivery[]
): ErpClaim {
  const reasonLower = (claim.reason || '').toLowerCase();
  const mentionsWool = /вата|изолац|пакет/i.test(reasonLower);
  const currentMat = claim.materialId ? materials.find((m) => m.id === claim.materialId) : undefined;
  const isRebarMismatch =
    mentionsWool &&
    (!currentMat || currentMat.category === 'rebar' || /арматур/i.test(currentMat.name));

  if (!isRebarMismatch && claim.code !== 'РК-2026-320') {
    return claim;
  }

  if (mentionsWool) {
    const woolMat = materials.find((m) => m.id === 'MAT-06') || currentMat;
    const linkedDeliv = claim.deliveryId
      ? deliveries.find((d) => d.id === claim.deliveryId)
      : undefined;
    const delivIsRebar =
      linkedDeliv &&
      (linkedDeliv.materialId === 'MAT-01' ||
        linkedDeliv.materialId === 'MAT-02' ||
        linkedDeliv.items?.some((it) => /арматур/i.test(it.materialName)));
    const nextMaterialId = woolMat?.id || claim.materialId;
    const unitPrice = woolMat?.unitPriceEur || 19.5;
    const computedQty =
      claim.amountEur > 0 && unitPrice > 0
        ? Math.max(1, Math.round((claim.amountEur / unitPrice) * 100) / 100)
        : claim.qty || 1;
    const nextItems =
      claim.items && claim.items.length > 0 && woolMat
        ? [
            {
              ...claim.items[0],
              materialId: woolMat.id,
              code: woolMat.code,
              materialName: woolMat.name,
              unit: woolMat.unit,
              qtyClaimed: computedQty,
              unitPriceEur: unitPrice,
              lineTotalEur: claim.amountEur,
              reason: claim.reason,
            },
          ]
        : claim.items;
    return {
      ...claim,
      materialId: nextMaterialId,
      qty: computedQty,
      deliveryId: delivIsRebar ? undefined : claim.deliveryId,
      supplierId: claim.supplierId || (delivIsRebar ? 'SUP-04' : linkedDeliv?.supplierId),
      items: nextItems,
    };
  }

  return claim;
}

/**
 * Categorizes KSS baseline / revision notifications into `kss_revision` (info tone when 0 unmapped)
 * and keeps all active approval-linked notifications 100% text-synchronized with their live entities.
 */
export function synchronizeApprovalAlarmsSnapshot(
  params: {
    notifications: ErpNotification[];
    invoices: ErpInvoice[];
    claims: ErpClaim[];
    act19List: ErpAct19[];
    vipChanges: ErpVipChange[];
    stockMovements: ErpStockMovement[];
    sites: ErpSite[];
    suppliers: ErpSupplier[];
    subcontractors: ErpSubcontractor[];
    materials: ErpMaterial[];
    deliveries: ErpDelivery[];
  },
  backfillMissingAndCloseOrphans: boolean
): ErpNotification[] {
  const {
    invoices,
    claims,
    act19List,
    vipChanges,
    stockMovements,
    sites,
    suppliers,
    subcontractors,
    materials,
    deliveries,
  } = params;

  const pendingInvoices = new Map(
    invoices
      .filter(
        (i) =>
          !i.archived &&
          i.threeWayMatch.status === 'mismatch_hold' &&
          i.approvalStatus !== 'rejected'
      )
      .map((i) => [i.id, i])
  );
  const pendingClaims = new Map(
    claims.filter((c) => c.status === 'pending').map((c) => [c.id, c])
  );
  const pendingActs = new Map(
    act19List.filter((a) => a.status === 'for_approval').map((a) => [a.id, a])
  );
  const pendingVips = new Map(
    vipChanges.filter((v) => v.status === 'for_approval').map((v) => [v.id, v])
  );
  const pendingStornos = new Map(
    stockMovements
      .filter((m) => m.type === 'storno' && m.stornoStatus === 'pending_approval')
      .map((m) => [m.id, m])
  );

  const coveredKeys = new Set<string>();
  const updated: ErpNotification[] = params.notifications.map((rawN) => {
    let n = { ...rawN };

    // Part 3: KSS Baseline / Revision categorization & info tone when there is no unmapped violation
    if (
      n.entityType === 'kss_revision' ||
      /^ксс\s+(базова\s+версия|актуална\s+ревизия)/i.test(n.title.trim())
    ) {
      const hasUnmappedViolation = /(?:чакащи\s+свързване|несвързани|unmapped)\s*:\s*[1-9]/i.test(
        n.desc
      );
      n = {
        ...n,
        entityType: 'kss_revision',
        module: 12,
        tone: hasUnmappedViolation ? n.tone : 'blue',
      };
    }

    // Re-bind legacy notifications that mention a claim/invoice/act code in title without entityId
    if (!n.entityId) {
      const matchedClaim = claims.find((c) => c.code && n.title.includes(c.code));
      if (matchedClaim) {
        n = { ...n, entityType: 'claim', entityId: matchedClaim.id };
      } else {
        const matchedInv = invoices.find((inv) => inv.number && n.title.includes(inv.number));
        if (matchedInv) {
          n = { ...n, entityType: 'invoice', entityId: matchedInv.id };
        } else {
          const matchedAct = act19List.find((a) => a.code && n.title.includes(a.code));
          if (matchedAct) {
            n = { ...n, entityType: 'act19', entityId: matchedAct.id };
          }
        }
      }
    }

    if (n.entityType === 'claim' && n.entityId) {
      const clm = pendingClaims.get(n.entityId);
      if (clm) {
        coveredKeys.add(`claim::${clm.id}`);
        const canon = buildCanonicalClaimAlarmDesc(clm, {
          sites,
          suppliers,
          subcontractors,
          materials,
          deliveries,
        });
        return {
          ...n,
          siteId: clm.siteId || n.siteId,
          title: canon.title,
          desc: canon.desc,
        };
      }
      const closedClm = claims.find((c) => c.id === n.entityId);
      if (
        !n.resolved &&
        (backfillMissingAndCloseOrphans || (closedClm && closedClm.status !== 'pending'))
      ) {
        return {
          ...n,
          read: true,
          resolved: true,
          resolvedAt: closedClm?.resolvedAt || n.resolvedAt || '2026-11-15T10:00:00Z',
          resolvedBy: closedClm?.resolvedBy || n.resolvedBy || 'Система (Одобрения)',
          resolutionNote:
            n.resolutionNote ||
            (closedClm?.status === 'rejected'
              ? `Отхвърлена рекламация: ${closedClm.rejectedReason || ''}`.trim()
              : `Приключена със статуса на рекламация ${closedClm?.code || n.entityId}`),
        };
      }
    } else if (n.entityType === 'invoice' && n.entityId) {
      if (/аларма\s+3\.6|договорен/i.test(n.title)) {
        return n;
      }
      const inv = pendingInvoices.get(n.entityId);
      if (inv) {
        if (coveredKeys.has(`invoice::${inv.id}`)) {
          return n;
        }
        coveredKeys.add(`invoice::${inv.id}`);
        const canon = buildCanonicalInvoiceMismatchAlarmDesc(inv, { sites, suppliers });
        return {
          ...n,
          siteId: inv.siteAllocations?.[0]?.siteId || n.siteId,
          title: canon.title,
          desc: canon.desc,
        };
      }
      const existingInv = invoices.find((i) => i.id === n.entityId);
      const isMismatchAlarm = /задържан|тройн|разминаван|отклонени|сверк/i.test(
        `${n.title} ${n.desc}`
      );
      if (
        !n.resolved &&
        isMismatchAlarm &&
        (backfillMissingAndCloseOrphans ||
          (existingInv &&
            (existingInv.threeWayMatch.status !== 'mismatch_hold' ||
              existingInv.approvalStatus === 'rejected' ||
              Boolean(existingInv.archived))))
      ) {
        return {
          ...n,
          read: true,
          resolved: true,
          resolvedAt: existingInv?.approvedAt || existingInv?.rejectedAt || '2026-11-15T10:00:00Z',
          resolvedBy: existingInv?.approvedBy || existingInv?.rejectedBy || 'Система (Одобрения)',
          resolutionNote:
            n.resolutionNote ||
            existingInv?.approvalComment ||
            existingInv?.rejectedReason ||
            `Синхронизирано с решение по фактура ${existingInv?.number || n.entityId}`,
        };
      }
    } else if (n.entityType === 'act19' && n.entityId) {
      const act = pendingActs.get(n.entityId);
      if (act) {
        coveredKeys.add(`act19::${act.id}`);
        const canon = buildCanonicalAct19AlarmDesc(act, { sites, subcontractors });
        return {
          ...n,
          siteId: act.siteId || n.siteId,
          title: canon.title,
          desc: canon.desc,
        };
      }
      const existingAct = act19List.find((a) => a.id === n.entityId);
      const isApprovalActAlarm = /одобрени|готов/i.test(`${n.title} ${n.desc}`);
      if (
        !n.resolved &&
        isApprovalActAlarm &&
        (backfillMissingAndCloseOrphans ||
          (existingAct && existingAct.status !== 'for_approval'))
      ) {
        return {
          ...n,
          read: true,
          resolved: true,
          resolvedAt: existingAct?.approvedAt || existingAct?.rejectedAt || '2026-11-15T10:00:00Z',
          resolvedBy: existingAct?.approvedBy || existingAct?.rejectedBy || 'Система (Одобрения)',
          resolutionNote:
            n.resolutionNote ||
            existingAct?.rejectedReason ||
            `Приключено с решение по ${existingAct?.code || n.entityId}`,
        };
      }
    } else if (n.entityType === 'vip' && n.entityId) {
      const vip = pendingVips.get(n.entityId);
      if (vip) {
        coveredKeys.add(`vip::${vip.id}`);
        const canon = buildCanonicalVipAlarmDesc(vip, { sites });
        return {
          ...n,
          siteId: vip.siteId || n.siteId,
          title: canon.title,
          desc: canon.desc,
        };
      }
      const existingVip = vipChanges.find((v) => v.id === n.entityId);
      if (
        !n.resolved &&
        (backfillMissingAndCloseOrphans ||
          (existingVip && existingVip.status !== 'for_approval'))
      ) {
        return {
          ...n,
          read: true,
          resolved: true,
          resolvedAt: existingVip?.approvedAt || existingVip?.rejectedAt || '2026-11-15T10:00:00Z',
          resolvedBy: existingVip?.approvedBy || existingVip?.rejectedBy || 'Система (Одобрения)',
          resolutionNote:
            n.resolutionNote ||
            existingVip?.rejectedReason ||
            `Приключено с решение по ${existingVip?.code || n.entityId}`,
        };
      }
    } else if (n.entityType === 'movement' && n.entityId) {
      const stn = pendingStornos.get(n.entityId);
      if (stn) {
        coveredKeys.add(`movement::${stn.id}`);
        const canon = buildCanonicalStornoAlarmDesc(stn, { sites, materials });
        return {
          ...n,
          siteId: stn.siteId || n.siteId,
          title: canon.title,
          desc: canon.desc,
        };
      }
      const existingMov = stockMovements.find((m) => m.id === n.entityId);
      if (
        !n.resolved &&
        (backfillMissingAndCloseOrphans ||
          (existingMov && existingMov.stornoStatus !== 'pending_approval'))
      ) {
        return {
          ...n,
          read: true,
          resolved: true,
          resolvedAt: existingMov?.stornoApprovedAt || '2026-11-15T10:00:00Z',
          resolvedBy: existingMov?.stornoApprovedBy || 'Система (Одобрения)',
          resolutionNote:
            n.resolutionNote || `Приключено 2-степенно сторно (${existingMov?.referenceDoc || n.entityId})`,
        };
      }
    }

    return n;
  });

  if (backfillMissingAndCloseOrphans) {
    for (const inv of pendingInvoices.values()) {
      if (!coveredKeys.has(`invoice::${inv.id}`)) {
        const canon = buildCanonicalInvoiceMismatchAlarmDesc(inv, { sites, suppliers });
        updated.unshift({
          id: `NTF-INV-${inv.id.replace(/[^A-Z0-9-]/gi, '')}`,
          icon: 'alert',
          tone: 'red',
          severity: 'critical',
          title: canon.title,
          desc: canon.desc,
          timeLabel: inv.issuedAt || 'Сега',
          module: 2,
          siteId: inv.siteAllocations?.[0]?.siteId,
          entityType: 'invoice',
          entityId: inv.id,
          ownerName: 'Елена Димитрова',
          ownerRole: 'okd',
          deadlineAt: '2026-11-18',
          read: false,
          resolved: false,
          createdAt: `${inv.issuedAt || '2026-11-15'}T09:30:00Z`,
        });
      }
    }
    for (const clm of pendingClaims.values()) {
      if (!coveredKeys.has(`claim::${clm.id}`)) {
        const canon = buildCanonicalClaimAlarmDesc(clm, {
          sites,
          suppliers,
          subcontractors,
          materials,
          deliveries,
        });
        updated.unshift({
          id: `NTF-CLM-${clm.id.replace(/[^A-Z0-9-]/gi, '')}`,
          icon: 'alert',
          tone: 'amber',
          severity: 'high',
          title: canon.title,
          desc: canon.desc,
          timeLabel: 'Сега',
          module: 1,
          siteId: clm.siteId,
          entityType: 'claim',
          entityId: clm.id,
          ownerName: 'Мартин Киров',
          ownerRole: 'okd',
          deadlineAt: '2026-11-18',
          read: false,
          resolved: false,
          createdAt: clm.createdAt || '2026-11-13T09:00:00Z',
        });
      }
    }
    for (const act of pendingActs.values()) {
      if (!coveredKeys.has(`act19::${act.id}`)) {
        const canon = buildCanonicalAct19AlarmDesc(act, { sites, subcontractors });
        updated.unshift({
          id: `NTF-ACT-${act.id.replace(/[^A-Z0-9-]/gi, '')}`,
          icon: 'doc',
          tone: 'amber',
          severity: 'high',
          title: canon.title,
          desc: canon.desc,
          timeLabel: '09:15',
          module: 8,
          siteId: act.siteId,
          entityType: 'act19',
          entityId: act.id,
          ownerName: 'инж. Ивайло Георгиев',
          ownerRole: 'okd',
          deadlineAt: '2026-11-18',
          read: false,
          resolved: false,
          createdAt: act.createdAt || '2026-11-12T14:00:00Z',
        });
      }
    }
    for (const vip of pendingVips.values()) {
      if (!coveredKeys.has(`vip::${vip.id}`)) {
        const canon = buildCanonicalVipAlarmDesc(vip, { sites });
        updated.unshift({
          id: `NTF-VIP-${vip.id.replace(/[^A-Z0-9-]/gi, '')}`,
          icon: 'doc',
          tone: 'amber',
          severity: 'high',
          title: canon.title,
          desc: canon.desc,
          timeLabel: '11:30',
          module: 9,
          siteId: vip.siteId,
          entityType: 'vip',
          entityId: vip.id,
          ownerName: 'инж. Тодор Тодоров',
          ownerRole: 'okd',
          deadlineAt: '2026-11-18',
          read: false,
          resolved: false,
          createdAt: vip.createdAt || '2026-11-12T11:30:00Z',
        });
      }
    }
    for (const stn of pendingStornos.values()) {
      if (!coveredKeys.has(`movement::${stn.id}`)) {
        const canon = buildCanonicalStornoAlarmDesc(stn, { sites, materials });
        updated.unshift({
          id: `NTF-STN-${stn.id.replace(/[^A-Z0-9-]/gi, '')}`,
          icon: 'alert',
          tone: 'amber',
          severity: 'high',
          title: canon.title,
          desc: canon.desc,
          timeLabel: 'Сега',
          module: 1,
          siteId: stn.siteId,
          entityType: 'movement',
          entityId: stn.id,
          ownerName: 'Евгени Георгиев',
          ownerRole: 'okd',
          deadlineAt: '2026-11-18',
          read: false,
          resolved: false,
          createdAt: stn.createdAt || '2026-11-13T10:00:00Z',
        });
      }
    }
  }

  return updated;
}
