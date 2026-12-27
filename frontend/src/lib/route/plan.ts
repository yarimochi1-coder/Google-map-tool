// 車の位置と残りの家から、道順（順番・線・距離）を作る
import { RoadGraph, metersBetween, type LatLng } from './graph.ts';
import { orderStops } from './tour.ts';

export interface Stop extends LatLng { id: string; red?: boolean } // red = 2か月以上空いた家
export interface Leg { meters: number; line: LatLng[] }
export interface Route { ids: string[]; legs: Leg[]; meters: number; roads?: number; google?: boolean } // google=線と距離が Google の徒歩ルート // roads=道路データの版

const PART_WALK_M = 500; // 歩いてこの距離を超えて離れた固まりは、片側を回り終えてから移る
const PART_MIN = 20;     // これより小さい固まりは、近い固まりと一緒に回る
const PASSING_M = 30;    // 赤い家からこの距離以内の黄色は、通りがかりに配る（同じ道を2回歩かない）

const middle = (v: LatLng[]) => ({ lat: v.reduce((s, p) => s + p.lat, 0) / v.length, lng: v.reduce((s, p) => s + p.lng, 0) / v.length });

/** 家を、長い移動を挟まずに回れる固まりに分ける（家ごとの固まりの番号） */
function partsOf(graph: RoadGraph, stops: Stop[]): number[] {
  const parent = stops.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const [i, j] of graph.links(stops, PART_WALK_M)) parent[find(i)] = find(j);
  const members = new Map<number, number[]>();
  stops.forEach((_, i) => members.set(find(i), [...(members.get(find(i)) ?? []), i]));
  const big = [...members].filter(([, m]) => m.length >= PART_MIN);
  return stops.map((p, i) => {
    const root = find(i);
    if (!big.length || members.get(root)!.length >= PART_MIN) return big.length ? root : 0;
    let best = big[0][0], bestD = Infinity;
    for (const [key, m] of big) for (const j of m) { const d = metersBetween(p, stops[j]); if (d < bestD) { bestD = d; best = key; } }
    return best;
  });
}

/**
 * start=今いる所、end=最後に戻る所（車）。legs[i] は i番目の家へ向かう道、最後の1本は車へ戻る道。
 * 赤い家を回ってから黄色へ進む。赤のすぐ隣の黄色は、赤を回るときに通りがかりに配る。
 * 離れた固まりは、片側を回り終えてから移る。
 */
export function planRoute(graph: RoadGraph, start: LatLng, stops: Stop[], end: LatLng = start): Route {
  const parts = stops.length ? partsOf(graph, stops) : [];
  const reds = stops.filter((p) => p.red === true);
  const early = stops.map((p) => p.red === true || reds.some((q) => metersBetween(p, q) <= PASSING_M));
  const segments: Stop[][] = [];
  let at = start;
  for (const red of [true, false]) {
    const byPart = new Map<number, Stop[]>();
    stops.forEach((p, i) => { if (early[i] === red) byPart.set(parts[i], [...(byPart.get(parts[i]) ?? []), p]); });
    const left = [...byPart.values()];
    while (left.length) {
      // 近い固まりから
      let best = 0;
      for (let i = 1; i < left.length; i++) if (metersBetween(at, middle(left[i])) < metersBetween(at, middle(left[best]))) best = i;
      const [segment] = left.splice(best, 1);
      segments.push(segment);
      at = middle(segment);
    }
  }
  if (segments.length < 2) return routeThrough(graph, start, stops, end);

  const ids: string[] = [], legs: Leg[] = [];
  let from = start;
  segments.forEach((segment, k) => {
    const last = k === segments.length - 1;
    const route = routeThrough(graph, from, segment, last ? end : middle(segments[k + 1]));
    ids.push(...route.ids);
    legs.push(...(last ? route.legs : route.legs.slice(0, -1)));
    from = segment.find((p) => p.id === route.ids[route.ids.length - 1])!;
  });
  return { ids, legs, meters: legs.reduce((s, l) => s + l.meters, 0) };
}

function routeThrough(graph: RoadGraph, start: LatLng, stops: Stop[], end: LatLng): Route {
  // 途中から並べ直すときは、今いる所から出て車で終わる順番にする
  const same = start.lat === end.lat && start.lng === end.lng;
  const { order, snaps } = orderStops(graph, same ? [start, ...stops] : [start, ...stops, end], !same);
  const seq = same ? [...order, 0] : order;
  const legs: Leg[] = [];
  for (let i = 1; i < seq.length; i++) legs.push(graph.path(snaps[seq[i - 1]], snaps[seq[i]]));
  return {
    ids: seq.slice(1, -1).map((i) => stops[i - 1].id),
    legs,
    meters: legs.reduce((s, l) => s + l.meters, 0),
  };
}
