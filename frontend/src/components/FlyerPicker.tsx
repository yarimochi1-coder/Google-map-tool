// 道順の画面で、「配った」がどのチラシで記録されるかを出し、その場で選び直す
import { useState } from 'react';
import { loadFlyers } from './Settings';

export function FlyerPicker({ active, onChange }: { active: string[]; onChange: (names: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const all = [...new Set([...loadFlyers(), ...active])];
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`w-full min-h-10 rounded-lg px-3 py-1 text-left text-xs font-bold ${active.length ? 'bg-orange-50 text-orange-800' : 'bg-orange-500 text-white'}`}
      >
        {active.length ? `配布中: ${active.join('、')}` : '配るチラシが選ばれていません。押して選んでください'}
        <span className="ml-1">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-orange-200">
          {!all.length && <p className="p-3 text-xs text-gray-500">チラシがまだありません。設定の画面で追加してください。</p>}
          {all.map((name) => {
            const on = active.includes(name);
            return (
              <button
                key={name}
                role="checkbox"
                aria-checked={on}
                onClick={() => onChange(on ? active.filter((n) => n !== name) : [...active, name])}
                className={`w-full min-h-11 flex items-center gap-2 px-3 text-left text-sm border-b border-gray-100 ${on ? 'font-bold text-orange-700' : 'text-gray-700'}`}
              >
                <span className={`w-5 h-5 shrink-0 rounded border-2 flex items-center justify-center ${on ? 'bg-orange-500 border-orange-500 text-white' : 'border-gray-300'}`}>{on ? '✓' : ''}</span>
                {name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
