import { useEffect, useState } from 'react';
import type { LatLng } from './graph';
import { loadTowns } from './towns';

/** 町の名前の引き方。読み込みが終わるまで（読めないときも）null */
export function useTowns(): ((p: LatLng) => string) | null {
  const [townOf, setTownOf] = useState<((p: LatLng) => string) | null>(null);
  useEffect(() => {
    let alive = true;
    loadTowns().then((f) => { if (alive && f) setTownOf(() => f); });
    return () => { alive = false; };
  }, []);
  return townOf;
}
