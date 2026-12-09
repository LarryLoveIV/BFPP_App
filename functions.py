import datetime
from collections import Counter

import gspread as gs
import pandas as pd
import streamlit as st

from player_picker import FLEX_POSITIONS, MAX_PER_TEAM, SLOTS, player_picker


@st.cache_resource
def sheets_client():
    return gs.service_account_from_dict(st.secrets.cred)


@st.cache_data(ttl=300)
def load_player_pool():
    """Player pool from the Google Sheet. Cached for 5 minutes so fixes made in
    the sheet (missing players, wrong teams) show up without a restart."""
    ws1 = sheets_client().open('2025 Playoff Fantasy Football Player Pool').worksheet('2025 Player Pool')
    return pd.DataFrame.from_dict(ws1.get_all_records())


def connect_to_google_sheets():
    try:
        sh2 = sheets_client().open('2025 BFPP Submissions')
        return sh2.worksheet('Entries')
    except Exception as e:
        st.error(f"Error connecting to Google Sheets: {e}")
        return None


def save_team_to_sheets(user_name, emailPhone, selected_players):
    """
    Save the selected team to Google Sheets. selected_players is in slot order:
    QB1, QB2, RB1-4, WR1-4, TE1, TE2, Flex, Flex, K, DST.
    """
    try:
        sheet = connect_to_google_sheets()
        if sheet is None:
            return False

        row_data = [
            user_name,
            emailPhone,
            *selected_players,
            ', '.join(selected_players),  # All players
            datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        ]
        sheet.append_row(row_data)
        return True
    except Exception as e:
        st.error(f"Error saving to Google Sheets: {e}")
        return False


def check_roster(picks, df):
    """Server-side check of a submitted roster. The picker already enforces all
    of this, but the sheet should never get a bad entry. Returns error strings."""
    if not picks or len(picks) != len(SLOTS) or not all(picks):
        return ["Fill every roster spot before submitting."]

    info = df.set_index('Player_Team')[['Position', 'Team']].to_dict('index')
    errors = []
    unknown = [p for p in picks if p not in info]
    if unknown:
        return [f"Unknown player(s): {', '.join(unknown)}. Refresh the page and try again."]

    dupes = [p for p, n in Counter(picks).items() if n > 1]
    if dupes:
        errors.append(f"Picked more than once: {', '.join(dupes)}")

    for slot, player in zip(SLOTS, picks):
        pos = info[player]['Position']
        if not (pos == slot or (slot == 'FLEX' and pos in FLEX_POSITIONS)):
            errors.append(f"{player} ({pos}) can't fill a {slot} spot.")

    by_team = {}
    for player in picks:
        by_team.setdefault(info[player]['Team'], []).append(player)
    for team, players in by_team.items():
        if len(players) > MAX_PER_TEAM:
            errors.append(f"Too many players from {team}: {', '.join(players)}")
    return errors


def main():
    df = load_player_pool()

    # One submission per session; to redo an entry people text the commissioner.
    if st.session_state.get('submitted_team'):
        name = st.session_state.get('submitted_name', '')
        st.success(f"Team successfully created and saved for {name}!")
        st.write("Take a screenshot of your team:")
        for slot, player in zip(SLOTS, st.session_state.submitted_team):
            st.write(f"**{slot}** — {player}")
        return

    # live: the app updates after a short typing pause, so the picker appears as
    # soon as someone starts typing their name, not only on Enter.
    user_name = st.text_input("Please enter your name:", live="400ms")
    emailPhone = st.text_input("Enter your email (preferred) or phone number (more work for me but that's fine) "
                               "if you want the link to the leaderboard and any other updates:")

    if not user_name.strip():
        return

    st.markdown("""#### <b><u>Player Selection</u></b>""", unsafe_allow_html=True)
    st.caption("Tap **+** to add a player; they drop into the next open spot for their position, then FLEX. "
               "Tap a filled spot up top to remove that player, or an empty one to see players for it.")

    result = player_picker(
        df,
        key='picker',
        can_submit=True,
        # If the name gets cleared the picker unmounts; this brings the picks back.
        initial_roster=st.session_state.get('picks_backup'),
    )
    st.session_state.picks_backup = list(result.roster or [])

    if result.submit:
        picks = list(result.submit)
        errors = check_roster(picks, df)
        if errors:
            st.error("\n".join(f"- {e}" for e in errors))
        elif save_team_to_sheets(user_name.strip(), emailPhone, picks):
            st.session_state.submitted_team = picks
            st.session_state.submitted_name = user_name.strip()
            st.rerun()
        else:
            st.error("Failed to save team to Google Sheets")
