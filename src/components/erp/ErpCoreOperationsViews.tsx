'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { defaultSiteIdForScope, matchesErpScope } from '@/lib/erp/catalog';
import {
  countOfflineQueue,
  createOfflineQueueStore,
  enqueueOfflineOperation,
  executeOfflineOperation,
  migrateLegacyLocalStorageQueue,
  syncOfflineQueue,
  type OfflineQueueItem,
} from '@/lib/erp/offlineQueue';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { ErpUniversalDocViewer } from './ErpUniversalDocPreview';
import {
  ANPR_GATES_BY_SITE,
  formatBgTimestamp,
  formatDeliveryCodeBg,
  formatDirectionZoneBg,
  normalizeCameraEventStructured,
  resolveKnownVehicleOwner,
  resolveSiteResponsibleContacts,
} from '@/lib/erp/codeGenerator';
import { useErp } from '@/lib/erp/context';
import { filterProcurementRequests, getDocumentLines } from '@/lib/erp/engine';
import { compressImageFileToDataUrl } from '@/lib/erp/storage';
import {
  AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS,
  AVIGEA_ORIGINAL_KSS_18_ROWS,
  AVIGEA_RAW_KSS_31_ROWS,
  autoDistributeBySiteLevels,
  formatDualUnitConversion,
  parseSmartKssSheet,
  summarizeLevelBreakdownByUnit,
  type LevelBreakdownRowInput,
} from '@/lib/erp/kssMapping';
import type {
  AnprDirectionZone,
  AnprEventType,
  ErpBankBatchRow,
  ErpCameraEvent,
  ErpDelivery,
  ErpRampAttachment,
  KssMappingKind,
} from '@/lib/erp/types';
import {
  buildDemoBankStatementRows,
  buildSepaPaymentsFromPayables,
  computePayablesAging,
  generateBankImportCsvTemplate,
  generateSepaPain001Xml,
  generateZddsAccountingCsv,
  getInvoiceGrossAmount,
  getInvoiceNetAmount,
  getInvoiceVatAmount,
  INVOICE_DOC_TYPE_META,
  normalizeInvoiceVat,
  parseBankStatementFile,
  type PayablesAgingBucketKey,
  resolveTaxRegimeMeta,
} from '@/lib/erp/vatAndBank';

