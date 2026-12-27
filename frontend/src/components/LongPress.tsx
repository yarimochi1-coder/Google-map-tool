// 地図の長押しで、その場所を返す（指を動かしたら長押しにしない）。ふだんの地図の長押しと同じ決まり
import { useEffect, useRef } from 'react';
import { useMap } from '@vis.gl/react-google-maps';
import type { LatLng } from '../lib/route/graph';

const PRESS_MS = 600;
const MOVE_PX = 10;

export function LongPress({ onPress }: { onPress: (p: LatLng) => void }) {
  const map = useMap();
  const latest = useRef(onPress);
  useEffect(() => { latest.current = onPress; });
  useEffect(() => {
    if (!map) return;
    const overlay = new google.maps.OverlayView();
    overlay.onAdd = () => {};
    overlay.onRemove = () => {};
    overlay.draw = () => {};
    overlay.setMap(map);
    const div = map.getDiv();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start = { x: 0, y: 0 };
    const cancel = () => clearTimeout(timer);
    const down = (e: PointerEvent) => {
      cancel();
      if (!e.isPrimary || e.button > 0 || (e.target as Element).closest('[data-draft], button')) return;
      start = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => {
        const box = div.getBoundingClientRect();
        const at = overlay.getProjection()?.fromContainerPixelToLatLng(new google.maps.Point(start.x - box.left, start.y - box.top));
        if (at) latest.current({ lat: at.lat(), lng: at.lng() });
      }, PRESS_MS);
    };
    const move = (e: PointerEvent) => { if (!e.isPrimary || Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_PX) cancel(); };
    // 2本目の指（拡大の操作）が触れたら、長押しにしない
    const second = (e: TouchEvent) => { if (e.touches.length > 1) cancel(); };
    div.addEventListener('pointerdown', down, true);
    div.addEventListener('pointermove', move, true);
    div.addEventListener('pointerup', cancel, true);
    div.addEventListener('pointercancel', cancel, true);
    div.addEventListener('touchstart', second, true);
    const drag = map.addListener('dragstart', cancel);
    return () => {
      cancel(); drag.remove(); overlay.setMap(null);
      div.removeEventListener('pointerdown', down, true);
      div.removeEventListener('pointermove', move, true);
      div.removeEventListener('pointerup', cancel, true);
      div.removeEventListener('pointercancel', cancel, true);
      div.removeEventListener('touchstart', second, true);
    };
  }, [map]);
  return null;
}
