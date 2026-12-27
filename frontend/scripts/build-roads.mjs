// 歩ける道路のタイルを public/roads/ に作る（道順の計算用）。
// 元データは国土地理院ベクトルタイル提供実験の「道路中心線」(experimental_rdcl, ズーム16, GeoJSON)。
// 細い路地まで載っている（OpenStreetMap は住宅地の中の道がかなり抜けていて、距離が数倍に出た）。
//
//   node scripts/build-roads.mjs <保存用の一時フォルダ>
//
// 事務所まわりの決まった範囲だけを取る。ピンの位置は使わないので、外に出ることはない。
// 出典: 国土地理院（地理院タイルを加工して作成）
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { TILE_LAT, TILE_LNG, SCALE } from '../src/lib/route/tiles.ts';

const AREA = { south: 34.50, north: 34.69, west: 135.49, east: 135.66 };
const Z = 16;
const cache = process.argv[2];
if (!cache) throw new Error('使い方: node scripts/build-roads.mjs <一時フォルダ>');
await mkdir(cache, { recursive: true });
const out = new URL('../public/roads/', import.meta.url);
await mkdir(out, { recursive: true });

const tx = (lng) => Math.floor(((lng + 180) / 360) * 2 ** Z);
const ty = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z);
const jobs = [];
for (let x = tx(AREA.west); x <= tx(AREA.east); x++) for (let y = ty(AREA.north); y <= ty(AREA.south); y++) jobs.push(`${x}_${y}`);

async function load(name) {
  const file = `${cache}/${name}.geojson`;
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { /* まだ取っていない */ }
  const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/experimental_rdcl/${Z}/${name.replace('_', '/')}.geojson`);
  if (res.status === 404) return { features: [] }; // 道が1本も無いタイル
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = await res.text();
  await writeFile(file, text);
  return JSON.parse(text);
}

// 歩けない道（高速道路・有料の自動車道・通常部でも橋でもトンネルでもない道＝建設中など）は入れない
const walkable = (p) => p.rdCtg !== '高速自動車国道等' && p.tollSect !== '有料' && p.motorway !== 1
  && ['通常部', '橋・高架', 'トンネル'].includes(p.state);
// 道の種類ごとの扱い。通常部・徒歩道・石段は道として使う。
// 庭園路（工場・団地・学校・公園など敷地の中の道）は通り抜けに使わないので、別のファイルに分ける
const kindOf = (p) => (p.type === '庭園路' ? 'inner' : p.rnkWidth === '3m未満' ? 'narrow' : 'road');

const tiles = new Map();
let segments = 0;
for (let i = 0; i < jobs.length; i += 4) {
  for (const data of await Promise.all(jobs.slice(i, i + 4).map(load))) {
    for (const f of data.features) {
      if (!walkable(f.properties) || f.geometry.type !== 'LineString') continue;
      const kind = kindOf(f.properties);
      const pts = f.geometry.coordinates.map(([lng, lat]) => [Math.round(lat * SCALE), Math.round(lng * SCALE)]);
      let key = null, line = null;
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1], b = pts[j];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        // 区間は中点のあるタイルに入れる
        const k = `${Math.floor((a[0] + b[0]) / 2 / SCALE / TILE_LAT)}_${Math.floor((a[1] + b[1]) / 2 / SCALE / TILE_LNG)}`;
        if (k !== key || line[line.length - 1] !== a) {
          key = k;
          if (!tiles.has(k)) tiles.set(k, { road: [], narrow: [], inner: [] });
          line = [a];
          const tile = tiles.get(k);
          if (kind === 'narrow') tile.narrow.push(tile.road.length);
          (kind === 'inner' ? tile.inner : tile.road).push(line);
        }
        line.push(b);
        segments++;
      }
    }
  }
}

// 1本の道 = [緯度, 経度, 差分, 差分, ...]（SCALE 倍した整数）
const pack = (lines) => lines.map((l) => l.flatMap((p, i) => (i === 0 ? p : [p[0] - l[i - 1][0], p[1] - l[i - 1][1]])));
// roads/ は通り抜けてよい道（台本 flyer_area.py もこれを読む）。
// roads-info/ はその何番目が細い道（3m未満）かと、敷地の中の道
const info = new URL('../public/roads-info/', import.meta.url);
await mkdir(info, { recursive: true });
let bytes = 0;
for (const [k, tile] of tiles) {
  const road = JSON.stringify(pack(tile.road));
  const extra = JSON.stringify({ narrow: tile.narrow, inner: pack(tile.inner) });
  bytes += road.length + extra.length;
  await writeFile(new URL(`${k}.json`, out), road);
  await writeFile(new URL(`${k}.json`, info), extra);
}
console.log(`タイル ${tiles.size}枚 / 区間 ${segments} / 合計 ${(bytes / 1e6).toFixed(1)}MB`);
