'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { ErpCombobox } from './ErpCombobox';
import { ErpUniversalUploadDropzone } from './ErpUniversalDocPreview';
import { ACCEPT_ALL_BUSINESS_DOCS } from '@/lib/erp/universalDocReader';
import { useErp } from '@/lib/erp/context';
import { formatDateBg } from '@/lib/erp/invoiceAiMapper';
import {
  compressImageFileToDataUrl,
  dataUrlToJpegFile,
  uploadErpEvidencePhoto,
} from '@/lib/erp/storage';
import {
  normalizeMachineSearchText,
  parseVitaniaMachinesRows,
  VITANIA_MACHINES_95,
} from '@/lib/erp/vitaniaMachinesImport';
import type { ErpInspection, ErpInspectionItem } from '@/lib/erp/types';
import { ErpIcon, exportRowsToCsv, exportRowsToXlsx } from './ErpIcons';

type WorkspaceTab = 'count' | 'archive' | 'catalog';
type FilterChip = 'unchecked' | 'all' | 'diff' | 'checked';
type ProtocolFilter = 'all' | 'diff' | 'ok';

function localCacheKey(inspectionId: string) {
  return `arteks_machine_inv_cache_${inspectionId}`;
}

export function isMachineItemChecked(it: ErpInspectionItem): boolean {
  return (
    it.countedQty !== undefined &&
    it.countedQty !== null &&
    Number.isFinite(Number(it.countedQty))
  );
}

export function isMachineItemDiscrepancy(it: ErpInspectionItem): boolean {
  if (!isMachineItemChecked(it)) return false;
  const expected = Number(it.expectedQty ?? 1);
  return (
    Number(it.countedQty) !== expected ||
    it.machineCondition === 'damaged' ||
    it.machineCondition === 'in_repair' ||
    it.machineCondition === 'missing'
  );
}

export function machineConditionLabelBg(it: ErpInspectionItem): string {
  if (it.machineCondition === 'damaged') return 'Повредена';
  if (it.machineCondition === 'in_repair') {
    if (it.repairVerificationStatus === 'verified') return 'На ремонт (потвърдено)';
    if (it.repairVerificationStatus === 'disputed') return 'На ремонт (съмнение)';
    return 'На ремонт (непроверено)';
  }
  if (it.machineCondition === 'missing') return 'Липсва';
  if (isMachineItemChecked(it)) {
    const exp = Number(it.expectedQty ?? 1);
    return Number(it.countedQty) === exp ? 'Изправна' : `Разлика в к-во (${it.countedQty}/${exp})`;
  }
  return 'Непроверена';
}

export function cleanMachineDisplayName(label: string, code?: string): string {
  const raw = (label || '').trim();
  if (!code || !code.trim()) return raw;
  const escaped = code.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let cleaned = raw.replace(new RegExp(`^${escaped}\\s*[,:-]?\\s*`, 'i'), '');
  cleaned = cleaned.replace(new RegExp(`\\s*[,:-]+\\s*${escaped}$`, 'i'), '');
  return cleaned.trim() || raw;
}

function shortCategoryLabel(cat: string): string {
  const low = (cat || '').toLowerCase();
  if (low.includes('електроинструмент')) return 'Електроинструменти';
  if (low.includes('вибратор')) return 'Вибратори';
  if (low.includes('помп')) return 'Помпи и водоструйки';
  if (low.includes('рязане')) return 'Машини за рязане';
  if (low.includes('заваръч')) return 'Заваръчна техника';
  if (low.includes('компресор') || low.includes('отоплител')) return 'Компресори и отоплители';
  if (low.includes('нивелир')) return 'Нивелири';
  if (low.includes('кюбел') || low.includes('подемно')) return 'Кюбели и подемни';
  if (low.includes('кулокран') || low.includes('хаспел')) return 'Кулокран и хаспел';
  if (low.includes('радиостанц')) return 'Радиостанции';
  return cat || 'Общи машини';
}

function fmtDateTimeBg(iso?: string): string {
  if (!iso) return '-';
  const datePart = formatDateBg(iso.slice(0, 10));
  const timePart = iso.length >= 16 ? iso.slice(11, 16) : '';
  return timePart ? `${datePart} · ${timePart} ч.` : datePart;
}

export function buildMachineInventoryExportRows(insp: ErpInspection) {
  return insp.items.map((it, idx) => ({
    Номер: idx + 1,
    Инв_код: it.inventoryCode || '',
    Категория: it.machineCategory || '',
    Машина: cleanMachineDisplayName(it.label, it.inventoryCode),
    Пълно_наименование: it.label,
    Мярка: it.unit || 'бр.',
    По_система: it.expectedQty ?? 1,
    Кръг_1: it.round1Qty ?? '',
    Кръг_2_Доброяване: it.round2Qty ?? '',
    Фактически_преброено: it.countedQty ?? '',
    Разлика:
      it.countedQty !== undefined ? Number(it.countedQty) - Number(it.expectedQty ?? 1) : '',
    Състояние: machineConditionLabelBg(it),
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
    Снимки_бр: (it.photos || []).length,
  }));
}

