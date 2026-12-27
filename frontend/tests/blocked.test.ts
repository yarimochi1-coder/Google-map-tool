import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoadGraph } from '../src/lib/route/graph.ts';

test('通れないと付けた区間は使わず、回り道になる', () => {
  // 2本の東西の道を、西の端と中ほどでつなぐ
  const row = (lat: number) => [lat, 13555000, ...Array.from({ length: 120 }, () => [0, 2]).flat()];
  const ns = (lng: number) => [3460000, lng, ...Array.from({ length: 40 }, () => [2, 0]).flat()];
  const roads = [[row(3460000), row(3460080), ns(13555000), ns(13555120)]];
  const a = { lat: 34.6, lng: 135.552 }, b = { lat: 34.6008, lng: 135.552 };
  const open = new RoadGraph(roads);
  const before = open.path(open.snap(a), open.snap(b)).meters;
  const section = open.section({ lat: 34.6004, lng: 135.5512 })!;
  assert.ok(section.length >= 4);
  const closed = new RoadGraph(roads, [], [section]);
  assert.ok(closed.path(closed.snap(a), closed.snap(b)).meters > before + 50);
});
