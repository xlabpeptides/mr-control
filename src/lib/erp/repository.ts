import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { createInitialSpecProgress, ERP_SPEC_ITEMS } from './catalog';
import {
  CANONICAL_EXTRA_SITE_STAFF_USERS,
  CANONICAL_SITE_BY_ID,
  CANONICAL_SITE_MASTER_BY_ID,
  CANONICAL_SUBCONTRACTOR_MASTER_BY_ID,
  CANONICAL_SUBCONTRACTOR_META_BY_ID,
  CANONICAL_SUPPLIER_MASTER_BY_ID,
  CANONICAL_SUPPLIER_META_BY_ID,
  CANONICAL_USER_MASTER_BY_ID,
  CANONICAL_WAREHOUSE_BY_ID,
  DEFAULT_COMPANY_PROFILE,
  DEFAULT_NUMBERING_PREFIXES,
  defaultVatNumberFromEik,
  ERP_SCHEMA_VERSION,
  LEGACY_DMA_CODE_MAP,
  LEGACY_SITE_CODE_MAP,
  LEGACY_WAREHOUSE_CODE_MAP,
  migrateMaterialCode,
  normalizeCameraEventStructured,
  normalizeClaimConsistency,
  replaceLegacySiteText,
  resolveKnownVehicleOwner,
  sanitizeAlarmTextBg,
  synchronizeApprovalAlarmsSnapshot,
} from './codeGenerator';
import { buildDemoSeedState } from './seed';
import { DEFAULT_TAX_REGIMES, normalizeInvoiceVat } from './vatAndBank';
import type {
  ErpAct19,
  ErpAuditLogEntry,
  ErpBankBatch,
  ErpBrigade,
  ErpCameraEvent,
  ErpClaim,
  ErpConcreteBatch,
  ErpContract,
  ErpDelivery,
  ErpDmaAsset,
  ErpDrawingRevision,
  ErpFuelMachineryLog,
  ErpLaborLog,
  ErpGpsUnit,
  ErpInspection,
  ErpInventoryBalance,
  ErpInvoice,
  ErpIssueDocument,
  ErpKssLimit,
  ErpKssMappingRule,
  ErpKssRevision,
  ErpMaterial,
  ErpNotification,
  ErpOffer,
  ErpOrder,
  ErpRebarScrapRecord,
  ErpRequest,
  ErpScheduleStage,
  ErpSite,
  ErpStateSnapshot,
  ErpStockMovement,
  ErpSubcontractor,
  ErpSupplier,
  ErpUser,
  RoleId,
  ErpVipChange,
  ErpWarehouse,
  GlobalSettings,
  RecordOrigin,
  SpecProgressRecord,
} from './types';

export type ErpCollectionName =
  | 'erp_users'
  | 'erp_sites'
  | 'erp_warehouses'
  | 'erp_brigades'
  | 'erp_materials'
  | 'erp_inventory'
  | 'erp_stock_movements'
  | 'erp_dma'
  | 'erp_suppliers'
  | 'erp_offers'
  | 'erp_contracts'
  | 'erp_requests'
  | 'erp_orders'
  | 'erp_deliveries'
  | 'erp_issues'
  | 'erp_invoices'
  | 'erp_claims'
  | 'erp_concrete'
  | 'erp_rebar_scrap'
  | 'erp_subcontractors'
  | 'erp_act19'
  | 'erp_vip'
  | 'erp_kss'
  | 'erp_kss_mappings'
  | 'erp_kss_revisions'
  | 'erp_schedule'
  | 'erp_gps'
  | 'erp_cameras'
  | 'erp_inspections'
  | 'erp_drawings'
  | 'erp_notifications'
  | 'erp_audit'
  | 'erp_bank_batches'
  | 'erp_fuel_machinery'
  | 'erp_labor_logs'
  | 'erp_spec_progress'
  | 'erp_idempotency'
  | 'erp_meta'
  /** Оторизация на пилотни служители: users/{ownerUid}/erp_access/{emailLower} (не е част от snapshot) */
  | 'erp_access';

/** Запис за оторизация на служител по имейл (синхронизира се от createUser / updateUserAccess) */
export interface ErpAccessRecord {
  email: string;
  userId: string;
  name: string;
  role: RoleId;
  active: boolean;
  assignedSiteIds: string[];
  updatedAt: string;
}

export interface ErpTx {
  get<T>(col: ErpCollectionName, id: string): Promise<T | null>;
  set<T>(col: ErpCollectionName, id: string, data: T): void;
  /** Optional sync mirror to Mr. Control shared collections (e.g. users/{uid}/sites) */
  mirrorSiteToMrControl?(site: ErpSite): void;
  /** Optional year override used for annual counter rollover tests */
  docYearOverride?: number;
}

export interface ErpRepository {
  runTransaction<R>(fn: (tx: ErpTx) => Promise<R>): Promise<R>;
  /** Атомарно записване на множество документи чрез Firestore writeBatch (chunk <= 380) */
  commitBatch?(writes: Array<{ col: ErpCollectionName; id: string; data: unknown }>): Promise<void>;
  listAll<T>(col: ErpCollectionName): Promise<T[]>;
  getSettings(): Promise<GlobalSettings>;
  seedInitial(forceReset?: boolean): Promise<ErpStateSnapshot>;
  getSnapshot(): Promise<ErpStateSnapshot>;
  /** Кеширан snapshot от активни onSnapshot listeners (само Firestore); null при неинициализиран кеш */
  getCachedSnapshot?(): ErpStateSnapshot | null;
}

/**
 * Критични колекции, за които при запис/синхронизация към Firestore
 * се записва сървърно време `syncedAt = serverTimestamp()` (ТЗ v7.2, Фаза 1).
 * `serverTimestamp()` се поставя ЕДИНСТВЕНО при реалния запис в базата — никога в localStorage.
 */
export const SERVER_TIMESTAMP_COLLECTIONS = new Set<ErpCollectionName>([
  'erp_audit',
  'erp_stock_movements',
  'erp_deliveries',
  'erp_issues',
  'erp_invoices',
  'erp_orders',
  'erp_requests',
  'erp_claims',
  'erp_act19',
  'erp_bank_batches',
  'erp_kss_revisions',
]);

/** Recursively normalizes Firestore Timestamp values to ISO strings on read */
function normalizeFirestoreTimestamps<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (typeof val === 'object') {
    const maybeTs = val as { toDate?: () => Date };
    if (typeof maybeTs.toDate === 'function') {
      try {
        return maybeTs.toDate().toISOString() as unknown as T;
      } catch {
        return new Date().toISOString() as unknown as T;
      }
    }
    if (Array.isArray(val)) {
      return val.map((item) => normalizeFirestoreTimestamps(item)) as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = normalizeFirestoreTimestamps(v);
    }
    return out as T;
  }
  return val;
}

/** Recursively strips undefined values so Firestore writes never fail on optional keys */
function stripUndefined<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((v) => stripUndefined(v)) as unknown as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

const SKIP_LIVE_PRESERVE_COLS = new Set<ErpCollectionName>([
  'erp_meta',
  'erp_spec_progress',
  'erp_idempotency',
]);

function buildSeedIdSets(): Record<ErpCollectionName, Set<string>> {
  const s = buildDemoSeedState(1);
  const toSet = <T extends { id: string }>(arr: T[]) => new Set(arr.map((x) => x.id));
  return {
    erp_meta: new Set(['config']),
    erp_users: toSet(s.users),
    erp_sites: toSet(s.sites),
    erp_warehouses: toSet(s.warehouses),
    erp_brigades: toSet(s.brigades),
    erp_materials: toSet(s.materials),
    erp_inventory: toSet(s.inventory),
    erp_stock_movements: toSet(s.stockMovements),
    erp_dma: toSet(s.dmaAssets),
    erp_suppliers: toSet(s.suppliers),
    erp_offers: toSet(s.offers),
    erp_contracts: toSet(s.contracts),
    erp_requests: toSet(s.requests),
    erp_orders: toSet(s.orders),
    erp_deliveries: toSet(s.deliveries),
    erp_issues: toSet(s.issueDocuments || []),
    erp_invoices: toSet(s.invoices),
    erp_claims: toSet(s.claims),
    erp_concrete: toSet(s.concreteBatches),
    erp_rebar_scrap: toSet(s.rebarScrap),
    erp_subcontractors: toSet(s.subcontractors),
    erp_act19: toSet(s.act19List),
    erp_vip: toSet(s.vipChanges),
    erp_kss: toSet(s.kssLimits),
    erp_kss_mappings: toSet(s.kssMappingRules || []),
    erp_kss_revisions: toSet(s.kssRevisions || []),
    erp_schedule: toSet(s.scheduleStages),
    erp_gps: toSet(s.gpsUnits),
    erp_cameras: toSet(s.cameraEvents),
    erp_inspections: toSet(s.inspections),
    erp_drawings: toSet(s.drawings),
    erp_notifications: toSet(s.notifications),
    erp_audit: toSet(s.auditLogs),
    erp_bank_batches: toSet(s.bankBatches),
    erp_fuel_machinery: toSet(s.fuelMachineryLogs),
    erp_labor_logs: toSet(s.laborLogs || []),
    erp_spec_progress: new Set(Object.keys(s.specProgress)),
    erp_idempotency: new Set(),
    erp_access: new Set(),
  };
}

