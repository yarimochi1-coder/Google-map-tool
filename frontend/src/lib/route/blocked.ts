// 現場で「この道は通れない」と付けた区間。全員で共有し（GAS の blocked_roads）、道順に使わない
import { gasGet, gasPost } from '../gasClient';

export interface BlockedRoad { id: string; line: number[]; user: string; at: string } // line = [緯度, 経度, ...]（10万倍の整数）
interface Change { action: 'add_blocked_road' | 'remove_blocked_road'; data: { id: string; line?: number[]; user: string } }

const KEY = 'paint-map-blocked';
const PENDING = 'paint-map-blocked-pending';
const read = <T>(key: string, none: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? none; } catch { return none; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 容量不足 */ } };

export const cachedBlocked = () => read<BlockedRoad[]>(KEY, []);

// 送る処理は1本だけ走らせる（同時に走ると、付けた直後の取り消しが送られずに消える）
let sending: Promise<boolean> | null = null;
function send(): Promise<boolean> {
  sending ??= drain().finally(() => { sending = null; });
  return sending;
}

/** 送っていない追加・取り消しを順に送る。送れなければ残す */
async function drain(): Promise<boolean> {
  for (let queue = read<Change[]>(PENDING, []); queue.length; queue = read<Change[]>(PENDING, [])) {
    try {
      const res = await gasPost({ ...queue[0] });
      if (!res.success) return false;
    } catch { return false; }
    write(PENDING, read<Change[]>(PENDING, []).slice(1));
  }
  return true;
}

/** 共有の一覧を読む。読めないとき（電波なし・GAS が未対応）は端末の控え */
export async function fetchBlocked(): Promise<BlockedRoad[]> {
  if (!(await send())) return cachedBlocked();
  try {
    const res = await gasGet<BlockedRoad[]>('blocked_roads');
    if (res.success && Array.isArray(res.data)) { write(KEY, res.data); return res.data; }
  } catch { /* 電波が無い */ }
  return cachedBlocked();
}

const queue = (change: Change) => { write(PENDING, [...read<Change[]>(PENDING, []), change]); void send(); };

export function addBlocked(line: number[], user: string): BlockedRoad[] {
  const road = { id: crypto.randomUUID(), line, user, at: new Date().toISOString() };
  write(KEY, [...cachedBlocked(), road]);
  queue({ action: 'add_blocked_road', data: { id: road.id, line, user } });
  return cachedBlocked();
}

export function removeBlocked(id: string, user: string): BlockedRoad[] {
  write(KEY, cachedBlocked().filter((r) => r.id !== id));
  queue({ action: 'remove_blocked_road', data: { id, user } });
  return cachedBlocked();
}
