// 道路タイルから歩ける道のつながりを作り、道のりと道に沿った線を出す。外部のサービスは使わない。
import { SCALE, type RoadInfo } from './tiles.ts';

export interface LatLng { lat: number; lng: number }

const M_LAT = 110950;
const M_LNG = 91600; // 大阪（北緯34.6度）あたりの経度1度の長さ
const CELL = 100;    // 近くの道を探す升目(m)
const MAX_SNAP = 150; // これより道から遠い点は、直線でつなぐ
// 道の種類: 0=ふつうの道、1=細い道（3m未満）、2=敷地の中の道
// 家へ寄る道を選ぶときは、下の分だけ遠いとみなす（ほかに無いときだけ使う）
const SNAP_PENALTY = [0, 3, 6];
// 道順を選ぶときは、長さをこの倍とみなす（同じくらいなら広い道を通る）
const WEIGHT = [1, 1.3, 1.5];
// ピンは建物の上にあるが、投函は道に面した郵便受け。道からピンまではこの距離までは歩かないとみなす
const DOOR_M = 15;
// 道の無い所の家どうしは直線でつなぎ、距離はこの倍とみなす
const STRAIGHT_DETOUR = 1.3;

/**
 * 2軒の間の歩く距離（道をたどった長さ road から）。
 * 通り抜けられると確かめられないので、近い家どうしでも直線の近道はしない
 */
const walk = (a: Snap, b: Snap, road: number) => road + Math.max(0, a.off - DOOR_M) + Math.max(0, b.off - DOOR_M);

export const metersBetween = (a: LatLng, b: LatLng) =>
  Math.hypot((a.lat - b.lat) * M_LAT, (a.lng - b.lng) * M_LNG);

/** 道に乗せた点。seg が -1 のときは近くに道が無い */
export interface Snap { p: LatLng; seg: number; t: number; x: number; y: number; off: number }

class Heap {
  private k: number[] = []; private v: number[] = [];
  get size() { return this.k.length; }
  clear() { this.k.length = 0; this.v.length = 0; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop(): [number, number] {
    const k = this.k, v = this.v, top: [number, number] = [k[0], v[0]];
    const key = k.pop()!, val = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  }
}

export class RoadGraph {
  private x: number[] = []; private y: number[] = [];
  private segA: number[] = []; private segB: number[] = []; private segLen: number[] = [];
  private adj: number[][] = [];   // 節点ごとの区間番号
  private kind: number[] = [];    // 区間ごとの道の種類
  private grid = new Map<number, number[]>();
  private comp!: Int32Array;      // つながりの番号
  private compSize: number[] = [];
  private dist!: Float64Array; private prevSeg!: Int32Array; private mark!: Int32Array; private gen = 0;
  private heap = new Heap();

  /** tiles: 1本の道 = [緯度, 経度, 差分, 差分, ...] の配列 */
  private blocked: number[][] = []; // 通れない区間（[x, y, x, y, ...]、m）

