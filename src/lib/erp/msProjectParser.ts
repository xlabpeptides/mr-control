import * as CFB from 'cfb';
import { canPerformAction, canViewModule, resolveEffectiveRole } from './rbac';
import type { ActorContext, ErpTaskProgressOverride, GlobalSettings } from './types';

export type DependencyType = 'FF' | 'FS' | 'SF' | 'SS';

export interface SchedulePredecessor {
  predUid: number;
  predTaskNumber: number;
  type: DependencyType;
}

export interface ScheduleDependency {
  id: number;
  predUid: number;
  succUid: number;
  type: DependencyType;
}

export interface ScheduleTask {
  /** Пореден номер на реда за визуализация (1, 2, 3...) */
  taskNumber: number;
  /** ID на позицията от MS Project (offset +0) */
  orderId: number;
  /** UniqueID от MS Project (offset +4) — ключ за имена, йерархия и зависимости */
  uniqueId: number;
  /** Автоматичен WBS номер (1, 1.1, 1.1.1...) */
  wbs: string;
  name: string;
  /** Продължителност в работни дни (8ч = 1 ден) */
  durationDays: number;
  start: string | null;
  finish: string | null;
  earlyStart: string | null;
  earlyFinish: string | null;
  lateStart: string | null;
  lateFinish: string | null;
  isSummary: boolean;
  isMilestone: boolean;
  isCritical: boolean;
  parentUid: number | null;
  outlineLevel: number;
  predecessors: SchedulePredecessor[];
  /** Процент физическо изпълнение от MS Project (0..100) */
  percentComplete?: number;
}

export interface ParsedSchedule {
  projectName: string;
  format: 'mpp' | 'xml';
  startDate: string | null;
  finishDate: string | null;
  totalDurationDays: number;
  taskCount: number;
  summaryCount: number;
  milestoneCount: number;
  criticalCount: number;
  tasks: ScheduleTask[];
  dependencies: ScheduleDependency[];
}

export class MppParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MppParseError';
  }
}

const EPOCH_1983_12_31_UTC = Date.UTC(1983, 11, 31, 0, 0, 0, 0);
const FIELD_TASK_NAME = 0x0b40000e;
export const MS_PER_DAY = 86400000;

