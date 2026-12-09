"""Draft-room style player picker for the BFPP entry form.

A roster bar on top (tap an empty slot to filter to that position, tap a filled
one to drop the player), position tabs and a search box, and a scrolling player
list with +/- buttons. Players are slotted automatically: an RB goes to the first
open RB spot, then to an open FLEX. Players who can't be added are greyed out
with the reason (position full, or already 2 from that team).

The picks are kept as component state, so they survive reruns, and the Submit
button sends them to Python as a one-time trigger. Python still re-checks
everything before saving.
"""
import re

import streamlit as st

# Slot order matches the columns in the submissions sheet.
SLOTS = ["QB", "QB", "RB", "RB", "RB", "RB", "WR", "WR", "WR", "WR",
         "TE", "TE", "FLEX", "FLEX", "K", "DST"]
FLEX_POSITIONS = {"RB", "WR", "TE"}
MAX_PER_TEAM = 2

HTML = """
<div class="bfpp">
  <div class="top">
    <div class="status"><span class="count"></span><button type="button" class="clear">Clear all</button></div>
    <div class="slots"></div>
  </div>
  <div class="filters">
    <div class="tabs"></div>
    <input class="search" type="search" placeholder="Search player or team" autocomplete="off" />
  </div>
  <div class="list"></div>
  <div class="footer">
    <button type="button" class="submit"></button>
  </div>
</div>
"""

CSS = """
.bfpp {
  --accent: var(--st-primary-color);
  --line: var(--st-border-color, rgba(128,128,128,.25));
  --muted: var(--st-gray-text-color, #888);
  font-family: var(--st-font);
  color: var(--st-text-color);
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--st-background-color);
}
button { font: inherit; color: inherit; cursor: pointer; }
button:disabled { cursor: not-allowed; }

.top { padding: 10px 10px 6px; background: var(--st-secondary-background-color); }
.status { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: .85rem; }
.count { font-weight: 600; }
.clear { background: none; border: none; color: var(--muted); font-size: .8rem; padding: 2px 4px; }
.slots { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
@media (min-width: 700px) { .slots { grid-template-columns: repeat(8, minmax(0, 1fr)); } }
.slot {
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  min-height: 48px; padding: 5px 7px; text-align: left;
  border: 1px dashed var(--line); border-radius: 8px; background: var(--st-background-color);
}
.slot .pos { font-size: .65rem; font-weight: 700; letter-spacing: .04em; color: var(--muted); }
.slot .who { font-size: .78rem; line-height: 1.15; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.slot .who.empty { color: var(--muted); }
.slot.filled { border-style: solid; border-color: var(--accent); }
.slot.filled .pos { color: var(--accent); }
.slot.target { outline: 2px solid var(--accent); outline-offset: 1px; }

.filters { position: sticky; top: 0; z-index: 1; padding: 8px 10px; background: var(--st-background-color); border-bottom: 1px solid var(--line); }
.tabs { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin-bottom: 8px; }
.tabs::-webkit-scrollbar { display: none; }
.tab {
  flex: 0 0 auto; padding: 6px 12px; border-radius: 999px; font-size: .8rem; font-weight: 600;
  border: 1px solid var(--line); background: var(--st-secondary-background-color);
}
.tab .n { font-weight: 400; color: var(--muted); margin-left: 4px; }
.tab.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.tab.on .n { color: rgba(255,255,255,.85); }
.search {
  width: 100%; box-sizing: border-box; padding: 8px 10px; font: inherit; font-size: .9rem;
  color: var(--st-text-color); background: var(--st-secondary-background-color);
  border: 1px solid var(--line); border-radius: 8px; outline: none;
}
.search:focus { border-color: var(--accent); }

.list { max-height: 55vh; overflow-y: auto; }
.row { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-bottom: 1px solid var(--line); }
.badge {
  flex: 0 0 38px; text-align: center; font-size: .68rem; font-weight: 700; padding: 3px 0;
  border-radius: 6px; background: var(--st-secondary-background-color); color: var(--muted);
}
.info { flex: 1; min-width: 0; }
.name { font-weight: 600; font-size: .92rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub { font-size: .75rem; color: var(--muted); }
.sub .why { color: var(--st-red-text-color, #c33); }
.act {
  flex: 0 0 34px; height: 34px; border-radius: 50%; font-size: 1.25rem; line-height: 1;
  border: 2px solid var(--accent); background: none; color: var(--accent);
}
.row.picked { background: var(--st-secondary-background-color); }
.row.picked .act { background: var(--accent); color: #fff; }
.row.blocked .name, .row.blocked .badge { opacity: .45; }
.row.blocked .act { border-color: var(--line); color: var(--muted); }
.empty-list { padding: 24px; text-align: center; color: var(--muted); font-size: .9rem; }

.footer { padding: 10px; border-top: 1px solid var(--line); background: var(--st-secondary-background-color); }
.submit {
  width: 100%; padding: 12px; border: none; border-radius: 10px; font-weight: 700; font-size: 1rem;
  background: var(--accent); color: #fff;
}
.submit:disabled { opacity: .45; }
"""

