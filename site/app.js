(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const DONE_KEY = 'ipadBatt.done.v1';
  const PREF_KEY = 'ipadBatt.pref.v1';
  const REFRESH_MS = 5 * 60 * 1000;
  // 每 30 分鐘抓一次；保留排程與發布延遲空間，超過 70 分鐘才提醒「可能延遲」
  const STALE_DATA_MIN = 70;
  const APP_VERSION = '1.18.0'; // 改版時同步改 sw.js、version.json、index.html 的 ?v=
  const FLAG = {
    critical: { t: '電量危險', c: 'var(--crit)' },
    low: { t: '電量偏低', c: 'var(--low)' },
    night: { t: '半夜沒充飽', c: 'var(--night)' },
    persist: { t: '連續低電量', c: 'var(--crit)' },
    stale: { t: '很久沒更新電量', c: 'var(--stale)' },
  };
  const PROBLEM = ['critical', 'low', 'night', 'persist'];
  let data = null;
  let done = load(DONE_KEY, {});
  const pref = Object.assign({ showTeacher: false, hideDone: false }, load(PREF_KEY, {}));
  // 位置管理（✏️ 編輯位置）的暫存：id → { cart, slot }
  const POS = { on: false, pos: new Map(), orig: new Map(), sel: new Set() };

  function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式 */ } }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function color(d) {
    if (d.flags.includes('stale')) return 'var(--stale)';
    if (d.battery == null) return 'var(--stale)';
    if (d.battery < data.thresholds.critical) return 'var(--crit)';
    if (d.battery < data.thresholds.low) return 'var(--low)';
    return 'var(--ok)';
  }
  function ago(iso) {
    if (!iso) return '從未更新電量';
    const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return `${Math.round(m)} 分鐘前`;
    if (m < 60 * 24) return `${Math.round(m / 60)} 小時前`;
    const d = Math.round(m / 1440);
    return d < 60 ? `${d} 天前` : `${Math.round(d / 30)} 個月前`;
  }
  function when(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  // 格號：名稱最後是「數字-數字」時（例：TEA-1-30）顯示 1-30，避免幾台都顯示成 30 分不出來
  const slotNo = (d) => {
    if (d.slot == null) return '—';
    const m = /(?:^|[-_])(\d+)[-_](\d+)$/.exec(d.name || '');
    return m && Number(m[2]) === d.slot ? `${Number(m[1])}-${String(d.slot).padStart(2, '0')}` : String(d.slot).padStart(2, '0');
  };
  const where = (d) => d.kind === 'other' ? d.name : `${d.cartLabel}${d.slot != null ? ` ${slotNo(d)} 號` : ''}${d.teacher ? '（老師機）' : ''}`;
  const doneKey = (d) => `${d.id}@${d.reportedAt}`;
  const isDone = (d) => !!done[doneKey(d)];
  // 待檢查卡片：電量還夠、只是半夜沒充飽的，改用紫色（跟「半夜沒充飽」標籤同色），避免綠色被誤會成沒問題
  const todoColor = (d) => (color(d) === 'var(--ok)' && d.flags.includes('night') ? 'var(--night)' : color(d));
  const batt = (d, c = color(d)) => `<span class="batt" style="--c:${c};--p:${d.battery ?? 0}"><span>${d.battery ?? '?'}%</span></span>`;
  const tags = (d) => d.flags.filter((f) => FLAG[f]).map((f) => `<span class="tag" style="--t:${FLAG[f].c}">${FLAG[f].t}</span>`).join('');

  // ── 借用系統（equipment-loan）資訊 ─────────────────────────
  const lentTo = (d) => (d.equip && d.equip.loan) || null;
  const who = (l) => `${l.name}${l.unit ? `（${l.unit}${l.seat ? ` ${l.seat} 號` : ''}）` : ''}`;
  const eid = (d) => (d.equip && d.equip.equipId) || '';
  // 每台車的電量圓餅圖：綠（50% 以上）／橘（20–49%）／紅（低於 20%）／灰（很久沒更新電量）
  function cartPie(list) {
    const n = list.length || 1, c = { ok: 0, low: 0, crit: 0, stale: 0 };
    list.forEach((d) => { c[level(d)]++; });
    const p = (k) => Math.round((c[k] / n) * 1000) / 10;
    const a = (c.ok / n) * 100, b = a + (c.low / n) * 100, e = b + (c.crit / n) * 100;
    const tip = `50% 以上 ${c.ok} 台（${p('ok')}%）・20–49% ${c.low} 台（${p('low')}%）・低於 20% ${c.crit} 台（${p('crit')}%）・沒更新電量 ${c.stale} 台（${p('stale')}%）`;
    return `<div class="pie-wrap" title="${tip}"><div class="pie" style="background:conic-gradient(var(--ok) 0 ${a}%, var(--low) ${a}% ${b}%, var(--crit) ${b}% ${e}%, var(--stale) ${e}% 100%)"><span>${Math.round(a)}%</span></div>
      <ul class="pie-key"><li><i style="--k:var(--ok)"></i>${Math.round(p('ok'))}%</li><li><i style="--k:var(--low)"></i>${Math.round(p('low'))}%</li><li><i style="--k:var(--crit)"></i>${Math.round(p('crit'))}%</li><li><i style="--k:var(--stale)"></i>${Math.round(p('stale'))}%</li></ul></div>`;
  }
  const needsCare = (d) => isProblem(d) || d.flags.includes('stale');
  // 王小盛 → 王O盛（格子圖上用遮罩姓名）
  const maskName = (n) => { const c = [...String(n || '')]; return c.length <= 1 ? c.join('') : c.length === 2 ? `${c[0]}O` : c[0] + 'O'.repeat(c.length - 2) + c[c.length - 1]; };
  const cartLoanOf = (n) => (data.cartLoans && n != null && data.cartLoans[n] && data.cartLoans[n].loan) || null;
  function loanText(d) {
    if (!d.equip) return '';
    const l = lentTo(d);
    if (l) return `${l.viaCart ? `整車借出（${l.viaCart} 號車）` : '借出中'}：${who(l)}${l.overdue ? '・已逾期' : ''}`;
    return `狀態：${d.equip.status || '—'}`;
  }
  const loanBadge = (d) => {
    if (!d.equip) return '';
    const l = lentTo(d);
    const cls = l ? (l.overdue ? 'over' : 'lent') : (['可借用'].includes(d.equip.status) ? 'free' : 'off');
    return `<span class="loan-badge ${cls}">${esc(loanText(d))}</span>`;
  };
  // 很久沒更新電量：每個清單都附上排除方式
  const STALE_FIX = [
    '找到平板：狀態是「借出中」就先聯絡借用人帶回或開機；在車上就看是不是放錯格。',
    '開機充電：按住電源鍵開機；沒反應就插電充 15 分鐘再開機。',
    '連上 Wi-Fi：到「設定 → Wi-Fi」確認連上學校網路（不是手機熱點）。',
    '等它更新電量：開機連網後保持亮螢幕幾分鐘，下一輪（約 30 分鐘）就會更新；急的話請資訊組在 Jamf 按「更新清查」。',
    '還是沒更新電量：可能被移除管理描述檔、送修或遺失，請交給資訊組檢查。',
  ];
  const staleFixHtml = (cls) => `<div class="${cls}"><b>🔧 沒更新電量的排除方式</b><ol>${STALE_FIX.map((t) => `<li>${t}</li>`).join('')}</ol></div>`;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function fetchData() {
    const st = $('#status');
    try {
      if (window.__loadData) {
        data = await window.__loadData();  // 管理者登入版：向 Apps Script 拿資料
      } else {
        const res = await fetch(`data.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(res.status);
        data = await res.json();
      }
      // 清掉已經不存在的打勾紀錄（平板回報新電量後，舊的勾自動失效）
      const valid = new Set(data.devices.map(doneKey));
      done = Object.fromEntries(Object.entries(done).filter(([k]) => valid.has(k)));
      save(DONE_KEY, done);
      render();
    } catch (e) {
      st.className = 'status error';
      $('#statusText').textContent = '讀取資料失敗，稍後會自動再試';
    }
  }

  // 學校名稱與門檻數字來自 config.json（由 fetch_jamf.py 寫進 data.json）
  function applyConfig() {
    const sc = data.school || {}, th = data.thresholds;
    document.querySelectorAll('[data-school]').forEach((el) => { if (sc[el.dataset.school]) el.textContent = sc[el.dataset.school]; });
    if (sc.shortName) document.title = `iPad 電量監控站｜${sc.shortName}${sc.team || ''}`;
    const hm = (s) => (s ? s.replace(/^0(\d):/, '$1:') : s);
    const v = { low: th.low, critical: th.critical, lowMinus1: th.low - 1, nightFull: th.nightFull,
      staleDays: Math.round(th.staleHours / 24), nightStart: hm(th.nightStart), nightEnd: hm(th.nightEnd) };
    document.querySelectorAll('[data-t]').forEach((el) => { if (v[el.dataset.t] != null) el.textContent = v[el.dataset.t]; });
  }

  function renderStatus() {
    const age = (Date.now() - Date.parse(data.generatedAt)) / 60000;
    $('#status').className = 'status ' + (age < STALE_DATA_MIN ? 'fresh' : 'old');
    $('#statusText').textContent = `資料更新於 ${when(data.generatedAt)}（${ago(data.generatedAt)}）${data.inventoryCommandAt ? `・${ago(data.inventoryCommandAt)}已請平板回報` : ''}${age >= STALE_DATA_MIN ? '・自動更新可能延遲' : ''}`;
  }

  // 上方數字卡片的篩選：null＝全部要檢查的；critical＝低於 20%；night＝半夜沒充飽；low50＝全校低於 50%
  let todoFilter = null;
  const FILTER_LABEL = { critical: () => `學生機低於 ${data.thresholds.critical}%`, night: () => '半夜沒充飽', low50: () => `全校低於 ${data.thresholds.low}%` };
  function shownTodo() {
    if (todoFilter === 'low50') return data.devices.filter((d) => d.battery != null && d.battery < data.thresholds.low && !d.flags.includes('stale')).sort((a, b) => (isDone(a) - isDone(b)) || (a.battery - b.battery));
    const items = todoItems();
    if (todoFilter === 'critical') return items.filter((d) => d.flags.includes('critical'));
    if (todoFilter === 'night') return items.filter((d) => d.flags.includes('night'));
    return items;
  }
  function todoItems() {
    return data.devices
      .filter((d) => d.kind === 'student' || d.kind === 'teacher')  // 老師機（各車 30 號）一律列入
      .filter((d) => !d.flags.includes('stale') && d.flags.some((f) => PROBLEM.includes(f)))
      .sort((a, b) => (isDone(a) - isDone(b)) || ((b.flags.includes('critical') || b.flags.includes('persist')) - (a.flags.includes('critical') || a.flags.includes('persist'))) || (a.battery - b.battery));
  }

  function renderTiles() {
    const s = data.summary, th = data.thresholds;
    const lowAll = data.devices.filter((d) => d.battery != null && d.battery < data.thresholds.low && !d.flags.includes('stale')).length;
    const tiles = [
      { n: s.needCheck, l: '學生機要檢查', sub: '充電車上電量有狀況', c: 'var(--brand)', go: '#todo', f: '' },
      { n: data.devices.filter((d) => d.kind === 'student' && d.flags.includes('critical') && !d.flags.includes('stale')).length, l: `學生機低於 ${th.critical}%`, sub: '最優先處理', c: 'var(--crit)', go: '#todo', f: 'critical' },
      { n: data.devices.filter((d) => d.flags.includes('night')).length, l: '半夜沒充飽', sub: `${nightRange()} 回報不到 ${th.nightFull}%`, c: 'var(--night)', go: '#todo', f: 'night' },
      { n: lowAll, l: `全校低於 ${th.low}%`, sub: `含老師機・共 ${s.total} 台`, c: 'var(--low)', go: '#todo', f: 'low50' },
      { n: s.stale, l: `${staleDays()} 天以上沒更新電量`, sub: '電量資料已過期', c: 'var(--stale)', go: '#staleList' },
    ];
    $('#tiles').innerHTML = tiles.map((t, i) => `<button class="tile${t.f && t.f === todoFilter ? ' active' : ''}" data-go="${t.go}"${t.f != null ? ` data-filter="${t.f}"` : ''} style="--c:${t.c}" title="${t.f ? '點一下只看這些平板' : ''}"><div class="num">${t.n}</div><div class="lbl">${t.l}</div><small>${t.sub}</small></button>`).join('');
    $('#tiles').querySelectorAll('.tile').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.filter != null) { todoFilter = b.dataset.filter || null; renderTodo(); }
      const sec = document.querySelector(b.dataset.go).closest('section.panel');
      if (sec && TABS.includes(sec.id)) showTab(sec.id);
      $('#tabs').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
  }

  const staleDays = () => Math.round(data.thresholds.staleHours / 24);
  const nightRange = () => `${(data.thresholds.nightStart || '00:00').replace(/^0(\d):/, '$1:')}–${(data.thresholds.nightEnd || '07:30').replace(/^0(\d):/, '$1:')}`;

  function renderTodo() {
    let items = shownTodo();
    if (pref.hideDone) items = items.filter((d) => !isDone(d));
    document.querySelectorAll('#tiles .tile').forEach((b) => b.classList.toggle('active', !!todoFilter && b.dataset.filter === todoFilter));
    const chip = todoFilter ? `<div class="filter-chip">只看：<b>${FILTER_LABEL[todoFilter]()}</b>（${items.length} 台）<button type="button" class="btn-ghost" data-clear-filter>✕ 顯示全部要檢查的</button></div>` : '';
    $('#todoList').innerHTML = chip + (items.length ? items.map((d) => `
      <div class="todo ${isDone(d) ? 'done' : ''}" style="--c:${todoColor(d)}">
        ${batt(d, todoColor(d))}
        <button class="open" data-id="${d.id}" type="button">
          <div class="where">${esc(where(d))}</div>
          <div class="meta">${eid(d) ? `<b>${esc(eid(d))}</b>・` : ''}${esc(d.name)}${d.serial ? `・${esc(d.serial)}` : ''}・${ago(d.reportedAt)}更新電量${d.trend != null && d.trend !== 0 ? `・比上次${d.trend > 0 ? '多' : '少'} ${Math.abs(d.trend)}%` : ''}</div>
          <div class="tags">${tags(d)}${loanBadge(d)}</div>
        </button>
        <label class="done-box"><input type="checkbox" data-done="${d.id}" ${isDone(d) ? 'checked' : ''}>已檢查</label>
      </div>`).join('') : (todoFilter ? '<div class="empty">目前沒有符合的平板 👍</div>' : '<div class="empty">🎉 目前沒有需要檢查的平板，充電車都很正常！</div>'));
  }

  function renderCarts() {
    $('#carts').classList.toggle('pe-mode', POS.on);
    if (POS.on) { renderPosEditor(); return; }
    const groups = new Map();
    for (const d of data.devices) {
      const k = d.cartLabel; if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(d);
    }
    const order = data.carts || [];  // 依 config.json 的車子順序排
    const keys = [...groups.keys()].sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
    $('#carts').innerHTML = keys.map((k) => {
      const list = groups.get(k).sort((a, b) => (a.slot ?? 999) - (b.slot ?? 999) || a.name.localeCompare(b.name));
      const bad = list.filter((d) => !d.flags.includes('stale') && d.flags.some((f) => PROBLEM.includes(f))).length;
      const stale = list.filter((d) => d.flags.includes('stale')).length;
      const cl = list[0] && list[0].kind === 'student' ? cartLoanOf(cartNo(list[0])) : null;
      const lentN = list.filter(lentTo).length;
      return `<div class="cart${data.loanLinked ? ' linked' : ''}"><div class="cart-head with-pie">${cartPie(list)}<h3>${esc(k)}</h3>
        <span class="sum">${list.length} 台${bad ? `・<b>${bad} 台要注意</b>` : '・正常'}${stale ? `・${stale} 台沒更新電量` : ''}${lentN && !cl ? `・借出 ${lentN} 台` : ''}</span></div>
        ${cl ? `<div class="cart-loan${cl.overdue ? ' over' : ''}">🚚 整車借出：${esc(maskName(cl.name))}${cl.unit ? `（${esc(cl.unit)}）` : ''}・應還 ${esc(cl.due || '—')}${cl.overdue ? '・已逾期' : ''}</div>` : ''}
        <div class="slots">${list.map((d) => `<button class="slot ${d.flags.includes('stale') ? 'stale' : ''} ${!d.flags.includes('stale') && d.flags.some((f) => PROBLEM.includes(f)) ? 'flag' : ''} ${lentTo(d) ? 'lent' : ''} ${d.equip && !lentTo(d) && !['可借用'].includes(d.equip.status) ? 'off' : ''}"
          style="--c:${color(d)};--p:${d.battery ?? 0};--o:${d.flags.includes('night') || d.flags.includes('persist') ? 'var(--night)' : color(d)}" data-id="${d.id}" type="button" title="${esc(d.name)}${eid(d) ? `（${esc(eid(d))}）` : ''}${d.serial ? `\n硬體序號 ${esc(d.serial)}` : ''}\n${d.battery ?? '?'}%（${ago(d.reportedAt)}更新電量）${d.equip ? `\n${esc(loanText(d))}` : ''}">
          <span class="n">${slotNo(d)}${d.teacher ? '<small class="tch">師</small>' : ''}</span><span class="v">${d.battery ?? '?'}</span>${lentTo(d) ? `<span class="who">${esc(maskName(lentTo(d).name))}</span>` : (d.equip && !['可借用'].includes(d.equip.status) ? `<span class="who off">${esc(d.equip.status)}</span>` : (data.loanLinked ? '<span class="who free">可借</span>' : ''))}</button>`).join('')}</div></div>`;
    }).join('');
  }

  function renderStale() {
    const all = data.devices.filter((d) => d.flags.includes('stale'));
    if (!all.length) { $('#staleList').innerHTML = `<div class="empty">全部平板 ${staleDays()} 天內都有更新電量 👍</div>`; return; }
    // 跟充電車總覽一樣依車分組（照 config.json 的車子順序），車內依格號排
    $('#staleList').innerHTML = cartGroups().map(([label, list]) => {
      const st = list.filter((d) => d.flags.includes('stale'));
      if (!st.length) return '';
      const items = st.map((d) => `<button class="stale-item" data-id="${d.id}" type="button" title="${esc(d.name)}">${d.kind === 'other' ? esc(d.name) : `${slotNo(d)} 號`}<small>${d.battery ?? '?'}%・${ago(d.reportedAt)}</small>${eid(d) ? `<small class="st">${esc(eid(d))}</small>` : ''}${d.serial ? `<small class="st">${esc(d.serial)}</small>` : ''}${d.equip ? `<small class="st">${esc(loanText(d))}</small>` : ''}</button>`).join('');
      return `<div class="cart stale-cart"><div class="cart-head"><h3>${esc(label)}</h3>
        <span class="sum">${st.length} 台沒更新電量・共 ${list.length} 台</span></div>
        <div class="stale-items">${items}</div>${staleFixHtml('stale-fix')}</div>`;
    }).join('');
  }

  function chart(hist) {
    if (!hist || hist.length < 2) return '<p class="chart-cap">電量紀錄還不夠多，監控站會從今天開始累積（保留 14 天）。</p>';
    const W = 560, H = 180, P = 28;
    const t0 = Date.parse(hist[0][0]), t1 = Date.parse(hist[hist.length - 1][0]);
    const x = (t) => P + ((Date.parse(t) - t0) / Math.max(1, t1 - t0)) * (W - P * 2);
    const y = (v) => H - P - (v / 100) * (H - P * 2);
    const pts = hist.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="電量變化圖">
      <line x1="${P}" x2="${W - P}" y1="${y(data.thresholds.low)}" y2="${y(data.thresholds.low)}" stroke="#e8890c" stroke-dasharray="4 4"/>
      <text x="${P}" y="${y(data.thresholds.low) - 4}" font-size="11" fill="#e8890c">${data.thresholds.low}%</text>
      <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" stroke="#ddd"/>
      <line x1="${P}" x2="${W - P}" y1="${y(100)}" y2="${y(100)}" stroke="#eee"/>
      <polyline points="${pts}" fill="none" stroke="#1f6f5c" stroke-width="2.5" stroke-linejoin="round"/>
      ${hist.map(([t, v]) => `<circle cx="${x(t)}" cy="${y(v)}" r="3.5" fill="#1f6f5c"><title>${when(t)}：${v}%</title></circle>`).join('')}
      <text x="${P}" y="${H - 6}" font-size="11" fill="#777">${when(hist[0][0])}</text>
      <text x="${W - P}" y="${H - 6}" font-size="11" fill="#777" text-anchor="end">${when(hist[hist.length - 1][0])}</text>
    </svg><p class="chart-cap">每個點是平板回報給 Jamf 的電量（最近 14 天）。</p>`;
  }

  function advice(d) {
    if (d.flags.includes('stale')) return `這台超過 ${staleDays()} 天沒更新電量，電量是舊資料。請找到平板，接上充電線開機並連上 Wi-Fi，回報後就會更新。`;
    if (d.flags.includes('night')) return '這台半夜在充電車上卻沒充飽，最可能是：充電線沒插緊、充電線或接頭壞了、或那一格的插座沒電。可以換一條線試試看。';
    if (d.flags.includes('persist')) return `連續兩次回報都低於 ${data.thresholds.low}% 而且沒有回升，表示它沒有在充電。請檢查充電線是否插好、線材是否損壞。`;
    if (d.flags.includes('critical')) return '電量非常低，下一堂課可能撐不住。如果它現在在充電車上，請確認充電線有插好（螢幕應該會出現充電閃電符號）。';
    if (d.flags.includes('low')) return '電量偏低。如果剛下課才放回車上是正常的；若放回車上好幾個小時還是偏低，就要檢查充電線。';
    return '電量正常 👍';
  }

  function openDetail(id) {
    const d = data.devices.find((x) => x.id === id); if (!d) return;
    $('#detailBody').innerHTML = `
      <h3>${esc(where(d))}</h3>
      <div class="tags" style="margin-top:6px">${tags(d) || '<span class="tag" style="--t:var(--ok)">正常</span>'}</div>
      <dl>
        <dt>目前電量</dt><dd>${batt(d)}</dd>
        <dt>裝置名稱</dt><dd>${esc(d.name)}</dd>
        <dt>硬體序號</dt><dd>${esc(d.serial || '—')}${d.serial && d.equip && d.equip.serial && d.equip.serial !== d.serial ? `<br><b style="color:var(--low)">⚠️ 借用系統登記的是 ${esc(d.equip.serial)}</b>` : ''}${d.serial && d.equip && !d.equip.serial ? '<br><small>借用系統還沒填這台的硬體序號</small>' : ''}</dd>
        <dt>Jamf 使用者</dt><dd>${esc(d.user || '—')}</dd>
        ${eid(d) ? `<dt>設備編號</dt><dd><b>${esc(eid(d))}</b>（${esc(d.equip.equipName)}）</dd>` : ''}
        ${d.equip ? `<dt>借用系統狀態</dt><dd>${esc(d.equip.status || '—')}${d.kind === 'student' && cartNo(d) != null && d.equip.loanCart !== cartNo(d) ? `<br><b style="color:var(--low)">⚠️ 借用系統登記在 ${d.equip.loanCart} 號車，Jamf 是 ${cartNo(d)} 號車，請確認哪邊要更新</b>` : ''}</dd>` : ''}
        ${lentTo(d) ? `<dt>借用人</dt><dd>${esc(who(lentTo(d)))}・應還 ${esc(lentTo(d).due || '—')}${lentTo(d).overdue ? '・<b style="color:var(--crit)">已逾期</b>' : ''}</dd>` : ''}
        <dt>機型</dt><dd>${esc(d.model)}</dd>
        <dt>電量回報時間</dt><dd>${when(d.reportedAt)}（${ago(d.reportedAt)}）</dd>
        <dt>最後連線時間</dt><dd>${when(d.contactAt)}（${ago(d.contactAt)}）</dd>
      </dl>
      <div class="advice">💡 ${advice(d)}</div>
      ${d.flags.includes('stale') ? staleFixHtml('stale-fix') : ''}
      ${lentTo(d) ? notifyButtons(d) : ''}
      ${chart(d.history)}`;
    $('#detail').showModal();
  }

  function render() {
    applyConfig(); renderStatus(); renderTiles(); renderTodo(); renderCarts(); renderStale(); fillPrintSelect(); renderTabCounts();
  }

  // ── 頁籤：預設顯示充電車總覽 ───────────────────────────────
  const TABS = ['cartsPanel', 'todo', 'stalePanel'];
  function showTab(id) {
    TABS.forEach((t) => {
      $('#' + t).hidden = t !== id;
      const b = document.querySelector(`[data-tab="${t}"]`);
      b.classList.toggle('active', t === id);
      b.setAttribute('aria-selected', String(t === id));
    });
  }
  function renderTabCounts() {
    $('#nCarts').textContent = new Set(data.devices.filter((d) => d.kind === 'student').map((d) => d.cartLabel)).size || '';
    $('#nTodo').textContent = todoItems().filter((d) => !isDone(d)).length || '';
    $('#nStale').textContent = data.devices.filter((d) => d.flags.includes('stale')).length || '';
  }
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.tab === 'todo' && todoFilter) { todoFilter = null; renderTodo(); } showTab(b.dataset.tab); }));
  document.addEventListener('click', (e) => { if (e.target.closest('[data-clear-filter]')) { todoFilter = null; renderTodo(); } });
  showTab('cartsPanel');

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-id]');
    if (t && !e.target.closest('[data-done]')) openDetail(t.dataset.id);
  });
  document.addEventListener('change', (e) => {
    const id = e.target.dataset?.done; if (!id) return;
    const d = data.devices.find((x) => x.id === id);
    if (e.target.checked) done[doneKey(d)] = Date.now(); else delete done[doneKey(d)];
    save(DONE_KEY, done); renderTodo(); renderTabCounts();
  });
  $('#detail').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  // ── 通知借用人：先看信件內容（可以改），確認後才寄 ───────────────
  const careOf = (bk) => data.devices.filter((x) => lentTo(x) && lentTo(x).bk === bk && needsCare(x));
  function notifyButtons(d) {
    const l = lentTo(d), all = careOf(l.bk);
    return `<p class="notify-btns">
      <button class="btn-ghost" type="button" data-notify="${d.id}">📧 只通知這台</button>
      ${all.length > 1 || (all.length === 1 && all[0].id !== d.id) ? `<button class="btn" type="button" data-notify-bk="${esc(l.bk)}">📧 通知 ${esc(l.name)} 所有要處理的平板（${all.length} 台）</button>` : ''}</p>`;
  }
  let drafts = [];
  async function notifyBorrowers(devices) {
    const lent = devices.filter(lentTo);
    if (!window.__notifyPreview) { toast('這個版本不支援通知'); return; }
    if (!lent.length) { toast('這些平板都沒有借出，不用通知'); return; }
    toast('準備信件內容…');
    let r;
    try { r = await window.__notifyPreview(lent.map((d) => d.id)); } catch (e) { toast('讀取失敗，請稍後再試'); return; }
    if (r.error) { toast(`讀取失敗：${r.error}`); return; }
    drafts = r.drafts || [];
    if ($('#detail').open) $('#detail').close();
    $('#notifyBody').innerHTML = `
      <h3>📧 通知借用人（${drafts.length} 位）</h3>
      <p class="hint">寄出前可以修改每封信的主旨和內容；取消勾選的人不會寄。收件人是借用系統裡登記的 Email。</p>
      ${drafts.map((g, i) => `<fieldset class="nd">
        <label class="nd-h"><input type="checkbox" data-nd="${i}" ${g.hasEmail ? 'checked' : 'disabled'}>
          <b>${esc(g.name)}</b>${g.unit ? `（${esc(g.unit)}${g.seat ? ` ${esc(g.seat)} 號` : ''}）` : ''}・${g.count} 台
          ${(g.equipIds || []).filter(Boolean).length ? `<small>${(g.equipIds || []).filter(Boolean).map(esc).join('、')}</small>` : ''}
          ${g.hasEmail ? '' : '<span class="nd-warn">借用系統沒有這個人的 Email，無法寄送</span>'}</label>
        <label class="nd-l">主旨<input class="nd-s" data-ns="${i}" value="${esc(g.subject)}"></label>
        <label class="nd-l">內容<textarea class="nd-b" data-nb="${i}" rows="${Math.min(22, g.body.split('\n').length + 1)}">${esc(g.body)}</textarea></label>
      </fieldset>`).join('')}
      <div class="nd-actions"><button class="btn-ghost" type="button" id="ndCancel">取消</button><button class="btn" type="button" id="ndSend">📧 寄出</button></div>`;
    $('#notifyDlg').showModal();
  }
  async function sendDrafts() {
    const pick = drafts.map((g, i) => ({ g, i })).filter(({ i }) => { const c = document.querySelector(`[data-nd="${i}"]`); return c && c.checked; })
      .map(({ g, i }) => ({ bk: g.bk, deviceIds: g.deviceIds, subject: document.querySelector(`[data-ns="${i}"]`).value, body: document.querySelector(`[data-nb="${i}"]`).value }));
    if (!pick.length) { toast('沒有勾選要寄給誰'); return; }
    $('#ndSend').disabled = true; toast('寄送中…');
    try {
      const r = await window.__notify(pick);
      if (r.error) { toast(`通知失敗：${r.error}`); return; }
      const ok = (r.sent || []).map((x) => x.name).join('、');
      toast(`已通知 ${(r.sent || []).length} 位${ok ? `：${ok}` : ''}${r.skipped && r.skipped.length ? `；略過 ${r.skipped.length} 筆` : ''}`);
      $('#notifyDlg').close();
    } catch (e) { toast('通知失敗，請稍後再試'); } finally { $('#ndSend').disabled = false; }
  }
  $('#notifyDlg').addEventListener('click', (e) => {
    if (e.target === e.currentTarget || e.target.id === 'ndCancel') e.currentTarget.close();
    if (e.target.id === 'ndSend') sendDrafts();
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-notify],[data-notify-bk]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.notifyBk) { notifyBorrowers(careOf(b.dataset.notifyBk)); return; }
    const d = data.devices.find((x) => x.id === b.dataset.notify);
    if (d) notifyBorrowers([d]);
  }, true);
  $('#notifyAll') && $('#notifyAll').addEventListener('click', () => notifyBorrowers(data.devices.filter((d) => lentTo(d) && needsCare(d))));
  $('#notifyTodo') && $('#notifyTodo').addEventListener('click', () => notifyBorrowers(shownTodo().filter((d) => !isDone(d))));
  $('#notifyStale') && $('#notifyStale').addEventListener('click', () => notifyBorrowers(data.devices.filter((d) => d.flags.includes('stale'))));
  $('#hideDone').checked = pref.hideDone;
  $('#hideDone').addEventListener('change', (e) => { pref.hideDone = e.target.checked; save(PREF_KEY, pref); renderTodo(); });
  $('#reload').addEventListener('click', () => { fetchData().then(() => data && toast('已重新讀取最新資料')); });
  $('#copyList').addEventListener('click', async () => {
    const items = shownTodo().filter((d) => !isDone(d));
    const text = items.length ? [`iPad 電量待檢查（${when(data.generatedAt)}）`, ...items.map((d) => `・${where(d)}：${d.battery}%（${d.flags.filter((f) => FLAG[f]).map((f) => FLAG[f].t).join('、')}）`)].join('\n') : '目前沒有需要檢查的平板';
    try { await navigator.clipboard.writeText(text); toast(`已複製 ${items.length} 台的清單，可以貼到 LINE`); } catch { toast('複製失敗，請手動選取'); }
  });

  // ── 列印巡車單 ──────────────────────────────────────────
  // 黑白印表機也看得懂：除了顏色，每格再用一個字標問題（危／低／夜／續／久）
  const MARK = { critical: '危', low: '低', night: '夜', persist: '續', stale: '久' };
  const isProblem = (d) => !d.flags.includes('stale') && d.flags.some((f) => PROBLEM.includes(f));
  const marks = (d) => (d.flags.includes('stale') ? ['stale'] : d.flags.filter((f) => MARK[f])).map((f) => MARK[f]).join('');
  // 列印用的顏色等級：紅 → 橘 → 夜/續 → 灰（沒更新電量）→ 綠
  const level = (d) => d.flags.includes('stale') ? 'stale' : d.flags.includes('critical') ? 'crit' : (d.battery ?? 0) < data.thresholds.low ? 'low' : 'ok';
  const RANK = { crit: 0, low: 1, ok: 3, stale: 4 };
  const rank = (d) => (level(d) === 'ok' && isProblem(d) ? 2 : RANK[level(d)]);
  const bySeverity = (a, b) => rank(a) - rank(b) || (a.battery ?? 999) - (b.battery ?? 999);
  const numCell = (d) => `<td class="ps-num"><span class="ps-bat ${level(d)}">${d.battery ?? '?'}%</span></td>`;
  const cartIndex = (label) => { const i = (data.carts || []).indexOf(label); return i < 0 ? 999 : i; };

  function cartGroups() {
    const groups = new Map();
    for (const d of data.devices) {
      if (!groups.has(d.cartLabel)) groups.set(d.cartLabel, []);
      groups.get(d.cartLabel).push(d);
    }
    return [...groups.keys()]
      .sort((a, b) => cartIndex(a) - cartIndex(b))
      .map((k) => [k, groups.get(k).sort((a, b) => (a.slot ?? 999) - (b.slot ?? 999) || a.name.localeCompare(b.name))]);
  }

  // 每台車的老師機：TEA03 = 3 號車（格號＝車號），印 3 號車時一起印
  const cartNo = (d) => { const m = String(d.cart || '').match(/^(\d+)-/); return m ? Number(m[1]) : null; };
  const teacherOf = (n) => data.devices.filter((d) => d.kind === 'teacher' && d.slot === n);

  function slotCell(d, th, label) {
    let cls = level(d);
    if (isProblem(d)) cls += ' flag';
    return `<div class="ps-slot ${cls}"><span class="n">${label ?? slotNo(d)}${d.teacher ? '師' : ''}</span><span class="v">${d.battery ?? '?'}%</span><span class="m">${marks(d) || '&nbsp;'}</span>${lentTo(d) ? `<span class="w">${esc(maskName(lentTo(d).name))}</span>` : ''}${isProblem(d) ? '<span class="box">□</span>' : ''}</div>`;
  }

  // 一台車一張：上面是這台車要檢查的平板，下面是這台車的格子圖
  function cartPage(label, list, th, school, now, legend) {
    const n = list.length ? cartNo(list[0]) : null;
    const teachers = n != null ? teacherOf(n) : [];
    const todo = list.filter(isProblem);
    const teacherTodo = teachers.filter(isProblem);
    const stale = list.filter((d) => d.flags.includes('stale')).length;
    const row = (d, where) => `<tr>
      <td class="ps-where"><b>${where}</b></td>
      ${numCell(d)}
      <td>${d.flags.filter((f) => FLAG[f] && f !== 'stale').map((f) => FLAG[f].t).join('、')}</td>
      <td class="ps-small">${eid(d) ? `<b>${esc(eid(d))}</b>・` : ''}${esc(d.name)}${d.serial ? `<br>序號 ${esc(d.serial)}` : ''}<br>${when(d.reportedAt)} 更新電量${d.equip ? `<br>${esc(loanText(d))}` : ''}</td>
      <td class="ps-checks">□ 換線後會充　□ 換一格會充<br>□ 平板充電孔　□ 其他：＿＿＿＿</td></tr>`;
    const rows = todo.map((d) => [d, `${slotNo(d)} 號`]).concat(teacherTodo.map((d) => [d, '老師機']))
      .sort((a, b) => bySeverity(a[0], b[0])).map(([d, w]) => row(d, w)).join('');
    const count = todo.length + teacherTodo.length;
    const cells = list.map((d) => slotCell(d, th)).join('') + teachers.map((d) => slotCell(d, th, '老師')).join('');
    return `<section class="ps-page">
      <header class="ps-head"><h1>🔌 ${esc(label)} 巡車單${cartLoanOf(n) ? `<small>（整車借出：${esc(who(cartLoanOf(n)))}・應還 ${esc(cartLoanOf(n).due || '—')}）</small>` : ''}</h1>
        <p>${esc(school)}・資料時間 ${when(data.generatedAt)}・列印時間 ${now}・共 ${list.length + teachers.length} 台・要檢查 ${count} 台${stale ? `・沒更新電量 ${stale} 台` : ''}</p></header>
      ${legend}
      <h2>一、要檢查的平板（${count} 台）</h2>
      ${count ? `<table class="ps-table"><thead><tr><th>號碼</th><th>電量</th><th>問題</th><th>裝置名稱／電量更新時間</th><th>現場檢查結果</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="ps-empty">這台車目前沒有需要檢查的平板 🎉</p>'}
      ${stale ? `<p class="ps-note">另有 ${stale} 台 ${staleDays()} 天以上沒更新電量：${list.filter((d) => d.flags.includes('stale')).map((d) => `${slotNo(d)} 號${eid(d) ? ` ${esc(eid(d))}` : ''}${lentTo(d) ? `（借給 ${esc(who(lentTo(d)))}）` : ''}`).join('、')}。格子圖中以「久」與虛線框標示。</p>${staleFixHtml('ps-fix')}` : ''}
      <h2>二、格子圖（號碼＝平板編號）</h2>
      <section class="ps-cart"><div class="ps-grid">${cells}</div></section>
      <p class="ps-foot">印出後電量仍會變動，以現場平板右上角的電量為準；修好的平板當晚充飽後，網頁上的標記會自動消失。</p>
    </section>`;
  }

  // 依借用人分組（借用系統裡「借出中／逾期」的平板）
  function borrowerGroups() {
    const g = new Map();
    data.devices.filter(lentTo).forEach((d) => { const k = lentTo(d).bk; g.set(k, (g.get(k) || []).concat(d)); });
    return [...g.entries()].sort((a, b) => who(lentTo(a[1][0])).localeCompare(who(lentTo(b[1][0])), 'zh-Hant'));
  }

  // 借用人那幾台車的格子圖：自己的平板有顏色，別人的灰色
  function mineCarts(mine) {
    const ids = new Set(mine.map((d) => d.id));
    const th = data.thresholds;
    const nos = [...new Set(mine.map((d) => (d.kind === 'teacher' ? d.slot : cartNo(d))).filter((n) => n != null))];
    return nos.sort((a, b) => a - b).map((n) => {
      const all = cartGroups().find(([, l]) => l[0].kind === 'student' && cartNo(l[0]) === n);
      const list = all ? all[1] : [];
      const cell = (d, lab) => (ids.has(d.id) ? slotCell(d, th, lab) : `<div class="ps-slot other"><span class="n">${lab ?? slotNo(d)}${d.teacher ? '師' : ''}</span></div>`);
      const label = all ? all[0] : `${n} 號車`;
      const cnt = mine.filter((d) => (d.kind === 'teacher' ? d.slot : cartNo(d)) === n).length;
      return `<section class="ps-cart"><h3>${esc(label)}<small>您借了 ${cnt} 台</small></h3><div class="ps-grid">${list.map((d) => cell(d)).join('')}${teacherOf(n).map((d) => cell(d, '老師')).join('')}</div></section>`;
    }).join('');
  }

  // 一位借用人一張：他借的平板、電量、問題與處理方式
  function borrowerPage(list, school, now) {
    const l = lentTo(list[0]);
    const sorted = list.slice().sort((a, b) => bySeverity(a, b) || cartIndex(a.cartLabel) - cartIndex(b.cartLabel) || (a.slot ?? 999) - (b.slot ?? 999));
    const bad = sorted.filter((d) => isProblem(d) || d.flags.includes('stale'));
    const rows = sorted.map((d) => `<tr>
      <td class="ps-where"><b class="ps-eid">${esc(eid(d) || '（無設備編號）')}</b>${esc(d.equip.equipName ? d.equip.equipName.replace(/\(.*\)$/, '') : '')}<b>${esc(d.cartLabel)} ${slotNo(d)} 號</b></td>
      ${numCell(d)}
      <td>${d.flags.filter((f) => FLAG[f]).map((f) => FLAG[f].t).join('、') || '正常'}</td>
      <td class="ps-small">${when(d.reportedAt)} 更新電量<br>${esc(d.equip.status)}</td>
      <td class="ps-checks">□ 已充電　□ 已開機連網<br>□ 已歸還　□ 其他：＿＿＿＿</td></tr>`).join('');
    const stale = sorted.filter((d) => d.flags.includes('stale')).length;
    return `<section class="ps-page">
      <header class="ps-head"><h1>📋 借用人平板清單：${esc(who(l))}</h1>
        <p>${esc(school)}・資料時間 ${when(data.generatedAt)}・列印時間 ${now}・借用 ${sorted.length} 台・要處理 ${bad.length} 台・應還 ${esc(l.due || '—')}${l.overdue ? '（已逾期）' : ''}</p></header>
      <table class="ps-table"><thead><tr><th>設備／位置</th><th>電量</th><th>問題</th><th>電量更新時間／狀態</th><th>處理結果</th></tr></thead><tbody>${rows}</tbody></table>
      ${stale ? staleFixHtml('ps-fix') : ''}
      <h2>充電車總覽（框起來的是您借的平板，灰色是別人的）</h2>
      ${mineCarts(sorted)}
      <p class="ps-foot">電量會持續變動，以平板右上角的電量為準。有問題的平板請充電、開機連上學校 Wi-Fi；處理不了請帶到資訊組。</p>
    </section>`;
  }

  function fillPrintSelect() {
    const sel = $('#printCart');
    if (!sel || !data) return;
    const keep = sel.value;
    const carts = cartGroups().filter(([, list]) => list[0].kind === 'student').map(([label]) => label);
    const opt = (v, t) => `<option value="${esc(v)}"${v === keep ? ' selected' : ''}>${esc(t)}</option>`;
    const people = borrowerGroups();
    sel.innerHTML = `<optgroup label="依充電車">${opt('', '全部車（每車一張）')}${carts.map((c) => opt(c, c)).join('')}</optgroup>`
      + (people.length ? `<optgroup label="依借用人">${opt('borrower:*', `全部借用人（每人一張，共 ${people.length} 人）`)}${people.map(([k, ds]) => opt(`borrower:${k}`, `${who(lentTo(ds[0]))}（${ds.length} 台）`)).join('')}</optgroup>` : '');
  }

  function buildPrintSheet() {
    if (!data) return;
    const th = data.thresholds;
    const school = (data.school && data.school.shortName) || '';
    const now = new Date().toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const legend = `<div class="ps-legend">
      <span><i class="ps-ok"></i>${th.low}% 以上</span><span><i class="ps-low"></i>${th.critical}–${th.low - 1}%</span>
      <span><i class="ps-crit"></i>低於 ${th.critical}%</span><span><i class="ps-stale"></i>${staleDays()} 天以上沒更新電量</span>
      <span class="ps-key">粗框＋□＝要檢查　危＝低於 ${th.critical}%　低＝低於 ${th.low}%　夜＝半夜沒充飽　續＝連續低電量　久＝很久沒更新電量</span></div>`;
    const pick = ($('#printCart') && $('#printCart').value) || '';
    if (pick.startsWith('borrower:')) {
      const k = pick.slice(9);
      const ppl = borrowerGroups().filter(([bk]) => k === '*' || bk === k);
      $('#printSheet').innerHTML = ppl.map(([, ds]) => borrowerPage(ds, school, now)).join('') || '<p class="ps-empty">目前沒有借出的平板</p>';
      return;
    }
    const pages = cartGroups()
      .filter(([label, list]) => list[0].kind === 'student' && (!pick || label === pick))
      .map(([label, list]) => cartPage(label, list, th, school, now, legend)).join('');
    $('#printSheet').innerHTML = pages || '<p class="ps-empty">沒有可以列印的充電車</p>';
  }

  $('#printSheetBtn').addEventListener('click', () => {
    if (!data) { toast('資料還在讀取，請稍候再試'); return; }
    buildPrintSheet();
    window.print();
  });
  window.addEventListener('beforeprint', buildPrintSheet); // 直接按 Ctrl+P 也印巡車單

  // ── 新版本通知 ──────────────────────────────────────────
  // 用 version.json 當「閘門」：版本號真的不一樣才提示，避免假更新一直跳。
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const RELOAD_KEY = 'ipadBatt.reloadedFor';
  let swReg = null;
  let newVersion = null;
  let wantReload = false;

  function showUpdate(ver) {
    newVersion = ver;
    $('#updateVer').textContent = `v${ver}`;
    $('#updateBar').hidden = false;
  }

  async function checkVersion() {
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const { version } = await res.json();
      if (!version || version === APP_VERSION) {
        sessionStorage.removeItem(RELOAD_KEY);
        return;
      }
      if (swReg) swReg.update().catch(() => {}); // 順便請瀏覽器去抓新的 Service Worker
      showUpdate(version);
    } catch { /* 斷線時略過 */ }
  }

  function applyUpdate() {
    $('#updateBar').hidden = true;
    const waiting = swReg && swReg.waiting;
    // 同一個版本已經重新整理過還是舊的（網頁快取還沒過期）：改用帶版本號的網址強制拿新頁
    const already = sessionStorage.getItem(RELOAD_KEY) === newVersion;
    sessionStorage.setItem(RELOAD_KEY, newVersion || '');
    if (waiting && !already) {
      wantReload = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
      setTimeout(() => location.reload(), 3000); // 保險：新 Service Worker 沒接手也照樣重新整理
    } else if (already) {
      location.replace(`${location.pathname}?v=${encodeURIComponent(newVersion)}`);
    } else {
      location.reload();
    }
  }

  $('#updateNow').addEventListener('click', applyUpdate);
  $('#updateLater').addEventListener('click', () => { $('#updateBar').hidden = true; });

  if ('serviceWorker' in navigator) {
    if (isLocal) {
      // 本機開發不用 Service Worker，避免快取擋住修改
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
    } else {
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (wantReload) location.reload(); });
      navigator.serviceWorker.register('sw.js').then((reg) => {
        swReg = reg;
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            // 已經有舊版在控制畫面、新版裝好在等待 → 再用 version.json 確認真的換版
            if (nw.state === 'installed' && navigator.serviceWorker.controller) checkVersion();
          });
        });
      }).catch(() => {});
    }
  }

  // ── 位置管理：設定平板在哪台車、哪一格，用「硬體序號」回寫借用系統的車號／車內編號 ──
  const cartDefs = () => {
    const defs = (data.cartDefs || []).map((c) => ({ ...c }));
    const have = new Set(defs.map((c) => c.no));
    POS.pos.forEach((p) => { if (p && p.cart && !have.has(p.cart)) { have.add(p.cart); defs.push({ no: p.cart, name: '', label: `${p.cart} 號車`, slots: 30 }); } });
    return defs.sort((a, b) => a.no - b.no);
  };
  const canMove = (d) => !!(d.serial && d.equip && d.equip.serial && d.equip.serial === d.serial);
  const posKey = (p) => (p && p.cart && p.slot ? `${p.cart}-${p.slot}` : '');
  function startPosEdit() {
    POS.on = true; POS.sel.clear(); POS.pos.clear(); POS.orig.clear();
    data.devices.forEach((d) => {
      const n = cartNo(d), p = d.kind === 'student' && n && d.slot ? { cart: n, slot: d.slot } : null;
      POS.pos.set(d.id, p); POS.orig.set(d.id, p);
    });
    showTab('cartsPanel'); renderCarts();
  }
  const posChanged = () => data.devices.filter((d) => posKey(POS.pos.get(d.id)) !== posKey(POS.orig.get(d.id)));
  function renderPosEditor() {
    const defs = cartDefs(), at = new Map(), tray = [];
    data.devices.forEach((d) => { const k = posKey(POS.pos.get(d.id)); if (k) at.set(k, d); else tray.push(d); });
    const chg = new Set(posChanged().map((d) => d.id));
    const chip = (d, p) => `<button type="button" class="pe-cell dev${POS.sel.has(d.id) ? ' sel' : ''}${chg.has(d.id) ? ' chg' : ''}${canMove(d) ? '' : ' locked'}" draggable="${canMove(d)}" data-pe-id="${d.id}"${p ? ` data-pe-cart="${p.cart}" data-pe-slot="${p.slot}"` : ''} title="${esc(d.name)}${eid(d) ? `（${esc(eid(d))}）` : ''}${canMove(d) ? '' : '\n沒有硬體序號或借用系統對不到，不能移動'}">
        <span class="pn">${p ? String(p.slot).padStart(2, '0') : '—'}${d.teacher ? '師' : ''}</span><span class="pe">${esc(eid(d) || String(d.name).replace(/^iPad\s*/i, ''))}</span>${lentTo(d) ? `<span class="pw">${esc(maskName(lentTo(d).name))}${lentTo(d).seat ? ` ${esc(lentTo(d).seat)}` : ''}</span>` : ''}</button>`;
    const n = posChanged().length;
    $('#carts').innerHTML = `
      <div class="pe-bar">
        <span>已選 <b>${POS.sel.size}</b> 台</span>
        <select id="peTarget">${defs.map((c) => `<option value="${c.no}">${esc(c.label || `${c.no} 號車`)}</option>`).join('')}</select>
        <button class="btn-ghost" type="button" id="peMoveTo" ${POS.sel.size ? '' : 'disabled'}>移到這台車的空格</button>
        <button class="btn-ghost" type="button" id="peUnplace" ${POS.sel.size ? '' : 'disabled'}>移出（未放車）</button>
        <button class="btn-ghost" type="button" id="peClear" ${POS.sel.size ? '' : 'disabled'}>取消選取</button>
        <span class="pe-sp"></span>
        <span>異動 <b>${n}</b> 筆</span>
        <button class="btn" type="button" id="peSave" ${n ? '' : 'disabled'}>💾 儲存到借用系統</button>
        <button class="btn-ghost" type="button" id="peReset" ${n ? '' : 'disabled'}>復原</button>
        <button class="btn-ghost" type="button" id="peSnap" title="把畫面上目前的位置，全部寫進借用系統的車號／車內編號">📥 目前位置全部寫入</button>
        <button class="btn-ghost" type="button" id="peExit">結束編輯</button>
      </div>
      <p class="hint pe-help">點一台平板選取，再點另一台＝兩台互換；點空格＝移過去。按住 Ctrl（Mac 是 ⌘）可以多選，再點空格或用「移到這台車」一次放好。電腦上也可以直接拖拉。灰色的平板沒有硬體序號，請先在借用系統補上。</p>
      ${defs.map((c) => `<div class="cart pe-cart"><div class="cart-head"><h3>${esc(c.label || `${c.no} 號車`)} <small>（${c.no} 號車・${c.slots} 格）</small></h3>
        <button class="btn-ghost pe-seat" type="button" data-pe-seat="${c.no}" title="借出中的平板依借用人座號放到同號的格子">依座號排列</button></div>
        <div class="pe-grid">${Array.from({ length: Math.max(c.slots, ...[...at.keys()].filter((k) => k.startsWith(c.no + '-')).map((k) => Number(k.split('-')[1]))) }, (_, i) => i + 1).map((s) => {
          const d = at.get(`${c.no}-${s}`);
          return d ? chip(d, { cart: c.no, slot: s }) : `<button type="button" class="pe-cell vacant" data-pe-cart="${c.no}" data-pe-slot="${s}">${String(s).padStart(2, '0')}</button>`;
        }).join('')}</div></div>`).join('')}
      <div class="cart pe-cart pe-tray" data-pe-tray="1"><div class="cart-head"><h3>未放車（${tray.length} 台）</h3></div>
        <div class="pe-grid">${tray.map((d) => chip(d, null)).join('') || '<span class="hint">沒有</span>'}</div></div>
      <div class="pe-pad"></div>`;
  }
  const firstEmpty = (cart, from = 1, taken = new Set()) => {
    const def = cartDefs().find((c) => c.no === cart) || { slots: 30 };
    const used = new Set(data.devices.map((d) => posKey(POS.pos.get(d.id))).filter(Boolean));
    for (let s = from; s <= def.slots; s++) { const k = `${cart}-${s}`; if (!used.has(k) && !taken.has(k)) return s; }
    return null;
  };
  function placeSelected(cart, from) {
    const ids = [...POS.sel].filter((id) => canMove(data.devices.find((d) => d.id === id)));
    ids.forEach((id) => POS.pos.set(id, null));  // 先拿起來，空出原本的格子
    const taken = new Set(); let s = from || 1, miss = 0;
    ids.forEach((id) => {
      const slot = firstEmpty(cart, s, taken);
      if (!slot) { miss++; POS.pos.set(id, POS.orig.get(id)); return; }
      POS.pos.set(id, { cart, slot }); taken.add(`${cart}-${slot}`); s = slot + 1;
    });
    if (miss) toast(`${cart} 號車空格不夠，有 ${miss} 台沒放進去`);
    POS.sel.clear(); renderCarts();
  }
  function swapOrMove(id, cart, slot) {
    const d = data.devices.find((x) => x.id === id); if (!canMove(d)) return;
    const other = data.devices.find((x) => posKey(POS.pos.get(x.id)) === `${cart}-${slot}`);
    if (other && other.id === id) return;
    if (other && !canMove(other)) { toast('那一格的平板沒有硬體序號，不能互換'); return; }
    const from = POS.pos.get(id);
    POS.pos.set(id, { cart, slot });
    if (other) POS.pos.set(other.id, from);
    POS.sel.clear(); renderCarts();
  }
  function seatSort(cart) {
    const def = cartDefs().find((c) => c.no === cart) || { slots: 30 };
    const inCart = data.devices.filter((d) => (POS.pos.get(d.id) || {}).cart === cart);
    const want = new Map(), dup = [], fixed = new Set();
    inCart.forEach((d) => {
      if (!canMove(d) || d.teacher) { fixed.add((POS.pos.get(d.id) || {}).slot); return; }
      const seat = lentTo(d) && Number(String(lentTo(d).seat || '').replace(/\D/g, ''));
      if (!seat || seat > def.slots) return;
      if (want.has(seat)) dup.push(seat); else want.set(seat, d.id);
    });
    if (!want.size) { toast('這台車沒有借出中、有座號的平板'); return; }
    dup.forEach((s) => want.delete(s));
    [...want.keys()].forEach((s) => { if (fixed.has(s)) { dup.push(s); want.delete(s); } });
    const placed = new Set(want.values());
    const used = new Set([...fixed, ...want.keys()]);
    want.forEach((id, s) => POS.pos.set(id, { cart, slot: s }));
    inCart.filter((d) => canMove(d) && !d.teacher && !placed.has(d.id)).forEach((d) => {
      const cur = (POS.pos.get(d.id) || {}).slot;
      if (cur && !used.has(cur)) { used.add(cur); return; }
      let s = 1; while (s <= def.slots && used.has(s)) s++;
      if (s <= def.slots) { POS.pos.set(d.id, { cart, slot: s }); used.add(s); } else POS.pos.set(d.id, null);
    });
    toast(`已依座號排好 ${want.size} 台${dup.length ? `；座號 ${[...new Set(dup)].join('、')} 有重複或被固定的平板占用，請手動處理` : ''}（還沒儲存）`);
    renderCarts();
  }
  async function savePositions(list, msg) {
    const moves = list.filter(canMove).map((d) => { const p = POS.pos.get(d.id); return { serial: d.serial, cart: p ? p.cart : '', slot: p ? p.slot : '' }; });
    if (!moves.length) { toast('沒有可以儲存的異動'); return; }
    const lines = list.filter(canMove).slice(0, 15).map((d) => { const a = POS.orig.get(d.id), b = POS.pos.get(d.id); return `${eid(d) || d.name}：${a ? `${a.cart} 號車 ${a.slot} 號` : '未放車'} → ${b ? `${b.cart} 號車 ${b.slot} 號` : '未放車'}`; });
    if (!confirm(`${msg}\n\n${lines.join('\n')}${moves.length > 15 ? `\n…共 ${moves.length} 台` : ''}`)) return;
    toast('儲存中…');
    try {
      const r = await window.__adminCall('setPositions', { moves });
      if (r.error) { toast(`儲存失敗：${r.error}`); return; }
      toast(`已寫入借用系統 ${r.changed} 台`);
      POS.on = false; POS.sel.clear(); await fetchData();
    } catch (e) { toast('儲存失敗，請稍後再試'); }
  }
  $('#posEdit') && $('#posEdit').addEventListener('click', () => { if (!window.__adminCall) { toast('這個版本不支援'); return; } startPosEdit(); });
  $('#carts').addEventListener('click', (e) => {
    if (!POS.on) return;
    const t = e.target;
    if (t.id === 'peExit') { if (posChanged().length && !confirm('有還沒儲存的異動，確定要離開？')) return; POS.on = false; renderCarts(); return; }
    if (t.id === 'peReset') { POS.orig.forEach((p, id) => POS.pos.set(id, p)); POS.sel.clear(); renderCarts(); return; }
    if (t.id === 'peClear') { POS.sel.clear(); renderCarts(); return; }
    if (t.id === 'peUnplace') { POS.sel.forEach((id) => { if (canMove(data.devices.find((d) => d.id === id))) POS.pos.set(id, null); }); POS.sel.clear(); renderCarts(); return; }
    if (t.id === 'peMoveTo') { placeSelected(Number($('#peTarget').value), 1); return; }
    if (t.id === 'peSave') { savePositions(posChanged(), `確定把 ${posChanged().length} 筆位置異動寫入借用系統？`); return; }
    if (t.id === 'peSnap') { const all = data.devices.filter((d) => canMove(d) && POS.pos.get(d.id) && d.posFrom !== 'loan'); savePositions(all.concat(posChanged().filter((d) => !all.includes(d))), `把畫面上 ${all.length} 台平板目前的位置寫入借用系統（車號／車內編號）？之後位置就以借用系統為準。`); return; }
    const seat = t.closest('[data-pe-seat]'); if (seat) { seatSort(Number(seat.dataset.peSeat)); return; }
    const cell = t.closest('.pe-cell'); if (!cell) return;
    if (cell.dataset.peId) {
      const id = cell.dataset.peId, d = data.devices.find((x) => x.id === id);
      if (!canMove(d)) { toast('這台沒有硬體序號（或借用系統對不到），請先在借用系統補上'); return; }
      if (e.ctrlKey || e.metaKey || e.shiftKey) { POS.sel.has(id) ? POS.sel.delete(id) : POS.sel.add(id); renderCarts(); return; }
      if (POS.sel.size === 1 && !POS.sel.has(id) && cell.dataset.peCart) { swapOrMove([...POS.sel][0], Number(cell.dataset.peCart), Number(cell.dataset.peSlot)); return; }
      if (POS.sel.size === 1 && POS.sel.has(id)) POS.sel.clear(); else { POS.sel.clear(); POS.sel.add(id); }
      renderCarts(); return;
    }
    if (POS.sel.size) placeSelected(Number(cell.dataset.peCart), Number(cell.dataset.peSlot));
  });
  $('#carts').addEventListener('dragstart', (e) => { const c = e.target.closest && e.target.closest('.pe-cell.dev'); if (POS.on && c) e.dataTransfer.setData('text/plain', c.dataset.peId); });
  $('#carts').addEventListener('dragover', (e) => { if (POS.on && e.target.closest && e.target.closest('.pe-cell, .pe-tray')) e.preventDefault(); });
  $('#carts').addEventListener('drop', (e) => {
    if (!POS.on) return; const id = e.dataTransfer.getData('text/plain'); if (!id) return; e.preventDefault();
    const cell = e.target.closest('.pe-cell');
    if (cell && cell.dataset.peCart) { swapOrMove(id, Number(cell.dataset.peCart), Number(cell.dataset.peSlot)); return; }
    if (e.target.closest('.pe-tray')) { POS.pos.set(id, null); POS.sel.clear(); renderCarts(); }
  });

  // ── 平板車設定：車號固定，名稱（班級或用途）、格數可以改，存到借用系統的「平板車」工作表 ──
  function openCartDlg() {
    const defs = cartDefs();
    const row = (c) => `<tr><td><input class="cd-no" type="number" min="1" value="${c.no || ''}" ${c.no ? 'readonly' : ''}></td><td><input class="cd-name" value="${esc(c.name || '')}" placeholder="${c.no ? `${c.no} 號車` : '例如：501 班'}"></td><td><input class="cd-slots" type="number" min="1" max="60" value="${c.slots || 30}"></td><td><input class="cd-note" value="${esc(c.note || '')}"></td><td class="cd-code">${esc(c.code || '儲存後產生')}</td></tr>`;
    $('#cartBody').innerHTML = `<h3>🛒 平板車設定</h3>
      <p class="hint">平板車名稱可以寫班級或用途，例如「501 班」「自然教室」。換班時只要改名稱，車上的平板不用動。名稱空白就顯示「N 號車」。「車輛代碼」是每台車固定的編號（QR Code 用），自動產生、不會變，貼紙不用重印。</p>
      <table class="cd-table"><thead><tr><th>車號</th><th>平板車名稱</th><th>格數</th><th>備註</th><th title="每台車固定的代碼，QR Code 用；不會變">車輛代碼</th></tr></thead><tbody>${defs.map(row).join('')}</tbody></table>
      <p><button class="btn-ghost" type="button" id="cdAdd">＋ 新增一台車</button></p>
      <div class="nd-actions"><button class="btn-ghost" type="button" id="cdCancel">取消</button><button class="btn" type="button" id="cdSave">儲存</button></div>`;
    $('#cdAdd').onclick = () => { const no = Math.max(0, ...cartDefs().map((c) => c.no), ...[...document.querySelectorAll('.cd-no')].map((x) => Number(x.value) || 0)) + 1; $('#cartBody tbody').insertAdjacentHTML('beforeend', row({ no: 0, slots: 30 }).replace('value=""', `value="${no}"`)); };
    $('#cdCancel').onclick = () => $('#cartDlg').close();
    $('#cdSave').onclick = async () => {
      const carts = [...document.querySelectorAll('#cartBody tbody tr')].map((tr) => ({ no: Number(tr.querySelector('.cd-no').value), name: tr.querySelector('.cd-name').value.trim(), slots: Number(tr.querySelector('.cd-slots').value) || 30, note: tr.querySelector('.cd-note').value.trim() })).filter((c) => c.no > 0);
      $('#cdSave').disabled = true; toast('儲存中…');
      try {
        const r = await window.__adminCall('saveCarts', { carts });
        if (r.error) { toast(`儲存失敗：${r.error}`); return; }
        toast(`已儲存 ${r.saved} 台平板車`); $('#cartDlg').close(); await fetchData();
      } catch (e) { toast('儲存失敗，請稍後再試'); } finally { $('#cdSave').disabled = false; }
    };
    $('#cartDlg').showModal();
  }
  $('#cartSetup') && $('#cartSetup').addEventListener('click', () => { if (!window.__adminCall) { toast('這個版本不支援'); return; } openCartDlg(); });
  $('#cartDlg').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  fetchData();
  checkVersion();
  setInterval(fetchData, REFRESH_MS);
  setInterval(checkVersion, REFRESH_MS);
  setInterval(() => data && renderStatus(), 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { fetchData(); checkVersion(); } });
})();
