import type { Property } from '../../types';
import { lastDistributedDay } from './dates.ts';
import type { SourcePin } from './areas.ts';
import type { Surface } from './surfaces.ts';

export interface AreaResult {
  surfaces: Surface[];
  roadsOk: boolean; // false = 道路データが読めず、直線で測った所がある
}

// 色分けは全員分のピンで作る（ほかの人には自分のピンしか見えないが、配った所は全員に分かるように）。
// 受け取る項目をここで絞り、名前・住所・メモ・担当者は色分けの中に持ち込まない
export type AreaProperty = Pick<Property, 'lat' | 'lng' | 'status' | 'flyer_name' | 'flyer_distributed'>;

// 塗装済みと絶対無理の家は、日数の計算に入れない
export function sourcePins(properties: AreaProperty[]): SourcePin[] {
  const pins: SourcePin[] = [];
  for (const p of properties) {
    if (p.status === 'completed' || p.status === 'impossible') continue;
    pins.push({ lat: Number(p.lat), lng: Number(p.lng), day: lastDistributedDay(p.flyer_name, p.flyer_distributed) });
  }
  return pins;
}

/** 位置・配った日・今日の日付が変わらない限り同じ文字になる */
export function signature(pins: SourcePin[], today: number): string {
  return `${today}|${pins.map((p) => `${p.lat},${p.lng},${p.day}`).sort().join('|')}`;
}

let worker: Worker | null = null;
let seq = 0;
let last: { key: string; result: Promise<AreaResult> } | null = null;

function run(pins: SourcePin[], today: number): Promise<AreaResult> {
  worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.data.seq !== id) return;
      done();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    const onError = () => {
      done();
      w.terminate();
      worker = null;
      reject(new Error('色分けの計算を始められませんでした'));
    };
    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    w.postMessage({ seq: id, pins, today });
  });
}

// 同じ中身なら作り直さない（5分ごとの同期や画面の切り替えのたびに計算しないように）
export function areasFor(properties: AreaProperty[], today: number): Promise<AreaResult> {
  const pins = sourcePins(properties);
  const key = signature(pins, today);
  if (last?.key !== key) {
    const result = run(pins, today);
    last = { key, result };
    // 失敗や道路の読み込み漏れは覚えておかず、次にやり直す
    result.then(
      (r) => { if (!r.roadsOk && last?.result === result) last = null; },
      () => { if (last?.result === result) last = null; },
    );
  }
  return last.result;
}
