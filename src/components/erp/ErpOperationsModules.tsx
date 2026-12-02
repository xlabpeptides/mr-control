'use client';

import { ErpCombobox } from './ErpCombobox';
import React, { useMemo, useState } from 'react';
import { defaultSiteIdForScope } from '@/lib/erp/catalog';
import { useErp } from '@/lib/erp/context';
import { evaluateThreeWayMatchSummary } from '@/lib/erp/engine';
import { evaluateSiteGeofence, requestCurrentGpsPosition } from '@/lib/erp/geofence';
import { uploadErpEvidencePhoto } from '@/lib/erp/storage';
import {
  readUniversalBusinessDocument,
  selectSheetFromParsedDoc,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { ErpUniversalDocViewer, ErpUniversalUploadDropzone } from './ErpUniversalDocPreview';
import type {
  ErpDelivery,
  ErpInvoice,
  ErpMaterial,
  ErpOrder,
  ErpSupplier,
  InvoiceDocType,
  InvoicePriceMode,
  InvoiceVatRegime,
} from '@/lib/erp/types';
import {
  addDaysIso,
  computeInvoiceVatBreakdown,
  getActiveTaxRegimes,
  getVatRateForRegime,
  INVOICE_DOC_TYPE_META,
  resolveTaxRegimeMeta,
} from '@/lib/erp/vatAndBank';
import {
  daysSinceDate,
  ErpIcon,
  fmtMatOption,
  fmtScopedEur,
  fmtUnitBg,
  fmtUnitConversionLabel,
  isMissingOriginalOver3Days,
  isSubdivisionSecondaryUnit,
  OriginBadge,
} from './ErpIcons';

export interface ErpSplitDocumentTarget {
  docKind: 'receipt' | 'invoice';
  id: string;
}

interface DocLineDraft {
  id: string;
  vendorDescription: string;
  materialId: string;
  qtyMode: 'primary' | 'secondary';
  inputQty: number;
  unitPriceEur: number;
  orderedQtyOverride?: number;
  receivedQtyOverride?: number;
}

interface OcrPreset {
  id: string;
  label: string;
  docNumber: string;
  issuedAt: string;
  supplierName: string;
  supplierEik: string;
  anprPlate: string;
  confidencePct: number;
  vendorLines: Array<{
    vendorText: string;
    preferCode: string;
    qty: number;
    unitLabel: string;
    unitPriceEur: number;
  }>;
}

const OCR_SIMULATION_PRESETS: OcrPreset[] = [
  {
    id: 'ocr-armatura',
    label: 'Фактура Метал Инвест АД · Арматура (с отклонение за тест на 2.5)',
    docNumber: 'Ф-2026-8410',
    issuedAt: '2026-11-15',
    supplierName: 'Метал Инвест АД',
    supplierEik: '131456789',
    anprPlate: 'CB 4821 KP',
    confidencePct: 96.4,
    vendorLines: [
      {
        vendorText: 'Арм. стомана B500B ф12mm на пръти (112м/вр.)',
        preferCode: 'ARM-B500B-12',
        qty: 1200,
        unitLabel: 'м',
        unitPriceEur: 1.48,
      },
      {
        vendorText: 'Арм. стомана B500B ф16mm за колони',
        preferCode: 'ARM-B500B-16',
        qty: 340,
        unitLabel: 'м',
        unitPriceEur: 2.15,
      },
    ],
  },
  {
    id: 'ocr-cable',
    label: 'Фактура Елснаб Груп · Кабел 3x2.5мм2 (Алиас за мапинг)',
    docNumber: 'Ф-2026-8411',
    issuedAt: '2026-11-15',
    supplierName: 'Елснаб Груп ООД',
    supplierEik: '203884120',
    anprPlate: 'PB 7710 MX',
    confidencePct: 97.8,
    vendorLines: [
      {
        vendorText: 'Меден силов кабел NYY-J / N2XH 3x2.5 макара 500м',
        preferCode: 'CAB-N2XH-325',
        qty: 500,
        unitLabel: 'л.м.',
        unitPriceEur: 1.65,
      },
    ],
  },
  {
    id: 'ocr-vata',
    label: 'Фактура Стройкерамика · Каменна вата + Сертификат EN 13162',
    docNumber: 'Ф-2026-8412',
    issuedAt: '2026-11-15',
    supplierName: 'Стройкерамика ЕООД',
    supplierEik: '121990432',
    anprPlate: 'CB 9120 TT',
    confidencePct: 95.9,
    vendorLines: [
      {
        vendorText: 'Фасадна каменна вата Knauf FKD-S 10см (палети)',
        preferCode: 'ISO-MW-100',
        qty: 180,
        unitLabel: 'м²',
        unitPriceEur: 18.4,
      },
    ],
  },
];

function computeLineBaseQty(line: DocLineDraft, mat?: ErpMaterial): number {
  const raw = Math.max(0, Number(line.inputQty) || 0);
  if (
    line.qtyMode === 'secondary' &&
    mat?.conversionFactor &&
    mat.conversionFactor > 1
  ) {
    if (isSubdivisionSecondaryUnit(mat.unit, mat.secondaryUnit)) {
      return Number((raw / mat.conversionFactor).toFixed(3));
    }
    return Number((raw * mat.conversionFactor).toFixed(2));
  }
  return Number(raw.toFixed(3));
}

function findMaterialMatchForVendorLine(
  materials: ErpMaterial[],
  vendorText: string,
  preferCode?: string
): ErpMaterial | undefined {
  const norm = vendorText.trim().toLowerCase();
  const aliasMatch = materials.find((m) =>
    m.supplierMappings.some((alias) => alias.trim().toLowerCase() === norm)
  );
  if (aliasMatch) return aliasMatch;
  if (preferCode) {
    const byCode = materials.find((m) => m.code === preferCode);
    if (byCode) return byCode;
  }
  return materials.find(
    (m) =>
      norm.includes(m.code.toLowerCase()) ||
      norm.includes(m.name.toLowerCase().slice(0, 10))
  );
}

function SplitLeftDocumentPreview({
  docMode,
  previewKind,
  setPreviewKind,
  zoom,
  setZoom,
  docNumber,
  issuedAt,
  supplier,
  supplierEikLabel,
  anprPlate,
  siteLabel,
  warehouseLabel,
  receiptPhase,
  certificateAttached,
  certificateName,
  aiConfidencePct,
  ocrNote,
  presetIndex,
  onSimulateOcr,
  onSimulateLowConfidenceOcr,
  canSeePrices,
  clockDriftSimulated,
  onToggleClockDrift,
  cameraPhotos,
  photoUploadBusy,
  photoUploadError,
  onUploadEvidenceFiles,
  gpsStatusLabel,
  gpsCheckBusy,
  onCheckGpsGeofence,
  missingOrigOver3Days,
  missingOrigDays,
  linePreviews,
  totalAmountEur,
  uploadedDoc,
  uploadedDocUrl,
  onUploadUniversalDoc,
  onSelectUploadedSheet,
}: {
  docMode: 'receipt' | 'invoice';
  previewKind: 'scan' | 'ramp_photo';
  setPreviewKind: (kind: 'scan' | 'ramp_photo') => void;
  zoom: number;
  setZoom: React.Dispatch<React.SetStateAction<number>>;
  docNumber: string;
  issuedAt: string;
  supplier?: ErpSupplier;
  supplierEikLabel: string;
  anprPlate: string;
  siteLabel: string;
  warehouseLabel: string;
  receiptPhase: 'phase1_operational' | 'phase2_original';
  certificateAttached: boolean;
  certificateName: string;
  aiConfidencePct: number;
  ocrNote: string;
  presetIndex: number;
  onSimulateOcr: () => void;
  onSimulateLowConfidenceOcr: () => void;
  canSeePrices: boolean;
  clockDriftSimulated: boolean;
  onToggleClockDrift: () => void;
  cameraPhotos: string[];
  photoUploadBusy: boolean;
  photoUploadError: string | null;
  onUploadEvidenceFiles: (files: FileList | null) => void;
  gpsStatusLabel: string;
  gpsCheckBusy: boolean;
  onCheckGpsGeofence: () => void;
  missingOrigOver3Days: boolean;
  missingOrigDays: number;
  linePreviews: Array<{
    id: string;
    vendorText: string;
    mappedName: string;
    baseQty: number;
    unit: string;
    unitPriceEur: number;
    lineTotal: number;
    hasAliasSaved: boolean;
  }>;
  totalAmountEur: number;
  uploadedDoc: UniversalParsedDocument | null;
  uploadedDocUrl: string | null;
  onUploadUniversalDoc: (file: File) => void;
  onSelectUploadedSheet: (sheetIdx: number) => void;
}) {
  const nowServer = new Date();
  const serverTs = `${nowServer.toISOString().slice(0, 10)} ${nowServer.toTimeString().slice(0, 8)}`;
  const nfrOcrOk = aiConfidencePct >= 92;

  return (
    <div
      className="erp-split-left"
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: '#f1f5f9',
        borderRight: '1px solid #cbd5e1',
      }}
    >
      {/* Left Pane Controls */}
      <div
        style={{
          padding: '10px 14px',
          background: '#ffffff',
          borderBottom: '1px solid #e2e8f0',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div className="seg">
          <button
            type="button"
            className={previewKind === 'scan' ? 'active' : ''}
            onClick={() => setPreviewKind('scan')}
          >
            Оригинал / OCR скан
          </button>
          <button
            type="button"
            className={previewKind === 'ramp_photo' ? 'active' : ''}
            onClick={() => setPreviewKind('ramp_photo')}
          >
            Снимка таблет (Рампа)
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            title="Намали мащаба"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.1).toFixed(2))))}
          >
            -
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Върни 100%"
            onClick={() => setZoom(1)}
            style={{ minWidth: 52, fontVariantNumeric: 'tabular-nums' }}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Увеличи документа"
            onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
          >
            +
          </button>
        </div>
      </div>

      {/* AI OCR Bar */}
      <div
        style={{
          padding: '8px 14px',
          background: nfrOcrOk ? '#eff6ff' : '#fef2f2',
          borderBottom: `1px solid ${nfrOcrOk ? '#bfdbfe' : '#fecaca'}`,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className={`badge ${nfrOcrOk ? 'green' : 'red'}`}>
            Шаблонно разчитане (демо без AI): {aiConfidencePct.toFixed(1)}% ·{' '}
            {nfrOcrOk ? 'NFR-5 ≥ 92% ✓' : 'Под 92% NFR-5'}
          </span>
          <span className="badge slate">ЕИК: {supplier?.eik || supplierEikLabel}</span>
          {missingOrigOver3Days && (
            <span className="badge red">
              Липсващ оригинал &gt; 3 дни ({missingOrigDays} д. · по снимка)
            </span>
          )}
          {ocrNote && (
            <span style={{ fontSize: 11.5, color: '#1e3a8a', fontWeight: 600 }}>{ocrNote}</span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm" onClick={onSimulateLowConfidenceOcr}>
            Тест &lt;92% шаблон
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={onSimulateOcr}>
            Тестов шаблон #{((presetIndex + 1) % OCR_SIMULATION_PRESETS.length) + 1} (без AI)
          </button>
        </div>
      </div>

      {/* Scrollable Document Sheet / Tablet Photo */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <ErpUniversalUploadDropzone
          compact
          onFileSelected={onUploadUniversalDoc}
          buttonLabel="+ Качи файл (PDF / Excel / Word / CSV / Снимка)"
          subLabel="Разчита автоматично №, дата, доставчик, ЕИК, редове и ЗДДС"
        />
        {(uploadedDoc || uploadedDocUrl) && (
          <ErpUniversalDocViewer
            parsedDoc={uploadedDoc}
            fileUrl={uploadedDocUrl}
            zoomPct={Math.round(zoom * 100)}
            onZoomChange={(pct) => setZoom(Number((pct / 100).toFixed(2)))}
            onSelectSheet={onSelectUploadedSheet}
            minHeight={280}
          />
        )}
        <div
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: 'top center',
            transition: 'transform 140ms ease',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {previewKind === 'scan' ? (
            <div
              style={{
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: 10,
                padding: 16,
                boxShadow: '0 4px 14px rgba(15,23,42,0.06)',
                position: 'relative',
                overflow: 'hidden',
              }}
            >
              {/* Watermark Band */}
              <div
                style={{
                  background: clockDriftSimulated ? '#fef2f2' : '#f8fafc',
                  border: `1px dashed ${clockDriftSimulated ? '#ef4444' : '#94a3b8'}`,
                  borderRadius: 6,
                  padding: '6px 10px',
                  marginBottom: 12,
                  fontSize: 11,
                  color: clockDriftSimulated ? '#b91c1c' : '#334155',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span>
                  <strong>Час сървър:</strong> {serverTs}{' '}
                  {clockDriftSimulated ? '(Локален +14 мин АЛАРМА!)' : '(Локален = Сървър)'}
                </span>
                <span>
                  <strong>GPS:</strong> {siteLabel} · В геозона
                </span>
                <span>
                  <strong>ANPR:</strong> {anprPlate || 'CB 4821 KP'}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  borderBottom: '2px solid #0f172a',
                  paddingBottom: 10,
                  marginBottom: 12,
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ fontSize: 10.5, color: '#64748b', textTransform: 'uppercase' }}>
                    {docMode === 'invoice'
                      ? 'ВХОДЯЩ ДАНЪЧЕН ДОКУМЕНТ (ОРИГИНАЛ)'
                      : 'СТОКОВА РАЗПИСКА / ПРИЕМЕН ПРОТОКОЛ'}
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a' }}>
                    {docNumber || 'Ф-2026-НОВА'}
                  </div>
                  <div style={{ fontSize: 12, color: '#475569' }}>Дата: {issuedAt}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
                    {supplier?.name || 'Доставчик'}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#64748b' }}>
                    ЕИК / ДДС №: BG{supplier?.eik || supplierEikLabel}
                  </div>
                  <span
                    className={`badge ${receiptPhase === 'phase2_original' ? 'green' : 'amber'}`}
                    style={{ marginTop: 4 }}
                  >
                    {receiptPhase === 'phase2_original'
                      ? 'ФАЗА 2 · ХАРТИЕН ОРИГИНАЛ'
                      : 'ФАЗА 1 · ОПЕРАТИВЕН СКАН'}
                  </span>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                  marginBottom: 12,
                  fontSize: 11.5,
                  color: '#334155',
                  background: '#f8fafc',
                  padding: 8,
                  borderRadius: 6,
                }}
              >
                <div>
                  <div style={{ color: '#64748b', fontSize: 10.5 }}>ПОЛУЧАТЕЛ</div>
                  <strong>АРТЕКС ИНЖЕНЕРИНГ АД</strong>
                  <div>ЕИК 121285409 · София</div>
                </div>
                <div>
                  <div style={{ color: '#64748b', fontSize: 10.5 }}>ОБЕМ / РАЗТОВАРИЩЕ</div>
                  <strong>{warehouseLabel}</strong>
                  <div>{siteLabel}</div>
                </div>
              </div>

              {/* Extracted Document Lines */}
              <table className="erp-table" style={{ fontSize: 11.5 }}>
                <thead>
                  <tr>
                    <th>Текст по документ на доставчика (Речник)</th>
                    <th style={{ textAlign: 'right' }}>К-во</th>
                    <th style={{ textAlign: 'right' }}>Ед. €</th>
                    <th style={{ textAlign: 'right' }}>Общо €</th>
                  </tr>
                </thead>
                <tbody>
                  {linePreviews.map((ln) => (
                    <tr key={ln.id}>
                      <td>
                        <div style={{ fontWeight: 600, color: '#0f172a' }}>
                          {ln.vendorText || ln.mappedName}
                        </div>
                        <div style={{ fontSize: 10.5, color: ln.hasAliasSaved ? '#15803d' : '#b45309' }}>
                          {ln.hasAliasSaved
                            ? `Свързано: ${ln.mappedName}`
                            : `Предложение: ${ln.mappedName} (незапомнено)`}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {ln.baseQty} {fmtUnitBg(ln.unit)}
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {fmtScopedEur(ln.unitPriceEur, canSeePrices)}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {fmtScopedEur(ln.lineTotal, canSeePrices)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div
                style={{
                  marginTop: 12,
                  paddingTop: 8,
                  borderTop: '1px solid #e2e8f0',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div style={{ fontSize: 11, color: '#475569' }}>
                  Сертификат:{' '}
                  <strong>
                    {certificateAttached
                      ? certificateName || 'Прикачен EN сертификат'
                      : 'Няма прикачен'}
                  </strong>
                </div>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>
                  ОБЩО: {fmtScopedEur(totalAmountEur, canSeePrices)}
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                background: '#0f172a',
                color: '#f8fafc',
                borderRadius: 10,
                padding: 16,
                border: '1px solid #334155',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 10,
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <span className="badge blue">ТАБЛЕТ НА РАМПА · СНИМКА НА ЖИВО</span>
                <span style={{ fontSize: 11, color: '#94a3b8' }}>Защитен видеопоток от камера</span>
              </div>
              <div
                style={{
                  minHeight: 210,
                  borderRadius: 8,
                  background:
                    'linear-gradient(135deg, rgba(30,58,138,0.85), rgba(15,23,42,0.95))',
                  border: '1px solid #475569',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  padding: 14,
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                  <span style={{ background: 'rgba(15,23,42,0.75)', padding: '3px 8px', borderRadius: 4 }}>
                    CAM-RAMP-01 · {warehouseLabel}
                  </span>
                  <span style={{ background: 'rgba(21,128,61,0.85)', padding: '3px 8px', borderRadius: 4 }}>
                    ANPR: {anprPlate || 'CB 4821 KP'}
                  </span>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>
                    {supplier?.name || 'Доставчик'} · {docNumber || 'Рампа прием'}
                  </div>
                  <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                    {linePreviews.map((l) => `${l.mappedName} (${l.baseQty} ${fmtUnitBg(l.unit)})`).join(' · ')}
                  </div>
                  {cameraPhotos.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'center', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {cameraPhotos.map((ph) => (
                        <span key={ph} className="badge green">
                          {ph}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: '#e2e8f0',
                    background: 'rgba(15,23,42,0.78)',
                    padding: '6px 10px',
                    borderRadius: 6,
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 6,
                  }}
                >
                  <span>
                    Сървърно време (UTC): {serverTs}{' '}
                    {clockDriftSimulated ? '· Локален +14 мин (АЛАРМА)' : '· (Точно време)'}
                  </span>
                  <span>GPS геозона: {gpsStatusLabel}</span>
                </div>
                {photoUploadError && (
                  <div style={{ fontSize: 11.5, color: '#fca5a5', fontWeight: 600 }}>
                    {photoUploadError}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <label
                  className="btn btn-sm btn-primary"
                  style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <ErpIcon name="cam" size={14} />
                  <span>{photoUploadBusy ? 'Качване в Storage...' : 'Качи реална снимка'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    multiple
                    disabled={photoUploadBusy}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      onUploadEvidenceFiles(e.target.files);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  disabled={gpsCheckBusy}
                  onClick={onCheckGpsGeofence}
                >
                  <ErpIcon name="pin" size={14} />
                  <span>{gpsCheckBusy ? 'Засичане GPS...' : 'Провери GPS геозона'}</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${clockDriftSimulated ? 'active' : ''}`}
                  style={
                    clockDriftSimulated
                      ? { background: '#dc2626', color: '#fff', borderColor: '#b91c1c' }
                      : undefined
                  }
                  onClick={onToggleClockDrift}
                >
                  {clockDriftSimulated
                    ? 'Симулация +14 мин часовник: ВКЛ'
                    : 'Тествай манипулация часовник >5 мин'}
                </button>
              </div>
            </div>
          )}

          {/* Extracted Field Dictionary Metadata Strip */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              padding: 10,
              fontSize: 12,
            }}
          >
            <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>
              Разпознати полета по речник на доставчици
            </div>
            <div style={{ color: '#475569', lineHeight: 1.5 }}>
              Системата съпоставя текстовите описания от фактурата с вътрешния номенклатурен код.
              Запомнените съответствия автоматично попълват следващи фактури от същия доставчик.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Split-screen ERP document capture modal (42% original scan/tablet photo preview left,
 * 58% structured two-phase intake, 2.3 mapping dictionary, 2.6 dual UoM, 2.12 row-level
 * 3-way match, 2.5 hold/claim stop-signal and 2.2 multi-site allocation right).
 */
export function ErpDocumentReceiptInvoiceModal({
  mode,
  onClose,
  initialDoc,
  initialSubTab,
}: {
  mode: 'receipt' | 'invoice' | null;
  onClose: () => void;
  initialDoc?: ErpSplitDocumentTarget | null;
  initialSubTab?: string;
}) {
  if (!mode && !initialDoc) return null;
  const modalKey = `${initialDoc?.docKind || mode || 'invoice'}-${initialDoc?.id || 'new'}-${initialSubTab || ''}`;
  return (
    <ErpSplitModalInner
      key={modalKey}
      mode={mode}
      onClose={onClose}
      initialDoc={initialDoc}
      initialSubTab={initialSubTab}
    />
  );
}

function buildInitialSplitState(
  state: ReturnType<typeof useErp>['state'],
  selectedSiteId: string,
  mode: 'receipt' | 'invoice' | null,
  initialDoc?: ErpSplitDocumentTarget | null,
  initialSubTab?: string
) {
  const defaultMat = state.materials[0];
  const fallbackSite = defaultSiteIdForScope(selectedSiteId, state.sites);

  if (initialDoc?.docKind === 'invoice') {
    const inv: ErpInvoice | undefined = state.invoices.find(
      (i) => i.id === initialDoc.id
    );
    if (inv) {
      return {
        docMode: 'invoice' as const,
        previewKind: 'scan' as const,
        aiConfidencePct: inv.aiConfidencePct || 97.6,
        ocrNote: 'Заредена фактура от регистъра за преглед / сверка',
        docNumber: inv.number,
        issuedAt: inv.issuedAt || '2026-11-15',
        supplierId: inv.supplierId || state.suppliers[0]?.id || '',
        orderId: inv.orderId || '',
        deliveryId: inv.deliveryId || '',
        toWarehouseId: state.warehouses[0]?.id || '',
        anprPlate: 'CB 4821 KP',
        receiptPhase: (inv.receiptPhase || 'phase1_operational') as
          | 'phase1_operational'
          | 'phase2_original',
        certificateAttached: true,
        certificateName: 'CERT-EN10080-2026.pdf',
        batchNo: 'ПАР-2026-11A',
        hasDamage: false,
        damageNotes: '',
        siteAllocations:
          inv.siteAllocations.length > 0
            ? inv.siteAllocations.map((a) => ({ siteId: a.siteId, pct: a.pct }))
            : [{ siteId: fallbackSite, pct: 100 }],
        lines:
          inv.lineItems && inv.lineItems.length > 0
            ? inv.lineItems.map((it, idx) => ({
                id: `inv-ln-${idx}`,
                vendorDescription: it.materialName,
                materialId: it.materialId,
                qtyMode: 'primary' as const,
                inputQty: it.invoicedQty,
                unitPriceEur: it.unitPriceEur,
                orderedQtyOverride: it.orderedQty,
                receivedQtyOverride: it.receivedQty,
              }))
            : defaultMat
              ? [
                  {
                    id: 'inv-ln-0',
                    vendorDescription: defaultMat.name,
                    materialId: defaultMat.id,
                    qtyMode: 'primary' as const,
                    inputQty: inv.threeWayMatch.invoiceQty || 1,
                    unitPriceEur:
                      inv.threeWayMatch.invoiceQty > 0
                        ? Number(
                            (
                              inv.totalAmountEur / inv.threeWayMatch.invoiceQty
                            ).toFixed(2)
                          )
                        : inv.totalAmountEur,
                  },
                ]
              : [],
      };
    }
  }

  if (initialDoc?.docKind === 'receipt') {
    const del: ErpDelivery | undefined = state.deliveries.find(
      (d) => d.id === initialDoc.id
    );
    if (del) {
      const mat = state.materials.find((m) => m.id === del.materialId) || defaultMat;
      return {
        docMode: 'receipt' as const,
        previewKind: 'ramp_photo' as const,
        aiConfidencePct: 96.4,
        ocrNote: 'Заредена стокова разписка (Рампа) за фактуриране / оригинал',
        docNumber: del.code,
        issuedAt: (del.createdAt || '').slice(0, 10) || '2026-11-15',
        supplierId: del.supplierId || state.suppliers[0]?.id || '',
        orderId: del.orderId || '',
        deliveryId: del.id,
        toWarehouseId: del.toWarehouseId || state.warehouses[0]?.id || '',
        anprPlate: del.anprPlate || 'CB 4821 KP',
        receiptPhase: (del.receiptPhase || 'phase1_operational') as
          | 'phase1_operational'
          | 'phase2_original',
        certificateAttached: Boolean(del.certificateAttached),
        certificateName: del.certificateName || 'CERT-RAMP-2026.pdf',
        batchNo: del.batchNo || 'ПАР-2026',
        hasDamage: Boolean(del.hasDamage),
        damageNotes: del.damageNotes || '',
        siteAllocations: [{ siteId: del.siteId || fallbackSite, pct: 100 }],
        lines: mat
          ? [
              {
                id: 'del-ln-0',
                vendorDescription: mat.supplierMappings[0] || mat.name,
                materialId: mat.id,
                qtyMode: 'primary' as const,
                inputQty: del.qtyReceived,
                unitPriceEur: mat.unitPriceEur,
                receivedQtyOverride: del.qtyReceived,
                orderedQtyOverride: del.qtyExpected,
              },
            ]
          : [],
      };
    }
  }

  const nextMode =
    mode || (initialSubTab === 'wh_receipts' ? ('receipt' as const) : ('invoice' as const));
  return {
    docMode: nextMode,
    previewKind: (nextMode === 'receipt' ? 'ramp_photo' : 'scan') as
      | 'scan'
      | 'ramp_photo',
    aiConfidencePct: 96.4,
    ocrNote: '',
    docNumber:
      nextMode === 'receipt'
        ? `ДОС-${2610 + state.deliveries.length}`
        : `Ф-2026-${1240 + state.invoices.length}`,
    issuedAt: '2026-11-15',
    supplierId: state.suppliers[0]?.id || '',
    orderId: '',
    deliveryId: '',
    toWarehouseId: state.warehouses[0]?.id || '',
    anprPlate: 'CB 4821 KP',
    receiptPhase: 'phase1_operational' as const,
    certificateAttached: true,
    certificateName: 'CERT-EN10080-2026.pdf',
    batchNo: 'ПАР-2026-11A',
    hasDamage: false,
    damageNotes: '',
    siteAllocations: [{ siteId: fallbackSite, pct: 100 }],
    lines: defaultMat
      ? [
          {
            id: 'ln-init-1',
            vendorDescription:
              defaultMat.supplierMappings[0] || `${defaultMat.name} (връзка)`,
            materialId: defaultMat.id,
            qtyMode: 'primary' as const,
            inputQty: 25,
            unitPriceEur: defaultMat.unitPriceEur,
          },
        ]
      : [],
  };
}

function ErpSplitModalInner({
  mode,
  onClose,
  initialDoc,
  initialSubTab,
}: {
  mode: 'receipt' | 'invoice' | null;
  onClose: () => void;
  initialDoc?: ErpSplitDocumentTarget | null;
  initialSubTab?: string;
}) {
  const {
    storageUid,
    state,
    selectedSiteId,
    busy,
    runMutation,
    can,
    canSeePrices,
    effectiveRole,
    lockedSiteId,
    showToast,
  } = useErp();

  const [mismatchUnlockComment, setMismatchUnlockComment] = useState<string>('');

  const [initSeed] = useState(() =>
    buildInitialSplitState(state, selectedSiteId, mode, initialDoc, initialSubTab)
  );

  const [docMode, setDocMode] = useState<'receipt' | 'invoice'>(initSeed.docMode);
  const [previewKind, setPreviewKind] = useState<'scan' | 'ramp_photo'>(
    initSeed.previewKind
  );
  const [zoom, setZoom] = useState<number>(1);
  const [presetIndex, setPresetIndex] = useState<number>(0);
  const [aiConfidencePct, setAiConfidencePct] = useState<number>(
    initSeed.aiConfidencePct
  );
  const [ocrNote, setOcrNote] = useState<string>(initSeed.ocrNote);
  const [supplierEikLabel, setSupplierEikLabel] = useState<string>('131456789');

  // Header fields
  const [docNumber, setDocNumber] = useState<string>(initSeed.docNumber);
  const [issuedAt, setIssuedAt] = useState<string>(initSeed.issuedAt);
  const loadedInvInit =
    initialDoc?.docKind === 'invoice'
      ? state.invoices.find((i) => i.id === initialDoc.id)
      : undefined;
  const [docType, setDocType] = useState<InvoiceDocType>(
    loadedInvInit?.docType || '01_invoice'
  );
  const [priceMode, setPriceMode] = useState<InvoicePriceMode>(
    loadedInvInit?.priceMode || state.settings.defaultInvoicePriceMode || 'excl_vat'
  );
  const [vatRegime, setVatRegime] = useState<InvoiceVatRegime>(
    loadedInvInit?.vatRegime || '20_standard'
  );
  const [taxEventDate, setTaxEventDate] = useState<string>(
    loadedInvInit?.taxEventDate || initSeed.issuedAt
  );
  const [dueDate, setDueDate] = useState<string>(
    loadedInvInit?.dueDate || addDaysIso(initSeed.issuedAt, 30)
  );
  const [supplierId, setSupplierId] = useState<string>(initSeed.supplierId);
  const [orderId, setOrderId] = useState<string>(initSeed.orderId);
  const [deliveryId, setDeliveryId] = useState<string>(initSeed.deliveryId);
  const [toWarehouseId, setToWarehouseId] = useState<string>(initSeed.toWarehouseId);
  const [anprPlate, setAnprPlate] = useState<string>(initSeed.anprPlate);

  // 2.1 Two-Phase + 2.4 Certificate + Direct receipt
  const [receiptPhase, setReceiptPhase] = useState<
    'phase1_operational' | 'phase2_original'
  >(initSeed.receiptPhase);
  const [certificateAttached, setCertificateAttached] = useState<boolean>(
    initSeed.certificateAttached
  );
  const [certificateName, setCertificateName] = useState<string>(
    initSeed.certificateName
  );
  const [batchNo, setBatchNo] = useState<string>(initSeed.batchNo);
  const [hasDamage, setHasDamage] = useState<boolean>(initSeed.hasDamage);
  const [damageNotes, setDamageNotes] = useState<string>(initSeed.damageNotes);
  const [alsoReceiveStock, setAlsoReceiveStock] = useState<boolean>(false);

  // 2.2 Site Allocations (1-4 sites)
  const [siteAllocations, setSiteAllocations] = useState<
    Array<{ siteId: string; pct: number }>
  >(initSeed.siteAllocations);

  // Line items (2.3, 2.6, 2.12)
  const [lines, setLines] = useState<DocLineDraft[]>(initSeed.lines);
  const [uploadedUniversalDoc, setUploadedUniversalDoc] = useState<UniversalParsedDocument | null>(null);
  const [uploadedUniversalUrl, setUploadedUniversalUrl] = useState<string | null>(null);
  const [cameraPhotos, setCameraPhotos] = useState<string[]>([]);
  const [photoUploadBusy, setPhotoUploadBusy] = useState<boolean>(false);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsStatusLabel, setGpsStatusLabel] = useState<string>('Не е измерена позиция (натиснете бутона за GPS)');
  const [gpsCheckBusy, setGpsCheckBusy] = useState<boolean>(false);
  const [enforceDamagePhoto, setEnforceDamagePhoto] = useState<boolean>(true);
  const [clockDriftSimulated, setClockDriftSimulated] = useState<boolean>(false);
  const [packagingQty, setPackagingQty] = useState<number>(0);
  const [packagingType, setPackagingType] = useState<'pallet' | 'cable_drum'>('pallet');
  const [depositEur, setDepositEur] = useState<number>(0);
  const [resolvePanelOpen, setResolvePanelOpen] = useState<boolean>(false);
  const [resolveType, setResolveType] = useState<'replacement' | 'credit_note' | 'deduction'>('credit_note');
  const [resolveDocCode, setResolveDocCode] = useState<string>('КИ-2026-091');
  const [resolveStopRef, setResolveStopRef] = useState<string>('STOP-2026-01');
  const [resolveNote, setResolveNote] = useState<string>('Признато кредитно известие / подмяна от доставчик');

  const activeSupplier = state.suppliers.find((s) => s.id === supplierId);
  const linkedOrder: ErpOrder | undefined = state.orders.find((o) => o.id === orderId);
  const linkedDelivery: ErpDelivery | undefined = state.deliveries.find(
    (d) => d.id === deliveryId
  );
  const activeWarehouse = state.warehouses.find((w) => w.id === toWarehouseId);
  const primarySiteId =
    siteAllocations[0]?.siteId || defaultSiteIdForScope(selectedSiteId, state.sites);
  const primarySiteLabel =
    state.sites.find((s) => s.id === primarySiteId)?.name || 'Обект Златен Век';

  const handleSelectOrder = (nextOrderId: string) => {
    setOrderId(nextOrderId);
    const ord = state.orders.find((o) => o.id === nextOrderId);
    if (!ord) return;
    setSupplierId(ord.supplierId);
    setSiteAllocations([{ siteId: ord.siteId, pct: 100 }]);
    const matchingDel = state.deliveries.find((d) => d.orderId === ord.id);
    if (matchingDel) {
      setDeliveryId(matchingDel.id);
      setToWarehouseId(matchingDel.toWarehouseId);
      setReceiptPhase(matchingDel.receiptPhase || 'phase1_operational');
    }
    if (ord.items.length > 0) {
      setLines(
        ord.items.map((it, idx) => {
          const mat = state.materials.find((m) => m.id === it.materialId);
          return {
            id: `ord-ln-${idx}`,
            vendorDescription: mat?.supplierMappings[0] || mat?.name || it.materialId,
            materialId: it.materialId,
            qtyMode: 'primary',
            inputQty: it.qtyOrdered,
            unitPriceEur: it.unitPriceEur,
            orderedQtyOverride: it.qtyOrdered,
            receivedQtyOverride:
              matchingDel && matchingDel.materialId === it.materialId
                ? matchingDel.qtyReceived
                : it.qtyOrdered,
          };
        })
      );
    }
  };

  const handleSelectDelivery = (nextDeliveryId: string) => {
    setDeliveryId(nextDeliveryId);
    const del = state.deliveries.find((d) => d.id === nextDeliveryId);
    if (!del) return;
    if (del.supplierId) setSupplierId(del.supplierId);
    if (del.orderId) setOrderId(del.orderId);
    setToWarehouseId(del.toWarehouseId);
    if (del.siteId) setSiteAllocations([{ siteId: del.siteId, pct: 100 }]);
    setCertificateAttached(Boolean(del.certificateAttached));
    setCertificateName(del.certificateName || 'CERT-RAMP.pdf');
    setAnprPlate(del.anprPlate || 'CB 4821 KP');
    const mat = state.materials.find((m) => m.id === del.materialId);
    if (mat) {
      setLines([
        {
          id: 'del-sync-0',
          vendorDescription: mat.supplierMappings[0] || mat.name,
          materialId: mat.id,
          qtyMode: 'primary',
          inputQty: del.qtyReceived,
          unitPriceEur: mat.unitPriceEur,
          receivedQtyOverride: del.qtyReceived,
          orderedQtyOverride: del.qtyExpected,
        },
      ]);
    }
  };

  const applyParsedModalDocument = (doc: UniversalParsedDocument) => {
    const meta = doc.extractedMeta;
    if (meta.docNumber) setDocNumber(meta.docNumber);
    if (meta.docDate) {
      setIssuedAt(meta.docDate);
      setTaxEventDate(meta.docDate);
      const sup = meta.matchedSupplierId
        ? state.suppliers.find((s) => s.id === meta.matchedSupplierId)
        : activeSupplier;
      setDueDate(addDaysIso(meta.docDate, sup?.paymentTermsDays || 30));
    }
    if (meta.matchedSupplierId) setSupplierId(meta.matchedSupplierId);
    if (meta.matchedSiteId) {
      setSiteAllocations([{ siteId: meta.matchedSiteId, pct: 100 }]);
      const st = state.sites.find((s) => s.id === meta.matchedSiteId);
      if (st?.warehouseId) setToWarehouseId(st.warehouseId);
    }
    if (meta.plateNumber) setAnprPlate(meta.plateNumber);
    if (meta.batchNo) setBatchNo(meta.batchNo);
    if (meta.priceMode === 'incl_vat') setPriceMode('incl_vat');

    if (doc.extractedLines.length > 0) {
      const nextLines: DocLineDraft[] = doc.extractedLines.map((ln, idx) => {
        const mat =
          (ln.matchedMaterialId
            ? state.materials.find((m) => m.id === ln.matchedMaterialId)
            : undefined) ||
          findMaterialMatchForVendorLine(state.materials, ln.rawDescription, ln.rawCode) ||
          state.materials[0];
        return {
          id: `udr-mod-${Date.now()}-${idx}`,
          vendorDescription: ln.rawDescription,
          materialId: mat?.id || '',
          qtyMode: 'primary',
          inputQty: ln.quantity,
          unitPriceEur: ln.unitPriceEur > 0 ? ln.unitPriceEur : mat?.unitPriceEur || 0,
        };
      });
      setLines(nextLines);
      setAiConfidencePct(96.8);
      setOcrNote(`Разчетени ${nextLines.length} позиции от ${doc.fileName}`);
      return nextLines.length;
    }
    return 0;
  };

  const handleUploadUniversalDocInModal = async (file: File) => {
    try {
      const doc = await readUniversalBusinessDocument(file, {
        catalogContext: {
          materials: state.materials,
          kssMappingRules: state.kssMappingRules,
          suppliers: state.suppliers,
          sites: state.sites,
        },
      });
      setUploadedUniversalDoc(doc);
      if (doc.format === 'pdf' || doc.format === 'image') {
        setUploadedUniversalUrl(URL.createObjectURL(file));
      } else {
        setUploadedUniversalUrl(null);
      }
      const count = applyParsedModalDocument(doc);
      showToast(
        count > 0
          ? `Файлът ${file.name} е разчетен (${count} позиции).`
          : `Файлът ${file.name} е зареден за преглед.`,
        'ok'
      );
    } catch {
      showToast('Неуспешно разчитане на качения файл.', 'err');
    }
  };

  const handleSelectUploadedSheetInModal = (sheetIdx: number) => {
    if (!uploadedUniversalDoc) return;
    const nextDoc = selectSheetFromParsedDoc(uploadedUniversalDoc, sheetIdx, {
      materials: state.materials,
      kssMappingRules: state.kssMappingRules,
      suppliers: state.suppliers,
      sites: state.sites,
    });
    setUploadedUniversalDoc(nextDoc);
    applyParsedModalDocument(nextDoc);
  };

  const handleUploadEvidenceFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setPhotoUploadBusy(true);
    setPhotoUploadError(null);
    const uploadedNames: string[] = [];
    try {
      for (const file of Array.from(fileList)) {
        const res = await uploadErpEvidencePhoto({
          uid: storageUid,
          folder: hasDamage ? 'claims' : 'deliveries',
          file,
        });
        uploadedNames.push(`${res.fileName} (${Math.round(res.sizeBytes / 1024)} KB)`);
      }
      setCameraPhotos((prev) => [...prev, ...uploadedNames]);
      setPreviewKind('ramp_photo');
      showToast(`Качени ${uploadedNames.length} снимки в Firebase Storage.`, 'ok');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Качването в Firebase Storage не успя (проверете Storage правилата/връзката).';
      setPhotoUploadError(msg);
      showToast(msg, 'err');
    } finally {
      setPhotoUploadBusy(false);
    }
  };

  const handleCheckGpsGeofence = async () => {
    setGpsCheckBusy(true);
    const pos = await requestCurrentGpsPosition();
    setGpsCheckBusy(false);
    if (!pos.ok) {
      setGpsStatusLabel(pos.error);
      showToast(pos.error, 'warn');
      return;
    }
    setGpsCoords({ lat: pos.lat, lng: pos.lng });
    const siteObj = state.sites.find((s) => s.id === primarySiteId);
    if (siteObj) {
      const geo = evaluateSiteGeofence(pos.lat, pos.lng, siteObj);
      setGpsStatusLabel(`${geo.statusLabel} (точност ±${pos.accuracyM} м)`);
      showToast(geo.statusLabel, geo.inside ? 'ok' : 'warn');
    } else {
      setGpsStatusLabel(`GPS: ${pos.lat}, ${pos.lng} (±${pos.accuracyM} м)`);
    }
  };

  const handleSimulateLowConfidenceOcr = () => {
    setPreviewKind('scan');
    setDocMode('invoice');
    setAiConfidencePct(86.4);
    setOcrNote('Точност по шаблон 86.4% (< 92% NFR-5) - изисква ръчна проверка (демо без AI)!');
  };

  const handleSimulateOcr = () => {
    const nextIdx = (presetIndex + 1) % OCR_SIMULATION_PRESETS.length;
    setPresetIndex(nextIdx);
    const preset = OCR_SIMULATION_PRESETS[nextIdx];
    setPreviewKind('scan');
    setDocMode('invoice');
    setDocNumber(preset.docNumber);
    setIssuedAt(preset.issuedAt);
    setAnprPlate(preset.anprPlate);
    setAiConfidencePct(preset.confidencePct);
    setSupplierEikLabel(preset.supplierEik);
    setOcrNote(`Тестов шаблон (без AI): ${preset.label}`);

    const matchedSup =
      state.suppliers.find((s) => s.eik === preset.supplierEik) ||
      state.suppliers.find((s) =>
        s.name.toLowerCase().includes(preset.supplierName.split(' ')[0].toLowerCase())
      );
    if (matchedSup) setSupplierId(matchedSup.id);

    setLines(
      preset.vendorLines.map((vl, idx) => {
        const mat =
          findMaterialMatchForVendorLine(state.materials, vl.vendorText, vl.preferCode) ||
          state.materials[0];
        return {
          id: `ocr-${nextIdx}-${idx}`,
          vendorDescription: vl.vendorText,
          materialId: mat?.id || '',
          qtyMode: 'primary',
          inputQty: vl.qty,
          unitPriceEur: vl.unitPriceEur,
        };
      })
    );
  };

  const activeVatRate = getVatRateForRegime(vatRegime, state.settings.taxRegimes);

  // Evaluate each line item for 3-Way Match, dual UoM, and mapping status (always on Net / ДО when incl_vat)
  const computedLines = useMemo(() => {
    return lines.map((line) => {
      const mat = state.materials.find((m) => m.id === line.materialId);
      const baseQty = computeLineBaseQty(line, mat);
      const enteredUnit = Number(line.unitPriceEur) || 0;
      const netUnitPriceEur =
        docMode === 'invoice' && priceMode === 'incl_vat' && activeVatRate > 0
          ? Number((enteredUnit / (1 + activeVatRate / 100)).toFixed(4))
          : enteredUnit;
      const lineTotal = Number((baseQty * enteredUnit).toFixed(2));
      const orderLine = linkedOrder?.items.find((it) => it.materialId === line.materialId);
      const orderedQty =
        line.orderedQtyOverride ?? (orderLine ? orderLine.qtyOrdered : baseQty);
      const receivedQty =
        line.receivedQtyOverride ??
        (linkedDelivery && linkedDelivery.materialId === line.materialId
          ? linkedDelivery.qtyReceived
          : baseQty);
      const contractPrice = orderLine?.unitPriceEur ?? mat?.unitPriceEur ?? netUnitPriceEur;

      const qtyMismatch =
        (linkedOrder !== undefined && Math.abs(baseQty - orderedQty) > 0.01) ||
        (linkedDelivery !== undefined && Math.abs(baseQty - receivedQty) > 0.01);
      const priceMismatch =
        contractPrice > 0 &&
        Math.abs(netUnitPriceEur - contractPrice) >
          Math.max(0.01, contractPrice * 0.005);
      const hasDeviation =
        qtyMismatch || priceMismatch || Boolean(linkedDelivery?.hasDamage);
      const excessEur = Number(
        Math.max(
          0,
          (baseQty - Math.min(orderedQty, receivedQty)) * netUnitPriceEur +
            Math.max(0, netUnitPriceEur - contractPrice) * baseQty
        ).toFixed(2)
      );

      const aliasText = line.vendorDescription.trim();
      const hasAliasSaved =
        Boolean(aliasText) &&
        Boolean(mat?.supplierMappings.some((m) => m.trim().toLowerCase() === aliasText.toLowerCase()));

      return {
        line,
        mat,
        baseQty,
        netUnitPriceEur,
        lineTotal,
        orderedQty,
        receivedQty,
        contractPrice,
        qtyMismatch,
        priceMismatch,
        hasDeviation,
        excessEur,
        hasAliasSaved,
      };
    });
  }, [lines, state.materials, linkedOrder, linkedDelivery, docMode, priceMode, activeVatRate]);

  const rawEnteredLinesSum = useMemo(
    () => Number(computedLines.reduce((s, r) => s + r.lineTotal, 0).toFixed(2)),
    [computedLines]
  );
  const vatBreakdown = useMemo(
    () =>
      computeInvoiceVatBreakdown(
        rawEnteredLinesSum,
        priceMode,
        vatRegime,
        state.settings.taxRegimes
      ),
    [rawEnteredLinesSum, priceMode, vatRegime, state.settings.taxRegimes]
  );

  const threeWayEval = useMemo(
    () =>
      evaluateThreeWayMatchSummary({
        lines: computedLines.map((r) => {
          const enteredUnit = Number(r.line.unitPriceEur || 0);
          const netUnit =
            priceMode === 'incl_vat' && activeVatRate > 0
              ? Number((enteredUnit / (1 + activeVatRate / 100)).toFixed(4))
              : enteredUnit;
          return {
            materialId: r.line.materialId,
            materialName: r.mat?.name || r.line.vendorDescription,
            orderedQty: r.orderedQty,
            receivedQty: r.receivedQty,
            invoicedQty: r.baseQty,
            unitPriceEur: netUnit,
            contractPriceEur: r.contractPrice,
          };
        }),
        hasLinkedOrder: linkedOrder !== undefined,
        hasLinkedDelivery: linkedDelivery !== undefined,
        hasDamage: hasDamage || Boolean(linkedDelivery?.hasDamage),
        toleranceEur: state.settings.threeWayToleranceEur ?? 1,
      }),
    [
      computedLines,
      linkedOrder,
      linkedDelivery,
      hasDamage,
      state.settings.threeWayToleranceEur,
      priceMode,
      activeVatRate,
    ]
  );

  const totalInvoiceQty = threeWayEval.totalInvoicedQty;
  const totalAmountEur = vatBreakdown.costingAmount;
  const varianceEur = threeWayEval.varianceEur;
  const anyRowDeviation = threeWayEval.isMismatch;
  const pctSum = siteAllocations.reduce((s, a) => s + Number(a.pct || 0), 0);

  const existingInvoice =
    initialDoc?.docKind === 'invoice'
      ? state.invoices.find((i) => i.id === initialDoc.id)
      : undefined;
  const existingDelivery =
    initialDoc?.docKind === 'receipt'
      ? state.deliveries.find((d) => d.id === initialDoc.id)
      : undefined;

  const updateLine = (lineId: string, patch: Partial<DocLineDraft>) => {
    setLines((prev) => prev.map((l) => (l.id === lineId ? { ...l, ...patch } : l)));
  };

  const handleSaveMappingAlias = (matId: string, aliasText: string) => {
    const clean = aliasText.trim();
    if (!clean || !matId) return;
    void runMutation(
      (eng, ctx) =>
        eng.updateMaterialDetails(ctx, {
          materialId: matId,
          addSupplierMapping: clean,
        }),
      `Съответствието „${clean}“ е запомнено в речника.`
    );
  };

  const handleTriggerStopSignal = (rowSummary: string, amountEur: number) => {
    const targetAmount = amountEur > 0 ? amountEur : Math.max(100, Math.abs(varianceEur) || 250);
    void runMutation(
      (eng, ctx) =>
        eng.createReworkOrClaim(ctx, {
          kind: 'supplier_claim',
          siteId: primarySiteId,
          subcontractorId: supplierId || undefined,
          amountEur: targetAmount,
          reason: `Стоп-сигнал по ${docNumber}: ${rowSummary}`,
          photoAttachmentName: certificateName || 'DOKAZATELSTVO-SVERKA.jpg',
        }),
      `Издаден е Стоп-сигнал / Рекламация и плащането е задържано.`
    );
  };

  const handleSubmitDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    const validRows = computedLines.filter((r) => Boolean(r.mat) && r.baseQty > 0);
    if (validRows.length === 0) return;

    const clockNowIso = new Date().toISOString();
    const clockOfflineAt = clockDriftSimulated
      ? new Date(Date.now() + 14 * 60 * 1000).toISOString()
      : undefined;

    if (docMode === 'receipt') {
      const res = await runMutation(async (eng, ctx) => {
        for (let i = 0; i < validRows.length; i++) {
          const row = validRows[i];
          await eng.confirmDelivery(ctx, {
            orderId: orderId || undefined,
            supplierId: supplierId || undefined,
            toWarehouseId,
            siteId: primarySiteId,
            materialId: row.mat!.id,
            qtyExpected: row.orderedQty || row.baseQty,
            qtyReceived: row.baseQty,
            items: [
              {
                materialId: row.mat!.id,
                qtyExpected: row.orderedQty || row.baseQty,
                qtyReceived: row.baseQty,
                unitPriceEur: Number(row.netUnitPriceEur.toFixed(2)),
              },
            ],
            batchNo: batchNo || undefined,
            certificateAttached,
            certificateName: certificateAttached ? certificateName : undefined,
            hasDamage,
            damageNotes: hasDamage ? damageNotes || 'Констатирана щета на рампа' : undefined,
            photoNames: cameraPhotos,
            enforceDamagePhoto: hasDamage ? enforceDamagePhoto : false,
            anprPlate: anprPlate || undefined,
            receiptPhase,
            physicalOriginalReceived: receiptPhase === 'phase2_original',
            clockOfflineAt,
            clockServerAt: clockDriftSimulated ? clockNowIso : undefined,
            packagingQty: i === 0 && packagingQty > 0 ? packagingQty : undefined,
            packagingType: i === 0 && packagingQty > 0 ? packagingType : undefined,
            depositEur: i === 0 && depositEur > 0 ? depositEur : undefined,
            gpsLat: gpsCoords?.lat,
            gpsLng: gpsCoords?.lng,
          });
        }
        return true;
      }, `Стокова разписка ${docNumber} (${validRows.length} позиц.) е заприходена в склада.`);
      if (res) onClose();
      return;
    }

    const res = await runMutation(async (eng, ctx) => {
      let resolvedDeliveryId = deliveryId || undefined;
      if (alsoReceiveStock && !resolvedDeliveryId) {
        for (let i = 0; i < validRows.length; i++) {
          const row = validRows[i];
          const delRes = await eng.confirmDelivery(ctx, {
            orderId: orderId || undefined,
            supplierId: supplierId || undefined,
            toWarehouseId,
            siteId: primarySiteId,
            materialId: row.mat!.id,
            qtyExpected: row.orderedQty || row.baseQty,
            qtyReceived: row.baseQty,
            items: [
              {
                materialId: row.mat!.id,
                qtyExpected: row.orderedQty || row.baseQty,
                qtyReceived: row.baseQty,
                unitPriceEur: Number(row.netUnitPriceEur.toFixed(2)),
              },
            ],
            batchNo: batchNo || undefined,
            certificateAttached,
            certificateName: certificateAttached ? certificateName : undefined,
            hasDamage,
            damageNotes: hasDamage ? damageNotes || 'Констатирана щета при фактура' : undefined,
            photoNames: cameraPhotos,
            enforceDamagePhoto: hasDamage ? enforceDamagePhoto : false,
            anprPlate: anprPlate || undefined,
            receiptPhase,
            physicalOriginalReceived: receiptPhase === 'phase2_original',
            clockOfflineAt,
            clockServerAt: clockDriftSimulated ? clockNowIso : undefined,
            packagingQty: i === 0 && packagingQty > 0 ? packagingQty : undefined,
            packagingType: i === 0 && packagingQty > 0 ? packagingType : undefined,
            depositEur: i === 0 && depositEur > 0 ? depositEur : undefined,
            gpsLat: gpsCoords?.lat,
            gpsLng: gpsCoords?.lng,
          });
          if (!resolvedDeliveryId) {
            resolvedDeliveryId = delRes.delivery.id;
          }
        }
      }

      return eng.createInvoiceWith3WayMatch(ctx, {
        number: docNumber.trim(),
        supplierId,
        orderId: orderId || undefined,
        deliveryId: resolvedDeliveryId,
        invoiceQty: Number(totalInvoiceQty.toFixed(2)),
        totalAmountEur: rawEnteredLinesSum,
        docType,
        priceMode,
        vatRegime,
        issuedAt,
        taxEventDate,
        dueDate,
        siteAllocations,
        aiExtracted: true,
        receiptPhase,
        physicalOriginalReceived: receiptPhase === 'phase2_original',
        lineItems: validRows.map((row) => ({
          materialId: row.mat!.id,
          materialName: row.mat!.name,
          unit: row.mat!.unit,
          orderedQty: row.orderedQty,
          receivedQty: row.receivedQty,
          invoicedQty: row.baseQty,
          unitPriceEur: Number(row.line.unitPriceEur) || 0,
          totalEur: row.lineTotal,
        })),
      });
    }, `Фактура ${docNumber} (${validRows.length} позиц.) е осчетоводена с тройна сверка.`);
    if (res) onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="erp-split-modal"
        style={{
          width: 'min(1440px, 96vw)',
          height: 'min(92vh, 920px)',
          background: '#ffffff',
          borderRadius: 14,
          boxShadow: '0 24px 60px rgba(15,23,42,0.28)',
          border: '1px solid #cbd5e1',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          className="erp-split-header"
          style={{
            padding: '12px 18px',
            borderBottom: '1px solid #e2e8f0',
            background: '#ffffff',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <ErpIcon name="doc" size={18} />
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                {docMode === 'invoice'
                  ? 'Заприхождаване на Входяща Фактура на разделен екран (Тройна сверка)'
                  : 'Стокова разписка и Приемане на Рампа на разделен екран'}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Ляв панел 42%: Оригинален документ & Шаблонно разчитане | Десен панел 58%: ERP редове, Тройна сверка & 2.2 обекти
              </div>
            </div>
            {(existingInvoice || existingDelivery) && (
              <OriginBadge
                origin={existingInvoice?.recordOrigin || existingDelivery?.recordOrigin}
              />
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={`badge ${threeWayEval.tone}`} title={threeWayEval.reasons.join(' · ')}>
              {threeWayEval.badgeLabel}
            </span>
            <div className="seg">
              <button
                type="button"
                className={docMode === 'receipt' ? 'active' : ''}
                onClick={() => setDocMode('receipt')}
              >
                Стокова разписка
              </button>
              <button
                type="button"
                className={docMode === 'invoice' ? 'active' : ''}
                onClick={() => setDocMode('invoice')}
              >
                Входяща фактура
              </button>
            </div>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Затвори ✕
            </button>
          </div>
        </div>

        {/* Split-Screen 42% Left / 58% Right Body */}
        <form
          onSubmit={handleSubmitDocument}
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            className="erp-split-body"
            style={{
              flex: 1,
              minHeight: 0,
              display: 'grid',
              gridTemplateColumns: 'minmax(340px, 42%) minmax(460px, 58%)',
              overflow: 'hidden',
            }}
          >
            {/* LEFT 42% */}
            <SplitLeftDocumentPreview
              docMode={docMode}
              previewKind={previewKind}
              setPreviewKind={setPreviewKind}
              zoom={zoom}
              setZoom={setZoom}
              docNumber={docNumber}
              issuedAt={issuedAt}
              supplier={activeSupplier}
              supplierEikLabel={supplierEikLabel}
              anprPlate={anprPlate}
              siteLabel={primarySiteLabel}
              warehouseLabel={activeWarehouse?.name || 'Централен склад'}
              receiptPhase={receiptPhase}
              certificateAttached={certificateAttached}
              certificateName={certificateName}
              aiConfidencePct={aiConfidencePct}
              ocrNote={ocrNote}
              presetIndex={presetIndex}
              onSimulateOcr={handleSimulateOcr}
              onSimulateLowConfidenceOcr={handleSimulateLowConfidenceOcr}
              canSeePrices={canSeePrices}
              clockDriftSimulated={clockDriftSimulated}
              onToggleClockDrift={() => setClockDriftSimulated((v) => !v)}
              cameraPhotos={cameraPhotos}
              photoUploadBusy={photoUploadBusy}
              photoUploadError={photoUploadError}
              onUploadEvidenceFiles={handleUploadEvidenceFiles}
              gpsStatusLabel={gpsStatusLabel}
              gpsCheckBusy={gpsCheckBusy}
              onCheckGpsGeofence={handleCheckGpsGeofence}
              missingOrigOver3Days={Boolean(
                (existingInvoice || existingDelivery) &&
                  isMissingOriginalOver3Days(
                    existingInvoice?.issuedAt ||
                      existingDelivery?.createdAt.slice(0, 10) ||
                      issuedAt,
                    existingInvoice?.physicalOriginalReceived ??
                      existingDelivery?.physicalOriginalReceived
                  )
              )}
              missingOrigDays={daysSinceDate(
                existingInvoice?.issuedAt ||
                  existingDelivery?.createdAt.slice(0, 10) ||
                  issuedAt
              )}
              totalAmountEur={totalAmountEur}
              uploadedDoc={uploadedUniversalDoc}
              uploadedDocUrl={uploadedUniversalUrl}
              onUploadUniversalDoc={(f) => void handleUploadUniversalDocInModal(f)}
              onSelectUploadedSheet={handleSelectUploadedSheetInModal}
              linePreviews={computedLines.map((row) => ({
                id: row.line.id,
                vendorText: row.line.vendorDescription,
                mappedName: row.mat?.name || 'Неизбран материал',
                baseQty: row.baseQty,
                unit: fmtUnitBg(row.mat?.unit || 'бр.'),
                unitPriceEur: Number(row.line.unitPriceEur) || 0,
                lineTotal: row.lineTotal,
                hasAliasSaved: row.hasAliasSaved,
              }))}
            />

            {/* RIGHT 58% */}
            <div
              className="erp-split-right"
              style={{
                minHeight: 0,
                overflowY: 'auto',
                padding: '14px 18px',
                background: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              {/* Quick Actions for Loaded Draft / Invoice */}
              {(existingInvoice || existingDelivery) && (() => {
                const docDateStr =
                  existingInvoice?.issuedAt ||
                  existingDelivery?.createdAt.slice(0, 10) ||
                  issuedAt;
                const origOk =
                  existingInvoice?.physicalOriginalReceived ??
                  existingDelivery?.physicalOriginalReceived ??
                  false;
                const over3Days = isMissingOriginalOver3Days(docDateStr, origOk);
                const missingDays = daysSinceDate(docDateStr);
                const linkedClaims = state.claims.filter(
                  (c) =>
                    c.status !== 'resolved' &&
                    c.status !== 'approved' &&
                    ((existingInvoice && c.invoiceId === existingInvoice.id) ||
                      (existingDelivery && c.deliveryId === existingDelivery.id) ||
                      c.subcontractorId ===
                        (existingInvoice?.supplierId || existingDelivery?.supplierId))
                );
                const targetClaim = linkedClaims[0];

                return (
                  <div
                    style={{
                      background: over3Days ? '#fef2f2' : '#f8fafc',
                      border: `1px solid ${over3Days ? '#fecaca' : '#cbd5e1'}`,
                      borderRadius: 10,
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
                          Зареден документ: {existingInvoice?.number || existingDelivery?.code}
                        </span>
                        {over3Days && (
                          <span className="badge red">
                            Липсващ оригинал &gt; 3 дни ({missingDays} д.)
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {!origOk && can('create_invoice', 2) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={busy}
                            onClick={() =>
                              void runMutation(
                                (eng, ctx) =>
                                  eng.confirmPhysicalOriginal(
                                    ctx,
                                    existingInvoice
                                      ? { invoiceId: existingInvoice.id }
                                      : { deliveryId: existingDelivery!.id }
                                  ),
                                `Хартиеният оригинал на ${docNumber} е отбелязан.`
                              )
                            }
                          >
                            Отбележи получен хартиен оригинал
                          </button>
                        )}
                        {existingInvoice &&
                          existingInvoice.paymentStatus !== 'paid_bank' &&
                          existingInvoice.threeWayMatch.status === 'matched' &&
                          can('approve_invoice', 2) && (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.approveInvoice(ctx, {
                                        invoiceId: existingInvoice.id,
                                        approvalStatus: 'approved',
                                      }),
                                    `Фактура ${existingInvoice.number} е одобрена за плащане.`
                                  )
                                }
                              >
                                Одобри за плащане
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={busy}
                                style={{ background: '#fef2f2', borderColor: '#fca5a5', color: '#991b1b' }}
                                onClick={() =>
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.approveInvoice(ctx, {
                                        invoiceId: existingInvoice.id,
                                        approvalStatus: 'urgent_approved',
                                      }),
                                    `Фактура ${existingInvoice.number} е маркирана като спешна за плащане.`
                                  )
                                }
                              >
                                Спешна за плащане
                              </button>
                            </>
                          )}
                        {existingInvoice &&
                          existingInvoice.paymentStatus !== 'paid_bank' &&
                          existingInvoice.threeWayMatch.status === 'mismatch_hold' &&
                          can('approve_invoice', 2) &&
                          (effectiveRole === 'okd' || effectiveRole === 'ceo' ? (
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                              <input
                                className="input"
                                style={{ minWidth: 210, fontSize: 12 }}
                                placeholder="Задължителен коментар за отключване (erp_audit)..."
                                value={mismatchUnlockComment}
                                onChange={(e) => setMismatchUnlockComment(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                disabled={busy || !mismatchUnlockComment.trim()}
                                title={
                                  mismatchUnlockComment.trim()
                                    ? 'Отключи и одобри фактурата (ОКД / Изп. директор)'
                                    : 'Въведете задължителен коментар преди отключване'
                                }
                                onClick={() =>
                                  void runMutation(
                                    (eng, ctx) =>
                                      eng.approveInvoice(ctx, {
                                        invoiceId: existingInvoice.id,
                                        approvalStatus: 'approved',
                                        overrideReason: mismatchUnlockComment.trim(),
                                      }),
                                    `Фактура ${existingInvoice.number} е отключена и одобрена за плащане.`
                                  )
                                }
                              >
                                Освободи задържането ({effectiveRole === 'ceo' ? 'ИД' : 'ОКД'})
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled
                              title="Забранено при разминаване: Баерът може само да въведе рекламация/коментар. Отключване е разрешено само на ОКД или Изп. директор."
                              style={{ opacity: 0.65, cursor: 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <ErpIcon name="lock" size={12} />
                              <span>Одобри (Блокирано: Тройна сверка - само ОКД / ИД)</span>
                            </button>
                          ))}
                        {targetClaim && can('approve_claim', 1) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ background: '#fff7ed', borderColor: '#fb923c', color: '#9a3412' }}
                            onClick={() => setResolvePanelOpen((v) => !v)}
                          >
                            {resolvePanelOpen
                              ? 'Скрий рекламация'
                              : `Приключи рекламация ${targetClaim.code}`}
                          </button>
                        )}
                      </div>
                    </div>

                    {resolvePanelOpen && targetClaim && (
                      <div
                        style={{
                          background: '#ffffff',
                          border: '1px solid #fed7aa',
                          borderRadius: 8,
                          padding: 10,
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                          gap: 8,
                          alignItems: 'end',
                        }}
                      >
                        <label className="form-field">
                          <span className="form-label">Начин на уреждане</span>
                          <ErpCombobox
                            className="select"
                            value={resolveType}
                            onChange={(e) =>
                              setResolveType(
                                e.target.value as 'replacement' | 'credit_note' | 'deduction'
                              )
                            }
                          >
                            <option value="credit_note">Кредитно известие (Отключва плащане)</option>
                            <option value="replacement">Подмяна / Доставка на стока</option>
                            <option value="deduction">Прихващане от фактура</option>
                          </ErpCombobox>
                        </label>
                        <label className="form-field">
                          <span className="form-label">Документ № (КИ / Стокова)</span>
                          <input
                            className="input"
                            value={resolveDocCode}
                            onChange={(e) => setResolveDocCode(e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Реф. Стоп-сигнал</span>
                          <input
                            className="input"
                            value={resolveStopRef}
                            onChange={(e) => setResolveStopRef(e.target.value)}
                          />
                        </label>
                        <label className="form-field">
                          <span className="form-label">Бележка</span>
                          <input
                            className="input"
                            value={resolveNote}
                            onChange={(e) => setResolveNote(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busy || !resolveDocCode.trim()}
                          onClick={() =>
                            void runMutation(
                              (eng, ctx) =>
                                eng.resolveClaimWithDocument(ctx, {
                                  claimId: targetClaim.id,
                                  resolutionType: resolveType,
                                  resolutionDocCode: resolveDocCode.trim(),
                                  stopSignalRef: resolveStopRef.trim() || undefined,
                                  note: resolveNote.trim() || undefined,
                                }),
                              `Рекламация ${targetClaim.code} е приключена с ${resolveDocCode}.`
                            ).then((res) => {
                              if (res) setResolvePanelOpen(false);
                            })
                          }
                        >
                          Потвърди и отключи
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 1. Header & Linked Docs */}
              <div
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 10,
                  padding: 12,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a', marginBottom: 8 }}>
                  1. Заглавна част & Връзка с ПОР / Стокова разписка
                </div>
                <div className="grid-2" style={{ gap: 10 }}>
                  <label className="form-field" style={{ minWidth: 0 }}>
                    <span className="form-label">Документ №</span>
                    <input
                      className="input"
                      value={docNumber}
                      onChange={(e) => setDocNumber(e.target.value)}
                      required
                    />
                  </label>
                  <label className="form-field" style={{ minWidth: 0 }}>
                    <span className="form-label">Дата</span>
                    <input
                      className="input"
                      type="date"
                      value={issuedAt}
                      onChange={(e) => setIssuedAt(e.target.value)}
                    />
                  </label>
                  <label className="form-field" style={{ minWidth: 0 }}>
                    <span className="form-label">Доставчик (ЕИК)</span>
                    <ErpCombobox
                      className="select"
                      style={{ width: '100%', minWidth: 0 }}
                      value={supplierId}
                      onChange={(e) => setSupplierId(e.target.value)}
                    >
                      {state.suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · ЕИК {s.eik}
                        </option>
                      ))}
                    </ErpCombobox>
                  </label>
                  <label className="form-field" style={{ minWidth: 0 }}>
                    <span className="form-label">Поръчка - основа за тройна сверка</span>
                    <ErpCombobox
                      className="select"
                      style={{ width: '100%', minWidth: 0 }}
                      value={orderId}
                      onChange={(e) => handleSelectOrder(e.target.value)}
                    >
                      <option value="">Без свързана ПОР</option>
                      {state.orders.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.code} ({fmtScopedEur(o.totalAmountEur, canSeePrices)})
                        </option>
                      ))}
                    </ErpCombobox>
                  </label>
                  <label className="form-field" style={{ minWidth: 0 }}>
                    <span className="form-label">Стокова разписка (Рампа)</span>
                    <ErpCombobox
                      className="select"
                      style={{ width: '100%', minWidth: 0 }}
                      value={deliveryId}
                      onChange={(e) => handleSelectDelivery(e.target.value)}
                    >
                      <option value="">Без свързана разписка</option>
                      {state.deliveries.map((d) => {
                        const mat = state.materials.find((m) => m.id === d.materialId);
                        return (
                          <option key={d.id} value={d.id}>
                            {d.code} · {mat?.name || d.materialId} ({d.qtyReceived})
                          </option>
                        );
                      })}
                    </ErpCombobox>
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(110px, 1fr)', gap: 8 }}>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">Приемащ склад</span>
                      <ErpCombobox
                        className="select"
                        style={{ width: '100%', minWidth: 0 }}
                        value={toWarehouseId}
                        onChange={(e) => setToWarehouseId(e.target.value)}
                      >
                        {state.warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">ANPR №</span>
                      <input
                        className="input"
                        style={{ width: '100%' }}
                        value={anprPlate}
                        placeholder="CB 4821 KP"
                        onChange={(e) => setAnprPlate(e.target.value)}
                      />
                    </label>
                  </div>
                </div>

                {/* Bulgarian VAT (ЗДДС) Controls */}
                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: '1px dashed #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#0f294a' }}>
                      ЗДДС и Данъчно третиране
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, color: '#475569', fontWeight: 600 }}>Цени:</span>
                      <div className="seg">
                        <button
                          type="button"
                          className={priceMode === 'excl_vat' ? 'active' : ''}
                          onClick={() => setPriceMode('excl_vat')}
                        >
                          Без ДДС (ДО)
                        </button>
                        <button
                          type="button"
                          className={priceMode === 'incl_vat' ? 'active' : ''}
                          onClick={() => setPriceMode('incl_vat')}
                        >
                          С вкл. ДДС
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="grid-2" style={{ gap: 10 }}>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">Вид документ (ЗДДС)</span>
                      <ErpCombobox
                        className="select"
                        searchable={false}
                        value={docType}
                        onChange={(e) => setDocType(e.target.value as InvoiceDocType)}
                      >
                        {(Object.keys(INVOICE_DOC_TYPE_META) as InvoiceDocType[]).map((k) => (
                          <option key={k} value={k}>
                            {INVOICE_DOC_TYPE_META[k].label}
                          </option>
                        ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">ДДС режим</span>
                      <ErpCombobox
                        className="select"
                        searchable={false}
                        value={vatRegime}
                        onChange={(e) => setVatRegime(e.target.value as InvoiceVatRegime)}
                      >
                        {getActiveTaxRegimes(state.settings.taxRegimes).map((reg) => (
                          <option key={reg.id} value={reg.id}>
                            {reg.label}
                          </option>
                        ))}
                      </ErpCombobox>
                    </label>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">Дата дан. събитие</span>
                      <input
                        className="input"
                        type="date"
                        value={taxEventDate}
                        onChange={(e) => setTaxEventDate(e.target.value)}
                      />
                    </label>
                    <label className="form-field" style={{ minWidth: 0 }}>
                      <span className="form-label">Падеж на плащане</span>
                      <input
                        className="input"
                        type="date"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* 2. Two-Phase 2.1 & Quality Certificate 2.4 */}
              <div
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 10,
                  padding: 12,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a', marginBottom: 8 }}>
                  2. Двуфазно приемане & Сертификат за качество
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="receiptPhaseSplit"
                      checked={receiptPhase === 'phase1_operational'}
                      onChange={() => setReceiptPhase('phase1_operational')}
                    />
                    <span>
                      <strong>Оперативно (по снимка):</strong> Заприходено на рампа по снимка от таблет / имейл (наличността се увеличава веднага)
                    </span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="receiptPhaseSplit"
                      checked={receiptPhase === 'phase2_original'}
                      onChange={() => setReceiptPhase('phase2_original')}
                    />
                    <span>
                      <strong>Хартиен оригинал:</strong> Получен физически хартиен оригинал в офиса (освободено за счетоводно разплащане)
                    </span>
                  </label>
                </div>

                <div
                  className="grid-3"
                  style={{ gap: 10, marginTop: 10, alignItems: 'end' }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={certificateAttached}
                      onChange={(e) => setCertificateAttached(e.target.checked)}
                    />
                    <span>Прикачен Сертификат</span>
                  </label>
                  <label className="form-field">
                    <span className="form-label">Файл / Сертификат №</span>
                    <input
                      className="input"
                      value={certificateName}
                      onChange={(e) => setCertificateName(e.target.value)}
                      disabled={!certificateAttached}
                      placeholder="CERT-EN10080.pdf"
                    />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Партида №</span>
                    <input
                      className="input"
                      value={batchNo}
                      onChange={(e) => setBatchNo(e.target.value)}
                      placeholder="ПАР-2026"
                    />
                  </label>
                </div>

                <div
                  className="grid-3"
                  style={{ gap: 10, marginTop: 10, paddingTop: 8, borderTop: '1px dashed #e2e8f0' }}
                >
                  <label className="form-field">
                    <span className="form-label">Амбалаж / Опаковка</span>
                    <ErpCombobox
                      className="select"
                      value={packagingType}
                      onChange={(e) => setPackagingType(e.target.value as 'pallet' | 'cable_drum')}
                    >
                      <option value="pallet">Европалета</option>
                      <option value="cable_drum">Кабелен барабан</option>
                    </ErpCombobox>
                  </label>
                  <label className="form-field">
                    <span className="form-label">Брой амбалаж</span>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      value={packagingQty}
                      onChange={(e) => setPackagingQty(Math.max(0, Number(e.target.value) || 0))}
                    />
                  </label>
                  <label className="form-field">
                    <span className="form-label">Депозит амбалаж (€)</span>
                    <input
                      className="input"
                      type={canSeePrices ? 'number' : 'password'}
                      min="0"
                      step="1"
                      disabled={!canSeePrices}
                      value={canSeePrices ? depositEur : 0}
                      onChange={(e) => setDepositEur(Math.max(0, Number(e.target.value) || 0))}
                    />
                  </label>
                </div>

                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8 }}>
                  {docMode === 'invoice' && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={alsoReceiveStock}
                        onChange={(e) => setAlsoReceiveStock(e.target.checked)}
                      />
                      <span>Заприходи и стокова наличност в склада при запис</span>
                    </label>
                  )}
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#b91c1c' }}>
                    <input
                      type="checkbox"
                      checked={hasDamage}
                      onChange={(e) => setHasDamage(e.target.checked)}
                    />
                    <span>Установена щета / липса на рампа (Стоп-сигнал 2.5 · Снимка 1.7)</span>
                  </label>
                </div>
                {hasDamage && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 10,
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#991b1b' }}>
                        Блокираща проверка: Задължителна снимка при щета
                      </span>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
                          <input
                            type="checkbox"
                            checked={enforceDamagePhoto}
                            onChange={(e) => setEnforceDamagePhoto(e.target.checked)}
                          />
                          <span>Изисквай снимка (Блок без фото)</span>
                        </label>
                        <label
                          className="btn btn-sm btn-primary"
                          style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                        >
                          <ErpIcon name="cam" size={14} />
                          <span>
                            {photoUploadBusy
                              ? 'Качване...'
                              : `ДА - Качи снимка щета (${cameraPhotos.length})`}
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            multiple
                            disabled={photoUploadBusy}
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              handleUploadEvidenceFiles(e.target.files);
                              e.currentTarget.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>
                    <input
                      className="input"
                      value={damageNotes}
                      onChange={(e) => setDamageNotes(e.target.value)}
                      placeholder="Описание на липсата или повредената опаковка..."
                    />
                  </div>
                )}
              </div>

              {/* 3. Line Items, 2.3 Mapping Dictionary, 2.6 Dual UoM & 2.12 Row-by-Row 3-Way Match */}
              <div
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 10,
                  padding: 12,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 10,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a' }}>
                    3. Редове - Речник за съответствия, Двойна МЕ и Тройна сверка
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const nextMat = state.materials[lines.length % state.materials.length];
                      if (!nextMat) return;
                      setLines((prev) => [
                        ...prev,
                        {
                          id: `ln-${Date.now()}`,
                          vendorDescription: nextMat.supplierMappings[0] || nextMat.name,
                          materialId: nextMat.id,
                          qtyMode: 'primary',
                          inputQty: 10,
                          unitPriceEur: nextMat.unitPriceEur,
                        },
                      ]);
                    }}
                  >
                    + Добави ред
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {computedLines.map((row, idx) => {
                    const { line, mat } = row;
                    const hasDualUom = Boolean(mat?.secondaryUnit && (mat.conversionFactor || 1) > 1);
                    return (
                      <div
                        key={line.id}
                        style={{
                          border: row.hasDeviation ? '1.5px solid #ef4444' : '1px solid #cbd5e1',
                          background: row.hasDeviation ? '#fef2f2' : '#f8fafc',
                          borderRadius: 8,
                          padding: 10,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {/* Mapping Row (2.3) */}
                        <div className="grid-2" style={{ gap: 8 }}>
                          <label className="form-field">
                            <span className="form-label">
                              Позиция #{idx + 1} · Текст от доставчик (AI OCR)
                            </span>
                            <input
                              className="input"
                              value={line.vendorDescription}
                              onChange={(e) =>
                                updateLine(line.id, { vendorDescription: e.target.value })
                              }
                              placeholder="Описание от хартиената фактура..."
                            />
                          </label>

                          <label className="form-field">
                            <span className="form-label">Номенклатурен артикул в Артекс ERP</span>
                            <ErpCombobox
                              className="select"
                              value={line.materialId}
                              onChange={(e) => {
                                const nextMat = state.materials.find(
                                  (m) => m.id === e.target.value
                                );
                                updateLine(line.id, {
                                  materialId: e.target.value,
                                  unitPriceEur: nextMat?.unitPriceEur ?? line.unitPriceEur,
                                });
                              }}
                            >
                              {state.materials.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {fmtMatOption(m)}
                                </option>
                              ))}
                            </ErpCombobox>
                          </label>
                        </div>

                        {/* Dictionary Save Action (2.3) + Dual UoM Switch (2.6) */}
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {row.hasAliasSaved ? (
                              <span className="badge green">
                                ✓ Свързано в речник
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={busy || !line.vendorDescription.trim() || !mat}
                                onClick={() =>
                                  handleSaveMappingAlias(
                                    line.materialId,
                                    line.vendorDescription
                                  )
                                }
                              >
                                Запомни в речника
                              </button>
                            )}

                            {hasDualUom && mat && (
                              <div className="seg">
                                <button
                                  type="button"
                                  className={line.qtyMode === 'primary' ? 'active' : ''}
                                  onClick={() => updateLine(line.id, { qtyMode: 'primary' })}
                                >
                                  В {fmtUnitBg(mat.unit)}
                                </button>
                                <button
                                  type="button"
                                  className={line.qtyMode === 'secondary' ? 'active' : ''}
                                  onClick={() => updateLine(line.id, { qtyMode: 'secondary' })}
                                >
                                  В {mat.secondaryUnit} ({fmtUnitConversionLabel(mat)})
                                </button>
                              </div>
                            )}
                          </div>

                          {lines.length > 1 && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                setLines((prev) => prev.filter((x) => x.id !== line.id))
                              }
                            >
                              Премахни ред
                            </button>
                          )}
                        </div>

                        {/* Quantities & Price + 2.12 3-Way Comparison */}
                        <div className="grid-4" style={{ gap: 8, alignItems: 'end' }}>
                          <label className="form-field">
                            <span className="form-label">
                              К-во ({line.qtyMode === 'secondary' && mat?.secondaryUnit ? mat.secondaryUnit : fmtUnitBg(mat?.unit || 'бр.')})
                            </span>
                            <input
                              className="input"
                              type="number"
                              step="0.01"
                              min="0"
                              value={line.inputQty}
                              onChange={(e) =>
                                updateLine(line.id, { inputQty: Number(e.target.value) })
                              }
                            />
                          </label>

                          <label className="form-field">
                            <span className="form-label">
                              Ед. цена € (Договор: {fmtScopedEur(row.contractPrice, canSeePrices)})
                            </span>
                            {canSeePrices ? (
                              <input
                                className="input"
                                type="number"
                                step="0.01"
                                min="0"
                                value={line.unitPriceEur}
                                onChange={(e) =>
                                  updateLine(line.id, { unitPriceEur: Number(e.target.value) })
                                }
                              />
                            ) : (
                              <input
                                className="input"
                                type="text"
                                readOnly
                                value="•••• € (скрита за роля)"
                              />
                            )}
                          </label>

                          <div
                            style={{
                              background: '#ffffff',
                              border: '1px solid #cbd5e1',
                              borderRadius: 6,
                              padding: '6px 8px',
                              fontSize: 11.5,
                            }}
                          >
                            <div style={{ color: '#64748b' }}>Базово к-во / Сума ред</div>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>
                              {row.baseQty} {fmtUnitBg(mat?.unit || 'бр.')} ·{' '}
                              {fmtScopedEur(row.lineTotal, canSeePrices)}
                            </div>
                          </div>

                          <div
                            style={{
                              background: '#ffffff',
                              border: '1px solid #cbd5e1',
                              borderRadius: 6,
                              padding: '6px 8px',
                              fontSize: 11,
                            }}
                          >
                            <div style={{ color: '#64748b' }}>Тройна сверка</div>
                            <div style={{ fontWeight: 700, color: row.hasDeviation ? '#b91c1c' : '#15803d' }}>
                              ПОР {row.orderedQty} = Рампа {row.receivedQty} = Факт {row.baseQty}
                            </div>
                          </div>
                        </div>

                        {row.hasDeviation && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              paddingTop: 4,
                              borderTop: '1px dashed #fca5a5',
                            }}
                          >
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#b91c1c' }}>
                              Отклонение:{' '}
                              {row.priceMismatch
                                ? `фактурна цена ${fmtScopedEur(line.unitPriceEur, canSeePrices)} > договорна ${fmtScopedEur(row.contractPrice, canSeePrices)}`
                                : row.qtyMismatch
                                  ? `разлика в к-во (Поръчано ${row.orderedQty}, Прието ${row.receivedQty}, Фактура ${row.baseQty})`
                                  : 'регистрирана щета на рампа'}
                            </span>
                            {can('create_claim', 8) && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{
                                  background: '#dc2626',
                                  color: '#ffffff',
                                  borderColor: '#b91c1c',
                                }}
                                disabled={busy}
                                onClick={() =>
                                  handleTriggerStopSignal(
                                    `${mat?.name || line.vendorDescription} (ред #${idx + 1})`,
                                    row.excessEur
                                  )
                                }
                              >
                                Стоп-сигнал / Задържане на плащане
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 4. Multi-Site Allocation 1-4 (t. 2.2) */}
              {docMode === 'invoice' && (
                <div
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 8,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a' }}>
                        4. Разпределение по строителни обекти (1 до 4 обекта)
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: Math.abs(pctSum - 100) <= 0.1 ? '#15803d' : '#dc2626',
                          fontWeight: 600,
                        }}
                      >
                        Общ сбор: {pctSum}% (изисква се точно 100%)
                      </div>
                    </div>
                    {siteAllocations.length < 4 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const nextSite =
                            state.sites.find(
                              (s) => !siteAllocations.some((a) => a.siteId === s.id)
                            ) || state.sites[0];
                          if (!nextSite) return;
                          setSiteAllocations((prev) => [
                            ...prev.map((a) => ({
                              ...a,
                              pct: Number((a.pct / (prev.length + 1) * prev.length).toFixed(0)),
                            })),
                            {
                              siteId: nextSite.id,
                              pct: Math.max(
                                0,
                                100 -
                                  prev.reduce(
                                    (sum, a) =>
                                      sum +
                                      Number((a.pct / (prev.length + 1) * prev.length).toFixed(0)),
                                    0
                                  )
                              ),
                            },
                          ]);
                        }}
                      >
                        + Добави обект ({siteAllocations.length}/4)
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {siteAllocations.map((alloc, i) => (
                      <div
                        key={`${alloc.siteId}-${i}`}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 90px 110px auto',
                          gap: 8,
                          alignItems: 'center',
                        }}
                      >
                        <ErpCombobox
                          className="select"
                          value={alloc.siteId}
                          onChange={(e) =>
                            setSiteAllocations((prev) =>
                              prev.map((x, idx) =>
                                idx === i ? { ...x, siteId: e.target.value } : x
                              )
                            )
                          }
                        >
                          {state.sites
                            .filter((s) => !lockedSiteId || s.id === lockedSiteId)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.code})
                              </option>
                            ))}
                        </ErpCombobox>
                        <input
                          className="input"
                          type="number"
                          min="0"
                          max="100"
                          value={alloc.pct}
                          onChange={(e) =>
                            setSiteAllocations((prev) =>
                              prev.map((x, idx) =>
                                idx === i ? { ...x, pct: Number(e.target.value) } : x
                              )
                            )
                          }
                        />
                        <div style={{ fontSize: 12.5, fontWeight: 700, textAlign: 'right' }}>
                          {fmtScopedEur(
                            (totalAmountEur * Number(alloc.pct || 0)) / 100,
                            canSeePrices
                          )}
                        </div>
                        {siteAllocations.length > 1 && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setSiteAllocations((prev) =>
                                prev.filter((_, idx) => idx !== i)
                              )
                            }
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live 3-Line ЗДДС Summary Box */}
              <div className="erp-vat-summary-box">
                <div className="erp-vat-summary-row">
                  <span>
                    Данъчна основа (без ДДС){' '}
                    <span style={{ fontSize: 11, color: '#64748b' }}>
                      (база за склад, КСС и Тройна сверка)
                    </span>
                  </span>
                  <strong>{fmtScopedEur(vatBreakdown.netAmount, canSeePrices)}</strong>
                </div>
                <div className="erp-vat-summary-row">
                  <span>ДДС ({resolveTaxRegimeMeta(vatRegime, state.settings.taxRegimes).shortLabel})</span>
                  <strong>{fmtScopedEur(vatBreakdown.vatAmount, canSeePrices)}</strong>
                </div>
                <div className="erp-vat-summary-row total">
                  <span>Общо за плащане (с ДДС)</span>
                  <span style={{ color: '#0b4f8a', fontSize: 15 }}>
                    {fmtScopedEur(vatBreakdown.grossAmount, canSeePrices)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Sticky Footer */}
          <div
            className="erp-split-footer"
            style={{
              padding: '10px 18px',
              borderTop: '1px solid #cbd5e1',
              background: anyRowDeviation ? '#fef2f2' : '#f8fafc',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ fontSize: 12.5, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={`badge ${threeWayEval.tone}`}>{threeWayEval.badgeLabel}</span>
              <span>
                Позиции: <strong>{computedLines.length}</strong> · Отклонение (ДО без ДДС):{' '}
                <strong style={{ color: threeWayEval.isMismatch ? '#dc2626' : '#15803d' }}>
                  {fmtScopedEur(varianceEur, canSeePrices)}
                </strong>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>
                  С ДДС: {fmtScopedEur(vatBreakdown.grossAmount, canSeePrices)}
                </div>
                <div style={{ fontSize: 11, color: '#64748b' }}>
                  ДО {fmtScopedEur(vatBreakdown.netAmount, canSeePrices)} + ДДС{' '}
                  {fmtScopedEur(vatBreakdown.vatAmount, canSeePrices)}
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || (docMode === 'invoice' && Math.abs(pctSum - 100) > 0.1)}
              >
                {docMode === 'receipt'
                  ? 'Заприходи Стокова разписка на рампа'
                  : 'Запиши и осчетоводи Фактура (Тройна сверка)'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
