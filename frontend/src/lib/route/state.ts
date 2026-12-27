// 「今日の配布リスト」の受け取りと、道順画面の状態を端末に残す処理
import { gasGet, gasPost } from '../gasClient';
import type { LatLng } from './graph';
import type { Route } from './plan';
import { todayText } from './candidates';

export interface FlyerPlan { id: string; date: string; title: string; ids: string[] }

export interface Saved {
  planId: string;
  groupKey: string | null;
  car: LatLng | null;
  route: Route | null;
  skipped: string[];
  driveKeys: string[]; // 車で回る順
  excluded?: string[]; // 今日は行かないと決めた家（飛ばした家は後で回る。こちらは回らない）
  last?: LatLng;       // 最後に配った家の場所（位置が取れないときの出発点）
  removed?: string[];  // この画面から削除した家（「まだ無いピン」に数えない）
}

const PLAN_KEY = 'paint-map-flyer-plan';
const STATE_KEY = 'paint-map-route';

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 容量不足などは無視（開いている間は動く） */ }
}

// 今日のリストは選んだ人ごと。端末の控えも名前ごとに分ける
const planKey = (user: string) => `${PLAN_KEY}:${user}`;
const pendingKey = (user: string) => `${PLAN_KEY}-pending:${user}`;

// 名前で分ける前の控え（公開した直後に配っている途中でも続きが出るように）も見る
export const cachedPlan = (user: string) => read<FlyerPlan>(planKey(user)) ?? read<FlyerPlan>(PLAN_KEY);

/** 電波が無いときに選んだリストを、サーバーへ送り直す。送れなければ false */
async function sendPending(user: string): Promise<boolean> {
  const pending = read<FlyerPlan>(pendingKey(user));
  if (!pending) return true;
  // 日をまたいだ未送信は、新しいリストを上書きしないように捨てる
  if (pending.date !== todayText()) { localStorage.removeItem(pendingKey(user)); return true; }
  try {
    const res = await gasPost({ action: 'save_flyer_pick', data: { user, ...pending } });
    if (!res.success) return false;
    // 送っている間に選び直していたら、そちらは残す
    if (read<FlyerPlan>(pendingKey(user))?.id === pending.id) localStorage.removeItem(pendingKey(user));
    return true;
  } catch {
    return false;
  }
}

/** サーバーの今日の配布リスト。取れないときは端末の控え */
export async function fetchPlan(user: string): Promise<{ plan: FlyerPlan | null; offline: boolean }> {
  if (!(await sendPending(user))) return { plan: cachedPlan(user), offline: true };
  try {
    const res = await gasGet<FlyerPlan | null>('flyer_plan', { user });
    if (res.success) {
      write(planKey(user), res.data ?? null);
      return { plan: res.data ?? null, offline: false };
    }
  } catch { /* 電波が無い */ }
  return { plan: cachedPlan(user), offline: true };
}

/** 候補を今日のリストにする。端末にはすぐ反映し、サーバーへは後から送れる */
export function choosePlan(user: string, title: string, ids: string[]): { plan: FlyerPlan; sent: Promise<boolean> } {
  const plan = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, date: todayText(), title, ids };
  write(planKey(user), plan);
  write(pendingKey(user), plan);
  return { plan, sent: sendPending(user) };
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
