'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import { useErp } from '@/lib/erp/context';
import { defaultSiteIdForScope } from '@/lib/erp/catalog';
import { nextSiteAndWarehouseCode } from '@/lib/erp/codeGenerator';
import { uploadErpEvidencePhoto } from '@/lib/erp/storage';
import type {
  DocumentLineItem,
  ErpVipBlockedMaterial,
  ErpVipReplacementItem,
} from '@/lib/erp/types';
import { ACCEPT_ALL_BUSINESS_DOCS } from '@/lib/erp/universalDocReader';
import { ErpIcon, fmtEur, fmtUnitBg } from './ErpIcons';

interface UploadedDocFile {
  name: string;
  url: string;
  storagePath?: string;
  isPdf: boolean;
  persisted: boolean;
}

/* ============================================================================
 * 1. REWORK & UNFORESEEN SMR WORKSPACE (Преправки и Непредвидени СМР)
 * ========================================================================== */
interface ReworkLineDraft {
  id: string;
  materialId: string;
  description: string;
  unit: string;
  qty: number;
  unitPriceEur: number;
}

export function ReworkUnforeseenWorkspace({
  initialKind = 'brigade_damage',
  onBack,
}: {
  initialKind?: 'brigade_damage' | 'unforeseen_smr';
  onBack: () => void;
}) {
  const { state, storageUid, selectedSiteId, lockedSiteId, canSeePrices, busy, runMutation, showToast } =
    useErp();

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const activeMaterials = useMemo(
    () => state.materials.filter((m) => !m.archived),
    [state.materials]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [kind, setKind] = useState<'brigade_damage' | 'unforeseen_smr'>(initialKind);
  const [siteId, setSiteId] = useState(defaultSite);
  const [levelLabel, setLevelLabel] = useState('Кота +6.00 (Етаж 2)');
  const [subcontractorId, setSubcontractorId] = useState(
    state.subcontractors.find((s) => !s.archived)?.id || ''
  );
  const [brigadeId, setBrigadeId] = useState(state.brigades[0]?.id || '');
  const [docDate, setDocDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [holdPayment, setHoldPayment] = useState(true);
  const [tab, setTab] = useState<'lines' | 'evidence'>('lines');

  const [lines, setLines] = useState<ReworkLineDraft[]>([
    {
      id: 'RW-1',
      materialId: '',
      description: 'Преправка на мазилка и шпакловка след констатиран дефект',
      unit: 'м²',
      qty: 25,
      unitPriceEur: 28,
    },
  ]);

  const [files, setFiles] = useState<UploadedDocFile[]>([]);
  const [uploading, setUploading] = useState(false);

  const totalEur = useMemo(
    () => Number(lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.unitPriceEur || 0), 0).toFixed(2)),
    [lines]
  );

  const handleUploadEvidence = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    const added: UploadedDocFile[] = [];
    let cloudCount = 0;
    try {
      for (const f of Array.from(fileList)) {
        const isPdf = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');
        let url = URL.createObjectURL(f);
        let storagePath: string | undefined;
        let persisted = false;
        if (storageUid && (f.type.startsWith('image/') || isPdf)) {
          try {
            const up = await uploadErpEvidencePhoto({ uid: storageUid, folder: 'claims', file: f });
            url = up.downloadUrl;
            storagePath = up.storagePath;
            persisted = true;
            cloudCount += 1;
          } catch {
            // Local preview fallback
          }
        }
        added.push({ name: f.name, url, storagePath, isPdf, persisted });
      }
      setFiles((prev) => [...prev, ...added]);
      showToast(
        cloudCount > 0
          ? `Качени ${cloudCount} доказателствени файла в облачния архив.`
          : `Прикачени ${added.length} файла към протокола.`,
        'ok'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    const valid = lines.filter(
      (l) => l.description.trim() && Number(l.qty) > 0 && Number(l.unitPriceEur) > 0
    );
    if (valid.length === 0) {
      showToast('Добавете поне една позиция с описание, количество и цена > 0.', 'warn');
      return;
    }
    const finalReason =
      reason.trim() ||
      valid.map((l) => `${l.description.trim()} (${l.qty} ${l.unit})`).join('; ');

    const docItems: DocumentLineItem[] = valid.map((l, idx) => {
      const mat = l.materialId ? activeMaterials.find((m) => m.id === l.materialId) : undefined;
      const lineTotal = Number((Number(l.qty) * Number(l.unitPriceEur)).toFixed(2));
      return {
        lineId: `RWL-${idx + 1}`,
        materialId: mat?.id || `SMR-${idx + 1}`,
        code: mat?.code || (kind === 'brigade_damage' ? 'ЩТ-СМР' : 'НСМР'),
        materialName: l.description.trim(),
        unit: l.unit.trim() || 'бр.',
        qtyClaimed: Number(l.qty),
        unitPriceEur: Number(l.unitPriceEur),
        lineTotalEur: lineTotal,
        lineStatus: 'claim_flagged',
      };
    });

    const res = await runMutation(
      (eng, ctx) =>
        eng.createReworkOrClaim(ctx, {
          kind,
          siteId,
          levelLabel,
          subcontractorId: subcontractorId || undefined,
          brigadeId: brigadeId || undefined,
          amountEur: totalEur,
          reason: finalReason,
          items: docItems,
          holdPayment,
          photoNames: files.map((f) => f.name),
          photoUrls: files.filter((f) => f.persisted).map((f) => f.url),
          photoStoragePaths: files.filter((f) => f.storagePath).map((f) => f.storagePath!),
          photoAttachmentName: files[0]?.name,
        }),
      kind === 'brigade_damage'
        ? `Протоколът за преправка (${valid.length} поз., ${fmtEur(totalEur)}) е записан за удръжка от Акт 19.`
        : `Протоколът за непредвидени СМР (${valid.length} поз., ${fmtEur(totalEur)}) е изпратен за ОКД одобрение.`
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-shell">
      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към списъка
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">
                  {kind === 'brigade_damage'
                    ? 'Нов протокол: Преправка / Щета от бригада'
                    : 'Нов протокол: Непредвидени СМР'}
                </span>
                <span className={`badge ${kind === 'brigade_damage' ? 'red' : 'amber'}`}>
                  {kind === 'brigade_damage' ? 'Удръжка от Акт 19' : 'Чака ОКД одобрение'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                Многоредово остойностяване на преправки, щети и извъндоговорни СМР с фото доказателства
              </div>
            </div>
          </div>
          <div className="erp-doc-actionbar-right">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy || uploading}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>Запиши протокола</span>
            </button>
          </div>
        </div>

        {/* 3-Column Acumatica Header */}
        <div className="erp-doc-header-3col">
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Реквизити на протокола</span>
              <span className="badge slate">{kind === 'brigade_damage' ? 'ЩТ-НОВ' : 'НСМР-НОВ'}</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Тип протокол *</label>
                <ErpCombobox
                  value={kind}
                  onChange={(e) => setKind(e.target.value as 'brigade_damage' | 'unforeseen_smr')}
                >
                  <option value="brigade_damage">Преправка / Щета за сметка на бригада</option>
                  <option value="unforeseen_smr">Непредвидени СМР извън договор</option>
                </ErpCombobox>
              </div>
              <div className="erp-doc-field">
                <label>Дата на констатация</label>
                <input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
              </div>
              <div className="erp-doc-field">
                <label>Статус</label>
                <input value="Чака ОКД одобрение" readOnly style={{ background: '#f8fafc' }} />
              </div>
              <label className="erp-doc-checkbox-row">
                <input
                  type="checkbox"
                  checked={holdPayment}
                  onChange={(e) => setHoldPayment(e.target.checked)}
                />
                <span>Задръж плащане / автоматична удръжка от Акт 19</span>
              </label>
            </div>
          </div>

          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Обект и Отговорност</span>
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
                <label>Ниво / Кота / Зона</label>
                <input
                  value={levelLabel}
                  onChange={(e) => setLevelLabel(e.target.value)}
                  placeholder="напр. Кота +6.00, Секция А"
                />
              </div>
              <div className="erp-doc-field">
                <label>Подизпълнител (Акт 19)</label>
                <ErpCombobox value={subcontractorId} onChange={(e) => setSubcontractorId(e.target.value)}>
                  <option value="">Без подизпълнител</option>
                  {state.subcontractors
                    .filter((s) => !s.archived)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} (ЕИК {s.eik})
                      </option>
                    ))}
                </ErpCombobox>
              </div>
              <div className="erp-doc-field">
                <label>Отговорна бригада</label>
                <ErpCombobox value={brigadeId} onChange={(e) => setBrigadeId(e.target.value)}>
                  <option value="">Без конкретна бригада</option>
                  {state.brigades.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {b.leaderName}
                    </option>
                  ))}
                </ErpCombobox>
              </div>
            </div>
          </div>

          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Финансово обобщение</span>
            </div>
            <div className="erp-doc-fin-row">
              <span>Позиции в протокола</span>
              <strong>{lines.length} реда</strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Режим Акт 19</span>
              <strong>{holdPayment ? 'Удръжка активна' : 'Само отчет'}</strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Прикачени доказателства</span>
              <strong>{files.length} файла</strong>
            </div>
            <div className="erp-doc-fin-total">
              <span>Общо (EUR)</span>
              <strong style={{ color: '#dc2626' }}>
                {canSeePrices ? fmtEur(totalEur) : 'Скрита сума'}
              </strong>
            </div>
          </div>
        </div>

        {/* Crisp Top Tabs */}
        <div className="erp-doc-table-section">
          <div className="erp-doc-tabs" role="tablist">
            <button
              type="button"
              className={`erp-doc-tab ${tab === 'lines' ? 'active' : ''}`}
              onClick={() => setTab('lines')}
            >
              Позиции на преправката / СМР ({lines.length})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${tab === 'evidence' ? 'active' : ''}`}
              onClick={() => setTab('evidence')}
            >
              Снимки и констативен протокол ({files.length})
            </button>
          </div>

          <div className="erp-doc-panel" style={{ borderTopLeftRadius: 0 }}>
            {tab === 'lines' ? (
              <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="erp-doc-field">
                  <label>Обща констатация и техническа обосновка</label>
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Опишете причината за преправката или необходимостта от непредвидени СМР..."
                  />
                </div>

                <div className="table-wrap">
                  <table className="erp-doc-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>№</th>
                        <th style={{ width: 200 }}>Материал от каталог (по избор)</th>
                        <th>Описание на преправка / СМР *</th>
                        <th style={{ width: 82 }}>Мярка</th>
                        <th style={{ width: 96 }}>К-во</th>
                        <th style={{ width: 112 }}>Ед. цена (€)</th>
                        <th style={{ width: 112 }}>Сума (€)</th>
                        <th style={{ width: 42 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l, idx) => {
                        const rowTotal = Number((Number(l.qty || 0) * Number(l.unitPriceEur || 0)).toFixed(2));
                        return (
                          <tr key={l.id}>
                            <td style={{ color: '#94a3b8', fontWeight: 700 }}>{String(idx + 1).padStart(2, '0')}</td>
                            <td>
                              <ErpCombobox
                                className="select"
                                style={{ height: 32, fontSize: 12 }}
                                value={l.materialId}
                                onChange={(e) => {
                                  const mat = activeMaterials.find((m) => m.id === e.target.value);
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.id === l.id
                                        ? {
                                            ...x,
                                            materialId: e.target.value,
                                            description: mat ? mat.name : x.description,
                                            unit: mat ? mat.unit : x.unit,
                                            unitPriceEur: mat ? mat.unitPriceEur : x.unitPriceEur,
                                          }
                                        : x
                                    )
                                  );
                                }}
                              >
                                <option value="">Свободна СМР позиция</option>
                                {activeMaterials.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.code} · {m.name}
                                  </option>
                                ))}
                              </ErpCombobox>
                            </td>
                            <td>
                              <input
                                className="input"
                                style={{ height: 32 }}
                                value={l.description}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) => (x.id === l.id ? { ...x, description: e.target.value } : x))
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="input"
                                style={{ height: 32 }}
                                value={l.unit}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) => (x.id === l.id ? { ...x, unit: e.target.value } : x))
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="input"
                                type="number"
                                min="0"
                                step="any"
                                style={{ height: 32 }}
                                value={l.qty}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) => (x.id === l.id ? { ...x, qty: Number(e.target.value) } : x))
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="input"
                                type="number"
                                min="0"
                                step="any"
                                style={{ height: 32 }}
                                value={l.unitPriceEur}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.id === l.id ? { ...x, unitPriceEur: Number(e.target.value) } : x
                                    )
                                  )
                                }
                              />
                            </td>
                            <td style={{ fontWeight: 700, color: '#0f294a' }}>
                              {canSeePrices ? fmtEur(rowTotal) : 'Скрита'}
                            </td>
                            <td>
                              {lines.length > 1 && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setLines((prev) => prev.filter((x) => x.id !== l.id))}
                                >
                                  ✕
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setLines((prev) => [
                        ...prev,
                        {
                          id: `RW-${Date.now()}`,
                          materialId: '',
                          description: '',
                          unit: 'м²',
                          qty: 1,
                          unitPriceEur: 0,
                        },
                      ])
                    }
                  >
                    + Добави позиция
                  </button>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#dc2626' }}>
                    Общо по протокола: {canSeePrices ? fmtEur(totalEur) : 'Скрита сума'}
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                      Снимки от обекта и подписани протоколи
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      Файловете се качват директно в защитения архив (JPG, PNG, PDF).
                    </div>
                  </div>
                  <label className="btn btn-sm btn-primary" style={{ cursor: 'pointer' }}>
                    <ErpIcon name="upload" size={14} />
                    <span>{uploading ? 'Качване...' : '+ Качи файл (PDF / Excel / Word / CSV / Снимка)'}</span>
                    <input
                      type="file"
                      accept={ACCEPT_ALL_BUSINESS_DOCS}
                      multiple
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleUploadEvidence(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {files.length === 0 ? (
                  <div style={{ padding: 24, textAlign: 'center', background: '#f8fafc', borderRadius: 8, color: '#64748b' }}>
                    Все още няма прикачени снимки или констативни протоколи.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
                    {files.map((f, i) => (
                      <div
                        key={`${f.name}-${i}`}
                        style={{
                          border: '1px solid #cbd5e1',
                          borderRadius: 8,
                          padding: 10,
                          background: '#ffffff',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        {!f.isPdf ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={f.url}
                            alt={f.name}
                            style={{ width: '100%', height: 110, objectFit: 'cover', borderRadius: 6 }}
                          />
                        ) : (
                          <div style={{ height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#eff6ff', borderRadius: 6, color: '#1e3a5f', fontWeight: 700 }}>
                            PDF Документ
                          </div>
                        )}
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#0f294a', wordBreak: 'break-word' }}>
                          {f.name}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span className={`badge ${f.persisted ? 'green' : 'slate'}`}>
                            {f.persisted ? 'В облака' : 'Прикачен'}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                          >
                            Премахни
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. SUBCONTRACTOR CREATION WORKSPACE (Нов подизпълнител)
 * ========================================================================== */
export function SubcontractorWorkspace({ onBack }: { onBack: () => void }) {
  const { state, selectedSiteId, lockedSiteId, busy, runMutation, showToast } = useErp();
  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [name, setName] = useState('');
  const [eik, setEik] = useState('');
  const [specialty, setSpecialty] = useState('Зидарии, мазилки и довършителни СМР');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [selectedSites, setSelectedSites] = useState<string[]>([defaultSite]);

  const toggleSite = (id: string) => {
    setSelectedSites((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((s) => s !== id) : prev) : [...prev, id]
    );
  };

  const handleSave = async () => {
    if (!name.trim() || !eik.trim()) {
      showToast('Въведете наименование на фирмата и ЕИК.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.createSubcontractor(ctx, {
          name: name.trim(),
          eik: eik.trim(),
          specialty: specialty.trim() || 'Строителни СМР',
          siteIds: selectedSites,
          contactPerson: contactPerson.trim() || 'Отговорник',
          phone: phone.trim() || '-',
        }),
      `Подизпълнителят „${name.trim()}“ е регистриран успешно.`
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-shell">
      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към списъка
            </button>
            <div>
              <div className="erp-doc-title">Нов подизпълнител</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                Регистрация на партньорска строителна фирма за договори по ЗУТ и Акт 19
              </div>
            </div>
          </div>
          <div className="erp-doc-actionbar-right">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>Създай подизпълнител</span>
            </button>
          </div>
        </div>

        <div className="erp-doc-header-3col">
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Фирмени данни</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Наименование на фирмата *</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="напр. Строй Корект Инженеринг ЕООД"
                />
              </div>
              <div className="erp-doc-field">
                <label>ЕИК / Булстат *</label>
                <input value={eik} onChange={(e) => setEik(e.target.value)} placeholder="206123456" />
              </div>
              <div className="erp-doc-field">
                <label>Специалност / СМР профил</label>
                <input value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Лице за контакт</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Управител / Отговорник</label>
                <input
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="Инж. Георги Димитров"
                />
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Телефон за връзка</label>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+359 888 ..."
                />
              </div>
            </div>
          </div>

          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Разпределени обекти ({selectedSites.length})</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {activeSites.map((s) => (
                <label key={s.id} className="erp-doc-checkbox-row">
                  <input
                    type="checkbox"
                    checked={selectedSites.includes(s.id)}
                    onChange={() => toggleSite(s.id)}
                  />
                  <span>
                    {s.name} ({s.code})
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. VIP CLIENT CHANGE WORKSPACE (VIP клиентски промени + Блокиране в КСС)
 * ========================================================================== */
export function VipChangeWorkspace({ onBack }: { onBack: () => void }) {
  const { state, storageUid, selectedSiteId, lockedSiteId, effectiveUser, canSeePrices, busy, runMutation, showToast } =
    useErp();

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const activeMaterials = useMemo(
    () => state.materials.filter((m) => !m.archived),
    [state.materials]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [siteId, setSiteId] = useState(defaultSite);
  const [propertyUnit, setPropertyUnit] = useState('Ап. 21');
  const [levelLabel, setLevelLabel] = useState('Етаж 6 (Кота +18.00)');
  const [clientName, setClientName] = useState('');
  const [owner, setOwner] = useState(effectiveUser?.name || 'Отговорник VIP');
  const [requestedChange, setRequestedChange] = useState(
    'Преминаване към дизайнерски гранитогрес и подово отопление'
  );
  const [tab, setTab] = useState<'materials' | 'annex'>('materials');

  const [blockedMaterials, setBlockedMaterials] = useState<ErpVipBlockedMaterial[]>(() => {
    const first = activeMaterials.find((m) => m.id === 'MAT-10') || activeMaterials[0];
    return first
      ? [
          {
            materialId: first.id,
            materialCode: first.code,
            materialName: first.name,
            unit: first.unit,
            kssReduceQty: 40,
            unitPriceEur: first.unitPriceEur,
          },
        ]
      : [];
  });
  const [addBlockMatId, setAddBlockMatId] = useState(activeMaterials[0]?.id || '');

  const [replacementItems, setReplacementItems] = useState<ErpVipReplacementItem[]>([
    {
      description: 'Дизайнерски италиански гранитогрес 120x60 + монтаж',
      qty: 40,
      unit: 'м²',
      unitPriceEur: 95,
      totalEur: 3800,
    },
  ]);

  const [annexFile, setAnnexFile] = useState<UploadedDocFile | null>(null);
  const [uploading, setUploading] = useState(false);

  const totalBlockedEur = useMemo(
    () =>
      Number(
        blockedMaterials
          .reduce((s, b) => s + Number(b.kssReduceQty || 0) * Number(b.unitPriceEur || 0), 0)
          .toFixed(2)
      ),
    [blockedMaterials]
  );
  const totalReplaceEur = useMemo(
    () =>
      Number(
        replacementItems
          .reduce((s, r) => s + Number(r.qty || 0) * Number(r.unitPriceEur || 0), 0)
          .toFixed(2)
      ),
    [replacementItems]
  );
  const netDeltaEur = Number((totalReplaceEur - totalBlockedEur).toFixed(2));

  const handleUploadAnnex = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    let url = URL.createObjectURL(file);
    let storagePath: string | undefined;
    let persisted = false;
    try {
      if (storageUid && (file.type.startsWith('image/') || isPdf)) {
        try {
          const up = await uploadErpEvidencePhoto({ uid: storageUid, folder: 'vip', file });
          url = up.downloadUrl;
          storagePath = up.storagePath;
          persisted = true;
        } catch {
          // Local preview fallback
        }
      }
      setAnnexFile({ name: file.name, url, storagePath, isPdf, persisted });
      showToast(
        persisted
          ? `Клиентският анекс „${file.name}“ е качен в облачния архив.`
          : `Клиентският анекс „${file.name}“ е прикачен за преглед.`,
        'ok'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    if (!propertyUnit.trim() || !clientName.trim() || !requestedChange.trim()) {
      showToast('Попълнете Имот/Апартамент, Име на клиент и Описание на промяната.', 'warn');
      return;
    }
    const cleanReplacements = replacementItems
      .filter((r) => r.description.trim() && Number(r.qty) > 0)
      .map((r) => ({
        ...r,
        totalEur: Number((Number(r.qty) * Number(r.unitPriceEur)).toFixed(2)),
      }));

    const res = await runMutation(
      (eng, ctx) =>
        eng.createVipChange(ctx, {
          siteId,
          propertyUnit: propertyUnit.trim(),
          levelLabel: levelLabel.trim() || undefined,
          clientName: clientName.trim(),
          owner: owner.trim() || undefined,
          standardMaterialBlockedId: blockedMaterials[0]?.materialId,
          blockedMaterials,
          replacementItems: cleanReplacements,
          requestedChange: requestedChange.trim(),
          costDeltaEur: netDeltaEur,
          annexFileName: annexFile?.name,
          annexUrl: annexFile?.persisted ? annexFile.url : undefined,
          annexStoragePath: annexFile?.storagePath,
        }),
      `VIP паспортът за ${propertyUnit.trim()} е регистриран и стандартните материали са защитени.`
    );
    if (res) onBack();
  };

  return (
    <div className={`erp-doc-shell ${annexFile ? 'scan-open' : ''}`}>
      {annexFile && (
        <aside className="erp-scan-pane" aria-label="Преглед на клиентски анекс">
          <div className="erp-scan-pane-head">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 13, color: '#0f294a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Клиентски анекс: {annexFile.name}
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                {annexFile.persisted ? 'Запазен в облачния архив' : 'Локален преглед'}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setAnnexFile(null)}>
              Премахни
            </button>
          </div>
          <div className="erp-scan-pane-body">
            {annexFile.isPdf ? (
              <iframe
                src={annexFile.url}
                title={annexFile.name}
                style={{ width: '100%', flex: 1, minHeight: 420, border: '1px solid #cbd5e1', borderRadius: 6 }}
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={annexFile.url}
                alt={annexFile.name}
                style={{ width: '100%', height: 'auto', borderRadius: 6 }}
              />
            )}
          </div>
        </aside>
      )}

      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към списъка
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">Нова VIP клиентска промяна</span>
                <span className="badge blue">Блокиране в КСС</span>
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                Паспорт на имота, блокирани стандартни материали, заместващи VIP позиции и клиентски анекс
              </div>
            </div>
          </div>
          <div className="erp-doc-actionbar-right">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy || uploading}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>Запиши VIP паспорт</span>
            </button>
          </div>
        </div>

        {/* Clean 3-Column Header: EVERY field in its own .erp-doc-field */}
        <div className="erp-doc-header-3col">
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Имот и Обект</span>
              <span className="badge slate">VIP-НОВ</span>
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
                <label>Имот / Апартамент *</label>
                <input
                  value={propertyUnit}
                  onChange={(e) => setPropertyUnit(e.target.value)}
                  placeholder="напр. Ап. 21"
                />
              </div>
              <div className="erp-doc-field">
                <label>Ниво / Кота</label>
                <input
                  value={levelLabel}
                  onChange={(e) => setLevelLabel(e.target.value)}
                  placeholder="напр. Етаж 6"
                />
              </div>
              <div className="erp-doc-field">
                <label>Статус</label>
                <input value="За одобрение" readOnly style={{ background: '#f8fafc' }} />
              </div>
            </div>
          </div>

          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Клиент и Задание</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field">
                <label>Име на клиент *</label>
                <input
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Иван Петров"
                />
              </div>
              <div className="erp-doc-field">
                <label>Отговорник (Арх. / ПТО)</label>
                <input value={owner} onChange={(e) => setOwner(e.target.value)} />
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Описание на клиентската промяна *</label>
                <input
                  value={requestedChange}
                  onChange={(e) => setRequestedChange(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Остойностяване на промяната</span>
            </div>
            <div className="erp-doc-fin-row">
              <span>Отпаднали стандартни (-)</span>
              <strong style={{ color: '#dc2626' }}>
                -{canSeePrices ? fmtEur(totalBlockedEur) : '***'}
              </strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Заместващи VIP (+)</span>
              <strong>{canSeePrices ? fmtEur(totalReplaceEur) : '***'}</strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Клиентски анекс</span>
              <strong>{annexFile ? annexFile.name.slice(0, 18) : 'Не е прикачен'}</strong>
            </div>
            <div className="erp-doc-fin-total">
              <span>Нетна разлика (EUR)</span>
              <strong style={{ color: netDeltaEur >= 0 ? '#15803d' : '#dc2626' }}>
                {canSeePrices ? `${netDeltaEur >= 0 ? '+' : ''}${fmtEur(netDeltaEur)}` : 'Скрита'}
              </strong>
            </div>
          </div>
        </div>

        <div className="erp-doc-table-section">
          <div className="erp-doc-tabs" role="tablist">
            <button
              type="button"
              className={`erp-doc-tab ${tab === 'materials' ? 'active' : ''}`}
              onClick={() => setTab('materials')}
            >
              Блокирани ({blockedMaterials.length}) и VIP материали ({replacementItems.length})
            </button>
            <button
              type="button"
              className={`erp-doc-tab ${tab === 'annex' ? 'active' : ''}`}
              onClick={() => setTab('annex')}
            >
              Сканиран клиентски анекс
            </button>
          </div>

          <div className="erp-doc-panel" style={{ borderTopLeftRadius: 0, padding: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {tab === 'materials' ? (
              <>
                {/* Blocked Standard Materials */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                    <strong style={{ fontSize: 13, color: '#991b1b' }}>
                      1. Блокирани стандартни материали (забрана за изписване + намаляване от КСС)
                    </strong>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <ErpCombobox
                        className="select"
                        style={{ height: 32, maxWidth: 280 }}
                        value={addBlockMatId}
                        onChange={(e) => setAddBlockMatId(e.target.value)}
                      >
                        {activeMaterials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.code} · {m.name} ({fmtEur(m.unitPriceEur)})
                          </option>
                        ))}
                      </ErpCombobox>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const mat = activeMaterials.find((m) => m.id === addBlockMatId);
                          if (!mat) return;
                          if (blockedMaterials.some((b) => b.materialId === mat.id)) return;
                          setBlockedMaterials((prev) => [
                            ...prev,
                            {
                              materialId: mat.id,
                              materialCode: mat.code,
                              materialName: mat.name,
                              unit: mat.unit,
                              kssReduceQty: 10,
                              unitPriceEur: mat.unitPriceEur,
                            },
                          ]);
                        }}
                      >
                        + Блокирай материал
                      </button>
                    </div>
                  </div>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Стандартен артикул / Код</th>
                          <th style={{ width: 140 }}>Намаляване КСС</th>
                          <th style={{ width: 90 }}>Мярка</th>
                          <th style={{ width: 120 }}>Базова цена (€)</th>
                          <th style={{ width: 120 }}>Спестено (€)</th>
                          <th style={{ width: 42 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {blockedMaterials.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ textAlign: 'center', color: '#64748b' }}>
                              Изберете стандартен материал, който да бъде блокиран в склада за този имот.
                            </td>
                          </tr>
                        ) : (
                          blockedMaterials.map((bm) => (
                            <tr key={bm.materialId}>
                              <td>
                                <strong>{bm.materialName}</strong>
                                <div style={{ fontSize: 11, color: '#64748b' }}>{bm.materialCode}</div>
                              </td>
                              <td>
                                <input
                                  className="input"
                                  type="number"
                                  min="0"
                                  step="any"
                                  style={{ height: 32 }}
                                  value={bm.kssReduceQty}
                                  onChange={(e) =>
                                    setBlockedMaterials((prev) =>
                                      prev.map((x) =>
                                        x.materialId === bm.materialId
                                          ? { ...x, kssReduceQty: Number(e.target.value) }
                                          : x
                                      )
                                    )
                                  }
                                />
                              </td>
                              <td>{fmtUnitBg(bm.unit)}</td>
                              <td>{canSeePrices ? fmtEur(bm.unitPriceEur) : '***'}</td>
                              <td style={{ fontWeight: 700, color: '#dc2626' }}>
                                -{canSeePrices ? fmtEur(Number((bm.kssReduceQty * bm.unitPriceEur).toFixed(2))) : '***'}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() =>
                                    setBlockedMaterials((prev) => prev.filter((x) => x.materialId !== bm.materialId))
                                  }
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Replacement VIP Items */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 13, color: '#166534' }}>
                      2. Заместващи VIP материали и СМР
                    </strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setReplacementItems((prev) => [
                          ...prev,
                          { description: '', qty: 1, unit: 'м²', unitPriceEur: 0, totalEur: 0 },
                        ])
                      }
                    >
                      + Добави VIP позиция
                    </button>
                  </div>
                  <div className="table-wrap">
                    <table className="erp-doc-table">
                      <thead>
                        <tr>
                          <th>Описание на заместващ материал / СМР *</th>
                          <th style={{ width: 90 }}>Мярка</th>
                          <th style={{ width: 100 }}>К-во</th>
                          <th style={{ width: 120 }}>Ед. цена (€)</th>
                          <th style={{ width: 120 }}>Стойност (€)</th>
                          <th style={{ width: 42 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {replacementItems.map((ri, idx) => {
                          const rowSum = Number((Number(ri.qty || 0) * Number(ri.unitPriceEur || 0)).toFixed(2));
                          return (
                            <tr key={idx}>
                              <td>
                                <input
                                  className="input"
                                  style={{ height: 32 }}
                                  value={ri.description}
                                  onChange={(e) =>
                                    setReplacementItems((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  className="input"
                                  style={{ height: 32 }}
                                  value={ri.unit}
                                  onChange={(e) =>
                                    setReplacementItems((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, unit: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  className="input"
                                  type="number"
                                  min="0"
                                  step="any"
                                  style={{ height: 32 }}
                                  value={ri.qty}
                                  onChange={(e) =>
                                    setReplacementItems((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  className="input"
                                  type="number"
                                  min="0"
                                  step="any"
                                  style={{ height: 32 }}
                                  value={ri.unitPriceEur}
                                  onChange={(e) =>
                                    setReplacementItems((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, unitPriceEur: Number(e.target.value) } : x))
                                    )
                                  }
                                />
                              </td>
                              <td style={{ fontWeight: 700, color: '#15803d' }}>
                                {canSeePrices ? fmtEur(rowSum) : '***'}
                              </td>
                              <td>
                                {replacementItems.length > 1 && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => setReplacementItems((prev) => prev.filter((_, i) => i !== idx))}
                                  >
                                    ✕
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 13.5, color: '#0f294a' }}>
                      Подписан клиентски анекс (PDF / Снимка)
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      Каченият файл се показва в левия панел за преглед и се запазва постоянно към VIP паспорта.
                    </div>
                  </div>
                  <label className="btn btn-sm btn-primary" style={{ cursor: 'pointer' }}>
                    <ErpIcon name="upload" size={14} />
                    <span>{uploading ? 'Качване...' : '+ Качи файл (PDF / Excel / Word / CSV / Снимка)'}</span>
                    <input
                      type="file"
                      accept={ACCEPT_ALL_BUSINESS_DOCS}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleUploadAnnex(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                {annexFile && (
                  <div className="badge green" style={{ alignSelf: 'flex-start' }}>
                    Прикачен файл: {annexFile.name}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. DRAWING REVISION WORKSPACE (Нова ревизия на проектен чертеж)
 * ========================================================================== */
export function DrawingRevisionWorkspace({ onBack }: { onBack: () => void }) {
  const { state, storageUid, selectedSiteId, lockedSiteId, busy, runMutation, showToast } = useErp();

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

  const [siteId, setSiteId] = useState(defaultSite);
  const [code, setCode] = useState('K-04-PL');
  const [discipline, setDiscipline] = useState('Конструкции');
  const [levelLabel, setLevelLabel] = useState('Кота +12.60');
  const [revision, setRevision] = useState('Rev. 02');
  const [title, setTitle] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [file, setFile] = useState<UploadedDocFile | null>(null);
  const [uploading, setUploading] = useState(false);

  const supersededDrawings = useMemo(() => {
    const norm = code.trim().toUpperCase();
    if (!norm) return [];
    return state.drawings.filter(
      (d) => d.siteId === siteId && d.code.toUpperCase() === norm && d.isCurrent
    );
  }, [state.drawings, siteId, code]);

  const handleUploadDrawing = async (f: File | undefined) => {
    if (!f) return;
    setUploading(true);
    const isPdf = f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');
    let url = URL.createObjectURL(f);
    let storagePath: string | undefined;
    let persisted = false;
    try {
      if (storageUid && (f.type.startsWith('image/') || isPdf)) {
        try {
          const up = await uploadErpEvidencePhoto({ uid: storageUid, folder: 'drawings', file: f });
          url = up.downloadUrl;
          storagePath = up.storagePath;
          persisted = true;
        } catch {
          // Local preview fallback
        }
      }
      setFile({ name: f.name, url, storagePath, isPdf, persisted });
      showToast(
        persisted
          ? `Чертежът „${f.name}“ е качен в облачния архив.`
          : `Чертежът „${f.name}“ е зареден за преглед.`,
        'ok'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    if (!code.trim() || !title.trim()) {
      showToast('Въведете код и заглавие на проектния чертеж.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.addDrawingRevision(ctx, {
          siteId,
          code: code.trim(),
          discipline,
          levelLabel: levelLabel.trim() || undefined,
          revision: revision.trim() || 'Rev. 01',
          title: title.trim(),
          changeReason: changeReason.trim() || undefined,
          fileName: file?.name,
          fileUrl: file?.persisted ? file.url : undefined,
          fileStoragePath: file?.storagePath,
        }),
      `Ревизия ${revision.trim()} на чертеж ${code.trim().toUpperCase()} е активирана.`
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-shell scan-open">
      {/* Left Drawing Preview Pane */}
      <aside className="erp-scan-pane" aria-label="Преглед на проектен чертеж">
        <div className="erp-scan-pane-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 13, color: '#0f294a' }}>
              Преглед на чертежа (PDF / Снимка)
            </div>
            <div style={{ fontSize: 11, color: '#64748b' }}>
              {uploading ? 'Качване в облака...' : file ? file.name : 'Качете новия проектен лист'}
            </div>
          </div>
          {file && (
            <button type="button" className="btn btn-sm" onClick={() => setFile(null)}>
              Смени
            </button>
          )}
        </div>
        <div className="erp-scan-pane-body">
          {file ? (
            file.isPdf ? (
              <iframe
                src={file.url}
                title={file.name}
                style={{ width: '100%', flex: 1, minHeight: 420, border: '1px solid #cbd5e1', borderRadius: 6 }}
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={file.url}
                alt={file.name}
                style={{ width: '100%', height: 'auto', borderRadius: 6 }}
              />
            )
          ) : (
            <label className="erp-scan-drop-area" style={{ flex: 1 }}>
              <ErpIcon name="doc" size={26} />
              <div style={{ fontWeight: 700, color: '#0f294a', fontSize: 13 }}>
                Прикачи PDF или снимка на чертежа
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                Кликнете тук за избор на файл от компютъра
              </div>
              <input
                type="file"
                accept={ACCEPT_ALL_BUSINESS_DOCS}
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleUploadDrawing(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          )}
        </div>
      </aside>

      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към чертежите
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">Нова ревизия на проектен чертеж</span>
                <span className="badge blue">{revision}</span>
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                Автоматично деактивира предходната ревизия за обекта и уведомява техническия ръководител
              </div>
            </div>
          </div>
          <div className="erp-doc-actionbar-right">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy || uploading}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>Активирай ревизията</span>
            </button>
          </div>
        </div>

        {supersededDrawings.length > 0 && (
          <div
            className="panel"
            style={{
              padding: '10px 14px',
              background: '#fffbeb',
              borderLeft: '4px solid #d97706',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontSize: 12.5, color: '#92400e', fontWeight: 600 }}>
              При запис следната действаща ревизия ще бъде маркирана като НЕВАЛИДНА:{' '}
              <strong>
                {supersededDrawings.map((d) => `${d.code} (${d.revision} · ${d.title})`).join(', ')}
              </strong>
            </div>
            <span className="badge amber">Автоматична замяна</span>
          </div>
        )}

        <div className="erp-doc-header-3col">
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Идентификация на чертежа</span>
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
                <label>Код на чертеж *</label>
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="K-04-PL" />
              </div>
              <div className="erp-doc-field">
                <label>Дисциплина *</label>
                <ErpCombobox value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
                  <option value="Архитектура">Архитектура</option>
                  <option value="Конструкции">Конструкции</option>
                  <option value="Електро">Електро</option>
                  <option value="ВиК">ВиК</option>
                  <option value="ОВК">ОВК</option>
                  <option value="ПБЗ / Геодезия">ПБЗ / Геодезия</option>
                </ErpCombobox>
              </div>
              <div className="erp-doc-field">
                <label>Номер на ревизия *</label>
                <input value={revision} onChange={(e) => setRevision(e.target.value)} placeholder="Rev. 02" />
              </div>
            </div>
          </div>

          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Кота и Съдържание</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field">
                <label>Ниво / Кота</label>
                <input
                  value={levelLabel}
                  onChange={(e) => setLevelLabel(e.target.value)}
                  placeholder="Кота +12.60"
                />
              </div>
              <div className="erp-doc-field">
                <label>Прикачен файл</label>
                <input
                  value={file ? file.name : 'Качете от левия панел'}
                  readOnly
                  style={{ background: '#f8fafc' }}
                />
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Заглавие на чертежа *</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="напр. Армировъчен план плоча кота +12.60"
                />
              </div>
            </div>
          </div>

          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Контрол на ревизиите</span>
            </div>
            <div className="erp-doc-fin-row">
              <span>Заменяни ревизии</span>
              <strong>{supersededDrawings.length}</strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Статус след запис</span>
              <strong style={{ color: '#15803d' }}>Актуален за обекта</strong>
            </div>
            <div className="erp-doc-field" style={{ marginTop: 8 }}>
              <label>Основание за промяната</label>
              <textarea
                value={changeReason}
                onChange={(e) => setChangeReason(e.target.value)}
                placeholder="Опишете корекцията спрямо предходната ревизия..."
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 5. FORMWORK MULTI-LINE WORKSPACE (Кофражен баланс: Изпращане / Декофриране)
 * ========================================================================== */
interface FormworkLineDraft {
  id: string;
  materialId: string;
  qtySent: number;
  qtyMissing: number;
  note: string;
}

export function FormworkTransferWorkspace({ onBack }: { onBack: () => void }) {
  const { state, selectedSiteId, lockedSiteId, canSeePrices, busy, runMutation, showToast } =
    useErp();

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );
  const formworkMaterials = useMemo(() => {
    const fw = state.materials.filter(
      (m) =>
        !m.archived &&
        (m.category === 'formwork' ||
          /кофраж|скеле|подпор|гред|шперплат/i.test(`${m.name} ${m.code}`))
    );
    return fw.length > 0 ? fw : state.materials.filter((m) => !m.archived).slice(0, 12);
  }, [state.materials]);

  const defaultSite = lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);
  const [operation, setOperation] = useState<'dispatch' | 'strip_return'>('dispatch');
  const [siteId, setSiteId] = useState(defaultSite);
  const [levelLabel, setLevelLabel] = useState('Кота +9.00 (Плоча Секция А)');
  const [brigadeId, setBrigadeId] = useState(state.brigades[0]?.id || '');
  const [reason, setReason] = useState('');

  const [lines, setLines] = useState<FormworkLineDraft[]>(() => {
    const first = formworkMaterials[0];
    return first
      ? [{ id: 'FW-1', materialId: first.id, qtySent: 20, qtyMissing: 0, note: '' }]
      : [];
  });

  const siteWarehouse = useMemo(
    () => state.warehouses.find((w) => w.siteId === siteId),
    [state.warehouses, siteId]
  );

  const totalPieces = lines.reduce((s, l) => s + Number(l.qtySent || 0), 0);
  const totalMissing =
    operation === 'strip_return'
      ? lines.reduce((s, l) => s + Number(l.qtyMissing || 0), 0)
      : 0;
  const missingValueEur = useMemo(() => {
    if (operation !== 'strip_return') return 0;
    return Number(
      lines
        .reduce((s, l) => {
          const mat = formworkMaterials.find((m) => m.id === l.materialId);
          return s + Number(l.qtyMissing || 0) * (mat?.unitPriceEur || 0);
        }, 0)
        .toFixed(2)
    );
  }, [lines, formworkMaterials, operation]);

  const handleSave = async () => {
    const valid = lines.filter((l) => l.materialId && Number(l.qtySent) > 0);
    if (valid.length === 0) {
      showToast('Добавете поне един кофражен елемент с количество > 0.', 'warn');
      return;
    }
    const fromWh = operation === 'dispatch' ? 'WH-CS' : siteWarehouse?.id || 'WH-AV01';
    const toWh = operation === 'dispatch' ? siteWarehouse?.id || 'WH-AV01' : 'WH-CS';

    const transferRes = await runMutation(
      (eng, ctx) =>
        eng.createMultiLineTransferOrReturn(ctx, {
          subMode: 'internal_transfer',
          fromWarehouseId: fromWh,
          toWarehouseId: toWh,
          siteId,
          twoStep: false,
          reason:
            reason.trim() ||
            (operation === 'dispatch'
              ? `Изпращане на кофражен комплект за ${levelLabel}`
              : `Декофриране и връщане от ${levelLabel}`),
          items: valid.map((l) => ({
            materialId: l.materialId,
            quantity: Number(l.qtySent),
            note: l.note || levelLabel,
          })),
        }),
      operation === 'dispatch'
        ? `Кофражният комплект (${valid.length} поз., ${totalPieces} бр.) е изпратен към обекта.`
        : `Декофрирането и връщането (${valid.length} поз.) е отразено в кофражния баланс.`
    );

    if (transferRes && operation === 'strip_return' && totalMissing > 0 && missingValueEur > 0) {
      const missingItems: DocumentLineItem[] = valid
        .filter((l) => Number(l.qtyMissing) > 0)
        .map((l, idx) => {
          const mat = formworkMaterials.find((m) => m.id === l.materialId);
          const price = mat?.unitPriceEur || 50;
          return {
            lineId: `FWM-${idx + 1}`,
            materialId: l.materialId,
            code: mat?.code || l.materialId,
            materialName: mat?.name || l.materialId,
            unit: mat?.unit || 'бр.',
            qtyClaimed: Number(l.qtyMissing),
            unitPriceEur: price,
            lineTotalEur: Number((Number(l.qtyMissing) * price).toFixed(2)),
            lineStatus: 'claim_flagged',
          };
        });

      await runMutation(
        (eng, ctx) =>
          eng.createReworkOrClaim(ctx, {
            kind: 'brigade_damage',
            siteId,
            levelLabel,
            brigadeId: brigadeId || undefined,
            amountEur: missingValueEur,
            items: missingItems,
            reason: `Липси при декофриране (${levelLabel}): ${totalMissing} бр. кофражни елементи`,
          }),
        `Регистриран е протокол за липси при декофриране (${totalMissing} бр. / ${fmtEur(missingValueEur)}).`
      );
    }

    if (transferRes) onBack();
  };

  return (
    <div className="erp-doc-shell">
      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към Кофраж и ДМА
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">
                  {operation === 'dispatch'
                    ? 'Изпращане на комплект кофраж към обект'
                    : 'Декофриране и връщане в ЦС (с отчет на липси)'}
                </span>
                <span className={`badge ${operation === 'dispatch' ? 'blue' : 'green'}`}>
                  Кофражен баланс
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                Многоредово движение на панели, подпори и греди между Централен склад и строителни нива
              </div>
            </div>
          </div>
          <div className="erp-doc-actionbar-right">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>{operation === 'dispatch' ? 'Изпрати кофража' : 'Запиши декофриране'}</span>
            </button>
          </div>
        </div>

        <div className="erp-doc-header-3col">
          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Вид операция</span>
            </div>
            <div className="erp-doc-field-grid">
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Посока на кофражния комплект *</label>
                <ErpCombobox
                  value={operation}
                  onChange={(e) => setOperation(e.target.value as 'dispatch' | 'strip_return')}
                >
                  <option value="dispatch">Изпращане към обект / ниво (ЦС → Обект)</option>
                  <option value="strip_return">Декофриране и връщане (Обект → ЦС + липси)</option>
                </ErpCombobox>
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Бележка / Основание</label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="напр. Комплект стени и колони Секция А"
                />
              </div>
            </div>
          </div>

          <div className="erp-doc-card">
            <div className="erp-doc-card-title">
              <span>Обект, Кота и Бригада</span>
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
                <label>Ниво / Кота *</label>
                <input value={levelLabel} onChange={(e) => setLevelLabel(e.target.value)} />
              </div>
              <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                <label>Отговорна бригада (МОЛ)</label>
                <ErpCombobox value={brigadeId} onChange={(e) => setBrigadeId(e.target.value)}>
                  {state.brigades.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {b.leaderName}
                    </option>
                  ))}
                </ErpCombobox>
              </div>
            </div>
          </div>

          <div className="erp-doc-card-fin">
            <div className="erp-doc-card-title">
              <span>Баланс на комплекта</span>
            </div>
            <div className="erp-doc-fin-row">
              <span>Позиции в документа</span>
              <strong>{lines.length} вида</strong>
            </div>
            <div className="erp-doc-fin-row">
              <span>Общо елементи</span>
              <strong>{totalPieces} бр.</strong>
            </div>
            {operation === 'strip_return' && (
              <div className="erp-doc-fin-row">
                <span>Отчетени липси</span>
                <strong style={{ color: totalMissing > 0 ? '#dc2626' : '#15803d' }}>
                  {totalMissing} бр. ({canSeePrices ? fmtEur(missingValueEur) : '***'})
                </strong>
              </div>
            )}
          </div>
        </div>

        <div className="erp-doc-panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13, color: '#0f294a' }}>Кофражни елементи в комплекта</strong>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  {
                    id: `FW-${Date.now()}`,
                    materialId: formworkMaterials[0]?.id || '',
                    qtySent: 10,
                    qtyMissing: 0,
                    note: '',
                  },
                ])
              }
            >
              + Добави елемент
            </button>
          </div>
          <div className="table-wrap">
            <table className="erp-doc-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>№</th>
                  <th>Кофражен елемент / Инвентар</th>
                  <th style={{ width: 120 }}>
                    {operation === 'dispatch' ? 'К-во за изпращане' : 'Върнато к-во'}
                  </th>
                  {operation === 'strip_return' && <th style={{ width: 120 }}>Липси / Повредени</th>}
                  <th>Бележка</th>
                  <th style={{ width: 42 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, idx) => (
                  <tr key={l.id}>
                    <td style={{ color: '#94a3b8', fontWeight: 700 }}>{String(idx + 1).padStart(2, '0')}</td>
                    <td>
                      <ErpCombobox
                        className="select"
                        style={{ height: 32 }}
                        value={l.materialId}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x) => (x.id === l.id ? { ...x, materialId: e.target.value } : x))
                          )
                        }
                      >
                        {formworkMaterials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.code} · {m.name} ({fmtUnitBg(m.unit)})
                          </option>
                        ))}
                      </ErpCombobox>
                    </td>
                    <td>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        step="any"
                        style={{ height: 32 }}
                        value={l.qtySent}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x) => (x.id === l.id ? { ...x, qtySent: Number(e.target.value) } : x))
                          )
                        }
                      />
                    </td>
                    {operation === 'strip_return' && (
                      <td>
                        <input
                          className="input"
                          type="number"
                          min="0"
                          step="any"
                          style={{ height: 32 }}
                          value={l.qtyMissing}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x) => (x.id === l.id ? { ...x, qtyMissing: Number(e.target.value) } : x))
                            )
                          }
                        />
                      </td>
                    )}
                    <td>
                      <input
                        className="input"
                        style={{ height: 32 }}
                        value={l.note}
                        placeholder="напр. Панели стена Секция А"
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x) => (x.id === l.id ? { ...x, note: e.target.value } : x))
                          )
                        }
                      />
                    </td>
                    <td>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setLines((prev) => prev.filter((x) => x.id !== l.id))}
                        >
                          ✕
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}


/* ============================================================================
 * 6. SITE & WAREHOUSE MASTER WORKSPACE (Откриване на строителен обект / склад)
 * ========================================================================== */
export function SiteWarehouseWorkspace({
  initialMode = 'site',
  onBack,
}: {
  initialMode?: 'site' | 'warehouse';
  onBack: () => void;
}) {
  const { state, busy, runMutation, showToast } = useErp();

  const [mode, setMode] = useState<'site' | 'warehouse'>(initialMode);
  const [tab, setTab] = useState<'team_gps' | 'warehouse_kss'>('team_gps');

  const autoCodes = nextSiteAndWarehouseCode(state.sites, state.warehouses);
  const defaultSiteCode = autoCodes.siteCode;
  const defaultWhCode = autoCodes.warehouseCode;

  // Rich Site fields
  const [siteName, setSiteName] = useState('');
  const [siteCode, setSiteCode] = useState(defaultSiteCode);
  const [client, setClient] = useState('Артекс Инженеринг АД');
  const [constructionCategory, setConstructionCategory] = useState('II категория (ЗУТ)');
  const [buildingPermitNo, setBuildingPermitNo] = useState('');
  const [buildingPermitDate, setBuildingPermitDate] = useState(new Date().toISOString().slice(0, 10));
  const [constructionStage, setConstructionStage] = useState('Изкоп и нулев цикъл');
  const [city, setCity] = useState('София');
  const [address, setAddress] = useState('');
  const [rzpSqm, setRzpSqm] = useState('14500');
  const [undergroundLevels, setUndergroundLevels] = useState('2');
  const [aboveGroundLevels, setAboveGroundLevels] = useState('12');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState('2028-12-31');
  const [budgetEur, setBudgetEur] = useState('6800000');
  const [limitMode, setLimitMode] = useState<'hard' | 'soft'>('hard');
  const [technicalManagerUserId, setTechnicalManagerUserId] = useState(
    state.users.find((u) => !u.archived && u.role === 'site_manager')?.id || 'USR-08'
  );
  const [storekeeperUserId, setStorekeeperUserId] = useState(
    state.users.find((u) => !u.archived && u.role === 'storekeeper')?.id || 'USR-07'
  );
  const [technicalManager, setTechnicalManager] = useState('инж. Петър Димитров');
  const [chiefArchitect, setChiefArchitect] = useState('арх. Веселин Маринов — Студио Артекс Проект');
  const [upiNumber, setUpiNumber] = useState('УПИ I-1420, кв. 18');
  const [responsiblePersons, setResponsiblePersons] = useState('Домакин: Д. Стоянов · ПТО: М. Колева');
  const [lat, setLat] = useState('42.6750');
  const [lng, setLng] = useState('23.3320');
  const [geofenceRadiusM, setGeofenceRadiusM] = useState('250');
  const [rampWorkingHours, setRampWorkingHours] = useState('Пон-Съб 07:30 - 17:30');
  const [siteNotes, setSiteNotes] = useState('');

  // Auto-created site warehouse & initial KSS / stage
  const [whName, setWhName] = useState('');
  const [whCode, setWhCode] = useState(defaultWhCode);
  const [whManager, setWhManager] = useState('Д. Стоянов');
  const [whCapacitySqm, setWhCapacitySqm] = useState('450');
  const [whPhone, setWhPhone] = useState('+359 888 ...');
  const [initialStageName, setInitialStageName] = useState('Подготовка, изкоп и фундаментна плоча');
  const [initialKssMatId, setInitialKssMatId] = useState(state.materials[0]?.id || 'MAT-01');
  const [initialKssQty, setInitialKssQty] = useState('180');

  // Standalone warehouse mode fields
  const [soloWhCode, setSoloWhCode] = useState(defaultWhCode);
  const [soloWhName, setSoloWhName] = useState('');
  const [soloWhType, setSoloWhType] = useState<'site' | 'central' | 'buffer'>('site');
  const [soloWhSiteId, setSoloWhSiteId] = useState(state.sites.find((s) => !s.archived)?.id || '');
  const [soloWhLocation, setSoloWhLocation] = useState('София');
  const [soloWhManager, setSoloWhManager] = useState('');
  const [soloWhCapacity, setSoloWhCapacity] = useState('600');
  const [soloWhPhone, setSoloWhPhone] = useState('');
  const [soloWhHours, setSoloWhHours] = useState('Пон-Пет 08:00 - 17:00');
  const [soloWhNotes, setSoloWhNotes] = useState('');

  const rzpNum = Number(rzpSqm || 0);
  const budgetNum = Number(budgetEur || 0);
  const eurPerSqm = rzpNum > 0 && budgetNum > 0 ? Math.round(budgetNum / rzpNum) : 0;

  const selectedTrUser = state.users.find((u) => u.id === technicalManagerUserId);
  const selectedSkUser = state.users.find((u) => u.id === storekeeperUserId);

  const handleSave = async () => {
    if (mode === 'site') {
      const trName = selectedTrUser?.name || technicalManager.trim();
      const skName = selectedSkUser?.name || whManager.trim();
      if (!siteName.trim() || !siteCode.trim() || !trName) {
        showToast('Попълнете Име на обекта, Код и Технически ръководител.', 'warn');
        return;
      }
      if (budgetNum <= 0) {
        showToast('Бюджетът по КСС трябва да бъде по-голям от 0 EUR.', 'warn');
        return;
      }
      const res = await runMutation(
        (eng, ctx) =>
          eng.createSite(ctx, {
            name: siteName.trim(),
            code: siteCode.trim().toUpperCase(),
            location: city.trim() || 'София',
            address: address.trim() || `${city.trim() || 'София'}, строителна площадка`,
            upiNumber: upiNumber.trim() || undefined,
            lat: Number(lat) || 42.675,
            lng: Number(lng) || 23.332,
            client: client.trim() || 'Артекс Инженеринг АД',
            chiefArchitect: chiefArchitect.trim() || undefined,
            technicalManager: trName,
            technicalManagerUserId: selectedTrUser?.id,
            technicalManagerPhone: selectedTrUser?.phone,
            storekeeperUserId: selectedSkUser?.id,
            storekeeperName: skName,
            storekeeperPhone: selectedSkUser?.phone,
            responsiblePersons:
              responsiblePersons.trim() || `Домакин: ${skName} · ТР: ${trName}`,
            startDate,
            endDate,
            budgetEur: budgetNum,
            limitMode,
            rzpSqm: rzpNum > 0 ? rzpNum : undefined,
            geofenceRadiusM: Number(geofenceRadiusM || 250),
            constructionStage,
            permitNumber: buildingPermitNo.trim() || undefined,
            buildingPermitNo: buildingPermitNo.trim() || undefined,
            buildingPermitDate: buildingPermitDate || undefined,
            constructionCategory,
            undergroundLevels: Number(undergroundLevels || 0),
            aboveGroundLevels: Number(aboveGroundLevels || 0),
            rampWorkingHours: rampWorkingHours.trim() || undefined,
            notes: siteNotes.trim() || undefined,
            warehouseName: whName.trim() || `Приобектов склад · ${siteName.trim()}`,
            warehouseCode: whCode.trim() || `WH-${siteCode.trim().toUpperCase()}`,
            warehouseManager: skName || trName,
            warehouseCapacitySqm: Number(whCapacitySqm || 0) || undefined,
            warehousePhone: selectedSkUser?.phone || whPhone.trim() || undefined,
            initialStageName: initialStageName.trim() || undefined,
            initialKssMaterialId: initialKssMatId || undefined,
            initialKssLimitQty: Number(initialKssQty || 100),
          }),
        `Обект „${siteName.trim()}“ и приобектовият му склад са открити успешно.`
      );
      if (res) onBack();
      return;
    }

    if (!soloWhName.trim() || !soloWhCode.trim()) {
      showToast('Въведете Наименование и Код на склада.', 'warn');
      return;
    }
    const res = await runMutation(
      (eng, ctx) =>
        eng.createWarehouse(ctx, {
          code: soloWhCode.trim().toUpperCase(),
          name: soloWhName.trim(),
          type: soloWhType,
          siteId: soloWhType === 'site' ? soloWhSiteId : undefined,
          location: soloWhLocation.trim() || 'София',
          managerName: soloWhManager.trim() || 'МОЛ Склад',
          capacitySqm: Number(soloWhCapacity || 0) || undefined,
          phone: soloWhPhone.trim() || undefined,
          workingHours: soloWhHours.trim() || undefined,
          notes: soloWhNotes.trim() || undefined,
        }),
      `Склад „${soloWhName.trim()}“ (${soloWhCode.trim().toUpperCase()}) е създаден успешно.`
    );
    if (res) onBack();
  };

  return (
    <div className="erp-doc-shell">
      <div className="erp-doc-main">
        <div className="erp-doc-actionbar">
          <div className="erp-doc-actionbar-left">
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              ← Назад към Обекти и Складове
            </button>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="erp-doc-title">
                  {mode === 'site'
                    ? 'Откриване на нов строителен обект'
                    : 'Регистрация на нов склад / логистична локация'}
                </span>
                <span className="badge blue">
                  {mode === 'site' ? 'Паспорт + Приобектов склад + КСС' : 'Складова номенклатура'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                {mode === 'site'
                  ? 'Пълен паспорт на обекта по ЗУТ, РЗП, етажност, GPS геозона, обектов склад, екип и начален КСС бюджет'
                  : 'Самостоятелен централен, приобектов или буферен склад с МОЛ, капацитет и работно време'}
              </div>
            </div>
          </div>

          <div className="erp-doc-actionbar-right">
            <div className="tab-pills" style={{ padding: 3 }}>
              <button
                type="button"
                className={`tab-pill ${mode === 'site' ? 'active' : ''}`}
                style={{ padding: '4px 11px', fontSize: 12 }}
                onClick={() => setMode('site')}
              >
                Нов обект
              </button>
              <button
                type="button"
                className={`tab-pill ${mode === 'warehouse' ? 'active' : ''}`}
                style={{ padding: '4px 11px', fontSize: 12 }}
                onClick={() => setMode('warehouse')}
              >
                Нов склад
              </button>
            </div>
            <button type="button" className="erp-doc-btn-ghost" onClick={onBack}>
              Отказ
            </button>
            <button
              type="button"
              className="erp-doc-btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              <ErpIcon name="check" size={14} />
              <span>{mode === 'site' ? 'Създай обект и склад' : 'Създай склад'}</span>
            </button>
          </div>
        </div>

        {mode === 'site' ? (
          <>
            <div className="erp-doc-header-3col">
              <div className="erp-doc-card">
                <div className="erp-doc-card-title">
                  <span>Паспорт и ЗУТ данни</span>
                  <span className="badge slate">{siteCode || 'НОВ'}</span>
                </div>
                <div className="erp-doc-field-grid">
                  <div className="erp-doc-field">
                    <label>Име на обекта *</label>
                    <input
                      value={siteName}
                      onChange={(e) => {
                        setSiteName(e.target.value);
                        if (!whName) setWhCode(`WH-${siteCode.toUpperCase()}`);
                      }}
                      placeholder="напр. Сграда Диамант 3"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Вътрешен код *</label>
                    <input
                      value={siteCode}
                      onChange={(e) => {
                        setSiteCode(e.target.value);
                        setWhCode(`WH-${e.target.value.trim().toUpperCase()}`);
                      }}
                      placeholder="OBJ-005"
                    />
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Възложител / Инвеститор *</label>
                    <input value={client} onChange={(e) => setClient(e.target.value)} />
                  </div>
                  <div className="erp-doc-field">
                    <label>Категория строеж (ЗУТ)</label>
                    <ErpCombobox
                      value={constructionCategory}
                      onChange={(e) => setConstructionCategory(e.target.value)}
                    >
                      <option value="I категория (ЗУТ)">I категория (ЗУТ)</option>
                      <option value="II категория (ЗУТ)">II категория (ЗУТ)</option>
                      <option value="III категория (ЗУТ)">III категория (ЗУТ)</option>
                      <option value="IV категория (ЗУТ)">IV категория (ЗУТ)</option>
                      <option value="V категория (ЗУТ)">V категория (ЗУТ)</option>
                    </ErpCombobox>
                  </div>
                  <div className="erp-doc-field">
                    <label>Текущ етап</label>
                    <ErpCombobox
                      value={constructionStage}
                      onChange={(e) => setConstructionStage(e.target.value)}
                    >
                      <option value="Проектиране и подготовка">Проектиране и подготовка</option>
                      <option value="Изкоп и нулев цикъл">Изкоп и нулев цикъл</option>
                      <option value="Груб строеж (Акт 14)">Груб строеж (Акт 14)</option>
                      <option value="Инсталации и фасада">Инсталации и фасада</option>
                      <option value="Довършителни СМР (Акт 15)">Довършителни СМР (Акт 15)</option>
                    </ErpCombobox>
                  </div>
                  <div className="erp-doc-field">
                    <label>Разрешение за строеж №</label>
                    <input
                      value={buildingPermitNo}
                      onChange={(e) => setBuildingPermitNo(e.target.value)}
                      placeholder="РС № 142 / 2026"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Дата на РС</label>
                    <input
                      type="date"
                      value={buildingPermitDate}
                      onChange={(e) => setBuildingPermitDate(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="erp-doc-card">
                <div className="erp-doc-card-title">
                  <span>Локация, Габарити и Срокове</span>
                </div>
                <div className="erp-doc-field-grid">
                  <div className="erp-doc-field">
                    <label>Град / Област *</label>
                    <input value={city} onChange={(e) => setCity(e.target.value)} />
                  </div>
                  <div className="erp-doc-field">
                    <label>РЗП (м²)</label>
                    <input
                      type="number"
                      min="0"
                      value={rzpSqm}
                      onChange={(e) => setRzpSqm(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Точен адрес / УПИ на строежа *</label>
                    <input
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="напр. бул. Цариградско шосе № 112, УПИ IV-205"
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Подземни нива</label>
                    <input
                      type="number"
                      min="0"
                      value={undergroundLevels}
                      onChange={(e) => setUndergroundLevels(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Надземни етажи</label>
                    <input
                      type="number"
                      min="0"
                      value={aboveGroundLevels}
                      onChange={(e) => setAboveGroundLevels(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Планиран старт</label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field">
                    <label>Планиран край (Акт 16)</label>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="erp-doc-card-fin">
                <div className="erp-doc-card-title">
                  <span>Бюджет и Контролен режим</span>
                </div>
                <div className="erp-doc-field-grid">
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Одобрен бюджет по КСС (€) *</label>
                    <input
                      type="number"
                      min="1"
                      value={budgetEur}
                      onChange={(e) => setBudgetEur(e.target.value)}
                    />
                  </div>
                  <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                    <label>Контролен режим на лимитите</label>
                    <ErpCombobox
                      value={limitMode}
                      onChange={(e) => setLimitMode(e.target.value as 'hard' | 'soft')}
                    >
                      <option value="hard">Твърд режим (Блокиране при преразход)</option>
                      <option value="soft">Мек режим (Предупреждение и одит)</option>
                    </ErpCombobox>
                  </div>
                </div>
                <div style={{ marginTop: 10 }}>
                  <div className="erp-doc-fin-row">
                    <span>Ориентировъчно €/м² РЗП</span>
                    <strong>{eurPerSqm > 0 ? `${eurPerSqm} €/м²` : '-'}</strong>
                  </div>
                  <div className="erp-doc-fin-row">
                    <span>Общо нива</span>
                    <strong>
                      {Number(undergroundLevels || 0)} подз. + {Number(aboveGroundLevels || 0)} надз.
                    </strong>
                  </div>
                  <div className="erp-doc-fin-row">
                    <span>Склад към обекта</span>
                    <strong>{whCode || `WH-${siteCode}`}</strong>
                  </div>
                </div>
              </div>
            </div>

            <div className="erp-doc-table-section">
              <div className="erp-doc-tabs" role="tablist">
                <button
                  type="button"
                  className={`erp-doc-tab ${tab === 'team_gps' ? 'active' : ''}`}
                  onClick={() => setTab('team_gps')}
                >
                  Екип, GPS геозона и Рампа
                </button>
                <button
                  type="button"
                  className={`erp-doc-tab ${tab === 'warehouse_kss' ? 'active' : ''}`}
                  onClick={() => setTab('warehouse_kss')}
                >
                  Приобектов склад и Начален КСС / График
                </button>
              </div>

              <div className="erp-doc-panel" style={{ borderTopLeftRadius: 0, padding: 16 }}>
                {tab === 'team_gps' ? (
                  <div className="erp-doc-field-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                    <div className="erp-doc-field">
                      <label>Технически ръководител (от Персонал) *</label>
                      <ErpCombobox
                        value={technicalManagerUserId}
                        onChange={(e) => {
                          const uidVal = e.target.value;
                          setTechnicalManagerUserId(uidVal);
                          const usr = state.users.find((u) => u.id === uidVal);
                          if (usr) {
                            setTechnicalManager(usr.name);
                          }
                        }}
                      >
                        {state.users
                          .filter((u) => !u.archived && (u.role === 'site_manager' || u.role === 'okd' || u.role === 'tpo'))
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} · {u.phone || '+359 888 000 000'}
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div className="erp-doc-field">
                      <label>Домакин приобектов склад (от Персонал) *</label>
                      <ErpCombobox
                        value={storekeeperUserId}
                        onChange={(e) => {
                          const uidVal = e.target.value;
                          setStorekeeperUserId(uidVal);
                          const usr = state.users.find((u) => u.id === uidVal);
                          if (usr) {
                            setWhManager(usr.name);
                            setWhPhone(usr.phone || '+359 888 000 000');
                          }
                        }}
                      >
                        {state.users
                          .filter((u) => !u.archived && (u.role === 'storekeeper' || u.role === 'cs'))
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} · {u.phone || '+359 888 000 000'}
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div className="erp-doc-field">
                      <label>Главен архитект / Проектант</label>
                      <input
                        value={chiefArchitect}
                        onChange={(e) => setChiefArchitect(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>УПИ / Кадастрален идентификатор</label>
                      <input
                        value={upiNumber}
                        onChange={(e) => setUpiNumber(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: 'span 2' }}>
                      <label>Отговорни лица (Домакин, ПТО, ОКД)</label>
                      <input
                        value={responsiblePersons}
                        onChange={(e) => setResponsiblePersons(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>GPS ширина (Latitude)</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={lat}
                        onChange={(e) => setLat(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>GPS дължина (Longitude)</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={lng}
                        onChange={(e) => setLng(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>Радиус на GPS геозона (м)</label>
                      <input
                        type="number"
                        min="50"
                        value={geofenceRadiusM}
                        onChange={(e) => setGeofenceRadiusM(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>Работно време на рампа</label>
                      <input
                        value={rampWorkingHours}
                        onChange={(e) => setRampWorkingHours(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: 'span 2' }}>
                      <label>Допълнителни бележки и инструкции за достъп</label>
                      <input
                        value={siteNotes}
                        onChange={(e) => setSiteNotes(e.target.value)}
                        placeholder="напр. Пропусквателен режим през Портал Б, кантар на входа..."
                      />
                    </div>
                  </div>
                ) : (
                  <div className="erp-doc-field-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                    <div className="erp-doc-field">
                      <label>Име на приобектовия склад</label>
                      <input
                        value={whName}
                        onChange={(e) => setWhName(e.target.value)}
                        placeholder={`Приобектов склад · ${siteName || 'Нов обект'}`}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>Код на склада</label>
                      <input value={whCode} onChange={(e) => setWhCode(e.target.value)} />
                    </div>
                    <div className="erp-doc-field">
                      <label>Отговорник / МОЛ склад</label>
                      <input value={whManager} onChange={(e) => setWhManager(e.target.value)} />
                    </div>
                    <div className="erp-doc-field">
                      <label>Складова площ / капацитет (м²)</label>
                      <input
                        type="number"
                        min="0"
                        value={whCapacitySqm}
                        onChange={(e) => setWhCapacitySqm(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field">
                      <label>Телефон на приобектовия склад</label>
                      <input value={whPhone} onChange={(e) => setWhPhone(e.target.value)} />
                    </div>
                    <div className="erp-doc-field">
                      <label>Първи етап по линеен график</label>
                      <input
                        value={initialStageName}
                        onChange={(e) => setInitialStageName(e.target.value)}
                      />
                    </div>
                    <div className="erp-doc-field" style={{ gridColumn: 'span 2' }}>
                      <label>Начален КСС артикул (за стартова позиция)</label>
                      <ErpCombobox
                        value={initialKssMatId}
                        onChange={(e) => setInitialKssMatId(e.target.value)}
                      >
                        {state.materials
                          .filter((m) => !m.archived)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.code} · {m.name} ({fmtUnitBg(m.unit)})
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div className="erp-doc-field">
                      <label>Стартов КСС лимит (к-во)</label>
                      <input
                        type="number"
                        min="1"
                        value={initialKssQty}
                        onChange={(e) => setInitialKssQty(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="erp-doc-header-3col">
            <div className="erp-doc-card">
              <div className="erp-doc-card-title">
                <span>Идентификация на склада</span>
                <span className="badge slate">{soloWhCode || 'WH'}</span>
              </div>
              <div className="erp-doc-field-grid">
                <div className="erp-doc-field">
                  <label>Наименование на склада *</label>
                  <input
                    value={soloWhName}
                    onChange={(e) => setSoloWhName(e.target.value)}
                    placeholder="напр. База Казичене - Сектор Б"
                  />
                </div>
                <div className="erp-doc-field">
                  <label>Код на склада *</label>
                  <input value={soloWhCode} onChange={(e) => setSoloWhCode(e.target.value)} />
                </div>
                <div className="erp-doc-field">
                  <label>Тип на склада</label>
                  <ErpCombobox
                    value={soloWhType}
                    onChange={(e) => setSoloWhType(e.target.value as 'site' | 'central' | 'buffer')}
                  >
                    <option value="site">Приобектов склад</option>
                    <option value="central">Централен логистичен склад</option>
                    <option value="buffer">Свободен буфер (Остатъци)</option>
                  </ErpCombobox>
                </div>
                {soloWhType === 'site' && (
                  <div className="erp-doc-field">
                    <label>Свързан строителен обект</label>
                    <ErpCombobox
                      value={soloWhSiteId}
                      onChange={(e) => setSoloWhSiteId(e.target.value)}
                    >
                      {state.sites
                        .filter((s) => !s.archived)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.code})
                          </option>
                        ))}
                    </ErpCombobox>
                  </div>
                )}
              </div>
            </div>

            <div className="erp-doc-card">
              <div className="erp-doc-card-title">
                <span>Локация, МОЛ и Контакт</span>
              </div>
              <div className="erp-doc-field-grid">
                <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                  <label>Адрес / Локация *</label>
                  <input
                    value={soloWhLocation}
                    onChange={(e) => setSoloWhLocation(e.target.value)}
                  />
                </div>
                <div className="erp-doc-field">
                  <label>Отговорник / МОЛ *</label>
                  <input
                    value={soloWhManager}
                    onChange={(e) => setSoloWhManager(e.target.value)}
                    placeholder="Иван Георгиев"
                  />
                </div>
                <div className="erp-doc-field">
                  <label>Телефон</label>
                  <input
                    value={soloWhPhone}
                    onChange={(e) => setSoloWhPhone(e.target.value)}
                    placeholder="+359 888 ..."
                  />
                </div>
              </div>
            </div>

            <div className="erp-doc-card-fin">
              <div className="erp-doc-card-title">
                <span>Капацитет и Режим</span>
              </div>
              <div className="erp-doc-field-grid">
                <div className="erp-doc-field">
                  <label>Площ / Капацитет (м²)</label>
                  <input
                    type="number"
                    min="0"
                    value={soloWhCapacity}
                    onChange={(e) => setSoloWhCapacity(e.target.value)}
                  />
                </div>
                <div className="erp-doc-field">
                  <label>Работно време</label>
                  <input value={soloWhHours} onChange={(e) => setSoloWhHours(e.target.value)} />
                </div>
                <div className="erp-doc-field" style={{ gridColumn: '1 / -1' }}>
                  <label>Бележки</label>
                  <input
                    value={soloWhNotes}
                    onChange={(e) => setSoloWhNotes(e.target.value)}
                    placeholder="Условия за разтоварване, кран, мотокар..."
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
