'use client';
import { useState } from 'react';
import type { Site, SiteType, Stage } from '@/lib/types';
import { SITE_TYPES, STAGES } from '@/lib/types';
import { createSite, deleteSite, updateSite } from '@/lib/store';
import { riskMeta, siteStats } from '@/lib/report';
import { Progress, Segmented } from './ui';

export function SiteForm({ uid, site, onClose, onCreated }: {
  uid: string; site?: Site; onClose: () => void; onCreated?: (id: string) => void;
}) {
  const [f, setF] = useState({
    name: site?.name ?? '', type: (site?.type ?? 'Строителен обект') as SiteType, stage: (site?.stage ?? 'Груб строеж') as Stage,
    address: site?.address ?? '', floors: site?.floors ?? '', rzp: site?.rzp ?? '',
    lat: site?.lat ?? null as number | null, lng: site?.lng ?? null as number | null,
  });
  const [gps, setGps] = useState('');
  const set = (k: keyof typeof f, v: unknown) => setF((p) => ({ ...p, [k]: v }));

  const getGps = () => {
    if (!navigator.geolocation) return setGps('Няма GPS');
    setGps('Търся…');
    navigator.geolocation.getCurrentPosition(
      (p) => { setF((x) => ({ ...x, lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) })); setGps(`±${Math.round(p.coords.accuracy)} м`); },
      (e) => setGps(`Грешка: ${e.message}`), { enableHighAccuracy: true, timeout: 15000 });
  };

  const save = () => {
    if (!f.name.trim()) return alert('Въведи име на обекта');
    if (site) { updateSite(uid, site.id, { ...f, name: f.name.trim() }); onClose(); }
    else { const id = createSite(uid, { ...f, name: f.name.trim() }); onClose(); onCreated?.(id); }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">{site ? 'Редакция на обект' : 'Нов обект / склад'}</h2>
        <label className="field"><span className="field-label">Име на обекта / локацията</span>
          <input className="input" autoFocus={!site} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="напр. Обект Витезда" /></label>
        <span className="field-label">Тип</span>
        <Segmented options={SITE_TYPES.map((t) => ({ v: t, label: t === 'Централен склад' ? '🏭 Централен склад' : '🏗️ Строителен обект' }))}
          value={f.type} onChange={(v) => v && set('type', v)} />
        <span className="field-label">Текущ етап</span>
        <div className="chips">
          {STAGES.map((s) => <button key={s} type="button" className={`chip ${f.stage === s ? 'active' : ''}`} onClick={() => set('stage', s)}>{s}</button>)}
        </div>
        <span className="field-label">GPS координати</span>
        <div className="gps-row">
          <button type="button" className="btn btn-accent" onClick={getGps}>📍 Вземи текуща локация</button>
          <span className="muted">{f.lat ? `${f.lat}, ${f.lng}` : '—'} {gps}</span>
        </div>
        <label className="field"><span className="field-label">Адрес</span>
          <input className="input" value={f.address} onChange={(e) => set('address', e.target.value)} /></label>
        <div className="extra-row">
          <label className="field"><span className="field-label">Брой етажи</span>
            <input className="input" inputMode="numeric" value={f.floors} onChange={(e) => set('floors', e.target.value)} /></label>
          <label className="field"><span className="field-label">РЗП (кв.м)</span>
            <input className="input" inputMode="decimal" value={f.rzp} onChange={(e) => set('rzp', e.target.value)} /></label>
        </div>
        <div className="sheet-actions">
          {site && <button className="btn btn-danger" onClick={() => {
            if (confirm(`Изтриване на „${site.name}“ с всички отговори и снимки?`)) { deleteSite(uid, site.id); onClose(); location.hash = '#/'; }
          }}>Изтрий</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>Отказ</button>
          <button className="btn btn-primary" onClick={save}>{site ? 'Запази' : 'Създай'}</button>
        </div>
      </div>
    </div>
  );
}

export function SitesView({ uid, sites }: { uid: string; sites: Site[] | null }) {
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const list = (sites ?? []).filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  const stats = (sites ?? []).map((s) => siteStats(s));
  const totalProblems = stats.reduce((a, x) => a + x.problems, 0);
  const started = stats.filter((x) => x.done > 0);
  const avgRisk = started.length ? Math.round(started.reduce((a, x) => a + x.riskPct, 0) / started.length) : 0;

  return (
    <div className="view">
      <div className="reg-top-nav">
        <a href="#/" className="btn btn-sm">
          ← Начало
        </a>
        <span className="muted small">Теренни одити и чеклисти по строителни обекти</span>
      </div>
      <section className="hero">
        <div>
          <p className="eyebrow">Теренен одит</p>
          <h1 className="h1">Моите обекти и складове</h1>
        </div>
        <div className="hero-stats">
          <div><b>{sites?.length ?? 0}</b><span>обекта</span></div>
          <div className={avgRisk >= 50 ? 'red' : ''}><b>{avgRisk}%</b><span>среден риск</span></div>
          <div className="red"><b>{totalProblems}</b><span>🔴 пробойни</span></div>
        </div>
      </section>

      <input className="input search" placeholder="🔍 Търси обект…" value={q} onChange={(e) => setQ(e.target.value)} />

      {sites === null && <div className="empty"><span className="spinner" /></div>}
      <div className="site-grid">
        {list.map((s) => {
          const st = siteStats(s);
          const rm = riskMeta(st.riskPct);
          return (
            <a key={s.id} href={`#/site/${s.id}`} className="site-card">
              <div className="site-card-top">
                <span className="site-icon">{s.type === 'Централен склад' ? '🏭' : '🏗️'}</span>
                <div className="site-card-title">
                  <h3>{s.name}</h3>
                  <span className="muted">{s.type === 'Централен склад' ? 'Централен склад' : s.stage}</span>
                </div>
                {st.problems > 0 && <span className="badge-red">🔴 {st.problems}</span>}
              </div>
              <Progress pct={st.pct} />
              <div className="site-card-foot">
                <span>Попълнено: <b>{st.pct}%</b> <small className="muted">({st.done}/{st.total})</small></span>
                {st.done > 0 ? (
                  <span className={`risk-tag ${rm.cls}`}>Риск: <b>{st.riskPct}%</b></span>
                ) : (
                  <span className="muted small">Не е започнат</span>
                )}
              </div>
            </a>
          );
        })}
      </div>

      <button className="fab" onClick={() => setAdding(true)}>＋ Добави обект / склад</button>
      {adding && <SiteForm uid={uid} onClose={() => setAdding(false)} onCreated={(id) => { location.hash = `#/site/${id}`; }} />}
    </div>
  );
}