function isProtectedLiveRecord(
  col: ErpCollectionName,
  id: string,
  data: unknown,
  seedIds: Record<ErpCollectionName, Set<string>>
): boolean {
  if (SKIP_LIVE_PRESERVE_COLS.has(col)) return false;
  if (!data || typeof data !== 'object') return false;
  const origin = (data as { recordOrigin?: RecordOrigin }).recordOrigin;
  if (origin === 'live') return true;
  if (!origin && !seedIds[col].has(id)) return true;
  return false;
}

/**
 * Safe, idempotent read & load migration (Schema v2):
 * - Replaces legacy fictional site "Космос" and legacy codes (`AV-01`..`AVG-01`, `WH-01`..`WH-04`)
 *   with canonical Arteks sites (`OBJ-001`..`OBJ-004` + "Витания") and unified codes (`[КАТ]-0001`, `DMA-*`, `SUP-*`, `SUB-*`).
 * - Backfills complete non-NaN ЗДДС VAT fields on every invoice (including legacy/live invoices).
 * - Preserves all `live` user records and stable internal document IDs without losing foreign keys.
 */
export function migrateErpSnapshot(raw: ErpStateSnapshot): ErpStateSnapshot {
  const existingUserIds = new Set((raw.users || []).map((u) => u.id));
  const users: ErpUser[] = [
    ...(raw.users || []).map((u) => {
      const canon = CANONICAL_USER_MASTER_BY_ID[u.id];
      if (!canon) return u;
      return {
        ...canon,
        ...u,
        name: u.recordOrigin === 'live' ? u.name : canon.name || u.name,
        department: u.recordOrigin === 'live' ? u.department : canon.department || u.department,
        jobTitle: u.jobTitle || canon.jobTitle,
        phone: u.phone || canon.phone,
        primarySiteId: u.primarySiteId || canon.primarySiteId,
        assignedSiteIds: u.assignedSiteIds || canon.assignedSiteIds,
        assignedDmaIds: u.assignedDmaIds || canon.assignedDmaIds,
        emergencyContact: u.emergencyContact || canon.emergencyContact,
        employmentStatus: u.employmentStatus || canon.employmentStatus || 'active',
      };
    }),
    ...((raw.users || []).length > 0
      ? CANONICAL_EXTRA_SITE_STAFF_USERS.filter((u) => !existingUserIds.has(u.id)).map((u) => ({
          ...u,
          recordOrigin: 'seed' as const,
        }))
      : []),
  ];

  const sites = (raw.sites || []).map((s) => {
    const canon = CANONICAL_SITE_BY_ID[s.id];
    const canonMaster = CANONICAL_SITE_MASTER_BY_ID[s.id];
    const isCosmos = /космос/i.test(s.name || '');
    const mappedCode = canon?.code || LEGACY_SITE_CODE_MAP[(s.code || '').toUpperCase()] || s.code;
    return {
      ...(canonMaster || {}),
      ...s,
      code: mappedCode,
      name: isCosmos || canon?.code === 'OBJ-004' ? (canon?.name || replaceLegacySiteText(s.name)) : s.name,
      abbr: isCosmos && canon?.abbr ? canon.abbr : s.abbr,
      location:
        isCosmos && canon?.location ? canon.location : replaceLegacySiteText(s.location || ''),
      address:
        isCosmos && canon?.address ? canon.address : replaceLegacySiteText(s.address || ''),
      technicalManager:
        s.recordOrigin === 'live' && s.technicalManager
          ? s.technicalManager
          : canonMaster?.technicalManager || s.technicalManager || '',
      technicalManagerUserId: s.technicalManagerUserId || canonMaster?.technicalManagerUserId,
      technicalManagerPhone: s.technicalManagerPhone || canonMaster?.technicalManagerPhone,
      storekeeperUserId: s.storekeeperUserId || canonMaster?.storekeeperUserId,
      storekeeperName: s.storekeeperName || canonMaster?.storekeeperName,
      storekeeperPhone: s.storekeeperPhone || canonMaster?.storekeeperPhone,
      chiefArchitect: s.chiefArchitect || canonMaster?.chiefArchitect,
      upiNumber: s.upiNumber || canonMaster?.upiNumber,
    };
  });

  const warehouses = (raw.warehouses || []).map((w) => {
    const canon = CANONICAL_WAREHOUSE_BY_ID[w.id];
    const mappedCode =
      canon?.code ||
      LEGACY_WAREHOUSE_CODE_MAP[(w.code || '').toUpperCase()] ||
      (w.code === 'CS-00' ? 'WH-CS' : w.code === 'BUF-00' ? 'WH-BUF' : w.code);
    const isCosmos = /космос/i.test(w.name || '');
    return {
      ...w,
      code: mappedCode,
      name: isCosmos && canon?.name ? canon.name : replaceLegacySiteText(w.name || ''),
      location:
        isCosmos && canon?.location ? canon.location : replaceLegacySiteText(w.location || ''),
    };
  });

  const materials = (raw.materials || []).map((m) => ({
    ...m,
    code: migrateMaterialCode(m.code, m.id),
  }));

  const matCodeById = new Map(materials.map((m) => [m.id, m.code]));

  const kssMappingRules = (raw.kssMappingRules || []).map((r) => ({
    ...r,
    targetSkuCode: r.targetSkuCode
      ? migrateMaterialCode(r.targetSkuCode, r.targetMaterialId)
      : r.targetMaterialId
        ? matCodeById.get(r.targetMaterialId)
        : undefined,
  }));

  const kssLimits: ErpStateSnapshot['kssLimits'] = (raw.kssLimits || []).map((k) => ({
    ...k,
    skuCode: k.skuCode
      ? migrateMaterialCode(k.skuCode, k.materialId)
      : k.materialId
        ? matCodeById.get(k.materialId)
        : undefined,
  }));

  if (
    sites.some((s) => s.id === 'SITE-AVIGEA') &&
    !kssLimits.some((k) => k.siteId === 'SITE-AVIGEA')
  ) {
    const seedAvigeaKss = buildDemoSeedState(1).kssLimits.filter(
      (k) => k.siteId === 'SITE-AVIGEA'
    );
    kssLimits.push(...seedAvigeaKss);
  }

  const offers = (raw.offers || []).map((o) =>
    o.items
      ? {
          ...o,
          items: o.items.map((it) => ({
            ...it,
            materialCode: it.materialCode
              ? migrateMaterialCode(it.materialCode, it.materialId)
              : it.materialId
                ? matCodeById.get(it.materialId)
                : it.materialCode,
          })),
        }
      : o
  );

  const contracts = (raw.contracts || []).map((c) =>
    c.items
      ? {
          ...c,
          items: c.items.map((it) => ({
            ...it,
            materialCode: it.materialCode
              ? migrateMaterialCode(it.materialCode, it.materialId)
              : matCodeById.get(it.materialId) || it.materialCode,
          })),
        }
      : c
  );

  const requests = (raw.requests || []).map((req) =>
    req.items
      ? {
          ...req,
          items: req.items.map((it) => ({
            ...it,
            code: migrateMaterialCode(it.code, it.materialId),
          })),
        }
      : req
  );

  const deliveries = (raw.deliveries || []).map((del) =>
    del.items
      ? {
          ...del,
          items: del.items.map((it) => ({
            ...it,
            code: migrateMaterialCode(it.code, it.materialId),
          })),
        }
      : del
  );

  const issueDocuments = (raw.issueDocuments || []).map((docItem) => ({
    ...docItem,
    items: (docItem.items || []).map((it) => ({
      ...it,
      code: migrateMaterialCode(it.code, it.materialId),
    })),
  }));

  const dmaAssets = (raw.dmaAssets || []).map((d) => {
    const mappedInv = LEGACY_DMA_CODE_MAP[d.inventoryNo] || d.inventoryNo;
    return {
      ...d,
      inventoryNo: mappedInv,
      gpsUnitId: d.gpsUnitId ? LEGACY_DMA_CODE_MAP[d.gpsUnitId] || d.gpsUnitId : d.gpsUnitId,
      movementHistory: (d.movementHistory || []).map((mh) => ({
        ...mh,
        from: replaceLegacySiteText(mh.from),
        to: replaceLegacySiteText(mh.to),
        note: replaceLegacySiteText(mh.note),
      })),
    };
  });

  const suppliers = (raw.suppliers || []).map((sup, idx) => {
    const canon = CANONICAL_SUPPLIER_META_BY_ID[sup.id];
    const canonMaster = CANONICAL_SUPPLIER_MASTER_BY_ID[sup.id];
    return {
      ...(canonMaster || {}),
      ...sup,
      code: sup.code || canon?.code || `SUP-${String(idx + 1).padStart(4, '0')}`,
      vatNumber: sup.vatNumber || canon?.vatNumber || defaultVatNumberFromEik(sup.eik),
      vatRegistered: sup.vatRegistered ?? canonMaster?.vatRegistered ?? true,
      iban: sup.iban || canon?.iban || '',
    };
  });

  const subcontractors = (raw.subcontractors || []).map((sub, idx) => {
    const canon = CANONICAL_SUBCONTRACTOR_META_BY_ID[sub.id];
    const canonMaster = CANONICAL_SUBCONTRACTOR_MASTER_BY_ID[sub.id];
    return {
      ...(canonMaster || {}),
      ...sub,
      code: sub.code || canon?.code || `SUB-${String(idx + 1).padStart(4, '0')}`,
      vatNumber: sub.vatNumber || canon?.vatNumber || defaultVatNumberFromEik(sub.eik),
      vatRegistered: sub.vatRegistered ?? canonMaster?.vatRegistered ?? true,
      iban: sub.iban || canon?.iban || '',
    };
  });

  const supTermsMap = new Map(suppliers.map((s) => [s.id, s.paymentTermsDays]));
  const invoices = (raw.invoices || []).map((inv) =>
    normalizeInvoiceVat(inv, supTermsMap.get(inv.supplierId) ?? 30)
  );

  const gpsUnits = (raw.gpsUnits || []).map((g) => {
    const mappedPlate = LEGACY_DMA_CODE_MAP[g.plateOrCode] || g.plateOrCode;
    return {
      ...g,
      plateOrCode: mappedPlate,
      siteName: replaceLegacySiteText(g.siteName),
      fromLabel: replaceLegacySiteText(g.fromLabel),
      toLabel: replaceLegacySiteText(g.toLabel),
      routeLabel: replaceLegacySiteText(g.routeLabel),
      geofenceStatus: replaceLegacySiteText(g.geofenceStatus),
      events: (g.events || []).map((ev) => ({
        ...ev,
        detail: replaceLegacySiteText(ev.detail),
      })),
    };
  });

  const cameraEvents = (raw.cameraEvents || []).map((cam) => {
    const withOwner: ErpCameraEvent = {
      ...cam,
      directionZone:
        cam.directionZone ??
        (cam.id === 'CAM-02' ? 'exit' : cam.id === 'CAM-01' ? 'unloading_ramp' : 'entry'),
      eventType:
        cam.eventType ??
        (cam.id === 'CAM-02'
          ? 'transport_exit'
          : cam.status === 'mismatch' && !cam.orderId
            ? 'unloading_no_doc'
            : 'regular_delivery'),
      knownVehicleOwner:
        cam.knownVehicleOwner ??
        resolveKnownVehicleOwner(cam.plate, {
          deliveries,
          concreteBatches: raw.concreteBatches || [],
          gpsUnits,
          suppliers,
        }),
    };
    return normalizeCameraEventStructured(withOwner, raw.orders || [], deliveries);
  });

  const rawInspections = raw.inspections || [];
  const hasSeedIns01 = rawInspections.some((x) => x.id === 'INS-01');
  const existingInsIds = new Set(rawInspections.map((x) => x.id));
  const seedForInspections = hasSeedIns01 && (!existingInsIds.has('INS-03') || !existingInsIds.has('INS-04'))
    ? buildDemoSeedState(1).inspections
    : [];
  const inspections = [
    ...rawInspections.map((ins) => {
      if (ins.id === 'INS-01' && (!ins.items?.[2]?.responsibleName || ins.items.length < 4)) {
        const seedIns01 = buildDemoSeedState(1).inspections.find((x) => x.id === 'INS-01');
        if (seedIns01 && ins.recordOrigin !== 'live') {
          return { ...seedIns01, ...ins, items: seedIns01.items, findingsCount: seedIns01.findingsCount, riskPct: seedIns01.riskPct };
        }
      }
      const normalizedItems = (ins.items || []).map((it) => {
        const result = it.result || (it.passed ? 'ok' : 'violation');
        return {
          ...it,
          result,
          severity: it.severity || (!it.passed ? 'medium' : undefined),
          prescriptionStatus:
            !it.passed && !it.prescriptionStatus
              ? ins.status === 'completed'
                ? ('resolved' as const)
                : ('open' as const)
              : it.prescriptionStatus,
        };
      });
      return {
        ...ins,
        riskPct: ins.riskPct ?? Math.max(0, 100 - (ins.scorePct || 0)),
        items: normalizedItems,
      };
    }),
    ...seedForInspections.filter((sIns) => !existingInsIds.has(sIns.id)),
  ];

  const wasPreV5 = (raw.settings?.schemaVersion || 1) < 5;
  const isSeededDataset =
    invoices.some((i) => i.id === 'INV-2026-1184' || i.id === 'INV-2026-1179') ||
    sites.some((s) => s.id === 'SITE-AV01');
  const seedRefForV5 = wasPreV5 && isSeededDataset ? buildDemoSeedState(1) : null;

  // Schema v5: ensure Ф-2026-8412 (€3 312 mismatch_hold) & РК-2026-093 (€1 326 pending) + unify РК-2026-320
  let syncedInvoices = invoices.map((inv) => {
    if (wasPreV5 && inv.number === 'Ф-2026-8412' && inv.threeWayMatch.status !== 'mismatch_hold') {
      return {
        ...inv,
        archived: false,
        approvalStatus: 'unapproved' as const,
        paymentStatus: 'pending' as const,
        threeWayMatch: {
          ...inv.threeWayMatch,
          status: 'mismatch_hold' as const,
          varianceEur: inv.threeWayMatch.varianceEur || 3312,
          notes:
            inv.threeWayMatch.notes ||
            'Фактурирани 180 м² фасадна каменна вата (€3 312 без ДДС) без потвърдена поръчка и приемане на рампа. Задържана за проверка от ОКД.',
        },
      };
    }
    return inv;
  });
  if (
    wasPreV5 &&
    seedRefForV5 &&
    !syncedInvoices.some((i) => i.number === 'Ф-2026-8412' || i.id === 'INV-2026-8412')
  ) {
    const seed8412 = seedRefForV5.invoices.find((i) => i.id === 'INV-2026-8412');
    if (seed8412) {
      syncedInvoices = [...syncedInvoices, seed8412];
    }
  }

  let syncedClaims = (raw.claims || []).map((c) => {
    let next = normalizeClaimConsistency(
      {
        ...c,
        reason: replaceLegacySiteText(c.reason),
      },
      materials,
      deliveries
    );
    if (wasPreV5 && (next.id === 'CLM-2026-093' || next.code === 'РК-2026-093')) {
      next = {
        ...next,
        siteId: 'SITE-AV03',
        supplierId: next.supplierId || 'SUP-04',
        amountEur: 1326,
        holdPayment: true,
        status: 'pending',
      };
    }
    return next;
  });
  if (
    wasPreV5 &&
    seedRefForV5 &&
    !syncedClaims.some((c) => c.id === 'CLM-2026-093' || c.code === 'РК-2026-093')
  ) {
    const seed093 = seedRefForV5.claims.find((c) => c.id === 'CLM-2026-093');
    if (seed093) {
      syncedClaims = [seed093, ...syncedClaims];
    }
  }

  const sanitizedRawNotifications = (raw.notifications || []).map((n) => ({
    ...n,
    title: sanitizeAlarmTextBg(replaceLegacySiteText(n.title)),
    desc: sanitizeAlarmTextBg(replaceLegacySiteText(n.desc)),
  }));

  const notifications = synchronizeApprovalAlarmsSnapshot(
    {
      notifications: sanitizedRawNotifications,
      invoices: syncedInvoices,
      claims: syncedClaims,
      act19List: raw.act19List || [],
      vipChanges: raw.vipChanges || [],
      stockMovements: raw.stockMovements || [],
      sites,
      suppliers,
      subcontractors,
      materials,
      deliveries,
    },
    wasPreV5
  );

  const bankBatches = (raw.bankBatches || []).map((b) => ({
    ...b,
    rows: (b.rows || []).map((r) => ({
      ...r,
      reasonText: replaceLegacySiteText(r.reasonText),
    })),
  }));

  const existingTaxRegimes = raw.settings?.taxRegimes || [];
  const existingTaxIds = new Set(existingTaxRegimes.map((r) => r.id));
  const mergedTaxRegimes =
    existingTaxRegimes.length > 0
      ? [
          ...existingTaxRegimes,
          ...DEFAULT_TAX_REGIMES.filter((def) => !existingTaxIds.has(def.id)).map((d) => ({ ...d })),
        ]
      : DEFAULT_TAX_REGIMES.map((d) => ({ ...d }));

  const mergedCompanyProfile = {
    ...DEFAULT_COMPANY_PROFILE,
    ...(raw.settings?.companyProfile || {}),
  };

  const mergedNumberingPrefixes = {
    ...DEFAULT_NUMBERING_PREFIXES,
    ...(raw.settings?.numberingPrefixes || {}),
  };

  const settings: GlobalSettings = {
    ...raw.settings,
    companyName:
      raw.settings?.companyProfile?.legalName ||
      (raw.settings?.companyName === 'ARTEKS ENGINEERING'
        ? DEFAULT_COMPANY_PROFILE.legalName
        : raw.settings?.companyName || DEFAULT_COMPANY_PROFILE.legalName),
    companyProfile: mergedCompanyProfile,
    taxRegimes: mergedTaxRegimes,
    defaultPaymentTermsDays: raw.settings?.defaultPaymentTermsDays ?? 30,
    defaultInvoicePriceMode: raw.settings?.defaultInvoicePriceMode ?? 'excl_vat',
    accountingCsvDelimiter: raw.settings?.accountingCsvDelimiter ?? ';',
    numberingPrefixes: mergedNumberingPrefixes,
    requirePhysicalOriginalBeforeBankPay: raw.settings?.requirePhysicalOriginalBeforeBankPay ?? true,
    autoHoldPaymentOnActiveClaim: raw.settings?.autoHoldPaymentOnActiveClaim ?? true,
    orderOfferRequiredThresholdEur: raw.settings?.orderOfferRequiredThresholdEur ?? 1000,
    schemaVersion: Math.max(raw.settings?.schemaVersion || 1, ERP_SCHEMA_VERSION),
  };

  return {
    ...raw,
    settings,
    users,
    sites,
    warehouses,
    materials,
    dmaAssets,
    suppliers,
    subcontractors,
    offers,
    contracts,
    requests,
    deliveries,
    issueDocuments,
    invoices: syncedInvoices,
    claims: syncedClaims,
    kssLimits,
    kssMappingRules,
    gpsUnits,
    cameraEvents,
    inspections,
    notifications,
    bankBatches,
  };
}

