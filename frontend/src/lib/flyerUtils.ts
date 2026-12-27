// チラシ配布データのパース/シリアライズ
// 各チラシに個別の配布日時を保持する
//
// 保存形式（flyer_name フィールド内）:
//   JSON配列: [{"name":"春チラシ","date":"2026/4/15 10:00"},...]
//
// 後方互換: JSONでない場合は、flyer_name=カンマ区切り名前、flyer_distributed=全体の日時 とみなす

export interface FlyerEntry {
  name: string;
  date: string; // 配布日時（"YYYY/M/D HH:mm:ss" 形式または同等）
}

export function parseFlyers(flyerNameRaw: any, flyerDistributedRaw: any): FlyerEntry[] {
  const rawStr = String(flyerNameRaw || '').trim();
  if (!rawStr) return [];

  // JSON配列形式を試す
  try {
    const arr = JSON.parse(rawStr);
    if (Array.isArray(arr)) {
      return arr
        .map((e) => ({
          name: String(e?.name || '').trim(),
          date: String(e?.date || '').trim(),
        }))
        .filter((e) => e.name.length > 0);
    }
  } catch {
    // JSON でない場合はカンマ区切りとして処理
  }

  // 後方互換: カンマ区切り + 全体の日時
  const fallbackDate = String(flyerDistributedRaw || '').trim();
  return rawStr
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
    .map((name) => ({ name, date: fallbackDate }));
}

export function serializeFlyers(entries: FlyerEntry[]): { flyer_name: string; flyer_distributed: string } {
  const filtered = entries.filter((e) => e.name && e.name.trim().length > 0);
  if (filtered.length === 0) {
    return { flyer_name: '', flyer_distributed: '' };
  }
  // 最新の日時を summary としても保持（ダッシュボード等の旧コード互換用）
  const latest = filtered.reduce((acc, e) => (e.date > acc ? e.date : acc), '');
  return {
    flyer_name: JSON.stringify(filtered),
    flyer_distributed: latest,
  };
}

export function flyerNamesDisplay(entries: FlyerEntry[]): string {
  return entries.map((e) => e.name).join(', ');
}

// "2026/12/13 14:30:00" や "2026-12-13T05:30:00Z" から、その日の "YYYY-M-D" を取り出す（読めなければ空）
function dayKey(dateStr: string): string {
  const s = String(dateStr || '');
  if (/T\d{2}:/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }
  const m = s.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  return m ? `${Number(m[1])}-${Number(m[2])}-${Number(m[3])}` : '';
}

// そのチラシを今日すでにこの家に配った記録があるか
export function isDistributedToday(entries: FlyerEntry[], name: string, now: Date = new Date()): boolean {
  const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  return entries.some((e) => e.name === name && dayKey(e.date) === today);
}

// ymd（"2026-12-27"）の日以降に配った記録があるか
export function isDistributedSince(entries: FlyerEntry[], ymd: string): boolean {
  const num = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return y * 10000 + m * 100 + d;
  };
  return entries.some((e) => {
    const k = dayKey(e.date);
    return k !== '' && num(k) >= num(ymd);
  });
}

// 最後に配った日（yyyy-MM-dd）。記録が無ければ ''
export function latestDistributionDay(entries: FlyerEntry[]): string {
  let best = '';
  for (const e of entries) {
    const k = dayKey(e.date);
    if (!k) continue;
    const [y, m, d] = k.split('-');
    const day = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    if (day > best) best = day;
  }
  return best;
}
