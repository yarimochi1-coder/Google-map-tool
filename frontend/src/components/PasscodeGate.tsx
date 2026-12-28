import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { getCredential, setPasscode, wasPasscodeRejected } from '../lib/passcode';
import { fetchClientId, loginWithGoogle, restoreDevice, upgradeDevice } from '../lib/deviceAuth';

const GAS_URL = import.meta.env.VITE_GAS_URL as string;
const GSI_SRC = 'https://accounts.google.com/gsi/client';

interface GoogleId {
  initialize(options: { client_id: string; callback: (res: { credential: string }) => void }): void;
  renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
}
const googleId = () => (window as { google?: { accounts?: { id?: GoogleId } } }).google?.accounts?.id;

function GoogleButton({ clientId, onDone }: { clientId: string; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const render = () => {
      const id = googleId();
      if (!id || !box.current) return;
      id.initialize({
        client_id: clientId,
        callback: ({ credential }) => {
          setMessage('確認しています…');
          loginWithGoogle(GAS_URL, credential)
            .then((ok) => (ok ? onDone() : setMessage('このアカウントは使えません。管理者に伝えてください。')))
            .catch(() => setMessage('ログインできませんでした。電波を確かめて、もう一度押してください。'));
        },
      });
      id.renderButton(box.current, { theme: 'outline', size: 'large', width: 300, locale: 'ja' });
    };
    if (googleId()) { render(); return; }
    const script = document.createElement('script');
    script.src = GSI_SRC;
    script.onload = render;
    script.onerror = () => { script.remove(); setMessage('Google のログインを読み込めません。電波を確かめて開き直してください。'); };
    document.head.appendChild(script);
  }, [clientId, onDone]);

  return (
    <>
      <div ref={box} className="flex justify-center min-h-11" />
      {message && <p className="text-sm text-red-600 mt-2">{message}</p>}
    </>
  );
}

export function PasscodeGate({ children }: { children: ReactNode }) {
  const [code, setCode] = useState(getCredential);
  const [input, setInput] = useState('');
  const [rejected] = useState(wasPasscodeRejected);
  const [clientId, setClientId] = useState('');
  const done = useCallback(() => setCode(getCredential()), []);

  // 合言葉の端末は、裏で端末ごとの鍵に切り替える。ログイン画面では、前の鍵がまだ通るか確かめる
  useEffect(() => {
    const run = () => {
      if (code) void upgradeDevice(GAS_URL);
      else {
        void restoreDevice(GAS_URL).then((ok) => { if (ok) done(); });
        void fetchClientId(GAS_URL).then(setClientId);
      }
    };
    run();
    window.addEventListener('online', run);
    return () => window.removeEventListener('online', run);
  }, [code, done]);

  if (code) return <>{children}</>;

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    setPasscode(trimmed);
    setCode(trimmed);
  };

  const passcodeForm = (
    <>
      <input
        type="password"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
        autoComplete="current-password"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="w-full border rounded-lg px-4 py-3 text-base mb-4 focus:outline-none focus:ring-2 focus:ring-blue-400"
      />
      <button
        onClick={submit}
        disabled={!input.trim()}
        className="w-full py-3 rounded-lg font-bold text-white bg-blue-500 disabled:bg-gray-300 transition-colors"
      >
        開始する
      </button>
    </>
  );

  return (
    <div className="fixed inset-0 z-[9999] bg-black/50 flex items-center justify-center p-6">
      <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl">
        <h2 className="text-lg font-bold text-gray-800 mb-2">{clientId ? 'ログイン' : '合言葉を入力'}</h2>
        <p className="text-sm text-gray-500 mb-4">
          {clientId
            ? '許可された Google アカウントでログインしてください。この端末では次回から不要です。'
            : '管理者から共有された合言葉を入力してください。この端末では次回から入力不要です。'}
        </p>
        {rejected && (
          <p className="text-sm text-red-600 mb-4">
            この端末の鍵が使えなくなりました。もう一度ログインしてください。送っていないデータは残っています。
          </p>
        )}
        {clientId ? (
          <>
            <GoogleButton clientId={clientId} onDone={done} />
            <details className="mt-4 text-sm text-gray-500">
              <summary className="cursor-pointer mb-3">合言葉で入る（切り替えが終わるまで）</summary>
              {passcodeForm}
            </details>
          </>
        ) : passcodeForm}
      </div>
    </div>
  );
}
