// 実行: npm test（Node 24 以上。TypeScript をそのまま読む）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Property } from '../src/types/index.ts';
import { bucketOf, lastDistributedDay, toDay, todayDay } from '../src/lib/areaColor/dates.ts';
import { buildAreas, type SourcePin } from '../src/lib/areaColor/areas.ts';
import { signature, sourcePins } from '../src/lib/areaColor/client.ts';
import { filterByStaff } from '../src/lib/permissions.ts';
import { surfaceAt } from '../src/lib/areaColor/surfaces.ts';
import { buildRoadNet } from '../src/lib/areaColor/walk.ts';

// 偽の場所（基準の点から東へ e メートル・北へ n メートル）
const at = (e: number, n: number) => ({ lat: 34.6 + n / 110950, lng: 135.5 + e / 91630 });
const pin = (e: number, n: number, day: number | null): SourcePin => ({ ...at(e, n), day });
const D = toDay('2026/12/1')!;
const TODAY = D + 10;

// 偽の道路。[東, 北] の点を順につないだ線を、道路タイルと同じ形にする
const road = (...points: [number, number][]) => {
  // 50mごとに角を置く（短すぎる道は「敷地内の道」とみなされるため）
  const all: [number, number][] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2);
    for (let s = 1; s <= steps; s++) all.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
  }
  const ints = all.map(([e, n]) => [Math.round(at(e, n).lat * 1e5), Math.round(at(e, n).lng * 1e5)]);
  return ints.flatMap((p, i) => (i === 0 ? p : [p[0] - ints[i - 1][0], p[1] - ints[i - 1][1]]));
};
const straightRoad = buildRoadNet([[road([-100, 0], [900, 0])]]);
const areaAt = (s: ReturnType<typeof buildAreas>, e: number, n: number) => surfaceAt(s, at(e, n).lat, at(e, n).lng);

test('日数の区切り', () => {
  const cases = [
    [0, 'fresh'], [14, 'fresh'], [15, 'month'], [30, 'month'], [31, 'twoMonths'],
    [59, 'twoMonths'], [60, 'old'], [400, 'old'],
  ] as const;
  for (const [age, bucket] of cases) assert.equal(bucketOf(age), bucket, `${age}日`);
  assert.equal(bucketOf(null), 'never');
});

test('日付の読み方（日本の日付で数える）', () => {
  assert.equal(toDay('2026/12/1 23:59:59'), D);
  assert.equal(toDay('2026-12-01'), D);
  assert.equal(toDay('2026-11-30T15:00:00.000Z'), D);
  assert.equal(toDay(''), null);
  assert.equal(toDay('配布済み'), null);
  // 日本の 12/1 0:30
  assert.equal(todayDay(new Date('2026-11-30T15:30:00Z')), D);
});

test('何回も配った家はいちばん新しい日。古い形の記録も数える', () => {
  const json = JSON.stringify([
    { name: '春', date: '2026/12/1 10:00:00' },
    { name: '秋', date: '2026/9/30 10:00:00' },
  ]);
  assert.equal(lastDistributedDay(json, ''), D);
  // 文字の順では 9月が後ろになる全体の日時があっても、日付で比べる
  assert.equal(lastDistributedDay(json, '2026/9/30 10:00:00'), D);
  assert.equal(lastDistributedDay('春チラシ', '2026/12/1 10:00:00'), D);
  assert.equal(lastDistributedDay('', '2026/12/1 10:00:00'), D);
  assert.equal(lastDistributedDay('', ''), null);
});

const property = (over: Partial<Property>): Property => ({
  id: crypto.randomUUID(), ...at(0, 0), address: '', name: '', status: 'absent', building_age: '',
  deterioration: '', photo_url: '', memo: '', staff: '', roof_type: '', estimated_area: '',
  contract_amount: '', rejection_reason: '', last_visit_date: '', created_at: '', updated_at: '',
  user_id: '', visit_count: 0, revisit: '', ...over,
});

test('塗装済みと絶対無理は計算に入れない', () => {
  const pins = sourcePins([
    property({ status: 'completed', flyer_distributed: '2026/12/1' }),
    property({ status: 'impossible' }),
    property({ status: 'absent', flyer_distributed: '2026/12/1' }),
    property({ status: 'interphone' }),
  ]);
  assert.deepEqual(pins.map((p) => p.day), [D, null]);
});

test('歩いて500m以内なら1つの面、超えたら別の面', () => {
  const near = buildAreas([pin(0, 0, D), pin(495, 0, D)], TODAY, straightRoad);
  assert.equal(near.length, 1);
  assert.equal(near[0].count, 2);
  // 間の道も同じ色で埋まる
  assert.equal(areaAt(near, 250, 0), near[0]);

  const far = buildAreas([pin(0, 0, D), pin(510, 0, D)], TODAY, straightRoad);
  assert.equal(far.length, 2);
  assert.equal(areaAt(far, 250, 0), null);
});

test('直線では近くても、歩く道のりが500mを超えるならつながない（川の向こうなど）', () => {
  // 南北に200m離れた2軒。道は東へ200m行った所の橋だけ → 歩くと600m
  const detour = buildRoadNet([[road([0, 0], [200, 0], [200, 200], [0, 200])]]);
  assert.equal(buildAreas([pin(0, 0, D), pin(0, 200, D)], TODAY, detour).length, 2);
  // 橋が近ければ 400m でつながる
  const bridge = buildRoadNet([[road([0, 0], [100, 0], [100, 200], [0, 200])]]);
  assert.equal(buildAreas([pin(0, 0, D), pin(0, 200, D)], TODAY, bridge).length, 1);
});

