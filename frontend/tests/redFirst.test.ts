import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoadGraph } from '../src/lib/route/graph.ts';
import { planRoute } from '../src/lib/route/plan.ts';
import { isRedOn, redRank } from '../src/lib/route/red.ts';
import { toDay } from '../src/lib/areaColor/dates.ts';

test('60日以上と未配布が赤。当日の記録は色を変えない', () => {
  const day = toDay('2026/12/27')!;
  assert.equal(isRedOn('', '', day), true);
  assert.equal(isRedOn(JSON.stringify([{ name: 'a', date: '2026/10/28 10:00:00' }]), '', day), true);
  assert.equal(isRedOn(JSON.stringify([{ name: 'a', date: '2026/10/29 10:00:00' }]), '', day), false);
  assert.equal(isRedOn(JSON.stringify([{ name: 'a', date: '2026/8/1 10:00:00' }, { name: 'b', date: '2026/12/27 9:00:00' }]), '2026/12/27 9:00:00', day), true);
  assert.deepEqual([redRank([{ red: true }, { red: false }]), redRank([{ red: true }, { red: false }, { red: false }]), redRank([{ red: false }])], [0, 1, 2]);
});

test('黄色のすぐ隣から出ても、赤を配り終えてから黄色へ進む', () => {
  const graph = new RoadGraph([]); // 道路なし（直線で数える）
  const at = (i: number) => ({ lat: 34.6, lng: 135.55 + i * 0.0006 }); // 約55mおき
  // 西から 黄色・赤・黄色・赤 と交互に並び、今いる所は黄色の端
  const stops = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `p${i}`, ...at(i), red: i % 2 === 1 }));
  const r = planRoute(graph, at(0), stops, at(0));
  assert.deepEqual(r.ids.map((id) => Number(id.slice(1)) % 2), [1, 1, 1, 0, 0, 0]);
  assert.equal(r.legs.length, stops.length + 1);
});

test('赤のすぐ隣の黄色は、通りがかりに配る', () => {
  const graph = new RoadGraph([]);
  const at = (m: number) => ({ lat: 34.6, lng: 135.55 + m / 91600 });
  const stops = [{ id: 'y', ...at(20), red: false }, { id: 'r1', ...at(30), red: true }, { id: 'r2', ...at(200), red: true }, { id: 'far', ...at(100), red: false }];
  const r = planRoute(graph, at(0), stops, at(0));
  assert.deepEqual(r.ids, ['y', 'r1', 'r2', 'far']);
});
