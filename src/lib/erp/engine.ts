import {
  defaultVatNumberFromEik,
  findDuplicateEik,
  nextDmaCode,
  nextMaterialCode,
  nextSiteAndWarehouseCode,
  nextSubcontractorCode,
  nextSupplierCode,
  normalizeCameraEventStructured,
  normalizeEik,
  resolveKnownVehicleOwner,
  sanitizeAlarmTextBg,
} from './codeGenerator';
import { evaluateSiteGeofence } from './geofence';
import {
  autoDistributeBySiteLevels,
  compute14DayScheduleRadar,
  evaluateRawKssRows,
  evaluateScheduleUnlockPhase,
  extractElevationsFromText,
  matchSiteLevelFromText,
  normalizeKssText,
  normalizeScheduleTaskName,
  normalizeUnit,
  resolveUnitConversionFactor,
  validateLevelBreakdownRow,
  type KssLiveValuationReport,
  type RawKssInputRow,
  type ScheduleImportRowInput,
} from './kssMapping';
import {
  analyzeBulkImportRows,
  type BulkImportTarget,
} from './universalDocReader';
import {
  assertAuthorized,
  getLockedSiteIdForRole,
  isEmploymentAccessActive,
  isErpOwnerActor,
  resolveEffectiveRole,
} from './rbac';
import { guessOpeningStockCategory, type OpeningStockItem } from './openingStockImport';
import {
  mapVitaniaMachineDmaCategory,
  VITANIA_MACHINES_95,
  type VitaniaMachineRow,
} from './vitaniaMachinesImport';
import type { ErpCollectionName, ErpRepository, ErpTx } from './repository';
import { buildDemoSeedState } from './seed';
import {
  addDaysIso,
  computeInvoiceVatBreakdown,
  getInvoiceGrossAmount,
  normalizeInvoiceVat,
  validateBulgarianEik,
  validateVatNumber,
} from './vatAndBank';
import {
  type ActionKind,
  type ActorContext,
  type AnprDirectionZone,
  type AnprEventType,
  type ClaimDiscrepancyType,
  type DocumentLineItem,
  type DocumentLineStatus,
  type ErpInspectionItem,
  type InvoiceDocType,
  type InvoicePriceMode,
  type InvoiceVatRegime,
  type PrescriptionStatus,
  type ScrapCause,
  type TransferSubMode,
  type ErpAct19,
  type ErpAct19LineItem,
  type ErpAuditLogEntry,
  type ErpBankBatch,
  type ErpBankBatchRow,
  type ErpBrigade,
  type ErpCameraEvent,
  type ErpClaim,
  type ErpConcreteBatch,
  type ErpContract,
  type ErpContractAttachment,
  type ErpContractFrameworkItem,
  type ErpDelivery,
  type ErpDmaAsset,
  type ErpDrawingRevision,
  type ErpFuelMachineryLog,
  type ErpGpsUnit,
  type GpsEventItem,
  type ErpInspection,
  type ErpInventoryBalance,
  type ErpInvoice,
  type ErpIssueDocument,
  type ErpKssLimit,
  type ErpKssMappingRule,
  type ErpKssRevision,
  type ErpLaborLog,
  type ErpMaterial,
  type ErpNotification,
  type ErpOffer,
  type ErpOfferLineItem,
  type ErpOrder,
  type ErpRampAttachment,
  type ErpRebarScrapRecord,
  type ErpRequest,
  type ErpScheduleStage,
  type ErpSite,
  type ErpStateSnapshot,
  type ErpStockMovement,
  type ErpSubcontractor,
  type ErpSupplier,
  type ErpTaskProgressOverride,
  type ErpUser,
  type ErpVipBlockedMaterial,
  type ErpVipChange,
  type ErpVipReplacementItem,
  type ErpWarehouse,
  type GlobalSettings,
  InsufficientStockError,
  type InvoiceApprovalStatus,
  type KssMappingKind,
  DuplicateOperationError,
  type ModuleNumber,
  NotFoundError,
  type OrderItem,
  type OrderStatus,
  PermissionError,
  type RecordOrigin,
  type RequestStatus,
  type RoleId,
  type SpecImplStatus,
  ValidationError,
} from './types';

/**
 * Проверява дали дадена фактура е валидно одобрена за банково плащане (ТЗ v7.2, т. 2.12 / т. 10.6):
 * 1) Тройната сверка е `matched` (НЕ е `mismatch_hold` и НЕ е `pending_review`);
 * 2) Не е блокирана по рекламация (`paymentStatus !== 'blocked_claim'`);
 * 3) Има изрично одобрение (`approvalStatus === 'approved' | 'urgent_approved'`),
 *    или при мигриран стар запис без `approvalStatus` — `paymentStatus === 'urgent'`.
 */
export function isInvoiceApprovedForPayment(inv: ErpInvoice): boolean {
  if (inv.threeWayMatch.status !== 'matched') return false;
  if (inv.paymentStatus === 'blocked_claim') return false;
  if (inv.approvalStatus === 'approved' || inv.approvalStatus === 'urgent_approved') {
    return true;
  }
  return inv.approvalStatus === undefined && inv.paymentStatus === 'urgent';
}

export function filterEntityAuditLogs(
  auditLogs: ErpAuditLogEntry[],
  entityId: string,
  entityCode?: string
): ErpAuditLogEntry[] {
  const codeNorm = (entityCode || '').trim().toLowerCase();
  return auditLogs
    .filter((a) => {
      if (a.entityId === entityId) return true;
      if (codeNorm && (a.entityLabel || '').toLowerCase().includes(codeNorm)) return true;
      return false;
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/**
 * 100% обратна съвместимост между нови многоредови документи (`doc.items`)
 * и съществуващи едноредови записи в Firestore/seed (`ErpRequest`, `ErpDelivery`,
 * `ErpOrder`, `ErpIssueDocument`, `ErpStockMovement`).
 */
export function getDocumentLines(
  doc:
    | Partial<ErpRequest>
    | Partial<ErpDelivery>
    | Partial<ErpOrder>
    | Partial<ErpIssueDocument>
    | Partial<ErpStockMovement>
    | Partial<ErpClaim>
    | null
    | undefined,
  materials?: ErpMaterial[]
): DocumentLineItem[] {
  if (!doc) return [];
  const matMap = new Map((materials || []).map((m) => [m.id, m]));

  // 1) Multi-line DocumentLineItem[] (Request, Delivery, Transfer, IssueDocument, Claim/Scrap)
  const rawItems = (doc as { items?: unknown[] }).items;
  if (Array.isArray(rawItems) && rawItems.length > 0) {
    return rawItems.map((raw, idx) => {
      const it = raw as Record<string, unknown>;
      const matId = String(it.materialId || '');
      const mat = matMap.get(matId);
      const qtyRequested = it.qtyRequested !== undefined ? Number(it.qtyRequested) : undefined;
      const qtyOrdered = it.qtyOrdered !== undefined ? Number(it.qtyOrdered) : undefined;
      const qtyDelivered = it.qtyDelivered !== undefined ? Number(it.qtyDelivered) : undefined;
      const qtyClaimed = it.qtyClaimed !== undefined ? Number(it.qtyClaimed) : undefined;
      const qtyReceived =
        it.qtyReceived !== undefined
          ? Number(it.qtyReceived)
          : qtyDelivered !== undefined
            ? qtyDelivered
            : undefined;
      const qtyIssued = it.qtyIssued !== undefined ? Number(it.qtyIssued) : undefined;
      const unitPriceEur =
        it.unitPriceEur !== undefined ? Number(it.unitPriceEur) : mat?.unitPriceEur || 0;
      const effectiveQty =
        qtyClaimed ?? qtyIssued ?? qtyReceived ?? qtyRequested ?? qtyOrdered ?? 0;
      const lineTotalEur =
        it.lineTotalEur !== undefined
          ? Number(it.lineTotalEur)
          : Math.round(effectiveQty * unitPriceEur * 100) / 100;
      return {
        lineId: String(it.lineId || `LN-${idx + 1}`),
        materialId: matId,
        code: String(it.code || mat?.code || matId),
        materialName: String(it.materialName || mat?.name || matId),
        unit: String(it.unit || mat?.unit || 'бр.'),
        qtyRequested,
        qtyOrdered,
        qtyReceived,
        qtyIssued,
        qtyDelivered,
        qtyClaimed,
        discrepancyType: it.discrepancyType as ClaimDiscrepancyType | undefined,
        isPartialRoll: it.isPartialRoll !== undefined ? Boolean(it.isPartialRoll) : undefined,
        openRollPhotoName: it.openRollPhotoName ? String(it.openRollPhotoName) : undefined,
        unitPriceEur,
        lineTotalEur,
        buyerGroup: String(it.buyerGroup || mat?.buyerRoleOwner || '') || undefined,
        stageId: it.stageId ? String(it.stageId) : undefined,
        wbsCode: it.wbsCode ? String(it.wbsCode) : undefined,
        levelCode: it.levelCode ? String(it.levelCode) : undefined,
        lineStatus: (it.lineStatus as DocumentLineStatus) || 'ok',
        reason: it.reason ? String(it.reason) : undefined,
        note: it.note ? String(it.note) : undefined,
        claimId: it.claimId ? String(it.claimId) : undefined,
      };
    });
  }

  // 2) Legacy single-line fallback
  const matId = (doc as { materialId?: string }).materialId;
  if (!matId) return [];
  const mat = matMap.get(matId);
  const unit = String((doc as { unit?: string }).unit || mat?.unit || 'бр.');
  const qtyReq = (doc as Partial<ErpRequest>).quantity;
  const qtyExp = (doc as Partial<ErpDelivery>).qtyExpected;
  const qtyRec = (doc as Partial<ErpDelivery>).qtyReceived;
  const qtyDelta = (doc as Partial<ErpStockMovement>).qtyDelta;
  const qtyClaim = (doc as Partial<ErpClaim>).qty;
  const claimAmt = (doc as Partial<ErpClaim>).amountEur;
  const unitPriceEur =
    (doc as Partial<ErpStockMovement>).unitCostEur ??
    (claimAmt !== undefined && qtyClaim && qtyClaim > 0
      ? Math.round((claimAmt / qtyClaim) * 100) / 100
      : mat?.unitPriceEur ?? 0);
  const effectiveQty =
    qtyClaim ?? qtyRec ?? qtyReq ?? (qtyDelta !== undefined ? Math.abs(Number(qtyDelta)) : 0);
  const hasDamage = Boolean((doc as Partial<ErpDelivery>).hasDamage);
  const hasShortage = qtyExp !== undefined && qtyRec !== undefined && qtyRec < qtyExp;
  const claimId = (doc as Partial<ErpDelivery>).claimId;

  return [
    {
      lineId: 'LN-1',
      materialId: matId,
      code: mat?.code || matId,
      materialName: mat?.name || matId,
      unit,
      qtyRequested: qtyReq !== undefined ? Number(qtyReq) : undefined,
      qtyOrdered: qtyExp !== undefined ? Number(qtyExp) : undefined,
      qtyReceived: qtyRec !== undefined ? Number(qtyRec) : undefined,
      qtyIssued: qtyDelta !== undefined && Number(qtyDelta) < 0 ? Math.abs(Number(qtyDelta)) : undefined,
      qtyClaimed: qtyClaim !== undefined ? Number(qtyClaim) : undefined,
      unitPriceEur,
      lineTotalEur:
        claimAmt ??
        (doc as Partial<ErpStockMovement>).totalCostEur ??
        Math.round(effectiveQty * unitPriceEur * 100) / 100,
      buyerGroup:
        (doc as Partial<ErpRequest>).buyerGroup || mat?.buyerRoleOwner || undefined,
      stageId: (doc as { stageId?: string }).stageId,
      levelCode: (doc as { levelCode?: string }).levelCode,
      lineStatus: hasDamage || hasShortage || claimId ? 'claim_flagged' : 'ok',
      reason: (doc as Partial<ErpDelivery>).damageNotes || (doc as Partial<ErpStockMovement>).reason,
      note: (doc as Partial<ErpRequest>).comment,
      claimId,
    },
  ];
}

export interface ThreeWayMatchLineInput {
  materialId?: string;
  materialName?: string;
  orderedQty: number;
  receivedQty: number;
  invoicedQty: number;
  unitPriceEur: number;
  contractPriceEur?: number;
}

export interface ThreeWayMatchEvaluation {
  status: 'matched' | 'mismatch_hold';
  isMismatch: boolean;
  badgeLabel: string;
  tone: 'green' | 'red';
  totalOrderedQty: number;
  totalReceivedQty: number;
  totalInvoicedQty: number;
  orderTotalEur: number;
  invoiceTotalEur: number;
  varianceEur: number;
  hasQtyMismatch: boolean;
  hasPriceMismatch: boolean;
  hasAmountMismatch: boolean;
  reasons: string[];
}

/**
 * Единна функция за оценка на Тройната сверка (Поръчка = Приемане = Фактура).
 * Използва се едновременно от горния статус-бадж, долната обобщителна лента и бекенда:
 * всяко отклонение в количество ИЛИ в цена/сума (положително или отрицателно, напр. €-100)
 * извън допустимия толеранс задължително връща `mismatch_hold` / НЕСЪОТВЕТСТВИЕ.
 */
export function evaluateThreeWayMatchSummary(input: {
  lines: ThreeWayMatchLineInput[];
  hasLinkedOrder?: boolean;
  hasLinkedDelivery?: boolean;
  hasDamage?: boolean;
  toleranceEur?: number;
  explicitOrderTotalEur?: number;
  explicitInvoiceTotalEur?: number;
}): ThreeWayMatchEvaluation {
  const toleranceEur = input.toleranceEur ?? 1;
  const reasons: string[] = [];

  let totalOrderedQty = 0;
  let totalReceivedQty = 0;
  let totalInvoicedQty = 0;
  let computedOrderTotalEur = 0;
  let computedInvoiceTotalEur = 0;
  let hasQtyMismatch = false;
  let hasPriceMismatch = false;

  for (const l of input.lines) {
    const ordQty = Number(l.orderedQty || 0);
    const recQty = Number(l.receivedQty || 0);
    const invQty = Number(l.invoicedQty || 0);
    const invPrice = Number(l.unitPriceEur || 0);
    const refPrice = Number(l.contractPriceEur ?? invPrice);

    totalOrderedQty += ordQty;
    totalReceivedQty += recQty;
    totalInvoicedQty += invQty;
    computedOrderTotalEur += ordQty * refPrice;
    computedInvoiceTotalEur += invQty * invPrice;

    const label = l.materialName || l.materialId || 'Позиция';
    if (input.hasLinkedOrder !== false && Math.abs(invQty - ordQty) > 0.01) {
      hasQtyMismatch = true;
      reasons.push(`${label}: к-во фактура (${invQty}) ≠ поръчано (${ordQty})`);
    }
    if (input.hasLinkedDelivery && Math.abs(invQty - recQty) > 0.01) {
      hasQtyMismatch = true;
      reasons.push(`${label}: к-во фактура (${invQty}) ≠ прието (${recQty})`);
    }
    if (input.hasLinkedOrder !== false && refPrice > 0 && Math.abs(invPrice - refPrice) > Math.max(0.01, refPrice * 0.005)) {
      hasPriceMismatch = true;
      reasons.push(
        `${label}: фактурна цена €${Math.round(invPrice * 100) / 100} ≠ договорна/ПОР €${Math.round(refPrice * 100) / 100}`
      );
    }
  }

  const orderTotalEur = Math.round((input.explicitOrderTotalEur ?? computedOrderTotalEur) * 100) / 100;
  const invoiceTotalEur = Math.round((input.explicitInvoiceTotalEur ?? computedInvoiceTotalEur) * 100) / 100;
  const varianceEur = Math.round((invoiceTotalEur - orderTotalEur) * 100) / 100;
  const hasOrderReference = input.hasLinkedOrder !== false || input.explicitOrderTotalEur !== undefined;
  const hasAmountMismatch = hasOrderReference && Math.abs(varianceEur) > toleranceEur;
  if (hasAmountMismatch) {
    reasons.push(`Отклонение в сумата: €${varianceEur.toFixed(2)} (толеранс ±€${toleranceEur.toFixed(2)})`);
  }
  if (input.hasDamage) {
    reasons.push('Отбелязана щета / рекламация при доставка');
  }

  const isMismatch = hasQtyMismatch || hasPriceMismatch || hasAmountMismatch || Boolean(input.hasDamage);
  return {
    status: isMismatch ? 'mismatch_hold' : 'matched',
    isMismatch,
    badgeLabel: isMismatch
      ? 'НЕСЪОТВЕТСТВИЕ (БЛОКИРАНА / MISMATCH HOLD)'
      : 'Тройна сверка: СЪВПАДА',
    tone: isMismatch ? 'red' : 'green',
    totalOrderedQty: Math.round(totalOrderedQty * 1000) / 1000,
    totalReceivedQty: Math.round(totalReceivedQty * 1000) / 1000,
    totalInvoicedQty: Math.round(totalInvoicedQty * 1000) / 1000,
    orderTotalEur,
    invoiceTotalEur,
    varianceEur,
    hasQtyMismatch,
    hasPriceMismatch,
    hasAmountMismatch,
    reasons,
  };
}

let uidCounter = 0;

function uid(prefix: string): string {
  uidCounter = (uidCounter + 1) % 1000000;
  const ts = Date.now().toString(36).toUpperCase();
  const seq = uidCounter.toString(36).padStart(4, '0').toUpperCase();
  return `${prefix}-${ts}${seq}`;
}

type AnnualDocCodePrefix =
  | 'ЗП'
  | 'ПОР'
  | 'ДОС'
  | 'РМП'
  | 'ИЗП'
  | 'RFQ'
  | 'РК'
  | 'БРК'
  | 'ЩТ'
  | 'НСМР'
  | 'ТРФ'
  | 'РК-ТР'
  | 'А19'
  | 'А19-XLS'
  | 'ОФ'
  | 'РД'
  | 'BT'
  | 'VIP'
  | 'СКР'
  | 'ОТП'
  | 'АРМ'
  | 'ИНВ-ABC'
  | 'ИНСП'
  | 'ТРУД'
  | 'ВНМ';

type ContinuousDocCodePrefix = 'СФ' | 'Ф' | 'РКО' | 'ПЛ';

type DocCodePrefix = AnnualDocCodePrefix | ContinuousDocCodePrefix;

export interface DocPrefixSpec {
  prefix: DocCodePrefix;
  nameBg: string;
  scope: 'annual' | 'continuous';
  formatExample: string;
  counterDocPattern: string;
}

export const DOC_PREFIX_CATALOG: DocPrefixSpec[] = [
  { prefix: 'ЗП', nameBg: 'Заявка за покупка от терен', scope: 'annual', formatExample: 'ЗП-2026-0865', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ПОР', nameBg: 'Поръчка към доставчик', scope: 'annual', formatExample: 'ПОР-2026-0304', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ДОС', nameBg: 'Прием на доставка на рампа', scope: 'annual', formatExample: 'ДОС-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'РМП', nameBg: 'Рампа протокол от таблет (Фаза 1)', scope: 'annual', formatExample: 'РМП-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ИЗП', nameBg: 'Многоредово изписване към бригада', scope: 'annual', formatExample: 'ИЗП-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'RFQ', nameBg: 'Пакетно офертно запитване от КСС', scope: 'annual', formatExample: 'RFQ-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'РК', nameBg: 'Рекламация към доставчик', scope: 'annual', formatExample: 'РК-2026-0094', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'БРК', nameBg: 'Протокол за брак / фира', scope: 'annual', formatExample: 'БРК-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ЩТ', nameBg: 'Щета / преправка от бригада', scope: 'annual', formatExample: 'ЩТ-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'НСМР', nameBg: 'Непредвидено СМР', scope: 'annual', formatExample: 'НСМР-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ТРФ', nameBg: 'Вътрешен складов трансфер', scope: 'annual', formatExample: 'ТРФ-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'РК-ТР', nameBg: 'Рекламация при липса по трансфер', scope: 'annual', formatExample: 'РК-ТР-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'А19', nameBg: 'Протокол Акт 19', scope: 'annual', formatExample: 'А19-2026-0042', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'А19-XLS', nameBg: 'Импортиран Акт 19 от Excel', scope: 'annual', formatExample: 'А19-XLS-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ТРУД', nameBg: 'Сменен отчет за собствен труд на бригада', scope: 'annual', formatExample: 'ТРУД-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ВНМ', nameBg: 'Вътрешен наем на собствен кофраж / ДМА', scope: 'annual', formatExample: 'ВНМ-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ОФ', nameBg: 'Оферта в Офертен трезор', scope: 'annual', formatExample: 'ОФ-2026-0162', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'РД', nameBg: 'Рамков / подизпълнителски договор', scope: 'annual', formatExample: 'РД-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'BT', nameBg: 'Партида бетон (т. 5.1)', scope: 'annual', formatExample: 'BT-2026-0012', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'VIP', nameBg: 'VIP клиентска промяна', scope: 'annual', formatExample: 'VIP-2026-0019', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'СКР', nameBg: 'Протокол за извозване на скрап', scope: 'annual', formatExample: 'СКР-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ОТП', nameBg: 'Контейнер за строителен отпадък', scope: 'annual', formatExample: 'ОТП-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'АРМ', nameBg: 'Арматурен баланс и отчет', scope: 'annual', formatExample: 'АРМ-2026-0001', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ИНВ-ABC', nameBg: 'Сляпа ABC инвентаризация', scope: 'annual', formatExample: 'ИНВ-ABC-2026-0020', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'ИНСП', nameBg: 'Теренна ОКД инспекция', scope: 'annual', formatExample: 'ИНСП-2026-0072', counterDocPattern: 'erp_meta/doc_counters_{year}' },
  { prefix: 'СФ', nameBg: 'Счетоводен партиден № за входяща фактура (непрекъснат)', scope: 'continuous', formatExample: 'СФ-000001', counterDocPattern: 'erp_meta/doc_counters_continuous' },
  { prefix: 'Ф', nameBg: 'Непрекъснат фактурен номер при автономерация', scope: 'continuous', formatExample: 'Ф-0000000001', counterDocPattern: 'erp_meta/doc_counters_continuous' },
  { prefix: 'РКО', nameBg: 'Разходен касов ордер / покупка в брой (непрекъснат)', scope: 'continuous', formatExample: 'РКО-000001', counterDocPattern: 'erp_meta/doc_counters_continuous' },
  { prefix: 'ПЛ', nameBg: 'Платежен документ при разплащане (непрекъснат)', scope: 'continuous', formatExample: 'ПЛ-000001', counterDocPattern: 'erp_meta/doc_counters_continuous' },
];

interface DocCountersDoc {
  id: string;
  year?: number;
  counters: Record<string, number>;
  updatedAt: string;
}

const SEED_DOC_FLOORS_2026: Record<string, number> = {
  'ЗП': 864,
  'ПОР': 303,
  'ДОС': 0,
  'РМП': 0,
  'ИЗП': 0,
  'RFQ': 0,
  'РК': 93,
  'БРК': 0,
  'ЩТ': 0,
  'НСМР': 0,
  'ТРФ': 0,
  'РК-ТР': 0,
  'А19': 41,
  'А19-XLS': 0,
  'ОФ': 161,
  'РД': 1,
  'BT': 11,
  'VIP': 18,
  'СКР': 0,
  'ОТП': 0,
  'АРМ': 0,
  'ИНВ-ABC': 19,
  'ИНСП': 71,
};

const SEED_DOC_FLOORS_CONTINUOUS: Record<string, number> = {
  'СФ': 0,
  'Ф': 0,
  'РКО': 0,
  'ПЛ': 0,
};

function nowIso(): string {
  return new Date().toISOString();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Среднопретеглена складова цена (WAC) при заприхождаване на `qtyIn` по `unitCostIn`.
 * Старата наличност се оценява по `avgUnitCostEur` (или каталожна цена за мигрирани записи).
 */
export function applyWacReceipt(
  existing: ErpInventoryBalance | null | undefined,
  qtyIn: number,
  unitCostIn: number,
  fallbackUnitCost: number
): { qty: number; avgUnitCostEur: number; totalValueEur: number } {
  const rawQty = Number(existing?.qty || 0);
  const oldQty = Math.max(0, rawQty);
  const oldAvg = existing?.avgUnitCostEur ?? fallbackUnitCost;
  const wacQty = round2(oldQty + qtyIn);
  const newTotalVal = round2(oldQty * oldAvg + qtyIn * unitCostIn);
  const newAvg = wacQty > 0 ? round2(newTotalVal / wacQty) : round2(unitCostIn);
  const balance = round2(rawQty + qtyIn);
  return {
    qty: balance,
    avgUnitCostEur: newAvg,
    totalValueEur: rawQty >= 0 ? newTotalVal : round2(Math.max(0, balance) * newAvg),
  };
}

/**
 * Сторно на складово движение: възстановява проследимата стойност на наличността
 * по оригиналната единична цена (`orig.unitCostEur`).
 */
export function computeStornoValuation(
  existing: ErpInventoryBalance | null | undefined,
  delta: number,
  origUnitCost: number
): { avgUnitCostEur: number; totalValueEur: number } {
  if (delta >= 0) {
    const w = applyWacReceipt(existing, delta, origUnitCost, origUnitCost);
    return { avgUnitCostEur: w.avgUnitCostEur, totalValueEur: w.totalValueEur };
  }
  const curQty = Number(existing?.qty || 0);
  const curAvg = existing?.avgUnitCostEur ?? origUnitCost;
  const curVal = existing?.totalValueEur ?? round2(Math.max(0, curQty) * curAvg);
  const nextQty = round2(curQty + delta);
  const nextVal = Math.max(0, round2(curVal + delta * origUnitCost));
  return {
    avgUnitCostEur: nextQty > 0 ? round2(nextVal / nextQty) : round2(curAvg),
    totalValueEur: nextQty > 0 ? nextVal : 0,
  };
}

/** Блокира само структурно невалиден ЕИК (не 9 или 13 цифри); контролната цифра се проверява като предупреждение. */
function assertEikFormat(eik: string): void {
  const normalized = (eik || '').replace(/\s+/g, '').replace(/^BG/i, '');
  if (!/^(\d{9}|\d{13})$/.test(normalized)) {
    throw new ValidationError(`ЕИК „${eik}“ трябва да съдържа точно 9 или 13 цифри.`);
  }
}

/**
 * Изписване / трансфер-изход по среднопретеглена цена на склада-източник.
 */
export function applyWacIssue(
  existing: ErpInventoryBalance | null | undefined,
  qtyOut: number,
  fallbackUnitCost: number
): { unitCostEur: number; totalCostEur: number; qty: number; avgUnitCostEur: number; totalValueEur: number } {
  const unitCostEur = round2(existing?.avgUnitCostEur ?? fallbackUnitCost);
  const nextQty = round2(Number(existing?.qty || 0) - qtyOut);
  return {
    unitCostEur,
    totalCostEur: round2(qtyOut * unitCostEur),
    qty: nextQty,
    avgUnitCostEur: unitCostEur,
    totalValueEur: round2(Math.max(0, nextQty) * unitCostEur),
  };
}

function daysBetween(plannedIso: string, forecastIso: string): number {
  const a = new Date(plannedIso).getTime();
  const b = new Date(forecastIso).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function daysUntil(isoDate: string): number {
  const target = new Date(isoDate).getTime();
  const ref = new Date().getTime();
  if (Number.isNaN(target)) return 999;
  return Math.round((target - ref) / (1000 * 60 * 60 * 24));
}

export class ErpEngine {
  constructor(private repo: ErpRepository) {}

  private async runOriginTx<R>(
    ctx: ActorContext,
    fn: (tx: ErpTx) => Promise<R>
  ): Promise<R> {
    const liveSettings = await this.repo.getSettings();
    const effectiveMode = liveSettings?.mode || ctx.systemMode;
    const opOrigin: RecordOrigin = effectiveMode === 'live' ? 'live' : 'demo_test';

    return this.repo.runTransaction(async (rawTx) => {
      const originByKey = new Map<string, RecordOrigin | undefined>();
      const tx: ErpTx = {
        get: async <T>(col: ErpCollectionName, id: string): Promise<T | null> => {
          const rec = await rawTx.get<T>(col, id);
          if (rec && typeof rec === 'object' && 'recordOrigin' in rec) {
            originByKey.set(
              `${col}/${id}`,
              (rec as { recordOrigin?: RecordOrigin }).recordOrigin
            );
          }
          return rec;
        },
        set: <T>(col: ErpCollectionName, id: string, data: T): void => {
          if (
            col !== 'erp_meta' &&
            col !== 'erp_spec_progress' &&
            col !== 'erp_idempotency' &&
            data &&
            typeof data === 'object' &&
            !Array.isArray(data)
          ) {
            const existingOrigin =
              originByKey.get(`${col}/${id}`) ||
              (data as { recordOrigin?: RecordOrigin }).recordOrigin;
            const resolvedOrigin: RecordOrigin =
              opOrigin === 'live' || existingOrigin === 'live' ? 'live' : 'demo_test';
            (data as { recordOrigin?: RecordOrigin }).recordOrigin = resolvedOrigin;
            rawTx.set(col, id, { ...data, recordOrigin: resolvedOrigin });
            return;
          }
          rawTx.set(col, id, data);
        },
        mirrorSiteToMrControl: rawTx.mirrorSiteToMrControl,
        docYearOverride: ctx.docYearOverride,
      };
      return fn(tx);
    });
  }

  private async ensureIdempotency(tx: ErpTx, key?: string): Promise<void> {
    if (!key) return;
    const existing = await tx.get<{ id: string }>('erp_idempotency', key);
    if (existing) {
      throw new DuplicateOperationError(
        `Операцията с ключ „${key}“ вече е изпълнена. Повторното изпращане е блокирано.`
      );
    }
    tx.set('erp_idempotency', key, { id: key, createdAt: nowIso() });
  }

  /**
   * Gapless per-document-type sequential numbering backed by `erp_meta`.
   * Executes inside the caller's ACID transaction (`tx.get` + `tx.set`).
   * - Annual internal documents: `PREFIX-YYYY-0001` (`erp_meta/doc_counters_${year}`)
   * - Continuous accounting/cash documents (invoices, RKO/cash, payment orders):
   *   `PREFIX-000001` (`erp_meta/doc_counters_continuous`, never resets across years).
   */
  private async nextDocCode(
    tx: ErpTx,
    prefix: DocCodePrefix,
    opts?: {
      mode?: 'annual' | 'continuous';
      padWidth?: number;
      yearOverride?: number;
    }
  ): Promise<string> {
    const mode =
      opts?.mode ??
      (prefix === 'СФ' || prefix === 'Ф' || prefix === 'РКО' || prefix === 'ПЛ'
        ? 'continuous'
        : 'annual');
    const padWidth = opts?.padWidth ?? (mode === 'continuous' ? 6 : 4);

    const cfg = await tx.get<GlobalSettings>('erp_meta', 'config');
    const customPrefixes = cfg?.numberingPrefixes;
    const displayPrefix =
      (prefix === 'ЗП' && customPrefixes?.request?.trim()) ||
      (prefix === 'ПОР' && customPrefixes?.order?.trim()) ||
      (prefix === 'ДОС' && customPrefixes?.delivery?.trim()) ||
      (prefix === 'Ф' && customPrefixes?.invoice?.trim()) ||
      (prefix === 'А19' && customPrefixes?.act19?.trim()) ||
      prefix;

    if (mode === 'continuous') {
      const counterId = 'doc_counters_continuous';
      const existing = await tx.get<DocCountersDoc>('erp_meta', counterId);
      const counters: Record<string, number> = { ...(existing?.counters || {}) };
      const defaultFloor = SEED_DOC_FLOORS_CONTINUOUS[prefix] ?? 0;
      const current = typeof counters[prefix] === 'number' ? counters[prefix] : defaultFloor;
      const next = current + 1;
      counters[prefix] = next;
      tx.set<DocCountersDoc>('erp_meta', counterId, {
        id: counterId,
        counters,
        updatedAt: nowIso(),
      });
      return `${displayPrefix}-${String(next).padStart(padWidth, '0')}`;
    }

    const year = opts?.yearOverride ?? tx.docYearOverride ?? new Date().getFullYear();
    const counterId = `doc_counters_${year}`;
    const existing = await tx.get<DocCountersDoc>('erp_meta', counterId);
    const counters: Record<string, number> = { ...(existing?.counters || {}) };
    const defaultFloor = year === 2026 ? (SEED_DOC_FLOORS_2026[prefix] ?? 0) : 0;
    const current = typeof counters[prefix] === 'number' ? counters[prefix] : defaultFloor;
    const next = current + 1;
    counters[prefix] = next;
    tx.set<DocCountersDoc>('erp_meta', counterId, {
      id: counterId,
      year,
      counters,
      updatedAt: nowIso(),
    });
    return `${displayPrefix}-${year}-${String(next).padStart(padWidth, '0')}`;
  }

  private pushAudit(
    tx: ErpTx,
    ctx: ActorContext,
    effectiveRole: RoleId,
    opts: {
      action: string;
      module: ModuleNumber;
      entityType: string;
      entityId: string;
      entityLabel: string;
      siteId?: string;
      beforeSummary: string;
      afterSummary: string;
      reason?: string;
      flagAnomaly?: boolean;
      clientCapturedAt?: string;
      aiAssisted?: boolean;
      aiModel?: string;
      aiConfidencePct?: number;
    }
  ): ErpAuditLogEntry {
    const ts = nowIso();
    const isAi = opts.aiAssisted ?? ctx.aiAssisted;
    const modelName = opts.aiModel ?? ctx.aiModel;
    const confPct = opts.aiConfidencePct ?? ctx.aiConfidencePct;
    const entry: ErpAuditLogEntry = {
      id: uid('AUD'),
      timestamp: ts,
      clientCapturedAt: opts.clientCapturedAt || ctx.clientCapturedAt || ts,
      actorId: ctx.actorId,
      actorName: ctx.actorName,
      actorRole: ctx.realRole,
      effectiveRole,
      action: opts.action,
      module: opts.module,
      entityType: opts.entityType,
      entityId: opts.entityId,
      entityLabel: opts.entityLabel,
      siteId: opts.siteId,
      beforeSummary: opts.beforeSummary,
      afterSummary: opts.afterSummary,
      reason: opts.reason,
      flagAnomaly: opts.flagAnomaly,
      ...(isAi ? { aiAssisted: true } : {}),
      ...(modelName ? { aiModel: modelName } : {}),
      ...(confPct !== undefined ? { aiConfidencePct: confPct } : {}),
    };
    tx.set('erp_audit', entry.id, entry);
    return entry;
  }

  /** Предупреждение (аларма) при невалидна контролна цифра на ЕИК или невалиден ДДС номер на контрагент */
  private warnInvalidEikInTx(
    tx: ErpTx,
    kind: 'supplier' | 'subcontractor',
    name: string,
    eik: string,
    vatNumber?: string
  ): void {
    const eikCheck = validateBulgarianEik(eik);
    const vatCheck = vatNumber?.trim() ? validateVatNumber(vatNumber, eik) : null;
    if (eikCheck.valid && (!vatCheck || vatCheck.valid)) return;
    const label = kind === 'supplier' ? 'доставчик' : 'подизпълнител';
    this.pushNotification(tx, {
      icon: 'alert',
      tone: 'amber',
      title: `Невалидна контролна цифра на ЕИК/ДДС: ${name.trim()}`,
      desc: [
        !eikCheck.valid ? `ЕИК ${eikCheck.normalized}: ${eikCheck.error}` : '',
        vatCheck && !vatCheck.valid ? `ДДС № ${vatCheck.normalized}: ${vatCheck.error}` : '',
        `Проверете ${label} в Търговския регистър / VIES.`,
      ]
        .filter(Boolean)
        .join(' '),
      module: kind === 'supplier' ? 3 : 8,
      entityType: kind,
    });
  }

  /** Глобално заключване на приключен счетоводен/складов период (`closedPeriodUntil`). */
  private assertPeriodOpen(settings: GlobalSettings, isoDate: string | undefined, docLabel: string): void {
    const closed = settings?.closedPeriodUntil;
    if (!closed) return;
    const day = (isoDate || nowIso()).slice(0, 10);
    if (day <= closed) {
      throw new ValidationError(
        `Периодът е приключен до ${closed}: ${docLabel} с дата ${day} не може да бъде записан(а) или променен(а). Изберете дата след приключения период.`
      );
    }
  }

  private async loadSettings(tx: ErpTx): Promise<GlobalSettings> {
    return (await tx.get<GlobalSettings>('erp_meta', 'config')) || (await this.repo.getSettings());
  }

  private pushNotification(
    tx: ErpTx,
    opts: Omit<ErpNotification, 'id' | 'timeLabel' | 'read' | 'createdAt'>
  ): ErpNotification {
    const ts = nowIso();
    const ownerByModule: Partial<Record<ModuleNumber, { role: RoleId; name: string }>> = {
      1: { role: 'cs', name: 'Мартин Киров (ЦС)' },
      2: { role: 'operator', name: 'Елена Димитрова (Оператор)' },
      3: { role: 'buyer', name: 'Радослав Маринов (Баер)' },
      4: { role: 'inspector', name: 'Любомир Кръстев (Инспектор ДМА)' },
      5: { role: 'site_manager', name: 'инж. Петър Василев (ТР)' },
      6: { role: 'okd', name: 'инж. Тодор Тодоров (ОКД)' },
      7: { role: 'cs', name: 'Мартин Киров (Логистика/GPS)' },
      8: { role: 'tpo', name: 'инж. Ивайло Георгиев (ТПО)' },
      9: { role: 'tpo', name: 'инж. Ивайло Георгиев (ВИП)' },
      10: { role: 'okd', name: 'инж. Тодор Тодоров (ОКД)' },
      11: { role: 'okd', name: 'инж. Тодор Тодоров (ОКД)' },
      12: { role: 'tpo', name: 'инж. Ивайло Георгиев (ТПО)' },
    };
    const defaultOwner = ownerByModule[opts.module] || { role: 'okd' as RoleId, name: 'инж. Тодор Тодоров' };
    const deadlineMs = Date.now() + (opts.tone === 'red' ? 24 : 48) * 3600 * 1000;
    const n: ErpNotification = {
      id: uid('NTF'),
      ...opts,
      severity: opts.severity ?? (opts.tone === 'red' ? 'critical' : opts.tone === 'amber' ? 'high' : 'medium'),
      ownerRole: opts.ownerRole ?? defaultOwner.role,
      ownerName: opts.ownerName ?? defaultOwner.name,
      deadlineAt: opts.deadlineAt ?? new Date(deadlineMs).toISOString().slice(0, 10),
      resolved: opts.resolved ?? false,
      timeLabel: ts.slice(11, 16),
      read: false,
      createdAt: ts,
    };
    tx.set('erp_notifications', n.id, n);
    return n;
  }

  // =========================================================================
  // SCENARIO A: Create Unified Construction Site + Warehouse + KSS + Schedule
  // =========================================================================
  async createSite(
    ctx: ActorContext,
    input: {
      name: string;
      code?: string;
      location: string;
      address: string;
      lat: number;
      lng: number;
      client: string;
      technicalManager: string;
      technicalManagerUserId?: string;
      technicalManagerPhone?: string;
      storekeeperUserId?: string;
      storekeeperName?: string;
      storekeeperPhone?: string;
      chiefArchitect?: string;
      upiNumber?: string;
      responsiblePersons: string;
      startDate: string;
      endDate: string;
      budgetEur: number;
      initialKssCategory?: string;
      initialKssMaterialId?: string;
      initialKssLimitQty?: number;
      initialStageName?: string;
      limitMode?: 'soft' | 'hard';
      rzpSqm?: number;
      geofenceRadiusM?: number;
      constructionStage?: string;
      permitNumber?: string;
      buildingPermitNo?: string;
      buildingPermitDate?: string;
      constructionCategory?: string;
      undergroundLevels?: number;
      aboveGroundLevels?: number;
      rampWorkingHours?: string;
      notes?: string;
      warehouseName?: string;
      warehouseCode?: string;
      warehouseManager?: string;
      warehouseCapacitySqm?: number;
      warehousePhone?: string;
    }
  ): Promise<{ site: ErpSite; warehouse: ErpWarehouse }> {
    const effective = assertAuthorized(ctx, 'create_site', 10);

    if (!input.name.trim()) {
      throw new ValidationError('Наименованието на обекта е задължително.');
    }
    const allUsers = await this.repo.listAll<ErpUser>('erp_users');
    const tmUser = input.technicalManagerUserId
      ? allUsers.find((u) => u.id === input.technicalManagerUserId)
      : undefined;
    const skUser = input.storekeeperUserId
      ? allUsers.find((u) => u.id === input.storekeeperUserId)
      : undefined;
    const resolvedTmName = (tmUser?.name || input.technicalManager || '').trim();
    const resolvedSkName = (skUser?.name || input.storekeeperName || input.warehouseManager || '').trim();
    if (!resolvedTmName || !input.client.trim()) {
      throw new ValidationError('Възложителят и техническият ръководител са задължителни.');
    }
    if (input.budgetEur <= 0) {
      throw new ValidationError('Бюджетът на обекта трябва да бъде положителна сума.');
    }

    const [existingSites, existingWarehouses, settings] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
      this.repo.getSettings(),
    ]);
    const autoCodes = nextSiteAndWarehouseCode(
      existingSites,
      existingWarehouses,
      settings.numberingPrefixes
    );
    const isAutoSiteCode =
      !input.code?.trim() || input.code.trim().toUpperCase() === 'AUTO';
    const resolvedSiteCode = isAutoSiteCode
      ? autoCodes.siteCode
      : input.code!.trim().toUpperCase();

    if (
      existingSites.some(
        (s) => s.code.trim().toUpperCase() === resolvedSiteCode
      )
    ) {
      throw new ValidationError(`Вече съществува обект с код „${resolvedSiteCode}“.`);
    }

    const safeCode = resolvedSiteCode.replace(/[^A-ZА-Я0-9-]/gi, '');
    const whPref = settings.numberingPrefixes?.warehouse?.trim().toUpperCase() || 'WH';
    const sitePrefEsc = (settings.numberingPrefixes?.site?.trim().toUpperCase() || 'OBJ').replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&'
    );
    const objSeqMatch = resolvedSiteCode.match(new RegExp(`^(?:OBJ|${sitePrefEsc})-(\\d+)$`));
    const pairedWarehouseCode =
      input.warehouseCode?.trim().toUpperCase() ||
      (isAutoSiteCode
        ? autoCodes.warehouseCode
        : objSeqMatch
          ? `${whPref}-${objSeqMatch[1]}`
          : `${whPref}-${safeCode}`);
    const siteId = `SITE-${safeCode || uid('S')}`;
    const warehouseId = `WH-${safeCode || uid('W')}`;
    const matId = input.initialKssMaterialId || 'MAT-01';
    const existingMat = await this.repo
      .listAll<ErpMaterial>('erp_materials')
      .then((list) => list.find((m) => m.id === matId));

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);

      const words = input.name.trim().split(/\s+/);
      const abbr =
        words.length >= 2
          ? (words[0][0] + words[1][0]).toUpperCase()
          : input.name.trim().slice(0, 2).toUpperCase();

      const mapX = Math.min(88, Math.max(14, Math.round(((input.lng - 23.25) / 0.16) * 70 + 15)));
      const mapY = Math.min(82, Math.max(18, Math.round((1 - (input.lat - 42.62) / 0.08) * 65 + 15)));

      const warehouse: ErpWarehouse = {
        id: warehouseId,
        code: pairedWarehouseCode,
        name: input.warehouseName?.trim() || `Приобектов склад · ${input.name.trim()}`,
        type: 'site',
        siteId,
        location: input.address.trim() || input.location.trim(),
        managerName:
          resolvedSkName ||
          input.responsiblePersons.trim() ||
          resolvedTmName,
        capacitySqm: input.warehouseCapacitySqm ? Number(input.warehouseCapacitySqm) : undefined,
        phone: skUser?.phone || input.storekeeperPhone?.trim() || input.warehousePhone?.trim() || undefined,
        workingHours: input.rampWorkingHours?.trim() || undefined,
      };

      const site: ErpSite = {
        id: siteId,
        code: resolvedSiteCode,
        name: input.name.trim(),
        abbr,
        location: input.location.trim() || 'София',
        address: input.address.trim(),
        lat: Number(input.lat) || 42.665,
        lng: Number(input.lng) || 23.33,
        mapX,
        mapY,
        client: input.client.trim(),
        technicalManager: resolvedTmName,
        technicalManagerUserId: tmUser?.id || input.technicalManagerUserId || undefined,
        technicalManagerPhone: tmUser?.phone || input.technicalManagerPhone?.trim() || undefined,
        storekeeperUserId: skUser?.id || input.storekeeperUserId || undefined,
        storekeeperName: resolvedSkName || undefined,
        storekeeperPhone: skUser?.phone || input.storekeeperPhone?.trim() || input.warehousePhone?.trim() || undefined,
        chiefArchitect: input.chiefArchitect?.trim() || undefined,
        upiNumber: input.upiNumber?.trim() || undefined,
        responsiblePersons:
          input.responsiblePersons.trim() ||
          `${resolvedTmName} (ТР)${resolvedSkName ? `, ${resolvedSkName} (Домакин)` : ''}`,
        startDate: input.startDate,
        endDate: input.endDate,
        budgetEur: Number(input.budgetEur),
        committedEur: 0,
        spentEur: 0,
        progressPct: 0,
        status: 'ok',
        statusText: 'В график',
        warehouseId,
        limitMode: input.limitMode || 'soft',
        rzpSqm: input.rzpSqm ? Number(input.rzpSqm) : undefined,
        geofenceRadiusM: input.geofenceRadiusM ? Number(input.geofenceRadiusM) : 250,
        constructionStage: input.constructionStage?.trim() || undefined,
        permitNumber: (input.permitNumber || input.buildingPermitNo)?.trim() || undefined,
        buildingPermitNo: (input.buildingPermitNo || input.permitNumber)?.trim() || undefined,
        buildingPermitDate: input.buildingPermitDate?.trim() || undefined,
        constructionCategory: input.constructionCategory?.trim() || undefined,
        undergroundLevels:
          input.undergroundLevels !== undefined ? Number(input.undergroundLevels) : undefined,
        aboveGroundLevels:
          input.aboveGroundLevels !== undefined ? Number(input.aboveGroundLevels) : undefined,
        rampWorkingHours: input.rampWorkingHours?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        createdAt: nowIso(),
      };

      const stageId = `STG-${safeCode}-01`;
      const schedule: ErpScheduleStage = {
        id: stageId,
        code: `ET-${safeCode}-01`,
        siteId,
        name: input.initialStageName?.trim() || 'Подготовка и нулев цикъл',
        orderIndex: 1,
        plannedStart: input.startDate,
        plannedEnd: input.endDate,
        forecastEnd: input.endDate,
        delayDays: 0,
        unlockPct: 100,
        linkedMaterialIds: [matId],
        status: 'on_track',
      };

      const limitQty = Number(input.initialKssLimitQty || 100);
      const unitPrice = existingMat?.unitPriceEur || 100;
      const kss: ErpKssLimit = {
        id: `KSS-${safeCode}-01`,
        siteId,
        stageId,
        materialId: matId,
        kssCode: `KSS-${safeCode}-01`,
        categoryName:
          input.initialKssCategory?.trim() ||
          existingMat?.name ||
          'Основен конструктивен бюджет',
        unit: existingMat?.unit || 'бр',
        limitQty,
        unlockedQty: limitQty,
        consumedQty: 0,
        committedQty: 0,
        plannedPriceEur: unitPrice,
        actualCostEur: 0,
        limitMode: site.limitMode,
      };

      const defaultBrigade: ErpBrigade = {
        id: `BRG-${safeCode}-01`,
        name: `Основен екип · ${site.name}`,
        leaderName: site.technicalManager,
        specialty: 'Общо строителство и кофраж',
        siteId,
        chipId: `NFC-SITE-${safeCode}`,
        chipFreq: '13.56 MHz',
        photoBadgeInitials: site.abbr,
      };

      tx.set('erp_warehouses', warehouse.id, warehouse);
      tx.set('erp_brigades', defaultBrigade.id, defaultBrigade);
      tx.set('erp_sites', site.id, site);
      tx.set('erp_schedule', schedule.id, schedule);
      tx.set('erp_kss', kss.id, kss);
      tx.mirrorSiteToMrControl?.(site);

      this.pushNotification(tx, {
        icon: 'check',
        tone: 'blue',
        title: `Създаден е нов обект: ${site.name} (${site.code})`,
        desc: `Активирани са склад ${warehouse.code}, КСС бюджет и линеен график.`,
        module: 10,
        siteId: site.id,
        entityType: 'site',
        entityId: site.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_SITE',
        module: 10,
        entityType: 'site',
        entityId: site.id,
        entityLabel: `${site.code} · ${site.name}`,
        siteId: site.id,
        beforeSummary: 'не съществува',
        afterSummary: `budget=${site.budgetEur} EUR, wh=${warehouse.id}, kss=${kss.id}`,
      });

      return { site, warehouse };
    });
  }

  async createWarehouse(
    ctx: ActorContext,
    input: {
      code: string;
      name: string;
      type: 'central' | 'buffer' | 'site';
      siteId?: string;
      location: string;
      managerName: string;
      capacitySqm?: number;
      phone?: string;
      workingHours?: string;
      notes?: string;
    }
  ): Promise<ErpWarehouse> {
    const effective = assertAuthorized(ctx, 'create_site', 10);
    if (!input.name.trim() || !input.code.trim()) {
      throw new ValidationError('Наименованието и кодът на склада са задължителни.');
    }
    const existing = await this.repo.listAll<ErpWarehouse>('erp_warehouses');
    const normCode = input.code.trim().toUpperCase();
    if (existing.some((w) => w.code.toUpperCase() === normCode && !w.archived)) {
      throw new ValidationError(`Вече съществува склад с код „${normCode}“.`);
    }

    return this.runOriginTx(ctx, async (tx) => {
      const wh: ErpWarehouse = {
        id: `WH-${normCode.replace(/[^A-Z0-9-]/g, '') || uid('W')}`,
        code: normCode,
        name: input.name.trim(),
        type: input.type,
        siteId: input.type === 'site' ? input.siteId || undefined : undefined,
        location: input.location.trim() || 'София',
        managerName: input.managerName.trim() || ctx.actorName,
        capacitySqm: input.capacitySqm ? Number(input.capacitySqm) : undefined,
        phone: input.phone?.trim() || undefined,
        workingHours: input.workingHours?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
      };
      tx.set('erp_warehouses', wh.id, wh);
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_SITE',
        module: 10,
        entityType: 'warehouse',
        entityId: wh.id,
        entityLabel: `${wh.code} · ${wh.name}`,
        siteId: wh.siteId,
        beforeSummary: 'нов склад',
        afterSummary: `type=${wh.type}, manager=${wh.managerName}`,
      });
      return wh;
    });
  }

  // =========================================================================
  // SCENARIO B: Create & Move DMA (Fixed Assets), Service History, GPS Link
  // =========================================================================
  async createDmaAsset(
    ctx: ActorContext,
    input: {
      inventoryNo?: string;
      name: string;
      category: 'machine' | 'tool' | 'formwork' | 'vehicle';
      manufacturer: string;
      model: string;
      serialNumber: string;
      acquiredAt: string;
      supplierId: string;
      priceEur: number;
      warrantyUntil: string;
      locationType: 'warehouse' | 'site';
      warehouseId?: string;
      siteId?: string;
      responsiblePerson: string;
      status: 'in_use' | 'free' | 'service' | 'damaged';
      qrCode?: string;
      nfcId?: string;
      hasGpsTracker: boolean;
      nextServiceDate?: string;
      dailyInternalRateEur?: number;
      hourlyInternalRateEur?: number;
      photoUrl?: string;
      photoStoragePath?: string;
      gpsLat?: number;
      gpsLng?: number;
    }
  ): Promise<ErpDmaAsset> {
    const effective = assertAuthorized(ctx, 'create_dma', 4);

    if (!input.name.trim() || !input.serialNumber.trim()) {
      throw new ValidationError('Наименованието и серийният номер са задължителни.');
    }
    if (input.priceEur <= 0) {
      throw new ValidationError('Цената на актива ДМА трябва да е положителна.');
    }

    const [existing, settings] = await Promise.all([
      this.repo.listAll<ErpDmaAsset>('erp_dma'),
      this.repo.getSettings(),
    ]);
    const resolvedInventoryNo =
      !input.inventoryNo?.trim() || input.inventoryNo.trim().toUpperCase() === 'AUTO'
        ? nextDmaCode(existing, input.category, settings.numberingPrefixes)
        : input.inventoryNo.trim().toUpperCase();
    if (existing.some((d) => d.inventoryNo.toUpperCase() === resolvedInventoryNo)) {
      throw new ValidationError(`ДМА с инвентарен номер „${resolvedInventoryNo}“ вече съществува.`);
    }

    const site = input.siteId
      ? await this.repo
          .listAll<ErpSite>('erp_sites')
          .then((list) => list.find((s) => s.id === input.siteId))
      : undefined;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);

      const invClean = resolvedInventoryNo;
      const id = uid('DMA');
      const gpsUnitId = input.hasGpsTracker ? invClean : undefined;

      const asset: ErpDmaAsset = {
        id,
        inventoryNo: invClean,
        name: input.name.trim(),
        category: input.category,
        manufacturer: input.manufacturer.trim() || 'Непосочен',
        model: input.model.trim() || 'Стандартен',
        serialNumber: input.serialNumber.trim(),
        acquiredAt: input.acquiredAt,
        supplierId: input.supplierId,
        priceEur: Number(input.priceEur),
        warrantyUntil: input.warrantyUntil,
        locationType: input.locationType,
        warehouseId: input.locationType === 'warehouse' ? input.warehouseId || 'WH-CS' : undefined,
        siteId: input.locationType === 'site' ? input.siteId : undefined,
        responsiblePerson: input.responsiblePerson.trim(),
        status: input.status,
        qrCode: input.qrCode?.trim() || `QR-ART-${invClean.replace(/[^A-Z0-9]/g, '')}`,
        nfcId: input.nfcId?.trim() || `NFC-${invClean}`,
        hasGpsTracker: input.hasGpsTracker,
        gpsUnitId,
        hoursWorked: 0,
        utilizationPct: input.status === 'in_use' ? 75 : 20,
        nextServiceDate: input.nextServiceDate || input.warrantyUntil,
        dailyInternalRateEur:
          input.dailyInternalRateEur !== undefined ? round2(Number(input.dailyInternalRateEur)) : undefined,
        hourlyInternalRateEur:
          input.hourlyInternalRateEur !== undefined ? round2(Number(input.hourlyInternalRateEur)) : undefined,
        photoUrl: input.photoUrl?.trim() || undefined,
        photoStoragePath: input.photoStoragePath?.trim() || undefined,
        serviceHistory: [],
        movementHistory: [
          {
            date: input.acquiredAt,
            from: 'Доставчик',
            to: site ? site.name : 'Централен склад',
            actor: ctx.actorName,
            note: 'Първоначално въвеждане в експлоатация',
          },
        ],
      };

      tx.set('erp_dma', asset.id, asset);

      if (input.hasGpsTracker && gpsUnitId) {
        const targetSite = site || {
          id: 'SITE-AV01',
          name: 'Централен склад',
          mapX: 14,
          mapY: 19,
        };
        const gpsUnit: ErpGpsUnit = {
          id: gpsUnitId,
          plateOrCode: gpsUnitId,
          kind: asset.name,
          driver: asset.responsiblePerson,
          siteId: targetSite.id,
          siteName: targetSite.name,
          fromLabel: 'Централен склад',
          toLabel: targetSite.name,
          state: 'На обекта',
          stateType: 'stop',
          speedKmh: 0,
          distanceKm: '0.0 км',
          etaLabel: 'Активен GPS тракер',
          lastSignal: 'току-що',
          loadSummary: `${asset.manufacturer} ${asset.model}`,
          mapX: targetSite.mapX,
          mapY: targetSite.mapY,
          icon: 'КР',
          routeLabel: `GPS тракер · ${targetSite.name}`,
          plannedRoutePath: `M115 125 L${targetSite.mapX * 10} ${targetSite.mapY * 6.2}`,
          actualRoutePath: `M115 125 L${targetSite.mapX * 10} ${targetSite.mapY * 6.2}`,
          geofenceStatus:
            input.gpsLat !== undefined &&
            input.gpsLng !== undefined &&
            'lat' in targetSite &&
            'lng' in targetSite
              ? evaluateSiteGeofence(input.gpsLat, input.gpsLng, targetSite).statusLabel
              : `Регистриран на ${targetSite.name} (очаква GPS координата)`,
          startedAt: nowIso().slice(11, 16),
          date: nowIso().slice(0, 10),
          linkedDmaId: asset.id,
          events: [
            {
              time: nowIso().slice(11, 16),
              title: 'Активиран GPS тракер на ДМА',
              detail: `${asset.inventoryNo} · Отговорник: ${asset.responsiblePerson}`,
            },
          ],
          stops: [],
        };
        tx.set('erp_gps', gpsUnit.id, gpsUnit);
      }

      if (daysUntil(asset.warrantyUntil) <= 30) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Изтичаща гаранция на ДМА ${asset.inventoryNo}`,
          desc: `${asset.name} · гаранция до ${asset.warrantyUntil}`,
          module: 4,
          siteId: asset.siteId,
          entityType: 'dma',
          entityId: asset.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_DMA',
        module: 4,
        entityType: 'dma',
        entityId: asset.id,
        entityLabel: `${asset.inventoryNo} · ${asset.name}`,
        siteId: asset.siteId,
        beforeSummary: 'нов актив',
        afterSummary: `S/N=${asset.serialNumber}, QR=${asset.qrCode}, loc=${site?.name || 'WH-CS'}, price=${asset.priceEur}`,
      });

      return asset;
    });
  }

  async moveDmaAsset(
    ctx: ActorContext,
    input: {
      dmaId: string;
      targetLocationType: 'warehouse' | 'site';
      targetWarehouseId?: string;
      targetSiteId?: string;
      targetBrigadeId?: string;
      responsiblePerson: string;
      note: string;
    }
  ): Promise<ErpDmaAsset> {
    const effective = assertAuthorized(ctx, 'move_dma', 4);
    const sites = await this.repo.listAll<ErpSite>('erp_sites');
    const warehouses = await this.repo.listAll<ErpWarehouse>('erp_warehouses');

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const asset = await tx.get<ErpDmaAsset>('erp_dma', input.dmaId);
      if (!asset) throw new NotFoundError('Активът ДМА не е намерен.');

      const gps = asset.gpsUnitId
        ? await tx.get<ErpGpsUnit>('erp_gps', asset.gpsUnitId)
        : null;

      const fromLabel = asset.siteId
        ? sites.find((s) => s.id === asset.siteId)?.name || asset.siteId
        : warehouses.find((w) => w.id === asset.warehouseId)?.name || 'Централен склад';

      const targetSite =
        input.targetLocationType === 'site'
          ? sites.find((s) => s.id === input.targetSiteId)
          : undefined;
      const targetWh =
        input.targetLocationType === 'warehouse'
          ? warehouses.find((w) => w.id === (input.targetWarehouseId || 'WH-CS'))
          : undefined;

      if (input.targetLocationType === 'site' && !targetSite) {
        throw new ValidationError('Моля, изберете валиден целеви обект.');
      }

      const toLabel = targetSite ? targetSite.name : targetWh?.name || 'Централен склад';
      const movedToNewSite =
        input.targetLocationType === 'site' && Boolean(targetSite) && targetSite!.id !== asset.siteId;

      const updated: ErpDmaAsset = {
        ...asset,
        locationType: input.targetLocationType,
        siteId: targetSite?.id,
        warehouseId: targetWh?.id,
        brigadeId: input.targetBrigadeId,
        responsiblePerson: input.responsiblePerson.trim() || asset.responsiblePerson,
        status: input.targetLocationType === 'site' ? 'in_use' : 'free',
        // Начало на разпределението към обекта (база за вътрешен наем на кофраж / техника)
        siteAssignedSince:
          input.targetLocationType === 'site'
            ? movedToNewSite || !asset.siteAssignedSince
              ? nowIso().slice(0, 10)
              : asset.siteAssignedSince
            : undefined,
        movementHistory: [
          {
            date: nowIso().slice(0, 10),
            from: fromLabel,
            to: toLabel,
            actor: ctx.actorName,
            note: input.note.trim() || 'Преместване на актив',
          },
          ...asset.movementHistory,
        ],
      };
      tx.set('erp_dma', updated.id, updated);

      if (gps && targetSite) {
        const updatedGps: ErpGpsUnit = {
          ...gps,
          siteId: targetSite.id,
          siteName: targetSite.name,
          fromLabel,
          toLabel: targetSite.name,
          mapX: targetSite.mapX,
          mapY: targetSite.mapY,
          driver: updated.responsiblePerson,
          lastSignal: 'току-що',
          geofenceStatus: `Преместен на ${targetSite.name}`,
          events: [
            ...gps.events,
            {
              time: nowIso().slice(11, 16),
              title: 'Преместване на ДМА',
              detail: `${fromLabel} → ${toLabel} (${updated.responsiblePerson})`,
            },
          ],
        };
        tx.set('erp_gps', updatedGps.id, updatedGps);
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'MOVE_DMA',
        module: 4,
        entityType: 'dma',
        entityId: updated.id,
        entityLabel: `${updated.inventoryNo} · ${updated.name}`,
        siteId: updated.siteId,
        beforeSummary: `location=${fromLabel}`,
        afterSummary: `location=${toLabel}, owner=${updated.responsiblePerson}`,
      });

      return updated;
    });
  }

  async addDmaService(
    ctx: ActorContext,
    input: {
      dmaId: string;
      description: string;
      costEur: number;
      hoursWorked: number;
      nextServiceDate: string;
      performedBy: string;
      serviceKind?: 'repair' | 'preventive' | 'warranty_claim';
      warrantyOverrideReason?: string;
    }
  ): Promise<ErpDmaAsset> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'service_dma', 4, undefined, settingsSnapshot);
    if (!input.description.trim() || input.costEur < 0) {
      throw new ValidationError('Описанието на сервиза е задължително.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const asset = await tx.get<ErpDmaAsset>('erp_dma', input.dmaId);
      if (!asset) throw new NotFoundError('Активът ДМА не е намерен.');

      const today = nowIso().slice(0, 10);
      const isRoutinePreventive =
        input.serviceKind === 'preventive' ||
        input.serviceKind === 'warranty_claim' ||
        (!input.serviceKind && /ГТП|профилактика|преглед|смазване/i.test(input.description));

      if (
        asset.warrantyUntil &&
        today <= asset.warrantyUntil &&
        Number(input.costEur) > 0 &&
        !isRoutinePreventive &&
        !(input.warrantyOverrideReason || '').trim()
      ) {
        throw new ValidationError(
          `Блокиран платен ремонт (4.3): Актив ${asset.inventoryNo} е В ГАРАНЦИЯ ДО ${asset.warrantyUntil}! Заведете гаранционен иск или посочете ОКД обосновка.`
        );
      }

      const site = asset.siteId ? await tx.get<ErpSite>('erp_sites', asset.siteId) : null;

      const updated: ErpDmaAsset = {
        ...asset,
        hoursWorked: Math.max(asset.hoursWorked, Number(input.hoursWorked || asset.hoursWorked)),
        nextServiceDate: input.nextServiceDate || asset.nextServiceDate,
        status: 'in_use',
        serviceHistory: [
          {
            id: uid('SRV'),
            date: today,
            description: input.warrantyOverrideReason?.trim()
              ? `${input.description.trim()} [Гаранция override: ${input.warrantyOverrideReason.trim()}]`
              : input.description.trim(),
            costEur: Number(input.costEur),
            hoursWorked: Number(input.hoursWorked),
            performedBy: input.performedBy.trim() || 'Сервизен екип',
          },
          ...asset.serviceHistory,
        ],
      };
      tx.set('erp_dma', updated.id, updated);

      if (site && input.costEur > 0) {
        tx.set('erp_sites', site.id, {
          ...site,
          spentEur: round2(site.spentEur + Number(input.costEur)),
        });
      }

      const totalRepairsEur = round2(updated.serviceHistory.reduce((s, e) => s + e.costEur, 0));
      const singleMaxPct = settings.dmaSingleRepairMaxPct ?? 40;
      const totalMaxPct = settings.dmaTotalRepairMaxPct ?? 70;
      const singlePct = asset.priceEur > 0 ? Math.round((Number(input.costEur) / asset.priceEur) * 100) : 0;
      const totalPct = asset.priceEur > 0 ? Math.round((totalRepairsEur / asset.priceEur) * 100) : 0;

      if (totalPct > totalMaxPct || singlePct > singleMaxPct) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: totalPct > totalMaxPct ? 'red' : 'amber',
          title: `ДМА нерентабилно (4.3): ${asset.inventoryNo} (${totalPct}% от цена)`,
          desc: `Натрупани ремонти €${totalRepairsEur} / €${asset.priceEur} (единичен ${singlePct}% vs праг ${singleMaxPct}%, общо ${totalPct}% vs ${totalMaxPct}%).`,
          module: 4,
          siteId: asset.siteId,
          entityType: 'dma',
          entityId: asset.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'SERVICE_DMA',
        module: 4,
        entityType: 'dma',
        entityId: updated.id,
        entityLabel: `${updated.inventoryNo} · Сервиз`,
        siteId: updated.siteId,
        beforeSummary: `hours=${asset.hoursWorked}, warrantyUntil=${asset.warrantyUntil}`,
        afterSummary: `hours=${updated.hoursWorked}, cost=${input.costEur} EUR, totalRepairPct=${totalPct}%`,
      });

      return updated;
    });
  }

  // =========================================================================
  // SCENARIO C: Request -> Consolidation -> Purchase Order
  // =========================================================================
  async createRequest(
    ctx: ActorContext,
    input: {
      siteId: string;
      brigadeId: string;
      materialId?: string;
      quantity?: number;
      neededDate: string;
      comment: string;
      attachmentName?: string;
      levelCode?: string;
      stageId?: string;
      status?: 'draft' | 'new';
      items?: Array<{
        materialId: string;
        qtyRequested: number;
        unitPriceEur?: number;
        levelCode?: string;
        stageId?: string;
        wbsCode?: string;
        note?: string;
        reason?: string;
      }>;
    }
  ): Promise<ErpRequest> {
    const effective = assertAuthorized(ctx, 'create_request', 3);
    const hasMulti = Array.isArray(input.items) && input.items.length > 0;
    if (!input.siteId || !input.brigadeId) {
      throw new ValidationError('Обект и бригада са задължителни.');
    }
    if (!hasMulti && !input.materialId) {
      throw new ValidationError('Обект, бригада и материал са задължителни.');
    }
    if (!hasMulti && Number(input.quantity) <= 0) {
      throw new ValidationError('Количеството в заявката трябва да бъде по-голямо от 0.');
    }

    const [allKss, allContracts, allOffers] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpContract>('erp_contracts'),
      this.repo.listAll<ErpOffer>('erp_offers'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!site) {
        throw new NotFoundError('Избраният обект не съществува.');
      }

      const rawLines = hasMulti
        ? input.items!
        : [
            {
              materialId: input.materialId!,
              qtyRequested: Number(input.quantity),
              levelCode: input.levelCode,
              stageId: input.stageId,
              note: input.comment,
            },
          ];

      const todayIso = nowIso().slice(0, 10);
      const activeContracts = allContracts.filter(
        (c) =>
          !c.archived &&
          c.kind === 'supplier_framework' &&
          c.status === 'active' &&
          (!c.endDate || c.endDate >= todayIso)
      );

      const builtLines: DocumentLineItem[] = [];
      let blockedLinesCount = 0;

      for (let idx = 0; idx < rawLines.length; idx++) {
        const rl = rawLines[idx];
        const qty = Number(rl.qtyRequested || 0);
        if (qty <= 0) {
          throw new ValidationError('Количеството на всеки ред в заявката трябва да бъде по-голямо от 0.');
        }
        const material = await tx.get<ErpMaterial>('erp_materials', rl.materialId);
        if (!material) {
          throw new NotFoundError(`Материалът (${rl.materialId}) не съществува.`);
        }

        // Resolve contracted / active offer / catalog unit price in EUR
        let unitPriceEur =
          rl.unitPriceEur !== undefined && Number(rl.unitPriceEur) > 0
            ? Number(rl.unitPriceEur)
            : 0;
        if (unitPriceEur <= 0) {
          for (const c of activeContracts) {
            const ci = c.items?.find((it) => it.materialId === material.id);
            if (ci && ci.unitPriceEur > 0) {
              unitPriceEur = ci.unitPriceEur;
              break;
            }
          }
        }
        if (unitPriceEur <= 0) {
          const activeOffer = allOffers.find(
            (o) =>
              !o.archived &&
              o.materialId === material.id &&
              (o.status === 'selected' || o.status === 'active') &&
              (!o.validUntil || o.validUntil >= todayIso)
          );
          unitPriceEur = activeOffer?.unitPriceEur || material.unitPriceEur || 0;
        }

        // Per-line Soft/Hard KSS & stage check (НИКОГА не блокира останалите валидни редове)
        const lineLevel = rl.levelCode || input.levelCode;
        const lineStage = rl.stageId || input.stageId;
        const matchingKss =
          allKss.find(
            (k) =>
              !k.archived &&
              k.siteId === site.id &&
              k.materialId === material.id &&
              ((lineStage && k.stageId === lineStage) || (lineLevel && k.levelCode === lineLevel))
          ) ||
          allKss.find(
            (k) => !k.archived && k.siteId === site.id && k.materialId === material.id
          );

        let lineStatus: DocumentLineStatus = 'ok';
        let lineReason = rl.reason?.trim() || undefined;
        if (matchingKss) {
          const projected = round2(matchingKss.consumedQty + matchingKss.committedQty + qty);
          const stageLocked =
            matchingKss.unlockPhase === 'future_locked' || matchingKss.unlockedQty <= 0;
          if (projected > matchingKss.unlockedQty) {
            const isHard = matchingKss.limitMode === 'hard' || site.limitMode === 'hard';
            if (isHard && hasMulti) {
              lineStatus = 'blocked_hard_pending_okd';
              blockedLinesCount += 1;
              lineReason = stageLocked
                ? `HARD (чака ОКД): заключен бъдещ етап по график (${matchingKss.kssCode})`
                : `HARD (чака ОКД): надвишава КСС лимит ${matchingKss.unlockedQty} ${matchingKss.unit} (${matchingKss.kssCode})`;
            } else {
              lineStatus = 'soft_warning';
              lineReason = stageLocked
                ? `SOFT предупреждение: бъдещ етап (${matchingKss.kssCode})`
                : `SOFT предупреждение: прогноза ${projected} > отключени ${matchingKss.unlockedQty} ${matchingKss.unit}`;
            }
          }
        }

        builtLines.push({
          lineId: `LN-${idx + 1}`,
          materialId: material.id,
          code: material.code,
          materialName: material.name,
          unit: material.unit,
          qtyRequested: qty,
          unitPriceEur: round2(unitPriceEur),
          lineTotalEur: round2(qty * unitPriceEur),
          buyerGroup: material.buyerRoleOwner,
          stageId: lineStage || matchingKss?.stageId,
          wbsCode: rl.wbsCode || matchingKss?.wbsCode,
          levelCode: lineLevel || matchingKss?.levelCode,
          lineStatus,
          reason: lineReason,
          note: rl.note?.trim() || undefined,
        });
      }

      const firstLine = builtLines[0];
      const buyerGroups = Array.from(
        new Set(builtLines.map((l) => l.buyerGroup).filter((g): g is string => Boolean(g)))
      );
      const totalEstimatedEur = round2(
        builtLines.reduce((sum, l) => sum + l.lineTotalEur, 0)
      );

      const code = await this.nextDocCode(tx, 'ЗП');
      const req: ErpRequest = {
        id: uid('REQ'),
        code,
        siteId: site.id,
        brigadeId: input.brigadeId,
        requestedBy: ctx.actorName,
        materialId: firstLine.materialId,
        quantity: firstLine.qtyRequested || 0,
        unit: firstLine.unit,
        items: builtLines,
        buyerGroups,
        levelCode: input.levelCode || firstLine.levelCode,
        stageId: input.stageId || firstLine.stageId,
        totalEstimatedEur,
        neededDate: input.neededDate,
        comment:
          input.comment.trim() ||
          (builtLines.length > 1
            ? `Многоредова заявка (${builtLines.length} поз.)`
            : `Заявка за ${firstLine.materialName}`),
        attachmentName: input.attachmentName?.trim() || undefined,
        buyerGroup: buyerGroups.join(', ') || firstLine.buyerGroup || 'Общи материали',
        status: input.status || 'new',
        orderIds: [],
        clientCapturedAt: ctx.clientCapturedAt || nowIso(),
        createdAt: nowIso(),
      };

      tx.set('erp_requests', req.id, req);

      this.pushNotification(tx, {
        icon: blockedLinesCount > 0 ? 'alert' : 'doc',
        tone: blockedLinesCount > 0 ? 'amber' : 'blue',
        title:
          builtLines.length > 1
            ? `Нова заявка ${req.code} (${builtLines.length} поз. · ${buyerGroups.length} Баер${buyerGroups.length === 1 ? '' : 'а'})`
            : `Нова заявка ${req.code} от ${site.name}`,
        desc:
          builtLines.length > 1
            ? `${site.name}: ${builtLines.length} позиции (${buyerGroups.join(', ')})${blockedLinesCount > 0 ? ` · ${blockedLinesCount} реда чакат ОКД` : ''}`
            : `${firstLine.materialName} · ${firstLine.qtyRequested} ${firstLine.unit} (${req.buyerGroup})`,
        module: 3,
        siteId: site.id,
        entityType: 'request',
        entityId: req.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_REQUEST',
        module: 3,
        entityType: 'request',
        entityId: req.id,
        entityLabel:
          builtLines.length > 1
            ? `${req.code} · ${builtLines.length} поз.`
            : `${req.code} · ${firstLine.materialName}`,
        siteId: site.id,
        beforeSummary: 'нова заявка',
        afterSummary:
          builtLines.length > 1
            ? `lines=${builtLines.length}, buyers=${buyerGroups.length}, estEur=${totalEstimatedEur}, blocked=${blockedLinesCount}, site=${site.name}`
            : `qty=${req.quantity} ${req.unit}, site=${site.name}`,
      });

      return req;
    });
  }

  async createOrder(
    ctx: ActorContext,
    input: {
      requestIds: string[];
      supplierId: string;
      siteId?: string;
      materialId?: string;
      quantity?: number;
      unitPriceEur?: number;
      offerId?: string;
      contractId?: string;
      cashPurchase?: boolean;
      status?: 'draft' | 'sent';
      enforceCsBufferBlock?: boolean;
      csBufferOverrideReason?: string;
      enforceCashLimit?: boolean;
      items?: Array<{
        materialId: string;
        quantity: number;
        unitPriceEur?: number;
        siteId?: string;
      }>;
    }
  ): Promise<ErpOrder> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_order',
      3,
      'Само Баер в ПТО или Ръководител ОКД може да създава външни поръчки към доставчик.',
      settingsSnapshot
    );
    if (!input.supplierId) {
      throw new ValidationError('Изберете доставчик за поръчката.');
    }

    const [allRequests, allMaterials, allOffers, allContracts, allInventory, allOrders] =
      await Promise.all([
        this.repo.listAll<ErpRequest>('erp_requests'),
        this.repo.listAll<ErpMaterial>('erp_materials'),
        this.repo.listAll<ErpOffer>('erp_offers'),
        this.repo.listAll<ErpContract>('erp_contracts'),
        this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
        this.repo.listAll<ErpOrder>('erp_orders'),
      ]);
    const linkedReqs = allRequests.filter((r) => input.requestIds.includes(r.id));

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const supplier = await tx.get<ErpSupplier>('erp_suppliers', input.supplierId);
      if (!supplier) throw new NotFoundError('Доставчикът не е намерен.');

      const todayIso = nowIso().slice(0, 10);
      if (input.offerId) {
        const chosenOffer = allOffers.find((o) => o.id === input.offerId);
        if (
          chosenOffer?.isClosedOffer &&
          chosenOffer.openingDeadline &&
          nowIso() < chosenOffer.openingDeadline
        ) {
          throw new ValidationError(
            `Затворената оферта ${chosenOffer.code} е заключена до ${chosenOffer.openingDeadline} (3.6).`
          );
        }
      }

      const targetSiteId =
        input.siteId || input.items?.[0]?.siteId || linkedReqs[0]?.siteId;
      if (!targetSiteId) {
        throw new ValidationError('Посочете обект или изберете заявка от терен.');
      }

      const site = await tx.get<ErpSite>('erp_sites', targetSiteId);
      if (!site) {
        throw new NotFoundError('Обектът не е намерен.');
      }

      const activeSupplierContracts = allContracts.filter(
        (c) =>
          !c.archived &&
          c.kind === 'supplier_framework' &&
          c.status === 'active' &&
          c.partnerId === supplier.id &&
          (!c.startDate || c.startDate <= todayIso) &&
          (!c.endDate || c.endDate >= todayIso) &&
          (c.siteId === site.id || c.siteId === 'all' || !c.siteId)
      );
      const explicitContract = input.contractId
        ? await tx.get<ErpContract>('erp_contracts', input.contractId)
        : undefined;
      if (input.contractId && (!explicitContract || explicitContract.partnerId !== supplier.id)) {
        throw new ValidationError('Избраният рамков договор не съответства на доставчика.');
      }

      const groupedMap = new Map<
        string,
        {
          material: ErpMaterial;
          qtyOrdered: number;
          unitPriceEur: number;
          siteBreakdowns: Map<string, number>;
        }
      >();

      const extractOfferUnitPrice = (offer: ErpOffer, materialId: string): number | undefined => {
        const lineMatch = offer.items?.find((oi) => oi.materialId === materialId);
        if (lineMatch && Number(lineMatch.offeredUnitPriceEur) > 0) {
          return Number(lineMatch.offeredUnitPriceEur);
        }
        if (offer.materialId === materialId && Number(offer.unitPriceEur) > 0) {
          return Number(offer.unitPriceEur);
        }
        return undefined;
      };

      const offerCoversMaterial = (offer: ErpOffer, materialId: string): boolean =>
        offer.materialId === materialId ||
        Boolean(offer.items?.some((oi) => oi.materialId === materialId));

      const resolvePrice = (mat: ErpMaterial, explicitPrice?: number): number => {
        if (explicitPrice !== undefined && Number(explicitPrice) > 0) {
          return Number(explicitPrice);
        }
        if (input.offerId) {
          const off = allOffers.find(
            (o) => o.id === input.offerId && offerCoversMaterial(o, mat.id)
          );
          const offPrice = off ? extractOfferUnitPrice(off, mat.id) : undefined;
          if (offPrice !== undefined) return offPrice;
        }
        if (explicitContract?.items) {
          const cItem = explicitContract.items.find((it) => it.materialId === mat.id);
          if (cItem) return cItem.unitPriceEur;
        }
        for (const c of activeSupplierContracts) {
          const cItem = c.items?.find((it) => it.materialId === mat.id);
          if (cItem) return cItem.unitPriceEur;
        }
        const supOffer = allOffers.find(
          (o) =>
            o.supplierId === supplier.id &&
            offerCoversMaterial(o, mat.id) &&
            !o.archived &&
            (o.status === 'active' || o.status === 'selected') &&
            (!o.validUntil || o.validUntil >= todayIso)
        );
        const supOfferPrice = supOffer ? extractOfferUnitPrice(supOffer, mat.id) : undefined;
        if (supOfferPrice !== undefined) return supOfferPrice;
        return mat.unitPriceEur;
      };

      if (input.items && input.items.length > 0) {
        for (const rawItem of input.items) {
          const mat =
            (await tx.get<ErpMaterial>('erp_materials', rawItem.materialId)) ||
            allMaterials.find((m) => m.id === rawItem.materialId);
          if (!mat) continue;
          const qty = Number(rawItem.quantity || 0);
          if (qty <= 0) continue;
          const itemSiteId = rawItem.siteId || site.id;
          const existing = groupedMap.get(mat.id);
          if (existing) {
            existing.qtyOrdered = round2(existing.qtyOrdered + qty);
            existing.siteBreakdowns.set(
              itemSiteId,
              round2((existing.siteBreakdowns.get(itemSiteId) || 0) + qty)
            );
          } else {
            const sb = new Map<string, number>();
            sb.set(itemSiteId, qty);
            groupedMap.set(mat.id, {
              material: mat,
              qtyOrdered: round2(qty),
              unitPriceEur: resolvePrice(mat, rawItem.unitPriceEur ?? input.unitPriceEur),
              siteBreakdowns: sb,
            });
          }
        }
      } else if (linkedReqs.length > 1 || (linkedReqs.length === 1 && !input.materialId)) {
        for (const req of linkedReqs) {
          const mat =
            (await tx.get<ErpMaterial>('erp_materials', req.materialId)) ||
            allMaterials.find((m) => m.id === req.materialId);
          if (!mat) continue;
          const qty =
            linkedReqs.length === 1 && input.quantity && Number(input.quantity) > 0
              ? Number(input.quantity)
              : Number(req.quantity);
          const existing = groupedMap.get(mat.id);
          if (existing) {
            existing.qtyOrdered = round2(existing.qtyOrdered + qty);
            existing.siteBreakdowns.set(
              req.siteId,
              round2((existing.siteBreakdowns.get(req.siteId) || 0) + qty)
            );
          } else {
            const sb = new Map<string, number>();
            sb.set(req.siteId, qty);
            groupedMap.set(mat.id, {
              material: mat,
              qtyOrdered: round2(qty),
              unitPriceEur: resolvePrice(mat, input.unitPriceEur),
              siteBreakdowns: sb,
            });
          }
        }
      } else {
        const targetMatId = input.materialId || linkedReqs[0]?.materialId;
        if (!targetMatId) {
          throw new ValidationError('Посочете материал или изберете заявка от терен.');
        }
        const material = await tx.get<ErpMaterial>('erp_materials', targetMatId);
        if (!material) {
          throw new NotFoundError('Материалът не е намерен.');
        }
        const qtyFromReqs = linkedReqs.reduce((s, r) => s + r.quantity, 0);
        const qtyOrdered = Number(input.quantity || qtyFromReqs);
        if (qtyOrdered <= 0) {
          throw new ValidationError('Количеството по поръчката трябва да е по-голямо от 0.');
        }
        const sb = new Map<string, number>();
        sb.set(site.id, qtyOrdered);
        groupedMap.set(material.id, {
          material,
          qtyOrdered: round2(qtyOrdered),
          unitPriceEur: resolvePrice(material, input.unitPriceEur),
          siteBreakdowns: sb,
        });
      }

      if (groupedMap.size === 0) {
        throw new ValidationError('Количеството по поръчката трябва да е по-голямо от 0.');
      }

      const orderItems = Array.from(groupedMap.values()).map((entry) => ({
        materialId: entry.material.id,
        materialName: entry.material.name,
        unit: entry.material.unit,
        qtyOrdered: entry.qtyOrdered,
        qtyDelivered: 0,
        unitPriceEur: entry.unitPriceEur,
        siteQty: Object.fromEntries(entry.siteBreakdowns.entries()),
      }));

      const totalAmountEur = round2(
        orderItems.reduce((s, it) => s + round2(it.qtyOrdered * it.unitPriceEur), 0)
      );

      const involvedSiteIds = Array.from(
        new Set([
          site.id,
          ...linkedReqs.map((r) => r.siteId),
          ...(input.items?.map((i) => i.siteId).filter((x): x is string => Boolean(x)) || []),
        ])
      );

      // 3.5 Block PO when free stock exists in WH-CS / WH-BUF (when UI/strict check enabled)
      const freeBufferHits: string[] = [];
      for (const entry of groupedMap.values()) {
        const csInv = allInventory.find((i) => i.id === `WH-CS__${entry.material.id}`);
        const bufInv = allInventory.find((i) => i.id === `WH-BUF__${entry.material.id}`);
        const csFree = Math.max(0, round2((csInv?.qty || 0) - (csInv?.reservedQty || 0)));
        const bufFree = Math.max(0, round2((bufInv?.qty || 0) - (bufInv?.reservedQty || 0)));
        const totalFree = round2(csFree + bufFree);
        if (totalFree >= entry.qtyOrdered && entry.qtyOrdered > 0) {
          freeBufferHits.push(
            `${entry.material.name} (ЦС: ${csFree}, Буфер: ${bufFree} ${entry.material.unit})`
          );
        }
      }
      if (
        input.enforceCsBufferBlock &&
        freeBufferHits.length > 0 &&
        !(input.csBufferOverrideReason || '').trim()
      ) {
        throw new ValidationError(
          `Блокирана поръчка (3.5): Налични свободни количества в ЦС/Свободен буфер: ${freeBufferHits.join('; ')}. Използвайте „Прехвърли вместо да купуваш“ или въведете обосновка.`
        );
      }

      // 3.3 Cash purchase threshold check
      const cashLimit = settings.cashPurchaseLimitEur ?? 500;
      if (input.cashPurchase && totalAmountEur > cashLimit) {
        if (input.enforceCashLimit) {
          throw new ValidationError(
            `Блокирана кешова покупка (3.3): €${totalAmountEur} надвишава лимита €${cashLimit}.`
          );
        }
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Надвишен лимит кешова покупка (€${totalAmountEur} / €${cashLimit})`,
          desc: `Поръчка за ${site.name} над позволения кешов праг без предварително одобрение.`,
          module: 3,
          siteId: site.id,
          entityType: 'order',
          entityId: site.id,
        });
      }

      // 3.6 Block PO over threshold without active valid offer or active framework contract (Stage 1A)
      const offerThreshold = settings.orderOfferRequiredThresholdEur ?? 1000;
      let resolvedContractId: string | undefined = input.contractId || undefined;
      if (!resolvedContractId) {
        const matchedContract = activeSupplierContracts.find((c) =>
          orderItems.some((it) => c.items?.some((ci) => ci.materialId === it.materialId))
        );
        if (matchedContract) resolvedContractId = matchedContract.id;
      }

      if (totalAmountEur > offerThreshold && input.status !== 'draft') {
        const uncoveredMaterials: string[] = [];
        for (const it of orderItems) {
          const coveredByExplicitOffer = Boolean(
            input.offerId &&
              allOffers.some(
                (o) =>
                  o.id === input.offerId &&
                  o.supplierId === supplier.id &&
                  !o.archived &&
                  o.status !== 'closed' &&
                  (!o.validUntil || o.validUntil >= todayIso) &&
                  offerCoversMaterial(o, it.materialId)
              )
          );
          const coveredByOffer =
            coveredByExplicitOffer ||
            allOffers.some(
              (o) =>
                o.supplierId === supplier.id &&
                offerCoversMaterial(o, it.materialId) &&
                !o.archived &&
                o.status !== 'closed' &&
                (!o.validUntil || o.validUntil >= todayIso)
            );
          const coveredByExplicitContract = Boolean(
            explicitContract &&
              explicitContract.kind === 'supplier_framework' &&
              explicitContract.status === 'active' &&
              (!explicitContract.endDate || explicitContract.endDate >= todayIso) &&
              (!explicitContract.items?.length ||
                explicitContract.items.some((ci) => ci.materialId === it.materialId))
          );
          const coveredByFramework =
            coveredByExplicitContract ||
            activeSupplierContracts.some(
              (c) => !c.items?.length || c.items.some((ci) => ci.materialId === it.materialId)
            );

          if (!coveredByOffer && !coveredByFramework) {
            uncoveredMaterials.push(it.materialName);
          }
        }
        if (uncoveredMaterials.length > 0) {
          throw new ValidationError(
            `Блокирана поръчка (т. 3.6): Стойност €${totalAmountEur} над прага €${offerThreshold} без активна оферта или валиден рамков договор за: ${uncoveredMaterials.join(', ')}.`
          );
        }
      }

      const orderId = uid('ORD');
      const code = await this.nextDocCode(tx, 'ПОР');
      const cashDocCode = input.cashPurchase
        ? await this.nextDocCode(tx, 'РКО', { mode: 'continuous', padWidth: 6 })
        : undefined;
      const isDraftOrder = (input.status || 'sent') === 'draft';
      const order: ErpOrder = {
        id: orderId,
        code,
        siteId: site.id,
        siteIds: involvedSiteIds,
        supplierId: supplier.id,
        offerId: input.offerId || undefined,
        contractId: resolvedContractId,
        buyerName: ctx.actorName,
        requestIds: linkedReqs.map((r) => r.id),
        items: orderItems,
        totalAmountEur,
        cashPurchase: Boolean(input.cashPurchase),
        cashDocCode,
        status: input.status || 'sent',
        commitmentBooked: !isDraftOrder,
        clientCapturedAt: ctx.clientCapturedAt || nowIso(),
        createdAt: nowIso(),
      };

      const kssList = await this.repo.listAll<ErpKssLimit>('erp_kss');

      tx.set('erp_orders', order.id, order);

      // 3.5 Anti-split detector (<100 EUR & >= 2 orders within 48h)
      const splitThreshold = settings.antiSplitThresholdEur ?? 100;
      const splitWindowMs = (settings.antiSplitWindowHours ?? 48) * 3600 * 1000;
      if (totalAmountEur < splitThreshold) {
        const recentSmall = allOrders.filter(
          (o) =>
            !o.archived &&
            o.siteId === site.id &&
            o.totalAmountEur < splitThreshold &&
            Date.now() - new Date(o.createdAt).getTime() <= splitWindowMs
        );
        if (recentSmall.length >= 1) {
          this.pushNotification(tx, {
            icon: 'alert',
            tone: 'red',
            title: `АЛАРМА 3.5: Дробене на дребни поръчки (${order.code})`,
            desc: `${recentSmall.length + 1} поръчки < €${splitThreshold} за ${site.name} в последните ${settings.antiSplitWindowHours ?? 48}ч - възможен опит за заобикаляне на одобрение.`,
            module: 3,
            siteId: site.id,
            entityType: 'order',
            entityId: order.id,
          });
        }
      }

      // 3.6 Non-lowest price alarm vs open active offers
      for (const item of orderItems) {
        const openOffers = allOffers
          .filter(
            (o) =>
              !o.archived &&
              offerCoversMaterial(o, item.materialId) &&
              o.status === 'active' &&
              (!o.isClosedOffer || !o.openingDeadline || nowIso() >= o.openingDeadline)
          )
          .map((o) => ({
            offer: o,
            price: extractOfferUnitPrice(o, item.materialId) ?? o.unitPriceEur,
          }))
          .filter((entry) => entry.price > 0);
        if (openOffers.length > 0) {
          const minOffer = openOffers.reduce((min, cur) => (cur.price < min.price ? cur : min), openOffers[0]);
          if (item.unitPriceEur > round2(minOffer.price * 1.01)) {
            this.pushNotification(tx, {
              icon: 'alert',
              tone: 'red',
              title: `АЛАРМА 3.6: Не най-ниска оферта за ${item.materialName}`,
              desc: `Поръчка ${order.code} (€${item.unitPriceEur}/${item.unit}) е над най-ниската активна оферта ${minOffer.offer.code} (€${minOffer.price}).`,
              module: 3,
              siteId: site.id,
              entityType: 'order',
              entityId: order.id,
            });
            break;
          }
        }
      }

      for (const req of linkedReqs) {
        const latestReq = (await tx.get<ErpRequest>('erp_requests', req.id)) || req;
        tx.set('erp_requests', latestReq.id, {
          ...latestReq,
          // Черновата НЕ маркира заявките като окончателно поръчани (само ги свързва)
          status: isDraftOrder
            ? latestReq.status
            : linkedReqs.length > 1
              ? 'consolidated'
              : 'ordered',
          orderIds: Array.from(new Set([...latestReq.orderIds, order.id])),
        });
      }

      // Accumulate committedEur per site & committedQty per KSS limit (само за изпратени поръчки)
      if (!isDraftOrder) {
        await this.applyOrderCommitmentInTx(tx, order, kssList, 1, site);
      }

      const firstItem = orderItems[0];
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_ORDER',
        module: 3,
        entityType: 'order',
        entityId: order.id,
        entityLabel: `${order.code} · ${supplier.name}`,
        siteId: site.id,
        beforeSummary: `requests=${order.requestIds.join(',') || 'manual'}`,
        afterSummary: `total=${totalAmountEur} EUR, items=${orderItems.length} (${firstItem?.qtyOrdered || 0} ${firstItem?.unit || ''})`,
      });

      return order;
    });
  }

  /**
   * Начислява (+1) поетия ангажимент по поръчка: `site.committedEur` и `kss.committedQty`
   * по разпределението на количествата по обекти (`item.siteQty`).
   */
  private async applyOrderCommitmentInTx(
    tx: ErpTx,
    order: ErpOrder,
    kssList: ErpKssLimit[],
    sign: 1 | -1,
    preloadedSite?: ErpSite | null
  ): Promise<void> {
    const siteCommitDelta = new Map<string, number>();
    const kssDelta = new Map<string, number>();
    for (const it of order.items) {
      const breakdown =
        it.siteQty && Object.keys(it.siteQty).length > 0
          ? it.siteQty
          : { [order.siteId]: it.qtyOrdered };
      for (const [sId, rawQty] of Object.entries(breakdown)) {
        const sQty = Number(rawQty || 0);
        if (sQty <= 0) continue;
        siteCommitDelta.set(
          sId,
          round2((siteCommitDelta.get(sId) || 0) + round2(sQty * it.unitPriceEur))
        );
        const kssMatch = kssList.find(
          (k) => k.siteId === sId && k.materialId === it.materialId && !k.archived
        );
        if (kssMatch) {
          kssDelta.set(kssMatch.id, round2((kssDelta.get(kssMatch.id) || 0) + sQty));
        }
      }
    }
    for (const [kssId, dQty] of kssDelta.entries()) {
      const liveKss = await tx.get<ErpKssLimit>('erp_kss', kssId);
      if (!liveKss) continue;
      tx.set('erp_kss', liveKss.id, {
        ...liveKss,
        committedQty: Math.max(0, round2(liveKss.committedQty + sign * dQty)),
      });
    }
    for (const [sId, deltaEur] of siteCommitDelta.entries()) {
      if (deltaEur <= 0) continue;
      const targetSite =
        preloadedSite && preloadedSite.id === sId
          ? preloadedSite
          : await tx.get<ErpSite>('erp_sites', sId);
      if (!targetSite) continue;
      tx.set('erp_sites', targetSite.id, {
        ...targetSite,
        committedEur: Math.max(0, round2((targetSite.committedEur || 0) + sign * deltaEur)),
      });
    }
  }

  /**
   * Потвърждава чернова на поръчка (`draft` -> `sent`) и ТОЧНО ВЕДНЪЖ начислява
   * поетия ангажимент по обекти и КСС позиции.
   */
  async confirmOrder(ctx: ActorContext, orderId: string): Promise<ErpOrder> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_order',
      3,
      'Само Баер в ПТО или Ръководител ОКД може да потвърждава поръчки към доставчик.',
      settingsSnapshot
    );
    const kssList = await this.repo.listAll<ErpKssLimit>('erp_kss');
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const order = await tx.get<ErpOrder>('erp_orders', orderId);
      if (!order) throw new NotFoundError('Поръчката не е намерена.');
      if (order.status !== 'draft') {
        throw new ValidationError(
          `Поръчка ${order.code} не е чернова (статус: ${order.status}) и не може да бъде потвърдена повторно.`
        );
      }
      const alreadyBooked = order.commitmentBooked === true;
      const ts = nowIso();
      const next: ErpOrder = {
        ...order,
        status: 'sent',
        commitmentBooked: true,
        confirmedAt: ts,
        confirmedBy: ctx.actorName,
      };
      tx.set('erp_orders', order.id, next);
      if (!alreadyBooked) {
        await this.applyOrderCommitmentInTx(tx, next, kssList, 1);
      }
      for (const reqId of order.requestIds) {
        const req = await tx.get<ErpRequest>('erp_requests', reqId);
        if (!req) continue;
        if (req.status === 'delivered' || req.status === 'partially_delivered') continue;
        tx.set('erp_requests', req.id, {
          ...req,
          status: order.requestIds.length > 1 ? 'consolidated' : 'ordered',
        });
      }
      this.pushAudit(tx, ctx, effective, {
        action: 'CONFIRM_ORDER',
        module: 3,
        entityType: 'order',
        entityId: order.id,
        entityLabel: order.code,
        siteId: order.siteId,
        beforeSummary: 'status=draft, committed=0',
        afterSummary: `status=sent, committed=${order.totalAmountEur} EUR`,
      });
      return next;
    });
  }

  // =========================================================================
  // SCENARIO D: Delivery & Warehouse Receipt + 3-Way Match + Invoice + Claim
  // =========================================================================
  async confirmDelivery(
    ctx: ActorContext,
    input: {
      orderId?: string;
      requestId?: string;
      supplierId?: string;
      toWarehouseId: string;
      siteId?: string;
      materialId?: string;
      qtyExpected?: number;
      qtyReceived?: number;
      /** Многоредов вход за Офис заприхождаване (Фаза 2 / Фаза 3) */
      items?: Array<{
        materialId: string;
        qtyExpected: number;
        qtyReceived: number;
        unitPriceEur?: number;
        hasDamage?: boolean;
        reason?: string;
        note?: string;
        stageId?: string;
        levelCode?: string;
      }>;
      /** Автоматично създаване на рекламация при разлика/щета (default: true за обратна съвместимост) */
      autoCreateClaims?: boolean;
      invoiceNumber?: string;
      levelCode?: string;
      stageId?: string;
      sourceRampDeliveryId?: string;
      batchNo?: string;
      certificateAttached?: boolean;
      certificateName?: string;
      hasDamage: boolean;
      damageNotes?: string;
      photoNames?: string[];
      enforceDamagePhoto?: boolean;
      anprPlate?: string;
      receiptPhase?: 'phase1_operational' | 'phase2_original';
      physicalOriginalReceived?: boolean;
      clockOfflineAt?: string;
      clockServerAt?: string;
      blindCountApplied?: boolean;
      offlineQueued?: boolean;
      packagingQty?: number;
      packagingType?: 'pallet' | 'cable_drum';
      depositEur?: number;
      gpsLat?: number;
      gpsLng?: number;
    }
  ): Promise<{
    delivery: ErpDelivery;
    inventoryAfter: number;
    claim?: ErpClaim;
    claims?: ErpClaim[];
    movements?: ErpStockMovement[];
  }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'confirm_delivery', 1, undefined, settingsSnapshot);
    const hasMulti = Array.isArray(input.items) && input.items.length > 0;
    if (!input.toWarehouseId) {
      throw new ValidationError('Целевият склад е задължителен.');
    }
    if (!hasMulti && !input.materialId) {
      throw new ValidationError('Целевият склад и материалът са задължителни.');
    }
    if (!hasMulti && (Number(input.qtyReceived) < 0 || Number(input.qtyExpected) <= 0)) {
      throw new ValidationError('Количествата за приемане трябва да са валидни числа.');
    }
    const anyLineDamage =
      Boolean(input.hasDamage) || Boolean(hasMulti && input.items!.some((it) => it.hasDamage));
    if (
      input.hasDamage &&
      !(input.damageNotes || '').trim() &&
      !(hasMulti && input.items!.some((it) => (it.reason || it.note || '').trim()))
    ) {
      throw new ValidationError('При отбелязана щета/липса въведете описание за рекламация.');
    }
    if (
      input.enforceDamagePhoto &&
      anyLineDamage &&
      !(input.photoNames && input.photoNames.some((p) => p.trim().length > 0))
    ) {
      throw new ValidationError(
        'При отбелязана щета/брак прикачването/заснемането на снимка от таблета е задължително (1.7).'
      );
    }

    const requests = await this.repo.listAll<ErpRequest>('erp_requests');
    const kssListForCommit = await this.repo.listAll<ErpKssLimit>('erp_kss');
    const shouldAutoClaim = input.autoCreateClaims !== false;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const periodSettings = await this.loadSettings(tx);
      this.assertPeriodOpen(
        periodSettings,
        input.clockOfflineAt || ctx.clientCapturedAt,
        'Доставката (складово заприхождаване)'
      );

      const warehouse = await tx.get<ErpWarehouse>('erp_warehouses', input.toWarehouseId);
      if (!warehouse) {
        throw new NotFoundError('Складът не е намерен.');
      }

      const order = input.orderId
        ? await tx.get<ErpOrder>('erp_orders', input.orderId)
        : null;
      const siteId = input.siteId || warehouse.siteId || order?.siteId;
      const site = siteId ? await tx.get<ErpSite>('erp_sites', siteId) : null;

      const rawLines = hasMulti
        ? input.items!
        : [
            {
              materialId: input.materialId!,
              qtyExpected: Number(input.qtyExpected),
              qtyReceived: Number(input.qtyReceived),
              hasDamage: input.hasDamage,
              reason: input.damageNotes,
              stageId: input.stageId,
              levelCode: input.levelCode,
            },
          ];

      const deliveryId = uid('DEL');
      const code = await this.nextDocCode(tx, 'ДОС');
      const ts = nowIso();
      const batchCode = input.batchNo?.trim() || `LOT-${ts.slice(2, 10).replace(/-/g, '')}`;
      const clockOffline = input.clockOfflineAt || ts;
      const clockServer = input.clockServerAt || ts;
      const clockDriftMinutes = Math.round(
        Math.abs(new Date(clockServer).getTime() - new Date(clockOffline).getTime()) / 60000
      );
      const clockTamperFlag = Number.isFinite(clockDriftMinutes) && clockDriftMinutes > 5;

      const docLines: DocumentLineItem[] = [];
      const createdClaims: ErpClaim[] = [];
      const createdMovements: ErpStockMovement[] = [];
      const invCache = new Map<string, ErpInventoryBalance | null>();
      const deliveredDeltaByMat = new Map<string, number>();
      let firstBalanceAfter = 0;

      for (let idx = 0; idx < rawLines.length; idx++) {
        const rl = rawLines[idx];
        const qtyExp = Number(rl.qtyExpected || 0);
        const qtyRec = Number(rl.qtyReceived || 0);
        if (qtyRec < 0 || qtyExp < 0) {
          throw new ValidationError('Количествата за приемане не могат да бъдат отрицателни.');
        }
        const material = await tx.get<ErpMaterial>('erp_materials', rl.materialId);
        if (!material) {
          throw new NotFoundError(`Материалът (${rl.materialId}) не е намерен.`);
        }

        const ordItem = order?.items.find((it) => it.materialId === material.id);
        const unitPriceEur =
          rl.unitPriceEur !== undefined && Number(rl.unitPriceEur) > 0
            ? Number(rl.unitPriceEur)
            : ordItem?.unitPriceEur ?? material.unitPriceEur;
        const lineHasShortage = qtyExp > 0 && qtyRec < qtyExp - 0.0001;
        const lineHasDamage = Boolean(rl.hasDamage || (rawLines.length === 1 && input.hasDamage));

        const invKey = `${warehouse.id}__${material.id}`;
        let existingInv = invCache.get(invKey);
        if (existingInv === undefined) {
          existingInv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
        }
        const balanceAfter = round2((existingInv?.qty || 0) + qtyRec);
        if (idx === 0) firstBalanceAfter = balanceAfter;
        const wac = applyWacReceipt(existingInv, qtyRec, unitPriceEur, material.unitPriceEur);

        const nextInv: ErpInventoryBalance = {
          id: invKey,
          warehouseId: warehouse.id,
          materialId: material.id,
          qty: balanceAfter,
          reservedQty: existingInv?.reservedQty || 0,
          unit: material.unit,
          lastMovementAt: ts,
          avgUnitCostEur: wac.avgUnitCostEur,
          totalValueEur: wac.totalValueEur,
        };
        invCache.set(invKey, nextInv);
        tx.set('erp_inventory', invKey, nextInv);

        if (qtyRec > 0 || rawLines.length === 1) {
          const mov: ErpStockMovement = {
            id: uid('MOV'),
            type: 'receipt',
            materialId: material.id,
            warehouseId: warehouse.id,
            siteId: site?.id,
            deliveryId,
            orderId: order?.id,
            qtyDelta: qtyRec,
            balanceAfter,
            unit: material.unit,
            unitCostEur: unitPriceEur,
            totalCostEur: round2(qtyRec * unitPriceEur),
            referenceDoc: code,
            reason: order
              ? `Приемане по поръчка ${order.code} (партида ${batchCode})`
              : `Приемане без поръчка (партида ${batchCode})`,
            actorName: ctx.actorName,
            actorRole: effective,
            clientCapturedAt: clockOffline || ctx.clientCapturedAt || ts,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', mov.id, mov);
          createdMovements.push(mov);
        }

        deliveredDeltaByMat.set(
          material.id,
          round2((deliveredDeltaByMat.get(material.id) || 0) + qtyRec)
        );

        let lineClaim: ErpClaim | undefined;
        if (shouldAutoClaim && (lineHasDamage || lineHasShortage)) {
          const diffQty = Math.max(0, round2(qtyExp - qtyRec));
          const claimId = uid('CLM');
          const claimCode = await this.nextDocCode(tx, 'РК');
          lineClaim = {
            id: claimId,
            code: claimCode,
            kind: 'supplier_claim',
            siteId: site?.id || 'SITE-AV01',
            deliveryId,
            orderId: order?.id,
            subcontractorId: input.supplierId || order?.supplierId,
            materialId: material.id,
            qty: diffQty || qtyRec,
            amountEur: round2((diffQty || qtyRec) * unitPriceEur),
            reason:
              rl.reason?.trim() ||
              input.damageNotes?.trim() ||
              `Разлика при приемане (${material.name}): очаквани ${qtyExp}, получени ${qtyRec} ${material.unit}`,
            photoAttachmentName: input.photoNames?.[0],
            holdPayment: true,
            status: 'pending',
            createdAt: ts,
          };
          createdClaims.push(lineClaim);
        }

        docLines.push({
          lineId: `LN-${idx + 1}`,
          materialId: material.id,
          code: material.code,
          materialName: material.name,
          unit: material.unit,
          qtyOrdered: qtyExp,
          qtyReceived: qtyRec,
          unitPriceEur: round2(unitPriceEur),
          lineTotalEur: round2(qtyRec * unitPriceEur),
          buyerGroup: material.buyerRoleOwner,
          stageId: rl.stageId || input.stageId,
          levelCode: rl.levelCode || input.levelCode,
          lineStatus: lineHasDamage || lineHasShortage ? 'claim_flagged' : 'ok',
          reason:
            rl.reason?.trim() ||
            (lineHasShortage
              ? `Липса ${round2(qtyExp - qtyRec)} ${material.unit}`
              : lineHasDamage
                ? input.damageNotes?.trim() || 'Щета при доставка'
                : undefined),
          note: rl.note?.trim() || undefined,
          claimId: lineClaim?.id,
        });
      }

      const firstLine = docLines[0];
      const totalAmountEur = round2(docLines.reduce((s, l) => s + l.lineTotalEur, 0));
      const anyDeviation = docLines.some((l) => l.lineStatus === 'claim_flagged');

      const delivery: ErpDelivery = {
        id: deliveryId,
        code,
        kind: order ? 'order_receipt' : 'without_order',
        orderId: order?.id,
        requestId: input.requestId || order?.requestIds[0],
        supplierId: input.supplierId || order?.supplierId,
        toWarehouseId: warehouse.id,
        siteId: site?.id,
        materialId: firstLine.materialId,
        qtyExpected: firstLine.qtyOrdered || 0,
        qtyReceived: firstLine.qtyReceived || 0,
        unit: firstLine.unit,
        items: docLines,
        levelCode: input.levelCode || firstLine.levelCode,
        stageId: input.stageId || firstLine.stageId,
        invoiceNumber: input.invoiceNumber?.trim() || undefined,
        totalAmountEur,
        claimIds: createdClaims.length > 0 ? createdClaims.map((c) => c.id) : undefined,
        batchNo: batchCode,
        certificateAttached: Boolean(input.certificateAttached),
        certificateName: input.certificateName?.trim() || undefined,
        hasDamage: anyLineDamage,
        damageNotes: input.damageNotes?.trim() || undefined,
        photoNames: input.photoNames?.map((p) => p.trim()).filter(Boolean) || [],
        claimId: createdClaims[0]?.id,
        anprPlate: input.anprPlate?.trim() || 'CB 4821 KP',
        videoVerified: false,
        gpsVerified:
          site && input.gpsLat !== undefined && input.gpsLng !== undefined
            ? evaluateSiteGeofence(input.gpsLat, input.gpsLng, site).inside
            : false,
        clockOfflineAt: clockOffline,
        clockServerAt: clockServer,
        clockDriftMinutes,
        clockTamperFlag,
        blindCountApplied: input.blindCountApplied ?? true,
        unorderedFlag: !order,
        offlineQueued: Boolean(input.offlineQueued),
        packagingQty: input.packagingQty,
        packagingType: input.packagingType,
        depositEur: input.depositEur,
        receivedByName: ctx.actorName,
        status: createdClaims.length > 0 || anyDeviation ? 'claim_hold' : 'confirmed',
        receiptPhase:
          input.receiptPhase ||
          (input.physicalOriginalReceived ? 'phase2_original' : 'phase1_operational'),
        physicalOriginalReceived: Boolean(input.physicalOriginalReceived),
        createdBy: ctx.actorName,
        clientCapturedAt: clockOffline || ctx.clientCapturedAt || ts,
        createdAt: ts,
      };

      tx.set('erp_deliveries', delivery.id, delivery);

      // Mark originating Tablet Ramp Phase-1 protocol as processed if linked
      if (input.sourceRampDeliveryId) {
        const rampDoc = await tx.get<ErpDelivery>('erp_deliveries', input.sourceRampDeliveryId);
        if (rampDoc && rampDoc.status === 'pending_office') {
          tx.set('erp_deliveries', rampDoc.id, {
            ...rampDoc,
            status: 'confirmed',
            confirmedAt: ts,
            receiptPhase: 'phase2_original',
            physicalOriginalReceived: Boolean(input.physicalOriginalReceived),
          });
        }
      }

      if (!order) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Доставка без поръчка -> за проверка от ОКД (${delivery.code})`,
          desc:
            docLines.length > 1
              ? `${docLines.length} позиции (€${totalAmountEur}) приети без ПОР - изисква проверка от ОКД и свързване с оферта/ПОР.`
              : `${firstLine.materialName} (${firstLine.qtyReceived} ${firstLine.unit}) приет без ПОР - чака проверка от ОКД.`,
          module: 1,
          siteId: site?.id,
          entityType: 'delivery',
          entityId: delivery.id,
          severity: 'critical',
          ownerRole: 'okd',
        });
      }
      if (clockTamperFlag) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `АЛАРМА 1.5: Манипулация на часовник (${clockDriftMinutes} мин)`,
          desc: `Доставка ${delivery.code}: таблет ${clockOffline} vs сървър ${clockServer}.`,
          module: 1,
          siteId: site?.id,
          entityType: 'delivery',
          entityId: delivery.id,
        });
      }

      if (createdClaims.length > 0) {
        for (const clm of createdClaims) {
          tx.set('erp_claims', clm.id, clm);
          this.pushNotification(tx, {
            icon: 'alert',
            tone: 'red',
            title: `Рекламация от рампата ${clm.code}`,
            desc: `${delivery.code} (${clm.reason}) — плащането е задържано`,
            module: 1,
            siteId: site?.id,
            entityType: 'claim',
            entityId: clm.id,
          });
        }
      } else {
        this.pushNotification(tx, {
          icon: 'check',
          tone: 'blue',
          title: `Приета доставка ${delivery.code}`,
          desc:
            docLines.length > 1
              ? `${docLines.length} позиции (€${totalAmountEur}) в ${warehouse.name}`
              : `${firstLine.materialName}: +${firstLine.qtyReceived} ${firstLine.unit} в ${warehouse.name}`,
          module: 1,
          siteId: site?.id,
          entityType: 'delivery',
          entityId: delivery.id,
        });
      }

      if (order) {
        const nextItems = order.items.map((it) => {
          const delta = deliveredDeltaByMat.get(it.materialId) || 0;
          return delta > 0 ? { ...it, qtyDelivered: round2(it.qtyDelivered + delta) } : it;
        });
        const allLinesDelivered = nextItems.every(
          (it) => it.qtyDelivered >= it.qtyOrdered - 0.0001
        );
        const orderStatus = allLinesDelivered ? 'delivered' : 'partially_delivered';
        const commitmentBooked = order.commitmentBooked ?? order.status !== 'draft';

        tx.set('erp_orders', order.id, {
          ...order,
          items: nextItems,
          status: orderStatus,
          commitmentBooked,
        });

        // Намаляване на открития поет ангажимент пропорционално на приетото (без да слиза под 0)
        if (commitmentBooked) {
          const commitSiteId =
            site && (order.siteIds?.includes(site.id) || order.siteId === site.id)
              ? site.id
              : order.siteId;
          let releaseEur = 0;
          const kssRelease = new Map<string, number>();
          for (const it of order.items) {
            const delta = deliveredDeltaByMat.get(it.materialId) || 0;
            if (delta <= 0) continue;
            const openQty = Math.max(0, round2(it.qtyOrdered - it.qtyDelivered));
            const relQty = Math.min(delta, openQty);
            if (relQty <= 0) continue;
            releaseEur = round2(releaseEur + round2(relQty * it.unitPriceEur));
            const kssMatch = kssListForCommit.find(
              (k) => k.siteId === commitSiteId && k.materialId === it.materialId && !k.archived
            );
            if (kssMatch) {
              kssRelease.set(kssMatch.id, round2((kssRelease.get(kssMatch.id) || 0) + relQty));
            }
          }
          for (const [kssId, relQty] of kssRelease.entries()) {
            const liveKss = await tx.get<ErpKssLimit>('erp_kss', kssId);
            if (liveKss) {
              tx.set('erp_kss', liveKss.id, {
                ...liveKss,
                committedQty: Math.max(0, round2(liveKss.committedQty - relQty)),
              });
            }
          }
          if (releaseEur > 0) {
            const commitSite =
              site && site.id === commitSiteId
                ? site
                : await tx.get<ErpSite>('erp_sites', commitSiteId);
            if (commitSite) {
              tx.set('erp_sites', commitSite.id, {
                ...commitSite,
                committedEur: Math.max(0, round2((commitSite.committedEur || 0) - releaseEur)),
              });
            }
          }
        }

        // Update linked requests
        for (const reqId of order.requestIds) {
          const reqDoc =
            (await tx.get<ErpRequest>('erp_requests', reqId)) ||
            requests.find((r) => r.id === reqId);
          if (reqDoc) {
            tx.set('erp_requests', reqDoc.id, {
              ...reqDoc,
              status: orderStatus === 'delivered' ? 'delivered' : 'partially_delivered',
            });
          }
        }
      } else if (input.requestId) {
        const reqDoc = await tx.get<ErpRequest>('erp_requests', input.requestId);
        if (reqDoc) {
          tx.set('erp_requests', reqDoc.id, {
            ...reqDoc,
            status: (firstLine.qtyReceived || 0) >= reqDoc.quantity ? 'delivered' : 'partially_delivered',
          });
        }
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CONFIRM_DELIVERY',
        module: 1,
        entityType: 'delivery',
        entityId: delivery.id,
        entityLabel:
          docLines.length > 1
            ? `${delivery.code} · ${docLines.length} поз.`
            : `${delivery.code} · ${firstLine.materialName}`,
        siteId: site?.id,
        beforeSummary: `order=${order?.code || 'without_order'}`,
        afterSummary: `lines=${docLines.length}, totalEur=${totalAmountEur}, movements=${createdMovements.length}, claims=${createdClaims.map((c) => c.code).join(',') || 'none'}`,
      });

      return {
        delivery,
        inventoryAfter: firstBalanceAfter,
        claim: createdClaims[0],
        claims: createdClaims,
        movements: createdMovements,
      };
    });
  }

  /**
   * Опростен таблетен протокол от Рампа (Домакин на обект — без цени, едри единици + снимки).
   * Влиза директно в опашката на Офиса („Чака офис обработка — Фаза 2“).
   */
  async submitRampDeliveryToOffice(
    ctx: ActorContext,
    input: {
      siteId: string;
      toWarehouseId: string;
      orderId?: string;
      supplierId?: string;
      materialId?: string;
      coarseSummary: string;
      coarseQty?: number;
      hasDamage: boolean;
      damageNotes?: string;
      photoNames: string[];
      rampAttachments?: ErpRampAttachment[];
      anprPlate?: string;
    }
  ): Promise<ErpDelivery> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'confirm_delivery', 1, undefined, settingsSnapshot);
    if (!input.coarseSummary.trim()) {
      throw new ValidationError('Въведете наедро пристигналите единици (напр. 6 палета, 2 ролки).');
    }
    if (!input.photoNames || input.photoNames.length === 0) {
      throw new ValidationError('Направете поне 1 снимка на стоката или фактурата/товарителницата.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const warehouse = await tx.get<ErpWarehouse>('erp_warehouses', input.toWarehouseId);
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      const order = input.orderId
        ? await tx.get<ErpOrder>('erp_orders', input.orderId)
        : null;
      const firstMatId =
        input.materialId || order?.items[0]?.materialId || 'MAT-01';
      const mat = await tx.get<ErpMaterial>('erp_materials', firstMatId);
      const ts = nowIso();
      const code = await this.nextDocCode(tx, 'РМП');

      const delivery: ErpDelivery = {
        id: uid('DEL'),
        code,
        kind: order ? 'order_receipt' : 'without_order',
        orderId: order?.id,
        supplierId: input.supplierId || order?.supplierId,
        toWarehouseId: warehouse?.id || input.toWarehouseId,
        siteId: site?.id || input.siteId,
        materialId: mat?.id || firstMatId,
        qtyExpected: order?.items[0]?.qtyOrdered || Number(input.coarseQty || 1),
        qtyReceived: Number(input.coarseQty || 1),
        unit: mat?.unit || 'бр.',
        coarseSummary: input.coarseSummary.trim(),
        rampSubmittedBy: ctx.actorName,
        batchNo: `RAMP-${ts.slice(2, 10).replace(/-/g, '')}`,
        certificateAttached: false,
        hasDamage: Boolean(input.hasDamage),
        damageNotes: input.damageNotes?.trim() || undefined,
        photoNames: input.photoNames.map((p) => p.trim()).filter(Boolean),
        ...(input.rampAttachments && input.rampAttachments.length > 0
          ? { rampAttachments: input.rampAttachments }
          : {}),
        anprPlate: input.anprPlate?.trim() || undefined,
        clockOfflineAt: ctx.clientCapturedAt || ts,
        clockServerAt: ts,
        unorderedFlag: !order,
        receivedByName: ctx.actorName,
        status: 'pending_office',
        receiptPhase: 'phase1_operational',
        physicalOriginalReceived: false,
        createdBy: ctx.actorName,
        clientCapturedAt: ctx.clientCapturedAt || ts,
        createdAt: ts,
      };

      tx.set('erp_deliveries', delivery.id, delivery);

      this.pushNotification(tx, {
        icon: input.hasDamage || !order ? 'alert' : 'doc',
        tone: input.hasDamage || !order ? 'red' : 'amber',
        title: `Рампа протокол ${delivery.code} чака офис обработка (Фаза 2)`,
        desc: `${site?.name || input.siteId}: ${delivery.coarseSummary} · ${delivery.photoNames.length} снимки${input.hasDamage ? ' · ВИДИМА ЩЕТА!' : ''}${!order ? ' · БЕЗ ПОРЪЧКА!' : ''}`,
        module: 2,
        siteId: site?.id,
        entityType: 'delivery',
        entityId: delivery.id,
        ownerRole: 'operator',
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'RAMP_SUBMIT_TO_OFFICE',
        module: 1,
        entityType: 'delivery',
        entityId: delivery.id,
        entityLabel: `${delivery.code} · ${delivery.coarseSummary}`,
        siteId: site?.id,
        beforeSummary: 'приемане на рампа (Таблет)',
        afterSummary: `status=pending_office, photos=${delivery.photoNames.length}, damage=${input.hasDamage}`,
      });

      return delivery;
    });
  }

  /**
   * 1-клик „Генерирай рекламация за редовете с разлика/щета“ за многоредова доставка.
   */
  async generateClaimsForDeliveryDeviations(
    ctx: ActorContext,
    input: { deliveryId: string; reasonOverride?: string }
  ): Promise<{ claims: ErpClaim[]; delivery: ErpDelivery }> {
    const effective = assertAuthorized(ctx, 'create_claim', 1);
    const allMats = await this.repo.listAll<ErpMaterial>('erp_materials');

    return this.runOriginTx(ctx, async (tx) => {
      const delivery = await tx.get<ErpDelivery>('erp_deliveries', input.deliveryId);
      if (!delivery) throw new NotFoundError('Доставката не е намерена.');

      const lines = getDocumentLines(delivery, allMats);
      const ts = nowIso();
      const created: ErpClaim[] = [];
      const updatedLines: DocumentLineItem[] = [];

      for (const line of lines) {
        const ordered = Number(line.qtyOrdered ?? 0);
        const received = Number(line.qtyReceived ?? 0);
        const shortage = Math.max(0, round2(ordered - received));
        const needsClaim =
          !line.claimId &&
          (line.lineStatus === 'claim_flagged' || shortage > 0.0001 || delivery.hasDamage);

        if (needsClaim) {
          const claimId = uid('CLM');
          const claimCode = await this.nextDocCode(tx, 'РК');
          const claimQty = shortage > 0 ? shortage : Math.max(1, received || ordered);
          const clm: ErpClaim = {
            id: claimId,
            code: claimCode,
            kind: 'supplier_claim',
            siteId: delivery.siteId || 'SITE-AV01',
            deliveryId: delivery.id,
            orderId: delivery.orderId,
            subcontractorId: delivery.supplierId,
            materialId: line.materialId,
            qty: claimQty,
            amountEur: round2(claimQty * (line.unitPriceEur || 0)),
            reason:
              input.reasonOverride?.trim() ||
              line.reason ||
              delivery.damageNotes ||
              `Отклонение по ${delivery.code} (${line.materialName}): поръчани ${ordered}, приети ${received} ${line.unit}`,
            photoAttachmentName: delivery.photoNames[0],
            holdPayment: true,
            status: 'pending',
            createdAt: ts,
          };
          tx.set('erp_claims', clm.id, clm);
          created.push(clm);
          updatedLines.push({
            ...line,
            lineStatus: 'claim_flagged',
            claimId: clm.id,
          });
        } else {
          updatedLines.push(line);
        }
      }

      if (created.length === 0) {
        throw new ValidationError('Няма редове с нерегистрирана разлика или щета по тази доставка.');
      }

      const nextClaimIds = Array.from(
        new Set([
          ...(delivery.claimIds || []),
          ...(delivery.claimId ? [delivery.claimId] : []),
          ...created.map((c) => c.id),
        ])
      );
      const updatedDelivery: ErpDelivery = {
        ...delivery,
        items: updatedLines,
        claimId: delivery.claimId || created[0].id,
        claimIds: nextClaimIds,
        status: 'claim_hold',
      };
      tx.set('erp_deliveries', delivery.id, updatedDelivery);

      this.pushNotification(tx, {
        icon: 'alert',
        tone: 'red',
        title: `Генерирани ${created.length} рекламации по ${delivery.code}`,
        desc: created.map((c) => `${c.code} (€${c.amountEur})`).join(', ') + ' — плащането е задържано.',
        module: 1,
        siteId: delivery.siteId,
        entityType: 'delivery',
        entityId: delivery.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'GENERATE_DELIVERY_CLAIMS',
        module: 1,
        entityType: 'delivery',
        entityId: delivery.id,
        entityLabel: `${delivery.code} · ${created.length} рекламации`,
        siteId: delivery.siteId,
        beforeSummary: `claims=${delivery.claimIds?.length || 0}`,
        afterSummary: `created=${created.map((c) => c.code).join(',')}`,
      });

      return { claims: created, delivery: updatedDelivery };
    });
  }

  async createInvoiceWith3WayMatch(
    ctx: ActorContext,
    input: {
      number: string;
      supplierId: string;
      orderId?: string;
      deliveryId?: string;
      invoiceQty: number;
      totalAmountEur: number;
      docType?: InvoiceDocType;
      priceMode?: InvoicePriceMode;
      vatRegime?: InvoiceVatRegime;
      issuedAt?: string;
      taxEventDate?: string;
      dueDate?: string;
      siteAllocations: Array<{ siteId: string; pct: number }>;
      aiExtracted?: boolean;
      receiptPhase?: 'phase1_operational' | 'phase2_original';
      physicalOriginalReceived?: boolean;
      lineItems?: Array<{
        materialId: string;
        materialName: string;
        unit: string;
        orderedQty: number;
        receivedQty: number;
        invoicedQty: number;
        unitPriceEur: number;
        totalEur: number;
      }>;
    }
  ): Promise<ErpInvoice> {
    const effective = assertAuthorized(ctx, 'create_invoice', 2);
    if (!input.number.trim() || !input.supplierId || input.totalAmountEur <= 0) {
      throw new ValidationError('Номер на фактура, доставчик и сума > 0 са задължителни.');
    }
    const pctSum = input.siteAllocations.reduce((s, a) => s + Number(a.pct || 0), 0);
    if (input.siteAllocations.length === 0 || Math.abs(pctSum - 100) > 0.1) {
      throw new ValidationError('Разпределението по обекти трябва да има общ сбор 100%.');
    }

    const [allContracts, allSuppliers, preSettings, allInvoicesBefore] = await Promise.all([
      this.repo.listAll<ErpContract>('erp_contracts'),
      this.repo.listAll<ErpSupplier>('erp_suppliers'),
      this.repo.getSettings(),
      this.repo.listAll<ErpInvoice>('erp_invoices'),
    ]);
    const supplier = allSuppliers.find((s) => s.id === input.supplierId);
    const vat = computeInvoiceVatBreakdown(
      Number(input.totalAmountEur),
      input.priceMode || preSettings.defaultInvoicePriceMode || 'excl_vat',
      input.vatRegime || '20_standard',
      preSettings.taxRegimes
    );
    const costingAmt = vat.costingAmount;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);

      const order = input.orderId
        ? await tx.get<ErpOrder>('erp_orders', input.orderId)
        : null;
      const delivery = input.deliveryId
        ? await tx.get<ErpDelivery>('erp_deliveries', input.deliveryId)
        : null;

      const orderQty = order
        ? order.items.reduce((s, it) => s + it.qtyOrdered, 0)
        : 0;
      const orderAmt = order ? order.totalAmountEur : 0;
      const receiptQty = delivery
        ? delivery.items && delivery.items.length > 0
          ? round2(delivery.items.reduce((s, it) => s + Number(it.qtyReceived || 0), 0))
          : delivery.qtyReceived
        : 0;

      const settings = await this.loadSettings(tx);
      this.assertPeriodOpen(
        settings,
        input.taxEventDate || input.issuedAt || ctx.clientCapturedAt,
        `Фактура ${input.number.trim()}`
      );
      const toleranceEur = settings.threeWayToleranceEur ?? 1;

      // Частично фактуриране по реално приетите количества на конкретна доставка
      const hasOrderAndDelivery = order !== null && delivery !== null;
      const deliveryLines: Array<{ materialId: string; qtyReceived: number; unitPriceEur: number }> =
        delivery
          ? delivery.items && delivery.items.length > 0
            ? delivery.items.map((it) => ({
                materialId: it.materialId,
                qtyReceived: Number(it.qtyReceived || 0),
                unitPriceEur: Number(it.unitPriceEur || 0),
              }))
            : [
                {
                  materialId: delivery.materialId,
                  qtyReceived: Number(delivery.qtyReceived || 0),
                  unitPriceEur: 0,
                },
              ]
          : [];
      const expectedDeliveredAmt = hasOrderAndDelivery
        ? round2(
            deliveryLines.reduce((s, dl) => {
              const oi = order!.items.find((it) => it.materialId === dl.materialId);
              const unit = oi?.unitPriceEur ?? dl.unitPriceEur;
              return s + round2(dl.qtyReceived * unit);
            }, 0)
          )
        : 0;
      const overReceivedLines = hasOrderAndDelivery
        ? order!.items.filter((it) => it.qtyDelivered > it.qtyOrdered + 0.01).map((it) => it.materialName)
        : [];
      const isActiveInvoice = (i: ErpInvoice) =>
        !i.archived && i.approvalStatus !== 'rejected' && i.docType !== '03_credit_note';
      const prevDeliveryInvoices = delivery
        ? allInvoicesBefore.filter((i) => isActiveInvoice(i) && i.deliveryId === delivery.id)
        : [];
      const prevInvoicedQtyForDelivery = round2(
        prevDeliveryInvoices.reduce((s, i) => s + Number(i.threeWayMatch?.invoiceQty || 0), 0)
      );
      const prevOrderInvoices = order
        ? allInvoicesBefore.filter((i) => isActiveInvoice(i) && i.orderId === order.id)
        : [];
      const prevInvoicedQtyForOrder = round2(
        prevOrderInvoices.reduce((s, i) => s + Number(i.threeWayMatch?.invoiceQty || 0), 0)
      );
      const orderDeliveredQty = order
        ? round2(order.items.reduce((s, it) => s + Number(it.qtyDelivered || 0), 0))
        : 0;
      const thisInvoiceQty = Number(input.invoiceQty || 0);
      const perLineDuplicate = Boolean(
        delivery &&
          input.lineItems?.some((li) => {
            const recLine = deliveryLines
              .filter((dl) => dl.materialId === li.materialId)
              .reduce((s, dl) => s + dl.qtyReceived, 0);
            const prevLineQty = prevDeliveryInvoices.reduce(
              (s, i) =>
                s +
                (i.lineItems || [])
                  .filter((pl) => pl.materialId === li.materialId)
                  .reduce((ss, pl) => ss + Number(pl.invoicedQty || 0), 0),
              0
            );
            return prevLineQty + Number(li.invoicedQty || 0) > recLine + 0.01;
          })
      );
      const duplicateInvoicing =
        (delivery !== null &&
          prevDeliveryInvoices.length > 0 &&
          prevInvoicedQtyForDelivery + thisInvoiceQty > receiptQty + 0.01) ||
        (hasOrderAndDelivery &&
          prevOrderInvoices.length > 0 &&
          prevInvoicedQtyForOrder + thisInvoiceQty > orderDeliveredQty + 0.01) ||
        perLineDuplicate;

      // P1.4: Check invoice unit prices against active framework contracts & order unit prices
      const todayIso = nowIso().slice(0, 10);
      const activeContracts = allContracts.filter(
        (c) =>
          !c.archived &&
          c.kind === 'supplier_framework' &&
          c.status === 'active' &&
          c.partnerId === input.supplierId &&
          (!c.endDate || c.endDate >= todayIso)
      );
      const orderContract = order?.contractId
        ? await tx.get<ErpContract>('erp_contracts', order.contractId)
        : null;
      const candidateContracts = orderContract
        ? [orderContract, ...activeContracts.filter((c) => c.id !== orderContract.id)]
        : activeContracts;

      const contractedPriceViolations: string[] = [];
      if (input.lineItems && input.lineItems.length > 0) {
        for (const li of input.lineItems) {
          let contractedUnit: number | undefined;
          let sourceCode = '';
          for (const c of candidateContracts) {
            const cItem = c.items?.find((ci) => ci.materialId === li.materialId);
            if (cItem && cItem.unitPriceEur > 0) {
              contractedUnit = cItem.unitPriceEur;
              sourceCode = `договор ${c.code}`;
              break;
            }
          }
          if (contractedUnit === undefined && order) {
            const ordLine = order.items.find((oi) => oi.materialId === li.materialId);
            if (ordLine && ordLine.unitPriceEur > 0) {
              contractedUnit = ordLine.unitPriceEur;
              sourceCode = `поръчка ${order.code}`;
            }
          }
          const lineNetUnit =
            vat.priceMode === 'incl_vat' && vat.vatRate > 0
              ? round2(Number(li.unitPriceEur) / (1 + vat.vatRate / 100))
              : round2(Number(li.unitPriceEur));
          if (contractedUnit !== undefined && lineNetUnit > contractedUnit + 0.01) {
            contractedPriceViolations.push(
              `${li.materialName}: фактура ДО €${lineNetUnit} > ${sourceCode} €${round2(contractedUnit)}`
            );
          }
        }
      } else if (order && order.items.length === 1 && Number(input.invoiceQty) > 0) {
        const oi = order.items[0];
        let contractedUnit = oi.unitPriceEur;
        let sourceCode = `поръчка ${order.code}`;
        for (const c of candidateContracts) {
          const cItem = c.items?.find((ci) => ci.materialId === oi.materialId);
          if (cItem && cItem.unitPriceEur > 0) {
            contractedUnit = cItem.unitPriceEur;
            sourceCode = `договор ${c.code}`;
            break;
          }
        }
        const impliedUnit = round2(costingAmt / Number(input.invoiceQty));
        if (contractedUnit > 0 && impliedUnit > contractedUnit + 0.01) {
          contractedPriceViolations.push(
            `${oi.materialName}: фактура ДО €${impliedUnit} > ${sourceCode} €${round2(contractedUnit)}`
          );
        }
      }

      const lineMismatch = Boolean(
        input.lineItems?.some(
          (l) =>
            (!hasOrderAndDelivery && Math.abs(Number(l.orderedQty) - Number(l.receivedQty)) > 0.01) ||
            Math.abs(Number(l.receivedQty) - Number(l.invoicedQty)) > 0.01
        )
      );
      // Поръчка + конкретна доставка: сверка Приемане = Фактура (частично фактуриране е позволено),
      // при условие че приетото не надвишава поръчаното.
      const qtyMatch = hasOrderAndDelivery
        ? Math.abs(receiptQty - thisInvoiceQty) < 0.01 &&
          receiptQty <= orderQty + 0.01 &&
          overReceivedLines.length === 0 &&
          !lineMismatch
        : order !== null &&
          delivery !== null &&
          Math.abs(orderQty - receiptQty) < 0.01 &&
          Math.abs(receiptQty - thisInvoiceQty) < 0.01 &&
          !lineMismatch;
      const compareAmt = hasOrderAndDelivery ? expectedDeliveredAmt : orderAmt;
      const amtVariance = round2(costingAmt - compareAmt);
      const noDamage = !delivery?.hasDamage;
      const noPriceOverrun = contractedPriceViolations.length === 0;
      const isMatched =
        qtyMatch &&
        Math.abs(amtVariance) <= toleranceEur &&
        noDamage &&
        noPriceOverrun &&
        !duplicateInvoicing;

      const invNumber =
        input.number.trim().toUpperCase() === 'AUTO'
          ? await this.nextDocCode(tx, 'Ф', { mode: 'continuous', padWidth: 10 })
          : input.number.trim();
      const accountingSeqNo = await this.nextDocCode(tx, 'СФ', {
        mode: 'continuous',
        padWidth: 6,
      });

      const issuedDate = (input.issuedAt || todayIso).slice(0, 10);
      const taxEventDate = (input.taxEventDate || issuedDate).slice(0, 10);
      const defaultTerms = supplier?.paymentTermsDays ?? settings.defaultPaymentTermsDays ?? 30;
      const dueDate = (
        input.dueDate || addDaysIso(issuedDate, defaultTerms)
      ).slice(0, 10);
      const holdOnMismatchOrClaim = settings.autoHoldPaymentOnActiveClaim !== false;

      const inv: ErpInvoice = {
        id: uid('INV'),
        number: invNumber,
        accountingSeqNo,
        docType: input.docType || '01_invoice',
        priceMode: vat.priceMode,
        vatRegime: vat.vatRegime,
        vatRate: vat.vatRate,
        netAmount: vat.netAmount,
        vatAmount: vat.vatAmount,
        grossAmount: vat.grossAmount,
        customsDutyAmountEur: vat.customsDutyAmountEur > 0 ? vat.customsDutyAmountEur : undefined,
        customsVatAmountEur: vat.customsVatAmountEur > 0 ? vat.customsVatAmountEur : undefined,
        selfAssessedVat117Eur: vat.selfAssessedVat117Eur > 0 ? vat.selfAssessedVat117Eur : undefined,
        taxEventDate,
        dueDate,
        supplierId: input.supplierId,
        orderId: order?.id,
        deliveryId: delivery?.id,
        siteAllocations: input.siteAllocations.map((a) => ({
          siteId: a.siteId,
          pct: Number(a.pct),
          amountEur: round2((costingAmt * Number(a.pct)) / 100),
        })),
        totalAmountEur: costingAmt,
        aiExtracted: Boolean(input.aiExtracted),
        aiConfidencePct: input.aiExtracted ? 97.6 : 100,
        threeWayMatch: {
          status: isMatched ? 'matched' : 'mismatch_hold',
          orderQty,
          receiptQty,
          invoiceQty: Number(input.invoiceQty),
          orderAmountEur: hasOrderAndDelivery ? expectedDeliveredAmt : orderAmt,
          invoiceAmountEur: costingAmt,
          varianceEur: amtVariance,
          notes: isMatched
            ? hasOrderAndDelivery && receiptQty < orderQty - 0.01
              ? `Автоматична тройна сверка по ДО (без ДДС) при частична доставка: Приемане ${receiptQty} = Фактура ${input.invoiceQty} от поръчани ${orderQty} (ДО €${vat.netAmount} = стойност на приетото €${expectedDeliveredAmt}, ДДС ${vat.vatRate}% €${vat.vatAmount}, Общо €${vat.grossAmount}).`
              : `Автоматична тройна сверка по ДО (без ДДС): Поръчка = Приемане = Фактура (ДО €${vat.netAmount}, ДДС ${vat.vatRate}% €${vat.vatAmount}, Общо €${vat.grossAmount}).`
            : duplicateInvoicing
              ? `Повторно фактуриране над приетото количество: по доставка/поръчка вече са фактурирани ${delivery ? prevInvoicedQtyForDelivery : prevInvoicedQtyForOrder}, приети ${delivery ? receiptQty : orderDeliveredQty}, с тази фактура ${input.invoiceQty}. Одобрението е задържано.`
              : overReceivedLines.length > 0
                ? `Приетото количество надвишава поръчаното (${overReceivedLines.join(', ')}). Одобрението е задържано.`
                : !noPriceOverrun
                  ? `АЛАРМА 3.6 — Единична цена над договорната: ${contractedPriceViolations.join('; ')}. Одобрението е задържано.`
                  : `Отклонение при тройна сверка по ДО (поръчани ${orderQty}, приети ${receiptQty}, фактурирани ${input.invoiceQty}; разлика € ${amtVariance}). Одобрението е задържано.`,
        },
        paymentStatus: isMatched || !holdOnMismatchOrClaim ? 'pending' : 'blocked_claim',
        approvalStatus: 'unapproved',
        receiptPhase:
          input.receiptPhase ||
          (input.physicalOriginalReceived ? 'phase2_original' : 'phase1_operational'),
        physicalOriginalReceived: Boolean(input.physicalOriginalReceived),
        lineItems: input.lineItems,
        issuedAt: issuedDate,
        clientCapturedAt: ctx.clientCapturedAt || nowIso(),
      };

      tx.set('erp_invoices', inv.id, inv);

      if (!noPriceOverrun) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `АЛАРМА 3.6: Цена по фактура ${inv.number} над договорната`,
          desc: contractedPriceViolations.join('; '),
          module: 3,
          siteId: inv.siteAllocations[0]?.siteId,
          entityType: 'invoice',
          entityId: inv.id,
        });
      } else if (!isMatched) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Отклонение при тройна сверка по фактура ${inv.number}`,
          desc: inv.threeWayMatch.notes,
          module: 2,
          siteId: inv.siteAllocations[0]?.siteId,
          entityType: 'invoice',
          entityId: inv.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_INVOICE_3WAY_MATCH',
        module: 2,
        entityType: 'invoice',
        entityId: inv.id,
        entityLabel: inv.number,
        siteId: inv.siteAllocations[0]?.siteId,
        beforeSummary: 'нова фактура',
        afterSummary: `3way=${inv.threeWayMatch.status}, amt=${inv.totalAmountEur} EUR`,
      });

      return inv;
    });
  }

  private async resolveLinkedEntityAlarmsInTx(
    tx: ErpTx,
    allNotifications: ErpNotification[],
    ctx: ActorContext,
    effective: RoleId,
    opts: {
      entityType: string;
      entityId: string;
      docCode?: string;
      siteId?: string;
      resolutionNote: string;
    }
  ): Promise<void> {
    const ts = nowIso();
    for (const n of allNotifications) {
      if (n.resolved) continue;
      const matchesEntity = n.entityType === opts.entityType && n.entityId === opts.entityId;
      const matchesCodeFallback =
        !n.entityId && Boolean(opts.docCode && n.title.includes(opts.docCode));
      if (!matchesEntity && !matchesCodeFallback) continue;
      tx.set('erp_notifications', n.id, {
        ...n,
        read: true,
        resolved: true,
        resolvedAt: ts,
        resolvedBy: ctx.actorName,
        resolutionNote: opts.resolutionNote,
      });
      this.pushAudit(tx, ctx, effective, {
        action: 'RESOLVE_ALARM_10_1',
        module: 10,
        entityType: 'alarm',
        entityId: n.id,
        entityLabel: n.title,
        siteId: opts.siteId || n.siteId,
        beforeSummary: 'resolved=false',
        afterSummary: `resolved=true, resolvedBy=${ctx.actorName}, note=${opts.resolutionNote}`,
      });
    }
  }

  async approveInvoice(
    ctx: ActorContext,
    input: {
      invoiceId: string;
      approvalStatus?: Exclude<InvoiceApprovalStatus, 'unapproved' | 'rejected'>;
      overrideReason?: string;
    }
  ): Promise<ErpInvoice> {
    const effective = assertAuthorized(ctx, 'approve_invoice', 2);
    const desiredApproval: Exclude<InvoiceApprovalStatus, 'unapproved' | 'rejected'> =
      input.approvalStatus ?? 'urgent_approved';
    const trimmedComment = (input.overrideReason || '').trim();
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');

    return this.runOriginTx(ctx, async (tx) => {
      const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
      if (!inv) throw new NotFoundError('Фактурата не е намерена.');

      if (inv.paymentStatus === 'paid_bank') {
        throw new ValidationError(`Фактура ${inv.number} вече е платена по банка.`);
      }

      const wasMismatchHold = inv.threeWayMatch.status === 'mismatch_hold';
      const requiresExecutiveUnlock = inv.threeWayMatch.status !== 'matched';

      if (requiresExecutiveUnlock) {
        // ТЗ v7.2, т. 2.12 / т. 10.15: при mismatch_hold (или непотвърдена сверка) Баерът/Операторът
        // НЯМА право на одобрение — може само да подаде рекламация/коментар.
        // Отключване и одобрение е разрешено ЕДИНСТВЕНО на ОКД или Изпълнителен директор със задължителен коментар.
        if (effective !== 'okd' && effective !== 'ceo') {
          throw new PermissionError(
            wasMismatchHold
              ? 'Одобрението е забранено при разминаване (mismatch_hold): Баерът може само да въведе рекламация или коментар. Отключване за плащане е разрешено единствено на Ръководител ОКД или Изпълнителен директор със задължителен коментар.'
              : 'Фактурата не е със статус „Тристранно съвпада“ (matched). Одобрение без пълна сверка е разрешено само на Ръководител ОКД или Изпълнителен директор.'
          );
        }
        if (!trimmedComment) {
          throw new ValidationError(
            'Задължителен е мотивиран коментар при отключване и одобрение на фактура с отклонение при тройната сверка (mismatch_hold).'
          );
        }
      }

      const roleLabelBg =
        effective === 'ceo'
          ? 'Изпълнителен директор'
          : effective === 'okd'
            ? 'ОКД'
            : effective === 'buyer'
              ? 'ПТО Баер'
              : 'Оператор офис';
      const ts = nowIso();
      const updated: ErpInvoice = {
        ...inv,
        threeWayMatch: {
          ...inv.threeWayMatch,
          status: 'matched',
          notes: trimmedComment
            ? `${inv.threeWayMatch.notes} | Одобрение (${roleLabelBg}): ${trimmedComment}`
            : inv.threeWayMatch.notes,
        },
        approvalStatus: desiredApproval,
        approvedBy: ctx.actorName,
        approvedByRole: effective,
        approvedAt: ts,
        approvalComment: trimmedComment || inv.approvalComment,
        paymentStatus: desiredApproval === 'urgent_approved' ? 'urgent' : 'pending',
        clientCapturedAt: inv.clientCapturedAt || ctx.clientCapturedAt || ts,
      };
      tx.set('erp_invoices', updated.id, updated);

      if (wasMismatchHold || requiresExecutiveUnlock) {
        await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
          entityType: 'invoice',
          entityId: updated.id,
          docCode: updated.number,
          siteId: updated.siteAllocations?.[0]?.siteId,
          resolutionNote: `Одобрена фактура ${updated.number} (${roleLabelBg})${trimmedComment ? `: ${trimmedComment}` : ''}`,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: wasMismatchHold ? 'OVERRIDE_MISMATCH_AND_APPROVE_INVOICE' : 'APPROVE_INVOICE',
        module: 2,
        entityType: 'invoice',
        entityId: updated.id,
        entityLabel: updated.number,
        siteId: updated.siteAllocations[0]?.siteId,
        beforeSummary: `3way=${inv.threeWayMatch.status}, approval=${inv.approvalStatus || 'unapproved'}, payment=${inv.paymentStatus}`,
        afterSummary: `3way=${updated.threeWayMatch.status}, approval=${updated.approvalStatus}, payment=${updated.paymentStatus}${trimmedComment ? `, comment=${trimmedComment}` : ''}`,
        reason: trimmedComment || undefined,
        flagAnomaly: wasMismatchHold || undefined,
      });

      return updated;
    });
  }

  async confirmPhysicalOriginal(
    ctx: ActorContext,
    input: { deliveryId?: string; invoiceId?: string }
  ): Promise<{ delivery?: ErpDelivery; invoice?: ErpInvoice }> {
    const effective = assertAuthorized(ctx, 'create_invoice', 2);
    return this.runOriginTx(ctx, async (tx) => {
      let updatedDelivery: ErpDelivery | undefined;
      let updatedInvoice: ErpInvoice | undefined;

      if (input.deliveryId) {
        const del = await tx.get<ErpDelivery>('erp_deliveries', input.deliveryId);
        if (del) {
          updatedDelivery = {
            ...del,
            receiptPhase: 'phase2_original',
            physicalOriginalReceived: true,
          };
          tx.set('erp_deliveries', del.id, updatedDelivery);
        }
      }

      if (input.invoiceId) {
        const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
        if (inv) {
          updatedInvoice = {
            ...inv,
            receiptPhase: 'phase2_original',
            physicalOriginalReceived: true,
          };
          tx.set('erp_invoices', inv.id, updatedInvoice);
        }
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CONFIRM_PHYSICAL_ORIGINAL',
        module: 2,
        entityType: input.invoiceId ? 'invoice' : 'delivery',
        entityId: input.invoiceId || input.deliveryId || 'DOC',
        entityLabel: updatedInvoice?.number || updatedDelivery?.code || 'Документ',
        beforeSummary: 'phase1_operational (по снимка/имейл)',
        afterSummary: 'phase2_original (получен хартиен оригинал в офиса)',
      });

      return { delivery: updatedDelivery, invoice: updatedInvoice };
    });
  }

  // =========================================================================
  // SCENARIO E: Issue Material to Brigade, Transfer, Return/Buffer, Scrap, Storno
  // =========================================================================
  async issueMaterial(
    ctx: ActorContext,
    input: {
      siteId: string;
      warehouseId: string;
      brigadeId: string;
      materialId: string;
      quantity: number;
      reason?: string;
      subcontractorId?: string;
      vipPropertyUnit?: string;
      allowNegativeOverride?: boolean;
      allowKssHardOverride?: boolean;
      overrideReason?: string;
      /** Клиентски timestamp на реалното въвеждане на строежа (пази се при офлайн опашка) */
      clientCapturedAt?: string;
    }
  ): Promise<{ movement: ErpStockMovement; balanceAfter: number; kssWarning?: string }> {
    const effective = assertAuthorized(ctx, 'issue_material', 1);
    const qty = Number(input.quantity);
    if (!input.siteId || !input.warehouseId || !input.brigadeId || !input.materialId) {
      throw new ValidationError('Изберете обект, склад, бригада и материал.');
    }
    if (qty <= 0 || Number.isNaN(qty)) {
      throw new ValidationError('Количеството за изписване трябва да бъде положително число.');
    }

    const [kssAll, vipAll] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpVipChange>('erp_vip'),
    ]);
    const matchingKssMeta = kssAll.find(
      (k) => k.siteId === input.siteId && k.materialId === input.materialId && !k.archived
    );

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);

      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      const warehouse = await tx.get<ErpWarehouse>('erp_warehouses', input.warehouseId);
      const brigade = await tx.get<ErpBrigade>('erp_brigades', input.brigadeId);
      const material = await tx.get<ErpMaterial>('erp_materials', input.materialId);
      if (!site || !warehouse || !brigade || !material) {
        throw new NotFoundError('Невалиден обект, склад, бригада или материал.');
      }

      const invKey = `${warehouse.id}__${material.id}`;
      const inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
      const liveKss = matchingKssMeta
        ? await tx.get<ErpKssLimit>('erp_kss', matchingKssMeta.id)
        : null;
      const sub = input.subcontractorId
        ? await tx.get<ErpSubcontractor>('erp_subcontractors', input.subcontractorId)
        : null;

      // Check VIP standard material lock (9.1)
      if (input.vipPropertyUnit) {
        const lockedVip = vipAll.find(
          (v) =>
            v.siteId === site.id &&
            v.propertyUnit === input.vipPropertyUnit &&
            v.standardMaterialBlockedId === material.id
        );
        if (lockedVip) {
          throw new ValidationError(
            `Блокирано по VIP паспорт (${lockedVip.propertyUnit}): материалът „${material.name}“ е забранен заради клиентска промяна ${lockedVip.code}.`
          );
        }
      }

      // Check non-negative stock rule
      const currentQty = inv?.qty || 0;
      const nextQty = round2(currentQty - qty);
      if (nextQty < 0) {
        const canOverride =
          Boolean(input.allowNegativeOverride) &&
          effective === 'okd' &&
          (input.overrideReason || '').trim().length >= 5;
        if (!canOverride) {
          throw new InsufficientStockError(
            `Недостатъчна наличност в ${warehouse.name} за „${material.name}“: налични ${currentQty} ${material.unit}, заявени ${qty} ${material.unit}. Отрицателните наличности са забранени без изрично изключение от Ръководител ОКД.`
          );
        }
      }

      // Check KSS Soft / Hard Limit & Schedule Future-Stage Lock (1.11 / 2.7 / 12.2)
      let kssWarning: string | undefined;
      let isLockedStageOverride = false;
      if (liveKss) {
        const nextConsumed = round2(liveKss.consumedQty + qty);
        const stageLocked = liveKss.unlockPhase === 'future_locked' || liveKss.unlockedQty <= 0;
        if (nextConsumed > liveKss.unlockedQty) {
          if (liveKss.limitMode === 'hard') {
            const canKssOverride =
              Boolean(input.allowKssHardOverride) &&
              effective === 'okd' &&
              (input.overrideReason || '').trim().length >= 5;
            if (!canKssOverride) {
              throw new ValidationError(
                stageLocked
                  ? `HARD БЛОКИРАНЕ (ЗАКЛЮЧЕН бъдещ етап > 14 дни по график · ${liveKss.kssCode}): етапът не е отключен (отключено ${liveKss.unlockedQty} ${liveKss.unit}). Изисква одобрение от Ръководител ОКД.`
                  : `HARD БЛОКИРАНЕ по КСС лимит (${liveKss.kssCode}): отключеният лимит по график е ${liveKss.unlockedQty} ${liveKss.unit}, до момента вложени ${liveKss.consumedQty}. С това изписване (${nextConsumed}) лимитът се превишава.`
              );
            }
            isLockedStageOverride = stageLocked;
          } else {
            isLockedStageOverride = stageLocked;
            kssWarning = stageLocked
              ? `SOFT ПРЕДУПРЕЖДЕНИЕ (ЗАКЛЮЧЕН бъдещ етап > 14 дни · ${liveKss.kssCode}): изписване ${qty} ${liveKss.unit} по неотключен етап (отключено ${liveKss.unlockedQty}). Записано в одитния дневник.`
              : `SOFT ПРЕДУПРЕЖДЕНИЕ по КСС (${liveKss.kssCode}): вложени ${nextConsumed} от отключени ${liveKss.unlockedQty} ${liveKss.unit}.`;
          }
        }
      }

      const ts = nowIso();
      const capturedAt = input.clientCapturedAt || ctx.clientCapturedAt || ts;
      this.assertPeriodOpen(await this.loadSettings(tx), capturedAt, 'Изписването на материал');
      const wacOut = applyWacIssue(inv, qty, material.unitPriceEur);
      const effectiveUnitCost = wacOut.unitCostEur;
      const totalCostEur = wacOut.totalCostEur;

      tx.set('erp_inventory', invKey, {
        id: invKey,
        warehouseId: warehouse.id,
        materialId: material.id,
        qty: nextQty,
        reservedQty: inv?.reservedQty || 0,
        unit: material.unit,
        lastMovementAt: ts,
        avgUnitCostEur: effectiveUnitCost,
        totalValueEur: round2(Math.max(0, nextQty) * effectiveUnitCost),
      } satisfies ErpInventoryBalance);

      const movement: ErpStockMovement = {
        id: uid('MOV'),
        type: 'issue',
        materialId: material.id,
        warehouseId: warehouse.id,
        siteId: site.id,
        brigadeId: input.brigadeId,
        qtyDelta: -qty,
        balanceAfter: nextQty,
        unit: material.unit,
        unitCostEur: effectiveUnitCost,
        totalCostEur,
        kssLimitId: liveKss?.id,
        referenceDoc: `ИЗП-${ts.slice(2, 10).replace(/-/g, '')}`,
        reason: input.reason?.trim() || `Изписване към бригада на ${site.name}`,
        actorName: ctx.actorName,
        actorRole: effective,
        negativeOverride: nextQty < 0,
        clientCapturedAt: capturedAt,
        createdAt: ts,
      };
      tx.set('erp_stock_movements', movement.id, movement);

      if (liveKss) {
        const nextConsumed = round2(liveKss.consumedQty + qty);
        const nextActualCost = round2(liveKss.actualCostEur + totalCostEur);
        tx.set('erp_kss', liveKss.id, {
          ...liveKss,
          consumedQty: nextConsumed,
          actualCostEur: nextActualCost,
        });
      }

      tx.set('erp_sites', site.id, {
        ...site,
        spentEur: round2(site.spentEur + totalCostEur),
      });

      if (sub) {
        tx.set('erp_subcontractors', sub.id, {
          ...sub,
          materialsIssuedEur: round2(sub.materialsIssuedEur + totalCostEur),
        });
      }

      if (kssWarning) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Превишен КСС праг на ${site.name}`,
          desc: kssWarning,
          module: 2,
          siteId: site.id,
          entityType: 'kss',
          entityId: liveKss?.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: isLockedStageOverride ? 'ISSUE_MATERIAL_LOCKED_STAGE_SOFT' : 'ISSUE_MATERIAL',
        module: 1,
        entityType: 'movement',
        entityId: movement.id,
        entityLabel: `${material.name} (-${qty} ${material.unit})`,
        siteId: site.id,
        beforeSummary: `stock=${currentQty}, spent=${site.spentEur}`,
        afterSummary: `stock=${nextQty}, spent=${round2(site.spentEur + totalCostEur)}, kss=${liveKss ? liveKss.consumedQty + qty : 'n/a'}`,
        reason: kssWarning || input.overrideReason || undefined,
        flagAnomaly: Boolean(kssWarning || isLockedStageOverride) || undefined,
        clientCapturedAt: capturedAt,
      });

      return { movement, balanceAfter: nextQty, kssWarning };
    });
  }

  /**
   * Многоредово атомарно изписване към бригада с PER-LINE Soft/Hard контрол (Фаза 3).
   * Ако 1 от N реда удари Hard лимит по КСС, заключен бъдещ етап (Hard) или недостиг в склада,
   * НЕ блокира останалите N-1 валидни реда: валидните се осчетоводяват атомарно (по 1 movement на ред),
   * а само проблемният ред получава статус `blocked_hard_pending_okd` и чака одобрение от ОКД.
   */
  async issueMaterialsMultiLine(
    ctx: ActorContext,
    input: {
      siteId: string;
      warehouseId: string;
      brigadeId: string;
      reason?: string;
      subcontractorId?: string;
      vipPropertyUnit?: string;
      levelCode?: string;
      stageId?: string;
      allowNegativeOverride?: boolean;
      allowKssHardOverride?: boolean;
      overrideReason?: string;
      pinVerified?: boolean;
      signatureCaptured?: boolean;
      status?: 'draft' | 'issued';
      clientCapturedAt?: string;
      items: Array<{
        materialId: string;
        quantity: number;
        levelCode?: string;
        stageId?: string;
        wbsCode?: string;
        reason?: string;
        note?: string;
      }>;
    }
  ): Promise<{
    issueDoc: ErpIssueDocument;
    movements: ErpStockMovement[];
    validCount: number;
    blockedCount: number;
  }> {
    const effective = assertAuthorized(ctx, 'issue_material', 1);
    if (!input.siteId || !input.warehouseId || !input.brigadeId) {
      throw new ValidationError('Изберете обект, склад и бригада.');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new ValidationError('Добавете поне един материал за изписване.');
    }

    const [kssAll, vipAll] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpVipChange>('erp_vip'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);

      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      const warehouse = await tx.get<ErpWarehouse>('erp_warehouses', input.warehouseId);
      const brigade = await tx.get<ErpBrigade>('erp_brigades', input.brigadeId);
      if (!site || !warehouse || !brigade) {
        throw new NotFoundError('Невалиден обект, склад или бригада.');
      }

      const sub = input.subcontractorId
        ? await tx.get<ErpSubcontractor>('erp_subcontractors', input.subcontractorId)
        : null;

      const ts = nowIso();
      const capturedAt = input.clientCapturedAt || ctx.clientCapturedAt || ts;
      if (input.status !== 'draft') {
        this.assertPeriodOpen(await this.loadSettings(tx), capturedAt, 'Многоредовото изписване');
      }
      const docCode = await this.nextDocCode(tx, 'ИЗП');
      const issueId = uid('ISS');

      const docItems: DocumentLineItem[] = [];
      const createdMovements: ErpStockMovement[] = [];
      const invCache = new Map<string, ErpInventoryBalance | null>();
      const kssCache = new Map<string, ErpKssLimit>();

      let totalCommittedCostEur = 0;
      let validCount = 0;
      let blockedCount = 0;

      for (let idx = 0; idx < input.items.length; idx++) {
        const raw = input.items[idx];
        const qty = Number(raw.quantity || 0);
        if (qty <= 0 || Number.isNaN(qty)) {
          throw new ValidationError(`Ред #${idx + 1}: количеството трябва да е положително число.`);
        }
        const material = await tx.get<ErpMaterial>('erp_materials', raw.materialId);
        if (!material) {
          throw new NotFoundError(`Материалът (${raw.materialId}) не е намерен.`);
        }

        const lineLevel = raw.levelCode || input.levelCode;
        const lineStage = raw.stageId || input.stageId;

        const invKey = `${warehouse.id}__${material.id}`;
        let inv = invCache.get(invKey);
        if (inv === undefined) {
          inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
          invCache.set(invKey, inv);
        }
        const currentQty = inv?.qty || 0;

        const matchingKssMeta =
          kssAll.find(
            (k) =>
              !k.archived &&
              k.siteId === site.id &&
              k.materialId === material.id &&
              ((lineStage && k.stageId === lineStage) || (lineLevel && k.levelCode === lineLevel))
          ) ||
          kssAll.find((k) => !k.archived && k.siteId === site.id && k.materialId === material.id);

        let liveKss: ErpKssLimit | null = null;
        if (matchingKssMeta) {
          const cached = kssCache.get(matchingKssMeta.id);
          liveKss = cached || (await tx.get<ErpKssLimit>('erp_kss', matchingKssMeta.id));
          if (liveKss) kssCache.set(liveKss.id, liveKss);
        }

        // Evaluate per-line checks
        let blockReason: string | undefined;
        let softWarning: string | undefined;

        // 1) VIP lock
        if (input.vipPropertyUnit) {
          const lockedVip = vipAll.find(
            (v) =>
              v.siteId === site.id &&
              v.propertyUnit === input.vipPropertyUnit &&
              v.standardMaterialBlockedId === material.id
          );
          if (lockedVip) {
            blockReason = `VIP блокировка (${lockedVip.propertyUnit}): материалът е заменен по ${lockedVip.code}.`;
          }
        }

        // 2) Insufficient stock check
        const nextQty = round2(currentQty - qty);
        if (!blockReason && nextQty < 0) {
          const canOverride =
            Boolean(input.allowNegativeOverride) &&
            effective === 'okd' &&
            (input.overrideReason || '').trim().length >= 5;
          if (!canOverride) {
            blockReason = `Недостиг в ${warehouse.name}: налични ${currentQty} ${material.unit}, искани ${qty} ${material.unit} (чака ОКД).`;
          }
        }

        // 3) KSS Soft/Hard & Schedule Future-Stage Lock
        if (!blockReason && liveKss) {
          const nextConsumed = round2(liveKss.consumedQty + qty);
          const stageLocked = liveKss.unlockPhase === 'future_locked' || liveKss.unlockedQty <= 0;
          if (nextConsumed > liveKss.unlockedQty) {
            if (liveKss.limitMode === 'hard') {
              const canKssOverride =
                Boolean(input.allowKssHardOverride) &&
                effective === 'okd' &&
                (input.overrideReason || '').trim().length >= 5;
              if (!canKssOverride) {
                blockReason = stageLocked
                  ? `HARD блокировка (заключен бъдещ етап > 14 д. · ${liveKss.kssCode}): чака одобрение от ОКД.`
                  : `HARD блокировка по КСС (${liveKss.kssCode}): отключено ${liveKss.unlockedQty}, с реда става ${nextConsumed} ${liveKss.unit} (чака ОКД).`;
              }
            } else {
              softWarning = stageLocked
                ? `SOFT предупреждение (заключен бъдещ етап · ${liveKss.kssCode}): изписано в Soft режим.`
                : `SOFT предупреждение по КСС (${liveKss.kssCode}): ${nextConsumed} / ${liveKss.unlockedQty} ${liveKss.unit}.`;
            }
          }
        }

        const lineUnitCost = round2(inv?.avgUnitCostEur ?? material.unitPriceEur);
        const lineCostEur = round2(qty * lineUnitCost);

        if (input.status === 'draft') {
          docItems.push({
            lineId: `LN-${idx + 1}`,
            materialId: material.id,
            code: material.code,
            materialName: material.name,
            unit: material.unit,
            qtyIssued: qty,
            unitPriceEur: lineUnitCost,
            lineTotalEur: lineCostEur,
            buyerGroup: material.buyerRoleOwner,
            stageId: lineStage || liveKss?.stageId,
            wbsCode: raw.wbsCode || liveKss?.wbsCode,
            levelCode: lineLevel || liveKss?.levelCode,
            lineStatus: blockReason
              ? 'blocked_hard_pending_okd'
              : softWarning
                ? 'soft_warning'
                : 'ok',
            reason: blockReason || softWarning || raw.reason,
            note: raw.note?.trim() || undefined,
          });
          continue;
        }

        if (blockReason) {
          blockedCount += 1;
          docItems.push({
            lineId: `LN-${idx + 1}`,
            materialId: material.id,
            code: material.code,
            materialName: material.name,
            unit: material.unit,
            qtyIssued: qty,
            unitPriceEur: lineUnitCost,
            lineTotalEur: lineCostEur,
            buyerGroup: material.buyerRoleOwner,
            stageId: lineStage || liveKss?.stageId,
            wbsCode: raw.wbsCode || liveKss?.wbsCode,
            levelCode: lineLevel || liveKss?.levelCode,
            lineStatus: 'blocked_hard_pending_okd',
            reason: blockReason,
            note: raw.note?.trim() || undefined,
          });

          this.pushNotification(tx, {
            icon: 'alert',
            tone: 'red',
            title: `Блокиран ред в ${docCode}: ${material.name} (чака ОКД)`,
            desc: `${site.name} · ${blockReason}`,
            module: 2,
            siteId: site.id,
            entityType: 'kss',
            entityId: liveKss?.id || issueId,
            severity: 'high',
            ownerRole: 'okd',
          });
          continue;
        }

        // Valid line -> commit stock movement, inventory, KSS atomically
        validCount += 1;
        totalCommittedCostEur = round2(totalCommittedCostEur + lineCostEur);

        const nextInv: ErpInventoryBalance = {
          id: invKey,
          warehouseId: warehouse.id,
          materialId: material.id,
          qty: nextQty,
          reservedQty: inv?.reservedQty || 0,
          unit: material.unit,
          lastMovementAt: ts,
          avgUnitCostEur: lineUnitCost,
          totalValueEur: round2(Math.max(0, nextQty) * lineUnitCost),
        };
        invCache.set(invKey, nextInv);
        tx.set('erp_inventory', invKey, nextInv);

        const mov: ErpStockMovement = {
          id: uid('MOV'),
          type: 'issue',
          materialId: material.id,
          warehouseId: warehouse.id,
          siteId: site.id,
          brigadeId: input.brigadeId,
          qtyDelta: -qty,
          balanceAfter: nextQty,
          unit: material.unit,
          unitCostEur: lineUnitCost,
          totalCostEur: lineCostEur,
          kssLimitId: liveKss?.id,
          referenceDoc: docCode,
          reason:
            raw.reason?.trim() ||
            input.reason?.trim() ||
            `Многоредово изписване ${docCode} към ${brigade.name}`,
          actorName: ctx.actorName,
          actorRole: effective,
          negativeOverride: nextQty < 0,
          softOverrideReason: softWarning,
          pinVerified: input.pinVerified,
          clientCapturedAt: capturedAt,
          createdAt: ts,
        };
        tx.set('erp_stock_movements', mov.id, mov);
        createdMovements.push(mov);

        if (liveKss) {
          const updatedKss: ErpKssLimit = {
            ...liveKss,
            consumedQty: round2(liveKss.consumedQty + qty),
            actualCostEur: round2(liveKss.actualCostEur + lineCostEur),
          };
          kssCache.set(liveKss.id, updatedKss);
          tx.set('erp_kss', liveKss.id, updatedKss);
        }

        if (softWarning) {
          this.pushNotification(tx, {
            icon: 'alert',
            tone: 'amber',
            title: `Soft предупреждение в ${docCode} (${site.name})`,
            desc: softWarning,
            module: 2,
            siteId: site.id,
            entityType: 'kss',
            entityId: liveKss?.id,
          });
        }

        docItems.push({
          lineId: `LN-${idx + 1}`,
          materialId: material.id,
          code: material.code,
          materialName: material.name,
          unit: material.unit,
          qtyIssued: qty,
          unitPriceEur: lineUnitCost,
          lineTotalEur: lineCostEur,
          buyerGroup: material.buyerRoleOwner,
          stageId: lineStage || liveKss?.stageId,
          wbsCode: raw.wbsCode || liveKss?.wbsCode,
          levelCode: lineLevel || liveKss?.levelCode,
          lineStatus: softWarning ? 'soft_warning' : 'ok',
          reason: softWarning || raw.reason,
          note: raw.note?.trim() || undefined,
        });
      }

      if (totalCommittedCostEur > 0) {
        tx.set('erp_sites', site.id, {
          ...site,
          spentEur: round2(site.spentEur + totalCommittedCostEur),
        });
        if (sub) {
          tx.set('erp_subcontractors', sub.id, {
            ...sub,
            materialsIssuedEur: round2(sub.materialsIssuedEur + totalCommittedCostEur),
          });
        }
      }

      const issueDoc: ErpIssueDocument = {
        id: issueId,
        code: docCode,
        siteId: site.id,
        warehouseId: warehouse.id,
        brigadeId: brigade.id,
        subcontractorId: sub?.id,
        vipPropertyUnit: input.vipPropertyUnit,
        levelCode: input.levelCode,
        stageId: input.stageId,
        reason: input.reason?.trim() || `Изписване към ${brigade.name}`,
        items: docItems,
        movementIds: createdMovements.map((m) => m.id),
        totalCostEur: totalCommittedCostEur,
        status:
          input.status === 'draft'
            ? 'draft'
            : blockedCount > 0
              ? 'partially_blocked_okd'
              : 'issued',
        issuedBy: ctx.actorName,
        pinVerified: input.pinVerified,
        signatureCaptured: input.signatureCaptured,
        clientCapturedAt: capturedAt,
        createdAt: ts,
      };
      tx.set('erp_issues', issueDoc.id, issueDoc);

      this.pushAudit(tx, ctx, effective, {
        action:
          blockedCount > 0 ? 'ISSUE_MULTILINE_PARTIAL_HARD_BLOCK' : 'ISSUE_MULTILINE',
        module: 1,
        entityType: 'issue_document',
        entityId: issueDoc.id,
        entityLabel: `${docCode} · ${docItems.length} поз. (${validCount} изписани, ${blockedCount} блок. ОКД)`,
        siteId: site.id,
        beforeSummary: `siteSpent=${site.spentEur}`,
        afterSummary: `valid=${validCount}, blocked=${blockedCount}, costEur=${totalCommittedCostEur}`,
        flagAnomaly: blockedCount > 0 || undefined,
        clientCapturedAt: capturedAt,
      });

      return { issueDoc, movements: createdMovements, validCount, blockedCount };
    });
  }

  async transferMaterial(
    ctx: ActorContext,
    input: {
      fromWarehouseId: string;
      toWarehouseId: string;
      materialId: string;
      quantity: number;
      reason: string;
      twoStep?: boolean;
      targetBuilding?: string;
      targetBrigadeId?: string;
      isPartialRoll?: boolean;
      openRollPhotoName?: string;
      gpsModeOverrideReason?: string;
      /** Заявка, по която се изпълнява трансферът — оставащата резервация се освобождава автоматично */
      requestId?: string;
    }
  ): Promise<{ fromAfter: number; toAfter: number; deliveryId?: string }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'transfer_material', 1, undefined, settingsSnapshot);
    const qty = Number(input.quantity);
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new ValidationError('Изходният и целевият склад трябва да са различни.');
    }
    if (qty <= 0) {
      throw new ValidationError('Количеството за трансфер трябва да е > 0.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const fromWh = await tx.get<ErpWarehouse>('erp_warehouses', input.fromWarehouseId);
      const toWh = await tx.get<ErpWarehouse>('erp_warehouses', input.toWarehouseId);
      const material = await tx.get<ErpMaterial>('erp_materials', input.materialId);
      if (!fromWh || !toWh || !material) {
        throw new NotFoundError('Складът или материалът не са намерени.');
      }

      const fromKey = `${fromWh.id}__${material.id}`;
      const toKey = `${toWh.id}__${material.id}`;
      const fromInv = await tx.get<ErpInventoryBalance>('erp_inventory', fromKey);
      const toInv = await tx.get<ErpInventoryBalance>('erp_inventory', toKey);

      const fromCurrent = fromInv?.qty || 0;
      const fromAfter = round2(fromCurrent - qty);
      if (fromAfter < 0) {
        throw new InsufficientStockError(
          `Недостатъчна наличност в ${fromWh.name} за трансфер (${fromCurrent} налични, ${qty} заявени).`
        );
      }

      const toBefore = toInv?.qty || 0;
      const toAfter = input.twoStep ? toBefore : round2(toBefore + qty);
      const ts = nowIso();
      this.assertPeriodOpen(await this.loadSettings(tx), ctx.clientCapturedAt || ts, 'Трансферът');
      const srcWac = applyWacIssue(fromInv, qty, material.unitPriceEur);
      const transferUnitCost = srcWac.unitCostEur;
      const totalCost = srcWac.totalCostEur;

      // Изпълнение по заявка: оставащата резервация в склада-източник се освобождава автоматично
      let fromReservedQty = fromInv?.reservedQty || 0;
      if (input.requestId) {
        const linkedReq = await tx.get<ErpRequest>('erp_requests', input.requestId);
        if (linkedReq && linkedReq.reservedWarehouseId === fromWh.id) {
          const rel = await this.releaseReservationInTx(tx, linkedReq);
          tx.set('erp_requests', linkedReq.id, rel.request);
          const refreshed = await tx.get<ErpInventoryBalance>('erp_inventory', fromKey);
          fromReservedQty = refreshed?.reservedQty ?? fromReservedQty;
        }
      }

      tx.set('erp_inventory', fromKey, {
        id: fromKey,
        warehouseId: fromWh.id,
        materialId: material.id,
        qty: fromAfter,
        reservedQty: fromReservedQty,
        unit: material.unit,
        lastMovementAt: ts,
        avgUnitCostEur: srcWac.avgUnitCostEur,
        totalValueEur: srcWac.totalValueEur,
      });

      const movOut: ErpStockMovement = {
        id: uid('MOV'),
        type: 'transfer_out',
        materialId: material.id,
        warehouseId: fromWh.id,
        targetWarehouseId: toWh.id,
        siteId: toWh.siteId || fromWh.siteId,
        brigadeId: input.targetBrigadeId,
        qtyDelta: -qty,
        balanceAfter: fromAfter,
        unit: material.unit,
        unitCostEur: transferUnitCost,
        totalCostEur: totalCost,
        reason: input.reason.trim() || `Трансфер ${fromWh.name} → ${toWh.name}`,
        actorName: ctx.actorName,
        actorRole: effective,
        isPartialRoll: Boolean(input.isPartialRoll),
        openRollPhotoName: input.openRollPhotoName,
        createdAt: ts,
      };
      tx.set('erp_stock_movements', movOut.id, movOut);

      let transitDeliveryId: string | undefined;
      if (input.twoStep) {
        const delivId = uid('TRD');
        transitDeliveryId = delivId;
        const trfCode = await this.nextDocCode(tx, 'ТРФ');
        const transitDeliv: ErpDelivery = {
          id: delivId,
          code: trfCode,
          kind: 'internal_transfer',
          fromWarehouseId: fromWh.id,
          toWarehouseId: toWh.id,
          siteId: toWh.siteId,
          materialId: material.id,
          qtyExpected: qty,
          qtyReceived: 0,
          unit: material.unit,
          items: [
            {
              lineId: 'LN-1',
              materialId: material.id,
              code: material.code,
              materialName: material.name,
              unit: material.unit,
              qtyOrdered: qty,
              qtyReceived: 0,
              unitPriceEur: transferUnitCost,
              lineTotalEur: totalCost,
              buyerGroup: material.buyerRoleOwner,
              lineStatus: 'ok',
            },
          ],
          totalAmountEur: totalCost,
          batchNo: `TRF-${ts.slice(2, 10).replace(/-/g, '')}`,
          certificateAttached: false,
          hasDamage: false,
          photoNames: input.openRollPhotoName ? [input.openRollPhotoName] : ['transfer_dispatch.jpg'],
          clockOfflineAt: ts,
          clockServerAt: ts,
          targetBuilding: input.targetBuilding?.trim() || undefined,
          targetBrigadeId: input.targetBrigadeId || undefined,
          status: 'in_transit',
          createdBy: ctx.actorName,
          createdAt: ts,
        };
        tx.set('erp_deliveries', transitDeliv.id, transitDeliv);

        this.pushNotification(tx, {
          icon: 'box',
          tone: 'amber',
          title: `Очаква 2-стъпково приемане: ${transitDeliv.code}`,
          desc: `${material.name} (${qty} ${material.unit}) от ${fromWh.name} към ${toWh.name}${input.targetBuilding ? ` · ${input.targetBuilding}` : ''}.`,
          module: 1,
          siteId: toWh.siteId,
          entityType: 'delivery',
          entityId: transitDeliv.id,
        });
      } else {
        const dstWac = applyWacReceipt(toInv, qty, transferUnitCost, material.unitPriceEur);
        tx.set('erp_inventory', toKey, {
          id: toKey,
          warehouseId: toWh.id,
          materialId: material.id,
          qty: toAfter,
          reservedQty: toInv?.reservedQty || 0,
          unit: material.unit,
          lastMovementAt: ts,
          avgUnitCostEur: dstWac.avgUnitCostEur,
          totalValueEur: dstWac.totalValueEur,
        });

        const movIn: ErpStockMovement = {
          id: uid('MOV'),
          type: 'transfer_in',
          materialId: material.id,
          warehouseId: toWh.id,
          targetWarehouseId: fromWh.id,
          siteId: toWh.siteId,
          brigadeId: input.targetBrigadeId,
          qtyDelta: qty,
          balanceAfter: toAfter,
          unit: material.unit,
          unitCostEur: transferUnitCost,
          totalCostEur: totalCost,
          reason: input.reason.trim() || `Входящ трансфер от ${fromWh.name}`,
          actorName: ctx.actorName,
          actorRole: effective,
          isPartialRoll: Boolean(input.isPartialRoll),
          openRollPhotoName: input.openRollPhotoName,
          createdAt: ts,
        };
        tx.set('erp_stock_movements', movIn.id, movIn);
      }

      this.pushAudit(tx, ctx, effective, {
        action: input.twoStep ? 'DISPATCH_TRANSFER_2STEP' : 'TRANSFER_MATERIAL',
        module: 2,
        entityType: 'movement',
        entityId: movOut.id,
        entityLabel: `${material.name} (${qty} ${material.unit})`,
        siteId: toWh.siteId,
        beforeSummary: `${fromWh.code}=${fromCurrent}, ${toWh.code}=${toBefore}`,
        afterSummary: `${fromWh.code}=${fromAfter}, ${toWh.code}=${toAfter}, twoStep=${Boolean(input.twoStep)}`,
      });

      return { fromAfter, toAfter, deliveryId: transitDeliveryId };
    });
  }

  /**
   * ФАЗА 4: Многоредов складов трансфер или връщане (атомарно записване на 1 документ ТРФ-... с items[] и движения по ред).
   * Поддържа 3 под-режима: `internal_transfer`, `return_buffer`, `return_supplier`.
   */
  async createMultiLineTransferOrReturn(
    ctx: ActorContext,
    input: {
      subMode: TransferSubMode;
      fromWarehouseId: string;
      toWarehouseId?: string;
      supplierId?: string;
      siteId?: string;
      levelCode?: string;
      brigadeId?: string;
      twoStep?: boolean;
      reason: string;
      photoNames?: string[];
      /** Заявка, по която се изпълнява трансферът — оставащата резервация се освобождава автоматично */
      requestId?: string;
      items: Array<{
        materialId: string;
        quantity: number;
        isPartialRoll?: boolean;
        openRollPhotoName?: string;
        note?: string;
      }>;
    }
  ): Promise<{
    transferDoc: ErpDelivery;
    movements: ErpStockMovement[];
    totalAmountEur: number;
  }> {
    const settingsSnapshot = await this.repo.getSettings();
    const actionKind: ActionKind =
      input.subMode === 'internal_transfer' ? 'transfer_material' : 'return_material';
    const effective = assertAuthorized(ctx, actionKind, 1, undefined, settingsSnapshot);

    const validItems = (input.items || []).filter((it) => Number(it.quantity) > 0 && it.materialId);
    if (validItems.length === 0) {
      throw new ValidationError('Добавете поне един артикул с количество > 0.');
    }

    const resolvedToWhId =
      input.subMode === 'return_buffer'
        ? 'WH-BUF'
        : input.subMode === 'internal_transfer'
          ? input.toWarehouseId || ''
          : input.fromWarehouseId;

    if (input.subMode === 'internal_transfer') {
      if (!resolvedToWhId) {
        throw new ValidationError('Изберете приемащ склад за вътрешния трансфер.');
      }
      if (input.fromWarehouseId === resolvedToWhId) {
        throw new ValidationError('Изходният и приемащият склад трябва да са различни.');
      }
    }
    if (input.subMode === 'return_supplier' && !input.supplierId) {
      throw new ValidationError('Изберете доставчик при връщане на стока.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const fromWh = await tx.get<ErpWarehouse>('erp_warehouses', input.fromWarehouseId);
      if (!fromWh) throw new NotFoundError('Изходният склад не е намерен.');
      const toWh =
        input.subMode === 'return_supplier'
          ? null
          : await tx.get<ErpWarehouse>('erp_warehouses', resolvedToWhId);
      if (input.subMode !== 'return_supplier' && !toWh) {
        throw new NotFoundError('Целевият склад не е намерен.');
      }

      // 1) Pre-read all materials & balances inside the transaction (required by Firestore tx rules: all reads before writes)
      const uniqueMatIds = Array.from(new Set(validItems.map((i) => i.materialId)));
      const matMap = new Map<string, ErpMaterial>();
      const fromBalMap = new Map<string, ErpInventoryBalance | null>();
      const toBalMap = new Map<string, ErpInventoryBalance | null>();

      for (const mId of uniqueMatIds) {
        const m = await tx.get<ErpMaterial>('erp_materials', mId);
        if (!m) throw new NotFoundError(`Артикул ${mId} не е намерен в каталога.`);
        matMap.set(mId, m);
        fromBalMap.set(mId, await tx.get<ErpInventoryBalance>('erp_inventory', `${fromWh.id}__${mId}`));
        if (toWh && toWh.id !== fromWh.id) {
          toBalMap.set(mId, await tx.get<ErpInventoryBalance>('erp_inventory', `${toWh.id}__${mId}`));
        }
      }

      // 2) Validate stock per material in source warehouse (except when returning from site into WH-BUF without source decrement if same wh)
      const deductFromSource =
        input.subMode === 'internal_transfer' ||
        input.subMode === 'return_supplier' ||
        (input.subMode === 'return_buffer' && fromWh.id !== 'WH-BUF');

      if (deductFromSource) {
        const neededByMat = new Map<string, number>();
        for (const it of validItems) {
          neededByMat.set(it.materialId, round2((neededByMat.get(it.materialId) || 0) + Number(it.quantity)));
        }
        for (const [mId, neededQty] of neededByMat.entries()) {
          const curQty = fromBalMap.get(mId)?.qty || 0;
          if (round2(curQty - neededQty) < 0) {
            const mat = matMap.get(mId)!;
            throw new InsufficientStockError(
              `Недостатъчна наличност в ${fromWh.name} за ${mat.name} (налични ${curQty} ${mat.unit}, заявени ${neededQty} ${mat.unit}).`
            );
          }
        }
      }

      // 3) Allocate gapless sequential transfer number ТРФ-YYYY-NNNN
      const trfCode = await this.nextDocCode(tx, 'ТРФ');
      const ts = nowIso();
      this.assertPeriodOpen(
        await this.loadSettings(tx),
        ctx.clientCapturedAt || ts,
        'Трансферът / връщането'
      );
      const docId = uid('TRD');
      const isTwoStep = input.subMode === 'internal_transfer' && Boolean(input.twoStep);
      const reasonClean =
        input.reason.trim() ||
        (input.subMode === 'return_buffer'
          ? `Връщане на остатък в Свободен буфер (${trfCode})`
          : input.subMode === 'return_supplier'
            ? `Връщане към доставчик (${trfCode})`
            : `Вътрешен трансфер ${fromWh.name} -> ${toWh?.name || ''} (${trfCode})`);

      const runningFromQty = new Map<string, number>();
      const runningToQty = new Map<string, number>();
      for (const mId of uniqueMatIds) {
        runningFromQty.set(mId, fromBalMap.get(mId)?.qty || 0);
        runningToQty.set(mId, toBalMap.get(mId)?.qty || 0);
      }

      const docItems: DocumentLineItem[] = [];
      const createdMovements: ErpStockMovement[] = [];
      const collectedPhotos = new Set<string>(input.photoNames || []);
      let totalAmountEur = 0;

      for (let idx = 0; idx < validItems.length; idx += 1) {
        const raw = validItems[idx];
        const mat = matMap.get(raw.materialId)!;
        const qty = round2(Number(raw.quantity));
        const srcUnit = round2(fromBalMap.get(mat.id)?.avgUnitCostEur ?? mat.unitPriceEur);
        const lineTotal = round2(qty * srcUnit);
        totalAmountEur = round2(totalAmountEur + lineTotal);
        if (raw.openRollPhotoName) collectedPhotos.add(raw.openRollPhotoName);

        docItems.push({
          lineId: `LN-${idx + 1}`,
          materialId: mat.id,
          code: mat.code,
          materialName: mat.name,
          unit: mat.unit,
          qtyOrdered: qty,
          qtyReceived: isTwoStep ? 0 : qty,
          qtyIssued: qty,
          unitPriceEur: srcUnit,
          lineTotalEur: lineTotal,
          levelCode: input.levelCode || undefined,
          isPartialRoll: Boolean(raw.isPartialRoll),
          openRollPhotoName: raw.openRollPhotoName || undefined,
          lineStatus: 'ok',
          note: raw.note?.trim() || undefined,
        });

        if (input.subMode === 'internal_transfer' && toWh) {
          const nextFrom = round2((runningFromQty.get(mat.id) || 0) - qty);
          runningFromQty.set(mat.id, nextFrom);
          const movOut: ErpStockMovement = {
            id: uid('MOV'),
            type: 'transfer_out',
            materialId: mat.id,
            warehouseId: fromWh.id,
            targetWarehouseId: toWh.id,
            siteId: input.siteId || toWh.siteId || fromWh.siteId,
            brigadeId: input.brigadeId || undefined,
            deliveryId: docId,
            qtyDelta: -qty,
            balanceAfter: nextFrom,
            unit: mat.unit,
            unitCostEur: srcUnit,
            totalCostEur: lineTotal,
            referenceDoc: trfCode,
            reason: raw.note?.trim() ? `${reasonClean} · ${raw.note.trim()}` : reasonClean,
            actorName: ctx.actorName,
            actorRole: effective,
            isPartialRoll: Boolean(raw.isPartialRoll),
            openRollPhotoName: raw.openRollPhotoName || undefined,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', movOut.id, movOut);
          createdMovements.push(movOut);

          if (!isTwoStep) {
            const nextTo = round2((runningToQty.get(mat.id) || 0) + qty);
            runningToQty.set(mat.id, nextTo);
            const movIn: ErpStockMovement = {
              id: uid('MOV'),
              type: 'transfer_in',
              materialId: mat.id,
              warehouseId: toWh.id,
              targetWarehouseId: fromWh.id,
              siteId: input.siteId || toWh.siteId,
              brigadeId: input.brigadeId || undefined,
              deliveryId: docId,
              qtyDelta: qty,
              balanceAfter: nextTo,
              unit: mat.unit,
              unitCostEur: srcUnit,
              totalCostEur: lineTotal,
              referenceDoc: trfCode,
              reason: reasonClean,
              actorName: ctx.actorName,
              actorRole: effective,
              isPartialRoll: Boolean(raw.isPartialRoll),
              openRollPhotoName: raw.openRollPhotoName || undefined,
              createdAt: ts,
            };
            tx.set('erp_stock_movements', movIn.id, movIn);
            createdMovements.push(movIn);
          }
        } else if (input.subMode === 'return_buffer' && toWh) {
          if (deductFromSource) {
            const nextFrom = round2((runningFromQty.get(mat.id) || 0) - qty);
            runningFromQty.set(mat.id, nextFrom);
            const movOut: ErpStockMovement = {
              id: uid('MOV'),
              type: 'transfer_out',
              materialId: mat.id,
              warehouseId: fromWh.id,
              targetWarehouseId: toWh.id,
              siteId: input.siteId || fromWh.siteId,
              brigadeId: input.brigadeId || undefined,
              deliveryId: docId,
              qtyDelta: -qty,
              balanceAfter: nextFrom,
              unit: mat.unit,
              unitCostEur: srcUnit,
              totalCostEur: lineTotal,
              referenceDoc: trfCode,
              reason: raw.note?.trim() ? `${reasonClean} · ${raw.note.trim()}` : reasonClean,
              actorName: ctx.actorName,
              actorRole: effective,
              isPartialRoll: Boolean(raw.isPartialRoll),
              openRollPhotoName: raw.openRollPhotoName || undefined,
              createdAt: ts,
            };
            tx.set('erp_stock_movements', movOut.id, movOut);
            createdMovements.push(movOut);
          }
          const nextBuf = round2(
            (fromWh.id === toWh.id
              ? runningFromQty.get(mat.id) || 0
              : runningToQty.get(mat.id) || 0) + qty
          );
          if (fromWh.id === toWh.id) {
            runningFromQty.set(mat.id, nextBuf);
          } else {
            runningToQty.set(mat.id, nextBuf);
          }
          const movBuf: ErpStockMovement = {
            id: uid('MOV'),
            type: 'return_buffer',
            materialId: mat.id,
            warehouseId: toWh.id,
            targetWarehouseId: fromWh.id !== toWh.id ? fromWh.id : undefined,
            siteId: input.siteId || fromWh.siteId,
            brigadeId: input.brigadeId || undefined,
            deliveryId: docId,
            qtyDelta: qty,
            balanceAfter: nextBuf,
            unit: mat.unit,
            unitCostEur: srcUnit,
            totalCostEur: lineTotal,
            referenceDoc: trfCode,
            reason: raw.note?.trim() ? `${reasonClean} · ${raw.note.trim()}` : reasonClean,
            actorName: ctx.actorName,
            actorRole: effective,
            isPartialRoll: Boolean(raw.isPartialRoll),
            openRollPhotoName: raw.openRollPhotoName || undefined,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', movBuf.id, movBuf);
          createdMovements.push(movBuf);
        } else {
          // return_supplier
          const nextFrom = round2((runningFromQty.get(mat.id) || 0) - qty);
          runningFromQty.set(mat.id, nextFrom);
          const movRet: ErpStockMovement = {
            id: uid('MOV'),
            type: 'return_supplier',
            materialId: mat.id,
            warehouseId: fromWh.id,
            siteId: input.siteId || fromWh.siteId,
            brigadeId: input.brigadeId || undefined,
            deliveryId: docId,
            qtyDelta: -qty,
            balanceAfter: nextFrom,
            unit: mat.unit,
            unitCostEur: srcUnit,
            totalCostEur: lineTotal,
            referenceDoc: trfCode,
            reason: raw.note?.trim() ? `${reasonClean} · ${raw.note.trim()}` : reasonClean,
            actorName: ctx.actorName,
            actorRole: effective,
            isPartialRoll: Boolean(raw.isPartialRoll),
            openRollPhotoName: raw.openRollPhotoName || undefined,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', movRet.id, movRet);
          createdMovements.push(movRet);
        }
      }

      // 4) Persist final updated inventory balances atomically (среднопретеглена цена на източника/получателя)
      if (input.requestId && deductFromSource) {
        const linkedReq = await tx.get<ErpRequest>('erp_requests', input.requestId);
        if (linkedReq && linkedReq.reservedWarehouseId === fromWh.id) {
          const rel = await this.releaseReservationInTx(tx, linkedReq);
          tx.set('erp_requests', linkedReq.id, rel.request);
          for (const mId of uniqueMatIds) {
            const refreshed = await tx.get<ErpInventoryBalance>('erp_inventory', `${fromWh.id}__${mId}`);
            const prev = fromBalMap.get(mId);
            if (prev && refreshed) fromBalMap.set(mId, { ...prev, reservedQty: refreshed.reservedQty });
          }
        }
      }
      for (const mId of uniqueMatIds) {
        const mat = matMap.get(mId)!;
        const srcBal = fromBalMap.get(mId);
        const srcUnitCost = round2(srcBal?.avgUnitCostEur ?? mat.unitPriceEur);
        if (deductFromSource || fromWh.id === toWh?.id) {
          const finalFromQty = runningFromQty.get(mId) || 0;
          tx.set('erp_inventory', `${fromWh.id}__${mId}`, {
            id: `${fromWh.id}__${mId}`,
            warehouseId: fromWh.id,
            materialId: mId,
            qty: finalFromQty,
            reservedQty: srcBal?.reservedQty || 0,
            unit: mat.unit,
            lastMovementAt: ts,
            avgUnitCostEur: srcUnitCost,
            totalValueEur: round2(Math.max(0, finalFromQty) * srcUnitCost),
          });
        }
        if (toWh && toWh.id !== fromWh.id && !isTwoStep) {
          const dstBal = toBalMap.get(mId);
          const incomingQty = round2((runningToQty.get(mId) || 0) - (dstBal?.qty || 0));
          const dstWac = applyWacReceipt(dstBal, incomingQty, srcUnitCost, mat.unitPriceEur);
          tx.set('erp_inventory', `${toWh.id}__${mId}`, {
            id: `${toWh.id}__${mId}`,
            warehouseId: toWh.id,
            materialId: mId,
            qty: runningToQty.get(mId) || 0,
            reservedQty: dstBal?.reservedQty || 0,
            unit: mat.unit,
            lastMovementAt: ts,
            avgUnitCostEur: dstWac.avgUnitCostEur,
            totalValueEur: dstWac.totalValueEur,
          });
        }
      }

      // 5) Persist unified transfer document ТРФ-... with items[]
      const firstLine = docItems[0];
      const totalQtySum = round2(docItems.reduce((s, i) => s + (i.qtyOrdered || 0), 0));
      const transferDoc: ErpDelivery = {
        id: docId,
        code: trfCode,
        kind: input.subMode === 'return_supplier' ? 'supplier_return' : 'internal_transfer',
        transferSubMode: input.subMode,
        supplierId: input.subMode === 'return_supplier' ? input.supplierId : undefined,
        fromWarehouseId: fromWh.id,
        toWarehouseId: toWh ? toWh.id : fromWh.id,
        siteId: input.siteId || toWh?.siteId || fromWh.siteId,
        levelCode: input.levelCode || undefined,
        materialId: firstLine.materialId,
        qtyExpected: docItems.length === 1 ? firstLine.qtyOrdered || 0 : totalQtySum,
        qtyReceived: isTwoStep ? 0 : docItems.length === 1 ? firstLine.qtyOrdered || 0 : totalQtySum,
        unit: firstLine.unit,
        items: docItems,
        movementIds: createdMovements.map((m) => m.id),
        totalAmountEur,
        reason: reasonClean,
        batchNo: `TRF-${ts.slice(2, 10).replace(/-/g, '')}`,
        certificateAttached: false,
        hasDamage: false,
        photoNames: Array.from(collectedPhotos),
        clockOfflineAt: ts,
        clockServerAt: ts,
        targetBuilding: input.levelCode || undefined,
        targetBrigadeId: input.brigadeId || undefined,
        status: isTwoStep ? 'in_transit' : 'confirmed',
        confirmedAt: isTwoStep ? undefined : ts,
        createdBy: ctx.actorName,
        createdAt: ts,
      };
      tx.set('erp_deliveries', transferDoc.id, transferDoc);

      if (isTwoStep && toWh) {
        this.pushNotification(tx, {
          icon: 'box',
          tone: 'amber',
          title: `Трансфер на път: ${trfCode} (${docItems.length} поз.)`,
          desc: `От ${fromWh.name} към ${toWh.name} · ${reasonClean}`,
          module: 1,
          siteId: transferDoc.siteId,
          entityType: 'delivery',
          entityId: transferDoc.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: isTwoStep ? 'DISPATCH_TRANSFER_2STEP' : 'TRANSFER_MATERIAL',
        module: 2,
        entityType: 'delivery',
        entityId: transferDoc.id,
        entityLabel: `${trfCode} (${docItems.length} поз.)`,
        siteId: transferDoc.siteId,
        beforeSummary: `subMode=${input.subMode}, from=${fromWh.code}`,
        afterSummary: `lines=${docItems.length}, total=€${totalAmountEur}, status=${transferDoc.status}`,
      });

      return { transferDoc, movements: createdMovements, totalAmountEur };
    });
  }

  async confirmInternalTransfer(
    ctx: ActorContext,
    input: {
      deliveryId: string;
      qtyReceived?: number;
      targetBuilding: string;
      targetBrigadeId?: string;
      note?: string;
    }
  ): Promise<{ delivery: ErpDelivery; toAfter: number; claim?: ErpClaim }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'confirm_internal_transfer',
      1,
      undefined,
      settingsSnapshot
    );
    if (!input.targetBuilding.trim()) {
      throw new ValidationError('Посочете сграда/под-зона или бригада за заприхождаване на обекта (1.10).');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const deliv = await tx.get<ErpDelivery>('erp_deliveries', input.deliveryId);
      if (!deliv || deliv.kind !== 'internal_transfer') {
        throw new NotFoundError('Вътрешният трансфер не е намерен.');
      }
      if (deliv.status !== 'in_transit') {
        throw new ValidationError('Този вътрешен трансфер вече е приет на обекта.');
      }

      const toWh = await tx.get<ErpWarehouse>('erp_warehouses', deliv.toWarehouseId);
      if (!toWh) throw new NotFoundError('Целевият склад липсва.');

      // Multi-line 2-step transfer confirmation support (Phase 4)
      if (deliv.items && deliv.items.length > 1) {
        const ts = nowIso();
        this.assertPeriodOpen(
          await this.loadSettings(tx),
          ctx.clientCapturedAt || ts,
          'Приемането на вътрешен трансфер'
        );
        const uniqueMatIds = Array.from(new Set(deliv.items.map((it) => it.materialId)));
        const matMap = new Map<string, ErpMaterial>();
        const balMap = new Map<string, ErpInventoryBalance | null>();
        for (const mId of uniqueMatIds) {
          const m = await tx.get<ErpMaterial>('erp_materials', mId);
          if (!m) throw new NotFoundError(`Артикул ${mId} липсва.`);
          matMap.set(mId, m);
          balMap.set(mId, await tx.get<ErpInventoryBalance>('erp_inventory', `${toWh.id}__${mId}`));
        }
        const runningTo = new Map<string, number>();
        for (const mId of uniqueMatIds) runningTo.set(mId, balMap.get(mId)?.qty || 0);
        const incomingByMat = new Map<string, { qty: number; value: number }>();

        const newMovIds: string[] = [...(deliv.movementIds || [])];
        const updatedItems: DocumentLineItem[] = [];
        let lastAfter = 0;

        for (const it of deliv.items) {
          const mat = matMap.get(it.materialId)!;
          const qRec = round2(Number(it.qtyOrdered ?? it.qtyIssued ?? 0));
          const nextTo = round2((runningTo.get(mat.id) || 0) + qRec);
          runningTo.set(mat.id, nextTo);
          lastAfter = nextTo;
          const lineUnit = round2(
            Number(it.unitPriceEur || 0) > 0 ? Number(it.unitPriceEur) : mat.unitPriceEur
          );
          const prevIn = incomingByMat.get(mat.id) || { qty: 0, value: 0 };
          incomingByMat.set(mat.id, {
            qty: round2(prevIn.qty + qRec),
            value: round2(prevIn.value + qRec * lineUnit),
          });

          const movIn: ErpStockMovement = {
            id: uid('MOV'),
            type: 'transfer_in',
            materialId: mat.id,
            warehouseId: toWh.id,
            targetWarehouseId: deliv.fromWarehouseId,
            siteId: toWh.siteId,
            brigadeId: input.targetBrigadeId || deliv.targetBrigadeId,
            deliveryId: deliv.id,
            qtyDelta: qRec,
            balanceAfter: nextTo,
            unit: mat.unit,
            unitCostEur: lineUnit,
            totalCostEur: round2(qRec * lineUnit),
            referenceDoc: deliv.code,
            reason: `Приемане на трансфер (${input.targetBuilding.trim()}): ${input.note?.trim() || 'потвърдено на обект'}`,
            actorName: ctx.actorName,
            actorRole: effective,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', movIn.id, movIn);
          newMovIds.push(movIn.id);
          updatedItems.push({ ...it, qtyReceived: qRec });
        }

        for (const mId of uniqueMatIds) {
          const mat = matMap.get(mId)!;
          const dstBal = balMap.get(mId);
          const incoming = incomingByMat.get(mId) || { qty: 0, value: 0 };
          const inUnit = incoming.qty > 0 ? incoming.value / incoming.qty : mat.unitPriceEur;
          const dstWac = applyWacReceipt(dstBal, incoming.qty, inUnit, mat.unitPriceEur);
          tx.set('erp_inventory', `${toWh.id}__${mId}`, {
            id: `${toWh.id}__${mId}`,
            warehouseId: toWh.id,
            materialId: mId,
            qty: runningTo.get(mId) || 0,
            reservedQty: dstBal?.reservedQty || 0,
            unit: mat.unit,
            lastMovementAt: ts,
            avgUnitCostEur: dstWac.avgUnitCostEur,
            totalValueEur: dstWac.totalValueEur,
          });
        }

        const totalRec = round2(updatedItems.reduce((s, x) => s + (x.qtyReceived || 0), 0));
        const updated: ErpDelivery = {
          ...deliv,
          items: updatedItems,
          movementIds: newMovIds,
          qtyReceived: totalRec,
          targetBuilding: input.targetBuilding.trim(),
          targetBrigadeId: input.targetBrigadeId || deliv.targetBrigadeId,
          confirmedAt: ts,
          receivedByName: ctx.actorName,
          status: 'confirmed',
        };
        tx.set('erp_deliveries', updated.id, updated);

        this.pushAudit(tx, ctx, effective, {
          action: 'CONFIRM_TRANSFER_2STEP',
          module: 1,
          entityType: 'delivery',
          entityId: updated.id,
          entityLabel: `${updated.code} · ${input.targetBuilding.trim()}`,
          siteId: toWh.siteId,
          beforeSummary: `in_transit lines=${deliv.items.length}`,
          afterSummary: `confirmed lines=${updatedItems.length}, brigade=${input.targetBrigadeId || '-'}`,
        });

        return { delivery: updated, toAfter: lastAfter };
      }

      const material = await tx.get<ErpMaterial>('erp_materials', deliv.materialId);
      if (!material) throw new NotFoundError('Складът или материалът липсва.');

      const qtyRec = Number(input.qtyReceived ?? deliv.qtyExpected);
      if (qtyRec < 0) throw new ValidationError('Приетото количество не може да бъде отрицателно.');

      const toKey = `${toWh.id}__${material.id}`;
      const toInv = await tx.get<ErpInventoryBalance>('erp_inventory', toKey);
      const toAfter = round2((toInv?.qty || 0) + qtyRec);
      const ts = nowIso();
      this.assertPeriodOpen(
        await this.loadSettings(tx),
        ctx.clientCapturedAt || ts,
        'Приемането на вътрешен трансфер'
      );
      const transitUnitCost = round2(
        Number(deliv.items?.[0]?.unitPriceEur || 0) > 0
          ? Number(deliv.items![0].unitPriceEur)
          : material.unitPriceEur
      );
      const dstWacSingle = applyWacReceipt(toInv, qtyRec, transitUnitCost, material.unitPriceEur);

      tx.set('erp_inventory', toKey, {
        id: toKey,
        warehouseId: toWh.id,
        materialId: material.id,
        qty: toAfter,
        reservedQty: toInv?.reservedQty || 0,
        unit: material.unit,
        lastMovementAt: ts,
        avgUnitCostEur: dstWacSingle.avgUnitCostEur,
        totalValueEur: dstWacSingle.totalValueEur,
      });

      const movIn: ErpStockMovement = {
        id: uid('MOV'),
        type: 'transfer_in',
        materialId: material.id,
        warehouseId: toWh.id,
        targetWarehouseId: deliv.fromWarehouseId,
        siteId: toWh.siteId,
        brigadeId: input.targetBrigadeId || deliv.targetBrigadeId,
        deliveryId: deliv.id,
        qtyDelta: qtyRec,
        balanceAfter: toAfter,
        unit: material.unit,
        unitCostEur: transitUnitCost,
        totalCostEur: round2(qtyRec * transitUnitCost),
        referenceDoc: deliv.code,
        reason: `2-стъпково приемане (${input.targetBuilding.trim()}): ${input.note?.trim() || 'потвърдено на обект'}`,
        actorName: ctx.actorName,
        actorRole: effective,
        createdAt: ts,
      };
      tx.set('erp_stock_movements', movIn.id, movIn);

      let claim: ErpClaim | undefined;
      if (qtyRec < deliv.qtyExpected) {
        const diff = round2(deliv.qtyExpected - qtyRec);
        const claimCode = await this.nextDocCode(tx, 'РК-ТР');
        claim = {
          id: uid('CLM'),
          code: claimCode,
          kind: 'brigade_damage',
          siteId: toWh.siteId || 'SITE-AV01',
          deliveryId: deliv.id,
          materialId: material.id,
          qty: diff,
          amountEur: round2(diff * material.unitPriceEur),
          reason: `Липса при вътрешен трансфер ${deliv.code}: очаквани ${deliv.qtyExpected}, получени ${qtyRec} ${material.unit}`,
          holdPayment: false,
          status: 'pending',
          createdAt: ts,
        };
        tx.set('erp_claims', claim.id, claim);
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Рекламация ${claim.code} очаква одобрение`,
          desc: `${claim.reason} · € ${claim.amountEur.toLocaleString('bg-BG')}`,
          module: 1,
          siteId: claim.siteId,
          entityType: 'claim',
          entityId: claim.id,
        });
      }

      const updated: ErpDelivery = {
        ...deliv,
        qtyReceived: qtyRec,
        targetBuilding: input.targetBuilding.trim(),
        targetBrigadeId: input.targetBrigadeId || deliv.targetBrigadeId,
        confirmedAt: ts,
        receivedByName: ctx.actorName,
        claimId: claim?.id,
        status: claim ? 'claim_hold' : 'confirmed',
      };
      tx.set('erp_deliveries', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'CONFIRM_TRANSFER_2STEP',
        module: 1,
        entityType: 'delivery',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${input.targetBuilding.trim()}`,
        siteId: toWh.siteId,
        beforeSummary: `in_transit expected=${deliv.qtyExpected}`,
        afterSummary: `confirmed=${qtyRec}, toAfter=${toAfter}, brigade=${input.targetBrigadeId || '-'}`,
      });

      return { delivery: updated, toAfter, claim };
    });
  }

  async returnOrScrapMaterial(
    ctx: ActorContext,
    input: {
      mode: 'return_buffer' | 'return_supplier' | 'scrap';
      warehouseId: string;
      siteId?: string;
      materialId: string;
      quantity: number;
      reason: string;
    }
  ): Promise<ErpStockMovement> {
    const actionKind =
      input.mode === 'scrap' ? 'scrap_material' : 'return_material';
    const effective = assertAuthorized(ctx, actionKind, 1);
    const qty = Number(input.quantity);
    if (qty <= 0) throw new ValidationError('Количеството трябва да е положително.');

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const warehouseId = input.mode === 'return_buffer' ? 'WH-BUF' : input.warehouseId;
      const wh = await tx.get<ErpWarehouse>('erp_warehouses', warehouseId);
      const mat = await tx.get<ErpMaterial>('erp_materials', input.materialId);
      if (!wh || !mat) throw new NotFoundError('Склад или материал не са намерени.');

      const ts = nowIso();
      let sourceBeforeSummary = '';
      let sourceAfterSummary = '';

      if (input.mode === 'return_buffer' && input.warehouseId && input.warehouseId !== 'WH-BUF') {
        const srcWh = await tx.get<ErpWarehouse>('erp_warehouses', input.warehouseId);
        if (!srcWh) throw new NotFoundError('Изходният склад не е намерен.');
        const srcInvKey = `${srcWh.id}__${mat.id}`;
        const srcInv = await tx.get<ErpInventoryBalance>('erp_inventory', srcInvKey);
        const srcCurrent = srcInv?.qty || 0;
        const srcNext = round2(srcCurrent - qty);
        if (srcNext < 0) {
          throw new InsufficientStockError(
            `Недостатъчна наличност в ${srcWh.name} (${srcCurrent} ${mat.unit}).`
          );
        }
        tx.set('erp_inventory', srcInvKey, {
          id: srcInvKey,
          warehouseId: srcWh.id,
          materialId: mat.id,
          qty: srcNext,
          reservedQty: srcInv?.reservedQty || 0,
          unit: mat.unit,
          lastMovementAt: ts,
        });
        const movOut: ErpStockMovement = {
          id: uid('MOV'),
          type: 'transfer_out',
          materialId: mat.id,
          warehouseId: srcWh.id,
          targetWarehouseId: wh.id,
          siteId: input.siteId || srcWh.siteId,
          qtyDelta: -qty,
          balanceAfter: srcNext,
          unit: mat.unit,
          unitCostEur: mat.unitPriceEur,
          totalCostEur: round2(qty * mat.unitPriceEur),
          reason: input.reason.trim() || 'Връщане в Свободен буфер',
          actorName: ctx.actorName,
          actorRole: effective,
          createdAt: ts,
        };
        tx.set('erp_stock_movements', movOut.id, movOut);
        sourceBeforeSummary = `${srcWh.code}=${srcCurrent}, `;
        sourceAfterSummary = `${srcWh.code}=${srcNext}, `;
      }

      const invKey = `${wh.id}__${mat.id}`;
      const inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
      const current = inv?.qty || 0;
      const delta = input.mode === 'return_buffer' ? qty : -qty;
      const next = round2(current + delta);
      if (next < 0) {
        throw new InsufficientStockError(
          `Недостатъчна наличност в ${wh.name} (${current} ${mat.unit}).`
        );
      }

      tx.set('erp_inventory', invKey, {
        id: invKey,
        warehouseId: wh.id,
        materialId: mat.id,
        qty: next,
        reservedQty: inv?.reservedQty || 0,
        unit: mat.unit,
        lastMovementAt: ts,
      });

      const mov: ErpStockMovement = {
        id: uid('MOV'),
        type: input.mode,
        materialId: mat.id,
        warehouseId: wh.id,
        targetWarehouseId:
          input.mode === 'return_buffer' && input.warehouseId && input.warehouseId !== 'WH-BUF'
            ? input.warehouseId
            : undefined,
        siteId: input.siteId || wh.siteId,
        qtyDelta: delta,
        balanceAfter: next,
        unit: mat.unit,
        unitCostEur: mat.unitPriceEur,
        totalCostEur: round2(qty * mat.unitPriceEur),
        reason:
          input.reason.trim() ||
          (input.mode === 'return_buffer'
            ? 'Връщане в Свободен буфер'
            : input.mode === 'return_supplier'
              ? 'Връщане към доставчик'
              : 'Бракуване на материал'),
        actorName: ctx.actorName,
        actorRole: effective,
        createdAt: ts,
      };
      tx.set('erp_stock_movements', mov.id, mov);

      this.pushAudit(tx, ctx, effective, {
        action: input.mode.toUpperCase(),
        module: 1,
        entityType: 'movement',
        entityId: mov.id,
        entityLabel: `${mat.name} (${delta > 0 ? `+${delta}` : delta} ${mat.unit})`,
        siteId: input.siteId,
        beforeSummary: `${sourceBeforeSummary}${wh.code}=${current}`,
        afterSummary: `${sourceAfterSummary}${wh.code}=${next}`,
      });

      return mov;
    });
  }

  async stornoMovement(
    ctx: ActorContext,
    input: { movementId: string; reason: string; requireTwoPersonApproval?: boolean }
  ): Promise<ErpStockMovement> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'storno_movement', 1, undefined, settingsSnapshot);
    if (!input.reason.trim()) {
      throw new ValidationError('Посочете основание за контролирано сторно.');
    }

    const existingMoves = await this.repo.listAll<ErpStockMovement>('erp_stock_movements');
    if (existingMoves.some((m) => m.reversedMovementId === input.movementId && m.stornoStatus !== 'rejected')) {
      throw new ValidationError('Това движение вече е сторнирано или има чакащо сторно.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const orig = await tx.get<ErpStockMovement>('erp_stock_movements', input.movementId);
      if (!orig) throw new NotFoundError('Движението не е намерено.');
      if (orig.type === 'storno') {
        throw new ValidationError('Сторно запис не може да се сторнира повторно.');
      }
      if (settings.closedPeriodUntil && orig.createdAt.slice(0, 10) <= settings.closedPeriodUntil) {
        throw new ValidationError(
          `Забранено сторно (1.16): Документът от ${orig.createdAt.slice(0, 10)} е в приключен период до ${settings.closedPeriodUntil}.`
        );
      }
      this.assertPeriodOpen(settings, ctx.clientCapturedAt, 'Сторното');

      const invKey = `${orig.warehouseId}__${orig.materialId}`;
      const inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
      const liveKss = orig.kssLimitId
        ? await tx.get<ErpKssLimit>('erp_kss', orig.kssLimitId)
        : null;
      const site = orig.siteId ? await tx.get<ErpSite>('erp_sites', orig.siteId) : null;

      const delta = round2(-orig.qtyDelta);
      const current = inv?.qty || 0;
      const next = round2(current + delta);
      if (next < 0) {
        throw new InsufficientStockError(
          `Сторното води до отрицателна наличност (${next}). Изпишете или коригирайте първо наличността.`
        );
      }

      const ts = nowIso();
      if (input.requireTwoPersonApproval) {
        const pendingStorno: ErpStockMovement = {
          id: uid('STN'),
          type: 'storno',
          materialId: orig.materialId,
          warehouseId: orig.warehouseId,
          siteId: orig.siteId,
          brigadeId: orig.brigadeId,
          kssLimitId: orig.kssLimitId,
          qtyDelta: 0,
          balanceAfter: current,
          unit: orig.unit,
          unitCostEur: orig.unitCostEur,
          totalCostEur: orig.totalCostEur,
          reversedMovementId: orig.id,
          referenceDoc: `СТОРНО-ЧАКА-${orig.id}`,
          reason: `Заявка за 2-стъпково сторно на ${orig.id}: ${input.reason.trim()}`,
          actorName: ctx.actorName,
          actorRole: effective,
          stornoStatus: 'pending_approval',
          createdAt: ts,
        };
        tx.set('erp_stock_movements', pendingStorno.id, pendingStorno);
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Чакащо 2-ро одобрение за Сторно ${pendingStorno.id}`,
          desc: `${orig.id} (${delta} ${orig.unit}) заявено от ${ctx.actorName} — изисква ОКД/Оператор потвърждение.`,
          module: 1,
          siteId: orig.siteId,
          entityType: 'movement',
          entityId: pendingStorno.id,
        });
        this.pushAudit(tx, ctx, effective, {
          action: 'REQUEST_STORNO_2PERSON',
          module: 1,
          entityType: 'movement',
          entityId: pendingStorno.id,
          entityLabel: `Заявка сторно ${orig.id}`,
          siteId: orig.siteId,
          beforeSummary: `stock=${current}, pendingDelta=${delta}`,
          afterSummary: 'stornoStatus=pending_approval',
        });
        return pendingStorno;
      }

      const stornoVal = computeStornoValuation(inv, delta, orig.unitCostEur);
      tx.set('erp_inventory', invKey, {
        id: invKey,
        warehouseId: orig.warehouseId,
        materialId: orig.materialId,
        qty: next,
        reservedQty: inv?.reservedQty || 0,
        unit: orig.unit,
        lastMovementAt: ts,
        avgUnitCostEur: stornoVal.avgUnitCostEur,
        totalValueEur: stornoVal.totalValueEur,
      });

      const stornoMov: ErpStockMovement = {
        id: uid('STN'),
        type: 'storno',
        materialId: orig.materialId,
        warehouseId: orig.warehouseId,
        siteId: orig.siteId,
        brigadeId: orig.brigadeId,
        qtyDelta: delta,
        balanceAfter: next,
        unit: orig.unit,
        unitCostEur: orig.unitCostEur,
        totalCostEur: orig.totalCostEur,
        reversedMovementId: orig.id,
        referenceDoc: `СТОРНО-${orig.id}`,
        reason: `Сторно на ${orig.id}: ${input.reason.trim()}`,
        actorName: ctx.actorName,
        actorRole: effective,
        stornoStatus: 'approved',
        stornoApprovedBy: ctx.actorName,
        stornoApprovedAt: ts,
        createdAt: ts,
      };
      tx.set('erp_stock_movements', stornoMov.id, stornoMov);

      if (liveKss && orig.type === 'issue') {
        tx.set('erp_kss', liveKss.id, {
          ...liveKss,
          consumedQty: Math.max(0, round2(liveKss.consumedQty + orig.qtyDelta)),
          actualCostEur: Math.max(0, round2(liveKss.actualCostEur - orig.totalCostEur)),
        });
      }
      if (site && orig.type === 'issue') {
        tx.set('erp_sites', site.id, {
          ...site,
          spentEur: Math.max(0, round2(site.spentEur - orig.totalCostEur)),
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'STORNO_MOVEMENT',
        module: 1,
        entityType: 'movement',
        entityId: stornoMov.id,
        entityLabel: `Сторно на ${orig.id}`,
        siteId: orig.siteId,
        beforeSummary: `stock=${current}, origDelta=${orig.qtyDelta}`,
        afterSummary: `stock=${next}, stornoDelta=${delta}`,
      });

      return stornoMov;
    });
  }

  async approveStornoMovement(
    ctx: ActorContext,
    input: { stornoMovementId: string; approve: boolean; note?: string }
  ): Promise<ErpStockMovement> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_storno', 1, undefined, settingsSnapshot);
    if (!input.approve && !(input.note || '').trim()) {
      throw new ValidationError('Посочете задължителна причина при отхвърляне на сторно операция.');
    }
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');
    return this.runOriginTx(ctx, async (tx) => {
      const pending = await tx.get<ErpStockMovement>('erp_stock_movements', input.stornoMovementId);
      if (!pending || pending.stornoStatus !== 'pending_approval' || !pending.reversedMovementId) {
        throw new NotFoundError('Чакащото сторно не е намерено.');
      }
      if (pending.actorName === ctx.actorName) {
        throw new ValidationError('Двустепенното сторно (1.16) изисква различен 2-ри одобрител.');
      }
      const ts = nowIso();
      if (!input.approve) {
        const rejectReason = (input.note || '').trim();
        const rejected: ErpStockMovement = {
          ...pending,
          stornoStatus: 'rejected',
          stornoApprovedBy: ctx.actorName,
          stornoApprovedAt: ts,
          reason: `${pending.reason} | ОТХВЪРЛЕНО: ${rejectReason}`,
        };
        tx.set('erp_stock_movements', rejected.id, rejected);
        await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
          entityType: 'movement',
          entityId: rejected.id,
          docCode: rejected.referenceDoc || rejected.id,
          siteId: rejected.siteId,
          resolutionNote: `Отхвърлено 2-степенно сторно: ${rejectReason}`,
        });
        this.pushAudit(tx, ctx, effective, {
          action: 'REJECT_STORNO',
          module: 1,
          entityType: 'movement',
          entityId: rejected.id,
          entityLabel: rejected.referenceDoc || rejected.id,
          siteId: rejected.siteId,
          beforeSummary: 'stornoStatus=pending_approval',
          afterSummary: `stornoStatus=rejected, note=${rejectReason}`,
        });
        return rejected;
      }

      const orig = await tx.get<ErpStockMovement>('erp_stock_movements', pending.reversedMovementId);
      if (!orig) throw new NotFoundError('Оригиналното движение липсва.');
      const invKey = `${orig.warehouseId}__${orig.materialId}`;
      const inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
      const current = inv?.qty || 0;
      const delta = round2(-orig.qtyDelta);
      const next = round2(current + delta);
      if (next < 0) throw new InsufficientStockError(`Сторното води до отрицателна наличност (${next}).`);

      const stornoVal2 = computeStornoValuation(inv, delta, orig.unitCostEur);
      tx.set('erp_inventory', invKey, {
        id: invKey,
        warehouseId: orig.warehouseId,
        materialId: orig.materialId,
        qty: next,
        reservedQty: inv?.reservedQty || 0,
        unit: orig.unit,
        lastMovementAt: ts,
        avgUnitCostEur: stornoVal2.avgUnitCostEur,
        totalValueEur: stornoVal2.totalValueEur,
      });

      const liveKss = orig.kssLimitId ? await tx.get<ErpKssLimit>('erp_kss', orig.kssLimitId) : null;
      const site = orig.siteId ? await tx.get<ErpSite>('erp_sites', orig.siteId) : null;
      if (liveKss && orig.type === 'issue') {
        tx.set('erp_kss', liveKss.id, {
          ...liveKss,
          consumedQty: Math.max(0, round2(liveKss.consumedQty + orig.qtyDelta)),
          actualCostEur: Math.max(0, round2(liveKss.actualCostEur - orig.totalCostEur)),
        });
      }
      if (site && orig.type === 'issue') {
        tx.set('erp_sites', site.id, {
          ...site,
          spentEur: Math.max(0, round2(site.spentEur - orig.totalCostEur)),
        });
      }

      const approved: ErpStockMovement = {
        ...pending,
        qtyDelta: delta,
        balanceAfter: next,
        referenceDoc: `СТОРНО-${orig.id}`,
        stornoStatus: 'approved',
        stornoApprovedBy: ctx.actorName,
        stornoApprovedAt: ts,
      };
      tx.set('erp_stock_movements', approved.id, approved);
      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'movement',
        entityId: approved.id,
        docCode: pending.referenceDoc || approved.id,
        siteId: orig.siteId,
        resolutionNote: `Одобрено 2-степенно сторно (${approved.referenceDoc})${input.note?.trim() ? `: ${input.note.trim()}` : ''}`,
      });
      this.pushAudit(tx, ctx, effective, {
        action: 'APPROVE_STORNO_2PERSON',
        module: 1,
        entityType: 'movement',
        entityId: approved.id,
        entityLabel: `Одобрено сторно ${orig.id}`,
        siteId: orig.siteId,
        beforeSummary: `stock=${current}, requestedBy=${pending.actorName}`,
        afterSummary: `stock=${next}, approvedBy=${ctx.actorName}`,
      });
      return approved;
    });
  }

  // =========================================================================
  // SCENARIO 6: Subcontractors, Contracts & Act 19 + Rework / ZUT
  // =========================================================================
  async createSubcontractor(
    ctx: ActorContext,
    input: {
      code?: string;
      name: string;
      eik: string;
      vatNumber?: string;
      vatRegistered?: boolean;
      molName?: string;
      registeredAddress?: string;
      iban?: string;
      bankName?: string;
      bic?: string;
      ksbRegistrationNo?: string;
      ksbValidUntil?: string;
      retentionPct?: number;
      workersCount?: number;
      chipCardsCount?: number;
      email?: string;
      notes?: string;
      specialty: string;
      siteIds: string[];
      contactPerson: string;
      phone: string;
    }
  ): Promise<ErpSubcontractor> {
    const effective = assertAuthorized(ctx, 'create_subcontractor', 8);
    if (!input.name.trim() || !input.eik.trim()) {
      throw new ValidationError('Наименование и ЕИК на подизпълнителя са задължителни.');
    }
    const [existingSubs, settings] = await Promise.all([
      this.repo.listAll<ErpSubcontractor>('erp_subcontractors'),
      this.repo.getSettings(),
    ]);
    assertEikFormat(input.eik);
    const dupSub = findDuplicateEik(input.eik, existingSubs);
    if (dupSub) {
      throw new ValidationError(
        `Подизпълнител с ЕИК „${input.eik.trim()}“ вече съществува (${dupSub.code || dupSub.id} · ${dupSub.name}).`
      );
    }
    const resolvedCode =
      !input.code?.trim() || input.code.trim().toUpperCase() === 'AUTO'
        ? nextSubcontractorCode(existingSubs, settings.numberingPrefixes)
        : input.code.trim().toUpperCase();
    const isVatReg = input.vatRegistered ?? true;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      this.warnInvalidEikInTx(tx, 'subcontractor', input.name, input.eik, input.vatNumber);
      const sub: ErpSubcontractor = {
        id: uid('SUB'),
        code: resolvedCode,
        name: input.name.trim(),
        eik: input.eik.trim(),
        vatNumber: isVatReg
          ? input.vatNumber?.trim() || defaultVatNumberFromEik(input.eik)
          : input.vatNumber?.trim() || undefined,
        vatRegistered: isVatReg,
        molName: input.molName?.trim() || undefined,
        registeredAddress: input.registeredAddress?.trim() || undefined,
        iban: input.iban?.trim() || undefined,
        bankName: input.bankName?.trim() || undefined,
        bic: input.bic?.trim() || undefined,
        ksbRegistrationNo: input.ksbRegistrationNo?.trim() || undefined,
        ksbValidUntil: input.ksbValidUntil?.trim() || undefined,
        retentionPct: input.retentionPct !== undefined ? Number(input.retentionPct) : 5,
        workersCount: input.workersCount !== undefined ? Number(input.workersCount) : undefined,
        email: input.email?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        specialty: input.specialty.trim() || 'СМР',
        siteIds: input.siteIds.length ? input.siteIds : ['SITE-AV01'],
        contactPerson: input.contactPerson.trim(),
        phone: input.phone.trim(),
        chipCardsCount: input.chipCardsCount !== undefined ? Number(input.chipCardsCount) : 0,
        materialsIssuedEur: 0,
        totalActedEur: 0,
        retentionHeldEur: 0,
      };
      tx.set('erp_subcontractors', sub.id, sub);
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_SUBCONTRACTOR',
        module: 8,
        entityType: 'subcontractor',
        entityId: sub.id,
        entityLabel: `${sub.code} · ${sub.name}`,
        siteId: sub.siteIds[0],
        beforeSummary: 'нов подизпълнител',
        afterSummary: `code=${sub.code}, EIK=${sub.eik}, specialty=${sub.specialty}`,
      });
      return sub;
    });
  }

  async updateSubcontractor(
    ctx: ActorContext,
    input: {
      subcontractorId: string;
      name?: string;
      eik?: string;
      vatNumber?: string;
      vatRegistered?: boolean;
      molName?: string;
      registeredAddress?: string;
      iban?: string;
      bankName?: string;
      bic?: string;
      ksbRegistrationNo?: string;
      ksbValidUntil?: string;
      retentionPct?: number;
      workersCount?: number;
      chipCardsCount?: number;
      specialty?: string;
      siteIds?: string[];
      contactPerson?: string;
      phone?: string;
      email?: string;
      notes?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpSubcontractor> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'edit_subcontractor',
      8,
      undefined,
      settingsSnapshot
    );
    const existingSubs = await this.repo.listAll<ErpSubcontractor>('erp_subcontractors');
    if (input.eik?.trim()) {
      const dup = findDuplicateEik(input.eik, existingSubs, input.subcontractorId);
      if (dup) {
        throw new ValidationError(
          `Подизпълнител с ЕИК „${input.eik.trim()}“ вече съществува (${dup.code || dup.id} · ${dup.name}).`
        );
      }
    }

    return this.runOriginTx(ctx, async (tx) => {
      const sub = await tx.get<ErpSubcontractor>('erp_subcontractors', input.subcontractorId);
      if (!sub) throw new NotFoundError('Подизпълнителят не е намерен.');
      const nextEik = input.eik !== undefined ? input.eik.trim() || sub.eik : sub.eik;
      if (input.eik !== undefined && input.eik.trim() && input.eik.trim() !== sub.eik) {
        assertEikFormat(nextEik);
        this.warnInvalidEikInTx(tx, 'subcontractor', sub.name, nextEik);
      }
      const nextVatReg = input.vatRegistered ?? sub.vatRegistered ?? true;
      const next: ErpSubcontractor = {
        ...sub,
        name: input.name !== undefined ? input.name.trim() || sub.name : sub.name,
        eik: nextEik,
        vatRegistered: nextVatReg,
        vatNumber:
          input.vatNumber !== undefined
            ? input.vatNumber.trim() || (nextVatReg ? defaultVatNumberFromEik(nextEik) : undefined)
            : sub.vatNumber || (nextVatReg ? defaultVatNumberFromEik(nextEik) : undefined),
        molName: input.molName !== undefined ? input.molName.trim() || undefined : sub.molName,
        registeredAddress:
          input.registeredAddress !== undefined
            ? input.registeredAddress.trim() || undefined
            : sub.registeredAddress,
        iban: input.iban !== undefined ? input.iban.trim() || undefined : sub.iban,
        bankName: input.bankName !== undefined ? input.bankName.trim() || undefined : sub.bankName,
        bic: input.bic !== undefined ? input.bic.trim() || undefined : sub.bic,
        ksbRegistrationNo:
          input.ksbRegistrationNo !== undefined
            ? input.ksbRegistrationNo.trim() || undefined
            : sub.ksbRegistrationNo,
        ksbValidUntil:
          input.ksbValidUntil !== undefined
            ? input.ksbValidUntil.trim() || undefined
            : sub.ksbValidUntil,
        retentionPct:
          input.retentionPct !== undefined ? Number(input.retentionPct) : sub.retentionPct,
        workersCount:
          input.workersCount !== undefined ? Number(input.workersCount) : sub.workersCount,
        chipCardsCount:
          input.chipCardsCount !== undefined ? Number(input.chipCardsCount) : sub.chipCardsCount,
        specialty:
          input.specialty !== undefined ? input.specialty.trim() || sub.specialty : sub.specialty,
        siteIds: input.siteIds && input.siteIds.length ? input.siteIds : sub.siteIds,
        contactPerson:
          input.contactPerson !== undefined
            ? input.contactPerson.trim() || sub.contactPerson
            : sub.contactPerson,
        phone: input.phone !== undefined ? input.phone.trim() || sub.phone : sub.phone,
        email: input.email !== undefined ? input.email.trim() || undefined : sub.email,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : sub.notes,
        photoUrl:
          input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : sub.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : sub.photoStoragePath,
      };
      tx.set('erp_subcontractors', next.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SUBCONTRACTOR',
        module: 8,
        entityType: 'subcontractor',
        entityId: next.id,
        entityLabel: `${next.code || next.id} · ${next.name}`,
        siteId: next.siteIds[0],
        beforeSummary: `EIK=${sub.eik}, phone=${sub.phone}, IBAN=${sub.iban || '-'}`,
        afterSummary: `EIK=${next.eik}, phone=${next.phone}, IBAN=${next.iban || '-'}`,
      });
      return next;
    });
  }

  async createContract(
    ctx: ActorContext,
    input: {
      code: string;
      kind: 'supplier_framework' | 'subcontractor_act19' | 'vip_annex';
      title: string;
      partnerId: string;
      partnerName: string;
      siteId: string;
      totalValueEur: number;
      advancePaidEur: number;
      advancePct?: number;
      retentionPct: number;
      retroBonusPct?: number;
      paymentTermsDays?: number;
      penaltyPctPerDay?: number;
      responsiblePerson?: string;
      sourceOfferId?: string;
      signedScanName?: string;
      signedScanUrl?: string;
      signedScanStoragePath?: string;
      attachments?: ErpContractAttachment[];
      notes?: string;
      items?: ErpContractFrameworkItem[];
      startDate: string;
      endDate: string;
    }
  ): Promise<ErpContract> {
    const effective = assertAuthorized(ctx, 'create_contract', 8);
    if (!input.code.trim() || !input.title.trim() || input.totalValueEur <= 0) {
      throw new ValidationError('Номер, заглавие и стойност > 0 на договора са задължителни.');
    }
    if (input.retroBonusPct !== undefined && Number(input.retroBonusPct) < 0) {
      throw new ValidationError('Ретро-бонусът (%) не може да бъде отрицателен.');
    }
    const cleanItems: ErpContractFrameworkItem[] | undefined = input.items
      ? input.items
          .filter((it) => it.materialId && Number(it.unitPriceEur) > 0)
          .map((it) => ({
            materialId: it.materialId,
            materialCode: it.materialCode,
            materialName: it.materialName,
            unit: it.unit,
            unitPriceEur: round2(Number(it.unitPriceEur)),
            minQty: it.minQty ? Number(it.minQty) : undefined,
            quantity: it.quantity ? Number(it.quantity) : undefined,
            activeCatalogPriceEur: it.activeCatalogPriceEur
              ? round2(Number(it.activeCatalogPriceEur))
              : undefined,
            note: it.note?.trim() || undefined,
          }))
      : undefined;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const ts = nowIso();
      const contractCode =
        input.code.trim().toUpperCase() === 'AUTO'
          ? await this.nextDocCode(tx, 'РД')
          : input.code.trim().toUpperCase();
      const scanName = input.signedScanName?.trim() || undefined;
      const scanUrl = input.signedScanUrl?.trim() || undefined;
      const scanStoragePath = input.signedScanStoragePath?.trim() || undefined;
      const baseAttachments: ErpContractAttachment[] = [...(input.attachments || [])];
      if (scanName && !baseAttachments.some((a) => a.name === scanName)) {
        baseAttachments.unshift({
          name: scanName,
          kind: 'signed_contract',
          uploadedAt: ts,
          uploadedBy: ctx.actorName,
          url: scanUrl,
          storagePath: scanStoragePath,
        });
      }
      const contract: ErpContract = {
        id: uid('CON'),
        code: contractCode,
        kind: input.kind,
        title: input.title.trim(),
        partnerId: input.partnerId,
        partnerName: input.partnerName,
        siteId: input.siteId,
        totalValueEur: round2(Number(input.totalValueEur)),
        advancePaidEur: round2(Number(input.advancePaidEur || 0)),
        advanceRecoveredEur: 0,
        advancePct: input.advancePct !== undefined ? round2(Number(input.advancePct)) : undefined,
        retentionPct: Number(input.retentionPct ?? 5),
        retroBonusPct:
          input.retroBonusPct !== undefined ? round2(Number(input.retroBonusPct)) : undefined,
        paymentTermsDays: input.paymentTermsDays ? Number(input.paymentTermsDays) : undefined,
        penaltyPctPerDay:
          input.penaltyPctPerDay !== undefined ? round2(Number(input.penaltyPctPerDay)) : undefined,
        responsiblePerson: input.responsiblePerson?.trim() || ctx.actorName,
        sourceOfferId: input.sourceOfferId || undefined,
        signedScanName: scanName,
        signedScanUrl: scanUrl,
        signedScanStoragePath: scanStoragePath,
        signedScanUploadedAt: scanName ? ts : undefined,
        signedScanUploadedBy: scanName ? ctx.actorName : undefined,
        attachments: baseAttachments.length > 0 ? baseAttachments : undefined,
        notes: input.notes?.trim() || undefined,
        items: cleanItems,
        startDate: input.startDate,
        endDate: input.endDate,
        zudActs: { act7: true, act12: false, act14: false, act15: false },
        status: 'active',
      };
      tx.set('erp_contracts', contract.id, contract);

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_CONTRACT',
        module: 8,
        entityType: 'contract',
        entityId: contract.id,
        entityLabel: `${contract.code} · ${contract.partnerName}`,
        siteId: contract.siteId,
        beforeSummary: 'нов договор',
        afterSummary: `kind=${contract.kind}, value=${contract.totalValueEur} EUR, items=${cleanItems?.length || 0}${scanName ? `, scan=${scanName}` : ''}`,
      });
      return contract;
    });
  }

  async attachContractScan(
    ctx: ActorContext,
    input: {
      contractId: string;
      fileName: string;
      kind?: ErpContractAttachment['kind'];
      url?: string;
      storagePath?: string;
    }
  ): Promise<ErpContract> {
    const effective = assertAuthorized(ctx, 'create_contract', 8);
    const cleanName = input.fileName.trim();
    if (!cleanName) throw new ValidationError('Изберете файл за прикачване.');
    return this.runOriginTx(ctx, async (tx) => {
      const con = await tx.get<ErpContract>('erp_contracts', input.contractId);
      if (!con) throw new NotFoundError('Договорът не е намерен.');
      const ts = nowIso();
      const attKind = input.kind || 'signed_contract';
      const nextAtts: ErpContractAttachment[] = [
        ...(con.attachments || []),
        {
          name: cleanName,
          kind: attKind,
          uploadedAt: ts,
          uploadedBy: ctx.actorName,
          url: input.url?.trim() || undefined,
          storagePath: input.storagePath?.trim() || undefined,
        },
      ];
      const updated: ErpContract = {
        ...con,
        signedScanName: attKind === 'signed_contract' ? cleanName : con.signedScanName || cleanName,
        signedScanUrl:
          attKind === 'signed_contract'
            ? input.url?.trim() || con.signedScanUrl
            : con.signedScanUrl || input.url?.trim() || undefined,
        signedScanStoragePath:
          attKind === 'signed_contract'
            ? input.storagePath?.trim() || con.signedScanStoragePath
            : con.signedScanStoragePath || input.storagePath?.trim() || undefined,
        signedScanUploadedAt: attKind === 'signed_contract' ? ts : con.signedScanUploadedAt || ts,
        signedScanUploadedBy: attKind === 'signed_contract' ? ctx.actorName : con.signedScanUploadedBy || ctx.actorName,
        attachments: nextAtts,
      };
      tx.set('erp_contracts', updated.id, updated);
      this.pushAudit(tx, ctx, effective, {
        action: 'ATTACH_CONTRACT_SCAN',
        module: 8,
        entityType: 'contract',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: con.signedScanName || 'без скан',
        afterSummary: `прикачен ${attKind}: ${cleanName}`,
      });
      return updated;
    });
  }

  async convertOfferToFrameworkContract(
    ctx: ActorContext,
    input: {
      offerId: string;
      startDate?: string;
      endDate?: string;
      retroBonusPct?: number;
      signedScanName?: string;
    }
  ): Promise<ErpContract> {
    const effective = assertAuthorized(ctx, 'create_contract', 8);
    return this.runOriginTx(ctx, async (tx) => {
      const off = await tx.get<ErpOffer>('erp_offers', input.offerId);
      if (!off) throw new NotFoundError('Офертата не е намерена.');
      const sup = await tx.get<ErpSupplier>('erp_suppliers', off.supplierId);
      const ts = nowIso();
      const code = await this.nextDocCode(tx, 'РД');

      const items: ErpContractFrameworkItem[] =
        off.items && off.items.length > 0
          ? off.items
              .filter((it) => it.materialId && it.offeredUnitPriceEur > 0)
              .map((it) => ({
                materialId: it.materialId!,
                materialCode: it.materialCode,
                materialName: it.materialName,
                unit: it.unit,
                unitPriceEur: round2(it.offeredUnitPriceEur),
                quantity: it.quantity,
                activeCatalogPriceEur: it.activePriceEur,
                note: it.note,
              }))
          : [
              {
                materialId: off.materialId,
                unitPriceEur: round2(off.unitPriceEur),
              },
            ];

      const totalVal =
        off.totalOfferedEur && off.totalOfferedEur > 0
          ? round2(off.totalOfferedEur)
          : round2(
              items.reduce((s, i) => s + i.unitPriceEur * (i.quantity || 10), 0) ||
                off.unitPriceEur * 10
            );

      const scanName = input.signedScanName?.trim() || off.attachmentName || undefined;
      const scanUrl = off.attachmentUrl || undefined;
      const scanStoragePath = off.attachmentStoragePath || undefined;
      const contract: ErpContract = {
        id: uid('CON'),
        code,
        kind: 'supplier_framework',
        title: off.title || `Рамков договор по оферта ${off.code} (${sup?.name || off.supplierId})`,
        partnerId: off.supplierId,
        partnerName: sup?.name || off.supplierId,
        siteId: off.siteId || 'SITE-AV01',
        totalValueEur: totalVal,
        advancePaidEur: 0,
        advanceRecoveredEur: 0,
        retentionPct: 0,
        retroBonusPct: input.retroBonusPct ?? sup?.retroBonusPct ?? 0,
        paymentTermsDays: sup?.paymentTermsDays ?? 30,
        responsiblePerson: ctx.actorName,
        sourceOfferId: off.id,
        signedScanName: scanName,
        signedScanUrl: scanUrl,
        signedScanStoragePath: scanStoragePath,
        signedScanUploadedAt: scanName ? ts : undefined,
        signedScanUploadedBy: scanName ? ctx.actorName : undefined,
        attachments: scanName
          ? [
              {
                name: scanName,
                kind: 'signed_contract',
                uploadedAt: ts,
                uploadedBy: ctx.actorName,
                url: scanUrl,
                storagePath: scanStoragePath,
              },
            ]
          : undefined,
        items,
        startDate: input.startDate || ts.slice(0, 10),
        endDate: input.endDate || off.validUntil || `${new Date().getFullYear() + 1}-12-31`,
        zudActs: { act7: false, act12: false, act14: false, act15: false },
        status: 'active',
      };
      tx.set('erp_contracts', contract.id, contract);
      tx.set('erp_offers', off.id, { ...off, status: 'selected' });

      this.pushAudit(tx, ctx, effective, {
        action: 'CONVERT_OFFER_TO_CONTRACT',
        module: 8,
        entityType: 'contract',
        entityId: contract.id,
        entityLabel: `${contract.code} ← ${off.code}`,
        siteId: contract.siteId,
        beforeSummary: `оферта ${off.code}`,
        afterSummary: `рамков договор ${contract.code}, ${items.length} поз., ${totalVal} EUR`,
      });
      return contract;
    });
  }

  async createAct19(
    ctx: ActorContext,
    input: {
      subcontractorId: string;
      contractId: string;
      siteId: string;
      stageId?: string;
      period: string;
      items?: ErpAct19LineItem[];
      attachmentName?: string;
      notes?: string;
      grossAmountEur: number;
      materialsDeductedEur: number;
      advanceRecoveryEur: number;
      stageCompletedNonBlocking: boolean;
      zudReady: boolean;
      /** Ръчно прихващане (неустойка), когато не са подадени конкретни щети */
      backchargesDeductedEur?: number;
      /** Одобрени/активни щети и неустойки на подизпълнителя, които се удържат от този Акт 19 */
      deductedClaimIds?: string[];
    }
  ): Promise<ErpAct19> {
    const effective = assertAuthorized(ctx, 'create_act19', 8);
    const itemsSum =
      input.items && input.items.length > 0
        ? round2(input.items.reduce((s, r) => s + round2(Number(r.qty) * Number(r.unitPriceEur)), 0))
        : 0;
    const computedGross = itemsSum > 0 ? itemsSum : round2(Number(input.grossAmountEur || 0));
    if (computedGross <= 0) {
      throw new ValidationError('Брутната сума по Акт 19 трябва да е > 0.');
    }

    const existingActs = await this.repo.listAll<ErpAct19>('erp_act19');

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      this.assertPeriodOpen(await this.loadSettings(tx), ctx.clientCapturedAt, 'Акт 19');
      const sub = await tx.get<ErpSubcontractor>('erp_subcontractors', input.subcontractorId);
      const contract = await tx.get<ErpContract>('erp_contracts', input.contractId);
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!sub || !contract || !site) {
        throw new NotFoundError('Подизпълнител, договор или обект не са намерени.');
      }

      const previouslyActed = existingActs
        .filter((a) => a.contractId === contract.id)
        .reduce((s, a) => s + a.grossAmountEur, 0);
      const remainingBefore = round2(contract.totalValueEur - previouslyActed);
      const exceedsLimit = computedGross > remainingBefore;

      const retention = round2((computedGross * contract.retentionPct) / 100);

      // Прихващания (backcharges): щети / неустойки на същия подизпълнител, неудържани досега
      const claimIds = Array.from(new Set((input.deductedClaimIds || []).filter(Boolean)));
      let backcharges = 0;
      for (const cid of claimIds) {
        const clm = await tx.get<ErpClaim>('erp_claims', cid);
        if (!clm) throw new NotFoundError(`Прихващането ${cid} не е намерено.`);
        if (clm.subcontractorId !== sub.id) {
          throw new ValidationError(`Щетата ${clm.code} не е към подизпълнител ${sub.name}.`);
        }
        if (clm.deductedInAct19Id) {
          throw new ValidationError(
            `Щетата/неустойката ${clm.code} вече е удържана в друг Акт 19 и не може да бъде удържана повторно.`
          );
        }
        if (clm.status === 'rejected' || clm.status === 'resolved') {
          throw new ValidationError(`Щетата ${clm.code} не е активна (статус: ${clm.status}).`);
        }
        const reservedInOtherAct = existingActs.find(
          (a) => a.status !== 'rejected' && (a.deductedClaimIds || []).includes(cid)
        );
        if (reservedInOtherAct) {
          throw new ValidationError(
            `Щетата ${clm.code} вече е включена за удържане в ${reservedInOtherAct.code}.`
          );
        }
        backcharges = round2(backcharges + Number(clm.amountEur || 0));
      }
      if (claimIds.length === 0) {
        backcharges = round2(Math.max(0, Number(input.backchargesDeductedEur || 0)));
      }

      const net = round2(
        Math.max(
          0,
          computedGross -
            Number(input.materialsDeductedEur || 0) -
            Number(input.advanceRecoveryEur || 0) -
            retention -
            backcharges
        )
      );

      const code = await this.nextDocCode(tx, 'А19');
      const act: ErpAct19 = {
        id: uid('A19'),
        code,
        subcontractorId: sub.id,
        contractId: contract.id,
        siteId: site.id,
        stageId: input.stageId,
        period: input.period.trim() || 'Ноември 2026',
        items: input.items && input.items.length > 0 ? input.items : undefined,
        attachmentName: input.attachmentName?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        grossAmountEur: computedGross,
        materialsDeductedEur: round2(Number(input.materialsDeductedEur || 0)),
        advanceRecoveryEur: round2(Number(input.advanceRecoveryEur || 0)),
        retentionAmountEur: retention,
        netPayableEur: net,
        backchargesDeductedEur: backcharges > 0 ? backcharges : undefined,
        deductedClaimIds: claimIds.length > 0 ? claimIds : undefined,
        contractRemainingBeforeEur: remainingBefore,
        exceedsContractLimit: exceedsLimit,
        stageCompletedNonBlocking: input.stageCompletedNonBlocking,
        zudReady: input.zudReady,
        status: exceedsLimit ? 'checking' : 'for_approval',
        createdAt: nowIso(),
      };
      tx.set('erp_act19', act.id, act);

      if (exceedsLimit) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Акт 19 ${act.code} надвишава лимита по договор ${contract.code}`,
          desc: `Остатък по договор € ${remainingBefore}, актувано € ${act.grossAmountEur}`,
          module: 8,
          siteId: site.id,
          entityType: 'act19',
          entityId: act.id,
        });
      } else {
        this.pushNotification(tx, {
          icon: 'doc',
          tone: 'amber',
          title: `Акт 19 · ${act.code} е готов за одобрение`,
          desc: `${site.name.split('·')[0].trim()} · ${sub.name} · нето за плащане € ${act.netPayableEur.toLocaleString('bg-BG')}`,
          module: 8,
          siteId: site.id,
          entityType: 'act19',
          entityId: act.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_ACT19',
        module: 8,
        entityType: 'act19',
        entityId: act.id,
        entityLabel: `${act.code} · ${sub.name}`,
        siteId: site.id,
        beforeSummary: `contractRemaining=${remainingBefore}`,
        afterSummary: `gross=${act.grossAmountEur}, net=${act.netPayableEur}, retention=${act.retentionAmountEur}`,
      });

      return act;
    });
  }

  async approveAct19(ctx: ActorContext, act19Id: string, note?: string): Promise<ErpAct19> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_act19', 8, undefined, settingsSnapshot);
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');
    return this.runOriginTx(ctx, async (tx) => {
      const act = await tx.get<ErpAct19>('erp_act19', act19Id);
      if (!act) throw new NotFoundError('Акт 19 не е намерен.');
      if (act.status === 'approved' || act.status === 'paid') {
        throw new ValidationError('Акт 19 вече е одобрен и не може да бъде одобрен повторно.');
      }
      const actSettings = await this.loadSettings(tx);
      this.assertPeriodOpen(actSettings, ctx.clientCapturedAt, `Одобрението на Акт 19 ${act.code}`);
      if (act.exceedsContractLimit) {
        throw new ValidationError('Акт 19 надвишава лимита по договора — изисква анекс преди одобрение.');
      }
      if (!act.zudReady) {
        throw new ValidationError('Акт 19 не може да бъде одобрен без завършена ЗУД документация (8.3/8.7).');
      }

      const sub = await tx.get<ErpSubcontractor>('erp_subcontractors', act.subcontractorId);
      const contract = await tx.get<ErpContract>('erp_contracts', act.contractId);
      const site = await tx.get<ErpSite>('erp_sites', act.siteId);
      const ts = nowIso();
      const todayIso = ts.slice(0, 10);

      // Валидност на регистрацията в КСБ на подизпълнителя
      const ksbExpired = Boolean(sub?.ksbValidUntil && sub.ksbValidUntil.slice(0, 10) < todayIso);
      if (ksbExpired) {
        const hardMode = site?.limitMode === 'hard' || actSettings.defaultLimitMode === 'hard';
        const ksbMsg = `Регистрацията по КСБ на ${sub!.name} (${sub!.ksbRegistrationNo || 'без №'}) е изтекла на ${sub!.ksbValidUntil}.`;
        if (hardMode) {
          throw new ValidationError(
            `Блокирано одобрение на Акт 19 ${act.code}: ${ksbMsg} Подновете регистрацията преди одобрение.`
          );
        }
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Изтекла КСБ регистрация при одобрение на ${act.code}`,
          desc: `${ksbMsg} Актът е одобрен в мек режим — изисква проверка от ОКД.`,
          module: 8,
          siteId: act.siteId,
          entityType: 'subcontractor',
          entityId: sub!.id,
          severity: 'critical',
          ownerRole: 'okd',
        });
      }

      // Себестойност = призната стойност на СМР без дублиране на издадените от нас материали.
      // Авансът и гаранционната удръжка са паричен поток и НЕ намаляват себестойността.
      const costToBookEur = round2(Math.max(0, act.grossAmountEur - act.materialsDeductedEur));

      const updated: ErpAct19 = {
        ...act,
        status: 'approved',
        approvedBy: ctx.actorName,
        approvedAt: ts,
        costBookedEur: costToBookEur,
        notes: note?.trim() ? `${act.notes ? `${act.notes} | ` : ''}${note.trim()}` : act.notes,
      };
      tx.set('erp_act19', updated.id, updated);

      if (sub) {
        tx.set('erp_subcontractors', sub.id, {
          ...sub,
          totalActedEur: round2(sub.totalActedEur + act.grossAmountEur),
          retentionHeldEur: round2(sub.retentionHeldEur + act.retentionAmountEur),
        });
      }
      if (contract) {
        tx.set('erp_contracts', contract.id, {
          ...contract,
          advanceRecoveredEur: round2(contract.advanceRecoveredEur + act.advanceRecoveryEur),
        });
      }
      if (site) {
        tx.set('erp_sites', site.id, {
          ...site,
          spentEur: round2(site.spentEur + costToBookEur),
        });
      }

      // Удържаните щети/неустойки се маркират като приключени в този акт (без повторно удържане)
      for (const cid of act.deductedClaimIds || []) {
        const clm = await tx.get<ErpClaim>('erp_claims', cid);
        if (!clm) continue;
        if (clm.deductedInAct19Id && clm.deductedInAct19Id !== updated.id) {
          throw new ValidationError(
            `Щетата ${clm.code} вече е удържана в друг Акт 19 — коригирайте ${act.code} преди одобрение.`
          );
        }
        tx.set('erp_claims', clm.id, {
          ...clm,
          deductedInAct19Id: updated.id,
          status: 'resolved',
          resolutionType: 'deduction',
          resolutionDocCode: updated.code,
          resolvedBy: ctx.actorName,
          resolvedAt: ts,
        });
      }

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'act19',
        entityId: updated.id,
        docCode: updated.code,
        siteId: updated.siteId,
        resolutionNote: `Одобрен Протокол Акт 19 (${updated.code}) — нето €${updated.netPayableEur.toLocaleString('bg-BG')}${note?.trim() ? ` | ${note.trim()}` : ''}`,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'APPROVE_ACT19',
        module: 8,
        entityType: 'act19',
        entityId: act.id,
        entityLabel: act.code,
        siteId: act.siteId,
        beforeSummary: `status=${act.status}`,
        afterSummary: `status=approved, net=${act.netPayableEur} EUR`,
      });

      return updated;
    });
  }

  /**
   * Отбелязва одобрен Акт 19 като платен (банков превод към подизпълнителя).
   */
  async markAct19Paid(
    ctx: ActorContext,
    input: { act19Id: string; bankRef: string; paidAt?: string }
  ): Promise<ErpAct19> {
    const settingsSnapshot = await this.repo.getSettings();
    let effective: RoleId;
    try {
      effective = assertAuthorized(ctx, 'reconcile_bank', undefined, undefined, settingsSnapshot);
    } catch {
      effective = assertAuthorized(
        ctx,
        'approve_act19',
        undefined,
        'Недостатъчни права за плащане по Акт 19 (изисква банково разплащане или одобрение на Акт 19).',
        settingsSnapshot
      );
    }
    if (!(input.bankRef || '').trim()) {
      throw new ValidationError('Посочете банкова референция на плащането по Акт 19.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const act = await tx.get<ErpAct19>('erp_act19', input.act19Id);
      if (!act) throw new NotFoundError('Акт 19 не е намерен.');
      this.assertPeriodOpen(settings, input.paidAt || ctx.clientCapturedAt, `Плащането по Акт 19 ${act.code}`);
      if (act.status === 'paid') {
        throw new ValidationError(`Акт 19 ${act.code} вече е платен (${act.bankBatchRef || '—'}).`);
      }
      if (act.status !== 'approved') {
        throw new ValidationError(`Само одобрен Акт 19 може да бъде платен (текущ статус: ${act.status}).`);
      }
      const paidAt = (input.paidAt || nowIso()).slice(0, 10);
      const updated: ErpAct19 = {
        ...act,
        status: 'paid',
        bankBatchRef: input.bankRef.trim(),
        paidAt,
      };
      tx.set('erp_act19', updated.id, updated);
      this.pushNotification(tx, {
        icon: 'check',
        tone: 'blue',
        title: `Платен Акт 19 ${act.code}`,
        desc: `Банкова референция ${updated.bankBatchRef} · €${act.netPayableEur}`,
        module: 8,
        siteId: act.siteId,
        entityType: 'act19',
        entityId: act.id,
      });
      this.pushAudit(tx, ctx, effective, {
        action: 'PAY_ACT19',
        module: 8,
        entityType: 'act19',
        entityId: act.id,
        entityLabel: act.code,
        siteId: act.siteId,
        beforeSummary: 'status=approved',
        afterSummary: `status=paid, bankRef=${updated.bankBatchRef}, paidAt=${paidAt}, net=${act.netPayableEur} EUR`,
      });
      return updated;
    });
  }

  /**
   * Освобождаване (частично или пълно) на гаранционна удръжка по одобрен Акт 19.
   */
  async releaseSubcontractorRetention(
    ctx: ActorContext,
    input: { act19Id: string; amountEur: number; referenceDoc?: string; reason: string }
  ): Promise<ErpAct19> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_act19', 8, undefined, settingsSnapshot);
    const amount = round2(Number(input.amountEur || 0));
    if (!(amount > 0)) {
      throw new ValidationError('Сумата за освобождаване на гаранция трябва да е по-голяма от 0.');
    }
    if (!(input.reason || '').trim()) {
      throw new ValidationError('Посочете основание за освобождаване на гаранционната удръжка.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const act = await tx.get<ErpAct19>('erp_act19', input.act19Id);
      if (!act) throw new NotFoundError('Акт 19 не е намерен.');
      if (act.status !== 'approved' && act.status !== 'paid') {
        throw new ValidationError('Гаранция може да се освободи само по одобрен или платен Акт 19.');
      }
      const remainingRetention = round2(act.retentionAmountEur - (act.retentionReleasedEur || 0));
      if (amount > remainingRetention + 0.01) {
        throw new ValidationError(
          `Сумата €${amount} надвишава оставащата задържана гаранция по ${act.code} (€${Math.max(0, remainingRetention)}).`
        );
      }
      const sub = await tx.get<ErpSubcontractor>('erp_subcontractors', act.subcontractorId);
      const ts = nowIso();
      const updated: ErpAct19 = {
        ...act,
        retentionReleasedEur: round2((act.retentionReleasedEur || 0) + amount),
        retentionReleasedAt: ts,
        retentionReleaseRef: input.referenceDoc?.trim() || act.retentionReleaseRef,
      };
      tx.set('erp_act19', updated.id, updated);
      if (sub) {
        tx.set('erp_subcontractors', sub.id, {
          ...sub,
          retentionHeldEur: Math.max(0, round2(sub.retentionHeldEur - amount)),
        });
      }
      this.pushAudit(tx, ctx, effective, {
        action: 'RELEASE_ACT19_RETENTION',
        module: 8,
        entityType: 'act19',
        entityId: act.id,
        entityLabel: act.code,
        siteId: act.siteId,
        beforeSummary: `retentionReleased=${act.retentionReleasedEur || 0}, subHeld=${sub?.retentionHeldEur ?? 'n/a'}`,
        afterSummary: `retentionReleased=${updated.retentionReleasedEur}, released=${amount} EUR, ref=${input.referenceDoc || '-'}`,
        reason: input.reason.trim(),
      });
      return updated;
    });
  }

  async rejectAct19(
    ctx: ActorContext,
    input: { act19Id: string; reason: string }
  ): Promise<ErpAct19> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_act19', 8, undefined, settingsSnapshot);
    const cleanReason = (input.reason || '').trim();
    if (!cleanReason) {
      throw new ValidationError('Задължително е да въведете причина за отхвърляне на Акт 19.');
    }
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');
    return this.runOriginTx(ctx, async (tx) => {
      const act = await tx.get<ErpAct19>('erp_act19', input.act19Id);
      if (!act) throw new NotFoundError('Акт 19 не е намерен.');
      const ts = nowIso();
      const updated: ErpAct19 = {
        ...act,
        status: 'rejected',
        rejectedBy: ctx.actorName,
        rejectedAt: ts,
        rejectedReason: cleanReason,
        notes: `${act.notes ? `${act.notes} | ` : ''}ОТХВЪРЛЕН: ${cleanReason}`,
      };
      tx.set('erp_act19', updated.id, updated);

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'act19',
        entityId: updated.id,
        docCode: updated.code,
        siteId: updated.siteId,
        resolutionNote: `Отхвърлен Протокол Акт 19 (${updated.code}): ${cleanReason}`,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'REJECT_ACT19',
        module: 8,
        entityType: 'act19',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: `status=${act.status}`,
        afterSummary: `status=rejected, note=${cleanReason}`,
      });
      return updated;
    });
  }

  async importAct19Excel(
    ctx: ActorContext,
    input: {
      subcontractorId: string;
      contractId: string;
      siteId: string;
      stageId?: string;
      period: string;
      materialsDeductedEur?: number;
      advanceRecoveryEur?: number;
      zudReady: boolean;
      rows: Array<{ itemName: string; sqmOrQty: number; unitPriceEur: number }>;
    }
  ): Promise<ErpAct19> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'create_act19', 8, undefined, settingsSnapshot);
    if (!input.rows.length) {
      throw new ValidationError('Excel таблицата за Акт 19 не съдържа редове.');
    }

    const grossAmountEur = round2(
      input.rows.reduce((s, r) => s + Number(r.sqmOrQty || 0) * Number(r.unitPriceEur || 0), 0)
    );
    const sqmActed = round2(input.rows.reduce((s, r) => s + Number(r.sqmOrQty || 0), 0));

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const sub = await tx.get<ErpSubcontractor>('erp_subcontractors', input.subcontractorId);
      const contract = await tx.get<ErpContract>('erp_contracts', input.contractId);
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!sub || !contract || !site) {
        throw new NotFoundError('Подизпълнителят, договорът или обектът липсват.');
      }

      const stageRzpTotalSqm = site.rzpSqm || 10000;
      const rzpUnitPct = round2(Math.min(100, (sqmActed / stageRzpTotalSqm) * 100));
      if (sqmActed > stageRzpTotalSqm) {
        throw new ValidationError(
          `Блокиран Акт 19 (8.3): Актуваното количество (${sqmActed} м²) надвишава общата РЗП (${stageRzpTotalSqm} м²).`
        );
      }

      const allActs = await this.repo.listAll<ErpAct19>('erp_act19');
      const alreadyActed = allActs
        .filter((a) => a.contractId === contract.id && a.status !== 'checking')
        .reduce((s, a) => s + a.grossAmountEur, 0);
      const remainingBefore = round2(contract.totalValueEur - alreadyActed);
      const exceedsLimit = grossAmountEur > remainingBefore;
      const retention = round2((grossAmountEur * contract.retentionPct) / 100);
      const matDeduct = round2(Number(input.materialsDeductedEur || 0));
      const advRec = round2(Number(input.advanceRecoveryEur || 0));
      const net = round2(Math.max(0, grossAmountEur - matDeduct - advRec - retention));

      const code = await this.nextDocCode(tx, 'А19-XLS');
      const act: ErpAct19 = {
        id: uid('A19'),
        code,
        subcontractorId: sub.id,
        contractId: contract.id,
        siteId: site.id,
        stageId: input.stageId,
        period: input.period.trim() || 'Ноември 2026',
        grossAmountEur,
        materialsDeductedEur: matDeduct,
        advanceRecoveryEur: advRec,
        retentionAmountEur: retention,
        netPayableEur: net,
        contractRemainingBeforeEur: remainingBefore,
        exceedsContractLimit: exceedsLimit,
        stageCompletedNonBlocking: false,
        zudReady: input.zudReady,
        rzpUnitPct,
        sqmActed,
        stageRzpTotalSqm,
        importedFromExcel: true,
        status: exceedsLimit ? 'checking' : 'for_approval',
        createdAt: nowIso(),
      };
      tx.set('erp_act19', act.id, act);

      if (exceedsLimit) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `Акт 19 ${act.code} надвишава лимита по договор ${contract.code}`,
          desc: `Остатък по договор € ${remainingBefore}, актувано € ${act.grossAmountEur}`,
          module: 8,
          siteId: site.id,
          entityType: 'act19',
          entityId: act.id,
        });
      } else {
        this.pushNotification(tx, {
          icon: 'doc',
          tone: 'amber',
          title: `Акт 19 · ${act.code} е готов за одобрение`,
          desc: `${site.name.split('·')[0].trim()} · ${sub.name} · нето за плащане € ${act.netPayableEur.toLocaleString('bg-BG')}`,
          module: 8,
          siteId: site.id,
          entityType: 'act19',
          entityId: act.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'IMPORT_ACT19_EXCEL',
        module: 8,
        entityType: 'act19',
        entityId: act.id,
        entityLabel: `${act.code} · ${input.rows.length} поз.`,
        siteId: site.id,
        beforeSummary: `Excel rows=${input.rows.length}, contractRemaining=${remainingBefore}`,
        afterSummary: `gross=${grossAmountEur} EUR, rzpPct=${rzpUnitPct}%, zud=${input.zudReady}`,
      });
      return act;
    });
  }

  async createReworkOrClaim(
    ctx: ActorContext,
    input: {
      kind: 'supplier_claim' | 'brigade_damage' | 'unforeseen_smr';
      siteId: string;
      levelLabel?: string;
      subcontractorId?: string;
      brigadeId?: string;
      amountEur: number;
      reason: string;
      photoAttachmentName?: string;
      photoNames?: string[];
      photoUrls?: string[];
      photoStoragePaths?: string[];
      items?: DocumentLineItem[];
      holdPayment?: boolean;
    }
  ): Promise<ErpClaim> {
    const actionKind =
      input.kind === 'supplier_claim' ? 'create_claim' : 'create_rework_damage';
    const effective = assertAuthorized(ctx, actionKind, 8);
    const validItems = (input.items || []).filter(
      (it) => Number(it.qtyClaimed ?? it.qtyRequested ?? 0) > 0 && Number(it.unitPriceEur) > 0
    );
    const itemsSum =
      validItems.length > 0
        ? round2(
            validItems.reduce(
              (s, it) =>
                s + round2(Number(it.qtyClaimed ?? it.qtyRequested ?? 0) * Number(it.unitPriceEur)),
              0
            )
          )
        : 0;
    const finalAmount = itemsSum > 0 ? itemsSum : round2(Number(input.amountEur || 0));
    if (!input.reason.trim() || finalAmount <= 0) {
      throw new ValidationError('Основанието и стойността > 0 са задължителни.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const claimPrefix: DocCodePrefix =
        input.kind === 'brigade_damage'
          ? 'ЩТ'
          : input.kind === 'unforeseen_smr'
            ? 'НСМР'
            : 'РК';
      const code = await this.nextDocCode(tx, claimPrefix);
      const allPhotos =
        input.photoNames && input.photoNames.length > 0
          ? input.photoNames
          : input.photoAttachmentName?.trim()
            ? [input.photoAttachmentName.trim()]
            : [];
      const claim: ErpClaim = {
        id: uid('CLM'),
        code,
        kind: input.kind,
        siteId: input.siteId,
        levelLabel: input.levelLabel?.trim() || undefined,
        subcontractorId: input.subcontractorId,
        brigadeId: input.brigadeId,
        items: validItems.length > 0 ? validItems : undefined,
        materialId: validItems[0]?.materialId || undefined,
        qty:
          validItems.length > 0
            ? round2(validItems.reduce((s, it) => s + Number(it.qtyClaimed ?? it.qtyRequested ?? 0), 0))
            : undefined,
        amountEur: finalAmount,
        reason: input.reason.trim(),
        photoAttachmentName: allPhotos[0] || undefined,
        photoNames: allPhotos.length > 0 ? allPhotos : undefined,
        photoUrls: input.photoUrls && input.photoUrls.length > 0 ? input.photoUrls : undefined,
        photoStoragePaths:
          input.photoStoragePaths && input.photoStoragePaths.length > 0
            ? input.photoStoragePaths
            : undefined,
        holdPayment: input.holdPayment ?? true,
        status: 'pending',
        createdBy: ctx.actorName,
        createdByRole: effective,
        createdAt: nowIso(),
      };
      tx.set('erp_claims', claim.id, claim);

      this.pushNotification(tx, {
        icon: 'alert',
        tone: 'amber',
        title: `Нов сигнал ${claim.code}`,
        desc: `${claim.reason} (€ ${claim.amountEur})`,
        module: 8,
        siteId: claim.siteId,
        entityType: 'claim',
        entityId: claim.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_CLAIM_OR_DAMAGE',
        module: 8,
        entityType: 'claim',
        entityId: claim.id,
        entityLabel: claim.code,
        siteId: claim.siteId,
        beforeSummary: 'нов запис',
        afterSummary: `kind=${claim.kind}, amount=${claim.amountEur} EUR`,
      });
      return claim;
    });
  }

  /**
   * ФАЗА 4: Професионален многоредов протокол за Рекламация или Брак / Фира.
   * - Режим `'claim'`: общата сума в EUR се изчислява строго от редовете (`qtyClaimed * unitPriceEur`),
   *   задължителен контрагент, снимки при повреда и опция за задържане на плащане по фактура.
   * - Режим `'scrap'`: отписва атомарно наличността от избрания склад за всеки ред и създава
   *   1 протокол `БРК-...` с `items[]` + движения `scrap` по ред.
   */
  async createMultiLineClaimOrScrap(
    ctx: ActorContext,
    input: {
      subMode: 'claim' | 'scrap';
      siteId: string;
      // Claim mode fields
      kind?: 'supplier_claim' | 'brigade_damage' | 'unforeseen_smr';
      supplierId?: string;
      subcontractorId?: string;
      deliveryId?: string;
      orderId?: string;
      invoiceId?: string;
      resolutionType?: 'replacement' | 'credit_note' | 'deduction';
      holdPayment?: boolean;
      // Scrap mode fields
      warehouseId?: string;
      brigadeId?: string;
      scrapCause?: ScrapCause;
      // Common fields
      reason: string;
      photoNames?: string[];
      items: Array<{
        materialId: string;
        qtyDelivered?: number;
        qtyClaimed: number;
        discrepancyType?: ClaimDiscrepancyType;
        unitPriceEur?: number;
        note?: string;
      }>;
    }
  ): Promise<{ claim: ErpClaim; movements: ErpStockMovement[] }> {
    const actionKind: ActionKind =
      input.subMode === 'scrap'
        ? 'scrap_material'
        : input.kind === 'supplier_claim' || !input.kind
          ? 'create_claim'
          : 'create_rework_damage';
    const requiredModule: ModuleNumber =
      input.subMode === 'scrap' || input.kind === 'supplier_claim' || !input.kind ? 1 : 8;
    const effective = assertAuthorized(ctx, actionKind, requiredModule);

    const validItems = (input.items || []).filter((it) => Number(it.qtyClaimed) > 0 && it.materialId);
    if (validItems.length === 0) {
      throw new ValidationError('Добавете поне един артикул с количество > 0.');
    }

    if (input.subMode === 'claim') {
      if (!input.supplierId && !input.subcontractorId && !input.brigadeId) {
        throw new ValidationError('Изберете контрагент (Доставчик или Подизпълнител) за рекламацията.');
      }
      const hasPhysicalDamage = validItems.some(
        (it) => it.discrepancyType === 'damaged_packaging' || it.discrepancyType === 'defective_material'
      );
      if (hasPhysicalDamage && (!input.photoNames || input.photoNames.length === 0)) {
        throw new ValidationError('При повредена опаковка или некачествен материал е задължителна поне 1 снимка.');
      }
    } else {
      if (!input.warehouseId) {
        throw new ValidationError('Изберете склад за отписване на брака.');
      }
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const uniqueMatIds = Array.from(new Set(validItems.map((i) => i.materialId)));
      const matMap = new Map<string, ErpMaterial>();
      for (const mId of uniqueMatIds) {
        const m = await tx.get<ErpMaterial>('erp_materials', mId);
        if (!m) throw new NotFoundError(`Артикул ${mId} не е намерен в каталога.`);
        matMap.set(mId, m);
      }

      const ts = nowIso();
      const createdMovements: ErpStockMovement[] = [];

      if (input.subMode === 'scrap') {
        const wh = await tx.get<ErpWarehouse>('erp_warehouses', input.warehouseId!);
        if (!wh) throw new NotFoundError('Складът не е намерен.');

        const balMap = new Map<string, ErpInventoryBalance | null>();
        for (const mId of uniqueMatIds) {
          balMap.set(mId, await tx.get<ErpInventoryBalance>('erp_inventory', `${wh.id}__${mId}`));
        }

        const neededByMat = new Map<string, number>();
        for (const it of validItems) {
          neededByMat.set(
            it.materialId,
            round2((neededByMat.get(it.materialId) || 0) + Number(it.qtyClaimed))
          );
        }
        for (const [mId, neededQty] of neededByMat.entries()) {
          const curQty = balMap.get(mId)?.qty || 0;
          if (round2(curQty - neededQty) < 0) {
            const mat = matMap.get(mId)!;
            throw new InsufficientStockError(
              `Недостатъчна наличност в ${wh.name} за бракуване на ${mat.name} (налични ${curQty} ${mat.unit}, заявени ${neededQty} ${mat.unit}).`
            );
          }
        }

        const code = await this.nextDocCode(tx, 'БРК');
        const causeLabel =
          input.scrapCause === 'storage_damage'
            ? 'Повреда при съхранение'
            : input.scrapCause === 'brigade_fault'
              ? 'Вина на бригада'
              : 'Технологичен брак';
        const reasonClean = input.reason.trim() || `${causeLabel} (${code})`;

        const runningQty = new Map<string, number>();
        for (const mId of uniqueMatIds) runningQty.set(mId, balMap.get(mId)?.qty || 0);

        const docItems: DocumentLineItem[] = [];
        let totalAmountEur = 0;

        for (let idx = 0; idx < validItems.length; idx += 1) {
          const raw = validItems[idx];
          const mat = matMap.get(raw.materialId)!;
          const qty = round2(Number(raw.qtyClaimed));
          const unitPrice = round2(
            raw.unitPriceEur !== undefined && raw.unitPriceEur >= 0
              ? Number(raw.unitPriceEur)
              : mat.unitPriceEur
          );
          const lineTotal = round2(qty * unitPrice);
          totalAmountEur = round2(totalAmountEur + lineTotal);

          const nextBal = round2((runningQty.get(mat.id) || 0) - qty);
          runningQty.set(mat.id, nextBal);

          const mov: ErpStockMovement = {
            id: uid('MOV'),
            type: 'scrap',
            materialId: mat.id,
            warehouseId: wh.id,
            siteId: input.siteId || wh.siteId,
            brigadeId: input.brigadeId || undefined,
            qtyDelta: -qty,
            balanceAfter: nextBal,
            unit: mat.unit,
            unitCostEur: unitPrice,
            totalCostEur: lineTotal,
            referenceDoc: code,
            reason: raw.note?.trim() ? `${reasonClean} · ${raw.note.trim()}` : reasonClean,
            actorName: ctx.actorName,
            actorRole: effective,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', mov.id, mov);
          createdMovements.push(mov);

          docItems.push({
            lineId: `LN-${idx + 1}`,
            materialId: mat.id,
            code: mat.code,
            materialName: mat.name,
            unit: mat.unit,
            qtyClaimed: qty,
            qtyIssued: qty,
            unitPriceEur: unitPrice,
            lineTotalEur: lineTotal,
            lineStatus: 'claim_flagged',
            note: raw.note?.trim() || undefined,
          });
        }

        for (const mId of uniqueMatIds) {
          const mat = matMap.get(mId)!;
          tx.set('erp_inventory', `${wh.id}__${mId}`, {
            id: `${wh.id}__${mId}`,
            warehouseId: wh.id,
            materialId: mId,
            qty: runningQty.get(mId) || 0,
            reservedQty: balMap.get(mId)?.reservedQty || 0,
            unit: mat.unit,
            lastMovementAt: ts,
          });
        }

        const firstLine = docItems[0];
        const claim: ErpClaim = {
          id: uid('CLM'),
          code,
          kind: 'brigade_damage',
          subMode: 'scrap',
          scrapCause: input.scrapCause || 'technological',
          siteId: input.siteId,
          warehouseId: wh.id,
          brigadeId: input.brigadeId || undefined,
          materialId: firstLine.materialId,
          qty: firstLine.qtyClaimed,
          items: docItems,
          movementIds: createdMovements.map((m) => m.id),
          amountEur: totalAmountEur,
          reason: reasonClean,
          photoNames: input.photoNames || [],
          photoAttachmentName: input.photoNames?.[0],
          holdPayment: false,
          status: 'approved',
          createdBy: ctx.actorName,
          createdByRole: effective,
          resolvedBy: ctx.actorName,
          resolvedAt: ts,
          createdAt: ts,
        };
        tx.set('erp_claims', claim.id, claim);

        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Протокол за брак ${claim.code} (${docItems.length} поз.)`,
          desc: `${reasonClean} · €${totalAmountEur.toLocaleString('bg-BG')}`,
          module: 1,
          siteId: claim.siteId,
          entityType: 'claim',
          entityId: claim.id,
        });

        this.pushAudit(tx, ctx, effective, {
          action: 'SCRAP_MATERIAL',
          module: 1,
          entityType: 'claim',
          entityId: claim.id,
          entityLabel: `${claim.code} (${docItems.length} поз.)`,
          siteId: claim.siteId,
          beforeSummary: `warehouse=${wh.code}`,
          afterSummary: `lines=${docItems.length}, scrapCost=€${totalAmountEur}`,
        });

        return { claim, movements: createdMovements };
      }

      // MODE 1: Multi-Line Claim to Supplier / Subcontractor
      const linkedInvoice =
        input.holdPayment && input.invoiceId
          ? await tx.get<ErpInvoice>('erp_invoices', input.invoiceId)
          : null;

      const resolvedKind =
        input.kind ||
        (input.supplierId ? 'supplier_claim' : 'brigade_damage');
      const claimPrefix: DocCodePrefix =
        resolvedKind === 'brigade_damage'
          ? 'ЩТ'
          : resolvedKind === 'unforeseen_smr'
            ? 'НСМР'
            : 'РК';
      const code = await this.nextDocCode(tx, claimPrefix);

      const docItems: DocumentLineItem[] = [];
      let totalAmountEur = 0;

      for (let idx = 0; idx < validItems.length; idx += 1) {
        const raw = validItems[idx];
        const mat = matMap.get(raw.materialId)!;
        const qtyClaimed = round2(Number(raw.qtyClaimed));
        const unitPrice = round2(
          raw.unitPriceEur !== undefined && raw.unitPriceEur >= 0
            ? Number(raw.unitPriceEur)
            : mat.unitPriceEur
        );
        const lineTotal = round2(qtyClaimed * unitPrice);
        totalAmountEur = round2(totalAmountEur + lineTotal);

        docItems.push({
          lineId: `LN-${idx + 1}`,
          materialId: mat.id,
          code: mat.code,
          materialName: mat.name,
          unit: mat.unit,
          qtyDelivered: raw.qtyDelivered !== undefined ? round2(Number(raw.qtyDelivered)) : undefined,
          qtyClaimed,
          discrepancyType: raw.discrepancyType || 'shortage',
          unitPriceEur: unitPrice,
          lineTotalEur: lineTotal,
          lineStatus: 'claim_flagged',
          note: raw.note?.trim() || undefined,
        });
      }

      const firstLine = docItems[0];
      const reasonClean =
        input.reason.trim() ||
        `Рекламация по ${docItems.length} позиции (${code})`;
      const claim: ErpClaim = {
        id: uid('CLM'),
        code,
        kind: resolvedKind,
        subMode: 'claim',
        siteId: input.siteId,
        supplierId: input.supplierId || undefined,
        subcontractorId: input.subcontractorId || undefined,
        brigadeId: input.brigadeId || undefined,
        deliveryId: input.deliveryId || undefined,
        orderId: input.orderId || undefined,
        invoiceId: input.invoiceId || undefined,
        materialId: firstLine.materialId,
        qty: firstLine.qtyClaimed,
        items: docItems,
        amountEur: totalAmountEur,
        reason: reasonClean,
        photoNames: input.photoNames || [],
        photoAttachmentName: input.photoNames?.[0],
        resolutionType: input.resolutionType || 'credit_note',
        holdPayment: Boolean(input.holdPayment),
        status: 'pending',
        createdBy: ctx.actorName,
        createdByRole: effective,
        createdAt: ts,
      };
      tx.set('erp_claims', claim.id, claim);

      if (linkedInvoice && input.holdPayment && linkedInvoice.paymentStatus !== 'paid_bank') {
        tx.set('erp_invoices', linkedInvoice.id, {
          ...linkedInvoice,
          paymentStatus: 'blocked_claim',
        });
      }

      this.pushNotification(tx, {
        icon: 'alert',
        tone: 'amber',
        title: `Нова рекламация ${claim.code} (${docItems.length} поз.)`,
        desc: `${claim.reason} · €${claim.amountEur.toLocaleString('bg-BG')}`,
        module: 8,
        siteId: claim.siteId,
        entityType: 'claim',
        entityId: claim.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_CLAIM_OR_DAMAGE',
        module: 8,
        entityType: 'claim',
        entityId: claim.id,
        entityLabel: `${claim.code} (${docItems.length} поз.)`,
        siteId: claim.siteId,
        beforeSummary: 'нов протокол',
        afterSummary: `lines=${docItems.length}, amount=€${claim.amountEur}, holdPayment=${claim.holdPayment}`,
      });

      return { claim, movements: createdMovements };
    });
  }

  async approveClaim(ctx: ActorContext, claimId: string, note?: string): Promise<ErpClaim> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_claim', 1, undefined, settingsSnapshot);
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');
    return this.runOriginTx(ctx, async (tx) => {
      const claim = await tx.get<ErpClaim>('erp_claims', claimId);
      if (!claim) throw new NotFoundError('Рекламацията не е намерена.');
      const updated: ErpClaim = {
        ...claim,
        status: 'approved',
        resolvedBy: ctx.actorName,
        resolvedAt: nowIso(),
      };
      tx.set('erp_claims', updated.id, updated);

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'claim',
        entityId: updated.id,
        docCode: updated.code,
        siteId: updated.siteId,
        resolutionNote: `Одобрена рекламация ${updated.code} (€${updated.amountEur.toLocaleString('bg-BG')})${note?.trim() ? ` | ${note.trim()}` : ''}`,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'APPROVE_CLAIM',
        module: 1,
        entityType: 'claim',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: `status=${claim.status}`,
        afterSummary: `status=approved, resolvedBy=${ctx.actorName}`,
      });
      return updated;
    });
  }

  async rejectClaim(
    ctx: ActorContext,
    input: { claimId: string; reason: string }
  ): Promise<ErpClaim> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_claim', 1, undefined, settingsSnapshot);
    const cleanReason = (input.reason || '').trim();
    if (!cleanReason) {
      throw new ValidationError('Задължително е да въведете причина за отхвърляне на рекламацията.');
    }
    const [allNotifications, allInvoices, allClaims] = await Promise.all([
      this.repo.listAll<ErpNotification>('erp_notifications'),
      this.repo.listAll<ErpInvoice>('erp_invoices'),
      this.repo.listAll<ErpClaim>('erp_claims'),
    ]);
    return this.runOriginTx(ctx, async (tx) => {
      const claim = await tx.get<ErpClaim>('erp_claims', input.claimId);
      if (!claim) throw new NotFoundError('Рекламацията не е намерена.');
      const ts = nowIso();
      const updated: ErpClaim = {
        ...claim,
        holdPayment: false,
        status: 'rejected',
        resolvedBy: ctx.actorName,
        resolvedAt: ts,
        rejectedReason: cleanReason,
      };
      tx.set('erp_claims', updated.id, updated);

      // If linked invoice was held solely due to this claim, release blocked_claim status
      for (const inv of allInvoices) {
        if (inv.id === claim.invoiceId && inv.paymentStatus === 'blocked_claim') {
          const otherHold = allClaims.some(
            (c) =>
              c.id !== claim.id &&
              c.status === 'pending' &&
              c.holdPayment &&
              c.invoiceId === inv.id
          );
          if (!otherHold) {
            tx.set('erp_invoices', inv.id, {
              ...inv,
              paymentStatus: 'pending',
            });
          }
        }
      }

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'claim',
        entityId: updated.id,
        docCode: updated.code,
        siteId: updated.siteId,
        resolutionNote: `Отхвърлена рекламация ${updated.code}: ${cleanReason}`,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'REJECT_CLAIM',
        module: 1,
        entityType: 'claim',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: `status=${claim.status}`,
        afterSummary: `status=rejected, note=${cleanReason}`,
      });
      return updated;
    });
  }

  async rejectInvoice(
    ctx: ActorContext,
    input: { invoiceId: string; reason: string }
  ): Promise<ErpInvoice> {
    const effective = assertAuthorized(ctx, 'approve_invoice', 2);
    const cleanReason = (input.reason || '').trim();
    if (!cleanReason) {
      throw new ValidationError('Задължително е да въведете причина за отхвърляне на фактурата.');
    }
    const allNotifications = await this.repo.listAll<ErpNotification>('erp_notifications');
    return this.runOriginTx(ctx, async (tx) => {
      const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
      if (!inv) throw new NotFoundError('Фактурата не е намерена.');
      if (inv.paymentStatus === 'paid_bank') {
        throw new ValidationError(`Фактура ${inv.number} вече е платена по банка.`);
      }
      const ts = nowIso();
      const updated: ErpInvoice = {
        ...inv,
        approvalStatus: 'rejected',
        rejectedBy: ctx.actorName,
        rejectedAt: ts,
        rejectedReason: cleanReason,
        threeWayMatch: {
          ...inv.threeWayMatch,
          notes: `${inv.threeWayMatch.notes} | ОТХВЪРЛЕНА (${ctx.actorName}): ${cleanReason}`,
        },
      };
      tx.set('erp_invoices', updated.id, updated);

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'invoice',
        entityId: updated.id,
        docCode: updated.number,
        siteId: updated.siteAllocations?.[0]?.siteId,
        resolutionNote: `Отхвърлена фактура ${updated.number}: ${cleanReason}`,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'REJECT_INVOICE',
        module: 2,
        entityType: 'invoice',
        entityId: updated.id,
        entityLabel: updated.number,
        siteId: updated.siteAllocations?.[0]?.siteId,
        beforeSummary: `3way=${inv.threeWayMatch.status}`,
        afterSummary: `approvalStatus=rejected, note=${cleanReason}`,
      });
      return updated;
    });
  }

  async resolveClaimWithDocument(
    ctx: ActorContext,
    input: {
      claimId: string;
      resolutionType: 'replacement' | 'credit_note' | 'deduction';
      resolutionDocCode: string;
      stopSignalRef?: string;
      deadlineDate?: string;
      note?: string;
    }
  ): Promise<ErpClaim> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'approve_claim', 2, undefined, settingsSnapshot);
    if (!input.resolutionDocCode.trim()) {
      throw new ValidationError('Посочете номер на кредитно известие или протокол за замяна (2.5).');
    }

    const [invoices, allNotifications] = await Promise.all([
      this.repo.listAll<ErpInvoice>('erp_invoices'),
      this.repo.listAll<ErpNotification>('erp_notifications'),
    ]);
    return this.runOriginTx(ctx, async (tx) => {
      const claim = await tx.get<ErpClaim>('erp_claims', input.claimId);
      if (!claim) throw new NotFoundError('Рекламацията не е намерена.');

      const updated: ErpClaim = {
        ...claim,
        holdPayment: false,
        stopSignalEmailSent: Boolean(input.stopSignalRef?.trim() || claim.stopSignalEmailSent),
        stopSignalRef: input.stopSignalRef?.trim() || claim.stopSignalRef,
        deadlineDate: input.deadlineDate || claim.deadlineDate,
        resolutionType: input.resolutionType,
        resolutionDocCode: input.resolutionDocCode.trim(),
        status: 'resolved',
        resolvedBy: ctx.actorName,
        resolvedAt: nowIso(),
      };
      tx.set('erp_claims', updated.id, updated);

      await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
        entityType: 'claim',
        entityId: updated.id,
        docCode: updated.code,
        siteId: updated.siteId,
        resolutionNote: `Уредена рекламация ${updated.code} с документ ${updated.resolutionDocCode}`,
      });

      // Unblock linked invoice(s) once supplier claim is closed with credit note or replacement
      for (const inv of invoices) {
        if (
          inv.id === claim.invoiceId ||
          (claim.deliveryId && inv.deliveryId === claim.deliveryId && inv.paymentStatus === 'blocked_claim')
        ) {
          tx.set('erp_invoices', inv.id, {
            ...inv,
            paymentStatus: 'pending',
            threeWayMatch: {
              ...inv.threeWayMatch,
              status: 'matched',
              notes: `${inv.threeWayMatch.notes} | Уредено чрез ${
                input.resolutionType === 'replacement'
                  ? 'замяна на стока'
                  : input.resolutionType === 'credit_note'
                    ? 'кредитно известие'
                    : 'приспадане от плащане'
              } (${updated.resolutionDocCode})`,
            },
          });
          await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
            entityType: 'invoice',
            entityId: inv.id,
            docCode: inv.number,
            siteId: inv.siteAllocations?.[0]?.siteId,
            resolutionNote: `Отключена фактура ${inv.number} след уреждане на рекламация ${updated.code} (${updated.resolutionDocCode})`,
          });
        }
      }

      this.pushNotification(tx, {
        icon: 'check',
        tone: 'blue',
        title: `Уредена рекламация ${updated.code} · Плащането отключено`,
        desc: `Документ ${updated.resolutionDocCode} (${
          input.resolutionType === 'replacement'
            ? 'замяна на стока'
            : input.resolutionType === 'credit_note'
              ? 'кредитно известие'
              : 'приспадане от плащане'
        })${updated.stopSignalRef ? ` · Стоп-писмо ${updated.stopSignalRef}` : ''}.`,
        module: 2,
        siteId: updated.siteId,
        entityType: 'claim',
        entityId: updated.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'RESOLVE_CLAIM_2_5',
        module: 2,
        entityType: 'claim',
        entityId: updated.id,
        entityLabel: `${updated.code} (${updated.resolutionDocCode})`,
        siteId: updated.siteId,
        beforeSummary: `status=${claim.status}, holdPayment=${claim.holdPayment}`,
        afterSummary: `status=resolved, type=${updated.resolutionType}, doc=${updated.resolutionDocCode}`,
      });
      return updated;
    });
  }

  // =========================================================================
  // ADDITIONAL MODULES (Catalog, Suppliers, Offers, Concrete, Rebar, Schedule,
  // VIP, Settings, Inspections, Spec Progress, Archive, Reset)
  // =========================================================================
  async createMaterial(
    ctx: ActorContext,
    input: {
      code?: string;
      name: string;
      itemKind: 'material' | 'dma';
      category: ErpMaterial['category'];
      productGroup?: string;
      unit: string;
      unitPriceEur: number;
      buyerUserId?: string;
      buyerRoleOwner?: string;
      approvedBrands?: string[];
      secondaryUnit?: string;
      conversionFactor?: number;
      consumptionNormPerM2?: number;
      minStockAlert?: number;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpMaterial> {
    const effective = assertAuthorized(ctx, 'create_material', 3);
    if (!input.name.trim() || input.unitPriceEur < 0) {
      throw new ValidationError('Наименование и валидна цена са задължителни.');
    }
    if (input.itemKind !== 'material' && input.itemKind !== 'dma') {
      throw new ValidationError(
        'По ТЗ т. 3.1 е задължителен избор на вид позиция: Стока / Материал за влагане или ДМА / Инвентар.'
      );
    }
    const normPerM2 = input.consumptionNormPerM2 !== undefined ? Number(input.consumptionNormPerM2) : undefined;
    if (input.itemKind === 'material' && (!normPerM2 || normPerM2 <= 0)) {
      throw new ValidationError(
        'За „Стока / Материал за влагане“ е задължителна положителна разходна норма на м² (т. 3.1).'
      );
    }
    const brands = Array.from(
      new Set((input.approvedBrands || []).map((b) => b.trim()).filter(Boolean))
    );
    if (brands.length > 3) {
      throw new ValidationError('Допускат се най-много 3 одобрени марки / производители (т. 3.1).');
    }

    const [allMaterials, allUsers] = await Promise.all([
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpUser>('erp_users'),
    ]);

    const normalizedCode =
      !input.code?.trim() || input.code.trim().toUpperCase() === 'AUTO'
        ? nextMaterialCode(allMaterials, input.category, input.productGroup, input.name)
        : input.code.trim().toUpperCase();

    if (allMaterials.some((m) => m.code.trim().toUpperCase() === normalizedCode)) {
      throw new ValidationError(`Вече съществува номенклатурен артикул с код „${normalizedCode}“.`);
    }

    const activeBuyers = allUsers.filter((u) => u.role === 'buyer' && u.active !== false);
    const ownerQuery = (input.buyerRoleOwner || '').trim();
    const matchedBuyer =
      (input.buyerUserId
        ? activeBuyers.find((u) => u.id === input.buyerUserId)
        : undefined) ||
      (ownerQuery
        ? activeBuyers.find(
            (u) =>
              u.id === ownerQuery ||
              u.name.toLowerCase() === ownerQuery.toLowerCase() ||
              u.department.toLowerCase() === ownerQuery.toLowerCase()
          )
        : undefined);
    if (!matchedBuyer) {
      throw new ValidationError(
        'Задължително трябва да бъде избран активен отговорен баер с роля „Баер ПТО“ от списъка потребители (т. 3.1).'
      );
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const mat: ErpMaterial = {
        id: uid('MAT'),
        code: normalizedCode,
        name: input.name.trim(),
        itemKind: input.itemKind,
        category: input.category,
        productGroup: input.productGroup?.trim() || undefined,
        unit: input.unit.trim() || 'бр',
        secondaryUnit: input.secondaryUnit?.trim() || undefined,
        conversionFactor: input.conversionFactor ? Number(input.conversionFactor) : undefined,
        consumptionNormPerM2: normPerM2 && normPerM2 > 0 ? normPerM2 : undefined,
        unitPriceEur: round2(Number(input.unitPriceEur)),
        buyerUserId: matchedBuyer.id,
        buyerRoleOwner:
          ownerQuery && ownerQuery !== matchedBuyer.id
            ? ownerQuery
            : `${matchedBuyer.name} (${matchedBuyer.department})`,
        approvedBrands: brands,
        minStockAlert: Number(input.minStockAlert || 10),
        supplierMappings: [],
        photoUrl: input.photoUrl?.trim() || undefined,
        photoStoragePath: input.photoStoragePath?.trim() || undefined,
      };
      tx.set('erp_materials', mat.id, mat);

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_MATERIAL',
        module: 3,
        entityType: 'material',
        entityId: mat.id,
        entityLabel: `${mat.code} · ${mat.name}`,
        beforeSummary: 'нов номенклатурен артикул',
        afterSummary: `kind=${mat.itemKind}, buyer=${matchedBuyer.name}, price=${mat.unitPriceEur} EUR/${mat.unit}`,
      });
      return mat;
    });
  }

  async updateMaterialDetails(
    ctx: ActorContext,
    input: {
      materialId: string;
      name?: string;
      code?: string;
      unit?: string;
      category?: ErpMaterial['category'];
      productGroup?: string;
      minStockAlert?: number;
      unitPriceEur?: number;
      secondaryUnit?: string;
      packagingLabel?: string;
      conversionFactor?: number;
      consumptionNormPerM2?: number;
      addSupplierMapping?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpMaterial> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'create_material', 2, undefined, settingsSnapshot);
    return this.runOriginTx(ctx, async (tx) => {
      const settings = await this.loadSettings(tx);
      const mat = await tx.get<ErpMaterial>('erp_materials', input.materialId);
      if (!mat) throw new NotFoundError('Материалът не е намерен.');

      const nextMappings = [...mat.supplierMappings];
      if (input.addSupplierMapping && input.addSupplierMapping.trim()) {
        const alias = input.addSupplierMapping.trim();
        if (!nextMappings.includes(alias)) {
          nextMappings.push(alias);
        }
      }

      const nextPrice =
        input.unitPriceEur !== undefined && Number(input.unitPriceEur) > 0
          ? round2(Number(input.unitPriceEur))
          : mat.unitPriceEur;
      const updated: ErpMaterial = {
        ...mat,
        name: input.name !== undefined ? input.name.trim() || mat.name : mat.name,
        code: input.code !== undefined ? input.code.trim().toUpperCase() || mat.code : mat.code,
        unit: input.unit !== undefined ? input.unit.trim() || mat.unit : mat.unit,
        category: input.category ?? mat.category,
        productGroup:
          input.productGroup !== undefined
            ? input.productGroup.trim() || undefined
            : mat.productGroup,
        minStockAlert:
          input.minStockAlert !== undefined && Number(input.minStockAlert) >= 0
            ? Number(input.minStockAlert)
            : mat.minStockAlert,
        unitPriceEur: nextPrice,
        secondaryUnit:
          input.secondaryUnit !== undefined
            ? input.secondaryUnit.trim() || undefined
            : mat.secondaryUnit,
        packagingLabel:
          input.packagingLabel !== undefined
            ? input.packagingLabel.trim() || undefined
            : mat.packagingLabel,
        conversionFactor:
          input.conversionFactor !== undefined && Number(input.conversionFactor) > 0
            ? Number(input.conversionFactor)
            : mat.conversionFactor,
        consumptionNormPerM2:
          input.consumptionNormPerM2 !== undefined && Number(input.consumptionNormPerM2) > 0
            ? Number(input.consumptionNormPerM2)
            : mat.consumptionNormPerM2,
        supplierMappings: nextMappings,
        photoUrl:
          input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : mat.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : mat.photoStoragePath,
      };

      tx.set('erp_materials', updated.id, updated);

      const jumpThreshold = settings.priceJumpAlarmPct ?? 10;
      const priceJumpPct =
        mat.unitPriceEur > 0 ? round2(((nextPrice - mat.unitPriceEur) / mat.unitPriceEur) * 100) : 0;
      if (priceJumpPct >= jumpThreshold) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `АЛАРМА 10.1: Скок на каталожна цена +${priceJumpPct}% (${updated.code})`,
          desc: `${updated.name}: €${mat.unitPriceEur} → €${nextPrice} (над праг +${jumpThreshold}%).`,
          module: 10,
          entityType: 'material',
          entityId: updated.id,
        });
      }

      const photoChanged = (mat.photoUrl || '') !== (updated.photoUrl || '');
      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_MATERIAL_DETAILS',
        module: 2,
        entityType: 'material',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${updated.name}`,
        beforeSummary: `name=${mat.name}, price=${mat.unitPriceEur}, conv=${mat.conversionFactor || 1}, mappings=${mat.supplierMappings.length}${photoChanged ? ', photo=стара/няма' : ''}`,
        afterSummary: `name=${updated.name}, price=${updated.unitPriceEur}, conv=${updated.conversionFactor || 1}, mappings=${updated.supplierMappings.length}${photoChanged ? `, photo=${updated.photoUrl ? 'обновена' : 'премахната'}` : ''}`,
      });

      return updated;
    });
  }

  async createSupplier(
    ctx: ActorContext,
    input: {
      code?: string;
      name: string;
      eik: string;
      vatNumber?: string;
      vatRegistered?: boolean;
      molName?: string;
      registeredAddress?: string;
      warehouseAddress?: string;
      iban?: string;
      bankName?: string;
      bic?: string;
      creditLimitEur?: number;
      incoterms?: string;
      retroBonusPct?: number;
      rating?: number;
      category: string;
      contactName: string;
      phone: string;
      email: string;
      logisticsContactName?: string;
      logisticsPhone?: string;
      accountingContactName?: string;
      accountingPhone?: string;
      accountingEmail?: string;
      notes?: string;
      paymentTermsDays: number;
    }
  ): Promise<ErpSupplier> {
    const effective = assertAuthorized(ctx, 'create_supplier', 3);
    if (!input.name.trim() || !input.eik.trim()) {
      throw new ValidationError('Наименование и ЕИК на доставчика са задължителни.');
    }
    const [existingSuppliers, settings] = await Promise.all([
      this.repo.listAll<ErpSupplier>('erp_suppliers'),
      this.repo.getSettings(),
    ]);
    assertEikFormat(input.eik);
    const dupSup = findDuplicateEik(input.eik, existingSuppliers);
    if (dupSup) {
      throw new ValidationError(
        `Доставчик с ЕИК „${input.eik.trim()}“ вече съществува (${dupSup.code || dupSup.id} · ${dupSup.name}).`
      );
    }
    const resolvedCode =
      !input.code?.trim() || input.code.trim().toUpperCase() === 'AUTO'
        ? nextSupplierCode(existingSuppliers, settings.numberingPrefixes)
        : input.code.trim().toUpperCase();
    const isVatReg = input.vatRegistered ?? true;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      this.warnInvalidEikInTx(tx, 'supplier', input.name, input.eik, input.vatNumber);
      const cfgForTerms = await tx.get<GlobalSettings>('erp_meta', 'config');
      const normalizedSupplierEik = normalizeEik(input.eik) || input.eik.trim();
      const sup: ErpSupplier = {
        id: uid('SUP'),
        code: resolvedCode,
        name: input.name.trim(),
        eik: normalizedSupplierEik,
        vatNumber: isVatReg
          ? input.vatNumber?.trim() || defaultVatNumberFromEik(normalizedSupplierEik)
          : input.vatNumber?.trim() || undefined,
        vatRegistered: isVatReg,
        molName: input.molName?.trim() || undefined,
        registeredAddress: input.registeredAddress?.trim() || undefined,
        warehouseAddress: input.warehouseAddress?.trim() || undefined,
        iban: input.iban?.trim() || undefined,
        bankName: input.bankName?.trim() || undefined,
        bic: input.bic?.trim() || undefined,
        creditLimitEur:
          input.creditLimitEur !== undefined ? Number(input.creditLimitEur) : undefined,
        incoterms: input.incoterms?.trim() || undefined,
        category: input.category.trim() || 'Строителни материали',
        rating: input.rating !== undefined ? Number(input.rating) : 4.5,
        paymentTermsDays: Number(
          input.paymentTermsDays || cfgForTerms?.defaultPaymentTermsDays || 30
        ),
        retroBonusPct: input.retroBonusPct !== undefined ? Number(input.retroBonusPct) : 1.5,
        contactName: input.contactName.trim(),
        phone: input.phone.trim(),
        email: input.email.trim(),
        logisticsContactName: input.logisticsContactName?.trim() || undefined,
        logisticsPhone: input.logisticsPhone?.trim() || undefined,
        accountingContactName: input.accountingContactName?.trim() || undefined,
        accountingPhone: input.accountingPhone?.trim() || undefined,
        accountingEmail: input.accountingEmail?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
      };
      tx.set('erp_suppliers', sup.id, sup);
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_SUPPLIER',
        module: 3,
        entityType: 'supplier',
        entityId: sup.id,
        entityLabel: `${sup.code} · ${sup.name}`,
        beforeSummary: 'нов доставчик',
        afterSummary: `code=${sup.code}, EIK=${sup.eik}, terms=${sup.paymentTermsDays}d`,
      });
      return sup;
    });
  }

  async updateSupplier(
    ctx: ActorContext,
    input: {
      supplierId: string;
      name?: string;
      eik?: string;
      vatNumber?: string;
      vatRegistered?: boolean;
      molName?: string;
      registeredAddress?: string;
      warehouseAddress?: string;
      iban?: string;
      bankName?: string;
      bic?: string;
      creditLimitEur?: number;
      incoterms?: string;
      retroBonusPct?: number;
      rating?: number;
      paymentTermsDays?: number;
      category?: string;
      contactName?: string;
      phone?: string;
      email?: string;
      logisticsContactName?: string;
      logisticsPhone?: string;
      accountingContactName?: string;
      accountingPhone?: string;
      accountingEmail?: string;
      notes?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpSupplier> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'edit_supplier', 3, undefined, settingsSnapshot);
    const existingSuppliers = await this.repo.listAll<ErpSupplier>('erp_suppliers');
    if (input.eik?.trim()) {
      const dup = findDuplicateEik(input.eik, existingSuppliers, input.supplierId);
      if (dup) {
        throw new ValidationError(
          `Доставчик с ЕИК „${input.eik.trim()}“ вече съществува (${dup.code || dup.id} · ${dup.name}).`
        );
      }
    }

    return this.runOriginTx(ctx, async (tx) => {
      const sup = await tx.get<ErpSupplier>('erp_suppliers', input.supplierId);
      if (!sup) throw new NotFoundError('Доставчикът не е намерен.');
      const nextEik = input.eik !== undefined ? input.eik.trim() || sup.eik : sup.eik;
      if (input.eik !== undefined && input.eik.trim() && input.eik.trim() !== sup.eik) {
        assertEikFormat(nextEik);
        this.warnInvalidEikInTx(tx, 'supplier', sup.name, nextEik);
      }
      const nextVatReg = input.vatRegistered ?? sup.vatRegistered ?? true;
      const next: ErpSupplier = {
        ...sup,
        name: input.name !== undefined ? input.name.trim() || sup.name : sup.name,
        eik: nextEik,
        vatRegistered: nextVatReg,
        vatNumber:
          input.vatNumber !== undefined
            ? input.vatNumber.trim() || (nextVatReg ? defaultVatNumberFromEik(nextEik) : undefined)
            : sup.vatNumber || (nextVatReg ? defaultVatNumberFromEik(nextEik) : undefined),
        molName: input.molName !== undefined ? input.molName.trim() || undefined : sup.molName,
        registeredAddress:
          input.registeredAddress !== undefined
            ? input.registeredAddress.trim() || undefined
            : sup.registeredAddress,
        warehouseAddress:
          input.warehouseAddress !== undefined
            ? input.warehouseAddress.trim() || undefined
            : sup.warehouseAddress,
        iban: input.iban !== undefined ? input.iban.trim() || undefined : sup.iban,
        bankName: input.bankName !== undefined ? input.bankName.trim() || undefined : sup.bankName,
        bic: input.bic !== undefined ? input.bic.trim() || undefined : sup.bic,
        creditLimitEur:
          input.creditLimitEur !== undefined ? Number(input.creditLimitEur) : sup.creditLimitEur,
        incoterms:
          input.incoterms !== undefined ? input.incoterms.trim() || undefined : sup.incoterms,
        retroBonusPct:
          input.retroBonusPct !== undefined ? Number(input.retroBonusPct) : sup.retroBonusPct,
        rating: input.rating !== undefined ? Number(input.rating) : sup.rating,
        paymentTermsDays:
          input.paymentTermsDays !== undefined
            ? Number(input.paymentTermsDays)
            : sup.paymentTermsDays,
        category:
          input.category !== undefined ? input.category.trim() || sup.category : sup.category,
        contactName:
          input.contactName !== undefined
            ? input.contactName.trim() || sup.contactName
            : sup.contactName,
        phone: input.phone !== undefined ? input.phone.trim() || sup.phone : sup.phone,
        email: input.email !== undefined ? input.email.trim() || sup.email : sup.email,
        logisticsContactName:
          input.logisticsContactName !== undefined
            ? input.logisticsContactName.trim() || undefined
            : sup.logisticsContactName,
        logisticsPhone:
          input.logisticsPhone !== undefined
            ? input.logisticsPhone.trim() || undefined
            : sup.logisticsPhone,
        accountingContactName:
          input.accountingContactName !== undefined
            ? input.accountingContactName.trim() || undefined
            : sup.accountingContactName,
        accountingPhone:
          input.accountingPhone !== undefined
            ? input.accountingPhone.trim() || undefined
            : sup.accountingPhone,
        accountingEmail:
          input.accountingEmail !== undefined
            ? input.accountingEmail.trim() || undefined
            : sup.accountingEmail,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : sup.notes,
        photoUrl:
          input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : sup.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : sup.photoStoragePath,
      };
      tx.set('erp_suppliers', next.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SUPPLIER',
        module: 3,
        entityType: 'supplier',
        entityId: next.id,
        entityLabel: `${next.code || next.id} · ${next.name}`,
        beforeSummary: `EIK=${sup.eik}, terms=${sup.paymentTermsDays}d, IBAN=${sup.iban || '-'}`,
        afterSummary: `EIK=${next.eik}, terms=${next.paymentTermsDays}d, IBAN=${next.iban || '-'}`,
      });
      return next;
    });
  }

  async createOffer(
    ctx: ActorContext,
    input: {
      title?: string;
      supplierId: string;
      siteId?: string;
      materialId?: string;
      unitPriceEur?: number;
      items?: ErpOfferLineItem[];
      deliveryDays?: number;
      paymentTerms?: string;
      incoterms?: string;
      contactPerson?: string;
      notes?: string;
      attachmentName?: string;
      attachmentUrl?: string;
      attachmentStoragePath?: string;
      aiParsedSummary?: string;
      validUntil: string;
      isFramework: boolean;
      isClosedOffer: boolean;
      openingDeadline?: string;
    }
  ): Promise<ErpOffer> {
    const effective = assertAuthorized(ctx, 'create_offer', 3);
    const validItems = (input.items || []).filter(
      (it) => Number(it.offeredUnitPriceEur) > 0 && Number(it.quantity) > 0
    );
    const firstItem = validItems[0];
    const resolvedMatId = input.materialId || firstItem?.materialId || '';
    const resolvedUnitPrice =
      input.unitPriceEur && input.unitPriceEur > 0
        ? round2(Number(input.unitPriceEur))
        : firstItem
          ? round2(Number(firstItem.offeredUnitPriceEur))
          : 0;

    if (!input.supplierId || (validItems.length === 0 && (!resolvedMatId || resolvedUnitPrice <= 0))) {
      throw new ValidationError('Доставчик и поне един артикул с цена > 0 са задължителни.');
    }

    const totalOfferedEur =
      validItems.length > 0
        ? round2(validItems.reduce((s, it) => s + round2(it.lineOfferedTotalEur), 0))
        : resolvedUnitPrice;
    const totalActiveBaselineEur =
      validItems.length > 0
        ? round2(validItems.reduce((s, it) => s + round2(it.lineActiveTotalEur), 0))
        : undefined;
    const netSavingsEur =
      totalActiveBaselineEur !== undefined
        ? round2(totalActiveBaselineEur - totalOfferedEur)
        : undefined;
    const netSavingsPct =
      totalActiveBaselineEur && totalActiveBaselineEur > 0 && netSavingsEur !== undefined
        ? Number(((netSavingsEur / totalActiveBaselineEur) * 100).toFixed(1))
        : undefined;

    return this.runOriginTx(ctx, async (tx) => {
      const code = await this.nextDocCode(tx, 'ОФ');
      const offer: ErpOffer = {
        id: uid('OFR'),
        code,
        title: input.title?.trim() || undefined,
        supplierId: input.supplierId,
        siteId: input.siteId,
        materialId: resolvedMatId || 'UNMAPPED',
        unitPriceEur: resolvedUnitPrice,
        items: validItems.length > 0 ? validItems : undefined,
        totalOfferedEur,
        totalActiveBaselineEur,
        netSavingsEur,
        netSavingsPct,
        deliveryDays: input.deliveryDays ? Number(input.deliveryDays) : undefined,
        paymentTerms: input.paymentTerms?.trim() || undefined,
        incoterms: input.incoterms?.trim() || undefined,
        contactPerson: input.contactPerson?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        attachmentName: input.attachmentName?.trim() || undefined,
        attachmentUrl: input.attachmentUrl?.trim() || undefined,
        attachmentStoragePath: input.attachmentStoragePath?.trim() || undefined,
        aiParsedSummary: input.aiParsedSummary?.trim() || undefined,
        validUntil: input.validUntil,
        isFramework: input.isFramework,
        isClosedOffer: input.isClosedOffer,
        openingDeadline: input.openingDeadline,
        status: input.isClosedOffer ? 'closed' : 'active',
      };
      tx.set('erp_offers', offer.id, offer);
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_OFFER',
        module: 3,
        entityType: 'offer',
        entityId: offer.id,
        entityLabel: offer.code,
        siteId: offer.siteId,
        beforeSummary: 'нова оферта',
        afterSummary:
          validItems.length > 0
            ? `${validItems.length} поз., общо ${totalOfferedEur} EUR, разлика ${netSavingsEur ?? 0} EUR`
            : `unitPrice=${offer.unitPriceEur} EUR`,
      });
      return offer;
    });
  }

  async createConcreteBatch(
    ctx: ActorContext,
    input: {
      siteId: string;
      levelLabel: string;
      grade: string;
      ptoPlannedM3: number;
      sitePumpM3: number;
      supplierId: string;
      truckPlate: string;
      pumpTruckPlate?: string;
      deliveryNoteNo?: string;
      slumpClass?: string;
      temperatureC?: number;
      attachmentName?: string;
      notes?: string;
    }
  ): Promise<ErpConcreteBatch> {
    const effective = assertAuthorized(ctx, 'create_concrete_batch', 5);
    if (!input.siteId || !input.levelLabel.trim() || input.sitePumpM3 <= 0) {
      throw new ValidationError('Обект, кота/плоча и доставено количество са задължителни.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      const batchCode = await this.nextDocCode(tx, 'BT');
      const diffPct =
        input.ptoPlannedM3 > 0
          ? Math.abs(input.sitePumpM3 - input.ptoPlannedM3) / input.ptoPlannedM3
          : 0;
      const batch: ErpConcreteBatch = {
        id: uid('CONB'),
        batchCode,
        siteId: input.siteId,
        levelLabel: input.levelLabel.trim(),
        grade: input.grade.trim() || 'C30/37',
        volumeM3: Number(input.sitePumpM3),
        supplierId: input.supplierId,
        truckPlate: input.truckPlate.trim() || 'CB 7753 AH',
        pumpTruckPlate: input.pumpTruckPlate?.trim() || undefined,
        deliveryNoteNo: input.deliveryNoteNo?.trim() || undefined,
        slumpClass: input.slumpClass?.trim() || 'S4',
        temperatureC: input.temperatureC !== undefined ? Number(input.temperatureC) : undefined,
        attachmentName: input.attachmentName?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        tripleVerify: {
          ptoPlannedM3: Number(input.ptoPlannedM3),
          sitePumpM3: Number(input.sitePumpM3),
          okdVerified: effective === 'okd',
        },
        deliveredAt: nowIso(),
        status: diffPct > 0.08 ? 'risk' : 'awaiting_sample',
      };
      tx.set('erp_concrete', batch.id, batch);

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_CONCRETE_BATCH',
        module: 5,
        entityType: 'concrete',
        entityId: batch.id,
        entityLabel: `${batch.batchCode} · ${batch.grade}`,
        siteId: batch.siteId,
        beforeSummary: 'нова партида бетон',
        afterSummary: `PTO=${batch.tripleVerify.ptoPlannedM3}m3 vs Pump=${batch.tripleVerify.sitePumpM3}m3`,
      });
      return batch;
    });
  }

  async recordConcreteLabSample(
    ctx: ActorContext,
    input: {
      batchId: string;
      day: 7 | 28;
      targetMpa: number;
      actualMpa: number;
    }
  ): Promise<ErpConcreteBatch> {
    const effective = assertAuthorized(ctx, 'record_concrete_sample', 5);
    return this.runOriginTx(ctx, async (tx) => {
      const batch = await tx.get<ErpConcreteBatch>('erp_concrete', input.batchId);
      if (!batch) throw new NotFoundError('Бетонната партида не е намерена.');
      const passed = Number(input.actualMpa) >= Number(input.targetMpa);
      const sample = {
        testedAt: nowIso().slice(0, 10),
        targetMpa: Number(input.targetMpa),
        actualMpa: Number(input.actualMpa),
        passed,
      };
      const updated: ErpConcreteBatch = {
        ...batch,
        sample7Day: input.day === 7 ? sample : batch.sample7Day,
        sample28Day: input.day === 28 ? sample : batch.sample28Day,
        status: !passed ? 'risk' : input.day === 28 ? 'verified' : 'in_lab',
      };
      tx.set('erp_concrete', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'RECORD_CONCRETE_SAMPLE',
        module: 5,
        entityType: 'concrete',
        entityId: updated.id,
        entityLabel: `${updated.batchCode} (${input.day}-ден проба)`,
        siteId: updated.siteId,
        beforeSummary: `status=${batch.status}`,
        afterSummary: `${input.actualMpa} MPa (цел ${input.targetMpa}) -> ${passed ? 'PASS' : 'RISK'}`,
      });
      return updated;
    });
  }

  async updateScheduleStage(
    ctx: ActorContext,
    input: { stageId: string; forecastEnd: string; unlockPct?: number }
  ): Promise<{ stage: ErpScheduleStage; radarAlertCreated: boolean }> {
    const effective = assertAuthorized(ctx, 'update_schedule', 12);
    const kssAll = await this.repo.listAll<ErpKssLimit>('erp_kss');

    return this.runOriginTx(ctx, async (tx) => {
      const stage = await tx.get<ErpScheduleStage>('erp_schedule', input.stageId);
      if (!stage) throw new NotFoundError('Етапът от линейния график не е намерен.');

      const delayDays = daysBetween(stage.plannedEnd, input.forecastEnd);
      const status: ErpScheduleStage['status'] =
        delayDays >= 3 ? 'risk' : delayDays > 0 ? 'watch' : 'on_track';
      const nextUnlockPct =
        input.unlockPct !== undefined ? Number(input.unlockPct) : stage.unlockPct;

      const updated: ErpScheduleStage = {
        ...stage,
        forecastEnd: input.forecastEnd,
        delayDays,
        unlockPct: nextUnlockPct,
        status,
      };
      tx.set('erp_schedule', updated.id, updated);

      // Update KSS unlocked quantities linked to this stage
      const linkedKss = kssAll.filter((k) => k.stageId === stage.id);
      for (const k of linkedKss) {
        const live = await tx.get<ErpKssLimit>('erp_kss', k.id);
        if (live) {
          tx.set('erp_kss', live.id, {
            ...live,
            unlockedQty: round2((live.limitQty * nextUnlockPct) / 100),
          });
        }
      }

      let radarAlertCreated = false;
      if (delayDays > 0 || daysUntil(updated.forecastEnd) <= 14) {
        radarAlertCreated = true;
        this.pushNotification(tx, {
          icon: 'clock',
          tone: delayDays >= 3 ? 'red' : 'amber',
          title: `Радар 14 дни / промяна на срок: ${updated.name}`,
          desc: `Прогноза ${updated.forecastEnd} (${delayDays >= 0 ? `+${delayDays}` : delayDays} дни спрямо план)`,
          module: 12,
          siteId: updated.siteId,
          entityType: 'schedule',
          entityId: updated.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SCHEDULE_STAGE',
        module: 12,
        entityType: 'schedule',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${updated.name}`,
        siteId: updated.siteId,
        beforeSummary: `forecast=${stage.forecastEnd}, unlock=${stage.unlockPct}%`,
        afterSummary: `forecast=${updated.forecastEnd}, delay=${delayDays}d, unlock=${nextUnlockPct}%`,
      });

      return { stage: updated, radarAlertCreated };
    });
  }

  /**
   * Полеви отчет на физически прогрес (%) и бележка/причина за закъснение от ТР или ОКД
   * върху задача от MS Project графика. Записва се в ERP стейта (`settings.scheduleTaskProgress`)
   * и в неизменяемия одит журнал (`UPDATE_SCHEDULE_PROGRESS`), без да променя оригиналния `.mpp` файл.
   */
  async recordScheduleTaskProgress(
    ctx: ActorContext,
    input: {
      scheduleId: string;
      siteId: string;
      taskUid: number;
      taskWbs: string;
      taskName: string;
      percentComplete: number;
      note?: string;
      plannedEndIso?: string;
      stageId?: string;
    }
  ): Promise<{ override: ErpTaskProgressOverride; updatedStage?: ErpScheduleStage }> {
    const preSettings = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'update_schedule', 12, undefined, preSettings);

    const [users, sites, stages] = await Promise.all([
      this.repo.listAll<ErpUser>('erp_users'),
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpScheduleStage>('erp_schedule'),
    ]);

    const lockedSite = getLockedSiteIdForRole(effective, users, ctx.actorEmail);
    if (lockedSite && lockedSite !== input.siteId) {
      throw new PermissionError('Нямате права да отчитате прогрес за друг строителен обект.');
    }

    const site = sites.find((s) => s.id === input.siteId || s.code === input.siteId);
    if (!site) {
      throw new NotFoundError('Избраният строителен обект не е намерен.');
    }

    const rawPct = Number(input.percentComplete);
    if (!Number.isFinite(rawPct) || rawPct < 0 || rawPct > 100) {
      throw new ValidationError('Процентът на изпълнение трябва да е между 0 и 100.');
    }
    const pct = Math.round(rawPct);
    const trimmedNote = (input.note || '').trim();
    const key = `${input.scheduleId}::${input.taskUid}`;

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const prevMap = settings.scheduleTaskProgress || {};
      const prev = prevMap[key];

      const override: ErpTaskProgressOverride = {
        scheduleId: input.scheduleId,
        siteId: input.siteId,
        taskUid: input.taskUid,
        taskWbs: input.taskWbs,
        taskName: input.taskName,
        percentComplete: pct,
        ...(trimmedNote ? { note: trimmedNote } : {}),
        updatedBy: ctx.actorName || effective,
        updatedRole: effective,
        updatedAt: nowIso(),
      };

      const nextSettings: GlobalSettings = {
        ...settings,
        scheduleTaskProgress: {
          ...prevMap,
          [key]: override,
        },
        lastUpdatedAt: nowIso(),
        lastUpdatedBy: ctx.actorName || effective,
      };
      tx.set('erp_meta', 'config', nextSettings);

      // Синхронизирай съответния етап в erp_schedule (за баджа [N] и 14-дневния радар), ако съществува
      const targetStage =
        (input.stageId && stages.find((s) => s.id === input.stageId && s.siteId === input.siteId)) ||
        stages.find(
          (s) =>
            s.siteId === input.siteId &&
            ((s.wbsCode && s.wbsCode === input.taskWbs) ||
              s.code === `WBS-${input.taskWbs}` ||
              s.name.toLowerCase() === input.taskName.toLowerCase())
        );

      let updatedStage: ErpScheduleStage | undefined;
      if (targetStage) {
        const todayIso = nowIso().slice(0, 10);
        const plannedEnd = (input.plannedEndIso || targetStage.plannedEnd).slice(0, 10);
        const isCompleted = pct >= 100;
        const nextForecastEnd = isCompleted
          ? targetStage.plannedEnd
          : plannedEnd < todayIso
            ? todayIso
            : targetStage.forecastEnd;
        const delayDays = isCompleted ? 0 : Math.max(0, daysBetween(plannedEnd, nextForecastEnd));
        const nextStatus: ErpScheduleStage['status'] = isCompleted
          ? 'completed'
          : delayDays >= 3
            ? 'risk'
            : delayDays > 0
              ? 'watch'
              : targetStage.status === 'completed'
                ? 'on_track'
                : targetStage.status;

        updatedStage = {
          ...targetStage,
          progressPct: pct,
          forecastEnd: nextForecastEnd,
          delayDays,
          delayReason: trimmedNote || targetStage.delayReason,
          status: nextStatus,
          ...(isCompleted ? { actualEnd: todayIso } : {}),
        };
        tx.set('erp_schedule', updatedStage.id, updatedStage);
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SCHEDULE_PROGRESS',
        module: 12,
        entityType: 'schedule',
        entityId: key,
        entityLabel: `WBS ${input.taskWbs} · ${input.taskName}`,
        siteId: input.siteId,
        beforeSummary: prev
          ? `progress=${prev.percentComplete}%, note="${prev.note || ''}"`
          : 'progress=initial',
        afterSummary: `progress=${pct}%, site=${site.code}${trimmedNote ? `, note="${trimmedNote}"` : ''}`,
        reason: trimmedNote || undefined,
      });

      return { override, updatedStage };
    });
  }

  async createVipChange(
    ctx: ActorContext,
    input: {
      siteId: string;
      propertyUnit: string;
      levelLabel?: string;
      clientName: string;
      standardMaterialBlockedId?: string;
      blockedMaterials?: ErpVipBlockedMaterial[];
      replacementItems?: ErpVipReplacementItem[];
      requestedChange: string;
      costDeltaEur: number;
      owner?: string;
      annexFileName?: string;
      annexUrl?: string;
      annexStoragePath?: string;
    }
  ): Promise<ErpVipChange> {
    const effective = assertAuthorized(ctx, 'create_vip_change', 9);
    if (!input.propertyUnit.trim() || !input.requestedChange.trim()) {
      throw new ValidationError('Имот и описание на промяната са задължителни.');
    }

    const blocked = (input.blockedMaterials || []).filter((b) => b.materialId);
    const replacements = (input.replacementItems || []).filter(
      (r) => r.description.trim() && Number(r.qty) > 0
    );
    const primaryBlockedId = input.standardMaterialBlockedId || blocked[0]?.materialId || undefined;
    const totalBlockedEur = round2(
      blocked.reduce((s, b) => s + round2(Number(b.kssReduceQty || 0) * Number(b.unitPriceEur || 0)), 0)
    );
    const totalReplaceEur = round2(
      replacements.reduce((s, r) => s + round2(Number(r.qty) * Number(r.unitPriceEur)), 0)
    );
    const computedDelta =
      replacements.length > 0 || blocked.length > 0
        ? round2(totalReplaceEur - totalBlockedEur)
        : round2(Number(input.costDeltaEur || 0));
    const finalDelta =
      input.costDeltaEur !== 0 && replacements.length === 0 && blocked.length === 0
        ? round2(Number(input.costDeltaEur))
        : computedDelta || round2(Number(input.costDeltaEur || 0));

    return this.runOriginTx(ctx, async (tx) => {
      const code = await this.nextDocCode(tx, 'VIP');
      const vip: ErpVipChange = {
        id: uid('VIP'),
        code,
        siteId: input.siteId,
        propertyUnit: input.propertyUnit.trim(),
        levelLabel: input.levelLabel?.trim() || undefined,
        clientName: input.clientName.trim(),
        standardMaterialBlockedId: primaryBlockedId,
        blockedMaterials: blocked.length > 0 ? blocked : undefined,
        replacementItems: replacements.length > 0 ? replacements : undefined,
        kssReducedQty: blocked[0]?.kssReduceQty || undefined,
        requestedChange: input.requestedChange.trim(),
        costDeltaEur: finalDelta,
        annexFileName: input.annexFileName?.trim() || undefined,
        annexUrl: input.annexUrl?.trim() || undefined,
        annexStoragePath: input.annexStoragePath?.trim() || undefined,
        owner: input.owner?.trim() || ctx.actorName,
        status: 'for_approval',
        createdAt: nowIso(),
      };
      tx.set('erp_vip', vip.id, vip);

      this.pushNotification(tx, {
        icon: 'doc',
        tone: 'amber',
        title: `VIP промяна ${vip.code} очаква одобрение`,
        desc: `${vip.propertyUnit} (${vip.clientName}) · делта € ${vip.costDeltaEur.toLocaleString('bg-BG')}`,
        module: 9,
        siteId: vip.siteId,
        entityType: 'vip',
        entityId: vip.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_VIP_CHANGE',
        module: 9,
        entityType: 'vip',
        entityId: vip.id,
        entityLabel: `${vip.code} · ${vip.propertyUnit}`,
        siteId: vip.siteId,
        beforeSummary: 'нова VIP промяна',
        afterSummary: `costDelta=${vip.costDeltaEur} EUR, blockedStd=${vip.standardMaterialBlockedId || 'none'}, blockedCount=${blocked.length}`,
      });
      return vip;
    });
  }

  async approveVipChange(
    ctx: ActorContext,
    input: { vipId: string; status: ErpVipChange['status']; kssReduceQty?: number; reason?: string }
  ): Promise<ErpVipChange> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'create_vip_change', 9, undefined, settingsSnapshot);
    const cleanReason = (input.reason || '').trim();
    if (input.status === 'rejected' && !cleanReason) {
      throw new ValidationError('Задължително е да въведете причина за отхвърляне на VIP промяната.');
    }
    const [kssList, allNotifications] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpNotification>('erp_notifications'),
    ]);
    return this.runOriginTx(ctx, async (tx) => {
      const vip = await tx.get<ErpVipChange>('erp_vip', input.vipId);
      if (!vip) throw new NotFoundError('VIP заявката не е намерена.');
      let reducedApplied = Boolean(vip.kssReducedApplied);
      let reducedDetail = '';
      if (input.status === 'approved' && !vip.kssReducedApplied) {
        const targets: { materialId?: string; reduceAmt: number }[] =
          vip.blockedMaterials && vip.blockedMaterials.length > 0
            ? vip.blockedMaterials
                .filter((b) => Number(b.kssReduceQty) > 0)
                .map((b) => ({ materialId: b.materialId, reduceAmt: Number(b.kssReduceQty) }))
            : [
                {
                  materialId: vip.standardMaterialBlockedId,
                  reduceAmt: Number(input.kssReduceQty ?? vip.kssReducedQty ?? 0),
                },
              ];

        const details: string[] = [];
        for (const t of targets) {
          if (t.reduceAmt <= 0) continue;
          const matchKss = t.materialId
            ? kssList.find(
                (k) =>
                  k.siteId === vip.siteId && k.materialId === t.materialId && !k.archived
              )
            : kssList.find((k) => k.siteId === vip.siteId && !k.archived);
          if (matchKss) {
            const liveKss = await tx.get<ErpKssLimit>('erp_kss', matchKss.id);
            if (liveKss) {
              const nextLimit = Math.max(liveKss.consumedQty, round2(liveKss.limitQty - t.reduceAmt));
              const nextUnlocked = Math.max(
                liveKss.consumedQty,
                Math.min(nextLimit, round2(liveKss.unlockedQty - t.reduceAmt))
              );
              tx.set('erp_kss', liveKss.id, {
                ...liveKss,
                limitQty: nextLimit,
                unlockedQty: nextUnlocked,
              });
              reducedApplied = true;
              details.push(`КСС ${liveKss.kssCode} намален с ${t.reduceAmt} ${liveKss.unit}`);
            }
          }
        }
        if (details.length > 0) reducedDetail = ` | ${details.join('; ')}`;
      }
      const ts = nowIso();
      const next: ErpVipChange = {
        ...vip,
        status: input.status,
        kssReducedApplied: reducedApplied,
        approvedBy: input.status === 'approved' ? ctx.actorName : vip.approvedBy,
        approvedAt: input.status === 'approved' ? ts : vip.approvedAt,
        rejectedBy: input.status === 'rejected' ? ctx.actorName : vip.rejectedBy,
        rejectedAt: input.status === 'rejected' ? ts : vip.rejectedAt,
        rejectedReason: input.status === 'rejected' ? cleanReason : vip.rejectedReason,
      };
      tx.set('erp_vip', vip.id, next);

      if (input.status !== 'for_approval') {
        await this.resolveLinkedEntityAlarmsInTx(tx, allNotifications, ctx, effective, {
          entityType: 'vip',
          entityId: vip.id,
          docCode: vip.code,
          siteId: vip.siteId,
          resolutionNote:
            input.status === 'rejected'
              ? `Отхвърлена VIP промяна ${vip.code}: ${cleanReason}`
              : `Одобрена VIP промяна ${vip.code}${cleanReason ? ` | ${cleanReason}` : ''}`,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: input.status === 'rejected' ? 'REJECT_VIP_CHANGE' : 'UPDATE_VIP_STATUS',
        module: 9,
        entityType: 'vip',
        entityId: vip.id,
        entityLabel: `${vip.code} · ${vip.propertyUnit}`,
        siteId: vip.siteId,
        beforeSummary: `status=${vip.status}`,
        afterSummary: `status=${next.status}${reducedDetail}${cleanReason ? `, note=${cleanReason}` : ''}`,
      });
      return next;
    });
  }

  async createRebarScrap(
    ctx: ActorContext,
    input: {
      kind: ErpRebarScrapRecord['kind'];
      siteId: string;
      specLabel: string;
      designTons: number;
      deliveredTons: number;
      installedTons: number;
      scrapTons: number;
      weighbridgeTicketNo?: string;
      plateNumber?: string;
      gpsTracked?: boolean;
      photoNames?: string[];
    }
  ): Promise<ErpRebarScrapRecord> {
    const effective = assertAuthorized(ctx, 'create_rebar_scrap', 5);
    if (!input.specLabel.trim()) {
      throw new ValidationError('Спецификацията / видът на скрапа е задължителна.');
    }
    if (input.kind === 'scrap_protocol' && !input.weighbridgeTicketNo?.trim()) {
      throw new ValidationError('Протоколът за скрап изисква номер на кантарна бележка.');
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const rbrPrefix: DocCodePrefix =
        input.kind === 'scrap_protocol'
          ? 'СКР'
          : input.kind === 'waste_container'
            ? 'ОТП'
            : 'АРМ';
      const code = await this.nextDocCode(tx, rbrPrefix);
      const rec: ErpRebarScrapRecord = {
        id: uid('RBR'),
        code,
        kind: input.kind,
        siteId: input.siteId,
        specLabel: input.specLabel.trim(),
        designTons: round2(Number(input.designTons || 0)),
        deliveredTons: round2(Number(input.deliveredTons || 0)),
        installedTons: round2(Number(input.installedTons || 0)),
        scrapTons: round2(Number(input.scrapTons || 0)),
        weighbridgeTicketNo: input.weighbridgeTicketNo?.trim() || undefined,
        photoNames: input.photoNames?.map((p) => p.trim()).filter(Boolean) || [],
        gpsTracked: Boolean(input.gpsTracked),
        plateNumber: input.plateNumber?.trim() || undefined,
        status:
          input.kind === 'waste_container' && input.gpsTracked
            ? 'in_transit'
            : 'confirmed',
        createdAt: nowIso(),
      };
      tx.set('erp_rebar_scrap', rec.id, rec);

      const scrapRatio =
        rec.deliveredTons > 0 ? (rec.scrapTons / rec.deliveredTons) * 100 : 0;
      if (scrapRatio > 5) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'amber',
          title: `Наднормен отпадък / скрап ${rec.code}`,
          desc: `${rec.specLabel}: ${rec.scrapTons} т (${scrapRatio.toFixed(1)}% от доставеното)`,
          module: 5,
          siteId: rec.siteId,
          entityType: 'rebar',
          entityId: rec.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_REBAR_SCRAP',
        module: 5,
        entityType: 'rebar',
        entityId: rec.id,
        entityLabel: `${rec.code} · ${rec.specLabel}`,
        siteId: rec.siteId,
        beforeSummary: `kind=${rec.kind}`,
        afterSummary: `scrap=${rec.scrapTons}t, ticket=${rec.weighbridgeTicketNo || 'none'}`,
      });
      return rec;
    });
  }

  async createInspection(
    ctx: ActorContext,
    input: {
      kind: 'okd_inspection' | 'abc_inventory' | 'surprise_audit';
      siteId: string;
      warehouseId?: string;
      abcClass?: 'A' | 'B' | 'C';
      items: Array<{
        id?: string;
        itemId?: string;
        sectionCode?: string;
        sectionTitle?: string;
        section?: string;
        label: string;
        result?: 'ok' | 'violation' | 'na';
        checkState?: 'ok' | 'violation' | 'na';
        materialId?: string;
        expectedQty?: number;
        countedQty?: number;
        passed: boolean;
        note?: string;
        severity?: 'medium' | 'critical';
        photoName?: string;
        photoDataUrl?: string;
        responsibleName?: string;
        responsibleUserId?: string;
        responsiblePhone?: string;
        deadline?: string;
        deadlineDate?: string;
        dueDate?: string;
        prescriptionStatus?: PrescriptionStatus;
      }>;
    }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    if (input.items.length === 0) {
      throw new ValidationError('Добавете поне една позиция за проверка.');
    }

    const allSites = await this.repo.listAll<ErpSite>('erp_sites');
    const site = allSites.find((s) => s.id === input.siteId);

    return this.runOriginTx(ctx, async (tx) => {
      const normalizedItems: ErpInspectionItem[] = input.items.map((it) => {
        const res = it.checkState || it.result || (it.passed ? 'ok' : 'violation');
        const isPassed = res === 'ok' || res === 'na';
        const secVal = it.section || it.sectionTitle;
        const dlVal = (it.deadline || it.deadlineDate || it.dueDate)?.trim() || undefined;
        return {
          id: it.id || it.itemId,
          itemId: it.itemId || it.id,
          sectionCode: it.sectionCode,
          section: secVal,
          sectionTitle: secVal,
          label: it.label,
          result: res,
          checkState: res,
          materialId: it.materialId,
          expectedQty: it.expectedQty,
          countedQty: it.countedQty,
          passed: isPassed,
          note: it.note?.trim() || undefined,
          severity: !isPassed ? it.severity || 'medium' : undefined,
          photoName: it.photoName?.trim() || undefined,
          photoDataUrl: it.photoDataUrl || undefined,
          responsibleName: !isPassed ? it.responsibleName?.trim() || undefined : undefined,
          responsibleUserId: !isPassed ? it.responsibleUserId || undefined : undefined,
          responsiblePhone: !isPassed ? it.responsiblePhone?.trim() || undefined : undefined,
          deadline: !isPassed ? dlVal : undefined,
          deadlineDate: !isPassed ? dlVal : undefined,
          dueDate: !isPassed ? dlVal : undefined,
          prescriptionStatus: !isPassed ? it.prescriptionStatus || 'open' : undefined,
        };
      });

      const applicableItems = normalizedItems.filter((x) => x.result !== 'na');
      const passedCount = applicableItems.filter((x) => x.passed).length;
      const denom = applicableItems.length || 1;
      const scorePct = Math.round((passedCount / denom) * 100);
      const riskPct = Math.max(0, 100 - scorePct);
      const violations = normalizedItems.filter((x) => !x.passed && x.result !== 'na');
      const findingsCount = violations.length;

      const inspPrefix: DocCodePrefix =
        input.kind === 'abc_inventory' ? 'ИНВ-ABC' : 'ИНСП';
      const code = await this.nextDocCode(tx, inspPrefix);
      const insp: ErpInspection = {
        id: uid('INSP'),
        code,
        kind: input.kind === 'surprise_audit' ? 'okd_inspection' : input.kind,
        siteId: input.siteId,
        warehouseId: input.warehouseId,
        abcClass: input.abcClass,
        inspectorName: ctx.actorName,
        scorePct,
        riskPct,
        findingsCount,
        items: normalizedItems,
        status: findingsCount > 0 ? 'open' : 'completed',
        createdAt: nowIso(),
      };
      tx.set('erp_inspections', insp.id, insp);

      if (violations.length > 0) {
        const criticalCount = violations.filter((v) => v.severity === 'critical').length;
        const firstViolation = violations[0];
        const isAbc = input.kind === 'abc_inventory';
        this.pushNotification(tx, {
          icon: 'alert',
          tone: criticalCount > 0 ? 'red' : 'amber',
          severity: criticalCount > 0 ? 'critical' : 'high',
          ownerRole: isAbc ? 'storekeeper' : 'site_manager',
          ownerName:
            firstViolation.responsibleName ||
            (isAbc ? site?.storekeeperName : site?.technicalManager) ||
            'Отговорник обект',
          deadlineAt: firstViolation.deadline,
          title: isAbc
            ? `Сляпа ABC инвентаризация ${insp.code} (${site?.name || input.siteId}): ${violations.length} разлики (${scorePct}% съответствие)`
            : `Ревизия ОКД ${insp.code} (${site?.name || input.siteId}): ${violations.length} предписания (${scorePct}% съответствие)`,
          desc: `${firstViolation.label}${firstViolation.note ? ` — ${firstViolation.note}` : ''}${violations.length > 1 ? ` (+ още ${violations.length - 1} отклонения)` : ''}`,
          module: 10,
          siteId: input.siteId,
          entityType: 'inspection',
          entityId: insp.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action:
          input.kind === 'abc_inventory'
            ? 'ABC_INVENTORY_COUNT'
            : 'OKD_SITE_INSPECTION',
        module: 10,
        entityType: 'inspection',
        entityId: insp.id,
        entityLabel: insp.code,
        siteId: insp.siteId,
        beforeSummary: 'нова проверка',
        afterSummary: `score=${scorePct}%, risk=${riskPct}%, findings=${findingsCount}`,
      });
      return insp;
    });
  }

  async updateInspectionPrescriptionStatus(
    ctx: ActorContext,
    input: {
      inspectionId: string;
      itemIdx?: number;
      itemIndex?: number;
      status?: PrescriptionStatus;
      prescriptionStatus?: PrescriptionStatus;
      resolutionNote?: string;
      resolutionPhotoName?: string;
      resolutionPhotoDataUrl?: string;
      resolvedPhotoDataUrl?: string;
    }
  ): Promise<ErpInspection> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_inspection',
      10,
      undefined,
      settingsSnapshot
    );
    const targetIdx = input.itemIdx ?? input.itemIndex ?? 0;
    const targetStatus: PrescriptionStatus =
      input.status || input.prescriptionStatus || 'resolved';
    const photoUrl = input.resolutionPhotoDataUrl ?? input.resolvedPhotoDataUrl;

    return this.runOriginTx(ctx, async (tx) => {
      const insp = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!insp) throw new NotFoundError('Ревизията не е намерена.');
      const targetItem = insp.items[targetIdx];
      if (!targetItem) throw new NotFoundError('Предписанието не е намерено в ревизията.');

      const ts = nowIso();
      const nextItems = insp.items.map((it, idx) => {
        if (idx !== targetIdx) return it;
        return {
          ...it,
          prescriptionStatus: targetStatus,
          resolvedAt: targetStatus === 'resolved' ? ts : it.resolvedAt,
          resolvedBy: targetStatus === 'resolved' ? ctx.actorName : it.resolvedBy,
          resolutionNote:
            input.resolutionNote !== undefined
              ? input.resolutionNote.trim() || it.resolutionNote
              : it.resolutionNote,
          resolutionPhotoName:
            input.resolutionPhotoName !== undefined
              ? input.resolutionPhotoName.trim() || it.resolutionPhotoName
              : it.resolutionPhotoName,
          resolutionPhotoDataUrl:
            photoUrl !== undefined
              ? photoUrl || it.resolutionPhotoDataUrl
              : it.resolutionPhotoDataUrl,
          resolvedPhotoDataUrl:
            photoUrl !== undefined
              ? photoUrl || it.resolvedPhotoDataUrl
              : it.resolvedPhotoDataUrl,
        };
      });

      const hasOpenViolations = nextItems.some(
        (it) => !it.passed && it.result !== 'na' && it.prescriptionStatus !== 'resolved'
      );
      const next: ErpInspection = {
        ...insp,
        items: nextItems,
        status: hasOpenViolations ? 'open' : 'completed',
      };
      tx.set('erp_inspections', next.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_INSPECTION_PRESCRIPTION',
        module: 10,
        entityType: 'inspection',
        entityId: next.id,
        entityLabel: `${next.code} · Предписание #${targetIdx + 1}`,
        siteId: next.siteId,
        beforeSummary: `status=${targetItem.prescriptionStatus || 'open'}`,
        afterSummary: `status=${targetStatus}${input.resolutionNote ? `, note=${input.resolutionNote.trim()}` : ''}`,
      });
      return next;
    });
  }

  /**
   * Почиства тестовите машини/наличности САМО за обект „Витания“ и импортира
   * точния списък от машини с валиден инвентарен код (по подразбиране 95 позиции).
   * Данните за „Авигея“ и всички други обекти остават напълно недокоснати.
   */
  async importVitaniaMachinesInventory(
    ctx: ActorContext,
    input?: {
      rows?: VitaniaMachineRow[];
      sourceFileName?: string;
    }
  ): Promise<{
    siteId: string;
    siteName: string;
    count: number;
    totalQty: number;
    archivedOldDma: number;
    zeroedWarehouseBalances: number;
  }> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    const rawRows = input?.rows?.length ? input.rows : VITANIA_MACHINES_95;
    const validRows = rawRows.filter(
      (r) =>
        r &&
        r.code?.trim() &&
        !/^(?:без\s*код|-|—)$/i.test(r.code.trim()) &&
        !/(?:машина\s+за\s+чембероване|стойка\s+за\s+чемберлента)/i.test(r.name || '') &&
        Number(r.expectedQty) > 0
    );
    if (!validRows.length) {
      throw new ValidationError('Няма валидни машини с инвентарен код за импорт.');
    }

    const [sites, warehouses, dmaAssets, inventory] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
      this.repo.listAll<ErpDmaAsset>('erp_dma'),
      this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
    ]);

    const vitaniaSite =
      sites.find((s) => s.id === 'SITE-AV03') ||
      sites.find((s) => s.name.trim().toLowerCase() === 'витания');
    if (!vitaniaSite) {
      throw new NotFoundError('Обект „Витания“ не е намерен.');
    }
    const vitaniaWh =
      warehouses.find((w) => w.siteId === vitaniaSite.id) ||
      warehouses.find((w) => w.id === 'WH-004');
    const whId = vitaniaWh?.id;
    const ts = nowIso();
    const today = ts.slice(0, 10);

    const oldVitaniaDma = dmaAssets.filter(
      (d) => !d.archived && (d.siteId === vitaniaSite.id || (whId && d.warehouseId === whId))
    );
    const oldVitaniaBalances = whId
      ? inventory.filter((b) => b.warehouseId === whId && (b.qty || 0) !== 0)
      : [];

    return this.runOriginTx(ctx, async (tx) => {
      let archivedOldDma = 0;
      for (const old of oldVitaniaDma) {
        tx.set('erp_dma', old.id, { ...old, archived: true });
        archivedOldDma += 1;
      }

      let zeroedWarehouseBalances = 0;
      for (const bal of oldVitaniaBalances) {
        tx.set('erp_inventory', bal.id, {
          ...bal,
          qty: 0,
          reservedQty: 0,
          totalValueEur: 0,
          lastMovementAt: ts,
        });
        zeroedWarehouseBalances += 1;
      }

      let totalQty = 0;
      validRows.forEach((row, idx) => {
        const cleanCode = row.code.trim();
        const safeIdSlug = cleanCode.replace(/[^a-zA-Z0-9а-яА-Я_-]/g, '_');
        const id = `DMA-VIT-${String(idx + 1).padStart(3, '0')}-${safeIdSlug}`;
        const qty = Number(row.expectedQty) || 1;
        totalQty += qty;

        const dma: ErpDmaAsset = {
          id,
          inventoryNo: cleanCode,
          name: row.name.trim(),
          category: mapVitaniaMachineDmaCategory(row.category),
          equipmentCategory: row.category.trim(),
          unit: row.unit.trim() || 'бр.',
          expectedQty: qty,
          manufacturer: '',
          model: '',
          serialNumber: cleanCode,
          acquiredAt: today,
          supplierId: 'SUP-0001',
          priceEur: 0,
          warrantyUntil: today,
          locationType: 'site',
          warehouseId: whId,
          siteId: vitaniaSite.id,
          siteName: vitaniaSite.name,
          responsiblePerson: vitaniaSite.technicalManager || 'Отговорник обект',
          status: 'in_use',
          qrCode: cleanCode,
          nfcId: `NFC-${cleanCode}`,
          hasGpsTracker: false,
          hoursWorked: 0,
          utilizationPct: 0,
          nextServiceDate: today,
          serviceHistory: [],
          movementHistory: [
            {
              date: today,
              from: 'Склад',
              to: vitaniaSite.name,
              actor: ctx.actorName,
              note: `Импорт за ревизия (${input?.sourceFileName || 'Машини_Ревизия_95бр.xlsx'})`,
            },
          ],
          archived: false,
          recordOrigin: 'live',
        };
        tx.set('erp_dma', dma.id, dma);
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'VITANIA_MACHINES_IMPORT',
        module: 10,
        entityType: 'site',
        entityId: vitaniaSite.id,
        entityLabel: `${vitaniaSite.code} · ${vitaniaSite.name}`,
        siteId: vitaniaSite.id,
        beforeSummary: `архивирани стари ДМА=${archivedOldDma}, занулени салда=${zeroedWarehouseBalances}`,
        afterSummary: `активни машини=${validRows.length}, общо к-во=${totalQty} бр.`,
      });

      return {
        siteId: vitaniaSite.id,
        siteName: vitaniaSite.name,
        count: validRows.length,
        totalQty,
        archivedOldDma,
        zeroedWarehouseBalances,
      };
    });
  }

  /** Стартира нова инвентаризация на машини със snapshot на системните наличности за обекта */
  async startMachineInventory(
    ctx: ActorContext,
    input: { siteId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    const [sites, dmaAssets] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpDmaAsset>('erp_dma'),
    ]);
    const site = sites.find((s) => s.id === input.siteId);
    if (!site) throw new NotFoundError('Избраният обект не е намерен.');

    const siteMachines = dmaAssets
      .filter((d) => !d.archived && d.siteId === site.id)
      .sort((a, b) => a.inventoryNo.localeCompare(b.inventoryNo, 'bg', { numeric: true }));

    if (siteMachines.length === 0) {
      throw new ValidationError(`На обект „${site.name}“ няма заведени активни машини за инвентаризация.`);
    }

    return this.runOriginTx(ctx, async (tx) => {
      const code = await this.nextDocCode(tx, 'ИНСП');
      const items: ErpInspectionItem[] = siteMachines.map((m, idx) => {
        const expected = Number(m.expectedQty ?? 1);
        return {
          id: m.id,
          itemId: m.id,
          sectionCode: String(idx + 1),
          sectionTitle: m.equipmentCategory || 'Машини и инструменти',
          section: m.equipmentCategory || 'Машини и инструменти',
          label: m.name,
          inventoryCode: m.inventoryNo,
          machineCategory: m.equipmentCategory || 'Машини и инструменти',
          unit: m.unit || 'бр.',
          expectedQty: expected,
          countedQty: undefined,
          machineCondition: undefined,
          passed: false,
          photos: [],
        };
      });

      const insp: ErpInspection = {
        id: uid('MINV'),
        code,
        kind: 'machine_inventory',
        siteId: site.id,
        siteName: site.name,
        inspectorName: ctx.actorName,
        scorePct: 0,
        riskPct: 100,
        findingsCount: items.length,
        items,
        status: 'draft',
        recountRound: 1,
        createdAt: nowIso(),
      };
      tx.set('erp_inspections', insp.id, insp);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_START',
        module: 10,
        entityType: 'inspection',
        entityId: insp.id,
        entityLabel: insp.code,
        siteId: site.id,
        beforeSummary: 'нова инвентаризация на машини',
        afterSummary: `обект=${site.name}, позиции=${items.length}`,
      });
      return insp;
    });
  }

  /** Автозапис на прогреса при инвентаризация на машини (чернова или доброяване) */
  async saveMachineInventoryProgress(
    ctx: ActorContext,
    input: {
      inspectionId: string;
      items: ErpInspectionItem[];
    }
  ): Promise<ErpInspection> {
    assertAuthorized(ctx, 'create_inspection', 10);
    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Ревизията не е намерена.');
      if (existing.status === 'completed') {
        throw new ValidationError('Ревизията вече е финализирана и заключена.');
      }

      const normalized = input.items.map((it) => {
        const expected = Number(it.expectedQty ?? 1);
        const counted = it.countedQty;
        const isChecked = counted !== undefined && counted !== null && Number.isFinite(Number(counted));
        const matchesQty = isChecked && Number(counted) === expected;
        const cond = it.machineCondition;
        const passed = Boolean(
          isChecked && matchesQty && cond !== 'damaged' && cond !== 'in_repair' && cond !== 'missing'
        );
        return {
          ...it,
          passed,
          result: (isChecked ? (passed ? 'ok' : 'violation') : 'na') as 'ok' | 'violation' | 'na',
        };
      });

      const checkedCount = normalized.filter((x) => x.countedQty !== undefined).length;
      const matchedCount = normalized.filter((x) => x.passed).length;
      const denom = normalized.length || 1;
      const scorePct = Math.round((matchedCount / denom) * 100);
      const findingsCount = normalized.filter((x) => !x.passed).length;

      const updated: ErpInspection = {
        ...existing,
        items: normalized,
        scorePct,
        riskPct: Math.max(0, 100 - scorePct),
        findingsCount: checkedCount === 0 ? normalized.length : findingsCount,
      };
      tx.set('erp_inspections', updated.id, updated);
      return updated;
    });
  }

  /** Превключва ревизията в режим „Доброяване“ (повторна проверка само на разминаванията) */
  async startMachineInventoryRecount(
    ctx: ActorContext,
    input: { inspectionId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Ревизията не е намерена.');
      if (existing.status === 'completed') {
        throw new ValidationError('Финализирана ревизия не може да влиза в доброяване.');
      }

      const discrepancies = existing.items.filter(
        (it) =>
          it.countedQty === undefined ||
          Number(it.countedQty) !== Number(it.expectedQty ?? 1) ||
          it.machineCondition === 'damaged' ||
          it.machineCondition === 'in_repair' ||
          it.machineCondition === 'missing'
      );
      if (discrepancies.length === 0) {
        throw new ValidationError('Няма позиции с разминаване или непреброени машини за доброяване.');
      }

      const nextRound = (existing.recountRound || 1) + 1;
      const itemsWithHistory = existing.items.map((it) => ({
        ...it,
        round1Qty: it.round1Qty !== undefined ? it.round1Qty : it.countedQty,
      }));

      const updated: ErpInspection = {
        ...existing,
        status: 'recount',
        recountRound: nextRound,
        items: itemsWithHistory,
      };
      tx.set('erp_inspections', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_RECOUNT_START',
        module: 10,
        entityType: 'inspection',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: `кръг=${existing.recountRound || 1}`,
        afterSummary: `кръг=${nextRound}, позиции за доброяване=${discrepancies.length}`,
      });
      return updated;
    });
  }

  /** Преотваря вече приключен протокол за доброяване (Кръг N+1), запазвайки всички преброени машини */
  async reopenMachineInventoryForRecount(
    ctx: ActorContext,
    input: { inspectionId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Протоколът не е намерен.');
      if (existing.archived) {
        throw new ValidationError('Архивиран протокол не може да бъде преотварян.');
      }

      const prevRound = existing.recountRound || 1;
      const nextRound = prevRound + 1;
      const itemsWithHistory = existing.items.map((it) => ({
        ...it,
        round1Qty: it.round1Qty !== undefined ? it.round1Qty : it.countedQty,
      }));
      const remainingCount = itemsWithHistory.filter(
        (it) =>
          it.countedQty === undefined ||
          Number(it.countedQty) !== Number(it.expectedQty ?? 1) ||
          it.machineCondition === 'damaged' ||
          it.machineCondition === 'in_repair' ||
          it.machineCondition === 'missing'
      ).length;

      const reopened: ErpInspection = {
        ...existing,
        status: 'recount',
        recountRound: nextRound,
        completedAt: undefined,
        completedBy: undefined,
        items: itemsWithHistory,
      };
      tx.set('erp_inspections', reopened.id, reopened);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_REOPEN_RECOUNT',
        module: 10,
        entityType: 'inspection',
        entityId: reopened.id,
        entityLabel: reopened.code,
        siteId: reopened.siteId,
        beforeSummary: `статус=${existing.status}, кръг=${prevRound}`,
        afterSummary: `статус=recount, кръг=${nextRound}, за проверка=${remainingCount}`,
      });
      return reopened;
    });
  }

  /** Заключва ревизията на машини като приключена и я вписва в одитния лог */
  async finalizeMachineInventory(
    ctx: ActorContext,
    input: { inspectionId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Ревизията не е намерена.');
      if (existing.status === 'completed') {
        return existing;
      }

      const ts = nowIso();
      const normalized = existing.items.map((it) => {
        const expected = Number(it.expectedQty ?? 1);
        const isChecked = it.countedQty !== undefined && Number.isFinite(Number(it.countedQty));
        const matches = isChecked && Number(it.countedQty) === expected;
        const ok = Boolean(
          matches &&
            it.machineCondition !== 'damaged' &&
            it.machineCondition !== 'in_repair' &&
            it.machineCondition !== 'missing'
        );
        return {
          ...it,
          passed: ok,
          result: (ok ? 'ok' : 'violation') as 'ok' | 'violation',
        };
      });

      const matched = normalized.filter((x) => x.passed).length;
      const discrepancies = normalized.filter((x) => !x.passed).length;
      const scorePct = Math.round((matched / (normalized.length || 1)) * 100);

      const finalized: ErpInspection = {
        ...existing,
        items: normalized,
        status: 'completed',
        scorePct,
        riskPct: Math.max(0, 100 - scorePct),
        findingsCount: discrepancies,
        completedAt: ts,
        completedBy: ctx.actorName,
      };
      tx.set('erp_inspections', finalized.id, finalized);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_COMPLETED',
        module: 10,
        entityType: 'inspection',
        entityId: finalized.id,
        entityLabel: finalized.code,
        siteId: finalized.siteId,
        beforeSummary: `статус=${existing.status}, кръг=${existing.recountRound || 1}`,
        afterSummary: `приключена, съвпадащи=${matched}/${normalized.length}, разминавания=${discrepancies}`,
      });
      return finalized;
    });
  }

  /**
   * Нулира активна чернова/доброяване на машинна ревизия (започване начисто от 0 / N на обекта),
   * като опреснява и моментната снимка спрямо текущите активни машини на обекта.
   */
  async resetMachineInventory(
    ctx: ActorContext,
    input: { inspectionId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    const dmaAssets = await this.repo.listAll<ErpDmaAsset>('erp_dma');

    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Ревизията не е намерена.');
      if (existing.status === 'completed') {
        throw new ValidationError('Финализирана ревизия не може да се нулира. Стартирайте нова ревизия.');
      }

      const siteMachines = dmaAssets
        .filter((d) => !d.archived && d.siteId === existing.siteId)
        .sort((a, b) => a.inventoryNo.localeCompare(b.inventoryNo, 'bg', { numeric: true }));

      const freshItems: ErpInspectionItem[] =
        siteMachines.length > 0
          ? siteMachines.map((m, idx) => {
              const expected = Number(m.expectedQty ?? 1);
              return {
                id: m.id,
                itemId: m.id,
                sectionCode: String(idx + 1),
                sectionTitle: m.equipmentCategory || 'Машини и инструменти',
                section: m.equipmentCategory || 'Машини и инструменти',
                label: m.name,
                inventoryCode: m.inventoryNo,
                machineCategory: m.equipmentCategory || 'Машини и инструменти',
                unit: m.unit || 'бр.',
                expectedQty: expected,
                countedQty: undefined,
                machineCondition: undefined,
                passed: false,
                photos: [],
              };
            })
          : existing.items.map((it) => ({
              id: it.id,
              itemId: it.itemId,
              sectionCode: it.sectionCode,
              sectionTitle: it.sectionTitle,
              section: it.section,
              label: it.label,
              inventoryCode: it.inventoryCode,
              machineCategory: it.machineCategory,
              unit: it.unit || 'бр.',
              expectedQty: Number(it.expectedQty ?? 1),
              countedQty: undefined,
              machineCondition: undefined,
              passed: false,
              photos: [],
            }));

      const prevChecked = existing.items.filter((x) => x.countedQty !== undefined).length;
      const resetDoc: ErpInspection = {
        ...existing,
        items: freshItems,
        status: 'draft',
        recountRound: 1,
        scorePct: 0,
        riskPct: 100,
        findingsCount: freshItems.length,
        createdAt: nowIso(),
      };
      tx.set('erp_inspections', resetDoc.id, resetDoc);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_RESET',
        module: 10,
        entityType: 'inspection',
        entityId: resetDoc.id,
        entityLabel: resetDoc.code,
        siteId: resetDoc.siteId,
        beforeSummary: `проверени преди нулиране: ${prevChecked}/${existing.items.length}`,
        afterSummary: `започната отначало: 0/${freshItems.length} позиции`,
      });
      return resetDoc;
    });
  }

  /**
   * Отказва тестова чернова или архивира тестова приключена ревизия на машини.
   */
  async archiveMachineInventory(
    ctx: ActorContext,
    input: { inspectionId: string }
  ): Promise<ErpInspection> {
    const effective = assertAuthorized(ctx, 'create_inspection', 10);
    return this.runOriginTx(ctx, async (tx) => {
      const existing = await tx.get<ErpInspection>('erp_inspections', input.inspectionId);
      if (!existing) throw new NotFoundError('Ревизията не е намерена.');
      const updated: ErpInspection = {
        ...existing,
        archived: true,
      };
      tx.set('erp_inspections', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'MACHINE_INVENTORY_ARCHIVE',
        module: 10,
        entityType: 'inspection',
        entityId: updated.id,
        entityLabel: updated.code,
        siteId: updated.siteId,
        beforeSummary: `статус: ${existing.status}`,
        afterSummary: 'архивирана ревизия на машини',
      });
      return updated;
    });
  }

  async updateGlobalSettings(
    ctx: ActorContext,
    patch: Partial<GlobalSettings>
  ): Promise<GlobalSettings> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'update_settings',
      10,
      'Глобалните настройки на системата се променят само от Ръководител ОКД (Администратор).',
      settingsSnapshot
    );
    return this.runOriginTx(ctx, async (tx) => {
      const current = await this.loadSettings(tx);
      const next: GlobalSettings = {
        ...current,
        ...patch,
        companyName:
          patch.companyProfile?.legalName?.trim() ||
          patch.companyName ||
          current.companyName,
        companyProfile: patch.companyProfile
          ? { ...(current.companyProfile || {}), ...patch.companyProfile }
          : current.companyProfile,
        numberingPrefixes: patch.numberingPrefixes
          ? { ...(current.numberingPrefixes || {}), ...patch.numberingPrefixes }
          : current.numberingPrefixes,
        taxRegimes: patch.taxRegimes !== undefined ? patch.taxRegimes : current.taxRegimes,
        roleMatrixOverrides:
          patch.roleMatrixOverrides !== undefined
            ? patch.roleMatrixOverrides
            : current.roleMatrixOverrides,
        lastUpdatedAt: nowIso(),
        lastUpdatedBy: ctx.actorName,
      };
      tx.set('erp_meta', 'config', next);

      const changedKeys = (Object.keys(patch) as Array<keyof GlobalSettings>)
        .filter((k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]))
        .map((k) => `${String(k)}: ${JSON.stringify(current[k])} → ${JSON.stringify(next[k])}`)
        .slice(0, 6);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_GLOBAL_SETTINGS',
        module: 10,
        entityType: 'settings',
        entityId: 'config',
        entityLabel: 'Глобални системни настройки',
        beforeSummary: `mode=${current.mode}, limit=${current.defaultLimitMode}, warn=${current.kssWarnThresholdPct}%`,
        afterSummary: changedKeys.length ? changedKeys.join(' | ') : `mode=${next.mode}, updated`,
      });
      return next;
    });
  }

  async updateSpecStatus(
    ctx: ActorContext,
    code: string,
    status: SpecImplStatus,
    notes?: string
  ): Promise<void> {
    const effective = assertAuthorized(
      ctx,
      'update_spec_status',
      10,
      'Само администраторът (Ръководител ОКД) може да променя статуса на функционалните точки.'
    );
    await this.runOriginTx(ctx, async (tx) => {
      const prev = await tx.get<{ status: SpecImplStatus; notes: string }>('erp_spec_progress', code);
      tx.set('erp_spec_progress', code, {
        code,
        status,
        notes: notes !== undefined ? notes : prev?.notes || '',
        verifiedBy: ctx.actorName,
        updatedAt: nowIso(),
      });
      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SPEC_STATUS',
        module: 10,
        entityType: 'spec',
        entityId: code,
        entityLabel: `Точка ТЗ ${code}`,
        beforeSummary: `status=${prev?.status || 'pending'}`,
        afterSummary: `status=${status}`,
      });
    });
  }

  // =========================================================================
  // СКЛАДОВИ РЕЗЕРВАЦИИ ПО ЗАЯВКИ (reservedQty)
  // =========================================================================
  private requestReservationLines(req: ErpRequest): Array<{ idx: number; materialId: string; qty: number }> {
    if (req.items && req.items.length > 0) {
      return req.items.map((it, idx) => ({
        idx,
        materialId: it.materialId,
        qty: Number(it.qtyRequested ?? it.qtyOrdered ?? it.qtyIssued ?? 0),
      }));
    }
    return [{ idx: -1, materialId: req.materialId, qty: Number(req.quantity || 0) }];
  }

  /** Освобождава оставащата резервация по заявката (без reservedQty да пада под 0). Не записва заявката. */
  private async releaseReservationInTx(
    tx: ErpTx,
    req: ErpRequest
  ): Promise<{ request: ErpRequest; releasedQty: number }> {
    const whId = req.reservedWarehouseId;
    const total = Number(req.reservedQty || 0);
    if (!whId || total <= 0) return { request: req, releasedQty: 0 };
    const byMat = new Map<string, number>();
    if (req.items && req.items.length > 0) {
      for (const it of req.items) {
        const r = Number(it.reservedQty || 0);
        if (r > 0) byMat.set(it.materialId, round2((byMat.get(it.materialId) || 0) + r));
      }
    } else {
      byMat.set(req.materialId, total);
    }
    let releasedQty = 0;
    for (const [matId, qty] of byMat.entries()) {
      const key = `${whId}__${matId}`;
      const inv = await tx.get<ErpInventoryBalance>('erp_inventory', key);
      if (!inv) continue;
      const nextReserved = Math.max(0, round2((inv.reservedQty || 0) - qty));
      releasedQty = round2(releasedQty + round2((inv.reservedQty || 0) - nextReserved));
      tx.set('erp_inventory', key, { ...inv, reservedQty: nextReserved });
    }
    const request: ErpRequest = {
      ...req,
      reservedWarehouseId: undefined,
      reservedQty: 0,
      items: req.items?.map((it) => ({ ...it, reservedQty: 0, reservedWarehouseId: undefined })),
    };
    return { request, releasedQty };
  }

  /**
   * Резервира свободните количества по заявка в Централен склад (или подаден склад):
   * min(заявено, max(0, наличност − вече резервирано)).
   */
  async reserveStockForRequest(
    ctx: ActorContext,
    input: { requestId: string; warehouseId?: string }
  ): Promise<{ request: ErpRequest; reservedQty: number }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'reserve_stock', undefined, undefined, settingsSnapshot);
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const req = await tx.get<ErpRequest>('erp_requests', input.requestId);
      if (!req) throw new NotFoundError('Заявката не е намерена.');
      if (req.archived) throw new ValidationError('Заявката е архивирана и не може да бъде резервирана.');
      if (Number(req.reservedQty || 0) > 0) {
        throw new ValidationError(
          `По заявка ${req.code} вече има резервация (${req.reservedQty}). Освободете я преди нова резервация.`
        );
      }
      const whId = input.warehouseId || 'WH-CS';
      const wh = await tx.get<ErpWarehouse>('erp_warehouses', whId);
      if (!wh) throw new NotFoundError('Складът за резервация не е намерен.');

      const lines = this.requestReservationLines(req);
      const invByMat = new Map<string, ErpInventoryBalance | null>();
      const reservedByIdx = new Map<number, number>();
      let total = 0;
      for (const ln of lines) {
        if (ln.qty <= 0) continue;
        const key = `${whId}__${ln.materialId}`;
        let inv = invByMat.get(ln.materialId);
        if (inv === undefined) {
          inv = await tx.get<ErpInventoryBalance>('erp_inventory', key);
        }
        if (!inv) {
          invByMat.set(ln.materialId, null);
          continue;
        }
        const free = Math.max(0, round2(inv.qty - (inv.reservedQty || 0)));
        const res = round2(Math.min(ln.qty, free));
        if (res <= 0) {
          invByMat.set(ln.materialId, inv);
          continue;
        }
        const nextInv: ErpInventoryBalance = { ...inv, reservedQty: round2((inv.reservedQty || 0) + res) };
        invByMat.set(ln.materialId, nextInv);
        reservedByIdx.set(ln.idx, res);
        total = round2(total + res);
      }
      if (total <= 0) {
        throw new ValidationError(`Няма свободна наличност в ${wh.name} за заявка ${req.code}.`);
      }
      for (const [matId, inv] of invByMat.entries()) {
        if (inv) tx.set('erp_inventory', `${whId}__${matId}`, inv);
      }
      const next: ErpRequest = {
        ...req,
        reservedWarehouseId: whId,
        reservedQty: total,
        items: req.items?.map((it, idx) => {
          const r = reservedByIdx.get(idx) || 0;
          return r > 0 ? { ...it, reservedQty: r, reservedWarehouseId: whId } : it;
        }),
      };
      tx.set('erp_requests', req.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'RESERVE_STOCK',
        module: 3,
        entityType: 'request',
        entityId: req.id,
        entityLabel: req.code,
        siteId: req.siteId,
        beforeSummary: 'reserved=0',
        afterSummary: `reserved=${total} в ${wh.code || wh.id}`,
      });
      return { request: next, reservedQty: total };
    });
  }

  /** Освобождава резервацията по заявка обратно в свободния буфер на склада. */
  async releaseRequestReservation(
    ctx: ActorContext,
    requestId: string,
    reason?: string
  ): Promise<ErpRequest> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'reserve_stock', undefined, undefined, settingsSnapshot);
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const req = await tx.get<ErpRequest>('erp_requests', requestId);
      if (!req) throw new NotFoundError('Заявката не е намерена.');
      const { request, releasedQty } = await this.releaseReservationInTx(tx, req);
      if (releasedQty <= 0 && Number(req.reservedQty || 0) <= 0) {
        throw new ValidationError(`По заявка ${req.code} няма активна резервация.`);
      }
      tx.set('erp_requests', req.id, request);
      this.pushAudit(tx, ctx, effective, {
        action: 'RELEASE_RESERVATION',
        module: 3,
        entityType: 'request',
        entityId: req.id,
        entityLabel: req.code,
        siteId: req.siteId,
        beforeSummary: `reserved=${req.reservedQty || 0} в ${req.reservedWarehouseId || '-'}`,
        afterSummary: `released=${releasedQty}`,
        reason: reason?.trim() || undefined,
      });
      return request;
    });
  }

  async archiveEntity(
    ctx: ActorContext,
    input: {
      collection: Extract<
        ErpCollectionName,
        | 'erp_sites'
        | 'erp_materials'
        | 'erp_dma'
        | 'erp_suppliers'
        | 'erp_contracts'
        | 'erp_subcontractors'
        | 'erp_requests'
        | 'erp_orders'
        | 'erp_deliveries'
        | 'erp_invoices'
        | 'erp_act19'
        | 'erp_claims'
      >;
      id: string;
      label: string;
      archived: boolean;
    }
  ): Promise<void> {
    const effective = assertAuthorized(ctx, 'archive_record', 10);
    await this.runOriginTx(ctx, async (tx) => {
      const docData = await tx.get<Record<string, unknown>>(input.collection, input.id);
      if (!docData) throw new NotFoundError('Записът не е намерен.');
      let nextDoc: Record<string, unknown> = { ...docData, archived: input.archived };
      // Архивирана/отменена заявка освобождава автоматично оставащата складова резервация
      if (input.collection === 'erp_requests' && input.archived) {
        const released = await this.releaseReservationInTx(tx, docData as unknown as ErpRequest);
        if (released.releasedQty > 0) {
          nextDoc = { ...(released.request as unknown as Record<string, unknown>), archived: true };
        }
      }
      tx.set(input.collection, input.id, nextDoc);
      this.pushAudit(tx, ctx, effective, {
        action: input.archived ? 'ARCHIVE_RECORD' : 'RESTORE_RECORD',
        module: 10,
        entityType: input.collection,
        entityId: input.id,
        entityLabel: input.label,
        beforeSummary: `archived=${Boolean(docData.archived)}`,
        afterSummary: `archived=${input.archived}`,
      });
    });
  }

  /**
   * Начално зареждане на наличност в Централния склад от справка на външна складова програма.
   * Разрешено ЕДИНСТВЕНО на собственика. Стъпки:
   * 1) преименува склада (по избор);
   * 2) нулира всички наличности в склада, които ги няма във файла (с движение „корекция“);
   * 3) за всеки ред намира артикул по баркод или точно име, иначе създава нов в номенклатурата;
   * 4) задава наличността точно равна на количеството от файла (повторното пускане не дублира).
   * Записът е на части (до 120 артикула на транзакция), за да се спазят лимитите на базата.
   */
  async importOpeningStock(
    ctx: ActorContext,
    input: {
      warehouseId?: string;
      renameWarehouseTo?: string;
      items: OpeningStockItem[];
      sourceFileName?: string;
    },
    onProgress?: (done: number, total: number) => void
  ): Promise<{
    warehouseId: string;
    warehouseName: string;
    createdMaterials: number;
    matchedMaterials: number;
    zeroedBalances: number;
    stockedItems: number;
    totalQty: number;
  }> {
    if (!isErpOwnerActor(ctx)) {
      throw new PermissionError('Началното зареждане на наличност е разрешено само на собственика на системата.');
    }
    const effective = resolveEffectiveRole(ctx);
    const items = (input.items || []).filter((it) => it && it.name?.trim() && Number(it.qty) > 0);
    if (!items.length) {
      throw new ValidationError('Файлът не съдържа артикули с положително количество.');
    }

    const [materials, warehouses, inventory, users] = await Promise.all([
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
      this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
      this.repo.listAll<ErpUser>('erp_users'),
    ]);

    const warehouse =
      warehouses.find((w) => w.id === (input.warehouseId || 'WH-CS')) ||
      warehouses.find((w) => w.type === 'central' && !w.archived);
    if (!warehouse) {
      throw new NotFoundError('Централният склад не е намерен.');
    }
    const nextWarehouseName = input.renameWarehouseTo?.trim() || warehouse.name;
    const ts = nowIso();
    const sourceLabel = input.sourceFileName?.trim() || 'справка за наличност';
    const refDoc = `НАЧ-НАЛ-${ts.slice(0, 10)}`;

    const activeBuyer = users.find((u) => u.role === 'buyer' && u.active !== false && !u.archived);
    const buyerLabel = activeBuyer ? `${activeBuyer.name} (${activeBuyer.department})` : 'Баер в ПТО';

    // Съпоставяне с номенклатурата: по баркод, после по точно име (без значение от главни букви)
    const byBarcode = new Map<string, ErpMaterial>();
    const byName = new Map<string, ErpMaterial>();
    for (const m of materials) {
      if (m.archived) continue;
      if (m.barcode?.trim()) byBarcode.set(m.barcode.trim(), m);
      byName.set(m.name.trim().toLowerCase(), m);
    }
    const knownCodes: Array<Pick<ErpMaterial, 'code'>> = materials.map((m) => ({ code: m.code }));

    const plan: Array<{ item: OpeningStockItem; material: ErpMaterial; isNew: boolean }> = [];
    let createdMaterials = 0;
    let matchedMaterials = 0;
    for (const item of items) {
      const barcode = item.barcode?.trim() || undefined;
      const existing =
        (barcode ? byBarcode.get(barcode) : undefined) || byName.get(item.name.trim().toLowerCase());
      if (existing) {
        matchedMaterials += 1;
        const updated: ErpMaterial = {
          ...existing,
          barcode: barcode || existing.barcode,
          recordOrigin: 'live',
        };
        plan.push({ item, material: updated, isNew: false });
        continue;
      }
      const category = guessOpeningStockCategory(item);
      const code = nextMaterialCode(knownCodes, category, undefined, item.name);
      knownCodes.push({ code });
      const mat: ErpMaterial = {
        id: uid('MAT'),
        code,
        name: item.name.trim(),
        itemKind: item.itemKind,
        category,
        productGroup: item.itemKind === 'dma' ? 'Машини и инструменти' : undefined,
        unit: item.unit || 'бр',
        unitPriceEur: 0,
        buyerUserId: activeBuyer?.id,
        buyerRoleOwner: buyerLabel,
        approvedBrands: [],
        minStockAlert: 0,
        supplierMappings: [],
        barcode,
        recordOrigin: 'live',
      };
      byName.set(mat.name.toLowerCase(), mat);
      if (barcode) byBarcode.set(barcode, mat);
      createdMaterials += 1;
      plan.push({ item, material: mat, isNew: true });
    }

    const importedMaterialIds = new Set(plan.map((p) => p.material.id));
    const balancesToZero = inventory.filter(
      (b) => b.warehouseId === warehouse.id && !importedMaterialIds.has(b.materialId) && (b.qty || 0) !== 0
    );

    // 1) Преименуване на склада и нулиране на старите (тестови) наличности
    let zeroedBalances = 0;
    const ZERO_CHUNK = 150;
    for (let i = 0; i < Math.max(1, balancesToZero.length); i += ZERO_CHUNK) {
      const chunk = balancesToZero.slice(i, i + ZERO_CHUNK);
      await this.runOriginTx(ctx, async (tx) => {
        if (i === 0) {
          if (nextWarehouseName !== warehouse.name) {
            tx.set('erp_warehouses', warehouse.id, { ...warehouse, name: nextWarehouseName });
          }
          this.pushAudit(tx, ctx, effective, {
            action: 'OPENING_STOCK_START',
            module: 2,
            entityType: 'warehouse',
            entityId: warehouse.id,
            entityLabel: `${warehouse.code} · ${nextWarehouseName}`,
            beforeSummary: `име=${warehouse.name}, наличности за нулиране=${balancesToZero.length}`,
            afterSummary: `име=${nextWarehouseName}, артикули във файла=${plan.length}, файл=${sourceLabel}`,
          });
        }
        for (const bal of chunk) {
          const delta = round2(-(bal.qty || 0));
          tx.set('erp_inventory', bal.id, {
            ...bal,
            qty: 0,
            reservedQty: 0,
            totalValueEur: 0,
            lastMovementAt: ts,
          });
          const mov: ErpStockMovement = {
            id: uid('MOV'),
            type: 'inventory_adjustment',
            materialId: bal.materialId,
            warehouseId: warehouse.id,
            qtyDelta: delta,
            balanceAfter: 0,
            unit: bal.unit,
            unitCostEur: bal.avgUnitCostEur || 0,
            totalCostEur: round2(delta * (bal.avgUnitCostEur || 0)),
            referenceDoc: refDoc,
            reason: 'Нулиране на тестова наличност преди начално зареждане',
            actorName: ctx.actorName,
            actorRole: effective,
            clientCapturedAt: ts,
            createdAt: ts,
          };
          tx.set('erp_stock_movements', mov.id, mov);
          zeroedBalances += 1;
        }
      });
    }

    // 2) Номенклатура и наличности от файла
    const balanceById = new Map(inventory.map((b) => [b.id, b]));
    const ITEM_CHUNK = 120;
    let stockedItems = 0;
    let totalQty = 0;
    for (let i = 0; i < plan.length; i += ITEM_CHUNK) {
      const chunk = plan.slice(i, i + ITEM_CHUNK);
      await this.runOriginTx(ctx, async (tx) => {
        for (const { item, material, isNew } of chunk) {
          tx.set('erp_materials', material.id, material);
          const invKey = `${warehouse.id}__${material.id}`;
          const prev = balanceById.get(invKey);
          const prevQty = prev?.qty || 0;
          const targetQty = round2(Number(item.qty));
          const avgCost = prev?.avgUnitCostEur ?? material.unitPriceEur ?? 0;
          const nextInv: ErpInventoryBalance = {
            id: invKey,
            warehouseId: warehouse.id,
            materialId: material.id,
            qty: targetQty,
            reservedQty: prev?.reservedQty && prev.reservedQty <= targetQty ? prev.reservedQty : 0,
            unit: material.unit,
            lastMovementAt: ts,
            avgUnitCostEur: avgCost,
            totalValueEur: round2(targetQty * avgCost),
            recordOrigin: 'live',
          };
          tx.set('erp_inventory', invKey, nextInv);
          const delta = round2(targetQty - prevQty);
          if (delta !== 0) {
            const mov: ErpStockMovement = {
              id: uid('MOV'),
              type: 'inventory_adjustment',
              materialId: material.id,
              warehouseId: warehouse.id,
              qtyDelta: delta,
              balanceAfter: targetQty,
              unit: material.unit,
              unitCostEur: avgCost,
              totalCostEur: round2(delta * avgCost),
              referenceDoc: refDoc,
              reason: `Начална наличност от ${sourceLabel}${isNew ? ' (нов артикул)' : ''}`,
              actorName: ctx.actorName,
              actorRole: effective,
              clientCapturedAt: ts,
              createdAt: ts,
            };
            tx.set('erp_stock_movements', mov.id, { ...mov, recordOrigin: 'live' });
          }
          stockedItems += 1;
          totalQty += targetQty;
        }
      });
      onProgress?.(Math.min(i + ITEM_CHUNK, plan.length), plan.length);
    }

    await this.runOriginTx(ctx, async (tx) => {
      this.pushAudit(tx, ctx, effective, {
        action: 'OPENING_STOCK_IMPORT',
        module: 2,
        entityType: 'warehouse',
        entityId: warehouse.id,
        entityLabel: `${warehouse.code} · ${nextWarehouseName}`,
        beforeSummary: `нулирани наличности=${zeroedBalances}`,
        afterSummary: `артикули=${stockedItems}, нови=${createdMaterials}, съществуващи=${matchedMaterials}, общо к-во=${round2(totalQty)}`,
        reason: `Начална наличност от ${sourceLabel}`,
      });
    });

    return {
      warehouseId: warehouse.id,
      warehouseName: nextWarehouseName,
      createdMaterials,
      matchedMaterials,
      zeroedBalances,
      stockedItems,
      totalQty: round2(totalQty),
    };
  }

  async addDrawingRevision(
    ctx: ActorContext,
    input: {
      siteId: string;
      code: string;
      discipline: string;
      levelLabel?: string;
      revision: string;
      title: string;
      changeReason?: string;
      fileName?: string;
      fileUrl?: string;
      fileStoragePath?: string;
    }
  ): Promise<ErpDrawingRevision> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'add_drawing_revision', 2, undefined, settingsSnapshot);
    if (!input.code.trim() || !input.title.trim()) {
      throw new ValidationError('Код, дисциплина и заглавие на чертежа са задължителни.');
    }
    const existingDrawings = await this.repo.listAll<ErpDrawingRevision>('erp_drawings');
    const normalizedCode = input.code.trim().toUpperCase();
    return this.runOriginTx(ctx, async (tx) => {
      let deactivatedCount = 0;
      for (const prev of existingDrawings) {
        if (prev.siteId === input.siteId && prev.code.toUpperCase() === normalizedCode && prev.isCurrent) {
          tx.set('erp_drawings', prev.id, { ...prev, isCurrent: false });
          deactivatedCount += 1;
        }
      }

      const drw: ErpDrawingRevision = {
        id: uid('DRW'),
        code: normalizedCode,
        siteId: input.siteId,
        discipline: input.discipline.trim() || 'Конструкции',
        levelLabel: input.levelLabel?.trim() || undefined,
        revision: input.revision.trim() || 'Rev. 01',
        title: input.title.trim(),
        changeReason: input.changeReason?.trim() || undefined,
        fileName: input.fileName?.trim() || undefined,
        fileUrl: input.fileUrl?.trim() || undefined,
        fileStoragePath: input.fileStoragePath?.trim() || undefined,
        uploadedBy: ctx.actorName,
        uploadedAt: nowIso().slice(0, 10),
        isCurrent: true,
      };
      tx.set('erp_drawings', drw.id, drw);

      this.pushNotification(tx, {
        icon: 'doc',
        tone: 'amber',
        title: `Нов актуален чертеж ${drw.code} (${drw.revision})`,
        desc: `${drw.title} - ${deactivatedCount} предходни ревизии са маркирани като невалидни.`,
        module: 2,
        siteId: drw.siteId,
        entityType: 'drawing',
        entityId: drw.id,
        ownerRole: 'site_manager',
        ownerName: 'Технически ръководител',
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'ADD_DRAWING_REVISION',
        module: 2,
        entityType: 'drawing',
        entityId: drw.id,
        entityLabel: `${drw.code} (${drw.revision})`,
        siteId: drw.siteId,
        beforeSummary: `deactivatedOld=${deactivatedCount}`,
        afterSummary: `${drw.title} · ${drw.revision} (isCurrent=true)`,
      });
      return drw;
    });
  }

  async updateKssLimit(
    ctx: ActorContext,
    input: { kssId: string; limitQty: number; limitMode: 'soft' | 'hard' }
  ): Promise<ErpKssLimit> {
    const effective = assertAuthorized(ctx, 'update_kss_limit', 2);
    if (input.limitQty < 0) throw new ValidationError('Лимитът не може да бъде отрицателен.');
    return this.runOriginTx(ctx, async (tx) => {
      const kss = await tx.get<ErpKssLimit>('erp_kss', input.kssId);
      if (!kss) throw new NotFoundError('КСС лимитът не е намерен.');
      const next: ErpKssLimit = {
        ...kss,
        limitQty: Number(input.limitQty),
        unlockedQty: Math.min(Number(input.limitQty), kss.unlockedQty),
        limitMode: input.limitMode,
      };
      tx.set('erp_kss', kss.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_KSS_LIMIT',
        module: 2,
        entityType: 'kss',
        entityId: kss.id,
        entityLabel: kss.kssCode,
        siteId: kss.siteId,
        beforeSummary: `limit=${kss.limitQty}, mode=${kss.limitMode}`,
        afterSummary: `limit=${next.limitQty}, mode=${next.limitMode}`,
      });
      return next;
    });
  }

  async markAllNotificationsRead(ctx: ActorContext): Promise<void> {
    const list = await this.repo.listAll<ErpNotification>('erp_notifications');
    await this.runOriginTx(ctx, async (tx) => {
      for (const n of list) {
        if (!n.read) {
          tx.set('erp_notifications', n.id, { ...n, read: true });
        }
      }
      this.pushAudit(tx, ctx, resolveEffectiveRole(ctx), {
        action: 'ACK_ALL_NOTIFICATIONS',
        module: 10,
        entityType: 'notification',
        entityId: 'all',
        entityLabel: 'Известия и аларми',
        beforeSummary: `unread=${list.filter((n) => !n.read).length}`,
        afterSummary: 'all marked read',
      });
    });
  }

  async resolveNotification(
    ctx: ActorContext,
    input: { notificationId: string; resolutionNote: string }
  ): Promise<ErpNotification> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'resolve_alarm', 10, undefined, settingsSnapshot);
    if (!input.resolutionNote.trim()) {
      throw new ValidationError('Въведете действие/решение за затваряне на алармата (10.1).');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const ntf = await tx.get<ErpNotification>('erp_notifications', input.notificationId);
      if (!ntf) throw new NotFoundError('Алармата не е намерена.');
      const next: ErpNotification = {
        ...ntf,
        read: true,
        resolved: true,
        resolvedBy: ctx.actorName,
        resolutionNote: input.resolutionNote.trim(),
        resolvedAt: nowIso(),
      };
      tx.set('erp_notifications', ntf.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'RESOLVE_ALARM_10_1',
        module: ntf.module || 10,
        entityType: 'notification',
        entityId: ntf.id,
        entityLabel: ntf.title,
        siteId: ntf.siteId,
        beforeSummary: `resolved=${Boolean(ntf.resolved)}, severity=${ntf.severity || 'high'}`,
        afterSummary: `resolved=true, note=${next.resolutionNote}`,
      });
      return next;
    });
  }

  async reconcileBankPayments(
    ctx: ActorContext,
    input: {
      invoiceId: string;
      bankRef: string;
      paidAmountEur: number;
      paidAt?: string;
      cashPayment?: boolean;
    }
  ): Promise<ErpInvoice> {
    const effective = assertAuthorized(ctx, 'reconcile_bank', 3);
    if (!(Number(input.paidAmountEur) > 0)) {
      throw new ValidationError('Платената сума трябва да е > 0.');
    }

    // Предварителна проверка за одобрение (ТЗ v7.2, т. 10.6): ако фактурата е неодобрена или блокирана,
    // записваме критична аларма UNAPPROVED_PAYMENT_DETECTED и одитен запис в самостоятелна транзакция
    // преди да откажем осчетоводяването, за да не се изгубят при rollback!
    const allInvoices = await this.repo.listAll<ErpInvoice>('erp_invoices');
    const preInv = allInvoices.find((i) => i.id === input.invoiceId);
    if (preInv && !isInvoiceApprovedForPayment(preInv)) {
      const reasonBg =
        preInv.paymentStatus === 'blocked_claim'
          ? 'блокирана с рекламация'
          : preInv.threeWayMatch.status === 'mismatch_hold'
            ? 'задържана при тройна сверка (mismatch_hold)'
            : preInv.threeWayMatch.status !== 'matched'
              ? `незавършена тройна сверка (${preInv.threeWayMatch.status})`
              : 'неодобрена за плащане (approvalStatus=unapproved)';
      const refLabel = input.bankRef.trim() || 'BANK-MANUAL';
      await this.runOriginTx({ ...ctx, idempotencyKey: undefined }, async (auditTx) => {
        this.pushNotification(auditTx, {
          icon: 'alert',
          tone: 'red',
          severity: 'critical',
          ownerRole: 'okd',
          ownerName: 'ОКД / Финанси',
          title: `UNAPPROVED_PAYMENT_DETECTED: Опит за плащане по ${preInv.number}`,
          desc: `Банков превод ${refLabel} (€${round2(input.paidAmountEur)}) съвпада с фактура ${preInv.number}, която е ${reasonBg}. Фактурата НЕ е затворена - изисква ръчна проверка от ОКД/Финанси (т. 10.6).`,
          module: 3,
          siteId: preInv.siteAllocations[0]?.siteId,
          entityType: 'invoice',
          entityId: preInv.id,
        });
        this.pushAudit(auditTx, ctx, effective, {
          action: 'UNAPPROVED_PAYMENT_DETECTED',
          module: 3,
          entityType: 'invoice',
          entityId: preInv.id,
          entityLabel: `${preInv.number} (${refLabel})`,
          siteId: preInv.siteAllocations[0]?.siteId,
          beforeSummary: `3way=${preInv.threeWayMatch.status}, approval=${preInv.approvalStatus || 'unapproved'}, payment=${preInv.paymentStatus}`,
          afterSummary: `BLOCKED (requiresManualReview=true, alarm=UNAPPROVED_PAYMENT_DETECTED, attemptedPaid=€${round2(input.paidAmountEur)})`,
          reason: `Засечено банково плащане по неодобрена/блокирана фактура: ${reasonBg}`,
          flagAnomaly: true,
        });
      });
      throw new ValidationError(
        `UNAPPROVED_PAYMENT_DETECTED: Фактура ${preInv.number} е ${reasonBg} и НЕ може да бъде маркирана като платена. Изпратена е критична аларма към ОКД/Финанси.`
      );
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
      if (!inv) throw new NotFoundError('Фактурата не е намерена.');
      if (!isInvoiceApprovedForPayment(inv)) {
        throw new ValidationError(
          `UNAPPROVED_PAYMENT_DETECTED: Фактура ${inv.number} не е одобрена за плащане и не може да бъде затворена автоматично.`
        );
      }
      const trimmedRef = input.bankRef.trim();
      const paySettings = await this.loadSettings(tx);
      this.assertPeriodOpen(
        paySettings,
        input.paidAt || ctx.clientCapturedAt,
        `Плащането по фактура ${inv.number}`
      );
      const gross = round2(getInvoiceGrossAmount(inv));
      const prevPaid = round2(
        inv.paidAmountEur ?? (inv.paymentStatus === 'paid_bank' ? gross : 0)
      );
      const payAmount = round2(Number(input.paidAmountEur));
      const nextPaid = round2(prevPaid + payAmount);
      if (nextPaid > gross + 0.01) {
        throw new ValidationError(
          `Надплащане по фактура ${inv.number}: общо дължимо €${gross}, вече платено €${prevPaid}, ново плащане €${payAmount} (остатък €${round2(Math.max(0, gross - prevPaid))}).`
        );
      }
      const remaining = round2(Math.max(0, gross - nextPaid));
      const resolvedRef =
        !trimmedRef || trimmedRef.toUpperCase() === 'AUTO'
          ? await this.nextDocCode(tx, input.cashPayment ? 'РКО' : 'ПЛ', {
              mode: 'continuous',
              padWidth: 6,
            })
          : trimmedRef;
      const fullyPaid = remaining <= 0.01;
      const next: ErpInvoice = {
        ...inv,
        paymentStatus: fullyPaid ? 'paid_bank' : 'partially_paid',
        bankBatchRef: resolvedRef,
        paidAmountEur: nextPaid,
        remainingAmountEur: fullyPaid ? 0 : remaining,
        paymentHistory: [
          ...(inv.paymentHistory || []),
          {
            id: uid('PAY'),
            date: (input.paidAt || nowIso()).slice(0, 10),
            amountEur: payAmount,
            bankRef: resolvedRef,
            ...(input.cashPayment ? { cashPayment: true } : {}),
            actorName: ctx.actorName,
          },
        ],
      };
      tx.set('erp_invoices', inv.id, next);

      this.pushNotification(tx, {
        icon: 'check',
        tone: 'blue',
        title: fullyPaid
          ? `Платена фактура ${inv.number}`
          : `Частично платена фактура ${inv.number}`,
        desc: fullyPaid
          ? `Банкова референция ${next.bankBatchRef} · €${payAmount}`
          : `Банкова референция ${next.bankBatchRef} · платени €${nextPaid} от €${gross}, остатък €${remaining}`,
        module: 3,
        entityType: 'invoice',
        entityId: inv.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'RECONCILE_BANK_PAYMENT',
        module: 3,
        entityType: 'invoice',
        entityId: inv.id,
        entityLabel: `${inv.number} (${next.bankBatchRef})`,
        beforeSummary: `paymentStatus=${inv.paymentStatus}, paid=€${prevPaid}`,
        afterSummary: `paymentStatus=${next.paymentStatus}, bankBatchRef=${next.bankBatchRef}, paid=€${nextPaid}, remaining=€${next.remainingAmountEur}`,
      });
      return next;
    });
  }

  async importBankFileBatch(
    ctx: ActorContext,
    input: {
      batchDate: string;
      fileName: string;
      autoConfirmClean?: boolean;
      checkPhysicalOriginal?: boolean;
      rows: Array<{
        txDate?: string;
        bankRef: string;
        counterparty: string;
        iban: string;
        amountEur: number;
        reasonText: string;
        matchedInvoiceIds?: string[];
        allocationType?: 'exact' | 'group' | 'partial' | 'unmatched';
      }>;
    }
  ): Promise<ErpBankBatch> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'manage_bank_batch', 3, undefined, settingsSnapshot);
    if (!input.rows.length) {
      throw new ValidationError('Банковият файл не съдържа редове за разчитане (3.7).');
    }

    const rawInvoices = await this.repo.listAll<ErpInvoice>('erp_invoices');
    const suppliers = await this.repo.listAll<ErpSupplier>('erp_suppliers');
    const supTerms = new Map(suppliers.map((s) => [s.id, s.paymentTermsDays]));
    const invoices = rawInvoices.map((inv) =>
      normalizeInvoiceVat(
        inv,
        supTerms.get(inv.supplierId) ?? settingsSnapshot.defaultPaymentTermsDays ?? 30,
        settingsSnapshot.taxRegimes
      )
    );
    const autoConfirmClean = input.autoConfirmClean !== false;
    const enforceOriginalCheck =
      settingsSnapshot.requirePhysicalOriginalBeforeBankPay === false
        ? false
        : (input.checkPhysicalOriginal ?? !autoConfirmClean);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const processedRows: ErpBankBatchRow[] = [];
      let alarmCount = 0;

      for (let i = 0; i < input.rows.length; i += 1) {
        const raw = input.rows[i];
        let matchedIds = raw.matchedInvoiceIds?.length ? [...raw.matchedInvoiceIds] : [];
        let allocation = raw.allocationType;
        let aiConfidencePct = matchedIds.length > 0 ? 96 : 62;

        if (matchedIds.length === 0) {
          const reasonNorm = (raw.reasonText || '').toLowerCase();
          const partnerNorm = (raw.counterparty || '').toLowerCase();
          const ibanNorm = (raw.iban || '').replace(/\s+/g, '').toUpperCase();
          const matchedInv = invoices.find((inv) => {
            if (inv.archived) return false;
            const sup = suppliers.find((s) => s.id === inv.supplierId);
            const invDigits = inv.number.replace(/\D+/g, '');
            const tailDigits = invDigits.slice(-4);
            const reasonHasInv =
              reasonNorm.includes(inv.number.toLowerCase()) ||
              (tailDigits.length >= 4 && reasonNorm.includes(tailDigits));
            const invGross = getInvoiceGrossAmount(inv);
            const sameAmount = Math.abs(invGross - raw.amountEur) <= 1;
            const sameSupplier =
              (sup &&
                partnerNorm.includes(sup.name.split(' ')[0].toLowerCase())) ||
              (sup?.iban &&
                ibanNorm.length > 8 &&
                sup.iban.replace(/\s+/g, '').toUpperCase() === ibanNorm);
            return reasonHasInv || (sameAmount && Boolean(sameSupplier));
          });
          if (matchedInv) {
            matchedIds = [matchedInv.id];
            const invGross = getInvoiceGrossAmount(matchedInv);
            const isExactGross = Math.abs(invGross - raw.amountEur) <= 1;
            aiConfidencePct = isExactGross ? 98 : 88;
            allocation = isExactGross ? 'exact' : 'partial';
          } else {
            allocation = 'unmatched';
          }
        }

        let alarmType: ErpBankBatchRow['alarmType'];
        let alarmMessage: string | undefined;
        let requiresManualReview = false;
        const firstInv = matchedIds.length
          ? invoices.find((inv) => inv.id === matchedIds[0])
          : undefined;
        const expectedGross = firstInv ? getInvoiceGrossAmount(firstInv) : 0;
        const amountDiff = firstInv ? round2(Number(raw.amountEur) - expectedGross) : 0;

        if (!firstInv) {
          alarmType = 'no_invoice';
          alarmMessage =
            'Непознат контрагент или липсваща фактура в ERP — плащането изисква проверка от ОКД.';
          requiresManualReview = true;
          alarmCount += 1;
        } else if (firstInv.paymentStatus === 'paid_bank') {
          alarmType = 'double_payment';
          alarmMessage = `Фактура ${firstInv.number} вече е платена по банка (${firstInv.bankBatchRef || 'дублиран превод'}).`;
          requiresManualReview = true;
          alarmCount += 1;
        } else if (
          firstInv.paymentStatus === 'blocked_claim' ||
          firstInv.threeWayMatch.status === 'mismatch_hold' ||
          !isInvoiceApprovedForPayment(firstInv)
        ) {
          // ТЗ v7.2, т. 10.6: НИКОГА не затваряй тихо фактура само защото сумата съвпада!
          alarmType = 'UNAPPROVED_PAYMENT_DETECTED';
          requiresManualReview = true;
          alarmCount += 1;

          const holdDetail =
            firstInv.paymentStatus === 'blocked_claim'
              ? 'блокирана по активна рекламация (blocked_claim)'
              : firstInv.threeWayMatch.status === 'mismatch_hold'
                ? 'блокирана при тройна сверка (mismatch_hold)'
                : `неодобрена за плащане (3way=${firstInv.threeWayMatch.status}, approval=${firstInv.approvalStatus || 'unapproved'})`;
          alarmMessage = `КРИТИЧНА АЛАРМА: Фактура ${firstInv.number} е ${holdDetail}.`;

          this.pushNotification(tx, {
            icon: 'alert',
            tone: 'red',
            severity: 'critical',
            ownerRole: 'okd',
            ownerName: 'ОКД / Финанси',
            title: `UNAPPROVED_PAYMENT_DETECTED: Банков превод ${raw.bankRef.trim()} по ${firstInv.number}`,
            desc: `Открито банково плащане (€${round2(Number(raw.amountEur))}) към ${raw.counterparty.trim()} за фактура ${firstInv.number}, която е ${holdDetail}. Фактурата НЕ е маркирана като платена - редът е насочен за ръчна проверка.`,
            module: 3,
            siteId: firstInv.siteAllocations[0]?.siteId,
            entityType: 'invoice',
            entityId: firstInv.id,
          });

          this.pushAudit(tx, ctx, effective, {
            action: 'UNAPPROVED_PAYMENT_DETECTED',
            module: 3,
            entityType: 'invoice',
            entityId: firstInv.id,
            entityLabel: `${firstInv.number} (${raw.bankRef.trim()})`,
            siteId: firstInv.siteAllocations[0]?.siteId,
            beforeSummary: `3way=${firstInv.threeWayMatch.status}, approval=${firstInv.approvalStatus || 'unapproved'}, payment=${firstInv.paymentStatus}`,
            afterSummary: `alarm=UNAPPROVED_PAYMENT_DETECTED, requiresManualReview=true, invoiceRemainsUnpaid=true, bankAmount=€${round2(Number(raw.amountEur))}`,
            reason: `Банково извлечение ${input.fileName.trim()}: ${holdDetail}`,
            flagAnomaly: true,
          });
        } else if (
          enforceOriginalCheck &&
          (firstInv.physicalOriginalReceived === false ||
            firstInv.receiptPhase === 'phase1_operational')
        ) {
          alarmType = 'missing_original';
          alarmMessage = `Липсва получен хартиен оригинал (Фаза 2) за фактура ${firstInv.number}.`;
          requiresManualReview = true;
          alarmCount += 1;
        } else if (Math.abs(amountDiff) > 1) {
          alarmType = 'amount_mismatch';
          const sign = amountDiff > 0 ? '+' : '';
          alarmMessage = `Разминаване в сумата: превод €${round2(Number(raw.amountEur))} срещу Общо с ДДС €${expectedGross} (${sign}€${amountDiff}).`;
          requiresManualReview = true;
          alarmCount += 1;
        }

        const isCleanMatch =
          !alarmType &&
          Boolean(firstInv) &&
          Boolean(firstInv && isInvoiceApprovedForPayment(firstInv)) &&
          Math.abs(amountDiff) <= 1;

        const shouldAutoConfirm = isCleanMatch && autoConfirmClean && allocation === 'exact';
        if (shouldAutoConfirm && firstInv) {
          tx.set('erp_invoices', firstInv.id, {
            ...firstInv,
            paymentStatus: 'paid_bank',
            bankBatchRef: raw.bankRef.trim(),
          });
        } else if (!shouldAutoConfirm && alarmType) {
          requiresManualReview = true;
        }

        processedRows.push({
          id: `BNKR-${Date.now().toString(36).toUpperCase()}-${i + 1}`,
          txDate: raw.txDate || input.batchDate || nowIso().slice(0, 10),
          bankRef: raw.bankRef.trim(),
          counterparty: raw.counterparty.trim(),
          iban: raw.iban.trim() || 'BG00UNCR000000000000',
          amountEur: round2(Number(raw.amountEur)),
          reasonText: raw.reasonText.trim(),
          aiConfidencePct,
          matchedInvoiceIds: matchedIds,
          allocationType: allocation || (matchedIds.length > 0 ? 'exact' : 'unmatched'),
          alarmType,
          alarmMessage,
          requiresManualReview,
          confirmed: shouldAutoConfirm,
        });
      }

      const avgAcc = round2(
        processedRows.reduce((s, r) => s + r.aiConfidencePct, 0) / processedRows.length
      );
      const batchTs = nowIso();
      const batchStatus: ErpBankBatch['status'] =
        alarmCount > 0
          ? 'alarm'
          : processedRows.every((r) => r.confirmed)
            ? 'confirmed'
            : 'parsed';
      const batch: ErpBankBatch = {
        id: uid('BNK'),
        batchDate: input.batchDate || batchTs.slice(0, 10),
        fileName: input.fileName.trim() || `Bank_${batchTs.slice(0, 10)}.xml`,
        uploadedBy: ctx.actorName,
        uploadedAt: batchTs,
        clientCapturedAt: ctx.clientCapturedAt || batchTs,
        status: batchStatus,
        accuracyPct: avgAcc,
        rows: processedRows,
      };
      tx.set('erp_bank_batches', batch.id, batch);

      if (alarmCount > 0) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          severity: 'critical',
          ownerRole: 'okd',
          ownerName: 'ОКД / Финанси',
          title: `Банков файл ${batch.fileName}: ${alarmCount} аларми за проверка`,
          desc: `Открити плащания с липсващ оригинал, разминаване в сумата, блокирана рекламация или непознат контрагент.`,
          module: 3,
          entityType: 'bank_batch',
          entityId: batch.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'IMPORT_BANK_BATCH_3_7',
        module: 3,
        entityType: 'bank_batch',
        entityId: batch.id,
        entityLabel: batch.fileName,
        beforeSummary: `rows=${input.rows.length}`,
        afterSummary: `accuracy=${avgAcc}%, alarms=${alarmCount}, status=${batch.status}`,
      });
      return batch;
    });
  }

  async flagBankBatchRowForOkd(
    ctx: ActorContext,
    input: { batchId: string; rowId: string; note?: string }
  ): Promise<ErpBankBatch> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'manage_bank_batch', 3, undefined, settingsSnapshot);

    return this.runOriginTx(ctx, async (tx) => {
      const batch = await tx.get<ErpBankBatch>('erp_bank_batches', input.batchId);
      if (!batch) throw new NotFoundError('Банковият пакет не е намерен.');
      const targetRow = batch.rows.find((r) => r.id === input.rowId);
      if (!targetRow) throw new NotFoundError('Редът от банковото извлечение не е намерен.');

      const reason =
        input.note?.trim() ||
        targetRow.alarmMessage ||
        `Задържан банков превод ${targetRow.bankRef} (€${targetRow.amountEur}) към ${targetRow.counterparty} за проверка от ОКД.`;

      const nextRows = batch.rows.map((r) =>
        r.id === input.rowId
          ? {
              ...r,
              heldForOkd: true,
              requiresManualReview: true,
              confirmed: false,
              alarmMessage: reason,
            }
          : r
      );
      const nextBatch: ErpBankBatch = {
        ...batch,
        rows: nextRows,
        status: 'alarm',
      };
      tx.set('erp_bank_batches', batch.id, nextBatch);

      this.pushNotification(tx, {
        icon: 'alert',
        tone: 'red',
        severity: 'critical',
        ownerRole: 'okd',
        ownerName: 'ОКД / Финанси',
        title: `Сигнал ОКД: Задържан банков превод ${targetRow.bankRef}`,
        desc: `${targetRow.counterparty} · €${targetRow.amountEur} · ${reason}`,
        module: 3,
        entityType: 'bank_batch',
        entityId: batch.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: 'FLAG_BANK_ROW_OKD',
        module: 3,
        entityType: 'bank_batch',
        entityId: batch.id,
        entityLabel: `${targetRow.bankRef} (${targetRow.counterparty})`,
        beforeSummary: `alarm=${targetRow.alarmType || 'none'}, confirmed=${targetRow.confirmed}`,
        afterSummary: `heldForOkd=true, requiresManualReview=true, amount=€${targetRow.amountEur}`,
        reason,
        flagAnomaly: true,
      });

      return nextBatch;
    });
  }

  async confirmBankBatchRow(
    ctx: ActorContext,
    input: { batchId: string; rowId: string; matchedInvoiceIds: string[] }
  ): Promise<ErpBankBatch> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'manage_bank_batch', 3, undefined, settingsSnapshot);

    // Предварителна проверка за неодобрени/блокирани фактури преди транзакцията (за персистиране на одитен запис при отказ)
    const allInvs = await this.repo.listAll<ErpInvoice>('erp_invoices');
    for (const invId of input.matchedInvoiceIds) {
      const preInv = allInvs.find((i) => i.id === invId);
      if (preInv && !isInvoiceApprovedForPayment(preInv)) {
        await this.runOriginTx({ ...ctx, idempotencyKey: undefined }, async (auditTx) => {
          this.pushNotification(auditTx, {
            icon: 'alert',
            tone: 'red',
            severity: 'critical',
            ownerRole: 'okd',
            ownerName: 'ОКД / Финанси',
            title: `UNAPPROVED_PAYMENT_DETECTED: Опит за потвърждаване по ${preInv.number}`,
            desc: `Банков пакет ${input.batchId} · Фактура ${preInv.number} не е одобрена за плащане (3way=${preInv.threeWayMatch.status}, approval=${preInv.approvalStatus || 'unapproved'}).`,
            module: 3,
            siteId: preInv.siteAllocations[0]?.siteId,
            entityType: 'invoice',
            entityId: preInv.id,
          });
          this.pushAudit(auditTx, ctx, effective, {
            action: 'UNAPPROVED_PAYMENT_DETECTED',
            module: 3,
            entityType: 'invoice',
            entityId: preInv.id,
            entityLabel: preInv.number,
            siteId: preInv.siteAllocations[0]?.siteId,
            beforeSummary: `3way=${preInv.threeWayMatch.status}, approval=${preInv.approvalStatus || 'unapproved'}, payment=${preInv.paymentStatus}`,
            afterSummary: `BLOCKED confirmBankBatchRow (${input.batchId}/${input.rowId})`,
            flagAnomaly: true,
          });
        });
        throw new ValidationError(
          `UNAPPROVED_PAYMENT_DETECTED: Фактура ${preInv.number} не е одобрена или е блокирана (${preInv.threeWayMatch.status}) — изисква валидно одобрение преди потвърждаване на банковия ред!`
        );
      }
    }

    return this.runOriginTx(ctx, async (tx) => {
      const batch = await tx.get<ErpBankBatch>('erp_bank_batches', input.batchId);
      if (!batch) throw new NotFoundError('Банковият пакет не е намерен.');
      const targetRow = batch.rows.find((r) => r.id === input.rowId);
      if (!targetRow) throw new NotFoundError('Редът от банковото извлечение не е намерен.');

      for (const invId of input.matchedInvoiceIds) {
        const inv = await tx.get<ErpInvoice>('erp_invoices', invId);
        if (!inv) continue;
        if (!isInvoiceApprovedForPayment(inv)) {
          throw new ValidationError(
            `UNAPPROVED_PAYMENT_DETECTED: Фактура ${inv.number} не е одобрена за плащане — изисква валидно одобрение преди потвърждаване!`
          );
        }
        tx.set('erp_invoices', inv.id, {
          ...inv,
          paymentStatus: 'paid_bank',
          bankBatchRef: targetRow.bankRef,
        });
      }

      const nextRows = batch.rows.map((r) =>
        r.id === input.rowId
          ? {
              ...r,
              matchedInvoiceIds: input.matchedInvoiceIds,
              allocationType:
                input.matchedInvoiceIds.length > 1
                  ? ('group' as const)
                  : input.matchedInvoiceIds.length === 1
                    ? ('exact' as const)
                    : ('unmatched' as const),
              alarmType: undefined,
              requiresManualReview: false,
              confirmed: true,
            }
          : r
      );
      const hasAlarms = nextRows.some((r) => Boolean(r.alarmType) && !r.confirmed);
      const nextBatch: ErpBankBatch = {
        ...batch,
        rows: nextRows,
        status: hasAlarms ? 'alarm' : 'confirmed',
      };
      tx.set('erp_bank_batches', batch.id, nextBatch);

      this.pushAudit(tx, ctx, effective, {
        action: 'CONFIRM_BANK_ROW_3_7',
        module: 3,
        entityType: 'bank_batch',
        entityId: batch.id,
        entityLabel: `${targetRow.bankRef} → ${input.matchedInvoiceIds.join(', ')}`,
        beforeSummary: `alarm=${targetRow.alarmType || 'none'}, confirmed=${targetRow.confirmed}`,
        afterSummary: `confirmed=true, invoices=${input.matchedInvoiceIds.join(',')}`,
      });
      return nextBatch;
    });
  }

  async verifyCameraEvent(
    ctx: ActorContext,
    input: {
      cameraEventId: string;
      status: ErpCameraEvent['status'];
      deliveryId?: string;
      note?: string;
    }
  ): Promise<ErpCameraEvent> {
    const effective = assertAuthorized(ctx, 'verify_camera_event', 6);
    return this.runOriginTx(ctx, async (tx) => {
      const ev = await tx.get<ErpCameraEvent>('erp_cameras', input.cameraEventId);
      if (!ev) throw new NotFoundError('Камерното събитие не е намерено.');
      const nextDeliveryId = input.deliveryId || ev.deliveryId;
      const next: ErpCameraEvent = {
        ...ev,
        status: input.status,
        deliveryId: nextDeliveryId,
      };
      tx.set('erp_cameras', ev.id, next);

      if (nextDeliveryId) {
        const deliv = await tx.get<ErpDelivery>('erp_deliveries', nextDeliveryId);
        if (deliv) {
          tx.set('erp_deliveries', deliv.id, {
            ...deliv,
            videoVerified: input.status === 'matched',
          });
        }
      }

      if (input.status === 'mismatch') {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title: `ANPR разминаване (${ev.plate})`,
          desc: input.note?.trim() || `${ev.eventTitle} — изисква проверка от ОКД`,
          module: 6,
          siteId: ev.siteId,
          entityType: 'camera',
          entityId: ev.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'VERIFY_CAMERA_EVENT',
        module: 6,
        entityType: 'camera',
        entityId: ev.id,
        entityLabel: `${ev.plate} · ${ev.gate}`,
        siteId: ev.siteId,
        beforeSummary: `status=${ev.status}`,
        afterSummary: `status=${next.status}${nextDeliveryId ? `, delivery=${nextDeliveryId}` : ''}`,
      });
      return next;
    });
  }

  async importKssLimits(
    ctx: ActorContext,
    input: {
      siteId: string;
      controlDateIso?: string;
      rows: Array<{
        kssCode: string;
        materialId: string;
        categoryName: string;
        unit: string;
        limitQty: number;
        plannedPriceEur: number;
        limitMode?: 'soft' | 'hard';
        stageId?: string;
        wbsCode?: string;
        levelCode?: string;
      }>;
    }
  ): Promise<{ importedCount: number; skippedCount: number }> {
    const effective = assertAuthorized(ctx, 'import_data', 2);
    const [sites, existingKss, siteStages] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpScheduleStage>('erp_schedule'),
    ]);
    if (!sites.some((s) => s.id === input.siteId)) {
      throw new NotFoundError('Избраният обект не е намерен.');
    }

    const stagesForSite = siteStages.filter((st) => st.siteId === input.siteId);
    const controlDate = (input.controlDateIso || nowIso()).slice(0, 10);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const horizonDays = settings.radarHorizonDays ?? 14;
      let importedCount = 0;
      let skippedCount = 0;

      for (const r of input.rows) {
        if (!r.kssCode.trim() || !r.materialId.trim() || r.limitQty <= 0) {
          skippedCount += 1;
          continue;
        }
        const existing = existingKss.find(
          (k) => k.siteId === input.siteId && k.kssCode.toUpperCase() === r.kssCode.trim().toUpperCase()
        );
        const linkedStage =
          stagesForSite.find((st) => r.stageId && st.id === r.stageId) ||
          stagesForSite.find(
            (st) =>
              r.wbsCode &&
              (st.wbsCode?.toUpperCase() === r.wbsCode.trim().toUpperCase() ||
                st.code.toUpperCase() === r.wbsCode.trim().toUpperCase())
          ) ||
          stagesForSite.find((st) => r.levelCode && st.levelCode === r.levelCode);

        // ТЗ v7.2 Фаза 2: НИКОГА не отключваме 100% на сляпо при импорт — управлява се от линейния график!
        const phaseInfo = linkedStage
          ? evaluateScheduleUnlockPhase(
              linkedStage.plannedStart,
              linkedStage.plannedEnd,
              controlDate,
              linkedStage.status === 'completed',
              horizonDays
            )
          : null;
        const computedUnlocked = phaseInfo
          ? round2((Number(r.limitQty) * phaseInfo.unlockPct) / 100)
          : 0;

        const id = existing ? existing.id : uid('KSS');
        const next: ErpKssLimit = {
          id,
          siteId: input.siteId,
          stageId: linkedStage?.id || r.stageId || existing?.stageId,
          wbsCode: r.wbsCode?.trim() || linkedStage?.wbsCode || existing?.wbsCode,
          levelCode: r.levelCode?.trim() || linkedStage?.levelCode || existing?.levelCode,
          materialId: r.materialId.trim(),
          kssCode: r.kssCode.trim(),
          categoryName: r.categoryName.trim() || 'КСС позиция',
          unit: normalizeUnit(r.unit) || r.unit.trim() || 'бр.',
          limitQty: Number(r.limitQty),
          unlockedQty: existing ? existing.unlockedQty : computedUnlocked,
          unlockPhase: phaseInfo?.unlockPhase || existing?.unlockPhase || 'future_locked',
          consumedQty: existing ? existing.consumedQty : 0,
          committedQty: existing ? existing.committedQty : 0,
          plannedPriceEur: Number(r.plannedPriceEur || 0),
          actualCostEur: existing ? existing.actualCostEur : 0,
          limitMode: r.limitMode || existing?.limitMode || 'soft',
        };
        tx.set('erp_kss', id, next);
        importedCount += 1;
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'IMPORT_KSS_LIMITS',
        module: 2,
        entityType: 'kss',
        entityId: input.siteId,
        entityLabel: `КСС импорт (${importedCount} ред.)`,
        siteId: input.siteId,
        beforeSummary: `rows=${input.rows.length}`,
        afterSummary: `imported=${importedCount}, skipped=${skippedCount}`,
      });

      return { importedCount, skippedCount };
    });
  }

  /**
   * Фаза 2 (ТЗ v7.2 т. 2.7, 2.13, 3.1, 12.2):
   * Импорт на сурово КСС (без SKU и цени) през Мапинг двигателя и BOM рецепти с:
   * - НУЛЕВ fallback към materials[0] / MAT-01!
   * - Автоматична конверсия кг -> т (x0.001) и BOM разпадане;
   * - Живо остойностяване в EUR (с % техн. брак);
   * - Свързване със `stageId` / `wbsCode` и поетапно заключване по линеен график (НЕ 100% при импорт!);
   * - Версиониране (Baseline v1 vs Актуална ревизия v2+) и одитен запис.
   */
  async importRawKssWithMapping(
    ctx: ActorContext,
    input: {
      siteId: string;
      rows: RawKssInputRow[];
      sourceFileName?: string;
      revisionNotes?: string;
      controlDateIso?: string;
    }
  ): Promise<{
    report: KssLiveValuationReport;
    revision: ErpKssRevision;
    importedCount: number;
    mappedCount: number;
    serviceSmrCount: number;
    unmappedCount: number;
    lockedCount: number;
    unlockedCount: number;
  }> {
    const effective = assertAuthorized(ctx, 'import_data', 2);
    if (!input.rows.length) {
      throw new ValidationError('Няма редове в КСС файла за импорт.');
    }

    const [sites, materials, mappingRules, existingKss, allStages, existingRevisions] =
      await Promise.all([
        this.repo.listAll<ErpSite>('erp_sites'),
        this.repo.listAll<ErpMaterial>('erp_materials'),
        this.repo.listAll<ErpKssMappingRule>('erp_kss_mappings'),
        this.repo.listAll<ErpKssLimit>('erp_kss'),
        this.repo.listAll<ErpScheduleStage>('erp_schedule'),
        this.repo.listAll<ErpKssRevision>('erp_kss_revisions'),
      ]);

    const site = sites.find((s) => s.id === input.siteId || s.code === input.siteId);
    if (!site) throw new NotFoundError('Избраният обект не е намерен.');

    const siteStages = allStages.filter((st) => st.siteId === site.id);
    const siteRevs = existingRevisions.filter((r) => r.siteId === site.id);
    const nextVersion = siteRevs.length === 0 ? 1 : Math.max(...siteRevs.map((r) => r.version)) + 1;
    const isBaseline = nextVersion === 1;
    const controlDate = (input.controlDateIso || nowIso()).slice(0, 10);

    const report = evaluateRawKssRows(input.rows, materials, mappingRules, site.levels || []);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const horizonDays = settings.radarHorizonDays ?? 14;

      let lockedCount = 0;
      let unlockedCount = 0;

      for (const ev of report.rows) {
        const codeBase = ev.wbsCode
          ? `${ev.wbsCode}-R${String(ev.rowNo).padStart(2, '0')}`
          : `KSS-${site.code}-R${String(ev.rowNo).padStart(2, '0')}`;
        const existing = existingKss.find(
          (k) =>
            k.siteId === site.id &&
            !k.archived &&
            (k.kssCode.toUpperCase() === codeBase.toUpperCase() ||
              (k.rawDescription &&
                normalizeKssText(k.rawDescription) === normalizeKssText(ev.rawDescription) &&
                (k.wbsCode || '') === (ev.wbsCode || '')))
        );

        const matchedStage =
          siteStages.find(
            (st) =>
              ev.wbsCode &&
              (st.wbsCode?.toUpperCase() === ev.wbsCode.toUpperCase() ||
                st.code.toUpperCase() === ev.wbsCode.toUpperCase())
          ) ||
          siteStages.find((st) => ev.levelCode && st.levelCode === ev.levelCode);

        const phaseInfo = matchedStage
          ? evaluateScheduleUnlockPhase(
              matchedStage.plannedStart,
              matchedStage.plannedEnd,
              controlDate,
              matchedStage.status === 'completed',
              horizonDays
            )
          : null;

        const unlockPhase = phaseInfo?.unlockPhase ?? 'future_locked';
        const effectiveLimit = ev.limitQtyWithWaste > 0 ? ev.limitQtyWithWaste : ev.erpBaseQty;
        const unlockedQty = phaseInfo
          ? Math.round(((effectiveLimit * phaseInfo.unlockPct) / 100) * 1000) / 1000
          : 0;

        if (unlockedQty > 0) unlockedCount += 1;
        else lockedCount += 1;

        const id = existing ? existing.id : uid('KSS');
        const next: ErpKssLimit = {
          id,
          siteId: site.id,
          stageId: matchedStage?.id,
          wbsCode: ev.wbsCode || matchedStage?.wbsCode,
          levelCode: ev.levelCode || matchedStage?.levelCode,
          levelLabel: ev.levelLabel,
          discipline: ev.discipline,
          materialId: ev.materialId, // '' при service_smr / unmapped — НИКОГА fallback към MAT-01!
          skuCode: ev.skuCode,
          kssCode: codeBase,
          categoryName: ev.materialName || ev.normalizedDescription,
          rawDescription: ev.rawDescription,
          rawUnit: ev.rawUnit,
          rawQty: ev.rawQty,
          conversionFactor: ev.conversionFactor,
          wastePct: ev.wastePct,
          limitQtyWithWaste: effectiveLimit,
          mappingStatus: ev.status,
          mappingRuleId: ev.mappingRuleId,
          mappingKind: ev.mappingKind,
          estimatedBudgetEur: ev.estimatedBudgetEur,
          levelDistribution: ev.levelDistribution ?? existing?.levelDistribution,
          kssVersion: nextVersion,
          baselineLimitQty: existing?.baselineLimitQty ?? (isBaseline ? effectiveLimit : effectiveLimit),
          baselineBudgetEur:
            existing?.baselineBudgetEur ?? (isBaseline ? ev.estimatedBudgetEur : ev.estimatedBudgetEur),
          unlockPhase,
          unit: ev.erpUnit,
          limitQty: effectiveLimit,
          unlockedQty,
          consumedQty: existing ? existing.consumedQty : 0,
          committedQty: existing ? existing.committedQty : 0,
          plannedPriceEur: ev.unitPriceEur,
          actualCostEur: existing ? existing.actualCostEur : 0,
          limitMode: ev.limitMode,
        };
        tx.set('erp_kss', id, next);
      }

      const ts = nowIso();
      const revision: ErpKssRevision = {
        id: uid('KREV'),
        siteId: site.id,
        version: nextVersion,
        label: isBaseline ? 'Базова версия 1' : `Актуална ревизия ${nextVersion}`,
        isBaseline,
        sourceFileName: input.sourceFileName?.trim() || 'КСС импорт',
        totalLines: report.totalLines,
        mappedCount: report.mappedCount,
        serviceSmrCount: report.serviceSmrCount,
        unmappedCount: report.unmappedCount,
        totalBudgetEur: report.totalBudgetEur,
        totalsByUnit: report.totalsByUnit,
        createdBy: ctx.actorName,
        createdAt: ts,
        notes:
          input.revisionNotes?.trim() ||
          (isBaseline
            ? 'Утвърдена базова версия на КСС (Базова версия 1)'
            : `Нова ревизия на КСС (версия ${nextVersion})`),
      };
      tx.set('erp_kss_revisions', revision.id, revision);

      this.pushNotification(tx, {
        icon: report.unmappedCount > 0 ? 'alert' : 'doc',
        tone: report.unmappedCount > 0 ? 'amber' : 'blue',
        title: `КСС ${revision.label} (${site.name}): €${report.totalBudgetEur.toLocaleString('bg-BG')}`,
        desc: `Свързани: ${report.mappedCount}, СМР услуги: ${report.serviceSmrCount}, Чакащи свързване: ${report.unmappedCount}. Отключени по график: ${unlockedCount}, заключени (>14д): ${lockedCount}.`,
        module: 12,
        siteId: site.id,
        entityType: 'kss_revision',
        entityId: revision.id,
      });

      this.pushAudit(tx, ctx, effective, {
        action: isBaseline ? 'IMPORT_KSS_BASELINE_V1' : 'CREATE_KSS_REVISION',
        module: 2,
        entityType: 'kss_revision',
        entityId: revision.id,
        entityLabel: `${site.name} · ${revision.label}`,
        siteId: site.id,
        beforeSummary: `prevVersion=${nextVersion - 1}`,
        afterSummary: `version=v${nextVersion}, total=${report.totalLines}, mapped=${report.mappedCount}, serviceSmr=${report.serviceSmrCount}, unmapped=${report.unmappedCount}, budget=€${report.totalBudgetEur}, locked=${lockedCount}, unlocked=${unlockedCount}`,
      });

      return {
        report,
        revision,
        importedCount: report.totalLines,
        mappedCount: report.mappedCount,
        serviceSmrCount: report.serviceSmrCount,
        unmappedCount: report.unmappedCount,
        lockedCount,
        unlockedCount,
      };
    });
  }

  /**
   * Живо мапване на позиция от Мапинг опашката (ТЗ v7.2 т. 2.7 / 3.1):
   * Избира SKU (или СМР услуга), по желание запомня новото правило в `erp_kss_mappings`
   * и незабавно преостойностява реда (и всички съвпадащи немапнати редове) в EUR!
   */
  async resolveUnmappedKssLine(
    ctx: ActorContext,
    input: {
      kssId: string;
      mappingKind: KssMappingKind;
      targetMaterialId?: string;
      conversionFactor?: number;
      serviceUnitPriceEur?: number;
      saveToDictionary?: boolean;
      ruleNotes?: string;
      controlDateIso?: string;
    }
  ): Promise<{ updatedLine: ErpKssLimit; createdRule?: ErpKssMappingRule; resolvedCount: number }> {
    const effective = assertAuthorized(ctx, 'update_kss_limit', 2);
    const [allKss, allStages] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpScheduleStage>('erp_schedule'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      const kss = await tx.get<ErpKssLimit>('erp_kss', input.kssId);
      if (!kss) throw new NotFoundError('КСС позицията не е намерена.');

      const isService = input.mappingKind === 'service_smr';
      let targetMat: ErpMaterial | null = null;
      if (!isService) {
        if (!input.targetMaterialId?.trim()) {
          throw new ValidationError('Изберете складов артикул за свързване.');
        }
        targetMat = await tx.get<ErpMaterial>('erp_materials', input.targetMaterialId.trim());
        if (!targetMat) throw new NotFoundError('Избраният материал не е намерен в каталога.');
      }

      const rawUnit = normalizeUnit(kss.rawUnit || kss.unit) || kss.unit;
      const erpUnit = isService ? rawUnit : normalizeUnit(targetMat!.unit) || targetMat!.unit;
      const { factor } = isService
        ? { factor: 1 }
        : resolveUnitConversionFactor(rawUnit, erpUnit, input.conversionFactor);

      let createdRule: ErpKssMappingRule | undefined;
      if (input.saveToDictionary !== false) {
        const ruleId = uid('MAP');
        createdRule = {
          id: ruleId,
          rawPattern: kss.rawDescription || kss.categoryName,
          sourceUnit: rawUnit,
          mappingKind: input.mappingKind,
          targetSkuCode: targetMat?.code,
          targetMaterialId: targetMat?.id,
          targetUnit: erpUnit,
          conversionFactor: factor,
          serviceUnitPriceEur: isService ? round2(Number(input.serviceUnitPriceEur || 0)) : undefined,
          notes:
            input.ruleNotes?.trim() ||
            `Създадено на живо от речника за свързване (${ctx.actorName})`,
          createdAt: nowIso(),
        };
        tx.set('erp_kss_mappings', ruleId, createdRule);
      }

      const settings = await this.loadSettings(tx);
      const horizonDays = settings.radarHorizonDays ?? 14;
      const controlDate = (input.controlDateIso || nowIso()).slice(0, 10);

      const targetNormDesc = normalizeKssText(kss.rawDescription || kss.categoryName);
      const matchingLines = allKss.filter(
        (x) =>
          x.id === kss.id ||
          (x.siteId === kss.siteId &&
            x.mappingStatus === 'unmapped' &&
            normalizeKssText(x.rawDescription || x.categoryName) === targetNormDesc)
      );

      let updatedPrimary!: ErpKssLimit;
      for (const item of matchingLines) {
        const live = (await tx.get<ErpKssLimit>('erp_kss', item.id)) || item;
        const lRawQty = live.rawQty ?? live.limitQty;
        const baseQty = Math.round(lRawQty * factor * 1000) / 1000;
        const wastePct = isService ? 0 : (targetMat!.allowedBracPct ?? 0);
        const qtyWithWaste = Math.round(baseQty * (1 + wastePct / 100) * 1000) / 1000;
        const unitPrice = isService
          ? round2(Number(input.serviceUnitPriceEur || 0))
          : round2(targetMat!.unitPriceEur);
        const budgetEur = round2(qtyWithWaste * unitPrice);

        const st = allStages.find((s) => s.id === live.stageId);
        const phaseInfo = st
          ? evaluateScheduleUnlockPhase(
              st.plannedStart,
              st.plannedEnd,
              controlDate,
              st.status === 'completed',
              horizonDays
            )
          : null;
        const unlockedQty = phaseInfo
          ? round2((qtyWithWaste * phaseInfo.unlockPct) / 100)
          : live.unlockedQty > 0
            ? qtyWithWaste
            : 0;

        const nextLine: ErpKssLimit = {
          ...live,
          materialId: isService ? '' : targetMat!.id,
          skuCode: isService ? undefined : targetMat!.code,
          categoryName: isService ? live.categoryName : targetMat!.name,
          unit: erpUnit,
          conversionFactor: factor,
          wastePct,
          limitQty: qtyWithWaste,
          limitQtyWithWaste: qtyWithWaste,
          unlockedQty,
          unlockPhase: phaseInfo?.unlockPhase ?? live.unlockPhase,
          plannedPriceEur: unitPrice,
          estimatedBudgetEur: budgetEur,
          mappingStatus: isService ? 'service_smr' : 'mapped',
          mappingKind: input.mappingKind,
          mappingRuleId: createdRule?.id,
          limitMode: isService ? 'soft' : (targetMat!.hardModeDefault ? 'hard' : 'soft'),
        };
        tx.set('erp_kss', nextLine.id, nextLine);
        if (nextLine.id === kss.id) updatedPrimary = nextLine;
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'RESOLVE_KSS_MAPPING',
        module: 2,
        entityType: 'kss',
        entityId: updatedPrimary.id,
        entityLabel: `${updatedPrimary.kssCode} -> ${targetMat?.code || 'СМР услуга'}`,
        siteId: updatedPrimary.siteId,
        beforeSummary: `mappingStatus=unmapped, budget=€0`,
        afterSummary: `mappingStatus=${updatedPrimary.mappingStatus}, sku=${targetMat?.code || 'SMR'}, factor=${factor}, budget=€${updatedPrimary.estimatedBudgetEur}, savedRule=${Boolean(createdRule)}`,
      });

      return {
        updatedLine: updatedPrimary,
        createdRule,
        resolvedCount: matchingLines.length,
      };
    });
  }

  /**
   * Записва или авто-разпределя по РЗП разбивката по нива (Nivo_Razbivka) на КСС позиция,
   * блокирайки частично/грешно разпределение с ясна разлика.
   */
  async applyKssLevelDistribution(
    ctx: ActorContext,
    input: {
      kssId: string;
      distribution?: Record<string, number>;
      autoByRzp?: boolean;
      basis?: 'rzpSqm' | 'wallsSqm' | 'screedSqm' | 'facadeSqm';
    }
  ): Promise<ErpKssLimit> {
    const effective = assertAuthorized(ctx, 'update_kss_limit', 2);
    return this.runOriginTx(ctx, async (tx) => {
      const kss = await tx.get<ErpKssLimit>('erp_kss', input.kssId);
      if (!kss) throw new NotFoundError('КСС позицията не е намерена.');
      const site = await tx.get<ErpSite>('erp_sites', kss.siteId);
      const totalQty = kss.rawQty ?? kss.limitQty;

      let dist = input.distribution || {};
      if (input.autoByRzp) {
        if (!site?.levels?.length) {
          throw new ValidationError('Обектът няма дефинирани структурирани нива за авто-разпределение по РЗП.');
        }
        dist = autoDistributeBySiteLevels(totalQty, site.levels, input.basis || 'rzpSqm');
      }

      const check = validateLevelBreakdownRow({
        id: kss.id,
        description: kss.rawDescription || kss.categoryName,
        unit: kss.rawUnit || kss.unit,
        totalQty,
        levelValues: dist,
      });

      if (check.isBlockingError) {
        throw new ValidationError(
          `Блокираща грешка в разбивката по нива за „${check.description}“: ${check.statusLabelBg} (общо КСС ${check.totalQty} ${check.unit}, сума по нива ${check.sumByLevels} ${check.unit}).`
        );
      }

      const updated: ErpKssLimit = {
        ...kss,
        levelDistribution: check.levelValues,
      };
      tx.set('erp_kss', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: input.autoByRzp ? 'AUTO_DISTRIBUTE_KSS_BY_RZP' : 'UPDATE_KSS_LEVEL_DISTRIBUTION',
        module: 2,
        entityType: 'kss',
        entityId: updated.id,
        entityLabel: updated.kssCode,
        siteId: updated.siteId,
        beforeSummary: `levels=${Object.keys(kss.levelDistribution || {}).length}`,
        afterSummary: `status=${check.status}, sum=${check.sumByLevels} ${check.unit}, levels=${Object.keys(check.levelValues).length}`,
      });
      return updated;
    });
  }

  /**
   * 5-ти импортер — Импорт на Линеен график (Excel/CSV/XML/MS Project .mpp · ТЗ v7.2 т. 10.5, 12.1–12.3):
   * - Нормализира правописа („пдложен“, „асасньорна“, „поалгане“, „изкп“);
   * - Извлича коти чрез регекса за „кота“ и „к.“;
   * - Изчислява поетапното отключване спрямо контролна дата (Приключен/Активен/≤14д -> ОТКЛЮЧЕН; >14д -> ЗАКЛЮЧЕН);
   * - Свързва КСС лимитите със stageId/wbsCode и преизчислява `unlockedQty`;
   * - Активира 14-дневния прогнозен радар към ПТО с проверка на Свободен буфер (`WH-BUF`).
   */
  async importLinearSchedule(
    ctx: ActorContext,
    input: {
      siteId: string;
      stages: ScheduleImportRowInput[];
      controlDateIso?: string;
      sourceFileName?: string;
      horizonDays?: number;
    }
  ): Promise<{
    importedStages: ErpScheduleStage[];
    linkedKssCount: number;
    unlockedStagesCount: number;
    upcoming14dCount: number;
    lockedStagesCount: number;
    radarAlertsCount: number;
  }> {
    const effective = assertAuthorized(ctx, 'update_schedule', 12);
    if (!input.stages.length) {
      throw new ValidationError('Графикът не съдържа валидни етапи/задачи за импорт.');
    }

    const [sites, existingStages, existingKss, allMaterials, allInventory] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpScheduleStage>('erp_schedule'),
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
    ]);

    const site = sites.find((s) => s.id === input.siteId || s.code === input.siteId);
    if (!site) throw new NotFoundError('Избраният обект не е намерен.');

    const controlDate = (input.controlDateIso || nowIso()).slice(0, 10);

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const settings = await this.loadSettings(tx);
      const horizonDays = input.horizonDays ?? settings.radarHorizonDays ?? 14;

      const importedStages: ErpScheduleStage[] = [];
      let unlockedStagesCount = 0;
      let upcoming14dCount = 0;
      let lockedStagesCount = 0;

      for (let i = 0; i < input.stages.length; i++) {
        const raw = input.stages[i];
        const normName = normalizeScheduleTaskName(raw.name);
        const elevations = extractElevationsFromText(normName);
        const matchedLevel = matchSiteLevelFromText(
          `${raw.levelCode || ''} ${raw.wbsCode || ''} ${normName}`,
          site.levels || []
        );
        const wbsKey = (raw.wbsCode || raw.code || `ET-${i + 1}`).trim();
        const existing = existingStages.find(
          (st) =>
            st.siteId === site.id &&
            ((st.wbsCode && st.wbsCode.toUpperCase() === wbsKey.toUpperCase()) ||
              st.code.toUpperCase() === wbsKey.toUpperCase())
        );

        const phase = evaluateScheduleUnlockPhase(
          raw.plannedStart,
          raw.plannedEnd,
          controlDate,
          Boolean(raw.isCompleted),
          horizonDays
        );

        if (phase.unlockPhase === 'future_locked') lockedStagesCount += 1;
        else {
          unlockedStagesCount += 1;
          if (phase.unlockPhase === 'upcoming_14d_unlocked') upcoming14dCount += 1;
        }

        const forecastEnd = raw.isCompleted
          ? raw.plannedEnd
          : raw.forecastEnd || raw.plannedEnd;
        const delayDays = raw.isCompleted
          ? 0
          : Math.max(0, daysBetween(raw.plannedEnd, forecastEnd));
        const stageId = existing ? existing.id : `STG-${site.code}-${wbsKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;

        const stage: ErpScheduleStage = {
          id: stageId,
          code: raw.code?.trim() || wbsKey,
          wbsCode: wbsKey,
          siteId: site.id,
          name: normName,
          normalizedName: normName,
          levelCode: raw.levelCode || matchedLevel?.code,
          elevationM: elevations[0]?.elevationM ?? matchedLevel?.elevationM,
          elevationLabel: elevations[0]?.label ?? matchedLevel?.elevationLabel,
          isSummary: raw.isSummary,
          outlineLevel: raw.outlineLevel,
          durationDays: raw.durationDays,
          unlockPhase: phase.unlockPhase,
          orderIndex: i + 1,
          plannedStart: raw.plannedStart.slice(0, 10),
          plannedEnd: raw.plannedEnd.slice(0, 10),
          forecastEnd: forecastEnd.slice(0, 10),
          delayDays,
          progressPct:
            raw.progressPct !== undefined
              ? raw.progressPct
              : raw.isCompleted
                ? 100
                : existing?.progressPct,
          unlockPct: phase.unlockPct,
          linkedMaterialIds: raw.linkedMaterialIds || existing?.linkedMaterialIds || [],
          status: raw.isCompleted ? 'completed' : delayDays >= 3 ? 'risk' : phase.status,
        };
        tx.set('erp_schedule', stage.id, stage);
        importedStages.push(stage);
      }

      // Свържи и преизчисли отключените количества на КСС редовете на обекта
      const siteKss = existingKss.filter((k) => k.siteId === site.id && !k.archived);
      const updatedKssList: ErpKssLimit[] = [];
      let linkedKssCount = 0;

      for (const k of siteKss) {
        const matchedStage =
          importedStages.find(
            (st) =>
              k.wbsCode &&
              (st.wbsCode?.toUpperCase() === k.wbsCode.toUpperCase() ||
                st.code.toUpperCase() === k.wbsCode.toUpperCase())
          ) ||
          importedStages.find((st) => k.stageId && st.id === k.stageId) ||
          importedStages.find((st) => k.levelCode && st.levelCode === k.levelCode);

        if (matchedStage) {
          linkedKssCount += 1;
          const baseLim = k.limitQtyWithWaste ?? k.limitQty;
          const nextUnlocked = round2((baseLim * matchedStage.unlockPct) / 100);
          const nextKss: ErpKssLimit = {
            ...k,
            stageId: matchedStage.id,
            wbsCode: k.wbsCode || matchedStage.wbsCode,
            unlockPhase: matchedStage.unlockPhase,
            unlockedQty: nextUnlocked,
          };
          tx.set('erp_kss', nextKss.id, nextKss);
          updatedKssList.push(nextKss);
        } else {
          updatedKssList.push(k);
        }
      }

      // 14-дневен прогнозен радар към ПТО с проверка на Свободен буфер (WH-BUF)
      const radarAlerts = compute14DayScheduleRadar(
        {
          scheduleStages: importedStages,
          kssLimits: updatedKssList,
          materials: allMaterials,
          inventory: allInventory,
        },
        site.id,
        controlDate,
        horizonDays
      );

      for (const al of radarAlerts) {
        const bufHits = al.materials.filter((m) => m.useFreeBufferFirst);
        const bufNote =
          bufHits.length > 0
            ? ` Свободен буфер наличен за: ${bufHits.map((b) => `${b.materialName} (${b.freeBufferAvailableQty} ${b.unit})`).join(', ')} — провери преди поръчка!`
            : ' Няма наличност в Свободен буфер — планирай доставка.';
        this.pushNotification(tx, {
          icon: 'clock',
          tone: 'amber',
          severity: 'high',
          ownerRole: 'buyer',
          ownerName: 'ПТО Баер',
          title: `Радар ${horizonDays} дни (${site.name}): ${al.stageName} стартира след ${al.daysUntilStart} д.`,
          desc: `Старт ${al.plannedStart} · Отключен за подготовка (${al.materials.length} КСС позиции).${bufNote}`,
          module: 12,
          siteId: site.id,
          entityType: 'schedule',
          entityId: al.stageId,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'IMPORT_LINEAR_SCHEDULE',
        module: 12,
        entityType: 'schedule',
        entityId: site.id,
        entityLabel: `${site.name} · ${input.sourceFileName || 'Линеен график'} (${importedStages.length} етапа)`,
        siteId: site.id,
        beforeSummary: `controlDate=${controlDate}`,
        afterSummary: `stages=${importedStages.length}, unlocked=${unlockedStagesCount}, upcoming14d=${upcoming14dCount}, locked=${lockedStagesCount}, linkedKss=${linkedKssCount}, radarAlerts=${radarAlerts.length}`,
      });

      return {
        importedStages,
        linkedKssCount,
        unlockedStagesCount,
        upcoming14dCount,
        lockedStagesCount,
        radarAlertsCount: radarAlerts.length,
      };
    });
  }

  async importBulkData(
    ctx: ActorContext,
    input: {
      target: BulkImportTarget;
      siteId?: string;
      rows: Array<Record<string, string | number>>;
      sourceFileName?: string;
      sheetTitle?: string;
      controlDateIso?: string;
    }
  ): Promise<{ importedCount: number; skippedCount: number }> {
    const effective = assertAuthorized(ctx, 'import_data', 10);
    if (!input.rows.length) {
      throw new ValidationError('Няма редове за импорт.');
    }

    const [materials, suppliers, sites, warehouses, inventory, settings] = await Promise.all([
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpSupplier>('erp_suppliers'),
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
      this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
      this.repo.getSettings(),
    ]);

    const analysis = analyzeBulkImportRows(input.target, input.rows, {
      sites,
      warehouses,
      defaultSiteId: input.siteId,
      fileName: input.sourceFileName,
      sheetTitle: input.sheetTitle,
    });

    if (input.target === 'kss') {
      const effectiveSiteId =
        analysis.resolvedSiteId ||
        (input.siteId && input.siteId !== 'all' && input.siteId !== 'WH-CS'
          ? input.siteId
          : sites.find((s) => !s.archived)?.id);
      if (!effectiveSiteId) {
        throw new ValidationError('За импорт на КСС лимити трябва да бъде избран обект.');
      }

      if (!analysis.kssRows.length) {
        return { importedCount: 0, skippedCount: analysis.skippedCount || input.rows.length };
      }

      const res = await this.importRawKssWithMapping(ctx, {
        siteId: effectiveSiteId,
        rows: analysis.kssRows,
        sourceFileName: input.sourceFileName,
        controlDateIso: input.controlDateIso,
      });
      return {
        importedCount: res.importedCount,
        skippedCount: analysis.skippedCount,
      };
    }

    if (input.target === 'schedule') {
      const effectiveSiteId =
        analysis.resolvedSiteId ||
        (input.siteId && input.siteId !== 'all' && input.siteId !== 'WH-CS'
          ? input.siteId
          : sites.find((s) => !s.archived)?.id);
      if (!effectiveSiteId) {
        throw new ValidationError('За импорт на Линеен график трябва да бъде избран обект.');
      }

      if (!analysis.scheduleRows.length) {
        return { importedCount: 0, skippedCount: analysis.skippedCount || input.rows.length };
      }
      const schedRes = await this.importLinearSchedule(ctx, {
        siteId: effectiveSiteId,
        stages: analysis.scheduleRows,
        sourceFileName: input.sourceFileName,
        controlDateIso: input.controlDateIso,
      });
      return {
        importedCount: schedRes.importedStages.length,
        skippedCount: analysis.skippedCount,
      };
    }

    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      let importedCount = 0;
      const skippedCount = analysis.skippedCount;

      if (input.target === 'materials') {
        for (const m of analysis.materials) {
          const match = materials.find((x) => x.code.toUpperCase() === m.code.toUpperCase());
          const id = match?.id || uid('MAT');
          const next: ErpMaterial = {
            ...(match || {}),
            id,
            code: m.code.toUpperCase(),
            name: m.name,
            category: m.category || match?.category || 'materials',
            productGroup: m.categoryRaw || match?.productGroup,
            unit: m.unit || match?.unit || 'бр.',
            packagingLabel: m.packagingLabel ?? match?.packagingLabel,
            unitPriceEur: m.unitPriceEur > 0 ? m.unitPriceEur : match?.unitPriceEur ?? 1,
            buyerRoleOwner: m.buyerRoleOwner || match?.buyerRoleOwner || 'Баер в ПТО',
            minStockAlert: Number.isFinite(m.minStockAlert) ? m.minStockAlert : match?.minStockAlert ?? 10,
            supplierMappings: match?.supplierMappings || [],
          };
          tx.set('erp_materials', id, next);
          importedCount += 1;
        }
      } else if (input.target === 'suppliers') {
        for (const s of analysis.suppliers) {
          const match = suppliers.find((x) => x.eik === s.eik);
          const id = match?.id || uid('SUP');
          const next: ErpSupplier = {
            ...(match || {}),
            id,
            code: s.code || match?.code || nextSupplierCode(suppliers, settings.numberingPrefixes),
            name: s.name,
            eik: s.eik,
            vatNumber: s.vatNumber || match?.vatNumber || defaultVatNumberFromEik(s.eik),
            molName: s.molName || match?.molName,
            category: s.category || match?.category || 'Строителни материали',
            rating: match?.rating ?? 4.5,
            paymentTermsDays: s.paymentTermsDays || match?.paymentTermsDays || 30,
            retroBonusPct: match?.retroBonusPct ?? 0,
            contactName: s.contactName || match?.contactName || 'Контакт',
            phone: s.phone || match?.phone || '+359 2 000 000',
            email: s.email || match?.email || 'office@supplier.bg',
            iban: s.iban || match?.iban,
            bankName: s.bankName || match?.bankName,
            registeredAddress: s.address || match?.registeredAddress,
          };
          tx.set('erp_suppliers', id, next);
          if (!match) suppliers.push(next);
          importedCount += 1;
        }
      } else if (input.target === 'sites') {
        for (const sb of analysis.siteBalances) {
          let site = sites.find(
            (s) =>
              s.id.toUpperCase() === sb.siteCodeOrId.toUpperCase() ||
              s.code.toUpperCase() === sb.siteCodeOrId.toUpperCase() ||
              (sb.siteName && s.name.toLowerCase() === sb.siteName.toLowerCase())
          );
          if (!site && sb.siteName) {
            const gen = nextSiteAndWarehouseCode(sites, warehouses, settings.numberingPrefixes);
            const newWhId = sb.warehouseCodeOrId || gen.warehouseCode;
            const resolvedCode = sb.siteCodeOrId.startsWith('OBJ-')
              ? sb.siteCodeOrId.toUpperCase()
              : gen.siteCode;
            const newSite: ErpSite = {
              id: resolvedCode,
              code: resolvedCode,
              name: sb.siteName,
              abbr: sb.siteName.slice(0, 3).toUpperCase(),
              location: sb.address || 'гр. София',
              address: sb.address || 'гр. София',
              lat: 42.66,
              lng: 23.35,
              mapX: 50,
              mapY: 50,
              client: 'Артекс Инженеринг АД',
              status: 'ok',
              statusText: 'В строеж',
              limitMode: 'soft',
              budgetEur: sb.budgetEur && sb.budgetEur > 0 ? sb.budgetEur : 1500000,
              committedEur: 0,
              spentEur: 0,
              technicalManager: 'инж. Техн. ръководител',
              storekeeperName: 'Домакин обект',
              responsiblePersons: 'инж. Техн. ръководител, Домакин обект',
              startDate: nowIso().slice(0, 10),
              endDate: '2028-12-31',
              warehouseId: newWhId,
              progressPct: 0,
              createdAt: nowIso(),
            };
            const newWh: ErpWarehouse = {
              id: newWhId,
              code: newWhId,
              name: `Приобектов склад · ${sb.siteName}`,
              type: 'site',
              siteId: newSite.id,
              location: newSite.address,
              managerName: newSite.storekeeperName || 'Домакин',
            };
            tx.set('erp_sites', newSite.id, newSite);
            tx.set('erp_warehouses', newWh.id, newWh);
            sites.push(newSite);
            warehouses.push(newWh);
            site = newSite;
          }

          const wh =
            (sb.warehouseCodeOrId &&
              warehouses.find(
                (w) =>
                  w.id.toUpperCase() === sb.warehouseCodeOrId!.toUpperCase() ||
                  w.code.toUpperCase() === sb.warehouseCodeOrId!.toUpperCase()
              )) ||
            (site ? warehouses.find((w) => w.id === site!.warehouseId || w.siteId === site!.id) : undefined);

          if (sb.materialCodeOrName && wh) {
            const mat = materials.find(
              (m) =>
                m.code.toUpperCase() === sb.materialCodeOrName!.toUpperCase() ||
                m.id.toUpperCase() === sb.materialCodeOrName!.toUpperCase() ||
                m.name.toLowerCase() === sb.materialCodeOrName!.toLowerCase()
            );
            if (mat) {
              const invId = `${wh.id}__${mat.id}`;
              const prevInv = inventory.find((b) => b.id === invId);
              const nextInv: ErpInventoryBalance = {
                id: invId,
                warehouseId: wh.id,
                materialId: mat.id,
                qty: sb.openingQty,
                reservedQty: prevInv?.reservedQty ?? 0,
                unit: mat.unit,
                lastMovementAt: nowIso(),
              };
              tx.set('erp_inventory', invId, nextInv);
              importedCount += 1;
              continue;
            }
          }

          if (site && sb.siteName) {
            importedCount += 1;
          }
        }
      }

      const targetBg =
        input.target === 'materials'
          ? 'номенклатури'
          : input.target === 'suppliers'
            ? 'доставчици'
            : input.target === 'sites'
              ? 'обекти и салда'
              : 'КСС лимити';

      if (importedCount > 0) {
        this.pushNotification(tx, {
          icon: 'doc',
          tone: 'blue',
          title: `Импорт (${targetBg}): ${importedCount} записа`,
          desc: skippedCount > 0 ? `Пропуснати редове: ${skippedCount}` : 'Импортът завърши успешно',
          module: 10,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'IMPORT_BULK_DATA',
        module: 10,
        entityType: input.target,
        entityId: input.target,
        entityLabel: `Масов импорт (${targetBg})`,
        beforeSummary: `input=${input.rows.length}`,
        afterSummary: `imported=${importedCount}, skipped=${skippedCount}`,
      });

      return { importedCount, skippedCount };
    });
  }

  async addGpsNoteOrEvent(
    ctx: ActorContext,
    input: {
      gpsUnitId: string;
      title: string;
      detail: string;
      speedKmh?: number;
      stateType?: 'moving' | 'stop';
      deviationAlert?: string;
    }
  ): Promise<ErpGpsUnit> {
    const effective = assertAuthorized(ctx, 'update_gps', 7);
    if (!input.title.trim()) {
      throw new ValidationError('Заглавието на GPS събитието е задължително.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const unit = await tx.get<ErpGpsUnit>('erp_gps', input.gpsUnitId);
      if (!unit) throw new NotFoundError('GPS единицата не е намерена.');

      const timeStr = new Date().toISOString().slice(11, 16);
      const newEvent: GpsEventItem = {
        time: timeStr,
        title: input.title.trim(),
        detail: input.detail.trim(),
        isStop: input.stateType === 'stop',
      };
      const next: ErpGpsUnit = {
        ...unit,
        speedKmh: input.speedKmh !== undefined ? Number(input.speedKmh) : unit.speedKmh,
        stateType: input.stateType || unit.stateType,
        state:
          input.stateType === 'stop'
            ? 'Престой / Проверка'
            : input.stateType === 'moving'
              ? 'В движение'
              : unit.state,
        lastSignal: `преди 1 сек (${ctx.actorName})`,
        deviationAlert:
          input.deviationAlert !== undefined
            ? input.deviationAlert.trim() || undefined
            : unit.deviationAlert,
        events: [newEvent, ...unit.events],
      };
      tx.set('erp_gps', unit.id, next);

      if (input.deviationAlert?.trim()) {
        this.pushNotification(tx, {
          icon: 'pin',
          tone: 'red',
          title: `GPS отклонение: ${unit.plateOrCode}`,
          desc: input.deviationAlert.trim(),
          module: 7,
          siteId: unit.siteId,
          entityType: 'gps',
          entityId: unit.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_GPS_UNIT',
        module: 7,
        entityType: 'gps',
        entityId: unit.id,
        entityLabel: `${unit.plateOrCode} · ${newEvent.title}`,
        siteId: unit.siteId,
        beforeSummary: `events=${unit.events.length}`,
        afterSummary: `events=${next.events.length}${next.deviationAlert ? `, alert=${next.deviationAlert}` : ''}`,
      });
      return next;
    });
  }

  async updateDocumentRecord(
    ctx: ActorContext,
    input: {
      collection:
        | 'erp_requests'
        | 'erp_orders'
        | 'erp_deliveries'
        | 'erp_invoices'
        | 'erp_act19'
        | 'erp_contracts'
        | 'erp_claims';
      id: string;
      label: string;
      siteId?: string;
      patch: Record<string, unknown>;
      summaryNote?: string;
    }
  ): Promise<Record<string, unknown>> {
    const actionByCol: Record<typeof input.collection, { action: ActionKind; module: ModuleNumber }> = {
      erp_requests: { action: 'create_request', module: 3 },
      erp_orders: { action: 'create_order', module: 3 },
      erp_deliveries: { action: 'confirm_delivery', module: 1 },
      erp_invoices: { action: 'create_invoice', module: 2 },
      erp_act19: { action: 'create_act19', module: 8 },
      erp_contracts: { action: 'create_contract', module: 8 },
      erp_claims: { action: 'create_claim', module: 1 },
    };
    const meta = actionByCol[input.collection];
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      meta.action,
      meta.module,
      'Нямате права за редакция на този документ (режим Само преглед или липсващо право).',
      settingsSnapshot
    );
    return this.runOriginTx(ctx, async (tx) => {
      const settings = await this.loadSettings(tx);
      const existing = await tx.get<Record<string, unknown>>(input.collection, input.id);
      if (!existing) throw new NotFoundError('Документът не е намерен.');

      const patchKeys = Object.keys(input.patch);
      if (input.collection === 'erp_invoices') {
        const inv = existing as unknown as ErpInvoice;
        const isLockedInvoice =
          inv.approvalStatus === 'approved' ||
          inv.approvalStatus === 'urgent_approved' ||
          inv.paymentStatus === 'paid_bank' ||
          inv.paymentStatus === 'partially_paid';
        const financialFields = [
          'totalAmountEur',
          'netAmount',
          'vatAmount',
          'grossAmount',
          'lineItems',
          'supplierId',
          'orderId',
          'deliveryId',
          'siteAllocations',
          'vatRegime',
          'vatRate',
          'priceMode',
          'docType',
        ];
        const attemptsFinancialEdit = patchKeys.some(
          (k) =>
            financialFields.includes(k) &&
            JSON.stringify(input.patch[k]) !== JSON.stringify((existing as Record<string, unknown>)[k])
        );
        if (isLockedInvoice && attemptsFinancialEdit) {
          throw new ValidationError(
            `Одобрен/платен документ (${inv.number}): финансовите редове и суми са заключени, позволена е редакция само на бележки и прикачени файлове. За корекция на суми използвайте сторно или кредитно известие.`
          );
        }
      } else if (input.collection === 'erp_act19') {
        const act = existing as unknown as ErpAct19;
        const isLockedAct = act.status === 'approved' || act.status === 'paid';
        const financialFields = [
          'grossAmountEur',
          'netPayableEur',
          'materialsDeductedEur',
          'advanceRecoveryEur',
          'retentionEur',
          'backchargesDeductedEur',
          'items',
        ];
        const attemptsFinancialEdit = patchKeys.some(
          (k) =>
            financialFields.includes(k) &&
            JSON.stringify(input.patch[k]) !== JSON.stringify((existing as Record<string, unknown>)[k])
        );
        if (isLockedAct && attemptsFinancialEdit) {
          throw new ValidationError(
            `Одобрен/платен Акт 19 (${act.code}): финансовите суми и позиции са заключени, позволена е редакция само на бележки и прикачени файлове.`
          );
        }
      } else if (input.collection === 'erp_deliveries') {
        const del = existing as unknown as ErpDelivery;
        const delDate = (del.clockOfflineAt || del.createdAt || '').slice(0, 10);
        const isPeriodClosed =
          Boolean(settings.closedPeriodUntil && delDate && delDate <= settings.closedPeriodUntil);
        const financialFields = ['qtyExpected', 'qtyReceived', 'totalAmountEur', 'items', 'toWarehouseId'];
        const attemptsFinancialEdit = patchKeys.some(
          (k) =>
            financialFields.includes(k) &&
            JSON.stringify(input.patch[k]) !== JSON.stringify((existing as Record<string, unknown>)[k])
        );
        if (isPeriodClosed && attemptsFinancialEdit) {
          throw new ValidationError(
            `Доставка ${del.code} е в приключен счетоводен период до ${settings.closedPeriodUntil}: количествата и финансовите редове са заключени.`
          );
        }
      }

      const changedSummary = patchKeys
        .filter((k) => JSON.stringify(existing[k]) !== JSON.stringify(input.patch[k]))
        .map((k) => `${k}: ${JSON.stringify(existing[k])} -> ${JSON.stringify(input.patch[k])}`)
        .join(', ');

      const next: Record<string, unknown> = {
        ...existing,
        ...input.patch,
      };
      tx.set(input.collection, input.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_DOCUMENT',
        module: meta.module,
        entityType: input.collection,
        entityId: input.id,
        entityLabel: input.label,
        siteId: input.siteId || (existing.siteId as string | undefined),
        beforeSummary: `редакция на документ ${input.label}`,
        afterSummary: input.summaryNote || changedSummary.slice(0, 180) || JSON.stringify(input.patch).slice(0, 120),
      });
      return next;
    });
  }

  async updateRequestFull(
    ctx: ActorContext,
    input: {
      requestId: string;
      siteId?: string;
      brigadeId?: string;
      neededDate?: string;
      comment?: string;
      attachmentName?: string;
      levelCode?: string;
      stageId?: string;
      status?: RequestStatus;
      items?: Array<{
        materialId: string;
        qtyRequested: number;
        unitPriceEur?: number;
        levelCode?: string;
        stageId?: string;
        wbsCode?: string;
        note?: string;
        reason?: string;
      }>;
    }
  ): Promise<ErpRequest> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_request',
      3,
      'Нямате права за пълна редакция на заявка.',
      settingsSnapshot
    );
    const [allKss, allContracts, allOffers] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpContract>('erp_contracts'),
      this.repo.listAll<ErpOffer>('erp_offers'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      const req = await tx.get<ErpRequest>('erp_requests', input.requestId);
      if (!req) throw new NotFoundError('Заявката не е намерена.');

      const targetSiteId = input.siteId || req.siteId;
      const site = await tx.get<ErpSite>('erp_sites', targetSiteId);
      if (!site) throw new NotFoundError('Избраният обект не съществува.');

      const todayIso = nowIso().slice(0, 10);
      const activeContracts = allContracts.filter(
        (c) =>
          !c.archived &&
          c.kind === 'supplier_framework' &&
          c.status === 'active' &&
          (!c.endDate || c.endDate >= todayIso)
      );

      let builtLines: DocumentLineItem[] = req.items || [];
      if (input.items && input.items.length > 0) {
        builtLines = [];
        for (let idx = 0; idx < input.items.length; idx++) {
          const rl = input.items[idx];
          const qty = Number(rl.qtyRequested || 0);
          if (qty <= 0) {
            throw new ValidationError('Количеството на всеки ред в заявката трябва да бъде по-голямо от 0.');
          }
          const material = await tx.get<ErpMaterial>('erp_materials', rl.materialId);
          if (!material) {
            throw new NotFoundError(`Материалът (${rl.materialId}) не съществува.`);
          }

          let unitPriceEur =
            rl.unitPriceEur !== undefined && Number(rl.unitPriceEur) > 0
              ? Number(rl.unitPriceEur)
              : 0;
          if (unitPriceEur <= 0) {
            for (const c of activeContracts) {
              const ci = c.items?.find((it) => it.materialId === material.id);
              if (ci && ci.unitPriceEur > 0) {
                unitPriceEur = ci.unitPriceEur;
                break;
              }
            }
          }
          if (unitPriceEur <= 0) {
            const activeOffer = allOffers.find(
              (o) =>
                !o.archived &&
                o.materialId === material.id &&
                (o.status === 'selected' || o.status === 'active') &&
                (!o.validUntil || o.validUntil >= todayIso)
            );
            unitPriceEur = activeOffer?.unitPriceEur || material.unitPriceEur || 0;
          }

          const lineLevel = rl.levelCode || input.levelCode || req.levelCode;
          const lineStage = rl.stageId || input.stageId || req.stageId;
          const matchingKss =
            allKss.find(
              (k) =>
                !k.archived &&
                k.siteId === site.id &&
                k.materialId === material.id &&
                ((lineStage && k.stageId === lineStage) || (lineLevel && k.levelCode === lineLevel))
            ) ||
            allKss.find((k) => !k.archived && k.siteId === site.id && k.materialId === material.id);

          let lineStatus: DocumentLineStatus = 'ok';
          let lineReason = rl.reason?.trim() || undefined;
          if (matchingKss) {
            const projected = round2(matchingKss.consumedQty + matchingKss.committedQty + qty);
            const stageLocked =
              matchingKss.unlockPhase === 'future_locked' || matchingKss.unlockedQty <= 0;
            if (projected > matchingKss.unlockedQty) {
              const isHard = matchingKss.limitMode === 'hard' || site.limitMode === 'hard';
              if (isHard && input.items.length > 1) {
                lineStatus = 'blocked_hard_pending_okd';
                lineReason = stageLocked
                  ? `HARD (чака ОКД): заключен бъдещ етап по график (${matchingKss.kssCode})`
                  : `HARD (чака ОКД): надвишава КСС лимит ${matchingKss.unlockedQty} ${matchingKss.unit} (${matchingKss.kssCode})`;
              } else {
                lineStatus = 'soft_warning';
                lineReason = stageLocked
                  ? `SOFT предупреждение: бъдещ етап (${matchingKss.kssCode})`
                  : `SOFT предупреждение: прогноза ${projected} > отключени ${matchingKss.unlockedQty} ${matchingKss.unit}`;
              }
            }
          }

          builtLines.push({
            lineId: `LN-${idx + 1}`,
            materialId: material.id,
            code: material.code,
            materialName: material.name,
            unit: material.unit,
            qtyRequested: qty,
            unitPriceEur: round2(unitPriceEur),
            lineTotalEur: round2(qty * unitPriceEur),
            buyerGroup: material.buyerRoleOwner,
            stageId: lineStage || matchingKss?.stageId,
            wbsCode: rl.wbsCode || matchingKss?.wbsCode,
            levelCode: lineLevel || matchingKss?.levelCode,
            lineStatus,
            reason: lineReason,
            note: rl.note?.trim() || undefined,
          });
        }
      }

      const firstLine = builtLines[0];
      const buyerGroups = Array.from(
        new Set(builtLines.map((l) => l.buyerGroup).filter((g): g is string => Boolean(g)))
      );
      const totalEstimatedEur =
        builtLines.length > 0
          ? round2(builtLines.reduce((sum, l) => sum + l.lineTotalEur, 0))
          : req.totalEstimatedEur;

      const prevCount = req.items?.length || 1;
      const prevTotal = req.totalEstimatedEur ?? 0;

      const updated: ErpRequest = {
        ...req,
        siteId: site.id,
        brigadeId: input.brigadeId || req.brigadeId,
        materialId: firstLine ? firstLine.materialId : req.materialId,
        quantity: firstLine ? firstLine.qtyRequested || 0 : req.quantity,
        unit: firstLine ? firstLine.unit : req.unit,
        items: builtLines.length > 0 ? builtLines : req.items,
        buyerGroups: buyerGroups.length > 0 ? buyerGroups : req.buyerGroups,
        buyerGroup:
          buyerGroups.join(', ') || firstLine?.buyerGroup || req.buyerGroup || 'Общи материали',
        levelCode:
          input.levelCode !== undefined ? input.levelCode || undefined : req.levelCode,
        stageId: input.stageId !== undefined ? input.stageId || undefined : req.stageId,
        totalEstimatedEur,
        neededDate: input.neededDate || req.neededDate,
        comment: input.comment !== undefined ? input.comment.trim() || req.comment : req.comment,
        attachmentName:
          input.attachmentName !== undefined
            ? input.attachmentName.trim() || undefined
            : req.attachmentName,
        status: input.status || req.status,
      };

      tx.set('erp_requests', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_REQUEST_FULL',
        module: 3,
        entityType: 'request',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${builtLines.length || 1} поз.`,
        siteId: updated.siteId,
        beforeSummary: `lines=${prevCount}, estEur=${prevTotal}, status=${req.status}, needed=${req.neededDate}`,
        afterSummary: `lines=${builtLines.length || 1}, estEur=${updated.totalEstimatedEur || 0}, status=${updated.status}, needed=${updated.neededDate}`,
      });

      return updated;
    });
  }

  async updateOrderFull(
    ctx: ActorContext,
    input: {
      orderId: string;
      siteId?: string;
      supplierId?: string;
      offerId?: string;
      contractId?: string;
      cashPurchase?: boolean;
      status?: OrderStatus;
      note?: string;
      items?: Array<{
        materialId: string;
        quantity: number;
        unitPriceEur?: number;
        siteId?: string;
      }>;
    }
  ): Promise<ErpOrder> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_order',
      3,
      'Нямате права за редакция на поръчка.',
      settingsSnapshot
    );
    const [allMaterials, kssList] = await Promise.all([
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpKssLimit>('erp_kss'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      const order = await tx.get<ErpOrder>('erp_orders', input.orderId);
      if (!order) throw new NotFoundError('Поръчката не е намерена.');

      const hasFinancialRowChanges =
        input.items !== undefined ||
        (input.supplierId !== undefined && input.supplierId !== order.supplierId);
      if (
        (order.status === 'delivered' || order.status === 'matched') &&
        hasFinancialRowChanges
      ) {
        throw new ValidationError(
          `Поръчка ${order.code} вече е доставена/сверена (${order.status}): артикулните редове и цените са заключени.`
        );
      }

      const targetSiteId = input.siteId || order.siteId;
      const site = await tx.get<ErpSite>('erp_sites', targetSiteId);
      if (!site) throw new NotFoundError('Обектът не е намерен.');

      const targetSupplierId = input.supplierId || order.supplierId;
      const supplier = await tx.get<ErpSupplier>('erp_suppliers', targetSupplierId);
      if (!supplier) throw new NotFoundError('Доставчикът не е намерен.');

      const wasCommitted = order.commitmentBooked ?? order.status !== 'draft';
      if (wasCommitted && hasFinancialRowChanges) {
        await this.applyOrderCommitmentInTx(tx, order, kssList, -1);
      }

      let nextItems: OrderItem[] = order.items;
      if (input.items && input.items.length > 0) {
        const grouped = new Map<string, OrderItem>();
        for (const raw of input.items) {
          const qty = round2(Number(raw.quantity || 0));
          if (qty <= 0) {
            throw new ValidationError('Количеството по всеки ред на поръчката трябва да е > 0.');
          }
          const mat =
            (await tx.get<ErpMaterial>('erp_materials', raw.materialId)) ||
            allMaterials.find((m) => m.id === raw.materialId);
          if (!mat) throw new NotFoundError(`Материалът (${raw.materialId}) не е намерен.`);

          const prevItem = order.items.find((i) => i.materialId === mat.id);
          const price =
            raw.unitPriceEur !== undefined && Number(raw.unitPriceEur) > 0
              ? round2(Number(raw.unitPriceEur))
              : prevItem?.unitPriceEur ?? mat.unitPriceEur;
          const rowSiteId = raw.siteId || site.id;

          const ex = grouped.get(mat.id);
          if (ex) {
            ex.qtyOrdered = round2(ex.qtyOrdered + qty);
            ex.siteQty = {
              ...(ex.siteQty || {}),
              [rowSiteId]: round2((ex.siteQty?.[rowSiteId] || 0) + qty),
            };
          } else {
            grouped.set(mat.id, {
              materialId: mat.id,
              materialName: mat.name,
              unit: mat.unit,
              qtyOrdered: qty,
              qtyDelivered: prevItem?.qtyDelivered || 0,
              unitPriceEur: price,
              siteQty: { [rowSiteId]: qty },
            });
          }
        }
        nextItems = Array.from(grouped.values());
      }

      const nextTotalEur = round2(
        nextItems.reduce((s, it) => s + round2(it.qtyOrdered * it.unitPriceEur), 0)
      );
      const nextStatus = input.status || order.status;
      const nextCommitted = nextStatus !== 'draft';

      const updated: ErpOrder = {
        ...order,
        siteId: site.id,
        siteIds: Array.from(new Set([site.id, ...(order.siteIds || [])])),
        supplierId: supplier.id,
        offerId: input.offerId !== undefined ? input.offerId || undefined : order.offerId,
        contractId:
          input.contractId !== undefined ? input.contractId || undefined : order.contractId,
        cashPurchase:
          input.cashPurchase !== undefined ? Boolean(input.cashPurchase) : order.cashPurchase,
        items: nextItems,
        totalAmountEur: nextTotalEur,
        status: nextStatus,
        commitmentBooked: nextCommitted,
      };

      tx.set('erp_orders', updated.id, updated);

      if (nextCommitted && (hasFinancialRowChanges || !wasCommitted)) {
        await this.applyOrderCommitmentInTx(tx, updated, kssList, 1, site);
      } else if (!nextCommitted && wasCommitted && !hasFinancialRowChanges) {
        await this.applyOrderCommitmentInTx(tx, order, kssList, -1, site);
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_ORDER_FULL',
        module: 3,
        entityType: 'order',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${supplier.name}`,
        siteId: updated.siteId,
        beforeSummary: `items=${order.items.length}, total=€${order.totalAmountEur}, status=${order.status}`,
        afterSummary: `items=${updated.items.length}, total=€${updated.totalAmountEur}, status=${updated.status}`,
      });

      return updated;
    });
  }

  async updateDeliveryFull(
    ctx: ActorContext,
    input: {
      deliveryId: string;
      siteId?: string;
      toWarehouseId?: string;
      supplierId?: string;
      orderId?: string;
      invoiceNumber?: string;
      batchNo?: string;
      hasDamage?: boolean;
      damageNotes?: string;
      photoNames?: string[];
      levelCode?: string;
      stageId?: string;
      physicalOriginalReceived?: boolean;
      items?: Array<{
        materialId: string;
        qtyExpected: number;
        qtyReceived: number;
        unitPriceEur?: number;
        hasDamage?: boolean;
        reason?: string;
        note?: string;
        stageId?: string;
        levelCode?: string;
      }>;
    }
  ): Promise<ErpDelivery> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'confirm_delivery',
      1,
      'Нямате права за редакция на доставка.',
      settingsSnapshot
    );

    return this.runOriginTx(ctx, async (tx) => {
      const settings = await this.loadSettings(tx);
      const del = await tx.get<ErpDelivery>('erp_deliveries', input.deliveryId);
      if (!del) throw new NotFoundError('Доставката не е намерена.');

      const delDate = (del.clockOfflineAt || del.createdAt || '').slice(0, 10);
      const isPeriodClosed = Boolean(
        settings.closedPeriodUntil && delDate && delDate <= settings.closedPeriodUntil
      );
      const hasLineEdit = Array.isArray(input.items) && input.items.length > 0;
      if (isPeriodClosed && hasLineEdit) {
        throw new ValidationError(
          `Одобрен/приключен документ (${del.code}): доставката от ${delDate} е в приключен счетоводен период до ${settings.closedPeriodUntil}. Финансовите редове и количествата са заключени, позволена е редакция само на бележки и прикачени файлове.`
        );
      }

      const targetWhId = input.toWarehouseId || del.toWarehouseId;
      const wh = await tx.get<ErpWarehouse>('erp_warehouses', targetWhId);
      if (!wh) throw new NotFoundError('Приемащият склад не е намерен.');

      let docLines: DocumentLineItem[] = del.items || [];
      let totalAmountEur = del.totalAmountEur || 0;
      const ts = nowIso();

      if (hasLineEdit && input.items) {
        // Compute previous received quantities per material to adjust inventory delta cleanly
        const prevQtyByMat = new Map<string, number>();
        if (del.items && del.items.length > 0) {
          for (const pit of del.items) {
            prevQtyByMat.set(
              pit.materialId,
              round2((prevQtyByMat.get(pit.materialId) || 0) + Number(pit.qtyReceived || 0))
            );
          }
        } else if (del.materialId) {
          prevQtyByMat.set(del.materialId, round2(Number(del.qtyReceived || 0)));
        }

        docLines = [];
        const newQtyByMat = new Map<string, { qty: number; unitPrice: number; unit: string }>();

        for (let idx = 0; idx < input.items.length; idx++) {
          const rl = input.items[idx];
          const qtyExp = round2(Number(rl.qtyExpected || 0));
          const qtyRec = round2(Number(rl.qtyReceived || 0));
          if (qtyRec < 0 || qtyExp < 0) {
            throw new ValidationError('Количествата за приемане не могат да бъдат отрицателни.');
          }
          const mat = await tx.get<ErpMaterial>('erp_materials', rl.materialId);
          if (!mat) throw new NotFoundError(`Материалът (${rl.materialId}) не е намерен.`);

          const unitPrice =
            rl.unitPriceEur !== undefined && Number(rl.unitPriceEur) > 0
              ? round2(Number(rl.unitPriceEur))
              : mat.unitPriceEur;
          const lineHasShortage = qtyExp > 0 && qtyRec < qtyExp - 0.0001;
          const lineHasDamage = Boolean(rl.hasDamage || input.hasDamage);

          docLines.push({
            lineId: `LN-${idx + 1}`,
            materialId: mat.id,
            code: mat.code,
            materialName: mat.name,
            unit: mat.unit,
            qtyOrdered: qtyExp,
            qtyReceived: qtyRec,
            unitPriceEur: unitPrice,
            lineTotalEur: round2(qtyRec * unitPrice),
            buyerGroup: mat.buyerRoleOwner,
            stageId: rl.stageId || input.stageId || del.stageId,
            levelCode: rl.levelCode || input.levelCode || del.levelCode,
            lineStatus: lineHasDamage || lineHasShortage ? 'claim_flagged' : 'ok',
            reason: rl.reason?.trim() || undefined,
            note: rl.note?.trim() || undefined,
          });

          const cur = newQtyByMat.get(mat.id);
          newQtyByMat.set(mat.id, {
            qty: round2((cur?.qty || 0) + qtyRec),
            unitPrice,
            unit: mat.unit,
          });
        }

        totalAmountEur = round2(docLines.reduce((s, l) => s + l.lineTotalEur, 0));

        // Apply inventory balance deltas if delivery was already confirmed/received
        if (del.status !== 'pending_office' && del.status !== 'draft_ramp' && del.status !== 'in_transit') {
          const allMatIds = Array.from(
            new Set([...prevQtyByMat.keys(), ...newQtyByMat.keys()])
          );
          for (const mId of allMatIds) {
            const oldQ = prevQtyByMat.get(mId) || 0;
            const newEntry = newQtyByMat.get(mId);
            const newQ = newEntry?.qty || 0;
            const delta = round2(newQ - oldQ);
            if (Math.abs(delta) < 0.0001) continue;
            const invKey = `${wh.id}__${mId}`;
            const inv = await tx.get<ErpInventoryBalance>('erp_inventory', invKey);
            const nextQty = Math.max(0, round2((inv?.qty || 0) + delta));
            const unitCost = newEntry?.unitPrice || inv?.avgUnitCostEur || 0;
            tx.set('erp_inventory', invKey, {
              id: invKey,
              warehouseId: wh.id,
              materialId: mId,
              qty: nextQty,
              reservedQty: inv?.reservedQty || 0,
              unit: newEntry?.unit || inv?.unit || 'бр.',
              lastMovementAt: ts,
              avgUnitCostEur: unitCost,
              totalValueEur: round2(nextQty * unitCost),
            });
          }
        }
      }

      const firstLine = docLines[0];
      const updated: ErpDelivery = {
        ...del,
        siteId: input.siteId || del.siteId || wh.siteId,
        toWarehouseId: wh.id,
        supplierId: input.supplierId !== undefined ? input.supplierId || undefined : del.supplierId,
        orderId: input.orderId !== undefined ? input.orderId || undefined : del.orderId,
        materialId: firstLine ? firstLine.materialId : del.materialId,
        qtyExpected: firstLine ? firstLine.qtyOrdered || 0 : del.qtyExpected,
        qtyReceived: firstLine ? firstLine.qtyReceived || 0 : del.qtyReceived,
        unit: firstLine ? firstLine.unit : del.unit,
        items: docLines.length > 0 ? docLines : del.items,
        totalAmountEur,
        invoiceNumber:
          input.invoiceNumber !== undefined
            ? input.invoiceNumber.trim() || undefined
            : del.invoiceNumber,
        batchNo: input.batchNo !== undefined ? input.batchNo.trim() || del.batchNo : del.batchNo,
        hasDamage: input.hasDamage !== undefined ? Boolean(input.hasDamage) : del.hasDamage,
        damageNotes:
          input.damageNotes !== undefined
            ? input.damageNotes.trim() || undefined
            : del.damageNotes,
        photoNames: input.photoNames ?? del.photoNames,
        levelCode:
          input.levelCode !== undefined ? input.levelCode || undefined : del.levelCode,
        stageId: input.stageId !== undefined ? input.stageId || undefined : del.stageId,
        physicalOriginalReceived:
          input.physicalOriginalReceived !== undefined
            ? Boolean(input.physicalOriginalReceived)
            : del.physicalOriginalReceived,
      };

      tx.set('erp_deliveries', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_DELIVERY_FULL',
        module: 1,
        entityType: 'delivery',
        entityId: updated.id,
        entityLabel: `${updated.code} · ${docLines.length || 1} поз.`,
        siteId: updated.siteId,
        beforeSummary: `lines=${del.items?.length || 1}, total=€${del.totalAmountEur || 0}, qtyRec=${del.qtyReceived}`,
        afterSummary: `lines=${docLines.length || 1}, total=€${updated.totalAmountEur || 0}, qtyRec=${updated.qtyReceived}`,
      });

      return updated;
    });
  }

  async updateInvoiceFull(
    ctx: ActorContext,
    input: {
      invoiceId: string;
      number?: string;
      supplierId?: string;
      orderId?: string;
      deliveryId?: string;
      docType?: InvoiceDocType;
      priceMode?: InvoicePriceMode;
      vatRegime?: InvoiceVatRegime;
      issuedAt?: string;
      taxEventDate?: string;
      dueDate?: string;
      totalAmountEur?: number;
      invoiceQty?: number;
      siteAllocations?: Array<{ siteId: string; pct: number }>;
      physicalOriginalReceived?: boolean;
      notes?: string;
      lineItems?: Array<{
        materialId: string;
        materialName: string;
        unit: string;
        orderedQty: number;
        receivedQty: number;
        invoicedQty: number;
        unitPriceEur: number;
        totalEur: number;
      }>;
    }
  ): Promise<ErpInvoice> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_invoice',
      2,
      'Нямате права за редакция на фактура.',
      settingsSnapshot
    );

    return this.runOriginTx(ctx, async (tx) => {
      const settings = await this.loadSettings(tx);
      const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
      if (!inv) throw new NotFoundError('Фактурата не е намерена.');

      const isLockedInvoice =
        inv.approvalStatus === 'approved' ||
        inv.approvalStatus === 'urgent_approved' ||
        inv.paymentStatus === 'paid_bank' ||
        inv.paymentStatus === 'partially_paid';

      const nextLineItems = input.lineItems ?? inv.lineItems;
      const computedLinesSum =
        nextLineItems && nextLineItems.length > 0
          ? round2(
              nextLineItems.reduce(
                (s, l) => s + round2(Number(l.invoicedQty || 0) * Number(l.unitPriceEur || 0)),
                0
              )
            )
          : undefined;
      const desiredTotal =
        input.totalAmountEur !== undefined && Number(input.totalAmountEur) > 0
          ? round2(Number(input.totalAmountEur))
          : computedLinesSum !== undefined && computedLinesSum > 0
            ? computedLinesSum
            : inv.totalAmountEur;

      const attemptsFinancialChange =
        Math.abs(desiredTotal - inv.totalAmountEur) > 0.01 ||
        (input.supplierId !== undefined && input.supplierId !== inv.supplierId) ||
        (input.vatRegime !== undefined && input.vatRegime !== inv.vatRegime) ||
        (input.priceMode !== undefined && input.priceMode !== inv.priceMode) ||
        (input.lineItems !== undefined &&
          JSON.stringify(input.lineItems) !== JSON.stringify(inv.lineItems));

      if (isLockedInvoice && attemptsFinancialChange) {
        throw new ValidationError(
          `Одобрен/платен документ (${inv.number}): финансовите редове и суми са заключени, позволена е редакция само на бележки и прикачени файлове. За корекция на суми използвайте сторно или кредитно известие.`
        );
      }

      if (isLockedInvoice) {
        const updatedNotesOnly: ErpInvoice = {
          ...inv,
          dueDate: input.dueDate || inv.dueDate,
          physicalOriginalReceived:
            input.physicalOriginalReceived !== undefined
              ? Boolean(input.physicalOriginalReceived)
              : inv.physicalOriginalReceived,
          receiptPhase:
            input.physicalOriginalReceived || inv.physicalOriginalReceived
              ? 'phase2_original'
              : inv.receiptPhase,
          threeWayMatch: {
            ...inv.threeWayMatch,
            notes: input.notes?.trim()
              ? `${inv.threeWayMatch.notes} | Бележка: ${input.notes.trim()}`
              : inv.threeWayMatch.notes,
          },
        };
        tx.set('erp_invoices', updatedNotesOnly.id, updatedNotesOnly);
        this.pushAudit(tx, ctx, effective, {
          action: 'UPDATE_INVOICE_NOTES',
          module: 2,
          entityType: 'invoice',
          entityId: updatedNotesOnly.id,
          entityLabel: updatedNotesOnly.number,
          siteId: updatedNotesOnly.siteAllocations[0]?.siteId,
          beforeSummary: `locked invoice (${inv.approvalStatus}/${inv.paymentStatus})`,
          afterSummary: `notes/original updated`,
        });
        return updatedNotesOnly;
      }

      const priceMode = input.priceMode || inv.priceMode || settings.defaultInvoicePriceMode || 'excl_vat';
      const vatRegime = input.vatRegime || inv.vatRegime || '20_standard';
      const vat = computeInvoiceVatBreakdown(desiredTotal, priceMode, vatRegime, settings.taxRegimes);
      const costingAmt = vat.costingAmount;

      const orderId = input.orderId !== undefined ? input.orderId || undefined : inv.orderId;
      const deliveryId =
        input.deliveryId !== undefined ? input.deliveryId || undefined : inv.deliveryId;
      const order = orderId ? await tx.get<ErpOrder>('erp_orders', orderId) : null;
      const delivery = deliveryId ? await tx.get<ErpDelivery>('erp_deliveries', deliveryId) : null;

      const orderQty = order ? round2(order.items.reduce((s, it) => s + it.qtyOrdered, 0)) : 0;
      const orderAmt = order ? order.totalAmountEur : 0;
      const receiptQty = delivery
        ? delivery.items && delivery.items.length > 0
          ? round2(delivery.items.reduce((s, it) => s + Number(it.qtyReceived || 0), 0))
          : delivery.qtyReceived
        : 0;
      const invoiceQty =
        input.invoiceQty !== undefined && Number(input.invoiceQty) > 0
          ? round2(Number(input.invoiceQty))
          : nextLineItems && nextLineItems.length > 0
            ? round2(nextLineItems.reduce((s, l) => s + Number(l.invoicedQty || 0), 0))
            : inv.threeWayMatch.invoiceQty;

      const toleranceEur = settings.threeWayToleranceEur ?? 1;
      const compareAmt = order ? orderAmt : costingAmt;
      const varianceEur = round2(costingAmt - compareAmt);
      const qtyMatches =
        order && delivery
          ? Math.abs(receiptQty - invoiceQty) < 0.01 && receiptQty <= orderQty + 0.01
          : true;
      const isMatched = qtyMatches && Math.abs(varianceEur) <= toleranceEur && !delivery?.hasDamage;

      const rawAllocs =
        input.siteAllocations && input.siteAllocations.length > 0
          ? input.siteAllocations
          : inv.siteAllocations.map((a) => ({ siteId: a.siteId, pct: a.pct }));

      const updated: ErpInvoice = {
        ...inv,
        number: input.number !== undefined ? input.number.trim() || inv.number : inv.number,
        supplierId: input.supplierId || inv.supplierId,
        orderId,
        deliveryId,
        docType: input.docType || inv.docType,
        priceMode: vat.priceMode,
        vatRegime: vat.vatRegime,
        vatRate: vat.vatRate,
        netAmount: vat.netAmount,
        vatAmount: vat.vatAmount,
        grossAmount: vat.grossAmount,
        issuedAt: input.issuedAt || inv.issuedAt,
        taxEventDate: input.taxEventDate || input.issuedAt || inv.taxEventDate,
        dueDate: input.dueDate || inv.dueDate,
        totalAmountEur: costingAmt,
        siteAllocations: rawAllocs.map((a) => ({
          siteId: a.siteId,
          pct: Number(a.pct),
          amountEur: round2((costingAmt * Number(a.pct)) / 100),
        })),
        lineItems: nextLineItems,
        physicalOriginalReceived:
          input.physicalOriginalReceived !== undefined
            ? Boolean(input.physicalOriginalReceived)
            : inv.physicalOriginalReceived,
        receiptPhase:
          input.physicalOriginalReceived ?? inv.physicalOriginalReceived
            ? 'phase2_original'
            : inv.receiptPhase,
        threeWayMatch: {
          status: isMatched ? 'matched' : 'mismatch_hold',
          orderQty,
          receiptQty,
          invoiceQty,
          orderAmountEur: compareAmt,
          invoiceAmountEur: costingAmt,
          varianceEur,
          notes: input.notes?.trim()
            ? input.notes.trim()
            : isMatched
              ? `Обновена тройна сверка по ДО: €${vat.netAmount} (ДДС €${vat.vatAmount}, Общо €${vat.grossAmount}).`
              : `Отклонение след редакция на фактура: разлика €${varianceEur}.`,
        },
      };

      tx.set('erp_invoices', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_INVOICE_FULL',
        module: 2,
        entityType: 'invoice',
        entityId: updated.id,
        entityLabel: updated.number,
        siteId: updated.siteAllocations[0]?.siteId,
        beforeSummary: `net=€${inv.netAmount ?? inv.totalAmountEur}, gross=€${inv.grossAmount ?? inv.totalAmountEur}, lines=${inv.lineItems?.length || 1}`,
        afterSummary: `net=€${updated.netAmount}, gross=€${updated.grossAmount}, lines=${updated.lineItems?.length || 1}, 3way=${updated.threeWayMatch.status}`,
      });

      return updated;
    });
  }

  async updateClaimFull(
    ctx: ActorContext,
    input: {
      claimId: string;
      siteId?: string;
      supplierId?: string;
      subcontractorId?: string;
      brigadeId?: string;
      deliveryId?: string;
      orderId?: string;
      invoiceId?: string;
      reason?: string;
      holdPayment?: boolean;
      photoNames?: string[];
      resolutionType?: 'replacement' | 'credit_note' | 'deduction';
      items?: Array<{
        materialId: string;
        qtyClaimed: number;
        unitPriceEur?: number;
        discrepancyType?: ClaimDiscrepancyType;
        note?: string;
      }>;
    }
  ): Promise<ErpClaim> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'create_claim',
      1,
      'Нямате права за редакция на рекламация.',
      settingsSnapshot
    );

    return this.runOriginTx(ctx, async (tx) => {
      const claim = await tx.get<ErpClaim>('erp_claims', input.claimId);
      if (!claim) throw new NotFoundError('Рекламацията не е намерена.');

      let docItems: DocumentLineItem[] = claim.items || [];
      let totalAmountEur = claim.amountEur;

      if (input.items && input.items.length > 0) {
        docItems = [];
        totalAmountEur = 0;
        for (let idx = 0; idx < input.items.length; idx++) {
          const raw = input.items[idx];
          const qty = round2(Number(raw.qtyClaimed || 0));
          if (qty <= 0) {
            throw new ValidationError('Рекламираното количество на всеки ред трябва да е > 0.');
          }
          const mat = await tx.get<ErpMaterial>('erp_materials', raw.materialId);
          if (!mat) throw new NotFoundError(`Материалът (${raw.materialId}) не е намерен.`);

          const unitPrice =
            raw.unitPriceEur !== undefined && Number(raw.unitPriceEur) > 0
              ? round2(Number(raw.unitPriceEur))
              : mat.unitPriceEur;
          const lineTotal = round2(qty * unitPrice);
          totalAmountEur = round2(totalAmountEur + lineTotal);

          docItems.push({
            lineId: `LN-${idx + 1}`,
            materialId: mat.id,
            code: mat.code,
            materialName: mat.name,
            unit: mat.unit,
            qtyClaimed: qty,
            discrepancyType: raw.discrepancyType || 'shortage',
            unitPriceEur: unitPrice,
            lineTotalEur: lineTotal,
            lineStatus: 'claim_flagged',
            note: raw.note?.trim() || undefined,
          });
        }
      }

      const firstLine = docItems[0];
      const updated: ErpClaim = {
        ...claim,
        siteId: input.siteId || claim.siteId,
        supplierId: input.supplierId !== undefined ? input.supplierId || undefined : claim.supplierId,
        subcontractorId:
          input.subcontractorId !== undefined
            ? input.subcontractorId || undefined
            : claim.subcontractorId,
        brigadeId: input.brigadeId !== undefined ? input.brigadeId || undefined : claim.brigadeId,
        deliveryId: input.deliveryId !== undefined ? input.deliveryId || undefined : claim.deliveryId,
        orderId: input.orderId !== undefined ? input.orderId || undefined : claim.orderId,
        invoiceId: input.invoiceId !== undefined ? input.invoiceId || undefined : claim.invoiceId,
        materialId: firstLine ? firstLine.materialId : claim.materialId,
        qty: firstLine ? firstLine.qtyClaimed : claim.qty,
        items: docItems.length > 0 ? docItems : claim.items,
        amountEur: totalAmountEur,
        reason: input.reason !== undefined ? input.reason.trim() || claim.reason : claim.reason,
        holdPayment:
          input.holdPayment !== undefined ? Boolean(input.holdPayment) : claim.holdPayment,
        photoNames: input.photoNames ?? claim.photoNames,
        photoAttachmentName: input.photoNames?.[0] ?? claim.photoAttachmentName,
        resolutionType: input.resolutionType || claim.resolutionType,
      };

      tx.set('erp_claims', updated.id, updated);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_CLAIM_FULL',
        module: 1,
        entityType: 'claim',
        entityId: updated.id,
        entityLabel: `${updated.code} · €${updated.amountEur}`,
        siteId: updated.siteId,
        beforeSummary: `lines=${claim.items?.length || 1}, amount=€${claim.amountEur}, hold=${claim.holdPayment}`,
        afterSummary: `lines=${docItems.length || 1}, amount=€${updated.amountEur}, hold=${updated.holdPayment}`,
      });

      return updated;
    });
  }

  async updateWarehouse(
    ctx: ActorContext,
    input: {
      warehouseId: string;
      name?: string;
      code?: string;
      location?: string;
      managerName?: string;
      siteId?: string;
      type?: 'central' | 'buffer' | 'site';
      capacitySqm?: number;
      phone?: string;
      workingHours?: string;
      notes?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpWarehouse> {
    const effective = resolveEffectiveRole(ctx);
    const allowed: RoleId[] = ['okd', 'operator', 'cs'];
    if (!allowed.includes(effective)) {
      throw new PermissionError('Само Ръководител ОКД, Оператор офис или Началник ЦС може да редактира склад.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const wh = await tx.get<ErpWarehouse>('erp_warehouses', input.warehouseId);
      if (!wh) throw new NotFoundError('Складът не е намерен.');

      const next: ErpWarehouse = {
        ...wh,
        name: input.name !== undefined ? input.name.trim() || wh.name : wh.name,
        code: input.code !== undefined ? input.code.trim().toUpperCase() || wh.code : wh.code,
        location: input.location !== undefined ? input.location.trim() || wh.location : wh.location,
        managerName:
          input.managerName !== undefined ? input.managerName.trim() || wh.managerName : wh.managerName,
        type: input.type ?? wh.type,
        siteId: input.siteId !== undefined ? input.siteId || undefined : wh.siteId,
        capacitySqm:
          input.capacitySqm !== undefined ? Number(input.capacitySqm) || undefined : wh.capacitySqm,
        phone: input.phone !== undefined ? input.phone.trim() || undefined : wh.phone,
        workingHours:
          input.workingHours !== undefined ? input.workingHours.trim() || undefined : wh.workingHours,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : wh.notes,
        photoUrl: input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : wh.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : wh.photoStoragePath,
      };
      tx.set('erp_warehouses', next.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_WAREHOUSE',
        module: 1,
        entityType: 'warehouse',
        entityId: next.id,
        entityLabel: `${next.code} · ${next.name}`,
        siteId: next.siteId,
        beforeSummary: `name=${wh.name}, manager=${wh.managerName}, loc=${wh.location}`,
        afterSummary: `name=${next.name}, manager=${next.managerName}, loc=${next.location}`,
      });
      return next;
    });
  }

  async updateDmaAsset(
    ctx: ActorContext,
    input: {
      dmaId: string;
      name?: string;
      manufacturer?: string;
      model?: string;
      serialNumber?: string;
      responsiblePerson?: string;
      status?: 'in_use' | 'free' | 'service' | 'damaged';
      dailyInternalRateEur?: number;
      hourlyInternalRateEur?: number;
      warrantyUntil?: string;
      nextServiceDate?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpDmaAsset> {
    const effective = resolveEffectiveRole(ctx);
    const allowed: RoleId[] = ['okd', 'operator', 'inspector', 'cs', 'buyer'];
    if (!allowed.includes(effective)) {
      throw new PermissionError('Нямате права за редакция на ДМА актив.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const dma = await tx.get<ErpDmaAsset>('erp_dma', input.dmaId);
      if (!dma) throw new NotFoundError('Активът ДМА не е намерен.');

      const next: ErpDmaAsset = {
        ...dma,
        name: input.name !== undefined ? input.name.trim() || dma.name : dma.name,
        manufacturer:
          input.manufacturer !== undefined
            ? input.manufacturer.trim() || dma.manufacturer
            : dma.manufacturer,
        model: input.model !== undefined ? input.model.trim() || dma.model : dma.model,
        serialNumber:
          input.serialNumber !== undefined
            ? input.serialNumber.trim() || dma.serialNumber
            : dma.serialNumber,
        responsiblePerson:
          input.responsiblePerson !== undefined
            ? input.responsiblePerson.trim() || dma.responsiblePerson
            : dma.responsiblePerson,
        status: input.status ?? dma.status,
        dailyInternalRateEur:
          input.dailyInternalRateEur !== undefined
            ? round2(Number(input.dailyInternalRateEur))
            : dma.dailyInternalRateEur,
        hourlyInternalRateEur:
          input.hourlyInternalRateEur !== undefined
            ? round2(Number(input.hourlyInternalRateEur))
            : dma.hourlyInternalRateEur,
        warrantyUntil:
          input.warrantyUntil !== undefined
            ? input.warrantyUntil.trim() || dma.warrantyUntil
            : dma.warrantyUntil,
        nextServiceDate:
          input.nextServiceDate !== undefined
            ? input.nextServiceDate.trim() || dma.nextServiceDate
            : dma.nextServiceDate,
        photoUrl: input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : dma.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : dma.photoStoragePath,
      };
      tx.set('erp_dma', next.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_DMA_ASSET',
        module: 4,
        entityType: 'dma',
        entityId: next.id,
        entityLabel: `${next.inventoryNo} · ${next.name}`,
        siteId: next.siteId,
        beforeSummary: `name=${dma.name}, S/N=${dma.serialNumber}, resp=${dma.responsiblePerson}, status=${dma.status}`,
        afterSummary: `name=${next.name}, S/N=${next.serialNumber}, resp=${next.responsiblePerson}, status=${next.status}`,
      });
      return next;
    });
  }

  async updateBrigade(
    ctx: ActorContext,
    input: {
      brigadeId: string;
      name?: string;
      leaderName?: string;
      specialty?: string;
      siteId?: string;
      hourlyRateEur?: number;
      chipId?: string;
      pinCode?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpBrigade> {
    const effective = resolveEffectiveRole(ctx);
    const allowed: RoleId[] = ['okd', 'operator', 'tpo', 'site_manager'];
    if (!allowed.includes(effective)) {
      throw new PermissionError('Нямате права за редакция на бригада.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const brg = await tx.get<ErpBrigade>('erp_brigades', input.brigadeId);
      if (!brg) throw new NotFoundError('Бригадата не е намерена.');

      const next: ErpBrigade = {
        ...brg,
        name: input.name !== undefined ? input.name.trim() || brg.name : brg.name,
        leaderName:
          input.leaderName !== undefined ? input.leaderName.trim() || brg.leaderName : brg.leaderName,
        specialty:
          input.specialty !== undefined ? input.specialty.trim() || brg.specialty : brg.specialty,
        siteId: input.siteId || brg.siteId,
        hourlyRateEur:
          input.hourlyRateEur !== undefined
            ? round2(Number(input.hourlyRateEur))
            : brg.hourlyRateEur,
        chipId: input.chipId !== undefined ? input.chipId.trim() || brg.chipId : brg.chipId,
        pinCode: input.pinCode !== undefined ? input.pinCode.trim() || undefined : brg.pinCode,
        photoUrl: input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : brg.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : brg.photoStoragePath,
      };
      tx.set('erp_brigades', next.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_BRIGADE',
        module: 10,
        entityType: 'brigade',
        entityId: next.id,
        entityLabel: `${next.name} (${next.leaderName})`,
        siteId: next.siteId,
        beforeSummary: `name=${brg.name}, leader=${brg.leaderName}, rate=€${brg.hourlyRateEur || 0}`,
        afterSummary: `name=${next.name}, leader=${next.leaderName}, rate=€${next.hourlyRateEur || 0}`,
      });
      return next;
    });
  }

  async updateOffer(
    ctx: ActorContext,
    input: {
      offerId: string;
      title?: string;
      supplierId?: string;
      siteId?: string;
      unitPriceEur?: number;
      validUntil?: string;
      deliveryDays?: number;
      paymentTerms?: string;
      incoterms?: string;
      contactPerson?: string;
      notes?: string;
      status?: 'active' | 'closed' | 'selected';
      items?: ErpOfferLineItem[];
    }
  ): Promise<ErpOffer> {
    const effective = resolveEffectiveRole(ctx);
    const allowed: RoleId[] = ['okd', 'operator', 'buyer'];
    if (!allowed.includes(effective)) {
      throw new PermissionError('Само Ръководител ОКД, Оператор офис или Баер ПТО може да редактира оферта.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      const off = await tx.get<ErpOffer>('erp_offers', input.offerId);
      if (!off) throw new NotFoundError('Офертата не е намерена.');

      const nextItems = input.items && input.items.length > 0 ? input.items : off.items;
      const nextUnitPrice =
        input.unitPriceEur !== undefined && Number(input.unitPriceEur) > 0
          ? round2(Number(input.unitPriceEur))
          : nextItems && nextItems.length > 0
            ? round2(Number(nextItems[0].offeredUnitPriceEur))
            : off.unitPriceEur;
      const nextTotalOffered =
        nextItems && nextItems.length > 0
          ? round2(nextItems.reduce((s, it) => s + round2(Number(it.lineOfferedTotalEur || it.quantity * it.offeredUnitPriceEur)), 0))
          : nextUnitPrice;

      const next: ErpOffer = {
        ...off,
        title: input.title !== undefined ? input.title.trim() || undefined : off.title,
        supplierId: input.supplierId || off.supplierId,
        siteId: input.siteId !== undefined ? input.siteId || undefined : off.siteId,
        unitPriceEur: nextUnitPrice,
        items: nextItems,
        totalOfferedEur: nextTotalOffered,
        validUntil: input.validUntil || off.validUntil,
        deliveryDays:
          input.deliveryDays !== undefined ? Number(input.deliveryDays) || undefined : off.deliveryDays,
        paymentTerms:
          input.paymentTerms !== undefined ? input.paymentTerms.trim() || undefined : off.paymentTerms,
        incoterms:
          input.incoterms !== undefined ? input.incoterms.trim() || undefined : off.incoterms,
        contactPerson:
          input.contactPerson !== undefined
            ? input.contactPerson.trim() || undefined
            : off.contactPerson,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : off.notes,
        status: input.status ?? off.status,
      };
      tx.set('erp_offers', next.id, next);

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_OFFER',
        module: 3,
        entityType: 'offer',
        entityId: next.id,
        entityLabel: `${next.code}${next.title ? ` · ${next.title}` : ''}`,
        siteId: next.siteId,
        beforeSummary: `price=€${off.unitPriceEur}, valid=${off.validUntil}, status=${off.status}`,
        afterSummary: `price=€${next.unitPriceEur}, valid=${next.validUntil}, status=${next.status}`,
      });
      return next;
    });
  }

  async updateSiteConfig(
    ctx: ActorContext,
    input: {
      siteId: string;
      code?: string;
      name?: string;
      location?: string;
      address?: string;
      lat?: number;
      lng?: number;
      client?: string;
      limitMode?: 'soft' | 'hard';
      budgetEur?: number;
      technicalManager?: string;
      technicalManagerUserId?: string;
      technicalManagerPhone?: string;
      storekeeperUserId?: string;
      storekeeperName?: string;
      storekeeperPhone?: string;
      chiefArchitect?: string;
      upiNumber?: string;
      permitNumber?: string;
      buildingPermitNo?: string;
      buildingPermitDate?: string;
      constructionCategory?: string;
      constructionStage?: string;
      rzpSqm?: number;
      undergroundLevels?: number;
      aboveGroundLevels?: number;
      geofenceRadiusM?: number;
      rampWorkingHours?: string;
      startDate?: string;
      endDate?: string;
      notes?: string;
      status?: 'ok' | 'warn' | 'risk';
      statusText?: string;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpSite> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'edit_site', undefined, undefined, settingsSnapshot);
    const [kssList, allUsers] = await Promise.all([
      this.repo.listAll<ErpKssLimit>('erp_kss'),
      this.repo.listAll<ErpUser>('erp_users'),
    ]);
    return this.runOriginTx(ctx, async (tx) => {
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!site) throw new NotFoundError('Обектът не е намерен.');
      if (input.limitMode !== undefined && input.limitMode !== site.limitMode) {
        assertAuthorized(ctx, 'update_settings', 10, undefined, settingsSnapshot);
      }
      const tmUser = input.technicalManagerUserId
        ? allUsers.find((u) => u.id === input.technicalManagerUserId)
        : undefined;
      const skUser = input.storekeeperUserId
        ? allUsers.find((u) => u.id === input.storekeeperUserId)
        : undefined;

      const resolvedTmName =
        tmUser?.name || input.technicalManager?.trim() || site.technicalManager;
      const resolvedTmPhone =
        tmUser?.phone || input.technicalManagerPhone?.trim() || site.technicalManagerPhone;
      const resolvedSkName =
        skUser?.name || input.storekeeperName?.trim() || site.storekeeperName;
      const resolvedSkPhone =
        skUser?.phone || input.storekeeperPhone?.trim() || site.storekeeperPhone;

      const next: ErpSite = {
        ...site,
        code: input.code !== undefined ? input.code.trim().toUpperCase() || site.code : site.code,
        name: input.name !== undefined ? input.name.trim() || site.name : site.name,
        location:
          input.location !== undefined ? input.location.trim() || site.location : site.location,
        address: input.address !== undefined ? input.address.trim() || site.address : site.address,
        lat: input.lat !== undefined ? Number(input.lat) : site.lat,
        lng: input.lng !== undefined ? Number(input.lng) : site.lng,
        client: input.client !== undefined ? input.client.trim() || site.client : site.client,
        limitMode: input.limitMode ?? site.limitMode,
        budgetEur:
          input.budgetEur !== undefined && Number(input.budgetEur) > 0
            ? round2(Number(input.budgetEur))
            : site.budgetEur,
        technicalManager: resolvedTmName,
        technicalManagerUserId:
          input.technicalManagerUserId !== undefined
            ? input.technicalManagerUserId || undefined
            : site.technicalManagerUserId,
        technicalManagerPhone: resolvedTmPhone,
        storekeeperUserId:
          input.storekeeperUserId !== undefined
            ? input.storekeeperUserId || undefined
            : site.storekeeperUserId,
        storekeeperName: resolvedSkName,
        storekeeperPhone: resolvedSkPhone,
        responsiblePersons:
          resolvedTmName && resolvedSkName
            ? `${resolvedTmName} (ТР), ${resolvedSkName} (Домакин)`
            : site.responsiblePersons,
        chiefArchitect:
          input.chiefArchitect !== undefined
            ? input.chiefArchitect.trim() || undefined
            : site.chiefArchitect,
        upiNumber:
          input.upiNumber !== undefined ? input.upiNumber.trim() || undefined : site.upiNumber,
        permitNumber:
          input.permitNumber !== undefined
            ? input.permitNumber.trim() || undefined
            : input.buildingPermitNo !== undefined
              ? input.buildingPermitNo.trim() || undefined
              : site.permitNumber || site.buildingPermitNo,
        buildingPermitNo:
          input.buildingPermitNo !== undefined
            ? input.buildingPermitNo.trim() || undefined
            : input.permitNumber !== undefined
              ? input.permitNumber.trim() || undefined
              : site.buildingPermitNo || site.permitNumber,
        buildingPermitDate:
          input.buildingPermitDate !== undefined
            ? input.buildingPermitDate.trim() || undefined
            : site.buildingPermitDate,
        constructionCategory:
          input.constructionCategory !== undefined
            ? input.constructionCategory.trim() || undefined
            : site.constructionCategory,
        constructionStage:
          input.constructionStage !== undefined
            ? input.constructionStage.trim() || undefined
            : site.constructionStage,
        rzpSqm: input.rzpSqm !== undefined ? Number(input.rzpSqm) : site.rzpSqm,
        undergroundLevels:
          input.undergroundLevels !== undefined
            ? Number(input.undergroundLevels)
            : site.undergroundLevels,
        aboveGroundLevels:
          input.aboveGroundLevels !== undefined
            ? Number(input.aboveGroundLevels)
            : site.aboveGroundLevels,
        geofenceRadiusM:
          input.geofenceRadiusM !== undefined
            ? Number(input.geofenceRadiusM)
            : site.geofenceRadiusM,
        rampWorkingHours:
          input.rampWorkingHours !== undefined
            ? input.rampWorkingHours.trim() || undefined
            : site.rampWorkingHours,
        startDate: input.startDate !== undefined ? input.startDate || site.startDate : site.startDate,
        endDate: input.endDate !== undefined ? input.endDate || site.endDate : site.endDate,
        notes: input.notes !== undefined ? input.notes.trim() || undefined : site.notes,
        status: input.status ?? site.status,
        statusText: input.statusText?.trim() || site.statusText,
        photoUrl:
          input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : site.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : site.photoStoragePath,
      };
      tx.set('erp_sites', site.id, next);

      if (site.warehouseId && (resolvedSkName || resolvedSkPhone || input.rampWorkingHours)) {
        const wh = await tx.get<ErpWarehouse>('erp_warehouses', site.warehouseId);
        if (wh) {
          tx.set('erp_warehouses', wh.id, {
            ...wh,
            managerName: resolvedSkName || wh.managerName,
            phone: resolvedSkPhone || wh.phone,
            workingHours: input.rampWorkingHours?.trim() || wh.workingHours,
          });
        }
      }

      if (input.limitMode && input.limitMode !== site.limitMode) {
        for (const k of kssList) {
          if (k.siteId === site.id) {
            tx.set('erp_kss', k.id, { ...k, limitMode: input.limitMode });
          }
        }
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_SITE_CONFIG',
        module: 10,
        entityType: 'site',
        entityId: site.id,
        entityLabel: `${next.name} (${next.code})`,
        siteId: site.id,
        beforeSummary: `name=${site.name}, limitMode=${site.limitMode}, budget=€${site.budgetEur}, TR=${site.technicalManager}`,
        afterSummary: `name=${next.name}, limitMode=${next.limitMode}, budget=€${next.budgetEur}, TR=${next.technicalManager}, SK=${next.storekeeperName || '-'}`,
      });
      return next;
    });
  }

  /**
   * Синхронизира оторизацията на пилотен служител `erp_access/{emailLower}`
   * (четена от firestore.rules → isAuthorizedMember). При смяна на имейла старият запис се деактивира.
   */
  private syncAccessRecordInTx(tx: ErpTx, user: ErpUser, previousEmail?: string): void {
    const emailLower = (user.email || '').trim().toLowerCase();
    const prevLower = (previousEmail || '').trim().toLowerCase();
    const ts = nowIso();
    const isActive = isEmploymentAccessActive(user);
    if (prevLower && prevLower !== emailLower) {
      tx.set('erp_access', prevLower, {
        email: prevLower,
        userId: user.id,
        name: user.name,
        role: user.role,
        active: false,
        assignedSiteIds: user.assignedSiteIds || [],
        updatedAt: ts,
      });
    }
    if (!emailLower) return;
    tx.set('erp_access', emailLower, {
      email: emailLower,
      userId: user.id,
      name: user.name,
      role: user.role,
      active: isActive,
      assignedSiteIds: user.assignedSiteIds || [],
      updatedAt: ts,
    });
  }

  async updateUserAccess(
    ctx: ActorContext,
    input: {
      userId: string;
      name?: string;
      email?: string;
      phone?: string;
      jobTitle?: string;
      role?: RoleId;
      department?: string;
      primarySiteId?: string;
      chipId?: string;
      chipFreq?: '13.56 MHz' | '125 kHz';
      pinCode?: string;
      deviceType?: string;
      tabletSerial?: string;
      assignedSiteIds?: string[];
      assignedDmaIds?: string[];
      productGroups?: string[];
      deputyUserId?: string;
      deputyName?: string;
      deputyValidUntil?: string;
      emergencyContact?: string;
      employmentStatus?: 'active' | 'leave' | 'left' | 'inactive';
      active?: boolean;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpUser> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'edit_user', undefined, undefined, settingsSnapshot);
    const allSites = await this.repo.listAll<ErpSite>('erp_sites');
    return this.runOriginTx(ctx, async (tx) => {
      const usr = await tx.get<ErpUser>('erp_users', input.userId);
      if (!usr) throw new NotFoundError('Потребителят не е намерен.');
      if (input.role !== undefined && input.role !== usr.role) {
        assertAuthorized(ctx, 'update_settings', 10, undefined, settingsSnapshot);
      }
      const nextActive =
        input.active !== undefined
          ? input.active
          : input.employmentStatus
            ? input.employmentStatus !== 'inactive' && input.employmentStatus !== 'left'
            : usr.active;
      const next: ErpUser = {
        ...usr,
        name: input.name !== undefined ? input.name.trim() || usr.name : usr.name,
        email: input.email !== undefined ? input.email.trim() || usr.email : usr.email,
        phone: input.phone !== undefined ? input.phone.trim() || undefined : usr.phone,
        jobTitle: input.jobTitle !== undefined ? input.jobTitle.trim() || undefined : usr.jobTitle,
        role: input.role ?? usr.role,
        department: input.department?.trim() || usr.department,
        primarySiteId:
          input.primarySiteId !== undefined
            ? input.primarySiteId || undefined
            : usr.primarySiteId,
        chipId: input.chipId?.trim() || usr.chipId,
        chipFreq: input.chipFreq ?? usr.chipFreq,
        pinCode: input.pinCode !== undefined ? input.pinCode.trim() || undefined : usr.pinCode,
        deviceType:
          input.deviceType !== undefined
            ? input.deviceType.trim() || usr.deviceType
            : usr.deviceType,
        tabletSerial:
          input.tabletSerial !== undefined
            ? input.tabletSerial.trim() || undefined
            : usr.tabletSerial,
        assignedSiteIds: input.assignedSiteIds ?? usr.assignedSiteIds,
        assignedDmaIds: input.assignedDmaIds ?? usr.assignedDmaIds,
        productGroups: input.productGroups ?? usr.productGroups,
        deputyUserId: input.deputyUserId !== undefined ? input.deputyUserId || undefined : usr.deputyUserId,
        deputyName: input.deputyName !== undefined ? input.deputyName || undefined : usr.deputyName,
        deputyValidUntil:
          input.deputyValidUntil !== undefined ? input.deputyValidUntil || undefined : usr.deputyValidUntil,
        emergencyContact:
          input.emergencyContact !== undefined
            ? input.emergencyContact.trim() || undefined
            : usr.emergencyContact,
        employmentStatus:
          input.employmentStatus ??
          (nextActive ? usr.employmentStatus || 'active' : 'inactive'),
        active: nextActive,
        photoUrl: input.photoUrl !== undefined ? input.photoUrl.trim() || undefined : usr.photoUrl,
        photoStoragePath:
          input.photoStoragePath !== undefined
            ? input.photoStoragePath.trim() || undefined
            : usr.photoStoragePath,
      };
      tx.set('erp_users', usr.id, next);
      this.syncAccessRecordInTx(tx, next, usr.email);

      // Sync cached phone/name on any site where this user is assigned as TR or Storekeeper
      for (const s of allSites) {
        if (s.technicalManagerUserId === next.id || s.storekeeperUserId === next.id) {
          const liveSite = (await tx.get<ErpSite>('erp_sites', s.id)) || s;
          tx.set('erp_sites', s.id, {
            ...liveSite,
            technicalManager:
              liveSite.technicalManagerUserId === next.id ? next.name : liveSite.technicalManager,
            technicalManagerPhone:
              liveSite.technicalManagerUserId === next.id
                ? next.phone
                : liveSite.technicalManagerPhone,
            storekeeperName:
              liveSite.storekeeperUserId === next.id ? next.name : liveSite.storekeeperName,
            storekeeperPhone:
              liveSite.storekeeperUserId === next.id ? next.phone : liveSite.storekeeperPhone,
          });
        }
      }

      this.pushAudit(tx, ctx, effective, {
        action: 'UPDATE_USER_ACCESS',
        module: 10,
        entityType: 'user',
        entityId: usr.id,
        entityLabel: next.name,
        beforeSummary: `role=${usr.role}, phone=${usr.phone || '-'}, chip=${usr.chipId}, active=${usr.active}`,
        afterSummary: `role=${next.role}, phone=${next.phone || '-'}, chip=${next.chipId}, active=${next.active}`,
      });
      return next;
    });
  }

  async createUser(
    ctx: ActorContext,
    input: {
      name: string;
      email: string;
      phone: string;
      role: RoleId;
      jobTitle: string;
      department: string;
      primarySiteId?: string;
      assignedSiteIds?: string[];
      productGroups?: string[];
      chipId: string;
      chipFreq: '13.56 MHz' | '125 kHz';
      pinCode?: string;
      deviceType: string;
      tabletSerial?: string;
      assignedDmaIds?: string[];
      deputyUserId?: string;
      deputyName?: string;
      deputyValidUntil?: string;
      emergencyContact?: string;
      employmentStatus?: 'active' | 'leave' | 'left' | 'inactive';
      active?: boolean;
      photoUrl?: string;
      photoStoragePath?: string;
    }
  ): Promise<ErpUser> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'edit_user', undefined, undefined, settingsSnapshot);
    if (input.role === 'okd') {
      assertAuthorized(ctx, 'update_settings', 10, undefined, settingsSnapshot);
    }
    if (!input.name.trim() || !input.phone.trim()) {
      throw new ValidationError('Трите имена и мобилният телефон на служителя са задължителни.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      const initials = input.name
        .trim()
        .split(/\s+/)
        .filter((w) => !w.endsWith('.'))
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || '')
        .join('') || 'АИ';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1e40af"/><circle cx="32" cy="23" r="10" fill="rgba(255,255,255,0.92)"/><path d="M14 55c2-11 9-16 18-16s16 5 18 16" fill="rgba(255,255,255,0.88)"/><text x="54" y="16" font-family="system-ui,sans-serif" font-size="10" font-weight="700" text-anchor="end" fill="#ffffff">${initials}</text></svg>`;
      const usr: ErpUser = {
        id: uid('USR'),
        name: input.name.trim(),
        email: input.email.trim() || 'staff@arteks.bg',
        phone: input.phone.trim(),
        role: input.role,
        jobTitle: input.jobTitle.trim() || input.department.trim(),
        department: input.department.trim() || input.jobTitle.trim() || 'Строителен обект',
        primarySiteId: input.primarySiteId || undefined,
        assignedSiteIds:
          input.assignedSiteIds && input.assignedSiteIds.length
            ? input.assignedSiteIds
            : input.primarySiteId
              ? [input.primarySiteId]
              : ['SITE-AV01'],
        productGroups: input.productGroups,
        chipId: input.chipId.trim() || `NFC-1356-${String(Date.now()).slice(-4)}`,
        chipFreq: input.chipFreq || '13.56 MHz',
        pinCode: input.pinCode?.trim() || '1010',
        deviceType: input.deviceType.trim() || 'Таблет / Телефон (Android)',
        tabletSerial: input.tabletSerial?.trim() || undefined,
        assignedDmaIds: input.assignedDmaIds || [],
        deputyUserId: input.deputyUserId || undefined,
        deputyName: input.deputyName || undefined,
        deputyValidUntil: input.deputyValidUntil || undefined,
        emergencyContact: input.emergencyContact?.trim() || undefined,
        employmentStatus: input.employmentStatus || 'active',
        photoUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
        active:
          input.active !== undefined
            ? input.active
            : (input.employmentStatus || 'active') !== 'inactive' &&
              (input.employmentStatus || 'active') !== 'left',
      };
      tx.set('erp_users', usr.id, usr);
      this.syncAccessRecordInTx(tx, usr);
      this.pushAudit(tx, ctx, effective, {
        action: 'CREATE_USER',
        module: 10,
        entityType: 'user',
        entityId: usr.id,
        entityLabel: `${usr.name} (${usr.jobTitle || usr.role})`,
        siteId: usr.primarySiteId,
        beforeSummary: 'нов служител',
        afterSummary: `role=${usr.role}, phone=${usr.phone}, chip=${usr.chipId}`,
      });
      return usr;
    });
  }

  async resetDemoData(ctx: ActorContext): Promise<ErpStateSnapshot> {
    assertAuthorized(ctx, 'reset_demo', 10);
    return this.repo.seedInitial(true);
  }

  async recordFuelOrMachineryLog(
    ctx: ActorContext,
    input: {
      kind: 'rented_machinery' | 'fuel_waybill';
      siteId: string;
      dmaId?: string;
      plateOrCode: string;
      date: string;
      reportedHoursOrLiters: number;
      sensorHoursOrNormLiters: number;
      photoName?: string;
      photoUrl?: string;
      photoStoragePath?: string;
      driverOrOperator: string;
      notes: string;
      stageId?: string;
      /** Единична ставка (EUR / час или литър); по подразбиране — вътрешната часова ставка на ДМА */
      unitRateEur?: number;
      /** Фактура за външен наем, спрямо която се сверява остойностеният разход */
      invoiceId?: string;
    }
  ): Promise<ErpFuelMachineryLog> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'log_fuel_machinery', 7, undefined, settingsSnapshot);
    const reported = Number(input.reportedHoursOrLiters);
    const sensorOrNorm = Number(input.sensorHoursOrNormLiters);
    if (!input.plateOrCode.trim() || reported <= 0) {
      throw new ValidationError('Код на машина/автомобил и отчетени часове/литри > 0 са задължителни.');
    }

    const diffRatio = sensorOrNorm > 0 ? Math.abs(reported - sensorOrNorm) / sensorOrNorm : 0;
    const discrepancyFlag = reported > sensorOrNorm && diffRatio >= 0.15;

    return this.runOriginTx(ctx, async (tx) => {
      const logDate = input.date || nowIso().slice(0, 10);
      this.assertPeriodOpen(await this.loadSettings(tx), logDate, 'Отчетът за техника / гориво');
      const dma = input.dmaId ? await tx.get<ErpDmaAsset>('erp_dma', input.dmaId) : null;
      const resolvedRate = round2(
        Number(input.unitRateEur ?? 0) > 0
          ? Number(input.unitRateEur)
          : input.kind === 'rented_machinery'
            ? Number(dma?.hourlyInternalRateEur || 0)
            : 0
      );
      const totalCostEur = resolvedRate > 0 ? round2(reported * resolvedRate) : 0;
      let invoiceVarianceEur: number | undefined;
      if (input.invoiceId) {
        const inv = await tx.get<ErpInvoice>('erp_invoices', input.invoiceId);
        if (!inv) throw new NotFoundError('Фактурата за външен наем не е намерена.');
        invoiceVarianceEur = round2(totalCostEur - Number(inv.netAmount ?? inv.totalAmountEur ?? 0));
      }
      const log: ErpFuelMachineryLog = {
        id: uid('FML'),
        kind: input.kind,
        siteId: input.siteId,
        dmaId: input.dmaId,
        stageId: input.stageId || undefined,
        plateOrCode: input.plateOrCode.trim(),
        date: logDate,
        reportedHoursOrLiters: reported,
        sensorHoursOrNormLiters: sensorOrNorm,
        discrepancyFlag,
        unitRateEur: resolvedRate > 0 ? resolvedRate : undefined,
        totalCostEur: totalCostEur > 0 ? totalCostEur : undefined,
        invoiceId: input.invoiceId || undefined,
        invoiceVarianceEur,
        photoName: input.photoName?.trim() || undefined,
        photoUrl: input.photoUrl?.trim() || undefined,
        photoStoragePath: input.photoStoragePath?.trim() || undefined,
        driverOrOperator: input.driverOrOperator.trim() || ctx.actorName,
        notes: input.notes.trim(),
      };
      tx.set('erp_fuel_machinery', log.id, log);

      // Остойностеният разход влиза в себестойността (при свързана фактура разходът е по фактурата)
      if (totalCostEur > 0 && !input.invoiceId) {
        const site = await tx.get<ErpSite>('erp_sites', input.siteId);
        if (site) {
          tx.set('erp_sites', site.id, { ...site, spentEur: round2(site.spentEur + totalCostEur) });
        }
      }

      if (discrepancyFlag) {
        this.pushNotification(tx, {
          icon: 'alert',
          tone: 'red',
          title:
            input.kind === 'rented_machinery'
              ? `Разминаване моточасове (${log.plateOrCode})`
              : `Гориво над GPS норма (${log.plateOrCode})`,
          desc: `Отчетени ${reported} спрямо датчик/норма ${sensorOrNorm} (+${Math.round(diffRatio * 100)}%) - изисква проверка.`,
          module: 7,
          siteId: log.siteId,
          entityType: 'fuel_machinery',
          entityId: log.id,
        });
      }

      this.pushAudit(tx, ctx, effective, {
        action: input.kind === 'rented_machinery' ? 'LOG_RENTED_MACHINERY_7_3' : 'LOG_FUEL_WAYBILL_7_4',
        module: 7,
        entityType: 'fuel_machinery',
        entityId: log.id,
        entityLabel: `${log.plateOrCode} (${log.date})`,
        siteId: log.siteId,
        beforeSummary: `sensor/norm=${sensorOrNorm}`,
        afterSummary: `reported=${reported}, discrepancy=${discrepancyFlag}`,
      });
      return log;
    });
  }

  /**
   * Вътрешен наем на собствен кофраж / ДМА към обект (дневна ставка × дни) — остойностен лог в erp_fuel_machinery.
   */
  async bookInternalEquipmentRental(
    ctx: ActorContext,
    input: {
      dmaId: string;
      siteId: string;
      stageId?: string;
      fromDate: string;
      toDate: string;
      days?: number;
      dailyRateEur?: number;
      notes?: string;
    }
  ): Promise<ErpFuelMachineryLog> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'book_equipment_rental', undefined, undefined, settingsSnapshot);
    if (!input.dmaId || !input.siteId || !input.fromDate || !input.toDate) {
      throw new ValidationError('Изберете актив, обект и период за вътрешния наем.');
    }
    if (input.toDate.slice(0, 10) < input.fromDate.slice(0, 10)) {
      throw new ValidationError('Крайната дата на наема е преди началната.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      this.assertPeriodOpen(await this.loadSettings(tx), input.toDate, 'Вътрешният наем на техника / кофраж');
      const dma = await tx.get<ErpDmaAsset>('erp_dma', input.dmaId);
      if (!dma) throw new NotFoundError('Активът ДМА / кофраж не е намерен.');
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!site) throw new NotFoundError('Обектът не е намерен.');
      const spanDays =
        Math.round(
          (Date.parse(`${input.toDate.slice(0, 10)}T00:00:00Z`) -
            Date.parse(`${input.fromDate.slice(0, 10)}T00:00:00Z`)) /
            86400000
        ) + 1;
      const days = Math.max(1, Math.round(Number(input.days ?? spanDays) || 1));
      const rate = round2(Number(input.dailyRateEur ?? dma.dailyInternalRateEur ?? 0));
      if (!(rate > 0)) {
        throw new ValidationError(
          `Липсва вътрешна дневна ставка за ${dma.name}. Въведете ставка в картона на актива или в начислението.`
        );
      }
      const totalCostEur = round2(days * rate);
      const code = await this.nextDocCode(tx, 'ВНМ');
      const log: ErpFuelMachineryLog = {
        id: uid('FML'),
        kind: 'internal_rental',
        siteId: site.id,
        dmaId: dma.id,
        stageId: input.stageId || undefined,
        plateOrCode: dma.inventoryNo || dma.name,
        date: input.fromDate.slice(0, 10),
        toDate: input.toDate.slice(0, 10),
        reportedHoursOrLiters: days,
        sensorHoursOrNormLiters: days,
        discrepancyFlag: false,
        unitRateEur: rate,
        totalCostEur,
        driverOrOperator: ctx.actorName,
        notes: `${code} · Вътрешен наем ${dma.name}: ${days} дни × €${rate}${input.notes?.trim() ? ` · ${input.notes.trim()}` : ''}`,
      };
      tx.set('erp_fuel_machinery', log.id, log);
      tx.set('erp_sites', site.id, { ...site, spentEur: round2(site.spentEur + totalCostEur) });
      this.pushAudit(tx, ctx, effective, {
        action: 'BOOK_INTERNAL_RENTAL',
        module: 4,
        entityType: 'dma',
        entityId: dma.id,
        entityLabel: `${code} · ${dma.inventoryNo} · ${dma.name}`,
        siteId: site.id,
        beforeSummary: `siteSpent=${site.spentEur}`,
        afterSummary: `days=${days}, rate=${rate}, total=${totalCostEur} EUR, period=${log.date}..${log.toDate}`,
      });
      return log;
    });
  }

  /**
   * Сменен отчет за собствен труд на бригада (работници × часове × ставка).
   */
  async recordBrigadeLaborLog(
    ctx: ActorContext,
    input: {
      siteId: string;
      stageId?: string;
      brigadeId: string;
      date: string;
      workersCount: number;
      hoursPerWorker: number;
      hourlyRateEur?: number;
      completedQty?: number;
      unit?: string;
      notes?: string;
    }
  ): Promise<ErpLaborLog> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'record_labor', undefined, undefined, settingsSnapshot);
    const workers = Number(input.workersCount);
    const hours = Number(input.hoursPerWorker);
    if (!(workers > 0) || !(hours > 0)) {
      throw new ValidationError('Броят работници и часовете на работник трябва да са по-големи от 0.');
    }
    return this.runOriginTx(ctx, async (tx) => {
      await this.ensureIdempotency(tx, ctx.idempotencyKey);
      this.assertPeriodOpen(await this.loadSettings(tx), input.date, 'Отчетът за собствен труд');
      const site = await tx.get<ErpSite>('erp_sites', input.siteId);
      if (!site) throw new NotFoundError('Обектът не е намерен.');
      const brigade = await tx.get<ErpBrigade>('erp_brigades', input.brigadeId);
      if (!brigade) throw new NotFoundError('Бригадата не е намерена.');
      const rate = round2(Number(input.hourlyRateEur ?? brigade.hourlyRateEur ?? 0));
      if (!(rate > 0)) {
        throw new ValidationError(`Липсва часова ставка за бригада ${brigade.name} (EUR / човекочас).`);
      }
      const totalHours = round2(workers * hours);
      const totalCostEur = round2(totalHours * rate);
      const code = await this.nextDocCode(tx, 'ТРУД');
      const ts = nowIso();
      const log: ErpLaborLog = {
        id: uid('LAB'),
        code,
        siteId: site.id,
        stageId: input.stageId || undefined,
        brigadeId: brigade.id,
        date: input.date.slice(0, 10),
        workersCount: workers,
        hoursPerWorker: hours,
        totalHours,
        hourlyRateEur: rate,
        totalCostEur,
        completedQty: input.completedQty !== undefined ? Number(input.completedQty) : undefined,
        unit: input.unit?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        recordedBy: ctx.actorName,
        createdAt: ts,
        clientCapturedAt: ctx.clientCapturedAt || ts,
      };
      tx.set('erp_labor_logs', log.id, log);
      tx.set('erp_sites', site.id, { ...site, spentEur: round2(site.spentEur + totalCostEur) });
      this.pushAudit(tx, ctx, effective, {
        action: 'RECORD_LABOR_LOG',
        module: 5,
        entityType: 'labor_log',
        entityId: log.id,
        entityLabel: `${code} · ${brigade.name}`,
        siteId: site.id,
        beforeSummary: `siteSpent=${site.spentEur}`,
        afterSummary: `${workers} × ${hours} ч × €${rate} = €${totalCostEur}`,
      });
      return log;
    });
  }

  async recordCameraEvent(
    ctx: ActorContext,
    input: {
      siteId: string;
      warehouseId?: string;
      gate?: string;
      directionZone?: AnprDirectionZone;
      eventType?: AnprEventType;
      kind?: 'anpr_entry' | 'unregistered_unloading_alert';
      plate: string;
      linkedOrderId?: string;
      orderId?: string;
      deliveryId?: string;
      hasOpenTabletDoc?: boolean;
      hasDocument?: boolean;
      recognizedLoad?: string;
      snapshotLabel?: string;
      photoName?: string;
      photoDataUrl?: string;
      notes?: string;
    }
  ): Promise<ErpCameraEvent> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'verify_camera_event', 6, undefined, settingsSnapshot);
    const [deliveries, concreteBatches, gpsUnits, suppliers, orders] = await Promise.all([
      this.repo.listAll<ErpDelivery>('erp_deliveries'),
      this.repo.listAll<ErpConcreteBatch>('erp_concrete'),
      this.repo.listAll<ErpGpsUnit>('erp_gps'),
      this.repo.listAll<ErpSupplier>('erp_suppliers'),
      this.repo.listAll<ErpOrder>('erp_orders'),
    ]);

    return this.runOriginTx(ctx, async (tx) => {
      const resolvedOrderId =
        input.orderId && input.orderId !== 'NONE'
          ? input.orderId
          : input.linkedOrderId && input.linkedOrderId !== 'NONE'
            ? input.linkedOrderId
            : undefined;
      const explicitNoDoc =
        input.orderId === 'NONE' ||
        input.linkedOrderId === 'NONE' ||
        input.hasDocument === false ||
        input.hasOpenTabletDoc === false ||
        input.kind === 'unregistered_unloading_alert' ||
        input.eventType === 'unloading_no_doc';
      const resolvedEventType: AnprEventType =
        input.eventType ||
        (explicitNoDoc
          ? 'unloading_no_doc'
          : input.directionZone === 'exit'
            ? 'transport_exit'
            : 'regular_delivery');
      const isAlert =
        explicitNoDoc ||
        resolvedEventType === 'unloading_no_doc' ||
        resolvedEventType === 'load_mismatch' ||
        resolvedEventType === 'cargo_mismatch' ||
        resolvedEventType === 'after_hours_entry';

      const eventTypeLabelMap: Record<string, string> = {
        regular_delivery: 'Входяща доставка на портал',
        outbound_transport: 'Изход транспорт',
        transport_exit: 'Изход транспорт',
        unloading_no_doc: 'Разтоварване на рампа БЕЗ документ',
        cargo_mismatch: 'Несъответствие в товара при видео проверка',
        load_mismatch: 'Несъответствие в товара при видео проверка',
        after_hours_entry: 'Влизане на автомобил в извънработно време',
        anpr_plate: 'Разпознат автомобил на портал',
      };

      const title =
        sanitizeAlarmTextBg(input.snapshotLabel?.trim()) ||
        eventTypeLabelMap[resolvedEventType] ||
        'Входяща доставка на портал';
      const gate =
        sanitizeAlarmTextBg(input.gate?.trim()) ||
        (isAlert ? 'Рампа ЦС / Камера 02' : 'Портал №1 · Птичи поглед');
      const recognizedLoad =
        sanitizeAlarmTextBg(input.recognizedLoad?.trim()) ||
        (isAlert
          ? 'Разтоварване на рампа БЕЗ отворен документ на таблета!'
          : resolvedOrderId
            ? `Свързана поръчка ${resolvedOrderId}`
            : 'Входящ товар по поръчка');
      const knownOwner = resolveKnownVehicleOwner(input.plate, {
        deliveries,
        concreteBatches,
        gpsUnits,
        suppliers,
      });

      const rawEv: ErpCameraEvent = {
        id: uid('CAM'),
        eventTitle: title,
        gate,
        directionZone: input.directionZone || (isAlert ? 'unloading_ramp' : 'entry'),
        eventType: resolvedEventType,
        plate: input.plate.trim().toUpperCase(),
        knownVehicleOwner: knownOwner,
        siteId: input.siteId === 'WH-CS' ? 'SITE-AV01' : input.siteId,
        warehouseId: input.siteId === 'WH-CS' ? 'WH-CS' : input.warehouseId,
        orderId: resolvedOrderId,
        deliveryId: input.deliveryId || undefined,
        hasDocument: !explicitNoDoc,
        recognizedLoad,
        photoName: input.photoName?.trim() || undefined,
        photoDataUrl: input.photoDataUrl || undefined,
        notes: input.notes?.trim() || undefined,
        confidencePct: 99,
        timestamp: nowIso(),
        status: isAlert ? 'mismatch' : 'matched',
      };
      const ev = normalizeCameraEventStructured(rawEv, orders, deliveries);

      const ntf = this.pushNotification(tx, {
        icon: isAlert ? 'alert' : 'check',
        tone: isAlert ? 'red' : 'blue',
        severity: isAlert ? 'critical' : 'medium',
        title: isAlert
          ? `Портална аларма (${ev.plate}): ${eventTypeLabelMap[resolvedEventType] || ev.eventTitle}`
          : `Портален вход (${ev.plate})`,
        desc: `${gate} · ${ev.recognizedLoad}${input.notes ? ` · ${sanitizeAlarmTextBg(input.notes.trim())}` : ''}`,
        module: 6,
        siteId: ev.siteId,
        entityType: 'camera',
        entityId: ev.id,
      });

      if (isAlert) {
        ev.escalatedAlarmId = ntf.id;
      }
      tx.set('erp_cameras', ev.id, ev);

      this.pushAudit(tx, ctx, effective, {
        action: isAlert ? 'RAMP_NO_DOC_ALARM_6_2' : 'ANPR_PORTAL_ENTRY',
        module: 6,
        entityType: 'camera',
        entityId: ev.id,
        entityLabel: `${ev.plate} · ${ev.gate}`,
        siteId: ev.siteId,
        beforeSummary: `hasDocument=${!explicitNoDoc}, type=${resolvedEventType}`,
        afterSummary: `${ev.eventTitle} (${ev.recognizedLoad})`,
      });
      return ev;
    });
  }

  async escalateCameraEventToAlarm(
    ctx: ActorContext,
    input: { cameraEventId: string; note?: string }
  ): Promise<{ cameraEvent: ErpCameraEvent; notification: ErpNotification }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(ctx, 'verify_camera_event', 6, undefined, settingsSnapshot);
    const [orders, deliveries] = await Promise.all([
      this.repo.listAll<ErpOrder>('erp_orders'),
      this.repo.listAll<ErpDelivery>('erp_deliveries'),
    ]);
    return this.runOriginTx(ctx, async (tx) => {
      const ev = await tx.get<ErpCameraEvent>('erp_cameras', input.cameraEventId);
      if (!ev) throw new NotFoundError('Камерното събитие не е намерено.');
      const cleanNote = input.note?.trim() ? sanitizeAlarmTextBg(input.note.trim()) : undefined;
      const ntf = this.pushNotification(tx, {
        icon: 'alert',
        tone: 'red',
        severity: 'critical',
        ownerRole: 'okd',
        ownerName: 'ОКД / Периметър',
        title: `Ескалирана портална аларма (${ev.plate}) · ${ev.gate}`,
        desc:
          cleanNote ||
          `${ev.eventTitle} · ${ev.recognizedLoad} — изисква незабавна проверка с домакина/ТР на обекта.`,
        module: 6,
        siteId: ev.siteId,
        entityType: 'camera',
        entityId: ev.id,
      });
      const next = normalizeCameraEventStructured(
        {
          ...ev,
          status: 'mismatch',
          mismatchType:
            ev.hasDocument === false
              ? 'no_document'
              : ev.mismatchType && ev.mismatchType !== 'none'
                ? ev.mismatchType
                : 'quantity_mismatch',
          deviationSummary:
            cleanNote ||
            (ev.hasDocument === false
              ? 'Неоторизирано разтоварване без отворена поръчка или документ в ERP'
              : 'Ръчно ескалирано отклонение при видео проверка от ОКД'),
          escalatedAlarmId: ntf.id,
          notes: cleanNote
            ? `${ev.notes ? `${ev.notes} | ` : ''}Ескалирано: ${cleanNote}`
            : ev.notes,
        },
        orders,
        deliveries
      );
      tx.set('erp_cameras', next.id, next);
      this.pushAudit(tx, ctx, effective, {
        action: 'ESCALATE_ANPR_ALARM',
        module: 6,
        entityType: 'camera',
        entityId: next.id,
        entityLabel: `${next.plate} · ${next.gate}`,
        siteId: next.siteId,
        beforeSummary: `status=${ev.status}`,
        afterSummary: `status=mismatch, alarm=${ntf.id}`,
      });
      return { cameraEvent: next, notification: ntf };
    });
  }

  // =========================================================================
  // PHASE 3: Safe Backfill (Сграда Авигея + MAT-15..41 + Мапинг речник)
  // =========================================================================
  async backfillAvigeaAndExtendedCatalog(ctx: ActorContext): Promise<{
    addedSites: number;
    addedWarehouses: number;
    addedBrigades: number;
    addedMaterials: number;
    addedMappings: number;
    addedStages: number;
    addedInventory: number;
    totalAdded: number;
  }> {
    const settingsSnapshot = await this.repo.getSettings();
    const effective = assertAuthorized(
      ctx,
      'update_settings',
      10,
      'Само Ръководител ОКД може да дозарежда обект Сграда Авигея и разширената номенклатура.',
      settingsSnapshot
    );

    const [
      existingSites,
      existingWarehouses,
      existingBrigades,
      existingMaterials,
      existingMappings,
      existingStages,
      existingInventory,
    ] = await Promise.all([
      this.repo.listAll<ErpSite>('erp_sites'),
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
      this.repo.listAll<ErpBrigade>('erp_brigades'),
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpKssMappingRule>('erp_kss_mappings'),
      this.repo.listAll<ErpScheduleStage>('erp_schedule'),
      this.repo.listAll<ErpInventoryBalance>('erp_inventory'),
    ]);

    const seed = buildDemoSeedState(settingsSnapshot.demoEpoch || 1);
    const siteIds = new Set(existingSites.map((s) => s.id));
    const whIds = new Set(existingWarehouses.map((w) => w.id));
    const brgIds = new Set(existingBrigades.map((b) => b.id));
    const matIds = new Set(existingMaterials.map((m) => m.id));
    const mapIds = new Set(existingMappings.map((r) => r.id));
    const stgIds = new Set(existingStages.map((s) => s.id));
    const invIds = new Set(existingInventory.map((i) => i.id));

    const writes: Array<{ col: ErpCollectionName; id: string; data: unknown }> = [];
    let addedSites = 0;
    let addedWarehouses = 0;
    let addedBrigades = 0;
    let addedMaterials = 0;
    let addedMappings = 0;
    let addedStages = 0;
    let addedInventory = 0;

    // Строго само ДОБАВЯНЕ на липсващи документи + безопасна синхронизация на секциите за SITE-AVIGEA (НИКОГА delete, НИКОГА промяна на erp_audit)
    for (const s of seed.sites.filter((x) => x.id === 'SITE-AVIGEA' || !siteIds.has(x.id))) {
      if (!siteIds.has(s.id)) {
        writes.push({ col: 'erp_sites', id: s.id, data: s });
        addedSites++;
      } else if (s.id === 'SITE-AVIGEA') {
        const existingAvigea = existingSites.find((x) => x.id === 'SITE-AVIGEA');
        const needsLevelSectionFix =
          !existingAvigea?.levels?.length ||
          existingAvigea.levels.some((lv) => {
            const target = s.levels?.find((tl) => tl.code === lv.code);
            return target && lv.section !== target.section;
          });
        if (existingAvigea && needsLevelSectionFix) {
          writes.push({
            col: 'erp_sites',
            id: s.id,
            data: { ...existingAvigea, levels: s.levels },
          });
          addedSites++;
        }
      }
    }
    for (const w of seed.warehouses) {
      if (!whIds.has(w.id)) {
        writes.push({ col: 'erp_warehouses', id: w.id, data: w });
        addedWarehouses++;
      }
    }
    for (const b of seed.brigades) {
      if (!brgIds.has(b.id)) {
        writes.push({ col: 'erp_brigades', id: b.id, data: b });
        addedBrigades++;
      }
    }
    for (const m of seed.materials) {
      if (!matIds.has(m.id)) {
        writes.push({ col: 'erp_materials', id: m.id, data: m });
        addedMaterials++;
      }
    }
    for (const r of seed.kssMappingRules || []) {
      if (!mapIds.has(r.id)) {
        writes.push({ col: 'erp_kss_mappings', id: r.id, data: r });
        addedMappings++;
      }
    }
    for (const st of seed.scheduleStages.filter((x) => x.siteId === 'SITE-AVIGEA')) {
      if (!stgIds.has(st.id)) {
        writes.push({ col: 'erp_schedule', id: st.id, data: st });
        addedStages++;
      }
    }
    for (const bal of seed.inventory) {
      if (!invIds.has(bal.id)) {
        writes.push({ col: 'erp_inventory', id: bal.id, data: bal });
        addedInventory++;
      }
    }

    const totalAdded =
      addedSites +
      addedWarehouses +
      addedBrigades +
      addedMaterials +
      addedMappings +
      addedStages +
      addedInventory;

    const ts = nowIso();
    const auditEntry: ErpAuditLogEntry = {
      id: uid('AUD'),
      timestamp: ts,
      clientCapturedAt: ctx.clientCapturedAt || ts,
      actorId: ctx.actorId,
      actorName: ctx.actorName,
      actorRole: ctx.realRole,
      effectiveRole: effective,
      action: 'BACKFILL_AVIGEA_CATALOG',
      module: 10,
      entityType: 'system',
      entityId: 'SITE-AVIGEA',
      entityLabel: `Дозареждане Сграда Авигея & MAT-15..41 (+${totalAdded} липсващи записа)`,
      beforeSummary: `mode=${settingsSnapshot.mode}, sites=${existingSites.length}, materials=${existingMaterials.length}`,
      afterSummary: `addedSites=${addedSites}, addedMaterials=${addedMaterials}, addedMappings=${addedMappings}, addedStages=${addedStages}, addedInv=${addedInventory}`,
      recordOrigin: settingsSnapshot.mode === 'live' ? 'live' : 'demo_test',
    };
    writes.push({ col: 'erp_audit', id: auditEntry.id, data: auditEntry });

    if (this.repo.commitBatch) {
      await this.repo.commitBatch(writes);
    } else {
      await this.repo.runTransaction(async (tx) => {
        for (const w of writes) tx.set(w.col, w.id, w.data);
      });
    }

    return {
      addedSites,
      addedWarehouses,
      addedBrigades,
      addedMaterials,
      addedMappings,
      addedStages,
      addedInventory,
      totalAdded,
    };
  }

  // =========================================================================
  // PHASE 3: 1-Click Automation from Costed KSS & 14-Day Radar
  // =========================================================================
  async createTransfersFromKssPlan(
    ctx: ActorContext,
    input: {
      siteId: string;
      toWarehouseId?: string;
      suggestions: KssTransferSuggestion[];
    }
  ): Promise<{ createdTransfers: ErpDelivery[]; totalSavingsEur: number }> {
    const effective = assertAuthorized(ctx, 'transfer_material', 2);
    const valid = input.suggestions.filter((s) => Number(s.qty) > 0);
    if (valid.length === 0) {
      throw new ValidationError('Няма налични количества за вътрешен трансфер от ЦС / Буфер.');
    }

    const [allWarehouses] = await Promise.all([
      this.repo.listAll<ErpWarehouse>('erp_warehouses'),
    ]);
    const targetWhId =
      input.toWarehouseId ||
      allWarehouses.find((w) => w.siteId === input.siteId)?.id ||
      'WH-AV01';

    const createdTransfers: ErpDelivery[] = [];
    let totalSavingsEur = 0;

    for (const s of valid) {
      const res = await this.transferMaterial(ctx, {
        fromWarehouseId: s.fromWarehouseId,
        toWarehouseId: targetWhId,
        materialId: s.materialId,
        quantity: s.qty,
        reason: `1-клик трансфер от ${s.fromWarehouseId === 'WH-BUF' ? 'Свободен буфер' : 'ЦС'} по КСС план (икономия €${s.savingsEur})`,
        twoStep: true,
        targetBuilding: s.levelCode || undefined,
      });
      if (res.deliveryId) {
        const allDel = await this.repo.listAll<ErpDelivery>('erp_deliveries');
        const found = allDel.find((d) => d.id === res.deliveryId);
        if (found) createdTransfers.push(found);
      }
      totalSavingsEur = round2(totalSavingsEur + s.savingsEur);
    }

    await this.runOriginTx(ctx, async (tx) => {
      this.pushAudit(tx, ctx, effective, {
        action: 'KSS_PLAN_AUTO_TRANSFERS',
        module: 2,
        entityType: 'site',
        entityId: input.siteId,
        entityLabel: `1-клик трансфери от ЦС/Буфер (${createdTransfers.length} бр.)`,
        siteId: input.siteId,
        beforeSummary: `suggestions=${valid.length}`,
        afterSummary: `created=${createdTransfers.length}, savingsEur=${totalSavingsEur}`,
      });
    });

    return { createdTransfers, totalSavingsEur };
  }

  async generateBuyerRequestsFromKss(
    ctx: ActorContext,
    input: {
      siteId: string;
      brigadeId?: string;
      neededDate?: string;
      levelCode?: string;
      stageId?: string;
      plan: KssProcurementPlan;
    }
  ): Promise<{ requests: ErpRequest[]; totalLines: number; totalEstimatedEur: number }> {
    assertAuthorized(ctx, 'create_request', 3);
    if (!input.plan.requestsByBuyer.length) {
      throw new ValidationError('Няма чист недостиг за генериране на заявки по Баери.');
    }

    const [allBrigades] = await Promise.all([
      this.repo.listAll<ErpBrigade>('erp_brigades'),
    ]);
    const brigadeId =
      input.brigadeId ||
      allBrigades.find((b) => b.siteId === input.siteId && !b.archived)?.id ||
      allBrigades[0]?.id ||
      'BRG-01';
    const neededDate =
      input.neededDate ||
      new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

    const createdRequests: ErpRequest[] = [];
    let totalLines = 0;
    let totalEstimatedEur = 0;

    for (const grp of input.plan.requestsByBuyer) {
      if (!grp.lines.length) continue;
      const req = await this.createRequest(ctx, {
        siteId: input.siteId,
        brigadeId,
        neededDate,
        levelCode: input.levelCode || grp.lines[0]?.levelCode,
        stageId: input.stageId || grp.lines[0]?.stageId,
        comment: `Авто-генерирана заявка от КСС/Радар (${grp.buyerGroup} · ${grp.lines.length} поз.)`,
        items: grp.lines.map((l) => ({
          materialId: l.materialId,
          qtyRequested: l.netShortageQty,
          unitPriceEur: l.unitPriceEur,
          levelCode: l.levelCode,
          stageId: l.stageId,
          wbsCode: l.wbsCode,
          note: `КСС ${l.kssCode}${l.coveredByBufferOrCsQty > 0 ? ` (приспаднати ${l.coveredByBufferOrCsQty} от ЦС/Буфер)` : ''}`,
        })),
      });
      createdRequests.push(req);
      totalLines += grp.lines.length;
      totalEstimatedEur = round2(totalEstimatedEur + grp.totalEstimatedEur);
    }

    // Update KSS committedQty atomically for the generated shortages
    await this.runOriginTx(ctx, async (tx) => {
      for (const line of input.plan.shortageLines) {
        if (!line.kssId) continue;
        const kss = await tx.get<ErpKssLimit>('erp_kss', line.kssId);
        if (kss) {
          tx.set('erp_kss', kss.id, {
            ...kss,
            committedQty: round2(kss.committedQty + line.netShortageQty),
          });
        }
      }
    });

    return { requests: createdRequests, totalLines, totalEstimatedEur };
  }

  async generateDraftOrdersAndRfqsFromKss(
    ctx: ActorContext,
    input: {
      siteId: string;
      plan: KssProcurementPlan;
    }
  ): Promise<{
    draftOrders: ErpOrder[];
    rfqPackages: Array<{
      rfqCode: string;
      buyerGroup: string;
      lines: KssShortageLine[];
      estimatedEur: number;
    }>;
  }> {
    const effective = assertAuthorized(ctx, 'create_order', 3);
    if (
      input.plan.draftOrdersBySupplier.length === 0 &&
      input.plan.rfqsByBuyer.length === 0
    ) {
      throw new ValidationError('Няма позиции с недостиг за генериране на чернови на Поръчки или RFQ.');
    }

    const draftOrders: ErpOrder[] = [];
    for (const supGroup of input.plan.draftOrdersBySupplier) {
      if (!supGroup.lines.length) continue;
      const ord = await this.createOrder(ctx, {
        requestIds: [],
        supplierId: supGroup.supplierId,
        siteId: input.siteId,
        contractId: supGroup.contractId,
        status: 'draft',
        items: supGroup.lines.map((l) => ({
          materialId: l.materialId,
          quantity: l.netShortageQty,
          unitPriceEur: l.unitPriceEur,
          siteId: input.siteId,
        })),
      });
      draftOrders.push(ord);
    }

    const rfqPackages: Array<{
      rfqCode: string;
      buyerGroup: string;
      lines: KssShortageLine[];
      estimatedEur: number;
    }> = [];

    if (input.plan.rfqsByBuyer.length > 0) {
      await this.runOriginTx(ctx, async (tx) => {
        for (const rfq of input.plan.rfqsByBuyer) {
          if (!rfq.lines.length) continue;
          const rfqCode = await this.nextDocCode(tx, 'RFQ');
          rfqPackages.push({
            rfqCode,
            buyerGroup: rfq.buyerGroup,
            lines: rfq.lines,
            estimatedEur: rfq.totalEstimatedEur,
          });
          this.pushNotification(tx, {
            icon: 'doc',
            tone: 'amber',
            title: `Пакетно запитване за оферти ${rfqCode} (${rfq.buyerGroup})`,
            desc: `${rfq.lines.length} недоговорени КСС позиции (€${rfq.totalEstimatedEur}) чакат събиране на оферти от доставчици.`,
            module: 3,
            siteId: input.siteId,
            entityType: 'site',
            entityId: input.siteId,
            ownerRole: 'buyer',
          });
          this.pushAudit(tx, ctx, effective, {
            action: 'GENERATE_KSS_RFQ_BATCH',
            module: 3,
            entityType: 'rfq',
            entityId: rfqCode,
            entityLabel: `${rfqCode} · ${rfq.buyerGroup} (${rfq.lines.length} поз.)`,
            siteId: input.siteId,
            beforeSummary: 'КСС недостиг без активен договор',
            afterSummary: `lines=${rfq.lines.length}, estEur=${rfq.totalEstimatedEur}`,
          });
        }
      });
    }

    return { draftOrders, rfqPackages };
  }

  /**
   * 1-клик „Копирай документ за друг етаж/ниво“ (Заявка или Изписване) с авто-преизчисление на КСС остатъците.
   */
  async copyDocumentForLevel(
    ctx: ActorContext,
    input: {
      kind: 'request' | 'issue';
      sourceId: string;
      targetSiteId?: string;
      targetLevelCode: string;
      targetStageId?: string;
    }
  ): Promise<{
    kind: 'request' | 'issue';
    siteId: string;
    targetLevelCode: string;
    targetStageId?: string;
    clonedRequest?: ErpRequest;
    clonedIssue?: ErpIssueDocument;
    kssRemainingByMaterial: Record<string, number>;
  }> {
    const [allMats, allKss] = await Promise.all([
      this.repo.listAll<ErpMaterial>('erp_materials'),
      this.repo.listAll<ErpKssLimit>('erp_kss'),
    ]);

    const computeKssRemaining = (siteId: string, matIds: string[]) => {
      const out: Record<string, number> = {};
      for (const mId of matIds) {
        const kss =
          allKss.find(
            (k) =>
              !k.archived &&
              k.siteId === siteId &&
              k.materialId === mId &&
              ((input.targetStageId && k.stageId === input.targetStageId) ||
                k.levelCode === input.targetLevelCode)
          ) || allKss.find((k) => !k.archived && k.siteId === siteId && k.materialId === mId);
        if (kss) {
          out[mId] = Math.max(0, round2(kss.unlockedQty - kss.consumedQty - kss.committedQty));
        }
      }
      return out;
    };

    if (input.kind === 'request') {
      const src = (await this.repo.listAll<ErpRequest>('erp_requests')).find(
        (r) => r.id === input.sourceId
      );
      if (!src) throw new NotFoundError('Изходната заявка не е намерена.');
      const targetSiteId = input.targetSiteId || src.siteId;
      const lines = getDocumentLines(src, allMats);
      const kssRemainingByMaterial = computeKssRemaining(
        targetSiteId,
        lines.map((l) => l.materialId)
      );
      const clonedRequest = await this.createRequest(ctx, {
        siteId: targetSiteId,
        brigadeId: src.brigadeId,
        neededDate: src.neededDate,
        levelCode: input.targetLevelCode,
        stageId: input.targetStageId,
        status: 'draft',
        comment: `Копие от ${src.code} за ниво ${input.targetLevelCode}`,
        items: lines.map((l) => ({
          materialId: l.materialId,
          qtyRequested: l.qtyRequested || 1,
          unitPriceEur: l.unitPriceEur,
          levelCode: input.targetLevelCode,
          stageId: input.targetStageId,
          note: l.note,
        })),
      });
      return {
        kind: 'request',
        siteId: targetSiteId,
        targetLevelCode: input.targetLevelCode,
        targetStageId: input.targetStageId,
        clonedRequest,
        kssRemainingByMaterial,
      };
    }

    const srcIssue = (await this.repo.listAll<ErpIssueDocument>('erp_issues')).find(
      (i) => i.id === input.sourceId
    );
    if (!srcIssue) throw new NotFoundError('Изходният документ за изписване не е намерен.');
    const targetSiteId = input.targetSiteId || srcIssue.siteId;
    const lines = getDocumentLines(srcIssue, allMats);
    const kssRemainingByMaterial = computeKssRemaining(
      targetSiteId,
      lines.map((l) => l.materialId)
    );
    const res = await this.issueMaterialsMultiLine(ctx, {
      siteId: targetSiteId,
      warehouseId: srcIssue.warehouseId,
      brigadeId: srcIssue.brigadeId,
      subcontractorId: srcIssue.subcontractorId,
      levelCode: input.targetLevelCode,
      stageId: input.targetStageId,
      status: 'draft',
      reason: `Копие от ${srcIssue.code} за ниво ${input.targetLevelCode}`,
      items: lines.map((l) => ({
        materialId: l.materialId,
        quantity: l.qtyIssued || 1,
        levelCode: input.targetLevelCode,
        stageId: input.targetStageId,
        note: l.note,
      })),
    });
    return {
      kind: 'issue',
      siteId: targetSiteId,
      targetLevelCode: input.targetLevelCode,
      targetStageId: input.targetStageId,
      clonedIssue: res.issueDoc,
      kssRemainingByMaterial,
    };
  }
}

/** Pure selector computing per-site KPI & cost summary directly from connected state */
export type SiteCostMetric = 'received' | 'invested' | 'invoiced' | 'paid';

export const OVERHEAD_CATEGORY_LABELS: Record<NonNullable<ErpInvoice['overheadCategory']>, string> = {
  security: 'Охрана',
  temp_utilities: 'Временен ток / вода',
  crane_rental: 'Наем на кран',
  site_admin: 'Организация на площадката',
  other: 'Други общи разходи',
};

export interface SiteCostSourceDoc {
  metric: SiteCostMetric;
  docType: string;
  docNo: string;
  date: string;
  item: string;
  qty?: number;
  unit?: string;
  amountEur: number;
}

/**
 * Одитируема себестойност по обект (без евристики): четири самостоятелни показателя,
 * всеки равен до цент на сбора от първичните документи в `sourceDocs`.
 */
export function computeSiteAnalytics(
  state: ErpStateSnapshot,
  siteId: string,
  opts?: { asOfDate?: string }
) {
  const asOf = opts?.asOfDate ? opts.asOfDate.slice(0, 10) : undefined;
  const inPeriod = (iso?: string) => !asOf || !iso || iso.slice(0, 10) <= asOf;
  const site = state.sites.find((s) => s.id === siteId);
  const kssLines = state.kssLimits.filter((k) => k.siteId === siteId && !k.archived);
  const requests = state.requests.filter((r) => r.siteId === siteId && !r.archived);
  const orders = state.orders.filter((o) => o.siteId === siteId && !o.archived);
  const deliveries = state.deliveries.filter((d) => d.siteId === siteId);
  const acts = state.act19List.filter((a) => a.siteId === siteId);
  const dmas = state.dmaAssets.filter((d) => d.siteId === siteId && !d.archived);
  const claims = state.claims.filter((c) => c.siteId === siteId);
  const schedule = state.scheduleStages.filter((st) => st.siteId === siteId);
  const materialById = new Map(state.materials.map((m) => [m.id, m]));
  const sourceDocs: SiteCostSourceDoc[] = [];
  const pushDoc = (d: SiteCostSourceDoc) => {
    const amt = round2(d.amountEur);
    if (Math.abs(amt) < 0.005) return;
    sourceDocs.push({ ...d, amountEur: amt, date: (d.date || '').slice(0, 10) });
  };

  // 1) receivedEur — реално приети доставки (доставна цена без ДДС)
  for (const d of deliveries) {
    if (d.kind !== 'order_receipt' && d.kind !== 'without_order') continue;
    if (d.status === 'storno' || d.status === 'draft_ramp' || d.status === 'pending_office' || d.status === 'in_transit') continue;
    if (!inPeriod(d.createdAt)) continue;
    const lines = getDocumentLines(d, state.materials);
    for (const l of lines) {
      const qty = Number(l.qtyReceived ?? 0);
      const amount = l.lineTotalEur !== undefined ? Number(l.lineTotalEur) : qty * Number(l.unitPriceEur || 0);
      pushDoc({
        metric: 'received',
        docType: 'Доставка',
        docNo: d.code,
        date: d.createdAt,
        item: l.materialName,
        qty,
        unit: l.unit,
        amountEur: amount,
      });
    }
  }

  // 2) investedEur — изписани материали (по среднопретеглена цена) − сторно
  const movById = new Map(state.stockMovements.map((m) => [m.id, m]));
  let issuedMaterialsEur = 0;
  for (const m of state.stockMovements) {
    if (m.siteId !== siteId || !inPeriod(m.createdAt)) continue;
    const matName = materialById.get(m.materialId)?.name || m.materialId;
    if (m.type === 'issue') {
      const amt = round2(Math.abs(m.totalCostEur || 0));
      issuedMaterialsEur = round2(issuedMaterialsEur + amt);
      pushDoc({
        metric: 'invested',
        docType: 'Изписване',
        docNo: m.referenceDoc || m.id,
        date: m.createdAt,
        item: matName,
        qty: Math.abs(m.qtyDelta),
        unit: m.unit,
        amountEur: amt,
      });
    } else if (
      m.type === 'storno' &&
      m.stornoStatus === 'approved' &&
      m.reversedMovementId &&
      movById.get(m.reversedMovementId)?.type === 'issue'
    ) {
      const amt = round2(Math.abs(m.totalCostEur || 0));
      issuedMaterialsEur = round2(issuedMaterialsEur - amt);
      pushDoc({
        metric: 'invested',
        docType: 'Сторно на изписване',
        docNo: m.referenceDoc || m.id,
        date: m.createdAt,
        item: matName,
        qty: -Math.abs(m.qtyDelta),
        unit: m.unit,
        amountEur: -amt,
      });
    }
  }
  //    + одобрени Акт 19 (бруто − удържани материали)
  let actCostBookedEur = 0;
  for (const a of acts) {
    if (a.status !== 'approved' && a.status !== 'paid') continue;
    if (!inPeriod(a.approvedAt || a.createdAt)) continue;
    const cost = round2(a.costBookedEur ?? Math.max(0, a.grossAmountEur - a.materialsDeductedEur));
    actCostBookedEur = round2(actCostBookedEur + cost);
    pushDoc({
      metric: 'invested',
      docType: 'Акт 19',
      docNo: a.code,
      date: a.approvedAt || a.createdAt,
      item: `СМР · ${a.period}`,
      amountEur: cost,
    });
  }

  // 3) invoicedEur — одобрени входящи фактури (ДО), разпределени към обекта;
  //    директни разходни фактури (без склад) влизат и във вложеното.
  const isApprovedInvoice = (inv: ErpInvoice) =>
    !inv.archived &&
    inv.approvalStatus !== 'rejected' &&
    (inv.approvalStatus === 'approved' ||
      inv.approvalStatus === 'urgent_approved' ||
      inv.paymentStatus === 'paid_bank' ||
      inv.paymentStatus === 'partially_paid');
  let directInvoicesEur = 0;
  let invoicedGrossEur = 0;
  let invoicePaidEur = 0;
  for (const inv of state.invoices) {
    if (!isApprovedInvoice(inv)) continue;
    const alloc = inv.siteAllocations?.find((x) => x.siteId === siteId);
    if (!alloc || alloc.pct <= 0) continue;
    const sign = inv.docType === '03_credit_note' ? -1 : 1;
    const baseNet = inv.netAmount ?? inv.totalAmountEur;
    const allocNet = round2(
      alloc.amountEur !== undefined ? alloc.amountEur : (baseNet * alloc.pct) / 100
    );
    const gross = getInvoiceGrossAmount(inv);
    if (inPeriod(inv.issuedAt)) {
      pushDoc({
        metric: 'invoiced',
        docType: sign < 0 ? 'Кредитно известие' : 'Входяща фактура',
        docNo: inv.number,
        date: inv.issuedAt,
        item: `${alloc.pct}% от ДО €${round2(baseNet)}`,
        amountEur: sign * allocNet,
      });
      invoicedGrossEur = round2(invoicedGrossEur + sign * round2((gross * alloc.pct) / 100));
      if (!inv.deliveryId && !inv.orderId) {
        directInvoicesEur = round2(directInvoicesEur + sign * allocNet);
        const overheadLabel = inv.overheadCategory ? OVERHEAD_CATEGORY_LABELS[inv.overheadCategory] : '';
        pushDoc({
          metric: 'invested',
          docType: overheadLabel ? `Общ разход · ${overheadLabel}` : 'Директна разходна фактура',
          docNo: inv.number,
          date: inv.issuedAt,
          item: overheadLabel
            ? `${alloc.pct}% общостроителен разход (${overheadLabel})`
            : `${alloc.pct}% услуги/обект (без склад)`,
          amountEur: sign * allocNet,
        });
      }
    }
    // 4) paidEur — реално платени суми (с ДДС)
    const history =
      inv.paymentHistory && inv.paymentHistory.length > 0
        ? inv.paymentHistory
        : inv.paymentStatus === 'paid_bank'
          ? [{ id: 'LEGACY', date: inv.issuedAt, amountEur: inv.paidAmountEur ?? gross, bankRef: inv.bankBatchRef || '—', actorName: '' }]
          : [];
    for (const p of history) {
      if (!inPeriod(p.date)) continue;
      const paidAlloc = round2((Number(p.amountEur) * alloc.pct) / 100);
      invoicePaidEur = round2(invoicePaidEur + paidAlloc);
      pushDoc({
        metric: 'paid',
        docType: 'Плащане по фактура',
        docNo: `${inv.number} / ${p.bankRef}`,
        date: p.date,
        item: `${alloc.pct}% от плащане €${round2(Number(p.amountEur))}`,
        amountEur: paidAlloc,
      });
    }
  }
  for (const a of acts) {
    if (a.status !== 'paid') continue;
    const payDate = a.paidAt || a.approvedAt || a.createdAt;
    if (!inPeriod(payDate)) continue;
    pushDoc({
      metric: 'paid',
      docType: 'Плащане по Акт 19',
      docNo: a.bankBatchRef ? `${a.code} / ${a.bankBatchRef}` : a.code,
      date: payDate,
      item: `Нето за плащане · ${a.period}`,
      amountEur: a.netPayableEur,
    });
  }

  // Техника и вътрешен наем на кофраж (остойностени логове; при свързана фактура разходът е по фактурата)
  let equipmentEur = 0;
  for (const f of state.fuelMachineryLogs || []) {
    if (f.siteId !== siteId || f.invoiceId) continue;
    const amt = round2(Number(f.totalCostEur || 0));
    if (!(amt > 0) || !inPeriod(f.toDate || f.date)) continue;
    equipmentEur = round2(equipmentEur + amt);
    pushDoc({
      metric: 'invested',
      docType:
        f.kind === 'internal_rental'
          ? 'Вътрешен наем кофраж / ДМА'
          : f.kind === 'rented_machinery'
            ? 'Моточасове техника'
            : 'Гориво',
      docNo: f.plateOrCode,
      date: f.toDate || f.date,
      item: f.kind === 'internal_rental' ? `${f.reportedHoursOrLiters} дни × €${f.unitRateEur ?? 0}` : `${f.reportedHoursOrLiters} × €${f.unitRateEur ?? 0}`,
      qty: f.reportedHoursOrLiters,
      amountEur: amt,
    });
  }
  // Собствен труд на бригади
  let laborEur = 0;
  for (const l of state.laborLogs || []) {
    if (l.siteId !== siteId || !inPeriod(l.date)) continue;
    const amt = round2(Number(l.totalCostEur || 0));
    laborEur = round2(laborEur + amt);
    pushDoc({
      metric: 'invested',
      docType: 'Собствен труд',
      docNo: l.code,
      date: l.date,
      item: `${l.workersCount} раб. × ${l.hoursPerWorker} ч × €${l.hourlyRateEur}`,
      qty: l.totalHours,
      unit: 'ч',
      amountEur: amt,
    });
  }

  const sumMetric = (metric: SiteCostMetric) =>
    round2(sourceDocs.filter((d) => d.metric === metric).reduce((s, d) => s + d.amountEur, 0));
  const receivedEur = sumMetric('received');
  const investedEur = sumMetric('invested');
  const invoicedEur = sumMetric('invoiced');
  const paidEur = sumMetric('paid');

  // Договорени, недоставени и складови стойности (по поръчки и среднопретеглена цена)
  let orderedEur = 0;
  let remainingToDeliverEur = 0;
  for (const o of orders) {
    if (o.status === 'draft' || !inPeriod(o.createdAt)) continue;
    for (const it of o.items) {
      orderedEur = round2(orderedEur + round2(it.qtyOrdered * it.unitPriceEur));
      remainingToDeliverEur = round2(
        remainingToDeliverEur + round2(Math.max(0, it.qtyOrdered - it.qtyDelivered) * it.unitPriceEur)
      );
    }
  }
  const siteWarehouseIds = new Set(
    state.warehouses.filter((w) => w.siteId === siteId).map((w) => w.id)
  );
  if (site?.warehouseId) siteWarehouseIds.add(site.warehouseId);
  let stockQty = 0;
  let stockValueEur = 0;
  for (const b of state.inventory) {
    if (!siteWarehouseIds.has(b.warehouseId) || b.qty <= 0) continue;
    const avg = b.avgUnitCostEur ?? materialById.get(b.materialId)?.unitPriceEur ?? 0;
    stockQty = round2(stockQty + b.qty);
    stockValueEur = round2(stockValueEur + (b.totalValueEur ?? round2(b.qty * avg)));
  }

  const kssActualCostEur = round2(kssLines.reduce((s, k) => s + k.actualCostEur, 0));
  const materialsCostEur = round2(kssActualCostEur + directInvoicesEur);
  const actedNetEur = actCostBookedEur;
  const dmaServiceCostEur = round2(
    dmas.reduce(
      (s, d) => s + d.serviceHistory.reduce((acc, srv) => acc + srv.costEur, 0),
      0
    )
  );
  const claimsHeldEur = round2(
    claims.filter((c) => c.status === 'pending').reduce((s, c) => s + c.amountEur, 0)
  );
  const kssPlannedEur = round2(
    kssLines.reduce((s, k) => s + k.limitQty * k.plannedPriceEur, 0)
  );

  const kssUtilizationPct =
    kssPlannedEur > 0 ? Math.round((materialsCostEur / kssPlannedEur) * 100) : 0;

  // Пренесено начално салдо (разход, записан в обекта преди системните документи) — явен ред, без избор на „по-голямата сума“
  const engineBookedEur = round2(issuedMaterialsEur + actCostBookedEur + equipmentEur + laborEur);
  const openingBalanceEur = asOf ? 0 : round2(Math.max(0, (site?.spentEur || 0) - engineBookedEur));
  const spentEur = round2(investedEur + openingBalanceEur);
  const costBreakdown = {
    materialsEur: issuedMaterialsEur,
    act19Eur: actCostBookedEur,
    directInvoicesEur,
    equipmentEur,
    laborEur,
  };

  return {
    site,
    asOfDate: asOf,
    costBreakdown,
    receivedEur,
    investedEur,
    invoicedEur,
    invoicedGrossEur,
    paidEur,
    invoicePaidEur,
    remainingToPayEur: round2(Math.max(0, invoicedGrossEur - invoicePaidEur)),
    orderedEur,
    remainingToDeliverEur,
    stockQty,
    stockValueEur,
    issuedMaterialsEur,
    actCostBookedEur,
    directInvoicesEur,
    openingBalanceEur,
    sourceDocs,
    spentEur,
    materialsCostEur,
    actedNetEur,
    dmaServiceCostEur,
    claimsHeldEur,
    kssPlannedEur,
    kssUtilizationPct,
    openRequestsCount: requests.filter((r) => r.status === 'new').length,
    totalRequestsCount: requests.length,
    ordersCount: orders.length,
    deliveriesCount: deliveries.length,
    dmaCount: dmas.length,
    delayedStagesCount: schedule.filter((s) => s.delayDays > 0).length,
  };
}

/**
 * Оперативна PIN идентификация на споделено устройство (ТЗ v7.2, т. 10.13).
 *
 * ВАЖНО ЗА СИГУРНОСТТА:
 * В текущия статичен режим (`output: 'export'`, без Firebase Cloud Functions) проверката на PIN кода
 * служи ЕДИНСТВЕНО за оперативна идентификация на оператора върху споделено устройство (audit attribution).
 * Умишлено НЕ се прилага клиентско SHA-256 хеширане на 4-цифрен PIN, за да не се създава фалшива илюзия
 * за криптографска защита (4-цифреният PIN е тривиален за brute-force при клиентска проверка).
 * Пълна сървърна PIN верификация с rate-limiting и сървърно съхранение изисква Firebase Cloud Functions.
 */
export function verifyUserPinCode(
  users: ErpUser[],
  candidatePin: string,
  preferredUserId?: string
): { ok: true; user: ErpUser } | { ok: false; error: string } {
  const clean = candidatePin.trim();
  if (!clean) {
    return { ok: false, error: 'Въведете валиден ПИН код.' };
  }
  const activeUsers = users.filter((u) => u.active !== false);
  if (preferredUserId) {
    const preferred = activeUsers.find((u) => u.id === preferredUserId);
    if (preferred) {
      if (preferred.pinCode && preferred.pinCode === clean) {
        return { ok: true, user: preferred };
      }
      return {
        ok: false,
        error: `Невалиден ПИН код за ${preferred.name}.`,
      };
    }
  }
  const matched = activeUsers.find((u) => u.pinCode === clean);
  if (!matched) {
    return { ok: false, error: 'Неразпознат ПИН код. Проверете картона на служителя.' };
  }
  return { ok: true, user: matched };
}

/**
 * Филтрира редовете на заявка (едноредова или многоредова), които принадлежат на активния Баер
 * (или негов активен заместник). За не-Баер роли връща всички редове.
 */
export function getRequestLinesForBuyer(
  req: ErpRequest,
  materials: ErpMaterial[],
  users: ErpUser[],
  effectiveRole: RoleId,
  effectiveUser?: ErpUser | null,
  todayIso?: string
): DocumentLineItem[] {
  const lines = getDocumentLines(req, materials);
  if (effectiveRole !== 'buyer' || !effectiveUser) return lines;

  const today = todayIso || new Date().toISOString().slice(0, 10);
  const coveredBuyerIds = new Set<string>([effectiveUser.id]);
  for (const u of users) {
    if (
      u.deputyUserId === effectiveUser.id &&
      (!u.deputyValidUntil || u.deputyValidUntil >= today)
    ) {
      coveredBuyerIds.add(u.id);
    }
  }
  const matById = new Map(materials.map((m) => [m.id, m]));
  return lines.filter((line) => {
    const mat = matById.get(line.materialId);
    if (!mat) return false;
    const matchesUserId = mat.buyerUserId ? coveredBuyerIds.has(mat.buyerUserId) : false;
    const matchesLegacyText =
      !mat.buyerUserId &&
      (mat.buyerRoleOwner === effectiveUser.name ||
        mat.buyerRoleOwner === effectiveUser.department ||
        (effectiveUser.productGroups || []).some((g) =>
          mat.buyerRoleOwner.toLowerCase().includes(g.toLowerCase())
        ));
    return matchesUserId || matchesLegacyText;
  });
}

export function filterProcurementRequests(
  requests: ErpRequest[],
  materials: ErpMaterial[],
  sites: ErpSite[],
  users: ErpUser[],
  opts: {
    effectiveRole: RoleId;
    effectiveUser?: ErpUser | null;
    selectedSiteId?: string;
    siteFilterId?: string;
    materialFilterId?: string;
    statusFilter?: string;
    dateFrom?: string;
    dateTo?: string;
    includeArchived?: boolean;
    search?: string;
    todayIso?: string;
  }
): ErpRequest[] {
  const matById = new Map<string, ErpMaterial>();
  materials.forEach((m) => matById.set(m.id, m));
  const siteById = new Map<string, ErpSite>();
  sites.forEach((s) => siteById.set(s.id, s));

  const today = opts.todayIso || new Date().toISOString().slice(0, 10);
  const q = (opts.search || '').trim().toLowerCase();

  return requests.filter((r) => {
    if (!opts.includeArchived && r.archived) return false;
    if (
      opts.selectedSiteId &&
      opts.selectedSiteId !== 'all' &&
      opts.selectedSiteId !== 'WH-CS' &&
      r.siteId !== opts.selectedSiteId
    ) {
      return false;
    }
    if (opts.siteFilterId && opts.siteFilterId !== 'all' && r.siteId !== opts.siteFilterId) {
      return false;
    }

    const docLines = getDocumentLines(r, materials);
    if (
      opts.materialFilterId &&
      opts.materialFilterId !== 'all' &&
      !docLines.some((l) => l.materialId === opts.materialFilterId)
    ) {
      return false;
    }
    if (opts.statusFilter && opts.statusFilter !== 'all') {
      if (opts.statusFilter === 'ordered_or_consolidated') {
        if (r.status !== 'ordered' && r.status !== 'consolidated') return false;
      } else if (r.status !== opts.statusFilter) {
        return false;
      }
    }

    // P1.3 / Phase 3: Buyer role sees requests containing >= 1 line belonging to them (or active deputy)
    if (opts.effectiveRole === 'buyer' && opts.effectiveUser) {
      const buyerLines = getRequestLinesForBuyer(
        r,
        materials,
        users,
        opts.effectiveRole,
        opts.effectiveUser,
        today
      );
      if (buyerLines.length === 0) return false;
    }

    const reqDate = (r.createdAt || r.neededDate || '').slice(0, 10);
    if (opts.dateFrom && reqDate && reqDate < opts.dateFrom) return false;
    if (opts.dateTo && reqDate && reqDate > opts.dateTo) return false;

    if (!q) return true;
    const site = siteById.get(r.siteId);
    const matchesAnyLine = docLines.some((l) => {
      const m = matById.get(l.materialId);
      return (
        l.materialName.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        (l.buyerGroup || '').toLowerCase().includes(q) ||
        (m ? m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q) : false)
      );
    });
    return (
      r.code.toLowerCase().includes(q) ||
      (r.buyerGroup || '').toLowerCase().includes(q) ||
      (r.comment || '').toLowerCase().includes(q) ||
      r.requestedBy.toLowerCase().includes(q) ||
      matchesAnyLine ||
      (site ? site.name.toLowerCase().includes(q) || site.code.toLowerCase().includes(q) : false)
    );
  });
}

export interface KssCostedLine {
  kssId: string;
  kssCode: string;
  categoryName: string;
  materialId: string;
  materialName: string;
  stageId: string;
  stageName: string;
  unit: string;
  limitQty: number;
  consumedQty: number;
  committedQty: number;
  plannedUnitPriceEur: number;
  resolvedUnitPriceEur: number;
  priceSource: 'framework' | 'offer' | 'catalog' | 'planned';
  priceSourceLabel: string;
  plannedTotalEur: number;
  costedTotalEur: number;
  varianceEur: number;
  consumedValueEur: number;
  committedValueEur: number;
}

export interface KssStageCostBreakdown {
  stageId: string;
  stageName: string;
  linesCount: number;
  plannedTotalEur: number;
  costedTotalEur: number;
  varianceEur: number;
  consumedValueEur: number;
  committedValueEur: number;
}

export interface KssSiteCostingResult {
  siteId: string;
  siteName: string;
  linesCount: number;
  totalPlannedEur: number;
  totalCostedEur: number;
  totalVarianceEur: number;
  totalConsumedEur: number;
  totalCommittedEur: number;
  frameworkLinesCount: number;
  offerLinesCount: number;
  catalogLinesCount: number;
  durationMs: number;
  byStage: KssStageCostBreakdown[];
  lines: KssCostedLine[];
}

/**
 * т. 2.13: Автоматично остойностяване на КСС по обект на база:
 * 1) активни рамкови договори (supplier_framework + валиден срок),
 * 2) последно договорени / активни оферти (selected пред active),
 * 3) каталожни цени на материалите, с точност до цент и разбивка по етапи.
 */
export function computeKssSiteCosting(
  state: ErpStateSnapshot,
  siteId: string
): KssSiteCostingResult {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const site = state.sites.find((s) => s.id === siteId);

  const materialsById = new Map<string, ErpMaterial>();
  for (let i = 0; i < state.materials.length; i++) {
    materialsById.set(state.materials[i].id, state.materials[i]);
  }

  const stageNameById = new Map<string, string>();
  for (let i = 0; i < state.scheduleStages.length; i++) {
    const st = state.scheduleStages[i];
    if (st.siteId === siteId) {
      stageNameById.set(st.id, st.name);
    }
  }

  // 1) Active framework contract prices per materialId (prefer site-specific, lower price)
  const fwPriceByMat = new Map<string, { price: number; code: string; siteSpecific: boolean }>();
  for (let i = 0; i < state.contracts.length; i++) {
    const c = state.contracts[i];
    if (c.archived || c.kind !== 'supplier_framework' || c.status !== 'active') continue;
    if (c.siteId !== siteId && c.siteId !== 'all' && c.siteId !== '') continue;
    if (!c.items || c.items.length === 0) continue;
    const isSiteSpecific = c.siteId === siteId;
    for (let j = 0; j < c.items.length; j++) {
      const item = c.items[j];
      const existing = fwPriceByMat.get(item.materialId);
      if (
        !existing ||
        (isSiteSpecific && !existing.siteSpecific) ||
        (isSiteSpecific === existing.siteSpecific && item.unitPriceEur < existing.price)
      ) {
        fwPriceByMat.set(item.materialId, {
          price: round2(item.unitPriceEur),
          code: c.code,
          siteSpecific: isSiteSpecific,
        });
      }
    }
  }

  // 2) Active / selected offer prices per materialId (prioritize 'selected' over 'active')
  const offerPriceByMat = new Map<
    string,
    { price: number; code: string; priority: number }
  >();
  for (let i = 0; i < state.offers.length; i++) {
    const o = state.offers[i];
    if (o.archived || o.status === 'closed') continue;
    if (o.siteId && o.siteId !== siteId) continue;
    const prio = (o.status === 'selected' ? 2 : 1) + (o.siteId === siteId ? 2 : 0);
    const existing = offerPriceByMat.get(o.materialId);
    if (
      !existing ||
      prio > existing.priority ||
      (prio === existing.priority && o.unitPriceEur < existing.price)
    ) {
      offerPriceByMat.set(o.materialId, {
        price: round2(o.unitPriceEur),
        code: o.code,
        priority: prio,
      });
    }
  }

  const lines: KssCostedLine[] = [];
  const stageAcc = new Map<string, KssStageCostBreakdown>();

  let totalPlannedCents = 0;
  let totalCostedCents = 0;
  let totalConsumedCents = 0;
  let totalCommittedCents = 0;
  let frameworkLinesCount = 0;
  let offerLinesCount = 0;
  let catalogLinesCount = 0;

  for (let i = 0; i < state.kssLimits.length; i++) {
    const k = state.kssLimits[i];
    if (k.archived || k.siteId !== siteId) continue;
    const mat = materialsById.get(k.materialId);
    const fw = fwPriceByMat.get(k.materialId);
    const ofr = offerPriceByMat.get(k.materialId);

    let resolvedUnitPriceEur: number;
    let priceSource: KssCostedLine['priceSource'];
    let priceSourceLabel: string;

    if (fw) {
      resolvedUnitPriceEur = fw.price;
      priceSource = 'framework';
      priceSourceLabel = `Рамков договор (${fw.code})`;
      frameworkLinesCount++;
    } else if (ofr) {
      resolvedUnitPriceEur = ofr.price;
      priceSource = 'offer';
      priceSourceLabel = `Договорена оферта (${ofr.code})`;
      offerLinesCount++;
    } else if (mat && mat.unitPriceEur > 0) {
      resolvedUnitPriceEur = round2(mat.unitPriceEur);
      priceSource = 'catalog';
      priceSourceLabel = `Каталог (${mat.code})`;
      catalogLinesCount++;
    } else {
      resolvedUnitPriceEur = round2(k.plannedPriceEur);
      priceSource = 'planned';
      priceSourceLabel = 'Планова КСС';
    }

    const plannedCents = Math.round(k.limitQty * k.plannedPriceEur * 100);
    const costedCents = Math.round(k.limitQty * resolvedUnitPriceEur * 100);
    const varianceCents = costedCents - plannedCents;
    const consumedCents = Math.round(k.consumedQty * resolvedUnitPriceEur * 100);
    const committedCents = Math.round(k.committedQty * resolvedUnitPriceEur * 100);

    totalPlannedCents += plannedCents;
    totalCostedCents += costedCents;
    totalConsumedCents += consumedCents;
    totalCommittedCents += committedCents;

    const stageId = k.stageId || 'UNASSIGNED';
    const stageName =
      stageNameById.get(stageId) || (k.stageId ? k.stageId : 'Общи етапи на обекта');

    const line: KssCostedLine = {
      kssId: k.id,
      kssCode: k.kssCode,
      categoryName: k.categoryName,
      materialId: k.materialId,
      materialName: mat?.name || k.categoryName,
      stageId,
      stageName,
      unit: k.unit,
      limitQty: k.limitQty,
      consumedQty: k.consumedQty,
      committedQty: k.committedQty,
      plannedUnitPriceEur: round2(k.plannedPriceEur),
      resolvedUnitPriceEur,
      priceSource,
      priceSourceLabel,
      plannedTotalEur: plannedCents / 100,
      costedTotalEur: costedCents / 100,
      varianceEur: varianceCents / 100,
      consumedValueEur: consumedCents / 100,
      committedValueEur: committedCents / 100,
    };
    lines.push(line);

    let st = stageAcc.get(stageId);
    if (!st) {
      st = {
        stageId,
        stageName,
        linesCount: 0,
        plannedTotalEur: 0,
        costedTotalEur: 0,
        varianceEur: 0,
        consumedValueEur: 0,
        committedValueEur: 0,
      };
      stageAcc.set(stageId, st);
    }
    st.linesCount++;
    st.plannedTotalEur = round2(st.plannedTotalEur + line.plannedTotalEur);
    st.costedTotalEur = round2(st.costedTotalEur + line.costedTotalEur);
    st.varianceEur = round2(st.costedTotalEur - st.plannedTotalEur);
    st.consumedValueEur = round2(st.consumedValueEur + line.consumedValueEur);
    st.committedValueEur = round2(st.committedValueEur + line.committedValueEur);
  }

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    siteId,
    siteName: site?.name || siteId,
    linesCount: lines.length,
    totalPlannedEur: totalPlannedCents / 100,
    totalCostedEur: totalCostedCents / 100,
    totalVarianceEur: (totalCostedCents - totalPlannedCents) / 100,
    totalConsumedEur: totalConsumedCents / 100,
    totalCommittedEur: totalCommittedCents / 100,
    frameworkLinesCount,
    offerLinesCount,
    catalogLinesCount,
    durationMs: round2(Math.max(0, end - start)),
    byStage: Array.from(stageAcc.values()),
    lines,
  };
}


export interface RoiBreakdownRow {
  id: string;
  bucket: 'real_saved' | 'prevented_risk';
  category: string;
  docRef: string;
  siteId?: string;
  amountEur: number;
  formulaNote: string;
}

export function computeRoiBreakdown(state: ErpStateSnapshot): {
  realSavedEur: number;
  preventedRiskEur: number;
  rows: RoiBreakdownRow[];
} {
  const rows: RoiBreakdownRow[] = [];

  // 1) Real Saved EUR: internal transfers reusing WH-BUF / WH-CS stocks instead of buying new
  for (const m of state.stockMovements) {
    if (m.type === 'transfer_in' && m.totalCostEur > 0) {
      rows.push({
        id: `ROI-TRF-${m.id}`,
        bucket: 'real_saved',
        category: 'Използвани остатъци / Свободен буфер (3.5 / 2.9)',
        docRef: m.referenceDoc || m.id,
        siteId: m.siteId,
        amountEur: round2(m.totalCostEur),
        formulaNote: `${m.qtyDelta} ${m.unit} пренасочени вътрешно вместо нова покупка`,
      });
    }
  }

  // 2) Real Saved EUR: negotiated offer spread (savings vs catalog unitPriceEur on orders)
  for (const ord of state.orders) {
    if (ord.archived) continue;
    for (const item of ord.items) {
      const mat = state.materials.find((x) => x.id === item.materialId);
      if (mat && mat.unitPriceEur > item.unitPriceEur) {
        const diff = round2((mat.unitPriceEur - item.unitPriceEur) * item.qtyOrdered);
        if (diff > 0) {
          rows.push({
            id: `ROI-OFR-${ord.id}-${item.materialId}`,
            bucket: 'real_saved',
            category: 'Договорена отстъпка под каталожна цена (3.4)',
            docRef: ord.code,
            siteId: ord.siteId,
            amountEur: diff,
            formulaNote: `€${item.unitPriceEur} срещу каталог €${mat.unitPriceEur} × ${item.qtyOrdered} ${item.unit}`,
          });
        }
      }
    }
  }

  // 3) Real Saved EUR: resolved claims with credit notes or deductions
  for (const cl of state.claims) {
    if (cl.status === 'resolved' || cl.status === 'approved') {
      rows.push({
        id: `ROI-CLM-RES-${cl.id}`,
        bucket: 'real_saved',
        category: 'Удържана/възстановена рекламация (2.5 / 8.2)',
        docRef: cl.resolutionDocCode || cl.code,
        siteId: cl.siteId,
        amountEur: round2(cl.amountEur),
        formulaNote: cl.reason,
      });
    } else if (cl.status === 'pending' && cl.holdPayment) {
      rows.push({
        id: `ROI-CLM-HOLD-${cl.id}`,
        bucket: 'prevented_risk',
        category: 'Задържана сума по активна рекламация (1.7)',
        docRef: cl.code,
        siteId: cl.siteId,
        amountEur: round2(cl.amountEur),
        formulaNote: cl.reason,
      });
    }
  }

  // 4) Prevented Risk EUR: 3-Way Match blocked invoices + Bank alarms + Exceeded Act 19 + Fuel/Machinery
  for (const inv of state.invoices) {
    if (inv.threeWayMatch.status === 'mismatch_hold' || inv.paymentStatus === 'blocked_claim') {
      rows.push({
        id: `ROI-INV-${inv.id}`,
        bucket: 'prevented_risk',
        category: 'Спряна фактура при тройна сверка (2.12)',
        docRef: inv.number,
        siteId: inv.siteAllocations[0]?.siteId,
        amountEur: round2(Math.abs(inv.threeWayMatch.varianceEur) || inv.totalAmountEur),
        formulaNote: inv.threeWayMatch.notes,
      });
    }
  }

  const bankAlarmBg: Record<string, string> = {
    no_invoice: 'липсва фактура',
    unapproved_paid: 'платена без одобрение',
    UNAPPROVED_PAYMENT_DETECTED: 'засечено неодобрено плащане (т. 10.6)',
    double_payment: 'двойно плащане',
  };
  for (const batch of state.bankBatches) {
    for (const r of batch.rows) {
      if (r.alarmType && !r.confirmed) {
        rows.push({
          id: `ROI-BNK-${r.id}`,
          bucket: 'prevented_risk',
          category: 'Предотвратен риск в банково плащане (3.7)',
          docRef: r.bankRef,
          amountEur: round2(r.amountEur),
          formulaNote: `${r.counterparty} · аларма: ${bankAlarmBg[r.alarmType] || r.alarmType}`,
        });
      }
    }
  }

  for (const act of state.act19List) {
    if (act.exceedsContractLimit && act.status === 'checking') {
      rows.push({
        id: `ROI-A19-${act.id}`,
        bucket: 'prevented_risk',
        category: 'Спрян Акт 19 над договорен лимит (8.1)',
        docRef: act.code,
        siteId: act.siteId,
        amountEur: round2(Math.max(0, act.grossAmountEur - act.contractRemainingBeforeEur)),
        formulaNote: `Актувано €${act.grossAmountEur} при остатък €${act.contractRemainingBeforeEur}`,
      });
    }
  }

  const realSavedEur = round2(
    rows.filter((r) => r.bucket === 'real_saved').reduce((s, r) => s + r.amountEur, 0)
  );
  const preventedRiskEur = round2(
    rows.filter((r) => r.bucket === 'prevented_risk').reduce((s, r) => s + r.amountEur, 0)
  );

  return { realSavedEur, preventedRiskEur, rows };
}

export interface PilotHomeMetrics {
  kssBudgetEur: number;
  kssLinesCount: number;
  freeBufferEur: number;
  freeBufferItemsCount: number;
  kssAlarmsCount: number;
  kssWarnThresholdPct: number;
  systemAlarmsCount: number;
  redAlarmsCount: number;
}

/**
 * Етап 1А метрики за пилотната начална страница (без Етап 2 брифинг 10.2 и карта):
 * 1) Бюджет по КСС (т. 2.13)
 * 2) Свободен буфер (т. 2.9)
 * 3) КСС / лимитни аларми (т. 2.8)
 * 4) Системни аларми (т. 10.1)
 */
export function computePilotHomeMetrics(
  state: ErpStateSnapshot,
  siteScopeId: string = 'all'
): PilotHomeMetrics {
  const activeSites = state.sites.filter(
    (s) => !s.archived && (siteScopeId === 'all' || s.id === siteScopeId)
  );
  let kssBudgetCents = 0;
  let kssLinesCount = 0;
  for (const s of activeSites) {
    const res = computeKssSiteCosting(state, s.id);
    kssBudgetCents += Math.round(res.totalCostedEur * 100);
    kssLinesCount += res.linesCount;
  }

  const matMap = new Map(state.materials.map((m) => [m.id, m]));
  let freeBufferCents = 0;
  let freeBufferItemsCount = 0;
  for (const b of state.inventory) {
    if (b.warehouseId !== 'WH-BUF') continue;
    const freeQty = round2(Math.max(0, b.qty - (b.reservedQty || 0)));
    if (freeQty <= 0) continue;
    freeBufferItemsCount += 1;
    const mat = matMap.get(b.materialId);
    const unitPriceEur = mat?.unitPriceEur || 0;
    freeBufferCents += Math.round(freeQty * unitPriceEur * 100);
  }

  const kssWarnThresholdPct = state.settings.kssWarnThresholdPct || 90;
  const kssAlarmsCount = state.kssLimits.filter(
    (k) =>
      !k.archived &&
      (siteScopeId === 'all' || k.siteId === siteScopeId) &&
      (k.consumedQty / Math.max(1, k.unlockedQty)) * 100 >= kssWarnThresholdPct
  ).length;

  const activeAlerts = state.notifications.filter(
    (n) =>
      !n.resolved &&
      (n.tone === 'red' || n.tone === 'amber') &&
      (siteScopeId === 'all' || !n.siteId || n.siteId === siteScopeId)
  );
  const redAlarmsCount = activeAlerts.filter((n) => n.tone === 'red').length;

  return {
    kssBudgetEur: round2(kssBudgetCents / 100),
    kssLinesCount,
    freeBufferEur: round2(freeBufferCents / 100),
    freeBufferItemsCount,
    kssAlarmsCount,
    kssWarnThresholdPct,
    systemAlarmsCount: activeAlerts.length,
    redAlarmsCount,
  };
}

// =========================================================================
// PHASE 3 PART B: 1-Click KSS & 14-Day Radar Procurement Planner
// =========================================================================
export interface KssTransferSuggestion {
  kssId?: string;
  materialId: string;
  code: string;
  materialName: string;
  unit: string;
  fromWarehouseId: 'WH-BUF' | 'WH-CS';
  fromWarehouseLabel: string;
  qty: number;
  unitPriceEur: number;
  savingsEur: number;
  levelCode?: string;
  stageId?: string;
}

export interface KssShortageLine {
  kssId: string;
  kssCode: string;
  materialId: string;
  code: string;
  materialName: string;
  unit: string;
  buyerGroup: string;
  levelCode?: string;
  stageId?: string;
  wbsCode?: string;
  grossNeededQty: number;
  coveredByBufferOrCsQty: number;
  netShortageQty: number;
  unitPriceEur: number;
  lineTotalEur: number;
  priceSource: 'framework' | 'offer' | 'catalog';
  supplierId?: string;
  supplierName?: string;
  contractId?: string;
  contractCode?: string;
}

export interface KssProcurementPlan {
  siteId: string;
  sourceLabel: string;
  totalEvaluatedKssLines: number;
  mappedStockLinesCount: number;
  skippedServiceSmrCount: number;
  unmappedWarningCount: number;
  transferSuggestions: KssTransferSuggestion[];
  totalTransferSavingsEur: number;
  shortageLines: KssShortageLine[];
  totalShortageEur: number;
  requestsByBuyer: Array<{
    buyerGroup: string;
    lines: KssShortageLine[];
    totalEstimatedEur: number;
  }>;
  draftOrdersBySupplier: Array<{
    supplierId: string;
    supplierName: string;
    contractId?: string;
    contractCode?: string;
    lines: KssShortageLine[];
    totalAmountEur: number;
  }>;
  rfqsByBuyer: Array<{
    buyerGroup: string;
    lines: KssShortageLine[];
    totalEstimatedEur: number;
  }>;
}

/**
 * Интелигентен 1-клик планер за снабдяване от остойностено КСС или 14-дневен радар (Част Б):
 * 1) Филтрира само складови позиции (`mapped`), пропуска `service_smr` и предупреждава за `unmapped`.
 * 2) Приспада наличностите първо от `WH-BUF` (Свободен буфер), после от `WH-CS` (Централен склад).
 * 3) Групира чистия недостиг по Баери (`requestsByBuyer`) и по Доставчици с активен договор (`draftOrdersBySupplier`) vs без договор (`rfqsByBuyer`).
 */
export function buildProcurementPlanFromKss(
  state: ErpStateSnapshot,
  opts: {
    siteId: string;
    kssIds?: string[];
    levelCodes?: string[];
    from14DayRadar?: boolean;
    controlDateIso?: string;
  }
): KssProcurementPlan {
  const matMap = new Map(state.materials.map((m) => [m.id, m]));
  const supMap = new Map(state.suppliers.map((s) => [s.id, s]));
  const todayIso = opts.controlDateIso || new Date().toISOString().slice(0, 10);

  let candidateKss: ErpKssLimit[] = [];
  let sourceLabel = 'Избрани КСС позиции';

  if (opts.from14DayRadar) {
    sourceLabel = `14-дневен радар (контролна дата ${todayIso})`;
    const siteKss = state.kssLimits.filter((k) => !k.archived && k.siteId === opts.siteId);
    const radar = compute14DayScheduleRadar(
      state,
      opts.siteId,
      todayIso,
      state.settings.radarHorizonDays || 14
    );
    const radarKssIds = new Set<string>();
    const radarStageIds = new Set<string>();
    for (const item of radar) {
      radarStageIds.add(item.stageId);
      for (const m of item.materials) radarKssIds.add(m.kssId);
    }
    candidateKss = siteKss.filter(
      (k) =>
        radarKssIds.has(k.id) ||
        (k.stageId && radarStageIds.has(k.stageId)) ||
        k.unlockPhase === 'upcoming_14d_unlocked' ||
        k.unlockPhase === 'active_unlocked'
    );
  } else {
    candidateKss = state.kssLimits.filter((k) => {
      if (k.archived || k.siteId !== opts.siteId) return false;
      if (opts.kssIds && opts.kssIds.length > 0) return opts.kssIds.includes(k.id);
      if (opts.levelCodes && opts.levelCodes.length > 0) {
        return Boolean(
          (k.levelCode && opts.levelCodes.includes(k.levelCode)) ||
            (k.levelLabel && opts.levelCodes.some((lv) => k.levelLabel?.includes(lv)))
        );
      }
      return true;
    });
    if (opts.levelCodes && opts.levelCodes.length > 0) {
      sourceLabel = `КСС нива: ${opts.levelCodes.join(', ')}`;
    } else if (opts.kssIds && opts.kssIds.length > 0) {
      sourceLabel = `Маркирани КСС редове (${opts.kssIds.length})`;
    } else {
      sourceLabel = 'Всички активни КСС позиции за обекта';
    }
  }

  let skippedServiceSmrCount = 0;
  let unmappedWarningCount = 0;
  let mappedStockLinesCount = 0;

  // Working copy of free balances in WH-BUF and WH-CS so deductions don't double-count across rows
  const bufAvailable = new Map<string, number>();
  const csAvailable = new Map<string, number>();
  for (const inv of state.inventory) {
    const free = Math.max(0, round2((inv.qty || 0) - (inv.reservedQty || 0)));
    if (inv.warehouseId === 'WH-BUF' && free > 0) {
      bufAvailable.set(inv.materialId, round2((bufAvailable.get(inv.materialId) || 0) + free));
    } else if (inv.warehouseId === 'WH-CS' && free > 0) {
      csAvailable.set(inv.materialId, round2((csAvailable.get(inv.materialId) || 0) + free));
    }
  }

  const activeContracts = state.contracts.filter(
    (c) =>
      !c.archived &&
      c.kind === 'supplier_framework' &&
      c.status === 'active' &&
      (!c.endDate || c.endDate >= todayIso) &&
      (c.siteId === opts.siteId || c.siteId === 'all' || !c.siteId)
  );
  const activeOffers = state.offers.filter(
    (o) =>
      !o.archived &&
      (o.status === 'selected' || o.status === 'active') &&
      (!o.validUntil || o.validUntil >= todayIso) &&
      (!o.siteId || o.siteId === opts.siteId)
  );

  const transferSuggestions: KssTransferSuggestion[] = [];
  const shortageLines: KssShortageLine[] = [];

  for (const k of candidateKss) {
    if (k.mappingStatus === 'service_smr') {
      skippedServiceSmrCount += 1;
      continue;
    }
    if (k.mappingStatus === 'unmapped' || !k.materialId || !matMap.has(k.materialId)) {
      unmappedWarningCount += 1;
      continue;
    }
    mappedStockLinesCount += 1;

    const mat = matMap.get(k.materialId)!;
    const baseTarget =
      opts.from14DayRadar && k.unlockedQty > 0
        ? k.unlockedQty
        : k.limitQtyWithWaste ?? k.limitQty;
    const grossNeeded = Math.max(0, round2(baseTarget - (k.consumedQty || 0) - (k.committedQty || 0)));
    if (grossNeeded <= 0) continue;

    // Resolve best price & contracted supplier
    let resolvedPrice = mat.unitPriceEur || k.plannedPriceEur || 0;
    let priceSource: 'framework' | 'offer' | 'catalog' = 'catalog';
    let supplierId: string | undefined;
    let supplierName: string | undefined;
    let contractId: string | undefined;
    let contractCode: string | undefined;

    for (const c of activeContracts) {
      const ci = c.items?.find((it) => it.materialId === mat.id);
      if (ci && ci.unitPriceEur > 0) {
        resolvedPrice = ci.unitPriceEur;
        priceSource = 'framework';
        supplierId = c.partnerId;
        supplierName = supMap.get(c.partnerId)?.name || c.partnerName;
        contractId = c.id;
        contractCode = c.code;
        break;
      }
    }
    if (!supplierId) {
      const bestOffer = activeOffers
        .filter((o) => o.materialId === mat.id)
        .sort((a, b) => a.unitPriceEur - b.unitPriceEur)[0];
      if (bestOffer) {
        resolvedPrice = bestOffer.unitPriceEur;
        priceSource = 'offer';
        supplierId = bestOffer.supplierId;
        supplierName = supMap.get(bestOffer.supplierId)?.name || bestOffer.supplierId;
      }
    }

    let remaining = grossNeeded;
    let coveredTotal = 0;

    // 1) Deduct WH-BUF first
    const freeBuf = bufAvailable.get(mat.id) || 0;
    if (freeBuf > 0 && remaining > 0) {
      const take = round2(Math.min(freeBuf, remaining));
      bufAvailable.set(mat.id, round2(freeBuf - take));
      remaining = round2(remaining - take);
      coveredTotal = round2(coveredTotal + take);
      transferSuggestions.push({
        kssId: k.id,
        materialId: mat.id,
        code: mat.code,
        materialName: mat.name,
        unit: mat.unit,
        fromWarehouseId: 'WH-BUF',
        fromWarehouseLabel: 'Свободен буфер (WH-BUF)',
        qty: take,
        unitPriceEur: resolvedPrice,
        savingsEur: round2(take * resolvedPrice),
        levelCode: k.levelCode,
        stageId: k.stageId,
      });
    }

    // 2) Deduct WH-CS second
    const freeCs = csAvailable.get(mat.id) || 0;
    if (freeCs > 0 && remaining > 0) {
      const take = round2(Math.min(freeCs, remaining));
      csAvailable.set(mat.id, round2(freeCs - take));
      remaining = round2(remaining - take);
      coveredTotal = round2(coveredTotal + take);
      transferSuggestions.push({
        kssId: k.id,
        materialId: mat.id,
        code: mat.code,
        materialName: mat.name,
        unit: mat.unit,
        fromWarehouseId: 'WH-CS',
        fromWarehouseLabel: 'Централен склад (WH-CS)',
        qty: take,
        unitPriceEur: resolvedPrice,
        savingsEur: round2(take * resolvedPrice),
        levelCode: k.levelCode,
        stageId: k.stageId,
      });
    }

    if (remaining > 0.0001) {
      shortageLines.push({
        kssId: k.id,
        kssCode: k.kssCode,
        materialId: mat.id,
        code: mat.code,
        materialName: mat.name,
        unit: mat.unit,
        buyerGroup: mat.buyerRoleOwner || 'Общи материали',
        levelCode: k.levelCode,
        stageId: k.stageId,
        wbsCode: k.wbsCode,
        grossNeededQty: grossNeeded,
        coveredByBufferOrCsQty: coveredTotal,
        netShortageQty: remaining,
        unitPriceEur: round2(resolvedPrice),
        lineTotalEur: round2(remaining * resolvedPrice),
        priceSource,
        supplierId,
        supplierName,
        contractId,
        contractCode,
      });
    }
  }

  // Group ALL net shortages by Buyer for 1-click Request generation
  const buyerMap = new Map<string, KssShortageLine[]>();
  for (const s of shortageLines) {
    const list = buyerMap.get(s.buyerGroup) || [];
    list.push(s);
    buyerMap.set(s.buyerGroup, list);
  }
  const requestsByBuyer = Array.from(buyerMap.entries()).map(([buyerGroup, lines]) => ({
    buyerGroup,
    lines,
    totalEstimatedEur: round2(lines.reduce((sum, l) => sum + l.lineTotalEur, 0)),
  }));

  // Group contracted/preferred-supplier lines into Draft Orders by Supplier, uncontracted into RFQs by Buyer
  const supOrderMap = new Map<
    string,
    {
      supplierId: string;
      supplierName: string;
      contractId?: string;
      contractCode?: string;
      lines: KssShortageLine[];
    }
  >();
  const rfqBuyerMap = new Map<string, KssShortageLine[]>();

  for (const s of shortageLines) {
    if (s.supplierId) {
      const existing = supOrderMap.get(s.supplierId);
      if (existing) {
        existing.lines.push(s);
        if (!existing.contractId && s.contractId) {
          existing.contractId = s.contractId;
          existing.contractCode = s.contractCode;
        }
      } else {
        supOrderMap.set(s.supplierId, {
          supplierId: s.supplierId,
          supplierName: s.supplierName || s.supplierId,
          contractId: s.contractId,
          contractCode: s.contractCode,
          lines: [s],
        });
      }
    } else {
      const list = rfqBuyerMap.get(s.buyerGroup) || [];
      list.push(s);
      rfqBuyerMap.set(s.buyerGroup, list);
    }
  }

  const draftOrdersBySupplier = Array.from(supOrderMap.values()).map((g) => ({
    ...g,
    totalAmountEur: round2(g.lines.reduce((sum, l) => sum + l.lineTotalEur, 0)),
  }));

  const rfqsByBuyer = Array.from(rfqBuyerMap.entries()).map(([buyerGroup, lines]) => ({
    buyerGroup,
    lines,
    totalEstimatedEur: round2(lines.reduce((sum, l) => sum + l.lineTotalEur, 0)),
  }));

  return {
    siteId: opts.siteId,
    sourceLabel,
    totalEvaluatedKssLines: candidateKss.length,
    mappedStockLinesCount,
    skippedServiceSmrCount,
    unmappedWarningCount,
    transferSuggestions,
    totalTransferSavingsEur: round2(
      transferSuggestions.reduce((sum, s) => sum + s.savingsEur, 0)
    ),
    shortageLines,
    totalShortageEur: round2(shortageLines.reduce((sum, l) => sum + l.lineTotalEur, 0)),
    requestsByBuyer,
    draftOrdersBySupplier,
    rfqsByBuyer,
  };
}
