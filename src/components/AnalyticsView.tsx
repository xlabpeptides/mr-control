'use client';
import { useState } from 'react';
import type { Site } from '@/lib/types';
import { ALL_SITE_QUESTIONS, PEOPLE_TAB, SITE_TABS } from '@/lib/questions';
import { useOffice } from '@/lib/store';
import { evalQuestion, officeStats, riskMeta, siteStats } from '@/lib/report';
import { RiskBar } from './ui';

function RiskGauge({ pct }: { pct: number }) {
  const rm = riskMeta(pct);
  const clamped = Math.max(0, Math.min(100, pct));
  // Semi-circle arc from (-80, 0) to (80, 0), radius 80, length = pi * 80 = 251.3
  const len = 251.3;
  const dash = (clamped / 100) * len;
  return (
    <div className="gauge-wrap">
      <svg viewBox="0 0 200 118" className="gauge-svg">
        <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="#e2ecf7" strokeWidth="18" strokeLinecap="round" />
        <path
          d="M 20 100 A 80 80 0 0 1 180 100"
          fill="none"
          stroke={rm.color}
          strokeWidth="18"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${len}`}
        />
        <text x="100" y="78" textAnchor="middle" fill={rm.color} fontSize="34" fontWeight="900">
          {clamped}%
        </text>
        <text x="100" y="100" textAnchor="middle" fill="#5c7089" fontSize="11" fontWeight="700">
          ИНДЕКС НА РИСКА
        </text>
      </svg>
      <span className={`risk-tag ${rm.cls}`}>{rm.label}</span>
    </div>
  );
}

function RadarChart({ cats }: { cats: { short: string; icon: string; riskPct: number }[] }) {
  const cx = 130, cy = 125, rMax = 82;
  const n = cats.length;
  const pt = (i: number, pct: number) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const r = (pct / 100) * rMax;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };
  const rings = [25, 50, 75, 100];
  const poly = cats.map((c, i) => pt(i, Math.max(6, c.riskPct)).join(',')).join(' ');

  return (
    <svg viewBox="0 0 260 250" className="radar-svg">
      {rings.map((rg) => (
        <polygon
          key={rg}
          points={cats.map((_, i) => pt(i, rg).join(',')).join(' ')}
          fill="none"
          stroke={rg === 75 ? 'rgba(201, 59, 68, 0.36)' : '#c5d4e6'}
          strokeWidth="1"
          strokeDasharray={rg === 75 ? '3 3' : undefined}
        />
      ))}
      {cats.map((_, i) => {
        const [x, y] = pt(i, 100);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="#c5d4e6" strokeWidth="1" />;
      })}
      <polygon points={poly} fill="rgba(45, 119, 180, 0.2)" stroke="#2d77b4" strokeWidth="2.5" />
      {cats.map((c, i) => {
        const [x, y] = pt(i, Math.max(6, c.riskPct));
        const [lx, ly] = pt(i, 118);
        return (
          <g key={c.short}>
            <circle cx={x} cy={y} r="4.5" fill={riskMeta(c.riskPct).color} stroke="#ffffff" strokeWidth="1.5" />
            <text x={lx} y={ly} textAnchor="middle" dominantBaseline="middle" fill="#071d49" fontSize="10" fontWeight="700">
              {c.icon} {c.riskPct}%
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function DonutChart({ counts }: { counts: { ok: number; partial: number; high: number; crit: number } }) {
  const total = counts.ok + counts.partial + counts.high + counts.crit;
  const items = [
    { label: '🟢 Изрядно (0% риск)', count: counts.ok, color: '#22c55e' },
    { label: '🟡 Частичен риск (50%)', count: counts.partial, color: '#f59e0b' },
    { label: '🟠 Слаб контрол (75%)', count: counts.high, color: '#ff8a1f' },
    { label: '🔴 Критична пробойна (100%)', count: counts.crit, color: '#ff4d4f' },
  ];
  const r = 54, c = 2 * Math.PI * r;
  const segments = items.reduce<{ label: string; count: number; color: string; len: number; offset: number }[]>((acc, it) => {
    const prevEnd = acc.length > 0 ? acc[acc.length - 1].offset + acc[acc.length - 1].len : 0;
    const len = total > 0 ? (it.count / total) * c : 0;
    acc.push({ ...it, len, offset: prevEnd });
    return acc;
  }, []);

  return (
    <div className="donut-row">
      <svg viewBox="0 0 140 140" className="donut-svg">
        <circle cx="70" cy="70" r={r} fill="none" stroke="#e2ecf7" strokeWidth="18" />
        {segments.map((seg) =>
          seg.len > 0 ? (
            <circle
              key={seg.label}
              cx="70"
              cy="70"
              r={r}
              fill="none"
              stroke={seg.color}
              strokeWidth="18"
              strokeDasharray={`${seg.len} ${c}`}
              strokeDashoffset={-seg.offset}
              transform="rotate(-90 70 70)"
            />
          ) : null
        )}
        <text x="70" y="66" textAnchor="middle" fill="#071d49" fontSize="22" fontWeight="900">
          {total}
        </text>
        <text x="70" y="83" textAnchor="middle" fill="#5c7089" fontSize="10" fontWeight="700">
          ОТГОВОРА
        </text>
      </svg>
      <div className="donut-legend">
        {items.map((it) => (
          <div key={it.label} className="legend-item">
            <span className="legend-dot" style={{ background: it.color }} />
            <span className="legend-label">{it.label}</span>
            <b>{it.count}</b>
            <small className="muted">({total ? Math.round((it.count / total) * 100) : 0}%)</small>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AnalyticsView({ uid, sites }: { uid: string; sites: Site[] | null }) {
  const office = useOffice(uid);
  const [selectedSiteId, setSelectedSiteId] = useState<string>('all');
  const allSites = sites ?? [];
  const filteredSites = selectedSiteId === 'all' ? allSites : allSites.filter((s) => s.id === selectedSiteId);

  const siteRows = allSites
    .map((s) => ({ site: s, st: siteStats(s) }))
    .sort((a, b) => b.st.riskPct - a.st.riskPct || b.st.problems - a.st.problems);

  const filteredRows = filteredSites.map((s) => ({ site: s, st: siteStats(s) }));
  const activeRows = filteredRows.filter((r) => r.st.done > 0);
  const overallRisk = activeRows.length
    ? Math.round(activeRows.reduce((s, r) => s + r.st.riskPct, 0) / activeRows.length)
    : 0;
  const totalProblems = filteredRows.reduce((s, r) => s + r.st.problems, 0);
  const totalWarnings = filteredRows.reduce((s, r) => s + r.st.warnings, 0);
  const avgProgress = filteredRows.length
    ? Math.round(filteredRows.reduce((s, r) => s + r.st.pct, 0) / filteredRows.length)
    : 0;

  // Aggregate category risks across filteredSites
  const catDefs = [
    { id: 'people', short: PEOPLE_TAB.short, title: PEOPLE_TAB.title, icon: PEOPLE_TAB.icon },
    ...SITE_TABS.map((t) => ({ id: t.id, short: t.short, title: t.title, icon: t.icon })),
  ];

  const aggregatedCats = catDefs.map((cd) => {
    const evalCats = filteredRows
      .map((r) => r.st.categories.find((c) => c.id === cd.id)!)
      .filter((c) => c && c.evaluatedCount > 0);
    const riskPct = evalCats.length
      ? Math.round(evalCats.reduce((s, c) => s + c.riskPct, 0) / evalCats.length)
      : 0;
    const problems = filteredRows.reduce(
      (s, r) => s + (r.st.categories.find((c) => c.id === cd.id)?.problems ?? 0),
      0
    );
    return { ...cd, riskPct, problems };
  });

  const sortedCats = [...aggregatedCats].sort((a, b) => b.riskPct - a.riskPct || b.problems - a.problems);

  // Answer distribution counts
  const dist = { ok: 0, partial: 0, high: 0, crit: 0 };
  filteredSites.forEach((s) => {
    ALL_SITE_QUESTIONS.forEach((q) => {
      const ev = evalQuestion(q, s.answers?.[q.id]);
      if (ev.risk === null) return;
      if (ev.risk >= 90) dist.crit++;
      else if (ev.risk >= 70) dist.high++;
      else if (ev.risk >= 40) dist.partial++;
      else dist.ok++;
    });
  });

  // Collect all issues sorted by risk
  const allIssues = filteredRows.flatMap((r) => r.st.issues).sort((a, b) => b.risk - a.risk);

  // Collect manual top leaks and equipment needs
  const manualLeaks = filteredSites.flatMap((s) => {
    const sum = s.summary;
    if (!sum) return [];
    return [sum.leak1, sum.leak2, sum.leak3]
      .filter((x): x is string => Boolean(x?.trim()))
      .map((text) => ({ siteId: s.id, siteName: s.name, text }));
  });

  const equipTotals = filteredSites.reduce(
    (acc, s) => {
      const sum = s.summary;
      acc.tablets += parseInt(sum?.tabletsCount || '0', 10) || 0;
      acc.cameras += parseInt(sum?.camerasCount || '0', 10) || 0;
      if (sum?.needsRouter === 'yes') acc.routers += 1;
      return acc;
    },
    { tablets: 0, cameras: 0, routers: 0 }
  );

  const ost = officeStats(office);

  return (
    <div className="view">
      <section className="hero">
        <div>
          <p className="eyebrow">Оперативен контрол · Дашборд</p>
          <h1 className="h1">Анализ на Рисковете и Пробойните</h1>
        </div>
        <a href={`#/report/${selectedSiteId}`} className="btn btn-accent">📄 PDF Доклад</a>
      </section>

      {/* Filter chips: All sites vs single site */}
      <div className="chips" style={{ marginTop: 12 }}>
        <button
          type="button"
          className={`chip ${selectedSiteId === 'all' ? 'active' : ''}`}
          onClick={() => setSelectedSiteId('all')}
        >
          🌐 Всички обекти ({allSites.length})
        </button>
        {allSites.map((s) => {
          const st = siteStats(s);
          return (
            <button
              key={s.id}
              type="button"
              className={`chip ${selectedSiteId === s.id ? 'active' : ''}`}
              onClick={() => setSelectedSiteId(s.id)}
            >
              {s.name} {st.done > 0 ? `(${st.riskPct}%)` : ''}
            </button>
          );
        })}
      </div>

      {/* Block 1: Gauge + KPI Summary */}
      <article className="qcard dash-top-grid">
        <RiskGauge pct={overallRisk} />
        <div className="dash-kpi-grid">
          <div className="dash-kpi red">
            <b>{totalProblems}</b>
            <span>🔴 Критични пробойни</span>
          </div>
          <div className="dash-kpi amber">
            <b>{totalWarnings}</b>
            <span>🟡 Частични пропуски</span>
          </div>
          <div className="dash-kpi">
            <b>{avgProgress}%</b>
            <span>📋 Попълнен одит</span>
          </div>
          <div className="dash-kpi">
            <b>{ost.riskPct}%</b>
            <span>🏢 Риск Централен офис</span>
          </div>
        </div>
      </article>

      {/* Block 2: Risk by Category (Radar + Ranked Bars) */}
      <h2 className="section-title">🎯 Къде са най-големите рискове по категории (%)</h2>
      <article className="qcard dash-split">
        <RadarChart cats={aggregatedCats} />
        <div className="cat-risk-list" style={{ flex: 1 }}>
          {sortedCats.map((c, idx) => {
            const crm = riskMeta(c.riskPct);
            return (
              <div key={c.id} className="cat-risk-row static">
                <div className="cat-risk-top">
                  <span>
                    <b className="muted">#{idx + 1}</b> {c.icon} <b>{c.short}</b>
                  </span>
                  <span>
                    {c.problems > 0 && <span className="badge-red" style={{ marginRight: 6 }}>🔴 {c.problems}</span>}
                    <b style={{ color: crm.color }}>{c.riskPct}% риск</b>
                  </span>
                </div>
                <RiskBar pct={c.riskPct} />
              </div>
            );
          })}
        </div>
      </article>

      {/* Block 3: Comparison across all sites */}
      {selectedSiteId === 'all' && (
        <>
          <h2 className="section-title">🏗️ Класация на обектите по % Риск и пробойни</h2>
          <article className="qcard">
            <div className="cat-risk-list">
              {siteRows.map(({ site, st }) => {
                const rm = riskMeta(st.riskPct);
                return (
                  <a key={site.id} href={`#/site/${site.id}`} className="cat-risk-row">
                    <div className="cat-risk-top">
                      <span>
                        {site.type === 'Централен склад' ? '🏭' : '🏗️'} <b>{site.name}</b>{' '}
                        <small className="muted">({site.stage} · попълнено {st.pct}%)</small>
                      </span>
                      <span>
                        {st.problems > 0 && <span className="badge-red" style={{ marginRight: 6 }}>🔴 {st.problems}</span>}
                        <b style={{ color: rm.color }}>{st.riskPct}% риск</b>
                      </span>
                    </div>
                    <RiskBar pct={st.riskPct} />
                  </a>
                );
              })}
            </div>
          </article>

          {/* Block 4: Heatmap Matrix (Sites x Categories) */}
          <h2 className="section-title">🔥 Топлинна матрица на риска (Обекти × Категории)</h2>
          <article className="qcard" style={{ overflowX: 'auto' }}>
            <table className="heatmap-table">
              <thead>
                <tr>
                  <th>Обект</th>
                  <th>Общо</th>
                  {catDefs.map((c) => (
                    <th key={c.id} title={c.title}>{c.icon} {c.short}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {siteRows.map(({ site, st }) => (
                  <tr key={site.id}>
                    <td>
                      <a href={`#/site/${site.id}`}><b>{site.name}</b></a>
                    </td>
                    <td>
                      <span className={`hm-cell ${riskMeta(st.riskPct).cls}`}><b>{st.riskPct}%</b></span>
                    </td>
                    {st.categories.map((c) => (
                      <td key={c.id}>
                        {c.evaluatedCount > 0 ? (
                          <span className={`hm-cell ${riskMeta(c.riskPct).cls}`}>{c.riskPct}%</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </>
      )}

      {/* Block 5: Donut chart of answers + Office Risk by Department */}
      <div className="dash-two-col">
        <article className="qcard">
          <h3 className="card-subtitle">📊 Структура на отговорите и контрола</h3>
          <DonutChart counts={dist} />
        </article>

        <article className="qcard">
          <h3 className="card-subtitle">🏢 Риск по отдели в Централен офис ({ost.riskPct}%)</h3>
          <div className="cat-risk-list">
            {ost.depts.map((d) => {
              const drm = riskMeta(d.riskPct);
              return (
                <a key={d.id} href="#/office" className="cat-risk-row">
                  <div className="cat-risk-top">
                    <span>{d.icon} <b>{d.short}</b></span>
                    <b style={{ color: drm.color }}>{d.riskPct}% риск</b>
                  </div>
                  <RiskBar pct={d.riskPct} />
                </a>
              );
            })}
          </div>
        </article>
      </div>

      {/* Block 6: Equipment Totals & Top Manual Leaks */}
      {(equipTotals.tablets > 0 || equipTotals.cameras > 0 || equipTotals.routers > 0 || manualLeaks.length > 0) && (
        <article className="qcard">
          <h3 className="card-subtitle">📡 Нужно оборудване за Етап 1 и Записани основни течове</h3>
          <div className="dash-kpi-grid" style={{ marginBottom: manualLeaks.length ? 12 : 0 }}>
            <div className="dash-kpi"><b>{equipTotals.tablets}</b><span>📱 Таблети общо</span></div>
            <div className="dash-kpi"><b>{equipTotals.cameras}</b><span>📹 Нови камери (ANPR/Обзорни)</span></div>
            <div className="dash-kpi"><b>{equipTotals.routers}</b><span>📶 Интернет рутери</span></div>
          </div>
          {manualLeaks.length > 0 && (
            <div className="mini-unanswered">
              {manualLeaks.map((ml, i) => (
                <a key={i} href={`#/site/${ml.siteId}`} className="mini-row">
                  <span><b>{ml.siteName}:</b> {ml.text}</span>
                  <span>→</span>
                </a>
              ))}
            </div>
          )}
        </article>
      )}

      {/* Block 7: All Critical Problems & Vulnerabilities */}
      <h2 className="section-title">🔴 Установени пробойни и критични рискове ({allIssues.length})</h2>
      <article className="qcard qcard-problem">
        {allIssues.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Все още няма маркирани критични пробойни за избрания филтър.</p>
        ) : (
          <div className="mini-unanswered">
            {allIssues.map((iss, idx) => (
              <a
                key={idx}
                href={`#/site/${iss.siteId}`}
                className="mini-row issue-row"
                onClick={() => sessionStorage.setItem(`tab-${iss.siteId}`, iss.tabId)}
              >
                <div>
                  <div>
                    <span className="issue-site-pill">{iss.siteName}</span>{' '}
                    <b>{iss.tabShort}:</b> {iss.title}
                  </div>
                  <small className="text-red">
                    {iss.statusLabel}
                    {iss.details.length ? ` · ${iss.details.join(' · ')}` : ''}
                  </small>
                  {iss.note && <div className="muted small">💬 {iss.note}</div>}
                </div>
                <span className="badge-red">{iss.risk}%</span>
              </a>
            ))}
          </div>
        )}
      </article>
    </div>
  );
}
