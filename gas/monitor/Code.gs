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
  if (body.action === 'view' || body.action === 'notify' || body.action === 'notifyPreview' || body.action === 'setPositions' || body.action === 'saveCarts') {
    var email;
    try { email = verify_(body.idToken); } catch (err) { return json_({ ok: false, error: err.message }); }
    if (body.action === 'setPositions') {
      try { return json_(setPositions_(body.moves, email)); } catch (err) { return json_({ ok: true, error: err.message }); }
    }
    if (body.action === 'saveCarts') {
      try { return json_(saveCarts_(body.carts, email)); } catch (err) { return json_({ ok: true, error: err.message }); }
    }
    if (body.action === 'notifyPreview') {
      try { return json_(notifyPreview_(body.deviceIds)); } catch (err) { return json_({ ok: true, error: err.message, drafts: [], skipped: [] }); }
    }
    if (body.action === 'notify') {
      try { return json_(notifyBorrowers_(body, email)); } catch (err) { return json_({ ok: true, error: err.message, sent: [], skipped: [] }); }
    }
    return ContentService.createTextOutput(withLoans_(readData_())).setMimeType(ContentService.MimeType.JSON);
  }
  // 老師在校內看平板車電量（不用登入；只回傳電量，不含任何借用人資料）
  if (body.action === 'publicView') {
    try { return json_(publicView_(body.ip)); } catch (err) { return json_({ ok: false, error: '暫時讀不到資料，請稍後再試' }); }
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
// 設備名稱「105IT-平板電腦#8-124(...)」：#車號-流水號；流水號＝Jamf 裝置名稱「iPad 124_8-STU04」的 124
// （不是 Jamf 行動裝置 ID）。對到後一律用借用系統的「設備編號」（PC000258）當唯一識別。
// 指令碼屬性 LOAN_SHEET_ID：equipment-loan 的試算表 ID（只讀，不會改借用資料）
var LOAN_SHEETS = { equipment: '設備清冊', loans: '借用紀錄', users: '使用者' };
var POS_SHEETS = { carts: '平板車', log: '位置異動紀錄' };
var CART_HEADERS = ['車號', '平板車名稱', '格數', '備註', '更新時間', '車輛代碼'];
var CART_CODE_COL = 6;  // 「平板車」第 6 欄：每台車固定的代碼（QR Code 用），產生後不再改
var POS_LOG_HEADERS = ['時間', '管理者', '設備編號', '硬體序號', '原車號', '原車內編號', '新車號', '新車內編號'];
var SERIAL_COL = 14;  // 設備清冊第 14 欄「硬體序號」（接在「車內編號」後面）
var ACTIVE_LOAN = ['借出中', '逾期'];

function loanPhone_(v) { var p = String(v == null ? '' : v).trim().replace(/[^0-9+]/g, ''); if (/^9\d{8}$/.test(p)) p = '0' + p; return p; }
function borrowerKey_(phone) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, 'bk:' + phone).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 10);
}
function ymd_(v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Taipei', 'yyyy-MM-dd') : String(v || '').trim(); }

/** 讀借用系統：回傳 { byNo: {流水號: [設備...]}, byCart: {車號: 整車借用}, emails: {borrowerKey: email} } */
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
  var byNo = {}, byCart = {}, bySerial = {};
  var loanOf = function (r) {
    var loan = loans[String(r[8] || '').trim()];
    if (!loan || ACTIVE_LOAN.indexOf(loan.status) < 0) return null;
    return { name: loan.name, unit: loan.unit, seat: loan.seat, out: loan.out, due: loan.due,
      overdue: !!loan.due && loan.due < today, bk: borrowerKey_(loan.phone), hasEmail: !!emails[borrowerKey_(loan.phone)] };
  };
  read(LOAN_SHEETS.equipment).forEach(function (r, i) {
    var name = String(r[1] || '');
    var c = /平板車#(\d+)/.exec(name);
    if (c) {  // 整車借用：「105IT-平板車#8(含平板8-121~8-150…)」
      byCart[String(Number(c[1]))] = { equipId: String(r[0]).trim(), equipName: name.trim(), status: String(r[7] || '').trim(), loan: loanOf(r) };
      return;
    }
    var m = /平板電腦#(\d+)-(\d+)/.exec(name);
    if (!m) return;
    var info = { equipId: String(r[0]).trim(), equipName: name.trim(), status: String(r[7] || '').trim(), loanCart: Number(m[1]),
      serial: String(r[SERIAL_COL - 1] || '').trim().toUpperCase(), row: i + 2,
      posCart: posNum_(r[11]), posSlot: posNum_(r[12]) };
    var loan = loanOf(r);
    if (loan) info.loan = loan;
    var k = String(Number(m[2]));
    (byNo[k] || (byNo[k] = [])).push(info);
    if (info.serial) bySerial[info.serial] = info;
  });
  var carts = {};
  read(POS_SHEETS.carts).forEach(function (r) {
    var n = posNum_(r[0]);
    if (n) carts[n] = { no: n, name: String(r[1] || '').trim(), slots: posNum_(r[2]) || 30, note: String(r[3] || '').trim(), code: String(r[CART_CODE_COL - 1] || '').trim().toUpperCase() };
  });
  return { byNo: byNo, byCart: byCart, bySerial: bySerial, carts: carts, emails: emails };
}

