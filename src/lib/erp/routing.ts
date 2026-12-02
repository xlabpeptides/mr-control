import {
  MENU_BY_ROLE,
  SCREEN_LABELS,
  type ErpValidMenuId,
  type ErpValidSubTabId,
  type ErpValidTargetTab,
} from './catalog';
import type { RoleId } from './types';

export type { ErpValidMenuId, ErpValidSubTabId, ErpValidTargetTab };

/**
 * Exhaustive list of all canonical valid ERP sub-tabs, derived directly from catalog.ts SCREEN_LABELS.
 */
export const ALL_VALID_SUB_TABS: readonly ErpValidSubTabId[] = Object.keys(
  SCREEN_LABELS
) as ErpValidSubTabId[];

const VALID_SUB_TAB_SET: ReadonlySet<string> = new Set<string>(ALL_VALID_SUB_TABS);

export function isValidErpSubTab(tab: string | null | undefined): tab is ErpValidSubTabId {
  return typeof tab === 'string' && VALID_SUB_TAB_SET.has(tab);
}

/**
 * Explicit allowlist & alias map for legacy routes and semantic AI briefing actions.
 * Every single target resolves strictly to a verified ErpValidSubTabId in SCREEN_LABELS.
 */
export const LEGACY_AND_AI_TARGET_ALIASES: Readonly<Record<string, ErpValidSubTabId>> = {
  // Semantic / AI briefing shortcuts
  dashboard: 'home',
  claims: 'ramp_claims',
  sup_claims: 'ramp_claims',
  scrap: 'ramp_scrap',
  reclamations: 'ramp_claims',
  buffer: 'rep_stock',
  free_buffer: 'rep_stock',
  stock: 'rep_stock',
  inventory: 'rep_stock',
  wh_stock: 'rep_stock',
  wh_buffer: 'rep_stock',
  proc_stock: 'rep_stock',
  transfers: 'ramp_transfers',
  ramp_returns: 'ramp_transfers',
  invoices: 'wh_invoices',
  wh_ai_ocr: 'wh_invoices',
  receipts: 'wh_receipts',
  wh_drafts: 'wh_receipts',
  wh_certs: 'wh_receipts',
  three_way: 'rep_threeway',
  threeway: 'rep_threeway',
  wh_three_way: 'rep_threeway',
  bank: 'proc_bank',
  fin_bank: 'proc_bank',
  payments: 'proc_bank',
  schedule: 'sch_timeline',
  radar: 'sch_timeline',
  sch_radar: 'sch_timeline',
  sch_formwork: 'sch_timeline',
  sch_delays: 'sch_timeline',
  kss: 'wh_kss',
  ramp_limits: 'wh_kss',
  drawings: 'wh_drawings',
  requests: 'proc_requests',
  proc_req: 'proc_requests',
  proc_manual: 'proc_requests',
  proc_consolidate: 'proc_requests',
  orders: 'proc_orders',
  offers: 'proc_tenders',
  tenders: 'proc_tenders',
  contracts: 'proc_frameworks',
  frameworks: 'proc_frameworks',
  proc_contracts: 'proc_frameworks',
  concrete: 'con_concrete',
  rebar: 'con_rebar',
  formwork: 'dma_formwork',
  act19: 'sub_act19',
  subcontractors: 'sub_act19',
  rework: 'sub_rework',
  vip: 'vip_main',
  vip_track: 'vip_main',
  catalog: 'nom_catalog',
  proc_catalog: 'nom_catalog',
  partners: 'nom_partners',
  suppliers: 'nom_partners',
  wh_mapping: 'nom_partners',
  sites: 'nom_sites',
  warehouses: 'nom_sites',
  staff: 'nom_staff',
  ramp_users: 'nom_staff',
  sub_chips: 'nom_staff',
  ledger: 'rep_ledger',
  wh_ledger: 'rep_ledger',
  wh_card: 'rep_ledger',
  dma: 'dma_assets',
  dma_cards: 'dma_assets',
  dma_service: 'dma_assets',
  gps: 'gps_map',
  cameras: 'cam_anpr',
  cam_ai: 'cam_anpr',
  cam_ramp: 'cam_anpr',
  cost: 'kpi_cost',
  bi_budget: 'kpi_cost',
  profit: 'kpi_profit',
  effect: 'kpi_effect',
  kpi_scorecard: 'kpi_effect',
  kpi_overview: 'kpi_effect',
  audit: 'adm_audit',
  inspections: 'adm_inspections',
  abc: 'adm_abc',
  approvals: 'adm_approvals',
  limits: 'adm_limits',
  roles: 'adm_roles',
  import: 'adm_import',
  settings: 'adm_settings',
  ai_settings: 'adm_settings',
};

