// 配る家を「歩いて回れるまとまり」に分け、車で移動する順番を決める。
import { metersBetween, type LatLng } from './graph.ts';

export const LINK_M = 80;    // この距離以内の家はひと続き
export const JOIN_M = 250;   // 小さなまとまりは、ここまで離れていれば歩いて足す
export const SMALL = 20;     // これより少ないまとまりは小さい
export const FAR = 5;        // これより少ないまとまりは「離れた家」にまとめる（車で回る）
export const MAX_GROUP = 250; // 1回の駐車で回る件数の上限（実績の約2時間半分）

export function makeGroups(points: LatLng[], opt = { link: LINK_M, join: JOIN_M, small: SMALL, max: MAX_GROUP }): number[][] {
  const n = points.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++)
    if (metersBetween(points[i], points[j]) <= opt.link) parent[find(i)] = find(j);
  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = find(i); const l = byRoot.get(r); if (l) l.push(i); else byRoot.set(r, [i]); }
  const groups = [...byRoot.values()].sort((a, b) => a.length - b.length);

  const gap = (a: number[], b: number[]) => {
    let best = Infinity;
    for (const i of a) for (const j of b) { const d = metersBetween(points[i], points[j]); if (d < best) best = d; }
    return best;
  };
  // 小さいまとまりを近いほうへ足す
  for (let i = 0; i < groups.length; ) {
    if (groups[i].length >= opt.small) { i++; continue; }
    let best = -1, bd = opt.join;
    for (let j = 0; j < groups.length; j++) {
      if (j === i || groups[i].length + groups[j].length > opt.max) continue;
      const d = gap(groups[i], groups[j]);
      if (d <= bd) { bd = d; best = j; }
    }
    if (best < 0) { i++; continue; }
    groups[best] = groups[best].concat(groups[i]);
    groups.splice(i, 1);
  }
  // 大きすぎるまとまりは長い向きで半分に分ける
  const split = (g: number[]): number[][] => {
    if (g.length <= opt.max) return [g];
    const la = g.map((i) => points[i].lat), ln = g.map((i) => points[i].lng);
    const byLat = (Math.max(...la) - Math.min(...la)) * 110950 > (Math.max(...ln) - Math.min(...ln)) * 91600;
    const s = [...g].sort((a, b) => (byLat ? points[a].lat - points[b].lat : points[a].lng - points[b].lng));
    return [...split(s.slice(0, s.length >> 1)), ...split(s.slice(s.length >> 1))];
  };
  return groups.flatMap(split);
}

export const centerOf = (points: LatLng[]): LatLng => {
  const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  return { lat: mid(points.map((p) => p.lat)), lng: mid(points.map((p) => p.lng)) };
};

/** from から出て、まとまりを車で回る順番（近い順に進んでから入れ替えで整える） */
export function driveOrder(centers: LatLng[], from: LatLng): number[] {
  const left = new Set(centers.map((_, i) => i));
  const order: number[] = [];
  let cur = from;
  while (left.size) {
    let best = -1, bd = Infinity;
    for (const i of left) { const d = metersBetween(cur, centers[i]); if (d < bd) { bd = d; best = i; } }
    order.push(best); left.delete(best); cur = centers[best];
  }
  const at = (i: number) => (i < 0 ? from : centers[order[i]]);
  for (let again = true; again; ) {
    again = false;
    for (let i = 0; i < order.length - 1; i++) for (let j = i + 1; j < order.length; j++) {
      const before = metersBetween(at(i - 1), at(i)) + (j + 1 < order.length ? metersBetween(at(j), at(j + 1)) : 0);
      const after = metersBetween(at(i - 1), at(j)) + (j + 1 < order.length ? metersBetween(at(i), at(j + 1)) : 0);
      if (after < before - 1) { order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse()); again = true; }
    }
  }
  return order;
}

export interface Group { members: number[]; far: boolean }

/** 画面に出す形：歩いて回るまとまりと、最後に「離れた家」 */
export function walkGroups(points: LatLng[]): Group[] {
  const all = makeGroups(points);
  const far = all.filter((g) => g.length < FAR).flat();
  const groups: Group[] = all.filter((g) => g.length >= FAR).map((members) => ({ members, far: false }));
  if (far.length) groups.push({ members: far, far: true });
  return groups;
}
