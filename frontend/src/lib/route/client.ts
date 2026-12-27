import type { Request, Summary } from './worker';
import type { Route, Stop } from './plan';
import type { LatLng } from './graph';

let worker: Worker | null = null;
let blocked: number[][] = []; // 通れない区間。どの計算にも付けて渡す
export const setBlockedLines = (lines: number[][]) => { blocked = lines; };
let seq = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function call<T>(req: Request): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const w = waiting.get(e.data.seq);
      waiting.delete(e.data.seq);
      if (e.data.error) w?.reject(new Error(e.data.error));
      else w?.resolve(e.data.result);
    };
    worker.onerror = () => {
      for (const w of waiting.values()) w.reject(new Error('道順の計算を始められませんでした'));
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return new Promise<T>((resolve, reject) => {
    waiting.set(++seq, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ ...req, blocked, seq });
  });
}

export const requestRoute = (start: LatLng, stops: Stop[], end: LatLng) =>
  call<Route & { roadsOk: boolean }>({ type: 'plan', start, stops, end });
export const requestSummary = (points: Stop[]) => call<Summary>({ type: 'summary', points });
export const requestMeasure = (points: LatLng[]) => call<number>({ type: 'measure', points });
export const requestSection = (at: LatLng) => call<number[] | null>({ type: 'section', points: [at] });