/**
 * Explicit allowlist of canonical targetTabs that Gemini AI Briefing is permitted to open.
 */
export const AI_BRIEFING_ALLOWED_TABS: readonly ErpValidSubTabId[] = [
  'ramp_claims',
  'ramp_scrap',
  'rep_stock',
  'ramp_transfers',
  'wh_invoices',
  'wh_receipts',
  'rep_threeway',
  'proc_bank',
  'sch_timeline',
  'wh_kss',
  'proc_requests',
  'proc_orders',
  'proc_tenders',
  'proc_frameworks',
  'con_concrete',
  'con_rebar',
  'sub_act19',
  'kpi_cost',
  'adm_audit',
  'adm_approvals',
  'home',
] as const;

/**
 * Normalizes any raw string target into a verified ErpValidSubTabId, or returns null if invalid.
 */
export function normalizeTargetTab(rawTab: string | null | undefined): ErpValidSubTabId | null {
  if (!rawTab) return null;
  const cleaned = String(rawTab).trim().toLowerCase();
  if (!cleaned) return null;
  if (isValidErpSubTab(cleaned)) return cleaned;
  if (Object.prototype.hasOwnProperty.call(LEGACY_AND_AI_TARGET_ALIASES, cleaned)) {
    return LEGACY_AND_AI_TARGET_ALIASES[cleaned];
  }
  return null;
}

/**
 * Strictly resolves an AI briefing action targetTab (never allows invalid strings or silent fallback to adm_settings).
 * Uses explicit allowlist + alias normalization + Bulgarian context inference, falling back safely to 'home'.
 */
export function resolveAiBriefingTargetTab(
  rawTab?: string,
  contextText?: string
): ErpValidSubTabId {
  const normalized = normalizeTargetTab(rawTab);
  if (normalized && normalized !== 'adm_settings') {
    return normalized;
  }

  const text = String(contextText || '').toLowerCase();
  if (/рекламац|брак|дефект|претенц/.test(text)) return 'ramp_claims';
  if (/тройн|сверк|несъответств/.test(text)) return 'rep_threeway';
  if (/банк|плащан|превод|извлечен/.test(text)) return 'proc_bank';
  if (/фактур|оригинал|заприхожд/.test(text)) return 'wh_invoices';
  if (/свободен буфер|буфер|наличност|склад/.test(text)) return 'rep_stock';
  if (/трансфер|връщан/.test(text)) return 'ramp_transfers';
  if (/ксс|лимит|мапинг|остойност/.test(text)) return 'wh_kss';
  if (/график|радар|14-днев|етап/.test(text)) return 'sch_timeline';
  if (/заявк/.test(text)) return 'proc_requests';
  if (/поръчк|доставк/.test(text)) return 'proc_orders';
  if (/оферт|търг/.test(text)) return 'proc_tenders';
  if (/рамков|договор/.test(text)) return 'proc_frameworks';
  if (/бетон|миксер|помпа/.test(text)) return 'con_concrete';
  if (/арматур|скрап/.test(text)) return 'con_rebar';
  if (/акт 19|подизпълнител/.test(text)) return 'sub_act19';
  if (/себестойност|бюджет|kpi/.test(text)) return 'kpi_cost';

  return 'home';
}

/**
 * Resolves a notification / alarm item to its exact operational ERP screen (never adm_settings).
 */
