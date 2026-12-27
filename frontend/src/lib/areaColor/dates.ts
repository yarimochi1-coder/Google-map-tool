// 「配ってからの日数」の数え方。
// みのりペイントの scripts/flyer_area.py（今日どこに配るか）と同じ読み方・同じ区切りにそろえている。
import { parseFlyers } from '../flyerUtils.ts';

const DAY_MS = 86400000;
const JST_MS = 9 * 3600000;

// 日本の日付を「1970-01-01 から何日目か」にする。読めなければ null
export function toDay(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (s.includes('T') && /(Z|[+-]\d\d:?\d\d)$/.test(s)) {
    const t = Date.parse(s);
    if (!isNaN(t)) return Math.floor((t + JST_MS) / DAY_MS);
  }
  const m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS : null;
}

export function todayDay(now: Date = new Date()): number {
  return Math.floor((now.getTime() + JST_MS) / DAY_MS);
}

// いちばん新しく配った日。全体の日時だけ残っている古い記録も「配った」と数える
export function lastDistributedDay(flyerName: unknown, flyerDistributed: unknown): number | null {
  let last = toDay(flyerDistributed);
  for (const e of parseFlyers(flyerName, flyerDistributed)) {
    const d = toDay(e.date);
    if (d !== null && (last === null || d > last)) last = d;
  }
  return last;
}

export type Bucket = 'fresh' | 'month' | 'twoMonths' | 'old' | 'never';

// fillOpacity は下の道路と町名が読める濃さ。黄色と灰色は航空写真の上で薄く見えるので少し濃くする
export const BUCKETS: Record<Bucket, { label: string; color: string; fillOpacity: number }> = {
  fresh: { label: '2週間以内', color: '#16a34a', fillOpacity: 0.45 },
  month: { label: '1か月以内', color: '#2563eb', fillOpacity: 0.45 },
  twoMonths: { label: '2か月以内', color: '#facc15', fillOpacity: 0.5 },
  old: { label: '2か月以上', color: '#dc2626', fillOpacity: 0.45 },
  never: { label: 'まだ配っていない', color: '#9ca3af', fillOpacity: 0.55 },
};

// 60日は flyer_area.py の「配る時期」と同じ
export function bucketOf(age: number | null): Bucket {
  if (age === null) return 'never';
  if (age <= 14) return 'fresh';
  if (age <= 30) return 'month';
  if (age < 60) return 'twoMonths';
  return 'old';
}

export function ageText(age: number): string {
  return age <= 0 ? '今日' : `${age}日前`;
}

export function dayText(day: number): string {
  const d = new Date(day * DAY_MS);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}
