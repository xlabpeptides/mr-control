'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { defaultSiteIdForScope, formatAuditEntryBg } from '@/lib/erp/catalog';
import { nextSupplierCode } from '@/lib/erp/codeGenerator';
import { useErp } from '@/lib/erp/context';
import {
  buildProcurementPlanFromKss,
  evaluateThreeWayMatchSummary,
  getDocumentLines,
  type KssProcurementPlan,
} from '@/lib/erp/engine';
import {
  aiAnalyzeInvoiceOrReceipt,
  fileToBase64,
  urlToBase64,
  type AiInvoiceParseResult,
} from '@/lib/erp/geminiClient';
import {
  confirmAiUnknownSupplierCreation,
  formatDateBg,
  isTransportOrServiceDescription,
  matchInvoiceLineToCatalogStrict,
  matchSupplierFromInvoice,
  normalizeEikDigits,
  parseDateBgToIso,
  reconcileParsedInvoiceWithState,
  validateSupplierDraftForConfirmation,
  type UnknownSupplierDraft,
} from '@/lib/erp/invoiceAiMapper';
import type {
  ClaimDiscrepancyType,
  DocumentLineStatus,
  ErpDelivery,
  ErpMaterial,
  InvoiceDocType,
  InvoicePriceMode,
  InvoiceVatRegime,
  MaterialCategory,
  ScrapCause,
  TransferSubMode,
} from '@/lib/erp/types';
import {
  computeInvoiceVatBreakdown,
  getActiveTaxRegimes,
  INVOICE_DOC_TYPE_META,
  resolveTaxRegimeMeta,
} from '@/lib/erp/vatAndBank';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { useGeminiAiConfig } from './ErpAiComponents';
import {
  buildMaterialComboboxOptions,
  ErpCombobox,
  ErpInlineAutocompletePortal,
  ErpUomQtyInput,
} from './ErpCombobox';
import {
  ErpIcon,
  fmtCountBg,
  fmtEur,
  fmtMaterialPackagingBadge,
  fmtScopedEur,
  fmtStatusBg,
  fmtUnitBg,
  fmtUnitPricePerUom,
} from './ErpIcons';
import { ErpUniversalDocViewer } from './ErpUniversalDocPreview';

export type ErpWorkspaceDocKind =
  | 'request'
  | 'order'
  | 'delivery'
  | 'invoice'
  | 'issue'
  | 'transfer'
  | 'claim';

interface WorkspaceLineDraft {
  lineId: string;
  materialId: string;
  vendorSkuCode?: string;
  vendorDescription?: string;
  vendorUnit?: string;
  isServiceLine?: boolean;
  lineTotalOverrideEur?: number;
  qty: number;
  qtyOrdered: number;
  qtyRemaining: number;
  qtyReceived: number;
  qtyDelivered: number;
  unitPriceEur: number;
  hasDamage: boolean;
  discrepancyType: ClaimDiscrepancyType;
  isPartialRoll: boolean;
  openRollPhotoName: string;
  reason: string;
  note: string;
  aiRawDescription?: string;
  aiConfidencePct?: number;
  aiMappingSaved?: boolean;
}

function ErpBgDateInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (nextIso: string) => void;
  disabled?: boolean;
}) {
  const [draftText, setDraftText] = useState<string>(() => formatDateBg(value));
  const nativeDateRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftText(formatDateBg(value));
  }, [value]);

  const handleTextChange = (raw: string) => {
    // Позволяваме цифри, точки, наклонени черти и тирета; авто-поставяме точки при писане на цифри
    const digitsOnly = raw.replace(/\D/g, '');
    let formatted = raw;
    if (/^\d+$/.test(raw) && digitsOnly.length <= 8) {
      if (digitsOnly.length >= 5) {
        formatted = `${digitsOnly.slice(0, 2)}.${digitsOnly.slice(2, 4)}.${digitsOnly.slice(4, 8)}`;
      } else if (digitsOnly.length >= 3) {
        formatted = `${digitsOnly.slice(0, 2)}.${digitsOnly.slice(2, 4)}`;
      }
    }
    setDraftText(formatted);
    const parsedIso = parseDateBgToIso(formatted);
    if (parsedIso && formatted.trim().length >= 8) {
      onChange(parsedIso);
    }
  };

  const handleBlur = () => {
    const parsedIso = parseDateBgToIso(draftText);
    if (parsedIso) {
      onChange(parsedIso);
      setDraftText(formatDateBg(parsedIso));
    } else {
      setDraftText(formatDateBg(value));
    }
  };

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        type="text"
        inputMode="numeric"
        placeholder="ДД.ММ.ГГГГ"
        value={draftText}
        disabled={disabled}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={handleBlur}
        style={{ paddingRight: 30, width: '100%' }}
      />
      {!disabled && (
        <>
          <button
            type="button"
            tabIndex={-1}
            title="Избери дата от календар"
            onClick={() => {
              const el = nativeDateRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
              if (!el) return;
              if (typeof el.showPicker === 'function') {
                try {
                  el.showPicker();
                  return;
                } catch {
                  // Fallback to focus/click
                }
              }
              el.focus();
              el.click();
            }}
            style={{
              position: 'absolute',
              right: 5,
              border: 'none',
              background: 'transparent',
              color: '#64748b',
              cursor: 'pointer',
              padding: '2px 4px',
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            <ErpIcon name="calendar" size={14} />
          </button>
          <input
            ref={nativeDateRef}
            type="date"
            tabIndex={-1}
            aria-hidden="true"
            value={parseDateBgToIso(value) || ''}
            onChange={(e) => {
              if (e.target.value) {
                onChange(e.target.value);
                setDraftText(formatDateBg(e.target.value));
              }
            }}
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              opacity: 0,
              pointerEvents: 'none',
              right: 0,
              bottom: 0,
            }}
          />
        </>
      )}
    </div>
  );
}

const DISCREPANCY_LABELS: Record<ClaimDiscrepancyType, string> = {
  shortage: 'Липса',
  damaged_packaging: 'Повредена опаковка',
  defective_material: 'Некачествен материал',
  price_variance: 'Ценова разлика',
};

const QUICK_CATEGORIES: Array<{ key: 'all' | MaterialCategory; label: string }> = [
  { key: 'all', label: 'Всички' },
  { key: 'rebar', label: 'Арматура' },
  { key: 'concrete', label: 'Бетон' },
  { key: 'cables', label: 'Електро' },
  { key: 'materials', label: 'Строителни' },
  { key: 'fasteners', label: 'Крепежи' },
  { key: 'formwork', label: 'Кофраж' },
];

export interface ErpDocumentWorkspaceProps {
  kind: ErpWorkspaceDocKind;
  onBack: () => void;
  /** Режим на работния екран: създаване на нов документ или пълна редакция на съществуващ */
  mode?: 'create' | 'edit';
  /** ID на документа при mode="edit" */
  editDocumentId?: string;
  /** Optional existing ramp protocol (Phase 1 -> Office processing) */
  sourceRampDelivery?: ErpDelivery | null;
  /** Optional pre-selected orderId when opening delivery or order */
  initialOrderId?: string;
  /** Optional initial siteId override */
  initialSiteId?: string;
  /** Optional pre-selected transfer sub-mode */
  initialTransferSubMode?: TransferSubMode;
  /** Optional pre-selected claim/scrap sub-mode */
  initialClaimSubMode?: 'claim' | 'scrap';
  /** Optional pre-loaded lines (e.g. copy from existing doc or request) */
  initialLines?: Array<{
    materialId: string;
    qty: number;
    unitPriceEur?: number;
    note?: string;
  }>;
  /** Optional linked request IDs when creating an Order */
  initialRequestIds?: string[];
  /** Optional document title / code when copying or viewing */
  initialNote?: string;
  /** Optional initial site floor/level code (e.g. from Gantt Task Inspector) */
  initialLevelCode?: string;
  /** Optional initial linear schedule stage id */
  initialStageId?: string;
  /** Optional initial needed date ISO YYYY-MM-DD (e.g. task start - 3 days) */
  initialNeededDate?: string;
}