  /** blocked = 現場で通れないと付けた区間（[緯度, 経度, ...] を SCALE 倍した整数） */
  constructor(tiles: number[][][], info: (RoadInfo | undefined)[] = [], blocked: number[][] = []) {
    this.blocked = blocked.map((l) => l.flatMap((_, i) => (i % 2 ? [] : [(l[i + 1] / SCALE) * M_LNG, (l[i] / SCALE) * M_LAT])));
    const ids = new Map<string, number>();
    const node = (la: number, ln: number) => {
      const key = `${la},${ln}`;
      let i = ids.get(key);
      if (i === undefined) {
        i = this.x.length; ids.set(key, i);
        this.x.push((ln / SCALE) * M_LNG); this.y.push((la / SCALE) * M_LAT); this.adj.push([]);
      }
      return i;
    };
    const pieces = (line: number[], add: (a: number, b: number) => void) => {
      let la = line[0], ln = line[1], prev = node(la, ln);
      for (let i = 2; i < line.length; i += 2) {
        la += line[i]; ln += line[i + 1];
        const cur = node(la, ln);
        if (cur !== prev) add(prev, cur);
        prev = cur;
      }
    };
    tiles.forEach((tile, t) => {
      const narrow = new Set(info[t]?.narrow ?? []);
      tile.forEach((line, i) => pieces(line, (a, b) => this.addSeg(a, b, narrow.has(i) ? 1 : 0)));
    });
    const inner: [number, number][] = [];
    for (const extra of info) for (const line of extra?.inner ?? []) pieces(line, (a, b) => inner.push([a, b]));
    this.addDeadEnds(inner);
    const n = this.x.length;
    this.dist = new Float64Array(n); this.prevSeg = new Int32Array(n); this.mark = new Int32Array(n);
    this.comp = new Int32Array(n).fill(-1);
    for (let s = 0; s < n; s++) {
      if (this.comp[s] >= 0) continue;
      const c = this.compSize.length, stack = [s];
      let size = 0; this.comp[s] = c;
      while (stack.length) {
        const u = stack.pop()!; size++;
        for (const e of this.adj[u]) {
          const v = this.segA[e] === u ? this.segB[e] : this.segA[e];
          if (this.comp[v] < 0) { this.comp[v] = c; stack.push(v); }
        }
      }
      this.compSize.push(size);
    }
  }

  get segments() { return this.segA.length; }

  /**
   * 敷地の中の道は、ふつうの道からの行き止まりとしてだけ足す（反対側へ通り抜けない）。
   * ふつうの道からの最短の枝に入らない区間は、先の端を切り離してつなぐ
   */
  private addDeadEnds(inner: [number, number][]) {
    const around = new Map<number, number[]>();
    inner.forEach(([a, b], k) => { for (const u of [a, b]) { const l = around.get(u); if (l) l.push(k); else around.set(u, [k]); } });
    const far = new Map<number, number>(), via = new Map<number, number>(), heap = new Heap();
    for (const u of around.keys()) if (this.adj[u].length) { far.set(u, 0); heap.push(0, u); }
    while (heap.size) {
      const [d, u] = heap.pop();
      if (d > far.get(u)!) continue;
      for (const k of around.get(u)!) {
        const v = inner[k][0] === u ? inner[k][1] : inner[k][0];
        const next = d + Math.hypot(this.x[u] - this.x[v], this.y[u] - this.y[v]);
        if (next < (far.get(v) ?? Infinity)) { far.set(v, next); via.set(v, k); heap.push(next, v); }
      }
    }
    inner.forEach(([a, b], k) => {
      if (via.get(a) === k || via.get(b) === k) { this.addSeg(a, b, 2); return; }
      const [near, end] = (far.get(a) ?? Infinity) <= (far.get(b) ?? Infinity) ? [a, b] : [b, a];
      const copy = this.x.length;
      this.x.push(this.x[end]); this.y.push(this.y[end]); this.adj.push([]);
      this.addSeg(near, copy, 2);
    });
  }

  private addSeg(a: number, b: number, kind: number) {
    if (this.blocked.length && this.isBlocked(a, b)) return;
    const e = this.segA.length;
    this.kind.push(kind);
    this.segA.push(a); this.segB.push(b);
    this.segLen.push(Math.hypot(this.x[a] - this.x[b], this.y[a] - this.y[b]));
    this.adj[a].push(e); this.adj[b].push(e);
    const x0 = Math.floor(Math.min(this.x[a], this.x[b]) / CELL), x1 = Math.floor(Math.max(this.x[a], this.x[b]) / CELL);
    const y0 = Math.floor(Math.min(this.y[a], this.y[b]) / CELL), y1 = Math.floor(Math.max(this.y[a], this.y[b]) / CELL);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const key = gx * 1e6 + gy, l = this.grid.get(key);
      if (l) l.push(e); else this.grid.set(key, [e]);
    }
  }