export function ErpMachineInventoryView() {
  const {
    state,
    storageUid,
    actorCtx,
    selectedSiteId,
    lockedSiteId,
    can,
    busy,
    setDrawer,
    setMachineAuditFocusMode,
    pendingMachineAuditNav,
    clearPendingMachineAuditNav,
    runMutation,
    showToast,
  } = useErp();

  const canManageInspection = can('create_inspection', 10);

  const scopedSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );

  const defaultVitaniaSiteId = useMemo(() => {
    if (lockedSiteId) return lockedSiteId;
    if (selectedSiteId && selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS') {
      return selectedSiteId;
    }
    const vit = scopedSites.find(
      (s) => s.id === 'SITE-AV03' || s.name.trim().toLowerCase() === 'витания'
    );
    return vit?.id || scopedSites[0]?.id || 'SITE-AV03';
  }, [lockedSiteId, selectedSiteId, scopedSites]);

  const [siteId, setSiteId] = useState<string>(defaultVitaniaSiteId);
  const currentSite = scopedSites.find((s) => s.id === siteId) || scopedSites[0];

  const siteMachines = useMemo(
    () =>
      state.dmaAssets
        .filter((d) => !d.archived && d.siteId === siteId)
        .sort((a, b) => a.inventoryNo.localeCompare(b.inventoryNo, 'bg', { numeric: true })),
    [state.dmaAssets, siteId]
  );
  const siteMachinesTotalQty = useMemo(
    () => siteMachines.reduce((s, d) => s + Number(d.expectedQty ?? 1), 0),
    [siteMachines]
  );

  const machineInspections = useMemo(
    () =>
      state.inspections
        .filter((i) => !i.archived && i.kind === 'machine_inventory' && i.siteId === siteId)
        .sort((a, b) => (b.completedAt || b.createdAt).localeCompare(a.completedAt || a.createdAt)),
    [state.inspections, siteId]
  );

  const activeServerInspection = useMemo(
    () => machineInspections.find((i) => i.status === 'draft' || i.status === 'recount') || null,
    [machineInspections]
  );

  const completedInspections = useMemo(
    () => machineInspections.filter((i) => i.status === 'completed'),
    [machineInspections]
  );

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('count');
  const [draftItems, setDraftItems] = useState<ErpInspectionItem[]>([]);
  const [loadedInspId, setLoadedInspId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [filterChip, setFilterChip] = useState<FilterChip>('unchecked');
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});
  const [expandedQty, setExpandedQty] = useState<Record<string, boolean>>({});
  const [reviewOpen, setReviewOpen] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  const [selectedProtocolId, setSelectedProtocolId] = useState<string | null>(null);
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>('all');
  const [protocolSearch, setProtocolSearch] = useState<string>('');
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { kind: 'reset_draft' }
    | { kind: 'cancel_draft' }
    | { kind: 'archive_completed'; inspection: ErpInspection }
  >(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyItemsRef = useRef<ErpInspectionItem[] | null>(null);
  const activeInspRef = useRef<ErpInspection | null>(activeServerInspection);
  activeInspRef.current = activeServerInspection;

  // Директно отваряне от протокола („Продължи броенето“ / „Отвори за доброяване“)
  useEffect(() => {
    if (!pendingMachineAuditNav) return;
    setSiteId(pendingMachineAuditNav.siteId);
    setWorkspaceTab('count');
    setReviewOpen(false);
    setFilterChip(pendingMachineAuditNav.filter || 'unchecked');
    setLoadedInspId(null);
    clearPendingMachineAuditNav();
  }, [pendingMachineAuditNav, clearPendingMachineAuditNav]);

  // Фокус режим на мобилен екран при активно броене
  const isCountingFocus = Boolean(workspaceTab === 'count' && activeServerInspection && !reviewOpen);
  useEffect(() => {
    setMachineAuditFocusMode(isCountingFocus);
    return () => setMachineAuditFocusMode(false);
  }, [isCountingFocus, setMachineAuditFocusMode]);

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
      }, 400);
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

  const clearItemCheck = (itemKey: string) => {
    updateDraftItems((prev) =>
      prev.map((it) => {
        const key = it.id || it.itemId || it.inventoryCode || it.label;
        if (key !== itemKey) return it;
        return {
          ...it,
          countedQty: undefined,
          machineCondition: undefined,
          passed: false,
        };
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
      setWorkspaceTab('count');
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
        setWorkspaceTab('count');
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
      setWorkspaceTab('count');
      setFilterChip('unchecked');
      setCategoryFilter('all');
      showToast(`Стартирана е ревизия ${insp.code} (0 / ${insp.items.length} машини).`, 'ok');
    }
  };

  const handleResetActiveDraft = async () => {
    if (!activeServerInspection) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    dirtyItemsRef.current = null;
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(localCacheKey(activeServerInspection.id));
    }
    const resetDoc = await runMutation((eng, ctx) =>
      eng.resetMachineInventory(ctx, { inspectionId: activeServerInspection.id })
    );
    if (resetDoc) {
      setDraftItems(resetDoc.items);
      setExpandedNotes({});
      setExpandedQty({});
      setReviewOpen(false);
      setConfirmAction(null);
      setFilterChip('all');
      setCategoryFilter('all');
      setSearchQuery('');
      setSaveState('saved');
      showToast(
        `Ревизия ${resetDoc.code} е нулирана - можете да започнете броенето отначало (0 / ${resetDoc.items.length}).`,
        'ok'
      );
    }
  };

  const handleCancelActiveDraft = async () => {
    if (!activeServerInspection) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    dirtyItemsRef.current = null;
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(localCacheKey(activeServerInspection.id));
    }
    const archived = await runMutation((eng, ctx) =>
      eng.archiveMachineInventory(ctx, { inspectionId: activeServerInspection.id })
    );
    if (archived) {
      setLoadedInspId(null);
      setDraftItems([]);
      setReviewOpen(false);
      setConfirmAction(null);
      showToast(`Тестовата чернова ${archived.code} е отказана.`, 'ok');
    }
  };

  const handleArchiveCompleted = async (insp: ErpInspection) => {
    const archived = await runMutation((eng, ctx) =>
      eng.archiveMachineInventory(ctx, { inspectionId: insp.id })
    );
    if (archived) {
      if (selectedProtocolId === insp.id) {
        setSelectedProtocolId(null);
      }
      setConfirmAction(null);
      showToast(`Протокол ${insp.code} е архивиран.`, 'ok');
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

  const isRecountMode = activeServerInspection?.status === 'recount';

  const stats = useMemo(() => {
    const total = draftItems.length;
    const expectedTotalQty = draftItems.reduce((s, it) => s + Number(it.expectedQty ?? 1), 0);
    const checkedItems = draftItems.filter(isMachineItemChecked);
    const matchedItems = draftItems.filter(
      (it) => isMachineItemChecked(it) && !isMachineItemDiscrepancy(it)
    );
    const discrepancyItems = draftItems.filter(isMachineItemDiscrepancy);
    const uncheckedItems = draftItems.filter((it) => !isMachineItemChecked(it));
    const damagedItems = draftItems.filter((it) => it.machineCondition === 'damaged');
    const inRepairItems = draftItems.filter((it) => it.machineCondition === 'in_repair');
    const missingItems = draftItems.filter((it) => it.machineCondition === 'missing');
    const recountTargets = draftItems.filter(
      (it) => !isMachineItemChecked(it) || isMachineItemDiscrepancy(it)
    );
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

  // Групи от категории за бърза навигация на терен (контейнер по контейнер)
  const categoryStats = useMemo(() => {
    const map = new Map<string, { full: string; short: string; total: number; checked: number }>();
    const pool = isRecountMode
      ? draftItems.filter((it) => !isMachineItemChecked(it) || isMachineItemDiscrepancy(it))
      : draftItems;
    for (const it of pool) {
      const cat = it.machineCategory || 'Общи машини';
      const cur = map.get(cat) || {
        full: cat,
        short: shortCategoryLabel(cat),
        total: 0,
        checked: 0,
      };
      cur.total += 1;
      if (isMachineItemChecked(it)) cur.checked += 1;
      map.set(cat, cur);
    }
    return Array.from(map.values());
  }, [draftItems, isRecountMode]);

  const visibleItems = useMemo(() => {
    const qNorm = normalizeMachineSearchText(searchQuery);
    const qTokens = qNorm.split(/\s+/).filter(Boolean);

    return draftItems.filter((it) => {
      if (isRecountMode) {
        const needsRecount = !isMachineItemChecked(it) || isMachineItemDiscrepancy(it);
        if (!needsRecount) return false;
      }
      if (categoryFilter !== 'all' && (it.machineCategory || 'Общи машини') !== categoryFilter) {
        return false;
      }
      if (filterChip === 'unchecked' && isMachineItemChecked(it)) return false;
      if (filterChip === 'checked' && !isMachineItemChecked(it)) return false;
      if (filterChip === 'diff' && !isMachineItemDiscrepancy(it)) return false;

      if (qTokens.length > 0) {
        const hay = normalizeMachineSearchText(
          `${it.inventoryCode || ''} ${it.label || ''} ${it.machineCategory || ''} ${it.note || ''} ${it.serviceLocation || ''}`
        );
        return qTokens.every((t) => hay.includes(t));
      }
      return true;
    });
  }, [draftItems, isRecountMode, categoryFilter, filterChip, searchQuery]);

  const handleStartRecount = async () => {
    if (!activeServerInspection) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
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
      setCategoryFilter('all');
      showToast(
        `Стартиран е Кръг ${updated.recountRound} - Доброяване само на позициите за проверка.`,
        'ok'
      );
    }
  };

  const handleFinalize = async () => {
    if (!activeServerInspection) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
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
      setSelectedProtocolId(finalized.id);
      setProtocolFilter('all');
      setWorkspaceTab('archive');
      showToast(
        `Ревизия ${finalized.code} е приключена и запазена в „Протоколи и архив“ и „Регистър ревизии“.`,
        'ok'
      );
    }
  };

  const activeProtocol = useMemo(() => {
    if (selectedProtocolId) {
      const found = completedInspections.find((c) => c.id === selectedProtocolId);
      if (found) return found;
    }
    return completedInspections[0] || null;
  }, [completedInspections, selectedProtocolId]);

  const filteredProtocolItems = useMemo(() => {
    if (!activeProtocol) return [];
    const qNorm = normalizeMachineSearchText(protocolSearch);
    const qTokens = qNorm.split(/\s+/).filter(Boolean);
    return activeProtocol.items.filter((it) => {
      if (protocolFilter === 'diff' && it.passed) return false;
      if (protocolFilter === 'ok' && !it.passed) return false;
      if (qTokens.length > 0) {
        const hay = normalizeMachineSearchText(
          `${it.inventoryCode || ''} ${it.label || ''} ${it.machineCategory || ''} ${it.note || ''} ${it.serviceLocation || ''}`
        );
        return qTokens.every((t) => hay.includes(t));
      }
      return true;
    });
  }, [activeProtocol, protocolFilter, protocolSearch]);

  return (
    <div className="mi-root">
      {/* 1. МОДЕРЕН АКУМАТИКА КОМАНДЕН БАР + 3 ЯСНИ РАБОТНИ ТАБА */}
      <div className="mi-command-card">
        <div className="mi-command-top">
          <div className="mi-command-title-group">
            <div className="mi-command-title">
              <ErpIcon name="gear" size={17} />
              <span>Ревизия на машини и оборудване</span>
              {activeServerInspection ? (
                <span className={`badge ${isRecountMode ? 'amber' : 'blue'}`}>
                  {activeServerInspection.code} ·{' '}
                  {isRecountMode
                    ? `Доброяване (Кръг ${activeServerInspection.recountRound || 2})`
                    : 'Чернова (Кръг 1)'}
                </span>
              ) : (
                <span className="badge slate">Готово за старт</span>
              )}
            </div>
            <div className="mi-command-sub">
              <span>
                Обект: <strong>{currentSite ? `${currentSite.code} · ${currentSite.name}` : siteId}</strong>
              </span>
              <span>·</span>
              <span>
                Заведени машини: <strong>{siteMachines.length} поз.</strong> ({siteMachinesTotalQty} бр.)
              </span>
              {activeServerInspection && (
                <>
                  <span>·</span>
                  <span
                    style={{
                      fontWeight: 700,
                      color:
                        saveState === 'saving'
                          ? '#d97706'
                          : saveState === 'offline'
                            ? '#dc2626'
                            : '#15803d',
                    }}
                  >
                    {saveState === 'saving'
                      ? '● Записване...'
                      : saveState === 'offline'
                        ? '● Офлайн кеш на телефона'
                        : '● Автозапис активен'}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="mi-no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <ErpCombobox
              className="select"
              style={{ minWidth: 185 }}
              value={siteId}
              disabled={Boolean(lockedSiteId)}
              onChange={(e) => {
                setSiteId(e.target.value);
                setSelectedProtocolId(null);
                setReviewOpen(false);
              }}
            >
              {scopedSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </ErpCombobox>

            {activeServerInspection && canManageInspection && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    minHeight: 36,
                    borderColor: '#f59e0b',
                    background: '#fffbeb',
                    color: '#92400e',
                    fontWeight: 700,
                  }}
                  disabled={busy}
                  onClick={() => setConfirmAction({ kind: 'reset_draft' })}
                  title="Изчиства тестовото броене и започва ревизията начисто от 0"
                >
                  ↺ Започни отначало (0/{stats.total})
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ minHeight: 36, color: '#991b1b', borderColor: '#fca5a5' }}
                  disabled={busy}
                  onClick={() => setConfirmAction({ kind: 'cancel_draft' })}
                  title="Отказва текущата чернова без приключване"
                >
                  ✕ Откажи чернова
                </button>
              </>
            )}
          </div>
        </div>

        {/* 3 ЯСНИ РАБОТНИ ТАБА */}
        <div className="mi-workspace-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === 'count'}
            className={`mi-ws-tab ${workspaceTab === 'count' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('count')}
          >
            <ErpIcon name="tablet" size={15} />
            <span>Броене на терен</span>
            {activeServerInspection && (
              <span className={`badge ${stats.checkedCount === stats.total ? 'green' : 'blue'}`}>
                {stats.checkedCount}/{stats.total}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === 'archive'}
            className={`mi-ws-tab ${workspaceTab === 'archive' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('archive')}
          >
            <ErpIcon name="doc" size={15} />
            <span>Протоколи и архив</span>
            <span className={`badge ${completedInspections.length > 0 ? 'green' : 'slate'}`}>
              {completedInspections.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === 'catalog'}
            className={`mi-ws-tab ${workspaceTab === 'catalog' ? 'active' : ''}`}
            onClick={() => setWorkspaceTab('catalog')}
          >
            <ErpIcon name="box" size={15} />
            <span>Списък машини на обекта</span>
            <span className="badge slate">{siteMachines.length}</span>
          </button>
        </div>

        {/* ЛЕНТА НА ЕТАПИТЕ (за да е 100% ясно къде отива ревизията след доброяване) */}
        <div className="mi-step-strip mi-no-print">
          <div className="mi-steps-pills">
            <span
              className={`mi-step-pill ${
                workspaceTab === 'count' && activeServerInspection && !isRecountMode && !reviewOpen
                  ? 'active'
                  : activeServerInspection && (isRecountMode || reviewOpen)
                    ? 'done'
                    : ''
              }`}
            >
              1. Първо броене
            </span>
            <span>→</span>
            <span
              className={`mi-step-pill ${
                workspaceTab === 'count' && (isRecountMode || reviewOpen) ? 'active' : ''
              }`}
            >
              2. Доброяване и проверка
            </span>
            <span>→</span>
            <span className={`mi-step-pill ${workspaceTab === 'archive' ? 'active' : ''}`}>
              3. Протоколи и архив (Регистър ревизии)
            </span>
          </div>
          {completedInspections.length > 0 && workspaceTab !== 'archive' && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ fontSize: 11.5, padding: '3px 9px' }}
              onClick={() => setWorkspaceTab('archive')}
            >
              Виж последна приключена ревизия ({completedInspections[0].code}) →
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          ТАБ 1: БРОЕНЕ НА ТЕРЕН (МОБИЛЕН РЕЖИМ С ЕДНА РЪКА)
         ===================================================================== */}
      {workspaceTab === 'count' && (
        <>
          {/* Начален екран, когато няма активна чернова */}
          {!activeServerInspection && (
            <div className="panel">
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: '#0f294a' }}>
                      Стартиране на нова ревизия за обект „{currentSite?.name || siteId}“
                    </div>
                    <div style={{ fontSize: 12.5, color: '#475569', marginTop: 4, maxWidth: 680, lineHeight: 1.45 }}>
                      При стартиране системата прави моментна снимка на всички{' '}
                      <strong>{siteMachines.length} заведени машини</strong> ({siteMachinesTotalQty} бр.).
                      Можете да броите с една ръка от телефон, да снимате серийни табели или повреди,
                      да пуснете <strong>Кръг 2 (Доброяване)</strong> само за разминаванията и да финализирате официален протокол.
                    </div>
                  </div>
                  {siteMachines.length === 0 && canManageInspection && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleLoadVitaniaDefault()}
                      disabled={busy}
                    >
                      Зареди 95 машини за Витания
                    </button>
                  )}
                </div>

                <div className="mi-kpi-strip">
                  <div className="mi-kpi-box">
                    <span>Заведени позиции</span>
                    <strong>{siteMachines.length}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Общо бройки</span>
                    <strong>{siteMachinesTotalQty} бр.</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Категории техника</span>
                    <strong>{new Set(siteMachines.map((m) => m.equipmentCategory || 'Общи')).size}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Приключени ревизии</span>
                    <strong style={{ color: '#15803d' }}>{completedInspections.length}</strong>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ minHeight: 48, fontSize: 15, padding: '10px 20px', fontWeight: 800 }}
                    disabled={busy || siteMachines.length === 0 || !canManageInspection}
                    onClick={() => void handleStartInventory()}
                  >
                    + Стартирай нова ревизия на обекта ({siteMachines.length} машини)
                  </button>
                  {completedInspections.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      style={{ minHeight: 48, fontWeight: 700 }}
                      onClick={() => setWorkspaceTab('archive')}
                    >
                      Отвори приключени ревизии ({completedInspections.length})
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Активно броене на терен */}
          {activeServerInspection && !reviewOpen && (
            <>
              <div className="mi-focus-topbar mi-no-print">
                <button
                  type="button"
                  className="mi-focus-exit-btn"
                  onClick={() => {
                    if (dirtyItemsRef.current) {
                      void persistProgressNow(activeServerInspection.id, dirtyItemsRef.current);
                    }
                    setWorkspaceTab('archive');
                    showToast(`Черновата ${activeServerInspection.code} е запазена.`, 'ok');
                  }}
                >
                  ← Изход
                </button>
                <div className="mi-focus-title">
                  {activeServerInspection.code} · {currentSite?.name || siteId}
                </div>
                <div className="mi-focus-progress-text">
                  {stats.checkedCount} / {stats.total}
                </div>
                <div className="mi-focus-progress-track">
                  <div
                    className="mi-focus-progress-fill"
                    style={{ width: `${stats.progressPct}%` }}
                  />
                </div>
              </div>

              <div className="mi-sticky-bar">
                {isRecountMode && (
                  <div
                    style={{
                      background: '#fffbeb',
                      border: '1px solid #f59e0b',
                      color: '#92400e',
                      padding: '6px 10px',
                      borderRadius: 7,
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span>
                      Кръг {activeServerInspection.recountRound || 2} · Доброяване само на позициите за проверка ({stats.recountTargets.length} бр.)
                    </span>
                  </div>
                )}

                {/* Търсачка с 16px шрифт за iOS/Android без auto-zoom */}
                <div className="mi-search-row">
                  <div className="mi-search-wrap">
                    <span className="mi-search-icon">
                      <ErpIcon name="search" size={15} />
                    </span>
                    <input
                      type="search"
                      inputMode="search"
                      className="mi-search-input"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Търси код или машина (1635, Hilti, кюбел)..."
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="mi-search-clear"
                        aria-label="Изчисти търсенето"
                        onClick={() => setSearchQuery('')}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                {/* Хоризонтален скрол по категории (за броене контейнер по контейнер) */}
                {categoryStats.length > 1 && (
                  <div className="mi-cat-scroll" aria-label="Филтър по категория машини">
                    <button
                      type="button"
                      className={`mi-cat-pill ${categoryFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setCategoryFilter('all')}
                    >
                      Всички категории
                    </button>
                    {categoryStats.map((c) => (
                      <button
                        key={c.full}
                        type="button"
                        className={`mi-cat-pill ${categoryFilter === c.full ? 'active' : ''}`}
                        onClick={() =>
                          setCategoryFilter((prev) => (prev === c.full ? 'all' : c.full))
                        }
                      >
                        {c.short} ({c.checked}/{c.total})
                      </button>
                    ))}
                  </div>
                )}

                {/* Прогрес бар */}
                <div className="mi-progress-row">
                  <span>
                    Проверени: {stats.checkedCount} / {stats.total} ({stats.progressPct}%)
                  </span>
                  <span style={{ color: '#475569' }}>Остават: {stats.uncheckedCount}</span>
                  <span style={{ color: stats.discrepancyCount > 0 ? '#dc2626' : '#16a34a' }}>
                    Отклонения: {stats.discrepancyCount}
                  </span>
                </div>
                <div className="mi-progress-track">
                  <div className="mi-progress-fill" style={{ width: `${stats.progressPct}%` }} />
                </div>

                {/* 4 сегментни филтъра */}
                <div className="mi-chips-row">
                  <button
                    type="button"
                    className={`mi-chip ${filterChip === 'unchecked' ? 'active' : ''}`}
                    onClick={() => setFilterChip('unchecked')}
                  >
                    Непроверени ({stats.uncheckedCount})
                  </button>
                  <button
                    type="button"
                    className={`mi-chip ${filterChip === 'all' ? 'active' : ''}`}
                    onClick={() => setFilterChip('all')}
                  >
                    Всички ({isRecountMode ? stats.recountTargets.length : stats.total})
                  </button>
                  <button
                    type="button"
                    className={`mi-chip ${filterChip === 'diff' ? 'active' : ''}`}
                    onClick={() => setFilterChip('diff')}
                  >
                    Отклонения ({stats.discrepancyCount})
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

              {/* Списък карти на машините (изчистен 1-thumb дизайн без дублирани бутони) */}
              <div className="mi-cards-list">
                {visibleItems.map((it) => {
                  const itemKey = it.id || it.itemId || it.inventoryCode || it.label;
                  const expected = Number(it.expectedQty ?? 1);
                  const checked = isMachineItemChecked(it);
                  const diff = isMachineItemDiscrepancy(it);
                  const cond = it.machineCondition;
                  const isOkActive = checked && !diff && (cond === 'ok' || !cond);
                  const isDamagedActive = cond === 'damaged';
                  const isRepairActive = cond === 'in_repair';
                  const isMissingActive =
                    cond === 'missing' || (checked && Number(it.countedQty) === 0 && cond !== 'in_repair');

                  const cardStateClass = !checked
                    ? ''
                    : isDamagedActive
                      ? 'is-damaged'
                      : isRepairActive
                        ? 'is-repair'
                        : diff
                          ? 'is-diff'
                          : 'is-ok';

                  const noteOpen = Boolean(
                    expandedNotes[itemKey] ||
                      it.note ||
                      isDamagedActive ||
                      isMissingActive
                  );
                  const showStepper = Boolean(
                    expandedQty[itemKey] ||
                      expected > 1 ||
                      (checked && Number(it.countedQty) !== expected && Number(it.countedQty) !== 0)
                  );
                  const photos = it.photos || [];
                  const camInputId = `mi-cam-${itemKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                  const displayTitle = cleanMachineDisplayName(it.label, it.inventoryCode);

                  return (
                    <div key={itemKey} className={`mi-card ${cardStateClass}`}>
                      {/* Ред 1: Инв. код + Име на машина + Статус бадж + Бързо отменяне */}
                      <div className="mi-card-head">
                        <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                          <span className="mi-code-badge">{it.inventoryCode || '-'}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="mi-machine-name">{displayTitle}</div>
                            <div className="mi-machine-meta">
                              <span>{shortCategoryLabel(it.machineCategory || '')}</span>
                              <span>·</span>
                              <span>
                                По система: <strong>{expected} {it.unit || 'бр.'}</strong>
                              </span>
                              {it.round1Qty !== undefined && (
                                <span className="badge amber">Кръг 1: {it.round1Qty} бр.</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                          <span
                            className={`badge ${
                              !checked
                                ? 'slate'
                                : isOkActive
                                  ? 'green'
                                  : isDamagedActive
                                    ? 'amber'
                                    : isRepairActive
                                      ? 'blue'
                                      : 'red'
                            }`}
                          >
                            {!checked ? 'Чака' : machineConditionLabelBg(it)}
                          </span>
                          {checked && (
                            <button
                              type="button"
                              className="mi-tool-pill"
                              style={{ minHeight: 26, padding: '2px 6px', fontSize: 11 }}
                              title="Изчисти отметката за тази машина"
                              onClick={() => clearItemCheck(itemKey)}
                            >
                              ↺
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Ред 2: Единна 4-бутонна лента за 1-клик статус (без дублиране!) */}
                      <div className="mi-state-grid">
                        <button
                          type="button"
                          className={`mi-state-btn ${isOkActive ? 'active-ok' : ''}`}
                          onClick={() =>
                            patchItem(itemKey, {
                              countedQty: expected,
                              machineCondition: 'ok',
                            })
                          }
                        >
                          ✓ Налична
                        </button>
                        <button
                          type="button"
                          className={`mi-state-btn ${isDamagedActive ? 'active-damaged' : ''}`}
                          onClick={() =>
                            patchItem(itemKey, {
                              countedQty:
                                it.countedQty && Number(it.countedQty) > 0
                                  ? it.countedQty
                                  : expected,
                              machineCondition: 'damaged',
                            })
                          }
                        >
                          Повредена
                        </button>
                        <button
                          type="button"
                          className={`mi-state-btn ${isRepairActive ? 'active-repair' : ''}`}
                          onClick={() =>
                            patchItem(itemKey, {
                              countedQty: 0,
                              machineCondition: 'in_repair',
                              repairVerificationStatus:
                                it.repairVerificationStatus || 'unverified',
                            })
                          }
                        >
                          На ремонт
                        </button>
                        <button
                          type="button"
                          className={`mi-state-btn ${isMissingActive ? 'active-missing' : ''}`}
                          onClick={() =>
                            patchItem(itemKey, {
                              countedQty: 0,
                              machineCondition: 'missing',
                            })
                          }
                        >
                          ✕ Липсва
                        </button>
                      </div>

                      {/* Ред 3: Компактни инструменти (Количество само при нужда + Снимка + Бележка) */}
                      <div className="mi-card-tools">
                        {showStepper ? (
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
                                  machineCondition:
                                    next === 0
                                      ? it.machineCondition === 'in_repair'
                                        ? 'in_repair'
                                        : 'missing'
                                      : it.machineCondition === 'damaged'
                                        ? 'damaged'
                                        : 'ok',
                                });
                              }}
                            >
                              -
                            </button>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              className="mi-qty-input"
                              value={it.countedQty === undefined ? '' : it.countedQty}
                              placeholder={String(expected)}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw === '') {
                                  clearItemCheck(itemKey);
                                  return;
                                }
                                const num = Math.max(0, Number(raw));
                                if (Number.isFinite(num)) {
                                  patchItem(itemKey, {
                                    countedQty: num,
                                    machineCondition:
                                      num === 0
                                        ? it.machineCondition === 'in_repair'
                                          ? 'in_repair'
                                          : 'missing'
                                        : it.machineCondition === 'damaged'
                                          ? 'damaged'
                                          : 'ok',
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
                        ) : (
                          <button
                            type="button"
                            className="mi-tool-pill"
                            onClick={() =>
                              setExpandedQty((prev) => ({ ...prev, [itemKey]: true }))
                            }
                          >
                            К-во: <strong>{checked ? it.countedQty : '-'}</strong> / {expected}{' '}
                            {it.unit || 'бр.'} (±)
                          </button>
                        )}

                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <label
                            htmlFor={camInputId}
                            className={`mi-tool-pill ${photos.length > 0 ? 'has-data' : ''}`}
                          >
                            <ErpIcon name="cam" size={14} />
                            <span>
                              {uploadingKey === itemKey
                                ? 'Качване...'
                                : photos.length > 0
                                  ? `Снимки (${photos.length})`
                                  : 'Снимка'}
                            </span>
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
                            className={`mi-tool-pill ${it.note ? 'has-data' : ''}`}
                            onClick={() =>
                              setExpandedNotes((prev) => ({ ...prev, [itemKey]: !noteOpen }))
                            }
                          >
                            <span>{it.note ? 'Бележка ●' : 'Бележка'}</span>
                          </button>
                        </div>
                      </div>

                      {/* Панел за сервизна верификация при „На ремонт“ */}
                      {isRepairActive && (
                        <div className="mi-repair-box">
                          <div style={{ fontSize: 12, fontWeight: 800, color: '#1e40af' }}>
                            Проверка на машина, обявена за изпратена на ремонт
                          </div>
                          <input
                            type="text"
                            className="input"
                            style={{ minHeight: 40, background: '#ffffff' }}
                            value={it.serviceLocation || ''}
                            placeholder="Сервиз / база / отговорник (напр. Сервиз Бош, ЦС Църна маца)..."
                            onChange={(e) =>
                              patchItem(itemKey, { serviceLocation: e.target.value })
                            }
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
                            style={{
                              minHeight: 54,
                              padding: '8px 10px',
                              background: '#ffffff',
                              resize: 'vertical',
                            }}
                            value={it.repairVerificationNote || ''}
                            placeholder="Как е проверено (обаждане в сервиза, приемо-предавателен протокол №)..."
                            onChange={(e) =>
                              patchItem(itemKey, { repairVerificationNote: e.target.value })
                            }
                          />
                        </div>
                      )}

                      {/* Поле за бележка / локация / повреда */}
                      {noteOpen && (
                        <input
                          type="text"
                          className="input"
                          style={{ minHeight: 40, background: '#ffffff' }}
                          value={it.note || ''}
                          placeholder={
                            isDamagedActive
                              ? 'Опишете повредата и къде на обекта се намира машината...'
                              : isMissingActive
                                ? 'Последно известна бригада / МОЛ или обяснение от обекта...'
                                : 'Кратък коментар или локация (контейнер, етаж, бригада)...'
                          }
                          onChange={(e) => patchItem(itemKey, { note: e.target.value })}
                        />
                      )}

                      {/* Миниатюри на заснети снимки */}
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
                    <div
                      className="panel-body"
                      style={{
                        textAlign: 'center',
                        color: '#475569',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        alignItems: 'center',
                      }}
                    >
                      <div>
                        {filterChip === 'unchecked' && stats.uncheckedCount === 0
                          ? 'Всички машини в текущия изглед са проверени!'
                          : 'Няма машини, отговарящи на избрания филтър или търсене.'}
                      </div>
                      {(filterChip !== 'all' || categoryFilter !== 'all' || searchQuery) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setFilterChip('all');
                            setCategoryFilter('all');
                            setSearchQuery('');
                          }}
                        >
                          Покажи всички позиции
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Плаваща тънка долна лента (един ред) */}
              <div className="mi-bottom-bar">
                <div className="mi-bottom-summary">
                  Проверени <strong>{stats.checkedCount}</strong> от <strong>{stats.total}</strong>
                  {stats.discrepancyCount > 0 ? ` · Откл: ${stats.discrepancyCount}` : ''}
                </div>
                <button
                  type="button"
                  className="mi-bottom-btn"
                  onClick={() => setReviewOpen(true)}
                >
                  Преглед →
                </button>
              </div>
            </>
          )}

          {/* Екран: ПРЕГЛЕД, ДОБРОЯВАНЕ (КРЪГ 2) И ФИНАЛИЗИРАНЕ */}
          {activeServerInspection && reviewOpen && (
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <span className="panel-title">
                    Обобщение и проверка преди приключване · {activeServerInspection.code}
                  </span>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    Кръг {activeServerInspection.recountRound || 1} · Инспектор:{' '}
                    {activeServerInspection.inspectorName}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ minHeight: 38, fontWeight: 700 }}
                    onClick={() => setReviewOpen(false)}
                  >
                    ← Назад към списъка за броене
                  </button>
                </div>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {stats.uncheckedCount > 0 && (
                  <div
                    style={{
                      background: '#fffbeb',
                      border: '1.5px solid #f59e0b',
                      borderRadius: 8,
                      padding: '10px 12px',
                      color: '#92400e',
                      fontSize: 12.5,
                      lineHeight: 1.45,
                    }}
                  >
                    <strong>Внимание - има {stats.uncheckedCount} непроверени машини!</strong>{' '}
                    Прогресът ви се пази автоматично и можете да продължите броенето по всяко време.
                    Ако това е било само пробно броене, натиснете{' '}
                    <strong>„Започни отначало (0/{stats.total})“</strong> горе, за да занулите черновата за утре.
                  </div>
                )}

                <div className="mi-kpi-strip">
                  <div className="mi-kpi-box">
                    <span>По система</span>
                    <strong>{stats.total} поз.</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Проверени</span>
                    <strong>{stats.checkedCount}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Изправни</span>
                    <strong style={{ color: '#16a34a' }}>{stats.matchedCount}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Непроверени</span>
                    <strong style={{ color: stats.uncheckedCount > 0 ? '#d97706' : '#16a34a' }}>
                      {stats.uncheckedCount}
                    </strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Повредени</span>
                    <strong style={{ color: '#d97706' }}>{stats.damagedCount}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>На ремонт</span>
                    <strong style={{ color: '#2563eb' }}>{stats.inRepairCount}</strong>
                  </div>
                  <div className="mi-kpi-box">
                    <span>Липсващи</span>
                    <strong style={{ color: '#dc2626' }}>{stats.missingCount}</strong>
                  </div>
                </div>

                {stats.recountTargets.length > 0 ? (
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#0f294a', marginBottom: 8 }}>
                      Позиции за доброяване / с констатирани забележки ({stats.recountTargets.length} бр.)
                    </div>
                    <div className="mi-cards-list">
                      {stats.recountTargets.slice(0, 40).map((it, idx) => (
                        <div
                          key={`rev-diff-${idx}`}
                          className={`mi-card ${
                            it.machineCondition === 'in_repair'
                              ? 'is-repair'
                              : it.machineCondition === 'damaged'
                                ? 'is-damaged'
                                : 'is-diff'
                          }`}
                        >
                          <div className="mi-card-head">
                            <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start', flex: 1 }}>
                              <span className="mi-code-badge">{it.inventoryCode || '-'}</span>
                              <div style={{ flex: 1 }}>
                                <div className="mi-machine-name">
                                  {cleanMachineDisplayName(it.label, it.inventoryCode)}
                                </div>
                                <div className="mi-machine-meta">
                                  <span>По система: {it.expectedQty ?? 1}</span>
                                  <span>·</span>
                                  <span>
                                    Преброено:{' '}
                                    <strong>
                                      {it.countedQty !== undefined ? it.countedQty : 'непроверена'}
                                    </strong>
                                  </span>
                                  {it.round1Qty !== undefined && (
                                    <span className="badge amber">Кръг 1: {it.round1Qty}</span>
                                  )}
                                  {(it.photos || []).length > 0 && (
                                    <span className="badge blue">{(it.photos || []).length} снимки</span>
                                  )}
                                </div>
                                {it.serviceLocation && (
                                  <div style={{ fontSize: 12, color: '#1e40af', marginTop: 4 }}>
                                    Сервиз / локация: <strong>{it.serviceLocation}</strong>
                                  </div>
                                )}
                                {it.repairVerificationNote && (
                                  <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>
                                    Проверка сервиз: {it.repairVerificationNote}
                                  </div>
                                )}
                                {it.note && (
                                  <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                                    Бележка: {it.note}
                                  </div>
                                )}
                              </div>
                            </div>
                            <span className="badge slate">{machineConditionLabelBg(it)}</span>
                          </div>
                        </div>
                      ))}
                      {stats.recountTargets.length > 40 && (
                        <div style={{ fontSize: 12, color: '#64748b', textAlign: 'center' }}>
                          + още {stats.recountTargets.length - 40} непроверени позиции (върнете се към списъка за броене)
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      background: '#f0fdf4',
                      border: '1px solid #86efac',
                      color: '#166534',
                      borderRadius: 8,
                      padding: '10px 12px',
                      fontWeight: 700,
                      fontSize: 13,
                    }}
                  >
                    ✓ Всички {stats.total} машини на обекта са проверени и съвпадат на 100%!
                  </div>
                )}

                {/* Ясно указание къде се вижда ревизията след финализиране */}
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 12,
                    color: '#334155',
                    lineHeight: 1.45,
                  }}
                >
                  <strong>Къде ще виждате ревизията след приключване:</strong> Веднага след финализиране
                  протоколът се отваря автоматично в таб <strong>„Протоколи и архив“</strong> по-горе, а
                  остава постоянно достъпен и през меню <strong>„Инвентаризации“</strong> и{' '}
                  <strong>„Ревизии на обекти → Регистър ревизии“</strong> (с пълна таблица за всички 95
                  машини, снимки, печат и експорт в Excel/CSV).
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {stats.recountTargets.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      style={{
                        minHeight: 46,
                        background: '#fffbeb',
                        borderColor: '#f59e0b',
                        color: '#92400e',
                        fontWeight: 800,
                      }}
                      disabled={busy}
                      onClick={() => void handleStartRecount()}
                    >
                      Пусни Кръг {(activeServerInspection.recountRound || 1) + 1}: Доброяване само на разминаванията ({stats.recountTargets.length} бр.)
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ minHeight: 46, fontWeight: 800 }}
                    disabled={busy}
                    onClick={() => void handleFinalize()}
                  >
                    ✓ Финализирай и заключи ревизията
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* =====================================================================
          ТАБ 2: ПРОТОКОЛИ И АРХИВ (ПЪЛЕН ПРЕГЛЕД СЛЕД ДОБРОЯВАНЕ И ПРОВЕРКА)
         ===================================================================== */}
      {workspaceTab === 'archive' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {completedInspections.length === 0 ? (
            <div className="panel">
              <div
                className="panel-body"
                style={{
                  textAlign: 'center',
                  padding: '28px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  alignItems: 'center',
                }}
              >
                <div style={{ fontSize: 14.5, fontWeight: 800, color: '#0f294a' }}>
                  Все още няма приключени ревизии на машини за обект „{currentSite?.name || siteId}“
                </div>
                <div style={{ fontSize: 12.5, color: '#64748b', maxWidth: 520 }}>
                  Когато завършите броенето и доброяването в таб <strong>„Броене на терен“</strong> и
                  натиснете „Финализирай“, официалният инвентаризационен протокол ще се появи тук.
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setWorkspaceTab('count')}
                >
                  Към Броене на терен →
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Списък на приключените протоколи за обекта */}
              <div className="panel mi-no-print">
                <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <span className="panel-title">
                    Приключени ревизии за обект „{currentSite?.name || siteId}“ ({completedInspections.length})
                  </span>
                </div>
                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {completedInspections.map((ci) => {
                    const isSelected = activeProtocol?.id === ci.id;
                    const okCnt = ci.items.filter((x) => x.passed).length;
                    const repCnt = ci.items.filter((x) => x.machineCondition === 'in_repair').length;
                    const dmgCnt = ci.items.filter((x) => x.machineCondition === 'damaged').length;
                    const missCnt = ci.items.filter((x) => x.machineCondition === 'missing').length;
                    return (
                      <div
                        key={ci.id}
                        onClick={() => setSelectedProtocolId(ci.id)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 9,
                          border: isSelected ? '2px solid #0b4f8a' : '1px solid #cbd5e1',
                          background: isSelected ? '#f0f7ff' : '#ffffff',
                          cursor: 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ fontFamily: 'monospace', fontSize: 13.5, color: '#0f294a' }}>
                              {ci.code}
                            </strong>
                            <span className={`badge ${ci.findingsCount > 0 ? 'amber' : 'green'}`}>
                              Съответствие: {ci.scorePct}%
                            </span>
                            {ci.recountRound && ci.recountRound > 1 && (
                              <span className="badge blue">Преминала доброяване (Кръг {ci.recountRound})</span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: '#475569' }}>
                            Приключена: <strong>{fmtDateTimeBg(ci.completedAt || ci.createdAt)}</strong> ·
                            Проверил: <strong>{ci.completedBy || ci.inspectorName}</strong>
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                            <span className="badge green">Изправни: {okCnt}</span>
                            {dmgCnt > 0 && <span className="badge amber">Повредени: {dmgCnt}</span>}
                            {repCnt > 0 && <span className="badge blue">На ремонт: {repCnt}</span>}
                            {missCnt > 0 && <span className="badge red">Липсващи: {missCnt}</span>}
                          </div>
                        </div>
                        <div
                          style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setDrawer({ kind: 'inspection', id: ci.id })}
                          >
                            Страничен картон
                          </button>
                          {canManageInspection && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ color: '#991b1b' }}
                              onClick={() =>
                                setConfirmAction({ kind: 'archive_completed', inspection: ci })
                              }
                              title="Архивирай тестова ревизия"
                            >
                              Архивирай
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Детайлен Акуматика Протокол за избраната приключена ревизия */}
              {activeProtocol && (
                <div className="panel">
                  <div className="panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      <span className="panel-title">
                        Инвентаризационен протокол · {activeProtocol.code} · Обект „
                        {activeProtocol.siteName || currentSite?.name || activeProtocol.siteId}“
                      </span>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                        Дата: {fmtDateTimeBg(activeProtocol.completedAt || activeProtocol.createdAt)} ·
                        Инспектор: {activeProtocol.completedBy || activeProtocol.inspectorName} ·
                        Кръгове на броене: {activeProtocol.recountRound || 1}
                      </div>
                    </div>
                    <div className="mi-no-print" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() =>
                          exportRowsToXlsx(
                            `${activeProtocol.code}_ревизия_${currentSite?.name || 'обект'}.xlsx`,
                            'Инвентаризация',
                            buildMachineInventoryExportRows(activeProtocol)
                          )
                        }
                      >
                        Експорт Excel (.xlsx)
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          exportRowsToCsv(
                            `${activeProtocol.code}_ревизия.csv`,
                            buildMachineInventoryExportRows(activeProtocol)
                          )
                        }
                      >
                        Експорт CSV
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => window.print()}
                      >
                        Печат на протокол
                      </button>
                    </div>
                  </div>

                  <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="mi-kpi-strip">
                      <div className="mi-kpi-box">
                        <span>Общо машини</span>
                        <strong>{activeProtocol.items.length}</strong>
                      </div>
                      <div className="mi-kpi-box">
                        <span>Изправни на обекта</span>
                        <strong style={{ color: '#16a34a' }}>
                          {activeProtocol.items.filter((x) => x.passed).length}
                        </strong>
                      </div>
                      <div className="mi-kpi-box">
                        <span>Повредени</span>
                        <strong style={{ color: '#d97706' }}>
                          {activeProtocol.items.filter((x) => x.machineCondition === 'damaged').length}
                        </strong>
                      </div>
                      <div className="mi-kpi-box">
                        <span>На ремонт</span>
                        <strong style={{ color: '#2563eb' }}>
                          {activeProtocol.items.filter((x) => x.machineCondition === 'in_repair').length}
                        </strong>
                      </div>
                      <div className="mi-kpi-box">
                        <span>Липсващи / Разлика</span>
                        <strong style={{ color: '#dc2626' }}>
                          {
                            activeProtocol.items.filter(
                              (x) =>
                                !x.passed &&
                                x.machineCondition !== 'damaged' &&
                                x.machineCondition !== 'in_repair'
                            ).length
                          }
                        </strong>
                      </div>
                      <div className="mi-kpi-box">
                        <span>Съответствие</span>
                        <strong>{activeProtocol.scorePct}%</strong>
                      </div>
                    </div>

                    {/* Филтри вътре в протокола */}
                    <div
                      className="mi-no-print"
                      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
                    >
                      <button
                        type="button"
                        className={`tab-pill ${protocolFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setProtocolFilter('all')}
                      >
                        Всички позиции ({activeProtocol.items.length})
                      </button>
                      <button
                        type="button"
                        className={`tab-pill ${protocolFilter === 'diff' ? 'active' : ''}`}
                        onClick={() => setProtocolFilter('diff')}
                      >
                        Само отклонения, повреди и ремонт (
                        {activeProtocol.items.filter((x) => !x.passed).length})
                      </button>
                      <button
                        type="button"
                        className={`tab-pill ${protocolFilter === 'ok' ? 'active' : ''}`}
                        onClick={() => setProtocolFilter('ok')}
                      >
                        Само изправни ({activeProtocol.items.filter((x) => x.passed).length})
                      </button>
                      <input
                        type="search"
                        className="input"
                        style={{ flex: '1 1 200px', minHeight: 36 }}
                        value={protocolSearch}
                        onChange={(e) => setProtocolSearch(e.target.value)}
                        placeholder="Филтрирай в протокола по код или машина..."
                      />
                    </div>

                    {/* Пълна таблица / списък на позициите от протокола */}
                    <div className="table-wrap">
                      <table className="erp-table">
                        <thead>
                          <tr>
                            <th>Инв. код</th>
                            <th>Машина и категория</th>
                            <th>По система</th>
                            {activeProtocol.items.some((x) => x.round1Qty !== undefined) && (
                              <th>Кръг 1</th>
                            )}
                            <th>Преброено</th>
                            <th>Състояние</th>
                            <th>Сервиз / Бележка / Снимки</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredProtocolItems.map((it, idx) => (
                            <tr key={`${it.inventoryCode || idx}-${idx}`}>
                              <td>
                                <span className="mi-code-badge" style={{ fontSize: 12, padding: '3px 7px' }}>
                                  {it.inventoryCode || '-'}
                                </span>
                              </td>
                              <td>
                                <strong>{cleanMachineDisplayName(it.label, it.inventoryCode)}</strong>
                                <div style={{ fontSize: 11, color: '#64748b' }}>
                                  {shortCategoryLabel(it.machineCategory || '')}
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                {it.expectedQty ?? 1} {it.unit || 'бр.'}
                              </td>
                              {activeProtocol.items.some((x) => x.round1Qty !== undefined) && (
                                <td style={{ whiteSpace: 'nowrap', color: '#64748b' }}>
                                  {it.round1Qty !== undefined ? `${it.round1Qty} бр.` : '-'}
                                </td>
                              )}
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <strong
                                  style={{
                                    color:
                                      it.countedQty === (it.expectedQty ?? 1)
                                        ? '#15803d'
                                        : '#dc2626',
                                  }}
                                >
                                  {it.countedQty !== undefined
                                    ? `${it.countedQty} ${it.unit || 'бр.'}`
                                    : 'непроверена'}
                                </strong>
                              </td>
                              <td>
                                <span
                                  className={`badge ${
                                    it.passed
                                      ? 'green'
                                      : it.machineCondition === 'damaged'
                                        ? 'amber'
                                        : it.machineCondition === 'in_repair'
                                          ? 'blue'
                                          : 'red'
                                  }`}
                                >
                                  {machineConditionLabelBg(it)}
                                </span>
                              </td>
                              <td style={{ fontSize: 12 }}>
                                {it.serviceLocation && (
                                  <div style={{ color: '#1e40af', fontWeight: 700 }}>
                                    Сервиз: {it.serviceLocation}
                                  </div>
                                )}
                                {it.repairVerificationNote && (
                                  <div style={{ color: '#334155' }}>
                                    Проверка: {it.repairVerificationNote}
                                  </div>
                                )}
                                {it.note && <div>{it.note}</div>}
                                {!it.serviceLocation && !it.repairVerificationNote && !it.note && '-'}
                                {(it.photos || []).length > 0 && (
                                  <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                    {(it.photos || []).map((ph) => (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        key={ph.id}
                                        src={ph.url}
                                        alt={ph.name || 'Снимка'}
                                        onClick={() => setLightboxUrl(ph.url)}
                                        style={{
                                          width: 36,
                                          height: 36,
                                          objectFit: 'cover',
                                          borderRadius: 4,
                                          border: '1px solid #cbd5e1',
                                          cursor: 'pointer',
                                        }}
                                      />
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Блок за подписи при печат на официален Акт за инвентаризация */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                        gap: 16,
                        marginTop: 12,
                        paddingTop: 12,
                        borderTop: '1px dashed #cbd5e1',
                        fontSize: 12,
                        color: '#334155',
                      }}
                    >
                      <div>
                        <strong>Инспектор ОКД (Преброил):</strong>
                        <div style={{ marginTop: 18, borderBottom: '1px solid #94a3b8' }} />
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          {activeProtocol.completedBy || activeProtocol.inspectorName}
                        </div>
                      </div>
                      <div>
                        <strong>Технически ръководител обект:</strong>
                        <div style={{ marginTop: 18, borderBottom: '1px solid #94a3b8' }} />
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          {currentSite?.technicalManager || 'Подпис'}
                        </div>
                      </div>
                      <div>
                        <strong>Домакин приобектов склад (МОЛ):</strong>
                        <div style={{ marginTop: 18, borderBottom: '1px solid #94a3b8' }} />
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>Подпис</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* =====================================================================
          ТАБ 3: СПИСЪК МАШИНИ НА ОБЕКТА И ИМПОРТ
         ===================================================================== */}
      {workspaceTab === 'catalog' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {canManageInspection && (
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span className="panel-title">Зареждане и обновяване на списъка с машини</span>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 12.5, color: '#334155', lineHeight: 1.45 }}>
                  Възстановява еталонния списък от <strong>95 машини с инвентарен код</strong> за
                  обект <strong>„Витания“</strong> (без да засяга „Авигея“ или другите обекти) или
                  импортира актуален Excel файл.
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ minHeight: 42 }}
                    disabled={busy || Boolean(activeServerInspection)}
                    onClick={() => void handleLoadVitaniaDefault()}
                  >
                    Презареди еталонните 95 машини за Витания
                  </button>
                  {activeServerInspection && (
                    <span style={{ fontSize: 12, color: '#92400e', alignSelf: 'center' }}>
                      За нов импорт първо приключете или откажете активната чернова.
                    </span>
                  )}
                </div>
                {!activeServerInspection && (
                  <ErpUniversalUploadDropzone
                    compact
                    accept={ACCEPT_ALL_BUSINESS_DOCS}
                    onFileSelected={(f) => void handleUploadExcel(f)}
                    buttonLabel="Качи Excel списък (лист Машини - Ревизия)"
                    subLabel="Автоматично пропуска редове без валиден инвентарен код"
                  />
                )}
              </div>
            </div>
          )}

          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">
                Заведени машини на обект „{currentSite?.name || siteId}“ ({siteMachines.length} поз. ·{' '}
                {siteMachinesTotalQty} бр.)
              </span>
            </div>
            <div className="table-wrap">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>№</th>
                    <th>Инв. код</th>
                    <th>Наименование</th>
                    <th>Категория</th>
                    <th>По система</th>
                    <th>Отговорник</th>
                  </tr>
                </thead>
                <tbody>
                  {siteMachines.map((m, i) => (
                    <tr key={m.id}>
                      <td>{i + 1}</td>
                      <td>
                        <span className="mi-code-badge" style={{ fontSize: 12, padding: '2px 7px' }}>
                          {m.inventoryNo}
                        </span>
                      </td>
                      <td>
                        <strong>{cleanMachineDisplayName(m.name, m.inventoryNo)}</strong>
                      </td>
                      <td>{shortCategoryLabel(m.equipmentCategory || '')}</td>
                      <td>
                        <strong>
                          {m.expectedQty ?? 1} {m.unit || 'бр.'}
                        </strong>
                      </td>
                      <td>{m.responsiblePerson}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Потвърдителен диалог за Нулиране / Отказване на чернова / Архивиране */}
      {confirmAction && (
        <div className="modal-backdrop" onClick={() => setConfirmAction(null)}>
          <div
            className="modal-card"
            style={{ width: 'min(440px, 94vw)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="overlay-head">
              <strong style={{ fontSize: 15, color: '#0f294a' }}>
                {confirmAction.kind === 'reset_draft'
                  ? 'Започване на ревизията отначало (0/95)'
                  : confirmAction.kind === 'cancel_draft'
                    ? 'Отказване на текущата чернова'
                    : `Архивиране на протокол ${confirmAction.inspection.code}`}
              </strong>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmAction(null)}>
                ✕
              </button>
            </div>
            <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.5 }}>
                {confirmAction.kind === 'reset_draft' ? (
                  <>
                    Всички отбелязани тестови бройки (<strong>{stats.checkedCount} проверени</strong>),
                    бележки и снимки в текущата ревизия ще бъдат изчистени и списъкът ще бъде готов за
                    реално броене на обекта от <strong>0 / {stats.total}</strong>.
                  </>
                ) : confirmAction.kind === 'cancel_draft' ? (
                  <>
                    Текущата незавършена чернова (<strong>{activeServerInspection?.code}</strong>) ще
                    бъде отказана и премахната от активния екран, така че утре на обекта да стартирате
                    чисто нова ревизия.
                  </>
                ) : (
                  <>
                    Протокол <strong>{confirmAction.inspection.code}</strong> ще бъде преместен в
                    архива и няма да се показва в активния списък на приключените ревизии.
                  </>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setConfirmAction(null)}
                  disabled={busy}
                >
                  Назад
                </button>
                {confirmAction.kind === 'reset_draft' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ background: '#d97706', borderColor: '#b45309', fontWeight: 800 }}
                    disabled={busy}
                    onClick={() => void handleResetActiveDraft()}
                  >
                    ↺ Да, нулирай до 0 / {stats.total}
                  </button>
                )}
                {confirmAction.kind === 'cancel_draft' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ background: '#dc2626', borderColor: '#b91c1c', fontWeight: 800 }}
                    disabled={busy}
                    onClick={() => void handleCancelActiveDraft()}
                  >
                    ✕ Да, откажи черновата
                  </button>
                )}
                {confirmAction.kind === 'archive_completed' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ background: '#dc2626', borderColor: '#b91c1c', fontWeight: 800 }}
                    disabled={busy}
                    onClick={() => void handleArchiveCompleted(confirmAction.inspection)}
                  >
                    Архивирай протокола
                  </button>
                )}
              </div>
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
