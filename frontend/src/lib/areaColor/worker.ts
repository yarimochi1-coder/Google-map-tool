// エリアの計算は画面と別のスレッドで行う（道路データを読んで道のりを測る間も、地図が固まらないように）
import { tileKeysFor } from '../route/tiles.ts';
import { buildAreas, type SourcePin } from './areas.ts';
import { buildRoadNet, type RoadNet } from './walk.ts';

const BASE = import.meta.env.BASE_URL;
let net: { keys: string; net: RoadNet } | null = null;
const files = new Map<string, number[][] | number[][][]>();

// 一度読んだ道路は端末に残す（道順の機能と同じ置き場所を使う）
async function loadJson(path: string): Promise<boolean> {
  if (files.has(path)) return true;
  const url = `${BASE}${path}`;
  try {
    const cache = 'caches' in self ? await caches.open('road-tiles-v1') : null;
    let res = await cache?.match(url);
    if (!res) {
      res = await fetch(url);
      if (res.status === 404) {
        files.set(path, []);
        return true;
      }
      if (!res.ok) return false;
      await cache?.put(url, res.clone());
    }
    files.set(path, await res.json());
    return true;
  } catch {
    return false;
  }
}

async function roadsFor(pins: SourcePin[]) {
  // 道路データがあるのは事務所のまわりだけ。範囲の外のタイルは取りに行かない
  const inArea = pins.filter((p) => p.lat > 34.5 && p.lat < 34.69 && p.lng > 135.49 && p.lng < 135.66);
  const paths = tileKeysFor(inArea).sort().map((k) => `roads/${k}.json`);
  const barrier = 'roads-barrier.json';
  const ok = (await Promise.all([...paths, barrier].map(loadJson))).every(Boolean);
  const loaded = paths.filter((p) => files.has(p));
  const keys = [...loaded, files.has(barrier) ? barrier : ''].join(',');
  if (net?.keys !== keys) {
    net = {
      keys,
      net: buildRoadNet(loaded.map((p) => files.get(p) as number[][]), (files.get(barrier) ?? []) as number[][]),
    };
  }
  return { net: net.net, ok };
}

self.onmessage = async (e: MessageEvent<{ seq: number; pins: SourcePin[]; today: number }>) => {
  const { seq, pins, today } = e.data;
  try {
    const { net: roads, ok } = await roadsFor(pins);
    self.postMessage({ seq, surfaces: buildAreas(pins, today, roads), roadsOk: ok });
  } catch (err) {
    self.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};