/** 車號、車內編號、格數：只收正整數（「1」「01」「1 號車」都算 1），其他當空白 */
function posNum_(v) {
  var m = /^\s*0*(\d+)/.exec(String(v == null ? '' : v));
  var n = m ? Number(m[1]) : 0;
  return n > 0 ? n : null;
}

function cartLabel_(n, idx) {
  var c = idx && idx.carts && idx.carts[n];
  return c && c.name ? c.name : n + ' 號車';
}

/** Jamf 裝置名稱裡的流水號：「iPad 124_8-STU04」→ 124 */
function jamfNo_(d) {
  var m = /^iPad\s*0*(\d+)/i.exec(String(d.name || ''));
  return m ? String(Number(m[1])) : null;
}

/** 找這台平板在借用系統的設備：流水號對；同號有兩筆時再用車號分辨 */
function findEquip_(d, idx) {
  var sn = String(d.serial || '').trim().toUpperCase();
  if (sn && idx.bySerial && idx.bySerial[sn]) return idx.bySerial[sn];  // 有序號就用序號（最準）
  var no = jamfNo_(d);
  var list = no ? idx.byNo[no] : null;
  if (!list || !list.length) return null;
  if (list.length === 1) return list[0];
  var n = jamfCart_(d);
  var hit = list.filter(function (e) { return e.loanCart === n; });
  return hit.length === 1 ? hit[0] : null;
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
    var info = findEquip_(d, idx);
    var e = info ? JSON.parse(JSON.stringify(info)) : null;
    if (e) { delete e.row; }
    // 位置以借用系統的「車號／車內編號」為準（有填才用；沒填照 Jamf 名稱）
    if (e && e.posCart && e.posSlot) {
      d.jamfCart = d.cart; d.jamfSlot = d.slot;
      d.cart = e.posCart + '-STU'; d.slot = e.posSlot; d.kind = 'student'; d.posFrom = 'loan';
    }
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
  // 平板車名稱：「1-STU」的車顯示成「平板車」工作表裡的名稱（沒設定就是「1 號車」）
  var nos = {};
  (data.devices || []).forEach(function (d) {
    var m = /^(\d+)-STU$/.exec(String(d.cart || ''));
    if (m) { d.cartLabel = cartLabel_(Number(m[1]), idx); nos[Number(m[1])] = true; }
  });
  data.carts = (data.carts || []).map(function (l) { var m = /^(\d+) 號車$/.exec(l); return m ? cartLabel_(Number(m[1]), idx) : l; });
  Object.keys(idx.carts).forEach(function (n) { nos[n] = true; });
  data.cartDefs = Object.keys(nos).map(Number).sort(function (a, b) { return a - b; }).map(function (n) {
    var c = idx.carts[n] || {};
    var label = cartLabel_(n, idx);
    if (data.carts.indexOf(label) < 0) data.carts.push(label);
    return { no: n, name: c.name || '', label: label, slots: c.slots || 30, note: c.note || '', code: c.code || '' };
  });
  data.cartLoans = {};
  Object.keys(idx.byCart).forEach(function (n) {
    var c = idx.byCart[n];
    data.cartLoans[n] = { status: c.status, loan: c.loan };
  });
  data.loanLinked = true;
  return JSON.stringify(data);
}

