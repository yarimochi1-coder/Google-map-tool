// ピンから色分けのエリアを作る（まとめ方 → 面の形）
import { bucketOf } from './dates.ts';
import { buildSurfaces, type Surface } from './surfaces.ts';
import { groupPins, M_PER_LAT, M_PER_LNG, type RoadNet } from './walk.ts';

export interface SourcePin {
  lat: number;
  lng: number;
  day: number | null; // 最後に配った日。null = 一度も配っていない
}

export function buildAreas(pins: SourcePin[], today: number, net: RoadNet | null): Surface[] {
  const points = pins
    // 日本の外の値（空欄の 0 など）は地図に出せないので使わない
    .filter((p) => p.lat > 20 && p.lat < 50 && p.lng > 120 && p.lng < 155)
    .map((p) => ({
      x: p.lng * M_PER_LNG,
      y: p.lat * M_PER_LAT,
      day: p.day,
      // 60日以上の赤は日が違っても1つにまとめる。それ以外は配った日ごと
      key: p.day === null ? 'never' : bucketOf(today - p.day) === 'old' ? 'old' : String(p.day),
    }));
  const { area, paths } = groupPins(points, net);
  return buildSurfaces(points.map((p, i) => ({ x: p.x, y: p.y, day: p.day, area: area[i] })), paths);
}