/**
 * Pure in-memory transactional repository.
 * Used for deterministic automated acceptance testing (Tests 1-11)
 * with genuine rollback guarantees on transaction failures.
 */
export class InMemoryErpRepository implements ErpRepository {
  private state: ErpStateSnapshot;
  private colStores: Record<ErpCollectionName, Map<string, unknown>>;
  private txChain: Promise<void> = Promise.resolve();

  constructor(initial?: ErpStateSnapshot) {
    this.state = clone(initial || buildDemoSeedState(1));
    this.colStores = this.buildMapsFromSnapshot(this.state);
  }

  private buildMapsFromSnapshot(snap: ErpStateSnapshot): Record<ErpCollectionName, Map<string, unknown>> {
    const mk = <T extends { id: string }>(arr: T[]) => {
      const m = new Map<string, unknown>();
      arr.forEach((item) => m.set(item.id, clone(item)));
      return m;
    };
    const meta = new Map<string, unknown>();
    meta.set('config', clone(snap.settings));

    const idemp = new Map<string, unknown>();
    snap.idempotencyKeys.forEach((k) => idemp.set(k, { id: k, createdAt: snap.settings.lastUpdatedAt }));

    const specMap = new Map<string, unknown>();
    Object.values(snap.specProgress).forEach((s) => specMap.set(s.code, clone(s)));

    return {
      erp_meta: meta,
      erp_users: mk(snap.users),
      erp_sites: mk(snap.sites),
      erp_warehouses: mk(snap.warehouses),
      erp_brigades: mk(snap.brigades),
      erp_materials: mk(snap.materials),
      erp_inventory: mk(snap.inventory),
      erp_stock_movements: mk(snap.stockMovements),
      erp_dma: mk(snap.dmaAssets),
      erp_suppliers: mk(snap.suppliers),
      erp_offers: mk(snap.offers),
      erp_contracts: mk(snap.contracts),
      erp_requests: mk(snap.requests),
      erp_orders: mk(snap.orders),
      erp_deliveries: mk(snap.deliveries),
      erp_issues: mk(snap.issueDocuments || []),
      erp_invoices: mk(snap.invoices),
      erp_claims: mk(snap.claims),
      erp_concrete: mk(snap.concreteBatches),
      erp_rebar_scrap: mk(snap.rebarScrap),
      erp_subcontractors: mk(snap.subcontractors),
      erp_act19: mk(snap.act19List),
      erp_vip: mk(snap.vipChanges),
      erp_kss: mk(snap.kssLimits),
      erp_kss_mappings: mk(snap.kssMappingRules || []),
      erp_kss_revisions: mk(snap.kssRevisions || []),
      erp_schedule: mk(snap.scheduleStages),
      erp_gps: mk(snap.gpsUnits),
      erp_cameras: mk(snap.cameraEvents),
      erp_inspections: mk(snap.inspections),
      erp_drawings: mk(snap.drawings),
      erp_notifications: mk(snap.notifications),
      erp_audit: mk(snap.auditLogs),
      erp_bank_batches: mk(snap.bankBatches),
      erp_fuel_machinery: mk(snap.fuelMachineryLogs),
      erp_labor_logs: mk(snap.laborLogs || []),
      erp_spec_progress: specMap,
      erp_idempotency: idemp,
      erp_access: new Map<string, unknown>(),
    };
  }

