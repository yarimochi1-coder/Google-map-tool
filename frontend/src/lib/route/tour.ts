// 回る順番を決める。0番（車の位置）から出て全部回り、0番へ戻る。
import { metersBetween, type LatLng, type RoadGraph, type Snap } from './graph.ts';

const NEIGHBORS = 12;
const SEARCH_LIMIT = 1500; // 近くの家を探す道のりの上限(m)
const DETOUR = 1.35;       // 道のりを測っていない組は、直線のこの倍とみなす

/** fixedEnd=true なら、最後の点を「回り終わりに行く所」として固定する（0番→…→最後の点→0番） */
export function orderStops(graph: RoadGraph, points: LatLng[], fixedEnd = false): { order: number[]; snaps: Snap[] } {
  const n = points.length;
  const snaps = points.map((p) => graph.snap(p));
  if (n <= 2) return { order: points.map((_, i) => i), snaps };
  const bySeg = new Map<number, number[]>();
  snaps.forEach((s, i) => { if (s.seg >= 0) { const l = bySeg.get(s.seg); if (l) l.push(i); else bySeg.set(s.seg, [i]); } });

  // 近い家の道のりを覚えておく
  const known = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
  const near: Set<number>[] = points.map(() => new Set<number>());
  snaps.forEach((s, i) => {
    const found = [...graph.nearest(s, snaps, bySeg, i, NEIGHBORS, SEARCH_LIMIT)].sort((a, b) => a[1] - b[1]).slice(0, NEIGHBORS);
    for (const [j, d] of found) {
      const k = key(i, j), cur = known.get(k);
      if (cur === undefined || d < cur) known.set(k, d);
      near[i].add(j); near[j].add(i);
    }
  });
  // 出発点と終わりの点は、必ず隣り合わせにする（大きな負の距離にする）
  const pinned = fixedEnd ? key(0, n - 1) : -1;
  const d = (a: number, b: number) =>
    a === b ? 0 : key(a, b) === pinned ? -1e7 : known.get(key(a, b)) ?? metersBetween(points[a], points[b]) * DETOUR;
  const cand = near.map((s, i) => [...s].sort((a, b) => d(i, a) - d(i, b)).slice(0, NEIGHBORS));
  if (fixedEnd) { cand[0].unshift(n - 1); cand[n - 1].unshift(0); }

  // 最初の並び：いちばん近い家へ進む
  const used = new Uint8Array(n); used[0] = 1;
  const t = [0];
  if (fixedEnd) used[n - 1] = 1;
  const inner = fixedEnd ? n - 1 : n;
  for (let cur = 0; t.length < inner; ) {
    let next = -1;
    for (const j of cand[cur]) if (!used[j]) { next = j; break; }
    if (next < 0) {
      let best = Infinity;
      for (let j = 0; j < n; j++) if (!used[j]) { const v = d(cur, j); if (v < best) { best = v; next = j; } }
    }
    used[next] = 1; t.push(next); cur = next;
  }
  if (fixedEnd) t.push(n - 1);

  // 並びの改善（2-opt と、1〜3軒をまとめて移す）。仕上げに、長い移動どうしを組み替える
  const pos = new Int32Array(n);
  const reindex = () => { for (let i = 0; i < n; i++) pos[t[i]] = i; };
  reindex();
  const reverse = (i: number, j: number) => {
    while (i < j) { const a = t[i], b = t[j]; t[i] = b; pos[b] = i++; t[j] = a; pos[a] = j--; }
  };
  const local = () => { for (let pass = 0; pass < 40; pass++) {
    let improved = false;
    for (let a = 0; a < n; a++) {
      for (const c of cand[a]) {
        // 2-opt: a と c を隣にする（前後どちら向きも）
        for (const dir of [1, -1]) {
          const i = pos[a], j = pos[c];
          const b = t[(i + dir + n) % n], e = t[(j + dir + n) % n];
          if (b === c || e === a) continue;
          if (d(a, c) + d(b, e) < d(a, b) + d(c, e) - 0.5) {
            const [lo, hi] = i < j ? [i, j] : [j, i];
            if (dir === 1) reverse(lo + 1, hi); else reverse(lo, hi - 1);
            improved = true;
          }
        }
      }
      for (let len = 1; len <= 3; len++) {
        const i = pos[a];
        if (i === 0 || i + len > n) continue;
        const p = t[i - 1], s = a, e = t[i + len - 1], q = t[(i + len) % n];
        const gain = d(p, s) + d(e, q) - d(p, q);
        if (gain <= 0.5) continue;
        let moved = false;
        for (const c of [...cand[s], ...cand[e]]) {
          for (const side of [0, -1]) {
            const j = (pos[c] + side + n) % n;
            if (j >= i - 1 && j < i + len) continue;
            const x = t[j], y = t[(j + 1) % n];
            const f = d(x, s) + d(e, y) - d(x, y), r = d(x, e) + d(s, y) - d(x, y);
            if (Math.min(f, r) >= gain - 0.5) continue;
            const seg = t.splice(i, len);
            if (r < f) seg.reverse();
            t.splice(t.indexOf(x) + 1, 0, ...seg);
            reindex(); improved = moved = true;
            break;
          }
          if (moved) break;
        }
      }
    }
    if (!improved) break;
  } };
  local();

  // まとまりが広いと、離れた所への長い移動がむだに行き来することがある。
  // 長い移動を3か所切って、間の2つの道のりを入れ替えたり逆向きにしたりして短くなれば採用する
  const LONG = 150, MAX_LONG = 40;
  for (let round = 0; round < 60; round++) {
    const cuts = t.map((_, i) => ({ i, m: d(t[i], t[(i + 1) % n]) }))
      .filter((e) => e.m > LONG).sort((a, b) => b.m - a.m).slice(0, MAX_LONG)
      .map((e) => e.i).sort((a, b) => a - b);
    let best = -1, apply: number[] | null = null;
    for (let x = 0; x < cuts.length; x++) for (let y = x + 1; y < cuts.length; y++) {
      const i = cuts[x], j = cuts[y];
      const a = t[i], b = t[i + 1], c = t[j], e = t[(j + 1) % n];
      if (b === undefined) continue;
      // 2か所: 間を逆向きにする
      const two = d(a, b) + d(c, e) - d(a, c) - d(b, e);
      if (two > best + 0.5) { best = two; apply = [...t.slice(0, i + 1), ...t.slice(i + 1, j + 1).reverse(), ...t.slice(j + 1)]; }
      for (let z = y + 1; z < cuts.length; z++) {
        const k = cuts[z], f = t[k], g = t[(k + 1) % n];
        const h = t[j + 1];
        if (h === undefined) continue;
        const before = d(a, b) + d(c, h) + d(f, g);
        // [b..c] と [h..f] を入れ替える（それぞれ向きを変えてもよい）
        for (let mode = 0; mode < 7; mode++) {
          const s1: [number, number] = mode & 1 ? [c, b] : [b, c];
          const s2: [number, number] = mode & 2 ? [f, h] : [h, f];
          const [p, q] = mode < 4 ? [s2, s1] : [s1, s2];
          const gain = before - d(a, p[0]) - d(p[1], q[0]) - d(q[1], g);
          if (gain > best + 0.5) {
            best = gain;
            const one = t.slice(i + 1, j + 1), other = t.slice(j + 1, k + 1);
            if (mode & 1) one.reverse();
            if (mode & 2) other.reverse();
            apply = [...t.slice(0, i + 1), ...(mode < 4 ? [...other, ...one] : [...one, ...other]), ...t.slice(k + 1)];
          }
        }
      }
    }
    if (best <= 1 || !apply) break;
    t.splice(0, n, ...apply);
    reindex();
    local();
  }
  // 0番が先頭に来るように回す（固定の終わりがあるときは、それが最後に来る向きにする）
  t.push(...t.splice(0, t.indexOf(0)));
  if (fixedEnd && t[1] === n - 1) t.splice(1, n - 1, ...t.slice(1).reverse());
  return { order: t, snaps };
}