JS = """
const SLOTS = ["QB","QB","RB","RB","RB","RB","WR","WR","WR","WR","TE","TE","FLEX","FLEX","K","DST"];
const FLEX = new Set(["RB","WR","TE"]);
const MAX_PER_TEAM = 2;
const TABS = ["ALL","QB","RB","WR","TE","FLEX","K","DST"];
const instances = new WeakMap();

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

export default function (component) {
  const { data, parentElement, setStateValue, setTriggerValue } = component;
  const el = (sel) => parentElement.querySelector(sel);
  const root = el(".bfpp");
  if (!root) return;

  const players = data.players || [];
  const byId = new Map(players.map((p) => [p.id, p]));

  // Local UI state lives across reruns. The roster is seeded from Python once,
  // and again only when Python bumps reset_token (after a save or a clear).
  let s = instances.get(parentElement);
  if (!s || s.resetToken !== data.reset_token) {
    const seed = Array.isArray(data.roster) && data.roster.length === SLOTS.length
      ? data.roster.map((id) => (byId.has(id) ? id : null))
      : SLOTS.map(() => null);
    s = { roster: seed, tab: s?.tab ?? "ALL", query: s?.query ?? "", resetToken: data.reset_token };
    instances.set(parentElement, s);
    // Restored picks (e.g. after the picker was hidden and shown again) go back
    // to Python too, so its copy matches what's on screen.
    if (seed.some(Boolean)) setStateValue("roster", seed);
  }

  const teamCount = (team) => s.roster.filter((id) => id && byId.get(id).team === team).length;
  const openSlotFor = (pos) => {
    let i = SLOTS.findIndex((slot, k) => slot === pos && !s.roster[k]);
    if (i < 0 && FLEX.has(pos)) i = SLOTS.findIndex((slot, k) => slot === "FLEX" && !s.roster[k]);
    return i;
  };
  const whyBlocked = (p) => {
    if (openSlotFor(p.pos) < 0) return FLEX.has(p.pos) ? `${p.pos} and FLEX full` : `${p.pos} full`;
    if (teamCount(p.team) >= MAX_PER_TEAM) return `Already ${MAX_PER_TEAM} from ${p.team}`;
    return null;
  };
  const tabMatches = (p) =>
    s.tab === "ALL" || p.pos === s.tab || (s.tab === "FLEX" && FLEX.has(p.pos));
  const filled = () => s.roster.filter(Boolean).length;

  const save = () => setStateValue("roster", s.roster);

  function renderSlots() {
    el(".count").textContent = `${filled()} / ${SLOTS.length} players`;
    el(".slots").innerHTML = SLOTS.map((pos, i) => {
      const p = s.roster[i] ? byId.get(s.roster[i]) : null;
      const target = !p && s.tab === pos ? " target" : "";
      return `<button type="button" class="slot${p ? " filled" : ""}${target}" data-i="${i}"
                title="${p ? "Tap to remove " + esc(p.name) : "Show " + pos + " players"}">
                <span class="pos">${pos}</span>
                <span class="who${p ? "" : " empty"}">${p ? esc(p.name) : "Empty"}</span>
              </button>`;
    }).join("");
  }

  function renderTabs() {
    el(".tabs").innerHTML = TABS.map((t) => {
      let n = "";
      if (t !== "ALL") {
        const need = SLOTS.filter((x) => x === t).length;
        const have = SLOTS.filter((x, k) => x === t && s.roster[k]).length;
        n = `<span class="n">${have}/${need}</span>`;
      }
      return `<button type="button" class="tab${s.tab === t ? " on" : ""}" data-tab="${t}">${t}${n}</button>`;
    }).join("");
  }

  function renderList() {
    const q = s.query.trim().toLowerCase();
    const shown = players.filter((p) =>
      tabMatches(p) && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)));
    if (!shown.length) {
      el(".list").innerHTML = `<div class="empty-list">No players match.</div>`;
      return;
    }
    el(".list").innerHTML = shown.map((p) => {
      const picked = s.roster.includes(p.id);
      const why = picked ? null : whyBlocked(p);
      const cls = picked ? " picked" : why ? " blocked" : "";
      const sub = why ? `${esc(p.team)} · <span class="why">${esc(why)}</span>` : esc(p.team);
      return `<div class="row${cls}">
                <span class="badge">${esc(p.pos)}</span>
                <div class="info"><div class="name">${esc(p.name)}</div><div class="sub">${sub}</div></div>
                <button type="button" class="act" data-id="${esc(p.id)}" ${why ? "disabled" : ""}
                  aria-label="${picked ? "Remove" : "Add"} ${esc(p.name)}">${picked ? "&minus;" : "+"}</button>
              </div>`;
    }).join("");
  }

  function renderFooter() {
    const btn = el(".submit");
    const left = SLOTS.length - filled();
    btn.disabled = left > 0 || !data.can_submit || !!data.busy;
    btn.textContent = left > 0 ? `Pick ${left} more player${left === 1 ? "" : "s"}`
      : !data.can_submit ? (data.blocked_label || "Enter your name above to submit")
      : "Submit team";
  }

  function renderAll() { renderSlots(); renderTabs(); renderList(); renderFooter(); }

  // Handlers are assigned (not added), so re-running this function never stacks them.
  el(".slots").onclick = (e) => {
    const b = e.target.closest(".slot");
    if (!b) return;
    const i = Number(b.dataset.i);
    if (s.roster[i]) { s.roster[i] = null; save(); }
    else { s.tab = SLOTS[i]; el(".list").scrollTop = 0; }
    renderAll();
  };
  el(".tabs").onclick = (e) => {
    const b = e.target.closest(".tab");
    if (!b) return;
    s.tab = b.dataset.tab;
    el(".list").scrollTop = 0;
    renderAll();
  };
  el(".list").onclick = (e) => {
    const b = e.target.closest(".act");
    if (!b || b.disabled) return;
    const id = b.dataset.id;
    const at = s.roster.indexOf(id);
    if (at >= 0) s.roster[at] = null;
    else {
      const p = byId.get(id);
      const i = openSlotFor(p.pos);
      if (i < 0 || teamCount(p.team) >= MAX_PER_TEAM) return;
      s.roster[i] = id;
    }
    save();
    renderAll();
  };
  el(".clear").onclick = () => {
    if (!filled()) return;
    s.roster = SLOTS.map(() => null);
    save();
    renderAll();
  };
  const search = el(".search");
  if (search.value !== s.query) search.value = s.query;
  search.oninput = (e) => { s.query = e.target.value; renderList(); };
  el(".submit").onclick = () => {
    if (filled() === SLOTS.length && data.can_submit) setTriggerValue("submit", s.roster.slice());
  };

  renderAll();
}
"""

