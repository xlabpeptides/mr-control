'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import {
  ACCESS_LABELS,
  ERP_MODULE_NAMES,
  ERP_NFR_ITEMS,
  ERP_ROLES,
  ERP_SPEC_ITEMS,
  IMPL_STATUS_LABELS,
  PRIORITY_LABELS,
  SHORT_MODULE_COLUMNS,
  STAGE_LABELS,
} from '@/lib/erp/catalog';
import { getModuleAccess } from '@/lib/erp/rbac';
import { useErp } from '@/lib/erp/context';
import type { ModuleNumber, RoleId, SpecImplStatus } from '@/lib/erp/types';
import { ErpIcon } from './ErpIcons';

export function ErpModuleScopeTab() {
  const { currentSpecRefs, state, setDrawer, currentModuleNumber } = useErp();

  const list =
    currentSpecRefs.length > 0
      ? currentSpecRefs
      : ERP_SPEC_ITEMS.filter((s) => s.module === currentModuleNumber);

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">
          <ErpIcon name="clipboard" size={16} />
          Обхват по техническо задание (ТЗ v7.1) · {list.length} точки
        </span>
        <span className="badge blue">Модул {currentModuleNumber}</span>
      </div>
      <div className="table-wrap">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Код</th>
              <th>Функционално изискване</th>
              <th>Отговорни роли</th>
              <th>Етап / Приоритет</th>
              <th>Статус</th>
            </tr>
          </thead>
          <tbody>
            {list.map((spec) => {
              const prog = state.specProgress[spec.code];
              const st = prog?.status || 'pending';
              const tone =
                st === 'done'
                  ? 'green'
                  : st === 'external_integration'
                    ? 'amber'
                    : st === 'in_progress'
                      ? 'blue'
                      : 'slate';
              return (
                <tr
                  key={spec.code}
                  className="clickable-row"
                  onClick={() => setDrawer({ kind: 'spec', code: spec.code })}
                >
                  <td><strong>{spec.code}</strong></td>
                  <td>
                    <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{spec.title}</div>
                    {prog?.notes && (
                      <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{prog.notes}</div>
                    )}
                  </td>
                  <td style={{ fontSize: 12 }}>{spec.rolesText}</td>
                  <td>
                    <span className="badge slate">{STAGE_LABELS[spec.stage]}</span>{' '}
                    <span className="badge blue">{PRIORITY_LABELS[spec.priority]}</span>
                  </td>
                  <td>
                    <span className={`badge ${tone}`}>{IMPL_STATUS_LABELS[st]}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ErpAccessMatrixView() {
  const { effectiveRole, realRole, state, setSimulatedRole, setViewMode, runMutation } = useErp();
  const canSwitch = realRole === 'okd';
  const overrides = state.settings.roleMatrixOverrides || {};
  const ACCESS_CYCLE: Array<'e' | 'p' | 'v' | '-'> = ['e', 'p', 'v', '-'];

  const handleToggleCell = (roleKey: RoleId, colIdx: number) => {
    if (!canSwitch || effectiveRole !== 'okd') return;
    if (roleKey === 'okd' && colIdx === 10) return; // Keep Admin safety lock on Module 10
    const curMatrix = (overrides[roleKey] || ERP_ROLES[roleKey].matrix).split('');
    const cur = curMatrix[colIdx] as 'e' | 'p' | 'v' | '-';
    const nextChar = ACCESS_CYCLE[(ACCESS_CYCLE.indexOf(cur) + 1) % ACCESS_CYCLE.length];
    curMatrix[colIdx] = nextChar;
    const nextStr = curMatrix.join('');
    void runMutation(
      (eng, ctx) =>
        eng.updateGlobalSettings(ctx, {
          roleMatrixOverrides: { ...overrides, [roleKey]: nextStr },
        }),
      `Променено право за ${ERP_ROLES[roleKey].shortName} (${colIdx === 0 ? 'Табло' : `Модул ${colIdx}`}) → „${nextChar}“`
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="panel">
        <div className="panel-head">
          <span className="panel-title">
            <ErpIcon name="shield" size={16} />
            Матрица на достъпа · {Object.keys(ERP_ROLES).length} потребителски роли × Табло + 12 модула
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="access-pill e">Пълен (e)</span>
            <span className="access-pill p">Писане (p)</span>
            <span className="access-pill v">Преглед (v)</span>
            <span className="access-pill none">Скрит (-)</span>
            {Object.keys(overrides).length > 0 && canSwitch && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  runMutation(
                    (eng, ctx) => eng.updateGlobalSettings(ctx, { roleMatrixOverrides: {} }),
                    'Възстановена стандартната 10-ролева матрица по ТЗ v7.'
                  )
                }
              >
                Възстанови матрица по ТЗ v7
              </button>
            )}
          </div>
        </div>
        <div style={{ padding: '6px 14px', fontSize: 12, color: 'var(--erp-muted)', borderBottom: '1px solid var(--erp-border)' }}>
          ОКД Администратор може да клика върху всяка клетка за жива промяна на права (e → p → v → -), записвана директно в Одит лога.
        </div>
        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Роля</th>
                {SHORT_MODULE_COLUMNS.map((col, idx) => (
                  <th key={col} title={idx === 0 ? 'Начално табло' : ERP_MODULE_NAMES[idx as ModuleNumber]}>
                    {idx === 0 ? '00. Табло' : `${String(idx).padStart(2, '0')}. ${col}`}
                  </th>
                ))}
                <th>Действие</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(ERP_ROLES) as RoleId[]).map((roleKey) => {
                const def = ERP_ROLES[roleKey];
                const isCurrent = effectiveRole === roleKey;
                const liveMatrix = (overrides[roleKey] || def.matrix).split('');
                return (
                  <tr
                    key={roleKey}
                    style={isCurrent ? { background: '#eef6ff' } : undefined}
                  >
                    <td>
                      <div style={{ fontWeight: 800, color: 'var(--erp-navy)' }}>{def.order}. {def.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                        {def.device}
                        {def.hidePrices ? ' · Без цени' : ''}
                        {def.siteScoped ? ' · Заключен обект' : ''}
                        {def.readOnly ? ' · Само за четене' : ''}
                      </div>
                    </td>
                    {liveMatrix.map((_, idx) => {
                      const ch = getModuleAccess(roleKey, idx as 0 | ModuleNumber, state.settings);
                      const isOverridden = overrides[roleKey] && overrides[roleKey]?.[idx] !== def.matrix[idx];
                      return (
                        <td key={idx}>
                          <button
                            type="button"
                            className={`access-pill ${ch === '-' ? 'none' : ch}`}
                            style={{
                              cursor: canSwitch && effectiveRole === 'okd' ? 'pointer' : 'default',
                              border: isOverridden ? '1.5px solid #d97706' : '1px solid transparent',
                            }}
                            title={`${ACCESS_LABELS[ch] || ch}${canSwitch ? ' (клик за смяна)' : ''}`}
                            onClick={() => handleToggleCell(roleKey, idx)}
                          >
                            {ch}
                          </button>
                        </td>
                      );
                    })}
                    <td>
                      <button
                        type="button"
                        className={`btn btn-sm ${isCurrent ? 'btn-primary' : ''}`}
                        disabled={!canSwitch || isCurrent}
                        onClick={() => {
                          void (async () => {
                            if (state.settings.mode === 'live' && roleKey !== realRole) {
                              const updated = await runMutation(
                                (eng, ctx) => eng.updateGlobalSettings(ctx, { mode: 'demo' }),
                                `Активна роля: ${ERP_ROLES[roleKey].name}`
                              );
                              if (!updated) return;
                            }
                            setSimulatedRole(roleKey);
                          })();
                          setViewMode('work');
                        }}
                      >
                        {isCurrent ? 'Активна' : canSwitch ? 'Симулирай' : 'Заключено'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ErpDeveloperView() {
  const {
    state,
    effectiveRole,
    realRole,
    devTab,
    setDevTab,
    setSimulatedRole,
    setViewMode,
    runMutation,
  } = useErp();

  const [modFilter, setModFilter] = useState<string>('all');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [devSubTab, setDevSubTab] = useState<'spec' | 'nfr'>('spec');
  const [query, setQuery] = useState('');
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<SpecImplStatus>('done');
  const [draftNotes, setDraftNotes] = useState('');

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ERP_SPEC_ITEMS.filter((item) => {
      if (modFilter !== 'all' && String(item.module) !== modFilter) return false;
      if (stageFilter !== 'all' && item.stage !== stageFilter) return false;
      const prog = state.specProgress[item.code]?.status || 'pending';
      if (statusFilter !== 'all' && prog !== statusFilter) return false;
      if (q && !`${item.code} ${item.title} ${item.rolesText}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [modFilter, stageFilter, statusFilter, query, state.specProgress]);

  if (realRole !== 'okd') {
    return (
      <div className="panel" style={{ padding: 28, textAlign: 'center' }}>
        <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--erp-navy)', marginBottom: 8 }}>
          Режим „Задание за разработчика“ е заключен за не-администратори
        </div>
        <p style={{ color: 'var(--erp-muted)', maxWidth: 520, margin: '0 auto 16px' }}>
          Според политиката за сигурност, {ERP_SPEC_ITEMS.length}-те функционални точки и контролът по разработката са достъпни само за Ръководител ОКД (Администратор).
        </p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
          <button type="button" className="btn" onClick={() => setViewMode('work')}>
            Обратно към Работен изглед
          </button>
        </div>
      </div>
    );
  }

  if (devTab === 'access') {
    return <ErpAccessMatrixView />;
  }

  const allStatuses = ERP_SPEC_ITEMS.map((i) => state.specProgress[i.code]?.status || 'pending');
  const countDone = allStatuses.filter((s) => s === 'done').length;
  const countInProg = allStatuses.filter((s) => s === 'in_progress').length;
  const countPending = allStatuses.filter((s) => s === 'pending').length;
  const countExt = allStatuses.filter((s) => s === 'external_integration').length;

    // Keep simulate hint visible when admin previews non-OKD role
    const simNote =
      effectiveRole !== 'okd'
        ? 'Редакцията на статуси в ТЗ изисква активна роля ОКД (за преглед остава отключено).'
        : null;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {simNote && (
          <div className="panel" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: '#f5f9ff' }}>
            <span style={{ fontSize: 12.5, color: 'var(--erp-navy)', fontWeight: 600 }}>{simNote}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setSimulatedRole('okd')}>
              Превключи към ОКД
            </button>
          </div>
        )}
      <div className="module-tabs">
        <div className="tab-pills">
          <button
            type="button"
            className={`tab-pill ${devTab === 'requirements' && devSubTab === 'spec' ? 'active' : ''}`}
            onClick={() => {
              setDevTab('requirements');
              setDevSubTab('spec');
            }}
          >
            Всички {ERP_SPEC_ITEMS.length} позиции по ТЗ v7
          </button>
          <button
            type="button"
            className={`tab-pill ${devTab === 'requirements' && devSubTab === 'nfr' ? 'active' : ''}`}
            onClick={() => {
              setDevTab('requirements');
              setDevSubTab('nfr');
            }}
          >
            NFR & Договорни ({ERP_NFR_ITEMS.length})
          </button>
          <button
            type="button"
            className="tab-pill"
            onClick={() => setDevTab('access')}
          >
            Матрица на достъпа ({Object.keys(ERP_ROLES).length} роли)
          </button>
        </div>
        <span className="badge blue">Общо: {ERP_SPEC_ITEMS.length} поз. + {ERP_NFR_ITEMS.length} NFR</span>
      </div>

      {devSubTab === 'nfr' ? (
        <div className="nfr-grid">
          {ERP_NFR_ITEMS.map((nfr) => (
            <div key={nfr.code} className="panel" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="badge blue">{nfr.code}</span>
                <span className="badge slate">{nfr.category}</span>
              </div>
              <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--erp-navy)' }}>{nfr.title}</div>
              <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: '#334155' }}>{nfr.requirement}</p>
              <div style={{ borderTop: '1px solid var(--erp-border)', paddingTop: 8, fontSize: 11.5, color: '#0f766e' }}>
                <strong>Критерий:</strong> {nfr.verification}
              </div>
              <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                <strong>Отговорност / Клауза:</strong> {nfr.owner}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <>

      <section className="kpi-grid">
        <div className="kpi-card clickable" onClick={() => setStatusFilter('done')}>
          <div className="kpi-top"><span>Реализирано & Верифицирано</span></div>
          <div className="kpi-val" style={{ color: 'var(--erp-green)' }}>{countDone}</div>
          <div className="kpi-sub">от {ERP_SPEC_ITEMS.length} позиции</div>
        </div>
        <div className="kpi-card clickable" onClick={() => setStatusFilter('in_progress')}>
          <div className="kpi-top"><span>В разработка / Финализиране на интерфейса</span></div>
          <div className="kpi-val" style={{ color: 'var(--erp-cobalt)' }}>{countInProg}</div>
          <div className="kpi-sub">готов бизнес слой</div>
        </div>
        <div className="kpi-card clickable" onClick={() => setStatusFilter('external_integration')}>
          <div className="kpi-top"><span>Изисква външна интеграция</span></div>
          <div className="kpi-val" style={{ color: '#a8561a' }}>{countExt}</div>
          <div className="kpi-sub">ANPR, RTSP, GPS, NFC, Bank API, AI OCR</div>
        </div>
        <div className="kpi-card clickable" onClick={() => setStatusFilter('all')}>
          <div className="kpi-top"><span>Предстои</span></div>
          <div className="kpi-val">{countPending}</div>
          <div className="kpi-sub">Клик за преглед на всички {ERP_SPEC_ITEMS.length}</div>
        </div>
      </section>

      <div className="panel">
        <div className="panel-head">
          <div className="toolbar" style={{ marginBottom: 0, width: '100%' }}>
            <div className="toolbar-group">
              <input
                className="input"
                style={{ minWidth: 220 }}
                placeholder="Търси код или изискване..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <ErpCombobox
                className="select"
                value={modFilter}
                onChange={(e) => setModFilter(e.target.value)}
              >
                <option value="all">Всички 12 модула</option>
                {(Object.keys(ERP_MODULE_NAMES) as unknown as ModuleNumber[]).map((m) => (
                  <option key={m} value={String(m)}>
                    Модул {String(m).padStart(2, '0')} · {ERP_MODULE_NAMES[m]}
                  </option>
                ))}
              </ErpCombobox>
              <ErpCombobox
                className="select"
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value)}
              >
                <option value="all">Всички етапи</option>
                <option value="a">Етап 1А</option>
                <option value="b">Етап 1Б</option>
                <option value="c">Етап 2</option>
              </ErpCombobox>
              <ErpCombobox
                className="select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">Всички статуси</option>
                <option value="done">Реализирано</option>
                <option value="in_progress">В разработка</option>
                <option value="external_integration">Изисква външна интеграция</option>
                <option value="pending">Предстои</option>
              </ErpCombobox>
            </div>
            <span className="badge slate">Показани: {filteredItems.length}</span>
          </div>
        </div>

        <div className="table-wrap">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Код</th>
                <th>Модул</th>
                <th>Функционална точка (ТЗ v7.1)</th>
                <th>Отговорни роли</th>
                <th>Етап</th>
                <th>Приоритет</th>
                <th>Статус</th>
                <th>Бележка / Редакция</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const prog = state.specProgress[item.code];
                const st = prog?.status || 'pending';
                const isEditing = editingCode === item.code;
                const badgeCls =
                  st === 'done'
                    ? 'green'
                    : st === 'external_integration'
                      ? 'amber'
                      : st === 'in_progress'
                        ? 'blue'
                        : 'slate';
                return (
                  <tr key={item.code}>
                    <td><strong>{item.code}</strong></td>
                    <td style={{ fontSize: 12 }}>М{String(item.module).padStart(2, '0')}</td>
                    <td>
                      <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{item.title}</div>
                      {prog?.notes && (
                        <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{prog.notes}</div>
                      )}
                    </td>
                    <td style={{ fontSize: 11.5 }}>{item.rolesText}</td>
                    <td><span className="badge slate">{STAGE_LABELS[item.stage]}</span></td>
                    <td><span className="badge blue">{PRIORITY_LABELS[item.priority]}</span></td>
                    <td><span className={`badge ${badgeCls}`}>{IMPL_STATUS_LABELS[st]}</span></td>
                    <td>
                      {isEditing ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 210 }}>
                          <ErpCombobox
                            className="select"
                            value={draftStatus}
                            onChange={(e) => setDraftStatus(e.target.value as SpecImplStatus)}
                          >
                            <option value="done">Реализирано</option>
                            <option value="in_progress">В разработка</option>
                            <option value="external_integration">Външна интеграция</option>
                            <option value="pending">Предстои</option>
                          </ErpCombobox>
                          <input
                            className="input"
                            placeholder="Бележка..."
                            value={draftNotes}
                            onChange={(e) => setDraftNotes(e.target.value)}
                          />
                          <div style={{ display: 'flex', gap: 5 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() =>
                                runMutation(
                                  (eng, ctx) => eng.updateSpecStatus(ctx, item.code, draftStatus, draftNotes),
                                  `Статусът на точка ${item.code} е обновен.`
                                ).then(() => setEditingCode(null))
                              }
                            >
                              Запази
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setEditingCode(null)}
                            >
                              Отказ
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setEditingCode(item.code);
                            setDraftStatus(st);
                            setDraftNotes(prog?.notes || '');
                          }}
                        >
                          Промени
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
      )}
    </div>
  );
}
