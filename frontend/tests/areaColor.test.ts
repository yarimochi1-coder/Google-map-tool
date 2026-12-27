// 実行: npm test（Node 24 以上。TypeScript をそのまま読む）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Property } from '../src/types/index.ts';
import { bucketOf, lastDistributedDay, toDay, todayDay } from '../src/lib/areaColor/dates.ts';
import { buildSurfaces, type SourcePin } from '../src/lib/areaColor/surfaces.ts';
import { sourcePins, surfacesFor } from '../src/lib/areaColor/fromProperties.ts';

// 偽の場所（基準の点から東へ e メートル・北へ n メートル）
const at = (e: number, n: number) => ({ lat: 34.6 + n / 110950, lng: 135.5 + e / 91630 });
const pin = (e: number, n: number, day: number | null): SourcePin => ({ ...at(e, n), day });
const D = toDay('2026/12/1')!;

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

test('同じ日の近いピンは1つの面、遠いピンは別の面', () => {
  const near = buildSurfaces([pin(0, 0, D), pin(45, 0, D)]);
  assert.equal(near.surfaces.length, 1);
  assert.equal(near.surfaces[0].count, 2);
  // 間の場所も塗られている
  const mid = at(22, 0);
  assert.equal(near.find(mid.lat, mid.lng)?.day, D);

  const far = buildSurfaces([pin(0, 0, D), pin(120, 0, D)]);
  assert.equal(far.surfaces.length, 2);
  const gap = at(60, 0);
  assert.equal(far.find(gap.lat, gap.lng), null);
});

test('日が違うピンは別の面で、1つの場所は1つの面だけ', () => {
  const map = buildSurfaces([pin(0, 0, D), pin(20, 0, D - 40)]);
  assert.deepEqual(map.surfaces.map((s) => s.day).sort(), [D - 40, D]);
  const left = at(2, 0);
  const right = at(18, 0);
  assert.equal(map.find(left.lat, left.lng)?.day, D);
  assert.equal(map.find(right.lat, right.lng)?.day, D - 40);
});

test('未配布の灰色は家が集まる所だけ。離れた1軒は色を付けず、配った面にも飲み込まれない', () => {
  const few = buildSurfaces([pin(0, 0, null), pin(20, 0, null)]);
  assert.equal(few.surfaces.length, 0);

  const many = buildSurfaces([pin(0, 0, null), pin(20, 0, null), pin(40, 0, null)]);
  assert.equal(many.surfaces.length, 1);
  assert.equal(many.surfaces[0].day, null);
  assert.equal(many.surfaces[0].count, 3);

  const lone = buildSurfaces([pin(0, 0, D), pin(30, 0, null)]);
  const house = at(30, 0);
  assert.equal(lone.find(house.lat, house.lng), null);
});

test('面の輪は閉じた多角形で、文字の位置は面の中', () => {
  // 四角く並べて、まん中に穴を作る
  const pins: SourcePin[] = [];
  for (let i = 0; i <= 200; i += 40) pins.push(pin(i, 0, D), pin(i, 200, D), pin(0, i, D), pin(200, i, D));
  const map = buildSurfaces(pins);
  assert.equal(map.surfaces.length, 1);
  const s = map.surfaces[0];
  assert.equal(s.rings.length, 2);
  const area = (r: { lat: number; lng: number }[]) =>
    r.reduce((sum, p, i) => {
      const q = r[(i + 1) % r.length];
      return sum + (p.lng * q.lat - q.lng * p.lat);
    }, 0);
  // 外周と穴は向きが逆（Google マップが穴として描くために必要）
  assert.equal(Math.sign(area(s.rings[0])) * Math.sign(area(s.rings[1])), -1);
  assert.equal(map.find(s.label.lat, s.label.lng), s);
  const center = at(100, 100);
  assert.equal(map.find(center.lat, center.lng), null);
});

test('同じ中身なら作り直さず、配ったら色が変わる', () => {
  const a = property({ ...at(0, 0), flyer_distributed: '2026/9/1' });
  const first = surfacesFor([a]);
  assert.equal(surfacesFor([{ ...a, memo: 'x' }]), first);
  const after = surfacesFor([{ ...a, flyer_distributed: '2026/12/1' }]);
  assert.notEqual(after, first);
  assert.equal(after.surfaces[0].day, D);
});
