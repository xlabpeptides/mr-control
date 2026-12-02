'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErpCombobox } from './ErpCombobox';
import { ErpIcon } from './ErpIcons';
import { defaultSiteIdForScope } from '@/lib/erp/catalog';
import { useErp } from '@/lib/erp/context';
import {
  buildAvigeaDemoMsProjectSchedule,
  buildScheduleStagesFromMsProject,
  computeScheduleTaskStatusMap,
  computeTodayScrollPosition,
  deleteErpMsProjectSchedule,
  filterScheduleTasks,
  fmtLocalDateBg,
  fmtScheduleDateBg,
  getScheduleGanttPermissions,
  inferLevelCodeFromTaskName,
  loadErpMsProjectSchedules,
  MppParseError,
  MS_PER_DAY,
  parseScheduleFile,
  saveErpMsProjectSchedule,
  startOfUtcDayMs,
  type ErpMsProjectScheduleRecord,
  type GanttZoomScale,
  type ScheduleDependency,
  type ScheduleQuickFilter,
  type ScheduleTask,
} from '@/lib/erp/msProjectParser';
import { ACCEPT_ALL_BUSINESS_DOCS } from '@/lib/erp/universalDocReader';

const ROW_HEIGHT = 36;
const HEADER_HEIGHT = 54;

const BG_MONTHS_LONG = [
  'Януари',
  'Февруари',
  'Март',
  'Април',
  'Май',
  'Юни',
  'Юли',
  'Август',
  'Септември',
  'Октомври',
  'Ноември',
  'Декември',
];
const BG_MONTHS_SHORT = [
  'Яну',
  'Фев',
  'Мар',
  'Апр',
  'Май',
  'Юни',
  'Юли',
  'Авг',
  'Сеп',
  'Окт',
  'Ное',
  'Дек',
];
const BG_WEEKDAYS_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function getIsoWeekNumber(utcMs: number): number {
  const d = new Date(utcMs);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / MS_PER_DAY + 1) / 7);
}

function fmtDurationBg(days: number): string {
  if (days === 0) return '0 дни (КТ)';
  if (days === 1) return '1 ден';
  return `${Math.round(days * 10) / 10} дни`;
}

function minusDaysIso(iso: string | null | undefined, minusDays: number): string {
  if (!iso) {
    return new Date().toISOString().slice(0, 10);
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  const shifted = new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()) -
      minusDays * MS_PER_DAY
  );
  return shifted.toISOString().slice(0, 10);
}

