// サーバー（gas/*.gs）とアプリの鍵の切り替えを、にせのスプレッドシートとつないで確かめる
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { upgradeDevice, loginWithGoogle, restoreDevice, fetchClientId } from '../src/lib/deviceAuth.ts';
import * as cred from '../src/lib/passcode.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Gas = Record<string, any>;
let gas: Gas, props: Record<string, string>, sheets: Map<string, unknown[][]>, token: Record<string, unknown>, reloads: number;
const store = new Map<string, string>();

function fakeSheet(rows: unknown[][]) {
  return {
    getLastRow: () => rows.length,
    getLastColumn: () => rows[0]?.length ?? 0,
    appendRow: (r: unknown[]) => { rows.push([...r]); },
    deleteRow: (n: number) => { rows.splice(n - 1, 1); },
    clearContents: () => { rows.length = 0; },
    getDataRange() { return this.getRange(1, 1, rows.length, rows[0]?.length ?? 1); },
    getRange: (r: number, c: number, h = 1, w = 1) => ({
      getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? '')),
      setValues(v: unknown[][]) { v.forEach((line, i) => line.forEach((x, j) => { (rows[r - 1 + i] ??= [])[c - 1 + j] = x; })); },
      setValue(x: unknown) { (rows[r - 1] ??= [])[c - 1] = x; },
    }),
  };
}

function startServer() {
  props = { API_KEY: 'old-passcode' };
  sheets = new Map();
  token = { aud: 'client', iss: 'accounts.google.com', exp: Date.now() / 1000 + 600, email_verified: 'true', email: 'boss@example.com' };
  const book = {
    getSheetByName: (n: string) => (sheets.has(n) ? fakeSheet(sheets.get(n)!) : null),
    insertSheet(n: string) { sheets.set(n, []); return fakeSheet(sheets.get(n)!); },
  };
  gas = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    Utilities: {
      getUuid: () => randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (_: string, s: string) => createHash('sha256').update(s).digest(),
      base64Encode: (b: Buffer) => b.toString('base64'),
      formatDate: (d: Date) => d.toISOString(),
    },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t: string) => ({ setMimeType: () => t }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(token) }) },
    Logger: { log() {} },
  });
  for (const f of ['Code.gs', 'Auth.gs']) vm.runInContext(readFileSync(new URL(`../../gas/${f}`, import.meta.url), 'utf8'), gas);
}

const post = (body: Gas) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body) } }));
const get = (params: Gas) => JSON.parse(gas.doGet({ parameter: params }));
const deviceColumn = (name: string) => sheets.get('devices')![0].indexOf(name);
const toolKey = `dk_${'1'.repeat(64)}`;

beforeEach(() => {
  startServer();
  store.clear();
  reloads = 0;
  Object.assign(globalThis, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
    sessionStorage: { setItem() {}, getItem: () => null, removeItem() {} },
    window: { location: { reload: () => { reloads++; } } },
    fetch: async (url: string, init?: { body?: string }) => {
      const body = init?.body ? gas.doPost({ postData: { contents: init.body } }) : gas.doGet({ parameter: Object.fromEntries(new URL(url).searchParams) });
      return { ok: true, json: async () => JSON.parse(body) };
    },
  });
  // 前の試験の控え（メモリ側）を消す
  cred.credentialRejected(cred.getCredential());
  cred.credentialRejected(cred.getCredential());
  cred.dropPendingKey();
  store.clear();
  reloads = 0;
});

const URL_ = 'https://gas.invalid/exec';

test('受付中は、合言葉の端末が操作なしで端末の鍵に切り替わる。受付が閉じていれば合言葉のまま', async () => {
  cred.setPasscode('old-passcode');
  await upgradeDevice(URL_);
  assert.equal(cred.getCredential(), 'old-passcode');
  gas.startMigration();
  await upgradeDevice(URL_);
  assert.match(cred.getDeviceKey(), /^dk_[0-9a-f]{64}$/);
  assert.equal(cred.getSharedPasscode(), 'old-passcode'); // 予備に残す
  assert.equal(sheets.get('devices')!.length, 2);
  assert.ok(!JSON.stringify(sheets.get('devices')).includes(cred.getDeviceKey()));
  assert.equal(get({ action: 'whoami', apiKey: cred.getDeviceKey() }).data.role, 'admin');
});

