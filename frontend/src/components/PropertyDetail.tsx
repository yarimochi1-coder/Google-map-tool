import { canDelete } from '../lib/passcode';
import { useState, useEffect, useRef } from 'react';
import type { Property, PropertyStatus } from '../types';
import { StatusSelector } from './StatusSelector';
import { getStatusConfig } from '../lib/statusConfig';
import { gasGet } from '../lib/gasClient';
import { getActiveFlyers } from './Settings';
import { parseFlyers, serializeFlyers, isDistributedToday } from '../lib/flyerUtils';
import { CarGradeSelector } from './CarGradeSelector';

interface VisitRecord {
  status: string;
  staff: string;
  visited_at: string;
  memo: string;
}

interface PropertyDetailProps {
  property: Property;
  onUpdateStatus: (id: string, status: PropertyStatus) => void;
  onUpdate: (id: string, changes: Partial<Property>) => void;
  onIncrementVisit: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function PropertyDetail({
  property,
  onUpdateStatus,
  onUpdate,
  onIncrementVisit,
  onDelete,
  onClose,
}: PropertyDetailProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [history, setHistory] = useState<VisitRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showRevisitPicker, setShowRevisitPicker] = useState(false);
  // チラシボタンの連打防止（画面が更新される前の2回目のタップを止める）
  const flyerTapLock = useRef(new Set<string>());
  const [revisitDate, setRevisitDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().split('T')[0];
  });

  // 訪問履歴を取得
  useEffect(() => {
    if (property.id) {
      gasGet<VisitRecord[]>('history', { property_id: property.id }).then((res) => {
        if (res.success && res.data) {
          // 新しい順にソート
          const sorted = res.data.sort((a, b) =>
            String(b.visited_at).localeCompare(String(a.visited_at))
          );
          setHistory(sorted);
        }
      }).catch(() => {});
    }
  }, [property.id, property.visit_count]);
  const [name, setName] = useState(property.name);
  const [memo, setMemo] = useState(property.memo);
  const [buildingAge, setBuildingAge] = useState(property.building_age);
  const [deterioration, setDeterioration] = useState(property.deterioration);
  const [roofType, setRoofType] = useState(property.roof_type);
  const [estimatedArea, setEstimatedArea] = useState(property.estimated_area);
  const [contractAmount, setContractAmount] = useState(property.contract_amount);
  const [rejectionReason, setRejectionReason] = useState(property.rejection_reason);

  useEffect(() => {
    setName(property.name);
    setMemo(property.memo);
    setBuildingAge(property.building_age);
    setDeterioration(property.deterioration);
    setRoofType(property.roof_type ?? '');
    setEstimatedArea(property.estimated_area ?? '');
    setContractAmount(property.contract_amount ?? '');
    setRejectionReason(property.rejection_reason ?? '');
    setIsEditing(false);
  }, [property]);

  const handleSave = () => {
    onUpdate(property.id, {
      name,
      memo,
      building_age: buildingAge,
      deterioration,
      roof_type: roofType,
      estimated_area: estimatedArea,
      contract_amount: contractAmount,
      rejection_reason: rejectionReason,
    });
    setIsEditing(false);
  };

  function formatRevisitDate(dateStr: any): string {
    if (!dateStr) return '';
    const d = dateStr instanceof Date ? dateStr : new Date(String(dateStr));
    if (isNaN(d.getTime())) return '';
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const dateOnly = d.toISOString().split('T')[0];
    if (dateOnly === todayStr) return '今日';
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    if (dateOnly === tomorrow.toISOString().split('T')[0]) return '明日';
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  // チラシ配布日 "2026/11/8 14:30:00" → "11/8"
  function formatFlyerDate(dateStr: string): string {
    const m = String(dateStr || '').match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
    return m ? `${Number(m[2])}/${Number(m[3])}` : '';
  }

  const statusConfig = getStatusConfig(property.status);

  return (
    <div className="fixed bottom-0 left-0 right-0 bg-white rounded-t-2xl shadow-2xl z-50 max-h-[80vh] overflow-y-auto pb-safe">
      <div className="flex justify-center pt-2 pb-1">
        <div className="w-10 h-1 bg-gray-300 rounded-full" />
      </div>

      {/* Header */}
      <div className="flex items-center justify-between px-4 pb-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold text-white"
              style={{ backgroundColor: statusConfig.color }}
            >
              {statusConfig.icon} {statusConfig.label}
            </span>
            <span className="text-xs text-gray-400">
              訪問{property.visit_count}回
            </span>
          </div>
          {!isEditing ? (
            <h2 className="text-lg font-bold truncate mt-1">
              {property.name || property.address || '名称未設定'}
            </h2>
          ) : (
            <input
              className="text-lg font-bold w-full border-b border-blue-400 outline-none mt-1 bg-transparent"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="氏名"
            />
          )}
          <p className="text-xs text-gray-500 truncate">{property.address}</p>
        </div>
        <button
          onClick={onClose}
          className="ml-2 w-10 h-10 flex items-center justify-center rounded-full bg-gray-100 text-gray-600 text-xl shrink-0"
        >
          ×
        </button>
      </div>

      {/* Status selector */}
      <StatusSelector
        currentStatus={property.status}
        onSelect={(status) => onUpdateStatus(property.id, status)}
      />

      {/* 車のグレード: 施工済みのときだけ表示。タップで即記録/再タップで解除 */}
      {property.status === 'completed' && (
        <div className="px-4 py-2">
          <p className="text-xs font-bold text-gray-500 mb-1.5">
            🚗 車のグレード{property.car_grade ? `：${property.car_grade}` : '（タップで記録）'}
          </p>
          <CarGradeSelector
            value={property.car_grade ?? ''}
            onChange={(v) => onUpdate(property.id, { car_grade: v })}
          />
        </div>
      )}

      {/* チラシ配布: 配布中チラシを個別ボタンで表示。タップで即記録/解除（個別日付管理） */}
      {(() => {
        const actives = getActiveFlyers();
        const entries = parseFlyers(property.flyer_name, property.flyer_distributed);
        const alreadyNames = entries.map((e) => e.name);
        const allCandidates = Array.from(new Set([...actives, ...alreadyNames]));

        if (allCandidates.length === 0) {
          return (
            <div className="px-4 py-2">
              <button
                onClick={() => alert('設定画面で配布するチラシを選択してください')}
                className="w-full py-2.5 rounded-xl font-bold text-sm bg-gray-100 text-gray-400"
              >
                📄 チラシ未設定（設定画面で追加）
              </button>
            </div>
          );
        }

        // 同じチラシを同じ家に何回入れても1回分ずつ記録する。ただし同じ日に同じチラシは1回まで（押し間違いの二重登録を防ぐ）
        const addFlyer = (name: string) => {
          if (isDistributedToday(entries, name)) return;
          const lockKey = `${property.id}:${name}`;
          if (flyerTapLock.current.has(lockKey)) return; // 連打で画面が更新される前の2回目を止める
          flyerTapLock.current.add(lockKey);
          setTimeout(() => flyerTapLock.current.delete(lockKey), 1500);
          const now = new Date().toLocaleString('ja-JP');
          onUpdate(property.id, serializeFlyers([...entries, { name, date: now }]));
        };

        // 押し間違い用: そのチラシの最後の1回分だけ取り消す
        const undoFlyer = (name: string) => {
          const lastIdx = entries.map((e) => e.name).lastIndexOf(name);
          if (lastIdx === -1) return;
          if (!confirm(`「${name}」の配布記録を1回分取り消しますか？`)) return;
          const nextEntries = entries.filter((_, i) => i !== lastIdx);
          const serialized = serializeFlyers(nextEntries);
          // 空文字はGAS側で上書き保護されるため、全件取り消し時は空配列を送る
          onUpdate(property.id, nextEntries.length === 0 ? { ...serialized, flyer_name: '[]' } : serialized);
        };

        return (
          <div className="px-4 py-2 space-y-1.5">
            <p className="text-xs font-bold text-gray-500">📄 チラシ配布（タップするたびに1回記録）</p>
            {allCandidates.map((f) => {
              const mine = entries.filter((e) => e.name === f);
              const count = mine.length;
              const lastDate = count > 0 ? formatFlyerDate(mine[count - 1].date) : '';
              const doneToday = isDistributedToday(entries, f);
              return (
                <div key={f} className="flex gap-1.5">
                  <button
                    onClick={() => addFlyer(f)}
                    disabled={doneToday}
                    className={`flex-1 py-2 rounded-xl font-bold text-sm flex flex-col items-center justify-center ${
                      doneToday
                        ? 'bg-gray-200 text-gray-500'
                        : count > 0
                        ? 'bg-purple-500 text-white active:bg-purple-600'
                        : 'bg-green-50 text-green-700 border border-green-400 active:bg-green-100'
                    }`}
                  >
                    <span>{doneToday ? `✓ 今日は配布済み: ${f}` : `＋ 配布記録: ${f}`}</span>
                    {count > 0 && (
                      <span className="text-[11px] font-normal opacity-90">
                        これまで{count}回{lastDate ? `・最終 ${lastDate}` : ''}
                      </span>
                    )}
                  </button>
                  {count > 0 && (
                    <button
                      onClick={() => undoFlyer(f)}
                      className="px-3 rounded-xl text-xs font-bold bg-gray-100 text-gray-500 active:bg-gray-200 shrink-0"
                    >
                      1回<br />取消
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* チラシ配布ピッカー（追加/解除） */}
      {/* Actions */}
      <div className="flex gap-2 px-4 py-2">
        <button
          onClick={() => onIncrementVisit(property.id)}
          className="flex-1 bg-blue-500 text-white py-3 rounded-xl font-bold text-sm active:bg-blue-600"
        >
          +1 訪問記録
        </button>
        <button
          onClick={() => {
            if (property.revisit) {
              // 解除
              onUpdate(property.id, { revisit: '' });
            } else {
              // 日付選択
              setShowRevisitPicker(true);
            }
          }}
          className={`py-3 px-4 rounded-xl font-bold text-sm ${
            property.revisit
              ? 'bg-orange-500 text-white active:bg-orange-600'
              : 'bg-orange-50 text-orange-500 border border-orange-300 active:bg-orange-100'
          }`}
        >
          {property.revisit ? `再訪問 ${formatRevisitDate(property.revisit)}` : '再訪問'}
        </button>
        <button
          onClick={() => (isEditing ? handleSave() : setIsEditing(true))}
          className={`flex-1 py-3 rounded-xl font-bold text-sm ${
            isEditing
              ? 'bg-green-500 text-white active:bg-green-600'
              : 'bg-gray-100 text-gray-700 active:bg-gray-200'
          }`}
        >
          {isEditing ? '保存' : '編集'}
        </button>
      </div>

      {/* Revisit date picker */}
      {showRevisitPicker && (
        <div className="px-4 py-2">
          <div className="bg-orange-50 border border-orange-200 rounded-xl p-3">
            <p className="text-xs font-bold text-orange-700 mb-2">再訪問日を設定</p>
            <div className="flex gap-2 mb-2">
              {[
                { label: '今日', days: 0 },
                { label: '明日', days: 1 },
                { label: '3日後', days: 3 },
                { label: '1週間後', days: 7 },
              ].map((opt) => {
                const d = new Date();
                d.setDate(d.getDate() + opt.days);
                const val = d.toISOString().split('T')[0];
                return (
                  <button
                    key={opt.label}
                    onClick={() => setRevisitDate(val)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${
                      revisitDate === val ? 'bg-orange-500 text-white' : 'bg-white text-orange-500 border border-orange-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <input
              type="date"
              value={revisitDate}
              onChange={(e) => setRevisitDate(e.target.value)}
              className="w-full border rounded-lg px-3 py-2 text-sm mb-2"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setShowRevisitPicker(false)}
                className="flex-1 py-2 rounded-lg text-sm font-bold bg-gray-100 text-gray-500"
              >
                キャンセル
              </button>
              <button
                onClick={() => {
                  onUpdate(property.id, { revisit: revisitDate + 'T00:00:00' });
                  setShowRevisitPicker(false);
                }}
                className="flex-1 py-2 rounded-lg text-sm font-bold bg-orange-500 text-white"
              >
                設定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit fields */}
      {isEditing && (
        <div className="px-4 pb-4 space-y-3">
          <div>
            <label className="text-xs text-gray-500">築年数</label>
            <input className="w-full border rounded-lg px-3 py-2 text-sm" value={buildingAge} onChange={(e) => setBuildingAge(e.target.value)} placeholder="例: 築20年" />
          </div>
          <div>
            <label className="text-xs text-gray-500">劣化状況</label>
            <input className="w-full border rounded-lg px-3 py-2 text-sm" value={deterioration} onChange={(e) => setDeterioration(e.target.value)} placeholder="例: チョーキングあり" />
          </div>
          <div>
            <label className="text-xs text-gray-500">屋根の種類</label>
            <select className="w-full border rounded-lg px-3 py-2 text-sm" value={roofType} onChange={(e) => setRoofType(e.target.value)}>
              <option value="">未設定</option>
              <option value="スレート">スレート</option>
              <option value="瓦">瓦</option>
              <option value="金属">金属</option>
              <option value="トタン">トタン</option>
              <option value="アスファルトシングル">アスファルトシングル</option>
              <option value="その他">その他</option>
            </select>
          </div>
          <div>
            <label className="text-xs text-gray-500">概算面積（㎡）</label>
            <input className="w-full border rounded-lg px-3 py-2 text-sm" value={estimatedArea} onChange={(e) => setEstimatedArea(e.target.value)} placeholder="例: 120" />
          </div>
          <div>
            <label className="text-xs text-gray-500">成約金額</label>
            <input className="w-full border rounded-lg px-3 py-2 text-sm" value={contractAmount} onChange={(e) => setContractAmount(e.target.value)} placeholder="例: 1200000" />
          </div>
          <div>
            <label className="text-xs text-gray-500">断り理由</label>
            <select className="w-full border rounded-lg px-3 py-2 text-sm" value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)}>
              <option value="">なし</option>
              <option value="金額">金額が高い</option>
              <option value="時期">今じゃない</option>
              <option value="他社">他社で決まっている</option>
              <option value="不要">必要ない</option>
              <option value="賃貸">賃貸</option>
              <option value="その他">その他</option>
            </select>
          </div>
          <div>
            <label className="text-xs text-gray-500">メモ</label>
            <textarea className="w-full border rounded-lg px-3 py-2 text-sm h-20 resize-none" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="メモを入力..." />
          </div>
        </div>
      )}

      {/* Info display */}
      {!isEditing && (
        <div className="px-4 pb-2 space-y-1 text-sm text-gray-600">
          {property.building_age && <p>築年数: {property.building_age}</p>}
          {property.deterioration && <p>劣化: {property.deterioration}</p>}
          {property.roof_type && <p>屋根: {property.roof_type}</p>}
          {property.estimated_area && <p>面積: {property.estimated_area}㎡</p>}
          {property.contract_amount && <p>金額: ¥{Number(property.contract_amount).toLocaleString()}</p>}
          {property.rejection_reason && <p>断り理由: {property.rejection_reason}</p>}
          {property.memo && <p>メモ: {property.memo}</p>}
        </div>
      )}

      {(property.last_visit_date || property.staff) && (
        <div className="px-4 pb-2 text-xs text-gray-400 flex gap-3">
          {property.last_visit_date && <span>最終訪問: {property.last_visit_date}</span>}
          {property.staff && <span>担当: {property.staff}</span>}
        </div>
      )}

      {/* Visit history */}
      {history.length > 0 && (
        <div className="px-4 pb-3">
          <button
            onClick={() => setShowHistory((v) => !v)}
            className="w-full flex items-center justify-between py-2 text-sm font-bold text-gray-700"
          >
            <span>訪問履歴（{history.length}件）</span>
            <span className="text-gray-400">{showHistory ? '▲' : '▼'}</span>
          </button>
          {showHistory && (
            <div className="bg-gray-50 rounded-xl divide-y divide-gray-200 overflow-hidden">
              {history.map((h, i) => {
                const cfg = getStatusConfig(h.status as PropertyStatus);
                return (
                  <div key={i} className="px-3 py-2">
                    <div className="flex items-center justify-between">
                      <span
                        className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold text-white"
                        style={{ backgroundColor: cfg.color }}
                      >
                        {cfg.icon} {cfg.label}
                      </span>
                      <span className="text-[10px] text-gray-400">
                        {String(h.visited_at).replace('T', ' ').substring(0, 19)}
                      </span>
                    </div>
                    <div className="flex gap-2 mt-0.5 text-[10px] text-gray-400">
                      {h.staff && <span>担当: {h.staff}</span>}
                      {h.memo && <span className="text-orange-500">{h.memo}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Delete */}
      {canDelete() && (
        <div className="px-4 pb-4">
          <button
            onClick={() => { if (confirm('このピンを削除しますか？')) onDelete(property.id); }}
            className="w-full py-2 text-red-500 text-sm font-bold rounded-xl border border-red-200 active:bg-red-50"
          >
            ピンを削除
          </button>
        </div>
      )}
    </div>
  );
}
