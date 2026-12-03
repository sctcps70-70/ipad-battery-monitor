// 平板車 QR Code：每台車一張，掃描後打開 view.html?c=車輛代碼（代碼固定不變：改名、換車號、換平板都不用重印）
(function () {
  'use strict';
  const GAS_URL = 'https://script.google.com/macros/s/AKfycbwXBDxOdxa2rrdP1eZ37HqjE0E05xKqqamgMLuNVFzts24TSq1uueWOaGLfHOGPXml1KA/exec';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = new URL('view.html', location.href).href;

  function svg(text) {
    if (typeof qrcode !== 'function') return '<p class="note">QR Code 元件載入失敗，請重新整理</p>';
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  }

  function render(carts) {
    $('#qrSheet').innerHTML = carts.map((c) => {
      if (!c.code) {
        return `<div class="qr-card off" data-no="${c.no}">
        <label class="pick"><input type="checkbox" disabled> 不能列印</label>
        <div class="name">${c.no} 號車</div>
        <div class="no">還沒有車輛代碼</div>
        <div class="how">⚠️ 請等 1 分鐘後按重新整理</div>
        <div class="note">沒有代碼的 QR Code 不會印出來，避免貼到會失效的貼紙</div>
      </div>`;
      }
      const url = `${base}?c=${encodeURIComponent(c.code)}`;
      return `<div class="qr-card" data-no="${c.no}">
        <label class="pick"><input type="checkbox" checked> 列印</label>
        <div class="now">目前名稱：${esc(c.label)}（貼紙上不印，改名不用重印）</div>
        <div class="name">${c.no} 號車</div>
        <div class="no">${c.code ? `車輛代碼 <b>${esc(c.code)}</b>` : '（還沒有車輛代碼）'}</div>
        <div class="code">${svg(url)}</div>
        <div class="how">📱 掃描看這台平板車的電量</div>
        <div class="note">請連學校 Wi-Fi 再掃描・不用登入</div>
        <div class="url">${esc(url)}</div>
      </div>`;
    }).join('');
  }

  async function myIp() {
    for (const u of ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json']) {
      try { const j = await (await fetch(u, { cache: 'no-store' })).json(); if (j && j.ip) return j.ip; } catch (e) { /* 換下一個 */ }
    }
    return '';
  }

  async function load() {
    let carts = [];
    try {
      const body = await (await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action: 'publicView', ip: await myIp() }) })).json();
      if (body.ok) {
        const nos = new Map();
        (body.cartDefs || []).forEach((c) => nos.set(c.no, { label: c.label || `${c.no} 號車`, code: c.code || '' }));
        (body.devices || []).forEach((d) => { const m = /^(\d+)-STU$/.exec(d.cart || ''); if (m && !nos.has(Number(m[1]))) nos.set(Number(m[1]), { label: d.cartLabel, code: '' }); });
        carts = [...nos.entries()].sort((a, b) => a[0] - b[0]).map(([no, v]) => ({ no, label: v.label, code: v.code }));
        const miss = carts.filter((c) => !c.code).length;
        $('#qrHint').textContent = miss
          ? `共 ${carts.length} 台平板車，其中 ${miss} 台還沒拿到車輛代碼（系統剛更新，資料最多 5 分鐘才會換新）。請稍等再按重新整理。`
          : `共 ${carts.length} 台平板車。QR Code 用的是每台車固定的「車輛代碼」，之後改名、換班、換車號、平板搬來搬去都不用重印。`;
      }
    } catch (e) { /* 用預設的 1～9 號車 */ }
    if (!carts.length) {
      carts = Array.from({ length: 9 }, (_, i) => ({ no: i + 1, label: `${i + 1} 號車`, code: '' }));
      $('#qrHint').textContent = '讀不到平板車清單（要在學校網路才讀得到）。請到學校網路再開這頁，才會印出含「車輛代碼」的 QR Code。';
    }
    render(carts);
  }

  $('#qrSheet').addEventListener('change', (e) => { const card = e.target.closest('.qr-card'); if (card) card.classList.toggle('off', !e.target.checked); });
  $('#qrAll').addEventListener('click', () => document.querySelectorAll('.qr-card').forEach((c) => { const i = c.querySelector('input'); if (i.disabled) return; i.checked = true; c.classList.remove('off'); }));
  $('#qrNone').addEventListener('click', () => document.querySelectorAll('.qr-card').forEach((c) => { c.querySelector('input').checked = false; c.classList.add('off'); }));
  // 只算勾選的卡片，每 4 張換一頁
  window.addEventListener('beforeprint', () => {
    let i = 0;
    document.querySelectorAll('.qr-card').forEach((c) => { c.classList.remove('brk'); if (!c.classList.contains('off') && ++i % 4 === 0) c.classList.add('brk'); });
  });
  $('#qrPrint').addEventListener('click', () => window.print());
  load();
})();
