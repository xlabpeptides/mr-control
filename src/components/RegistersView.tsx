'use client';
import { useMemo, useState } from 'react';
import type {
  InvoiceAuditFlag,
  InvoicePaymentStatus,
  InvoiceRecord,
  InvoiceSiteAllocation,
  MachineConditionStatus,
  MachineRecord,
  RegisterKind,
  Site,
  SubcontractorInspectionStatus,
  SubcontractorMaterialMode,
  SubcontractorRecord,
  SupplierContractStatus,
  SupplierRecord,
} from '@/lib/types';
import {
  createRegisterRecord,
  deleteRegisterRecord,
  nextRegisterCode,
  updateRegisterRecord,
  useInvoices,
  useMachines,
  useOffice,
  useSubcontractors,
  useSuppliers,
} from '@/lib/store';
import { Field, Segmented } from './ui';

const TODAY = () => new Date().toISOString().slice(0, 10);

function fmtEur(n: number | undefined | null): string {
  const val = Number(n ?? 0);
  if (!Number.isFinite(val)) return '0.00 €';
  return `${val.toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function fmtDateBg(iso?: string): string {
  if (!iso) return '—';
  const parts = iso.split('-');
  if (parts.length === 3) return `${parts[2]}.${parts[1]}.${parts[0]}`;
  return iso;
}

/* UTF-8 with BOM (\uFEFF) CSV downloader for Microsoft Excel Cyrillic compatibility */
function downloadExcelCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const escapeCell = (v: string | number) => {
    const s = String(v ?? '');
    if (/[",\r\n;]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return `"${s}"`;
  };
  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ];
  const csvWithBom = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvWithBom], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

/* Smart relational <select> component that lists dynamic options + allows adding a custom value */
function SmartSelect({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
}) {
  const isKnown = useMemo(
    () => !value || options.some((o) => o.value === value),
    [options, value]
  );
  const [customMode, setCustomMode] = useState(!isKnown);

  if (customMode) {
    return (
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder ?? 'Въведи стойност…'}
        />
        {options.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            title="Избери от списъка"
            onClick={() => {
              setCustomMode(false);
              if (!options.some((o) => o.value === value)) {
                onChange(options[0]?.value ?? '');
              }
            }}
          >
            ▾ Списък
          </button>
        )}
      </div>
    );
  }

  return (
    <select
      className="input"
      value={value}
      onChange={(e) => {
        if (e.target.value === '__CUSTOM__') {
          setCustomMode(true);
          onChange('');
        } else {
          onChange(e.target.value);
        }
      }}
    >
      <option value="">{placeholder ?? '— Избери от списъка —'}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      <option value="__CUSTOM__">＋ Въведи нов / друг…</option>
    </select>
  );
}

const SUPPLIER_STATUS_META: Record<SupplierContractStatus, { label: string; short: string; cls: string }> = {
  active: { label: 'Активен рамков договор', short: 'Активен договор', cls: 'reg-badge-green' },
  negotiation: { label: 'В процес на оферта / договаряне', short: 'В договаряне', cls: 'reg-badge-amber' },
  none: { label: 'Без рамков договор (свободни цени)', short: 'Без договор', cls: 'reg-badge-gray' },
  blocked: { label: 'Блокиран / Завишени цени', short: 'Блокиран', cls: 'reg-badge-red' },
};

const INVOICE_STATUS_META: Record<InvoicePaymentStatus, { label: string; short: string; cls: string }> = {
  blocked: { label: 'Блокиран със Стоп-сигнал', short: 'Стоп-сигнал', cls: 'reg-badge-red' },
  urgent: { label: 'Спешна за плащане', short: 'Спешна', cls: 'reg-badge-orange' },
  approved: { label: 'Одобрена за плащане', short: 'Одобрена', cls: 'reg-badge-blue' },
  paid: { label: 'Платена на дата', short: 'Платена', cls: 'reg-badge-green' },
};

const INVOICE_AUDIT_FLAG_META: Record<InvoiceAuditFlag, string> = {
  standard: 'Стандартна проверена поръчка',
  small_50_100: 'Дребна фактура 50–100 € (налична в ЦС)',
  bypassed_pto: 'Прескочила ПТО (директно в Счетоводство)',
  consolidated_multi_site: 'Сборна фактура (за 3–4 обекта)',
  urgent_list: 'Подадена в списък „Спешни плащания“',
};

const MACHINE_STATUS_META: Record<MachineConditionStatus, { label: string; cls: string }> = {
  working: { label: 'Изправна', cls: 'reg-badge-green' },
  service: { label: 'В сервиз', cls: 'reg-badge-amber' },
  missing: { label: 'Липсва / За удръжка', cls: 'reg-badge-red' },
};

const SUB_MAT_MODE_META: Record<SubcontractorMaterialMode, string> = {
  their_materials: 'С техни материали',
  our_materials: 'Само труд (наши материали)',
  mixed: 'Смесен (наши основни + техни консумативи)',
};

const SUB_INSP_META: Record<SubcontractorInspectionStatus, { label: string; cls: string }> = {
  approved: { label: 'Потвърден етап по Акт 19', cls: 'reg-badge-green' },
  incomplete_cut: { label: 'Незавършен етап – За орязване', cls: 'reg-badge-red' },
  deduct_materials: { label: 'Ползвани наши материали – За удръжка', cls: 'reg-badge-amber' },
};

const MATERIAL_GROUPS = [
  'Арматура и заготовки',
  'Бетон и разтвори',
  'Кабели и макари (Ел.)',
  'Медни и ППР тръби (ВиК / ОВК)',
  'Сухо строителство, лепила и смеси',
  'Топлоизолация и вата',
  'Дървен материал и кофраж',
  'Врати, дограма и обков',
  'Крепежи, дискове и консумативи',
  'Машини и инструменти',
  'Извозване на строителен боклук / скрап',
  'Други строителни материали',
];

export const REGISTER_TABS: {
  id: RegisterKind;
  prefix: string;
  displayCode: string;
  num: string;
  short: string;
  title: string;
  subtitle: string;
}[] = [
  {
    id: 'suppliers',
    prefix: 'SUP',
    displayCode: 'ДСТ',
    num: 'Таблица 1',
    short: 'Доставчици и Цени',
    title: '1. Каталог, Доставчици, Баери и Ценово огледало',
    subtitle: 'Групи материали, отговорен баер в ПТО, мерни единици и реални покупни цени в €',
  },
  {
    id: 'invoices',
    prefix: 'INV',
    displayCode: 'ФКТ',
    num: 'Таблица 2',
    short: 'Заявки и Фактури',
    title: '2. Проследени заявки, Сборни и Спешни фактури',
    subtitle: 'Засечени дребни фактури (50–100 €), сборни фактури по обекти, разписки и Стоп-сигнали',
  },
  {
    id: 'machines',
    prefix: 'MACH',
    displayCode: 'ДМА',
    num: 'Таблица 3',
    short: 'Машини и ДМА (Сер. №)',
    title: '3. Машини и ДМА по фабрични серийни номера',
    subtitle: 'Опис от обектите, ЦС и ПТО с фабричен сериен номер, покупна цена, гаранции, ремонти и МОЛ/бригада',
  },
  {
    id: 'subcontractors',
    prefix: 'SUB',
    displayCode: 'ПДЗ',
    num: 'Таблица 4',
    short: 'Подизпълнители (Акт 19)',
    title: '4. Подизпълнители, Договори и Удръжки по Акт 19',
    subtitle: 'Чии са материалите по договор, взети палета/ролки от наш склад и визуален оглед по етажи',
  },
];

/* ==================== 1. SUPPLIER & PRICE MIRROR MODAL ==================== */
function SupplierModal({
  uid,
  existing,
  allItems,
  buyerOptions,
  onClose,
}: {
  uid: string;
  existing?: SupplierRecord;
  allItems: SupplierRecord[];
  buyerOptions: { value: string; label: string }[];
  onClose: () => void;
}) {
  const defaultCode = useMemo(() => nextRegisterCode('suppliers', allItems), [allItems]);
  const [code, setCode] = useState(existing?.code ?? defaultCode);
  const [companyName, setCompanyName] = useState(existing?.companyName ?? '');
  const [eik, setEik] = useState(existing?.eik ?? '');
  const [registrationDate, setRegistrationDate] = useState(existing?.registrationDate ?? TODAY());
  const [manager, setManager] = useState(existing?.manager ?? '');
  const [mainBuyerPto, setMainBuyerPto] = useState(existing?.mainBuyerPto ?? '');
  const [materialGroup, setMaterialGroup] = useState(existing?.materialGroup ?? MATERIAL_GROUPS[0]);
  const [unitMeasure, setUnitMeasure] = useState(existing?.unitMeasure ?? 'пале = бройки');
  const [refPriceStr, setRefPriceStr] = useState(
    existing?.referencePriceEur !== undefined ? String(existing.referencePriceEur) : ''
  );
  const [frameworkStatus, setFrameworkStatus] = useState<SupplierContractStatus>(
    existing?.frameworkStatus ?? 'active'
  );
  const [notes, setNotes] = useState(existing?.notes ?? '');

  const save = () => {
    const cleanCode = code.trim().toUpperCase();
    const cleanName = companyName.trim();
    if (!cleanCode) return alert('Въведи код на доставчик (напр. SUP-001)');
    if (!cleanName) return alert('Въведи име на фирма');

    const payload: Omit<SupplierRecord, 'id' | 'createdAt' | 'updatedAt'> = {
      code: cleanCode,
      companyName: cleanName,
      eik: eik.trim(),
      registrationDate,
      manager: manager.trim(),
      mainBuyerPto: mainBuyerPto.trim(),
      materialGroup: materialGroup.trim(),
      unitMeasure: unitMeasure.trim(),
      referencePriceEur: +(parseFloat(refPriceStr.replace(',', '.')) || 0).toFixed(2),
      frameworkStatus,
      notes: notes.trim(),
    };

    if (existing) {
      updateRegisterRecord<SupplierRecord>(uid, 'suppliers', existing.id, payload);
    } else {
      createRegisterRecord<SupplierRecord>(uid, 'suppliers', payload);
    }
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet reg-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">
          {existing ? `Редакция на доставчик (${existing.code})` : '＋ Нов доставчик / Ценово огледало'}
        </h2>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Код на доставчик</span>
            <input
              className="input reg-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="SUP-001"
            />
          </label>
          <label className="field">
            <span className="field-label">Дата на регистрация</span>
            <input
              className="input"
              type="date"
              value={registrationDate}
              onChange={(e) => setRegistrationDate(e.target.value)}
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field" style={{ flex: '2 1 220px' }}>
            <span className="field-label">Име на фирма *</span>
            <input
              className="input"
              autoFocus={!existing}
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="напр. Хидробетон ООД"
            />
          </label>
          <label className="field" style={{ flex: '1 1 130px' }}>
            <span className="field-label">ЕИК / Булстат</span>
            <input
              className="input"
              inputMode="numeric"
              value={eik}
              onChange={(e) => setEik(e.target.value)}
              placeholder="204512890"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Група материали (Номенклатура)</span>
            <SmartSelect
              value={materialGroup}
              onChange={setMaterialGroup}
              options={MATERIAL_GROUPS.map((g) => ({ value: g, label: g }))}
              placeholder="Избери група материали…"
            />
          </label>
          <label className="field">
            <span className="field-label">Основен баер в ПТО</span>
            <SmartSelect
              value={mainBuyerPto}
              onChange={setMainBuyerPto}
              options={buyerOptions}
              placeholder="Избери или добави баер в ПТО…"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Мерна единица (Стандарт за ERP)</span>
            <SmartSelect
              value={unitMeasure}
              onChange={setUnitMeasure}
              options={[
                { value: 'пале = бройки', label: 'пале = бройки (торби/листове)' },
                { value: 'ролка/макара = метри', label: 'ролка / макара = метри (кабели/тръби)' },
                { value: 'тон (кантарна бележка)', label: 'тон (арматура / скрап)' },
                { value: 'куб.м (м³)', label: 'куб.м (бетон / дървен материал)' },
                { value: 'брой / комплект', label: 'брой / комплект (врати / машини)' },
                { value: 'курс (контейнер)', label: 'курс (строителен боклук)' },
              ]}
            />
          </label>
          <label className="field">
            <span className="field-label">Референтна ед. цена в € (Ценово огледало)</span>
            <input
              className="input"
              inputMode="decimal"
              value={refPriceStr}
              onChange={(e) => setRefPriceStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">Управител / Контакт</span>
          <input
            className="input"
            value={manager}
            onChange={(e) => setManager(e.target.value)}
            placeholder="Име и телефон"
          />
        </label>

        <span className="field-label">Статус на рамков договор</span>
        <div className="reg-status-grid">
          {(Object.keys(SUPPLIER_STATUS_META) as SupplierContractStatus[]).map((st) => (
            <button
              key={st}
              type="button"
              className={`reg-status-opt ${SUPPLIER_STATUS_META[st].cls} ${frameworkStatus === st ? 'active' : ''}`}
              onClick={() => setFrameworkStatus(st)}
            >
              {SUPPLIER_STATUS_META[st].label}
            </button>
          ))}
        </div>

        <Field
          multiline
          label="Бележки, търговски отстъпки и ценови сравнения"
          placeholder="Договорени отстъпки, сравнение с пазарна цена на директен вносител…"
          value={notes}
          onCommit={(v) => setNotes(v)}
        />

        <div className="sheet-actions">
          {existing && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                if (confirm(`Изтриване на доставчик ${existing.code} – „${existing.companyName}“?`)) {
                  deleteRegisterRecord(uid, 'suppliers', existing.id);
                  onClose();
                }
              }}
            >
              Изтрий
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            Отказ
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            {existing ? 'Запази промените' : 'Запиши в Таблица 1'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 2. INVOICE MODAL ==================== */
function InvoiceModal({
  uid,
  existing,
  allItems,
  supplierOptions,
  buyerOptions,
  siteOptions,
  onClose,
}: {
  uid: string;
  existing?: InvoiceRecord;
  allItems: InvoiceRecord[];
  supplierOptions: { value: string; label: string }[];
  buyerOptions: { value: string; label: string }[];
  siteOptions: { value: string; label: string }[];
  onClose: () => void;
}) {
  const defaultCode = useMemo(() => nextRegisterCode('invoices', allItems), [allItems]);
  const [code, setCode] = useState(existing?.code ?? defaultCode);
  const [receivedDate, setReceivedDate] = useState(existing?.receivedDate ?? TODAY());
  const [supplierName, setSupplierName] = useState(existing?.supplierName ?? (supplierOptions[0]?.value ?? ''));
  const [invoiceNumber, setInvoiceNumber] = useState(existing?.invoiceNumber ?? '');
  const [buyerPto, setBuyerPto] = useState(existing?.buyerPto ?? '');
  const [auditFlag, setAuditFlag] = useState<InvoiceAuditFlag>(existing?.auditFlag ?? 'standard');
  const [deliveryReceiptStatus, setDeliveryReceiptStatus] = useState<'confirmed' | 'missing' | 'partial'>(
    existing?.deliveryReceiptStatus ?? 'confirmed'
  );
  const [totalStr, setTotalStr] = useState(
    existing?.totalAmountEur !== undefined ? String(existing.totalAmountEur) : ''
  );
  const [allocations, setAllocations] = useState<{ siteName: string; amountStr: string }[]>(() => {
    if (existing?.siteAllocations?.length) {
      return existing.siteAllocations.map((a) => ({
        siteName: a.siteName,
        amountStr: String(a.amountEur),
      }));
    }
    return [{ siteName: siteOptions[0]?.value ?? '', amountStr: '' }];
  });
  const [status, setStatus] = useState<InvoicePaymentStatus>(existing?.status ?? 'approved');
  const [paidDate, setPaidDate] = useState(existing?.paidDate ?? TODAY());
  const [notes, setNotes] = useState(existing?.notes ?? '');

  const totalNum = parseFloat(totalStr.replace(',', '.')) || 0;
  const allocatedSum = allocations.reduce(
    (s, a) => s + (parseFloat(a.amountStr.replace(',', '.')) || 0),
    0
  );
  const remainder = +(totalNum - allocatedSum).toFixed(2);

  const updateAlloc = (idx: number, patch: Partial<{ siteName: string; amountStr: string }>) => {
    setAllocations((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const fillRemainderTo = (idx: number) => {
    const othersSum = allocations.reduce(
      (s, a, i) => (i === idx ? s : s + (parseFloat(a.amountStr.replace(',', '.')) || 0)),
      0
    );
    const rem = Math.max(0, +(totalNum - othersSum).toFixed(2));
    updateAlloc(idx, { amountStr: rem ? String(rem) : '' });
  };

  const save = () => {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return alert('Въведи код на документа (напр. INV-001)');
    if (!supplierName.trim()) return alert('Избери или въведи доставчик');
    if (!invoiceNumber.trim()) return alert('Въведи номер на фактура');

    const cleanedAllocs: InvoiceSiteAllocation[] = allocations
      .filter((a) => a.siteName.trim() || parseFloat(a.amountStr.replace(',', '.')) > 0)
      .map((a, _idx, arr) => {
        let amt = parseFloat(a.amountStr.replace(',', '.')) || 0;
        if (arr.length === 1 && amt === 0 && totalNum > 0) {
          amt = totalNum;
        }
        return {
          siteName: a.siteName.trim() || 'Неразпределен обект',
          amountEur: +amt.toFixed(2),
        };
      });

    const payload: Omit<InvoiceRecord, 'id' | 'createdAt' | 'updatedAt'> = {
      code: cleanCode,
      receivedDate,
      supplierName: supplierName.trim(),
      invoiceNumber: invoiceNumber.trim(),
      buyerPto: buyerPto.trim(),
      auditFlag,
      deliveryReceiptStatus,
      totalAmountEur: +totalNum.toFixed(2),
      siteAllocations: cleanedAllocs,
      status,
      paidDate: status === 'paid' ? paidDate : '',
      notes: notes.trim(),
    };

    if (existing) {
      updateRegisterRecord<InvoiceRecord>(uid, 'invoices', existing.id, payload);
    } else {
      createRegisterRecord<InvoiceRecord>(uid, 'invoices', payload);
    }
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet reg-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">
          {existing ? `Редакция на фактура (${existing.code})` : '＋ Проследена заявка / Входяща фактура'}
        </h2>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Код на документ</span>
            <input
              className="input reg-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="INV-001"
            />
          </label>
          <label className="field">
            <span className="field-label">Дата на получаване</span>
            <input
              className="input"
              type="date"
              value={receivedDate}
              onChange={(e) => setReceivedDate(e.target.value)}
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field" style={{ flex: '2 1 210px' }}>
            <span className="field-label">Доставчик (от Таблица 1 Доставчици) *</span>
            <SmartSelect
              value={supplierName}
              onChange={setSupplierName}
              options={supplierOptions}
              placeholder="— Избери доставчик —"
            />
          </label>
          <label className="field" style={{ flex: '1 1 140px' }}>
            <span className="field-label">Номер на фактура *</span>
            <input
              className="input"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="0000123456"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Отговорен баер в ПТО</span>
            <SmartSelect
              value={buyerPto}
              onChange={setBuyerPto}
              options={buyerOptions}
              placeholder="— Избери баер в ПТО —"
            />
          </label>
          <label className="field">
            <span className="field-label">Обща сума на фактурата (€) *</span>
            <input
              className="input reg-eur-input"
              inputMode="decimal"
              value={totalStr}
              onChange={(e) => setTotalStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Категория проверка (по Стандарта)</span>
            <select
              className="input"
              value={auditFlag}
              onChange={(e) => setAuditFlag(e.target.value as InvoiceAuditFlag)}
            >
              {(Object.keys(INVOICE_AUDIT_FLAG_META) as InvoiceAuditFlag[]).map((k) => (
                <option key={k} value={k}>
                  {INVOICE_AUDIT_FLAG_META[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Стокова разписка на обекта</span>
            <select
              className="input"
              value={deliveryReceiptStatus}
              onChange={(e) => setDeliveryReceiptStatus(e.target.value as 'confirmed' | 'missing' | 'partial')}
            >
              <option value="confirmed">Налична и сверена на терен / CCTV</option>
              <option value="partial">Частично доставена / Разлика в палета</option>
              <option value="missing">Липсва разписка / Недоставена стока!</option>
            </select>
          </label>
        </div>

        {/* Site Allocation Block with Relational Site Dropdown */}
        <div className="reg-alloc-box">
          <div className="reg-alloc-head">
            <span className="field-label" style={{ margin: 0 }}>
              Разпределение на сумата по обекти (Автоматично от Одитирани обекти)
            </span>
            {totalNum > 0 && (
              <span className={`reg-alloc-balance ${Math.abs(remainder) < 0.01 ? 'ok' : 'warn'}`}>
                {Math.abs(remainder) < 0.01
                  ? '✓ Разпределено 100%'
                  : remainder > 0
                    ? `Остатък: ${fmtEur(remainder)}`
                    : `Надвишено с ${fmtEur(Math.abs(remainder))}`}
              </span>
            )}
          </div>

          {allocations.map((al, idx) => (
            <div key={idx} className="reg-alloc-row">
              <div style={{ flex: '2 1 190px' }}>
                <SmartSelect
                  value={al.siteName}
                  onChange={(v) => updateAlloc(idx, { siteName: v })}
                  options={siteOptions}
                  placeholder="— Избери обект —"
                />
              </div>
              <input
                className="input"
                inputMode="decimal"
                value={al.amountStr}
                onChange={(e) => updateAlloc(idx, { amountStr: e.target.value })}
                placeholder="Сума €"
                style={{ flex: '1 1 100px' }}
              />
              {totalNum > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => fillRemainderTo(idx)}
                >
                  Остатък
                </button>
              )}
              {allocations.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setAllocations((p) => p.filter((_, i) => i !== idx))}
                >
                  ✕
                </button>
              )}
            </div>
          ))}

          <button
            type="button"
            className="btn btn-sm btn-dashed"
            style={{ marginTop: 6, marginBottom: 0 }}
            onClick={() =>
              setAllocations((p) => [...p, { siteName: siteOptions[0]?.value ?? '', amountStr: '' }])
            }
          >
            ＋ Добави още един обект (за сборна фактура)
          </button>
        </div>

        <span className="field-label">Статус на плащане / Стоп-сигнал</span>
        <div className="reg-status-grid">
          {(Object.keys(INVOICE_STATUS_META) as InvoicePaymentStatus[]).map((st) => (
            <button
              key={st}
              type="button"
              className={`reg-status-opt ${INVOICE_STATUS_META[st].cls} ${status === st ? 'active' : ''}`}
              onClick={() => setStatus(st)}
            >
              {INVOICE_STATUS_META[st].label}
            </button>
          ))}
        </div>

        {status === 'paid' && (
          <label className="field">
            <span className="field-label">Платена на дата</span>
            <input
              className="input"
              type="date"
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
            />
          </label>
        )}

        <Field
          multiline
          label="Констатации от проверка на фактурата / CCTV / Склад"
          placeholder="Резултат от проверка по редове, камери на вход, наличност в Централен склад…"
          value={notes}
          onCommit={(v) => setNotes(v)}
        />

        <div className="sheet-actions">
          {existing && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                if (confirm(`Изтриване на фактура ${existing.code} (№ ${existing.invoiceNumber})?`)) {
                  deleteRegisterRecord(uid, 'invoices', existing.id);
                  onClose();
                }
              }}
            >
              Изтрий
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            Отказ
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            {existing ? 'Запази промените' : 'Запиши в Таблица 2'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 3. MACHINE / DMA MODAL ==================== */
function MachineModal({
  uid,
  existing,
  allItems,
  supplierOptions,
  siteOptions,
  sites,
  subcontractors,
  onClose,
}: {
  uid: string;
  existing?: MachineRecord;
  allItems: MachineRecord[];
  supplierOptions: { value: string; label: string }[];
  siteOptions: { value: string; label: string }[];
  sites: Site[] | null;
  subcontractors: SubcontractorRecord[];
  onClose: () => void;
}) {
  const defaultCode = useMemo(() => nextRegisterCode('machines', allItems), [allItems]);
  const [code, setCode] = useState(existing?.code ?? defaultCode);
  const [serialNumber, setSerialNumber] = useState(existing?.serialNumber ?? '');
  const [name, setName] = useState(existing?.name ?? '');
  const [purchaseDate, setPurchaseDate] = useState(existing?.purchaseDate ?? TODAY());
  const [supplierName, setSupplierName] = useState(existing?.supplierName ?? '');
  const [priceStr, setPriceStr] = useState(
    existing?.purchasePriceEur !== undefined ? String(existing.purchasePriceEur) : ''
  );
  const [repairCostStr, setRepairCostStr] = useState(
    existing?.totalRepairCostEur !== undefined ? String(existing.totalRepairCostEur) : '0'
  );
  const [warrantyEndDate, setWarrantyEndDate] = useState(existing?.warrantyEndDate ?? '');
  const [currentSite, setCurrentSite] = useState(
    existing?.currentSite ?? (siteOptions[0]?.value ?? 'Централен склад')
  );
  const [responsiblePerson, setResponsiblePerson] = useState(existing?.responsiblePerson ?? '');
  const [conditionStatus, setConditionStatus] = useState<MachineConditionStatus>(
    existing?.conditionStatus ?? 'working'
  );
  const [serviceHistory, setServiceHistory] = useState(existing?.serviceHistory ?? '');

  /* Dynamically build Responsible Person / Brigade options from the selected Site's audited people & subcontractors! */
  const personOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const add = (val: string, label: string) => {
      if (val && !opts.some((o) => o.value === val)) opts.push({ value: val, label });
    };

    const matchedSite = (sites ?? []).find((s) => s.name === currentSite);
    if (matchedSite) {
      if (matchedSite.storekeeper?.name?.trim()) {
        const n = matchedSite.storekeeper.name.trim();
        add(`${n} (Склададжия)`, `${n} – Склададжия на ${matchedSite.name}`);
      }
      (matchedSite.techLeads ?? []).forEach((tl) => {
        if (tl.name?.trim()) {
          const n = tl.name.trim();
          add(`${n} (Техн. р-л)`, `${n} – Технически р-л на ${matchedSite.name}`);
        }
      });
      (matchedSite.others ?? []).forEach((o) => {
        if (o.name?.trim()) {
          const n = o.name.trim();
          add(`${n} (${o.role || 'Обект'})`, `${n} – ${o.role || 'Лице на обекта'}`);
        }
      });
    }

    subcontractors
      .filter((sc) => !currentSite || sc.siteName === currentSite)
      .forEach((sc) => {
        add(
          `${sc.companyOrBrigade} (${sc.code})`,
          `Бригада/Фирма: ${sc.companyOrBrigade} (${sc.siteName})`
        );
      });

    (sites ?? []).forEach((s) => {
      if (s.storekeeper?.name?.trim()) {
        const n = s.storekeeper.name.trim();
        add(`${n} (Склададжия)`, `${n} – Склададжия (${s.name})`);
      }
      (s.techLeads ?? []).forEach((tl) => {
        if (tl.name?.trim()) {
          const n = tl.name.trim();
          add(`${n} (Техн. р-л)`, `${n} – ТР (${s.name})`);
        }
      });
    });

    return opts;
  }, [sites, subcontractors, currentSite]);

  const save = () => {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return alert('Въведи инвентарен код (напр. MACH-001)');
    if (!name.trim()) return alert('Въведи наименование на машината / ДМА');

    const payload: Omit<MachineRecord, 'id' | 'createdAt' | 'updatedAt'> = {
      code: cleanCode,
      serialNumber: serialNumber.trim(),
      name: name.trim(),
      purchaseDate,
      supplierName: supplierName.trim(),
      purchasePriceEur: +(parseFloat(priceStr.replace(',', '.')) || 0).toFixed(2),
      totalRepairCostEur: +(parseFloat(repairCostStr.replace(',', '.')) || 0).toFixed(2),
      warrantyEndDate,
      currentSite: currentSite.trim(),
      responsiblePerson: responsiblePerson.trim(),
      conditionStatus,
      serviceHistory: serviceHistory.trim(),
    };

    if (existing) {
      updateRegisterRecord<MachineRecord>(uid, 'machines', existing.id, payload);
    } else {
      createRegisterRecord<MachineRecord>(uid, 'machines', payload);
    }
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet reg-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">
          {existing ? `Редакция на ДМА (${existing.code})` : '＋ Нова машина / ДМА по Сериен №'}
        </h2>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Инвентарен код (за QR стикер)</span>
            <input
              className="input reg-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="MACH-001"
            />
          </label>
          <label className="field">
            <span className="field-label">Фабричен Сериен № на металната табелка *</span>
            <input
              className="input"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              placeholder="напр. SN-8849201"
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">Наименование / Марка и модел *</span>
          <input
            className="input"
            autoFocus={!existing}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="напр. Перфоратор Hilti TE 60-ATC / Лазер"
          />
        </label>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Доставчик (от Таблица 1)</span>
            <SmartSelect
              value={supplierName}
              onChange={setSupplierName}
              options={supplierOptions}
              placeholder="— Избери доставчик —"
            />
          </label>
          <label className="field">
            <span className="field-label">Покупна цена на нова (€)</span>
            <input
              className="input"
              inputMode="decimal"
              value={priceStr}
              onChange={(e) => setPriceStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Дата на покупка</span>
            <input
              className="input"
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Крайна дата на гаранция</span>
            <input
              className="input"
              type="date"
              value={warrantyEndDate}
              onChange={(e) => setWarrantyEndDate(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Сума досегашни ремонти (€)</span>
            <input
              className="input"
              inputMode="decimal"
              value={repairCostStr}
              onChange={(e) => setRepairCostStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Текущ обект (Автоматично от Одитирани обекти)</span>
            <SmartSelect
              value={currentSite}
              onChange={setCurrentSite}
              options={[
                ...siteOptions,
                { value: 'Сервизна база (В ремонт)', label: 'Сервизна база (В ремонт)' },
              ]}
              placeholder="— Избери обект / склад —"
            />
          </label>
          <label className="field">
            <span className="field-label">Отговорно лице / МОЛ / Бригада (от обекта)</span>
            <SmartSelect
              value={responsiblePerson}
              onChange={setResponsiblePerson}
              options={personOptions}
              placeholder="— Избери ТР, Склададжия или Бригада —"
            />
          </label>
        </div>

        <span className="field-label">Техническо състояние и наличност</span>
        <Segmented
          value={conditionStatus}
          onChange={(v) => v && setConditionStatus(v)}
          options={[
            { v: 'working', label: 'Изправна в склада', cls: 'st-yes' },
            { v: 'service', label: 'В сервиз', cls: 'st-partial' },
            { v: 'missing', label: 'Липсва (За удръжка от бригада)', cls: 'st-problem' },
          ]}
        />

        <Field
          multiline
          label="Сервизна история и констатации при проверка"
          placeholder="Заличени стари номера, при коя бригада нощува, проверка на гаранция преди платен ремонт…"
          value={serviceHistory}
          onCommit={(v) => setServiceHistory(v)}
        />

        <div className="sheet-actions">
          {existing && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                if (confirm(`Изтриване на машина ${existing.code} – „${existing.name}“?`)) {
                  deleteRegisterRecord(uid, 'machines', existing.id);
                  onClose();
                }
              }}
            >
              Изтрий
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            Отказ
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            {existing ? 'Запази промените' : 'Запиши в Таблица 3'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 4. SUBCONTRACTOR MODAL ==================== */
function SubcontractorModal({
  uid,
  existing,
  allItems,
  siteOptions,
  onClose,
}: {
  uid: string;
  existing?: SubcontractorRecord;
  allItems: SubcontractorRecord[];
  siteOptions: { value: string; label: string }[];
  onClose: () => void;
}) {
  const defaultCode = useMemo(() => nextRegisterCode('subcontractors', allItems), [allItems]);
  const [code, setCode] = useState(existing?.code ?? defaultCode);
  const [companyOrBrigade, setCompanyOrBrigade] = useState(existing?.companyOrBrigade ?? '');
  const [siteName, setSiteName] = useState(existing?.siteName ?? (siteOptions[0]?.value ?? ''));
  const [contractNumber, setContractNumber] = useState(existing?.contractNumber ?? '');
  const [materialMode, setMaterialMode] = useState<SubcontractorMaterialMode>(
    existing?.materialMode ?? 'their_materials'
  );
  const [inspectionStatus, setInspectionStatus] = useState<SubcontractorInspectionStatus>(
    existing?.inspectionStatus ?? 'approved'
  );
  const [deductionsStr, setDeductionsStr] = useState(
    existing?.accumulatedDeductionsEur !== undefined ? String(existing.accumulatedDeductionsEur) : ''
  );
  const [actedStr, setActedStr] = useState(
    existing?.totalActedEur !== undefined ? String(existing.totalActedEur) : ''
  );
  const [notes, setNotes] = useState(existing?.notes ?? '');

  const actedNum = parseFloat(actedStr.replace(',', '.')) || 0;
  const dedNum = parseFloat(deductionsStr.replace(',', '.')) || 0;
  const netPayable = +(actedNum - dedNum).toFixed(2);

  const save = () => {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return alert('Въведи код на подизпълнител (напр. SUB-001)');
    if (!companyOrBrigade.trim()) return alert('Въведи име на фирма / бригада');

    const payload: Omit<SubcontractorRecord, 'id' | 'createdAt' | 'updatedAt'> = {
      code: cleanCode,
      companyOrBrigade: companyOrBrigade.trim(),
      siteName: siteName.trim(),
      contractNumber: contractNumber.trim(),
      materialMode,
      inspectionStatus,
      accumulatedDeductionsEur: +dedNum.toFixed(2),
      totalActedEur: +actedNum.toFixed(2),
      notes: notes.trim(),
    };

    if (existing) {
      updateRegisterRecord<SubcontractorRecord>(uid, 'subcontractors', existing.id, payload);
    } else {
      createRegisterRecord<SubcontractorRecord>(uid, 'subcontractors', payload);
    }
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet reg-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">
          {existing ? `Редакция на подизпълнител (${existing.code})` : '＋ Нов подизпълнител (Договор и Акт 19)'}
        </h2>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Код на подизпълнител</span>
            <input
              className="input reg-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="SUB-001"
            />
          </label>
          <label className="field">
            <span className="field-label">Номер и дата на договор</span>
            <input
              className="input"
              value={contractNumber}
              onChange={(e) => setContractNumber(e.target.value)}
              placeholder="напр. Д-2026-045"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field" style={{ flex: '2 1 210px' }}>
            <span className="field-label">Име на фирма / Бригада *</span>
            <input
              className="input"
              autoFocus={!existing}
              value={companyOrBrigade}
              onChange={(e) => setCompanyOrBrigade(e.target.value)}
              placeholder="напр. СтройКофраж ЕООД / Бригада Асен"
            />
          </label>
          <label className="field" style={{ flex: '1 1 170px' }}>
            <span className="field-label">Строителен обект (от Одитирани обекти)</span>
            <SmartSelect
              value={siteName}
              onChange={setSiteName}
              options={siteOptions}
              placeholder="— Избери обект —"
            />
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Условия по договор (Чии са материалите)</span>
            <select
              className="input"
              value={materialMode}
              onChange={(e) => setMaterialMode(e.target.value as SubcontractorMaterialMode)}
            >
              {(Object.keys(SUB_MAT_MODE_META) as SubcontractorMaterialMode[]).map((m) => (
                <option key={m} value={m}>
                  {SUB_MAT_MODE_META[m]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Визуален оглед по етажи при Акт 19</span>
            <select
              className="input"
              value={inspectionStatus}
              onChange={(e) => setInspectionStatus(e.target.value as SubcontractorInspectionStatus)}
            >
              {(Object.keys(SUB_INSP_META) as SubcontractorInspectionStatus[]).map((k) => (
                <option key={k} value={k}>
                  {SUB_INSP_META[k].label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Актувано сумарно по Акт 19 (€)</span>
            <input
              className="input reg-eur-input"
              inputMode="decimal"
              value={actedStr}
              onChange={(e) => setActedStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <label className="field">
            <span className="field-label">Акумулирани наши материали / удръжки (€)</span>
            <input
              className="input reg-eur-input"
              inputMode="decimal"
              value={deductionsStr}
              onChange={(e) => setDeductionsStr(e.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <div className={`reg-net-preview ${netPayable < 0 ? 'danger' : ''}`}>
          <span>Чиста сума за разплащане след удръжки (Нето по Акт 19):</span>
          <strong>{fmtEur(netPayable)}</strong>
        </div>

        <Field
          multiline
          label="Констатирани взети материали/машини от наш склад и бележки от оглед"
          placeholder="Взети палета лепило, ролки кабели, дискове, незавършени етажи при актуване…"
          value={notes}
          onCommit={(v) => setNotes(v)}
        />

        <div className="sheet-actions">
          {existing && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                if (confirm(`Изтриване на подизпълнител ${existing.code} – „${existing.companyOrBrigade}“?`)) {
                  deleteRegisterRecord(uid, 'subcontractors', existing.id);
                  onClose();
                }
              }}
            >
              Изтрий
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>
            Отказ
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            {existing ? 'Запази промените' : 'Запиши в Таблица 4'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==================== MAIN REGISTERS VIEW ==================== */
export function RegistersView({
  uid,
  sites,
  initialTab,
}: {
  uid: string;
  sites: Site[] | null;
  initialTab?: string;
}) {
  const validTab = (t?: string): RegisterKind =>
    t === 'invoices' ||
    t === 'machines' ||
    t === 'subcontractors' ||
    t === 'suppliers'
      ? t
      : 'suppliers';

  const activeTab = validTab(initialTab);
  const switchTab = (k: RegisterKind) => {
    setSearch('');
    setStatusFilter('all');
    window.location.assign(`#/registers/${k}`);
  };

  const suppliers = useSuppliers(uid);
  const invoices = useInvoices(uid);
  const machines = useMachines(uid);
  const subcontractors = useSubcontractors(uid);
  const office = useOffice(uid);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<
    SupplierRecord | InvoiceRecord | MachineRecord | SubcontractorRecord | undefined
  >(undefined);

  /* --- Dynamic Relational Options pulled automatically from audited sites, office & registers --- */
  const siteOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const add = (name: string, tag?: string) => {
      const clean = name.trim();
      if (clean && !opts.some((o) => o.value === clean)) {
        opts.push({ value: clean, label: tag ? `${clean} (${tag})` : clean });
      }
    };
    (sites ?? []).forEach((s) => {
      add(s.name, s.type === 'Централен склад' ? 'Склад' : s.stage);
    });
    add('Централен склад', 'ЦС');
    return opts;
  }, [sites]);

  const supplierOptions = useMemo(
    () =>
      suppliers.map((s) => ({
        value: s.companyName,
        label: `${s.code} · ${s.companyName}${s.materialGroup ? ` (${s.materialGroup})` : ''}`,
      })),
    [suppliers]
  );

  const buyerOptions = useMemo(() => {
    const set = new Set<string>();
    suppliers.forEach((s) => {
      if (s.mainBuyerPto?.trim()) set.add(s.mainBuyerPto.trim());
    });
    invoices.forEach((i) => {
      if (i.buyerPto?.trim()) set.add(i.buyerPto.trim());
    });
    Object.values(office.answers ?? {}).forEach((a) => {
      if (a.owner?.trim()) set.add(a.owner.trim());
    });
    return Array.from(set).map((b) => ({ value: b, label: b }));
  }, [suppliers, invoices, office.answers]);

  const tabMeta = REGISTER_TABS.find((t) => t.id === activeTab)!;
  const q = search.trim().toLowerCase();
  const stamp = TODAY();

  /* --- Filtered Lists --- */
  const filteredSuppliers = useMemo(
    () =>
      suppliers.filter((s) => {
        if (statusFilter !== 'all' && s.frameworkStatus !== statusFilter) return false;
        if (!q) return true;
        return (
          s.code.toLowerCase().includes(q) ||
          s.companyName.toLowerCase().includes(q) ||
          s.eik.toLowerCase().includes(q) ||
          (s.materialGroup ?? '').toLowerCase().includes(q) ||
          s.mainBuyerPto.toLowerCase().includes(q)
        );
      }),
    [suppliers, statusFilter, q]
  );

  const filteredInvoices = useMemo(
    () =>
      invoices.filter((inv) => {
        if (statusFilter !== 'all' && inv.status !== statusFilter && inv.auditFlag !== statusFilter)
          return false;
        if (!q) return true;
        const allocText = (inv.siteAllocations ?? []).map((a) => a.siteName).join(' ').toLowerCase();
        return (
          inv.code.toLowerCase().includes(q) ||
          inv.supplierName.toLowerCase().includes(q) ||
          inv.invoiceNumber.toLowerCase().includes(q) ||
          (inv.buyerPto ?? '').toLowerCase().includes(q) ||
          allocText.includes(q)
        );
      }),
    [invoices, statusFilter, q]
  );

  const filteredMachines = useMemo(
    () =>
      machines.filter((m) => {
        if (statusFilter === 'warranty') {
          if (!m.warrantyEndDate || m.warrantyEndDate < stamp) return false;
        } else if (statusFilter !== 'all' && (m.conditionStatus ?? 'working') !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          m.code.toLowerCase().includes(q) ||
          m.serialNumber.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.currentSite.toLowerCase().includes(q) ||
          m.responsiblePerson.toLowerCase().includes(q) ||
          m.supplierName.toLowerCase().includes(q)
        );
      }),
    [machines, statusFilter, q, stamp]
  );

  const filteredSubcontractors = useMemo(
    () =>
      subcontractors.filter((sc) => {
        if (statusFilter === 'overdrawn' && sc.accumulatedDeductionsEur <= sc.totalActedEur) {
          return false;
        }
        if (statusFilter !== 'all' && statusFilter !== 'overdrawn' && sc.materialMode !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          sc.code.toLowerCase().includes(q) ||
          sc.companyOrBrigade.toLowerCase().includes(q) ||
          sc.siteName.toLowerCase().includes(q) ||
          sc.contractNumber.toLowerCase().includes(q)
        );
      }),
    [subcontractors, statusFilter, q]
  );

  /* --- CSV Exports per Register --- */
  const handleExportCsv = () => {
    if (activeTab === 'suppliers') {
      downloadExcelCsv(
        `artex-tablica1-katalog-dostavchici-${stamp}.csv`,
        [
          'Код на доставчик',
          'Име на фирма',
          'ЕИК',
          'Група материали',
          'Мерна единица',
          'Референтна цена (€)',
          'Основен баер в ПТО',
          'Управител',
          'Дата на регистрация',
          'Статус на рамков договор',
          'Бележки',
        ],
        filteredSuppliers.map((s) => [
          s.code,
          s.companyName,
          s.eik,
          s.materialGroup ?? '',
          s.unitMeasure ?? '',
          s.referencePriceEur ? s.referencePriceEur.toFixed(2) : '',
          s.mainBuyerPto,
          s.manager,
          s.registrationDate,
          SUPPLIER_STATUS_META[s.frameworkStatus]?.short ?? s.frameworkStatus,
          s.notes,
        ])
      );
    } else if (activeTab === 'invoices') {
      downloadExcelCsv(
        `artex-tablica2-fakturi-zayavki-${stamp}.csv`,
        [
          'Код на документ',
          'Дата на получаване',
          'Доставчик',
          'Номер на фактура',
          'Отговорен баер в ПТО',
          'Категория проверка',
          'Стокова разписка на обект',
          'Обща сума (€)',
          'Разпределение по обекти (€)',
          'Статус',
          'Платена на дата',
          'Бележки',
        ],
        filteredInvoices.map((inv) => [
          inv.code,
          inv.receivedDate,
          inv.supplierName,
          inv.invoiceNumber,
          inv.buyerPto ?? '',
          INVOICE_AUDIT_FLAG_META[inv.auditFlag ?? 'standard'] ?? '',
          inv.deliveryReceiptStatus === 'missing'
            ? 'Липсва разписка'
            : inv.deliveryReceiptStatus === 'partial'
              ? 'Частично'
              : 'Потвърдена',
          inv.totalAmountEur.toFixed(2),
          (inv.siteAllocations ?? [])
            .map((a) => `${a.siteName}: ${a.amountEur.toFixed(2)} €`)
            .join(' | '),
          INVOICE_STATUS_META[inv.status]?.short ?? inv.status,
          inv.status === 'paid' ? inv.paidDate ?? '' : '',
          inv.notes ?? '',
        ])
      );
    } else if (activeTab === 'machines') {
      downloadExcelCsv(
        `artex-tablica3-mashini-dma-${stamp}.csv`,
        [
          'Инвентарен код',
          'Фабричен сериен номер',
          'Наименование',
          'Дата на покупка',
          'Доставчик',
          'Покупна цена (€)',
          'Ремонти общо (€)',
          'Крайна дата на гаранция',
          'Гаранционен статус',
          'Текущ обект',
          'Отговорно лице / Бригада',
          'Техническо състояние',
          'Сервизна история',
        ],
        filteredMachines.map((m) => [
          m.code,
          m.serialNumber,
          m.name,
          m.purchaseDate,
          m.supplierName,
          m.purchasePriceEur.toFixed(2),
          (m.totalRepairCostEur ?? 0).toFixed(2),
          m.warrantyEndDate,
          m.warrantyEndDate ? (m.warrantyEndDate >= stamp ? 'В гаранция' : 'Изтекла') : '-',
          m.currentSite,
          m.responsiblePerson,
          MACHINE_STATUS_META[m.conditionStatus ?? 'working']?.label ?? 'Изправна',
          m.serviceHistory,
        ])
      );
    } else {
      downloadExcelCsv(
        `artex-tablica4-podizpalniteli-akt19-${stamp}.csv`,
        [
          'Код на подизпълнител',
          'Име на фирма / бригада',
          'Обект',
          'Номер на договор',
          'Режим материали по договор',
          'Визуален оглед по етажи',
          'Актувано сумарно (€)',
          'Акумулирани материали / удръжки (€)',
          'Чисто за разплащане Нето (€)',
          'Бележки',
        ],
        filteredSubcontractors.map((sc) => [
          sc.code,
          sc.companyOrBrigade,
          sc.siteName,
          sc.contractNumber,
          SUB_MAT_MODE_META[sc.materialMode ?? 'their_materials'],
          SUB_INSP_META[sc.inspectionStatus ?? 'approved']?.label ?? '',
          sc.totalActedEur.toFixed(2),
          sc.accumulatedDeductionsEur.toFixed(2),
          (sc.totalActedEur - sc.accumulatedDeductionsEur).toFixed(2),
          sc.notes ?? '',
        ])
      );
    }
  };

  const openCreate = () => {
    setEditingItem(undefined);
    setModalOpen(true);
  };

  const openEdit = (
    item: SupplierRecord | InvoiceRecord | MachineRecord | SubcontractorRecord
  ) => {
    setEditingItem(item);
    setModalOpen(true);
  };

  const counts: Record<RegisterKind, number> = {
    suppliers: suppliers.length,
    invoices: invoices.length,
    machines: machines.length,
    subcontractors: subcontractors.length,
  };

  return (
    <div className="view reg-view">
      {/* Top Breadcrumb + Hero */}
      <div className="reg-top-nav">
        <a href="#/" className="btn btn-sm">
          ← Начало
        </a>
        <span className="muted small">
          Стандарт АИ-ОКД-СТ-01 (Раздел 5) · 4 Работни таблици за импорт в ERP системата
        </span>
      </div>

      <section className="hero">
        <div>
          <p className="eyebrow">Оперативен контролинг и дигитализация</p>
          <h1 className="h1">Работни таблици и Регистри (ERP База)</h1>
        </div>
        <div className="hero-stats">
          <div>
            <b>
              {suppliers.length +
                invoices.length +
                machines.length +
                subcontractors.length}
            </b>
            <span>общо записа</span>
          </div>
          <div>
            <b>4</b>
            <span>ERP таблици</span>
          </div>
        </div>
      </section>

      {/* 4 Submenu Register Selector Tabs */}
      <div className="reg-subnav-grid">
        {REGISTER_TABS.map((t) => {
          const isAct = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              className={`reg-subnav-card ${isAct ? 'active' : ''}`}
              onClick={() => switchTab(t.id)}
            >
              <div className="reg-subnav-top">
                <span className="reg-prefix-tag">{t.displayCode}</span>
                <span className="muted small">{t.num}</span>
                <span className="reg-subnav-count">{counts[t.id]}</span>
              </div>
              <div className="reg-subnav-title">{t.short}</div>
            </button>
          );
        })}
      </div>

      {/* Active Register Header & Actions */}
      <div className="reg-panel-header">
        <div>
          <h2 className="reg-panel-title">{tabMeta.title}</h2>
          <p className="muted small" style={{ margin: '2px 0 0' }}>
            {tabMeta.subtitle}
          </p>
        </div>
        <div className="reg-toolbar-actions">
          <button type="button" className="btn btn-excel" onClick={handleExportCsv}>
            Експорт в Excel / CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            ＋ Нов запис (
            {nextRegisterCode(
              activeTab,
              activeTab === 'suppliers'
                ? suppliers
                : activeTab === 'invoices'
                  ? invoices
                  : activeTab === 'machines'
                    ? machines
                    : subcontractors
            )}
            )
          </button>
        </div>
      </div>

      {/* Contextual KPI Strip */}
      {activeTab === 'suppliers' && (
        <div className="reg-kpi-strip">
          <div className="reg-kpi-box">
            <span>Общо доставчици</span>
            <b>{suppliers.length}</b>
          </div>
          <div className="reg-kpi-box ok">
            <span>Активни рамкови договори</span>
            <b>{suppliers.filter((s) => s.frameworkStatus === 'active').length}</b>
          </div>
          <div className="reg-kpi-box warn">
            <span>В договаряне / Оферта</span>
            <b>{suppliers.filter((s) => s.frameworkStatus === 'negotiation').length}</b>
          </div>
          <div className="reg-kpi-box danger">
            <span>Блокирани / Завишени</span>
            <b>{suppliers.filter((s) => s.frameworkStatus === 'blocked').length}</b>
          </div>
        </div>
      )}

      {activeTab === 'invoices' && (
        <div className="reg-kpi-strip">
          <div className="reg-kpi-box">
            <span>Обща сума проверени</span>
            <b>{fmtEur(invoices.reduce((s, x) => s + (x.totalAmountEur || 0), 0))}</b>
          </div>
          <div className="reg-kpi-box danger">
            <span>Стоп-сигнал ({invoices.filter((x) => x.status === 'blocked').length})</span>
            <b>
              {fmtEur(
                invoices
                  .filter((x) => x.status === 'blocked')
                  .reduce((s, x) => s + (x.totalAmountEur || 0), 0)
              )}
            </b>
          </div>
          <div className="reg-kpi-box warn">
            <span>Дребни 50–100 € / Без ПТО</span>
            <b>
              {
                invoices.filter(
                  (x) => x.auditFlag === 'small_50_100' || x.auditFlag === 'bypassed_pto'
                ).length
              }{' '}
              бр.
            </b>
          </div>
          <div className="reg-kpi-box ok">
            <span>Платени</span>
            <b>
              {fmtEur(
                invoices
                  .filter((x) => x.status === 'paid')
                  .reduce((s, x) => s + (x.totalAmountEur || 0), 0)
              )}
            </b>
          </div>
        </div>
      )}

      {activeTab === 'machines' && (
        <div className="reg-kpi-strip">
          <div className="reg-kpi-box">
            <span>Описани машини по Сер. №</span>
            <b>{machines.length} бр.</b>
          </div>
          <div className="reg-kpi-box">
            <span>Отчетна стойност ДМА</span>
            <b>{fmtEur(machines.reduce((s, x) => s + (x.purchasePriceEur || 0), 0))}</b>
          </div>
          <div className="reg-kpi-box ok">
            <span>Активна гаранция</span>
            <b>{machines.filter((x) => x.warrantyEndDate && x.warrantyEndDate >= stamp).length} бр.</b>
          </div>
          <div className="reg-kpi-box danger">
            <span>Липсващи / В сервиз</span>
            <b>{machines.filter((x) => x.conditionStatus && x.conditionStatus !== 'working').length} бр.</b>
          </div>
        </div>
      )}

      {activeTab === 'subcontractors' && (
        <div className="reg-kpi-strip">
          <div className="reg-kpi-box">
            <span>Договори / Бригади</span>
            <b>{subcontractors.length}</b>
          </div>
          <div className="reg-kpi-box">
            <span>Актувано сумарно (Акт 19)</span>
            <b>{fmtEur(subcontractors.reduce((s, x) => s + (x.totalActedEur || 0), 0))}</b>
          </div>
          <div className="reg-kpi-box danger">
            <span>Удръжки за наши материали</span>
            <b>{fmtEur(subcontractors.reduce((s, x) => s + (x.accumulatedDeductionsEur || 0), 0))}</b>
          </div>
          <div className="reg-kpi-box ok">
            <span>Чисто нето за плащане</span>
            <b>
              {fmtEur(
                subcontractors.reduce(
                  (s, x) => s + ((x.totalActedEur || 0) - (x.accumulatedDeductionsEur || 0)),
                  0
                )
              )}
            </b>
          </div>
        </div>
      )}

      {/* Search & Filter Row */}
      <div className="reg-filter-bar">
        <input
          className="input reg-search-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Търси по код (${tabMeta.prefix}-001), фирма, обект, Сер. №…`}
        />
        <div className="chips reg-filter-chips">
          <button
            type="button"
            className={`chip ${statusFilter === 'all' ? 'active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            Всички
          </button>
          {activeTab === 'suppliers' && (
            <>
              <button
                type="button"
                className={`chip ${statusFilter === 'active' ? 'active' : ''}`}
                onClick={() => setStatusFilter('active')}
              >
                Активен договор
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'negotiation' ? 'active' : ''}`}
                onClick={() => setStatusFilter('negotiation')}
              >
                В договаряне
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'blocked' ? 'active' : ''}`}
                onClick={() => setStatusFilter('blocked')}
              >
                Блокирани
              </button>
            </>
          )}
          {activeTab === 'invoices' && (
            <>
              <button
                type="button"
                className={`chip ${statusFilter === 'blocked' ? 'active' : ''}`}
                onClick={() => setStatusFilter('blocked')}
              >
                Стоп-сигнал
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'small_50_100' ? 'active' : ''}`}
                onClick={() => setStatusFilter('small_50_100')}
              >
                50–100 € (ЦС)
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'bypassed_pto' ? 'active' : ''}`}
                onClick={() => setStatusFilter('bypassed_pto')}
              >
                Прескочили ПТО
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'urgent' ? 'active' : ''}`}
                onClick={() => setStatusFilter('urgent')}
              >
                Спешни
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'paid' ? 'active' : ''}`}
                onClick={() => setStatusFilter('paid')}
              >
                Платени
              </button>
            </>
          )}
          {activeTab === 'machines' && (
            <>
              <button
                type="button"
                className={`chip ${statusFilter === 'working' ? 'active' : ''}`}
                onClick={() => setStatusFilter('working')}
              >
                Изправни
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'warranty' ? 'active' : ''}`}
                onClick={() => setStatusFilter('warranty')}
              >
                В гаранция
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'service' ? 'active' : ''}`}
                onClick={() => setStatusFilter('service')}
              >
                В сервиз
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'missing' ? 'active' : ''}`}
                onClick={() => setStatusFilter('missing')}
              >
                Липсващи
              </button>
            </>
          )}
          {activeTab === 'subcontractors' && (
            <>
              <button
                type="button"
                className={`chip ${statusFilter === 'their_materials' ? 'active' : ''}`}
                onClick={() => setStatusFilter('their_materials')}
              >
                С техни материали
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'our_materials' ? 'active' : ''}`}
                onClick={() => setStatusFilter('our_materials')}
              >
                С наши материали
              </button>
              <button
                type="button"
                className={`chip ${statusFilter === 'overdrawn' ? 'active' : ''}`}
                onClick={() => setStatusFilter('overdrawn')}
              >
                Надвзети материали
              </button>
            </>
          )}
        </div>
      </div>

      {/* ==================== TAB 1: SUPPLIERS & PRICE MIRROR ==================== */}
      {activeTab === 'suppliers' && (
        <>
          {filteredSuppliers.length === 0 ? (
            <div className="reg-empty-box">
              <span className="reg-prefix-tag" style={{ fontSize: 16 }}>ДСТ</span>
              <h3>Таблица 1 е празна</h3>
              <p className="muted">
                Добави доставчик, група материали, мерна единица и референтна цена в € (следващ код: <b>{nextRegisterCode('suppliers', suppliers)}</b>).
              </p>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ＋ Добави доставчик в Таблица 1
              </button>
            </div>
          ) : (
            <>
              <div className="reg-table-wrap">
                <table className="reg-table">
                  <thead>
                    <tr>
                      <th>Код</th>
                      <th>Фирма и ЕИК</th>
                      <th>Група материали и М.Е.</th>
                      <th>Реф. цена</th>
                      <th>Баер в ПТО</th>
                      <th>Управител</th>
                      <th>Рамков договор</th>
                      <th style={{ width: 48 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSuppliers.map((s) => {
                      const st = SUPPLIER_STATUS_META[s.frameworkStatus] ?? SUPPLIER_STATUS_META.none;
                      return (
                        <tr key={s.id} onClick={() => openEdit(s)} className="reg-row-click">
                          <td>
                            <span className="reg-code-pill">{s.code}</span>
                          </td>
                          <td>
                            <b>{s.companyName}</b>
                            {s.eik && <div className="muted small">ЕИК: {s.eik}</div>}
                          </td>
                          <td>
                            <b>{s.materialGroup || '—'}</b>
                            {s.unitMeasure && <div className="muted small">М.Е.: {s.unitMeasure}</div>}
                          </td>
                          <td className="reg-num-strong">
                            {s.referencePriceEur ? fmtEur(s.referencePriceEur) : '—'}
                          </td>
                          <td>{s.mainBuyerPto || '—'}</td>
                          <td>{s.manager || '—'}</td>
                          <td>
                            <span className={`reg-badge ${st.cls}`}>{st.short}</span>
                            {s.notes && <div className="reg-inline-note">{s.notes}</div>}
                          </td>
                          <td>
                            <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); openEdit(s); }}>
                              ✎
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="reg-mobile-cards">
                {filteredSuppliers.map((s) => {
                  const st = SUPPLIER_STATUS_META[s.frameworkStatus] ?? SUPPLIER_STATUS_META.none;
                  return (
                    <article key={s.id} className="reg-mcard" onClick={() => openEdit(s)}>
                      <div className="reg-mcard-top">
                        <span className="reg-code-pill">{s.code}</span>
                        <span className={`reg-badge ${st.cls}`}>{st.short}</span>
                      </div>
                      <h3 className="reg-mcard-title">{s.companyName}</h3>
                      <div className="reg-mcard-grid">
                        <div><span>Група:</span> <b>{s.materialGroup || '—'}</b></div>
                        <div><span>Реф. цена:</span> <b>{s.referencePriceEur ? fmtEur(s.referencePriceEur) : '—'}</b></div>
                        <div><span>Баер ПТО:</span> <b>{s.mainBuyerPto || '—'}</b></div>
                        <div><span>ЕИК:</span> <b>{s.eik || '—'}</b></div>
                      </div>
                      {s.notes && <p className="reg-mcard-note">{s.notes}</p>}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== TAB 2: INVOICES ==================== */}
      {activeTab === 'invoices' && (
        <>
          {filteredInvoices.length === 0 ? (
            <div className="reg-empty-box">
              <span className="reg-prefix-tag" style={{ fontSize: 16 }}>ФКТ</span>
              <h3>Таблица 2 е празна</h3>
              <p className="muted">
                Въвеждай проверени заявки, дребни фактури 50–100 € и сборни фактури по обекти (следващ код: <b>{nextRegisterCode('invoices', invoices)}</b>).
              </p>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ＋ Въведи фактура в Таблица 2
              </button>
            </div>
          ) : (
            <>
              <div className="reg-table-wrap">
                <table className="reg-table">
                  <thead>
                    <tr>
                      <th>Код</th>
                      <th>Дата</th>
                      <th>Доставчик и № Фактура</th>
                      <th>Баер и Проверка</th>
                      <th>Обща сума</th>
                      <th>Разпределение по обекти</th>
                      <th>Статус</th>
                      <th style={{ width: 48 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredInvoices.map((inv) => {
                      const st = INVOICE_STATUS_META[inv.status] ?? INVOICE_STATUS_META.approved;
                      return (
                        <tr
                          key={inv.id}
                          onClick={() => openEdit(inv)}
                          className={`reg-row-click ${inv.status === 'blocked' ? 'reg-row-danger' : ''}`}
                        >
                          <td>
                            <span className="reg-code-pill">{inv.code}</span>
                          </td>
                          <td>{fmtDateBg(inv.receivedDate)}</td>
                          <td>
                            <b>{inv.supplierName}</b>
                            <div className="muted small">Фактура № {inv.invoiceNumber}</div>
                            {inv.notes && <div className="reg-inline-note">{inv.notes}</div>}
                          </td>
                          <td>
                            <div><b>{inv.buyerPto || '—'}</b></div>
                            {inv.auditFlag && inv.auditFlag !== 'standard' && (
                              <div className="reg-inline-note">
                                {INVOICE_AUDIT_FLAG_META[inv.auditFlag]}
                              </div>
                            )}
                            {inv.deliveryReceiptStatus === 'missing' && (
                              <span className="reg-badge reg-badge-red" style={{ marginTop: 3 }}>
                                Липсва разписка!
                              </span>
                            )}
                          </td>
                          <td className="reg-num-strong">{fmtEur(inv.totalAmountEur)}</td>
                          <td>
                            <div className="reg-alloc-pills">
                              {(inv.siteAllocations ?? []).map((a, i) => (
                                <span key={i} className="reg-site-chip">
                                  {a.siteName}: <b>{fmtEur(a.amountEur)}</b>
                                </span>
                              ))}
                            </div>
                          </td>
                          <td>
                            <span className={`reg-badge ${st.cls}`}>
                              {inv.status === 'paid' && inv.paidDate
                                ? `Платена ${fmtDateBg(inv.paidDate)}`
                                : st.short}
                            </span>
                          </td>
                          <td>
                            <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); openEdit(inv); }}>
                              ✎
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="reg-mobile-cards">
                {filteredInvoices.map((inv) => {
                  const st = INVOICE_STATUS_META[inv.status] ?? INVOICE_STATUS_META.approved;
                  return (
                    <article
                      key={inv.id}
                      className={`reg-mcard ${inv.status === 'blocked' ? 'reg-mcard-danger' : ''}`}
                      onClick={() => openEdit(inv)}
                    >
                      <div className="reg-mcard-top">
                        <span className="reg-code-pill">{inv.code}</span>
                        <span className={`reg-badge ${st.cls}`}>
                          {inv.status === 'paid' && inv.paidDate
                            ? `Платена ${fmtDateBg(inv.paidDate)}`
                            : st.short}
                        </span>
                      </div>
                      <div className="reg-mcard-head-split">
                        <div>
                          <h3 className="reg-mcard-title">{inv.supplierName}</h3>
                          <span className="muted small">
                            Фактура № <b>{inv.invoiceNumber}</b> · {fmtDateBg(inv.receivedDate)}
                          </span>
                        </div>
                        <strong className="reg-mcard-amount">{fmtEur(inv.totalAmountEur)}</strong>
                      </div>
                      {(inv.siteAllocations?.length ?? 0) > 0 && (
                        <div className="reg-alloc-pills" style={{ marginTop: 6 }}>
                          {inv.siteAllocations.map((a, i) => (
                            <span key={i} className="reg-site-chip">
                              {a.siteName}: <b>{fmtEur(a.amountEur)}</b>
                            </span>
                          ))}
                        </div>
                      )}
                      {inv.notes && <p className="reg-mcard-note">{inv.notes}</p>}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== TAB 3: MACHINES / DMA ==================== */}
      {activeTab === 'machines' && (
        <>
          {filteredMachines.length === 0 ? (
            <div className="reg-empty-box">
              <span className="reg-prefix-tag" style={{ fontSize: 16 }}>ДМА</span>
              <h3>Таблица 3 е празна</h3>
              <p className="muted">
                Опиши машините по фабричен сериен номер (Сер. №), гаранция, ремонти и текущ обект/бригада (следващ код: <b>{nextRegisterCode('machines', machines)}</b>).
              </p>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ＋ Заведи машина в Таблица 3
              </button>
            </div>
          ) : (
            <>
              <div className="reg-table-wrap">
                <table className="reg-table">
                  <thead>
                    <tr>
                      <th>Инв. Код</th>
                      <th>Наименование и Фабричен Сер. №</th>
                      <th>Цена и Ремонти</th>
                      <th>Гаранция до</th>
                      <th>Текущ обект и Отговорник / Бригада</th>
                      <th>Състояние</th>
                      <th style={{ width: 48 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMachines.map((m) => {
                      const inWarranty = m.warrantyEndDate && m.warrantyEndDate >= stamp;
                      const cond = MACHINE_STATUS_META[m.conditionStatus ?? 'working'];
                      const highRepairs =
                        (m.totalRepairCostEur ?? 0) > 0 &&
                        m.purchasePriceEur > 0 &&
                        (m.totalRepairCostEur ?? 0) >= m.purchasePriceEur * 0.4;
                      return (
                        <tr key={m.id} onClick={() => openEdit(m)} className="reg-row-click">
                          <td>
                            <span className="reg-code-pill">{m.code}</span>
                          </td>
                          <td>
                            <b>{m.name}</b>
                            <div className="muted small">Сер. №: <b>{m.serialNumber || '—'}</b></div>
                            {m.supplierName && <div className="muted small">Дост.: {m.supplierName}</div>}
                          </td>
                          <td>
                            <div className="reg-num-strong">{fmtEur(m.purchasePriceEur)}</div>
                            {(m.totalRepairCostEur ?? 0) > 0 && (
                              <div className={`small ${highRepairs ? 'text-red' : 'muted'}`}>
                                Ремонти: {fmtEur(m.totalRepairCostEur)}
                              </div>
                            )}
                          </td>
                          <td>
                            <div>{fmtDateBg(m.warrantyEndDate)}</div>
                            {m.warrantyEndDate && (
                              <span className={`reg-mini-tag ${inWarranty ? 'ok' : 'muted'}`}>
                                {inWarranty ? 'В гаранция' : 'Изтекла'}
                              </span>
                            )}
                          </td>
                          <td>
                            <b>{m.currentSite || '—'}</b>
                            <div className="muted small">{m.responsiblePerson || '—'}</div>
                          </td>
                          <td>
                            <span className={`reg-badge ${cond.cls}`}>{cond.label}</span>
                            {m.serviceHistory && <div className="reg-inline-note">{m.serviceHistory}</div>}
                          </td>
                          <td>
                            <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); openEdit(m); }}>
                              ✎
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="reg-mobile-cards">
                {filteredMachines.map((m) => {
                  const cond = MACHINE_STATUS_META[m.conditionStatus ?? 'working'];
                  return (
                    <article key={m.id} className="reg-mcard" onClick={() => openEdit(m)}>
                      <div className="reg-mcard-top">
                        <span className="reg-code-pill">{m.code}</span>
                        <span className={`reg-badge ${cond.cls}`}>{cond.label}</span>
                      </div>
                      <div className="reg-mcard-head-split">
                        <div>
                          <h3 className="reg-mcard-title">{m.name}</h3>
                          <span className="muted small">Сер. №: <b>{m.serialNumber || '—'}</b></span>
                        </div>
                        <strong className="reg-mcard-amount">{fmtEur(m.purchasePriceEur)}</strong>
                      </div>
                      <div className="reg-mcard-grid">
                        <div><span>Обект:</span> <b>{m.currentSite || '—'}</b></div>
                        <div><span>МОЛ/Бригада:</span> <b>{m.responsiblePerson || '—'}</b></div>
                      </div>
                      {m.serviceHistory && <p className="reg-mcard-note">{m.serviceHistory}</p>}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== TAB 4: SUBCONTRACTORS (ACT 19) ==================== */}
      {activeTab === 'subcontractors' && (
        <>
          {filteredSubcontractors.length === 0 ? (
            <div className="reg-empty-box">
              <span className="reg-prefix-tag" style={{ fontSize: 16 }}>ПДЗ</span>
              <h3>Таблица 4 е празна</h3>
              <p className="muted">
                Въведи подизпълнител, чии са материалите по договор, удръжки от склада и актувано по Акт 19 (следващ код: <b>{nextRegisterCode('subcontractors', subcontractors)}</b>).
              </p>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ＋ Добави подизпълнител в Таблица 4
              </button>
            </div>
          ) : (
            <>
              <div className="reg-table-wrap">
                <table className="reg-table">
                  <thead>
                    <tr>
                      <th>Код</th>
                      <th>Фирма / Бригада</th>
                      <th>Обект и Договор</th>
                      <th>Материали и Оглед на етажи</th>
                      <th>Актувано сумарно</th>
                      <th>Удръжки склад</th>
                      <th>Чисто Нето</th>
                      <th style={{ width: 48 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSubcontractors.map((sc) => {
                      const net = +(sc.totalActedEur - sc.accumulatedDeductionsEur).toFixed(2);
                      const overdrawn = net < 0;
                      const insp = SUB_INSP_META[sc.inspectionStatus ?? 'approved'];
                      return (
                        <tr
                          key={sc.id}
                          onClick={() => openEdit(sc)}
                          className={`reg-row-click ${overdrawn ? 'reg-row-danger' : ''}`}
                        >
                          <td>
                            <span className="reg-code-pill">{sc.code}</span>
                          </td>
                          <td>
                            <b>{sc.companyOrBrigade}</b>
                            {sc.notes && <div className="reg-inline-note">{sc.notes}</div>}
                          </td>
                          <td>
                            <b>{sc.siteName || '—'}</b>
                            <div className="muted small">Договор: {sc.contractNumber || '—'}</div>
                          </td>
                          <td>
                            <div><b>{SUB_MAT_MODE_META[sc.materialMode ?? 'their_materials']}</b></div>
                            {insp && (
                              <span className={`reg-badge ${insp.cls}`} style={{ marginTop: 3 }}>
                                {insp.label}
                              </span>
                            )}
                          </td>
                          <td className="reg-num-strong">{fmtEur(sc.totalActedEur)}</td>
                          <td className="reg-num-deduct">− {fmtEur(sc.accumulatedDeductionsEur)}</td>
                          <td>
                            <span className={`reg-badge ${overdrawn ? 'reg-badge-red' : 'reg-badge-green'}`}>
                              {fmtEur(net)}
                            </span>
                          </td>
                          <td>
                            <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); openEdit(sc); }}>
                              ✎
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="reg-mobile-cards">
                {filteredSubcontractors.map((sc) => {
                  const net = +(sc.totalActedEur - sc.accumulatedDeductionsEur).toFixed(2);
                  return (
                    <article key={sc.id} className="reg-mcard" onClick={() => openEdit(sc)}>
                      <div className="reg-mcard-top">
                        <span className="reg-code-pill">{sc.code}</span>
                        <span className="reg-site-chip">{sc.siteName || '—'}</span>
                      </div>
                      <h3 className="reg-mcard-title">{sc.companyOrBrigade}</h3>
                      <div className="muted small" style={{ marginBottom: 6 }}>
                        {SUB_MAT_MODE_META[sc.materialMode ?? 'their_materials']} · Договор: {sc.contractNumber || '—'}
                      </div>
                      <div className="reg-mcard-grid">
                        <div><span>Актувано:</span> <b>{fmtEur(sc.totalActedEur)}</b></div>
                        <div><span>Удръжки:</span> <b className="text-red">− {fmtEur(sc.accumulatedDeductionsEur)}</b></div>
                      </div>
                      <div className={`reg-net-preview compact ${net < 0 ? 'danger' : ''}`}>
                        <span>Чисто Нето по Акт 19:</span>
                        <strong>{fmtEur(net)}</strong>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* Floating Add Button on Mobile */}
      <button type="button" className="fab" onClick={openCreate}>
        ＋ {tabMeta.displayCode} запис
      </button>

      {/* Modals */}
      {modalOpen && activeTab === 'suppliers' && (
        <SupplierModal
          uid={uid}
          existing={editingItem as SupplierRecord | undefined}
          allItems={suppliers}
          buyerOptions={buyerOptions}
          onClose={() => setModalOpen(false)}
        />
      )}
      {modalOpen && activeTab === 'invoices' && (
        <InvoiceModal
          uid={uid}
          existing={editingItem as InvoiceRecord | undefined}
          allItems={invoices}
          supplierOptions={supplierOptions}
          buyerOptions={buyerOptions}
          siteOptions={siteOptions}
          onClose={() => setModalOpen(false)}
        />
      )}
      {modalOpen && activeTab === 'machines' && (
        <MachineModal
          uid={uid}
          existing={editingItem as MachineRecord | undefined}
          allItems={machines}
          supplierOptions={supplierOptions}
          siteOptions={siteOptions}
          sites={sites}
          subcontractors={subcontractors}
          onClose={() => setModalOpen(false)}
        />
      )}
      {modalOpen && activeTab === 'subcontractors' && (
        <SubcontractorModal
          uid={uid}
          existing={editingItem as SubcontractorRecord | undefined}
          allItems={subcontractors}
          siteOptions={siteOptions}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}