export function ErpDocumentWorkspace({
  kind,
  onBack,
  mode = 'create',
  editDocumentId,
  sourceRampDelivery,
  initialOrderId,
  initialSiteId,
  initialTransferSubMode = 'internal_transfer',
  initialClaimSubMode = 'claim',
  initialLines,
  initialRequestIds = [],
  initialNote = '',
  initialLevelCode,
  initialStageId,
  initialNeededDate,
}: ErpDocumentWorkspaceProps) {
  const {
    state,
    selectedSiteId,
    lockedSiteId,
    can,
    canSeePrices,
    effectiveUser,
    busy,
    runMutation,
    showToast,
  } = useErp();

  const isEditMode = mode === 'edit' && Boolean(editDocumentId);
  const editingReq = useMemo(
    () => (isEditMode && kind === 'request' ? state.requests.find((r) => r.id === editDocumentId) || null : null),
    [isEditMode, kind, state.requests, editDocumentId]
  );
  const editingOrd = useMemo(
    () => (isEditMode && kind === 'order' ? state.orders.find((o) => o.id === editDocumentId) || null : null),
    [isEditMode, kind, state.orders, editDocumentId]
  );
  const editingDel = useMemo(
    () => (isEditMode && kind === 'delivery' ? state.deliveries.find((d) => d.id === editDocumentId) || null : null),
    [isEditMode, kind, state.deliveries, editDocumentId]
  );
  const editingInv = useMemo(
    () => (isEditMode && kind === 'invoice' ? state.invoices.find((i) => i.id === editDocumentId) || null : null),
    [isEditMode, kind, state.invoices, editDocumentId]
  );
  const editingClm = useMemo(
    () => (isEditMode && kind === 'claim' ? state.claims.find((c) => c.id === editDocumentId) || null : null),
    [isEditMode, kind, state.claims, editDocumentId]
  );

  const isFinancialLocked = useMemo(() => {
    if (!isEditMode) return false;
    if (kind === 'invoice' && editingInv) {
      return (
        editingInv.approvalStatus === 'approved' ||
        editingInv.approvalStatus === 'urgent_approved' ||
        editingInv.paymentStatus === 'paid_bank' ||
        editingInv.paymentStatus === 'partially_paid'
      );
    }
    if (kind === 'delivery' && editingDel) {
      const delDate = (editingDel.clockOfflineAt || editingDel.createdAt || '').slice(0, 10);
      return Boolean(
        state.settings.closedPeriodUntil && delDate && delDate <= state.settings.closedPeriodUntil
      );
    }
    if (kind === 'order' && editingOrd) {
      return editingOrd.status === 'delivered' || editingOrd.status === 'matched';
    }
    return false;
  }, [isEditMode, kind, editingInv, editingDel, editingOrd, state.settings.closedPeriodUntil]);

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const activeMaterials = useMemo(
    () => state.materials.filter((m) => !m.archived),
    [state.materials]
  );

  const defaultSiteId =
    editingReq?.siteId ||
    editingOrd?.siteId ||
    editingDel?.siteId ||
    editingInv?.siteAllocations?.[0]?.siteId ||
    editingClm?.siteId ||
    initialSiteId ||
    sourceRampDelivery?.siteId ||
    lockedSiteId ||
    defaultSiteIdForScope(selectedSiteId, state.sites);

  const [siteId, setSiteId] = useState<string>(defaultSiteId);
  const activeSite = useMemo(
    () => state.sites.find((s) => s.id === siteId) || activeSites[0],
    [state.sites, siteId, activeSites]
  );

  const siteWarehouses = useMemo(
    () => state.warehouses.filter((w) => !w.archived),
    [state.warehouses]
  );
  const defaultWarehouseId =
    editingDel?.toWarehouseId ||
    editingClm?.warehouseId ||
    sourceRampDelivery?.toWarehouseId ||
    activeSite?.warehouseId ||
    siteWarehouses[0]?.id ||
    'WH-CS';

  const [warehouseId, setWarehouseId] = useState<string>(defaultWarehouseId);
  const [levelCode, setLevelCode] = useState<string>(
    editingReq?.levelCode ??
      editingDel?.levelCode ??
      (initialLevelCode !== undefined
        ? initialLevelCode
        : initialStageId
          ? ''
          : activeSite?.levels?.[0]?.code || '')
  );
  const [stageId, setStageId] = useState<string>(
    editingReq?.stageId || editingDel?.stageId || initialStageId || ''
  );
  const [brigadeId, setBrigadeId] = useState<string>(
    editingReq?.brigadeId ||
      editingClm?.brigadeId ||
      state.brigades.find((b) => b.siteId === defaultSiteId && !b.archived)?.id ||
      state.brigades[0]?.id ||
      'BRG-01'
  );
  const [supplierId, setSupplierId] = useState<string>(
    editingOrd?.supplierId ||
      editingDel?.supplierId ||
      editingInv?.supplierId ||
      editingClm?.supplierId ||
      sourceRampDelivery?.supplierId ||
      state.suppliers[0]?.id ||
      ''
  );
  const [orderId, setOrderId] = useState<string>(
    editingDel?.orderId ||
      editingInv?.orderId ||
      editingClm?.orderId ||
      initialOrderId ||
      sourceRampDelivery?.orderId ||
      ''
  );
  const [invoiceNumber, setInvoiceNumber] = useState<string>(
    editingInv?.number ||
      editingDel?.invoiceNumber ||
      (kind === 'delivery' || kind === 'invoice'
        ? `Ф-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-01`
        : '')
  );
  const [docDate, setDocDate] = useState<string>(
    (
      editingInv?.issuedAt ||
      editingReq?.createdAt ||
      editingOrd?.createdAt ||
      editingDel?.createdAt ||
      editingClm?.createdAt ||
      new Date().toISOString()
    ).slice(0, 10)
  );
  const [neededDate, setNeededDate] = useState<string>(
    editingReq?.neededDate ||
      initialNeededDate ||
      new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)
  );
  const [responsible, setResponsible] = useState<string>(
    editingReq?.requestedBy ||
      editingOrd?.buyerName ||
      editingDel?.receivedByName ||
      effectiveUser?.name ||
      activeSite?.technicalManager ||
      'инж. П. Димитров'
  );
  const [reasonNote, setReasonNote] = useState<string>(
    editingReq?.comment ||
      editingDel?.damageNotes ||
      editingDel?.reason ||
      editingInv?.threeWayMatch?.notes ||
      editingClm?.reason ||
      initialNote ||
      (sourceRampDelivery
        ? `Заприхождаване по протокол от рампа ${sourceRampDelivery.code}: ${sourceRampDelivery.coarseSummary || ''}`
        : '')
  );
  const [receiptPhase, setReceiptPhase] = useState<'phase1_operational' | 'phase2_original'>(
    editingDel?.receiptPhase ||
      editingInv?.receiptPhase ||
      (sourceRampDelivery ? 'phase2_original' : 'phase1_operational')
  );
  const activeTaxRegimes = useMemo(
    () => getActiveTaxRegimes(state.settings.taxRegimes),
    [state.settings.taxRegimes]
  );
  const [alsoCreateInvoice, setAlsoCreateInvoice] = useState<boolean>(
    kind === 'delivery' && !isEditMode
  );
  const [invoiceDocType, setInvoiceDocType] = useState<InvoiceDocType>(
    editingInv?.docType || '01_invoice'
  );
  const [invoicePriceMode, setInvoicePriceMode] = useState<InvoicePriceMode>(
    () => editingInv?.priceMode || state.settings.defaultInvoicePriceMode || 'excl_vat'
  );
  const [invoiceVatRegime, setInvoiceVatRegime] = useState<InvoiceVatRegime>(
    () => editingInv?.vatRegime || activeTaxRegimes[0]?.id || '20_standard'
  );

  // Phase 4: Transfer mode state
  const [transferSubMode, setTransferSubMode] = useState<TransferSubMode>(initialTransferSubMode);
  const [fromWarehouseId, setFromWarehouseId] = useState<string>(() => {
    if (kind === 'transfer' && initialTransferSubMode === 'internal_transfer') {
      return state.warehouses.find((w) => w.id === 'WH-CS')?.id || defaultWarehouseId;
    }
    return defaultWarehouseId;
  });
  const [toWarehouseId, setToWarehouseId] = useState<string>(() => {
    if (kind === 'transfer' && initialTransferSubMode === 'return_buffer') {
      return 'WH-BUF';
    }
    return (
      state.warehouses.find((w) => !w.archived && w.id !== 'WH-CS' && w.id !== 'WH-BUF')?.id ||
      defaultWarehouseId
    );
  });
  const [twoStepTransfer, setTwoStepTransfer] = useState<boolean>(false);

  // Phase 4: Claim & Scrap mode state
  const [claimSubMode, setClaimSubMode] = useState<'claim' | 'scrap'>(
    editingClm?.subMode || initialClaimSubMode
  );
  const [claimPartyKind, setClaimPartyKind] = useState<'supplier' | 'subcontractor'>(
    editingClm?.subcontractorId && !editingClm?.supplierId ? 'subcontractor' : 'supplier'
  );
  const [subcontractorId, setSubcontractorId] = useState<string>(
    editingClm?.subcontractorId || state.subcontractors.find((s) => !s.archived)?.id || ''
  );
  const [claimLinkedDocKey, setClaimLinkedDocKey] = useState<string>(
    editingClm?.deliveryId
      ? `DEL:${editingClm.deliveryId}`
      : editingClm?.orderId
        ? `ORD:${editingClm.orderId}`
        : editingClm?.invoiceId
          ? `INV:${editingClm.invoiceId}`
          : ''
  );
  const [claimLinkedDeliveryId, setClaimLinkedDeliveryId] = useState<string>(
    editingClm?.deliveryId || editingInv?.deliveryId || ''
  );
  const [claimLinkedOrderId, setClaimLinkedOrderId] = useState<string>(
    editingClm?.orderId || ''
  );
  const [claimLinkedInvoiceId, setClaimLinkedInvoiceId] = useState<string>(
    editingClm?.invoiceId || ''
  );
  const [claimSettlement, setClaimSettlement] = useState<'replacement' | 'credit_note' | 'deduction'>(
    editingClm?.resolutionType || 'credit_note'
  );
  const [claimHoldPayment, setClaimHoldPayment] = useState<boolean>(
    editingClm ? editingClm.holdPayment : true
  );
  const [scrapCause, setScrapCause] = useState<ScrapCause>(
    editingClm?.scrapCause || 'technological'
  );

  // Phase 4 & 7: Embedded Scan Viewer + Real Gemini AI Document Reading (Human-in-the-Loop)
  // СКРИВАНЕ НА ЛЕВИЯ ПАНЕЛ ЗА ФАЙЛ/СКАН КОГАТО НЕ Е НУЖЕН:
  // По подразбиране е затворен за документи без прикачен файл/скан (request, issue, transfer, или документи без прикачени файлове).
  const hasInitialAttachedFiles = Boolean(
    (sourceRampDelivery?.photoNames && sourceRampDelivery.photoNames.length > 0) ||
      (editingDel?.photoNames && editingDel.photoNames.length > 0) ||
      (editingClm?.photoNames && editingClm.photoNames.length > 0)
  );
  const { config: geminiConfig, isConfigured: geminiConfigured } = useGeminiAiConfig();
  const [scanPaneOpen, setScanPaneOpen] = useState<boolean>(
    (kind === 'delivery' || kind === 'invoice') && (!isEditMode || hasInitialAttachedFiles)
  );
  const [scanZoom, setScanZoom] = useState<number>(100);
  const [activeScanIndex, setActiveScanIndex] = useState<number>(0);
  const [dragOverScan, setDragOverScan] = useState<boolean>(false);
  const [uploadedScanFiles, setUploadedScanFiles] = useState<
    Array<{
      name: string;
      url: string;
      isPdf: boolean;
      file?: File;
      parsedDoc?: UniversalParsedDocument;
    }>
  >([]);
  const [aiReading, setAiReading] = useState<boolean>(false);
  const [aiParseResult, setAiParseResult] = useState<AiInvoiceParseResult | null>(null);
  const [aiParseError, setAiParseError] = useState<string | null>(null);
  const [unknownSupplierDraft, setUnknownSupplierDraft] = useState<UnknownSupplierDraft | null>(null);
  const [aiSupplierModalOpen, setAiSupplierModalOpen] = useState<boolean>(false);
  const [aiSupplierFormError, setAiSupplierFormError] = useState<string | null>(null);
  const [aiSupplierAllowChecksumOverride, setAiSupplierAllowChecksumOverride] = useState<boolean>(false);
  const [supplierCreatedNotice, setSupplierCreatedNotice] = useState<{
    code: string;
    name: string;
    eik: string;
  } | null>(null);
  const [siteUnspecifiedWarning, setSiteUnspecifiedWarning] = useState<boolean>(false);
  const docMainRef = useRef<HTMLDivElement | null>(null);

  const ensureTopBannersVisible = (smooth = true) => {
    if (typeof window === 'undefined' || !docMainRef.current) return;
    const rect = docMainRef.current.getBoundingClientRect();
    if (rect.top < 100) {
      window.scrollBy({
        top: rect.top - 106,
        behavior: smooth ? 'smooth' : 'auto',
      });
    }
  };

  useEffect(() => {
    ensureTopBannersVisible(false);
  }, []);

  const [docStatusLabel, setDocStatusLabel] = useState<string>(() => {
    if (isEditMode) {
      if (editingReq) return fmtStatusBg(editingReq.status);
      if (editingOrd) return fmtStatusBg(editingOrd.status, 'order');
      if (editingDel) return fmtStatusBg(editingDel.status);
      if (editingInv) return fmtStatusBg(editingInv.paymentStatus, 'invoice');
      if (editingClm) return fmtStatusBg(editingClm.status);
      return 'Редакция';
    }
    return 'Чернова';
  });
  const [lastSavedDeliveryId, setLastSavedDeliveryId] = useState<string | null>(
    editingDel?.id || null
  );
  /** Записана доставка при общ запис „Доставка + Фактура“ — при повторен опит се довършва само фактурата */
  const [createdDeliveryId, setCreatedDeliveryId] = useState<string | null>(null);
  const createdDeliveryRef = useRef<ErpDelivery | null>(null);
  const [comboSaveNotice, setComboSaveNotice] = useState<string | null>(null);
  const [lastSavedDocId, setLastSavedDocId] = useState<string | null>(editDocumentId || null);
  const [docNumberPreview, setDocNumberPreview] = useState<string>(() => {
    if (isEditMode) {
      if (editingReq) return editingReq.code;
      if (editingOrd) return editingOrd.code;
      if (editingDel) return editingDel.code;
      if (editingInv) return editingInv.number;
      if (editingClm) return editingClm.code;
    }
    const prefix =
      kind === 'request'
        ? 'ЗП'
        : kind === 'order'
          ? 'ПОР'
          : kind === 'delivery'
            ? 'ДОС'
            : kind === 'invoice'
              ? 'Ф'
              : kind === 'transfer'
                ? 'ТРФ'
                : kind === 'claim'
                  ? initialClaimSubMode === 'scrap'
                    ? 'БРК'
                    : 'РК'
                  : 'ИЗП';
    return `${prefix}-НОВА`;
  });

  // Active workspace tab
  const [activeTab, setActiveTab] = useState<'lines' | 'photos' | 'checks' | 'audit'>('lines');
  const [photos, setPhotos] = useState<string[]>(() => {
    if (editingDel?.photoNames?.length) return [...editingDel.photoNames];
    if (editingClm?.photoNames?.length) return [...editingClm.photoNames];
    if (editingClm?.photoAttachmentName) return [editingClm.photoAttachmentName];
    if (editingReq?.attachmentName) return [editingReq.attachmentName];
    if (sourceRampDelivery?.photoNames?.length) return [...sourceRampDelivery.photoNames];
    return [];
  });

  // Split-screen right-hand catalog state (NO dimming backdrop!)
  const [catalogOpen, setCatalogOpen] = useState<boolean>(false);
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [catalogCategory, setCatalogCategory] = useState<'all' | MaterialCategory>('all');
  const [catalogSelection, setCatalogSelection] = useState<Record<string, number>>({});

  // Quick search bar state
  const [quickSearch, setQuickSearch] = useState<string>('');
  const [quickCat, setQuickCat] = useState<'all' | MaterialCategory>('all');
  const [showSuggestions, setShowSuggestions] = useState<boolean>(false);
  const [headerCollapsed, setHeaderCollapsed] = useState<boolean>(false);
  const quickSearchAnchorRef = useRef<HTMLDivElement | null>(null);

  // Copy for another floor/level mini-popover
  const [copyPanelOpen, setCopyPanelOpen] = useState<boolean>(false);
  const [copyTargetLevel, setCopyTargetLevel] = useState<string>('');

  // Small final confirmation modal ONLY for final submit
  const [confirmModalOpen, setConfirmModalOpen] = useState<boolean>(false);
  const [confirmPin, setConfirmPin] = useState<string>('');
  const [confirmSigned, setConfirmSigned] = useState<boolean>(false);
  const [softOverrideReason, setSoftOverrideReason] = useState<string>('');

  // Helper: resolve active contracted/offer/catalog EUR unit price
  const resolveUnitPrice = (mat: ErpMaterial, preferredSupplierId?: string): { price: number; source: string } => {
    const todayIso = new Date().toISOString().slice(0, 10);
    for (const c of state.contracts) {
      if (
        c.archived ||
        c.kind !== 'supplier_framework' ||
        c.status !== 'active' ||
        (c.endDate && c.endDate < todayIso)
      ) {
        continue;
      }
      if (preferredSupplierId && c.partnerId !== preferredSupplierId) continue;
      const ci = c.items?.find((it) => it.materialId === mat.id);
      if (ci && ci.unitPriceEur > 0) {
        return { price: ci.unitPriceEur, source: `Договор ${c.code}` };
      }
    }
    const off = state.offers.find(
      (o) =>
        !o.archived &&
        o.materialId === mat.id &&
        (o.status === 'selected' || o.status === 'active') &&
        (!preferredSupplierId || o.supplierId === preferredSupplierId) &&
        (!o.validUntil || o.validUntil >= todayIso)
    );
    if (off) return { price: off.unitPriceEur, source: `Оферта ${off.code}` };
    return { price: mat.unitPriceEur || 0, source: 'Каталог' };
  };

  // Build initial lines (from Order, sourceRampDelivery, initialLines, or empty)
  const buildLinesFromOrder = (ordId: string): WorkspaceLineDraft[] => {
    const ord = state.orders.find((o) => o.id === ordId);
    if (!ord) return [];
    return ord.items.map((it, idx) => {
      const remaining = Math.max(0, Number((it.qtyOrdered - it.qtyDelivered).toFixed(3)));
      return {
        lineId: `LN-${idx + 1}`,
        materialId: it.materialId,
        qty: remaining > 0 ? remaining : it.qtyOrdered,
        qtyOrdered: it.qtyOrdered,
        qtyRemaining: remaining,
        qtyReceived: remaining > 0 ? remaining : 0,
        qtyDelivered: it.qtyDelivered > 0 ? it.qtyDelivered : it.qtyOrdered,
        unitPriceEur: it.unitPriceEur,
        hasDamage: false,
        discrepancyType: 'shortage',
        isPartialRoll: false,
        openRollPhotoName: '',
        reason: '',
        note: '',
      };
    });
  };

  const localDraftStorageKey = `arteks_erp_doc_draft_v1:${kind}:${
    kind === 'transfer' ? initialTransferSubMode || 'internal_transfer' : kind === 'claim' ? initialClaimSubMode || 'claim' : 'main'
  }:${siteId}`;

  const [lines, setLines] = useState<WorkspaceLineDraft[]>(() => {
    if (isEditMode) {
      if (editingReq) {
        const reqLines = getDocumentLines(editingReq, state.materials);
        return reqLines.map((l, idx) => ({
          lineId: l.lineId || `LN-${idx + 1}`,
          materialId: l.materialId,
          qty: Number(l.qtyRequested ?? editingReq.quantity ?? 1),
          qtyOrdered: Number(l.qtyRequested ?? editingReq.quantity ?? 1),
          qtyRemaining: Number(l.qtyRequested ?? editingReq.quantity ?? 1),
          qtyReceived: Number(l.qtyRequested ?? editingReq.quantity ?? 1),
          qtyDelivered: Number(l.qtyRequested ?? editingReq.quantity ?? 1),
          unitPriceEur: Number(l.unitPriceEur || 0),
          hasDamage: false,
          discrepancyType: 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: l.reason || '',
          note: l.note || '',
        }));
      }
      if (editingOrd) {
        return editingOrd.items.map((it, idx) => {
          const remaining = Math.max(0, Number((it.qtyOrdered - it.qtyDelivered).toFixed(3)));
          return {
            lineId: `LN-${idx + 1}`,
            materialId: it.materialId,
            qty: it.qtyOrdered,
            qtyOrdered: it.qtyOrdered,
            qtyRemaining: remaining,
            qtyReceived: it.qtyDelivered,
            qtyDelivered: it.qtyDelivered,
            unitPriceEur: it.unitPriceEur,
            hasDamage: false,
            discrepancyType: 'shortage',
            isPartialRoll: false,
            openRollPhotoName: '',
            reason: '',
            note: '',
          };
        });
      }
      if (editingDel) {
        const delLines = getDocumentLines(editingDel, state.materials);
        return delLines.map((l, idx) => ({
          lineId: l.lineId || `LN-${idx + 1}`,
          materialId: l.materialId,
          qty: Number(l.qtyReceived ?? l.qtyOrdered ?? 1),
          qtyOrdered: Number(l.qtyOrdered ?? l.qtyReceived ?? 1),
          qtyRemaining: Number(l.qtyOrdered ?? l.qtyReceived ?? 1),
          qtyReceived: Number(l.qtyReceived ?? 1),
          qtyDelivered: Number(l.qtyReceived ?? l.qtyOrdered ?? 1),
          unitPriceEur: Number(l.unitPriceEur || 0),
          hasDamage: editingDel.hasDamage || l.lineStatus === 'claim_flagged',
          discrepancyType: editingDel.hasDamage ? 'damaged_packaging' : 'shortage',
          isPartialRoll: Boolean(l.isPartialRoll),
          openRollPhotoName: l.openRollPhotoName || '',
          reason: l.reason || editingDel.damageNotes || '',
          note: l.note || '',
        }));
      }
      if (editingInv) {
        if (editingInv.lineItems && editingInv.lineItems.length > 0) {
          return editingInv.lineItems.map((li, idx) => ({
            lineId: `LN-${idx + 1}`,
            materialId: li.materialId,
            qty: Number(li.invoicedQty || li.receivedQty || 1),
            qtyOrdered: Number(li.orderedQty || li.invoicedQty || 1),
            qtyRemaining: Number(li.receivedQty || li.invoicedQty || 1),
            qtyReceived: Number(li.invoicedQty || li.receivedQty || 1),
            qtyDelivered: Number(li.receivedQty || li.invoicedQty || 1),
            unitPriceEur: Number(li.unitPriceEur || 0),
            hasDamage: false,
            discrepancyType: 'shortage',
            isPartialRoll: false,
            openRollPhotoName: '',
            reason: '',
            note: '',
          }));
        }
        const linkedDel = editingInv.deliveryId
          ? state.deliveries.find((d) => d.id === editingInv.deliveryId)
          : undefined;
        const linkedOrd = editingInv.orderId
          ? state.orders.find((o) => o.id === editingInv.orderId)
          : undefined;
        const fallbackMatId =
          linkedDel?.materialId ||
          linkedOrd?.items?.[0]?.materialId ||
          activeMaterials[0]?.id ||
          'MAT-01';
        const invQty = Number(editingInv.threeWayMatch?.invoiceQty || 1);
        const unitPrice = invQty > 0 ? Number((editingInv.totalAmountEur / invQty).toFixed(2)) : editingInv.totalAmountEur;
        return [
          {
            lineId: 'LN-1',
            materialId: fallbackMatId,
            qty: invQty,
            qtyOrdered: Number(editingInv.threeWayMatch?.orderQty || invQty),
            qtyRemaining: Number(editingInv.threeWayMatch?.receiptQty || invQty),
            qtyReceived: invQty,
            qtyDelivered: Number(editingInv.threeWayMatch?.receiptQty || invQty),
            unitPriceEur: unitPrice,
            hasDamage: false,
            discrepancyType: 'shortage',
            isPartialRoll: false,
            openRollPhotoName: '',
            reason: '',
            note: '',
          },
        ];
      }
      if (editingClm) {
        const clmLines = getDocumentLines(editingClm, state.materials);
        return clmLines.map((l, idx) => ({
          lineId: l.lineId || `LN-${idx + 1}`,
          materialId: l.materialId,
          qty: Number(l.qtyClaimed ?? editingClm.qty ?? 1),
          qtyOrdered: Number(l.qtyDelivered ?? l.qtyClaimed ?? 1),
          qtyRemaining: Number(l.qtyClaimed ?? 1),
          qtyReceived: Number(l.qtyClaimed ?? 1),
          qtyDelivered: Number(l.qtyDelivered ?? l.qtyClaimed ?? 1),
          unitPriceEur: Number(l.unitPriceEur || 0),
          hasDamage: true,
          discrepancyType: l.discrepancyType || 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: l.reason || editingClm.reason || '',
          note: l.note || '',
        }));
      }
    }
    if (initialLines && initialLines.length > 0) {
      return initialLines.map((l, idx) => {
        const mat = activeMaterials.find((m) => m.id === l.materialId);
        const price = l.unitPriceEur ?? (mat ? resolveUnitPrice(mat).price : 0);
        return {
          lineId: `LN-${idx + 1}`,
          materialId: l.materialId,
          qty: l.qty,
          qtyOrdered: l.qty,
          qtyRemaining: l.qty,
          qtyReceived: l.qty,
          qtyDelivered: l.qty,
          unitPriceEur: price,
          hasDamage: false,
          discrepancyType: 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: '',
          note: l.note || '',
        };
      });
    }
    if (kind === 'delivery' && (initialOrderId || sourceRampDelivery?.orderId)) {
      const ordLines = buildLinesFromOrder(initialOrderId || sourceRampDelivery?.orderId || '');
      if (ordLines.length > 0) return ordLines;
    }
    if (sourceRampDelivery) {
      const existing = getDocumentLines(sourceRampDelivery, state.materials);
      return existing.map((l, idx) => ({
        lineId: `LN-${idx + 1}`,
        materialId: l.materialId,
        qty: l.qtyReceived || l.qtyOrdered || 1,
        qtyOrdered: l.qtyOrdered || l.qtyReceived || 1,
        qtyRemaining: l.qtyOrdered || l.qtyReceived || 1,
        qtyReceived: l.qtyReceived || 1,
        qtyDelivered: l.qtyReceived || l.qtyOrdered || 1,
        unitPriceEur: l.unitPriceEur,
        hasDamage: sourceRampDelivery.hasDamage,
        discrepancyType: sourceRampDelivery.hasDamage ? 'damaged_packaging' : 'shortage',
        isPartialRoll: false,
        openRollPhotoName: '',
        reason: sourceRampDelivery.damageNotes || '',
        note: l.note || '',
      }));
    }
    if (typeof window !== 'undefined' && (kind === 'delivery' || kind === 'transfer' || kind === 'claim')) {
      try {
        const rawSaved =
          (state.settings.savedDocumentDrafts?.[localDraftStorageKey] as { lines?: WorkspaceLineDraft[] } | undefined) ||
          JSON.parse(window.localStorage.getItem(localDraftStorageKey) || 'null');
        if (rawSaved && Array.isArray(rawSaved.lines) && rawSaved.lines.length > 0) {
          return rawSaved.lines;
        }
      } catch {
        // Ignore malformed local draft
      }
    }
    return [];
  });

  const [selectedLineId, setSelectedLineId] = useState<string | null>(
    lines[0]?.lineId || null
  );

  const siteStages = useMemo(
    () => state.scheduleStages.filter((s) => s.siteId === siteId),
    [state.scheduleStages, siteId]
  );
  const siteLevels = useMemo(() => activeSite?.levels || [], [activeSite]);
  const rawLinkedOrder = useMemo(
    () => state.orders.find((o) => o.id === orderId) || null,
    [state.orders, orderId]
  );
  // НИКОГА не свързваме и не показваме „Отклонение сверка“ спрямо чужда поръчка на друг доставчик!
  const linkedOrder = useMemo(() => {
    if (!rawLinkedOrder) return null;
    if (!supplierId || rawLinkedOrder.supplierId !== supplierId) return null;
    return rawLinkedOrder;
  }, [rawLinkedOrder, supplierId]);

  const getStockQty = (whId: string, matId: string): number => {
    const bal = state.inventory.find((b) => b.warehouseId === whId && b.materialId === matId);
    return bal ? Number(bal.qty || 0) : 0;
  };

  const getKssForLine = (matId: string) => {
    return (
      state.kssLimits.find(
        (k) =>
          !k.archived &&
          k.siteId === siteId &&
          k.materialId === matId &&
          ((stageId && k.stageId === stageId) || (levelCode && k.levelCode === levelCode))
      ) ||
      state.kssLimits.find(
        (k) => !k.archived && k.siteId === siteId && k.materialId === matId
      ) ||
      null
    );
  };

  // Enrich every row with live stock, KSS status, buyer group, and EUR totals
  const enrichedLines = useMemo(() => {
    const stockCheckWhId = kind === 'transfer' ? fromWarehouseId : warehouseId;
    return lines.map((line) => {
      const mat = state.materials.find((m) => m.id === line.materialId);
      const csStock = getStockQty('WH-CS', line.materialId);
      const bufStock = getStockQty('WH-BUF', line.materialId);
      const whStock = getStockQty(stockCheckWhId, line.materialId);
      const siteWhId = activeSite?.warehouseId || warehouseId;
      const siteStock = getStockQty(siteWhId, line.materialId);
      const kss = getKssForLine(line.materialId);
      const effectiveQty =
        kind === 'delivery' || kind === 'invoice'
          ? Number(line.qtyReceived || line.qty || 0)
          : Number(line.qty || 0);
      const computedLineTotal = Number((effectiveQty * Number(line.unitPriceEur || 0)).toFixed(2));
      const lineTotalEur =
        line.lineTotalOverrideEur !== undefined &&
        Math.abs(line.lineTotalOverrideEur - computedLineTotal) <= 0.05
          ? Number(line.lineTotalOverrideEur.toFixed(2))
          : computedLineTotal;
      const ordItem = linkedOrder?.items.find((it) => it.materialId === line.materialId);
      const contractPrice = ordItem?.unitPriceEur ?? (mat ? resolveUnitPrice(mat, supplierId).price : line.unitPriceEur);

      // Compute live per-line status
      let lineStatus: DocumentLineStatus = 'ok';
      let statusHint = line.isServiceLine ? 'Услуга / Транспорт' : !mat ? 'Нов / извън каталог' : 'В норма';

      if (kind === 'delivery') {
        const diff = Number((line.qtyReceived - line.qtyOrdered).toFixed(3));
        if (line.hasDamage) {
          lineStatus = 'claim_flagged';
          statusHint = 'Щета → Рекламация';
        } else if (linkedOrder && line.qtyOrdered > 0 && Math.abs(diff) > 0.001) {
          lineStatus = 'claim_flagged';
          statusHint = diff < 0 ? `Липса ${Math.abs(diff)}` : `Излишък +${diff}`;
        } else if (!mat && !line.isServiceLine) {
          lineStatus = 'soft_warning';
          statusHint = 'Избери от каталог';
        }
      } else if (kind === 'transfer') {
        const needsSourceCheck =
          transferSubMode !== 'return_buffer' || fromWarehouseId !== 'WH-BUF';
        if (needsSourceCheck && effectiveQty > whStock) {
          lineStatus = 'blocked_hard_pending_okd';
          statusHint = `Недостиг (${whStock})`;
        } else if (line.isPartialRoll) {
          lineStatus = 'soft_warning';
          statusHint = 'Отворена ролка';
        } else {
          statusHint = 'Налично';
        }
      } else if (kind === 'claim') {
        if (claimSubMode === 'scrap') {
          if (effectiveQty > whStock) {
            lineStatus = 'blocked_hard_pending_okd';
            statusHint = `Недостиг в склада (${whStock})`;
          } else {
            statusHint = 'Готово за отписване';
          }
        } else {
          lineStatus = 'claim_flagged';
          statusHint = DISCREPANCY_LABELS[line.discrepancyType] || 'Рекламация';
        }
      } else {
        if (kind === 'issue' && effectiveQty > whStock) {
          lineStatus = 'blocked_hard_pending_okd';
          statusHint = `Недостиг в склада (${whStock})`;
        } else if (kss) {
          const remainingKss = Number((kss.unlockedQty - kss.consumedQty).toFixed(3));
          const stageLocked = kss.unlockPhase === 'future_locked' || kss.unlockedQty <= 0;
          if (effectiveQty > remainingKss) {
            if (kss.limitMode === 'hard') {
              lineStatus = 'blocked_hard_pending_okd';
              statusHint = stageLocked ? 'Заключен етап (ОКД)' : 'Над твърд лимит (ОКД)';
            } else {
              lineStatus = 'soft_warning';
              statusHint = stageLocked ? 'Бъдещ етап' : 'Над КСС лимит';
            }
          } else if (kss.unlockedQty > 0 && (kss.consumedQty + effectiveQty) / kss.unlockedQty >= 0.85) {
            lineStatus = 'soft_warning';
            statusHint = '≥85% от КСС лимита';
          }
        }
      }

      const kssRemaining = kss
        ? Math.max(0, Number((kss.unlockedQty - kss.consumedQty).toFixed(3)))
        : null;
      const activePriceInfo = mat ? resolveUnitPrice(mat, supplierId) : { price: line.unitPriceEur, source: 'Каталог' };

      return {
        line,
        mat,
        csStock,
        bufStock,
        whStock,
        siteStock,
        kss,
        kssRemaining,
        effectiveQty,
        lineTotalEur,
        contractPrice,
        activePriceInfo,
        lineStatus,
        statusHint,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, state.materials, state.inventory, state.kssLimits, state.contracts, state.offers, warehouseId, fromWarehouseId, transferSubMode, claimSubMode, siteId, levelCode, stageId, supplierId, linkedOrder, kind]);

  const rawLinesEnteredTotal = useMemo(
    () => Number(enrichedLines.reduce((s, r) => s + r.lineTotalEur, 0).toFixed(2)),
    [enrichedLines]
  );
  const docVatBreakdown = useMemo(
    () =>
      computeInvoiceVatBreakdown(
        rawLinesEnteredTotal,
        kind === 'delivery' || kind === 'invoice' ? invoicePriceMode : 'excl_vat',
        kind === 'delivery' || kind === 'invoice' ? invoiceVatRegime : '20_standard',
        state.settings.taxRegimes
      ),
    [rawLinesEnteredTotal, kind, invoicePriceMode, invoiceVatRegime, state.settings.taxRegimes]
  );
  const selectedVatRegimeMeta = useMemo(
    () => resolveTaxRegimeMeta(invoiceVatRegime, state.settings.taxRegimes),
    [invoiceVatRegime, state.settings.taxRegimes]
  );

  const toNetUnitPriceEur = (rawUnit: number): number => {
    const num = Number(rawUnit || 0);
    if (
      (kind === 'delivery' || kind === 'invoice') &&
      invoicePriceMode === 'incl_vat' &&
      docVatBreakdown.vatRate > 0
    ) {
      return Number((num / (1 + docVatBreakdown.vatRate / 100)).toFixed(4));
    }
    return num;
  };

  // Unified 3-Way Match evaluation (reads from ONE function for both top badge & Checks tab, always on Net / ДО)
  // Показва се САМО когато има реално прикачена поръчка за същия доставчик!
  const threeWayEval = useMemo(() => {
    if (kind !== 'delivery' && kind !== 'invoice') return null;
    if (!linkedOrder) return null;
    return evaluateThreeWayMatchSummary({
      lines: enrichedLines.map((r) => ({
        materialId: r.line.materialId,
        materialName: r.mat?.name || r.line.vendorDescription || r.line.aiRawDescription || r.line.materialId,
        orderedQty: r.line.qtyOrdered,
        receivedQty: r.line.qtyReceived,
        invoicedQty: r.line.qtyReceived,
        unitPriceEur:
          invoicePriceMode === 'incl_vat' && docVatBreakdown.vatRate > 0
            ? Number((Number(r.line.unitPriceEur || 0) / (1 + docVatBreakdown.vatRate / 100)).toFixed(4))
            : Number(r.line.unitPriceEur || 0),
        contractPriceEur: r.contractPrice,
      })),
      hasLinkedOrder: true,
      hasLinkedDelivery: true,
      hasDamage: enrichedLines.some((r) => r.line.hasDamage),
      toleranceEur: state.settings.threeWayToleranceEur ?? 1,
    });
  }, [
    kind,
    enrichedLines,
    linkedOrder,
    state.settings.threeWayToleranceEur,
    invoicePriceMode,
    docVatBreakdown.vatRate,
  ]);
  const subtotalExVat = docVatBreakdown.netAmount;
  const vatEur = docVatBreakdown.vatAmount;
  const totalIncVat = docVatBreakdown.grossAmount;

  const uniqueBuyers = useMemo(
    () =>
      Array.from(
        new Set(
          enrichedLines
            .map((r) => r.mat?.buyerRoleOwner)
            .filter((b): b is string => Boolean(b))
        )
      ),
    [enrichedLines]
  );

  const hardBlockedCount = enrichedLines.filter(
    (r) => r.lineStatus === 'blocked_hard_pending_okd'
  ).length;
  const softWarningCount = enrichedLines.filter((r) => r.lineStatus === 'soft_warning').length;
  const claimFlaggedCount = enrichedLines.filter((r) => r.lineStatus === 'claim_flagged').length;
  const kssTrafficLight =
    hardBlockedCount > 0 || claimFlaggedCount > 0
      ? { color: 'red', label: 'Червено (има отклонения)' }
      : softWarningCount > 0
        ? { color: 'amber', label: 'Жълто (предупреждения)' }
        : { color: 'green', label: 'Зелено (в норма)' };

  const selectedRow =
    enrichedLines.find((r) => r.line.lineId === selectedLineId) || enrichedLines[0] || null;

  // Quick search suggestions
  const searchSuggestions = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    return activeMaterials
      .filter((m) => {
        if (quickCat !== 'all' && m.category !== quickCat) return false;
        if (!q) return quickCat !== 'all';
        return (
          m.name.toLowerCase().includes(q) ||
          m.code.toLowerCase().includes(q) ||
          m.buyerRoleOwner.toLowerCase().includes(q)
        );
      })
      .slice(0, 10);
  }, [activeMaterials, quickSearch, quickCat]);

  const catalogList = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return activeMaterials.filter((m) => {
      if (catalogCategory !== 'all' && m.category !== catalogCategory) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.code.toLowerCase().includes(q) ||
        m.buyerRoleOwner.toLowerCase().includes(q)
      );
    });
  }, [activeMaterials, catalogSearch, catalogCategory]);

  // Add material (duplicate increments existing row quantity!)
  const addOrIncrementMaterial = (matId: string, qtyToAdd = 1) => {
    const mat = state.materials.find((m) => m.id === matId);
    if (!mat) return;
    const addQty = Math.max(0.001, Number(qtyToAdd || 1));
    setLines((prev) => {
      const existingIdx = prev.findIndex((l) => l.materialId === matId);
      if (existingIdx >= 0) {
        const next = [...prev];
        const cur = next[existingIdx];
        const nextQty = Number((cur.qty + addQty).toFixed(3));
        next[existingIdx] = {
          ...cur,
          qty: nextQty,
          qtyReceived: kind === 'delivery' ? Number((cur.qtyReceived + addQty).toFixed(3)) : cur.qtyReceived,
        };
        setSelectedLineId(cur.lineId);
        return next;
      }
      const lineId = `LN-${Date.now().toString(36)}-${prev.length + 1}`;
      const resolved = resolveUnitPrice(mat, supplierId);
      setSelectedLineId(lineId);
      return [
        ...prev,
        {
          lineId,
          materialId: mat.id,
          qty: addQty,
          qtyOrdered: kind === 'delivery' ? 0 : addQty,
          qtyRemaining: kind === 'delivery' ? 0 : addQty,
          qtyReceived: addQty,
          qtyDelivered: addQty,
          unitPriceEur: resolved.price,
          hasDamage: false,
          discrepancyType: 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: '',
          note: '',
        },
      ];
    });
    setQuickSearch('');
    setShowSuggestions(false);
  };

  // Phase 4: Load articles automatically when selecting a linked Delivery / Order / Invoice in Claim mode
  const handleClaimLinkedDocChange = (docKey: string) => {
    setClaimLinkedDocKey(docKey);
    setClaimLinkedDeliveryId('');
    setClaimLinkedOrderId('');
    setClaimLinkedInvoiceId('');
    if (!docKey) return;
    const [prefix, id] = docKey.split(':');
    if (prefix === 'DEL') {
      const del = state.deliveries.find((d) => d.id === id);
      if (!del) return;
      setClaimLinkedDeliveryId(del.id);
      if (del.orderId) setClaimLinkedOrderId(del.orderId);
      if (del.siteId) setSiteId(del.siteId);
      if (del.supplierId) {
        setClaimPartyKind('supplier');
        setSupplierId(del.supplierId);
      }
      const docLines = getDocumentLines(del, state.materials);
      setLines(
        docLines.map((dl, idx) => ({
          lineId: `LN-${idx + 1}`,
          materialId: dl.materialId,
          qty: dl.qtyReceived || dl.qtyOrdered || 1,
          qtyOrdered: dl.qtyOrdered || dl.qtyReceived || 1,
          qtyRemaining: dl.qtyReceived || 1,
          qtyReceived: dl.qtyReceived || 1,
          qtyDelivered: dl.qtyReceived || dl.qtyOrdered || 1,
          unitPriceEur: dl.unitPriceEur,
          hasDamage: del.hasDamage,
          discrepancyType: del.hasDamage ? 'damaged_packaging' : 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: '',
          note: dl.note || '',
        }))
      );
      showToast(`Заредени ${docLines.length} позиции от доставка ${del.code}.`, 'ok');
    } else if (prefix === 'ORD') {
      const ord = state.orders.find((o) => o.id === id);
      if (!ord) return;
      setClaimLinkedOrderId(ord.id);
      setSiteId(ord.siteId);
      setClaimPartyKind('supplier');
      setSupplierId(ord.supplierId);
      const loaded = buildLinesFromOrder(ord.id);
      setLines(loaded);
      showToast(`Заредени ${loaded.length} позиции от поръчка ${ord.code}.`, 'ok');
    } else if (prefix === 'INV') {
      const inv = state.invoices.find((i) => i.id === id);
      if (!inv) return;
      setClaimLinkedInvoiceId(inv.id);
      if (inv.orderId) setClaimLinkedOrderId(inv.orderId);
      if (inv.deliveryId) setClaimLinkedDeliveryId(inv.deliveryId);
      if (inv.siteAllocations[0]?.siteId) setSiteId(inv.siteAllocations[0].siteId);
      setClaimPartyKind('supplier');
      setSupplierId(inv.supplierId);
      if (inv.lineItems && inv.lineItems.length > 0) {
        setLines(
          inv.lineItems.map((li, idx) => ({
            lineId: `LN-${idx + 1}`,
            materialId: li.materialId,
            qty: li.invoicedQty || li.receivedQty || 1,
            qtyOrdered: li.orderedQty,
            qtyRemaining: li.receivedQty,
            qtyReceived: li.receivedQty,
            qtyDelivered: li.receivedQty || li.invoicedQty,
            unitPriceEur: li.unitPriceEur,
            hasDamage: false,
            discrepancyType: 'price_variance',
            isPartialRoll: false,
            openRollPhotoName: '',
            reason: '',
            note: '',
          }))
        );
        showToast(`Заредени ${inv.lineItems.length} позиции от фактура ${inv.number}.`, 'ok');
      } else if (inv.orderId) {
        const loaded = buildLinesFromOrder(inv.orderId);
        setLines(loaded);
        showToast(`Заредени ${loaded.length} позиции от свързана поръчка по фактура ${inv.number}.`, 'ok');
      }
    }
  };

  const applyParsedWorkspaceDocument = (doc: UniversalParsedDocument): number => {
    const meta = doc.extractedMeta;
    let effectiveResolvedSupplierId = supplierId;
    if (meta.matchedSupplierId) {
      effectiveResolvedSupplierId = meta.matchedSupplierId;
      setSupplierId(meta.matchedSupplierId);
      setUnknownSupplierDraft(null);
      if (meta.matchedSupplierId !== supplierId) {
        setOrderId('');
      }
    } else if (meta.supplierName || meta.supplierEik) {
      const byHelper = matchSupplierFromInvoice(
        state.suppliers,
        meta.supplierName,
        meta.supplierEik
      );
      if (byHelper) {
        effectiveResolvedSupplierId = byHelper.id;
        setSupplierId(byHelper.id);
        setUnknownSupplierDraft(null);
        setAiSupplierModalOpen(false);
        setSupplierCreatedNotice(null);
        if (byHelper.id !== supplierId) {
          setOrderId('');
        }
      } else {
        const cleanEik = normalizeEikDigits(meta.supplierEik);
        effectiveResolvedSupplierId = '';
        setSupplierId('');
        setOrderId('');
        setSupplierCreatedNotice(null);
        setUnknownSupplierDraft({
          name: (meta.supplierName || `Доставчик ЕИК ${cleanEik}`).trim(),
          eik: cleanEik,
          vatNumber: meta.supplierVatNumber || (cleanEik ? `BG${cleanEik}` : undefined),
          registeredAddress: meta.supplierAddress,
          molName: meta.supplierMol,
          phone: meta.supplierPhone,
          email: meta.supplierEmail,
          bankName: meta.supplierBankName,
          iban: meta.supplierIban,
          bic: meta.supplierBic,
        });
        if ((kind === 'delivery' || kind === 'invoice') && can('create_supplier', 3)) {
          setAiSupplierFormError(null);
          setAiSupplierAllowChecksumOverride(false);
          setAiSupplierModalOpen(true);
        }
      }
    }

    if (meta.matchedSiteId && (!lockedSiteId || lockedSiteId === meta.matchedSiteId)) {
      setSiteId(meta.matchedSiteId);
      setSiteUnspecifiedWarning(false);
      const st = state.sites.find((s) => s.id === meta.matchedSiteId);
      if (meta.matchedWarehouseId) {
        setWarehouseId(meta.matchedWarehouseId);
      } else if (st?.warehouseId) {
        setWarehouseId(st.warehouseId);
      }
      if (st?.levels?.[0]?.code) setLevelCode(st.levels[0].code);
      const br = state.brigades.find((b) => b.siteId === meta.matchedSiteId && !b.archived);
      if (br) setBrigadeId(br.id);
    } else if (meta.matchedWarehouseId) {
      setWarehouseId(meta.matchedWarehouseId);
      setSiteUnspecifiedWarning(false);
    } else if (kind === 'delivery' || kind === 'invoice') {
      setSiteUnspecifiedWarning(true);
    }

    const prevOrd = orderId ? state.orders.find((o) => o.id === orderId) : undefined;
    const effectiveResolvedOrderId =
      effectiveResolvedSupplierId && prevOrd && prevOrd.supplierId === effectiveResolvedSupplierId
        ? prevOrd.id
        : '';
    if (!effectiveResolvedOrderId && orderId) {
      setOrderId('');
    }

    if (meta.docNumber) setInvoiceNumber(meta.docNumber);
    if (meta.docDate) {
      const iso = parseDateBgToIso(meta.docDate);
      if (iso) setDocDate(iso);
    }
    if (meta.priceMode === 'incl_vat') setInvoicePriceMode('incl_vat');

    const extraNotes: string[] = [];
    if (meta.plateNumber) extraNotes.push(`МПС: ${meta.plateNumber}`);
    if (meta.batchNo) extraNotes.push(`Партида: ${meta.batchNo}`);
    if (extraNotes.length > 0) {
      setReasonNote((prev) =>
        prev ? `${prev} · ${extraNotes.join(' · ')}` : extraNotes.join(' · ')
      );
    }

    if (doc.extractedLines.length > 0) {
      const ord = effectiveResolvedOrderId
        ? state.orders.find((o) => o.id === effectiveResolvedOrderId)
        : undefined;
      const ordLines = ord ? getDocumentLines(ord, state.materials) : [];
      const nextLines: WorkspaceLineDraft[] = doc.extractedLines.map((ln, idx) => {
        const strictMatch = matchInvoiceLineToCatalogStrict(
          {
            skuCode: ln.rawCode,
            rawDescription: ln.rawDescription,
            unit: ln.unit,
            confidencePct: ln.matchConfidence,
          },
          state
        );
        const mat = strictMatch.material;
        const ordLine = mat ? ordLines.find((ol) => ol.materialId === mat.id) : undefined;
        return {
          lineId: `UDR-${Date.now()}-${idx}`,
          materialId: mat?.id || '',
          vendorSkuCode: ln.rawCode,
          vendorDescription: ln.rawDescription,
          vendorUnit: ln.unit || mat?.unit || 'бр.',
          isServiceLine: strictMatch.isServiceLine,
          lineTotalOverrideEur: ln.lineTotalEur > 0 ? ln.lineTotalEur : undefined,
          qty: ln.quantity,
          qtyOrdered: ordLine?.qtyOrdered || 0,
          qtyRemaining: ordLine?.qtyOrdered || 0,
          qtyReceived: ln.quantity,
          qtyDelivered: ln.quantity,
          unitPriceEur: ln.unitPriceEur > 0 ? ln.unitPriceEur : mat?.unitPriceEur || 0,
          hasDamage: false,
          discrepancyType: 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: '',
          note: ln.originalCurrency === 'BGN' ? `От ${ln.originalUnitPrice} лв.` : '',
          aiRawDescription:
            ln.rawCode && !ln.rawDescription.includes(ln.rawCode)
              ? `${ln.rawCode} · ${ln.rawDescription}`
              : ln.rawDescription,
          aiConfidencePct: strictMatch.confidence,
          aiMappingSaved: false,
        };
      });
      setLines(nextLines);
      setSelectedLineId(nextLines[0]?.lineId || null);
      return nextLines.length;
    }
    return 0;
  };

  const handleSelectWorkspaceDocSheet = (sheetIdx: number) => {
    if (!activeScanItem?.parsedDoc) return;
    const nextDoc = selectSheetFromParsedDoc(activeScanItem.parsedDoc, sheetIdx, {
      materials: state.materials,
      kssMappingRules: state.kssMappingRules,
      suppliers: state.suppliers,
      subcontractors: state.subcontractors,
      sites: state.sites,
      warehouses: state.warehouses,
      companyProfile: state.settings.companyProfile,
    });
    setUploadedScanFiles((prev) =>
      prev.map((sf) => (sf.name === activeScanItem.name ? { ...sf, parsedDoc: nextDoc } : sf))
    );
    const count = applyParsedWorkspaceDocument(nextDoc);
    if (count > 0) {
      showToast(
        `Превключен лист „${nextDoc.sheets[sheetIdx]?.name || sheetIdx + 1}“ (${count} позиции).`,
        'ok'
      );
    }
  };

  // Phase 4 & 7: Handle universal file upload (PDF, Image, Excel, CSV, Word .docx, TXT)
  const handleAttachScanFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const added: Array<{
      name: string;
      url: string;
      isPdf: boolean;
      file?: File;
      parsedDoc?: UniversalParsedDocument;
    }> = [];
    let extractedCount = 0;
    try {
      for (let i = 0; i < fileList.length; i += 1) {
        const f = fileList[i];
        const parsedDoc = await readUniversalBusinessDocument(f, {
          catalogContext: {
            materials: state.materials,
            kssMappingRules: state.kssMappingRules,
            suppliers: state.suppliers,
            subcontractors: state.subcontractors,
            sites: state.sites,
            warehouses: state.warehouses,
            companyProfile: state.settings.companyProfile,
          },
        });
        const isVisual = parsedDoc.format === 'pdf' || parsedDoc.format === 'image';
        const url = isVisual ? URL.createObjectURL(f) : '';
        const isPdf = parsedDoc.format === 'pdf';
        if (i === 0) {
          extractedCount = applyParsedWorkspaceDocument(parsedDoc);
        }
        added.push({ name: f.name, url, isPdf, file: f, parsedDoc });
      }
      setUploadedScanFiles((prev) => [...prev, ...added]);
      setPhotos((prev) => [...prev, ...added.map((a) => a.name)]);
      setActiveScanIndex(uploadedScanFiles.length);
      if (kind === 'delivery') {
        setScanPaneOpen(true);
        setCatalogOpen(false);
      }
      showToast(
        extractedCount > 0
          ? `Документът ${added[0].name} е разчетен автоматично (${extractedCount} позиции).`
          : `Прикачени ${added.length} документа за преглед.`,
        'ok'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Грешка при четене на файла.';
      showToast(msg, 'err');
    }
  };

  // Phase 7: Real Gemini AI document parsing (Human-in-the-Loop — loads editable draft ONLY)
  const handleRunGeminiDocumentRead = async () => {
    if (!geminiConfigured) {
      setAiParseError('Gemini AI не е конфигуриран. Добавете API ключ в „Системни настройки“.');
      showToast('Конфигурирайте Gemini API ключ в „Системни настройки“.', 'warn');
      return;
    }
    const targetScan = activeScanItem;
    if (!targetScan) {
      showToast('Първо качете документ (PDF, Снимка, Excel, Word или CSV) в левия панел.', 'warn');
      return;
    }

    setAiReading(true);
    setAiParseError(null);
    try {
      let fileBase64: string | undefined;
      let mimeType: string | undefined;

      const uploadedMatch = uploadedScanFiles.find((f) => f.name === targetScan.name);
      const isVisual =
        !uploadedMatch?.parsedDoc ||
        uploadedMatch.parsedDoc.format === 'pdf' ||
        uploadedMatch.parsedDoc.format === 'image';

      if (isVisual) {
        if (uploadedMatch?.file) {
          const enc = await fileToBase64(uploadedMatch.file);
          fileBase64 = enc.base64;
          mimeType = enc.mimeType;
        } else if (targetScan.url) {
          const enc = await urlToBase64(targetScan.url, targetScan.name);
          fileBase64 = enc.base64;
          mimeType = enc.mimeType;
        }
      }

      const parsed = await aiAnalyzeInvoiceOrReceipt({
        config: geminiConfig,
        fileBase64,
        mimeType,
        fileName: targetScan.name,
        textHint:
          uploadedMatch?.parsedDoc?.extractedText ||
          (!fileBase64 && sourceRampDelivery
            ? `Рампа протокол ${sourceRampDelivery.code}: ${sourceRampDelivery.coarseSummary || ''}. Файл: ${targetScan.name}`
            : undefined),
        materials: state.materials,
        suppliers: state.suppliers,
        companyProfile: state.settings.companyProfile,
      });

      setAiParseResult(parsed);

      const rec = reconcileParsedInvoiceWithState(
        parsed,
        {
          supplierId,
          orderId,
          siteId,
          warehouseId,
          lockedSiteId,
        },
        {
          suppliers: state.suppliers,
          orders: state.orders,
          sites: state.sites,
          warehouses: state.warehouses,
          materials: state.materials,
          kssMappingRules: state.kssMappingRules,
          brigades: state.brigades,
          companyProfile: state.settings.companyProfile,
        }
      );

      setSupplierId(rec.supplierId);
      setUnknownSupplierDraft(rec.unknownSupplierDraft);
      setSupplierCreatedNotice(null);
      if (rec.unknownSupplierDraft && can('create_supplier', 3)) {
        setAiSupplierFormError(null);
        setAiSupplierAllowChecksumOverride(false);
        setAiSupplierModalOpen(true);
      } else {
        setAiSupplierModalOpen(false);
      }
      setOrderId(rec.orderId);
      setSiteId(rec.siteId);
      setWarehouseId(rec.warehouseId);
      if (rec.levelCode !== undefined) setLevelCode(rec.levelCode);
      if (rec.brigadeId) setBrigadeId(rec.brigadeId);
      setSiteUnspecifiedWarning(rec.siteUnspecifiedWarning);
      ensureTopBannersVisible(true);

      if (rec.documentNumber) setInvoiceNumber(rec.documentNumber);
      if (rec.docDateIso) setDocDate(rec.docDateIso);
      if (parsed.notes) {
        setReasonNote((prev) => prev || parsed.notes || '');
      }

      if (rec.mappedLines.length > 0) {
        const nextLines: WorkspaceLineDraft[] = rec.mappedLines.map((ml, idx) => ({
          lineId: `AI-${Date.now()}-${idx}`,
          materialId: ml.materialId,
          vendorSkuCode: ml.vendorSkuCode,
          vendorDescription: ml.vendorDescription,
          vendorUnit: ml.vendorUnit,
          isServiceLine: ml.isServiceLine,
          lineTotalOverrideEur: ml.lineTotalEur,
          qty: ml.qty,
          qtyOrdered: ml.qtyOrdered,
          qtyRemaining: ml.qtyRemaining,
          qtyReceived: ml.qtyReceived,
          qtyDelivered: ml.qtyReceived,
          unitPriceEur: ml.unitPriceEur,
          hasDamage: false,
          discrepancyType: 'shortage',
          isPartialRoll: false,
          openRollPhotoName: '',
          reason: '',
          note:
            ml.originalCurrency === 'BGN' && ml.originalUnitPrice
              ? `От ${ml.originalUnitPrice} лв.`
              : '',
          aiRawDescription: ml.aiRawDescription,
          aiConfidencePct: ml.aiConfidencePct,
          aiMappingSaved: false,
        }));
        setLines(nextLines);
        setSelectedLineId(nextLines[0]?.lineId || null);
      }

      showToast(
        parsed.lowConfidenceWarning
          ? `AI разчете ${parsed.items.length} реда (точност ${parsed.confidencePct}% < 92%). Проверете внимателно преди запис.`
          : `AI разчете ${parsed.items.length} реда с точност ${parsed.confidencePct}%. Прегледайте и потвърдете.`,
        parsed.lowConfidenceWarning ? 'warn' : 'ok'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Грешка при AI разчитане на документа.';
      setAiParseError(msg);
      showToast(msg, 'err');
    } finally {
      setAiReading(false);
    }
  };

  const handleConfirmCreateSupplierFromModal = async () => {
    if (!unknownSupplierDraft) return;
    setAiSupplierFormError(null);
    const check = validateSupplierDraftForConfirmation(
      unknownSupplierDraft,
      state.suppliers,
      state.settings.companyProfile,
      { allowInvalidChecksum: aiSupplierAllowChecksumOverride }
    );
    if (!check.ok) {
      setAiSupplierFormError(
        check.errorBg || 'Проверете въведените данни за доставчика преди потвърждение.'
      );
      return;
    }

    const created = await runMutation(
      (eng, rawCtx) =>
        confirmAiUnknownSupplierCreation({
          engine: eng,
          ctx: rawCtx,
          draft: unknownSupplierDraft,
          existingSuppliers: state.suppliers,
          companyProfile: state.settings.companyProfile,
          defaultPaymentTermsDays: state.settings.defaultPaymentTermsDays || 30,
          aiModel: aiParseResult?.model || geminiConfig.model,
          aiConfidencePct: aiParseResult?.confidencePct,
          allowInvalidChecksum: aiSupplierAllowChecksumOverride,
        }),
      `Доставчикът „${unknownSupplierDraft.name.trim()}“ (ЕИК ${check.cleanEik}) е създаден и избран във фактурата.`
    );
    if (created) {
      setSupplierId(created.id);
      setUnknownSupplierDraft(null);
      setOrderId('');
      setAiSupplierModalOpen(false);
      setAiSupplierFormError(null);
      setAiSupplierAllowChecksumOverride(false);
      setSupplierCreatedNotice({
        code: created.code || created.id,
        name: created.name,
        eik: created.eik,
      });
    }
  };

  const handleQuickCreateMaterialForLine = async (line: WorkspaceLineDraft) => {
    const activeBuyer = state.users.find((u) => u.role === 'buyer' && u.active !== false && !u.archived);
    if (!activeBuyer) {
      showToast('Няма активен потребител с роля „Баер ПТО“ за завеждане на нов артикул.', 'warn');
      return;
    }
    const name = (line.vendorDescription || line.aiRawDescription || '').trim();
    if (!name) return;
    const unit = (line.vendorUnit || 'бр.').trim();
    const created = await runMutation(
      (eng, ctx) =>
        eng.createMaterial(ctx, {
          name,
          itemKind: 'material',
          category: 'materials',
          unit,
          unitPriceEur: Math.max(0.01, Number(toNetUnitPriceEur(line.unitPriceEur).toFixed(2))),
          buyerUserId: activeBuyer.id,
          buyerRoleOwner: activeBuyer.name,
          consumptionNormPerM2: 1,
        }),
      `Артикулът „${name}“ е добавен в номенклатурата и свързан с реда.`
    );
    if (created) {
      updateLineField(line.lineId, {
        materialId: created.id,
        aiMappingSaved: true,
      });
    }
  };

  const handleOrderSelectionChange = (nextOrderId: string) => {
    setOrderId(nextOrderId);
    if (!nextOrderId) {
      setLines((prev) =>
        prev.map((l) => ({
          ...l,
          qtyOrdered: 0,
          qtyRemaining: 0,
        }))
      );
      return;
    }
    const ord = state.orders.find((o) => o.id === nextOrderId);
    if (!ord) return;
    setSupplierId(ord.supplierId);
    setUnknownSupplierDraft(null);
    setAiSupplierModalOpen(false);
    setSupplierCreatedNotice(null);
    setSiteId(ord.siteId);
    setSiteUnspecifiedWarning(false);
    const ordSite = state.sites.find((s) => s.id === ord.siteId);
    if (ordSite?.warehouseId) setWarehouseId(ordSite.warehouseId);
    const loaded = buildLinesFromOrder(nextOrderId);
    setLines(loaded);
    setSelectedLineId(loaded[0]?.lineId || null);
    showToast(`Заредени ${loaded.length} отворени позиции от поръчка ${ord.code}.`, 'ok');
  };

  const updateLineField = (lineId: string, patch: Partial<WorkspaceLineDraft>) => {
    setLines((prev) => prev.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l)));
  };

  const removeLine = (lineId: string) => {
    setLines((prev) => prev.filter((l) => l.lineId !== lineId));
  };

  const handleAddFromCatalog = () => {
    const entries = Object.entries(catalogSelection).filter(([, q]) => q > 0);
    if (entries.length === 0) {
      showToast('Маркирайте поне един артикул в каталога.', 'warn');
      return;
    }
    entries.forEach(([matId, q]) => addOrIncrementMaterial(matId, q));
    setCatalogSelection({});
    showToast(`Добавени ${entries.length} артикула от каталога.`, 'ok');
  };

  const claimNeedsPhoto =
    kind === 'claim' &&
    claimSubMode === 'claim' &&
    lines.some(
      (l) => l.discrepancyType === 'damaged_packaging' || l.discrepancyType === 'defective_material'
    );

  // Live 100% real Checks Tab items
  const liveChecks = useMemo(() => {
    const checks: Array<{ ok: boolean; tone: 'green' | 'amber' | 'red'; text: string }> = [];
    checks.push({
      ok: Boolean(siteId),
      tone: siteId ? 'green' : 'red',
      text: siteId
        ? `Обектът е избран: ${activeSite?.name || siteId}${levelCode ? ` · Ниво ${levelCode}` : ''}.`
        : 'Не е избран строителен обект.',
    });
    checks.push({
      ok: lines.length > 0,
      tone: lines.length > 0 ? 'green' : 'red',
      text:
        lines.length > 0
          ? `Добавени са ${lines.length} номенклатурни позиции (без дубликати).`
          : 'Няма добавени редове - потърсете материал или отворете Каталог материали.',
    });
    const invalidQty = enrichedLines.some(
      (r) => (kind === 'delivery' ? r.line.qtyReceived < 0 : r.line.qty <= 0)
    );
    checks.push({
      ok: !invalidQty,
      tone: invalidQty ? 'red' : 'green',
      text: invalidQty
        ? 'Има редове с невалидно количество (≤ 0).'
        : 'Всички количества са валидни.',
    });
    if (kind === 'request' && uniqueBuyers.length > 0) {
      checks.push({
        ok: true,
        tone: 'green',
        text: `Автоматично маршрутизиране по Баер групи: Насочена към ${uniqueBuyers.length} Баер${uniqueBuyers.length === 1 ? '' : 'а'} (${uniqueBuyers.join(', ')}).`,
      });
    }
    if (kind === 'delivery' && !linkedOrder) {
      checks.push({
        ok: false,
        tone: 'red',
        text: 'Доставка без поръчка - маркира се за проверка от ОКД.',
      });
    }
    if (kind === 'delivery' && threeWayEval) {
      checks.push({
        ok: !threeWayEval.isMismatch,
        tone: threeWayEval.isMismatch ? 'red' : 'green',
        text: threeWayEval.isMismatch
          ? `${threeWayEval.badgeLabel}: ${threeWayEval.reasons.join(' | ')}`
          : 'Тройна сверка (Поръчка = Приемане = Фактура): 100% съвпада.',
      });
    }
    if (kind === 'transfer') {
      if (transferSubMode === 'internal_transfer' && fromWarehouseId === toWarehouseId) {
        checks.push({
          ok: false,
          tone: 'red',
          text: 'Изходящият и входящият склад не може да съвпадат.',
        });
      }
      if (transferSubMode === 'return_supplier' && !supplierId) {
        checks.push({
          ok: false,
          tone: 'red',
          text: 'Изберете доставчик за връщане на материалите.',
        });
      }
    }
    if (kind === 'claim' && claimSubMode === 'claim') {
      const hasParty = claimPartyKind === 'supplier' ? Boolean(supplierId) : Boolean(subcontractorId);
      checks.push({
        ok: hasParty,
        tone: hasParty ? 'green' : 'red',
        text: hasParty
          ? 'Контрагентът за рекламацията е посочен.'
          : 'Задължително изберете контрагент (доставчик или подизпълнител).',
      });
      if (claimNeedsPhoto) {
        checks.push({
          ok: photos.length > 0,
          tone: photos.length > 0 ? 'green' : 'red',
          text:
            photos.length > 0
              ? `Прикачени са ${photos.length} снимки за доказателство на повредата.`
              : 'Задължително прикачете снимка при повредена опаковка или некачествен материал.',
        });
      }
    }
    if (hardBlockedCount > 0) {
      checks.push({
        ok: false,
        tone: 'amber',
        text:
          kind === 'transfer' || (kind === 'claim' && claimSubMode === 'scrap')
            ? `${hardBlockedCount} ред(а) надвишават наличността в изходящия склад.`
            : `${hardBlockedCount} ред(а) надвишават лимита или наличността и ще изчакат одобрение от ОКД, докато останалите ${lines.length - hardBlockedCount} валидни реда се запишат.`,
      });
    } else if (softWarningCount > 0) {
      checks.push({
        ok: true,
        tone: 'amber',
        text: `${softWarningCount} ред(а) са с предупреждение (записват се в одитната история).`,
      });
    } else if (lines.length > 0) {
      checks.push({
        ok: true,
        tone: 'green',
        text: 'Всички редове са в рамките на наличностите и лимитите.',
      });
    }
    return checks;
  }, [
    siteId,
    activeSite,
    levelCode,
    lines.length,
    enrichedLines,
    kind,
    uniqueBuyers,
    linkedOrder,
    threeWayEval,
    transferSubMode,
    fromWarehouseId,
    toWarehouseId,
    supplierId,
    claimSubMode,
    claimPartyKind,
    subcontractorId,
    claimNeedsPhoto,
    photos.length,
    hardBlockedCount,
    softWarningCount,
  ]);

  // Related live audit logs
  const relatedAuditLogs = useMemo(() => {
    return state.auditLogs
      .filter((a) => !siteId || a.siteId === siteId || (lastSavedDocId && a.entityId === lastSavedDocId))
      .slice(0, 20);
  }, [state.auditLogs, siteId, lastSavedDocId]);

  const titleByKind: Record<ErpWorkspaceDocKind, { heading: string; cta: string; sub: string }> = {
    request: {
      heading: isEditMode ? `Редакция на заявка ${docNumberPreview}` : 'Заявка за материали',
      cta: isEditMode ? 'Запази промените' : 'Подай заявката',
      sub: 'Общ документ за обекта · Автоматично разпределение по баери и КСС контрол',
    },
    order: {
      heading: isEditMode ? `Редакция на поръчка ${docNumberPreview}` : 'Поръчка към доставчик',
      cta: isEditMode ? 'Запази промените' : 'Издай поръчка',
      sub: 'Договорни цени в EUR · Проверка на наличности в Централен склад и Буфер',
    },
    delivery: {
      heading: isEditMode ? `Редакция на доставка ${docNumberPreview}` : 'Заприхождаване и фактуриране',
      cta: isEditMode ? 'Запази промените' : 'Заприходи доставката',
      sub: 'Зареждане от поръчка · Тройна сверка · Вграден преглед на прикачен документ',
    },
    invoice: {
      heading: isEditMode ? `Редакция на фактура ${docNumberPreview}` : 'Входяща фактура и тройна сверка',
      cta: isEditMode ? 'Запази промените' : 'Запиши фактурата',
      sub: 'Пълна редакция на позиции, количества, единични цени, ДДС режим и обектово разпределение',
    },
    issue: {
      heading: 'Изписване към бригада',
      cta: 'Потвърди изписването',
      sub: 'Контрол на складовите наличности и КСС лимитите по редове',
    },
    transfer: {
      heading:
        transferSubMode === 'return_buffer'
          ? 'Връщане в Свободен буфер'
          : transferSubMode === 'return_supplier'
            ? 'Връщане към доставчик'
            : 'Складов трансфер',
      cta:
        transferSubMode === 'return_buffer'
          ? 'Заприходи в Буфер'
          : transferSubMode === 'return_supplier'
            ? 'Потвърди връщането'
            : twoStepTransfer
              ? 'Изпрати в транзит'
              : 'Изпълни трансфера',
      sub: 'Проверка на наличността в изходящия склад · Отворени ролки и остатъци',
    },
    claim: {
      heading: isEditMode
        ? `Редакция на рекламация ${docNumberPreview}`
        : claimSubMode === 'scrap'
          ? 'Протокол за брак и фира'
          : 'Протокол за рекламация',
      cta: isEditMode
        ? 'Запази промените'
        : claimSubMode === 'scrap'
          ? 'Отпиши бракуваните позиции'
          : 'Регистрирай рекламация',
      sub:
        claimSubMode === 'scrap'
          ? 'Отписване от склад по реална себестойност със снимкови доказателства'
          : 'Автоматично изчисление на претенцията в EUR от позициите и свързания документ',
    },
  };

  // Save Draft handler
  const handleSaveDraft = async () => {
    if (lines.length === 0) {
      showToast('Добавете поне един ред преди запазване на чернова.', 'warn');
      return;
    }
    if (kind === 'request') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.createRequest(ctx, {
            siteId,
            brigadeId,
            neededDate,
            levelCode: levelCode || undefined,
            stageId: stageId || undefined,
            status: 'draft',
            comment: reasonNote || `Чернова заявка (${lines.length} поз.)`,
            items: lines.map((l) => ({
              materialId: l.materialId,
              qtyRequested: l.qty,
              unitPriceEur: l.unitPriceEur,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              note: l.note,
            })),
          }),
        'Заявката е запазена като Чернова.'
      );
      if (res) {
        setDocStatusLabel('Чернова (запазена)');
        setDocNumberPreview(res.code);
        setLastSavedDocId(res.id);
      }
      return;
    }
    if (kind === 'order') {
      if (!supplierId) {
        showToast('Изберете доставчик за черновата на поръчката.', 'warn');
        return;
      }
      const res = await runMutation(
        (eng, ctx) =>
          eng.createOrder(ctx, {
            requestIds: initialRequestIds,
            supplierId,
            siteId,
            status: 'draft',
            items: lines.map((l) => ({
              materialId: l.materialId,
              quantity: l.qty,
              unitPriceEur: l.unitPriceEur,
              siteId,
            })),
          }),
        'Поръчката е запазена като Чернова.'
      );
      if (res) {
        setDocStatusLabel('Чернова (запазена)');
        setDocNumberPreview(res.code);
        setLastSavedDocId(res.id);
      }
      return;
    }
    if (kind === 'issue') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.issueMaterialsMultiLine(ctx, {
            siteId,
            warehouseId,
            brigadeId,
            levelCode: levelCode || undefined,
            stageId: stageId || undefined,
            status: 'draft',
            reason: reasonNote || 'Чернова на изписване',
            items: lines.map((l) => ({
              materialId: l.materialId,
              quantity: l.qty,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              note: l.note,
            })),
          }),
        'Изписването е запазено като Чернова.'
      );
      if (res) {
        setDocStatusLabel('Чернова (запазена)');
        setDocNumberPreview(res.issueDoc.code);
        setLastSavedDocId(res.issueDoc.id);
      }
      return;
    }
    const activeDraftKey = `arteks_erp_doc_draft_v1:${kind}:${
      kind === 'transfer' ? transferSubMode : kind === 'claim' ? claimSubMode : 'main'
    }:${siteId}`;
    const draftPayload = {
      kind,
      subMode: kind === 'transfer' ? transferSubMode : kind === 'claim' ? claimSubMode : undefined,
      siteId,
      warehouseId,
      fromWarehouseId,
      toWarehouseId,
      supplierId,
      invoiceNumber,
      reasonNote,
      lines,
      savedAt: new Date().toISOString(),
    };
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(activeDraftKey, JSON.stringify(draftPayload));
      } catch {
        // Ignore storage quota error
      }
    }
    if (can('update_settings', 10)) {
      await runMutation(
        (eng, ctx) =>
          eng.updateGlobalSettings(ctx, {
            savedDocumentDrafts: {
              ...(state.settings.savedDocumentDrafts || {}),
              [activeDraftKey]: draftPayload,
            },
          }),
        ''
      );
    }
    setDocStatusLabel('Чернова (запазена)');
    const docDraftMsg =
      kind === 'delivery'
        ? 'Черновата на доставката е запазена успешно.'
        : kind === 'transfer'
          ? transferSubMode === 'return_buffer'
            ? 'Черновата за връщане в буфер е запазена успешно.'
            : transferSubMode === 'return_supplier'
              ? 'Черновата за връщане към доставчик е запазена успешно.'
              : 'Черновата на вътрешния трансфер е запазена успешно.'
          : claimSubMode === 'scrap'
            ? 'Черновата на протокола за брак е запазена успешно.'
            : 'Черновата на рекламацията е запазена успешно.';
    showToast(docDraftMsg, 'ok');
  };

  // Final confirmed submit handler (called from the small Confirmation Modal)
  const handleFinalSubmit = async () => {
    if (lines.length === 0) return;

    if (isEditMode && editDocumentId) {
      if (kind === 'request') {
        const res = await runMutation(
          (eng, ctx) =>
            eng.updateRequestFull(ctx, {
              requestId: editDocumentId,
              siteId,
              brigadeId,
              neededDate,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              comment: reasonNote || `Заявка (${lines.length} поз.)`,
              attachmentName: photos[0] || undefined,
              items: lines.map((l) => ({
                materialId: l.materialId,
                qtyRequested: l.qty,
                unitPriceEur: l.unitPriceEur,
                levelCode: levelCode || undefined,
                stageId: stageId || undefined,
                note: l.note,
                reason: softOverrideReason || l.reason || undefined,
              })),
            }),
          `Промените по заявка ${docNumberPreview} са запазени.`
        );
        if (res) {
          setConfirmModalOpen(false);
          onBack();
        }
        return;
      }

      if (kind === 'order') {
        const res = await runMutation(
          (eng, ctx) =>
            eng.updateOrderFull(ctx, {
              orderId: editDocumentId,
              siteId,
              supplierId,
              items: isFinancialLocked
                ? undefined
                : lines.map((l) => ({
                    materialId: l.materialId,
                    quantity: l.qty,
                    unitPriceEur: l.unitPriceEur,
                    siteId,
                  })),
            }),
          `Промените по поръчка ${docNumberPreview} са запазени.`
        );
        if (res) {
          setConfirmModalOpen(false);
          onBack();
        }
        return;
      }

      if (kind === 'delivery') {
        const res = await runMutation(
          (eng, ctx) =>
            eng.updateDeliveryFull(ctx, {
              deliveryId: editDocumentId,
              siteId,
              toWarehouseId: warehouseId,
              supplierId: supplierId || undefined,
              orderId: orderId || undefined,
              invoiceNumber: invoiceNumber.trim() || undefined,
              hasDamage: lines.some((l) => l.hasDamage),
              damageNotes: reasonNote || undefined,
              photoNames: photos,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              physicalOriginalReceived: receiptPhase === 'phase2_original',
              items: isFinancialLocked
                ? undefined
                : lines.map((l) => ({
                    materialId: l.materialId,
                    qtyExpected: l.qtyOrdered > 0 ? l.qtyOrdered : l.qtyReceived,
                    qtyReceived: l.qtyReceived,
                    unitPriceEur: Number(toNetUnitPriceEur(l.unitPriceEur).toFixed(2)),
                    hasDamage: l.hasDamage,
                    reason: l.reason || undefined,
                    note: l.note || undefined,
                    levelCode: levelCode || undefined,
                    stageId: stageId || undefined,
                  })),
            }),
          `Промените по доставка ${docNumberPreview} са запазени.`
        );
        if (res) {
          setConfirmModalOpen(false);
          onBack();
        }
        return;
      }

      if (kind === 'invoice') {
        if (!isFinancialLocked && !supplierId) {
          showToast('Изберете или създайте доставчика с 1 клик преди запис на фактурата.', 'warn');
          setConfirmModalOpen(false);
          return;
        }
        const res = await runMutation(
          (eng, ctx) =>
            eng.updateInvoiceFull(ctx, {
              invoiceId: editDocumentId,
              number: invoiceNumber.trim() || docNumberPreview,
              supplierId: isFinancialLocked ? undefined : supplierId,
              orderId: isFinancialLocked ? undefined : linkedOrder?.id || undefined,
              deliveryId: isFinancialLocked ? undefined : claimLinkedDeliveryId || undefined,
              docType: isFinancialLocked ? undefined : invoiceDocType,
              priceMode: isFinancialLocked ? undefined : invoicePriceMode,
              vatRegime: isFinancialLocked ? undefined : invoiceVatRegime,
              issuedAt: docDate,
              totalAmountEur: isFinancialLocked ? undefined : rawLinesEnteredTotal,
              invoiceQty: isFinancialLocked
                ? undefined
                : Number(
                    lines
                      .reduce((s, l) => s + Number(l.qtyReceived || l.qty || 0), 0)
                      .toFixed(3)
                  ),
              siteAllocations: isFinancialLocked ? undefined : [{ siteId, pct: 100 }],
              physicalOriginalReceived: receiptPhase === 'phase2_original',
              notes: reasonNote || undefined,
              lineItems: isFinancialLocked
                ? undefined
                : enrichedLines.map((r) => {
                    const netUnit = Number(toNetUnitPriceEur(r.line.unitPriceEur).toFixed(4));
                    const q = Number(r.line.qtyReceived || r.line.qty || 0);
                    return {
                      materialId:
                        r.line.materialId ||
                        r.line.vendorSkuCode ||
                        (r.line.isServiceLine ? 'SERVICE' : 'UNMAPPED'),
                      materialName:
                        r.mat?.name ||
                        r.line.vendorDescription ||
                        r.line.aiRawDescription ||
                        r.line.materialId ||
                        'Позиция',
                      unit: r.mat?.unit || r.line.vendorUnit || 'бр.',
                      orderedQty: linkedOrder ? r.line.qtyOrdered : q,
                      receivedQty: q,
                      invoicedQty: q,
                      unitPriceEur: netUnit,
                      totalEur:
                        invoicePriceMode === 'incl_vat'
                          ? Number((q * netUnit).toFixed(2))
                          : r.lineTotalEur,
                    };
                  }),
            }),
          `Промените по фактура ${docNumberPreview} са запазени.`
        );
        if (res) {
          setConfirmModalOpen(false);
          onBack();
        }
        return;
      }

      if (kind === 'claim') {
        const res = await runMutation(
          (eng, ctx) =>
            eng.updateClaimFull(ctx, {
              claimId: editDocumentId,
              siteId,
              supplierId: claimPartyKind === 'supplier' ? supplierId : undefined,
              subcontractorId: claimPartyKind === 'subcontractor' ? subcontractorId : undefined,
              brigadeId: brigadeId || undefined,
              deliveryId: claimLinkedDeliveryId || undefined,
              orderId: claimLinkedOrderId || undefined,
              invoiceId: claimLinkedInvoiceId || undefined,
              reason: reasonNote || undefined,
              holdPayment: claimHoldPayment,
              photoNames: photos,
              resolutionType: claimSettlement,
              items: lines.map((l) => ({
                materialId: l.materialId,
                qtyClaimed: l.qty,
                unitPriceEur: l.unitPriceEur,
                discrepancyType: l.discrepancyType,
                note: l.note || undefined,
              })),
            }),
          `Промените по рекламация ${docNumberPreview} са запазени.`
        );
        if (res) {
          setConfirmModalOpen(false);
          onBack();
        }
        return;
      }
    }

    if (kind === 'invoice') {
      if (!supplierId) {
        showToast('Изберете или създайте доставчика с 1 клик преди запис на фактурата.', 'warn');
        setConfirmModalOpen(false);
        return;
      }
      const res = await runMutation(
        (eng, rawCtx) => {
          const ctx = aiParseResult
            ? {
                ...rawCtx,
                aiAssisted: true,
                aiModel: aiParseResult.model,
                aiConfidencePct: aiParseResult.confidencePct,
              }
            : rawCtx;
          return eng.createInvoiceWith3WayMatch(ctx, {
            number: invoiceNumber.trim() || 'AUTO',
            supplierId,
            orderId: linkedOrder?.id || undefined,
            deliveryId: claimLinkedDeliveryId || undefined,
            invoiceQty: Number(
              lines.reduce((s, l) => s + Number(l.qtyReceived || l.qty || 0), 0).toFixed(3)
            ),
            totalAmountEur: rawLinesEnteredTotal,
            docType: invoiceDocType,
            priceMode: invoicePriceMode,
            vatRegime: invoiceVatRegime,
            issuedAt: docDate,
            siteAllocations: [{ siteId, pct: 100 }],
            aiExtracted: Boolean(aiParseResult),
            receiptPhase,
            physicalOriginalReceived: receiptPhase === 'phase2_original',
            lineItems: enrichedLines.map((r) => {
              const netUnit = Number(toNetUnitPriceEur(r.line.unitPriceEur).toFixed(4));
              const q = Number(r.line.qtyReceived || r.line.qty || 0);
              return {
                materialId:
                  r.line.materialId ||
                  r.line.vendorSkuCode ||
                  (r.line.isServiceLine ? 'SERVICE' : 'UNMAPPED'),
                materialName:
                  r.mat?.name ||
                  r.line.vendorDescription ||
                  r.line.aiRawDescription ||
                  r.line.materialId ||
                  'Позиция',
                unit: r.mat?.unit || r.line.vendorUnit || 'бр.',
                orderedQty: linkedOrder ? r.line.qtyOrdered : q,
                receivedQty: q,
                invoicedQty: q,
                unitPriceEur: netUnit,
                totalEur:
                  invoicePriceMode === 'incl_vat'
                    ? Number((q * netUnit).toFixed(2))
                    : r.lineTotalEur,
              };
            }),
          });
        },
        `Фактура ${invoiceNumber.trim() || ''} е записана успешно.`
      );
      if (res) {
        setConfirmModalOpen(false);
        onBack();
      }
      return;
    }

    if (kind === 'request') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.createRequest(ctx, {
            siteId,
            brigadeId,
            neededDate,
            levelCode: levelCode || undefined,
            stageId: stageId || undefined,
            status: 'new',
            comment: reasonNote || `Многоредова заявка (${lines.length} поз.)`,
            items: lines.map((l) => ({
              materialId: l.materialId,
              qtyRequested: l.qty,
              unitPriceEur: l.unitPriceEur,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              note: l.note,
              reason: softOverrideReason || l.reason || undefined,
            })),
          }),
        `Многоредова заявка (${lines.length} поз.) е подадена към ПТО.`
      );
      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:transfer:${transferSubMode}:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        setDocStatusLabel('Подадена');
        setDocNumberPreview(res.code);
        setLastSavedDocId(res.id);
        onBack();
      }
      return;
    }

    if (kind === 'order') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.createOrder(ctx, {
            requestIds: initialRequestIds,
            supplierId,
            siteId,
            status: 'sent',
            items: lines.map((l) => ({
              materialId: l.materialId,
              quantity: l.qty,
              unitPriceEur: l.unitPriceEur,
              siteId,
            })),
          }),
        `Поръчка (${lines.length} поз.) е издадена към доставчика.`
      );
      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:transfer:${transferSubMode}:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        setDocStatusLabel('Изпратена');
        setDocNumberPreview(res.code);
        setLastSavedDocId(res.id);
        onBack();
      }
      return;
    }

    if (kind === 'delivery') {
      if (alsoCreateInvoice && !supplierId) {
        setConfirmModalOpen(false);
        if (unknownSupplierDraft && can('create_supplier', 3)) {
          setAiSupplierFormError(null);
          setAiSupplierModalOpen(true);
          showToast('Потвърдете новия доставчик в прозореца или изберете доставчик ръчно.', 'warn');
        } else {
          showToast('Изберете доставчик от справочника преди запис на фактурата.', 'warn');
        }
        return;
      }
      const res = await runMutation(async (eng, rawCtx) => {
        const ctx = aiParseResult
          ? {
              ...rawCtx,
              aiAssisted: true,
              aiModel: aiParseResult.model,
              aiConfidencePct: aiParseResult.confidencePct,
            }
          : rawCtx;
        // Отделни детерминирани ключове за стъпките на общия запис (без сблъсък на idempotency key)
        const deliveryCtx = { ...ctx, idempotencyKey: `${ctx.idempotencyKey}:DELIVERY` };
        const invoiceCtx = { ...ctx, idempotencyKey: `${ctx.idempotencyKey}:INVOICE` };

        // При потвърден от оператора запис на заприхождаване: ако има нови физически материали без catalog ID,
        // ги завеждаме автоматично (а транспортните услуги не влизат във физическия склад, само във фактурата).
        const resolvedMatIdByLineId = new Map<string, string>();
        const activeBuyer = state.users.find(
          (u) => u.role === 'buyer' && u.active !== false && !u.archived
        );
        for (let idx = 0; idx < lines.length; idx += 1) {
          const l = lines[idx];
          const isSvc =
            Boolean(l.isServiceLine) ||
            isTransportOrServiceDescription(
              l.vendorDescription || l.aiRawDescription || '',
              l.vendorUnit
            );
          if (isSvc) continue;
          if (l.materialId) {
            resolvedMatIdByLineId.set(l.lineId, l.materialId);
            continue;
          }
          if (can('create_material', 3) && activeBuyer) {
            const matName = (l.vendorDescription || l.aiRawDescription || `Артикул ${idx + 1}`).trim();
            const createdMat = await eng.createMaterial(
              { ...ctx, idempotencyKey: `${ctx.idempotencyKey}:MAT:${idx}` },
              {
                name: matName,
                itemKind: 'material',
                category: 'materials',
                unit: (l.vendorUnit || 'бр.').trim(),
                unitPriceEur: Math.max(0.01, Number(toNetUnitPriceEur(l.unitPriceEur).toFixed(2))),
                buyerUserId: activeBuyer.id,
                buyerRoleOwner: activeBuyer.name,
                consumptionNormPerM2: 1,
              }
            );
            resolvedMatIdByLineId.set(l.lineId, createdMat.id);
          } else {
            throw new Error(
              `Ред ${idx + 1} („${l.vendorDescription || l.aiRawDescription || ''}“) не е свързан с артикул от номенклатурата. Изберете съответствие от каталога преди заприхождаване.`
            );
          }
        }

        const physicalLines = lines.filter((l) => resolvedMatIdByLineId.has(l.lineId));
        const alreadySaved =
          createdDeliveryId && createdDeliveryRef.current?.id === createdDeliveryId
            ? createdDeliveryRef.current
            : null;
        const delRes = alreadySaved
          ? { delivery: alreadySaved }
          : physicalLines.length > 0
            ? await eng.confirmDelivery(deliveryCtx, {
                orderId: linkedOrder?.id || undefined,
                supplierId: supplierId || undefined,
                toWarehouseId: warehouseId,
                siteId,
                levelCode: levelCode || undefined,
                stageId: stageId || undefined,
                invoiceNumber: invoiceNumber.trim() || undefined,
                sourceRampDeliveryId: sourceRampDelivery?.id,
                receiptPhase,
                physicalOriginalReceived: receiptPhase === 'phase2_original',
                hasDamage: physicalLines.some((l) => l.hasDamage),
                damageNotes: physicalLines
                  .filter((l) => l.hasDamage || l.reason)
                  .map((l) => l.reason || 'Щета')
                  .join('; '),
                photoNames: photos,
                autoCreateClaims: false,
                items: physicalLines.map((l) => ({
                  materialId: resolvedMatIdByLineId.get(l.lineId) || l.materialId,
                  qtyExpected: linkedOrder && l.qtyOrdered > 0 ? l.qtyOrdered : l.qtyReceived,
                  qtyReceived: l.qtyReceived,
                  unitPriceEur: Number(toNetUnitPriceEur(l.unitPriceEur).toFixed(4)),
                  hasDamage: l.hasDamage,
                  reason: l.reason || undefined,
                  note: l.note || undefined,
                  levelCode: levelCode || undefined,
                  stageId: stageId || undefined,
                })),
              })
            : null;
        if (!alreadySaved && delRes?.delivery) {
          createdDeliveryRef.current = delRes.delivery;
          setCreatedDeliveryId(delRes.delivery.id);
        }

        if (alsoCreateInvoice && invoiceNumber.trim() && supplierId && rawLinesEnteredTotal > 0) {
          try {
            await eng.createInvoiceWith3WayMatch(invoiceCtx, {
              number: invoiceNumber.trim(),
              supplierId,
              orderId: linkedOrder?.id || undefined,
              deliveryId: delRes?.delivery.id,
              invoiceQty: Number(lines.reduce((s, l) => s + Number(l.qtyReceived || 0), 0).toFixed(3)),
              totalAmountEur: rawLinesEnteredTotal,
              docType: invoiceDocType,
              priceMode: invoicePriceMode,
              vatRegime: invoiceVatRegime,
              issuedAt: docDate,
              siteAllocations: [{ siteId, pct: 100 }],
              aiExtracted: Boolean(aiParseResult),
              receiptPhase,
              physicalOriginalReceived: receiptPhase === 'phase2_original',
              lineItems: enrichedLines.map((r) => {
                const netUnit = Number(toNetUnitPriceEur(r.line.unitPriceEur).toFixed(4));
                const resolvedId =
                  resolvedMatIdByLineId.get(r.line.lineId) ||
                  r.line.materialId ||
                  r.line.vendorSkuCode ||
                  (r.line.isServiceLine ? 'SERVICE' : 'UNMAPPED');
                return {
                  materialId: resolvedId,
                  materialName:
                    r.mat?.name ||
                    r.line.vendorDescription ||
                    r.line.aiRawDescription ||
                    resolvedId,
                  unit: r.mat?.unit || r.line.vendorUnit || 'бр.',
                  orderedQty: linkedOrder ? r.line.qtyOrdered : r.line.qtyReceived,
                  receivedQty: r.line.qtyReceived,
                  invoicedQty: r.line.qtyReceived,
                  unitPriceEur: netUnit,
                  totalEur:
                    invoicePriceMode === 'incl_vat'
                      ? Number((r.effectiveQty * netUnit).toFixed(2))
                      : r.lineTotalEur,
                };
              }),
            });
          } catch (invErr) {
            const msg = invErr instanceof Error ? invErr.message : 'неизвестна грешка';
            if (delRes?.delivery) {
              const notice = `Доставка ${delRes.delivery.code} е записана успешно (складът е заприходен), но фактура ${invoiceNumber.trim()} НЕ е записана: ${msg} Коригирайте данните и натиснете „Запази“ отново - ще бъде довършена само фактурата, без дублиране на доставката.`;
              setComboSaveNotice(notice);
              throw new Error(notice);
            }
            throw invErr;
          }
        }
        setComboSaveNotice(null);
        createdDeliveryRef.current = null;
        setCreatedDeliveryId(null);
        return { delivery: delRes?.delivery || null };
      }, `Доставка (${lines.length} поз.) е заприходена.`);

      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:delivery:main:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        if (res.delivery) {
          setDocStatusLabel(
            res.delivery.status === 'claim_hold' ? 'Заприходена (има разлики)' : 'Заприходена'
          );
          setDocNumberPreview(res.delivery.code);
          setLastSavedDeliveryId(res.delivery.id);
          setLastSavedDocId(res.delivery.id);
        } else {
          setDocStatusLabel('Фактурирана');
        }
        if (claimFlaggedCount === 0) {
          onBack();
        }
      }
      return;
    }

    if (kind === 'issue') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.issueMaterialsMultiLine(ctx, {
            siteId,
            warehouseId,
            brigadeId,
            levelCode: levelCode || undefined,
            stageId: stageId || undefined,
            reason: reasonNote || `Многоредово изписване (${lines.length} поз.)`,
            overrideReason: softOverrideReason || undefined,
            pinVerified: confirmPin.trim().length >= 4,
            signatureCaptured: confirmSigned,
            items: lines.map((l) => ({
              materialId: l.materialId,
              quantity: l.qty,
              levelCode: levelCode || undefined,
              stageId: stageId || undefined,
              reason: l.reason || undefined,
              note: l.note || undefined,
            })),
          }),
        'Многоредовото изписване е осчетоводено.'
      );
      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:transfer:${transferSubMode}:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        setDocStatusLabel(
          res.blockedCount > 0
            ? `Частично изписан (${res.validCount} OK · ${res.blockedCount} чакат ОКД)`
            : 'Изписан'
        );
        setDocNumberPreview(res.issueDoc.code);
        setLastSavedDocId(res.issueDoc.id);
        if (res.blockedCount > 0) {
          showToast(
            `${res.validCount} валидни реда са изписани; ${res.blockedCount} реда чакат одобрение от ОКД.`,
            'warn'
          );
        }
        onBack();
      }
      return;
    }

    if (kind === 'transfer') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.createMultiLineTransferOrReturn(ctx, {
            subMode: transferSubMode,
            fromWarehouseId,
            toWarehouseId: transferSubMode === 'return_buffer' ? 'WH-BUF' : toWarehouseId,
            supplierId: transferSubMode === 'return_supplier' ? supplierId : undefined,
            siteId,
            levelCode: levelCode || undefined,
            brigadeId: brigadeId || undefined,
            twoStep: transferSubMode === 'internal_transfer' && twoStepTransfer,
            reason: reasonNote || titleByKind.transfer.heading,
            photoNames: photos,
            items: lines.map((l) => ({
              materialId: l.materialId,
              quantity: l.qty,
              isPartialRoll: l.isPartialRoll,
              openRollPhotoName: l.openRollPhotoName || undefined,
              note: l.note || undefined,
            })),
          }),
        `${titleByKind.transfer.heading} (${lines.length} поз.) е записан успешно.`
      );
      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:transfer:${transferSubMode}:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        setDocStatusLabel(res.transferDoc.status === 'in_transit' ? 'В транзит' : 'Потвърден');
        setDocNumberPreview(res.transferDoc.code);
        setLastSavedDocId(res.transferDoc.id);
        onBack();
      }
      return;
    }

    if (kind === 'claim') {
      const res = await runMutation(
        (eng, ctx) =>
          eng.createMultiLineClaimOrScrap(ctx, {
            subMode: claimSubMode,
            siteId,
            kind:
              claimSubMode === 'scrap'
                ? 'brigade_damage'
                : claimPartyKind === 'supplier'
                  ? 'supplier_claim'
                  : 'brigade_damage',
            supplierId:
              claimSubMode === 'claim' && claimPartyKind === 'supplier' ? supplierId : undefined,
            subcontractorId:
              claimSubMode === 'claim' && claimPartyKind === 'subcontractor'
                ? subcontractorId
                : undefined,
            deliveryId: claimSubMode === 'claim' ? claimLinkedDeliveryId || undefined : undefined,
            orderId: claimSubMode === 'claim' ? claimLinkedOrderId || undefined : undefined,
            invoiceId: claimSubMode === 'claim' ? claimLinkedInvoiceId || undefined : undefined,
            resolutionType: claimSubMode === 'claim' ? claimSettlement : undefined,
            holdPayment: claimSubMode === 'claim' ? claimHoldPayment : false,
            warehouseId: claimSubMode === 'scrap' ? warehouseId : undefined,
            brigadeId: claimSubMode === 'scrap' ? brigadeId : undefined,
            scrapCause: claimSubMode === 'scrap' ? scrapCause : undefined,
            reason: reasonNote || titleByKind.claim.heading,
            photoNames: photos,
            items: lines.map((l) => ({
              materialId: l.materialId,
              qtyDelivered: l.qtyDelivered,
              qtyClaimed: l.qty,
              discrepancyType: l.discrepancyType,
              unitPriceEur: l.unitPriceEur,
              note: l.note || undefined,
            })),
          }),
        claimSubMode === 'scrap'
          ? `Протокол за брак (${lines.length} поз.) е отписан от склада.`
          : `Рекламация (${lines.length} поз.) е регистрирана успешно.`
      );
      if (res) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem(`arteks_erp_doc_draft_v1:claim:${claimSubMode}:${siteId}`);
          } catch {
            // Ignore
          }
        }
        setConfirmModalOpen(false);
        setDocStatusLabel(claimSubMode === 'scrap' ? 'Отписан' : 'Регистрирана');
        setDocNumberPreview(res.claim.code);
        setLastSavedDocId(res.claim.id);
        onBack();
      }
    }
  };

  // 1-click Copy document for another floor/level
  const handleCopyForTargetLevel = () => {
    const targetLv = copyTargetLevel || siteLevels.find((l) => l.code !== levelCode)?.code || 'E2';
    setLevelCode(targetLv);
    setDocStatusLabel(`Чернова (копие за ${targetLv})`);
    setDocNumberPreview(
      `${kind === 'request' ? 'ЗП' : 'ИЗП'}-КОПИЕ-${targetLv}`
    );
    setCopyPanelOpen(false);
    showToast(
      `Документът е копиран за ниво ${targetLv} - КСС остатъците са преизчислени автоматично.`,
      'ok'
    );
  };

  // 1-click Generate Claim for shortage/damaged lines
  const handleGenerateDeliveryClaims = async () => {
    if (!lastSavedDeliveryId) {
      showToast('Първо заприходете доставката, след което генерирайте рекламация за редовете с разлика/щета.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) => eng.generateClaimsForDeliveryDeviations(ctx, { deliveryId: lastSavedDeliveryId }),
      'Рекламациите за редовете с разлика/щета са генерирани и плащането е задържано.'
    );
    if (res) {
      showToast(
        `Създадени ${res.claims.length} рекламации (${res.claims.map((c) => c.code).join(', ')}).`,
        'ok'
      );
      onBack();
    }
  };

  const canCopyLevel = (kind === 'request' || kind === 'issue') && !isEditMode;
  const cfg = titleByKind[kind];
  const canHaveScanPane =
    kind === 'delivery' ||
    kind === 'invoice' ||
    uploadedScanFiles.length > 0 ||
    photos.length > 0;
  const showScanPane = canHaveScanPane && scanPaneOpen && !catalogOpen;

  // Combined scan viewer items (real uploaded PDFs/images + Ramp photos from Storekeeper)
  const scanItems = useMemo(() => {
    const map = new Map<
      string,
      {
        name: string;
        url?: string;
        isPdf: boolean;
        fromRamp?: boolean;
        parsedDoc?: UniversalParsedDocument;
      }
    >();
    uploadedScanFiles.forEach((f) =>
      map.set(f.name, { name: f.name, url: f.url, isPdf: f.isPdf, parsedDoc: f.parsedDoc })
    );
    // Prioritize invoice/receipt photos captured on Tablet Ramp first so AI reading works immediately
    const sortedRampAtts = [...(sourceRampDelivery?.rampAttachments || [])].sort((a, b) =>
      a.kind === b.kind ? 0 : a.kind === 'invoice' ? -1 : 1
    );
    sortedRampAtts.forEach((att) => {
      if (!map.has(att.name)) {
        map.set(att.name, {
          name: att.name,
          url: att.url,
          isPdf: Boolean(att.isPdf || att.name.toLowerCase().endsWith('.pdf')),
          fromRamp: true,
        });
      }
    });
    photos.forEach((p) => {
      if (!map.has(p)) {
        map.set(p, {
          name: p,
          isPdf: p.toLowerCase().endsWith('.pdf'),
          fromRamp: Boolean(sourceRampDelivery?.photoNames.includes(p)),
        });
      }
    });
    return Array.from(map.values());
  }, [uploadedScanFiles, photos, sourceRampDelivery]);
  const activeScanItem = scanItems[Math.min(activeScanIndex, Math.max(0, scanItems.length - 1))] || null;

  return (
    <div
      className={`erp-doc-shell ${
        catalogOpen ? 'catalog-open' : showScanPane ? 'scan-open' : ''
      }`}
    >
      {/* LEFT SPLIT-SCREEN DOCUMENT SCAN PANE (38% width — delivery / invoice mode) */}
      {showScanPane && (
        <aside className="erp-scan-pane" aria-label="Преглед на прикачен документ">
          <div className="erp-scan-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <ErpIcon name="doc" size={15} />
              <strong style={{ fontSize: 12.5, color: '#0f294a' }}>
                Документ / Скан ({scanItems.length})
              </strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: '2px 7px' }}
                onClick={() => setScanZoom((z) => Math.max(70, z - 15))}
                title="Намали мащаба"
              >
                -
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: '2px 7px', fontVariantNumeric: 'tabular-nums' }}
                onClick={() => setScanZoom(100)}
                title="Нулирай мащаба"
              >
                {scanZoom}%
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: '2px 7px' }}
                onClick={() => setScanZoom((z) => Math.min(190, z + 15))}
                title="Увеличи мащаба"
              >
                +
              </button>
            </div>
          </div>

          {scanItems.length > 0 && (
            <div
              style={{
                padding: '7px 10px',
                borderBottom: '1px solid #dce5f0',
                background: '#ffffff',
                display: 'flex',
                gap: 5,
                overflowX: 'auto',
              }}
            >
              {scanItems.map((item, idx) => (
                <button
                  key={`${item.name}-${idx}`}
                  type="button"
                  className={`filter-pill ${idx === Math.min(activeScanIndex, scanItems.length - 1) ? 'active' : ''}`}
                  style={{ padding: '3px 9px', fontSize: 11, whiteSpace: 'nowrap' }}
                  onClick={() => setActiveScanIndex(idx)}
                >
                  {idx + 1}. {item.name}
                </button>
              ))}
            </div>
          )}

          <div className="erp-scan-canvas">
            {activeScanItem ? (
              activeScanItem.parsedDoc &&
              activeScanItem.parsedDoc.format !== 'pdf' &&
              activeScanItem.parsedDoc.format !== 'image' ? (
                <div style={{ width: '100%' }}>
                  <ErpUniversalDocViewer
                    parsedDoc={activeScanItem.parsedDoc}
                    zoomPct={scanZoom}
                    onZoomChange={setScanZoom}
                    onSelectSheet={handleSelectWorkspaceDocSheet}
                    minHeight={360}
                  />
                </div>
              ) : activeScanItem.url ? (
                activeScanItem.isPdf ? (
                  <iframe
                    src={activeScanItem.url}
                    title={activeScanItem.name}
                    style={{
                      width: '100%',
                      height: 440,
                      border: '1px solid #cbd5e1',
                      borderRadius: 6,
                      background: '#ffffff',
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: '100%',
                      overflow: 'auto',
                      display: 'flex',
                      justifyContent: 'center',
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeScanItem.url}
                      alt={activeScanItem.name}
                      style={{
                        maxWidth: '100%',
                        transform: `scale(${scanZoom / 100})`,
                        transformOrigin: 'top center',
                        borderRadius: 6,
                        boxShadow: '0 2px 10px rgba(15, 23, 42, 0.14)',
                        background: '#ffffff',
                      }}
                    />
                  </div>
                )
              ) : (
                <div
                  style={{
                    width: '100%',
                    maxWidth: 420,
                    background: '#ffffff',
                    border: '1px solid #cbd5e1',
                    borderRadius: 8,
                    padding: 16,
                    boxShadow: '0 3px 12px rgba(15, 23, 42, 0.1)',
                    transform: `scale(${scanZoom / 100})`,
                    transformOrigin: 'top center',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      borderBottom: '2px solid #0f294a',
                      paddingBottom: 8,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                        {activeScanItem.isPdf ? 'ПРИКАЧЕНА ФАКТУРА / PDF' : 'СНИМКА ОТ РАМПА'}
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#0f294a', wordBreak: 'break-all' }}>
                        {activeScanItem.name}
                      </div>
                    </div>
                    <span className="badge blue">
                      {activeScanItem.fromRamp ? 'От Домакин' : 'Офис'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: '#334155', display: 'grid', gap: 4 }}>
                    <div>
                      <span style={{ color: '#64748b' }}>Обект:</span>{' '}
                      <strong>{activeSite?.name || siteId}</strong>
                    </div>
                    {sourceRampDelivery && (
                      <>
                        <div>
                          <span style={{ color: '#64748b' }}>Протокол рампа:</span>{' '}
                          <strong>{sourceRampDelivery.code}</strong> ({sourceRampDelivery.coarseSummary || 'приета'})
                        </div>
                        <div>
                          <span style={{ color: '#64748b' }}>Домакин:</span>{' '}
                          <strong>{sourceRampDelivery.rampSubmittedBy || sourceRampDelivery.createdBy}</strong>
                        </div>
                      </>
                    )}
                    <div>
                      <span style={{ color: '#64748b' }}>Доставчик:</span>{' '}
                      <strong>
                        {state.suppliers.find((s) => s.id === supplierId)?.name || 'Неизбран'}
                      </strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b' }}>Фактура №:</span>{' '}
                      <strong>{invoiceNumber || '-'}</strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b' }}>Позиции в документа:</span>{' '}
                      <strong>{lines.length}</strong>
                    </div>
                  </div>
                </div>
              )
            ) : (
              <div
                style={{
                  textAlign: 'center',
                  color: '#475569',
                  padding: '36px 16px',
                  fontSize: 12.5,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <ErpIcon name="doc" size={28} />
                <strong style={{ color: '#0f294a' }}>Няма прикачен документ за преглед</strong>
                <span>
                  Качете PDF или снимка на фактурата по-долу, за да сверявате редовете на един екран.
                </span>
              </div>
            )}
          </div>

          <div className="erp-scan-dropzone">
            {activeScanItem && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ width: '100%', justifyContent: 'center' }}
                disabled={aiReading}
                onClick={() => void handleRunGeminiDocumentRead()}
              >
                <ErpIcon name="chart" size={14} />
                <span>
                  {aiReading
                    ? 'AI разчита документа с Gemini...'
                    : 'AI разчитане на документа'}
                </span>
              </button>
            )}
            <label
              className={`erp-scan-drop-area ${dragOverScan ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverScan(true);
              }}
              onDragLeave={() => setDragOverScan(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverScan(false);
                void handleAttachScanFiles(e.dataTransfer.files);
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: '#1e3a5f' }}>
                <ErpIcon name="upload" size={14} />
                <span>+ Качи файл (PDF / Excel / Word / CSV / Снимка)</span>
              </div>
              <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                Провлачете файл тук или кликнете за избор от компютъра
              </div>
              <input
                type="file"
                accept={ACCEPT_ALL_BUSINESS_DOCS}
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleAttachScanFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </aside>
      )}

      {/* MAIN DOCUMENT WORKSPACE */}
      <div ref={docMainRef} className="erp-doc-main">
        <style>{`@media print { .erp-print-company-header { display: block !important; } }`}</style>
        <div
          className="erp-print-company-header"
          style={{
            display: 'none',
            paddingBottom: 10,
            marginBottom: 8,
            borderBottom: '2px solid #0f294a',
            fontSize: 12,
          }}
        >
          <strong>{state.settings.companyProfile?.legalName || state.settings.companyName}</strong> · ЕИК:{' '}
          {state.settings.companyProfile?.eik || '121011576'}
          {state.settings.companyProfile?.vatRegistered !== false
            ? ` · ДДС № ${state.settings.companyProfile?.vatNumber || 'BG121011576'}`
            : ''}{' '}
          · МОЛ: {state.settings.companyProfile?.molName || 'арх. Пламен Мирянов'} ·{' '}
          {state.settings.companyProfile?.registeredAddress || 'гр. София'} · IBAN:{' '}
          {state.settings.companyProfile?.iban || ''}
        </div>
        {/* Top Acumatica Action Bar */}
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-sec" onClick={onBack}>
              ← Назад
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">{cfg.heading}</span>
                <span className="badge blue">{docNumberPreview}</span>
                <span className="badge slate">{docStatusLabel}</span>
                {kind === 'request' && uniqueBuyers.length > 0 && (
                  <span className="badge amber" title={`Баер групи: ${uniqueBuyers.join(', ')}`}>
                    Насочена към {fmtCountBg(uniqueBuyers.length, 'баер', 'баери')}
                  </span>
                )}
                {kind === 'delivery' && threeWayEval && (
                  <span
                    className={`badge ${threeWayEval.tone}`}
                    title={threeWayEval.reasons.join(' · ')}
                  >
                    {threeWayEval.badgeLabel}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>{cfg.sub}</div>
            </div>
          </div>

          <div className="erp-doc-actionbar-right">
            {(kind === 'delivery' || kind === 'invoice' || scanItems.length > 0) && (
              <button
                type="button"
                className="erp-doc-btn-sec"
                onClick={() => {
                  if (showScanPane) {
                    setScanPaneOpen(false);
                  } else {
                    setCatalogOpen(false);
                    setScanPaneOpen(true);
                  }
                }}
              >
                <ErpIcon name="doc" size={14} />
                <span>{showScanPane ? 'Скрий документ (Скан)' : 'Покажи документ (Скан)'}</span>
              </button>
            )}
            {!isEditMode &&
              (kind === 'request' || kind === 'order' || kind === 'issue' || kind === 'delivery') && (
              <button
                type="button"
                className="erp-doc-btn-sec"
                disabled={busy || lines.length === 0}
                title={lines.length === 0 ? 'Добавете поне 1 ред, за да запазите чернова' : 'Запази като чернова'}
                onClick={() => void handleSaveDraft()}
              >
                Запази чернова
              </button>
            )}
            {canCopyLevel && (
              <button
                type="button"
                className="erp-doc-btn-sec"
                disabled={lines.length === 0}
                onClick={() => setCopyPanelOpen((p) => !p)}
              >
                Копирай за друг етаж
              </button>
            )}
            <button
              type="button"
              className="erp-doc-btn-sec"
              onClick={() => setHeaderCollapsed((p) => !p)}
              title={headerCollapsed ? 'Покажи заглавната част' : 'Свий заглавната част за повече място за таблицата'}
            >
              {headerCollapsed ? '▾ Покажи заглавната част' : '▴ Свий заглавната част'}
            </button>
            <button
              type="button"
              className="erp-doc-btn-sec"
              onClick={() => window.print()}
              title="Печат на документа"
            >
              Печат
            </button>
            {kind === 'delivery' && claimFlaggedCount > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                title={
                  lastSavedDeliveryId
                    ? 'Генерирай рекламация за редовете с разлика/щета'
                    : 'Първо натиснете „Заприходи доставката“, след което генерирайте рекламация'
                }
                onClick={() => void handleGenerateDeliveryClaims()}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <ErpIcon name="alert" size={14} />
                <span>Генерирай рекламация ({claimFlaggedCount} реда)</span>
              </button>
            )}
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy || lines.length === 0}
              title={
                lines.length === 0
                  ? 'Добавете поне един материал преди потвърждение'
                  : cfg.cta
              }
              onClick={() => setConfirmModalOpen(true)}
            >
              ✓ {cfg.cta}
            </button>
          </div>
        </div>

        {/* Compact Top Status Banners Stack (never clipped under sticky topbar) */}
        {(isFinancialLocked ||
          supplierCreatedNotice ||
          ((kind === 'delivery' || kind === 'invoice' || kind === 'order') &&
            unknownSupplierDraft &&
            !supplierId) ||
          ((kind === 'delivery' || kind === 'invoice') && siteUnspecifiedWarning) ||
          (kind === 'delivery' && !linkedOrder)) && (
          <div className="erp-doc-banners-stack">
            {/* Financial Protection Lock Banner for Approved/Paid/Closed-Period Documents */}
            {isFinancialLocked && (
              <div role="status" className="erp-doc-banner amber">
                <div className="erp-doc-banner-content">
                  <ErpIcon name="lock" size={14} />
                  <span>
                    Одобрен/платен документ: финансовите редове са заключени (за корекция на суми използвайте сторно или кредитно известие).
                  </span>
                </div>
              </div>
            )}

            {/* Green Confirmation Banner after AI-assisted Supplier Creation */}
            {supplierCreatedNotice && (
              <div role="status" className="erp-doc-banner green">
                <div className="erp-doc-banner-content">
                  <ErpIcon name="check" size={14} />
                  <span>
                    Създаден и свързан с документа нов доставчик:{' '}
                    <strong>
                      {supplierCreatedNotice.code} · {supplierCreatedNotice.name}
                    </strong>{' '}
                    (ЕИК {supplierCreatedNotice.eik})
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm erp-doc-banner-btn"
                  onClick={() => setSupplierCreatedNotice(null)}
                  style={{ borderColor: '#86efac', color: '#166534', background: '#dcfce7' }}
                >
                  Скрий
                </button>
              </div>
            )}

            {/* Yellow Info Banner for Unknown Supplier (with button to reopen confirmation dialog) */}
            {(kind === 'delivery' || kind === 'invoice' || kind === 'order') &&
              unknownSupplierDraft &&
              !supplierId && (
                <div role="status" className="erp-doc-banner amber">
                  <div className="erp-doc-banner-content">
                    <ErpIcon name="alert" size={14} />
                    <span>
                      Нов доставчик извън справочника: <strong>{unknownSupplierDraft.name}</strong>
                      {unknownSupplierDraft.eik ? ` (ЕИК ${unknownSupplierDraft.eik})` : ''}
                    </span>
                  </div>
                  {can('create_supplier', 3) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary erp-doc-banner-btn"
                      disabled={busy}
                      onClick={() => {
                        setAiSupplierFormError(null);
                        setAiSupplierModalOpen(true);
                      }}
                    >
                      + Прегледай и създай доставчика
                    </button>
                  )}
                </div>
              )}

            {/* Yellow Warning Banner for Unspecified Construction Site in Invoice */}
            {(kind === 'delivery' || kind === 'invoice') && siteUnspecifiedWarning && (
              <div role="status" className="erp-doc-banner amber">
                <div className="erp-doc-banner-content">
                  <ErpIcon name="alert" size={14} />
                  <span>
                    Обектът не е посочен във фактурата - проверете и потвърдете обект/склад преди запис.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm erp-doc-banner-btn"
                  onClick={() => setSiteUnspecifiedWarning(false)}
                  style={{ borderColor: '#f59e0b', color: '#92400e', background: '#fef3c7' }}
                >
                  Потвърди обект ({activeSite?.code || siteId})
                </button>
              </div>
            )}

            {/* Compact Red Banner for Without-Order Delivery */}
            {kind === 'delivery' && !linkedOrder && (
              <div className="erp-doc-banner red">
                <div className="erp-doc-banner-content">
                  <span>
                    Доставка без поръчка - изберете поръчка по-долу за автоматично зареждане или продължете за проверка от ОКД.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 1-Click Copy for Another Floor/Level Bar */}
        {copyPanelOpen && canCopyLevel && (
          <div
            className="erp-doc-card"
            style={{
              background: '#f0f7ff',
              borderColor: '#93c5fd',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#1e3a8a' }}>
              Копирай документа за друг етаж / ниво (автоматично преизчислява КСС остатъците):
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ErpCombobox
                value={copyTargetLevel}
                onChange={(e) => setCopyTargetLevel(e.target.value)}
                style={{ minWidth: 220 }}
              >
                <option value="">Изберете целево ниво...</option>
                {siteLevels.map((lv) => (
                  <option key={lv.code} value={lv.code}>
                    {lv.code} · {lv.name} ({lv.elevationLabel})
                  </option>
                ))}
              </ErpCombobox>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleCopyForTargetLevel}
              >
                Приложи копие
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCopyPanelOpen(false)}
              >
                Отказ
              </button>
            </div>
          </div>
        )}

        {/* 3-Column Acumatica Header */}
        {!headerCollapsed && (
        <div className="erp-doc-header-3col">
          {/* Col 1: Document Metadata & Mode */}
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Документ</span>
              <span className="badge blue">{docStatusLabel}</span>
            </div>
            <div className="erp-doc-fields-2">
              {kind === 'transfer' && (
                <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                  <label>Вид операция</label>
                  <ErpCombobox
                    searchable={false}
                    value={transferSubMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as TransferSubMode;
                      setTransferSubMode(nextMode);
                      if (nextMode === 'return_buffer') {
                        setToWarehouseId('WH-BUF');
                        setTwoStepTransfer(false);
                      }
                    }}
                  >
                    <option value="internal_transfer">Вътрешен трансфер</option>
                    <option value="return_buffer">Връщане в Свободен буфер</option>
                    <option value="return_supplier">Връщане към доставчик</option>
                  </ErpCombobox>
                </div>
              )}

              {kind === 'claim' && (
                <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                  <label>Вид протокол</label>
                  <ErpCombobox
                    searchable={false}
                    value={claimSubMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as 'claim' | 'scrap';
                      setClaimSubMode(nextMode);
                      setDocNumberPreview(nextMode === 'scrap' ? 'БРК-НОВА' : 'РК-НОВА');
                    }}
                  >
                    <option value="claim">Рекламация към доставчик / подизпълнител</option>
                    <option value="scrap">Протокол за брак / фира</option>
                  </ErpCombobox>
                </div>
              )}

              <div className="erp-doc-field">
                <label>Номер на документ</label>
                <input value={docNumberPreview} readOnly style={{ background: '#f8fafc', fontWeight: 700 }} />
              </div>
              <div className="erp-doc-field">
                <label>Дата</label>
                <ErpBgDateInput
                  value={docDate}
                  disabled={isFinancialLocked}
                  onChange={(iso) => setDocDate(iso)}
                />
              </div>

              {kind === 'request' && (
                <div className="erp-doc-field">
                  <label>Необходима дата *</label>
                  <ErpBgDateInput
                    value={neededDate}
                    onChange={(iso) => setNeededDate(iso)}
                  />
                </div>
              )}
              {(kind === 'delivery' || kind === 'invoice') && (
                <div className="erp-doc-field">
                  <label>Фактура №</label>
                  <input
                    value={invoiceNumber}
                    disabled={isFinancialLocked}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="Ф-2026-..."
                  />
                </div>
              )}
              {kind === 'claim' && claimSubMode === 'claim' && (
                <div className="erp-doc-field">
                  <label>Искано уреждане</label>
                  <ErpCombobox
                    searchable={false}
                    value={claimSettlement}
                    onChange={(e) =>
                      setClaimSettlement(e.target.value as 'replacement' | 'credit_note' | 'deduction')
                    }
                  >
                    <option value="replacement">Замяна на стока</option>
                    <option value="credit_note">Кредитно известие</option>
                    <option value="deduction">Удръжка от Акт 19</option>
                  </ErpCombobox>
                </div>
              )}
              {kind === 'claim' && claimSubMode === 'scrap' && (
                <div className="erp-doc-field">
                  <label>Причина за брак</label>
                  <ErpCombobox
                    searchable={false}
                    value={scrapCause}
                    onChange={(e) => setScrapCause(e.target.value as ScrapCause)}
                  >
                    <option value="technological">Технологичен брак</option>
                    <option value="storage_damage">Повреда при съхранение</option>
                    <option value="brigade_fault">Вина на бригада</option>
                  </ErpCombobox>
                </div>
              )}
              <div className="erp-doc-field">
                <label>Отговорник</label>
                <input value={responsible} onChange={(e) => setResponsible(e.target.value)} />
              </div>

              {kind === 'transfer' && transferSubMode === 'internal_transfer' && (
                <label
                  style={{
                    gridColumn: '1 / -1',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: '#334155',
                    marginTop: 2,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={twoStepTransfer}
                    onChange={(e) => setTwoStepTransfer(e.target.checked)}
                  />
                  <span>Двуетапно потвърждение (в транзит до приемане)</span>
                </label>
              )}

              {kind === 'claim' && claimSubMode === 'claim' && (
                <label
                  style={{
                    gridColumn: '1 / -1',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: '#991b1b',
                    fontWeight: 600,
                    marginTop: 2,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={claimHoldPayment}
                    onChange={(e) => setClaimHoldPayment(e.target.checked)}
                  />
                  <span>Задръж плащане по фактурата до уреждане</span>
                </label>
              )}
            </div>
          </div>

          {/* Col 2: Operational Context */}
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Контекст и контрагент</span>
              <span className="badge slate">
                {activeSite?.limitMode === 'hard' ? 'Твърд лимит' : 'Мек режим'}
              </span>
            </div>
            <div className="erp-doc-fields-2">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Строителен обект *</label>
                <ErpCombobox
                  searchable
                  value={siteId}
                  disabled={Boolean(lockedSiteId)}
                  style={siteUnspecifiedWarning ? { borderColor: '#f59e0b' } : undefined}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSiteId(nextId);
                    setSiteUnspecifiedWarning(false);
                    const nextSite = state.sites.find((s) => s.id === nextId);
                    if (nextSite?.warehouseId) {
                      setWarehouseId(nextSite.warehouseId);
                      if (kind === 'transfer' && transferSubMode === 'internal_transfer') {
                        setToWarehouseId(nextSite.warehouseId);
                      }
                    }
                    setLevelCode(nextSite?.levels?.[0]?.code || '');
                    const br = state.brigades.find((b) => b.siteId === nextId && !b.archived);
                    if (br) setBrigadeId(br.id);
                  }}
                >
                  {activeSites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </ErpCombobox>
              </div>

              {kind === 'transfer' ? (
                <>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>От склад *</label>
                    <ErpCombobox
                      searchable
                      value={fromWarehouseId}
                      onChange={(e) => setFromWarehouseId(e.target.value)}
                    >
                      {siteWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code} · {w.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  {transferSubMode === 'return_supplier' ? (
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Доставчик *</label>
                      <ErpCombobox
                        searchable
                        value={supplierId}
                        onChange={(e) => setSupplierId(e.target.value)}
                      >
                        <option value="">Изберете доставчик...</option>
                        {state.suppliers
                          .filter((s) => !s.archived)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} (ЕИК: {s.eik})
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                  ) : (
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Към склад *</label>
                      <ErpCombobox
                        searchable
                        value={transferSubMode === 'return_buffer' ? 'WH-BUF' : toWarehouseId}
                        disabled={transferSubMode === 'return_buffer'}
                        onChange={(e) => setToWarehouseId(e.target.value)}
                      >
                        {siteWarehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.code} · {w.name}
                          </option>
                        ))}
                      </ErpCombobox>
                    </div>
                  )}
                  <div className="erp-doc-field">
                    <label>Ниво / Кота</label>
                    <ErpCombobox value={levelCode} onChange={(e) => setLevelCode(e.target.value)}>
                      <option value="">Общо за обекта</option>
                      {siteLevels.map((lv) => (
                        <option key={lv.code} value={lv.code}>
                          {lv.code} · {lv.name} ({lv.elevationLabel})
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="erp-doc-field">
                    <label>Бригада</label>
                    <ErpCombobox searchable value={brigadeId} onChange={(e) => setBrigadeId(e.target.value)}>
                      <option value="">Без конкретна бригада</option>
                      {state.brigades
                        .filter((b) => !b.archived)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.chipId})
                          </option>
                        ))}
                    </ErpCombobox>
                  </div>
                </>
              ) : kind === 'claim' ? (
                claimSubMode === 'claim' ? (
                  <>
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Тип контрагент *</label>
                      <ErpCombobox
                        searchable={false}
                        value={claimPartyKind}
                        onChange={(e) =>
                          setClaimPartyKind(e.target.value as 'supplier' | 'subcontractor')
                        }
                      >
                        <option value="supplier">Доставчик</option>
                        <option value="subcontractor">Подизпълнител</option>
                      </ErpCombobox>
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>
                        {claimPartyKind === 'supplier' ? 'Доставчик *' : 'Подизпълнител *'}
                      </label>
                      {claimPartyKind === 'supplier' ? (
                        <ErpCombobox searchable value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                          <option value="">Изберете доставчик...</option>
                          {state.suppliers
                            .filter((s) => !s.archived)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} (ЕИК: {s.eik})
                              </option>
                            ))}
                        </ErpCombobox>
                      ) : (
                        <ErpCombobox
                          searchable
                          value={subcontractorId}
                          onChange={(e) => setSubcontractorId(e.target.value)}
                        >
                          <option value="">Изберете подизпълнител...</option>
                          {state.subcontractors
                            .filter((s) => !s.archived)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} (ЕИК: {s.eik})
                              </option>
                            ))}
                        </ErpCombobox>
                      )}
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Свързан документ (зарежда артикулите автоматично)</label>
                      <ErpCombobox
                        searchable
                        value={claimLinkedDocKey}
                        onChange={(e) => handleClaimLinkedDocChange(e.target.value)}
                      >
                        <option value="">Без свързан документ (ръчно добавяне на позиции)</option>
                        <optgroup label="Доставки">
                          {state.deliveries.slice(0, 30).map((d) => (
                            <option key={`DEL:${d.id}`} value={`DEL:${d.id}`}>
                              Доставка {d.code} · {formatDateBg(d.createdAt)}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Поръчки">
                          {state.orders.filter((o) => !o.archived).slice(0, 30).map((o) => (
                            <option key={`ORD:${o.id}`} value={`ORD:${o.id}`}>
                              Поръчка {o.code} · {o.items.length} поз.
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Фактури">
                          {state.invoices.filter((i) => !i.archived).slice(0, 30).map((inv) => (
                            <option key={`INV:${inv.id}`} value={`INV:${inv.id}`}>
                              Фактура {inv.number} · {formatDateBg(inv.issuedAt)}
                            </option>
                          ))}
                        </optgroup>
                      </ErpCombobox>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Склад за отписване *</label>
                      <ErpCombobox searchable value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                        {siteWarehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.code} · {w.name}
                          </option>
                        ))}
                      </ErpCombobox>
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Бригада / МОЛ *</label>
                      <ErpCombobox searchable value={brigadeId} onChange={(e) => setBrigadeId(e.target.value)}>
                        {state.brigades
                          .filter((b) => !b.archived)
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name} ({b.leaderName})
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                  </>
                )
              ) : (
                <>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>{kind === 'issue' ? 'Изходящ склад *' : 'Склад *'}</label>
                    <ErpCombobox
                      searchable
                      value={warehouseId}
                      onChange={(e) => {
                        setWarehouseId(e.target.value);
                        setSiteUnspecifiedWarning(false);
                      }}
                    >
                      {siteWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.code} · {w.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>

                  {kind === 'order' || kind === 'delivery' || kind === 'invoice' ? (
                    <>
                      <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                        <label>Доставчик (ЕИК) *</label>
                        <ErpCombobox
                          searchable
                          disabled={isFinancialLocked}
                          style={!supplierId && unknownSupplierDraft ? { borderColor: '#f59e0b' } : undefined}
                          value={supplierId}
                          onChange={(e) => {
                            const nextSupId = e.target.value;
                            setSupplierId(nextSupId);
                            setSupplierCreatedNotice(null);
                            if (nextSupId) {
                              setUnknownSupplierDraft(null);
                              setAiSupplierModalOpen(false);
                            }
                            if (orderId) {
                              const prevOrd = state.orders.find((o) => o.id === orderId);
                              if (!nextSupId || (prevOrd && prevOrd.supplierId !== nextSupId)) {
                                setOrderId('');
                                setLines((prev) =>
                                  prev.map((l) => ({
                                    ...l,
                                    qtyOrdered: 0,
                                    qtyRemaining: 0,
                                  }))
                                );
                              }
                            }
                          }}
                        >
                          <option value="">Изберете доставчик...</option>
                          {state.suppliers
                            .filter((s) => !s.archived)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} (ЕИК: {s.eik})
                              </option>
                            ))}
                        </ErpCombobox>
                      </div>
                      <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                        <label>
                          Ниво / Етап ({siteLevels.length > 0 ? `${siteLevels.length} нива` : `${siteStages.length} етапа`})
                        </label>
                        <ErpCombobox
                          searchable
                          value={levelCode || stageId}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (siteLevels.some((l) => l.code === val)) {
                              setLevelCode(val);
                              const matchSt = siteStages.find((st) => st.levelCode === val);
                              setStageId(matchSt?.id || '');
                            } else {
                              setStageId(val);
                              const st = siteStages.find((x) => x.id === val);
                              setLevelCode(st?.levelCode || '');
                            }
                          }}
                        >
                          <option value="">Общо за обекта</option>
                          {siteLevels.map((lv) => (
                            <option key={lv.code} value={lv.code}>
                              {lv.code} · {lv.name} ({lv.elevationLabel})
                            </option>
                          ))}
                          {siteStages.slice(0, 40).map((st) => (
                            <option key={st.id} value={st.id}>
                              Етап {st.wbsCode || st.code}: {st.name}
                            </option>
                          ))}
                          {stageId &&
                            !siteLevels.some((l) => l.code === stageId) &&
                            !siteStages.some((st) => st.id === stageId) && (
                              <option value={stageId}>
                                {initialNote ? initialNote.slice(0, 80) : `Етап ${stageId}`}
                              </option>
                            )}
                        </ErpCombobox>
                      </div>
                      {(kind === 'delivery' || kind === 'invoice') && (
                        <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                          <label>Поръчка - зарежда автоматично отворените редове</label>
                          <ErpCombobox
                            searchable
                            disabled={isFinancialLocked}
                            value={linkedOrder?.id || ''}
                            onChange={(e) => handleOrderSelectionChange(e.target.value)}
                          >
                            <option value="">Без поръчка (маркира се за проверка от ОКД)</option>
                            {state.orders
                              .filter(
                                (o) =>
                                  !o.archived &&
                                  o.status !== 'matched' &&
                                  (!supplierId || o.supplierId === supplierId)
                              )
                              .map((o) => {
                                const sup = state.suppliers.find((s) => s.id === o.supplierId);
                                return (
                                  <option key={o.id} value={o.id}>
                                    {o.code} · {sup?.name || o.supplierId} · {o.items.length} поз. ·{' '}
                                    {fmtStatusBg(o.status, 'order')}
                                    {canSeePrices ? ` (${fmtEur(o.totalAmountEur)})` : ''}
                                  </option>
                                );
                              })}
                          </ErpCombobox>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="erp-doc-field">
                        <label>
                          Ниво / Етап ({siteLevels.length > 0 ? `${siteLevels.length} нива` : `${siteStages.length} етапа`})
                        </label>
                        <ErpCombobox
                          searchable
                          value={levelCode || stageId}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (siteLevels.some((l) => l.code === val)) {
                              setLevelCode(val);
                              const matchSt = siteStages.find((st) => st.levelCode === val);
                              setStageId(matchSt?.id || '');
                            } else {
                              setStageId(val);
                              const st = siteStages.find((x) => x.id === val);
                              setLevelCode(st?.levelCode || '');
                            }
                          }}
                        >
                          <option value="">Общо за обекта</option>
                          {siteLevels.map((lv) => (
                            <option key={lv.code} value={lv.code}>
                              {lv.code} · {lv.name} ({lv.elevationLabel})
                            </option>
                          ))}
                          {siteStages.slice(0, 40).map((st) => (
                            <option key={st.id} value={st.id}>
                              Етап {st.wbsCode || st.code}: {st.name}
                            </option>
                          ))}
                          {stageId &&
                            !siteLevels.some((l) => l.code === stageId) &&
                            !siteStages.some((st) => st.id === stageId) && (
                              <option value={stageId}>
                                {initialNote ? initialNote.slice(0, 80) : `Етап ${stageId}`}
                              </option>
                            )}
                        </ErpCombobox>
                      </div>
                      <div className="erp-doc-field">
                        <label>Бригада / Получател *</label>
                        <ErpCombobox searchable value={brigadeId} onChange={(e) => setBrigadeId(e.target.value)}>
                          {state.brigades
                            .filter((b) => !b.archived)
                            .map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name} ({b.chipId})
                              </option>
                            ))}
                        </ErpCombobox>
                      </div>
                    </>
                  )}
                </>
              )}

              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Основание / Коментар</label>
                <input
                  value={reasonNote}
                  onChange={(e) => setReasonNote(e.target.value)}
                  placeholder="Позиция, етап, протокол или оперативна бележка..."
                />
              </div>
            </div>
          </div>

          {/* Col 3: Live Financial Summary on Tinted Blue Surface */}
          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>
                {canSeePrices
                  ? kind === 'claim'
                    ? claimSubMode === 'scrap'
                      ? 'Себестойност на брака (EUR)'
                      : 'Сума на претенцията (EUR)'
                    : 'Финансово обобщение (EUR)'
                  : 'Контрол и статус'}
              </span>
              <span className={`badge ${kssTrafficLight.color}`}>{lines.length} поз.</span>
            </div>
            {canSeePrices ? (
              <div>
                <div className="erp-doc-fin-row">
                  <span>Брой позиции</span>
                  <strong>{lines.length} арт.</strong>
                </div>
                <div className="erp-doc-fin-row">
                  <span>Данъчна основа (без ДДС)</span>
                  <strong>{fmtEur(subtotalExVat)}</strong>
                </div>
                <div className="erp-doc-fin-row">
                  <span>
                    ДДС ({kind === 'delivery' ? selectedVatRegimeMeta.shortLabel : '20% ЗДДС'})
                  </span>
                  <strong>{fmtEur(vatEur)}</strong>
                </div>
                <div className="erp-doc-fin-total">
                  <span>Общо с ДДС</span>
                  <strong>{fmtEur(totalIncVat)}</strong>
                </div>
                {kind === 'delivery' && docVatBreakdown.selfAssessedVat117Eur > 0 && (
                  <div style={{ marginTop: 6, fontSize: 11, color: '#0369a1', fontWeight: 600 }}>
                    Протокол чл. 117 ЗДДС (самоначисляване 20%): {fmtEur(docVatBreakdown.selfAssessedVat117Eur)}
                  </div>
                )}
                {kind === 'delivery' && (docVatBreakdown.customsDutyAmountEur > 0 || docVatBreakdown.customsVatAmountEur > 0) && (
                  <div style={{ marginTop: 6, fontSize: 11, color: '#0369a1', fontWeight: 600 }}>
                    ЕАД Внос · Мито ({selectedVatRegimeMeta.customsDutyPct}%): {fmtEur(docVatBreakdown.customsDutyAmountEur)} · Митническо ДДС ({selectedVatRegimeMeta.customsVatPct}%): {fmtEur(docVatBreakdown.customsVatAmountEur)}
                  </div>
                )}
                {kind === 'delivery' && threeWayEval && (
                  <div
                    style={{
                      marginTop: 8,
                      fontSize: 11.5,
                      color: threeWayEval.isMismatch ? '#dc2626' : '#15803d',
                      fontWeight: 700,
                    }}
                  >
                    Отклонение сверка: {fmtEur(threeWayEval.varianceEur)}
                  </div>
                )}
                {claimNeedsPhoto && photos.length === 0 && (
                  <div style={{ marginTop: 8, fontSize: 11.5, color: '#dc2626', fontWeight: 700 }}>
                    Изисква се снимка при повреда
                  </div>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="erp-doc-fin-row">
                  <span>Брой позиции</span>
                  <strong style={{ fontSize: 18 }}>{lines.length}</strong>
                </div>
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background:
                      kssTrafficLight.color === 'red'
                        ? '#fef2f2'
                        : kssTrafficLight.color === 'amber'
                          ? '#fffbeb'
                          : '#ecfdf5',
                    border: `1px solid ${
                      kssTrafficLight.color === 'red'
                        ? '#fecaca'
                        : kssTrafficLight.color === 'amber'
                          ? '#fde68a'
                          : '#a7f3d0'
                    }`,
                  }}
                >
                  <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>
                    Контролен статус
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 800, marginTop: 2, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background:
                          kssTrafficLight.color === 'red'
                            ? '#dc2626'
                            : kssTrafficLight.color === 'amber'
                              ? '#d97706'
                              : '#16a34a',
                        display: 'inline-block',
                        flexShrink: 0,
                      }}
                    />
                    <span>{kssTrafficLight.label}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        )}

        {/* Horizontal Acumatica Tabs Below Header (separated by 16px) */}
        <div className="erp-doc-table-section">
          <div className="erp-doc-tabs" role="tablist">
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'lines' ? 'active' : ''}`}
              onClick={() => setActiveTab('lines')}
            >
              Редове ({lines.length})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'photos' ? 'active' : ''}`}
              onClick={() => setActiveTab('photos')}
            >
              Файлове и снимки ({photos.length})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'checks' ? 'active' : ''}`}
              onClick={() => setActiveTab('checks')}
            >
              Проверки ({liveChecks.filter((c) => !c.ok).length > 0 ? `${liveChecks.filter((c) => !c.ok).length} предупр.` : 'OK'})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${activeTab === 'audit' ? 'active' : ''}`}
              onClick={() => setActiveTab('audit')}
            >
              История ({relatedAuditLogs.length})
            </button>
          </div>

          <div className="erp-doc-table-panel">
            {activeTab === 'lines' && (
              <>
                {/* Quick Add Bar + Category Filter Chips + Split-Screen Catalog Button */}
                <div className="erp-doc-addbar">
                  <div className="erp-doc-addbar-row">
                    <div className="erp-doc-search-wrap" ref={quickSearchAnchorRef}>
                      <input
                        placeholder="Търси артикул по име или код и натисни Enter (дубликат увеличава к-вото)..."
                        value={quickSearch}
                        onFocus={() => setShowSuggestions(true)}
                        onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                        onChange={(e) => {
                          setQuickSearch(e.target.value);
                          setShowSuggestions(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (searchSuggestions[0]) {
                              addOrIncrementMaterial(searchSuggestions[0].id, 1);
                            }
                          } else if (e.key === 'Escape') {
                            setShowSuggestions(false);
                          }
                        }}
                      />
                      <span
                        style={{
                          position: 'absolute',
                          right: 8,
                          top: 9,
                          fontSize: 9.5,
                          fontWeight: 700,
                          color: '#64748b',
                          border: '1px solid #cbd5e1',
                          borderRadius: 4,
                          padding: '1px 5px',
                          background: '#f8fafc',
                        }}
                      >
                        ENTER
                      </span>

                      <ErpInlineAutocompletePortal
                        anchorRef={quickSearchAnchorRef}
                        open={showSuggestions && searchSuggestions.length > 0}
                        minWidth={480}
                        maxHeight={320}
                      >
                        {searchSuggestions.map((m) => {
                          const csBal = getStockQty('WH-CS', m.id);
                          const u = fmtUnitBg(m.unit) || 'бр.';
                          const packLbl = fmtMaterialPackagingBadge(m);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className="erp-inline-ac-item"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                addOrIncrementMaterial(m.id, 1);
                                setShowSuggestions(false);
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span className="erp-item-title">{m.name}</span>
                                  <span className="uom-pill">{u}</span>
                                </div>
                                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                                  <span style={{ fontFamily: 'monospace', color: '#2d77b4', fontWeight: 700 }}>{m.code}</span>
                                  {packLbl ? <span className="erp-item-pack-sub"> · {packLbl}</span> : null}
                                  <span> · {m.buyerRoleOwner}</span>
                                </div>
                              </div>
                              <div style={{ textAlign: 'right', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                <span className="badge blue">
                                  ЦС: {csBal.toLocaleString('bg-BG')} {u}
                                </span>
                                {canSeePrices && (
                                  <strong style={{ fontSize: 11.5, color: '#0f4c81' }}>
                                    {fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}
                                  </strong>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </ErpInlineAutocompletePortal>
                    </div>

                    <button
                      type="button"
                      className={`erp-doc-btn-primary`}
                      onClick={() => {
                        setCatalogOpen((prev) => {
                          const next = !prev;
                          if (next) setScanPaneOpen(false);
                          return next;
                        });
                      }}
                    >
                      <ErpIcon name="grid" size={14} />
                      {catalogOpen ? 'Скрий каталога' : 'Каталог материали'}
                    </button>
                  </div>

                  {/* AI Review & Human-in-the-Loop Confidence Strip */}
                  {(aiParseResult || aiParseError) && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 7,
                        background: aiParseError
                          ? '#fef2f2'
                          : aiParseResult?.lowConfidenceWarning
                            ? '#fffbeb'
                            : '#f0fdf4',
                        border: `1px solid ${
                          aiParseError
                            ? '#fca5a5'
                            : aiParseResult?.lowConfidenceWarning
                              ? '#f59e0b'
                              : '#86efac'
                        }`,
                        fontSize: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {aiParseError ? (
                        <strong style={{ color: '#991b1b' }}>{aiParseError}</strong>
                      ) : aiParseResult ? (
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span className={`badge ${aiParseResult.lowConfidenceWarning ? 'amber' : 'green'}`}>
                              Точност: {aiParseResult.confidencePct}% ({aiParseResult.model})
                            </span>
                            {aiParseResult.convertedFromBgn && (
                              <span className="badge blue">Авто-конверсия BGN → EUR (÷ 1.95583)</span>
                            )}
                            {aiParseResult.hasCertificate && (
                              <span className="badge green">Открит сертификат</span>
                            )}
                            {aiParseResult.batchNo && (
                              <span className="badge slate">Партида: {aiParseResult.batchNo}</span>
                            )}
                          </div>
                          {aiParseResult.lowConfidenceWarning && (
                            <div style={{ fontWeight: 700, color: '#92400e' }}>
                              Ниска сигурност при разчитане (под 92%). Проверете внимателно маркираните полета преди запис.
                            </div>
                          )}
                          {aiParseResult.notes && (
                            <div style={{ color: '#334155' }}>{aiParseResult.notes}</div>
                          )}
                        </>
                      ) : null}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>Категории:</span>
                    {QUICK_CATEGORIES.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        className={`filter-pill ${quickCat === c.key ? 'active' : ''}`}
                        style={{ padding: '3px 10px', fontSize: 11 }}
                        onClick={() => {
                          setQuickCat(c.key);
                          if (c.key !== 'all') setShowSuggestions(true);
                        }}
                      >
                        {c.label}
                      </button>
                    ))}
                    {(kind === 'delivery' || kind === 'invoice') && (
                      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={receiptPhase === 'phase2_original'}
                            onChange={(e) =>
                              setReceiptPhase(
                                e.target.checked ? 'phase2_original' : 'phase1_operational'
                              )
                            }
                          />
                          Хартиен оригинал
                        </label>
                        {kind === 'delivery' && !isEditMode && (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={alsoCreateInvoice}
                              onChange={(e) => setAlsoCreateInvoice(e.target.checked)}
                            />
                            Осчетоводи и входяща фактура
                          </label>
                        )}
                        {(alsoCreateInvoice || kind === 'invoice') && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <div className="seg" style={{ fontSize: 11 }}>
                              <button
                                type="button"
                                disabled={isFinancialLocked}
                                className={invoicePriceMode === 'excl_vat' ? 'active' : ''}
                                onClick={() => setInvoicePriceMode('excl_vat')}
                              >
                                Без ДДС (ДО)
                              </button>
                              <button
                                type="button"
                                disabled={isFinancialLocked}
                                className={invoicePriceMode === 'incl_vat' ? 'active' : ''}
                                onClick={() => setInvoicePriceMode('incl_vat')}
                              >
                                С вкл. ДДС
                              </button>
                            </div>
                            <ErpCombobox
                              size="sm"
                              searchable={false}
                              disabled={isFinancialLocked}
                              style={{ width: 145 }}
                              value={invoiceDocType}
                              onChange={(e) => setInvoiceDocType(e.target.value as InvoiceDocType)}
                            >
                              {(Object.keys(INVOICE_DOC_TYPE_META) as InvoiceDocType[]).map((k) => (
                                <option key={k} value={k}>
                                  {INVOICE_DOC_TYPE_META[k].label}
                                </option>
                              ))}
                            </ErpCombobox>
                            <ErpCombobox
                              size="sm"
                              searchable={false}
                              disabled={isFinancialLocked}
                              style={{ width: 195 }}
                              value={invoiceVatRegime}
                              onChange={(e) => setInvoiceVatRegime(e.target.value as InvoiceVatRegime)}
                            >
                              {activeTaxRegimes.map((reg) => (
                                <option key={reg.id} value={reg.id}>
                                  {reg.shortLabel}
                                </option>
                              ))}
                            </ErpCombobox>
                          </div>
                        )}
                      </div>
                    )}
                    {(kind === 'claim' || kind === 'transfer') && (
                      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                        <label
                          className="btn btn-sm"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}
                        >
                          <ErpIcon name="upload" size={13} />
                          <span>+ Качи файл ({photos.length})</span>
                          <input
                            type="file"
                            accept={ACCEPT_ALL_BUSINESS_DOCS}
                            multiple
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              void handleAttachScanFiles(e.target.files);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setPhotos((prev) => [
                              ...prev,
                              `${kind === 'claim' ? 'REKLAMACIA' : 'TRANSFER'}-FOTO-${new Date()
                                .toISOString()
                                .slice(11, 19)
                                .replace(/:/g, '')}.jpg`,
                            ])
                          }
                        >
                          + Бърза снимка
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Professional Horizontal Table (Acumatica Grid) */}
                <div className="table-wrap">
                  <table className="erp-doc-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>№</th>
                        <th>Код / Артикул</th>
                        <th>Мярка</th>
                        {(kind === 'delivery' || kind === 'invoice') && (
                          <>
                            <th>Поръчано</th>
                            <th>Оставащо</th>
                            <th>{kind === 'invoice' ? 'Фактурирано' : 'Получено'}</th>
                            <th>Разлика</th>
                          </>
                        )}
                        {kind === 'transfer' && (
                          <>
                            <th>Налично в изх. склад</th>
                            <th>Количество</th>
                            <th>Отворена ролка</th>
                          </>
                        )}
                        {kind === 'claim' && claimSubMode === 'claim' && (
                          <>
                            <th>Доставено к-во</th>
                            <th>Рекламирано к-во</th>
                            <th>Тип несъответствие</th>
                          </>
                        )}
                        {kind === 'claim' && claimSubMode === 'scrap' && (
                          <>
                            <th>Наличност в склада</th>
                            <th>Количество за брак</th>
                          </>
                        )}
                        {(kind === 'request' || kind === 'order' || kind === 'issue') && (
                          <th>Количество</th>
                        )}
                        {canSeePrices && (
                          <th>
                            {kind === 'claim' && claimSubMode === 'scrap'
                              ? 'Себестойност (EUR)'
                              : 'Ед. цена (EUR)'}
                          </th>
                        )}
                        {canSeePrices && (
                          <th>
                            {kind === 'claim'
                              ? claimSubMode === 'scrap'
                                ? 'Сума брак (EUR)'
                                : 'Сума претенция (EUR)'
                              : 'Сума ред (EUR)'}
                          </th>
                        )}
                        {(kind === 'request' || kind === 'order' || kind === 'issue' || kind === 'delivery') && (
                          <th>Наличност</th>
                        )}
                        {kind !== 'claim' || claimSubMode === 'scrap' ? (
                          <th>
                            {kind === 'transfer' || (kind === 'claim' && claimSubMode === 'scrap')
                              ? 'Контрол'
                              : 'КСС статус'}
                          </th>
                        ) : null}
                        <th>{kind === 'delivery' ? 'Причина' : 'Бележка'}</th>
                        <th style={{ width: 42 }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {enrichedLines.length === 0 ? (
                        <tr>
                          <td
                            colSpan={13}
                            style={{ textAlign: 'center', padding: 32, color: '#64748b' }}
                          >
                            Няма добавени артикули. Потърсете материал в лентата горе (Enter) или отворете{' '}
                            <strong>Каталог материали</strong> вдясно.
                          </td>
                        </tr>
                      ) : (
                        enrichedLines.map((row, idx) => {
                          const { line, mat } = row;
                          const isSelected = selectedRow?.line.lineId === line.lineId;
                          const isBlocked = row.lineStatus === 'blocked_hard_pending_okd';
                          const delta = Number((line.qtyReceived - line.qtyOrdered).toFixed(3));
                          const u = mat ? fmtUnitBg(mat.unit) : fmtUnitBg(line.vendorUnit || 'бр.');
                          return (
                            <tr
                              key={line.lineId}
                              className={`${isSelected ? 'selected-line' : ''} ${isBlocked ? 'blocked-line' : ''}`}
                              onClick={() => setSelectedLineId(line.lineId)}
                            >
                              <td style={{ color: '#94a3b8', fontWeight: 700 }}>
                                {String(idx + 1).padStart(2, '0')}
                              </td>
                              <td style={{ minWidth: 210 }}>
                                {line.aiRawDescription || !mat ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <ErpCombobox
                                      size="sm"
                                      searchable
                                      disabled={isFinancialLocked}
                                      popoverMinWidth={420}
                                      options={buildMaterialComboboxOptions(activeMaterials, {
                                        canSeePrices,
                                        getCsStock: (mId) => getStockQty('WH-CS', mId),
                                        includeAllOption: {
                                          value: '',
                                          label: line.isServiceLine
                                            ? 'Транспорт / Услуга (извън склад)'
                                            : `Несвързан артикул: ${line.vendorDescription || line.aiRawDescription || 'избери от каталога'}`,
                                        },
                                      })}
                                      style={{
                                        borderColor:
                                          (!mat && !line.isServiceLine) || (line.aiConfidencePct ?? 100) < 92
                                            ? '#f59e0b'
                                            : undefined,
                                      }}
                                      value={line.materialId}
                                      onChange={(e) => {
                                        const chosenId = e.target.value;
                                        updateLineField(line.lineId, {
                                          materialId: chosenId,
                                          isServiceLine: chosenId ? false : line.isServiceLine,
                                          aiMappingSaved: false,
                                        });
                                      }}
                                    />
                                    <div style={{ fontSize: 10.5, color: '#475569', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                      {line.vendorSkuCode && (
                                        <span className="badge slate" style={{ fontSize: 9.5, padding: '0 5px', fontFamily: 'monospace' }}>
                                          Код: {line.vendorSkuCode}
                                        </span>
                                      )}
                                      {line.isServiceLine && (
                                        <span className="badge blue" style={{ fontSize: 9.5, padding: '0 5px' }}>
                                          Услуга / Транспорт
                                        </span>
                                      )}
                                      {(line.vendorDescription || line.aiRawDescription) && (
                                        <span>
                                          От фактура: „{line.vendorDescription || line.aiRawDescription}“
                                        </span>
                                      )}
                                      {line.aiConfidencePct !== undefined && (
                                        <span className={`badge ${line.aiConfidencePct < 92 ? 'amber' : 'green'}`} style={{ fontSize: 9.5, padding: '0 5px' }}>
                                          AI {line.aiConfidencePct}%
                                        </span>
                                      )}
                                      {!mat && !line.isServiceLine && can('create_material', 3) && !isFinancialLocked && (
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          style={{ padding: '1px 6px', fontSize: 10, borderColor: '#93c5fd', color: '#1d4ed8' }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handleQuickCreateMaterialForLine(line);
                                          }}
                                        >
                                          + Заведи в каталога
                                        </button>
                                      )}
                                      {mat && line.aiRawDescription && line.aiRawDescription.toLowerCase() !== mat.name.toLowerCase() && !line.aiMappingSaved && (
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          style={{ padding: '1px 6px', fontSize: 10 }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void runMutation(
                                              (eng, ctx) =>
                                                eng.updateMaterialDetails(ctx, {
                                                  materialId: mat.id,
                                                  addSupplierMapping: line.vendorDescription || line.aiRawDescription!,
                                                }),
                                              `Запомнено съответствие „${line.vendorDescription || line.aiRawDescription}“ -> ${mat.name}.`
                                            ).then((ok) => {
                                              if (ok) updateLineField(line.lineId, { aiMappingSaved: true });
                                            });
                                          }}
                                        >
                                          Запомни в речника
                                        </button>
                                      )}
                                      {line.aiMappingSaved && (
                                        <span className="badge green" style={{ fontSize: 9.5 }}>Запомнено</span>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <>
                                    <div className="erp-item-title">
                                      {mat?.name || line.materialId}
                                    </div>
                                    <div style={{ fontSize: 11.5, color: '#64748b', display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2, alignItems: 'center' }}>
                                      <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#2d77b4' }}>{mat?.code}</span>
                                      {mat && fmtMaterialPackagingBadge(mat) && (
                                        <span className="erp-item-pack-sub">
                                          · {fmtMaterialPackagingBadge(mat)}
                                        </span>
                                      )}
                                      <span>·</span>
                                      <span>{mat?.buyerRoleOwner || 'Общи'}</span>
                                    </div>
                                  </>
                                )}
                              </td>
                              <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                                <span className="uom-pill">{u}</span>
                                {u === 'т' && (
                                  <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 2 }}>
                                    {Math.round(row.effectiveQty * 1000).toLocaleString('bg-BG')} кг
                                  </div>
                                )}
                              </td>

                              {(kind === 'delivery' || kind === 'invoice') && (
                                <>
                                  <td style={{ whiteSpace: 'nowrap', fontWeight: 600, color: linkedOrder ? undefined : '#94a3b8' }}>
                                    {linkedOrder ? `${line.qtyOrdered} ${u}` : '-'}
                                  </td>
                                  <td style={{ whiteSpace: 'nowrap', color: linkedOrder ? '#475569' : '#94a3b8' }}>
                                    {linkedOrder ? `${line.qtyRemaining} ${u}` : '-'}
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpUomQtyInput
                                      value={line.qtyReceived}
                                      unit={u}
                                      disabled={isFinancialLocked}
                                      onValueChange={(v) =>
                                        updateLineField(line.lineId, {
                                          qtyReceived: v,
                                          qty: v,
                                          lineTotalOverrideEur: undefined,
                                        })
                                      }
                                    />
                                  </td>
                                  <td
                                    style={{
                                      whiteSpace: 'nowrap',
                                      fontWeight: linkedOrder ? 800 : 600,
                                      color: !linkedOrder ? '#94a3b8' : delta === 0 ? '#15803d' : '#dc2626',
                                    }}
                                  >
                                    {linkedOrder ? `${delta > 0 ? `+${delta}` : delta} ${u}` : '-'}
                                  </td>
                                </>
                              )}

                              {kind === 'transfer' && (
                                <>
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <strong
                                      style={{
                                        color: row.whStock >= line.qty ? '#15803d' : '#dc2626',
                                      }}
                                    >
                                      {row.whStock} {u}
                                    </strong>
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpUomQtyInput
                                      value={line.qty}
                                      unit={u}
                                      onValueChange={(v) =>
                                        updateLineField(line.lineId, {
                                          qty: v,
                                        })
                                      }
                                    />
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                        <input
                                          type="checkbox"
                                          checked={line.isPartialRoll}
                                          onChange={(e) =>
                                            updateLineField(line.lineId, {
                                              isPartialRoll: e.target.checked,
                                              openRollPhotoName: e.target.checked
                                                ? line.openRollPhotoName || `ROLKA-${mat?.code || idx + 1}.jpg`
                                                : '',
                                            })
                                          }
                                        />
                                        <span>Частичен остатък</span>
                                      </label>
                                      {line.isPartialRoll && (
                                        <span className="badge blue" style={{ fontSize: 10 }}>
                                          {line.openRollPhotoName || 'Снимка остатък'}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                </>
                              )}

                              {kind === 'claim' && claimSubMode === 'claim' && (
                                <>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpUomQtyInput
                                      value={line.qtyDelivered}
                                      unit={u}
                                      minWidth={96}
                                      onValueChange={(v) =>
                                        updateLineField(line.lineId, {
                                          qtyDelivered: v,
                                        })
                                      }
                                    />
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpUomQtyInput
                                      value={line.qty}
                                      unit={u}
                                      minWidth={96}
                                      onValueChange={(v) =>
                                        updateLineField(line.lineId, {
                                          qty: v,
                                        })
                                      }
                                    />
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpCombobox
                                      size="sm"
                                      searchable={false}
                                      style={{ minWidth: 165 }}
                                      value={line.discrepancyType}
                                      onChange={(e) => {
                                        const nextType = e.target.value as ClaimDiscrepancyType;
                                        updateLineField(line.lineId, {
                                          discrepancyType: nextType,
                                          hasDamage:
                                            nextType === 'damaged_packaging' ||
                                            nextType === 'defective_material',
                                        });
                                      }}
                                    >
                                      {(Object.keys(DISCREPANCY_LABELS) as ClaimDiscrepancyType[]).map((k) => (
                                        <option key={k} value={k}>
                                          {DISCREPANCY_LABELS[k]}
                                        </option>
                                      ))}
                                    </ErpCombobox>
                                  </td>
                                </>
                              )}

                              {kind === 'claim' && claimSubMode === 'scrap' && (
                                <>
                                  <td style={{ whiteSpace: 'nowrap' }}>
                                    <strong
                                      style={{
                                        color: row.whStock >= line.qty ? '#15803d' : '#dc2626',
                                      }}
                                    >
                                      {row.whStock} {u}
                                    </strong>
                                  </td>
                                  <td onClick={(e) => e.stopPropagation()}>
                                    <ErpUomQtyInput
                                      value={line.qty}
                                      unit={u}
                                      onValueChange={(v) =>
                                        updateLineField(line.lineId, {
                                          qty: v,
                                        })
                                      }
                                    />
                                  </td>
                                </>
                              )}

                              {(kind === 'request' || kind === 'order' || kind === 'issue') && (
                                <td onClick={(e) => e.stopPropagation()}>
                                  <ErpUomQtyInput
                                    value={line.qty}
                                    unit={u}
                                    disabled={isFinancialLocked}
                                    onValueChange={(v) =>
                                      updateLineField(line.lineId, {
                                        qty: v,
                                      })
                                    }
                                  />
                                </td>
                              )}

                              {canSeePrices && (
                                <td onClick={(e) => e.stopPropagation()}>
                                  <div className="erp-uom-qty-group" style={{ minWidth: 112, height: 30 }}>
                                    <input
                                      className="erp-uom-qty-field"
                                      type="number"
                                      step="any"
                                      min="0"
                                      disabled={isFinancialLocked}
                                      value={line.unitPriceEur}
                                      onChange={(e) =>
                                        updateLineField(line.lineId, {
                                          unitPriceEur: Number(e.target.value || 0),
                                          lineTotalOverrideEur: undefined,
                                        })
                                      }
                                    />
                                    <span className="erp-uom-qty-addon">€ / {u}</span>
                                  </div>
                                </td>
                              )}
                              {canSeePrices && (
                                <td style={{ whiteSpace: 'nowrap', fontWeight: 700, color: '#174675' }}>
                                  <div>{fmtEur(row.lineTotalEur)}</div>
                                  <div style={{ fontSize: 10, color: '#64748b', fontWeight: 600 }}>
                                    {row.effectiveQty} {u} × {fmtUnitPricePerUom(line.unitPriceEur, u, true)}
                                  </div>
                                </td>
                              )}

                              {(kind === 'request' || kind === 'order' || kind === 'issue' || kind === 'delivery') && (
                                <td style={{ whiteSpace: 'nowrap' }}>
                                  <span
                                    style={{
                                      fontWeight: 700,
                                      color: row.whStock > 0 ? '#15803d' : '#b45309',
                                    }}
                                  >
                                    {row.whStock} {u}
                                  </span>
                                  {row.bufStock > 0 && (
                                    <div style={{ fontSize: 10, color: '#0369a1' }}>
                                      Буфер: {row.bufStock} {u}
                                    </div>
                                  )}
                                </td>
                              )}

                              {(kind !== 'claim' || claimSubMode === 'scrap') && (
                                <td>
                                  <span
                                    className={`badge ${
                                      row.lineStatus === 'ok'
                                        ? 'green'
                                        : row.lineStatus === 'soft_warning'
                                          ? 'amber'
                                          : 'red'
                                    }`}
                                  >
                                    {row.statusHint}
                                  </span>
                                  {kind === 'delivery' && (
                                    <label
                                      style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, marginTop: 3, cursor: 'pointer' }}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={line.hasDamage}
                                        onChange={(e) =>
                                          updateLineField(line.lineId, {
                                            hasDamage: e.target.checked,
                                          })
                                        }
                                      />
                                      Щета
                                    </label>
                                  )}
                                </td>
                              )}

                              <td onClick={(e) => e.stopPropagation()}>
                                <input
                                  className="input"
                                  style={{ height: 29, fontSize: 11.5, minWidth: 120 }}
                                  placeholder={kind === 'delivery' ? 'Причина липса/щета...' : 'Бележка...'}
                                  value={kind === 'delivery' ? line.reason : line.note}
                                  onChange={(e) =>
                                    updateLineField(
                                      line.lineId,
                                      kind === 'delivery'
                                        ? { reason: e.target.value }
                                        : { note: e.target.value }
                                    )
                                  }
                                />
                              </td>

                              <td onClick={(e) => e.stopPropagation()}>
                                {!isFinancialLocked && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    style={{ padding: '2px 7px', color: '#dc2626' }}
                                    title="Премахни реда"
                                    onClick={() => removeLine(line.lineId)}
                                  >
                                    ✕
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Acumatica Bottom Live Status Bar for Clicked Row */}
                <div className="erp-doc-statusbar">
                  {selectedRow ? (
                    <div className="erp-doc-statusbar-metrics">
                      <strong style={{ color: '#174675' }}>
                        {selectedRow.mat?.code} · {selectedRow.mat?.name}
                      </strong>
                      <span>
                        Налично ЦС:{' '}
                        <strong>
                          {selectedRow.csStock} {fmtUnitBg(selectedRow.mat?.unit || '')}
                        </strong>
                      </span>
                      <span>|</span>
                      <span>
                        Налично Обект:{' '}
                        <strong>
                          {selectedRow.siteStock} {fmtUnitBg(selectedRow.mat?.unit || '')}
                        </strong>
                      </span>
                      <span>|</span>
                      <span>
                        Свободен буфер:{' '}
                        <strong style={{ color: selectedRow.bufStock > 0 ? '#15803d' : '#64748b' }}>
                          {selectedRow.bufStock} {fmtUnitBg(selectedRow.mat?.unit || '')}
                        </strong>
                      </span>
                      <span>|</span>
                      <span>
                        Остатък по КСС лимит:{' '}
                        <strong>
                          {selectedRow.kssRemaining !== null
                            ? `${selectedRow.kssRemaining} ${fmtUnitBg(selectedRow.kss?.unit || '')}`
                            : 'Без КСС ред'}
                        </strong>
                      </span>
                      {canSeePrices && (
                        <>
                          <span>|</span>
                          <span>
                            Активна цена:{' '}
                            <strong>
                              {fmtEur(selectedRow.activePriceInfo.price)} ({selectedRow.activePriceInfo.source})
                            </strong>
                          </span>
                        </>
                      )}
                    </div>
                  ) : (
                    <span>Кликнете върху ред от таблицата, за да видите наличностите в ЦС, Обекта, Буфера и КСС остатъка.</span>
                  )}
                </div>
              </>
            )}

            {activeTab === 'photos' && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 13.5, color: '#18283d' }}>
                      Снимки от Рампа, Стокови разписки и Фактури
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      {sourceRampDelivery
                        ? `Заредени от рампа протокол ${sourceRampDelivery.code} (Домакин: ${sourceRampDelivery.rampSubmittedBy || sourceRampDelivery.createdBy})`
                        : 'Прикачете снимка на стоката, товарителницата или фактурата.'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <label
                      className="btn btn-sm btn-primary"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}
                    >
                      <ErpIcon name="upload" size={14} />
                      <span>+ Качи файл (PDF / Excel / Word / CSV / Снимка)</span>
                      <input
                        type="file"
                        accept={ACCEPT_ALL_BUSINESS_DOCS}
                        multiple
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          void handleAttachScanFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                      onClick={() =>
                        setPhotos((prev) => [
                          ...prev,
                          `RAMP-STOKA-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.jpg`,
                        ])
                      }
                    >
                      <ErpIcon name="cam" size={14} />
                      <span>Бърза снимка стока</span>
                    </button>
                  </div>
                </div>

                {photos.length === 0 ? (
                  <div style={{ padding: 28, textAlign: 'center', background: '#f8fafc', borderRadius: 8, color: '#64748b' }}>
                    Няма прикачени снимки или сканирани фактури към този документ.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
                    {photos.map((p, idx) => (
                      <div
                        key={`${p}-${idx}`}
                        style={{
                          padding: 12,
                          borderRadius: 8,
                          border: '1px solid #cbd5e1',
                          background: '#f8fbff',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ color: '#475569' }}>
                          <ErpIcon name={p.toLowerCase().endsWith('.pdf') ? 'doc' : 'cam'} size={20} />
                        </div>
                        <div style={{ fontWeight: 700, fontSize: 12, wordBreak: 'break-all' }}>{p}</div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ alignSelf: 'flex-start', color: '#dc2626' }}
                          onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          Премахни
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'checks' && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ fontWeight: 800, fontSize: 13.5, color: '#18283d' }}>
                  Живи автоматични проверки (100% изчислени от реалната база)
                </div>
                {liveChecks.map((chk, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: `1px solid ${
                        chk.tone === 'red' ? '#fecaca' : chk.tone === 'amber' ? '#fde68a' : '#bbf7d0'
                      }`,
                      background:
                        chk.tone === 'red' ? '#fef2f2' : chk.tone === 'amber' ? '#fffbeb' : '#f0fdf4',
                      color:
                        chk.tone === 'red' ? '#991b1b' : chk.tone === 'amber' ? '#92400e' : '#166534',
                      fontSize: 12.5,
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <span>{chk.tone === 'green' ? '✓' : chk.tone === 'amber' ? '!' : '✕'}</span>
                    <span>{chk.text}</span>
                  </div>
                ))}
              </div>
            )}

            {activeTab === 'audit' && (
              <div style={{ padding: 14 }}>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Време</th>
                        <th>Потребител</th>
                        <th>Действие</th>
                        <th>Документ</th>
                        <th>Промяна</th>
                      </tr>
                    </thead>
                    <tbody>
                      {relatedAuditLogs.map((a) => {
                        const formatted = formatAuditEntryBg(a);
                        return (
                          <tr key={a.id}>
                            <td style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>
                              {a.timestamp.slice(0, 16).replace('T', ' ')}
                            </td>
                            <td>{a.actorName}</td>
                            <td>
                              <span className="badge blue">{formatted.actionBg}</span>
                            </td>
                            <td style={{ fontWeight: 600 }}>{a.entityLabel}</td>
                            <td style={{ fontSize: 11.5, color: '#334155' }}>{formatted.changeBg}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT-HAND SPLIT-SCREEN CATALOG PANEL (NO dimming backdrop — document stays visible on the left!) */}
      {catalogOpen && (
        <aside className="erp-split-catalog" aria-label="Каталог материали">
          <div className="erp-split-catalog-head">
            <div>
              <div style={{ fontWeight: 800, fontSize: 14, color: '#18283d' }}>
                Каталог материали ({catalogList.length})
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                Маркирайте артикули и задайте количество директно тук
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setCatalogOpen(false)}>
              ✕
            </button>
          </div>

          <div className="erp-split-catalog-body">
            <input
              className="input"
              placeholder="Търси по име, код, Баер..."
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {QUICK_CATEGORIES.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  className={`filter-pill ${catalogCategory === c.key ? 'active' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 10.5 }}
                  onClick={() => setCatalogCategory(c.key)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {catalogList.map((m) => {
              const selectedQty = catalogSelection[m.id] ?? 0;
              const checked = catalogSelection[m.id] !== undefined && selectedQty > 0;
              const csQty = getStockQty('WH-CS', m.id);
              const u = fmtUnitBg(m.unit) || 'бр.';
              const packLabel = fmtMaterialPackagingBadge(m);
              return (
                <div
                  key={m.id}
                  className={`erp-split-catalog-item ${checked ? 'checked' : ''}`}
                >
                  <div className="erp-split-catalog-row1">
                    <input
                      type="checkbox"
                      checked={checked}
                      style={{ marginTop: 2, flexShrink: 0 }}
                      onChange={(e) => {
                        setCatalogSelection((prev) => {
                          const next = { ...prev };
                          if (e.target.checked) next[m.id] = 1;
                          else delete next[m.id];
                          return next;
                        });
                      }}
                    />
                    <div className="erp-split-catalog-name">{m.name}</div>
                    <span className="uom-pill">{u}</span>
                  </div>
                  <div className="erp-split-catalog-sub">
                    <span style={{ fontFamily: 'monospace', color: '#2d77b4', fontWeight: 700 }}>
                      {m.code}
                    </span>
                    {packLabel && <span className="erp-item-pack-sub">· {packLabel}</span>}
                  </div>
                  <div className="erp-split-catalog-row2">
                    <div
                      className="erp-split-catalog-meta"
                      title={`${m.code} · ЦС: ${csQty.toLocaleString('bg-BG')} ${u}${canSeePrices ? ` · ${fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}` : ''}`}
                    >
                      ЦС: <strong>{csQty.toLocaleString('bg-BG')} {u}</strong>
                      {canSeePrices && (
                        <>
                          {' '}·{' '}
                          <strong style={{ color: '#0f4c81' }}>
                            {fmtUnitPricePerUom(m.unitPriceEur, m.unit, true)}
                          </strong>
                        </>
                      )}
                    </div>
                    <div className="erp-split-catalog-qty">
                      <ErpUomQtyInput
                        value={selectedQty}
                        unit={u}
                        placeholder="0"
                        minWidth={98}
                        height={30}
                        onValueChange={(v) => {
                          setCatalogSelection((prev) => {
                            const next = { ...prev };
                            if (v > 0) next[m.id] = v;
                            else delete next[m.id];
                            return next;
                          });
                        }}
                      />
                    </div>
                  </div>
                  {selectedQty > 0 && (
                    <div
                      style={{
                        marginLeft: 24,
                        fontSize: 11,
                        fontWeight: 800,
                        color: '#15803d',
                        background: '#f0fdf4',
                        border: '1px solid #bbf7d0',
                        borderRadius: 5,
                        padding: '2px 7px',
                        alignSelf: 'flex-start',
                      }}
                    >
                      {selectedQty.toLocaleString('bg-BG')} {u}
                      {canSeePrices
                        ? ` = ${fmtEur(selectedQty * m.unitPriceEur)}`
                        : ' (заявено количество)'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="erp-split-catalog-foot">
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#354b67' }}>
              Избрани: {Object.keys(catalogSelection).length}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCatalogSelection({})}
              >
                Изчисти
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleAddFromCatalog}
              >
                + Добави избраните
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* AI ASSISTANT CONFIRMATION DIALOG FOR AUTO-CREATING NEW SUPPLIER (Human-in-the-Loop) */}
      {aiSupplierModalOpen && unknownSupplierDraft && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) {
              setAiSupplierModalOpen(false);
              setAiSupplierFormError(null);
            }
          }}
        >
          <div
            className="erp-ai-supplier-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="erp-ai-supplier-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            {(() => {
              const nextAutoSupCode = nextSupplierCode(
                state.suppliers,
                state.settings.numberingPrefixes
              );
              const liveCheck = validateSupplierDraftForConfirmation(
                unknownSupplierDraft,
                state.suppliers,
                state.settings.companyProfile,
                { allowInvalidChecksum: aiSupplierAllowChecksumOverride }
              );
              const cleanEik = liveCheck.cleanEik;
              const checksumOnlyIssue =
                !liveCheck.ok &&
                !liveCheck.duplicateSupplier &&
                (cleanEik.length === 9 || cleanEik.length === 13) &&
                !liveCheck.eikChecksumValid;

              return (
                <>
                  <div className="erp-ai-supplier-head">
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                        <span className="badge blue">AI асистент · Входяща фактура</span>
                        <span className="badge slate">Автоматичен код: {nextAutoSupCode}</span>
                      </div>
                      <h3
                        id="erp-ai-supplier-modal-title"
                        style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f294a', lineHeight: 1.3 }}
                      >
                        Нов доставчик извън справочника - да го създам ли?
                      </h3>
                      <div style={{ fontSize: 11.8, color: '#475569', marginTop: 3 }}>
                        Прегледайте извлечените от фактурата реквизити и при нужда коригирайте преди запис в справочника.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      title="Затвори прозореца"
                      onClick={() => {
                        setAiSupplierModalOpen(false);
                        setAiSupplierFormError(null);
                      }}
                    >
                      ✕
                    </button>
                  </div>

                  <div className="overlay-body" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {liveCheck.duplicateSupplier && (
                      <div
                        role="alert"
                        style={{
                          padding: '8px 11px',
                          borderRadius: 7,
                          background: '#fffbeb',
                          border: '1px solid #fcd34d',
                          color: '#92400e',
                          fontSize: 12,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          Доставчик с ЕИК <strong>{cleanEik}</strong> вече съществува:{' '}
                          <strong>
                            {liveCheck.duplicateSupplier.code || liveCheck.duplicateSupplier.id} ·{' '}
                            {liveCheck.duplicateSupplier.name}
                          </strong>
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => {
                            const dup = liveCheck.duplicateSupplier!;
                            setSupplierId(dup.id);
                            setUnknownSupplierDraft(null);
                            setOrderId('');
                            setAiSupplierModalOpen(false);
                            setAiSupplierFormError(null);
                            showToast(
                              `Доставчикът „${dup.name}“ е избран от справочника.`,
                              'ok'
                            );
                          }}
                        >
                          Избери от справочника
                        </button>
                      </div>
                    )}

                    {aiSupplierFormError && !liveCheck.duplicateSupplier && (
                      <div
                        role="alert"
                        style={{
                          padding: '8px 11px',
                          borderRadius: 7,
                          background: '#fef2f2',
                          border: '1px solid #fecaca',
                          color: '#991b1b',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        {aiSupplierFormError}
                      </div>
                    )}

                    <div className="erp-ai-supplier-grid">
                      <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                        <label>Име на доставчика *</label>
                        <input
                          value={unknownSupplierDraft.name}
                          onChange={(e) => {
                            setAiSupplierFormError(null);
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, name: e.target.value } : prev
                            );
                          }}
                          placeholder="Напр. „ТОПЛИВО“ АД"
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span>ЕИК *</span>
                          {cleanEik.length > 0 && (
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                color:
                                  liveCheck.eikChecksumValid && !liveCheck.duplicateSupplier
                                    ? '#15803d'
                                    : '#b45309',
                              }}
                            >
                              {liveCheck.eikChecksumValid && !liveCheck.duplicateSupplier
                                ? '✓ Валиден ЕИК'
                                : 'Проверете ЕИК'}
                            </span>
                          )}
                        </label>
                        <input
                          value={unknownSupplierDraft.eik}
                          onChange={(e) => {
                            const nextRawEik = e.target.value;
                            const nextDigits = normalizeEikDigits(nextRawEik);
                            setAiSupplierFormError(null);
                            setUnknownSupplierDraft((prev) => {
                              if (!prev) return prev;
                              const prevDefaultVat = prev.eik ? `BG${normalizeEikDigits(prev.eik)}` : '';
                              const shouldSyncVat =
                                !prev.vatNumber || prev.vatNumber.trim().toUpperCase() === prevDefaultVat;
                              return {
                                ...prev,
                                eik: nextRawEik,
                                vatNumber: shouldSyncVat
                                  ? nextDigits
                                    ? `BG${nextDigits}`
                                    : ''
                                  : prev.vatNumber,
                              };
                            });
                          }}
                          placeholder="Напр. 831924394"
                          style={{ fontFamily: 'monospace', fontWeight: 700 }}
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>ИД № по ЗДДС</label>
                        <input
                          value={unknownSupplierDraft.vatNumber || ''}
                          onChange={(e) => {
                            setAiSupplierFormError(null);
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, vatNumber: e.target.value } : prev
                            );
                          }}
                          placeholder={cleanEik ? `BG${cleanEik}` : 'BG...'}
                          style={{ fontFamily: 'monospace', fontWeight: 600 }}
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>Адрес по регистрация</label>
                        <input
                          value={unknownSupplierDraft.registeredAddress || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, registeredAddress: e.target.value } : prev
                            )
                          }
                          placeholder="гр. София, ул. ..."
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>МОЛ</label>
                        <input
                          value={unknownSupplierDraft.molName || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, molName: e.target.value } : prev
                            )
                          }
                          placeholder="Име на управител / МОЛ"
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>Телефон</label>
                        <input
                          value={unknownSupplierDraft.phone || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, phone: e.target.value } : prev
                            )
                          }
                          placeholder="+359 ..."
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>Имейл</label>
                        <input
                          value={unknownSupplierDraft.email || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, email: e.target.value } : prev
                            )
                          }
                          placeholder="sales@..."
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>Банка</label>
                        <input
                          value={unknownSupplierDraft.bankName || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, bankName: e.target.value } : prev
                            )
                          }
                          placeholder="Обслужваща банка"
                        />
                      </div>

                      <div className="erp-doc-field">
                        <label>IBAN</label>
                        <input
                          value={unknownSupplierDraft.iban || ''}
                          onChange={(e) =>
                            setUnknownSupplierDraft((prev) =>
                              prev ? { ...prev, iban: e.target.value } : prev
                            )
                          }
                          placeholder="BG..."
                          style={{ fontFamily: 'monospace', fontWeight: 600 }}
                        />
                      </div>
                    </div>

                    {checksumOnlyIssue && (
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          fontSize: 11.8,
                          color: '#92400e',
                          background: '#fffbeb',
                          border: '1px solid #fde68a',
                          borderRadius: 6,
                          padding: '6px 9px',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={aiSupplierAllowChecksumOverride}
                          onChange={(e) => {
                            setAiSupplierAllowChecksumOverride(e.target.checked);
                            if (e.target.checked) setAiSupplierFormError(null);
                          }}
                        />
                        <span>
                          Контролната цифра на ЕИК не е стандартна - потвърждавам записа след проверка с документа
                        </span>
                      </label>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                        paddingTop: 6,
                        borderTop: '1px solid #e2e8f0',
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => {
                          setAiSupplierModalOpen(false);
                          setAiSupplierFormError(null);
                        }}
                      >
                        Откажи (ще избера ръчно)
                      </button>
                      <button
                        type="button"
                        className="erp-doc-btn-primary"
                        disabled={busy || Boolean(liveCheck.duplicateSupplier)}
                        onClick={() => void handleConfirmCreateSupplierFromModal()}
                      >
                        ✓ Потвърди и създай доставчика
                      </button>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* SMALL FINAL CONFIRMATION MODAL ONLY (Summary, Total, PIN/Signature or Soft override) */}
      {confirmModalOpen && (
        <div className="modal-backdrop" onClick={() => setConfirmModalOpen(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="overlay-head">
              <h3 style={{ margin: 0, fontSize: 15 }}>Потвърждение: {cfg.cta}</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConfirmModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {kind === 'delivery' && comboSaveNotice && (
                <div
                  role="alert"
                  style={{
                    fontSize: 12.5,
                    background: '#fff7ed',
                    color: '#9a3412',
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid #fed7aa',
                    lineHeight: 1.45,
                  }}
                >
                  {comboSaveNotice}
                </div>
              )}
              <div style={{ fontSize: 12.5, background: '#f8fafc', padding: 10, borderRadius: 8, border: '1px solid #e2e8f0' }}>
                <div>
                  Обект: <strong>{activeSite?.name || siteId}</strong>
                  {levelCode ? ` · Ниво ${levelCode}` : ''}
                </div>
                <div>
                  Позиции: <strong>{lines.length} артикула</strong>
                </div>
                {canSeePrices && (
                  <div>
                    Общо (без ДДС / с ДДС):{' '}
                    <strong>
                      {fmtEur(subtotalExVat)} / {fmtEur(totalIncVat)}
                    </strong>
                  </div>
                )}
              </div>

              {hardBlockedCount > 0 && (
                <div style={{ fontSize: 12, padding: 9, borderRadius: 7, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
                  <strong>Лимитен контрол:</strong>{' '}
                  {kind === 'transfer' || (kind === 'claim' && claimSubMode === 'scrap')
                    ? `${hardBlockedCount} ред(а) надвишават наличността в изходящия склад. Коригирайте количеството преди запис.`
                    : `${lines.length - hardBlockedCount} валидни реда ще бъдат записани, а ${hardBlockedCount} ред(а) ще изчакат одобрение от ОКД.`}
                </div>
              )}

              {softWarningCount > 0 && (
                <div className="form-field">
                  <label className="form-label">Причина за отклонение (по избор)</label>
                  <input
                    className="input"
                    placeholder="Напр. Ускорен график по разпореждане на ПТО..."
                    value={softOverrideReason}
                    onChange={(e) => setSoftOverrideReason(e.target.value)}
                  />
                </div>
              )}

              {kind === 'issue' && (
                <>
                  <div className="form-field">
                    <label className="form-label">ПИН идентификация на получател (4 цифри)</label>
                    <input
                      className="input"
                      type="password"
                      maxLength={6}
                      placeholder="Напр. 1234"
                      value={confirmPin}
                      onChange={(e) => setConfirmPin(e.target.value)}
                    />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={confirmSigned}
                      onChange={(e) => setConfirmSigned(e.target.checked)}
                    />
                    Потвърждавам електронен подпис на бригадира при получаване
                  </label>
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setConfirmModalOpen(false)}
                >
                  Отказ
                </button>
                <button
                  type="button"
                  className="erp-doc-btn-primary"
                  disabled={busy}
                  onClick={() => void handleFinalSubmit()}
                >
                  ✓ Потвърди и запиши
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// =========================================================================
// PART B REUSABLE UI PANEL: 1-Click KSS & 14-Day Radar Procurement Generator
// =========================================================================
export function KssProcurementGeneratorPanel({
  siteId,
  selectedKssIds,
  selectedLevelCodes,
  defaultFromRadar = false,
  controlDateIso,
}: {
  siteId: string;
  selectedKssIds?: string[];
  selectedLevelCodes?: string[];
  defaultFromRadar?: boolean;
  controlDateIso?: string;
}) {
  const { state, can, canSeePrices, busy, runMutation, showToast } = useErp();
  const [fromRadar, setFromRadar] = useState<boolean>(defaultFromRadar);

  const plan: KssProcurementPlan = useMemo(
    () =>
      buildProcurementPlanFromKss(state, {
        siteId,
        kssIds: !fromRadar && selectedKssIds && selectedKssIds.length > 0 ? selectedKssIds : undefined,
        levelCodes:
          !fromRadar && selectedLevelCodes && selectedLevelCodes.length > 0
            ? selectedLevelCodes
            : undefined,
        from14DayRadar: fromRadar,
        controlDateIso,
      }),
    [state, siteId, selectedKssIds, selectedLevelCodes, fromRadar, controlDateIso]
  );

  return (
    <div
      className="panel"
      style={{
        borderLeft: '4px solid #3974bd',
        background: '#f8fbff',
        marginBottom: 12,
      }}
    >
      <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <span className="panel-title">
            Снабдяване от остойностено КСС и 14-дневен радар
          </span>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            Обхват: <strong>{plan.sourceLabel}</strong> · Филтрира само складови позиции, приспада ЦС и Свободен буфер
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn btn-sm ${!fromRadar ? 'btn-primary' : ''}`}
            onClick={() => setFromRadar(false)}
          >
            От маркираното КСС
          </button>
          <button
            type="button"
            className={`btn btn-sm ${fromRadar ? 'btn-primary' : ''}`}
            onClick={() => setFromRadar(true)}
          >
            Зареди от 14-дневния радар
          </button>
        </div>
      </div>

      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Live counters */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="badge blue">Складови позиции: {plan.mappedStockLinesCount}</span>
          <span className="badge slate">Пропуснати СМР услуги: {plan.skippedServiceSmrCount}</span>
          {plan.unmappedWarningCount > 0 && (
            <span className="badge red">
              {fmtCountBg(plan.unmappedWarningCount, 'позиция чака', 'позиции чакат')} свързване
            </span>
          )}
          <span className="badge green">
            Покрито от ЦС/Буфер: {plan.transferSuggestions.length} поз.
            {canSeePrices ? ` (икономия ${fmtEur(plan.totalTransferSavingsEur)})` : ''}
          </span>
          <span className="badge amber">
            Чист недостиг: {plan.shortageLines.length} поз. · {fmtCountBg(plan.requestsByBuyer.length, 'баер', 'баери')}
            {canSeePrices ? ` · ${fmtEur(plan.totalShortageEur)}` : ''}
          </span>
        </div>

        {/* 1-Click Action Buttons */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {plan.transferSuggestions.length > 0 && can('transfer_material', 2) && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: '#ecfdf5', borderColor: '#6ee7b7', color: '#065f46', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
              disabled={busy}
              onClick={async () => {
                const res = await runMutation(
                  (eng, ctx) =>
                    eng.createTransfersFromKssPlan(ctx, {
                      siteId,
                      suggestions: plan.transferSuggestions,
                    }),
                  'Вътрешните трансфери от ЦС / Свободен буфер са създадени.'
                );
                if (res) {
                  showToast(
                    `Създадени ${res.createdTransfers.length} трансфера от ЦС/Буфер (${fmtScopedEur(res.totalSavingsEur, canSeePrices)} икономия).`,
                    'ok'
                  );
                }
              }}
            >
              <ErpIcon name="refresh" size={14} />
              <span>
                Създай вътрешен трансфер от ЦС/Буфер ({plan.transferSuggestions.length} поз.
                {canSeePrices ? ` · икономия ${fmtEur(plan.totalTransferSavingsEur)}` : ''})
              </span>
            </button>
          )}

          {can('create_request', 3) && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              disabled={busy || plan.requestsByBuyer.length === 0}
              onClick={async () => {
                const res = await runMutation(
                  (eng, ctx) =>
                    eng.generateBuyerRequestsFromKss(ctx, {
                      siteId,
                      plan,
                    }),
                  'Генерирани са многоредови заявки по Баери (ПТО).'
                );
                if (res) {
                  showToast(
                    `Създадени ${res.requests.length} многоредови заявки по Баери (${res.totalLines} позиции · ${fmtScopedEur(res.totalEstimatedEur, canSeePrices)}).`,
                    'ok'
                  );
                }
              }}
            >
              <ErpIcon name="clipboard" size={14} />
              <span>Генерирай заявки по Баери (ПТО) ({plan.requestsByBuyer.length} док.)</span>
            </button>
          )}

          {can('create_order', 3) && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: '#eff6ff', borderColor: '#93c5fd', color: '#1d4ed8', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
              disabled={
                busy ||
                (plan.draftOrdersBySupplier.length === 0 && plan.rfqsByBuyer.length === 0)
              }
              onClick={async () => {
                const res = await runMutation(
                  (eng, ctx) =>
                    eng.generateDraftOrdersAndRfqsFromKss(ctx, {
                      siteId,
                      plan,
                    }),
                  'Генерирани са чернови на Поръчки и пакетни офертни запитвания.'
                );
                if (res) {
                  showToast(
                    `Чернови ПОР по доставчици: ${res.draftOrders.length} · Пакетни офертни запитвания по Баери: ${res.rfqPackages.length}.`,
                    'ok'
                  );
                }
              }}
            >
              <ErpIcon name="cart" size={14} />
              <span>Генерирай чернови на Поръчки ({plan.draftOrdersBySupplier.length}) / Офертни запитвания ({plan.rfqsByBuyer.length})</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