  private isBlocked(a: number, b: number) {
    const on = (x: number, y: number, l: number[]) => {
      for (let i = 2; i < l.length; i += 2) {
        const vx = l[i] - l[i - 2], vy = l[i + 1] - l[i - 1];
        const t = Math.max(0, Math.min(1, ((x - l[i - 2]) * vx + (y - l[i - 1]) * vy) / (vx * vx + vy * vy || 1)));
        if (Math.hypot(x - l[i - 2] - t * vx, y - l[i - 1] - t * vy) < 0.8) return true; // 同じ道の点だけ（交差する道の隣の点は外さない）
      }
      return false;
    };
    return this.blocked.some((l) => on(this.x[a], this.y[a], l) && on(this.x[b], this.y[b], l)
      && on((this.x[a] + this.x[b]) / 2, (this.y[a] + this.y[b]) / 2, l));
  }

  /** p のいちばん近くの道の、交差点から交差点まで（[緯度, 経度, ...] を SCALE 倍した整数）。道が遠ければ null */
  section(p: LatLng, reach = 25): number[] | null {
    const px = p.lng * M_LNG, py = p.lat * M_LAT;
    const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
    let best = -1, bd = reach;
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) for (const e of this.grid.get(gx * 1e6 + gy) ?? []) {
      const a = this.segA[e], b = this.segB[e];
      const vx = this.x[b] - this.x[a], vy = this.y[b] - this.y[a];
      const t = Math.max(0, Math.min(1, ((px - this.x[a]) * vx + (py - this.y[a]) * vy) / (vx * vx + vy * vy || 1)));
      const d = Math.hypot(px - this.x[a] - t * vx, py - this.y[a] - t * vy);
      if (d < bd) { bd = d; best = e; }
    }
    if (best < 0) return null;
    const seen = new Set([best]);
    const walkFrom = (node: number, prev: number) => {
      const out = [node];
      for (let u = node, e = prev; this.adj[u].length === 2;) {
        e = this.adj[u][0] === e ? this.adj[u][1] : this.adj[u][0];
        if (seen.has(e)) break;
        seen.add(e);
        u = this.segA[e] === u ? this.segB[e] : this.segA[e];
        out.push(u);
      }
      return out;
    };
    const nodes = [...walkFrom(this.segA[best], best).reverse(), ...walkFrom(this.segB[best], best)];
    return nodes.flatMap((u) => [Math.round((this.y[u] / M_LAT) * SCALE), Math.round((this.x[u] / M_LNG) * SCALE)]);
  }

  snap(p: LatLng): Snap {
    const px = p.lng * M_LNG, py = p.lat * M_LAT;
    const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
    let best: Snap = { p, seg: -1, t: 0, x: px, y: py, off: MAX_SNAP };
    let score = Infinity;
    for (let r = 0; r <= 2; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
        if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
        for (const e of this.grid.get(gx * 1e6 + gy) ?? []) {
          const a = this.segA[e], b = this.segB[e];
          // 敷地内の切れた短い道には乗せない
          if (this.compSize[this.comp[a]] < 200) continue;
          const vx = this.x[b] - this.x[a], vy = this.y[b] - this.y[a], L = vx * vx + vy * vy;
          const t = L ? Math.max(0, Math.min(1, ((px - this.x[a]) * vx + (py - this.y[a]) * vy) / L)) : 0;
          const qx = this.x[a] + t * vx, qy = this.y[a] + t * vy, off = Math.hypot(px - qx, py - qy);
          if (off < MAX_SNAP && off + SNAP_PENALTY[this.kind[e]] < score) {
            score = off + SNAP_PENALTY[this.kind[e]];
            best = { p, seg: e, t, x: qx, y: qy, off };
          }
        }
      }
      if (best.seg >= 0 && score <= r * CELL) break;
    }
    return best;
  }

  /** 出発点から道をたどって広げる。done が true を返したら止める */
  private search(s: Snap, limit: number, done: (node: number, d: number) => boolean, goal?: Snap, weighted = false) {
    const gen = ++this.gen, { dist, mark, prevSeg, heap } = this;
    heap.clear();
    const h = goal ? (u: number) => Math.hypot(this.x[u] - goal.x, this.y[u] - goal.y) : () => 0;
    const relax = (u: number, d: number, e: number) => {
      if (mark[u] !== gen || d < dist[u]) { mark[u] = gen; dist[u] = d; prevSeg[u] = e; heap.push(d + h(u), u); }
    };
    const cost = (e: number) => (weighted ? this.segLen[e] * WEIGHT[this.kind[e]] : this.segLen[e]);
    const L = cost(s.seg);
    relax(this.segA[s.seg], s.t * L, -1);
    relax(this.segB[s.seg], (1 - s.t) * L, -1);
    while (heap.size) {
      const [key, u] = heap.pop();
      const d = dist[u];
      if (key > d + h(u) + 1e-9) continue;
      if (key > limit || done(u, d)) return;
      for (const e of this.adj[u]) relax(this.segA[e] === u ? this.segB[e] : this.segA[e], d + cost(e), e);
    }
  }

  private direct(a: Snap, b: Snap) {
    return a.seg === b.seg ? Math.abs(a.t - b.t) * this.segLen[a.seg] : Infinity;
  }

  /** src から近い順に k 個の行き先までの道のり（家と道の間の分も足す） */
  nearest(src: Snap, targets: Snap[], bySeg: Map<number, number[]>, self: number, k: number, limit: number): Map<number, number> {
    const found = new Map<number, number>();
    if (src.seg < 0) return found;
    const add = (j: number, d: number) => {
      if (j === self) return;
      const total = walk(src, targets[j], d), cur = found.get(j);
      if (cur === undefined || total < cur) found.set(j, total);
    };
    for (const j of bySeg.get(src.seg) ?? []) add(j, this.direct(src, targets[j]));
    let stopAt = Infinity;
    this.search(src, limit, (u, d) => {
      if (d > stopAt) return true;
      for (const e of this.adj[u]) {
        for (const j of bySeg.get(e) ?? []) {
          const t = targets[j];
          add(j, d + (this.segA[e] === u ? t.t : 1 - t.t) * this.segLen[e]);
        }
      }
      // k 個見つかったら、少し先まで見てから止める（同じ区間の反対側から近づける分）
      if (found.size >= k && stopAt === Infinity) stopAt = d + 60;
      return false;
    });
    return found;
  }

  /**
   * 道のりで max(m) 以内に行き来できる家どうしのつながり。全部の組ではなく、となり合う組だけを返す
   * （つながり方と最短のたどり方は、全部の組を調べた場合と同じになる）。[家, 家, 道のり]
   */
  links(points: LatLng[], max: number): [number, number, number][] {
    const snaps = points.map((p) => this.snap(p));
    const out: [number, number, number][] = [];
    const extra = (i: number) => Math.max(0, snaps[i].off - DOOR_M);
    const bySeg = new Map<number, number[]>();
    snaps.forEach((s, i) => { if (s.seg >= 0) { const l = bySeg.get(s.seg); if (l) l.push(i); else bySeg.set(s.seg, [i]); } });
    const gen = ++this.gen, { dist, mark, heap } = this;
    const owner = new Map<number, number>();
    heap.clear();
    const relax = (u: number, d: number, from: number) => {
      if (d > max || (mark[u] === gen && d >= dist[u])) return;
      mark[u] = gen; dist[u] = d; owner.set(u, from); heap.push(d, u);
    };
    for (const [e, list] of bySeg) {
      list.sort((a, b) => snaps[a].t - snaps[b].t || a - b);
      for (let k = 1; k < list.length; k++) {
        const i = list[k - 1], j = list[k];
        const d = (snaps[j].t - snaps[i].t) * this.segLen[e] + extra(i) + extra(j);
        if (d <= max) out.push([i, j, d]);
      }
      const first = list[0], last = list[list.length - 1];
      relax(this.segA[e], snaps[first].t * this.segLen[e] + extra(first), first);
      relax(this.segB[e], (1 - snaps[last].t) * this.segLen[e] + extra(last), last);
    }
    while (heap.size) {
      const [key, u] = heap.pop();
      if (key > dist[u]) continue;
      for (const e of this.adj[u]) {
        if (bySeg.has(e)) continue; // 家のある区間の中は、上と下の meet で扱う
        relax(this.segA[e] === u ? this.segB[e] : this.segA[e], key + this.segLen[e], owner.get(u)!);
      }
    }
    const reached = (u: number) => mark[u] === gen;
    const meet = (i: number, j: number, d: number) => { if (i !== j && d <= max) out.push([i, j, d]); };
    for (let e = 0; e < this.segA.length; e++) {
      const a = this.segA[e], b = this.segB[e], list = bySeg.get(e);
      if (list) {
        const first = list[0], last = list[list.length - 1];
        if (reached(a)) meet(owner.get(a)!, first, dist[a] + snaps[first].t * this.segLen[e] + extra(first));
        if (reached(b)) meet(owner.get(b)!, last, dist[b] + (1 - snaps[last].t) * this.segLen[e] + extra(last));
      } else if (reached(a) && reached(b)) meet(owner.get(a)!, owner.get(b)!, dist[a] + this.segLen[e] + dist[b]);
    }
    // 家のある区間どうしが直接つながる所は、区間の端の節点を通して拾う
    const atNode = new Map<number, [number, number][]>();
    for (const [e, list] of bySeg) {
      const first = list[0], last = list[list.length - 1];
      for (const [u, i, d] of [[this.segA[e], first, snaps[first].t * this.segLen[e] + extra(first)],
        [this.segB[e], last, (1 - snaps[last].t) * this.segLen[e] + extra(last)]]) {
        const l = atNode.get(u); if (l) l.push([i, d]); else atNode.set(u, [[i, d]]);
      }
    }
    for (const l of atNode.values()) {
      l.sort((x, y) => x[1] - y[1] || x[0] - y[0]);
      for (let k = 1; k < l.length; k++) meet(l[0][0], l[k][0], l[0][1] + l[k][1]);
    }
    // 道の無い所の家は直線でつなぐ
    const order = points.map((_, i) => i).sort((a, b) => points[a].lat - points[b].lat);
    const reach = max / STRAIGHT_DETOUR / M_LAT;
    for (let x = 0; x < order.length; x++) for (let y = x + 1; y < order.length; y++) {
      const i = order[x], j = order[y];
      if (points[j].lat - points[i].lat > reach) break;
      const d = metersBetween(points[i], points[j]);
      const offRoad = snaps[i].seg < 0 || snaps[j].seg < 0;
      if (offRoad && d * STRAIGHT_DETOUR <= max) meet(i, j, d * STRAIGHT_DETOUR);
    }
    return out;
  }

  /** a から b まで道に沿った線。道が無ければ直線 */
  path(a: Snap, b: Snap): { meters: number; line: LatLng[] } {
    const straight = () => ({ meters: metersBetween(a.p, b.p), line: [a.p, b.p] });
    if (a.seg < 0 || b.seg < 0) return straight();
    const at = (x: number, y: number) => ({ lat: y / M_LAT, lng: x / M_LNG });
    const ba = this.segA[b.seg], bb = this.segB[b.seg], L = this.segLen[b.seg] * WEIGHT[this.kind[b.seg]];
    let best = this.direct(a, b) * WEIGHT[this.kind[a.seg]], end = -1;
    this.search(a, Infinity, (u, d) => {
      if (u === ba && d + b.t * L < best) { best = d + b.t * L; end = u; }
      if (u === bb && d + (1 - b.t) * L < best) { best = d + (1 - b.t) * L; end = u; }
      return d + Math.hypot(this.x[u] - b.x, this.y[u] - b.y) >= best;
    }, b, true);
    if (best === Infinity) return straight();
    const mid: LatLng[] = [];
    for (let u = end; u >= 0; ) {
      mid.push(at(this.x[u], this.y[u]));
      const e = this.prevSeg[u];
      if (e < 0) break;
      u = this.segA[e] === u ? this.segB[e] : this.segA[e];
    }
    mid.reverse();
    const line = [at(a.x, a.y), ...mid, at(b.x, b.y)];
    // 距離は重みを付けない実際の長さ
    const road = line.slice(1).reduce((sum, p, i) => sum + metersBetween(line[i], p), 0);
    return { meters: walk(a, b, road), line: [a.p, ...line, b.p] };
  }
}