const DEP_TYPE_MAP: Record<number, DependencyType> = {
  0: 'FF',
  1: 'FS',
  2: 'SF',
  3: 'SS',
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function stripFileExt(name?: string): string {
  if (!name) return 'Линеен график';
  return name.replace(/\.(mpp|xml)$/i, '').trim() || 'Линеен график';
}

function toUint8Array(blob: CFB.CFB$Blob | undefined | null): Uint8Array {
  if (!blob) return new Uint8Array(0);
  if (blob instanceof Uint8Array) return blob;
  return new Uint8Array(blob);
}

function makeDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Декодира MS Project Timestamp (`uint32` little-endian):
 * - 0 или 0xFFFFFFFF -> null
 * - days = val >>> 16 (дни след 1983-12-31 00:00 UTC)
 * - minutes = (val & 0xFFFF) / 10 (десети от минутата; 4800 = 08:00, 10200 = 17:00)
 */
export function decodeMppTimestamp(val: number): string | null {
  const u = val >>> 0;
  if (u === 0 || u === 0xffffffff) return null;
  const days = u >>> 16;
  if (days === 0 || days > 60000) return null;
  const minutes = (u & 0xffff) / 10;
  const ms = EPOCH_1983_12_31_UTC + days * MS_PER_DAY + minutes * 60000;
  const dt = new Date(ms);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

/**
 * Кодира Date/ISO към MS Project Timestamp (`uint32` little-endian) — полезно за тестове.
 */
export function encodeMppTimestamp(isoOrDate: string | Date): number {
  const dt = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const diffMs = dt.getTime() - EPOCH_1983_12_31_UTC;
  if (Number.isNaN(diffMs) || diffMs <= 0) return 0;
  const days = Math.floor(diffMs / MS_PER_DAY);
  const remMinutes = Math.round((diffMs - days * MS_PER_DAY) / 60000);
  const tenths = Math.max(0, Math.min(0xffff, remMinutes * 10));
  return (((days & 0xffff) << 16) | (tenths & 0xffff)) >>> 0;
}

function decodeUtf16Le(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let str = '';
  if (typeof TextDecoder !== 'undefined') {
    str = new TextDecoder('utf-16le').decode(bytes);
  } else {
    const view = makeDataView(bytes);
    const chars: string[] = [];
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      chars.push(String.fromCharCode(view.getUint16(i, true)));
    }
    str = chars.join('');
  }
  const nulIdx = str.indexOf('\u0000');
  return (nulIdx >= 0 ? str.slice(0, nulIdx) : str).trim();
}

function findStreamBySuffix(container: CFB.CFB$Container, suffix: string): Uint8Array | null {
  const normSuffix = suffix.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const candidates: Array<{ path: string; bytes: Uint8Array }> = [];

  for (let i = 0; i < container.FullPaths.length; i++) {
    const rawPath = container.FullPaths[i] || '';
    const normPath = rawPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (normPath === normSuffix || normPath.endsWith(`/${normSuffix}`)) {
      const entry = container.FileIndex[i];
      if (entry && entry.content) {
        const bytes = toUint8Array(entry.content);
        if (bytes.length > 0) {
          candidates.push({ path: normPath, bytes });
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  // Предпочитаме MPP14 потока ("   114/...") при наличие на повече от една версия
  const mpp14 = candidates.find((c) => /114\//.test(c.path));
  return (mpp14 ?? candidates[0]).bytes;
}

function countWorkingDaysInclusive(startIso: string | null, finishIso: string | null): number {
  if (!startIso || !finishIso) return 0;
  const s = new Date(startIso);
  const f = new Date(finishIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(f.getTime()) || f.getTime() < s.getTime()) {
    return 0;
  }
  const cur = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()));
  const end = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()));
  let count = 0;
  let safety = 0;
  while (cur.getTime() <= end.getTime() && safety < 25000) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
    cur.setUTCDate(cur.getUTCDate() + 1);
    safety++;
  }
  return count;
}

interface RawMppTask {
  orderId: number;
  uniqueId: number;
  name: string;
  durationRaw: number;
  durationDays: number;
  start: string | null;
  finish: string | null;
  earlyStart: string | null;
  earlyFinish: string | null;
  lateStart: string | null;
  lateFinish: string | null;
  isSummary: boolean;
  isMilestone: boolean;
  isCritical: boolean;
  parentUid: number | null;
  percentComplete?: number;
}

function parseVarMetaAndData(
  varMeta: Uint8Array | null,
  var2Data: Uint8Array | null
): Map<number, { name?: string }> {
  const varMap = new Map<number, { name?: string }>();
  if (!varMeta || !var2Data || varMeta.length < 24 || var2Data.length < 4) {
    return varMap;
  }

  const vmView = makeDataView(varMeta);
  const v2View = makeDataView(var2Data);
  const rawCount = vmView.getUint32(8, true);
  const maxFit = Math.floor((varMeta.length - 24) / 12);
  const vmCount = Math.min(rawCount, maxFit);

  const tryParseLayout = (swappedTypeOffset: boolean): Map<number, { name?: string }> => {
    const map = new Map<number, { name?: string }>();
    for (let i = 0; i < vmCount; i++) {
      const off = 24 + i * 12;
      const uniqueId = vmView.getUint32(off, true);
      const varOffset = swappedTypeOffset
        ? vmView.getUint32(off + 8, true)
        : vmView.getUint32(off + 4, true);
      const fieldType = swappedTypeOffset
        ? vmView.getUint32(off + 4, true)
        : vmView.getUint32(off + 8, true);

      if (fieldType !== FIELD_TASK_NAME) continue;
      if (varOffset + 4 > var2Data.length) continue;

      const byteLen = v2View.getUint32(varOffset, true);
      if (byteLen === 0 || byteLen > 65536) continue;
      const sliceEnd = Math.min(varOffset + 4 + byteLen, var2Data.length);
      const name = decodeUtf16Le(var2Data.subarray(varOffset + 4, sliceEnd));
      if (name) {
        const cur = map.get(uniqueId) ?? {};
        cur.name = name;
        map.set(uniqueId, cur);
      }
    }
    return map;
  };

  // Основен верифициран формат: (uniqueId, varOffset, fieldType)
  const primary = tryParseLayout(false);
  if (primary.size > 0) return primary;

  // Резервен формат при обърнати полета (uniqueId, fieldType, varOffset)
  return tryParseLayout(true);
}

function finalizeTasksAndMetrics(
  rawTasks: RawMppTask[],
  rawDeps: Array<{ id: number; predUid: number; succUid: number; type: DependencyType }>,
  format: 'mpp' | 'xml',
  fallbackProjectName: string,
  explicitProjectDates?: { start?: string | null; finish?: string | null; durationDays?: number }
): ParsedSchedule {
  // Сортираме по orderId възходящо
  const sorted = [...rawTasks].sort((a, b) => a.orderId - b.orderId || a.uniqueId - b.uniqueId);

  let projectName = fallbackProjectName;
  let rootStart = explicitProjectDates?.start ?? null;
  let rootFinish = explicitProjectDates?.finish ?? null;
  let rootDuration = explicitProjectDates?.durationDays ?? 0;
  let removedRootUid: number | null = null;

  // Извличаме проектния summary ред (ID = 0, parentUid = null) като заглавие на проекта, ако има реални задачи след него
  const zeroIdx = sorted.findIndex(
    (t) => t.orderId === 0 && t.parentUid === null && (t.isSummary || sorted.length > 1)
  );
  if (zeroIdx >= 0 && sorted.length > 1) {
    const rootTask = sorted[zeroIdx];
    if (rootTask.name) projectName = rootTask.name;
    if (rootTask.start && !rootStart) rootStart = rootTask.start;
    if (rootTask.finish && !rootFinish) rootFinish = rootTask.finish;
    if (rootTask.durationDays > 0 && !rootDuration) rootDuration = rootTask.durationDays;
    removedRootUid = rootTask.uniqueId;
    sorted.splice(zeroIdx, 1);
  }

  // Пренасочваме преките деца на премахнатия root0 да станат top-level (parentUid = null)
  const working = sorted.map((t) => ({
    ...t,
    parentUid: t.parentUid === removedRootUid ? null : t.parentUid,
  }));

  const byUid = new Map<number, (typeof working)[number]>();
  for (const t of working) {
    byUid.set(t.uniqueId, t);
  }

  // Рекурсивно изчисляване на outlineLevel чрез parentUid с защита от цикли
  const depthCache = new Map<number, number>();
  const computeDepth = (uid: number, visiting = new Set<number>()): number => {
    const cached = depthCache.get(uid);
    if (cached !== undefined) return cached;
    const node = byUid.get(uid);
    if (!node || node.parentUid === null || !byUid.has(node.parentUid) || visiting.has(uid)) {
      depthCache.set(uid, 0);
      return 0;
    }
    visiting.add(uid);
    const depth = 1 + computeDepth(node.parentUid, visiting);
    visiting.delete(uid);
    depthCache.set(uid, depth);
    return depth;
  };

  // Автоматично изчисляване на WBS номера (1, 1.1, 1.1.1...)
  const wbsCounters: number[] = [];
  const tasks: ScheduleTask[] = working.map((t, index) => {
    const outlineLevel = computeDepth(t.uniqueId);
    while (wbsCounters.length <= outlineLevel) wbsCounters.push(0);
    wbsCounters[outlineLevel] += 1;
    for (let lvl = outlineLevel + 1; lvl < wbsCounters.length; lvl++) {
      wbsCounters[lvl] = 0;
    }
    const wbs = wbsCounters.slice(0, outlineLevel + 1).join('.');

    // Поправяме parentUid ако сочи към несъществуващ родител
    const normalizedParent =
      t.parentUid !== null && byUid.has(t.parentUid) ? t.parentUid : null;

    return {
      taskNumber: index + 1,
      orderId: t.orderId,
      uniqueId: t.uniqueId,
      wbs,
      name: t.name || `Дейност #${t.orderId || index + 1}`,
      durationDays: round2(t.durationDays),
      start: t.start,
      finish: t.finish,
      earlyStart: t.earlyStart,
      earlyFinish: t.earlyFinish,
      lateStart: t.lateStart,
      lateFinish: t.lateFinish,
      isSummary: t.isSummary,
      isMilestone: t.isMilestone,
      isCritical: t.isCritical,
      parentUid: normalizedParent,
      outlineLevel,
      predecessors: [],
      percentComplete: clampPct(t.percentComplete ?? 0),
    };
  });

  // Свързване на зависимостите по uniqueId
  const taskByUid = new Map<number, ScheduleTask>();
  for (const task of tasks) {
    taskByUid.set(task.uniqueId, task);
  }

  // Ако обобщаваща фаза (isSummary) няма записани дати или процент, изчисляваме ги от подзадачите ѝ
  const childrenByParent = new Map<number, ScheduleTask[]>();
  for (const task of tasks) {
    if (task.parentUid !== null) {
      const list = childrenByParent.get(task.parentUid) ?? [];
      list.push(task);
      childrenByParent.set(task.parentUid, list);
    }
  }
  const rollupDates = (
    uid: number,
    visited = new Set<number>()
  ): { min: number; max: number; weightedPct: number; totalWeight: number } => {
    const node = taskByUid.get(uid);
    if (!node || visited.has(uid)) {
      return {
        min: Number.POSITIVE_INFINITY,
        max: Number.NEGATIVE_INFINITY,
        weightedPct: 0,
        totalWeight: 0,
      };
    }
    visited.add(uid);
    let min = node.start ? new Date(node.start).getTime() : Number.POSITIVE_INFINITY;
    let max = node.finish ? new Date(node.finish).getTime() : Number.NEGATIVE_INFINITY;
    const kids = childrenByParent.get(uid) ?? [];
    if (kids.length === 0) {
      const w = Math.max(1, node.durationDays || 1);
      return { min, max, weightedPct: (node.percentComplete ?? 0) * w, totalWeight: w };
    }
    let weightedPct = 0;
    let totalWeight = 0;
    for (const k of kids) {
      const sub = rollupDates(k.uniqueId, visited);
      if (sub.min < min) min = sub.min;
      if (sub.max > max) max = sub.max;
      weightedPct += sub.weightedPct;
      totalWeight += sub.totalWeight;
    }
    if (node.isSummary) {
      if (!node.start && Number.isFinite(min)) node.start = new Date(min).toISOString();
      if (!node.finish && Number.isFinite(max)) node.finish = new Date(max).toISOString();
      if ((node.percentComplete ?? 0) === 0 && totalWeight > 0) {
        node.percentComplete = clampPct(weightedPct / totalWeight);
      }
    }
    return { min, max, weightedPct, totalWeight };
  };
  for (const task of tasks) {
    if (task.isSummary) {
      rollupDates(task.uniqueId);
    }
  }

  const seenDeps = new Set<string>();
  const dependencies: ScheduleDependency[] = [];
  for (const dep of rawDeps) {
    if (dep.predUid === dep.succUid) continue;
    const pred = taskByUid.get(dep.predUid);
    const succ = taskByUid.get(dep.succUid);
    if (!pred || !succ) continue;
    const key = `${dep.predUid}->${dep.succUid}:${dep.type}`;
    if (seenDeps.has(key)) continue;
    seenDeps.add(key);

    dependencies.push({
      id: dep.id,
      predUid: dep.predUid,
      succUid: dep.succUid,
      type: dep.type,
    });
    succ.predecessors.push({
      predUid: dep.predUid,
      predTaskNumber: pred.taskNumber,
      type: dep.type,
    });
  }

  // Изчисляване на общия период (min start / max finish)
  let minStartMs = Number.POSITIVE_INFINITY;
  let maxFinishMs = Number.NEGATIVE_INFINITY;
  for (const t of tasks) {
    if (t.start) {
      const ms = new Date(t.start).getTime();
      if (!Number.isNaN(ms) && ms < minStartMs) minStartMs = ms;
    }
    if (t.finish) {
      const ms = new Date(t.finish).getTime();
      if (!Number.isNaN(ms) && ms > maxFinishMs) maxFinishMs = ms;
    }
  }

  const startDate =
    Number.isFinite(minStartMs) ? new Date(minStartMs).toISOString() : rootStart;
  const finishDate =
    Number.isFinite(maxFinishMs) ? new Date(maxFinishMs).toISOString() : rootFinish;

  const totalDurationDays =
    rootDuration > 0
      ? round2(rootDuration)
      : countWorkingDaysInclusive(startDate, finishDate);

  const summaryCount = tasks.filter((t) => t.isSummary).length;
  const milestoneCount = tasks.filter((t) => t.isMilestone).length;
  const criticalCount = tasks.filter((t) => t.isCritical).length;

  return {
    projectName,
    format,
    startDate,
    finishDate,
    totalDurationDays,
    taskCount: tasks.length,
    summaryCount,
    milestoneCount,
    criticalCount,
    tasks,
    dependencies,
  };
}

/**
 * 100% client-side парсер за Microsoft Project `.mpp` файлове (MPP14: 2010–2024).
 */
export function parseMppBuffer(
  buffer: ArrayBuffer,
  fallbackFileName?: string
): ParsedSchedule {
  if (!buffer || buffer.byteLength < 512) {
    throw new MppParseError(
      'Избраният .mpp файл е празен или повреден. Проверете файла или го експортирайте от MS Project като XML (.xml).'
    );
  }

  let container: CFB.CFB$Container;
  try {
    container = CFB.read(new Uint8Array(buffer), { type: 'array' });
  } catch {
    throw new MppParseError(
      'Файлът не е валиден Microsoft Project (.mpp) контейнер — проверете дали не е защитен с парола или го експортирайте от MS Project като XML (.xml).'
    );
  }

  // Проверка за криптиран / защитен с парола контейнер
  const isEncrypted = container.FullPaths.some((p) =>
    /encryptioninfo|encryptedpackage/i.test(p)
  );
  if (isEncrypted) {
    throw new MppParseError(
      'Файлът е защитен с парола и не може да бъде разчетен директно. Премахнете паролата или го експортирайте от MS Project като XML (.xml).'
    );
  }

  const fixedMeta = findStreamBySuffix(container, 'TBkndTask/FixedMeta');
  const fixedData = findStreamBySuffix(container, 'TBkndTask/FixedData');
  const varMeta = findStreamBySuffix(container, 'TBkndTask/VarMeta');
  const var2Data = findStreamBySuffix(container, 'TBkndTask/Var2Data');
  const consFixedMeta = findStreamBySuffix(container, 'TBkndCons/FixedMeta');
  const consFixedData = findStreamBySuffix(container, 'TBkndCons/FixedData');

  if (!fixedMeta || !fixedData || fixedMeta.length < 16) {
    throw new MppParseError(
      'Файлът не можа да бъде разчетен директно — проверете дали не е защитен с парола или по-стара/неподдържана версия на .mpp, или го експортирайте от MS Project като XML (.xml).'
    );
  }

  // 1) Имена на задачите по uniqueId от VarMeta + Var2Data
  const varMap = parseVarMetaAndData(varMeta, var2Data);

  // 2) Задачи от FixedMeta + FixedData
  const fmView = makeDataView(fixedMeta);
  const fdView = makeDataView(fixedData);
  const fmCount = fmView.getUint32(8, true);

  if (fmCount === 0) {
    throw new MppParseError(
      'Във файла не бяха открити задачи. Проверете дали линейният график съдържа дейности или го експортирайте като MS Project XML (.xml).'
    );
  }

  const fmRecSize = Math.floor((fixedMeta.length - 16) / fmCount);
  if (fmRecSize < 8) {
    throw new MppParseError(
      'Неподдържана структура на таблицата със задачи в .mpp файла. Експортирайте графика от MS Project във формат XML (.xml).'
    );
  }

  const offsets: number[] = [];
  for (let i = 0; i < fmCount; i++) {
    const metaPos = 16 + i * fmRecSize + 4;
    if (metaPos + 4 > fixedMeta.length) break;
    offsets.push(fmView.getUint32(metaPos, true));
  }

  // Сортирани валидни офсети за резервно определяне на края при немонотонни изтрити записи
  const sortedValidOffsets = offsets
    .filter((o) => o < fixedData.length)
    .sort((a, b) => a - b);

  const rawTasks: RawMppTask[] = [];
  for (let i = 0; i < offsets.length; i++) {
    const startOff = offsets[i];
    if (startOff >= fixedData.length) continue;

    let endOff = i + 1 < offsets.length ? offsets[i + 1] : fixedData.length;
    if (endOff <= startOff || endOff > fixedData.length) {
      const nextBigger = sortedValidOffsets.find((o) => o > startOff);
      endOff = nextBigger ?? fixedData.length;
    }

    const recLen = endOff - startOff;
    if (recLen < 160 || startOff + 144 > fixedData.length) continue;

    const orderId = fdView.getUint32(startOff + 0, true);
    if (orderId >= 0xffff0000) continue;

    const uniqueId = fdView.getUint32(startOff + 4, true);
    if (uniqueId >= 0xffff0000) continue;

    const durationRaw = fdView.getUint32(startOff + 84, true);
    const startRaw = fdView.getUint32(startOff + 96, true);
    const finishRaw = fdView.getUint32(startOff + 100, true);
    const earlyStartRaw = fdView.getUint32(startOff + 104, true);
    const earlyFinishRaw = fdView.getUint32(startOff + 108, true);
    const lateStartRaw = fdView.getUint32(startOff + 112, true);
    const lateFinishRaw = fdView.getUint32(startOff + 116, true);
    const isSummary = fdView.getUint16(startOff + 140, true) === 1;
    const parentUidRaw = fdView.getUint16(startOff + 142, true);
    const parentUid = parentUidRaw === 0xffff ? null : parentUidRaw;

    const start = decodeMppTimestamp(startRaw);
    const finish = decodeMppTimestamp(finishRaw);
    const earlyStart = decodeMppTimestamp(earlyStartRaw);
    const earlyFinish = decodeMppTimestamp(earlyFinishRaw);
    const lateStart = decodeMppTimestamp(lateStartRaw);
    const lateFinish = decodeMppTimestamp(lateFinishRaw);
    const name = varMap.get(uniqueId)?.name ?? '';

    // Пропускаме напълно празни вътрешни редове без име, дати и продължителност
    if (!name && !start && !finish && durationRaw === 0) continue;

    const isMilestone = durationRaw === 0 && !isSummary;
    const isCritical =
      earlyFinishRaw === lateFinishRaw &&
      earlyFinishRaw !== 0 &&
      earlyFinishRaw !== 0xffffffff &&
      !isSummary;

    rawTasks.push({
      orderId,
      uniqueId,
      name,
      durationRaw,
      durationDays: round2(durationRaw / 4800),
      start,
      finish,
      earlyStart,
      earlyFinish,
      lateStart,
      lateFinish,
      isSummary,
      isMilestone,
      isCritical,
      parentUid,
      percentComplete: 0,
    });
  }

  if (rawTasks.length === 0) {
    throw new MppParseError(
      'Файлът не можа да бъде разчетен директно — не бяха намерени валидни дейности (проверете дали не е защитен с парола или по-стара версия на MS Project, или го експортирайте като XML).'
    );
  }

  // 3) Зависимости от TBkndCons/FixedData (20 байта: consId, predUid, succUid, typeAndLag, flags)
  const rawDeps: Array<{
    id: number;
    predUid: number;
    succUid: number;
    type: DependencyType;
  }> = [];

  if (consFixedData && consFixedData.length >= 20) {
    const cdView = makeDataView(consFixedData);
    const consOffsets: number[] = [];

    if (consFixedMeta && consFixedMeta.length >= 16) {
      const cmView = makeDataView(consFixedMeta);
      const cmCount = cmView.getUint32(8, true);
      if (cmCount > 0) {
        const cmRecSize = Math.floor((consFixedMeta.length - 16) / cmCount);
        if (cmRecSize >= 8) {
          for (let i = 0; i < cmCount; i++) {
            const pos = 16 + i * cmRecSize + 4;
            if (pos + 4 <= consFixedMeta.length) {
              const off = cmView.getUint32(pos, true);
              if (off + 20 <= consFixedData.length) consOffsets.push(off);
            }
          }
        }
      }
    }

    const iterateOffsets =
      consOffsets.length > 0
        ? consOffsets
        : Array.from(
            { length: Math.floor(consFixedData.length / 20) },
            (_, idx) => idx * 20
          );

    for (const off of iterateOffsets) {
      if (off + 20 > consFixedData.length) continue;
      const consId = cdView.getUint32(off + 0, true);
      if (consId >= 0xffff0000) continue;
      const predUid = cdView.getUint32(off + 4, true);
      const succUid = cdView.getUint32(off + 8, true);
      const typeAndLag = cdView.getUint32(off + 12, true);
      const depType = DEP_TYPE_MAP[typeAndLag & 0xffff];
      if (!depType) continue;

      rawDeps.push({
        id: consId,
        predUid,
        succUid,
        type: depType,
      });
    }
  }

  return finalizeTasksAndMetrics(
    rawTasks,
    rawDeps,
    'mpp',
    stripFileExt(fallbackFileName)
  );
}

/**
 * Преобразува MS Project ISO 8601 duration (напр. `PT40H0M0S`, `PT8H30M0S`, `P5D`) в работни дни (8ч = 1 ден).
 */
export function parseIsoDurationToWorkDays(iso?: string | null): number {
  if (!iso) return 0;
  const s = iso.trim().toUpperCase();
  if (!s) return 0;
  const m = s.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const minutes = Number(m[3] || 0);
  const seconds = Number(m[4] || 0);
  const totalHours = days * 8 + hours + minutes / 60 + seconds / 3600;
  return round2(totalHours / 8);
}

function normalizeXmlDate(val?: string | null): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const hasTz = /[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed);
  const dt = new Date(hasTz ? trimmed : `${trimmed}Z`);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlTagText(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? unescapeXml(m[1].trim()) : '';
}

/**
 * Парсер за MS Project XML (`.xml`) чрез браузърния `DOMParser` (с чист резервен парсер в Node).
 */
export function parseMsProjectXml(
  xmlText: string,
  fallbackFileName?: string
): ParsedSchedule {
  if (!xmlText || !xmlText.includes('<')) {
    throw new MppParseError(
      'Избраният XML файл е празен или невалиден. Експортирайте линейния график от Microsoft Project във формат XML (.xml).'
    );
  }

  let projectName = stripFileExt(fallbackFileName);
  let explicitStart: string | null = null;
  let explicitFinish: string | null = null;

  interface XmlParsedTaskRow {
    orderId: number;
    uniqueId: number;
    name: string;
    outlineLevel: number;
    durationDays: number;
    start: string | null;
    finish: string | null;
    earlyStart: string | null;
    earlyFinish: string | null;
    lateStart: string | null;
    lateFinish: string | null;
    isSummary: boolean;
    isMilestone: boolean;
    isCritical: boolean;
    percentComplete: number;
    preds: Array<{ predUid: number; type: DependencyType }>;
  }

  const parsedRows: XmlParsedTaskRow[] = [];

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.getElementsByTagName('parsererror')[0];
    if (parseErr) {
      throw new MppParseError(
        'XML файлът съдържа синтактична грешка и не може да бъде прочетен.'
      );
    }

    const projectEl = doc.getElementsByTagName('Project')[0];
    if (!projectEl) {
      throw new MppParseError(
        'XML файлът не е валиден експорт от Microsoft Project (липсва елемент <Project>).'
      );
    }

    const directChildText = (parent: Element, tagName: string): string => {
      for (let i = 0; i < parent.children.length; i++) {
        const ch = parent.children[i];
        if (ch.localName === tagName || ch.tagName === tagName) {
          return (ch.textContent || '').trim();
        }
      }
      return '';
    };

    const xmlTitle =
      directChildText(projectEl, 'Title') || directChildText(projectEl, 'Name');
    if (xmlTitle) projectName = stripFileExt(xmlTitle);
    explicitStart = normalizeXmlDate(directChildText(projectEl, 'StartDate'));
    explicitFinish = normalizeXmlDate(directChildText(projectEl, 'FinishDate'));

    const tasksContainer = projectEl.getElementsByTagName('Tasks')[0];
    const taskEls = tasksContainer
      ? Array.from(tasksContainer.getElementsByTagName('Task'))
      : Array.from(doc.getElementsByTagName('Task'));

    for (const el of taskEls) {
      const uidStr = directChildText(el, 'UID');
      const idStr = directChildText(el, 'ID');
      const uniqueId = Number(uidStr);
      const orderId = Number(idStr);
      if (Number.isNaN(uniqueId) || Number.isNaN(orderId)) continue;

      const name = directChildText(el, 'Name');
      const isNull = directChildText(el, 'IsNull') === '1';
      if (isNull) continue;

      const outlineLevel = Math.max(0, Number(directChildText(el, 'OutlineLevel') || 0));
      const durationDays = parseIsoDurationToWorkDays(directChildText(el, 'Duration'));
      const start = normalizeXmlDate(directChildText(el, 'Start'));
      const finish = normalizeXmlDate(directChildText(el, 'Finish'));
      const earlyStart = normalizeXmlDate(directChildText(el, 'EarlyStart'));
      const earlyFinish = normalizeXmlDate(directChildText(el, 'EarlyFinish'));
      const lateStart = normalizeXmlDate(directChildText(el, 'LateStart'));
      const lateFinish = normalizeXmlDate(directChildText(el, 'LateFinish'));
      const isSummary = directChildText(el, 'Summary') === '1';
      const isMilestone =
        directChildText(el, 'Milestone') === '1' || (durationDays === 0 && !isSummary);
      const isCritical =
        !isSummary &&
        (directChildText(el, 'Critical') === '1' ||
          Boolean(earlyFinish && lateFinish && earlyFinish === lateFinish));
      const percentComplete = clampPct(
        Number(
          directChildText(el, 'PercentComplete') ||
            directChildText(el, 'PercentWorkComplete') ||
            0
        )
      );

      if (!name && !start && !finish && durationDays === 0) continue;

      const preds: Array<{ predUid: number; type: DependencyType }> = [];
      const predEls = Array.from(el.getElementsByTagName('PredecessorLink'));
      for (const pEl of predEls) {
        const predUid = Number(directChildText(pEl, 'PredecessorUID'));
        const typeNum = Number(directChildText(pEl, 'Type') || '1');
        const depType = DEP_TYPE_MAP[typeNum] ?? 'FS';
        if (!Number.isNaN(predUid)) {
          preds.push({ predUid, type: depType });
        }
      }

      parsedRows.push({
        orderId,
        uniqueId,
        name,
        outlineLevel,
        durationDays,
        start,
        finish,
        earlyStart,
        earlyFinish,
        lateStart,
        lateFinish,
        isSummary,
        isMilestone,
        isCritical,
        percentComplete,
        preds,
      });
    }
  } else {
    // Резервен чист парсер за тестова среда в Node (без DOMParser)
    if (!/<Project[\s>]/i.test(xmlText)) {
      throw new MppParseError(
        'XML файлът не е валиден експорт от Microsoft Project (липсва елемент <Project>).'
      );
    }
    const headerPart = xmlText.split(/<Tasks[\s>]/i)[0] || xmlText;
    const xmlTitle =
      extractXmlTagText(headerPart, 'Title') || extractXmlTagText(headerPart, 'Name');
    if (xmlTitle) projectName = stripFileExt(xmlTitle);
    explicitStart = normalizeXmlDate(extractXmlTagText(headerPart, 'StartDate'));
    explicitFinish = normalizeXmlDate(extractXmlTagText(headerPart, 'FinishDate'));

    const taskRegex = /<Task\b[^>]*>([\s\S]*?)<\/Task>/gi;
    let m: RegExpExecArray | null;
    while ((m = taskRegex.exec(xmlText)) !== null) {
      const block = m[1];
      if (extractXmlTagText(block, 'IsNull') === '1') continue;
      const uniqueId = Number(extractXmlTagText(block, 'UID'));
      const orderId = Number(extractXmlTagText(block, 'ID'));
      if (Number.isNaN(uniqueId) || Number.isNaN(orderId)) continue;

      const name = extractXmlTagText(block, 'Name');
      const outlineLevel = Math.max(0, Number(extractXmlTagText(block, 'OutlineLevel') || 0));
      const durationDays = parseIsoDurationToWorkDays(extractXmlTagText(block, 'Duration'));
      const start = normalizeXmlDate(extractXmlTagText(block, 'Start'));
      const finish = normalizeXmlDate(extractXmlTagText(block, 'Finish'));
      const earlyStart = normalizeXmlDate(extractXmlTagText(block, 'EarlyStart'));
      const earlyFinish = normalizeXmlDate(extractXmlTagText(block, 'EarlyFinish'));
      const lateStart = normalizeXmlDate(extractXmlTagText(block, 'LateStart'));
      const lateFinish = normalizeXmlDate(extractXmlTagText(block, 'LateFinish'));
      const isSummary = extractXmlTagText(block, 'Summary') === '1';
      const isMilestone =
        extractXmlTagText(block, 'Milestone') === '1' ||
        (durationDays === 0 && !isSummary);
      const isCritical =
        !isSummary &&
        (extractXmlTagText(block, 'Critical') === '1' ||
          Boolean(earlyFinish && lateFinish && earlyFinish === lateFinish));
      const percentComplete = clampPct(
        Number(
          extractXmlTagText(block, 'PercentComplete') ||
            extractXmlTagText(block, 'PercentWorkComplete') ||
            0
        )
      );

      if (!name && !start && !finish && durationDays === 0) continue;

      const preds: Array<{ predUid: number; type: DependencyType }> = [];
      const predRegex = /<PredecessorLink\b[^>]*>([\s\S]*?)<\/PredecessorLink>/gi;
      let pm: RegExpExecArray | null;
      while ((pm = predRegex.exec(block)) !== null) {
        const predUid = Number(extractXmlTagText(pm[1], 'PredecessorUID'));
        const typeNum = Number(extractXmlTagText(pm[1], 'Type') || '1');
        const depType = DEP_TYPE_MAP[typeNum] ?? 'FS';
        if (!Number.isNaN(predUid)) {
          preds.push({ predUid, type: depType });
        }
      }

      parsedRows.push({
        orderId,
        uniqueId,
        name,
        outlineLevel,
        durationDays,
        start,
        finish,
        earlyStart,
        earlyFinish,
        lateStart,
        lateFinish,
        isSummary,
        isMilestone,
        isCritical,
        percentComplete,
        preds,
      });
    }
  }

  if (parsedRows.length === 0) {
    throw new MppParseError(
      'В XML файла не бяха открити задачи (<Task>). Проверете дали файлът е експортиран от Microsoft Project.'
    );
  }

  // Възстановяваме parentUid от OutlineLevel стека (подредени по orderId)
  const ordered = [...parsedRows].sort((a, b) => a.orderId - b.orderId);
  const stack: Array<{ level: number; uniqueId: number }> = [];
  const rawTasks: RawMppTask[] = [];
  const rawDeps: Array<{
    id: number;
    predUid: number;
    succUid: number;
    type: DependencyType;
  }> = [];
  let depSeq = 1;

  for (const row of ordered) {
    while (stack.length > 0 && stack[stack.length - 1].level >= row.outlineLevel) {
      stack.pop();
    }
    const parentUid = stack.length > 0 ? stack[stack.length - 1].uniqueId : null;
    stack.push({ level: row.outlineLevel, uniqueId: row.uniqueId });

    rawTasks.push({
      orderId: row.orderId,
      uniqueId: row.uniqueId,
      name: row.name,
      durationRaw: Math.round(row.durationDays * 4800),
      durationDays: row.durationDays,
      start: row.start,
      finish: row.finish,
      earlyStart: row.earlyStart,
      earlyFinish: row.earlyFinish,
      lateStart: row.lateStart,
      lateFinish: row.lateFinish,
      isSummary: row.isSummary,
      isMilestone: row.isMilestone,
      isCritical: row.isCritical,
      parentUid,
      percentComplete: row.percentComplete,
    });

    for (const p of row.preds) {
      rawDeps.push({
        id: depSeq++,
        predUid: p.predUid,
        succUid: row.uniqueId,
        type: p.type,
      });
    }
  }

  return finalizeTasksAndMetrics(rawTasks, rawDeps, 'xml', projectName, {
    start: explicitStart,
    finish: explicitFinish,
  });
}

