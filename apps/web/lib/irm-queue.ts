/**
 * IRM Phase 3 — the PM's upload queue (Architecture §5 steps 3–4, M05). Every capture is saved on the phone (IndexedDB)
 * with its device time, GPS and accuracy the moment it is taken, so nothing is lost without signal or if the app closes.
 * When online, each item is sent as: init (metadata) → 5 MB parts → complete; after a dropped connection it asks the
 * server which parts are missing and sends only those. On iPhone the queue runs while the app is open.
 */
import { ApiCallError, api, csrfToken } from './api';

export type QueueStatus = 'WAITING' | 'UPLOADING' | 'UPLOADED' | 'FAILED';
export interface QueueItem {
  /** updateId for a site update; materialId (Phase 4) for a material arrival photo. */
  id: string; updateId: string; materialId?: string; projectName: string; milestoneName: string;
  kind: 'PHOTO' | 'VIDEO'; mimeType: string; size: number; blob?: Blob;
  capturedAt: string; latitude: number; longitude: number; accuracyM: number; durationS: number | null; device: string;
  status: QueueStatus; progress: number; mediaId?: string; error?: string; createdAt: string; doneAt?: string;
}

const DB = 'sgk-irm-queue';
const STORE = 'items';
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export const allItems = async (): Promise<QueueItem[]> => ((await tx<QueueItem[]>('readonly', (s) => s.getAll() as IDBRequest<QueueItem[]>)) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const put = (i: QueueItem) => tx('readwrite', (s) => s.put(i));
export const removeItem = (id: string) => tx('readwrite', (s) => s.delete(id));

const listeners = new Set<() => void>();
export function onQueueChange(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => listeners.forEach((f) => f());

/** Saves a capture on the phone at once, then tries to upload it. */
export async function enqueue(item: Omit<QueueItem, 'id' | 'status' | 'progress' | 'createdAt' | 'size'> & { blob: Blob }): Promise<QueueItem> {
  const q: QueueItem = { ...item, id: crypto.randomUUID(), size: item.blob.size, status: 'WAITING', progress: 0, createdAt: new Date().toISOString() };
  await put(q);
  changed();
  void runQueue();
  return q;
}

/** "Retry now" on a failed item: back to waiting (a refusal such as "outside the site" will fail again). */
export async function retry(id: string) {
  const all = await allItems();
  const i = all.find((x) => x.id === id);
  if (!i || !i.blob) return;
  await put({ ...i, status: 'WAITING', error: undefined });
  changed();
  void runQueue();
}

const sendPart = async (mediaId: string, n: number, part: Blob) => {
  const f = new FormData();
  f.append('chunk', part, `part-${n}`);
  const csrf = csrfToken();
  const r = await fetch(`/api/v1/irm/admin/media/${mediaId}/chunks/${n}`, { method: 'PUT', body: f, credentials: 'same-origin', headers: csrf ? { 'X-CSRF-Token': csrf } : {} });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({})))?.error ?? {};
    throw new ApiCallError(r.status, e.code ?? 'INTERNAL_ERROR', e.message ?? 'Upload failed', e.details);
  }
};

/** A refusal the server will repeat (bad GPS, outside, too old, duplicate): stop and show why; network trouble: retry later. */
const final = (e: unknown) => e instanceof ApiCallError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429;
const why = (e: unknown) => {
  if (!(e instanceof ApiCallError)) return 'No connection. It will upload by itself.';
  const f = (e.details?.fields ?? {}) as Record<string, string>;
  return Object.values(f)[0] ?? e.message;
};

let running = false;
/** Uploads everything waiting, one item at a time. Safe to call often. */
export async function runQueue(): Promise<void> {
  if (running || typeof navigator === 'undefined' || !navigator.onLine) return;
  running = true;
  try {
    for (const item of (await allItems()).reverse()) {
      if ((item.status !== 'WAITING' && item.status !== 'UPLOADING') || !item.blob) continue;
      let i: QueueItem = { ...item, status: 'UPLOADING' };
      await put(i); changed();
      try {
        if (!i.mediaId) {
          const r = await api<{ mediaId: string; chunkBytes: number; chunks: number }>(i.materialId ? `/irm/admin/materials/${i.materialId}/media` : `/irm/admin/updates/${i.updateId}/media`, {
            method: 'POST',
            body: { kind: i.kind, mimeType: i.mimeType, sizeBytes: i.size, capturedAt: i.capturedAt, clientNow: new Date().toISOString(), latitude: i.latitude, longitude: i.longitude, accuracyM: i.accuracyM, durationS: i.durationS, device: i.device },
          });
          i = { ...i, mediaId: r.mediaId };
          await put(i);
        }
        const st = await api<{ processing: string; missing: number[]; received: number[] }>(`/irm/admin/media/${i.mediaId}/upload`);
        if (st.processing === 'UPLOADING') {
          const CH = 5 * 1024 * 1024;
          const total = Math.ceil(i.size / CH);
          let done = total - st.missing.length;
          for (const n of st.missing) {
            await sendPart(i.mediaId!, n, i.blob!.slice(n * CH, Math.min(i.size, (n + 1) * CH)));
            done += 1;
            i = { ...i, progress: done / total };
            await put(i); changed();
          }
          await api(`/irm/admin/media/${i.mediaId}/complete`, { method: 'POST' });
        }
        i = { ...i, status: 'UPLOADED', progress: 1, blob: undefined, doneAt: new Date().toISOString(), error: undefined };
      } catch (e) {
        i = final(e) ? { ...i, status: 'FAILED', error: why(e) } : { ...i, status: 'WAITING', error: why(e) };
        if (final(e) && i.mediaId && e instanceof ApiCallError && e.code === 'NOT_FOUND') i = { ...i, mediaId: undefined };
      }
      await put(i); changed();
      if (i.status === 'WAITING') break; // offline again: stop and wait for the next try
    }
    // Uploaded items stay listed for a day, then go.
    for (const x of await allItems()) if (x.status === 'UPLOADED' && x.doneAt && Date.now() - Date.parse(x.doneAt) > 86_400_000) await removeItem(x.id);
  } finally {
    running = false;
    changed();
  }
}

let started = false;
/** Starts the background loop once per page load: on coming online, and every 20 seconds. */
export function startQueue() {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => void runQueue());
  setInterval(() => void runQueue(), 20_000);
  void runQueue();
}

export const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

/**
 * The server refuses shots older than this many hours (settings: irm_proof_max_age_hours). Kept on the phone whenever a
 * PM screen loads it, so the M05 "No signal" banner can show it while offline.
 */
const MAX_AGE_KEY = 'sgk-irm-max-age-hours';
export function rememberMaxAgeHours(h: number) {
  try { if (Number.isFinite(h) && h > 0) localStorage.setItem(MAX_AGE_KEY, String(h)); } catch { /* private mode */ }
}
export function knownMaxAgeHours(): number | null {
  try { const v = Number(localStorage.getItem(MAX_AGE_KEY)); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}

/** Shown when the camera is asked for but the project has no site pin (the camera cannot check the boundary). */
export const NO_PIN = 'This site has no location pin yet. Ask Admin to set it.';
