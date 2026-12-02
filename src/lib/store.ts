'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  collection, doc, onSnapshot, query, orderBy, where, updateDoc, setDoc, addDoc, deleteDoc,
  getDocs, getDoc, writeBatch,
} from 'firebase/firestore';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, db } from './firebase';
import type {
  ControlledDocument,
  DocCategoryCode,
  InvoiceRecord,
  LinearScheduleRecord,
  MachineRecord,
  OfficeData,
  Photo,
  RegisterKind,
  Site,
  SubcontractorRecord,
  SupplierRecord,
} from './types';
import { SEED_SITES } from './questions';

/* ---------- pending writes tracker ---------- */
let pendingCount = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export function track<T>(p: Promise<T>): Promise<T> {
  pendingCount++;
  emit();
  p.catch((e) => console.error('Write failed', e)).finally(() => { pendingCount--; emit(); });
  return p;
}
export function usePending() {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => pendingCount,
    () => 0,
  );
}
export function useOnline() {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

/* ---------- auth ---------- */
const AUTH_CACHE_KEY = 'artex-auth-user-v1';

export function useAuthUser() {
  const [user, setUser] = useState<{ uid: string; email?: string | null } | User | null | undefined>(undefined);

  useEffect(() => {
    let resolved = false;
    try {
      const raw = localStorage.getItem(AUTH_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { uid?: string; email?: string | null };
        if (parsed && parsed.uid) {
          resolved = true;
          queueMicrotask(() => setUser(parsed as { uid: string; email?: string | null }));
        }
      }
    } catch {
      /* ignore */
    }

    const unsub = onAuthStateChanged(auth, (u) => {
      resolved = true;
      setUser(u);
      try {
        if (u) {
          localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify({ uid: u.uid, email: u.email }));
        } else {
          localStorage.removeItem(AUTH_CACHE_KEY);
        }
      } catch {
        /* ignore */
      }
    });
    const timer = window.setTimeout(() => {
      if (!resolved) {
        setUser((prev) => (prev === undefined ? null : prev));
      }
    }, 2200);
    return () => {
      window.clearTimeout(timer);
      unsub();
    };
  }, []);

  return user;
}

/* ---------- refs ---------- */
const sitesCol = (uid: string) => collection(db, 'users', uid, 'sites');
const siteRef = (uid: string, id: string) => doc(db, 'users', uid, 'sites', id);
const photosCol = (uid: string) => collection(db, 'users', uid, 'photos');
const officeRef = (uid: string) => doc(db, 'users', uid, 'office', 'main');

export const uid8 = () => Math.random().toString(36).slice(2, 10);

export function emptySite(partial: Partial<Site>): Omit<Site, 'id'> {
  const now = Date.now();
  return {
    name: 'Нов обект', type: 'Строителен обект', stage: 'Груб строеж',
    lat: null, lng: null, address: '', floors: '', rzp: '',
    techLeads: [], storekeeper: {}, others: [], answers: {},
    createdAt: now, updatedAt: now, ...partial,
  };
}

/* ---------- sites ---------- */
export function useSites(uid: string) {
  const [sites, setSites] = useState<Site[] | null>(null);
  useEffect(() => onSnapshot(query(sitesCol(uid), orderBy('createdAt')), (s) =>
    setSites(s.docs.map((d) => ({ ...(d.data() as Omit<Site, 'id'>), id: d.id })))), [uid]);
  return sites;
}

export function useSite(uid: string, id: string) {
  const [site, setSite] = useState<Site | null | undefined>(undefined);
  useEffect(() => onSnapshot(siteRef(uid, id), (d) =>
    setSite(d.exists() ? { ...(d.data() as Omit<Site, 'id'>), id: d.id } : null)), [uid, id]);
  return site;
}

export function updateSite(uid: string, id: string, data: Record<string, unknown>) {
  return track(updateDoc(siteRef(uid, id), { ...data, updatedAt: Date.now() }));
}

