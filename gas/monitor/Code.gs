/**
 * iPad 電量監控站：管理者專用網頁 ＋ 每 30 分鐘的鬧鐘（清華附小版）
 *
 * 網頁放在 GitHub Pages（https://sctcps70-70.github.io/ipad-battery-monitor/），任何人都打得開，
 * 但要按「使用 Google 帳號登入」，網頁把 Google 登入憑證送來這裡，Email 在 ADMINS 名單上才給資料。
 *   部署設定：執行身分＝我、存取權＝所有人
 * 鬧鐘：每 30 分鐘請 GitHub 跑一次抓電量的流程（GitHub 內建排程常延遲好幾小時）。
 *
 * 指令碼屬性（專案設定 → 指令碼屬性）：
 *   ADMINS        管理者 Email，多個用逗號分開，例如 a@gmail.com,b@gmail.com
 *   CLIENT_ID     Google Cloud 的 OAuth 用戶端 ID（登入按鈕用）
 *   INGEST_TOKEN  GitHub 送資料用的密碼（跟 GitHub Secret GAS_TOKEN 一樣）
 *   GITHUB_TOKEN  GitHub 金鑰（只有「啟動自動流程」權限），鬧鐘用
 *   DATA_FILE_ID  程式自動建立的雲端硬碟資料檔，不用手動填
 *
 * 電量資料存在部署者自己的 Google 雲端硬碟，沒有分享給任何人。
 */

var MAX_BYTES = 20 * 1024 * 1024;
var REPO = 'sctcps70-70/ipad-battery-monitor';
var WORKFLOW = 'monitor.yml';
var EVERY_MINUTES = 30;
var TRIGGER_TAG = 'every-' + EVERY_MINUTES + 'm';

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

