// エリアごとの家と道すじから、地図に塗る面を作る。
//
// 地図を小さな升目に分け、升目ごとに「どのエリアか」を1つだけ決めるので、色が重なって濁ることはない。
//   1. エリアごとに、家のまわりと、家どうしの間（道路やピンの無い土地）を埋める
//   2. 升目を取り合う時は、いちばん近い家のエリアになる。別の日の家・未配布の家のまわりはその色が残る
//   3. 離れたかたまりをつなぐ道すじは、ほかのエリアが使っていない所だけを塗る
import { M_PER_LAT, M_PER_LNG, type Pt } from './walk.ts';

export interface AreaPin extends Pt {
  area: number;
  day: number | null; // 最後に配った日。null = 一度も配っていない
}

export interface Surface {
  firstDay: number | null; // エリアの中の最後に配った日の、いちばん古い日と新しい日。null = 未配布
  lastDay: number | null;
  count: number; // このエリアの家の数
  rings: { lat: number; lng: number }[][]; // 飛び地の外周と穴
  label: { lat: number; lng: number }; // 文字を置く場所（いちばん大きいかたまりの内側の奥）
}

const CELL = 10; // 升目の1辺(m)
const FILL_RADIUS = 100; // 家と家のすき間は、この2倍まで埋める
const PIN_RADIUS = 30; // 1軒だけでも見える大きさ
const PATH_RADIUS = 30; // 道すじの帯の半分の幅
const NEVER_BONUS = 5; // 同じ升目や境目では、配っていない家を勝たせる（見落とさないように）
const CORRIDOR_RANK = 100000; // 道すじは、面の取り合いでは必ず負ける
const STRIDE = 4194304; // 升目の番号 = iy * STRIDE + ix

// 升目の集まりの中で、印の付いた升目までの距離(m)を全升目に書き込む
function distances(seed: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h).fill(1e9);
  for (let i = 0; i < d.length; i++) if (seed[i]) d[i] = 0;
  const a = CELL;
  const b = CELL * Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + a);
      if (y > 0) {
        d[i] = Math.min(d[i], d[i - w] + a);
        if (x > 0) d[i] = Math.min(d[i], d[i - w - 1] + b);
        if (x < w - 1) d[i] = Math.min(d[i], d[i - w + 1] + b);
      }
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + a);
      if (y < h - 1) {
        d[i] = Math.min(d[i], d[i + w] + a);
        if (x < w - 1) d[i] = Math.min(d[i], d[i + w + 1] + b);
        if (x > 0) d[i] = Math.min(d[i], d[i + w - 1] + b);
      }
    }
  }
  return d;
}

// 1つのエリアが塗りたい升目を、点数（小さいほど強い）つきで出す
function claim(pins: AreaPin[], lines: Pt[][], put: (key: number, score: number) => void) {
  const pad = FILL_RADIUS + 3 * CELL;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const list of [pins, ...lines]) {
    for (const p of list) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  }
  const ox = Math.floor((x0 - pad) / CELL);
  const oy = Math.floor((y0 - pad) / CELL);
  const w = Math.floor((x1 + pad) / CELL) - ox + 1;
  const h = Math.floor((y1 + pad) / CELL) - oy + 1;
  const index = (x: number, y: number) => (Math.floor(y / CELL) - oy) * w + (Math.floor(x / CELL) - ox);

  const pinSeed = new Uint8Array(w * h);
  for (const p of pins) pinSeed[index(p.x, p.y)] = 1;
  const pinDist = distances(pinSeed, w, h);

  // 家のまわりを広げてから同じだけ縮めると、家どうしの間が埋まり、外側は広がらない
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < outside.length; i++) outside[i] = pinDist[i] > FILL_RADIUS ? 1 : 0;
  const depth = distances(outside, w, h);

  const lineSeed = new Uint8Array(w * h);
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (CELL / 2)));
      for (let s = 0; s <= steps; s++) {
        lineSeed[index(a.x + ((b.x - a.x) * s) / steps, a.y + ((b.y - a.y) * s) / steps)] = 1;
      }
    }
  }
  const lineDist = lines.length ? distances(lineSeed, w, h) : null;

  const never = pins[0].day === null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const key = (y + oy) * STRIDE + (x + ox);
      if (depth[i] > FILL_RADIUS || pinDist[i] <= PIN_RADIUS) {
        put(key, never && pinDist[i] <= PIN_RADIUS ? pinDist[i] - NEVER_BONUS : pinDist[i]);
      } else if (lineDist && lineDist[i] <= PATH_RADIUS) {
        put(key, CORRIDOR_RANK + lineDist[i]);
      }
    }
  }
}

// まとまりの外周をたどる。内側が進行方向の左になる向き（外周は反時計回り、穴は時計回り）
function traceRings(keys: number[], cells: Map<number, number>, area: number): number[][][] {
  const next = new Map<number, number[]>();
  const add = (from: number, to: number) => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  const outside = (key: number) => cells.get(key) !== area;
  for (const key of keys) {
    // 升目の左下の角は、升目の番号と同じになる
    if (outside(key - STRIDE)) add(key, key + 1);
    if (outside(key + 1)) add(key + 1, key + 1 + STRIDE);
    if (outside(key + STRIDE)) add(key + 1 + STRIDE, key + STRIDE);
    if (outside(key - 1)) add(key + STRIDE, key);
  }

  const rings: number[][][] = [];
  for (const [start, list] of next) {
    while (list.length) {
      const corners = [start];
      let prev = start;
      let cur = list.pop()!;
      while (cur !== start) {
        corners.push(cur);
        const outs = next.get(cur)!;
        let pick = 0;
        // 升目が斜めに接する角では左に曲がる（輪が交差しないように）
        if (outs.length > 1) {
          const d = cur - prev;
          const left = d === 1 ? STRIDE : d === STRIDE ? -1 : d === -1 ? -STRIDE : 1;
          pick = Math.max(0, outs.indexOf(cur + left));
        }
        prev = cur;
        cur = outs.splice(pick, 1)[0];
      }
      rings.push(smooth(corners));
    }
  }
  return rings;
}

