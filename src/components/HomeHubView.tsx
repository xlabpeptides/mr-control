'use client';
import { GanttChart } from 'lucide-react';
import type { Site } from '@/lib/types';
import { useDeviceLayout } from '@/lib/device';
import { OFFICE_DEPTS, OFFICE_FILES } from '@/lib/questions';
import { useAllRegisters, useDocuments, useLinearSchedules, useOffice } from '@/lib/store';
import { officeStats, siteStats } from '@/lib/report';

export function HomeHubView({ uid, sites }: { uid: string; sites: Site[] | null }) {
  const { isMobile } = useDeviceLayout();
  const office = useOffice(uid);
  const regs = useAllRegisters(uid);
  const docs = useDocuments(uid);
  const { schedules } = useLinearSchedules(uid);

  const siteList = sites ?? [];
  const stats = siteList.map((s) => siteStats(s));
  const totalProblems = stats.reduce((a, x) => a + x.problems, 0);
  const started = stats.filter((x) => x.done > 0);
  const avgRisk = started.length
    ? Math.round(started.reduce((a, x) => a + x.riskPct, 0) / started.length)
    : 0;

  const ost = officeStats(office);
  const officeTotalQs = OFFICE_DEPTS.reduce((s, d) => s + d.questions.length, 0);
  const officeDoneQs = ost.depts.reduce((s, d) => s + d.done, 0);
  const filesDone = OFFICE_FILES.filter((f) => office.files[f.id]?.done).length;

  const go = (hash: string) => {
    window.location.assign(hash);
  };

  return (
    <div className="view hub-view">
      {/* Corporate ERP Hero Banner (aligned with Arteks ERP) */}
      <section className="hero-panel">
        <div className="hero-copy">
          <div className="hero-kicker">
            {isMobile ? 'СТАНДАРТ АИ-ОКД-СТ-01 · ОПЕРАТИВЕН КОНТРОЛ' : 'СТАНДАРТ АИ-ОКД-СТ-01 · ОПЕРАТИВЕН КОНТРОЛИНГ И ДИГИТАЛИЗАЦИЯ'}
          </div>
          <h1 className="hero-title">
            {isMobile ? 'Система за оперативен контрол' : 'Информационна система за оперативен контрол и ERP база'}
          </h1>
          {!isMobile && (
            <p className="hero-sub">
              Централизиран теренен одит по строителни обекти, вътрешни стандарти, преходни регистри и пряка връзка с АРТЕКС ERP.
            </p>
          )}
          <div className="hero-actions">
            <button type="button" className="hero-btn primary" onClick={() => go('#/sites')}>
              Одити по обекти ({siteList.length})
            </button>
            <button type="button" className="hero-btn" onClick={() => go('#/registers/suppliers')}>
              Работни таблици ({regs.totalCount})
            </button>
            <button type="button" className="hero-btn" onClick={() => go('#/demo-tablet')}>
              {isMobile ? '📱 Демо: Таблет Склад →' : 'Таблет Склад →'}
            </button>
            {!isMobile && (
              <button type="button" className="hero-btn" onClick={() => go('#/erp')}>
                Към АРТЕКС ERP →
              </button>
            )}
          </div>
        </div>
        {!isMobile && (
          <svg viewBox="0 0 260 120" className="skyline-art" aria-hidden="true">
            <line x1="8" y1="108" x2="252" y2="108" stroke="rgba(255,255,255,0.45)" strokeWidth="1.5" />
            <rect x="20" y="54" width="38" height="54" rx="2" fill="rgba(255,255,255,0.22)" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
            <rect x="68" y="24" width="44" height="84" rx="2" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.65)" strokeWidth="1.2" />
            <line x1="146" y1="14" x2="146" y2="108" stroke="#ffe5c8" strokeWidth="2.2" />
            <line x1="112" y1="22" x2="216" y2="22" stroke="#ffe5c8" strokeWidth="2.2" />
            <line x1="196" y1="22" x2="196" y2="46" stroke="#ffe5c8" strokeWidth="1.3" strokeDasharray="2 2" />
            <rect x="191" y="46" width="10" height="7" rx="1" fill="#e08a4c" />
            <rect x="164" y="58" width="36" height="50" rx="2" fill="rgba(255,255,255,0.22)" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
            <rect x="208" y="42" width="34" height="66" rx="2" fill="rgba(255,255,255,0.25)" stroke="rgba(255,255,255,0.55)" strokeWidth="1" />
          </svg>
        )}
      </section>

      {/* 4 Compact ERP KPI Strip */}
      <section className="erp-kpi-grid">
        <div className="erp-kpi-card clickable" onClick={() => go('#/sites')}>
          <div className="erp-kpi-top">
            <span>Одитирани обекти</span>
            <span className="erp-badge blue">Строежи</span>
          </div>
          <div className="erp-kpi-val">{siteList.length}</div>
        </div>
        <div className="erp-kpi-card clickable" onClick={() => go('#/registers/suppliers')}>
          <div className="erp-kpi-top">
            <span>Оперативни записи</span>
            <span className="erp-badge slate">Таблици</span>
          </div>
          <div className="erp-kpi-val">{regs.totalCount}</div>
        </div>
        <div className="erp-kpi-card clickable" onClick={() => go('#/documents')}>
          <div className="erp-kpi-top">
            <span>Контролни документи</span>
            <span className="erp-badge slate">Стандарти</span>
          </div>
          <div className="erp-kpi-val">{docs.length}</div>
        </div>
        <div className="erp-kpi-card clickable" onClick={() => go('#/analytics')}>
          <div className="erp-kpi-top">
            <span>Среден индекс риск</span>
            <span className={`erp-badge ${avgRisk >= 50 ? 'red' : 'green'}`}>
              {avgRisk >= 50 ? 'Повишен' : 'Норма'}
            </span>
          </div>
          <div className="erp-kpi-val" style={{ color: avgRisk >= 50 ? 'var(--red)' : undefined }}>{avgRisk}%</div>
        </div>
      </section>

      {/* Main 3x2 Modules Panel */}
      <section className="erp-panel">
        <div className="erp-panel-head">
          <span className="erp-panel-title">Основни модули за оперативен контрол и одит</span>
          <span className="erp-badge blue">7 направления</span>
        </div>
        <div className="erp-panel-body">
          <div className="erp-modules-grid">
            {/* 1. Одити по обекти */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/sites')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/sites')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 11l3 3L22 4" />
                    <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
                  </svg>
                </span>
                <span className="erp-tile-badge">
                  {isMobile ? siteList.length : `${siteList.length} обекта`}
                </span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Одити обекти' : 'Одити по обекти'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  Чеклисти, паспорти, ТР и склададжии · {totalProblems > 0 ? `${totalProblems} пробойни` : `Риск ${avgRisk}%`}
                </div>
              )}
            </div>

            {/* 2. Работни таблици / Преходни регистри */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile erp-tile-primary"
              onClick={() => go('#/registers/suppliers')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/registers/suppliers')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box primary">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <ellipse cx="12" cy="5" rx="9" ry="3" />
                    <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
                    <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
                  </svg>
                </span>
                <span className="erp-tile-badge">
                  {isMobile ? regs.totalCount : `${regs.totalCount} записа`}
                </span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Регистри' : 'Преходни регистри'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  4 работни таблици по Стандарт АИ-ОКД-СТ-01 с Excel експорт
                </div>
              )}
            </div>

            {/* 3. Вътрешни документи */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/documents')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/documents')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                </span>
                <span className="erp-tile-badge">
                  {isMobile ? docs.length : `${docs.length} док.`}
                </span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Документи' : 'Вътрешни документи'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  Стандарти, задания, доклади и преглед на PDF, Word и Excel
                </div>
              )}
            </div>

            {/* 4. Централен офис */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/office')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/office')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="2" width="16" height="20" rx="2" ry="2" />
                    <path d="M9 22v-4h6v4" />
                    <path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01" />
                  </svg>
                </span>
                <span className="erp-tile-badge">{officeDoneQs}/{officeTotalQs}</span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Центр. офис' : 'Централен офис'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  ПТО, Счетоводство, Механизация · Файлове С1: {filesDone}/{OFFICE_FILES.length}
                </div>
              )}
            </div>

            {/* 5. Анализи и Риск */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/analytics')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/analytics')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="20" x2="18" y2="10" />
                    <line x1="12" y1="20" x2="12" y2="4" />
                    <line x1="6" y1="20" x2="6" y2="14" />
                  </svg>
                </span>
                <span className="erp-tile-badge">{avgRisk}%</span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Анализи Риск' : 'Анализи и Риск'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  Диаграми, радар по категории и класация на пробойните
                </div>
              )}
            </div>

            {/* 6. Експорт и PDF Доклади */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/export')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/export')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </span>
                <span className="erp-tile-badge">PDF</span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'PDF Доклади' : 'Доклади и Експорт'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  Официални PDF доклади с лого на Артекс и пълен архив
                </div>
              )}
            </div>

            {/* 7. Линейни графици (MS Project Viewer) */}
            <div
              role="button"
              tabIndex={0}
              className="erp-tile"
              onClick={() => go('#/schedules')}
              onKeyDown={(e) => e.key === 'Enter' && go('#/schedules')}
            >
              <div className="erp-tile-top">
                <span className="erp-icon-box primary">
                  <GanttChart size={20} aria-hidden="true" />
                </span>
                <span className="erp-tile-badge">
                  {isMobile ? schedules.length : `${schedules.length} граф.`}
                </span>
              </div>
              <div className="erp-tile-title">{isMobile ? 'Графици' : 'Линейни графици'}</div>
              {!isMobile && (
                <div className="erp-tile-sub">
                  Качване на MS Project (.mpp / .xml) и интерактивен Gantt преглед
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Direct Quick-Access Panel to the 4 Working Tables */}
      <section className="erp-panel">
        <div className="erp-panel-head">
          <span className="erp-panel-title">
            {isMobile ? 'Работни таблици (Раздел 5)' : 'Работни таблици (Раздел 5 от стандарта)'}
          </span>
          <a href="#/demo-tablet" className="btn btn-sm">
            {isMobile ? 'Таблет Склад →' : 'Прототип: Таблет Склад →'}
          </a>
        </div>
        <div className="erp-panel-body">
          <div className="erp-reg-Direct-grid">
            <a href="#/registers/suppliers" className="erp-reg-chip">
              <span className="erp-reg-code">ДСТ</span>
              <div>
                <b>{isMobile ? '1. Доставчици' : '1. Доставчици и Цени'}</b>
                <small>{regs.suppliers.length} записа</small>
              </div>
            </a>
            <a href="#/registers/invoices" className="erp-reg-chip">
              <span className="erp-reg-code">ФКТ</span>
              <div>
                <b>{isMobile ? '2. Фактури' : '2. Заявки и Фактури'}</b>
                <small>{regs.invoices.length} записа</small>
              </div>
            </a>
            <a href="#/registers/machines" className="erp-reg-chip">
              <span className="erp-reg-code">ДМА</span>
              <div>
                <b>{isMobile ? '3. Машини' : '3. Машини по Сер. №'}</b>
                <small>{regs.machines.length} записа</small>
              </div>
            </a>
            <a href="#/registers/subcontractors" className="erp-reg-chip">
              <span className="erp-reg-code">ПДЗ</span>
              <div>
                <b>{isMobile ? '4. Подизпълнители' : '4. Подизпълнители Акт 19'}</b>
                <small>{regs.subcontractors.length} записа</small>
              </div>
            </a>
          </div>
        </div>
      </section>

      {/* Active Audited Sites Panel */}
      {siteList.length > 0 && (
        <section className="erp-panel">
          <div className="erp-panel-head">
            <span className="erp-panel-title">Одитирани обекти и складове ({siteList.length})</span>
            <a href="#/sites" className="btn btn-sm">
              Всички обекти →
            </a>
          </div>
          <div className="erp-panel-body">
            <div className="erp-sites-strip">
              {siteList.map((s) => {
                const st = siteStats(s);
                return (
                  <a key={s.id} href={`#/site/${s.id}`} className="erp-site-pill">
                    <span className="erp-site-type-tag">{s.type === 'Централен склад' ? 'ЦС' : 'ОБЕКТ'}</span>
                    <b>{s.name}</b>
                    <small className="muted">{st.pct}%</small>
                    {st.problems > 0 && <span className="erp-dot-alert">{st.problems}</span>}
                  </a>
                );
              })}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