/** 依借用人把平板分組（只算借出中的） */
function groupByBorrower_(deviceIds) {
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
  return { idx: idx, groups: groups, skipped: skipped };
}

var FLAG_LABEL = { critical: '電量危險', low: '電量偏低', night: '半夜沒充飽', persist: '連續低電量', stale: '很久沒更新電量' };

/** 預設的信件內容（管理者在網頁上可以再修改） */
function draftOf_(g) {
  var rows = g.items.map(function (x) {
    var issues = (x.d.flags || []).map(function (f) { return FLAG_LABEL[f]; }).filter(Boolean).join('、') || '請確認電量';
    var place = x.d.cartLabel + (x.d.slot == null ? '' : ' ' + ('0' + x.d.slot).slice(-2) + ' 號');
    var equip = x.info.equipId ? x.info.equipId + '｜' + x.info.equipName.replace(/\(.*\)$/, '') : '';
    return '・' + (equip ? equip + '（' + place + '）' : place) + '：電量 ' + (x.d.battery == null ? '?' : x.d.battery) + '%（' + issues + '）';
  });
  var body = [g.loan.name + ' 您好：', '',
    '您借用的平板電腦，電量監控站發現下列狀況，請協助處理：', ''].concat(rows).concat(['',
    '處理方式：',
    '1. 請把平板插上充電線充電，確認螢幕出現充電閃電符號。',
    '2. 若標示「很久沒更新電量」：請開機並連上學校 Wi-Fi，保持開機幾分鐘，系統下一輪（約 30 分鐘）就會更新。',
    '3. 若充電線或平板有問題，請帶到資訊組檢查。', '',
    '應歸還日：' + (g.loan.due || '—'), '',
    '清華附小資訊組 敬上']).join('\n');
  return { subject: '【平板電量提醒】請協助充電或確認平板（' + g.items.length + ' 台）', body: body };
}

/** 網頁按「通知借用人」第一步：產生每位借用人的信件草稿（不寄出；不含 Email 與手機） */
function notifyPreview_(deviceIds) {
  var r = groupByBorrower_(deviceIds);
  var drafts = Object.keys(r.groups).map(function (bk) {
    var g = r.groups[bk], dr = draftOf_(g);
    return { bk: bk, name: g.loan.name, unit: g.loan.unit, seat: g.loan.seat, hasEmail: !!r.idx.emails[bk],
      count: g.items.length, deviceIds: g.items.map(function (x) { return String(x.d.id); }),
      equipIds: g.items.map(function (x) { return x.info.equipId || ''; }), subject: dr.subject, body: dr.body };
  });
  return { ok: true, drafts: drafts, skipped: r.skipped };
}

/** 第二步：寄出管理者確認／修改過的信。收件人一律由伺服器依借用紀錄決定，網頁不能指定 Email */
function notifyBorrowers_(req, adminEmail) {
  var drafts = req.drafts || [];
  var ids = [];
  drafts.forEach(function (x) { ids = ids.concat(x.deviceIds || []); });
  var r = groupByBorrower_(ids);
  var sent = [], skipped = r.skipped.slice();
  drafts.forEach(function (x) {
    var g = r.groups[x.bk];
    if (!g) { skipped.push(String(x.bk)); return; }
    var mine = (x.deviceIds || []).every(function (id) { return g.items.some(function (it) { return String(it.d.id) === String(id); }); });
    if (!mine) { skipped.push(g.loan.name + '（平板與借用人不符）'); return; }
    var to = r.idx.emails[x.bk];
    if (!to) { skipped.push(g.loan.name + '（沒有 Email）'); return; }
    var dr = draftOf_(g);
    var subject = String(x.subject || dr.subject).replace(/[\r\n]+/g, ' ').slice(0, 200);
    var body = String(x.body || dr.body).slice(0, 10000);
    MailApp.sendEmail({ to: to, replyTo: adminEmail, subject: subject, body: body });
    sent.push({ name: g.loan.name, count: g.items.length });
  });
  console.log('通知借用人：' + adminEmail + ' 寄出 ' + sent.length + ' 位');
  return { ok: true, sent: sent, skipped: skipped };
}

