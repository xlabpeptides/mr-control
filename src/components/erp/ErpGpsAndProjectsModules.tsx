'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  defaultSiteIdForScope,
  ERP_ROLES,
  getPendingApprovalEntities,
  matchesErpScope,
  SHORT_MODULE_COLUMNS,
} from '@/lib/erp/catalog';
import {
  buildInitialOkd20PointChecklist,
  DEFAULT_COMPANY_PROFILE,
  DEFAULT_NUMBERING_PREFIXES,
  OKD_20_POINT_CHECKLIST_SECTIONS,
  resolveSiteResponsibleContacts,
  sanitizeAlarmTextBg,
} from '@/lib/erp/codeGenerator';
import { DEFAULT_TAX_REGIMES } from '@/lib/erp/vatAndBank';
import { isErpOwnerActor } from '@/lib/erp/rbac';
import { parseOpeningStockRows, type OpeningStockParseResult } from '@/lib/erp/openingStockImport';
import { useErp } from '@/lib/erp/context';
import { computeRoiBreakdown, computeSiteAnalytics } from '@/lib/erp/engine';
import { evaluateSiteGeofence, requestCurrentGpsPosition } from '@/lib/erp/geofence';
import { compressImageFileToDataUrl, uploadErpEvidencePhoto } from '@/lib/erp/storage';
import {
  compute14DayScheduleRadar,
  convertParsedMppToScheduleInputs,
  evaluateScheduleUnlockPhase,
  parseSmartScheduleSheet,
  type ScheduleImportRowInput,
} from '@/lib/erp/kssMapping';
import { parseScheduleFile } from '@/lib/erp/msProjectParser';
import { ErpMsProjectGantt } from './ErpMsProjectGantt';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  analyzeBulkImportRows,
  getBulkImportTemplateRows,
  inferBulkTargetFromSheetName,
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
  type BulkImportTarget,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { ErpUniversalDocViewer, ErpUniversalUploadDropzone } from './ErpUniversalDocPreview';
import type {
  ErpCompanyProfile,
  ErpInspectionItem,
  ErpNotification,
  ErpNumberingPrefixes,
  ErpTaxRegimeConfig,
  GpsStopMarker,
  InspectionItemResult,
  InvoicePriceMode,
  PrescriptionStatus,
  RoleId,
  SystemMode,
} from '@/lib/erp/types';
import {
  BudgetBarsChart,
  ErpIcon,
  exportRowsToCsv,
  exportRowsToXlsx,
  fmtAuditActionBg,
  fmtAuditSummaryBg,
  fmtScopedEur,
  fmtStatusBg,
  fmtUnitBg,
  EikValidityBadge,
  OriginBadge,
} from './ErpIcons';
import { KssProcurementGeneratorPanel } from './ErpDocumentWorkspace';
import { Act19Workspace } from './ErpConstructionWorkspaces';
import { ErpOfferContractWorkspace } from './ErpOfferContractWorkspace';
import {
  ReworkUnforeseenWorkspace,
  SiteWarehouseWorkspace,
  SubcontractorWorkspace,
  VipChangeWorkspace,
} from './ErpProjectWorkspaces';
import { GeminiAiSettingsPanel } from './ErpAiComponents';
import { ErpMachineInventoryView } from './ErpMachineInventoryView';

