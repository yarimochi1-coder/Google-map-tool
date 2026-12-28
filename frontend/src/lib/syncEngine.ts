import {
  getAllSyncQueue,
  removeSyncQueueItem,
  addToSyncQueue,
  getAllProperties as getLocalProperties,
  getProperty as getLocalProperty,
  putAllProperties,
  setMeta,
} from './db';
import { gasPost, gasGet } from './gasClient';
import type { Property, SyncQueueItem } from '../types';

// 送信に失敗した操作は捨てずに、間隔を空けて送り直す（5秒→10秒→…最大10分おき）。
// 以前は5回失敗すると捨てていたため、電波が悪い時や混み合った時に作ったピンが消えていた
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;

// 消えたピンを手元から復元する対象: 作ってからこの日数以内のもの
const RESTORE_WITHIN_DAYS = 14;
// 一度にこれより多く復元が必要に見えるときは、何かがおかしいので復元しない
const RESTORE_MAX_AT_ONCE = 30;

// 同時実行防止フラグ
let isProcessing = false;

export async function processQueue(): Promise<{ synced: number; failed: number }> {
  if (isProcessing) return { synced: 0, failed: 0 };
  isProcessing = true;
  try {
    return await _processQueueImpl();
  } finally {
    isProcessing = false;
  }
}

function retryDelay(retryCount: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** retryCount, RETRY_MAX_MS);
}

// 同じピンへの操作は順番を守る（作成が届く前に変更を送らない）ためのキー
function orderKey(item: SyncQueueItem): string | null {
  return item.action === 'log_visit' ? null : item.data.id;
}

async function _processQueueImpl(): Promise<{ synced: number; failed: number }> {
  const queue = await getAllSyncQueue(); // 古い順
  let synced = 0;
  let failed = 0;
  const blocked = new Set<string>();
  const now = Date.now();

  for (const item of queue) {
    const key = orderKey(item);
    if (key && blocked.has(key)) continue;
    if (item.nextRetryAt && item.nextRetryAt > now) {
      if (key) blocked.add(key);
      continue;
    }

    let ok = false;
    let error = '';
    try {
      let res = await gasPost({ action: item.action, data: item.data });
      // サーバーにそのピンが無い（作成が届いていない・消えた）→ 手元の全データで作り直す
      if (!res.success && res.error === 'not_found' && item.action === 'update') {
        const local = await getLocalProperty(item.data.id);
        if (local) res = await gasPost({ action: 'create', data: { ...local, ...item.data } });
      }
      // 権限が無い操作（管理者でない人の削除）は、送り直しても通らないので待ちから外す。サーバーの内容が正になる
      ok = res.success || res.error === 'forbidden';
      error = res.error ?? '';
    } catch (e) {
      error = String(e);
    }

    if (ok) {
      await removeSyncQueueItem(item.id);
      synced++;
    } else {
      await addToSyncQueue({
        ...item,
        retryCount: item.retryCount + 1,
        nextRetryAt: Date.now() + retryDelay(item.retryCount),
        lastError: error,
      });
      if (key) blocked.add(key);
      failed++;
    }
  }

  return { synced, failed };
}

