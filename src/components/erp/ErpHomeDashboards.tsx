'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import { computeRootMenuBadge, ERP_ROLES, MENU_BY_ROLE } from '@/lib/erp/catalog';
import { useErp } from '@/lib/erp/context';
import { computePilotHomeMetrics, computeSiteAnalytics } from '@/lib/erp/engine';
import { compute14DayScheduleRadar } from '@/lib/erp/kssMapping';
import { normalizeTargetTab, type ErpValidSubTabId } from '@/lib/erp/routing';
import type { MenuRootItem } from '@/lib/erp/types';
import {
  ConstructionSkylineSvg,
  ErpIcon,
  fmtAuditActionBg,
  fmtAuditSummaryBg,
  fmtEur,
  fmtStatusBg,
  fmtUnitBg,
  isMissingOriginalOver3Days,
  OriginBadge,
} from './ErpIcons';
import { OkdAiBriefingPanel } from './ErpAiComponents';

function downloadCsvLines(filename: string, headers: string[], rows: string[][]) {
  const csv = [
    headers.join(','),
    ...rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')),
  ].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ErpHomeDashboard() {
  const {
    state,
    effectiveRole,
    effectiveUser,
    canSeePrices,
    lockedSiteId,
    selectedSiteId,
    setSelectedSiteId,
    navigateByTarget,
    setDrawer,
    can,
  } = useErp();

  const [selectedChipUserId, setSelectedChipUserId] = useState<string>(
    () => state.users[0]?.id || 'USR-07'
  );
  const [nfcCheckIns, setNfcCheckIns] = useState<
    Array<{
      id: string;
      time: string;
      name: string;
      chipId: string;
      freq: string;
      dept: string;
      photoUrl?: string;
    }>
  >([]);

  const effectiveSiteFilter = lockedSiteId || selectedSiteId;
  const siteScopeId = effectiveSiteFilter === 'WH-CS' ? 'all' : effectiveSiteFilter;
  const siteMatch = (sId?: string) => siteScopeId === 'all' || !sId || sId === siteScopeId;

  const centralWhStockCount = state.inventory.filter(
    (b) => b.warehouseId === 'WH-CS' && b.qty > 0
  ).length;
  const centralWhDmaCount = state.dmaAssets.filter(
    (d) => !d.archived && d.locationType === 'warehouse' && d.warehouseId === 'WH-CS'
  ).length;

  const visibleSites = useMemo(
    () =>
      state.sites.filter(
        (s) => !s.archived && (siteScopeId === 'all' || s.id === siteScopeId)
      ),
    [state.sites, siteScopeId]
  );

  const visibleRequests = useMemo(
    () =>
      state.requests.filter(
        (r) => !r.archived && (siteScopeId === 'all' || r.siteId === siteScopeId)
      ),
    [state.requests, siteScopeId]
  );

  const visibleOrders = useMemo(
    () =>
      state.orders.filter(
        (o) => !o.archived && (siteScopeId === 'all' || o.siteId === siteScopeId)
      ),
    [state.orders, siteScopeId]
  );

  const visibleClaims = useMemo(
    () =>
      state.claims.filter(
        (c) => siteScopeId === 'all' || c.siteId === siteScopeId
      ),
    [state.claims, siteScopeId]
  );

  const visibleInvoices = useMemo(
    () =>
      state.invoices.filter((inv) =>
        siteScopeId === 'all'
          ? !inv.archived
          : !inv.archived && inv.siteAllocations.some((a) => a.siteId === siteScopeId)
      ),
    [state.invoices, siteScopeId]
  );

  const pilot = useMemo(
    () => computePilotHomeMetrics(state, siteScopeId),
    [state, siteScopeId]
  );

  const radarAlerts = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const horizon = state.settings.radarHorizonDays || 14;
    return visibleSites.flatMap((s) =>
      compute14DayScheduleRadar(state, s.id, todayIso, horizon)
    );
  }, [state, visibleSites]);

  const pendingClaims = visibleClaims.filter((c) => c.status === 'pending');
  const heldInvoices = visibleInvoices.filter(
    (inv) => inv.threeWayMatch.status === 'mismatch_hold' || inv.paymentStatus === 'blocked_claim'
  );
  const urgentInvoices = visibleInvoices.filter((inv) => inv.paymentStatus === 'urgent');
  const approvedInvoices = visibleInvoices.filter(
    (inv) => inv.paymentStatus === 'pending' && inv.threeWayMatch.status === 'matched'
  );
  const paidInvoices = visibleInvoices.filter((inv) => inv.paymentStatus === 'paid_bank');
  const missingOriginalInvoices = visibleInvoices.filter(
    (inv) => !inv.physicalOriginalReceived && isMissingOriginalOver3Days(inv.issuedAt)
  );
  const openRequests = visibleRequests.filter((r) => r.status === 'new');
  const activeOrders = visibleOrders.filter(
    (o) => o.status === 'sent' || o.status === 'partially_delivered' || o.status === 'draft'
  );
  const pendingRampDeliveries = state.deliveries.filter(
    (d) =>
      (d.status === 'draft_ramp' || d.status === 'pending_office') &&
      siteMatch(d.siteId)
  );
  const inTransitTransfers = state.deliveries.filter(
    (d) =>
      d.kind === 'internal_transfer' &&
      d.status === 'in_transit' &&
      siteMatch(d.siteId)
  );
  const unmappedKss = state.kssLimits.filter(
    (k) => !k.archived && k.mappingStatus === 'unmapped' && siteMatch(k.siteId)
  );
  const kssWarnPct = pilot.kssWarnThresholdPct;
  const criticalKssLines = state.kssLimits
    .filter((k) => {
      if (k.archived || !siteMatch(k.siteId)) return false;
      if (k.mappingStatus === 'unmapped') return true;
      if (k.limitQty <= 0) return false;
      return (k.consumedQty / k.limitQty) * 100 >= kssWarnPct;
    })
    .slice(0, 8);

  const activeFrameworkContracts = state.contracts.filter(
    (c) => !c.archived && c.kind === 'supplier_framework' && c.status === 'active'
  );
  const activeOffers = state.offers.filter((o) => !o.archived && o.status !== 'closed');
  const bankAlarms = state.bankBatches.flatMap((b) =>
    b.rows.filter(
      (r) =>
        r.alarmType === 'unapproved_paid' ||
        r.alarmType === 'UNAPPROVED_PAYMENT_DETECTED' ||
        r.alarmType === 'double_payment' ||
        r.alarmType === 'no_invoice'
    )
  );
  const pendingAct19 = state.act19List.filter(
    (a) => a.status !== 'paid' && siteMatch(a.siteId)
  );
  const riskConcreteBatches = state.concreteBatches.filter(
    (b) => b.status === 'risk' && siteMatch(b.siteId)
  );
  const visibleConcreteBatches = state.concreteBatches.filter((b) => siteMatch(b.siteId));
  const visibleDrawings = state.drawings.filter((d) => d.isCurrent && siteMatch(d.siteId));
  const visibleVipChanges = state.vipChanges.filter((v) => siteMatch(v.siteId));
  const bufferInventory = state.inventory.filter(
    (b) => (b.warehouseId === 'WH-BUF' || b.warehouseId === 'WH-CS') && b.qty > 0
  );
  const siteWarehouseIds = useMemo(() => {
    const ids = new Set<string>();
    state.warehouses.forEach((w) => {
      if (w.siteId && (siteScopeId === 'all' || w.siteId === siteScopeId)) ids.add(w.id);
    });
    return ids;
  }, [state.warehouses, siteScopeId]);
  const siteInventory = state.inventory.filter(
    (b) => siteWarehouseIds.has(b.warehouseId) && b.qty > 0
  );
  const siteIssues = state.stockMovements.filter(
    (m) => m.type === 'issue' && siteMatch(m.siteId)
  );

  const roleDef = ERP_ROLES[effectiveRole];
  const heroCopyByRole = {
    okd: {
      kicker: 'Контролен център · Отдел ОКД (Администратор)',
      title: 'Оперативен контрол върху обекти, доставки, КСС и разходи',
      sub: 'Пълен преглед и одобрение на рекламации, лимити по КСС, отклонения при тройна сверка, договори по Акт 19 и GPS логистика.',
    },
    ceo: {
      kicker: 'Изпълнително ръководство · 360° преглед',
      title: 'Финансово-оперативно състояние на ARTEKS ENGINEERING',
      sub: 'Режим „Само преглед“: бюджет срещу ангажиран ресурс, себестойност по обекти, икономически ефект и Журнал на промените.',
    },
    operator: {
      kicker: 'Оператор офис · Двуфазно заприхождаване и счетоводство',
      title: 'Фактури, тройна сверка, банкови плащания и Акт 19',
      sub: 'Обработка на пристигнали документи от рампа, контрол Поръчка = Приемане = Фактура, банкови разплащания и оригинали.',
    },
    buyer: {
      kicker: 'ПТО Снабдяване · Заявки, Оферти и Поръчки',
      title: 'Заявки от обекти, Офертен трезор и Външни поръчки',
      sub: 'Консолидиране на заявки след проверка в ЦС и Свободен буфер, сравнение на цени по оферти и управление на рамкови договори.',
    },
    tpo: {
      kicker: 'ТПО / Архитектура / Конструктори · Проектен контрол',
      title: 'КСС бюджети, 14-дневен радар, Чертежи и VIP промени',
      sub: 'Свързване на КСС позиции, контрол на лимити по нива, качество на бетон и арматура, Акт 19 и ревизии на чертежи.',
    },
    cs: {
      kicker: 'Централен склад и Рампа · Живи складови операции',
      title: 'Приемане на рампа, Трансфери, ДМА техника и GPS курсове',
      sub: 'Опашка очаквани доставки, двустъпкови трансфери към обекти, управление на Свободен буфер, кофраж и сервиз на ДМА.',
    },
    storekeeper: {
      kicker: 'Приобектов склад · Таблетен терминален режим',
      title: 'Работно табло за Домакин на обект (без цени и оферти)',
      sub: 'Прием на рампа, потвърждение на трансфери, изписване към бригади и ДМА с NFC чип и офлайн опашка.',
    },
    site_manager: {
      kicker: 'Технически ръководител · Зачислен обект',
      title: 'Оперативно управление на строителния обект (без цени)',
      sub: 'Заявки за материали, предстоящи етапи по график, потвърждение на трансфери, бетон, чертежи и непредвидени СМР.',
    },
    inspector: {
      kicker: 'Мобилен теренен ревизор · Инспектор Контролинг',
      title: 'Сляпа ABC инвентаризация, ОКД проверки и Свободен буфер',
      sub: 'Теренни проверки с GPS и снимки, контрол на отворени ролки, рекламации, рисков бетон и моточасове на техника.',
    },
    accounting: {
      kicker: 'Външен счетоводен обмен и RFID чек-ин (Само за четене)',
      title: 'Ежедневен банков пакет и NFC терминал за персонал',
      sub: 'Преглед и експорт на одобрени, спешни и блокирани фактури и идентификация с 13.56 MHz / 125 kHz чип карта.',
    },
  }[effectiveRole];

  const heroActions = useMemo((): Array<{
    label: string;
    icon: React.ComponentProps<typeof ErpIcon>['name'];
    tab: ErpValidSubTabId;
    primary?: boolean;
  }> => {
    switch (effectiveRole) {
      case 'okd':
        return [
          { label: `Тройна сверка и Банка (${heldInvoices.length})`, icon: 'bank' as const, tab: 'rep_threeway', primary: true },
          { label: `Заявки и Поръчки (${openRequests.length})`, icon: 'cart' as const, tab: 'proc_requests' },
          { label: 'КСС и Лимити', icon: 'layers' as const, tab: 'wh_kss' },
          { label: 'Обекти и Складове', icon: 'pin' as const, tab: 'nom_sites' },
          { label: 'KPI Себестойност', icon: 'chart' as const, tab: 'kpi_cost' },
        ];
      case 'ceo':
        return [
          { label: 'KPI Себестойност', icon: 'chart' as const, tab: 'kpi_cost', primary: true },
          { label: 'КСС и Лимити', icon: 'layers' as const, tab: 'wh_kss' },
          { label: 'Тройна сверка и Банка', icon: 'bank' as const, tab: 'rep_threeway' },
          { label: 'Одитен журнал', icon: 'shield' as const, tab: 'adm_audit' },
        ];
      case 'buyer':
        return [
          { label: `Заявки от обекти (${openRequests.length} нови)`, icon: 'clipboard' as const, tab: 'proc_requests', primary: true },
          { label: 'Оферти и Договори', icon: 'doc' as const, tab: 'proc_tenders' },
          { label: `Поръчки (${activeOrders.length})`, icon: 'cart' as const, tab: 'proc_orders' },
          { label: 'Свободен буфер', icon: 'box' as const, tab: 'rep_stock' },
        ];
      case 'operator':
        return [
          { label: `Фактури и Тройна сверка (${heldInvoices.length})`, icon: 'inbox' as const, tab: 'wh_invoices', primary: true },
          { label: `Заприхождаване от рампа (${pendingRampDeliveries.length})`, icon: 'doc' as const, tab: 'wh_receipts' },
          { label: 'Банков обмен', icon: 'bank' as const, tab: 'proc_bank' },
          { label: 'Акт 19 и Подизпълнители', icon: 'people' as const, tab: 'sub_act19' },
        ];
      case 'tpo':
        return [
          { label: `КСС и Мапинг (${unmappedKss.length})`, icon: 'layers' as const, tab: 'wh_kss', primary: true },
          { label: `Линеен график и Радар (${radarAlerts.length})`, icon: 'cal' as const, tab: 'sch_timeline' },
          { label: 'Бетон и Арматура', icon: 'grid' as const, tab: 'con_concrete' },
          { label: 'VIP и Чертежи', icon: 'star' as const, tab: 'vip_main' },
        ];
      case 'cs':
        return [
          { label: `Приемане на рампа (${pendingRampDeliveries.length})`, icon: 'upload' as const, tab: 'ramp_live', primary: true },
          { label: `Трансфери в път (${inTransitTransfers.length})`, icon: 'arrow' as const, tab: 'ramp_transfers' },
          { label: 'Наличности ЦС и Буфер', icon: 'box' as const, tab: 'rep_stock' },
          { label: 'ДМА и GPS', icon: 'gear' as const, tab: 'dma_assets' },
        ];
      case 'storekeeper':
        return [
          { label: 'Приемане на рампа', icon: 'upload' as const, tab: 'ramp_live', primary: true },
          { label: 'Изписване към бригади', icon: 'people' as const, tab: 'ramp_issues' },
          { label: `Трансфери (${inTransitTransfers.length})`, icon: 'arrow' as const, tab: 'ramp_transfers' },
        ];
      case 'site_manager':
        return [
          { label: `Заявки от обекта (${openRequests.length})`, icon: 'cart' as const, tab: 'proc_requests', primary: true },
          { label: 'Линеен график', icon: 'cal' as const, tab: 'sch_timeline' },
          { label: 'Чертежи и ревизии', icon: 'grid' as const, tab: 'wh_drawings' },
          { label: 'Бетон', icon: 'layers' as const, tab: 'con_concrete' },
        ];
      case 'inspector':
        return [
          { label: 'ABC инвентаризации', icon: 'search' as const, tab: 'adm_abc', primary: true },
          { label: 'Инспекции', icon: 'shield' as const, tab: 'adm_inspections' },
          { label: 'Отворени ролки', icon: 'box' as const, tab: 'ramp_open_rolls' },
          { label: 'Моточасове и GPS', icon: 'cam' as const, tab: 'gps_mech' },
        ];
      case 'accounting':
        return [];
    }
  }, [
    effectiveRole,
    heldInvoices.length,
    openRequests.length,
    activeOrders.length,
    pendingRampDeliveries.length,
    unmappedKss.length,
    radarAlerts.length,
    inTransitTransfers.length,
  ]);

  const handleExportAccountingCsv = () =>
    downloadCsvLines(
      `Arteks_Accounting_Exchange_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Фактура', 'Сума (€)', 'Тройна сверка', 'Категория плащане', 'Банков реф.'],
      visibleInvoices.map((i) => [
        i.number,
        String(i.totalAmountEur),
        fmtStatusBg(i.threeWayMatch.status),
        fmtStatusBg(i.paymentStatus, 'invoice'),
        i.bankBatchRef || '',
      ])
    );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Compact Hero Strip tailored per role (without duplicate navigation buttons) */}
      <section className="hero-panel" data-hero-tabs={heroActions.map((a) => a.tab).join(',')}>
        <div className="hero-copy">
          <div className="hero-kicker">{heroCopyByRole.kicker}</div>
          <h1 className="hero-title">{heroCopyByRole.title}</h1>
          <p className="hero-sub">{heroCopyByRole.sub}</p>
        </div>
        {effectiveRole === 'accounting' ? (
          <div className="hero-actions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="hero-btn primary"
              onClick={handleExportAccountingCsv}
            >
              <ErpIcon name="download" size={14} />
              Експорт банков списък (CSV)
            </button>
          </div>
        ) : (
          <ConstructionSkylineSvg />
        )}
      </section>

      {/* Flat Large Touch Action Grid strictly for Role 1: Tablet Storekeeper (3 primary actions) */}
      {effectiveRole === 'storekeeper' && (() => {
        const tabletButtons = (MENU_BY_ROLE.storekeeper || []).filter(
          (entry): entry is MenuRootItem =>
            typeof entry !== 'string' && entry.targetTab !== 'home'
        );
        const roleSubtitle = `Заключен обект: ${visibleSites[0]?.name || lockedSiteId || 'Златен Век'} · Без цени и оферти · Офлайн опашка до 20 операции`;

        return (
          <section className="panel" style={{ padding: 18, background: '#f8fbff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
              <div>
                <strong style={{ fontSize: 16, color: 'var(--erp-navy)' }}>
                  Таблетен терминал · {ERP_ROLES[effectiveRole]?.name}
                </strong>
                <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                  {roleSubtitle} · Устройство: {effectiveUser?.tabletSerial || 'TAB-MOB-01'}
                </div>
              </div>
              {inTransitTransfers.length > 0 && (
                <span className="badge blue">Очакващи трансфери: {inTransitTransfers.length}</span>
              )}
            </div>
            <div className="kiosk-btn-grid">
              {tabletButtons.map((btn) => {
                const targetTab = normalizeTargetTab(btn.targetTab) || 'home';
                const badge = computeRootMenuBadge(btn, state);
                return (
                  <button
                    key={targetTab}
                    type="button"
                    className="kiosk-action-btn"
                    style={{ minHeight: 112, padding: 16 }}
                    onClick={() => navigateByTarget(targetTab)}
                  >
                    <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: 10,
                          background: 'var(--erp-cobalt-soft)',
                          color: 'var(--erp-cobalt-dark)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <ErpIcon name={btn.icon} size={18} />
                      </span>
                      {badge.count > 0 && (
                        <span className={`badge ${badge.alert ? 'red' : 'blue'}`}>{badge.count}</span>
                      )}
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--erp-navy)', lineHeight: 1.25 }}>
                      {btn.label}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* ====================================================================
       * ROLE 10: ACCOUNTING (Dedicated KPIs + Bank Exchange + NFC Check-in)
       * ==================================================================== */}
      {effectiveRole === 'accounting' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Одобрени за плащане</span>
                <ErpIcon name="bank" size={15} />
              </div>
              <div className="kpi-val">{approvedInvoices.length}</div>
              <div className="kpi-sub">
                Общо {fmtEur(approvedInvoices.reduce((s, i) => s + i.totalAmountEur, 0))}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Спешни фактури</span>
                <ErpIcon name="alert" size={15} />
              </div>
              <div className="kpi-val" style={{ color: urgentInvoices.length > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {urgentInvoices.length}
              </div>
              <div className="kpi-sub">Приоритетни за дневен банков пакет</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Задържани / Блокирани</span>
                <ErpIcon name="shield" size={15} />
              </div>
              <div className="kpi-val" style={{ color: heldInvoices.length > 0 ? 'var(--erp-red)' : 'var(--erp-green)' }}>
                {heldInvoices.length}
              </div>
              <div className="kpi-sub">Не подлежат на плащане до решение на ОКД</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-top">
                <span>Платени по банка</span>
                <ErpIcon name="doc" size={15} />
              </div>
              <div className="kpi-val" style={{ color: 'var(--erp-green)' }}>{paidInvoices.length}</div>
              <div className="kpi-sub">Равнени с последния банков пакет</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel" style={{ padding: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--erp-navy)' }}>
                    Ежедневен банков обмен със Счетоводство
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                    Одобрени, спешни и блокирани фактури за банково разплащане
                  </div>
                </div>
                <span className="badge green">Обмен само за четене</span>
              </div>
              <div className="erp-field-grid" style={{ marginBottom: 12 }}>
                <div className="erp-field-box">
                  <div className="erp-field-label">Последен банков пакет</div>
                  <div className="erp-field-value">
                    {state.bankBatches[0]?.fileName || 'UniCredit XML'} ({state.bankBatches[0]?.accuracyPct || 94}% съвпадение)
                  </div>
                </div>
                <div className="erp-field-box">
                  <div className="erp-field-label">Фактури за плащане</div>
                  <div className="erp-field-value">
                    Спешни: <strong>{urgentInvoices.length}</strong> · Блокирани:{' '}
                    <strong style={{ color: 'var(--erp-red)' }}>{heldInvoices.length}</strong>
                  </div>
                </div>
              </div>
              <div className="table-wrap" style={{ marginBottom: 12 }}>
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Фактура</th>
                      <th>Сума</th>
                      <th>Тройна сверка</th>
                      <th>Списък за Счетоводство</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleInvoices.slice(0, 8).map((inv) => (
                      <tr key={inv.id} className="clickable-row" onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}>
                        <td><strong>{inv.number}</strong></td>
                        <td>{fmtEur(inv.totalAmountEur)}</td>
                        <td>
                          <span className={`badge ${inv.threeWayMatch.status === 'matched' ? 'green' : 'red'}`}>
                            {inv.threeWayMatch.status === 'matched' ? 'Съответства' : 'ЗАДЪРЖАНА'}
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${inv.paymentStatus === 'urgent' ? 'amber' : inv.paymentStatus === 'blocked_claim' ? 'red' : inv.paymentStatus === 'paid_bank' ? 'green' : 'blue'}`}>
                            {inv.paymentStatus === 'urgent' ? 'СПЕШНА' : inv.paymentStatus === 'blocked_claim' ? 'БЛОКИРАНА' : inv.paymentStatus === 'paid_bank' ? 'ПЛАТЕНА' : 'ОДОБРЕНА'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                onClick={handleExportAccountingCsv}
              >
                <ErpIcon name="download" size={14} />
                <span>Експортирай дневен Excel списък (Одобрени / Спешни / Блокирани)</span>
              </button>
            </div>

            <div className="panel" style={{ padding: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--erp-navy)' }}>
                    NFC / RFID Чек-ин с лицева карта
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                    Поддържа 13.56 MHz (Mifare) и 125 kHz (EM-Marine) чипове за работници и бригадири
                  </div>
                </div>
                <span className="badge blue">NFC Активен</span>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                <ErpCombobox
                  className="select"
                  style={{ flex: 1, minWidth: 220 }}
                  value={selectedChipUserId}
                  onChange={(e) => setSelectedChipUserId(e.target.value)}
                >
                  {state.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} · {u.chipId} ({u.chipFreq})
                    </option>
                  ))}
                </ErpCombobox>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  onClick={() => {
                    const u = state.users.find((x) => x.id === selectedChipUserId);
                    if (!u) return;
                    setNfcCheckIns((prev) => [
                      {
                        id: `${u.id}-${Date.now()}`,
                        time: new Date().toLocaleTimeString('bg-BG'),
                        name: u.name,
                        chipId: u.chipId,
                        freq: u.chipFreq,
                        dept: u.department,
                        photoUrl: u.photoUrl,
                      },
                      ...prev.slice(0, 4),
                    ]);
                  }}
                >
                  <ErpIcon name="people" size={14} />
                  <span>Сканирай чип карта</span>
                </button>
              </div>
              {(() => {
                const u = state.users.find((x) => x.id === selectedChipUserId) || state.users[0];
                if (!u) return null;
                return (
                  <div className="nfc-face-card" style={{ marginBottom: 12 }}>
                    {u.photoUrl && <img src={u.photoUrl} alt={u.name} className="nfc-face-img" />}
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 800, color: 'var(--erp-navy)', fontSize: 14 }}>{u.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>{u.department}</div>
                      <div style={{ fontSize: 11.5, fontFamily: 'monospace', marginTop: 4 }}>
                        Чип: <strong>{u.chipId}</strong> · Честота: <strong>{u.chipFreq}</strong>
                      </div>
                    </div>
                    <span className="badge green">Идентифициран</span>
                  </div>
                );
              })()}
              {nfcCheckIns.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--erp-muted)' }}>Последни NFC чекирания:</div>
                  {nfcCheckIns.map((c) => (
                    <div key={c.id} style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', padding: '5px 8px', background: '#f8fafc', borderRadius: 6 }}>
                      <span><strong>{c.name}</strong> ({c.chipId} · {c.freq})</span>
                      <span className="muted">{c.time}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLES 1 & 2: OKD & CEO (Executive Portfolio, Pilot KPIs & AI Briefing)
       * ==================================================================== */}
      {(effectiveRole === 'okd' || effectiveRole === 'ceo') && (
        <>
          <section className="kpi-grid">
            <div
              className="kpi-card clickable"
              onClick={() => navigateByTarget(can('view_module', 11) ? 'kpi_cost' : 'wh_kss')}
            >
              <div className="kpi-top">
                <span>Бюджет по КСС</span>
                <ErpIcon name="chart" size={15} />
              </div>
              <div className="kpi-val">{fmtEur(pilot.kssBudgetEur)}</div>
              <div className="kpi-sub">
                Остойностени {pilot.kssLinesCount} КСС позиции (РД / Оферти / Каталог)
              </div>
            </div>

            <div
              className="kpi-card clickable"
              onClick={() => navigateByTarget('rep_stock')}
            >
              <div className="kpi-top">
                <span>Свободен буфер</span>
                <ErpIcon name="box" size={15} />
              </div>
              <div className="kpi-val">{fmtEur(pilot.freeBufferEur)}</div>
              <div className="kpi-sub">
                {pilot.freeBufferItemsCount} налични позиции в свободен буфер ({inTransitTransfers.length} в трансфер)
              </div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_kss')}>
              <div className="kpi-top">
                <span>КСС аларми</span>
                <ErpIcon name="layers" size={15} />
              </div>
              <div
                className="kpi-val"
                style={{ color: pilot.kssAlarmsCount > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}
              >
                {pilot.kssAlarmsCount}
              </div>
              <div className="kpi-sub">Линии над праг ≥{kssWarnPct}% от КСС лимита</div>
            </div>

            <div
              className="kpi-card clickable"
              onClick={() => setDrawer({ kind: 'notifications' })}
            >
              <div className="kpi-top">
                <span>Системни аларми</span>
                <ErpIcon name="alert" size={15} />
              </div>
              <div
                className="kpi-val"
                style={{
                  color:
                    pilot.redAlarmsCount > 0
                      ? 'var(--erp-red)'
                      : pilot.systemAlarmsCount > 0
                        ? 'var(--erp-orange)'
                        : 'var(--erp-green)',
                }}
              >
                {pilot.systemAlarmsCount}
              </div>
              <div className="kpi-sub">
                {pilot.redAlarmsCount} червени стоп-аларми · {heldInvoices.length} задържани фактури
              </div>
            </div>
          </section>

          <OkdAiBriefingPanel />

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="grid" size={16} />
                  {selectedSiteId === 'WH-CS'
                    ? `Централен склад (${centralWhStockCount} позиции, ${centralWhDmaCount} ДМА) и Обекти (${visibleSites.length})`
                    : `Портфолио обекти (${visibleSites.length})`}
                </span>
                {selectedSiteId !== 'all' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setSelectedSiteId('all')}
                  >
                    Покажи всички обекти
                  </button>
                )}
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код / Обект</th>
                      <th>Прогрес</th>
                      <th>Отчетено КСС</th>
                      <th>Лимит</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSites.map((s) => {
                      const analytics = computeSiteAnalytics(state, s.id);
                      return (
                        <tr
                          key={s.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'site', id: s.id })}
                        >
                          <td>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 800, color: 'var(--erp-navy)' }}>
                              <span>{s.name}</span>
                              <OriginBadge origin={s.recordOrigin} />
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                              {s.code} · {s.technicalManager}
                            </div>
                          </td>
                          <td style={{ minWidth: 110 }}>
                            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 3 }}>
                              {s.progressPct}%
                            </div>
                            <div className="progress-bar">
                              <div className="progress-fill" style={{ width: `${s.progressPct}%` }} />
                            </div>
                          </td>
                          <td>
                            <strong>{fmtEur(analytics.materialsCostEur + analytics.actedNetEur)}</strong>
                            <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                              Заявки: {analytics.openRequestsCount}
                            </div>
                          </td>
                          <td>
                            <span className={`badge ${s.limitMode === 'hard' ? 'red' : 'blue'}`}>
                              {s.limitMode === 'hard' ? 'Твърд' : 'Мек'}
                            </span>
                          </td>
                          <td>
                            <span className={`badge ${s.status === 'ok' ? 'green' : s.status === 'warn' ? 'amber' : 'red'}`}>
                              {s.statusText}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="alert" size={16} />
                    Оперативен фокус за роля: {roleDef.shortName}
                  </span>
                  <span className="badge blue">Актуални данни</span>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {heldInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: 'var(--erp-red-soft)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-red)' }}>
                          Задържана при тройна сверка: {inv.number} ({fmtEur(inv.totalAmountEur)})
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>
                          {inv.threeWayMatch.notes}
                        </div>
                      </div>
                      <span className="badge red">Провери</span>
                    </div>
                  ))}

                  {pendingClaims.map((clm) => (
                    <div
                      key={clm.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: 'var(--erp-orange-soft)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'claim', id: clm.id })}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                          Чакаща рекламация {clm.code} ({fmtEur(clm.amountEur)})
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>{clm.reason}</div>
                      </div>
                      <span className="badge amber">Одобрение</span>
                    </div>
                  ))}

                  {openRequests.slice(0, 3).map((rq) => {
                    const mat = state.materials.find((m) => m.id === rq.materialId);
                    return (
                      <div
                        key={rq.id}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#f2f7fd',
                          border: '1px solid var(--erp-border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'request', id: rq.id })}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--erp-navy)' }}>
                            {mat?.name || rq.materialId} · {rq.quantity} {fmtUnitBg(mat?.unit || rq.unit)}
                          </div>
                          <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                            {rq.code} · {rq.comment}
                          </div>
                        </div>
                        <span className="badge blue">{fmtStatusBg(rq.status)}</span>
                      </div>
                    );
                  })}

                  {heldInvoices.length === 0 && pendingClaims.length === 0 && openRequests.length === 0 && (
                    <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                      Няма критични задържани документи за текущия филтър.
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="clipboard" size={16} />
                    Последни събития в одитния журнал
                  </span>
                  {can('view_module', 10) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => navigateByTarget('adm_audit')}
                    >
                      Пълен журнал
                    </button>
                  )}
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {state.auditLogs
                    .filter((a) => siteScopeId === 'all' || !a.siteId || a.siteId === siteScopeId)
                    .slice(0, 5)
                    .map((log) => (
                      <div
                        key={log.id}
                        style={{
                          fontSize: 12,
                          paddingBottom: 7,
                          borderBottom: '1px solid #edf2f8',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'audit', id: log.id })}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 6 }}>
                          <span>{fmtAuditActionBg(log.action)} · {log.entityLabel}</span>
                          <span style={{ color: 'var(--erp-muted)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                            {log.actorName}
                          </span>
                        </div>
                        <div style={{ color: 'var(--erp-muted)' }}>{fmtAuditSummaryBg(log.afterSummary)}</div>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 4: BUYER (Procurement Workbench: Requests, Offers, POs, Buffer)
       * ==================================================================== */}
      {effectiveRole === 'buyer' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('proc_requests')}>
              <div className="kpi-top">
                <span>Нови заявки от обекти</span>
                <ErpIcon name="clipboard" size={15} />
              </div>
              <div className="kpi-val" style={{ color: openRequests.length > 0 ? 'var(--erp-cobalt)' : 'var(--erp-green)' }}>
                {openRequests.length}
              </div>
              <div className="kpi-sub">Чакащи консолидиране и поръчка</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('proc_orders')}>
              <div className="kpi-top">
                <span>Активни поръчки</span>
                <ErpIcon name="cart" size={15} />
              </div>
              <div className="kpi-val">{activeOrders.length}</div>
              <div className="kpi-sub">
                Общо {fmtEur(activeOrders.reduce((s, o) => s + o.totalAmountEur, 0))}
              </div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('proc_tenders')}>
              <div className="kpi-top">
                <span>Оферти и Рамкови договори</span>
                <ErpIcon name="doc" size={15} />
              </div>
              <div className="kpi-val">{activeOffers.length + activeFrameworkContracts.length}</div>
              <div className="kpi-sub">
                {activeOffers.length} активни оферти · {activeFrameworkContracts.length} рамкови договора
              </div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('rep_stock')}>
              <div className="kpi-top">
                <span>Свободен буфер (преди покупка)</span>
                <ErpIcon name="box" size={15} />
              </div>
              <div className="kpi-val">{fmtEur(pilot.freeBufferEur)}</div>
              <div className="kpi-sub">{pilot.freeBufferItemsCount} налични позиции за директно насочване</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="clipboard" size={16} />
                  Входящи заявки за снабдяване ({visibleRequests.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('proc_requests')}>
                  Към всички заявки
                </button>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код / Обект</th>
                      <th>Материал</th>
                      <th>Кол-во</th>
                      <th>Нужна дата</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRequests.slice(0, 8).map((rq) => {
                      const site = state.sites.find((s) => s.id === rq.siteId);
                      const mat = state.materials.find((m) => m.id === rq.materialId);
                      return (
                        <tr
                          key={rq.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'request', id: rq.id })}
                        >
                          <td>
                            <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{rq.code}</div>
                            <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{site?.name || rq.siteId}</div>
                          </td>
                          <td>{mat?.name || rq.materialId}</td>
                          <td><strong>{rq.quantity}</strong> {fmtUnitBg(mat?.unit || rq.unit)}</td>
                          <td style={{ fontSize: 12 }}>{rq.neededDate || 'Веднага'}</td>
                          <td>
                            <span className={`badge ${rq.status === 'new' ? 'amber' : 'blue'}`}>
                              {fmtStatusBg(rq.status)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {visibleRequests.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', color: 'var(--erp-muted)', padding: 18 }}>
                          Няма отворени заявки за текущия филтър.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="cart" size={16} />
                    Активни поръчки и Ценови оферти
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('proc_orders')}>
                    Поръчки
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {heldInvoices.slice(0, 2).map((inv) => (
                    <div
                      key={inv.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: 'var(--erp-red-soft)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-red)' }}>
                          Ценова / Количествена разлика: {inv.number} ({fmtEur(inv.totalAmountEur)})
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>{inv.threeWayMatch.notes}</div>
                      </div>
                      <span className="badge red">Преглед</span>
                    </div>
                  ))}
                  {activeOrders.slice(0, 4).map((ord) => {
                    const sup = state.suppliers.find((s) => s.id === ord.supplierId);
                    return (
                      <div
                        key={ord.id}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#f2f7fd',
                          border: '1px solid var(--erp-border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'order', id: ord.id })}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)' }}>
                            {ord.code} · {sup?.name || ord.supplierId}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                            {ord.items.length} поз. · {fmtEur(ord.totalAmountEur)}
                          </div>
                        </div>
                        <span className="badge blue">{fmtStatusBg(ord.status)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="box" size={16} />
                    Наличност в Свободен буфер и ЦС (проверка преди поръчка)
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('rep_stock')}>
                    Всички наличности
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {bufferInventory.slice(0, 5).map((bal) => {
                    const mat = state.materials.find((m) => m.id === bal.materialId);
                    return (
                      <div
                        key={`${bal.warehouseId}-${bal.materialId}`}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: 12.5,
                          paddingBottom: 6,
                          borderBottom: '1px solid #edf2f8',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'material', id: bal.materialId })}
                      >
                        <div>
                          <strong>{mat?.name || bal.materialId}</strong>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                            {bal.warehouseId === 'WH-BUF' ? 'Свободен буфер' : 'Централен склад'}
                          </div>
                        </div>
                        <span className="badge green">
                          {bal.qty} {fmtUnitBg(mat?.unit || 'бр.')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 3: OPERATOR (Invoices, 3-Way Match, Phase 2 Receipts, Bank, Act 19)
       * ==================================================================== */}
      {effectiveRole === 'operator' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_invoices')}>
              <div className="kpi-top">
                <span>Задържани при тройна сверка</span>
                <ErpIcon name="alert" size={15} />
              </div>
              <div className="kpi-val" style={{ color: heldInvoices.length > 0 ? 'var(--erp-red)' : 'var(--erp-green)' }}>
                {heldInvoices.length}
              </div>
              <div className="kpi-sub">
                Общо {fmtEur(heldInvoices.reduce((s, i) => s + i.totalAmountEur, 0))}
              </div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_receipts')}>
              <div className="kpi-top">
                <span>Липсващи оригинали (&gt; 3 дни)</span>
                <ErpIcon name="doc" size={15} />
              </div>
              <div className="kpi-val" style={{ color: missingOriginalInvoices.length > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {missingOriginalInvoices.length}
              </div>
              <div className="kpi-sub">Очакват физически хартиен оригинал</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_receipts')}>
              <div className="kpi-top">
                <span>Чакащи офис заприхождаване</span>
                <ErpIcon name="inbox" size={15} />
              </div>
              <div className="kpi-val">{pendingRampDeliveries.length}</div>
              <div className="kpi-sub">Приети на рампа, чакат офис обработка</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('proc_bank')}>
              <div className="kpi-top">
                <span>Банкови аларми и Акт 19</span>
                <ErpIcon name="bank" size={15} />
              </div>
              <div className="kpi-val" style={{ color: bankAlarms.length > 0 ? 'var(--erp-red)' : 'var(--erp-navy)' }}>
                {bankAlarms.length}
              </div>
              <div className="kpi-sub">{pendingAct19.length} активни протокола по Акт 19</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="inbox" size={16} />
                  Опашка фактури и Тройна сверка ({visibleInvoices.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('wh_invoices')}>
                  Всички фактури
                </button>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Фактура / Доставчик</th>
                      <th>Сума</th>
                      <th>Тройна сверка</th>
                      <th>Оригинал</th>
                      <th>Плащане</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...visibleInvoices]
                      .sort((a, b) => (a.threeWayMatch.status === 'mismatch_hold' ? -1 : b.threeWayMatch.status === 'mismatch_hold' ? 1 : 0))
                      .slice(0, 8)
                      .map((inv) => {
                        const sup = state.suppliers.find((s) => s.id === inv.supplierId);
                        return (
                          <tr
                            key={inv.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'invoice', id: inv.id })}
                          >
                            <td>
                              <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{inv.number}</div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{sup?.name || inv.supplierId}</div>
                            </td>
                            <td><strong>{fmtEur(inv.totalAmountEur)}</strong></td>
                            <td>
                              <span className={`badge ${inv.threeWayMatch.status === 'matched' ? 'green' : 'red'}`}>
                                {inv.threeWayMatch.status === 'matched' ? 'Съответства' : 'Задържана'}
                              </span>
                            </td>
                            <td>
                              <span className={`badge ${inv.physicalOriginalReceived ? 'green' : 'amber'}`}>
                                {inv.physicalOriginalReceived ? 'Получен' : 'Чака'}
                              </span>
                            </td>
                            <td>
                              <span className="badge blue">{fmtStatusBg(inv.paymentStatus, 'invoice')}</span>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="doc" size={16} />
                    Доставки на рампа, чакащи офис обработка ({pendingRampDeliveries.length})
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('wh_receipts')}>
                    Към Заприхождаване
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {pendingRampDeliveries.slice(0, 5).map((del) => {
                    const site = state.sites.find((s) => s.id === del.siteId);
                    return (
                      <div
                        key={del.id}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 9,
                          background: '#f2f7fd',
                          border: '1px solid var(--erp-border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'delivery', id: del.id })}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)' }}>
                            {del.code} · {site?.name || del.siteId}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                            Дата: {del.createdAt.slice(0, 10)}
                          </div>
                        </div>
                        <span className="badge amber">{fmtStatusBg(del.status)}</span>
                      </div>
                    );
                  })}
                  {pendingRampDeliveries.length === 0 && (
                    <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                      Всички доставки от рампа са обработени в офиса.
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="people" size={16} />
                    Акт 19 и Банкови разплащания
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('sub_act19')}>
                    Акт 19
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {pendingAct19.slice(0, 4).map((act) => {
                    const sub = state.subcontractors.find((s) => s.id === act.subcontractorId);
                    return (
                      <div
                        key={act.id}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: '#f8fafc',
                          border: '1px solid var(--erp-border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'act19', id: act.id })}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 12.5 }}>{act.code} · {sub?.name || act.subcontractorId}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>Период: {act.period}</div>
                        </div>
                        <strong>{fmtEur(act.netPayableEur)}</strong>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 5: TPO / PTO (KSS Mapping, 14-Day Radar, Concrete, Drawings, VIP)
       * ==================================================================== */}
      {effectiveRole === 'tpo' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_kss')}>
              <div className="kpi-top">
                <span>Позиции за свързване (КСС)</span>
                <ErpIcon name="layers" size={15} />
              </div>
              <div className="kpi-val" style={{ color: unmappedKss.length > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {unmappedKss.length}
              </div>
              <div className="kpi-sub">Чакащи мапинг и остойностяване в EUR</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_kss')}>
              <div className="kpi-top">
                <span>КСС аларми</span>
                <ErpIcon name="alert" size={15} />
              </div>
              <div className="kpi-val" style={{ color: pilot.kssAlarmsCount > 0 ? 'var(--erp-red)' : 'var(--erp-green)' }}>
                {pilot.kssAlarmsCount}
              </div>
              <div className="kpi-sub">Линии над праг ≥{kssWarnPct}% от лимита</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('sch_timeline')}>
              <div className="kpi-top">
                <span>14-дневен радар (етапи)</span>
                <ErpIcon name="cal" size={15} />
              </div>
              <div className="kpi-val">{radarAlerts.length}</div>
              <div className="kpi-sub">Предстоящи позиции за отключване и заявка</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('vip_main')}>
              <div className="kpi-top">
                <span>VIP промени и Чертежи</span>
                <ErpIcon name="star" size={15} />
              </div>
              <div className="kpi-val">{visibleVipChanges.length} / {visibleDrawings.length}</div>
              <div className="kpi-sub">{riskConcreteBatches.length} рискови бетонни партиди (&gt;8%)</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="layers" size={16} />
                  Критични и несвързани КСС позиции ({criticalKssLines.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('wh_kss')}>
                  Отвори КСС и Мапинг
                </button>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Код / Позиция</th>
                      <th>Обект</th>
                      <th>Изпълнение</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {criticalKssLines.map((k) => {
                      const site = state.sites.find((s) => s.id === k.siteId);
                      const mat = state.materials.find((m) => m.id === k.materialId);
                      const pct = k.limitQty > 0 ? Math.round((k.consumedQty / k.limitQty) * 100) : 0;
                      return (
                        <tr
                          key={k.id}
                          className="clickable-row"
                          onClick={() => setDrawer({ kind: 'kss', id: k.id })}
                        >
                          <td>
                            <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>
                              {mat?.name || k.rawDescription || k.categoryName}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                              {k.kssCode} {k.levelLabel ? `· ${k.levelLabel}` : ''}
                            </div>
                          </td>
                          <td style={{ fontSize: 12 }}>{site?.name || k.siteId}</td>
                          <td>
                            {k.mappingStatus === 'unmapped'
                              ? `${k.rawQty || k.limitQty} ${fmtUnitBg(k.rawUnit || k.unit)}`
                              : `${k.consumedQty} / ${k.limitQty} ${fmtUnitBg(k.unit)} (${pct}%)`}
                          </td>
                          <td>
                            <span className={`badge ${k.mappingStatus === 'unmapped' ? 'amber' : pct >= 100 ? 'red' : 'amber'}`}>
                              {k.mappingStatus === 'unmapped' ? 'За мапинг' : pct >= 100 ? 'Превишен' : 'Близо до лимит'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {criticalKssLines.length === 0 && (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--erp-muted)', padding: 18 }}>
                          Всички КСС позиции са свързани и в рамките на лимита.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="cal" size={16} />
                    14-дневен прогнозен радар ({radarAlerts.length})
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('sch_timeline')}>
                    Към графика
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {radarAlerts.slice(0, 5).map((al) => {
                    const hasBuffer = al.materials.some((m) => m.freeBufferAvailableQty > 0);
                    return (
                      <div
                        key={al.stageId}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: '#f2f7fd',
                          border: '1px solid var(--erp-border)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          cursor: 'pointer',
                        }}
                        onClick={() => navigateByTarget('sch_timeline')}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)' }}>
                            {al.stageName} ({al.materials.length} поз.)
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                            Старт: {al.plannedStart} · след {al.daysUntilStart} дни
                          </div>
                        </div>
                        <span className={`badge ${hasBuffer ? 'green' : 'blue'}`}>
                          {hasBuffer ? 'Налични в Буфер' : 'За заявка'}
                        </span>
                      </div>
                    );
                  })}
                  {radarAlerts.length === 0 && (
                    <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                      Няма предстоящи етапи в следващите 14 дни за текущия филтър.
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="star" size={16} />
                    Чертежни ревизии, Бетон и VIP промени
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('wh_drawings')}>
                    Чертежи
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {riskConcreteBatches.slice(0, 2).map((b) => (
                    <div
                      key={b.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--erp-red-soft)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'concrete', id: b.id })}
                    >
                      <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-red)' }}>
                        Рисков бетон {b.batchCode} ({b.grade})
                      </span>
                      <span className="badge red">Отклонение &gt;8%</span>
                    </div>
                  ))}
                  {visibleDrawings.slice(0, 3).map((d) => (
                    <div
                      key={d.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 12,
                        paddingBottom: 6,
                        borderBottom: '1px solid #edf2f8',
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'drawing', id: d.id })}
                    >
                      <span><strong>{d.code} {d.revision}</strong> · {d.title}</span>
                      <span className="badge green">Актуален</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 6: CENTRAL WAREHOUSE & RAMP (Ramp Queue, Transfers, Stock, DMA)
       * ==================================================================== */}
      {effectiveRole === 'cs' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_live')}>
              <div className="kpi-top">
                <span>Очаквани доставки на рампа</span>
                <ErpIcon name="upload" size={15} />
              </div>
              <div className="kpi-val">{activeOrders.length + pendingRampDeliveries.length}</div>
              <div className="kpi-sub">
                {activeOrders.length} активни поръчки · {pendingRampDeliveries.length} в прием
              </div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_transfers')}>
              <div className="kpi-top">
                <span>Трансфери в път</span>
                <ErpIcon name="arrow" size={15} />
              </div>
              <div className="kpi-val" style={{ color: inTransitTransfers.length > 0 ? 'var(--erp-cobalt)' : 'var(--erp-green)' }}>
                {inTransitTransfers.length}
              </div>
              <div className="kpi-sub">Чакащи потвърждение при получаване</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('rep_stock')}>
              <div className="kpi-top">
                <span>Наличности ЦС и Буфер</span>
                <ErpIcon name="box" size={15} />
              </div>
              <div className="kpi-val">{centralWhStockCount} / {pilot.freeBufferItemsCount}</div>
              <div className="kpi-sub">Позиции в Централен склад / Свободен буфер</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('dma_assets')}>
              <div className="kpi-top">
                <span>ДМА и Кофраж в ЦС</span>
                <ErpIcon name="gear" size={15} />
              </div>
              <div className="kpi-val">{centralWhDmaCount}</div>
              <div className="kpi-sub">{state.gpsUnits.length} проследявани GPS машини / камиони</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="upload" size={16} />
                  Опашка Рампа: Поръчки за прием и Трансфери в път
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('ramp_live')}>
                  Отвори Рампа
                </button>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Документ</th>
                      <th>Контрагент / Обект</th>
                      <th>Позиции</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inTransitTransfers.map((tr) => {
                      const site = state.sites.find((s) => s.id === tr.siteId);
                      return (
                        <tr key={tr.id} className="clickable-row" onClick={() => setDrawer({ kind: 'delivery', id: tr.id })}>
                          <td><strong>{tr.code}</strong></td>
                          <td>Трансфер към {site?.name || tr.siteId}</td>
                          <td>{tr.items?.length || 1} поз.</td>
                          <td><span className="badge amber">В път</span></td>
                        </tr>
                      );
                    })}
                    {activeOrders.slice(0, 6).map((ord) => {
                      const sup = state.suppliers.find((s) => s.id === ord.supplierId);
                      return (
                        <tr key={ord.id} className="clickable-row" onClick={() => setDrawer({ kind: 'order', id: ord.id })}>
                          <td><strong>{ord.code}</strong></td>
                          <td>{sup?.name || ord.supplierId}</td>
                          <td>{ord.items.length} поз.</td>
                          <td><span className="badge blue">{fmtStatusBg(ord.status)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="box" size={16} />
                    Наличности в ЦС и Свободен буфер
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('rep_stock')}>
                    Всички
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {bufferInventory.slice(0, 6).map((bal) => {
                    const mat = state.materials.find((m) => m.id === bal.materialId);
                    return (
                      <div
                        key={`${bal.warehouseId}-${bal.materialId}`}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12.5,
                          paddingBottom: 6,
                          borderBottom: '1px solid #edf2f8',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'material', id: bal.materialId })}
                      >
                        <span>
                          <strong>{mat?.name || bal.materialId}</strong>{' '}
                          <span className="muted">({bal.warehouseId === 'WH-BUF' ? 'Буфер' : 'ЦС'})</span>
                        </span>
                        <span className="badge green">{bal.qty} {fmtUnitBg(mat?.unit || 'бр.')}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    <ErpIcon name="gear" size={16} />
                    ДМА техника в ЦС ({centralWhDmaCount})
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('dma_assets')}>
                    Парк ДМА
                  </button>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {state.dmaAssets
                    .filter((d) => !d.archived && d.warehouseId === 'WH-CS')
                    .slice(0, 4)
                    .map((d) => (
                      <div
                        key={d.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12.5,
                          paddingBottom: 6,
                          borderBottom: '1px solid #edf2f8',
                          cursor: 'pointer',
                        }}
                        onClick={() => setDrawer({ kind: 'dma', id: d.id })}
                      >
                        <span><strong>{d.inventoryNo}</strong> · {d.name}</span>
                        <span className="badge blue">{fmtStatusBg(d.status)}</span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 7: STOREKEEPER (100% Price-Free Site Warehouse Workbench)
       * ==================================================================== */}
      {effectiveRole === 'storekeeper' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_live')}>
              <div className="kpi-top">
                <span>Очаквани доставки на рампа</span>
                <ErpIcon name="upload" size={15} />
              </div>
              <div className="kpi-val">{activeOrders.length + pendingRampDeliveries.length}</div>
              <div className="kpi-sub">За физическо приемане и снимка</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_transfers')}>
              <div className="kpi-top">
                <span>Трансфери за потвърждение</span>
                <ErpIcon name="arrow" size={15} />
              </div>
              <div className="kpi-val" style={{ color: inTransitTransfers.length > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {inTransitTransfers.length}
              </div>
              <div className="kpi-sub">Пратки в път към приобектовия склад</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_issues')}>
              <div className="kpi-top">
                <span>Налични позиции на обекта</span>
                <ErpIcon name="box" size={15} />
              </div>
              <div className="kpi-val">{siteInventory.length}</div>
              <div className="kpi-sub">Само количества (цените са скрити по роля)</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_claims')}>
              <div className="kpi-top">
                <span>Изписвания / Рекламации</span>
                <ErpIcon name="people" size={15} />
              </div>
              <div className="kpi-val">{siteIssues.length} / {pendingClaims.length}</div>
              <div className="kpi-sub">Предадени към бригади / чакащи рекламации</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="upload" size={16} />
                  Очаквани доставки и Трансфери за обекта
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('ramp_live')}>
                  Приеми на рампа
                </button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {inTransitTransfers.map((tr) => (
                  <div
                    key={tr.id}
                    style={{
                      padding: '9px 11px',
                      borderRadius: 9,
                      background: 'var(--erp-orange-soft)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      cursor: 'pointer',
                    }}
                    onClick={() => navigateByTarget('ramp_transfers')}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>Трансфер {tr.code}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>Чака потвърждение при разтоварване</div>
                    </div>
                    <span className="badge amber">Потвърди</span>
                  </div>
                ))}
                {activeOrders.slice(0, 5).map((ord) => {
                  const sup = state.suppliers.find((s) => s.id === ord.supplierId);
                  return (
                    <div
                      key={ord.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: '#f2f7fd',
                        border: '1px solid var(--erp-border)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        cursor: 'pointer',
                      }}
                      onClick={() => navigateByTarget('ramp_live')}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)' }}>
                          Поръчка {ord.code} · {sup?.name || ord.supplierId}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                          {ord.items.length} артикула за прием (без цени)
                        </div>
                      </div>
                      <span className="badge blue">Очаквана</span>
                    </div>
                  );
                })}
                {inTransitTransfers.length === 0 && activeOrders.length === 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                    Няма очаквани доставки за обекта в момента.
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="box" size={16} />
                  Наличности в приобектовия склад ({siteInventory.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('ramp_issues')}>
                  Изпиши на бригада
                </button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {siteInventory.slice(0, 7).map((bal) => {
                  const mat = state.materials.find((m) => m.id === bal.materialId);
                  return (
                    <div
                      key={`${bal.warehouseId}-${bal.materialId}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 12.5,
                        paddingBottom: 6,
                        borderBottom: '1px solid #edf2f8',
                      }}
                    >
                      <strong>{mat?.name || bal.materialId}</strong>
                      <span className="badge green">{bal.qty} {fmtUnitBg(mat?.unit || 'бр.')}</span>
                    </div>
                  );
                })}
                {siteInventory.length === 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                    Няма налични количества в приобектовия склад.
                  </div>
                )}
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 8: SITE MANAGER (100% Price-Free Construction Site Cockpit)
       * ==================================================================== */}
      {effectiveRole === 'site_manager' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('proc_requests')}>
              <div className="kpi-top">
                <span>Активни заявки от обекта</span>
                <ErpIcon name="cart" size={15} />
              </div>
              <div className="kpi-val">{openRequests.length}</div>
              <div className="kpi-sub">От общо {visibleRequests.length} заявки за обекта</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('sch_timeline')}>
              <div className="kpi-top">
                <span>Предстоящи етапи (14-дн. радар)</span>
                <ErpIcon name="cal" size={15} />
              </div>
              <div className="kpi-val">{radarAlerts.length}</div>
              <div className="kpi-sub">Материали за заявяване по график</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('ramp_transfers')}>
              <div className="kpi-top">
                <span>Трансфери за потвърждение</span>
                <ErpIcon name="arrow" size={15} />
              </div>
              <div className="kpi-val" style={{ color: inTransitTransfers.length > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {inTransitTransfers.length}
              </div>
              <div className="kpi-sub">Чакащи 2-стъпково приемане на обекта</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('con_concrete')}>
              <div className="kpi-top">
                <span>КСС аларми / Бетон</span>
                <ErpIcon name="layers" size={15} />
              </div>
              <div className="kpi-val" style={{ color: pilot.kssAlarmsCount > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {pilot.kssAlarmsCount} / {visibleConcreteBatches.length}
              </div>
              <div className="kpi-sub">Само количества (цените са скрити по роля)</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="cart" size={16} />
                  Активни заявки от обекта ({visibleRequests.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('proc_requests')}>
                  Нова заявка
                </button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {visibleRequests.slice(0, 6).map((rq) => {
                  const mat = state.materials.find((m) => m.id === rq.materialId);
                  return (
                    <div
                      key={rq.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 9,
                        background: '#f2f7fd',
                        border: '1px solid var(--erp-border)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        cursor: 'pointer',
                      }}
                      onClick={() => setDrawer({ kind: 'request', id: rq.id })}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-navy)' }}>
                          {mat?.name || rq.materialId} · {rq.quantity} {fmtUnitBg(mat?.unit || rq.unit)}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                          {rq.code} · {rq.comment}
                        </div>
                      </div>
                      <span className="badge blue">{fmtStatusBg(rq.status)}</span>
                    </div>
                  );
                })}
                {visibleRequests.length === 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма активни заявки за обекта.</div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="grid" size={16} />
                  Чертежни ревизии и Бетон на обекта
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('wh_drawings')}>
                  Чертежи
                </button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {visibleDrawings.slice(0, 4).map((d) => (
                  <div
                    key={d.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12.5,
                      paddingBottom: 6,
                      borderBottom: '1px solid #edf2f8',
                      cursor: 'pointer',
                    }}
                    onClick={() => setDrawer({ kind: 'drawing', id: d.id })}
                  >
                    <span><strong>{d.code} {d.revision}</strong> · {d.title}</span>
                    <span className="badge green">Актуален</span>
                  </div>
                ))}
                {visibleConcreteBatches.slice(0, 3).map((b) => (
                  <div
                    key={b.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12.5,
                      paddingBottom: 6,
                      borderBottom: '1px solid #edf2f8',
                      cursor: 'pointer',
                    }}
                    onClick={() => setDrawer({ kind: 'concrete', id: b.id })}
                  >
                    <span><strong>Бетон {b.batchCode}</strong> ({b.grade})</span>
                    <span className={`badge ${b.status === 'risk' ? 'red' : 'green'}`}>
                      {b.tripleVerify.sitePumpM3} м³
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      {/* ====================================================================
       * ROLE 9: INSPECTOR (Blind ABC Audits, Buffer Checks, Claims, Concrete)
       * ==================================================================== */}
      {effectiveRole === 'inspector' && (
        <>
          <section className="kpi-grid">
            <div className="kpi-card clickable" onClick={() => navigateByTarget('adm_abc')}>
              <div className="kpi-top">
                <span>Свободен буфер (ревизия)</span>
                <ErpIcon name="box" size={15} />
              </div>
              <div className="kpi-val">{canSeePrices ? fmtEur(pilot.freeBufferEur) : `${pilot.freeBufferItemsCount} поз.`}</div>
              <div className="kpi-sub">{pilot.freeBufferItemsCount} позиции за теренна проверка</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('adm_inspections')}>
              <div className="kpi-top">
                <span>Извършени инспекции</span>
                <ErpIcon name="shield" size={15} />
              </div>
              <div className="kpi-val">{state.inspections.length}</div>
              <div className="kpi-sub">ОКД протоколи с GPS и снимки</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('wh_kss')}>
              <div className="kpi-top">
                <span>КСС аларми за контрол</span>
                <ErpIcon name="layers" size={15} />
              </div>
              <div className="kpi-val" style={{ color: pilot.kssAlarmsCount > 0 ? 'var(--erp-orange)' : 'var(--erp-green)' }}>
                {pilot.kssAlarmsCount}
              </div>
              <div className="kpi-sub">Отклонения над праг ≥{kssWarnPct}%</div>
            </div>

            <div className="kpi-card clickable" onClick={() => navigateByTarget('con_concrete')}>
              <div className="kpi-top">
                <span>Рекламации и Рисков бетон</span>
                <ErpIcon name="alert" size={15} />
              </div>
              <div className="kpi-val" style={{ color: pendingClaims.length + riskConcreteBatches.length > 0 ? 'var(--erp-red)' : 'var(--erp-green)' }}>
                {pendingClaims.length + riskConcreteBatches.length}
              </div>
              <div className="kpi-sub">{pendingClaims.length} рекламации · {riskConcreteBatches.length} рискови бетона</div>
            </div>
          </section>

          <section className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="search" size={16} />
                  Обекти за теренна проверка ({visibleSites.length})
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('adm_abc')}>
                  Сляпа ABC ревизия
                </button>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Обект</th>
                      <th>Прогрес</th>
                      <th>Лимит</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSites.map((s) => (
                      <tr key={s.id} className="clickable-row" onClick={() => setDrawer({ kind: 'site', id: s.id })}>
                        <td>
                          <strong>{s.name}</strong>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{s.code} · {s.technicalManager}</div>
                        </td>
                        <td>{s.progressPct}%</td>
                        <td><span className={`badge ${s.limitMode === 'hard' ? 'red' : 'blue'}`}>{s.limitMode === 'hard' ? 'Твърд' : 'Мек'}</span></td>
                        <td><span className={`badge ${s.status === 'ok' ? 'green' : 'amber'}`}>{s.statusText}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">
                  <ErpIcon name="alert" size={16} />
                  Сигнали за теренна инспекция
                </span>
                <button type="button" className="btn btn-sm" onClick={() => navigateByTarget('adm_inspections')}>
                  Нова инспекция
                </button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {riskConcreteBatches.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--erp-red-soft)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                    }}
                    onClick={() => setDrawer({ kind: 'concrete', id: b.id })}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--erp-red)' }}>
                      Рисков бетон {b.batchCode} ({b.grade})
                    </span>
                    <span className="badge red">Провери</span>
                  </div>
                ))}
                {pendingClaims.slice(0, 4).map((clm) => (
                  <div
                    key={clm.id}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--erp-orange-soft)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                    }}
                    onClick={() => setDrawer({ kind: 'claim', id: clm.id })}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>{clm.code}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--erp-text-2)' }}>{clm.reason}</div>
                    </div>
                    <span className="badge amber">Инспекция</span>
                  </div>
                ))}
                {riskConcreteBatches.length === 0 && pendingClaims.length === 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
                    Няма критични отклонения за извънредна инспекция.
                  </div>
                )}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
