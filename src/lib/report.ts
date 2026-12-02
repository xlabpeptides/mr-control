import type { Answer, OfficeData, Site } from './types';
import {
  ALL_SITE_QUESTIONS,
  OFFICE_DEPTS,
  OFFICE_FILES,
  PEOPLE_TAB,
  SITE_TABS,
  STATUS_META,
  WAREHOUSE_EQUIP_LABELS,
  type Question,
} from './questions';

export function isAnswered(a?: Answer): boolean {
  if (!a) return false;
  if (a.status || a.choice || a.note?.trim()) return true;
  if (a.sub && Object.values(a.sub).some(Boolean)) return true;
  if (a.extra && Object.values(a.extra).some((v) => v?.trim())) return true;
  return false;
}

export function riskMeta(riskPct: number) {
  if (riskPct >= 75) return { label: 'Критичен риск 🔴', short: 'Критичен', cls: 'risk-crit', color: '#ff4d4f' };
  if (riskPct >= 50) return { label: 'Висок риск 🟠', short: 'Висок', cls: 'risk-high', color: '#ff8a1f' };
  if (riskPct >= 25) return { label: 'Умерен риск 🟡', short: 'Умерен', cls: 'risk-med', color: '#f59e0b' };
  return { label: 'Нисък риск 🟢', short: 'Нисък', cls: 'risk-low', color: '#22c55e' };
}

export interface QuestionEval {
  answered: boolean;
  isNa?: boolean;
  risk: number | null;
  isProblem: boolean;
  isWarning: boolean;
  statusLabel: string;
  details: string[];
}

export function evalQuestion(q: Question, a?: Answer): QuestionEval {
  const answered = isAnswered(a);
  if (!a || !answered) {
    return { answered: false, isNa: false, risk: null, isProblem: false, isWarning: false, statusLabel: 'Непопълнено', details: [] };
  }
  if (a.status === 'na') {
    return {
      answered: true,
      isNa: true,
      risk: null,
      isProblem: false,
      isWarning: false,
      statusLabel: '⚪ N/A – Неприложимо',
      details: [],
    };
  }
  const scores: number[] = [];
  const details: string[] = [];

  if (a.status) {
    scores.push(STATUS_META[a.status].risk);
  }
  if (a.choice) {
    const found = q.choices?.find((c) => c.label === a.choice);
    if (found) scores.push(found.risk);
    else if (a.choice.includes('🔴')) scores.push(100);
    details.push(`Състояние: ${a.choice}`);
  }
  if (q.subChoices && a.sub) {
    for (const sc of q.subChoices) {
      const val = a.sub[sc.key];
      if (val) {
        const opt = sc.options.find((o) => o.label === val);
        if (opt) scores.push(opt.risk);
        details.push(`${sc.label}: ${val}`);
      }
    }
  }
  if (q.extra && a.extra) {
    for (const e of q.extra) {
      if (a.extra[e.key]?.trim()) details.push(`${e.label}: ${a.extra[e.key]}`);
    }
  }

  const risk = scores.length > 0 ? Math.max(...scores) : null;
  const isProblem = risk !== null && risk >= 75;
  const isWarning = risk !== null && risk >= 40 && risk < 75;

  let statusLabel = 'Бележка';
  if (a.status) {
    statusLabel = q.buttons?.[a.status] ?? STATUS_META[a.status].label;
  } else if (risk !== null) {
    statusLabel = risk >= 75 ? '🔴 Висок риск' : risk >= 40 ? '🟡 Частичен риск' : '🟢 Без риск';
  }

  return { answered, isNa: false, risk, isProblem, isWarning, statusLabel, details };
}

export interface SiteIssue {
  siteId: string;
  siteName: string;
  tabId: string;
  tabShort: string;
  title: string;
  statusLabel: string;
  details: string[];
  note?: string;
  risk: number;
}

export interface CategoryStat {
  id: string;
  short: string;
  title: string;
  icon: string;
  done: number;
  total: number;
  naCount: number;
  riskPct: number;
  evaluatedCount: number;
  problems: number;
  warnings: number;
}

