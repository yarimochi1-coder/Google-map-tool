import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { googleLegs, resetPause, PER_REQUEST, DAY_LIMIT, type Store } from '../src/lib/route/google.ts';
import type { LatLng } from '../src/lib/route/graph.ts';

const memory = (): Store => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } }; };
const points = Array.from({ length: 31 }, (_, i) => ({ lat: 34.6 + i * 0.0002, lng: 135.55 }));
const own = points.slice(1).map((p, i) => ({ meters: 999, line: [points[i], p] }));
const sent: LatLng[][] = [];
const compute = async (p: LatLng[]) => { sent.push(p); return p.slice(1).map((b, i) => [p[i], b]); };
beforeEach(() => { sent.length = 0; resetPause(); });

test('緯度と経度だけを、区切って送り、同じ区間は2回聞かない。30日で聞き直す', async () => {
  const store = memory(), now = new Date(2026, 11, 27);
  const r = await googleLegs(points, own, compute, store, now);
  assert.equal(sent.length, Math.ceil(30 / PER_REQUEST));
  assert.ok(sent.every((s) => s.length <= PER_REQUEST + 1 && s.every((p) => Object.keys(p).join() === 'lat,lng')));
  assert.equal(r.problem, '');
  assert.ok(r.legs.every((l) => l.meters < 30 && l.line.length === 4));
  await googleLegs(points, own, compute, store, now);
  assert.equal(sent.length, 3);
  await googleLegs(points, own, compute, store, new Date(2027, 0, 28));
  assert.equal(sent.length, 6);
});

test('失敗と上限では、端末の道の線のまま', async () => {
  const failed = await googleLegs(points, own, async () => { throw new Error('denied'); }, memory());
  assert.equal(failed.problem, 'error');
  assert.deepEqual(failed.legs, own);
  resetPause();
  const store = memory(), now = new Date(2026, 11, 27);
  store.setItem('paint-map-google-count', JSON.stringify({ day: '2026-12-27', month: '2026-12', today: DAY_LIMIT, total: DAY_LIMIT }));
  const limited = await googleLegs(points, own, compute, store, now);
  assert.equal(limited.problem, 'limit');
  assert.equal(sent.length, 0);
});
