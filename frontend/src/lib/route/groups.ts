// 配る家を「車を1回停めて歩いて回れるまとまり」に分け、車で移動する順番を決める。
// 決まりと数字は、みのりペイント/scripts/flyer_area.py と同じにする。
import { metersBetween, type LatLng, type RoadGraph } from './graph.ts';

export const LINK_WALK_M = 500; // いちばん近い家どうしが歩いてこの距離以内なら、ひとまとまり
export const MIN_GROUP = 200;
export const MAX_GROUP = 300;   // これを超えるまとまりは、200〜300件ずつに分ける
export const FAR = 5;           // これより少ないまとまりは「離れた家」にまとめる
export const MIN_STOP = 150;    // この件数を目標に、近い所どうしを合わせる。flyer_area.py と同じ（何件以上の候補を出すかは台本が決める）
export const LEFTOVER_MAX = 50; // 合わせた後もこの件数より少ない所だけ「配り漏れ」（次に回す）
export const JOIN_WALK_M = 1000; // 件数が足りない所は、歩いてこの距離以内の隣の所と合わせて1つにする
export const MAX_STOP = 300;    // 合わせた後の上限（候補は200〜300件）

export interface Group { members: number[]; far: boolean; small: boolean } // small=配り漏れ
type Link = [number, number, number];

/** つながった家の集まりに分け、300件を超える集まりは、端から歩ける範囲ずつ切り出す */
export function splitGroups(points: LatLng[], links: Link[]): number[][] {
  const n = points.length;
  const adj: [number, number][][] = points.map(() => []);
  for (const [i, j, d] of links) { adj[i].push([j, d]); adj[j].push([i, d]); }

  const components = (set: Set<number>) => {
    const seen = new Set<number>(), out: number[][] = [];
    for (const s of set) {
      if (seen.has(s)) continue;
      const comp = [s]; seen.add(s);
      for (let k = 0; k < comp.length; k++)
        for (const [v] of adj[comp[k]]) if (set.has(v) && !seen.has(v)) { seen.add(v); comp.push(v); }
      out.push(comp);
    }
    return out;
  };

  /** seed から歩く道のりが近い順に size 軒を取る */
  const grow = (seed: number, set: Set<number>, size: number) => {
    const dist = new Map<number, number>([[seed, 0]]), done = new Set<number>(), out: number[] = [];
    while (out.length < size && dist.size) {
      let u = -1, best = Infinity;
      for (const [v, d] of dist) if (d < best || (d === best && v < u)) { u = v; best = d; }
      dist.delete(u); done.add(u); out.push(u);
      for (const [v, w] of adj[u]) if (set.has(v) && !done.has(v) && best + w < (dist.get(v) ?? Infinity)) dist.set(v, best + w);
    }
    return out;
  };

  const parts: number[][] = [];
  for (const comp of components(new Set(points.map((_, i) => i).slice(0, n)))) {
    if (comp.length <= MAX_GROUP) { parts.push(comp); continue; }
    const rest = new Set(comp.sort((a, b) => a - b));
    while (rest.size > MAX_GROUP) {
      let lat = 0, lng = 0;
      for (const i of rest) { lat += points[i].lat; lng += points[i].lng; }
      const mid = { lat: lat / rest.size, lng: lng / rest.size };
      let seed = -1, far = -1;
      for (const i of rest) { const d = metersBetween(points[i], mid); if (d > far) { far = d; seed = i; } }
      const size = Math.max(MIN_GROUP, Math.round(rest.size / Math.ceil(rest.size / MAX_GROUP)));
      const chunk = grow(seed, rest, size);
      for (const i of chunk) rest.delete(i);
      parts.push(chunk);
    }
    parts.push(...components(rest));
  }

  // 切り分けで余った小さな切れ端は、となりのまとまりへ足す
  const partOf = new Int32Array(n);
  parts.forEach((p, k) => p.forEach((i) => { partOf[i] = k; }));
  const order = parts.map((_, k) => k).sort((a, b) => parts[a].length - parts[b].length || a - b);
  for (const k of order) {
    if (!parts[k].length || parts[k].length >= MIN_GROUP) continue;
    let best = -1;
    for (const i of parts[k]) for (const [v] of adj[i]) {
      const t = partOf[v];
      if (t !== k && parts[t].length + parts[k].length <= MAX_GROUP && (best < 0 || parts[t].length < parts[best].length)) best = t;
    }
    if (best < 0) continue;
    for (const i of parts[k]) partOf[i] = best;
    parts[best] = parts[best].concat(parts[k]);
    parts[k] = [];
  }
  return parts.filter((p) => p.length);
}

/** 150件に足りない所を、近い組から順に隣と合わせる（500mを超えても、歩いて1km以内なら） */
export function joinSmall(parts: number[][], links: Link[], n: number): number[][] {
  const partOf = new Int32Array(n);
  parts.forEach((p, k) => p.forEach((i) => { partOf[i] = k; }));
  const gaps = new Map<string, [number, number, number]>(); // [道のり, 所, 所]
  for (const [i, j, d] of links) {
    const a = Math.min(partOf[i], partOf[j]), b = Math.max(partOf[i], partOf[j]);
    if (a !== b && d < (gaps.get(`${a},${b}`)?.[0] ?? Infinity)) gaps.set(`${a},${b}`, [d, a, b]);
  }
  const parent = parts.map((_, k) => k);
  const find = (k: number): number => (parent[k] === k ? k : (parent[k] = find(parent[k])));
  const size = parts.map((p) => p.length);
  for (const [, x, y] of [...gaps.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2])) {
    const a = find(x), b = find(y);
    if (a === b || (size[a] >= MIN_STOP && size[b] >= MIN_STOP) || size[a] + size[b] > MAX_STOP) continue;
    parent[b] = a; size[a] += size[b];
  }
  const joined = new Map<number, number[]>();
  parts.forEach((p, k) => joined.set(find(k), [...(joined.get(find(k)) ?? []), ...p]));
  return [...joined.values()];
}

/** 画面に出す形：歩いて回るまとまりと、最後に「離れた家」 */
export function walkGroups(graph: RoadGraph, points: LatLng[]): Group[] {
  const all = joinSmall(splitGroups(points, graph.links(points, LINK_WALK_M)), graph.links(points, JOIN_WALK_M), points.length);
  const far = all.filter((g) => g.length < FAR).flat();
  const groups: Group[] = all.filter((g) => g.length >= FAR).sort((a, b) => b.length - a.length)
    .map((members) => ({ members, far: false, small: members.length < LEFTOVER_MAX }));
  if (far.length) groups.push({ members: far, far: true, small: true });
  // 全部が少ないリストでも画面が空にならないように、いちばん大きい所は停める所にする
  if (groups.length && groups.every((g) => g.small)) {
    const biggest = groups.reduce((a, b) => (b.members.length > a.members.length ? b : a));
    biggest.small = false;
  }
  return groups;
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