test('合言葉を止めるのは、2台と台本とGoogleログインがそろってから。止めた後は端末の鍵だけ通る', async () => {
  gas.startMigration();
  for (const key of [`dk_${'a'.repeat(64)}`, `dk_${'b'.repeat(64)}`]) post({ action: 'enroll', apiKey: 'old-passcode', deviceKey: key });
  assert.throws(() => gas.finishMigration());
  post({ action: 'enroll', apiKey: 'old-passcode', deviceKey: toolKey, kind: 'tool' });
  assert.throws(() => gas.finishMigration());
  Object.assign(props, { GOOGLE_CLIENT_ID: 'client', ADMIN_EMAILS: 'boss@example.com' });
  assert.equal(post({ action: 'google_login', idToken: 'x', deviceKey: `dk_${'c'.repeat(64)}` }).success, true);
  cred.setPasscode('old-passcode');
  await upgradeDevice(URL_);
  gas.finishMigration();
  assert.equal(get({ action: 'list', apiKey: 'old-passcode' }).error, 'Unauthorized');
  assert.equal(post({ action: 'enroll', apiKey: 'old-passcode', deviceKey: `dk_${'d'.repeat(64)}` }).error, 'Unauthorized');
  assert.equal(get({ action: 'list', apiKey: cred.getDeviceKey() }).success, true);
  await upgradeDevice(URL_);
  assert.equal(cred.getSharedPasscode(), '');
  gas.reopenPasscode();
  assert.equal(get({ action: 'list', apiKey: 'old-passcode' }).success, true);
});

test('削除と一括取り込みは管理者だけ。台本の鍵は読むことと配布の保存だけ', () => {
  Object.assign(props, { GOOGLE_CLIENT_ID: 'client', STAFF_EMAILS: 'boss@example.com' });
  const staff = `dk_${'e'.repeat(64)}`;
  assert.equal(post({ action: 'google_login', idToken: 'x', deviceKey: staff }).data.role, 'staff');
  for (const action of ['delete', 'delete_layer_pin', 'delete_inquiry', 'import', 'import_daily_stats', 'import_layer_pins']) {
    assert.equal(post({ action, apiKey: staff, data: {} }).error, 'forbidden', action);
  }
  assert.equal(post({ action: 'bulkSync', apiKey: staff, items: [{ action: 'delete', data: { id: 'x' } }] }).error, 'forbidden');
  assert.equal(post({ action: 'add_inquiry', apiKey: staff, data: {} }).success, true);
  gas.startMigration();
  post({ action: 'enroll', apiKey: 'old-passcode', deviceKey: toolKey, kind: 'tool' });
  assert.equal(get({ action: 'list', apiKey: toolKey }).success, true);
  assert.equal(post({ action: 'create', apiKey: toolKey, data: {} }).error, 'forbidden');
});

test('許可していないアカウントは入れない。1台だけ止められ、一覧から外すと使えなくなる', async () => {
  Object.assign(props, { GOOGLE_CLIENT_ID: 'client', ADMIN_EMAILS: 'other@example.com' });
  assert.equal(await loginWithGoogle(URL_, 'x'), false);
  props.ADMIN_EMAILS = 'boss@example.com';
  token.aud = 'someone-else';
  assert.equal(await loginWithGoogle(URL_, 'x'), false);
  token.aud = 'client';
  assert.equal(await loginWithGoogle(URL_, 'x'), true);
  const key = cred.getDeviceKey();
  props.ADMIN_EMAILS = '';
  assert.equal(get({ action: 'list', apiKey: key }).error, 'Unauthorized');
  props.ADMIN_EMAILS = 'boss@example.com';
  sheets.get('devices')![1][deviceColumn('stopped')] = 'x';
  assert.equal(get({ action: 'list', apiKey: key }).error, 'Unauthorized');
});

test('端末の鍵が拒否されたら予備の合言葉で送り直し、どちらも無ければ鍵だけ消して入力画面へ', async () => {
  gas.startMigration();
  cred.setPasscode('old-passcode');
  await upgradeDevice(URL_);
  store.set('paint-map-layer-pins', 'data');
  assert.equal(cred.credentialRejected(cred.getCredential()), true);
  assert.equal(cred.getCredential(), 'old-passcode');
  assert.equal(cred.credentialRejected('old-passcode'), false);
  assert.equal(cred.getCredential(), '');
  assert.equal(reloads, 1);
  assert.equal(store.get('paint-map-layer-pins'), 'data');
});

test('一時的な誤りで拒否されても、同じ鍵で何も入力せずに戻る', async () => {
  Object.assign(props, { GOOGLE_CLIENT_ID: 'client', ADMIN_EMAILS: 'boss@example.com' });
  await loginWithGoogle(URL_, 'x');
  const key = cred.getDeviceKey();
  cred.credentialRejected(key);
  assert.equal(cred.getCredential(), '');
  assert.equal(await restoreDevice(URL_), true);
  assert.equal(cred.getCredential(), key);
  assert.equal(sheets.get('devices')!.length, 2);
});

test('鍵なしで返すのは、ログイン画面の公開の値だけ', async () => {
  props.GOOGLE_CLIENT_ID = 'client';
  assert.equal(await fetchClientId(URL_), 'client');
  assert.deepEqual(get({ action: 'auth_config' }).data, { clientId: 'client' });
  assert.equal(get({ action: 'list' }).error, 'Unauthorized');
});
