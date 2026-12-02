export type Status = 'yes' | 'no' | 'partial' | 'problem' | 'na';
import type { ParsedSchedule } from './mppParser';

export const SITE_TYPES = ['Централен склад', 'Строителен обект'] as const;
export const STAGES = ['Изкоп', 'Груб строеж', 'Зидария и Инсталации', 'Довършителни работи', 'Акт 15 / Акт 16'] as const;
export type SiteType = (typeof SITE_TYPES)[number];
export type Stage = (typeof STAGES)[number];

export interface Answer {
  status?: Status;
  choice?: string;
  sub?: Record<string, string>;
  note?: string;
  extra?: Record<string, string>;
}

export interface TechLead {
  id: string;
  name: string;
  phone: string;
  techSkill: number;
  attitude?: 'ally' | 'neutral' | 'resist';
  notes: string;
}

export type WarehouseEquip = 'computer' | 'printer' | 'wifi' | '4g5g';

export interface Storekeeper {
  name?: string;
  phone?: string;
  rating?: number;
  smartphone?: 'yes' | 'hard' | 'no';
  computer?: 'yes' | 'no';
  equipment?: WarehouseEquip[];
  pilot?: 'yes' | 'no';
  notes?: string;
}

export interface OtherPerson {
  id: string;
  name: string;
  role: string;
  phone?: string;
  notes: string;
}

export interface SiteSummary {
  generalImpression?: string;
  leak1?: string;
  leak2?: string;
  leak3?: string;
  tabletsCount?: string;
  camerasCount?: string;
  needsRouter?: 'yes' | 'no';
  notes?: string;
}

export interface Site {
  id: string;
  name: string;
  type: SiteType;
  stage: Stage;
  visitDate?: string;
  lat?: number | null;
  lng?: number | null;
  address?: string;
  floors?: string;
  rzp?: string;
  techLeads: TechLead[];
  storekeeper: Storekeeper;
  others: OtherPerson[];
  answers: Record<string, Answer>;
  summary?: SiteSummary;
  createdAt: number;
  updatedAt: number;
}

export interface Photo {
  id: string;
  siteId: string;
  qid: string;
  data: string;
  createdAt: number;
}

export interface OfficeAnswer {
  status?: Status;
  answer?: string;
  owner?: string;
}

export interface OfficeData {
  answers: Record<string, OfficeAnswer>;
  files: Record<string, { done: boolean; date?: string }>;
}

/* ==================== TRANSITIONAL REGISTERS (FUTURE ERP DATABASE) ==================== */

export type RegisterKind = 'suppliers' | 'invoices' | 'machines' | 'subcontractors';

export type SupplierContractStatus = 'active' | 'negotiation' | 'none' | 'blocked';

