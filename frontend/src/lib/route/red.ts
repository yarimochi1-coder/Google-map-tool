// 「赤い家」= 最後に配ってから60日以上、または一度も配っていない家。回る順はいつも赤が先
import { parseFlyers } from '../flyerUtils.ts';
import { BUCKETS, toDay } from '../areaColor/dates.ts';

export const RED_DAYS = 60; // 地図の「配布の色」の赤と同じ
export const RED_COLOR = BUCKETS.old.color;
export const YELLOW_COLOR = BUCKETS.twoMonths.color;

/** day（リストを作った日など）より前の記録で決める。その日に配っても色は変わらない */
export function isRedOn(flyerName: unknown, flyerDistributed: unknown, day: number): boolean {
  const days = [toDay(flyerDistributed), ...parseFlyers(flyerName as string, flyerDistributed as string).map((e) => toDay(e.date))]
    .filter((d): d is number => d !== null && d < day);
  return !days.length || day - Math.max(...days) >= RED_DAYS;
}

/** 停める所の色。赤が半分以上なら 0、赤が少しあれば 1、赤が無ければ 2。小さい順に回る */
export function redRank(pins: { red: boolean }[]): number {
  const red = pins.filter((p) => p.red).length;
  return red === 0 ? 2 : red * 2 >= pins.length ? 0 : 1;
}
