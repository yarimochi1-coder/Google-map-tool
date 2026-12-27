// 道順の画面で家を足すときの欄。名前などの入力は求めない（後からふだんの地図で直せる）
import { useState } from 'react';
import { FlyerPicker } from './FlyerPicker';

export interface Existing { id: string; status: string; done: boolean; canEdit: boolean }

interface Props {
  existing: Existing | null;          // すぐ近くの、同じ家と思われるピン
  flyers: string[];
  onFlyers: (names: string[]) => void;
  busy: boolean;
  onAdd: (kind: 'distributed' | 'only' | 'completed') => void;
  onRecord: () => void;               // 前からあるピンに「配った」
  onComplete: () => void;             // 前からあるピンを塗装済みに
  onCancel: () => void;
}

const big = 'min-h-14 rounded-xl font-bold text-base active:scale-95 disabled:opacity-40';
const small = 'min-h-12 rounded-xl font-bold text-sm bg-gray-100 text-gray-700 active:bg-gray-200 disabled:opacity-40';
export const PAINTED_BUTTON = 'min-h-11 rounded-xl border-2 border-amber-500 bg-white px-3 text-sm font-bold text-amber-700 active:bg-amber-50 disabled:opacity-40';

export function AddHousePanel({ existing, flyers, onFlyers, busy, onAdd, onRecord, onComplete, onCancel }: Props) {
  const [another, setAnother] = useState(false);
  const warn = existing && !another;
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">仮のピンを指で動かして、家の上に合わせてください（地図の長押しでも移せます）。</p>
      <FlyerPicker active={flyers} onChange={onFlyers} />
      {warn ? (
        <>
          <p className="text-base font-bold text-red-600">
            この家にはもうピンがあります
            {existing.status === 'completed' ? '（塗装済み）' : existing.status === 'impossible' ? '（絶対無理）' : existing.done ? '（配布済み）' : ''}
          </p>
          {!existing.done && existing.status !== 'completed' && (
            <button onClick={onRecord} disabled={busy || !flyers.length} className={`${big} w-full ${existing.status === 'impossible' ? 'bg-gray-500' : 'bg-green-500'} text-white`}>
              ✓ このピンに「配った」
            </button>
          )}
          {existing.canEdit && existing.status !== 'completed' && (
            <button onClick={onComplete} disabled={busy} className={`${PAINTED_BUTTON} w-full`}>⭐ このピンを塗装済みにする</button>
          )}
          <button onClick={() => setAnother(true)} className={`${small} w-full`}>別の家なので、新しく足す</button>
        </>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_2fr] gap-2">
            <button onClick={() => onAdd('only')} disabled={busy} className={`${big} bg-gray-100 text-gray-600`}>足すだけ</button>
            <button onClick={() => onAdd('distributed')} disabled={busy || !flyers.length} className={`${big} bg-green-500 text-white`}>✓ 足して配った</button>
          </div>
          <button onClick={() => onAdd('completed')} disabled={busy} className={`${PAINTED_BUTTON} w-full`}>⭐ 塗装済みとして足す</button>
        </>
      )}
      <button onClick={onCancel} className={`${small} w-full`}>やめる</button>
    </div>
  );
}
