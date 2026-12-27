import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nameGroups } from '../src/lib/route/townNames.ts';
import { townIndex } from '../src/lib/route/towns.ts';

const g = (key: string, lat: number, lng: number, towns: Record<string, number>) =>
  ({ key, center: { lat, lng }, towns: Object.entries(towns).flatMap(([t, n]) => Array<string>(n).fill(t)) });

test('多い順に2つまで。少しだけの町は並べない', () => {
  const names = nameGroups([g('a', 34.6, 135.55, { 瓜破東: 40, 瓜破: 60, 喜連: 20 }), g('b', 34.62, 135.55, { 喜連: 98, 平野南: 2 }), g('c', 34.63, 135.55, {})]);
  assert.deepEqual([...names.values()], ['瓜破・瓜破東', '喜連', 'この辺り']);
});

test('同じ名前は、3つ目の町か、向きで区別する', () => {
  const third = nameGroups([g('a', 34.6, 135.55, { 瓜破: 60, 瓜破東: 40, 喜連: 20 }), g('b', 34.61, 135.55, { 瓜破: 60, 瓜破東: 40 })]);
  assert.deepEqual([...third.values()], ['瓜破・瓜破東・喜連', '瓜破・瓜破東']);
  const sides = nameGroups([g('a', 34.60, 135.55, { 瓜破: 60 }), g('b', 34.61, 135.551, { 瓜破: 60 })]);
  assert.deepEqual([...sides.values()], ['瓜破（南側）', '瓜破（北側）']);
  const many = nameGroups([1, 2, 3, 4].map((i) => g(`k${i}`, 34.6, 135.55 + i / 1000, { 瓜破: 9 })));
  assert.equal(new Set(many.values()).size, 4);
});

test('公開の境界データから町名が引ける', () => {
  const townOf = townIndex(JSON.parse(readFileSync(new URL('../public/towns.json', import.meta.url), 'utf8')));
  assert.equal(townOf({ lat: 34.621117, lng: 135.568893 }) !== '', true); // 事務所（公開の住所）
  assert.equal(townOf({ lat: 35.68, lng: 139.76 }), ''); // 大阪府の外
});
