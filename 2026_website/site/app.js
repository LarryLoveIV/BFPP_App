/* 2026 BFPP site: entry form + follow-along pages, all fed by one JSON feed from the Apps Script. */
(function () {
  'use strict';

  const CFG = window.BFPP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const DEMO = !CFG.API_URL || params.has('demo');
  // ?demo=open previews the site before the deadline (entry form); plain demo shows a finished tournament.
  const FEED_URL = DEMO ? (params.get('demo') === 'open' ? 'demo/feed-open.json' : 'demo/feed.json') : CFG.API_URL;

  const SLOTS = ['QB', 'QB', 'RB', 'RB', 'RB', 'RB', 'WR', 'WR', 'WR', 'WR', 'TE', 'TE', 'FLEX', 'FLEX', 'K', 'DST'];
  const FLEX = new Set(['RB', 'WR', 'TE']);
  const POS_TABS = ['ALL', 'QB', 'RB', 'WR', 'TE', 'K', 'DST'];
  const LS = { picks: 'bfpp2026.picks', form: 'bfpp2026.form', done: 'bfpp2026.submitted' };

  const $app = document.getElementById('app');
  let feed = null;   // raw feed
  let D = null;      // derived data
  let timer = null;
  const ui = { lbQuery: '', plTab: 'ALL', plQuery: '', pkTab: 'ALL', open: {} };

  // ------------------------------------------------------------ helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pts = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const money = (n) => '$' + n.toLocaleString();
  const entriesText = (n) => (n === 1 ? '1 entry' : `${n} entries`);
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  function fmtDeadline(iso) {
    const d = new Date(iso);
    return d.toLocaleString('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET';
  }
  function fmtKick(iso) {
    const d = new Date(iso);
    return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  }
  function fmtTime(iso) {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  // ------------------------------------------------------------ data
  async function load() {
    try {
      const res = await fetch(FEED_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const next = await res.json();
      const first = !feed;
      feed = next;
      D = derive(feed);
      // Don't wipe the entry form (or a search box) out from under someone typing.
      const typing = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
      if (first || (!typing && !(route().view === 'home' && !feed.locked))) render();
      else renderFooter();
    } catch (err) {
      if (!feed) $app.innerHTML = `<div class="card notice err">Couldn't load the pool data (${esc(err.message)}). Try refreshing the page.</div>`;
    }
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (DEMO || !feed) return;
    const live = feed.games.some((g) => g.state === 'in');
    timer = setTimeout(load, live ? 60e3 : 300e3);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !DEMO) load(); });

  function derive(f) {
    const rk = f.rounds.map((r) => r.key);
    const total = (o) => rk.reduce((s, k) => s + (o[k] || 0), 0);
    const players = new Map(f.players.map((p) => [p.id, { ...p, total: total(p.pts) }]));
    const counts = new Map(), pickers = new Map();
    const entries = f.entries.map((e) => {
      const ps = e.picks.map((id) => players.get(id) || { id, name: id || '?', pos: '?', team: '', status: 'alive', pts: {}, parts: {}, total: 0 });
      ps.forEach((p) => {
        counts.set(p.id, (counts.get(p.id) || 0) + 1);
        if (!pickers.has(p.id)) pickers.set(p.id, []);
        pickers.get(p.id).push(e.name);
      });
      const byRound = {};
      rk.forEach((k) => { byRound[k] = ps.reduce((s, p) => s + (p.pts[k] || 0), 0); });
      return { ...e, players: ps, byRound, total: total(byRound),
        left: ps.filter((p) => p.status !== 'out').length, live: ps.filter((p) => p.status === 'live').length };
    });
    entries.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    entries.forEach((e, i) => { e.rank = i > 0 && e.total === entries[i - 1].total ? entries[i - 1].rank : i + 1; });
    return { rk, players, entries, counts, pickers, byId: new Map(entries.map((e) => [String(e.id), e])) };
  }

  // ------------------------------------------------------------ routing
  function route() {
    const [view, arg] = location.hash.replace(/^#\/?/, '').split('/');
    return { view: view || 'home', arg: decodeURIComponent(arg || '') };
  }
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

  function render() {
    if (!feed) return;
    const { view, arg } = route();
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === view || (view === 'entry' && a.dataset.nav === 'leaderboard')));
    const views = { home: viewHome, leaderboard: viewLeaderboard, entry: viewEntry, players: viewPlayers, picked: viewPicked };
    (views[view] || viewHome)(arg);
    renderFooter();
  }

  function renderFooter() {
    const el = document.querySelector('.updated');
    if (DEMO) { el.textContent = 'Demo data.'; return; }
    const live = feed.games.some((g) => g.state === 'in');
    el.textContent = (feed.updatedAt ? `Scores updated ${fmtTime(feed.updatedAt)}. ` : '') +
      (live ? 'Games in progress — this page refreshes every minute.' : 'This page refreshes on its own.');
  }

  // ------------------------------------------------------------ shared bits
  const pot = () => feed.entryCount * feed.entryFee;

  function gamesStrip() {
    if (!feed.games.length) return '';
    return `<div class="games">${feed.games.map((g) => {
      const live = g.state === 'in';
      const side = (abbr, score) => `<div class="t ${g.winner ? (g.winner === abbr ? 'won' : 'lost') : ''}"><span>${esc(abbr)}</span><span>${g.state === 'pre' ? '' : score}</span></div>`;
      return `<div class="game${live ? ' live' : ''}">
        <div class="r"><span>${esc(g.round)}</span><span class="${live ? 'livetag' : ''}">${esc(g.state === 'pre' ? fmtKick(g.kickoff) : g.detail)}</span></div>
        ${side(g.away, g.awayScore)}${side(g.home, g.homeScore)}</div>`;
    }).join('')}</div>`;
  }

  function statusTag(p) {
    if (p.status === 'out') return '<span class="tag out">OUT</span>';
    if (p.status === 'live') return '<span class="tag live">LIVE</span>';
    return '';
  }

  function hiddenNotice() {
    return `<div class="card notice">Everyone's teams show up here once entries close at
      <strong>${esc(fmtDeadline(feed.deadline))}</strong>. ${entriesText(feed.entryCount)} so far — pot ${money(pot())}.
      ${feed.locked ? '' : '<a href="#/">Enter your team →</a>'}</div>`;
  }

  function roundHeads() { return feed.rounds.map((r) => `<th class="num rcol" title="${esc(r.label)}">${esc(r.key)}</th>`).join(''); }
  function roundCells(o) { return D.rk.map((k) => `<td class="num rcol">${pts(o[k] || 0)}</td>`).join(''); }

  function breakdownHtml(p) {
    const parts = D.rk.filter((k) => p.parts && p.parts[k]).map((k) => `<div><b>${esc(k)}:</b> ${esc(p.parts[k])}</div>`);
    return parts.length ? parts.join('') : 'No points yet.';
  }

  function bindToggles(root) {
    root.querySelectorAll('tr[data-open]').forEach((tr) => {
      tr.onclick = () => { const k = tr.dataset.open; ui.open[k] = !ui.open[k]; render(); };
    });
    root.querySelectorAll('tr[data-href]').forEach((tr) => { tr.onclick = () => { location.hash = tr.dataset.href; }; });
  }

  function tabsHtml(active, counts) {
    return POS_TABS.map((t) => `<button type="button" class="tab${active === t ? ' on' : ''}" data-tab="${t}">${t}${counts && counts[t] != null ? `<span class="n">${counts[t]}</span>` : ''}</button>`).join('');
  }

  function leaderTable(rows) {
    if (!rows.length) return '<div class="card muted">No entries.</div>';
    return `<div class="table-wrap"><table>
      <thead><tr><th>#</th><th>Entry</th>${roundHeads()}<th class="num">Total</th><th class="num" title="Players still alive">Left</th></tr></thead>
      <tbody>${rows.map((e) => `<tr class="click${e.rank <= feed.payoutPlaces ? ' money' : ''}" data-href="#/entry/${encodeURIComponent(e.id)}">
        <td class="rank">${e.rank}</td>
        <td><span class="pname">${esc(e.name)}</span>${e.live ? `<span class="tag live">${e.live} LIVE</span>` : ''}</td>
        ${roundCells(e.byRound)}
        <td class="num tot">${pts(e.total)}</td>
        <td class="num">${e.left}/16</td></tr>`).join('')}</tbody></table></div>`;
  }

  // ------------------------------------------------------------ views
  function viewHome() {
    const rules = rulesHtml();
    if (feed.locked) {
      const top = D.entries.slice(0, 10);
      $app.innerHTML = `
        <div class="page-head"><h1>Entries are closed</h1><span class="muted">${entriesText(feed.entryCount)} · pot ${money(pot())}</span></div>
        ${gamesStrip()}
        <div class="page-head"><h2>Top 10</h2><a href="#/leaderboard">Full leaderboard →</a></div>
        ${leaderTable(top)}
        ${rules}`;
      bindToggles($app);
      return;
    }
    const done = ls.get(LS.done);
    $app.innerHTML = `
      <div class="page-head"><h1>Enter your team</h1><span class="muted">Closes ${esc(fmtDeadline(feed.deadline))}</span></div>
      ${rules}
      <section class="card" id="entry">${done ? confirmationHtml(done) : formHtml()}</section>`;
    if (done) {
      $app.querySelector('#another').onclick = () => { ls.del(LS.done); render(); document.getElementById('entry').scrollIntoView(); };
    } else {
      mountForm($app.querySelector('#entry'));
    }
  }

  function rulesHtml() {
    const t = document.getElementById('rules').content.cloneNode(true);
    t.querySelectorAll('[data-deadline]').forEach((el) => { el.textContent = fmtDeadline(feed.deadline); });
    t.querySelectorAll('[data-entries]').forEach((el) => { el.textContent = entriesText(feed.entryCount); });
    t.querySelectorAll('[data-pot]').forEach((el) => { el.textContent = money(pot()); });
    if (feed.locked) t.querySelector('.rules').insertAdjacentHTML('afterbegin', '<h2 style="margin-top:0">Rules</h2>');
    const div = document.createElement('div');
    div.appendChild(t);
    return div.innerHTML;
  }

  function viewLeaderboard() {
    if (!feed.locked) { $app.innerHTML = `<div class="page-head"><h1>Leaderboard</h1></div>${hiddenNotice()}`; return; }
    const q = ui.lbQuery.trim().toLowerCase();
    const rows = D.entries.filter((e) => !q || e.name.toLowerCase().includes(q));
    const leader = D.entries[0];
    $app.innerHTML = `
      <div class="page-head"><h1>Leaderboard</h1><span class="muted"><span class="tag money">TOP ${feed.payoutPlaces}</span> in the money</span></div>
      <div class="stats">
        <div class="stat"><div class="k">Entries</div><div class="v">${feed.entryCount}</div></div>
        <div class="stat"><div class="k">Pot</div><div class="v">${money(pot())}</div></div>
        <div class="stat"><div class="k">Leader</div><div class="v">${leader ? pts(leader.total) : '–'}</div></div>
      </div>
      ${gamesStrip()}
      <div class="filters"><input type="search" id="lbq" placeholder="Find an entry" value="${esc(ui.lbQuery)}" /></div>
      <div id="lbt">${leaderTable(rows)}</div>`;
    bindToggles($app);
    const input = $app.querySelector('#lbq');
    input.oninput = () => {
      ui.lbQuery = input.value;
      const qq = input.value.trim().toLowerCase();
      $app.querySelector('#lbt').innerHTML = leaderTable(D.entries.filter((e) => !qq || e.name.toLowerCase().includes(qq)));
      bindToggles($app.querySelector('#lbt'));
    };
  }

  function viewEntry(id) {
    if (!feed.locked) { $app.innerHTML = `<div class="page-head"><h1>Entry</h1></div>${hiddenNotice()}`; return; }
    const e = D.byId.get(String(id));
    if (!e) { $app.innerHTML = '<div class="card">That entry wasn\'t found. <a href="#/leaderboard">Back to the leaderboard</a></div>'; return; }
    const n = D.entries.length;
    $app.innerHTML = `
      <div class="page-head"><h1>${esc(e.name)}</h1><span class="muted">${e.rank <= feed.payoutPlaces ? '<span class="tag money">IN THE MONEY</span> ' : ''}Rank ${e.rank} of ${n}</span></div>
      <div class="stats">
        ${feed.rounds.map((r) => `<div class="stat"><div class="k">${esc(r.label)}</div><div class="v">${pts(e.byRound[r.key] || 0)}</div></div>`).join('')}
        <div class="stat"><div class="k">Total</div><div class="v">${pts(e.total)}</div></div>
        <div class="stat"><div class="k">Players left</div><div class="v">${e.left}/16</div></div>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Spot</th><th>Player</th>${roundHeads()}<th class="num">Total</th></tr></thead>
        <tbody>${e.players.map((p, i) => {
          const k = `e${e.id}:${i}`;
          return `<tr class="click${p.status === 'out' ? ' out' : ''}" data-open="${esc(k)}">
            <td><span class="pos">${SLOTS[i]}</span></td>
            <td><span class="pname">${esc(p.name)}</span>${statusTag(p)}<div class="psub">${esc(p.pos)} · ${esc(p.team)}</div></td>
            ${roundCells(p.pts)}<td class="num tot">${pts(p.total)}</td></tr>
            ${ui.open[k] ? `<tr class="breakdown"><td colspan="${3 + D.rk.length}">${breakdownHtml(p)}</td></tr>` : ''}`;
        }).join('')}</tbody></table></div>
      <p class="muted">Tap a player to see how they scored. <a href="#/leaderboard">← Leaderboard</a></p>`;
    bindToggles($app);
  }

  function viewPlayers() {
    const counts = {};
    POS_TABS.forEach((t) => { counts[t] = t === 'ALL' ? D.players.size : [...D.players.values()].filter((p) => p.pos === t).length; });
    $app.innerHTML = `
      <div class="page-head"><h1>Player scores</h1><span class="muted">Tap a player for the breakdown</span></div>
      <div class="filters"><div class="tabs">${tabsHtml(ui.plTab, counts)}</div>
        <input type="search" id="plq" placeholder="Search player or team" value="${esc(ui.plQuery)}" /></div>
      <div id="plt"></div>`;
    const draw = () => {
      const q = ui.plQuery.trim().toLowerCase();
      const rows = [...D.players.values()]
        .filter((p) => (ui.plTab === 'ALL' || p.pos === ui.plTab) && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
      const n = D.entries.length;
      const showPicked = feed.locked && n > 0;
      $app.querySelector('#plt').innerHTML = !rows.length ? '<div class="card muted">No players match.</div>' : `<div class="table-wrap"><table>
        <thead><tr><th>Player</th>${showPicked ? '<th class="num">Picked</th>' : ''}${roundHeads()}<th class="num">Total</th></tr></thead>
        <tbody>${rows.map((p) => {
          const k = 'p:' + p.id;
          return `<tr class="click${p.status === 'out' ? ' out' : ''}" data-open="${esc(k)}">
            <td><span class="pos">${esc(p.pos)}</span> <span class="pname">${esc(p.name)}</span>${statusTag(p)}<div class="psub">${esc(p.team)}</div></td>
            ${showPicked ? `<td class="num">${Math.round(100 * (D.counts.get(p.id) || 0) / n)}%</td>` : ''}
            ${roundCells(p.pts)}<td class="num tot">${pts(p.total)}</td></tr>
            ${ui.open[k] ? `<tr class="breakdown"><td colspan="${2 + D.rk.length + (showPicked ? 1 : 0)}">${breakdownHtml(p)}</td></tr>` : ''}`;
        }).join('')}</tbody></table></div>`;
      bindToggles($app.querySelector('#plt'));
    };
    $app.querySelectorAll('.tab').forEach((b) => { b.onclick = () => { ui.plTab = b.dataset.tab; render(); }; });
    const input = $app.querySelector('#plq');
    input.oninput = () => { ui.plQuery = input.value; draw(); };
    draw();
  }

  function viewPicked() {
    if (!feed.locked) { $app.innerHTML = `<div class="page-head"><h1>Most picked</h1></div>${hiddenNotice()}`; return; }
    const n = D.entries.length;
    const rows = [...D.players.values()]
      .filter((p) => D.counts.get(p.id) && (ui.pkTab === 'ALL' || p.pos === ui.pkTab))
      .sort((a, b) => D.counts.get(b.id) - D.counts.get(a.id) || b.total - a.total);
    const max = rows.length ? D.counts.get(rows[0].id) : 1;
    $app.innerHTML = `
      <div class="page-head"><h1>Most picked</h1><span class="muted">Tap a player to see who took them</span></div>
      <div class="filters"><div class="tabs">${tabsHtml(ui.pkTab)}</div></div>
      ${!rows.length ? '<div class="card muted">Nobody picked anyone here.</div>' : `<div class="table-wrap"><table>
        <thead><tr><th>Player</th><th>Picked by</th><th class="num">Pts</th></tr></thead>
        <tbody>${rows.map((p) => {
          const c = D.counts.get(p.id), k = 'k:' + p.id;
          return `<tr class="click${p.status === 'out' ? ' out' : ''}" data-open="${esc(k)}">
            <td><span class="pos">${esc(p.pos)}</span> <span class="pname">${esc(p.name)}</span>${statusTag(p)}<div class="psub">${esc(p.team)}</div></td>
            <td style="width:38%">${c} · ${Math.round(100 * c / n)}%<div class="bar"><i style="width:${(100 * c / max).toFixed(1)}%"></i></div></td>
            <td class="num tot">${pts(p.total)}</td></tr>
            ${ui.open[k] ? `<tr class="breakdown"><td colspan="3">${D.pickers.get(p.id).map(esc).join(', ')}</td></tr>` : ''}`;
        }).join('')}</tbody></table></div>`}`;
    $app.querySelectorAll('.tab').forEach((b) => { b.onclick = () => { ui.pkTab = b.dataset.tab; render(); }; });
    bindToggles($app);
  }

  // ------------------------------------------------------------ entry form + picker
  function formHtml() {
    const f = ls.get(LS.form) || {};
    return `
      <h2 style="margin-top:0">Your team</h2>
      <div class="field"><label for="fname">Your name</label><input type="text" id="fname" autocomplete="name" maxlength="80" value="${esc(f.name || '')}" /></div>
      <div class="field"><label for="fcontact">Email or phone <span class="hint">— optional, for the leaderboard link and updates (email preferred)</span></label>
        <input type="text" id="fcontact" autocomplete="email" maxlength="120" value="${esc(f.contact || '')}" /></div>
      <p class="muted" style="font-size:.85rem">Tap <b>+</b> to add a player; they drop into the next open spot for their position, then FLEX.
        Tap a filled spot up top to remove that player, or an empty one to see players for it.</p>
      <div class="picker">
        <div class="top"><div class="status"><span class="count"></span><button type="button" class="clear">Clear all</button></div><div class="slots"></div></div>
        <div class="pfilters"><div class="tabs ptabs"></div><input class="psearch" type="search" placeholder="Search player or team" autocomplete="off" /></div>
        <div class="list"></div>
        <div class="footer"><div id="form-msg"></div><button type="button" class="btn submit"></button></div>
      </div>`;
  }

  function confirmationHtml(done) {
    const name = (id) => (D.players.get(id) || { name: id }).name;
    return `
      <div class="notice card" style="margin-top:0"><strong>Team saved for ${esc(done.name)}!</strong> Take a screenshot of your team.</div>
      <div class="confirm-list">${done.picks.map((id, i) => `<span class="sp">${SLOTS[i]}</span><span>${esc(name(id))}</span>`).join('')}</div>
      <p class="muted">Need to change it? Text me. Entering for someone else?
        <button type="button" class="btn small ghost" id="another">Start another entry</button></p>`;
  }

  function mountForm(root) {
    const el = (s) => root.querySelector(s);
    const players = [...D.players.values()].filter((p) => SLOTS.includes(p.pos));
    const byId = new Map(players.map((p) => [p.id, p]));
    const saved = ls.get(LS.picks);
    const s = {
      roster: Array.isArray(saved) && saved.length === SLOTS.length ? saved.map((id) => (byId.has(id) ? id : null)) : SLOTS.map(() => null),
      tab: 'ALL', query: '', busy: false,
    };
    const PTABS = ['ALL', 'QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DST'];
    const max = feed.maxPerTeam || 2;

    const teamCount = (team) => s.roster.filter((id) => id && byId.get(id).team === team).length;
    const openSlotFor = (pos) => {
      let i = SLOTS.findIndex((slot, k) => slot === pos && !s.roster[k]);
      if (i < 0 && FLEX.has(pos)) i = SLOTS.findIndex((slot, k) => slot === 'FLEX' && !s.roster[k]);
      return i;
    };
    const whyBlocked = (p) => {
      if (openSlotFor(p.pos) < 0) return FLEX.has(p.pos) ? `${p.pos} and FLEX full` : `${p.pos} full`;
      if (teamCount(p.team) >= max) return `Already ${max} from ${p.team}`;
      return null;
    };
    const filled = () => s.roster.filter(Boolean).length;
    const save = () => ls.set(LS.picks, s.roster);
    const saveForm = () => ls.set(LS.form, { name: el('#fname').value, contact: el('#fcontact').value });

    function renderSlots() {
      el('.count').textContent = `${filled()} / ${SLOTS.length} players`;
      el('.slots').innerHTML = SLOTS.map((pos, i) => {
        const p = s.roster[i] ? byId.get(s.roster[i]) : null;
        return `<button type="button" class="slot${p ? ' filled' : ''}${!p && s.tab === pos ? ' target' : ''}" data-i="${i}"
          title="${p ? 'Tap to remove ' + esc(p.name) : 'Show ' + pos + ' players'}">
          <span class="sp">${pos}</span><span class="who${p ? '' : ' empty'}">${p ? esc(p.name) : 'Empty'}</span></button>`;
      }).join('');
    }
    function renderTabs() {
      el('.ptabs').innerHTML = PTABS.map((t) => {
        let n = '';
        if (t !== 'ALL') {
          const need = SLOTS.filter((x) => x === t).length;
          const have = SLOTS.filter((x, k) => x === t && s.roster[k]).length;
          n = `<span class="n">${have}/${need}</span>`;
        }
        return `<button type="button" class="tab${s.tab === t ? ' on' : ''}" data-tab="${t}">${t}${n}</button>`;
      }).join('');
    }
    function renderList() {
      const q = s.query.trim().toLowerCase();
      const shown = players.filter((p) => (s.tab === 'ALL' || p.pos === s.tab || (s.tab === 'FLEX' && FLEX.has(p.pos))) &&
        (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)));
      if (!shown.length) { el('.list').innerHTML = '<div class="empty-list">No players match.</div>'; return; }
      el('.list').innerHTML = shown.map((p) => {
        const picked = s.roster.includes(p.id);
        const why = picked ? null : whyBlocked(p);
        return `<div class="prow${picked ? ' picked' : why ? ' blocked' : ''}">
          <span class="pos">${esc(p.pos)}</span>
          <div class="info"><div class="nm">${esc(p.name)}</div><div class="sub">${esc(p.team)}${why ? ` · <span class="why">${esc(why)}</span>` : ''}</div></div>
          <button type="button" class="act" data-id="${esc(p.id)}" ${why ? 'disabled' : ''} aria-label="${picked ? 'Remove' : 'Add'} ${esc(p.name)}">${picked ? '&minus;' : '+'}</button></div>`;
      }).join('');
    }
    function renderFoot() {
      const btn = el('.submit');
      const left = SLOTS.length - filled();
      const named = el('#fname').value.trim();
      btn.disabled = left > 0 || !named || s.busy;
      btn.textContent = s.busy ? 'Saving…' : left > 0 ? `Pick ${left} more player${left === 1 ? '' : 's'}` : !named ? 'Enter your name above to submit' : 'Submit team';
    }
    function renderAll() { renderSlots(); renderTabs(); renderList(); renderFoot(); }

    el('.slots').onclick = (e) => {
      const b = e.target.closest('.slot');
      if (!b) return;
      const i = Number(b.dataset.i);
      if (s.roster[i]) { s.roster[i] = null; save(); } else { s.tab = SLOTS[i]; el('.list').scrollTop = 0; }
      renderAll();
    };
    el('.ptabs').onclick = (e) => {
      const b = e.target.closest('.tab');
      if (!b) return;
      s.tab = b.dataset.tab; el('.list').scrollTop = 0; renderAll();
    };
    el('.list').onclick = (e) => {
      const b = e.target.closest('.act');
      if (!b || b.disabled) return;
      const id = b.dataset.id, at = s.roster.indexOf(id);
      if (at >= 0) s.roster[at] = null;
      else {
        const p = byId.get(id), i = openSlotFor(p.pos);
        if (i < 0 || teamCount(p.team) >= max) return;
        s.roster[i] = id;
      }
      save(); renderAll();
    };
    el('.clear').onclick = () => { if (!filled()) return; s.roster = SLOTS.map(() => null); save(); renderAll(); };
    el('.psearch').oninput = (e) => { s.query = e.target.value; renderList(); };
    el('#fname').oninput = () => { saveForm(); renderFoot(); };
    el('#fcontact').oninput = saveForm;

    el('.submit').onclick = async () => {
      const name = el('#fname').value.trim();
      if (filled() < SLOTS.length || !name || s.busy) return;
      const msg = el('#form-msg');
      msg.innerHTML = '';
      s.busy = true; renderFoot();
      try {
        let out;
        if (DEMO) out = { ok: true, name, picks: s.roster.slice() };
        else {
          const res = await fetch(CFG.API_URL, {
            method: 'POST',
            // text/plain keeps this a "simple" request, which Apps Script accepts cross-site.
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'submit', name, contact: el('#fcontact').value.trim(), picks: s.roster }),
          });
          out = await res.json();
        }
        if (out.ok) {
          ls.set(LS.done, { name: out.name, picks: out.picks });
          ls.del(LS.picks);
          render();
          document.getElementById('entry').scrollIntoView({ behavior: 'smooth' });
          if (!DEMO) load();
          return;
        }
        msg.innerHTML = `<div class="card notice err"><ul>${(out.errors || ['Something went wrong.']).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
      } catch (err) {
        msg.innerHTML = `<div class="card notice err">Couldn't reach the server — your picks are still here, try again in a moment.</div>`;
      }
      s.busy = false; renderFoot();
    };

    renderAll();
  }

  // ------------------------------------------------------------ go
  if (DEMO) document.querySelector('.demo-banner').hidden = false;
  load();
})();