// "2026-12-13T05:00:00Z" と "2026/12/13 14:00:00" のどちらも読む。読めなければ 0
function toTime(s: unknown): number {
  const m = String(s ?? '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : 0;
}

function coordKey(p: { lat: number; lng: number }): string {
  return `${Number(p.lat).toFixed(6)}_${Number(p.lng).toFixed(6)}`;
}

// サーバーで削除されたピンのID（アプリから削除したもの）。取れなければ null（その場合は復元しない）
async function fetchDeletedIds(): Promise<Set<string> | null> {
  try {
    const res = await gasGet<string[]>('deleted_ids');
    if (res.success && Array.isArray(res.data)) return new Set(res.data.map(String));
  } catch {
    // 何もしない
  }
  return null;
}

export async function fullSync(): Promise<Property[]> {
  let serverData: Property[];
  try {
    const res = await gasGet<Property[]>('list');
    if (!res.success || !Array.isArray(res.data)) {
      console.warn('Full sync failed, keeping local data:', res.error);
      return getLocalProperties();
    }
    serverData = res.data;
  } catch {
    // Network error: keep local data, don't wipe anything
    console.warn('Full sync failed, keeping local data');
    return getLocalProperties();
  }

  // 手元のデータと送信待ちは、サーバーの返事が来てから読む。
  // 先に読むと、同期の最中に追加・変更したピンが古いデータで上書きされて消えたように見える
  const localData = (await getLocalProperties()).filter((p) => p.id && typeof p.id === 'string');
  const pendingQueue = await getAllSyncQueue();

  // SAFETY: Never replace local data with empty server data
  // if local has records. This prevents accidental data loss.
  if (serverData.length === 0 && localData.length > 0) {
    console.warn('Server returned empty data but local has records. Keeping local data.');
    return localData;
  }

  const pendingChangeIds = new Set(
    pendingQueue.filter((q) => q.action === 'create' || q.action === 'update').map((q) => q.data.id)
  );
  const pendingDeleteIds = new Set(
    pendingQueue.filter((q) => q.action === 'delete').map((q) => q.data.id)
  );

  // ID が無いデータは除外（破損データ対策）
  const validServerData = serverData.filter((p) => p.id && typeof p.id === 'string');
  const mergedMap = new Map<string, Property>();
  for (const p of validServerData) {
    if (!pendingDeleteIds.has(p.id)) mergedMap.set(p.id, p);
  }
  // 送信待ちの変更があるピンは手元を優先（まだサーバーに届いていない変更を消さない）
  for (const p of localData) {
    if (pendingChangeIds.has(p.id)) mergedMap.set(p.id, p);
  }

  // 自分が作ったのにサーバーから無くなっているピンを、手元のデータから作り直す
  const restored = await restoreLostPins(validServerData, localData, mergedMap, pendingChangeIds, pendingDeleteIds);
  for (const p of restored) mergedMap.set(p.id, p);

  const merged = Array.from(mergedMap.values());
  await putAllProperties(merged);
  await setMeta('lastSyncTime', new Date().toISOString());
  return merged;
}

async function restoreLostPins(
  serverData: Property[],
  localData: Property[],
  mergedMap: Map<string, Property>,
  pendingChangeIds: Set<string>,
  pendingDeleteIds: Set<string>,
): Promise<Property[]> {
  const me = localStorage.getItem('paint-map-username') ?? '';
  if (!me) return [];
  const since = Date.now() - RESTORE_WITHIN_DAYS * 86_400_000;
  const serverCoords = new Set(serverData.map(coordKey));

  const candidates = localData.filter((p) =>
    !mergedMap.has(p.id) &&
    !pendingChangeIds.has(p.id) &&
    !pendingDeleteIds.has(p.id) &&
    p.staff === me &&
    toTime(p.created_at) >= since &&
    // 同じ場所にサーバーのピンがある＝重複として整理されたもの。作り直さない
    !serverCoords.has(coordKey(p))
  );
  if (candidates.length === 0) return [];

  // アプリから削除したピンは作り直さない（削除記録が取れないときは何もしない）
  const deletedIds = await fetchDeletedIds();
  if (!deletedIds) return [];
  const lost = candidates.filter((p) => !deletedIds.has(p.id));
  if (lost.length === 0) return [];
  if (lost.length > RESTORE_MAX_AT_ONCE) {
    console.warn(`Restore skipped: ${lost.length} pins look lost, which is unexpectedly many`);
    return [];
  }

  for (const p of lost) {
    await addToSyncQueue(createSyncQueueItem('create', p));
  }
  console.warn(`Restoring ${lost.length} pins missing on the server`);
  return lost;
}

export function createSyncQueueItem(
  action: SyncQueueItem['action'],
  data: SyncQueueItem['data']
): SyncQueueItem {
  return {
    id: crypto.randomUUID(),
    action,
    data,
    timestamp: Date.now(),
    retryCount: 0,
  };
}
