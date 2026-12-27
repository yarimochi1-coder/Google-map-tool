// 今日の配布の道順画面。お客様の名前・住所・メモはこの画面に出さない（担当者以外も開くため）
import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react';
import { APIProvider, Map, AdvancedMarker, useMap } from '@vis.gl/react-google-maps';
import type { Property, PropertyStatus } from '../types';
import { parseFlyers, serializeFlyers, isDistributedSince, isDistributedToday } from '../lib/flyerUtils';
import { getActiveFlyers, setActiveFlyers } from './Settings';
import { FlyerPicker } from './FlyerPicker';
import { RedCounts } from './RedCounts';
import { AddHousePanel, PAINTED_BUTTON } from './AddHousePanel';
import { LongPress } from './LongPress';
import { PropertyDetail } from './PropertyDetail';
import { isRedOn, redRank, RED_COLOR, YELLOW_COLOR } from '../lib/route/red';
import { toDay, todayDay } from '../lib/areaColor/dates';
import { metersBetween, type LatLng } from '../lib/route/graph';
import { centerOf, driveOrder } from '../lib/route/groups';
import { nameGroups, NO_TOWN } from '../lib/route/townNames';
import { TOWN_CREDIT } from '../lib/route/towns';
import { ROADS_VERSION } from '../lib/route/tiles';
import { useGoogleWalk } from '../lib/route/useGoogleWalk';
import { useTowns } from '../lib/route/useTowns';
import { requestRoute, requestSummary, requestMeasure, requestSection, setBlockedLines } from '../lib/route/client';
import { addBlocked, removeBlocked, fetchBlocked, cachedBlocked, type BlockedRoad } from '../lib/route/blocked';
import {
  fetchPlan, cachedPlan, choosePlan, loadState, saveState, estimate, formatMinutes, formatMeters,
  type FlyerPlan, type Saved,
} from '../lib/route/state';
import { todayText, splitTitle, type PreparedCandidate } from '../lib/route/candidates';
import { CandidateView } from './CandidateView';

const API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string;
const MAP_ID = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string;

const ROAD_CREDIT = '道路: 国土地理院ベクトルタイル提供実験（道路中心線）を加工して作成・© OpenStreetMap contributors';

interface Pin extends LatLng { id: string; done: boolean; red: boolean }
interface GroupView { key: string; far: boolean; small: boolean; pins: Pin[]; center: LatLng }

// 寄り道用: 今いる場所のこの範囲にある、リスト（今いる停める所）以外のピンも押せるようにする
const NEARBY_M = 150;
const LINE_TAP_PX = 18;                   // 道順の線からこれ以内を押したら、その道を選ぶ
const MENU_KEY = 'paint-map-route-menu'; // 下のメニューの開け閉めを覚える
const UNDO_MS = 6000;                     // 押した直後に「取り消す」を出しておく時間
const SUGGEST_M = 100;           // 組み直すとこれ以上短くなるときだけ提案する
const SNOOZE_MS = 10 * 60_000;   // 提案を閉じたら、しばらく出さない
const OVERLAP_PX = 28;  // 画面上でこれより近いピンは重なっているとみなし、選び直せるようにする
const SAME_HOUSE_M = 8; // 家を足すとき、これより近い所にあるピンは同じ家とみなして知らせる
const CAR_HINT_M = 500; // 次の家までの道のりがこれを超えるときは、車の移動をすすめる

interface RouteViewProps {
  properties: Property[];
  ownProperties: Property[]; // ふだんの地図で見えるピン（担当者ごとの決まりのまま）
  userPosition: LatLng | null;
  userName: string;
  onUpdate: (id: string, changes: Partial<Property>) => void;
  onAdd: (at: LatLng, status: PropertyStatus, flyerNames: string[]) => Promise<string>; // 新しいピンの id を返す
  onRemove: (id: string) => void;
  onUpdateStatus: (id: string, status: PropertyStatus) => void;
  onIncrementVisit: (id: string) => void;
  onClose: () => void;
}

/** 歩いている間に画面が消えないようにする（対応していない端末では何もしない） */
function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let closed = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const l = await navigator.wakeLock?.request('screen');
        if (closed) l?.release(); else lock = l ?? null;
      } catch { /* 省電力中などは取れない */ }
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', acquire);
      lock?.release().catch(() => {});
    };
  }, []);
}

function Line({ path, color, weight, opacity, z }: { path: LatLng[]; color: string; weight: number; opacity: number; z: number }) {
  const map = useMap();
  useEffect(() => {
    if (!map || path.length < 2) return;
    const line = new google.maps.Polyline({ map, path, strokeColor: color, strokeWeight: weight, strokeOpacity: opacity, zIndex: z, clickable: false });
    return () => line.setMap(null);
  }, [map, path, color, weight, opacity, z]);
  return null;
}

/** stamp が変わったときだけ、points が全部入るように地図を合わせる */
function Fit({ points, stamp }: { points: LatLng[]; stamp: string }) {
  const map = useMap();
  const latest = useRef(points);
  useEffect(() => { latest.current = points; });
  useEffect(() => {
    if (!map || !latest.current.length) return;
    const b = new google.maps.LatLngBounds();
    latest.current.forEach((p) => b.extend(p));
    map.fitBounds(b, 50);
    // 1点や数軒だけのときに寄りすぎないように
    const once = google.maps.event.addListenerOnce(map, 'idle', () => { if ((map.getZoom() ?? 0) > 19) map.setZoom(19); });
    return () => google.maps.event.removeListener(once);
  }, [map, stamp]);
  return null;
}

// 番号を出すのは次の数軒だけ（全部に出すと道の線が隠れる）
const NUMBERED = 10;
type PinState = 'next' | 'soon' | 'todo' | 'done' | 'skipped' | 'extra';
const PIN_CLASS: Record<PinState, string> = {
  next: 'w-10 h-10 text-base border-[4px] border-blue-600 ring-2 ring-white',
  soon: 'w-6 h-6 text-[11px] border-2 border-white',
  todo: 'w-3.5 h-3.5 border border-white',
  extra: 'w-4 h-4 bg-white border-[3px]',
  done: 'w-3.5 h-3.5 bg-gray-400 border border-white',
  skipped: 'w-6 h-6 text-[11px] bg-white text-gray-500 border-2 border-gray-400',
};

const PinMarker = memo(function PinMarker({ id, lat, lng, red, label, state, picked, onTap }: {
  id: string; lat: number; lng: number; red: boolean; label: string; state: PinState; picked: boolean; onTap: (id: string) => void;
}) {
  // 配る前の家は、赤（2か月以上）か黄色（1か月以上）で塗る
  const color = red ? RED_COLOR : YELLOW_COLOR;
  const paint = state === 'next' || state === 'soon' || state === 'todo' ? { background: color, color: red ? '#fff' : '#111827' }
    : state === 'extra' ? { borderColor: color } : {};
  const position = useMemo(() => ({ lat, lng }), [lat, lng]);
  return (
    <AdvancedMarker position={position} onClick={() => onTap(id)} zIndex={state === 'next' ? 1000 : state === 'soon' ? 20 : state === 'todo' ? 10 : 1}>
      <div data-pin={id} className={`rounded-full flex items-center justify-center font-bold shadow ${PIN_CLASS[state]} ${picked ? 'outline outline-4 outline-fuchsia-500' : ''}`} style={{ transform: 'translateY(50%)', ...paint }}>
        {state === 'done' || state === 'todo' || state === 'extra' ? '' : label}
      </div>
    </AdvancedMarker>
  );
});

