// 同じ日に配ったピンをつないで「面」にする。
//
// 地図を小さな升目に分け、升目ごとに「どの日の面か」を1つだけ決めるので、色が重なって濁ることはない。
//   1. ピンから PIN_RADIUS 以内の升目は、いちばん近いピンの日になる
//   2. 残った升目のうち、同じ日で LINK_DISTANCE 以内のピンどうしを結ぶ線の近くを、その日で埋める
// 同じ日でも離れていて升目がつながらなければ、別の面になる。
// 計算は端末の中だけで行う（外部へは何も送らない）。

export interface SourcePin {
  lat: number;
  lng: number;
  day: number | null; // 最後に配った日。null = 一度も配っていない
}

export interface Surface {
  day: number | null;
  count: number; // この面にあるピンの数
  rings: { lat: number; lng: number }[][]; // 外周と穴
  label: { lat: number; lng: number }; // 文字を置く場所（面の内側の奥）
}

export interface SurfaceMap {
  surfaces: Surface[];
  find: (lat: number, lng: number) => Surface | null;
}

// 本番のピンでは、同じ日に配った家の9割は20m以内・95%は32m以内に次の家がある。
// 50mあれば道をはさんだ向かいの並びまでつながり、川や大通りの向こうまではつながらない
export const LINK_DISTANCE = 50;
const PIN_RADIUS = 25; // 1軒だけでも見える大きさ。2軒は50mまで接する
const BRIDGE_RADIUS = 18; // 離れた2軒をつなぐ帯の半分の幅
const CELL = 8; // 升目の1辺(m)
export const MIN_NEVER_PINS = 3; // 未配布の灰色は、家が集まる所だけ

const M_PER_LAT = 110950;
const M_PER_LNG = 91630; // 大阪の緯度（34.6度）での値。行きと帰りで同じ値を使うので位置はずれない
const STRIDE = 4194304; // 升目の番号 = iy * STRIDE + ix
const NEVER = -1;

interface Cell {
  day: number;
  dist: number; // いちばん近いピンや線までの距離の2乗
  comp: number; // まとまりの番号（未定は -1）
}

interface Point { x: number; y: number; day: number }

function segmentDist2(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len));
  const ex = a.x + t * dx - px;
  const ey = a.y + t * dy - py;
  return ex * ex + ey * ey;
}

// a から b までの線の近くの升目を塗る（a と b が同じなら丸）
function paint(cells: Map<number, Cell>, a: Point, b: Point, radius: number, locked: Set<number> | null) {
  const r2 = radius * radius;
  const y1 = Math.floor((Math.max(a.y, b.y) + radius) / CELL);
  const x1 = Math.floor((Math.max(a.x, b.x) + radius) / CELL);
  for (let iy = Math.floor((Math.min(a.y, b.y) - radius) / CELL); iy <= y1; iy++) {
    for (let ix = Math.floor((Math.min(a.x, b.x) - radius) / CELL); ix <= x1; ix++) {
      const dist = segmentDist2((ix + 0.5) * CELL, (iy + 0.5) * CELL, a, b);
      if (dist > r2) continue;
      const key = iy * STRIDE + ix;
      if (locked?.has(key)) continue;
      const cur = cells.get(key);
      // 距離が同じときは新しい日を残す（ピンの並び順で結果が変わらないように）
      if (!cur) cells.set(key, { day: a.day, dist, comp: -1 });
      else if (dist < cur.dist || (dist === cur.dist && a.day > cur.day)) {
        cur.day = a.day;
        cur.dist = dist;
      }
    }
  }
}

// まとまりの外周をたどる。内側が進行方向の左になる向き（外周は反時計回り、穴は時計回り）
function traceRings(keys: number[], cells: Map<number, Cell>, comp: number): number[][][] {
  const next = new Map<number, number[]>();
  const add = (from: number, to: number) => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  const outside = (key: number) => cells.get(key)?.comp !== comp;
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
  // 外周（向きが正で面積がいちばん大きい輪）を先頭にする
  return rings.sort((a, b) => signedArea(b) - signedArea(a));
}

