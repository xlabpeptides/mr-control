'use client';
import { useState } from 'react';
import { OFFICE_DEPTS, OFFICE_FILES } from '@/lib/questions';
import { updateOffice, useOffice } from '@/lib/store';
import { officeStats, riskMeta } from '@/lib/report';
import { Field, StatusButtons } from './ui';

export function OfficeView({ uid }: { uid: string }) {
  const office = useOffice(uid);
  const [open, setOpen] = useState<string | null>('petar');
  const patch = (qid: string, k: string, v: unknown) => updateOffice(uid, { answers: { [qid]: { [k]: v ?? null } } });
  const filesDone = OFFICE_FILES.filter((f) => office.files[f.id]?.done).length;
  const ost = officeStats(office);

  return (
    <div className="view">
      <section className="hero">
        <div>
          <p className="eyebrow">Централен офис по отдели</p>
          <h1 className="h1">Въпросник</h1>
        </div>
        <div className="hero-stats">
          <div className={ost.riskPct >= 50 ? 'red' : ''}><b>{ost.riskPct}%</b><span>общ риск</span></div>
          <div className="red"><b>{ost.problems}</b><span>🔴 пробойни</span></div>
        </div>
      </section>

      {OFFICE_DEPTS.map((d) => {
        const ds = ost.depts.find((x) => x.id === d.id)!;
        const rm = riskMeta(ds.riskPct);
        const isOpen = open === d.id;
        return (
          <div key={d.id} className={`acc ${isOpen ? 'open' : ''}`}>
            <button className="acc-head" onClick={() => setOpen(isOpen ? null : d.id)}>
              <span className="acc-icon">{d.icon}</span>
              <span className="acc-title">{d.title}</span>
              {ds.evaluatedCount > 0 && <span className={`risk-tag ${rm.cls}`}>{ds.riskPct}% риск</span>}
              <small className={ds.done === ds.total ? 'done' : ''}>{ds.done}/{ds.total}</small>
              <span className="chev">{isOpen ? '▴' : '▾'}</span>
            </button>
            {isOpen && (
              <div className="acc-body">
                {d.questions.map((q, i) => {
                  const a = office.answers[q.id] ?? {};
                  return (
                    <article key={q.id} className={`qcard ${a.status ? `qcard-${a.status}` : ''}`}>
                      <div className="qhead"><span className="qnum">{i + 1}</span><p className="qtext">{q.text}</p></div>
                      <StatusButtons value={a.status} labels={q.buttons} onChange={(s) => patch(q.id, 'status', s)} />
                      <Field multiline placeholder="🎙️ Отговор / записки…" value={a.answer} onCommit={(v) => patch(q.id, 'answer', v)} />
                      <Field placeholder="👤 Отговорник (име)" value={a.owner} onCommit={(v) => patch(q.id, 'owner', v)} />
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      <div className={`acc ${open === 'files' ? 'open' : ''}`}>
        <button className="acc-head" onClick={() => setOpen(open === 'files' ? null : 'files')}>
          <span className="acc-icon">🗂️</span>
          <span className="acc-title">Раздел 6: Файлове и достъпи за събиране през Първата седмица</span>
          <small className={filesDone === OFFICE_FILES.length ? 'done' : ''}>{filesDone}/{OFFICE_FILES.length}</small>
          <span className="chev">{open === 'files' ? '▴' : '▾'}</span>
        </button>
        {open === 'files' && (
          <div className="acc-body">
            {OFFICE_FILES.map((f) => {
              const v = office.files[f.id];
              return (
                <button key={f.id} className={`check-row ${v?.done ? 'on' : ''}`}
                  onClick={() => updateOffice(uid, { files: { [f.id]: v?.done ? { done: false, date: undefined } : { done: true, date: new Date().toLocaleDateString('bg-BG') } } })}>
                  <span className="checkbox">{v?.done ? '✓' : ''}</span>
                  <span className="check-text">{f.text}{v?.done && v.date && <small>Взето на {v.date}</small>}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
