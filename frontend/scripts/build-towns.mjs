// 町の境界データから、アプリが町の名前を引くための public/towns.json を作る。
// 元: 政府統計の総合窓口(e-Stat)「国勢調査 町丁・字等別境界データ」（2020年・大阪府）
//   https://www.e-stat.go.jp/gis/statmap-search/data?dlserveyId=A002005212020&code=27&coordSys=1&format=shape&downloadType=5
// 使い方: 上の zip を展開して node scripts/build-towns.mjs <展開したフォルダ>/r2ka27
import { readFileSync, writeFileSync } from 'node:fs';

const base = process.argv[2];
const SCALE = 1e5;      // 座標は 1/100000 度の整数
const TOLERANCE = 15;   // 境界の線を間引く幅（約15m）
const decoder = new TextDecoder('shift_jis');

function readDbf(buf) {
  const count = buf.readUInt32LE(4), header = buf.readUInt16LE(8), size = buf.readUInt16LE(10);
  const fields = [];
  for (let o = 32; buf[o] !== 13; o += 32) fields.push([buf.toString('latin1', o, o + 11).replace(/\0.*$/, ''), buf[o + 16]]);
  return Array.from({ length: count }, (_, i) => {
    let p = header + i * size + 1;
    return Object.fromEntries(fields.map(([name, len]) => [name, decoder.decode(buf.subarray(p, (p += len))).trim()]));
  });
}

function readShp(buf) {
  const shapes = [];
  for (let o = 100; o < buf.length;) {
    const c = o + 8;
    o = c + buf.readUInt32BE(o + 4) * 2;
    if (buf.readInt32LE(c) !== 5) { shapes.push([]); continue; }
    const parts = buf.readInt32LE(c + 36), total = buf.readInt32LE(c + 40), start = c + 44 + 4 * parts;
    const first = Array.from({ length: parts }, (_, i) => buf.readInt32LE(c + 44 + 4 * i)).concat(total);
    shapes.push(Array.from({ length: parts }, (_, k) => Array.from({ length: first[k + 1] - first[k] }, (_, i) => {
      const at = start + 16 * (first[k] + i);
      return [Math.round(buf.readDoubleLE(at) * SCALE), Math.round(buf.readDoubleLE(at + 8) * SCALE)];
    })));
  }
  return shapes;
}

/** Douglas-Peucker。閉じた輪は半分に分けて間引く */
function simplify(points) {
  const keep = new Uint8Array(points.length);
  const mid = points.length >> 1;
  keep[0] = keep[mid] = keep[points.length - 1] = 1;
  const stack = [[0, mid], [mid, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], dx = points[b][0] - ax, dy = points[b][1] - ay;
    let worst = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > TOLERANCE) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

const rows = readDbf(readFileSync(`${base}.dbf`));
const shapes = readShp(readFileSync(`${base}.shp`));
const towns = new Map();
rows.forEach((row, i) => {
  if (row.HCODE === '8154' || !row.S_NAME) return; // 水面
  // 国土地理院の町名（朝の台本が使う）と書き方が違う所はそろえる
  const name = row.S_NAME.replace(/[一二三四五六七八九十〇]+丁目$/, '').replace('松ヶ丘', '松ケ丘');
  const key = `${row.CITY_NAME}\t${name}`;
  if (!towns.has(key)) towns.set(key, []);
  for (const ring of shapes[i]) {
    const s = simplify(ring);
    if (s.length < 4) continue;
    // 前の点との差で持つ
    const out = [];
    let x = 0, y = 0;
    for (const [px, py] of s) { out.push(px - x, py - y); x = px; y = py; }
    towns.get(key).push(out);
  }
});
const data = [...towns].filter(([, rings]) => rings.length).map(([key, rings]) => [key.split('\t')[1], rings]);
writeFileSync(new URL('../public/towns.json', import.meta.url), JSON.stringify({ scale: SCALE, towns: data }));
console.log(`${data.length} towns`);