/**
 * Унифицирано разчитане на качен `.mpp` или `.xml` файл в браузъра.
 */
export async function parseScheduleFile(file: File): Promise<ParsedSchedule> {
  const lower = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  const header = new Uint8Array(buffer.slice(0, 8));
  const isOleCfb =
    header.length >= 4 &&
    header[0] === 0xd0 &&
    header[1] === 0xcf &&
    header[2] === 0x11 &&
    header[3] === 0xe0;

  if (lower.endsWith('.xml') || (!isOleCfb && !lower.endsWith('.mpp'))) {
    const text = new TextDecoder('utf-8').decode(buffer);
    if (text.trimStart().startsWith('<')) {
      return parseMsProjectXml(text, file.name);
    }
  }

  if (lower.endsWith('.mpp') || isOleCfb) {
    return parseMppBuffer(buffer, file.name);
  }

  throw new MppParseError(
    'Неподдържан формат на файла. Поддържат се Microsoft Project (.mpp) и MS Project XML (.xml).'
  );
}

// ============================================================================
// ARTEKS ERP INTERACTIVE GANTT EXTENSIONS (PHASE 3)
// ============================================================================

export type GanttZoomScale = 'days' | 'weeks' | 'months' | 'quarters' | 'fit';

export type ScheduleQuickFilter =
  | 'all'
  | 'active_week'
  | 'next_14d'
  | 'at_risk'
  | 'critical';

