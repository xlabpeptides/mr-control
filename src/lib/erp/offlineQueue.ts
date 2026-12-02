/**
 * Офлайн опашка за теренни операции (IndexedDB + снимки).
 *
 * Заменя ограничената localStorage опашка (20 изписвания без снимки). Поддържа 3 вида операции:
 *  - 'issue'    — изписване на материал към бригада;
 *  - 'delivery' — приемане на доставка на рампата със снимки;
 *  - 'claim'    — рекламация / щета със снимки.
 *
 * Всеки запис има детерминиран `idempotencyKey`, който се подава към ERP двигателя при синхронизация,
 * така че прекъсната синхронизация никога не дублира документи.
 */

import type { ErpEngine } from './engine';
import type { ActorContext } from './types';

export const OFFLINE_DB_NAME = 'arteks_erp_offline_db_v1';
export const OFFLINE_STORE_NAME = 'queue';
export const LEGACY_LOCAL_STORAGE_KEY = 'arteks_erp_offline_kiosk_queue_v1';
export const LEGACY_MIGRATION_FLAG_KEY = 'arteks_erp_offline_kiosk_queue_v1_migrated';

export type OfflineOpKind = 'issue' | 'delivery' | 'claim';
export type OfflineOpStatus = 'pending' | 'syncing' | 'failed' | 'synced';

export interface OfflineAttachment {
  fileName: string;
  dataUrl: string;
}

export interface OfflineQueueItem {
  id: string;
  kind: OfflineOpKind;
  /** Детерминиран ключ — гарантира, че един и същ запис не създава документ два пъти */
  idempotencyKey: string;
  /** Реален момент на въвеждане на строежа (клиентски часовник) */
  clientCapturedAt: string;
  createdAt: string;
  status: OfflineOpStatus;
  attempts: number;
  lastError?: string;
  attachments?: OfflineAttachment[];
  payload: Record<string, unknown>;
}

/** Абстрактно хранилище — IndexedDB в браузъра, памет в Node.js тестове. */
export interface OfflineQueueStore {
  list(): Promise<OfflineQueueItem[]>;
  put(item: OfflineQueueItem): Promise<void>;
  remove(id: string): Promise<void>;
}

export class MemoryOfflineQueueStore implements OfflineQueueStore {
  private items = new Map<string, OfflineQueueItem>();

  async list(): Promise<OfflineQueueItem[]> {
    return Array.from(this.items.values())
      .map((i) => structuredCloneSafe(i))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async put(item: OfflineQueueItem): Promise<void> {
    this.items.set(item.id, structuredCloneSafe(item));
  }

  async remove(id: string): Promise<void> {
    this.items.delete(id);
  }
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** IndexedDB адаптер (`arteks_erp_offline_db_v1` / object store `queue`). */
export class IndexedDbOfflineQueueStore implements OfflineQueueStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private factory: IDBFactory,
    private dbName = OFFLINE_DB_NAME,
    private storeName = OFFLINE_STORE_NAME
  ) {}

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = this.factory.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB не може да бъде отворена.'));
      });
    }
    return this.dbPromise;
  }

  private async tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(this.storeName, mode);
      const req = run(t.objectStore(this.storeName));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Грешка при достъп до офлайн опашката.'));
    });
  }

  async list(): Promise<OfflineQueueItem[]> {
    const all = await this.tx<OfflineQueueItem[]>('readonly', (s) => s.getAll() as IDBRequest<OfflineQueueItem[]>);
    return (all || []).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async put(item: OfflineQueueItem): Promise<void> {
    await this.tx('readwrite', (s) => s.put(item));
  }

  async remove(id: string): Promise<void> {
    await this.tx('readwrite', (s) => s.delete(id));
  }
}

/**
 * Създава най-подходящото хранилище: IndexedDB в браузър, при липса (Node.js / ограничен режим) — памет.
 */
