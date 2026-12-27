// 「今日の配布」の候補の一覧と、選ぶ前の地図。お客様の名前・住所・メモは出さない
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Map, AdvancedMarker } from '@vis.gl/react-google-maps';
import type { Property } from '../types';
import type { LatLng } from '../lib/route/graph';
import { requestSummary } from '../lib/route/client';
import { estimate, formatMinutes, formatMeters, type FlyerPlan } from '../lib/route/state';
import {
  cachedCandidates, fetchCandidates, prepare, distanceFrom, computedLabel, daysAgo, todayText, splitTitle,
  type CandidateData, type PreparedCandidate,
} from '../lib/route/candidates';
import { RedCounts } from './RedCounts';
import { RED_COLOR, YELLOW_COLOR } from '../lib/route/red';
import { centerOf } from '../lib/route/groups';
import { nameGroups } from '../lib/route/townNames';
import { useTowns } from '../lib/route/useTowns';

const MAP_ID = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string;

interface CandidateViewProps {
  properties: Property[];
  userName: string;
  userPosition: LatLng | null;
  current: FlyerPlan | null;          // 今あるリスト
  onChoose: (c: PreparedCandidate) => void;
  onContinue: () => void;             // 今あるリストの続き
  onBack: () => void;
  onInteract: () => void;             // 見ている間に勝手に画面が切り替わらないようにする
}

const shortDay = (day: string) => { const [, m, d] = day.split('-').map(Number); return `${m}/${d}`; };
const lastText = (c: PreparedCandidate) => (c.lastDay ? `最後に配った日 ${shortDay(c.lastDay)}（${daysAgo(c.lastDay)}日前）` : 'まだ配っていない家');
const distanceText = (pos: LatLng | null, c: PreparedCandidate) => {
  const d = distanceFrom(pos, c);
  return `${d.fromOffice ? '事務所' : '今いる場所'}から${formatMeters(d.meters)}`;
};

