'use client';

import React from 'react';
import * as XLSX from 'xlsx';
import {
  fmtAuditActionBg as catalogFmtAuditActionBg,
  fmtAuditSummaryBg as catalogFmtAuditSummaryBg,
  formatAuditEntryBg as catalogFormatAuditEntryBg,
  type FormattedAuditEntryBg,
} from '@/lib/erp/catalog';
import type { ErpSite, RecordOrigin } from '@/lib/erp/types';
import { buildCompanyLookupLinks, validateBulgarianEik, validateVatNumber } from '@/lib/erp/vatAndBank';

export type { FormattedAuditEntryBg };
export const formatAuditEntryBg = catalogFormatAuditEntryBg;

export function OriginBadge({ origin: _origin }: { origin?: RecordOrigin }): React.ReactElement | null {
  void _origin;
  return null;
}

/** Индикатор за валиден ЕИК / ДДС номер + бърза проверка в Търговския регистър и VIES */
export function EikValidityBadge({ eik, vatNumber }: { eik: string; vatNumber?: string }) {
  const check = validateBulgarianEik(eik || '');
  const vatCheck = vatNumber ? validateVatNumber(vatNumber, eik) : null;
  const links = buildCompanyLookupLinks(eik || '', vatNumber);
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span
        className={`badge ${check.valid ? 'green' : 'red'}`}
        title={check.valid ? 'Контролната цифра на ЕИК е валидна' : check.error}
      >
        {check.valid ? 'Валиден ЕИК' : 'Невалидна контролна цифра'}
      </span>
      {vatCheck && !vatCheck.valid && (
        <span className="badge amber" title={vatCheck.error}>
          Невалиден ДДС №
        </span>
      )}
      <a
        href={links.registryUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ fontSize: 11 }}
        onClick={(e) => e.stopPropagation()}
        title="Проверка на фирмата по ЕИК в Търговския регистър"
      >
        Търговски регистър
      </a>
      <a
        href={links.viesUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ fontSize: 11 }}
        onClick={(e) => e.stopPropagation()}
        title="Проверка на ДДС номера във VIES"
      >
        VIES
      </a>
    </span>
  );
}