_PICKER = st.components.v2.component("bfpp_player_picker", html=HTML, css=CSS, js=JS)


def display_name(player_team: str, team: str) -> str:
    """The sheet's Player_Team label with a trailing team tag removed, so the
    list doesn't show the team twice (e.g. 'Matthew Stafford - LAR')."""
    if team:
        cleaned = re.sub(rf"\s*[-–(,|]?\s*{re.escape(team)}\)?\s*$", "", player_team)
        if cleaned:
            return cleaned
    return player_team


def player_picker(df, *, key: str, can_submit: bool, blocked_label: str = "",
                  reset_token: int = 0, initial_roster=None):
    """Mount the picker. `df` needs Player_Team, Position and Team columns.

    Returns the component result: `.roster` is the current 16-slot list (ids are
    the Player_Team strings, None for empty), and `.submit` is the submitted
    list on the run right after the Submit button is pressed, else None.
    """
    players = [
        {"id": str(r.Player_Team), "pos": str(r.Position), "team": str(r.Team),
         "name": display_name(str(r.Player_Team), str(r.Team))}
        for r in df.itertuples(index=False)
        if str(r.Position) in set(SLOTS)
    ]
    roster = (st.session_state.get(key, {}).get("roster") or initial_roster
              or [None] * len(SLOTS))
    return _PICKER(
        key=key,
        data={"players": players, "roster": roster, "can_submit": can_submit,
              "blocked_label": blocked_label, "reset_token": reset_token},
        default={"roster": [None] * len(SLOTS)},
        on_roster_change=lambda: None,
        on_submit_change=lambda: None,
    )