export function createSite(uid: string, partial: Partial<Site>) {
  const ref = doc(sitesCol(uid));
  track(setDoc(ref, emptySite(partial)));
  return ref.id;
}

export async function deleteSite(uid: string, id: string) {
  track(deleteDoc(siteRef(uid, id)));
  const ph = await getDocs(query(photosCol(uid), where('siteId', '==', id)));
  ph.forEach((p) => track(deleteDoc(p.ref)));
}

export async function seedIfNeeded(uid: string) {
  try {
    const userRef = doc(db, 'users', uid);
    const u = await getDoc(userRef);
    if (u.exists() && u.data().seeded) return;
    const existing = await getDocs(sitesCol(uid));
    const batch = writeBatch(db);
    if (existing.empty) {
      SEED_SITES.forEach((s, i) => batch.set(doc(sitesCol(uid)), emptySite({ ...s, createdAt: Date.now() + i })));
    }
    batch.set(userRef, { seeded: true }, { merge: true });
    await batch.commit();
  } catch (e) {
    console.warn('Seed skipped', e);
  }
}

/* ---------- photos ---------- */
export function usePhotos(uid: string, siteId?: string) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  useEffect(() => {
    const q = siteId ? query(photosCol(uid), where('siteId', '==', siteId)) : photosCol(uid);
    return onSnapshot(q, (s) => setPhotos(
      s.docs.map((d) => ({ ...(d.data() as Omit<Photo, 'id'>), id: d.id })).sort((a, b) => a.createdAt - b.createdAt)));
  }, [uid, siteId]);
  return photos;
}
export function addPhoto(uid: string, siteId: string, qid: string, data: string) {
  return track(addDoc(photosCol(uid), { siteId, qid, data, createdAt: Date.now() }));
}
export function deletePhoto(uid: string, id: string) {
  return track(deleteDoc(doc(photosCol(uid), id)));
}

/* ---------- office ---------- */
export function useOffice(uid: string) {
  const [office, setOffice] = useState<OfficeData>({ answers: {}, files: {} });
  useEffect(() => onSnapshot(officeRef(uid), (d) => {
    const v = (d.data() ?? {}) as Partial<OfficeData>;
    setOffice({ answers: v.answers ?? {}, files: v.files ?? {} });
  }), [uid]);
  return office;
}
export function updateOffice(uid: string, data: Partial<Record<keyof OfficeData, unknown>>) {
  return track(setDoc(officeRef(uid), data, { merge: true }));
}

/* ---------- transitional registers (future ERP database) ---------- */
export const REGISTER_COLLECTION_NAMES: Record<RegisterKind, string> = {
  suppliers: 'registers_suppliers',
  invoices: 'registers_invoices',
  machines: 'registers_machines',
  subcontractors: 'registers_subcontractors',
};

export const REGISTER_PREFIXES: Record<RegisterKind, 'SUP' | 'INV' | 'MACH' | 'SUB'> = {
  suppliers: 'SUP',
  invoices: 'INV',
  machines: 'MACH',
  subcontractors: 'SUB',
};

const registerCol = (uid: string, kind: RegisterKind) =>
  collection(db, 'users', uid, REGISTER_COLLECTION_NAMES[kind]);

const registerDoc = (uid: string, kind: RegisterKind, id: string) =>
  doc(db, 'users', uid, REGISTER_COLLECTION_NAMES[kind], id);

