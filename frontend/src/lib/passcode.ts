// GAS に送る鍵。ビルドにもリポジトリにも含めない。
// ふだんは端末ごとの鍵。切り替え前の端末と、切り替え期間の予備は共通の合言葉
const PASSCODE_KEY = 'paint-map-passcode';
const DEVICE_KEY = 'paint-map-device-key';
const PENDING_KEY = 'paint-map-pending-key';
const ROLE_KEY = 'paint-map-role';
const REJECTED_KEY = 'paint-map-passcode-rejected';

export type Role = 'admin' | 'staff' | 'tool';
export interface Session { role: Role; passcode: boolean } // passcode = 共通の合言葉がまだ使えるか

// localStorage が使えない端末（プライベートブラウズ等）でも、開いている間は動かすための退避先
const memory = new Map<string, string>();

function load(key: string): string {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? '';
  } catch {
    return memory.get(key) ?? '';
  }
}

function save(key: string, value: string): void {
  if (value) memory.set(key, value);
  else memory.delete(key);
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // 保存できない端末。memory だけで動く
  }
}

// 端末の容量が逼迫したときにブラウザに保存を消されにくくする（非対応ブラウザでは何もしない）
function keepStorage(): void {
  try {
    sessionStorage.removeItem(REJECTED_KEY);
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    // 何もしない
  }
}

export const getCredential = () => load(DEVICE_KEY) || load(PASSCODE_KEY);
export const getDeviceKey = () => load(DEVICE_KEY);
export const getSharedPasscode = () => load(PASSCODE_KEY);
export const getRole = () => load(ROLE_KEY) as Role | '';
export const canDelete = () => getRole() !== 'staff';

export function setPasscode(code: string): void {
  save(PASSCODE_KEY, code);
  keepStorage();
}

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `dk_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// 登録に使う鍵。返事が届かなくても同じ鍵で送り直せるように、先に保存しておく
export function pendingKey(): string {
  let key = load(PENDING_KEY);
  if (!key) save(PENDING_KEY, (key = newKey()));
  return key;
}

export const dropPendingKey = () => save(PENDING_KEY, '');
export const getPendingKey = () => load(PENDING_KEY);

// サーバーが鍵を登録した。合言葉は、サーバーで止まるまでは予備に残す（サーバーを元に戻しても入り直しにならない）
export function adoptDeviceKey(key: string, session: Session): void {
  save(DEVICE_KEY, key);
  dropPendingKey();
  applySession(session);
  keepStorage();
}

export function applySession({ role, passcode }: Session): void {
  save(ROLE_KEY, role);
  if (!passcode && load(DEVICE_KEY)) save(PASSCODE_KEY, '');
}

/**
 * GAS に sent を拒否された。true = 別の鍵があるので送り直す。
 * どれも使えなければログイン画面に戻す。地図のデータと送信待ちは消さない。
 * 端末の鍵は捨てずに登録待ちに戻す（GAS の一時的な誤りなら、同じ鍵でそのまま戻れる）
 */
export function credentialRejected(sent: string): boolean {
  if (sent !== getCredential()) return true;
  const deviceKey = load(DEVICE_KEY);
  if (deviceKey) save(PENDING_KEY, deviceKey);
  if (sent === deviceKey && load(PASSCODE_KEY)) {
    save(DEVICE_KEY, '');
    return true;
  }
  save(DEVICE_KEY, '');
  save(PASSCODE_KEY, '');
  save(ROLE_KEY, '');
  try { sessionStorage.setItem(REJECTED_KEY, '1'); } catch { /* 何もしない */ }
  window.location.reload();
  return false;
}

// 直前に GAS から拒否されて入力画面に戻ってきたか
export function wasPasscodeRejected(): boolean {
  try {
    return sessionStorage.getItem(REJECTED_KEY) === '1';
  } catch {
    return false;
  }
}
