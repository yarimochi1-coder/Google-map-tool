// 車の位置と残りの家から、道順（順番・線・距離）を作る
import { RoadGraph, type LatLng } from './graph.ts';
import { orderStops } from './tour.ts';

export interface Stop extends LatLng { id: string }
export interface Leg { meters: number; line: LatLng[] }
export interface Route { ids: string[]; legs: Leg[]; meters: number }

/**
 * start=今いる所、end=最後に戻る所（車）。legs[i] は i番目の家へ向かう道、最後の1本は車へ戻る道。
 */
export function planRoute(graph: RoadGraph, start: LatLng, stops: Stop[], end: LatLng = start): Route {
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