  async runTransaction<R>(fn: (tx: ErpTx) => Promise<R>): Promise<R> {
    const prev = this.txChain;
    let release!: () => void;
    this.txChain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      const stagedMap = new Map<string, { col: ErpCollectionName; id: string; data: unknown }>();
      const tx: ErpTx = {
        get: async <T>(col: ErpCollectionName, id: string): Promise<T | null> => {
          const staged = stagedMap.get(`${col}::${id}`);
          if (staged) return clone(staged.data as T);
          const hit = this.colStores[col]?.get(id);
          return hit !== undefined ? clone(hit as T) : null;
        },
        set: <T>(col: ErpCollectionName, id: string, data: T): void => {
          stagedMap.set(`${col}::${id}`, { col, id, data: clone(data) });
        },
        mirrorSiteToMrControl: () => {
          // No-op in memory unit mode
        },
      };
      const result = await fn(tx);
      // Commit staged writes only if fn succeeded without throwing (atomic rollback!)
      // При запис на критични операции и одитни записи се поставя сървърно време на синхронизация `syncedAt`.
      const syncTimestamp = new Date().toISOString();
      for (const w of stagedMap.values()) {
        if (SERVER_TIMESTAMP_COLLECTIONS.has(w.col) && w.data && typeof w.data === 'object') {
          this.colStores[w.col].set(w.id, {
            ...(w.data as Record<string, unknown>),
            syncedAt: syncTimestamp,
          });
        } else {
          this.colStores[w.col].set(w.id, w.data);
        }
      }
      this.state = await this.getSnapshot();
      return result;
    } finally {
      release();
    }
  }

  async commitBatch(writes: Array<{ col: ErpCollectionName; id: string; data: unknown }>): Promise<void> {
    if (!writes.length) return;
    await this.runTransaction(async (tx) => {
      for (const w of writes) {
        tx.set(w.col, w.id, w.data);
      }
    });
  }

  async listAll<T>(col: ErpCollectionName): Promise<T[]> {
    return Array.from(this.colStores[col].values()).map((v) => clone(v as T));
  }

  async getSettings(): Promise<GlobalSettings> {
    const cfg = this.colStores.erp_meta.get('config') as GlobalSettings | undefined;
    return cfg ? clone(cfg) : clone(this.state.settings);
  }

  async seedInitial(forceReset = false): Promise<ErpStateSnapshot> {
    if (forceReset) {
      const prevSettings = await this.getSettings();
      const prevEpoch = prevSettings.demoEpoch || 1;
      const seedIds = buildSeedIdSets();
      const preserved = new Map<ErpCollectionName, Array<[string, unknown]>>();

      for (const col of ALL_COLLECTIONS) {
        // erp_audit е строго append-only: никога не се изтрива или презаписва при reset
        if (col === 'erp_spec_progress' || col === 'erp_audit') {
          preserved.set(col, Array.from(this.colStores[col].entries()).map(([k, v]) => [k, clone(v)]));
          continue;
        }
        const liveEntries: Array<[string, unknown]> = [];
        for (const [id, val] of this.colStores[col].entries()) {
          if (
            (col === 'erp_meta' && id.startsWith('doc_counters_')) ||
            isProtectedLiveRecord(col, id, val, seedIds)
          ) {
            liveEntries.push([id, clone(val)]);
          }
        }
        if (liveEntries.length > 0) preserved.set(col, liveEntries);
      }

      const fresh = buildDemoSeedState(prevEpoch + 1);
      fresh.settings.mode = prevSettings.mode === 'live' ? 'live' : 'demo';
      this.colStores = this.buildMapsFromSnapshot(fresh);

      for (const [col, entries] of preserved.entries()) {
        for (const [id, val] of entries) {
          this.colStores[col].set(id, val);
        }
      }
      this.state = await this.getSnapshot();
    }
    return this.getSnapshot();
  }

  async getSnapshot(): Promise<ErpStateSnapshot> {
    const list = <T>(c: ErpCollectionName) =>
      Array.from(this.colStores[c].values()).map((v) => clone(v as T));
    const specList = list<SpecProgressRecord>('erp_spec_progress');
    const specProgress: Record<string, SpecProgressRecord> = {};
    specList.forEach((s) => {
      specProgress[s.code] = s;
    });
    const settings = await this.getSettings();
    return migrateErpSnapshot({
      settings,
      users: list<ErpUser>('erp_users'),
      sites: list<ErpSite>('erp_sites'),
      warehouses: list<ErpWarehouse>('erp_warehouses'),
      brigades: list<ErpBrigade>('erp_brigades'),
      materials: list<ErpMaterial>('erp_materials'),
      inventory: list<ErpInventoryBalance>('erp_inventory'),
      stockMovements: list<ErpStockMovement>('erp_stock_movements').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      dmaAssets: list<ErpDmaAsset>('erp_dma'),
      suppliers: list<ErpSupplier>('erp_suppliers'),
      offers: list<ErpOffer>('erp_offers'),
      contracts: list<ErpContract>('erp_contracts'),
      requests: list<ErpRequest>('erp_requests').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      orders: list<ErpOrder>('erp_orders').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      deliveries: list<ErpDelivery>('erp_deliveries').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      issueDocuments: list<ErpIssueDocument>('erp_issues').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      invoices: list<ErpInvoice>('erp_invoices'),
      claims: list<ErpClaim>('erp_claims').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      concreteBatches: list<ErpConcreteBatch>('erp_concrete'),
      rebarScrap: list<ErpRebarScrapRecord>('erp_rebar_scrap'),
      subcontractors: list<ErpSubcontractor>('erp_subcontractors'),
      act19List: list<ErpAct19>('erp_act19'),
      vipChanges: list<ErpVipChange>('erp_vip'),
      kssLimits: list<ErpKssLimit>('erp_kss'),
      kssMappingRules: list<ErpKssMappingRule>('erp_kss_mappings'),
      kssRevisions: list<ErpKssRevision>('erp_kss_revisions').sort((a, b) => b.version - a.version),
      scheduleStages: list<ErpScheduleStage>('erp_schedule').sort(
        (a, b) => a.orderIndex - b.orderIndex
      ),
      gpsUnits: list<ErpGpsUnit>('erp_gps'),
      cameraEvents: list<ErpCameraEvent>('erp_cameras'),
      inspections: list<ErpInspection>('erp_inspections'),
      drawings: list<ErpDrawingRevision>('erp_drawings'),
      bankBatches: list<ErpBankBatch>('erp_bank_batches').sort((a, b) =>
        (b.uploadedAt || '').localeCompare(a.uploadedAt || '')
      ),
      fuelMachineryLogs: list<ErpFuelMachineryLog>('erp_fuel_machinery').sort((a, b) =>
        (b.date || '').localeCompare(a.date || '')
      ),
      laborLogs: list<ErpLaborLog>('erp_labor_logs').sort((a, b) =>
        (b.date || '').localeCompare(a.date || '')
      ),
      notifications: list<ErpNotification>('erp_notifications').sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
      auditLogs: list<ErpAuditLogEntry>('erp_audit').sort((a, b) =>
        b.timestamp.localeCompare(a.timestamp)
      ),
      specProgress,
      idempotencyKeys: Array.from(this.colStores.erp_idempotency.keys()),
    });
  }
}

