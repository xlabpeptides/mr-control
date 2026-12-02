'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import { useErp } from '@/lib/erp/context';
import { defaultSiteIdForScope } from '@/lib/erp/catalog';
import type { ErpAct19LineItem, ErpRebarScrapRecord } from '@/lib/erp/types';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  extractAct19SummaryMeta,
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { EikValidityBadge, ErpIcon, fmtEur, fmtScopedEur } from './ErpIcons';
import { ErpUniversalDocViewer, ErpUniversalUploadDropzone } from './ErpUniversalDocPreview';

/* ============================================================================
 * 1. ACUMATICA CONCRETE BATCH WORKSPACE (Приемане на партида бетон)
 * ========================================================================== */
export function ConcreteBatchWorkspace({ onBack }: { onBack: () => void }) {
  const { state, selectedSiteId, lockedSiteId, busy, runMutation, showToast } = useErp();
  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [siteId, setSiteId] = useState(defaultSite);
  const [supplierId, setSupplierId] = useState(
    state.suppliers.find((s) => !s.archived && s.category.toLowerCase().includes('бетон'))?.id ||
      state.suppliers.find((s) => !s.archived)?.id ||
      ''
  );
  const [grade, setGrade] = useState('C30/37');
  const [levelLabel, setLevelLabel] = useState('Плоча кота +15.40');
  const [slumpClass, setSlumpClass] = useState('S4 (Помпен)');
  const [temperatureC, setTemperatureC] = useState('18');
  const [ptoPlannedM3, setPtoPlannedM3] = useState('45');
  const [sitePumpM3, setSitePumpM3] = useState('45');
  const [truckPlate, setTruckPlate] = useState('CB 7753 AH');
  const [pumpTruckPlate, setPumpTruckPlate] = useState('CB 9921 BP');
  const [deliveryNoteNo, setDeliveryNoteNo] = useState(
    `БТН-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-01`
  );
  const [attachmentName, setAttachmentName] = useState('');
  const [notes, setNotes] = useState('');

  const ptoNum = Number(ptoPlannedM3 || 0);
  const pumpNum = Number(sitePumpM3 || 0);
  const diffM3 = Number((pumpNum - ptoNum).toFixed(2));
  const diffPct = ptoNum > 0 ? Number(((diffM3 / ptoNum) * 100).toFixed(1)) : 0;
  const isRisk = Math.abs(diffPct) > 8;

  const handleSave = async () => {
    if (!siteId || !levelLabel.trim() || pumpNum <= 0) {
      showToast('Попълнете обект, кота/плоча и количество на помпа > 0.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.createConcreteBatch(ctx, {
          siteId,
          levelLabel: levelLabel.trim(),
          grade: grade.trim() || 'C30/37',
          ptoPlannedM3: ptoNum,
          sitePumpM3: pumpNum,
          supplierId,
          truckPlate,
          pumpTruckPlate,
          deliveryNoteNo,
          slumpClass,
          temperatureC: Number(temperatureC || 0) || undefined,
          attachmentName: attachmentName || undefined,
          notes,
        }),
      'Партидата бетон е регистрирана за лабораторно проследяване.'
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-main">
      <div className="erp-doc-actionbar">
        <div className="erp-doc-actionbar-left">
          <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
            ← Назад
          </button>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="erp-doc-title">Приемане на партида бетон</span>
              <span className={`badge ${isRisk ? 'red' : 'green'}`}>
                {isRisk ? 'Риск разминаване' : 'В допуск'}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
              Тройна проверка ПТО план срещу бележка и помпа · Автоматично планиране на 7- и 28-дневни проби
            </div>
          </div>
        </div>
        <div className="erp-doc-actionbar-right">
          <button type="button" className="erp-doc-btn-primary" disabled={busy} onClick={() => void handleSave()}>
            <ErpIcon name="check" size={14} />
            <span>Запиши партидата</span>
          </button>
        </div>
      </div>

      <div className="erp-doc-header-3col">
        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Конструктивен елемент и клас</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field">
              <label>Строителен обект *</label>
              <ErpCombobox value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {activeSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </ErpCombobox>
            </div>
            <div className="erp-doc-field">
              <label>Клас бетон *</label>
              <ErpCombobox value={grade} onChange={(e) => setGrade(e.target.value)}>
                <option value="C12/15">C12/15 (Подложен)</option>
                <option value="C25/30">C25/30 (Колони / шайби)</option>
                <option value="C30/37">C30/37 (Плочи / греди)</option>
                <option value="C30/37 W8">C30/37 W8 (Водоплътен)</option>
                <option value="C35/45">C35/45 (Високоякостен)</option>
              </ErpCombobox>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Кота / Конструктивен елемент *</label>
              <input
                value={levelLabel}
                onChange={(e) => setLevelLabel(e.target.value)}
                placeholder="напр. Плоча кота +15.40 · Секция А"
              />
            </div>
            <div className="erp-doc-field">
              <label>Консистенция</label>
              <input value={slumpClass} onChange={(e) => setSlumpClass(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Температура (°C)</label>
              <input
                type="number"
                value={temperatureC}
                onChange={(e) => setTemperatureC(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Бетонов възел, транспорт и количества</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Бетонов възел / Доставчик *</label>
              <ErpCombobox value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                {state.suppliers
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · ЕИК {s.eik}
                    </option>
                  ))}
              </ErpCombobox>
            </div>
            <div className="erp-doc-field">
              <label>ПТО План (м³) *</label>
              <input
                type="number"
                step="0.5"
                value={ptoPlannedM3}
                onChange={(e) => setPtoPlannedM3(e.target.value)}
              />
            </div>
            <div className="erp-doc-field">
              <label>Реално на помпа (м³) *</label>
              <input
                type="number"
                step="0.5"
                value={sitePumpM3}
                onChange={(e) => setSitePumpM3(e.target.value)}
              />
            </div>
            <div className="erp-doc-field">
              <label>Рег. № Бетоновоз</label>
              <input value={truckPlate} onChange={(e) => setTruckPlate(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Бетон помпа / Товарителница №</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <input value={pumpTruckPlate} onChange={(e) => setPumpTruckPlate(e.target.value)} />
                <input value={deliveryNoteNo} onChange={(e) => setDeliveryNoteNo(e.target.value)} />
              </div>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Бележка и прикачен сертификат за качество</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Напр. Взети 6 кубчета за проби на 7 и 28 ден..."
                />
                <label className="btn btn-sm" style={{ cursor: 'pointer', flexShrink: 0 }}>
                  <ErpIcon name="doc" size={13} />
                  <span>{attachmentName ? attachmentName.slice(0, 18) : 'Прикачи PDF'}</span>
                  <input
                    type="file"
                    accept={ACCEPT_ALL_BUSINESS_DOCS}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) setAttachmentName(f.name);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="erp-doc-card-fin">
          <div className="erp-doc-card-title">
            <span>Тройна сверка на кубажа</span>
            <span className={`badge ${isRisk ? 'red' : 'green'}`}>{isRisk ? '> 8% РИСК' : 'OK'}</span>
          </div>
          <div className="erp-doc-fin-row">
            <span>ПТО проектен обем</span>
            <strong>{ptoNum.toFixed(1)} м³</strong>
          </div>
          <div className="erp-doc-fin-row">
            <span>Реално положен (помпа)</span>
            <strong>{pumpNum.toFixed(1)} м³</strong>
          </div>
          <div className="erp-doc-fin-total">
            <span>Отклонение</span>
            <strong style={{ color: isRisk ? '#dc2626' : '#15803d' }}>
              {diffM3 > 0 ? `+${diffM3}` : diffM3} м³ ({diffPct > 0 ? `+${diffPct}` : diffPct}%)
            </strong>
          </div>
          <div style={{ marginTop: 8, fontSize: 11.5, color: '#334155' }}>
            Следваща стъпка: автоматично проследяване на лабораторна проба на <strong>7-ми ден</strong> и <strong>28-ми ден</strong>.
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. ACUMATICA REBAR & SCRAP PROTOCOL WORKSPACE (Арматура / Скрап / Отпадък)
 * ========================================================================== */
export function RebarScrapWorkspace({ onBack }: { onBack: () => void }) {
  const { state, selectedSiteId, lockedSiteId, busy, runMutation, showToast } = useErp();
  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [kind, setKind] = useState<ErpRebarScrapRecord['kind']>('rebar_balance');
  const [siteId, setSiteId] = useState(defaultSite);
  const [specLabel, setSpecLabel] = useState('Арматура B500B Ф12–Ф25 · Плоча кота +12.60');
  const [designTons, setDesignTons] = useState('42.5');
  const [deliveredTons, setDeliveredTons] = useState('44.0');
  const [installedTons, setInstalledTons] = useState('42.2');
  const [scrapTons, setScrapTons] = useState('1.6');
  const [weighbridgeTicketNo, setWeighbridgeTicketNo] = useState('КБ-2026-0412');
  const [plateNumber, setPlateNumber] = useState('CB 5120 KM');

  const delNum = Number(deliveredTons || 0);
  const instNum = Number(installedTons || 0);
  const scrapNum = Number(scrapTons || 0);
  const scrapPct = delNum > 0 ? Number(((scrapNum / delNum) * 100).toFixed(1)) : 0;
  const unaccounted = Number((delNum - instNum - scrapNum).toFixed(2));

  const handleSave = async () => {
    if (!specLabel.trim()) {
      showToast('Въведете описание / спецификация.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.createRebarScrap(ctx, {
          kind,
          siteId,
          specLabel: specLabel.trim(),
          designTons: Number(designTons || 0),
          deliveredTons: delNum,
          installedTons: instNum,
          scrapTons: scrapNum,
          weighbridgeTicketNo,
          plateNumber,
          gpsTracked: true,
        }),
      'Протоколът за арматура / скрап е записан.'
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-main">
      <div className="erp-doc-actionbar">
        <div className="erp-doc-actionbar-left">
          <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
            ← Назад
          </button>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="erp-doc-title">Протокол: Арматура, Скрап и Отпадък</span>
              <span className={`badge ${scrapPct > 5 ? 'red' : 'green'}`}>
                Скрап {scrapPct}%
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
              Сверка на проектна спецификация (КСС), кантарни бележки, вложено количество и извозен скрап
            </div>
          </div>
        </div>
        <div className="erp-doc-actionbar-right">
          <button type="button" className="erp-doc-btn-primary" disabled={busy} onClick={() => void handleSave()}>
            <ErpIcon name="check" size={14} />
            <span>Запиши протокола</span>
          </button>
        </div>
      </div>

      <div className="erp-doc-header-3col">
        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Документ и спецификация</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field">
              <label>Вид протокол *</label>
              <ErpCombobox
                value={kind}
                onChange={(e) => setKind(e.target.value as ErpRebarScrapRecord['kind'])}
              >
                <option value="rebar_balance">Баланс Арматура (Ф8–Ф32)</option>
                <option value="scrap_protocol">Протокол извозване на Скрап</option>
                <option value="waste_container">Контейнер строителен отпадък</option>
              </ErpCombobox>
            </div>
            <div className="erp-doc-field">
              <label>Строителен обект *</label>
              <ErpCombobox value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {activeSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </ErpCombobox>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Спецификация / Диаметри / Кота *</label>
              <input value={specLabel} onChange={(e) => setSpecLabel(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Количества (тонове) и кантар</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field">
              <label>Проект по КСС (т)</label>
              <input type="number" step="0.1" value={designTons} onChange={(e) => setDesignTons(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Доставено по кантар (т)</label>
              <input type="number" step="0.1" value={deliveredTons} onChange={(e) => setDeliveredTons(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Вложено (арм. двор, т)</label>
              <input type="number" step="0.1" value={installedTons} onChange={(e) => setInstalledTons(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Скрап / Отпадък (т)</label>
              <input type="number" step="0.1" value={scrapTons} onChange={(e) => setScrapTons(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Кантарна бележка №</label>
              <input value={weighbridgeTicketNo} onChange={(e) => setWeighbridgeTicketNo(e.target.value)} />
            </div>
            <div className="erp-doc-field">
              <label>Рег. № на камион</label>
              <input value={plateNumber} onChange={(e) => setPlateNumber(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="erp-doc-card-fin">
          <div className="erp-doc-card-title">
            <span>Баланс на метала</span>
            <span className={`badge ${unaccounted < -0.5 ? 'red' : 'green'}`}>
              {unaccounted < -0.5 ? 'Преразход' : 'В норма'}
            </span>
          </div>
          <div className="erp-doc-fin-row">
            <span>Доставено</span>
            <strong>{delNum.toFixed(2)} т</strong>
          </div>
          <div className="erp-doc-fin-row">
            <span>Вложено + Скрап</span>
            <strong>{(instNum + scrapNum).toFixed(2)} т</strong>
          </div>
          <div className="erp-doc-fin-total">
            <span>Неотчетен остатък</span>
            <strong style={{ color: unaccounted < -0.5 ? '#dc2626' : '#0f294a' }}>
              {unaccounted > 0 ? `+${unaccounted}` : unaccounted} т
            </strong>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. ACUMATICA MULTI-LINE ACT 19 WORKSPACE (Протокол Образец 19)
 * ========================================================================== */
export function Act19Workspace({ onBack }: { onBack: () => void }) {
  const { state, canSeePrices, busy, runMutation, showToast } = useErp();

  const subContracts = useMemo(
    () => state.contracts.filter((c) => !c.archived && c.kind === 'subcontractor_act19'),
    [state.contracts]
  );

  const [contractId, setContractId] = useState<string>(subContracts[0]?.id || '');
  const activeContract = useMemo(
    () => subContracts.find((c) => c.id === contractId) || subContracts[0],
    [subContracts, contractId]
  );
  const [siteId, setSiteId] = useState<string>(
    activeContract?.siteId || state.sites.find((s) => !s.archived)?.id || 'OBJ-001'
  );
  const activeSub = useMemo(
    () => state.subcontractors.find((s) => s.id === activeContract?.partnerId),
    [state.subcontractors, activeContract]
  );

  const [period, setPeriod] = useState('Ноември 2026');
  const [materialsDeductedEur, setMaterialsDeductedEur] = useState('1200');
  const [advanceRecoveryEur, setAdvanceRecoveryEur] = useState('1500');
  const [zudReady, setZudReady] = useState(true);
  const [stageNonBlocking, setStageNonBlocking] = useState(false);
  const [attachmentName, setAttachmentName] = useState('');
  const [act19ParsedDoc, setAct19ParsedDoc] = useState<UniversalParsedDocument | null>(null);
  const [act19FileUrl, setAct19FileUrl] = useState<string | null>(null);
  const [act19Zoom, setAct19Zoom] = useState<number>(100);
  const [notes, setNotes] = useState('');
  const [activeTab, setActiveTab] = useState<'lines' | 'import'>('lines');

  const [items, setItems] = useState<ErpAct19LineItem[]>([
    {
      lineId: 'A19-L1',
      description: 'Зидария тухла Wienerberger 25см · ет. 4–5',
      unit: 'м²',
      qty: 320,
      unitPriceEur: 24.5,
      totalEur: 7840,
    },
    {
      lineId: 'A19-L2',
      description: 'Вътрешна машинна гипсова мазилка MP75',
      unit: 'м²',
      qty: 540,
      unitPriceEur: 11.8,
      totalEur: 6372,
    },
  ]);

  const [pasteText, setPasteText] = useState(
    'Зидария тухла 25см; 320; м²; 24.50\nВътрешна мазилка MP75; 540; м²; 11.80'
  );

  const grossEur = useMemo(
    () => Number(items.reduce((s, r) => s + Number((r.qty * r.unitPriceEur).toFixed(2)), 0).toFixed(2)),
    [items]
  );
  const retentionPct = activeContract?.retentionPct ?? 5;
  const retentionEur = Number(((grossEur * retentionPct) / 100).toFixed(2));
  const matDedNum = Number(materialsDeductedEur || 0);
  const advRecNum = Number(advanceRecoveryEur || 0);

  // Чакащи прихващания (щети / неустойки) на избрания подизпълнител, още неудържани в Акт 19
  const pendingBackcharges = useMemo(() => {
    const subId = activeContract?.partnerId;
    if (!subId) return [];
    const reservedInActs = new Set(
      state.act19List
        .filter((a) => a.status !== 'rejected')
        .flatMap((a) => a.deductedClaimIds || [])
    );
    return state.claims.filter(
      (c) =>
        c.subcontractorId === subId &&
        !c.deductedInAct19Id &&
        !reservedInActs.has(c.id) &&
        (c.status === 'approved' || c.status === 'pending') &&
        (c.kind !== 'supplier_claim' || c.deductFromAct19) &&
        c.amountEur > 0
    );
  }, [state.claims, state.act19List, activeContract]);
  const [selectedClaimIds, setSelectedClaimIds] = useState<string[]>([]);
  const effectiveClaimIds = selectedClaimIds.filter((id) => pendingBackcharges.some((c) => c.id === id));
  const backchargesEur = Number(
    pendingBackcharges
      .filter((c) => effectiveClaimIds.includes(c.id))
      .reduce((s, c) => s + c.amountEur, 0)
      .toFixed(2)
  );
  const netPayableEur = Number(
    Math.max(0, grossEur - retentionEur - matDedNum - advRecNum - backchargesEur).toFixed(2)
  );

  const prevActedEur = useMemo(
    () =>
      state.act19List
        .filter((a) => a.contractId === activeContract?.id)
        .reduce((s, a) => s + a.grossAmountEur, 0),
    [state.act19List, activeContract]
  );
  const contractRemainingEur = Number(
    ((activeContract?.totalValueEur || 0) - prevActedEur).toFixed(2)
  );
  const exceedsLimit = activeContract ? grossEur > contractRemainingEur : false;

  const updateRow = (lineId: string, patch: Partial<ErpAct19LineItem>) => {
    setItems((prev) =>
      prev.map((r) => {
        if (r.lineId !== lineId) return r;
        const next = { ...r, ...patch };
        next.totalEur = Number((Number(next.qty || 0) * Number(next.unitPriceEur || 0)).toFixed(2));
        return next;
      })
    );
  };

  const applyAct19ParsedDoc = (doc: UniversalParsedDocument, sourceName = '') => {
    const summaryMeta = extractAct19SummaryMeta(doc, state.sites, sourceName || doc.fileName);
    if (summaryMeta.siteId) {
      setSiteId(summaryMeta.siteId);
    }
    if (doc.extractedMeta.matchedSubcontractorId) {
      const matchedCon =
        subContracts.find(
          (c) =>
            c.partnerId === doc.extractedMeta.matchedSubcontractorId &&
            (!summaryMeta.siteId || c.siteId === summaryMeta.siteId)
        ) ||
        subContracts.find((c) => c.partnerId === doc.extractedMeta.matchedSubcontractorId);
      if (matchedCon) {
        setContractId(matchedCon.id);
        if (!summaryMeta.siteId && matchedCon.siteId) {
          setSiteId(matchedCon.siteId);
        }
      }
    } else if (summaryMeta.siteId) {
      const siteContract = subContracts.find((c) => c.siteId === summaryMeta.siteId);
      if (siteContract) setContractId(siteContract.id);
    }
    if (doc.extractedText) {
      setPasteText(doc.extractedText);
    }
    if (summaryMeta.materialsDeductedEur !== undefined) {
      setMaterialsDeductedEur(String(summaryMeta.materialsDeductedEur));
    }
    if (summaryMeta.advanceRecoveryEur !== undefined) {
      setAdvanceRecoveryEur(String(summaryMeta.advanceRecoveryEur));
    }

    const workLines = doc.extractedLines.filter(
      (ln) =>
        !/^(?:общо|всичко|сума|ддс|удръжк|приспаднат|удържан|гаранци|за\s+плащане|нето|аванс)\b/iu.test(
          ln.rawDescription.trim()
        )
    );
    if (workLines.length > 0) {
      const mapped: ErpAct19LineItem[] = workLines.map((ln, idx) => ({
        lineId: `UDR-A19-${idx + 1}-${Date.now()}`,
        description: ln.rawDescription,
        unit: ln.unit || 'м²',
        qty: ln.quantity,
        unitPriceEur: ln.unitPriceEur,
        totalEur: ln.lineTotalEur,
      }));
      setItems(mapped);
      setActiveTab('lines');
      return mapped.length;
    }
    return 0;
  };

  const handleUniversalAct19File = async (file: File | undefined) => {
    if (!file) return;
    setAttachmentName(file.name);
    try {
      const doc = await readUniversalBusinessDocument(file, {
        catalogContext: {
          materials: state.materials,
          kssMappingRules: state.kssMappingRules,
          suppliers: state.suppliers,
          subcontractors: state.subcontractors,
          sites: state.sites,
        },
      });
      setAct19ParsedDoc(doc);
      if (doc.format === 'pdf' || doc.format === 'image') {
        setAct19FileUrl(URL.createObjectURL(file));
      } else {
        setAct19FileUrl(null);
      }
      const count = applyAct19ParsedDoc(doc, file.name);
      if (count > 0) {
        showToast(`Заредени ${count} СМР позиции от ${file.name}.`, 'ok');
      } else {
        showToast(`Файлът ${file.name} е прикачен за преглед към Акт 19.`, 'ok');
      }
    } catch {
      showToast('Неуспешно разчитане на файла.', 'warn');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await handleUniversalAct19File(file);
    e.target.value = '';
  };

  const handleParseText = () => {
    const parsed: ErpAct19LineItem[] = pasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line, i) => {
        const p = line.split(/[;,|\t]/).map((x) => x.trim());
        const desc = p[0] || '';
        const qty = Number((p[1] || '0').replace(',', '.'));
        const unit = p.length >= 4 ? p[2] : 'м²';
        const price = Number((p.length >= 4 ? p[3] : p[2] || '0').replace(',', '.'));
        return desc && qty > 0 && price > 0
          ? {
              lineId: `TXT-${i + 1}-${Date.now()}`,
              description: desc,
              unit,
              qty,
              unitPriceEur: price,
              totalEur: Number((qty * price).toFixed(2)),
            }
          : null;
      })
      .filter((x): x is ErpAct19LineItem => Boolean(x));
    if (parsed.length === 0) {
      showToast('Не са открити валидни редове (формат: СМР позиция; К-во; Мярка; Ед. цена).', 'warn');
      return;
    }
    setItems(parsed);
    setActiveTab('lines');
    showToast(`Заредени ${parsed.length} СМР позиции в Акт 19.`, 'ok');
  };

  const handleSave = async () => {
    if (!activeContract) {
      showToast('Изберете валиден договор с подизпълнител.', 'warn');
      return;
    }
    if (grossEur <= 0) {
      showToast('Добавете поне една СМР позиция със стойност > 0.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.createAct19(ctx, {
          subcontractorId: activeContract.partnerId,
          contractId: activeContract.id,
          siteId: siteId || activeContract.siteId,
          period,
          items,
          attachmentName: attachmentName || undefined,
          notes,
          grossAmountEur: grossEur,
          materialsDeductedEur: matDedNum,
          advanceRecoveryEur: advRecNum,
          stageCompletedNonBlocking: stageNonBlocking,
          zudReady,
          deductedClaimIds: effectiveClaimIds.length > 0 ? effectiveClaimIds : undefined,
        }),
      'Протокол Акт 19 е съставен и изпратен за одобрение.'
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-main">
      <div className="erp-doc-actionbar">
        <div className="erp-doc-actionbar-left">
          <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
            ← Назад
          </button>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="erp-doc-title">Нов Протокол Образец 19</span>
              <span className={`badge ${exceedsLimit ? 'red' : 'green'}`}>
                {exceedsLimit ? 'Надвишава лимита' : 'В договорен лимит'}
              </span>
              <span className={`badge ${zudReady ? 'green' : 'amber'}`}>
                {zudReady ? 'ЗУТ Изряден' : 'Чака ЗУТ'}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
              Многоредова количествена сметка · Автоматично приспадане на материали АРТЕКС, аванс и гаранция
            </div>
          </div>
        </div>
        <div className="erp-doc-actionbar-right">
          <button type="button" className="erp-doc-btn-primary" disabled={busy} onClick={() => void handleSave()}>
            <ErpIcon name="check" size={14} />
            <span>Генерирай Акт 19</span>
          </button>
        </div>
      </div>

      <div className="erp-doc-header-3col">
        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Договор и период</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Договор с подизпълнител *</label>
              <ErpCombobox
                searchable
                value={contractId}
                onChange={(e) => {
                  const nextConId = e.target.value;
                  setContractId(nextConId);
                  const nextCon = subContracts.find((c) => c.id === nextConId);
                  if (nextCon?.siteId) setSiteId(nextCon.siteId);
                }}
              >
                {subContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} · {c.partnerName} ({fmtScopedEur(c.totalValueEur, canSeePrices)})
                  </option>
                ))}
              </ErpCombobox>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Строителен обект *</label>
              <ErpCombobox searchable value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {state.sites
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
              </ErpCombobox>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Отчетен период *</label>
              <input value={period} onChange={(e) => setPeriod(e.target.value)} />
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: '#0f294a', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={zudReady}
                  onChange={(e) => setZudReady(e.target.checked)}
                />
                Налична ЗУТ документация (Акт 7 / 12 / 14 / 15)
              </label>
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: '#334155' }}>
                <input
                  type="checkbox"
                  checked={stageNonBlocking}
                  onChange={(e) => setStageNonBlocking(e.target.checked)}
                />
                Етап в ход (неблокиращ режим)
              </label>
            </div>
          </div>
        </div>

        <div className="erp-doc-card">
          <div className="erp-doc-card-title">
            <span>Удръжки и сканиран протокол</span>
          </div>
          <div className="erp-doc-field-grid">
            <div className="erp-doc-field">
              <label>Подизпълнител</label>
              <input value={activeSub?.name || activeContract?.partnerName || '-'} readOnly style={{ background: '#f8fafc' }} />
            </div>
            <div className="erp-doc-field">
              <label>Остатък по договор</label>
              <input
                value={fmtScopedEur(contractRemainingEur, canSeePrices)}
                readOnly
                style={{ background: '#f8fafc', fontWeight: 700, color: exceedsLimit ? '#dc2626' : '#15803d' }}
              />
            </div>
            <div className="erp-doc-field">
              <label>Приспаднати материали АРТЕКС (€)</label>
              <input
                type="number"
                value={materialsDeductedEur}
                onChange={(e) => setMaterialsDeductedEur(e.target.value)}
              />
            </div>
            <div className="erp-doc-field">
              <label>Възстановяване на аванс (€)</label>
              <input
                type="number"
                value={advanceRecoveryEur}
                onChange={(e) => setAdvanceRecoveryEur(e.target.value)}
              />
            </div>
            <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
              <label>Коментар и прикачен подписан Акт 19</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Забележка от техн. контрол..."
                />
                <label className="btn btn-sm" style={{ cursor: 'pointer', flexShrink: 0 }}>
                  <ErpIcon name="upload" size={13} />
                  <span>{attachmentName ? attachmentName.slice(0, 16) : '+ Качи файл'}</span>
                  <input
                    type="file"
                    accept={ACCEPT_ALL_BUSINESS_DOCS}
                    style={{ display: 'none' }}
                    onChange={handleImportFile}
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="erp-doc-card-fin">
          <div className="erp-doc-card-title">
            <span>Разплащане Акт 19 (EUR)</span>
            <span className="badge blue">{items.length} поз.</span>
          </div>
          <div className="erp-doc-fin-row">
            <span>Брутна сума СМР</span>
            <strong>{fmtEur(grossEur)}</strong>
          </div>
          <div className="erp-doc-fin-row">
            <span>Гаранция ({retentionPct}%)</span>
            <strong style={{ color: '#b45309' }}>-{fmtEur(retentionEur)}</strong>
          </div>
          <div className="erp-doc-fin-row">
            <span>Материали + Аванс</span>
            <strong style={{ color: '#b45309' }}>-{fmtEur(matDedNum + advRecNum)}</strong>
          </div>
          {backchargesEur > 0 && (
            <div className="erp-doc-fin-row">
              <span>Прихващания (щети / неустойки)</span>
              <strong style={{ color: '#b91c1c' }}>-{fmtEur(backchargesEur)}</strong>
            </div>
          )}
          <div className="erp-doc-fin-total">
            <span>Нетно за плащане</span>
            <strong style={{ color: '#15803d' }}>{fmtEur(netPayableEur)}</strong>
          </div>
          {activeSub && (
            <div style={{ marginTop: 8 }}>
              <EikValidityBadge eik={activeSub.eik} vatNumber={activeSub.vatNumber} />
            </div>
          )}
          {pendingBackcharges.length > 0 && (
            <div style={{ marginTop: 10, borderTop: '1px solid #e2e8f0', paddingTop: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                Чакащи прихващания за {activeSub?.name || 'подизпълнителя'}
              </div>
              {pendingBackcharges.map((c) => (
                <label
                  key={c.id}
                  style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, marginBottom: 4 }}
                >
                  <input
                    type="checkbox"
                    checked={effectiveClaimIds.includes(c.id)}
                    onChange={(e) =>
                      setSelectedClaimIds((prev) =>
                        e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)
                      )
                    }
                  />
                  <span>
                    <strong>{c.code}</strong> · {fmtEur(c.amountEur)}
                    <span style={{ color: '#64748b' }}> · {c.reason}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* TOP ACUMATICA TABS */}
      <div className="erp-doc-table-section">
        <div className="erp-doc-tabs" role="tablist">
          <button
            type="button"
            className={`erp-doc-tab ${activeTab === 'lines' ? 'active' : ''}`}
            onClick={() => setActiveTab('lines')}
          >
            Актувани СМР позиции ({items.length})
          </button>
          <button
            type="button"
            className={`erp-doc-tab ${activeTab === 'import' ? 'active' : ''}`}
            onClick={() => setActiveTab('import')}
          >
            Импорт от Excel / CSV
          </button>
        </div>

        <div className="erp-doc-table-panel">
          {activeTab === 'lines' ? (
            <>
              <div className="erp-doc-addbar">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span style={{ fontSize: 12, color: '#475569', fontWeight: 600 }}>
                    Редактирайте количествата или добавете нов СМР ред
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      setItems((prev) => [
                        ...prev,
                        {
                          lineId: `A19-L${Date.now()}`,
                          description: '',
                          unit: 'м²',
                          qty: 10,
                          unitPriceEur: 15,
                          totalEur: 150,
                        },
                      ])
                    }
                  >
                    + Добави СМР позиция
                  </button>
                </div>
              </div>
              <div className="table-wrap">
                <table className="erp-doc-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>№</th>
                      <th>Описание на СМР</th>
                      <th style={{ width: 90 }}>Мярка</th>
                      <th style={{ width: 110 }}>Количество</th>
                      <th style={{ width: 120 }}>Ед. цена (€)</th>
                      <th style={{ width: 130 }}>Сума (€)</th>
                      <th style={{ width: 42 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row, idx) => (
                      <tr key={row.lineId}>
                        <td style={{ color: '#94a3b8', fontWeight: 700 }}>
                          {String(idx + 1).padStart(2, '0')}
                        </td>
                        <td>
                          <input
                            className="input"
                            style={{ width: '100%', height: 30, fontSize: 12.5 }}
                            value={row.description}
                            placeholder="Наименование на СМР..."
                            onChange={(e) => updateRow(row.lineId, { description: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            style={{ width: 76, height: 30, fontSize: 12 }}
                            value={row.unit}
                            onChange={(e) => updateRow(row.lineId, { unit: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="erp-doc-qty-input"
                            type="number"
                            step="0.1"
                            value={row.qty}
                            onChange={(e) => updateRow(row.lineId, { qty: Number(e.target.value || 0) })}
                          />
                        </td>
                        <td>
                          <input
                            className="erp-doc-qty-input"
                            type="number"
                            step="0.01"
                            value={row.unitPriceEur}
                            onChange={(e) =>
                              updateRow(row.lineId, { unitPriceEur: Number(e.target.value || 0) })
                            }
                          />
                        </td>
                        <td style={{ fontWeight: 700, color: '#0f294a', whiteSpace: 'nowrap' }}>
                          {fmtEur(row.totalEur)}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ color: '#dc2626', padding: '2px 7px' }}
                            onClick={() => setItems((prev) => prev.filter((x) => x.lineId !== row.lineId))}
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <ErpUniversalUploadDropzone
                onFileSelected={(f) => void handleUniversalAct19File(f)}
                buttonLabel="+ Качи файл за Акт 19 (PDF / Excel / Word / CSV / Снимка)"
                subLabel="Автоматично разпознава СМР позиции и удръжки от .xlsx, .xls, .csv, .docx, .pdf или снимка"
              />
              {(act19ParsedDoc || act19FileUrl) && (
                <ErpUniversalDocViewer
                  parsedDoc={act19ParsedDoc}
                  fileUrl={act19FileUrl}
                  zoomPct={act19Zoom}
                  onZoomChange={setAct19Zoom}
                  onSelectSheet={(idx) => {
                    if (!act19ParsedDoc) return;
                    const nextDoc = selectSheetFromParsedDoc(act19ParsedDoc, idx, {
                      materials: state.materials,
                      kssMappingRules: state.kssMappingRules,
                    });
                    setAct19ParsedDoc(nextDoc);
                    applyAct19ParsedDoc(nextDoc);
                  }}
                  minHeight={260}
                />
              )}
              <textarea
                className="textarea"
                rows={6}
                style={{ width: '100%', fontFamily: 'monospace', fontSize: 12.5 }}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="erp-doc-btn-primary" onClick={handleParseText}>
                  Зареди позициите в Акт 19
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
