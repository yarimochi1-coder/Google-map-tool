// 赤（2か月以上）と黄色（1か月以上）の件数の札。色は地図の「配布の色」と同じ
import { RED_COLOR, YELLOW_COLOR } from '../lib/route/red';

const chip = 'inline-block rounded px-1.5 py-0.5 text-[11px] font-bold mr-1';

export function RedCounts({ red, yellow }: { red: number; yellow: number }) {
  return (
    <span>
      {red > 0 && <span className={`${chip} text-white`} style={{ background: RED_COLOR }}>2か月以上 {red}件</span>}
      {yellow > 0 && <span className={`${chip} text-gray-900`} style={{ background: YELLOW_COLOR }}>{red > 0 ? '足す分 ' : ''}1か月以上 {yellow}件</span>}
    </span>
  );
}
