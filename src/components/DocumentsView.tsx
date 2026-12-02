'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';
import { useDeviceLayout } from '@/lib/device';
import type { ControlledDocument, DocCategoryCode, Site } from '@/lib/types';
import {
  deleteControlledDocument,
  downloadControlledDocumentFile,
  loadControlledDocumentFileDataUrl,
  nextDocumentCode,
  saveControlledDocument,
  useDocuments,
} from '@/lib/store';
import { Field } from './ui';
import {
  InstructionLinkPicker,
  NewDocumentChooser,
  OnlineDocumentBuilder,
  standardsOf,
} from './OnlineDocumentBuilder';

const TODAY = () => new Date().toISOString().slice(0, 10);

function fmtDateBg(iso?: string): string {
  if (!iso) return '—';
  const parts = iso.split('-');
  if (parts.length === 3) return `${parts[2]}.${parts[1]}.${parts[0]}`;
  return iso;
}

function fmtSize(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const b64 = dataUrl.slice(comma + 1);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function dataUrlToBlobUrl(dataUrl: string): string {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return dataUrl;
    const meta = dataUrl.slice(0, comma);
    const mimeMatch = meta.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : 'application/pdf';
    const bytes = dataUrlToBytes(dataUrl);
    if (!bytes) return dataUrl;
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
    return URL.createObjectURL(blob);
  } catch {
    return dataUrl;
  }
}

export const DOC_CATEGORIES: {
  code: DocCategoryCode;
  label: string;
  short: string;
  example: string;
}[] = [
  { code: 'СТ', label: 'Вътрешен корпоративен стандарт / Методология', short: 'Стандарт (СТ)', example: 'АИ-ОКД-СТ-01' },
  { code: 'ИН', label: 'Работна инструкция (самостоятелна или към стандарт)', short: 'Инструкция (ИН)', example: 'АИ-ОКД-ИН-01' },
  { code: 'ERP', label: 'Задание / Номенклатура за ERP системата', short: 'ERP Задание', example: 'АИ-ОКД-ERP-01' },
  { code: 'ДК', label: 'Управленски доклад (до Изп. директор)', short: 'Доклад (ДК)', example: 'АИ-ОКД-ДК-01' },
  { code: 'ПР', label: 'Протокол от проверка / Теренен одит', short: 'Протокол (ПР)', example: 'АИ-ОКД-ПР-01' },
  { code: 'СС', label: 'Стоп-сигнал / Докладна за спиране на плащане', short: 'Стоп-сигнал (СС)', example: 'АИ-ОКД-СС-01' },
  { code: 'ИЗХ', label: 'Общ изходящ / вътрешен документ', short: 'Изходящ (ИЗХ)', example: 'АИ-ОКД-ИЗХ-01' },
];

/** Auto-detects document category from title or filename when user types e.g. "Задание за ERP" */
function detectCategoryFromText(text: string): DocCategoryCode | null {
  const s = text.toLowerCase();
  if (/инструкци|указани|работна стъпк/.test(s)) return 'ИН';
  if (/erp|ерп|задание|номенклатур|софтуер|дигитализац/.test(s)) return 'ERP';
  if (/стоп[\s-]*сигнал|спиране на плащан|блокиран/.test(s)) return 'СС';
  if (/протокол|инвентаризац|проверка на обект|теренен одит/.test(s)) return 'ПР';
  if (/доклад|отчет|анализ на риск/.test(s)) return 'ДК';
  if (/стандарт|методолог|наръчник|правилник/.test(s)) return 'СТ';
  return null;
}

function downloadExcelCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const escapeCell = (v: string | number) => {
    const s = String(v ?? '');
    if (/[",\r\n;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return `"${s}"`;
  };
  const lines = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

/* ==================== MOBILE MULTI-PAGE PDF CANVAS RENDERER (100% FIT ON iOS/ANDROID) ==================== */
interface PdfPageProxy {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void> };
}
interface PdfDocumentProxy {
  numPages: number;
  getPage: (num: number) => Promise<PdfPageProxy>;
}
interface PdfJsLib {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (opts: { data: Uint8Array }) => { promise: Promise<PdfDocumentProxy> };
}

let pdfJsLoadPromise: Promise<PdfJsLib> | null = null;

function loadPdfJs(): Promise<PdfJsLib> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  const w = window as unknown as { pdfjsLib?: PdfJsLib };
  if (w.pdfjsLib) return Promise.resolve(w.pdfjsLib);
  if (pdfJsLoadPromise) return pdfJsLoadPromise;

  pdfJsLoadPromise = new Promise<PdfJsLib>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    script.async = true;
    script.onload = () => {
      const lib = (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib;
      if (lib) {
        lib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        resolve(lib);
      } else {
        pdfJsLoadPromise = null;
        reject(new Error('pdfjsLib missing'));
      }
    };
    script.onerror = (err) => {
      pdfJsLoadPromise = null;
      reject(err);
    };
    document.head.appendChild(script);
  });
  return pdfJsLoadPromise;
}

function PdfSinglePageCanvas({
  pdfDoc,
  pageNumber,
  totalPages,
}: {
  pdfDoc: PdfDocumentProxy;
  pageNumber: number;
  totalPages: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    let cancelled = false;
    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        if (!canvas || !wrap) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const baseVp = page.getViewport({ scale: 1 });
        const containerW = Math.max(280, wrap.clientWidth || window.innerWidth - 24);
        const dpr = Math.min(window.devicePixelRatio || 2, 2.5);
        const renderScale = (containerW * dpr) / Math.max(1, baseVp.width);
        const vp = page.getViewport({ scale: renderScale });

        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        return page.render({ canvasContext: ctx, viewport: vp }).promise;
      })
      .then(() => {
        if (!cancelled) setRendered(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber]);

  return (
    <div ref={wrapRef} className="doc-pdf-page-card">
      <div className="doc-pdf-page-badge">
        <span>Страница {pageNumber} от {totalPages}</span>
        {!rendered && <small className="muted">Рендериране…</small>}
      </div>
      <canvas ref={canvasRef} className="doc-pdf-page-canvas" />
    </div>
  );
}

function MobilePdfCanvasViewer({
  rawDataUrl,
  blobUrl,
  fileName,
  onDownload,
  fallbackContent,
}: {
  rawDataUrl: string;
  blobUrl: string | null;
  fileName?: string;
  onDownload: () => void;
  fallbackContent?: React.ReactNode;
}) {
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [err, setErr] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const bytes = dataUrlToBytes(rawDataUrl);
    if (!bytes) {
      queueMicrotask(() => {
        if (active) {
          setErr(true);
          setLoading(false);
        }
      });
      return;
    }

    loadPdfJs()
      .then((lib) => lib.getDocument({ data: bytes }).promise)
      .then((doc) => {
        if (!active) return;
        setPdfDoc(doc);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setErr(true);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [rawDataUrl]);

  if (loading) {
    return (
      <div className="empty" style={{ padding: '36px 16px' }}>
        <span className="spinner" />
        <span>Оптимизиране на PDF страниците за мобилен екран…</span>
      </div>
    );
  }

  if (err || !pdfDoc) {
    if (fallbackContent) return <>{fallbackContent}</>;
    return (
      <div className="doc-std-paper" style={{ textAlign: 'center', padding: 24 }}>
        <h3 style={{ marginTop: 0 }}>{fileName || 'PDF Документ'}</h3>
        <p className="muted">Натисни бутона по-долу за преглед на документа:</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {blobUrl && (
            <a href={blobUrl} target="_blank" rel="noreferrer" className="btn btn-primary">
              ↗ Отвори PDF на цял екран
            </a>
          )}
          <button type="button" className="btn" onClick={onDownload}>
            ⬇ Изтегли PDF файла
          </button>
        </div>
      </div>
    );
  }

  const pageNumbers = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);

  return (
    <div className="doc-pdf-pages-stack">
      {pageNumbers.map((n) => (
        <PdfSinglePageCanvas
          key={n}
          pdfDoc={pdfDoc}
          pageNumber={n}
          totalPages={pdfDoc.numPages}
        />
      ))}
    </div>
  );
}

