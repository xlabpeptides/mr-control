'use client';
/**
 * Онлайн генератор на корпоративни PDF документи (АИ-ОКД-…)
 *
 * Подход:
 *  1. Документът се описва като структурирани данни (шаблон по категория + текстови раздели + таблица).
 *  2. Рендерира се като HTML „поток“ от блокове с фиксирана ширина на A4 (794px @96dpi).
 *  3. Блоковете се измерват и се разпределят по A4 страници (без рязане на редове през средата,
 *     заглавията се държат със следващия блок, а при пренасяне на таблица се повтаря шапката ѝ).
 *  4. Всяка страница се снима с html2canvas (кирилицата се рендерира от браузъра → без проблеми с шрифтове
 *     в jsPDF) и се добавя в jsPDF като отделна A4 страница с колонтитул „Стр. X от N“.
 *  5. PDF-ът се записва във Firestore (чрез съществуващия механизъм на части) заедно със структурираните
 *     данни (source: 'online', onlineData) → документът може да се редактира и генерира отново.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ControlledDocument,
  DocCategoryCode,
  OnlineDocData,
  OnlineDocRow,
  Site,
} from '@/lib/types';
import { nextDocumentCode, saveControlledDocument } from '@/lib/store';
import { siteStats } from '@/lib/report';

/* ============================== ШАБЛОНИ ПО КАТЕГОРИЯ ============================== */

interface SectionDef {
  key: string;
  label: string;
  placeholder: string;
  rows?: number;
}

interface TableDef {
  title: string;
  textLabel: string;
  textPlaceholder: string;
  amountLabel?: string;
  ownerLabel?: string;
  deadlineLabel?: string;
  statusLabel?: string;
  statusOptions?: string[];
}

interface DocTemplate {
  code: DocCategoryCode;
  short: string;
  icon: string;
  docLabel: string;
  titlePlaceholder: string;
  defaultConfidentiality: string;
  intro: SectionDef[];
  table: TableDef | null;
  outro: SectionDef[];
  auditImport?: boolean;
}

export const ONLINE_TEMPLATES: Record<DocCategoryCode, DocTemplate> = {
  СТ: {
    code: 'СТ',
    short: 'Стандарт',
    icon: '📘',
    docLabel: 'Вътрешен корпоративен стандарт',
    titlePlaceholder: 'напр. Стандарт за приемане на доставки на обект',
    defaultConfidentiality: 'Строго поверително',
    intro: [
      { key: 'purpose', label: 'Цел и обхват', placeholder: 'За какво служи стандартът и за кои звена/обекти се прилага…', rows: 4 },
      { key: 'basis', label: 'Основание и свързани документи', placeholder: 'напр. АИ-ОКД-СТ-01, договори, вътрешни правила…', rows: 3 },
    ],
    table: {
      title: 'Правила и контролни изисквания',
      textLabel: 'Изискване / Правило',
      textPlaceholder: 'напр. Всяка доставка се приема само срещу снимка на стоковата разписка…',
      ownerLabel: 'Отговорник',
      deadlineLabel: 'Срок / Честота',
    },
    outro: [
      { key: 'responsibility', label: 'Отговорности и контрол на изпълнението', placeholder: 'Кой контролира спазването и как се докладва…', rows: 3 },
      { key: 'effect', label: 'Влизане в сила', placeholder: 'напр. Стандартът влиза в сила от дата на утвърждаване…', rows: 2 },
    ],
  },
  ИН: {
    code: 'ИН',
    short: 'Инструкция',
    icon: '📋',
    docLabel: 'Работна инструкция',
    titlePlaceholder: 'напр. Инструкция за приемане на доставка на обект',
    defaultConfidentiality: 'Вътрешно ползване',
    intro: [
      {
        key: 'purpose',
        label: 'Цел и област на приложение',
        placeholder: 'Какво регламентира инструкцията и за кого е задължителна (длъжности, обекти, склад)…',
        rows: 3,
      },
      {
        key: 'resources',
        label: 'Необходими документи, инструменти и достъпи',
        placeholder: '- Стокова разписка / товарителница\n- Мобилно приложение „Артекс Контрол“\n- Достъп до ERP модул „Склад“',
        rows: 3,
      },
    ],
    table: {
      title: 'Последователност на действията (стъпка по стъпка)',
      textLabel: 'Действие / Стъпка',
      textPlaceholder: 'напр. Преди разтоварване снимай стоковата разписка и я качи в приложението…',
      ownerLabel: 'Изпълнител',
      deadlineLabel: 'Кога / Срок',
      statusLabel: 'Вид',
      statusOptions: ['Задължително', 'Контролна точка', 'Препоръчително'],
    },
    outro: [
      {
        key: 'forbidden',
        label: 'Забрани и чести грешки',
        placeholder: '- Забранено е приемане на стока без документ\n- …',
        rows: 3,
      },
      {
        key: 'records',
        label: 'Записи и доказателства за изпълнение',
        placeholder: 'Какво се снима/подписва/архивира и къде се съхранява…',
        rows: 2,
      },
      {
        key: 'escalation',
        label: 'Действия при отклонение (ескалация)',
        placeholder: 'Кого уведомява изпълнителят и в какъв срок, ако нещо не съответства…',
        rows: 2,
      },
    ],
  },
  ERP: {
    code: 'ERP',
    short: 'ERP Задание',
    icon: '🧩',
    docLabel: 'Техническо задание за ERP системата',
    titlePlaceholder: 'напр. Модул „Склад и доставки“ – функционални изисквания',
    defaultConfidentiality: 'Вътрешно ползване',
    intro: [
      { key: 'goal', label: 'Цел на заданието', placeholder: 'Какъв бизнес проблем решава модулът…', rows: 3 },
      { key: 'asis', label: 'Текущо състояние (сегашна практика) и проблеми', placeholder: 'Как се работи в момента, къде са загубите…', rows: 4 },
    ],
    table: {
      title: 'Функционални изисквания (целеви модел)',
      textLabel: 'Изискване / Модул',
      textPlaceholder: 'напр. Автоматично блокиране на фактура без потвърдена стокова разписка…',
      amountLabel: 'Оценка (€)',
      ownerLabel: 'Отговорник',
      deadlineLabel: 'Срок',
      statusLabel: 'Приоритет',
      statusOptions: ['Висок', 'Среден', 'Нисък'],
    },
    outro: [
      { key: 'nonfunc', label: 'Нефункционални изисквания', placeholder: 'Сигурност, роли и достъп, интеграции, офлайн режим…', rows: 3 },
      { key: 'accept', label: 'Критерии за приемане', placeholder: 'Кога заданието се счита за изпълнено…', rows: 3 },
    ],
  },
  ДК: {
    code: 'ДК',
    short: 'Доклад',
    icon: '📊',
    docLabel: 'Управленски доклад',
    titlePlaceholder: 'напр. Доклад от проверка на обект „Диамант“',
    defaultConfidentiality: 'Строго поверително',
    intro: [
      { key: 'summary', label: 'Резюме и цел на доклада', placeholder: 'Кратко резюме за Изпълнителния директор – основни изводи и суми…', rows: 4 },
      { key: 'scope', label: 'Обхват и методология', placeholder: 'Какво е проверено, период, използвани документи и огледи…', rows: 3 },
    ],
    table: {
      title: 'Констатации и финансово влияние',
      textLabel: 'Констатация',
      textPlaceholder: 'напр. Фактура № 1234 е платена без стокова разписка от обекта…',
      amountLabel: 'Сума (€)',
      ownerLabel: 'Отговорник',
      deadlineLabel: 'Срок',
      statusLabel: 'Оценка',
      statusOptions: ['Критично', 'Внимание', 'В норма'],
    },
    outro: [
      { key: 'measures', label: 'Препоръки и коригиращи мерки', placeholder: 'Конкретни мерки, срокове и отговорници…', rows: 4 },
      { key: 'conclusion', label: 'Заключение', placeholder: 'Общ извод и предложение за решение…', rows: 3 },
    ],
    auditImport: true,
  },
  ПР: {
    code: 'ПР',
    short: 'Протокол',
    icon: '📝',
    docLabel: 'Протокол от проверка',
    titlePlaceholder: 'напр. Протокол от теренен одит на Централен склад',
    defaultConfidentiality: 'Вътрешно ползване',
    intro: [
      { key: 'attendees', label: 'Присъствали лица', placeholder: 'Име – длъжност (по едно на ред)…', rows: 3 },
      { key: 'subject', label: 'Предмет и ход на проверката', placeholder: 'Какво е проверено и как…', rows: 3 },
    ],
    table: {
      title: 'Констатации и взети решения',
      textLabel: 'Констатация / Решение',
      textPlaceholder: 'напр. Липсва опис на инструментите в склада – да се изготви до…',
      amountLabel: 'Сума (€)',
      ownerLabel: 'Отговорник',
      deadlineLabel: 'Срок',
      statusLabel: 'Статус',
      statusOptions: ['Критично', 'Внимание', 'Изпълнено'],
    },
    outro: [{ key: 'remarks', label: 'Особени мнения и бележки', placeholder: 'Възражения, допълнения…', rows: 3 }],
    auditImport: true,
  },
  СС: {
    code: 'СС',
    short: 'Стоп-сигнал',
    icon: '🛑',
    docLabel: 'Стоп-сигнал / Докладна за спиране на плащане',
    titlePlaceholder: 'напр. Спиране на плащане към доставчик „…“ ООД',
    defaultConfidentiality: 'Строго поверително',
    intro: [
      { key: 'signal', label: 'Описание на сигнала', placeholder: 'Какво е засечено, кога и от кого…', rows: 4 },
      { key: 'basis', label: 'Основание', placeholder: 'Стандарт, договор, липсваща разписка, Акт 19…', rows: 2 },
    ],
    table: {
      title: 'Засечени несъответствия и блокирани суми',
      textLabel: 'Несъответствие (фактура / доставка / Акт 19)',
      textPlaceholder: 'напр. Фактура № 5678 – фактурирани 12 т арматура, доставени 9 т…',
      amountLabel: 'Блокирана сума (€)',
      ownerLabel: 'Отговорник',
      deadlineLabel: 'Срок за изясняване',
      statusLabel: 'Статус',
      statusOptions: ['Блокирано', 'Под проверка', 'Освободено'],
    },
    outro: [
      { key: 'actions', label: 'Незабавни мерки', placeholder: 'Какво се спира и кой е уведомен…', rows: 3 },
      { key: 'release', label: 'Условия за освобождаване на плащането', placeholder: 'Какви документи/доказателства са нужни…', rows: 3 },
    ],
    auditImport: true,
  },
  ИЗХ: {
    code: 'ИЗХ',
    short: 'Изходящ',
    icon: '✉️',
    docLabel: 'Изходящ документ',
    titlePlaceholder: 'напр. Уведомително писмо до подизпълнител',
    defaultConfidentiality: 'Официален изходящ',
    intro: [
      { key: 'addressee', label: 'Получател', placeholder: 'Име, длъжност, организация…', rows: 2 },
      { key: 'subject', label: 'Относно', placeholder: 'Кратко описание на темата…', rows: 2 },
      { key: 'body', label: 'Текст на документа', placeholder: 'Уважаеми г-н/г-жо …', rows: 10 },
    ],
    table: {
      title: 'Приложения',
      textLabel: 'Приложение',
      textPlaceholder: 'напр. Копие от фактура № 1234',
    },
    outro: [],
  },
};

