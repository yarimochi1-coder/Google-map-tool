import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoadGraph } from '../src/lib/route/graph.ts';
import { walkGroups } from '../src/lib/route/groups.ts';

const graph = new RoadGraph([]); // 道路なし（直線×1.3で数える）
// 西から東へ。start(km) から n 軒を約2mおきに置く
const block = (startKm: number, n: number) => Array.from({ length: n }, (_, i) => ({ lat: 34.6, lng: 135.55 + (startKm + i * 0.002) / 91.6 }));
const sizes = (p: { lat: number; lng: number }[]) => walkGroups(graph, p).map((g) => [g.members.length, g.small]);

test('150件に足りない所は、歩いて1km以内の隣と合わせる', () => {
  // 94件・54件・129件が 500m より少し離れて並ぶ → 1つの277件
  assert.deepEqual(sizes([...block(0, 94), ...block(0.65, 54), ...block(1.3, 129)]), [[277, false]]);
});

test('合わせた後も50件より少ない所だけが配り漏れ', () => {
  assert.deepEqual(sizes([...block(0, 200), ...block(3, 60), ...block(3.7, 40)]), [[200, false], [100, false]]);
  assert.deepEqual(sizes([...block(0, 200), ...block(3, 6)]), [[200, false], [6, true]]);
});

test('150件に届かないリストでも、停める所が無くならない', () => {
  assert.deepEqual(sizes([...block(0, 94), ...block(0.65, 54)]), [[148, false]]);
  assert.deepEqual(sizes(block(0, 149)), [[149, false]]);
  assert.deepEqual(sizes(block(0, 40)), [[40, false]]);
  assert.deepEqual(sizes(block(0, 3)), [[3, false]]);
  assert.deepEqual(sizes([...block(0, 30), ...block(3, 20)]), [[30, false], [20, true]]);
});
