// 誰が使っているかの確認。
// 端末ごとの鍵（dk_…）と、切り替えが終わるまでの共通の合言葉の2通り。
// 公開手順と管理の操作は docs/login.md

var DEVICE_SHEET_NAME = 'devices';
// stopped に何か書くと、その端末だけ使えなくなる
var DEVICE_HEADERS = ['id', 'key_hash', 'name', 'email', 'role', 'source', 'user_agent', 'created_at', 'last_used_at', 'stopped'];
var MIGRATION_HOURS = 72;
var MIGRATION_MAX_DEVICES = 6;

// 管理者だけの操作（削除と一括取り込み）
var ADMIN_ACTIONS = ['delete', 'delete_layer_pin', 'delete_inquiry', 'import', 'import_daily_stats', 'import_layer_pins'];
// Mac の台本（配布エリアの計算）が書いてよい操作
var TOOL_ACTIONS = ['save_flyer_plan', 'save_flyer_candidates'];

function scriptProp(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

function setScriptProp(name, value) {
  PropertiesService.getScriptProperties().setProperty(name, value);
}

function passcodeEnabled() {
  return scriptProp('PASSCODE_DISABLED') !== '1';
}

function isDeviceKey(key) {
  return typeof key === 'string' && /^dk_[0-9a-f]{64}$/.test(key);
}

function hashKey(key) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key));
}

function emailList(name) {
  return scriptProp(name).toLowerCase().split(/[\s,]+/).filter(String);
}

// 許可した人の役割。許可していなければ空
function roleOfEmail(email) {
  if (emailList('ADMIN_EMAILS').indexOf(email) !== -1) return 'admin';
  if (emailList('STAFF_EMAILS').indexOf(email) !== -1) return 'staff';
  return '';
}

function deviceSheet() {
  return planSheet(DEVICE_SHEET_NAME, DEVICE_HEADERS);
}

function deviceRows() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DEVICE_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, DEVICE_HEADERS.length).getValues().map(function(r, i) {
    var row = { rowNumber: i + 2 };
    DEVICE_HEADERS.forEach(function(h, j) { row[h] = r[j]; });
    return row;
  });
}

function findDevice(key) {
  var hash = hashKey(key);
  return deviceRows().filter(function(d) { return d.key_hash === hash; })[0] || null;
}

// 通してよい相手なら { role, device }、だめなら null
function authenticate(key) {
  if (typeof key !== 'string' || !key) return null;
  if (isDeviceKey(key)) {
    var device = findDevice(key);
    if (!device || String(device.stopped).trim()) return null;
    // Google で入った端末は、許可の一覧から外したらすぐ使えなくする
    var role = device.source === 'google' ? roleOfEmail(String(device.email)) : String(device.role);
    if (!role) return null;
    touchDevice(device);
    return { role: role, device: device };
  }
  // 合言葉が未設定なら誰も通さない（設定漏れでデータが丸見えになるのを防ぐ）
  var passcode = scriptProp('API_KEY');
  if (!passcode || !passcodeEnabled() || key !== passcode) return null;
  return { role: 'admin', device: null };
}

// 最後に使った日。書き込みを増やさないように1日1回だけ
function touchDevice(device) {
  var today = new Date().toISOString().slice(0, 10);
  if (String(isoText(device.last_used_at)).slice(0, 10) === today) return;
  deviceSheet().getRange(device.rowNumber, DEVICE_HEADERS.indexOf('last_used_at') + 1).setValue(new Date().toISOString());
}

function mayRun(role, action, body) {
  if (action === 'bulkSync') {
    return (body.items || []).every(function(item) { return mayRun(role, item.action, item); });
  }
  if (role === 'admin') return true;
  if (role === 'tool') return TOOL_ACTIONS.indexOf(action) !== -1;
  return role === 'staff' && ADMIN_ACTIONS.indexOf(action) === -1 && action !== 'save_flyer_candidates';
}

function sessionInfo(role) {
  return { role: role, passcode: passcodeEnabled() };
}

// 端末が作った鍵を登録する。同じ鍵の送り直し（返事が届かなかった）は、そのまま成功にする
function registerDevice(key, fields) {
  var existing = findDevice(key);
  if (existing) return String(existing.stopped).trim() ? null : existing;
  var now = new Date().toISOString();
  var device = {
    id: Utilities.getUuid().slice(0, 8), key_hash: hashKey(key), name: cellText(fields.name), email: cellText(fields.email),
    role: fields.role, source: fields.source, user_agent: cellText(fields.userAgent), created_at: now, last_used_at: now, stopped: ''
  };
  deviceSheet().appendRow(DEVICE_HEADERS.map(function(h) { return device[h]; }));
  return device;
}

