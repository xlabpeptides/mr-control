/**
 * ARTEKS ENGINEERING ERP — Core relational data model and error hierarchy.
 * All module entities share stable string IDs so changes propagate live across
 * sites, warehouses, procurement, DMA assets, subcontractors, KSS budgets, GPS,
 * analytics, and the immutable audit log.
 */

export type RoleId =
  | 'okd'
  | 'ceo'
  | 'operator'
  | 'buyer'
  | 'tpo'
  | 'cs'
  | 'storekeeper'
  | 'site_manager'
  | 'inspector'
  | 'accounting';

export type AccessLevel = 'e' | 'p' | 'v' | '-';

export type SystemMode = 'demo' | 'live';

export type RecordOrigin = 'seed' | 'demo_test' | 'live';

export type ViewMode = 'work' | 'developer' | 'presentation';

export type SpecStage = 'a' | 'b' | 'c';

export type SpecPriority = 'Must' | 'Should' | 'Could';

export type SpecImplStatus =
  | 'pending'
  | 'in_progress'
  | 'done'
  | 'external_integration';

export type ModuleNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export type ActionKind =
  | 'view_module'
  | 'create_site'
  | 'edit_site'
  | 'create_dma'
  | 'move_dma'
  | 'service_dma'
  | 'create_material'
  | 'edit_material_price'
  | 'create_supplier'
  | 'edit_supplier'
  | 'create_offer'
  | 'create_contract'
  | 'create_request'
  | 'consolidate_requests'
  | 'create_order'
  | 'confirm_delivery'
  | 'issue_material'
  | 'transfer_material'
  | 'reserve_stock'
  | 'book_equipment_rental'
  | 'record_labor'
  | 'confirm_internal_transfer'
  | 'return_material'
  | 'scrap_material'
  | 'storno_movement'
  | 'approve_storno'
  | 'create_invoice'
  | 'approve_invoice'
  | 'create_claim'
  | 'approve_claim'
  | 'reconcile_bank'
  | 'manage_bank_batch'
  | 'assign_free_buffer'
  | 'create_subcontractor'
  | 'edit_subcontractor'
  | 'edit_user'
  | 'create_act19'
  | 'approve_act19'
  | 'create_rework_damage'
  | 'create_concrete_batch'
  | 'record_concrete_sample'
  | 'create_rebar_scrap'
  | 'create_vip_change'
  | 'update_kss_limit'
  | 'update_schedule'
  | 'add_drawing_revision'
  | 'create_inspection'
  | 'import_data'
  | 'verify_camera_event'
  | 'update_gps'
  | 'log_fuel_machinery'
  | 'resolve_alarm'
  | 'update_settings'
  | 'archive_record'
  | 'reset_demo'
  | 'access_dev_mode'
  | 'update_spec_status';

