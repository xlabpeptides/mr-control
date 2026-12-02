'use client';
import { useRef, useState } from 'react';
import type { OfficeData, Photo, Site } from '@/lib/types';
import { OFFICE_DEPTS, OFFICE_FILES, SITE_TABS, STATUS_META, WAREHOUSE_EQUIP_LABELS } from '@/lib/questions';
import { useOffice, usePhotos } from '@/lib/store';
import { evalQuestion, officeStats, riskMeta, siteStats } from '@/lib/report';

const ATT = { ally: 'Съюзник 🟢', neutral: 'Неутрален 🟡', resist: 'Съпротива 🔴' };
const YHN: Record<string, string> = { yes: 'Да, свободно', hard: 'Трудно', no: 'Не' };

function shortQuestionTopic(text: string): string {
  const idx = text.indexOf(':');
  if (idx > 0 && idx < 65) return text.slice(0, idx);
  return text.length > 65 ? text.slice(0, 62) + '…' : text;
}

function SiteReport({ site, photos }: { site: Site; photos: Photo[] }) {
  const st = siteStats(site);
  const rm = riskMeta(st.riskPct);
  const k = site.storekeeper ?? {};
  const eq = (k.equipment ?? []).map((e) => WAREHOUSE_EQUIP_LABELS.find((x) => x.key === e)?.label ?? e).join(', ');
  const sum = site.summary ?? {};

  return (
    <section className="r-site">
      {/* Site Banner Header */}
      <div className="r-site-banner">
        <div className="r-site-banner-left">
          <span className="r-site-kicker">{site.type.toUpperCase()} · ЕТАП: {site.stage.toUpperCase()}</span>
          <h2>{site.name}</h2>
          <div className="r-meta">
            {site.visitDate && <span>📅 Оглед: <b>{site.visitDate}</b></span>}
            {site.floors && <span>🏢 Етажи: <b>{site.floors}</b></span>}
            {site.rzp && <span>📐 РЗП: <b>{site.rzp} м²</b></span>}
            {site.address && <span>📍 {site.address}</span>}
            {site.lat && <span>🌐 GPS: {site.lat}, {site.lng}</span>}
          </div>
        </div>
        <div className="r-site-banner-right">
          <div className="r-score-box" style={{ borderColor: rm.color }}>
            <span className="r-score-label">ОБЩ РИСК</span>
            <strong className="r-score-val" style={{ color: rm.color }}>{st.riskPct}%</strong>
            <span className="r-score-sub" style={{ color: rm.color }}>{rm.short} риск</span>
          </div>
          <div className="r-score-mini">
            <div><b>{st.problems}</b><span>🔴 Пробойни</span></div>
            <div><b>{st.warnings}</b><span>🟡 Пропуски</span></div>
            <div><b>{st.pct}%</b><span>Попълнено</span></div>
          </div>
        </div>
      </div>

      {/* Two-Column Executive Overview: Passport & People + Risk by Category */}
      <div className="r-exec-grid">
        <div className="r-card">
          <h3 className="r-card-title">👷 Паспорт на обекта и Ключови лица</h3>
          <table className="r-table r-table-compact">
            <tbody>
              {sum.generalImpression && (
                <tr>
                  <td className="r-q">Общо впечатление</td>
                  <td><b>{sum.generalImpression}</b></td>
                </tr>
              )}
              {(site.techLeads ?? []).map((l) => (
                <tr key={l.id} className={l.attitude === 'resist' ? 'r-row-problem' : ''}>
                  <td className="r-q">Техн. ръководител</td>
                  <td>
                    <b>{l.name || '—'}</b> {l.phone && `(${l.phone})`} · Грамотност: {'★'.repeat(l.techSkill || 0)}{'☆'.repeat(5 - (l.techSkill || 0))} ·{' '}
                    <b>{l.attitude ? ATT[l.attitude] : '—'}</b>
                    {l.notes && <div className="r-note">{l.notes}</div>}
                  </td>
                </tr>
              ))}
              {(k.name || eq || k.rating) && (
                <tr className={k.smartphone === 'no' ? 'r-row-problem' : ''}>
                  <td className="r-q">Склададжия и техника</td>
                  <td>
                    <b>{k.name || '—'}</b> {k.phone && `(${k.phone})`}
                    {k.rating ? <> · Оценка: {'★'.repeat(k.rating)}{'☆'.repeat(5 - k.rating)}</> : null}
                    {' '}· Смартфон: <b>{YHN[k.smartphone ?? ''] ?? '—'}</b>
                    {' '}· Компютър: <b>{k.computer === 'yes' ? 'Да' : k.computer === 'no' ? 'Не' : '—'}</b>
                    {eq && <div>Налична техника: <b>{eq}</b></div>}
                    <div>Пилотен обект: <b>{k.pilot === 'yes' ? 'Да ⭐' : k.pilot === 'no' ? 'Не' : '—'}</b></div>
                    {k.notes && <div className="r-note">{k.notes}</div>}
                  </td>
                </tr>
              )}
              {(site.others ?? []).map((o) => (
                <tr key={o.id}>
                  <td className="r-q">{o.role || 'Лице'}</td>
                  <td><b>{o.name}</b> {o.phone}{o.notes && <div className="r-note">{o.notes}</div>}</td>
                </tr>
              ))}
              {(sum.tabletsCount || sum.camerasCount || sum.needsRouter || sum.leak1 || sum.leak2 || sum.leak3) && (
                <tr>
                  <td className="r-q">Етап 1 / Течове</td>
                  <td>
                    <div>
                      Нужно оборудване: Таблети: <b>{sum.tabletsCount || '0'}</b> · Камери: <b>{sum.camerasCount || '0'}</b> · Рутер:{' '}
                      <b>{sum.needsRouter === 'yes' ? 'Да' : sum.needsRouter === 'no' ? 'Не' : '—'}</b>
                    </div>
                    {sum.leak1 && <div>• Теч 1: {sum.leak1}</div>}
                    {sum.leak2 && <div>• Теч 2: {sum.leak2}</div>}
                    {sum.leak3 && <div>• Теч 3: {sum.leak3}</div>}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="r-card">
          <h3 className="r-card-title">📊 Оценка на Риска по Категории (%)</h3>
          <table className="r-table r-table-compact">
            <thead>
              <tr>
                <th>Категория</th>
                <th>Риск %</th>
                <th>🔴</th>
              </tr>
            </thead>
            <tbody>
              {st.categories
                .filter((c) => !(c.evaluatedCount === 0 && c.naCount > 0))
                .map((c) => {
                  const crm = riskMeta(c.riskPct);
                  const activeDone = Math.max(0, c.done - c.naCount);
                  const activeTotal = Math.max(0, c.total - c.naCount);
                  return (
                    <tr key={c.id} className={c.riskPct >= 75 ? 'r-row-problem' : ''}>
                      <td>
                        <b>{c.icon} {c.short}</b>
                        <div className="r-cat-sub">{activeDone}/{activeTotal} проверени</div>
                      </td>
                      <td style={{ width: '44%' }}>
                        <div className="r-risk-bar-wrap">
                          <div className="r-bar"><i style={{ width: `${Math.max(4, c.riskPct)}%`, background: crm.color }} /></div>
                          <b style={{ color: crm.color }}>{c.riskPct}%</b>
                        </div>
                      </td>
                      <td className="r-red" style={{ textAlign: 'center', width: 38 }}>{c.problems || '0'}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Compact Executive Table of Detected Problems for this site */}
      {st.issues.length > 0 && (
        <div className="r-card r-card-danger">
          <h3 className="r-card-title r-title-danger">
            🔴 Резюме на установените критични пробойни и високи рискове ({st.issues.length})
          </h3>
          <table className="r-table r-table-compact">
            <thead>
              <tr>
                <th style={{ width: 28 }}>№</th>
                <th style={{ width: '22%' }}>Категория / Тема</th>
                <th>Констатирана пробойна и детайли на място</th>
                <th style={{ width: 68, textAlign: 'center' }}>Риск</th>
              </tr>
            </thead>
            <tbody>
              {st.issues.map((iss, idx) => (
                <tr key={idx}>
                  <td style={{ textAlign: 'center', fontWeight: 700 }}>{idx + 1}</td>
                  <td>
                    <b>{iss.tabShort}</b>
                    <div className="r-cat-sub">{shortQuestionTopic(iss.title)}</div>
                  </td>
                  <td>
                    <span className="r-badge st-problem">{iss.statusLabel}</span>
                    {iss.details.length > 0 && <span className="r-extra"><b>{iss.details.join(' · ')}</b></span>}
                    {iss.note && <div className="r-note">💬 {iss.note}</div>}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <b className="r-red">{iss.risk}%</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Detailed Audit Tables by Category (Questions marked N/A are excluded from PDF) */}
      {SITE_TABS.map((t) => {
        const visibleQuestions = t.questions.filter((q) => site.answers?.[q.id]?.status !== 'na');
        if (visibleQuestions.length === 0) return null;
        const ts = st.categories.find((c) => c.id === t.id);
        const trm = riskMeta(ts?.riskPct ?? 0);
        return (
          <div key={t.id} className="r-block">
            <div className="r-section-bar">
              <h3>{t.icon} {t.title}</h3>
              <span className="r-section-pill" style={{ background: trm.color }}>
                Риск: {ts?.riskPct ?? 0}% ({ts?.problems ?? 0} пробойни)
              </span>
            </div>
            <table className="r-table">
              <thead>
                <tr>
                  <th style={{ width: '44%' }}>Въпрос / Критерий за проверка</th>
                  <th>Оценка на контрола, състояние на място и бележки</th>
                </tr>
              </thead>
              <tbody>
                {visibleQuestions.map((q, i) => {
                  const a = site.answers?.[q.id] ?? {};
                  const ev = evalQuestion(q, a);
                  const ph = photos.filter((p) => p.qid === q.id);
                  const badgeCls = ev.isProblem ? 'st-problem' : ev.isWarning ? 'st-partial' : ev.risk === 0 ? 'st-yes' : 'r-empty';
                  return (
                    <tr key={q.id} className={ev.isProblem ? 'r-row-problem' : ''}>
                      <td className="r-q"><b>{i + 1}.</b> {q.text}</td>
                      <td>
                        <span className={`r-badge ${badgeCls}`}>
                          {ev.statusLabel}{ev.risk !== null ? ` (${ev.risk}% риск)` : ''}
                        </span>
                        {ev.details.map((d, di) => (
                          <span key={di} className="r-extra"><b>{d}</b></span>
                        ))}
                        {a.note && <div className="r-note">💬 {a.note}</div>}
                        {ph.length > 0 && (
                          <div className="r-photos">
                            {ph.map((p) => (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img key={p.id} src={p.data} alt="" />
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}

function OfficeReport({ office }: { office: OfficeData }) {
  const ost = officeStats(office);
  return (
    <section className="r-site">
      <div className="r-site-banner">
        <div className="r-site-banner-left">
          <span className="r-site-kicker">ЦЕНТРАЛЕН ОФИС · ОДИТ ПО ОТДЕЛИ</span>
          <h2>🏢 Въпросник за Централен офис</h2>
        </div>
        <div className="r-site-banner-right">
          <div className="r-score-box" style={{ borderColor: riskMeta(ost.riskPct).color }}>
            <span className="r-score-label">ОБЩ РИСК ОФИС</span>
            <strong className="r-score-val" style={{ color: riskMeta(ost.riskPct).color }}>{ost.riskPct}%</strong>
          </div>
        </div>
      </div>

      {OFFICE_DEPTS.map((d) => {
        const visibleQuestions = d.questions.filter((q) => office.answers[q.id]?.status !== 'na');
        if (visibleQuestions.length === 0) return null;
        const ds = ost.depts.find((x) => x.id === d.id);
        const drm = riskMeta(ds?.riskPct ?? 0);
        return (
          <div key={d.id} className="r-block">
            <div className="r-section-bar">
              <h3>{d.icon} {d.title}</h3>
              <span className="r-section-pill" style={{ background: drm.color }}>Риск: {ds?.riskPct ?? 0}%</span>
            </div>
            <table className="r-table">
              <tbody>
                {visibleQuestions.map((q, i) => {
                  const a = office.answers[q.id] ?? {};
                  const stMeta = a.status ? STATUS_META[a.status] : null;
                  return (
                    <tr key={q.id} className={a.status === 'problem' || a.status === 'no' ? 'r-row-problem' : ''}>
                      <td className="r-q"><b>{i + 1}.</b> {q.text}</td>
                      <td>
                        {stMeta ? <span className={`r-badge ${stMeta.cls}`}>{stMeta.label} ({stMeta.risk}% риск)</span> : <span className="r-badge r-empty">—</span>}
                        {a.owner && <span className="r-extra">👤 <b>{a.owner}</b></span>}
                        {a.answer && <div className="r-note">{a.answer}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
      <div className="r-block">
        <div className="r-section-bar">
          <h3>🗂️ Раздел 6: Файлове и достъпи за събиране през Първата седмица</h3>
        </div>
        <table className="r-table">
          <tbody>
            {OFFICE_FILES.map((f) => {
              const v = office.files[f.id];
              return (
                <tr key={f.id}>
                  <td className="r-q">{v?.done ? '☑' : '☐'} {f.text}</td>
                  <td><b>{v?.done ? `Взето на ${v.date ?? ''}` : 'Предстои'}</b></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Find a clean horizontal cut line near targetY so we don't slice right through text or table borders */
function findCleanBreakY(ctx: CanvasRenderingContext2D, width: number, targetY: number, minY: number): number {
  const searchRange = Math.min(260, targetY - minY);
  if (searchRange <= 20) return targetY;
  const img = ctx.getImageData(0, targetY - searchRange, width, searchRange).data;

  for (let offset = 0; offset < searchRange; offset++) {
    const row = searchRange - 1 - offset;
    let nonWhite = 0;
    // Sample every 4th pixel across the row
    for (let x = 16; x < width - 16; x += 4) {
      const idx = (row * width + x) * 4;
      const r = img[idx], g = img[idx + 1], b = img[idx + 2];
      if (r < 242 || g < 242 || b < 242) {
        nonWhite++;
        if (nonWhite > 3) break;
      }
    }
    if (nonWhite <= 3) {
      return targetY - offset;
    }
  }
  return targetY;
}

export function ReportView({ uid, target, sites }: { uid: string; target: string; sites: Site[] | null }) {
  const all = target === 'all';
  const photos = usePhotos(uid, all ? undefined : target);
  const office = useOffice(uid);
  const printRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);

  const list = (sites ?? []).filter((s) => all || s.id === target);
  const allStats = list.map((s) => ({ site: s, st: siteStats(s) }));
  const allIssues = allStats.flatMap((x) => x.st.issues);
  const startedStats = allStats.filter((x) => x.st.done > 0);
  const avgRisk = startedStats.length
    ? Math.round(startedStats.reduce((a, x) => a + x.st.riskPct, 0) / startedStats.length)
    : 0;
  const avgRm = riskMeta(avgRisk);

  const savePdfFile = async () => {
    if (!printRef.current || downloading) return;
    setDownloading(true);
    try {
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
        import('html2canvas'),
        import('jspdf'),
      ]);
      const el = printRef.current;
      const canvas = await html2canvas(el, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        windowWidth: 960,
      });

      const fullCtx = canvas.getContext('2d')!;
      const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const usableW = pageW - margin * 2;
      const usableH = pageH - margin * 2;

      const pxPerMm = canvas.width / usableW;
      const maxPageHeightPx = Math.floor(usableH * pxPerMm);
      let yOffsetPx = 0;
      let pageIndex = 0;

      while (yOffsetPx < canvas.height) {
        const remaining = canvas.height - yOffsetPx;
        let nextY = yOffsetPx + maxPageHeightPx;
        if (remaining > maxPageHeightPx) {
          nextY = findCleanBreakY(fullCtx, canvas.width, nextY, yOffsetPx + Math.floor(maxPageHeightPx * 0.65));
        } else {
          nextY = canvas.height;
        }
        const sliceHeightPx = Math.max(40, nextY - yOffsetPx);

        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = canvas.width;
        pageCanvas.height = sliceHeightPx;
        const ctx = pageCanvas.getContext('2d')!;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
        ctx.drawImage(canvas, 0, yOffsetPx, canvas.width, sliceHeightPx, 0, 0, canvas.width, sliceHeightPx);

        const imgData = pageCanvas.toDataURL('image/jpeg', 0.9);
        const sliceHmm = sliceHeightPx / pxPerMm;
        if (pageIndex > 0) pdf.addPage();
        pdf.addImage(imgData, 'JPEG', margin, margin, usableW, sliceHmm);

        yOffsetPx = nextY;
        pageIndex++;
      }

      const stamp = new Date().toISOString().slice(0, 10);
      const rawName = all ? 'artex-doklad-vsichki' : `artex-${list[0]?.name || 'obekt'}`;
      const filename = `${rawName.replace(/\s+/g, '-')}-${stamp}.pdf`;
      const blob = pdf.output('blob');
      const file = new File([blob], filename, { type: 'application/pdf' });

      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      if (isMobile && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: filename });
          return;
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') return;
        }
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      alert('Грешка при генериране на PDF: ' + e);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="report">
      <div className="r-toolbar no-print">
        <button type="button" className="btn" onClick={() => { if (history.length > 1) history.back(); else location.hash = '#/'; }}>
          ← Назад
        </button>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={() => window.print()}>
            🖨️ Печат
          </button>
          <button type="button" className="btn btn-primary" onClick={savePdfFile} disabled={downloading}>
            {downloading ? '⏳ Генериране на PDF…' : '⬇️ Свали PDF файл'}
          </button>
        </div>
      </div>

      <div ref={printRef} className="r-printable">
        {/* Corporate Executive Header with Official ARTEKS ENGINEERING Logo */}
        <header className="r-exec-header">
          <div className="r-exec-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="r-artex-logo" />
            <div className="r-exec-titles">
              <span className="r-brand">ОПЕРАТИВЕН КОНТРОЛИНГ И ТЕРЕНЕН ОДИТ</span>
              <h1>{all ? 'Обобщен Одитен Доклад – Обекти и Офис' : `Одитен Доклад: ${list[0]?.name ?? ''}`}</h1>
              <p>Генериран на: <b>{new Date().toLocaleString('bg-BG')}</b> · Одитор: <b>Евгени Гелов</b></p>
            </div>
          </div>
          <div className="r-exec-badge" style={{ borderColor: avgRm.color }}>
            <span>ИНДЕКС НА РИСКА</span>
            <strong style={{ color: avgRm.color }}>{avgRisk}%</strong>
            <small style={{ color: avgRm.color }}>{avgRm.short} риск · 🔴 {allIssues.length} пробойни</small>
          </div>
        </header>

        {/* Multi-site comparison table only when exporting ALL sites */}
        {all && allStats.length > 1 && (
          <div className="r-card" style={{ marginBottom: 14 }}>
            <h3 className="r-card-title">🏗️ Обобщена таблица на одитираните обекти и складове</h3>
            <table className="r-table r-summary">
              <thead>
                <tr><th>Обект / Локация</th><th>Тип / Етап</th><th>Попълнено</th><th>Общ Риск %</th><th>🔴 Пробойни</th></tr>
              </thead>
              <tbody>
                {allStats.map(({ site: s, st }) => {
                  const rm = riskMeta(st.riskPct);
                  return (
                    <tr key={s.id}>
                      <td><b>{s.name}</b></td>
                      <td>{s.type === 'Централен склад' ? s.type : s.stage}</td>
                      <td><div className="r-bar"><i style={{ width: `${st.pct}%` }} /></div><b>{st.pct}%</b></td>
                      <td><b style={{ color: rm.color }}>{st.riskPct}% ({rm.short})</b></td>
                      <td className="r-red">{st.problems || '0'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {list.map((s) => <SiteReport key={s.id} site={s} photos={photos.filter((p) => p.siteId === s.id)} />)}
        {all && <OfficeReport office={office} />}
      </div>
    </div>
  );
}