// 階段状の角を、辺の中点を結んで斜めの線にする。隣の面も同じ辺の中点を通るので、すき間や重なりは出ない。
// 座標は「升目の2倍」の整数
function smooth(corners: number[]): number[][] {
  const xy = corners.map((c) => {
    const x = c % STRIDE;
    return [x, (c - x) / STRIDE];
  });
  const mid = xy.map(([x, y], i) => {
    const [nx, ny] = xy[(i + 1) % xy.length];
    return [x + nx, y + ny];
  });
  // まっすぐ並ぶ点は省く（描く点を減らす）
  return mid.filter((p, i) => {
    const a = mid[(i + mid.length - 1) % mid.length];
    const b = mid[(i + 1) % mid.length];
    return (p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0]);
  });
}

// かたまりの中で、ふちからいちばん奥の升目（同じならかたまりの中心に近い方）
function labelCell(keys: number[], cells: Map<number, number>, area: number): number {
  const sides = [-1, 1, -STRIDE, STRIDE];
  let frontier = keys.filter((k) => sides.some((s) => cells.get(k + s) !== area));
  const seen = new Set(frontier);
  let deepest = frontier;
  while (frontier.length) {
    deepest = frontier;
    const inner: number[] = [];
    for (const k of frontier) {
      for (const s of sides) {
        const n = k + s;
        if (!seen.has(n) && cells.get(n) === area) {
          seen.add(n);
          inner.push(n);
        }
      }
    }
    frontier = inner;
  }
  let sx = 0;
  let sy = 0;
  for (const k of keys) {
    sx += k % STRIDE;
    sy += Math.floor(k / STRIDE);
  }
  const cx = sx / keys.length;
  const cy = sy / keys.length;
  const far = (k: number) => ((k % STRIDE) - cx) ** 2 + (Math.floor(k / STRIDE) - cy) ** 2;
  return deepest.reduce((best, k) => (far(k) < far(best) ? k : best), deepest[0]);
}

export function buildSurfaces(pins: AreaPin[], paths: { area: number; line: Pt[] }[]): Surface[] {
  const byArea = new Map<number, { pins: AreaPin[]; lines: Pt[][] }>();
  for (const p of pins) {
    const a = byArea.get(p.area);
    if (a) a.pins.push(p);
    else byArea.set(p.area, { pins: [p], lines: [] });
  }
  for (const path of paths) byArea.get(path.area)?.lines.push(path.line);

  const cells = new Map<number, number>(); // 升目 → エリア番号
  const scores = new Map<number, number>();
  for (const [area, a] of byArea) {
    claim(a.pins, a.lines, (key, score) => {
      const cur = scores.get(key);
      if (cur === undefined || score < cur) {
        scores.set(key, score);
        cells.set(key, area);
      }
    });
  }

  const toLatLng = (x2: number, y2: number) => ({ lat: (y2 * CELL) / 2 / M_PER_LAT, lng: (x2 * CELL) / 2 / M_PER_LNG });
  const shapes = new Map<number, { rings: { lat: number; lng: number }[][]; biggest: number[] }>();
  const seen = new Set<number>();
  for (const [key, area] of cells) {
    if (seen.has(key)) continue;
    // 上下左右でつながるひとかたまりを取り出す
    const keys = [key];
    seen.add(key);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      for (const n of [k - 1, k + 1, k - STRIDE, k + STRIDE]) {
        if (!seen.has(n) && cells.get(n) === area) {
          seen.add(n);
          keys.push(n);
        }
      }
    }
    let shape = shapes.get(area);
    if (!shape) shapes.set(area, (shape = { rings: [], biggest: [] }));
    for (const ring of traceRings(keys, cells, area)) shape.rings.push(ring.map(([x, y]) => toLatLng(x, y)));
    if (keys.length > shape.biggest.length) shape.biggest = keys;
  }

  const surfaces: Surface[] = [];
  for (const [area, shape] of shapes) {
    const members = byArea.get(area)!.pins;
    const days = members.map((p) => p.day).filter((d): d is number => d !== null);
    const lk = labelCell(shape.biggest, cells, area);
    const lx = lk % STRIDE;
    surfaces.push({
      firstDay: days.length ? Math.min(...days) : null,
      lastDay: days.length ? Math.max(...days) : null,
      count: members.length,
      rings: shape.rings,
      label: toLatLng(lx * 2 + 1, ((lk - lx) / STRIDE) * 2 + 1),
    });
  }
  return surfaces;
}

/** 点がどのエリアの中かを返す（穴の中は外） */
export function surfaceAt(surfaces: Surface[], lat: number, lng: number): Surface | null {
  for (const s of surfaces) {
    let inside = false;
    for (const ring of s.rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i];
        const b = ring[j];
        if (a.lat > lat !== b.lat > lat && lng < a.lng + ((b.lng - a.lng) * (lat - a.lat)) / (b.lat - a.lat)) inside = !inside;
      }
    }
    if (inside) return s;
  }
  return null;
}