export class ErpError extends Error {
  code: string;
  httpStatus: number;
  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = code;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class PermissionError extends ErpError {
  constructor(message: string) {
    super('PERMISSION_DENIED', message, 403);
  }
}

export class ValidationError extends ErpError {
  constructor(message: string) {
    super('VALIDATION_ERROR', message, 400);
  }
}

export class InsufficientStockError extends ErpError {
  constructor(message: string) {
    super('INSUFFICIENT_STOCK', message, 409);
  }
}

export class DuplicateOperationError extends ErpError {
  constructor(message: string) {
    super('DUPLICATE_OPERATION', message, 409);
  }
}

export class NotFoundError extends ErpError {
  constructor(message: string) {
    super('NOT_FOUND', message, 404);
  }
}

export interface RoleDefinition {
  id: RoleId;
  order?: number;
  name: string;
  shortName: string;
  device: string;
  /** 13-char string: index 0 = Dashboard, 1..12 = Modules 1..12 */
  matrix: string;
  readOnly?: boolean;
  hidePrices?: boolean;
  siteScoped?: boolean;
  summary: string;
  forbiddenSummary?: string;
}

export interface SpecItem {
  code: string;
  module: ModuleNumber;
  title: string;
  rolesText: string;
  stage: SpecStage;
  priority: SpecPriority;
  requirement?: string;
  logic?: string;
  acceptance?: string;
}

export interface NfrItem {
  code: string;
  category: string;
  title: string;
  requirement: string;
  verification: string;
  owner: string;
}

export interface SpecProgressRecord {
  code: string;
  status: SpecImplStatus;
  notes: string;
  verifiedBy?: string;
  updatedAt: string;
}

export interface MenuSubItem {
  label: string;
  refs: string;
  badge?: number;
  filters?: string[];
  targetTab?: string;
}

export interface MenuRootItem {
  label: string;
  icon: string;
  badge?: number;
  refs: string | number;
  targetTab?: string;
  children: MenuSubItem[];
}

export type MenuEntry = string | MenuRootItem;

export interface ErpTaskProgressOverride {
  scheduleId: string;
  siteId: string;
  taskUid: number;
  taskWbs: string;
  taskName: string;
  percentComplete: number;
  note?: string;
  updatedBy: string;
  updatedRole: RoleId;
  updatedAt: string;
}

export interface ErpCompanyProfile {
  legalName: string;
  eik: string;
  vatRegistered: boolean;
  vatNumber: string;
  molName: string;
  registeredAddress: string;
  bankName: string;
  iban: string;
  bic: string;
  baseCurrency: 'EUR';
  email: string;
  phone: string;
}

export interface ErpTaxRegimeConfig {
  id: InvoiceVatRegime;
  label: string;
  shortLabel: string;
  accountingCode: string;
  vatRatePct: number;
  active: boolean;
  selfAssessProtocol117?: boolean;
  customsVatPct?: number;
  customsDutyPct?: number;
  isExemptNoVat?: boolean;
}

export interface ErpNumberingPrefixes {
  site: string;
  warehouse: string;
  request: string;
  order: string;
  delivery: string;
  invoice: string;
  act19: string;
  supplier: string;
  subcontractor: string;
  dma: string;
}

export interface GlobalSettings {
  companyName: string;
  companyProfile?: ErpCompanyProfile;
  taxRegimes?: ErpTaxRegimeConfig[];
  defaultPaymentTermsDays?: number;
  defaultInvoicePriceMode?: InvoicePriceMode;
  accountingCsvDelimiter?: ';' | ',';
  numberingPrefixes?: ErpNumberingPrefixes;
  requirePhysicalOriginalBeforeBankPay?: boolean;
  autoHoldPaymentOnActiveClaim?: boolean;
  mode: SystemMode;
  defaultLimitMode: 'soft' | 'hard';
  kssWarnThresholdPct: number;
  kssBlockThresholdPct: number;
  fuelModuleEnabled: boolean;
  concreteTripleVerifyEnabled: boolean;
  cashPurchaseLimitEur?: number;
  orderOfferRequiredThresholdEur?: number;
  dmaSingleRepairMaxPct?: number;
  dmaTotalRepairMaxPct?: number;
  threeWayToleranceEur?: number;
  radarHorizonDays?: number;
  aiOcrEnabled?: boolean;
  bufferModuleEnabled?: boolean;
  anprCamerasEnabled?: boolean;
  gpsTransferMode?: 'soft' | 'hard';
  closedPeriodUntil?: string;
  antiSplitThresholdEur?: number;
  antiSplitWindowHours?: number;
  priceJumpAlarmPct?: number;
  bankFileDeadlineHour?: string;
  originMissingAlarmDays?: number;
  roleMatrixOverrides?: Partial<Record<RoleId, string>>;
  savedLevelBreakdowns?: Record<
    string,
    Array<{ level: string; m2: number; concreteM3: number; rebarT: number }>
  >;
  savedDocumentDrafts?: Record<string, unknown>;
  scheduleTaskProgress?: Record<string, ErpTaskProgressOverride>;
  schemaVersion?: number;
  demoEpoch: number;
  lastUpdatedAt: string;
  lastUpdatedBy: string;
}

export type EmploymentStatus = 'active' | 'leave' | 'left' | 'inactive';

export type IncotermsCode =
  | 'DDP Обект'
  | 'EXW Склад доставчик'
  | 'FCA База'
  | string;

export interface ErpUser {
  id: string;
  name: string;
  jobTitle?: string;
  email: string;
  phone?: string;
  role: RoleId;
  department: string;
  primarySiteId?: string;
  chipId: string;
  chipFreq: '13.56 MHz' | '125 kHz';
  deviceType: string;
  tabletSerial?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  pinCode?: string;
  assignedSiteIds?: string[];
  assignedDmaIds?: string[];
  emergencyContact?: string;
  employmentStatus?: EmploymentStatus;
  productGroups?: string[];
  deputyUserId?: string;
  deputyName?: string;
  deputyValidUntil?: string;
  subcontractorId?: string;
  active: boolean;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpSiteLevel {
  code: string;
  name: string;
  elevationM: number;
  elevationLabel: string;
  section: 'Обща' | 'Секция А' | 'Секция Б' | 'Секция А + Б';
  rzpSqm: number;
  wallsSqm: number;
  screedSqm: number;
  facadeSqm: number;
  isVip?: boolean;
}

export interface ErpSite {
  id: string;
  code: string;
  name: string;
  abbr: string;
  location: string;
  address: string;
  lat: number;
  lng: number;
  mapX: number;
  mapY: number;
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
  committedEur: number;
  spentEur: number;
  progressPct: number;
  status: 'ok' | 'warn' | 'risk';
  statusText: string;
  warehouseId: string;
  limitMode: 'soft' | 'hard';
  rzpSqm?: number;
  levels?: ErpSiteLevel[];
  constructionStage?: string;
  permitNumber?: string;
  buildingPermitNo?: string;
  buildingPermitDate?: string;
  constructionCategory?: string;
  undergroundLevels?: number;
  aboveGroundLevels?: number;
  rampWorkingHours?: string;
  notes?: string;
  geofenceRadiusM?: number;
  wasteContainerInvoiceCount?: number;
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
  createdAt: string;
}

export interface ErpWarehouse {
  id: string;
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
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpBrigade {
  id: string;
  name: string;
  leaderName: string;
  specialty: string;
  siteId: string;
  chipId: string;
  chipFreq: '13.56 MHz' | '125 kHz';
  photoBadgeInitials: string;
  photoUrl?: string;
  photoStoragePath?: string;
  pinCode?: string;
  /** Часова ставка на собствен труд (EUR / човекочас) */
  hourlyRateEur?: number;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export type MaterialCategory =
  | 'materials'
  | 'fasteners'
  | 'cables'
  | 'concrete'
  | 'rebar'
  | 'dma_item'
  | 'formwork';

export interface ErpMaterial {
  id: string;
  code: string;
  name: string;
  itemKind?: 'material' | 'dma';
  category: MaterialCategory;
  productGroup?: string;
  unit: string;
  secondaryUnit?: string;
  packagingLabel?: string;
  conversionFactor?: number;
  consumptionNormPerM2?: number;
  unitPriceEur: number;
  buyerUserId?: string;
  buyerRoleOwner: string;
  approvedBrands?: string[];
  hardModeDefault?: boolean;
  allowedBracPct?: number;
  minStockAlert: number;
  supplierMappings: string[];
  isRollOrPallet?: boolean;
  /** Баркод / инвентарен номер (напр. номер на машина от началната наличност) */
  barcode?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpInventoryBalance {
  /** Composite key: `${warehouseId}__${materialId}` */
  id: string;
  warehouseId: string;
  materialId: string;
  qty: number;
  reservedQty: number;
  unit: string;
  lastMovementAt: string;
  /** Среднопретеглена складова цена (EUR / основна мярка) */
  avgUnitCostEur?: number;
  /** Обща проследима стойност на наличността (EUR) */
  totalValueEur?: number;
  recordOrigin?: RecordOrigin;
}

export type StockMovementType =
  | 'receipt'
  | 'issue'
  | 'transfer_out'
  | 'transfer_in'
  | 'return_buffer'
  | 'return_supplier'
  | 'scrap'
  | 'storno'
  | 'inventory_adjustment';

export interface ErpStockMovement {
  id: string;
  type: StockMovementType;
  materialId: string;
  warehouseId: string;
  targetWarehouseId?: string;
  siteId?: string;
  brigadeId?: string;
  deliveryId?: string;
  orderId?: string;
  qtyDelta: number;
  balanceAfter: number;
  unit: string;
  unitCostEur: number;
  totalCostEur: number;
  kssLimitId?: string;
  referenceDoc?: string;
  reason: string;
  actorName: string;
  actorRole: RoleId;
  negativeOverride?: boolean;
  reversedMovementId?: string;
  softOverrideReason?: string;
  stornoStatus?: 'pending_approval' | 'approved' | 'rejected';
  stornoApprovedBy?: string;
  stornoApprovedAt?: string;
  recipientPhotoShown?: boolean;
  pinVerified?: boolean;
  openRollPhotoName?: string;
  isPartialRoll?: boolean;
  recordOrigin?: RecordOrigin;
  /** Реален момент на въвеждане на строежа (client clock, пази се при офлайн опашка) */
  clientCapturedAt?: string;
  /** Сървърно време на запис/синхронизация във Firestore (serverTimestamp) */
  syncedAt?: string;
  createdAt: string;
}

export interface DmaServiceEntry {
  id: string;
  date: string;
  description: string;
  costEur: number;
  hoursWorked?: number;
  performedBy: string;
}

export interface ErpDmaAsset {
  id: string;
  inventoryNo: string;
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
  siteName?: string;
  equipmentCategory?: string;
  unit?: string;
  expectedQty?: number;
  brigadeId?: string;
  responsiblePerson: string;
  status: 'in_use' | 'free' | 'service' | 'damaged';
  qrCode: string;
  nfcId: string;
  hasGpsTracker: boolean;
  gpsUnitId?: string;
  hoursWorked: number;
  utilizationPct: number;
  nextServiceDate: string;
  serviceHistory: DmaServiceEntry[];
  movementHistory: Array<{
    date: string;
    from: string;
    to: string;
    actor: string;
    note: string;
  }>;
  /** Вътрешна дневна ставка за наем на собствен кофраж / ДМА към обект (EUR / ден) */
  dailyInternalRateEur?: number;
  /** Вътрешна часова ставка (моточас) на собствена техника (EUR / час) */
  hourlyInternalRateEur?: number;
  /** Дата, от която активът е разпределен на текущия обект */
  siteAssignedSince?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpSupplier {
  id: string;
  code?: string;
  name: string;
  eik: string;
  vatRegistered?: boolean;
  vatNumber?: string;
  molName?: string;
  registeredAddress?: string;
  warehouseAddress?: string;
  bankName?: string;
  iban?: string;
  bic?: string;
  creditLimitEur?: number;
  incoterms?: string;
  category: string;
  rating: number;
  paymentTermsDays: number;
  retroBonusPct: number;
  contactName: string;
  phone: string;
  email: string;
  logisticsContactName?: string;
  logisticsPhone?: string;
  accountingContactName?: string;
  accountingPhone?: string;
  accountingEmail?: string;
  notes?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpOfferLineItem {
  lineId: string;
  rawDescription?: string;
  materialId?: string;
  materialCode?: string;
  materialName: string;
  unit: string;
  quantity: number;
  offeredUnitPriceEur: number;
  activePriceEur: number;
  activePriceSource: string;
  varianceEurPerUnit: number;
  variancePct: number;
  lineOfferedTotalEur: number;
  lineActiveTotalEur: number;
  lineSavingsEur: number;
  matchConfidence?: number;
  note?: string;
}

export interface ErpOffer {
  id: string;
  code: string;
  title?: string;
  supplierId: string;
  siteId?: string;
  /** Едноредови полета за обратна съвместимост (при многоредова оферта се попълват от items[0]) */
  materialId: string;
  unitPriceEur: number;
  /** Многоредови позиции с AI съпоставка спрямо действащата ценова листа */
  items?: ErpOfferLineItem[];
  totalOfferedEur?: number;
  totalActiveBaselineEur?: number;
  netSavingsEur?: number;
  netSavingsPct?: number;
  deliveryDays?: number;
  paymentTerms?: string;
  incoterms?: string;
  contactPerson?: string;
  notes?: string;
  aiParsedSummary?: string;
  validUntil: string;
  isClosedOffer: boolean;
  isFramework: boolean;
  openingDeadline?: string;
  attachmentName?: string;
  attachmentUrl?: string;
  attachmentStoragePath?: string;
  status: 'active' | 'closed' | 'selected';
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpContractFrameworkItem {
  materialId: string;
  materialCode?: string;
  materialName?: string;
  unit?: string;
  unitPriceEur: number;
  minQty?: number;
  quantity?: number;
  activeCatalogPriceEur?: number;
  note?: string;
}

export interface ErpContractAttachment {
  name: string;
  kind: 'signed_contract' | 'annex' | 'spec' | 'offer';
  uploadedAt: string;
  uploadedBy?: string;
  url?: string;
  storagePath?: string;
}

export interface ErpContract {
  id: string;
  code: string;
  kind: 'supplier_framework' | 'subcontractor_act19' | 'vip_annex';
  title: string;
  partnerId: string;
  partnerName: string;
  siteId: string;
  totalValueEur: number;
  advancePaidEur: number;
  advanceRecoveredEur: number;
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
  signedScanUploadedAt?: string;
  signedScanUploadedBy?: string;
  attachments?: ErpContractAttachment[];
  notes?: string;
  items?: ErpContractFrameworkItem[];
  startDate: string;
  endDate: string;
  zudActs: {
    act7?: boolean;
    act12?: boolean;
    act14?: boolean;
    act15?: boolean;
  };
  status: 'active' | 'negotiation' | 'completed';
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export type DocumentLineStatus =
  | 'ok'
  | 'soft_warning'
  | 'blocked_hard_pending_okd'
  | 'claim_flagged';

export type ClaimDiscrepancyType =
  | 'shortage'
  | 'damaged_packaging'
  | 'defective_material'
  | 'price_variance';

export type ScrapCause = 'technological' | 'storage_damage' | 'brigade_fault';

export type TransferSubMode =
  | 'internal_transfer'
  | 'return_buffer'
  | 'return_supplier';

export interface DocumentLineItem {
  lineId: string;
  materialId: string;
  code: string;
  materialName: string;
  unit: string;
  qtyRequested?: number;
  qtyOrdered?: number;
  qtyReceived?: number;
  qtyIssued?: number;
  qtyDelivered?: number;
  qtyClaimed?: number;
  discrepancyType?: ClaimDiscrepancyType;
  isPartialRoll?: boolean;
  openRollPhotoName?: string;
  unitPriceEur: number;
  lineTotalEur: number;
  buyerGroup?: string;
  stageId?: string;
  wbsCode?: string;
  levelCode?: string;
  lineStatus: DocumentLineStatus;
  reason?: string;
  note?: string;
  claimId?: string;
  /** Складова резервация по реда на заявката */
  reservedWarehouseId?: string;
  reservedQty?: number;
}

export type RequestStatus =
  | 'draft'
  | 'new'
  | 'consolidated'
  | 'ordered'
  | 'partially_delivered'
  | 'delivered'
  | 'cancelled';

export interface ErpRequest {
  id: string;
  code: string;
  siteId: string;
  brigadeId: string;
  requestedBy: string;
  /** Едноредови полета за 100% обратна съвместимост (при многоредова заявка се попълват от items[0]) */
  materialId: string;
  quantity: number;
  unit: string;
  /** Многоредова структура (Фаза 3) */
  items?: DocumentLineItem[];
  buyerGroups?: string[];
  levelCode?: string;
  stageId?: string;
  totalEstimatedEur?: number;
  neededDate: string;
  comment: string;
  attachmentName?: string;
  buyerGroup: string;
  status: RequestStatus;
  orderIds: string[];
  consolidatedParentId?: string;
  /** Склад, в който е направена складова резервация по заявката (напр. WH-CS) */
  reservedWarehouseId?: string;
  /** Общо резервирано количество (едноредова заявка или сбор по редовете) */
  reservedQty?: number;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpIssueDocument {
  id: string;
  code: string;
  siteId: string;
  warehouseId: string;
  brigadeId: string;
  subcontractorId?: string;
  vipPropertyUnit?: string;
  levelCode?: string;
  stageId?: string;
  reason: string;
  items: DocumentLineItem[];
  movementIds: string[];
  totalCostEur: number;
  status: 'draft' | 'issued' | 'partially_blocked_okd';
  issuedBy: string;
  pinVerified?: boolean;
  signatureCaptured?: boolean;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface OrderItem {
  materialId: string;
  materialName: string;
  unit: string;
  qtyOrdered: number;
  qtyDelivered: number;
  unitPriceEur: number;
  /** Разпределение на поръчаното количество по обекти (за поет ангажимент) */
  siteQty?: Record<string, number>;
}

export type OrderStatus =
  | 'draft'
  | 'sent'
  | 'partially_delivered'
  | 'delivered'
  | 'matched';

export interface ErpOrder {
  id: string;
  code: string;
  siteId: string;
  siteIds?: string[];
  supplierId: string;
  offerId?: string;
  contractId?: string;
  buyerName: string;
  requestIds: string[];
  items: OrderItem[];
  totalAmountEur: number;
  cashPurchase: boolean;
  cashDocCode?: string;
  status: OrderStatus;
  /** Начислен ли е поетият ангажимент (committedEur / committedQty). Черновите не начисляват. */
  commitmentBooked?: boolean;
  confirmedAt?: string;
  confirmedBy?: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpRampAttachment {
  name: string;
  url: string;
  kind: 'goods' | 'invoice';
  isPdf?: boolean;
}

export interface ErpDelivery {
  id: string;
  code: string;
  kind:
    | 'order_receipt'
    | 'without_order'
    | 'internal_transfer'
    | 'supplier_return'
    | 'packaging_deposit'
    | 'scrap_removal'
    | 'waste_container';
  orderId?: string;
  requestId?: string;
  supplierId?: string;
  fromWarehouseId?: string;
  toWarehouseId: string;
  siteId?: string;
  materialId: string;
  qtyExpected: number;
  qtyReceived: number;
  unit: string;
  /** Многоредова структура на доставка / трансфер / офис заприхождаване */
  items?: DocumentLineItem[];
  movementIds?: string[];
  transferSubMode?: TransferSubMode;
  reason?: string;
  levelCode?: string;
  stageId?: string;
  invoiceNumber?: string;
  totalAmountEur?: number;
  claimIds?: string[];
  /** Опростено наедро описание от таблета на Домакина (напр. „6 палета, 2 ролки“) */
  coarseSummary?: string;
  rampSubmittedBy?: string;
  batchNo: string;
  certificateAttached: boolean;
  certificateName?: string;
  hasDamage: boolean;
  damageNotes?: string;
  photoNames: string[];
  rampAttachments?: ErpRampAttachment[];
  claimId?: string;
  anprPlate?: string;
  videoVerified?: boolean;
  gpsVerified?: boolean;
  clockOfflineAt: string;
  clockServerAt: string;
  clockDriftMinutes?: number;
  clockTamperFlag?: boolean;
  blindCountApplied?: boolean;
  softOneTapUsed?: boolean;
  unorderedFlag?: boolean;
  offlineQueued?: boolean;
  targetBuilding?: string;
  targetBrigadeId?: string;
  confirmedAt?: string;
  packagingQty?: number;
  packagingType?: 'pallet' | 'cable_drum';
  depositEur?: number;
  receivedByName?: string;
  status: 'draft_ramp' | 'pending_office' | 'in_transit' | 'confirmed' | 'claim_hold' | 'storno';
  receiptPhase?: 'phase1_operational' | 'phase2_original';
  physicalOriginalReceived?: boolean;
  createdBy: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  recordOrigin?: RecordOrigin;
}

export type InvoiceApprovalStatus = 'unapproved' | 'approved' | 'urgent_approved' | 'rejected';

export type InvoiceDocType = '01_invoice' | '02_debit_note' | '03_credit_note';

export type InvoicePriceMode = 'excl_vat' | 'incl_vat';

export type InvoiceVatRegime =
  | '20_standard'
  | '9_reduced'
  | '0_art163a_reverse'
  | '0_eu_vop'
  | '0_third_country_import'
  | 'exempt_no_vat'
  | string;

export interface ErpInvoice {
  id: string;
  number: string;
  accountingSeqNo?: string;
  docType?: InvoiceDocType;
  priceMode?: InvoicePriceMode;
  vatRegime?: InvoiceVatRegime;
  vatRate?: number;
  /** Информативно митническо ДДС по ЕАД при внос от трети страни (EUR) */
  customsVatAmountEur?: number;
  /** Информативно мито/такси по ЕАД при внос от трети страни (EUR) */
  customsDutyAmountEur?: number;
  /** Информативно самоначислено ДДС по Протокол чл. 117 ЗДДС при ВОП (EUR) */
  selfAssessedVat117Eur?: number;
  /** Данъчна основа без ДДС (EUR) — база за заприхождаване, КСС и Тройна сверка */
  netAmount?: number;
  /** Начислено ДДС (EUR) */
  vatAmount?: number;
  /** Общо за плащане с ДДС (EUR) — база за Банков файл / SEPA и задължения */
  grossAmount?: number;
  /** Дата на данъчно събитие (YYYY-MM-DD) */
  taxEventDate?: string;
  /** Падеж на плащане (YYYY-MM-DD) */
  dueDate?: string;
  supplierId: string;
  orderId?: string;
  deliveryId?: string;
  siteAllocations: Array<{ siteId: string; amountEur: number; pct: number }>;
  totalAmountEur: number;
  aiExtracted: boolean;
  aiConfidencePct: number;
  threeWayMatch: {
    status: 'matched' | 'mismatch_hold' | 'pending_review';
    orderQty: number;
    receiptQty: number;
    invoiceQty: number;
    orderAmountEur: number;
    invoiceAmountEur: number;
    varianceEur: number;
    notes: string;
  };
  paymentStatus: 'pending' | 'blocked_claim' | 'urgent' | 'partially_paid' | 'paid_bank';
  /** Общо платено по фактурата (EUR с ДДС) */
  paidAmountEur?: number;
  /** Остатък за плащане (EUR с ДДС) */
  remainingAmountEur?: number;
  /** История на плащанията (частични и пълни) */
  paymentHistory?: Array<{
    id: string;
    date: string;
    amountEur: number;
    bankRef: string;
    cashPayment?: boolean;
    actorName: string;
  }>;
  /** Статус на одобрение за плащане (ТЗ v7.2 т. 2.12 / т. 10.15) */
  approvalStatus?: InvoiceApprovalStatus;
  approvedBy?: string;
  approvedByRole?: RoleId;
  approvedAt?: string;
  approvalComment?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectedReason?: string;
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
  /** Категория общостроителен разход (директна фактура към обекта, без склад) */
  overheadCategory?: 'security' | 'temp_utilities' | 'crane_rental' | 'site_admin' | 'other';
  bankBatchRef?: string;
  issuedAt: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpClaim {
  id: string;
  code: string;
  kind: 'supplier_claim' | 'brigade_damage' | 'unforeseen_smr' | 'storno';
  subMode?: 'claim' | 'scrap';
  scrapCause?: ScrapCause;
  siteId: string;
  levelLabel?: string;
  warehouseId?: string;
  supplierId?: string;
  deliveryId?: string;
  orderId?: string;
  invoiceId?: string;
  subcontractorId?: string;
  brigadeId?: string;
  materialId?: string;
  qty?: number;
  items?: DocumentLineItem[];
  movementIds?: string[];
  amountEur: number;
  reason: string;
  photoAttachmentName?: string;
  photoNames?: string[];
  photoUrls?: string[];
  photoStoragePaths?: string[];
  holdPayment: boolean;
  /** Прихващане (щета/неустойка), което да се удържи от следващ Акт 19 на подизпълнителя */
  deductFromAct19?: boolean;
  /** Акт 19, в който прихващането вече е удържано (блокира повторно удържане) */
  deductedInAct19Id?: string;
  stopSignalEmailSent?: boolean;
  stopSignalRef?: string;
  deadlineDate?: string;
  assignedBuyerName?: string;
  resolutionType?: 'replacement' | 'credit_note' | 'deduction';
  resolutionDocCode?: string;
  status: 'pending' | 'approved' | 'rejected' | 'resolved';
  createdBy?: string;
  createdByRole?: RoleId;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  rejectedReason?: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpConcreteBatch {
  id: string;
  batchCode: string;
  siteId: string;
  levelLabel: string;
  grade: string;
  volumeM3: number;
  supplierId: string;
  orderId?: string;
  truckPlate: string;
  pumpTruckPlate?: string;
  deliveryNoteNo?: string;
  slumpClass?: string;
  temperatureC?: number;
  attachmentName?: string;
  notes?: string;
  tripleVerify: {
    ptoPlannedM3: number;
    sitePumpM3: number;
    okdVerified: boolean;
  };
  sample7Day?: {
    testedAt: string;
    targetMpa: number;
    actualMpa: number;
    passed: boolean;
  };
  sample28Day?: {
    testedAt: string;
    targetMpa: number;
    actualMpa: number;
    passed: boolean;
  };
  deliveredAt: string;
  status: 'awaiting_sample' | 'in_lab' | 'verified' | 'risk';
  recordOrigin?: RecordOrigin;
}

export interface ErpRebarScrapRecord {
  id: string;
  code: string;
  kind: 'rebar_balance' | 'scrap_protocol' | 'waste_container';
  siteId: string;
  specLabel: string;
  designTons: number;
  deliveredTons: number;
  installedTons: number;
  scrapTons: number;
  weighbridgeTicketNo?: string;
  photoNames: string[];
  gpsTracked: boolean;
  plateNumber?: string;
  status: 'confirmed' | 'pending_protocol' | 'in_transit';
  createdAt: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpSubcontractor {
  id: string;
  code?: string;
  name: string;
  eik: string;
  vatRegistered?: boolean;
  vatNumber?: string;
  molName?: string;
  registeredAddress?: string;
  bankName?: string;
  iban?: string;
  bic?: string;
  specialty: string;
  ksbRegistrationNo?: string;
  ksbValidUntil?: string;
  retentionPct?: number;
  workersCount?: number;
  siteIds: string[];
  contactPerson: string;
  phone: string;
  email?: string;
  notes?: string;
  chipCardsCount: number;
  materialsIssuedEur: number;
  totalActedEur: number;
  retentionHeldEur: number;
  photoUrl?: string;
  photoStoragePath?: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpAct19LineItem {
  lineId: string;
  description: string;
  unit: string;
  qty: number;
  unitPriceEur: number;
  totalEur: number;
}

export interface ErpAct19 {
  id: string;
  code: string;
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
  retentionAmountEur: number;
  netPayableEur: number;
  contractRemainingBeforeEur: number;
  exceedsContractLimit: boolean;
  stageCompletedNonBlocking: boolean;
  zudReady: boolean;
  rzpUnitPct?: number;
  sqmActed?: number;
  stageRzpTotalSqm?: number;
  importedFromExcel?: boolean;
  /** Призната себестойност на СМР в обекта при одобрение (бруто − удържани материали) */
  costBookedEur?: number;
  /** Освободена гаранционна удръжка (EUR) */
  retentionReleasedEur?: number;
  retentionReleasedAt?: string;
  retentionReleaseRef?: string;
  /** Прихванати щети / неустойки (backcharges), приспаднати от нетото за плащане */
  backchargesDeductedEur?: number;
  deductedClaimIds?: string[];
  /** Банкова референция и дата на плащане на Акт 19 */
  bankBatchRef?: string;
  paidAt?: string;
  status: 'checking' | 'for_approval' | 'approved' | 'rejected' | 'paid';
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectedReason?: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  createdAt: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpVipBlockedMaterial {
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: string;
  kssReduceQty: number;
  unitPriceEur: number;
}

export interface ErpVipReplacementItem {
  description: string;
  materialId?: string;
  qty: number;
  unit: string;
  unitPriceEur: number;
  totalEur: number;
}

export interface ErpVipChange {
  id: string;
  code: string;
  siteId: string;
  propertyUnit: string;
  levelLabel?: string;
  clientName: string;
  contractId?: string;
  standardMaterialBlockedId?: string;
  blockedMaterials?: ErpVipBlockedMaterial[];
  replacementItems?: ErpVipReplacementItem[];
  kssReducedQty?: number;
  kssReducedApplied?: boolean;
  requestedChange: string;
  costDeltaEur: number;
  annexFileName?: string;
  annexUrl?: string;
  annexStoragePath?: string;
  owner: string;
  status: 'for_approval' | 'for_offer' | 'approved' | 'rejected' | 'completed';
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectedReason?: string;
  createdAt: string;
  recordOrigin?: RecordOrigin;
}

export type KssMappingKind =
  | 'direct_sku'
  | 'unit_conversion'
  | 'bom_recipe'
  | 'service_smr';

export type KssLineMappingStatus = 'mapped' | 'service_smr' | 'unmapped';

export type ScheduleUnlockPhase =
  | 'completed_unlocked'
  | 'active_unlocked'
  | 'upcoming_14d_unlocked'
  | 'future_locked';

export interface ErpKssMappingRule {
  id: string;
  /** Сурово проектантско описание или ключов шаблон */
  rawPattern: string;
  /** Допълнителни алиаси / правописни варианти (напр. „Пдложен“, „асасньорна“) */
  aliases?: string[];
  sourceUnit: string;
  mappingKind: KssMappingKind;
  /** Целеви SKU код в ERP (напр. BET-C1215, ARM-B500-F12); undefined при service_smr */
  targetSkuCode?: string;
  /** Целеви materialId в ERP (напр. MAT-17); резолва се и по targetSkuCode */
  targetMaterialId?: string;
  /** Базова мерна единица в ERP (напр. т, торба, бр., м³) */
  targetUnit?: string;
  /** Коефициент за конверсия / BOM норма (напр. 0.001 за кг->т, 0.55 за м²->торби MP75) */
  conversionFactor: number;
  /** Базова ед. цена в EUR за service_smr без складово изписване */
  serviceUnitPriceEur?: number;
  notes?: string;
  createdAt?: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpKssRevision {
  id: string;
  siteId: string;
  version: number;
  label: string;
  isBaseline: boolean;
  sourceFileName?: string;
  totalLines: number;
  mappedCount: number;
  serviceSmrCount: number;
  unmappedCount: number;
  totalBudgetEur: number;
  /** Строго групирани количества по мерна единица (НИКОГА смесена сума м³ + м² + кг) */
  totalsByUnit: Record<string, number>;
  createdBy: string;
  createdAt: string;
  notes?: string;
  syncedAt?: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpKssLimit {
  id: string;
  siteId: string;
  stageId?: string;
  wbsCode?: string;
  levelCode?: string;
  levelLabel?: string;
  discipline?: string;
  materialId: string;
  skuCode?: string;
  kssCode: string;
  categoryName: string;
  rawDescription?: string;
  rawUnit?: string;
  rawQty?: number;
  conversionFactor?: number;
  /** % технологичен брак (напр. 4 за 4%) */
  wastePct?: number;
  /** Лимит с включен % технологичен брак в базова ед. на ERP */
  limitQtyWithWaste?: number;
  mappingStatus?: KssLineMappingStatus;
  mappingRuleId?: string;
  mappingKind?: KssMappingKind;
  estimatedBudgetEur?: number;
  /** Разпределение на количествата по кодове на нива (Nivo_Razbivka) */
  levelDistribution?: Record<string, number>;
  kssVersion?: number;
  baselineLimitQty?: number;
  baselineBudgetEur?: number;
  unlockPhase?: ScheduleUnlockPhase;
  unit: string;
  limitQty: number;
  unlockedQty: number;
  consumedQty: number;
  committedQty: number;
  plannedPriceEur: number;
  actualCostEur: number;
  limitMode: 'soft' | 'hard';
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpScheduleStage {
  id: string;
  code: string;
  wbsCode?: string;
  siteId: string;
  name: string;
  normalizedName?: string;
  levelCode?: string;
  elevationM?: number;
  elevationLabel?: string;
  isSummary?: boolean;
  outlineLevel?: number;
  durationDays?: number;
  unlockPhase?: ScheduleUnlockPhase;
  orderIndex: number;
  plannedStart: string;
  plannedEnd: string;
  forecastEnd: string;
  actualEnd?: string;
  delayDays: number;
  delayReason?: string;
  progressPct?: number;
  unlockPct: number;
  linkedMaterialIds: string[];
  formworkAssetId?: string;
  formworkReleaseDate?: string;
  nextSiteId?: string;
  status: 'on_track' | 'watch' | 'risk' | 'completed';
  recordOrigin?: RecordOrigin;
}

export interface GpsEventItem {
  time: string;
  title: string;
  detail: string;
  duration?: string;
  isStop?: boolean;
}

export interface GpsStopMarker {
  x: number;
  y: number;
  n: string;
  time: string;
  name: string;
  duration: string;
  detail: string;
  reason?: string;
}

export interface ErpGpsUnit {
  id: string;
  plateOrCode: string;
  kind: string;
  driver: string;
  siteId: string;
  siteName: string;
  fromLabel: string;
  toLabel: string;
  state: string;
  stateType: 'moving' | 'stop';
  speedKmh: number;
  distanceKm: string;
  etaLabel: string;
  lastSignal: string;
  loadSummary: string;
  mapX: number;
  mapY: number;
  icon: string;
  routeLabel: string;
  plannedRoutePath: string;
  actualRoutePath: string;
  geofenceStatus: string;
  deviationAlert?: string;
  startedAt: string;
  date: string;
  linkedDmaId?: string;
  events: GpsEventItem[];
  stops: GpsStopMarker[];
  recordOrigin?: RecordOrigin;
}

export type AnprDirectionZone =
  | 'entry'
  | 'exit'
  | 'unloading_ramp'
  | 'Вход'
  | 'Изход'
  | 'Рампа за разтоварване'
  | string;

export type AnprEventType =
  | 'regular_delivery'
  | 'outbound_transport'
  | 'transport_exit'
  | 'unloading_no_doc'
  | 'cargo_mismatch'
  | 'load_mismatch'
  | 'after_hours_entry'
  | 'anpr_plate'
  | string;

export type CameraMismatchType =
  | 'no_document'
  | 'quantity_mismatch'
  | 'material_mismatch'
  | 'after_hours'
  | 'none';

export interface ErpCameraEvent {
  id: string;
  eventTitle: string;
  gate: string;
  directionZone?: AnprDirectionZone;
  eventType?: AnprEventType;
  plate: string;
  knownVehicleOwner?: string;
  siteId: string;
  warehouseId?: string;
  orderId?: string;
  hasDocument?: boolean;
  recognizedLoad: string;
  deliveryId?: string;
  mismatchType?: CameraMismatchType;
  expectedSummary?: string;
  detectedSummary?: string;
  deviationSummary?: string;
  photoName?: string;
  photoDataUrl?: string;
  notes?: string;
  escalatedAlarmId?: string;
  confidencePct: number;
  timestamp: string;
  status: 'matched' | 'awaiting_video' | 'mismatch';
  recordOrigin?: RecordOrigin;
}

export type InspectionItemResult = 'ok' | 'violation' | 'na';

export type PrescriptionStatus = 'open' | 'in_progress' | 'resolved';

export interface ErpInspectionItem {
  id?: string;
  itemId?: string;
  sectionCode?: string;
  sectionTitle?: string;
  section?: string;
  label: string;
  result?: InspectionItemResult;
  checkState?: InspectionItemResult;
  materialId?: string;
  inventoryCode?: string;
  machineCategory?: string;
  unit?: string;
  expectedQty?: number;
  countedQty?: number;
  machineCondition?: 'ok' | 'damaged' | 'in_repair' | 'missing';
  serviceLocation?: string;
  repairVerificationStatus?: 'unverified' | 'verified' | 'disputed';
  repairVerificationNote?: string;
  round1Qty?: number;
  round2Qty?: number;
  recountRound?: number;
  recountedAt?: string;
  recountedBy?: string;
  photos?: Array<{
    id: string;
    url: string;
    storagePath?: string;
    name?: string;
    uploadedAt: string;
    round?: number;
  }>;
  passed: boolean;
  severity?: 'critical' | 'medium';
  note?: string;
  photoName?: string;
  photoDataUrl?: string;
  responsibleUserId?: string;
  responsibleName?: string;
  responsiblePhone?: string;
  dueDate?: string;
  deadline?: string;
  deadlineDate?: string;
  prescriptionStatus?: PrescriptionStatus;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
  resolutionPhotoName?: string;
  resolutionPhotoDataUrl?: string;
  resolvedPhotoDataUrl?: string;
}

export interface ErpInspection {
  id: string;
  code: string;
  kind: 'okd_inspection' | 'abc_inventory' | 'surprise_audit' | 'machine_inventory';
  siteId: string;
  siteName?: string;
  levelLabel?: string;
  warehouseId?: string;
  abcClass?: 'A' | 'B' | 'C';
  inspectorName: string;
  scorePct: number;
  riskPct?: number;
  findingsCount: number;
  items: ErpInspectionItem[];
  status: 'open' | 'completed' | 'discrepancy_found' | 'draft' | 'recount';
  recountRound?: number;
  completedAt?: string;
  completedBy?: string;
  createdAt: string;
  archived?: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpDrawingRevision {
  id: string;
  code: string;
  siteId: string;
  discipline: string;
  levelLabel?: string;
  revision: string;
  title: string;
  changeReason?: string;
  fileName?: string;
  fileUrl?: string;
  fileStoragePath?: string;
  uploadedBy: string;
  uploadedAt: string;
  isCurrent: boolean;
  recordOrigin?: RecordOrigin;
}

export interface ErpNotification {
  id: string;
  icon: 'alert' | 'clock' | 'doc' | 'box' | 'check' | 'pin';
  tone: 'amber' | 'red' | 'blue';
  title: string;
  desc: string;
  timeLabel: string;
  module: ModuleNumber;
  siteId?: string;
  entityType?: string;
  entityId?: string;
  severity?: 'critical' | 'high' | 'medium';
  ownerName?: string;
  ownerRole?: RoleId;
  deadlineAt?: string;
  escalated?: boolean;
  resolved?: boolean;
  resolvedBy?: string;
  resolutionNote?: string;
  resolvedAt?: string;
  read: boolean;
  createdAt: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpAuditLogEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorName: string;
  actorRole: RoleId;
  effectiveRole: RoleId;
  action: string;
  module: ModuleNumber;
  entityType: string;
  entityId: string;
  entityLabel: string;
  siteId?: string;
  beforeSummary: string;
  afterSummary: string;
  reason?: string;
  priceJumpPct?: number;
  flagAnomaly?: boolean;
  /** Момент на възникване на събитието на клиентското устройство */
  clientCapturedAt?: string;
  /** Сървърно време на запис във Firestore (serverTimestamp) */
  syncedAt?: string;
  /** Одитна следа за AI асистирано разчитане (потвърдено от оператор) */
  aiAssisted?: boolean;
  aiModel?: string;
  aiConfidencePct?: number;
  recordOrigin?: RecordOrigin;
}

export interface ErpBankBatchRow {
  id: string;
  txDate?: string;
  bankRef: string;
  counterparty: string;
  iban: string;
  amountEur: number;
  reasonText: string;
  aiConfidencePct: number;
  matchedInvoiceIds: string[];
  allocationType: 'exact' | 'group' | 'partial' | 'unmatched';
  alarmType?:
    | 'no_invoice'
    | 'missing_original'
    | 'amount_mismatch'
    | 'blocked_claim'
    | 'unapproved_paid'
    | 'double_payment'
    | 'UNAPPROVED_PAYMENT_DETECTED';
  alarmMessage?: string;
  requiresManualReview?: boolean;
  heldForOkd?: boolean;
  confirmed: boolean;
}

export interface ErpBankBatch {
  id: string;
  batchDate: string;
  fileName: string;
  uploadedBy: string;
  uploadedAt: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  status: 'parsed' | 'confirmed' | 'alarm';
  accuracyPct: number;
  rows: ErpBankBatchRow[];
  recordOrigin?: RecordOrigin;
}

export interface ErpFuelMachineryLog {
  id: string;
  kind: 'rented_machinery' | 'fuel_waybill' | 'internal_rental';
  siteId: string;
  dmaId?: string;
  /** Етап от графика, към който се отнася разходът */
  stageId?: string;
  plateOrCode: string;
  date: string;
  /** Край на периода при вътрешен наем (дневна ставка) */
  toDate?: string;
  reportedHoursOrLiters: number;
  sensorHoursOrNormLiters: number;
  discrepancyFlag: boolean;
  /** Единична ставка (EUR за час / литър / ден) */
  unitRateEur?: number;
  /** Остойностен разход по обекта (EUR, без ДДС) */
  totalCostEur?: number;
  /** Фактура за външен наем, спрямо която се сверява разходът */
  invoiceId?: string;
  /** Разлика: остойностен разход − сума по фактурата (EUR) */
  invoiceVarianceEur?: number;
  photoName?: string;
  photoUrl?: string;
  photoStoragePath?: string;
  driverOrOperator: string;
  notes: string;
  recordOrigin?: RecordOrigin;
}

/** Сменен отчет за собствен труд на бригада */
export interface ErpLaborLog {
  id: string;
  code: string;
  siteId: string;
  stageId?: string;
  brigadeId: string;
  date: string;
  workersCount: number;
  hoursPerWorker: number;
  totalHours: number;
  hourlyRateEur: number;
  totalCostEur: number;
  completedQty?: number;
  unit?: string;
  notes?: string;
  recordedBy: string;
  createdAt: string;
  clientCapturedAt?: string;
  syncedAt?: string;
  recordOrigin?: RecordOrigin;
}

export interface ErpStateSnapshot {
  settings: GlobalSettings;
  users: ErpUser[];
  sites: ErpSite[];
  warehouses: ErpWarehouse[];
  brigades: ErpBrigade[];
  materials: ErpMaterial[];
  inventory: ErpInventoryBalance[];
  stockMovements: ErpStockMovement[];
  dmaAssets: ErpDmaAsset[];
  suppliers: ErpSupplier[];
  offers: ErpOffer[];
  contracts: ErpContract[];
  requests: ErpRequest[];
  orders: ErpOrder[];
  deliveries: ErpDelivery[];
  issueDocuments?: ErpIssueDocument[];
  invoices: ErpInvoice[];
  claims: ErpClaim[];
  concreteBatches: ErpConcreteBatch[];
  rebarScrap: ErpRebarScrapRecord[];
  subcontractors: ErpSubcontractor[];
  act19List: ErpAct19[];
  vipChanges: ErpVipChange[];
  kssLimits: ErpKssLimit[];
  kssMappingRules?: ErpKssMappingRule[];
  kssRevisions?: ErpKssRevision[];
  scheduleStages: ErpScheduleStage[];
  gpsUnits: ErpGpsUnit[];
  cameraEvents: ErpCameraEvent[];
  inspections: ErpInspection[];
  drawings: ErpDrawingRevision[];
  notifications: ErpNotification[];
  auditLogs: ErpAuditLogEntry[];
  bankBatches: ErpBankBatch[];
  fuelMachineryLogs: ErpFuelMachineryLog[];
  /** Сменни отчети за собствен труд на бригади */
  laborLogs?: ErpLaborLog[];
  specProgress: Record<string, SpecProgressRecord>;
  idempotencyKeys: string[];
}

export interface ActorContext {
  actorId: string;
  actorName: string;
  actorEmail: string;
  realRole: RoleId;
  simulatedRole: RoleId;
  systemMode: SystemMode;
  idempotencyKey?: string;
  docYearOverride?: number;
  /** Клиентско време на улавяне (напр. при офлайн операция на строежа) */
  clientCapturedAt?: string;
  /** AI метаданни при документи, проверени и потвърдени от оператор */
  aiAssisted?: boolean;
  aiModel?: string;
  aiConfidencePct?: number;
}
