# 2026 BFPP website

Replaces the Streamlit app. A plain static site (entry form + leaderboard, entry pages, player scores,
most-picked) backed by a Google Apps Script attached to one Google Sheet. No server to run, nothing to pay for.

```
2026_website/
  apps_script/Code.gs   ← paste into the Google Sheet's Apps Script editor
  site/                 ← the website (host these files anywhere)
    config.js           ← put the Apps Script URL here
    index.html          ← rules text lives here; edit freely
    app.js, styles.css
    demo/               ← sample data (last season's real stats, made-up entries); safe to delete once live
```

## Preview it now

```
python3 -m http.server 8000 -d 2026_website/site
```

- http://localhost:8000/?demo — a finished tournament (leaderboard, entries, players, most picked)
- http://localhost:8000/?demo=open — before the deadline (entry form; submitting in demo saves nothing)

## One-time setup

1. **Make the sheet.** Create a Google Sheet called `2026 BFPP`. Add a tab named `Player Pool` with columns
   `Player_Team | Position | Team` (same as last year's pool). Position is one of `QB RB WR TE K DST`.
   Team can be an abbreviation (`LAR`) or a name (`Rams`).
2. **Add the script.** In the sheet: Extensions → Apps Script. Replace everything with `apps_script/Code.gs`, save.
   Check the `CONFIG` block at the top — especially **`DEADLINE`** (kickoff of the first Wild Card game).
3. **Run setup.** Reload the sheet; a **BFPP** menu appears.
   - BFPP → **Set up sheets** (Google asks you to authorize the first time) — creates `Entries`, `Scores`, `Games`, `Adjustments`.
   - BFPP → **Match players to ESPN** — fills `ESPN_Team` / `ESPN_ID`. Fix any row with a `Match_Note`
     (wrong team, or paste the id from the player's ESPN URL, e.g. espn.com/nfl/player/_/id/**12483**/matthew-stafford).
     Re-run any time you add players.
4. **Publish the script.** Deploy → New deployment → type **Web app** → Execute as **Me**, Who has access **Anyone** → Deploy.
   Copy the URL ending in `/exec` into `site/config.js` as `API_URL`.
   After later script edits: Deploy → Manage deployments → edit → Version: **New version** (the URL stays the same).
5. **Host the site** — any static host works:
   - **Netlify Drop** (app.netlify.com/drop): drag the `site` folder in. Easiest.
   - **GitHub Pages**: needs the repo to be public (or a paid plan), and the files in the repo root, `/docs`, or deployed with an Action.
   - **Claude artifact**: can be published as a private page shared by link.

## During the playoffs

- Before the first Wild Card game: BFPP → **Start auto-refresh** (scores update every 5 minutes; change `REFRESH_MINUTES`).
  After the Super Bowl: **Stop auto-refresh**.
- Entries close and become visible to everyone at `DEADLINE` — enforced by the script, not just hidden on the page.
- Email/phone numbers never leave the sheet; the site only ever gets names and picks.
- **Wrong score?** Add a row to `Adjustments`: `Player_Team | Round (WC/DIV/CONF/SB) | Points (+/-) | Note`. Shows up within a minute.
- **Void an entry:** clear its Name cell. **Redo an entry:** edit the picks in its row (must match `Player_Team` exactly).

## Scoring choices (change in `Code.gs` → `RULES`, `playerPoints`, `dstPoints`)

- Yardage points round down (129 rush yds → 12). The 100-yard bonus counts rushing and receiving separately.
- "Fumble −2" = fumble **lost**.
- 2-point conversions: passer and receiver each get 2 (read from ESPN's scoring-play text).
- D/ST points allowed = the opponent's final score. Takeaways = opponent interceptions thrown + fumbles lost.
  D/ST touchdowns include defensive and kick/punt return TDs; return TDs are **not** also credited to the individual returner.
- Stats come from ESPN's free public data. It's unofficial, so glance at the `Scores` tab after each round.
