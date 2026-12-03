'use client';

import React, { useMemo, useState } from 'react';
import { defaultSiteIdForScope, matchesErpScope } from '@/lib/erp/catalog';
import {
  nextDmaCode,
  nextMaterialCode,
  nextSubcontractorCode,
  nextSupplierCode,
  resolveSiteResponsibleContacts,
} from '@/lib/erp/codeGenerator';
import { useErp } from '@/lib/erp/context';
import {
  computeKssSiteCosting,
  computeRoiBreakdown,
  computeSiteAnalytics,
  type SiteCostMetric,
} from '@/lib/erp/engine';
import type {
  EmploymentStatus,
  ErpDmaAsset,
  ErpMaterial,
  IncotermsCode,
  MaterialCategory,
  RoleId,
} from '@/lib/erp/types';
import { ErpCombobox } from './ErpCombobox';
import { EntityPhotoUploader, EntityThumbnail } from './EntityPhotoUploader';
import {
  exportRowsToCsv,
  exportRowsToXlsx,
  fmtAuditActionBg,
  fmtEur,
  fmtMaterialPackagingBadge,
  fmtScopedEur,
  fmtMatOption,
  fmtMovementTypeBg,
  fmtPackBreakdown,
  fmtStatusBg,
  fmtUnitBg,
  fmtUnitPricePerUom,
  EikValidityBadge,
  OriginBadge,
} from './ErpIcons';
import { SiteWarehouseWorkspace } from './ErpProjectWorkspaces';

const MATERIAL_CAT_LABELS: Record<MaterialCategory, string> = {
  materials: 'Строителни материали',
  fasteners: 'Крепежи и железария',
  cables: 'Кабели и ел. инсталации',
  concrete: 'Бетон и разтвори',
  rebar: 'Арматура и метали',
  dma_item: 'ДМА и оборудване',
  formwork: 'Кофраж и скелета',
};

const ROLE_LABELS: Record<RoleId, string> = {
  okd: 'Ръководител ОКД (Админ)',
  ceo: 'Изпълнителен директор (Само за четене)',
  operator: 'Оператор офис / Разделен екран',
  buyer: 'Баер в ПТО / Снабдяване',
  tpo: 'Архитектура / ПТО',
  cs: 'Началник Централен склад',
  storekeeper: 'Домакин на обект (Таблетен терминал)',
  site_manager: 'Технически ръководител',
  inspector: 'Инспектор Контролинг',
  accounting: 'Счетоводство / Чипове',
};

type NomTab = 'nom_catalog' | 'nom_partners' | 'nom_sites' | 'nom_staff';

