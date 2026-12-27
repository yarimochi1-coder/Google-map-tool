// 色分けで「この線は越えてつながない」高速道路の線を public/roads-barrier.json に作る。
// 道順用の道路タイルは高速道路を抜いているだけなので、そのままだと高架の下の道で向こう側とつながる。
// 元データ・範囲・取り方は build-roads.mjs と同じ。ピンの位置は使わない。
//
//   node scripts/build-barriers.mjs <保存用の一時フォルダ>
//
// 出典: 国土地理院（地理院タイルを加工して作成）
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const AREA = { south: 34.50, north: 34.69, west: 135.49, east: 135.66 };
const Z = 16;
const SCALE = 1e5;
const cache = process.argv[2];
if (!cache) throw new Error('使い方: node scripts/build-barriers.mjs <一時フォルダ>');
await mkdir(cache, { recursive: true });

const tx = (lng) => Math.floor(((lng + 180) / 360) * 2 ** Z);
const ty = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z);
const jobs = [];
for (let x = tx(AREA.west); x <= tx(AREA.east); x++) for (let y = ty(AREA.north); y <= ty(AREA.south); y++) jobs.push(`${x}_${y}`);

async function load(name) {
  const file = `${cache}/${name}.geojson`;
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { /* まだ取っていない */ }
  const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/experimental_rdcl/${Z}/${name.replace('_', '/')}.geojson`);
  if (res.status === 404) return { features: [] };
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = await res.text();
  await writeFile(file, text);
  return JSON.parse(text);
}

const expressway = (p) => p.rdCtg === '高速自動車国道等' || p.motorway === 1;

const lines = [];
for (let i = 0; i < jobs.length; i += 4) {
  for (const data of await Promise.all(jobs.slice(i, i + 4).map(load))) {
    for (const f of data.features) {
      if (!expressway(f.properties) || f.geometry.type !== 'LineString') continue;
      const pts = f.geometry.coordinates.map(([lng, lat]) => [Math.round(lat * SCALE), Math.round(lng * SCALE)]);
      // 道路タイルと同じ形: [緯度, 経度, 差分, 差分, ...]
      lines.push(pts.flatMap((p, j) => (j === 0 ? p : [p[0] - pts[j - 1][0], p[1] - pts[j - 1][1]])));
    }
  }
}
const s = JSON.stringify(lines);
await writeFile(new URL('../public/roads-barrier.json', import.meta.url), s);
console.log(`高速道路の線 ${lines.length}本 / ${(s.length / 1e3).toFixed(0)}KB`);
