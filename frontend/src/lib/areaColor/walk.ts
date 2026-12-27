// 同じ色の家を「歩いて500m以内」でまとめる。
// 道順の機能の道路データ（国土地理院の道路中心線）をたどって距離を測るので、川は橋のある所しか渡れない。
// 高速道路の線は越えない。計算は端末の中だけで行う（外部へは何も送らない）。
import { SCALE } from '../route/tiles.ts';

export const WALK_LIMIT = 500; // 端の家と端の家の歩く距離(m)
// 道路データの範囲外や、近くに道が無い家は、直線で測る。町なかの道のりは直線の約1.4倍なので350m
export const STRAIGHT_LIMIT = 350;
const NEAR = 50; // これより近い同じ色の家は、道を調べずにつなぐ（路地や敷地を抜けられる）
const MAX_SNAP = 150; // これより道から遠い家は道に乗せない
const DOOR_M = 15; // 道から家までのこの距離は歩かないとみなす（道順の計算と同じ）
const MIN_COMPONENT = 200; // 敷地内の切れた短い道には乗せない
const GRID = 100;

export const M_PER_LAT = 110950;
export const M_PER_LNG = 91630;

export interface Pt { x: number; y: number } // メートル
export interface GroupPin extends Pt { key: string }
export interface Grouping {
  area: Int32Array; // ピンごとのエリア番号
  paths: { area: number; line: Pt[] }[]; // エリアの中の離れたかたまりをつなぐ道すじ
}

// タイルの1本の道 = [緯度, 経度, 差分, 差分, ...]（SCALE 倍した整数）
function eachSegment(lines: number[][], f: (a: [number, number], b: [number, number]) => void) {
  for (const line of lines) {
    let la = line[0];
    let ln = line[1];
    for (let i = 2; i < line.length; i += 2) {
      f([la, ln], [la + line[i], ln + line[i + 1]]);
      la += line[i];
      ln += line[i + 1];
    }
  }
}

const toPt = ([la, ln]: [number, number]): Pt => ({ x: (ln / SCALE) * M_PER_LNG, y: (la / SCALE) * M_PER_LAT });

function cellsOf(a: Pt, b: Pt, f: (key: number) => void) {
  const x1 = Math.floor(Math.max(a.x, b.x) / GRID);
  const y1 = Math.floor(Math.max(a.y, b.y) / GRID);
  for (let gx = Math.floor(Math.min(a.x, b.x) / GRID); gx <= x1; gx++) {
    for (let gy = Math.floor(Math.min(a.y, b.y) / GRID); gy <= y1; gy++) f(gx * 1e6 + gy);
  }
}

function crosses(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const side = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  // 高速道路の線の角がちょうど道の上に乗る場合も「越える」に数える
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) < 0;
}

export interface RoadNet {
  x: number[];
  y: number[];
  segA: number[];
  segB: number[];
  len: number[];
  adj: number[][];
  usable: boolean[]; // 区間ごと: 家を乗せてよいか
  grid: Map<number, number[]>;
}