test('高速道路の線を越える道は使わない', () => {
  const lines = [[road([0, 0], [0, 200])], [road([-300, 0], [300, 0])], [road([-300, 200], [300, 200])]];
  const houses = [pin(0, 0, D), pin(0, 200, D)];
  assert.equal(buildAreas(houses, TODAY, buildRoadNet(lines)).length, 1);
  assert.equal(buildAreas(houses, TODAY, buildRoadNet(lines, [road([-300, 101], [300, 101])])).length, 2);
});

test('道路データが使えない時は直線350mまで', () => {
  assert.equal(buildAreas([pin(0, 0, D), pin(345, 0, D)], TODAY, null).length, 1);
  assert.equal(buildAreas([pin(0, 0, D), pin(360, 0, D)], TODAY, null).length, 2);
});

test('間に別の日の家や未配布の家があれば、その色が残る', () => {
  const areas = buildAreas(
    [pin(0, 0, D), pin(400, 0, D), pin(130, 0, D - 30), pin(260, 0, null)],
    TODAY, straightRoad,
  );
  assert.equal(areas.length, 3);
  assert.equal(areaAt(areas, 0, 0)!.lastDay, D);
  assert.equal(areaAt(areas, 130, 0)!.lastDay, D - 30);
  assert.equal(areaAt(areas, 260, 0)!.lastDay, null);
  // 両端の家は同じエリア（件数はエリア全部）
  assert.equal(areaAt(areas, 400, 0), areaAt(areas, 0, 0));
  assert.equal(areaAt(areas, 0, 0)!.count, 2);
});

test('配った家のすぐ隣の未配布の家は、灰色が残る', () => {
  const pins = [pin(0, 0, D), pin(16, 0, null), pin(32, 0, D), pin(16, 16, D), pin(16, -16, D)];
  const areas = buildAreas(pins, TODAY, straightRoad);
  assert.equal(areaAt(areas, 16, 0)!.lastDay, null);
  for (const [e, n] of [[0, 0], [32, 0]]) assert.equal(areaAt(areas, e, n)!.lastDay, D);
});

test('60日以上は日が違っても1つのエリア。60日未満は日ごと', () => {
  const old = buildAreas([pin(0, 0, TODAY - 60), pin(200, 0, TODAY - 200)], TODAY, straightRoad);
  assert.equal(old.length, 1);
  assert.deepEqual([old[0].firstDay, old[0].lastDay, old[0].count], [TODAY - 200, TODAY - 60, 2]);
  const recent = buildAreas([pin(0, 0, TODAY - 58), pin(200, 0, TODAY - 59)], TODAY, straightRoad);
  assert.equal(recent.length, 2);
});

test('面の穴は外とみなし、文字の位置は面の中', () => {
  // 大きな四角く並んだ家。まん中（どの家からも100m超）は塗らない
  const pins: SourcePin[] = [];
  for (let i = 0; i <= 600; i += 40) pins.push(pin(i, 0, D), pin(i, 600, D), pin(0, i, D), pin(600, i, D));
  const areas = buildAreas(pins, TODAY, null);
  assert.equal(areas.length, 1);
  assert.equal(areaAt(areas, 300, 300), null);
  assert.equal(surfaceAt(areas, areas[0].label.lat, areas[0].label.lng), areas[0]);
});

test('配った日や今日の日付が変わった時だけ作り直す', () => {
  const a = property({ flyer_distributed: '2026/9/1' });
  const key = (p: Property, today: number) => signature(sourcePins([p]), today);
  assert.equal(key({ ...a, memo: 'x' }, TODAY), key(a, TODAY));
  assert.notEqual(key({ ...a, flyer_distributed: '2026/12/1' }, TODAY), key(a, TODAY));
  assert.notEqual(key(a, TODAY + 1), key(a, TODAY));
});

test('ほかの人の名前でも色は全員分。ピンは自分の分だけで、面の中身に名前や住所は入らない', () => {
  const secret = { name: '偽の名前', address: '偽の住所', memo: '偽のメモ' };
  const all = [
    property({ ...at(0, 0), ...secret, staff: '有持', flyer_distributed: '2026/12/1' }),
    property({ ...at(30, 0), ...secret, staff: '', flyer_distributed: '2026/12/1' }),
    property({ ...at(2000, 0), ...secret, staff: '偽の担当', flyer_distributed: '2026/11/1' }),
  ];
  const mine = filterByStaff(all, '偽の担当');
  assert.equal(mine.length, 1);
  assert.equal(filterByStaff(all, '有持'), all);
  // 色分けには全員分を渡す → 有持さんと同じ面になる
  const areas = buildAreas(sourcePins(all), TODAY, null);
  assert.deepEqual(areas.map((s) => s.count).sort(), [1, 2]);
  const text = JSON.stringify([sourcePins(all), areas]);
  for (const word of [...Object.values(secret), '有持', '偽の担当']) assert.ok(!text.includes(word), word);
});

test('ほかの人が配ると、読み込み直した一覧で作り直しになる', () => {
  const before = [property({ staff: '偽の担当' })];
  const after = [{ ...before[0], flyer_distributed: '2026/12/1' }];
  assert.notEqual(signature(sourcePins(after), TODAY), signature(sourcePins(before), TODAY));
});