function downloadUtf8File(fileName: string, content: string, mime = 'text/csv;charset=utf-8;') {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildRampThumbnailPreview(
  d: ErpDelivery,
  siteLabel: string,
  summaryText: string
): { url: string; fileName: string; isRealPhoto: boolean; isPdf: boolean } {
  const atts = d.rampAttachments || [];
  const preferred =
    atts.find((a) => a.kind === 'invoice' && !a.isPdf) ||
    atts.find((a) => !a.isPdf) ||
    atts[0];
  if (preferred && preferred.url && !preferred.isPdf) {
    return {
      url: preferred.url,
      fileName: preferred.name,
      isRealPhoto: true,
      isPdf: false,
    };
  }
  const fn = preferred?.name || d.photoNames[0] || `${d.code}.jpg`;
  const esc = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .slice(0, 34);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220">
    <rect width="320" height="220" rx="10" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
    <rect x="14" y="14" width="292" height="32" rx="5" fill="#0f2942"/>
    <text x="24" y="34" font-family="system-ui,sans-serif" font-size="12" font-weight="700" fill="#ffffff">СНИМАНА РАЗПИСКА · ${esc(d.code)}</text>
    <text x="24" y="70" font-family="system-ui,sans-serif" font-size="12" font-weight="700" fill="#0f172a">Обект: ${esc(siteLabel)}</text>
    <text x="24" y="94" font-family="system-ui,sans-serif" font-size="12" fill="#334155">Камион: ${esc(d.anprPlate || 'На рампа')} · ${esc(summaryText)}</text>
    <line x1="24" y1="112" x2="296" y2="112" stroke="#cbd5e1" stroke-dasharray="4 3"/>
    <text x="24" y="136" font-family="monospace" font-size="11" fill="#475569">Файл: ${esc(fn)}</text>
    <text x="24" y="158" font-family="system-ui,sans-serif" font-size="11" fill="#15803d" font-weight="700">✓ Заснета на обект от ${esc(d.rampSubmittedBy || d.createdBy)}</text>
    <rect x="24" y="174" width="136" height="26" rx="5" fill="#dbeafe"/>
    <text x="34" y="191" font-family="system-ui,sans-serif" font-size="11" font-weight="700" fill="#1e40af">Готова за AI четене</text>
  </svg>`;
  return {
    url: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
    fileName: fn,
    isRealPhoto: Boolean(preferred),
    isPdf: Boolean(preferred?.isPdf || fn.toLowerCase().endsWith('.pdf')),
  };
}

async function readRampCaptureFile(
  file: File,
  kind: 'goods' | 'invoice'
): Promise<ErpRampAttachment> {
  const isPdf =
    file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
  if (isPdf) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Неуспешно четене на PDF файла.'));
      reader.readAsDataURL(file);
    });
    return { name: file.name, url: dataUrl, kind, isPdf: true };
  }
  const compressedDataUrl = await compressImageFileToDataUrl(file, 800, 0.65);
  return { name: file.name, url: compressedDataUrl, kind, isPdf: false };
}
import {
  buildMaterialComboboxOptions,
  buildSiteComboboxOptions,
  buildSupplierComboboxOptions,
  ErpCombobox,
} from './ErpCombobox';
import {
  daysSinceDate,
  ErpIcon,
  exportRowsToCsv,
  fmtCountBg,
  fmtMappingKindBg,
  fmtMovementTypeBg,
  fmtRevisionLabelBg,
  fmtScopedEur,
  fmtStatusBg,
  fmtUnitBg,
  isMissingOriginalOver3Days,
  OriginBadge,
} from './ErpIcons';
import { ErpDocumentReceiptInvoiceModal } from './ErpOperationsModules';
import { ErpOfferContractWorkspace } from './ErpOfferContractWorkspace';
import { ConcreteBatchWorkspace, RebarScrapWorkspace } from './ErpConstructionWorkspaces';
import { DrawingRevisionWorkspace, FormworkTransferWorkspace } from './ErpProjectWorkspaces';
import {
  aiSuggestKssMapping,
  type AiKssMappingSuggestion,
} from '@/lib/erp/geminiClient';
import { useGeminiAiConfig } from './ErpAiComponents';
import {
  ErpDocumentWorkspace,
  KssProcurementGeneratorPanel,
} from './ErpDocumentWorkspace';
import { EntityPhotoUploader, EntityThumbnail } from './EntityPhotoUploader';

/* ============================================================================
 * 1. WAREHOUSE MODULE VIEW (ЗАПРИХОЖДАВАНЕ ПРИХОД + КСС БЮДЖЕТИ И ЧЕРТЕЖИ)
 * ========================================================================== */

export function WarehouseModuleView({ subTab = 'wh_receipts' }: { subTab?: string }) {
  const {
    state,
    selectedSiteId,
    can,
    canSeePrices,
    lockedSiteId,
    busy,
    setDrawer,
    openDocumentEditor,
    navigateByTarget,
    runMutation,
    showToast,
  } = useErp();

  const isKssOrDrawings =
    subTab === 'wh_kss' || subTab === 'wh_drawings' || subTab === 'ramp_limits';
  const [kssSubTab, setKssSubTab] = useState<'kss' | 'mapping' | 'levels' | 'drawings'>(
    subTab === 'wh_drawings' ? 'drawings' : 'kss'
  );
  React.useEffect(() => {
    if (subTab === 'wh_drawings') setKssSubTab('drawings');
    else if (subTab === 'wh_kss' || subTab === 'ramp_limits') setKssSubTab('kss');
  }, [subTab]);
  // Phase 2 & 7: KSS Mapping Queue inline selections + Gemini AI Mapping Suggestions (Human-in-the-Loop)
  const { config: geminiConfig, isConfigured: geminiConfigured } = useGeminiAiConfig();
  const [kssQueueDraft, setKssQueueDraft] = useState<
    Record<string, { kind: KssMappingKind; materialId: string; factor: string; servicePrice: string }>
  >({});
  const [kssAiLoadingIds, setKssAiLoadingIds] = useState<Record<string, boolean>>({});
  const [kssAiSuggestions, setKssAiSuggestions] = useState<Record<string, AiKssMappingSuggestion>>({});
  const [kssAiBatchLoading, setKssAiBatchLoading] = useState<boolean>(false);
  const [kssImportControlDate, setKssImportControlDate] = useState<string>('2026-11-22');
  const [kssParsedUploadDoc, setKssParsedUploadDoc] = useState<UniversalParsedDocument | null>(null);
  const nivoStorageKey = `arteks_erp_nivo_rows_v1:${selectedSiteId || 'all'}`;
  const [nivoDemoRows, setNivoDemoRows] = useState<LevelBreakdownRowInput[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = JSON.parse(window.localStorage.getItem(`arteks_erp_nivo_rows_v1:${selectedSiteId || 'all'}`) || 'null');
        if (Array.isArray(cached) && cached.length > 0) return cached;
      } catch {
        // Ignore malformed cache
      }
    }
    return AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS.map((r) => ({ ...r, levelValues: { ...r.levelValues } }));
  });
  const [prevNivoStorageKey, setPrevNivoStorageKey] = useState<string>(nivoStorageKey);
  if (prevNivoStorageKey !== nivoStorageKey) {
    setPrevNivoStorageKey(nivoStorageKey);
    if (typeof window !== 'undefined') {
      try {
        const cached = JSON.parse(window.localStorage.getItem(nivoStorageKey) || 'null');
        if (Array.isArray(cached) && cached.length > 0) {
          setNivoDemoRows(cached);
        } else {
          setNivoDemoRows(
            AVIGEA_NIVO_RAZBIVKA_DEMO_ROWS.map((r) => ({ ...r, levelValues: { ...r.levelValues } }))
          );
        }
      } catch {
        // Ignore
      }
    }
  }

  // Receipts register state
  const [docModalMode, setDocModalMode] = useState<'receipt' | 'invoice' | null>(null);
  const [officeWorkspaceOpen, setOfficeWorkspaceOpen] = useState<boolean>(false);
  const [officeRampTargetId, setOfficeRampTargetId] = useState<string | null>(null);
  const [selectedKssIds, setSelectedKssIds] = useState<string[]>([]);
  const [splitDoc, setSplitDoc] = useState<{
    docKind: 'receipt' | 'invoice';
    id: string;
  } | null>(null);
  const [receiptFilter, setReceiptFilter] = useState<
    'all' | 'ramp_queue' | 'receipts' | 'invoices' | 'no_original' | 'mismatch'
  >(() =>
    subTab === 'wh_drafts'
      ? 'no_original'
      : subTab === 'wh_ai_ocr' || subTab === 'wh_invoices'
        ? 'invoices'
        : subTab === 'wh_certs'
          ? 'receipts'
          : 'all'
  );
  const [whPreviewModal, setWhPreviewModal] = useState<{ title: string; url: string } | null>(null);
  const [prevSubTabForFilter, setPrevSubTabForFilter] = useState<string>(subTab);
  if (prevSubTabForFilter !== subTab) {
    setPrevSubTabForFilter(subTab);
    if (subTab === 'wh_drafts') setReceiptFilter('no_original');
    else if (subTab === 'wh_ai_ocr' || subTab === 'wh_invoices') setReceiptFilter('invoices');
    else if (subTab === 'wh_certs') setReceiptFilter('receipts');
    else setReceiptFilter('all');
  }
  const [search, setSearch] = useState('');

  // KSS / Drawings workspaces & edit state
  const [editingKssId, setEditingKssId] = useState<string | null>(null);
  const [kssForm, setKssForm] = useState({ limitQty: '100', limitMode: 'hard' as 'soft' | 'hard' });
  const [drawingWorkspaceOpen, setDrawingWorkspaceOpen] = useState(false);
  const [kssKpiFilter, setKssKpiFilter] = useState<'all' | 'warn' | 'hard'>('all');

  const q = search.trim().toLowerCase();

  // Unified Incoming Documents (Стокови разписки + Входящи фактури)
  type IncomingDocRow = {
    rowKey: string;
    docKind: 'receipt' | 'invoice';
    id: string;
    code: string;
    typeLabel: string;
    date: string;
    supplierId?: string;
    supplierName: string;
    locationLabel: string;
    siteIds: string[];
    warehouseId?: string;
    orderCode: string;
    orderId?: string;
    amountEur: number;
    vatAmountEur?: number;
    grossAmountEur?: number;
    vatRegimeShort?: string;
    threeWayStatus: 'matched' | 'mismatch_hold' | 'pending_review' | 'none';
    threeWayLabel: string;
    physicalOriginal: boolean;
    statusLabel: string;
    statusTone: 'green' | 'amber' | 'red' | 'blue' | 'slate';
    origin?: 'seed' | 'demo_test' | 'live';
    secondaryLine: string;
  };

  const incomingDocs: IncomingDocRow[] = useMemo(() => {
    const receiptRows: IncomingDocRow[] = state.deliveries
      .filter((d) => d.kind !== 'supplier_return')
      .map((d) => {
        const mat = state.materials.find((m) => m.id === d.materialId);
        const sup = state.suppliers.find((s) => s.id === d.supplierId);
        const ord = state.orders.find((o) => o.id === d.orderId);
        const wh = state.warehouses.find((w) => w.id === d.toWarehouseId);
        const site = state.sites.find((s) => s.id === d.siteId);
        const linkedInv = state.invoices.find((inv) => inv.deliveryId === d.id);
        const amountEur = Number(((d.qtyReceived || 0) * (mat?.unitPriceEur || 0)).toFixed(2));
        const threeStatus = linkedInv
          ? linkedInv.threeWayMatch.status
          : d.hasDamage
            ? 'mismatch_hold'
            : d.status === 'confirmed'
              ? 'matched'
              : 'pending_review';
        return {
          rowKey: `del-${d.id}`,
          docKind: 'receipt',
          id: d.id,
          code: d.code,
          typeLabel: d.kind === 'internal_transfer' ? 'Трансферна разписка' : 'Стокова разписка',
          date: (d.createdAt || d.clockServerAt || '').slice(0, 10),
          supplierId: d.supplierId,
          supplierName: sup?.name || (d.kind === 'internal_transfer' ? 'Вътрешен склад' : 'Директна доставка'),
          locationLabel: `${site ? site.name : 'Общо'} / ${wh ? wh.code : d.toWarehouseId}`,
          siteIds: d.siteId ? [d.siteId] : [],
          warehouseId: d.toWarehouseId,
          orderCode: ord?.code || (d.orderId ? d.orderId : 'Без поръчка'),
          orderId: d.orderId,
          amountEur,
          threeWayStatus: threeStatus,
          threeWayLabel:
            threeStatus === 'matched'
              ? 'Съвпада'
              : threeStatus === 'mismatch_hold'
                ? 'Разминаване'
                : 'Оперативно (Рампа)',
          physicalOriginal: Boolean(d.physicalOriginalReceived),
          statusLabel: fmtStatusBg(d.status),
          statusTone:
            d.status === 'confirmed'
              ? 'green'
              : d.status === 'claim_hold' || d.status === 'storno'
                ? 'red'
                : 'amber',
          origin: d.recordOrigin,
          secondaryLine: mat ? `${mat.name} (${d.qtyReceived} ${fmtUnitBg(d.unit)})` : d.batchNo,
        };
      });

    const invoiceRows: IncomingDocRow[] = state.invoices
      .filter((i) => !i.archived)
      .map((rawInv) => {
        const sup = state.suppliers.find((s) => s.id === rawInv.supplierId);
        const inv = normalizeInvoiceVat(
          rawInv,
          sup?.paymentTermsDays ?? state.settings.defaultPaymentTermsDays ?? 30,
          state.settings.taxRegimes
        );
        const ord = state.orders.find((o) => o.id === inv.orderId);
        const siteIds = inv.siteAllocations.map((a) => a.siteId);
        const siteLabel = inv.siteAllocations
          .map((a) => state.sites.find((s) => s.id === a.siteId)?.code || a.siteId)
          .join(', ');
        const dtMeta = INVOICE_DOC_TYPE_META[inv.docType || '01_invoice'];
        const regMeta = resolveTaxRegimeMeta(inv.vatRegime || '20_standard', state.settings.taxRegimes);
        return {
          rowKey: `inv-${inv.id}`,
          docKind: 'invoice',
          id: inv.id,
          code: inv.number,
          typeLabel: dtMeta.shortLabel,
          date: inv.issuedAt,
          supplierId: inv.supplierId,
          supplierName: sup?.name || inv.supplierId,
          locationLabel: siteLabel || 'Централно разпределение',
          siteIds,
          orderCode: ord?.code || (inv.orderId ? inv.orderId : 'Без поръчка'),
          orderId: inv.orderId,
          amountEur: getInvoiceNetAmount(inv),
          vatAmountEur: getInvoiceVatAmount(inv),
          grossAmountEur: getInvoiceGrossAmount(inv),
          vatRegimeShort: regMeta.shortLabel,
          threeWayStatus: inv.threeWayMatch.status,
          threeWayLabel: fmtStatusBg(inv.threeWayMatch.status),
          physicalOriginal: Boolean(inv.physicalOriginalReceived),
          statusLabel:
            inv.paymentStatus === 'partially_paid'
              ? `Частично платена · остатък €${Number(inv.remainingAmountEur ?? 0).toFixed(2)}`
              : fmtStatusBg(inv.paymentStatus, 'invoice'),
          statusTone:
            inv.paymentStatus === 'paid_bank'
              ? 'green'
              : inv.paymentStatus === 'partially_paid'
                ? 'amber'
                : inv.paymentStatus === 'blocked_claim' || inv.paymentStatus === 'urgent'
                  ? 'red'
                  : 'blue',
          origin: inv.recordOrigin,
          secondaryLine:
            inv.lineItems && inv.lineItems.length > 0
              ? `${inv.lineItems.length} поз. (${inv.lineItems[0].materialName})`
              : `${inv.siteAllocations.length} обект(а) · Шаблон ${inv.aiConfidencePct}%`,
        };
      });

    return [...invoiceRows, ...receiptRows].sort((a, b) => b.date.localeCompare(a.date));
  }, [
    state.deliveries,
    state.invoices,
    state.materials,
    state.suppliers,
    state.orders,
    state.warehouses,
    state.sites,
    state.settings.defaultPaymentTermsDays,
    state.settings.taxRegimes,
  ]);

  const scopedDocs = useMemo(() => {
    return incomingDocs.filter((doc) => {
      if (selectedSiteId === 'WH-CS') {
        if (doc.warehouseId && doc.warehouseId !== 'WH-CS') return false;
      } else if (selectedSiteId !== 'all') {
        if (doc.siteIds.length > 0 && !doc.siteIds.includes(selectedSiteId)) return false;
      }
      if (receiptFilter === 'receipts' && doc.docKind !== 'receipt') return false;
      if (receiptFilter === 'invoices' && doc.docKind !== 'invoice') return false;
      if (receiptFilter === 'no_original' && doc.physicalOriginal) return false;
      if (receiptFilter === 'mismatch' && doc.threeWayStatus !== 'mismatch_hold') return false;
      if (!q) return true;
      return (
        doc.code.toLowerCase().includes(q) ||
        doc.supplierName.toLowerCase().includes(q) ||
        doc.orderCode.toLowerCase().includes(q) ||
        doc.secondaryLine.toLowerCase().includes(q) ||
        doc.locationLabel.toLowerCase().includes(q)
      );
    });
  }, [incomingDocs, selectedSiteId, receiptFilter, q]);

  if (!isKssOrDrawings) {
    const rampQueueDeliveries = state.deliveries.filter(
      (d) =>
        (d.status === 'pending_office' || d.status === 'draft_ramp') &&
        matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
    );

    if (officeWorkspaceOpen) {
      const rampDoc = officeRampTargetId
        ? state.deliveries.find((d) => d.id === officeRampTargetId) || null
        : null;
      return (
        <ErpDocumentWorkspace
          kind="delivery"
          sourceRampDelivery={rampDoc}
          onBack={() => {
            setOfficeWorkspaceOpen(false);
            setOfficeRampTargetId(null);
          }}
        />
      );
    }

    const totalCount = incomingDocs.length;
    const receiptsCount = incomingDocs.filter((d) => d.docKind === 'receipt').length;
    const invoicesCount = incomingDocs.filter((d) => d.docKind === 'invoice').length;
    const noOrigCount = incomingDocs.filter((d) => !d.physicalOriginal).length;
    const mismatchCount = incomingDocs.filter((d) => d.threeWayStatus === 'mismatch_hold').length;

    return (
      <div>
        {/* Phase 3: Office Queue from Tablet Ramp (Фаза 1 Рампа -> Фаза 2 Офис) */}
        {rampQueueDeliveries.length > 0 && (
          <div
            className="panel"
            style={{
              marginBottom: 14,
              borderLeft: '4px solid #d97706',
              background: '#fffbeb',
            }}
          >
            <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span className="panel-title">
                Чака офис обработка (протоколи от Рампа Таблет: {rampQueueDeliveries.length})
              </span>
              <span className="badge amber">Снимки + наедро единици от Домакин</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {rampQueueDeliveries.map((rd) => {
                const st = state.sites.find((s) => s.id === rd.siteId);
                return (
                  <div
                    key={rd.id}
                    style={{
                      padding: '9px 12px',
                      borderRadius: 8,
                      background: '#ffffff',
                      border: '1px solid #fde68a',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ fontSize: 12.5 }}>
                      <strong>{rd.code}</strong> · {st?.name || rd.siteId} ·{' '}
                      <span>{rd.coarseSummary || `${rd.qtyReceived} ${fmtUnitBg(rd.unit)}`}</span>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        Домакин: {rd.rampSubmittedBy || rd.createdBy} · {rd.photoNames.length} снимки
                        {rd.hasDamage ? ' · ВИДИМА ЩЕТА' : ''}
                        {rd.unorderedFlag ? ' · БЕЗ ПОРЪЧКА' : ''}
                      </div>
                    </div>
                    {(can('confirm_delivery', 1) || can('create_invoice', 2)) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setOfficeRampTargetId(rd.id);
                          setOfficeWorkspaceOpen(true);
                        }}
                      >
                        Отвори за многоредово заприхождаване →
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${receiptFilter === 'all' ? 'active' : ''}`}
            onClick={() => setReceiptFilter('all')}
          >
            <div className="kpi-top">
              <span>Общо документи (Приход)</span>
              <span className="badge blue">Регистър</span>
            </div>
            <div className="kpi-val">{totalCount}</div>
            <div className="kpi-sub">
              {receiptsCount} разписки · {invoicesCount} фактури
            </div>
          </div>
          <div
            className={`kpi-card clickable ${receiptFilter === 'no_original' ? 'active' : ''}`}
            onClick={() =>
              setReceiptFilter(receiptFilter === 'no_original' ? 'all' : 'no_original')
            }
          >
            <div className="kpi-top">
              <span>Без хартиен оригинал</span>
              <span className={`badge ${noOrigCount > 0 ? 'amber' : 'green'}`}>Оперативно приемане</span>
            </div>
            <div className="kpi-val">{noOrigCount}</div>
            <div className="kpi-sub">Заприходени по снимка от таблет / имейл</div>
          </div>
          <div
            className={`kpi-card clickable ${receiptFilter === 'mismatch' ? 'active' : ''}`}
            onClick={() => setReceiptFilter(receiptFilter === 'mismatch' ? 'all' : 'mismatch')}
          >
            <div className="kpi-top">
              <span>Отклонения при тройна сверка</span>
              <span className={`badge ${mismatchCount > 0 ? 'red' : 'green'}`}>Сверка 2.12</span>
            </div>
            <div className="kpi-val">{mismatchCount}</div>
            <div className="kpi-sub">Разминаване Поръчка / Разписка / Фактура</div>
          </div>
          <div
            className="kpi-card clickable"
            onClick={() => navigateByTarget('rep_threeway')}
          >
            <div className="kpi-top">
              <span>Обща стойност (Фактури)</span>
              <span className="badge slate">Счетоводство</span>
            </div>
            <div className="kpi-val">
              {fmtScopedEur(
                incomingDocs
                  .filter((d) => d.docKind === 'invoice')
                  .reduce((s, d) => s + d.amountEur, 0),
                canSeePrices
              )}
            </div>
            <div className="kpi-sub">Виж пълна справка за тройна сверка →</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'all' ? 'active' : ''}`}
                onClick={() => setReceiptFilter('all')}
              >
                Всички ({totalCount})
              </button>
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'ramp_queue' ? 'active' : ''}`}
                style={
                  rampQueueDeliveries.length > 0 && receiptFilter !== 'ramp_queue'
                    ? {
                        borderColor: '#f59e0b',
                        background: '#fffbeb',
                        color: '#92400e',
                        fontWeight: 700,
                      }
                    : undefined
                }
                onClick={() => setReceiptFilter('ramp_queue')}
              >
                Снимани от обекти — чакат офис обработка [{rampQueueDeliveries.length}]
              </button>
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'receipts' ? 'active' : ''}`}
                onClick={() => setReceiptFilter('receipts')}
              >
                Стокови разписки ({receiptsCount})
              </button>
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'invoices' ? 'active' : ''}`}
                onClick={() => setReceiptFilter('invoices')}
              >
                Входящи фактури ({invoicesCount})
              </button>
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'no_original' ? 'active' : ''}`}
                onClick={() => setReceiptFilter('no_original')}
              >
                Липсващ оригинал ({noOrigCount})
              </button>
              <button
                type="button"
                className={`filter-pill ${receiptFilter === 'mismatch' ? 'active' : ''}`}
                onClick={() => setReceiptFilter('mismatch')}
              >
                Отклонения при сверка ({mismatchCount})
              </button>
            </div>

            <div className="toolbar">
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="Търси №, доставчик, ПОР..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {canSeePrices && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const scopedInvoiceIds = new Set(
                      scopedDocs.filter((d) => d.docKind === 'invoice').map((d) => d.id)
                    );
                    const exportInvs =
                      scopedInvoiceIds.size > 0
                        ? state.invoices.filter((i) => scopedInvoiceIds.has(i.id))
                        : state.invoices.filter((i) => !i.archived);
                    const csvSep = state.settings.accountingCsvDelimiter || ';';
                    const csv = generateZddsAccountingCsv({
                      invoices: exportInvs,
                      suppliers: state.suppliers,
                      sites: state.sites,
                      orders: state.orders,
                      taxRegimes: state.settings.taxRegimes,
                      delimiter: csvSep,
                      defaultPaymentTermsDays: state.settings.defaultPaymentTermsDays,
                      companyProfile: state.settings.companyProfile,
                    });
                    downloadUtf8File(
                      `arteks_zdds_accounting_${new Date().toISOString().slice(0, 10)}.csv`,
                      csv
                    );
                    showToast(
                      `Експортиран е счетоводен ЗДДС CSV файл (${exportInvs.length} фактури · UTF-8 BOM / ${csvSep}).`,
                      'ok'
                    );
                  }}
                >
                  Експорт за счетоводство (ЗДДС CSV)
                </button>
              )}
              {(can('confirm_delivery', 1) || can('create_invoice', 2)) && (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setSplitDoc(null);
                      setDocModalMode(
                        subTab === 'wh_ai_ocr' || subTab === 'wh_invoices'
                          ? 'invoice'
                          : 'receipt'
                      );
                    }}
                  >
                    Разделен екран
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setOfficeRampTargetId(null);
                      setOfficeWorkspaceOpen(true);
                    }}
                  >
                    + Ново заприхождаване
                  </button>
                </>
              )}
            </div>
          </div>

          {receiptFilter === 'ramp_queue' ? (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Протокол №</th>
                    <th>Снимка фактура / разписка</th>
                    <th>Обект / Склад</th>
                    <th>Домакин</th>
                    <th>Камион / Рег. №</th>
                    <th>Единици наедро</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {rampQueueDeliveries.map((rd) => {
                    const st = state.sites.find((s) => s.id === rd.siteId);
                    const wh = state.warehouses.find((w) => w.id === rd.toWarehouseId);
                    const summaryText = rd.coarseSummary || `${rd.qtyReceived} ${fmtUnitBg(rd.unit)}`;
                    const thumb = buildRampThumbnailPreview(
                      rd,
                      st ? `${st.code} · ${st.name}` : rd.siteId || 'Обект',
                      summaryText
                    );
                    return (
                      <tr key={rd.id}>
                        <td>
                          <div style={{ fontWeight: 800, color: '#0f2942' }}>{rd.code}</div>
                          <div style={{ fontSize: 11.5, color: '#64748b' }}>
                            {(rd.createdAt || '').slice(0, 16).replace('T', ' ')}
                          </div>
                        </td>
                        <td>
                          <button
                            type="button"
                            onClick={() =>
                              setWhPreviewModal({
                                title: `${rd.code} · ${thumb.fileName}`,
                                url: thumb.url,
                              })
                            }
                            style={{
                              padding: 2,
                              border: '1px solid #cbd5e1',
                              borderRadius: 6,
                              background: '#ffffff',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                            }}
                            title="Кликнете за уголемяване на снимката"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={thumb.url}
                              alt={thumb.fileName}
                              style={{ width: 64, height: 44, objectFit: 'cover', borderRadius: 4 }}
                            />
                            <span style={{ fontSize: 11.5, color: '#1e40af', fontWeight: 600, paddingRight: 6 }}>
                              Уголеми ({rd.photoNames.length})
                            </span>
                          </button>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>
                            {st ? `${st.code} · ${st.name}` : 'Централен склад'}
                          </div>
                          <div style={{ fontSize: 11.5, color: '#64748b' }}>
                            {wh ? `${wh.code} · ${wh.name}` : rd.toWarehouseId}
                          </div>
                        </td>
                        <td>{rd.rampSubmittedBy || rd.createdBy}</td>
                        <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                          {rd.anprPlate || '—'}
                        </td>
                        <td>
                          <strong>{summaryText}</strong>
                          {rd.hasDamage && (
                            <div>
                              <span className="badge red">Видима щета</span>
                            </div>
                          )}
                        </td>
                        <td>
                          {(can('confirm_delivery', 1) || can('create_invoice', 2)) && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => {
                                setOfficeRampTargetId(rd.id);
                                setOfficeWorkspaceOpen(true);
                              }}
                            >
                              Заприходи и фактурирай →
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {rampQueueDeliveries.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: '#64748b', padding: 24 }}>
                        Няма чакащи снимани доставки от обектите.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Документ и дата</th>
                  <th>Доставчик и обект</th>
                  <th>Връзка (ПОР / ДОС)</th>
                  <th>Суми (ДО / ДДС / Общо)</th>
                  <th>3-странна сверка и оригинал</th>
                  <th>Плащане и действие</th>
                </tr>
              </thead>
              <tbody>
                {scopedDocs.map((doc) => (
                  <tr
                    key={doc.rowKey}
                    className="clickable-row"
                    onClick={() =>
                      setDrawer({
                        kind: doc.docKind === 'invoice' ? 'invoice' : 'delivery',
                        id: doc.id,
                      })
                    }
                  >
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ color: '#0f172a' }}>{doc.code}</strong>
                        <span className={`badge ${doc.docKind === 'invoice' ? 'blue' : 'slate'}`}>
                          {doc.typeLabel}
                        </span>
                        <OriginBadge origin={doc.origin} />
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                        Дата: {doc.date} · {doc.secondaryLine}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>{doc.supplierName}</div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>{doc.locationLabel}</div>
                    </td>
                    <td>
                      {doc.orderId ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDrawer({ kind: 'order', id: doc.orderId! });
                          }}
                        >
                          {doc.orderCode}
                        </button>
                      ) : (
                        <span style={{ color: '#64748b', fontSize: 12 }}>{doc.orderCode}</span>
                      )}
                    </td>
                    <td>
                      {doc.docKind === 'invoice' && doc.grossAmountEur !== undefined ? (
                        <div>
                          <div style={{ fontWeight: 800, color: '#0b2545' }}>
                            {fmtScopedEur(doc.grossAmountEur, canSeePrices)}
                          </div>
                          {canSeePrices && (
                            <div style={{ fontSize: 11, color: '#64748b' }}>
                              ДО {fmtScopedEur(doc.amountEur, true)} · ДДС {fmtScopedEur(doc.vatAmountEur || 0, true)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div>
                          <div style={{ fontWeight: 700 }}>{fmtScopedEur(doc.amountEur, canSeePrices)}</div>
                          {canSeePrices && (
                            <div style={{ fontSize: 10.5, color: '#64748b' }}>ДО (без ДДС)</div>
                          )}
                        </div>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                        <span
                          className={`badge ${
                            doc.threeWayStatus === 'matched'
                              ? 'green'
                              : doc.threeWayStatus === 'mismatch_hold'
                                ? 'red'
                                : 'amber'
                          }`}
                        >
                          {doc.threeWayLabel}
                        </span>
                        {doc.physicalOriginal ? (
                          <span className="badge green">Оригинал: Получен</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                            {isMissingOriginalOver3Days(doc.date, doc.physicalOriginal) && (
                              <span className="badge red">
                                Липсва &gt; 3 дни ({daysSinceDate(doc.date)} д.)
                              </span>
                            )}
                            {can('create_invoice', 2) ? (
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.confirmPhysicalOriginal(
                                        ctx,
                                        doc.docKind === 'invoice'
                                          ? { invoiceId: doc.id }
                                          : { deliveryId: doc.id }
                                      ),
                                    `Хартиеният оригинал на ${doc.code} е потвърден.`
                                  );
                                }}
                              >
                                Потвърди оригинал
                              </button>
                            ) : (
                              <span className="badge amber">По снимка</span>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span className={`badge ${doc.statusTone}`}>{doc.statusLabel}</span>
                        {(can('confirm_delivery', 1) || can('create_invoice', 2)) && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                openDocumentEditor(
                                  doc.docKind === 'invoice' ? 'invoice' : 'delivery',
                                  doc.id
                                )
                              }
                            >
                              Редакция
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => {
                                setDocModalMode(
                                  doc.docKind === 'invoice' ? 'invoice' : 'receipt'
                                );
                                setSplitDoc({
                                  docKind: doc.docKind === 'invoice' ? 'invoice' : 'receipt',
                                  id: doc.id,
                                });
                              }}
                            >
                              Разделен екран
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {scopedDocs.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: '#64748b', padding: 24 }}>
                      Няма документи по зададения филтър.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}

          {whPreviewModal && (
            <div className="modal-backdrop" onClick={() => setWhPreviewModal(null)}>
              <div
                className="modal-card"
                style={{ width: 'min(760px, 94vw)' }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="overlay-head">
                  <strong style={{ color: '#0f2942' }}>{whPreviewModal.title}</strong>
                  <button type="button" className="btn btn-sm" onClick={() => setWhPreviewModal(null)}>
                    Затвори
                  </button>
                </div>
                <div className="overlay-body" style={{ display: 'flex', justifyContent: 'center', background: '#f8fafc' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={whPreviewModal.url}
                    alt={whPreviewModal.title}
                    style={{ maxWidth: '100%', maxHeight: '72vh', borderRadius: 8 }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        <ErpDocumentReceiptInvoiceModal
          mode={docModalMode}
          initialDoc={splitDoc}
          initialSubTab={subTab}
          onClose={() => {
            setDocModalMode(null);
            setSplitDoc(null);
          }}
        />
      </div>
    );
  }

  // KSS BUDGETS, LIMITS, MAPPING ASSISTANT & DRAWINGS VIEW
  const activeSiteForKss =
    state.sites.find((s) => s.id === (lockedSiteId || selectedSiteId)) ||
    state.sites.find((s) => s.id === 'SITE-AVIGEA') ||
    state.sites[0];
  const scopedKss = state.kssLimits.filter((k) => {
    if (k.archived) return false;
    if (!matchesErpScope(selectedSiteId, k.siteId)) return false;
    const pct = k.unlockedQty > 0 ? (k.consumedQty / k.unlockedQty) * 100 : 0;
    if (kssKpiFilter === 'warn' && pct < 85) return false;
    if (kssKpiFilter === 'hard' && k.limitMode !== 'hard') return false;
    if (!q) return true;
    const mat = state.materials.find((m) => m.id === k.materialId);
    return (
      k.kssCode.toLowerCase().includes(q) ||
      k.categoryName.toLowerCase().includes(q) ||
      (k.rawDescription || '').toLowerCase().includes(q) ||
      (k.wbsCode || '').toLowerCase().includes(q) ||
      (mat && mat.name.toLowerCase().includes(q))
    );
  });

  const unmappedKssQueue = scopedKss.filter((k) => k.mappingStatus === 'unmapped');
  const mappedKssCount = scopedKss.filter((k) => !k.mappingStatus || k.mappingStatus === 'mapped').length;
  const smrKssCount = scopedKss.filter((k) => k.mappingStatus === 'service_smr').length;
  const totalLiveBudgetEur = scopedKss.reduce(
    (sum, k) => sum + (k.estimatedBudgetEur ?? k.limitQty * k.plannedPriceEur),
    0
  );
  const kssTotalsByUnit = scopedKss.reduce<Record<string, number>>((acc, k) => {
    const u = k.unit || 'бр.';
    acc[u] = Math.round(((acc[u] || 0) + (k.limitQtyWithWaste ?? k.limitQty)) * 1000) / 1000;
    return acc;
  }, {});
  const siteRevisions = (state.kssRevisions || []).filter((r) =>
    matchesErpScope(selectedSiteId, r.siteId)
  );
  const mappingRules = state.kssMappingRules || [];
  const nivoSummary = summarizeLevelBreakdownByUnit(nivoDemoRows);

  const importKssFromParsedSheet = async (doc: UniversalParsedDocument) => {
    const targetSiteId = activeSiteForKss?.id || 'SITE-AVIGEA';
    const sheet = doc.sheets[doc.activeSheetIndex] || doc.previewTable;
    const aoa: unknown[][] = sheet ? [sheet.headers, ...sheet.rows] : [];
    const parsed = parseSmartKssSheet(aoa);
    if (!parsed.rows.length) {
      showToast('Не са открити валидни КСС редове с количество > 0 в избрания лист.', 'err');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.importRawKssWithMapping(ctx, {
          siteId: targetSiteId,
          rows: parsed.rows,
          sourceFileName: doc.fileName,
          controlDateIso: kssImportControlDate,
        }),
      `Импортирани ${parsed.rows.length} КСС позиции от ${doc.fileName} (${sheet?.title || 'Лист 1'}).`
    );
    if (res) {
      setKssSubTab('mapping');
    }
  };

  const handleSmartKssUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const doc = await readUniversalBusinessDocument(file, {
        catalogContext: {
          materials: state.materials,
          kssMappingRules: state.kssMappingRules,
          sites: state.sites,
        },
      });
      let bestSheetIdx = 0;
      if (doc.sheets.length > 1) {
        const idx = doc.sheets.findIndex((sh) => /сурово|ксс|demo|таб\s*3|live/i.test(sh.name));
        if (idx >= 0) bestSheetIdx = idx;
      }
      const activeDoc =
        bestSheetIdx > 0
          ? selectSheetFromParsedDoc(doc, bestSheetIdx, {
              materials: state.materials,
              kssMappingRules: state.kssMappingRules,
              sites: state.sites,
            })
          : doc;
      setKssParsedUploadDoc(activeDoc);
      await importKssFromParsedSheet(activeDoc);
    } catch {
      showToast('Неуспешно четене на КСС документа.', 'err');
    }
    e.target.value = '';
  };

  const scopedDrawings = state.drawings.filter(
    (d) =>
      matchesErpScope(selectedSiteId, d.siteId) &&
      (!q ||
        d.code.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        d.discipline.toLowerCase().includes(q))
  );

  const siteKssAll = state.kssLimits.filter(
    (k) => !k.archived && matchesErpScope(selectedSiteId, k.siteId)
  );
  const warnKssCount = siteKssAll.filter(
    (k) => k.unlockedQty > 0 && k.consumedQty / k.unlockedQty >= 0.85
  ).length;
  const hardKssCount = siteKssAll.filter((k) => k.limitMode === 'hard').length;

  if (drawingWorkspaceOpen) {
    return <DrawingRevisionWorkspace onBack={() => setDrawingWorkspaceOpen(false)} />;
  }

  return (
    <div>
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${kssKpiFilter === 'all' && kssSubTab === 'kss' ? 'active' : ''}`}
          onClick={() => {
            setKssSubTab('kss');
            setKssKpiFilter('all');
          }}
        >
          <div className="kpi-top">
            <span>КСС Бюджет (EUR · Живо)</span>
            <span className="badge blue">Остойностяване</span>
          </div>
          <div className="kpi-val">{fmtScopedEur(totalLiveBudgetEur, canSeePrices)}</div>
          <div className="kpi-sub">
            {mappedKssCount} свързани · {smrKssCount} СМР услуги
          </div>
        </div>
        <div
          className={`kpi-card clickable ${kssSubTab === 'mapping' ? 'active' : ''}`}
          onClick={() => setKssSubTab('mapping')}
        >
          <div className="kpi-top">
            <span>Позиции за свързване</span>
            <span className={`badge ${unmappedKssQueue.length > 0 ? 'red' : 'green'}`}>
              {unmappedKssQueue.length > 0 ? 'Изисква артикул' : '100% Чисто'}
            </span>
          </div>
          <div className="kpi-val">{unmappedKssQueue.length}</div>
          <div className="kpi-sub">Речник: {mappingRules.length} правила и рецепти</div>
        </div>
        <div
          className={`kpi-card clickable ${kssKpiFilter === 'hard' ? 'active' : ''}`}
          onClick={() => {
            setKssSubTab('kss');
            setKssKpiFilter(kssKpiFilter === 'hard' ? 'all' : 'hard');
          }}
        >
          <div className="kpi-top">
            <span>Твърд режим / В риск (&ge;85%)</span>
            <span className={`badge ${warnKssCount > 0 ? 'red' : 'amber'}`}>Контрол</span>
          </div>
          <div className="kpi-val">
            {hardKssCount} / {warnKssCount}
          </div>
          <div className="kpi-sub">Контрол по график и лимит</div>
        </div>
        <div
          className={`kpi-card clickable ${kssSubTab === 'levels' ? 'active' : ''}`}
          onClick={() => setKssSubTab('levels')}
        >
          <div className="kpi-top">
            <span>Разбивка по нива</span>
            <span className={`badge ${nivoSummary.hasBlockingErrors ? 'red' : 'green'}`}>
              {(activeSiteForKss?.levels || []).length || 19} нива
            </span>
          </div>
          <div className="kpi-val">
            {(activeSiteForKss?.rzpSqm || 27190).toLocaleString('bg-BG')} м²
          </div>
          <div className="kpi-sub">Контрол по мерни единици (без смесване)</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="filter-pills">
            <button
              type="button"
              className={`filter-pill ${kssSubTab === 'kss' ? 'active' : ''}`}
              onClick={() => setKssSubTab('kss')}
            >
              КСС Бюджети и Лимити ({scopedKss.length})
            </button>
            <button
              type="button"
              className={`filter-pill ${kssSubTab === 'mapping' ? 'active' : ''}`}
              onClick={() => setKssSubTab('mapping')}
            >
              Свързване и Живо КСС ({unmappedKssQueue.length > 0 ? `${unmappedKssQueue.length} чакат` : 'Речник'})
            </button>
            <button
              type="button"
              className={`filter-pill ${kssSubTab === 'levels' ? 'active' : ''}`}
              onClick={() => setKssSubTab('levels')}
            >
              Разбивка по нива ({nivoSummary.mismatchErrorCount > 0 ? fmtCountBg(nivoSummary.mismatchErrorCount, 'грешка', 'грешки') : 'OK'})
            </button>
            <button
              type="button"
              className={`filter-pill ${kssSubTab === 'drawings' ? 'active' : ''}`}
              onClick={() => setKssSubTab('drawings')}
            >
              Чертежи и Ревизии ({scopedDrawings.length})
            </button>
          </div>
          <div className="toolbar">
            <input
              className="input"
              style={{ width: 210 }}
              placeholder="Търси КСС код, ниво, етап, артикул..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {kssSubTab === 'kss' && can('import_data', 2) && (
              <label
                className="btn btn-sm btn-primary"
                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <ErpIcon name="upload" size={14} />
                <span>Качи КСС (.xlsx / .csv)</span>
                <input
                  type="file"
                  accept={ACCEPT_ALL_BUSINESS_DOCS}
                  style={{ display: 'none' }}
                  onChange={handleSmartKssUpload}
                />
              </label>
            )}
            {kssSubTab === 'drawings' && can('add_drawing_revision', 2) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setDrawingWorkspaceOpen(true)}
              >
                + Нова ревизия чертеж
              </button>
            )}
          </div>
        </div>

        {kssSubTab === 'kss' ? (
          <div style={{ padding: 12 }}>
            <KssProcurementGeneratorPanel
              siteId={activeSiteForKss?.id || 'SITE-AVIGEA'}
              selectedKssIds={selectedKssIds}
              controlDateIso={kssImportControlDate}
            />
            {kssParsedUploadDoc && kssParsedUploadDoc.sheets.length > 1 && (
              <div style={{ marginBottom: 12 }}>
                <ErpUniversalDocViewer
                  parsedDoc={kssParsedUploadDoc}
                  onSelectSheet={(idx) => {
                    const nextDoc = selectSheetFromParsedDoc(kssParsedUploadDoc, idx, {
                      materials: state.materials,
                      kssMappingRules: state.kssMappingRules,
                      sites: state.sites,
                    });
                    setKssParsedUploadDoc(nextDoc);
                    void importKssFromParsedSheet(nextDoc);
                  }}
                  minHeight={220}
                />
              </div>
            )}
            {scopedKss.length === 0 ? (
              <div
                style={{
                  padding: '24px 18px',
                  borderRadius: 10,
                  border: '1px dashed var(--erp-border)',
                  background: '#f8fafc',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--erp-navy)' }}>
                  Няма качени КСС позиции за обект {activeSiteForKss?.name || 'избрания обект'}
                </div>
                <div style={{ fontSize: 12.5, color: '#64748b', maxWidth: 520 }}>
                  Качете проектно КСС директно от Excel/CSV или отворете „Свързване и Живо КСС“ за зареждане на демонстрационен файл.
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {can('import_data', 2) && (
                    <label
                      className="btn btn-primary"
                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <ErpIcon name="upload" size={14} />
                      <span>Качи КСС (.xlsx / .csv)</span>
                      <input
                        type="file"
                        accept={ACCEPT_ALL_BUSINESS_DOCS}
                        style={{ display: 'none' }}
                        onChange={handleSmartKssUpload}
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setKssSubTab('mapping')}
                  >
                    Отвори „Свързване и Живо КСС“
                  </button>
                </div>
              </div>
            ) : (
            <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Избери всички КСС редове"
                      checked={scopedKss.length > 0 && selectedKssIds.length === scopedKss.length}
                      onChange={(e) =>
                        setSelectedKssIds(e.target.checked ? scopedKss.map((k) => k.id) : [])
                      }
                    />
                  </th>
                  <th>Позиция / Артикул / Ниво / Етап</th>
                  <th>Обект / Ниво</th>
                  <th>КСС → Склад (Преобразуване и Брак)</th>
                  <th>Статус / График</th>
                  <th>Бюджет (€)</th>
                  <th>Режим</th>
                  <th>Действие</th>
                </tr>
              </thead>
              <tbody>
                {scopedKss.map((k) => {
                  const mat = state.materials.find((m) => m.id === k.materialId);
                  const site = state.sites.find((s) => s.id === k.siteId);
                  const isLocked = k.unlockPhase === 'future_locked' || k.unlockedQty <= 0;
                  const mapStatus = k.mappingStatus || 'mapped';
                  const dualDisplay =
                    k.rawQty !== undefined && k.rawUnit
                      ? formatDualUnitConversion(
                          k.rawQty,
                          k.rawUnit,
                          k.conversionFactor ? k.rawQty * k.conversionFactor : k.limitQty,
                          k.unit
                        )
                      : `${k.limitQty} ${fmtUnitBg(k.unit)}`;
                  const budgetVal = k.estimatedBudgetEur ?? k.limitQty * k.plannedPriceEur;
                  return (
                    <tr
                      key={k.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'kss', id: k.id })}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedKssIds.includes(k.id)}
                          onChange={(e) =>
                            setSelectedKssIds((prev) =>
                              e.target.checked
                                ? [...prev, k.id]
                                : prev.filter((id) => id !== k.id)
                            )
                          }
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: 700 }}>
                          {mat?.name || k.categoryName}
                          {k.kssVersion ? (
                            <span className="badge slate" style={{ marginLeft: 6, fontSize: 10 }}>
                              {fmtRevisionLabelBg(undefined, k.kssVersion)}
                            </span>
                          ) : null}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          {k.kssCode}
                          {k.wbsCode ? ` · Етап: ${k.wbsCode}` : ''}
                          {k.skuCode ? ` · Код артикул: ${k.skuCode}` : ''}
                        </div>
                      </td>
                      <td>
                        <div>{site?.name || k.siteId}</div>
                        {(k.levelLabel || k.levelCode) && (
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {k.levelLabel || k.levelCode}
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{dualDisplay}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          Лимит: {k.limitQty} {fmtUnitBg(k.unit)}
                          {k.wastePct ? ` (+${k.wastePct}% брак)` : ''} · Откл.: {k.unlockedQty}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span
                            className={`badge ${
                              mapStatus === 'unmapped'
                                ? 'red'
                                : mapStatus === 'service_smr'
                                  ? 'blue'
                                  : 'green'
                            }`}
                          >
                            {fmtStatusBg(mapStatus)}
                          </span>
                          <span className={`badge ${isLocked ? 'amber' : 'green'}`} style={{ fontSize: 10.5 }}>
                            {k.unlockPhase ? fmtStatusBg(k.unlockPhase) : isLocked ? 'ЗАКЛЮЧЕН' : 'ОТКЛЮЧЕН'}
                          </span>
                        </div>
                      </td>
                      <td style={{ fontWeight: 700 }}>
                        {fmtScopedEur(budgetVal, canSeePrices)}
                      </td>
                      <td>
                        <span className={`badge ${k.limitMode === 'hard' ? 'red' : 'amber'}`}>
                          {k.limitMode === 'hard' ? 'Твърд лимит' : 'Мек режим'}
                        </span>
                      </td>
                      <td>
                        {can('update_kss_limit', 2) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingKssId(k.id);
                              setKssForm({
                                limitQty: String(k.limitQty),
                                limitMode: k.limitMode,
                              });
                            }}
                          >
                            Редакция
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
            )}
          </div>
        ) : kssSubTab === 'mapping' ? (
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: '#f8fafc',
                border: '1px solid var(--erp-border)',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)' }}>
                  Импорт на сурово КСС (без кодове и цени) → Живо свързване и остойностяване в EUR
                </div>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Автоматично откриване на заглавния ред · Преобразуване кг → т (×0.001) и разходни рецепти · Обект:{' '}
                  <strong>{activeSiteForKss?.name || 'Сграда Авигея'}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>Контролна дата:</span>
                  <input
                    type="date"
                    className="input"
                    style={{ width: 135, fontSize: 12 }}
                    value={kssImportControlDate}
                    onChange={(e) => setKssImportControlDate(e.target.value)}
                  />
                </label>
                {can('import_data', 2) && (
                  <>
                    <label
                      className="btn btn-sm"
                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      <ErpIcon name="upload" size={14} />
                      <span>Качи КСС (.xlsx / .csv)</span>
                      <input
                        type="file"
                        accept={ACCEPT_ALL_BUSINESS_DOCS}
                        style={{ display: 'none' }}
                        onChange={handleSmartKssUpload}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          (eng, ctx) =>
                            eng.importRawKssWithMapping(ctx, {
                              siteId: activeSiteForKss?.id || 'SITE-AVIGEA',
                              rows: AVIGEA_RAW_KSS_31_ROWS,
                              sourceFileName: 'Avigea_Surowo_KSS_Bez_Ceni_i_SKU.xlsx',
                              controlDateIso: kssImportControlDate,
                            }),
                          'Заредени 31 сурови КСС реда (29 автоматично свързани, 2 VIP позиции за свързване).'
                        )
                      }
                    >
                      Демо: Сурово КСС Авигея (31 реда)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void runMutation(
                          (eng, ctx) =>
                            eng.importRawKssWithMapping(ctx, {
                              siteId: activeSiteForKss?.id || 'SITE-AVIGEA',
                              rows: AVIGEA_ORIGINAL_KSS_18_ROWS,
                              sourceFileName: 'КСС_Авигея_оригинал_demo.xlsx',
                              controlDateIso: kssImportControlDate,
                            }),
                          'Заредени 18 реда от КСС Авигея оригинал (СМР услуги + 421 467 кг → 421.47 т).'
                        )
                      }
                    >
                      Демо: КСС Оригинал (18 реда)
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Обобщение строго по мерна единица */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                Обобщения по мерна единица:
              </span>
              {Object.entries(kssTotalsByUnit).map(([u, total]) => (
                <span key={u} className="badge blue">
                  [{u}]: {total.toLocaleString('bg-BG', { maximumFractionDigits: 2 })} {u}
                </span>
              ))}
              <span className="badge green">
                Общо EUR: {fmtScopedEur(totalLiveBudgetEur, canSeePrices)}
              </span>
            </div>

            {/* ПОЗИЦИИ ЗА СВЪРЗВАНЕ */}
            <div className="panel" style={{ borderLeft: unmappedKssQueue.length > 0 ? '4px solid #dc2626' : '4px solid #16a34a' }}>
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span className="panel-title">
                  Позиции за свързване - нови позиции без артикул ({unmappedKssQueue.length})
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {unmappedKssQueue.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={kssAiBatchLoading}
                      onClick={async () => {
                        if (!geminiConfigured) {
                          showToast('Конфигурирайте Gemini API ключ в „Системни настройки“ за AI предложения.', 'warn');
                          return;
                        }
                        setKssAiBatchLoading(true);
                        let okCount = 0;
                        try {
                          for (const row of unmappedKssQueue) {
                            setKssAiLoadingIds((p) => ({ ...p, [row.id]: true }));
                            try {
                              const sug = await aiSuggestKssMapping({
                                config: geminiConfig,
                                rawDescription: row.rawDescription || row.categoryName,
                                rawUnit: row.rawUnit || row.unit,
                                rawQty: row.rawQty ?? row.limitQty,
                                materials: state.materials,
                              });
                              setKssAiSuggestions((p) => ({ ...p, [row.id]: sug }));
                              setKssQueueDraft((p) => ({
                                ...p,
                                [row.id]: {
                                  kind: sug.mappingKind,
                                  materialId:
                                    sug.recommendedMaterialId ||
                                    p[row.id]?.materialId ||
                                    state.materials[0]?.id ||
                                    '',
                                  factor: String(sug.conversionFactor || 1),
                                  servicePrice: String(sug.serviceUnitPriceEur || 85),
                                },
                              }));
                              okCount += 1;
                            } catch {
                              // Continue remaining rows gracefully
                            } finally {
                              setKssAiLoadingIds((p) => ({ ...p, [row.id]: false }));
                            }
                          }
                          showToast(
                            okCount > 0
                              ? `Gemini AI попълни предложения за ${okCount} позиции. Прегледайте и потвърдете преди запис.`
                              : 'Не бяха получени AI предложения. Проверете ключа в Системни настройки.',
                            okCount > 0 ? 'ok' : 'warn'
                          );
                        } finally {
                          setKssAiBatchLoading(false);
                        }
                      }}
                    >
                      <ErpIcon name="chart" size={13} />
                      <span>{kssAiBatchLoading ? 'AI анализира...' : 'AI предложение за всички'}</span>
                    </button>
                  )}
                  <span className={`badge ${unmappedKssQueue.length > 0 ? 'red' : 'green'}`}>
                    {unmappedKssQueue.length > 0 ? 'Изисква артикул' : 'Всички позиции са свързани'}
                  </span>
                </div>
              </div>
              {unmappedKssQueue.length > 0 ? (
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Сурово описание от КСС</th>
                        <th>Ниво / Етап</th>
                        <th>К-во КСС</th>
                        <th>Избери тип и артикул от каталога</th>
                        <th>Коеф. / Цена СМР</th>
                        <th>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unmappedKssQueue.map((item) => {
                        const draft = kssQueueDraft[item.id] || {
                          kind: 'direct_sku' as KssMappingKind,
                          materialId: state.materials[14]?.id || state.materials[0]?.id || '',
                          factor: '1',
                          servicePrice: '85',
                        };
                        const aiSug = kssAiSuggestions[item.id];
                        const aiBusyRow = Boolean(kssAiLoadingIds[item.id]);
                        return (
                          <tr key={item.id}>
                            <td>
                              <div style={{ fontWeight: 700, color: '#991b1b' }}>
                                {item.rawDescription || item.categoryName}
                              </div>
                              <div style={{ fontSize: 11, color: '#64748b' }}>
                                {item.kssCode} · {item.discipline || 'VIP'}
                              </div>
                              {aiSug && (
                                <div
                                  style={{
                                    marginTop: 6,
                                    padding: '6px 8px',
                                    borderRadius: 6,
                                    background: aiSug.lowConfidenceWarning ? '#fffbeb' : '#f0f6fc',
                                    border: `1px solid ${aiSug.lowConfidenceWarning ? '#f59e0b' : '#bfdbfe'}`,
                                    fontSize: 11.5,
                                    color: '#1e3a5f',
                                  }}
                                >
                                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                                    <span className={`badge ${aiSug.lowConfidenceWarning ? 'amber' : 'blue'}`} style={{ fontSize: 10 }}>
                                      AI {aiSug.confidencePct}% ({aiSug.model})
                                    </span>
                                    {aiSug.lowConfidenceWarning && (
                                      <strong style={{ color: '#92400e' }}>Проверете внимателно (&lt; 92%)</strong>
                                    )}
                                  </div>
                                  <div>{aiSug.rationaleBg}</div>
                                </div>
                              )}
                            </td>
                            <td>{item.levelLabel || item.wbsCode || '-'}</td>
                            <td style={{ fontWeight: 700 }}>
                              {item.rawQty ?? item.limitQty} {item.rawUnit || item.unit}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <ErpCombobox
                                  className="select"
                                  style={{ width: 165, fontSize: 12 }}
                                  value={draft.kind}
                                  onChange={(e) =>
                                    setKssQueueDraft((prev) => ({
                                      ...prev,
                                      [item.id]: { ...draft, kind: e.target.value as KssMappingKind },
                                    }))
                                  }
                                >
                                  <option value="direct_sku">Директен артикул</option>
                                  <option value="bom_recipe">Разходна рецепта</option>
                                  <option value="unit_conversion">Преобразуване на мярка</option>
                                  <option value="service_smr">СМР услуга (без склад)</option>
                                </ErpCombobox>
                                {draft.kind !== 'service_smr' && (
                                  <ErpCombobox
                                    className="select"
                                    style={{ minWidth: 210, fontSize: 12 }}
                                    value={draft.materialId}
                                    onChange={(e) =>
                                      setKssQueueDraft((prev) => ({
                                        ...prev,
                                        [item.id]: { ...draft, materialId: e.target.value },
                                      }))
                                    }
                                  >
                                    {state.materials.map((m) => (
                                      <option key={m.id} value={m.id}>
                                        {m.code} · {m.name} (€{m.unitPriceEur}/{m.unit})
                                      </option>
                                    ))}
                                  </ErpCombobox>
                                )}
                              </div>
                            </td>
                            <td>
                              {draft.kind === 'service_smr' ? (
                                <input
                                  className="input"
                                  type="number"
                                  style={{ width: 90, fontSize: 12 }}
                                  value={draft.servicePrice}
                                  placeholder="€ / ед."
                                  onChange={(e) =>
                                    setKssQueueDraft((prev) => ({
                                      ...prev,
                                      [item.id]: { ...draft, servicePrice: e.target.value },
                                    }))
                                  }
                                />
                              ) : (
                                <input
                                  className="input"
                                  type="number"
                                  step="0.001"
                                  style={{ width: 90, fontSize: 12 }}
                                  value={draft.factor}
                                  placeholder="Коеф."
                                  onChange={(e) =>
                                    setKssQueueDraft((prev) => ({
                                      ...prev,
                                      [item.id]: { ...draft, factor: e.target.value },
                                    }))
                                  }
                                />
                              )}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={aiBusyRow || kssAiBatchLoading}
                                  onClick={async () => {
                                    if (!geminiConfigured) {
                                      showToast('Конфигурирайте Gemini API ключ в „Системни настройки“.', 'warn');
                                      return;
                                    }
                                    setKssAiLoadingIds((p) => ({ ...p, [item.id]: true }));
                                    try {
                                      const sug = await aiSuggestKssMapping({
                                        config: geminiConfig,
                                        rawDescription: item.rawDescription || item.categoryName,
                                        rawUnit: item.rawUnit || item.unit,
                                        rawQty: item.rawQty ?? item.limitQty,
                                        materials: state.materials,
                                      });
                                      setKssAiSuggestions((p) => ({ ...p, [item.id]: sug }));
                                      setKssQueueDraft((p) => ({
                                        ...p,
                                        [item.id]: {
                                          kind: sug.mappingKind,
                                          materialId:
                                            sug.recommendedMaterialId ||
                                            draft.materialId ||
                                            state.materials[0]?.id ||
                                            '',
                                          factor: String(sug.conversionFactor || 1),
                                          servicePrice: String(sug.serviceUnitPriceEur || 85),
                                        },
                                      }));
                                      showToast(
                                        `AI предложението е заредено (${sug.confidencePct}%). Прегледайте и потвърдете.`,
                                        sug.lowConfidenceWarning ? 'warn' : 'ok'
                                      );
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error ? err.message : 'Грешка при AI предложение.',
                                        'err'
                                      );
                                    } finally {
                                      setKssAiLoadingIds((p) => ({ ...p, [item.id]: false }));
                                    }
                                  }}
                                >
                                  {aiBusyRow ? 'AI...' : 'AI предложение'}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  disabled={busy || !can('update_kss_limit', 2)}
                                  onClick={() =>
                                    void runMutation(
                                      (eng, rawCtx) => {
                                        const ctx = aiSug
                                          ? {
                                              ...rawCtx,
                                              aiAssisted: true,
                                              aiModel: aiSug.model,
                                              aiConfidencePct: aiSug.confidencePct,
                                            }
                                          : rawCtx;
                                        return eng.resolveUnmappedKssLine(ctx, {
                                          kssId: item.id,
                                          mappingKind: draft.kind,
                                          targetMaterialId:
                                            draft.kind === 'service_smr' ? undefined : draft.materialId,
                                          conversionFactor: Number(draft.factor || 1),
                                          serviceUnitPriceEur: Number(draft.servicePrice || 0),
                                          saveToDictionary: true,
                                          controlDateIso: kssImportControlDate,
                                        });
                                      },
                                      `Позиция „${item.rawDescription || item.categoryName}“ е свързана, запомнена в речника и остойностена на живо.`
                                    )
                                  }
                                >
                                  Запази в речника и остойности
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: 12, fontSize: 12.5, color: '#64748b' }}>
                  Няма чакащи позиции за свързване. Натиснете „Демо: Сурово КСС Авигея (31 реда)“ или качете Excel файл, за да тествате свързването на живо.
                </div>
              )}
            </div>

            {/* Версии на КСС */}
            {siteRevisions.length > 0 && (
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">Версии на КСС - Базова версия 1 срещу Актуална ревизия ({siteRevisions.length})</span>
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Версия</th>
                        <th>Файл / Източник</th>
                        <th>Позиции (Свързани / Услуги / Чакащи)</th>
                        <th>Общ бюджет (EUR)</th>
                        <th>Автор / Дата</th>
                      </tr>
                    </thead>
                    <tbody>
                      {siteRevisions.map((rev) => (
                        <tr key={rev.id}>
                          <td>
                            <span className={`badge ${rev.isBaseline ? 'blue' : 'green'}`}>
                              {fmtRevisionLabelBg(rev.label, rev.version)}
                            </span>
                          </td>
                          <td>{rev.sourceFileName || '-'}</td>
                          <td>
                            {rev.totalLines} ({rev.mappedCount} / {rev.serviceSmrCount} / {rev.unmappedCount})
                          </td>
                          <td style={{ fontWeight: 700 }}>{fmtScopedEur(rev.totalBudgetEur, canSeePrices)}</td>
                          <td style={{ fontSize: 12 }}>
                            {rev.createdBy} · {rev.createdAt.slice(0, 16).replace('T', ' ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Речник за свързване и разходни рецепти */}
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">Речник за свързване, правописни съответствия и разходни рецепти ({mappingRules.length})</span>
              </div>
              <div className="table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Суров проектантски текст</th>
                      <th>Мярка КСС</th>
                      <th>Тип</th>
                      <th>Код артикул</th>
                      <th>Коеф. / Норма</th>
                      <th>Логика</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mappingRules.map((rule) => (
                      <tr key={rule.id}>
                        <td style={{ fontWeight: 600 }}>{rule.rawPattern}</td>
                        <td>{rule.sourceUnit}</td>
                        <td>
                          <span className={`badge ${rule.mappingKind === 'service_smr' ? 'blue' : rule.mappingKind === 'bom_recipe' ? 'amber' : 'green'}`}>
                            {fmtMappingKindBg(rule.mappingKind)}
                          </span>
                        </td>
                        <td><code>{rule.targetSkuCode || 'СМР услуга'}</code></td>
                        <td style={{ fontWeight: 700 }}>{rule.conversionFactor}</td>
                        <td style={{ fontSize: 11.5, color: '#64748b' }}>{rule.notes || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : kssSubTab === 'levels' ? (
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Контрол на разбивка по нива */}
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span className="panel-title">
                  Контрол на разбивка по нива - Празно срещу Частично/Грешно
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="badge green">OK: {nivoSummary.okCount}</span>
                  <span className="badge blue">Празни (готови за РЗП): {nivoSummary.emptyReadyCount}</span>
                  <span className={`badge ${nivoSummary.mismatchErrorCount > 0 ? 'red' : 'slate'}`}>
                    Блокиращи грешки: {nivoSummary.mismatchErrorCount}
                  </span>
                </div>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Позиция КСС</th>
                      <th>Мярка</th>
                      <th>Общо КСС</th>
                      <th>Сума по нива</th>
                      <th>Разлика</th>
                      <th>Статус контрол</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nivoSummary.validatedRows.map((vr, idx) => (
                      <tr key={vr.id || idx}>
                        <td style={{ fontWeight: 600 }}>{vr.description}</td>
                        <td><span className="badge slate">{vr.unit}</span></td>
                        <td style={{ fontWeight: 700 }}>{vr.totalQty.toLocaleString('bg-BG')}</td>
                        <td>{vr.sumByLevels.toLocaleString('bg-BG')}</td>
                        <td style={{ fontWeight: 700, color: vr.isBlockingError ? '#dc2626' : '#0f766e' }}>
                          {vr.diff === 0 ? '0' : `${vr.diff > 0 ? '+' : ''}${vr.diff}`} {vr.unit}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              vr.status === 'ok'
                                ? 'green'
                                : vr.status === 'empty_ready'
                                  ? 'blue'
                                  : 'red'
                            }`}
                          >
                            {vr.statusLabelBg}
                          </span>
                        </td>
                        <td>
                          {vr.readyForAutoRzp && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => {
                                const lvls = activeSiteForKss?.levels || state.sites.find((s) => s.id === 'SITE-AVIGEA')?.levels || [];
                                const dist = autoDistributeBySiteLevels(vr.totalQty, lvls, 'rzpSqm');
                                setNivoDemoRows((prev) => {
                                  const next = prev.map((row, rIdx) =>
                                    rIdx === idx ? { ...row, levelValues: dist } : row
                                  );
                                  if (typeof window !== 'undefined') {
                                    try {
                                      window.localStorage.setItem(nivoStorageKey, JSON.stringify(next));
                                    } catch {
                                      // Ignore quota error
                                    }
                                  }
                                  return next;
                                });
                                showToast(`„${vr.description}“ е разпределена автоматично по РЗП (${lvls.length} нива).`, 'ok');
                              }}
                            >
                              Авто-разпределение по РЗП
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Контролни суми строго по мерна единица */}
              <div style={{ padding: '10px 14px', borderTop: '1px solid var(--erp-border)', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <strong style={{ fontSize: 12 }}>Контролни суми по мерна единица:</strong>
                {Object.values(nivoSummary.byUnit).map((uSum) => (
                  <span key={uSum.unit} className="badge blue">
                    [{uSum.unit}]: КСС {uSum.totalKssQty.toLocaleString('bg-BG')} / Разпр. {uSum.totalDistributedQty.toLocaleString('bg-BG')} {uSum.unit} ({uSum.rowCount} поз.)
                  </span>
                ))}
              </div>
            </div>

            {/* 19-те структурирани нива на Сграда Авигея */}
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  Структурирани нива на обекта ({(activeSiteForKss?.levels || state.sites.find((s) => s.id === 'SITE-AVIGEA')?.levels || []).length} нива · РЗП 27 190 м²)
                </span>
              </div>
              <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код</th>
                      <th>Ниво / Кота</th>
                      <th>Секция</th>
                      <th>РЗП (м²)</th>
                      <th>Стени (м²)</th>
                      <th>Замазка (м²)</th>
                      <th>Фасада (м²)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(activeSiteForKss?.levels || state.sites.find((s) => s.id === 'SITE-AVIGEA')?.levels || []).map((lvl) => (
                      <tr key={lvl.code}>
                        <td><code>{lvl.code}</code></td>
                        <td>
                          <strong>{lvl.name}</strong>{' '}
                          <span style={{ fontSize: 11.5, color: '#64748b' }}>({lvl.elevationLabel})</span>
                          {lvl.isVip && <span className="badge amber" style={{ marginLeft: 6 }}>VIP</span>}
                        </td>
                        <td>{lvl.section}</td>
                        <td style={{ fontWeight: 700 }}>{lvl.rzpSqm.toLocaleString('bg-BG')}</td>
                        <td>{lvl.wallsSqm.toLocaleString('bg-BG')}</td>
                        <td>{lvl.screedSqm.toLocaleString('bg-BG')}</td>
                        <td>{lvl.facadeSqm.toLocaleString('bg-BG')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Чертеж / Заглавие</th>
                  <th>Дисциплина</th>
                  <th>Обект</th>
                  <th>Ревизия</th>
                  <th>Качен от / Дата</th>
                </tr>
              </thead>
              <tbody>
                {scopedDrawings.map((drw) => (
                  <tr
                    key={drw.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'drawing', id: drw.id })}
                  >
                    <td>
                      <div style={{ fontWeight: 700 }}>{drw.title}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>Код: {drw.code}</div>
                    </td>
                    <td>{drw.discipline}</td>
                    <td>{state.sites.find((s) => s.id === drw.siteId)?.name || drw.siteId}</td>
                    <td>
                      <span className={`badge ${drw.isCurrent ? 'green' : 'slate'}`}>
                        {drw.revision}
                      </span>
                    </td>
                    <td>
                      {drw.uploadedBy} · {drw.uploadedAt}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL: Update KSS Limit */}
      {editingKssId && (
        <div className="modal-backdrop" onClick={() => setEditingKssId(null)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <h3 style={{ margin: 0, fontSize: 16 }}>Редакция на КСС Лимит и Режим</h3>
              <button type="button" className="btn btn-sm" onClick={() => setEditingKssId(null)}>
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-grid">
                <div className="form-field full">
                  <label className="form-label">Общ КСС лимит (количество)</label>
                  <input
                    className="input"
                    type="number"
                    value={kssForm.limitQty}
                    onChange={(e) => setKssForm({ ...kssForm, limitQty: e.target.value })}
                  />
                </div>
                <div className="form-field full">
                  <label className="form-label">Контролен режим</label>
                  <ErpCombobox
                    className="select"
                    value={kssForm.limitMode}
                    onChange={(e) =>
                      setKssForm({ ...kssForm, limitMode: e.target.value as 'soft' | 'hard' })
                    }
                  >
                    <option value="hard">Твърд (Стопира наднормени заявки/изписвания)</option>
                    <option value="soft">Мек (Предупреждение и запис в одит)</option>
                  </ErpCombobox>
                </div>
                <div className="erp-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      const res = await runMutation(
                        (eng, ctx) =>
                          eng.updateKssLimit(ctx, {
                            kssId: editingKssId,
                            limitQty: Number(kssForm.limitQty || 0),
                            limitMode: kssForm.limitMode,
                          }),
                        'КСС лимитът и режимът са обновени.'
                      );
                      if (res) setEditingKssId(null);
                    }}
                  >
                    Запиши лимита
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 2. RAMP MODULE VIEW (ИЗПИСВАНЕ РАЗХОД + ТРАНСФЕРИ + РЕКЛАМАЦИИ И СТОРНО)
 * ========================================================================== */

export function RampModuleView({ subTab = 'ramp_issues' }: { subTab?: string }) {
  const {
    state,
    engine,
    actorCtx,
    selectedSiteId,
    effectiveRole,
    can,
    canSeePrices,
    lockedSiteId,
    busy,
    setDrawer,
    openDocumentEditor,
    navigateByTarget,
    runMutation,
    showToast,
  } = useErp();

  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);
  const [search, setSearch] = useState('');
  const [issueFilter, setIssueFilter] = useState<'all' | 'override'>('all');
  const [transferFilter, setTransferFilter] = useState<'all' | 'transfers' | 'buffer' | 'supplier'>(
    subTab === 'ramp_returns' || subTab === 'ramp_open_rolls' ? 'buffer' : 'all'
  );
  const [claimsTab, setClaimsTab] = useState<'claims' | 'storno_moves'>(
    subTab === 'ramp_scrap' ? 'storno_moves' : 'claims'
  );
  const [prevClaimsSubTab, setPrevClaimsSubTab] = useState<string>(subTab);
  if (prevClaimsSubTab !== subTab) {
    setPrevClaimsSubTab(subTab);
    setClaimsTab(subTab === 'ramp_scrap' ? 'storno_moves' : 'claims');
  }
  const [claimsKpiFilter, setClaimsKpiFilter] = useState<'all' | 'pending' | 'approved'>('all');

  const storekeeperBackBar =
    effectiveRole === 'storekeeper' ? (
      <div
        style={{
          marginBottom: 14,
          padding: '10px 14px',
          background: '#eff6ff',
          border: '1.5px solid #bfdbfe',
          borderRadius: 10,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="btn btn-primary"
          style={{ fontWeight: 800, fontSize: 13.5, padding: '8px 14px' }}
          onClick={() => navigateByTarget('home')}
        >
          ← Назад към Таблото / Начало
        </button>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn btn-sm ${subTab === 'ramp_live' ? 'btn-primary' : ''}`}
            onClick={() => navigateByTarget('ramp_live')}
          >
            Приемане
          </button>
          <button
            type="button"
            className={`btn btn-sm ${subTab === 'ramp_issues' ? 'btn-primary' : ''}`}
            onClick={() => navigateByTarget('ramp_issues')}
          >
            Изписване
          </button>
          <button
            type="button"
            className={`btn btn-sm ${subTab === 'ramp_transfers' ? 'btn-primary' : ''}`}
            onClick={() => navigateByTarget('ramp_transfers')}
          >
            Трансфер / извозване
          </button>
        </div>
      </div>
    ) : null;

  const offlineStore = useMemo(() => createOfflineQueueStore(), []);
  const [offlineMode, setOfflineMode] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? true : false
  );
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueueItem[]>([]);
  const [offlineQuickKind, setOfflineQuickKind] = useState<'issue' | 'delivery' | 'claim'>('issue');
  const [offlineQuickMatId, setOfflineQuickMatId] = useState<string>(state.materials[0]?.id || 'MAT-01');
  const [offlineQuickBrigadeId, setOfflineQuickBrigadeId] = useState<string>(state.brigades[0]?.id || 'BR-01');
  const [offlineQuickQty, setOfflineQuickQty] = useState<string>('5');
  const [offlineQuickReason, setOfflineQuickReason] = useState<string>('Теренен офлайн запис от обект');
  const [offlineQuickPhotos, setOfflineQuickPhotos] = useState<
    Array<{ name: string; dataUrl: string; mimeType: string; sizeBytes: number }>
  >([]);

  const refreshOfflineQueueState = useCallback(async () => {
    const items = await offlineStore.list();
    setOfflineQueue(items.filter((i: OfflineQueueItem) => i.status !== 'synced'));
  }, [offlineStore]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await migrateLegacyLocalStorageQueue(offlineStore);
      const items = await offlineStore.list();
      if (active) {
        setOfflineQueue(items.filter((i: OfflineQueueItem) => i.status !== 'synced'));
      }
    })();
    const onOffline = () => setOfflineMode(true);
    const onOnline = () => setOfflineMode(false);
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
      }
    };
  }, [offlineStore]);

  // Modals & Full-Page Workspaces (Phase 3)
  const [issueWorkspaceOpen, setIssueWorkspaceOpen] = useState(false);
  const [rampDeliveryWorkspaceOpen, setRampDeliveryWorkspaceOpen] = useState(false);
  const [rampSourceDelivery, setRampSourceDelivery] = useState<ErpDelivery | null>(null);
  const [rampTabletPreview, setRampTabletPreview] = useState(false);
  const [rampDesktopTab, setRampDesktopTab] = useState<'pending_queue' | 'register'>('pending_queue');
  const [rampTabletSiteId, setRampTabletSiteId] = useState<string>(() =>
    lockedSiteId ||
    (selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS'
      ? selectedSiteId
      : state.sites.find((s) => s.id === 'SITE-AVIGEA')?.id || defaultSite)
  );
  const [rampRegSiteFilter, setRampRegSiteFilter] = useState<string>('all');
  const [rampRegWhFilter, setRampRegWhFilter] = useState<string>('all');
  const [rampRegStatusFilter, setRampRegStatusFilter] = useState<string>('all');
  const [rampOrderId, setRampOrderId] = useState('');
  const [rampCoarseUnit, setRampCoarseUnit] = useState('палета');
  const [rampCoarseQty, setRampCoarseQty] = useState('4');
  const [rampHasDamage, setRampHasDamage] = useState(false);
  const [rampDamageNotes, setRampDamageNotes] = useState('');
  const [rampAttachments, setRampAttachments] = useState<ErpRampAttachment[]>([]);
  const [rampUploadingPhoto, setRampUploadingPhoto] = useState(false);
  const [rampLightbox, setRampLightbox] = useState<{ title: string; url: string } | null>(null);
  const [rampPlate, setRampPlate] = useState('CB 4821 KP');

  const [transferWorkspaceOpen, setTransferWorkspaceOpen] = useState(false);
  const [transferWorkspaceMode, setTransferWorkspaceMode] = useState<
    'internal_transfer' | 'return_buffer' | 'return_supplier'
  >(
    subTab === 'ramp_returns' || subTab === 'ramp_open_rolls'
      ? 'return_buffer'
      : 'internal_transfer'
  );
  const [confirmTransferId, setConfirmTransferId] = useState<string | null>(null);
  const [confirmTransferForm, setConfirmTransferForm] = useState({
    qtyReceived: '15',
    targetBuilding: 'Корпус А · Кота +6.00',
    targetBrigadeId: state.brigades[0]?.id || '',
    note: 'Потвърдено физическо получаване',
  });

  const [claimWorkspaceOpen, setClaimWorkspaceOpen] = useState(false);
  const [claimWorkspaceMode, setClaimWorkspaceMode] = useState<'claim' | 'scrap'>('claim');
  const [stornoMoveId, setStornoMoveId] = useState<string | null>(null);
  const [stornoReason, setStornoReason] = useState('Корекция на грешно въведено количество');
  const [requireTwoPersonStorno, setRequireTwoPersonStorno] = useState(false);

  const q = search.trim().toLowerCase();

  // WAREHOUSE & RAMP RECEIPT SCREEN: Corporate 2-Tab Desktop View + Real Camera Tablet View for Storekeeper
  if (subTab === 'ramp_live') {
    const isStorekeeperRole = effectiveRole === 'storekeeper';
    const showTabletMode = isStorekeeperRole || rampTabletPreview;

    if (!showTabletMode && rampDeliveryWorkspaceOpen) {
      return (
        <ErpDocumentWorkspace
          kind="delivery"
          sourceRampDelivery={rampSourceDelivery}
          initialSiteId={
            rampSourceDelivery?.siteId ||
            (selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS' ? selectedSiteId : undefined)
          }
          onBack={() => {
            setRampDeliveryWorkspaceOpen(false);
            setRampSourceDelivery(null);
          }}
        />
      );
    }

    const activeSitesList = state.sites.filter(
      (s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)
    );
    const activeWarehousesList = state.warehouses.filter((w) => !w.archived);
    const effectiveTabletSiteId = lockedSiteId || rampTabletSiteId;
    const activeTabletSite =
      effectiveTabletSiteId === 'WH-CS'
        ? undefined
        : state.sites.find((s) => s.id === effectiveTabletSiteId) || activeSitesList[0];
    const targetWhId =
      effectiveTabletSiteId === 'WH-CS'
        ? 'WH-CS'
        : activeTabletSite?.warehouseId || 'WH-AVIGEA';

    const openOrders = state.orders.filter(
      (o) =>
        !o.archived &&
        (o.status === 'sent' || o.status === 'partially_delivered') &&
        (effectiveTabletSiteId === 'WH-CS' || !activeTabletSite || o.siteId === activeTabletSite.id)
    );

    const pendingRampQueue = state.deliveries.filter(
      (d) =>
        (d.status === 'pending_office' || d.status === 'draft_ramp') &&
        matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
    );

    const handleCaptureRampFiles = async (
      kind: 'goods' | 'invoice',
      fileList: FileList | null
    ) => {
      if (!fileList || fileList.length === 0) return;
      setRampUploadingPhoto(true);
      try {
        const next: ErpRampAttachment[] = [];
        for (let i = 0; i < fileList.length; i += 1) {
          const att = await readRampCaptureFile(fileList[i], kind);
          next.push(att);
        }
        setRampAttachments((prev) => [...prev, ...next]);
        showToast(
          kind === 'invoice'
            ? `Прикачена и компресирана снимка на фактура/разписка (${next[0].name}).`
            : `Прикачена и компресирана снимка на стоката (${next[0].name}).`,
          'ok'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Грешка при обработка на снимката.';
        showToast(msg, 'err');
      } finally {
        setRampUploadingPhoto(false);
      }
    };

    if (showTabletMode) {
      const goodsCount = rampAttachments.filter((a) => a.kind === 'goods').length;
      const invCount = rampAttachments.filter((a) => a.kind === 'invoice').length;

      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 840, margin: '0 auto' }}>
          {storekeeperBackBar}
          {!isStorekeeperRole && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                className="btn"
                onClick={() => setRampTabletPreview(false)}
              >
                ← Към десктоп регистър „Приемане на доставки“
              </button>
              <span className="badge blue">Преглед на Таблетен интерфейс (Домакин на Рампа)</span>
            </div>
          )}

          <div
            className="panel"
            style={{
              borderTop: '4px solid #3974bd',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#3974bd' }}>
                  ТАБЛЕТ ДОМАКИН · ПРИЕМАНЕ НА РАМПА (ФАЗА 1 - БЕЗ ЦЕНИ)
                </div>
                <h2 style={{ margin: '4px 0 4px', fontSize: 20, fontWeight: 800, color: '#18283d' }}>
                  Приемане на доставка:{' '}
                  {effectiveTabletSiteId === 'WH-CS'
                    ? 'WH-CS · Централен склад'
                    : activeTabletSite
                      ? `${activeTabletSite.code} · ${activeTabletSite.name}`
                      : effectiveTabletSiteId}
                </h2>
                <div style={{ fontSize: 13, color: '#64748b' }}>
                  Въведете пристигналите единици наедро, заснемете реално стоката и стоковата разписка/фактура, и изпратете към Офиса за многоредово заприхождаване и AI четене.
                </div>
              </div>

              {!lockedSiteId && (
                <div style={{ minWidth: 250 }}>
                  <label className="form-label" style={{ fontSize: 11.5 }}>
                    Обект / Склад за приемане
                  </label>
                  <ErpCombobox
                    searchable
                    value={effectiveTabletSiteId}
                    onChange={(e) => {
                      setRampTabletSiteId(e.target.value);
                      setRampOrderId('');
                    }}
                  >
                    <option value="WH-CS">WH-CS · Централен склад</option>
                    {activeSitesList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
              )}
            </div>

            <div className="form-field">
              <label className="form-label" style={{ fontSize: 13 }}>
                1. Очаквана поръчка за обекта (или без поръчка)
              </label>
              <ErpCombobox
                className="select"
                style={{ height: 48, fontSize: 15, fontWeight: 600 }}
                value={rampOrderId}
                onChange={(e) => setRampOrderId(e.target.value)}
              >
                <option value="">Без поръчка (Доставка без ПОР - флаг към ОКД)</option>
                {openOrders.map((o) => {
                  const sup = state.suppliers.find((s) => s.id === o.supplierId);
                  return (
                    <option key={o.id} value={o.id}>
                      {o.code} · {sup?.name || o.supplierId} ({o.items.length} поз.)
                    </option>
                  );
                })}
              </ErpCombobox>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
              <div className="form-field">
                <label className="form-label" style={{ fontSize: 13 }}>2. Брой единици (наедро) *</label>
                <input
                  className="input"
                  type="number"
                  min="1"
                  step="1"
                  style={{ height: 50, fontSize: 18, fontWeight: 800, textAlign: 'center' }}
                  value={rampCoarseQty}
                  onChange={(e) => setRampCoarseQty(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label className="form-label" style={{ fontSize: 13 }}>Опаковка / Единица</label>
                <ErpCombobox
                  className="select"
                  style={{ height: 50, fontSize: 15, fontWeight: 700 }}
                  value={rampCoarseUnit}
                  onChange={(e) => setRampCoarseUnit(e.target.value)}
                >
                  <option value="палета">Палета</option>
                  <option value="ролки / макари">Ролки / Макари</option>
                  <option value="миксери бетон">Миксери бетон</option>
                  <option value="връзки арматура">Връзки арматура</option>
                  <option value="бройки / пакети">Бройки / Пакети</option>
                </ErpCombobox>
              </div>
              <div className="form-field">
                <label className="form-label" style={{ fontSize: 13 }}>Камион / Рег. №</label>
                <input
                  className="input"
                  style={{ height: 50, fontSize: 15, fontWeight: 700 }}
                  value={rampPlate}
                  onChange={(e) => setRampPlate(e.target.value)}
                />
              </div>
            </div>

            {/* Visible Damage Large Toggle */}
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                background: rampHasDamage ? '#fef2f2' : '#f8fafc',
                border: `2px solid ${rampHasDamage ? '#ef4444' : '#dce5f0'}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 15, fontWeight: 800, cursor: 'pointer', color: rampHasDamage ? '#b91c1c' : '#18283d' }}>
                <input
                  type="checkbox"
                  style={{ width: 22, height: 22 }}
                  checked={rampHasDamage}
                  onChange={(e) => setRampHasDamage(e.target.checked)}
                />
                <span>Има видима щета, счупване или скъсани опаковки</span>
              </label>
              {rampHasDamage && (
                <input
                  className="input"
                  style={{ height: 44, fontSize: 14 }}
                  placeholder="Опишете кратко видимата щета (напр. 2 скъсани палета с вата)..."
                  value={rampDamageNotes}
                  onChange={(e) => setRampDamageNotes(e.target.value)}
                />
              )}
            </div>

            {/* REAL Touch Camera / File Upload Buttons with <canvas> compression */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <label
                className="btn"
                style={{
                  minHeight: 62,
                  fontSize: 15,
                  fontWeight: 800,
                  background: '#eef5fc',
                  borderColor: '#93c5fd',
                  color: '#1d4ed8',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <ErpIcon name="cam" size={18} />
                <span>
                  {rampUploadingPhoto ? 'Обработка...' : `Снимай / Качи стока (${goodsCount})`}
                </span>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  capture="environment"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleCaptureRampFiles('goods', e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>

              <label
                className="btn"
                style={{
                  minHeight: 62,
                  fontSize: 15,
                  fontWeight: 800,
                  background: '#f0fdf4',
                  borderColor: '#86efac',
                  color: '#166534',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <ErpIcon name="doc" size={18} />
                <span>
                  {rampUploadingPhoto
                    ? 'Обработка...'
                    : `Снимай / Качи фактура / разписка (${invCount})`}
                </span>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  capture="environment"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleCaptureRampFiles('invoice', e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* Real Thumbnail Previews */}
            {rampAttachments.length > 0 && (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {rampAttachments.map((att, idx) => (
                  <div
                    key={`${att.name}-${idx}`}
                    style={{
                      border: '1px solid #cbd5e1',
                      borderRadius: 8,
                      padding: 6,
                      background: '#f8fafc',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    {att.isPdf ? (
                      <div
                        style={{
                          width: 54,
                          height: 42,
                          borderRadius: 4,
                          background: '#0f2942',
                          color: '#ffffff',
                          fontSize: 11,
                          fontWeight: 800,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        PDF
                      </div>
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={att.url}
                        alt={att.name}
                        onClick={() => setRampLightbox({ title: att.name, url: att.url })}
                        style={{
                          width: 54,
                          height: 42,
                          objectFit: 'cover',
                          borderRadius: 4,
                          cursor: 'pointer',
                        }}
                      />
                    )}
                    <div style={{ fontSize: 12 }}>
                      <div style={{ fontWeight: 700, color: '#0f172a', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {att.name}
                      </div>
                      <span className={`badge ${att.kind === 'invoice' ? 'green' : 'blue'}`}>
                        {att.kind === 'invoice' ? 'Фактура / Разписка' : 'Стока'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setRampAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                      title="Премахни снимката"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* ONE Giant CTA Button -> Sends straight to Office Phase 2 Queue */}
            <button
              type="button"
              className="btn btn-primary"
              style={{
                minHeight: 62,
                fontSize: 17,
                fontWeight: 800,
                background: '#3974bd',
                borderColor: '#245b9b',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
              disabled={busy || rampUploadingPhoto}
              onClick={async () => {
                if (rampAttachments.length === 0) {
                  showToast(
                    'Снимайте или качете поне 1 реален файл (стока или фактура/разписка) преди изпращане към офиса.',
                    'warn'
                  );
                  return;
                }
                const siteForSubmit =
                  effectiveTabletSiteId === 'WH-CS'
                    ? activeSitesList[0]?.id || 'SITE-AVIGEA'
                    : activeTabletSite?.id || effectiveTabletSiteId;
                if (offlineMode) {
                  const defaultMatId = state.materials[0]?.id || 'MAT-01';
                  await enqueueOfflineOperation(offlineStore, {
                    kind: 'delivery',
                    payload: {
                      siteId: siteForSubmit,
                      toWarehouseId: targetWhId,
                      orderId: rampOrderId || undefined,
                      materialId: defaultMatId,
                      qtyExpected: Number(rampCoarseQty || 1),
                      qtyReceived: Number(rampCoarseQty || 1),
                      hasDamage: rampHasDamage,
                      damageNotes: rampHasDamage ? rampDamageNotes || 'Видима щета на рампа' : undefined,
                      anprPlate: rampPlate,
                    },
                    attachments: rampAttachments.map((a) => ({
                      fileName: a.name,
                      dataUrl: a.url,
                    })),
                  });
                  await refreshOfflineQueueState();
                  setRampAttachments([]);
                  setRampHasDamage(false);
                  setRampDamageNotes('');
                  showToast(
                    'Доставката със снимките е записана в локалната IndexedDB офлайн опашка на устройството.',
                    'ok'
                  );
                  return;
                }
                const res = await runMutation(
                  (eng, ctx) =>
                    eng.submitRampDeliveryToOffice(ctx, {
                      siteId: siteForSubmit,
                      toWarehouseId: targetWhId,
                      orderId: rampOrderId || undefined,
                      coarseSummary: `${rampCoarseQty} ${rampCoarseUnit}`,
                      coarseQty: Number(rampCoarseQty || 1),
                      hasDamage: rampHasDamage,
                      damageNotes: rampHasDamage ? rampDamageNotes || 'Видима щета на рампа' : undefined,
                      photoNames: rampAttachments.map((a) => a.name),
                      rampAttachments,
                      anprPlate: rampPlate,
                    }),
                  'Протоколът със снимките от обекта е изпратен в опашката „Снимани от обекти — чакат заприхождаване“.'
                );
                if (res) {
                  setRampAttachments([]);
                  setRampHasDamage(false);
                  setRampDamageNotes('');
                  if (!isStorekeeperRole) {
                    setRampTabletPreview(false);
                    setRampDesktopTab('pending_queue');
                  }
                }
              }}
            >
              <ErpIcon name="arrow" size={18} />
              <span>Изпрати към офис за заприхождаване</span>
            </button>
          </div>

          {/* Queue Status */}
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Изпратени от обекти — чакат офис обработка ({pendingRampQueue.length})</span>
              <span className="badge amber">Опашка Офис / ПТО</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {pendingRampQueue.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>Няма чакащи рампа протоколи.</div>
              ) : (
                pendingRampQueue.slice(0, 8).map((d) => {
                  const st = state.sites.find((s) => s.id === d.siteId);
                  return (
                    <div
                      key={d.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <div>
                        <strong>{d.code}</strong> · {st ? `${st.code} · ${st.name}` : d.toWarehouseId} ·{' '}
                        {d.coarseSummary || `${d.qtyReceived} ${fmtUnitBg(d.unit)}`}
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          {d.photoNames.length} снимки · МПС {d.anprPlate || '—'} ·{' '}
                          {d.createdAt.slice(0, 16).replace('T', ' ')}
                        </div>
                      </div>
                      <span className="badge amber">Чака офис</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {rampLightbox && (
            <div className="modal-backdrop" onClick={() => setRampLightbox(null)}>
              <div className="modal-card" style={{ width: 'min(760px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
                <div className="overlay-head">
                  <strong>{rampLightbox.title}</strong>
                  <button type="button" className="btn btn-sm" onClick={() => setRampLightbox(null)}>
                    Затвори
                  </button>
                </div>
                <div className="overlay-body" style={{ display: 'flex', justifyContent: 'center', background: '#f8fafc' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={rampLightbox.url} alt={rampLightbox.title} style={{ maxWidth: '100%', maxHeight: '72vh', borderRadius: 8 }} />
                </div>
              </div>
            </div>
          )}
        </div>
      );
    }

    // CORPORATE DESKTOP VIEW FOR okd, cs, site_manager, operator, buyer, inspector
    const allDeliveries = state.deliveries.filter(
      (d) =>
        d.kind !== 'supplier_return' &&
        matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
    );
    const confirmedDeliveriesCount = allDeliveries.filter((d) => d.status === 'confirmed').length;
    const unorderedCount = allDeliveries.filter((d) => d.unorderedFlag || !d.orderId).length;
    const damagedCount = allDeliveries.filter((d) => d.hasDamage || d.status === 'claim_hold').length;

    const filteredDeliveries = allDeliveries.filter((d) => {
      if (rampRegSiteFilter !== 'all' && d.siteId !== rampRegSiteFilter) return false;
      if (rampRegWhFilter !== 'all' && d.toWarehouseId !== rampRegWhFilter) return false;
      if (rampRegStatusFilter !== 'all' && d.status !== rampRegStatusFilter) return false;
      if (!q) return true;
      const sup = state.suppliers.find((s) => s.id === d.supplierId);
      const st = state.sites.find((s) => s.id === d.siteId);
      return (
        d.code.toLowerCase().includes(q) ||
        (d.anprPlate || '').toLowerCase().includes(q) ||
        (d.coarseSummary || '').toLowerCase().includes(q) ||
        (sup?.name || '').toLowerCase().includes(q) ||
        (st?.name || '').toLowerCase().includes(q)
      );
    });

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Compact 2-Row Corporate Header */}
        <div
          className="panel"
          style={{
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f2942' }}>
                Приемане на доставки (Централен склад и Приобектови складове)
              </h2>
              <span className="badge amber">
                Чакат от обекти: {pendingRampQueue.length}
              </span>
              <span className="badge green">
                Заприходени: {confirmedDeliveriesCount}
              </span>
            </div>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
              Директно заприхождаване със стокова разписка / фактура (AI разчитане) или обработка на сниманите пратки от домакините по обекти
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={() => setRampTabletPreview(true)}
              title="Превключи към таблетния екран на Домакина за заснемане на доставка на рампа"
            >
              <ErpIcon name="tablet" size={14} />
              <span>Таблетен режим (Рампа)</span>
            </button>
            {can('confirm_delivery', 1) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setRampSourceDelivery(null);
                  setRampDeliveryWorkspaceOpen(true);
                }}
              >
                <ErpIcon name="plus" size={14} />
                <span>+ Нова доставка / Приемане</span>
              </button>
            )}
          </div>
        </div>

        {/* KPI Cards */}
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${rampDesktopTab === 'pending_queue' ? 'active' : ''}`}
            onClick={() => setRampDesktopTab('pending_queue')}
          >
            <div className="kpi-top">
              <span>Снимани от обекти (Чакат)</span>
              <span className={`badge ${pendingRampQueue.length > 0 ? 'amber' : 'green'}`}>Фаза 1 → 2</span>
            </div>
            <div className="kpi-val" style={{ color: pendingRampQueue.length > 0 ? '#d97706' : '#16a34a' }}>
              {pendingRampQueue.length}
            </div>
          </div>
          <div
            className={`kpi-card clickable ${rampDesktopTab === 'register' && rampRegStatusFilter === 'all' ? 'active' : ''}`}
            onClick={() => {
              setRampDesktopTab('register');
              setRampRegStatusFilter('all');
            }}
          >
            <div className="kpi-top">
              <span>Приети доставки (Общо)</span>
              <span className="badge blue">Регистър</span>
            </div>
            <div className="kpi-val">{allDeliveries.length}</div>
          </div>
          <div
            className="kpi-card clickable"
            onClick={() => {
              setRampDesktopTab('register');
              setRampRegStatusFilter('confirmed');
            }}
          >
            <div className="kpi-top">
              <span>Потвърдени на склад</span>
              <span className="badge green">Заприходени</span>
            </div>
            <div className="kpi-val" style={{ color: '#16a34a' }}>{confirmedDeliveriesCount}</div>
          </div>
          <div
            className="kpi-card clickable"
            onClick={() => navigateByTarget('ramp_claims')}
          >
            <div className="kpi-top">
              <span>С щета / Без поръчка</span>
              <span className={`badge ${damagedCount + unorderedCount > 0 ? 'red' : 'slate'}`}>Контрол</span>
            </div>
            <div className="kpi-val" style={{ color: damagedCount > 0 ? '#dc2626' : '#0f2942' }}>
              {damagedCount} / {unorderedCount}
            </div>
          </div>
        </div>

        {/* Main 2-Tab Panel */}
        <div className="panel">
          <div className="panel-head">
            <div className="tab-pills" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rampDesktopTab === 'pending_queue'}
                className={`tab-pill ${rampDesktopTab === 'pending_queue' ? 'active' : ''}`}
                onClick={() => setRampDesktopTab('pending_queue')}
              >
                Снимани от обекти — чакат заприхождаване [{pendingRampQueue.length}]
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rampDesktopTab === 'register'}
                className={`tab-pill ${rampDesktopTab === 'register' ? 'active' : ''}`}
                onClick={() => setRampDesktopTab('register')}
              >
                Регистър приети доставки ({filteredDeliveries.length})
              </button>
            </div>
          </div>

          {rampDesktopTab === 'pending_queue' ? (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Протокол №</th>
                    <th>Снимка на фактура / разписка</th>
                    <th>Обект</th>
                    <th>Склад</th>
                    <th>Домакин</th>
                    <th>Камион / Рег. №</th>
                    <th>Брой палета / наедро</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingRampQueue.map((rd) => {
                    const st = state.sites.find((s) => s.id === rd.siteId);
                    const wh = state.warehouses.find((w) => w.id === rd.toWarehouseId);
                    const summaryText =
                      rd.coarseSummary || `${rd.qtyReceived} ${fmtUnitBg(rd.unit)}`;
                    const thumb = buildRampThumbnailPreview(
                      rd,
                      st ? `${st.code} · ${st.name}` : 'Централен склад',
                      summaryText
                    );
                    return (
                      <tr key={rd.id}>
                        <td>
                          <div style={{ fontWeight: 800, color: '#0f2942' }}>{rd.code}</div>
                          <div style={{ fontSize: 11.5, color: '#64748b' }}>
                            {(rd.createdAt || '').slice(0, 16).replace('T', ' ')}
                          </div>
                        </td>
                        <td>
                          <button
                            type="button"
                            onClick={() =>
                              setRampLightbox({
                                title: `${rd.code} · ${thumb.fileName}`,
                                url: thumb.url,
                              })
                            }
                            style={{
                              padding: 3,
                              border: '1px solid #cbd5e1',
                              borderRadius: 7,
                              background: '#ffffff',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                            }}
                            title="Кликнете за уголемяване на снимката"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={thumb.url}
                              alt={thumb.fileName}
                              style={{
                                width: 68,
                                height: 46,
                                objectFit: 'cover',
                                borderRadius: 5,
                              }}
                            />
                            <div style={{ textAlign: 'left', paddingRight: 6 }}>
                              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#1e40af' }}>
                                Уголеми снимка
                              </div>
                              <div style={{ fontSize: 10.5, color: '#64748b' }}>
                                {rd.photoNames.length} прикачени
                              </div>
                            </div>
                          </button>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>
                            {st ? `${st.code} · ${st.name}` : 'Централен склад'}
                          </div>
                        </td>
                        <td>{wh ? `${wh.code} · ${wh.name}` : rd.toWarehouseId}</td>
                        <td>{rd.rampSubmittedBy || rd.createdBy}</td>
                        <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                          {rd.anprPlate || '—'}
                        </td>
                        <td>
                          <strong>{summaryText}</strong>
                          {rd.hasDamage && (
                            <div>
                              <span className="badge red">Видима щета</span>
                            </div>
                          )}
                          {rd.unorderedFlag && (
                            <div>
                              <span className="badge amber">Без поръчка</span>
                            </div>
                          )}
                        </td>
                        <td>
                          {can('confirm_delivery', 1) ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => {
                                setRampSourceDelivery(rd);
                                setRampDeliveryWorkspaceOpen(true);
                              }}
                            >
                              Отвори за заприхождаване и AI четене →
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setDrawer({ kind: 'delivery', id: rd.id })}
                            >
                              Детайли
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {pendingRampQueue.length === 0 && (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                        Няма чакащи снимани пратки от обектите. Натиснете{' '}
                        <strong>„+ Нова доставка / Приемане“</strong> за директно заприхождаване или{' '}
                        <strong>„Таблетен режим (Рампа)“</strong> за заснемане на нова доставка от обект.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              <div className="erp-filter-strip">
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="Търси №, доставчик, камион..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div style={{ width: 210 }}>
                  <ErpCombobox
                    searchable
                    value={rampRegSiteFilter}
                    onChange={(e) => setRampRegSiteFilter(e.target.value)}
                  >
                    <option value="all">Всички обекти</option>
                    {activeSitesList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
                <div style={{ width: 210 }}>
                  <ErpCombobox
                    searchable
                    value={rampRegWhFilter}
                    onChange={(e) => setRampRegWhFilter(e.target.value)}
                  >
                    <option value="all">Всички складове</option>
                    {activeWarehousesList.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} · {w.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
                <div style={{ width: 185 }}>
                  <ErpCombobox
                    value={rampRegStatusFilter}
                    onChange={(e) => setRampRegStatusFilter(e.target.value)}
                  >
                    <option value="all">Всички статуси</option>
                    <option value="confirmed">Потвърдена (На склад)</option>
                    <option value="pending_office">Чака офис обработка</option>
                    <option value="claim_hold">Задържана (Рекламация)</option>
                  </ErpCombobox>
                </div>
              </div>

              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Доставка №</th>
                      <th>Дата</th>
                      <th>Доставчик</th>
                      <th>Обект / Склад</th>
                      <th>Поръчка</th>
                      <th>Позиции / Количество</th>
                      <th>Камион</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDeliveries.map((d) => {
                      const sup = state.suppliers.find((s) => s.id === d.supplierId);
                      const st = state.sites.find((s) => s.id === d.siteId);
                      const wh = state.warehouses.find((w) => w.id === d.toWarehouseId);
                      const ord = state.orders.find((o) => o.id === d.orderId);
                      const mat = state.materials.find((m) => m.id === d.materialId);
                      return (
                        <tr
                          key={d.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'delivery', id: d.id })}
                        >
                          <td>
                            <div style={{ fontWeight: 800, color: '#0f2942' }}>
                              {d.code} <OriginBadge origin={d.recordOrigin} />
                            </div>
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>
                              Приел: {d.receivedByName || d.createdBy}
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {(d.createdAt || '').slice(0, 10)}
                          </td>
                          <td style={{ fontWeight: 600 }}>
                            {sup?.name || (d.kind === 'internal_transfer' ? 'Вътрешен трансфер' : 'Без доставчик')}
                          </td>
                          <td>
                            <div>{st ? `${st.code} · ${st.name}` : 'Централен склад'}</div>
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>
                              {wh ? `${wh.code} · ${wh.name}` : d.toWarehouseId}
                            </div>
                          </td>
                          <td>{ord?.code || 'Без ПОР'}</td>
                          <td>
                            {d.items && d.items.length > 1
                              ? `${d.items.length} артикула (${mat?.name || ''})`
                              : mat
                                ? `${mat.name} · ${d.qtyReceived} ${fmtUnitBg(d.unit)}`
                                : d.coarseSummary || `${d.qtyReceived} ${fmtUnitBg(d.unit)}`}
                          </td>
                          <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                            {d.anprPlate || '—'}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span
                                className={`badge ${
                                  d.status === 'confirmed'
                                    ? 'green'
                                    : d.status === 'claim_hold'
                                      ? 'red'
                                      : 'amber'
                                }`}
                              >
                                {fmtStatusBg(d.status)}
                              </span>
                              {can('confirm_delivery', 1) && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => openDocumentEditor('delivery', d.id)}
                                >
                                  Редакция
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredDeliveries.length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
                          Няма намерени доставки по избраните филтри.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {rampLightbox && (
          <div className="modal-backdrop" onClick={() => setRampLightbox(null)}>
            <div
              className="modal-card"
              style={{ width: 'min(760px, 94vw)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <strong style={{ color: '#0f2942' }}>{rampLightbox.title}</strong>
                <button type="button" className="btn btn-sm" onClick={() => setRampLightbox(null)}>
                  Затвори
                </button>
              </div>
              <div className="overlay-body" style={{ display: 'flex', justifyContent: 'center', background: '#f8fafc' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={rampLightbox.url}
                  alt={rampLightbox.title}
                  style={{ maxWidth: '100%', maxHeight: '72vh', borderRadius: 8 }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (subTab === 'ramp_claims' || subTab === 'ramp_scrap') {
    if (claimWorkspaceOpen) {
      return (
        <ErpDocumentWorkspace
          kind="claim"
          initialClaimSubMode={claimWorkspaceMode}
          onBack={() => setClaimWorkspaceOpen(false)}
        />
      );
    }

    const isScrapScreen = subTab === 'ramp_scrap';
    const isScrapClaimRecord = (c: (typeof state.claims)[number]) =>
      c.subMode === 'scrap' || c.code.startsWith('БРК-');
    const isSupplierClaimRecord = (c: (typeof state.claims)[number]) =>
      !isScrapClaimRecord(c) && c.kind === 'supplier_claim';

    const claims = state.claims.filter((c) => {
      if (!matchesErpScope(selectedSiteId, c.siteId, c.warehouseId)) return false;
      if (isScrapScreen ? !isScrapClaimRecord(c) : !isSupplierClaimRecord(c)) return false;
      if (claimsKpiFilter === 'pending' && c.status !== 'pending') return false;
      if (claimsKpiFilter === 'approved' && c.status !== 'approved') return false;
      if (!q) return true;
      return c.code.toLowerCase().includes(q) || c.reason.toLowerCase().includes(q);
    });
    const scrapAndStornoMoves = state.stockMovements.filter(
      (m) =>
        (m.type === 'scrap' || m.type === 'storno') &&
        matchesErpScope(selectedSiteId, m.siteId, m.warehouseId) &&
        (!q ||
          m.reason.toLowerCase().includes(q) ||
          (m.referenceDoc || '').toLowerCase().includes(q))
    );
    const scopedSupplierClaims = state.claims.filter(
      (c) => isSupplierClaimRecord(c) && matchesErpScope(selectedSiteId, c.siteId, c.warehouseId)
    );
    const scopedScrapProtocols = state.claims.filter(
      (c) => isScrapClaimRecord(c) && matchesErpScope(selectedSiteId, c.siteId, c.warehouseId)
    );
    const pendingClaimsCount = (isScrapScreen ? scopedScrapProtocols : scopedSupplierClaims).filter(
      (c) => c.status === 'pending'
    ).length;
    const heldEur = scopedSupplierClaims
      .filter((c) => c.status === 'pending')
      .reduce((s, c) => s + c.amountEur, 0);

    return (
      <div>
        {storekeeperBackBar}
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${claimsKpiFilter === 'all' && claimsTab === 'claims' ? 'active' : ''}`}
            onClick={() => {
              setClaimsTab('claims');
              setClaimsKpiFilter('all');
            }}
          >
            <div className="kpi-top">
              <span>{isScrapScreen ? 'Протоколи за брак / фира' : 'Рекламации към доставчици'}</span>
              <span className="badge blue">Протоколи</span>
            </div>
            <div className="kpi-val">
              {isScrapScreen ? scopedScrapProtocols.length : scopedSupplierClaims.length}
            </div>
            <div className="kpi-sub">
              {isScrapScreen ? 'Бракувани и отписани материали' : 'Претенции за липси, брак и качество'}
            </div>
          </div>
          <div
            className={`kpi-card clickable ${claimsKpiFilter === 'pending' ? 'active' : ''}`}
            onClick={() => {
              setClaimsTab('claims');
              setClaimsKpiFilter(claimsKpiFilter === 'pending' ? 'all' : 'pending');
            }}
          >
            <div className="kpi-top">
              <span>Чакащи одобрение от ОКД</span>
              <span className={`badge ${pendingClaimsCount > 0 ? 'red' : 'green'}`}>Контрол</span>
            </div>
            <div className="kpi-val">{pendingClaimsCount}</div>
            <div className="kpi-sub">Блокирани за плащане до резолюция</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top">
              <span>Задържана стойност (€)</span>
              <span className="badge amber">Защита</span>
            </div>
            <div className="kpi-val">{fmtScopedEur(heldEur, canSeePrices)}</div>
            <div className="kpi-sub">Задържани суми по претенции</div>
          </div>
          <div
            className={`kpi-card clickable ${claimsTab === 'storno_moves' ? 'active' : ''}`}
            onClick={() => setClaimsTab('storno_moves')}
          >
            <div className="kpi-top">
              <span>Контролирано сторно и брак</span>
              <span className="badge slate">Реверс</span>
            </div>
            <div className="kpi-val">{scrapAndStornoMoves.length}</div>
            <div className="kpi-sub">Обратни сторно и брак движения</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="filter-pills">
              {isScrapScreen ? (
                <>
                  <button
                    type="button"
                    className={`filter-pill ${claimsTab === 'storno_moves' ? 'active' : ''}`}
                    onClick={() => setClaimsTab('storno_moves')}
                  >
                    Движения за Брак и Сторно ({scrapAndStornoMoves.length})
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${claimsTab === 'claims' ? 'active' : ''}`}
                    onClick={() => setClaimsTab('claims')}
                  >
                    Протоколи за Брак ({claims.length})
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="filter-pill active"
                  onClick={() => setClaimsTab('claims')}
                >
                  Рекламации към доставчици ({claims.length})
                </button>
              )}
            </div>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 200 }}
                placeholder="Търси протокол, причина..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {!isScrapScreen && can('create_claim', 1) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setClaimWorkspaceMode('claim');
                    setClaimWorkspaceOpen(true);
                  }}
                >
                  + Нова рекламация
                </button>
              )}
              {isScrapScreen && can('scrap_material', 1) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setClaimWorkspaceMode('scrap');
                    setClaimWorkspaceOpen(true);
                  }}
                >
                  + Протокол за брак
                </button>
              )}
            </div>
          </div>

          {claimsTab === 'claims' ? (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Протокол № / Вид</th>
                    <th>Обект</th>
                    <th>Позиции</th>
                    <th>Основание</th>
                    <th>Стойност (€)</th>
                    <th>Статус</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {claims.map((c) => (
                    <tr
                      key={c.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'claim', id: c.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700 }}>
                          {c.subMode === 'scrap'
                            ? 'Протокол за брак / фира'
                            : c.kind === 'supplier_claim'
                              ? 'Рекламация към доставчик'
                              : c.kind === 'brigade_damage'
                                ? 'Щета / Подизпълнител'
                                : 'Непредвидени СМР'}
                        </div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>Код: {c.code}</div>
                      </td>
                      <td>{state.sites.find((s) => s.id === c.siteId)?.name || c.siteId}</td>
                      <td>
                        <span className="badge slate">
                          {c.items && c.items.length > 0 ? `${c.items.length} поз.` : '1 поз.'}
                        </span>
                      </td>
                      <td>{c.reason}</td>
                      <td style={{ fontWeight: 700 }}>{fmtScopedEur(c.amountEur, canSeePrices)}</td>
                      <td>
                        <span
                          className={`badge ${
                            c.status === 'approved' || c.status === 'resolved'
                              ? 'green'
                              : c.status === 'pending'
                                ? 'amber'
                                : 'red'
                          }`}
                        >
                          {fmtStatusBg(c.status)}
                        </span>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {can('create_claim', 1) && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openDocumentEditor('claim', c.id)}
                            >
                              Редакция
                            </button>
                          )}
                          {c.status === 'pending' && can('approve_claim', 1) ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={busy}
                              onClick={() => {
                                void runMutation(
                                  (eng, ctx) => eng.approveClaim(ctx, c.id),
                                  `Рекламация ${c.code} е одобрена.`
                                );
                              }}
                            >
                              Одобри
                            </button>
                          ) : (
                            <span style={{ fontSize: 12, color: '#64748b' }}>
                              {c.resolvedBy || '-'}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Вид движение</th>
                    <th>Материал</th>
                    <th>Количество</th>
                    <th>Салдо след</th>
                    <th>Причина / Изпълнител</th>
                    <th>Сторно</th>
                  </tr>
                </thead>
                <tbody>
                  {scrapAndStornoMoves.slice(0, 40).map((mv) => {
                    const mat = state.materials.find((m) => m.id === mv.materialId);
                    const alreadyReversed = state.stockMovements.some(
                      (x) => x.reversedMovementId === mv.id
                    );
                    return (
                      <tr
                        key={mv.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'movement', id: mv.id })}
                      >
                        <td>
                          <span
                            className={`badge ${
                              mv.type === 'storno' || mv.type === 'scrap' ? 'red' : 'blue'
                            }`}
                          >
                            {fmtMovementTypeBg(mv.type)}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>{mat?.name || mv.materialId}</div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>Код: {mat?.code}</div>
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          {mv.qtyDelta >= 0 ? `+${mv.qtyDelta}` : mv.qtyDelta} {fmtUnitBg(mv.unit)}
                        </td>
                        <td>
                          {mv.balanceAfter} {fmtUnitBg(mv.unit)}
                        </td>
                        <td>
                          <div>{mv.reason}</div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>{mv.actorName}</div>
                        </td>
                        <td>
                          {mv.type === 'storno' && mv.stornoStatus === 'pending_approval' ? (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              <span className="badge amber">Чака 2-ро одобрение</span>
                              {can('approve_storno', 1) && (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    disabled={busy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void runMutation(
                                        (eng, ctx) =>
                                          eng.approveStornoMovement(ctx, {
                                            stornoMovementId: mv.id,
                                            approve: true,
                                          }),
                                        'Сторно операцията е одобрена от второ лице.'
                                      );
                                    }}
                                  >
                                    Одобри
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    disabled={busy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void runMutation(
                                        (eng, ctx) =>
                                          eng.approveStornoMovement(ctx, {
                                            stornoMovementId: mv.id,
                                            approve: false,
                                          }),
                                        'Сторно заявката е отхвърлена.'
                                      );
                                    }}
                                  >
                                    Отхвърли
                                  </button>
                                </>
                              )}
                            </div>
                          ) : mv.type !== 'storno' && !alreadyReversed && can('storno_movement', 1) ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setStornoMoveId(mv.id);
                              }}
                            >
                              Сторно
                            </button>
                          ) : (
                            <span style={{ fontSize: 12, color: '#64748b' }}>
                              {alreadyReversed ? 'Сторнирано' : mv.stornoStatus === 'approved' ? 'Одобрено (2 лица)' : '-'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* MODAL: Storno confirmation */}
        {stornoMoveId && (
          <div className="modal-backdrop" onClick={() => setStornoMoveId(null)}>
            <div
              className="modal-card"
              style={{ maxWidth: 440 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <h3 style={{ margin: 0, fontSize: 16 }}>Контролирано сторно</h3>
                <button type="button" className="btn btn-sm" onClick={() => setStornoMoveId(null)}>
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                <div className="form-field">
                  <label className="form-label">Основание за сторно *</label>
                  <input
                    className="input"
                    value={stornoReason}
                    onChange={(e) => setStornoReason(e.target.value)}
                  />
                </div>
                <div className="form-field" style={{ marginTop: 10 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <input
                      type="checkbox"
                      checked={requireTwoPersonStorno}
                      onChange={(e) => setRequireTwoPersonStorno(e.target.checked)}
                    />
                    <span>Изискай 2-ро одобрение от ОКД / РП</span>
                  </label>
                </div>
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy}
                    onClick={async () => {
                      const res = await runMutation(
                        (eng, ctx) =>
                          eng.stornoMovement(ctx, {
                            movementId: stornoMoveId,
                            reason: stornoReason,
                            requireTwoPersonApproval: requireTwoPersonStorno,
                          }),
                        requireTwoPersonStorno
                          ? 'Заявката за сторно е подадена и чака второ одобрение.'
                          : 'Сторно операцията е изпълнена успешно.'
                      );
                      if (res) setStornoMoveId(null);
                    }}
                  >
                    Потвърди Сторно
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // TRANSFERS & RETURNS VIEW
  if (subTab === 'ramp_transfers' || subTab === 'ramp_returns' || subTab === 'ramp_open_rolls') {
    if (transferWorkspaceOpen) {
      return (
        <ErpDocumentWorkspace
          kind="transfer"
          initialTransferSubMode={transferWorkspaceMode}
          onBack={() => setTransferWorkspaceOpen(false)}
        />
      );
    }

    const transferMoves = state.stockMovements.filter(
      (m) =>
        (m.type === 'transfer_in' ||
          m.type === 'transfer_out' ||
          m.type === 'return_buffer' ||
          m.type === 'return_supplier') &&
        matchesErpScope(selectedSiteId, m.siteId, m.warehouseId)
    );
    const filteredMoves = transferMoves.filter((m) => {
      if (transferFilter === 'transfers' && m.type !== 'transfer_in' && m.type !== 'transfer_out')
        return false;
      if (transferFilter === 'buffer' && m.type !== 'return_buffer') return false;
      if (transferFilter === 'supplier' && m.type !== 'return_supplier') return false;
      if (!q) return true;
      const mat = state.materials.find((x) => x.id === m.materialId);
      return (
        m.reason.toLowerCase().includes(q) ||
        (mat && (mat.name.toLowerCase().includes(q) || mat.code.toLowerCase().includes(q)))
      );
    });

    const multiLineTransferDocs = state.deliveries.filter(
      (d) =>
        (d.kind === 'internal_transfer' || d.kind === 'supplier_return') &&
        matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
    );

    const openRollsCount = state.materials.filter(
      (m) => !m.archived && (m.isRollOrPallet || m.unit === 'м')
    ).length;

    return (
      <div>
        {storekeeperBackBar}
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${transferFilter === 'all' ? 'active' : ''}`}
            onClick={() => setTransferFilter('all')}
          >
            <div className="kpi-top">
              <span>Общо трансфери и връщания</span>
              <span className="badge blue">Регистър</span>
            </div>
            <div className="kpi-val">{transferMoves.length}</div>
            <div className="kpi-sub">Между ЦС, обекти, буфер и доставчици</div>
          </div>
          <div
            className={`kpi-card clickable ${transferFilter === 'transfers' ? 'active' : ''}`}
            onClick={() => setTransferFilter('transfers')}
          >
            <div className="kpi-top">
              <span>Вътрешни трансфери</span>
              <span className="badge slate">ЦС ↔ Обект</span>
            </div>
            <div className="kpi-val">
              {transferMoves.filter((m) => m.type === 'transfer_in' || m.type === 'transfer_out').length}
            </div>
            <div className="kpi-sub">Движение между складови бази</div>
          </div>
          <div
            className={`kpi-card clickable ${transferFilter === 'buffer' ? 'active' : ''}`}
            onClick={() => setTransferFilter('buffer')}
          >
            <div className="kpi-top">
              <span>Върнати остатъци и макари</span>
              <span className="badge green">Буфер</span>
            </div>
            <div className="kpi-val">{openRollsCount}</div>
            <div className="kpi-sub">Отворени ролки и Свободен буфер</div>
          </div>
          <div
            className={`kpi-card clickable ${transferFilter === 'supplier' ? 'active' : ''}`}
            onClick={() => setTransferFilter('supplier')}
          >
            <div className="kpi-top">
              <span>Връщане към доставчик и амбалаж</span>
              <span className="badge amber">Депозит</span>
            </div>
            <div className="kpi-val">
              {
                state.deliveries.filter(
                  (d) => d.kind === 'supplier_return' || d.kind === 'packaging_deposit'
                ).length
              }
            </div>
            <div className="kpi-sub">Палета с депозит и контейнери</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${transferFilter === 'all' ? 'active' : ''}`}
                onClick={() => setTransferFilter('all')}
              >
                Всички
              </button>
              <button
                type="button"
                className={`filter-pill ${transferFilter === 'transfers' ? 'active' : ''}`}
                onClick={() => setTransferFilter('transfers')}
              >
                Трансфери
              </button>
              <button
                type="button"
                className={`filter-pill ${transferFilter === 'buffer' ? 'active' : ''}`}
                onClick={() => setTransferFilter('buffer')}
              >
                Остатъци към Буфер
              </button>
              <button
                type="button"
                className={`filter-pill ${transferFilter === 'supplier' ? 'active' : ''}`}
                onClick={() => setTransferFilter('supplier')}
              >
                Към доставчик
              </button>
            </div>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="Търси артикул, склад, причина..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {can('transfer_material', 1) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setTransferWorkspaceMode(
                      transferFilter === 'buffer'
                        ? 'return_buffer'
                        : transferFilter === 'supplier'
                          ? 'return_supplier'
                          : 'internal_transfer'
                    );
                    setTransferWorkspaceOpen(true);
                  }}
                >
                  + Нов трансфер / връщане
                </button>
              )}
            </div>
          </div>
          {(() => {
            const pendingTwoStep = state.deliveries.filter(
              (d) =>
                d.kind === 'internal_transfer' &&
                d.status === 'in_transit' &&
                matchesErpScope(selectedSiteId, d.siteId, d.toWarehouseId)
            );
            if (pendingTwoStep.length === 0) return null;
            return (
              <div
                style={{
                  margin: '0 16px 12px',
                  padding: '10px 14px',
                  background: '#fffbeb',
                  border: '1px solid #fcd34d',
                  borderRadius: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 700, color: '#92400e' }}>
                  Чакащи 2-етапни трансфери на път (задължително приемане на получаващия обект): {pendingTwoStep.length}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {pendingTwoStep.map((tr) => {
                    const mat = state.materials.find((m) => m.id === tr.materialId);
                    const wh = state.warehouses.find((w) => w.id === tr.toWarehouseId);
                    const linesCount = tr.items?.length || 1;
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setConfirmTransferId(tr.id);
                          setConfirmTransferForm({
                            qtyReceived: String(tr.qtyExpected || tr.qtyReceived || 1),
                            targetBuilding: 'Корпус А · Кота +6.00',
                            targetBrigadeId: state.brigades[0]?.id || '',
                            note: `Получено в ${wh?.name || tr.toWarehouseId}`,
                          });
                        }}
                      >
                        Потвърди {tr.code}:{' '}
                        {linesCount > 1
                          ? `${linesCount} позиции`
                          : `${mat?.name || tr.materialId} (${tr.qtyExpected} ${fmtUnitBg(mat?.unit)})`}{' '}
                        → {wh?.name || tr.toWarehouseId}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {multiLineTransferDocs.length > 0 && (
            <div style={{ padding: '0 16px 12px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#475569' }}>Документи за трансфер:</span>
              {multiLineTransferDocs.slice(0, 8).map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDrawer({ kind: 'delivery', id: doc.id })}
                >
                  {doc.code} · {doc.items?.length || 1} поз. · {fmtStatusBg(doc.status)}
                </button>
              ))}
            </div>
          )}

          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Дата</th>
                  <th>Вид операция</th>
                  <th>Артикул</th>
                  <th>Склад / Направление</th>
                  <th>Количество</th>
                  <th>Салдо след</th>
                  <th>Причина / Изпълнител</th>
                </tr>
              </thead>
              <tbody>
                {filteredMoves.map((mv) => {
                  const mat = state.materials.find((m) => m.id === mv.materialId);
                  return (
                    <tr
                      key={mv.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'movement', id: mv.id })}
                    >
                      <td style={{ fontSize: 12 }}>{mv.createdAt.slice(0, 16).replace('T', ' ')}</td>
                      <td>
                        <span className="badge blue">{fmtMovementTypeBg(mv.type)}</span>
                      </td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{mat?.name || mv.materialId}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>Код: {mat?.code}</div>
                      </td>
                      <td>
                        {state.warehouses.find((w) => w.id === mv.warehouseId)?.name || mv.warehouseId}
                        {mv.targetWarehouseId
                          ? ` → ${state.warehouses.find((w) => w.id === mv.targetWarehouseId)?.name || mv.targetWarehouseId}`
                          : ''}
                      </td>
                      <td style={{ fontWeight: 700 }}>
                        {mv.qtyDelta >= 0 ? `+${mv.qtyDelta}` : mv.qtyDelta} {fmtUnitBg(mv.unit)}
                      </td>
                      <td>
                        {mv.balanceAfter} {fmtUnitBg(mv.unit)}
                      </td>
                      <td>
                        <div>{mv.reason}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>{mv.actorName}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* MODAL: Confirm 2-Step Internal Transfer Receipt */}
        {confirmTransferId && (
          <div className="modal-backdrop" onClick={() => setConfirmTransferId(null)}>
            <div
              className="modal-card"
              style={{ maxWidth: 480 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  Потвърждение на 2-етапен трансфер
                </h3>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setConfirmTransferId(null)}
                >
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Реално получено к-во *</label>
                    <input
                      className="input"
                      type="number"
                      step="0.01"
                      value={confirmTransferForm.qtyReceived}
                      onChange={(e) =>
                        setConfirmTransferForm({
                          ...confirmTransferForm,
                          qtyReceived: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Сграда / Етаж *</label>
                    <input
                      className="input"
                      value={confirmTransferForm.targetBuilding}
                      onChange={(e) =>
                        setConfirmTransferForm({
                          ...confirmTransferForm,
                          targetBuilding: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Приемаща бригада</label>
                    <ErpCombobox
                      className="select"
                      value={confirmTransferForm.targetBrigadeId}
                      onChange={(e) =>
                        setConfirmTransferForm({
                          ...confirmTransferForm,
                          targetBrigadeId: e.target.value,
                        })
                      }
                    >
                      <option value="">В обектов склад (без директно влагане)</option>
                      {state.brigades.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.chipId})
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Бележка при получаване</label>
                    <input
                      className="input"
                      value={confirmTransferForm.note}
                      onChange={(e) =>
                        setConfirmTransferForm({ ...confirmTransferForm, note: e.target.value })
                      }
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.confirmInternalTransfer(ctx, {
                              deliveryId: confirmTransferId,
                              qtyReceived: Number(confirmTransferForm.qtyReceived || 0),
                              targetBuilding: confirmTransferForm.targetBuilding,
                              targetBrigadeId: confirmTransferForm.targetBrigadeId || undefined,
                              note: confirmTransferForm.note || undefined,
                            }),
                          'Трансферът е приет и наличността на обекта е актуализирана.'
                        );
                        if (res) setConfirmTransferId(null);
                      }}
                    >
                      Потвърди приемане (Стъпка 2)
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // DEFAULT: RAMP_ISSUES (ИЗПИСВАНЕ КЪМ БРИГАДА - РАЗХОД)
  const issueMoves = state.stockMovements.filter((m) => {
    if (m.type !== 'issue') return false;
    if (!matchesErpScope(selectedSiteId, m.siteId, m.warehouseId)) return false;
    if (issueFilter === 'override' && !m.negativeOverride) return false;
    if (!q) return true;
    const mat = state.materials.find((x) => x.id === m.materialId);
    const br = state.brigades.find((b) => b.id === m.brigadeId);
    return (
      m.reason.toLowerCase().includes(q) ||
      (mat && (mat.name.toLowerCase().includes(q) || mat.code.toLowerCase().includes(q))) ||
      (br && br.name.toLowerCase().includes(q))
    );
  });

  const totalIssuedEur = issueMoves.reduce((s, m) => s + m.totalCostEur, 0);
  const overrideCount = issueMoves.filter((m) => m.negativeOverride).length;

  if (issueWorkspaceOpen) {
    return (
      <ErpDocumentWorkspace
        kind="issue"
        onBack={() => setIssueWorkspaceOpen(false)}
      />
    );
  }

  return (
    <div>
      {storekeeperBackBar}
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${issueFilter === 'all' ? 'active' : ''}`}
          onClick={() => setIssueFilter('all')}
        >
          <div className="kpi-top">
            <span>Изписвания към бригади</span>
            <span className="badge blue">Разход</span>
          </div>
          <div className="kpi-val">{issueMoves.length}</div>
          <div className="kpi-sub">Потвърдени с NFC / RFID чип</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span>Активни бригади на терен</span>
            <span className="badge green">Чипове</span>
          </div>
          <div className="kpi-val">
            {state.brigades.filter((b) => matchesErpScope(selectedSiteId, b.siteId)).length}
          </div>
          <div className="kpi-sub">Упълномощени за получаване</div>
        </div>
        <div
          className={`kpi-card clickable ${issueFilter === 'override' ? 'active' : ''}`}
          onClick={() => setIssueFilter(issueFilter === 'override' ? 'all' : 'override')}
        >
          <div className="kpi-top">
            <span>Изключения / Разрешение ОКД</span>
            <span className={`badge ${overrideCount > 0 ? 'amber' : 'green'}`}>КСС / Салдо</span>
          </div>
          <div className="kpi-val">{overrideCount}</div>
          <div className="kpi-sub">Издадени с разрешение на ОКД</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span>Изписана себестойност</span>
            <span className="badge slate">КСС разход</span>
          </div>
          <div className="kpi-val">{fmtScopedEur(totalIssuedEur, canSeePrices)}</div>
          <div className="kpi-sub">Разпределена по обекти и КСС</div>
        </div>
      </div>

      {/* IndexedDB Field Offline Queue Bar (Supports Issue, Delivery with Photo, Claim with Photo) */}
      <div
        style={{
          marginBottom: 12,
          padding: '10px 14px',
          borderRadius: 10,
          background: offlineMode ? '#fff7ed' : '#f8fafc',
          border: `1px solid ${offlineMode ? '#fdba74' : '#e2e8f0'}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={offlineMode}
                onChange={(e) => setOfflineMode(e.target.checked)}
              />
              <span>Офлайн режим (терен · IndexedDB опашка за изписване, доставки и рекламации със снимки)</span>
            </label>
            <span className={`badge ${offlineQueue.length > 0 ? 'amber' : 'slate'}`}>
              Чакащи операции: {offlineQueue.filter((i) => i.status === 'pending').length}
            </span>
            {offlineQueue.some((i) => i.status === 'failed') && (
              <span className="badge red">
                Неуспешни: {offlineQueue.filter((i) => i.status === 'failed').length}
              </span>
            )}
          </div>
          {offlineQueue.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={async () => {
                const res = await syncOfflineQueue(offlineStore, (item) =>
                  executeOfflineOperation(engine, actorCtx, item)
                );
                await refreshOfflineQueueState();
                // Trigger context snapshot refresh
                await runMutation(async () => true);
                const counts = await countOfflineQueue(offlineStore);
                showToast(
                  `Синхронизирани: ${res.synced} · Неуспешни: ${res.failed} (остават чакащи: ${counts.pending + counts.failed}).`,
                  res.failed === 0 ? 'ok' : 'warn'
                );
              }}
            >
              Синхронизирай опашката ({offlineQueue.length})
            </button>
          )}
        </div>

        {offlineMode && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              background: '#ffffff',
              border: '1px solid #fed7aa',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 8,
              alignItems: 'end',
            }}
          >
            <div>
              <label className="form-label">Офлайн операция</label>
              <ErpCombobox
                value={offlineQuickKind}
                onChange={(e) =>
                  setOfflineQuickKind(e.target.value as 'issue' | 'delivery' | 'claim')
                }
              >
                <option value="issue">Изписване към бригада</option>
                <option value="delivery">Доставка на рампа със снимка</option>
                <option value="claim">Рекламация / брак със снимка</option>
              </ErpCombobox>
            </div>
            <div>
              <label className="form-label">Артикул</label>
              <ErpCombobox
                value={offlineQuickMatId}
                onChange={(e) => setOfflineQuickMatId(e.target.value)}
              >
                {state.materials
                  .filter((m) => !m.archived)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code} · {m.name}
                    </option>
                  ))}
              </ErpCombobox>
            </div>
            {offlineQuickKind === 'issue' && (
              <div>
                <label className="form-label">Бригада</label>
                <ErpCombobox
                  value={offlineQuickBrigadeId}
                  onChange={(e) => setOfflineQuickBrigadeId(e.target.value)}
                >
                  {state.brigades.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.chipId})
                    </option>
                  ))}
                </ErpCombobox>
              </div>
            )}
            <div>
              <label className="form-label">К-во / палета</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                className="input"
                value={offlineQuickQty}
                onChange={(e) => setOfflineQuickQty(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">Основание / бележка</label>
              <input
                className="input"
                value={offlineQuickReason}
                onChange={(e) => setOfflineQuickReason(e.target.value)}
              />
            </div>
            {offlineQuickKind !== 'issue' && (
              <div>
                <label className="form-label">Снимка (локално в IndexedDB)</label>
                <label className="btn btn-sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span>
                    {offlineQuickPhotos.length > 0
                      ? `${offlineQuickPhotos.length} снимка(и)`
                      : 'Прикачи снимка'}
                  </span>
                  <input
                    type="file"
                    accept={ACCEPT_ALL_BUSINESS_DOCS}
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const dataUrl = await compressImageFileToDataUrl(f, 1100, 0.72);
                      setOfflineQuickPhotos([
                        {
                          name: f.name,
                          dataUrl,
                          mimeType: f.type || 'image/jpeg',
                          sizeBytes: dataUrl.length,
                        },
                      ]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            )}
            <div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  const targetSite =
                    state.sites.find((s) => s.id === defaultSite) || state.sites[0];
                  const targetWh = targetSite?.warehouseId || 'WH-AV01';
                  const qtyNum = Math.max(0.5, Number(offlineQuickQty || 1));
                  const fallbackPhoto =
                    offlineQuickKind !== 'issue'
                      ? offlineQuickPhotos.length > 0
                        ? offlineQuickPhotos.map((p) => ({ fileName: p.name, dataUrl: p.dataUrl }))
                        : [
                            {
                              fileName: 'offline-evidence.jpg',
                              dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
                            },
                          ]
                      : undefined;
                  await enqueueOfflineOperation(offlineStore, {
                    kind: offlineQuickKind,
                    payload:
                      offlineQuickKind === 'issue'
                        ? {
                            siteId: targetSite?.id || 'SITE-AV01',
                            warehouseId: targetWh,
                            brigadeId: offlineQuickBrigadeId,
                            materialId: offlineQuickMatId,
                            quantity: qtyNum,
                            reason: offlineQuickReason,
                          }
                        : offlineQuickKind === 'delivery'
                          ? {
                              siteId: targetSite?.id || 'SITE-AV01',
                              toWarehouseId: targetWh,
                              materialId: offlineQuickMatId,
                              qtyExpected: qtyNum,
                              qtyReceived: qtyNum,
                              hasDamage: false,
                            }
                          : {
                              kind: 'supplier_claim',
                              siteId: targetSite?.id || 'SITE-AV01',
                              warehouseId: targetWh,
                              materialId: offlineQuickMatId,
                              damagedQty: qtyNum,
                              amountEur: qtyNum * 15,
                              reason: offlineQuickReason,
                            },
                    attachments: fallbackPhoto,
                  });
                  setOfflineQuickPhotos([]);
                  await refreshOfflineQueueState();
                  showToast('Операцията е добавена в локалната IndexedDB офлайн опашка.', 'ok');
                }}
              >
                + Запиши офлайн в IndexedDB
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Изписване към бригада и обекти (Разход с NFC чип)</h2>
          <div className="toolbar">
            <input
              className="input"
              style={{ width: 220 }}
              placeholder="Търси материал, бригада, причина..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {can('issue_material', 1) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setIssueWorkspaceOpen(true)}
              >
                + Ново изписване
              </button>
            )}
          </div>
        </div>
        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Дата / Час</th>
                <th>Артикул</th>
                <th>Бригада (NFC Чип)</th>
                <th>Обект / Склад</th>
                <th>Изписано к-во</th>
                <th>Стойност (€)</th>
                <th>Основание</th>
              </tr>
            </thead>
            <tbody>
              {issueMoves.map((mv) => {
                const mat = state.materials.find((m) => m.id === mv.materialId);
                const br = state.brigades.find((b) => b.id === mv.brigadeId);
                const site = state.sites.find((s) => s.id === mv.siteId);
                return (
                  <tr
                    key={mv.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'movement', id: mv.id })}
                  >
                    <td style={{ fontSize: 12 }}>{mv.createdAt.slice(0, 16).replace('T', ' ')}</td>
                    <td>
                      <div style={{ fontWeight: 700 }}>{mat?.name || mv.materialId}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>Код: {mat?.code}</div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{br?.name || mv.brigadeId || '-'}</div>
                      {br && (
                        <div style={{ fontSize: 11, color: '#64748b' }}>Чип: {br.chipId}</div>
                      )}
                    </td>
                    <td>
                      <div>{site?.name || mv.siteId}</div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        {state.warehouses.find((w) => w.id === mv.warehouseId)?.name || mv.warehouseId}
                      </div>
                    </td>
                    <td style={{ fontWeight: 700, color: '#dc2626' }}>
                      {mv.qtyDelta} {fmtUnitBg(mv.unit)}
                    </td>
                    <td style={{ fontWeight: 600 }}>{fmtScopedEur(mv.totalCostEur, canSeePrices)}</td>
                    <td>{mv.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. PROCUREMENT MODULE VIEW (ЗАЯВКИ, ПОРЪЧКИ, ДОГОВОРИ & ОФЕРТИ, БАНКА)
 * ========================================================================== */

export function ProcurementModuleView({ subTab = 'proc_requests' }: { subTab?: string }) {
  const {
    state,
    selectedSiteId,
    setSelectedSiteId,
    can,
    canSeePrices,
    lockedSiteId,
    effectiveRole,
    effectiveUser,
    pendingRequestPrefill,
    clearPendingRequestPrefill,
    busy,
    setDrawer,
    openDocumentEditor,
    runMutation,
    showToast,
  } = useErp();

  const [bankBatchModalOpen, setBankBatchModalOpen] = useState(false);
  const [agingBucket, setAgingBucket] = useState<PayablesAgingBucketKey | null>(null);
  const [showRawBankText, setShowRawBankText] = useState(false);
  const [bankDropActive, setBankDropActive] = useState(false);
  const [bankFileName, setBankFileName] = useState('unicredit_statement_2026_11_23.csv');
  const [bankCsvText, setBankCsvText] = useState(
    'Дата;Банкова референция;Контрагент;IBAN;Основание;Сума EUR\n' +
      '2026-11-23;FT2632700101;Метал Инвест АД;BG18UNCR70001522114488;Плащане по фактура Ф-2026-1184 с вкл. ДДС;8971.20\n' +
      '2026-11-23;FT2632700102;Бетон Груп ЕООД;BG44STSA93000011882244;Плащане по фактура Ф-2026-1172;11558.40'
  );
  const activeDeputiesForMe = state.users.filter(
    (u) => u.deputyUserId === effectiveUser?.id && u.deputyValidUntil
  );
  const myGroups = effectiveUser?.productGroups || [];
  const todayIso = new Date().toISOString().slice(0, 10);
  const [groupFilterOnly, setGroupFilterOnly] = useState(false);

  const buyerScopeBanner =
    myGroups.length > 0 ||
    Boolean(effectiveUser?.deputyName) ||
    activeDeputiesForMe.length > 0 ? (
      <div
        style={{
          marginBottom: 12,
          padding: '10px 14px',
          borderRadius: 10,
          background: '#eff6ff',
          border: '1px solid #bfdbfe',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          fontSize: 12.5,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {myGroups.length > 0 && (
            <span className="badge blue">
              Стокови групи ({effectiveUser?.name}): {myGroups.join(', ')}
            </span>
          )}
          {effectiveUser?.deputyName && (
            <span className="badge amber">
              Заместване: {effectiveUser.deputyName} до {effectiveUser.deputyValidUntil || '-'}
            </span>
          )}
          {activeDeputiesForMe.length > 0 && (
            <span className="badge green">
              Активен заместник на: {activeDeputiesForMe.map((u) => u.name).join(', ')}
            </span>
          )}
        </div>
        {myGroups.length > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={groupFilterOnly}
              onChange={(e) => setGroupFilterOnly(e.target.checked)}
            />
            <span>Само моите стокови групи</span>
          </label>
        )}
      </div>
    ) : null;

  const defaultSite = defaultSiteIdForScope(selectedSiteId, state.sites);
  const [search, setSearch] = useState('');
  const [reqKpiFilter, setReqKpiFilter] = useState<'all' | 'new' | 'ordered' | 'delivered'>('all');
  // Two-way synchronized with top blue bar site selector
  const reqSiteFilter = selectedSiteId === 'WH-CS' ? 'all' : selectedSiteId;
  const setReqSiteFilter = (nextSite: string) => setSelectedSiteId(nextSite);
  const [reqMaterialFilter, setReqMaterialFilter] = useState<string>('all');
  const [reqStatusFilter, setReqStatusFilter] = useState<string>('all');
  const [reqDateFrom, setReqDateFrom] = useState<string>('');
  const [reqDateTo, setReqDateTo] = useState<string>('');
  const [includeArchivedReqs, setIncludeArchivedReqs] = useState<boolean>(false);
  const [selectedReqIds, setSelectedReqIds] = useState<string[]>([]);
  const [ordKpiFilter, setOrdKpiFilter] = useState<'all' | 'sent' | 'partial' | 'delivered'>('all');
  const [contractView, setContractView] = useState<'contracts' | 'offers'>(
    subTab === 'proc_tenders' ? 'offers' : 'contracts'
  );
  const [contractKindFilter, setContractKindFilter] = useState<
    'all' | 'supplier_framework' | 'subcontractor_act19' | 'vip_annex'
  >(subTab === 'proc_frameworks' ? 'supplier_framework' : 'all');
  const [bankFilter, setBankFilter] = useState<'all' | 'urgent' | 'blocked' | 'paid'>('all');
  const [unlockInvoiceId, setUnlockInvoiceId] = useState<string | null>(null);
  const [unlockComment, setUnlockComment] = useState<string>('');
  const [unlockApprovalStatus, setUnlockApprovalStatus] = useState<'approved' | 'urgent_approved'>('approved');

  // Full-page multi-line document workspaces (Phase 3)
  const [reqWorkspaceOpen, setReqWorkspaceOpen] = useState(false);
  const [orderWorkspaceOpen, setOrderWorkspaceOpen] = useState(false);
  const [orderForm, setOrderForm] = useState({
    supplierId: state.suppliers[0]?.id || 'SUP-01',
    siteId: defaultSite,
    materialId: state.materials[0]?.id || 'MAT-01',
    quantity: '20',
    unitPriceEur: '',
    offerId: '',
    contractId: '',
    cashPurchase: false,
  });

  const [offerContractWorkspaceOpen, setOfferContractWorkspaceOpen] = useState(false);
  const [offerContractInitialMode, setOfferContractInitialMode] = useState<'contract' | 'offer'>('contract');

  const [payInvoiceId, setPayInvoiceId] = useState<string | null>(null);
  const [payForm, setPayForm] = useState(() => ({
    bankRef: `SEPA-2026-${String(state.bankBatches.length + 101).padStart(4, '0')}`,
    paidAmountEur: '',
  }));

  const q = search.trim().toLowerCase();

  // SUBTAB: ORDERS (ПОРЪЧКИ ЗА ДОСТАВКА)
  if (subTab === 'proc_orders') {
    const orders = state.orders.filter((o) => {
      if (o.archived) return false;
      if (selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS') {
        const matchSite = o.siteId === selectedSiteId || o.siteIds?.includes(selectedSiteId);
        if (!matchSite) return false;
      }
      if (groupFilterOnly && myGroups.length > 0) {
        const hasMyGroup = o.items.some((it) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          return mat ? myGroups.includes(mat.category) : false;
        });
        if (!hasMyGroup) return false;
      }
      if (ordKpiFilter === 'sent' && o.status !== 'sent' && o.status !== 'draft') return false;
      if (ordKpiFilter === 'partial' && o.status !== 'partially_delivered') return false;
      if (ordKpiFilter === 'delivered' && o.status !== 'delivered' && o.status !== 'matched')
        return false;
      if (!q) return true;
      const sup = state.suppliers.find((s) => s.id === o.supplierId);
      return (
        o.code.toLowerCase().includes(q) ||
        (sup && sup.name.toLowerCase().includes(q)) ||
        o.items.some((it) => it.materialName.toLowerCase().includes(q))
      );
    });

    if (orderWorkspaceOpen) {
      return (
        <ErpDocumentWorkspace
          kind="order"
          initialRequestIds={selectedReqIds}
          onBack={() => setOrderWorkspaceOpen(false)}
        />
      );
    }

    const activeOrders = state.orders.filter((o) => !o.archived);
    return (
      <div>
        {buyerScopeBanner}
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${ordKpiFilter === 'all' ? 'active' : ''}`}
            onClick={() => setOrdKpiFilter('all')}
          >
            <div className="kpi-top">
              <span>Всички поръчки</span>
              <span className="badge blue">Регистър</span>
            </div>
            <div className="kpi-val">{activeOrders.length}</div>
            <div className="kpi-sub">Електронни заявки към доставчици</div>
          </div>
          <div
            className={`kpi-card clickable ${ordKpiFilter === 'sent' ? 'active' : ''}`}
            onClick={() => setOrdKpiFilter('sent')}
          >
            <div className="kpi-top">
              <span>Изпратени / В път</span>
              <span className="badge amber">Очаквани</span>
            </div>
            <div className="kpi-val">
              {activeOrders.filter((o) => o.status === 'sent' || o.status === 'draft').length}
            </div>
            <div className="kpi-sub">Чакащи доставка на рампа</div>
          </div>
          <div
            className={`kpi-card clickable ${ordKpiFilter === 'partial' ? 'active' : ''}`}
            onClick={() => setOrdKpiFilter('partial')}
          >
            <div className="kpi-top">
              <span>Частично доставени</span>
              <span className="badge slate">Отворени</span>
            </div>
            <div className="kpi-val">
              {activeOrders.filter((o) => o.status === 'partially_delivered').length}
            </div>
            <div className="kpi-sub">Остатък за доставка</div>
          </div>
          <div
            className={`kpi-card clickable ${ordKpiFilter === 'delivered' ? 'active' : ''}`}
            onClick={() => setOrdKpiFilter('delivered')}
          >
            <div className="kpi-top">
              <span>Доставени / Приключени</span>
              <span className="badge green">Тройна сверка</span>
            </div>
            <div className="kpi-val">
              {
                activeOrders.filter((o) => o.status === 'delivered' || o.status === 'matched')
                  .length
              }
            </div>
            <div className="kpi-sub">Свързани със стокова разписка</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Поръчки за доставка към доставчици</h2>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="Търси ПОР №, доставчик, материал..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {can('create_order', 3) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setOrderWorkspaceOpen(true)}
                >
                  + Нова поръчка
                </button>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Поръчка №</th>
                  <th>Доставчик</th>
                  <th>Обект</th>
                  <th>Позиции (Артикули & Изпълнение)</th>
                  <th>Стойност (€)</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const sup = state.suppliers.find((s) => s.id === o.supplierId);
                  const site = state.sites.find((s) => s.id === o.siteId);
                  return (
                    <tr
                      key={o.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'order', id: o.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700 }}>
                          {o.code} <OriginBadge origin={o.recordOrigin} />
                        </div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>
                          {o.createdAt.slice(0, 10)} · {o.buyerName}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{sup?.name || o.supplierId}</td>
                      <td>{site?.name || o.siteId}</td>
                      <td>
                        {o.items.map((it, idx) => (
                          <div key={idx} style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{it.materialName}</strong>
                            <span>- {it.qtyDelivered}/{it.qtyOrdered}</span>
                            <span className="uom-pill" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              {fmtUnitBg(it.unit)}
                            </span>
                          </div>
                        ))}
                      </td>
                      <td style={{ fontWeight: 700 }}>{fmtScopedEur(o.totalAmountEur, canSeePrices)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            className={`badge ${
                              o.status === 'matched' || o.status === 'delivered'
                                ? 'green'
                                : o.status === 'partially_delivered'
                                  ? 'blue'
                                  : 'amber'
                            }`}
                          >
                            {fmtStatusBg(o.status, 'order')}
                          </span>
                          {can('create_order', 3) && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openDocumentEditor('order', o.id)}
                            >
                              Редакция
                            </button>
                          )}
                          {o.status === 'draft' && can('create_order', 3) && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={busy}
                              title="Потвърждава черновата, изпраща я към доставчика и начислява поетия ангажимент по обекта и КСС"
                              onClick={() => {
                                void runMutation(
                                  (eng, ctx) => eng.confirmOrder(ctx, o.id),
                                  `Поръчка ${o.code} е потвърдена и изпратена към доставчика.`
                                );
                              }}
                            >
                              Потвърди
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {orders.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: '#475569' }}>
                      <div>Няма намерени поръчки за избрания обхват.</div>
                      {selectedSiteId !== 'all' && activeOrders.length > 0 && !lockedSiteId && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          style={{ marginTop: 8 }}
                          onClick={() => setSelectedSiteId('all')}
                        >
                          Покажи всички обекти ({activeOrders.length})
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // SUBTAB: CONTRACTS, FRAMEWORK CONTRACTS & OFFERS (ДОГОВОРИ, РАМКОВИ ДОГОВОРИ И ОФЕРТИ)
  if (
    subTab === 'proc_contracts' ||
    subTab === 'proc_tenders' ||
    subTab === 'proc_frameworks'
  ) {
    if (offerContractWorkspaceOpen) {
      return (
        <ErpOfferContractWorkspace
          initialMode={offerContractInitialMode}
          onBack={() => setOfferContractWorkspaceOpen(false)}
        />
      );
    }

    const activeContracts = state.contracts.filter((c) => !c.archived);
    const filteredContracts = activeContracts.filter((c) => {
      if (contractKindFilter !== 'all' && c.kind !== contractKindFilter) return false;
      if (selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS' && c.siteId !== selectedSiteId)
        return false;
      if (!q) return true;
      return (
        c.code.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        c.partnerName.toLowerCase().includes(q)
      );
    });
    const activeOffers = state.offers.filter(
      (o) =>
        !o.archived &&
        (!q ||
          o.code.toLowerCase().includes(q) ||
          (state.materials.find((m) => m.id === o.materialId)?.name || '')
            .toLowerCase()
            .includes(q))
    );

    return (
      <div>
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${contractView === 'contracts' && contractKindFilter === 'supplier_framework' ? 'active' : ''}`}
            onClick={() => {
              setContractView('contracts');
              setContractKindFilter(
                contractKindFilter === 'supplier_framework' ? 'all' : 'supplier_framework'
              );
            }}
          >
            <div className="kpi-top">
              <span>Рамкови договори (Доставчици)</span>
              <span className="badge blue">Контрол</span>
            </div>
            <div className="kpi-val">
              {activeContracts.filter((c) => c.kind === 'supplier_framework').length}
            </div>
            <div className="kpi-sub">Фиксирани годишни цени и бонуси</div>
          </div>
          <div
            className={`kpi-card clickable ${contractView === 'contracts' && contractKindFilter === 'subcontractor_act19' ? 'active' : ''}`}
            onClick={() => {
              setContractView('contracts');
              setContractKindFilter(
                contractKindFilter === 'subcontractor_act19' ? 'all' : 'subcontractor_act19'
              );
            }}
          >
            <div className="kpi-top">
              <span>Договори Подизпълнители (Акт 19)</span>
              <span className="badge amber">Контрол</span>
            </div>
            <div className="kpi-val">
              {activeContracts.filter((c) => c.kind === 'subcontractor_act19').length}
            </div>
            <div className="kpi-sub">Аванси, удръжки и ЗУТ протоколи</div>
          </div>
          <div
            className={`kpi-card clickable ${contractView === 'contracts' && contractKindFilter === 'vip_annex' ? 'active' : ''}`}
            onClick={() => {
              setContractView('contracts');
              setContractKindFilter(contractKindFilter === 'vip_annex' ? 'all' : 'vip_annex');
            }}
          >
            <div className="kpi-top">
              <span>Клиентски анекси (VIP)</span>
              <span className="badge slate">Контрол</span>
            </div>
            <div className="kpi-val">
              {activeContracts.filter((c) => c.kind === 'vip_annex').length}
            </div>
            <div className="kpi-sub">Промени по частни имоти</div>
          </div>
          <div
            className={`kpi-card clickable ${contractView === 'offers' ? 'active' : ''}`}
            onClick={() => setContractView('offers')}
          >
            <div className="kpi-top">
              <span>Офертен трезор & Закрити оферти</span>
              <span className="badge green">Контрол</span>
            </div>
            <div className="kpi-val">{state.offers.filter((o) => !o.archived).length}</div>
            <div className="kpi-sub">Исторически и тръжни цени</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${contractView === 'contracts' ? 'active' : ''}`}
                onClick={() => {
                  setContractView('contracts');
                  setContractKindFilter('all');
                }}
              >
                Договори ({filteredContracts.length})
              </button>
              <button
                type="button"
                className={`filter-pill ${contractView === 'offers' ? 'active' : ''}`}
                onClick={() => setContractView('offers')}
              >
                Офертен трезор ({activeOffers.length})
              </button>
            </div>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="Търси договор, партньор, оферта..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {can('create_contract', 8) && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setOfferContractInitialMode(contractView === 'offers' ? 'offer' : 'contract');
                      setOfferContractWorkspaceOpen(true);
                    }}
                  >
                    {contractView === 'offers' ? '+ Нова оферта (AI / Многоредова)' : '+ Нов договор'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setOfferContractInitialMode(contractView === 'offers' ? 'contract' : 'offer');
                      setOfferContractWorkspaceOpen(true);
                    }}
                  >
                    {contractView === 'offers' ? '+ Нов договор' : '+ Нова оферта'}
                  </button>
                </>
              )}
            </div>
          </div>

          {contractView === 'contracts' ? (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Договор № / Заглавие</th>
                    <th>Партньор</th>
                    <th>Обект</th>
                    <th>Стойност (€)</th>
                    <th>Аванс / Удръжка / Бонус</th>
                    <th>Позиции и сканиран екземпляр</th>
                    <th>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredContracts.map((c) => (
                    <tr
                      key={c.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'contract', id: c.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700 }}>{c.title}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>
                          {c.code} · Валидност: {c.startDate} – {c.endDate}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{c.partnerName}</td>
                      <td>{state.sites.find((s) => s.id === c.siteId)?.name || c.siteId}</td>
                      <td style={{ fontWeight: 700 }}>{fmtScopedEur(c.totalValueEur, canSeePrices)}</td>
                      <td>
                        {c.kind === 'supplier_framework' ? (
                          <span>Ретро-бонус: {c.retroBonusPct ?? 0}%</span>
                        ) : (
                          <span>
                            Аванс: {fmtScopedEur(c.advancePaidEur, canSeePrices)} · {c.retentionPct}% гар.
                          </span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {c.items && c.items.length > 0 ? (
                            <span className="badge blue">{c.items.length} артикула</span>
                          ) : (
                            <span className="badge slate">Общ договор</span>
                          )}
                          {c.signedScanName ? (
                            <span className="badge green">Скан PDF</span>
                          ) : (
                            <span className="badge amber">Без скан</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${c.status === 'active' ? 'green' : 'amber'}`}>
                          {fmtStatusBg(c.status)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Оферта № / Описание</th>
                    <th>Доставчик</th>
                    <th>Позиции / Артикули</th>
                    <th>Стойност / Цена (€)</th>
                    <th>Ценови анализ (Печелим / Губим)</th>
                    <th>Валидност</th>
                    <th>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {activeOffers.map((o) => {
                    const mat = state.materials.find((m) => m.id === o.materialId);
                    const sup = state.suppliers.find((s) => s.id === o.supplierId);
                    const isSealedLocked =
                      Boolean(o.isClosedOffer) &&
                      Boolean(o.openingDeadline) &&
                      o.openingDeadline! > todayIso &&
                      o.status !== 'selected';
                    const lineCount = o.items?.length || 1;
                    const displayAmount =
                      o.totalOfferedEur && o.items && o.items.length > 0
                        ? o.totalOfferedEur
                        : o.unitPriceEur;
                    return (
                      <tr
                        key={o.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'offer', id: o.id })}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{o.code}</div>
                          {o.title && (
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>{o.title}</div>
                          )}
                        </td>
                        <td style={{ fontWeight: 600 }}>{sup?.name || o.supplierId}</td>
                        <td>
                          {lineCount > 1 ? (
                            <span className="badge blue">{lineCount} позиции</span>
                          ) : (
                            <div>
                              <div style={{ fontWeight: 600 }}>{mat?.name || o.materialId}</div>
                              <div style={{ fontSize: 11, color: '#64748b' }}>{mat?.code}</div>
                            </div>
                          )}
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          {isSealedLocked ? (
                            <span className="blind-mask-pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <ErpIcon name="lock" size={12} />
                              <span>Закрита до {o.openingDeadline}</span>
                            </span>
                          ) : (
                            fmtScopedEur(displayAmount, canSeePrices)
                          )}
                        </td>
                        <td>
                          {isSealedLocked ? (
                            <span className="badge slate">Скрит до отваряне</span>
                          ) : o.netSavingsEur !== undefined ? (
                            <span className={`badge ${o.netSavingsEur >= 0 ? 'green' : 'red'}`}>
                              {o.netSavingsEur >= 0 ? 'Икономия +' : 'По-скъпо '}
                              {fmtScopedEur(o.netSavingsEur, canSeePrices)}
                              {o.netSavingsPct !== undefined ? ` (${o.netSavingsPct}%)` : ''}
                            </span>
                          ) : (
                            <span className="badge slate">Единична оферта</span>
                          )}
                        </td>
                        <td>
                          <div>До: {o.validUntil}</div>
                          {o.attachmentName && (
                            <div style={{ fontSize: 11, color: '#15803d' }}>Скан: {o.attachmentName.slice(0, 18)}</div>
                          )}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              o.status === 'selected'
                                ? 'green'
                                : o.status === 'active'
                                  ? 'blue'
                                  : 'slate'
                            }`}
                          >
                            {fmtStatusBg(o.status)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // SUBTAB: BANK & PAYMENTS (ПЛАЩАНИЯ И БАНКА)
  if (subTab === 'proc_bank') {
    const supTerms = new Map(state.suppliers.map((s) => [s.id, s.paymentTermsDays]));
    const allInvs = state.invoices
      .filter((i) => !i.archived)
      .map((i) => normalizeInvoiceVat(i, supTerms.get(i.supplierId) ?? 30));
    const filteredInvs = allInvs.filter((inv) => {
      if (bankFilter === 'urgent' && inv.paymentStatus !== 'urgent') return false;
      if (bankFilter === 'blocked' && inv.paymentStatus !== 'blocked_claim') return false;
      if (bankFilter === 'paid' && inv.paymentStatus !== 'paid_bank') return false;
      if (!q) return true;
      const sup = state.suppliers.find((s) => s.id === inv.supplierId);
      return (
        inv.number.toLowerCase().includes(q) ||
        (sup && sup.name.toLowerCase().includes(q)) ||
        (inv.bankBatchRef || '').toLowerCase().includes(q)
      );
    });
    const unpaidInvs = allInvs.filter((i) => i.paymentStatus !== 'paid_bank');
    const unpaidGrossEur = Number(
      unpaidInvs
        .reduce(
          (s, i) =>
            s +
            (i.paymentStatus === 'partially_paid'
              ? Number(i.remainingAmountEur ?? getInvoiceGrossAmount(i))
              : getInvoiceGrossAmount(i)),
          0
        )
        .toFixed(2)
    );
    const unpaidNetEur = Number(
      unpaidInvs.reduce((s, i) => s + getInvoiceNetAmount(i), 0).toFixed(2)
    );
    const unpaidVatEur = Number(
      unpaidInvs.reduce((s, i) => s + getInvoiceVatAmount(i), 0).toFixed(2)
    );
    const paidInvs = allInvs.filter((i) => i.paymentStatus === 'paid_bank');
    const paidGrossEur = Number(
      paidInvs.reduce((s, i) => s + getInvoiceGrossAmount(i), 0).toFixed(2)
    );
    const urgentCount = allInvs.filter((i) => i.paymentStatus === 'urgent').length;
    const blockedCount = allInvs.filter((i) => i.paymentStatus === 'blocked_claim').length;

    return (
      <div>
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${bankFilter === 'all' ? 'active' : ''}`}
            onClick={() => setBankFilter('all')}
          >
            <div className="kpi-top">
              <span>Неплатени задължения (с ДДС)</span>
              <span className="badge blue">Общо с ДДС</span>
            </div>
            <div className="kpi-val">{fmtScopedEur(unpaidGrossEur, canSeePrices)}</div>
            <div className="kpi-sub">
              {canSeePrices
                ? `ДО ${fmtScopedEur(unpaidNetEur, true)} + ДДС ${fmtScopedEur(unpaidVatEur, true)}`
                : `${unpaidInvs.length} неплатени от ${allInvs.length} фактури`}
            </div>
          </div>
          <div
            className={`kpi-card clickable ${bankFilter === 'urgent' ? 'active' : ''}`}
            onClick={() => setBankFilter('urgent')}
          >
            <div className="kpi-top">
              <span>Спешни за плащане</span>
              <span className={`badge ${urgentCount > 0 ? 'red' : 'green'}`}>Падеж</span>
            </div>
            <div className="kpi-val">{urgentCount}</div>
            <div className="kpi-sub">Одобрени при тройна сверка по ДО</div>
          </div>
          <div
            className={`kpi-card clickable ${bankFilter === 'blocked' ? 'active' : ''}`}
            onClick={() => setBankFilter('blocked')}
          >
            <div className="kpi-top">
              <span>Блокирани от Рекламация</span>
              <span className="badge amber">Задържани</span>
            </div>
            <div className="kpi-val">{blockedCount}</div>
            <div className="kpi-sub">Спрени от ОКД до изясняване</div>
          </div>
          <div
            className={`kpi-card clickable ${bankFilter === 'paid' ? 'active' : ''}`}
            onClick={() => setBankFilter('paid')}
          >
            <div className="kpi-top">
              <span>Платени по банка</span>
              <span className="badge green">SEPA / Потвърдени</span>
            </div>
            <div className="kpi-val">{paidInvs.length}</div>
            <div className="kpi-sub">
              {canSeePrices
                ? `Осчетоводени: ${fmtScopedEur(paidGrossEur, true)} (с ДДС)`
                : 'Равнение с банково извлечение'}
            </div>
          </div>
        </div>

        {canSeePrices &&
          (() => {
            const aging = computePayablesAging({
              invoices: allInvs,
              act19List: state.act19List,
              todayIso,
            });
            const keys: PayablesAgingBucketKey[] = ['overdue', 'due7', 'due14', 'due30', 'dueLater'];
            const tone: Record<PayablesAgingBucketKey, string> = {
              overdue: 'red',
              due7: 'amber',
              due14: 'amber',
              due30: 'blue',
              dueLater: 'slate',
            };
            const selected = agingBucket ? aging.buckets[agingBucket] : null;
            const partnerName = (kind: 'invoice' | 'act19', id: string) =>
              kind === 'invoice'
                ? state.suppliers.find((s) => s.id === id)?.name || id
                : state.subcontractors.find((s) => s.id === id)?.name || id;
            return (
              <div className="panel" style={{ marginBottom: 14 }}>
                <div className="panel-head">
                  <h2 className="panel-title">Възрастов анализ и падежи (Просрочени / 7 / 14 / 30 дни)</h2>
                  <span className="badge blue">Общо: {fmtScopedEur(aging.totalEur, true)}</span>
                </div>
                <div className="kpi-grid" style={{ padding: '0 16px 12px' }}>
                  {keys.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`kpi-card clickable ${agingBucket === k ? 'active' : ''}`}
                      style={{ textAlign: 'left' }}
                      onClick={() => setAgingBucket(agingBucket === k ? null : k)}
                    >
                      <div className="kpi-top">
                        <span>{aging.buckets[k].label}</span>
                        <span className={`badge ${tone[k]}`}>{aging.buckets[k].count} док.</span>
                      </div>
                      <div className="kpi-val">{fmtScopedEur(aging.buckets[k].totalEur, true)}</div>
                    </button>
                  ))}
                </div>
                {selected && (
                  <div className="table-wrap" style={{ padding: '0 16px 12px' }}>
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Документ</th>
                          <th>Контрагент</th>
                          <th>Падеж</th>
                          <th>Дни до падеж</th>
                          <th>Остатък (€)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.docs.map((d) => (
                          <tr key={`${d.kind}-${d.id}`}>
                            <td>
                              <span className="badge slate">{d.kind === 'invoice' ? 'Фактура' : 'Акт 19'}</span>{' '}
                              <strong>{d.number}</strong>
                            </td>
                            <td>{partnerName(d.kind, d.partnerId)}</td>
                            <td>{d.dueDate}</td>
                            <td style={{ color: d.daysToDue < 0 ? '#b91c1c' : undefined }}>{d.daysToDue}</td>
                            <td style={{ fontWeight: 600 }}>{fmtScopedEur(d.amountEur, true)}</td>
                          </tr>
                        ))}
                        {selected.docs.length === 0 && (
                          <tr>
                            <td colSpan={5} style={{ textAlign: 'center', color: '#64748b' }}>
                              Няма документи в тази кошница.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}

        {canSeePrices &&
          (() => {
            const unpaidActs = state.act19List.filter((a) => a.status === 'approved');
            return (
              <div className="panel" style={{ marginBottom: 14 }}>
                <div className="panel-head">
                  <h2 className="panel-title">Плащания по Акт 19</h2>
                  <span className="badge amber">{unpaidActs.length} одобрени неплатени</span>
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Акт 19</th>
                        <th>Подизпълнител</th>
                        <th>Период</th>
                        <th>Нето за плащане (€)</th>
                        <th>Прихващания (€)</th>
                        <th>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unpaidActs.map((a) => (
                        <tr key={a.id}>
                          <td>
                            <strong>{a.code}</strong>
                          </td>
                          <td>{state.subcontractors.find((s) => s.id === a.subcontractorId)?.name || a.subcontractorId}</td>
                          <td>{a.period}</td>
                          <td style={{ fontWeight: 700 }}>{fmtScopedEur(a.netPayableEur, true)}</td>
                          <td>{a.backchargesDeductedEur ? fmtScopedEur(a.backchargesDeductedEur, true) : '—'}</td>
                          <td>
                            {(can('reconcile_bank', 3) || can('approve_act19', 8)) && (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                disabled={busy}
                                onClick={() => {
                                  const ref =
                                    typeof window !== 'undefined'
                                      ? window.prompt(`Банкова референция за плащане по ${a.code}:`, 'AUTO')
                                      : 'AUTO';
                                  if (!ref) return;
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.markAct19Paid(ctx, {
                                        act19Id: a.id,
                                        bankRef: ref === 'AUTO' ? `ПЛ-А19-${a.code}` : ref,
                                      }),
                                    `Акт 19 ${a.code} е отбелязан като платен.`
                                  );
                                }}
                              >
                                Отбележи като платен
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {unpaidActs.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: '#64748b' }}>
                            Няма одобрени неплатени Актове 19.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Плащания към доставчици и Банков контрол</h2>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="Търси фактура, доставчик, SEPA..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {canSeePrices && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const csvSep = state.settings.accountingCsvDelimiter || ';';
                    const csv = generateZddsAccountingCsv({
                      invoices: filteredInvs,
                      suppliers: state.suppliers,
                      sites: state.sites,
                      orders: state.orders,
                      taxRegimes: state.settings.taxRegimes,
                      delimiter: csvSep,
                      defaultPaymentTermsDays: state.settings.defaultPaymentTermsDays,
                      companyProfile: state.settings.companyProfile,
                    });
                    downloadUtf8File(
                      `arteks_zdds_accounting_${todayIso}.csv`,
                      csv
                    );
                    showToast(
                      `Експортиран е счетоводен ЗДДС CSV файл (${filteredInvs.length} фактури · UTF-8 BOM / ${csvSep}).`,
                      'ok'
                    );
                  }}
                >
                  Експорт за счетоводство (ЗДДС CSV)
                </button>
              )}
              {canSeePrices && (
                <button
                  type="button"
                  className="btn"
                  title="ISO 20022 pain.001.001.03 — одобрени неплатени фактури (по остатък с ДДС) и одобрени неплатени Акт 19"
                  onClick={() => {
                    try {
                      const payments = buildSepaPaymentsFromPayables({
                        invoices: filteredInvs,
                        act19List: state.act19List,
                        suppliers: state.suppliers,
                        subcontractors: state.subcontractors,
                      });
                      const company = state.settings.companyProfile;
                      if (!company) {
                        showToast('Попълнете фирмения профил (IBAN) в Настройки преди SEPA експорт.', 'warn');
                        return;
                      }
                      const xml = generateSepaPain001Xml({ company, payments });
                      downloadUtf8File(
                        `arteks_sepa_pain001_${todayIso}.xml`,
                        xml,
                        'application/xml;charset=utf-8;'
                      );
                      showToast(`Генериран SEPA XML (pain.001) с ${payments.length} плащания.`, 'ok');
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Грешка при SEPA експорта.', 'err');
                    }
                  }}
                >
                  Експорт SEPA XML (pain.001)
                </button>
              )}
              {canSeePrices && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const sepaPayableInvs = filteredInvs.filter(
                      (inv) =>
                        inv.paymentStatus !== 'paid_bank' &&
                        inv.paymentStatus !== 'blocked_claim' &&
                        inv.threeWayMatch.status === 'matched'
                    );
                    if (sepaPayableInvs.length === 0) {
                      showToast('Няма сверени неплатени фактури за SEPA плащане в текущия изглед.', 'warn');
                      return;
                    }
                    exportRowsToCsv(
                      'arteks_sepa_payments',
                      sepaPayableInvs.map((inv) => {
                        const sup = state.suppliers.find((s) => s.id === inv.supplierId);
                        return {
                          Фактура: inv.number,
                          Доставчик: sup?.name || inv.supplierId,
                          IBAN: sup?.iban || '',
                          ЕИК: sup?.eik || '',
                          ДО_без_ДДС_EUR: getInvoiceNetAmount(inv).toFixed(2),
                          ДДС_EUR: getInvoiceVatAmount(inv).toFixed(2),
                          Общо_за_плащане_с_ДДС_EUR: getInvoiceGrossAmount(inv).toFixed(2),
                          Падеж: inv.dueDate || '',
                          Статус: fmtStatusBg(inv.paymentStatus, 'invoice'),
                        };
                      })
                    );
                    showToast(
                      `Експортиран е SEPA пакет (${sepaPayableInvs.length} сверени неплатени фактури по Общо с ДДС).`,
                      'ok'
                    );
                  }}
                >
                  Експорт SEPA / Банков файл
                </button>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Фактура и падеж</th>
                  <th>Доставчик и IBAN</th>
                  <th>Суми (Общо с ДДС / ДО)</th>
                  <th>3-странна сверка и оригинал</th>
                  <th>Одобрение и плащане</th>
                  <th>Действие</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvs.map((inv) => {
                  const isMismatch = inv.threeWayMatch.status === 'mismatch_hold';
                  const isMatched = inv.threeWayMatch.status === 'matched';
                  const canExecUnlock = effectiveRole === 'okd' || effectiveRole === 'ceo';
                  const approvalStatus = inv.approvalStatus || (inv.paymentStatus === 'urgent' ? 'urgent_approved' : 'unapproved');
                  const sup = state.suppliers.find((s) => s.id === inv.supplierId);
                  const netAmt = getInvoiceNetAmount(inv);
                  const vatAmt = getInvoiceVatAmount(inv);
                  const grossAmt = getInvoiceGrossAmount(inv);
                  return (
                  <tr
                    key={inv.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}
                  >
                    <td>
                      <div style={{ fontWeight: 700 }}>{inv.number}</div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        Дата: {inv.issuedAt} · Падеж: {inv.dueDate || '-'}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{sup?.name || inv.supplierId}</div>
                      {sup?.iban && (
                        <div style={{ fontSize: 10.5, fontFamily: 'monospace', color: '#64748b' }}>
                          {sup.iban}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ fontWeight: 800, color: '#0b2545' }}>
                        {fmtScopedEur(grossAmt, canSeePrices)}
                      </div>
                      {canSeePrices && (
                        <div style={{ fontSize: 10.8, color: '#64748b' }}>
                          ДО {fmtScopedEur(netAmt, true)} + ДДС {fmtScopedEur(vatAmt, true)}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                        <span className={`badge ${isMatched ? 'green' : 'red'}`}>
                          {fmtStatusBg(inv.threeWayMatch.status)}
                        </span>
                        <span
                          className={`badge ${inv.physicalOriginalReceived ? 'green' : 'amber'}`}
                        >
                          Оригинал: {inv.physicalOriginalReceived ? 'Получен' : 'Липсва'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                        <span
                          className={`badge ${
                            approvalStatus === 'urgent_approved'
                              ? 'red'
                              : approvalStatus === 'approved'
                                ? 'green'
                                : 'amber'
                          }`}
                        >
                          {fmtStatusBg(approvalStatus, 'invoice')}
                        </span>
                        <span
                          className={`badge ${
                            inv.paymentStatus === 'paid_bank'
                              ? 'green'
                              : inv.paymentStatus === 'urgent'
                                ? 'red'
                                : 'amber'
                          }`}
                        >
                          {fmtStatusBg(inv.paymentStatus, 'invoice')}
                        </span>
                      </div>
                      {(inv.paymentStatus === 'partially_paid' || Number(inv.paidAmountEur || 0) > 0) && (
                        <div style={{ fontSize: 11, color: '#475569', marginTop: 3, lineHeight: 1.4 }}>
                          Платено: <strong>€{Number(inv.paidAmountEur || 0).toFixed(2)}</strong> · Остатък:{' '}
                          <strong style={{ color: Number(inv.remainingAmountEur || 0) > 0 ? '#9a3412' : '#166534' }}>
                            €{Number(inv.remainingAmountEur ?? 0).toFixed(2)}
                          </strong>
                        </div>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                        {can('create_invoice', 2) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => openDocumentEditor('invoice', inv.id)}
                          >
                            Редакция
                          </button>
                        )}
                        {inv.paymentStatus !== 'paid_bank' && can('approve_invoice', 2) && isMatched && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void runMutation(
                                  (eng, ctx) =>
                                    eng.approveInvoice(ctx, {
                                      invoiceId: inv.id,
                                      approvalStatus: 'approved',
                                    }),
                                  `Фактура ${inv.number} е одобрена за плащане.`
                                )
                              }
                            >
                              Одобри
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy}
                              style={{ background: '#fef2f2', borderColor: '#fca5a5', color: '#991b1b' }}
                              onClick={() =>
                                void runMutation(
                                  (eng, ctx) =>
                                    eng.approveInvoice(ctx, {
                                      invoiceId: inv.id,
                                      approvalStatus: 'urgent_approved',
                                    }),
                                  `Фактура ${inv.number} е маркирана като спешна за плащане.`
                                )
                              }
                            >
                              Спешна
                            </button>
                          </>
                        )}
                        {inv.paymentStatus !== 'paid_bank' && can('approve_invoice', 2) && isMismatch && (
                          canExecUnlock ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busy}
                              style={{ background: '#fff7ed', borderColor: '#fb923c', color: '#9a3412' }}
                              onClick={() => {
                                setUnlockInvoiceId(inv.id);
                                setUnlockComment('');
                                setUnlockApprovalStatus('approved');
                              }}
                            >
                              Отключи ({effectiveRole === 'ceo' ? 'ИД' : 'ОКД'})
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled
                              title="Забранено при разминаване: Баерът може само да подаде рекламация/коментар. Отключване: само ОКД или Изп. директор."
                              style={{ opacity: 0.6, cursor: 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <ErpIcon name="lock" size={12} />
                              <span>Одобри (Разминаване)</span>
                            </button>
                          )
                        )}
                        {inv.paymentStatus !== 'paid_bank' && can('reconcile_bank', 3) ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => {
                              setPayInvoiceId(inv.id);
                              setPayForm({
                                bankRef: 'AUTO',
                                paidAmountEur: String(
                                  inv.paymentStatus === 'partially_paid'
                                    ? Number(inv.remainingAmountEur ?? grossAmt)
                                    : grossAmt
                                ),
                              });
                            }}
                          >
                            {inv.paymentStatus === 'partially_paid' ? 'Доплати остатъка' : 'Осчетоводи плащане'}
                          </button>
                        ) : (
                          inv.paymentStatus === 'paid_bank' && (
                            <span style={{ fontSize: 12, color: '#64748b' }}>
                              {inv.bankBatchRef || '-'}
                            </span>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* MODAL: Executive Unlock & Approve for mismatch_hold (ТЗ v7.2 т. 2.12 / т. 10.15) */}
        {unlockInvoiceId && (
          <div className="modal-backdrop" onClick={() => setUnlockInvoiceId(null)}>
            <div
              className="modal-card"
              style={{ maxWidth: 480 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  Отключване на фактура при разминаване
                </h3>
                <button type="button" className="btn btn-sm" onClick={() => setUnlockInvoiceId(null)}>
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                <div className="form-grid">
                  <div className="form-field full">
                    <label className="form-label">Статус на одобрение</label>
                    <ErpCombobox
                      className="select"
                      value={unlockApprovalStatus}
                      onChange={(e) =>
                        setUnlockApprovalStatus(e.target.value as 'approved' | 'urgent_approved')
                      }
                    >
                      <option value="approved">Одобрена за плащане</option>
                      <option value="urgent_approved">Спешна за плащане</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Задължителен коментар (записва се в одитния журнал) *</label>
                    <textarea
                      className="input"
                      rows={3}
                      placeholder="Основание за отключване на разминаването (напр. протокол, кредитно известие)..."
                      value={unlockComment}
                      onChange={(e) => setUnlockComment(e.target.value)}
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !unlockComment.trim()}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.approveInvoice(ctx, {
                              invoiceId: unlockInvoiceId,
                              approvalStatus: unlockApprovalStatus,
                              overrideReason: unlockComment.trim(),
                            }),
                          'Фактурата е отключена и одобрена със запис в одитния дневник.'
                        );
                        if (res) {
                          setUnlockInvoiceId(null);
                          setUnlockComment('');
                        }
                      }}
                    >
                      Потвърди отключване и одобрение
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* MODAL: Bank Reconciliation */}
        {payInvoiceId && (
          <div className="modal-backdrop" onClick={() => setPayInvoiceId(null)}>
            <div
              className="modal-card"
              style={{ maxWidth: 440 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <h3 style={{ margin: 0, fontSize: 16 }}>Осчетоводяване на банково плащане</h3>
                <button type="button" className="btn btn-sm" onClick={() => setPayInvoiceId(null)}>
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                {(() => {
                  const payInv = allInvs.find((i) => i.id === payInvoiceId);
                  if (!payInv) return null;
                  const gross = getInvoiceGrossAmount(payInv);
                  const paid = Number(payInv.paidAmountEur || 0);
                  const remaining = Number(payInv.remainingAmountEur ?? Math.max(0, gross - paid));
                  return (
                    <div
                      style={{
                        fontSize: 12.5,
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        borderRadius: 8,
                        padding: 10,
                        marginBottom: 10,
                        display: 'flex',
                        gap: 14,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        Фактура: <strong>{payInv.number}</strong>
                      </span>
                      <span>
                        Общо с ДДС: <strong>€{gross.toFixed(2)}</strong>
                      </span>
                      <span>
                        Платено: <strong>€{paid.toFixed(2)}</strong>
                      </span>
                      <span>
                        Остатък: <strong style={{ color: '#9a3412' }}>€{remaining.toFixed(2)}</strong>
                      </span>
                    </div>
                  );
                })()}
                <div className="form-grid">
                  <div className="form-field full">
                    <label className="form-label">Банков референс (Бордеро)</label>
                    <input
                      className="input"
                      value={payForm.bankRef}
                      onChange={(e) => setPayForm({ ...payForm, bankRef: e.target.value })}
                    />
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Платена сума (€)</label>
                    <input
                      className="input"
                      type="number"
                      value={payForm.paidAmountEur}
                      onChange={(e) => setPayForm({ ...payForm, paidAmountEur: e.target.value })}
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.reconcileBankPayments(ctx, {
                              invoiceId: payInvoiceId,
                              bankRef: payForm.bankRef,
                              paidAmountEur: Number(payForm.paidAmountEur || 0),
                            }),
                          'Плащането е потвърдено в банковия регистър.'
                        );
                        if (res) setPayInvoiceId(null);
                      }}
                    >
                      Потвърди плащането
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PANEL: Daily Bank Statement Batches (t. 3.7) */}
        <div className="panel" style={{ marginTop: 14 }}>
          <div className="panel-head">
            <div>
              <h3 className="panel-title">Дневни банкови извлечения и Аларми</h3>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Автоматична проверка по Общо с ДДС: съвпадение с фактура, липсващ оригинал, разминаване в сумата, непознат контрагент / блокирана рекламация
              </div>
            </div>
            {can('reconcile_bank', 3) && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setBankBatchModalOpen(true)}
              >
                + Импорт банков файл
              </button>
            )}
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Пакет / Дата</th>
                  <th>Банков реф. / Контрагент</th>
                  <th>IBAN & Основание</th>
                  <th>Сума (€)</th>
                  <th>Аларми (4 проверки)</th>
                  <th>Действия</th>
                </tr>
              </thead>
              <tbody>
                {(state.bankBatches || []).flatMap((batch) =>
                  batch.rows.map((row: ErpBankBatchRow) => {
                    const matchedInvs = (row.matchedInvoiceIds || [])
                      .map((id) => allInvs.find((i) => i.id === id))
                      .filter(Boolean);
                    const alarmBadgeLabel =
                      row.alarmType === 'missing_original'
                        ? 'Аларма: Липсва хартиен оригинал'
                        : row.alarmType === 'amount_mismatch'
                          ? 'Аларма: Разминаване в сумата'
                          : row.alarmType === 'blocked_claim'
                            ? 'Критична: Блокирана рекламация'
                            : row.alarmType === 'UNAPPROVED_PAYMENT_DETECTED'
                              ? 'Критична аларма: Неодобрено плащане'
                              : row.alarmType === 'no_invoice'
                                ? 'Критична: Непознат контрагент / без фактура'
                                : row.alarmType === 'unapproved_paid'
                                  ? 'Плащане по неодобрена / блокирана фактура'
                                  : row.alarmType === 'double_payment'
                                    ? 'Критична: Двойно плащане'
                                    : null;
                    const alarmTone =
                      row.alarmType === 'missing_original' || row.alarmType === 'amount_mismatch'
                        ? 'amber'
                        : 'red';
                    const canBookRow =
                      !row.confirmed &&
                      can('reconcile_bank', 3) &&
                      row.alarmType !== 'UNAPPROVED_PAYMENT_DETECTED' &&
                      row.alarmType !== 'blocked_claim' &&
                      row.alarmType !== 'double_payment';

                    return (
                      <tr key={`${batch.id}-${row.id}`}>
                        <td>
                          <div style={{ fontWeight: 700, fontSize: 12.5 }}>{batch.fileName}</div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {row.txDate || batch.batchDate}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>{row.bankRef}</div>
                          <div style={{ fontSize: 12, color: '#334155', fontWeight: 600 }}>
                            {row.counterparty}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#475569' }}>
                            {row.iban}
                          </div>
                          <div style={{ fontSize: 11.5, color: '#64748b' }}>{row.reasonText}</div>
                          {matchedInvs.length > 0 && (
                            <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              {matchedInvs.map((mi) => (
                                <button
                                  key={mi!.id}
                                  type="button"
                                  className="badge blue"
                                  style={{ cursor: 'pointer', border: 0 }}
                                  onClick={() => setDrawer({ kind: 'invoice', id: mi!.id })}
                                >
                                  {mi!.number} (с ДДС {fmtScopedEur(getInvoiceGrossAmount(mi!), canSeePrices)})
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td style={{ fontWeight: 800, whiteSpace: 'nowrap', color: '#0b2545' }}>
                          {fmtScopedEur(row.amountEur, canSeePrices)}
                        </td>
                        <td>
                          {alarmBadgeLabel ? (
                            <div>
                              <span className={`badge ${alarmTone}`}>{alarmBadgeLabel}</span>
                              {row.alarmMessage && (
                                <div style={{ fontSize: 11, color: alarmTone === 'red' ? '#b91c1c' : '#92400e', marginTop: 3 }}>
                                  {row.alarmMessage}
                                </div>
                              )}
                              {row.heldForOkd && (
                                <div style={{ fontSize: 10.5, fontWeight: 700, color: '#991b1b', marginTop: 2 }}>
                                  Сигнализирано към ОКД (задържано)
                                </div>
                              )}
                            </div>
                          ) : row.heldForOkd ? (
                            <span className="badge red">Задържан · Сигнал ОКД</span>
                          ) : (
                            <div>
                              <span className="badge green">Чисто съвпадение (OK)</span>
                              <div style={{ fontSize: 10.5, color: '#15803d', marginTop: 2 }}>
                                Готово за осчетоводяване
                              </div>
                            </div>
                          )}
                        </td>
                        <td>
                          {row.confirmed ? (
                            <span className="badge green">Осчетоводено</span>
                          ) : can('reconcile_bank', 3) ? (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              {canBookRow && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation(
                                      (eng, ctx) =>
                                        eng.confirmBankBatchRow(ctx, {
                                          batchId: batch.id,
                                          rowId: row.id,
                                          matchedInvoiceIds:
                                            row.matchedInvoiceIds && row.matchedInvoiceIds.length > 0
                                              ? row.matchedInvoiceIds
                                              : [],
                                        }),
                                      `Плащане ${row.bankRef} е осчетоводено и фактурата е маркирана като „Платена по банка“.`
                                    )
                                  }
                                >
                                  Осчетоводи плащане
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{
                                  background: row.heldForOkd ? '#fee2e2' : '#fff7ed',
                                  borderColor: '#fca5a5',
                                  color: '#991b1b',
                                }}
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.flagBankBatchRowForOkd(ctx, {
                                        batchId: batch.id,
                                        rowId: row.id,
                                        note: row.alarmMessage || `Задържан превод ${row.bankRef} за проверка от ОКД`,
                                      }),
                                    `Ред ${row.bankRef} е задържан и е изпратена червена аларма към ОКД.`
                                  )
                                }
                              >
                                {row.heldForOkd ? 'Сигнализирано ОКД' : 'Задръж / Сигнализирай ОКД'}
                              </button>
                            </div>
                          ) : (
                            <span className="badge amber">Чака потвърждение</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* MODAL: Real Daily Bank File Importer (3-Block Clean Flow: Upload Zone + Clean Preview Table + Primary CTA) */}
        {bankBatchModalOpen && (() => {
          const liveParsed = parseBankStatementFile(bankFileName, bankCsvText);
          const loadBankFileObj = (f: File) => {
            setBankFileName(f.name);
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string' && reader.result.trim()) {
                setBankCsvText(reader.result.trim());
              }
            };
            reader.readAsText(f, 'UTF-8');
          };
          return (
            <div className="modal-backdrop" onClick={() => setBankBatchModalOpen(false)}>
              <div
                className="modal-card"
                style={{ maxWidth: 820 }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="overlay-head">
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>
                      Импорт на банков файл
                    </h3>
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                      Автоматично разпознаване на банкови извлечения (.csv и ISO 20022 camt.053 .xml) и тройна сверка по ДДС брутна сума
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setBankBatchModalOpen(false)}
                  >
                    Затвори
                  </button>
                </div>
                <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {/* BLOCK 1: Single Clear Upload Zone + Secondary Actions Row */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label
                      onDragOver={(e) => {
                        e.preventDefault();
                        setBankDropActive(true);
                      }}
                      onDragLeave={() => setBankDropActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setBankDropActive(false);
                        const f = e.dataTransfer.files?.[0];
                        if (f) loadBankFileObj(f);
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        padding: '18px 16px',
                        borderRadius: 10,
                        border: bankDropActive ? '2px dashed #2d77b4' : '1.5px dashed #94a3b8',
                        background: bankDropActive ? '#eff6ff' : '#f8fafc',
                        cursor: 'pointer',
                        textAlign: 'center',
                        transition: 'border-color 0.15s ease, background 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: '#0f294a' }}>
                        <ErpIcon name="upload" size={16} />
                        <span>Качи банков файл (.csv или ISO 20022 camt.053 .xml)</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        Провлачете файла тук или кликнете за избор · Текущ файл: <strong style={{ color: '#334155' }}>{bankFileName}</strong>
                      </div>
                      <input
                        type="file"
                        accept={`${ACCEPT_ALL_BUSINESS_DOCS},.xml`}
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) loadBankFileObj(f);
                          e.currentTarget.value = '';
                        }}
                      />
                    </label>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            const tpl = generateBankImportCsvTemplate(state.invoices, state.suppliers);
                            downloadUtf8File('arteks_bank_import_template.csv', tpl);
                            showToast('Изтеглен е CSV шаблон за банков импорт (UTF-8 BOM / разделител ;).', 'ok');
                          }}
                        >
                          Изтегли CSV шаблон
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => {
                            const demoRows = buildDemoBankStatementRows(state);
                            const csvLines = [
                              'Дата;Банкова референция;Контрагент;IBAN;Основание;Сума EUR',
                              ...demoRows.map(
                                (r) =>
                                  `${r.txDate || todayIso};${r.bankRef};${r.counterparty};${r.iban || ''};${r.reasonText};${r.amountEur.toFixed(2)}`
                              ),
                            ];
                            setBankFileName(`Demo_UniCredit_Statement_${todayIso}.csv`);
                            setBankCsvText(csvLines.join('\n'));
                            showToast(
                              `Заредени са ${demoRows.length} демо транзакции в таблицата за преглед.`,
                              'ok'
                            );
                          }}
                        >
                          Зареди 4 демо транзакции
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowRawBankText((v) => !v)}
                        style={{
                          background: 'transparent',
                          border: 0,
                          padding: '2px 4px',
                          fontSize: 11.5,
                          color: '#2d77b4',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          fontWeight: 600,
                        }}
                      >
                        {showRawBankText ? 'Скрий суровия текст' : 'Покажи/редактирай суров текст'}
                      </button>
                    </div>

                    {showRawBankText && (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 8,
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div className="form-field full">
                          <label className="form-label">Име на файла</label>
                          <input
                            className="input"
                            value={bankFileName}
                            onChange={(e) => setBankFileName(e.target.value)}
                          />
                        </div>
                        <div className="form-field full">
                          <label className="form-label">
                            Сурово съдържание (CSV: Дата;Референция;Контрагент;IBAN;Основание;Сума EUR · или XML camt.053)
                          </label>
                          <textarea
                            className="input"
                            rows={4}
                            style={{ fontFamily: 'monospace', fontSize: 11.5 }}
                            value={bankCsvText}
                            onChange={(e) => setBankCsvText(e.target.value)}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* BLOCK 2: Large, Clean Preview Table (max-height: 280px, zero clipping of row 1) */}
                  <div
                    style={{
                      border: '1px solid #cbd5e1',
                      borderRadius: 9,
                      overflow: 'hidden',
                      background: '#ffffff',
                    }}
                  >
                    <div
                      style={{
                        padding: '8px 12px',
                        background: '#f4f8fd',
                        borderBottom: '1px solid #cbd5e1',
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: '#0f294a',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        Преглед на транзакции за импорт: {liveParsed.rows.length}{' '}
                        ({liveParsed.format === 'camt053_xml' ? 'ISO 20022 camt.053 XML' : 'CSV'})
                      </span>
                      <span style={{ fontSize: 11.5, color: '#475569', fontWeight: 600 }}>
                        Автоматична сверка спрямо сумата с ДДС по фактура
                      </span>
                    </div>
                    {liveParsed.rows.length > 0 ? (
                      <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                        <table
                          className="erp-table"
                          style={{ fontSize: 12, borderCollapse: 'separate', borderSpacing: 0 }}
                        >
                          <thead>
                            <tr>
                              <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f3f7fd' }}>Дата</th>
                              <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f3f7fd' }}>Референция</th>
                              <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f3f7fd' }}>Контрагент</th>
                              <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f3f7fd' }}>Основание</th>
                              <th style={{ position: 'sticky', top: 0, zIndex: 2, background: '#f3f7fd', textAlign: 'right' }}>Сума с ДДС</th>
                            </tr>
                          </thead>
                          <tbody>
                            {liveParsed.rows.map((pr, idx) => (
                              <tr key={`${pr.bankRef}-${idx}`}>
                                <td style={{ whiteSpace: 'nowrap', paddingTop: idx === 0 ? 9 : 7 }}>{pr.txDate || todayIso}</td>
                                <td style={{ fontFamily: 'monospace', fontWeight: 700, paddingTop: idx === 0 ? 9 : 7 }}>{pr.bankRef}</td>
                                <td style={{ fontWeight: 600, paddingTop: idx === 0 ? 9 : 7 }}>{pr.counterparty}</td>
                                <td style={{ color: '#475569', paddingTop: idx === 0 ? 9 : 7 }}>{pr.reasonText}</td>
                                <td style={{ fontWeight: 700, whiteSpace: 'nowrap', textAlign: 'right', paddingTop: idx === 0 ? 9 : 7 }}>
                                  {fmtScopedEur(pr.amountEur, canSeePrices)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ padding: 16, fontSize: 12.5, color: '#b45309' }}>
                        Няма разпознати транзакции. Качете `.csv` / `.xml` файл или натиснете „Зареди 4 демо транзакции“.
                      </div>
                    )}
                  </div>

                  {/* BLOCK 3: Clear Accent Button Bottom-Right */}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 2 }}>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setBankBatchModalOpen(false)}
                    >
                      Отказ
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || liveParsed.rows.length === 0}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.importBankFileBatch(ctx, {
                              batchDate: todayIso,
                              fileName: bankFileName.trim() || 'bank_batch.csv',
                              autoConfirmClean: false,
                              checkPhysicalOriginal: true,
                              rows: liveParsed.rows,
                            }),
                          `Импортирани са ${liveParsed.rows.length} банкови транзакции и са изпълнени контролните проверки.`
                        );
                        if (res) setBankBatchModalOpen(false);
                      }}
                    >
                      Импортирай ({liveParsed.rows.length} транзакции) и пусни проверките
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    );
  }

  // DEFAULT SUBTAB: REQUESTS FROM SITES (ЗАЯВКИ ОТ ОБЕКТИ)
  const effectiveStatusFilter =
    reqStatusFilter !== 'all'
      ? reqStatusFilter
      : reqKpiFilter === 'ordered'
        ? 'ordered_or_consolidated'
        : reqKpiFilter === 'all'
          ? 'all'
          : reqKpiFilter;

  const scopedRequests = filterProcurementRequests(
    state.requests,
    state.materials,
    state.sites,
    state.users,
    {
      effectiveRole,
      effectiveUser,
      selectedSiteId,
      siteFilterId: reqSiteFilter,
      materialFilterId: reqMaterialFilter,
      statusFilter: effectiveStatusFilter,
      dateFrom: reqDateFrom || undefined,
      dateTo: reqDateTo || undefined,
      includeArchived: includeArchivedReqs,
      search,
    }
  );

  // Compute automatic grouping summary by buyerGroup (preserving auto-grouping alongside buyer filter)
  const buyerGroupCounts = (() => {
    const map = new Map<string, number>();
    scopedRequests.forEach((r) => {
      const grp = r.buyerGroup || 'Без ресор';
      map.set(grp, (map.get(grp) || 0) + 1);
    });
    return Array.from(map.entries());
  })();

  const allReqs = filterProcurementRequests(
    state.requests,
    state.materials,
    state.sites,
    state.users,
    {
      effectiveRole,
      effectiveUser,
      selectedSiteId,
      includeArchived: includeArchivedReqs,
    }
  );
  const toggleReqSelect = (id: string) => {
    setSelectedReqIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  if (reqWorkspaceOpen || pendingRequestPrefill) {
    const prefill = pendingRequestPrefill;
    return (
      <ErpDocumentWorkspace
        key={
          prefill
            ? `prefill-${prefill.siteId}-${prefill.stageId || ''}-${prefill.levelCode || ''}-${prefill.neededDate || ''}`
            : 'manual-request'
        }
        kind="request"
        initialSiteId={prefill?.siteId}
        initialLevelCode={prefill?.levelCode}
        initialStageId={prefill?.stageId}
        initialNeededDate={prefill?.neededDate}
        initialNote={prefill?.note}
        onBack={() => {
          setReqWorkspaceOpen(false);
          clearPendingRequestPrefill();
        }}
      />
    );
  }

  return (
    <div>
      {buyerScopeBanner}
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${reqKpiFilter === 'all' ? 'active' : ''}`}
          onClick={() => setReqKpiFilter('all')}
        >
          <div className="kpi-top">
            <span>Общо заявки от обекти</span>
            <span className="badge blue">Регистър</span>
          </div>
          <div className="kpi-val">{allReqs.length}</div>
          <div className="kpi-sub">Подадени от технически ръководители</div>
        </div>
        <div
          className={`kpi-card clickable ${reqKpiFilter === 'new' ? 'active' : ''}`}
          onClick={() => setReqKpiFilter('new')}
        >
          <div className="kpi-top">
            <span>Нови (За обработка)</span>
            <span className="badge amber">Баер</span>
          </div>
          <div className="kpi-val">{allReqs.filter((r) => r.status === 'new').length}</div>
          <div className="kpi-sub">Чакат консолидация в поръчка</div>
        </div>
        <div
          className={`kpi-card clickable ${reqKpiFilter === 'ordered' ? 'active' : ''}`}
          onClick={() => setReqKpiFilter('ordered')}
        >
          <div className="kpi-top">
            <span>Поръчани / Консолидирани</span>
            <span className="badge blue">В процес</span>
          </div>
          <div className="kpi-val">
            {allReqs.filter((r) => r.status === 'ordered' || r.status === 'consolidated').length}
          </div>
          <div className="kpi-sub">Свързани с активна поръчка</div>
        </div>
        <div
          className={`kpi-card clickable ${reqKpiFilter === 'delivered' ? 'active' : ''}`}
          onClick={() => setReqKpiFilter('delivered')}
        >
          <div className="kpi-top">
            <span>Изпълнени / Доставени</span>
            <span className="badge green">Приключени</span>
          </div>
          <div className="kpi-val">{allReqs.filter((r) => r.status === 'delivered').length}</div>
          <div className="kpi-sub">Заприходени на обект / ЦС</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 className="panel-title">Заявки от обекти</h2>
            {selectedReqIds.length > 0 && can('create_order', 3) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ErpCombobox
                  searchable
                  style={{ minWidth: 220 }}
                  options={buildSupplierComboboxOptions(
                    state.suppliers.filter((s) => !s.archived)
                  )}
                  value={orderForm.supplierId}
                  onChange={(e) => setOrderForm({ ...orderForm, supplierId: e.target.value })}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    const res = await runMutation(
                      (eng, ctx) =>
                        eng.createOrder(ctx, {
                          requestIds: selectedReqIds,
                          supplierId: orderForm.supplierId,
                        }),
                      `Генерирана е консолидирана поръчка за ${selectedReqIds.length} заявки.`
                    );
                    if (res) setSelectedReqIds([]);
                  }}
                >
                  Генерирай Поръчка от избраните ({selectedReqIds.length})
                </button>
              </div>
            )}
          </div>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
            <input
              className="input"
              style={{ width: 200 }}
              placeholder="Търси №, материал, обект..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <ErpCombobox
              searchable
              clearable
              clearValue="all"
              style={{ minWidth: 205 }}
              options={buildSiteComboboxOptions(
                state.sites.filter((s) => !s.archived),
                { includeAllOption: { value: 'all', label: 'Всички обекти' } }
              )}
              value={reqSiteFilter}
              onChange={(e) => setReqSiteFilter(e.target.value)}
              disabled={Boolean(lockedSiteId)}
            />
            <ErpCombobox
              searchable
              clearable
              clearValue="all"
              popoverMinWidth={380}
              style={{ minWidth: 215 }}
              options={buildMaterialComboboxOptions(
                state.materials.filter((m) => !m.archived),
                {
                  canSeePrices,
                  includeAllOption: { value: 'all', label: 'Всички материали' },
                }
              )}
              value={reqMaterialFilter}
              onChange={(e) => setReqMaterialFilter(e.target.value)}
            />
            <ErpCombobox
              searchable={false}
              clearable
              clearValue="all"
              style={{ minWidth: 165 }}
              value={reqStatusFilter}
              onChange={(e) => setReqStatusFilter(e.target.value)}
            >
              <option value="all">Всички статуси</option>
              <option value="new">Нова</option>
              <option value="consolidated">Консолидирана</option>
              <option value="ordered">Поръчана</option>
              <option value="partially_delivered">Частично доставена</option>
              <option value="delivered">Доставена</option>
              <option value="cancelled">Отказана</option>
            </ErpCombobox>
            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
              <input
                type={reqDateFrom ? 'date' : 'text'}
                className="input"
                title="От дата (оставете празно за всички дати)"
                placeholder="От дата (всички)"
                value={reqDateFrom}
                onFocus={(e) => {
                  e.currentTarget.type = 'date';
                }}
                onBlur={(e) => {
                  if (!e.currentTarget.value) e.currentTarget.type = 'text';
                }}
                onChange={(e) => setReqDateFrom(e.target.value)}
                style={{ width: 138, paddingRight: reqDateFrom ? 24 : 10 }}
              />
              {reqDateFrom && (
                <button
                  type="button"
                  className="erp-cb-clear-btn"
                  style={{ position: 'absolute', right: 6 }}
                  title="Изчисти От дата"
                  onClick={() => setReqDateFrom('')}
                >
                  ×
                </button>
              )}
            </div>
            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
              <input
                type={reqDateTo ? 'date' : 'text'}
                className="input"
                title="До дата (оставете празно за всички дати)"
                placeholder="До дата (всички)"
                value={reqDateTo}
                onFocus={(e) => {
                  e.currentTarget.type = 'date';
                }}
                onBlur={(e) => {
                  if (!e.currentTarget.value) e.currentTarget.type = 'text';
                }}
                onChange={(e) => setReqDateTo(e.target.value)}
                style={{ width: 138, paddingRight: reqDateTo ? 24 : 10 }}
              />
              {reqDateTo && (
                <button
                  type="button"
                  className="erp-cb-clear-btn"
                  style={{ position: 'absolute', right: 6 }}
                  title="Изчисти До дата"
                  onClick={() => setReqDateTo('')}
                >
                  ×
                </button>
              )}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includeArchivedReqs}
                onChange={(e) => setIncludeArchivedReqs(e.target.checked)}
              />
              Архивирани / минали
            </label>
            {can('create_request', 3) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setReqWorkspaceOpen(true)}
              >
                + Нова заявка
              </button>
            )}
          </div>
        </div>
        {buyerGroupCounts.length > 0 && (
          <div style={{ padding: '6px 16px 10px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {buyerGroupCounts.map(([grp, cnt]) => (
              <span key={grp} className="badge slate">
                {grp}: {cnt}
              </span>
            ))}
          </div>
        )}
        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th style={{ width: 32 }}>✓</th>
                <th>Заявка №</th>
                <th>Обект / Заявител</th>
                <th>Материал & Количество</th>
                <th>Налично в ЦС</th>
                <th>Необходима дата</th>
                <th>Статус</th>
              </tr>
            </thead>
            <tbody>
              {scopedRequests.map((r) => {
                const reqLines = getDocumentLines(r, state.materials);
                const mat = state.materials.find((m) => m.id === r.materialId);
                const site = state.sites.find((s) => s.id === r.siteId);
                const csQty =
                  state.inventory.find(
                    (b) => b.warehouseId === 'WH-CS' && b.materialId === r.materialId
                  )?.qty || 0;
                const buyersList = r.buyerGroups?.length
                  ? r.buyerGroups
                  : r.buyerGroup
                    ? [r.buyerGroup]
                    : [];
                return (
                  <tr
                    key={r.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'request', id: r.id })}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedReqIds.includes(r.id)}
                        disabled={r.status !== 'new'}
                        onChange={() => toggleReqSelect(r.id)}
                      />
                    </td>
                    <td>
                      <div style={{ fontWeight: 700 }}>
                        {r.code} <OriginBadge origin={r.recordOrigin} />
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        {r.createdAt.slice(0, 10)}
                        {r.levelCode ? ` · Ниво ${r.levelCode}` : ''}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{site?.name || r.siteId}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>{r.requestedBy}</div>
                    </td>
                    <td>
                      {reqLines.length > 1 ? (
                        <div>
                          <div style={{ fontWeight: 700 }}>
                            {reqLines.length} позиции ({reqLines[0].materialName} + още {reqLines.length - 1})
                          </div>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 3 }}>
                            {buyersList.length > 1 && (
                              <span className="badge amber">
                                Насочена към {buyersList.length} Баера
                              </span>
                            )}
                            {r.totalEstimatedEur !== undefined && canSeePrices && (
                              <span className="badge blue">
                                {fmtScopedEur(r.totalEstimatedEur, canSeePrices)}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <>
                          <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span>{mat?.name || r.materialId}</span>
                            <span>- {r.quantity}</span>
                            <span className="uom-pill" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              {fmtUnitBg(r.unit)}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>Код: {mat?.code}</div>
                        </>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {(() => {
                        const csBal = state.inventory.find(
                          (b) => b.warehouseId === 'WH-CS' && b.materialId === r.materialId
                        );
                        const csFree = Math.max(0, Number(csQty) - Number(csBal?.reservedQty || 0));
                        const hasReservation = Number(r.reservedQty || 0) > 0;
                        return (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <div>
                              <strong>{csQty}</strong> {fmtUnitBg(r.unit)}
                              {Number(csBal?.reservedQty || 0) > 0 && (
                                <span style={{ fontSize: 11, color: '#64748b' }}> · свободни {csFree}</span>
                              )}
                            </div>
                            {hasReservation && (
                              <span className="badge green">
                                Резервирано: {r.reservedQty} {fmtUnitBg(r.unit)}
                              </span>
                            )}
                            {can('reserve_stock') && !r.archived && (
                              hasReservation ? (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation(
                                      (eng, ctx) => eng.releaseRequestReservation(ctx, r.id, 'Ръчно освобождаване'),
                                      `Резервацията по ${r.code} е освободена.`
                                    )
                                  }
                                >
                                  Освободи резервация
                                </button>
                              ) : (
                                csFree > 0 &&
                                r.status !== 'delivered' && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    disabled={busy}
                                    title="Резервира свободната наличност в Централен склад за тази заявка"
                                    onClick={() =>
                                      void runMutation(
                                        (eng, ctx) => eng.reserveStockForRequest(ctx, { requestId: r.id }),
                                        `Резервирана наличност от ЦС по ${r.code}.`
                                      )
                                    }
                                  >
                                    Резервирай от ЦС
                                  </button>
                                )
                              )
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td>{r.neededDate}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`badge ${
                            r.status === 'delivered'
                              ? 'green'
                              : r.status === 'ordered' || r.status === 'consolidated'
                                ? 'blue'
                                : 'amber'
                          }`}
                        >
                          {fmtStatusBg(r.status)}
                        </span>
                        {can('create_request', 3) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => openDocumentEditor('request', r.id)}
                          >
                            Редакция
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {scopedRequests.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 28, color: '#475569' }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      Няма намерени заявки за избрания обект и филтри.
                    </div>
                    {selectedSiteId !== 'all' &&
                      state.requests.filter((r) => !r.archived).length > 0 &&
                      !lockedSiteId && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          style={{ marginTop: 10 }}
                          onClick={() => setSelectedSiteId('all')}
                        >
                          Покажи всички обекти ({state.requests.filter((r) => !r.archived).length} активни заявки)
                        </button>
                      )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. DMA MODULE VIEW (ПАРК МАШИНИ, КОФРАЖ, СЕРВИЗ — ZERO INLINE FORMS)
 * ========================================================================== */

export function DmaModuleView({ subTab = 'dma_assets' }: { subTab?: string }) {
  const { state, storageUid, actorCtx, selectedSiteId, can, canSeePrices, lockedSiteId, busy, setDrawer, navigateByTarget, runMutation } = useErp();

  const [dmaTab, setDmaTab] = useState<'all' | 'formwork' | 'service'>(
    subTab === 'dma_formwork' ? 'formwork' : subTab === 'dma_service' ? 'service' : 'all'
  );
  const [kpiFilter, setKpiFilter] = useState<'all' | 'in_use' | 'free' | 'service'>('all');
  const [search, setSearch] = useState('');

  // Unified Action Modal & Formwork Multi-Line Workspace
  const [actionModalOpen, setActionModalOpen] = useState(false);
  const [formworkWorkspaceOpen, setFormworkWorkspaceOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'move' | 'service' | 'rental'>('create');
  const defaultSite = defaultSiteIdForScope(lockedSiteId || selectedSiteId, state.sites);

  const [rentalForm, setRentalForm] = useState(() => ({
    dmaId: state.dmaAssets[0]?.id || '',
    siteId: defaultSite,
    stageId: state.scheduleStages[0]?.id || '',
    fromDate: '2026-11-01',
    toDate: '2026-11-10',
    dailyRateEur: String(state.dmaAssets[0]?.dailyInternalRateEur ?? 35),
    notes: 'Вътрешен наем на собствена техника / кофраж по обект',
  }));

  const [createForm, setCreateForm] = useState(() => ({
    inventoryNo: `DMA-${400 + state.dmaAssets.length + 1}`,
    name: '',
    category: 'machine' as 'machine' | 'tool' | 'formwork',
    manufacturer: 'Hilti',
    model: 'Pro',
    serialNumber: `SN-${Math.floor(10000 + Math.random() * 89999)}`,
    acquiredAt: new Date().toISOString().slice(0, 10),
    supplierId: state.suppliers[0]?.id || 'SUP-01',
    priceEur: '1900',
    warrantyUntil: '2028-12-31',
    locationType: 'warehouse' as 'warehouse' | 'site',
    warehouseId: 'WH-CS',
    siteId: defaultSite,
    responsiblePerson: 'Хр. Ангелов',
    hasGpsTracker: true,
    nextServiceDate: '2027-06-01',
    photoUrl: '',
    photoStoragePath: '',
  }));
  const [moveForm, setMoveForm] = useState({
    dmaId: state.dmaAssets[0]?.id || '',
    targetLocationType: 'site' as 'warehouse' | 'site',
    targetWarehouseId: 'WH-CS',
    targetSiteId: defaultSite,
    responsiblePerson: 'инж. П. Димитров',
    note: 'Зачисляване с QR на обект',
  });
  const [serviceForm, setServiceForm] = useState({
    dmaId: state.dmaAssets[0]?.id || '',
    serviceKind: 'repair' as 'repair' | 'preventive' | 'warranty_claim',
    description: '',
    costEur: '240',
    hoursWorked: '180',
    nextServiceDate: '2027-08-01',
    performedBy: 'Оторизиран сервиз',
    warrantyOverrideReason: '',
  });

  const q = search.trim().toLowerCase();
  const activeDmas = state.dmaAssets.filter((d) => !d.archived);

  const filtered = activeDmas.filter((d) => {
    if (d.locationType === 'site' && !matchesErpScope(selectedSiteId, d.siteId)) return false;
    if (dmaTab === 'formwork' && d.category !== 'formwork') return false;
    if (dmaTab === 'service') {
      const srv = d.serviceHistory.reduce((s, e) => s + e.costEur, 0);
      if (d.status !== 'service' && d.status !== 'damaged' && srv <= d.priceEur * 0.4) return false;
    }
    if (kpiFilter !== 'all') {
      if (kpiFilter === 'service' && d.status !== 'service' && d.status !== 'damaged') return false;
      if (kpiFilter !== 'service' && d.status !== kpiFilter) return false;
    }
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.inventoryNo.toLowerCase().includes(q) ||
      d.serialNumber.toLowerCase().includes(q) ||
      d.responsiblePerson.toLowerCase().includes(q)
    );
  });

  const serviceAlertCount = activeDmas.filter((d) => {
    const srv = d.serviceHistory.reduce((s, e) => s + e.costEur, 0);
    return d.status === 'service' || d.status === 'damaged' || srv > d.priceEur * 0.4;
  }).length;

  if (formworkWorkspaceOpen) {
    return <FormworkTransferWorkspace onBack={() => setFormworkWorkspaceOpen(false)} />;
  }

  return (
    <div>
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${kpiFilter === 'all' ? 'active' : ''}`}
          onClick={() => setKpiFilter('all')}
        >
          <div className="kpi-top">
            <span>Парк Машини и ДМА</span>
            <span className="badge blue">QR Паспорти</span>
          </div>
          <div className="kpi-val">{activeDmas.length}</div>
          <div className="kpi-sub">Общо заведени активи</div>
        </div>
        <div
          className={`kpi-card clickable ${kpiFilter === 'in_use' ? 'active' : ''}`}
          onClick={() => setKpiFilter(kpiFilter === 'in_use' ? 'all' : 'in_use')}
        >
          <div className="kpi-top">
            <span>На обекти (В употреба)</span>
            <span className="badge green">Зачислени</span>
          </div>
          <div className="kpi-val">{activeDmas.filter((d) => d.status === 'in_use').length}</div>
          <div className="kpi-sub">Под отговорност на МОЛ</div>
        </div>
        <div
          className={`kpi-card clickable ${kpiFilter === 'free' ? 'active' : ''}`}
          onClick={() => setKpiFilter(kpiFilter === 'free' ? 'all' : 'free')}
        >
          <div className="kpi-top">
            <span>Свободни в ЦС</span>
            <span className="badge slate">Готови</span>
          </div>
          <div className="kpi-val">{activeDmas.filter((d) => d.status === 'free').length}</div>
          <div className="kpi-sub">Налични за изпращане</div>
        </div>
        <div
          className={`kpi-card clickable ${kpiFilter === 'service' ? 'active' : ''}`}
          onClick={() => setKpiFilter(kpiFilter === 'service' ? 'all' : 'service')}
        >
          <div className="kpi-top">
            <span>Сервиз / Риск рентабилност</span>
            <span className={`badge ${serviceAlertCount > 0 ? 'red' : 'green'}`}>&gt; 40%</span>
          </div>
          <div className="kpi-val">{serviceAlertCount}</div>
          <div className="kpi-sub">Превишен разход ремонт / повреда</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div className="filter-pills">
            <button
              type="button"
              className={`filter-pill ${dmaTab === 'all' ? 'active' : ''}`}
              onClick={() => setDmaTab('all')}
            >
              Всички машини и ДМА
            </button>
            <button
              type="button"
              className={`filter-pill ${dmaTab === 'formwork' ? 'active' : ''}`}
              onClick={() => setDmaTab('formwork')}
            >
              Кофраж и скелета
            </button>
            <button
              type="button"
              className={`filter-pill ${dmaTab === 'service' ? 'active' : ''}`}
              onClick={() => setDmaTab('service')}
            >
              Сервизен радар
            </button>
          </div>
          <div className="toolbar">
            <input
              className="input"
              style={{ width: 210 }}
              placeholder="Търси машина, инв. №, МОЛ..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              onClick={() => navigateByTarget('adm_abc')}
            >
              Ревизия на машини
            </button>
            {can('move_dma', 4) && (
              <button
                type="button"
                className={dmaTab === 'formwork' ? 'btn btn-primary' : 'btn'}
                onClick={() => setFormworkWorkspaceOpen(true)}
              >
                + Кофражен трансфер / Декофриране
              </button>
            )}
            {can('create_dma', 4) && (
              <button
                type="button"
                className={dmaTab === 'formwork' ? 'btn' : 'btn btn-primary'}
                onClick={() => setActionModalOpen(true)}
              >
                + Нов ДМА / Преместване / Сервиз
              </button>
            )}
          </div>
        </div>

        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Актив (Наименование & QR)</th>
                <th>Текуща локация & МОЛ</th>
                <th>Моточасове / Натоварване</th>
                <th>Цена / Сервиз (€)</th>
                <th>Следващ сервиз</th>
                <th>Статус</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((d) => {
                const srvCost = d.serviceHistory.reduce((s, e) => s + e.costEur, 0);
                const overLimit = srvCost > d.priceEur * 0.4;
                const loc =
                  d.locationType === 'site'
                    ? state.sites.find((s) => s.id === d.siteId)?.name || d.siteId
                    : 'Централен склад';
                return (
                  <tr
                    key={d.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'dma', id: d.id })}
                  >
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <EntityThumbnail
                          photoUrl={d.photoUrl}
                          alt={d.name}
                          fallbackText="ДМА"
                          size={36}
                        />
                        <div>
                          <div style={{ fontWeight: 700 }}>
                            {d.name} <OriginBadge origin={d.recordOrigin} />
                          </div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>
                            {d.inventoryNo} · {d.qrCode} · Сер. № {d.serialNumber}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{loc}</div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>МОЛ: {d.responsiblePerson}</div>
                    </td>
                    <td>
                      {d.hoursWorked} м.ч. ({d.utilizationPct}%)
                    </td>
                    <td>
                      <div>{fmtScopedEur(d.priceEur, canSeePrices)}</div>
                      <div style={{ fontSize: 11, color: overLimit ? '#dc2626' : '#64748b' }}>
                        Сервиз: {fmtScopedEur(srvCost, canSeePrices)}
                      </div>
                    </td>
                    <td>{d.nextServiceDate}</td>
                    <td>
                      <span
                        className={`badge ${
                          d.status === 'in_use'
                            ? 'blue'
                            : d.status === 'free'
                              ? 'green'
                              : 'red'
                        }`}
                      >
                        {fmtStatusBg(d.status)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: DMA Action */}
      {actionModalOpen && (
        <div className="modal-backdrop" onClick={() => setActionModalOpen(false)}>
          <div
            className="modal-card erp-drawer-modal"
            style={{ width: 'min(680px, 95vw)', height: 'min(76vh, 620px)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="erp-drawer-head">
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f294a' }}>
                  Управление на ДМА и Механизация
                </h3>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Създаване на ДМА паспорт, QR преместване между обекти или сервизен картон
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setActionModalOpen(false)}
              >
                Затвори
              </button>
            </div>
            <div className="erp-drawer-tabs" role="tablist">
              <button
                type="button"
                className={`erp-drawer-tab ${modalMode === 'create' ? 'active' : ''}`}
                onClick={() => setModalMode('create')}
              >
                Нов ДМА Паспорт
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${modalMode === 'move' ? 'active' : ''}`}
                onClick={() => setModalMode('move')}
              >
                Преместване с QR
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${modalMode === 'service' ? 'active' : ''}`}
                onClick={() => setModalMode('service')}
              >
                Сервизен картон
              </button>
              <button
                type="button"
                className={`erp-drawer-tab ${modalMode === 'rental' ? 'active' : ''}`}
                onClick={() => setModalMode('rental')}
              >
                Вътрешен наем по обект
              </button>
            </div>
            <div className="overlay-body" style={{ overflowY: 'auto', padding: 18 }}>

              {modalMode === 'create' && (
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Инвентарен № *</label>
                    <input
                      className="input"
                      value={createForm.inventoryNo}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, inventoryNo: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Цена (€)</label>
                    <input
                      className="input"
                      type="number"
                      value={createForm.priceEur}
                      onChange={(e) => setCreateForm({ ...createForm, priceEur: e.target.value })}
                    />
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Наименование *</label>
                    <input
                      className="input"
                      placeholder="напр. Виброплоча Wacker Neuson"
                      value={createForm.name}
                      onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-field full">
                    <EntityPhotoUploader
                      uid={storageUid || actorCtx.actorId}
                      folder="dma"
                      recordId={createForm.inventoryNo || 'new-dma'}
                      label="Снимка на машината / ДМА"
                      photoUrl={createForm.photoUrl || undefined}
                      photoStoragePath={createForm.photoStoragePath || undefined}
                      onChange={({ photoUrl, photoStoragePath }) =>
                        setCreateForm((prev) => ({
                          ...prev,
                          photoUrl: photoUrl || '',
                          photoStoragePath: photoStoragePath || '',
                        }))
                      }
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.createDmaAsset(ctx, {
                              ...createForm,
                              priceEur: Number(createForm.priceEur || 0),
                              status: 'free',
                              photoUrl: createForm.photoUrl || undefined,
                              photoStoragePath: createForm.photoStoragePath || undefined,
                            }),
                          'ДМА паспортът е създаден.'
                        );
                        if (res) setActionModalOpen(false);
                      }}
                    >
                      Създай ДМА
                    </button>
                  </div>
                </div>
              )}

              {modalMode === 'move' && (
                <div className="form-grid">
                  <div className="form-field full">
                    <label className="form-label">Избери ДМА</label>
                    <ErpCombobox
                      className="select"
                      value={moveForm.dmaId}
                      onChange={(e) => setMoveForm({ ...moveForm, dmaId: e.target.value })}
                    >
                      {activeDmas.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.inventoryNo})
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Целева локация</label>
                    <ErpCombobox
                      className="select"
                      value={moveForm.targetLocationType}
                      onChange={(e) =>
                        setMoveForm({
                          ...moveForm,
                          targetLocationType: e.target.value as 'warehouse' | 'site',
                        })
                      }
                    >
                      <option value="site">Строителен обект</option>
                      <option value="warehouse">Централен склад</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Нов МОЛ</label>
                    <input
                      className="input"
                      value={moveForm.responsiblePerson}
                      onChange={(e) =>
                        setMoveForm({ ...moveForm, responsiblePerson: e.target.value })
                      }
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) => eng.moveDmaAsset(ctx, moveForm),
                          'Преместването на актива ДМА е записано.'
                        );
                        if (res) setActionModalOpen(false);
                      }}
                    >
                      Потвърди преместването
                    </button>
                  </div>
                </div>
              )}

              {modalMode === 'service' && (() => {
                const targetDma = activeDmas.find((d) => d.id === serviceForm.dmaId);
                const todayStr = new Date().toISOString().slice(0, 10);
                const inWarranty = Boolean(targetDma?.warrantyUntil && targetDma.warrantyUntil >= todayStr);
                const priorSrv = targetDma
                  ? targetDma.serviceHistory.reduce((s, e) => s + e.costEur, 0)
                  : 0;
                const nextPct =
                  targetDma && targetDma.priceEur > 0
                    ? Math.round(((priorSrv + Number(serviceForm.costEur || 0)) / targetDma.priceEur) * 100)
                    : 0;
                return (
                  <div className="form-grid">
                    <div className="form-field full">
                      <label className="form-label">Избери ДМА</label>
                      <ErpCombobox
                        className="select"
                        value={serviceForm.dmaId}
                        onChange={(e) => setServiceForm({ ...serviceForm, dmaId: e.target.value })}
                      >
                        {activeDmas.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.inventoryNo})
                          </option>
                        ))}
                      </ErpCombobox>
                    </div>
                    {targetDma && (inWarranty || nextPct >= 40) && (
                      <div
                        className="form-field full"
                        style={{
                          background: inWarranty || nextPct >= 70 ? '#fef2f2' : '#fffbeb',
                          border: `1px solid ${inWarranty || nextPct >= 70 ? '#fecaca' : '#fcd34d'}`,
                          borderRadius: 8,
                          padding: 10,
                          fontSize: 12,
                        }}
                      >
                        {inWarranty && (
                          <div style={{ fontWeight: 700, color: '#991b1b', marginBottom: 4 }}>
                            АКТИВНА ГАРАНЦИЯ ДО {targetDma.warrantyUntil} - ремонтът е блокиран без основание или профилактика/гаранционен акт!
                          </div>
                        )}
                        {nextPct >= 40 && (
                          <div style={{ fontWeight: 700, color: nextPct >= 70 ? '#dc2626' : '#b45309' }}>
                            Рентабилност ДМА: Кумулативни ремонти {nextPct}% от стойността на актива
                            {nextPct >= 70 ? ' (КРИТИЧНО >70% - предложете брак/подмяна!)' : ' (>40% предупреждение)'}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="form-field">
                      <label className="form-label">Вид обслужване</label>
                      <ErpCombobox
                        className="select"
                        value={serviceForm.serviceKind}
                        onChange={(e) =>
                          setServiceForm({
                            ...serviceForm,
                            serviceKind: e.target.value as 'repair' | 'preventive' | 'warranty_claim',
                          })
                        }
                      >
                        <option value="repair">Платен ремонт (проверка гаранция 4.3)</option>
                        <option value="preventive">Профилактика / ГТП / Смазване</option>
                        <option value="warranty_claim">Гаранционен акт (безплатен)</option>
                      </ErpCombobox>
                    </div>
                    <div className="form-field">
                      <label className="form-label">Извършен ремонт / ТО *</label>
                      <input
                        className="input"
                        placeholder="Смяна на лагери и хидравлично масло"
                        value={serviceForm.description}
                        onChange={(e) =>
                          setServiceForm({ ...serviceForm, description: e.target.value })
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Цена ремонт (€)</label>
                      <input
                        className="input"
                        type="number"
                        value={serviceForm.costEur}
                        onChange={(e) => setServiceForm({ ...serviceForm, costEur: e.target.value })}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Моточасове</label>
                      <input
                        className="input"
                        type="number"
                        value={serviceForm.hoursWorked}
                        onChange={(e) =>
                          setServiceForm({ ...serviceForm, hoursWorked: e.target.value })
                        }
                      />
                    </div>
                    {inWarranty && serviceForm.serviceKind === 'repair' && (
                      <div className="form-field full">
                        <label className="form-label">
                          Изключение по активна гаранция (задължително при платен ремонт)
                        </label>
                        <input
                          className="input"
                          placeholder="Напр. Консуматив извън гаранция / Одобрено от ОКД"
                          value={serviceForm.warrantyOverrideReason}
                          onChange={(e) =>
                            setServiceForm({
                              ...serviceForm,
                              warrantyOverrideReason: e.target.value,
                            })
                          }
                        />
                      </div>
                    )}
                    <div className="erp-form-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={async () => {
                          const res = await runMutation(
                            (eng, ctx) =>
                              eng.addDmaService(ctx, {
                                dmaId: serviceForm.dmaId,
                                description: serviceForm.description,
                                costEur: Number(serviceForm.costEur || 0),
                                hoursWorked: Number(serviceForm.hoursWorked || 0),
                                nextServiceDate: serviceForm.nextServiceDate,
                                performedBy: serviceForm.performedBy,
                                serviceKind: serviceForm.serviceKind,
                                warrantyOverrideReason:
                                  serviceForm.warrantyOverrideReason.trim() || undefined,
                              }),
                            'Сервизният запис е добавен в досието на актива.'
                          );
                          if (res) setActionModalOpen(false);
                        }}
                      >
                        Запиши сервиз
                      </button>
                    </div>
                  </div>
                );
              })()}

              {modalMode === 'rental' && (
                <div className="form-grid">
                  <div className="form-field full">
                    <label className="form-label">Избери ДМА / Кофраж</label>
                    <ErpCombobox
                      className="select"
                      value={rentalForm.dmaId}
                      onChange={(e) => {
                        const picked = activeDmas.find((d) => d.id === e.target.value);
                        setRentalForm({
                          ...rentalForm,
                          dmaId: e.target.value,
                          dailyRateEur:
                            picked?.dailyInternalRateEur !== undefined
                              ? String(picked.dailyInternalRateEur)
                              : rentalForm.dailyRateEur,
                        });
                      }}
                    >
                      {activeDmas.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.inventoryNo})
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Строителен обект</label>
                    <ErpCombobox
                      className="select"
                      value={rentalForm.siteId}
                      onChange={(e) => setRentalForm({ ...rentalForm, siteId: e.target.value })}
                    >
                      {state.sites
                        .filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId))
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code} · {s.name}
                          </option>
                        ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Етап от график (опц.)</label>
                    <ErpCombobox
                      className="select"
                      value={rentalForm.stageId}
                      onChange={(e) => setRentalForm({ ...rentalForm, stageId: e.target.value })}
                    >
                      <option value="">Общ етап за обекта</option>
                      {state.scheduleStages
                        .filter((st) => st.siteId === rentalForm.siteId)
                        .map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.code} · {st.name}
                          </option>
                        ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">От дата *</label>
                    <input
                      type="date"
                      className="input"
                      value={rentalForm.fromDate}
                      onChange={(e) => setRentalForm({ ...rentalForm, fromDate: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">До дата *</label>
                    <input
                      type="date"
                      className="input"
                      value={rentalForm.toDate}
                      onChange={(e) => setRentalForm({ ...rentalForm, toDate: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Вътрешна дневна ставка (€/ден) *</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      className="input"
                      value={rentalForm.dailyRateEur}
                      onChange={(e) =>
                        setRentalForm({ ...rentalForm, dailyRateEur: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Бележка</label>
                    <input
                      className="input"
                      value={rentalForm.notes}
                      onChange={(e) => setRentalForm({ ...rentalForm, notes: e.target.value })}
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.bookInternalEquipmentRental(ctx, {
                              dmaId: rentalForm.dmaId,
                              siteId: rentalForm.siteId,
                              stageId: rentalForm.stageId || undefined,
                              fromDate: rentalForm.fromDate,
                              toDate: rentalForm.toDate,
                              dailyRateEur: Number(rentalForm.dailyRateEur || 0),
                              notes: rentalForm.notes,
                            }),
                          'Вътрешният наем е начислен в себестойността на обекта.'
                        );
                        if (res) setActionModalOpen(false);
                      }}
                    >
                      Начисли вътрешен наем по обект
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 5. CONCRETE, REBAR & AI CAMERAS VIEW
 * ========================================================================== */

export function ConcreteAndCamerasView({
  mode,
  subTab,
}: {
  mode: 'concrete' | 'cameras';
  subTab?: string;
}) {
  const { state, selectedSiteId, can, busy, setDrawer, runMutation } = useErp();
  const [camZoneFilter, setCamZoneFilter] = useState<'all' | 'bird_eye'>('all');
  const [camQuickSiteId, setCamQuickSiteId] = useState<string>('all');

  const defaultSite = defaultSiteIdForScope(selectedSiteId, state.sites);
  const [search, setSearch] = useState('');
  const [concreteTab, setConcreteTab] = useState<'concrete' | 'rebar'>(
    subTab === 'con_rebar' ? 'rebar' : 'concrete'
  );
  const [concreteFilter, setConcreteFilter] = useState<'all' | 'awaiting' | 'risk'>('all');
  const [camFilter, setCamFilter] = useState<'all' | 'matched' | 'awaiting' | 'mismatch'>('all');

  // Full-page Acumatica Workspaces & Lab Sample modal
  const [concreteWorkspaceOpen, setConcreteWorkspaceOpen] = useState(false);
  const [sampleBatchId, setSampleBatchId] = useState<string | null>(null);
  const [sampleForm, setSampleForm] = useState({
    day: '7' as '7' | '28',
    targetMpa: '30',
    actualMpa: '33.5',
  });

  const [rebarWorkspaceOpen, setRebarWorkspaceOpen] = useState(false);

  const [simCamModalOpen, setSimCamModalOpen] = useState(false);
  const [camSimForm, setCamSimForm] = useState<{
    siteId: string;
    gate: string;
    directionZone: AnprDirectionZone;
    eventType: AnprEventType;
    plate: string;
    orderId: string;
    recognizedLoad: string;
    snapshotLabel: string;
    photoName?: string;
    photoDataUrl?: string;
    notes: string;
  }>(() => {
    const gates = ANPR_GATES_BY_SITE[defaultSite] || ANPR_GATES_BY_SITE['SITE-AV01'];
    return {
      siteId: defaultSite,
      gate: gates[0] || 'Портал 1 - Главна рампа',
      directionZone: 'unloading_ramp',
      eventType: 'unloading_no_doc',
      plate: 'CB 4821 KP',
      orderId: 'NONE',
      recognizedLoad: 'Арматура B500B · ~8.5 т (разтоварване на рампа)',
      snapshotLabel: 'Рампа: Разтоварване на товар без активна разписка',
      notes: '',
    };
  });

  const q = search.trim().toLowerCase();

  if (mode === 'cameras') {
    const normalizedCamEvents = state.cameraEvents.map((rawEv) =>
      normalizeCameraEventStructured(rawEv, state.orders, state.deliveries)
    );
    const camEvents = normalizedCamEvents.filter((ev) => {
      if (!matchesErpScope(selectedSiteId, ev.siteId, ev.warehouseId)) return false;
      if (selectedSiteId === 'all' && camQuickSiteId !== 'all') {
        if (camQuickSiteId === 'WH-CS') {
          if (ev.warehouseId !== 'WH-CS') return false;
        } else if (ev.siteId !== camQuickSiteId) {
          return false;
        }
      }
      if (camFilter === 'matched' && ev.status !== 'matched') return false;
      if (camFilter === 'awaiting' && ev.status !== 'awaiting_video') return false;
      if (camFilter === 'mismatch' && ev.status !== 'mismatch') return false;
      if (
        camZoneFilter === 'bird_eye' &&
        !ev.gate.toLowerCase().includes('птичи') &&
        !ev.gate.toLowerCase().includes('панорам') &&
        !ev.gate.toLowerCase().includes('кулокран') &&
        !ev.eventTitle.toLowerCase().includes('птичи')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        ev.eventTitle.toLowerCase().includes(q) ||
        ev.plate.toLowerCase().includes(q) ||
        ev.gate.toLowerCase().includes(q) ||
        ev.recognizedLoad.toLowerCase().includes(q)
      );
    });

    const effectiveContactsSiteId =
      selectedSiteId !== 'all'
        ? selectedSiteId
        : camQuickSiteId !== 'all'
          ? camQuickSiteId
          : null;
    const activeScopeContacts = effectiveContactsSiteId
      ? resolveSiteResponsibleContacts(state, effectiveContactsSiteId)
      : null;
    const formSiteContacts = resolveSiteResponsibleContacts(state, camSimForm.siteId);
    const formSiteGates =
      ANPR_GATES_BY_SITE[camSimForm.siteId] || ANPR_GATES_BY_SITE['SITE-AV01'];
    const formSiteOrders = state.orders.filter(
      (o) =>
        !o.archived &&
        (camSimForm.siteId === 'WH-CS' ||
          o.siteId === camSimForm.siteId ||
          (o.siteIds || []).includes(camSimForm.siteId))
    );
    const detectedOwner = resolveKnownVehicleOwner(camSimForm.plate, state);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="kpi-grid">
          <div
            className={`kpi-card clickable ${camFilter === 'all' ? 'active' : ''}`}
            onClick={() => setCamFilter('all')}
          >
            <div className="kpi-top">
              <span>Периметър и камери</span>
              <span className="badge blue">Портал</span>
            </div>
            <div className="kpi-val">{normalizedCamEvents.length}</div>
            <div className="kpi-sub">Автоматично разпознаване на регистрационни номера</div>
          </div>
          <div
            className={`kpi-card clickable ${camFilter === 'matched' ? 'active' : ''}`}
            onClick={() => setCamFilter('matched')}
          >
            <div className="kpi-top">
              <span>Верифицирани (Съвпадат)</span>
              <span className="badge green">Потвърдено</span>
            </div>
            <div className="kpi-val">
              {normalizedCamEvents.filter((e) => e.status === 'matched').length}
            </div>
            <div className="kpi-sub">Свързани с поръчка и разписка</div>
          </div>
          <div
            className={`kpi-card clickable ${camFilter === 'awaiting' ? 'active' : ''}`}
            onClick={() => setCamFilter('awaiting')}
          >
            <div className="kpi-top">
              <span>Чакащи видео преглед</span>
              <span className="badge amber">Опашка</span>
            </div>
            <div className="kpi-val">
              {normalizedCamEvents.filter((e) => e.status === 'awaiting_video').length}
            </div>
            <div className="kpi-sub">За проверка с домакина на рампата</div>
          </div>
          <div
            className={`kpi-card clickable ${camFilter === 'mismatch' ? 'active' : ''}`}
            onClick={() => setCamFilter('mismatch')}
          >
            <div className="kpi-top">
              <span>Аларми / Отклонения</span>
              <span className="badge red">Критични</span>
            </div>
            <div className="kpi-val">
              {normalizedCamEvents.filter((e) => e.status === 'mismatch').length}
            </div>
            <div className="kpi-sub">Разтоварване без документ / несъответствие</div>
          </div>
        </div>

        {/* Лента „Отговорници на обекта“ — НЕ се заковава на OBJ-001 при избрани „Всички обекти“ */}
        {activeScopeContacts ? (
          <div className="erp-site-contacts-box">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: '#1e3a8a', textTransform: 'uppercase' }}>
                  Отговорници на обекта (Бърза реакция) · {activeScopeContacts.siteCode} · {activeScopeContacts.siteName}
                </span>
                {selectedSiteId === 'all' && (
                  <div style={{ width: 230 }}>
                    <ErpCombobox
                      size="sm"
                      searchable={false}
                      value={camQuickSiteId}
                      onChange={(e) => setCamQuickSiteId(e.target.value)}
                    >
                      <option value="all">Всички обекти (скрий лентата)</option>
                      {state.sites
                        .filter((s) => !s.archived)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code} · {s.name}
                          </option>
                        ))}
                      <option value="WH-CS">WH-CS · Централен склад</option>
                    </ErpCombobox>
                  </div>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: '#0f172a' }}>
                Домакин ({activeScopeContacts.warehouseCode}):{' '}
                <strong>{activeScopeContacts.storekeeper.name}</strong> ({activeScopeContacts.storekeeper.jobTitle}) · ТР:{' '}
                <strong>{activeScopeContacts.technicalManager.name}</strong>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a
                className="erp-call-pill"
                href={`tel:${activeScopeContacts.storekeeper.phone.replace(/\s+/g, '')}`}
              >
                <ErpIcon name="warehouse" size={14} />
                <span>Домакин: {activeScopeContacts.storekeeper.phone}</span>
              </a>
              <a
                className="erp-call-pill"
                href={`tel:${activeScopeContacts.technicalManager.phone.replace(/\s+/g, '')}`}
              >
                <ErpIcon name="user" size={14} />
                <span>ТР: {activeScopeContacts.technicalManager.phone}</span>
              </a>
            </div>
          </div>
        ) : (
          <div
            className="erp-site-contacts-box"
            style={{ padding: '9px 14px', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <div style={{ fontSize: 12.5, color: '#1e3a8a', fontWeight: 700 }}>
              Отговорници на обекта (Бърза връзка): изберете конкретен обект за директни телефони на Домакина и ТР
            </div>
            <div style={{ width: 250 }}>
              <ErpCombobox
                size="sm"
                searchable={false}
                value={camQuickSiteId}
                onChange={(e) => setCamQuickSiteId(e.target.value)}
              >
                <option value="all">Всички обекти (не е избран)</option>
                {state.sites
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                <option value="WH-CS">WH-CS · Централен склад</option>
              </ErpCombobox>
            </div>
          </div>
        )}

        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">
              Периметър, портални бариери и видео-контрол на доставките ({camEvents.length})
            </h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {can('verify_camera_event', 6) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setSimCamModalOpen(true)}
                >
                  + Симулирай портално събитие
                </button>
              )}
            </div>
          </div>
          <div className="erp-filter-strip">
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${camZoneFilter === 'all' ? 'active' : ''}`}
                onClick={() => setCamZoneFilter('all')}
              >
                Всички камери
              </button>
              <button
                type="button"
                className={`filter-pill ${camZoneFilter === 'bird_eye' ? 'active' : ''}`}
                onClick={() => setCamZoneFilter('bird_eye')}
              >
                Птичи поглед
              </button>
            </div>
            <input
              className="input"
              style={{ width: 240 }}
              placeholder="Търси рег. номер, портал, товар..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="table-wrap" style={{ overflowX: 'auto' }}>
            <table className="erp-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ minWidth: 150 }}>Събитие / Време</th>
                  <th style={{ minWidth: 145 }}>МПС / Собственик</th>
                  <th style={{ minWidth: 165 }}>Обект / Портал и зона</th>
                  <th style={{ minWidth: 195 }}>Разпознат товар / Документ</th>
                  <th style={{ minWidth: 105 }}>Статус</th>
                  <th style={{ minWidth: 215, textAlign: 'right' }}>Действие</th>
                </tr>
              </thead>
              <tbody>
                {camEvents.map((ev) => {
                  const rowContacts = resolveSiteResponsibleContacts(
                    state,
                    ev.warehouseId === 'WH-CS' ? 'WH-CS' : ev.siteId
                  );
                  const linkedOrd = ev.orderId
                    ? state.orders.find((o) => o.id === ev.orderId || o.code === ev.orderId)
                    : undefined;
                  const deliveryCodeBg = formatDeliveryCodeBg(ev.deliveryId, state.deliveries);
                  return (
                    <tr
                      key={ev.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'camera', id: ev.id })}
                    >
                      <td>
                        <div className="erp-item-title">{ev.eventTitle}</div>
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          {formatBgTimestamp(ev.timestamp)} · Точност {ev.confidencePct}%
                        </div>
                        {ev.photoDataUrl && (
                          <div style={{ marginTop: 4 }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={ev.photoDataUrl}
                              alt={ev.photoName || ev.plate}
                              style={{
                                width: 52,
                                height: 34,
                                objectFit: 'cover',
                                borderRadius: 4,
                                border: '1px solid #cbd5e1',
                              }}
                            />
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge slate" style={{ fontFamily: 'monospace', fontSize: 12 }}>
                          {ev.plate}
                        </span>
                        <div style={{ fontSize: 11, color: '#475569', marginTop: 3 }}>
                          {ev.knownVehicleOwner || resolveKnownVehicleOwner(ev.plate, state)}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                          {rowContacts.siteCode} · {rowContacts.siteName}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                          {ev.gate} ·{' '}
                          <span className="badge blue" style={{ fontSize: 10 }}>
                            {formatDirectionZoneBg(ev.directionZone)}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          Домакин: {rowContacts.storekeeper.name}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{ev.recognizedLoad}</div>
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          {ev.mismatchType === 'no_document' || ev.hasDocument === false ? (
                            <span className="badge red">Няма документ / поръчка</span>
                          ) : linkedOrd ? (
                            <span>Поръчка: <strong>{linkedOrd.code}</strong></span>
                          ) : deliveryCodeBg ? (
                            <span>Доставка: <strong>{deliveryCodeBg}</strong></span>
                          ) : (
                            <span>{ev.expectedSummary || 'По график на обекта'}</span>
                          )}
                        </div>
                        {ev.status === 'mismatch' && ev.deviationSummary && (
                          <div style={{ fontSize: 11, color: '#b91c1c', fontWeight: 600, marginTop: 2 }}>
                            {ev.deviationSummary}
                          </div>
                        )}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            ev.status === 'matched'
                              ? 'green'
                              : ev.status === 'mismatch'
                                ? 'red'
                                : 'amber'
                          }`}
                        >
                          {fmtStatusBg(ev.status)}
                        </span>
                      </td>
                      <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right' }}>
                        <div
                          style={{
                            display: 'inline-flex',
                            gap: 4,
                            flexWrap: 'nowrap',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '0 8px', height: 28, fontSize: 11.5, whiteSpace: 'nowrap' }}
                            onClick={() => setDrawer({ kind: 'camera', id: ev.id })}
                          >
                            Преглед
                          </button>
                          <a
                            className="btn btn-sm"
                            style={{ padding: '0 8px', height: 28, fontSize: 11.5, whiteSpace: 'nowrap' }}
                            href={`tel:${rowContacts.storekeeper.phone.replace(/\s+/g, '')}`}
                            title={`Домакин: ${rowContacts.storekeeper.name} (${rowContacts.storekeeper.phone}) · ТР: ${rowContacts.technicalManager.name} (${rowContacts.technicalManager.phone})`}
                          >
                            Обади се
                          </a>
                          {can('verify_camera_event', 6) && (
                            <>
                              {ev.status !== 'mismatch' && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  style={{ padding: '0 8px', height: 28, fontSize: 11.5, whiteSpace: 'nowrap' }}
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation(
                                      (eng, ctx) =>
                                        eng.escalateCameraEventToAlarm(ctx, {
                                          cameraEventId: ev.id,
                                        }),
                                      `Събитието (${ev.plate}) е ескалирано в „Аларми и отклонения“.`
                                    )
                                  }
                                >
                                  Ескалирай
                                </button>
                              )}
                              {ev.status !== 'matched' && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  style={{ padding: '0 8px', height: 28, fontSize: 11.5, whiteSpace: 'nowrap' }}
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation(
                                      (eng, ctx) =>
                                        eng.verifyCameraEvent(ctx, {
                                          cameraEventId: ev.id,
                                          status: 'matched' as ErpCameraEvent['status'],
                                        }),
                                      'Камерното събитие е потвърдено.'
                                    )
                                  }
                                >
                                  Потвърди
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* MODAL: Full Operational ANPR / Video Event Simulator */}
        {simCamModalOpen && (
          <div className="modal-backdrop" onClick={() => setSimCamModalOpen(false)}>
            <div
              className="modal-card"
              style={{ width: 'min(740px, 95vw)', maxWidth: 740 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overlay-head">
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f294a' }}>
                    Симулирай портално / видео събитие на бариера или рампа
                  </h3>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    Автоматична проверка на регистрационен номер, поръчка и директна връзка с домакина и ТР на обекта
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSimCamModalOpen(false)}
                >
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Строителен обект / Централен склад *</label>
                    <ErpCombobox
                      value={camSimForm.siteId}
                      onChange={(e) => {
                        const nextSite = e.target.value;
                        const nextGates =
                          ANPR_GATES_BY_SITE[nextSite] || ANPR_GATES_BY_SITE['SITE-AV01'];
                        setCamSimForm((prev) => ({
                          ...prev,
                          siteId: nextSite,
                          gate: nextGates[0] || prev.gate,
                        }));
                      }}
                    >
                      {state.sites
                        .filter((s) => !s.archived)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code} · {s.name}
                          </option>
                        ))}
                      <option value="WH-CS">WH-CS · Централен склад (Враждебна)</option>
                    </ErpCombobox>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Портал / Камера *</label>
                    <ErpCombobox
                      searchable={false}
                      value={camSimForm.gate}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({ ...prev, gate: e.target.value }))
                      }
                    >
                      {formSiteGates.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Посока / Зона *</label>
                    <ErpCombobox
                      searchable={false}
                      value={camSimForm.directionZone}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({
                          ...prev,
                          directionZone: e.target.value as AnprDirectionZone,
                        }))
                      }
                    >
                      <option value="entry">Вход (Портал / Бариера)</option>
                      <option value="unloading_ramp">Рампа за разтоварване</option>
                      <option value="exit">Изход (Напускане на обект)</option>
                    </ErpCombobox>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Тип събитие *</label>
                    <ErpCombobox
                      searchable={false}
                      value={camSimForm.eventType}
                      onChange={(e) => {
                        const nextType = e.target.value as AnprEventType;
                        setCamSimForm((prev) => ({
                          ...prev,
                          eventType: nextType,
                          orderId:
                            nextType === 'unloading_no_doc'
                              ? 'NONE'
                              : prev.orderId === 'NONE' && formSiteOrders[0]
                                ? formSiteOrders[0].id
                                : prev.orderId,
                        }));
                      }}
                    >
                      <option value="regular_delivery">Редовна доставка по поръчка</option>
                      <option value="transport_exit">Изход транспорт / контейнер</option>
                      <option value="unloading_no_doc">
                        АЛАРМА: Разтоварване на рампа БЕЗ документ
                      </option>
                      <option value="load_mismatch">
                        АЛАРМА: Несъответствие в товара
                      </option>
                      <option value="after_hours_entry">
                        АЛАРМА: Влизане в извънработно време
                      </option>
                    </ErpCombobox>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Рег. номер (ANPR) *</label>
                    <input
                      className="input"
                      placeholder="Напр. CB 4821 KP"
                      value={camSimForm.plate}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({ ...prev, plate: e.target.value }))
                      }
                    />
                    <div style={{ fontSize: 11, color: '#1e40af', fontWeight: 600, marginTop: 3 }}>
                      Авто-проверка: {detectedOwner}
                    </div>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Свързана поръчка / Разписка</label>
                    <ErpCombobox
                      searchable={false}
                      value={camSimForm.orderId}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({
                          ...prev,
                          orderId: e.target.value,
                          eventType:
                            e.target.value === 'NONE' ? 'unloading_no_doc' : prev.eventType,
                        }))
                      }
                    >
                      <option value="NONE">
                        Няма / Без документ (автоматична червена аларма)
                      </option>
                      {formSiteOrders.map((o) => {
                        const sup = state.suppliers.find((s) => s.id === o.supplierId);
                        return (
                          <option key={o.id} value={o.id}>
                            {o.code} · {sup?.name || o.supplierId} (€{o.totalAmountEur.toLocaleString('bg-BG')})
                          </option>
                        );
                      })}
                    </ErpCombobox>
                  </div>

                  <div className="form-field">
                    <label className="form-label">Разпознат товар / Приблизително к-во</label>
                    <input
                      className="input"
                      placeholder="Напр. Арматура B500B · 8.4 т / 18 палета вата"
                      value={camSimForm.recognizedLoad}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({ ...prev, recognizedLoad: e.target.value }))
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label className="form-label">Описание / Забележка</label>
                    <input
                      className="input"
                      placeholder="Допълнителна бележка от охрана или видео..."
                      value={camSimForm.snapshotLabel}
                      onChange={(e) =>
                        setCamSimForm((prev) => ({
                          ...prev,
                          snapshotLabel: e.target.value,
                          notes: e.target.value,
                        }))
                      }
                    />
                  </div>

                  {/* Photo attachment with <canvas> compression */}
                  <div className="form-field full">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <label
                        className="btn btn-sm"
                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <ErpIcon name="cam" size={14} />
                        <span>
                          {camSimForm.photoDataUrl
                            ? `Кадър: ${camSimForm.photoName}`
                            : 'Прикачи кадър / снимка от камера'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          style={{ display: 'none' }}
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const compressed = await compressImageFileToDataUrl(f, 800, 0.65);
                            setCamSimForm((prev) => ({
                              ...prev,
                              photoName: f.name,
                              photoDataUrl: compressed,
                            }));
                            e.target.value = '';
                          }}
                        />
                      </label>
                      {camSimForm.photoDataUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={camSimForm.photoDataUrl}
                          alt={camSimForm.photoName || 'ANPR кадър'}
                          style={{
                            width: 64,
                            height: 44,
                            objectFit: 'cover',
                            borderRadius: 5,
                            border: '1px solid #cbd5e1',
                          }}
                        />
                      )}
                    </div>
                  </div>

                  {/* Automatic Block inside Form: Отговорници на избрания обект (Бърза реакция) */}
                  <div className="form-field full">
                    <div className="erp-site-contacts-box">
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 800, color: '#1e3a8a', textTransform: 'uppercase' }}>
                          Отговорници на обекта (Бърза реакция) · {formSiteContacts.siteCode} · {formSiteContacts.siteName}
                        </div>
                        <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>
                          Домакин ({formSiteContacts.warehouseCode}):{' '}
                          <strong>{formSiteContacts.storekeeper.name}</strong> · Техн. ръководител:{' '}
                          <strong>{formSiteContacts.technicalManager.name}</strong>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <a
                          className="erp-call-pill"
                          href={`tel:${formSiteContacts.storekeeper.phone.replace(/\s+/g, '')}`}
                        >
                          <ErpIcon name="warehouse" size={13} />
                          <span>Домакин: {formSiteContacts.storekeeper.phone}</span>
                        </a>
                        <a
                          className="erp-call-pill"
                          href={`tel:${formSiteContacts.technicalManager.phone.replace(/\s+/g, '')}`}
                        >
                          <ErpIcon name="user" size={13} />
                          <span>ТР: {formSiteContacts.technicalManager.phone}</span>
                        </a>
                      </div>
                    </div>
                  </div>

                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setSimCamModalOpen(false)}
                    >
                      Отказ
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const isNoDoc =
                          camSimForm.orderId === 'NONE' ||
                          camSimForm.eventType === 'unloading_no_doc';
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.recordCameraEvent(ctx, {
                              siteId: camSimForm.siteId,
                              warehouseId:
                                camSimForm.siteId === 'WH-CS'
                                  ? 'WH-CS'
                                  : state.sites.find((s) => s.id === camSimForm.siteId)?.warehouseId,
                              gate: camSimForm.gate,
                              directionZone: camSimForm.directionZone,
                              eventType: camSimForm.eventType,
                              plate: camSimForm.plate,
                              orderId: camSimForm.orderId,
                              hasDocument: !isNoDoc,
                              hasOpenTabletDoc: !isNoDoc,
                              recognizedLoad: camSimForm.recognizedLoad,
                              snapshotLabel: camSimForm.snapshotLabel,
                              photoName: camSimForm.photoName,
                              photoDataUrl: camSimForm.photoDataUrl,
                              notes: camSimForm.notes,
                            }),
                          isNoDoc
                            ? `КРИТИЧНА АЛАРМА ANPR (${camSimForm.plate}): Разтоварване без документ е регистрирано и изпратено в Аларми.`
                            : `ANPR събитие (${camSimForm.plate}) е регистрирано успешно.`
                        );
                        if (res) setSimCamModalOpen(false);
                      }}
                    >
                      Регистрирай ANPR събитие
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // MODE === 'concrete' (CONCRETE BATCHES + REBAR/SCRAP)
  const batches = state.concreteBatches.filter((b) => {
    if (!matchesErpScope(selectedSiteId, b.siteId)) return false;
    if (concreteFilter === 'awaiting' && b.status !== 'awaiting_sample' && b.status !== 'in_lab')
      return false;
    if (concreteFilter === 'risk' && b.status !== 'risk') return false;
    if (!q) return true;
    return (
      b.batchCode.toLowerCase().includes(q) ||
      b.levelLabel.toLowerCase().includes(q) ||
      b.truckPlate.toLowerCase().includes(q)
    );
  });

  const rebarRows = state.rebarScrap.filter(
    (r) =>
      matchesErpScope(selectedSiteId, r.siteId) &&
      (!q ||
        r.code.toLowerCase().includes(q) ||
        r.specLabel.toLowerCase().includes(q) ||
        (r.weighbridgeTicketNo || '').toLowerCase().includes(q))
  );

  if (concreteWorkspaceOpen) {
    return <ConcreteBatchWorkspace onBack={() => setConcreteWorkspaceOpen(false)} />;
  }
  if (rebarWorkspaceOpen) {
    return <RebarScrapWorkspace onBack={() => setRebarWorkspaceOpen(false)} />;
  }

  return (
    <div>
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${concreteTab === 'concrete' && concreteFilter === 'all' ? 'active' : ''}`}
          onClick={() => {
            setConcreteTab('concrete');
            setConcreteFilter('all');
          }}
        >
          <div className="kpi-top">
            <span>Партиди бетон (м³)</span>
            <span className="badge blue">Тройна проверка</span>
          </div>
          <div className="kpi-val">
            {state.concreteBatches.reduce((s, b) => s + b.volumeM3, 0)} м³
          </div>
          <div className="kpi-sub">{state.concreteBatches.length} бетоновоза</div>
        </div>
        <div
          className={`kpi-card clickable ${concreteTab === 'concrete' && concreteFilter === 'awaiting' ? 'active' : ''}`}
          onClick={() => {
            setConcreteTab('concrete');
            setConcreteFilter('awaiting');
          }}
        >
          <div className="kpi-top">
            <span>Чакащи лаб. проба (7 / 28 д.)</span>
            <span className="badge amber">Лаборатория</span>
          </div>
          <div className="kpi-val">
            {
              state.concreteBatches.filter(
                (b) => b.status === 'awaiting_sample' || b.status === 'in_lab'
              ).length
            }
          </div>
          <div className="kpi-sub">Контрол якост на натиск (MPa)</div>
        </div>
        <div
          className={`kpi-card clickable ${concreteTab === 'concrete' && concreteFilter === 'risk' ? 'active' : ''}`}
          onClick={() => {
            setConcreteTab('concrete');
            setConcreteFilter('risk');
          }}
        >
          <div className="kpi-top">
            <span>Рискови / Разминаване кубаж</span>
            <span className="badge red">ПТО срещу Помпа</span>
          </div>
          <div className="kpi-val">
            {state.concreteBatches.filter((b) => b.status === 'risk').length}
          </div>
          <div className="kpi-sub">Отклонение в количество или якост</div>
        </div>
        <div
          className={`kpi-card clickable ${concreteTab === 'rebar' ? 'active' : ''}`}
          onClick={() => setConcreteTab('rebar')}
        >
          <div className="kpi-top">
            <span>Арматура & Скрап / Контейнери</span>
            <span className="badge slate">Контрол</span>
          </div>
          <div className="kpi-val">{state.rebarScrap.length}</div>
          <div className="kpi-sub">Баланс Ф8–Ф32 и кантарни бележки</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div className="filter-pills">
            <button
              type="button"
              className={`filter-pill ${concreteTab === 'concrete' ? 'active' : ''}`}
              onClick={() => setConcreteTab('concrete')}
            >
              Бетон и Лабораторни проби ({batches.length})
            </button>
            <button
              type="button"
              className={`filter-pill ${concreteTab === 'rebar' ? 'active' : ''}`}
              onClick={() => setConcreteTab('rebar')}
            >
              Арматура, Скрап и Отпадък ({rebarRows.length})
            </button>
          </div>
          <div className="toolbar">
            <input
              className="input"
              style={{ width: 210 }}
              placeholder="Търси партида, кота, бележка..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {concreteTab === 'concrete' && can('create_concrete_batch', 5) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setConcreteWorkspaceOpen(true)}
              >
                + Нова партида бетон
              </button>
            )}
            {concreteTab === 'rebar' && can('create_rebar_scrap', 5) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setRebarWorkspaceOpen(true)}
              >
                + Нов протокол Скрап / Арматура
              </button>
            )}
          </div>
        </div>

        {concreteTab === 'concrete' ? (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Партида / Клас & Кота</th>
                  <th>Обект</th>
                  <th>ПТО План / Помпа</th>
                  <th>Бетоновоз</th>
                  <th>Проби 7д / 28д (MPa)</th>
                  <th>Статус</th>
                  <th>Действие</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr
                    key={b.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'concrete', id: b.id })}
                  >
                    <td>
                      <div style={{ fontWeight: 700 }}>
                        {b.grade} - {b.levelLabel}
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Код: {b.batchCode} · {b.deliveredAt.slice(0, 10)}
                      </div>
                    </td>
                    <td>{state.sites.find((s) => s.id === b.siteId)?.name || b.siteId}</td>
                    <td style={{ fontWeight: 600 }}>
                      {b.tripleVerify.ptoPlannedM3} м³ / {b.tripleVerify.sitePumpM3} м³
                    </td>
                    <td>{b.truckPlate}</td>
                    <td style={{ fontSize: 12 }}>
                      {b.sample7Day ? `7д: ${b.sample7Day.actualMpa} MPa` : '7д: -'} ·{' '}
                      {b.sample28Day ? `28д: ${b.sample28Day.actualMpa} MPa` : '28д: -'}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          b.status === 'verified'
                            ? 'green'
                            : b.status === 'risk'
                              ? 'red'
                              : 'amber'
                        }`}
                      >
                        {fmtStatusBg(b.status)}
                      </span>
                    </td>
                    <td>
                      {can('record_concrete_sample', 5) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSampleBatchId(b.id);
                          }}
                        >
                          + Лаб. проба
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div>
            {(() => {
              const rebarOnly = rebarRows.filter((r) => r.kind === 'rebar_balance');
              const totDesign = rebarOnly.reduce((s, r) => s + r.designTons, 0);
              const totDeliv = rebarOnly.reduce((s, r) => s + r.deliveredTons, 0);
              const totInst = rebarOnly.reduce((s, r) => s + r.installedTons, 0);
              const totScrap = rebarRows.reduce((s, r) => s + r.scrapTons, 0);
              const varianceTons = Number((totDeliv - totInst - totScrap).toFixed(2));
              return (
                <div
                  style={{
                    margin: '0 16px 12px',
                    padding: '10px 14px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 14,
                    fontSize: 12.5,
                  }}
                >
                  <span>
                    <strong>Теоретично Ф8–Ф32 (КСС):</strong> {totDesign.toFixed(1)} т
                  </span>
                  <span>
                    <strong>Доставено (Кантар):</strong> {totDeliv.toFixed(1)} т
                  </span>
                  <span>
                    <strong>Вложено (Арм. двор):</strong> {totInst.toFixed(1)} т
                  </span>
                  <span>
                    <strong>Извозен скрап / отпадък:</strong> {totScrap.toFixed(1)} т
                  </span>
                  <span style={{ fontWeight: 700, color: varianceTons < 0 ? '#dc2626' : '#15803d' }}>
                    Неотчетен баланс: {varianceTons > 0 ? `+${varianceTons}` : varianceTons} т
                  </span>
                </div>
              );
            })()}
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Протокол № / Ф8–Ф32</th>
                    <th>Обект</th>
                    <th>Теория КСС (т)</th>
                    <th>Доставено (т)</th>
                    <th>Вложено (т)</th>
                    <th>Баланс / Разлика</th>
                    <th>Скрап & Кантар</th>
                    <th>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {rebarRows.map((r) => {
                    const diffTons = Number((r.deliveredTons - r.installedTons - r.scrapTons).toFixed(2));
                    return (
                      <tr
                        key={r.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'rebar', id: r.id })}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{r.specLabel}</div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>Код: {r.code}</div>
                        </td>
                        <td>{state.sites.find((s) => s.id === r.siteId)?.name || r.siteId}</td>
                        <td>{r.designTons} т</td>
                        <td style={{ fontWeight: 600 }}>{r.deliveredTons} т</td>
                        <td>{r.installedTons} т</td>
                        <td style={{ fontWeight: 700, color: diffTons < -0.5 ? '#dc2626' : '#0f172a' }}>
                          {diffTons > 0 ? `+${diffTons}` : diffTons} т
                        </td>
                        <td>
                          <strong>{r.scrapTons} т</strong>{' '}
                          {r.weighbridgeTicketNo ? `(${r.weighbridgeTicketNo})` : ''}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              r.status === 'confirmed' ? 'green' : 'amber'
                            }`}
                          >
                            {fmtStatusBg(r.status)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* MODAL: Concrete Lab Sample */}
      {sampleBatchId && (
        <div className="modal-backdrop" onClick={() => setSampleBatchId(null)}>
          <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="erp-drawer-head">
              <h3 style={{ margin: 0, fontSize: 15, color: '#0f294a', fontWeight: 800 }}>Лабораторна проба бетон</h3>
              <button type="button" className="btn btn-sm" onClick={() => setSampleBatchId(null)}>
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-grid">
                <div className="form-field full">
                  <label className="form-label">Период</label>
                  <ErpCombobox
                    className="select"
                    value={sampleForm.day}
                    onChange={(e) =>
                      setSampleForm({ ...sampleForm, day: e.target.value as '7' | '28' })
                    }
                  >
                    <option value="7">7-дневна проба</option>
                    <option value="28">28-дневна финална проба</option>
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Изискуема MPa</label>
                  <input
                    className="input"
                    type="number"
                    value={sampleForm.targetMpa}
                    onChange={(e) => setSampleForm({ ...sampleForm, targetMpa: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Реална MPa</label>
                  <input
                    className="input"
                    type="number"
                    value={sampleForm.actualMpa}
                    onChange={(e) => setSampleForm({ ...sampleForm, actualMpa: e.target.value })}
                  />
                </div>
                <div className="erp-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      const res = await runMutation(
                        (eng, ctx) =>
                          eng.recordConcreteLabSample(ctx, {
                            batchId: sampleBatchId,
                            day: Number(sampleForm.day) as 7 | 28,
                            targetMpa: Number(sampleForm.targetMpa || 30),
                            actualMpa: Number(sampleForm.actualMpa || 30),
                          }),
                        'Резултатът от лабораторията е записан.'
                      );
                      if (res) setSampleBatchId(null);
                    }}
                  >
                    Запиши резултата
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
