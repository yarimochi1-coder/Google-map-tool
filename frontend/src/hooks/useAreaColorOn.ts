import { useCallback, useState } from 'react';

const STORAGE_KEY = 'paint-map-area-color';

function load(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

// エリアの色分けのオン・オフ。次に開いた時も覚えておく
export function useAreaColorOn(): [boolean, () => void] {
  const [on, setOn] = useState(load);
  const toggle = useCallback(() => {
    setOn((prev) => {
      try {
        localStorage.setItem(STORAGE_KEY, prev ? '0' : '1');
      } catch {
        // 保存できない端末では、開いている間だけ覚える
      }
      return !prev;
    });
  }, []);
  return [on, toggle];
}