const ALL_COLLECTIONS: ErpCollectionName[] = [
  'erp_users',
  'erp_sites',
  'erp_warehouses',
  'erp_brigades',
  'erp_materials',
  'erp_inventory',
  'erp_stock_movements',
  'erp_dma',
  'erp_suppliers',
  'erp_offers',
  'erp_contracts',
  'erp_requests',
  'erp_orders',
  'erp_deliveries',
  'erp_issues',
  'erp_invoices',
  'erp_claims',
  'erp_concrete',
  'erp_rebar_scrap',
  'erp_subcontractors',
  'erp_act19',
  'erp_vip',
  'erp_kss',
  'erp_kss_mappings',
  'erp_kss_revisions',
  'erp_schedule',
  'erp_gps',
  'erp_cameras',
  'erp_inspections',
  'erp_drawings',
  'erp_notifications',
  'erp_audit',
  'erp_bank_batches',
  'erp_fuel_machinery',
  'erp_labor_logs',
  'erp_spec_progress',
  'erp_idempotency',
  'erp_meta',
];

/**
 * Пилотен многопотребителски достъп: чете записа `users/{ownerUid}/erp_access/{emailLower}`
 * (разрешено от firestore.rules само за собственика и за самия служител) и го връща като ErpUser.
 */
export async function loadPilotAccessUser(
  db: Firestore,
  ownerUid: string,
  email: string
): Promise<ErpUser | null> {
  const emailLower = (email || '').trim().toLowerCase();
  if (!ownerUid || !emailLower) return null;
  const snap = await getDoc(doc(db, 'users', ownerUid, 'erp_access', emailLower));
  if (!snap.exists()) return null;
  const data = snap.data() as Partial<ErpAccessRecord>;
  if (data.active !== true || !data.role) return null;
  return {
    id: data.userId || `ACCESS-${emailLower}`,
    name: data.name || emailLower,
    email: emailLower,
    role: data.role,
    department: 'Пилот',
    chipId: '',
    chipFreq: '13.56 MHz',
    deviceType: 'Уеб',
    assignedSiteIds: Array.isArray(data.assignedSiteIds) ? data.assignedSiteIds : [],
    active: true,
  };
}

/**
 * Cloud Firestore backed repository scoped under `users/${uid}/erp_*`
 * reusing Mr. Control's authentication & security rules cleanly.
 */
export class FirestoreErpRepository implements ErpRepository {
  private db: Firestore;
  private uid: string;
  private trackFn: <T>(p: Promise<T>) => Promise<T>;
  /** Огледален запис users/{uid}/sites (Mr. Control) — само за собственика; пилотните служители го пропускат */
  private mirrorSites: boolean;

  constructor(
    db: Firestore,
    uid: string,
    trackFn?: <T>(p: Promise<T>) => Promise<T>,
    opts?: { mirrorSites?: boolean }
  ) {
    this.db = db;
    this.uid = uid;
    this.trackFn = trackFn || ((p) => p);
    this.mirrorSites = opts?.mirrorSites ?? true;
  }

