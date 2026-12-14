import { useState, useEffect, useCallback, useRef } from 'react';
import type { Property, PropertyStatus } from '../types';
import * as db from '../lib/db';
import { processQueue, fullSync, createSyncQueueItem } from '../lib/syncEngine';
import { useOnlineStatus } from './useOnlineStatus';

export function useProperties() {
  const [properties, setProperties] = useState<Property[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const isOnline = useOnlineStatus();
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    (async () => {
      const local = await db.getAllProperties();
      setProperties(dedup(local));
      const pending = await db.getAllSyncQueue();
      setPendingCount(pending.length);
      const lastSync = await db.getMeta('lastSyncTime');
      if (lastSync) setLastSyncTime(lastSync);
    })();
  }, []);

  const dedup = (props: Property[]): Property[] => {
    const map = new Map<string, Property>();
    for (const p of props) {
      if (p.id) map.set(p.id, p);
    }
    return Array.from(map.values());
  };

  const doSync = useCallback(async () => {
    if (!isOnline) return;
    setIsSyncing(true);
    try {
      await processQueue();
      const serverData = await fullSync();
      const pending = await db.getAllSyncQueue();
      // 同期の最中に作ったピン（まだ送信待ち）は画面から消さない
      const pendingCreateIds = new Set(pending.filter((q) => q.action === 'create').map((q) => q.data.id));
      setProperties((prev) => {
        const map = new Map(dedup(serverData).map((p) => [p.id, p]));
        for (const p of prev) {
          if (!map.has(p.id) && pendingCreateIds.has(p.id)) map.set(p.id, p);
        }
        return Array.from(map.values());
      });
      setPendingCount(pending.length);
      setLastSyncTime(new Date().toISOString());
    } catch (e) {
      console.warn('Sync failed:', e);
    } finally {
      setIsSyncing(false);
    }
  }, [isOnline]);

  useEffect(() => {
    if (isOnline) {
      doSync();
      syncIntervalRef.current = setInterval(doSync, 5 * 60 * 1000);
    }
    return () => {
      if (syncIntervalRef.current) clearInterval(syncIntervalRef.current);
    };
  }, [isOnline, doSync]);

  const triggerSyncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerSync = useCallback(() => {
    if (!isOnline) return;
    // 1秒以内の連続呼び出しを1回にまとめる
    if (triggerSyncTimeoutRef.current) clearTimeout(triggerSyncTimeoutRef.current);
    triggerSyncTimeoutRef.current = setTimeout(() => {
      processQueue().then(() => db.getAllSyncQueue().then((q) => setPendingCount(q.length)));
    }, 1000);
  }, [isOnline]);

  const getStaff = () => localStorage.getItem('paint-map-username') ?? '';

  // Log visit to history (every status change / visit is recorded)
  const logVisit = useCallback(
    async (propertyId: string, status: PropertyStatus, memo = '') => {
      const visitData = {
        id: crypto.randomUUID(),
        property_id: propertyId,
        status,
        staff: getStaff(),
        visited_at: new Date().toLocaleString('ja-JP'),
        memo,
      };
      const queueItem = createSyncQueueItem('log_visit', visitData as unknown as Property);
      await db.addToSyncQueue(queueItem);
      setPendingCount((c) => c + 1);
      triggerSync();
    },
    [triggerSync]
  );

  const addProperty = useCallback(
    async (data: Omit<Property, 'id' | 'created_at' | 'updated_at' | 'visit_count'>) => {
      const now = new Date().toISOString();
      const property: Property = {
        ...data,
        id: crypto.randomUUID(),
        created_at: now,
        updated_at: now,
        visit_count: 0,
      };

      setProperties((prev) => [...prev, property]);
      await db.putProperty(property);

      const queueItem = createSyncQueueItem('create', property);
      await db.addToSyncQueue(queueItem);
      setPendingCount((c) => c + 1);

      // Log initial visit
      await logVisit(property.id, property.status);

      triggerSync();
      return property;
    },
    [logVisit, triggerSync]
  );

  const updateProperty = useCallback(
    async (id: string, changes: Partial<Property>) => {
      const updated = { ...changes, id, updated_at: new Date().toISOString() };

      setProperties((prev) =>
        prev.map((p) => (p.id === id ? { ...p, ...updated } : p))
      );

      const existing = await db.getProperty(id);
      if (existing) {
        await db.putProperty({ ...existing, ...updated });
      }

      // 送信データから空文字列・undefined を除去（サーバーでの空上書き防止）
      const cleanedForSync: any = {};
      for (const key of Object.keys(updated)) {
        const val = (updated as any)[key];
        if (val === undefined || val === null) continue;
        if (val === '' && key !== 'memo' && key !== 'rejection_reason' && key !== 'revisit' && key !== 'car_grade') continue;
        cleanedForSync[key] = val;
      }
      cleanedForSync.id = id; // id は必須なので必ず入れる

      const queueItem = createSyncQueueItem('update', cleanedForSync as Property);
      await db.addToSyncQueue(queueItem);
      setPendingCount((c) => c + 1);
      triggerSync();
    },
    [triggerSync]
  );

  const updateStatus = useCallback(
    async (id: string, status: PropertyStatus) => {
      const now = new Date().toLocaleString('ja-JP');
      const today = new Date();
      const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const prop = properties.find((p) => p.id === id);

      // 同日にすでに訪問記録済みならvisit_countを増やさない（ステータス修正扱い）
      const lastDate = prop?.last_visit_date || '';
      // "2026/4/12 14:30" → "2026-04-12" にゼロ埋めして正規化
      const rawParts = lastDate.split(' ')[0].split('T')[0].replace(/\//g, '-');
      const m = rawParts.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      const lastDatePart = m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
      const alreadyVisitedToday = lastDatePart === todayStr;

      await updateProperty(id, {
        status,
        // 担当は登録者のまま固定（空欄の古いデータだけ補完）。
        // 上書きすると他人が触った瞬間にそのピンの担当が移ってしまう
        ...(prop?.staff ? {} : { staff: getStaff() }),
        last_visit_date: now,
        visit_count: alreadyVisitedToday
          ? (prop?.visit_count ?? 0)
          : (prop?.visit_count ?? 0) + 1,
      });
      // 同日修正でもhistoryには記録（分析用）
      await logVisit(id, status, alreadyVisitedToday ? 'ステータス修正' : '');
    },
    [updateProperty, logVisit, properties]
  );

  const incrementVisit = useCallback(
    async (id: string) => {
      const prop = properties.find((p) => p.id === id);
      if (!prop) return;
      await updateProperty(id, {
        visit_count: prop.visit_count + 1,
        ...(prop.staff ? {} : { staff: getStaff() }),
        last_visit_date: new Date().toLocaleString('ja-JP'),
      });
      await logVisit(id, prop.status, '再訪問');
    },
    [properties, updateProperty, logVisit]
  );

  const clearAllLocal = useCallback(async () => {
    // 未同期データがある場合は警告
    const pending = await db.getAllSyncQueue();
    if (pending.length > 0) {
      const confirmed = window.confirm(
        `未同期のデータが${pending.length}件あります。削除するとサーバーに反映されていないデータが失われます。続行しますか？`
      );
      if (!confirmed) return;
    }
    setProperties([]);
    setPendingCount(0);
    // Delete IndexedDB
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('paint-map-app');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
    // Also clear localStorage layer pins
    localStorage.removeItem('paint-map-layer-pins');
  }, []);

  const removeProperty = useCallback(
    async (id: string) => {
      setProperties((prev) => prev.filter((p) => p.id !== id));
      await db.deleteProperty(id);
      const queueItem = createSyncQueueItem('delete', { id } as Property);
      await db.addToSyncQueue(queueItem);
      setPendingCount((c) => c + 1);
      triggerSync();
    },
    [triggerSync]
  );

  const importProperties = useCallback(
    async (items: Property[]) => {
      setProperties((prev) => [...prev, ...items]);
      for (const item of items) {
        await db.putProperty(item);
        const queueItem = createSyncQueueItem('create', item);
        await db.addToSyncQueue(queueItem);
      }
      setPendingCount((c) => c + items.length);
      triggerSync();
    },
    [triggerSync]
  );

  return {
    properties,
    addProperty,
    updateProperty,
    updateStatus,
    incrementVisit,
    removeProperty,
    importProperties,
    clearAllLocal,
    isSyncing,
    pendingCount,
    lastSyncTime,
    forceSync: doSync,
  };
}
