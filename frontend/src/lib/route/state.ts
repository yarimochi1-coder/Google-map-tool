// 「今日の配布リスト」の受け取りと、道順画面の状態を端末に残す処理
import { gasGet } from '../gasClient';
import type { LatLng } from './graph';
import type { Route } from './plan';

export interface FlyerPlan { id: string; date: string; title: string; ids: string[] }

export interface Saved {
  planId: string;
  groupKey: string | null;
  car: LatLng | null;
  route: Route | null;
  skipped: string[];
  driveKeys: string[]; // 車で回る順
}

const PLAN_KEY = 'paint-map-flyer-plan';
const STATE_KEY = 'paint-map-route';

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 容量不足などは無視（開いている間は動く） */ }
}

export const cachedPlan = () => read<FlyerPlan>(PLAN_KEY);

/** サーバーの最新の配布リスト。取れないときは端末の控え */
export async function fetchPlan(): Promise<{ plan: FlyerPlan | null; offline: boolean }> {
  try {
    const res = await gasGet<FlyerPlan | null>('flyer_plan');
    if (res.success) {
      write(PLAN_KEY, res.data ?? null);
      return { plan: res.data ?? null, offline: false };
    }
  } catch { /* 電波が無い */ }
  return { plan: cachedPlan(), offline: true };
}

export function loadState(planId: string): Saved {
  const s = read<Saved>(STATE_KEY);
  return s && s.planId === planId ? s : { planId, groupKey: null, car: null, route: null, skipped: [], driveKeys: [] };
}
export const saveState = (s: Saved) => write(STATE_KEY, s);

// 実績: 1時間に約100枚。家が離れている所は歩く距離で決まる（過去の記録で時速約3.5km）
export const PACE_PER_HOUR = 100;
export const WALK_KMH = 3.5;

export function estimate(count: number, meters: number) {
  const byCount = (count / PACE_PER_HOUR) * 60;
  const byWalk = (meters / 1000 / WALK_KMH) * 60;
  return { minutes: Math.ceil(Math.max(byCount, byWalk)), sparse: byWalk > byCount * 1.15 };
}

export const formatMinutes = (m: number) => (m < 60 ? `約${m}分` : `約${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`);
export const formatMeters = (m: number) => (m < 1000 ? `${Math.round(m / 5) * 5}m` : `${(m / 1000).toFixed(1)}km`);
