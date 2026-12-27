// 朝に計算した配布エリアの候補を受け取り、その後に配った家を外して画面に出せる形にする
import { gasGet } from '../gasClient';
import { parseFlyers, latestDistributionDay } from '../flyerUtils';
import type { Property } from '../../types';
import { metersBetween, type LatLng } from './graph';
import { centerOf } from './groups';
import { RED_DAYS, redRank } from './red';

export interface Candidate { key: string; title: string; ids: string[]; ng: number; walk_km: number }
export interface Pick { user: string; date: string; title: string; ids: string[] }
export interface CandidateData { computed_at: string; reason: string; candidates: Candidate[]; picks: Pick[] }

export interface CandidatePin extends LatLng { id: string; doneToday: boolean; red: boolean } // red = 2か月以上空いた（未配布も）
export interface PreparedCandidate extends Candidate {
  pins: CandidatePin[];      // まだ配る家と、今日配った家
  pickIds: string[];         // 今日のリストにする家
  left: number;              // まだ配る家の数
  center: LatLng;
  lastDay: string;           // 残りの家に最後に配った日の真ん中（'' は一度も配っていない）
  nearlyDone: boolean;
  others: string[];          // 今日この辺りを選んだ、ほかの人
}

const NEARLY_DONE = 0.3;   // 残りがこの割合より少ない候補は下げる
const SAME_AREA = 0.3;     // ほかの人のリストとこの割合以上重なれば、同じ所とみなす
export const OFFICE: LatLng = { lat: 34.621117, lng: 135.568893 };

const KEY = 'paint-map-flyer-candidates';

export function cachedCandidates(): CandidateData | null {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; }
}

export async function fetchCandidates(): Promise<{ data: CandidateData | null; offline: boolean }> {
  try {
    const res = await gasGet<CandidateData>('flyer_candidates');
    if (res.success && res.data) {
      try { localStorage.setItem(KEY, JSON.stringify(res.data)); } catch { /* 容量不足 */ }
      return { data: res.data, offline: false };
    }
  } catch { /* 電波が無い */ }
  return { data: cachedCandidates(), offline: true };
}

/** 日本の端末の今日（yyyy-MM-dd） */
export function todayText(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export const daysAgo = (day: string, now = new Date()) =>
  Math.round((new Date(`${todayText(now)}T00:00:00`).getTime() - new Date(`${day}T00:00:00`).getTime()) / 86_400_000);

function overlap(a: Set<string>, b: string[]) {
  const n = b.filter((id) => a.has(id)).length;
  return n / Math.max(1, Math.min(a.size, b.length));
}

export function prepare(data: CandidateData, properties: Property[], userName: string): PreparedCandidate[] {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const today = todayText();
  // 候補を計算した日。その日以降に配った家は、計算の後に配ったとみなして外す（配る時期の日数は市と季節で変わるので、ここでは持たない）
  const at = new Date(data.computed_at);
  const computedDay = isNaN(at.getTime()) ? today : todayText(at);
  const others = data.picks.filter((p) => p.date === today && p.user !== userName);
  const list: PreparedCandidate[] = [];
  for (const c of data.candidates) {
    const pins: CandidatePin[] = [];
    const last: string[] = [];
    let left = 0;
    for (const id of c.ids) {
      const p = byId.get(id);
      if (!p || p.status === 'completed' || p.status === 'impossible') continue;
      const day = latestDistributionDay(parseFlyers(p.flyer_name, p.flyer_distributed));
      const doneToday = day === today;
      // 計算の後に配った家は外す（今日配った家は、進み具合として残す）
      if (day && !doneToday && day >= computedDay) continue;
      pins.push({ id, lat: p.lat, lng: p.lng, doneToday, red: !day || daysAgo(day) >= RED_DAYS });
      if (!doneToday) { left++; if (day) last.push(day); }
    }
    const ids = new Set(c.ids);
    const num = (d: string) => new Date(`${d}T00:00:00`).getTime();
    last.sort((a, b) => num(a) - num(b));
    list.push({
      ...c,
      pins,
      pickIds: pins.map((p) => p.id),
      left,
      center: pins.length ? centerOf(pins) : OFFICE,
      lastDay: last[Math.floor(last.length / 2)] ?? '',
      nearlyDone: left < c.ids.length * NEARLY_DONE,
      others: others.filter((o) => overlap(ids, o.ids) >= SAME_AREA).map((o) => o.user),
    });
  }
  // 順番は朝の計算のまま。ほとんど配り終えた候補を下げ、黄色が大半の候補は赤が大半の候補より下げる
  const yellow = (c: PreparedCandidate) => Number(redRank(c.pins.filter((p) => !p.doneToday)) > 0);
  return list.sort((a, b) => Number(a.nearlyDone) - Number(b.nearlyDone) || yellow(a) - yellow(b));
}

/** 町の名前の前にある市の名前（「八尾市｜〇〇」の形）。平野区・八尾市は先に配る所 */
export function splitTitle(title: string): { city: string; towns: string; priority: boolean } {
  const i = title.indexOf('｜');
  if (i < 0) return { city: '', towns: title, priority: false };
  const city = title.slice(0, i);
  return { city, towns: title.slice(i + 1), priority: /平野区|八尾市/.test(city) };
}

export const distanceFrom = (from: LatLng | null, c: PreparedCandidate) =>
  ({ meters: metersBetween(from ?? OFFICE, c.center), fromOffice: !from });

/** 「今朝6時の候補」のような言い方と、古いかどうか */
export function computedLabel(computedAt: string, now = new Date()): { text: string; stale: boolean } {
  const at = new Date(computedAt);
  if (isNaN(at.getTime())) return { text: '候補', stale: true };
  const days = daysAgo(todayText(at), now);
  const hour = `${at.getHours()}時`;
  if (days <= 0) return { text: `${at.getHours() < 12 ? '今朝' : '今日'}${hour}の候補`, stale: false };
  if (days === 1) return { text: `昨日${hour}の候補`, stale: true };
  return { text: `${at.getMonth() + 1}/${at.getDate()} ${hour}の候補（${days}日前）`, stale: true };
}
