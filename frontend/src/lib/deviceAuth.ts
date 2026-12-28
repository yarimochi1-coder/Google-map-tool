// この端末をサーバーに登録する（合言葉からの自動切り替えと、Google ログイン）
import {
  adoptDeviceKey, applySession, dropPendingKey, getDeviceKey, getPendingKey, getSharedPasscode, pendingKey,
  type Session,
} from './passcode.ts';

interface Reply { success: boolean; data?: Session; error?: string }

// gasClient を通さない（ここで拒否されても、今の鍵は消さない）
async function post(url: string, body: Record<string, unknown>): Promise<Reply> {
  const res = await fetch(url, { method: 'POST', redirect: 'follow', body: JSON.stringify(body) });
  if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
  return res.json();
}

const who = () => ({
  name: localStorage.getItem('paint-map-username') ?? '',
  userAgent: navigator.userAgent.slice(0, 100),
});

async function whoami(url: string, key: string): Promise<Reply> {
  const res = await fetch(`${url}?${new URLSearchParams({ action: 'whoami', apiKey: key })}`, { redirect: 'follow' });
  return res.json();
}

/** Google ログインの設定。まだ無い・取れない時は空（合言葉の入力だけを出す） */
export async function fetchClientId(url: string): Promise<string> {
  try {
    const res = await fetch(`${url}?action=auth_config`, { redirect: 'follow' });
    const json = await res.json();
    return json.success ? String(json.data?.clientId ?? '') : '';
  } catch {
    return '';
  }
}

/** ログイン画面で呼ぶ。前の鍵がまだ通るなら、何も入力せずに戻る */
export async function restoreDevice(url: string): Promise<boolean> {
  const key = getPendingKey();
  if (!key) return false;
  try {
    const res = await whoami(url, key);
    if (!res.success || !res.data) return false;
    adoptDeviceKey(key, res.data);
    return true;
  } catch {
    return false;
  }
}

let running: Promise<void> | null = null;

/**
 * 裏で呼ぶ。合言葉だけの端末は端末ごとの鍵に切り替え、切り替え済みなら役割を読み直す。
 * 失敗しても何も変えない（次に開いた時・電波が戻った時にやり直す）
 */
export function upgradeDevice(url: string): Promise<void> {
  running ??= upgrade(url).catch(() => {}).finally(() => { running = null; });
  return running;
}

async function upgrade(url: string): Promise<void> {
  const deviceKey = getDeviceKey();
  if (deviceKey) {
    const json = await whoami(url, deviceKey);
    if (json.success && json.data) applySession(json.data);
    return;
  }
  const passcode = getSharedPasscode();
  if (!passcode) return;
  const key = pendingKey();
  const res = await post(url, { action: 'enroll', apiKey: passcode, deviceKey: key, ...who() });
  if (res.success && res.data) adoptDeviceKey(key, res.data);
  else if (res.error === 'stopped') dropPendingKey();
}

/** Google ログイン。許可されていれば true */
export async function loginWithGoogle(url: string, idToken: string): Promise<boolean> {
  const send = (key: string) => post(url, { action: 'google_login', idToken, deviceKey: key, ...who() });
  let key = pendingKey();
  let res = await send(key);
  // 前に止めた端末をもう一度使う時は、新しい鍵で登録し直す
  if (res.error === 'stopped') {
    dropPendingKey();
    res = await send((key = pendingKey()));
  }
  if (res.success && res.data) {
    adoptDeviceKey(key, res.data);
    return true;
  }
  if (res.error === 'not_allowed') return false;
  throw new Error(res.error ?? 'login failed');
}