function signedArea(ring: number[][]): number {
  return ring.reduce((sum, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    return sum + (x * ny - nx * y);
  }, 0);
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

// 面の中で、ふちからいちばん奥の升目（同じなら面の中心に近い方）
function labelCell(keys: number[], cells: Map<number, Cell>, comp: number): number {
  const sides = [-1, 1, -STRIDE, STRIDE];
  let frontier = keys.filter((k) => sides.some((s) => cells.get(k + s)?.comp !== comp));
  const seen = new Set(frontier);
  let deepest = frontier;
  while (frontier.length) {
    deepest = frontier;
    const inner: number[] = [];
    for (const k of frontier) {
      for (const s of sides) {
        const n = k + s;
        if (!seen.has(n) && cells.get(n)?.comp === comp) {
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

export function buildSurfaces(pins: SourcePin[]): SurfaceMap {
  const points: Point[] = [];
  for (const p of pins) {
    // 日本の外の値（空欄の 0 など）は地図に出せないので使わない
    if (!(p.lat > 20 && p.lat < 50 && p.lng > 120 && p.lng < 155)) continue;
    points.push({ x: p.lng * M_PER_LNG, y: p.lat * M_PER_LAT, day: p.day ?? NEVER });
  }

  const cells = new Map<number, Cell>();
  for (const p of points) paint(cells, p, p, PIN_RADIUS, null);

  // 近いピンどうしを探すための粗い升目
  const near = new Map<number, Point[]>();
  const nearKey = (x: number, y: number) => Math.floor(y / LINK_DISTANCE) * STRIDE + Math.floor(x / LINK_DISTANCE);
  for (const p of points) {
    const k = nearKey(p.x, p.y);
    const list = near.get(k);
    if (list) list.push(p);
    else near.set(k, [p]);
  }
  const locked = new Set(cells.keys());
  // これより近い2軒は、丸どうしが帯より太く重なるので帯はいらない
  const touching = 4 * (PIN_RADIUS ** 2 - BRIDGE_RADIUS ** 2);
  for (const a of points) {
    const k = nearKey(a.x, a.y);
    for (const dy of [-STRIDE, 0, STRIDE]) {
      for (const dx of [-1, 0, 1]) {
        for (const b of near.get(k + dy + dx) ?? []) {
          // 1組を1回だけ扱う
          if (b.day !== a.day || b.x < a.x || (b.x === a.x && b.y <= a.y)) continue;
          const d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
          if (d2 > touching && d2 <= LINK_DISTANCE ** 2) paint(cells, a, b, BRIDGE_RADIUS, locked);
        }
      }
    }
  }

  // 同じ日の升目が上下左右でつながるものを1つのまとまりにする
  const comps: { day: number; keys: number[]; count: number }[] = [];
  for (const [key, cell] of cells) {
    if (cell.comp >= 0) continue;
    const comp = comps.length;
    const keys = [key];
    cell.comp = comp;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      for (const n of [k - 1, k + 1, k - STRIDE, k + STRIDE]) {
        const c = cells.get(n);
        if (c && c.comp < 0 && c.day === cell.day) {
          c.comp = comp;
          keys.push(n);
        }
      }
    }
    comps.push({ day: cell.day, keys, count: 0 });
  }
  const cellKey = (x: number, y: number) => Math.floor(y / CELL) * STRIDE + Math.floor(x / CELL);
  for (const p of points) {
    const cell = cells.get(cellKey(p.x, p.y));
    if (cell && cell.day === p.day) comps[cell.comp].count++;
  }

  const toLatLng = (x2: number, y2: number) => ({ lat: (y2 * CELL) / 2 / M_PER_LAT, lng: (x2 * CELL) / 2 / M_PER_LNG });
  const byComp: (Surface | null)[] = comps.map((c, comp) => {
    if (c.count < (c.day === NEVER ? MIN_NEVER_PINS : 1)) return null;
    const lk = labelCell(c.keys, cells, comp);
    const lx = lk % STRIDE;
    return {
      day: c.day === NEVER ? null : c.day,
      count: c.count,
      rings: traceRings(c.keys, cells, comp).map((r) => r.map(([x, y]) => toLatLng(x, y))),
      label: toLatLng(lx * 2 + 1, ((lk - lx) / STRIDE) * 2 + 1),
    };
  });

  return {
    surfaces: byComp.filter((s): s is Surface => s !== null),
    find: (lat, lng) => {
      const cell = cells.get(cellKey(lng * M_PER_LNG, lat * M_PER_LAT));
      return cell ? byComp[cell.comp] : null;
    },
  };
}