export function createOfflineQueueStore(): OfflineQueueStore {
  const g = globalThis as { indexedDB?: IDBFactory };
  if (typeof g.indexedDB !== 'undefined' && g.indexedDB) {
    try {
      return new IndexedDbOfflineQueueStore(g.indexedDB);
    } catch {
      // fallback по-долу
    }
  }
  return new MemoryOfflineQueueStore();
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

/** Детерминиран ключ за идемпотентност на офлайн запис */
export function buildOfflineIdempotencyKey(kind: OfflineOpKind, id: string): string {
  return `OFFLINE:${kind.toUpperCase()}:${id}`;
}

export async function enqueueOfflineOperation(
  store: OfflineQueueStore,
  input: {
    kind: OfflineOpKind;
    payload: Record<string, unknown>;
    attachments?: OfflineAttachment[];
    clientCapturedAt?: string;
    id?: string;
  }
): Promise<OfflineQueueItem> {
  const now = new Date().toISOString();
  const id = input.id || `OFF-${Date.now().toString(36).toUpperCase()}-${randomSuffix()}`;
  const item: OfflineQueueItem = {
    id,
    kind: input.kind,
    idempotencyKey: buildOfflineIdempotencyKey(input.kind, id),
    clientCapturedAt: input.clientCapturedAt || now,
    createdAt: now,
    status: 'pending',
    attempts: 0,
    attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
    payload: input.payload,
  };
  await store.put(item);
  return item;
}

/**
 * Еднократна миграция на стари записи от localStorage (`arteks_erp_offline_kiosk_queue_v1`, само изписвания)
 * към новата опашка. Идемпотентна: повторно извикване не дублира записите.
 */
export async function migrateLegacyLocalStorageQueue(
  store: OfflineQueueStore,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Promise<number> {
  const ls =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!ls) return 0;
  try {
    if (ls.getItem(LEGACY_MIGRATION_FLAG_KEY)) return 0;
    const raw = ls.getItem(LEGACY_LOCAL_STORAGE_KEY);
    if (!raw) {
      ls.setItem(LEGACY_MIGRATION_FLAG_KEY, '1');
      return 0;
    }
    const parsed = JSON.parse(raw);
    const legacy = Array.isArray(parsed) ? parsed : [];
    let migrated = 0;
    for (const old of legacy as Array<Record<string, unknown>>) {
      const legacyId = String(old.id || `LEGACY-${migrated}-${randomSuffix()}`);
      const captured = String(old.clientCapturedAt || old.createdAt || new Date().toISOString());
      await store.put({
        id: legacyId,
        kind: 'issue',
        idempotencyKey: buildOfflineIdempotencyKey('issue', legacyId),
        clientCapturedAt: captured,
        createdAt: String(old.createdAt || captured),
        status: 'pending',
        attempts: 0,
        payload: {
          siteId: old.siteId,
          warehouseId: old.warehouseId,
          brigadeId: old.brigadeId,
          materialId: old.materialId,
          quantity: Number(old.quantity || 0),
          subcontractorId: old.subcontractorId,
          vipPropertyUnit: old.vipPropertyUnit,
          reason: String(old.reason || ''),
        },
      });
      migrated += 1;
    }
    ls.setItem(LEGACY_MIGRATION_FLAG_KEY, '1');
    ls.removeItem(LEGACY_LOCAL_STORAGE_KEY);
    return migrated;
  } catch {
    return 0;
  }
}

export interface OfflineSyncResult {
  attempted: number;
  synced: number;
  failed: number;
  stopped: boolean;
}

function isDuplicateOperationError(err: unknown): boolean {
  const e = err as { code?: string; name?: string } | null;
  return Boolean(e && (e.code === 'DUPLICATE_OPERATION' || e.name === 'DUPLICATE_OPERATION'));
}

/**
 * Синхронизира последователно само `pending` и `failed` записи.
 * - Успешният запис се маркира `synced` и никога не се изпраща повторно.
 * - `DuplicateOperationError` (документът вече е създаден при прекъсната синхронизация) се третира като успех.
 * - При грешка записът става `failed` с `lastError`; по подразбиране се продължава със следващите
 *   (`stopOnError: true` спира чисто).
 */
export async function syncOfflineQueue(
  store: OfflineQueueStore,
  executor: (item: OfflineQueueItem) => Promise<void>,
  opts?: { stopOnError?: boolean }
): Promise<OfflineSyncResult> {
  const items = (await store.list()).filter((i) => i.status === 'pending' || i.status === 'failed');
  const result: OfflineSyncResult = { attempted: 0, synced: 0, failed: 0, stopped: false };
  for (const item of items) {
    result.attempted += 1;
    await store.put({ ...item, status: 'syncing', attempts: item.attempts + 1 });
    try {
      await executor(item);
      await store.put({ ...item, status: 'synced', attempts: item.attempts + 1, lastError: undefined });
      result.synced += 1;
    } catch (err) {
      if (isDuplicateOperationError(err)) {
        await store.put({ ...item, status: 'synced', attempts: item.attempts + 1, lastError: undefined });
        result.synced += 1;
        continue;
      }
      const msg = err instanceof Error ? err.message : 'Неуспешна синхронизация.';
      await store.put({ ...item, status: 'failed', attempts: item.attempts + 1, lastError: msg });
      result.failed += 1;
      if (opts?.stopOnError) {
        result.stopped = true;
        break;
      }
    }
  }
  return result;
}

export async function countOfflineQueue(
  store: OfflineQueueStore
): Promise<{ pending: number; failed: number; synced: number; total: number }> {
  const items = await store.list();
  return {
    pending: items.filter((i) => i.status === 'pending' || i.status === 'syncing').length,
    failed: items.filter((i) => i.status === 'failed').length,
    synced: items.filter((i) => i.status === 'synced').length,
    total: items.length,
  };
}

/** Изчиства успешно синхронизираните записи (освобождава място в IndexedDB) */
export async function purgeSyncedOfflineItems(store: OfflineQueueStore): Promise<number> {
  const items = (await store.list()).filter((i) => i.status === 'synced');
  for (const i of items) await store.remove(i.id);
  return items.length;
}

/**
 * Изпълнява един офлайн запис през ERP двигателя със записания идемпотентен ключ и клиентски час.
 */
export async function executeOfflineOperation(
  eng: ErpEngine,
  baseCtx: ActorContext,
  item: OfflineQueueItem
): Promise<void> {
  const ctx: ActorContext = {
    ...baseCtx,
    idempotencyKey: item.idempotencyKey,
    clientCapturedAt: item.clientCapturedAt,
  };
  const p = item.payload as Record<string, unknown>;
  const photoNames = (item.attachments || []).map((a) => a.fileName);
  if (item.kind === 'issue') {
    await eng.issueMaterial(ctx, {
      siteId: String(p.siteId),
      warehouseId: String(p.warehouseId),
      brigadeId: String(p.brigadeId),
      materialId: String(p.materialId),
      quantity: Number(p.quantity),
      subcontractorId: p.subcontractorId ? String(p.subcontractorId) : undefined,
      vipPropertyUnit: p.vipPropertyUnit ? String(p.vipPropertyUnit) : undefined,
      clientCapturedAt: item.clientCapturedAt,
      reason: `[Офлайн синхронизация] ${String(p.reason || '')}`.trim(),
    });
    return;
  }
  if (item.kind === 'delivery') {
    await eng.confirmDelivery(ctx, {
      orderId: p.orderId ? String(p.orderId) : undefined,
      supplierId: p.supplierId ? String(p.supplierId) : undefined,
      toWarehouseId: String(p.toWarehouseId),
      siteId: p.siteId ? String(p.siteId) : undefined,
      materialId: String(p.materialId),
      qtyExpected: Number(p.qtyExpected),
      qtyReceived: Number(p.qtyReceived),
      hasDamage: Boolean(p.hasDamage),
      damageNotes: p.damageNotes ? String(p.damageNotes) : undefined,
      photoNames,
      offlineQueued: true,
      clockOfflineAt: item.clientCapturedAt,
    });
    return;
  }
  await eng.createReworkOrClaim(ctx, {
    kind: (p.kind as 'supplier_claim' | 'brigade_damage' | 'unforeseen_smr') || 'supplier_claim',
    siteId: String(p.siteId),
    brigadeId: p.brigadeId ? String(p.brigadeId) : undefined,
    subcontractorId: p.subcontractorId ? String(p.subcontractorId) : undefined,
    amountEur: Number(p.amountEur),
    reason: String(p.reason || ''),
    photoNames,
    photoUrls: (item.attachments || []).map((a) => a.dataUrl),
  });
}

/** Компресира снимки (canvas → JPEG dataUrl) за съхранение в IndexedDB без удряне на 5 MB лимита на localStorage */
export async function filesToOfflineAttachments(
  files: File[],
  compress: (file: File, maxWidth?: number, quality?: number) => Promise<string>
): Promise<OfflineAttachment[]> {
  const out: OfflineAttachment[] = [];
  for (const f of files) {
    out.push({ fileName: f.name, dataUrl: await compress(f, 800, 0.65) });
  }
  return out;
}