export function evalPeople(site: Site): { cat: CategoryStat; issues: SiteIssue[] } {
  const scores: number[] = [];
  const issues: SiteIssue[] = [];
  let done = 0;
  const total = 2;

  const leads = site.techLeads ?? [];
  if (leads.some((t) => t.name?.trim())) done++;
  for (const t of leads) {
    if (!t.name?.trim() && !t.attitude && !t.techSkill) continue;
    let r = 0;
    if (t.attitude === 'resist') r = 100;
    else if (t.attitude === 'neutral') r = 50;
    if (t.techSkill > 0 && t.techSkill <= 2) r = Math.max(r, 60);
    scores.push(r);
    if (r >= 75) {
      issues.push({
        siteId: site.id,
        siteName: site.name,
        tabId: 'people',
        tabShort: PEOPLE_TAB.short,
        title: `Технически ръководител: ${t.name || 'Без име'}`,
        statusLabel: '🔴 Очаквам съпротива',
        details: [`Грамотност: ${t.techSkill || 0}/5 ★`],
        note: t.notes,
        risk: r,
      });
    }
  }

  const sk = site.storekeeper ?? {};
  if (sk.name?.trim() || sk.smartphone || sk.rating) {
    done++;
    let r = 0;
    if (sk.smartphone === 'no') r = 100;
    else if (sk.smartphone === 'hard') r = 50;
    if (sk.rating && sk.rating <= 2) r = Math.max(r, 75);
    scores.push(r);
    if (r >= 75) {
      issues.push({
        siteId: site.id,
        siteName: site.name,
        tabId: 'people',
        tabShort: PEOPLE_TAB.short,
        title: `Склададжия: ${sk.name || 'Без име'}`,
        statusLabel: sk.smartphone === 'no' ? '🔴 Не работи със смартфон/таблет' : '🔴 Ниска оценка на склададжията',
        details: [`Оценка: ${sk.rating || 0}/5 ★`],
        note: sk.notes,
        risk: r,
      });
    }
  }

  const riskPct = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
  const problems = issues.length;
  const warnings = scores.filter((s) => s >= 40 && s < 75).length;

  return {
    cat: {
      id: 'people',
      short: PEOPLE_TAB.short,
      title: PEOPLE_TAB.title,
      icon: PEOPLE_TAB.icon,
      done,
      total,
      naCount: 0,
      riskPct,
      evaluatedCount: scores.length,
      problems,
      warnings,
    },
    issues,
  };
}

export function tabStats(site: Site, tabId: string): CategoryStat {
  if (tabId === 'people') return evalPeople(site).cat;
  const tab = SITE_TABS.find((t) => t.id === tabId);
  if (!tab) return { id: tabId, short: '', title: '', icon: '', done: 0, total: 0, naCount: 0, riskPct: 0, evaluatedCount: 0, problems: 0, warnings: 0 };
  let done = 0, naCount = 0, problems = 0, warnings = 0;
  const risks: number[] = [];
  tab.questions.forEach((q) => {
    const ev = evalQuestion(q, site.answers?.[q.id]);
    if (ev.answered) done++;
    if (ev.isNa) naCount++;
    if (ev.risk !== null) risks.push(ev.risk);
    if (ev.isProblem) problems++;
    else if (ev.isWarning) warnings++;
  });
  const riskPct = risks.length ? Math.round(risks.reduce((a, b) => a + b, 0) / risks.length) : 0;
  return {
    id: tab.id,
    short: tab.short,
    title: tab.title,
    icon: tab.icon,
    done,
    total: tab.questions.length,
    naCount,
    riskPct,
    evaluatedCount: risks.length,
    problems,
    warnings,
  };
}

export function siteStats(site: Site) {
  const peopleEval = evalPeople(site);
  const tabCats = SITE_TABS.map((t) => tabStats(site, t.id));
  const categories: CategoryStat[] = [peopleEval.cat, ...tabCats];

  const total = ALL_SITE_QUESTIONS.length + 2;
  const done = categories.reduce((s, c) => s + c.done, 0);
  const problems = categories.reduce((s, c) => s + c.problems, 0);
  const warnings = categories.reduce((s, c) => s + c.warnings, 0);

  // Collect all individual question risks for an accurate overall site risk %
  const allRisks: number[] = [];
  if (peopleEval.cat.evaluatedCount > 0) allRisks.push(peopleEval.cat.riskPct);

  const issues: SiteIssue[] = [...peopleEval.issues];

  for (const tab of SITE_TABS) {
    for (const q of tab.questions) {
      const a = site.answers?.[q.id];
      const ev = evalQuestion(q, a);
      if (ev.risk !== null) allRisks.push(ev.risk);
      if (ev.isProblem && ev.risk !== null) {
        issues.push({
          siteId: site.id,
          siteName: site.name,
          tabId: tab.id,
          tabShort: tab.short,
          title: q.text,
          statusLabel: ev.statusLabel,
          details: ev.details,
          note: a?.note,
          risk: ev.risk,
        });
      }
    }
  }

  const riskPct = allRisks.length ? Math.round(allRisks.reduce((a, b) => a + b, 0) / allRisks.length) : 0;
  const pct = Math.min(100, Math.round((done / total) * 100));

  return { done, total, pct, problems, warnings, riskPct, categories, issues };
}

