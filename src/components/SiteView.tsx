'use client';
import { useState } from 'react';
import type { Site, TechLead, OtherPerson, Storekeeper, SiteSummary, WarehouseEquip } from '@/lib/types';
import { PEOPLE_TAB, SITE_TABS, SUMMARY_TAB, WAREHOUSE_EQUIP_LABELS } from '@/lib/questions';
import { addPhoto, deletePhoto, updateSite, usePhotos, useSite, uid8 } from '@/lib/store';
import { isAnswered, riskMeta, siteStats, tabStats } from '@/lib/report';
import { Field, Progress, QuestionCard, RiskBar, Segmented, Stars } from './ui';
import { SiteForm } from './SitesView';

export function SiteView({ uid, id }: { uid: string; id: string }) {
  const site = useSite(uid, id);
  const photos = usePhotos(uid, id);
  const [tab, setTab] = useState(() => (typeof sessionStorage === 'undefined' ? 'people' : sessionStorage.getItem(`tab-${id}`) || 'people'));
  const [editing, setEditing] = useState(false);

  const pick = (t: string) => { setTab(t); sessionStorage.setItem(`tab-${id}`, t); window.scrollTo({ top: 0 }); };

  if (site === undefined) return <div className="empty"><span className="spinner" /></div>;
  if (site === null) return <div className="empty">Обектът не е намерен. <a href="#/">← Назад</a></div>;

  const st = siteStats(site);
  const rm = riskMeta(st.riskPct);
  const peopleTs = tabStats(site, 'people');
  const current = SITE_TABS.find((t) => t.id === tab);

  return (
    <div className="view">
      <div className="site-head">
        <a href="#/" className="back">←</a>
        <div className="site-head-main">
          <h1 className="h1">{site.name}</h1>
          <span className="muted">{site.type} · {site.stage}{site.floors ? ` · ${site.floors} ет.` : ''}{site.rzp ? ` · ${site.rzp} м²` : ''}</span>
        </div>
        <button className="icon-btn" onClick={() => setEditing(true)} aria-label="Редакция">✏️</button>
        <a className="icon-btn" href={`#/report/${site.id}`} aria-label="PDF">📄</a>
      </div>
      <div className="site-head-progress">
        <Progress pct={st.pct} />
        <span className="small">Попълнено <b>{st.pct}%</b></span>
        <span className={`risk-tag ${rm.cls}`}>Риск: <b>{st.riskPct}%</b></span>
        {st.problems > 0 && <span className="badge-red">🔴 {st.problems}</span>}
        {site.lat && <a className="muted small" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${site.lat},${site.lng}`}>📍 Карта</a>}
      </div>

      <nav className="tabs">
        <button className={`tab ${tab === 'people' ? 'active' : ''}`} onClick={() => pick('people')}>
          <span>{PEOPLE_TAB.icon}</span>{PEOPLE_TAB.short}
          {peopleTs.evaluatedCount > 0 && <small>{peopleTs.riskPct}%</small>}
          {peopleTs.problems > 0 && <i className="dot-red">{peopleTs.problems}</i>}
        </button>
        {SITE_TABS.map((t) => {
          const ts = tabStats(site, t.id);
          return (
            <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => pick(t.id)}>
              <span>{t.icon}</span>{t.short}
              <small className={ts.done === ts.total ? 'done' : ''}>{ts.done}/{ts.total}</small>
              {ts.problems > 0 && <i className="dot-red">{ts.problems}</i>}
            </button>
          );
        })}
        <button className={`tab ${tab === 'summary' ? 'active' : ''}`} onClick={() => pick('summary')}>
          <span>{SUMMARY_TAB.icon}</span>{SUMMARY_TAB.short}
          <small>{st.riskPct}%</small>
        </button>
      </nav>

      {tab === 'people' && <PeopleTab uid={uid} site={site} pick={pick} />}
      {current && (
        <section>
          <div className="section-head-row">
            <h2 className="section-title">{current.icon} {current.title}</h2>
            <span className={`risk-tag ${riskMeta(tabStats(site, current.id).riskPct).cls}`}>
              Риск в категорията: <b>{tabStats(site, current.id).riskPct}%</b>
            </span>
          </div>
          {current.questions.map((q, i) => (
            <QuestionCard key={q.id} index={i + 1} q={q} answer={site.answers?.[q.id]}
              photos={photos.filter((p) => p.qid === q.id)}
              onPatch={(path, v) => updateSite(uid, id, { [`answers.${q.id}.${path}`]: v ?? null })}
              onAddPhotos={(d) => d.forEach((x) => addPhoto(uid, id, q.id, x))}
              onDeletePhoto={(pid) => deletePhoto(uid, pid)} />
          ))}
          <TabNav tab={tab} pick={pick} />
        </section>
      )}
      {tab === 'summary' && <SummaryTab uid={uid} site={site} pick={pick} />}
      {editing && <SiteForm uid={uid} site={site} onClose={() => setEditing(false)} />}
    </div>
  );
}

function TabNav({ tab, pick }: { tab: string; pick: (t: string) => void }) {
  const order = ['people', ...SITE_TABS.map((t) => t.id), 'summary'];
  const i = order.indexOf(tab);
  const label = (id: string) =>
    id === 'people' ? PEOPLE_TAB.short : id === 'summary' ? SUMMARY_TAB.short : SITE_TABS.find((t) => t.id === id)!.short;
  return (
    <div className="tab-nav">
      {i > 0 ? <button className="btn" onClick={() => pick(order[i - 1])}>← {label(order[i - 1])}</button> : <span />}
      {i < order.length - 1 && <button className="btn btn-primary" onClick={() => pick(order[i + 1])}>{label(order[i + 1])} →</button>}
    </div>
  );
}

function PeopleTab({ uid, site, pick }: { uid: string; site: Site; pick: (t: string) => void }) {
  const leads = site.techLeads ?? [];
  const others = site.others ?? [];
  const sk = site.storekeeper ?? {};
  const equip = sk.equipment ?? [];
  const sum = site.summary ?? {};
  const setLeads = (l: TechLead[]) => updateSite(uid, site.id, { techLeads: l });
  const patchLead = (lid: string, p: Partial<TechLead>) => setLeads(leads.map((l) => l.id === lid ? { ...l, ...p } : l));
  const setOthers = (o: OtherPerson[]) => updateSite(uid, site.id, { others: o });
  const patchOther = (oid: string, p: Partial<OtherPerson>) => setOthers(others.map((o) => o.id === oid ? { ...o, ...p } : o));
  const patchSk = (k: keyof Storekeeper, v: unknown) => updateSite(uid, site.id, { [`storekeeper.${k}`]: v ?? null });
  const toggleEquip = (k: WarehouseEquip) => {
    const next = equip.includes(k) ? equip.filter((x) => x !== k) : [...equip, k];
    patchSk('equipment', next);
  };

  return (
    <section>
      <h2 className="section-title">📋 Паспорт на огледа</h2>
      <article className="qcard">
        <div className="extra-row">
          <Field label="Дата и час на огледа" placeholder="напр. 01.11.2026 10:30" value={site.visitDate}
            onCommit={(v) => updateSite(uid, site.id, { visitDate: v })} />
          <button type="button" className="btn btn-sm self-end"
            onClick={() => updateSite(uid, site.id, { visitDate: new Date().toLocaleString('bg-BG', { dateStyle: 'short', timeStyle: 'short' }) })}>
            🕒 Сега
          </button>
        </div>
        <Field multiline label="Общо впечатление при влизане" placeholder="🎙️ Първо впечатление от реда, охраната и организацията на обекта…"
          value={sum.generalImpression} onCommit={(v) => updateSite(uid, site.id, { 'summary.generalImpression': v })} />
      </article>

      <h2 className="section-title">👷 Технически ръководители</h2>
      {leads.map((l, i) => (
        <article key={l.id} className={`qcard ${l.attitude === 'resist' ? 'qcard-problem' : l.attitude === 'ally' ? 'qcard-yes' : ''}`}>
          <div className="person-head"><span className="qnum">{i + 1}</span><b>{l.name || 'Технически ръководител'}</b>
            {l.phone && <a className="btn btn-sm" href={`tel:${l.phone}`}>📞</a>}
            <button className="btn btn-sm btn-ghost" onClick={() => confirm('Премахване?') && setLeads(leads.filter((x) => x.id !== l.id))}>✕</button>
          </div>
          <div className="extra-row">
            <Field label="Име" value={l.name} onCommit={(v) => patchLead(l.id, { name: v })} />
            <Field label="Телефон" type="tel" inputMode="tel" value={l.phone} onCommit={(v) => patchLead(l.id, { phone: v })} />
          </div>
          <span className="field-label">Техническа / компютърна грамотност (1–5)</span>
          <Stars value={l.techSkill || 0} onChange={(n) => patchLead(l.id, { techSkill: n })} />
          <span className="field-label">Психологически профил и отношение към новия контрол</span>
          <Segmented value={l.attitude} onChange={(v) => patchLead(l.id, { attitude: v ?? undefined })}
            options={[{ v: 'ally', label: 'Съюзник 🟢 (0% риск)', cls: 'st-yes' }, { v: 'neutral', label: 'Неутрален 🟡 (50% риск)', cls: 'st-partial' }, { v: 'resist', label: 'Очаквам съпротива 🔴 (100% риск)', cls: 'st-problem' }]} />
          <Field multiline placeholder="🎙️ Лични впечатления и бележки за човека…" value={l.notes} onCommit={(v) => patchLead(l.id, { notes: v })} />
        </article>
      ))}
      <button className="btn btn-dashed" onClick={() => setLeads([...leads, { id: uid8(), name: '', phone: '', techSkill: 0, notes: '' }])}>＋ Добави технически ръководител</button>

      <h2 className="section-title">📦 Отговорник приобектов склад (Склададжия)</h2>
      <article className={`qcard ${sk.smartphone === 'no' ? 'qcard-problem' : sk.smartphone === 'yes' ? 'qcard-yes' : ''}`}>
        <div className="extra-row">
          <Field label="Име" value={sk.name} onCommit={(v) => patchSk('name', v)} />
          <Field label="Телефон" type="tel" inputMode="tel" value={sk.phone} onCommit={(v) => patchSk('phone', v)} />
        </div>
        <span className="field-label">Оценка на склададжията (1–5)</span>
        <Stars value={sk.rating || 0} onChange={(n) => patchSk('rating', n)} />
        <span className="field-label">Ползва ли смартфон/таблет (снимане и бутони)?</span>
        <Segmented value={sk.smartphone} onChange={(v) => patchSk('smartphone', v)}
          options={[{ v: 'yes', label: '🟢 Да, свободно', cls: 'st-yes' }, { v: 'hard', label: '🟡 Трудно', cls: 'st-partial' }, { v: 'no', label: '🔴 Не може', cls: 'st-problem' }]} />
        <span className="field-label">Има ли в момента компютър при него?</span>
        <Segmented value={sk.computer} onChange={(v) => patchSk('computer', v)}
          options={[{ v: 'yes', label: 'Да', cls: 'st-yes' }, { v: 'no', label: 'Не', cls: 'st-no' }]} />
        <span className="field-label">Наличие на техника в склада (отметни наличното)</span>
        <div className="chips">
          {WAREHOUSE_EQUIP_LABELS.map((e) => (
            <button key={e.key} type="button" className={`chip ${equip.includes(e.key) ? 'active' : ''}`}
              onClick={() => toggleEquip(e.key)}>{e.label}</button>
          ))}
        </div>
        <span className="field-label">Потенциал за „Пилотен обект“ за тестване на новия софтуер</span>
        <Segmented value={sk.pilot} onChange={(v) => patchSk('pilot', v)}
          options={[{ v: 'yes', label: 'Да ⭐', cls: 'st-yes' }, { v: 'no', label: 'Не', cls: 'st-no' }]} />
        <Field multiline placeholder="🎙️ Бележки за склададжията…" value={sk.notes} onCommit={(v) => patchSk('notes', v)} />
      </article>

      <h2 className="section-title">🧑‍🤝‍🧑 Други важни лица на обекта</h2>
      {others.map((o) => (
        <article key={o.id} className="qcard compact">
          <div className="extra-row">
            <Field label="Име" value={o.name} onCommit={(v) => patchOther(o.id, { name: v })} />
            <Field label="Роля" placeholder="Помощник-ТР, Охрана, Бригадир…" value={o.role} onCommit={(v) => patchOther(o.id, { role: v })} />
          </div>
          <div className="extra-row">
            <Field label="Телефон" type="tel" inputMode="tel" value={o.phone} onCommit={(v) => patchOther(o.id, { phone: v })} />
            <button className="btn btn-sm btn-ghost self-end" onClick={() => confirm('Премахване?') && setOthers(others.filter((x) => x.id !== o.id))}>✕ Премахни</button>
          </div>
          <Field multiline placeholder="🎙️ Бележка…" value={o.notes} onCommit={(v) => patchOther(o.id, { notes: v })} />
        </article>
      ))}
      <div className="chips">
        {['Помощник-технически', 'Охрана / Портал', 'Ключов бригадир', 'Друго'].map((r) => (
          <button key={r} className="chip" onClick={() => setOthers([...others, { id: uid8(), name: '', role: r === 'Друго' ? '' : r, notes: '' }])}>＋ {r}</button>
        ))}
      </div>
      <TabNav tab="people" pick={pick} />
    </section>
  );
}

function SummaryTab({ uid, site, pick }: { uid: string; site: Site; pick: (t: string) => void }) {
  const sum = site.summary ?? {};
  const st = siteStats(site);
  const rm = riskMeta(st.riskPct);
  const patch = (k: keyof SiteSummary, v: unknown) => updateSite(uid, site.id, { [`summary.${k}`]: v ?? null });
  const unanswered = SITE_TABS.flatMap((t) => t.questions.filter((q) => !isAnswered(site.answers?.[q.id])).map((q) => ({ tab: t.short, tabId: t.id, text: q.text })));

  return (
    <section>
      <h2 className="section-title">📊 Оценка на Риска за обекта (Общо и по Категории)</h2>
      <article className="qcard">
        <div className="risk-summary-banner">
          <div>
            <span className="eyebrow">Обобщен Индекс на Риска</span>
            <div className="risk-big-num" style={{ color: rm.color }}>{st.riskPct}%</div>
            <span className={`risk-tag ${rm.cls}`}>{rm.label}</span>
          </div>
          <div className="risk-kpi-col">
            <div><b>{st.problems}</b><span>🔴 Критични пробойни</span></div>
            <div><b>{st.warnings}</b><span>🟡 Частични пропуски</span></div>
            <div><b>{st.pct}%</b><span>Попълнен чеклист</span></div>
          </div>
        </div>

        <span className="field-label" style={{ marginTop: 14 }}>Риск по категории (%):</span>
        <div className="cat-risk-list">
          {st.categories.map((c) => {
            const isAllNa = c.evaluatedCount === 0 && c.naCount > 0;
            const crm = riskMeta(c.riskPct);
            return (
              <button key={c.id} type="button" className="cat-risk-row" onClick={() => pick(c.id)}>
                <div className="cat-risk-top">
                  <span>{c.icon} <b>{c.short}</b></span>
                  <span>
                    {isAllNa ? (
                      <b className="muted">⚪ Неприложимо (Не се оценява)</b>
                    ) : (
                      <>
                        {c.problems > 0 && <b className="text-red" style={{ marginRight: 8 }}>🔴 {c.problems}</b>}
                        <b style={{ color: crm.color }}>{c.riskPct}% риск</b>
                      </>
                    )}
                  </span>
                </div>
                {!isAllNa && <RiskBar pct={c.riskPct} />}
              </button>
            );
          })}
        </div>
      </article>

      {st.issues.length > 0 && (
        <article className="qcard qcard-problem">
          <span className="field-label">🔴 Установени пробойни и високи рискове ({st.issues.length}):</span>
          <div className="mini-unanswered">
            {st.issues.map((iss, idx) => (
              <button key={idx} type="button" className="mini-row issue-row" onClick={() => pick(iss.tabId)}>
                <div>
                  <div><b>{iss.tabShort}:</b> {iss.title}</div>
                  <small className="text-red">{iss.statusLabel}{iss.details.length ? ` · ${iss.details.join(' · ')}` : ''}</small>
                  {iss.note && <div className="muted small">💬 {iss.note}</div>}
                </div>
                <span className="badge-red">{iss.risk}%</span>
              </button>
            ))}
          </div>
        </article>
      )}

      <h2 className="section-title">🎯 Обобщение на Контролинга за този обект</h2>
      <article className="qcard">
        <Field multiline label="Общо впечатление при влизане" placeholder="🎙️ Обща оценка на реда, дисциплината и контрола на обекта…"
          value={sum.generalImpression} onCommit={(v) => patch('generalImpression', v)} />
        <span className="field-label">Къде са най-големите течове и хаос на този обект (Топ 3):</span>
        <Field label="1." placeholder="🎙️ Проблем / теч №1…" value={sum.leak1} onCommit={(v) => patch('leak1', v)} />
        <Field label="2." placeholder="🎙️ Проблем / теч №2…" value={sum.leak2} onCommit={(v) => patch('leak2', v)} />
        <Field label="3." placeholder="🎙️ Проблем / теч №3…" value={sum.leak3} onCommit={(v) => patch('leak3', v)} />
      </article>

      <h2 className="section-title">📡 Нужда от оборудване за Етап 1</h2>
      <article className="qcard">
        <div className="extra-row">
          <Field label="Брой таблети" inputMode="numeric" placeholder="напр. 1" value={sum.tabletsCount} onCommit={(v) => patch('tabletsCount', v)} />
          <Field label="Брой нови ANPR / обзорни камери" inputMode="numeric" placeholder="напр. 2" value={sum.camerasCount} onCommit={(v) => patch('camerasCount', v)} />
        </div>
        <span className="field-label">Нужда от интернет рутер</span>
        <Segmented value={sum.needsRouter} onChange={(v) => patch('needsRouter', v)}
          options={[{ v: 'yes', label: 'Да', cls: 'st-partial' }, { v: 'no', label: 'Не', cls: 'st-yes' }]} />
        <Field multiline label="Допълнителни бележки по оборудването" placeholder="🎙️ Специфики за монтаж, окабеляване, SIM карти…"
          value={sum.notes} onCommit={(v) => patch('notes', v)} />
      </article>

      {unanswered.length > 0 && (
        <article className="qcard">
          <span className="field-label">Непопълнени въпроси в чеклиста ({unanswered.length}):</span>
          <div className="mini-unanswered">
            {unanswered.slice(0, 8).map((u, i) => (
              <button key={i} type="button" className="mini-row" onClick={() => pick(u.tabId)}>
                <span><b>{u.tab}:</b> {u.text}</span><span>→</span>
              </button>
            ))}
          </div>
        </article>
      )}
      <TabNav tab="summary" pick={pick} />
    </section>
  );
}
