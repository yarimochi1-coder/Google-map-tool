// 停める所（家の集まり）に付ける、町の名前の見出し
export interface Named { key: string; center: { lat: number; lng: number }; towns: string[] } // towns は1軒ごとの町の名前

const SECOND_SHARE = 0.1; // 2つ目の町は、この割合以上の家があるときだけ並べる
export const NO_TOWN = 'この辺り';

/** 家の多い順の町の名前 */
export function rankTowns(towns: string[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const t of towns) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja'));
}

/** key → 見出し。同じ名前ができるときは、3つ目の町、北側・南側（東側・西側）、番号の順で区別する */
export function nameGroups(groups: Named[]): Map<string, string> {
  const ranked = new Map(groups.map((g) => [g.key, rankTowns(g.towns)]));
  const names = new Map(groups.map((g) => {
    const [a, b] = ranked.get(g.key)!;
    return [g.key, !a ? NO_TOWN : b && b.count >= g.towns.length * SECOND_SHARE ? `${a.name}・${b.name}` : a.name];
  }));
  const sameNames = () => {
    const by = new Map<string, Named[]>();
    for (const g of groups) by.set(names.get(g.key)!, [...(by.get(names.get(g.key)!) ?? []), g]);
    return [...by].filter(([, same]) => same.length > 1);
  };

  // 3つ目まで足すと違いが出るなら、足す
  for (const [, same] of sameNames()) {
    const longer = same.map((g) => ranked.get(g.key)!.slice(0, 3).map((t) => t.name).join('・') || NO_TOWN);
    if (new Set(longer).size === same.length) same.forEach((g, i) => names.set(g.key, longer[i]));
  }
  for (const [name, same] of sameNames()) {
    const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
    const northSouth = spread(same.map((g) => g.center.lat)) >= spread(same.map((g) => g.center.lng)) * Math.cos((same[0].center.lat * Math.PI) / 180);
    const sorted = [...same].sort((a, b) => (northSouth ? b.center.lat - a.center.lat : b.center.lng - a.center.lng) || a.key.localeCompare(b.key));
    const sides = northSouth ? ['北側', '南側'] : ['東側', '西側'];
    sorted.forEach((g, i) => {
      const side = i === 0 ? sides[0] : i === sorted.length - 1 ? sides[1] : '中ほど';
      names.set(g.key, `${name}（${side}）`);
    });
  }
  for (const [name, same] of sameNames()) same.forEach((g, i) => names.set(g.key, `${name}${i + 1}`));
  return names;
}