export function officeStats(office: OfficeData) {
  const depts = OFFICE_DEPTS.map((d) => {
    let done = 0, naCount = 0, problems = 0;
    const risks: number[] = [];
    for (const q of d.questions) {
      const a = office.answers[q.id];
      if (a?.status || a?.answer?.trim()) done++;
      if (a?.status === 'na') {
        naCount++;
      } else if (a?.status) {
        const r = STATUS_META[a.status].risk;
        risks.push(r);
        if (r >= 75) problems++;
      }
    }
    const riskPct = risks.length ? Math.round(risks.reduce((a, b) => a + b, 0) / risks.length) : 0;
    return { id: d.id, short: d.short, title: d.title, icon: d.icon, done, total: d.questions.length, naCount, riskPct, problems, evaluatedCount: risks.length };
  });
  const active = depts.filter((d) => d.evaluatedCount > 0);
  const riskPct = active.length ? Math.round(active.reduce((s, d) => s + d.riskPct, 0) / active.length) : 0;
  const problems = depts.reduce((s, d) => s + d.problems, 0);
  return { depts, riskPct, problems };
}

const ATT = { ally: 'Съюзник 🟢', neutral: 'Неутрален 🟡', resist: 'Очаквам съпротива 🔴' };
const YHN = { yes: 'Да, свободно', hard: 'Трудно', no: 'Не' };

