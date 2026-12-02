'use client';
import { useRef, useState } from 'react';
import type { Site } from '@/lib/types';
import { importAll, useAllRegisters, useOffice } from '@/lib/store';
import { download, fullText, riskMeta, siteStats } from '@/lib/report';

export function ExportView({ uid, sites }: { uid: string; sites: Site[] | null }) {
  const office = useOffice(uid);
  const regs = useAllRegisters(uid);
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const list = sites ?? [];
  const stamp = new Date().toISOString().slice(0, 10);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };

  const copy = async () => {
    const t = fullText(list, office);
    try { await navigator.clipboard.writeText(t); flash('Докладът е копиран ✓'); }
    catch { download(`artex-doklad-${stamp}.txt`, t, 'text/plain'); }
  };
  const share = async () => {
    const t = fullText(list, office);
    if (navigator.share) { try { await navigator.share({ title: 'Артекс доклад', text: t }); } catch { /* cancelled */ } }
    else copy();
  };
  const doImport = async (f?: File) => {
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!confirm(`Импорт на ${data.sites?.length ?? 0} обекта? Обекти със същото ID ще бъдат презаписани.`)) return;
      await importAll(uid, data);
      flash('Импортът е готов ✓');
    } catch (e) { alert('Невалиден файл: ' + e); }
  };

  return (
    <div className="view">
      <section className="hero"><div><p className="eyebrow">Данни и доклади</p><h1 className="h1">Експорт и PDF Доклади</h1></div></section>

      <h2 className="section-title">📄 PDF доклад (сваляне на файл)</h2>
      <a className="big-action" href="#/report/all">
        <span>📚</span><div><b>Всички обекти + Въпросник Офис (Общ PDF)</b><small>Обобщение на рисковете, всички отговори и снимки</small></div>
      </a>
      <div className="site-mini-list">
        {list.map((s) => {
          const st = siteStats(s);
          const rm = riskMeta(st.riskPct);
          return (
            <a key={s.id} href={`#/report/${s.id}`} className="mini-row">
              <span>{s.name}</span>
              {st.problems > 0 && <span className="badge-red">🔴 {st.problems}</span>}
              <span className={`risk-tag ${rm.cls}`}>Риск {st.riskPct}%</span>
              <small>Попълнено {st.pct}%</small>
              <span>📄 PDF</span>
            </a>
          );
        })}
      </div>

      <h2 className="section-title">📋 Текст / JSON</h2>
      <div className="action-grid">
        <button className="big-action" onClick={copy}><span>📋</span><div><b>Копирай доклад</b><small>Пълен текст за анализ</small></div></button>
        <button className="big-action" onClick={share}><span>📤</span><div><b>Сподели</b><small>Viber, имейл…</small></div></button>
        <button className="big-action" onClick={() => download(`artex-doklad-${stamp}.txt`, fullText(list, office), 'text/plain;charset=utf-8')}><span>📝</span><div><b>Свали .txt</b><small>Текстов файл</small></div></button>
        <button className="big-action" onClick={() => download(`artex-backup-${stamp}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), sites: list, office, registers: { suppliers: regs.suppliers, invoices: regs.invoices, machines: regs.machines, subcontractors: regs.subcontractors } }, null, 2), 'application/json')}><span>💾</span><div><b>Свали JSON</b><small>Пълен архив (Обекти + Офис + 4 Регистъра)</small></div></button>
        <button className="big-action" onClick={() => fileRef.current?.click()}><span>📥</span><div><b>Импорт JSON</b><small>Възстанови от архив</small></div></button>
      </div>
      <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
      {msg && <div className="toast">{msg}</div>}
    </div>
  );
}