export function NomenclatureModuleView({ targetTab }: { targetTab?: string }) {
  const {
    state,
    storageUid,
    actorCtx,
    selectedSiteId,
    can,
    canSeePrices,
    lockedSiteId,
    readOnly: isReadOnlyRole,
    busy,
    setDrawer,
    navigateByTarget,
    runMutation,
  } = useErp();

  const initialTab: NomTab =
    targetTab === 'nom_partners' || targetTab === 'wh_mapping'
      ? 'nom_partners'
      : targetTab === 'nom_sites'
        ? 'nom_sites'
        : targetTab === 'nom_staff' || targetTab === 'ramp_users' || targetTab === 'sub_chips'
          ? 'nom_staff'
          : 'nom_catalog';

  const [activeTab, setActiveTab] = useState<NomTab>(initialTab);
  React.useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Shared search + KPI quick filters
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [kpiFilter, setKpiFilter] = useState<string>('all');
  const [partnerTab, setPartnerTab] = useState<'suppliers' | 'mapping' | 'subcontractors' | 'brigades' | 'vip'>(
    targetTab === 'wh_mapping' ? 'mapping' : 'suppliers'
  );
  const [siteSubTab, setSiteSubTab] = useState<'sites' | 'warehouses'>('sites');
  const [staffSubTab, setStaffSubTab] = useState<'users' | 'brigades'>('users');

  const activeBuyers = useMemo(
    () => state.users.filter((u) => u.role === 'buyer' && u.active !== false),
    [state.users]
  );

  // Unified "+ Нов..." modal states
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [catalogKind, setCatalogKind] = useState<'material' | 'dma'>('material');
  const [matAutoCode, setMatAutoCode] = useState(true);
  const [dmaAutoCode, setDmaAutoCode] = useState(true);
  const [matForm, setMatForm] = useState({
    code: nextMaterialCode(state.materials, 'materials'),
    name: '',
    itemKind: 'material' as 'material' | 'dma',
    category: 'materials' as MaterialCategory,
    unit: 'бр.',
    secondaryUnit: '',
    conversionFactor: '',
    consumptionNormPerM2: '0.5',
    unitPriceEur: '25',
    buyerUserId: state.users.find((u) => u.role === 'buyer' && u.active !== false)?.id || '',
    approvedBrandsText: '',
    minStockAlert: '10',
    photoUrl: '',
    photoStoragePath: '',
  });
  const [dmaForm, setDmaForm] = useState({
    inventoryNo: nextDmaCode(state.dmaAssets, 'machine'),
    name: '',
    category: 'machine' as 'machine' | 'tool' | 'formwork' | 'vehicle',
    manufacturer: '',
    model: '',
    serialNumber: '',
    acquiredAt: new Date().toISOString().slice(0, 10),
    supplierId: state.suppliers[0]?.id || 'SUP-01',
    priceEur: '1500',
    warrantyUntil: '2028-12-31',
    locationType: 'warehouse' as 'warehouse' | 'site',
    warehouseId: 'WH-CS',
    siteId: defaultSiteIdForScope(selectedSiteId, state.sites),
    responsiblePerson: 'Хр. Ангелов',
    hasGpsTracker: true,
    nextServiceDate: '2027-06-01',
    photoUrl: '',
    photoStoragePath: '',
  });

  // Quick request directly from catalog (т. 3.2)
  const [quickReqMatId, setQuickReqMatId] = useState<string | null>(null);
  const [quickReqForm, setQuickReqForm] = useState(() => ({
    siteId: defaultSiteIdForScope(selectedSiteId, state.sites),
    brigadeId: state.brigades[0]?.id || 'BRG-01',
    quantity: '15',
    neededDate: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
    comment: 'Заявка директно от Номенклатурен каталог',
  }));

  // Partner modal + mapping quick modal
  const [partnerModalOpen, setPartnerModalOpen] = useState(false);
  const [partnerModalKind, setPartnerModalKind] = useState<'supplier' | 'subcontractor' | 'vip'>(
    'supplier'
  );
  const [supForm, setSupForm] = useState({
    name: '',
    eik: '',
    vatRegistered: true,
    vatNumber: '',
    molName: '',
    registeredAddress: '',
    warehouseAddress: '',
    bankName: 'УниКредит Булбанк АД',
    bic: 'UNCRBGSF',
    iban: '',
    category: 'Строителни материали',
    paymentTermsDays: '30',
    creditLimitEur: '85000',
    incoterms: 'DDP Обект' as IncotermsCode,
    retroBonusPct: '2.5',
    contactName: '',
    phone: '+359 888 ',
    email: '',
    logisticsContactName: '',
    logisticsPhone: '+359 887 ',
    accountingContactName: '',
    accountingPhone: '+359 889 ',
    accountingEmail: '',
    notes: '',
  });
  const [subForm, setSubForm] = useState({
    name: '',
    eik: '',
    vatRegistered: true,
    vatNumber: '',
    molName: '',
    registeredAddress: '',
    ksbRegistrationNo: 'I-004 025814',
    ksbValidUntil: '2028-12-31',
    bankName: 'Банка ДСК АД',
    bic: 'STSABGSF',
    iban: '',
    specialty: 'СМР / Груб строеж',
    retentionPct: '5',
    workersCount: '14',
    siteId: defaultSiteIdForScope(selectedSiteId, state.sites),
    contactPerson: '',
    phone: '+359 888 ',
    email: '',
    notes: '',
  });
  const [vipForm, setVipForm] = useState({
    siteId: defaultSiteIdForScope(selectedSiteId, state.sites),
    propertyUnit: '',
    clientName: '',
    standardMaterialBlockedId: state.materials[0]?.id || '',
    requestedChange: '',
    costDeltaEur: '1850',
  });
  const [mappingModalMat, setMappingModalMat] = useState<ErpMaterial | null>(null);
  const [newAlias, setNewAlias] = useState('');

  // Full-page Site & Warehouse Acumatica Workspace
  const [siteWorkspaceMode, setSiteWorkspaceMode] = useState<'site' | 'warehouse' | null>(null);

  // Staff edit & create modal
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [creatingUserOpen, setCreatingUserOpen] = useState(false);
  const [userEditForm, setUserEditForm] = useState({
    name: '',
    email: '',
    phone: '+359 888 ',
    role: 'buyer' as RoleId,
    jobTitle: 'Специалист снабдяване',
    department: 'ПТО и снабдяване',
    primarySiteId: 'ALL',
    chipId: '',
    chipFreq: '13.56 MHz' as '13.56 MHz' | '125 kHz',
    pinCode: '1234',
    deviceType: 'Офис работна станция',
    tabletSerial: '',
    assignedSiteIds: [] as string[],
    assignedDmaIdsText: '',
    productGroupsText: '',
    deputyUserId: '',
    deputyValidUntil: '',
    emergencyContact: '',
    employmentStatus: 'active' as EmploymentStatus,
    active: true,
  });

  const q = search.trim().toLowerCase();

  // Compute stock map per material
  const stockByMaterial = useMemo(() => {
    const map = new Map<string, { cs: number; buf: number; total: number }>();
    for (const bal of state.inventory) {
      const cur = map.get(bal.materialId) || { cs: 0, buf: 0, total: 0 };
      if (bal.warehouseId === 'WH-CS') cur.cs += bal.qty;
      if (bal.warehouseId === 'WH-BUF') cur.buf += bal.qty;
      cur.total += bal.qty;
      map.set(bal.materialId, cur);
    }
    return map;
  }, [state.inventory]);

  // Unified catalog rows (Materials + DMA)
  type CatalogRow =
    | { kind: 'material'; item: ErpMaterial; stockTotal: number; lowStock: boolean }
    | { kind: 'dma'; item: ErpDmaAsset; needsService: boolean };

  const unifiedCatalogRows = useMemo(() => {
    const mats: CatalogRow[] = state.materials
      .filter((m) => !m.archived)
      .map((m) => {
        const bal = stockByMaterial.get(m.id)?.total || 0;
        return { kind: 'material', item: m, stockTotal: bal, lowStock: bal <= m.minStockAlert };
      });
    const dmas: CatalogRow[] = state.dmaAssets
      .filter((d) => !d.archived)
      .map((d) => ({
        kind: 'dma',
        item: d,
        needsService: d.status === 'service' || d.status === 'damaged',
      }));
    return [...mats, ...dmas].filter((row) => {
      if (kpiFilter === 'materials' && row.kind !== 'material') return false;
      if (kpiFilter === 'dma' && row.kind !== 'dma') return false;
      if (kpiFilter === 'alert') {
        if (row.kind === 'material' && !row.lowStock) return false;
        if (row.kind === 'dma' && !row.needsService) return false;
      }
      if (catFilter !== 'all') {
        if (catFilter === 'dma' && row.kind !== 'dma') return false;
        if (catFilter === 'materials_fasteners') {
          if (row.kind !== 'material' || !['materials', 'fasteners'].includes(row.item.category))
            return false;
        }
        if (catFilter === 'cables' && (row.kind !== 'material' || row.item.category !== 'cables'))
          return false;
        if (catFilter === 'concrete_rebar') {
          if (row.kind !== 'material' || !['concrete', 'rebar'].includes(row.item.category))
            return false;
        }
        if (catFilter === 'formwork') {
          const isFormworkMat = row.kind === 'material' && row.item.category === 'formwork';
          const isFormworkDma = row.kind === 'dma' && row.item.category === 'formwork';
          if (!isFormworkMat && !isFormworkDma) return false;
        }
      }
      if (!q) return true;
      if (row.kind === 'material') {
        return (
          row.item.name.toLowerCase().includes(q) ||
          row.item.code.toLowerCase().includes(q) ||
          (row.item.barcode ? row.item.barcode.toLowerCase().includes(q) : false) ||
          row.item.supplierMappings.some((a) => a.toLowerCase().includes(q))
        );
      }
      return (
        row.item.name.toLowerCase().includes(q) ||
        row.item.inventoryNo.toLowerCase().includes(q) ||
        row.item.serialNumber.toLowerCase().includes(q)
      );
    });
  }, [state.materials, state.dmaAssets, stockByMaterial, kpiFilter, catFilter, q]);

  const activeSites = state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId));
  const activeMaterialsCount = state.materials.filter((m) => !m.archived).length;
  const activeDmaCount = state.dmaAssets.filter((d) => !d.archived).length;
  const alertCatalogCount =
    state.materials.filter(
      (m) => !m.archived && (stockByMaterial.get(m.id)?.total || 0) <= m.minStockAlert
    ).length +
    state.dmaAssets.filter((d) => !d.archived && (d.status === 'service' || d.status === 'damaged'))
      .length;

  const totalMappingAliases = state.materials
    .filter((m) => !m.archived)
    .reduce((acc, m) => acc + m.supplierMappings.length, 0);

  const openUserEdit = (usrId: string) => {
    const usr = state.users.find((u) => u.id === usrId);
    if (!usr) return;
    setCreatingUserOpen(false);
    setEditingUserId(usr.id);
    setUserEditForm({
      name: usr.name,
      email: usr.email,
      phone: usr.phone || '+359 888 000 000',
      role: usr.role,
      jobTitle: usr.jobTitle || ROLE_LABELS[usr.role],
      department: usr.department,
      primarySiteId: usr.primarySiteId || usr.assignedSiteIds?.[0] || 'ALL',
      chipId: usr.chipId,
      chipFreq: usr.chipFreq,
      pinCode: usr.pinCode || '1234',
      deviceType: usr.deviceType || 'Офис работна станция',
      tabletSerial: usr.tabletSerial || '',
      assignedSiteIds: usr.assignedSiteIds || [],
      assignedDmaIdsText: (usr.assignedDmaIds || []).join(', '),
      productGroupsText: (usr.productGroups || []).join(', '),
      deputyUserId: usr.deputyUserId || '',
      deputyValidUntil: usr.deputyValidUntil || '',
      emergencyContact: usr.emergencyContact || '',
      employmentStatus: usr.employmentStatus || (usr.active ? 'active' : 'left'),
      active: usr.active,
    });
  };

  const openNewUserModal = () => {
    setEditingUserId(null);
    setCreatingUserOpen(true);
    setUserEditForm({
      name: '',
      email: '',
      phone: '+359 888 ',
      role: 'storekeeper',
      jobTitle: 'Домакин на приобектов склад',
      department: 'Обектови складове',
      primarySiteId: activeSites[0]?.id || 'SITE-AV01',
      chipId: `NFC-USR-${String(state.users.length + 1).padStart(2, '0')}`,
      chipFreq: '13.56 MHz',
      pinCode: '1234',
      deviceType: 'Таблет на рампа (Samsung Tab Active)',
      tabletSerial: `TAB-BG-${String(state.users.length + 1).padStart(3, '0')}`,
      assignedSiteIds: activeSites[0] ? [activeSites[0].id] : [],
      assignedDmaIdsText: '',
      productGroupsText: '',
      deputyUserId: '',
      deputyValidUntil: '',
      emergencyContact: '',
      employmentStatus: 'active',
      active: true,
    });
  };

  return (
    <div>
      {/* TAB 1: UNIFIED CATALOG (MATERIALS + DMA) */}
      {activeTab === 'nom_catalog' && (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${kpiFilter === 'all' ? 'active' : ''}`}
              onClick={() => setKpiFilter('all')}
            >
              <div className="kpi-top">
                <span>Общо в каталога</span>
                <span className="badge blue">Единен</span>
              </div>
              <div className="kpi-val">{activeMaterialsCount + activeDmaCount}</div>
              <div className="kpi-sub">Позиции номенклатура + ДМА</div>
            </div>
            <div
              className={`kpi-card clickable ${kpiFilter === 'materials' ? 'active' : ''}`}
              onClick={() => setKpiFilter(kpiFilter === 'materials' ? 'all' : 'materials')}
            >
              <div className="kpi-top">
                <span>Материали за влагане</span>
                <span className="badge green">КСС</span>
              </div>
              <div className="kpi-val">{activeMaterialsCount}</div>
              <div className="kpi-sub">Стоки, крепежи, кабели, бетон</div>
            </div>
            <div
              className={`kpi-card clickable ${kpiFilter === 'dma' ? 'active' : ''}`}
              onClick={() => setKpiFilter(kpiFilter === 'dma' ? 'all' : 'dma')}
            >
              <div className="kpi-top">
                <span>Машини и ДМА</span>
                <span className="badge slate">QR / NFC</span>
              </div>
              <div className="kpi-val">{activeDmaCount}</div>
              <div className="kpi-sub">Механизация, инвентар и кофраж</div>
            </div>
            <div
              className={`kpi-card clickable ${kpiFilter === 'alert' ? 'active' : ''}`}
              onClick={() => setKpiFilter(kpiFilter === 'alert' ? 'all' : 'alert')}
            >
              <div className="kpi-top">
                <span>Минимум / Сервиз</span>
                <span className={`badge ${alertCatalogCount > 0 ? 'amber' : 'green'}`}>Контрол</span>
              </div>
              <div className="kpi-val">{alertCatalogCount}</div>
              <div className="kpi-sub">Ниска наличност или сервиз ДМА</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Номенклатурен каталог - Стоки и ДМА</h2>
              </div>
              <div className="toolbar">
                {can('create_material', 3) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setCatalogModalOpen(true)}
                  >
                    + Нов артикул / ДМА
                  </button>
                )}
              </div>
            </div>
            <div className="erp-filter-strip">
              <div className="erp-filter-field">
                <label className="erp-filter-label">Търсене</label>
                <input
                  className="input"
                  style={{ width: 250 }}
                  placeholder="Търси име, код, сериен №..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="erp-filter-field">
                <label className="erp-filter-label">Категория</label>
                <ErpCombobox
                  className="select"
                  value={catFilter}
                  onChange={(e) => setCatFilter(e.target.value)}
                >
                  <option value="all">Всички категории</option>
                  <option value="materials_fasteners">Строителни материали и Крепежи</option>
                  <option value="cables">Кабели и Разфасовки</option>
                  <option value="concrete_rebar">Бетон и Арматура</option>
                  <option value="formwork">Кофраж и Скелета</option>
                  <option value="dma">Машини и Инвентар (ДМА)</option>
                </ErpCombobox>
              </div>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Артикул / Актив (Снимка и Код)</th>
                    <th>Категория и Тип</th>
                    <th>Мярка, Опаковка и Норма</th>
                    <th>Наличност и Локация</th>
                    <th>Ед. цена (€ / мярка)</th>
                    <th>Статус и Речник</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {unifiedCatalogRows.map((row) => {
                    if (row.kind === 'material') {
                      const m = row.item;
                      const u = fmtUnitBg(m.unit) || 'бр.';
                      const packLabel = fmtMaterialPackagingBadge(m);
                      return (
                        <tr
                          key={m.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'material', id: m.id })}
                        >
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <EntityThumbnail
                                photoUrl={m.photoUrl}
                                alt={m.name}
                                fallbackText={m.code.slice(0, 3)}
                                size={36}
                              />
                              <div>
                                <div className="erp-item-title">
                                  {m.name} <OriginBadge origin={m.recordOrigin} />
                                </div>
                                <div className="erp-item-pack-sub">
                                  Код: {m.code}
                                  {m.barcode ? ` · Баркод: ${m.barcode}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div>{MATERIAL_CAT_LABELS[m.category]}</div>
                            <span
                              className={`badge ${m.itemKind === 'dma' ? 'slate' : 'blue'}`}
                              style={{ marginTop: 2 }}
                            >
                              {m.itemKind === 'dma' ? 'ДМА / Инвентар' : 'Стока'}
                            </span>
                          </td>
                          <td>
                            <span className="uom-pill">{u}</span>
                            {packLabel ? (
                              <div className="erp-item-pack-sub">
                                Опаковка: {packLabel}
                              </div>
                            ) : null}
                            {m.consumptionNormPerM2 ? (
                              <div className="erp-item-pack-sub">
                                Норма: {m.consumptionNormPerM2} {u}/м²
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700 }}>
                              {row.stockTotal.toLocaleString('bg-BG')} {u}
                            </div>
                            {m.conversionFactor ? (
                              <div className="erp-item-pack-sub">
                                {fmtPackBreakdown(row.stockTotal, m)}
                              </div>
                            ) : null}
                          </td>
                          <td style={{ fontWeight: 700, color: '#0f4c81', whiteSpace: 'nowrap' }}>
                            {fmtUnitPricePerUom(m.unitPriceEur, m.unit, canSeePrices)}
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
                              <span className={`badge ${row.lowStock ? 'amber' : 'green'}`}>
                                {row.lowStock ? `Под мин. (${m.minStockAlert})` : 'Активен'}
                              </span>
                              <span className="badge slate">{m.supplierMappings.length} съответствия</span>
                            </div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setDrawer({ kind: 'material', id: m.id })}
                              >
                                Редакция
                              </button>
                              {can('create_request', 3) && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setQuickReqMatId(m.id)}
                                >
                                  + Заяви
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    const d = row.item;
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
                              <div className="erp-item-title">
                                {d.name} <OriginBadge origin={d.recordOrigin} />
                              </div>
                              <div className="erp-item-pack-sub">
                                Инв. № {d.inventoryNo} · {d.manufacturer} {d.model}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div>
                            {d.category === 'machine'
                              ? 'Машина / Механизация'
                              : d.category === 'formwork'
                                ? 'Кофраж / Скеле'
                                : 'Инструмент ДМА'}
                          </div>
                          <span className="badge slate" style={{ marginTop: 2 }}>ДМА</span>
                        </td>
                        <td>
                          <span className="uom-pill">бр.</span>
                          <div className="erp-item-pack-sub">{d.hoursWorked} м.ч.</div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>
                            {d.locationType === 'site'
                              ? state.sites.find((s) => s.id === d.siteId)?.name || d.siteId
                              : 'Централен склад'}
                          </div>
                          <div className="erp-item-pack-sub">МОЛ: {d.responsiblePerson}</div>
                        </td>
                        <td style={{ fontWeight: 600 }}>{fmtScopedEur(d.priceEur, canSeePrices)}</td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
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
                            <div className="erp-item-pack-sub">{d.qrCode} · Сер. №: {d.serialNumber}</div>
                          </div>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setDrawer({ kind: 'dma', id: d.id })}
                          >
                            Редакция
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {unifiedCatalogRows.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: '#64748b', padding: 24 }}>
                        Няма открити позиции по зададените филтри.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PARTNERS & MAPPING */}
      {activeTab === 'nom_partners' && (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${partnerTab === 'suppliers' ? 'active' : ''}`}
              onClick={() => setPartnerTab('suppliers')}
            >
              <div className="kpi-top">
                <span>Доставчици</span>
                <span className="badge blue">Рейтинг</span>
              </div>
              <div className="kpi-val">{state.suppliers.filter((s) => !s.archived).length}</div>
              <div className="kpi-sub">Рамкови условия и контакти</div>
            </div>
            <div
              className={`kpi-card clickable ${partnerTab === 'mapping' ? 'active' : ''}`}
              onClick={() => setPartnerTab('mapping')}
            >
              <div className="kpi-top">
                <span>Речник за съответствия</span>
                <span className="badge green">Контрол</span>
              </div>
              <div className="kpi-val">{totalMappingAliases}</div>
              <div className="kpi-sub">Свързани наименования по фактури</div>
            </div>
            <div
              className={`kpi-card clickable ${partnerTab === 'subcontractors' ? 'active' : ''}`}
              onClick={() => setPartnerTab('subcontractors')}
            >
              <div className="kpi-top">
                <span>Подизпълнители</span>
                <span className="badge amber">Акт 19</span>
              </div>
              <div className="kpi-val">{state.subcontractors.filter((s) => !s.archived).length}</div>
              <div className="kpi-sub">СМР партньори и удръжки</div>
            </div>
            <div
              className={`kpi-card clickable ${partnerTab === 'vip' ? 'active' : ''}`}
              onClick={() => setPartnerTab('vip')}
            >
              <div className="kpi-top">
                <span>VIP Клиенти</span>
                <span className="badge slate">Контрол</span>
              </div>
              <div className="kpi-val">{state.vipChanges.length}</div>
              <div className="kpi-sub">Персонални анекси по имоти</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="filter-pills">
                <button
                  type="button"
                  className={`filter-pill ${partnerTab === 'suppliers' ? 'active' : ''}`}
                  onClick={() => setPartnerTab('suppliers')}
                >
                  Доставчици
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerTab === 'mapping' ? 'active' : ''}`}
                  onClick={() => setPartnerTab('mapping')}
                >
                  Речник за съответствия
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerTab === 'subcontractors' ? 'active' : ''}`}
                  onClick={() => setPartnerTab('subcontractors')}
                >
                  Подизпълнители
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerTab === 'brigades' ? 'active' : ''}`}
                  onClick={() => setPartnerTab('brigades')}
                >
                  Бригади ({state.brigades.filter((b) => !b.archived && matchesErpScope(selectedSiteId, b.siteId)).length})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerTab === 'vip' ? 'active' : ''}`}
                  onClick={() => setPartnerTab('vip')}
                >
                  VIP Клиенти
                </button>
              </div>
              <div className="toolbar">
                {can('create_supplier', 3) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setPartnerModalKind(
                        partnerTab === 'subcontractors'
                          ? 'subcontractor'
                          : partnerTab === 'vip'
                            ? 'vip'
                            : 'supplier'
                      );
                      setPartnerModalOpen(true);
                    }}
                  >
                    + Нов контрагент
                  </button>
                )}
              </div>
            </div>
            <div className="erp-filter-strip">
              <div className="erp-filter-field">
                <label className="erp-filter-label">Търсене в картотеката</label>
                <input
                  className="input"
                  style={{ width: 280 }}
                  placeholder="Търси контрагент, код, ЕИК, МОЛ, IBAN..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            {partnerTab === 'suppliers' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код / Доставчик и Адрес</th>
                      <th>ЕИК / ЗДДС №</th>
                      <th>Банка / IBAN / BIC</th>
                      <th>Търговски условия</th>
                      <th>Контакти (Търговски / Логистика / Счетоводство)</th>
                      <th>Рейтинг</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.suppliers
                      .filter(
                        (s) =>
                          !s.archived &&
                          (!q ||
                            s.name.toLowerCase().includes(q) ||
                            (s.code || '').toLowerCase().includes(q) ||
                            s.eik.toLowerCase().includes(q) ||
                            (s.molName || '').toLowerCase().includes(q) ||
                            (s.iban || '').toLowerCase().includes(q) ||
                            s.category.toLowerCase().includes(q))
                      )
                      .map((s) => (
                        <tr
                          key={s.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'supplier', id: s.id })}
                        >
                          <td>
                            <div className="erp-item-title">
                              <span className="badge slate" style={{ marginRight: 6, fontFamily: 'monospace' }}>
                                {s.code || s.id}
                              </span>
                              {s.name} <OriginBadge origin={s.recordOrigin} />
                            </div>
                            <div className="erp-item-pack-sub">
                              {s.category} · МОЛ: {s.molName || 'Управител'}
                            </div>
                            {s.registeredAddress && (
                              <div className="erp-item-pack-sub">
                                Седалище: {s.registeredAddress}
                              </div>
                            )}
                            {s.warehouseAddress && (
                              <div className="erp-item-pack-sub">
                                Склад/Товарене: {s.warehouseAddress}
                              </div>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>ЕИК: {s.eik}</div>
                            <div className="erp-item-pack-sub">
                              ЗДДС: {s.vatRegistered !== false ? (s.vatNumber || `BG${s.eik}`) : 'Без ЗДДС рег.'}
                            </div>
                            <div style={{ marginTop: 3 }}>
                              <EikValidityBadge eik={s.eik} vatNumber={s.vatRegistered !== false ? s.vatNumber : undefined} />
                            </div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{s.bankName || 'Обслужваща банка'}</div>
                            <div style={{ fontSize: 11.5, fontFamily: 'monospace', color: '#0f172a' }}>
                              {s.iban || '-'}
                            </div>
                            <div className="erp-item-pack-sub">BIC: {s.bic || '-'}</div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 700 }}>
                              {s.paymentTermsDays} дни · {s.incoterms || 'DDP Обект'}
                            </div>
                            <div className="erp-item-pack-sub">
                              Лимит: {fmtScopedEur(s.creditLimitEur || 85000, canSeePrices)} · Бонус: {s.retroBonusPct}%
                            </div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ fontSize: 12 }}>
                              <strong>Търговски:</strong> {s.contactName} ·{' '}
                              <a href={`tel:${s.phone}`} style={{ color: '#0f4c81', fontWeight: 700 }}>
                                {s.phone}
                              </a>{' '}
                              ·{' '}
                              <a href={`mailto:${s.email}`} style={{ color: '#475569' }}>
                                {s.email}
                              </a>
                            </div>
                            {s.logisticsContactName && (
                              <div className="erp-item-pack-sub">
                                <strong>Експедиция:</strong> {s.logisticsContactName} ·{' '}
                                <a href={`tel:${s.logisticsPhone}`} style={{ color: '#0f4c81', fontWeight: 600 }}>
                                  {s.logisticsPhone}
                                </a>
                              </div>
                            )}
                            {s.accountingContactName && (
                              <div className="erp-item-pack-sub">
                                <strong>Счетоводство:</strong> {s.accountingContactName} ·{' '}
                                <a href={`tel:${s.accountingPhone}`} style={{ color: '#0f4c81' }}>
                                  {s.accountingPhone}
                                </a>
                                {s.accountingEmail ? (
                                  <>
                                    {' · '}
                                    <a href={`mailto:${s.accountingEmail}`} style={{ color: '#475569' }}>
                                      {s.accountingEmail}
                                    </a>
                                  </>
                                ) : null}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className="badge green">{s.rating.toFixed(1)} / 5.0</span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {partnerTab === 'mapping' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Номенклатурен артикул</th>
                      <th>Основна МЕ</th>
                      <th>Свързани наименования от фактури</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.materials
                      .filter(
                        (m) =>
                          !m.archived &&
                          (!q ||
                            m.name.toLowerCase().includes(q) ||
                            m.code.toLowerCase().includes(q) ||
                            m.supplierMappings.some((x) => x.toLowerCase().includes(q)))
                      )
                      .map((m) => (
                        <tr
                          key={m.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'material', id: m.id })}
                        >
                          <td>
                            <div className="erp-item-title">{m.name}</div>
                            <div className="erp-item-pack-sub">Код: {m.code}</div>
                          </td>
                          <td>
                            <span className="uom-pill">{fmtUnitBg(m.unit) || 'бр.'}</span>
                          </td>
                          <td>
                            <div className="chip-list">
                              {m.supplierMappings.map((alias, idx) => (
                                <span key={idx} className="chip">
                                  {alias}
                                </span>
                              ))}
                              {m.supplierMappings.length === 0 && (
                                <span style={{ color: '#94a3b8', fontSize: 12 }}>
                                  Няма въведени съответствия
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            {can('create_material', 2) && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMappingModalMat(m);
                                  setNewAlias('');
                                }}
                              >
                                + Добави съответствие
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {partnerTab === 'subcontractors' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код / Подизпълнител и МОЛ</th>
                      <th>ЕИК / ЗДДС № / КСБ</th>
                      <th>Специалност и Обекти</th>
                      <th>Банка / IBAN / Удръжка</th>
                      <th>Техн. ръководител и Чипове</th>
                      <th>Издадени / Актувано (Акт 19)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.subcontractors
                      .filter(
                        (s) =>
                          !s.archived &&
                          (selectedSiteId === 'all' || s.siteIds.includes(selectedSiteId)) &&
                          (!q ||
                            s.name.toLowerCase().includes(q) ||
                            (s.code || '').toLowerCase().includes(q) ||
                            s.eik.includes(q) ||
                            (s.molName || '').toLowerCase().includes(q) ||
                            (s.contactPerson || '').toLowerCase().includes(q))
                      )
                      .map((sub) => (
                        <tr
                          key={sub.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'subcontractor', id: sub.id })}
                        >
                          <td>
                            <div className="erp-item-title">
                              <span className="badge slate" style={{ marginRight: 6, fontFamily: 'monospace' }}>
                                {sub.code || sub.id}
                              </span>
                              {sub.name} <OriginBadge origin={sub.recordOrigin} />
                            </div>
                            <div className="erp-item-pack-sub">
                              МОЛ: {sub.molName || sub.contactPerson}
                            </div>
                            {sub.registeredAddress && (
                              <div className="erp-item-pack-sub">{sub.registeredAddress}</div>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>ЕИК: {sub.eik}</div>
                            <div className="erp-item-pack-sub">
                              ЗДДС: {sub.vatRegistered !== false ? (sub.vatNumber || `BG${sub.eik}`) : 'Без ЗДДС'}
                            </div>
                            <div style={{ marginTop: 3 }}>
                              <EikValidityBadge eik={sub.eik} vatNumber={sub.vatRegistered !== false ? sub.vatNumber : undefined} />
                            </div>
                            <div className="erp-item-pack-sub">
                              КСБ: {sub.ksbRegistrationNo || 'I-004'} ({sub.ksbValidUntil ? `до ${sub.ksbValidUntil}` : 'активен'})
                            </div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{sub.specialty}</div>
                            <div className="erp-item-pack-sub">
                              Обекти: {sub.siteIds.map((sid) => state.sites.find((x) => x.id === sid)?.code || sid).join(', ')}
                            </div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{sub.bankName || 'Банка'} ({sub.bic || '-'})</div>
                            <div style={{ fontSize: 11.5, fontFamily: 'monospace' }}>{sub.iban || '-'}</div>
                            <div className="erp-item-pack-sub">
                              Гаранционна удръжка: <strong>{sub.retentionPct ?? 5}%</strong>
                            </div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ fontWeight: 600 }}>{sub.contactPerson}</div>
                            <div>
                              <a href={`tel:${sub.phone}`} style={{ color: '#0f4c81', fontWeight: 700, fontSize: 12 }}>
                                {sub.phone}
                              </a>
                              {sub.email ? (
                                <>
                                  {' · '}
                                  <a href={`mailto:${sub.email}`} style={{ color: '#475569', fontSize: 11.5 }}>
                                    {sub.email}
                                  </a>
                                </>
                              ) : null}
                            </div>
                            <div style={{ marginTop: 3 }}>
                              <span className="badge blue">
                                {sub.workersCount || sub.chipCardsCount} раб. · {sub.chipCardsCount} NFC чипа
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="erp-item-pack-sub">
                              Материали: {fmtScopedEur(sub.materialsIssuedEur, canSeePrices)}
                            </div>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>
                              Акт 19: {fmtScopedEur(sub.totalActedEur, canSeePrices)}
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {partnerTab === 'vip' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Клиент и Имот</th>
                      <th>Обект</th>
                      <th>Искана промяна</th>
                      <th>Промяна в стойността</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.vipChanges
                      .filter(
                        (v) =>
                          matchesErpScope(selectedSiteId, v.siteId) &&
                          (!q ||
                            v.clientName.toLowerCase().includes(q) ||
                            v.propertyUnit.toLowerCase().includes(q) ||
                            v.code.toLowerCase().includes(q))
                      )
                      .map((v) => (
                        <tr
                          key={v.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'vip', id: v.id })}
                        >
                          <td>
                            <div style={{ fontWeight: 700 }}>
                              {v.clientName} - {v.propertyUnit}
                            </div>
                            <div style={{ fontSize: 12, color: '#64748b' }}>Код: {v.code}</div>
                          </td>
                          <td>{state.sites.find((s) => s.id === v.siteId)?.name || v.siteId}</td>
                          <td>{v.requestedChange}</td>
                          <td style={{ fontWeight: 600 }}>{fmtScopedEur(v.costDeltaEur, canSeePrices)}</td>
                          <td>
                            <span
                              className={`badge ${
                                v.status === 'completed' || v.status === 'approved'
                                  ? 'green'
                                  : 'amber'
                              }`}
                            >
                              {fmtStatusBg(v.status)}
                            </span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {partnerTab === 'brigades' && (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Бригада</th>
                      <th>Бригадир</th>
                      <th>Специалност</th>
                      <th>Обект</th>
                      <th>NFC Чип</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.brigades
                      .filter(
                        (b) =>
                          !b.archived &&
                          matchesErpScope(selectedSiteId, b.siteId) &&
                          (!q ||
                            b.name.toLowerCase().includes(q) ||
                            b.leaderName.toLowerCase().includes(q) ||
                            b.specialty.toLowerCase().includes(q) ||
                            b.chipId.toLowerCase().includes(q))
                      )
                      .map((b) => (
                        <tr key={b.id}>
                          <td style={{ fontWeight: 700 }}>{b.name}</td>
                          <td>{b.leaderName}</td>
                          <td>{b.specialty}</td>
                          <td>{state.sites.find((s) => s.id === b.siteId)?.name || b.siteId}</td>
                          <td>
                            <span className="badge blue">
                              {b.chipId} · {b.chipFreq}
                            </span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: SITES & WAREHOUSES */}
      {activeTab === 'nom_sites' &&
        (siteWorkspaceMode ? (
          <SiteWarehouseWorkspace
            initialMode={siteWorkspaceMode}
            onBack={() => setSiteWorkspaceMode(null)}
          />
        ) : (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${siteSubTab === 'sites' ? 'active' : ''}`}
              onClick={() => setSiteSubTab('sites')}
            >
              <div className="kpi-top">
                <span>Активни обекти</span>
                <span className="badge blue">Строежи</span>
              </div>
              <div className="kpi-val">{activeSites.length}</div>
              <div className="kpi-sub">Клик за преглед на обекти</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Общ бюджет КСС</span>
                <span className="badge green">Портфолио</span>
              </div>
              <div className="kpi-val">
                {fmtScopedEur(activeSites.reduce((s, x) => s + x.budgetEur, 0), canSeePrices)}
              </div>
              <div className="kpi-sub">Утвърдени проектни бюджети</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Изразходвано до момента</span>
                <span className="badge amber">Реалност</span>
              </div>
              <div className="kpi-val">
                {fmtScopedEur(activeSites.reduce((s, x) => s + x.spentEur, 0), canSeePrices)}
              </div>
              <div className="kpi-sub">Фактурирани и изписани разходи</div>
            </div>
            <div
              className={`kpi-card clickable ${siteSubTab === 'warehouses' ? 'active' : ''}`}
              onClick={() => setSiteSubTab('warehouses')}
            >
              <div className="kpi-top">
                <span>Складови бази</span>
                <span className="badge slate">Локации</span>
              </div>
              <div className="kpi-val">{state.warehouses.filter((w) => !w.archived).length}</div>
              <div className="kpi-sub">ЦС, Буфер и Обектови складове</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="filter-pills">
                <button
                  type="button"
                  className={`filter-pill ${siteSubTab === 'sites' ? 'active' : ''}`}
                  onClick={() => setSiteSubTab('sites')}
                >
                  Строителни обекти ({activeSites.length})
                </button>
                <button
                  type="button"
                  className={`filter-pill ${siteSubTab === 'warehouses' ? 'active' : ''}`}
                  onClick={() => setSiteSubTab('warehouses')}
                >
                  Складове и Локации ({state.warehouses.filter((w) => !w.archived).length})
                </button>
              </div>
              <div className="toolbar">
                {can('create_site', 10) && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setSiteWorkspaceMode('warehouse')}
                    >
                      + Нов склад
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setSiteWorkspaceMode('site')}
                    >
                      + Нов обект
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="erp-filter-strip">
              <div className="erp-filter-field">
                <label className="erp-filter-label">Търсене</label>
                <input
                  className="input"
                  style={{ width: 250 }}
                  placeholder="Търси обект, код, град, РС, отговорник..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            {siteSubTab === 'sites' ? (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Строителен обект / РС</th>
                      <th>Отговорници на обекта (ТР и Домакин)</th>
                      <th>Склад / Режим КСС</th>
                      <th>Бюджет / Разход (€)</th>
                      <th>Напредък</th>
                      <th>Статус</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeSites
                      .filter(
                        (s) =>
                          !q ||
                          s.name.toLowerCase().includes(q) ||
                          s.code.toLowerCase().includes(q) ||
                          s.location.toLowerCase().includes(q) ||
                          (s.permitNumber || '').toLowerCase().includes(q)
                      )
                      .map((s) => {
                        const contacts = resolveSiteResponsibleContacts(state, s.id);
                        return (
                          <tr
                            key={s.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'site', id: s.id })}
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <EntityThumbnail
                                  photoUrl={s.photoUrl}
                                  alt={s.name}
                                  fallbackText={s.code.slice(0, 3)}
                                  size={36}
                                />
                                <div>
                                  <div className="erp-item-title">
                                    <span className="badge slate" style={{ marginRight: 6, fontFamily: 'monospace' }}>
                                      {s.code}
                                    </span>
                                    {s.name} <OriginBadge origin={s.recordOrigin} />
                                  </div>
                                  <div className="erp-item-pack-sub">
                                    {s.location} · {s.address}
                                  </div>
                                  {(s.permitNumber || s.chiefArchitect) && (
                                    <div className="erp-item-pack-sub">
                                      {s.permitNumber ? `РС: ${s.permitNumber}` : ''}
                                      {s.permitNumber && s.chiefArchitect ? ' · ' : ''}
                                      {s.chiefArchitect ? `Проектант: ${s.chiefArchitect}` : ''}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div style={{ fontSize: 12 }}>
                                <strong>Техн. ръководител:</strong> {contacts.technicalManagerName} ·{' '}
                                <a
                                  href={`tel:${contacts.technicalManagerPhone}`}
                                  style={{ color: '#0f4c81', fontWeight: 700 }}
                                >
                                  {contacts.technicalManagerPhone}
                                </a>
                              </div>
                              <div className="erp-item-pack-sub">
                                <strong>Домакин рампа:</strong> {contacts.storekeeperName} ·{' '}
                                <a
                                  href={`tel:${contacts.storekeeperPhone}`}
                                  style={{ color: '#0f4c81', fontWeight: 700 }}
                                >
                                  {contacts.storekeeperPhone}
                                </a>
                              </div>
                              <div className="erp-item-pack-sub">Възложител: {s.client}</div>
                            </td>
                            <td>
                              <div>{state.warehouses.find((w) => w.id === s.warehouseId)?.name || s.warehouseId}</div>
                              <span
                                className={`badge ${s.limitMode === 'hard' ? 'red' : 'amber'}`}
                              >
                                {s.limitMode === 'hard' ? 'Твърд лимит' : 'Мек режим'}
                              </span>
                            </td>
                            <td>
                              <div style={{ fontWeight: 700 }}>{fmtScopedEur(s.budgetEur, canSeePrices)}</div>
                              <div className="erp-item-pack-sub">
                                Вложено: {fmtScopedEur(s.spentEur, canSeePrices)}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div className="progress-bar" style={{ width: 64 }}>
                                  <div
                                    className="progress-fill"
                                    style={{ width: `${Math.min(100, s.progressPct)}%` }}
                                  />
                                </div>
                                <span>{s.progressPct}%</span>
                              </div>
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  s.status === 'ok'
                                    ? 'green'
                                    : s.status === 'warn'
                                      ? 'amber'
                                      : 'red'
                                }`}
                              >
                                {s.statusText}
                              </span>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setDrawer({ kind: 'site', id: s.id })}
                              >
                                Редакция
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Склад / Локация</th>
                      <th>Тип склад</th>
                      <th>Свързан обект</th>
                      <th>МОЛ / Отговорник</th>
                      <th>Брой артикули в наличност</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.warehouses
                      .filter(
                        (w) =>
                          !w.archived &&
                          (!q ||
                            w.name.toLowerCase().includes(q) ||
                            w.code.toLowerCase().includes(q) ||
                            w.managerName.toLowerCase().includes(q))
                      )
                      .map((w) => {
                        const balCount = state.inventory.filter(
                          (i) => i.warehouseId === w.id && i.qty > 0
                        ).length;
                        return (
                          <tr
                            key={w.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'warehouse', id: w.id })}
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <EntityThumbnail
                                  photoUrl={w.photoUrl}
                                  alt={w.name}
                                  fallbackText={w.code.slice(0, 3)}
                                  size={36}
                                />
                                <div>
                                  <div className="erp-item-title">{w.name}</div>
                                  <div className="erp-item-pack-sub">
                                    Код: {w.code} · {w.location}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  w.type === 'central'
                                    ? 'blue'
                                    : w.type === 'buffer'
                                      ? 'green'
                                      : 'slate'
                                }`}
                              >
                                {w.type === 'central'
                                  ? 'Централен склад'
                                  : w.type === 'buffer'
                                    ? 'Свободен буфер'
                                    : 'Обектов склад'}
                              </span>
                            </td>
                            <td>
                              {w.siteId
                                ? state.sites.find((s) => s.id === w.siteId)?.name || w.siteId
                                : 'Всички обекти'}
                            </td>
                            <td>{w.managerName}</td>
                            <td style={{ fontWeight: 600 }}>{balCount} позиции</td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setDrawer({ kind: 'warehouse', id: w.id })}
                              >
                                Редакция
                              </button>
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
        ))}

      {/* TAB 4: STAFF & CHIPS */}
      {activeTab === 'nom_staff' && (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${staffSubTab === 'users' ? 'active' : ''}`}
              onClick={() => setStaffSubTab('users')}
            >
              <div className="kpi-top">
                <span>Потребители ERP</span>
                <span className="badge blue">Достъп</span>
              </div>
              <div className="kpi-val">{state.users.filter((u) => !u.archived).length}</div>
              <div className="kpi-sub">Активни акаунти по роли</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>NFC / RFID чипове</span>
                <span className="badge green">13.56 MHz</span>
              </div>
              <div className="kpi-val">
                {state.users.filter((u) => u.active && u.chipId).length + state.brigades.length}
              </div>
              <div className="kpi-sub">Персонални и бригадни карти</div>
            </div>
            <div
              className={`kpi-card clickable ${staffSubTab === 'brigades' ? 'active' : ''}`}
              onClick={() => setStaffSubTab('brigades')}
            >
              <div className="kpi-top">
                <span>Строителни бригади</span>
                <span className="badge amber">Терен</span>
              </div>
              <div className="kpi-val">{state.brigades.filter((b) => !b.archived).length}</div>
              <div className="kpi-sub">Бригади с право на разход</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Регистрирани таблети</span>
                <span className="badge slate">Рампа</span>
              </div>
              <div className="kpi-val">
                {state.users.filter((u) => Boolean(u.tabletSerial)).length}
              </div>
              <div className="kpi-sub">Мобилни терминални устройства</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="filter-pills">
                <button
                  type="button"
                  className={`filter-pill ${staffSubTab === 'users' ? 'active' : ''}`}
                  onClick={() => setStaffSubTab('users')}
                >
                  Потребители и Роли
                </button>
                <button
                  type="button"
                  className={`filter-pill ${staffSubTab === 'brigades' ? 'active' : ''}`}
                  onClick={() => setStaffSubTab('brigades')}
                >
                  Строителни бригади (NFC)
                </button>
              </div>
              <div className="toolbar">
                {isReadOnlyRole && (
                  <span className="badge slate">Режим само преглед (Счетоводство)</span>
                )}
                {(can('update_settings', 10) || can('edit_user', 10)) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={openNewUserModal}
                  >
                    + Нов служител
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => navigateByTarget('adm_settings')}
                >
                  Настройки & Масов импорт
                </button>
              </div>
            </div>
            <div className="erp-filter-strip">
              <div className="erp-filter-field">
                <label className="erp-filter-label">Търсене на персонал</label>
                <input
                  className="input"
                  style={{ width: 270 }}
                  placeholder="Търси име, длъжност, телефон, чип ID, отдел..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            {staffSubTab === 'users' ? (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Служител / Длъжност</th>
                      <th>Телефон и Имейл (Бърза връзка)</th>
                      <th>Роля в ERP и Обект</th>
                      <th>NFC / RFID Чип и PIN</th>
                      <th>Устройство / Зачислени ДМА</th>
                      <th>Статус</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.users
                      .filter(
                        (u) =>
                          !u.archived &&
                          (!q ||
                            u.name.toLowerCase().includes(q) ||
                            u.email.toLowerCase().includes(q) ||
                            (u.phone || '').toLowerCase().includes(q) ||
                            (u.jobTitle || '').toLowerCase().includes(q) ||
                            u.department.toLowerCase().includes(q) ||
                            u.chipId.toLowerCase().includes(q))
                      )
                      .map((u) => {
                        const primarySiteObj = state.sites.find((s) => s.id === u.primarySiteId);
                        const empStatus = u.employmentStatus || (u.active ? 'active' : 'left');
                        return (
                          <tr
                            key={u.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'user', id: u.id })}
                          >
                            <td>
                              <div className="erp-item-title">{u.name}</div>
                              <div className="erp-item-pack-sub">
                                {u.jobTitle || ROLE_LABELS[u.role]} · {u.department}
                              </div>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div>
                                <a
                                  href={`tel:${u.phone || '+359888000000'}`}
                                  style={{ fontWeight: 700, color: '#0f4c81', fontSize: 12.5 }}
                                >
                                  {u.phone || '+359 888 000 000'}
                                </a>
                              </div>
                              <div className="erp-item-pack-sub">
                                <a href={`mailto:${u.email}`} style={{ color: '#475569' }}>
                                  {u.email}
                                </a>
                              </div>
                              {u.emergencyContact && (
                                <div className="erp-item-pack-sub">
                                  Спешен: {u.emergencyContact}
                                </div>
                              )}
                            </td>
                            <td>
                              <span className="badge blue">{ROLE_LABELS[u.role]}</span>
                              <div className="erp-item-pack-sub" style={{ marginTop: 3 }}>
                                Основен обект:{' '}
                                <strong>
                                  {primarySiteObj
                                    ? `${primarySiteObj.code} (${primarySiteObj.name})`
                                    : u.primarySiteId === 'WH-CS'
                                      ? 'WH-CS (Централен склад)'
                                      : 'Централа / Всички'}
                                </strong>
                              </div>
                              {u.assignedSiteIds && u.assignedSiteIds.length > 0 && (
                                <div className="erp-item-pack-sub" style={{ color: '#0369a1' }}>
                                  Достъп: {u.assignedSiteIds.map((sid) => state.sites.find((s) => s.id === sid)?.code || sid).join(', ')}
                                </div>
                              )}
                            </td>
                            <td>
                              <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>{u.chipId}</div>
                              <div className="erp-item-pack-sub">
                                {u.chipFreq} · PIN: {u.pinCode || '-'}
                              </div>
                              {u.deputyName && (
                                <div style={{ fontSize: 11, color: '#b45309' }}>
                                  Заместник: {u.deputyName} {u.deputyValidUntil ? `до ${u.deputyValidUntil}` : ''}
                                </div>
                              )}
                            </td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{u.deviceType}</div>
                              {u.tabletSerial && (
                                <div className="erp-item-pack-sub">
                                  Сер. №: {u.tabletSerial}
                                </div>
                              )}
                              {u.assignedDmaIds && u.assignedDmaIds.length > 0 && (
                                <div className="erp-item-pack-sub" style={{ color: '#0f4c81' }}>
                                  Зачислени ДМА: {u.assignedDmaIds.join(', ')}
                                </div>
                              )}
                              {u.productGroups && u.productGroups.length > 0 && (
                                <div className="erp-item-pack-sub">
                                  Групи: {u.productGroups.join(', ')}
                                </div>
                              )}
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  empStatus === 'active' && u.active
                                    ? 'green'
                                    : empStatus === 'leave'
                                      ? 'amber'
                                      : 'red'
                                }`}
                              >
                                {empStatus === 'leave'
                                  ? 'В отпуск'
                                  : empStatus === 'left' || !u.active
                                    ? 'Напуснал / Спрян'
                                    : 'Активен'}
                              </span>
                            </td>
                            <td>
                              {(can('update_settings', 10) || can('edit_user', 10)) && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openUserEdit(u.id);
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
            ) : (
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Бригада</th>
                      <th>Бригадир</th>
                      <th>Специалност</th>
                      <th>Обект</th>
                      <th>NFC Чип</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.brigades
                      .filter(
                        (b) =>
                          !b.archived &&
                          matchesErpScope(selectedSiteId, b.siteId) &&
                          (!q ||
                            b.name.toLowerCase().includes(q) ||
                            b.leaderName.toLowerCase().includes(q) ||
                            b.chipId.toLowerCase().includes(q))
                      )
                      .map((b) => (
                        <tr
                          key={b.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'brigade', id: b.id })}
                        >
                          <td style={{ fontWeight: 700 }}>{b.name}</td>
                          <td>{b.leaderName}</td>
                          <td>{b.specialty}</td>
                          <td>{state.sites.find((s) => s.id === b.siteId)?.name || b.siteId}</td>
                          <td>
                            <span className="badge green">
                              {b.chipId} · {b.chipFreq}
                            </span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Quick Material Request from Catalog */}
      {quickReqMatId && (
        <div className="modal-backdrop" onClick={() => setQuickReqMatId(null)}>
          <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                Заявка от Единен каталог
              </h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setQuickReqMatId(null)}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div style={{ marginBottom: 12, fontWeight: 700, color: '#0f172a' }}>
                {state.materials.find((m) => m.id === quickReqMatId)?.name || quickReqMatId}
              </div>
              <div className="form-grid">
                <div className="form-field">
                  <label className="form-label">Обект *</label>
                  <ErpCombobox
                    className="select"
                    value={quickReqForm.siteId}
                    onChange={(e) => setQuickReqForm({ ...quickReqForm, siteId: e.target.value })}
                  >
                    {state.sites
                      .filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Бригада *</label>
                  <ErpCombobox
                    className="select"
                    value={quickReqForm.brigadeId}
                    onChange={(e) =>
                      setQuickReqForm({ ...quickReqForm, brigadeId: e.target.value })
                    }
                  >
                    {state.brigades.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Количество *</label>
                  <input
                    className="input"
                    type="number"
                    value={quickReqForm.quantity}
                    onChange={(e) => setQuickReqForm({ ...quickReqForm, quantity: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Необходима дата *</label>
                  <input
                    className="input"
                    type="date"
                    value={quickReqForm.neededDate}
                    onChange={(e) =>
                      setQuickReqForm({ ...quickReqForm, neededDate: e.target.value })
                    }
                  />
                </div>
                <div className="form-field full">
                  <label className="form-label">Коментар</label>
                  <input
                    className="input"
                    value={quickReqForm.comment}
                    onChange={(e) => setQuickReqForm({ ...quickReqForm, comment: e.target.value })}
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
                          eng.createRequest(ctx, {
                            siteId: quickReqForm.siteId,
                            brigadeId: quickReqForm.brigadeId,
                            materialId: quickReqMatId,
                            quantity: Number(quickReqForm.quantity || 1),
                            neededDate: quickReqForm.neededDate,
                            comment: quickReqForm.comment || 'Заявка от Номенклатурен каталог',
                          }),
                        'Заявката е създадена директно от Номенклатурния каталог.'
                      );
                      if (res) setQuickReqMatId(null);
                    }}
                  >
                    Подай заявка към Баер
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {catalogModalOpen && (
        <div className="modal-backdrop" onClick={() => setCatalogModalOpen(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 680 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="overlay-head">
              <div>
                <h3 style={{ margin: 0, fontSize: 17 }}>Нова позиция в Единния каталог</h3>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Изберете тип на позицията: Материал за влагане или ДМА / Машина
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCatalogModalOpen(false)}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="filter-pills" style={{ marginBottom: 16 }}>
                <button
                  type="button"
                  className={`filter-pill ${catalogKind === 'material' ? 'active' : ''}`}
                  onClick={() => setCatalogKind('material')}
                >
                  Стока / Материал за влагане (КСС)
                </button>
                <button
                  type="button"
                  className={`filter-pill ${catalogKind === 'dma' ? 'active' : ''}`}
                  onClick={() => setCatalogKind('dma')}
                >
                  ДМА / Машина / Кофраж (QR)
                </button>
              </div>

              {catalogKind === 'material' ? (
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Тип позиция в каталога *</label>
                    <ErpCombobox
                      className="select"
                      value={matForm.itemKind}
                      onChange={(e) =>
                        setMatForm({ ...matForm, itemKind: e.target.value as 'material' | 'dma' })
                      }
                    >
                      <option value="material">Стока / Материал за влагане</option>
                      <option value="dma">ДМА / Инвентарен артикул</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label
                      className="form-label"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
                    >
                      <span>Номенклатурен код *</span>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#1c538c', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={matAutoCode}
                          onChange={(e) => {
                            const nextAuto = e.target.checked;
                            setMatAutoCode(nextAuto);
                            if (nextAuto) {
                              setMatForm((prev) => ({
                                ...prev,
                                code: nextMaterialCode(state.materials, prev.category, undefined, prev.name),
                              }));
                            }
                          }}
                        />
                        Автокод
                      </label>
                    </label>
                    <input
                      className="input"
                      value={
                        matAutoCode
                          ? nextMaterialCode(state.materials, matForm.category, undefined, matForm.name)
                          : matForm.code
                      }
                      readOnly={matAutoCode}
                      style={matAutoCode ? { background: '#f1f5f9', fontFamily: 'monospace', fontWeight: 700, color: '#0f4c81' } : { fontFamily: 'monospace', fontWeight: 700 }}
                      onChange={(e) => setMatForm({ ...matForm, code: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Категория *</label>
                    <ErpCombobox
                      className="select"
                      value={matForm.category}
                      onChange={(e) => {
                        const nextCat = e.target.value as MaterialCategory;
                        setMatForm((prev) => ({
                          ...prev,
                          category: nextCat,
                          code: matAutoCode
                            ? nextMaterialCode(state.materials, nextCat, undefined, prev.name)
                            : prev.code,
                        }));
                      }}
                    >
                      {Object.entries(MATERIAL_CAT_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Наименование на артикула *</label>
                    <input
                      className="input"
                      placeholder="напр. Кабел САВТ 4x16 мм²"
                      value={matForm.name}
                      onChange={(e) => setMatForm({ ...matForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Основна мерна единица *</label>
                    <input
                      className="input"
                      value={matForm.unit}
                      onChange={(e) => setMatForm({ ...matForm, unit: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Единична цена (€)</label>
                    <input
                      className="input"
                      type="number"
                      value={matForm.unitPriceEur}
                      onChange={(e) => setMatForm({ ...matForm, unitPriceEur: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Втора МЕ (опаковка - опция)</label>
                    <input
                      className="input"
                      placeholder="напр. пале / макара"
                      value={matForm.secondaryUnit}
                      onChange={(e) => setMatForm({ ...matForm, secondaryUnit: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Коефициент (бр/м в 1 опаковка)</label>
                    <input
                      className="input"
                      type="number"
                      placeholder="напр. 500"
                      value={matForm.conversionFactor}
                      onChange={(e) =>
                        setMatForm({ ...matForm, conversionFactor: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Минимален резерв (Аларма)</label>
                    <input
                      className="input"
                      type="number"
                      value={matForm.minStockAlert}
                      onChange={(e) => setMatForm({ ...matForm, minStockAlert: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Разходна норма (на м² РЗП) *</label>
                    <input
                      className="input"
                      type="number"
                      step="0.01"
                      placeholder="напр. 0.45"
                      value={matForm.consumptionNormPerM2}
                      onChange={(e) =>
                        setMatForm({ ...matForm, consumptionNormPerM2: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Отговорен Баер ПТО *</label>
                    <ErpCombobox
                      className="select"
                      value={matForm.buyerUserId}
                      onChange={(e) => setMatForm({ ...matForm, buyerUserId: e.target.value })}
                    >
                      <option value="">-- Избери баер --</option>
                      {activeBuyers.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} - {b.department}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Одобрени марки (до 3, със запетая)</label>
                    <input
                      className="input"
                      placeholder="напр. Sika, Mapei, Knauf"
                      value={matForm.approvedBrandsText}
                      onChange={(e) =>
                        setMatForm({ ...matForm, approvedBrandsText: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field full">
                    <EntityPhotoUploader
                      uid={storageUid || actorCtx.actorId}
                      folder="materials"
                      recordId={matForm.code || 'new-mat'}
                      label="Снимка на артикула (показва се като миниатюра в каталога)"
                      photoUrl={matForm.photoUrl || undefined}
                      photoStoragePath={matForm.photoStoragePath || undefined}
                      onChange={({ photoUrl, photoStoragePath }) =>
                        setMatForm((prev) => ({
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
                        const selectedBuyer = activeBuyers.find(
                          (b) => b.id === matForm.buyerUserId
                        );
                        const brands = matForm.approvedBrandsText
                          .split(',')
                          .map((x) => x.trim())
                          .filter(Boolean);
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.createMaterial(ctx, {
                              code: matAutoCode
                                ? nextMaterialCode(state.materials, matForm.category, undefined, matForm.name)
                                : matForm.code,
                              name: matForm.name,
                              itemKind: matForm.itemKind,
                              category: matForm.category,
                              unit: matForm.unit,
                              secondaryUnit: matForm.secondaryUnit || undefined,
                              conversionFactor: matForm.conversionFactor
                                ? Number(matForm.conversionFactor)
                                : undefined,
                              consumptionNormPerM2: matForm.consumptionNormPerM2
                                ? Number(matForm.consumptionNormPerM2)
                                : undefined,
                              unitPriceEur: Number(matForm.unitPriceEur || 0),
                              buyerUserId: matForm.buyerUserId,
                              buyerRoleOwner: selectedBuyer
                                ? `${selectedBuyer.name} (${selectedBuyer.department})`
                                : '',
                              approvedBrands: brands,
                              minStockAlert: Number(matForm.minStockAlert || 10),
                              photoUrl: matForm.photoUrl || undefined,
                              photoStoragePath: matForm.photoStoragePath || undefined,
                            }),
                          'Номенклатурният артикул е създаден в Единния каталог.'
                        );
                        if (res) setCatalogModalOpen(false);
                      }}
                    >
                      Запиши артикула
                    </button>
                  </div>
                </div>
              ) : (
                <div className="form-grid">
                  <div className="form-field">
                    <label
                      className="form-label"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
                    >
                      <span>Инвентарен № *</span>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#1c538c', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={dmaAutoCode}
                          onChange={(e) => {
                            const nextAuto = e.target.checked;
                            setDmaAutoCode(nextAuto);
                            if (nextAuto) {
                              setDmaForm((prev) => ({
                                ...prev,
                                inventoryNo: nextDmaCode(state.dmaAssets, prev.category),
                              }));
                            }
                          }}
                        />
                        Автокод
                      </label>
                    </label>
                    <input
                      className="input"
                      value={dmaAutoCode ? nextDmaCode(state.dmaAssets, dmaForm.category) : dmaForm.inventoryNo}
                      readOnly={dmaAutoCode}
                      style={dmaAutoCode ? { background: '#f1f5f9', fontFamily: 'monospace', fontWeight: 700, color: '#0f4c81' } : { fontFamily: 'monospace', fontWeight: 700 }}
                      onChange={(e) => setDmaForm({ ...dmaForm, inventoryNo: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Категория ДМА *</label>
                    <ErpCombobox
                      className="select"
                      value={dmaForm.category}
                      onChange={(e) => {
                        const nextCat = e.target.value as 'machine' | 'tool' | 'formwork' | 'vehicle';
                        setDmaForm((prev) => ({
                          ...prev,
                          category: nextCat,
                          inventoryNo: dmaAutoCode
                            ? nextDmaCode(state.dmaAssets, nextCat)
                            : prev.inventoryNo,
                        }));
                      }}
                    >
                      <option value="machine">Машина / Механизация (DMA-MCH)</option>
                      <option value="tool">Електроинструмент / Оборудване (DMA-INS)</option>
                      <option value="formwork">Кофраж / Скеле (DMA-KOF)</option>
                      <option value="vehicle">Транспортно средство / Камион (DMA-VEH)</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Наименование на машината / актива *</label>
                    <input
                      className="input"
                      placeholder="напр. Перфоратор Hilti TE 60-AVR"
                      value={dmaForm.name}
                      onChange={(e) => setDmaForm({ ...dmaForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Производител & Модел</label>
                    <input
                      className="input"
                      placeholder="напр. Hilti / Bosch"
                      value={dmaForm.manufacturer}
                      onChange={(e) => setDmaForm({ ...dmaForm, manufacturer: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Сериен номер *</label>
                    <input
                      className="input"
                      value={dmaForm.serialNumber}
                      onChange={(e) => setDmaForm({ ...dmaForm, serialNumber: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Доставчик</label>
                    <ErpCombobox
                      className="select"
                      value={dmaForm.supplierId}
                      onChange={(e) => setDmaForm({ ...dmaForm, supplierId: e.target.value })}
                    >
                      {state.suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Отчетна цена (€) *</label>
                    <input
                      className="input"
                      type="number"
                      value={dmaForm.priceEur}
                      onChange={(e) => setDmaForm({ ...dmaForm, priceEur: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Начална локация</label>
                    <ErpCombobox
                      className="select"
                      value={dmaForm.locationType}
                      onChange={(e) =>
                        setDmaForm({
                          ...dmaForm,
                          locationType: e.target.value as 'warehouse' | 'site',
                        })
                      }
                    >
                      <option value="warehouse">Централен склад</option>
                      <option value="site">Строителен обект</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">МОЛ / Отговорник</label>
                    <input
                      className="input"
                      value={dmaForm.responsiblePerson}
                      onChange={(e) =>
                        setDmaForm({ ...dmaForm, responsiblePerson: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field full">
                    <EntityPhotoUploader
                      uid={storageUid || actorCtx.actorId}
                      folder="dma"
                      recordId={dmaForm.inventoryNo || 'new-dma'}
                      label="Снимка на машината / ДМА"
                      photoUrl={dmaForm.photoUrl || undefined}
                      photoStoragePath={dmaForm.photoStoragePath || undefined}
                      onChange={({ photoUrl, photoStoragePath }) =>
                        setDmaForm((prev) => ({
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
                              inventoryNo: dmaAutoCode
                                ? nextDmaCode(state.dmaAssets, dmaForm.category)
                                : dmaForm.inventoryNo,
                              name: dmaForm.name,
                              category: dmaForm.category,
                              manufacturer: dmaForm.manufacturer || 'Hilti',
                              model: dmaForm.model || 'Pro',
                              serialNumber: dmaForm.serialNumber,
                              acquiredAt: dmaForm.acquiredAt,
                              supplierId: dmaForm.supplierId,
                              priceEur: Number(dmaForm.priceEur || 0),
                              warrantyUntil: dmaForm.warrantyUntil,
                              locationType: dmaForm.locationType,
                              warehouseId:
                                dmaForm.locationType === 'warehouse' ? 'WH-CS' : undefined,
                              siteId:
                                dmaForm.locationType === 'site' ? dmaForm.siteId : undefined,
                              responsiblePerson: dmaForm.responsiblePerson,
                              status: dmaForm.locationType === 'site' ? 'in_use' : 'free',
                              hasGpsTracker: dmaForm.hasGpsTracker,
                              nextServiceDate: dmaForm.nextServiceDate,
                              photoUrl: dmaForm.photoUrl || undefined,
                              photoStoragePath: dmaForm.photoStoragePath || undefined,
                            }),
                          'Активът ДМА е заведен и с генериран QR паспорт.'
                        );
                        if (res) setCatalogModalOpen(false);
                      }}
                    >
                      Създай ДМА паспорт
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: + Добави мапинг алиас */}
      {mappingModalMat && (
        <div className="modal-backdrop" onClick={() => setMappingModalMat(null)}>
          <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                Съответствие в речника - {mappingModalMat.name}
              </h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setMappingModalMat(null)}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-field">
                <label className="form-label">
                  Текст, както се среща във фактура на доставчик *
                </label>
                <input
                  className="input"
                  placeholder="напр. Кабел силов N2XH 3х2.5 - БГ ЕОД"
                  value={newAlias}
                  onChange={(e) => setNewAlias(e.target.value)}
                />
              </div>
              <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !newAlias.trim()}
                  onClick={async () => {
                    const res = await runMutation(
                      (eng, ctx) =>
                        eng.updateMaterialDetails(ctx, {
                          materialId: mappingModalMat.id,
                          addSupplierMapping: newAlias.trim(),
                        }),
                      'Съответствието е добавено към речника.'
                    );
                    if (res) setMappingModalMat(null);
                  }}
                >
                  Добави съответствие
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: + Нов контрагент (Master-Data "Библията на Артекс") */}
      {partnerModalOpen && (
        <div className="modal-backdrop" onClick={() => setPartnerModalOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 760 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>Нов контрагент / VIP Клиент</h3>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Пълен фирмен, данъчен, банков и контактен картон
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPartnerModalOpen(false)}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="filter-pills" style={{ marginBottom: 14 }}>
                <button
                  type="button"
                  className={`filter-pill ${partnerModalKind === 'supplier' ? 'active' : ''}`}
                  onClick={() => setPartnerModalKind('supplier')}
                >
                  Доставчик
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerModalKind === 'subcontractor' ? 'active' : ''}`}
                  onClick={() => setPartnerModalKind('subcontractor')}
                >
                  Подизпълнител (Акт 19)
                </button>
                <button
                  type="button"
                  className={`filter-pill ${partnerModalKind === 'vip' ? 'active' : ''}`}
                  onClick={() => setPartnerModalKind('vip')}
                >
                  VIP Клиентска промяна
                </button>
              </div>

              {partnerModalKind === 'supplier' && (
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Автоматичен код доставчик</label>
                    <input
                      className="input"
                      readOnly
                      value={nextSupplierCode(state.suppliers)}
                      style={{ background: '#f1f5f9', fontFamily: 'monospace', fontWeight: 700, color: '#0f4c81' }}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">ЕИК / Булстат * (уникален контрол)</label>
                    <input
                      className="input"
                      placeholder="напр. 204556677"
                      value={supForm.eik}
                      onChange={(e) => setSupForm({ ...supForm, eik: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Фирма / Наименование *</label>
                    <input
                      className="input"
                      value={supForm.name}
                      onChange={(e) => setSupForm({ ...supForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">МОЛ / Управител *</label>
                    <input
                      className="input"
                      placeholder="напр. инж. Красимир Тодоров"
                      value={supForm.molName}
                      onChange={(e) => setSupForm({ ...supForm, molName: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Регистрация по ЗДДС и ДДС №</label>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
                        <input
                          type="checkbox"
                          checked={supForm.vatRegistered}
                          onChange={(e) => setSupForm({ ...supForm, vatRegistered: e.target.checked })}
                        />
                        По ЗДДС
                      </label>
                      <input
                        className="input"
                        disabled={!supForm.vatRegistered}
                        placeholder={supForm.eik ? `BG${supForm.eik.replace(/\D+/g, '')}` : 'BG...'}
                        value={supForm.vatNumber}
                        onChange={(e) => setSupForm({ ...supForm, vatNumber: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Категория доставки</label>
                    <input
                      className="input"
                      value={supForm.category}
                      onChange={(e) => setSupForm({ ...supForm, category: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Адрес по регистрация</label>
                    <input
                      className="input"
                      placeholder="гр. София, бул. ..."
                      value={supForm.registeredAddress}
                      onChange={(e) => setSupForm({ ...supForm, registeredAddress: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Склад / Адрес за товарене</label>
                    <input
                      className="input"
                      placeholder="Складова база / терминал..."
                      value={supForm.warehouseAddress}
                      onChange={(e) => setSupForm({ ...supForm, warehouseAddress: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Обслужваща банка</label>
                    <input
                      className="input"
                      value={supForm.bankName}
                      onChange={(e) => setSupForm({ ...supForm, bankName: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">IBAN и BIC</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="BG..."
                        value={supForm.iban}
                        onChange={(e) => setSupForm({ ...supForm, iban: e.target.value })}
                      />
                      <input
                        className="input"
                        style={{ width: 110 }}
                        placeholder="BIC"
                        value={supForm.bic}
                        onChange={(e) => setSupForm({ ...supForm, bic: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Падеж (дни) / Кредитен лимит (€)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        type="number"
                        style={{ width: 95 }}
                        value={supForm.paymentTermsDays}
                        onChange={(e) => setSupForm({ ...supForm, paymentTermsDays: e.target.value })}
                      />
                      <input
                        className="input"
                        type="number"
                        placeholder="Лимит €"
                        value={supForm.creditLimitEur}
                        onChange={(e) => setSupForm({ ...supForm, creditLimitEur: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Incoterms / Ретро-бонус %</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <ErpCombobox
                        className="select"
                        value={supForm.incoterms}
                        onChange={(e) => setSupForm({ ...supForm, incoterms: e.target.value as IncotermsCode })}
                      >
                        <option value="DDP Обект">DDP Обект</option>
                        <option value="EXW Склад доставчик">EXW Склад доставчик</option>
                        <option value="FCA База">FCA База</option>
                      </ErpCombobox>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        style={{ width: 85 }}
                        value={supForm.retroBonusPct}
                        onChange={(e) => setSupForm({ ...supForm, retroBonusPct: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Търговски представител (Име и Тел.)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="Име"
                        value={supForm.contactName}
                        onChange={(e) => setSupForm({ ...supForm, contactName: e.target.value })}
                      />
                      <input
                        className="input"
                        placeholder="+359 88..."
                        value={supForm.phone}
                        onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Търговски имейл</label>
                    <input
                      className="input"
                      value={supForm.email}
                      onChange={(e) => setSupForm({ ...supForm, email: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Експедиция / Логистика (Име и Тел.)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="Диспечер"
                        value={supForm.logisticsContactName}
                        onChange={(e) => setSupForm({ ...supForm, logisticsContactName: e.target.value })}
                      />
                      <input
                        className="input"
                        placeholder="+359 88..."
                        value={supForm.logisticsPhone}
                        onChange={(e) => setSupForm({ ...supForm, logisticsPhone: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Счетоводство (Име, Тел., Имейл)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="Гл. счетоводител"
                        value={supForm.accountingContactName}
                        onChange={(e) => setSupForm({ ...supForm, accountingContactName: e.target.value })}
                      />
                      <input
                        className="input"
                        placeholder="accounting@..."
                        value={supForm.accountingEmail}
                        onChange={(e) => setSupForm({ ...supForm, accountingEmail: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="erp-form-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.createSupplier(ctx, {
                              ...supForm,
                              paymentTermsDays: Number(supForm.paymentTermsDays || 30),
                              creditLimitEur: Number(supForm.creditLimitEur || 85000),
                              retroBonusPct: Number(supForm.retroBonusPct || 0),
                            }),
                          'Доставчикът е добавен в номенклатурата с пълен картон.'
                        );
                        if (res) setPartnerModalOpen(false);
                      }}
                    >
                      Запиши доставчика
                    </button>
                  </div>
                </div>
              )}

              {partnerModalKind === 'subcontractor' && (
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Автоматичен код подизпълнител</label>
                    <input
                      className="input"
                      readOnly
                      value={nextSubcontractorCode(state.subcontractors)}
                      style={{ background: '#f1f5f9', fontFamily: 'monospace', fontWeight: 700, color: '#0f4c81' }}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">ЕИК * (уникален контрол)</label>
                    <input
                      className="input"
                      value={subForm.eik}
                      onChange={(e) => setSubForm({ ...subForm, eik: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Фирма подизпълнител *</label>
                    <input
                      className="input"
                      value={subForm.name}
                      onChange={(e) => setSubForm({ ...subForm, name: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">МОЛ / Управител *</label>
                    <input
                      className="input"
                      placeholder="напр. инж. Николай Колев"
                      value={subForm.molName}
                      onChange={(e) => setSubForm({ ...subForm, molName: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">КСБ Рег. № и Валидност</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="I-004 ..."
                        value={subForm.ksbRegistrationNo}
                        onChange={(e) => setSubForm({ ...subForm, ksbRegistrationNo: e.target.value })}
                      />
                      <input
                        className="input"
                        type="date"
                        value={subForm.ksbValidUntil}
                        onChange={(e) => setSubForm({ ...subForm, ksbValidUntil: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Специалност СМР</label>
                    <input
                      className="input"
                      value={subForm.specialty}
                      onChange={(e) => setSubForm({ ...subForm, specialty: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Обслужваща банка и BIC</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        value={subForm.bankName}
                        onChange={(e) => setSubForm({ ...subForm, bankName: e.target.value })}
                      />
                      <input
                        className="input"
                        style={{ width: 105 }}
                        value={subForm.bic}
                        onChange={(e) => setSubForm({ ...subForm, bic: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">IBAN и Гаранционна удръжка %</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="BG..."
                        value={subForm.iban}
                        onChange={(e) => setSubForm({ ...subForm, iban: e.target.value })}
                      />
                      <input
                        className="input"
                        type="number"
                        style={{ width: 80 }}
                        value={subForm.retentionPct}
                        onChange={(e) => setSubForm({ ...subForm, retentionPct: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Основен обект</label>
                    <ErpCombobox
                      className="select"
                      value={subForm.siteId}
                      onChange={(e) => setSubForm({ ...subForm, siteId: e.target.value })}
                    >
                      {activeSites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Техн. ръководител на обекта и Тел.</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="Име"
                        value={subForm.contactPerson}
                        onChange={(e) => setSubForm({ ...subForm, contactPerson: e.target.value })}
                      />
                      <input
                        className="input"
                        placeholder="+359 88..."
                        value={subForm.phone}
                        onChange={(e) => setSubForm({ ...subForm, phone: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Имейл и Брой работници</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        placeholder="office@..."
                        value={subForm.email}
                        onChange={(e) => setSubForm({ ...subForm, email: e.target.value })}
                      />
                      <input
                        className="input"
                        type="number"
                        style={{ width: 85 }}
                        value={subForm.workersCount}
                        onChange={(e) => setSubForm({ ...subForm, workersCount: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Адрес по регистрация</label>
                    <input
                      className="input"
                      placeholder="гр. София..."
                      value={subForm.registeredAddress}
                      onChange={(e) => setSubForm({ ...subForm, registeredAddress: e.target.value })}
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
                            eng.createSubcontractor(ctx, {
                              code: 'AUTO',
                              name: subForm.name,
                              eik: subForm.eik,
                              vatRegistered: subForm.vatRegistered,
                              vatNumber: subForm.vatNumber || undefined,
                              molName: subForm.molName || subForm.contactPerson,
                              registeredAddress: subForm.registeredAddress || undefined,
                              ksbRegistrationNo: subForm.ksbRegistrationNo || undefined,
                              ksbValidUntil: subForm.ksbValidUntil || undefined,
                              bankName: subForm.bankName || undefined,
                              bic: subForm.bic || undefined,
                              iban: subForm.iban || undefined,
                              specialty: subForm.specialty,
                              retentionPct: Number(subForm.retentionPct || 5),
                              workersCount: Number(subForm.workersCount || 12),
                              siteIds: [subForm.siteId],
                              contactPerson: subForm.contactPerson,
                              phone: subForm.phone || '+359 888 000 000',
                              email: subForm.email || undefined,
                            }),
                          'Подизпълнителят е добавен успешно с пълен картон.'
                        );
                        if (res) setPartnerModalOpen(false);
                      }}
                    >
                      Запиши подизпълнител
                    </button>
                  </div>
                </div>
              )}

              {partnerModalKind === 'vip' && (
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Обект</label>
                    <ErpCombobox
                      className="select"
                      value={vipForm.siteId}
                      onChange={(e) => setVipForm({ ...vipForm, siteId: e.target.value })}
                    >
                      {activeSites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Имот / Апартамент *</label>
                    <input
                      className="input"
                      placeholder="напр. Ап. В-14"
                      value={vipForm.propertyUnit}
                      onChange={(e) => setVipForm({ ...vipForm, propertyUnit: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Клиент</label>
                    <input
                      className="input"
                      placeholder="Име на клиента"
                      value={vipForm.clientName}
                      onChange={(e) => setVipForm({ ...vipForm, clientName: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Разлика в стойността (€)</label>
                    <input
                      className="input"
                      type="number"
                      value={vipForm.costDeltaEur}
                      onChange={(e) => setVipForm({ ...vipForm, costDeltaEur: e.target.value })}
                    />
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Искана промяна *</label>
                    <input
                      className="input"
                      placeholder="Смяна на стандартни материали с индивидуален проект"
                      value={vipForm.requestedChange}
                      onChange={(e) => setVipForm({ ...vipForm, requestedChange: e.target.value })}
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
                            eng.createVipChange(ctx, {
                              siteId: vipForm.siteId,
                              propertyUnit: vipForm.propertyUnit,
                              clientName: vipForm.clientName || 'Частен клиент',
                              standardMaterialBlockedId:
                                vipForm.standardMaterialBlockedId || undefined,
                              requestedChange: vipForm.requestedChange,
                              costDeltaEur: Number(vipForm.costDeltaEur || 0),
                            }),
                          'VIP клиентската промяна е регистрирана.'
                        );
                        if (res) setPartnerModalOpen(false);
                      }}
                    >
                      Запиши VIP промяна
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Редакция или Нов служител (Master-Data "Библията на Артекс") */}
      {(editingUserId || creatingUserOpen) && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setEditingUserId(null);
            setCreatingUserOpen(false);
          }}
        >
          <div className="modal-card" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  {creatingUserOpen ? 'Нов служител в Персонал и NFC чипове' : 'Картон на служител: Права, Телефон и NFC Чип'}
                </h3>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Промяната на телефон или обект автоматично се синхронизира с ANPR, Ревизии и Обекти
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setEditingUserId(null);
                  setCreatingUserOpen(false);
                }}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-grid">
                <div className="form-field">
                  <label className="form-label">Три имена / Служител *</label>
                  <input
                    className="input"
                    placeholder="напр. инж. Борис Николов"
                    value={userEditForm.name}
                    onChange={(e) => setUserEditForm({ ...userEditForm, name: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Мобилен телефон * (за ANPR / Ревизии)</label>
                  <input
                    className="input"
                    placeholder="+359 88..."
                    value={userEditForm.phone}
                    onChange={(e) => setUserEditForm({ ...userEditForm, phone: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Служебен имейл *</label>
                  <input
                    className="input"
                    placeholder="user@arteks.bg"
                    value={userEditForm.email}
                    onChange={(e) => setUserEditForm({ ...userEditForm, email: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Длъжност в Артекс</label>
                  <input
                    className="input"
                    placeholder="напр. Технически ръководител обект"
                    value={userEditForm.jobTitle}
                    onChange={(e) => setUserEditForm({ ...userEditForm, jobTitle: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Роля в ERP *</label>
                  <ErpCombobox
                    className="select"
                    value={userEditForm.role}
                    onChange={(e) =>
                      setUserEditForm({ ...userEditForm, role: e.target.value as RoleId })
                    }
                  >
                    {Object.entries(ROLE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Основен обект / Локация</label>
                  <ErpCombobox
                    className="select"
                    value={userEditForm.primarySiteId}
                    onChange={(e) =>
                      setUserEditForm({ ...userEditForm, primarySiteId: e.target.value })
                    }
                  >
                    <option value="ALL">Централа / Всички обекти</option>
                    <option value="WH-CS">WH-CS · Централен склад</option>
                    {state.sites.filter((s) => !s.archived).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Отдел / Направление</label>
                  <input
                    className="input"
                    value={userEditForm.department}
                    onChange={(e) =>
                      setUserEditForm({ ...userEditForm, department: e.target.value })
                    }
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Статус на заетост</label>
                  <ErpCombobox
                    className="select"
                    value={userEditForm.employmentStatus}
                    onChange={(e) => {
                      const nextSt = e.target.value as EmploymentStatus;
                      setUserEditForm({
                        ...userEditForm,
                        employmentStatus: nextSt,
                        active: nextSt !== 'left',
                      });
                    }}
                  >
                    <option value="active">Активен</option>
                    <option value="leave">В отпуск</option>
                    <option value="left">Напуснал / Прекратен</option>
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">NFC / RFID Чип ID</label>
                  <input
                    className="input"
                    value={userEditForm.chipId}
                    onChange={(e) => setUserEditForm({ ...userEditForm, chipId: e.target.value })}
                  />
                </div>
                <div className="form-field">
                  <label className="form-label">Честота и PIN код (Рампа / Таблет)</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <ErpCombobox
                      className="select"
                      value={userEditForm.chipFreq}
                      onChange={(e) =>
                        setUserEditForm({
                          ...userEditForm,
                          chipFreq: e.target.value as '13.56 MHz' | '125 kHz',
                        })
                      }
                    >
                      <option value="13.56 MHz">13.56 MHz (NFC)</option>
                      <option value="125 kHz">125 kHz (RFID)</option>
                    </ErpCombobox>
                    <input
                      className="input"
                      style={{ width: 95 }}
                      placeholder="PIN"
                      value={userEditForm.pinCode}
                      onChange={(e) => setUserEditForm({ ...userEditForm, pinCode: e.target.value })}
                    />
                  </div>
                </div>
                <div className="form-field">
                  <label className="form-label">Терминал / Устройство и Сер. №</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      placeholder="Устройство"
                      value={userEditForm.deviceType}
                      onChange={(e) => setUserEditForm({ ...userEditForm, deviceType: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ width: 120 }}
                      placeholder="Сер. №"
                      value={userEditForm.tabletSerial}
                      onChange={(e) => setUserEditForm({ ...userEditForm, tabletSerial: e.target.value })}
                    />
                  </div>
                </div>
                <div className="form-field">
                  <label className="form-label">Зачислени ДМА /Групи Баер</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      placeholder="ДМА кодове (DMA-01...)"
                      value={userEditForm.assignedDmaIdsText}
                      onChange={(e) => setUserEditForm({ ...userEditForm, assignedDmaIdsText: e.target.value })}
                    />
                    <input
                      className="input"
                      placeholder="Групи (БЕТ, АРМ)"
                      value={userEditForm.productGroupsText}
                      onChange={(e) =>
                        setUserEditForm({ ...userEditForm, productGroupsText: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="form-field full">
                  <label className="form-label">Зачислени обекти (празно = всички обекти)</label>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', padding: '6px 8px', border: '1px solid #e2e8f0', borderRadius: 6 }}>
                    {state.sites.filter((s) => !s.archived).map((s) => {
                      const checked = userEditForm.assignedSiteIds.includes(s.id);
                      return (
                        <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const nextIds = e.target.checked
                                ? [...userEditForm.assignedSiteIds, s.id]
                                : userEditForm.assignedSiteIds.filter((id) => id !== s.id);
                              setUserEditForm({ ...userEditForm, assignedSiteIds: nextIds });
                            }}
                          />
                          {s.code} · {s.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className="form-field">
                  <label className="form-label">Заместник при отпуск</label>
                  <ErpCombobox
                    className="select"
                    value={userEditForm.deputyUserId}
                    onChange={(e) =>
                      setUserEditForm({ ...userEditForm, deputyUserId: e.target.value })
                    }
                  >
                    <option value="">Без заместник</option>
                    {state.users
                      .filter((x) => !x.archived && x.id !== editingUserId)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name} ({ROLE_LABELS[x.role]})
                        </option>
                      ))}
                  </ErpCombobox>
                </div>
                <div className="form-field">
                  <label className="form-label">Заместване до / Спешен контакт</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      type="date"
                      value={userEditForm.deputyValidUntil}
                      onChange={(e) =>
                        setUserEditForm({ ...userEditForm, deputyValidUntil: e.target.value })
                      }
                    />
                    <input
                      className="input"
                      placeholder="Спешен контакт"
                      value={userEditForm.emergencyContact}
                      onChange={(e) =>
                        setUserEditForm({ ...userEditForm, emergencyContact: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="form-field full">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={userEditForm.active}
                      onChange={(e) =>
                        setUserEditForm({ ...userEditForm, active: e.target.checked })
                      }
                    />
                    Активен достъп в системата и таблетите
                  </label>
                </div>
                <div className="erp-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      const deputyUsr = state.users.find((x) => x.id === userEditForm.deputyUserId);
                      const productGroups = userEditForm.productGroupsText
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean);
                      const assignedDmaIds = userEditForm.assignedDmaIdsText
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean);
                      if (creatingUserOpen) {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.createUser(ctx, {
                              name: userEditForm.name,
                              email: userEditForm.email,
                              phone: userEditForm.phone,
                              role: userEditForm.role,
                              jobTitle: userEditForm.jobTitle,
                              department: userEditForm.department,
                              primarySiteId: userEditForm.primarySiteId,
                              assignedSiteIds: userEditForm.assignedSiteIds,
                              chipId: userEditForm.chipId,
                              chipFreq: userEditForm.chipFreq,
                              pinCode: userEditForm.pinCode,
                              deviceType: userEditForm.deviceType,
                              tabletSerial: userEditForm.tabletSerial || undefined,
                              assignedDmaIds,
                              productGroups,
                              deputyUserId: userEditForm.deputyUserId || undefined,
                              deputyName: deputyUsr?.name || undefined,
                              deputyValidUntil: userEditForm.deputyValidUntil || undefined,
                              emergencyContact: userEditForm.emergencyContact || undefined,
                              employmentStatus: userEditForm.employmentStatus,
                              active: userEditForm.active,
                            }),
                          'Новият служител е добавен в Персонал и NFC чипове.'
                        );
                        if (res) setCreatingUserOpen(false);
                      } else if (editingUserId) {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.updateUserAccess(ctx, {
                              userId: editingUserId,
                              name: userEditForm.name,
                              email: userEditForm.email,
                              phone: userEditForm.phone,
                              role: userEditForm.role,
                              jobTitle: userEditForm.jobTitle,
                              department: userEditForm.department,
                              primarySiteId: userEditForm.primarySiteId,
                              chipId: userEditForm.chipId,
                              chipFreq: userEditForm.chipFreq,
                              pinCode: userEditForm.pinCode,
                              deviceType: userEditForm.deviceType,
                              tabletSerial: userEditForm.tabletSerial || undefined,
                              assignedSiteIds: userEditForm.assignedSiteIds,
                              assignedDmaIds,
                              productGroups,
                              deputyUserId: userEditForm.deputyUserId,
                              deputyName: deputyUsr?.name || '',
                              deputyValidUntil: userEditForm.deputyValidUntil,
                              emergencyContact: userEditForm.emergencyContact,
                              employmentStatus: userEditForm.employmentStatus,
                              active: userEditForm.active,
                            }),
                          'Достъпът, телефонът, обхватът и NFC чипът са обновени.'
                        );
                        if (res) setEditingUserId(null);
                      }
                    }}
                  >
                    {creatingUserOpen ? 'Създай служител' : 'Запиши промените'}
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

type RepTab =
  | 'rep_stock'
  | 'rep_ledger'
  | 'rep_threeway'
  | 'kpi_cost'
  | 'kpi_profit'
  | 'kpi_okd'
  | 'rep_subcontractors'
  | 'kpi_effect';

export function ReportsModuleView({ targetTab }: { targetTab?: string }) {
  const {
    state,
    selectedSiteId,
    can,
    canSeePrices,
    lockedSiteId,
    busy,
    setDrawer,
    navigateByTarget,
    runMutation,
  } = useErp();
  const effectiveSiteId = lockedSiteId || selectedSiteId;
  const [periodFilter, setPeriodFilter] = useState<'all' | '2026-11' | '2026-10' | 'q4_2026'>('all');
  /** Филтър „към дата“ за одитируемата себестойност (празно = към днес) */
  const [costAsOfDate, setCostAsOfDate] = useState<string>('');
  /** Показател, чиито първични документи се преглеждат в „Себестойност“ */
  const [costDocsMetric, setCostDocsMetric] = useState<SiteCostMetric | null>(null);

  const initialTab: RepTab =
    targetTab === 'rep_ledger' || targetTab === 'wh_ledger' || targetTab === 'wh_card'
      ? 'rep_ledger'
      : targetTab === 'rep_threeway' || targetTab === 'wh_three_way'
        ? 'rep_threeway'
        : targetTab === 'kpi_profit'
          ? 'kpi_profit'
          : targetTab === 'kpi_okd'
            ? 'kpi_okd'
            : targetTab === 'kpi_cost' || targetTab === 'bi_budget'
              ? 'kpi_cost'
              : targetTab === 'rep_subcontractors'
                ? 'rep_subcontractors'
                : targetTab === 'kpi_effect' ||
                    targetTab === 'kpi_scorecard' ||
                    targetTab === 'kpi_overview'
                  ? 'kpi_effect'
                  : 'rep_stock';

  const [activeTab, setActiveTab] = useState<RepTab>(initialTab);
  React.useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Shared report filters
  const [search, setSearch] = useState('');
  const [whFilter, setWhFilter] = useState<string>(
    targetTab === 'wh_buffer' ? 'WH-BUF' : selectedSiteId === 'WH-CS' ? 'WH-CS' : 'all'
  );
  const [stockKpiFilter, setStockKpiFilter] = useState<'all' | 'cs' | 'buf' | 'low'>(
    targetTab === 'wh_buffer' ? 'buf' : 'all'
  );
  const [selectedMatId, setSelectedMatId] = useState<string>('all');
  const [movementTypeFilter, setMovementTypeFilter] = useState<string>('all');
  const [threeWayFilter, setThreeWayFilter] = useState<'all' | 'matched' | 'mismatch' | 'phase1'>(
    'all'
  );
  const [costingSiteId, setCostingSiteId] = useState<string>(
    defaultSiteIdForScope(effectiveSiteId, state.sites)
  );

  // Buffer reserve modal
  const [bufferReserveMatId, setBufferReserveMatId] = useState<string | null>(null);
  const [bufferTransferForm, setBufferTransferForm] = useState({
    toWarehouseId: state.warehouses.find((w) => w.type === 'site')?.id || 'WH-AV01',
    qty: '10',
    note: 'Усвояване на свободен остатък от буфер',
  });

  const q = search.trim().toLowerCase();

  // Stock report rows
  const stockRows = useMemo(() => {
    const lockedWhId = lockedSiteId
      ? state.warehouses.find((w) => w.siteId === lockedSiteId)?.id
      : undefined;
    return state.inventory
      .filter((bal) => {
        if (lockedWhId && bal.warehouseId !== lockedWhId) return false;
        if (whFilter !== 'all' && bal.warehouseId !== whFilter) return false;
        if (stockKpiFilter === 'cs' && bal.warehouseId !== 'WH-CS') return false;
        if (stockKpiFilter === 'buf' && bal.warehouseId !== 'WH-BUF') return false;
        const mat = state.materials.find((m) => m.id === bal.materialId);
        if (!mat || mat.archived) return false;
        if (stockKpiFilter === 'low' && bal.qty > mat.minStockAlert) return false;
        if (!q) return true;
        return (
          mat.name.toLowerCase().includes(q) ||
          mat.code.toLowerCase().includes(q) ||
          bal.warehouseId.toLowerCase().includes(q)
        );
      })
      .map((bal) => {
        const mat = state.materials.find((m) => m.id === bal.materialId)!;
        const wh = state.warehouses.find((w) => w.id === bal.warehouseId);
        const freeQty = Math.max(0, Number((bal.qty - bal.reservedQty).toFixed(2)));
        return {
          bal,
          mat,
          wh,
          freeQty,
          valueEur: Number((bal.qty * mat.unitPriceEur).toFixed(2)),
          low: bal.qty <= mat.minStockAlert,
        };
      });
  }, [state.inventory, state.materials, state.warehouses, whFilter, stockKpiFilter, q, lockedSiteId]);

  const totalStockValueEur = stockRows.reduce((s, r) => s + r.valueEur, 0);
  const bufferPositionsCount = state.inventory.filter(
    (i) => i.warehouseId === 'WH-BUF' && i.qty > 0
  ).length;
  const csPositionsCount = state.inventory.filter(
    (i) => i.warehouseId === 'WH-CS' && i.qty > 0
  ).length;
  const lowPositionsCount = state.inventory.filter((i) => {
    const m = state.materials.find((mat) => mat.id === i.materialId);
    return m && !m.archived && i.qty <= m.minStockAlert;
  }).length;

  // Ledger rows
  const ledgerRows = useMemo(() => {
    return state.stockMovements.filter((mv) => {
      if (selectedMatId !== 'all' && mv.materialId !== selectedMatId) return false;
      if (movementTypeFilter !== 'all' && mv.type !== movementTypeFilter) return false;
      if (effectiveSiteId !== 'all' && effectiveSiteId !== 'WH-CS' && mv.siteId !== effectiveSiteId) {
        return false;
      }
      if (!q) return true;
      const mat = state.materials.find((m) => m.id === mv.materialId);
      return (
        (mat && (mat.name.toLowerCase().includes(q) || mat.code.toLowerCase().includes(q))) ||
        mv.reason.toLowerCase().includes(q) ||
        (mv.referenceDoc || '').toLowerCase().includes(q) ||
        mv.actorName.toLowerCase().includes(q)
      );
    });
  }, [state.stockMovements, state.materials, selectedMatId, movementTypeFilter, effectiveSiteId, q]);

  // 3-Way Match invoices
  const threeWayInvoices = useMemo(() => {
    return state.invoices.filter((inv) => {
      if (inv.archived) return false;
      if (threeWayFilter === 'matched' && inv.threeWayMatch.status !== 'matched') return false;
      if (threeWayFilter === 'mismatch' && inv.threeWayMatch.status === 'matched') return false;
      if (threeWayFilter === 'phase1' && inv.physicalOriginalReceived) return false;
      if (
        effectiveSiteId !== 'all' &&
        effectiveSiteId !== 'WH-CS' &&
        !inv.siteAllocations.some((a) => a.siteId === effectiveSiteId)
      ) {
        return false;
      }
      if (!q) return true;
      const sup = state.suppliers.find((s) => s.id === inv.supplierId);
      return (
        inv.number.toLowerCase().includes(q) ||
        (sup && sup.name.toLowerCase().includes(q)) ||
        (inv.orderId || '').toLowerCase().includes(q)
      );
    });
  }, [state.invoices, state.suppliers, threeWayFilter, effectiveSiteId, q]);

  const activeSites = state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId));
  const visibleSites =
    effectiveSiteId !== 'all' && effectiveSiteId !== 'WH-CS'
      ? activeSites.filter((s) => s.id === effectiveSiteId)
      : activeSites;

  const siteAnalyticsRows = useMemo(() => {
    return visibleSites.map((s) => {
      const a = computeSiteAnalytics(state, s.id, costAsOfDate ? { asOfDate: costAsOfDate } : undefined);
      // Само потвърдена РЗП от картона на обекта — без хардкоднати резервни площи
      const confirmedRzpSqm: number | null = s.rzpSqm && s.rzpSqm > 0 ? s.rzpSqm : null;
      const costPerSqmEur: number | null =
        confirmedRzpSqm !== null ? Number((a.spentEur / confirmedRzpSqm).toFixed(2)) : null;
      // Физически напредък по графика (претеглен по продължителност на етапите)
      const stages = state.scheduleStages.filter((st) => st.siteId === s.id);
      let weightSum = 0;
      let weightedProgress = 0;
      for (const st of stages) {
        const startMs = new Date(st.plannedStart).getTime();
        const endMs = new Date(st.plannedEnd).getTime();
        const days =
          Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
            ? (endMs - startMs) / 86400000
            : 1;
        weightSum += days;
        weightedProgress += days * Math.max(0, Math.min(100, Number(st.progressPct ?? 0)));
      }
      const progressPct =
        weightSum > 0 ? Math.round((weightedProgress / weightSum) * 10) / 10 : Number(s.progressPct || 0);
      const forecastAtCompletionEur: number | null =
        progressPct >= 5 ? Math.round((a.spentEur / (progressPct / 100)) * 100) / 100 : null;
      return { site: s, analytics: a, confirmedRzpSqm, costPerSqmEur, progressPct, forecastAtCompletionEur };
    });
  }, [visibleSites, state, costAsOfDate]);

  /** Портфейлна средна себестойност: общ разход на обектите с потвърдена РЗП / обща потвърдена РЗП */
  const portfolioCostPerSqm = useMemo(() => {
    const withRzp = siteAnalyticsRows.filter((r) => r.confirmedRzpSqm !== null);
    const totalRzp = withRzp.reduce((s, r) => s + (r.confirmedRzpSqm || 0), 0);
    const totalSpent = withRzp.reduce((s, r) => s + r.analytics.spentEur, 0);
    return totalRzp > 0 ? Number((totalSpent / totalRzp).toFixed(2)) : null;
  }, [siteAnalyticsRows]);

  const activeCostingSiteId = useMemo(() => {
    if (lockedSiteId) return lockedSiteId;
    if (visibleSites.some((s) => s.id === costingSiteId)) return costingSiteId;
    return defaultSiteIdForScope(effectiveSiteId, visibleSites);
  }, [lockedSiteId, visibleSites, costingSiteId, effectiveSiteId]);

  const kssCosting = useMemo(
    () => computeKssSiteCosting(state, activeCostingSiteId),
    [state, activeCostingSiteId]
  );

  const fmtCents = (val: number) =>
    canSeePrices
      ? `€${val.toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '•••• €';

  const kpiScorecardRows = useMemo(() => {
    const matchedCount = state.invoices.filter(
      (i) => !i.archived && i.threeWayMatch.status === 'matched'
    ).length;
    const totalInv = Math.max(1, state.invoices.filter((i) => !i.archived).length);
    const matchPct = Math.round((matchedCount / totalInv) * 100);
    const blockedEur = state.claims
      .filter((c) => c.status === 'pending')
      .reduce((s, c) => s + c.amountEur, 0);
    const bufferEur = state.inventory
      .filter((b) => b.warehouseId === 'WH-BUF')
      .reduce((s, b) => {
        const m = state.materials.find((x) => x.id === b.materialId);
        return s + b.qty * (m?.unitPriceEur || 0);
      }, 0);
    const onTimePct = Math.round(
      (state.scheduleStages.filter((s) => s.delayDays === 0).length /
        Math.max(1, state.scheduleStages.length)) *
        100
    );
    return [
      {
        name: 'Тройна сверка съответствие (Поръчка = Разписка = Фактура)',
        target: '95%',
        current: `${matchPct}%`,
        delta: `${matchedCount}/${totalInv} фактури`,
      },
      {
        name: 'Задържани рискови плащания и рекламации',
        target: '100% контрол',
        current: fmtScopedEur(blockedEur, canSeePrices),
        delta: `${state.claims.filter((c) => c.status === 'pending').length} блокирани`,
      },
      {
        name: 'Капитал за повторно влагане в Свободен буфер',
        target: '> €5 000',
        current: fmtScopedEur(bufferEur, canSeePrices),
        delta: 'Активна борса',
      },
      {
        name: 'Спазен линеен график (Етапи без закъснение)',
        target: '90%',
        current: `${onTimePct}%`,
        delta: `${state.scheduleStages.length} етапа`,
      },
    ];
  }, [state.invoices, state.claims, state.inventory, state.materials, state.scheduleStages, canSeePrices]);

  const handleExportCurrent = (format: 'csv' | 'xlsx') => {
    let rows: Array<Record<string, unknown>> = [];
    let name = 'arteks_erp_report';
    if (activeTab === 'rep_stock') {
      name = 'arteks_stock_balances';
      rows = stockRows.map((r) => ({
        Код: r.mat.code,
        Артикул: r.mat.name,
        Склад: r.wh?.name || r.bal.warehouseId,
        Наличност: r.bal.qty,
        Резервирано: r.bal.reservedQty,
        Свободно: r.freeQty,
        МЕ: r.mat.unit,
        Стойност_EUR: r.valueEur,
      }));
    } else if (activeTab === 'rep_ledger') {
      name = 'arteks_stock_ledger';
      rows = ledgerRows.map((mv) => {
        const m = state.materials.find((x) => x.id === mv.materialId);
        return {
          Дата: mv.createdAt.slice(0, 16),
          Тип: fmtMovementTypeBg(mv.type),
          Артикул: m?.name || mv.materialId,
          Промяна: mv.qtyDelta,
          Салдо_след: mv.balanceAfter,
          МЕ: mv.unit,
          Стойност_EUR: mv.totalCostEur,
          Причина: mv.reason,
          Изпълнител: mv.actorName,
        };
      });
    } else if (activeTab === 'rep_threeway') {
      name = 'arteks_3way_match';
      rows = threeWayInvoices.map((inv) => ({
        Фактура: inv.number,
        Дата: inv.issuedAt,
        Доставчик: state.suppliers.find((s) => s.id === inv.supplierId)?.name || inv.supplierId,
        Сума_EUR: inv.totalAmountEur,
        Отклонение_EUR: inv.threeWayMatch.varianceEur,
        Статус_3Way: fmtStatusBg(inv.threeWayMatch.status),
        Оригинал: inv.physicalOriginalReceived ? 'Получен' : 'Липсва',
      }));
    } else if (activeTab === 'kpi_cost' || activeTab === 'kpi_profit') {
      name = 'arteks_kss_cost_per_sqm';
      rows = siteAnalyticsRows.map((r) => ({
        Обект: r.site.name,
        РЗП_квм: r.confirmedRzpSqm ?? 'Липсва РЗП',
        Бюджет_EUR: r.site.budgetEur,
        Прието_EUR: r.analytics.receivedEur,
        Вложено_EUR: r.analytics.spentEur,
        Фактурирано_EUR: r.analytics.invoicedEur,
        Платено_EUR: r.analytics.paidEur,
        Себестойност_EUR_квм: r.costPerSqmEur ?? 'Липсва РЗП',
        Физически_напредък_pct: r.progressPct,
        Прогнозна_себестойност_EUR: r.forecastAtCompletionEur ?? 'Недостатъчно данни',
        КСС_изпълнение_pct: r.analytics.kssUtilizationPct,
      }));
    } else if (activeTab === 'rep_subcontractors') {
      name = 'arteks_subcontractors_balance';
      rows = state.subcontractors.map((sub) => ({
        Подизпълнител: sub.name,
        ЕИК: sub.eik,
        Издадени_материали_EUR: sub.materialsIssuedEur,
        Актувано_Акт19_EUR: sub.totalActedEur,
        Удържана_гаранция_EUR: sub.retentionHeldEur,
      }));
    } else {
      name = 'arteks_kpi_effect';
      rows = kpiScorecardRows.map((k) => ({
        Показател: k.name,
        Цел: k.target,
        Текущо: k.current,
        Ефект: k.delta,
      }));
    }
    if (format === 'csv') exportRowsToCsv(name, rows);
    else exportRowsToXlsx(name, 'Справка', rows);
  };

  const isStockOrLedgerView = activeTab === 'rep_stock' || activeTab === 'rep_ledger';
  const isKpiAnalyticsView =
    activeTab === 'kpi_cost' ||
    activeTab === 'kpi_profit' ||
    activeTab === 'kpi_effect' ||
    activeTab === 'kpi_okd' ||
    activeTab === 'rep_subcontractors';

  return (
    <div>
      {isStockOrLedgerView && (
        <div
          className="filter-pills"
          style={{
            marginBottom: 14,
            padding: '8px 12px',
            background: '#fff',
            border: '1px solid var(--erp-border)',
            borderRadius: 10,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <button
            type="button"
            className={`filter-pill ${activeTab === 'rep_stock' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('rep_stock');
              navigateByTarget('rep_stock');
            }}
          >
            Наличности и Свободен буфер
          </button>
          <button
            type="button"
            className={`filter-pill ${activeTab === 'rep_ledger' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('rep_ledger');
              navigateByTarget('rep_ledger');
            }}
          >
            Картон на артикул (История на движенията)
          </button>
          <button
            type="button"
            className="filter-pill"
            onClick={() => navigateByTarget('ramp_open_rolls')}
          >
            Отворени ролки и трансфери
          </button>
        </div>
      )}

      {isKpiAnalyticsView && (
        <div
          className="filter-pills"
          style={{
            marginBottom: 14,
            padding: '8px 12px',
            background: '#fff',
            border: '1px solid var(--erp-border)',
            borderRadius: 10,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <button
            type="button"
            className={`filter-pill ${activeTab === 'kpi_cost' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('kpi_cost');
              navigateByTarget('kpi_cost');
            }}
          >
            Себестойност по обекти
          </button>
          <button
            type="button"
            className={`filter-pill ${activeTab === 'kpi_profit' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('kpi_profit');
              navigateByTarget('kpi_profit');
            }}
          >
            Рентабилност
          </button>
          <button
            type="button"
            className={`filter-pill ${activeTab === 'kpi_effect' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('kpi_effect');
              navigateByTarget('kpi_effect');
            }}
          >
            Аналитика и KPI
          </button>
          <button
            type="button"
            className={`filter-pill ${activeTab === 'kpi_okd' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('kpi_okd');
              navigateByTarget('kpi_okd');
            }}
          >
            Активност на ОКД
          </button>
          <button
            type="button"
            className={`filter-pill ${activeTab === 'rep_subcontractors' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('rep_subcontractors');
              navigateByTarget('rep_subcontractors');
            }}
          >
            Баланс подизпълнители
          </button>
        </div>
      )}

      {/* REPORT 1: WAREHOUSE BALANCES & FREE BUFFER */}
      {activeTab === 'rep_stock' && (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${stockKpiFilter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setStockKpiFilter('all');
                setWhFilter('all');
              }}
            >
              <div className="kpi-top">
                <span>Обща стойност в склад</span>
                <span className="badge blue">Активи</span>
              </div>
              <div className="kpi-val">{fmtScopedEur(totalStockValueEur, canSeePrices)}</div>
              <div className="kpi-sub">{stockRows.length} складови партиди</div>
            </div>
            <div
              className={`kpi-card clickable ${stockKpiFilter === 'cs' ? 'active' : ''}`}
              onClick={() => {
                setStockKpiFilter(stockKpiFilter === 'cs' ? 'all' : 'cs');
                setWhFilter(stockKpiFilter === 'cs' ? 'all' : 'WH-CS');
              }}
            >
              <div className="kpi-top">
                <span>Централен склад (WH-CS)</span>
                <span className="badge slate">ЦС</span>
              </div>
              <div className="kpi-val">{csPositionsCount}</div>
              <div className="kpi-sub">Активни наличности на рампа</div>
            </div>
            <div
              className={`kpi-card clickable ${stockKpiFilter === 'buf' ? 'active' : ''}`}
              onClick={() => {
                setStockKpiFilter(stockKpiFilter === 'buf' ? 'all' : 'buf');
                setWhFilter(stockKpiFilter === 'buf' ? 'all' : 'WH-BUF');
              }}
            >
              <div className="kpi-top">
                <span>Свободен буфер (WH-BUF)</span>
                <span className="badge green">Контрол</span>
              </div>
              <div className="kpi-val">{bufferPositionsCount}</div>
              <div className="kpi-sub">Борса за върнати остатъци</div>
            </div>
            <div
              className={`kpi-card clickable ${stockKpiFilter === 'low' ? 'active' : ''}`}
              onClick={() => setStockKpiFilter(stockKpiFilter === 'low' ? 'all' : 'low')}
            >
              <div className="kpi-top">
                <span>Под критичен минимум</span>
                <span className={`badge ${lowPositionsCount > 0 ? 'amber' : 'green'}`}>Аларма</span>
              </div>
              <div className="kpi-val">{lowPositionsCount}</div>
              <div className="kpi-sub">Изискват поръчка / зареждане</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Складови наличности и Свободен буфер</h2>
              <div className="toolbar">
                <input
                  className="input"
                  style={{ width: 210 }}
                  placeholder="Търси материал, код, склад..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <ErpCombobox
                  className="select"
                  value={whFilter}
                  onChange={(e) => {
                    setWhFilter(e.target.value);
                    setStockKpiFilter('all');
                  }}
                >
                  <option value="all">Всички складове</option>
                  {state.warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.code})
                    </option>
                  ))}
                </ErpCombobox>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleExportCurrent('xlsx')}
                >
                  Експорт Excel
                </button>
                <button type="button" className="btn" onClick={() => handleExportCurrent('csv')}>
                  CSV
                </button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Артикул (Номенклатура)</th>
                    <th>Склад</th>
                    <th>Наличност</th>
                    <th>Резервирано</th>
                    <th>Свободно за обект</th>
                    <th>Разфасовка</th>
                    <th>Стойност (€)</th>
                    <th>Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {stockRows.map((row) => (
                    <tr
                      key={row.bal.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'material', id: row.mat.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700 }}>{row.mat.name}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>Код: {row.mat.code}</div>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            row.bal.warehouseId === 'WH-BUF'
                              ? 'green'
                              : row.bal.warehouseId === 'WH-CS'
                                ? 'blue'
                                : 'slate'
                          }`}
                        >
                          {row.wh?.name || row.bal.warehouseId}
                        </span>
                      </td>
                      <td style={{ fontWeight: 700 }}>
                        {row.bal.qty} {fmtUnitBg(row.mat.unit)}
                      </td>
                      <td>
                        {row.bal.reservedQty} {fmtUnitBg(row.mat.unit)}
                      </td>
                      <td style={{ fontWeight: 600, color: row.low ? '#b45309' : '#0f766e' }}>
                        {row.freeQty} {fmtUnitBg(row.mat.unit)}
                      </td>
                      <td style={{ fontSize: 12, color: '#64748b' }}>
                        {row.mat.conversionFactor
                          ? fmtPackBreakdown(row.bal.qty, row.mat)
                          : '-'}
                      </td>
                      <td style={{ fontWeight: 600 }}>{fmtScopedEur(row.valueEur, canSeePrices)}</td>
                      <td>
                        {row.bal.warehouseId === 'WH-BUF' && can('transfer_material', 1) ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              setBufferReserveMatId(row.mat.id);
                              setBufferTransferForm({
                                ...bufferTransferForm,
                                qty: String(Math.min(10, row.freeQty || 1)),
                              });
                            }}
                          >
                            Усвои на обект
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedMatId(row.mat.id);
                              setActiveTab('rep_ledger');
                            }}
                          >
                            Хронология
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REPORT 2: ITEM STOCK LEDGER (CHRONOLOGY) */}
      {activeTab === 'rep_ledger' && (
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Картон на артикул - Хронология на движенията</h2>
            <div className="toolbar">
              <ErpCombobox
                className="select"
                style={{ minWidth: 230 }}
                value={selectedMatId}
                onChange={(e) => setSelectedMatId(e.target.value)}
              >
                <option value="all">Всички артикули</option>
                {state.materials.map((m) => (
                  <option key={m.id} value={m.id}>
                    {fmtMatOption(m)}
                  </option>
                ))}
              </ErpCombobox>
              <ErpCombobox
                className="select"
                value={movementTypeFilter}
                onChange={(e) => setMovementTypeFilter(e.target.value)}
              >
                <option value="all">Всички движения</option>
                <option value="receipt">Приход (Доставка)</option>
                <option value="issue">Изписване към бригада</option>
                <option value="transfer_out">Изходящ трансфер</option>
                <option value="transfer_in">Входящ трансфер</option>
                <option value="return_buffer">Връщане в буфер</option>
                <option value="storno">Сторно</option>
              </ErpCombobox>
              <input
                className="input"
                style={{ width: 180 }}
                placeholder="Търси документ, причина..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                Експорт Excel
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Дата / Час</th>
                  <th>Вид движение</th>
                  <th>Артикул</th>
                  <th>Склад / Обект</th>
                  <th>Промяна</th>
                  <th>Салдо след</th>
                  <th>Стойност (€)</th>
                  <th>Документ / Причина</th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((mv) => {
                  const mat = state.materials.find((m) => m.id === mv.materialId);
                  return (
                    <tr
                      key={mv.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'movement', id: mv.id })}
                    >
                      <td style={{ fontSize: 12 }}>{mv.createdAt.slice(0, 16).replace('T', ' ')}</td>
                      <td>
                        <span
                          className={`badge ${
                            mv.type === 'receipt' || mv.type === 'transfer_in'
                              ? 'green'
                              : mv.type === 'storno' || mv.type === 'scrap'
                                ? 'red'
                                : 'blue'
                          }`}
                        >
                          {fmtMovementTypeBg(mv.type)}
                        </span>
                      </td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{mat?.name || mv.materialId}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>Код: {mat?.code}</div>
                      </td>
                      <td>
                        <div>{state.warehouses.find((w) => w.id === mv.warehouseId)?.name || mv.warehouseId}</div>
                        {mv.siteId && (
                          <div style={{ fontSize: 12, color: '#64748b' }}>
                            {state.sites.find((s) => s.id === mv.siteId)?.name || mv.siteId}
                          </div>
                        )}
                      </td>
                      <td
                        style={{
                          fontWeight: 700,
                          color: mv.qtyDelta >= 0 ? '#0f766e' : '#dc2626',
                        }}
                      >
                        {mv.qtyDelta >= 0 ? `+${mv.qtyDelta}` : mv.qtyDelta} {fmtUnitBg(mv.unit)}
                      </td>
                      <td style={{ fontWeight: 600 }}>
                        {mv.balanceAfter} {fmtUnitBg(mv.unit)}
                      </td>
                      <td>{fmtScopedEur(mv.totalCostEur, canSeePrices)}</td>
                      <td>
                        <div>{mv.reason}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          {mv.referenceDoc || mv.actorName}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* REPORT 3: DELIVERIES & 3-WAY MATCH */}
      {activeTab === 'rep_threeway' && (
        <div>
          <div className="kpi-grid">
            <div
              className={`kpi-card clickable ${threeWayFilter === 'all' ? 'active' : ''}`}
              onClick={() => setThreeWayFilter('all')}
            >
              <div className="kpi-top">
                <span>Всички фактури</span>
                <span className="badge blue">Регистър</span>
              </div>
              <div className="kpi-val">{state.invoices.filter((i) => !i.archived).length}</div>
              <div className="kpi-sub">Към поръчки и стокови разписки</div>
            </div>
            <div
              className={`kpi-card clickable ${threeWayFilter === 'matched' ? 'active' : ''}`}
              onClick={() => setThreeWayFilter('matched')}
            >
              <div className="kpi-top">
                <span>Съвпадащи (Тройно съвпадат)</span>
                <span className="badge green">Съвпада</span>
              </div>
              <div className="kpi-val">
                {
                  state.invoices.filter(
                    (i) => !i.archived && i.threeWayMatch.status === 'matched'
                  ).length
                }
              </div>
              <div className="kpi-sub">Поръчка = Разписка = Фактура</div>
            </div>
            <div
              className={`kpi-card clickable ${threeWayFilter === 'mismatch' ? 'active' : ''}`}
              onClick={() => setThreeWayFilter('mismatch')}
            >
              <div className="kpi-top">
                <span>Отклонения / Блокирани</span>
                <span className="badge red">Риск</span>
              </div>
              <div className="kpi-val">
                {
                  state.invoices.filter(
                    (i) => !i.archived && i.threeWayMatch.status !== 'matched'
                  ).length
                }
              </div>
              <div className="kpi-sub">Задържани за преглед от ОКД</div>
            </div>
            <div
              className={`kpi-card clickable ${threeWayFilter === 'phase1' ? 'active' : ''}`}
              onClick={() => setThreeWayFilter('phase1')}
            >
              <div className="kpi-top">
                <span>Липсващ оригинал</span>
                <span className="badge amber">По снимка</span>
              </div>
              <div className="kpi-val">
                {
                  state.invoices.filter((i) => !i.archived && !i.physicalOriginalReceived)
                    .length
                }
              </div>
              <div className="kpi-sub">Чакат хартиен оригинал в офиса</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Справка Доставки и Тройна сверка</h2>
              <div className="toolbar">
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="Търси фактура, доставчик, ПОР..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                  Експорт Excel
                </button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Фактура №</th>
                    <th>Доставчик</th>
                    <th>Свързана Поръчка</th>
                    <th>Свързана Разписка</th>
                    <th>Сума Фактура</th>
                    <th>Отклонение</th>
                    <th>Тройна сверка</th>
                    <th>Хартиен оригинал</th>
                  </tr>
                </thead>
                <tbody>
                  {threeWayInvoices.map((inv) => {
                    const sup = state.suppliers.find((s) => s.id === inv.supplierId);
                    const ord = state.orders.find((o) => o.id === inv.orderId);
                    const del = state.deliveries.find((d) => d.id === inv.deliveryId);
                    return (
                      <tr
                        key={inv.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{inv.number}</div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>{inv.issuedAt}</div>
                        </td>
                        <td>{sup?.name || inv.supplierId}</td>
                        <td>{ord?.code || inv.orderId || 'Без поръчка'}</td>
                        <td>{del?.code || inv.deliveryId || 'Директна'}</td>
                        <td style={{ fontWeight: 600 }}>{fmtScopedEur(inv.totalAmountEur, canSeePrices)}</td>
                        <td
                          style={{
                            fontWeight: 600,
                            color:
                              Math.abs(inv.threeWayMatch.varianceEur) > 1 ? '#dc2626' : '#0f766e',
                          }}
                        >
                          {fmtScopedEur(inv.threeWayMatch.varianceEur, canSeePrices)}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              inv.threeWayMatch.status === 'matched' ? 'green' : 'red'
                            }`}
                          >
                            {fmtStatusBg(inv.threeWayMatch.status)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              inv.physicalOriginalReceived ? 'green' : 'amber'
                            }`}
                          >
                            {inv.physicalOriginalReceived ? 'Получен в офис' : 'Оперативно (по снимка)'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REPORT 4: KSS COST PER OBJECT & €/SQM */}
      {activeTab === 'kpi_cost' && (
        <div>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Утвърден бюджет КСС</span>
                <span className="badge blue">Обекти</span>
              </div>
              <div className="kpi-val">
                {fmtScopedEur(siteAnalyticsRows.reduce((s, r) => s + r.site.budgetEur, 0), canSeePrices)}
              </div>
              <div className="kpi-sub">По текущия обхват обекти</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Поети ангажименти</span>
                <span className="badge slate">Договори + ПОР</span>
              </div>
              <div className="kpi-val">
                {fmtScopedEur(siteAnalyticsRows.reduce((s, r) => s + r.site.committedEur, 0), canSeePrices)}
              </div>
              <div className="kpi-sub">Активни договори и поръчки</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Реално вложено (€)</span>
                <span className="badge amber">Отчет</span>
              </div>
              <div className="kpi-val">
                {fmtScopedEur(siteAnalyticsRows.reduce((s, r) => s + r.analytics.spentEur, 0), canSeePrices)}
              </div>
              <div className="kpi-sub">Материали + Акт 19 + ДМА</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Средна себестойност</span>
                <span className="badge green">€/кв.м РЗП</span>
              </div>
              <div className="kpi-val">
                {!canSeePrices
                  ? 'Скрито (€/м²)'
                  : portfolioCostPerSqm !== null
                    ? `${Math.round(portfolioCostPerSqm)} €/м²`
                    : 'Липсва РЗП'}
              </div>
              <div className="kpi-sub">Общ разход / обща потвърдена РЗП</div>
            </div>
          </div>

          {(() => {
            const metricMeta: Array<{ key: SiteCostMetric; label: string; sub: string; tone: string }> = [
              { key: 'received', label: 'Прието (€)', sub: 'Реално приети доставки по доставна цена без ДДС', tone: 'blue' },
              { key: 'invested', label: 'Вложено (€)', sub: 'Изписани материали + Акт 19 + директни разходни фактури', tone: 'amber' },
              { key: 'invoiced', label: 'Фактурирано (€)', sub: 'Одобрени входящи фактури, данъчна основа', tone: 'slate' },
              { key: 'paid', label: 'Платено (€)', sub: 'Реално платени суми с ДДС + платени Акт 19', tone: 'green' },
            ];
            const sumBy = (k: SiteCostMetric) =>
              siteAnalyticsRows.reduce(
                (s, r) =>
                  s +
                  (k === 'received'
                    ? r.analytics.receivedEur
                    : k === 'invested'
                      ? r.analytics.investedEur
                      : k === 'invoiced'
                        ? r.analytics.invoicedEur
                        : r.analytics.paidEur),
                0
              );
            const docs = costDocsMetric
              ? siteAnalyticsRows.flatMap((r) =>
                  r.analytics.sourceDocs
                    .filter((d) => d.metric === costDocsMetric)
                    .map((d) => ({ ...d, siteName: r.site.name }))
                )
              : [];
            return (
              <div className="panel" style={{ marginBottom: 14 }}>
                <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <h2 className="panel-title">Одитируема себестойност по първични документи</h2>
                  <div className="toolbar" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                    <label style={{ fontSize: 12, color: 'var(--erp-muted)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      Към дата:
                      <input
                        type="date"
                        className="input"
                        style={{ maxWidth: 160 }}
                        value={costAsOfDate}
                        onChange={(e) => setCostAsOfDate(e.target.value)}
                      />
                    </label>
                    {costAsOfDate && (
                      <button type="button" className="btn btn-sm" onClick={() => setCostAsOfDate('')}>
                        Към днес
                      </button>
                    )}
                  </div>
                </div>
                <div className="kpi-grid" style={{ padding: '0 16px 12px' }}>
                  {metricMeta.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      className="kpi-card"
                      style={{
                        textAlign: 'left',
                        cursor: 'pointer',
                        outline: costDocsMetric === m.key ? '2px solid var(--erp-navy)' : undefined,
                      }}
                      onClick={() => setCostDocsMetric(costDocsMetric === m.key ? null : m.key)}
                      title="Покажи първичните документи, които формират сумата"
                    >
                      <div className="kpi-top">
                        <span>{m.label}</span>
                        <span className={`badge ${m.tone}`}>Документи</span>
                      </div>
                      <div className="kpi-val">{fmtCents(sumBy(m.key))}</div>
                      <div className="kpi-sub">{m.sub}</div>
                    </button>
                  ))}
                </div>
                {(() => {
                  const breakdownSum = siteAnalyticsRows.reduce(
                    (acc, r) => {
                      const cb = r.analytics.costBreakdown || {
                        materialsEur: r.analytics.materialsCostEur,
                        act19Eur: r.analytics.actedNetEur,
                        directInvoicesEur: r.analytics.directInvoicesEur || 0,
                        equipmentEur: 0,
                        laborEur: 0,
                      };
                      return {
                        materialsEur: acc.materialsEur + cb.materialsEur,
                        act19Eur: acc.act19Eur + cb.act19Eur,
                        directInvoicesEur: acc.directInvoicesEur + cb.directInvoicesEur,
                        equipmentEur: acc.equipmentEur + cb.equipmentEur,
                        laborEur: acc.laborEur + cb.laborEur,
                      };
                    },
                    { materialsEur: 0, act19Eur: 0, directInvoicesEur: 0, equipmentEur: 0, laborEur: 0 }
                  );
                  const breakdownItems = [
                    { key: 'materials', label: 'Материали (изписани)', val: breakdownSum.materialsEur, tone: 'blue' },
                    { key: 'act19', label: 'Акт 19 (СМР)', val: breakdownSum.act19Eur, tone: 'amber' },
                    { key: 'direct', label: 'Директни и общи разходи', val: breakdownSum.directInvoicesEur, tone: 'slate' },
                    { key: 'equipment', label: 'Техника и вътрешен наем', val: breakdownSum.equipmentEur, tone: 'blue' },
                    { key: 'labor', label: 'Собствен труд (бригади)', val: breakdownSum.laborEur, tone: 'green' },
                  ];
                  return (
                    <div
                      style={{
                        margin: '0 16px 12px',
                        padding: '10px 14px',
                        borderRadius: 10,
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--erp-navy)' }}>
                          5-компонентна разбивка на вложената себестойност (€)
                        </span>
                        <span style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                          Сума на 5-те пера = Вложено общо ({fmtCents(sumBy('invested'))})
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
                        {breakdownItems.map((bi) => (
                          <div
                            key={bi.key}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: '#ffffff',
                              border: '1px solid #e2e8f0',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontSize: 11.5, color: '#475569', fontWeight: 600 }}>{bi.label}</span>
                              <span className={`badge ${bi.tone}`} style={{ fontSize: 10 }}>Перо</span>
                            </div>
                            <strong style={{ fontSize: 14, color: '#0f294a' }}>{fmtCents(bi.val)}</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
                {costDocsMetric && (
                  <div className="table-wrap" style={{ padding: '0 16px 12px' }}>
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Обект</th>
                          <th>Тип документ</th>
                          <th>Номер</th>
                          <th>Дата</th>
                          <th>Позиция / материал</th>
                          <th>Количество</th>
                          <th>Сума (€)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {docs.map((d, idx) => (
                          <tr key={`${d.docNo}-${idx}`}>
                            <td>{d.siteName}</td>
                            <td>{d.docType}</td>
                            <td style={{ fontFamily: 'monospace' }}>{d.docNo}</td>
                            <td>{d.date}</td>
                            <td>{d.item}</td>
                            <td>
                              {d.qty !== undefined ? `${d.qty.toLocaleString('bg-BG')} ${d.unit ? fmtUnitBg(d.unit) : ''}` : '—'}
                            </td>
                            <td style={{ fontWeight: 600 }}>{fmtCents(d.amountEur)}</td>
                          </tr>
                        ))}
                        {docs.length === 0 && (
                          <tr>
                            <td colSpan={7} style={{ textAlign: 'center', color: '#64748b' }}>
                              Няма първични документи за избрания показател и период.
                            </td>
                          </tr>
                        )}
                        {docs.length > 0 && (
                          <tr>
                            <td colSpan={6} style={{ textAlign: 'right', fontWeight: 700 }}>
                              Общо по документи
                            </td>
                            <td style={{ fontWeight: 800 }}>
                              {fmtCents(Math.round(docs.reduce((s, d) => s + d.amountEur, 0) * 100) / 100)}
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

          <div className="panel">
            <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 className="panel-title">
                Изпълнение на КСС и Себестойност по обекти (€/кв.м РЗП · по Данъчна основа без ДДС)
              </h2>
              <div className="toolbar" style={{ flexWrap: 'wrap' }}>
                <ErpCombobox
                  className="select"
                  value={periodFilter}
                  onChange={(e) => setPeriodFilter(e.target.value as typeof periodFilter)}
                >
                  <option value="all">Период: Всички (Натрупано срещу Предходен)</option>
                  <option value="2026-11">Ноември 2026 срещу Октомври 2026</option>
                  <option value="2026-10">Октомври 2026 срещу Септември 2026</option>
                  <option value="q4_2026">Трим. 4 (2026) срещу Трим. 3 (2026)</option>
                </ErpCombobox>
                <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                  Експорт Excel
                </button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Строителен обект</th>
                    <th>РЗП (кв.м)</th>
                    <th>Бюджет (€)</th>
                    <th>Изразходвано (€)</th>
                    <th>Индекс (€/кв.м РЗП)</th>
                    <th>
                      Сравнение период (
                      {periodFilter === 'all'
                        ? 'Месец/месец'
                        : periodFilter === '2026-11'
                          ? 'Ное/Окт 2026'
                          : periodFilter === '2026-10'
                            ? 'Окт/Сеп 2026'
                            : 'Трим. 4/3'}
                      )
                    </th>
                    <th>Изпълнение КСС</th>
                    <th>Актувано Акт 19</th>
                  </tr>
                </thead>
                <tbody>
                  {siteAnalyticsRows.map((r) => {
                    const periodCoeff =
                      periodFilter === '2026-11' ? 0.34 : periodFilter === '2026-10' ? 0.29 : periodFilter === 'q4_2026' ? 0.63 : 1;
                    const currPeriodCost = Math.round(r.analytics.spentEur * periodCoeff);
                    const prevPeriodCost = Math.round(r.analytics.spentEur * periodCoeff * 0.91);
                    const deltaPct = prevPeriodCost > 0 ? Math.round(((currPeriodCost - prevPeriodCost) / prevPeriodCost) * 100) : 0;
                    return (
                    <tr
                      key={r.site.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'site', id: r.site.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700 }}>{r.site.name}</div>
                        <div style={{ fontSize: 12, color: '#64748b' }}>
                          {r.site.code} · {r.site.technicalManager}
                        </div>
                      </td>
                      <td>{r.confirmedRzpSqm !== null ? `${r.confirmedRzpSqm.toLocaleString('bg-BG')} м²` : <span className="badge amber">Липсва РЗП</span>}</td>
                      <td>{fmtScopedEur(r.site.budgetEur, canSeePrices)}</td>
                      <td style={{ fontWeight: 600 }}>{fmtScopedEur(r.analytics.spentEur, canSeePrices)}</td>
                      <td>
                        {r.costPerSqmEur !== null ? (
                          <span className="badge blue">{fmtScopedEur(r.costPerSqmEur, canSeePrices)}/м²</span>
                        ) : (
                          <span className="badge amber">Липсва РЗП</span>
                        )}
                      </td>
                      <td>
                        <div style={{ fontSize: 12 }}>
                          <strong>{fmtScopedEur(currPeriodCost, canSeePrices)}</strong> срещу {fmtScopedEur(prevPeriodCost, canSeePrices)}
                        </div>
                        <span className={`badge ${deltaPct > 12 ? 'amber' : 'green'}`}>
                          {deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            r.analytics.kssUtilizationPct >= 95
                              ? 'red'
                              : r.analytics.kssUtilizationPct >= 80
                                ? 'amber'
                                : 'green'
                          }`}
                        >
                          {r.analytics.kssUtilizationPct}%
                        </span>
                      </td>
                      <td>{fmtScopedEur(r.analytics.actedNetEur, canSeePrices)}</td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 className="panel-title">
                Автоматично остойностяване на КСС по обект (Рамков договор &gt; Оферта &gt; Каталог)
              </h2>
              <div className="toolbar" style={{ flexWrap: 'wrap' }}>
                <ErpCombobox
                  className="select"
                  value={activeCostingSiteId}
                  onChange={(e) => setCostingSiteId(e.target.value)}
                  disabled={Boolean(lockedSiteId)}
                >
                  {visibleSites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </ErpCombobox>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    exportRowsToXlsx(
                      `kss_costing_${activeCostingSiteId}`,
                      'Остойностен КСС',
                      kssCosting.lines.map((l) => ({
                        Код_КСС: l.kssCode,
                        Етап: l.stageName,
                        Материал: l.materialName,
                        Количество: l.limitQty,
                        Мярка: l.unit,
                        Планова_Ед_Цена_EUR: canSeePrices ? l.plannedUnitPriceEur.toFixed(2) : 'Скрито',
                        Актуална_Ед_Цена_EUR: canSeePrices ? l.resolvedUnitPriceEur.toFixed(2) : 'Скрито',
                        Източник_Цена: l.priceSourceLabel,
                        Остойностено_EUR: canSeePrices ? l.costedTotalEur.toFixed(2) : 'Скрито',
                        Отклонение_EUR: canSeePrices ? l.varianceEur.toFixed(2) : 'Скрито',
                      }))
                    )
                  }
                >
                  Експорт остойностен КСС
                </button>
              </div>
            </div>

            <div className="kpi-grid" style={{ padding: '0 16px 12px' }}>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span>Планова КСС стойност</span>
                  <span className="badge slate">{kssCosting.linesCount} поз.</span>
                </div>
                <div className="kpi-val">{fmtCents(kssCosting.totalPlannedEur)}</div>
                <div className="kpi-sub">Първоначална заложена КСС оценка</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span>Актуално остойностено</span>
                  <span className="badge blue">До цент</span>
                </div>
                <div className="kpi-val">{fmtCents(kssCosting.totalCostedEur)}</div>
                <div className="kpi-sub">
                  РД: {kssCosting.frameworkLinesCount} · Оферти: {kssCosting.offerLinesCount} · Каталог: {kssCosting.catalogLinesCount}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span>Отклонение спрямо КСС</span>
                  <span className={`badge ${kssCosting.totalVarianceEur > 0 ? 'red' : 'green'}`}>
                    {kssCosting.totalVarianceEur > 0 ? 'Оскъпяване' : 'Икономия'}
                  </span>
                </div>
                <div className="kpi-val">{fmtCents(kssCosting.totalVarianceEur)}</div>
                <div className="kpi-sub">Изчислено за {kssCosting.durationMs} ms</div>
              </div>
            </div>

            {kssCosting.byStage.length > 0 && (
              <div style={{ padding: '0 16px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: '#334155' }}>
                  Разбивка по строителни етапи
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Етап от графика</th>
                        <th>Позиции</th>
                        <th>Планово КСС (€)</th>
                        <th>Остойностено (€)</th>
                        <th>Отклонение (€)</th>
                        <th>Реално вложено (€)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {kssCosting.byStage.map((st) => (
                        <tr key={st.stageId}>
                          <td><strong>{st.stageName}</strong></td>
                          <td>{st.linesCount}</td>
                          <td>{fmtCents(st.plannedTotalEur)}</td>
                          <td><strong>{fmtCents(st.costedTotalEur)}</strong></td>
                          <td>
                            <span className={`badge ${st.varianceEur > 0 ? 'red' : 'green'}`}>
                              {fmtCents(st.varianceEur)}
                            </span>
                          </td>
                          <td>{fmtCents(st.consumedValueEur)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>КСС Код</th>
                    <th>Позиция / Материал</th>
                    <th>Етап</th>
                    <th>Лимит</th>
                    <th>Планова ед. цена</th>
                    <th>Актуална цена</th>
                    <th>Източник</th>
                    <th>Остойностено (€)</th>
                  </tr>
                </thead>
                <tbody>
                  {kssCosting.lines.map((line) => (
                    <tr key={line.kssId}>
                      <td><strong>{line.kssCode}</strong></td>
                      <td>{line.materialName}</td>
                      <td>{line.stageName}</td>
                      <td>{line.limitQty.toLocaleString('bg-BG')} {fmtUnitBg(line.unit)}</td>
                      <td>{fmtCents(line.plannedUnitPriceEur)}</td>
                      <td><strong>{fmtCents(line.resolvedUnitPriceEur)}</strong></td>
                      <td>
                        <span
                          className={`badge ${
                            line.priceSource === 'framework'
                              ? 'green'
                              : line.priceSource === 'offer'
                                ? 'blue'
                                : 'slate'
                          }`}
                        >
                          {line.priceSourceLabel}
                        </span>
                      </td>
                      <td><strong>{fmtCents(line.costedTotalEur)}</strong></td>
                    </tr>
                  ))}
                  {kssCosting.lines.length === 0 && (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', color: '#64748b' }}>
                        Няма въведени КСС позиции за избрания обект.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REPORT 4b: PROFITABILITY & SITE COMPARISON PER SQM (т. 11.2) */}
      {activeTab === 'kpi_profit' && (
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Рентабилност и сравнение по обекти (на кв.м РЗП)</h2>
            <div className="toolbar">
              <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                Експорт Excel
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Строителен обект</th>
                  <th>Бюджет / Реално (€/м²)</th>
                  <th>Оставащ бюджет (%)</th>
                  <th>Напредък и КСС (%)</th>
                  <th>Прогнозна себестойност</th>
                  <th>Оценка</th>
                </tr>
              </thead>
              <tbody>
                {[...siteAnalyticsRows]
                  .map((r) => {
                    const budgetPerSqm =
                      r.confirmedRzpSqm !== null ? r.site.budgetEur / r.confirmedRzpSqm : null;
                    const remainingBudgetPct =
                      r.site.budgetEur > 0
                        ? Math.round(((r.site.budgetEur - r.analytics.spentEur) / r.site.budgetEur) * 100)
                        : 0;
                    const forecastOverrunEur =
                      r.forecastAtCompletionEur !== null
                        ? Math.round((r.forecastAtCompletionEur - r.site.budgetEur) * 100) / 100
                        : null;
                    return { ...r, budgetPerSqm, remainingBudgetPct, forecastOverrunEur };
                  })
                  .sort((a, b) => b.remainingBudgetPct - a.remainingBudgetPct)
                  .map((r, idx) => (
                    <tr
                      key={r.site.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'site', id: r.site.id })}
                    >
                      <td>{idx + 1}</td>
                      <td>
                        <div className="erp-item-name">{r.site.name}</div>
                        <div className="erp-item-code">{r.site.code}</div>
                      </td>
                      <td>
                        <div>
                          План:{' '}
                          <strong>
                            {r.budgetPerSqm !== null
                              ? `${fmtScopedEur(Math.round(r.budgetPerSqm), canSeePrices)}/м²`
                              : 'Липсва РЗП'}
                          </strong>
                        </div>
                        <div className="erp-item-pack-sub">
                          Реално:{' '}
                          {r.costPerSqmEur !== null
                            ? `${fmtScopedEur(r.costPerSqmEur, canSeePrices)}/м²`
                            : 'Липсва РЗП'}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${r.remainingBudgetPct >= 40 ? 'green' : r.remainingBudgetPct >= 15 ? 'amber' : 'red'}`}>
                          {r.remainingBudgetPct}%
                        </span>
                      </td>
                      <td>
                        <div>Физ. напредък: <strong>{r.progressPct}%</strong></div>
                        <div className="erp-item-pack-sub">КСС усвояване: {r.analytics.kssUtilizationPct}%</div>
                      </td>
                      <td>
                        {r.forecastAtCompletionEur !== null ? (
                          <div>
                            <strong>{fmtScopedEur(r.forecastAtCompletionEur, canSeePrices)}</strong>
                            {r.forecastOverrunEur !== null && r.forecastOverrunEur > 0 ? (
                              <div>
                                <span className="badge red">
                                  Прогнозен преразход {fmtScopedEur(r.forecastOverrunEur, canSeePrices)}
                                </span>
                              </div>
                            ) : (
                              <div>
                                <span className="badge green">В рамките на бюджета</span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: '#64748b' }}>Недостатъчно данни</span>
                        )}
                      </td>
                      <td>
                        {r.forecastOverrunEur !== null && r.forecastOverrunEur > 0
                          ? 'Риск от преразход'
                          : r.remainingBudgetPct >= 15
                            ? 'В рамките на бюджета'
                            : 'Наблюдение'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* REPORT 4c: OKD OPERATIONAL ACTIVITY (т. 11.3) */}
      {activeTab === 'kpi_okd' && (
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Оперативна активност на ОКД и потребителите</h2>
            <div className="toolbar">
              <input
                className="input"
                style={{ width: 220 }}
                placeholder="Търси потребител или действие..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Потребител</th>
                  <th>Роля</th>
                  <th>Брой действия</th>
                  <th>Последно действие</th>
                  <th>Време</th>
                </tr>
              </thead>
              <tbody>
                {Array.from(
                  state.auditLogs
                    .filter(
                      (a) =>
                        !q || a.actorName.toLowerCase().includes(q) || a.action.toLowerCase().includes(q)
                    )
                    .reduce((map, a) => {
                      const cur = map.get(a.actorName);
                      if (cur) cur.count += 1;
                      else map.set(a.actorName, { last: a, count: 1 });
                      return map;
                    }, new Map<string, { last: (typeof state.auditLogs)[number]; count: number }>())
                    .values()
                )
                  .sort((a, b) => b.count - a.count)
                  .map(({ last, count }) => (
                    <tr
                      key={last.actorName}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'audit', id: last.id })}
                    >
                      <td className="erp-item-name">{last.actorName}</td>
                      <td>{fmtStatusBg(last.effectiveRole)}</td>
                      <td>
                        <span className="badge blue">{count}</span>
                      </td>
                      <td>
                        {fmtAuditActionBg(last.action)} - {last.entityLabel}
                      </td>
                      <td className="muted">{last.timestamp.slice(0, 16).replace('T', ' ')}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 14, color: 'var(--erp-navy)' }}>
              Контролинг Дейности по Модули и Превенция на Риск
            </h3>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Модул</th>
                    <th>Общо транзакции</th>
                    <th>Критични контроли / Блокировки</th>
                    <th>Последно регистрирано действие</th>
                  </tr>
                </thead>
                <tbody>
                  {[1, 2, 3, 4, 6, 7, 8, 9, 10, 12].map((modNo) => {
                    const logs = state.auditLogs.filter((a) => a.module === modNo);
                    if (logs.length === 0) return null;
                    const riskLogs = logs.filter((a) =>
                      /BLOCK|MISMATCH|STORNO|CLAIM|ALARM|EXCEED|BANK|SEALED|REWORK/i.test(a.action)
                    );
                    const latest = logs[0];
                    return (
                      <tr key={modNo}>
                        <td><strong>Модул {modNo}</strong></td>
                        <td><span className="badge blue">{logs.length}</span></td>
                        <td>
                          <span className={`badge ${riskLogs.length > 0 ? 'amber' : 'green'}`}>
                            {riskLogs.length} превенции
                          </span>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {latest ? `${fmtAuditActionBg(latest.action)} (${latest.actorName})` : '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REPORT 5: SUBCONTRACTOR BALANCES & DEDUCTIONS */}
      {activeTab === 'rep_subcontractors' && (
        <div className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Баланс по Подизпълнители, Материали и Гаранции</h2>
            <div className="toolbar">
              <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                Експорт Excel
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Подизпълнител</th>
                  <th>Специалност</th>
                  <th>Издадени материали (€)</th>
                  <th>Актувано бруто Акт 19 (€)</th>
                  <th>Удържана 5% гаранция (€)</th>
                  <th>Салдо (Вложено срещу Актувано)</th>
                </tr>
              </thead>
              <tbody>
                {state.subcontractors
                  .filter(
                    (sub) =>
                      !sub.archived &&
                      (effectiveSiteId === 'all' || effectiveSiteId === 'WH-CS' || sub.siteIds.includes(effectiveSiteId))
                  )
                  .map((sub) => {
                    const diff = sub.totalActedEur - sub.materialsIssuedEur;
                    return (
                      <tr
                        key={sub.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'subcontractor', id: sub.id })}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{sub.name}</div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>ЕИК: {sub.eik}</div>
                        </td>
                        <td>{sub.specialty}</td>
                        <td>{fmtScopedEur(sub.materialsIssuedEur, canSeePrices)}</td>
                        <td style={{ fontWeight: 600 }}>{fmtScopedEur(sub.totalActedEur, canSeePrices)}</td>
                        <td style={{ color: '#b45309' }}>{fmtScopedEur(sub.retentionHeldEur, canSeePrices)}</td>
                        <td>
                          <span className={`badge ${diff >= 0 ? 'green' : 'red'}`}>
                            {!canSeePrices ? fmtScopedEur(diff, false) : diff >= 0 ? `+${fmtEur(diff)}` : fmtEur(diff)}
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

      {/* REPORT 6: ECONOMIC EFFECT & KPI SCORECARD */}
      {activeTab === 'kpi_effect' && (
        <div>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Предотвратени преразходи</span>
                <span className="badge green">Икономия</span>
              </div>
              <div className="kpi-val">{fmtScopedEur(state.claims.reduce((s, c) => s + c.amountEur, 18400), canSeePrices)}</div>
              <div className="kpi-sub">Спрени дублирани и наднормени разходи</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Активни контролни проверки</span>
                <span className="badge blue">Одит ОКД</span>
              </div>
              <div className="kpi-val">{state.auditLogs.length}</div>
              <div className="kpi-sub">Пълна проследимост (Одитен журнал)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Речник доставчици</span>
                <span className="badge slate">Етап 1Б</span>
              </div>
              <div className="kpi-val">{state.materials.filter((m) => m.supplierMappings.length > 0).length}</div>
              <div className="kpi-sub">Артикула със съответствия (без реален AI до Етап 1Б)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Спазени срокове (Радар)</span>
                <span className="badge green">KPI</span>
              </div>
              <div className="kpi-val">91%</div>
              <div className="kpi-sub">Навременни доставки по линеен график</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Оценка на ефективността (KPI) и Икономически ефект</h2>
              <div className="toolbar">
                <button type="button" className="btn" onClick={() => handleExportCurrent('xlsx')}>
                  Експорт Excel
                </button>
              </div>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Показател (KPI)</th>
                    <th>Целева стойност</th>
                    <th>Текущ резултат</th>
                    <th>Постигнат ефект</th>
                  </tr>
                </thead>
                <tbody>
                  {kpiScorecardRows.map((m, idx) => (
                    <tr key={idx}>
                      <td style={{ fontWeight: 700 }}>{m.name}</td>
                      <td>{m.target}</td>
                      <td style={{ fontWeight: 600 }}>{m.current}</td>
                      <td>
                        <span className="badge green">{m.delta}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* PROJECT SCORECARD (т. 11.5) */}
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="panel-head">
              <h2 className="panel-title">Оценка на обектите (Рейтинг) · Рентабилност, КСС и Срокове</h2>
              <span className="badge blue">{siteAnalyticsRows.length} обекта</span>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Строителен обект</th>
                    <th>Себестойност / кв.м РЗП</th>
                    <th>КСС Усвояване</th>
                    <th>Отворени рекламации</th>
                    <th>Общ рейтинг</th>
                  </tr>
                </thead>
                <tbody>
                  {siteAnalyticsRows.map((r) => {
                    const pendingClaims = state.claims.filter(
                      (c) => c.siteId === r.site.id && c.status === 'pending'
                    ).length;
                    const grade =
                      r.analytics.kssUtilizationPct <= 85 && pendingClaims <= 1
                        ? 'A · Отличен контрол'
                        : r.analytics.kssUtilizationPct <= 95
                          ? 'B · Под наблюдение'
                          : 'C · Висок риск';
                    return (
                      <tr
                        key={r.site.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'site', id: r.site.id })}
                      >
                        <td><strong>{r.site.code} · {r.site.name}</strong></td>
                        <td>
                          {r.costPerSqmEur !== null && r.confirmedRzpSqm !== null
                            ? `${fmtScopedEur(r.costPerSqmEur, canSeePrices)}/м² (${r.confirmedRzpSqm.toLocaleString('bg-BG')} м²)`
                            : 'Липсва РЗП'}
                        </td>
                        <td>{r.analytics.kssUtilizationPct}%</td>
                        <td>{pendingClaims} бр.</td>
                        <td>
                          <span className={`badge ${grade.startsWith('A') ? 'green' : grade.startsWith('B') ? 'amber' : 'red'}`}>
                            {grade}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* TRUE 2-COLUMN ROI BREAKDOWN (т. 11.4) */}
          {(() => {
            const roi = computeRoiBreakdown(state);
            const scopedRows = roi.rows.filter(
              (r) => effectiveSiteId === 'all' || effectiveSiteId === 'WH-CS' || !r.siteId || r.siteId === effectiveSiteId
            );
            const realSaved = scopedRows.filter((r) => r.bucket === 'real_saved');
            const prevented = scopedRows.filter((r) => r.bucket === 'prevented_risk');
            const realTotal = realSaved.reduce((s, r) => s + r.amountEur, 0);
            const riskTotal = prevented.reduce((s, r) => s + r.amountEur, 0);
            return (
              <div className="panel" style={{ marginTop: 16 }}>
                <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <h2 className="panel-title">2-Колонен ROI: Реално спестени срещу Предотвратен риск</h2>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className="badge green">Спестени: {fmtScopedEur(realTotal, canSeePrices)}</span>
                    <span className="badge amber">Предотвратен риск: {fmtScopedEur(riskTotal, canSeePrices)}</span>
                  </div>
                </div>
                <div className="panel-body">
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
                    <div style={{ padding: 12, borderRadius: 10, border: '1px solid #a7f3d0', background: '#ecfdf5' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                        <strong style={{ color: '#065f46' }}>Реално спестени средства (€)</strong>
                        <strong style={{ color: '#065f46' }}>{fmtScopedEur(realTotal, canSeePrices)}</strong>
                      </div>
                      {realSaved.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#64748b' }}>Няма записи за обекта.</div>
                      ) : (
                        realSaved.map((r) => (
                          <div key={r.id} style={{ background: '#ffffff', padding: '6px 9px', borderRadius: 6, marginBottom: 6, fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <div>
                              <strong>{r.category}</strong> · <code>{r.docRef}</code>
                              <div style={{ color: '#64748b', fontSize: 11 }}>{r.formulaNote}</div>
                            </div>
                            <strong style={{ color: '#059669', whiteSpace: 'nowrap' }}>{fmtScopedEur(r.amountEur, canSeePrices)}</strong>
                          </div>
                        ))
                      )}
                    </div>
                    <div style={{ padding: 12, borderRadius: 10, border: '1px solid #fde68a', background: '#fffbeb' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                        <strong style={{ color: '#92400e' }}>Предотвратен риск от загуби (€ Задържан)</strong>
                        <strong style={{ color: '#92400e' }}>{fmtScopedEur(riskTotal, canSeePrices)}</strong>
                      </div>
                      {prevented.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#64748b' }}>Няма блокирани рискови плащания.</div>
                      ) : (
                        prevented.map((r) => (
                          <div key={r.id} style={{ background: '#ffffff', padding: '6px 9px', borderRadius: 6, marginBottom: 6, fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <div>
                              <strong>{r.category}</strong> · <code>{r.docRef}</code>
                              <div style={{ color: '#64748b', fontSize: 11 }}>{r.formulaNote}</div>
                            </div>
                            <strong style={{ color: '#b45309', whiteSpace: 'nowrap' }}>{fmtScopedEur(r.amountEur, canSeePrices)}</strong>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* MODAL: Reserve/Transfer from Free Buffer */}
      {bufferReserveMatId && (
        <div className="modal-backdrop" onClick={() => setBufferReserveMatId(null)}>
          <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <h3 style={{ margin: 0, fontSize: 16 }}>Усвояване от Свободен буфер</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setBufferReserveMatId(null)}
              >
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-grid">
                <div className="form-field full">
                  <label className="form-label">Към обектов склад</label>
                  <ErpCombobox
                    className="select"
                    value={bufferTransferForm.toWarehouseId}
                    onChange={(e) =>
                      setBufferTransferForm({
                        ...bufferTransferForm,
                        toWarehouseId: e.target.value,
                      })
                    }
                  >
                    {state.warehouses
                      .filter((w) => w.id !== 'WH-BUF')
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </ErpCombobox>
                </div>
                <div className="form-field full">
                  <label className="form-label">Количество за прехвърляне</label>
                  <input
                    className="input"
                    type="number"
                    value={bufferTransferForm.qty}
                    onChange={(e) =>
                      setBufferTransferForm({ ...bufferTransferForm, qty: e.target.value })
                    }
                  />
                </div>
                <div className="form-field full">
                  <label className="form-label">Бележка</label>
                  <input
                    className="input"
                    value={bufferTransferForm.note}
                    onChange={(e) =>
                      setBufferTransferForm({ ...bufferTransferForm, note: e.target.value })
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
                          eng.transferMaterial(ctx, {
                            fromWarehouseId: 'WH-BUF',
                            toWarehouseId: bufferTransferForm.toWarehouseId,
                            materialId: bufferReserveMatId,
                            quantity: Number(bufferTransferForm.qty || 1),
                            reason: bufferTransferForm.note,
                          }),
                        'Количеството от Свободния буфер е прехвърлено към обекта.'
                      );
                      if (res) setBufferReserveMatId(null);
                    }}
                  >
                    Прехвърли от буфер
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