export function buildRoadNet(tiles: number[][][], barriers: number[][] = []): RoadNet {
  const wall = new Map<number, [Pt, Pt][]>();
  eachSegment(barriers, (p, q) => {
    const a = toPt(p);
    const b = toPt(q);
    cellsOf(a, b, (k) => {
      const list = wall.get(k);
      if (list) list.push([a, b]);
      else wall.set(k, [[a, b]]);
    });
  });

  const net: RoadNet = { x: [], y: [], segA: [], segB: [], len: [], adj: [], usable: [], grid: new Map() };
  const ids = new Map<string, number>();
  const node = (p: [number, number]) => {
    const key = `${p[0]},${p[1]}`;
    let i = ids.get(key);
    if (i === undefined) {
      i = net.x.length;
      ids.set(key, i);
      const { x, y } = toPt(p);
      net.x.push(x);
      net.y.push(y);
      net.adj.push([]);
    }
    return i;
  };
  for (const tile of tiles) {
    eachSegment(tile, (p, q) => {
      const a = toPt(p);
      const b = toPt(q);
      let blocked = false;
      cellsOf(a, b, (k) => {
        if (!blocked && wall.get(k)?.some(([c, d]) => crosses(a, b, c, d))) blocked = true;
      });
      if (blocked) return;
      const u = node(p);
      const v = node(q);
      if (u === v) return;
      const e = net.segA.length;
      net.segA.push(u);
      net.segB.push(v);
      net.len.push(Math.hypot(a.x - b.x, a.y - b.y));
      net.adj[u].push(e);
      net.adj[v].push(e);
      cellsOf(a, b, (k) => {
        const list = net.grid.get(k);
        if (list) list.push(e);
        else net.grid.set(k, [e]);
      });
    });
  }

  // 短く切れた道を見分ける
  const size: number[] = new Array(net.x.length).fill(0);
  const seen = new Uint8Array(net.x.length);
  for (let s = 0; s < net.x.length; s++) {
    if (seen[s]) continue;
    seen[s] = 1;
    const members = [s];
    for (let i = 0; i < members.length; i++) {
      for (const e of net.adj[members[i]]) {
        const v = net.segA[e] === members[i] ? net.segB[e] : net.segA[e];
        if (!seen[v]) {
          seen[v] = 1;
          members.push(v);
        }
      }
    }
    for (const m of members) size[m] = members.length;
  }
  net.usable = net.segA.map((u) => size[u] >= MIN_COMPONENT);
  return net;
}

// 家をいちばん近い道に乗せる
function snap(net: RoadNet, p: Pt): { seg: number; t: number; off: number } | null {
  let best = null as { seg: number; t: number; off: number } | null;
  const cx = Math.floor(p.x / GRID);
  const cy = Math.floor(p.y / GRID);
  for (let r = 0; r <= 2; r++) {
    for (let gx = cx - r; gx <= cx + r; gx++) {
      for (let gy = cy - r; gy <= cy + r; gy++) {
        if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
        for (const e of net.grid.get(gx * 1e6 + gy) ?? []) {
          if (!net.usable[e]) continue;
          const a = net.segA[e];
          const b = net.segB[e];
          const vx = net.x[b] - net.x[a];
          const vy = net.y[b] - net.y[a];
          const L = vx * vx + vy * vy;
          const t = L ? Math.max(0, Math.min(1, ((p.x - net.x[a]) * vx + (p.y - net.y[a]) * vy) / L)) : 0;
          const off = Math.hypot(p.x - net.x[a] - t * vx, p.y - net.y[a] - t * vy);
          if (off <= MAX_SNAP && (!best || off < best.off)) best = { seg: e, t, off };
        }
      }
    }
    if (best && best.off <= r * GRID) break;
  }
  return best;
}

class Heap {
  k: number[] = [];
  v: number[] = [];
  push(key: number, val: number) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const { k, v } = this;
    const top = v[0];
    const key = k.pop()!;
    const val = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }
}

function pairsWithin(pins: Pt[], members: number[], limit: number, f: (i: number, j: number, d: number) => void) {
  const grid = new Map<number, number[]>();
  for (const i of members) {
    const k = Math.floor(pins[i].x / limit) * 1e6 + Math.floor(pins[i].y / limit);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  for (const i of members) {
    const gx = Math.floor(pins[i].x / limit);
    const gy = Math.floor(pins[i].y / limit);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get((gx + dx) * 1e6 + gy + dy) ?? []) {
          if (j <= i) continue;
          const d = Math.hypot(pins[i].x - pins[j].x, pins[i].y - pins[j].y);
          if (d <= limit) f(i, j, d);
        }
      }
    }
  }
}

