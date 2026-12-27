import type { Property } from '../../types';
import { lastDistributedDay } from './dates.ts';
import { buildSurfaces, type SourcePin, type SurfaceMap } from './surfaces.ts';

// 塗装済みと絶対無理の家は、日数の計算に入れない
export function sourcePins(properties: Property[]): SourcePin[] {
  const pins: SourcePin[] = [];
  for (const p of properties) {
    if (p.status === 'completed' || p.status === 'impossible') continue;
    pins.push({
      lat: Number(p.lat),
      lng: Number(p.lng),
      day: lastDistributedDay(p.flyer_name, p.flyer_distributed),
    });
  }
  return pins;
}

// 位置と配った日が変わらない限り、作り直さない（5分ごとの同期や画面の切り替えのたびに計算しないように）
let last: { key: string; result: SurfaceMap } | null = null;
let lastInput: Property[] | null = null;

export function surfacesFor(properties: Property[]): SurfaceMap {
  if (last && properties === lastInput) return last.result;
  const pins = sourcePins(properties);
  const key = pins.map((p) => `${p.lat},${p.lng},${p.day}`).sort().join('|');
  lastInput = properties;
  if (last?.key !== key) last = { key, result: buildSurfaces(pins) };
  return last.result;
}
