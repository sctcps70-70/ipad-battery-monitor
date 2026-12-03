/* 管理者登入（清華附小版）
 * 網頁任何人都打得開，但電量資料要「使用 Google 帳號登入」，
 * Apps Script 確認 Email 在管理者名單（ADMINS）上才會給資料。
 * GAS_URL：Apps Script 部署網址；CLIENT_ID：Google Cloud 的 OAuth 用戶端 ID（都是公開資訊，不是密碼）。
 */
(() => {
  'use strict';
  const GAS_URL = 'https://script.google.com/macros/s/AKfycbwXBDxOdxa2rrdP1eZ37HqjE0E05xKqqamgMLuNVFzts24TSq1uueWOaGLfHOGPXml1KA/exec';
  const CLIENT_ID = '1050593495219-r0m0nuappgcm71ha831fgkm7i6r8c2t5.apps.googleusercontent.com';
  const KEY = 'ipadBatt.idToken';

  let token = null;
  let waiting = [];
  let started = false;
  const $ = (s) => document.querySelector(s);
  const claims = (t) => {
    try { return JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch { return {}; }
  };
  const valid = (t) => !!t && (claims(t).exp || 0) * 1000 > Date.now() + 60000;
  try { const t = sessionStorage.getItem(KEY); if (valid(t)) token = t; } catch { /* 無痕模式 */ }

  function showUser() {
    const email = token ? claims(token).email : '';
    const el = $('#loginUser');
    if (el) el.textContent = email ? `👤 ${email}` : '';
    const out = $('#logoutBtn');
    if (out) out.hidden = !email;
  }

  function startGoogle() {
    if (started) return;
    if (!(window.google && google.accounts && google.accounts.id)) { setTimeout(startGoogle, 200); return; }
    started = true;
    google.accounts.id.initialize({ client_id: CLIENT_ID, callback: onCredential, auto_select: false, cancel_on_tap_outside: true });
    const box = $('#gsiBtn');
    box.textContent = '';
    google.accounts.id.renderButton(box, { theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill', locale: 'zh-TW' });
  }

  function showGate(msg) {
    $('#loginGate').hidden = false;
    $('#loginMsg').textContent = msg || '';
    startGoogle();
  }

  function onCredential(r) {
    token = r.credential;
    try { sessionStorage.setItem(KEY, token); } catch { /* 無痕模式 */ }
    $('#loginGate').hidden = true;
    showUser();
    const w = waiting; waiting = [];
    w.forEach((f) => f(token));
  }

  function getToken() {
    if (valid(token)) return Promise.resolve(token);
    token = null;
    showUser();
    return new Promise((res) => { waiting.push(res); showGate(); });
  }

  function invalid(msg) {
    token = null;
    try { sessionStorage.removeItem(KEY); } catch { /* 無痕模式 */ }
    showUser();
    showGate(msg);
  }

  // 給 app.js 用：登入後向 Apps Script 拿資料（回傳 JSON 物件）
  window.__loadData = async function load() {
    const t = await getToken();
    // 不加 Content-Type（瀏覽器預設 text/plain），Apps Script 才不會被 CORS 預檢擋下
    const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action: 'view', idToken: t }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body && body.ok === false) {
      invalid(body.error || '請重新登入');
      return load();
    }
    return body;
  };

  async function call(action, payload) {
    const t = await getToken();
    const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify(Object.assign({ action, idToken: t }, payload)) });
    const body = await res.json();
    if (body && body.ok === false) { invalid(body.error || '請重新登入'); throw new Error(body.error); }
    return body;
  }
  // 通知借用人第一步：拿每位借用人的信件草稿 { drafts: [{bk,name,unit,seat,hasEmail,count,deviceIds,subject,body}], skipped }
  window.__notifyPreview = (deviceIds) => call('notifyPreview', { deviceIds });
  // 第二步：寄出（可修改主旨與內容；收件人由伺服器依借用紀錄決定）→ { sent: [{name,count}], skipped }
  window.__notify = (drafts) => call('notify', { drafts });
  // 位置管理／平板車設定（回寫借用系統）
  window.__adminCall = (action, payload) => call(action, payload);

  window.__logout = () => {
    try { google.accounts.id.disableAutoSelect(); } catch { /* 還沒載入 */ }
    token = null;
    try { sessionStorage.removeItem(KEY); } catch { /* 無痕模式 */ }
    location.reload();  // 重新載入，畫面上的資料一起清掉
  };

  document.addEventListener('DOMContentLoaded', showUser);
})();