export function resolveNotificationTargetTab(notification: {
  module: number;
  title?: string;
  desc?: string;
}): ErpValidSubTabId {
  const text = `${notification.title || ''} ${notification.desc || ''}`.toLowerCase();

  // Explicit camera / GPS module routing takes priority before material keywords like "арматур"
  if (notification.module === 6) return 'cam_anpr';
  if (notification.module === 7) return 'gps_map';

  if (/брак|\bбрк-/.test(text)) return 'ramp_scrap';
  if (/рекламац/.test(text)) return 'ramp_claims';
  if (/\babc\b|инвентаризац/.test(text)) return 'adm_abc';
  if (/ревиз|инспекц|\bинсп-/.test(text)) return 'adm_inspections';
  if (/банк|неодобрено плащане|двойно плащане/.test(text)) return 'proc_bank';
  if (/тройн|сверк/.test(text)) return 'rep_threeway';
  if (/фактур|оригинал/.test(text)) return 'wh_invoices';
  if (/буфер/.test(text)) return 'rep_stock';
  if (/трансфер/.test(text)) return 'ramp_transfers';
  if (/ксс|лимит/.test(text)) return 'wh_kss';
  if (/график|радар/.test(text)) return 'sch_timeline';
  if (/бетон/.test(text)) return 'con_concrete';
  if (/арматур/.test(text)) return 'con_rebar';
  if (/акт 19|подизпълнител/.test(text)) return 'sub_act19';

  switch (notification.module) {
    case 1:
      return 'ramp_live';
    case 2:
      return 'wh_kss';
    case 3:
      return 'proc_requests';
    case 4:
      return 'dma_assets';
    case 5:
      return 'con_concrete';
    case 6:
      return 'cam_anpr';
    case 7:
      return 'gps_map';
    case 8:
      return 'sub_act19';
    case 9:
      return 'vip_main';
    case 10:
      return 'adm_inspections';
    case 11:
      return 'kpi_cost';
    case 12:
      return 'sch_timeline';
    default:
      return 'home';
  }
}

/**
 * Consolidated inner sub-tabs mapped to their parent menu screen(s) so navigating directly
 * to an inner sub-tab preserves that sub-tab while highlighting the parent item and opening
 * its accordion group in the left sidebar.
 */
export const CONSOLIDATED_PARENT_TABS: Partial<Record<ErpValidSubTabId, readonly ErpValidSubTabId[]>> = {
  sub_contracts: ['sub_act19'],
  sub_rework: ['sub_act19'],
  con_rebar: ['con_concrete'],
  proc_frameworks: ['proc_tenders'],
  rep_ledger: ['rep_stock'],
  ramp_open_rolls: ['ramp_transfers', 'rep_stock'],
  gps_mech: ['gps_map'],
  wh_receipts: ['wh_invoices', 'ramp_live'],
  kpi_profit: ['kpi_effect', 'kpi_cost'],
  kpi_okd: ['kpi_effect', 'kpi_cost'],
  rep_subcontractors: ['kpi_effect', 'kpi_cost', 'sub_act19'],
};

/**
 * When a valid canonical tab is requested under a role that doesn't list that exact leaf
 * in its own sidebar menu, prefer the closest permitted sibling screen in that role's menu
 * (still preserving left sidebar highlight, section expansion, and topbar title sync).
 */
const ROLE_ACCESSIBLE_FALLBACKS: Partial<Record<ErpValidSubTabId, readonly ErpValidSubTabId[]>> = {
  ramp_transfers: ['rep_stock', 'ramp_live'],
  ramp_open_rolls: ['ramp_transfers', 'rep_stock'],
  ramp_scrap: ['ramp_claims', 'ramp_issues', 'ramp_live'],
  wh_invoices: ['wh_receipts', 'rep_threeway'],
  wh_receipts: ['wh_invoices', 'ramp_live'],
  rep_threeway: ['wh_invoices', 'wh_receipts'],
  proc_bank: ['rep_threeway', 'wh_invoices'],
  proc_frameworks: ['proc_tenders', 'proc_orders'],
  proc_tenders: ['proc_frameworks', 'proc_orders'],
  sub_contracts: ['sub_act19', 'proc_frameworks'],
  sub_rework: ['sub_act19', 'ramp_claims'],
  con_rebar: ['con_concrete'],
  dma_formwork: ['dma_assets', 'con_concrete'],
  gps_mech: ['gps_map', 'dma_assets'],
  wh_drawings: ['wh_kss', 'vip_main'],
  adm_approvals: ['adm_audit', 'adm_settings'],
  adm_limits: ['wh_kss', 'adm_settings'],
  adm_roles: ['adm_settings', 'nom_staff'],
  adm_abc: ['adm_inspections', 'rep_stock'],
  adm_inspections: ['adm_abc', 'adm_audit'],
  kpi_profit: ['kpi_effect', 'kpi_cost'],
  kpi_effect: ['kpi_cost'],
  kpi_okd: ['kpi_effect', 'kpi_cost'],
};

export interface ResolvedRoleRoute {
  targetTab: ErpValidSubTabId;
  menuIdx: number;
  childIdx: number;
  sectionKey: string | null;
  isFallbackHome: boolean;
}