  private colRef(col: ErpCollectionName) {
    return collection(this.db, 'users', this.uid, col);
  }

  private docRef(col: ErpCollectionName, id: string) {
    return doc(this.db, 'users', this.uid, col, id);
  }

  async runTransaction<R>(fn: (tx: ErpTx) => Promise<R>): Promise<R> {
    return this.trackFn(
      runTransaction(this.db, async (fsTx) => {
        const staged = new Map<string, { col: ErpCollectionName; id: string; data: unknown }>();
        const mirroredSites: ErpSite[] = [];

        const txAdapter: ErpTx = {
          get: async <T>(col: ErpCollectionName, id: string): Promise<T | null> => {
            const stagedHit = staged.get(`${col}::${id}`);
            if (stagedHit) return stagedHit.data as T;
            const snap = await fsTx.get(this.docRef(col, id));
            if (!snap.exists()) return null;
            return normalizeFirestoreTimestamps(snap.data()) as T;
          },
          set: <T>(col: ErpCollectionName, id: string, data: T): void => {
            staged.set(`${col}::${id}`, { col, id, data: stripUndefined(data) });
          },
          mirrorSiteToMrControl: (site: ErpSite) => {
            if (this.mirrorSites) mirroredSites.push(site);
          },
        };

        const res = await fn(txAdapter);
        for (const w of staged.values()) {
          // Сървърно време serverTimestamp() се поставя едва при реалния Firestore запис
          // (след stripUndefined, за да не се повреди FieldValue sentinel и никога да не попада в localStorage).
          const payload = SERVER_TIMESTAMP_COLLECTIONS.has(w.col)
            ? { ...(w.data as Record<string, unknown>), syncedAt: serverTimestamp() }
            : (w.data as Record<string, unknown>);
          fsTx.set(this.docRef(w.col, w.id), payload);
        }
        for (const site of mirroredSites) {
          const siteDocRef = doc(this.db, 'users', this.uid, 'sites', site.id);
          fsTx.set(
            siteDocRef,
            {
              name: site.name,
              code: site.code,
              location: site.location,
              address: site.address,
              manager: site.technicalManager,
              phase: 'Етап 1А · ERP',
              supervisor: site.technicalManager,
              storekeeper: site.responsiblePersons,
              updatedAt: Date.now(),
              createdAt: Date.now(),
              answers: {},
              notes: {},
              erpSiteId: site.id,
            },
            { merge: true }
          );
        }
        return res;
      })
    );
  }

  async commitBatch(writes: Array<{ col: ErpCollectionName; id: string; data: unknown }>): Promise<void> {
    if (!writes.length) return;
    for (let i = 0; i < writes.length; i += 380) {
      const chunk = writes.slice(i, i + 380);
      const batch = writeBatch(this.db);
      for (const w of chunk) {
        const cleaned = stripUndefined(w.data) as Record<string, unknown>;
        const payload = SERVER_TIMESTAMP_COLLECTIONS.has(w.col)
          ? { ...cleaned, syncedAt: serverTimestamp() }
          : cleaned;
        batch.set(this.docRef(w.col, w.id), payload);
      }
      await this.trackFn(batch.commit());
    }
  }

  async listAll<T>(col: ErpCollectionName): Promise<T[]> {
    const snap = await getDocs(this.colRef(col));
    return snap.docs.map((d) => normalizeFirestoreTimestamps(d.data()) as T);
  }

  async getSettings(): Promise<GlobalSettings> {
    const snap = await getDoc(this.docRef('erp_meta', 'config'));
    if (snap.exists()) return snap.data() as GlobalSettings;
    return buildDemoSeedState(1).settings;
  }

