// 町の名前。公開されている町の境界（public/towns.json）から、スマホの中だけで引く。ピンの位置は外へ送らない
import type { LatLng } from './graph';

export interface TownData { scale: number; towns: [string, number[][]][] }
interface Town { name: string; rings: Float64Array[]; box: [number, number, number, number] }

export const TOWN_CREDIT = '町の境界: 政府統計の総合窓口(e-Stat)の国勢調査の境界データを加工して作成';
const NEAR_M = 200; // 川や道路の上など、どの町にも入らない点は、この距離までの一番近い町にする

/** 点 → 町の名前（丁目なし）。分からなければ '' */
export function townIndex(data: TownData): (p: LatLng) => string {
  const towns: Town[] = data.towns.map(([name, rings]) => {
    const box: Town['box'] = [Infinity, Infinity, -Infinity, -Infinity];
    const decoded = rings.map((ring) => {
      const out = new Float64Array(ring.length);
      let x = 0, y = 0;
      for (let i = 0; i < ring.length; i += 2) {
        out[i] = x += ring[i];
        out[i + 1] = y += ring[i + 1];
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
      }
      return out;
    });
    return { name, rings: decoded, box };
  });

  return ({ lat, lng }) => {
    const x = lng * data.scale, y = lat * data.scale;
    const kx = Math.cos((lat * Math.PI) / 180);
    const margin = NEAR_M / (111_000 / data.scale) / kx;
    let best = '', bestD = NEAR_M / (111_000 / data.scale);
    for (const t of towns) {
      if (x < t.box[0] - margin || x > t.box[2] + margin || y < t.box[1] - margin || y > t.box[3] + margin) continue;
      let inside = false, near = Infinity;
      for (const r of t.rings) {
        for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
          if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
          const ax = (r[j] - x) * kx, ay = r[j + 1] - y, dx = (r[i] - r[j]) * kx, dy = r[i + 1] - r[j + 1];
          const s = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
          near = Math.min(near, Math.hypot(ax + s * dx, ay + s * dy));
        }
      }
      if (inside) return t.name;
      if (near < bestD) { best = t.name; bestD = near; }
    }
    return best;
  };
}

let loading: Promise<((p: LatLng) => string) | null> | null = null;

/** 町の名前の引き方を読み込む。読めないときは null（次に呼んだとき読み直す） */
export function loadTowns(): Promise<((p: LatLng) => string) | null> {
  loading ??= fetch(`${import.meta.env.BASE_URL}towns.json`)
    .then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<TownData>; })
    .then(townIndex)
    .catch(() => { loading = null; return null; });
  return loading;
}