/** 測試用：檢查 Jamf 平板和借用系統對不對得起來（用裝置名稱的流水號） */
function checkLoanLink() {
  var idx = loanIndex_();
  var d = JSON.parse(readData_() || '{"devices":[]}');
  var matched = 0, same = 0, diff = [], miss = [];
  (d.devices || []).forEach(function (x) {
    var info = findEquip_(x, idx);
    if (!info) { if (miss.length < 40) miss.push(x.name); return; }
    matched++;
    if (info.loanCart === jamfCart_(x)) same++; else if (diff.length < 15) diff.push(x.name + '（Jamf ' + x.cartLabel + '）↔ ' + info.equipId + ' ' + info.equipName);
  });
  console.log('Jamf 平板 ' + (d.devices || []).length + ' 台，借用系統對到 ' + matched + ' 台，車號一致 ' + same + ' 台');
  if (diff.length) console.log('車號不一致：\n' + diff.join('\n'));
  if (miss.length) console.log('借用系統找不到：' + miss.join('、'));
}

/** 一次性：把 Jamf 的硬體序號寫進借用系統「設備清冊」第 14 欄「硬體序號」。
 *  只填空白的格子，已經有序號的不覆蓋；對不上或衝突的列在執行記錄。在編輯器選 fillSerials 執行。 */
function fillSerials() {
  var ss = SpreadsheetApp.openById(prop_('LOAN_SHEET_ID'));
  var sh = ss.getSheetByName(LOAN_SHEETS.equipment);
  if (sh.getMaxColumns() < SERIAL_COL) sh.insertColumnsAfter(sh.getMaxColumns(), SERIAL_COL - sh.getMaxColumns());
  var head = sh.getRange(1, SERIAL_COL);
  var title = String(head.getValue()).trim();
  if (!title) head.setValue('硬體序號');
  else if (title !== '硬體序號' && title !== '序號') throw new Error('設備清冊第 ' + SERIAL_COL + ' 欄已經是「' + head.getValue() + '」，請先確認');
  var idx = loanIndex_();
  var d = JSON.parse(readData_() || '{"devices":[]}');
  var noSerial = 0, written = 0, same = 0, conflict = [], miss = [], used = {};
  (d.devices || []).forEach(function (x) {
    if (!x.serial) { noSerial++; return; }
    var info = findEquip_(x, idx);
    if (!info) { miss.push(x.name + '（' + x.serial + '）'); return; }
    if (used[info.equipId]) { conflict.push(info.equipId + ' 同時對到 ' + used[info.equipId] + ' 和 ' + x.name); return; }
    used[info.equipId] = x.name;
    if (info.serial === x.serial) { same++; return; }
    if (info.serial && info.serial !== x.serial) { conflict.push(info.equipId + ' 已填 ' + info.serial + '，Jamf ' + x.name + ' 是 ' + x.serial); return; }
    sh.getRange(info.row, SERIAL_COL).setValue(x.serial);
    written++;
  });
  console.log('寫入序號 ' + written + ' 筆，原本就正確 ' + same + ' 筆，Jamf 沒有序號 ' + noSerial + ' 台');
  if (conflict.length) console.log('需要確認：\n' + conflict.join('\n'));
  if (miss.length) console.log('借用系統找不到：' + miss.join('、'));
}

// ── 位置管理：在監控站設定平板放在哪台車、哪一格，回寫借用系統 ──────────
function ensurePosSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, headers.length).setValues([headers]); sh.setFrozenRows(1); }
  return sh;
}

