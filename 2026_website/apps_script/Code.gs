/**
 * 2026 BFPP — Google Apps Script backend.
 *
 * Paste this into Extensions → Apps Script on the "2026 BFPP" Google Sheet.
 * It does three jobs:
 *   1. doGet  — serves the website one JSON feed: player pool, scores, games,
 *               and (only after the deadline) everyone's entries. Never emails/phones.
 *   2. doPost — receives a submitted team, re-checks it, appends it to Entries.
 *   3. refreshScores — on a timer, pulls ESPN box scores, scores every player
 *               with the BFPP rules, and writes them to the Scores tab.
 *
 * Tabs (created by BFPP → Set up sheets):
 *   Player Pool  — you fill: Player_Team | Position | Team   (script adds ESPN_Team, ESPN_ID, Match_Note)
 *   Entries      — written by the site. Delete a row's Name to void an entry.
 *   Scores       — written by the script every refresh. Don't edit; use Adjustments.
 *   Games        — written by the script.
 *   Adjustments  — you fill to fix a score: Player_Team | Round (WC/DIV/CONF/SB) | Points | Note
 */

// ---------------------------------------------------------------- settings
const CONFIG = {
  SEASON_LABEL: '2026',
  ESPN_SEASON: 2026,            // ESPN season year (the 2026 season's playoffs are in Jan/Feb 2027)
  // Kickoff of the first Wild Card game. Entries close, and become visible to everyone, at this moment.
  // CONFIRM once the NFL releases the Wild Card schedule.
  DEADLINE: '2027-01-16T16:30:00-05:00',
  ENTRY_FEE: 20,
  PAYOUT_PLACES: 3,             // how many places get highlighted "in the money" on the leaderboard
  MAX_PER_TEAM: 2,
  REFRESH_MINUTES: 5,           // auto-refresh interval: 1, 5, 10, 15 or 30
  RESCORE_HOURS: 18,            // keep re-scoring a finished game this long after kickoff (ESPN stat corrections)
  CACHE_SECONDS: 60,
};

const SHEETS = { POOL: 'Player Pool', ENTRIES: 'Entries', SCORES: 'Scores', GAMES: 'Games', ADJ: 'Adjustments' };
const SLOTS = ['QB', 'QB', 'RB', 'RB', 'RB', 'RB', 'WR', 'WR', 'WR', 'WR', 'TE', 'TE', 'FLEX', 'FLEX', 'K', 'DST'];
const SLOT_HEADERS = ['QB1', 'QB2', 'RB1', 'RB2', 'RB3', 'RB4', 'WR1', 'WR2', 'WR3', 'WR4', 'TE1', 'TE2', 'FLEX1', 'FLEX2', 'K', 'DST'];
const FLEX = ['RB', 'WR', 'TE'];
const ROUNDS = [
  { key: 'WC', label: 'Wild Card' },
  { key: 'DIV', label: 'Divisional' },
  { key: 'CONF', label: 'Conference' },
  { key: 'SB', label: 'Super Bowl' },
];
const HEADERS = {
  POOL: ['Player_Team', 'Position', 'Team', 'ESPN_Team', 'ESPN_ID', 'Match_Note'],
  ENTRIES: ['Name', 'Contact'].concat(SLOT_HEADERS, ['All Players', 'Timestamp']),
  SCORES: ['Round', 'Game_ID', 'ESPN_ID', 'Player', 'Team', 'Points', 'Breakdown'],
  GAMES: ['Round', 'Week', 'Game_ID', 'Kickoff', 'State', 'Detail', 'Away', 'Away_Score', 'Home', 'Home_Score', 'Winner'],
  ADJ: ['Player_Team', 'Round', 'Points', 'Note'],
};
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

// Scoring rules — no decimals: yardage points are whole points (129 yds → 12).
const RULES = {
  passYdsPer: 30, rushYdsPer: 10, recYdsPer: 10,
  td: 6, twoPt: 2, int: -2, fumbleLost: -2, rec: 1, bonus100: 3,
  fg: 3, xp: 1,
  takeaway: 2, dstTd: 6,
};
function pointsAllowedScore(pa) {
  if (pa <= 0) return 12;
  if (pa <= 10) return 8;
  if (pa <= 20) return 5;
  if (pa <= 30) return 0;
  return -5;
}

