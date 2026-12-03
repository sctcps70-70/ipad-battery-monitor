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
 *   LOAN_SHEET_ID 資訊設備借用歸還系統（equipment-loan）的試算表 ID，用來顯示設備狀態與借用人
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
  if (body.action === 'view' || body.action === 'notify') {
    var email;
    try { email = verify_(body.idToken); } catch (err) { return json_({ ok: false, error: err.message }); }
    if (body.action === 'notify') {
      try { return json_(notifyBorrowers_(body.deviceIds, email)); } catch (err) { return json_({ ok: true, error: err.message, sent: [], skipped: [] }); }
    }
    return ContentService.createTextOutput(withLoans_(readData_())).setMimeType(ContentService.MimeType.JSON);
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

// ── 結合「資訊設備借用歸還系統」（equipment-loan）──────────────────
// 設備名稱「105IT-平板電腦#1-189(...)」：#車號-iPad編號，iPad編號＝Jamf 行動裝置 ID
// 指令碼屬性 LOAN_SHEET_ID：equipment-loan 的試算表 ID（只讀，不會改借用資料）
var LOAN_SHEETS = { equipment: '設備清冊', loans: '借用紀錄', users: '使用者' };
var ACTIVE_LOAN = ['借出中', '逾期'];

function loanPhone_(v) { var p = String(v == null ? '' : v).trim().replace(/[^0-9+]/g, ''); if (/^9\d{8}$/.test(p)) p = '0' + p; return p; }
function borrowerKey_(phone) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, 'bk:' + phone).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 10);
}
function ymd_(v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Taipei', 'yyyy-MM-dd') : String(v || '').trim(); }

/** 讀借用系統：回傳 { byJamfId: {id: {...}}, emails: {borrowerKey: email} } */
function loanIndex_() {
  var sid = prop_('LOAN_SHEET_ID');
  if (!sid) return null;
  var ss = SpreadsheetApp.openById(sid);
  var read = function (name) {
    var sh = ss.getSheetByName(name);
    return sh && sh.getLastRow() >= 2 ? sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues() : [];
  };
  var loans = {};
  read(LOAN_SHEETS.loans).forEach(function (r) {
    loans[String(r[0]).trim()] = { phone: loanPhone_(r[3]), name: String(r[4] || '').trim(), unit: String(r[5] || '').trim(),
      seat: String(r[6] || '').trim(), out: ymd_(r[7]), due: ymd_(r[8]), status: String(r[12] || '').trim() };
  });
  var emails = {};
  read(LOAN_SHEETS.users).forEach(function (r) {
    var p = loanPhone_(r[0]); if (p && r[2] && r[7] !== false) emails[borrowerKey_(p)] = String(r[2]).trim();
  });
  var today = ymd_(new Date());
  var byJamfId = {}, byCart = {};
  var loanOf = function (r) {
    var loan = loans[String(r[8] || '').trim()];
    if (!loan || ACTIVE_LOAN.indexOf(loan.status) < 0) return null;
    return { name: loan.name, unit: loan.unit, seat: loan.seat, out: loan.out, due: loan.due,
      overdue: !!loan.due && loan.due < today, bk: borrowerKey_(loan.phone), hasEmail: !!emails[borrowerKey_(loan.phone)] };
  };
  read(LOAN_SHEETS.equipment).forEach(function (r) {
    var name = String(r[1] || '');
    var c = /平板車#(\d+)/.exec(name);
    if (c) {  // 整車借用：「105IT-平板車#8(含平板8-121~8-150…)」
      byCart[String(Number(c[1]))] = { equipId: String(r[0]).trim(), equipName: name.trim(), status: String(r[7] || '').trim(), loan: loanOf(r) };
      return;
    }
    var m = /平板電腦#(\d+)-(\d+)/.exec(name);
    if (!m) return;
    var info = { equipId: String(r[0]).trim(), equipName: name.trim(), status: String(r[7] || '').trim(), loanCart: Number(m[1]) };
    var loan = loanOf(r);
    if (loan) info.loan = loan;
    byJamfId[String(Number(m[2]))] = info;
  });
  return { byJamfId: byJamfId, byCart: byCart, emails: emails };
}

/** Jamf 的實際車號：3-STU10 → 3；老師機 TEA03 → 3 */
function jamfCart_(d) {
  var m = /^(\d+)-/.exec(String(d.cart || ''));
  if (m) return Number(m[1]);
  if (d.kind === 'teacher' && d.slot != null) return Number(d.slot);
  return null;
}

/** 把借用資訊套到每台平板：單台借用優先；整台車借出時，車上沒有單獨借用的平板也算借出 */
function applyLoans_(devices, idx) {
  (devices || []).forEach(function (d) {
    var info = idx.byJamfId[String(Number(d.id))];
    var e = info ? JSON.parse(JSON.stringify(info)) : null;
    var n = jamfCart_(d);
    var cart = n != null ? idx.byCart[String(n)] : null;
    if (cart && cart.loan && !(e && e.loan)) {
      e = e || { equipId: '', equipName: '', status: '', loanCart: n };
      e.loan = JSON.parse(JSON.stringify(cart.loan));
      e.loan.viaCart = n;
      e.status = '借出中（整車）';
    }
    if (e) d.equip = e;
  });
}

/** 把借用資訊併進電量資料（網頁顯示用；不含手機與 Email） */
function withLoans_(text) {
  var idx; try { idx = loanIndex_(); } catch (e) { console.log('讀借用系統失敗：' + e.message); return text; }
  if (!idx) return text;
  var data = JSON.parse(text || '{"devices":[]}');
  applyLoans_(data.devices, idx);
  data.cartLoans = {};
  Object.keys(idx.byCart).forEach(function (n) {
    var c = idx.byCart[n];
    data.cartLoans[n] = { status: c.status, loan: c.loan };
  });
  data.loanLinked = true;
  return JSON.stringify(data);
}

/** 網頁按「通知借用人」：依借用人分組寄信 */
function notifyBorrowers_(deviceIds, adminEmail) {
  var idx = loanIndex_();
  if (!idx) throw new Error('尚未設定 LOAN_SHEET_ID');
  var data = JSON.parse(readData_() || '{"devices":[]}');
  applyLoans_(data.devices, idx);
  var byId = {}; (data.devices || []).forEach(function (d) { byId[String(d.id)] = d; });
  var groups = {}, skipped = [];
  (deviceIds || []).forEach(function (id) {
    var d = byId[String(id)], info = d && d.equip;
    if (!d || !info || !info.loan) { skipped.push(String(id)); return; }
    var g = groups[info.loan.bk] || (groups[info.loan.bk] = { loan: info.loan, items: [] });
    g.items.push({ d: d, info: info });
  });
  var label = { critical: '電量危險', low: '電量偏低', night: '半夜沒充飽', persist: '連續低電量', stale: '很久沒更新電量' };
  var sent = [];
  Object.keys(groups).forEach(function (bk) {
    var g = groups[bk], to = idx.emails[bk];
    if (!to) { skipped.push(g.loan.name + '（沒有 Email）'); return; }
    var rows = g.items.map(function (x) {
      var issues = (x.d.flags || []).map(function (f) { return label[f]; }).filter(Boolean).join('、') || '請確認電量';
      return '・' + (x.info.equipName || (x.d.cartLabel + ' ' + (x.d.slot == null ? '' : x.d.slot + ' 號'))) + '：電量 ' + (x.d.battery == null ? '?' : x.d.battery) + '%（' + issues + '）';
    });
    var body = [g.loan.name + ' 您好：', '',
      '您借用的平板電腦，電量監控站發現下列狀況，請協助處理：', ''].concat(rows).concat(['',
      '處理方式：',
      '1. 請把平板插上充電線充電，確認螢幕出現充電閃電符號。',
      '2. 若標示「很久沒更新電量」：請開機並連上學校 Wi-Fi，保持開機幾分鐘，系統下一輪（約 30 分鐘）就會更新。',
      '3. 若充電線或平板有問題，請帶到資訊組檢查。', '',
      '應歸還日：' + (g.loan.due || '—'), '',
      '清華附小資訊組 敬上']).join('\n');
    MailApp.sendEmail({ to: to, replyTo: adminEmail, subject: '【平板電量提醒】請協助充電或確認平板（' + g.items.length + ' 台）', body: body });
    sent.push({ name: g.loan.name, count: g.items.length });
  });
  console.log('通知借用人：' + adminEmail + ' 寄出 ' + sent.length + ' 位');
  return { ok: true, sent: sent, skipped: skipped };
}

/** 測試用：檢查借用系統的車號和 Jamf 車號是否對得起來 */
function checkLoanLink() {
  var idx = loanIndex_();
  var d = JSON.parse(readData_() || '{"devices":[]}');
  var matched = 0, same = 0, diff = [];
  (d.devices || []).forEach(function (x) {
    var info = idx.byJamfId[String(Number(x.id))];
    if (!info) return;
    matched++;
    var m = /^(\d+)-/.exec(String(x.cart || ''));
    if (m && Number(m[1]) === info.loanCart) same++; else if (diff.length < 8) diff.push(x.name + ' / ' + x.cartLabel + ' ↔ ' + info.equipName);
  });
  console.log('Jamf 平板 ' + (d.devices || []).length + ' 台，借用系統對到 ' + matched + ' 台，車號一致 ' + same + ' 台');
  if (diff.length) console.log('不一致範例：\n' + diff.join('\n'));
}