export function ErpIcon({
  name,
  size = 16,
  className = '',
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const renderGlyph = () => {
    switch (name) {
      case 'home':
        return <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />;
      case 'inbox':
        return (
          <>
            <path d="M4 4h16v16H4z" />
            <path d="M4 13h4l2 3h4l2-3h4" />
          </>
        );
      case 'doc':
        return (
          <>
            <path d="M6 3h9l4 4v14H6z" />
            <path d="M9 12h7M9 16h7" />
          </>
        );
      case 'bank':
        return <path d="m3 9 9-6 9 6M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18" />;
      case 'box':
        return (
          <>
            <path d="m12 3 9 5-9 5-9-5z" />
            <path d="M3 8v9l9 5 9-5V8M12 13v9" />
          </>
        );
      case 'cart':
        return (
          <>
            <circle cx="9" cy="20" r="1.5" />
            <circle cx="18" cy="20" r="1.5" />
            <path d="M2 3h3l3 12h11l2-8H6" />
          </>
        );
      case 'gear':
        return (
          <>
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m0-14-2 2M7 17l-2 2" />
          </>
        );
      case 'layers':
        return (
          <>
            <path d="m12 3 9 5-9 5-9-5z" />
            <path d="m3 13 9 5 9-5M3 17l9 5 9-5" />
          </>
        );
      case 'cam':
        return (
          <>
            <rect x="3" y="7" width="18" height="13" rx="2" />
            <circle cx="12" cy="13" r="3" />
            <path d="m7 7 1.5-3h7L17 7" />
          </>
        );
      case 'pin':
        return (
          <>
            <path d="M12 22s7-6 7-12a7 7 0 1 0-14 0c0 6 7 12 7 12z" />
            <circle cx="12" cy="10" r="2.5" />
          </>
        );
      case 'people':
        return (
          <>
            <circle cx="9" cy="8" r="3" />
            <path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 6" />
          </>
        );
      case 'star':
        return <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />;
      case 'shield':
        return (
          <>
            <path d="m12 3 8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z" />
            <path d="m9 12 2 2 4-4" />
          </>
        );
      case 'chart':
        return <path d="M4 20V4M4 20h16M8 16v-5M13 16V8M18 16v-3" />;
      case 'cal':
        return (
          <>
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M3 10h18M8 3v4M16 3v4" />
          </>
        );
      case 'tablet':
        return (
          <>
            <rect x="5" y="3" width="14" height="18" rx="2" />
            <path d="M11 18h2" />
          </>
        );
      case 'eye':
        return (
          <>
            <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
          </>
        );
      case 'upload':
        return <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />;
      case 'search':
        return (
          <>
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-4-4" />
          </>
        );
      case 'bell':
        return (
          <>
            <path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z" />
            <path d="M10 21h4" />
          </>
        );
      case 'plus':
        return <path d="M12 5v14M5 12h14" />;
      case 'arrow':
        return <path d="M5 12h14m-6-6 6 6-6 6" />;
      case 'clock':
        return (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </>
        );
      case 'calendar':
        return (
          <>
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M16 3v4M8 3v4M3 10h18" />
          </>
        );
      case 'check':
        return <path d="m5 12 4 4L19 6" />;
      case 'alert':
        return (
          <>
            <path d="M10.3 3.9 2.5 17.4A1.8 1.8 0 0 0 4 20h16a1.8 1.8 0 0 0 1.5-2.6L13.7 3.9a2 2 0 0 0-3.4 0z" />
            <path d="M12 9v4m0 3h.01" />
          </>
        );
      case 'trend':
        return (
          <>
            <path d="m3 17 6-6 4 4 8-9" />
            <path d="M15 6h6v6" />
          </>
        );
      case 'close':
        return <path d="m6 6 12 12M18 6 6 18" />;
      case 'clipboard':
        return (
          <>
            <rect x="5" y="4" width="14" height="17" rx="2" />
            <path d="M9 4h6v3H9z" />
            <path d="M8 11h8M8 15h5" />
          </>
        );
      case 'grid':
        return (
          <>
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
          </>
        );
      case 'monitor':
        return (
          <>
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M8 20h8M12 16v4" />
          </>
        );
      case 'lock':
        return (
          <>
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </>
        );
      case 'download':
        return <path d="M12 4v12m-5-5 5 5 5-5M4 20h16" />;
      case 'refresh':
        return (
          <>
            <path d="M20 11a8 8 0 1 0 2 5.3" />
            <path d="M20 4v7h-7" />
          </>
        );
      case 'menu':
        return <path d="M4 6h16M4 12h16M4 18h16" />;
      case 'starFilled':
        return (
          <path
            d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"
            fill="currentColor"
          />
        );
      case 'link':
        return (
          <>
            <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L10.9 5" />
            <path d="M14 11a5 5 0 0 0-7.1 0L4.8 13.1a5 5 0 0 0 7.1 7.1L13.1 19" />
          </>
        );
      default:
        return (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 16v-4M12 8h.01" />
          </>
        );
    }
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {renderGlyph()}
    </svg>
  );
}

export function ConstructionSkylineSvg() {
  return (
    <svg viewBox="0 0 260 120" className="skyline-art" aria-hidden="true">
      <defs>
        <linearGradient id="erpSkyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(255,255,255,0.46)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0.12)" />
        </linearGradient>
      </defs>
      {/* Horizon line */}
      <line x1="8" y1="108" x2="252" y2="108" stroke="rgba(255,255,255,0.45)" strokeWidth="1.5" />
      {/* Building 1 */}
      <rect x="20" y="54" width="38" height="54" rx="2" fill="url(#erpSkyGrad)" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
      {/* Zlaten Vek inspired tall tower */}
      <rect x="68" y="24" width="44" height="84" rx="2" fill="url(#erpSkyGrad)" stroke="rgba(255,255,255,0.65)" strokeWidth="1.2" />
      <line x1="76" y1="36" x2="104" y2="36" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
      <line x1="76" y1="48" x2="104" y2="48" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
      <line x1="76" y1="60" x2="104" y2="60" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
      <line x1="76" y1="72" x2="104" y2="72" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
      <line x1="76" y1="84" x2="104" y2="84" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" />
      {/* Tower crane */}
      <line x1="146" y1="14" x2="146" y2="108" stroke="#ffe5c8" strokeWidth="2.2" />
      <line x1="112" y1="22" x2="216" y2="22" stroke="#ffe5c8" strokeWidth="2.2" />
      <line x1="146" y1="14" x2="196" y2="22" stroke="rgba(255,229,200,0.8)" strokeWidth="1.2" />
      <line x1="196" y1="22" x2="196" y2="46" stroke="#ffe5c8" strokeWidth="1.3" strokeDasharray="2 2" />
      <rect x="191" y="46" width="10" height="7" rx="1" fill="#e08a4c" />
      {/* Building 3 */}
      <rect x="164" y="58" width="36" height="50" rx="2" fill="url(#erpSkyGrad)" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
      {/* Building 4 */}
      <rect x="208" y="42" width="34" height="66" rx="2" fill="url(#erpSkyGrad)" stroke="rgba(255,255,255,0.55)" strokeWidth="1" />
    </svg>
  );
}

export function BudgetBarsChart({ sites }: { sites: ErpSite[] }) {
  const visibleSites = sites.filter((s) => !s.archived).slice(0, 6);
  const maxVal = Math.max(1, ...visibleSites.map((s) => Math.max(s.budgetEur, s.committedEur, s.spentEur)));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
      {visibleSites.map((s) => {
        const budgetPct = Math.round((s.budgetEur / maxVal) * 100);
        const committedPct = Math.round((s.committedEur / maxVal) * 100);
        const spentPct = Math.round((s.spentEur / maxVal) * 100);
        return (
          <div key={s.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
              <span>
                <strong style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-navy)' }}>{s.name}</strong>{' '}
                <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)', fontWeight: 500 }}>({s.code})</span>
              </span>
              <span style={{ color: 'var(--erp-muted)', fontWeight: 600 }}>
                Похарчени €{(s.spentEur / 1_000_000).toFixed(2)}M / Ангажирани €{(s.committedEur / 1_000_000).toFixed(2)}M / Бюджет €{(s.budgetEur / 1_000_000).toFixed(2)}M
              </span>
            </div>
            <div style={{ position: 'relative', height: 14, borderRadius: 7, background: '#edf3fa', overflow: 'hidden' }}>
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${budgetPct}%`,
                  background: '#cfe0f5',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${committedPct}%`,
                  background: '#5a98c5',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${spentPct}%`,
                  background: '#071d49',
                }}
              />
            </div>
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 16, fontSize: 11.5, color: 'var(--erp-muted)', marginTop: 4 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: '#071d49', display: 'inline-block' }} />
          Отчетени / Вложени
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: '#5a98c5', display: 'inline-block' }} />
          Ангажирани по поръчки/договори
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: '#cfe0f5', display: 'inline-block' }} />
          Общ бюджет
        </span>
      </div>
    </div>
  );
}

export {
  fmtCountBg,
  fmtDualQtyWithKg,
  fmtEur,
  fmtMappingKindBg,
  fmtMaterialPackagingBadge,
  fmtMatOption,
  fmtPackBreakdown,
  fmtRevisionLabelBg,
  fmtScopedEur,
  fmtUnitBg,
  fmtUnitConversionLabel,
  fmtUnitPricePerUom,
  isSubdivisionSecondaryUnit,
} from '@/lib/erp/unitFormat';

export function daysSinceDate(dateStr?: string): number {
  if (!dateStr) return 0;
  const parsed = Date.parse(dateStr.slice(0, 10));
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor((Date.now() - parsed) / 86400000));
}

export function isMissingOriginalOver3Days(
  dateStr?: string,
  physicalOriginalReceived?: boolean
): boolean {
  if (physicalOriginalReceived) return false;
  return daysSinceDate(dateStr) > 3;
}

export function fmtStatusBg(status: string, context?: 'order' | 'invoice' | 'severity'): string {
  if (status === 'matched' || status === 'matched_auto') {
    if (context === 'order') return 'Сверена';
    return status === 'matched_auto' ? 'Автоматично съвпадение' : 'Тристранно съвпада';
  }
  if (status === 'critical' && context === 'severity') {
    return 'Критична важност';
  }
  const map: Record<string, string> = {
    // Роли по ТЗ
    okd: 'Ръководител ОКД',
    ceo: 'Изпълнителен директор',
    operator: 'Оператор офис',
    buyer: 'Баер в ПТО',
    tpo: 'ПТО / Архитектура',
    cs: 'Началник Централен склад',
    storekeeper: 'Домакин на обект',
    site_manager: 'Технически ръководител',
    inspector: 'Теренен инспектор ОКД',
    accounting: 'Счетоводство',
    // Заявки и Поръчки
    new: 'Нова',
    consolidated: 'Обединена',
    ordered: 'Поръчана',
    partially_delivered: 'Частично доставена',
    delivered: 'Доставена',
    sent: 'Изпратена',
    draft: 'Чернова',
    rejected: 'Отхвърлена',
    cancelled: 'Отменена',
    // Фактури, Банка и Рекламации
    mismatch_hold: 'Задържана (Разлика)',
    pending_review: 'Чака преглед',
    pending: 'Чака плащане / Одобрение',
    pending_approval: 'Чака 2-ро одобрение',
    blocked_claim: 'Блокирана (Рекламация)',
    urgent: 'Спешна за плащане',
    unapproved: 'Неодобрена',
    urgent_approved: 'Спешна за плащане',
    paid_bank: 'Платена по банка',
    partially_paid: 'Частично платена',
    paid: 'Платена',
    approved: 'Одобрена',
    resolved: 'Приключена',
    checking: 'В проверка',
    parsed: 'Разчетен',
    alarm: 'С аларми',
    exact: 'Точно съвпадение',
    group: 'Групово съвпадение',
    partial: 'Частично съвпадение',
    unmatched: 'Несвързано',
    no_invoice: 'Липсва фактура',
    unapproved_paid: 'Платена без одобрение',
    UNAPPROVED_PAYMENT_DETECTED: 'Засечено неодобрено плащане',
    double_payment: 'Двойно плащане',
    replacement: 'Замяна на стока',
    credit_note: 'Кредитно известие',
    deduction: 'Приспадане от плащане',
    phase1_operational: 'Оперативно (по снимка)',
    phase2_original: 'Хартиен оригинал',
    // Доставки и Рампа
    draft_ramp: 'Чернова на рампа',
    pending_office: 'Чака офис потвърждение',
    confirmed: 'Потвърдена',
    claim_hold: 'Задържана с рекламация',
    storno: 'Сторнирана',
    order_receipt: 'Приемане по поръчка',
    without_order: 'Приемане без поръчка',
    internal_transfer: 'Вътрешен трансфер',
    supplier_return: 'Връщане към доставчик',
    packaging_deposit: 'Амбалаж / палета',
    scrap_removal: 'Извозване на отпадък / скрап',
    pallet: 'Европалета',
    cable_drum: 'Кабелен барабан',
    open_roll: 'Отворена ролка',
    // Складове, Режими и Системен статус
    central: 'Централен склад',
    buffer: 'Свободен буфер',
    site: 'Приобектов склад',
    soft: 'Мек режим (Предупреждение)',
    hard: 'Твърд режим (Блок)',
    demo: 'Демо (Тест)',
    live: 'Реален режим',
    seed: 'Начални данни',
    demo_test: 'Тестови данни',
    high: 'Висока важност',
    medium: 'Средна важност',
    red: 'Критична',
    amber: 'Предупреждение',
    blue: 'Информация',
    // ДМА, Бетон, Арматура, Подизпълнители, Графици, VIP, GPS, Камери
    active: 'Активен',
    in_use: 'В експлоатация',
    free: 'Свободен в ЦС',
    service: 'В сервиз',
    in_service: 'В сервиз',
    repair: 'Ремонт',
    preventive: 'Профилактика',
    warranty_claim: 'Гаранционна претенция',
    rented_machinery: 'Наета механизация',
    fuel_waybill: 'Гориво / Пътен лист',
    damaged: 'Повреден',
    scrapped: 'Бракуван',
    awaiting_sample: 'Чака проба',
    in_lab: 'В лаборатория',
    verified: 'Верифицирана',
    mapped: 'Свързан артикул',
    service_smr: 'СМР услуга (без склад)',
    unmapped: 'Чака свързване',
    direct_sku: 'Директен артикул',
    unit_conversion: 'Преобразуване на мярка',
    bom_recipe: 'Разходна рецепта',
    completed_unlocked: 'ОТКЛЮЧЕН (Приключен)',
    active_unlocked: 'ОТКЛЮЧЕН (Активен)',
    upcoming_14d_unlocked: 'ОТКЛЮЧЕН (Подготовка ≤14д)',
    future_locked: 'ЗАКЛЮЧЕН (>14 дни)',
    risk: 'Риск в якостта',
    pending_protocol: 'Чака протокол',
    in_transit: 'В транспорт',
    rebar_balance: 'Баланс арматура',
    scrap_protocol: 'Протокол за скрап',
    waste_container: 'Контейнер строителен отпадък',
    on_track: 'В график',
    delayed: 'Закъснение',
    critical: 'Критичен път',
    done: 'Завършена',
    expired: 'Изтекъл',
    closed: 'Приключен',
    quoted: 'Оферирана',
    for_offer: 'За оферта',
    for_approval: 'За одобрение',
    completed: 'Изпълнена',
    pass: 'Издържана',
    warning: 'Забележка',
    fail: 'Неиздържана',
    supplier_claim: 'Рекламация към доставчик',
    brigade_damage: 'Преправка / Щета от бригада',
    unforeseen_smr: 'Непредвидени СМР',
    negotiation: 'В преговори',
    watch: 'Под наблюдение',
    ok: 'В норма',
    warn: 'Внимание',
    selected: 'Избрана оферта',
    open: 'Активна оферта',
    moving: 'В движение',
    stop: 'Необичаен престой',
    awaiting_video: 'Чака видео преглед',
    mismatch: 'Разминаване (Аларма)',
    okd_inspection: 'ОКД Внезапна ревизия',
    abc_inventory: 'ABC Месечна инвентаризация',
    machine_inventory: 'Ревизия на машини (ДМА)',
    surprise_audit: 'Изненадваща ОКД проверка',
    recount: 'Доброяване (Кръг 2)',
    discrepancy_found: 'Открити разлики',
    supplier_framework: 'Рамков договор с доставчик',
    subcontractor_act19: 'Договор с подизпълнител (Акт 19)',
    vip_annex: 'VIP Клиентски анекс',
    materials: 'Строителни материали',
    fasteners: 'Крепежни елементи',
    cables: 'Кабели и ел. табла',
    concrete: 'Бетон и разтвори',
    rebar: 'Арматура и стомана',
    dma_item: 'ДМА / Оборудване',
    formwork: 'Кофражни системи',
    machine: 'Строителна механизация',
    tool: 'Електроинструмент',
  };
  return map[status] || status;
}

export function fmtMovementTypeBg(type: string): string {
  const map: Record<string, string> = {
    receipt: 'Приход (Доставка)',
    issue: 'Изписване към бригада',
    transfer: 'Вътрешен трансфер',
    transfer_out: 'Изход (Вътрешен трансфер)',
    transfer_in: 'Вход (Вътрешен трансфер)',
    return: 'Връщане от обект',
    return_buffer: 'Връщане в Свободен буфер',
    return_supplier: 'Връщане към доставчик',
    scrap: 'Брак / Фира',
    storno: 'Сторно операция',
    inventory_adjustment: 'Инвентаризационна корекция',
    buffer_in: 'Заприходяване в буфер',
    buffer_out: 'Изписване от буфер',
  };
  return map[type] || type;
}

export function fmtAuditActionBg(action: string): string {
  return catalogFmtAuditActionBg(action);
}

export function fmtAuditSummaryBg(summary?: string): string {
  return catalogFmtAuditSummaryBg(summary);
}

export function exportRowsToCsv(filename: string, rows: Array<Record<string, unknown>>) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (/[",;\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const csv = [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportRowsToXlsx(filename: string, sheetName: string, rows: Array<Record<string, unknown>>) {
  if (!rows.length) return;
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename);
}
