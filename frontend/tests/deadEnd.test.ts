import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoadGraph } from '../src/lib/route/graph.ts';

// 東西の道2本を西の端でつなぎ、真ん中に敷地の中の道（南北）を1本通す。道は200点以上ないと使わないので細かく刻む
const row = (lat: number) => [lat, 13555000, ...Array.from({ length: 120 }, () => [0, 2]).flat()];
const west = [3460000, 13555000, ...Array.from({ length: 40 }, () => [2, 0]).flat()];
const through = [3460000, 13555200, 40, 0, 40, 0];
const roads = [[row(3460000), row(3460080), west]];
const a = { lat: 34.6, lng: 135.552 }, b = { lat: 34.6008, lng: 135.552 };

test('敷地の中の道・裏付けの無い道は、通り抜けに使わない', () => {
  const graph = new RoadGraph(roads, [{ narrow: [], inner: [through] }]);
  const r = graph.path(graph.snap(a), graph.snap(b));
  assert.ok(r.meters > 400, `西の端を回る: ${r.meters}`);
});

test('ほかに道が無い家へは、行き止まりとして寄る', () => {
  const graph = new RoadGraph(roads, [{ narrow: [], inner: [through] }]);
  const home = graph.snap({ lat: 34.6004, lng: 135.552 });
  assert.ok(home.off < 1);
  assert.ok(graph.path(graph.snap(a), home).meters < 200);
});