// ---------------------------------------------------------------- NFL teams
// ESPN abbreviation → names people might type in the Team column.
const NFL_TEAMS = {
  ARI: ['Arizona', 'Cardinals', 'ARZ'], ATL: ['Atlanta', 'Falcons'], BAL: ['Baltimore', 'Ravens', 'BLT'],
  BUF: ['Buffalo', 'Bills'], CAR: ['Carolina', 'Panthers'], CHI: ['Chicago', 'Bears'],
  CIN: ['Cincinnati', 'Bengals'], CLE: ['Cleveland', 'Browns', 'CLV'], DAL: ['Dallas', 'Cowboys'],
  DEN: ['Denver', 'Broncos'], DET: ['Detroit', 'Lions'], GB: ['Green Bay', 'Packers', 'GNB'],
  HOU: ['Houston', 'Texans', 'HST'], IND: ['Indianapolis', 'Colts'], JAX: ['Jacksonville', 'Jaguars', 'JAC'],
  KC: ['Kansas City', 'Chiefs', 'KAN'], LV: ['Las Vegas', 'Raiders', 'LVR', 'OAK'],
  LAC: ['LA Chargers', 'Los Angeles Chargers', 'Chargers', 'SD'], LAR: ['LA Rams', 'Los Angeles Rams', 'Rams', 'LA', 'STL'],
  MIA: ['Miami', 'Dolphins'], MIN: ['Minnesota', 'Vikings'], NE: ['New England', 'Patriots', 'NWE'],
  NO: ['New Orleans', 'Saints', 'NOR'], NYG: ['New York Giants', 'NY Giants', 'Giants'],
  NYJ: ['New York Jets', 'NY Jets', 'Jets'], PHI: ['Philadelphia', 'Eagles'], PIT: ['Pittsburgh', 'Steelers'],
  SF: ['San Francisco', '49ers', 'Niners', 'SFO'], SEA: ['Seattle', 'Seahawks'], TB: ['Tampa Bay', 'Buccaneers', 'Bucs', 'TAM'],
  TEN: ['Tennessee', 'Titans'], WSH: ['Washington', 'Commanders', 'WAS'],
};
const TEAM_LOOKUP = (function () {
  const m = {};
  Object.keys(NFL_TEAMS).forEach(function (abbr) {
    m[abbr.toLowerCase()] = abbr;
    NFL_TEAMS[abbr].forEach(function (n) { m[n.toLowerCase()] = abbr; });
    // "Philadelphia Eagles" style full names
    if (NFL_TEAMS[abbr].length >= 2) m[(NFL_TEAMS[abbr][0] + ' ' + NFL_TEAMS[abbr][1]).toLowerCase()] = abbr;
  });
  return m;
})();
function teamAbbr(team) {
  const t = String(team || '').trim().toLowerCase();
  return TEAM_LOOKUP[t] || String(team || '').trim().toUpperCase();
}

