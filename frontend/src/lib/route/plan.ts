// 車の位置と残りの家から、道順（順番・線・距離）を作る
import { RoadGraph, type LatLng } from './graph.ts';
import { orderStops } from './tour.ts';

export interface Stop extends LatLng { id: string; red?: boolean } // red = 2か月以上空いた家
export interface Leg { meters: number; line: LatLng[] }
export interface Route { ids: string[]; legs: Leg[]; meters: number; roads?: number; google?: boolean } // google=線と距離が Google の徒歩ルート // roads=道路データの版

/**
 * start=今いる所、end=最後に戻る所（車）。legs[i] は i番目の家へ向かう道、最後の1本は車へ戻る道。
 * 赤い家と黄色い家が混ざるときは、赤を全部回ってから黄色へ進む（車へ戻る道が延びてもよい）。
 */
export function planRoute(graph: RoadGraph, start: LatLng, stops: Stop[], end: LatLng = start): Route {
  const red = stops.filter((p) => p.red === true), other = stops.filter((p) => p.red !== true);
  if (!red.length || !other.length) return routeThrough(graph, start, stops, end);
  const toward = { lat: other.reduce((s, p) => s + p.lat, 0) / other.length, lng: other.reduce((s, p) => s + p.lng, 0) / other.length };
  const first = routeThrough(graph, start, red, toward);
  const last = red.find((p) => p.id === first.ids[first.ids.length - 1])!;
  const second = routeThrough(graph, last, other, end);
  const legs = [...first.legs.slice(0, -1), ...second.legs];
  return { ids: [...first.ids, ...second.ids], legs, meters: legs.reduce((s, l) => s + l.meters, 0) };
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
