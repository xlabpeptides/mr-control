'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Diamond,
  FileSpreadsheet,
  GitBranch,
  Maximize2,
  Minimize2,
  Printer,
  Search,
  UnfoldHorizontal,
  X,
  ArrowLeft,
  FoldVertical,
  UnfoldVertical,
  Flame,
} from 'lucide-react';
import type { LinearScheduleRecord } from '@/lib/types';
import type { ScheduleDependency, ScheduleTask } from '@/lib/mppParser';

type ZoomMode = 'days' | 'weeks' | 'months' | 'quarters' | 'fit';

const ROW_HEIGHT = 36;
const HEADER_HEIGHT = 56;
const MS_PER_DAY = 86400000;

const BG_MONTHS_LONG = [
  'Януари', 'Февруари', 'Март', 'Април', 'Май', 'Юни',
  'Юли', 'Август', 'Септември', 'Октомври', 'Ноември', 'Декември',
];
const BG_MONTHS_SHORT = [
  'Яну', 'Фев', 'Мар', 'Апр', 'Май', 'Юни',
  'Юли', 'Авг', 'Сеп', 'Окт', 'Ное', 'Дек',
];
const BG_WEEKDAYS_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function startOfUtcDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function fmtDateBg(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function fmtDurationBg(days: number): string {
  if (days === 0) return '0 дни';
  if (days === 1) return '1 ден';
  const rounded = Math.round(days * 10) / 10;
  return `${rounded} дни`;
}

function formatPredsShort(task: ScheduleTask): string {
  if (!task.predecessors || task.predecessors.length === 0) return '—';
  return task.predecessors.map((p) => `${p.predTaskNumber}${p.type}`).join(', ');
}

function getIsoWeekNumber(utcMs: number): number {
  const d = new Date(utcMs);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / MS_PER_DAY + 1) / 7);
}

interface TimelineCell {
  key: string;
  label: string;
  left: number;
  width: number;
  isWeekend?: boolean;
}