// ---------------------------------------------------------------- small helpers (pure)
function num(v) { const n = parseFloat(v); return isFinite(n) ? n : 0; }
function made(v) { return num(String(v || '0').split('/')[0]); }       // "2/3" → 2
function normName(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.'’`]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** The sheet's Player_Team label without a trailing team tag ("Matthew Stafford - LAR" → "Matthew Stafford"). */
function displayName(playerTeam, team) {
  playerTeam = String(playerTeam || '');
  if (team) {
    const cleaned = playerTeam.replace(new RegExp('\\s*[-–(,|]?\\s*' + escapeRe(team) + '\\)?\\s*$'), '');
    if (cleaned) return cleaned;
  }
  return playerTeam;
}
/** Keep text typed by visitors from being read as a spreadsheet formula. */
function safeCell(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function roundFromLabel(label) {
  const l = String(label || '').toLowerCase();
  if (l.indexOf('pro bowl') >= 0) return null;
  if (l.indexOf('wild') >= 0) return 'WC';
  if (l.indexOf('divisional') >= 0) return 'DIV';
  if (l.indexOf('conference') >= 0) return 'CONF';
  if (l.indexOf('super') >= 0) return 'SB';
  return null;
}

// ---------------------------------------------------------------- ESPN parsing (pure)
/** Postseason weeks and their BFPP round, read from the calendar in any scoreboard response. */
function postseasonWeeks(scoreboard) {
  const cal = (((scoreboard.leagues || [])[0] || {}).calendar) || [];
  const post = cal.filter(function (c) { return String(c.value) === '3' || c.label === 'Postseason'; })[0];
  const weeks = [];
  ((post && post.entries) || []).forEach(function (e) {
    const round = roundFromLabel(e.label);
    if (round) weeks.push({ week: Number(e.value), round: round });
  });
  if (!weeks.length) [['WC', 1], ['DIV', 2], ['CONF', 3], ['SB', 5]].forEach(function (x) { weeks.push({ week: x[1], round: x[0] }); });
  return weeks;
}

function parseEvent(ev, round, week) {
  const comp = ev.competitions[0];
  const side = function (ha) { return comp.competitors.filter(function (c) { return c.homeAway === ha; })[0]; };
  const home = side('home'), away = side('away');
  const state = ev.status.type.state; // pre | in | post
  let winner = '';
  if (state === 'post') {
    if (home.winner) winner = home.team.abbreviation;
    else if (away.winner) winner = away.team.abbreviation;
    else winner = num(home.score) > num(away.score) ? home.team.abbreviation : away.team.abbreviation;
  }
  return {
    round: round, week: week, id: String(ev.id), kickoff: ev.date, state: state,
    detail: ev.status.type.shortDetail || ev.status.type.description || '',
    away: away.team.abbreviation, awayScore: num(away.score),
    home: home.team.abbreviation, homeScore: num(home.score), winner: winner,
  };
}

const TWO_PT = /\(([^()]+?)\s+(?:pass to\s+([^()]+?)\s+for|run for|rush for)\s+two-point conversion\)/i;

/**
 * Score one game from an ESPN summary. Returns rows for every player with a
 * counted stat, plus one D/ST row per team: {espnId, name, team, points, breakdown}.
 */
function scoreGame(summary) {
  const box = summary.boxscore || {};
  const players = {};   // espn id → {id, name, team, s:{}}
  const byName = {};    // normName → id (any athlete in the box score)
  const COUNTED = { passing: 1, rushing: 1, receiving: 1, fumbles: 1, kicking: 1 };

  (box.players || []).forEach(function (t) {
    const team = t.team.abbreviation;
    (t.statistics || []).forEach(function (cat) {
      const L = cat.labels || [];
      (cat.athletes || []).forEach(function (a) {
        const id = String(a.athlete.id);
        byName[normName(a.athlete.displayName)] = id;
        if (!COUNTED[cat.name]) return;
        const p = players[id] || (players[id] = { id: id, name: a.athlete.displayName, team: team, s: {} });
        const v = function (label) { return a.stats[L.indexOf(label)]; };
        const add = function (k, n) { p.s[k] = (p.s[k] || 0) + n; };
        if (cat.name === 'passing') { add('passYds', num(v('YDS'))); add('passTd', num(v('TD'))); add('int', num(v('INT'))); }
        if (cat.name === 'rushing') { add('rushYds', num(v('YDS'))); add('rushTd', num(v('TD'))); }
        if (cat.name === 'receiving') { add('rec', num(v('REC'))); add('recYds', num(v('YDS'))); add('recTd', num(v('TD'))); }
        if (cat.name === 'fumbles') { add('fumLost', num(v('LOST'))); }
        if (cat.name === 'kicking') { add('fg', made(v('FG'))); add('xp', made(v('XP'))); }
      });
    });
  });

  // Two-point conversions only appear in scoring-play text.
  (summary.scoringPlays || []).forEach(function (sp) {
    const m = TWO_PT.exec(sp.text || '');
    if (!m) return;
    const credit = function (name, key) {
      const id = byName[normName(name)];
      if (!id) return;
      const team = sp.team && sp.team.abbreviation;
      const p = players[id] || (players[id] = { id: id, name: name.trim(), team: team, s: {} });
      p.s[key] = (p.s[key] || 0) + 1;
    };
    if (m[2]) { credit(m[1], 'twoPtPass'); credit(m[2], 'twoPtRec'); }
    else credit(m[1], 'twoPtRush');
  });

  const rows = Object.keys(players).map(function (id) {
    const p = players[id];
    const r = playerPoints(p.s);
    return { espnId: id, name: p.name, team: p.team, points: r.points, breakdown: r.breakdown };
  });

  // D/ST
  const teamStats = {};
  (box.teams || []).forEach(function (t) {
    const st = {};
    (t.statistics || []).forEach(function (s) { st[s.name] = s.displayValue; });
    teamStats[t.team.abbreviation] = { name: t.team.displayName || t.team.abbreviation, st: st };
  });
  const comp = (((summary.header || {}).competitions) || [])[0];
  const competitors = (comp && comp.competitors) || [];
  competitors.forEach(function (c) {
    const abbr = c.team.abbreviation;
    const opp = competitors.filter(function (o) { return o !== c; })[0];
    if (!opp) return;
    const mine = teamStats[abbr] || { st: {} };
    const theirs = teamStats[opp.team.abbreviation] || { st: {} };
    const r = dstPoints({
      pointsAllowed: num(opp.score),
      takeaways: num(theirs.st.turnovers),
      tds: num(mine.st.defensiveTouchdowns),
    });
    rows.push({ espnId: 'DST:' + abbr, name: (mine.name || abbr) + ' D/ST', team: abbr, points: r.points, breakdown: r.breakdown });
  });
  return rows;
}

function playerPoints(s) {
  const parts = [];
  let total = 0;
  const add = function (pts, label) { if (!pts) return; total += pts; parts.push(label + ' ' + (pts > 0 ? '+' : '') + pts); };
  const g = function (k) { return s[k] || 0; };
  if (g('passYds')) add(Math.trunc(g('passYds') / RULES.passYdsPer), g('passYds') + ' pass yds');
  if (g('passTd')) add(g('passTd') * RULES.td, g('passTd') + ' pass TD');
  if (g('int')) add(g('int') * RULES.int, g('int') + ' INT');
  if (g('rushYds')) add(Math.trunc(g('rushYds') / RULES.rushYdsPer), g('rushYds') + ' rush yds');
  if (g('rushYds') >= 100) add(RULES.bonus100, '100+ rush yds');
  if (g('rushTd')) add(g('rushTd') * RULES.td, g('rushTd') + ' rush TD');
  if (g('rec')) add(g('rec') * RULES.rec, g('rec') + ' rec');
  if (g('recYds')) add(Math.trunc(g('recYds') / RULES.recYdsPer), g('recYds') + ' rec yds');
  if (g('recYds') >= 100) add(RULES.bonus100, '100+ rec yds');
  if (g('recTd')) add(g('recTd') * RULES.td, g('recTd') + ' rec TD');
  const two = g('twoPtPass') + g('twoPtRush') + g('twoPtRec');
  if (two) add(two * RULES.twoPt, two + ' 2-pt conv');
  if (g('fumLost')) add(g('fumLost') * RULES.fumbleLost, g('fumLost') + ' fumble lost');
  if (g('fg')) add(g('fg') * RULES.fg, g('fg') + ' FG');
  if (g('xp')) add(g('xp') * RULES.xp, g('xp') + ' XP');
  return { points: total, breakdown: parts.join(' · ') };
}

function dstPoints(d) {
  const parts = [];
  let total = 0;
  const pa = pointsAllowedScore(d.pointsAllowed);
  total += pa;
  parts.push(d.pointsAllowed + ' pts allowed ' + (pa > 0 ? '+' : '') + pa);
  if (d.takeaways) { total += d.takeaways * RULES.takeaway; parts.push(d.takeaways + ' takeaway' + (d.takeaways > 1 ? 's' : '') + ' +' + d.takeaways * RULES.takeaway); }
  if (d.tds) { total += d.tds * RULES.dstTd; parts.push(d.tds + ' D/ST TD +' + d.tds * RULES.dstTd); }
  return { points: total, breakdown: parts.join(' · ') };
}

// ---------------------------------------------------------------- roster check (pure)
/** poolPlayers: [{id, pos, team}]. Returns a list of error strings (empty = OK). */
function checkRoster(picks, poolPlayers) {
  if (!Array.isArray(picks) || picks.length !== SLOTS.length || !picks.every(Boolean)) {
    return ['Fill every roster spot before submitting.'];
  }
  const info = {};
  poolPlayers.forEach(function (p) { info[p.id] = p; });
  const unknown = picks.filter(function (p) { return !info[p]; });
  if (unknown.length) return ['Unknown player(s): ' + unknown.join(', ') + '. Refresh the page and try again.'];

  const errors = [];
  const seen = {};
  picks.forEach(function (p) { seen[p] = (seen[p] || 0) + 1; });
  const dupes = Object.keys(seen).filter(function (p) { return seen[p] > 1; });
  if (dupes.length) errors.push('Picked more than once: ' + dupes.join(', '));

  picks.forEach(function (player, i) {
    const slot = SLOTS[i], pos = info[player].pos;
    if (!(pos === slot || (slot === 'FLEX' && FLEX.indexOf(pos) >= 0))) errors.push(player + ' (' + pos + ") can't fill a " + slot + ' spot.');
  });

  const byTeam = {};
  picks.forEach(function (p) { const t = info[p].team; (byTeam[t] = byTeam[t] || []).push(p); });
  Object.keys(byTeam).forEach(function (t) {
    if (byTeam[t].length > CONFIG.MAX_PER_TEAM) errors.push('Too many players from ' + t + ': ' + byTeam[t].join(', '));
  });
  return errors;
}

// ---------------------------------------------------------------- feed (pure)
/** Pool rows (sheet objects) → [{id, name, pos, team, espnTeam, espnId}] */
function poolPlayers(poolRows) {
  return poolRows
    .filter(function (r) { return r.Player_Team && SLOTS.indexOf(String(r.Position).trim().toUpperCase()) >= 0; })
    .map(function (r) {
      const team = String(r.Team).trim();
      const pos = String(r.Position).trim().toUpperCase();
      const espnTeam = String(r.ESPN_Team || '').trim() || teamAbbr(team);
      return {
        id: String(r.Player_Team).trim(), name: displayName(String(r.Player_Team).trim(), team),
        pos: pos, team: team, espnTeam: espnTeam,
        espnId: String(r.ESPN_ID || '').trim() || (pos === 'DST' ? 'DST:' + espnTeam : ''),
      };
    });
}

function buildFeed(input) {
  const now = input.now;
  const deadline = Date.parse(CONFIG.DEADLINE);
  const locked = now >= deadline;
  const roundKeys = ROUNDS.map(function (r) { return r.key; });
  const zero = function () { const o = {}; roundKeys.forEach(function (k) { o[k] = 0; }); return o; };

  const pool = poolPlayers(input.pool);

  // Scores keyed by ESPN id, plus a name+team index for pool rows without an ESPN_ID yet.
  const byId = {}, byNameTeam = {};
  input.scores.forEach(function (r) {
    const id = String(r.ESPN_ID);
    const e = byId[id] || (byId[id] = { pts: zero(), parts: {} });
    if (roundKeys.indexOf(r.Round) < 0) return;
    e.pts[r.Round] += num(r.Points);
    if (r.Breakdown) e.parts[r.Round] = (e.parts[r.Round] ? e.parts[r.Round] + ' · ' : '') + r.Breakdown;
    byNameTeam[normName(r.Player) + '|' + r.Team] = id;
  });

  const adj = {};
  input.adjustments.forEach(function (r) {
    const id = String(r.Player_Team || '').trim(), round = String(r.Round || '').trim().toUpperCase();
    if (!id || roundKeys.indexOf(round) < 0) return;
    const a = adj[id] || (adj[id] = { pts: zero(), parts: {} });
    a.pts[round] += num(r.Points);
    a.parts[round] = (a.parts[round] ? a.parts[round] + ' · ' : '') + 'adjustment ' + (num(r.Points) >= 0 ? '+' : '') + num(r.Points) + (r.Note ? ' (' + r.Note + ')' : '');
  });

  const games = input.games.map(function (g) {
    return {
      round: g.Round, id: String(g.Game_ID), kickoff: g.Kickoff instanceof Date ? g.Kickoff.toISOString() : String(g.Kickoff),
      state: g.State, detail: g.Detail, away: g.Away, awayScore: num(g.Away_Score), home: g.Home, homeScore: num(g.Home_Score), winner: g.Winner || '',
    };
  }).sort(function (a, b) { return Date.parse(a.kickoff) - Date.parse(b.kickoff); });

  const out = {}, live = {};
  games.forEach(function (g) {
    if (g.state === 'post' && g.winner) out[g.winner === g.home ? g.away : g.home] = true;
    if (g.state === 'in') { live[g.home] = true; live[g.away] = true; }
  });

  const players = pool.map(function (p) {
    const espnId = p.espnId || byNameTeam[normName(p.name) + '|' + p.espnTeam] || '';
    const s = byId[espnId] || { pts: zero(), parts: {} };
    const a = adj[p.id] || { pts: zero(), parts: {} };
    const pts = {}, parts = {};
    roundKeys.forEach(function (k) {
      pts[k] = s.pts[k] + a.pts[k];
      const txt = [s.parts[k], a.parts[k]].filter(Boolean).join(' · ');
      if (txt) parts[k] = txt;
    });
    return {
      id: p.id, name: p.name, pos: p.pos, team: p.team, espnTeam: p.espnTeam,
      status: out[p.espnTeam] ? 'out' : live[p.espnTeam] ? 'live' : 'alive',
      pts: pts, parts: parts,
    };
  });

  const entryRows = input.entries.filter(function (r) { return String(r.Name || '').trim(); });
  const entries = !locked ? [] : entryRows.map(function (r) {
    return { id: r._row, name: String(r.Name).trim(), picks: SLOT_HEADERS.map(function (h) { return String(r[h] || ''); }) };
  });

  return {
    season: CONFIG.SEASON_LABEL, deadline: new Date(deadline).toISOString(), locked: locked,
    now: new Date(now).toISOString(), updatedAt: input.updatedAt || null,
    entryFee: CONFIG.ENTRY_FEE, payoutPlaces: CONFIG.PAYOUT_PLACES, maxPerTeam: CONFIG.MAX_PER_TEAM,
    rounds: ROUNDS, slots: SLOTS,
    entryCount: entryRows.length,
    players: players, games: games, entries: entries,
  };
}

// ================================================================ Apps Script I/O below
function ss() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet(name, headers) {
  let sh = ss().getSheetByName(name);
  if (!sh) {
    sh = ss().insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Rows as objects keyed by header; each gets _row (sheet row number). */
function readTable(name, headers) {
  const sh = sheet(name, headers);
  const values = sh.getDataRange().getValues();
  if (values.length < 1) return [];
  const head = values[0].map(String);
  return values.slice(1).map(function (row, i) {
    const o = { _row: i + 2 };
    head.forEach(function (h, j) { if (h) o[h] = row[j]; });
    return o;
  });
}

function writeTable(name, headers, rows) {
  const sh = sheet(name, headers);
  sh.clearContents();
  const values = [headers].concat(rows.map(function (r) { return headers.map(function (h) { return r[h] == null ? '' : r[h]; }); }));
  sh.getRange(1, 1, values.length, headers.length).setValues(values);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
}

function fetchJson(url) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
  if (res.getResponseCode() !== 200) throw new Error('ESPN ' + res.getResponseCode() + ' for ' + url);
  return JSON.parse(res.getContentText());
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clearFeedCache() { CacheService.getScriptCache().remove('feed'); }

// ---------------------------------------------------------------- web endpoints
function doGet() {
  const cache = CacheService.getScriptCache();
  let body = cache.get('feed');
  if (!body) {
    body = JSON.stringify(buildFeed({
      now: Date.now(),
      pool: readTable(SHEETS.POOL, HEADERS.POOL),
      entries: readTable(SHEETS.ENTRIES, HEADERS.ENTRIES),
      scores: readTable(SHEETS.SCORES, HEADERS.SCORES),
      adjustments: readTable(SHEETS.ADJ, HEADERS.ADJ),
      games: readTable(SHEETS.GAMES, HEADERS.GAMES),
      updatedAt: PropertiesService.getScriptProperties().getProperty('updatedAt'),
    }));
    if (body.length < 95000) cache.put('feed', body, CONFIG.CACHE_SECONDS);
  }
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return jsonOut({ ok: false, errors: ['Bad request.'] }); }
  if (req.action !== 'submit') return jsonOut({ ok: false, errors: ['Unknown action.'] });
  if (Date.now() >= Date.parse(CONFIG.DEADLINE)) return jsonOut({ ok: false, errors: ['Entries are closed — the first Wild Card game has kicked off.'] });

  const name = String(req.name || '').trim().slice(0, 80);
  const contact = String(req.contact || '').trim().slice(0, 120);
  if (!name) return jsonOut({ ok: false, errors: ['Enter your name.'] });

  const picks = Array.isArray(req.picks) ? req.picks.map(function (p) { return p == null ? '' : String(p); }) : [];
  const errors = checkRoster(picks, poolPlayers(readTable(SHEETS.POOL, HEADERS.POOL)));
  if (errors.length) return jsonOut({ ok: false, errors: errors });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ts = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    sheet(SHEETS.ENTRIES, HEADERS.ENTRIES).appendRow([safeCell(name), safeCell(contact)].concat(picks.map(safeCell), [safeCell(picks.join(', ')), ts]));
  } finally {
    lock.releaseLock();
  }
  clearFeedCache();
  return jsonOut({ ok: true, name: name, picks: picks });
}

// ---------------------------------------------------------------- scores
function refreshScores() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const now = Date.now();
    const sbUrl = function (week) { return ESPN + '/scoreboard?dates=' + CONFIG.ESPN_SEASON + '&seasontype=3&week=' + week; };
    const fetched = {};
    fetched[1] = fetchJson(sbUrl(1));
    const games = [];
    postseasonWeeks(fetched[1]).forEach(function (w) {
      const sb = fetched[w.week] || (fetched[w.week] = fetchJson(sbUrl(w.week)));
      (sb.events || []).forEach(function (ev) { games.push(parseEvent(ev, w.round, w.week)); });
    });

    const old = readTable(SHEETS.SCORES, HEADERS.SCORES);
    const haveRows = {};
    old.forEach(function (r) { haveRows[String(r.Game_ID)] = true; });
    const toScore = games.filter(function (g) {
      if (g.state === 'in') return true;
      if (g.state !== 'post') return false;
      return !haveRows[g.id] || now - Date.parse(g.kickoff) < CONFIG.RESCORE_HOURS * 3600e3;
    });

    const fresh = [];
    toScore.forEach(function (g) {
      scoreGame(fetchJson(ESPN + '/summary?event=' + g.id)).forEach(function (r) {
        fresh.push({ Round: g.round, Game_ID: g.id, ESPN_ID: r.espnId, Player: r.name, Team: r.team, Points: r.points, Breakdown: r.breakdown });
      });
    });
    const rescored = {};
    toScore.forEach(function (g) { rescored[g.id] = true; });
    const rows = old.filter(function (r) { return !rescored[String(r.Game_ID)]; }).concat(fresh);

    writeTable(SHEETS.SCORES, HEADERS.SCORES, rows);
    writeTable(SHEETS.GAMES, HEADERS.GAMES, games.map(function (g) {
      return { Round: g.round, Week: g.week, Game_ID: g.id, Kickoff: g.kickoff, State: g.state, Detail: g.detail,
        Away: g.away, Away_Score: g.awayScore, Home: g.home, Home_Score: g.homeScore, Winner: g.winner };
    }));
    PropertiesService.getScriptProperties().setProperty('updatedAt', new Date().toISOString());
    clearFeedCache();
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- setup + menu
function onOpen() {
  SpreadsheetApp.getUi().createMenu('BFPP')
    .addItem('Set up sheets', 'setupSheets')
    .addItem('Match players to ESPN', 'matchPlayers')
    .addItem('Refresh scores now', 'refreshScores')
    .addSeparator()
    .addItem('Start auto-refresh', 'startAutoRefresh')
    .addItem('Stop auto-refresh', 'stopAutoRefresh')
    .addToUi();
}

/** Any edit (e.g. an Adjustment or a voided entry) shows up on the site right away. */
function onEdit() { clearFeedCache(); }

function setupSheets() {
  sheet(SHEETS.POOL, HEADERS.POOL);
  sheet(SHEETS.ENTRIES, HEADERS.ENTRIES);
  sheet(SHEETS.SCORES, HEADERS.SCORES);
  sheet(SHEETS.GAMES, HEADERS.GAMES);
  sheet(SHEETS.ADJ, HEADERS.ADJ);
  // Make sure the pool has the ESPN columns.
  const sh = sheet(SHEETS.POOL, HEADERS.POOL);
  const head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
  HEADERS.POOL.forEach(function (h) {
    if (head.indexOf(h) < 0) { head.push(h); sh.getRange(1, head.length).setValue(h).setFontWeight('bold'); }
  });
}

/** Fill ESPN_Team and ESPN_ID for each pool player from ESPN team rosters. Rows with an ESPN_ID are left alone. */
function matchPlayers() {
  setupSheets();
  const sh = ss().getSheetByName(SHEETS.POOL);
  const values = sh.getDataRange().getValues();
  const head = values[0].map(String);
  const col = function (h) { return head.indexOf(h); };

  const rosters = {};
  const roster = function (abbr) {
    if (rosters[abbr] !== undefined) return rosters[abbr];
    try {
      const d = fetchJson(ESPN + '/teams/' + abbr.toLowerCase() + '/roster');
      const idx = {};
      (d.athletes || []).forEach(function (g) { (g.items || []).forEach(function (a) { idx[normName(a.displayName)] = String(a.id); }); });
      rosters[abbr] = idx;
    } catch (err) { rosters[abbr] = null; }
    return rosters[abbr];
  };

  let unmatched = 0;
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const pt = String(row[col('Player_Team')] || '').trim();
    if (!pt) continue;
    const pos = String(row[col('Position')]).trim().toUpperCase();
    const team = String(row[col('Team')]).trim();
    const abbr = String(row[col('ESPN_Team')] || '').trim() || teamAbbr(team);
    row[col('ESPN_Team')] = abbr;
    if (!NFL_TEAMS[abbr]) { row[col('Match_Note')] = 'Unknown team "' + team + '" — put the ESPN abbreviation in ESPN_Team'; unmatched++; continue; }
    if (pos === 'DST') { row[col('ESPN_ID')] = 'DST:' + abbr; row[col('Match_Note')] = ''; continue; }
    if (String(row[col('ESPN_ID')] || '').trim()) continue;

    const key = normName(displayName(pt, team));
    const r = roster(abbr);
    if (r && r[key]) { row[col('ESPN_ID')] = r[key]; row[col('Match_Note')] = ''; continue; }
    let found = '';
    Object.keys(NFL_TEAMS).some(function (t) { const rr = roster(t); if (rr && rr[key]) { found = t; row[col('ESPN_ID')] = rr[key]; return true; } return false; });
    row[col('Match_Note')] = found ? 'Found on ' + found + ', not ' + abbr + ' — check Team' : 'NO MATCH — paste the ESPN player id into ESPN_ID';
    unmatched++;
  }
  sh.getRange(1, 1, values.length, head.length).setValues(values);
  clearFeedCache();
  SpreadsheetApp.getUi().alert(unmatched ? unmatched + ' player(s) need a look — see the Match_Note column.' : 'All players matched to ESPN.');
}

function startAutoRefresh() {
  stopAutoRefresh();
  ScriptApp.newTrigger('refreshScores').timeBased().everyMinutes(CONFIG.REFRESH_MINUTES).create();
  SpreadsheetApp.getUi().alert('Scores will refresh every ' + CONFIG.REFRESH_MINUTES + ' minutes.');
}

function stopAutoRefresh() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'refreshScores') ScriptApp.deleteTrigger(t);
  });
}
