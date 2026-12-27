// 道路タイルの大きさ（約2.2km四方）。scripts/build-roads.mjs と合わせる
export const TILE_LAT = 0.02;
export const TILE_LNG = 0.025;
export const SCALE = 1e5;

/** 点のまわり（約250mの余白つき）を覆うタイル名 */
export function tileKeysFor(points: { lat: number; lng: number }[], margin = 0.003): string[] {
  const keys = new Set<string>();
  for (const p of points) {
    const y0 = Math.floor((p.lat - margin) / TILE_LAT), y1 = Math.floor((p.lat + margin) / TILE_LAT);
    const x0 = Math.floor((p.lng - margin) / TILE_LNG), x1 = Math.floor((p.lng + margin) / TILE_LNG);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) keys.add(`${y}_${x}`);
  }
  return [...keys];
}

/** 道路データの版。作り直したら変える（端末の控えを取り直し、古い道順には並べ直しをすすめる） */
export const ROADS_VERSION = 2;

/** roads-info/ の中身。narrow は roads/ の何番目の道が細いか、inner は行き止まりとしてだけ使う道（敷地の中の道・裏付けの無い道） */
export interface RoadInfo { narrow: number[]; inner: number[][] }