/** moves: [{ serial, cart, slot }]（cart、slot 空白＝移出車子）。用「硬體序號」找設備清冊那一列，只改更新時間、車號、車內編號 */
function setPositions_(moves, adminEmail) {
  moves = moves || [];
  if (!moves.length) return { ok: true, changed: 0 };
  if (moves.length > 600) throw new Error('一次最多 600 筆');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.openById(prop_('LOAN_SHEET_ID'));
    var sh = ss.getSheetByName(LOAN_SHEETS.equipment);
    var last = sh.getLastRow();
    if (last < 2) throw new Error('設備清冊沒有資料');
    var rows = sh.getRange(2, 1, last - 1, Math.max(SERIAL_COL, sh.getLastColumn())).getValues();
    var bySerial = {}, pos = {};
    rows.forEach(function (r, i) {
      var sn = String(r[SERIAL_COL - 1] || '').trim().toUpperCase();
      if (!sn) return;
      if (bySerial[sn] != null) throw new Error('設備清冊裡硬體序號 ' + sn + ' 重複（' + rows[bySerial[sn]][0] + '、' + r[0] + '），請先修正');
      bySerial[sn] = i;
      pos[sn] = { cart: posNum_(r[11]), slot: posNum_(r[12]) };
    });
    var plan = moves.map(function (m) {
      var sn = String(m.serial || '').trim().toUpperCase();
      if (bySerial[sn] == null) throw new Error('借用系統找不到硬體序號 ' + sn);
      var cart = posNum_(m.cart), slot = posNum_(m.slot);
      if (!!cart !== !!slot) throw new Error('硬體序號 ' + sn + '：車號和車內編號要一起填');
      return { sn: sn, i: bySerial[sn], cart: cart, slot: slot };
    });
    plan.forEach(function (p) { pos[p.sn] = { cart: p.cart, slot: p.slot }; });
    var used = {};
    Object.keys(pos).forEach(function (sn) {
      var p = pos[sn]; if (!p.cart || !p.slot) return;
      var k = p.cart + '-' + p.slot;
      if (used[k]) throw new Error(p.cart + ' 號車 ' + p.slot + ' 號同時有兩台（' + rows[bySerial[used[k]]][0] + '、' + rows[bySerial[sn]][0] + '）');
      used[k] = sn;
    });
    var now = new Date(), log = [];
    plan.forEach(function (p) {
      var r = rows[p.i];
      sh.getRange(p.i + 2, 11, 1, 3).setValues([[now, p.cart || '', p.slot || '']]);
      log.push([now, adminEmail, r[0], p.sn, r[11], r[12], p.cart || '', p.slot || '']);
    });
    var lg = ensurePosSheet_(ss, POS_SHEETS.log, POS_LOG_HEADERS);
    if (log.length) lg.getRange(lg.getLastRow() + 1, 1, log.length, POS_LOG_HEADERS.length).setValues(log);
    console.log('位置異動：' + adminEmail + ' 改了 ' + plan.length + ' 台');
    return { ok: true, changed: plan.length };
  } finally { lock.releaseLock(); }
}

/** carts: [{ no, name, slots, note }]：寫進「平板車」工作表（依車號新增或更新） */
function saveCarts_(carts, adminEmail) {
  carts = carts || [];
  var ss = SpreadsheetApp.openById(prop_('LOAN_SHEET_ID'));
  var sh = ensurePosSheet_(ss, POS_SHEETS.carts, CART_HEADERS);
  var last = sh.getLastRow();
  if (!sh.getRange(1, CART_CODE_COL).getValue()) sh.getRange(1, CART_CODE_COL).setValue(CART_HEADERS[CART_CODE_COL - 1]);
  var rows = last >= 2 ? sh.getRange(2, 1, last - 1, CART_HEADERS.length).getValues() : [];
  var at = {}, used = {};
  rows.forEach(function (r, i) { var n = posNum_(r[0]); if (n) at[n] = i; var k = String(r[CART_CODE_COL - 1] || '').trim().toUpperCase(); if (k) used[k] = true; });
  var now = new Date(), seen = {};
  carts.forEach(function (c) {
    var n = posNum_(c.no);
    if (!n) throw new Error('車號要是正整數');
    if (seen[n]) throw new Error(n + ' 號車重複'); seen[n] = true;
    var row = [n, String(c.name || '').trim().slice(0, 40), Math.min(60, posNum_(c.slots) || 30), String(c.note || '').trim().slice(0, 100), now];
    if (at[n] != null) {
      sh.getRange(at[n] + 2, 1, 1, row.length).setValues([row]);  // 只改前 5 欄，車輛代碼不動
      if (!String(rows[at[n]][CART_CODE_COL - 1] || '').trim()) sh.getRange(at[n] + 2, CART_CODE_COL).setValue(newCartCode_(used));
    } else sh.appendRow(row.concat([newCartCode_(used)]));
  });
  console.log('平板車設定：' + adminEmail + ' 更新 ' + carts.length + ' 台');
  return { ok: true, saved: carts.length };
}