export interface ErpMsProjectScheduleRecord extends ParsedSchedule {
  id: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  fileName: string;
  uploadedAt: string;
  uploadedBy: string;
  notes?: string;
  isDemoSeed?: boolean;
}

export interface TaskRiskStatus {
  effectiveProgressPct: number;
  isCompleted: boolean;
  isOverdue: boolean;
  isNotStartedLate: boolean;
  isAtRisk: boolean;
  isActiveThisWeek: boolean;
  isNext14Days: boolean;
  override?: ErpTaskProgressOverride;
}

export function startOfUtcDayMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Локалната календарна дата на компютъра, нормализирана до UTC полунощ за съвпадение с Гант скалата */
export function localTodayUtcDayMs(nowDate: Date = new Date()): number {
  return Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
}

export function fmtLocalDateBg(dt: Date = new Date()): string {
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function fmtScheduleDateBg(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function scheduleProgressKey(scheduleId: string, taskUid: number): string {
  return `${scheduleId}::${taskUid}`;
}

/**
 * Изчислява ефективния прогрес (`0..100`) и рисковите флагове за всяка задача,
 * като комбинира `.mpp/.xml` базовия процент с полевите отчети (`scheduleTaskProgress`)
 * и автоматично обобщава процента на родителските WBS етапи.
 */
export function computeScheduleTaskStatusMap(
  tasks: ScheduleTask[],
  scheduleId: string,
  overrides: Record<string, ErpTaskProgressOverride> = {},
  nowDate: Date = new Date()
): Map<number, TaskRiskStatus> {
  const todayMs = localTodayUtcDayMs(nowDate);
  const dow = new Date(todayMs).getUTCDay();
  const offsetToMon = dow === 0 ? -6 : 1 - dow;
  const weekStartMs = todayMs + offsetToMon * MS_PER_DAY;
  const weekEndMs = weekStartMs + 6 * MS_PER_DAY;
  const next14EndMs = todayMs + 14 * MS_PER_DAY;

  const pctByUid = new Map<number, number>();
  const childrenByParent = new Map<number, ScheduleTask[]>();

  for (const t of tasks) {
    const ov = overrides[scheduleProgressKey(scheduleId, t.uniqueId)];
    pctByUid.set(t.uniqueId, clampPct(ov ? ov.percentComplete : (t.percentComplete ?? 0)));
    if (t.parentUid !== null) {
      const list = childrenByParent.get(t.parentUid) ?? [];
      list.push(t);
      childrenByParent.set(t.parentUid, list);
    }
  }

  // Обобщаване на процента нагоре към summary групите, когато имат дъщерни задачи с отчет
  const rolledPctCache = new Map<number, number>();
  const getRolledPct = (task: ScheduleTask, visiting = new Set<number>()): number => {
    const cached = rolledPctCache.get(task.uniqueId);
    if (cached !== undefined) return cached;
    const kids = childrenByParent.get(task.uniqueId) ?? [];
    if (!task.isSummary || kids.length === 0 || visiting.has(task.uniqueId)) {
      const leafVal = pctByUid.get(task.uniqueId) ?? 0;
      rolledPctCache.set(task.uniqueId, leafVal);
      return leafVal;
    }
    visiting.add(task.uniqueId);
    let weighted = 0;
    let totalW = 0;
    for (const k of kids) {
      const w = Math.max(1, k.durationDays || 1);
      weighted += getRolledPct(k, visiting) * w;
      totalW += w;
    }
    visiting.delete(task.uniqueId);
    const ov = overrides[scheduleProgressKey(scheduleId, task.uniqueId)];
    const val = ov ? clampPct(ov.percentComplete) : totalW > 0 ? clampPct(weighted / totalW) : 0;
    rolledPctCache.set(task.uniqueId, val);
    return val;
  };

  const out = new Map<number, TaskRiskStatus>();
  for (const t of tasks) {
    const ov = overrides[scheduleProgressKey(scheduleId, t.uniqueId)];
    const effectiveProgressPct = getRolledPct(t);
    const sIso = t.start || t.finish;
    const fIso = t.finish || t.start;
    const sMs = sIso ? startOfUtcDayMs(new Date(sIso).getTime()) : NaN;
    const fMs = fIso ? startOfUtcDayMs(new Date(fIso).getTime()) : NaN;
    const validDates = Number.isFinite(sMs) && Number.isFinite(fMs);

    const isCompleted = effectiveProgressPct >= 100;
    const isOverdue = !t.isSummary && validDates && fMs < todayMs && !isCompleted;
    const isNotStartedLate =
      !t.isSummary && !t.isMilestone && validDates && sMs <= todayMs && effectiveProgressPct === 0;
    const isAtRisk = isOverdue || isNotStartedLate;
    const isActiveThisWeek = validDates && sMs <= weekEndMs && fMs >= weekStartMs;
    const isNext14Days =
      validDates &&
      !isCompleted &&
      ((sMs >= todayMs && sMs <= next14EndMs) || (sMs <= todayMs && fMs >= todayMs));

    out.set(t.uniqueId, {
      effectiveProgressPct,
      isCompleted,
      isOverdue,
      isNotStartedLate,
      isAtRisk,
      isActiveThisWeek,
      isNext14Days,
      override: ov,
    });
  }

  return out;
}

export function evaluateTaskRiskStatus(
  task: ScheduleTask,
  effectiveProgressOrOverride: number | ErpTaskProgressOverride | undefined,
  nowDate: Date = new Date()
): TaskRiskStatus {
  const pct =
    typeof effectiveProgressOrOverride === 'number'
      ? effectiveProgressOrOverride
      : effectiveProgressOrOverride
      ? effectiveProgressOrOverride.percentComplete
      : (task.percentComplete ?? 0);
  const override =
    typeof effectiveProgressOrOverride === 'object' ? effectiveProgressOrOverride : undefined;
  const syntheticMap = computeScheduleTaskStatusMap(
    [{ ...task, percentComplete: clampPct(pct) }],
    '__single__',
    override ? { [scheduleProgressKey('__single__', task.uniqueId)]: override } : {},
    nowDate
  );
  return (
    syntheticMap.get(task.uniqueId) || {
      effectiveProgressPct: clampPct(pct),
      isCompleted: clampPct(pct) >= 100,
      isOverdue: false,
      isNotStartedLate: false,
      isAtRisk: false,
      isActiveThisWeek: false,
      isNext14Days: false,
      override,
    }
  );
}

/**
 * Филтрира задачите по 1-клик ТР филтър + търсене по текст/WBS, като запазва
 * родителските summary етапи за запазване на WBS йерархията.
 */
export function filterScheduleTasks(
  tasks: ScheduleTask[],
  options: {
    scheduleId?: string;
    quickFilter: ScheduleQuickFilter;
    search?: string;
    overrides?: Record<string, ErpTaskProgressOverride>;
    collapsedUids?: Set<number>;
    nowDate?: Date;
  }
): ScheduleTask[] {
  const {
    scheduleId = '__default__',
    quickFilter,
    search = '',
    overrides = {},
    collapsedUids,
    nowDate = new Date(),
  } = options;

  const statusMap = computeScheduleTaskStatusMap(tasks, scheduleId, overrides, nowDate);
  const byUid = new Map<number, ScheduleTask>();
  for (const t of tasks) byUid.set(t.uniqueId, t);

  const q = search.trim().toLowerCase();
  const hasFilter = quickFilter !== 'all' || q.length > 0;

  let allowedUids: Set<number> | null = null;
  if (hasFilter) {
    allowedUids = new Set<number>();
    for (const t of tasks) {
      const st = statusMap.get(t.uniqueId);
      const matchText =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.wbs.toLowerCase().includes(q) ||
        String(t.taskNumber) === q;

      if (!matchText) continue;

      let matchQuick = true;
      if (quickFilter === 'active_week') {
        matchQuick = !t.isSummary && Boolean(st?.isActiveThisWeek);
      } else if (quickFilter === 'next_14d') {
        matchQuick = !t.isSummary && Boolean(st?.isNext14Days);
      } else if (quickFilter === 'at_risk') {
        matchQuick = !t.isSummary && Boolean(st?.isAtRisk);
      } else if (quickFilter === 'critical') {
        matchQuick = !t.isSummary && t.isCritical;
      }

      if (matchQuick) {
        allowedUids.add(t.uniqueId);
        let curParent = t.parentUid;
        let guard = 0;
        while (curParent !== null && guard < 30) {
          allowedUids.add(curParent);
          curParent = byUid.get(curParent)?.parentUid ?? null;
          guard++;
        }
      }
    }
  }

  const out: ScheduleTask[] = [];
  for (const t of tasks) {
    if (allowedUids && !allowedUids.has(t.uniqueId)) continue;

    if (!hasFilter && collapsedUids && collapsedUids.size > 0) {
      let hidden = false;
      let curParent = t.parentUid;
      let guard = 0;
      while (curParent !== null && guard < 30) {
        if (collapsedUids.has(curParent)) {
          hidden = true;
          break;
        }
        curParent = byUid.get(curParent)?.parentUid ?? null;
        guard++;
      }
      if (hidden) continue;
    }

    out.push(t);
  }
  return out;
}

/**
 * Изчислява хоризонталната позиция на днешната дата („ДНЕС“) и автоматичния скрол:
 * - Когато днешната дата попада във времевия диапазон на графика, позиционира „ДНЕС“
 *   на ~27% (25–30%) от левия край на Гант панела.
 * - Когато днешната дата е извън границите (архивен или бъдещ график), насочва към
 *   първата активна/критична задача, без да хвърля грешка.
 */
export function computeTodayScrollPosition(params: {
  timelineStartMs: number;
  timelineEndMs: number;
  pxPerDay: number;
  viewportWidth: number;
  tasks: ScheduleTask[];
  statusMap?: Map<number, TaskRiskStatus>;
  nowDate?: Date;
}): {
  inRange: boolean;
  todayX: number | null;
  scrollLeft: number;
  focusedOnToday: boolean;
  fallbackTaskUid?: number;
} {
  const {
    timelineStartMs,
    timelineEndMs,
    pxPerDay,
    viewportWidth,
    tasks,
    statusMap,
    nowDate = new Date(),
  } = params;

  const todayMs = localTodayUtcDayMs(nowDate);
  const safeViewport = Math.max(320, viewportWidth || 800);

  if (todayMs >= timelineStartMs && todayMs <= timelineEndMs) {
    const todayX = ((todayMs - timelineStartMs) / MS_PER_DAY) * pxPerDay;
    const scrollLeft = Math.max(0, Math.round(todayX - safeViewport * 0.27));
    return {
      inRange: true,
      todayX,
      scrollLeft,
      focusedOnToday: true,
    };
  }

  const nonSummary = tasks.filter((t) => !t.isSummary);
  const candidate =
    nonSummary.find(
      (t) => t.isCritical && !(statusMap?.get(t.uniqueId)?.isCompleted ?? (t.percentComplete ?? 0) >= 100)
    ) ||
    nonSummary.find(
      (t) => !(statusMap?.get(t.uniqueId)?.isCompleted ?? (t.percentComplete ?? 0) >= 100)
    ) ||
    nonSummary[0] ||
    tasks[0];

  const refIso = candidate?.start || candidate?.finish;
  let fallbackX = 0;
  if (refIso) {
    const refMs = startOfUtcDayMs(new Date(refIso).getTime());
    if (Number.isFinite(refMs)) {
      fallbackX = ((refMs - timelineStartMs) / MS_PER_DAY) * pxPerDay;
    }
  }

  return {
    inRange: false,
    todayX: null,
    scrollLeft: Math.max(0, Math.round(fallbackX - safeViewport * 0.15)),
    focusedOnToday: false,
    fallbackTaskUid: candidate?.uniqueId,
  };
}

export const AVIGEA_DEMO_SCHEDULE_ID = 'SCH-MPP-AVIGEA-DEMO';

/**
 * Вграден демонстрационен MS Project график „График Авигея (OBJ-003)“,
 * динамично центриран спрямо текущата системна дата (`new Date()`), за да демонстрира
 * веднага „ДНЕС“, „Активни днес / Тази седмица“, „Следващи 14 дни“, „В риск / Просрочени“
 * и „Критичен път“ за реалния обект `SITE-AVIGEA` (`OBJ-003`).
 */
export function buildAvigeaDemoMsProjectSchedule(
  nowDate: Date = new Date()
): ErpMsProjectScheduleRecord {
  const anchorMs = localTodayUtcDayMs(nowDate);
  const shiftIso = (dayOffset: number, hourUtc: number): string => {
    const d = new Date(anchorMs + dayOffset * MS_PER_DAY);
    d.setUTCHours(hourUtc, 0, 0, 0);
    return d.toISOString();
  };

  interface SeedSpec {
    uid: number;
    parentUid: number | null;
    name: string;
    startOffset: number;
    finishOffset: number;
    durationDays: number;
    isSummary?: boolean;
    isMilestone?: boolean;
    isCritical?: boolean;
    percentComplete: number;
    preds?: Array<{ predUid: number; type: DependencyType }>;
  }

  const specs: SeedSpec[] = [
    // Група 1: Сутерен и Фундиране (к. -3.60 м)
    {
      uid: 100,
      parentUid: null,
      name: 'Етап 1: Сутерен и Фундиране (к. -3.60 м · AVG-S01)',
      startOffset: -45,
      finishOffset: -2,
      durationDays: 32,
      isSummary: true,
      percentComplete: 0,
    },
    {
      uid: 101,
      parentUid: 100,
      name: 'Изкоп, укрепване с шпунт и дренажна система к. -3.60',
      startOffset: -45,
      finishOffset: -30,
      durationDays: 12,
      isCritical: true,
      percentComplete: 100,
    },
    {
      uid: 102,
      parentUid: 100,
      name: 'Подложен бетон, армиране и бетониране фундаментна плоча к. -3.60',
      startOffset: -29,
      finishOffset: -15,
      durationDays: 11,
      isCritical: true,
      percentComplete: 100,
      preds: [{ predUid: 101, type: 'FS' }],
    },
    {
      uid: 103,
      parentUid: 100,
      name: 'Акт 7 — Приемане конструкция фундаментна плоча к. -3.60',
      startOffset: -15,
      finishOffset: -15,
      durationDays: 0,
      isMilestone: true,
      isCritical: true,
      percentComplete: 100,
      preds: [{ predUid: 102, type: 'FS' }],
    },
    {
      uid: 104,
      parentUid: 100,
      name: 'Хидроизолация сутерен и XPS цокъл к. -3.60',
      startOffset: -11,
      finishOffset: -2,
      durationDays: 7,
      isCritical: true,
      percentComplete: 70, // Просрочена спрямо ДНЕС (< 100% и finish < днес)
      preds: [{ predUid: 103, type: 'FS' }],
    },

    // Група 2: Партер и Стоманобетонова конструкция
    {
      uid: 200,
      parentUid: null,
      name: 'Етап 2: Носеща конструкция и Партер (кота ±0.00 до +4.20)',
      startOffset: -6,
      finishOffset: 24,
      durationDays: 22,
      isSummary: true,
      percentComplete: 0,
    },
    {
      uid: 201,
      parentUid: 200,
      name: 'Кофраж, армировка и бетониране плоча кота ±0.00 (AVG-P01)',
      startOffset: -4,
      finishOffset: 5,
      durationDays: 8,
      isCritical: true,
      percentComplete: 55, // Активна тази седмица
      preds: [{ predUid: 104, type: 'SS' }],
    },
    {
      uid: 202,
      parentUid: 200,
      name: 'Вертикални шайби и колони Партер · Търговски к. ±0.00',
      startOffset: -1,
      finishOffset: 6,
      durationDays: 6,
      isCritical: false,
      percentComplete: 0, // Стартирала до ДНЕС с 0% -> в риск
      preds: [{ predUid: 201, type: 'SS' }],
    },
    {
      uid: 203,
      parentUid: 200,
      name: 'Арматура и бетон плоча етаж 2 (к. +4.20 · AVG-E02)',
      startOffset: 5,
      finishOffset: 14,
      durationDays: 8,
      isCritical: true,
      percentComplete: 0, // Следващи 14 дни + Критичен път
      preds: [{ predUid: 201, type: 'FS' }],
    },
    {
      uid: 204,
      parentUid: 200,
      name: 'Доставка скеле и кофражни платна Doka за етажи 3–5',
      startOffset: 6,
      finishOffset: 12,
      durationDays: 5,
      isCritical: false,
      percentComplete: 0, // Следващи 14 дни
      preds: [{ predUid: 201, type: 'FS' }],
    },
    {
      uid: 205,
      parentUid: 200,
      name: 'Груб строеж етажи 3–6 (к. +7.20 – +16.20)',
      startOffset: 15,
      finishOffset: 24,
      durationDays: 8,
      isCritical: true,
      percentComplete: 0,
      preds: [{ predUid: 203, type: 'FS' }],
    },
    {
      uid: 206,
      parentUid: 200,
      name: 'Акт 14 — Груб строеж Секция А + Б',
      startOffset: 24,
      finishOffset: 24,
      durationDays: 0,
      isMilestone: true,
      isCritical: true,
      percentComplete: 0,
      preds: [{ predUid: 205, type: 'FS' }],
    },

    // Група 3: Зидарии, ВиК, Ел и ОВК инсталации
    {
      uid: 300,
      parentUid: null,
      name: 'Етап 3: Зидарии и Сградни инсталации (ОВК / ВиК / Ел)',
      startOffset: 7,
      finishOffset: 52,
      durationDays: 34,
      isSummary: true,
      percentComplete: 0,
    },
    {
      uid: 301,
      parentUid: 300,
      name: 'Тухлена зидария Wienerberger Porotherm к. +4.20 (Етаж 2)',
      startOffset: 7,
      finishOffset: 18,
      durationDays: 9,
      isCritical: false,
      percentComplete: 0, // Следващи 14 дни
      preds: [{ predUid: 203, type: 'SS' }],
    },
    {
      uid: 302,
      parentUid: 300,
      name: 'Монтаж вертикални ВиК и ОВК щрангове к. +4.20 (Етаж 2)',
      startOffset: 11,
      finishOffset: 26,
      durationDays: 12,
      isCritical: false,
      percentComplete: 0, // Следващи 14 дни
      preds: [{ predUid: 301, type: 'SS' }],
    },
    {
      uid: 303,
      parentUid: 300,
      name: 'Ел. инсталации СВТ/NYM и апартаментни табла (етажи 2–6)',
      startOffset: 22,
      finishOffset: 52,
      durationDays: 22,
      isCritical: false,
      percentComplete: 0,
      preds: [{ predUid: 206, type: 'FS' }],
    },

    // Група 4: Фасада, Дограма и Довършителни СМР
    {
      uid: 400,
      parentUid: null,
      name: 'Етап 4: Вентилируема фасада, Дограма и Акт 15',
      startOffset: 25,
      finishOffset: 78,
      durationDays: 40,
      isSummary: true,
      percentComplete: 0,
    },
    {
      uid: 401,
      parentUid: 400,
      name: 'Доставка и монтаж алуминиева дограма Schüco троен стъклопакет',
      startOffset: 25,
      finishOffset: 48,
      durationDays: 18,
      isCritical: true,
      percentComplete: 0,
      preds: [{ predUid: 206, type: 'FS' }],
    },
    {
      uid: 402,
      parentUid: 400,
      name: 'Фасадна каменна вата 100мм, силикатна мазилка и клинкер',
      startOffset: 42,
      finishOffset: 68,
      durationDays: 20,
      isCritical: true,
      percentComplete: 0,
      preds: [{ predUid: 401, type: 'SS' }],
    },
    {
      uid: 403,
      parentUid: 400,
      name: 'Машинни гипсови мазилки, саморазливни замазки и общи части',
      startOffset: 52,
      finishOffset: 76,
      durationDays: 18,
      isCritical: false,
      percentComplete: 0,
      preds: [{ predUid: 303, type: 'FS' }],
    },
    {
      uid: 404,
      parentUid: 400,
      name: 'Акт 15 — Предаване и приемане на Сграда Авигея (OBJ-003)',
      startOffset: 78,
      finishOffset: 78,
      durationDays: 0,
      isMilestone: true,
      isCritical: true,
      percentComplete: 0,
      preds: [{ predUid: 402, type: 'FS' }],
    },
  ];

  const rawTasks: RawMppTask[] = specs.map((s, idx) => ({
    orderId: idx + 1,
    uniqueId: s.uid,
    name: s.name,
    durationRaw: Math.round(s.durationDays * 4800),
    durationDays: s.durationDays,
    start: shiftIso(s.startOffset, s.isMilestone ? 17 : 8),
    finish: shiftIso(s.finishOffset, 17),
    earlyStart: shiftIso(s.startOffset, s.isMilestone ? 17 : 8),
    earlyFinish: shiftIso(s.finishOffset, 17),
    lateStart: shiftIso(s.startOffset + (s.isCritical ? 0 : 4), s.isMilestone ? 17 : 8),
    lateFinish: shiftIso(s.finishOffset + (s.isCritical ? 0 : 4), 17),
    isSummary: Boolean(s.isSummary),
    isMilestone: Boolean(s.isMilestone),
    isCritical: Boolean(s.isCritical),
    parentUid: s.parentUid,
    percentComplete: s.percentComplete,
  }));

  const rawDeps: Array<{ id: number; predUid: number; succUid: number; type: DependencyType }> = [];
  let depId = 1;
  for (const s of specs) {
    for (const p of s.preds || []) {
      rawDeps.push({ id: depId++, predUid: p.predUid, succUid: s.uid, type: p.type });
    }
  }

  const finalized = finalizeTasksAndMetrics(
    rawTasks,
    rawDeps,
    'mpp',
    'График Авигея — Сграда Авигея (OBJ-003)'
  );

  return {
    ...finalized,
    id: AVIGEA_DEMO_SCHEDULE_ID,
    siteId: 'SITE-AVIGEA',
    siteCode: 'OBJ-003',
    siteName: 'Сграда Авигея · ж.к. Дружба',
    fileName: 'Avigea_Master_Schedule_OBJ003.mpp',
    uploadedAt: new Date(anchorMs - 2 * MS_PER_DAY).toISOString(),
    uploadedBy: 'Инж. Ивайло Георгиев (ТПО / ПТО)',
    notes: 'Официален линеен график за обект OBJ-003 (Сграда Авигея) — синхронизиран с КСС по нива и 14-дневния радар.',
    isDemoSeed: true,
  };
}

export interface ScheduleSyncStageRow {
  wbsCode: string;
  code: string;
  name: string;
  plannedStart: string;
  plannedEnd: string;
  forecastEnd: string;
  durationDays: number;
  isSummary: boolean;
  outlineLevel: number;
  isCompleted: boolean;
  progressPct: number;
  levelCode?: string;
}

/** Извлича ниво-код на Артекс (напр. AVG-S01, AVG-P01, AVG-E02) от име на задача */
export function inferLevelCodeFromTaskName(name: string): string | undefined {
  const explicitMatch = name.match(/\b(AVG-[A-Z0-9]+)\b/i);
  if (explicitMatch) return explicitMatch[1].toUpperCase();
  const s = name.toLowerCase();
  if (s.includes('-3.60') || s.includes('сутерен')) return 'AVG-S01';
  if (s.includes('±0.00') || s.includes('+0.00') || s.includes('партер')) return 'AVG-P01';
  const lvlMatch = s.match(/етаж\s*(\d{1,2})/i);
  if (lvlMatch) {
    const n = Number(lvlMatch[1]);
    if (n >= 2 && n <= 16) return `AVG-E${String(n).padStart(2, '0')}`;
  }
  if (s.includes('+4.20')) return 'AVG-E02';
  return undefined;
}

/**
 * Конвертира качен/активен MS Project график към редове за `engine.importLinearSchedule(...)`,
 * така че 14-дневният радар и баджът `[N]` в лявото меню да отразяват реалните срокове и просрочия.
 */
export function buildScheduleStagesFromMsProject(
  record: ErpMsProjectScheduleRecord,
  overrides: Record<string, ErpTaskProgressOverride> = {},
  nowDate: Date = new Date()
): ScheduleSyncStageRow[] {
  const statusMap = computeScheduleTaskStatusMap(record.tasks, record.id, overrides, nowDate);
  const todayIso = new Date(localTodayUtcDayMs(nowDate)).toISOString().slice(0, 10);

  const leafTasks = record.tasks.filter((t) => !t.isSummary);
  const sourceTasks = leafTasks.length > 0 ? leafTasks : record.tasks;

  return sourceTasks.map((t) => {
    const st = statusMap.get(t.uniqueId);
    const pct = st?.effectiveProgressPct ?? t.percentComplete ?? 0;
    const startIso = (t.start || record.startDate || todayIso).slice(0, 10);
    const endIso = (t.finish || t.start || record.finishDate || startIso).slice(0, 10);
    const isCompleted = pct >= 100;
    const forecastEnd =
      !isCompleted && st?.isAtRisk && endIso < todayIso ? todayIso : endIso;

    return {
      wbsCode: t.wbs,
      code: `WBS-${t.wbs}`,
      name: t.name,
      plannedStart: startIso,
      plannedEnd: endIso,
      forecastEnd,
      durationDays: t.durationDays,
      isSummary: t.isSummary,
      outlineLevel: t.outlineLevel,
      isCompleted,
      progressPct: pct,
      levelCode: inferLevelCodeFromTaskName(t.name),
    };
  });
}

export interface ScheduleGanttPermissions {
  effectiveRole: ReturnType<typeof resolveEffectiveRole>;
  canView: boolean;
  canUploadOrDelete: boolean;
  canReportProgress: boolean;
  canCreateRequest: boolean;
  canExport: boolean;
}

export function getScheduleGanttPermissions(
  ctx: ActorContext,
  siteId: string,
  lockedSiteId: string | null,
  settings?: GlobalSettings
): ScheduleGanttPermissions {
  const effectiveRole = resolveEffectiveRole(ctx);
  const canView = canViewModule(effectiveRole, 12, settings);
  const sameSiteOrGlobal = !lockedSiteId || lockedSiteId === siteId;
  const canMutateSchedule =
    canPerformAction(ctx, 'update_schedule', 12, settings) && sameSiteOrGlobal;

  return {
    effectiveRole,
    canView,
    canUploadOrDelete: canMutateSchedule,
    canReportProgress: canMutateSchedule,
    canCreateRequest: canPerformAction(ctx, 'create_request', 3, settings),
    canExport: canView,
  };
}

// ============================================================================
// INDEXEDDB PERSISTENCE FOR ERP MS PROJECT SCHEDULES (WITH SAFE NODE FALLBACK)
// ============================================================================

const IDB_NAME = 'arteks_erp_msproject_v1';
const IDB_VERSION = 1;
const IDB_STORE = 'schedules';
const memoryFallbackStore = new Map<string, ErpMsProjectScheduleRecord>();

function openScheduleDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
          store.createIndex('by_site', 'siteId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadErpMsProjectSchedules(): Promise<ErpMsProjectScheduleRecord[]> {
  const db = await openScheduleDb();
  if (!db) {
    return Array.from(memoryFallbackStore.values());
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result)
          ? (req.result as ErpMsProjectScheduleRecord[])
          : [];
        db.close();
        resolve(list);
      };
      req.onerror = () => {
        db.close();
        resolve(Array.from(memoryFallbackStore.values()));
      };
    } catch {
      db.close();
      resolve(Array.from(memoryFallbackStore.values()));
    }
  });
}

export async function saveErpMsProjectSchedule(
  record: ErpMsProjectScheduleRecord
): Promise<void> {
  memoryFallbackStore.set(record.id, record);
  const db = await openScheduleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function deleteErpMsProjectSchedule(id: string): Promise<void> {
  memoryFallbackStore.delete(id);
  const db = await openScheduleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    };
  });
}
