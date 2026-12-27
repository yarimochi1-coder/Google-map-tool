import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoadGraph, metersBetween } from '../src/lib/route/graph.ts';
import { planRoute } from '../src/lib/route/plan.ts';

test('背中合わせの家は、直線で抜けずに道を回る', () => {
  // 南北2本の道を、西の端の道だけがつなぐ。道は 200点以上ないと使わないので細かく刻む
  const row = (lat: number) => [lat, 13555000, ...Array.from({ length: 120 }, () => [0, 2]).flat()];
  const west = [3460000, 13555000, ...Array.from({ length: 40 }, () => [2, 0]).flat()];
  const graph = new RoadGraph([[row(3460000), row(3460080), west]]);
  const north = { id: 'n', lat: 34.6006, lng: 135.552 }, south = { id: 's', lat: 34.6002, lng: 135.552 };
  const straight = metersBetween(north, south);
  assert.ok(straight < 50);
  const r = planRoute(graph, south, [north], south);
  assert.ok(r.legs[0].meters > straight * 5, `道を回る: ${r.legs[0].meters}`);
  assert.ok(r.legs[0].line.length > 4);
});