const CATEGORY_ORDER: DocCategoryCode[] = ['ДК', 'ПР', 'СС', 'ERP', 'СТ', 'ИН', 'ИЗХ'];

const PEOPLE = [
  'Евгени Георгиев – Ръководител „Оперативен контрол и дигитализация“ (ОКД)',
  'арх. Весела Мирянова – Изпълнителен директор на „Артекс Инженеринг“ АД',
];

const SCOPE_GENERAL = 'Общо за дружеството („Артекс Инженеринг“ АД)';
const SCOPE_OFFICE = 'Централен офис (ПТО / Счетоводство)';

/* ============================== ПОМОЩНИ ФУНКЦИИ ============================== */

const newRowId = () => Math.random().toString(36).slice(2, 10);

const emptyRow = (): OnlineDocRow => ({ id: newRowId(), text: '', amountEur: null, owner: '', deadline: '', status: '' });

function fmtDateBg(iso?: string): string {
  if (!iso) return '—';
  const p = iso.split('-');
  return p.length === 3 ? `${p[2]}.${p[1]}.${p[0]}` : iso;
}

function fmtDeadline(v?: string): string {
  if (!v) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDateBg(v) : v;
}

const EUR = new Intl.NumberFormat('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtEur = (n: number) => `${EUR.format(n)} €`;

function statusTone(status?: string): 'red' | 'amber' | 'green' | 'none' {
  const s = (status ?? '').toLowerCase();
  if (!s) return 'none';
  if (/(критич|блокир|висок)/.test(s)) return 'red';
  if (/(внимание|проверка|среден|процес|контролна)/.test(s)) return 'amber';
  return 'green';
}

/** Разделя текст на абзаци/точки, а много дългите абзаци – по изречения (за безопасно странициране). */
function splitParagraphs(text: string): string[] {
  const out: string[] = [];
  text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .forEach((p) => {
      if (p.length <= 900) {
        out.push(p);
        return;
      }
      const sentences = p.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [p];
      let buf = '';
      sentences.forEach((s) => {
        if ((buf + s).length > 800 && buf) {
          out.push(buf.trim());
          buf = '';
        }
        buf += s;
      });
      if (buf.trim()) out.push(buf.trim());
    });
  return out;
}

function slugify(s: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht',
    ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
  };
  return s
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/* ============================== PDF ПОТОК (A4 БЛОКОВЕ) ============================== */

interface FlowData {
  tpl: DocTemplate;
  code: string;
  version: string;
  date: string;
  title: string;
  siteName: string;
  confidentiality: string;
  preparedBy: string;
  approvedBy: string;
  sections: Record<string, string>;
  rows: OnlineDocRow[];
  genStamp: string;
  /** Инструкция към стандарт: „АИ-ОКД-СТ-01 – Заглавие на стандарта“ */
  parentCode?: string;
  parentTitle?: string;
}

function tableColumns(t: TableDef) {
  const cols: { key: string; label: string; width?: number; align?: 'right' | 'center' }[] = [
    { key: 'idx', label: '№', width: 34, align: 'center' },
    { key: 'text', label: t.textLabel },
  ];
  if (t.amountLabel) cols.push({ key: 'amount', label: t.amountLabel, width: 104, align: 'right' });
  if (t.ownerLabel) cols.push({ key: 'owner', label: t.ownerLabel, width: 118 });
  if (t.deadlineLabel) cols.push({ key: 'deadline', label: t.deadlineLabel, width: 84, align: 'center' });
  if (t.statusLabel) cols.push({ key: 'status', label: t.statusLabel, width: 92, align: 'center' });
  return cols;
}

function ColGroup({ cols }: { cols: ReturnType<typeof tableColumns> }) {
  return (
    <colgroup>
      {cols.map((c) => (
        <col key={c.key} style={c.width ? { width: c.width } : undefined} />
      ))}
    </colgroup>
  );
}

function SectionBlocks({ num, label, text }: { num: number; label: string; text: string }) {
  const paras = splitParagraphs(text);
  if (paras.length === 0) return null;
  return (
    <>
      <div data-b="1" data-keep="1" data-gap="8" className="apdf-sec-title" style={{ marginBottom: 8 }}>
        <span className="apdf-sec-num">{num}.</span> {label}
      </div>
      {paras.map((p, i) => {
        const isBullet = /^[-•*–]\s+/.test(p);
        const gap = i === paras.length - 1 ? 16 : 6;
        return (
          <div
            key={i}
            data-b="1"
            data-gap={gap}
            className={isBullet ? 'apdf-para apdf-bullet' : 'apdf-para'}
            style={{ marginBottom: gap }}
          >
            {isBullet ? p.replace(/^[-•*–]\s+/, '') : p}
          </div>
        );
      })}
    </>
  );
}

function PdfFlow({ d }: { d: FlowData }) {
  const { tpl } = d;
  const filledRows = d.rows.filter((r) => r.text.trim());
  const cols = tpl.table ? tableColumns(tpl.table) : [];
  const total = filledRows.reduce((s, r) => s + (Number(r.amountEur) || 0), 0);
  const hasAmounts = Boolean(tpl.table?.amountLabel) && filledRows.some((r) => Number(r.amountEur));
  const criticalCount = filledRows.filter((r) => statusTone(r.status) === 'red').length;

  const activeIntro = tpl.intro.filter((s) => (d.sections[s.key] ?? '').trim());
  const hasTable = Boolean(tpl.table && filledRows.length > 0);
  const tableNum = activeIntro.length + (hasTable ? 1 : 0);
  const outroBase = activeIntro.length + (hasTable ? 1 : 0);
  const activeOutro = tpl.outro.filter((s) => (d.sections[s.key] ?? '').trim());

  const introBlocks = activeIntro.map((s, idx) => (
    <SectionBlocks key={s.key} num={idx + 1} label={s.label} text={d.sections[s.key]} />
  ));

  const outroBlocks = activeOutro.map((s, idx) => (
    <SectionBlocks key={s.key} num={outroBase + idx + 1} label={s.label} text={d.sections[s.key]} />
  ));

  return (
    <>
      {/* 1. Корпоративна шапка (само на първа страница) */}
      <div data-b="1" data-gap="18" className="apdf-head" style={{ marginBottom: 18 }}>
        <div className="apdf-head-band">
          <span />
        </div>
        <div className="apdf-head-row">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="apdf-logo" />
          <div className="apdf-stamp">
            <div>ВЪТРЕШЕН КОРПОРАТИВЕН ДОКУМЕНТ</div>
            <div>
              <b>
                КОД: {d.code || '—'} | ВЕРСИЯ {d.version || '1.0'}
              </b>
            </div>
            <div className="apdf-stamp-conf">{(d.confidentiality || 'Вътрешно ползване').toUpperCase()}</div>
          </div>
        </div>
        <div className="apdf-kicker">
          {tpl.docLabel}
          {d.parentCode ? ` към стандарт ${d.parentCode}` : ''}
        </div>
        <h1 className="apdf-title">{d.title.trim() || 'Без заглавие'}</h1>
      </div>

      {/* 2. Паспорт на документа */}
      <div data-b="1" data-gap="16" style={{ marginBottom: 16 }}>
        <table className="apdf-meta">
          <tbody>
            <tr>
              <td className="apdf-meta-k">Код на документа</td>
              <td className="apdf-meta-v">
                <b>{d.code}</b>
              </td>
              <td className="apdf-meta-k">Дата на издаване</td>
              <td className="apdf-meta-v">{fmtDateBg(d.date)}</td>
            </tr>
            {d.parentCode && (
              <tr>
                <td className="apdf-meta-k">Към стандарт</td>
                <td className="apdf-meta-v" colSpan={3}>
                  <b>{d.parentCode}</b>
                  {d.parentTitle ? ` – ${d.parentTitle}` : ''}
                </td>
              </tr>
            )}
            <tr>
              <td className="apdf-meta-k">Обект / Обхват</td>
              <td className="apdf-meta-v">{d.siteName || SCOPE_GENERAL}</td>
              <td className="apdf-meta-k">Поверителност</td>
              <td className="apdf-meta-v">{d.confidentiality || '—'}</td>
            </tr>
            <tr>
              <td className="apdf-meta-k">Изготвил</td>
              <td className="apdf-meta-v">{d.preparedBy || '—'}</td>
              <td className="apdf-meta-k">Утвърдил</td>
              <td className="apdf-meta-v">{d.approvedBy || '—'}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* 3. Ключови показатели (само при суми) */}
      {hasAmounts && (
        <div data-b="1" data-gap="18" className="apdf-kpis" style={{ marginBottom: 18 }}>
          <div className="apdf-kpi apdf-kpi-main">
            <span>{tpl.table?.amountLabel?.replace(' (€)', '') || 'Сума'} – общо</span>
            <b>{fmtEur(total)}</b>
          </div>
          <div className="apdf-kpi">
            <span>Брой позиции</span>
            <b>{filledRows.length}</b>
          </div>
          <div className="apdf-kpi">
            <span>Критични / Блокирани</span>
            <b style={{ color: criticalCount ? '#b91c1c' : '#0a2259' }}>{criticalCount}</b>
          </div>
        </div>
      )}

      {introBlocks}

      {/* 4. Основна таблица */}
      {tpl.table && filledRows.length > 0 && (
        <>
          <div data-b="1" data-keep="1" data-gap="8" className="apdf-sec-title" style={{ marginBottom: 8 }}>
            <span className="apdf-sec-num">{tableNum}.</span> {tpl.table.title}
          </div>
          <div data-b="1" data-keep="1" data-kind="thead" data-gap="0">
            <table className="apdf-table">
              <ColGroup cols={cols} />
              <thead>
                <tr>
                  {cols.map((c) => (
                    <th key={c.key} style={{ textAlign: c.align ?? 'left' }}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
            </table>
          </div>
          {filledRows.map((r, i) => {
            const isLast = i === filledRows.length - 1;
            const gap = isLast && !hasAmounts ? 18 : 0;
            const tone = statusTone(r.status);
            return (
              <div key={r.id} data-b="1" data-kind="trow" data-gap={gap} style={{ marginBottom: gap }}>
                <table className={`apdf-table ${i % 2 ? 'apdf-zebra' : ''}`}>
                  <ColGroup cols={cols} />
                  <tbody>
                    <tr>
                      {cols.map((c) => {
                        if (c.key === 'idx')
                          return (
                            <td key={c.key} className="apdf-idx">
                              {i + 1}
                            </td>
                          );
                        if (c.key === 'text')
                          return (
                            <td key={c.key} className="apdf-text">
                              {r.text}
                            </td>
                          );
                        if (c.key === 'amount')
                          return (
                            <td key={c.key} style={{ textAlign: 'right', fontWeight: 700 }}>
                              {Number(r.amountEur) ? fmtEur(Number(r.amountEur)) : '—'}
                            </td>
                          );
                        if (c.key === 'owner') return <td key={c.key}>{r.owner || '—'}</td>;
                        if (c.key === 'deadline')
                          return (
                            <td key={c.key} style={{ textAlign: 'center' }}>
                              {fmtDeadline(r.deadline) || '—'}
                            </td>
                          );
                        return (
                          <td key={c.key} style={{ textAlign: 'center' }}>
                            {r.status ? <span className={`apdf-chip apdf-chip-${tone}`}>{r.status}</span> : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
            );
          })}
          {hasAmounts && (
            <div data-b="1" data-kind="tfoot" data-gap="18" style={{ marginBottom: 18 }}>
              <table className="apdf-table apdf-total">
                <ColGroup cols={cols} />
                <tbody>
                  <tr>
                    <td colSpan={2} style={{ textAlign: 'right' }}>
                      ОБЩО:
                    </td>
                    <td style={{ textAlign: 'right' }}>{fmtEur(total)}</td>
                    {cols.slice(3).map((c) => (
                      <td key={c.key} />
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {outroBlocks}

      {/* 5. Подписи + контрол на документа */}
      <div data-b="1" data-gap="0" className="apdf-sign">
        <div className="apdf-sign-grid">
          <div className="apdf-sign-col">
            <span className="apdf-sign-role">ИЗГОТВИЛ:</span>
            <b>{d.preparedBy || '—'}</b>
            <div className="apdf-sign-line">Подпис:</div>
            <div className="apdf-sign-date">Дата: ......................</div>
          </div>
          <div className="apdf-sign-col">
            <span className="apdf-sign-role">УТВЪРДИЛ:</span>
            <b>{d.approvedBy || '—'}</b>
            <div className="apdf-sign-line">Подпис:</div>
            <div className="apdf-sign-date">Дата: ......................</div>
          </div>
        </div>
        <div className="apdf-control">
          Документът е генериран онлайн в системата „Артекс Контрол“ на {d.genStamp} · Уникален код: <b>{d.code}</b> ·
          Версия {d.version || '1.0'}
        </div>
      </div>
    </>
  );
}

function PdfRunningHeader({ code, title }: { code: string; title: string }) {
  return (
    <div className="apdf-runhead">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/artex-logo.png" alt="ARTEKS" />
      <span className="apdf-runhead-title">{title || 'Без заглавие'}</span>
      <b>{code}</b>
    </div>
  );
}

function PdfFooter({ code, version }: { code: string; version: string }) {
  return (
    <div className="apdf-footer">
      <span>„Артекс Инженеринг“ АД · Оперативен контрол (ОКД)</span>
      <span>
        <b>{code}</b> · v{version || '1.0'}
      </span>
      <span>
        Стр. <span data-pageno="1">1</span> от <span data-pagecount="1">1</span>
      </span>
    </div>
  );
}

/* ============================== СТРАНИЦИРАНЕ + PDF ============================== */

const PAGE_W = 794; // A4 @ 96dpi
const PAGE_H = 1123;
const PAD_X = 52;
const PAD_TOP = 40;
const PAD_BOTTOM = 26;
const FOOTER_H = 34;
const RUNHEAD_H = 44;
const CONTENT_W = PAGE_W - PAD_X * 2;

async function renderPdf(measureEl: HTMLElement): Promise<Blob> {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  if (document.fonts?.ready) await document.fonts.ready;

  const flow = measureEl.querySelector<HTMLElement>('[data-flow]');
  const runTpl = measureEl.querySelector<HTMLElement>('[data-tpl="runhead"]');
  const footTpl = measureEl.querySelector<HTMLElement>('[data-tpl="footer"]');
  if (!flow || !runTpl || !footTpl) throw new Error('PDF шаблонът не е зареден');

  const blocks = Array.from(flow.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.b === '1'
  );
  const heights = blocks.map((b) => b.getBoundingClientRect().height + Number(b.dataset.gap || 0));

  const availFor = (pageIdx: number) =>
    PAGE_H - PAD_TOP - PAD_BOTTOM - FOOTER_H - (pageIdx > 0 ? RUNHEAD_H : 0);

  // 1) Разпределяне на блоковете по страници
  const pages: HTMLElement[][] = [[]];
  let used = 0;
  let lastHead: HTMLElement | null = null;
  let lastHeadH = 0;
  blocks.forEach((b, i) => {
    const kind = b.dataset.kind;
    if (kind === 'thead') {
      lastHead = b;
      lastHeadH = heights[i];
    } else if (kind !== 'trow' && kind !== 'tfoot') {
      lastHead = null;
    }
    let need = heights[i];
    if (b.dataset.keep === '1' && i + 1 < blocks.length) need += heights[i + 1];
    if (used > 0 && used + need > availFor(pages.length - 1)) {
      pages.push([]);
      used = 0;
      if ((kind === 'trow' || kind === 'tfoot') && lastHead) {
        pages[pages.length - 1].push(lastHead);
        used += lastHeadH;
      }
    }
    pages[pages.length - 1].push(b);
    used += heights[i];
  });

  // 2) Сглобяване и „снимане“ на всяка A4 страница
  const host = document.createElement('div');
  host.className = 'apdf-host';
  host.setAttribute('aria-hidden', 'true');
  document.body.appendChild(host);

  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
  try {
    for (let p = 0; p < pages.length; p++) {
      const page = document.createElement('div');
      page.className = 'apdf-page';
      page.style.cssText = `width:${PAGE_W}px;height:${PAGE_H}px;padding:${PAD_TOP}px ${PAD_X}px ${PAD_BOTTOM}px;`;

      if (p > 0) page.appendChild(runTpl.cloneNode(true));

      const content = document.createElement('div');
      content.className = 'apdf-page-content';
      content.style.width = `${CONTENT_W}px`;
      pages[p].forEach((b) => content.appendChild(b.cloneNode(true)));
      page.appendChild(content);

      const foot = footTpl.cloneNode(true) as HTMLElement;
      foot.style.cssText = `position:absolute;left:${PAD_X}px;right:${PAD_X}px;bottom:${PAD_BOTTOM}px;`;
      const pn = foot.querySelector('[data-pageno]');
      const pc = foot.querySelector('[data-pagecount]');
      if (pn) pn.textContent = String(p + 1);
      if (pc) pc.textContent = String(pages.length);
      page.appendChild(foot);

      host.innerHTML = '';
      host.appendChild(page);

      const canvas = await html2canvas(page, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        width: PAGE_W,
        height: PAGE_H,
        windowWidth: PAGE_W,
        scrollX: 0,
        scrollY: 0,
      });
      const img = canvas.toDataURL('image/jpeg', 0.9);
      if (p > 0) pdf.addPage();
      pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
  } finally {
    host.remove();
  }
  return pdf.output('blob');
}

/* ============================== ИНСТРУКЦИЯ: САМОСТОЯТЕЛНА vs КЪМ СТАНДАРТ ============================== */

/** Списък със стандартите (СТ), към които може да се закачи инструкция – сортирани по код. */
export function standardsOf(docs: ControlledDocument[]): ControlledDocument[] {
  return docs
    .filter((d) => d.category === 'СТ')
    .sort((a, b) => a.code.localeCompare(b.code, 'bg', { numeric: true }));
}

/**
 * Избор на вид инструкция:
 *  - Самостоятелна → АИ-ОКД-ИН-NN
 *  - Към стандарт   → АИ-ОКД-СТ-NN-ИН-NN (йерархичен код, наследява номера на стандарта)
 */
export function InstructionLinkPicker({
  standards,
  parentId,
  onChange,
  allDocs,
  excludeId,
}: {
  standards: ControlledDocument[];
  parentId: string;
  onChange: (parent: ControlledDocument | null) => void;
  allDocs: ControlledDocument[];
  excludeId?: string;
}) {
  const others = allDocs.filter((d) => d.id !== excludeId);
  const linked = Boolean(parentId);
  const hasStandards = standards.length > 0;
  return (
    <div className="ob-instr-box">
      <span className="field-label" style={{ margin: 0 }}>
        Вид инструкция
      </span>
      <div className="ob-instr-modes">
        <button
          type="button"
          className={`ob-instr-mode ${!linked ? 'active' : ''}`}
          onClick={() => onChange(null)}
        >
          <b>Самостоятелна инструкция</b>
          <small>{nextDocumentCode('ИН', others)}</small>
        </button>
        <button
          type="button"
          className={`ob-instr-mode ${linked ? 'active' : ''}`}
          disabled={!hasStandards}
          onClick={() => {
            if (!linked && standards[0]) onChange(standards[0]);
          }}
          title={hasStandards ? '' : 'Първо регистрирай стандарт (СТ)'}
        >
          <b>Инструкция към стандарт</b>
          <small>{hasStandards ? 'АИ-ОКД-СТ-NN-ИН-NN' : 'няма регистрирани стандарти'}</small>
        </button>
      </div>
      {linked && (
        <label className="field" style={{ marginBottom: 0 }}>
          <span className="field-label">Към кой стандарт се отнася</span>
          <select
            className="input"
            value={parentId}
            onChange={(e) => onChange(standards.find((s) => s.id === e.target.value) ?? null)}
          >
            {standards.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} – {s.title.length > 80 ? `${s.title.slice(0, 77)}…` : s.title} → {nextDocumentCode('ИН', others, s.code)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        {linked
          ? 'Инструкцията конкретизира „как“ се изпълнява стандартът – кодът наследява номера на стандарта и тя се показва под него в регистъра.'
          : 'Самостоятелна инструкция за процес, който не е част от конкретен стандарт.'}
      </p>
    </div>
  );
}

/* ============================== ИЗБОР: ОНЛАЙН vs КАЧВАНЕ ============================== */

export function NewDocumentChooser({
  nextCode,
  parent,
  onOnline,
  onUpload,
  onClose,
}: {
  nextCode: string;
  /** Ако е зададен – създава се инструкция към този стандарт */
  parent?: ControlledDocument | null;
  onOnline: () => void;
  onUpload: () => void;
  onClose: () => void;
}) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet ob-chooser" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">{parent ? 'Нова инструкция към стандарт' : 'Нов вътрешен документ'}</h2>
        {parent ? (
          <p className="muted small" style={{ marginTop: 0 }}>
            Стандарт: <b>{parent.code}</b> – {parent.title}
            <br />
            Код на инструкцията: <b>{nextCode}</b>
          </p>
        ) : (
          <p className="muted small" style={{ marginTop: 0 }}>
            Следващ свободен код: <b>{nextCode}</b> (сменя се автоматично според вида на документа)
          </p>
        )}
        <button type="button" className="ob-choice ob-choice-primary" onClick={onOnline}>
          <span className="ob-choice-icon">✨</span>
          <span className="ob-choice-body">
            <b>Създай онлайн с интелигентен формуляр</b>
            <small>
              Попълваш полетата → системата генерира луксозен корпоративен PDF с шапка, таблици, суми в € и подписи.
              Записва се в регистъра и се сваля автоматично.
            </small>
          </span>
          <span className="ob-choice-tag">Препоръчано</span>
        </button>
        <button type="button" className="ob-choice" onClick={onUpload}>
          <span className="ob-choice-icon">📂</span>
          <span className="ob-choice-body">
            <b>Качи готов файл (PDF, Excel, Word)</b>
            <small>Генерираш код, вписваш го в своя файл и го прикачваш за преглед и архив.</small>
          </span>
        </button>
        <div className="sheet-actions">
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            Отказ
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================== ОНЛАЙН ФОРМУЛЯР ============================== */

export function OnlineDocumentBuilder({
  uid,
  existing,
  initialCategory,
  initialParent,
  allDocs,
  sites,
  onSaved,
  onClose,
}: {
  uid: string;
  existing?: ControlledDocument;
  initialCategory: DocCategoryCode;
  /** Предварително избран стандарт → създава се инструкция към него */
  initialParent?: ControlledDocument | null;
  allDocs: ControlledDocument[];
  sites: Site[] | null;
  onSaved?: (category: DocCategoryCode) => void;
  onClose: () => void;
}) {
  const od: OnlineDocData | undefined = existing?.onlineData;
  // Всички останали документи (без редактирания) – за изчисляване на следващ код и проверка за дублиране
  const otherDocs = useMemo(() => allDocs.filter((d) => d.id !== existing?.id), [allDocs, existing?.id]);
  const standards = useMemo(() => standardsOf(otherDocs), [otherDocs]);

  const startCategory: DocCategoryCode = existing?.category ?? (initialParent ? 'ИН' : initialCategory);
  const startParentId = existing ? existing.parentId ?? '' : initialParent?.id ?? '';
  const startParentCode = existing ? existing.parentCode ?? '' : initialParent?.code ?? '';

  const [category, setCategory] = useState<DocCategoryCode>(startCategory);
  const [parentId, setParentId] = useState<string>(startParentId);
  const [code, setCode] = useState(
    existing?.code ?? nextDocumentCode(startCategory, otherDocs, startCategory === 'ИН' ? startParentCode : null)
  );
  const [codeTouched, setCodeTouched] = useState(Boolean(existing));
  const [version, setVersion] = useState(existing?.version ?? '1.0');
  const [date, setDate] = useState(existing?.date ?? new Date().toISOString().slice(0, 10));
  const [title, setTitle] = useState(existing?.title ?? '');
  const [siteName, setSiteName] = useState(existing?.siteName ?? SCOPE_GENERAL);
  const [confidentiality, setConfidentiality] = useState(
    existing?.confidentiality ?? ONLINE_TEMPLATES[startCategory].defaultConfidentiality
  );
  const [preparedBy, setPreparedBy] = useState(od?.preparedBy ?? PEOPLE[0]);
  const [approvedBy, setApprovedBy] = useState(od?.approvedBy ?? existing?.recipient ?? PEOPLE[1]);
  const [sections, setSections] = useState<Record<string, string>>(od?.sections ?? {});
  const [rows, setRows] = useState<OnlineDocRow[]>(od?.rows?.length ? od.rows : [emptyRow()]);
  const [mobileTab, setMobileTab] = useState<'form' | 'preview'>('form');
  const [busy, setBusy] = useState<null | 'download' | 'save'>(null);
  const [err, setErr] = useState('');
  const [genStamp] = useState(() =>
    new Date().toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  );

  const tpl = ONLINE_TEMPLATES[category];
  const measureRef = useRef<HTMLDivElement>(null);

  // Мащабиран жив преглед (A4 широчина → ширината на панела)
  const previewBoxRef = useRef<HTMLDivElement>(null);
  const previewInnerRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(0.5);
  const [previewH, setPreviewH] = useState(600);
  useEffect(() => {
    const box = previewBoxRef.current;
    const inner = previewInnerRef.current;
    if (!box || !inner || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const s = Math.min(1, Math.max(0.2, (box.clientWidth - 4) / PAGE_W));
      setPreviewScale(s);
      setPreviewH(inner.offsetHeight * s);
    };
    const ro = new ResizeObserver(update);
    ro.observe(box);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [mobileTab]);

  const siteOptions = useMemo(() => {
    const names = (sites ?? []).map((s) => s.name);
    return [SCOPE_GENERAL, SCOPE_OFFICE, ...names.filter((n) => n !== SCOPE_GENERAL && n !== SCOPE_OFFICE)];
  }, [sites]);

  const selectedSite = useMemo(() => (sites ?? []).find((s) => s.name === siteName), [sites, siteName]);

  const filledRows = rows.filter((r) => r.text.trim());
  const totalEur = filledRows.reduce((s, r) => s + (Number(r.amountEur) || 0), 0);

  const parentDoc = category === 'ИН' && parentId ? standards.find((s) => s.id === parentId) ?? null : null;
  // Ако стандартът е изтрит, пазим поне записания код/заглавие
  const parentCodeEff = category === 'ИН' && parentId ? parentDoc?.code ?? existing?.parentCode ?? '' : '';
  const parentTitleEff = category === 'ИН' && parentId ? parentDoc?.title ?? existing?.parentTitle ?? '' : '';

  const changeCategory = (c: DocCategoryCode) => {
    setCategory(c);
    const keepParent = c === 'ИН' ? parentCodeEff : '';
    if (c !== 'ИН') setParentId('');
    if (!existing && !codeTouched) setCode(nextDocumentCode(c, otherDocs, keepParent || null));
    if (!existing) setConfidentiality(ONLINE_TEMPLATES[c].defaultConfidentiality);
  };

  /** Смяна на вида инструкция (самостоятелна / към стандарт) – кодът се преизчислява, защото зависи от родителя */
  const changeParent = (p: ControlledDocument | null) => {
    setParentId(p?.id ?? '');
    setCode(nextDocumentCode('ИН', otherDocs, p?.code ?? null));
    setCodeTouched(false);
    if (p && !(sections.basis ?? '').trim()) {
      setSections((prev) => ({ ...prev, basis: `${p.code} – ${p.title}` }));
    }
  };

  const setSection = (key: string, v: string) => setSections((prev) => ({ ...prev, [key]: v }));

  const updateRow = (id: string, patch: Partial<OnlineDocRow>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const removeRow = (id: string) =>
    setRows((prev) => {
      const next = prev.filter((r) => r.id !== id);
      return next.length ? next : [emptyRow()];
    });

  const moveRow = (id: string, dir: -1 | 1) =>
    setRows((prev) => {
      const i = prev.findIndex((r) => r.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  /** Зарежда пробойните от теренния одит на избрания обект като редове в таблицата */
  const importFromAudit = () => {
    if (!selectedSite || !tpl.table) return;
    const st = siteStats(selectedSite);
    const issues = [...st.issues].sort((a, b) => b.risk - a.risk);
    if (issues.length === 0) {
      alert(`Няма засечени пробойни в одита на „${selectedSite.name}“.`);
      return;
    }
    const opts = tpl.table.statusOptions;
    const imported: OnlineDocRow[] = issues.map((i) => {
      const topic = i.title.length > 140 ? `${i.title.slice(0, 137)}…` : i.title;
      const extra = [i.statusLabel, ...(i.details ?? [])].filter(Boolean).join('; ');
      const note = i.note ? ` Бележка: ${i.note}` : '';
      return {
        id: newRowId(),
        text: `[${i.tabShort}] ${topic}${extra ? ` — ${extra}` : ''}${note}`,
        amountEur: null,
        owner: '',
        deadline: '',
        status: opts ? (i.risk >= 70 ? opts[0] : opts[1]) : '',
      };
    });
    setRows((prev) => [...prev.filter((r) => r.text.trim()), ...imported]);
    const firstKey = tpl.intro[0]?.key;
    if (firstKey && !(sections[firstKey] ?? '').trim()) {
      setSection(
        firstKey,
        `Проверка на обект „${selectedSite.name}“ (${selectedSite.type}, етап: ${selectedSite.stage}). ` +
          `Попълненост на одита: ${st.pct}%, общ риск: ${st.riskPct}%, засечени пробойни: ${st.problems}, пропуски: ${st.warnings}.`
      );
    }
    if (!title.trim()) setTitle(`${tpl.docLabel} – обект „${selectedSite.name}“`);
  };

  const flowData: FlowData = {
    tpl,
    code: code.trim().toUpperCase(),
    version,
    date,
    title,
    siteName,
    confidentiality,
    preparedBy,
    approvedBy,
    sections,
    rows,
    genStamp,
    parentCode: parentCodeEff || undefined,
    parentTitle: parentTitleEff || undefined,
  };

  const generate = async (mode: 'download' | 'save') => {
    setErr('');
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return setErr('Въведи код на документа.');
    if (!title.trim()) return setErr('Въведи заглавие на документа.');
    if (!existing && allDocs.some((d) => d.code.toUpperCase() === cleanCode)) {
      return setErr(`Кодът ${cleanCode} вече съществува в регистъра. Избери друг номер.`);
    }
    if (!measureRef.current) return;

    setBusy(mode);
    try {
      const blob = await renderPdf(measureRef.current);
      const dataUrl = await blobToDataUrl(blob);
      const fileName = `${cleanCode}_${slugify(title) || 'dokument'}.pdf`;

      const firstText = [...tpl.intro, ...tpl.outro].map((s) => (sections[s.key] ?? '').trim()).find(Boolean) ?? '';

      await saveControlledDocument(
        uid,
        existing?.id ?? null,
        {
          code: cleanCode,
          category,
          version: version.trim() || '1.0',
          date,
          title: title.trim(),
          siteName,
          recipient: approvedBy.trim(),
          confidentiality: confidentiality.trim(),
          notes: firstText.slice(0, 600),
          fileName,
          fileMime: 'application/pdf',
          fileSize: blob.size,
          fileChunksCount: existing?.fileChunksCount ?? 0,
          source: 'online',
          onlineData: {
            preparedBy: preparedBy.trim(),
            approvedBy: approvedBy.trim(),
            sections,
            rows: rows.filter((r) => r.text.trim()),
          },
          parentId: category === 'ИН' && parentId ? parentId : null,
          parentCode: category === 'ИН' && parentCodeEff ? parentCodeEff : null,
          parentTitle: category === 'ИН' && parentTitleEff ? parentTitleEff : null,
        },
        dataUrl
      );

      if (mode === 'download') triggerDownload(blob, fileName);
      onSaved?.(category);
      onClose();
    } catch (e) {
      setErr('Грешка при генериране на PDF: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const t = tpl.table;

  return (
    <div className="ob-backdrop">
      <div className="ob-window" onClick={(e) => e.stopPropagation()}>
        {/* Горна лента */}
        <div className="ob-topbar">
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={Boolean(busy)}>
            ← Затвори
          </button>
          <div className="ob-topbar-title">
            <b>{existing ? `Редакция: ${existing.code}` : 'Онлайн генератор на документи'}</b>
            <span className="muted small">Корпоративен PDF с един клик</span>
          </div>
          <div className="ob-mobile-tabs">
            <button
              type="button"
              className={`chip ${mobileTab === 'form' ? 'active' : ''}`}
              onClick={() => setMobileTab('form')}
            >
              ✍ Формуляр
            </button>
            <button
              type="button"
              className={`chip ${mobileTab === 'preview' ? 'active' : ''}`}
              onClick={() => setMobileTab('preview')}
            >
              👁 Преглед
            </button>
          </div>
        </div>

        <div className={`ob-body ob-show-${mobileTab}`}>
          {/* ---------------- ФОРМУЛЯР ---------------- */}
          <div className="ob-form">
            <section className="ob-card">
              <h3 className="ob-card-title">1. Вид на документа</h3>
              <div className="ob-type-grid">
                {CATEGORY_ORDER.map((c) => {
                  const ct = ONLINE_TEMPLATES[c];
                  return (
                    <button
                      key={c}
                      type="button"
                      className={`ob-type ${category === c ? 'active' : ''}`}
                      onClick={() => changeCategory(c)}
                    >
                      <span>{ct.icon}</span>
                      <b>{ct.short}</b>
                      <small>[{c}]</small>
                    </button>
                  );
                })}
              </div>
              {category === 'ИН' && (
                <InstructionLinkPicker
                  standards={standards}
                  parentId={parentId}
                  onChange={changeParent}
                  allDocs={allDocs}
                  excludeId={existing?.id}
                />
              )}
              <div className="ob-grid-3">
                <label className="field">
                  <span className="field-label">Код (автоматичен)</span>
                  <input
                    className="input ob-code-input"
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      setCodeTouched(true);
                    }}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Версия</span>
                  <input className="input" value={version} onChange={(e) => setVersion(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">Дата</span>
                  <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </label>
              </div>
            </section>

            <section className="ob-card">
              <h3 className="ob-card-title">2. Основни данни</h3>
              <label className="field">
                <span className="field-label">Заглавие на документа *</span>
                <input
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={tpl.titlePlaceholder}
                />
              </label>
              <div className="ob-grid-2">
                <label className="field">
                  <span className="field-label">Обект / Обхват</span>
                  <select className="input" value={siteName} onChange={(e) => setSiteName(e.target.value)}>
                    {siteOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Поверителност</span>
                  <select
                    className="input"
                    value={confidentiality}
                    onChange={(e) => setConfidentiality(e.target.value)}
                  >
                    <option value="Строго поверително">Строго поверително</option>
                    <option value="Вътрешно ползване">Вътрешно ползване</option>
                    <option value="Официален изходящ">Официален изходящ</option>
                  </select>
                </label>
              </div>
              <div className="ob-grid-2">
                <label className="field">
                  <span className="field-label">Изготвил</span>
                  <input
                    className="input"
                    list="ob-people"
                    value={preparedBy}
                    onChange={(e) => setPreparedBy(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Утвърдил / Получател</span>
                  <input
                    className="input"
                    list="ob-people"
                    value={approvedBy}
                    onChange={(e) => setApprovedBy(e.target.value)}
                  />
                </label>
              </div>
              <div className="ob-people-quick">
                <span className="muted small">Бърз избор:</span>
                <button type="button" className="btn btn-sm" onClick={() => { setPreparedBy(PEOPLE[0]); setApprovedBy(PEOPLE[1]); }}>
                  Евгени Георгиев → арх. Весела Мирянова
                </button>
                <button type="button" className="btn btn-sm" onClick={() => { setPreparedBy(PEOPLE[1]); setApprovedBy(PEOPLE[1]); }}>
                  арх. Весела Мирянова (изготвя и утвърждава)
                </button>
              </div>
              <datalist id="ob-people">
                {PEOPLE.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </section>

            {tpl.intro.length > 0 && (
              <section className="ob-card">
                <h3 className="ob-card-title">3. Описание</h3>
                {tpl.intro.map((s) => (
                  <label key={s.key} className="field">
                    <span className="field-label">{s.label}</span>
                    <textarea
                      className="input ob-textarea"
                      rows={s.rows ?? 3}
                      value={sections[s.key] ?? ''}
                      onChange={(e) => setSection(s.key, e.target.value)}
                      placeholder={s.placeholder}
                    />
                  </label>
                ))}
                <p className="muted small" style={{ margin: 0 }}>
                  Съвет: нов ред = нов абзац; ред започващ с „-“ става точка от списък.
                </p>
              </section>
            )}

            {t && (
              <section className="ob-card">
                <div className="ob-card-head">
                  <h3 className="ob-card-title" style={{ margin: 0 }}>
                    4. {t.title}
                  </h3>
                  {t.amountLabel && filledRows.length > 0 && (
                    <span className="ob-total-pill">Общо: {fmtEur(totalEur)}</span>
                  )}
                </div>
                {tpl.auditImport && selectedSite && (
                  <button type="button" className="btn btn-sm ob-import-btn" onClick={importFromAudit}>
                    ⚡ Зареди пробойните от одита на „{selectedSite.name}“
                  </button>
                )}
                <div className="ob-rows">
                  {rows.map((r, i) => (
                    <div key={r.id} className="ob-row">
                      <div className="ob-row-head">
                        <span className="ob-row-num">№ {i + 1}</span>
                        <div className="ob-row-tools">
                          <button type="button" className="btn btn-sm" onClick={() => moveRow(r.id, -1)} disabled={i === 0} title="Нагоре">
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => moveRow(r.id, 1)}
                            disabled={i === rows.length - 1}
                            title="Надолу"
                          >
                            ↓
                          </button>
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => removeRow(r.id)} title="Премахни">
                            ✕
                          </button>
                        </div>
                      </div>
                      <textarea
                        className="input ob-textarea"
                        rows={2}
                        value={r.text}
                        onChange={(e) => updateRow(r.id, { text: e.target.value })}
                        placeholder={`${t.textLabel}: ${t.textPlaceholder}`}
                      />
                      {(t.amountLabel || t.ownerLabel || t.deadlineLabel || t.statusLabel) && (
                        <div className="ob-row-fields">
                          {t.amountLabel && (
                            <label className="field">
                              <span className="field-label">{t.amountLabel}</span>
                              <input
                                className="input"
                                type="number"
                                inputMode="decimal"
                                step="0.01"
                                min="0"
                                value={r.amountEur ?? ''}
                                onChange={(e) =>
                                  updateRow(r.id, { amountEur: e.target.value === '' ? null : Number(e.target.value) })
                                }
                                placeholder="0.00"
                              />
                            </label>
                          )}
                          {t.ownerLabel && (
                            <label className="field">
                              <span className="field-label">{t.ownerLabel}</span>
                              <input
                                className="input"
                                value={r.owner ?? ''}
                                onChange={(e) => updateRow(r.id, { owner: e.target.value })}
                                placeholder="Име / звено"
                              />
                            </label>
                          )}
                          {t.deadlineLabel && (
                            <label className="field">
                              <span className="field-label">{t.deadlineLabel}</span>
                              <input
                                className="input"
                                value={r.deadline ?? ''}
                                onChange={(e) => updateRow(r.id, { deadline: e.target.value })}
                                placeholder="дд.мм.гггг / ежемесечно"
                              />
                            </label>
                          )}
                          {t.statusLabel && t.statusOptions && (
                            <label className="field">
                              <span className="field-label">{t.statusLabel}</span>
                              <select
                                className="input"
                                value={r.status ?? ''}
                                onChange={(e) => updateRow(r.id, { status: e.target.value })}
                              >
                                <option value="">—</option>
                                {t.statusOptions.map((o) => (
                                  <option key={o} value={o}>
                                    {o}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <button type="button" className="btn ob-add-row" onClick={() => setRows((prev) => [...prev, emptyRow()])}>
                  ＋ Добави ред
                </button>
              </section>
            )}

            {tpl.outro.length > 0 && (
              <section className="ob-card">
                <h3 className="ob-card-title">5. Заключителна част</h3>
                {tpl.outro.map((s) => (
                  <label key={s.key} className="field">
                    <span className="field-label">{s.label}</span>
                    <textarea
                      className="input ob-textarea"
                      rows={s.rows ?? 3}
                      value={sections[s.key] ?? ''}
                      onChange={(e) => setSection(s.key, e.target.value)}
                      placeholder={s.placeholder}
                    />
                  </label>
                ))}
              </section>
            )}
          </div>

          {/* ---------------- ЖИВ ПРЕГЛЕД ---------------- */}
          <div className="ob-preview" ref={previewBoxRef}>
            <div className="ob-preview-label">
              Жив преглед · PDF-ът се разделя автоматично на A4 страници с колонтитул и номерация
            </div>
            <div className="ob-preview-frame" style={{ height: previewH }}>
              <div
                ref={previewInnerRef}
                className="apdf-page apdf-preview-page"
                style={{ width: PAGE_W, transform: `scale(${previewScale})` }}
              >
                <div style={{ width: CONTENT_W }}>
                  <PdfFlow d={flowData} />
                </div>
                <div style={{ marginTop: 24 }}>
                  <PdfFooter code={flowData.code} version={version} />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Долна лента с действия */}
        <div className="ob-actions">
          {err && <div className="ob-err">{err}</div>}
          <div className="ob-actions-row">
            <button type="button" className="btn" onClick={onClose} disabled={Boolean(busy)}>
              Отказ
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={() => generate('save')} disabled={Boolean(busy)}>
              {busy === 'save' ? 'Записване…' : '💾 Запиши в регистъра'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => generate('download')} disabled={Boolean(busy)}>
              {busy === 'download' ? 'Генериране…' : '⬇ Генерирай и Свали PDF'}
            </button>
          </div>
        </div>

        {busy && (
          <div className="ob-busy">
            <span className="spinner" />
            <b>Генериране на корпоративен PDF…</b>
            <span className="muted small">Страниците се подреждат и записват в регистъра</span>
          </div>
        )}

        {/* Скрит A4 поток за измерване и „снимане“ (точна ширина, без мащабиране) */}
        <div ref={measureRef} className="apdf-measure" aria-hidden="true">
          <div data-flow="1" className="apdf-page-content" style={{ width: CONTENT_W }}>
            <PdfFlow d={flowData} />
          </div>
          <div data-tpl="runhead" style={{ width: CONTENT_W }}>
            <PdfRunningHeader code={flowData.code} title={title} />
          </div>
          <div data-tpl="footer" style={{ width: CONTENT_W }}>
            <PdfFooter code={flowData.code} version={version} />
          </div>
        </div>
      </div>
    </div>
  );
}