export function nextRegisterCode(
  kind: RegisterKind,
  existingItems: { code?: string }[]
): string {
  const prefix = REGISTER_PREFIXES[kind];
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNum = 0;
  for (const it of existingItems) {
    const m = (it.code ?? '').trim().match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(3, '0')}`;
}

function useRegisterCollection<T extends { id: string; createdAt: number }>(
  uid: string,
  kind: RegisterKind
): T[] {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    const q = query(registerCol(uid, kind), orderBy('createdAt', 'desc'));
    return onSnapshot(q, (snap) => {
      setItems(snap.docs.map((d) => ({ ...(d.data() as Omit<T, 'id'>), id: d.id } as T)));
    });
  }, [uid, kind]);
  return items;
}

export function useSuppliers(uid: string) {
  return useRegisterCollection<SupplierRecord>(uid, 'suppliers');
}

export function useInvoices(uid: string) {
  return useRegisterCollection<InvoiceRecord>(uid, 'invoices');
}

export function useMachines(uid: string) {
  return useRegisterCollection<MachineRecord>(uid, 'machines');
}

export function useSubcontractors(uid: string) {
  return useRegisterCollection<SubcontractorRecord>(uid, 'subcontractors');
}

export function useAllRegisters(uid: string) {
  const suppliers = useSuppliers(uid);
  const invoices = useInvoices(uid);
  const machines = useMachines(uid);
  const subcontractors = useSubcontractors(uid);
  return {
    suppliers,
    invoices,
    machines,
    subcontractors,
    totalCount:
      suppliers.length +
      invoices.length +
      machines.length +
      subcontractors.length,
  };
}

export function createRegisterRecord<T extends { id: string; createdAt: number; updatedAt: number }>(
  uid: string,
  kind: RegisterKind,
  payload: Omit<T, 'id' | 'createdAt' | 'updatedAt'>
): string {
  const ref = doc(registerCol(uid, kind));
  const now = Date.now();
  track(setDoc(ref, { ...payload, createdAt: now, updatedAt: now }));
  return ref.id;
}

export function updateRegisterRecord<T extends { id: string; createdAt: number; updatedAt: number }>(
  uid: string,
  kind: RegisterKind,
  id: string,
  payload: Partial<Omit<T, 'id' | 'createdAt' | 'updatedAt'>>
) {
  return track(updateDoc(registerDoc(uid, kind, id), { ...payload, updatedAt: Date.now() }));
}

export function deleteRegisterRecord(uid: string, kind: RegisterKind, id: string) {
  return track(deleteDoc(registerDoc(uid, kind, id)));
}

/* ---------- controlled documents & outgoing codes (АИ-ОКД-...) ---------- */
const docsCol = (uid: string) => collection(db, 'users', uid, 'registers_documents');
const docItemRef = (uid: string, id: string) => doc(db, 'users', uid, 'registers_documents', id);
const docChunksCol = (uid: string) => collection(db, 'users', uid, 'document_chunks');

/**
 * Следващ свободен код.
 *  - Самостоятелен документ: АИ-ОКД-{КАТ}-NN (напр. АИ-ОКД-ИН-01)
 *  - Инструкция към стандарт (parentCode): {КОД НА СТАНДАРТА}-ИН-NN (напр. АИ-ОКД-СТ-01-ИН-01)
 */
export function nextDocumentCode(
  category: DocCategoryCode,
  existingDocs: { code?: string; category?: string; parentCode?: string | null }[],
  parentCode?: string | null
): string {
  const parent = (parentCode ?? '').trim().toUpperCase();
  const prefix = parent ? `${parent}-ИН` : `АИ-ОКД-${category}`;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}-(\\d+)$`, 'i');
  let maxNum = 0;
  for (const d of existingDocs) {
    const rawCode = (d.code ?? '').trim();
    const m = rawCode.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n) && n > maxNum) maxNum = n;
    } else if (!parent && d.category === category && !d.parentCode) {
      const tail = rawCode.match(/-(\d+)$/);
      if (tail) {
        const n = parseInt(tail[1], 10);
        if (!Number.isNaN(n) && n > maxNum) maxNum = n;
      }
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(2, '0')}`;
}

export function useDocuments(uid: string) {
  const [docs, setDocs] = useState<ControlledDocument[]>([]);
  useEffect(() => {
    const q = query(docsCol(uid), orderBy('createdAt', 'desc'));
    return onSnapshot(q, (snap) => {
      setDocs(
        snap.docs.map((d) => ({ ...(d.data() as Omit<ControlledDocument, 'id'>), id: d.id }))
      );
    });
  }, [uid]);
  return docs;
}

const CHUNK_SIZE = 650_000; // ~650KB per Firestore chunk document (well below 1MB limit)

export async function saveControlledDocument(
  uid: string,
  existingId: string | null,
  meta: Omit<ControlledDocument, 'id' | 'createdAt' | 'updatedAt'>,
  fileDataUrl?: string | null
): Promise<string> {
  const now = Date.now();
  const ref = existingId ? docItemRef(uid, existingId) : doc(docsCol(uid));
  const docId = ref.id;

  let chunksCount = meta.fileChunksCount ?? 0;
  if (fileDataUrl) {
    const chunks: string[] = [];
    for (let i = 0; i < fileDataUrl.length; i += CHUNK_SIZE) {
      chunks.push(fileDataUrl.slice(i, i + CHUNK_SIZE));
    }
    chunksCount = chunks.length;
    const batch = writeBatch(db);
    chunks.forEach((chunkData, idx) => {
      batch.set(doc(docChunksCol(uid), `${docId}_${idx}`), {
        docId,
        idx,
        data: chunkData,
      });
    });
    await track(batch.commit());
  }

  // Firestore rejects `undefined` values — strip them (deep) before writing
  const payload = JSON.parse(
    JSON.stringify({
      ...meta,
      fileChunksCount: chunksCount,
      updatedAt: now,
    })
  ) as Record<string, unknown>;

  if (existingId) {
    await track(updateDoc(ref, payload));
  } else {
    await track(setDoc(ref, { ...payload, createdAt: now }));
  }
  return docId;
}

export async function loadControlledDocumentFileDataUrl(
  uid: string,
  docItem: ControlledDocument
): Promise<string | null> {
  const count = docItem.fileChunksCount ?? 0;
  if (!count) return null;
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const snap = await getDoc(doc(docChunksCol(uid), `${docItem.id}_${i}`));
    if (snap.exists()) {
      parts.push(String(snap.data().data ?? ''));
    }
  }
  const fullDataUrl = parts.join('');
  return fullDataUrl || null;
}

export async function downloadControlledDocumentFile(uid: string, docItem: ControlledDocument) {
  const fullDataUrl = await loadControlledDocumentFileDataUrl(uid, docItem);
  if (!fullDataUrl) {
    alert('Към този запис все още няма прикачен файл.');
    return;
  }
  const downloadName = docItem.fileName || `${docItem.code}.pdf`;
  try {
    const commaIdx = fullDataUrl.indexOf(',');
    const header = commaIdx >= 0 ? fullDataUrl.slice(0, commaIdx) : '';
    const b64 = commaIdx >= 0 ? fullDataUrl.slice(commaIdx + 1) : fullDataUrl;
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = docItem.fileMime || (mimeMatch ? mimeMatch[1] : 'application/octet-stream');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    const blobUrl = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = downloadName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch {
    const a = document.createElement('a');
    a.href = fullDataUrl;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
}

export async function deleteControlledDocument(uid: string, docItem: ControlledDocument) {
  const count = docItem.fileChunksCount ?? 0;
  for (let i = 0; i < count; i++) {
    track(deleteDoc(doc(docChunksCol(uid), `${docItem.id}_${i}`)));
  }
  return track(deleteDoc(docItemRef(uid, docItem.id)));
}

/* ---------- linear schedules (MS Project .mpp / .xml — Mr. Control) ---------- */
const linearSchedulesCol = (uid: string) => collection(db, 'users', uid, 'linear_schedules');
const linearScheduleRef = (uid: string, id: string) => doc(db, 'users', uid, 'linear_schedules', id);
const LS_CACHE_EVENT = 'mrcontrol-linear-schedules-changed';
const LS_FIRESTORE_MAX_BYTES = 750_000;

function lsCacheKey(uid: string): string {
  return `mrcontrol-linear-schedules-v1-${uid}`;
}

function readLocalLinearSchedules(uid: string): LinearScheduleRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(lsCacheKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LinearScheduleRecord[];
    return Array.isArray(parsed)
      ? parsed.sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0))
      : [];
  } catch {
    return [];
  }
}

function writeLocalLinearSchedules(uid: string, items: LinearScheduleRecord[]) {
  if (typeof window === 'undefined') return;
  try {
    const sorted = [...items].sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));
    localStorage.setItem(lsCacheKey(uid), JSON.stringify(sorted));
    window.dispatchEvent(new CustomEvent(LS_CACHE_EVENT, { detail: { uid } }));
  } catch (err) {
    console.warn('Linear schedule localStorage cache skipped (quota):', err);
  }
}

export function useLinearSchedules(uid: string): {
  schedules: LinearScheduleRecord[];
  loading: boolean;
  localFallback: boolean;
} {
  const [schedules, setSchedules] = useState<LinearScheduleRecord[]>(() =>
    readLocalLinearSchedules(uid)
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [localFallback, setLocalFallback] = useState<boolean>(false);

  useEffect(() => {
    const hydrateFromLocal = () => {
      setSchedules(readLocalLinearSchedules(uid));
    };
    hydrateFromLocal();

    const onLocalEvt = (ev: Event) => {
      const detail = (ev as CustomEvent<{ uid?: string }>).detail;
      if (!detail || detail.uid === uid) hydrateFromLocal();
    };
    window.addEventListener(LS_CACHE_EVENT, onLocalEvt);

    const q = query(linearSchedulesCol(uid), orderBy('uploadedAt', 'desc'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const remote = snap.docs.map(
          (d) => ({ ...(d.data() as Omit<LinearScheduleRecord, 'id'>), id: d.id })
        );
        const local = readLocalLinearSchedules(uid);
        const remoteIds = new Set(remote.map((r) => r.id));
        // При обединяване запазваме и евентуални локално кеширани (все още несинхронизирани) графици
        const merged = [
          ...remote.map((r) => {
            if (r.payloadChunksCount && r.tasks.length === 0) {
              const cached = local.find((l) => l.id === r.id);
              if (cached && cached.tasks.length > 0) return { ...r, tasks: cached.tasks, dependencies: cached.dependencies };
            }
            return r;
          }),
          ...local.filter((l) => !remoteIds.has(l.id)),
        ].sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));

        setSchedules(merged);
        setLoading(false);
        setLocalFallback(false);
        try {
          localStorage.setItem(lsCacheKey(uid), JSON.stringify(merged));
        } catch {
          /* ignore quota */
        }
      },
      (err) => {
        console.warn('Linear schedules Firestore subscription fallback to localStorage:', err);
        setSchedules(readLocalLinearSchedules(uid));
        setLoading(false);
        setLocalFallback(true);
      }
    );

    return () => {
      window.removeEventListener(LS_CACHE_EVENT, onLocalEvt);
      unsub();
    };
  }, [uid]);

  return { schedules, loading, localFallback };
}

export async function saveLinearSchedule(
  uid: string,
  payload: Omit<LinearScheduleRecord, 'id'>
): Promise<LinearScheduleRecord> {
  const ref = doc(linearSchedulesCol(uid));
  const id = ref.id;
  const fullRecord: LinearScheduleRecord = JSON.parse(
    JSON.stringify({ ...payload, id })
  ) as LinearScheduleRecord;

  // 1) Незабавен запис в локалния кеш (работи и офлайн / след презареждане)
  const existingLocal = readLocalLinearSchedules(uid).filter((x) => x.id !== id);
  writeLocalLinearSchedules(uid, [fullRecord, ...existingLocal]);

  // 2) Запис във Firestore (`users/{uid}/linear_schedules/{id}`), с авто-разделяне ако >750KB
  try {
    const serialized = JSON.stringify(fullRecord);
    if (serialized.length > LS_FIRESTORE_MAX_BYTES) {
      const payloadJson = JSON.stringify({
        tasks: fullRecord.tasks,
        dependencies: fullRecord.dependencies,
      });
      const chunks: string[] = [];
      for (let i = 0; i < payloadJson.length; i += CHUNK_SIZE) {
        chunks.push(payloadJson.slice(i, i + CHUNK_SIZE));
      }
      const batch = writeBatch(db);
      chunks.forEach((chunkData, idx) => {
        batch.set(doc(docChunksCol(uid), `ls_${id}_${idx}`), {
          docId: id,
          kind: 'linear_schedule',
          idx,
          data: chunkData,
        });
      });
      await track(batch.commit());

      const metaOnly: Omit<LinearScheduleRecord, 'id'> = {
        ...payload,
        tasks: [],
        dependencies: [],
        payloadChunksCount: chunks.length,
      };
      await track(setDoc(ref, JSON.parse(JSON.stringify(metaOnly))));
    } else {
      const { id: _ignored, ...docBody } = fullRecord;
      void _ignored;
      await track(setDoc(ref, docBody));
    }
  } catch (err) {
    console.warn('Firestore save for linear_schedule deferred to local cache:', err);
  }

  return fullRecord;
}

export async function loadLinearScheduleFull(
  uid: string,
  record: LinearScheduleRecord
): Promise<LinearScheduleRecord> {
  const chunksCount = record.payloadChunksCount ?? 0;
  if (!chunksCount || record.tasks.length > 0) return record;
  try {
    const parts: string[] = [];
    for (let i = 0; i < chunksCount; i++) {
      const snap = await getDoc(doc(docChunksCol(uid), `ls_${record.id}_${i}`));
      if (snap.exists()) {
        parts.push(String(snap.data().data ?? ''));
      }
    }
    if (parts.length > 0) {
      const parsed = JSON.parse(parts.join('')) as {
        tasks?: LinearScheduleRecord['tasks'];
        dependencies?: LinearScheduleRecord['dependencies'];
      };
      return {
        ...record,
        tasks: parsed.tasks ?? [],
        dependencies: parsed.dependencies ?? [],
      };
    }
  } catch (err) {
    console.warn('Failed loading chunked linear schedule payload:', err);
  }
  return record;
}

export async function deleteLinearSchedule(
  uid: string,
  record: Pick<LinearScheduleRecord, 'id' | 'payloadChunksCount'>
): Promise<void> {
  const existingLocal = readLocalLinearSchedules(uid).filter((x) => x.id !== record.id);
  writeLocalLinearSchedules(uid, existingLocal);

  try {
    const chunksCount = record.payloadChunksCount ?? 0;
    for (let i = 0; i < chunksCount; i++) {
      await track(deleteDoc(doc(docChunksCol(uid), `ls_${record.id}_${i}`)));
    }
    await track(deleteDoc(linearScheduleRef(uid, record.id)));
  } catch (err) {
    console.warn('Firestore delete for linear_schedule skipped:', err);
  }
}

/* ---------- import ---------- */
export async function importAll(
  uid: string,
  data: {
    sites?: Site[];
    office?: OfficeData;
    registers?: {
      suppliers?: SupplierRecord[];
      invoices?: InvoiceRecord[];
      machines?: MachineRecord[];
      subcontractors?: SubcontractorRecord[];
    };
  }
) {
  const batch = writeBatch(db);
  (data.sites ?? []).forEach((s) => {
    const { id, ...rest } = s;
    batch.set(siteRef(uid, id || uid8()), { ...emptySite({}), ...rest });
  });
  if (data.office) batch.set(officeRef(uid), data.office, { merge: true });
  if (data.registers) {
    (data.registers.suppliers ?? []).forEach(({ id, ...rest }) => {
      batch.set(registerDoc(uid, 'suppliers', id || uid8()), rest);
    });
    (data.registers.invoices ?? []).forEach(({ id, ...rest }) => {
      batch.set(registerDoc(uid, 'invoices', id || uid8()), rest);
    });
    (data.registers.machines ?? []).forEach(({ id, ...rest }) => {
      batch.set(registerDoc(uid, 'machines', id || uid8()), rest);
    });
    (data.registers.subcontractors ?? []).forEach(({ id, ...rest }) => {
      batch.set(registerDoc(uid, 'subcontractors', id || uid8()), rest);
    });
  }
  await track(batch.commit());
}