  async seedInitial(forceReset = false): Promise<ErpStateSnapshot> {
    const metaSnap = await getDoc(this.docRef('erp_meta', 'config'));
    const existingCfg = metaSnap.exists() ? (metaSnap.data() as GlobalSettings) : null;
    if (existingCfg && !forceReset) {
      // Ensure any new spec items are initialized without overwriting progress
      const specSnap = await getDocs(this.colRef('erp_spec_progress'));
      if (specSnap.size < ERP_SPEC_ITEMS.length) {
        const initSpec = createInitialSpecProgress();
        const existingCodes = new Set(specSnap.docs.map((d) => d.id));
        const batch = writeBatch(this.db);
        let added = 0;
        for (const [code, rec] of Object.entries(initSpec)) {
          if (!existingCodes.has(code)) {
            batch.set(this.docRef('erp_spec_progress', code), stripUndefined(rec));
            added++;
          }
        }
        if (added > 0) await this.trackFn(batch.commit());
      }

      // Ensure Phase 2 Avigea site, MAT-15..41 nomenclature, and KSS mapping dictionary are backfilled if missing
      const matSnap = await getDocs(this.colRef('erp_materials'));
      const existingMatIds = new Set(matSnap.docs.map((d) => d.id));
      const siteSnap = await getDocs(this.colRef('erp_sites'));
      const existingSiteIds = new Set(siteSnap.docs.map((d) => d.id));
      const mapSnap = await getDocs(this.colRef('erp_kss_mappings'));
      const existingMapIds = new Set(mapSnap.docs.map((d) => d.id));
      const hasLatinUnits = matSnap.docs.some((d) => {
        const u = (d.data() as { unit?: string }).unit;
        return u === 't' || u === 'm' || u === 'm3' || u === 'm2' || u === 'бр';
      });
      if (
        !existingMatIds.has('MAT-13') ||
        !existingMatIds.has('MAT-14') ||
        !existingMatIds.has('MAT-41') ||
        !existingSiteIds.has('SITE-AVIGEA') ||
        mapSnap.empty ||
        hasLatinUnits
      ) {
        const latestSeed = buildDemoSeedState(existingCfg.demoEpoch || 1);
        const migBatch = writeBatch(this.db);
        let migWrites = 0;
        for (const sm of latestSeed.materials) {
          if (!existingMatIds.has(sm.id) || hasLatinUnits) {
            migBatch.set(this.docRef('erp_materials', sm.id), stripUndefined(sm), { merge: true });
            migWrites++;
          }
        }
        if (!existingSiteIds.has('SITE-AVIGEA')) {
          const avSite = latestSeed.sites.find((s) => s.id === 'SITE-AVIGEA');
          if (avSite) {
            migBatch.set(this.docRef('erp_sites', avSite.id), stripUndefined(avSite));
            migWrites++;
          }
          const avWh = latestSeed.warehouses.find((w) => w.id === 'WH-AVIGEA');
          if (avWh) {
            migBatch.set(this.docRef('erp_warehouses', avWh.id), stripUndefined(avWh));
            migWrites++;
          }
          const avBrg = latestSeed.brigades.find((b) => b.id === 'BRG-AVIGEA-01');
          if (avBrg) {
            migBatch.set(this.docRef('erp_brigades', avBrg.id), stripUndefined(avBrg));
            migWrites++;
          }
          for (const st of latestSeed.scheduleStages.filter((x) => x.siteId === 'SITE-AVIGEA')) {
            migBatch.set(this.docRef('erp_schedule', st.id), stripUndefined(st));
            migWrites++;
          }
        }
        for (const mr of latestSeed.kssMappingRules || []) {
          if (!existingMapIds.has(mr.id)) {
            migBatch.set(this.docRef('erp_kss_mappings', mr.id), stripUndefined(mr));
            migWrites++;
          }
        }
        const invSnap = await getDocs(this.colRef('erp_inventory'));
        const existingInvIds = new Set(invSnap.docs.map((d) => d.id));
        for (const bal of latestSeed.inventory) {
          if (!existingInvIds.has(bal.id)) {
            migBatch.set(this.docRef('erp_inventory', bal.id), stripUndefined(bal));
            migWrites++;
          }
        }
        if (migWrites > 0) {
          await this.trackFn(migBatch.commit());
        }
      }

      // Schema v2 automatic migration: eliminate "Космос" / AV-01 / AVG-01, unify nomenclature codes,
      // and backfill non-NaN ЗДДС VAT fields on all existing invoices without touching live data or erp_audit.
      const hasLegacySite = siteSnap.docs.some((d) => {
        const s = d.data() as { code?: string; name?: string };
        return /космос/i.test(s.name || '') || ['AV-01', 'AV-02', 'AV-03', 'AVG-01'].includes(s.code || '');
      });
      const invSnapCheck = await getDocs(this.colRef('erp_invoices'));
      const hasLegacyInvoice = invSnapCheck.docs.some((d) => {
        const inv = d.data() as { grossAmount?: number; vatRegime?: string };
        return typeof inv.grossAmount !== 'number' || !Number.isFinite(inv.grossAmount) || !inv.vatRegime;
      });
      if ((existingCfg.schemaVersion || 1) < ERP_SCHEMA_VERSION || hasLegacySite || hasLegacyInvoice) {
        const currentMigrated = await this.getSnapshot();
        const migWritesV2: Array<{ col: ErpCollectionName; id: string; data: unknown }> = [];
        migWritesV2.push({
          col: 'erp_meta',
          id: 'config',
          data: { ...currentMigrated.settings, schemaVersion: ERP_SCHEMA_VERSION },
        });
        currentMigrated.users.forEach((x) => migWritesV2.push({ col: 'erp_users', id: x.id, data: x }));
        currentMigrated.sites.forEach((x) => migWritesV2.push({ col: 'erp_sites', id: x.id, data: x }));
        currentMigrated.warehouses.forEach((x) => migWritesV2.push({ col: 'erp_warehouses', id: x.id, data: x }));
        currentMigrated.materials.forEach((x) => migWritesV2.push({ col: 'erp_materials', id: x.id, data: x }));
        currentMigrated.dmaAssets.forEach((x) => migWritesV2.push({ col: 'erp_dma', id: x.id, data: x }));
        currentMigrated.suppliers.forEach((x) => migWritesV2.push({ col: 'erp_suppliers', id: x.id, data: x }));
        currentMigrated.subcontractors.forEach((x) =>
          migWritesV2.push({ col: 'erp_subcontractors', id: x.id, data: x })
        );
        currentMigrated.invoices.forEach((x) => migWritesV2.push({ col: 'erp_invoices', id: x.id, data: x }));
        currentMigrated.claims.forEach((x) => migWritesV2.push({ col: 'erp_claims', id: x.id, data: x }));
        currentMigrated.act19List.forEach((x) => migWritesV2.push({ col: 'erp_act19', id: x.id, data: x }));
        currentMigrated.vipChanges.forEach((x) => migWritesV2.push({ col: 'erp_vip', id: x.id, data: x }));
        currentMigrated.stockMovements.forEach((x) =>
          migWritesV2.push({ col: 'erp_stock_movements', id: x.id, data: x })
        );
        (currentMigrated.kssMappingRules || []).forEach((x) =>
          migWritesV2.push({ col: 'erp_kss_mappings', id: x.id, data: x })
        );
        currentMigrated.kssLimits.forEach((x) => migWritesV2.push({ col: 'erp_kss', id: x.id, data: x }));
        currentMigrated.gpsUnits.forEach((x) => migWritesV2.push({ col: 'erp_gps', id: x.id, data: x }));
        currentMigrated.cameraEvents.forEach((x) => migWritesV2.push({ col: 'erp_cameras', id: x.id, data: x }));
        currentMigrated.inspections.forEach((x) =>
          migWritesV2.push({ col: 'erp_inspections', id: x.id, data: x })
        );
        currentMigrated.notifications.forEach((x) =>
          migWritesV2.push({ col: 'erp_notifications', id: x.id, data: x })
        );
        currentMigrated.bankBatches.forEach((x) =>
          migWritesV2.push({ col: 'erp_bank_batches', id: x.id, data: x })
        );
        await this.commitBatch(migWritesV2);
        return currentMigrated;
      }

      return this.getSnapshot();
    }

    const seedIds = buildSeedIdSets();
    const preservedLiveIds = new Map<ErpCollectionName, Set<string>>();

    if (forceReset) {
      // Clear ONLY demo/seed/test docs, NEVER deleting or overwriting real 'live' ERP records
      // и НИКОГА не изтриваме/презаписваме erp_audit (строго append-only по firestore.rules)!
      for (const col of ALL_COLLECTIONS) {
        if (col === 'erp_spec_progress') continue;
        const snap = await getDocs(this.colRef(col));
        if (!snap.empty) {
          if (col === 'erp_audit') {
            preservedLiveIds.set(col, new Set(snap.docs.map((d) => d.id)));
            continue;
          }
          const liveSet = new Set<string>();
          let batch = writeBatch(this.db);
          let n = 0;
          for (const d of snap.docs) {
            if (
              (col === 'erp_meta' && d.id.startsWith('doc_counters_')) ||
              isProtectedLiveRecord(col, d.id, d.data(), seedIds)
            ) {
              liveSet.add(d.id);
              continue;
            }
            batch.delete(d.ref);
            n++;
            if (n >= 380) {
              await this.trackFn(batch.commit());
              batch = writeBatch(this.db);
              n = 0;
            }
          }
          if (liveSet.size > 0) preservedLiveIds.set(col, liveSet);
          if (n > 0) await this.trackFn(batch.commit());
        }
      }
    }

    const nextEpoch = (existingCfg?.demoEpoch || 0) + 1;
    const seed = buildDemoSeedState(nextEpoch);
    if (forceReset && existingCfg?.mode === 'live') {
      seed.settings.mode = 'live';
    }
    const writes: Array<{ col: ErpCollectionName; id: string; data: unknown }> = [];
    writes.push({ col: 'erp_meta', id: 'config', data: seed.settings });

    const pushArr = <T extends { id: string }>(col: ErpCollectionName, items: T[]) => {
      const liveSet = preservedLiveIds.get(col);
      items.forEach((item) => {
        if (liveSet?.has(item.id)) return;
        writes.push({ col, id: item.id, data: item });
      });
    };
    pushArr('erp_users', seed.users);
    pushArr('erp_sites', seed.sites);
    pushArr('erp_warehouses', seed.warehouses);
    pushArr('erp_brigades', seed.brigades);
    pushArr('erp_materials', seed.materials);
    pushArr('erp_inventory', seed.inventory);
    pushArr('erp_stock_movements', seed.stockMovements);
    pushArr('erp_dma', seed.dmaAssets);
    pushArr('erp_suppliers', seed.suppliers);
    pushArr('erp_offers', seed.offers);
    pushArr('erp_contracts', seed.contracts);
    pushArr('erp_requests', seed.requests);
    pushArr('erp_orders', seed.orders);
    pushArr('erp_deliveries', seed.deliveries);
    pushArr('erp_issues', seed.issueDocuments || []);
    pushArr('erp_invoices', seed.invoices);
    pushArr('erp_claims', seed.claims);
    pushArr('erp_concrete', seed.concreteBatches);
    pushArr('erp_rebar_scrap', seed.rebarScrap);
    pushArr('erp_subcontractors', seed.subcontractors);
    pushArr('erp_act19', seed.act19List);
    pushArr('erp_vip', seed.vipChanges);
    pushArr('erp_kss', seed.kssLimits);
    pushArr('erp_kss_mappings', seed.kssMappingRules || []);
    pushArr('erp_kss_revisions', seed.kssRevisions || []);
    pushArr('erp_schedule', seed.scheduleStages);
    pushArr('erp_gps', seed.gpsUnits);
    pushArr('erp_cameras', seed.cameraEvents);
    pushArr('erp_inspections', seed.inspections);
    pushArr('erp_drawings', seed.drawings);
    pushArr('erp_notifications', seed.notifications);
    pushArr('erp_audit', seed.auditLogs);
    seed.bankBatches.forEach((b) => writes.push({ col: 'erp_bank_batches', id: b.id, data: b }));
    seed.fuelMachineryLogs.forEach((f) => writes.push({ col: 'erp_fuel_machinery', id: f.id, data: f }));
    (seed.laborLogs || []).forEach((l) => writes.push({ col: 'erp_labor_logs', id: l.id, data: l }));
    const existingSpecIds = forceReset
      ? new Set((await getDocs(this.colRef('erp_spec_progress'))).docs.map((d) => d.id))
      : new Set<string>();
    Object.values(seed.specProgress).forEach((sp) => {
      if (forceReset && existingSpecIds.has(sp.code)) return;
      writes.push({ col: 'erp_spec_progress', id: sp.code, data: sp });
    });

    for (let i = 0; i < writes.length; i += 380) {
      const chunk = writes.slice(i, i + 380);
      const batch = writeBatch(this.db);
      for (const w of chunk) {
        const cleaned = stripUndefined(w.data) as Record<string, unknown>;
        const payload = SERVER_TIMESTAMP_COLLECTIONS.has(w.col)
          ? { ...cleaned, syncedAt: serverTimestamp() }
          : cleaned;
        batch.set(this.docRef(w.col, w.id), payload);
      }
      await this.trackFn(batch.commit());
    }

    if (forceReset) {
      const resetNow = new Date().toISOString();
      const resetAuditId = `AUD-RESET-${Date.now()}`;
      await this.trackFn(
        setDoc(this.docRef('erp_audit', resetAuditId), {
          id: resetAuditId,
          timestamp: resetNow,
          clientCapturedAt: resetNow,
          syncedAt: serverTimestamp(),
          actorId: 'USR-01',
          actorName: 'Евгени Георгиев',
          actorRole: 'okd',
          effectiveRole: 'okd',
          action: 'DEMO_DATA_RESET',
          module: 10,
          entityType: 'system',
          entityId: 'demo-seed',
          entityLabel: `Възстановени начални демо данни (цикъл ${nextEpoch}; запазени реалните записи)`,
          beforeSummary: 'тестовите записи са изчистени',
          afterSummary: `чисти начални данни, цикъл ${nextEpoch}`,
          recordOrigin: 'seed',
        })
      );
      return this.getSnapshot();
    }

    return seed;
  }

