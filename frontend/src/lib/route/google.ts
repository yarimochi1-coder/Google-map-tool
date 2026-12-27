// 道順の線と距離を Google の徒歩ルートにする。回る順は端末で決め、決まった順の家と家の間だけを聞く。
// Google へ送るのは緯度・経度だけ（名前・住所・ピンの番号・担当者は送らない）。
// 控えるのは線の緯度・経度だけで、30日で捨てる（Google Maps Platform の決まり。距離は線から測り直す）。
// 使えないとき（電波・上限・許可なし・道が無い）は、端末の道の線をそのまま使う
import { metersBetween, type LatLng } from './graph.ts';
import type { Leg } from './plan.ts';

export const PER_REQUEST = 11;   // 1回で聞く区間の数（途中の地点10まで。これを超えると料金の区分が上がる）
export const DAY_LIMIT = 300;    // この端末で1日に問い合わせる回数の上限
export const MONTH_LIMIT = 9000; // 同じく1か月（無料の範囲は月1万回）
const KEEP_MS = 30 * 86_400_000;
const PAUSE_MS = 10 * 60_000;    // 失敗したら、しばらく聞かない
const MAX_KEPT = 4000;           // 控える区間の数の上限
const CACHE_KEY = 'paint-map-google-legs';
const COUNT_KEY = 'paint-map-google-count';
const BLOCKED_KEY = 'paint-map-blocked'; // 現場で「通れない」と付けた道の控え（blocked.ts）
const ON_M = 8;          // この距離以内で向きも同じ（35度まで）なら、その道を通っているとみなす
const ON_LENGTH_M = 15;  // その長さがこれ以上（短い道はその6割以上）なら、通れない道を通る線とする

/** 順に並んだ地点の、区間ごとの線を返す */
export type Compute = (points: LatLng[]) => Promise<LatLng[][]>;
export interface Store { getItem(key: string): string | null; setItem(key: string, value: string): void }
type Kept = Record<string, { at: number; line: number[] }>;

const point = (p: LatLng) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
const read = <T>(store: Store, key: string, none: T): T => {
  try { return (JSON.parse(store.getItem(key) ?? 'null') as T) ?? none; } catch { return none; }
};
const write = (store: Store, key: string, value: unknown) => {
  try { store.setItem(key, JSON.stringify(value)); } catch { /* 容量不足 */ }
};
const length = (line: LatLng[]) => line.slice(1).reduce((s, p, i) => s + metersBetween(line[i], p), 0);

/** 今日と今月の問い合わせ回数に1足す。上限を超えるなら false */
function count(store: Store, now: Date): boolean {
  const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`, month = day.slice(0, day.lastIndexOf('-'));
  const c = read(store, COUNT_KEY, { day, month, today: 0, total: 0 });
  const today = c.day === day ? c.today : 0, total = c.month === month ? c.total : 0;
  if (today >= DAY_LIMIT || total >= MONTH_LIMIT) return false;
  write(store, COUNT_KEY, { day, month, today: today + 1, total: total + 1 });
  return true;
}

/** line が、通れない道（[緯度, 経度, ...] を10万倍した整数）に沿って通るか。横切るだけは数えない */
export function followsBlocked(line: LatLng[], blocked: number[][]): boolean {
  return blocked.some((b) => {
    const road: LatLng[] = [];
    for (let i = 0; i + 1 < b.length; i += 2) road.push({ lat: b[i] / 1e5, lng: b[i + 1] / 1e5 });
    if (road.length < 2) return false;
    const xy = (p: LatLng) => ({ x: (p.lng - road[0].lng) * 91600, y: (p.lat - road[0].lat) * 110950 });
    const r = road.map(xy);
    const need = Math.min(ON_LENGTH_M, length(road) * 0.6);
    let on = 0;
    for (let i = 1; i < line.length; i++) {
      const a = xy(line[i - 1]), c = xy(line[i]), len = Math.hypot(c.x - a.x, c.y - a.y);
      const steps = Math.ceil(len / 3);
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps, px = a.x + (c.x - a.x) * t, py = a.y + (c.y - a.y) * t;
        const near = r.slice(1).some((q, j) => {
          const vx = q.x - r[j].x, vy = q.y - r[j].y, L = vx * vx + vy * vy || 1;
          const s = Math.max(0, Math.min(1, ((px - r[j].x) * vx + (py - r[j].y) * vy) / L));
          return Math.hypot(px - r[j].x - s * vx, py - r[j].y - s * vy) <= ON_M
            && Math.abs((c.x - a.x) * vx + (c.y - a.y) * vy) / (len * Math.sqrt(L)) >= 0.82;
        });
        if (near) on += len / steps;
      }
    }
    return on >= need;
  });
}

let pausedUntil = 0;
export const resetPause = () => { pausedUntil = 0; };

/**
 * points を順に歩く線を、legs（端末の道の線）と置き換える。legs[i] は points[i]→points[i+1]。
 * 聞けなかった区間は元のまま。problem は使えなかった理由（使えたら ''）
 */
export async function googleLegs(points: LatLng[], legs: Leg[], compute: Compute, store: Store, now = new Date()): Promise<{ legs: Leg[]; problem: string }> {
  const kept = read<Kept>(store, CACHE_KEY, {});
  for (const k of Object.keys(kept)) if (now.getTime() - kept[k].at > KEEP_MS) delete kept[k];
  const keys = legs.map((_, i) => `${point(points[i])}>${point(points[i + 1])}`);
  const need = keys.map((k, i) => !kept[k] && metersBetween(points[i], points[i + 1]) > 1);
  let problem = '';
  for (let i = 0; i < legs.length;) {
    if (!need[i]) { i++; continue; }
    let end = i;
    while (end < legs.length && end - i < PER_REQUEST && need[end]) end++;
    if (now.getTime() < pausedUntil) { problem = 'error'; break; }
    if (!count(store, now)) { problem = 'limit'; break; }
    try {
      const lines = await compute(points.slice(i, end + 1));
      if (lines.length !== end - i) throw new Error('区間の数が合いません');
      lines.forEach((line, k) => {
        if (line.length > 1) kept[keys[i + k]] = { at: now.getTime(), line: line.flatMap((p) => [Math.round(p.lat * 1e6), Math.round(p.lng * 1e6)]) };
      });
    } catch {
      pausedUntil = now.getTime() + PAUSE_MS;
      problem = 'error';
      break;
    }
    i = end;
  }
  const names = Object.keys(kept);
  if (names.length > MAX_KEPT) names.sort((a, b) => kept[a].at - kept[b].at).slice(0, names.length - MAX_KEPT).forEach((k) => delete kept[k]);
  write(store, CACHE_KEY, kept);
  const blocked = read<{ line: number[] }[]>(store, BLOCKED_KEY, []).map((r) => r.line);
  return {
    problem,
    legs: legs.map((leg, i) => {
      const found = kept[keys[i]];
      if (!found) return leg;
      const road: LatLng[] = [];
      for (let k = 0; k < found.line.length; k += 2) road.push({ lat: found.line[k] / 1e6, lng: found.line[k + 1] / 1e6 });
      // 通れない道を通る区間は、端末の道（通れない道を外してある）のままにする
      if (followsBlocked(road, blocked)) return leg;
      // 道から家の前までの短い線を両端に足す
      return { line: [points[i], ...road, points[i + 1]], meters: length(road) };
    }),
  };
}