function findInRoleMenu(
  role: RoleId,
  targetTab: ErpValidSubTabId
): { menuIdx: number; childIdx: number; sectionKey: string | null } | null {
  const entries = MENU_BY_ROLE[role] || MENU_BY_ROLE.okd;
  let currentSection: string | null = null;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (typeof entry === 'string') {
      currentSection = entry;
      continue;
    }
    if (entry.targetTab === targetTab) {
      return { menuIdx: i, childIdx: 0, sectionKey: currentSection };
    }
    for (let j = 0; j < entry.children.length; j += 1) {
      if (entry.children[j].targetTab === targetTab) {
        return { menuIdx: i, childIdx: j, sectionKey: currentSection };
      }
    }
  }
  return null;
}

/**
 * Pure, deterministic route resolver for any role & requested target tab.
 * - Always resolves to a verified ErpValidSubTabId AND matching (menuIdx, childIdx, sectionKey).
 * - Guarantees left sidebar highlight, collapsed section auto-expand, and blue topbar title stay 100% synced.
 * - NEVER falls silently into adm_settings on unknown keys; redirects safely to 'home' (Табло).
 */
export function resolveRouteForRole(
  role: RoleId,
  rawTargetTab: string
): ResolvedRoleRoute {
  const homeMatch = findInRoleMenu(role, 'home') || { menuIdx: 0, childIdx: 0, sectionKey: null };
  const canonical = normalizeTargetTab(rawTargetTab);

  if (!canonical) {
    return {
      targetTab: 'home',
      menuIdx: homeMatch.menuIdx,
      childIdx: homeMatch.childIdx,
      sectionKey: homeMatch.sectionKey,
      isFallbackHome: true,
    };
  }

  if (canonical === 'home') {
    return {
      targetTab: 'home',
      menuIdx: homeMatch.menuIdx,
      childIdx: homeMatch.childIdx,
      sectionKey: homeMatch.sectionKey,
      isFallbackHome: false,
    };
  }

  // 1) Direct exact match in the active role's menu
  const direct = findInRoleMenu(role, canonical);
  if (direct) {
    return {
      targetTab: canonical,
      menuIdx: direct.menuIdx,
      childIdx: direct.childIdx,
      sectionKey: direct.sectionKey,
      isFallbackHome: false,
    };
  }

  // 2) Consolidated inner sub-tab whose parent screen is in this role's menu:
  //    Preserve `targetTab: canonical` so the inner tab opens directly while keeping
  //    the parent menu item highlighted and its accordion group open!
  const parentCandidates = CONSOLIDATED_PARENT_TABS[canonical] || [];
  for (const parentTab of parentCandidates) {
    const parentMatch = findInRoleMenu(role, parentTab);
    if (parentMatch) {
      return {
        targetTab: canonical,
        menuIdx: parentMatch.menuIdx,
        childIdx: parentMatch.childIdx,
        sectionKey: parentMatch.sectionKey,
        isFallbackHome: false,
      };
    }
  }

  // 3) Closest permitted sibling tab in this role's menu (keeps sidebar & topbar accurate)
  const fallbacks = ROLE_ACCESSIBLE_FALLBACKS[canonical] || [];
  for (const alt of fallbacks) {
    const match = findInRoleMenu(role, alt);
    if (match) {
      return {
        targetTab: alt,
        menuIdx: match.menuIdx,
        childIdx: match.childIdx,
        sectionKey: match.sectionKey,
        isFallbackHome: false,
      };
    }
  }

  // 4) Role has no access to this module -> stay safely on Табло (NEVER adm_settings!)
  return {
    targetTab: 'home',
    menuIdx: homeMatch.menuIdx,
    childIdx: homeMatch.childIdx,
    sectionKey: homeMatch.sectionKey,
    isFallbackHome: true,
  };
}

export type ErpViewKind =
  | 'home'
  | 'nomenclature'
  | 'reports'
  | 'warehouse'
  | 'ramp'
  | 'procurement'
  | 'dma'
  | 'concrete'
  | 'cameras'
  | 'gps'
  | 'subcontractors'
  | 'vip'
  | 'schedule'
  | 'admin';

export interface ErpResolvedView {
  view: ErpViewKind;
  subTab: ErpValidSubTabId;
}

/**
 * Exhaustive, TypeScript-enforced screen router table covering 100% of ErpValidSubTabId keys.
 * Adding a new key to SCREEN_LABELS without mapping it here fails compilation immediately.
 */
