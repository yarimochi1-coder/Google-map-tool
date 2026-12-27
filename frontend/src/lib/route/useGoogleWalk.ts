// Google の徒歩ルートを呼ぶ所（地図のキーで Routes API が許可されている必要がある）
import { useCallback } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { googleLegs, type Compute } from './google';
import type { LatLng } from './graph';
import type { Leg } from './plan';

interface Path { lat: number; lng: number }
interface RoutesLibrary {
  Route: { computeRoutes(request: unknown): Promise<{ routes?: { legs?: { path?: Path[]; steps?: { path?: Path[] }[] }[] }[] }> };
}

const WAIT_MS = 15_000;

/** 使えないとき（読み込み前）は null */
export function useGoogleWalk() {
  const library = useMapsLibrary('routes') as unknown as RoutesLibrary | null;
  const refine = useCallback((points: LatLng[], legs: Leg[]) => {
    if (!library?.Route) return null;
    const compute: Compute = async (p) => {
      const at = ({ lat, lng }: LatLng) => ({ lat, lng }); // 緯度と経度だけを渡す
      const asked = library.Route.computeRoutes({
        origin: at(p[0]), destination: at(p[p.length - 1]),
        intermediates: p.slice(1, -1).map((q) => ({ location: at(q) })),
        travelMode: 'WALKING', fields: ['legs'],
      });
      // 返事が来ないときも、端末の道に切り替える
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('返事がありません')), WAIT_MS); });
      const { routes } = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
      const found = routes?.[0]?.legs;
      if (!found) throw new Error('道が見つかりません');
      return found.map((l) => (l.path ?? l.steps?.flatMap((s) => s.path ?? []) ?? []).map(at));
    };
    return googleLegs(points, legs, compute, localStorage);
  }, [library]);
  return library ? refine : null;
}
