'use client';

import React, { useState } from 'react';
import {
  ACCEPT_ALL_BUSINESS_DOCS,
  type UniversalParsedDocument,
} from '@/lib/erp/universalDocReader';
import { ErpCombobox } from './ErpCombobox';
import { ErpIcon } from './ErpIcons';

export function ErpUniversalDocViewer({
  parsedDoc,
  fileUrl,
  zoomPct = 100,
  onZoomChange,
  onSelectSheet,
  minHeight = 320,
}: {
  parsedDoc: UniversalParsedDocument | null;
  fileUrl?: string | null;
  zoomPct?: number;
  onZoomChange?: (nextZoom: number) => void;
  onSelectSheet?: (sheetIndex: number) => void;
  minHeight?: number;
}) {
  if (!parsedDoc && !fileUrl) return null;

  const format = parsedDoc?.format || (fileUrl?.toLowerCase().includes('.pdf') ? 'pdf' : 'image');

  if ((format === 'pdf' || format === 'image') && fileUrl) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          background: '#0f172a',
          borderRadius: 8,
          padding: 10,
          minHeight,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            color: '#e2e8f0',
            fontSize: 12,
          }}
        >
          <span style={{ fontWeight: 700 }}>
            {parsedDoc?.fileName || (format === 'pdf' ? 'PDF документ' : 'Изображение')}
          </span>
          {onZoomChange && (
            <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onZoomChange(Math.max(50, zoomPct - 20))}
              >
                −
              </button>
              <span style={{ minWidth: 44, textAlign: 'center', fontWeight: 700 }}>{zoomPct}%</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onZoomChange(Math.min(240, zoomPct + 20))}
              >
                +
              </button>
            </div>
          )}
        </div>

        <div
          style={{
            flex: 1,
            overflow: 'auto',
            background: '#1e293b',
            borderRadius: 6,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-start',
            padding: 8,
            minHeight: minHeight - 48,
          }}
        >
          {format === 'pdf' ? (
            <iframe
              src={fileUrl}
              title={parsedDoc?.fileName || 'PDF Преглед'}
              style={{
                width: `${zoomPct}%`,
                minWidth: '100%',
                height: Math.max(420, Math.round(((minHeight - 48) * zoomPct) / 100)),
                border: 'none',
                borderRadius: 4,
                background: '#ffffff',
              }}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={fileUrl}
              alt={parsedDoc?.fileName || 'Сканиран документ'}
              style={{
                width: `${zoomPct}%`,
                maxWidth: 'none',
                height: 'auto',
                borderRadius: 4,
                boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
              }}
            />
          )}
        </div>
      </div>
    );
  }

  if (!parsedDoc) return null;

  const formatLabelBg: Record<UniversalParsedDocument['format'], string> = {
    excel: 'Excel таблица',
    csv: 'CSV / TSV таблица',
    docx: 'Word документ (.docx)',
    rtf: 'RTF документ',
    txt: 'Текстов документ',
    pdf: 'PDF документ',
    image: 'Снимка',
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderRadius: 8,
        padding: 12,
        minHeight,
        maxHeight: 620,
        overflow: 'auto',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          paddingBottom: 8,
          borderBottom: '1px solid #e2e8f0',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className="badge blue">{formatLabelBg[parsedDoc.format]}</span>
          <strong style={{ fontSize: 12.5, color: '#0f172a' }}>{parsedDoc.fileName}</strong>
          {parsedDoc.extractedLines.length > 0 && (
            <span className="badge green">
              {parsedDoc.extractedLines.length} разпознати позиции
            </span>
          )}
        </div>

        {parsedDoc.sheets.length > 1 && onSelectSheet && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 210 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#475569' }}>Лист:</span>
            <ErpCombobox
              className="select"
              style={{ minWidth: 165 }}
              value={String(parsedDoc.activeSheetIndex)}
              onChange={(e) => onSelectSheet(Number(e.target.value))}
            >
              {parsedDoc.sheets.map((sh) => (
                <option key={`${sh.name}-${sh.index}`} value={String(sh.index)}>
                  {sh.name} ({sh.rows.length} р.)
                </option>
              ))}
            </ErpCombobox>
          </div>
        )}
      </div>

      {/* Word / RTF / TXT Paragraphs */}
      {parsedDoc.paragraphs.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '8px 10px',
            background: '#f8fafc',
            borderRadius: 6,
            border: '1px solid #e2e8f0',
            fontSize: 12.5,
            color: '#1e293b',
            lineHeight: 1.45,
          }}
        >
          {parsedDoc.paragraphs.slice(0, 40).map((p, idx) => (
            <div key={idx}>{p}</div>
          ))}
        </div>
      )}

      {/* Embedded Word Tables or Active Spreadsheet Table */}
      {(parsedDoc.format === 'docx' ? parsedDoc.tables : parsedDoc.previewTable ? [parsedDoc.previewTable] : []).map(
        (tbl, tIdx) =>
          tbl.headers.length > 0 ? (
            <div key={tIdx} className="table-wrap" style={{ maxHeight: 380, overflow: 'auto' }}>
              {tbl.title && parsedDoc.tables.length > 1 && (
                <div style={{ fontSize: 11.5, fontWeight: 800, color: '#334155', padding: '4px 0' }}>
                  {tbl.title}
                </div>
              )}
              <table className="erp-table" style={{ fontSize: 11.5 }}>
                <thead>
                  <tr>
                    {tbl.headers.map((h, hIdx) => (
                      <th key={hIdx}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tbl.rows.slice(0, 120).map((row, rIdx) => (
                    <tr key={rIdx}>
                      {tbl.headers.map((_, cIdx) => (
                        <td key={cIdx}>{row[cIdx] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null
      )}
    </div>
  );
}

export function ErpUniversalUploadDropzone({
  onFileSelected,
  buttonLabel = '+ Качи файл (PDF / Excel / Word / CSV / Снимка)',
  subLabel = 'Поддържа PDF, JPG/PNG, Excel (.xlsx/.xls/.ods), CSV, Word (.docx с таблици) и TXT · Провлачете файл тук',
  disabled = false,
  compact = false,
  accept,
}: {
  onFileSelected: (file: File) => void;
  buttonLabel?: string;
  subLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  accept?: string;
}) {
  const [dragging, setDragging] = useState(false);

  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (disabled) return;
        const f = e.dataTransfer.files?.[0];
        if (f) onFileSelected(f);
      }}
      style={{
        display: 'flex',
        flexDirection: compact ? 'row' : 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 10 : 6,
        padding: compact ? '8px 12px' : '14px 16px',
        borderRadius: 10,
        border: `1.5px dashed ${dragging ? '#2563eb' : '#94a3b8'}`,
        background: dragging ? '#eff6ff' : '#f8fafc',
        cursor: disabled ? 'not-allowed' : 'pointer',
        textAlign: 'center',
        transition: 'all 0.15s ease',
      }}
    >
      <input
        type="file"
        accept={accept || ACCEPT_ALL_BUSINESS_DOCS}
        disabled={disabled}
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFileSelected(f);
          e.currentTarget.value = '';
        }}
      />
      <span
        className="btn btn-primary btn-sm"
        style={{
          pointerEvents: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          fontWeight: 700,
        }}
      >
        <ErpIcon name="upload" size={14} />
        <span>{buttonLabel}</span>
      </span>
      {subLabel && (
        <span style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.35 }}>{subLabel}</span>
      )}
    </label>
  );
}
