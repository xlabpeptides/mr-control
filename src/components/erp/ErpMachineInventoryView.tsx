'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { ErpCombobox } from './ErpCombobox';
import { ErpUniversalUploadDropzone } from './ErpUniversalDocPreview';
import { ACCEPT_ALL_BUSINESS_DOCS } from '@/lib/erp/universalDocReader';
import { useErp } from '@/lib/erp/context';
import { compressImageFileToDataUrl, dataUrlToJpegFile, uploadErpEvidencePhoto } from '@/lib/erp/storage';
import {
  normalizeMachineSearchText,
  parseVitaniaMachinesRows,
  VITANIA_MACHINES_95,
} from '@/lib/erp/vitaniaMachinesImport';
import type { ErpInspection, ErpInspectionItem } from '@/lib/erp/types';
import { exportRowsToCsv, exportRowsToXlsx } from './ErpIcons';

type FilterChip = 'all' | 'unchecked' | 'diff' | 'checked';

function localCacheKey(inspectionId: string) {
  return `arteks_machine_inv_cache_${inspectionId}`;
}

function isItemChecked(it: ErpInspectionItem): boolean {
  return it.countedQty !== undefined && it.countedQty !== null && Number.isFinite(Number(it.countedQty));
}

function isItemDiscrepancy(it: ErpInspectionItem): boolean {
  if (!isItemChecked(it)) return false;
  const expected = Number(it.expectedQty ?? 1);
  return (
    Number(it.countedQty) !== expected ||
    it.machineCondition === 'damaged' ||
    it.machineCondition === 'in_repair' ||
    it.machineCondition === 'missing'
  );
}

function conditionLabelBg(it: ErpInspectionItem): string {
  if (it.machineCondition === 'damaged') return 'Повредена';
  if (it.machineCondition === 'in_repair') {
    if (it.repairVerificationStatus === 'verified') return 'На ремонт (потвърдено)';
    if (it.repairVerificationStatus === 'disputed') return 'На ремонт (съмнение)';
    return 'На ремонт (непроверено)';
  }
  if (it.machineCondition === 'missing') return 'Липсва';
  return it.countedQty !== undefined ? 'Изправна' : 'Непроверена';
}

