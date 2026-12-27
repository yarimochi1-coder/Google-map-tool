import { useEffect, useState } from 'react';
import { useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import type { Property } from '../types';
import { BUCKETS, ageText, bucketOf, dayText, todayDay } from '../lib/areaColor/dates';
import { areasFor, type AreaResult } from '../lib/areaColor/client';
import { surfaceAt, type Surface } from '../lib/areaColor/surfaces';

const WIDEN_BELOW_ZOOM = 15; // これより引いたら、面の線を太くして小さな面も見えるようにする
const TEXT_MIN_ZOOM = 16; // これ以上拡大したら面の上に文字を出す
const TEXT_GAP_PX = 64; // 文字どうしが重ならない間隔
const LONG_PRESS_MS = 450; // これ以上押したあとの click はピンの追加なので、面の説明は出さない

// 色は、エリアの中でいちばん新しく配った日で決める（60日以上をまとめたエリアは、どの日でも赤）
const ageOf = (s: Surface, today: number) => (s.lastDay === null ? null : Math.max(0, today - s.lastDay));
const labelText = (age: number | null) => (age === null ? '未配布' : bucketOf(age) === 'old' ? BUCKETS.old.label : ageText(age));

// 近くでは細い線で面を区切り、引いた地図では太い線で面を大きく見せる。
// 配っていない面は、配った面の中にあっても見落とさないように濃い線で囲む
function strokeFor(zoom: number, age: number | null) {
  const wide = zoom < WIDEN_BELOW_ZOOM;
  if (age === null) return { strokeColor: '#1f2937', strokeOpacity: 0.9, strokeWeight: wide ? 3 : 2 };
  return wide
    ? { strokeColor: BUCKETS[bucketOf(age)].color, strokeOpacity: 0.6, strokeWeight: 4 }
    : { strokeColor: '#ffffff', strokeOpacity: 0.7, strokeWeight: 1 };
}

// 配ってからの日数でエリアを色分けする。面と文字は Google マップに直接描く（地図を動かしても計算し直さない）
export function AreaColorLayer({ properties, on, onToggle }: {
  properties: Property[];
  on: boolean;
  onToggle: () => void;
}) {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');
  const [picked, setPicked] = useState<{ surface: Surface; from: object } | null>(null);
  const [today, setToday] = useState(() => todayDay());

  const [computed, setComputed] = useState<AreaResult | null>(null);
  const [failed, setFailed] = useState(false);
  const result = on ? computed : null;

  // 作り直している間は、前の面を出したままにする
  useEffect(() => {
    if (!on) return;
    let current = true;
    areasFor(properties, today).then(
      (r) => {
        if (!current) return;
        setComputed(r);
        setFailed(false);
      },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [on, properties, today]);

  // ホーム画面のアプリは開いたまま日付をまたぐので、戻ってきたときや同期のときに日数を数え直す
  useEffect(() => {
    const refresh = () => setToday(todayDay());
    const timer = setTimeout(refresh, 0);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [properties]);

  useEffect(() => {
    if (!map || !result) return;
    const polygons = result.surfaces.map((s) => {
      const bucket = BUCKETS[bucketOf(ageOf(s, today))];
      return new google.maps.Polygon({
        map,
        paths: s.rings,
        // 配っていない面の線は、隣の面の線より上に出す
        zIndex: s.lastDay === null ? 2 : 1,
        clickable: false, // 押した判定は地図の click で行う（長押しのピン追加を邪魔しない）
        fillColor: bucket.color,
        fillOpacity: bucket.fillOpacity,
        ...strokeFor(map.getZoom() ?? 17, ageOf(s, today)),
      });
    });
    let wide = (map.getZoom() ?? 17) < WIDEN_BELOW_ZOOM;
    const listener = map.addListener('zoom_changed', () => {
      const zoom = map.getZoom() ?? 17;
      if (wide === zoom < WIDEN_BELOW_ZOOM) return;
      wide = !wide;
      polygons.forEach((p, i) => p.setOptions(strokeFor(zoom, ageOf(result.surfaces[i], today))));
    });
    return () => {
      google.maps.event.removeListener(listener);
      polygons.forEach((p) => p.setMap(null));
    };
  }, [map, result, today]);

  // 拡大したときの「12日前」などの文字。画面に入っている分だけ作る
  useEffect(() => {
    if (!map || !result || !markerLib) return;
    let markers: google.maps.marker.AdvancedMarkerElement[] = [];
    const clear = () => {
      markers.forEach((m) => { m.map = null; });
      markers = [];
    };
    const draw = () => {
      clear();
      const bounds = map.getBounds();
      const zoom = map.getZoom() ?? 0;
      if (!bounds || zoom < TEXT_MIN_ZOOM) return;
      const degPerPx = 360 / (256 * 2 ** zoom);
      const gap = TEXT_GAP_PX * degPerPx;
      const placed: google.maps.LatLngLiteral[] = [];
      // 家の多い面から文字を置く
      const inView = result.surfaces.filter((s) => bounds.contains(s.label)).sort((a, b) => b.count - a.count);
      for (const s of inView) {
        if (placed.some((p) => Math.abs(p.lng - s.label.lng) < gap && Math.abs(p.lat - s.label.lat) < gap * 0.5)) continue;
        placed.push(s.label);
        const age = ageOf(s, today);
        const el = document.createElement('div');
        el.textContent = labelText(age);
        el.style.cssText = 'pointer-events:none;background:rgba(255,255,255,.92);color:#111;font-size:11px;font-weight:700;line-height:1;padding:3px 5px;border-radius:6px;white-space:nowrap;transform:translateY(50%);';
        el.style.border = `2px solid ${BUCKETS[bucketOf(age)].color}`;
        markers.push(new markerLib.AdvancedMarkerElement({ map, position: s.label, content: el, zIndex: -1 }));
      }
    };
    draw();
    const listener = map.addListener('idle', draw);
    return () => {
      google.maps.event.removeListener(listener);
      clear();
    };
  }, [map, result, markerLib, today]);

  // 面を押したら「最後に配った日・何日前・件数」を出す
  useEffect(() => {
    if (!map || !result) return;
    const div = map.getDiv();
    let downAt = 0;
    const down = () => { downAt = Date.now(); };
    div.addEventListener('pointerdown', down, true);
    const listener = map.addListener('click', (e: google.maps.MapMouseEvent) => {
      if (!e.latLng || (downAt && Date.now() - downAt >= LONG_PRESS_MS)) return;
      const surface = surfaceAt(result.surfaces, e.latLng.lat(), e.latLng.lng());
      setPicked(surface ? { surface, from: result } : null);
    });
    return () => {
      google.maps.event.removeListener(listener);
      div.removeEventListener('pointerdown', down, true);
    };
  }, [map, result]);

  const toggle = () => {
    setPicked(null);
    onToggle();
  };

  // 面を作り直したら、前の説明は出さない
  const shown = picked && picked.from === result ? picked.surface : null;
  const shownAge = shown ? ageOf(shown, today) : null;

  return (
    <div className="absolute bottom-20 left-3 z-40 flex flex-col items-start gap-2">
      {shown && (
        <button
          onClick={() => setPicked(null)}
          className="bg-white rounded-xl shadow-lg px-3 py-2 text-left border-l-8"
          style={{ borderColor: BUCKETS[bucketOf(shownAge)].color }}
        >
          {shown.lastDay === null ? (
            <span className="block text-sm font-bold text-gray-800">まだ配っていない</span>
          ) : (
            <>
              <span className="block text-sm font-bold text-gray-800">{labelText(shownAge)}{bucketOf(shownAge) === 'old' ? '前' : ''}に配布</span>
              <span className="block text-xs text-gray-600">
                最後に配った日 {shown.firstDay === shown.lastDay ? '' : `${dayText(shown.firstDay!)}〜`}{dayText(shown.lastDay)}
              </span>
            </>
          )}
          <span className="block text-xs text-gray-600">このエリアの家 {shown.count}件 ✕</span>
        </button>
      )}
      {on && (
        <ul className="bg-white/95 rounded-xl shadow-lg px-2.5 py-1.5">
          {Object.entries(BUCKETS).map(([key, b]) => (
            <li key={key} className="flex items-center gap-1.5 text-[11px] font-bold text-gray-700 leading-5">
              <span className="w-3 h-3 rounded-sm" style={{ backgroundColor: b.color }} />
              {b.label}
            </li>
          ))}
        </ul>
      )}
      <button
        onClick={toggle}
        aria-pressed={on}
        className={`h-12 px-4 rounded-full shadow-lg text-xs font-bold active:scale-95 ${on ? 'bg-blue-500 text-white' : 'bg-white text-gray-600'}`}
      >
        配布の色 {!on ? 'OFF' : failed ? '失敗' : computed ? 'ON' : '計算中…'}
      </button>
    </div>
  );
}
