// 歩ける道路のタイルを public/roads/ に作る（道順の計算用）。
// 元データは国土地理院ベクトルタイル提供実験の「道路中心線」(experimental_rdcl, ズーム16, GeoJSON)。
// 細い路地まで載っている（OpenStreetMap は住宅地の中の道がかなり抜けていて、距離が数倍に出た）。
//
//   node scripts/build-roads.mjs <保存用の一時フォルダ>
//
// 通り抜けに使うのは、OpenStreetMap にも載っている道（位置と向きがほぼ同じ）だけ。地理院にしか無い道と
// 庭園路（敷地の中の道）は、通り抜けに使わず、ほかに道が無い家への行き止まりとしてだけ使う。
// 出典: © OpenStreetMap contributors（ODbL）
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
// 庭園路（工場・団地・学校・公園など敷地の中の道）と、裏付けの無い道は、通り抜けに使わないので別のファイルに分ける
const kindOf = (p, sure) => (p.type === '庭園路' || !sure ? 'inner' : p.rnkWidth === '3m未満' ? 'narrow' : 'road');

// OpenStreetMap の道（同じ範囲。一時フォルダに控える）
async function loadOsm() {
  const file = `${cache}/osm-highway.json`;
  try { return JSON.parse(await readFile(file, 'utf8')).elements; } catch { /* まだ取っていない */ }
  const q = `[out:json][timeout:240];way["highway"](${AREA.south},${AREA.west},${AREA.north},${AREA.east});out body;>;out skel qt;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }), headers: { 'User-Agent': 'route-study/0.1' } });
  if (!res.ok) throw new Error(`OpenStreetMap: HTTP ${res.status}`);
  const text = await res.text();
  await writeFile(file, text);
  return JSON.parse(text).elements;
}

const NOT_FOR_WALK = new Set(['motorway', 'motorway_link', 'construction', 'proposed', 'raceway', 'bus_guideway', 'corridor', 'elevator', 'platform']);
const NEAR_M = 8;      // この距離以内に OSM の道があれば「同じ道」
const SAME_DIR = 0.82; // 向きの差は35度まで
const SHARE = 0.6;     // 区間の6割以上が重なれば、裏付けがあるとする
const CELL = 30;
const meters = ([la, ln]) => [(ln / SCALE) * 91600, (la / SCALE) * 110950];
const osm = new Map();
{
  const elements = await loadOsm();
  const nodes = new Map(elements.filter((e) => e.type === 'node').map((e) => [e.id, meters([e.lat * SCALE, e.lon * SCALE])]));
  for (const w of elements) {
    if (w.type !== 'way') continue;
    const t = w.tags;
    if (NOT_FOR_WALK.has(t.highway) || t.foot === 'no') continue;
    if ((t.access === 'private' || t.access === 'no') && !['yes', 'designated', 'permissive'].includes(t.foot)) continue;
    const pts = w.nodes.map((n) => nodes.get(n)).filter(Boolean);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      for (let x = Math.floor((Math.min(a[0], b[0]) - NEAR_M) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + NEAR_M) / CELL); x++)
        for (let y = Math.floor((Math.min(a[1], b[1]) - NEAR_M) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + NEAR_M) / CELL); y++) {
          const k = `${x},${y}`;
          if (!osm.has(k)) osm.set(k, []);
          osm.get(k).push([a, b]);
        }
    }
  }
}

function onOsm(p, dir) {
  return (osm.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? []).some(([a, b]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) <= NEAR_M
      && Math.abs((dx * dir[0] + dy * dir[1]) / Math.sqrt(L || 1)) >= SAME_DIR;
  });
}

/** 地理院の区間 a-b が、OpenStreetMap にも載っているか */
function confirmed(from, to) {
  const a = meters(from), b = meters(to), L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!L) return true;
  const dir = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = Math.max(2, Math.ceil(L / 5));
  let hit = 0;
  for (let i = 0; i <= n; i++) if (onOsm([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n], dir)) hit++;
  return hit / (n + 1) >= SHARE;
}

const tiles = new Map();
let segments = 0;
for (let i = 0; i < jobs.length; i += 4) {
  for (const data of await Promise.all(jobs.slice(i, i + 4).map(load))) {
    for (const f of data.features) {
      if (!walkable(f.properties) || f.geometry.type !== 'LineString') continue;
      const pts = f.geometry.coordinates.map(([lng, lat]) => [Math.round(lat * SCALE), Math.round(lng * SCALE)]);
      let key = null, line = null;
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1], b = pts[j];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        // 区間は中点のあるタイルに入れる
        const kind = kindOf(f.properties, confirmed(a, b));
        const k = `${Math.floor((a[0] + b[0]) / 2 / SCALE / TILE_LAT)}_${Math.floor((a[1] + b[1]) / 2 / SCALE / TILE_LNG)}`;
        if (`${k}/${kind}` !== key || line[line.length - 1] !== a) {
          key = `${k}/${kind}`;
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
// roads-info/ はその何番目が細い道（3m未満）かと、行き止まりとしてだけ使う道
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