/** key が同じで、歩いて WALK_LIMIT 以内でつながる家を1つのエリアにする。net が null なら直線だけで測る */
export function groupPins(pins: GroupPin[], net: RoadNet | null): Grouping {
  const parent = pins.map((_, i) => i);
  const find = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const links: { a: number; line: Pt[] }[] = [];
  const join = (i: number, j: number, line: Pt[] | null) => {
    const a = find(i);
    const b = find(j);
    if (a === b) return;
    parent[a] = b;
    if (line) links.push({ a: i, line });
  };

  const byKey = new Map<string, number[]>();
  pins.forEach((p, i) => {
    const list = byKey.get(p.key);
    if (list) list.push(i);
    else byKey.set(p.key, [i]);
  });

  const snaps = pins.map((p) => (net ? snap(net, p) : null));
  const nodes = net?.x.length ?? 0;
  const dist = new Float64Array(nodes);
  const origin = new Int32Array(nodes); // どの家から来たか
  const prev = new Int32Array(nodes); // 1つ前の角（-1 は家）
  const gen = new Int32Array(nodes);
  let round = 0;

  for (const members of byKey.values()) {
    pairsWithin(pins, members, NEAR, (i, j) => join(i, j, null));
    // 道に乗らない家は、直線で測る
    if (members.some((i) => !snaps[i])) {
      pairsWithin(pins, members, STRAIGHT_LIMIT, (i, j) => {
        if (!snaps[i] || !snaps[j]) join(i, j, [pins[i], pins[j]]);
      });
    }
    if (!net) continue;
    const roots = new Set(members.map(find));
    if (roots.size < 2) continue;

    // 同じ色の家すべてから同時に道をたどり、出会った所で2軒の間の道のりが分かる
    round++;
    const heap = new Heap();
    const reached: number[] = [];
    const relax = (u: number, d: number, from: number, via: number) => {
      if (d > WALK_LIMIT) return;
      if (gen[u] !== round) {
        gen[u] = round;
        reached.push(u);
      } else if (d >= dist[u]) return;
      dist[u] = d;
      origin[u] = from;
      prev[u] = via;
      heap.push(d, u);
    };
    const onSeg = new Map<number, number[]>();
    for (const i of members) {
      const s = snaps[i];
      if (!s) continue;
      const off = Math.max(0, s.off - DOOR_M);
      relax(net.segA[s.seg], off + s.t * net.len[s.seg], i, -1);
      relax(net.segB[s.seg], off + (1 - s.t) * net.len[s.seg], i, -1);
      const list = onSeg.get(s.seg);
      if (list) list.push(i);
      else onSeg.set(s.seg, [i]);
    }
    while (heap.k.length) {
      const d = heap.k[0];
      const u = heap.pop();
      if (d > dist[u]) continue;
      for (const e of net.adj[u]) {
        relax(net.segA[e] === u ? net.segB[e] : net.segA[e], d + net.len[e], origin[u], u);
      }
    }

    const trail = (u: number) => {
      const line: Pt[] = [];
      for (let n = u; n >= 0; n = prev[n]) line.push({ x: net.x[n], y: net.y[n] });
      line.push(pins[origin[u]]);
      return line;
    };
    const meets: { d: number; u: number; v: number }[] = [];
    for (const u of reached) {
      for (const e of net.adj[u]) {
        const v = net.segA[e] === u ? net.segB[e] : net.segA[e];
        if (v <= u || gen[v] !== round || find(origin[u]) === find(origin[v])) continue;
        const d = dist[u] + net.len[e] + dist[v];
        if (d <= WALK_LIMIT) meets.push({ d, u, v });
      }
    }
    // 同じ区間に乗った家どうし
    for (const [e, list] of onSeg) {
      for (const i of list) {
        for (const j of list) {
          const a = snaps[i]!;
          const b = snaps[j]!;
          const d = Math.abs(a.t - b.t) * net.len[e] + Math.max(0, a.off - DOOR_M) + Math.max(0, b.off - DOOR_M);
          if (i < j && d <= WALK_LIMIT) join(i, j, [pins[i], pins[j]]);
        }
      }
    }
    meets.sort((a, b) => a.d - b.d);
    for (const m of meets) {
      const i = origin[m.u];
      const j = origin[m.v];
      if (find(i) !== find(j)) join(i, j, [...trail(m.u).reverse(), ...trail(m.v)]);
    }
  }

  const ids = new Map<number, number>();
  const area = new Int32Array(pins.length);
  pins.forEach((_, i) => {
    const root = find(i);
    if (!ids.has(root)) ids.set(root, ids.size);
    area[i] = ids.get(root)!;
  });
  return { area, paths: links.map((l) => ({ area: area[l.a], line: l.line })) };
}
