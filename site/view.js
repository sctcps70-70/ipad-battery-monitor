// 老師用：在學校網路裡看平板車電量（不用登入，只有電量，沒有任何借用人資料）
(function () {
  'use strict';
  const GAS_URL = 'https://script.google.com/macros/s/AKfycbwXBDxOdxa2rrdP1eZ37HqjE0E05xKqqamgMLuNVFzts24TSq1uueWOaGLfHOGPXml1KA/exec';
  const PICK_KEY = 'ipadViewCart';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let data = null;
  // 平板車上的 QR Code：view.html?c=車輛代碼（每台車固定，改名、換車號、換平板都不用重印）；舊的 ?cart=車號 也可以
  const qs = new URLSearchParams(location.search);
  const urlCode = (qs.get('c') || '').trim().toUpperCase();
  const urlNo = Number(qs.get('cart')) || null;
  const urlCart = urlCode || urlNo;
  let urlApplied = false, notFound = '';

  const PROBLEM = ['critical', 'low', 'night', 'persist'];
  const isStale = (d) => d.flags.includes('stale') || d.battery == null;
  const level = (d) => (isStale(d) ? 'stale' : d.battery < data.thresholds.critical ? 'crit' : d.battery < data.thresholds.low ? 'low' : 'ok');
  const COLOR = { ok: 'var(--ok)', low: 'var(--low)', crit: 'var(--crit)', stale: 'var(--stale)' };
  const when = (iso) => { if (!iso) return '—'; const t = new Date(iso); return `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
  const ago = (iso) => { if (!iso) return ''; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m} 分鐘前` : m < 1440 ? `${Math.round(m / 60)} 小時前` : `${Math.round(m / 1440)} 天前`; };

  function pie(list) {
    const n = list.length || 1, c = { ok: 0, low: 0, crit: 0, stale: 0 };
    list.forEach((d) => { c[level(d)]++; });
    const a = (c.ok / n) * 100, b = a + (c.low / n) * 100, e = b + (c.crit / n) * 100;
    const pct = (k) => Math.round((c[k] / n) * 100);
    return `<div class="pie-wrap" title="50% 以上 ${c.ok} 台・20–49% ${c.low} 台・低於 20% ${c.crit} 台・沒更新電量 ${c.stale} 台"><div class="pie" style="background:conic-gradient(var(--ok) 0 ${a}%, var(--low) ${a}% ${b}%, var(--crit) ${b}% ${e}%, var(--stale) ${e}% 100%)"><span>${Math.round(a)}%</span></div>
      <ul class="pie-key"><li><i style="--k:var(--ok)"></i>${pct('ok')}%</li><li><i style="--k:var(--low)"></i>${pct('low')}%</li><li><i style="--k:var(--crit)"></i>${pct('crit')}%</li><li><i style="--k:var(--stale)"></i>${pct('stale')}%</li></ul></div>`;
  }

  function groups() {
    const g = new Map();
    data.devices.forEach((d) => { if (!g.has(d.cartLabel)) g.set(d.cartLabel, []); g.get(d.cartLabel).push(d); });
    const order = data.carts || [];
    return [...g.keys()].sort((a, b) => ((order.indexOf(a) + 999) % 999) - ((order.indexOf(b) + 999) % 999))
      .map((k) => [k, g.get(k).sort((a, b) => a.slot - b.slot)]);
  }

  function render() {
    const all = groups();
    let pick = $('#vwCart').value;
    if (urlCart && !urlApplied) {
      urlApplied = true;
      const def = urlCode ? (data.cartDefs || []).find((c) => String(c.code || '').toUpperCase() === urlCode) : null;
      const no = def ? def.no : urlNo;
      const hit = no && all.find(([, list]) => list.some((d) => d.cart === `${no}-STU`));
      if (hit) pick = hit[0];
      else if (urlCode && !def) notFound = `找不到代碼 ${urlCode} 的平板車，先顯示全部。`;
    }
    if (pick && !all.some(([k]) => k === pick)) pick = '';
    const sel = $('#vwCart'), keep = pick;
    sel.innerHTML = '<option value="">全部平板車</option>' + all.map(([k]) => `<option ${k === keep ? 'selected' : ''}>${esc(k)}</option>`).join('');
    const shown = pick ? all.filter(([k]) => k === pick) : all;
    $('#vwTitle').textContent = pick ? `🛒 ${pick}` : '🛒 全部平板車';
    $('#vwStatus').textContent = `${notFound}資料更新於 ${when(data.generatedAt)}（${ago(data.generatedAt)}）`;
    $('#vwCarts').classList.toggle('one', !!pick);
    $('#vwCarts').innerHTML = shown.map(([k, list]) => {
      const bad = list.filter((d) => !isStale(d) && d.flags.some((f) => PROBLEM.includes(f))).length;
      const stale = list.filter(isStale).length;
      return `<div class="cart"><div class="cart-head with-pie">${pie(list)}<h3>${esc(k)}</h3>
        <span class="sum">${list.length} 台${bad ? `・<b>${bad} 台要檢查</b>` : '・正常'}${stale ? `・${stale} 台沒更新電量` : ''}</span></div>
        <div class="slots">${list.map((d) => {
          const lv = level(d), flag = !isStale(d) && d.flags.some((f) => PROBLEM.includes(f));
          const c = COLOR[lv], o = d.flags.includes('night') || d.flags.includes('persist') ? 'var(--night)' : c;
          return `<div class="slot ${lv === 'stale' ? 'stale' : ''} ${flag ? 'flag' : ''}" style="--c:${c};--p:${d.battery ?? 0};--o:${o}" title="${d.slot} 號${d.teacher ? '（老師機）' : ''}：${d.battery ?? '?'}%（${ago(d.reportedAt)}更新電量）">
            <span class="n">${String(d.slot).padStart(2, '0')}${d.teacher ? '師' : ''}</span><span class="v">${d.battery ?? '?'}</span></div>`;
        }).join('')}</div></div>`;
    }).join('') || '<div class="vw-msg">沒有資料</div>';
  }

  async function myIp() {
    const tries = ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json'];
    for (const u of tries) {
      try { const r = await fetch(u, { cache: 'no-store' }); const j = await r.json(); if (j && j.ip) return j.ip; } catch (e) { /* 換下一個 */ }
    }
    return '';
  }

  async function load() {
    $('#vwStatus').textContent = '讀取中…';
    try {
      const ip = await myIp();
      const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action: 'publicView', ip }) });
      const body = await res.json();
      if (!body.ok) {
        $('#vwStatus').textContent = '';
        $('#vwCarts').classList.remove('one');
        $('#vwCarts').innerHTML = `<div class="vw-msg"><b>${esc(body.error || '讀不到資料')}</b><br>請在學校裡連上學校網路再打開這一頁。</div>`;
        return;
      }
      data = body;
      render();
    } catch (e) {
      $('#vwStatus').textContent = '';
      $('#vwCarts').innerHTML = '<div class="vw-msg"><b>讀不到資料</b><br>請確認網路後按「重新整理」。</div>';
    }
  }

  try { const saved = localStorage.getItem(PICK_KEY); if (saved && !urlCart) $('#vwCart').innerHTML += `<option selected>${esc(saved)}</option>`; } catch (e) { /* 無痕模式 */ }
  $('#vwCart').addEventListener('change', (e) => { try { localStorage.setItem(PICK_KEY, e.target.value); } catch (x) { /* 無痕模式 */ } if (data) render(); });
  $('#vwReload').addEventListener('click', load);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && data && Date.now() - Date.parse(data.generatedAt) > 10 * 60000) load(); });
  setInterval(load, 10 * 60000);
  load();
})();