function expectedErpStageId(siteCode: string, wbs: string): string {
  return `STG-${siteCode}-${wbs.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

interface TimelineCell {
  key: string;
  label: string;
  left: number;
  width: number;
  isWeekend?: boolean;
}

export function ErpMsProjectGantt() {
  const {
    state,
    selectedSiteId,
    lockedSiteId,
    actorCtx,
    effectiveUser,
    busy,
    runMutation,
    showToast,
    openPrefilledRequestWorkspace,
  } = useErp();

  const activeSites = useMemo(
    () => state.sites.filter((s) => !s.archived && (!lockedSiteId || s.id === lockedSiteId)),
    [state.sites, lockedSiteId]
  );

  // Референтна системна дата при отваряне (може да се обнови при бутон)
  const [clockTick, setClockTick] = useState(0);
  const nowDate = useMemo(() => {
    void clockTick;
    return new Date();
  }, [clockTick]);
  const todayIso = useMemo(() => {
    const yyyy = nowDate.getFullYear();
    const mm = String(nowDate.getMonth() + 1).padStart(2, '0');
    const dd = String(nowDate.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }, [nowDate]);
  const todayBg = useMemo(() => fmtLocalDateBg(nowDate), [nowDate]);

  const demoAvigeaSchedule = useMemo(
    () => buildAvigeaDemoMsProjectSchedule(nowDate),
    [nowDate]
  );

  const [storedSchedules, setStoredSchedules] = useState<ErpMsProjectScheduleRecord[]>([]);
  const [idbLoaded, setIdbLoaded] = useState(false);

  // Зареждане от IndexedDB при монтиране
  useEffect(() => {
    let active = true;
    void loadErpMsProjectSchedules().then((list) => {
      if (!active) return;
      setStoredSchedules(list);
      setIdbLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Локален избор на обект в модула, синхронизиран с глобалния селектор от синята лента
  const resolvedDefaultSiteId = useMemo(() => {
    if (lockedSiteId) return lockedSiteId;
    if (selectedSiteId && selectedSiteId !== 'all' && selectedSiteId !== 'WH-CS') {
      return selectedSiteId;
    }
    return (
      activeSites.find((s) => s.id === 'SITE-AVIGEA')?.id ||
      defaultSiteIdForScope(selectedSiteId, activeSites)
    );
  }, [lockedSiteId, selectedSiteId, activeSites]);

  const [siteSelection, setSiteSelection] = useState<string>(resolvedDefaultSiteId);
  const [prevTopbarScope, setPrevTopbarScope] = useState<string>(selectedSiteId);
  if (prevTopbarScope !== selectedSiteId) {
    setPrevTopbarScope(selectedSiteId);
    setSiteSelection(resolvedDefaultSiteId);
  }
  const effectiveSiteId = lockedSiteId || siteSelection;
  const effectiveSite = useMemo(
    () => activeSites.find((s) => s.id === effectiveSiteId) || activeSites[0],
    [activeSites, effectiveSiteId]
  );

  const perms = useMemo(
    () =>
      getScheduleGanttPermissions(
        actorCtx,
        effectiveSite?.id || effectiveSiteId,
        lockedSiteId,
        state.settings
      ),
    [actorCtx, effectiveSite, effectiveSiteId, lockedSiteId, state.settings]
  );

  // Обединен списък: качени графици от IndexedDB + вградения „График Авигея (OBJ-003)“
  const allSchedules = useMemo(() => {
    const list = [...storedSchedules];
    if (!list.some((s) => s.id === demoAvigeaSchedule.id)) {
      list.push(demoAvigeaSchedule);
    }
    return list;
  }, [storedSchedules, demoAvigeaSchedule]);

  const siteSchedules = useMemo(
    () => allSchedules.filter((s) => s.siteId === effectiveSiteId),
    [allSchedules, effectiveSiteId]
  );

  const [selectedScheduleId, setSelectedScheduleId] = useState<string>(
    demoAvigeaSchedule.id
  );
  const activeSchedule = useMemo(() => {
    const explicit = siteSchedules.find((s) => s.id === selectedScheduleId);
    if (explicit) return explicit;
    // Предпочитаме последния качен файл за обекта, иначе демо графика
    const uploaded = siteSchedules.find((s) => !s.isDemoSeed);
    return uploaded || siteSchedules[0] || null;
  }, [siteSchedules, selectedScheduleId]);

  // UI контроли на Гант панела
  const [zoom, setZoom] = useState<GanttZoomScale>('weeks');
  const [fitPxPerDay, setFitPxPerDay] = useState<number>(12);
  const [quickFilter, setQuickFilter] = useState<ScheduleQuickFilter>('all');
  const [search, setSearch] = useState<string>('');
  const [showDependencies, setShowDependencies] = useState<boolean>(true);
  const [collapsedUids, setCollapsedUids] = useState<Set<number>>(() => new Set());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [userLeftWidth, setUserLeftWidth] = useState<number | null>(null);
  const leftWidth = userLeftWidth ?? (isFullscreen ? 480 : 350);

  // Интерактивен избор / hover / инспектор картон
  const [selectedUid, setSelectedUid] = useState<number | null>(null);
  const [draftPct, setDraftPct] = useState<string>('0');
  const [draftNote, setDraftNote] = useState<string>('');
  const [hoveredUid, setHoveredUid] = useState<number | null>(null);
  const [hoverCoords, setHoverCoords] = useState<{ x: number; y: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSyncLockRef = useRef<'left' | 'right' | null>(null);
  const resizingRef = useRef(false);

  const scheduleOverrides = useMemo(
    () => state.settings.scheduleTaskProgress || {},
    [state.settings.scheduleTaskProgress]
  );

  // Карта на ефективния прогрес и рисковите флагове
  const statusMap = useMemo(() => {
    if (!activeSchedule) return new Map();
    return computeScheduleTaskStatusMap(
      activeSchedule.tasks,
      activeSchedule.id,
      scheduleOverrides,
      nowDate
    );
  }, [activeSchedule, scheduleOverrides, nowDate]);

  // Броячи за 5-те бързи ТР филтъра + KPI карти
  const quickCounts = useMemo(() => {
    if (!activeSchedule) {
      return {
        all: 0,
        active_week: 0,
        next_14d: 0,
        at_risk: 0,
        critical: 0,
        avgPct: 0,
      };
    }
    const leafTasks = activeSchedule.tasks.filter((t) => !t.isSummary);
    let activeWeek = 0;
    let next14 = 0;
    let atRisk = 0;
    let critical = 0;
    let pctSum = 0;

    for (const t of leafTasks) {
      const st = statusMap.get(t.uniqueId);
      pctSum += st?.effectiveProgressPct ?? 0;
      if (st?.isActiveThisWeek) activeWeek += 1;
      if (st?.isNext14Days) next14 += 1;
      if (st?.isAtRisk) atRisk += 1;
      if (t.isCritical) critical += 1;
    }

    return {
      all: activeSchedule.taskCount,
      active_week: activeWeek,
      next_14d: next14,
      at_risk: atRisk,
      critical,
      avgPct: leafTasks.length > 0 ? Math.round(pctSum / leafTasks.length) : 0,
    };
  }, [activeSchedule, statusMap]);

  // Кръстосана индикация със Заявките (`proc_requests`)
  const requestedTaskUids = useMemo(() => {
    const out = new Set<number>();
    if (!activeSchedule) return out;
    const siteReqs = state.requests.filter(
      (r) => !r.archived && r.siteId === effectiveSiteId
    );
    if (siteReqs.length === 0) return out;
    const siteCode = effectiveSite?.code || activeSchedule.siteCode || 'OBJ';

    for (const t of activeSchedule.tasks) {
      if (t.isSummary) continue;
      const stgId = expectedErpStageId(siteCode, t.wbs);
      const nameSnippet = t.name.toLowerCase().slice(0, 22);
      const matched = siteReqs.some(
        (r) =>
          (r.stageId && r.stageId === stgId) ||
          (r.comment &&
            (r.comment.includes(`WBS ${t.wbs}`) ||
              (nameSnippet.length >= 10 && r.comment.toLowerCase().includes(nameSnippet))))
      );
      if (matched) out.add(t.uniqueId);
    }
    return out;
  }, [activeSchedule, state.requests, effectiveSiteId, effectiveSite]);

  const taskByUid = useMemo(() => {
    const map = new Map<number, ScheduleTask>();
    if (!activeSchedule) return map;
    for (const t of activeSchedule.tasks) map.set(t.uniqueId, t);
    return map;
  }, [activeSchedule]);

  const successorsByUid = useMemo(() => {
    const map = new Map<
      number,
      Array<{ succTask: ScheduleTask; type: ScheduleDependency['type'] }>
    >();
    if (!activeSchedule) return map;
    for (const dep of activeSchedule.dependencies) {
      const succ = taskByUid.get(dep.succUid);
      if (!succ) continue;
      const list = map.get(dep.predUid) ?? [];
      list.push({ succTask: succ, type: dep.type });
      map.set(dep.predUid, list);
    }
    return map;
  }, [activeSchedule, taskByUid]);

  const summaryUids = useMemo(
    () =>
      activeSchedule
        ? activeSchedule.tasks.filter((t) => t.isSummary).map((t) => t.uniqueId)
        : [],
    [activeSchedule]
  );

  // Видими редове спрямо Quick Filter + търсачка + collapsed групи
  const visibleTasks = useMemo(() => {
    if (!activeSchedule) return [];
    return filterScheduleTasks(activeSchedule.tasks, {
      scheduleId: activeSchedule.id,
      quickFilter,
      search,
      overrides: scheduleOverrides,
      collapsedUids,
      nowDate,
    });
  }, [activeSchedule, quickFilter, search, scheduleOverrides, collapsedUids, nowDate]);

  // Хоризонтални граници на времевата ос
  const timelineBounds = useMemo(() => {
    let minMs = Number.POSITIVE_INFINITY;
    let maxMs = Number.NEGATIVE_INFINITY;
    if (activeSchedule) {
      for (const t of activeSchedule.tasks) {
        if (t.start) {
          const ms = startOfUtcDayMs(new Date(t.start).getTime());
          if (Number.isFinite(ms) && ms < minMs) minMs = ms;
        }
        if (t.finish) {
          const ms = startOfUtcDayMs(new Date(t.finish).getTime());
          if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
        }
      }
    }
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
      const base = startOfUtcDayMs(nowDate.getTime());
      minMs = base - 10 * MS_PER_DAY;
      maxMs = base + 60 * MS_PER_DAY;
    }
    const startMs = minMs - 5 * MS_PER_DAY;
    const endMs = Math.max(maxMs + 14 * MS_PER_DAY, startMs + 28 * MS_PER_DAY);
    const totalDays = Math.max(1, Math.ceil((endMs - startMs) / MS_PER_DAY));
    return { startMs, endMs, totalDays };
  }, [activeSchedule, nowDate]);

  const pxPerDay = useMemo(() => {
    if (zoom === 'days') return 36;
    if (zoom === 'weeks') return 15;
    if (zoom === 'months') return 5;
    if (zoom === 'quarters') return 2;
    return fitPxPerDay;
  }, [zoom, fitPxPerDay]);

  const timelineWidth = useMemo(
    () => Math.max(680, Math.ceil(timelineBounds.totalDays * pxPerDay)),
    [timelineBounds.totalDays, pxPerDay]
  );

  // Изчисление на позицията „ДНЕС“ + автоматичното центриране на ~27% отляво
  const todayScrollCalc = useMemo(() => {
    const vw = rightScrollRef.current?.clientWidth || 780;
    return computeTodayScrollPosition({
      timelineStartMs: timelineBounds.startMs,
      timelineEndMs: timelineBounds.endMs,
      pxPerDay,
      viewportWidth: vw,
      tasks: activeSchedule?.tasks || [],
      statusMap,
      nowDate,
    });
  }, [timelineBounds, pxPerDay, activeSchedule, statusMap, nowDate]);

  const applyTodayAutoFocus = useCallback(
    (smooth = false) => {
      const r = rightScrollRef.current;
      if (!r || !activeSchedule) return;
      const pos = computeTodayScrollPosition({
        timelineStartMs: timelineBounds.startMs,
        timelineEndMs: timelineBounds.endMs,
        pxPerDay,
        viewportWidth: r.clientWidth || 780,
        tasks: activeSchedule.tasks,
        statusMap,
        nowDate,
      });
      if (smooth && typeof r.scrollTo === 'function') {
        r.scrollTo({ left: pos.scrollLeft, behavior: 'smooth' });
      } else {
        r.scrollLeft = pos.scrollLeft;
      }
      return pos;
    },
    [activeSchedule, timelineBounds, pxPerDay, statusMap, nowDate]
  );

  // Автоматично скролване към „ДНЕС“ при отваряне и при смяна на график или мащаб
  useEffect(() => {
    if (!activeSchedule) return;
    if (zoom === 'fit') return;
    const raf = window.requestAnimationFrame(() => {
      applyTodayAutoFocus(false);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeSchedule, zoom, applyTodayAutoFocus]);

  // Escape за затваряне на чекмеджето или излизане от цял екран + заключване на body скрола
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedUid !== null) {
          setSelectedUid(null);
        } else if (isFullscreen) {
          setIsFullscreen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedUid, isFullscreen]);

  useEffect(() => {
    if (!isFullscreen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isFullscreen]);

  const applyFitToView = useCallback(() => {
    const rightEl = rightScrollRef.current;
    const avail = rightEl ? Math.max(380, rightEl.clientWidth - 28) : 780;
    const computed = Math.max(0.7, Math.min(44, avail / timelineBounds.totalDays));
    setFitPxPerDay(computed);
    setZoom('fit');
    if (rightEl) rightEl.scrollLeft = 0;
  }, [timelineBounds.totalDays]);

  const effectiveGranularity: 'days' | 'weeks' | 'months' | 'quarters' = useMemo(() => {
    if (zoom !== 'fit') return zoom;
    if (pxPerDay >= 24) return 'days';
    if (pxPerDay >= 8) return 'weeks';
    if (pxPerDay >= 2.6) return 'months';
    return 'quarters';
  }, [zoom, pxPerDay]);

  // Двуредова времева скала + уикенди
  const timelineGrid = useMemo(() => {
    const { startMs, endMs, totalDays } = timelineBounds;
    const topCells: TimelineCell[] = [];
    const bottomCells: TimelineCell[] = [];
    const weekendStrips: Array<{ key: string; left: number; width: number }> = [];

    const xOf = (ms: number) => ((ms - startMs) / MS_PER_DAY) * pxPerDay;

    if (effectiveGranularity === 'days' || effectiveGranularity === 'weeks') {
      for (let d = 0; d < totalDays; d++) {
        const dayMs = startMs + d * MS_PER_DAY;
        const dow = new Date(dayMs).getUTCDay();
        if (dow === 0 || dow === 6) {
          weekendStrips.push({
            key: `wknd-${d}`,
            left: d * pxPerDay,
            width: pxPerDay,
          });
        }
      }
    }

    if (effectiveGranularity === 'days') {
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        const nextMonthMs = Math.min(endMs, Date.UTC(y, m + 1, 1));
        const left = xOf(cur.getTime());
        topCells.push({
          key: `top-dm-${y}-${m}`,
          label: `${BG_MONTHS_LONG[m]} ${y}`,
          left,
          width: xOf(nextMonthMs) - left,
        });
        cur = new Date(nextMonthMs);
      }
      for (let d = 0; d < totalDays; d++) {
        const dayMs = startMs + d * MS_PER_DAY;
        const dt = new Date(dayMs);
        const dow = dt.getUTCDay();
        bottomCells.push({
          key: `bot-d-${d}`,
          label: `${dt.getUTCDate()} ${BG_WEEKDAYS_SHORT[dow]}`,
          left: d * pxPerDay,
          width: pxPerDay,
          isWeekend: dow === 0 || dow === 6,
        });
      }
    } else if (effectiveGranularity === 'weeks') {
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        const nextMonthMs = Math.min(endMs, Date.UTC(y, m + 1, 1));
        const left = xOf(cur.getTime());
        topCells.push({
          key: `top-wm-${y}-${m}`,
          label: `${BG_MONTHS_LONG[m]} ${y}`,
          left,
          width: xOf(nextMonthMs) - left,
        });
        cur = new Date(nextMonthMs);
      }
      const startDow = new Date(startMs).getUTCDay();
      const offsetToMon = startDow === 0 ? -6 : 1 - startDow;
      let wkStart = startMs + offsetToMon * MS_PER_DAY;
      while (wkStart < endMs) {
        const wkEnd = wkStart + 7 * MS_PER_DAY;
        const clippedStart = Math.max(startMs, wkStart);
        const clippedEnd = Math.min(endMs, wkEnd);
        if (clippedEnd > clippedStart) {
          const dt = new Date(wkStart);
          const dd = String(dt.getUTCDate()).padStart(2, '0');
          const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
          bottomCells.push({
            key: `bot-w-${wkStart}`,
            label: `С${getIsoWeekNumber(wkStart)} · ${dd}.${mm}`,
            left: xOf(clippedStart),
            width: xOf(clippedEnd) - xOf(clippedStart),
          });
        }
        wkStart = wkEnd;
      }
    } else if (effectiveGranularity === 'months') {
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const nextYearMs = Math.min(endMs, Date.UTC(y + 1, 0, 1));
        const left = xOf(cur.getTime());
        topCells.push({
          key: `top-my-${y}`,
          label: String(y),
          left,
          width: xOf(nextYearMs) - left,
        });
        cur = new Date(nextYearMs);
      }
      cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        const nextMonthMs = Math.min(endMs, Date.UTC(y, m + 1, 1));
        const left = xOf(cur.getTime());
        bottomCells.push({
          key: `bot-m-${y}-${m}`,
          label: BG_MONTHS_SHORT[m],
          left,
          width: xOf(nextMonthMs) - left,
        });
        cur = new Date(nextMonthMs);
      }
    } else {
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const nextYearMs = Math.min(endMs, Date.UTC(y + 1, 0, 1));
        const left = xOf(cur.getTime());
        topCells.push({
          key: `top-qy-${y}`,
          label: String(y),
          left,
          width: xOf(nextYearMs) - left,
        });
        cur = new Date(nextYearMs);
      }
      cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const q = Math.floor(cur.getUTCMonth() / 3);
        const nextQMs = Math.min(endMs, Date.UTC(y, (q + 1) * 3, 1));
        const left = xOf(cur.getTime());
        bottomCells.push({
          key: `bot-q-${y}-${q}`,
          label: `Трим. ${q + 1}`,
          left,
          width: xOf(nextQMs) - left,
        });
        cur = new Date(nextQMs);
      }
    }

    return { topCells, bottomCells, weekendStrips };
  }, [timelineBounds, pxPerDay, effectiveGranularity]);

  // Геометрия на видимите ленти (за SVG стрелки и hover)
  const barGeometry = useMemo(() => {
    const map = new Map<
      number,
      {
        rowIndex: number;
        left: number;
        right: number;
        width: number;
        centerY: number;
        task: ScheduleTask;
      }
    >();
    const { startMs } = timelineBounds;
    visibleTasks.forEach((task, idx) => {
      const sIso = task.start || task.finish;
      const fIso = task.finish || task.start;
      if (!sIso || !fIso) return;
      const sMs = startOfUtcDayMs(new Date(sIso).getTime());
      const fMs = startOfUtcDayMs(new Date(fIso).getTime());
      if (!Number.isFinite(sMs) || !Number.isFinite(fMs)) return;

      const left = ((sMs - startMs) / MS_PER_DAY) * pxPerDay;
      const spanDays = task.isMilestone ? 0 : Math.max(1, (fMs - sMs) / MS_PER_DAY + 1);
      const width = task.isMilestone ? 12 : Math.max(8, spanDays * pxPerDay);
      const right = task.isMilestone ? left + 6 : left + width;
      const centerY = idx * ROW_HEIGHT + ROW_HEIGHT / 2;
      map.set(task.uniqueId, { rowIndex: idx, left, right, width, centerY, task });
    });
    return map;
  }, [visibleTasks, timelineBounds, pxPerDay]);

  // Hover dependency neighborhood
  const hoveredRelatedUids = useMemo(() => {
    if (hoveredUid === null || !activeSchedule) return null;
    const set = new Set<number>([hoveredUid]);
    const t = taskByUid.get(hoveredUid);
    t?.predecessors.forEach((p) => set.add(p.predUid));
    successorsByUid.get(hoveredUid)?.forEach((s) => set.add(s.succTask.uniqueId));
    return set;
  }, [hoveredUid, activeSchedule, taskByUid, successorsByUid]);

  // SVG зависимости
  const dependencyPaths = useMemo(() => {
    if (!showDependencies || !activeSchedule) return [];
    const lines: Array<{
      key: string;
      predUid: number;
      succUid: number;
      points: string;
      isCritical: boolean;
      highlighted: boolean;
    }> = [];

    for (const dep of activeSchedule.dependencies) {
      const pred = barGeometry.get(dep.predUid);
      const succ = barGeometry.get(dep.succUid);
      if (!pred || !succ) continue;

      const startX =
        dep.type === 'SS' || dep.type === 'SF' ? pred.left : pred.right;
      const endX =
        dep.type === 'FF' || dep.type === 'SF' ? succ.right : succ.left;
      const y1 = pred.centerY;
      const y2 = succ.centerY;
      const stub = 10;

      const pts: Array<[number, number]> = [[startX, y1]];
      if (dep.type === 'FS') {
        const outX = startX + stub;
        if (endX - stub >= outX) {
          pts.push([outX, y1], [outX, y2], [endX, y2]);
        } else {
          const midY = y2 > y1 ? y1 + ROW_HEIGHT / 2 : y1 - ROW_HEIGHT / 2;
          const entryX = endX - stub;
          pts.push([outX, y1], [outX, midY], [entryX, midY], [entryX, y2], [endX, y2]);
        }
      } else if (dep.type === 'SS') {
        const laneX = Math.min(startX, endX) - stub;
        pts.push([laneX, y1], [laneX, y2], [endX, y2]);
      } else if (dep.type === 'FF') {
        const laneX = Math.max(startX, endX) + stub;
        pts.push([laneX, y1], [laneX, y2], [endX, y2]);
      } else {
        const outX = startX - stub;
        const entryX = endX + stub;
        const midY = y2 > y1 ? y1 + ROW_HEIGHT / 2 : y1 - ROW_HEIGHT / 2;
        pts.push([outX, y1], [outX, midY], [entryX, midY], [entryX, y2], [endX, y2]);
      }

      const isCrit = pred.task.isCritical && succ.task.isCritical;
      const highlighted =
        hoveredUid !== null &&
        (dep.predUid === hoveredUid || dep.succUid === hoveredUid);

      lines.push({
        key: `dep-${dep.predUid}-${dep.succUid}-${dep.type}`,
        predUid: dep.predUid,
        succUid: dep.succUid,
        points: pts.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(' '),
        isCritical: isCrit,
        highlighted,
      });
    }
    return lines;
  }, [showDependencies, activeSchedule, barGeometry, hoveredUid]);

  // Вертикална синхронизация на скрола между лявата WBS таблица и дясната Гант диаграма
  const handleLeftScroll = useCallback(() => {
    if (scrollSyncLockRef.current === 'right') {
      scrollSyncLockRef.current = null;
      return;
    }
    const l = leftScrollRef.current;
    const r = rightScrollRef.current;
    if (l && r && Math.abs(r.scrollTop - l.scrollTop) > 0.5) {
      scrollSyncLockRef.current = 'left';
      r.scrollTop = l.scrollTop;
    }
  }, []);

  const handleRightScroll = useCallback(() => {
    if (scrollSyncLockRef.current === 'left') {
      scrollSyncLockRef.current = null;
      return;
    }
    const l = leftScrollRef.current;
    const r = rightScrollRef.current;
    if (l && r && Math.abs(l.scrollTop - r.scrollTop) > 0.5) {
      scrollSyncLockRef.current = 'right';
      l.scrollTop = r.scrollTop;
    }
  }, []);

  // Влачене на разделителя (Draggable Splitter)
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const onMove = (ev: MouseEvent) => {
      if (!resizingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const maxW = Math.min(720, Math.max(340, rect.width * 0.68));
      const nextW = Math.min(maxW, Math.max(240, ev.clientX - rect.left));
      setUserLeftWidth(Math.round(nextW));
    };
    const onUp = () => {
      resizingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const toggleGroup = (uid: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setCollapsedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  // Избор на задача -> отваря десния Task Inspector Drawer с инициализиран draft без useEffect setState
  const handleSelectTask = useCallback(
    (task: ScheduleTask) => {
      const st = statusMap.get(task.uniqueId);
      setSelectedUid(task.uniqueId);
      setDraftPct(String(st?.effectiveProgressPct ?? task.percentComplete ?? 0));
      setDraftNote(st?.override?.note || '');
    },
    [statusMap]
  );

  // Фокус върху свързана задача (Предшественик / Наследник) от картона
  const focusTaskByUid = useCallback(
    (uid: number) => {
      const target = taskByUid.get(uid);
      if (!target) return;
      // Разгъваме родителските групи и чистим филтъра, ако задачата не е видима
      setCollapsedUids((prev) => {
        const next = new Set(prev);
        let p = target.parentUid;
        let guard = 0;
        while (p !== null && guard < 30) {
          next.delete(p);
          p = taskByUid.get(p)?.parentUid ?? null;
          guard++;
        }
        return next;
      });
      if (!visibleTasks.some((t) => t.uniqueId === uid)) {
        setQuickFilter('all');
        setSearch('');
      }
      handleSelectTask(target);

      window.requestAnimationFrame(() => {
        const listAfter = filterScheduleTasks(activeSchedule?.tasks || [], {
          scheduleId: activeSchedule?.id,
          quickFilter: 'all',
          search: '',
          overrides: scheduleOverrides,
          nowDate,
        });
        const rowIdx = listAfter.findIndex((x) => x.uniqueId === uid);
        const l = leftScrollRef.current;
        const r = rightScrollRef.current;
        if (l && r && rowIdx >= 0) {
          const targetTop = Math.max(0, rowIdx * ROW_HEIGHT - l.clientHeight / 2 + ROW_HEIGHT);
          l.scrollTo({ top: targetTop, behavior: 'smooth' });
          const sIso = target.start || target.finish;
          let targetLeft = r.scrollLeft;
          if (sIso) {
            const sMs = startOfUtcDayMs(new Date(sIso).getTime());
            if (Number.isFinite(sMs)) {
              const x = ((sMs - timelineBounds.startMs) / MS_PER_DAY) * pxPerDay;
              targetLeft = Math.max(0, x - r.clientWidth * 0.25);
            }
          }
          r.scrollTo({ top: targetTop, left: targetLeft, behavior: 'smooth' });
        }
      });
    },
    [
      taskByUid,
      visibleTasks,
      handleSelectTask,
      activeSchedule,
      scheduleOverrides,
      nowDate,
      timelineBounds.startMs,
      pxPerDay,
    ]
  );

  // Бутон „Отиди на днес“
  const handleGoToToday = () => {
    const res = applyTodayAutoFocus(true);
    if (res && !res.inRange) {
      showToast(
        `Днешната дата (${todayBg}) е извън периода на „${activeSchedule?.projectName || 'графика'}“. Фокусирано към първата активна задача.`,
        'warn'
      );
    } else {
      showToast(`Центрирано на текущата дата: ${todayBg}`, 'ok');
    }
  };

  // Качване на .mpp / .xml файл
  const handleFileUpload = async (file: File | null | undefined) => {
    if (!file) return;
    if (!perms.canUploadOrDelete) {
      showToast('Вашата роля няма права да качва графици.', 'err');
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      const parsed = await parseScheduleFile(file);
      const record: ErpMsProjectScheduleRecord = {
        ...parsed,
        id: `SCH-MPP-${Date.now().toString(36).toUpperCase()}`,
        siteId: effectiveSite?.id || effectiveSiteId,
        siteCode: effectiveSite?.code || 'OBJ',
        siteName: effectiveSite?.name || 'Строителен обект',
        fileName: file.name,
        uploadedAt: new Date().toISOString(),
        uploadedBy: effectiveUser?.name || actorCtx.actorName || 'Потребител',
        notes: `Качен от ${effectiveUser?.name || actorCtx.actorName}`,
        isDemoSeed: false,
      };
      await saveErpMsProjectSchedule(record);
      setStoredSchedules((prev) => [record, ...prev.filter((x) => x.id !== record.id)]);
      setSelectedScheduleId(record.id);

      // Автоматична синхронизация към 14-дневния радар на обекта
      const stageRows = buildScheduleStagesFromMsProject(
        record,
        scheduleOverrides,
        nowDate
      );
      if (stageRows.length > 0) {
        await runMutation(
          (eng, ctx) =>
            eng.importLinearSchedule(ctx, {
              siteId: record.siteId,
              stages: stageRows,
              sourceFileName: file.name,
              controlDateIso: todayIso,
            }),
          `Графикът „${record.projectName}“ (${record.taskCount} задачи) е качен в IndexedDB и синхронизиран с 14-дневния радар.`
        );
      } else {
        showToast(`Графикът „${record.projectName}“ е качен (${record.taskCount} задачи).`, 'ok');
      }
    } catch (err) {
      const msg =
        err instanceof MppParseError
          ? err.message
          : 'Файлът не можа да бъде разчетен — проверете дали е валиден MS Project (.mpp / .xml) без парола.';
      setUploadError(msg);
      showToast(msg, 'err');
    } finally {
      setUploading(false);
    }
  };

  // Изтриване на качен график
  const handleDeleteActiveSchedule = async () => {
    if (!activeSchedule || activeSchedule.isDemoSeed || !perms.canUploadOrDelete) return;
    await deleteErpMsProjectSchedule(activeSchedule.id);
    setStoredSchedules((prev) => prev.filter((s) => s.id !== activeSchedule.id));
    setSelectedUid(null);
    showToast(`Премахнат е график „${activeSchedule.projectName}“.`, 'ok');
  };

  // Синхронизиране на текущия график с 14-дневния радар & баджа [N]
  const handleSyncToRadar = async () => {
    if (!activeSchedule || !perms.canUploadOrDelete) return;
    const stageRows = buildScheduleStagesFromMsProject(
      activeSchedule,
      scheduleOverrides,
      nowDate
    );
    if (stageRows.length === 0) {
      showToast('Няма задачи за синхронизация.', 'warn');
      return;
    }
    await runMutation(
      (eng, ctx) =>
        eng.importLinearSchedule(ctx, {
          siteId: effectiveSiteId,
          stages: stageRows,
          sourceFileName: activeSchedule.fileName,
          controlDateIso: todayIso,
        }),
      `Синхронизирани ${stageRows.length} етапа към 14-дневния радар на ПТО и баджа в менюто.`
    );
  };

  // Експорт в Excel (.xlsx) чрез динамичен import
  const handleExportExcel = async () => {
    if (!activeSchedule) return;
    try {
      const XLSX = await import('xlsx');
      const rows = activeSchedule.tasks.map((t) => {
        const st = statusMap.get(t.uniqueId);
        return {
          '№': t.taskNumber,
          WBS: t.wbs,
          'Наименование на дейност': `${'  '.repeat(t.outlineLevel)}${t.name}`,
          Вид: t.isSummary ? 'Етап / Група' : t.isMilestone ? 'Контролна точка' : 'Дейност',
          'Продължителност (дни)': t.durationDays,
          Начало: fmtScheduleDateBg(t.start),
          Край: fmtScheduleDateBg(t.finish),
          'Изпълнение (%)': st?.effectiveProgressPct ?? t.percentComplete ?? 0,
          Риск: st?.isAtRisk ? 'В РИСК / ПРОСРОЧЕНА' : st?.isCompleted ? 'Завършена' : 'В график',
          'Критичен път': t.isCritical ? 'Да' : 'Не',
          Предшественици: t.predecessors.map((p) => `${p.predTaskNumber}${p.type}`).join(', ') || '—',
          'Заявено в ERP': requestedTaskUids.has(t.uniqueId) ? 'Да' : 'Не',
          'Полева бележка': st?.override?.note || '',
        };
      });
      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = [
        { wch: 5 },
        { wch: 9 },
        { wch: 46 },
        { wch: 16 },
        { wch: 12 },
        { wch: 12 },
        { wch: 12 },
        { wch: 12 },
        { wch: 20 },
        { wch: 13 },
        { wch: 18 },
        { wch: 12 },
        { wch: 30 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Линеен график');
      const safeName = (activeSchedule.projectName || 'lineen_grafik').replace(/[^a-zA-Zа-яА-Я0-9_-]+/g, '_');
      XLSX.writeFile(wb, `${safeName}.xlsx`);
      showToast('Експортиран е Excel файл (.xlsx).', 'ok');
    } catch {
      showToast('Неуспешен Excel експорт.', 'err');
    }
  };

  // Печат / PDF експорт
  const handlePrintPdf = () => {
    if (!activeSchedule || typeof window === 'undefined') return;
    const win = window.open('', '_blank', 'width=1180,height=820');
    if (!win) {
      window.print();
      return;
    }
    const rowsHtml = visibleTasks
      .map((t) => {
        const st = statusMap.get(t.uniqueId);
        const pct = st?.effectiveProgressPct ?? 0;
        const badge = t.isSummary
          ? 'Група'
          : st?.isAtRisk
            ? '<strong style="color:#dc2626">В РИСК</strong>'
            : t.isCritical
              ? '<strong style="color:#dc2626">Критичен</strong>'
              : pct >= 100
                ? '<strong style="color:#16a34a">100%</strong>'
                : 'Планирана';
        return `<tr style="${t.isSummary ? 'background:#f1f5f9;font-weight:700;' : t.isCritical ? 'background:#fef2f2;' : ''}">
          <td>${t.wbs}</td>
          <td style="padding-left:${8 + t.outlineLevel * 14}px">${t.name}</td>
          <td>${fmtScheduleDateBg(t.start)}</td>
          <td>${fmtScheduleDateBg(t.finish)}</td>
          <td>${t.durationDays} д.</td>
          <td>${pct}%</td>
          <td>${badge}</td>
        </tr>`;
      })
      .join('');
    win.document.write(`<!doctype html><html lang="bg"><head><meta charset="utf-8" />
      <title>${activeSchedule.projectName} · АРТЕКС ERP</title>
      <style>
        body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-feature-settings:"locl" 0;color:#0f172a;margin:24px;font-size:12px}
        h1{margin:0 0 4px;font-size:18px;color:#0f2942}
        .meta{color:#475569;margin-bottom:14px}
        table{width:100%;border-collapse:collapse}
        th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}
        th{background:#0f2942;color:#fff;font-size:11px;text-transform:uppercase}
        @media print{body{margin:10px}}
      </style></head><body>
      <h1>${activeSchedule.projectName}</h1>
      <div class="meta">Обект: <strong>${effectiveSite?.code || activeSchedule.siteCode} · ${effectiveSite?.name || activeSchedule.siteName}</strong> · Дата на печат: <strong>${todayBg}</strong> · Общо дейности: ${visibleTasks.length}</div>
      <table><thead><tr><th>WBS</th><th>Дейност / Етап</th><th>Начало</th><th>Край</th><th>Дни</th><th>Прогрес</th><th>Статус</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <script>setTimeout(()=>window.print(),250);</script></body></html>`);
    win.document.close();
  };

  // Запис на полеви отчет (%) в ERP стейта + одит журнал
  const selectedTask = selectedUid !== null ? taskByUid.get(selectedUid) || null : null;
  const selectedStatus = selectedTask ? statusMap.get(selectedTask.uniqueId) : undefined;

  const handleSaveFieldProgress = async () => {
    if (!activeSchedule || !selectedTask || !perms.canReportProgress) return;
    const numericPct = Math.min(100, Math.max(0, Math.round(Number(draftPct || 0))));
    const stageId = expectedErpStageId(
      effectiveSite?.code || activeSchedule.siteCode,
      selectedTask.wbs
    );
    await runMutation(
      (eng, ctx) =>
        eng.recordScheduleTaskProgress(ctx, {
          scheduleId: activeSchedule.id,
          siteId: effectiveSiteId,
          taskUid: selectedTask.uniqueId,
          taskWbs: selectedTask.wbs,
          taskName: selectedTask.name,
          percentComplete: numericPct,
          note: draftNote.trim(),
          plannedEndIso: (selectedTask.finish || selectedTask.start || todayIso).slice(0, 10),
          stageId,
        }),
      `Отчетени ${numericPct}% по WBS ${selectedTask.wbs} (записано в одит журнала).`
    );
  };

  // Директен CTA „+ Заяви материали за този етап“
  const handleCreateMaterialRequestFromTask = (task: ScheduleTask) => {
    if (!perms.canCreateRequest || !activeSchedule) return;
    const siteCode = effectiveSite?.code || activeSchedule.siteCode;
    const stageId = expectedErpStageId(siteCode, task.wbs);
    const levelCode = inferLevelCodeFromTaskName(task.name);
    const neededDate = minusDaysIso(task.start || task.finish, 3);
    const note = `Заявка по Линеен график WBS ${task.wbs}: ${task.name}`;
    setIsFullscreen(false);
    openPrefilledRequestWorkspace({
      siteId: effectiveSiteId,
      levelCode,
      stageId,
      neededDate,
      note,
    });
  };

  const hoveredTask = hoveredUid !== null ? taskByUid.get(hoveredUid) || null : null;
  const hoveredStatus = hoveredTask ? statusMap.get(hoveredTask.uniqueId) : undefined;
  const canvasHeight = Math.max(360, visibleTasks.length * ROW_HEIGHT);

  return (
    <div className={isFullscreen ? 'erp-gantt-fullscreen' : 'erp-gantt-root'}>
      {/* 1) Топ KPI ред — стандартни .kpi-grid / .kpi-card */}
      {!isFullscreen && (
        <div className="kpi-grid erp-gantt-kpi-5">
          <div
            className={`kpi-card clickable ${quickFilter === 'all' ? 'active' : ''}`}
            onClick={() => setQuickFilter('all')}
          >
            <div className="kpi-top">
              <span>Общо задачи</span>
              <span className="badge blue">MS Project</span>
            </div>
            <div className="kpi-val">{quickCounts.all}</div>
          </div>
          <div
            className={`kpi-card clickable ${quickFilter === 'critical' ? 'active' : ''}`}
            onClick={() => setQuickFilter('critical')}
          >
            <div className="kpi-top">
              <span>Критичен път</span>
              <span className="badge red">Крит.</span>
            </div>
            <div className="kpi-val" style={{ color: '#dc2626' }}>
              {quickCounts.critical}
            </div>
          </div>
          <div
            className={`kpi-card clickable ${quickFilter === 'active_week' ? 'active' : ''}`}
            onClick={() => setQuickFilter('active_week')}
          >
            <div className="kpi-top">
              <span>Активни тази седмица</span>
              <span className="badge blue">Терен</span>
            </div>
            <div className="kpi-val" style={{ color: '#2563eb' }}>
              {quickCounts.active_week}
            </div>
          </div>
          <div
            className={`kpi-card clickable ${quickFilter === 'at_risk' ? 'active' : ''}`}
            onClick={() => setQuickFilter('at_risk')}
          >
            <div className="kpi-top">
              <span>В риск / Просрочени</span>
              <span className={`badge ${quickCounts.at_risk > 0 ? 'red' : 'green'}`}>
                {quickCounts.at_risk > 0 ? 'Внимание' : 'ОК'}
              </span>
            </div>
            <div
              className="kpi-val"
              style={{ color: quickCounts.at_risk > 0 ? '#dc2626' : '#16a34a' }}
            >
              {quickCounts.at_risk}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top">
              <span>Средно изпълнение</span>
              <span className="badge green">Прогрес</span>
            </div>
            <div className="kpi-val" style={{ color: '#16a34a' }}>
              {quickCounts.avgPct}%
            </div>
          </div>
        </div>
      )}

      {/* 2) Главен ERP панел за Гант графика */}
      <div className="panel erp-gantt-panel" style={isFullscreen ? { flex: 1, display: 'flex', flexDirection: 'column', borderRadius: 0, border: 0 } : undefined}>
        {/* Компактен .panel-head (padding: 10px 16px) */}
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>
            <ErpIcon name="cal" size={16} />
            <span className="panel-title">
              {activeSchedule
                ? activeSchedule.projectName
                : 'Линеен график (MS Project .mpp / .xml)'}
            </span>
            {activeSchedule && (
              <span className="badge blue">
                {effectiveSite?.code || activeSchedule.siteCode} · {activeSchedule.format.toUpperCase()}
              </span>
            )}
            {activeSchedule && !todayScrollCalc.inRange && (
              <span className="badge amber" title={`Днешната дата ${todayBg} е извън периода на графика`}>
                Извън днешния период · Фокус към активна задача
              </span>
            )}
          </div>

          <div className="toolbar">
            {/* Скрит/стилизиран upload за .mpp / .xml със задължителния ACCEPT_ALL_BUSINESS_DOCS */}
            {perms.canUploadOrDelete && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={`${ACCEPT_ALL_BUSINESS_DOCS},.mpp,.xml`}
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    void handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || uploading}
                  onClick={() => fileInputRef.current?.click()}
                  title="Качи MS Project файл (.mpp или .xml)"
                >
                  <ErpIcon name="upload" size={13} />
                  {uploading ? 'Разчитане...' : 'Качи .mpp / .xml'}
                </button>
                {activeSchedule && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={handleSyncToRadar}
                    title="Синхронизирай задачите и закъсненията с 14-дневния радар и баджа в менюто"
                  >
                    Синхр. 14д Радар
                  </button>
                )}
                {activeSchedule && !activeSchedule.isDemoSeed && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ color: '#dc2626', borderColor: '#fecaca' }}
                    onClick={handleDeleteActiveSchedule}
                    title="Премахни качения график от локалната база (IndexedDB)"
                  >
                    Изтрий
                  </button>
                )}
              </>
            )}

            {perms.canExport && activeSchedule && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleExportExcel}
                  title="Експорт в Excel (.xlsx)"
                >
                  Excel
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handlePrintPdf}
                  title="Печат / PDF експорт"
                >
                  PDF / Печат
                </button>
              </>
            )}

            {isFullscreen ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setIsFullscreen(false)}
                title="Изход от цял екран (Esc)"
              >
                <ErpIcon name="close" size={13} />
                Изход от цял екран
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setIsFullscreen(true)}
                title="Разгъни графика на цял екран"
              >
                ⛶ Цял екран
              </button>
            )}
          </div>
        </div>

        {/* Едноредова #f8fafc филтърна лента (височина на контролите 32–34px, само ErpCombobox) */}
        <div className="erp-filter-strip erp-gantt-filter-bar">
          <div style={{ width: 225, flexShrink: 0 }}>
            <ErpCombobox
              searchable
              popoverMinWidth={300}
              value={effectiveSiteId}
              disabled={Boolean(lockedSiteId)}
              onChange={(e) => {
                setSiteSelection(e.target.value);
                setSelectedUid(null);
              }}
              aria-label="Избор на строителен обект за линейния график"
            >
              {activeSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </ErpCombobox>
          </div>

          {siteSchedules.length > 0 && (
            <div style={{ width: 235, flexShrink: 0 }}>
              <ErpCombobox
                searchable
                popoverMinWidth={320}
                value={activeSchedule?.id || ''}
                onChange={(e) => {
                  setSelectedScheduleId(e.target.value);
                  setSelectedUid(null);
                }}
                aria-label="Избор на качен MS Project график"
              >
                {siteSchedules.map((sch) => (
                  <option key={sch.id} value={sch.id}>
                    {sch.projectName} ({sch.format.toUpperCase()})
                  </option>
                ))}
              </ErpCombobox>
            </div>
          )}

          <div className="erp-gantt-search-wrap">
            <ErpIcon name="search" size={13} />
            <input
              type="text"
              className="input"
              placeholder="Търси WBS, етап, дейност..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {/* Мащаби: Дни | Седмици | Месеци | Тримесечия | Помести целия */}
          <div className="erp-gantt-scale-group" role="group" aria-label="Мащаб на времевата ос">
            {(
              [
                ['days', 'Дни'],
                ['weeks', 'Седмици'],
                ['months', 'Месеци'],
                ['quarters', 'Тримесечия'],
              ] as Array<[GanttZoomScale, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`erp-gantt-scale-btn ${zoom === key ? 'active' : ''}`}
                onClick={() => setZoom(key)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`erp-gantt-scale-btn ${zoom === 'fit' ? 'active' : ''}`}
              onClick={applyFitToView}
            >
              Помести целия
            </button>
          </div>

          <button
            type="button"
            className="btn btn-sm erp-gantt-today-btn"
            onClick={handleGoToToday}
            title={`Центрирай на днешната дата (${todayBg})`}
          >
            <ErpIcon name="clock" size={13} />
            Отиди на днес ({todayBg})
          </button>

          <button
            type="button"
            className={`btn btn-sm ${showDependencies ? 'btn-primary' : ''}`}
            onClick={() => setShowDependencies((v) => !v)}
            title="Покажи/скрий стрелки за зависимости"
          >
            Връзки
          </button>

          {summaryUids.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setCollapsedUids((prev) =>
                  prev.size > 0 ? new Set() : new Set(summaryUids)
                )
              }
              title={
                collapsedUids.size > 0
                  ? 'Разгъни всички WBS етапи'
                  : 'Свий всички WBS етапи'
              }
            >
              {collapsedUids.size > 0 ? 'Разгъни WBS' : 'Свий WBS'}
            </button>
          )}
        </div>

        {/* 5 Умни 1-клик ТР филтъра */}
        <div className="erp-gantt-pills-bar">
          {(
            [
              ['all', `Всички (${quickCounts.all})`],
              ['active_week', `Активни днес / Тази седмица (${quickCounts.active_week})`],
              ['next_14d', `Следващи 14 дни (${quickCounts.next_14d})`],
              ['at_risk', `В риск / Просрочени (${quickCounts.at_risk})`],
              ['critical', `Само Критичен път (${quickCounts.critical})`],
            ] as Array<[ScheduleQuickFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`erp-gantt-pill ${quickFilter === key ? 'active' : ''} ${
                key === 'at_risk' && quickCounts.at_risk > 0 ? 'warn-pill' : ''
              }`}
              onClick={() => setQuickFilter(key)}
            >
              {label}
            </button>
          ))}

          <div className="erp-gantt-legend">
            <span><i style={{ background: '#0f2942' }} /> Етап (WBS)</span>
            <span><i style={{ background: '#dc2626' }} /> Критичен път</span>
            <span><i style={{ background: '#2563eb' }} /> Планирана</span>
            <span><i style={{ background: '#16a34a' }} /> 100%</span>
            <span><i className="diamond" style={{ background: '#d97706' }} /> Контр. точка</span>
          </div>
        </div>

        {uploadError && (
          <div style={{ padding: '8px 16px', background: '#fef2f2', color: '#b91c1c', fontSize: 12.5, borderBottom: '1px solid #fecaca' }}>
            <strong>Грешка при разчитане:</strong> {uploadError}
          </div>
        )}

        {/* Основен Split Pane: Лява WBS таблица + Плъзгащ разделител + Дясна Гант диаграма */}
        {!activeSchedule ? (
          <div style={{ padding: '44px 24px', textAlign: 'center', color: '#475569' }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#0f2942', marginBottom: 6 }}>
              Няма качен MS Project график за {effectiveSite?.code} · {effectiveSite?.name}
            </div>
            <p style={{ fontSize: 13, margin: '0 auto 14px', maxWidth: 520 }}>
              {idbLoaded
                ? 'Качете `.mpp` или `.xml` файл от Microsoft Project (поддържа 100% браузърно разчитане с WBS йерархия, зависимости и критичен път) или превключете към OBJ-003 (Сграда Авигея).'
                : 'Зареждане на локалната база (IndexedDB)...'}
            </p>
            <div style={{ display: 'inline-flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              {perms.canUploadOrDelete && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ErpIcon name="upload" size={14} />
                  Качи .mpp / .xml за {effectiveSite?.code}
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSiteSelection('SITE-AVIGEA');
                  setSelectedScheduleId(demoAvigeaSchedule.id);
                  setClockTick((t) => t + 1);
                }}
              >
                Отвори демо „График Авигея (OBJ-003)“
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={splitContainerRef}
            className="erp-gantt-split"
            style={isFullscreen ? { flex: 1, height: 'auto', minHeight: 0 } : undefined}
          >
            {/* ЛЯВА ТАБЛИЦА (WBS + Име + Срок + Прогрес/Индикатори) */}
            <div
              className="erp-gantt-left"
              style={{ width: leftWidth, minWidth: 240, maxWidth: 720 }}
            >
              <div className="erp-gantt-left-header" style={{ height: HEADER_HEIGHT }}>
                <span style={{ width: 52, flexShrink: 0 }}>WBS</span>
                <span style={{ flex: 1, minWidth: 0 }}>Дейност / Етап</span>
                <span style={{ width: 48, textAlign: 'right', flexShrink: 0 }}>Дни</span>
                <span style={{ width: 46, textAlign: 'right', flexShrink: 0 }}>%</span>
              </div>

              <div
                ref={leftScrollRef}
                className="erp-gantt-left-body"
                onScroll={handleLeftScroll}
              >
                {visibleTasks.length === 0 ? (
                  <div style={{ padding: 20, fontSize: 12.5, color: '#64748b' }}>
                    Няма задачи по избрания филтър.
                  </div>
                ) : (
                  visibleTasks.map((task) => {
                    const st = statusMap.get(task.uniqueId);
                    const pct = st?.effectiveProgressPct ?? 0;
                    const isCollapsed = collapsedUids.has(task.uniqueId);
                    const isSelected = selectedUid === task.uniqueId;
                    const isDimmed = hoveredRelatedUids !== null && !hoveredRelatedUids.has(task.uniqueId);
                    const isRequested = requestedTaskUids.has(task.uniqueId);

                    return (
                      <div
                        key={task.uniqueId}
                        className={`erp-gantt-row ${task.isSummary ? 'summary' : ''} ${
                          task.isCritical && !task.isSummary ? 'critical' : ''
                        } ${isSelected ? 'selected' : ''}`}
                        style={{
                          height: ROW_HEIGHT,
                          opacity: isDimmed ? 0.35 : 1,
                        }}
                        onClick={() => handleSelectTask(task)}
                        onMouseEnter={(e) => {
                          setHoveredUid(task.uniqueId);
                          setHoverCoords({ x: e.clientX, y: e.clientY });
                        }}
                        onMouseLeave={() => {
                          setHoveredUid(null);
                          setHoverCoords(null);
                        }}
                      >
                        <span className="erp-gantt-wbs">{task.wbs}</span>

                        <div
                          className="erp-gantt-name-cell"
                          style={{ paddingLeft: task.outlineLevel * 12 }}
                        >
                          {task.isSummary ? (
                            <button
                              type="button"
                              className="erp-gantt-collapse-btn"
                              onClick={(e) => toggleGroup(task.uniqueId, e)}
                              aria-label={isCollapsed ? 'Разгъни група' : 'Свий група'}
                            >
                              {isCollapsed ? '▸' : '▾'}
                            </button>
                          ) : (
                            <span
                              className="erp-gantt-dot"
                              style={{
                                background: task.isMilestone
                                  ? '#d97706'
                                  : pct >= 100
                                    ? '#16a34a'
                                    : task.isCritical
                                      ? '#dc2626'
                                      : '#2563eb',
                              }}
                            />
                          )}
                          <span className="erp-gantt-name-text" title={task.name}>
                            {task.name}
                          </span>
                          {st?.isAtRisk && (
                            <span
                              className="erp-gantt-risk-flag"
                              title={
                                st.isOverdue
                                  ? 'Просрочена задача (< 100%)'
                                  : 'В риск (не е стартирана по план)'
                              }
                            >
                              !
                            </span>
                          )}
                          {isRequested && (
                            <span
                              className="erp-gantt-requested-badge"
                              title="Има подадена заявка за материали в ERP"
                            >
                              Заявено ✓
                            </span>
                          )}
                        </div>

                        <span className="erp-gantt-dur">{task.durationDays}</span>
                        <span
                          className="erp-gantt-pct"
                          style={{
                            color:
                              pct >= 100
                                ? '#15803d'
                                : st?.isAtRisk
                                  ? '#dc2626'
                                  : '#334155',
                          }}
                        >
                          {pct}%
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* ПЛЪЗГАЩ РАЗДЕЛИТЕЛ (DRAGGABLE SPLITTER) */}
            <div
              className="erp-gantt-splitter"
              onMouseDown={startResize}
              role="separator"
              aria-orientation="vertical"
              title="Влачете за промяна на ширината на таблицата"
            />

            {/* ДЯСНА ГАНТ ДИАГРАМА */}
            <div
              ref={rightScrollRef}
              className="erp-gantt-right"
              onScroll={handleRightScroll}
            >
              <div style={{ width: timelineWidth, minWidth: '100%', position: 'relative' }}>
                {/* Sticky 2-редов хедър на времевата ос */}
                <div className="erp-gantt-timeline-head" style={{ height: HEADER_HEIGHT }}>
                  <div className="erp-gantt-head-row" style={{ height: 24 }}>
                    {timelineGrid.topCells.map((c) => (
                      <div
                        key={c.key}
                        className="erp-gantt-head-cell top"
                        style={{ left: c.left, width: c.width }}
                      >
                        {c.label}
                      </div>
                    ))}
                  </div>
                  <div className="erp-gantt-head-row" style={{ height: 30 }}>
                    {timelineGrid.bottomCells.map((c) => (
                      <div
                        key={c.key}
                        className={`erp-gantt-head-cell bottom ${c.isWeekend ? 'weekend' : ''}`}
                        style={{ left: c.left, width: c.width }}
                      >
                        {c.label}
                      </div>
                    ))}
                  </div>

                  {/* Пил-етикет ДНЕС в скалата */}
                  {todayScrollCalc.todayX !== null && (
                    <div
                      className="erp-gantt-today-pill"
                      style={{ left: todayScrollCalc.todayX }}
                    >
                      ДНЕС ({todayBg})
                    </div>
                  )}
                </div>

                {/* Тяло на Гант платното */}
                <div
                  className="erp-gantt-canvas"
                  style={{ height: canvasHeight, position: 'relative' }}
                >
                  {/* Уикенд колони */}
                  {timelineGrid.weekendStrips.map((w) => (
                    <div
                      key={w.key}
                      className="erp-gantt-weekend"
                      style={{ left: w.left, width: w.width, height: canvasHeight }}
                    />
                  ))}

                  {/* Хоризонтални редове за фон */}
                  {visibleTasks.map((task, idx) => (
                    <div
                      key={`bg-${task.uniqueId}`}
                      className={`erp-gantt-canvas-row ${
                        task.isCritical && !task.isSummary ? 'critical' : ''
                      } ${selectedUid === task.uniqueId ? 'selected' : ''}`}
                      style={{ top: idx * ROW_HEIGHT, height: ROW_HEIGHT }}
                      onClick={() => handleSelectTask(task)}
                    />
                  ))}

                  {/* Вертикална линия ДНЕС (системния часовник) */}
                  {todayScrollCalc.todayX !== null && (
                    <div
                      className="erp-gantt-today-line"
                      style={{ left: todayScrollCalc.todayX, height: canvasHeight }}
                      aria-label={`Днес ${todayBg}`}
                    />
                  )}

                  {/* SVG стрелки за зависимостите */}
                  {showDependencies && dependencyPaths.length > 0 && (
                    <svg
                      width={timelineWidth}
                      height={canvasHeight}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        pointerEvents: 'none',
                        zIndex: 3,
                      }}
                    >
                      <defs>
                        <marker
                          id="erp-arrow-std"
                          markerWidth="6"
                          markerHeight="6"
                          refX="5"
                          refY="3"
                          orient="auto"
                        >
                          <path d="M0,0 L6,3 L0,6 Z" fill="#94a3b8" />
                        </marker>
                        <marker
                          id="erp-arrow-crit"
                          markerWidth="6"
                          markerHeight="6"
                          refX="5"
                          refY="3"
                          orient="auto"
                        >
                          <path d="M0,0 L6,3 L0,6 Z" fill="#dc2626" />
                        </marker>
                        <marker
                          id="erp-arrow-hl"
                          markerWidth="7"
                          markerHeight="7"
                          refX="6"
                          refY="3.5"
                          orient="auto"
                        >
                          <path d="M0,0 L7,3.5 L0,7 Z" fill="#0f2942" />
                        </marker>
                      </defs>
                      {dependencyPaths.map((line) => {
                        const dimmed = hoveredUid !== null && !line.highlighted;
                        return (
                          <polyline
                            key={line.key}
                            points={line.points}
                            fill="none"
                            stroke={
                              line.highlighted
                                ? '#0f2942'
                                : line.isCritical
                                  ? '#dc2626'
                                  : '#94a3b8'
                            }
                            strokeWidth={line.highlighted ? 2.2 : 1.35}
                            strokeOpacity={dimmed ? 0.25 : 0.85}
                            markerEnd={
                              line.highlighted
                                ? 'url(#erp-arrow-hl)'
                                : line.isCritical
                                  ? 'url(#erp-arrow-crit)'
                                  : 'url(#erp-arrow-std)'
                            }
                          />
                        );
                      })}
                    </svg>
                  )}

                  {/* Ленти на задачите (двуслоен прогрес + ERP палитра) */}
                  {visibleTasks.map((task) => {
                    const geom = barGeometry.get(task.uniqueId);
                    if (!geom) return null;
                    const st = statusMap.get(task.uniqueId);
                    const pct = st?.effectiveProgressPct ?? 0;
                    const isDimmed =
                      hoveredRelatedUids !== null && !hoveredRelatedUids.has(task.uniqueId);
                    const isFocused = hoveredRelatedUids !== null && hoveredRelatedUids.has(task.uniqueId);

                    if (task.isMilestone) {
                      return (
                        <div
                          key={`bar-${task.uniqueId}`}
                          className={`erp-gantt-milestone ${isFocused ? 'focused' : ''}`}
                          style={{
                            left: geom.left - 6,
                            top: geom.centerY - 7,
                            opacity: isDimmed ? 0.35 : 1,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectTask(task);
                          }}
                          onMouseEnter={(e) => {
                            setHoveredUid(task.uniqueId);
                            setHoverCoords({ x: e.clientX, y: e.clientY });
                          }}
                          onMouseLeave={() => {
                            setHoveredUid(null);
                            setHoverCoords(null);
                          }}
                        />
                      );
                    }

                    const baseColor = task.isSummary
                      ? '#0f2942'
                      : pct >= 100
                        ? '#16a34a'
                        : task.isCritical
                          ? '#dc2626'
                          : '#2563eb';

                    const fillColor = task.isSummary
                      ? 'rgba(56, 189, 248, 0.38)'
                      : 'rgba(7, 29, 73, 0.32)';

                    const showInsideLabel = geom.width >= 42;

                    return (
                      <div
                        key={`bar-${task.uniqueId}`}
                        className={`erp-gantt-bar ${task.isSummary ? 'summary' : ''} ${
                          st?.isAtRisk ? 'at-risk' : ''
                        } ${isFocused ? 'focused' : ''}`}
                        style={{
                          left: geom.left,
                          width: geom.width,
                          top: task.isSummary ? geom.centerY - 7 : geom.centerY - 10,
                          height: task.isSummary ? 14 : 20,
                          background: baseColor,
                          opacity: isDimmed ? 0.35 : 1,
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectTask(task);
                        }}
                        onMouseEnter={(e) => {
                          setHoveredUid(task.uniqueId);
                          setHoverCoords({ x: e.clientX, y: e.clientY });
                        }}
                        onMouseMove={(e) => {
                          setHoverCoords({ x: e.clientX, y: e.clientY });
                        }}
                        onMouseLeave={() => {
                          setHoveredUid(null);
                          setHoverCoords(null);
                        }}
                      >
                        {/* Вътрешен по-тъмен слой за % изпълнение */}
                        {pct > 0 && (
                          <div
                            className="erp-gantt-bar-fill"
                            style={{
                              width: `${pct}%`,
                              background: fillColor,
                            }}
                          />
                        )}
                        {showInsideLabel && !task.isSummary && (
                          <span className="erp-gantt-bar-pct-inside">{pct}%</span>
                        )}
                        {!showInsideLabel && !task.isSummary && (
                          <span className="erp-gantt-bar-pct-outside">{pct}%</span>
                        )}
                        {st?.isAtRisk && (
                          <span className="erp-gantt-bar-risk-dot" title="Просрочена / в риск" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Floating Tooltip при hover */}
      {hoveredTask && hoverCoords && (
        <div
          className="erp-gantt-tooltip"
          style={{
            left: Math.min(
              typeof window !== 'undefined' ? window.innerWidth - 290 : hoverCoords.x + 14,
              hoverCoords.x + 14
            ),
            top: Math.max(12, hoverCoords.y - 68),
          }}
        >
          <div style={{ fontWeight: 700, color: '#0f2942', marginBottom: 3 }}>
            {hoveredTask.wbs} · {hoveredTask.name}
          </div>
          <div style={{ fontSize: 11.5, color: '#475569' }}>
            {fmtScheduleDateBg(hoveredTask.start)} → {fmtScheduleDateBg(hoveredTask.finish)} ·{' '}
            {fmtDurationBg(hoveredTask.durationDays)}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4, fontSize: 11.5, fontWeight: 700 }}>
            <span style={{ color: '#2563eb' }}>
              Прогрес: {hoveredStatus?.effectiveProgressPct ?? 0}%
            </span>
            {hoveredTask.isCritical && <span style={{ color: '#dc2626' }}>Критичен път</span>}
            {hoveredStatus?.isAtRisk && <span style={{ color: '#d97706' }}>В риск</span>}
          </div>
        </div>
      )}

      {/* Интерактивен Task Inspector Drawer (вдясно, работи и във Fullscreen) */}
      {selectedTask && activeSchedule && (
        <div className="erp-gantt-inspector" role="dialog" aria-label="Картон на задача от графика">
          <div className="erp-gantt-inspector-head">
            <div>
              <span className="badge blue">WBS {selectedTask.wbs}</span>{' '}
              {selectedTask.isCritical && <span className="badge red">Критичен път</span>}{' '}
              {selectedStatus?.isAtRisk && <span className="badge amber">В риск</span>}{' '}
              {requestedTaskUids.has(selectedTask.uniqueId) && (
                <span className="badge green">Заявено ✓</span>
              )}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedUid(null)}
              aria-label="Затвори картона"
            >
              <ErpIcon name="close" size={14} />
            </button>
          </div>

          <div className="erp-gantt-inspector-body">
            <h3 style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800, color: '#0f2942' }}>
              {selectedTask.name}
            </h3>

            <div className="erp-gantt-inspector-meta">
              <div>
                <span>Начало</span>
                <strong>{fmtScheduleDateBg(selectedTask.start)}</strong>
              </div>
              <div>
                <span>Край</span>
                <strong>{fmtScheduleDateBg(selectedTask.finish)}</strong>
              </div>
              <div>
                <span>Продължителност</span>
                <strong>{fmtDurationBg(selectedTask.durationDays)}</strong>
              </div>
              <div>
                <span>Изпълнение</span>
                <strong style={{ color: '#16a34a' }}>
                  {selectedStatus?.effectiveProgressPct ?? 0}%
                </strong>
              </div>
            </div>

            {/* Кликаеми Предшественици & Наследници */}
            <div className="erp-gantt-inspector-section">
              <div className="erp-gantt-section-title">Предшественици</div>
              {selectedTask.predecessors.length === 0 ? (
                <div className="erp-gantt-muted">Няма предшественици</div>
              ) : (
                <div className="erp-gantt-link-list">
                  {selectedTask.predecessors.map((p) => {
                    const pt = taskByUid.get(p.predUid);
                    if (!pt) return null;
                    return (
                      <button
                        key={`pred-${p.predUid}-${p.type}`}
                        type="button"
                        className="erp-gantt-link-btn"
                        onClick={() => focusTaskByUid(p.predUid)}
                      >
                        <span className="badge blue">{p.type}</span>
                        <span>
                          {pt.wbs} · {pt.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="erp-gantt-section-title" style={{ marginTop: 10 }}>
                Наследници
              </div>
              {(successorsByUid.get(selectedTask.uniqueId) || []).length === 0 ? (
                <div className="erp-gantt-muted">Няма директни наследници</div>
              ) : (
                <div className="erp-gantt-link-list">
                  {(successorsByUid.get(selectedTask.uniqueId) || []).map((s) => (
                    <button
                      key={`succ-${s.succTask.uniqueId}-${s.type}`}
                      type="button"
                      className="erp-gantt-link-btn"
                      onClick={() => focusTaskByUid(s.succTask.uniqueId)}
                    >
                      <span className="badge blue">{s.type}</span>
                      <span>
                        {s.succTask.wbs} · {s.succTask.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Полеви отчет от ТР / ОКД */}
            <div className="erp-gantt-inspector-section">
              <div className="erp-gantt-section-title">
                Полеви отчет от терен (без промяна на оригиналния .mpp)
              </div>
              {perms.canReportProgress ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.min(100, Math.max(0, Number(draftPct || 0)))}
                      onChange={(e) => setDraftPct(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className="input"
                      style={{ width: 72, height: 32, textAlign: 'right' }}
                      value={draftPct}
                      onChange={(e) => setDraftPct(e.target.value)}
                    />
                    <span style={{ fontWeight: 700 }}>%</span>
                  </div>
                  <textarea
                    className="input"
                    rows={3}
                    placeholder="Кратка бележка / причина за закъснение (видима в одит журнала)..."
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={handleSaveFieldProgress}
                  >
                    <ErpIcon name="check" size={13} />
                    Запиши полеви отчет в ERP
                  </button>
                </div>
              ) : (
                <div className="erp-gantt-muted">
                  Режим само за преглед ({perms.effectiveRole.toUpperCase()}). Отчет на терен правят ТР, ТПО и ОКД.
                  {selectedStatus?.override?.note && (
                    <div style={{ marginTop: 6, color: '#0f2942', fontWeight: 600 }}>
                      Бележка: {selectedStatus.override.note} ({selectedStatus.override.updatedBy})
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Директен CTA бутон + Заяви материали за този етап */}
            {perms.canCreateRequest && !selectedTask.isSummary && (
              <div className="erp-gantt-inspector-section">
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => handleCreateMaterialRequestFromTask(selectedTask)}
                >
                  <ErpIcon name="plus" size={14} />
                  + Заяви материали за този етап
                </button>
                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 5 }}>
                  Отваря Нова заявка за <strong>{effectiveSite?.code}</strong> с необходима дата{' '}
                  <strong>{fmtScheduleDateBg(minusDaysIso(selectedTask.start || selectedTask.finish, 3))}</strong>{' '}
                  (старт минус 3 дни буфер).
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