export function CandidateView({ properties, userName, userPosition, current, onChoose, onContinue, onBack, onInteract }: CandidateViewProps) {
  const [data, setData] = useState<CandidateData | null>(cachedCandidates);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [lengths, setLengths] = useState<Record<string, { meters: number; stops: LatLng[][]; skipped: number; redSkipped: number }>>({});
  const townOf = useTowns();

  const apply = useCallback((r: { data: CandidateData | null; offline: boolean }) => {
    setData(r.data); setOffline(r.offline); setLoading(false);
  }, []);
  useEffect(() => { fetchCandidates().then(apply); }, [apply]);
  const reload = () => { setLoading(true); fetchCandidates().then(apply); };

  const list = useMemo(() => (data ? prepare(data, properties, userName) : []), [data, properties, userName]);

  // 歩く距離は、残っている家を道路に沿ってスマホの中で計算し直す
  const shape = list.map((c) => `${c.key}:${c.pins.length}`).join('|');
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const c of list) {
        const r = c.pins.length ? await requestSummary(c.pins) : { groups: [], meters: [] };
        if (!alive) return;
        const meters = r.meters.reduce((s, m) => s + m, 0);
        // 配り漏れ（少ない所）の、まだ配る家の数
        const small = r.groups.filter((g) => g.small).flatMap((g) => g.members.map((i) => c.pins[i])).filter((p) => !p.doneToday);
        const skipped = small.length, redSkipped = small.filter((p) => p.red).length;
        setLengths((l) => ({ ...l, [`${c.key}:${c.pins.length}`]: { meters, stops: r.groups.filter((g) => !g.small).map((g) => g.members.map((i) => c.pins[i])), skipped, redSkipped } }));
      }
    })().catch(() => { /* 道路が読めないときは、朝の目安を出す */ });
    return () => { alive = false; };
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps

  const walkText = (c: PreparedCandidate) => {
    const known = lengths[`${c.key}:${c.pins.length}`];
    const meters = known?.meters ?? c.walk_km * 1000 * (c.pickIds.length / Math.max(1, c.ids.length));
    return `歩き約${formatMeters(meters)}・${formatMinutes(estimate(countOf(c), meters).minutes)}`;
  };
  const skippedOf = (c: PreparedCandidate) => lengths[`${c.key}:${c.pins.length}`]?.skipped ?? 0;
  const countOf = (c: PreparedCandidate) => c.left - skippedOf(c);
  // うち2か月以上空いた家（未配布も）。配り漏れと今日配った家は数えない
  const redOf = (c: PreparedCandidate) =>
    c.pins.filter((p) => p.red && !p.doneToday).length - (lengths[`${c.key}:${c.pins.length}`]?.redSkipped ?? 0);
  // 車を停める所が2か所以上あるときだけ出す
  const stopsText = (c: PreparedCandidate) => {
    const stops = lengths[`${c.key}:${c.pins.length}`]?.stops.length ?? 1;
    return stops > 1 ? `車で${stops}か所` : '';
  };
  // 停める所ごとの町の名前（地図の下の説明に出す）
  const stopNames = (c: PreparedCandidate) => {
    const stops = lengths[`${c.key}:${c.pins.length}`]?.stops;
    if (!townOf || !stops || stops.length < 2) return '';
    const names = nameGroups(stops.map((pins, i) => ({ key: String(i), center: centerOf(pins), towns: pins.map(townOf) })));
    return stops.map((pins, i) => `${names.get(String(i))} ${pins.length}件`).join(' ／ ');
  };
  const cityBadge = (title: string) => {
    const t = splitTitle(title);
    return t.city && (
      <span className={`inline-block text-[10px] font-bold rounded px-1.5 py-0.5 mr-1 align-middle ${t.priority ? 'bg-blue-100 text-blue-700' : 'bg-gray-200 text-gray-600'}`}>{t.city}</span>
    );
  };

  const label = data?.computed_at ? computedLabel(data.computed_at) : null;
  const preview = list.find((c) => c.key === previewKey) ?? null;
  const big = 'min-h-14 rounded-xl font-bold text-base active:scale-95 disabled:opacity-40';
  const header = (title: string, sub: string, back: () => void) => (
    <div className="bg-white shadow-sm px-2 py-2 flex items-center gap-2 z-10" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
      <button onClick={back} className="w-11 h-11 shrink-0 rounded-full bg-gray-100 text-gray-600 text-2xl font-bold" aria-label="戻る">‹</button>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold truncate">{title}</p>
        <p className="text-xs text-gray-500 truncate">{sub}</p>
      </div>
      <button onClick={reload} disabled={loading} className="h-11 px-3 shrink-0 rounded-full bg-gray-100 text-xs font-bold text-gray-600 disabled:opacity-50">更新</button>
    </div>
  );

  if (preview && preview.pins.length) {
    const lats = preview.pins.map((p) => p.lat), lngs = preview.pins.map((p) => p.lng);
    return (
      <div className="absolute inset-0 flex flex-col">
        {header(splitTitle(preview.title).towns, [splitTitle(preview.title).city, label?.text].filter(Boolean).join('・'), () => setPreviewKey(null))}
        <div className="flex-1 relative min-h-0">
          <Map
            key={preview.key}
            mapId={MAP_ID}
            defaultBounds={{ north: Math.max(...lats), south: Math.min(...lats), east: Math.max(...lngs), west: Math.min(...lngs), padding: 40 }}
            mapTypeId="hybrid"
            gestureHandling="greedy"
            disableDefaultUI={true}
            zoomControl={true}
            clickableIcons={false}
            style={{ width: '100%', height: '100%' }}
          >
            {preview.pins.map((p) => (
              <AdvancedMarker key={p.id} position={{ lat: p.lat, lng: p.lng }}>
                <div data-candidate-pin className={`w-2.5 h-2.5 rounded-full border border-white ${p.doneToday ? 'bg-gray-400' : ''}`} style={{ transform: 'translateY(50%)', background: p.doneToday ? undefined : p.red ? RED_COLOR : YELLOW_COLOR }} />
              </AdvancedMarker>
            ))}
            {userPosition && (
              <AdvancedMarker position={userPosition} zIndex={2000}>
                <div className="w-4 h-4 bg-blue-500 rounded-full border-2 border-white shadow-lg animate-pulse" style={{ transform: 'translateY(50%)' }} />
              </AdvancedMarker>
            )}
          </Map>
        </div>
        <div className="bg-white border-t border-gray-200 p-3 space-y-2 safe-bottom">
          <p className="text-lg font-bold">{countOf(preview)}件<span className="text-sm text-gray-500 ml-2">{walkText(preview)}</span></p>
          <p><RedCounts red={redOf(preview)} yellow={countOf(preview) - redOf(preview)} /></p>
          {skippedOf(preview) > 0 && <p className="text-xs font-bold text-gray-500">配り漏れ {skippedOf(preview)}件（次に回します）</p>}
          {stopsText(preview) && <p className="text-sm font-bold text-blue-700">{stopsText(preview)}に車を停めて回ります</p>}
          {stopNames(preview) && <p className="text-xs font-bold text-gray-700">{stopNames(preview)}</p>}
          <p className="text-xs text-gray-500">{lastText(preview)}・{distanceText(userPosition, preview)}・絶対無理{preview.ng}件（別）</p>
          {preview.others.length > 0 && <p className="text-xs font-bold text-orange-600">{preview.others.join('・')}さんが今日この辺りを選んでいます</p>}
          <button onClick={() => onChoose(preview)} disabled={!preview.left} className={`${big} w-full bg-blue-500 text-white`}>ここに決める</button>
        </div>
      </div>
    );
  }

  const open = list.filter((c) => c.left > 0);
  return (
    <div className="absolute inset-0 flex flex-col bg-gray-50">
      {header('今日の配布の候補', label?.text ?? '', onBack)}
      <div className="flex-1 overflow-y-auto p-3 space-y-2 safe-bottom">
        {offline && <p className="text-xs text-orange-600 font-bold">電波が無いため、前に読んだ候補を表示しています</p>}
        {label?.stale && (
          <p className="text-xs text-orange-700 font-bold bg-orange-50 rounded-lg p-2">
            古い候補です（Mac miniの朝の計算が動いていないかもしれません）。その後に配った家は外してあります。
          </p>
        )}
        {current && (
          <button onClick={onContinue} className={`${big} w-full bg-green-500 text-white px-3`}>
            {current.date === todayText() ? '今日のリストの続き' : `前回（${shortDay(current.date)}）の続き`}
          </button>
        )}
        {!open.length && (
          <p className="bg-white rounded-xl shadow-sm p-6 text-sm text-gray-500">
            {loading ? '読み込み中…'
              : offline && !data ? '電波が無く、前に読んだ候補もありません。電波のある所で「更新」を押してください。'
              : data?.reason ? `候補はありません。理由: ${data.reason}`
              : list.length ? '候補の家はすべて配り終えました。次の朝の計算で新しい候補が出ます。'
              : 'まだ候補が計算されていません。Mac miniで朝の計算が動くと出ます。急ぐときはOrcaで「今日どこに配る？」と聞いてください。'}
          </p>
        )}
        {open.map((c, i) => (
          <button
            key={c.key}
            data-candidate={c.key}
            onClick={() => { onInteract(); setPreviewKey(c.key); }}
            className="w-full text-left bg-white rounded-xl shadow-sm p-4 flex gap-3 active:bg-gray-100"
          >
            <span className={`w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-white font-bold ${c.nearlyDone ? 'bg-gray-400' : ''}`} style={c.nearlyDone ? undefined : redOf(c) * 2 >= countOf(c) ? { background: RED_COLOR } : { background: YELLOW_COLOR, color: '#111827' }}>{i + 1}</span>
            <span className="min-w-0">
              <span className="block text-base font-bold">{cityBadge(c.title)}{splitTitle(c.title).towns}</span>
              <span className="block text-sm font-bold text-gray-700">{countOf(c)}件・{walkText(c)}</span>
              <span className="block my-0.5"><RedCounts red={redOf(c)} yellow={countOf(c) - redOf(c)} /></span>
              {skippedOf(c) > 0 && <span className="block text-xs text-gray-500">配り漏れ {skippedOf(c)}件（次に回します）</span>}
              {stopsText(c) && <span className="block text-xs font-bold text-blue-700">{stopsText(c)}</span>}
              <span className="block text-xs text-gray-500">{lastText(c)}</span>
              <span className="block text-xs text-gray-500">{distanceText(userPosition, c)}・絶対無理{c.ng}件（別）</span>
              {c.nearlyDone && <span className="block text-xs font-bold text-gray-500">ほぼ配り終え</span>}
              {c.others.length > 0 && <span className="block text-xs font-bold text-orange-600">{c.others.join('・')}さんが今日選んでいます</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