function migrationOpen() {
  return passcodeEnabled() && Date.now() < Number(scriptProp('MIGRATION_UNTIL') || 0);
}

// 合言葉を保存している端末を、端末ごとの鍵に切り替える。受付中だけ・台数の上限まで
function enrollDevice(body) {
  var auth = authenticate(body.apiKey);
  if (!auth || auth.device) return { success: false, error: 'Unauthorized' };
  if (!isDeviceKey(body.deviceKey)) return { success: false, error: 'bad_key' };
  if (!findDevice(body.deviceKey)) {
    if (!migrationOpen()) return { success: false, error: 'enroll_closed' };
    var count = deviceRows().filter(function(d) { return d.source !== 'google'; }).length;
    if (count >= MIGRATION_MAX_DEVICES) return { success: false, error: 'enroll_full' };
  }
  var tool = body.kind === 'tool';
  var device = registerDevice(body.deviceKey, {
    name: body.name, userAgent: body.userAgent, role: tool ? 'tool' : 'admin', source: tool ? 'tool' : 'migration'
  });
  return device ? { success: true, data: sessionInfo(device.role) } : { success: false, error: 'stopped' };
}

// Google が発行した本人確認の文字列を確かめる。正しければメールアドレス、だめなら空
function verifyGoogleToken(idToken) {
  var clientId = scriptProp('GOOGLE_CLIENT_ID');
  if (!clientId || typeof idToken !== 'string' || idToken.length > 4096) return '';
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return '';
  var t = JSON.parse(res.getContentText());
  if (t.aud !== clientId) return '';
  if (t.iss !== 'accounts.google.com' && t.iss !== 'https://accounts.google.com') return '';
  if (Number(t.exp) * 1000 < Date.now() || String(t.email_verified) !== 'true') return '';
  return String(t.email || '').toLowerCase();
}

function googleLogin(body, email) {
  if (!isDeviceKey(body.deviceKey)) return { success: false, error: 'bad_key' };
  var role = roleOfEmail(email);
  var device = registerDevice(body.deviceKey, {
    name: body.name, email: email, userAgent: body.userAgent, role: role, source: 'google'
  });
  return device ? { success: true, data: sessionInfo(role) } : { success: false, error: 'stopped' };
}

// ---- ここから下は Apps Script の画面で選んで「実行」する ----

// 公開の前に1回。Google ログインの確認に使う外部への通信を許可する
function authorizeLogin() {
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true });
  Logger.log('OK');
}

// 端末の切り替えの受付を開く（72時間で自動で閉じる）
function startMigration() {
  setScriptProp('MIGRATION_UNTIL', String(Date.now() + MIGRATION_HOURS * 3600 * 1000));
  Logger.log('受付を開きました。' + MIGRATION_HOURS + '時間で閉じます');
}

function checkMigration() {
  Logger.log('合言葉: ' + (passcodeEnabled() ? '使える' : '使えない') + ' / 切り替えの受付: ' + (migrationOpen() ? '開いている' : '閉じている'));
  deviceRows().forEach(function(d) {
    Logger.log([d.id, d.name, d.role, d.source, isoText(d.created_at), String(d.stopped).trim() ? '停止' : '有効', d.user_agent].join(' | '));
  });
}

// 共通の合言葉を使えなくし、受付を閉じる。締め出されないように、そろっていなければ何も変えない
function finishMigration() {
  var live = deviceRows().filter(function(d) { return !String(d.stopped).trim(); });
  var missing = [];
  if (live.filter(function(d) { return d.source === 'migration'; }).length < 2) missing.push('切り替わった端末が2台未満');
  if (!live.some(function(d) { return d.source === 'tool'; })) missing.push('Mac の台本の鍵がまだ（tools/migrate_tool_key.py）');
  if (!live.some(function(d) { return d.source === 'google' && roleOfEmail(String(d.email)) === 'admin'; })) missing.push('管理者の Google ログインがまだ一度も成功していない');
  if (missing.length) throw new Error('まだ合言葉を止められません: ' + missing.join(' / '));
  setScriptProp('PASSCODE_DISABLED', '1');
  setScriptProp('MIGRATION_UNTIL', '0');
  Logger.log('共通の合言葉を止めました。知らない端末がないか checkMigration で確かめてください');
}

// 戻す時: 合言葉をもう一度使えるようにする（端末ごとの鍵はそのまま使える）
function reopenPasscode() {
  setScriptProp('PASSCODE_DISABLED', '');
  Logger.log('合言葉をもう一度使えるようにしました');
}