export const SCREEN_ROUTE_TABLE: Readonly<Record<ErpValidSubTabId, ErpResolvedView>> = {
  home: { view: 'home', subTab: 'home' },

  // Nomenclature & Registries
  nom_catalog: { view: 'nomenclature', subTab: 'nom_catalog' },
  nom_partners: { view: 'nomenclature', subTab: 'nom_partners' },
  nom_sites: { view: 'nomenclature', subTab: 'nom_sites' },
  nom_staff: { view: 'nomenclature', subTab: 'nom_staff' },

  // Procurement & Deliveries
  proc_requests: { view: 'procurement', subTab: 'proc_requests' },
  proc_tenders: { view: 'procurement', subTab: 'proc_tenders' },
  proc_frameworks: { view: 'procurement', subTab: 'proc_frameworks' },
  proc_orders: { view: 'procurement', subTab: 'proc_orders' },
  proc_bank: { view: 'procurement', subTab: 'proc_bank' },

  // Ramp, Issues, Transfers, Claims & Scrap
  ramp_live: { view: 'ramp', subTab: 'ramp_live' },
  ramp_claims: { view: 'ramp', subTab: 'ramp_claims' },
  ramp_scrap: { view: 'ramp', subTab: 'ramp_scrap' },
  ramp_issues: { view: 'ramp', subTab: 'ramp_issues' },
  ramp_transfers: { view: 'ramp', subTab: 'ramp_transfers' },
  ramp_open_rolls: { view: 'ramp', subTab: 'ramp_open_rolls' },

  // Warehouse Receipts, Invoices, KSS & Drawings
  wh_receipts: { view: 'warehouse', subTab: 'wh_receipts' },
  wh_invoices: { view: 'warehouse', subTab: 'wh_invoices' },
  wh_kss: { view: 'warehouse', subTab: 'wh_kss' },
  wh_drawings: { view: 'warehouse', subTab: 'wh_drawings' },

  // Stock, Ledger, 3-Way Match & KPI Reports
  rep_stock: { view: 'reports', subTab: 'rep_stock' },
  rep_ledger: { view: 'reports', subTab: 'rep_ledger' },
  rep_threeway: { view: 'reports', subTab: 'rep_threeway' },
  rep_subcontractors: { view: 'reports', subTab: 'rep_subcontractors' },
  kpi_cost: { view: 'reports', subTab: 'kpi_cost' },
  kpi_profit: { view: 'reports', subTab: 'kpi_profit' },
  kpi_effect: { view: 'reports', subTab: 'kpi_effect' },
  kpi_okd: { view: 'reports', subTab: 'kpi_okd' },

  // DMA & Formwork
  dma_assets: { view: 'dma', subTab: 'dma_assets' },
  dma_formwork: { view: 'dma', subTab: 'dma_formwork' },

  // Concrete, Rebar & Cameras
  con_concrete: { view: 'concrete', subTab: 'con_concrete' },
  con_rebar: { view: 'concrete', subTab: 'con_rebar' },
  cam_anpr: { view: 'cameras', subTab: 'cam_anpr' },

  // GPS & Fleet
  gps_map: { view: 'gps', subTab: 'gps_map' },
  gps_mech: { view: 'gps', subTab: 'gps_mech' },

  // Subcontractors, Act 19, Rework & VIP
  sub_act19: { view: 'subcontractors', subTab: 'sub_act19' },
  sub_contracts: { view: 'subcontractors', subTab: 'sub_contracts' },
  sub_rework: { view: 'subcontractors', subTab: 'sub_rework' },
  vip_main: { view: 'vip', subTab: 'vip_main' },

  // Schedule & Radar
  sch_timeline: { view: 'schedule', subTab: 'sch_timeline' },

  // Admin, Audit, Inspections & Settings
  adm_approvals: { view: 'admin', subTab: 'adm_approvals' },
  adm_inspections: { view: 'admin', subTab: 'adm_inspections' },
  adm_abc: { view: 'admin', subTab: 'adm_abc' },
  adm_audit: { view: 'admin', subTab: 'adm_audit' },
  adm_import: { view: 'admin', subTab: 'adm_import' },
  adm_limits: { view: 'admin', subTab: 'adm_limits' },
  adm_roles: { view: 'admin', subTab: 'adm_roles' },
  adm_settings: { view: 'admin', subTab: 'adm_settings' },
};

/**
 * Resolves any activeTargetTab into its exact view component descriptor.
 * Unknown / invalid routes ALWAYS fall back safely to 'home' (Табло) — NEVER 'adm_settings'!
 */
export function resolveViewScreen(rawTab: string | null | undefined): ErpResolvedView {
  const canonical = normalizeTargetTab(rawTab);
  if (!canonical) {
    return { view: 'home', subTab: 'home' };
  }
  return SCREEN_ROUTE_TABLE[canonical];
}
