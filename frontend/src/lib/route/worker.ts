// 道順の計算は画面と別のスレッドで行う（数百件でも画面が固まらないように）
import { RoadGraph, type LatLng } from './graph.ts';
import { planRoute, type Stop } from './plan.ts';
import { walkGroups, type Group } from './groups.ts';
import { tileKeysFor, ROADS_VERSION, type RoadInfo } from './tiles.ts';

const BASE = import.meta.env.BASE_URL;
const tiles = new Map<string, number[][]>();
const infos = new Map<string, RoadInfo>();
const CACHE = `road-tiles-v${ROADS_VERSION}`;
if ('caches' in self) caches.delete('road-tiles-v1').catch(() => {}); // 敷地の中の道が混ざった前の控え
let graph: { keys: string; g: RoadGraph } | null = null;

// 一度読んだ道路は端末に残す（次からは電波が弱くても線が出る）。無いタイルは null、読めなければ undefined
async function fetchJson<T>(url: string): Promise<T | null | undefined> {
  try {
    const cache = 'caches' in self ? await caches.open(CACHE) : null;
    let res = await cache?.match(url);
    if (!res) {
      res = await fetch(url);
      if (res.status === 404) return null;
      if (!res.ok) return undefined;
      await cache?.put(url, res.clone());
    }
    return await res.json();
  } catch {
    return undefined;
  }
}

async function loadTile(key: string): Promise<boolean> {
  if (tiles.has(key)) return true;
  const [road, info] = await Promise.all([
    fetchJson<number[][]>(`${BASE}roads/${key}.json`),
    fetchJson<RoadInfo>(`${BASE}roads-info/${key}.json`),
  ]);
  if (road === undefined || info === undefined) return false;
  tiles.set(key, road ?? []);
  if (info) infos.set(key, info);
  return true;
}

async function graphFor(points: LatLng[], blocked: number[][] = []) {
  const keys = tileKeysFor(points).sort();
  const ok = (await Promise.all(keys.map(loadTile))).every(Boolean);
  const id = keys.filter((k) => tiles.has(k)).join(',') + JSON.stringify(blocked);
  if (graph?.keys !== id) graph = { keys: id, g: new RoadGraph(keys.map((k) => tiles.get(k) ?? []), keys.map((k) => infos.get(k)), blocked) };
  return { g: graph.g, ok };
}

export type Request =
  | { type: 'plan'; start: LatLng; stops: Stop[]; end: LatLng }
  | { type: 'summary'; points: Stop[] }
  | { type: 'measure'; points: LatLng[] } // この順に歩いたときの道のり
  | { type: 'section'; points: LatLng[] }; // points[0] の近くの道の1区間

/** まとまり分けと、まとまりごとの歩く距離（配り漏れは 0） */
export interface Summary { groups: Group[]; meters: number[] }

self.onmessage = async (e: MessageEvent<Request & { seq: number; blocked?: number[][] }>) => {
  const m = e.data;
  try {
    if (m.type === 'plan') {
      const { g, ok } = await graphFor([m.start, m.end, ...m.stops], m.blocked);
      self.postMessage({ seq: m.seq, result: { ...planRoute(g, m.start, m.stops, m.end), roadsOk: ok } });
    } else if (m.type === 'section') {
      const { g } = await graphFor(m.points, m.blocked);
      self.postMessage({ seq: m.seq, result: g.section(m.points[0]) });
    } else if (m.type === 'measure') {
      const { g } = await graphFor(m.points, m.blocked);
      const snaps = m.points.map((p) => g.snap(p));
      self.postMessage({ seq: m.seq, result: snaps.slice(1).reduce((s, b, i) => s + g.path(snaps[i], b).meters, 0) });
    } else {
      const { g } = await graphFor(m.points, m.blocked);
      const groups = walkGroups(g, m.points);
      const meters = groups.map((group) => {
        if (group.small) return 0;
        // 駐車位置はまだ分からないので、まとまりの中の1軒から回る長さを目安にする
        const stops = group.members.map((i) => m.points[i]);
        return planRoute(g, stops[0], stops.slice(1)).meters;
      });
      self.postMessage({ seq: m.seq, result: { groups, meters } satisfies Summary });
    }
  } catch (err) {
    self.postMessage({ seq: m.seq, error: err instanceof Error ? err.message : String(err) });
  }
};