export interface SupplierRecord {
  id: string;
  code: string; // e.g. SUP-001
  companyName: string;
  eik: string;
  registrationDate: string; // YYYY-MM-DD
  manager: string;
  mainBuyerPto: string;
  materialGroup?: string; // Група материали (от Таблица 1 на стандарта)
  unitMeasure?: string; // Мерна единица (ролка=м, пале=бр., т, м3)
  referencePriceEur?: number; // Референтна покупна цена в EUR (Ценово огледало)
  frameworkStatus: SupplierContractStatus;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

export type InvoicePaymentStatus = 'blocked' | 'urgent' | 'approved' | 'paid';
export type InvoiceAuditFlag =
  | 'standard'
  | 'small_50_100'
  | 'bypassed_pto'
  | 'consolidated_multi_site'
  | 'urgent_list';

export interface InvoiceSiteAllocation {
  siteName: string;
  amountEur: number;
}

export interface InvoiceRecord {
  id: string;
  code: string; // e.g. INV-001
  receivedDate: string; // YYYY-MM-DD
  supplierName: string;
  invoiceNumber: string;
  buyerPto?: string; // Отговорен баер в ПТО
  auditFlag?: InvoiceAuditFlag; // Тип засечена ситуация по стандарта
  deliveryReceiptStatus?: 'confirmed' | 'missing' | 'partial'; // Стокова разписка от обект
  totalAmountEur: number;
  siteAllocations: InvoiceSiteAllocation[];
  status: InvoicePaymentStatus;
  paidDate?: string; // YYYY-MM-DD when status === 'paid'
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export type MachineConditionStatus = 'working' | 'service' | 'missing';

export interface MachineRecord {
  id: string;
  code: string; // e.g. MACH-001
  serialNumber: string;
  name: string;
  purchaseDate: string; // YYYY-MM-DD
  supplierName: string;
  purchasePriceEur: number;
  totalRepairCostEur?: number; // Общо разходи за ремонти до момента (EUR)
  warrantyEndDate: string; // YYYY-MM-DD
  currentSite: string;
  responsiblePerson: string;
  conditionStatus?: MachineConditionStatus;
  serviceHistory: string;
  createdAt: number;
  updatedAt: number;
}

export type SubcontractorMaterialMode = 'their_materials' | 'our_materials' | 'mixed';
export type SubcontractorInspectionStatus = 'approved' | 'incomplete_cut' | 'deduct_materials';

export interface SubcontractorRecord {
  id: string;
  code: string; // e.g. SUB-001
  companyOrBrigade: string;
  siteName: string;
  contractNumber: string;
  materialMode?: SubcontractorMaterialMode; // Чии са материалите по договор
  inspectionStatus?: SubcontractorInspectionStatus; // Визуален оглед по етажи при Акт 19
  accumulatedDeductionsEur: number;
  totalActedEur: number;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export type SavingsReactionType =
  | 'small_invoice_cs'
  | 'unverified_invoice_stopped'
  | 'waste_containers_cut'
  | 'rebar_scrap_saved'
  | 'machine_warranty_or_deducted'
  | 'act19_materials_deducted'
  | 'returned_pallets_cs';

export interface SavingsRecord {
  id: string;
  code: string; // e.g. SAVE-001
  date: string; // YYYY-MM-DD
  siteName: string;
  reactionType: SavingsReactionType;
  title: string;
  savedAmountEur: number; // Предотвратена загуба / спестена сума в EUR
  involvedParty?: string; // Доставчик / Баер / Бригада
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

/* ==================== CONTROLLED DOCUMENTS & OUTGOING CODES ==================== */

/** СТ – стандарт, ИН – инструкция (самостоятелна или към стандарт), ERP, ДК, ПР, СС, ИЗХ */
export type DocCategoryCode = 'СТ' | 'ИН' | 'ДК' | 'ПР' | 'СС' | 'ERP' | 'ИЗХ';

export interface ControlledDocument {
  id: string;
  code: string; // напр. АИ-ОКД-СТ-01, АИ-ОКД-ДК-001
  category: DocCategoryCode;
  version: string; // напр. 1.0, 2.0
  date: string; // YYYY-MM-DD
  title: string;
  siteName?: string; // Свързан обект или Общо за дружеството
  recipient?: string; // напр. арх. Весела Мирянова
  confidentiality?: string; // напр. Строго поверително
  notes?: string;
  fileName?: string;
  fileMime?: string;
  fileSize?: number;
  fileChunksCount?: number;
  /** 'online' = създаден с вградения генератор (PDF се генерира от onlineData); 'upload' = качен готов файл */
  source?: 'online' | 'upload';
  /** Структурирани данни от онлайн формуляра — позволяват редакция и повторно генериране на PDF */
  onlineData?: OnlineDocData;
  /**
   * Само за инструкции (ИН) към стандарт: връзка към родителския стандарт.
   * Кодът на такава инструкция е йерархичен: АИ-ОКД-СТ-01-ИН-01.
   * null = изрично премахната връзка (самостоятелна инструкция АИ-ОКД-ИН-01).
   */
  parentId?: string | null;
  parentCode?: string | null;
  parentTitle?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OnlineDocRow {
  id: string;
  text: string;
  amountEur?: number | null;
  owner?: string;
  deadline?: string; // YYYY-MM-DD
  status?: string;
}

export interface OnlineDocData {
  preparedBy: string;
  approvedBy: string;
  /** Текстови раздели според шаблона на категорията (ключ → текст) */
  sections: Record<string, string>;
  /** Редове на основната таблица (констатации, изисквания, решения, приложения…) */
  rows: OnlineDocRow[];
}

/* ==================== LINEAR SCHEDULES (MS PROJECT VIEWER — MR. CONTROL) ==================== */

export interface LinearScheduleRecord extends ParsedSchedule {
  id: string;
  fileName: string;
  siteId?: string;
  siteName: string;
  notes?: string;
  uploadedAt: number;
  uploadedBy: string;
  /** Ако графикът е много голям (>750KB), tasks/dependencies се разделят на парчета в document_chunks */
  payloadChunksCount?: number;
}