export function ErpMachineInventoryView() {
  const {
    state,
    storageUid,
    actorCtx,
    selectedSiteId,
    lockedSiteId,
    busy,
    runMutation,
    showToast,
  } = useErp();

  const scopedSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );

  const defaultVitaniaSiteId = useMemo(() => {
    if (lockedSiteId) return lockedSiteId;
    if (selectedSiteId && selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS') return selectedSiteId;
    const vit = scopedSites.find(
      (s) => s.id === 'SITE-AV03' || s.name.trim().toLowerCase() === 'витания'
    );
    return vit?.id || scopedSites[0]?.id || 'SITE-AV03';
  }, [lockedSiteId, selectedSiteId, scopedSites]);

  const [siteId, setSiteId] = useState<string>(defaultVitaniaSiteId);
  const currentSite = scopedSites.find((s) => s.id === siteId) || scopedSites[0];

  const siteMachines = useMemo(
    () => state.dmaAssets.filter((d) => !d.archived && d.siteId === siteId),
    [state.dmaAssets, siteId]
  );
  const siteMachinesTotalQty = useMemo(
    () => siteMachines.reduce((s, d) => s + Number(d.expectedQty ?? 1), 0),
    [siteMachines]
  );

  const machineInspections = useMemo(
    () =>
      state.inspections
        .filter((i) => i.kind === 'machine_inventory' && i.siteId === siteId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [state.inspections, siteId]
  );

  const activeServerInspection = useMemo(
    () => machineInspections.find((i) => i.status === 'draft' || i.status === 'recount') || null,
    [machineInspections]
  );

  const [draftItems, setDraftItems] = useState<ErpInspectionItem[]>([]);
  const [loadedInspId, setLoadedInspId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterChip, setFilterChip] = useState<FilterChip>('all');
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});
  const [reviewOpen, setReviewOpen] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  const [historyView, setHistoryView] = useState<ErpInspection | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyItemsRef = useRef<ErpInspectionItem[] | null>(null);
  const activeInspRef = useRef<ErpInspection | null>(activeServerInspection);
  activeInspRef.current = activeServerInspection;

  // Зареждане на активната ревизия и проверка на локалния офлайн кеш
  useEffect(() => {
    if (!activeServerInspection) {
      setLoadedInspId(null);
      setDraftItems([]);
      setReviewOpen(false);
      return;
    }
    if (loadedInspId === activeServerInspection.id && dirtyItemsRef.current) {
      return;
    }
    let initialItems = activeServerInspection.items;
    if (typeof window !== 'undefined') {
      try {
        const cachedRaw = window.localStorage.getItem(localCacheKey(activeServerInspection.id));
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw) as {
            round?: number;
            items?: ErpInspectionItem[];
          };
          if (
            Array.isArray(cached.items) &&
            cached.items.length === activeServerInspection.items.length &&
            (cached.round || 1) === (activeServerInspection.recountRound || 1)
          ) {
            initialItems = cached.items;
          }
        }
      } catch {
        // Игнорираме повреден локален кеш
      }
    }
    setLoadedInspId(activeServerInspection.id);
    setDraftItems(initialItems);
  }, [activeServerInspection, loadedInspId]);

  const persistProgressNow = async (inspId: string, nextItems: ErpInspectionItem[]) => {
    setSaveState('saving');
    try {
      const updated = await runMutation((eng, ctx) =>
        eng.saveMachineInventoryProgress(ctx, { inspectionId: inspId, items: nextItems })
      );
      if (updated) {
        dirtyItemsRef.current = null;
        setSaveState('saved');
      } else {
        setSaveState('offline');
      }
    } catch {
      setSaveState('offline');
    }
  };

  const updateDraftItems = (updater: (prev: ErpInspectionItem[]) => ErpInspectionItem[]) => {
    const insp = activeInspRef.current;
    if (!insp) return;
    setDraftItems((prev) => {
      const next = updater(prev);
      dirtyItemsRef.current = next;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(
            localCacheKey(insp.id),
            JSON.stringify({ round: insp.recountRound || 1, savedAt: Date.now(), items: next })
          );
        } catch {
          // Квота на localStorage
        }
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      setSaveState('saving');
      saveTimerRef.current = setTimeout(() => {
        void persistProgressNow(insp.id, next);
      }, 450);
      return next;
    });
  };

  const patchItem = (itemKey: string, patch: Partial<ErpInspectionItem>) => {
    const isRecount = activeInspRef.current?.status === 'recount';
    const ts = new Date().toISOString();
    updateDraftItems((prev) =>
      prev.map((it) => {
        const key = it.id || it.itemId || it.inventoryCode || it.label;
        if (key !== itemKey) return it;
        const merged: ErpInspectionItem = { ...it, ...patch };
        if (isRecount) {
          merged.round2Qty = merged.countedQty;
          merged.recountRound = activeInspRef.current?.recountRound || 2;
          merged.recountedAt = ts;
          merged.recountedBy = actorCtx.actorName;
        }
        return merged;
      })
    );
  };

  const handleLoadVitaniaDefault = async () => {
    const res = await runMutation((eng, ctx) =>
      eng.importVitaniaMachinesInventory(ctx, {
        rows: VITANIA_MACHINES_95,
        sourceFileName: 'Машини_Ревизия_95бр.xlsx',
      })
    );
    if (res) {
      setSiteId(res.siteId);
      setShowImportPanel(false);
      showToast(
        `Обект ${res.siteName}: заредени са точно ${res.count} машини (${res.totalQty} бр.).`,
        'ok'
      );
    }
  };

  const handleUploadExcel = async (file: File | undefined) => {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName =
        wb.SheetNames.find((s) => s.toLowerCase().includes('машини')) || wb.SheetNames[0];
      if (!sheetName) {
        showToast('Файлът не съдържа таблица за машини.', 'err');
        return;
      }
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
        header: 1,
        defval: '',
      }) as unknown[][];
      const parsed = parseVitaniaMachinesRows(rows);
      if (!parsed.items.length) {
        showToast('Не са открити валидни машини с инвентарен код в листа.', 'warn');
        return;
      }
      const res = await runMutation((eng, ctx) =>
        eng.importVitaniaMachinesInventory(ctx, {
          rows: parsed.items,
          sourceFileName: file.name,
        })
      );
      if (res) {
        setSiteId(res.siteId);
        setShowImportPanel(false);
        showToast(
          `Импортирани ${res.count} машини (${res.totalQty} бр.) за ${res.siteName}; изключени без код: ${parsed.excluded.length}.`,
          'ok'
        );
      }
    } catch {
      showToast('Грешка при прочитане на Excel файла.', 'err');
    }
  };

  const handleStartInventory = async () => {
    const insp = await runMutation((eng, ctx) => eng.startMachineInventory(ctx, { siteId }));
    if (insp) {
      setLoadedInspId(insp.id);
      setDraftItems(insp.items);
      setReviewOpen(false);
      setFilterChip('all');
      showToast(`Стартирана е инвентаризация ${insp.code} (${insp.items.length} машини).`, 'ok');
    }
  };

  const handlePhotoCapture = async (itemKey: string, file: File | undefined) => {
    if (!file) return;
    setUploadingKey(itemKey);
    try {
      const compressedDataUrl = await compressImageFileToDataUrl(file, 1280, 0.75);
      let finalUrl = compressedDataUrl;
      let storagePath: string | undefined;
      try {
        const jpegFile = dataUrlToJpegFile(compressedDataUrl, file.name);
        const uploaded = await uploadErpEvidencePhoto({
          uid: storageUid,
          folder: 'inspections',
          file: jpegFile,
        });
        finalUrl = uploaded.downloadUrl;
        storagePath = uploaded.storagePath;
      } catch {
        // Офлайн или без Storage: запазваме компресирания JPEG локално
      }
      const photoEntry = {
        id: `PH-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        url: finalUrl,
        storagePath,
        name: file.name,
        uploadedAt: new Date().toISOString(),
        round: activeInspRef.current?.recountRound || 1,
      };
      updateDraftItems((prev) =>
        prev.map((it) => {
          const key = it.id || it.itemId || it.inventoryCode || it.label;
          if (key !== itemKey) return it;
          return {
            ...it,
            photos: [...(it.photos || []), photoEntry],
            photoName: photoEntry.name,
            photoDataUrl: finalUrl,
          };
        })
      );
      showToast(storagePath ? 'Снимката е качена успешно.' : 'Снимката е запазена локално.', 'ok');
    } catch {
      showToast('Неуспешно обработване на снимката.', 'err');
    } finally {
      setUploadingKey(null);
    }
  };

  const removePhoto = (itemKey: string, photoId: string) => {
    updateDraftItems((prev) =>
      prev.map((it) => {
        const key = it.id || it.itemId || it.inventoryCode || it.label;
        if (key !== itemKey) return it;
        const nextPhotos = (it.photos || []).filter((p) => p.id !== photoId);
        return {
          ...it,
          photos: nextPhotos,
          photoDataUrl: nextPhotos[0]?.url,
          photoName: nextPhotos[0]?.name,
        };
      })
    );
  };

  const stats = useMemo(() => {
    const total = draftItems.length;
    const expectedTotalQty = draftItems.reduce((s, it) => s + Number(it.expectedQty ?? 1), 0);
    const checkedItems = draftItems.filter(isItemChecked);
    const matchedItems = draftItems.filter(
      (it) => isItemChecked(it) && !isItemDiscrepancy(it)
    );
    const discrepancyItems = draftItems.filter(isItemDiscrepancy);
    const uncheckedItems = draftItems.filter((it) => !isItemChecked(it));
    const damagedItems = draftItems.filter((it) => it.machineCondition === 'damaged');
    const inRepairItems = draftItems.filter((it) => it.machineCondition === 'in_repair');
    const missingItems = draftItems.filter((it) => it.machineCondition === 'missing');
    const recountTargets = draftItems.filter((it) => !isItemChecked(it) || isItemDiscrepancy(it));
    return {
      total,
      expectedTotalQty,
      checkedCount: checkedItems.length,
      matchedCount: matchedItems.length,
      discrepancyCount: discrepancyItems.length,
      uncheckedCount: uncheckedItems.length,
      damagedCount: damagedItems.length,
      inRepairCount: inRepairItems.length,
      missingCount: missingItems.length,
      recountTargets,
      discrepancyItems,
      progressPct: total > 0 ? Math.round((checkedItems.length / total) * 100) : 0,
    };
  }, [draftItems]);

  const isRecountMode = activeServerInspection?.status === 'recount';

  const visibleItems = useMemo(() => {
    const qNorm = normalizeMachineSearchText(searchQuery);
    const qTokens = qNorm.split(/\s+/).filter(Boolean);

    return draftItems.filter((it) => {
      if (isRecountMode) {
        const needsRecount = !isItemChecked(it) || isItemDiscrepancy(it);
        if (!needsRecount) return false;
      }
      if (filterChip === 'unchecked' && isItemChecked(it)) return false;
      if (filterChip === 'checked' && !isItemChecked(it)) return false;
      if (filterChip === 'diff' && !isItemDiscrepancy(it)) return false;

      if (qTokens.length > 0) {
        const hay = normalizeMachineSearchText(
          `${it.inventoryCode || ''} ${it.label || ''} ${it.machineCategory || ''}`
        );
        return qTokens.every((t) => hay.includes(t));
      }
      return true;
    });
  }, [draftItems, isRecountMode, filterChip, searchQuery]);

  const handleStartRecount = async () => {
    if (!activeServerInspection) return;
    if (dirtyItemsRef.current) {
      await persistProgressNow(activeServerInspection.id, dirtyItemsRef.current);
    }
    const updated = await runMutation((eng, ctx) =>
      eng.startMachineInventoryRecount(ctx, { inspectionId: activeServerInspection.id })
    );
    if (updated) {
      setDraftItems(updated.items);
      setReviewOpen(false);
      setFilterChip('all');
      showToast(`Стартиран е Кръг ${updated.recountRound} (Доброяване).`, 'ok');
    }
  };

  const handleFinalize = async () => {
    if (!activeServerInspection) return;
    if (dirtyItemsRef.current) {
      await persistProgressNow(activeServerInspection.id, dirtyItemsRef.current);
    }
    const finalized = await runMutation((eng, ctx) =>
      eng.finalizeMachineInventory(ctx, { inspectionId: activeServerInspection.id })
    );
    if (finalized) {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(localCacheKey(finalized.id));
      }
      dirtyItemsRef.current = null;
      setReviewOpen(false);
      setHistoryView(finalized);
      showToast(`Ревизия ${finalized.code} е финализирана и заключена.`, 'ok');
    }
  };

  const exportInspectionRows = (insp: ErpInspection) =>
    insp.items.map((it, idx) => ({
      Номер: idx + 1,
      Инв_код: it.inventoryCode || '',
      Категория: it.machineCategory || '',
      Машина: it.label,
      Мярка: it.unit || 'бр.',
      По_система: it.expectedQty ?? 1,
      Кръг_1: it.round1Qty ?? '',
      Фактическа: it.countedQty ?? '',
      Разлика:
        it.countedQty !== undefined ? Number(it.countedQty) - Number(it.expectedQty ?? 1) : '',
      Състояние: conditionLabelBg(it),
      Сервиз_Локация: it.serviceLocation || '',
      Проверка_ремонт:
        it.machineCondition === 'in_repair'
          ? it.repairVerificationStatus === 'verified'
            ? 'Потвърдено в сервиз'
            : it.repairVerificationStatus === 'disputed'
              ? 'Съмнение / Непотвърдено'
              : 'Непроверено'
          : '',
      Обяснение_проверка: it.repairVerificationNote || '',
      Бележка: it.note || '',
      Снимки: (it.photos || []).length,
    }));

  const completedInspections = machineInspections.filter((i) => i.status === 'completed');

  return (
    <div className="mi-root">
      {/* Горен избор на обект и управление на данните за обекта */}
      <div className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <span className="panel-title">Инвентаризация (Ревизия на машини)</span>
            <div style={{ fontSize: 12, color: 'var(--erp-muted)', marginTop: 2 }}>
              Обект: <strong>{currentSite?.name || siteId}</strong> · Активни машини:{' '}
              <strong>{siteMachines.length}</strong> ({siteMachinesTotalQty} бр.)
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <ErpCombobox
              className="select"
              style={{ minWidth: 180 }}
              value={siteId}
              disabled={Boolean(lockedSiteId) || Boolean(activeServerInspection)}
              onChange={(e) => setSiteId(e.target.value)}
            >
              {scopedSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </ErpCombobox>

            {!activeServerInspection && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowImportPanel((v) => !v)}
              >
                {showImportPanel ? 'Скрий импорт' : 'Зареди машини Витания'}
              </button>
            )}
          </div>
        </div>

        {showImportPanel && !activeServerInspection && (
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12.5, color: '#334155' }}>
              Почиства тестовите наличности и машини само за обект <strong>„Витания“</strong> (без да пипа „Авигея“ и другите обекти) и зарежда 95-те машини с валиден инвентарен код.
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 44 }}
                disabled={busy}
                onClick={() => void handleLoadVitaniaDefault()}
              >
                Почисти Витания и зареди 95 машини
              </button>
            </div>
            <ErpUniversalUploadDropzone
              compact
              accept={ACCEPT_ALL_BUSINESS_DOCS}
              onFileSelected={(f) => void handleUploadExcel(f)}
              buttonLabel="Или качи Excel файл (лист Машини - Ревизия)"
              subLabel="Автоматично изключва позиции без инвентарен код"
            />
          </div>
        )}
      </div>

      {/* Преглед на току-що финализирана или избрана приключена ревизия */}
      {historyView && (
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <span className="panel-title">
                Финална справка · {historyView.code} ({historyView.siteName || historyView.siteId})
              </span>
              <div style={{ fontSize: 12, color: 'var(--erp-muted)' }}>
                Приключена на {(historyView.completedAt || historyView.createdAt).slice(0, 16).replace('T', ' ')} от{' '}
                {historyView.completedBy || historyView.inspectorName} · Съвпадение: {historyView.scorePct}%
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  exportRowsToXlsx(
                    `${historyView.code}_ревизия.xlsx`,
                    'Ревизия',
                    exportInspectionRows(historyView)
                  )
                }
              >
                Експорт Excel
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  exportRowsToCsv(`${historyView.code}_ревизия.csv`, exportInspectionRows(historyView))
                }
              >
                Експорт CSV
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setHistoryView(null)}
              >
                Затвори
              </button>
            </div>
          </div>
          <div className="panel-body">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <span className="badge blue">Общо: {historyView.items.length}</span>
              <span className="badge green">
                Съвпадащи: {historyView.items.filter((x) => x.passed).length}
              </span>
              <span className={`badge ${historyView.findingsCount > 0 ? 'red' : 'green'}`}>
                Разминавания: {historyView.findingsCount}
              </span>
            </div>
            {historyView.items.some((x) => !x.passed) && (
              <div className="mi-cards-list">
                {historyView.items
                  .filter((x) => !x.passed)
                  .map((it, idx) => (
                    <div key={`hist-diff-${idx}`} className="mi-card is-diff">
                      <div className="mi-card-head">
                        <span className="mi-code-badge">{it.inventoryCode || '-'}</span>
                        <div style={{ flex: 1 }}>
                          <div className="mi-machine-name">{it.label}</div>
                          <div className="mi-machine-meta">
                            <span>По система: {it.expectedQty ?? 1}</span>
                            <span>Фактически: {it.countedQty ?? 'непроверена'}</span>
                            {it.round1Qty !== undefined && <span>Кръг 1: {it.round1Qty}</span>}
                          </div>
                        </div>
                      </div>
                      {it.note && <div style={{ fontSize: 12, color: '#334155' }}>Бележка: {it.note}</div>}
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Начален екран ако няма активна чернова */}
      {!activeServerInspection && (
        <div className="panel">
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: '#0f294a' }}>
              Нова количествена инвентаризация за обект {currentSite?.name || siteId}
            </div>
            <div style={{ fontSize: 12.5, color: '#475569' }}>
              При стартиране системата прави моментна снимка (snapshot) на всички {siteMachines.length} активни машини на обекта и позволява броене с една ръка от телефон.
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ minHeight: 48, fontSize: 15 }}
              disabled={busy || siteMachines.length === 0}
              onClick={() => void handleStartInventory()}
            >
              Стартирай инвентаризация ({siteMachines.length} машини)
            </button>

            {completedInspections.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#64748b', marginBottom: 6 }}>
                  Приключени ревизии за обекта ({completedInspections.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {completedInspections.slice(0, 5).map((ci) => (
                    <button
                      key={ci.id}
                      type="button"
                      className="mi-touch-btn"
                      style={{ justifyContent: 'space-between' }}
                      onClick={() => setHistoryView(ci)}
                    >
                      <span>
                        {ci.code} · {(ci.completedAt || ci.createdAt).slice(0, 10)}
                      </span>
                      <span className={`badge ${ci.findingsCount > 0 ? 'amber' : 'green'}`}>
                        {ci.scorePct}% ({ci.findingsCount} разл.)
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Активна инвентаризация (Draft или Кръг 2 Доброяване) */}
      {activeServerInspection && !reviewOpen && (
        <>
          <div className="mi-sticky-bar">
            {isRecountMode && (
              <div
                style={{
                  background: '#fef3c7',
                  border: '1px solid #f59e0b',
                  color: '#92400e',
                  padding: '6px 10px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  fontWeight: 700,
                }}
              >
                Кръг {activeServerInspection.recountRound || 2} - Доброяване (показани са само{' '}
                {stats.recountTargets.length} позиции с разминаване)
              </div>
            )}

            <div className="mi-search-row">
              <input
                type="search"
                className="mi-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Търси по инв. код или име (напр. 1635, BOSCH, кюбел)..."
              />
              {searchQuery && (
                <button
                  type="button"
                  className="mi-stepper-btn"
                  aria-label="Изчисти търсенето"
                  onClick={() => setSearchQuery('')}
                >
                  ✕
                </button>
              )}
            </div>

            <div className="mi-progress-row">
              <span>
                Проверени: {stats.checkedCount} / {stats.total}
              </span>
              <span style={{ color: stats.discrepancyCount > 0 ? '#dc2626' : '#16a34a' }}>
                Разминавания: {stats.discrepancyCount}
              </span>
              <span style={{ fontSize: 11, color: '#64748b' }}>
                {saveState === 'saving'
                  ? 'Запис...'
                  : saveState === 'offline'
                    ? 'Локален кеш'
                    : 'Запазено'}
              </span>
            </div>

            <div className="mi-progress-track">
              <div className="mi-progress-fill" style={{ width: `${stats.progressPct}%` }} />
            </div>

            <div className="mi-chips-row">
              <button
                type="button"
                className={`mi-chip ${filterChip === 'all' ? 'active' : ''}`}
                onClick={() => setFilterChip('all')}
              >
                Всички ({isRecountMode ? stats.recountTargets.length : stats.total})
              </button>
              <button
                type="button"
                className={`mi-chip ${filterChip === 'unchecked' ? 'active' : ''}`}
                onClick={() => setFilterChip('unchecked')}
              >
                Непроверени ({stats.uncheckedCount})
              </button>
              <button
                type="button"
                className={`mi-chip ${filterChip === 'diff' ? 'active' : ''}`}
                onClick={() => setFilterChip('diff')}
              >
                Разминаване ({stats.discrepancyCount})
              </button>
              <button
                type="button"
                className={`mi-chip ${filterChip === 'checked' ? 'active' : ''}`}
                onClick={() => setFilterChip('checked')}
              >
                Проверени ({stats.checkedCount})
              </button>
            </div>
          </div>

          <div className="mi-cards-list">
            {visibleItems.map((it) => {
              const itemKey = it.id || it.itemId || it.inventoryCode || it.label;
              const expected = Number(it.expectedQty ?? 1);
              const checked = isItemChecked(it);
              const diff = isItemDiscrepancy(it);
              const noteOpen = Boolean(expandedNotes[itemKey] || it.note);
              const photos = it.photos || [];
              const camInputId = `mi-cam-${itemKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

              return (
                <div
                  key={itemKey}
                  className={`mi-card ${checked ? (diff ? 'is-diff' : 'is-ok') : ''}`}
                >
                  <div className="mi-card-head">
                    <span className="mi-code-badge">{it.inventoryCode || '-'}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="mi-machine-name">{it.label}</div>
                      <div className="mi-machine-meta">
                        <span>{it.machineCategory}</span>
                        <span>
                          По система: <strong>{expected} {it.unit || 'бр.'}</strong>
                        </span>
                        {it.round1Qty !== undefined && (
                          <span className="badge amber">Кръг 1: {it.round1Qty}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Бързи 1-клик бутони */}
                  <div className="mi-quick-actions">
                    <button
                      type="button"
                      className={`mi-touch-btn ${
                        checked && Number(it.countedQty) === expected && it.machineCondition !== 'missing'
                          ? 'is-present-active'
                          : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          countedQty: expected,
                          machineCondition:
                            it.machineCondition === 'damaged' ? 'damaged' : 'ok',
                        })
                      }
                    >
                      ✓ Налична ({expected})
                    </button>
                    <button
                      type="button"
                      className={`mi-touch-btn ${
                        checked && Number(it.countedQty) === 0 ? 'is-missing-active' : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          countedQty: 0,
                          machineCondition: 'missing',
                        })
                      }
                    >
                      ✕ Липсва (0)
                    </button>
                  </div>

                  {/* Прецизен брояч - / число / + и избор на състояние */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div className="mi-qty-stepper">
                      <button
                        type="button"
                        className="mi-stepper-btn"
                        aria-label="Намали количеството"
                        onClick={() => {
                          const cur = Number(it.countedQty ?? expected);
                          const next = Math.max(0, cur - 1);
                          patchItem(itemKey, {
                            countedQty: next,
                            machineCondition: next === 0 ? 'missing' : it.machineCondition || 'ok',
                          });
                        }}
                      >
                        -
                      </button>
                      <input
                        type="number"
                        min={0}
                        className="mi-qty-input"
                        value={it.countedQty === undefined ? '' : it.countedQty}
                        placeholder="-"
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            patchItem(itemKey, { countedQty: undefined });
                            return;
                          }
                          const num = Math.max(0, Number(raw));
                          if (Number.isFinite(num)) {
                            patchItem(itemKey, {
                              countedQty: num,
                              machineCondition: num === 0 ? 'missing' : it.machineCondition || 'ok',
                            });
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="mi-stepper-btn"
                        aria-label="Увеличи количеството"
                        onClick={() => {
                          const cur = Number(it.countedQty ?? 0);
                          const next = cur + 1;
                          patchItem(itemKey, {
                            countedQty: next,
                            machineCondition:
                              it.machineCondition === 'damaged' ? 'damaged' : 'ok',
                          });
                        }}
                      >
                        +
                      </button>
                    </div>

                    <div className="mi-card-footer">
                      <label
                        htmlFor={camInputId}
                        className="mi-touch-btn"
                        style={{ minHeight: 44, padding: '6px 12px' }}
                      >
                        {uploadingKey === itemKey ? 'Качване...' : '📷 Снимка'}
                      </label>
                      <input
                        id={camInputId}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          void handlePhotoCapture(itemKey, f);
                        }}
                      />
                      <button
                        type="button"
                        className="mi-touch-btn"
                        style={{ minHeight: 44, padding: '6px 12px' }}
                        onClick={() =>
                          setExpandedNotes((prev) => ({ ...prev, [itemKey]: !noteOpen }))
                        }
                      >
                        Бележка
                      </button>
                    </div>
                  </div>

                  {/* Състояние: 4 ясни опции */}
                  <div className="mi-cond-row">
                    <button
                      type="button"
                      className={`mi-cond-btn ${
                        it.machineCondition === 'ok' ? 'active-ok' : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          machineCondition: 'ok',
                          countedQty: it.countedQty === undefined ? expected : it.countedQty,
                        })
                      }
                    >
                      Изправна
                    </button>
                    <button
                      type="button"
                      className={`mi-cond-btn ${
                        it.machineCondition === 'damaged' ? 'active-damaged' : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          machineCondition: 'damaged',
                          countedQty: it.countedQty === undefined ? expected : it.countedQty,
                        })
                      }
                    >
                      Повредена
                    </button>
                    <button
                      type="button"
                      className={`mi-cond-btn ${
                        it.machineCondition === 'in_repair' ? 'active-repair' : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          machineCondition: 'in_repair',
                          countedQty: it.countedQty === undefined ? 0 : it.countedQty,
                          repairVerificationStatus: it.repairVerificationStatus || 'unverified',
                        })
                      }
                    >
                      На ремонт
                    </button>
                    <button
                      type="button"
                      className={`mi-cond-btn ${
                        it.machineCondition === 'missing' ? 'active-missing' : ''
                      }`}
                      onClick={() =>
                        patchItem(itemKey, {
                          machineCondition: 'missing',
                          countedQty: 0,
                        })
                      }
                    >
                      Липсва
                    </button>
                  </div>

                  {it.machineCondition === 'in_repair' && (
                    <div className="mi-repair-box">
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#1e40af' }}>
                        Машината е заявена като изпратена на ремонт
                      </div>
                      <input
                        type="text"
                        className="input"
                        style={{ minHeight: 40, background: '#ffffff' }}
                        value={it.serviceLocation || ''}
                        placeholder="Къде е изпратена (сервиз, ЦС Църна маца, отговорник)..."
                        onChange={(e) => patchItem(itemKey, { serviceLocation: e.target.value })}
                      />
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                        <button
                          type="button"
                          className={`mi-cond-btn ${
                            (it.repairVerificationStatus || 'unverified') === 'unverified'
                              ? 'active-damaged'
                              : ''
                          }`}
                          onClick={() =>
                            patchItem(itemKey, { repairVerificationStatus: 'unverified' })
                          }
                        >
                          Непроверено
                        </button>
                        <button
                          type="button"
                          className={`mi-cond-btn ${
                            it.repairVerificationStatus === 'verified' ? 'active-ok' : ''
                          }`}
                          onClick={() =>
                            patchItem(itemKey, { repairVerificationStatus: 'verified' })
                          }
                        >
                          ✓ Потвърдено
                        </button>
                        <button
                          type="button"
                          className={`mi-cond-btn ${
                            it.repairVerificationStatus === 'disputed' ? 'active-missing' : ''
                          }`}
                          onClick={() =>
                            patchItem(itemKey, { repairVerificationStatus: 'disputed' })
                          }
                        >
                          ! Съмнение
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        className="input"
                        style={{ minHeight: 56, padding: '8px 10px', background: '#ffffff', resize: 'vertical' }}
                        value={it.repairVerificationNote || ''}
                        placeholder="Как проверихте дали наистина е на ремонт (обаждане в сервиз, приемо-предавателен протокол, номер)..."
                        onChange={(e) =>
                          patchItem(itemKey, { repairVerificationNote: e.target.value })
                        }
                      />
                    </div>
                  )}

                  {(noteOpen || it.machineCondition === 'damaged' || it.machineCondition === 'missing') && (
                    <input
                      type="text"
                      className="input"
                      style={{ minHeight: 40 }}
                      value={it.note || ''}
                      placeholder={
                        it.machineCondition === 'damaged'
                          ? 'Каква е повредата и къде на обекта се намира...'
                          : it.machineCondition === 'missing'
                            ? 'Кой я ползва последно или какво казаха на обекта...'
                            : 'Локация или кратък коментар...'
                      }
                      onChange={(e) => patchItem(itemKey, { note: e.target.value })}
                    />
                  )}

                  {photos.length > 0 && (
                    <div className="mi-thumbs">
                      {photos.map((ph) => (
                        <div key={ph.id} className="mi-thumb-wrap">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={ph.url}
                            alt={ph.name || 'Снимка'}
                            onClick={() => setLightboxUrl(ph.url)}
                          />
                          <button
                            type="button"
                            className="mi-thumb-del"
                            aria-label="Изтрий снимка"
                            onClick={() => removePhoto(itemKey, ph.id)}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {visibleItems.length === 0 && (
              <div className="panel">
                <div className="panel-body" style={{ textAlign: 'center', color: '#64748b' }}>
                  Няма позиции, отговарящи на текущия филтър или търсене.
                </div>
              </div>
            )}
          </div>

          <div className="mi-bottom-bar">
            <div style={{ fontSize: 13, fontWeight: 700 }}>
              {activeServerInspection.code} · Проверени {stats.checkedCount}/{stats.total} · Разминавания:{' '}
              {stats.discrepancyCount}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ minHeight: 44, background: '#16a34a', borderColor: '#15803d' }}
              onClick={() => setReviewOpen(true)}
            >
              Преглед и приключване
            </button>
          </div>
        </>
      )}

      {/* Екран Преглед, Доброяване и Финализиране */}
      {activeServerInspection && reviewOpen && (
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="panel-title">
              Преглед и приключване · {activeServerInspection.code}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              style={{ minHeight: 40 }}
              onClick={() => setReviewOpen(false)}
            >
              Назад към броенето
            </button>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>По система</div>
                <div style={{ fontSize: 18, fontWeight: 800 }}>{stats.total} бр.</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>Проверени</div>
                <div style={{ fontSize: 18, fontWeight: 800 }}>{stats.checkedCount}</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>Съвпадащи</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#16a34a' }}>{stats.matchedCount}</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>Разминаване / Липса</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#dc2626' }}>{stats.discrepancyCount}</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>Повредени</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#d97706' }}>{stats.damagedCount}</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>На ремонт</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#2563eb' }}>{stats.inRepairCount}</div>
              </div>
              <div className="card" style={{ padding: 10 }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>Липсващи</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#dc2626' }}>{stats.missingCount}</div>
              </div>
            </div>

            {stats.recountTargets.length > 0 ? (
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#991b1b', marginBottom: 8 }}>
                  Позиции с разминаване, повреда, ремонт или непреброени ({stats.recountTargets.length})
                </div>
                <div className="mi-cards-list">
                  {stats.recountTargets.map((it, idx) => (
                    <div key={`rev-diff-${idx}`} className="mi-card is-diff">
                      <div className="mi-card-head">
                        <span className="mi-code-badge">{it.inventoryCode || '-'}</span>
                        <div style={{ flex: 1 }}>
                          <div className="mi-machine-name">{it.label}</div>
                          <div className="mi-machine-meta">
                            <span>По система: {it.expectedQty ?? 1}</span>
                            <span>
                              Фактически:{' '}
                              <strong>
                                {it.countedQty !== undefined ? it.countedQty : 'непроверена'}
                              </strong>
                            </span>
                            <span className="badge slate">{conditionLabelBg(it)}</span>
                            {it.round1Qty !== undefined && <span>Кръг 1: {it.round1Qty}</span>}
                            {(it.photos || []).length > 0 && (
                              <span className="badge blue">{(it.photos || []).length} снимки</span>
                            )}
                          </div>
                          {it.serviceLocation && (
                            <div style={{ fontSize: 12, color: '#1e40af', marginTop: 4 }}>
                              Къде е изпратена: <strong>{it.serviceLocation}</strong>
                            </div>
                          )}
                          {it.repairVerificationNote && (
                            <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>
                              Проверка: {it.repairVerificationNote}
                            </div>
                          )}
                          {it.note && (
                            <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                              Бележка: {it.note}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="badge green" style={{ padding: '10px 12px', fontSize: 13 }}>
                Всички {stats.total} машини са проверени и съвпадат на 100%.
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
              {stats.recountTargets.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  style={{ minHeight: 46, background: '#fef3c7', borderColor: '#f59e0b', color: '#92400e', fontWeight: 700 }}
                  disabled={busy}
                  onClick={() => void handleStartRecount()}
                >
                  Стартирай доброяване ({stats.recountTargets.length} бр.)
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 46 }}
                disabled={busy}
                onClick={() => void handleFinalize()}
              >
                Финализирай ревизията
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox преглед на снимка на цял екран */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.88)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxUrl}
            alt="Преглед на снимка"
            style={{ maxWidth: '100%', maxHeight: '90vh', borderRadius: 10 }}
          />
        </div>
      )}
    </div>
  );
}
