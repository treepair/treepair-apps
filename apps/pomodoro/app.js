(function () {
  'use strict';
  const tp = window.treepair;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const messages = window.treepairMessages || {};
  let language = 'en';
  const catalog = () => messages[language] || messages[language.split('-')[0]] || {};
  const tr = (key, values) => String(catalog()[key] ?? messages.en[key] ?? key)
    .replace(/\{(\w+)\}/g, (token, name) => String(values && values[name] != null ? values[name] : token));
  const monthName = (m) => new Intl.DateTimeFormat(language, { month: 'short' }).format(new Date(2024, m, 1));
  const dowName = (i) => new Intl.DateTimeFormat(language, { weekday: 'short' }).format(new Date(2024, 0, 1 + i));
  const phaseName = (phase) => tr(phase === 'focus' ? 'phaseFocus' : phase === 'short' ? 'phaseShort' : 'phaseLong');
  const taskName = (name) => name || tr('defaultTask');
  const COLORS = ['#5b7cff', '#2fbf71', '#f5a524', '#e5534b', '#a66bff', '#2cc4d6', '#ff7ab6', '#9bb34a'];

  // ---------- state ----------
  let settings = { focus: 25, short: 5, long: 15, sound: true };
  let timers = []; // custom timers {id,name,minutes}
  let timerId = 0; // 0 = default "Foco"
  let run = { phase: 'focus', status: 'idle', endAt: 0, remaining: 0, startedAt: 0, total: 0, cycle: 0 };
  let view = 'main'; // main | stats
  let statsTab = 'focus'; // overview | focus
  let history = [];
  let batch = { on: false, sel: new Set() };
  let cardState = {
    detail: { p: 'day', o: 0 }, trend: { p: 'week', o: 0 },
    timeline: { o: 0 }, hours: { o: 0 }, grid: { o: 0 },
    cPomo: { p: 'day' }, cFocus: { p: 'day' },
  };

  // ---------- helpers ----------
  const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hhmm = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtDate = (d) => `${d.getDate()} ${monthName(d.getMonth())} ${d.getFullYear()}`;
  const fmtDur = (sec) => {
    const m = Math.round(sec / 60), h = Math.floor(m / 60);
    return h ? `${h}h${m % 60}m` : `${m}m`;
  };
  const durHtml = (sec) => {
    const m = Math.round(sec / 60), h = Math.floor(m / 60);
    return h ? `${h}<small>h</small>${m % 60}<small>m</small>` : `${m}<small>m</small>`;
  };
  const toLocalInput = (ts) => { const d = new Date(ts); return `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const q = async (sql, p) => (await tp.db.query(sql, p || [])).rows;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2200);
  }

  function beep() {
    if (!settings.sound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25, 0.5].forEach((d) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.15, ctx.currentTime + d);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + d + 0.2);
        o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.22);
      });
    } catch (e) { /* ignore */ }
  }

  // ---------- timers & run ----------
  const currentTimer = () => timers.find((t) => t.id === timerId) || { id: 0, name: '', minutes: settings.focus };
  function phaseSeconds(phase) {
    if (phase === 'focus') return (timerId === 0 ? settings.focus : currentTimer().minutes) * 60;
    return settings[phase] * 60;
  }
  const saveRun = () => tp.kv.set('run', run);
  const remainingSec = () => run.status === 'running' ? Math.max(0, Math.ceil((run.endAt - Date.now()) / 1000))
    : run.status === 'paused' ? run.remaining : phaseSeconds(run.phase);

  function start() {
    const now = Date.now();
    if (run.status === 'paused') run.endAt = now + run.remaining * 1000;
    else { run.total = phaseSeconds(run.phase); run.startedAt = now; run.endAt = now + run.total * 1000; }
    run.status = 'running'; saveRun(); renderTimer();
  }
  function pause() { run.remaining = remainingSec(); run.status = 'paused'; saveRun(); renderTimer(); tp.ui.setBadge(0); }
  function stop() { run.status = 'idle'; saveRun(); renderTimer(); tp.ui.setBadge(0); }
  function skipBreak() { run.phase = 'focus'; run.status = 'idle'; saveRun(); renderTimer(); tp.ui.setBadge(0); }

  async function finish(endTs) {
    const wasFocus = run.phase === 'focus';
    if (wasFocus) {
      const name = timerId === 0 ? '' : currentTimer().name;
      const end = endTs || Date.now(), s = run.startedAt || end - run.total * 1000;
      await insertSession(name, s, end, run.total, '');
      run.cycle += 1;
      run.phase = run.cycle % 4 === 0 ? 'long' : 'short';
    } else run.phase = 'focus';
    run.status = 'idle'; saveRun();
    tp.ui.setBadge(0); beep(); toast(tr(wasFocus ? 'focusDone' : 'breakDone'));
    renderTimer(); refreshData();
  }

  async function insertSession(name, s, e, dur, note) {
    await tp.db.run('INSERT INTO sessions(name,start_ts,end_ts,duration_sec,day,type,note) VALUES(?,?,?,?,?,?,?)',
      [name, s, e, Math.round(dur), dayKey(new Date(s)), 'pomo', note || '']);
  }

  function tick() {
    if (run.status === 'running') {
      if (Date.now() >= run.endAt) { finish(run.endAt); return; }
      updateTimerDisplay();
      tp.ui.setBadge(Math.ceil(remainingSec() / 60), phaseName(run.phase));
    }
  }

  // ---------- main view ----------
  const R = 140, C = 2 * Math.PI * R;
  function timerHtml() {
    return `<div class="ring ${run.phase !== 'focus' ? 'brk' : ''}" id="ring">
      <svg viewBox="0 0 300 300"><circle class="track" cx="150" cy="150" r="${R}" fill="none" stroke-width="6"/>
      <circle class="bar" id="bar" cx="150" cy="150" r="${R}" fill="none" stroke-width="6" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg>
      <div class="center"><div class="time" id="time">25:00</div><div class="phase" id="phase"></div></div></div>`;
  }
  function updateTimerDisplay() {
    const rem = remainingSec(), total = run.status === 'idle' ? phaseSeconds(run.phase) : (run.total || phaseSeconds(run.phase));
    const t = $('#time'); if (!t) return;
    t.textContent = `${pad(Math.floor(rem / 60))}:${pad(rem % 60)}`;
    $('#bar').style.strokeDashoffset = String(C * (run.status === 'idle' ? 0 : 1 - rem / Math.max(1, total)));
    $('#phase').textContent = tr('phaseCounter', { phase: phaseName(run.phase), current: (run.cycle % 4) + (run.phase === 'focus' ? 1 : 0) });
    document.title = run.status === 'running' ? `${t.textContent} · Pomodoro` : 'Pomodoro';
  }
  function renderTimer() {
    const stage = $('#stage'); if (!stage) return;
    const name = taskName(currentTimer().name);
    const running = run.status === 'running', paused = run.status === 'paused';
    stage.innerHTML = `
      <div class="timer-pick"><button data-action="toggle-timers">${esc(run.phase === 'focus' ? name : phaseName(run.phase))} ›</button><div id="timers-pop"></div></div>
      ${timerHtml()}
      <div class="actions">
        ${running ? `<button class="btn primary pill" data-action="pause">${tr('pause')}</button>`
          : `<button class="btn primary pill" data-action="start">${paused ? tr('resume') : tr('start')}</button>`}
        ${(running || paused) ? `<button class="btn" data-action="stop">${tr('stop')}</button>` : ''}
        ${run.phase !== 'focus' ? `<button class="btn" data-action="skip">${tr('skipBreak')}</button>` : ''}
      </div>`;
    updateTimerDisplay();
  }
  function renderTimersPop() {
    const pop = $('#timers-pop');
    if (!pop) return;
    if (pop.innerHTML) { pop.innerHTML = ''; return; }
    const disabled = run.status !== 'idle';
    pop.innerHTML = `<div class="popover">
      <div class="row"><button class="pick ${timerId === 0 ? 'on' : ''}" data-action="pick-timer" data-id="0" ${disabled ? 'disabled' : ''}>${esc(tr('defaultTask'))} · ${settings.focus}m</button></div>
      ${timers.map((t) => `<div class="row"><button class="pick ${timerId === t.id ? 'on' : ''}" data-action="pick-timer" data-id="${t.id}" ${disabled ? 'disabled' : ''}>${esc(t.name)} · ${t.minutes}m</button>
        <button class="del" title="${tr('delete')}" data-action="del-timer" data-id="${t.id}">×</button></div>`).join('')}
      <div class="row"><button class="pick" data-action="add-timer">${tr('addTimerOption')}</button></div></div>`;
  }

  async function overviewTotals() {
    const now = new Date(), t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const y0 = t0 - 86400000;
    const [all] = await q('SELECT COUNT(*) c, COALESCE(SUM(duration_sec),0) s FROM sessions');
    const [today] = await q('SELECT COUNT(*) c, COALESCE(SUM(duration_sec),0) s FROM sessions WHERE start_ts>=?', [t0]);
    const [yest] = await q('SELECT COUNT(*) c, COALESCE(SUM(duration_sec),0) s FROM sessions WHERE start_ts>=? AND start_ts<?', [y0, t0]);
    return { all, today, yest };
  }

  async function renderSide() {
    const el = $('#side'); if (!el) return;
    const o = await overviewTotals();
    const rows = await q('SELECT id,name,start_ts,end_ts,duration_sec,note FROM sessions ORDER BY start_ts DESC LIMIT 300');
    history = rows;
    let last = '', list = '';
    rows.forEach((r) => {
      const k = fmtDate(new Date(r.start_ts));
      if (k !== last) { list += `<div class="day">${k}</div>`; last = k; }
      list += `<div class="item" data-action="${batch.on ? 'toggle-sel' : 'open-log'}" data-id="${r.id}">
        ${batch.on ? `<input type="checkbox" ${batch.sel.has(r.id) ? 'checked' : ''} data-action="toggle-sel" data-id="${r.id}">` : '<span class="dot"></span>'}
        <div class="t">${r.name ? `<b>${esc(r.name)}</b>` : ''}${hhmm(r.start_ts)} - ${hhmm(r.end_ts)}</div>
        <span class="d">${fmtDur(r.duration_sec)}</span></div>`;
    });
    el.innerHTML = `<h2>${tr('overview')}</h2>
      <div class="cards">
        <div class="mini"><div class="l">${tr('todayPomos')}</div><div class="v">${o.today.c}</div></div>
        <div class="mini"><div class="l">${tr('todayFocus')}</div><div class="v">${durHtml(o.today.s)}</div></div>
        <div class="mini"><div class="l">${tr('totalPomos')}</div><div class="v">${o.all.c}</div></div>
        <div class="mini"><div class="l">${tr('totalFocused')}</div><div class="v">${durHtml(o.all.s)}</div></div></div>
      <div class="sec-head"><h2>${tr('focusLog')}</h2><div style="display:flex;gap:2px">
        <button class="icon-btn" title="${tr('addRecord')}" data-action="add-log">+</button>
        <div class="menu-wrap"><button class="icon-btn" data-action="log-menu">⋯</button><div id="log-menu"></div></div></div></div>
      ${batch.on ? `<div class="batchbar"><button class="btn danger" data-action="batch-del">${tr('deleteCount', { count: batch.sel.size })}</button><button class="btn" data-action="batch-end">${tr('cancel')}</button></div>` : ''}
      ${list || `<div class="empty">${tr('noRecords')}</div>`}`;
  }

  function renderMain() {
    $('#app').innerHTML = `<div class="app">
      <div class="main"><div class="topbar"><h1>${tr('appName')}</h1><div style="display:flex;gap:2px">
        <button class="icon-btn" title="${tr('addTimerTitle')}" data-action="add-timer">+</button>
        <div class="menu-wrap"><button class="icon-btn" data-action="top-menu">⋯</button><div id="top-menu"></div></div></div></div>
        <div class="stage" id="stage"></div></div>
      <div class="side" id="side"></div></div>`;
    renderTimer(); renderSide();
  }

  // ---------- modals ----------
  function modal(html) {
    $('#modal-root').innerHTML = `<div class="backdrop" data-action="backdrop"><div class="modal">${html}</div></div>`;
  }
  const closeModal = () => { $('#modal-root').innerHTML = ''; };
  const head = (t) => `<h3>${t}<button class="icon-btn" data-action="close">✕</button></h3>`;

  function confirmModal(text, onOk) {
    modal(`${head(tr('confirm'))}<p>${esc(text)}</p><div class="foot"><button class="btn" data-action="close">${tr('cancel')}</button><button class="btn primary" id="ok">${tr('confirm')}</button></div>`);
    $('#ok').onclick = async () => { closeModal(); await onOk(); };
  }

  function addTimerModal() {
    modal(`${head(tr('addTimerTitle'))}
      <div class="field col"><input class="inp" id="tn" placeholder="${tr('name')}" maxlength="40"></div>
      <div class="radio-row"><input type="radio" checked> <span>${tr('pomo')}</span> <input class="inp num" id="tm" type="number" min="1" max="180" value="${settings.focus}"> <span class="muted">${tr('minsShort')}</span></div>
      <div class="foot"><button class="btn" data-action="close">${tr('close')}</button><button class="btn primary" id="save">${tr('save')}</button></div>`);
    $('#tn').focus();
    $('#save').onclick = async () => {
      const name = $('#tn').value.trim(), min = Math.max(1, Math.min(180, parseInt($('#tm').value, 10) || 25));
      if (!name) { $('#tn').focus(); return; }
      const r = await tp.db.run('INSERT INTO timers(name,minutes) VALUES(?,?)', [name, min]);
      await loadTimers(); timerId = Number(r.lastInsertRowid); await tp.kv.set('timerId', timerId);
      run.status = 'idle'; run.phase = 'focus'; saveRun();
      closeModal(); renderTimer();
    };
  }

  function addLogModal() {
    const now = Date.now();
    modal(`${head(tr('addLogTitle'))}
      <div class="field"><label>${tr('task')}</label><input class="inp" id="ln" list="tl" placeholder="${esc(tr('taskPlaceholder'))}"><datalist id="tl">${timers.map((t) => `<option value="${esc(t.name)}">`).join('')}</datalist></div>
      <div class="field"><label>${tr('startTime')}</label><input class="inp" id="ls" type="datetime-local" value="${toLocalInput(now - settings.focus * 60000)}"></div>
      <div class="field"><label>${tr('endTime')}</label><input class="inp" id="le" type="datetime-local" value="${toLocalInput(now)}"></div>
      <div class="field"><label>${tr('type')}</label><select class="inp" id="lt"><option>${tr('pomo')}</option></select></div>
      <div class="field col"><textarea class="inp" id="lo" placeholder="${esc(tr('notePlaceholder'))}"></textarea></div>
      <div class="foot"><button class="btn" data-action="close">${tr('close')}</button><button class="btn primary" id="ok">${tr('ok')}</button></div>`);
    $('#ok').onclick = async () => {
      const s = new Date($('#ls').value).getTime(), e = new Date($('#le').value).getTime();
      if (!(s > 0) || !(e > s)) { toast(tr('invalidTimes')); return; }
      await insertSession($('#ln').value.trim(), s, e, (e - s) / 1000, $('#lo').value);
      closeModal(); refreshData();
    };
  }

  function openLogModal(id) {
    const r = history.find((x) => x.id === id); if (!r) return;
    modal(`${head(esc(taskName(r.name)))}
      <p>${fmtDate(new Date(r.start_ts))} · ${hhmm(r.start_ts)} - ${hhmm(r.end_ts)} · ${fmtDur(r.duration_sec)}</p>
      <div class="field col"><textarea class="inp" id="lo" placeholder="${tr('notes')}">${esc(r.note)}</textarea></div>
      <div class="foot"><button class="btn danger" id="del">${tr('delete')}</button><button class="btn primary" id="save">${tr('saveNotes')}</button></div>`);
    $('#save').onclick = async () => { await tp.db.run('UPDATE sessions SET note=? WHERE id=?', [$('#lo').value, id]); closeModal(); refreshData(); };
    $('#del').onclick = async () => { await tp.db.run('DELETE FROM sessions WHERE id=?', [id]); closeModal(); refreshData(); };
  }

  function settingsModal() {
    modal(`${head(tr('focusSettings'))}
      <div class="set-group">
        <div class="set-row"><span>${tr('pomoDuration')}</span><span><input class="inp num" id="s1" type="number" min="1" max="180" value="${settings.focus}"> <span class="muted">${tr('minutes')}</span></span></div>
        <div class="set-row"><span>${tr('shortDuration')}</span><span><input class="inp num" id="s2" type="number" min="1" max="60" value="${settings.short}"> <span class="muted">${tr('minutes')}</span></span></div>
        <div class="set-row"><span>${tr('longDuration')}</span><span><input class="inp num" id="s3" type="number" min="1" max="120" value="${settings.long}"> <span class="muted">${tr('minutes')}</span></span></div>
        <div class="set-row"><span>${tr('soundOnFinish')}</span><label class="switch"><input type="checkbox" id="s4" ${settings.sound ? 'checked' : ''}><span></span></label></div>
      </div>
      <div class="foot"><button class="btn" data-action="close">${tr('close')}</button><button class="btn primary" id="save">${tr('save')}</button></div>`);
    $('#save').onclick = async () => {
      const n = (id, d, mx) => Math.max(1, Math.min(mx, parseInt($(id).value, 10) || d));
      settings = { focus: n('#s1', 25, 180), short: n('#s2', 5, 60), long: n('#s3', 15, 120), sound: $('#s4').checked };
      await tp.kv.set('settings', settings);
      closeModal(); if (run.status === 'idle') renderTimer(); else updateTimerDisplay();
    };
  }

  async function exportCsv() {
    const rows = await q('SELECT name,start_ts,end_ts,duration_sec,note FROM sessions ORDER BY start_ts');
    const csv = [tr('csvHeader')].concat(rows.map((r) =>
      [taskName(r.name), new Date(r.start_ts).toISOString(), new Date(r.end_ts).toISOString(), (r.duration_sec / 60).toFixed(1), r.note]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))).join('\n');
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'pomodoro-history.csv'; document.body.appendChild(a); a.click(); a.remove();
      toast(tr('exported'));
    } catch (e) {
      try { await navigator.clipboard.writeText(csv); toast(tr('csvCopied')); } catch (e2) { toast(tr('exportFailed')); }
    }
  }

  // ---------- stats ranges ----------
  function range(p, o) {
    const n = new Date(), y = n.getFullYear(), m = n.getMonth(), d = n.getDate();
    let s, e, label;
    if (p === 'day') { s = new Date(y, m, d + o); e = new Date(y, m, d + o + 1); label = o === 0 ? tr('today') : o === -1 ? tr('yesterday') : fmtDate(s); }
    else if (p === 'week') {
      const dow = (n.getDay() + 6) % 7; s = new Date(y, m, d - dow + o * 7); e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7);
      const l = new Date(e.getTime() - 86400000);
      label = o === 0 ? tr('thisWeek') : `${s.getDate()} ${monthName(s.getMonth())} - ${l.getDate()} ${monthName(l.getMonth())}`;
    } else if (p === 'month') { s = new Date(y, m + o, 1); e = new Date(y, m + o + 1, 1); label = `${monthName(s.getMonth())}${o === 0 ? '' : ' ' + s.getFullYear()}`; }
    else { s = new Date(y + o, 0, 1); e = new Date(y + o + 1, 0, 1); label = String(s.getFullYear()); }
    return { s: s.getTime(), e: e.getTime(), label, sd: s, ed: e };
  }
  const agg = async (s, e) => (await q('SELECT COUNT(*) c, COALESCE(SUM(duration_sec),0) s FROM sessions WHERE start_ts>=? AND start_ts<?', [s, e]))[0];
  const sessionsIn = (s, e) => q('SELECT name,start_ts,end_ts,duration_sec FROM sessions WHERE start_ts>=? AND start_ts<? ORDER BY start_ts LIMIT 1000', [s, e]);

  const navHtml = (card, label, withP, p) => `<div class="ctl">
    ${withP ? `<select class="sel" data-change="period" data-card="${card}">${withP.map(([v, l]) => `<option value="${v}" ${p === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
    <div class="nav"><button data-action="nav" data-card="${card}" data-d="-1">‹</button><span>${label}</span><button data-action="nav" data-card="${card}" data-d="1">›</button></div></div>`;

  // ---------- charts ----------
  function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
  function barChart(vals, labels, unit, color) {
    const W = 480, H = 210, L = 38, B = 22, T = 8, max = niceMax(Math.max(...vals, 0)), ph = H - B - T;
    const bw = (W - L) / vals.length;
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}">`;
    for (let i = 0; i <= 4; i++) {
      const y = T + ph - (ph * i) / 4, v = (max * i) / 4;
      s += `<line class="gl" x1="${L}" x2="${W}" y1="${y}" y2="${y}"/><text x="0" y="${y + 4}">${unit === 'm' ? (v >= 60 ? (v / 60).toFixed(v % 60 ? 1 : 0) + 'h' : Math.round(v) + 'm') : Math.round(v)}</text>`;
    }
    vals.forEach((v, i) => {
      const h = (v / max) * ph, x = L + i * bw + bw * 0.2;
      s += `<rect x="${x}" y="${T + ph - Math.max(h, v > 0 ? 2 : 0)}" width="${bw * 0.6}" height="${Math.max(h, v > 0 ? 2 : 0)}" rx="2" fill="${color || 'var(--accent)'}"><title>${labels[i]}: ${unit === 'm' ? fmtDur(v * 60) : v}</title></rect>`;
      if (labels.length <= 12 || i % 3 === 0 || i === labels.length - 1) s += `<text x="${x + bw * 0.3}" y="${H - 6}" text-anchor="middle">${labels[i]}</text>`;
    });
    return s + '</svg>';
  }
  function donut(items, total) {
    const r = 70, c = 2 * Math.PI * r;
    if (!total) return `<svg class="donut" viewBox="0 0 190 190"><circle cx="95" cy="95" r="${r}" fill="none" stroke="var(--border)" stroke-width="14"/><text x="95" y="100" text-anchor="middle" fill="var(--muted)">${tr('noData')}</text></svg>`;
    let off = 0, s = `<svg class="donut" viewBox="0 0 190 190" style="transform:rotate(-90deg)">`;
    items.forEach((it, i) => {
      const len = (it.sec / total) * c;
      s += `<circle cx="95" cy="95" r="${r}" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="14" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-off}"/>`; off += len;
    });
    return s + `</svg>`;
  }

  // ---------- stats cards ----------
  async function kpiCards() {
    const o = await overviewTotals();
    const arrow = (a, b) => `<span class="${a >= b ? 'up' : 'down'}">${a >= b ? '↑' : '↓'}</span>`;
    return `<div class="kpis">
      <div class="kpi"><div class="v">${o.today.c}</div><div class="l">${tr('todayPomos')}</div><div class="c">${tr('fromYesterday', { value: o.yest.c })} ${arrow(o.today.c, o.yest.c)}</div></div>
      <div class="kpi"><div class="v">${o.all.c}</div><div class="l">${tr('totalPomos')}</div></div>
      <div class="kpi"><div class="v">${durHtml(o.today.s)}</div><div class="l">${tr('todayFocus')}</div><div class="c">${tr('fromYesterday', { value: fmtDur(o.yest.s) })} ${arrow(o.today.s, o.yest.s)}</div></div>
      <div class="kpi"><div class="v">${durHtml(o.all.s)}</div><div class="l">${tr('totalFocused')}</div></div></div>`;
  }

  async function renderCard(name) {
    const el = document.getElementById('c-' + name); if (!el) return;
    if (name === 'kpi') { el.innerHTML = `<h4>${tr('overview')}</h4>${await kpiCards()}`; return; }

    if (name === 'detail') {
      const st = cardState.detail, r = range(st.p, st.o), rows = await sessionsIn(r.s, r.e), by = {};
      rows.forEach((x) => { by[x.name] = (by[x.name] || 0) + x.duration_sec; });
      const items = Object.keys(by).map((k) => ({ name: k, sec: by[k] })).sort((a, b) => b.sec - a.sec), total = items.reduce((a, b) => a + b.sec, 0);
      el.innerHTML = `<div class="head"><h4>${tr('details')}</h4>${navHtml('detail', r.label, [['day', tr('day')], ['week', tr('week')], ['month', tr('month')]], st.p)}</div>
        <div class="donut-wrap">${donut(items, total)}<div class="legend">${items.map((it, i) => `<div><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(taskName(it.name))} · ${fmtDur(it.sec)}</div>`).join('')}</div></div>`;
    }

    if (name === 'trend') {
      const st = cardState.trend, r = range(st.p, st.o), vals = [], labels = [];
      const days = Math.round((r.e - r.s) / 86400000);
      for (let i = 0; i < days; i++) {
        const a = await agg(r.s + i * 86400000, r.s + (i + 1) * 86400000);
        vals.push(Math.round(a.s / 60)); labels.push(st.p === 'week' ? dowName(i) : String(i + 1));
      }
      const elapsed = Math.max(1, Math.min(days, Math.ceil((Date.now() - r.s) / 86400000))), tot = vals.reduce((a, b) => a + b, 0);
      el.innerHTML = `<div class="head"><h4>${tr('trends')}</h4>${navHtml('trend', r.label, [['week', tr('week')], ['month', tr('month')]], st.p)}</div>
        <div class="muted" style="margin-bottom:6px">${tr('dailyAverage', { value: fmtDur((tot / elapsed) * 60) })}</div>${barChart(vals, labels, 'm')}`;
    }

    if (name === 'timeline') {
      const r = range('week', cardState.timeline.o), rows = await sessionsIn(r.s, r.e);
      const W = 480, H = 250, L = 38, T = 8, B = 22, ph = H - T - B, cw = (W - L) / 7;
      let s = `<svg class="chart" viewBox="0 0 ${W} ${H}">`;
      for (let h = 0; h <= 24; h += 4) { const y = T + (ph * h) / 24; s += `<line class="gl" x1="${L}" x2="${W}" y1="${y}" y2="${y}"/><text x="0" y="${y + 4}">${pad(h)}:00</text>`; }
      for (let i = 0; i < 7; i++) s += `<text x="${L + i * cw + cw / 2}" y="${H - 6}" text-anchor="middle">${dowName(i)}</text>`;
      rows.forEach((x) => {
        const di = Math.floor((x.start_ts - r.s) / 86400000), ds = r.s + di * 86400000;
        const y1 = ((x.start_ts - ds) / 86400000) * 24, y2 = Math.min(24, ((Math.min(x.end_ts, ds + 86400000) - ds) / 86400000) * 24);
        s += `<rect x="${L + di * cw + cw * 0.15}" y="${T + (ph * y1) / 24}" width="${cw * 0.7}" height="${Math.max(2, (ph * (y2 - y1)) / 24)}" rx="2" fill="var(--accent)" opacity=".85"><title>${esc(taskName(x.name))} ${hhmm(x.start_ts)}-${hhmm(x.end_ts)}</title></rect>`;
      });
      el.innerHTML = `<div class="head"><h4>${tr('timeline')}</h4>${navHtml('timeline', r.label)}</div>${s}</svg>`;
    }

    if (name === 'hours') {
      const r = range('month', cardState.hours.o), rows = await sessionsIn(r.s, r.e), v = new Array(24).fill(0);
      rows.forEach((x) => {
        let t = x.start_ts; const end = x.end_ts;
        while (t < end) {
          const d = new Date(t), nxt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime(), seg = Math.min(end, nxt) - t;
          v[d.getHours()] += seg / 60000; t = Math.min(end, nxt);
        }
      });
      el.innerHTML = `<div class="head"><h4>${tr('mostFocusedTime')}</h4>${navHtml('hours', r.label)}</div>${barChart(v.map((x) => Math.round(x)), v.map((_, i) => pad(i) + ':00'), 'm')}`;
    }

    if (name === 'grid') {
      const r = range('year', cardState.grid.o);
      const rows = await q('SELECT day, SUM(duration_sec) s FROM sessions WHERE start_ts>=? AND start_ts<? GROUP BY day', [r.s, r.e]), map = {};
      rows.forEach((x) => { map[x.day] = x.s; });
      const first = new Date(r.sd), off = (first.getDay() + 6) % 7, days = Math.round((r.e - r.s) / 86400000), cell = 11, gap = 3, L = 0, T = 16;
      const weeks = Math.ceil((off + days) / 7), W = weeks * (cell + gap), H = T + 7 * (cell + gap);
      const col = (sec) => !sec ? 'color-mix(in srgb, var(--text) 10%, transparent)' : sec < 3600 ? 'color-mix(in srgb, var(--accent) 30%, white)' : sec < 10800 ? 'color-mix(in srgb, var(--accent) 65%, white)' : sec < 18000 ? 'var(--accent)' : 'color-mix(in srgb, var(--accent) 70%, black)';
      let s = `<svg class="chart" viewBox="0 0 ${W + 70} ${H}">`, lastM = -1;
      for (let i = 0; i < days; i++) {
        const d = new Date(r.s + i * 86400000), idx = off + i, w = Math.floor(idx / 7), dw = idx % 7, k = dayKey(d);
        if (d.getMonth() !== lastM && dw < 7) { lastM = d.getMonth(); if (d.getDate() <= 7) s += `<text x="${L + w * (cell + gap)}" y="10">${monthName(lastM)}</text>`; }
        s += `<rect x="${L + w * (cell + gap)}" y="${T + dw * (cell + gap)}" width="${cell}" height="${cell}" rx="2" fill="${col(map[k])}"><title>${k}: ${fmtDur(map[k] || 0)}</title></rect>`;
      }
      [['0m', 0], ['0-1h', 1], ['1h-3h', 3600], ['3h-5h', 10800], ['>5h', 18000]].forEach(([l, v], i) => {
        s += `<rect x="${W + 8}" y="${T + 40 + i * 14}" width="9" height="9" rx="2" fill="${col(v)}"/><text x="${W + 22}" y="${T + 48 + i * 14}">${l}</text>`;
      });
      el.innerHTML = `<div class="head"><h4>${tr('yearlyGrid')}</h4>${navHtml('grid', r.label)}</div>${s}</svg>`;
    }

    if (name === 'cPomo' || name === 'cFocus') {
      const st = cardState[name], vals = [], labels = [], n = new Date();
      for (let i = 6; i >= 0; i--) {
        let s, e, l;
        if (st.p === 'day') { s = new Date(n.getFullYear(), n.getMonth(), n.getDate() - i); e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1); l = i === 0 ? tr('today') : String(s.getDate()); }
        else if (st.p === 'week') { const dow = (n.getDay() + 6) % 7; s = new Date(n.getFullYear(), n.getMonth(), n.getDate() - dow - i * 7); e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7); l = i === 0 ? tr('thisShort') : `${s.getDate()}/${s.getMonth() + 1}`; }
        else { s = new Date(n.getFullYear(), n.getMonth() - i, 1); e = new Date(s.getFullYear(), s.getMonth() + 1, 1); l = monthName(s.getMonth()); }
        const a = await agg(s.getTime(), e.getTime());
        vals.push(name === 'cPomo' ? a.c : Math.round(a.s / 60)); labels.push(l);
      }
      el.innerHTML = `<div class="head"><h4>${tr(name === 'cPomo' ? 'recentPomoCurve' : 'recentFocusCurve')}</h4>
        <select class="sel" data-change="period" data-card="${name}">${[['day', tr('day')], ['week', tr('week')], ['month', tr('month')]].map(([v, l]) => `<option value="${v}" ${st.p === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        ${barChart(vals, labels, name === 'cPomo' ? '' : 'm')}`;
    }
  }

  async function renderStats() {
    const cards = statsTab === 'overview' ? ['kpi', 'cPomo', 'cFocus'] : ['kpi', 'detail', 'trend', 'timeline', 'hours', 'grid'];
    const box = (n) => `<div class="card" id="c-${n}"></div>`;
    const body = statsTab === 'overview'
      ? `${box('kpi')}<div class="grid2" style="margin-top:12px">${box('cPomo')}${box('cFocus')}</div>`
      : `${box('kpi')}<div class="grid2" style="margin-top:12px">${box('detail')}${box('trend')}</div><div class="grid2">${box('timeline')}${box('hours')}</div>${box('grid')}`;
    $('#app').innerHTML = `<div class="stats"><div class="stats-head"><h1>${tr('statistics')}</h1>
      <div class="tabs"><button class="${statsTab === 'overview' ? 'on' : ''}" data-action="tab" data-tab="overview">${tr('overview')}</button><button class="${statsTab === 'focus' ? 'on' : ''}" data-action="tab" data-tab="focus">${tr('tabFocus')}</button></div>
      <button class="btn primary" data-action="back">${tr('done')}</button></div>${body}</div>`;
    await Promise.all(cards.map(renderCard));
  }

  async function refreshData() {
    if (view === 'stats') await renderStats(); else await renderSide();
  }

  // ---------- events ----------
  async function loadTimers() { timers = await q('SELECT id,name,minutes FROM timers ORDER BY id'); }

  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('[data-action]');
    if (!t) {
      if (!ev.target.closest('.timer-pick')) { const p = $('#timers-pop'); if (p) p.innerHTML = ''; }
      if (!ev.target.closest('.menu-wrap')) ['top-menu', 'log-menu'].forEach((i) => { const m = document.getElementById(i); if (m) m.innerHTML = ''; });
      return;
    }
    const a = t.dataset.action, id = Number(t.dataset.id);
    if (a === 'backdrop') { if (ev.target === t) closeModal(); return; }
    if (a === 'close') closeModal();
    else if (a === 'start') start();
    else if (a === 'pause') pause();
    else if (a === 'stop') stop();
    else if (a === 'skip') skipBreak();
    else if (a === 'toggle-timers') renderTimersPop();
    else if (a === 'pick-timer') { timerId = id; await tp.kv.set('timerId', id); renderTimer(); }
    else if (a === 'del-timer') {
      await tp.db.run('DELETE FROM timers WHERE id=?', [id]); if (timerId === id) { timerId = 0; await tp.kv.set('timerId', 0); }
      await loadTimers(); renderTimer();
    }
    else if (a === 'add-timer') addTimerModal();
    else if (a === 'add-log') addLogModal();
    else if (a === 'open-log') openLogModal(id);
    else if (a === 'top-menu') {
      const m = $('#top-menu'); m.innerHTML = m.innerHTML ? '' : `<div class="menu"><button data-action="stats">◔ ${tr('statistics')}</button><button data-action="settings">⚙ ${tr('focusSettings')}</button></div>`;
    }
    else if (a === 'log-menu') {
      const m = $('#log-menu'); m.innerHTML = m.innerHTML ? '' : `<div class="menu"><button data-action="batch-start">☑ ${tr('batchManage')}</button><button data-action="export">↗ ${tr('exportAction')}</button><button class="danger" data-action="del-all">🗑 ${tr('deleteAll')}</button></div>`;
    }
    else if (a === 'stats') { view = 'stats'; renderStats(); }
    else if (a === 'back') { view = 'main'; renderMain(); }
    else if (a === 'tab') { statsTab = t.dataset.tab; renderStats(); }
    else if (a === 'settings') settingsModal();
    else if (a === 'export') exportCsv();
    else if (a === 'del-all') confirmModal(tr('confirmDeleteAll'), async () => { await tp.db.run('DELETE FROM sessions'); refreshData(); });
    else if (a === 'batch-start') { batch = { on: true, sel: new Set() }; renderSide(); }
    else if (a === 'batch-end') { batch = { on: false, sel: new Set() }; renderSide(); }
    else if (a === 'toggle-sel') { if (batch.sel.has(id)) batch.sel.delete(id); else batch.sel.add(id); renderSide(); }
    else if (a === 'batch-del') {
      if (!batch.sel.size) return;
      const ids = [...batch.sel];
      await tp.db.transaction(ids.map((i) => ({ sql: 'DELETE FROM sessions WHERE id=?', params: [i] })));
      batch = { on: false, sel: new Set() }; renderSide();
    }
    else if (a === 'nav') {
      const c = t.dataset.card; cardState[c].o += Number(t.dataset.d); if (cardState[c].o > 0 && c !== 'grid') cardState[c].o = 0; if (cardState[c].o > 0) cardState[c].o = 0;
      renderCard(c);
    }
  });

  document.addEventListener('change', (ev) => {
    const t = ev.target.closest('[data-change="period"]'); if (!t) return;
    const c = t.dataset.card; cardState[c].p = t.value; cardState[c].o = 0; renderCard(c);
  });

  // ---------- init ----------
  function applyContext(ctx) {
    document.documentElement.dataset.theme = ctx.theme || 'dark';
    language = ctx.language || 'en';
    document.documentElement.lang = language;
  }

  async function init() {
    await tp.db.run('CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL, duration_sec INTEGER NOT NULL, day TEXT NOT NULL, type TEXT DEFAULT \'pomo\', note TEXT DEFAULT \'\')');
    await tp.db.run('CREATE INDEX IF NOT EXISTS idx_sessions_start ON sessions(start_ts)');
    await tp.db.run('CREATE TABLE IF NOT EXISTS timers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, minutes INTEGER NOT NULL)');
    const s = await tp.kv.get('settings'); if (s) settings = Object.assign(settings, s);
    const r = await tp.kv.get('run'); if (r) run = Object.assign(run, r);
    timerId = (await tp.kv.get('timerId')) || 0;
    const context = await tp.getContext();
    applyContext(context);
    await loadTimers();
    if (timerId && !timers.find((x) => x.id === timerId)) timerId = 0;
    if (run.status === 'running' && Date.now() >= run.endAt) { renderMain(); await finish(run.endAt); } else renderMain();
    setInterval(tick, 500);
    tp.onContextChange((ctx) => {
      const changed = ctx.language !== language;
      applyContext(ctx);
      if (changed) { if (view === 'stats') renderStats(); else renderMain(); }
    });
  }
  init();
})();