/* ==================== MULTI-FORMAT IN-APP VIEWERS (EXCEL, WORD, TEXT/CSV/JSON) ==================== */
function ExcelSpreadsheetViewer({
  rawDataUrl,
  fileName,
  onDownload,
}: {
  rawDataUrl: string;
  fileName?: string;
  onDownload: () => void;
}) {
  const { isMobile } = useDeviceLayout();
  const [excelMode, setExcelMode] = useState<'cards' | 'grid'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'grid'
  );
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);

  const parsed = useMemo(() => {
    try {
      const bytes = dataUrlToBytes(rawDataUrl);
      if (!bytes) return null;
      const wb = XLSX.read(bytes, { type: 'array' });
      const sheets = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        const rawRows = XLSX.utils.sheet_to_json<(string | number | boolean | null)[]>(ws, {
          header: 1,
          defval: '',
        });
        const nonEmptyRows = rawRows
          .map((r) => r.map((c) => String(c ?? '').trim()))
          .filter((r) => r.some((c) => c !== ''));

        // Find active columns that actually contain data in at least one row
        let maxCol = 0;
        nonEmptyRows.forEach((r) => {
          r.forEach((c, idx) => {
            if (c !== '' && idx + 1 > maxCol) maxCol = idx + 1;
          });
        });
        const activeCols: number[] = [];
        for (let c = 0; c < maxCol; c++) {
          if (nonEmptyRows.some((r) => (r[c] ?? '') !== '')) {
            activeCols.push(c);
          }
        }

        // Smart header row detection: skip merged 1-cell/2-cell title banner rows at top
        let headerRowIdx = 0;
        const scanLimit = Math.min(12, nonEmptyRows.length);
        let bestScore = -1;
        for (let i = 0; i < scanLimit; i++) {
          const row = nonEmptyRows[i];
          const filledCells = activeCols.filter((c) => (row[c] ?? '') !== '');
          const count = filledCells.length;
          const avgLen =
            count > 0
              ? filledCells.reduce((acc, c) => acc + (row[c]?.length ?? 0), 0) / count
              : 999;
          // Prefer the first row that has >= 3 filled columns (or >= 50% of active columns) with concise header labels
          if (count >= Math.min(3, activeCols.length) && avgLen < 75) {
            headerRowIdx = i;
            bestScore = 999;
            break;
          }
          if (count > bestScore) {
            bestScore = count;
            headerRowIdx = i;
          }
        }

        const bannerRows = nonEmptyRows
          .slice(0, headerRowIdx)
          .map((r) => activeCols.map((c) => r[c] ?? '').filter(Boolean).join(' — '))
          .filter(Boolean);

        const headerRow = nonEmptyRows[headerRowIdx] ?? [];
        const headers = activeCols.map((c, idx) => {
          const h = (headerRow[c] ?? '').trim();
          return h || `Колона ${idx + 1}`;
        });

        const dataRows = nonEmptyRows.slice(headerRowIdx + 1).map((r) =>
          activeCols.map((c) => (r[c] ?? '').trim())
        );

        return {
          name,
          bannerRows,
          headers,
          dataRows,
          totalRows: nonEmptyRows.length,
        };
      });
      return sheets;
    } catch {
      return null;
    }
  }, [rawDataUrl]);

  if (!parsed || parsed.length === 0) {
    return (
      <div className="doc-std-paper" style={{ textAlign: 'center', padding: 28 }}>
        <h3>Таблица: {fileName || 'Excel файл'}</h3>
        <button type="button" className="btn btn-primary" onClick={onDownload}>
          ⬇ Свали Excel файла
        </button>
      </div>
    );
  }

  const currentSheet = parsed[Math.min(activeSheetIdx, parsed.length - 1)];

  return (
    <div className="doc-std-paper doc-excel-paper">
      {/* Top Header with Prominent Download & View Mode Switcher */}
      <div className="doc-excel-toolbar">
        <div className="doc-excel-toolbar-info">
          <span className="doc-std-kicker" style={{ margin: 0 }}>
            ЕЛЕКТРОННА ТАБЛИЦА (EXCEL / CSV)
          </span>
          <div className="doc-excel-filename">
            📊 {fileName || 'Excel таблица'} ({currentSheet.dataRows.length} записа)
          </div>
        </div>
        <div className="doc-excel-toolbar-actions">
          <button
            type="button"
            className={`btn btn-sm ${excelMode === 'cards' ? 'btn-primary' : ''}`}
            style={{ color: excelMode === 'cards' ? '#fff' : '#0a2259' }}
            onClick={() => setExcelMode('cards')}
          >
            📱 Четим изглед (Карти)
          </button>
          <button
            type="button"
            className={`btn btn-sm ${excelMode === 'grid' ? 'btn-primary' : ''}`}
            style={{ color: excelMode === 'grid' ? '#fff' : '#0a2259' }}
            onClick={() => setExcelMode('grid')}
          >
            📊 Таблица (Мрежа)
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onDownload}
          >
            ⬇ Свали Excel файла
          </button>
        </div>
      </div>

      {/* Worksheet Tabs */}
      {parsed.length > 1 && (
        <div className="doc-excel-sheets-strip">
          {parsed.map((sh, idx) => (
            <button
              key={sh.name}
              type="button"
              className={`doc-excel-sheet-tab ${idx === activeSheetIdx ? 'active' : ''}`}
              onClick={() => setActiveSheetIdx(idx)}
            >
              {idx + 1}. {sh.name}
            </button>
          ))}
        </div>
      )}

      {/* Top Merged Title / Subtitle Banner Rows from the Excel Sheet */}
      {currentSheet.bannerRows.length > 0 && (
        <div className="doc-excel-banners">
          {currentSheet.bannerRows.map((bText, bIdx) => (
            <div key={bIdx} className={bIdx === 0 ? 'doc-excel-banner-main' : 'doc-excel-banner-sub'}>
              {bText}
            </div>
          ))}
        </div>
      )}

      {currentSheet.dataRows.length === 0 && currentSheet.headers.length === 0 ? (
        <p style={{ color: '#475569' }}>Този лист в таблицата е празен.</p>
      ) : excelMode === 'cards' ? (
        /* Mode 1: Structured Readable Row Cards (Zero Horizontal Squishing on Mobile & Desktop!) */
        <div className="doc-excel-cards-list">
          {currentSheet.dataRows.slice(0, 350).map((row, rIdx) => {
            const filledPairs = row
              .map((val, cIdx) => ({
                label: currentSheet.headers[cIdx] || `Колона ${cIdx + 1}`,
                val,
              }))
              .filter((p) => p.val !== '');

            if (filledPairs.length === 0) return null;

            // Section divider row (only 1 cell filled in the entire row)
            if (filledPairs.length === 1 && currentSheet.headers.length > 2) {
              return (
                <div key={rIdx} className="doc-excel-section-divider">
                  {filledPairs[0].val}
                </div>
              );
            }

            const firstPair = filledPairs[0];
            const secondPair = filledPairs[1];
            const restPairs = filledPairs.slice(2);

            return (
              <div key={rIdx} className="doc-excel-row-card">
                <div className="doc-excel-row-card-head">
                  <span className="doc-excel-row-num">
                    {firstPair && firstPair.val.length <= 24 ? firstPair.val : `#${rIdx + 1}`}
                  </span>
                  {secondPair && (
                    <strong className="doc-excel-row-title">{secondPair.val}</strong>
                  )}
                </div>
                {firstPair && firstPair.val.length > 24 && (
                  <div className="doc-excel-row-field">
                    <span className="doc-excel-field-label">{firstPair.label}:</span>
                    <span className="doc-excel-field-val">{firstPair.val}</span>
                  </div>
                )}
                <div className="doc-excel-row-fields-grid">
                  {restPairs.map((pair, pIdx) => (
                    <div key={pIdx} className="doc-excel-row-field">
                      <span className="doc-excel-field-label">{pair.label}:</span>
                      <span className="doc-excel-field-val">{pair.val}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Mode 2: Full Excel Spreadsheet Grid with Horizontal Scroll & Proper Column Widths */
        <div className="doc-excel-scroll-wrap">
          {isMobile && (
            <div className="doc-excel-scroll-hint">
              ↔ Плъзни таблицата наляво/надясно или избери „📱 Четим изглед (Карти)“ горе
            </div>
          )}
          <table className="doc-excel-preview-table">
            <thead>
              <tr>
                <th className="doc-excel-col-idx">#</th>
                {currentSheet.headers.map((hText, cIdx) => (
                  <th key={cIdx}>{hText}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {currentSheet.dataRows.slice(0, 350).map((row, rIdx) => {
                const nonEmptyCells = row.filter((c) => c !== '');
                if (nonEmptyCells.length === 1 && currentSheet.headers.length > 2) {
                  return (
                    <tr key={rIdx} className="doc-excel-tr-section">
                      <td colSpan={currentSheet.headers.length + 1}>
                        <b>{nonEmptyCells[0]}</b>
                      </td>
                    </tr>
                  );
                }
                return (
                  <tr key={rIdx}>
                    <td className="doc-excel-col-idx">{rIdx + 1}</td>
                    {currentSheet.headers.map((_, cIdx) => (
                      <td key={cIdx}>{row[cIdx] ?? ''}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface MammothLib {
  convertToHtml: (opts: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }>;
}

let mammothLoadPromise: Promise<MammothLib> | null = null;

function loadMammoth(): Promise<MammothLib> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  const w = window as unknown as { mammoth?: MammothLib };
  if (w.mammoth) return Promise.resolve(w.mammoth);
  if (mammothLoadPromise) return mammothLoadPromise;

  mammothLoadPromise = new Promise<MammothLib>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js';
    s.async = true;
    s.onload = () => {
      const lib = (window as unknown as { mammoth?: MammothLib }).mammoth;
      if (lib) resolve(lib);
      else {
        mammothLoadPromise = null;
        reject(new Error('mammoth missing'));
      }
    };
    s.onerror = (e) => {
      mammothLoadPromise = null;
      reject(e);
    };
    document.head.appendChild(s);
  });
  return mammothLoadPromise;
}

/** Built-in offline DOCX XML extractor using fflate (extracts paragraphs and tables from word/document.xml) */
function extractDocxBlocksOffline(bytes: Uint8Array): string[] {
  try {
    const unzipped = unzipSync(bytes);
    const docXmlBytes = unzipped['word/document.xml'];
    if (!docXmlBytes) return [];
    const xmlStr = new TextDecoder('utf-8').decode(docXmlBytes);
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlStr, 'application/xml');
    const paragraphs: string[] = [];
    const pNodes = Array.from(xmlDoc.getElementsByTagName('w:p'));
    for (const p of pNodes) {
      const tNodes = Array.from(p.getElementsByTagName('w:t'));
      const line = tNodes.map((t) => t.textContent ?? '').join('').trim();
      if (line) paragraphs.push(line);
    }
    return paragraphs;
  } catch {
    return [];
  }
}

function WordDocumentViewer({
  rawDataUrl,
  docItem,
  onDownload,
}: {
  rawDataUrl: string;
  docItem: ControlledDocument;
  onDownload: () => void;
}) {
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [fallbackParagraphs, setFallbackParagraphs] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const bytes = dataUrlToBytes(rawDataUrl);
    if (!bytes) {
      queueMicrotask(() => {
        if (active) setLoading(false);
      });
      return;
    }

    const offlineBlocks = extractDocxBlocksOffline(bytes);
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

    loadMammoth()
      .then((m) => m.convertToHtml({ arrayBuffer: ab }))
      .then((res) => {
        if (!active) return;
        if (res.value && res.value.trim()) {
          setHtmlContent(res.value);
        } else {
          setFallbackParagraphs(offlineBlocks);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setFallbackParagraphs(offlineBlocks);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [rawDataUrl]);

  if (loading) {
    return (
      <div className="empty" style={{ padding: '36px 16px' }}>
        <span className="spinner" />
        <span>Отваряне на Word документа за преглед…</span>
      </div>
    );
  }

  return (
    <div className="doc-std-paper">
      <div className="doc-std-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="doc-std-logo" />
        <div className="doc-std-stamp">
          <div>ВЪТРЕШЕН ДОКУМЕНТ (WORD)</div>
          <div><b>КОД: {docItem.code} | ВЕРСИЯ {docItem.version}</b></div>
          <div className="doc-std-conf">{docItem.confidentiality || 'ВЪТРЕШЕН ДОКУМЕНТ'}</div>
        </div>
      </div>

      {htmlContent ? (
        <div
          className="doc-word-html-body"
          dangerouslySetInnerHTML={{ __html: htmlContent }}
        />
      ) : fallbackParagraphs.length > 0 ? (
        <div className="doc-word-html-body">
          {fallbackParagraphs.map((p, idx) => (
            <p key={idx} style={{ marginBottom: 10 }}>
              {p}
            </p>
          ))}
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <h3>{docItem.fileName || docItem.title}</h3>
          {docItem.notes && (
            <div className="doc-std-callout" style={{ textAlign: 'left', whiteSpace: 'pre-wrap' }}>
              {docItem.notes}
            </div>
          )}
          <button type="button" className="btn btn-primary" onClick={onDownload}>
            ⬇ Изтегли и отвори {docItem.fileName}
          </button>
        </div>
      )}
    </div>
  );
}

function TextDocumentViewer({
  rawDataUrl,
  docItem,
}: {
  rawDataUrl: string;
  docItem: ControlledDocument;
}) {
  const textContent = useMemo(() => {
    const bytes = dataUrlToBytes(rawDataUrl);
    if (!bytes) return '';
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return '';
    }
  }, [rawDataUrl]);

  return (
    <div className="doc-std-paper">
      <div className="doc-std-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="doc-std-logo" />
        <div className="doc-std-stamp">
          <div>ТЕКСТОВ ДОКУМЕНТ</div>
          <div><b>КОД: {docItem.code} | ВЕРСИЯ {docItem.version}</b></div>
          <div className="doc-std-conf">{docItem.confidentiality || 'ВЪТРЕШЕН ДОКУМЕНТ'}</div>
        </div>
      </div>
      <h2 className="doc-std-h1">{docItem.title}</h2>
      <pre
        style={{
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          fontFamily: 'inherit',
          fontSize: '13.5px',
          lineHeight: 1.5,
          background: '#f8fafc',
          padding: 14,
          borderRadius: 10,
          border: '1px solid #cbd5e1',
          color: '#0f172a',
          margin: 0,
        }}
      >
        {textContent || docItem.notes || 'Празен текстов файл.'}
      </pre>
    </div>
  );
}

/* ==================== BUILT-IN RENDERER FOR STANDARD АИ-ОКД-СТ-01 ==================== */
function BuiltInStandardContent() {
  return (
    <div className="doc-std-paper">
      <div className="doc-std-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="doc-std-logo" />
        <div className="doc-std-stamp">
          <div>ВЪТРЕШЕН КОРПОРАТИВЕН СТАНДАРТ</div>
          <div><b>КОД: АИ-ОКД-СТ-01 | ВЕРСИЯ 2.0</b></div>
          <div className="doc-std-conf">СТРОГО ПОВЕРИТЕЛНО</div>
        </div>
      </div>

      <p className="doc-std-kicker">ЦЕЛЕВИ ОПЕРАТИВЕН СТАНДАРТ И МЕТОДОЛОГИЯ</p>
      <h2 className="doc-std-h1">
        ОПЕРАТИВЕН КОНТРОЛ И ПРЕВЕНЦИЯ НА ЗАГУБИ В ПРЕХОДНИЯ ПЕРИОД ДО ВНЕДРЯВАНЕ НА ERP СИСТЕМАТА
      </h2>
      <p className="doc-std-lead">
        Ръководство за физически, документален, видео (CCTV) и GPS контрол на процесите между ПТО, Централен склад и строителните обекти на „Артекс Инженеринг“ АД и подготовка на чисти данни за дигитализация.
      </p>

      <div className="doc-std-callout">
        <b>УПРАВЛЕНСКО РЕЗЮМЕ И СТРАТЕГИЧЕСКИ ОБХВАТ:</b> Настоящият стандарт регламентира ежедневната контролна дейност на отдел „Оперативен контролинг и дигитализация“ през месеците на разработка на новата вътрешна софтуерна платформа. Методологията е калибрирана за реалистично изпълнение от един човек чрез високоприцелни проверки по веригата <b>Заявка – Оферта – Фактура – Терен</b>, дистанционен мониторинг през охранителни камери и GPS и пълна оперативна дискретност пред останалите звена.
      </div>

      <table className="doc-std-table">
        <thead>
          <tr>
            <th>КОНТРОЛНО НАПРАВЛЕНИЕ</th>
            <th>ФОКУС НА ПРЕВАНТИВНИЯ КОНТРОЛ</th>
            <th>ИНСТРУМЕНТ ЗА ЗАСИЧАНЕ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td data-label="Направление"><b>1. ПТО и Баери</b></td>
            <td data-label="Фокус на контрола">Целеви одит на 2–3 поръчки седмично; спиране на фактури по 50–100 евро при наличност в Централен склад; контрол на оферти.</td>
            <td data-label="Инструмент">Сверка на заявки, оферти и наличност в ЦС</td>
          </tr>
          <tr>
            <td data-label="Направление"><b>2. Пътека на фактурите</b></td>
            <td data-label="Фокус на контрола">Засичане на фактури, прескачащи ПТО; проверка по редове на сборни фактури за 3–4 обекта и списъци „Спешни плащания“.</td>
            <td data-label="Инструмент">Списъци от Счетоводство срещу разписки от обект</td>
          </tr>
          <tr>
            <td data-label="Направление"><b>3. Складове и Терен</b></td>
            <td data-label="Фокус на контрола">Проверка „От прясна фактура към обект“; контрол на отворени ролки кабели/тръби по фабричен метраж и връщане на буфери към ЦС.</td>
            <td data-label="Инструмент">Внезапен оглед на място, CCTV камери и GPS</td>
          </tr>
          <tr>
            <td data-label="Направление"><b>4. Машини и ДМА</b></td>
            <td data-label="Фокус на контрола">Инвентаризация по фабричен сериен номер (при изтрити инвентарни номера), проследяване по бригади и проверка на гаранции преди ремонт.</td>
            <td data-label="Инструмент">Метални табелки, база „Плюс Минус“ и фактури</td>
          </tr>
          <tr>
            <td data-label="Направление"><b>5. Акт 19, Скрап и Боклук</b></td>
            <td data-label="Фокус на контрола">Анализ на договорите (наши срещу техни материали), визуален оглед на етажи при актуване и засичане на курсове скрап и боклук.</td>
            <td data-label="Инструмент">Договори, оглед на етажи, камери на вход и GPS</td>
          </tr>
        </tbody>
      </table>

      <h3 className="doc-std-h2">БЪРЗ СПРАВОЧНИК ЗА РЕАКЦИЯ (ОБОБЩЕНА ТАБЛИЦА НА ДЕЙСТВИЯТА)</h3>
      <table className="doc-std-table">
        <thead>
          <tr>
            <th>КОНСТАТИРАНА СИТУАЦИЯ</th>
            <th>НЕЗАБАВНО ДЕЙСТВИЕ</th>
            <th>РЕЗУЛТАТ ЗА КОМПАНИЯТА</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td data-label="Ситуация"><b>1. Фактура за 50–100 €</b> за стока, налична в Централен склад</td>
            <td data-label="Действие">Снимам наличността в ЦС, прикрепям фактурата и изисквам при следваща заявка първо да се изпише наличното от ЦС.</td>
            <td data-label="Резултат">Спиране на дребни течове и разчистване на ЦС.</td>
          </tr>
          <tr>
            <td data-label="Ситуация"><b>2. Фактура в Счетоводството</b>, прескочила ПТО или без разписка от обект</td>
            <td data-label="Действие">Проверявам на обекта и по камерите дали стоката е доставена. При липса подавам сигнал за спиране на плащането.</td>
            <td data-label="Резултат">Нула платени фактури „на сляпо“ без реална доставка.</td>
          </tr>
          <tr>
            <td data-label="Ситуация"><b>3. Надписана фактура за контейнери с боклук</b> спрямо камерите</td>
            <td data-label="Действие">Вадя справка от камерата на входа по дати и часове на реално влезлите камиони и оспорвам разликата.</td>
            <td data-label="Резултат">Плащане само на реално извозените курсове.</td>
          </tr>
          <tr>
            <td data-label="Ситуация"><b>4. Здрава арматура в коша за скрап</b> или курс без кантарна бележка</td>
            <td data-label="Действие">Снимам контейнера, връщам годния материал в строежа и засичам курса по камера и GPS до кантарна бележка.</td>
            <td data-label="Резултат">Предотвратяване на кражба на годно желязо като скрап.</td>
          </tr>
          <tr>
            <td data-label="Ситуация"><b>5. Липсваща машина със заличен номер</b> или платен ремонт в гаранция</td>
            <td data-label="Действие">Засичам по фабричен сериен номер в коя бригада е машината за удръжка; спирам платен ремонт при активна гаранция.</td>
            <td data-label="Резултат">Пълна паспортизация на техниката за QR стикерите.</td>
          </tr>
          <tr>
            <td data-label="Ситуация"><b>6. Бригада с договор „с техни материали“</b> взима смеси/кабели от наш склад</td>
            <td data-label="Действие">Документирам взетите палета/ролки (чрез камерите и разписките) и ги подавам за приспадане от текущия Акт 19.</td>
            <td data-label="Резултат">Спиране на двойното плащане за един и същ материал.</td>
          </tr>
        </tbody>
      </table>

      <div className="doc-std-signatures">
        <div>
          <span className="muted small">Изготвил стандарта:</span>
          <b>Евгени Георгиев</b>
          <small>Ръководител „Оперативен контролинг и дигитализация“</small>
        </div>
        <div>
          <span className="muted small">Утвърдил:</span>
          <b>арх. Весела Мирянова</b>
          <small>Изпълнителен директор на „Артекс Инженеринг“ АД</small>
        </div>
      </div>
    </div>
  );
}

/* ==================== IN-APP DOCUMENT PREVIEW POPUP MODAL ==================== */
function DocumentPreviewModal({
  uid,
  docItem,
  onClose,
  onEdit,
  onCreateInstruction,
}: {
  uid: string;
  docItem: ControlledDocument;
  onClose: () => void;
  onEdit: () => void;
  onCreateInstruction?: (std: ControlledDocument) => void;
}) {
  const { isMobile } = useDeviceLayout();
  const hasFile = (docItem.fileChunksCount ?? 0) > 0;
  const isStandard01 = docItem.code.toUpperCase() === 'АИ-ОКД-СТ-01';

  const [loadingFile, setLoadingFile] = useState(hasFile);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [rawDataUrl, setRawDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<'pdf' | 'reader'>('pdf');

  useEffect(() => {
    let active = true;
    let createdBlobUrl: string | null = null;
    if (hasFile) {
      loadControlledDocumentFileDataUrl(uid, docItem)
        .then((dUrl) => {
          if (!active || !dUrl) return;
          setRawDataUrl(dUrl);
          createdBlobUrl = dataUrlToBlobUrl(dUrl);
          setBlobUrl(createdBlobUrl);
        })
        .finally(() => {
          if (active) setLoadingFile(false);
        });
    }
    return () => {
      active = false;
      if (createdBlobUrl && createdBlobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [uid, docItem, hasFile]);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(docItem.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };

  const fName = (docItem.fileName ?? '').toLowerCase();
  const fMime = (docItem.fileMime ?? '').toLowerCase();
  const isPdf = fMime.includes('pdf') || fName.endsWith('.pdf');
  const isImage =
    fMime.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(fName);
  const isExcel =
    /\.(xlsx?|csv|tsv|ods)$/i.test(fName) ||
    fMime.includes('spreadsheet') ||
    fMime.includes('excel') ||
    fMime.includes('csv');
  const isWord =
    /\.(docx?|rtf)$/i.test(fName) ||
    fMime.includes('word') ||
    fMime.includes('officedocument.wordprocessingml');
  const isText =
    !isExcel &&
    !isWord &&
    (/\.(txt|md|json|xml|log|html?)$/i.test(fName) ||
      fMime.startsWith('text/') ||
      fMime.includes('json'));

  return (
    <div className="doc-modal-backdrop" onClick={onClose}>
      <div className="doc-modal-window" onClick={(e) => e.stopPropagation()}>
        {/* Top Bar of the Popup */}
        <div className="doc-modal-topbar">
          <div className="doc-modal-title-group">
            <button type="button" className="btn btn-sm btn-primary doc-modal-close-btn" onClick={onClose}>
              ← Затвори
            </button>
            <span className="reg-code-pill">{docItem.code}</span>
            <span className="muted small doc-modal-ver">v{docItem.version} · {fmtDateBg(docItem.date)}</span>
          </div>
          <div className="doc-modal-actions">
            <button type="button" className="btn btn-sm" onClick={copyCode}>
              {copied ? '✓ Копиран' : 'Копирай код'}
            </button>
            {blobUrl && isPdf && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm btn-accent"
              >
                ↗ Цял екран
              </a>
            )}
            {hasFile && rawDataUrl && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => downloadControlledDocumentFile(uid, docItem)}
              >
                ⬇ Свали
              </button>
            )}
            {docItem.category === 'СТ' && onCreateInstruction && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => onCreateInstruction(docItem)}
                title="Създай работна инструкция към този стандарт"
              >
                ＋ Инструкция
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onEdit}>
              ✎ Редакция
            </button>
          </div>
        </div>

        {/* Metadata Summary Strip */}
        <div className="doc-modal-meta-bar">
          <div className="doc-modal-doc-title">
            <b>{docItem.title}</b>
          </div>
          <div className="doc-modal-meta-items">
            <span>Обхват: <b>{docItem.siteName || 'Общо за дружеството'}</b></span>
            <span>Утвърдил: <b>{docItem.recipient || '—'}</b></span>
            <span>Режим: <b>{docItem.confidentiality || 'Вътрешен'}</b></span>
            {docItem.parentCode && (
              <span>Към стандарт: <b>{docItem.parentCode}</b>{docItem.parentTitle ? ` – ${docItem.parentTitle}` : ''}</span>
            )}
          </div>
        </div>

        {/* Main Body of the Popup */}
        <div className="doc-modal-body">
          {loadingFile && (
            <div className="empty">
              <span className="spinner" />
              <span>Зареждане на документа за преглед…</span>
            </div>
          )}

          {!loadingFile && blobUrl && rawDataUrl && isPdf && (
            <div className="doc-pdf-container">
              <div className="doc-mobile-pdf-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>PDF: <b>{docItem.fileName || docItem.code}</b></span>
                  {isStandard01 && (
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${viewMode === 'pdf' ? 'btn-primary' : ''}`}
                        onClick={() => setViewMode('pdf')}
                      >
                        📄 PDF страници
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${viewMode === 'reader' ? 'btn-primary' : ''}`}
                        onClick={() => setViewMode('reader')}
                      >
                        📱 Текстов изглед
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <a
                    href={blobUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-sm btn-primary"
                  >
                    ↗ Отвори PDF на цял екран
                  </a>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => downloadControlledDocumentFile(uid, docItem)}
                  >
                    ⬇ Свали
                  </button>
                </div>
              </div>

              {viewMode === 'reader' && isStandard01 ? (
                <BuiltInStandardContent />
              ) : isMobile ? (
                /* On Mobile Phones: Render ALL PDF pages fitted 100% to the screen width via PDF.js Canvas (eliminates broken iOS iframe cropping!) */
                <MobilePdfCanvasViewer
                  rawDataUrl={rawDataUrl}
                  blobUrl={blobUrl}
                  fileName={docItem.fileName}
                  onDownload={() => downloadControlledDocumentFile(uid, docItem)}
                  fallbackContent={isStandard01 ? <BuiltInStandardContent /> : undefined}
                />
              ) : (
                /* On Desktop: Native full PDF viewer iframe */
                <iframe
                  src={blobUrl}
                  title={docItem.title}
                  className="doc-preview-iframe"
                />
              )}
            </div>
          )}

          {!loadingFile && blobUrl && isImage && (
            <div className="doc-preview-img-wrap">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={blobUrl} alt={docItem.title} className="doc-preview-img" />
            </div>
          )}

          {!loadingFile && rawDataUrl && isExcel && (
            <ExcelSpreadsheetViewer
              rawDataUrl={rawDataUrl}
              fileName={docItem.fileName}
              onDownload={() => downloadControlledDocumentFile(uid, docItem)}
            />
          )}

          {!loadingFile && rawDataUrl && isWord && (
            <WordDocumentViewer
              rawDataUrl={rawDataUrl}
              docItem={docItem}
              onDownload={() => downloadControlledDocumentFile(uid, docItem)}
            />
          )}

          {!loadingFile && rawDataUrl && isText && (
            <TextDocumentViewer
              rawDataUrl={rawDataUrl}
              docItem={docItem}
            />
          )}

          {!loadingFile && blobUrl && !isPdf && !isImage && !isExcel && !isWord && !isText && (
            <div className="doc-std-paper" style={{ textAlign: 'center', padding: 36 }}>
              <h3>Прикачен файл: {docItem.fileName}</h3>
              <p className="muted">Размер: {fmtSize(docItem.fileSize)} · Тип: {docItem.fileMime || 'файл'}</p>
              {docItem.notes && (
                <div className="doc-std-callout" style={{ whiteSpace: 'pre-wrap', textAlign: 'left', margin: '16px 0' }}>
                  {docItem.notes}
                </div>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => downloadControlledDocumentFile(uid, docItem)}
              >
                ⬇ Изтегли и отвори {docItem.fileName}
              </button>
            </div>
          )}

          {/* Built-in full view for Standard АИ-ОКД-СТ-01 when no PDF file is attached */}
          {!loadingFile && !blobUrl && isStandard01 && <BuiltInStandardContent />}

          {!loadingFile && !blobUrl && !isStandard01 && (
            <div className="doc-std-paper">
              <div className="doc-std-top">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/artex-logo.png" alt="ARTEKS ENGINEERING" className="doc-std-logo" />
                <div className="doc-std-stamp">
                  <div>ОФИЦИАЛЕН ДОКУМЕНТ</div>
                  <div><b>КОД: {docItem.code} | ВЕРСИЯ {docItem.version}</b></div>
                  <div className="doc-std-conf">{docItem.confidentiality || 'ВЪТРЕШЕН ДОКУМЕНТ'}</div>
                </div>
              </div>
              <h2 className="doc-std-h1">{docItem.title}</h2>
              <p className="muted">
                Дата: <b>{fmtDateBg(docItem.date)}</b> · Обхват: <b>{docItem.siteName || '—'}</b> · Утвърдил: <b>{docItem.recipient || '—'}</b>
              </p>
              {docItem.notes ? (
                <div className="doc-std-callout" style={{ whiteSpace: 'pre-wrap' }}>
                  {docItem.notes}
                </div>
              ) : (
                <p className="muted">Към този документ все още няма прикачен PDF файл или въведено текстово съдържание.</p>
              )}
              <button type="button" className="btn btn-primary" onClick={onEdit}>
                📂 Прикачи PDF / Word / Excel файл към {docItem.code}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DocumentFormModal({
  uid,
  existing,
  initialCategory,
  initialParent,
  allDocs,
  siteOptions,
  onCategoryPicked,
  onClose,
}: {
  uid: string;
  existing?: ControlledDocument;
  initialCategory: DocCategoryCode;
  initialParent?: ControlledDocument | null;
  allDocs: ControlledDocument[];
  siteOptions: string[];
  onCategoryPicked?: (cat: DocCategoryCode) => void;
  onClose: () => void;
}) {
  const otherDocs = useMemo(() => allDocs.filter((d) => d.id !== existing?.id), [allDocs, existing?.id]);
  const standards = useMemo(() => standardsOf(otherDocs), [otherDocs]);

  const startCategory: DocCategoryCode = existing?.category ?? (initialParent ? 'ИН' : initialCategory);
  const startParentId = existing ? existing.parentId ?? '' : initialParent?.id ?? '';

  const [category, setCategory] = useState<DocCategoryCode>(startCategory);
  const [parentId, setParentId] = useState<string>(startParentId);

  const parentDoc = category === 'ИН' && parentId ? standards.find((s) => s.id === parentId) ?? null : null;
  const parentCodeEff = category === 'ИН' && parentId ? parentDoc?.code ?? existing?.parentCode ?? '' : '';
  const parentTitleEff = category === 'ИН' && parentId ? parentDoc?.title ?? existing?.parentTitle ?? '' : '';

  const autoCode = useMemo(
    () => nextDocumentCode(category, otherDocs, category === 'ИН' ? parentCodeEff || null : null),
    [category, otherDocs, parentCodeEff]
  );
  const [code, setCode] = useState(existing?.code ?? autoCode);
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(Boolean(existing));
  const [version, setVersion] = useState(existing?.version ?? '1.0');
  const [date, setDate] = useState(existing?.date ?? TODAY());
  const [title, setTitle] = useState(existing?.title ?? '');
  const [siteName, setSiteName] = useState(existing?.siteName ?? 'Общо за дружеството („Артекс Инженеринг“ АД)');
  const [recipient, setRecipient] = useState(
    existing?.recipient ?? 'арх. Весела Мирянова – Изпълнителен директор'
  );
  const [confidentiality, setConfidentiality] = useState(existing?.confidentiality ?? 'Строго поверително');
  const [notes, setNotes] = useState(existing?.notes ?? '');

  const [fileDataUrl, setFileDataUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState(existing?.fileName ?? '');
  const [fileMime, setFileMime] = useState(existing?.fileMime ?? '');
  const [fileSize, setFileSize] = useState(existing?.fileSize ?? 0);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleCategoryChange = (newCat: DocCategoryCode) => {
    setCategory(newCat);
    onCategoryPicked?.(newCat);
    const keepParent = newCat === 'ИН' ? parentCodeEff : '';
    if (newCat !== 'ИН') setParentId('');
    if (!existing) {
      setCode(nextDocumentCode(newCat, otherDocs, keepParent || null));
      setCodeManuallyEdited(false);
    }
  };

  const changeParent = (p: ControlledDocument | null) => {
    setParentId(p?.id ?? '');
    setCode(nextDocumentCode('ИН', otherDocs, p?.code ?? null));
    setCodeManuallyEdited(false);
  };

  const handleTitleChange = (val: string) => {
    setTitle(val);
    if (!existing && !codeManuallyEdited) {
      const detected = detectCategoryFromText(val);
      if (detected && detected !== category) {
        setCategory(detected);
        onCategoryPicked?.(detected);
        setCode(nextDocumentCode(detected, allDocs));
      }
    }
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };

  const onPickFile = (f?: File) => {
    if (!f) return;
    if (f.size > 12 * 1024 * 1024) {
      alert('Файлът е твърде голям (максимум 12 MB).');
      return;
    }
    const cleanFileTitle = f.name.replace(/\.[^.]+$/, '');
    if (!existing && !codeManuallyEdited) {
      const detected = detectCategoryFromText(cleanFileTitle);
      if (detected && detected !== category) {
        setCategory(detected);
        onCategoryPicked?.(detected);
        setCode(nextDocumentCode(detected, allDocs));
      }
    }
    const reader = new FileReader();
    reader.onload = () => {
      setFileDataUrl(String(reader.result || ''));
      setFileName(f.name);
      setFileMime(f.type || 'application/octet-stream');
      setFileSize(f.size);
      if (!title.trim()) {
        setTitle(cleanFileTitle);
      }
    };
    reader.readAsDataURL(f);
  };

  const save = async () => {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return alert('Въведи код на документа');
    if (!title.trim()) return alert('Въведи заглавие / наименование на документа');

    setSaving(true);
    try {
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
          recipient: recipient.trim(),
          confidentiality: confidentiality.trim(),
          notes: notes.trim(),
          fileName: fileName || undefined,
          fileMime: fileMime || undefined,
          fileSize: fileSize || undefined,
          fileChunksCount: existing?.fileChunksCount ?? 0,
          parentId: category === 'ИН' && parentId ? parentId : null,
          parentCode: category === 'ИН' && parentCodeEff ? parentCodeEff : null,
          parentTitle: category === 'ИН' && parentTitleEff ? parentTitleEff : null,
        },
        fileDataUrl
      );
      onClose();
    } catch (e) {
      alert('Грешка при запис на документа: ' + e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet reg-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <h2 className="sheet-title">
          {existing ? `Редакция на документ (${existing.code})` : '＋ Генериране на код и качване на документ'}
        </h2>

        <div className="field">
          <span className="field-label">1. Избери вид на документа (сменя автоматично префикса на кода)</span>
          <div className="chips" style={{ marginBottom: 6 }}>
            {DOC_CATEGORIES.map((c) => {
              const catCodePreview = nextDocumentCode(
                c.code,
                otherDocs,
                c.code === 'ИН' ? parentCodeEff || null : null
              );
              const isAct = category === c.code;
              return (
                <button
                  key={c.code}
                  type="button"
                  className={`chip ${isAct ? 'active' : ''}`}
                  onClick={() => handleCategoryChange(c.code)}
                >
                  <b>{c.short}</b>
                  <span style={{ opacity: 0.85, marginLeft: 5, fontSize: 11.5 }}>
                    ({catCodePreview})
                  </span>
                </button>
              );
            })}
          </div>
          <select
            className="input"
            value={category}
            onChange={(e) => handleCategoryChange(e.target.value as DocCategoryCode)}
          >
            {DOC_CATEGORIES.map((c) => (
              <option key={c.code} value={c.code}>
                [{c.code}] {c.label} → Следващ код:{' '}
                {nextDocumentCode(c.code, otherDocs, c.code === 'ИН' ? parentCodeEff || null : null)}
              </option>
            ))}
          </select>
          {category === 'ИН' && (
            <div style={{ marginTop: 12 }}>
              <InstructionLinkPicker
                standards={standards}
                parentId={parentId}
                onChange={changeParent}
                allDocs={allDocs}
                excludeId={existing?.id}
              />
            </div>
          )}
        </div>

        <div className="doc-code-gen-box">
          <div>
            <span className="field-label" style={{ margin: 0 }}>
              2. Официален Изходящ / Вътрешен Код за вписване във файла
            </span>
            <div className="doc-code-input-row">
              <input
                className="input reg-code-input"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setCodeManuallyEdited(true);
                }}
                style={{ fontSize: 18 }}
              />
              <button type="button" className="btn btn-primary" onClick={copyCode}>
                {copied ? '✓ Копиран!' : 'Копирай кода'}
              </button>
            </div>
          </div>
          <div className="extra-row" style={{ marginTop: 8 }}>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Версия</span>
              <input
                className="input"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0 / 2.0"
              />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Дата на издаване</span>
              <input
                className="input"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          </div>
        </div>

        <label className="field">
          <span className="field-label">Заглавие / Тема на документа *</span>
          <input
            className="input"
            autoFocus={!existing}
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            placeholder="напр. Техническо задание за ERP система / Стандарт за контрол"
          />
        </label>

        <div className="extra-row">
          <label className="field">
            <span className="field-label">Обект / Обхват (Автоматично от системата)</span>
            <select className="input" value={siteName} onChange={(e) => setSiteName(e.target.value)}>
              <option value="Общо за дружеството („Артекс Инженеринг“ АД)">
                Общо за дружеството („Артекс Инженеринг“ АД)
              </option>
              <option value="Централен офис (ПТО / Счетоводство)">
                Централен офис (ПТО / Счетоводство)
              </option>
              {siteOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Режим на поверителност</span>
            <select
              className="input"
              value={confidentiality}
              onChange={(e) => setConfidentiality(e.target.value)}
            >
              <option value="Строго поверително">Строго поверително (Изп. директор и Р-л ОКД)</option>
              <option value="Вътрешно ползване">За вътрешно ползване в Артекс</option>
              <option value="Официален изходящ">Официален изходящ документ</option>
            </select>
          </label>
        </div>

        <label className="field">
          <span className="field-label">Утвърдил / Получател</span>
          <input
            className="input"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="арх. Весела Мирянова – Изпълнителен директор"
          />
        </label>

        <div className="doc-upload-box">
          <div className="doc-upload-info">
            <div>
              <b>
                {fileName
                  ? `Прикачен файл: ${fileName} (${fmtSize(fileSize)})`
                  : 'Прикачи готовия файл (PDF, Word, Excel, Снимка)'}
              </b>
              <div className="muted small">
                {fileName
                  ? 'Файлът се отваря директно в изскачащ прозорец при клик върху документа.'
                  : 'След като впишеш кода във файла си, прикачи го тук за преглед и архив.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            {fileName ? 'Смени файла' : 'Избери файл'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.ods,.rtf,.txt,.md,.json,.xml,image/*,*/*"
            hidden
            onChange={(e) => onPickFile(e.target.files?.[0])}
          />
        </div>

        <Field
          multiline
          label="Съдържание / Резюме / Бележки към документа"
          placeholder="🎙️ Текст или резюме на документа (вижда се при преглед в системата)…"
          value={notes}
          onCommit={(v) => setNotes(v)}
        />

        <div className="sheet-actions">
          {existing && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                if (confirm(`Изтриване на документ ${existing.code} – „${existing.title}“?`)) {
                  deleteControlledDocument(uid, existing);
                  onClose();
                }
              }}
            >
              Изтрий
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Отказ
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Записване…' : existing ? 'Запази промените' : 'Запиши в регистъра'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DocumentsView({ uid, sites }: { uid: string; sites: Site[] | null }) {
  const docs = useDocuments(uid);
  const [quickCat, setQuickCat] = useState<DocCategoryCode>('СТ');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [parentStandard, setParentStandard] = useState<ControlledDocument | null>(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [onlineBuilderOpen, setOnlineBuilderOpen] = useState(false);
  const [editingOnlineDoc, setEditingOnlineDoc] = useState<ControlledDocument | undefined>(undefined);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ControlledDocument | undefined>(undefined);
  const [previewDoc, setPreviewDoc] = useState<ControlledDocument | null>(null);
  const [copiedBanner, setCopiedBanner] = useState(false);

  const openCreateInstruction = (std: ControlledDocument) => {
    setParentStandard(std);
    setQuickCat('ИН');
    setChooserOpen(true);
  };

  const openEdit = (d: ControlledDocument) => {
    if (d.source === 'online' || d.onlineData) {
      setEditingOnlineDoc(d);
      setOnlineBuilderOpen(true);
    } else {
      setEditing(d);
      setModalOpen(true);
    }
  };

  const siteOptions = useMemo(() => {
    const names = (sites ?? []).map((s) => s.name);
    if (!names.includes('Централен склад')) names.push('Централен склад');
    return names;
  }, [sites]);

  const activeCategoryForCode: DocCategoryCode =
    catFilter !== 'all' ? (catFilter as DocCategoryCode) : quickCat;

  const nextCode = useMemo(
    () =>
      parentStandard
        ? nextDocumentCode('ИН', docs, parentStandard.code)
        : nextDocumentCode(activeCategoryForCode, docs),
    [parentStandard, activeCategoryForCode, docs]
  );

  const hasStandard01 = useMemo(
    () => docs.some((d) => d.code.toUpperCase() === 'АИ-ОКД-СТ-01'),
    [docs]
  );

  const selectCategoryEverywhere = (cat: DocCategoryCode) => {
    setQuickCat(cat);
    if (catFilter !== 'all') {
      setCatFilter(cat);
    }
  };

  const seedStandard01 = async () => {
    await saveControlledDocument(uid, null, {
      code: 'АИ-ОКД-СТ-01',
      category: 'СТ',
      version: '2.0',
      date: '2026-11-01',
      title:
        'Целеви оперативен стандарт и методология: Оперативен контрол и превенция на загуби в преходния период до внедряване на ERP системата',
      siteName: 'Общо за дружеството („Артекс Инженеринг“ АД)',
      recipient: 'арх. Весела Мирянова – Изпълнителен директор на „Артекс Инженеринг“ АД',
      confidentiality: 'Строго поверително',
      notes:
        'Ръководство за физически, документален, видео (CCTV) и GPS контрол на процесите между ПТО, Централен склад и строителните обекти и работни таблици за чисти данни.',
    });
  };

  const copyQuickCode = async () => {
    try {
      await navigator.clipboard.writeText(nextCode);
      setCopiedBanner(true);
      setTimeout(() => setCopiedBanner(false), 2000);
    } catch {
      /* ignore */
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) => {
      if (catFilter !== 'all' && d.category !== catFilter) return false;
      if (!q) return true;
      return (
        d.code.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        (d.siteName ?? '').toLowerCase().includes(q) ||
        (d.recipient ?? '').toLowerCase().includes(q) ||
        (d.parentCode ?? '').toLowerCase().includes(q) ||
        (d.parentTitle ?? '').toLowerCase().includes(q)
      );
    });
  }, [docs, catFilter, search]);

  const exportCsv = () => {
    downloadExcelCsv(
      `artex-registar-dokumenti-${TODAY()}.csv`,
      [
        'Изходящ / Вътрешен Код',
        'Категория',
        'Към стандарт',
        'Версия',
        'Дата',
        'Заглавие на документа',
        'Обект / Обхват',
        'Утвърдил / Получател',
        'Поверителност',
        'Прикачен файл',
        'Бележки',
      ],
      filtered.map((d) => [
        d.code,
        d.category,
        d.parentCode ? `${d.parentCode}${d.parentTitle ? ` – ${d.parentTitle}` : ''}` : '',
        `v${d.version}`,
        d.date,
        d.title,
        d.siteName ?? '',
        d.recipient ?? '',
        d.confidentiality ?? '',
        d.fileName ?? 'Вграден документ',
        d.notes ?? '',
      ])
    );
  };

  const getFileMeta = (d: ControlledDocument) => {
    if (d.source === 'online' || d.onlineData) {
      return { icon: '✨', label: 'ОНЛАЙН PDF', hasFile: Boolean(d.fileChunksCount && d.fileChunksCount > 0) };
    }
    const fn = (d.fileName ?? '').toLowerCase();
    const fm = (d.fileMime ?? '').toLowerCase();
    if (/\.(xlsx?|csv|tsv|ods)$/i.test(fn) || fm.includes('spreadsheet') || fm.includes('excel') || fm.includes('csv')) {
      return { icon: '📊', label: 'EXCEL', hasFile: Boolean(d.fileChunksCount && d.fileChunksCount > 0) };
    }
    if (/\.(docx?|rtf)$/i.test(fn) || fm.includes('word') || fm.includes('officedocument.wordprocessingml')) {
      return { icon: '📝', label: 'WORD', hasFile: Boolean(d.fileChunksCount && d.fileChunksCount > 0) };
    }
    if (fn.endsWith('.pdf') || fm.includes('pdf')) {
      return { icon: '📄', label: 'PDF', hasFile: Boolean(d.fileChunksCount && d.fileChunksCount > 0) };
    }
    if (fm.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(fn)) {
      return { icon: '🖼️', label: 'СНИМКА', hasFile: Boolean(d.fileChunksCount && d.fileChunksCount > 0) };
    }
    if (d.fileChunksCount && d.fileChunksCount > 0) {
      return { icon: '📎', label: 'ФАЙЛ', hasFile: true };
    }
    if (d.category === 'ИН') {
      return { icon: '📋', label: d.parentCode ? 'ИНСТРУКЦИЯ (СТ)' : 'ИНСТРУКЦИЯ', hasFile: false };
    }
    return { icon: '📋', label: 'СТАНДАРТ', hasFile: false };
  };

  return (
    <div className="view reg-view doc-clean-view">
      {/* 1. Compact Clean Header */}
      <div className="doc-clean-header">
        <div className="doc-clean-header-left">
          <a href="#/" className="btn btn-sm">
            ← Начало
          </a>
          <div>
            <h1 className="h1" style={{ margin: 0 }}>Вътрешни документи</h1>
            <span className="muted small">
              Стандарти, ERP задания, доклади и преглед на PDF, Excel и Word ({docs.length} {docs.length === 1 ? 'документ' : 'документа'})
            </span>
          </div>
        </div>
        <div className="doc-clean-header-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setParentStandard(null);
              setChooserOpen(true);
            }}
          >
            ＋ Добави документ ({nextCode})
          </button>
          <button type="button" className="btn btn-sm" onClick={exportCsv} title="Експорт на регистъра в CSV/Excel">
            ⬇ Експорт списък
          </button>
        </div>
      </div>

      {/* 2. Unified Category Tabs + Search + Quick Next-Code Strip */}
      <div className="reg-panel-header doc-clean-toolbar">
        <div className="chips reg-filter-chips">
          <button
            type="button"
            className={`chip ${catFilter === 'all' ? 'active' : ''}`}
            onClick={() => setCatFilter('all')}
          >
            Всички ({docs.length})
          </button>
          {DOC_CATEGORIES.map((c) => {
            const countInCat = docs.filter((d) => d.category === c.code).length;
            return (
              <button
                key={c.code}
                type="button"
                className={`chip ${catFilter === c.code ? 'active' : ''}`}
                onClick={() => {
                  setCatFilter(c.code);
                  setQuickCat(c.code);
                }}
              >
                {c.short}{countInCat > 0 ? ` (${countInCat})` : ''}
              </button>
            );
          })}
        </div>

        <div className="doc-clean-search-row">
          <input
            className="input reg-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 Търси документ по код, заглавие или обект…"
          />
          <div className="doc-clean-code-pill">
            <span className="muted small">Следващ код:</span>
            <select
              className="doc-clean-cat-mini"
              value={activeCategoryForCode}
              onChange={(e) => selectCategoryEverywhere(e.target.value as DocCategoryCode)}
              aria-label="Избери категория за код"
            >
              {DOC_CATEGORIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.short}
                </option>
              ))}
            </select>
            <strong>{nextCode}</strong>
            <button type="button" className="btn btn-sm" onClick={copyQuickCode}>
              {copiedBanner ? '✓' : 'Копирай'}
            </button>
          </div>
        </div>
      </div>

      {!hasStandard01 && (
        <div className="doc-seed-bar">
          <div>
            <b>КОД: АИ-ОКД-СТ-01 | ВЕРСИЯ 2.0</b> – „Оперативен контрол и превенция на загуби в преходния период до внедряване на ERP системата“
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={seedStandard01}>
            Зареди АИ-ОКД-СТ-01
          </button>
        </div>
      )}

      {/* 3. Documents List (Clean Table on Desktop + Structured Cards on Mobile) */}
      {filtered.length === 0 ? (
        <div className="reg-empty-box">
          <h3>Няма документи в тази категория</h3>
          <p className="muted">
            Следващият автоматичен код за тази категория е <b>{nextCode}</b>. Можеш да създадеш корпоративен PDF онлайн или да качиш готов файл.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setParentStandard(null);
              setChooserOpen(true);
            }}
          >
            ＋ Добави документ ({nextCode})
          </button>
        </div>
      ) : (
        <>
          <div className="reg-table-wrap">
            <table className="reg-table">
              <thead>
                <tr>
                  <th style={{ width: 170 }}>Код и Вид</th>
                  <th>Документ и Прикачен файл</th>
                  <th style={{ width: 190 }}>Обхват / Получател</th>
                  <th style={{ width: 105 }}>Дата</th>
                  <th style={{ width: 255 }}>Действия</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((d) => {
                  const fMeta = getFileMeta(d);
                  return (
                    <tr
                      key={d.id}
                      className="reg-row-click"
                      onClick={() => setPreviewDoc(d)}
                    >
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className="reg-code-pill">{d.code}</span>
                          <span className="doc-type-tag">
                            {fMeta.icon} {fMeta.label}
                          </span>
                        </div>
                        <div className="muted small" style={{ marginTop: 3 }}>
                          Версия {d.version} · {d.confidentiality || 'Вътрешен'}
                        </div>
                      </td>
                      <td>
                        <b style={{ fontSize: 14.5 }}>{d.title}</b>
                        {d.parentCode && (
                          <div style={{ marginTop: 3 }}>
                            <span className="doc-parent-tag" title={d.parentTitle || ''}>
                              🔗 Към стандарт: <b>{d.parentCode}</b>{d.parentTitle ? ` – ${d.parentTitle}` : ''}
                            </span>
                          </div>
                        )}
                        {d.fileName && (
                          <div className="muted small" style={{ marginTop: 3 }}>
                            📎 Файл: <b>{d.fileName}</b> {d.fileSize ? `(${fmtSize(d.fileSize)})` : ''}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="small"><b>{d.siteName || 'Общо за дружеството'}</b></div>
                        {d.recipient && <div className="muted small">{d.recipient}</div>}
                      </td>
                      <td>{fmtDateBg(d.date)}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewDoc(d);
                            }}
                          >
                            Преглед
                          </button>
                          {d.category === 'СТ' && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCreateInstruction(d);
                              }}
                              title={`Създай работна инструкция към ${d.code}`}
                            >
                              ＋ Инструкция
                            </button>
                          )}
                          {fMeta.hasFile && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                downloadControlledDocumentFile(uid, d);
                              }}
                              title="Свали прикачения файл"
                            >
                              ⬇ Свали
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEdit(d);
                            }}
                            title="Редакция"
                          >
                            ✎
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="reg-mobile-cards">
            {filtered.map((d) => {
              const fMeta = getFileMeta(d);
              return (
                <article
                  key={d.id}
                  className="reg-mcard doc-clean-mcard"
                  onClick={() => setPreviewDoc(d)}
                >
                  <div className="reg-mcard-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="reg-code-pill">{d.code}</span>
                      <span className="doc-type-tag">
                        {fMeta.icon} {fMeta.label}
                      </span>
                    </div>
                    <span className="reg-badge reg-badge-gray">v{d.version} · {fmtDateBg(d.date)}</span>
                  </div>
                  <h3 className="reg-mcard-title">{d.title}</h3>
                  {d.parentCode && (
                    <div style={{ marginBottom: 6 }}>
                      <span className="doc-parent-tag" title={d.parentTitle || ''}>
                        🔗 Към стандарт: <b>{d.parentCode}</b>{d.parentTitle ? ` – ${d.parentTitle}` : ''}
                      </span>
                    </div>
                  )}
                  {d.fileName && (
                    <div className="doc-mcard-filename">
                      📎 {d.fileName} {d.fileSize ? `(${fmtSize(d.fileSize)})` : ''}
                    </div>
                  )}
                  <div className="reg-mcard-grid">
                    <div><span>Обхват:</span> <b>{d.siteName || 'Общо за дружеството'}</b></div>
                    {d.recipient && <div><span>Утвърдил:</span> <b>{d.recipient}</b></div>}
                  </div>
                  <div className="doc-mcard-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ flex: 1 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewDoc(d);
                      }}
                    >
                      👁️ Преглед
                    </button>
                    {d.category === 'СТ' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCreateInstruction(d);
                        }}
                      >
                        ＋ Инструкция
                      </button>
                    )}
                    {fMeta.hasFile && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          downloadControlledDocumentFile(uid, d);
                        }}
                      >
                        ⬇ Свали
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEdit(d);
                      }}
                    >
                      ✎ Редакция
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {previewDoc &&
        typeof document !== 'undefined' &&
        createPortal(
          <DocumentPreviewModal
            uid={uid}
            docItem={previewDoc}
            onClose={() => setPreviewDoc(null)}
            onEdit={() => {
              const docToEdit = previewDoc;
              setPreviewDoc(null);
              openEdit(docToEdit);
            }}
            onCreateInstruction={(std) => {
              setPreviewDoc(null);
              openCreateInstruction(std);
            }}
          />,
          document.body
        )}

      {chooserOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <NewDocumentChooser
            nextCode={parentStandard ? nextDocumentCode('ИН', docs, parentStandard.code) : nextCode}
            parent={parentStandard}
            onOnline={() => {
              setChooserOpen(false);
              setEditingOnlineDoc(undefined);
              setOnlineBuilderOpen(true);
            }}
            onUpload={() => {
              setChooserOpen(false);
              setEditing(undefined);
              setModalOpen(true);
            }}
            onClose={() => {
              setChooserOpen(false);
              setParentStandard(null);
            }}
          />,
          document.body
        )}

      {onlineBuilderOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <OnlineDocumentBuilder
            uid={uid}
            existing={editingOnlineDoc}
            initialCategory={parentStandard ? 'ИН' : activeCategoryForCode}
            initialParent={parentStandard}
            allDocs={docs}
            sites={sites}
            onSaved={(cat) => {
              setOnlineBuilderOpen(false);
              setEditingOnlineDoc(undefined);
              setParentStandard(null);
              setQuickCat(cat);
              if (catFilter !== 'all') setCatFilter(cat);
            }}
            onClose={() => {
              setOnlineBuilderOpen(false);
              setEditingOnlineDoc(undefined);
              setParentStandard(null);
            }}
          />,
          document.body
        )}

      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <DocumentFormModal
            uid={uid}
            existing={editing}
            initialCategory={parentStandard ? 'ИН' : activeCategoryForCode}
            initialParent={parentStandard}
            allDocs={docs}
            siteOptions={siteOptions}
            onCategoryPicked={(newCat) => {
              setQuickCat(newCat);
              if (catFilter !== 'all') setCatFilter(newCat);
            }}
            onClose={() => {
              setModalOpen(false);
              setParentStandard(null);
            }}
          />,
          document.body
        )}
    </div>
  );
}