/** 次の家が画面の外に出たら、地図を追いかける */
function Follow({ target }: { target: LatLng | null }) {
  const map = useMap();
  useEffect(() => {
    const bounds = map?.getBounds();
    if (map && target && bounds && !bounds.contains(target)) map.panTo(target);
  }, [map, target?.lat, target?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function HereButton({ position }: { position: LatLng | null }) {
  const map = useMap();
  return (
    <button
      onClick={() => { if (map && position) { map.panTo(position); map.setZoom(19); } }}
      disabled={!position}
      className="w-12 h-12 bg-white rounded-full shadow-lg text-xs font-bold text-blue-500 disabled:opacity-40"
    >現在地</button>
  );
}

function RouteScreen({ properties, ownProperties, userPosition, userName, onUpdate, onAdd, onRemove, onUpdateStatus, onIncrementVisit, onClose }: RouteViewProps) {
  useWakeLock();
  const [plan, setPlan] = useState<FlyerPlan | null>(() => cachedPlan(userName));
  // true=候補を見る / false=道順。null の間は、今日のリストがあるかで決める
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [saved, setSaved] = useState<Saved>(() => loadState(cachedPlan(userName)?.id ?? ''));
  const [summary, setSummary] = useState<{ planId?: string; shape: string; groups: { key: string; far: boolean; small: boolean; members: (LatLng & { id: string })[]; center: LatLng; meters: number }[] }>({ shape: '', groups: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tapped, setTapped] = useState<string | null>(null);
  const [goingBack, setGoingBack] = useState<{ lines: LatLng[]; meters: number } | null>(null);
  const [undo, setUndo] = useState<{ label: string; run: () => void } | null>(null);
  const [fitStamp, setFitStamp] = useState('open');
  const [showList, setShowList] = useState(false);
  const [peek, setPeek] = useState<string | null>(null); // 配り漏れを地図で見ている所（道順には触らない）
  const [openSmall, setOpenSmall] = useState(false);
  const [flyers, setFlyers] = useState(getActiveFlyers);
  const tapLock = useRef(0);
  const googleWalk = useGoogleWalk();
  const [googleProblem, setGoogleProblem] = useState('');
  const [roadTap, setRoadTap] = useState<number[] | null>(null); // 押した道の区間
  useEffect(() => {
    const use = (list: BlockedRoad[]) => setBlockedLines(list.map((r) => r.line));
    use(cachedBlocked());
    fetchBlocked().then(use);
  }, []);
  const [menuOpen, setMenuOpen] = useState(() => { try { return localStorage.getItem(MENU_KEY) === 'open'; } catch { return false; } });
  const [oldUndo, setOldUndo] = useState<object | null>(null); // 時間がたった「取り消す」。メニューの中だけに残す
  const [suggestion, setSuggestion] = useState<{ sig: string; meters: number } | null>(null);
  const [snoozed, setSnoozed] = useState(false);
  const [draft, setDraft] = useState<LatLng | null>(null); // 足そうとしている家（まだ保存していない）
  const [added, setAdded] = useState<string[]>([]);        // この画面で足した家。離れても地図に出す
  const [adding, setAdding] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null); // 「くわしく」で開いているピン
  const [moving, setMoving] = useState<{ id: string; lat: number; lng: number } | null>(null); // 位置を直している途中
  const [around, setAround] = useState<string[]>([]);           // 押した所で重なっているピン（近い順）
  const zoom = useRef(17);
  // 停める所の分け方は、最初に見た位置で固定する。位置を直したり削除したりしても、分け直して画面が飛ばないように
  const [snap, setSnap] = useState<{ planId: string; pins: globalThis.Map<string, Pin> }>({ planId: '', pins: new globalThis.Map() });

  const apply = useCallback((r: { plan: FlyerPlan | null; offline: boolean }) => {
    setPlan(r.plan);
    setOffline(r.offline);
    setSaved((s) => (s.planId === (r.plan?.id ?? '') ? s : loadState(r.plan?.id ?? '')));
    setLoading(false);
  }, []);
  const reload = () => { setLoading(true); fetchPlan(userName).then(apply); };
  useEffect(() => { fetchPlan(userName).then(apply); }, [apply, userName]);
  useEffect(() => { if (saved.planId) saveState(saved); }, [saved]);

  // 配布リストにあるピン。塗装済み・絶対無理になった家は出さない
  const { pins, listed, missing } = useMemo(() => {
    const byId = new globalThis.Map(properties.map((p) => [p.id, p]));
    const list: Pin[] = [];
    const listed: Pin[] = []; // 塗装済み・絶対無理も含む。停める所の分け方はこちらで決め、途中で状態を変えても崩れないようにする
    let missing = 0;
    for (const id of plan?.ids ?? []) {
      const p = byId.get(id);
      if (!p) { if (!saved.removed?.includes(id)) missing++; continue; }
      const red = isRedOn(p.flyer_name, p.flyer_distributed, toDay(plan!.date) ?? todayDay());
      const pin = { id, lat: p.lat, lng: p.lng, red, done: isDistributedSince(parseFlyers(p.flyer_name, p.flyer_distributed), plan!.date) };
      listed.push(pin);
      if (p.status !== 'completed' && p.status !== 'impossible') list.push(pin);
    }
    return { pins: list, listed, missing };
  }, [plan, properties, saved.removed]);

  if (plan && (snap.planId !== plan.id || listed.some((p) => !snap.pins.has(p.id)))) {
    const kept = snap.planId === plan.id ? snap.pins : new globalThis.Map<string, Pin>();
    setSnap({ planId: plan.id, pins: new globalThis.Map([...listed.map((p) => [p.id, p] as const), ...kept]) });
  }

  // 停める所の分け方は位置だけで決まる（配った・配っていないでは変わらない）
  const shape = [...snap.pins.values()].map((p) => `${p.id},${p.lat},${p.lng},${Number(p.red)}`).sort().join('|');
  // 道のりの計算が要るので、別のスレッドで分ける。分け終わるまでは一覧を出さない
  useEffect(() => {
    let alive = true;
    if (!shape) return;
    const sorted = shape.split('|').map((v) => { const [id, lat, lng, red] = v.split(','); return { id, lat: Number(lat), lng: Number(lng), red: red === '1' }; });
    requestSummary(sorted)
      .then((r) => {
        if (!alive) return;
        setSummary({
          planId: snap.planId,
          shape,
          groups: r.groups.map((g, i) => {
            const members = g.members.map((k) => sorted[k]);
            return { key: g.far ? 'far' : members.map((p) => p.id).sort()[0], far: g.far, small: g.small, members, center: centerOf(members), meters: r.meters[i] };
          }),
        });
      })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : '回る順を準備できませんでした'); });
    return () => { alive = false; };
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  // 分け直している間は、同じリストの前の分け方を出し続ける
  const membership = useMemo(() => (summary.planId === plan?.id ? summary.groups : []), [summary, plan?.id]);
  const grouping = shape !== '' && summary.shape !== shape;

  const groups: GroupView[] = useMemo(() => {
    const byId = new globalThis.Map(pins.map((p) => [p.id, p]));
    const order = (k: string) => { const i = saved.driveKeys.indexOf(k); return i < 0 ? 999 : i; };
    return membership
      .map((g) => ({ key: g.key, far: g.far, small: g.small, center: g.center, pins: g.members.map((m) => byId.get(m.id)).filter((p): p is Pin => !!p) }))
      .filter((g) => g.pins.length)
      .sort((a, b) => order(a.key) - order(b.key));
  }, [membership, pins, saved.driveKeys]);

  // 見出しは町の名前。停める所と配り漏れは、それぞれの中で同じ名前にならないようにする
  const townOf = useTowns();
  const names = useMemo(() => {
    const named = (small: boolean) => nameGroups(membership.filter((g) => g.small === small)
      .map((g) => ({ key: g.key, center: g.center, towns: g.members.map((m) => (townOf ? townOf(m) : '')) })));
    return new globalThis.Map([...named(false), ...named(true)]);
  }, [membership, townOf]);
  const nameOf = (key: string) => (townOf ? names.get(key) : undefined) ?? NO_TOWN;

  // 車で回る順は、最初に開いたときの場所から決めて固定する
  const near = membership.filter((g) => !g.small);
  // 赤い所が必ず先。同じ色どうしは移動が短くなる順（停める所が変わったか、赤が後ろに来ていたら決め直す）
  const redIds = new Set(pins.filter((p) => p.red).map((p) => p.id));
  const rankOf = (g: (typeof near)[number]) => redRank(g.members.map((m) => ({ red: redIds.has(m.id) })));
  const savedRanks = saved.driveKeys.map((k) => near.find((g) => g.key === k)).map((g) => (g ? rankOf(g) : -1));
  if (near.length && (saved.driveKeys.length !== near.length || savedRanks.some((r, i) => r < 0 || r < savedRanks[i - 1]))) {
    let from = userPosition ?? near[0].center;
    const keys: string[] = [];
    for (const rank of [0, 1, 2]) {
      const same = near.filter((g) => rankOf(g) === rank);
      if (!same.length) continue;
      const order = driveOrder(same.map((g) => g.center), from);
      keys.push(...order.map((i) => same[i].key));
      from = same[order[order.length - 1]].center;
    }
    setSaved({ ...saved, driveKeys: keys });
  }

  const lengthOf = (key: string) => membership.find((g) => g.key === key)?.meters;
  const stops = groups.filter((g) => !g.small);
  const smalls = groups.filter((g) => g.small);
  // 残りの件数には、飛ばした家と行かない家を入れない
  const isLeft = (p: Pin) => !p.done && !saved.skipped.includes(p.id) && !saved.excluded?.includes(p.id);
  const smallLeft = smalls.reduce((s, g) => s + g.pins.filter(isLeft).length, 0);
  // 車を停める所が1つだけなら、一覧を挟まずに地図へ進む
  const single = stops.length === 1;

  const peeked = smalls.find((g) => g.key === peek) ?? null;
  // 削除などで停める所の目印が変わっても、道順の続きがある所に戻る
  const current = stops.find((g) => g.key === saved.groupKey)
    ?? (saved.groupKey ? stops.find((g) => g.pins.some((p) => saved.route?.ids.includes(p.id))) : undefined);
  const group = peeked ?? (showList ? null : single ? stops[0] : current ?? null);
  const skipped = new Set(saved.skipped);
  const excluded = new Set(saved.excluded ?? []);
  const byId = new globalThis.Map((group?.pins ?? []).map((p) => [p.id, p]));
  const route = peeked ? null : saved.route;

  // 番号は道順の順。次の家は、まだ配っても飛ばしてもいない最初の家
  const nextIndex = route ? route.ids.findIndex((id) => byId.get(id)?.done === false && !skipped.has(id) && !excluded.has(id)) : -1;
  const next = route && nextIndex >= 0 ? byId.get(route.ids[nextIndex])! : null;
  const remaining = group?.pins.filter((p) => !p.done && !skipped.has(p.id) && !excluded.has(p.id)) ?? [];
  const todo = remaining; // 組み直すときも、飛ばした家は入れない（「戻す」を押した時だけ戻る）
  const remainingMeters = route && nextIndex >= 0 ? route.legs.slice(nextIndex).reduce((s, l) => s + l.meters, 0) : 0;
  const skippedHere = group?.pins.filter((p) => skipped.has(p.id) && !excluded.has(p.id) && !p.done) ?? [];
  const excludedHere = group?.pins.filter((p) => excluded.has(p.id) && !p.done) ?? [];
  // 組み直しの出発点。位置が取れないときは、最後に配った家
  const from = userPosition ?? saved.last ?? saved.car;
  // 取り消しなどで、道順に入っていない家が残ったとき
  const unplanned = !next && route !== null && remaining.some((p) => !route.ids.includes(p.id));

  // 順番が合わなくなったら、組み直しを提案する（押すまで順番は変えない）
  const closer = from && next ? remaining.filter((p) => metersBetween(from, p) < metersBetween(from, next)).length : 0;
  const sig = route && next && saved.car && from && !snoozed && (skippedHere.length > 0 || closer >= 2)
    ? `${route.meters}:${todo.map((p) => p.id).join()}:${skippedHere.length}:${Math.round(from.lat * 2000)},${Math.round(from.lng * 2000)}` : '';
  useEffect(() => {
    if (!sig) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const car = saved.car!;
        const fresh = await requestRoute(from!, todo, car);
        const byIds = new globalThis.Map(todo.map((p) => [p.id, p]));
        const ordered = (ids: string[]) => ids.map((id) => byIds.get(id)!);
        const now = await requestMeasure([from!, ...ordered(route!.ids.filter((id) => byIds.has(id))), car]);
        const after = await requestMeasure([from!, ...ordered(fresh.ids), car]);
        if (alive) setSuggestion({ sig, meters: now - after });
      } catch { /* 提案は出さないだけ */ }
    }, 1200);
    return () => { alive = false; clearTimeout(timer); };
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggested = sig && suggestion?.sig === sig && suggestion.meters >= SUGGEST_M ? suggestion.meters : 0;
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setOldUndo(undo), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    if (!snoozed) return;
    const timer = setTimeout(() => setSnoozed(false), SNOOZE_MS);
    return () => clearTimeout(timer);
  }, [snoozed]);

  /** start から残りを回って car で終わる道順を作り直す。first があれば、その家を先頭にする */
  const replan = async (start: LatLng, car: LatLng, stops: Pin[], first?: Pin) => {
    setBusy(true); setError(''); setGoingBack(null); setTapped(null); setUndo(null);
    try {
      const rest = first ? stops.filter((p) => p.id !== first.id) : stops;
      const r = await requestRoute(first ?? start, rest, car);
      let { ids, legs, meters } = r;
      if (first) {
        const head = await requestRoute(start, [], first);
        ids = [first.id, ...ids];
        legs = [head.legs[0], ...legs];
        meters += head.legs[0].meters;
      }
      if (!r.roadsOk) setError('道路のデータを読み込めなかったので、直線の所があります');
      setSaved((s) => ({ ...s, car, route: { ids, legs, meters, roads: ROADS_VERSION } }));
      setFitStamp(`route-${Date.now()}`);
      // まず端末の道で出し、Google の徒歩ルートが取れたら線と距離を差し替える（順番は変えない）
      const byIds = new globalThis.Map([...rest, ...(first ? [first] : [])].map((p) => [p.id, p]));
      const at = ({ lat, lng }: LatLng) => ({ lat, lng });
      const walked = [start, ...ids.map((id) => byIds.get(id)!), car].map(at);
      googleWalk?.(walked, legs)?.then(({ legs: found, problem }) => {
        setGoogleProblem(problem);
        setSaved((s) => (s.route && s.route.ids.join() === ids.join()
          ? { ...s, route: { ...s.route, legs: found, meters: found.reduce((sum, l) => sum + l.meters, 0), google: problem === '' } } : s));
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '道順を作れませんでした');
    } finally {
      setBusy(false);
    }
  };

  const openGroup = (key: string) => {
    setSaved((s) => (s.groupKey === key ? s : { ...s, groupKey: key, car: null, route: null }));
    setShowList(false);
    setGoingBack(null); setTapped(null); setUndo(null); setError('');
    setFitStamp(`group-${key}-${Date.now()}`);
  };
  const closeGroup = () => { setShowList(true); setGoingBack(null); setTapped(null); setUndo(null); };

  const park = () => {
    if (!userPosition) { setError('現在地が分かりません。位置情報を許可してください'); return; }
    replan(userPosition, userPosition, todo);
  };

  const record = (pin: Pin) => {
    // 押した直後の連打で次の家まで記録しないようにする
    if (Date.now() - tapLock.current < 700) return;
    const property = properties.find((p) => p.id === pin.id);
    if (!property) return;
    if (!flyers.length) { setError('下の欄で、配るチラシを選んでください'); return; }
    tapLock.current = Date.now();
    setSaved((s) => ({ ...s, last: { lat: pin.lat, lng: pin.lng } }));
    const entries = parseFlyers(property.flyer_name, property.flyer_distributed);
    const now = new Date().toLocaleString('ja-JP');
    const added = flyers.filter((f) => !isDistributedToday(entries, f)).map((name) => ({ name, date: now }));
    if (added.length) onUpdate(pin.id, serializeFlyers([...entries, ...added]));
    setTapped(null); setError('');
    setUndo({
      label: '配った を取り消す',
      run: () => {
        const back = serializeFlyers(entries);
        // 空文字はサーバーで上書きされないため、全部なくなるときは空の一覧を送る
        onUpdate(pin.id, entries.length ? back : { ...back, flyer_name: '[]' });
      },
    });
  };

  // ふだんの地図で見えるピンだけ、状態を変えられる（担当者ごとの決まりに合わせる）
  const canEdit = (id: string) => ownProperties.some((p) => p.id === id);

  /** 塗装済み（施工済み）にする。配った記録・メモ・写真はそのまま */
  const complete = (id: string) => {
    if (Date.now() - tapLock.current < 700) return;
    const property = properties.find((p) => p.id === id);
    if (!property) return;
    tapLock.current = Date.now();
    const before = property.status || 'absent';
    onUpdate(id, { status: 'completed' });
    setTapped(null); setError('');
    setUndo({ label: '塗装済み を取り消す', run: () => onUpdate(id, { status: before }) });
  };

  // 同じ家と思われる、前からのピン（いちばん近いもの）
  let existing: Property | null = null;
  if (draft) {
    let best = SAME_HOUSE_M;
    for (const p of properties) { const d = metersBetween(draft, p); if (d <= best) { best = d; existing = p; } }
  }
  const startDraft = (at: LatLng) => { setDraft(at); setTapped(null); setError(''); };

  const startMove = (pin: Pin) => { setMoving({ id: pin.id, lat: pin.lat, lng: pin.lng }); setTapped(null); setError(''); };
  const applyMove = () => {
    const property = moving && properties.find((p) => p.id === moving.id);
    if (!moving || !property) { setMoving(null); return; }
    const before = { lat: property.lat, lng: property.lng };
    onUpdate(moving.id, { lat: moving.lat, lng: moving.lng });
    setUndo({ label: '位置の直し を取り消す', run: () => onUpdate(moving.id, before) });
    setMoving(null);
  };
  // 詳細を閉じたら、押した家の欄も閉じて道順の続きに戻る
  const closeDetail = () => { setDetailId(null); setTapped(null); };
  const detail = detailId && canEdit(detailId) ? properties.find((p) => p.id === detailId) ?? null : null;
  const remove = (id: string) => {
    onRemove(id);
    setSaved((s) => ({ ...s, removed: [...(s.removed ?? []), id] }));
    setDetailId(null); setTapped(null); setUndo(null);
  };

  /** 道順の線を押したら、その区間を選ぶ */
  const tapLine = async (at: LatLng, lines: LatLng[]) => {
    if (!route || draft || moving || tapped) return;
    const reach = (156543 * Math.cos((at.lat * Math.PI) / 180) / 2 ** zoom.current) * LINE_TAP_PX;
    const kx = Math.cos((at.lat * Math.PI) / 180) * 111_000, ky = 111_000;
    const near = lines.some((b, i) => {
      if (!i) return false;
      const a = lines[i - 1], vx = (b.lng - a.lng) * kx, vy = (b.lat - a.lat) * ky;
      const t = Math.max(0, Math.min(1, ((at.lng - a.lng) * kx * vx + (at.lat - a.lat) * ky * vy) / (vx * vx + vy * vy || 1)));
      return Math.hypot((at.lng - a.lng) * kx - t * vx, (at.lat - a.lat) * ky - t * vy) <= reach;
    });
    setRoadTap(near ? await requestSection(at).catch(() => null) : null);
  };
  const block = async () => {
    if (!roadTap || !from || !saved.car) return;
    const list = addBlocked(roadTap, userName);
    const id = list[list.length - 1].id;
    setBlockedLines(list.map((r) => r.line));
    setRoadTap(null);
    const redo = () => replan(from, saved.car!, todo);
    await redo();
    setUndo({ label: '通れない道 を取り消す', run: () => { setBlockedLines(removeBlocked(id, userName).map((r) => r.line)); redo(); } });
  };

  const addHouse = async (kind: 'distributed' | 'only' | 'completed') => {
    if (!draft || adding) return;
    setAdding(true);
    try {
      const id = await onAdd(draft, kind === 'completed' ? 'completed' : 'absent', kind === 'distributed' ? flyers : []);
      tapLock.current = Date.now();
      setAdded((v) => [...v, id]);
      setDraft(null);
      setUndo({ label: '足した家 を取り消す', run: () => { onRemove(id); setAdded((v) => v.filter((x) => x !== id)); } });
    } catch {
      setError('足せませんでした。もう一度押してください');
    } finally {
      setAdding(false);
    }
  };

  const skip = (pin: Pin) => {
    setSaved((s) => ({ ...s, skipped: [...s.skipped, pin.id] }));
    setTapped(null);
    setUndo({ label: '飛ばす を取り消す', run: () => setSaved((s) => ({ ...s, skipped: s.skipped.filter((id) => id !== pin.id) })) });
  };

  const restoreSkipped = () => {
    if (!saved.car || !userPosition) return;
    const ids = new Set(skippedHere.map((p) => p.id));
    setSaved((s) => ({ ...s, skipped: s.skipped.filter((id) => !ids.has(id)) }));
    replan(userPosition, saved.car, [...remaining, ...skippedHere]);
  };

  /** 飛ばした1軒を戻して、道順に入れ直す */
  const restore = (pin: Pin) => {
    setSaved((s) => ({ ...s, skipped: s.skipped.filter((id) => id !== pin.id) }));
    setTapped(null);
    if (from && saved.car && route) replan(from, saved.car, [...remaining, pin]);
  };

  /** 今いる場所から、残り（飛ばした家を除く）で組み直す。直後は元の順番に戻せる */
  const reorder = async () => {
    if (!from || !saved.car || !route) return;
    const before = { route, skipped: saved.skipped };
    await replan(from, saved.car, todo);
    setUndo({ label: '元の順番に戻す', run: () => { setSaved((s) => ({ ...s, ...before })); setFitStamp(`back-to-${Date.now()}`); } });
  };

  const exclude = (pin: Pin) => {
    setSaved((s) => ({ ...s, excluded: [...(s.excluded ?? []), pin.id] }));
    setTapped(null);
    setUndo({ label: '行かない を取り消す', run: () => setSaved((s) => ({ ...s, excluded: (s.excluded ?? []).filter((id) => id !== pin.id) })) });
  };
  const includeAll = () => {
    const ids = new Set(excludedHere.map((p) => p.id));
    setSaved((s) => ({ ...s, excluded: (s.excluded ?? []).filter((id) => !ids.has(id)) }));
  };

  const backToCar = async () => {
    if (!saved.car || !userPosition) { setError('現在地が分かりません'); return; }
    setBusy(true); setError('');
    try {
      const r = await requestRoute(userPosition, [], saved.car);
      setGoingBack({ lines: r.legs.flatMap((l) => l.line), meters: r.meters });
      setFitStamp(`back-${Date.now()}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '道順を作れませんでした');
    } finally {
      setBusy(false);
    }
  };


  // 寄り道の相手: 今いる場所の近くの、今の停める所以外の家（リストの別の停める所と、リスト外の自分に見えるピン）
  const extras: Pin[] = [];
  if (group) {
    const inList = new Set(listed.map((p) => p.id));
    const near = (p: LatLng) => !!userPosition && metersBetween(userPosition, p) <= NEARBY_M;
    for (const p of pins) if (!byId.has(p.id) && near(p)) extras.push(p);
    for (const p of ownProperties) {
      if (inList.has(p.id) || p.status === 'completed' || p.status === 'impossible' || !(added.includes(p.id) || near(p))) continue;
      extras.push({ id: p.id, lat: p.lat, lng: p.lng, red: isRedOn(p.flyer_name, p.flyer_distributed, toDay(plan!.date) ?? todayDay()), done: isDistributedSince(parseFlyers(p.flyer_name, p.flyer_distributed), plan!.date) });
    }
  }
  const otherName = (id: string) => {
    const other = groups.find((g) => g.pins.some((p) => p.id === id));
    return other ? `${nameOf(other.key)}の家` : '今日のリスト外';
  };
  const shown = [...(group?.pins ?? []), ...extras];
  const tappedPin = tapped ? shown.find((p) => p.id === tapped) : null;
  // ピンが重なっている所は、押したピンに近い順に選び直せるようにする
  const onTapPin = (id: string) => {
    const at = shown.find((p) => p.id === id);
    if (!at || draft || moving) return;
    const reach = (156543 * Math.cos((at.lat * Math.PI) / 180) / 2 ** zoom.current) * OVERLAP_PX;
    setAround(shown.filter((p) => metersBetween(at, p) <= reach).sort((a, b) => metersBetween(at, a) - metersBetween(at, b)).map((p) => p.id));
    setTapped(id);
  };
  const numberOf = new globalThis.Map((route?.ids ?? []).map((id, i) => [id, i + 1]));

  // 線は道順か次の家が変わったときだけ引き直す（現在地が動くたびには引き直さない）
  const restLine = useMemo(() => (route && nextIndex >= 0 ? route.legs.slice(nextIndex + 1).flatMap((l) => l.line) : []), [route, nextIndex]);
  const nextLine = useMemo(() => (route && nextIndex >= 0 ? route.legs[nextIndex].line : []), [route, nextIndex]);
  const roadLine = useMemo(() => (roadTap ? roadTap.flatMap((v, i) => (i % 2 ? [] : [{ lat: v / 1e5, lng: roadTap[i + 1] / 1e5 }])) : []), [roadTap]);
  const finished = route !== null && nextIndex < 0 && !unplanned;
  const homeLine = useMemo(
    () => goingBack?.lines ?? (finished ? route.legs[route.legs.length - 1]?.line ?? [] : []),
    [goingBack, route, finished],
  );
  // これから回る数軒
  const soon = new Set((route && nextIndex >= 0 ? route.ids.slice(nextIndex) : []).filter((id) => byId.get(id)?.done === false && !skipped.has(id) && !excluded.has(id)).slice(0, NUMBERED));
  // 道順を作った直後は手前の数軒に寄せ、「全体」を押すと全部を出す
  // 配り漏れを見ている時は、車の位置を入れると遠くまで引いてしまうので、家だけに合わせる
  const all = [...(group?.pins ?? []).filter((p) => !p.done), ...(saved.car && !peeked ? [saved.car] : [])];
  const fitPoints = goingBack ? goingBack.lines
    : fitStamp.startsWith('route-') && soon.size ? [...[...soon].map((id) => byId.get(id)!), ...(userPosition && metersBetween(userPosition, next!) < 300 ? [userPosition] : [])]
    : all;

  const header = (title: string, sub: string, back: () => void) => (
    <div className="bg-white shadow-sm px-2 py-2 flex items-center gap-2 z-10" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
      <button onClick={back} className="w-11 h-11 shrink-0 rounded-full bg-gray-100 text-gray-600 text-2xl font-bold" aria-label="戻る">‹</button>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold truncate">{title}</p>
        <p className="text-xs text-gray-500 truncate">{sub}</p>
      </div>
      {plan && <button onClick={onClose} className="h-11 px-3 shrink-0 rounded-full bg-gray-100 text-xs font-bold text-gray-600">家を<br />足す</button>}
      <button onClick={reload} disabled={loading} className="h-11 px-3 shrink-0 rounded-full bg-gray-100 text-xs font-bold text-gray-600 disabled:opacity-50">更新</button>
    </div>
  );
  const big = 'min-h-14 rounded-xl font-bold text-base active:scale-95 disabled:opacity-40';
  const small = 'min-h-12 rounded-xl font-bold text-sm bg-gray-100 text-gray-700 active:bg-gray-200 disabled:opacity-40';

  if (choosing ?? (!plan || plan.date !== todayText())) {
    const choose = (c: PreparedCandidate) => {
      // 今のリストと同じ所なら、車の位置や道順を残して続きにする
      const now = new Set(plan?.date === todayText() ? plan.ids : []);
      const same = now.size > 0 && c.pickIds.every((id) => now.has(id)) && now.size <= c.pickIds.length * 1.1;
      if (!same) {
        const { plan: chosen, sent } = choosePlan(userName, c.title, c.pickIds);
        setPlan(chosen);
        setSaved(loadState(chosen.id));
        setShowList(false); setGoingBack(null); setTapped(null); setUndo(null); setError('');
        sent.then((ok) => setOffline(!ok));
      }
      setChoosing(false);
    };
    return (
      <CandidateView
        properties={properties}
        userName={userName}
        userPosition={userPosition}
        current={plan}
        onChoose={choose}
        onContinue={() => setChoosing(false)}
        onBack={plan?.date === todayText() && choosing ? () => setChoosing(false) : onClose}
        onInteract={() => setChoosing(true)}
      />
    );
  }

  const flyerPicker = <FlyerPicker active={flyers} onChange={(names) => { setActiveFlyers(names); setFlyers(names); setError(''); }} />;
  const toggleMenu = () => {
    setMenuOpen((v) => !v);
    try { localStorage.setItem(MENU_KEY, menuOpen ? 'closed' : 'open'); } catch { /* 覚えられなくても動く */ }
  };

  if (!group) {
    const counted = stops.reduce((s, g) => s + g.pins.length, 0);
    const left = stops.reduce((s, g) => s + g.pins.filter(isLeft).length, 0);
    const walk = stops;
    const known = walk.every((g) => lengthOf(g.key) !== undefined);
    const meters = walk.reduce((s, g) => s + (lengthOf(g.key) ?? 0), 0);
    const total = walk.length && known ? estimate(walk.reduce((s, g) => s + g.pins.length, 0), meters) : null;
    return (
      <div className="absolute inset-0 flex flex-col bg-gray-50">
        {header('今日の配布', plan ? `${plan.date} ${splitTitle(plan.title).towns}` : '', onClose)}
        <div className="flex-1 overflow-y-auto p-3 space-y-2 safe-bottom">
          {offline && <p className="text-xs text-orange-600 font-bold">電波が無いため、端末に控えたリストを表示しています（つながると送ります）</p>}
          {plan && (
            <div className="bg-white rounded-xl shadow-sm p-4">
              <p className="text-2xl font-bold">残り {grouping ? '…' : left}<span className="text-sm text-gray-500">／{grouping ? '…' : counted}件</span></p>
              {total && <p className="text-xs text-gray-500 mt-1">歩き合計 約{formatMeters(meters)}・{formatMinutes(total.minutes)}（車の移動と配り漏れを除く）</p>}
              {missing > 0 && <p className="text-xs text-orange-600 mt-1">この端末にまだ無いピン {missing}件（同期を待って「更新」）</p>}
            </div>
          )}
          <button onClick={() => setChoosing(true)} className="w-full min-h-12 rounded-xl font-bold text-sm bg-white text-blue-600 shadow-sm active:bg-gray-100">別の候補を見る</button>
          {grouping && <p className="text-center text-sm font-bold text-blue-500 py-4">回る順を準備しています…</p>}
          {stops.map((g, i) => {
            const rest = g.pins.filter(isLeft).length;
            const len = lengthOf(g.key);
            const e = len !== undefined ? estimate(g.pins.length, len) : null;
            return (
              <button key={g.key} onClick={() => openGroup(g.key)} className="w-full text-left bg-white rounded-xl shadow-sm p-4 flex items-center gap-3 active:bg-gray-100">
                <span className={`w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-white font-bold ${rest === 0 ? 'bg-gray-400' : ''}`} style={rest === 0 ? undefined : redRank(g.pins) < 2 ? { background: RED_COLOR } : { background: YELLOW_COLOR, color: '#111827' }}>
                  {rest === 0 ? '✓' : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-base font-bold">{nameOf(g.key)}</span>
                  <span className="block text-sm font-bold text-gray-700">残り{rest}件</span>
                  <span className="block my-0.5"><RedCounts red={g.pins.filter((p) => p.red && isLeft(p)).length} yellow={g.pins.filter((p) => !p.red && isLeft(p)).length} /></span>
                  <span className="block text-xs text-gray-500">
                    {e ? `全${g.pins.length}件・歩き${formatMeters(len!)}・${formatMinutes(e.minutes)}` : `全${g.pins.length}件・距離を計算中…`}
                    {e?.sparse && <span className="text-orange-600 font-bold">・家が離れています</span>}
                  </span>
                </span>
              </button>
            );
          })}
          {smalls.length > 0 && (
            <div className="bg-white rounded-xl shadow-sm p-2">
              <button onClick={() => setOpenSmall((v) => !v)} className="w-full min-h-12 text-left px-2 text-sm font-bold text-gray-500">
                {openSmall ? '▾' : '▸'} 配り漏れ {smallLeft}件（次に回します）
              </button>
              {openSmall && smalls.map((g) => (
                <button key={g.key} data-leftover onClick={() => { setPeek(g.key); setTapped(null); setUndo(null); setError(''); setFitStamp(`peek-${g.key}-${Date.now()}`); }}
                  className="w-full min-h-12 text-left px-3 border-t border-gray-100 text-sm text-gray-600 active:bg-gray-100">
                  {g.far ? `離れた家（${nameOf(g.key)}）` : nameOf(g.key)} {g.pins.filter(isLeft).length}件・地図で見る ›
                </button>
              ))}
            </div>
          )}
          <p className="text-[10px] text-gray-400 text-center pt-2">{ROAD_CREDIT}<br />{TOWN_CREDIT}</p>
        </div>
      </div>
    );
  }

  const number = stops.findIndex((g) => g.key === group.key) + 1;
  const time = estimate(remaining.length, group.far ? 0 : remainingMeters);
  const nextGroup = stops.find((g) => g.key !== group.key && g.pins.some(isLeft));

  return (
    <div className="absolute inset-0 flex flex-col">
      {header(
        peeked ? `配り漏れ：${nameOf(group.key)}` : townOf ? `${single ? '' : `${number}. `}${nameOf(group.key)}` : splitTitle(plan?.title ?? '今日の配布').towns,
        `残り${remaining.length}件${next ? `・${formatMeters(remainingMeters)}・${formatMinutes(time.minutes)}` : ''}`,
        peeked ? () => { setPeek(null); setShowList(true); setOpenSmall(true); } : single ? onClose : closeGroup,
      )}
      <div className="flex-1 relative min-h-0">
        <Map
          mapId={MAP_ID}
          defaultCenter={group.center}
          defaultZoom={17}
          mapTypeId="hybrid"
          gestureHandling="greedy"
          disableDefaultUI={true}
          clickableIcons={false}
          onCameraChanged={(e) => { zoom.current = e.detail.zoom; }}
          onClick={(e) => { if (e.detail.latLng) tapLine(e.detail.latLng, goingBack ? goingBack.lines : [...nextLine, ...restLine, ...homeLine]); }}
          style={{ width: '100%', height: '100%' }}
        >
          <Markers pins={group.pins.filter((p) => p.id !== moving?.id)} extras={extras.filter((p) => p.id !== moving?.id)} picked={tappedPin?.id} soon={soon} skipped={skipped} excluded={excluded} nextId={next?.id} numberOf={numberOf} onTap={onTapPin} car={peeked ? null : saved.car} user={userPosition} />
          <LongPress onPress={(at) => (moving ? setMoving({ id: moving.id, ...at }) : startDraft(at))} />
          {moving && (
            <AdvancedMarker position={moving} draggable onDragEnd={(e) => { if (e.latLng) setMoving({ id: moving.id, lat: e.latLng.lat(), lng: e.latLng.lng() }); }} zIndex={3000}>
              <div data-draft className="w-12 h-12 rounded-full bg-white border-4 border-blue-600 text-blue-600 text-2xl font-bold flex items-center justify-center shadow-xl">✥</div>
            </AdvancedMarker>
          )}
          {draft && (
            <AdvancedMarker position={draft} draggable onDragEnd={(e) => { if (e.latLng) setDraft({ lat: e.latLng.lat(), lng: e.latLng.lng() }); }} zIndex={3000}>
              <div data-draft className="w-12 h-12 rounded-full bg-white border-4 border-fuchsia-600 text-fuchsia-600 text-3xl font-bold flex items-center justify-center shadow-xl">＋</div>
            </AdvancedMarker>
          )}
          {!draft && !moving && <AddHereButton position={userPosition} onPress={startDraft} />}
        </Map>
        <Fit points={fitPoints} stamp={fitStamp} />
        {!goingBack && <Follow target={next} />}
        {!goingBack && <Line path={restLine} color="#2196F3" weight={4} opacity={0.75} z={1} />}
        {!goingBack && <Line path={nextLine} color="#FF9800" weight={7} opacity={1} z={3} />}
        {roadLine.length > 0 && <Line path={roadLine} color="#dc2626" weight={10} opacity={0.9} z={4} />}
        <Line path={homeLine} color="#4CAF50" weight={6} opacity={1} z={2} />
        <p className="absolute left-1 top-1 text-[9px] text-white/90 bg-black/40 rounded px-1 pointer-events-none">{ROAD_CREDIT}</p>
        <div className="absolute right-3 bottom-6 flex flex-col gap-2">
          <button onClick={() => setFitStamp(`all-${Date.now()}`)} className="w-12 h-12 bg-white rounded-full shadow-lg text-xs font-bold text-gray-600">全体</button>
          <HereButton position={userPosition} />
        </div>
      </div>

      <div className="bg-white border-t border-gray-200 p-3 space-y-2 safe-bottom">
        {error && <p className="text-xs text-red-600 font-bold">{error}</p>}
        {roadTap ? (
          <div className="space-y-2">
            <p className="text-sm font-bold">赤い線の道を「通れない道」にして、並べ直しますか？（全員の道順から外れます）</p>
            <div className="grid grid-cols-[1fr_2fr] gap-2">
              <button onClick={() => setRoadTap(null)} className={`${big} bg-gray-100 text-gray-600`}>やめる</button>
              <button onClick={block} disabled={busy || !from} className={`${big} bg-red-600 text-white`}>この道は通れない</button>
            </div>
          </div>
        ) : moving ? (
          <div className="space-y-2">
            <p className="text-xs text-gray-500">ピンを指で動かして、正しい家の上に合わせてください（地図の長押しでも移せます）。</p>
            <div className="grid grid-cols-[1fr_2fr] gap-2">
              <button onClick={() => setMoving(null)} className={`${big} bg-gray-100 text-gray-600`}>やめる</button>
              <button onClick={applyMove} className={`${big} bg-blue-500 text-white`}>この位置にする</button>
            </div>
          </div>
        ) : draft ? (
          <AddHousePanel
            key={existing?.id ?? 'new'}
            existing={existing && {
              id: existing.id, status: existing.status, canEdit: canEdit(existing.id),
              done: isDistributedSince(parseFlyers(existing.flyer_name, existing.flyer_distributed), plan!.date),
            }}
            flyers={flyers}
            onFlyers={(names) => { setActiveFlyers(names); setFlyers(names); setError(''); }}
            busy={adding}
            onAdd={addHouse}
            onRecord={() => { record({ id: existing!.id, lat: existing!.lat, lng: existing!.lng, red: false, done: false }); setDraft(null); }}
            onComplete={() => { complete(existing!.id); setDraft(null); }}
            onCancel={() => setDraft(null)}
          />
        ) : tappedPin ? (
          <div className="space-y-2 rounded-xl border border-blue-300 bg-blue-50 p-2">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-sm font-bold">
                押した家：{!byId.has(tappedPin.id) ? otherName(tappedPin.id) : numberOf.has(tappedPin.id) ? `${numberOf.get(tappedPin.id)}番` : nameOf(group.key)}
                {tappedPin.done ? '（配布済み）' : ''}
              </p>
              <button className={`${small} px-4`} onClick={() => setTapped(null)}>閉じる</button>
            </div>
            {around.length > 1 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-xs text-gray-500">重なっている家:</span>
                {around.map((id) => (
                  <button key={id} data-around={id} onClick={() => setTapped(id)} className={`min-h-11 min-w-11 rounded-lg px-2 text-sm font-bold ${id === tappedPin.id ? 'bg-blue-600 text-white' : 'bg-white border border-gray-300 text-gray-700'}`}>
                    {numberOf.has(id) ? `${numberOf.get(id)}番` : '番号なし'}
                  </button>
                ))}
              </div>
            )}
            {!tappedPin.done && (
              <div className="flex gap-2">
                {route && byId.has(tappedPin.id) && (
                  <button
                    className={`${small} flex-1`}
                    disabled={busy || !userPosition}
                    onClick={() => {
                      setSaved((s) => ({ ...s, skipped: s.skipped.filter((id) => id !== tappedPin.id) }));
                      replan(userPosition!, saved.car!, [...remaining.filter((p) => p.id !== tappedPin.id), tappedPin], tappedPin);
                    }}
                  >ここから先に回る</button>
                )}
                <button className={`${big} flex-[2] bg-green-500 text-white`} disabled={busy} onClick={() => record(tappedPin)}>✓ この家に配った</button>
              </div>
            )}
            {!tappedPin.done && skipped.has(tappedPin.id) && (
              <button className={`${small} w-full`} disabled={busy} onClick={() => restore(tappedPin)}>飛ばしたこの家を戻す</button>
            )}
            {!tappedPin.done && route && byId.has(tappedPin.id) && !excluded.has(tappedPin.id) && (
              <button className={`${small} w-full`} onClick={() => exclude(tappedPin)}>今日はこの家には行かない</button>
            )}
            {canEdit(tappedPin.id) && (
              <>
                <button className={`${PAINTED_BUTTON} w-full`} disabled={busy} onClick={() => complete(tappedPin.id)}>⭐ 塗装済みにする</button>
                <div className="flex gap-2">
                  <button className={`${small} flex-1`} onClick={() => startMove(tappedPin)}>位置を直す</button>
                  <button className={`${small} flex-1`} onClick={() => setDetailId(tappedPin.id)}>くわしく</button>
                </div>
              </>
            )}
          </div>
        
        ) : (<>
        {busy && <p className="text-center text-sm font-bold text-blue-500">道順を計算中…</p>}
        {!flyers.length && flyerPicker}

        {peeked ? (
          <p className="text-xs text-gray-500">ここは件数が少ないので、車を停めて回る所には入れていません。近くに寄った時は、点を押して「配った」を付けられます。</p>
        ) : !route ? (
          <button onClick={park} disabled={busy || !todo.length} className={`${big} w-full bg-blue-500 text-white`}>
            🚗 ここに車を停めた
          </button>
        ) : (
          <>
            {route.roads !== ROADS_VERSION && (
              <button onClick={reorder} disabled={busy || !from} className="w-full min-h-11 rounded-xl border border-blue-300 bg-blue-50 px-2 text-xs font-bold text-blue-700">
                歩ける道が新しくなりました。並べ直しますか
              </button>
            )}
            {suggested > 0 && route.roads === ROADS_VERSION && (
              <div className="flex gap-1">
                <button onClick={reorder} disabled={busy} className={`${menuOpen ? 'min-h-12' : 'min-h-9'} flex-1 rounded-xl border border-blue-300 bg-blue-50 px-2 text-xs font-bold text-blue-700`}>
                  {menuOpen ? `今いる場所から組み直す（約${formatMeters(suggested)}短くなります）` : `組み直すと約${formatMeters(suggested)}短くなります`}
                </button>
                <button onClick={() => setSnoozed(true)} aria-label="提案を閉じる" className={`${menuOpen ? 'min-h-12' : 'min-h-9'} w-12 shrink-0 rounded-xl bg-gray-100 text-gray-500 font-bold`}>×</button>
              </div>
            )}
            {next && !next.red && group.pins.some((p) => p.red) && !remaining.some((p) => p.red) && (
              <p className="text-xs font-bold text-gray-700">赤（2か月以上）は配り終えました。ここからは足す分の黄色です。ここで終えても大丈夫です。</p>
            )}
            {next ? (
              <>
                <div className="flex items-center justify-between gap-2">
                <p className="text-lg font-bold">
                  次：{nextIndex + 1}番
                  <span className={`ml-2 rounded px-1.5 py-0.5 text-xs align-middle ${next.red ? 'text-white' : 'text-gray-900'}`} style={{ background: next.red ? RED_COLOR : YELLOW_COLOR }}>{next.red ? '2か月以上' : '1か月以上'}</span>
                  {userPosition && <span className="text-sm text-gray-500 ml-2">あと{formatMeters(metersBetween(userPosition, next))}</span>}
                </p>
                {canEdit(next.id) && <button onClick={() => complete(next.id)} disabled={busy} className={`${PAINTED_BUTTON} shrink-0`}>⭐ 塗装済み</button>}
                </div>
                {nextIndex > 0 && route.legs[nextIndex].meters > CAR_HINT_M && (
                  <p className="text-xs font-bold text-blue-700">ここで車を移すと楽です（次まで{formatMeters(route.legs[nextIndex].meters)}）</p>
                )}
                <div className="grid grid-cols-[1fr_2fr] gap-2">
                  <button onClick={() => skip(next)} disabled={busy} className={`${big} bg-gray-100 text-gray-600`}>飛ばす</button>
                  <button onClick={() => record(next)} disabled={busy} className={`${big} bg-green-500 text-white`}>✓ 配った</button>
                </div>
              </>
            ) : unplanned ? (
              <button onClick={() => from && replan(from, saved.car!, todo)} disabled={busy || !from} className={`${big} w-full bg-blue-500 text-white`}>
                残りを並べ直す
              </button>
            ) : (
              <>
                <p className="text-lg font-bold">{nameOf(group.key)}は終わりです。緑の線で車へ</p>
                <button onClick={() => (nextGroup ? openGroup(nextGroup.key) : closeGroup())} className={`${big} w-full bg-blue-500 text-white`}>
                  {nextGroup ? `次の${nameOf(nextGroup.key)}へ` : '一覧に戻る'}
                </button>
              </>
            )}
            {goingBack && (
              <div className="flex items-center gap-2">
                <p className="flex-1 text-sm font-bold text-green-700">車まで {formatMeters(goingBack.meters)}（緑の線）</p>
                <button className={`${small} px-4`} onClick={() => setGoingBack(null)}>道順に戻る</button>
              </div>
            )}
          </>
        )}

        {!menuOpen && undo && undo !== oldUndo && (
          <button className={`${small} w-full`} onClick={() => { undo.run(); setUndo(null); }}>↩ {undo.label}</button>
        )}
        <button onClick={toggleMenu} aria-expanded={menuOpen} className="w-full min-h-11 rounded-xl border border-gray-200 text-sm font-bold text-gray-500 active:bg-gray-100">
          {menuOpen ? 'メニューを閉じる ▾' : 'メニュー ▴'}
        </button>
        {menuOpen && (
          <div className="max-h-[35vh] overflow-y-auto space-y-2">
            {googleProblem && (
              <p className="text-xs text-gray-500">{googleProblem === 'limit' ? 'Googleの道は、問い合わせの上限まで使いました。' : 'Googleの道は今使えません。'}端末の道で出しています。</p>
            )}
            <p><RedCounts red={remaining.filter((p) => p.red).length} yellow={remaining.filter((p) => !p.red).length} /></p>
            {flyers.length > 0 && flyerPicker}
            {!peeked && !route && <p className="text-xs text-gray-500">車を停めた場所で押すと、そこから回って車に戻る順番が出ます。</p>}
            {!peeked && route && (
              <div className="grid grid-cols-3 gap-2">
                <button className={small} disabled={busy || !from || !todo.length} onClick={reorder}>残りを<br />並べ直す</button>
                <button className={small} disabled={busy || !userPosition || !todo.length} onClick={park}>車を<br />停め直した</button>
                <button className={`${small} ${goingBack ? '!bg-green-500 !text-white' : ''}`} disabled={busy} onClick={() => (goingBack ? setGoingBack(null) : backToCar())}>
                  {goingBack ? <>道順に<br />戻る</> : <>車に<br />戻る</>}
                </button>
              </div>
            )}
            {!peeked && single && <button onClick={() => setChoosing(true)} className={`${small} w-full`}>別の候補を見る</button>}
            {!peeked && single && smalls.length > 0 && (
              <button onClick={() => { setShowList(true); setOpenSmall(true); }} className="w-full min-h-10 text-xs font-bold text-gray-500">配り漏れ {smallLeft}件（次に回します）</button>
            )}
            {(undo || skippedHere.length > 0 || excludedHere.length > 0) && (
              <div className="flex gap-2">
                {undo && <button className={`${small} flex-1`} onClick={() => { undo.run(); setUndo(null); }}>↩ {undo.label}</button>}
                {skippedHere.length > 0 && <button className={`${small} flex-1`} disabled={busy || !userPosition} onClick={restoreSkipped}>飛ばした{skippedHere.length}件を戻す</button>}
                {excludedHere.length > 0 && <button className={`${small} flex-1`} onClick={includeAll}>行かない{excludedHere.length}件を戻す</button>}
              </div>
            )}
          </div>
        )}
        </>)}
      </div>
      {detail && (
        <>
          {/* 後ろの「配った」などを押し間違えないように覆う */}
          <div className="fixed inset-0 z-40 bg-black/30" onClick={closeDetail} />
          <PropertyDetail
            key={detail.id}
            property={detail}
            onUpdateStatus={onUpdateStatus}
            onUpdate={onUpdate}
            onIncrementVisit={onIncrementVisit}
            onDelete={remove}
            onClose={closeDetail}
          />
        </>
      )}
    </div>
  );
}

function Markers({ picked, pins, extras, soon, skipped, excluded, nextId, numberOf, onTap, car, user }: {
  picked?: string; pins: Pin[]; extras: Pin[]; soon: Set<string>; skipped: Set<string>; excluded: Set<string>; nextId?: string; numberOf: globalThis.Map<string, number>;
  onTap: (id: string) => void; car: LatLng | null; user: LatLng | null;
}) {
  return (
    <>
      {pins.map((p) => (
        <PinMarker
          key={p.id} id={p.id} lat={p.lat} lng={p.lng} red={p.red} onTap={onTap}
          label={numberOf.has(p.id) ? String(numberOf.get(p.id)) : ''}
          picked={p.id === picked} state={p.done ? 'done' : skipped.has(p.id) || excluded.has(p.id) ? 'skipped' : p.id === nextId ? 'next' : soon.has(p.id) ? 'soon' : 'todo'}
        />
      ))}
      {extras.map((p) => (
        <PinMarker key={p.id} id={p.id} lat={p.lat} lng={p.lng} red={p.red} onTap={onTap} label="" picked={p.id === picked} state={p.done ? 'done' : 'extra'} />
      ))}
      {car && (
        <AdvancedMarker position={car} zIndex={500}>
          <div className="bg-white rounded-full w-9 h-9 flex items-center justify-center text-lg shadow-lg border-2 border-green-500">🚗</div>
        </AdvancedMarker>
      )}
      {user && (
        <AdvancedMarker position={user} zIndex={2000}>
          <div className="w-4 h-4 bg-blue-500 rounded-full border-2 border-white shadow-lg animate-pulse" style={{ transform: 'translateY(50%)' }} />
        </AdvancedMarker>
      )}
    </>
  );
}

/** 今いる場所に仮のピンを出す。地図の上に置くので、下の欄の高さは変わらない */
function AddHereButton({ position, onPress }: { position: LatLng | null; onPress: (p: LatLng) => void }) {
  const map = useMap();
  return (
    <button
      onClick={() => { if (!position) return; map?.panTo(position); map?.setZoom(19); onPress({ lat: position.lat, lng: position.lng }); }}
      disabled={!position}
      className="absolute left-3 bottom-6 z-10 h-12 px-4 rounded-full bg-white text-sm font-bold text-fuchsia-700 shadow-lg disabled:opacity-40"
    >＋ ここに家を足す</button>
  );
}

export function RouteView(props: RouteViewProps) {
  return (
    <APIProvider apiKey={API_KEY} libraries={['places']}>
      <RouteScreen {...props} />
    </APIProvider>
  );
}