  async getSnapshot(): Promise<ErpStateSnapshot> {
    const results = await Promise.all(ALL_COLLECTIONS.map((c) => getDocs(this.colRef(c))));
    const byCol = new Map<ErpCollectionName, unknown[]>();
    ALL_COLLECTIONS.forEach((c, idx) => {
      byCol.set(
        c,
        results[idx].docs.map((d) => normalizeFirestoreTimestamps(d.data()))
      );
    });
    const metaDocs = results[ALL_COLLECTIONS.indexOf('erp_meta')].docs;
    const cfgDoc = metaDocs.find((d) => d.id === 'config');
    const cfg = (cfgDoc?.data() as GlobalSettings | undefined) || null;
    return buildErpSnapshotFromCollections(byCol, cfg);
  }

  /** Вътрешен кеш по колекции, поддържан директно от onSnapshot (без допълнителни getDocs четения) */
  private collectionCache = new Map<ErpCollectionName, unknown[]>();
  private metaConfigCache: GlobalSettings | null = null;
  private cacheReady = false;

  private buildSnapshotFromCache(): ErpStateSnapshot {
    return buildErpSnapshotFromCollections(this.collectionCache, this.metaConfigCache);
  }

  /** Последният кеширан snapshot от активните listeners (null, докато първоначалните колекции не са заредени) */
  getCachedSnapshot(): ErpStateSnapshot | null {
    return this.cacheReady ? this.buildSnapshotFromCache() : null;
  }

  subscribe(onChange: (snap: ErpStateSnapshot) => void): () => void {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const watched = ALL_COLLECTIONS.filter((c) => c !== 'erp_idempotency');
    const loaded = new Set<ErpCollectionName>();
    const emit = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!active || !this.cacheReady) return;
        try {
          onChange(this.buildSnapshotFromCache());
        } catch (err) {
          console.error('ERP snapshot build error:', err);
        }
      }, 60);
    };

    const unsubs = watched.map((col) =>
      onSnapshot(
        this.colRef(col),
        (qs) => {
          if (!active) return;
          this.collectionCache.set(
            col,
            qs.docs.map((d) => normalizeFirestoreTimestamps(d.data()))
          );
          if (col === 'erp_meta') {
            const cfgDoc = qs.docs.find((d) => d.id === 'config');
            this.metaConfigCache = (cfgDoc?.data() as GlobalSettings | undefined) || null;
          }
          loaded.add(col);
          if (!this.cacheReady && loaded.size === watched.length) {
            this.cacheReady = true;
          }
          emit();
        },
        (err) => console.warn(`ERP listener (${col}):`, err)
      )
    );

    return () => {
      active = false;
      this.cacheReady = false;
      if (timer) clearTimeout(timer);
      unsubs.forEach((u) => u());
    };
  }
}

/**
 * Сглобява ErpStateSnapshot от колекции (споделено между пълното четене и кеша на listeners).
 */
function buildErpSnapshotFromCollections(
  byCol: Map<ErpCollectionName, unknown[]>,
  cfg: GlobalSettings | null
): ErpStateSnapshot {
  const fallback = buildDemoSeedState(1);
  const settings = cfg || fallback.settings;
  const specArr = (byCol.get('erp_spec_progress') || []) as SpecProgressRecord[];
  const specProgress: Record<string, SpecProgressRecord> = {};
  specArr.forEach((s) => {
    specProgress[s.code] = s;
  });
  const byDesc = <T,>(arr: T[], key: (x: T) => string) =>
    [...arr].sort((a, b) => (key(b) || '').localeCompare(key(a) || ''));

  return migrateErpSnapshot({
    settings,
    users: (byCol.get('erp_users') || []) as ErpUser[],
    sites: (byCol.get('erp_sites') || []) as ErpSite[],
    warehouses: (byCol.get('erp_warehouses') || []) as ErpWarehouse[],
    brigades: (byCol.get('erp_brigades') || []) as ErpBrigade[],
    materials: (byCol.get('erp_materials') || []) as ErpMaterial[],
    inventory: (byCol.get('erp_inventory') || []) as ErpInventoryBalance[],
    stockMovements: byDesc((byCol.get('erp_stock_movements') || []) as ErpStockMovement[], (x) => x.createdAt),
    dmaAssets: (byCol.get('erp_dma') || []) as ErpDmaAsset[],
    suppliers: (byCol.get('erp_suppliers') || []) as ErpSupplier[],
    offers: (byCol.get('erp_offers') || []) as ErpOffer[],
    contracts: (byCol.get('erp_contracts') || []) as ErpContract[],
    requests: byDesc((byCol.get('erp_requests') || []) as ErpRequest[], (x) => x.createdAt),
    orders: byDesc((byCol.get('erp_orders') || []) as ErpOrder[], (x) => x.createdAt),
    deliveries: byDesc((byCol.get('erp_deliveries') || []) as ErpDelivery[], (x) => x.createdAt),
    issueDocuments: byDesc((byCol.get('erp_issues') || []) as ErpIssueDocument[], (x) => x.createdAt),
    invoices: (byCol.get('erp_invoices') || []) as ErpInvoice[],
    claims: byDesc((byCol.get('erp_claims') || []) as ErpClaim[], (x) => x.createdAt),
    concreteBatches: (byCol.get('erp_concrete') || []) as ErpConcreteBatch[],
    rebarScrap: (byCol.get('erp_rebar_scrap') || []) as ErpRebarScrapRecord[],
    subcontractors: (byCol.get('erp_subcontractors') || []) as ErpSubcontractor[],
    act19List: (byCol.get('erp_act19') || []) as ErpAct19[],
    vipChanges: (byCol.get('erp_vip') || []) as ErpVipChange[],
    kssLimits: (byCol.get('erp_kss') || []) as ErpKssLimit[],
    kssMappingRules: (byCol.get('erp_kss_mappings') || []) as ErpKssMappingRule[],
    kssRevisions: [...((byCol.get('erp_kss_revisions') || []) as ErpKssRevision[])].sort(
      (a, b) => b.version - a.version
    ),
    scheduleStages: [...((byCol.get('erp_schedule') || []) as ErpScheduleStage[])].sort(
      (a, b) => a.orderIndex - b.orderIndex
    ),
    gpsUnits: (byCol.get('erp_gps') || []) as ErpGpsUnit[],
    cameraEvents: (byCol.get('erp_cameras') || []) as ErpCameraEvent[],
    inspections: (byCol.get('erp_inspections') || []) as ErpInspection[],
    drawings: (byCol.get('erp_drawings') || []) as ErpDrawingRevision[],
    bankBatches: byDesc((byCol.get('erp_bank_batches') || []) as ErpBankBatch[], (x) => x.uploadedAt),
    fuelMachineryLogs: byDesc((byCol.get('erp_fuel_machinery') || []) as ErpFuelMachineryLog[], (x) => x.date),
    laborLogs: byDesc((byCol.get('erp_labor_logs') || []) as ErpLaborLog[], (x) => x.date),
    notifications: byDesc((byCol.get('erp_notifications') || []) as ErpNotification[], (x) => x.createdAt),
    auditLogs: byDesc((byCol.get('erp_audit') || []) as ErpAuditLogEntry[], (x) => x.timestamp),
    specProgress,
    idempotencyKeys: ((byCol.get('erp_idempotency') || []) as Array<{ id: string }>).map((x) => x.id),
  });
}