export function GpsModuleView({ subTab }: { subTab: string }) {
  const {
    state,
    storageUid,
    selectedSiteId,
    lockedSiteId,
    gpsSelectedId,
    setGpsSelectedId,
    gpsShowStops,
    setGpsShowStops,
    gpsZoom,
    setGpsZoom,
    gpsPlaying,
    setGpsPlaying,
    can,
    busy,
    runMutation,
    setSelectedSiteId,
    setDrawer,
    navigateByTarget,
  } = useErp();

  const [selectedStop, setSelectedStop] = useState<GpsStopMarker | null>(null);
  const [liveGeoCheck, setLiveGeoCheck] = useState<string>('');
  const [gpsEventModalOpen, setGpsEventModalOpen] = useState(false);
  const [eventTitle, setEventTitle] = useState('Контролна GPS точка');
  const [eventDetail, setEventDetail] = useState('Преминаване без отклонение от маршрута');
  const [devAlert, setDevAlert] = useState('');
  const [fuelLogModalOpen, setFuelLogModalOpen] = useState(false);
  const [fuelLogKindFilter, setFuelLogKindFilter] = useState<
    'all' | 'rented_machinery' | 'fuel_waybill' | 'internal_rental'
  >('all');
  const [fuelLogForm, setFuelLogForm] = useState({
    kind: 'rented_machinery' as 'rented_machinery' | 'fuel_waybill',
    siteId: lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites),
    dmaId: state.dmaAssets[0]?.id || '',
    plateOrCode: 'БАГЕР-НАЕМ-04 (CAT 320)',
    date: new Date().toISOString().slice(0, 10),
    reportedHoursOrLiters: '9.5',
    sensorHoursOrNormLiters: '6.2',
    unitRateEur: '45',
    driverOrOperator: 'И. Стоянов',
    photoName: '',
    photoUrl: '',
    photoStoragePath: '',
    notes: 'Подаден пътен лист за 9.5 м.ч., вибродатчик показва 6.2 ч. реална работа',
  });
  const [internalRentalForm, setInternalRentalForm] = useState(() => ({
    dmaId: state.dmaAssets[0]?.id || '',
    siteId: lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites),
    stageId: state.scheduleStages[0]?.id || '',
    fromDate: '2026-11-01',
    toDate: '2026-11-10',
    dailyRateEur: String(state.dmaAssets[0]?.dailyInternalRateEur ?? 35),
    notes: 'Вътрешен наем по обект за периода',
  }));
  const [fuelPhotoUploading, setFuelPhotoUploading] = useState(false);

  const visibleUnits = useMemo(
    () =>
      state.gpsUnits.filter((u) => {
        if (selectedSiteId === 'all') return true;
        if (selectedSiteId === 'WH-CS') {
          return u.fromLabel.includes('ЦС') || u.toLabel.includes('ЦС') || u.routeLabel.includes('ЦС');
        }
        return u.siteId === selectedSiteId;
      }),
    [state.gpsUnits, selectedSiteId]
  );

  const activeUnit =
    visibleUnits.find((u) => u.id === gpsSelectedId) ||
    visibleUnits[0] ||
    state.gpsUnits[0];

  const activeSites = state.sites.filter((s) => !s.archived);

  const gpsTopTabBar = (
    <div
      className="filter-pills"
      style={{
        padding: '8px 12px',
        background: '#fff',
        border: '1px solid var(--erp-border)',
        borderRadius: 10,
        display: 'flex',
        gap: 8,
        flexWrap: 'wrap',
        alignItems: 'center',
      }}
    >
      <button
        type="button"
        className={`filter-pill ${subTab !== 'gps_mech' ? 'active' : ''}`}
        onClick={() => navigateByTarget('gps_map')}
      >
        Автопарк и GPS карта
      </button>
      <button
        type="button"
        className={`filter-pill ${subTab === 'gps_mech' ? 'active' : ''}`}
        onClick={() => navigateByTarget('gps_mech')}
      >
        Моточасове и механизация
      </button>
    </div>
  );

  if (subTab === 'gps_mech') {
    const dmaGps = state.dmaAssets.filter((d) => !d.archived && d.category === 'machine');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {gpsTopTabBar}
        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">Механизация, Моточасове & Гориво</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className={`badge ${state.settings.fuelModuleEnabled ? 'green' : 'slate'}`}>
                Модул Гориво: {state.settings.fuelModuleEnabled ? 'АКТИВЕН' : 'ИЗКЛЮЧЕН'}
              </span>
              {can('update_settings', 10) && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    runMutation(
                      (eng, ctx) =>
                        eng.updateGlobalSettings(ctx, {
                          fuelModuleEnabled: !state.settings.fuelModuleEnabled,
                        }),
                      'Модул „Гориво и Пътни листове“ е превключен.'
                    )
                  }
                >
                  {state.settings.fuelModuleEnabled ? 'Изключи Гориво' : 'Включи Гориво'}
                </button>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Машина / Инв. №</th>
                  <th>Обект</th>
                  <th>Отговорник</th>
                  <th>Моточасове</th>
                  <th>Натоварване</th>
                </tr>
              </thead>
              <tbody>
                {dmaGps.map((d) => {
                  const s = state.sites.find((x) => x.id === d.siteId);
                  return (
                    <tr
                      key={d.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'dma', id: d.id })}
                    >
                      <td>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                          {d.name}
                        </div>
                        <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)', fontWeight: 500 }}>
                          {d.inventoryNo} · {d.manufacturer} {d.model}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-navy)' }}>
                          {s?.name || 'Централен склад'}
                        </div>
                        {s && (
                          <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                            {s.code}
                          </div>
                        )}
                      </td>
                      <td>{d.responsiblePerson}</td>
                      <td><strong>{d.hoursWorked} ч.</strong></td>
                      <td>
                        <div className="progress-bar" style={{ width: 120 }}>
                          <div className="progress-fill" style={{ width: `${d.utilizationPct}%` }} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Rented Machinery Vibration vs Moto-Hours (7.3) & Fuel Waybills (7.4) */}
        {(() => {
          const allLogs = (state.fuelMachineryLogs || []).filter(
            (lg) =>
              (selectedSiteId === 'all' || selectedSiteId === 'WH-CS' || lg.siteId === selectedSiteId) &&
              (fuelLogKindFilter === 'all' || lg.kind === fuelLogKindFilter)
          );
          return (
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <span className="panel-title">
                    Наета механизация (Вибродатчик срещу Моточасове) & Пътни листове / Гориво
                  </span>
                  <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                    Горивен модул: {state.settings.fuelModuleEnabled ? 'АКТИВЕН' : 'Контролен режим'} · {allLogs.length} отчета
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className={`filter-pill ${fuelLogKindFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setFuelLogKindFilter('all')}
                  >
                    Всички
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${fuelLogKindFilter === 'rented_machinery' ? 'active' : ''}`}
                    onClick={() => setFuelLogKindFilter('rented_machinery')}
                  >
                    Механизация / Вибро
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${fuelLogKindFilter === 'fuel_waybill' ? 'active' : ''}`}
                    onClick={() => setFuelLogKindFilter('fuel_waybill')}
                  >
                    Гориво & Пътни листове
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${fuelLogKindFilter === 'internal_rental' ? 'active' : ''}`}
                    onClick={() => setFuelLogKindFilter('internal_rental')}
                  >
                    Вътрешен наем (ДМА / Кофраж)
                  </button>
                  {can('update_gps', 7) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => setFuelLogModalOpen(true)}
                    >
                      + Нов отчет Механизация / Гориво
                    </button>
                  )}
                </div>
              </div>
              <div className="table-wrap">
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th>Тип / Дата</th>
                      <th>Машина / Рег. №</th>
                      <th>Обект & Водач</th>
                      <th>Отчетено (л / ч. / д.)</th>
                      <th>Сензор / Стойност (€)</th>
                      <th>Разлика / Снимка</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allLogs.map((lg) => {
                      const s = state.sites.find((x) => x.id === lg.siteId);
                      const unitLbl =
                        lg.kind === 'internal_rental'
                          ? 'дни'
                          : lg.kind === 'rented_machinery'
                            ? 'м.ч.'
                            : 'л';
                      return (
                        <tr key={lg.id}>
                          <td>
                            <span
                              className={`badge ${
                                lg.kind === 'internal_rental'
                                  ? 'green'
                                  : lg.kind === 'rented_machinery'
                                    ? 'blue'
                                    : 'slate'
                              }`}
                            >
                              {lg.kind === 'internal_rental'
                                ? 'Вътрешен наем'
                                : lg.kind === 'rented_machinery'
                                  ? 'Наета мех.'
                                  : 'Пътен лист / Гориво'}
                            </span>
                            <div style={{ fontSize: 11, color: 'var(--erp-muted)', marginTop: 2 }}>
                              {lg.date}
                              {lg.toDate ? ` → ${lg.toDate}` : ''}
                            </div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 700 }}>{lg.plateOrCode}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{lg.notes}</div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{s?.name || lg.siteId}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>Оператор: {lg.driverOrOperator}</div>
                          </td>
                          <td style={{ fontWeight: 700 }}>
                            {lg.reportedHoursOrLiters} {unitLbl}
                            {lg.unitRateEur ? (
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)', fontWeight: 500 }}>
                                × €{lg.unitRateEur.toLocaleString('bg-BG')}/{unitLbl}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <div>
                              {lg.sensorHoursOrNormLiters} {unitLbl}
                            </div>
                            {lg.totalCostEur ? (
                              <div style={{ fontSize: 12, fontWeight: 700, color: '#0f294a', marginTop: 2 }}>
                                €{lg.totalCostEur.toLocaleString('bg-BG')}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              <span className={`badge ${lg.discrepancyFlag ? 'red' : 'green'}`}>
                                {lg.discrepancyFlag ? 'Отклонение > норма!' : 'В норма'}
                              </span>
                              {lg.photoName && <span className="badge slate">{lg.photoName}</span>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {can('book_equipment_rental', 4) && (
                <div
                  style={{
                    margin: '0 16px 14px',
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <strong style={{ fontSize: 13, color: 'var(--erp-navy)' }}>
                      Начисли вътрешен наем на собствена техника / кофраж по обект
                    </strong>
                    <span className="badge blue">Автоматично влиза в себестойността на обекта</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
                    <div>
                      <label className="form-label">ДМА / Кофраж</label>
                      <ErpCombobox
                        value={internalRentalForm.dmaId}
                        onChange={(e) => {
                          const picked = state.dmaAssets.find((a) => a.id === e.target.value);
                          setInternalRentalForm((prev) => ({
                            ...prev,
                            dmaId: e.target.value,
                            dailyRateEur:
                              picked?.dailyInternalRateEur !== undefined
                                ? String(picked.dailyInternalRateEur)
                                : prev.dailyRateEur,
                          }));
                        }}
                      >
                        {state.dmaAssets
                          .filter((a) => !a.archived)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.inventoryNo} · {a.name}
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div>
                      <label className="form-label">Обект</label>
                      <ErpCombobox
                        value={internalRentalForm.siteId}
                        onChange={(e) =>
                          setInternalRentalForm((prev) => ({ ...prev, siteId: e.target.value }))
                        }
                      >
                        {activeSites
                          .filter((s) => !lockedSiteId || s.id === lockedSiteId)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.code} · {s.name}
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div>
                      <label className="form-label">От дата</label>
                      <input
                        type="date"
                        className="input"
                        value={internalRentalForm.fromDate}
                        onChange={(e) =>
                          setInternalRentalForm((prev) => ({ ...prev, fromDate: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="form-label">До дата</label>
                      <input
                        type="date"
                        className="input"
                        value={internalRentalForm.toDate}
                        onChange={(e) =>
                          setInternalRentalForm((prev) => ({ ...prev, toDate: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="form-label">Дневна ставка (€)</label>
                      <input
                        type="number"
                        step="0.5"
                        className="input"
                        value={internalRentalForm.dailyRateEur}
                        onChange={(e) =>
                          setInternalRentalForm((prev) => ({ ...prev, dailyRateEur: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={async () => {
                          await runMutation(
                            (eng, ctx) =>
                              eng.bookInternalEquipmentRental(ctx, {
                                dmaId: internalRentalForm.dmaId,
                                siteId: internalRentalForm.siteId,
                                stageId: internalRentalForm.stageId || undefined,
                                fromDate: internalRentalForm.fromDate,
                                toDate: internalRentalForm.toDate,
                                dailyRateEur: Number(internalRentalForm.dailyRateEur || 0),
                                notes: internalRentalForm.notes,
                              }),
                            'Вътрешният наем е начислен в себестойността на обекта.'
                          );
                        }}
                      >
                        Начисли вътрешен наем по обект
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {fuelLogModalOpen && (
          <div className="modal-backdrop" onClick={() => setFuelLogModalOpen(false)}>
            <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
              <div className="overlay-head">
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  Отчет Наета механизация / Гориво и Пътен лист
                </h3>
                <button type="button" className="btn btn-sm" onClick={() => setFuelLogModalOpen(false)}>
                  Затвори
                </button>
              </div>
              <div className="overlay-body">
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Вид отчет</label>
                    <ErpCombobox
                      className="select"
                      value={fuelLogForm.kind}
                      onChange={(e) =>
                        setFuelLogForm({
                          ...fuelLogForm,
                          kind: e.target.value as 'rented_machinery' | 'fuel_waybill',
                        })
                      }
                    >
                      <option value="rented_machinery">Наета механизация (Вибродатчик срещу Моточасове)</option>
                      <option value="fuel_waybill">Гориво / Пътен лист / Километраж</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Обект</label>
                    <ErpCombobox
                      className="select"
                      value={fuelLogForm.siteId}
                      onChange={(e) => setFuelLogForm({ ...fuelLogForm, siteId: e.target.value })}
                    >
                      {activeSites
                        .filter((s) => !lockedSiteId || s.id === lockedSiteId)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Машина / Рег. №</label>
                    <input
                      className="input"
                      value={fuelLogForm.plateOrCode}
                      onChange={(e) => setFuelLogForm({ ...fuelLogForm, plateOrCode: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Оператор / Шофьор</label>
                    <input
                      className="input"
                      value={fuelLogForm.driverOrOperator}
                      onChange={(e) =>
                        setFuelLogForm({ ...fuelLogForm, driverOrOperator: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">
                      {fuelLogForm.kind === 'rented_machinery' ? 'Фактурирани м.ч.' : 'Заредено гориво (л)'}
                    </label>
                    <input
                      className="input"
                      type="number"
                      step="0.1"
                      value={fuelLogForm.reportedHoursOrLiters}
                      onChange={(e) =>
                        setFuelLogForm({ ...fuelLogForm, reportedHoursOrLiters: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">
                      {fuelLogForm.kind === 'rented_machinery' ? 'Вибродатчик реални м.ч.' : 'Норматив разход (л)'}
                    </label>
                    <input
                      className="input"
                      type="number"
                      step="0.1"
                      value={fuelLogForm.sensorHoursOrNormLiters}
                      onChange={(e) =>
                        setFuelLogForm({ ...fuelLogForm, sensorHoursOrNormLiters: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Снимка моточасовник / колонка</label>
                    <label
                      className="btn btn-sm"
                      style={{ cursor: 'pointer', justifyContent: 'center', height: 34 }}
                    >
                      <ErpIcon name="cam" size={14} />
                      <span>
                        {fuelPhotoUploading
                          ? 'Качване...'
                          : fuelLogForm.photoName
                            ? fuelLogForm.photoName.slice(0, 22)
                            : 'Избери снимка / PDF'}
                      </span>
                      <input
                        type="file"
                        accept={ACCEPT_ALL_BUSINESS_DOCS}
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          void (async () => {
                            setFuelPhotoUploading(true);
                            let photoUrl = '';
                            let photoStoragePath = '';
                            if (storageUid) {
                              try {
                                const up = await uploadErpEvidencePhoto({ uid: storageUid, folder: 'fuel', file: f });
                                photoUrl = up.downloadUrl;
                                photoStoragePath = up.storagePath;
                              } catch {
                                // Offline/demo fallback
                              }
                            }
                            setFuelLogForm((prev) => ({
                              ...prev,
                              photoName: f.name,
                              photoUrl,
                              photoStoragePath,
                            }));
                            setFuelPhotoUploading(false);
                          })();
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Дата</label>
                    <input
                      className="input"
                      type="date"
                      value={fuelLogForm.date}
                      onChange={(e) => setFuelLogForm({ ...fuelLogForm, date: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Ед. ставка (€/м.ч. или €/л)</label>
                    <input
                      className="input"
                      type="number"
                      step="0.5"
                      value={fuelLogForm.unitRateEur}
                      onChange={(e) => setFuelLogForm({ ...fuelLogForm, unitRateEur: e.target.value })}
                    />
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Бележка</label>
                    <input
                      className="input"
                      value={fuelLogForm.notes}
                      onChange={(e) => setFuelLogForm({ ...fuelLogForm, notes: e.target.value })}
                    />
                  </div>
                  <div className="erp-form-actions">
                    <button type="button" className="btn" onClick={() => setFuelLogModalOpen(false)}>
                      Отказ
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || fuelPhotoUploading}
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.recordFuelOrMachineryLog(ctx, {
                              kind: fuelLogForm.kind,
                              siteId: fuelLogForm.siteId,
                              dmaId: fuelLogForm.dmaId || undefined,
                              plateOrCode: fuelLogForm.plateOrCode,
                              date: fuelLogForm.date,
                              reportedHoursOrLiters: Number(fuelLogForm.reportedHoursOrLiters || 0),
                              sensorHoursOrNormLiters: Number(fuelLogForm.sensorHoursOrNormLiters || 0),
                              unitRateEur: fuelLogForm.unitRateEur
                                ? Number(fuelLogForm.unitRateEur)
                                : undefined,
                              photoName: fuelLogForm.photoName || undefined,
                              photoUrl: fuelLogForm.photoUrl || undefined,
                              photoStoragePath: fuelLogForm.photoStoragePath || undefined,
                              driverOrOperator: fuelLogForm.driverOrOperator,
                              notes: fuelLogForm.notes,
                            }),
                          'Отчетът за механизация / гориво е записан.'
                        );
                        if (res) setFuelLogModalOpen(false);
                      }}
                    >
                      Запиши отчет
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {gpsTopTabBar}
      <div className="panel">
        <div className="panel-head">
          <span className="panel-title">
            <ErpIcon name="pin" size={16} />
            GPS Логистика & Геозони ({activeSites.length} обекта · {visibleUnits.length} единици)
          </span>
          <div className="toolbar-group">
            <span className="badge amber">
              Външен адаптер: Демо телеметрия + ръчно добавяне на GPS събития
            </span>
            <button
              type="button"
              className={`btn btn-sm ${gpsShowStops ? 'btn-primary' : ''}`}
              onClick={() => setGpsShowStops(!gpsShowStops)}
            >
              Престои: {gpsShowStops ? 'ВКЛ' : 'ИЗКЛ'}
            </button>
            <button
              type="button"
              className={`btn btn-sm ${gpsPlaying ? 'btn-primary' : ''}`}
              onClick={() => setGpsPlaying(!gpsPlaying)}
            >
              {gpsPlaying ? 'Пауза симулация' : 'Жив курс'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setGpsZoom(Math.max(1, gpsZoom - 0.25))}>
              −
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setGpsZoom(Math.min(1.75, gpsZoom + 0.25))}>
              +
            </button>
            {activeUnit && can('update_gps', 7) && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setGpsEventModalOpen(true)}
              >
                + Ново GPS събитие
              </button>
            )}
          </div>
        </div>

        <div className="panel-body">
          <div className="gps-layout">
            <div style={{ maxHeight: 410, overflowY: 'auto', paddingRight: 4 }}>
              {visibleUnits.map((u) => (
                <div
                  key={u.id}
                  className={`gps-unit-card ${activeUnit?.id === u.id ? 'active' : ''}`}
                  onClick={() => {
                    setGpsSelectedId(u.id);
                    setSelectedStop(u.stops[0] || null);
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, gap: 6 }}>
                    <strong>{u.icon} {u.plateOrCode}</strong>
                    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                      <span className={`badge ${u.stateType === 'moving' ? 'green' : 'amber'}`}>
                        {u.speedKmh} км/ч
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '2px 7px', fontSize: 11 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDrawer({ kind: 'gps', id: u.id });
                        }}
                      >
                        Картон
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{u.kind}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                    {u.fromLabel} → {u.toLabel} ({u.distanceKm})
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--erp-cobalt-dark)', marginTop: 3 }}>
                    {u.driver} · {u.lastSignal}
                  </div>
                  {u.deviationAlert && (
                    <div style={{ fontSize: 11, color: 'var(--erp-red)', marginTop: 4, fontWeight: 700 }}>
                      Отклонение: {u.deviationAlert}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="gps-map-stage">
              <svg
                viewBox="0 0 1000 620"
                style={{
                  width: '100%',
                  height: '100%',
                  transform: `scale(${gpsZoom})`,
                  transformOrigin: 'center center',
                  transition: 'transform 0.2s ease',
                }}
              >
                {/* Sofia Grid / Ring Roads */}
                <rect x="0" y="0" width="1000" height="620" fill="#eaf2fb" />
                <path d="M40 160 Q480 90 960 190" stroke="#cdddf0" strokeWidth="14" fill="none" />
                <path d="M120 30 Q350 320 620 590" stroke="#d8e6f6" strokeWidth="10" fill="none" />
                <path d="M80 480 Q500 410 920 470" stroke="#d8e6f6" strokeWidth="9" fill="none" />
                <ellipse cx="500" cy="310" rx="410" ry="240" stroke="#bfd3eb" strokeDasharray="8 6" strokeWidth="2.5" fill="none" />

                {/* Central Warehouse Hub */}
                <g transform="translate(115, 125)">
                  <circle r="13" fill="#071d49" />
                  <text x="18" y="5" fontSize="14" fontWeight="700" fill="#071d49">
                    Централен склад (Враждебна)
                  </text>
                </g>

                {/* Dynamically Rendered Site Geofences (including newly created sites from Test 1!) */}
                {activeSites.map((s) => {
                  const sx = s.mapX * 10;
                  const sy = s.mapY * 6.2;
                  const isSel = selectedSiteId === s.id;
                  return (
                    <g
                      key={s.id}
                      transform={`translate(${sx}, ${sy})`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setSelectedSiteId(isSel ? 'all' : s.id)}
                    >
                      <circle
                        r={isSel ? 34 : 26}
                        fill="rgba(45,119,180,0.16)"
                        stroke="#2d77b4"
                        strokeWidth={isSel ? 2.5 : 1.5}
                      />
                      <circle r="9" fill="#2d77b4" />
                      <text x="-38" y="-32" fontSize="13" fontWeight="800" fill="#071d49">
                        {s.code} · {s.name}
                      </text>
                    </g>
                  );
                })}

                {/* Active Unit Route Paths */}
                {activeUnit && (
                  <>
                    <path
                      d={activeUnit.plannedRoutePath}
                      stroke="#94a3b8"
                      strokeWidth="4"
                      strokeDasharray="8 6"
                      fill="none"
                    />
                    <path
                      d={activeUnit.actualRoutePath}
                      stroke="#2d77b4"
                      strokeWidth="5"
                      fill="none"
                    />
                    {gpsShowStops &&
                      activeUnit.stops.map((st, idx) => (
                        <g
                          key={idx}
                          transform={`translate(${st.x}, ${st.y})`}
                          style={{ cursor: 'pointer' }}
                          onClick={() => setSelectedStop(st)}
                        >
                          <circle r="12" fill="#e08a4c" stroke="#ffffff" strokeWidth="2.5" />
                          <text x="-4" y="4" fontSize="11" fontWeight="800" fill="#ffffff">
                            {st.n}
                          </text>
                        </g>
                      ))}
                    {/* Vehicle live position dot */}
                    <g
                      transform={`translate(${activeUnit.mapX * 10 + (gpsPlaying ? 18 : 0)}, ${activeUnit.mapY * 6.2})`}
                    >
                      <circle r="16" fill="rgba(7,29,73,0.2)" />
                      <circle r="10" fill="#071d49" stroke="#ffffff" strokeWidth="3" />
                    </g>
                  </>
                )}
              </svg>
            </div>
          </div>
        </div>
      </div>

      {activeUnit && (
        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">История на курса и престоите · {activeUnit.plateOrCode}</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="badge blue">{activeUnit.geofenceStatus}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setDrawer({ kind: 'gps', id: activeUnit.id })}
              >
                Отвори Картон
              </button>
              {can('update_gps', 7) && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setGpsEventModalOpen(true)}
                >
                  + Ново GPS събитие / Отклонение
                </button>
              )}
            </div>
          </div>
          <div className="panel-body">
            {(() => {
              const parseMinutes = (dur: string): number => {
                const hMatch = dur.match(/(\d+)\s*ч/i);
                const mAfterH = dur.match(/(\d+)\s*м/i);
                if (hMatch) return Number(hMatch[1]) * 60 + (mAfterH ? Number(mAfterH[1]) : 0);
                const mMatch = dur.match(/(\d+)/);
                return mMatch ? Number(mMatch[1]) : 0;
              };
              const longStops = activeUnit.stops.filter((st) => parseMinutes(st.duration) >= 10);
              const isAlertGeo = /извън|отклонение|аларма|наруш/i.test(activeUnit.geofenceStatus);
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                  <div
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: isAlertGeo ? '#fef2f2' : '#ecfdf5',
                      border: `1px solid ${isAlertGeo ? '#fecaca' : '#a7f3d0'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                      fontSize: 12.5,
                    }}
                  >
                    <span>
                      <strong>Геофенсинг статус:</strong> {activeUnit.geofenceStatus} · Позиция ({activeUnit.mapX.toFixed(1)}, {activeUnit.mapY.toFixed(1)})
                      {liveGeoCheck ? ` · Браузър GPS: ${liveGeoCheck}` : ''}
                    </span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                        onClick={async () => {
                          const pos = await requestCurrentGpsPosition();
                          if (!pos.ok) {
                            setLiveGeoCheck(pos.error);
                            return;
                          }
                          const targetSite =
                            activeSites.find((s) => s.id === activeUnit.siteId) || activeSites[0];
                          if (targetSite) {
                            const res = evaluateSiteGeofence(pos.lat, pos.lng, targetSite);
                            setLiveGeoCheck(`${res.statusLabel} (±${pos.accuracyM} м)`);
                          } else {
                            setLiveGeoCheck(`${pos.lat}, ${pos.lng}`);
                          }
                        }}
                      >
                        <ErpIcon name="pin" size={14} />
                        <span>Провери реална GPS геозона</span>
                      </button>
                      <span className={`badge ${isAlertGeo ? 'red' : 'green'}`}>
                        {activeSites.length} активни геозони
                      </span>
                    </div>
                  </div>
                  {longStops.length > 0 && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                      }}
                    >
                      <div style={{ fontWeight: 700, color: '#991b1b', fontSize: 12.5, marginBottom: 4 }}>
                        Аларми престой &gt; 10 мин: {longStops.length} бр.
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {longStops.map((ls) => (
                          <div
                            key={ls.n}
                            style={{ fontSize: 12, color: '#7f1d1d', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 8 }}
                            onClick={() => setSelectedStop(ls)}
                          >
                            <span>• Престой #{ls.n}: <strong>{ls.name}</strong> ({ls.time}) - {ls.detail}</span>
                            <span className="badge red">{ls.duration}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            {selectedStop && (
              <div style={{ padding: 10, borderRadius: 8, background: '#fff7ed', border: '1px solid #fed7aa', marginBottom: 12 }}>
                <strong>Престой #{selectedStop.n}: {selectedStop.name} ({selectedStop.duration})</strong>
                <div style={{ fontSize: 12 }}>{selectedStop.time} · {selectedStop.detail}</div>
                {selectedStop.reason && <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{selectedStop.reason}</div>}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {activeUnit.events.map((ev, i) => (
                <div
                  key={i}
                  style={{ fontSize: 12.5, borderBottom: '1px solid #edf2f8', paddingBottom: 6, cursor: 'pointer' }}
                  onClick={() => setDrawer({ kind: 'gps', id: activeUnit.id })}
                >
                  <strong>{ev.time} · {ev.title}</strong>
                  <div style={{ color: 'var(--erp-muted)' }}>{ev.detail}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {gpsEventModalOpen && activeUnit && (
        <div className="modal-backdrop" onClick={() => setGpsEventModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="overlay-head">
              <div>
                <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--erp-navy)' }}>
                  Добави GPS контролно събитие / Отклонение
                </div>
                <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                  Единица: {activeUnit.plateOrCode} · {activeUnit.driver}
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setGpsEventModalOpen(false)}>
                Затвори
              </button>
            </div>
            <div className="overlay-body">
              <div className="form-grid">
                <div className="form-field full">
                  <label className="form-label">Заглавие</label>
                  <input className="input" value={eventTitle} onChange={(e) => setEventTitle(e.target.value)} />
                </div>
                <div className="form-field full">
                  <label className="form-label">Детайли</label>
                  <input className="input" value={eventDetail} onChange={(e) => setEventDetail(e.target.value)} />
                </div>
                <div className="form-field full">
                  <label className="form-label">Сигнал за отклонение (опц. генерира аларма)</label>
                  <input
                    className="input"
                    value={devAlert}
                    onChange={(e) => setDevAlert(e.target.value)}
                    placeholder="Напр. Непланиран престой извън маршрут..."
                  />
                </div>
                <div className="erp-form-actions">
                  <button type="button" className="btn" onClick={() => setGpsEventModalOpen(false)}>
                    Отказ
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!can('update_gps', 7)}
                    onClick={async () => {
                      const res = await runMutation(
                        (eng, ctx) =>
                          eng.addGpsNoteOrEvent(ctx, {
                            gpsUnitId: activeUnit.id,
                            title: eventTitle,
                            detail: eventDetail,
                            deviationAlert: devAlert,
                          }),
                        'GPS събитието е записано в телеметрията и одит лога.'
                      );
                      if (res !== null) setGpsEventModalOpen(false);
                    }}
                  >
                    Запиши GPS събитие
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function SubcontractorsAndVipView({ mode, subTab }: { mode: 'sub' | 'vip'; subTab: string }) {
  const { state, selectedSiteId, activeSubFilter, can, canSeePrices, lockedSiteId, busy, runMutation, setDrawer } = useErp();

  // Top Acumatica tabs & search for Act 19 / Subcontractors
  const [subActiveTab, setSubActiveTab] = useState<'act19' | 'contracts' | 'subcontractors' | 'rework'>(
    subTab === 'sub_contracts' ? 'contracts' : subTab === 'sub_rework' ? 'rework' : 'act19'
  );
  const [subSearch, setSubSearch] = useState('');
  const [laborForm, setLaborForm] = useState(() => ({
    siteId: lockedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites),
    stageId: state.scheduleStages[0]?.id || '',
    brigadeId: state.brigades[0]?.id || '',
    date: new Date().toISOString().slice(0, 10),
    workersCount: '6',
    hoursPerWorker: '8',
    hourlyRateEur: String(state.brigades[0]?.hourlyRateEur ?? 14),
    notes: 'Дневна смяна по кофражни и арматурни работи',
  }));

  // Full-Page Acumatica Workspaces (zero cramped modals)
  const [vipWorkspaceOpen, setVipWorkspaceOpen] = useState(false);
  const [reworkWorkspaceOpen, setReworkWorkspaceOpen] = useState(false);
  const [subWorkspaceOpen, setSubWorkspaceOpen] = useState(false);
  const [contractWorkspaceOpen, setContractWorkspaceOpen] = useState(false);
  const [act19WorkspaceOpen, setAct19WorkspaceOpen] = useState(false);
  const [vipKssReduceMap, setVipKssReduceMap] = useState<Record<string, string>>({});

  const siteScopeId = lockedSiteId || (selectedSiteId === 'WH-CS' ? 'all' : selectedSiteId);

  if (mode === 'vip') {
    if (vipWorkspaceOpen) {
      return <VipChangeWorkspace onBack={() => setVipWorkspaceOpen(false)} />;
    }
    const vips = state.vipChanges.filter(
      (v) => siteScopeId === 'all' || v.siteId === siteScopeId
    );
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="erp-action-bar">
          <div className="erp-action-bar-left">
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--erp-navy)' }}>
              VIP Клиентски промени и Блокиране на стандартен материал
            </span>
            <span className="badge blue">{vips.length} паспорта</span>
          </div>
          <div className="erp-action-bar-right">
            {can('create_vip_change', 9) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setVipWorkspaceOpen(true)}
              >
                + Нова VIP промяна
              </button>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">Паспорти на VIP имоти ({vips.length})</span>
            <span style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
              Кликнете на ред за пълен VIP паспорт и управление на забранения стандартен материал
            </span>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Имот / Код на паспорт</th>
                  <th>Промяна</th>
                  <th>Заключен материал</th>
                  <th>Разлика €</th>
                  <th>Статус / Действие</th>
                </tr>
              </thead>
              <tbody>
                {vips.map((v) => {
                  const blockedMat = state.materials.find((m) => m.id === v.standardMaterialBlockedId);
                  return (
                    <tr
                      key={v.id}
                      className="clickable-row"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setDrawer({ kind: 'vip', id: v.id })}
                    >
                      <td>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                          {v.propertyUnit} · {v.clientName}
                        </div>
                        <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)', fontWeight: 500 }}>
                          {v.code}
                        </div>
                      </td>
                      <td>{v.requestedChange}</td>
                      <td>
                        {blockedMat ? (
                          <div>
                            <span className="badge red">Забранен: {blockedMat.name}</span>
                            <div style={{ fontSize: 10.5, fontFamily: 'monospace', color: 'var(--erp-muted)', marginTop: 2 }}>
                              {blockedMat.code}
                            </div>
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td><strong>{fmtScopedEur(v.costDeltaEur, canSeePrices)}</strong></td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <span className={`badge ${v.status === 'approved' ? 'green' : 'amber'}`}>
                            {fmtStatusBg(v.status)}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setDrawer({ kind: 'vip', id: v.id })}
                          >
                            Картон
                          </button>
                          {v.status !== 'approved' && can('create_vip_change', 9) && (
                            <>
                              <input
                                type="number"
                                min={0}
                                step="any"
                                placeholder="-КСС"
                                title="Намали КСС лимит (бр./ед.)"
                                value={vipKssReduceMap[v.id] ?? ''}
                                onChange={(e) =>
                                  setVipKssReduceMap((prev) => ({ ...prev, [v.id]: e.target.value }))
                                }
                                style={{ width: 64, padding: '3px 6px', fontSize: 11.5 }}
                              />
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() => {
                                  const reduceVal = Number(vipKssReduceMap[v.id] || 0);
                                  runMutation(
                                    (eng, ctx) =>
                                      eng.approveVipChange(ctx, {
                                        vipId: v.id,
                                        status: 'approved',
                                        kssReduceQty: reduceVal > 0 ? reduceVal : undefined,
                                      }),
                                    `VIP паспорт ${v.code} е одобрен${reduceVal > 0 ? ` (КСС лимит -${reduceVal})` : ''}.`
                                  );
                                }}
                              >
                                Одобри
                              </button>
                            </>
                          )}
                        </div>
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

  if (subTab === 'sub_rework') {
    if (reworkWorkspaceOpen) {
      return <ReworkUnforeseenWorkspace onBack={() => setReworkWorkspaceOpen(false)} />;
    }
    const reworkList = state.claims.filter(
      (c) =>
        (c.kind === 'brigade_damage' || c.kind === 'unforeseen_smr') &&
        (siteScopeId === 'all' || c.siteId === siteScopeId)
    );
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="erp-action-bar">
          <div className="erp-action-bar-left">
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--erp-navy)' }}>
              Преправки от бригади и Непредвидени СМР
            </span>
            <span className="badge amber">Автоматична удръжка от Акт 19 / ОКД одобрение</span>
          </div>
          <div className="erp-action-bar-right">
            {can('create_rework_damage', 8) && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setReworkWorkspaceOpen(true)}
              >
                + Нов Протокол (Преправка / Непредвидени СМР)
              </button>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">
              Регистър на Преправки от бригади и Непредвидени СМР ({reworkList.length})
            </span>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Тип / Протокол</th>
                  <th>Обект</th>
                  <th>Бригада / Подизпълнител</th>
                  <th>Констатация & Доказателство</th>
                  <th>Стойност (€)</th>
                  <th>Статус / Одобрение</th>
                </tr>
              </thead>
              <tbody>
                {reworkList.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--erp-muted)' }}>
                      Няма регистрирани протоколи за преправки или непредвидени СМР за избрания обект.
                    </td>
                  </tr>
                ) : (
                  reworkList.map((c) => {
                    const site = state.sites.find((s) => s.id === c.siteId);
                    const sub = state.subcontractors.find((s) => s.id === c.subcontractorId);
                    const brig = state.brigades.find((b) => b.id === c.brigadeId);
                    return (
                      <tr
                        key={c.id}
                        className="clickable-row"
                        style={{ cursor: 'pointer' }}
                        onClick={() => setDrawer({ kind: 'claim', id: c.id })}
                      >
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className={`badge ${c.kind === 'brigade_damage' ? 'red' : 'amber'}`}>
                              {fmtStatusBg(c.kind)}
                            </span>
                            <OriginBadge origin={c.recordOrigin} />
                          </div>
                          <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)', marginTop: 3 }}>
                            {c.code} · {c.createdAt.slice(0, 10)}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>
                            {site?.name || c.siteId}
                          </div>
                          <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                            {site?.code}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--erp-navy)' }}>
                            {brig?.name || sub?.name || '-'}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                            {sub ? `Подизпълнител: ${sub.name}` : brig ? `Бригадир: ${brig.leaderName}` : ''}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: 12.5 }}>{c.reason}</div>
                          {c.photoAttachmentName && (
                            <span className="badge slate" style={{ marginTop: 4, fontFamily: 'monospace', fontSize: 10.5 }}>
                              {c.photoAttachmentName}
                            </span>
                          )}
                        </td>
                        <td>
                          <strong style={{ color: 'var(--erp-red)', fontSize: 13.5 }}>
                            {fmtScopedEur(c.amountEur, canSeePrices)}
                          </strong>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            <span
                              className={`badge ${
                                c.status === 'approved' || c.status === 'resolved' ? 'green' : 'amber'
                              }`}
                            >
                              {fmtStatusBg(c.status)}
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setDrawer({ kind: 'claim', id: c.id })}
                            >
                              Отвори / Редакция
                            </button>
                            {c.status === 'pending' && can('approve_claim', 1) && (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() =>
                                  runMutation(
                                    (eng, ctx) => eng.approveClaim(ctx, c.id),
                                    `Протокол ${c.code} е одобрен от ОКД.`
                                  )
                                }
                              >
                                ОКД Одобри
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

      </div>
    );
  }

  if (subTab === 'sub_chips') {
    const scopedLaborLogs = (state.laborLogs || []).filter(
      (lg) => siteScopeId === 'all' || lg.siteId === siteScopeId
    );
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="panel-title">Отчет труд (собствени бригади) · Сменни присъствени отчети ({scopedLaborLogs.length})</span>
            <span className="badge green">Влиза директно в 5-компонентната себестойност на обекта</span>
          </div>
          {can('record_labor', 8) && (
            <div
              style={{
                padding: '12px 16px',
                borderBottom: '1px solid #e2e8f0',
                background: '#f8fafc',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
                gap: 10,
                alignItems: 'end',
              }}
            >
              <div>
                <label className="form-label">Обект</label>
                <ErpCombobox
                  value={laborForm.siteId}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, siteId: e.target.value }))}
                >
                  {state.sites
                    .filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId))
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                </ErpCombobox>
              </div>
              <div>
                <label className="form-label">Бригада</label>
                <ErpCombobox
                  value={laborForm.brigadeId}
                  onChange={(e) => {
                    const br = state.brigades.find((b) => b.id === e.target.value);
                    setLaborForm((prev) => ({
                      ...prev,
                      brigadeId: e.target.value,
                      hourlyRateEur:
                        br?.hourlyRateEur !== undefined ? String(br.hourlyRateEur) : prev.hourlyRateEur,
                    }));
                  }}
                >
                  {state.brigades.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.leaderName})
                    </option>
                  ))}
                </ErpCombobox>
              </div>
              <div>
                <label className="form-label">Етап (опц.)</label>
                <ErpCombobox
                  value={laborForm.stageId}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, stageId: e.target.value }))}
                >
                  <option value="">Общ етап за обекта</option>
                  {state.scheduleStages
                    .filter((st) => st.siteId === laborForm.siteId)
                    .map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.code} · {st.name}
                      </option>
                    ))}
                </ErpCombobox>
              </div>
              <div>
                <label className="form-label">Дата</label>
                <input
                  type="date"
                  className="input"
                  value={laborForm.date}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, date: e.target.value }))}
                />
              </div>
              <div>
                <label className="form-label">Брой работници</label>
                <input
                  type="number"
                  min="1"
                  className="input"
                  value={laborForm.workersCount}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, workersCount: e.target.value }))}
                />
              </div>
              <div>
                <label className="form-label">Часове / чов.</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  className="input"
                  value={laborForm.hoursPerWorker}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, hoursPerWorker: e.target.value }))}
                />
              </div>
              <div>
                <label className="form-label">Ставка (€/ч.)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  className="input"
                  value={laborForm.hourlyRateEur}
                  onChange={(e) => setLaborForm((prev) => ({ ...prev, hourlyRateEur: e.target.value }))}
                />
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    await runMutation(
                      (eng, ctx) =>
                        eng.recordBrigadeLaborLog(ctx, {
                          siteId: laborForm.siteId,
                          stageId: laborForm.stageId || undefined,
                          brigadeId: laborForm.brigadeId,
                          date: laborForm.date,
                          workersCount: Number(laborForm.workersCount || 0),
                          hoursPerWorker: Number(laborForm.hoursPerWorker || 0),
                          hourlyRateEur: Number(laborForm.hourlyRateEur || 0),
                          notes: laborForm.notes,
                        }),
                      'Сменният отчет за собствен труд на бригадата е записан.'
                    );
                  }}
                >
                  + Запиши сменен отчет
                </button>
              </div>
            </div>
          )}
          {scopedLaborLogs.length > 0 && (
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Код / Дата</th>
                    <th>Обект</th>
                    <th>Бригада</th>
                    <th>Работници × Часове</th>
                    <th>Ставка (€/ч.)</th>
                    <th>Стойност (€)</th>
                  </tr>
                </thead>
                <tbody>
                  {scopedLaborLogs.map((lg) => {
                    const st = state.sites.find((s) => s.id === lg.siteId);
                    const br = state.brigades.find((b) => b.id === lg.brigadeId);
                    return (
                      <tr key={lg.id}>
                        <td>
                          <strong style={{ fontFamily: 'monospace' }}>{lg.code}</strong>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{lg.date}</div>
                        </td>
                        <td>{st?.name || lg.siteId}</td>
                        <td>{br?.name || lg.brigadeId}</td>
                        <td>
                          {lg.workersCount} чов. × {lg.hoursPerWorker} ч. = <strong>{lg.totalHours} ч.</strong>
                        </td>
                        <td>€{lg.hourlyRateEur.toLocaleString('bg-BG')}/ч.</td>
                        <td>
                          <strong>{fmtScopedEur(lg.totalCostEur, canSeePrices)}</strong>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">Персонал, Бригади & NFC Чипове ({state.brigades.length + state.users.length})</span>
            <span className="badge amber">
              Външен адаптер: Магнитни четци 13.56 MHz / 125 kHz (CSV синхронизация активна)
            </span>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Лице / Бригада</th>
                  <th>Отдел / Специалност</th>
                  <th>NFC Чип ID</th>
                  <th>Честота</th>
                </tr>
              </thead>
              <tbody>
                {state.users.map((u) => (
                  <tr
                    key={u.id}
                    className="clickable-row"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setDrawer({ kind: 'user', id: u.id })}
                  >
                    <td>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>{u.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{fmtStatusBg(u.role)} · Персонал</div>
                    </td>
                    <td>{u.department}</td>
                    <td><code>{u.chipId}</code></td>
                    <td><span className="badge blue">{u.chipFreq}</span></td>
                  </tr>
                ))}
                {state.brigades.map((b) => (
                  <tr
                    key={b.id}
                    className="clickable-row"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setDrawer({ kind: 'brigade', id: b.id })}
                  >
                    <td>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>{b.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>Бригадир: {b.leaderName}</div>
                    </td>
                    <td>{b.specialty}</td>
                    <td><code>{b.chipId}</code></td>
                    <td><span className="badge slate">{b.chipFreq}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  const subContracts = state.contracts.filter((c) => !c.archived && c.kind === 'subcontractor_act19');
  const filteredAllContracts = state.contracts.filter((c) => {
    if (c.archived) return false;
    if (activeSubFilter === 'Рамкови договори (Доставчици)') return c.kind === 'supplier_framework';
    if (activeSubFilter === 'Договори Подизпълнители (Акт 19)') return c.kind === 'subcontractor_act19';
    if (activeSubFilter === 'Клиентски анекси (VIP)') return c.kind === 'vip_annex';
    return true;
  });
  const qSub = subSearch.trim().toLowerCase();
  const filteredActs = state.act19List.filter(
    (a) =>
      (siteScopeId === 'all' || a.siteId === siteScopeId) &&
      (!qSub ||
        a.code.toLowerCase().includes(qSub) ||
        a.period.toLowerCase().includes(qSub) ||
        (state.subcontractors.find((s) => s.id === a.subcontractorId)?.name || '')
          .toLowerCase()
          .includes(qSub))
  );
  const filteredSubs = state.subcontractors.filter(
    (s) =>
      !s.archived &&
      (!qSub ||
        s.name.toLowerCase().includes(qSub) ||
        s.eik.toLowerCase().includes(qSub) ||
        s.specialty.toLowerCase().includes(qSub))
  );
  const reworkItems = state.claims.filter(
    (c) =>
      (c.kind === 'brigade_damage' || c.kind === 'unforeseen_smr') &&
      (siteScopeId === 'all' || c.siteId === siteScopeId) &&
      (!qSub || c.code.toLowerCase().includes(qSub) || c.reason.toLowerCase().includes(qSub))
  );
  const totalNetAct19Eur = filteredActs.reduce((s, a) => s + a.netPayableEur, 0);
  const totalRetentionEur = state.subcontractors.reduce((s, x) => s + x.retentionHeldEur, 0);

  if (act19WorkspaceOpen) {
    return <Act19Workspace onBack={() => setAct19WorkspaceOpen(false)} />;
  }
  if (contractWorkspaceOpen) {
    return (
      <ErpOfferContractWorkspace
        initialMode="contract"
        initialContractKind="subcontractor_act19"
        onBack={() => setContractWorkspaceOpen(false)}
      />
    );
  }
  if (subWorkspaceOpen) {
    return <SubcontractorWorkspace onBack={() => setSubWorkspaceOpen(false)} />;
  }
  if (reworkWorkspaceOpen) {
    return <ReworkUnforeseenWorkspace onBack={() => setReworkWorkspaceOpen(false)} />;
  }

  return (
    <div>
      {/* Unified Acumatica Top KPI Strip (matching Заявки / Поръчки / Доставки) */}
      <div className="kpi-grid">
        <div
          className={`kpi-card clickable ${subActiveTab === 'act19' ? 'active' : ''}`}
          onClick={() => setSubActiveTab('act19')}
        >
          <div className="kpi-top">
            <span>Протоколи Акт 19</span>
            <span className="badge blue">{filteredActs.length} бр.</span>
          </div>
          <div className="kpi-val">{fmtScopedEur(totalNetAct19Eur, canSeePrices)}</div>
          <div className="kpi-sub">Нетно за плащане по актувани СМР</div>
        </div>
        <div
          className={`kpi-card clickable ${subActiveTab === 'contracts' ? 'active' : ''}`}
          onClick={() => setSubActiveTab('contracts')}
        >
          <div className="kpi-top">
            <span>Договори по ЗУТ</span>
            <span className="badge slate">Активни</span>
          </div>
          <div className="kpi-val">{filteredAllContracts.length}</div>
          <div className="kpi-sub">Подизпълнители и рамкови</div>
        </div>
        <div
          className={`kpi-card clickable ${subActiveTab === 'subcontractors' ? 'active' : ''}`}
          onClick={() => setSubActiveTab('subcontractors')}
        >
          <div className="kpi-top">
            <span>Подизпълнители</span>
            <span className="badge green">Гаранция</span>
          </div>
          <div className="kpi-val">{filteredSubs.length}</div>
          <div className="kpi-sub">Задържана гаранция: {fmtScopedEur(totalRetentionEur, canSeePrices)}</div>
        </div>
        <div
          className={`kpi-card clickable ${subActiveTab === 'rework' ? 'active' : ''}`}
          onClick={() => setSubActiveTab('rework')}
        >
          <div className="kpi-top">
            <span>Преправки и НСМР</span>
            <span className={`badge ${reworkItems.some((r) => r.status === 'pending') ? 'amber' : 'green'}`}>
              Контрол
            </span>
          </div>
          <div className="kpi-val">{reworkItems.length}</div>
          <div className="kpi-sub">Удръжки и непредвидени СМР</div>
        </div>
      </div>

      {/* Unified Panel with Top Acumatica Tabs */}
      <div className="panel">
        <div className="erp-doc-tabs" role="tablist" style={{ border: 0, borderBottom: '1.5px solid #cbd5e1', borderRadius: 0 }}>
          <button
            type="button"
            className={`erp-doc-tab ${subActiveTab === 'act19' ? 'active' : ''}`}
            onClick={() => setSubActiveTab('act19')}
          >
            Протоколи Акт 19 ({filteredActs.length})
          </button>
          <button
            type="button"
            className={`erp-doc-tab ${subActiveTab === 'contracts' ? 'active' : ''}`}
            onClick={() => setSubActiveTab('contracts')}
          >
            Договори по ЗУТ ({filteredAllContracts.length})
          </button>
          <button
            type="button"
            className={`erp-doc-tab ${subActiveTab === 'subcontractors' ? 'active' : ''}`}
            onClick={() => setSubActiveTab('subcontractors')}
          >
            Подизпълнители ({filteredSubs.length})
          </button>
          <button
            type="button"
            className={`erp-doc-tab ${subActiveTab === 'rework' ? 'active' : ''}`}
            onClick={() => setSubActiveTab('rework')}
          >
            Преправки и НСМР ({reworkItems.length})
          </button>
        </div>

        <div className="panel-head" style={{ background: '#ffffff' }}>
          <input
            className="input"
            style={{ width: 250 }}
            placeholder="Търси Акт 19, договор, подизпълнител..."
            value={subSearch}
            onChange={(e) => setSubSearch(e.target.value)}
          />
          <div className="toolbar" style={{ marginBottom: 0 }}>
            {can('create_subcontractor', 8) && (
              <button type="button" className="btn btn-sm" onClick={() => setSubWorkspaceOpen(true)}>
                + Нов подизпълнител
              </button>
            )}
            {can('create_contract', 8) && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setContractWorkspaceOpen(true)}
              >
                + Нов договор Акт 19
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setReworkWorkspaceOpen(true)}
            >
              + Преправка / НСМР
            </button>
            {can('create_act19', 8) && subContracts.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setAct19WorkspaceOpen(true)}
              >
                + Нов Акт 19
              </button>
            )}
          </div>
        </div>

        {subActiveTab === 'act19' && (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Подизпълнител / Период</th>
                  <th>Акт 19 Код</th>
                  <th>Брутно → Нетно</th>
                  <th>Гаранция</th>
                  <th>Статус / Действие</th>
                </tr>
              </thead>
              <tbody>
                {filteredActs.map((a) => {
                  const sub = state.subcontractors.find((s) => s.id === a.subcontractorId);
                  return (
                    <tr
                      key={a.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'act19', id: a.id })}
                    >
                      <td>
                        <div style={{ fontWeight: 700, color: '#0f294a' }}>
                          {sub?.name || a.subcontractorId}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          Период: {a.period}
                          {a.items && a.items.length > 0 ? ` · ${a.items.length} поз.` : ''}
                          {a.backchargesDeductedEur ? ` · Прихващания: €${a.backchargesDeductedEur}` : ''}
                          {a.status === 'paid' && a.bankBatchRef ? ` · Платен: ${a.bankBatchRef}` : ''}
                        </div>
                        {sub?.eik && (
                          <div style={{ marginTop: 3 }} onClick={(e) => e.stopPropagation()}>
                            <EikValidityBadge eik={sub.eik} vatNumber={sub.vatNumber} />
                          </div>
                        )}
                      </td>
                      <td style={{ fontFamily: 'monospace', fontWeight: 700, color: '#3b6ea5' }}>
                        {a.code}
                      </td>
                      <td>
                        {fmtScopedEur(a.grossAmountEur, canSeePrices)} →{' '}
                        <strong style={{ color: '#15803d' }}>
                          {fmtScopedEur(a.netPayableEur, canSeePrices)}
                        </strong>
                      </td>
                      <td>{fmtScopedEur(a.retentionAmountEur, canSeePrices)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <span className={`badge ${a.status === 'approved' ? 'green' : a.exceedsContractLimit ? 'red' : 'amber'}`}>
                            {a.exceedsContractLimit ? 'Над лимит' : fmtStatusBg(a.status)}
                          </span>
                          <span className={`badge ${a.zudReady ? 'green' : 'red'}`}>
                            {a.zudReady ? 'ЗУТ Изряден' : 'Липсва ЗУТ'}
                          </span>
                          {a.status !== 'approved' && a.status !== 'paid' && !a.exceedsContractLimit && can('approve_act19', 8) && (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() =>
                                runMutation(
                                  (eng, ctx) => eng.approveAct19(ctx, a.id),
                                  `Акт 19 ${a.code} е одобрен.`
                                )
                              }
                            >
                              Одобри
                            </button>
                          )}
                          {(a.status === 'approved' || a.status === 'paid') &&
                            can('approve_act19', 8) &&
                            a.retentionAmountEur - (a.retentionReleasedEur || 0) > 0.009 && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                title="Освобождаване на оставащата гаранционна удръжка"
                                onClick={() => {
                                  const left =
                                    Math.round((a.retentionAmountEur - (a.retentionReleasedEur || 0)) * 100) / 100;
                                  if (
                                    typeof window !== 'undefined' &&
                                    !window.confirm(`Освобождаване на гаранция €${left} по ${a.code}?`)
                                  ) {
                                    return;
                                  }
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.releaseSubcontractorRetention(ctx, {
                                        act19Id: a.id,
                                        amountEur: left,
                                        referenceDoc: a.code,
                                        reason: `Освобождаване на гаранционна удръжка по ${a.code}`,
                                      }),
                                    `Освободена гаранция €${left} по ${a.code}.`
                                  );
                                }}
                              >
                                Освободи гаранция
                              </button>
                            )}
                          {(a.retentionReleasedEur || 0) > 0 && (
                            <span className="badge green">
                              Освободена: {fmtScopedEur(a.retentionReleasedEur || 0, canSeePrices)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {subActiveTab === 'contracts' && (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Партньор и предмет</th>
                  <th>Код / Вид</th>
                  <th>Стойност (€)</th>
                  <th>Аванс / Гаранция</th>
                  <th>ЗУТ Актове / Скан</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {filteredAllContracts.map((c) => (
                  <tr
                    key={c.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'contract', id: c.id })}
                  >
                    <td>
                      <div style={{ fontWeight: 700, color: '#0f294a' }}>{c.partnerName}</div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>{c.title}</div>
                    </td>
                    <td>
                      <div style={{ fontFamily: 'monospace', fontWeight: 700, color: '#3b6ea5' }}>
                        {c.code}
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{fmtStatusBg(c.kind)}</div>
                    </td>
                    <td style={{ fontWeight: 700 }}>{fmtScopedEur(c.totalValueEur, canSeePrices)}</td>
                    <td>
                      {fmtScopedEur(c.advancePaidEur, canSeePrices)} / {c.retentionPct}%
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        <span className="badge slate">
                          {[
                            c.zudActs.act7 ? 'Акт 7' : null,
                            c.zudActs.act12 ? 'Акт 12' : null,
                            c.zudActs.act14 ? 'Акт 14' : null,
                            c.zudActs.act15 ? 'Акт 15' : null,
                          ]
                            .filter(Boolean)
                            .join(', ') || 'Без актове'}
                        </span>
                        {c.signedScanName && <span className="badge green">Скан PDF</span>}
                      </div>
                    </td>
                    <td>
                      <span className="badge green">{fmtStatusBg(c.status)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {subActiveTab === 'subcontractors' && (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Фирма / ЕИК</th>
                  <th>Специалност</th>
                  <th>Контакт и телефон</th>
                  <th>Актувано (€)</th>
                  <th>Задържана гаранция</th>
                </tr>
              </thead>
              <tbody>
                {filteredSubs.map((sub) => (
                  <tr
                    key={sub.id}
                    className="clickable-row"
                    onClick={() => setDrawer({ kind: 'subcontractor', id: sub.id })}
                  >
                    <td>
                      <div style={{ fontWeight: 700, color: '#0f294a' }}>{sub.name}</div>
                      <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b' }}>
                        ЕИК {sub.eik}
                      </div>
                    </td>
                    <td>{sub.specialty}</td>
                    <td>{sub.contactPerson} · {sub.phone}</td>
                    <td style={{ fontWeight: 700, color: '#15803d' }}>
                      {fmtScopedEur(sub.totalActedEur, canSeePrices)}
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      {fmtScopedEur(sub.retentionHeldEur, canSeePrices)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {subActiveTab === 'rework' && (
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Протокол / Вид</th>
                  <th>Обект</th>
                  <th>Подизпълнител / Бригада</th>
                  <th>Основание</th>
                  <th>Стойност (€)</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {reworkItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
                      Няма регистрирани преправки или непредвидени СМР.
                    </td>
                  </tr>
                ) : (
                  reworkItems.map((c) => {
                    const site = state.sites.find((s) => s.id === c.siteId);
                    const sub = state.subcontractors.find((s) => s.id === c.subcontractorId);
                    const brig = state.brigades.find((b) => b.id === c.brigadeId);
                    return (
                      <tr
                        key={c.id}
                        className="clickable-row"
                        onClick={() => setDrawer({ kind: 'claim', id: c.id })}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{c.code}</div>
                          <span className={`badge ${c.kind === 'brigade_damage' ? 'red' : 'amber'}`}>
                            {fmtStatusBg(c.kind)}
                          </span>
                        </td>
                        <td>{site?.name || c.siteId}</td>
                        <td>{sub?.name || brig?.name || '-'}</td>
                        <td>{c.reason}</td>
                        <td style={{ fontWeight: 700, color: '#dc2626' }}>
                          {fmtScopedEur(c.amountEur, canSeePrices)}
                        </td>
                        <td>
                          <span className={`badge ${c.status === 'approved' ? 'green' : 'amber'}`}>
                            {fmtStatusBg(c.status)}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

let pendingAdminSettingsTab: 'company' | 'taxes' | 'thresholds' | 'numbering' | 'integrations' | null =
  null;

export function AdminAnalyticsScheduleView({
  mode,
  subTab,
}: {
  mode: 'admin' | 'analytics' | 'schedule';
  subTab: string;
}) {
  const { state, actorCtx, selectedSiteId, can, canSeePrices, effectiveRole, lockedSiteId, busy, runMutation, showToast, setDrawer, navigateByTarget } = useErp();
  const isOwnerUser = isErpOwnerActor(actorCtx);
  const siteScopeId = lockedSiteId || (selectedSiteId === 'WH-CS' ? 'all' : selectedSiteId);

  const [siteWorkspaceOpen, setSiteWorkspaceOpen] = useState(false);
  const [schedModalOpen, setSchedModalOpen] = useState(false);
  const [schedExcelModalOpen, setSchedExcelModalOpen] = useState(false);
  const [schedExcelText, setSchedExcelText] = useState('');
  const [auditRoleFilter, setAuditRoleFilter] = useState<string>('all');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('');
  const [alarmResolveNotes, setAlarmResolveNotes] = useState<Record<string, string>>({});

  // Field OKD Checklist Inspection Workspace (20-point mobile/tablet workspace)
  const [okdModalOpen, setOkdModalOpen] = useState(false);
  const [okdSiteId, setOkdSiteId] = useState(defaultSiteIdForScope(selectedSiteId, state.sites));
  const [okdNewItem, setOkdNewItem] = useState('');
  const [okdNewSection, setOkdNewSection] = useState(
    OKD_20_POINT_CHECKLIST_SECTIONS[0]?.sectionTitle || '1. Складиране и съхранение (5 точки)'
  );
  const [okdChecklist, setOkdChecklist] = useState<ErpInspectionItem[]>(() => {
    const initSite = defaultSiteIdForScope(selectedSiteId, state.sites);
    const contacts = resolveSiteResponsibleContacts(state, initSite);
    return buildInitialOkd20PointChecklist({
      responsibleName: contacts.technicalManager.name,
      responsibleUserId: contacts.technicalManager.userId,
      responsiblePhone: contacts.technicalManager.phone,
    });
  });

  // „Аларми и отклонения“ (adm_limits) states
  const [alarmKpiBucket, setAlarmKpiBucket] = useState<'all' | 'critical' | 'warning' | 'overdue_held' | 'resolved'>('all');
  const [alarmCategoryFilter, setAlarmCategoryFilter] = useState<string>('all');
  const [alarmSiteFilter, setAlarmSiteFilter] = useState<string>('all');
  const [alarmStatusFilter, setAlarmStatusFilter] = useState<'active' | 'resolved' | 'all'>('active');
  const [alarmShowInfo, setAlarmShowInfo] = useState<boolean>(false);
  const [alarmSearch, setAlarmSearch] = useState<string>('');
  const [resolvingAlarmId, setResolvingAlarmId] = useState<string | null>(null);

  // „Ревизии на обекти“ (adm_inspections) & „Инвентаризации“ (adm_abc) states
  const [abcSubTab, setAbcSubTab] = useState<'machines' | 'abc'>('machines');
  const [inspSubTab, setInspSubTab] = useState<
    'registry' | 'prescriptions' | 'analytics' | 'machines_inventory'
  >('registry');
  const [inspSiteFilter, setInspSiteFilter] = useState<string>('all');
  const [inspStatusFilter, setInspStatusFilter] = useState<string>('all');
  const [inspSearch, setInspSearch] = useState<string>('');
  const [prescStatusFilter, setPrescStatusFilter] = useState<string>('open_all');
  const [prescSeverityFilter, setPrescSeverityFilter] = useState<string>('all');
  const [prescSiteFilter, setPrescSiteFilter] = useState<string>('all');
  const [resolvingPrescKey, setResolvingPrescKey] = useState<string | null>(null);
  const [prescResolveNotes, setPrescResolveNotes] = useState<Record<string, string>>({});
  const [prescResolvePhotos, setPrescResolvePhotos] = useState<
    Record<string, { name: string; dataUrl: string }>
  >({});

  // Blind ABC Cycle Inventory Modal (10.4)
  const [abcModalOpen, setAbcModalOpen] = useState(false);
  const [abcWarehouseId, setAbcWarehouseId] = useState('WH-CS');
  const [abcClass, setAbcClass] = useState<'A' | 'B' | 'C'>('A');
  const [abcCounts, setAbcCounts] = useState<Record<string, string>>({});
  const [abcSubmittedResult, setAbcSubmittedResult] = useState<{
    scorePct: number;
    rows: Array<{ label: string; unit: string; expectedQty: number; countedQty: number; delta: number; passed: boolean }>;
  } | null>(null);

  // New site form (Test 1)
  // Schedule stage modal state

  // Schedule edit
  const [schedStageId, setSchedStageId] = useState(state.scheduleStages[0]?.id || '');
  const [schedDate, setSchedDate] = useState('2026-11-26');
  const [schedUnlock, setSchedUnlock] = useState('90');

  // Import target (3-стъпков помощник: Материали, Доставчици, КСС Лимити, Обекти и салда, Линеен график)
  const [impTarget, setImpTarget] = useState<BulkImportTarget>('materials');
  const [impResult, setImpResult] = useState<string>('');
  const [impResultTone, setImpResultTone] = useState<'green' | 'amber'>('green');
  const [openingWhName, setOpeningWhName] = useState<string>('Централен склад Църна маца');
  const [openingFileName, setOpeningFileName] = useState<string>('');
  const [openingParsed, setOpeningParsed] = useState<OpeningStockParseResult | null>(null);
  const [openingProgress, setOpeningProgress] = useState<{ done: number; total: number } | null>(null);
  const [openingResult, setOpeningResult] = useState<string>('');
  const [schedControlDate, setSchedControlDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [scheduleTab, setScheduleTab] = useState<'gantt' | 'radar'>('gantt');
  const [schedImportStages, setSchedImportStages] = useState<ScheduleImportRowInput[]>([]);
  const [schedImportFileName, setSchedImportFileName] = useState<string>('');
  const [bulkMppStages, setBulkMppStages] = useState<{
    fileName: string;
    stages: ScheduleImportRowInput[];
  } | null>(null);

  // Admin Configuration Center states (5-табов Админ център за Настройки + Потребители)
  const [admCfgTab] = useState<'limits' | 'rbac' | 'modules'>('limits');
  const [settingsSubTab, setSettingsSubTab] = useState<
    'company' | 'taxes' | 'thresholds' | 'numbering' | 'integrations'
  >(() => {
    const queued = pendingAdminSettingsTab;
    pendingAdminSettingsTab = null;
    return queued || 'company';
  });
  const [approvalNotes, setApprovalNotes] = useState<Record<string, string>>({});
  const [confirmingCardKey, setConfirmingCardKey] = useState<string | null>(null);
  const [warnPct, setWarnPct] = useState(String(state.settings.kssWarnThresholdPct || 85));
  const [blockPct, setBlockPct] = useState(String(state.settings.kssBlockThresholdPct || 100));
  const [cashLim, setCashLim] = useState(String(state.settings.cashPurchaseLimitEur ?? 1000));
  const [dmaSinglePct, setDmaSinglePct] = useState(String(state.settings.dmaSingleRepairMaxPct ?? 40));
  const [dmaTotalPct, setDmaTotalPct] = useState(String(state.settings.dmaTotalRepairMaxPct ?? 70));
  const [tolEur, setTolEur] = useState(String(state.settings.threeWayToleranceEur ?? 1));
  const [radarDays, setRadarDays] = useState(String(state.settings.radarHorizonDays ?? 14));

  // Tab 1: Company Profile state
  const [companyForm, setCompanyForm] = useState<ErpCompanyProfile>(() => ({
    ...DEFAULT_COMPANY_PROFILE,
    ...(state.settings.companyProfile || {}),
  }));

  // Tab 2: Taxes, VAT & Import state
  const [taxRegimesDraft, setTaxRegimesDraft] = useState<ErpTaxRegimeConfig[]>(() =>
    (state.settings.taxRegimes && state.settings.taxRegimes.length > 0
      ? state.settings.taxRegimes
      : DEFAULT_TAX_REGIMES
    ).map((r) => ({ ...r }))
  );
  const [defaultPayTermsDays, setDefaultPayTermsDays] = useState(
    String(state.settings.defaultPaymentTermsDays ?? 30)
  );
  const [defaultInvPriceMode, setDefaultInvPriceMode] = useState<InvoicePriceMode>(
    state.settings.defaultInvoicePriceMode || 'excl_vat'
  );
  const [csvDelimiter, setCsvDelimiter] = useState<';' | ','>(
    state.settings.accountingCsvDelimiter || ';'
  );
  const [addRegimeOpen, setAddRegimeOpen] = useState(false);
  const [newRegimeDraft, setNewRegimeDraft] = useState<{
    label: string;
    shortLabel: string;
    accountingCode: string;
    vatRatePct: string;
    customsVatPct: string;
    customsDutyPct: string;
  }>({
    label: '',
    shortLabel: '',
    accountingCode: '',
    vatRatePct: '20',
    customsVatPct: '0',
    customsDutyPct: '0',
  });

  // Tab 4: Numbering & Business Rules state
  const [numPrefixesDraft, setNumPrefixesDraft] = useState<ErpNumberingPrefixes>(() => ({
    ...DEFAULT_NUMBERING_PREFIXES,
    ...(state.settings.numberingPrefixes || {}),
  }));
  const [offerReqThreshold, setOfferReqThreshold] = useState(
    String(state.settings.orderOfferRequiredThresholdEur ?? 1000)
  );
  const [reqPhysOriginal, setReqPhysOriginal] = useState<boolean>(
    state.settings.requirePhysicalOriginalBeforeBankPay !== false
  );
  const [autoHoldClaim, setAutoHoldClaim] = useState<boolean>(
    state.settings.autoHoldPaymentOnActiveClaim !== false
  );

  // adm_roles: + Нов потребител модал
  const [newUserModalOpen, setNewUserModalOpen] = useState(false);
  const [newUserDraft, setNewUserDraft] = useState<{
    name: string;
    email: string;
    phone: string;
    role: RoleId;
    jobTitle: string;
    department: string;
    primarySiteId: string;
    chipId: string;
  }>({
    name: '',
    email: '',
    phone: '+359 888 ',
    role: 'site_manager',
    jobTitle: 'Технически ръководител обект',
    department: 'Строителство и ПТО',
    primarySiteId: 'SITE-AVIGEA',
    chipId: 'NFC-1356-0099',
  });

  const [bulkParsedDoc, setBulkParsedDoc] = useState<UniversalParsedDocument | null>(null);

  const bulkActiveSheet = bulkParsedDoc
    ? bulkParsedDoc.sheets[bulkParsedDoc.activeSheetIndex] || bulkParsedDoc.previewTable
    : null;

  const bulkLiveAnalysis = useMemo(() => {
    if (bulkMppStages) {
      const fallbackSiteId = defaultSiteIdForScope(selectedSiteId, state.sites);
      return {
        target: 'schedule' as BulkImportTarget,
        resolvedSiteId: fallbackSiteId,
        materials: [],
        suppliers: [],
        kssRows: [],
        siteBalances: [],
        scheduleRows: bulkMppStages.stages,
        previewHeaders: ['WBS', 'Етап', 'Ниво', 'Начало', 'Край', 'Прогноза'],
        previewRows: bulkMppStages.stages.slice(0, 20).map((st) => [
          st.wbsCode || st.code || '—',
          st.name,
          st.levelCode || '—',
          st.plannedStart,
          st.plannedEnd,
          st.forecastEnd || st.plannedEnd,
        ]),
        validCount: bulkMppStages.stages.length,
        skippedCount: 0,
        skipReasonSummary: undefined,
      };
    }
    if (!bulkParsedDoc || !bulkActiveSheet) return null;
    return analyzeBulkImportRows(
      impTarget,
      (bulkActiveSheet.rawObjects || []) as Array<Record<string, unknown>>,
      {
        sites: state.sites,
        warehouses: state.warehouses,
        defaultSiteId: defaultSiteIdForScope(selectedSiteId, state.sites),
        fileName: bulkParsedDoc.fileName,
        sheetTitle: bulkActiveSheet.title,
      }
    );
  }, [
    bulkParsedDoc,
    bulkActiveSheet,
    bulkMppStages,
    impTarget,
    selectedSiteId,
    state.sites,
    state.warehouses,
  ]);

  const handleOpeningStockFile = async (file: File | undefined) => {
    if (!file) return;
    setOpeningResult('');
    setOpeningProgress(null);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const firstSheet = wb.SheetNames[0];
      if (!firstSheet) {
        showToast('Файлът не съдържа таблици.', 'err');
        return;
      }
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { header: 1, defval: '' }) as unknown[][];
      const parsed = parseOpeningStockRows(rows);
      setOpeningFileName(file.name);
      setOpeningParsed(parsed);
      if (parsed.items.length === 0) {
        showToast('Не са открити артикули с положително количество във файла.', 'warn');
      } else {
        showToast(
          `Разчетени са ${parsed.items.length} артикула (${parsed.numberedCount} с баркод) от ${file.name}.`,
          'ok'
        );
      }
    } catch {
      showToast('Неуспешно четене на Excel файла за начална наличност.', 'err');
    }
  };

  const confirmOpeningStockImport = async () => {
    if (!openingParsed || openingParsed.items.length === 0) {
      showToast('Първо качете Excel справката за наличност.', 'warn');
      return;
    }
    setOpeningProgress({ done: 0, total: openingParsed.items.length });
    const res = await runMutation((eng, ctx) =>
      eng.importOpeningStock(
        ctx,
        {
          warehouseId: 'WH-CS',
          renameWarehouseTo: openingWhName.trim() || 'Централен склад Църна маца',
          items: openingParsed.items,
          sourceFileName: openingFileName,
        },
        (done, total) => setOpeningProgress({ done, total })
      )
    );
    setOpeningProgress(null);
    if (res) {
      const msg = `${res.warehouseName}: заредени ${res.stockedItems} артикула (${res.createdMaterials} нови, ${res.matchedMaterials} съществуващи), нулирани ${res.zeroedBalances} стари позиции, общо к-во ${res.totalQty.toLocaleString('bg-BG')}.`;
      setOpeningResult(msg);
      showToast('Началната наличност в Централния склад е заредена успешно.', 'ok');
    }
  };

  const confirmBulkImport = async () => {
    if (bulkMppStages) {
      const targetSiteId = defaultSiteIdForScope(selectedSiteId, state.sites);
      if (bulkMppStages.stages.length === 0) {
        showToast('Файлът с график не съдържа разпознати задачи с начална и крайна дата.', 'warn');
        return;
      }
      const r = await runMutation(
        (eng, ctx) =>
          eng.importLinearSchedule(ctx, {
            siteId: targetSiteId,
            stages: bulkMppStages.stages,
            sourceFileName: bulkMppStages.fileName,
            controlDateIso: schedControlDate,
          }),
        `Импортиран е Линеен график от ${bulkMppStages.fileName} (${bulkMppStages.stages.length} етапа).`
      );
      if (r) {
        setImpResultTone('green');
        setImpResult(
          `График (${bulkMppStages.fileName}): ${r.importedStages.length} етапа · Отключени: ${r.unlockedStagesCount}, Заключени: ${r.lockedStagesCount}`
        );
      }
      return;
    }

    if (!bulkParsedDoc || !bulkActiveSheet || !bulkLiveAnalysis) {
      showToast('Първо качете Excel / CSV файл в Стъпка 2.', 'warn');
      return;
    }

    if (bulkLiveAnalysis.validCount === 0) {
      const reason =
        bulkLiveAnalysis.skipReasonSummary ||
        'Колоните на избрания лист не съвпадат с избрания тип данни.';
      setImpResultTone('amber');
      setImpResult(`Импортирани: 0 · Пропуснати: ${bulkLiveAnalysis.skippedCount} (${reason})`);
      showToast(
        `Няма валидни редове за импорт (${reason}). Проверете избрания Лист или Стъпка 1.`,
        'warn'
      );
      return;
    }

    const effectiveSiteId =
      bulkLiveAnalysis.resolvedSiteId || defaultSiteIdForScope(selectedSiteId, state.sites);

    if (impTarget === 'kss') {
      const r = await runMutation(
        (eng, ctx) =>
          eng.importRawKssWithMapping(ctx, {
            siteId: effectiveSiteId,
            rows: bulkLiveAnalysis.kssRows,
            sourceFileName: bulkParsedDoc.fileName,
            controlDateIso: schedControlDate,
          })
      );
      if (r) {
        if (r.importedCount === 0) {
          setImpResultTone('amber');
          setImpResult(`Не бяха записани КСС позиции от ${bulkActiveSheet.title || bulkParsedDoc.fileName}.`);
          showToast('Не бяха записани КСС позиции — проверете колоните Количество и Наименование.', 'warn');
        } else {
          setImpResultTone('green');
          setImpResult(
            `КСС ${r.revision.label} (${bulkActiveSheet.title || 'Лист 1'}): ${r.mappedCount} свързани, ${r.serviceSmrCount} СМР услуги, ${r.unmappedCount} за свързване · Бюджет €${r.report.totalBudgetEur.toLocaleString('bg-BG')}`
          );
          showToast(
            `Импортирани са ${r.importedCount} КСС позиции (${r.mappedCount} свързани към каталога).`,
            'ok'
          );
        }
      }
      return;
    }

    const parsedRows = (bulkActiveSheet.rawObjects || []) as Array<Record<string, string | number>>;
    const r = await runMutation((eng, ctx) =>
      eng.importBulkData(ctx, {
        target: impTarget,
        siteId: effectiveSiteId,
        rows: parsedRows,
        sourceFileName: bulkParsedDoc.fileName,
        sheetTitle: bulkActiveSheet.title,
        controlDateIso: schedControlDate,
      })
    );
    if (r) {
      if (r.importedCount === 0) {
        const why =
          bulkLiveAnalysis.skipReasonSummary ||
          'липсват задължителните колони за избрания тип номенклатура';
        setImpResultTone('amber');
        setImpResult(
          `Импортирани: 0, пропуснати: ${r.skippedCount} (${bulkActiveSheet.title || bulkParsedDoc.fileName} — ${why})`
        );
        showToast(
          `0 записа импортирани (${r.skippedCount} пропуснати: ${why}). Сменете Листа или типа данни в Стъпка 1.`,
          'warn'
        );
      } else {
        setImpResultTone('green');
        setImpResult(
          `Успешно импортирани: ${r.importedCount} записа, пропуснати: ${r.skippedCount} (${bulkActiveSheet.title || bulkParsedDoc.fileName})`
        );
        showToast(
          `Успешно са импортирани ${r.importedCount} записа от „${bulkActiveSheet.title || bulkParsedDoc.fileName}“.`,
          'ok'
        );
      }
    }
  };

  const handleBulkUniversalFile = async (file: File | undefined) => {
    if (!file) return;
    setImpResult('');
    const ext = file.name.toLowerCase();
    const targetSiteId = defaultSiteIdForScope(selectedSiteId, state.sites);
    const targetSite = state.sites.find((s) => s.id === targetSiteId);

    if (ext.endsWith('.mpp') || ext.endsWith('.xml')) {
      try {
        const parsedMpp = await parseScheduleFile(file);
        const stageRows = convertParsedMppToScheduleInputs(parsedMpp, targetSite?.levels || []);
        setImpTarget('schedule');
        setBulkParsedDoc(null);
        setBulkMppStages({ fileName: file.name, stages: stageRows });
        showToast(
          `Файлът ${file.name} е разчетен (${stageRows.length} етапа). Потвърдете импорта в Стъпка 3.`,
          'ok'
        );
      } catch {
        showToast('Неуспешно четене на MS Project (.mpp / .xml) файла.', 'err');
      }
      return;
    }

    try {
      setBulkMppStages(null);
      const doc = await readUniversalBusinessDocument(file, {
        catalogContext: {
          materials: state.materials,
          kssMappingRules: state.kssMappingRules,
          suppliers: state.suppliers,
          sites: state.sites,
        },
      });
      let bestSheetIdx = 0;
      if (doc.sheets.length > 1) {
        const pat =
          impTarget === 'kss'
            ? /сурово|ксс|лимит|demo|таб\s*3|live/i
            : impTarget === 'materials'
              ? /номенклатур|материал|каталог|артикул/i
              : impTarget === 'suppliers'
                ? /доставчиц|контрагент/i
                : impTarget === 'sites'
                  ? /обект|салд|наличност/i
                  : /график|етап/i;
        const foundIdx = doc.sheets.findIndex((sh) => pat.test(sh.name));
        if (foundIdx >= 0) bestSheetIdx = foundIdx;
      }
      const activeDoc =
        bestSheetIdx > 0
          ? selectSheetFromParsedDoc(doc, bestSheetIdx, {
              materials: state.materials,
              kssMappingRules: state.kssMappingRules,
              suppliers: state.suppliers,
              sites: state.sites,
            })
          : doc;
      const firstSheet = activeDoc.sheets[activeDoc.activeSheetIndex] || activeDoc.previewTable;
      const inferred = inferBulkTargetFromSheetName(
        firstSheet?.title || activeDoc.fileName,
        firstSheet?.headers || []
      );
      if (inferred && doc.sheets.length === 1) {
        setImpTarget(inferred);
      }
      setBulkParsedDoc(activeDoc);
      showToast(
        doc.sheets.length > 1
          ? `Файлът ${file.name} има ${doc.sheets.length} листа. Изберете лист и потвърдете в Стъпка 3.`
          : `Файлът ${file.name} е зареден за преглед. Потвърдете импорта в Стъпка 3.`,
        'ok'
      );
    } catch {
      showToast('Неуспешно четене на файла за импорт.', 'err');
    }
  };

  if (mode === 'analytics') {
    const activeSites = state.sites.filter(
      (s) => !s.archived && (siteScopeId === 'all' || s.id === siteScopeId)
    );
    const totalSavedEur = state.kssLimits.reduce(
      (s, k) => s + Math.max(0, k.limitQty * k.plannedPriceEur - k.actualCostEur),
      0
    );

    const roi = computeRoiBreakdown(state);
    const scopedRoiRows = roi.rows.filter(
      (r) => siteScopeId === 'all' || !r.siteId || r.siteId === siteScopeId
    );
    const realSavedRows = scopedRoiRows.filter((r) => r.bucket === 'real_saved');
    const preventedRiskRows = scopedRoiRows.filter((r) => r.bucket === 'prevented_risk');
    const scopedRealSavedEur = realSavedRows.reduce((s, r) => s + r.amountEur, 0);
    const scopedPreventedRiskEur = preventedRiskRows.reduce((s, r) => s + r.amountEur, 0);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <section className="kpi-grid">
          <div
            className="kpi-card clickable"
            onClick={() => state.kssLimits[0] && setDrawer({ kind: 'kss', id: state.kssLimits[0].id })}
          >
            <div className="kpi-top"><span>Икономически ефект (КСС резерв)</span></div>
            <div className="kpi-val" style={{ color: 'var(--erp-green)' }}>{fmtScopedEur(totalSavedEur, canSeePrices)}</div>
            <div className="kpi-sub">превенция на преразходи · картон</div>
          </div>
          <div className="kpi-card clickable" onClick={() => navigateByTarget('adm_audit')}>
            <div className="kpi-top"><span>Оперативна активност (Одитен журнал)</span></div>
            <div className="kpi-val">{state.auditLogs.length}</div>
            <div className="kpi-sub">регистрирани транзакции · преглед</div>
          </div>
          <div
            className="kpi-card clickable"
            onClick={() => state.inspections[0] && setDrawer({ kind: 'inspection', id: state.inspections[0].id })}
          >
            <div className="kpi-top"><span>Теренни ОКД проверки</span></div>
            <div className="kpi-val">{state.inspections.length}</div>
            <div className="kpi-sub">среден резултат 95% · картон</div>
          </div>
          <div
            className="kpi-card clickable"
            onClick={() => state.claims[0] && setDrawer({ kind: 'claim', id: state.claims[0].id })}
          >
            <div className="kpi-top"><span>Предотвратени щети (Рекламации)</span></div>
            <div className="kpi-val">
              {fmtScopedEur(state.claims.reduce((s, c) => s + c.amountEur, 0), canSeePrices)}
            </div>
            <div className="kpi-sub">{state.claims.length} протокола · картон</div>
          </div>
        </section>

        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">360° Себестойност и Рентабилност по обекти</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                exportRowsToXlsx(
                  'arteks_analytics.xlsx',
                  'Анализ',
                  activeSites.map((s) => {
                    const a = computeSiteAnalytics(state, s.id);
                    return {
                      Код: s.code,
                      Обект: s.name,
                      Материали_EUR: a.materialsCostEur,
                      Акт19_EUR: a.actedNetEur,
                      Сервиз_ДМА_EUR: a.dmaServiceCostEur,
                      КСС_Усвояване_Процент: a.kssUtilizationPct,
                    };
                  })
                )
              }
            >
              Експорт Excel
            </button>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Обект</th>
                  <th>КСС План (€)</th>
                  <th>Материали (€)</th>
                  <th>Акт 19 (€)</th>
                  <th>Сервиз ДМА (€)</th>
                  <th>Задърж. Рекламации (€)</th>
                </tr>
              </thead>
              <tbody>
                {activeSites.map((s) => {
                  const a = computeSiteAnalytics(state, s.id);
                  return (
                    <tr
                      key={s.id}
                      className="clickable-row"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setDrawer({ kind: 'site', id: s.id })}
                    >
                      <td>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>{s.name}</div>
                        <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>{s.code}</div>
                      </td>
                      <td>{fmtScopedEur(a.kssPlannedEur, canSeePrices)}</td>
                      <td>{fmtScopedEur(a.materialsCostEur, canSeePrices)}</td>
                      <td>{fmtScopedEur(a.actedNetEur, canSeePrices)}</td>
                      <td>{fmtScopedEur(a.dmaServiceCostEur, canSeePrices)}</td>
                      <td>{fmtScopedEur(a.claimsHeldEur, canSeePrices)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="panel-body">
            <BudgetBarsChart sites={activeSites} />
          </div>
        </div>

        {/* KPI Scorecard (11.5) */}
        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">Оценка на ефективността (KPI) · Подизпълнители и Обектова дисциплина</span>
            <span className="badge blue">Изчисление в реално време</span>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Подизпълнител</th>
                  <th>Специалност</th>
                  <th>Вложени материали (€)</th>
                  <th>Актувано по Акт 19 (€)</th>
                  <th>Гаранционна удръжка (€)</th>
                </tr>
              </thead>
              <tbody>
                {state.subcontractors.filter((x) => !x.archived).map((sub) => (
                  <tr
                    key={sub.id}
                    className="clickable-row"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setDrawer({ kind: 'subcontractor', id: sub.id })}
                  >
                    <td><strong>{sub.name}</strong></td>
                    <td>{sub.specialty}</td>
                    <td>{fmtScopedEur(sub.materialsIssuedEur, canSeePrices)}</td>
                    <td><strong>{fmtScopedEur(sub.totalActedEur, canSeePrices)}</strong></td>
                    <td>{fmtScopedEur(sub.retentionHeldEur, canSeePrices)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Two-Column ROI Panel (11.4): Real Saved EUR vs Prevented Risk EUR */}
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <span className="panel-title">2-Колонен Финансов ROI Анализ</span>
              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                Строго разделение между реално спестени парични средства и предотвратен риск от спиране
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span className="badge green">Реално спестени: {fmtScopedEur(scopedRealSavedEur, canSeePrices)}</span>
              <span className="badge amber">Предотвратен риск: {fmtScopedEur(scopedPreventedRiskEur, canSeePrices)}</span>
            </div>
          </div>
          <div className="panel-body">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
              <div style={{ border: '1px solid #a7f3d0', borderRadius: 10, padding: 12, background: '#ecfdf5' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong style={{ color: '#065f46', fontSize: 13 }}>Колона 1: Реално спестени (€ Паричен поток)</strong>
                  <strong style={{ color: '#065f46', fontSize: 14 }}>{fmtScopedEur(scopedRealSavedEur, canSeePrices)}</strong>
                </div>
                {realSavedRows.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>Няма записи за избрания обект.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {realSavedRows.map((r) => (
                      <div key={r.id} style={{ background: '#ffffff', padding: '7px 10px', borderRadius: 6, border: '1px solid #d1fae5', display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                        <div>
                          <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{r.category} · <code>{r.docRef}</code></div>
                          <div style={{ color: 'var(--erp-muted)', fontSize: 11.5 }}>{r.formulaNote}</div>
                        </div>
                        <strong style={{ color: '#059669', whiteSpace: 'nowrap' }}>{fmtScopedEur(r.amountEur, canSeePrices)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ border: '1px solid #fde68a', borderRadius: 10, padding: 12, background: '#fffbeb' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong style={{ color: '#92400e', fontSize: 13 }}>Колона 2: Предотвратен финансов риск (€ Задържан риск)</strong>
                  <strong style={{ color: '#92400e', fontSize: 14 }}>{fmtScopedEur(scopedPreventedRiskEur, canSeePrices)}</strong>
                </div>
                {preventedRiskRows.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>Няма блокирани рискови суми за избрания обект.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {preventedRiskRows.map((r) => (
                      <div key={r.id} style={{ background: '#ffffff', padding: '7px 10px', borderRadius: 6, border: '1px solid #fef3c7', display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                        <div>
                          <div style={{ fontWeight: 700, color: 'var(--erp-navy)' }}>{r.category} · <code>{r.docRef}</code></div>
                          <div style={{ color: 'var(--erp-muted)', fontSize: 11.5 }}>{r.formulaNote}</div>
                        </div>
                        <strong style={{ color: '#b45309', whiteSpace: 'nowrap' }}>{fmtScopedEur(r.amountEur, canSeePrices)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'schedule') {
    const stages = state.scheduleStages.filter(
      (st) => siteScopeId === 'all' || st.siteId === siteScopeId
    );
    const formworkAssets = state.dmaAssets.filter(
      (d) => !d.archived && d.category === 'formwork'
    );
    const radarAlerts = state.notifications.filter((n) => n.module === 12);

    const activeSchedSiteId =
      siteScopeId === 'all'
        ? state.sites.find((s) => s.id === 'SITE-AVIGEA')?.id || state.sites[0]?.id || 'SITE-AV01'
        : siteScopeId;
    const livePtoRadar = compute14DayScheduleRadar(
      state,
      activeSchedSiteId,
      schedControlDate,
      state.settings.radarHorizonDays ?? 14
    );

    const handleDirectScheduleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const ext = file.name.toLowerCase();
      const targetSite = state.sites.find((s) => s.id === activeSchedSiteId);
      let stageRows: ScheduleImportRowInput[] = [];
      try {
        if (ext.endsWith('.mpp') || ext.endsWith('.xml')) {
          const parsedMpp = await parseScheduleFile(file);
          stageRows = convertParsedMppToScheduleInputs(parsedMpp, targetSite?.levels || []);
        } else if (ext.endsWith('.csv')) {
          const aoa = Papa.parse<string[]>(await file.text(), { header: false }).data;
          stageRows = parseSmartScheduleSheet(aoa, targetSite?.levels || []);
        } else {
          const wb = XLSX.read(await file.arrayBuffer());
          const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], {
            header: 1,
            defval: '',
          });
          stageRows = parseSmartScheduleSheet(aoa, targetSite?.levels || []);
        }
      } catch {
        stageRows = [];
      }
      if (!stageRows.length) {
        setImpResult(`Не бяха открити валидни етапи в ${file.name}.`);
        e.target.value = '';
        return;
      }
      await runMutation(
        (eng, ctx) =>
          eng.importLinearSchedule(ctx, {
            siteId: activeSchedSiteId,
            stages: stageRows,
            sourceFileName: file.name,
            controlDateIso: schedControlDate,
          }),
        `Качен е линеен график от ${file.name} (${stageRows.length} етапа).`
      );
      e.target.value = '';
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="module-tabs" style={{ borderBottom: 0, paddingBottom: 0 }}>
          <div className="tab-pills" role="tablist" aria-label="Раздели на Линеен график">
            <button
              type="button"
              role="tab"
              aria-selected={scheduleTab === 'gantt'}
              className={`tab-pill ${scheduleTab === 'gantt' ? 'active' : ''}`}
              onClick={() => setScheduleTab('gantt')}
            >
              Линеен график (.mpp / Гант)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scheduleTab === 'radar'}
              className={`tab-pill ${scheduleTab === 'radar' ? 'active' : ''}`}
              onClick={() => setScheduleTab('radar')}
            >
              Прогнозен радар (14 дни){livePtoRadar.length > 0 ? ` (${livePtoRadar.length})` : ''}
            </button>
          </div>
          <span className="badge slate">
            Контролна дата: {schedControlDate} · {stages.length} етапа
          </span>
        </div>

        {scheduleTab === 'gantt' ? (
          <ErpMsProjectGantt />
        ) : (
          <>
        <div className="erp-action-bar">
          <div className="erp-action-bar-left" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--erp-navy)' }}>
              14-дневен прогнозен радар, КСС отключване и ротация кофраж
            </span>
            <span className="badge blue">{stages.length} етапа</span>
            <span className="badge slate">{formworkAssets.length} комплекта кофраж</span>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Контролна дата:</span>
              <input
                type="date"
                className="input"
                style={{ width: 140, fontSize: 12 }}
                value={schedControlDate}
                onChange={(e) => setSchedControlDate(e.target.value)}
              />
            </label>
          </div>
          <div className="erp-action-bar-right" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {can('update_schedule', 12) && (
              <>
                <label
                  className="btn btn-primary"
                  style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <ErpIcon name="upload" size={14} />
                  <span>Качи график (.mpp / Excel / XML)</span>
                  <input
                    type="file"
                    accept={`${ACCEPT_ALL_BUSINESS_DOCS},.mpp,.xml`}
                    style={{ display: 'none' }}
                    onChange={handleDirectScheduleUpload}
                  />
                </label>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setSchedImportStages([]);
                    setSchedImportFileName('');
                    setSchedExcelText(
                      stages
                        .slice(0, 2)
                        .map((st) => `${st.id};${st.forecastEnd};${st.unlockPct}`)
                        .join('\n')
                    );
                    setSchedExcelModalOpen(true);
                  }}
                >
                  Преглед / Импорт етапи
                </button>
                {stages.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setSchedModalOpen(true)}
                  >
                    + Актуализирай етап от график
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Phase 3 Part B: 1-Click Procurement Generator directly from 14-Day Radar */}
        <KssProcurementGeneratorPanel
          siteId={activeSchedSiteId}
          defaultFromRadar={true}
          controlDateIso={schedControlDate}
        />

        {livePtoRadar.length > 0 && (
          <div className="panel" style={{ borderLeft: '4px solid #0284c7' }}>
            <div className="panel-head">
              <span className="panel-title">
                14-дневен Радар към ПТО по контролна дата {schedControlDate} ({livePtoRadar.length} предстоящи етапа)
              </span>
              <span className="badge blue">Авто-проверка Свободен буфер (WH-BUF)</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {livePtoRadar.map((item) => (
                <div
                  key={item.stageId}
                  style={{
                    fontSize: 12.5,
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: '#f0f9ff',
                    border: '1px solid #bae6fd',
                  }}
                >
                  <div style={{ fontWeight: 700, color: '#0c4a6e' }}>
                    {item.stageCode} · {item.stageName} - старт {item.plannedStart} (след {item.daysUntilStart} д. · ОТКЛЮЧЕН за подготовка)
                  </div>
                  {item.materials.length > 0 ? (
                    <div style={{ marginTop: 4, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {item.materials.map((m) => (
                        <span
                          key={m.kssId}
                          className={`badge ${m.useFreeBufferFirst ? 'green' : 'amber'}`}
                        >
                          {m.materialName}: нужни {m.requiredQty} {m.unit}
                          {m.useFreeBufferFirst
                            ? ` · Буфер наличен: ${m.freeBufferAvailableQty} ${m.unit} (използвай първо!)`
                            : ' · Няма в буфер'}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                      Свържете КСС редове с етап {item.wbsCode || item.stageCode} за автоматична проверка на Свободен буфер.
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {radarAlerts.length > 0 && (
          <div className="panel" style={{ borderLeft: '4px solid var(--erp-amber)' }}>
            <div className="panel-head">
              <span className="panel-title">Системни радар известия за доставки ({radarAlerts.length})</span>
              <span className="badge amber">Предупреждения от Линеен график</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {radarAlerts.slice(0, 5).map((r) => (
                <div
                  key={r.id}
                  style={{
                    fontSize: 12.5,
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    cursor: 'pointer',
                  }}
                  onClick={() => setDrawer({ kind: 'notification', id: r.id })}
                >
                  <strong>{r.title}</strong> - <span style={{ color: 'var(--erp-muted)' }}>{r.desc}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="panel">
          <div className="panel-head"><span className="panel-title">Етапи по линейни графици ({stages.length})</span></div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Ниво / Етап / Кота</th>
                  <th>План период</th>
                  <th>Прогноза</th>
                  <th>Закъснение</th>
                  <th>Поетапно КСС отключване</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {stages.map((st) => {
                  const phaseNow = evaluateScheduleUnlockPhase(
                    st.plannedStart,
                    st.plannedEnd,
                    schedControlDate,
                    st.status === 'completed',
                    state.settings.radarHorizonDays ?? 14
                  );
                  return (
                  <tr
                    key={st.id}
                    className="clickable-row"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setDrawer({ kind: 'schedule', id: st.id })}
                  >
                    <td>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>{st.name}</div>
                      <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                        {st.wbsCode || st.code}
                        {st.elevationLabel ? ` · ${st.elevationLabel}` : ''}
                        {st.levelCode ? ` (${st.levelCode})` : ''}
                      </div>
                    </td>
                    <td style={{ fontSize: 12 }}>{st.plannedStart} → {st.plannedEnd}</td>
                    <td><strong>{st.forecastEnd}</strong></td>
                    <td style={{ color: st.delayDays > 0 ? 'var(--erp-red)' : 'var(--erp-green)', fontWeight: 700 }}>
                      {st.delayDays > 0 ? `+${st.delayDays} д.` : `${st.delayDays} д.`}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          phaseNow.unlockPhase === 'future_locked'
                            ? 'red'
                            : phaseNow.unlockPhase === 'upcoming_14d_unlocked'
                              ? 'amber'
                              : 'green'
                        }`}
                      >
                        {phaseNow.labelBg}
                      </span>
                    </td>
                    <td><span className={`badge ${st.status === 'risk' ? 'red' : st.status === 'watch' ? 'amber' : 'green'}`}>{fmtStatusBg(st.status)}</span></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <span className="panel-title">График за ротация на Кофраж и Скелета между обектите</span>
            <span className="badge blue">{formworkAssets.length} комплекта</span>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Кофражен комплект / Инв. №</th>
                  <th>Текуща локация</th>
                  <th>Отговорник</th>
                  <th>Следващо преместване / Статус</th>
                </tr>
              </thead>
              <tbody>
                {formworkAssets.map((f) => {
                  const s = state.sites.find((x) => x.id === f.siteId);
                  return (
                    <tr
                      key={f.id}
                      className="clickable-row"
                      onClick={() => setDrawer({ kind: 'dma', id: f.id })}
                    >
                      <td>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--erp-navy)' }}>{f.name}</div>
                        <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>{f.inventoryNo}</div>
                      </td>
                      <td>{s?.name || 'Централен склад'}</td>
                      <td>{f.responsiblePerson}</td>
                      <td><span className="badge green">{fmtStatusBg(f.status)}</span> · ревизия {f.nextServiceDate}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {schedModalOpen && can('update_schedule', 12) && stages.length > 0 && (
          <div className="modal-backdrop" onClick={() => setSchedModalOpen(false)}>
            <div className="modal-card" onClick={(e) => e.stopPropagation()}>
              <div className="overlay-head">
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--erp-navy)' }}>
                    Управление на Линеен график, Отключване на КСС & 14-дневен радар
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                    Промяната автоматично преизчислява закъсненията и отключените КСС проценти
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => setSchedModalOpen(false)}>Затвори</button>
              </div>
              <div className="overlay-body">
                <div className="form-grid">
                  <div className="form-field full">
                    <label className="form-label">Етап от графика</label>
                    <ErpCombobox className="select" value={schedStageId || stages[0].id} onChange={(e) => setSchedStageId(e.target.value)}>
                      {stages.map((st) => (
                        <option key={st.id} value={st.id}>{st.code} · {st.name}</option>
                      ))}
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">Нова прогнозна дата</label>
                    <input className="input" type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Отключен КСС %</label>
                    <input className="input" type="number" value={schedUnlock} onChange={(e) => setSchedUnlock(e.target.value)} />
                  </div>
                  <div className="erp-form-actions">
                    <button type="button" className="btn" onClick={() => setSchedModalOpen(false)}>Отказ</button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={async () => {
                        const res = await runMutation(
                          (eng, ctx) =>
                            eng.updateScheduleStage(ctx, {
                              stageId: schedStageId || stages[0].id,
                              forecastEnd: schedDate,
                              unlockPct: Number(schedUnlock),
                            }),
                          'Графикът, закъсненията и отключените КСС лимити са обновени.'
                        );
                        if (res !== null) setSchedModalOpen(false);
                      }}
                    >
                      Обнови график & Радар
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {schedExcelModalOpen && can('update_schedule', 12) && (() => {
          const parsedScheduleRows = schedExcelText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((line) => {
              const parts = line.split(/[;,|\t]/).map((p) => p.trim());
              const key = parts[0] || '';
              const forecastEnd = parts[1] || '';
              const unlockPct = Number(parts[2] ?? 100);
              const matched = stages.find(
                (st) => st.id === key || st.name.toLowerCase().includes(key.toLowerCase())
              );
              return matched && /^\d{4}-\d{2}-\d{2}$/.test(forecastEnd)
                ? { stage: matched, forecastEnd, unlockPct: Math.min(100, Math.max(0, Number.isFinite(unlockPct) ? unlockPct : matched.unlockPct)) }
                : null;
            })
            .filter((x): x is { stage: (typeof stages)[number]; forecastEnd: string; unlockPct: number } => Boolean(x));

          const targetSite = state.sites.find((s) => s.id === activeSchedSiteId);

          const handleScheduleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const ext = file.name.toLowerCase();
            setSchedImportFileName(file.name);
            let parsedStages: ScheduleImportRowInput[] = [];
            if (ext.endsWith('.mpp') || ext.endsWith('.xml')) {
              const parsedMpp = await parseScheduleFile(file);
              parsedStages = convertParsedMppToScheduleInputs(parsedMpp, targetSite?.levels || []);
            } else if (ext.endsWith('.csv')) {
              const aoa = Papa.parse<string[]>(await file.text(), { header: false }).data;
              parsedStages = parseSmartScheduleSheet(aoa, targetSite?.levels || []);
            } else {
              const wb = XLSX.read(await file.arrayBuffer());
              const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], {
                header: 1,
                defval: '',
              });
              parsedStages = parseSmartScheduleSheet(aoa, targetSite?.levels || []);
            }
            setSchedImportStages(parsedStages);
          };

          return (
            <div className="modal-backdrop" onClick={() => setSchedExcelModalOpen(false)}>
              <div className="modal-card" style={{ width: 'min(760px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
                <div className="overlay-head">
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--erp-navy)' }}>
                      Импорт на линеен график (.mpp / .xml / Excel / CSV)
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                      Разпознава „кота“ и „к.“, коригира правопис („пдложен“/„асасньорна“), заключва бъдещи етапи (&gt;14 д.) и пуска 14-дневен радар към ПТО
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setSchedExcelModalOpen(false)}>Затвори</button>
                </div>
                <div className="overlay-body">
                  <div className="form-grid">
                    <div className="form-field full">
                      <label className="form-label">Качи MS Project (.mpp / .xml) или Excel / CSV шаблон</label>
                      <input type="file" accept={`${ACCEPT_ALL_BUSINESS_DOCS},.mpp,.xml`} onChange={handleScheduleFile} />
                    </div>
                    {schedImportStages.length > 0 && (
                      <div className="form-field full">
                        <div className="badge green" style={{ marginBottom: 6 }}>
                          Разчетени {schedImportStages.length} задачи от {schedImportFileName} (контролна дата: {schedControlDate})
                        </div>
                        <div style={{ maxHeight: 160, overflowY: 'auto', fontSize: 12, border: '1px solid var(--erp-border)', borderRadius: 8, padding: 8 }}>
                          {schedImportStages.slice(0, 15).map((st, idx) => (
                            <div key={idx} style={{ padding: '2px 0' }}>
                              <code>{st.wbsCode || st.code}</code> · <strong>{st.name}</strong> ({st.plannedStart} → {st.plannedEnd})
                            </div>
                          ))}
                          {schedImportStages.length > 15 && (
                            <div style={{ color: '#64748b', marginTop: 4 }}>
                              … и още {schedImportStages.length - 15} задачи
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="form-field full">
                      <label className="form-label">Или бърза текстова актуализация (Етап ID или име ; YYYY-MM-DD ; Отключен КСС %)</label>
                      <textarea
                        className="textarea"
                        rows={4}
                        value={schedExcelText}
                        onChange={(e) => setSchedExcelText(e.target.value)}
                      />
                    </div>
                    <div className="erp-form-actions" style={{ justifyContent: 'space-between' }}>
                      <span className="badge blue">
                        {schedImportStages.length > 0
                          ? `Готови за пълен импорт: ${schedImportStages.length} задачи`
                          : `Съвпадащи етапи за редакция: ${parsedScheduleRows.length}`}
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" className="btn" onClick={() => setSchedExcelModalOpen(false)}>Отказ</button>
                        {schedImportStages.length > 0 ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={async () => {
                              const r = await runMutation(
                                (eng, ctx) =>
                                  eng.importLinearSchedule(ctx, {
                                    siteId: activeSchedSiteId,
                                    stages: schedImportStages,
                                    controlDateIso: schedControlDate,
                                    sourceFileName: schedImportFileName,
                                  }),
                                `Импортирани са ${schedImportStages.length} задачи в линейния график.`
                              );
                              if (r) {
                                setSchedImportStages([]);
                                setSchedExcelModalOpen(false);
                              }
                            }}
                          >
                            Импортирай целия график ({schedImportStages.length})
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={parsedScheduleRows.length === 0}
                            onClick={async () => {
                              let ok = 0;
                              for (const row of parsedScheduleRows) {
                                const r = await runMutation(
                                  (eng, ctx) =>
                                    eng.updateScheduleStage(ctx, {
                                      stageId: row.stage.id,
                                      forecastEnd: row.forecastEnd,
                                      unlockPct: row.unlockPct,
                                    }),
                                  `Етап ${row.stage.name} обновен.`
                                );
                                if (r !== null) ok += 1;
                              }
                              if (ok > 0) setSchedExcelModalOpen(false);
                            }}
                          >
                            Приложи импорта ({parsedScheduleRows.length} етапа)
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
          </>
        )}
      </div>
    );
  }

  // ADMIN CENTER (Sites, Settings, Audit Log, Inspections, Import/Export, Demo Reset)
  const filteredAudit = state.auditLogs.filter((a) =>
    selectedSiteId === 'WH-CS'
      ? !a.siteId
      : selectedSiteId === 'all' || !a.siteId || a.siteId === selectedSiteId
  );

  if (subTab === 'adm_audit') {
    const visibleAudit = filteredAudit.filter((a) => {
      if (auditRoleFilter !== 'all' && a.effectiveRole !== auditRoleFilter) return false;
      const aq = auditActionFilter.trim().toLowerCase();
      if (!aq) return true;
      return (
        a.action.toLowerCase().includes(aq) ||
        fmtAuditActionBg(a.action).toLowerCase().includes(aq) ||
        fmtAuditSummaryBg(a.afterSummary).toLowerCase().includes(aq) ||
        a.entityLabel.toLowerCase().includes(aq) ||
        a.actorName.toLowerCase().includes(aq)
      );
    });
    const openAlarms = state.notifications.filter(
      (n) => !n.resolved && (siteScopeId === 'all' || !n.siteId || n.siteId === siteScopeId)
    );
    const resolvedAlarms = state.notifications.filter(
      (n) => n.resolved && (siteScopeId === 'all' || !n.siteId || n.siteId === siteScopeId)
    );
    const auditRoles = Array.from(new Set(filteredAudit.map((a) => a.effectiveRole)));

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="panel" style={{ borderLeft: `4px solid ${openAlarms.length > 0 ? 'var(--erp-red)' : 'var(--erp-green)'}` }}>
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <span className="panel-title">Системни Аларми, SLA & Ескалации ({openAlarms.length} отворени)</span>
              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
                Всички ценови скокове, блокирани плащания, липси по ABC и GPS отклонения изискват документирано затваряне
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <span className={`badge ${openAlarms.length > 0 ? 'red' : 'green'}`}>Отворени: {openAlarms.length}</span>
              <span className="badge slate">Приключени: {resolvedAlarms.length}</span>
            </div>
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {openAlarms.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма активни неразрешени аларми за текущия обхват.</div>
            ) : (
              openAlarms.map((n) => (
                <div
                  key={n.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: n.tone === 'red' ? '#fef2f2' : '#fffbeb',
                    border: `1px solid ${n.tone === 'red' ? '#fecaca' : '#fde68a'}`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: '1 1 320px' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                      <span className={`badge ${n.severity === 'critical' ? 'red' : n.severity === 'high' ? 'amber' : 'blue'}`}>
                        {fmtStatusBg(n.severity || n.tone, 'severity')} · Модул {n.module}
                      </span>
                      {n.escalated && <span className="badge red">ЕСКАЛИРАНА</span>}
                      <strong style={{ fontSize: 13, color: 'var(--erp-navy)' }}>{n.title}</strong>
                    </div>
                    <div style={{ fontSize: 12, color: '#334155' }}>{n.desc}</div>
                    <div style={{ fontSize: 11, color: 'var(--erp-muted)', marginTop: 2 }}>
                      Отговорник: {n.ownerName || ERP_ROLES[n.ownerRole || 'okd']?.name || 'ОКД'} {n.deadlineAt ? `· Краен срок до ${new Date(n.deadlineAt).toLocaleString('bg-BG')}` : ''}
                    </div>
                  </div>
                  {can('resolve_alarm', 10) && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        className="input"
                        style={{ width: 220, fontSize: 12 }}
                        placeholder="Решение / действие..."
                        value={alarmResolveNotes[n.id] ?? ''}
                        onChange={(e) =>
                          setAlarmResolveNotes((prev) => ({ ...prev, [n.id]: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          const note = (alarmResolveNotes[n.id] || '').trim();
                          runMutation(
                            (eng, ctx) =>
                              eng.resolveNotification(ctx, {
                                notificationId: n.id,
                                resolutionNote: note,
                              }),
                            `Аларма „${n.title}“ е затворена в журнала.`
                          );
                        }}
                      >
                        Приключи аларма
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="panel-title">Неизменяем Системен Журнал (Одит) · {visibleAudit.length} записа</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <ErpCombobox
                className="select"
                style={{ width: 170 }}
                value={auditRoleFilter}
                onChange={(e) => setAuditRoleFilter(e.target.value)}
              >
                <option value="all">Всички роли</option>
                {auditRoles.map((r) => (
                  <option key={r} value={r}>{ERP_ROLES[r]?.name || r}</option>
                ))}
              </ErpCombobox>
              <input
                className="input"
                style={{ width: 200 }}
                placeholder="Търси действие / запис..."
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => exportRowsToCsv('arteks_audit_log.csv', visibleAudit as unknown as Array<Record<string, unknown>>)}
              >
                Експорт CSV
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th>Дата и час</th>
                  <th>Потребител / Роля</th>
                  <th>Действие</th>
                  <th>Запис</th>
                  <th>Променени стойности</th>
                </tr>
              </thead>
              <tbody>
                {visibleAudit.map((a) => (
                  <tr key={a.id} className="clickable-row" onClick={() => setDrawer({ kind: 'audit', id: a.id })}>
                    <td style={{ whiteSpace: 'nowrap' }}>{new Date(a.timestamp).toLocaleString('bg-BG')}</td>
                    <td><strong>{a.actorName}</strong> ({ERP_ROLES[a.effectiveRole]?.shortName || fmtStatusBg(a.effectiveRole)})</td>
                    <td><span className="badge blue">{fmtAuditActionBg(a.action)}</span> <OriginBadge origin={a.recordOrigin} /></td>
                    <td>{a.entityLabel}</td>
                    <td style={{ fontSize: 12 }}><code>{fmtAuditSummaryBg(a.beforeSummary)}</code> → <strong>{fmtAuditSummaryBg(a.afterSummary)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  const isSpecificAdmTab = subTab.startsWith('adm_') && subTab !== 'adm_audit';
  const showAllAdm = !isSpecificAdmTab;
  const showLimits = showAllAdm || subTab === 'adm_limits';
  const showRoles = showAllAdm || subTab === 'adm_roles';
  const showSettings = showAllAdm || subTab === 'adm_settings';
  const showImport = showAllAdm || subTab === 'adm_import';
  const showInspections = showAllAdm || subTab === 'adm_inspections';
  const showAbc = showAllAdm || subTab === 'adm_abc';
  const showApprovals = subTab === 'adm_approvals';

  const canSeeThresholdsTab = effectiveRole === 'okd';

  const admHeaderTitle =
    subTab === 'adm_approvals'
      ? 'Одобрения сторно, фактури, рекламации и VIP лимити'
      : subTab === 'adm_inspections'
        ? 'Ревизии на обекти · 20-точков ОКД чеклист, машинна инвентаризация и предписания'
        : subTab === 'adm_abc'
          ? 'Инвентаризации · Ревизия на машини (ДМА) и складов ABC контрол'
          : subTab === 'adm_limits'
            ? 'Аларми и отклонения'
            : subTab === 'adm_import'
              ? 'Масов импорт и експорт на номенклатури и салда'
              : subTab === 'adm_roles'
                ? 'Потребители и роли'
                : subTab === 'adm_settings'
                  ? 'Корпоративен административен център · Настройки'
                  : 'Административен център · Обекти, Права, Лимити и Одит';

  const admHeaderSubtitle =
    subTab === 'adm_roles'
      ? 'Управление на ролевата матрица за достъп, потребителски профили и NFC оторизация'
      : subTab === 'adm_limits'
        ? 'Оперативен контролен център за проследяване и документирано приключване на отклонения'
        : subTab === 'adm_settings'
          ? 'Централно управление на фирмен профил, ЗДДС и внос, контролни прагове, номерация и системни модули'
          : '';

  const {
    pendingStornos,
    pendingMismatchInvoices,
    pendingClaims,
    pendingAct19,
    pendingVipChanges,
    total: totalPendingApprovals,
  } = getPendingApprovalEntities(state, selectedSiteId);
  const filteredInspections = state.inspections.filter((i) => {
    if (i.archived) return false;
    if (subTab === 'adm_abc') return i.kind === 'abc_inventory';
    if (subTab === 'adm_inspections') {
      return i.kind !== 'abc_inventory';
    }
    return true;
  });

  if (siteWorkspaceOpen) {
    return <SiteWarehouseWorkspace initialMode="site" onBack={() => setSiteWorkspaceOpen(false)} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="erp-action-bar">
        <div className="erp-action-bar-left" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--erp-navy)' }}>
                {admHeaderTitle}
              </span>
              {showAllAdm && (
                <>
                  <span className="badge blue">{state.sites.filter((s) => !s.archived).length} активни обекта</span>
                  <span className="badge slate">{state.users.length} служители</span>
                </>
              )}
            </div>
            {admHeaderSubtitle && (
              <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 2 }}>
                {admHeaderSubtitle}
              </div>
            )}
          </div>
        </div>
        <div className="erp-action-bar-right" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {subTab === 'adm_limits' && canSeeThresholdsTab && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                pendingAdminSettingsTab = 'thresholds';
                setSettingsSubTab('thresholds');
                navigateByTarget('adm_settings');
              }}
            >
              Настройки на прагове
            </button>
          )}
          {showAllAdm && can('create_site', 10) && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setSiteWorkspaceOpen(true)}
            >
              + Нов строителен обект
            </button>
          )}
          {can('create_inspection', 10) && (
            <>
              {(showAllAdm || showInspections) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const nextSite = defaultSiteIdForScope(selectedSiteId, state.sites);
                    const contacts = resolveSiteResponsibleContacts(state, nextSite);
                    setOkdSiteId(nextSite);
                    setOkdChecklist(
                      buildInitialOkd20PointChecklist({
                        responsibleName: contacts.technicalManager.name,
                        responsibleUserId: contacts.technicalManager.userId,
                        responsiblePhone: contacts.technicalManager.phone,
                      })
                    );
                    setOkdModalOpen((prev) => !prev);
                  }}
                >
                  {okdModalOpen ? '← Към Регистър ревизии' : '+ Нова ОКД инспекция'}
                </button>
              )}
              {(showAllAdm || showAbc) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setAbcSubmittedResult(null);
                    setAbcCounts({});
                    setAbcModalOpen(true);
                  }}
                >
                  + Сляпа ABC Инвентаризация
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {showApprovals && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Обобщена лента за 1:1 синхронизация с „Аларми и отклонения“ */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: 8,
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="badge blue">Общо чакащи решения: {totalPendingApprovals}</span>
              <span style={{ fontSize: 12, color: '#334155' }}>
                Кликнете върху ред или карта за <strong>пълен преглед на документа, доказателствата и свързаната аларма</strong> преди одобрение или отхвърляне.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => navigateByTarget('adm_limits')}
            >
              Към Аларми и отклонения →
            </button>
          </div>

          {/* 1. Чакащо 2-степенно сторно */}
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Чакащи 2-степенни сторно движения ({pendingStornos.length})</span>
            </div>
            <div className="panel-body">
              {pendingStornos.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма чакащи сторно операции за второ одобрение.</div>
              ) : (
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Код / Материал</th>
                        <th>Количество</th>
                        <th>Заявител</th>
                        <th>Основание</th>
                        <th style={{ textAlign: 'right' }}>Преглед и решение</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingStornos.map((m) => {
                        const mat = state.materials.find((x) => x.id === m.materialId);
                        const stornoRef = m.referenceDoc || m.id;
                        const cKey = `storno_${m.id}`;
                        return (
                          <tr
                            key={m.id}
                            className="erp-approval-row"
                            onClick={() =>
                              setDrawer({ kind: 'approval', approvalKind: 'storno', id: m.id })
                            }
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong>{stornoRef}</strong>
                                <span className="erp-approval-details-link">
                                  <ErpIcon name="doc" size={12} /> Детайли
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{mat?.name || m.materialId}</div>
                            </td>
                            <td>{m.qtyDelta > 0 ? `+${m.qtyDelta}` : m.qtyDelta} {fmtUnitBg(mat?.unit || m.unit || '')}</td>
                            <td>{m.actorName}</td>
                            <td style={{ fontSize: 12 }}>{m.reason}</td>
                            <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right' }}>
                              {can('approve_storno', 1) ? (
                                confirmingCardKey === cKey ? (
                                  <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#0f294a' }}>Потвърди сторно?</span>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={async () => {
                                        await runMutation(
                                          (eng, ctx) =>
                                            eng.approveStornoMovement(ctx, { stornoMovementId: m.id, approve: true }),
                                          `Сторно ${stornoRef} е одобрено и свързаната аларма е приключена.`
                                        );
                                        setConfirmingCardKey(null);
                                      }}
                                    >
                                      Да, одобри
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => setConfirmingCardKey(null)}
                                    >
                                      Отказ
                                    </button>
                                  </div>
                                ) : (
                                  <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={() => setConfirmingCardKey(cKey)}
                                    >
                                      Одобри
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-danger-outline"
                                      onClick={() =>
                                        setDrawer({ kind: 'approval', approvalKind: 'storno', id: m.id })
                                      }
                                    >
                                      Отхвърли...
                                    </button>
                                  </div>
                                )
                              ) : (
                                <span className="badge slate">Само преглед</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* 2. Фактури на задържане при тройно съпоставяне */}
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Задържани фактури при тройно съпоставяне ({pendingMismatchInvoices.length})</span>
            </div>
            <div className="panel-body">
              {pendingMismatchInvoices.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма фактури с отклонение на задържане.</div>
              ) : (
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Фактура № / Обект</th>
                        <th>Доставчик</th>
                        <th>Сума (ДО)</th>
                        <th>Отклонение</th>
                        <th style={{ textAlign: 'right' }}>Мотив и освобождаване</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingMismatchInvoices.map((inv) => {
                        const sup = state.suppliers.find((s) => s.id === inv.supplierId);
                        const invSite = state.sites.find((s) => s.id === inv.siteAllocations?.[0]?.siteId);
                        return (
                          <tr
                            key={inv.id}
                            className="erp-approval-row"
                            onClick={() =>
                              setDrawer({ kind: 'approval', approvalKind: 'invoice', id: inv.id })
                            }
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontFamily: 'monospace' }}>{inv.number}</strong>
                                {invSite && <span className="badge slate">{invSite.code} · {invSite.name.split('·')[0].trim()}</span>}
                                <span className="erp-approval-details-link">
                                  <ErpIcon name="doc" size={12} /> Детайли
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)', marginTop: 2 }}>{sanitizeAlarmTextBg(inv.threeWayMatch.notes)}</div>
                            </td>
                            <td>{sup?.name || inv.supplierId}</td>
                            <td><strong>{fmtScopedEur(inv.totalAmountEur, canSeePrices)}</strong></td>
                            <td><span className="badge red">{fmtScopedEur(inv.threeWayMatch.varianceEur, canSeePrices)}</span></td>
                            <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right' }}>
                              {can('approve_invoice', 2) &&
                              (effectiveRole === 'okd' || effectiveRole === 'ceo') ? (
                                <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
                                  <input
                                    className="input"
                                    style={{ minWidth: 185, fontSize: 12 }}
                                    placeholder="Задължителен мотив..."
                                    value={approvalNotes[inv.id] || ''}
                                    onChange={(e) =>
                                      setApprovalNotes((prev) => ({ ...prev, [inv.id]: e.target.value }))
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    onClick={() => {
                                      const note = (approvalNotes[inv.id] || '').trim();
                                      if (!note) {
                                        setDrawer({ kind: 'approval', approvalKind: 'invoice', id: inv.id });
                                        return;
                                      }
                                      void runMutation(
                                        (eng, ctx) =>
                                          eng.approveInvoice(ctx, {
                                            invoiceId: inv.id,
                                            approvalStatus: 'approved',
                                            overrideReason: note,
                                          }),
                                        `Фактура ${inv.number} е освободена и свързаната аларма е приключена.`
                                      );
                                    }}
                                  >
                                    {(approvalNotes[inv.id] || '').trim()
                                      ? `Освободи (${effectiveRole === 'ceo' ? 'ИД' : 'ОКД'})`
                                      : 'Преглед / Одобри'}
                                  </button>
                                </div>
                              ) : (
                                <span className="badge slate" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <ErpIcon name="lock" size={12} />
                                  <span>Изисква ОКД / Изп. директор</span>
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* 3. Чакащи Протоколи Акт 19 (Подизпълнители) */}
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Чакащи Акт 19 за одобрение ({pendingAct19.length})</span>
            </div>
            <div className="panel-body">
              {pendingAct19.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма чакащи протоколи Акт 19 за одобрение.</div>
              ) : (
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Протокол № / Период</th>
                        <th>Обект / Подизпълнител</th>
                        <th>Бруто / Удръжки</th>
                        <th>Нето за плащане</th>
                        <th style={{ textAlign: 'right' }}>Преглед и решение</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingAct19.map((act) => {
                        const sub = state.subcontractors.find((s) => s.id === act.subcontractorId);
                        const site = state.sites.find((s) => s.id === act.siteId);
                        const deductions =
                          act.materialsDeductedEur + act.advanceRecoveryEur + act.retentionAmountEur;
                        const cKey = `act19_${act.id}`;
                        return (
                          <tr
                            key={act.id}
                            className="erp-approval-row"
                            onClick={() =>
                              setDrawer({ kind: 'approval', approvalKind: 'act19', id: act.id })
                            }
                          >
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontFamily: 'monospace' }}>{act.code}</strong>
                                <span className={`badge ${act.zudReady ? 'green' : 'amber'}`}>
                                  {act.zudReady ? 'ЗУТ изряден' : 'Чака ЗУТ'}
                                </span>
                                <span className="erp-approval-details-link">
                                  <ErpIcon name="doc" size={12} /> Детайли
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--erp-muted)', marginTop: 2 }}>
                                Период: {act.period}
                              </div>
                            </td>
                            <td>
                              <div style={{ fontWeight: 700 }}>{site ? `${site.code} · ${site.name}` : act.siteId}</div>
                              <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>{sub?.name || act.subcontractorId}</div>
                            </td>
                            <td>
                              <div>Бруто: {fmtScopedEur(act.grossAmountEur, canSeePrices)}</div>
                              <div style={{ fontSize: 11, color: '#64748b' }}>
                                Удръжки: −{fmtScopedEur(deductions, canSeePrices)}
                              </div>
                            </td>
                            <td>
                              <strong style={{ color: '#15803d', fontSize: 13.5 }}>
                                {fmtScopedEur(act.netPayableEur, canSeePrices)}
                              </strong>
                            </td>
                            <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right' }}>
                              {can('approve_act19', 8) ? (
                                confirmingCardKey === cKey ? (
                                  <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#0f294a' }}>
                                      Потвърди {fmtScopedEur(act.netPayableEur, canSeePrices)}?
                                    </span>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={async () => {
                                        await runMutation(
                                          (eng, ctx) => eng.approveAct19(ctx, act.id),
                                          `Акт 19 (${act.code}) е одобрен и свързаната аларма е приключена.`
                                        );
                                        setConfirmingCardKey(null);
                                      }}
                                    >
                                      Да, одобри
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => setConfirmingCardKey(null)}
                                    >
                                      Отказ
                                    </button>
                                  </div>
                                ) : (
                                  <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={() => setConfirmingCardKey(cKey)}
                                    >
                                      Одобри
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-danger-outline"
                                      onClick={() =>
                                        setDrawer({ kind: 'approval', approvalKind: 'act19', id: act.id })
                                      }
                                    >
                                      Отхвърли...
                                    </button>
                                  </div>
                                )
                              ) : (
                                <span className="badge slate">Само преглед</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="grid-2">
            {/* 4. Чакащи рекламации */}
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">Чакащи рекламации ({pendingClaims.length})</span>
              </div>
              <div className="panel-body">
                {pendingClaims.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма чакащи рекламации за одобрение.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {pendingClaims.map((c) => {
                      const cSite = state.sites.find((s) => s.id === c.siteId);
                      const cDel = c.deliveryId ? state.deliveries.find((d) => d.id === c.deliveryId) : undefined;
                      const cSupId = c.supplierId || cDel?.supplierId;
                      const cSup = cSupId ? state.suppliers.find((s) => s.id === cSupId) : undefined;
                      const cSub = c.subcontractorId
                        ? state.subcontractors.find((s) => s.id === c.subcontractorId)
                        : undefined;
                      const cKey = `claim_${c.id}`;
                      return (
                        <div
                          key={c.id}
                          className="erp-approval-card"
                          onClick={() =>
                            setDrawer({ kind: 'approval', approvalKind: 'claim', id: c.id })
                          }
                        >
                          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong>{c.code}</strong>
                              <span className="badge amber">{fmtStatusBg(c.kind)}</span>
                              {cSite && <span className="badge slate">{cSite.name.split('·')[0].trim()}</span>}
                              <span className="erp-approval-details-link">
                                <ErpIcon name="doc" size={12} /> Детайли
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: '#334155', marginTop: 3 }}>
                              {(cSup?.name || cSub?.name) ? `${cSup?.name || cSub?.name} · ` : ''}
                              {c.reason} (<strong>{fmtScopedEur(c.amountEur, canSeePrices)}</strong>)
                            </div>
                          </div>
                          {can('approve_claim', 1) && (
                            <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                              {confirmingCardKey === cKey ? (
                                <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    onClick={async () => {
                                      await runMutation(
                                        (eng, ctx) => eng.approveClaim(ctx, c.id),
                                        `Рекламация ${c.code} е одобрена и свързаната аларма е приключена.`
                                      );
                                      setConfirmingCardKey(null);
                                    }}
                                  >
                                    Потвърди
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => setConfirmingCardKey(null)}
                                  >
                                    Отказ
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  onClick={() => setConfirmingCardKey(cKey)}
                                >
                                  Одобри
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 5. Чакащи VIP промени */}
            <div className="panel">
              <div className="panel-head">
                <span className="panel-title">VIP клиентски промени за одобрение ({pendingVipChanges.length})</span>
              </div>
              <div className="panel-body">
                {pendingVipChanges.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>Няма чакащи VIP промени.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {pendingVipChanges.map((v) => {
                      const cKey = `vip_${v.id}`;
                      return (
                        <div
                          key={v.id}
                          className="erp-approval-card"
                          onClick={() =>
                            setDrawer({ kind: 'approval', approvalKind: 'vip', id: v.id })
                          }
                        >
                          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong>{v.code}</strong>
                              <span>· {v.propertyUnit} ({v.clientName})</span>
                              <span className="erp-approval-details-link">
                                <ErpIcon name="doc" size={12} /> Детайли
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 3 }}>
                              {v.requestedChange} · Делта: <strong>{fmtScopedEur(v.costDeltaEur, canSeePrices)}</strong>
                            </div>
                          </div>
                          {can('create_vip_change', 9) && (
                            <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                              {confirmingCardKey === cKey ? (
                                <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    onClick={async () => {
                                      await runMutation(
                                        (eng, ctx) =>
                                          eng.approveVipChange(ctx, {
                                            vipId: v.id,
                                            status: 'approved',
                                            kssReduceQty: v.kssReducedQty,
                                          }),
                                        `VIP промяна ${v.code} е одобрена и свързаната аларма е приключена.`
                                      );
                                      setConfirmingCardKey(null);
                                    }}
                                  >
                                    Потвърди
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => setConfirmingCardKey(null)}
                                  >
                                    Отказ
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  onClick={() => setConfirmingCardKey(cKey)}
                                >
                                  Одобри
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * 1) „АЛАРМИ И ОТКЛОНЕНИЯ“ (adm_limits): ACUMATICA-STYLE ОПЕРАТИВЕН ЦЕНТЪР
       * ==================================================================== */}
      {(showLimits && (subTab === 'adm_limits' || (showAllAdm && admCfgTab === 'limits'))) && (() => {
        const classifyAlarmCategory = (
          n: ErpNotification
        ): 'finance_3way' | 'warehouse_claims' | 'kss_schedule' | 'perimeter_anpr' | 'okd_inspections' => {
          if (n.entityType === 'camera' || n.module === 6 || n.module === 7 || n.entityType === 'gps') {
            return 'perimeter_anpr';
          }
          if (n.entityType === 'inspection' || (n.module === 10 && /ревиз|инспекц|abc/i.test(n.title))) {
            return 'okd_inspections';
          }
          if (
            n.entityType === 'kss' ||
            n.entityType === 'kss_revision' ||
            n.entityType === 'schedule' ||
            n.module === 12 ||
            /^ксс\b/i.test(n.title.trim())
          ) {
            return 'kss_schedule';
          }
          if (
            n.entityType === 'invoice' ||
            n.entityType === 'bank_batch' ||
            n.entityType === 'act19' ||
            n.entityType === 'order' ||
            n.module === 3 ||
            n.module === 8
          ) {
            return 'finance_3way';
          }
          return 'warehouse_claims';
        };

        const categoryLabels: Record<ReturnType<typeof classifyAlarmCategory>, string> = {
          finance_3way: 'Финанси и сверка',
          warehouse_claims: 'Склад и рекламации',
          kss_schedule: 'КСС и График',
          perimeter_anpr: 'Периметър и камери',
          okd_inspections: 'Ревизии ОКД',
        };

        const isOverdueOrHeld = (n: ErpNotification): boolean => {
          if (n.resolved) return false;
          if (n.escalated) return true;
          if (/задържан|просроч|блокиран|неодобрен/i.test(`${n.title} ${n.desc}`)) return true;
          if (n.deadlineAt && n.deadlineAt.slice(0, 10) < new Date().toISOString().slice(0, 10)) return true;
          return false;
        };

        const openLinkedAlarmEntity = (al: ErpNotification) => {
          const et = al.entityType;
          const eid = al.entityId;
          if (eid) {
            // При документ, чакащ одобрение, отваряме директно детайлния панел за преглед и решение
            if (et === 'invoice') {
              const inv = state.invoices.find((i) => i.id === eid);
              if (
                inv &&
                !inv.archived &&
                inv.threeWayMatch.status === 'mismatch_hold' &&
                inv.approvalStatus !== 'rejected'
              ) {
                setDrawer({ kind: 'approval', approvalKind: 'invoice', id: eid });
                return;
              }
            } else if (et === 'claim') {
              const clm = state.claims.find((c) => c.id === eid);
              if (clm && clm.status === 'pending') {
                setDrawer({ kind: 'approval', approvalKind: 'claim', id: eid });
                return;
              }
            } else if (et === 'act19') {
              const act = state.act19List.find((a) => a.id === eid);
              if (act && act.status === 'for_approval') {
                setDrawer({ kind: 'approval', approvalKind: 'act19', id: eid });
                return;
              }
            } else if (et === 'vip') {
              const vip = state.vipChanges.find((v) => v.id === eid);
              if (vip && vip.status === 'for_approval') {
                setDrawer({ kind: 'approval', approvalKind: 'vip', id: eid });
                return;
              }
            } else if (et === 'movement') {
              const mov = state.stockMovements.find((m) => m.id === eid);
              if (mov && mov.type === 'storno' && mov.stornoStatus === 'pending_approval') {
                setDrawer({ kind: 'approval', approvalKind: 'storno', id: eid });
                return;
              }
            }

            const drawerKinds = new Set([
              'claim',
              'invoice',
              'order',
              'request',
              'delivery',
              'act19',
              'contract',
              'kss',
              'schedule',
              'camera',
              'inspection',
              'site',
              'dma',
              'concrete',
              'rebar',
              'gps',
              'movement',
              'supplier',
              'subcontractor',
              'offer',
              'vip',
              'drawing',
              'user',
              'warehouse',
              'material',
            ]);
            if (et && drawerKinds.has(et)) {
              setDrawer({ kind: et as 'claim', id: eid });
              return;
            }
          }
          setDrawer({ kind: 'notification', id: al.id });
        };

        const scopedNotifications = state.notifications.filter((n) =>
          matchesErpScope(selectedSiteId, n.siteId)
        );
        const kpiCriticalCount = scopedNotifications.filter(
          (n) => !n.resolved && n.tone === 'red'
        ).length;
        const kpiWarningCount = scopedNotifications.filter(
          (n) => !n.resolved && n.tone === 'amber'
        ).length;
        const kpiOverdueHeldCount = scopedNotifications.filter((n) => isOverdueOrHeld(n)).length;
        const kpiResolvedCount = scopedNotifications.filter((n) => Boolean(n.resolved)).length;

        // Pool for live category counters (respects site/status/info/KPI bucket before category slice)
        const basePoolForCategories = scopedNotifications.filter((n) => {
          if (alarmSiteFilter !== 'all' && n.siteId !== alarmSiteFilter) return false;
          if (alarmKpiBucket === 'resolved') {
            if (!n.resolved) return false;
          } else {
            if (alarmStatusFilter === 'active' && n.resolved) return false;
            if (alarmStatusFilter === 'resolved' && !n.resolved) return false;
          }
          if (!alarmShowInfo && n.tone === 'blue' && alarmKpiBucket !== 'resolved') return false;
          if (alarmKpiBucket === 'critical' && (n.resolved || n.tone !== 'red')) return false;
          if (alarmKpiBucket === 'warning' && (n.resolved || n.tone !== 'amber')) return false;
          if (alarmKpiBucket === 'overdue_held' && !isOverdueOrHeld(n)) return false;
          return true;
        });

        const catCounts = {
          all: basePoolForCategories.length,
          finance_3way: basePoolForCategories.filter((n) => classifyAlarmCategory(n) === 'finance_3way').length,
          warehouse_claims: basePoolForCategories.filter((n) => classifyAlarmCategory(n) === 'warehouse_claims').length,
          kss_schedule: basePoolForCategories.filter((n) => classifyAlarmCategory(n) === 'kss_schedule').length,
          perimeter_anpr: basePoolForCategories.filter((n) => classifyAlarmCategory(n) === 'perimeter_anpr').length,
          okd_inspections: basePoolForCategories.filter((n) => classifyAlarmCategory(n) === 'okd_inspections').length,
        };

        const filteredAlarms = basePoolForCategories.filter((n) => {
          if (alarmCategoryFilter !== 'all' && classifyAlarmCategory(n) !== alarmCategoryFilter) {
            return false;
          }
          const q = alarmSearch.trim().toLowerCase();
          if (q) {
            const cleanTitle = sanitizeAlarmTextBg(n.title);
            const cleanDesc = sanitizeAlarmTextBg(n.desc);
            const hay = `${cleanTitle} ${cleanDesc} ${n.ownerName || ''} ${n.resolutionNote || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 1. 4 кликаеми KPI карти (.kpi-grid) */}
            <div className="kpi-grid">
              <div
                className={`kpi-card clickable ${alarmKpiBucket === 'critical' ? 'active' : ''}`}
                onClick={() => {
                  const next = alarmKpiBucket === 'critical' ? 'all' : 'critical';
                  setAlarmKpiBucket(next);
                  if (next !== 'all') setAlarmStatusFilter('active');
                }}
              >
                <div className="kpi-top">
                  <span>Критични аларми</span>
                  <span className="badge red">Спешни</span>
                </div>
                <div className="kpi-val" style={{ color: kpiCriticalCount > 0 ? '#dc2626' : undefined }}>
                  {kpiCriticalCount}
                </div>
                <div className="kpi-sub">Блокирани плащания и разтоварвания без док.</div>
              </div>

              <div
                className={`kpi-card clickable ${alarmKpiBucket === 'warning' ? 'active' : ''}`}
                onClick={() => {
                  const next = alarmKpiBucket === 'warning' ? 'all' : 'warning';
                  setAlarmKpiBucket(next);
                  if (next !== 'all') setAlarmStatusFilter('active');
                }}
              >
                <div className="kpi-top">
                  <span>Изискват внимание</span>
                  <span className="badge amber">Преглед</span>
                </div>
                <div className="kpi-val" style={{ color: kpiWarningCount > 0 ? '#d97706' : undefined }}>
                  {kpiWarningCount}
                </div>
                <div className="kpi-sub">КСС прагове, рекламации и чакащи одобрения</div>
              </div>

              <div
                className={`kpi-card clickable ${alarmKpiBucket === 'overdue_held' ? 'active' : ''}`}
                onClick={() => {
                  const next = alarmKpiBucket === 'overdue_held' ? 'all' : 'overdue_held';
                  setAlarmKpiBucket(next);
                  if (next !== 'all') setAlarmStatusFilter('active');
                }}
              >
                <div className="kpi-top">
                  <span>Просрочени / Задържани</span>
                  <span className="badge red">SLA</span>
                </div>
                <div className="kpi-val">{kpiOverdueHeldCount}</div>
                <div className="kpi-sub">Ескалирани или задържани документи</div>
              </div>

              <div
                className={`kpi-card clickable ${alarmKpiBucket === 'resolved' ? 'active' : ''}`}
                onClick={() => {
                  if (alarmKpiBucket === 'resolved') {
                    setAlarmKpiBucket('all');
                    setAlarmStatusFilter('active');
                  } else {
                    setAlarmKpiBucket('resolved');
                    setAlarmStatusFilter('resolved');
                  }
                }}
              >
                <div className="kpi-top">
                  <span>Приключени</span>
                  <span className="badge green">Одит</span>
                </div>
                <div className="kpi-val" style={{ color: '#15803d' }}>{kpiResolvedCount}</div>
                <div className="kpi-sub">Документирано затворени с мотив в журнала</div>
              </div>
            </div>

            {/* 2. Кликаеми категорийни пил-табове с живи броячи */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {[
                { key: 'all', label: `Всички (${catCounts.all})` },
                { key: 'finance_3way', label: `Финанси и сверка (${catCounts.finance_3way})` },
                { key: 'warehouse_claims', label: `Склад и рекламации (${catCounts.warehouse_claims})` },
                { key: 'kss_schedule', label: `КСС и График (${catCounts.kss_schedule})` },
                { key: 'perimeter_anpr', label: `Периметър и камери (${catCounts.perimeter_anpr})` },
                { key: 'okd_inspections', label: `Ревизии ОКД (${catCounts.okd_inspections})` },
              ].map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  className={`filter-pill ${alarmCategoryFilter === pill.key ? 'active' : ''}`}
                  onClick={() => setAlarmCategoryFilter(pill.key)}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {/* 3 & 4. Панел с едноредова компактна филтърна лента (#f8fafc) и компактна таблица */}
            <div className="panel" style={{ border: '1px solid #cbd5e1', overflow: 'hidden' }}>
              <div
                className="erp-filter-strip"
                style={{
                  background: '#f8fafc',
                  borderBottom: '1px solid #cbd5e1',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                }}
              >
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', flex: '1 1 auto' }}>
                  <input
                    className="input"
                    style={{ width: 230, height: 32 }}
                    placeholder="Търси по документ, обект, описание..."
                    value={alarmSearch}
                    onChange={(e) => setAlarmSearch(e.target.value)}
                  />
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 195 }}
                    value={alarmSiteFilter}
                    onChange={(e) => setAlarmSiteFilter(e.target.value)}
                  >
                    <option value="all">Обект: Всички обекти</option>
                    {state.sites
                      .filter((s) => !s.archived)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                  </ErpCombobox>
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 155 }}
                    value={alarmStatusFilter}
                    onChange={(e) => {
                      const val = e.target.value as 'active' | 'resolved' | 'all';
                      setAlarmStatusFilter(val);
                      if (alarmKpiBucket === 'resolved' && val !== 'resolved') {
                        setAlarmKpiBucket('all');
                      }
                    }}
                  >
                    <option value="active">Статус: Активни</option>
                    <option value="resolved">Статус: Приключени</option>
                    <option value="all">Статус: Всички</option>
                  </ErpCombobox>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12,
                      fontWeight: 600,
                      color: '#334155',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={alarmShowInfo}
                      onChange={(e) => setAlarmShowInfo(e.target.checked)}
                    />
                    <span>Покажи инфо събития</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      exportRowsToCsv(
                        'arteks_active_alarms.csv',
                        filteredAlarms.map((al) => ({
                          ID: al.id,
                          Тежест: al.tone === 'red' ? 'Критична' : al.tone === 'amber' ? 'Внимание' : 'Инфо',
                          Категория: categoryLabels[classifyAlarmCategory(al)],
                          Заглавие: sanitizeAlarmTextBg(al.title),
                          Описание: sanitizeAlarmTextBg(al.desc),
                          Обект: state.sites.find((s) => s.id === al.siteId)?.name || 'Централен обхват',
                          Статус: al.resolved ? 'Приключена' : 'Активна',
                          Решение: al.resolutionNote || '',
                        }))
                      )
                    }
                  >
                    Експорт CSV
                  </button>
                </div>
              </div>

              {filteredAlarms.length === 0 ? (
                <div style={{ padding: 20, fontSize: 13, color: '#166534', fontWeight: 600 }}>
                  Няма открити аларми или отклонения за избраните филтри.
                </div>
              ) : (
                <div className="table-wrap" style={{ overflowX: 'auto' }}>
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th style={{ width: 105 }}>Тежест</th>
                        <th style={{ width: 155 }}>Категория</th>
                        <th>Заглавие и описание на отклонението</th>
                        <th style={{ width: 205 }}>Обект / Отговорник</th>
                        <th style={{ width: 105 }}>Статус</th>
                        <th style={{ width: 155, textAlign: 'right' }}>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAlarms.map((al) => {
                        const st = state.sites.find((s) => s.id === al.siteId);
                        const catKey = classifyAlarmCategory(al);
                        const isResolving = resolvingAlarmId === al.id;
                        const noteVal = alarmResolveNotes[al.id] ?? '';
                        const cleanTitle = sanitizeAlarmTextBg(al.title);
                        const cleanDesc = sanitizeAlarmTextBg(al.desc);
                        const leftStripeColor = al.resolved
                          ? '#16a34a'
                          : al.tone === 'red'
                            ? '#dc2626'
                            : al.tone === 'amber'
                              ? '#d97706'
                              : '#2563eb';
                        return (
                          <React.Fragment key={al.id}>
                            <tr
                              className="clickable-row"
                              style={{ boxShadow: `inset 4px 0 0 ${leftStripeColor}` }}
                              onClick={() => openLinkedAlarmEntity(al)}
                            >
                              <td style={{ paddingLeft: 14 }}>
                                <span
                                  className={`badge ${
                                    al.tone === 'red' ? 'red' : al.tone === 'amber' ? 'amber' : 'blue'
                                  }`}
                                >
                                  {al.tone === 'red'
                                    ? 'Критична'
                                    : al.tone === 'amber'
                                      ? 'Внимание'
                                      : 'Инфо'}
                                </span>
                              </td>
                              <td>
                                <span className="badge slate">{categoryLabels[catKey]}</span>
                              </td>
                              <td>
                                <div className="erp-item-title">{cleanTitle}</div>
                                <div style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                                  {cleanDesc}
                                </div>
                                {al.resolved && al.resolutionNote && (
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: '#166534',
                                      marginTop: 4,
                                      fontWeight: 600,
                                    }}
                                  >
                                    Решение ({al.resolvedBy || 'ОКД'}): {sanitizeAlarmTextBg(al.resolutionNote)}
                                  </div>
                                )}
                              </td>
                              <td>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                                  {st ? `${st.code} · ${st.name}` : 'Централен обхват'}
                                </div>
                                <div style={{ fontSize: 11, color: '#64748b' }}>
                                  {al.ownerName || 'Отдел ОКД'}
                                  {al.deadlineAt ? ` · Срок: ${al.deadlineAt.slice(0, 10)}` : ''}
                                </div>
                              </td>
                              <td>
                                <span className={`badge ${al.resolved ? 'green' : 'amber'}`}>
                                  {al.resolved ? 'Приключена' : 'Активна'}
                                </span>
                              </td>
                              <td onClick={(e) => e.stopPropagation()} style={{ textAlign: 'right' }}>
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    gap: 6,
                                    flexWrap: 'nowrap',
                                    alignItems: 'center',
                                    justifyContent: 'flex-end',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    style={{ height: 28, padding: '0 9px', fontSize: 11.5, whiteSpace: 'nowrap' }}
                                    onClick={() => openLinkedAlarmEntity(al)}
                                  >
                                    Отвори
                                  </button>
                                  {!al.resolved && can('resolve_alarm', 10) && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      style={{ height: 28, padding: '0 9px', fontSize: 11.5, whiteSpace: 'nowrap' }}
                                      onClick={() =>
                                        setResolvingAlarmId((prev) =>
                                          prev === al.id ? null : al.id
                                        )
                                      }
                                    >
                                      Приключи
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {isResolving && !al.resolved && (
                              <tr>
                                <td
                                  colSpan={6}
                                  style={{
                                    background: '#f8fafc',
                                    borderBottom: '2px solid #93c5fd',
                                    padding: '10px 14px',
                                  }}
                                >
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 8,
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    <strong style={{ fontSize: 12, color: '#0f294a' }}>
                                      Причина / Предприето действие (за одитния журнал):
                                    </strong>
                                    <input
                                      className="input"
                                      style={{ flex: '1 1 280px', height: 32, fontSize: 12.5 }}
                                      placeholder="Опишете проверката или предприетото действие..."
                                      value={noteVal}
                                      onChange={(e) =>
                                        setAlarmResolveNotes((prev) => ({
                                          ...prev,
                                          [al.id]: e.target.value,
                                        }))
                                      }
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      disabled={!noteVal.trim()}
                                      onClick={async () => {
                                        const res = await runMutation(
                                          (eng, ctx) =>
                                            eng.resolveNotification(ctx, {
                                              notificationId: al.id,
                                              resolutionNote: noteVal.trim(),
                                            }),
                                          `Аларма „${cleanTitle}“ е приключена и записана в одитния журнал.`
                                        );
                                        if (res) {
                                          setResolvingAlarmId(null);
                                        }
                                      }}
                                    >
                                      Потвърди приключване
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => setResolvingAlarmId(null)}
                                    >
                                      Отказ
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ====================================================================
       * 2) „АДМИНИСТРАЦИЯ -> ПОТРЕБИТЕЛИ И РОЛИ“ (adm_roles)
       * ==================================================================== */}
      {(showRoles && (subTab === 'adm_roles' || (showAllAdm && admCfgTab === 'rbac'))) && (
        <div className="panel" style={{ border: '1px solid #cbd5e1' }}>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ fontSize: 12.5, color: 'var(--erp-muted)' }}>
              Кликнете върху клетка от матрицата, за да смените нивото на достъп за съответната роля и меню:
              {' '}<span className="badge green">e = Пълен достъп</span>{' '}
              <span className="badge blue">p = Оперативен запис</span>{' '}
              <span className="badge amber">v = Само преглед</span>{' '}
              <span className="badge slate">- = Скрито меню</span>
            </div>
            <div className="table-wrap" style={{ overflowX: 'auto' }}>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Роля в системата</th>
                    {SHORT_MODULE_COLUMNS.map((col, idx) => (
                      <th key={idx} style={{ textAlign: 'center', fontSize: 11 }}>{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(ERP_ROLES) as RoleId[]).map((rId) => {
                    const rDef = ERP_ROLES[rId];
                    const currentMatrix = (
                      state.settings.roleMatrixOverrides?.[rId] || rDef.matrix
                    ).padEnd(13, '-');
                    return (
                      <tr key={rId}>
                        <td>
                          <strong>{rDef.shortName}</strong>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>{rDef.device}</div>
                        </td>
                        {SHORT_MODULE_COLUMNS.map((_, colIdx) => {
                          const ch = currentMatrix[colIdx] || '-';
                          const cycleOrder = ['e', 'p', 'v', '-'];
                          const nextCh = cycleOrder[(cycleOrder.indexOf(ch) + 1) % cycleOrder.length];
                          const badgeCls =
                            ch === 'e' ? 'green' : ch === 'p' ? 'blue' : ch === 'v' ? 'amber' : 'slate';
                          return (
                            <td key={colIdx} style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className={`badge ${badgeCls}`}
                                style={{ cursor: 'pointer', border: 'none', minWidth: 28 }}
                                title="Кликни за промяна на правото (e -> p -> v -> -)"
                                onClick={() => {
                                  const chars = currentMatrix.split('');
                                  chars[colIdx] = nextCh;
                                  const nextMatrix = chars.join('');
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.updateGlobalSettings(ctx, {
                                        roleMatrixOverrides: {
                                          ...(state.settings.roleMatrixOverrides || {}),
                                          [rId]: nextMatrix,
                                        },
                                      }),
                                    `Правата на роля ${rDef.shortName} за модул #${colIdx} са променени на '${nextCh}'.`
                                  );
                                }}
                              >
                                {ch.toUpperCase()}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ borderTop: '1px solid var(--erp-border)', paddingTop: 14 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  marginBottom: 10,
                }}
              >
                <div style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--erp-navy)' }}>
                  Потребители, роли и NFC чипове за оторизация на таблет / рампа ({state.users.length})
                </div>
                {can('update_settings', 10) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => setNewUserModalOpen(true)}
                  >
                    + Нов потребител
                  </button>
                )}
              </div>
              <div className="table-wrap" style={{ overflowX: 'auto' }}>
                <table className="erp-table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 190 }}>Служител</th>
                      <th style={{ minWidth: 185 }}>Имейл и телефон</th>
                      <th style={{ minWidth: 310 }}>Текуща роля</th>
                      <th style={{ minWidth: 150 }}>NFC Чип ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.users.map((u) => (
                      <tr
                        key={u.id}
                        className="clickable-row"
                        style={{ cursor: 'pointer' }}
                        onClick={() => setDrawer({ kind: 'user', id: u.id })}
                      >
                        <td>
                          <strong>{u.name}</strong>
                          <div style={{ fontSize: 11, color: 'var(--erp-muted)' }}>
                            {u.jobTitle || u.department}
                          </div>
                        </td>
                        <td>
                          <div>{u.email}</div>
                          {u.phone && (
                            <div style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>{u.phone}</div>
                          )}
                        </td>
                        <td onClick={(e) => e.stopPropagation()} style={{ minWidth: 310 }}>
                          <ErpCombobox
                            className="select"
                            style={{ width: '100%', minWidth: 295 }}
                            value={u.role}
                            onChange={(e) =>
                              runMutation(
                                (eng, ctx) =>
                                  eng.updateUserAccess(ctx, {
                                    userId: u.id,
                                    role: e.target.value as RoleId,
                                  }),
                                `Ролята на ${u.name} е променена.`
                              )
                            }
                          >
                            {(Object.keys(ERP_ROLES) as RoleId[]).map((rKey) => (
                              <option key={rKey} value={rKey}>{ERP_ROLES[rKey].name}</option>
                            ))}
                          </ErpCombobox>
                        </td>
                        <td><code>{u.chipId}</code> ({u.chipFreq})</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {newUserModalOpen && (
            <div className="modal-backdrop" onClick={() => setNewUserModalOpen(false)}>
              <div
                className="modal-card"
                style={{ maxWidth: 620 }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="overlay-head">
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>Регистрация на нов потребител</h3>
                    <div style={{ fontSize: 11.5, color: '#64748b' }}>
                      Създаване на служител с роля, зачислен обект и NFC чип
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setNewUserModalOpen(false)}>
                    Затвори
                  </button>
                </div>
                <div className="overlay-body">
                  <div className="form-grid">
                    <div className="form-field">
                      <label className="form-label">Три имена / Титла *</label>
                      <input
                        className="input"
                        placeholder="напр. инж. Петър Димитров"
                        value={newUserDraft.name}
                        onChange={(e) => setNewUserDraft((p) => ({ ...p, name: e.target.value }))}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Служебен имейл *</label>
                      <input
                        className="input"
                        placeholder="p.dimitrov@arteks.bg"
                        value={newUserDraft.email}
                        onChange={(e) => setNewUserDraft((p) => ({ ...p, email: e.target.value }))}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Телефон *</label>
                      <input
                        className="input"
                        value={newUserDraft.phone}
                        onChange={(e) => setNewUserDraft((p) => ({ ...p, phone: e.target.value }))}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Роля в ERP *</label>
                      <ErpCombobox
                        value={newUserDraft.role}
                        onChange={(e) =>
                          setNewUserDraft((p) => ({
                            ...p,
                            role: e.target.value as RoleId,
                            jobTitle: ERP_ROLES[e.target.value as RoleId]?.name || p.jobTitle,
                          }))
                        }
                      >
                        {(Object.keys(ERP_ROLES) as RoleId[]).map((rk) => (
                          <option key={rk} value={rk}>
                            {ERP_ROLES[rk].name}
                          </option>
                        ))}
                      </ErpCombobox>
                    </div>
                    <div className="form-field">
                      <label className="form-label">Основен обект</label>
                      <ErpCombobox
                        value={newUserDraft.primarySiteId}
                        onChange={(e) =>
                          setNewUserDraft((p) => ({ ...p, primarySiteId: e.target.value }))
                        }
                      >
                        <option value="WH-CS">WH-CS · Централен склад</option>
                        {state.sites
                          .filter((s) => !s.archived)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.code} · {s.name}
                            </option>
                          ))}
                      </ErpCombobox>
                    </div>
                    <div className="form-field">
                      <label className="form-label">NFC Чип ID</label>
                      <input
                        className="input"
                        value={newUserDraft.chipId}
                        onChange={(e) => setNewUserDraft((p) => ({ ...p, chipId: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                    <button type="button" className="btn" onClick={() => setNewUserModalOpen(false)}>
                      Отказ
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !newUserDraft.name.trim() || !newUserDraft.email.trim()}
                      onClick={async () => {
                        const created = await runMutation(
                          (eng, ctx) =>
                            eng.createUser(ctx, {
                              name: newUserDraft.name.trim(),
                              email: newUserDraft.email.trim(),
                              phone: newUserDraft.phone.trim(),
                              role: newUserDraft.role,
                              jobTitle: newUserDraft.jobTitle.trim() || ERP_ROLES[newUserDraft.role].name,
                              department: newUserDraft.department.trim() || 'Строителство и ПТО',
                              primarySiteId: newUserDraft.primarySiteId,
                              assignedSiteIds: [newUserDraft.primarySiteId],
                              chipId: newUserDraft.chipId.trim() || `NFC-1356-${Date.now().toString().slice(-4)}`,
                              chipFreq: '13.56 MHz',
                              deviceType: ERP_ROLES[newUserDraft.role].device,
                              employmentStatus: 'active',
                              active: true,
                            }),
                          `Потребител ${newUserDraft.name.trim()} е добавен успешно.`
                        );
                        if (created) {
                          setNewUserModalOpen(false);
                          setNewUserDraft((p) => ({ ...p, name: '', email: '' }));
                        }
                      }}
                    >
                      Създай потребител
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
       * 3) „АДМИНИСТРАЦИЯ -> НАСТРОЙКИ“ (adm_settings): ПЪЛЕН 5-ТАБОВ АДМИН ЦЕНТЪР
       * ==================================================================== */}
      {(showSettings && (subTab === 'adm_settings' || (showAllAdm && admCfgTab === 'modules'))) && (
        <div className="panel" style={{ border: '1.5px solid var(--erp-cobalt)' }}>
          <div
            style={{
              padding: '10px 14px',
              background: '#f4f8fd',
              borderBottom: '1px solid #cbddef',
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              alignItems: 'center',
            }}
          >
            {[
              { key: 'company' as const, label: '1. Фирмен профил' },
              { key: 'taxes' as const, label: '2. Данъци, ДДС и Внос' },
              ...(canSeeThresholdsTab
                ? [{ key: 'thresholds' as const, label: '3. Контролни прагове и лимити' }]
                : []),
              { key: 'numbering' as const, label: '4. Номерация и бизнес правила' },
              { key: 'integrations' as const, label: '5. Интеграции, AI и Модули' },
            ].map((tb) => (
              <button
                key={tb.key}
                type="button"
                className={`tab-pill ${settingsSubTab === tb.key ? 'active' : ''}`}
                onClick={() => setSettingsSubTab(tb.key)}
              >
                {tb.label}
              </button>
            ))}
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* ТАБ 1: ФИРМЕН ПРОФИЛ */}
            {settingsSubTab === 'company' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ fontSize: 12.5, color: '#475569' }}>
                  Официални реквизити на дружеството — използват се автоматично като източник за PDF бланки на документи и счетоводни експорти.
                </div>
                <div className="form-grid">
                  <div className="form-field">
                    <label className="form-label">Пълно наименование на дружеството *</label>
                    <input
                      className="input"
                      value={companyForm.legalName}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, legalName: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">ЕИК / БУЛСТАТ *</label>
                    <input
                      className="input"
                      value={companyForm.eik}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, eik: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Регистрация по ЗДДС</label>
                    <ErpCombobox
                      searchable={false}
                      value={companyForm.vatRegistered ? 'yes' : 'no'}
                      onChange={(e) =>
                        setCompanyForm((p) => ({ ...p, vatRegistered: e.target.value === 'yes' }))
                      }
                    >
                      <option value="yes">Да — Регистрирано по ЗДДС</option>
                      <option value="no">Не — Без регистрация по ЗДДС</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field">
                    <label className="form-label">ДДС № (ИН по ЗДДС)</label>
                    <input
                      className="input"
                      disabled={!companyForm.vatRegistered}
                      value={companyForm.vatNumber}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, vatNumber: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">МОЛ (Управител / Изп. директор)</label>
                    <input
                      className="input"
                      value={companyForm.molName}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, molName: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Основна валута</label>
                    <ErpCombobox
                      searchable={false}
                      value={companyForm.baseCurrency}
                      onChange={() => setCompanyForm((p) => ({ ...p, baseCurrency: 'EUR' }))}
                    >
                      <option value="EUR">EUR (€) — Евро</option>
                    </ErpCombobox>
                  </div>
                  <div className="form-field full">
                    <label className="form-label">Седалище и адрес на управление</label>
                    <input
                      className="input"
                      value={companyForm.registeredAddress}
                      onChange={(e) =>
                        setCompanyForm((p) => ({ ...p, registeredAddress: e.target.value }))
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Основна обслужваща банка</label>
                    <input
                      className="input"
                      value={companyForm.bankName}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, bankName: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">IBAN</label>
                    <input
                      className="input"
                      style={{ fontFamily: 'monospace' }}
                      value={companyForm.iban}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, iban: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">BIC код</label>
                    <input
                      className="input"
                      style={{ fontFamily: 'monospace' }}
                      value={companyForm.bic}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, bic: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Контактен имейл</label>
                    <input
                      className="input"
                      value={companyForm.email}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, email: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">Контактен телефон</label>
                    <input
                      className="input"
                      value={companyForm.phone}
                      onChange={(e) => setCompanyForm((p) => ({ ...p, phone: e.target.value }))}
                    />
                  </div>
                </div>
                {can('update_settings', 10) && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !companyForm.legalName.trim() || !companyForm.eik.trim()}
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateGlobalSettings(ctx, {
                              companyName: companyForm.legalName.trim(),
                              companyProfile: companyForm,
                            }),
                          'Фирменият профил е запазен успешно в системните настройки.'
                        )
                      }
                    >
                      <ErpIcon name="check" size={14} />
                      <span>Запази фирмен профил</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ТАБ 2: ДАНЪЦИ, ДДС И ВНОС */}
            {settingsSubTab === 'taxes' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontSize: 12.5, color: '#475569' }}>
                    Активните данъчни режими и ставки се зареждат автоматично във формите за Входяща фактура, Заприхождаване и ЗДДС счетоводен експорт.
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => setAddRegimeOpen((v) => !v)}
                  >
                    + Добави данъчен режим
                  </button>
                </div>

                {addRegimeOpen && (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 9,
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: 12.5, color: '#0f294a' }}>
                      Нов данъчен / митнически режим
                    </div>
                    <div className="form-grid">
                      <div className="form-field">
                        <label className="form-label">Наименование на режима *</label>
                        <input
                          className="input"
                          placeholder="напр. Специален внос оборудване извън ЕС"
                          value={newRegimeDraft.label}
                          onChange={(e) => setNewRegimeDraft((p) => ({ ...p, label: e.target.value }))}
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Кратък етикет за фактура *</label>
                        <input
                          className="input"
                          placeholder="напр. 0% Спец. внос"
                          value={newRegimeDraft.shortLabel}
                          onChange={(e) => setNewRegimeDraft((p) => ({ ...p, shortLabel: e.target.value }))}
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Код за счетоводен експорт *</label>
                        <input
                          className="input"
                          placeholder="напр. ЕАД-СПЕЦ"
                          value={newRegimeDraft.accountingCode}
                          onChange={(e) =>
                            setNewRegimeDraft((p) => ({ ...p, accountingCode: e.target.value }))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">ДДС ставка по фактура (%)</label>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={100}
                          step="0.5"
                          value={newRegimeDraft.vatRatePct}
                          onChange={(e) =>
                            setNewRegimeDraft((p) => ({ ...p, vatRatePct: e.target.value }))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Митническо ДДС по ЕАД (%)</label>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={100}
                          value={newRegimeDraft.customsVatPct}
                          onChange={(e) =>
                            setNewRegimeDraft((p) => ({ ...p, customsVatPct: e.target.value }))
                          }
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Базов % мито / такси</label>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={100}
                          step="0.1"
                          value={newRegimeDraft.customsDutyPct}
                          onChange={(e) =>
                            setNewRegimeDraft((p) => ({ ...p, customsDutyPct: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => setAddRegimeOpen(false)}>
                        Отказ
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={!newRegimeDraft.label.trim()}
                        onClick={() => {
                          const idSlug = `custom_${Date.now().toString().slice(-6)}`;
                          const rateNum = Math.max(0, Number(newRegimeDraft.vatRatePct || 0));
                          const nextItem: ErpTaxRegimeConfig = {
                            id: idSlug,
                            label: newRegimeDraft.label.trim(),
                            shortLabel: newRegimeDraft.shortLabel.trim() || `${rateNum}% ДДС`,
                            accountingCode: newRegimeDraft.accountingCode.trim() || 'ЗДДС-ДОП',
                            vatRatePct: rateNum,
                            customsVatPct: Math.max(0, Number(newRegimeDraft.customsVatPct || 0)),
                            customsDutyPct: Math.max(0, Number(newRegimeDraft.customsDutyPct || 0)),
                            active: true,
                          };
                          setTaxRegimesDraft((prev) => [...prev, nextItem]);
                          setAddRegimeOpen(false);
                          setNewRegimeDraft({
                            label: '',
                            shortLabel: '',
                            accountingCode: '',
                            vatRatePct: '20',
                            customsVatPct: '0',
                            customsDutyPct: '0',
                          });
                        }}
                      >
                        Добави в таблицата
                      </button>
                    </div>
                  </div>
                )}

                <div className="table-wrap" style={{ overflowX: 'auto' }}>
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th style={{ minWidth: 250 }}>Данъчен режим по ЗДДС / Внос</th>
                        <th style={{ width: 95 }}>ДДС (%)</th>
                        <th style={{ width: 135 }}>Счетов. код</th>
                        <th style={{ minWidth: 240 }}>Параметри за ВОП (чл. 117) / ЕАД Внос</th>
                        <th style={{ width: 115 }}>Статус</th>
                      </tr>
                    </thead>
                    <tbody>
                      {taxRegimesDraft.map((reg, idx) => (
                        <tr key={reg.id}>
                          <td>
                            <div style={{ fontWeight: 700, color: '#0f294a' }}>{reg.label}</div>
                            <div style={{ fontSize: 11, color: '#64748b' }}>Етикет: {reg.shortLabel}</div>
                          </td>
                          <td>
                            <input
                              className="input"
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              style={{ width: 78, height: 30, textAlign: 'right', fontWeight: 700 }}
                              value={reg.vatRatePct}
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value || 0));
                                setTaxRegimesDraft((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, vatRatePct: val } : x))
                                );
                              }}
                            />
                          </td>
                          <td>
                            <input
                              className="input"
                              style={{ width: 120, height: 30, fontFamily: 'monospace', fontSize: 12 }}
                              value={reg.accountingCode}
                              onChange={(e) => {
                                const val = e.target.value;
                                setTaxRegimesDraft((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, accountingCode: val } : x))
                                );
                              }}
                            />
                          </td>
                          <td>
                            {reg.id === '0_eu_vop' || reg.selfAssessProtocol117 !== undefined ? (
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(reg.selfAssessProtocol117)}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setTaxRegimesDraft((prev) =>
                                      prev.map((x, i) =>
                                        i === idx ? { ...x, selfAssessProtocol117: checked } : x
                                      )
                                    );
                                  }}
                                />
                                <span>Самоначисляване по протокол чл. 117 (20%)</span>
                              </label>
                            ) : reg.id === '0_third_country_import' || (reg.customsVatPct ?? 0) > 0 || (reg.customsDutyPct ?? 0) > 0 ? (
                              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 11.5 }}>
                                <span>ЕАД ДДС %:</span>
                                <input
                                  className="input"
                                  type="number"
                                  style={{ width: 62, height: 28 }}
                                  value={reg.customsVatPct ?? 20}
                                  onChange={(e) => {
                                    const v = Math.max(0, Number(e.target.value || 0));
                                    setTaxRegimesDraft((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, customsVatPct: v } : x))
                                    );
                                  }}
                                />
                                <span>Мито/такси %:</span>
                                <input
                                  className="input"
                                  type="number"
                                  step="0.1"
                                  style={{ width: 62, height: 28 }}
                                  value={reg.customsDutyPct ?? 3.5}
                                  onChange={(e) => {
                                    const v = Math.max(0, Number(e.target.value || 0));
                                    setTaxRegimesDraft((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, customsDutyPct: v } : x))
                                    );
                                  }}
                                />
                              </div>
                            ) : (
                              <span style={{ fontSize: 11.5, color: '#64748b' }}>Стандартно ЗДДС третиране</span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className={`btn btn-sm ${reg.active ? 'btn-primary' : ''}`}
                              onClick={() =>
                                setTaxRegimesDraft((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, active: !x.active } : x))
                                )
                              }
                            >
                              {reg.active ? 'Активен' : 'Неактивен'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div
                  style={{
                    padding: 12,
                    borderRadius: 9,
                    background: '#f8fafc',
                    border: '1px solid #dbe4ef',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 12.5, color: '#0f294a', marginBottom: 10 }}>
                    Допълнителни финансови и счетоводни параметри
                  </div>
                  <div className="form-grid">
                    <div className="form-field">
                      <label className="form-label">Базов срок на падеж по фактури (дни)</label>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        value={defaultPayTermsDays}
                        onChange={(e) => setDefaultPayTermsDays(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Ценови режим по подразбиране</label>
                      <ErpCombobox
                        searchable={false}
                        value={defaultInvPriceMode}
                        onChange={(e) => setDefaultInvPriceMode(e.target.value as InvoicePriceMode)}
                      >
                        <option value="excl_vat">Без ДДС (Данъчна основа)</option>
                        <option value="incl_vat">С включен ДДС (Брутна сума)</option>
                      </ErpCombobox>
                    </div>
                    <div className="form-field">
                      <label className="form-label">Разделител за счетоводен CSV експорт</label>
                      <ErpCombobox
                        searchable={false}
                        value={csvDelimiter}
                        onChange={(e) => setCsvDelimiter(e.target.value as ';' | ',')}
                      >
                        <option value=";">Точка и запетая (;) · UTF-8 BOM за БГ Excel / счетоводство</option>
                        <option value=",">Запетая (,) · Стандартен CSV</option>
                      </ErpCombobox>
                    </div>
                  </div>
                </div>

                {can('update_settings', 10) && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateGlobalSettings(ctx, {
                              taxRegimes: taxRegimesDraft,
                              defaultPaymentTermsDays: Math.max(0, Number(defaultPayTermsDays || 30)),
                              defaultInvoicePriceMode: defaultInvPriceMode,
                              accountingCsvDelimiter: csvDelimiter,
                            }),
                          'Данъчните режими, ДДС ставките и параметрите за внос са запазени успешно.'
                        )
                      }
                    >
                      <ErpIcon name="check" size={14} />
                      <span>Запази данъци, ДДС и внос</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ТАБ 3: КОНТРОЛНИ ПРАГОВЕ И ЛИМИТИ */}
            {settingsSubTab === 'thresholds' && canSeeThresholdsTab && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="panel" style={{ border: '1px solid #cbd5e1' }}>
                  <div className="panel-head">
                    <div>
                      <span className="panel-title">Секция 1: Системни прагове и финансови лимити</span>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        Достъпно за Ръководител ОКД — всяка промяна се записва в неизменяемия одитен журнал
                      </div>
                    </div>
                  </div>
                  <div className="panel-body">
                    <div className="form-grid">
                      <div className="form-field">
                        <label className="form-label">Жълт КСС праг за предупреждение (%)</label>
                        <input className="input" type="number" value={warnPct} onChange={(e) => setWarnPct(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Червен КСС праг за блокиране (%)</label>
                        <input className="input" type="number" value={blockPct} onChange={(e) => setBlockPct(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Макс. лимит за покупка в брой (€)</label>
                        <input className="input" type="number" value={cashLim} onChange={(e) => setCashLim(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Допустимо отклонение при Тройна сверка (€)</label>
                        <input className="input" type="number" value={tolEur} onChange={(e) => setTolEur(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Праг еднократен ремонт на ДМА (% от цена)</label>
                        <input className="input" type="number" value={dmaSinglePct} onChange={(e) => setDmaSinglePct(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Праг общи ремонти на ДМА (% от цена)</label>
                        <input className="input" type="number" value={dmaTotalPct} onChange={(e) => setDmaTotalPct(e.target.value)} />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Хоризонт на Прогнозен радар (дни)</label>
                        <input className="input" type="number" value={radarDays} onChange={(e) => setRadarDays(e.target.value)} />
                      </div>
                      <div className="form-field" style={{ display: 'flex', alignItems: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() =>
                            runMutation(
                              (eng, ctx) =>
                                eng.updateGlobalSettings(ctx, {
                                  kssWarnThresholdPct: Number(warnPct),
                                  kssBlockThresholdPct: Number(blockPct),
                                  cashPurchaseLimitEur: Number(cashLim),
                                  threeWayToleranceEur: Number(tolEur),
                                  dmaSingleRepairMaxPct: Number(dmaSinglePct),
                                  dmaTotalRepairMaxPct: Number(dmaTotalPct),
                                  radarHorizonDays: Number(radarDays),
                                }),
                              'Системните контролни прагове и лимити са запазени в Журнала.'
                            )
                          }
                        >
                          <ErpIcon name="check" size={14} />
                          <span>Запази прагове и лимити</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="panel" style={{ border: '1px solid #cbd5e1' }}>
                  <div className="panel-head">
                    <span className="panel-title">
                      Секция 2: Режим на КСС лимити по строителни обекти (OBJ-001 до OBJ-004)
                    </span>
                  </div>
                  <div className="table-wrap" style={{ overflowX: 'auto' }}>
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Обект</th>
                          <th>Технически ръководител</th>
                          <th>Домакин приобектов склад</th>
                          <th>Общ бюджет (€)</th>
                          <th>Режим на КСС лимита</th>
                          <th>Действие</th>
                        </tr>
                      </thead>
                      <tbody>
                        {state.sites.filter((s) => !s.archived).map((s) => {
                          const contacts = resolveSiteResponsibleContacts(state, s.id);
                          return (
                            <tr
                              key={s.id}
                              className="clickable-row"
                              style={{ cursor: 'pointer' }}
                              onClick={() => setDrawer({ kind: 'site', id: s.id })}
                            >
                              <td>
                                <div className="erp-item-title">{s.name}</div>
                                <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--erp-muted)' }}>
                                  {s.code} · Склад {contacts.warehouseCode}
                                </div>
                              </td>
                              <td>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                                  {contacts.technicalManager.name}
                                </div>
                                <a
                                  href={`tel:${contacts.technicalManager.phone.replace(/\s+/g, '')}`}
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 600 }}
                                >
                                  {contacts.technicalManager.phone}
                                </a>
                              </td>
                              <td>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                                  {contacts.storekeeper.name}
                                </div>
                                <a
                                  href={`tel:${contacts.storekeeper.phone.replace(/\s+/g, '')}`}
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 600 }}
                                >
                                  {contacts.storekeeper.phone}
                                </a>
                              </td>
                              <td>
                                <strong>{fmtScopedEur(s.budgetEur, canSeePrices)}</strong>
                              </td>
                              <td>
                                <span className={`badge ${s.limitMode === 'hard' ? 'red' : 'blue'}`}>
                                  {s.limitMode === 'hard'
                                    ? 'Твърд (блокиране при 100%)'
                                    : 'Мек (предупреждение)'}
                                </span>
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'nowrap' }}>
                                  <button
                                    type="button"
                                    className={`btn btn-sm ${s.limitMode === 'hard' ? '' : 'btn-primary'}`}
                                    onClick={() =>
                                      runMutation(
                                        (eng, ctx) =>
                                          eng.updateSiteConfig(ctx, {
                                            siteId: s.id,
                                            limitMode: s.limitMode === 'hard' ? 'soft' : 'hard',
                                          }),
                                        `Режимът на обект ${s.name} е променен на ${s.limitMode === 'hard' ? 'Мек (предупреждение)' : 'Твърд (блокиране при 100%)'}.`
                                      )
                                    }
                                  >
                                    Превключи на {s.limitMode === 'hard' ? 'Мек' : 'Твърд'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => setDrawer({ kind: 'site', id: s.id })}
                                  >
                                    Картон
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ТАБ 4: НОМЕРАЦИЯ И БИЗНЕС ПРАВИЛА */}
            {settingsSubTab === 'numbering' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ fontSize: 12.5, color: '#475569' }}>
                  Конфигуриране на префиксите за единната автоматична номенклатурна и документна номерация и оперативните бизнес правила.
                </div>

                <div className="table-wrap" style={{ overflowX: 'auto' }}>
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Номенклатура / Документ</th>
                        <th style={{ width: 150 }}>Префикс</th>
                        <th>Режим на брояча</th>
                        <th>Примерен генериран номер в реално време</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          { key: 'site', label: 'Строителни обекти', mode: 'Пореден (3 цифри)', sampleFn: (p: string) => `${p || 'OBJ'}-005` },
                          { key: 'warehouse', label: 'Приобектови складове', mode: 'Пореден (3 цифри)', sampleFn: (p: string) => `${p || 'WH'}-005` },
                          { key: 'request', label: 'Заявки за материали от обект', mode: 'Годишно нулиране', sampleFn: (p: string) => `${p || 'ЗП'}-2026-0042` },
                          { key: 'order', label: 'Поръчки за доставка', mode: 'Годишно нулиране', sampleFn: (p: string) => `${p || 'ПОР'}-2026-0315` },
                          { key: 'delivery', label: 'Приемане на доставки (Рампа / Склад)', mode: 'Годишно нулиране', sampleFn: (p: string) => `${p || 'ДОС'}-2026-0128` },
                          { key: 'invoice', label: 'Входящи фактури (вътрешен №)', mode: 'Непрекъснат (10 цифри)', sampleFn: (p: string) => `${p || 'Ф'}-0000001185` },
                          { key: 'act19', label: 'Протоколи Образец 19', mode: 'Годишно нулиране', sampleFn: (p: string) => `${p || 'А19'}-2026-0044` },
                          { key: 'supplier', label: 'Доставчици', mode: 'Пореден (4 цифри)', sampleFn: (p: string) => `${p || 'SUP'}-0012` },
                          { key: 'subcontractor', label: 'Подизпълнители', mode: 'Пореден (4 цифри)', sampleFn: (p: string) => `${p || 'SUB'}-0009` },
                          { key: 'dma', label: 'ДМА / Машини и инвентар', mode: 'По категория (4 цифри)', sampleFn: (p: string) => `${p || 'DMA'}-MCH-0014` },
                        ] as Array<{
                          key: keyof ErpNumberingPrefixes;
                          label: string;
                          mode: string;
                          sampleFn: (p: string) => string;
                        }>
                      ).map((row) => (
                        <tr key={row.key}>
                          <td style={{ fontWeight: 700 }}>{row.label}</td>
                          <td>
                            <input
                              className="input"
                              style={{ width: 120, height: 30, fontFamily: 'monospace', fontWeight: 700 }}
                              value={numPrefixesDraft[row.key]}
                              onChange={(e) => {
                                const val = e.target.value.toUpperCase().replace(/\s+/g, '');
                                setNumPrefixesDraft((prev) => ({ ...prev, [row.key]: val }));
                              }}
                            />
                          </td>
                          <td style={{ fontSize: 12, color: '#64748b' }}>{row.mode}</td>
                          <td>
                            <code
                              style={{
                                padding: '3px 8px',
                                borderRadius: 6,
                                background: '#eff6ff',
                                color: '#1e3a8a',
                                fontWeight: 700,
                              }}
                            >
                              {row.sampleFn(numPrefixesDraft[row.key])}
                            </code>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div
                  style={{
                    padding: 14,
                    borderRadius: 9,
                    background: '#f8fafc',
                    border: '1px solid #dbe4ef',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: 13, color: '#0f294a' }}>
                    Оперативни бизнес правила и автоматичен контрол
                  </div>
                  <div className="form-grid">
                    <div className="form-field">
                      <label className="form-label">Праг за задължителна оферта при поръчка (€)</label>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        value={offerReqThreshold}
                        onChange={(e) => setOfferReqThreshold(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Хартиен оригинал преди банково плащане</label>
                      <button
                        type="button"
                        className={`btn btn-sm ${reqPhysOriginal ? 'btn-primary' : ''}`}
                        style={{ height: 34, justifyContent: 'center' }}
                        onClick={() => setReqPhysOriginal((v) => !v)}
                      >
                        {reqPhysOriginal
                          ? 'ВКЛЮЧЕНО — Изисква се получен оригинал (Фаза 2)'
                          : 'ИЗКЛЮЧЕНО — Позволява плащане по оперативен скан'}
                      </button>
                    </div>
                    <div className="form-field">
                      <label className="form-label">Автоматично задържане на плащане при рекламация</label>
                      <button
                        type="button"
                        className={`btn btn-sm ${autoHoldClaim ? 'btn-primary' : ''}`}
                        style={{ height: 34, justifyContent: 'center' }}
                        onClick={() => setAutoHoldClaim((v) => !v)}
                      >
                        {autoHoldClaim
                          ? 'ВКЛЮЧЕНО — Блокира фактура при активна рекламация / разлика'
                          : 'ИЗКЛЮЧЕНО — Само информационен сигнал'}
                      </button>
                    </div>
                  </div>
                </div>

                {can('update_settings', 10) && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        runMutation(
                          (eng, ctx) =>
                            eng.updateGlobalSettings(ctx, {
                              numberingPrefixes: numPrefixesDraft,
                              orderOfferRequiredThresholdEur: Math.max(0, Number(offerReqThreshold || 1000)),
                              requirePhysicalOriginalBeforeBankPay: reqPhysOriginal,
                              autoHoldPaymentOnActiveClaim: autoHoldClaim,
                            }),
                          'Префиксите за номериране и оперативните бизнес правила са запазени.'
                        )
                      }
                    >
                      <ErpIcon name="check" size={14} />
                      <span>Запази номерация и правила</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ТАБ 5: ИНТЕГРАЦИИ, AI И МОДУЛИ */}
            {settingsSubTab === 'integrations' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <GeminiAiSettingsPanel />

                <div className="grid-2" style={{ gap: 12 }}>
                  {[
                    {
                      key: 'fuelModuleEnabled' as const,
                      title: 'Гориво и Пътни листове за механизация',
                      desc: 'Следене на зареждания, разходни норми л/моточас и GPS сверка при зареждане.',
                      val: Boolean(state.settings.fuelModuleEnabled),
                    },
                    {
                      key: 'concreteTripleVerifyEnabled' as const,
                      title: 'Тройна верификация на Бетон (GPS + Кантар + Марка)',
                      desc: 'Автоматично засичане на кантарна бележка от бетонов възел, GPS геозона и кубчета за проба.',
                      val: Boolean(state.settings.concreteTripleVerifyEnabled),
                    },
                    {
                      key: 'aiOcrEnabled' as const,
                      title: 'AI разчитане на документи (Gemini API)',
                      desc: 'Реално разчитане на сканирани фактури, разписки, оферти, договори и КСС със задължително потвърждение от оператор.',
                      val: state.settings.aiOcrEnabled !== false,
                    },
                    {
                      key: 'bufferModuleEnabled' as const,
                      title: 'Свободен буфер и обратна логистика на отворени ролки',
                      desc: 'Приемане на неизразходвани материали и отворени макари от обектите без двойно изписване.',
                      val: state.settings.bufferModuleEnabled !== false,
                    },
                    {
                      key: 'anprCamerasEnabled' as const,
                      title: 'Портални камери и видео-контрол на периметъра',
                      desc: 'Автоматична проверка на регистрационни номера и товари на порталните бариери.',
                      val: state.settings.anprCamerasEnabled !== false,
                    },
                  ].map((m) => (
                    <div
                      key={m.key}
                      style={{
                        padding: 14,
                        borderRadius: 10,
                        border: '1px solid var(--erp-border)',
                        background: m.val ? '#f4f9ff' : '#f8fafc',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--erp-navy)' }}>{m.title}</div>
                        <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 3 }}>{m.desc}</div>
                      </div>
                      <button
                        type="button"
                        className={`btn btn-sm ${m.val ? 'btn-primary' : ''}`}
                        onClick={() =>
                          runMutation(
                            (eng, ctx) => eng.updateGlobalSettings(ctx, { [m.key]: !m.val }),
                            `Настройката за „${m.title}“ е променена на ${!m.val ? 'ВКЛЮЧЕНА' : 'ИЗКЛЮЧЕНА'}.`
                          )
                        }
                      >
                        {m.val ? 'АКТИВЕН (ВКЛ)' : 'ИЗКЛЮЧЕН'}
                      </button>
                    </div>
                  ))}
                </div>

                {/* Защитено управление на Демо / Реален режим */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: 13.5, color: '#0f294a' }}>
                    Управление на средата: {state.settings.mode === 'live' ? 'РЕАЛЕН РЕЖИМ' : 'ДЕМО РЕЖИМ'} (Цикъл №{state.settings.demoEpoch})
                  </div>
                  {(() => {
                    const allTracked = [
                      ...state.sites,
                      ...state.dmaAssets,
                      ...state.requests,
                      ...state.orders,
                      ...state.deliveries,
                      ...state.invoices,
                      ...state.act19List,
                    ];
                    const seedCnt = allTracked.filter((x) => !x.recordOrigin || x.recordOrigin === 'seed').length;
                    const testCnt = allTracked.filter((x) => x.recordOrigin === 'demo_test').length;
                    const liveCnt = allTracked.filter((x) => x.recordOrigin === 'live').length;
                    return (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                        <span className="badge slate">Начални демо данни: {seedCnt}</span>
                        <span className="badge amber">Тестови операции: {testCnt}</span>
                        <span className="badge green">Реални записи: {liveCnt}</span>
                      </div>
                    );
                  })()}
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                    Нулирането на тестовите данни изчиства единствено тестовите операции и възстановява демонстрационните данни. Всички реални записи остават напълно защитени.
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {can('update_settings', 10) && (
                      <button
                        type="button"
                        className={`btn btn-sm ${state.settings.mode === 'demo' ? 'btn-primary' : ''}`}
                        onClick={() =>
                          runMutation(
                            (eng, ctx) =>
                              eng.updateGlobalSettings(ctx, {
                                mode: (state.settings.mode === 'demo' ? 'live' : 'demo') as SystemMode,
                              }),
                            'Режимът на системата е променен.'
                          )
                        }
                      >
                        Превключи на {state.settings.mode === 'demo' ? 'РЕАЛЕН' : 'ДЕМО'} режим
                      </button>
                    )}
                    {can('update_settings', 10) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ background: '#16805c', borderColor: '#16805c' }}
                        disabled={busy}
                        onClick={async () => {
                          const res = await runMutation(
                            (eng, ctx) => eng.backfillAvigeaAndExtendedCatalog(ctx),
                            'Дозареждането на Сграда Авигея и разширената номенклатура приключи успешно.'
                          );
                          if (res) {
                            showToast(
                              res.totalAdded > 0
                                ? `Дозаредени ${res.totalAdded} записа (обекти: +${res.addedSites}, материали: +${res.addedMaterials}, речник: +${res.addedMappings}).`
                                : 'Сграда Авигея и разширената номенклатура вече са актуални в базата.',
                              'ok'
                            );
                          }
                        }}
                      >
                        + Дозареди Сграда Авигея и разширената номенклатура
                      </button>
                    )}
                    {can('reset_demo', 10) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() =>
                          runMutation(
                            (eng, ctx) => eng.resetDemoData(ctx),
                            'Тестовите операции са нулирани; реалните записи са запазени.'
                          )
                        }
                      >
                        Нулирай само Демо / Тест данни
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showImport && (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {isOwnerUser && (
          <div className="panel">
            <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <span className="panel-title">Начално зареждане на Централен склад (Църна маца)</span>
                <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 2 }}>
                  Само за собственика: преименува склада, занулява тестовите наличности в него, добавя номенклатурата и изнася предните номера като баркод
                </div>
              </div>
              <span className="badge blue">Склад: WH-CS</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ fontSize: 12.5, fontWeight: 700, color: '#0f294a' }}>
                  Име на централния склад:
                </label>
                <input
                  type="text"
                  className="input"
                  style={{ minWidth: 260 }}
                  value={openingWhName}
                  onChange={(e) => setOpeningWhName(e.target.value)}
                  placeholder="Централен склад Църна маца"
                />
              </div>

              <ErpUniversalUploadDropzone
                compact
                accept={ACCEPT_ALL_BUSINESS_DOCS}
                onFileSelected={(f) => void handleOpeningStockFile(f)}
                buttonLabel="Качи Excel справка за наличност (.xlsx / .xls)"
                subLabel="Машините с номер отпред стават ДМА / Инвентар с номера след името и като баркод; радиаторите с № запазват баркод №..."
              />

              {openingParsed && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {openingFileName && <span className="badge slate">{openingFileName}</span>}
                    <span className="badge green">Артикули: {openingParsed.items.length}</span>
                    <span className="badge blue">С баркод: {openingParsed.numberedCount}</span>
                    <span className="badge slate">Машини (ДМА): {openingParsed.dmaCount}</span>
                    <span className="badge green">
                      Общо к-во: {openingParsed.totalQty.toLocaleString('bg-BG')}
                    </span>
                    {openingParsed.skipped.length > 0 && (
                      <span className="badge amber">Пропуснати: {openingParsed.skipped.length}</span>
                    )}
                  </div>

                  <div style={{ maxHeight: 190, overflowY: 'auto', background: '#fff', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    <table className="erp-table" style={{ fontSize: 11.5 }}>
                      <thead>
                        <tr>
                          <th>Наименование в ЕРП</th>
                          <th>Вид</th>
                          <th>Баркод</th>
                          <th>Мярка</th>
                          <th>К-во</th>
                        </tr>
                      </thead>
                      <tbody>
                        {openingParsed.items
                          .filter((it) => it.barcode)
                          .slice(0, 8)
                          .concat(openingParsed.items.filter((it) => !it.barcode).slice(0, 5))
                          .map((it) => (
                            <tr key={`op-prev-${it.rowNo}`}>
                              <td>{it.name}</td>
                              <td>{it.itemKind === 'dma' ? 'ДМА / Инвентар' : 'Стока'}</td>
                              <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{it.barcode || '-'}</td>
                              <td>{it.unit}</td>
                              <td>{it.qty}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 12, color: '#475569' }}>
                      {openingProgress
                        ? `Запис в базата: ${openingProgress.done} / ${openingProgress.total}...`
                        : openingResult
                          ? <span className="badge green">{openingResult}</span>
                          : 'Предишните тестови наличности само в този склад ще бъдат занулени.'}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || openingParsed.items.length === 0}
                      onClick={() => void confirmOpeningStockImport()}
                    >
                      Зареди {openingParsed.items.length} артикула в {openingWhName.trim() || 'Църна маца'}
                    </button>
                  </div>
                </div>
              )}

              {!openingParsed && openingResult && (
                <div>
                  <span className="badge green">{openingResult}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 3-Step Corporate Bulk Import & Templates Wizard */}
        {showImport && (() => {
          const tplSpec = getBulkImportTemplateRows(impTarget);
          const resolvedBulkSite = bulkLiveAnalysis?.resolvedSiteId
            ? state.sites.find((s) => s.id === bulkLiveAnalysis.resolvedSiteId)
            : undefined;
          return (
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <span className="panel-title">Импорт и шаблони</span>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 2 }}>
                    Масово начално зареждане или обновяване на данни от Excel / CSV в базата на Артекс ERP
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    exportRowsToXlsx(
                      'arteks_full_sites.xlsx',
                      'Обекти',
                      state.sites as unknown as Array<Record<string, unknown>>
                    )
                  }
                >
                  Експорт Обекти (.xlsx)
                </button>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* СТЪПКА 1: Избор на тип данни + Директен бутон за шаблон */}
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    background: '#f8fafc',
                    border: '1px solid #dbe4ef',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f294a' }}>
                    Стъпка 1: Избери тип данни за импорт
                  </div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 290, flex: '1 1 290px', maxWidth: 420 }}>
                      <ErpCombobox
                        className="select"
                        value={impTarget}
                        onChange={(e) => {
                          const nextTarget = e.target.value as BulkImportTarget;
                          setImpTarget(nextTarget);
                          setImpResult('');
                          if (bulkParsedDoc && bulkParsedDoc.sheets.length > 1) {
                            const pat =
                              nextTarget === 'kss'
                                ? /сурово|ксс|лимит/i
                                : nextTarget === 'materials'
                                  ? /номенклатур|материал|каталог|артикул/i
                                  : nextTarget === 'suppliers'
                                    ? /доставчиц|контрагент/i
                                    : nextTarget === 'sites'
                                      ? /обект|салд|наличност/i
                                      : /график|етап/i;
                            const foundIdx = bulkParsedDoc.sheets.findIndex((sh) => pat.test(sh.name));
                            if (foundIdx >= 0 && foundIdx !== bulkParsedDoc.activeSheetIndex) {
                              setBulkParsedDoc(
                                selectSheetFromParsedDoc(bulkParsedDoc, foundIdx, {
                                  materials: state.materials,
                                  kssMappingRules: state.kssMappingRules,
                                  suppliers: state.suppliers,
                                  sites: state.sites,
                                })
                              );
                            }
                          }
                        }}
                      >
                        <option value="materials">1. Номенклатура (Материали)</option>
                        <option value="suppliers">2. Доставчици</option>
                        <option value="kss">3. КСС Лимити</option>
                        <option value="sites">4. Обекти и салда</option>
                        <option value="schedule">5. Линеен график (.xlsx / .csv / .xml / .mpp)</option>
                      </ErpCombobox>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          exportRowsToXlsx(`${tplSpec.fileBaseName}.xlsx`, tplSpec.sheetName, tplSpec.rows);
                          showToast(`Изтеглен е готов Excel шаблон (${tplSpec.sheetName}.xlsx).`, 'ok');
                        }}
                      >
                        Изтегли готов шаблон (.xlsx)
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          exportRowsToCsv(`${tplSpec.fileBaseName}.csv`, tplSpec.rows);
                          showToast(`Изтеглен е готов CSV шаблон (${tplSpec.fileBaseName}.csv).`, 'ok');
                        }}
                      >
                        Изтегли готов шаблон (.csv)
                      </button>
                    </div>
                  </div>
                </div>

                {/* СТЪПКА 2: Една-единствена Drag & Drop зона за качване + избор на Лист при многотабов Excel */}
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    background: '#ffffff',
                    border: '1px solid #dbe4ef',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f294a' }}>
                      Стъпка 2: Качи файл (преглед без автоматичен запис преди потвърждение)
                    </div>
                    {bulkParsedDoc && bulkParsedDoc.sheets.length > 1 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 260 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#0f294a' }}>Лист:</span>
                        <ErpCombobox
                          className="select"
                          style={{ minWidth: 220 }}
                          value={String(bulkParsedDoc.activeSheetIndex)}
                          onChange={(e) => {
                            const nextIdx = Number(e.target.value);
                            const nextDoc = selectSheetFromParsedDoc(bulkParsedDoc, nextIdx, {
                              materials: state.materials,
                              kssMappingRules: state.kssMappingRules,
                              suppliers: state.suppliers,
                              sites: state.sites,
                            });
                            setBulkParsedDoc(nextDoc);
                            setImpResult('');
                            const nextSh = nextDoc.sheets[nextIdx];
                            const autoTarget = inferBulkTargetFromSheetName(
                              nextSh?.name || '',
                              nextSh?.headers || []
                            );
                            if (autoTarget) setImpTarget(autoTarget);
                          }}
                        >
                          {bulkParsedDoc.sheets.map((sh) => (
                            <option key={sh.index} value={String(sh.index)}>
                              {sh.name} ({sh.rows.length} реда)
                            </option>
                          ))}
                        </ErpCombobox>
                      </div>
                    )}
                  </div>

                  {can('import_data', 10) && (
                    <ErpUniversalUploadDropzone
                      compact
                      accept={`${ACCEPT_ALL_BUSINESS_DOCS},.xml,.mpp`}
                      onFileSelected={(f) => void handleBulkUniversalFile(f)}
                      buttonLabel="Качи или провлачи файл за импорт (.xlsx / .xls / .csv / .docx / .mpp)"
                      subLabel="При многотабов Excel изберете конкретния лист от полето „Лист:“ преди потвърждение в Стъпка 3"
                    />
                  )}

                  {bulkParsedDoc && (
                    <ErpUniversalDocViewer
                      parsedDoc={bulkParsedDoc}
                      onSelectSheet={(idx) => {
                        const nextDoc = selectSheetFromParsedDoc(bulkParsedDoc, idx, {
                          materials: state.materials,
                          kssMappingRules: state.kssMappingRules,
                          suppliers: state.suppliers,
                          sites: state.sites,
                        });
                        setBulkParsedDoc(nextDoc);
                        setImpResult('');
                        const nextSh = nextDoc.sheets[idx];
                        const autoTarget = inferBulkTargetFromSheetName(
                          nextSh?.name || '',
                          nextSh?.headers || []
                        );
                        if (autoTarget) setImpTarget(autoTarget);
                      }}
                      minHeight={190}
                    />
                  )}
                </div>

                {/* СТЪПКА 3: Преглед на мапнатите колони и Потвърждение */}
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    background: '#f4f8fd',
                    border: '1px solid #cbddef',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f294a' }}>
                        Стъпка 3: Преглед и потвърждение
                      </div>
                      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                        Автоматичен мапинг на български и системни заглавия на колони към базата на Артекс ERP
                      </div>
                    </div>

                    {bulkLiveAnalysis && (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className={`badge ${bulkLiveAnalysis.validCount > 0 ? 'green' : 'amber'}`}>
                          Готови за импорт: {bulkLiveAnalysis.validCount} валидни реда
                        </span>
                        {bulkLiveAnalysis.skippedCount > 0 && (
                          <span className="badge amber">
                            Пропуснати: {bulkLiveAnalysis.skippedCount}
                          </span>
                        )}
                        {(impTarget === 'kss' || impTarget === 'sites' || impTarget === 'schedule') &&
                          resolvedBulkSite && (
                            <span className="badge blue">
                              Целеви обект: {resolvedBulkSite.code} · {resolvedBulkSite.name}
                            </span>
                          )}
                      </div>
                    )}
                  </div>

                  {bulkLiveAnalysis ? (
                    <>
                      {bulkLiveAnalysis.validCount > 0 ? (
                        <div
                          style={{
                            maxHeight: 240,
                            overflowY: 'auto',
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            borderRadius: 8,
                          }}
                        >
                          <table className="erp-table" style={{ fontSize: 11.5 }}>
                            <thead>
                              <tr>
                                {bulkLiveAnalysis.previewHeaders.map((h) => (
                                  <th key={h}>{h}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {bulkLiveAnalysis.previewRows.map((rowCells, rIdx) => (
                                <tr key={`imp-prev-${rIdx}`}>
                                  {rowCells.map((c, cIdx) => (
                                    <td
                                      key={`imp-prev-${rIdx}-${cIdx}`}
                                      style={cIdx === 0 ? { fontFamily: 'monospace', fontWeight: 700 } : undefined}
                                    >
                                      {c}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div
                          style={{
                            padding: '10px 12px',
                            borderRadius: 7,
                            background: '#fffbeb',
                            border: '1px solid #fde68a',
                            color: '#92400e',
                            fontSize: 12,
                          }}
                        >
                          <strong>Внимание — 0 валидни реда за текущия тип данни:</strong>{' '}
                          {bulkLiveAnalysis.skipReasonSummary ||
                            'Избраният лист няма съвпадащи колони с избрания тип данни.'}{' '}
                          Проверете избрания <strong>Лист</strong> в Стъпка 2 или сменете типа в Стъпка 1.
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <div>
                          {impResult && <span className={`badge ${impResultTone}`}>{impResult}</span>}
                        </div>
                        {can('import_data', 10) && (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={busy || bulkLiveAnalysis.validCount === 0}
                            onClick={() => void confirmBulkImport()}
                          >
                            Потвърди и импортирай {bulkLiveAnalysis.validCount} записа в базата
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: 12, color: '#64748b' }}>
                      Качете Excel или CSV файл в Стъпка 2, за да видите автоматично разпознатите редове и да потвърдите записа.
                      {impResult && (
                        <div style={{ marginTop: 8 }}>
                          <span className={`badge ${impResultTone}`}>{impResult}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </div>
      )}

      {/* Full-Width Responsive Mobile/Tablet 20-Point OKD Inspection Workspace */}
      {okdModalOpen && can('create_inspection', 10) && (() => {
        const applicablePoints = okdChecklist.filter((x) => x.result !== 'na');
        const passedCnt = applicablePoints.filter((x) => x.passed).length;
        const violationCnt = okdChecklist.filter((x) => !x.passed && x.result !== 'na').length;
        const naCnt = okdChecklist.filter((x) => x.result === 'na').length;
        const compliancePct =
          applicablePoints.length > 0
            ? Math.round((passedCnt / applicablePoints.length) * 100)
            : 100;
        const riskPct = Math.max(0, 100 - compliancePct);
        const scopedSites = state.sites.filter(
          (s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)
        );
        const siteContacts = resolveSiteResponsibleContacts(state, okdSiteId);
        const siteResponsibleOptions = [
          {
            id: siteContacts.technicalManager.userId || 'TM',
            name: siteContacts.technicalManager.name,
            jobTitle: siteContacts.technicalManager.jobTitle,
            phone: siteContacts.technicalManager.phone,
            roleTag: 'Технически ръководител',
          },
          {
            id: siteContacts.storekeeper.userId || 'SK',
            name: siteContacts.storekeeper.name,
            jobTitle: siteContacts.storekeeper.jobTitle,
            phone: siteContacts.storekeeper.phone,
            roleTag: 'Домакин приобектов склад',
          },
          ...state.users
            .filter(
              (u) =>
                u.active !== false &&
                u.id !== siteContacts.technicalManager.userId &&
                u.id !== siteContacts.storekeeper.userId &&
                ['site_manager', 'storekeeper', 'cs', 'tpo', 'okd'].includes(u.role)
            )
            .map((u) => ({
              id: u.id,
              name: u.name,
              jobTitle: u.jobTitle || u.department,
              phone: u.phone || '+359 888 100 001',
              roleTag: ERP_ROLES[u.role]?.shortName || u.role,
            })),
        ];

        const sectionGroups = Array.from(
          new Set(
            okdChecklist.map(
              (it) => it.section || '1. Складиране и съхранение (5 точки)'
            )
          )
        );

        const updatePointResult = (idx: number, nextResult: InspectionItemResult) => {
          setOkdChecklist((prev) =>
            prev.map((row, i) => {
              if (i !== idx) return row;
              const isPassed = nextResult === 'ok' || nextResult === 'na';
              return {
                ...row,
                result: nextResult,
                passed: isPassed,
                severity: !isPassed ? row.severity || 'medium' : row.severity,
                responsibleName:
                  !isPassed && !row.responsibleName
                    ? siteContacts.technicalManager.name
                    : row.responsibleName,
                responsibleUserId:
                  !isPassed && !row.responsibleUserId
                    ? siteContacts.technicalManager.userId
                    : row.responsibleUserId,
                responsiblePhone:
                  !isPassed && !row.responsiblePhone
                    ? siteContacts.technicalManager.phone
                    : row.responsiblePhone,
                deadline: !isPassed && !row.deadline ? '2026-11-28' : row.deadline,
                prescriptionStatus: !isPassed ? 'open' : row.prescriptionStatus,
              };
            })
          );
        };

        return (
          <div className="erp-okd-inspection-workspace">
            <div className="erp-okd-insp-head">
              <div>
                <div style={{ fontSize: 16, fontWeight: 800 }}>
                  Нова ОКД инспекция на обект · 20-точков строителен чеклист
                </div>
                <div style={{ fontSize: 12, opacity: 0.88, marginTop: 2 }}>
                  Адаптиран за мобилен телефон и таблет на терен — нарушенията автоматично създават предписание и аларма
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className={`badge ${compliancePct >= 85 ? 'green' : compliancePct >= 70 ? 'amber' : 'red'}`}>
                  Съответствие: {compliancePct}%
                </span>
                <span className={`badge ${riskPct >= 25 ? 'red' : riskPct > 0 ? 'amber' : 'green'}`}>
                  Риск индекс: {riskPct}%
                </span>
                <span className="badge green">Изрядни: {passedCnt}</span>
                <span className={`badge ${violationCnt > 0 ? 'red' : 'slate'}`}>
                  Нарушения: {violationCnt}
                </span>
                {naCnt > 0 && <span className="badge slate">Н/П: {naCnt}</span>}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: '#ffffff', color: '#0f294a', fontWeight: 700 }}
                  onClick={() => setOkdModalOpen(false)}
                >
                  ← Затвори
                </button>
              </div>
            </div>

            <div className="erp-okd-insp-toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: 1 }}>
                <div style={{ minWidth: 230 }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 3 }}>
                    Строителен обект за ревизия *
                  </label>
                  <ErpCombobox
                    value={okdSiteId}
                    onChange={(e) => {
                      const nextSiteId = e.target.value;
                      setOkdSiteId(nextSiteId);
                      const nextContacts = resolveSiteResponsibleContacts(state, nextSiteId);
                      setOkdChecklist((prev) =>
                        prev.map((item) => ({
                          ...item,
                          responsibleName: nextContacts.technicalManager.name,
                          responsibleUserId: nextContacts.technicalManager.userId,
                          responsiblePhone: nextContacts.technicalManager.phone,
                        }))
                      );
                    }}
                  >
                    {scopedSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </ErpCombobox>
                </div>

                {/* Live Site Responsible Contacts Box (Single Source of Truth from state.users) */}
                <div className="erp-site-contacts-box" style={{ flex: 1, minWidth: 280 }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: '#1e3a8a', textTransform: 'uppercase' }}>
                      Отговорници на обект {siteContacts.siteCode} · {siteContacts.siteName}
                    </div>
                    <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>
                      ТР: <strong>{siteContacts.technicalManager.name}</strong> · Домакин ({siteContacts.warehouseCode}):{' '}
                      <strong>{siteContacts.storekeeper.name}</strong>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <a
                      className="erp-call-pill"
                      href={`tel:${siteContacts.technicalManager.phone.replace(/\s+/g, '')}`}
                    >
                      <ErpIcon name="user" size={13} />
                      <span>ТР: {siteContacts.technicalManager.phone}</span>
                    </a>
                    <a
                      className="erp-call-pill"
                      href={`tel:${siteContacts.storekeeper.phone.replace(/\s+/g, '')}`}
                    >
                      <ErpIcon name="warehouse" size={13} />
                      <span>Домакин: {siteContacts.storekeeper.phone}</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {sectionGroups.map((secTitle) => {
                const secItems = okdChecklist
                  .map((item, globalIdx) => ({ item, globalIdx }))
                  .filter(
                    ({ item }) =>
                      (item.section || '1. Складиране и съхранение (5 точки)') === secTitle
                  );
                const secViolations = secItems.filter(
                  ({ item }) => !item.passed && item.result !== 'na'
                ).length;

                return (
                  <div key={secTitle} className="erp-okd-section-card">
                    <div className="erp-okd-section-head">
                      <span>{secTitle}</span>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="badge blue">{secItems.length} точки</span>
                        {secViolations > 0 && (
                          <span className="badge red">{secViolations} нарушения</span>
                        )}
                      </div>
                    </div>
                    <div>
                      {secItems.map(({ item, globalIdx }, localIdx) => {
                        const resState: InspectionItemResult =
                          item.result || (item.passed ? 'ok' : 'violation');
                        const isViolation = resState === 'violation';
                        return (
                          <div
                            key={`${secTitle}-${globalIdx}`}
                            className={`erp-okd-point-row ${
                              isViolation ? 'violation' : resState === 'na' ? 'na' : ''
                            }`}
                          >
                            <div className="erp-okd-point-main">
                              <div className="erp-okd-point-label">
                                <span style={{ color: '#64748b', fontWeight: 700, marginRight: 6 }}>
                                  #{localIdx + 1}
                                </span>
                                {item.label}
                              </div>
                              <div className="erp-okd-touch-group">
                                <button
                                  type="button"
                                  className={`erp-okd-touch-btn ${
                                    resState === 'ok' ? 'active-ok' : ''
                                  }`}
                                  onClick={() => updatePointResult(globalIdx, 'ok')}
                                >
                                  ✓ Изрядно
                                </button>
                                <button
                                  type="button"
                                  className={`erp-okd-touch-btn ${
                                    resState === 'violation' ? 'active-violation' : ''
                                  }`}
                                  onClick={() => updatePointResult(globalIdx, 'violation')}
                                >
                                  ! Нарушение
                                </button>
                                <button
                                  type="button"
                                  className={`erp-okd-touch-btn ${
                                    resState === 'na' ? 'active-na' : ''
                                  }`}
                                  onClick={() => updatePointResult(globalIdx, 'na')}
                                >
                                  Н/П
                                </button>
                              </div>
                            </div>

                            {isViolation && (
                              <div className="erp-okd-violation-panel">
                                <div className="form-field">
                                  <label className="form-label">Тежест на нарушението</label>
                                  <ErpCombobox
                                    searchable={false}
                                    value={item.severity || 'medium'}
                                    onChange={(e) => {
                                      const val = e.target.value as 'medium' | 'critical';
                                      setOkdChecklist((prev) =>
                                        prev.map((r, i) =>
                                          i === globalIdx ? { ...r, severity: val } : r
                                        )
                                      );
                                    }}
                                  >
                                    <option value="critical">Критично — незабавно</option>
                                    <option value="medium">Средно — със срок</option>
                                  </ErpCombobox>
                                </div>

                                <div className="form-field">
                                  <label className="form-label">Отговорник за отстраняване</label>
                                  <ErpCombobox
                                    value={item.responsibleName || siteContacts.technicalManager.name}
                                    onChange={(e) => {
                                      const selName = e.target.value;
                                      const hit = siteResponsibleOptions.find(
                                        (o) => o.name === selName
                                      );
                                      setOkdChecklist((prev) =>
                                        prev.map((r, i) =>
                                          i === globalIdx
                                            ? {
                                                ...r,
                                                responsibleName: selName,
                                                responsibleUserId: hit?.id,
                                                responsiblePhone: hit?.phone,
                                              }
                                            : r
                                        )
                                      );
                                    }}
                                  >
                                    {siteResponsibleOptions.map((opt) => (
                                      <option key={`${opt.id}-${opt.name}`} value={opt.name}>
                                        {opt.name} ({opt.roleTag} · {opt.phone})
                                      </option>
                                    ))}
                                  </ErpCombobox>
                                </div>

                                <div className="form-field">
                                  <label className="form-label">Срок за отстраняване</label>
                                  <input
                                    type="date"
                                    className="input"
                                    value={item.deadline || '2026-11-28'}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setOkdChecklist((prev) =>
                                        prev.map((r, i) =>
                                          i === globalIdx ? { ...r, deadline: val } : r
                                        )
                                      );
                                    }}
                                  />
                                </div>

                                <div className="form-field" style={{ gridColumn: '1 / -1' }}>
                                  <label className="form-label">
                                    Коментар / Констатация и Предписание
                                  </label>
                                  <input
                                    className="input"
                                    placeholder="Опишете точното място (секция, кота, склад) и изискваното действие..."
                                    value={item.note || ''}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setOkdChecklist((prev) =>
                                        prev.map((r, i) =>
                                          i === globalIdx ? { ...r, note: val } : r
                                        )
                                      );
                                    }}
                                  />
                                </div>

                                <div
                                  className="form-field"
                                  style={{
                                    gridColumn: '1 / -1',
                                    display: 'flex',
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                    <label
                                      className="btn btn-sm"
                                      style={{
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        minHeight: 38,
                                      }}
                                    >
                                      <ErpIcon name="cam" size={14} />
                                      <span>
                                        {item.photoDataUrl
                                          ? 'Смени снимка от камера / устройство'
                                          : 'Прикачи / Заснеми снимка (Камера)'}
                                      </span>
                                      <input
                                        type="file"
                                        accept="image/*"
                                        capture="environment"
                                        style={{ display: 'none' }}
                                        onChange={async (e) => {
                                          const f = e.target.files?.[0];
                                          if (!f) return;
                                          try {
                                            const compressed = await compressImageFileToDataUrl(
                                              f,
                                              800,
                                              0.65
                                            );
                                            setOkdChecklist((prev) =>
                                              prev.map((r, i) =>
                                                i === globalIdx
                                                  ? {
                                                      ...r,
                                                      photoName: f.name,
                                                      photoDataUrl: compressed,
                                                    }
                                                  : r
                                              )
                                            );
                                            showToast(
                                              `Снимката „${f.name}“ е компресирана (JPEG ≤800px) и прикачена към точката.`,
                                              'ok'
                                            );
                                          } catch {
                                            showToast('Грешка при обработка на снимката.', 'err');
                                          }
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                    {item.photoDataUrl && (
                                      <div
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 8,
                                          padding: '4px 8px',
                                          background: '#f8fafc',
                                          border: '1px solid #cbd5e1',
                                          borderRadius: 6,
                                        }}
                                      >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={item.photoDataUrl}
                                          alt={item.photoName || 'Нарушение'}
                                          style={{
                                            width: 48,
                                            height: 36,
                                            objectFit: 'cover',
                                            borderRadius: 4,
                                          }}
                                        />
                                        <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                                          {item.photoName || 'Снимка.jpg'}
                                        </span>
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          style={{ padding: '1px 6px', color: '#dc2626' }}
                                          onClick={() =>
                                            setOkdChecklist((prev) =>
                                              prev.map((r, i) =>
                                                i === globalIdx
                                                  ? {
                                                      ...r,
                                                      photoName: undefined,
                                                      photoDataUrl: undefined,
                                                    }
                                                  : r
                                              )
                                            )
                                          }
                                        >
                                          ✕
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                  {item.responsiblePhone && (
                                    <a
                                      className="erp-call-pill"
                                      href={`tel:${item.responsiblePhone.replace(/\s+/g, '')}`}
                                    >
                                      <span>Обади се на {item.responsibleName}: {item.responsiblePhone}</span>
                                    </a>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Add custom checklist item */}
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  padding: 12,
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                }}
              >
                <ErpCombobox
                  size="sm"
                  searchable={false}
                  style={{ width: 260 }}
                  value={okdNewSection}
                  onChange={(e) => setOkdNewSection(e.target.value)}
                >
                  {OKD_20_POINT_CHECKLIST_SECTIONS.map((s) => (
                    <option key={s.sectionCode} value={s.sectionTitle}>
                      {s.sectionTitle}
                    </option>
                  ))}
                </ErpCombobox>
                <input
                  className="input"
                  style={{ flex: '1 1 240px', height: 34 }}
                  placeholder="Добави допълнителна контролна точка към избраната секция..."
                  value={okdNewItem}
                  onChange={(e) => setOkdNewItem(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    if (!okdNewItem.trim()) return;
                    setOkdChecklist((prev) => [
                      ...prev,
                      {
                        section: okdNewSection,
                        label: okdNewItem.trim(),
                        result: 'ok',
                        passed: true,
                        severity: 'medium',
                        responsibleName: siteContacts.technicalManager.name,
                        responsibleUserId: siteContacts.technicalManager.userId,
                        responsiblePhone: siteContacts.technicalManager.phone,
                        deadline: '2026-11-28',
                        prescriptionStatus: 'open',
                      },
                    ]);
                    setOkdNewItem('');
                  }}
                >
                  + Добави точка
                </button>
              </div>

              {/* Footer Actions */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  paddingTop: 6,
                  borderTop: '1px solid #cbd5e1',
                }}
              >
                <button type="button" className="btn" onClick={() => window.print()}>
                  Принтирай / Запази PDF доклад с констатации
                </button>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn" onClick={() => setOkdModalOpen(false)}>
                    Отказ
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={async () => {
                      const res = await runMutation(
                        (eng, ctx) =>
                          eng.createInspection(ctx, {
                            kind: 'okd_inspection',
                            siteId: okdSiteId,
                            items: okdChecklist,
                          }),
                        `ОКД ревизията е записана (Съответствие ${compliancePct}%, Риск ${riskPct}%, Нарушения: ${violationCnt}).`
                      );
                      if (res !== null) {
                        setOkdModalOpen(false);
                        if (violationCnt > 0) {
                          setInspSubTab('prescriptions');
                        }
                      }
                    }}
                  >
                    ✓ Запиши ОКД Ревизия ({okdChecklist.length} точки)
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 3-TAB OKD INSPECTIONS CENTER („Ревизии на обекти“) & ABC Cycle Inventory */}
      {(showInspections || showAbc) && (() => {
        if (subTab === 'adm_abc') {
          const machineInspCount = state.inspections.filter(
            (i) => !i.archived && i.kind === 'machine_inventory' && i.status === 'completed'
          ).length;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className={`tab-pill ${abcSubTab === 'machines' ? 'active' : ''}`}
                  onClick={() => setAbcSubTab('machines')}
                >
                  Ревизия на машини и оборудване ({machineInspCount} протокола)
                </button>
                <button
                  type="button"
                  className={`tab-pill ${abcSubTab === 'abc' ? 'active' : ''}`}
                  onClick={() => setAbcSubTab('abc')}
                >
                  Слепи ABC складови инвентаризации ({filteredInspections.length})
                </button>
              </div>

              {abcSubTab === 'machines' ? (
                <ErpMachineInventoryView />
              ) : (
                <div className="panel">
                  <div className="panel-head">
                    <span className="panel-title">
                      Слепи ABC Инвентаризации ({filteredInspections.length})
                    </span>
                    {can('create_inspection', 10) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setAbcSubmittedResult(null);
                          setAbcCounts({});
                          setAbcModalOpen(true);
                        }}
                      >
                        + Сляпа ABC Инвентаризация
                      </button>
                    )}
                  </div>
                  <div className="table-wrap">
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Код</th>
                          <th>Склад / Клас</th>
                          <th>Инспектор</th>
                          <th>Точност / Отклонения</th>
                          <th>Статус</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredInspections.map((i) => (
                          <tr
                            key={i.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'inspection', id: i.id })}
                          >
                            <td>
                              <strong style={{ fontFamily: 'monospace', fontSize: 12 }}>{i.code}</strong>
                            </td>
                            <td>
                              <span className="badge blue">{fmtStatusBg(i.kind)}</span> Клас {i.abcClass || 'A'}
                            </td>
                            <td>
                              <strong style={{ color: 'var(--erp-navy)' }}>{i.inspectorName}</strong>
                            </td>
                            <td>
                              <strong>{i.scorePct}%</strong> ({i.findingsCount} отклонения)
                            </td>
                            <td>
                              <span className="badge green">{fmtStatusBg(i.status)}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        }

        const okdChecklistInspections = state.inspections.filter(
          (i) =>
            !i.archived &&
            i.kind !== 'abc_inventory' &&
            i.kind !== 'machine_inventory' &&
            matchesErpScope(selectedSiteId, i.siteId)
        );

        const okdInspections = state.inspections.filter(
          (i) =>
            !i.archived &&
            i.kind !== 'abc_inventory' &&
            matchesErpScope(selectedSiteId, i.siteId)
        );

        const todayIso = '2026-11-14';
        const allPrescriptions = okdChecklistInspections.flatMap((ins) => {
          const site = state.sites.find((s) => s.id === ins.siteId);
          const contacts = resolveSiteResponsibleContacts(state, ins.siteId);
          return (ins.items || [])
            .map((it, itemIdx) => ({ it, itemIdx }))
            .filter(({ it }) => !it.passed && it.result !== 'na')
            .map(({ it, itemIdx }) => {
              const pStatus: PrescriptionStatus =
                it.prescriptionStatus || (ins.status === 'completed' ? 'resolved' : 'open');
              const deadline = it.deadline || '2026-11-18';
              const isOverdue = pStatus !== 'resolved' && deadline < todayIso;
              const matchedUser =
                (it.responsibleUserId
                  ? state.users.find((u) => u.id === it.responsibleUserId)
                  : undefined) ||
                (it.responsibleName
                  ? state.users.find(
                      (u) => u.name.toLowerCase() === it.responsibleName?.toLowerCase()
                    )
                  : undefined);
              const livePhone =
                matchedUser?.phone ||
                it.responsiblePhone ||
                contacts.technicalManager.phone;
              const liveName =
                matchedUser?.name ||
                it.responsibleName ||
                contacts.technicalManager.name;
              return {
                key: `${ins.id}__${itemIdx}`,
                inspectionId: ins.id,
                inspectionCode: ins.code,
                inspectionDate: ins.createdAt.slice(0, 10),
                siteId: ins.siteId,
                siteCode: site?.code || contacts.siteCode,
                siteName: site?.name || contacts.siteName,
                itemIdx,
                section: it.section || 'ОКД Чеклист',
                label: it.label,
                note: it.note || '',
                severity: it.severity || 'medium',
                photoName: it.photoName,
                photoDataUrl: it.photoDataUrl,
                responsibleName: liveName,
                responsiblePhone: livePhone,
                deadline,
                isOverdue,
                status: pStatus,
                resolvedAt: it.resolvedAt,
                resolvedBy: it.resolvedBy,
                resolutionNote: it.resolutionNote,
                resolutionPhotoDataUrl: it.resolutionPhotoDataUrl,
              };
            });
        });

        const activePrescriptionsCount = allPrescriptions.filter(
          (p) => p.status !== 'resolved'
        ).length;
        const overduePrescriptionsCount = allPrescriptions.filter((p) => p.isOverdue).length;
        const avgCompliancePct =
          okdChecklistInspections.length > 0
            ? Math.round(
                okdChecklistInspections.reduce((acc, i) => acc + (i.scorePct || 0), 0) /
                  okdChecklistInspections.length
              )
            : 100;

        // Per-site ranking for Tab 3
        const siteScoreRows = state.sites
          .filter((s) => !s.archived)
          .map((s) => {
            const siteInspe = state.inspections.filter(
              (i) =>
                !i.archived &&
                i.kind !== 'abc_inventory' &&
                (i.kind !== 'machine_inventory' || i.status === 'completed') &&
                i.siteId === s.id
            );
            const avgScore =
              siteInspe.length > 0
                ? Math.round(
                    siteInspe.reduce((sum, i) => sum + i.scorePct, 0) / siteInspe.length
                  )
                : 94;
            const riskScore = Math.max(0, 100 - avgScore);
            const openSitePresc = allPrescriptions.filter(
              (p) => p.siteId === s.id && p.status !== 'resolved'
            ).length;
            const overdueSitePresc = allPrescriptions.filter(
              (p) => p.siteId === s.id && p.isOverdue
            ).length;
            const contacts = resolveSiteResponsibleContacts(state, s.id);
            return {
              site: s,
              contacts,
              inspectionsCount: siteInspe.length,
              avgScore,
              riskScore,
              openSitePresc,
              overdueSitePresc,
              trend:
                avgScore >= 90
                  ? 'Стабилно високо ниво'
                  : avgScore >= 82
                    ? 'Изисква контрол на предписанията'
                    : 'Повишен риск — приоритет за ОКД',
            };
          })
          .sort((a, b) => b.avgScore - a.avgScore);

        const highestRiskSite = [...siteScoreRows].sort(
          (a, b) => b.riskScore - a.riskScore || b.openSitePresc - a.openSitePresc
        )[0];

        // Top 5 most frequent violations
        const violationFreqMap = new Map<
          string,
          { label: string; count: number; severity: 'medium' | 'critical'; siteCodes: Set<string> }
        >();
        for (const p of allPrescriptions) {
          const cur = violationFreqMap.get(p.label) || {
            label: p.label,
            count: 0,
            severity: p.severity,
            siteCodes: new Set<string>(),
          };
          cur.count += 1;
          if (p.severity === 'critical') cur.severity = 'critical';
          cur.siteCodes.add(`${p.siteCode} (${p.siteName})`);
          violationFreqMap.set(p.label, cur);
        }
        const top5Violations = Array.from(violationFreqMap.values())
          .sort((a, b) => b.count - a.count)
          .slice(0, 5);

        const filteredRegistry = okdInspections.filter((i) => {
          if (inspSiteFilter !== 'all' && i.siteId !== inspSiteFilter) return false;
          if (inspStatusFilter !== 'all' && i.status !== inspStatusFilter) return false;
          const q = inspSearch.trim().toLowerCase();
          if (q) {
            const st = state.sites.find((s) => s.id === i.siteId);
            const hay = `${i.code} ${i.inspectorName} ${st?.name || ''} ${st?.code || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        const filteredPrescriptions = allPrescriptions.filter((p) => {
          if (prescSiteFilter !== 'all' && p.siteId !== prescSiteFilter) return false;
          if (prescSeverityFilter !== 'all' && p.severity !== prescSeverityFilter) return false;
          if (prescStatusFilter === 'open_all' && p.status === 'resolved') return false;
          if (
            (prescStatusFilter === 'open' ||
              prescStatusFilter === 'in_progress' ||
              prescStatusFilter === 'resolved') &&
            p.status !== prescStatusFilter
          ) {
            return false;
          }
          return true;
        });

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* 3-Tab Switcher for „Ревизии на обекти“ */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`tab-pill ${inspSubTab === 'registry' ? 'active' : ''}`}
                  onClick={() => setInspSubTab('registry')}
                >
                  Регистър ревизии ({okdInspections.length})
                </button>
                <button
                  type="button"
                  className={`tab-pill ${inspSubTab === 'prescriptions' ? 'active' : ''}`}
                  onClick={() => setInspSubTab('prescriptions')}
                >
                  Отворени предписания ({activePrescriptionsCount})
                </button>
                <button
                  type="button"
                  className={`tab-pill ${inspSubTab === 'analytics' ? 'active' : ''}`}
                  onClick={() => setInspSubTab('analytics')}
                >
                  Статистика и анализ
                </button>
                <button
                  type="button"
                  className={`tab-pill ${inspSubTab === 'machines_inventory' ? 'active' : ''}`}
                  onClick={() => setInspSubTab('machines_inventory')}
                >
                  Инвентаризация (Ревизия на машини)
                </button>
              </div>
              {can('create_inspection', 10) && !okdModalOpen && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    const nextSite = defaultSiteIdForScope(selectedSiteId, state.sites);
                    const contacts = resolveSiteResponsibleContacts(state, nextSite);
                    setOkdSiteId(nextSite);
                    setOkdChecklist(
                      buildInitialOkd20PointChecklist({
                        responsibleName: contacts.technicalManager.name,
                        responsibleUserId: contacts.technicalManager.userId,
                        responsiblePhone: contacts.technicalManager.phone,
                      })
                    );
                    setOkdModalOpen(true);
                  }}
                >
                  + Нова ОКД инспекция (20 точки)
                </button>
              )}
            </div>

            {/* TAB 1: РЕГИСТЪР РЕВИЗИИ */}
            {inspSubTab === 'registry' && (
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    Регистър на проведените ОКД ревизии по обекти ({filteredRegistry.length})
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        exportRowsToCsv(
                          'arteks_okd_inspections.csv',
                          filteredRegistry.map((i) => ({
                            Код: i.code,
                            Дата: i.createdAt.slice(0, 10),
                            Обект: state.sites.find((s) => s.id === i.siteId)?.name || i.siteId,
                            Инспектор: i.inspectorName,
                            Съответствие_Процент: i.scorePct,
                            Риск_Процент: i.riskPct ?? 100 - i.scorePct,
                            Нарушения: i.findingsCount,
                            Статус: i.status,
                          }))
                        )
                      }
                    >
                      Експорт CSV
                    </button>
                  </div>
                </div>
                <div className="erp-filter-strip">
                  <input
                    className="input"
                    style={{ width: 210 }}
                    placeholder="Търси по код, инспектор, обект..."
                    value={inspSearch}
                    onChange={(e) => setInspSearch(e.target.value)}
                  />
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 190 }}
                    value={inspSiteFilter}
                    onChange={(e) => setInspSiteFilter(e.target.value)}
                  >
                    <option value="all">Всички обекти</option>
                    {state.sites
                      .filter((s) => !s.archived)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                  </ErpCombobox>
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 165 }}
                    value={inspStatusFilter}
                    onChange={(e) => setInspStatusFilter(e.target.value)}
                  >
                    <option value="all">Всички статуси</option>
                    <option value="open">С активни предписания</option>
                    <option value="completed">Приключени</option>
                  </ErpCombobox>
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Код / Дата</th>
                        <th>Строителен обект</th>
                        <th>Инспектор ОКД</th>
                        <th>% Съответствие</th>
                        <th>Риск индекс</th>
                        <th>Предписания</th>
                        <th>Статус</th>
                        <th>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRegistry.map((i) => {
                        const st = state.sites.find((s) => s.id === i.siteId);
                        const risk = i.riskPct ?? Math.max(0, 100 - i.scorePct);
                        const isMachineInv = i.kind === 'machine_inventory';
                        return (
                          <tr
                            key={i.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'inspection', id: i.id })}
                          >
                            <td>
                              <strong style={{ fontFamily: 'monospace', fontSize: 12.5 }}>
                                {i.code}
                              </strong>
                              <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 11, color: '#64748b' }}>
                                  {(i.completedAt || i.createdAt).slice(0, 10)}
                                </span>
                                <span className={`badge ${isMachineInv ? 'blue' : 'slate'}`} style={{ fontSize: 10 }}>
                                  {isMachineInv ? 'Ревизия машини' : 'ОКД 20 точки'}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div className="erp-item-title">{st?.name || i.siteId}</div>
                              <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b' }}>
                                {st?.code || ''}
                              </div>
                            </td>
                            <td>
                              <strong style={{ color: 'var(--erp-navy)' }}>{i.inspectorName}</strong>
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  i.scorePct >= 90 ? 'green' : i.scorePct >= 80 ? 'amber' : 'red'
                                }`}
                              >
                                {i.scorePct}%
                              </span>
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  risk >= 20 ? 'red' : risk > 5 ? 'amber' : 'green'
                                }`}
                              >
                                {risk}% риск
                              </span>
                            </td>
                            <td>
                              <strong>{i.findingsCount}</strong>{' '}
                              {isMachineInv ? 'разминавания' : 'констатирани'}
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  i.status === 'completed'
                                    ? 'green'
                                    : i.status === 'recount'
                                      ? 'amber'
                                      : isMachineInv
                                        ? 'blue'
                                        : 'amber'
                                }`}
                              >
                                {i.status === 'completed'
                                  ? 'Приключена'
                                  : isMachineInv
                                    ? i.status === 'recount'
                                      ? `Доброяване (Кръг ${i.recountRound || 2})`
                                      : 'Активна чернова'
                                    : 'Отворени предписания'}
                              </span>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                {isMachineInv && i.status !== 'completed' && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    onClick={() => setInspSubTab('machines_inventory')}
                                  >
                                    Продължи броенето
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setDrawer({ kind: 'inspection', id: i.id })}
                                >
                                  {isMachineInv ? 'Протокол' : 'Преглед / Доклад'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 2: ОТВОРЕНИ ПРЕДПИСАНИЯ */}
            {inspSubTab === 'prescriptions' && (
              <div className="panel">
                <div className="panel-head">
                  <span className="panel-title">
                    Проследяване на предписания от ревизии ({filteredPrescriptions.length})
                  </span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge amber">Активни: {activePrescriptionsCount}</span>
                    <span className={`badge ${overduePrescriptionsCount > 0 ? 'red' : 'green'}`}>
                      Просрочени: {overduePrescriptionsCount}
                    </span>
                  </div>
                </div>
                <div className="erp-filter-strip">
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 195 }}
                    value={prescStatusFilter}
                    onChange={(e) => setPrescStatusFilter(e.target.value)}
                  >
                    <option value="open_all">Активни (Отворени + В процес)</option>
                    <option value="all">Всички предписания</option>
                    <option value="open">Само Отворено</option>
                    <option value="in_progress">Само В процес</option>
                    <option value="resolved">Отстранено</option>
                  </ErpCombobox>
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 165 }}
                    value={prescSeverityFilter}
                    onChange={(e) => setPrescSeverityFilter(e.target.value)}
                  >
                    <option value="all">Тежест: Всички</option>
                    <option value="critical">Критично</option>
                    <option value="medium">Средно</option>
                  </ErpCombobox>
                  <ErpCombobox
                    size="sm"
                    searchable={false}
                    style={{ width: 190 }}
                    value={prescSiteFilter}
                    onChange={(e) => setPrescSiteFilter(e.target.value)}
                  >
                    <option value="all">Всички обекти</option>
                    {state.sites
                      .filter((s) => !s.archived)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} · {s.name}
                        </option>
                      ))}
                  </ErpCombobox>
                </div>
                <div className="table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Ревизия / Обект</th>
                        <th>Констатирано нарушение и секция</th>
                        <th>Тежест</th>
                        <th>Отговорник (ТР / Домакин)</th>
                        <th>Срок за отстраняване</th>
                        <th>Статус</th>
                        <th>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredPrescriptions.map((p) => {
                        const isResolving = resolvingPrescKey === p.key;
                        const noteVal = prescResolveNotes[p.key] ?? '';
                        const proofPhoto = prescResolvePhotos[p.key];
                        return (
                          <React.Fragment key={p.key}>
                            <tr>
                              <td>
                                <strong
                                  style={{
                                    fontFamily: 'monospace',
                                    fontSize: 12,
                                    color: '#1d4ed8',
                                    cursor: 'pointer',
                                  }}
                                  onClick={() =>
                                    setDrawer({ kind: 'inspection', id: p.inspectionId })
                                  }
                                >
                                  {p.inspectionCode}
                                </strong>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                                  {p.siteCode} · {p.siteName}
                                </div>
                              </td>
                              <td>
                                <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>
                                  {p.section}
                                </div>
                                <div className="erp-item-title">{p.label}</div>
                                {p.note && (
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: '#991b1b',
                                      fontWeight: 600,
                                      marginTop: 2,
                                    }}
                                  >
                                    Констатация: {p.note}
                                  </div>
                                )}
                                {p.photoDataUrl && (
                                  <div style={{ marginTop: 4 }}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={p.photoDataUrl}
                                      alt={p.photoName || 'Доказателство'}
                                      style={{
                                        width: 56,
                                        height: 40,
                                        objectFit: 'cover',
                                        borderRadius: 4,
                                        border: '1px solid #cbd5e1',
                                      }}
                                    />
                                  </div>
                                )}
                                {p.status === 'resolved' && p.resolutionNote && (
                                  <div
                                    style={{
                                      fontSize: 11.5,
                                      color: '#15803d',
                                      fontWeight: 700,
                                      marginTop: 4,
                                    }}
                                  >
                                    Отстранено ({p.resolvedBy || 'ОКД'}): {p.resolutionNote}
                                  </div>
                                )}
                              </td>
                              <td>
                                <span
                                  className={`badge ${p.severity === 'critical' ? 'red' : 'amber'}`}
                                >
                                  {p.severity === 'critical' ? 'Критично' : 'Средно'}
                                </span>
                              </td>
                              <td>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                                  {p.responsibleName}
                                </div>
                                <a
                                  href={`tel:${p.responsiblePhone.replace(/\s+/g, '')}`}
                                  style={{
                                    fontSize: 11.5,
                                    color: '#1d4ed8',
                                    fontWeight: 700,
                                    textDecoration: 'none',
                                  }}
                                >
                                  {p.responsiblePhone}
                                </a>
                              </td>
                              <td>
                                <div style={{ fontWeight: 700, fontSize: 12.5 }}>{p.deadline}</div>
                                {p.isOverdue && (
                                  <span className="badge red" style={{ marginTop: 2 }}>
                                    ПРОСРОЧЕНО
                                  </span>
                                )}
                              </td>
                              <td>
                                <span
                                  className={`badge ${
                                    p.status === 'resolved'
                                      ? 'green'
                                      : p.status === 'in_progress'
                                        ? 'blue'
                                        : 'amber'
                                  }`}
                                >
                                  {p.status === 'resolved'
                                    ? 'Отстранено'
                                    : p.status === 'in_progress'
                                      ? 'В процес'
                                      : 'Отворено'}
                                </span>
                              </td>
                              <td>
                                {p.status !== 'resolved' && can('create_inspection', 10) ? (
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {p.status === 'open' && (
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        onClick={() =>
                                          runMutation(
                                            (eng, ctx) =>
                                              eng.updateInspectionPrescriptionStatus(ctx, {
                                                inspectionId: p.inspectionId,
                                                itemIdx: p.itemIdx,
                                                status: 'in_progress',
                                              }),
                                            'Предписанието е маркирано „В процес на отстраняване“.'
                                          )
                                        }
                                      >
                                        В процес
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={() =>
                                        setResolvingPrescKey((prev) =>
                                          prev === p.key ? null : p.key
                                        )
                                      }
                                    >
                                      Маркирай отстранено
                                    </button>
                                  </div>
                                ) : (
                                  <span className="badge green">Приключено</span>
                                )}
                              </td>
                            </tr>
                            {isResolving && p.status !== 'resolved' && (
                              <tr>
                                <td
                                  colSpan={7}
                                  style={{
                                    background: '#f0fdf4',
                                    borderBottom: '2px solid #86efac',
                                    padding: '10px 14px',
                                  }}
                                >
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 8,
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    <strong style={{ fontSize: 12, color: '#166534' }}>
                                      Доказателство за отстраняване:
                                    </strong>
                                    <input
                                      className="input"
                                      style={{ flex: '1 1 240px', height: 32, fontSize: 12.5 }}
                                      placeholder="Опишете как е отстранено нарушението..."
                                      value={noteVal}
                                      onChange={(e) =>
                                        setPrescResolveNotes((prev) => ({
                                          ...prev,
                                          [p.key]: e.target.value,
                                        }))
                                      }
                                    />
                                    <label
                                      className="btn btn-sm"
                                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                                    >
                                      <ErpIcon name="cam" size={13} />
                                      <span>
                                        {proofPhoto ? proofPhoto.name : 'Снимка доказателство'}
                                      </span>
                                      <input
                                        type="file"
                                        accept="image/*"
                                        capture="environment"
                                        style={{ display: 'none' }}
                                        onChange={async (e) => {
                                          const f = e.target.files?.[0];
                                          if (!f) return;
                                          const compressed = await compressImageFileToDataUrl(
                                            f,
                                            800,
                                            0.65
                                          );
                                          setPrescResolvePhotos((prev) => ({
                                            ...prev,
                                            [p.key]: { name: f.name, dataUrl: compressed },
                                          }));
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      onClick={async () => {
                                        const res = await runMutation(
                                          (eng, ctx) =>
                                            eng.updateInspectionPrescriptionStatus(ctx, {
                                              inspectionId: p.inspectionId,
                                              itemIdx: p.itemIdx,
                                              status: 'resolved',
                                              resolutionNote:
                                                noteVal.trim() || 'Проверено и отстранено на обекта',
                                              resolutionPhotoName: proofPhoto?.name,
                                              resolutionPhotoDataUrl: proofPhoto?.dataUrl,
                                            }),
                                          'Предписанието е маркирано като отстранено.'
                                        );
                                        if (res) setResolvingPrescKey(null);
                                      }}
                                    >
                                      Потвърди отстраняване
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => setResolvingPrescKey(null)}
                                    >
                                      Отказ
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 3: СТАТИСТИКА И АНАЛИЗ */}
            {inspSubTab === 'analytics' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* 4 KPI Cards */}
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <div className="kpi-top">
                      <span>Средно съответствие (%)</span>
                      <span className={`badge ${avgCompliancePct >= 85 ? 'green' : 'amber'}`}>
                        ОКД Индекс
                      </span>
                    </div>
                    <div className="kpi-val">{avgCompliancePct}%</div>
                  </div>
                  <div
                    className="kpi-card clickable"
                    onClick={() => setInspSubTab('prescriptions')}
                  >
                    <div className="kpi-top">
                      <span>Активни предписания</span>
                      <span className="badge amber">Отворени</span>
                    </div>
                    <div className="kpi-val">{activePrescriptionsCount}</div>
                  </div>
                  <div
                    className="kpi-card clickable"
                    onClick={() => setInspSubTab('prescriptions')}
                  >
                    <div className="kpi-top">
                      <span>Просрочени предписания</span>
                      <span className={`badge ${overduePrescriptionsCount > 0 ? 'red' : 'green'}`}>
                        SLA Срок
                      </span>
                    </div>
                    <div
                      className="kpi-val"
                      style={{
                        color: overduePrescriptionsCount > 0 ? 'var(--erp-red)' : 'var(--erp-green)',
                      }}
                    >
                      {overduePrescriptionsCount}
                    </div>
                  </div>
                  <div
                    className="kpi-card clickable"
                    onClick={() =>
                      highestRiskSite && setDrawer({ kind: 'site', id: highestRiskSite.site.id })
                    }
                  >
                    <div className="kpi-top">
                      <span>Обект с най-висок риск</span>
                      <span className="badge red">
                        {highestRiskSite ? `${highestRiskSite.riskScore}% риск` : '0%'}
                      </span>
                    </div>
                    <div className="kpi-val" style={{ fontSize: 14.5 }}>
                      {highestRiskSite
                        ? `${highestRiskSite.site.code} · ${highestRiskSite.site.name}`
                        : '-'}
                    </div>
                  </div>
                </div>

                {/* Таблица „Класация на обектите по дисциплина“ */}
                <div className="panel">
                  <div className="panel-head">
                    <span className="panel-title">
                      Класация на обектите по дисциплина (OBJ-001 до OBJ-004)
                    </span>
                    <span className="badge blue">20-точков ОКД стандарт</span>
                  </div>
                  <div className="table-wrap">
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>Място</th>
                          <th>Строителен обект</th>
                          <th>Отговорници (ТР и Домакин)</th>
                          <th>Брой ревизии</th>
                          <th>Среден % съответствие</th>
                          <th>Отворени предписания</th>
                          <th>Тренд и оценка</th>
                        </tr>
                      </thead>
                      <tbody>
                        {siteScoreRows.map((r, idx) => (
                          <tr
                            key={r.site.id}
                            className="clickable-row"
                            onClick={() => setDrawer({ kind: 'site', id: r.site.id })}
                          >
                            <td>
                              <span className={`badge ${idx === 0 ? 'green' : 'slate'}`}>
                                #{idx + 1}
                              </span>
                            </td>
                            <td>
                              <div className="erp-item-title">{r.site.name}</div>
                              <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b' }}>
                                {r.site.code} · {r.contacts.warehouseCode}
                              </div>
                            </td>
                            <td>
                              <div style={{ fontSize: 12 }}>
                                ТР: <strong>{r.contacts.technicalManager.name}</strong> (
                                <a
                                  href={`tel:${r.contacts.technicalManager.phone.replace(/\s+/g, '')}`}
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ color: '#1d4ed8' }}
                                >
                                  {r.contacts.technicalManager.phone}
                                </a>
                                )
                              </div>
                              <div style={{ fontSize: 12 }}>
                                Домакин: <strong>{r.contacts.storekeeper.name}</strong> (
                                <a
                                  href={`tel:${r.contacts.storekeeper.phone.replace(/\s+/g, '')}`}
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ color: '#1d4ed8' }}
                                >
                                  {r.contacts.storekeeper.phone}
                                </a>
                                )
                              </div>
                            </td>
                            <td>
                              <strong>{r.inspectionsCount}</strong>
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  r.avgScore >= 90 ? 'green' : r.avgScore >= 82 ? 'amber' : 'red'
                                }`}
                              >
                                {r.avgScore}%
                              </span>
                            </td>
                            <td>
                              <strong>{r.openSitePresc}</strong>
                              {r.overdueSitePresc > 0 && (
                                <span className="badge red" style={{ marginLeft: 6 }}>
                                  {r.overdueSitePresc} просрочени
                                </span>
                              )}
                            </td>
                            <td style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                              {r.trend}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Блок „Топ 5 най-чести нарушения“ */}
                <div className="panel">
                  <div className="panel-head">
                    <span className="panel-title">
                      Топ 5 най-чести нарушения при ОКД ревизии
                    </span>
                    <span className="badge amber">Превенция на повтарящи се отклонения</span>
                  </div>
                  <div className="table-wrap">
                    <table className="erp-table">
                      <thead>
                        <tr>
                          <th>№</th>
                          <th>Контролна точка от чеклиста</th>
                          <th>Тежест</th>
                          <th>Брой повторения</th>
                          <th>Засегнати обекти</th>
                        </tr>
                      </thead>
                      <tbody>
                        {top5Violations.map((v, idx) => (
                          <tr key={v.label}>
                            <td>
                              <strong>#{idx + 1}</strong>
                            </td>
                            <td>
                              <div className="erp-item-title">{v.label}</div>
                            </td>
                            <td>
                              <span
                                className={`badge ${v.severity === 'critical' ? 'red' : 'amber'}`}
                              >
                                {v.severity === 'critical' ? 'Критично' : 'Средно'}
                              </span>
                            </td>
                            <td>
                              <strong>{v.count} пъти</strong>
                            </td>
                            <td>{Array.from(v.siteCodes).join(', ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
            {inspSubTab === 'machines_inventory' && <ErpMachineInventoryView />}
          </div>
        );
      })()}

      {abcModalOpen && can('create_inspection', 10) && (() => {
        const abcWarehouses = state.warehouses.filter(
          (w) => !w.archived && (!lockedSiteId || w.siteId === lockedSiteId || w.id === 'WH-CS')
        );
        const selWh = abcWarehouses.find((w) => w.id === abcWarehouseId) || abcWarehouses[0];
        const invRows = state.inventory
          .filter((b) => b.warehouseId === (selWh?.id || abcWarehouseId))
          .slice(0, 6)
          .map((b) => {
            const mat = state.materials.find((m) => m.id === b.materialId);
            return {
              materialId: b.materialId,
              label: mat ? `${mat.code} · ${mat.name}` : b.materialId,
              unit: mat?.unit || 'бр',
              expectedQty: b.qty,
            };
          });
        const targetRows =
          invRows.length > 0
            ? invRows
            : state.materials.slice(0, 3).map((m) => ({
                materialId: m.id,
                label: `${m.code} · ${m.name}`,
                unit: m.unit,
                expectedQty: 0,
              }));

        return (
          <div className="modal-backdrop" onClick={() => setAbcModalOpen(false)}>
            <div className="modal-card" style={{ width: 'min(780px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
              <div className="overlay-head">
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--erp-navy)' }}>
                    Сляпа циклично-инвентаризационна проверка ABC 
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                    Системната наличност остава скрита по време на физическото броене до финализиране на протокола
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => setAbcModalOpen(false)}>Затвори</button>
              </div>
              <div className="overlay-body">
                {!abcSubmittedResult ? (
                  <div className="form-grid">
                    <div className="form-field">
                      <label className="form-label">Склад</label>
                      <ErpCombobox
                        className="select"
                        value={selWh?.id || abcWarehouseId}
                        onChange={(e) => setAbcWarehouseId(e.target.value)}
                      >
                        {abcWarehouses.map((w) => (
                          <option key={w.id} value={w.id}>{w.id} · {w.name}</option>
                        ))}
                      </ErpCombobox>
                    </div>
                    <div className="form-field">
                      <label className="form-label">ABC Клас на ротация</label>
                      <ErpCombobox
                        className="select"
                        value={abcClass}
                        onChange={(e) => setAbcClass(e.target.value as 'A' | 'B' | 'C')}
                      >
                        <option value="A">Клас A (Високооборотни)</option>
                        <option value="B">Клас B (Среднооборотни)</option>
                        <option value="C">Клас C (Нискооборотни)</option>
                      </ErpCombobox>
                    </div>
                    <div className="form-field full">
                      <div className="table-wrap">
                        <table className="erp-table">
                          <thead>
                            <tr>
                              <th>Материал</th>
                              <th>Системно очаквано (ERP)</th>
                              <th>Физически преброено</th>
                            </tr>
                          </thead>
                          <tbody>
                            {targetRows.map((r) => (
                              <tr key={r.materialId}>
                                <td><strong>{r.label}</strong></td>
                                <td>
                                  <span className="badge slate" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <ErpIcon name="lock" size={12} />
                                    <span>Скрито до приключване</span>
                                  </span>
                                </td>
                                <td>
                                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                    <input
                                      className="input"
                                      type="number"
                                      step="any"
                                      style={{ width: 130 }}
                                      placeholder="Въведи брой..."
                                      value={abcCounts[r.materialId] ?? ''}
                                      onChange={(e) =>
                                        setAbcCounts((prev) => ({ ...prev, [r.materialId]: e.target.value }))
                                      }
                                    />
                                    <span style={{ fontSize: 12, color: 'var(--erp-muted)' }}>{fmtUnitBg(r.unit)}</span>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div className="erp-form-actions">
                      <button type="button" className="btn" onClick={() => setAbcModalOpen(false)}>Отказ</button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={async () => {
                          const evalRows = targetRows.map((r) => {
                            const counted = Number(abcCounts[r.materialId] ?? r.expectedQty);
                            const delta = Number((counted - r.expectedQty).toFixed(2));
                            const passed = Math.abs(delta) <= 0.01;
                            return { ...r, countedQty: counted, delta, passed };
                          });
                          const whSiteId = selWh?.siteId || defaultSiteIdForScope(selectedSiteId, state.sites);
                          const res = await runMutation(
                            (eng, ctx) =>
                              eng.createInspection(ctx, {
                                kind: 'abc_inventory',
                                siteId: whSiteId,
                                warehouseId: selWh?.id || abcWarehouseId,
                                abcClass,
                                items: evalRows.map((x) => ({
                                  label: x.label,
                                  expectedQty: x.expectedQty,
                                  countedQty: x.countedQty,
                                  passed: x.passed,
                                })),
                              }),
                            'Сляпата ABC инвентаризация е записана и разликите са разкрити.'
                          );
                          if (res !== null) {
                            const passedCnt = evalRows.filter((x) => x.passed).length;
                            const scorePct = evalRows.length > 0 ? Math.round((passedCnt / evalRows.length) * 100) : 100;
                            setAbcSubmittedResult({ scorePct, rows: evalRows });
                          }
                        }}
                      >
                        Приключи и разкрий разликите
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>Резултат от сляпо броене ({selWh?.name || selWh?.id} · Клас {abcClass})</strong>
                      <span className={`badge ${abcSubmittedResult.scorePct >= 90 ? 'green' : 'red'}`}>
                        Точност: {abcSubmittedResult.scorePct}%
                      </span>
                    </div>
                    <div className="table-wrap">
                      <table className="erp-table">
                        <thead>
                          <tr>
                            <th>Материал</th>
                            <th>ERP Очаквано</th>
                            <th>Преброено</th>
                            <th>Разлика (+/-)</th>
                            <th>Статус</th>
                          </tr>
                        </thead>
                        <tbody>
                          {abcSubmittedResult.rows.map((r, i) => (
                            <tr key={i}>
                              <td><strong>{r.label}</strong></td>
                              <td>{r.expectedQty} {fmtUnitBg(r.unit)}</td>
                              <td>{r.countedQty} {fmtUnitBg(r.unit)}</td>
                              <td style={{ color: r.delta === 0 ? 'var(--erp-green)' : 'var(--erp-red)', fontWeight: 700 }}>
                                {r.delta > 0 ? `+${r.delta}` : r.delta} {fmtUnitBg(r.unit)}
                              </td>
                              <td>
                                <span className={`badge ${r.passed ? 'green' : 'red'}`}>
                                  {r.passed ? 'Съвпада' : 'Разлика'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-primary" onClick={() => setAbcModalOpen(false)}>
                        Готово
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