export function LinearGanttViewer({
  schedule,
  onClose,
}: {
  schedule: LinearScheduleRecord;
  onClose: () => void;
}) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [search, setSearch] = useState('');
  const [zoom, setZoom] = useState<ZoomMode>('weeks');
  const [fitPxPerDay, setFitPxPerDay] = useState<number>(12);
  const [showCritical, setShowCritical] = useState(true);
  const [showDependencies, setShowDependencies] = useState(true);
  const [collapsedUids, setCollapsedUids] = useState<Set<number>>(() => new Set());
  const [selectedUid, setSelectedUid] = useState<number | null>(null);
  const [leftWidth, setLeftWidth] = useState<number>(530);
  const [todayNotice, setTodayNotice] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    task: ScheduleTask;
    x: number;
    y: number;
  } | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSyncLockRef = useRef<'left' | 'right' | null>(null);
  const resizingRef = useRef(false);
  const [pendingFocusUid, setPendingFocusUid] = useState<number | null>(null);

  // Реакция на Escape за затваряне на чекмеджето или излизане от цял екран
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

  // Забраняваме скролването на фоновата страница при fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isFullscreen]);

  // Построяване на речници за бърз достъп
  const taskByUid = useMemo(() => {
    const map = new Map<number, ScheduleTask>();
    for (const t of schedule.tasks) map.set(t.uniqueId, t);
    return map;
  }, [schedule.tasks]);

  const successorsByUid = useMemo(() => {
    const map = new Map<number, Array<{ succTask: ScheduleTask; type: ScheduleDependency['type'] }>>();
    for (const dep of schedule.dependencies) {
      const succ = taskByUid.get(dep.succUid);
      if (!succ) continue;
      const list = map.get(dep.predUid) ?? [];
      list.push({ succTask: succ, type: dep.type });
      map.set(dep.predUid, list);
    }
    return map;
  }, [schedule.dependencies, taskByUid]);

  const summaryUids = useMemo(
    () => schedule.tasks.filter((t) => t.isSummary).map((t) => t.uniqueId),
    [schedule.tasks]
  );

  // Филтриране по търсачка (запазваме родителските групи на съвпадащите задачи) и свиване на групи
  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    let allowedBySearch: Set<number> | null = null;
    if (q) {
      allowedBySearch = new Set<number>();
      for (const t of schedule.tasks) {
        const hit =
          t.name.toLowerCase().includes(q) ||
          t.wbs.toLowerCase().includes(q) ||
          String(t.taskNumber) === q;
        if (hit) {
          allowedBySearch.add(t.uniqueId);
          let curParent = t.parentUid;
          let guard = 0;
          while (curParent !== null && guard < 30) {
            allowedBySearch.add(curParent);
            curParent = taskByUid.get(curParent)?.parentUid ?? null;
            guard++;
          }
        }
      }
    }

    const result: ScheduleTask[] = [];
    for (const t of schedule.tasks) {
      if (allowedBySearch && !allowedBySearch.has(t.uniqueId)) continue;

      // При активно търсене показваме съвпаденията независимо дали групата е свита
      if (!allowedBySearch) {
        let hidden = false;
        let curParent = t.parentUid;
        let guard = 0;
        while (curParent !== null && guard < 30) {
          if (collapsedUids.has(curParent)) {
            hidden = true;
            break;
          }
          curParent = taskByUid.get(curParent)?.parentUid ?? null;
          guard++;
        }
        if (hidden) continue;
      }

      result.push(t);
    }
    return result;
  }, [schedule.tasks, search, collapsedUids, taskByUid]);

  // Граници на времевата ос (с малък буфер преди началото и след края)
  const timelineBounds = useMemo(() => {
    let minMs = Number.POSITIVE_INFINITY;
    let maxMs = Number.NEGATIVE_INFINITY;
    for (const t of schedule.tasks) {
      if (t.start) {
        const ms = startOfUtcDay(new Date(t.start).getTime());
        if (!Number.isNaN(ms) && ms < minMs) minMs = ms;
      }
      if (t.finish) {
        const ms = startOfUtcDay(new Date(t.finish).getTime());
        if (!Number.isNaN(ms) && ms > maxMs) maxMs = ms;
      }
    }
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
      const today = startOfUtcDay(Date.now());
      minMs = today - 7 * MS_PER_DAY;
      maxMs = today + 60 * MS_PER_DAY;
    }
    const padBefore = 5 * MS_PER_DAY;
    const padAfter = 14 * MS_PER_DAY;
    const startMs = minMs - padBefore;
    const endMs = Math.max(maxMs + padAfter, startMs + 21 * MS_PER_DAY);
    const totalDays = Math.max(1, Math.ceil((endMs - startMs) / MS_PER_DAY));
    return { startMs, endMs, totalDays };
  }, [schedule.tasks]);

  // Изчисляване на пиксели на ден според избрания Zoom
  const pxPerDay = useMemo(() => {
    if (zoom === 'days') return 34;
    if (zoom === 'weeks') return 14;
    if (zoom === 'months') return 4.4;
    if (zoom === 'quarters') return 1.75;
    return fitPxPerDay;
  }, [zoom, fitPxPerDay]);

  const timelineWidth = useMemo(
    () => Math.max(640, Math.ceil(timelineBounds.totalDays * pxPerDay)),
    [timelineBounds.totalDays, pxPerDay]
  );

  // Преизчисляване на Fit to View при нужда
  const applyFitToView = useCallback(() => {
    const rightEl = rightScrollRef.current;
    const avail = rightEl ? Math.max(360, rightEl.clientWidth - 28) : 760;
    const computed = Math.max(0.6, Math.min(44, avail / timelineBounds.totalDays));
    setFitPxPerDay(computed);
    setZoom('fit');
    if (rightEl) rightEl.scrollLeft = 0;
  }, [timelineBounds.totalDays]);

  // Определяне на най-подходящата скала за двуредовия хедър
  const effectiveGranularity: 'days' | 'weeks' | 'months' | 'quarters' = useMemo(() => {
    if (zoom !== 'fit') return zoom;
    if (pxPerDay >= 24) return 'days';
    if (pxPerDay >= 8) return 'weeks';
    if (pxPerDay >= 2.3) return 'months';
    return 'quarters';
  }, [zoom, pxPerDay]);

  // Изграждане на двуредовия хедър + уикенд ленти
  const timelineGrid = useMemo(() => {
    const { startMs, endMs, totalDays } = timelineBounds;
    const topCells: TimelineCell[] = [];
    const bottomCells: TimelineCell[] = [];
    const weekendStrips: Array<{ key: string; left: number; width: number }> = [];

    const xOf = (ms: number) => ((ms - startMs) / MS_PER_DAY) * pxPerDay;

    // 1) Уикенди (само при Дни / Седмици)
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

    // 2) Горен и долен ред на хедъра
    if (effectiveGranularity === 'days') {
      // Top = Месец + Година; Bottom = Ден + Ден от седмицата
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        const nextMonthMs = Math.min(endMs, Date.UTC(y, m + 1, 1));
        const left = xOf(cur.getTime());
        const width = xOf(nextMonthMs) - left;
        topCells.push({
          key: `top-m-${y}-${m}`,
          label: `${BG_MONTHS_LONG[m]} ${y}`,
          left,
          width,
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
      // Top = Месец + Година; Bottom = Седмици (понеделник -> неделя)
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const m = cur.getUTCMonth();
        const nextMonthMs = Math.min(endMs, Date.UTC(y, m + 1, 1));
        const left = xOf(cur.getTime());
        const width = xOf(nextMonthMs) - left;
        topCells.push({
          key: `top-wm-${y}-${m}`,
          label: `${BG_MONTHS_LONG[m]} ${y}`,
          left,
          width,
        });
        cur = new Date(nextMonthMs);
      }

      // Намираме първия понеделник <= startMs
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
          const wkNum = getIsoWeekNumber(wkStart);
          bottomCells.push({
            key: `bot-w-${wkStart}`,
            label: `С${wkNum} · ${dd}.${mm}`,
            left: xOf(clippedStart),
            width: xOf(clippedEnd) - xOf(clippedStart),
          });
        }
        wkStart = wkEnd;
      }
    } else if (effectiveGranularity === 'months') {
      // Top = Година; Bottom = Месеци
      let cur = new Date(startMs);
      while (cur.getTime() < endMs) {
        const y = cur.getUTCFullYear();
        const nextYearMs = Math.min(endMs, Date.UTC(y + 1, 0, 1));
        const left = xOf(cur.getTime());
        topCells.push({
          key: `top-y-${y}`,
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
      // Quarters: Top = Година; Bottom = Q1..Q4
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

  // Позиция на линията „Днес“
  const todayX = useMemo(() => {
    const todayMs = startOfUtcDay(Date.now());
    if (todayMs < timelineBounds.startMs || todayMs > timelineBounds.endMs) return null;
    return ((todayMs - timelineBounds.startMs) / MS_PER_DAY) * pxPerDay;
  }, [timelineBounds, pxPerDay]);

  // Геометрия на всяка видима лента (използва се и за SVG стрелките)
  const barGeometry = useMemo(() => {
    const map = new Map<
      number,
      { rowIndex: number; left: number; right: number; width: number; centerY: number; task: ScheduleTask }
    >();
    const { startMs } = timelineBounds;

    visibleTasks.forEach((task, idx) => {
      const sIso = task.start || task.finish;
      const fIso = task.finish || task.start;
      if (!sIso || !fIso) return;
      const sMs = startOfUtcDay(new Date(sIso).getTime());
      const fMs = startOfUtcDay(new Date(fIso).getTime());
      if (Number.isNaN(sMs) || Number.isNaN(fMs)) return;

      const left = ((sMs - startMs) / MS_PER_DAY) * pxPerDay;
      // Включваме целия финален ден (+1 ден), освен за milestone (0 дни)
      const spanDays = task.isMilestone ? 0 : Math.max(1, (fMs - sMs) / MS_PER_DAY + 1);
      const width = task.isMilestone ? 12 : Math.max(6, spanDays * pxPerDay);
      const right = task.isMilestone ? left + 6 : left + width;
      const centerY = idx * ROW_HEIGHT + ROW_HEIGHT / 2;

      map.set(task.uniqueId, { rowIndex: idx, left, right, width, centerY, task });
    });
    return map;
  }, [visibleTasks, timelineBounds, pxPerDay]);

  // Изчисляване на ортогонални SVG пътища за зависимостите (само между видимите редове)
  const dependencyPaths = useMemo(() => {
    if (!showDependencies) return [];
    const lines: Array<{ key: string; points: string; isCritical: boolean }> = [];

    for (const dep of schedule.dependencies) {
      const pred = barGeometry.get(dep.predUid);
      const succ = barGeometry.get(dep.succUid);
      if (!pred || !succ) continue;

      const startX =
        dep.type === 'SS' || dep.type === 'SF'
          ? pred.left
          : pred.right;
      const endX =
        dep.type === 'FF' || dep.type === 'SF'
          ? succ.right
          : succ.left;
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
        // SF
        const outX = startX - stub;
        const entryX = endX + stub;
        const midY = y2 > y1 ? y1 + ROW_HEIGHT / 2 : y1 - ROW_HEIGHT / 2;
        pts.push([outX, y1], [outX, midY], [entryX, midY], [entryX, y2], [endX, y2]);
      }

      const isCrit =
        showCritical && pred.task.isCritical && succ.task.isCritical;
      lines.push({
        key: `dep-${dep.predUid}-${dep.succUid}-${dep.type}`,
        points: pts.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(' '),
        isCritical: isCrit,
      });
    }
    return lines;
  }, [showDependencies, schedule.dependencies, barGeometry, showCritical]);

  // Синхронизиране на вертикалния скрол между лявата таблица и десния Gantt панел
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

  // Преоразмеряване на ширината на лявата таблица чрез влачене на разделителя
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const onMove = (ev: MouseEvent) => {
      if (!resizingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const maxW = Math.max(320, rect.width * 0.72);
      const nextW = Math.min(maxW, Math.max(260, ev.clientX - rect.left));
      setLeftWidth(Math.round(nextW));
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

  const expandAll = () => setCollapsedUids(new Set());
  const collapseAll = () => setCollapsedUids(new Set(summaryUids));

  const scrollToToday = () => {
    const r = rightScrollRef.current;
    if (todayX === null || !r) {
      setTodayNotice('Днешната дата е извън времевия диапазон на този график.');
      window.setTimeout(() => setTodayNotice(null), 3500);
      return;
    }
    setTodayNotice(null);
    const targetLeft = Math.max(0, todayX - r.clientWidth / 2);
    r.scrollTo({ left: targetLeft, behavior: 'smooth' });
  };

  // Фокусиране върху задача (вкл. от чекмеджето при клик на предшественик/наследник)
  const focusTaskByUid = (uid: number) => {
    const task = taskByUid.get(uid);
    if (!task) return;
    // Разгъваме родителските групи, ако са свити
    setCollapsedUids((prev) => {
      const next = new Set(prev);
      let p = task.parentUid;
      let guard = 0;
      while (p !== null && guard < 30) {
        next.delete(p);
        p = taskByUid.get(p)?.parentUid ?? null;
        guard++;
      }
      return next;
    });
    setSelectedUid(uid);
    setPendingFocusUid(uid);
  };

  useEffect(() => {
    if (pendingFocusUid === null) return;
    const idx = visibleTasks.findIndex((t) => t.uniqueId === pendingFocusUid);
    if (idx < 0) return;
    const geom = barGeometry.get(pendingFocusUid);
    const l = leftScrollRef.current;
    const r = rightScrollRef.current;
    if (l && r) {
      const targetTop = Math.max(0, idx * ROW_HEIGHT - l.clientHeight / 2 + ROW_HEIGHT);
      l.scrollTo({ top: targetTop, behavior: 'smooth' });
      r.scrollTo({
        top: targetTop,
        left: geom ? Math.max(0, geom.left - r.clientWidth / 3) : r.scrollLeft,
        behavior: 'smooth',
      });
    }
    const t = window.setTimeout(() => setPendingFocusUid(null), 0);
    return () => window.clearTimeout(t);
  }, [pendingFocusUid, visibleTasks, barGeometry]);

  // Експорт в Excel (.xlsx)
  const handleExportExcel = () => {
    const rows = schedule.tasks.map((t) => ({
      '№': t.taskNumber,
      WBS: t.wbs,
      'Наименование на дейност': `${'  '.repeat(t.outlineLevel)}${t.name}`,
      Ниво: t.outlineLevel,
      Вид: t.isSummary ? 'Етап / Група' : t.isMilestone ? 'Контролна точка' : 'Дейност',
      'Продължителност (дни)': t.durationDays,
      Начало: fmtDateBg(t.start),
      Край: fmtDateBg(t.finish),
      'Критичен път': t.isCritical ? 'Да' : 'Не',
      Предшественици: formatPredsShort(t),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 10 },
      { wch: 48 },
      { wch: 6 },
      { wch: 16 },
      { wch: 16 },
      { wch: 13 },
      { wch: 13 },
      { wch: 14 },
      { wch: 18 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Линеен график');
    const safeName = (schedule.projectName || 'lineen-grafik')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .slice(0, 60);
    XLSX.writeFile(wb, `${safeName}.xlsx`);
  };

  const selectedTask = selectedUid !== null ? taskByUid.get(selectedUid) ?? null : null;
  const selectedSuccessors = selectedTask ? successorsByUid.get(selectedTask.uniqueId) ?? [] : [];
  const totalCanvasHeight = Math.max(ROW_HEIGHT * 6, visibleTasks.length * ROW_HEIGHT + 24);

  return (
    <div className={`gantt-shell ${isFullscreen ? 'is-fullscreen' : ''}`}>
      {/* Горна заглавна лента */}
      <div className="gantt-topbar no-print">
        <div className="gantt-topbar-left">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <ArrowLeft size={15} />
            <span>Назад</span>
          </button>
          <div className="gantt-title-wrap">
            <h2 className="gantt-title">{schedule.projectName}</h2>
            <div className="gantt-subtitle">
              <span className="erp-badge blue">{schedule.siteName}</span>
              <span className="erp-badge slate">{schedule.format.toUpperCase()}</span>
              <span className="muted small">{schedule.fileName}</span>
            </div>
          </div>
        </div>
        <div className="gantt-topbar-right">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Излез от цял екран' : 'Отвори на цял екран'}
          >
            {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            <span>{isFullscreen ? 'Нормален изглед' : 'Цял екран'}</span>
          </button>
          <button type="button" className="btn btn-sm" onClick={handleExportExcel}>
            <FileSpreadsheet size={15} />
            <span>Експорт Excel (.xlsx)</span>
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => window.print()}>
            <Printer size={15} />
            <span>Печат / PDF</span>
          </button>
        </div>
      </div>

      {/* Заглавие само за печат */}
      <div className="gantt-print-header">
        <h1>{schedule.projectName}</h1>
        <p>
          Обект: <b>{schedule.siteName}</b> · Период: <b>{fmtDateBg(schedule.startDate)} – {fmtDateBg(schedule.finishDate)}</b> ·
          Продължителност: <b>{fmtDurationBg(schedule.totalDurationDays)}</b> · Дейности: <b>{schedule.taskCount}</b>
        </p>
      </div>

      {/* Обобщени KPI карти */}
      <div className="gantt-kpi-strip">
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Период (Начало – Край)</span>
          <strong className="gantt-kpi-val">
            {fmtDateBg(schedule.startDate)} – {fmtDateBg(schedule.finishDate)}
          </strong>
        </div>
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Обща продължителност</span>
          <strong className="gantt-kpi-val">{fmtDurationBg(schedule.totalDurationDays)}</strong>
        </div>
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Общо дейности</span>
          <strong className="gantt-kpi-val">{schedule.taskCount}</strong>
        </div>
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Етапи / групи</span>
          <strong className="gantt-kpi-val">{schedule.summaryCount}</strong>
        </div>
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Критичен път</span>
          <strong className="gantt-kpi-val" style={{ color: 'var(--red)' }}>
            {schedule.criticalCount}
          </strong>
        </div>
        <div className="gantt-kpi-item">
          <span className="gantt-kpi-label">Контролни точки</span>
          <strong className="gantt-kpi-val" style={{ color: '#b45309' }}>
            {schedule.milestoneCount}
          </strong>
        </div>
      </div>

      {/* Инструментална лента (Търсачка, Zoom, Toggle бутони) */}
      <div className="gantt-toolbar no-print">
        <div className="gantt-search-box">
          <Search size={15} className="muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Търси по име на задача, етап или WBS..."
            aria-label="Търсене на задача"
          />
          {search && (
            <button type="button" className="gantt-search-clear" onClick={() => setSearch('')} aria-label="Изчисти търсенето">
              <X size={14} />
            </button>
          )}
        </div>

        <div className="gantt-zoom-group" role="group" aria-label="Мащаб на времевата ос">
          {(
            [
              ['days', 'Дни'],
              ['weeks', 'Седмици'],
              ['months', 'Месеци'],
              ['quarters', 'Тримесечия'],
            ] as Array<[ZoomMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={`gantt-seg-btn ${zoom === mode ? 'active' : ''}`}
              onClick={() => setZoom(mode)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`gantt-seg-btn ${zoom === 'fit' ? 'active' : ''}`}
            onClick={applyFitToView}
            title="Помести целия период на графика в ширината на екрана"
          >
            <UnfoldHorizontal size={14} />
            <span>Помести целия</span>
          </button>
        </div>

        <div className="gantt-toggles">
          <button
            type="button"
            className={`gantt-toggle-btn ${showCritical ? 'active-red' : ''}`}
            onClick={() => setShowCritical((v) => !v)}
          >
            <Flame size={14} />
            <span>Критичен път</span>
          </button>
          <button
            type="button"
            className={`gantt-toggle-btn ${showDependencies ? 'active' : ''}`}
            onClick={() => setShowDependencies((v) => !v)}
          >
            <GitBranch size={14} />
            <span>Зависимости</span>
          </button>
          <button type="button" className="gantt-toggle-btn" onClick={expandAll} title="Разгъни всички етапи">
            <UnfoldVertical size={14} />
            <span>Разгъни всички</span>
          </button>
          <button type="button" className="gantt-toggle-btn" onClick={collapseAll} title="Свий всички етапи">
            <FoldVertical size={14} />
            <span>Свий всички</span>
          </button>
          <button type="button" className="gantt-toggle-btn" onClick={scrollToToday}>
            <Crosshair size={14} />
            <span>Отиди на днес</span>
          </button>
        </div>
      </div>

      {todayNotice && (
        <div className="gantt-notice no-print">
          <AlertTriangle size={14} />
          <span>{todayNotice}</span>
        </div>
      )}

      {/* Основна разделена зона (Split-Pane: WBS Таблица | Gantt Таймлайн) */}
      <div className="gantt-split-wrap" ref={splitContainerRef}>
        {/* Ляв панел — WBS Таблица */}
        <div
          className="gantt-left-pane"
          style={{ width: `${leftWidth}px` }}
          ref={leftScrollRef}
          onScroll={handleLeftScroll}
        >
          <table className="gantt-wbs-table">
            <thead>
              <tr style={{ height: HEADER_HEIGHT }}>
                <th style={{ width: 42 }}>№</th>
                <th style={{ minWidth: 220 }}>Наименование на дейност</th>
                <th style={{ width: 78 }}>Продълж.</th>
                <th style={{ width: 84 }}>Начало</th>
                <th style={{ width: 84 }}>Край</th>
                <th style={{ width: 84 }}>Предшеств.</th>
              </tr>
            </thead>
            <tbody>
              {visibleTasks.length === 0 ? (
                <tr>
                  <td colSpan={6} className="gantt-empty-cell">
                    Няма дейности, отговарящи на търсенето „{search}“.
                  </td>
                </tr>
              ) : (
                visibleTasks.map((t) => {
                  const isCollapsed = collapsedUids.has(t.uniqueId);
                  const isSelected = selectedUid === t.uniqueId;
                  return (
                    <tr
                      key={t.uniqueId}
                      style={{ height: ROW_HEIGHT }}
                      className={`gantt-wbs-row ${t.isSummary ? 'is-summary' : ''} ${
                        isSelected ? 'is-selected' : ''
                      } ${showCritical && t.isCritical ? 'is-critical-row' : ''}`}
                      onClick={() => setSelectedUid(t.uniqueId)}
                    >
                      <td className="gantt-col-num">{t.taskNumber}</td>
                      <td className="gantt-col-name">
                        <div
                          className="gantt-name-inner"
                          style={{ paddingLeft: `${t.outlineLevel * 16}px` }}
                          title={`${t.wbs} ${t.name}`}
                        >
                          {t.isSummary ? (
                            <button
                              type="button"
                              className="gantt-chevron-btn no-print"
                              onClick={(e) => toggleGroup(t.uniqueId, e)}
                              aria-label={isCollapsed ? 'Разгъни групата' : 'Свий групата'}
                            >
                              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            </button>
                          ) : t.isMilestone ? (
                            <span className="gantt-row-icon milestone" aria-hidden="true">◆</span>
                          ) : (
                            <span className="gantt-row-indent-dot" aria-hidden="true" />
                          )}
                          <span className="gantt-wbs-code">{t.wbs}</span>
                          <span className="gantt-task-text">{t.name}</span>
                        </div>
                      </td>
                      <td className="gantt-col-dur">{fmtDurationBg(t.durationDays)}</td>
                      <td className="gantt-col-date">{fmtDateBg(t.start)}</td>
                      <td className="gantt-col-date">{fmtDateBg(t.finish)}</td>
                      <td className="gantt-col-preds" title={formatPredsShort(t)}>
                        {formatPredsShort(t)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Влачещ се разделител между лявата таблица и Gantt панела */}
        <div
          className="gantt-resizer no-print"
          onMouseDown={startResize}
          role="separator"
          aria-orientation="vertical"
          aria-label="Преоразмери ширината на таблицата"
          title="Влачете за промяна на ширината"
        />

        {/* Десен панел — Синхронизиран Gantt Timeline */}
        <div
          className="gantt-right-pane"
          ref={rightScrollRef}
          onScroll={handleRightScroll}
        >
          <div className="gantt-canvas-inner" style={{ width: `${timelineWidth}px` }}>
            {/* Двуредов Sticky Timeline Header */}
            <div className="gantt-timeline-head" style={{ height: HEADER_HEIGHT }}>
              <div className="gantt-head-row top">
                {timelineGrid.topCells.map((c) => (
                  <div
                    key={c.key}
                    className="gantt-head-cell"
                    style={{ left: c.left, width: c.width }}
                    title={c.label}
                  >
                    {c.label}
                  </div>
                ))}
              </div>
              <div className="gantt-head-row bottom">
                {timelineGrid.bottomCells.map((c) => (
                  <div
                    key={c.key}
                    className={`gantt-head-cell sub ${c.isWeekend ? 'is-weekend' : ''}`}
                    style={{ left: c.left, width: c.width }}
                    title={c.label}
                  >
                    {c.label}
                  </div>
                ))}
              </div>
              {todayX !== null && (
                <div className="gantt-today-badge" style={{ left: todayX }}>
                  Днес
                </div>
              )}
            </div>

            {/* Тяло на Gantt диаграмата */}
            <div
              className="gantt-bars-stage"
              style={{ height: `${totalCanvasHeight}px`, width: `${timelineWidth}px` }}
            >
              {/* Фонови вертикални линии по долните клетки */}
              {timelineGrid.bottomCells.map((c) => (
                <div
                  key={`grid-${c.key}`}
                  className="gantt-grid-vline"
                  style={{ left: c.left }}
                />
              ))}

              {/* Засенчени уикенди */}
              {timelineGrid.weekendStrips.map((w) => (
                <div
                  key={w.key}
                  className="gantt-weekend-strip"
                  style={{ left: w.left, width: w.width }}
                />
              ))}

              {/* Хоризонтални редове (фиксирана височина 36px — 1:1 с таблицата) */}
              {visibleTasks.map((t, idx) => (
                <div
                  key={`row-bg-${t.uniqueId}`}
                  className={`gantt-stage-row ${t.isSummary ? 'is-summary' : ''} ${
                    selectedUid === t.uniqueId ? 'is-selected' : ''
                  }`}
                  style={{ top: idx * ROW_HEIGHT, height: ROW_HEIGHT }}
                  onClick={() => setSelectedUid(t.uniqueId)}
                />
              ))}

              {/* Червена пунктирана линия за „Днес“ */}
              {todayX !== null && (
                <div className="gantt-today-line" style={{ left: todayX }} />
              )}

              {/* SVG слой за стрелките за зависимости */}
              {showDependencies && dependencyPaths.length > 0 && (
                <svg
                  className="gantt-deps-svg"
                  width={timelineWidth}
                  height={totalCanvasHeight}
                  aria-hidden="true"
                >
                  <defs>
                    <marker
                      id="gantt-arrow-normal"
                      viewBox="0 0 8 8"
                      refX="7"
                      refY="4"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto"
                    >
                      <path d="M 0 1 L 7 4 L 0 7 z" fill="#64748b" />
                    </marker>
                    <marker
                      id="gantt-arrow-critical"
                      viewBox="0 0 8 8"
                      refX="7"
                      refY="4"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto"
                    >
                      <path d="M 0 1 L 7 4 L 0 7 z" fill="#dc2626" />
                    </marker>
                  </defs>
                  {dependencyPaths.map((d) => (
                    <polyline
                      key={d.key}
                      points={d.points}
                      fill="none"
                      stroke={d.isCritical ? '#dc2626' : '#64748b'}
                      strokeWidth={d.isCritical ? 1.5 : 1.15}
                      strokeOpacity={d.isCritical ? 0.9 : 0.7}
                      markerEnd={
                        d.isCritical
                          ? 'url(#gantt-arrow-critical)'
                          : 'url(#gantt-arrow-normal)'
                      }
                    />
                  ))}
                </svg>
              )}

              {/* Визуални ленти за задачи, обобщаващи фази и контролни точки */}
              {visibleTasks.map((t, idx) => {
                const geom = barGeometry.get(t.uniqueId);
                if (!geom) return null;
                const rowTop = idx * ROW_HEIGHT;
                const isCritActive = showCritical && t.isCritical;
                const isSelected = selectedUid === t.uniqueId;

                const onEnterOrMove = (ev: React.MouseEvent) => {
                  setHoverInfo({ task: t, x: ev.clientX, y: ev.clientY });
                };
                const onLeave = () => setHoverInfo(null);

                if (t.isSummary) {
                  return (
                    <div
                      key={`bar-${t.uniqueId}`}
                      className={`gantt-summary-bar ${isSelected ? 'is-selected' : ''}`}
                      style={{
                        top: rowTop + 11,
                        left: geom.left,
                        width: geom.width,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedUid(t.uniqueId);
                      }}
                      onMouseEnter={onEnterOrMove}
                      onMouseMove={onEnterOrMove}
                      onMouseLeave={onLeave}
                    >
                      <span className="gantt-summary-cap left" />
                      <span className="gantt-summary-cap right" />
                      <span className="gantt-bar-outside-label summary">
                        {t.name} ({fmtDurationBg(t.durationDays)})
                      </span>
                    </div>
                  );
                }

                if (t.isMilestone) {
                  return (
                    <div
                      key={`bar-${t.uniqueId}`}
                      className={`gantt-milestone-wrap ${isCritActive ? 'is-critical' : ''} ${
                        isSelected ? 'is-selected' : ''
                      }`}
                      style={{ top: rowTop + 10, left: geom.left - 7 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedUid(t.uniqueId);
                      }}
                      onMouseEnter={onEnterOrMove}
                      onMouseMove={onEnterOrMove}
                      onMouseLeave={onLeave}
                    >
                      <span className="gantt-milestone-diamond" />
                      <span className="gantt-milestone-label">
                        {fmtDateBg(t.start || t.finish)} · {t.name}
                      </span>
                    </div>
                  );
                }

                const showInsideLabel = geom.width >= 110;
                return (
                  <div
                    key={`bar-${t.uniqueId}`}
                    className={`gantt-task-bar ${isCritActive ? 'is-critical' : ''} ${
                      isSelected ? 'is-selected' : ''
                    }`}
                    style={{
                      top: rowTop + 8,
                      left: geom.left,
                      width: geom.width,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedUid(t.uniqueId);
                    }}
                    onMouseEnter={onEnterOrMove}
                    onMouseMove={onEnterOrMove}
                    onMouseLeave={onLeave}
                  >
                    {showInsideLabel ? (
                      <span className="gantt-bar-inside-label">
                        {t.name} ({fmtDurationBg(t.durationDays)})
                      </span>
                    ) : (
                      <span className="gantt-bar-outside-label">
                        {t.name} ({fmtDurationBg(t.durationDays)})
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Hover Tooltip */}
      {hoverInfo && (
        <div
          className="gantt-tooltip no-print"
          style={{
            left: Math.min(
              typeof window !== 'undefined' ? window.innerWidth - 310 : hoverInfo.x + 14,
              hoverInfo.x + 14
            ),
            top: Math.min(
              typeof window !== 'undefined' ? window.innerHeight - 190 : hoverInfo.y + 14,
              hoverInfo.y + 14
            ),
          }}
        >
          <div className="gantt-tooltip-head">
            <span className="gantt-tooltip-wbs">
              № {hoverInfo.task.taskNumber} · WBS {hoverInfo.task.wbs}
            </span>
            {hoverInfo.task.isCritical && (
              <span className="gantt-tooltip-badge red">Критичен път</span>
            )}
            {hoverInfo.task.isSummary && (
              <span className="gantt-tooltip-badge navy">Етап</span>
            )}
            {hoverInfo.task.isMilestone && (
              <span className="gantt-tooltip-badge amber">Контролна точка</span>
            )}
          </div>
          <div className="gantt-tooltip-title">{hoverInfo.task.name}</div>
          <div className="gantt-tooltip-grid">
            <span>Начало:</span>
            <b>{fmtDateBg(hoverInfo.task.start)}</b>
            <span>Край:</span>
            <b>{fmtDateBg(hoverInfo.task.finish)}</b>
            <span>Продължителност:</span>
            <b>{fmtDurationBg(hoverInfo.task.durationDays)}</b>
            <span>Предшественици:</span>
            <b>{formatPredsShort(hoverInfo.task)}</b>
          </div>
        </div>
      )}

      {/* Страничен панел (Drawer) с детайли за избраната задача */}
      {selectedTask && (
        <div className="gantt-drawer-backdrop no-print" onClick={() => setSelectedUid(null)}>
          <aside className="gantt-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="gantt-drawer-head">
              <div>
                <div className="gantt-drawer-eyebrow">
                  Дейност № {selectedTask.taskNumber} · WBS {selectedTask.wbs} · UID {selectedTask.uniqueId}
                </div>
                <h3 className="gantt-drawer-title">{selectedTask.name}</h3>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSelectedUid(null)}
                aria-label="Затвори детайлите"
              >
                <X size={16} />
              </button>
            </div>

            <div className="gantt-drawer-body">
              <div className="gantt-drawer-badges">
                {selectedTask.isSummary && <span className="erp-badge blue">Обобщаваща фаза</span>}
                {selectedTask.isMilestone && (
                  <span className="erp-badge" style={{ background: '#fef3c7', color: '#92400e' }}>
                    <Diamond size={12} /> Контролна точка (0 дни)
                  </span>
                )}
                {!selectedTask.isSummary && !selectedTask.isMilestone && (
                  <span className="erp-badge slate">Оперативна задача</span>
                )}
                {selectedTask.isCritical && (
                  <span className="erp-badge red">Критичен път</span>
                )}
              </div>

              <div className="gantt-detail-grid">
                <div className="gantt-detail-box">
                  <small>Начало</small>
                  <b>
                    <CalendarDays size={13} /> {fmtDateBg(selectedTask.start)}
                  </b>
                </div>
                <div className="gantt-detail-box">
                  <small>Край</small>
                  <b>
                    <CalendarDays size={13} /> {fmtDateBg(selectedTask.finish)}
                  </b>
                </div>
                <div className="gantt-detail-box">
                  <small>Продължителност</small>
                  <b>{fmtDurationBg(selectedTask.durationDays)}</b>
                </div>
                <div className="gantt-detail-box">
                  <small>Ниво в йерархията</small>
                  <b>Ниво {selectedTask.outlineLevel + 1}</b>
                </div>
                {(selectedTask.earlyStart || selectedTask.earlyFinish) && (
                  <div className="gantt-detail-box">
                    <small>Ранно начало / край</small>
                    <b>
                      {fmtDateBg(selectedTask.earlyStart)} – {fmtDateBg(selectedTask.earlyFinish)}
                    </b>
                  </div>
                )}
                {(selectedTask.lateStart || selectedTask.lateFinish) && (
                  <div className="gantt-detail-box">
                    <small>Късно начало / край</small>
                    <b>
                      {fmtDateBg(selectedTask.lateStart)} – {fmtDateBg(selectedTask.lateFinish)}
                    </b>
                  </div>
                )}
              </div>

              {selectedTask.parentUid !== null && taskByUid.get(selectedTask.parentUid) && (
                <div className="gantt-drawer-section">
                  <h4>Родителски етап</h4>
                  <button
                    type="button"
                    className="gantt-rel-chip"
                    onClick={() => focusTaskByUid(selectedTask.parentUid!)}
                  >
                    <span className="gantt-rel-badge">
                      № {taskByUid.get(selectedTask.parentUid)!.taskNumber}
                    </span>
                    <span className="gantt-rel-name">
                      {taskByUid.get(selectedTask.parentUid)!.name}
                    </span>
                  </button>
                </div>
              )}

              <div className="gantt-drawer-section">
                <h4>Предшественици ({selectedTask.predecessors.length})</h4>
                {selectedTask.predecessors.length === 0 ? (
                  <p className="muted small">Няма зададени предшественици.</p>
                ) : (
                  <div className="gantt-rel-list">
                    {selectedTask.predecessors.map((p) => {
                      const pt = taskByUid.get(p.predUid);
                      return (
                        <button
                          key={`pred-${p.predUid}-${p.type}`}
                          type="button"
                          className="gantt-rel-chip"
                          onClick={() => focusTaskByUid(p.predUid)}
                        >
                          <span className="gantt-rel-badge">
                            № {p.predTaskNumber} · {p.type}
                          </span>
                          <span className="gantt-rel-name">
                            {pt ? pt.name : `UID ${p.predUid}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="gantt-drawer-section">
                <h4>Наследници ({selectedSuccessors.length})</h4>
                {selectedSuccessors.length === 0 ? (
                  <p className="muted small">Няма зависими последващи задачи.</p>
                ) : (
                  <div className="gantt-rel-list">
                    {selectedSuccessors.map((s) => (
                      <button
                        key={`succ-${s.succTask.uniqueId}-${s.type}`}
                        type="button"
                        className="gantt-rel-chip"
                        onClick={() => focusTaskByUid(s.succTask.uniqueId)}
                      >
                        <span className="gantt-rel-badge">
                          № {s.succTask.taskNumber} · {s.type}
                        </span>
                        <span className="gantt-rel-name">{s.succTask.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