export function siteText(s: Site) {
  const st = siteStats(s);
  const rm = riskMeta(st.riskPct);
  const L: string[] = [];
  L.push(`══════ ${s.name} ══════`);
  L.push(`Тип: ${s.type} | Етап: ${s.stage} | Попълнено: ${st.pct}% | Общ Риск: ${st.riskPct}% (${rm.label}) | Пробойни 🔴: ${st.problems}`);
  if (s.visitDate) L.push(`Дата на оглед: ${s.visitDate}`);
  if (s.address) L.push(`Адрес: ${s.address}`);
  if (s.lat) L.push(`GPS: ${s.lat}, ${s.lng}`);
  if (s.floors || s.rzp) L.push(`Етажи: ${s.floors || '-'} | РЗП: ${s.rzp || '-'} кв.м`);
  if (s.summary?.generalImpression) L.push(`Общо впечатление: ${s.summary.generalImpression}`);

  L.push('', '— РИСК ПО КАТЕГОРИИ —');
  st.categories.forEach((c) => {
    L.push(`• ${c.icon} ${c.short}: ${c.riskPct}% риск (${c.problems} 🔴 пробойни, попълнено ${c.done}/${c.total})`);
  });

  L.push('', '— ХОРА И ПАСПОРТ —');
  s.techLeads?.forEach((t) =>
    L.push(`ТР: ${t.name} ${t.phone} | Грамотност: ${'★'.repeat(t.techSkill || 0)} | ${t.attitude ? ATT[t.attitude] : '-'}${t.notes ? `\n   ${t.notes}` : ''}`));
  const k = s.storekeeper || {};
  const eq = (k.equipment ?? []).map((e) => WAREHOUSE_EQUIP_LABELS.find((x) => x.key === e)?.label ?? e).join(', ');
  if (k.name || eq) {
    L.push(`Склададжия: ${k.name || '-'} ${k.phone || ''} | Оценка: ${'★'.repeat(k.rating || 0) || '-'} | Смартфон: ${k.smartphone ? YHN[k.smartphone] : '-'} | Компютър: ${k.computer === 'yes' ? 'Да' : k.computer === 'no' ? 'Не' : '-'} | Техника: ${eq || '-'} | Пилот: ${k.pilot === 'yes' ? 'Да ⭐' : k.pilot === 'no' ? 'Не' : '-'}${k.notes ? `\n   ${k.notes}` : ''}`);
  }
  s.others?.forEach((o) => L.push(`${o.role || 'Лице'}: ${o.name} ${o.phone || ''}${o.notes ? ` – ${o.notes}` : ''}`));

  for (const tab of SITE_TABS) {
    const visibleQs = tab.questions.filter((q) => s.answers?.[q.id]?.status !== 'na');
    if (visibleQs.length === 0) continue;
    const ts = st.categories.find((c) => c.id === tab.id);
    L.push('', `— ${tab.title.toUpperCase()} [Риск: ${ts?.riskPct ?? 0}%] —`);
    visibleQs.forEach((q, i) => {
      const a = s.answers?.[q.id] || {};
      const ev = evalQuestion(q, a);
      L.push(`${i + 1}. ${q.text}`);
      const parts: string[] = [ev.statusLabel];
      if (ev.risk !== null) parts.push(`Риск: ${ev.risk}%`);
      parts.push(...ev.details);
      L.push(`   → ${parts.join(' | ')}`);
      if (a.note) L.push(`   ${a.note}`);
    });
  }

  const sum = s.summary;
  if (sum && (sum.leak1 || sum.leak2 || sum.leak3 || sum.tabletsCount || sum.camerasCount || sum.needsRouter || sum.notes)) {
    L.push('', '— ОБОБЩЕНИЕ И ОБОРУДВАНЕ ЗА ЕТАП 1 —');
    if (sum.leak1) L.push(`Теч/хаос 1: ${sum.leak1}`);
    if (sum.leak2) L.push(`Теч/хаос 2: ${sum.leak2}`);
    if (sum.leak3) L.push(`Теч/хаос 3: ${sum.leak3}`);
    L.push(`Оборудване Етап 1: Таблети: ${sum.tabletsCount || '0'} | Камери: ${sum.camerasCount || '0'} | Рутер: ${sum.needsRouter === 'yes' ? 'Да' : sum.needsRouter === 'no' ? 'Не' : '-'}`);
    if (sum.notes) L.push(`Бележки: ${sum.notes}`);
  }
  return L.join('\n');
}

export function officeText(o: OfficeData) {
  const ost = officeStats(o);
  const L: string[] = [`══════ ВЪПРОСНИК ЗА ЦЕНТРАЛЕН ОФИС (Общ риск: ${ost.riskPct}%) ══════`];
  OFFICE_DEPTS.forEach((d) => {
    const visibleQs = d.questions.filter((q) => o.answers[q.id]?.status !== 'na');
    if (visibleQs.length === 0) return;
    const ds = ost.depts.find((x) => x.id === d.id);
    L.push('', `— ${d.title.toUpperCase()} [Риск: ${ds?.riskPct ?? 0}%] —`);
    visibleQs.forEach((q, i) => {
      const a = o.answers[q.id] || {};
      L.push(`${i + 1}. ${q.text}`);
      L.push(`   → ${a.status ? STATUS_META[a.status].label : '(без статус)'}${a.owner ? ` | Отговорник: ${a.owner}` : ''}`);
      if (a.answer) L.push(`   ${a.answer}`);
    });
  });
  L.push('', '— ЧЕКЛИСТ: ФАЙЛОВЕ И ДОСТЪПИ (СЕДМИЦА 1) —');
  OFFICE_FILES.forEach((f) => { const v = o.files[f.id]; L.push(`[${v?.done ? 'x' : ' '}] ${f.text}${v?.done && v.date ? ` (${v.date})` : ''}`); });
  return L.join('\n');
}

export function fullText(sites: Site[], office: OfficeData) {
  return [`АРТЕКС КОНТРОЛ – ОПЕРАТИВЕН КОНТРОЛИНГ | ${new Date().toLocaleString('bg-BG')}`, '', ...sites.map(siteText), '', officeText(office)].join('\n\n');
}

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function compressImage(file: File, max = 1400): Promise<string> {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file);
  });
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  let q = 0.72, out = c.toDataURL('image/jpeg', q);
  while (out.length > 700_000 && q > 0.3) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
  return out;
}