/** 車輛代碼：C＋4 碼（不用 0/O/1/I/L 這些容易看錯的字），一台車一個，產生後固定不變 */
function newCartCode_(used) {
  var abc = '23456789ABCDEFGHJKMNPQRSTUVWXYZ', code;
  do { code = 'C'; for (var i = 0; i < 4; i++) code += abc.charAt(Math.floor(Math.random() * abc.length)); } while (used[code]);
  used[code] = true;
  return code;
}

/** 有平板、但「平板車」工作表還沒有代碼的車，補上代碼（沒有那一列就新增一列）。回傳補了幾台 */
function ensureCartCodes_(nos) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.openById(prop_('LOAN_SHEET_ID'));
    var sh = ensurePosSheet_(ss, POS_SHEETS.carts, CART_HEADERS);
    if (!sh.getRange(1, CART_CODE_COL).getValue()) sh.getRange(1, CART_CODE_COL).setValue(CART_HEADERS[CART_CODE_COL - 1]);
    var last = sh.getLastRow();
    var rows = last >= 2 ? sh.getRange(2, 1, last - 1, CART_HEADERS.length).getValues() : [];
    var at = {}, used = {}, added = 0, now = new Date();
    rows.forEach(function (r, i) { var n = posNum_(r[0]); if (n) at[n] = i; var k = String(r[CART_CODE_COL - 1] || '').trim().toUpperCase(); if (k) used[k] = true; });
    nos.forEach(function (n) {
      if (at[n] == null) { sh.appendRow([n, '', 30, '', now, newCartCode_(used)]); added++; }
      else if (!String(rows[at[n]][CART_CODE_COL - 1] || '').trim()) { sh.getRange(at[n] + 2, CART_CODE_COL).setValue(newCartCode_(used)); added++; }
    });
    if (added) console.log('補上車輛代碼：' + added + ' 台');
    return added;
  } finally { lock.releaseLock(); }
}

// ── 老師用：校內網路看平板車電量 ───────────────────────────────
// 限制方式：網頁先查自己的對外 IP 再送來比對（指令碼屬性 VIEW_IP_PREFIX，預設 163.19.142.）。
// 這只是「方便的門檻」不是嚴格的安全機制，所以只回傳電量，不含姓名、序號、設備編號、借用資料。
function publicView_(ip) {
  var prefix = prop_('VIEW_IP_PREFIX') || '163.19.142.';
  ip = String(ip || '').trim();
  if (!ip || ip.indexOf(prefix) !== 0) return { ok: false, error: '只有在學校網路裡才能查看（目前網路 IP：' + (ip || '查不到') + '）' };
  var cache = CacheService.getScriptCache();
  var hit = cache.get('publicView');
  if (hit) return JSON.parse(hit);
  var data = JSON.parse(withLoans_(readData_()) || '{"devices":[]}');
  var noCode = (data.cartDefs || []).filter(function (c) { return !c.code; }).map(function (c) { return c.no; });
  if (noCode.length && ensureCartCodes_(noCode)) data = JSON.parse(withLoans_(readData_()) || '{"devices":[]}');
  var out = {
    ok: true, generatedAt: data.generatedAt, school: data.school, thresholds: data.thresholds, carts: data.carts || [],
    cartDefs: (data.cartDefs || []).map(function (c) { return { no: c.no, label: c.label, slots: c.slots, code: c.code }; }),
    devices: (data.devices || []).filter(function (d) { return d.kind === 'student' && d.slot != null; }).map(function (d) {
      return { cart: d.cart, cartLabel: d.cartLabel, slot: d.slot, teacher: !!d.teacher, battery: d.battery,
        flags: (d.flags || []).filter(function (f) { return ['critical', 'low', 'night', 'persist', 'stale'].indexOf(f) >= 0; }), reportedAt: d.reportedAt };
    })
  };
  var text = JSON.stringify(out);
  if (text.length < 90000) cache.put('publicView', text, 300);  // 5 分鐘內同一份，減少讀試算表的次數
  return out;
}