function admins_() {
  return prop_('ADMINS').split(/[,\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(String);
}

/** 字串比對，避免用時間差猜密碼 */
function sameToken_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

var SITE_URL = 'https://sctcps70-70.github.io/ipad-battery-monitor/';

// ── 直接打開這個網址：引導到監控站網頁 ─────────────────────
function doGet() {
  return HtmlService.createHtmlOutput(
    '<meta charset="utf-8"><base target="_top"><div style="font-family:system-ui,sans-serif;text-align:center;margin-top:20vh;line-height:2">' +
    '<h2>🔌 iPad 電量監控站</h2><p><a href="' + SITE_URL + '" style="font-size:20px">前往監控站並登入 →</a></p></div>')
    .setTitle('iPad 電量監控站')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 檢查 Google 登入憑證，回傳 Email；不是管理者就丟出錯誤 */
function verify_(idToken) {
  if (!idToken) throw new Error('請先登入');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('登入已過期，請重新登入');
  var p = JSON.parse(res.getContentText());
  var clientId = prop_('CLIENT_ID');
  if (!clientId || p.aud !== clientId) throw new Error('登入已過期，請重新登入');
  if (p.iss !== 'accounts.google.com' && p.iss !== 'https://accounts.google.com') throw new Error('登入已過期，請重新登入');
  if (Number(p.exp) * 1000 < Date.now()) throw new Error('登入已過期，請重新登入');
  if (String(p.email_verified) !== 'true') throw new Error('沒有權限：這個 Google 帳號的 Email 尚未驗證');
  var email = String(p.email || '').toLowerCase();
  if (admins_().indexOf(email) < 0) throw new Error('沒有權限：' + email + ' 不在管理者名單上');
  return email;
}

// ── 網頁拿資料（帶 Google 登入憑證）／GitHub 送資料（帶密碼） ─────────
function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad json' }); }
  if (body.action === 'view') {
    try { verify_(body.idToken); } catch (err) { return json_({ ok: false, error: err.message }); }
    return ContentService.createTextOutput(readData_() || '{"devices":[]}').setMimeType(ContentService.MimeType.JSON);
  }
  if (!sameToken_(body.token, prop_('INGEST_TOKEN'))) return json_({ ok: false, error: 'unauthorized' });
  if (body.action === 'put') {
    if (!body.data || !body.data.devices) return json_({ ok: false, error: 'no data' });
    var text = JSON.stringify(body.data);
    if (text.length > MAX_BYTES) return json_({ ok: false, error: 'too large' });
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try { writeData_(text); } finally { lock.releaseLock(); }
    return json_({ ok: true, devices: body.data.devices.length });
  }
  if (body.action === 'get') {
    return ContentService.createTextOutput(readData_() || '{}').setMimeType(ContentService.MimeType.JSON);
  }
  return json_({ ok: false, error: 'unknown action' });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// 用 Drive API（drive.file 權限：只能碰這個程式自己建立的檔案）
function driveFetch_(url, opt) {
  opt = opt || {};
  opt.headers = Object.assign({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, opt.headers || {});
  opt.muteHttpExceptions = true;
  return UrlFetchApp.fetch(url, opt);
}

function readData_() {
  var id = prop_('DATA_FILE_ID');
  if (!id) return '';
  var res = driveFetch_('https://www.googleapis.com/drive/v3/files/' + id + '?alt=media');
  return res.getResponseCode() === 200 ? res.getContentText('UTF-8') : '';
}

function writeData_(text) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('DATA_FILE_ID');
  if (id) {
    var up = driveFetch_('https://www.googleapis.com/upload/drive/v3/files/' + id + '?uploadType=media', {
      method: 'patch', contentType: 'application/json; charset=utf-8', payload: text
    });
    if (up.getResponseCode() === 200) return;
    if (up.getResponseCode() !== 404) throw new Error('寫入失敗 HTTP ' + up.getResponseCode() + ' ' + up.getContentText().slice(0, 300));
  }
  var boundary = 'b' + Utilities.getUuid();
  var meta = JSON.stringify({ name: 'ipad-battery-data.json', mimeType: 'application/json' });
  var payload = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta +
    '\r\n--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + text + '\r\n--' + boundary + '--';
  var res = driveFetch_('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
    method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: payload
  });
  if (res.getResponseCode() !== 200) throw new Error('建立資料檔失敗 HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
  props.setProperty('DATA_FILE_ID', JSON.parse(res.getContentText()).id);
}

// ── 鬧鐘：每 30 分鐘請 GitHub 抓一次電量 ─────────────────────
function tick() {
  ensureTrigger_();
  var token = prop_('GITHUB_TOKEN');
  if (!token) throw new Error('尚未設定 GITHUB_TOKEN');
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO + '/actions/workflows/' + WORKFLOW + '/dispatches', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 204) throw new Error('啟動失敗 HTTP ' + code + '：' + res.getContentText().slice(0, 200));
  console.log('已請 GitHub 更新電量');
}

function ensureTrigger_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('TRIGGER_TAG') === TRIGGER_TAG) return;
  var old = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'tick'; });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(EVERY_MINUTES).create();
  old.forEach(function (t) { ScriptApp.deleteTrigger(t); });
  props.setProperty('TRIGGER_TAG', TRIGGER_TAG);
  console.log('觸發器已改成每 ' + EVERY_MINUTES + ' 分鐘一次');
}

/** 鬧鐘第一次設定：存好 GITHUB_TOKEN 後，在編輯器選 setupAlarm 執行一次 */
function setupAlarm() {
  PropertiesService.getScriptProperties().deleteProperty('TRIGGER_TAG');
  tick();
  console.log('鬧鐘設定完成：每 ' + EVERY_MINUTES + ' 分鐘觸發一次');
}

/** 第一次設定資料檔與密碼（已經做過，留著備用） */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('INGEST_TOKEN')) props.setProperty('INGEST_TOKEN', Utilities.getUuid() + Utilities.getUuid());
  if (!props.getProperty('ADMINS')) props.setProperty('ADMINS', Session.getEffectiveUser().getEmail());
  writeData_(readData_() || JSON.stringify({ devices: [] }));
  console.log('設定完成。管理者：' + props.getProperty('ADMINS'));
}

/** 測試用：確認雲端硬碟裡的資料 */
function checkData() {
  var d = JSON.parse(readData_() || '{}');
  console.log('資料時間：' + d.generatedAt + '，平板 ' + (d.devices || []).length + ' 台，學校：' + ((d.school || {}).shortName || ''));
}
