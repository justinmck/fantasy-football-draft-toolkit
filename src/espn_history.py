"""Pull one league's completed-season history, so it can be analyzed.

The Analysis tab needs three things per league: who drafted whom, how each team
finished, and what every player actually scored *under that league's scoring
settings*. Only the first two are obviously league-specific — the third is the
one that catches people out. McFL has 37 scoring items where the user's other
leagues have 46, so the same player-season is worth different amounts in each,
and sharing those rows across leagues would report one league's scoring as
another's.

Deliberately does not import `espn_api`, for the same reason
`src/espn_draft.py` doesn't: that package's `ESPNAccessDenied` formats
`espn_s2` and `swid` into its message, and this code runs inside a job whose
errors are surfaced to the user. Raw requests, with the same constant-message
error mapping.

One request per season per view. Player stats come from `kona_player_info`,
which returns the whole season in a single response (~1,100 players, ~2MB) -
far cheaper than walking 17 weeks of box scores, which is what the original
notebook did.
"""

from __future__ import annotations

import json
import logging

import pandas as pd
import requests
from sqlalchemy import inspect, text

from src.espn_draft import (
    AUTH_MESSAGE,
    BASE,
    UNAVAILABLE_MESSAGE,
    EspnAuthError,
    EspnCredentials,
    EspnUnavailable,
    parse_draft_detail,
    parse_settings,
)
from src.scoring import normalize_position, position_from_eligible_slots

log = logging.getLogger(__name__)

# ESPN stat ids for the usage numbers the player-detail panel shows. Only the
# three the UI actually reads - the payload carries hundreds.
STAT_IDS = {"0": "actual_passingAttempts", "23": "actual_rushingAttempts",
            "58": "actual_receivingTargets"}

# A season's worth of players in one call. The sort is required by ESPN; the
# limit is comfortably above any league's player universe.
PLAYER_FILTER = {"players": {"limit": 1500,
                             "sortPercOwned": {"sortPriority": 1, "sortAsc": False}}}

# statSourceId 0 = what actually happened, 1 = the preseason projection.
# statSplitTypeId 0 = the season total (as opposed to a single week).
ACTUAL, PROJECTED, SEASON_TOTAL = 0, 1, 0


def _fetch(creds: EspnCredentials, url: str, params: dict,
           headers: dict | None) -> requests.Response:
    try:
        return requests.get(
            url,
            params=params,
            cookies={"SWID": creds.swid, "espn_s2": creds.espn_s2},
            headers=headers or {},
            timeout=45,
        )
    except requests.RequestException:
        # `from None`: the original can carry the request, and the request
        # headers are the cookies.
        raise EspnUnavailable(UNAVAILABLE_MESSAGE) from None


def _get(creds: EspnCredentials, league_id: str, year: int, view: str | list[str],
         headers: dict | None = None, params: dict | None = None) -> dict:
    """One view of one season, from whichever endpoint still serves it.

    ESPN keeps a league's recent seasons under `/seasons/{year}/...` and moves
    older ones to `/leagueHistory/{id}?seasonId={year}`. The two are not
    interchangeable and the old one 404s on the new path, so asking only the
    modern endpoint reports a league as having started whenever ESPN last
    migrated it - which is indistinguishable, from here, from the league
    genuinely not existing yet.

    The fallback is tried on 404 *and* on 401/403, because ESPN answers the
    modern path with 401 for some migrated seasons rather than 404 - for this
    league, exactly 2018 and 2019, which `leagueHistory` serves fine. Treating
    that 401 as an auth failure silently dropped both seasons from every pull,
    and `available_seasons` hid it: one good season proves the cookies work, so
    the 401s were swallowed as "the league didn't exist yet".

    An auth error is therefore only raised when the *fallback* also rejects us.
    A league with nothing that year still costs two cheap requests; every
    season the modern path serves costs one.
    """
    query = {"view": view, **(params or {})}
    resp = _fetch(creds, f"{BASE}/seasons/{year}/segments/0/leagues/{league_id}",
                  query, headers)
    if resp.status_code in (401, 403, 404):
        resp = _fetch(creds, f"{BASE}/leagueHistory/{league_id}",
                      {**query, "seasonId": year}, headers)
        if resp.status_code in (401, 403):
            raise EspnAuthError(AUTH_MESSAGE)
    if resp.status_code == 404:
        # A season before the league existed. Not an error - the caller skips it.
        return {}
    if resp.status_code >= 400:
        raise EspnUnavailable(UNAVAILABLE_MESSAGE)
    try:
        payload = resp.json()
    except ValueError:
        raise EspnUnavailable(UNAVAILABLE_MESSAGE) from None
    # `leagueHistory` answers with a one-element list where the modern endpoint
    # answers with an object. Every caller here expects the object.
    if isinstance(payload, list):
        payload = payload[0] if payload else {}
    return payload if isinstance(payload, dict) else {}


def available_seasons(creds: EspnCredentials, league_id: str, years) -> list[int]:
    """Which of `years` this league actually existed for.

    A league created this year has none, and that is the state the Analysis tab
    has to explain rather than fail on. Detected by asking for teams: a season
    the league didn't exist for returns 404, or no teams.

    **Or 401.** You hold no membership in a league-season that never happened,
    and ESPN does not distinguish that from cookies it dislikes - so probing a
    year before the league existed looks exactly like being signed out. Letting
    that propagate meant one such year aborted the whole pull and blamed the
    user's credentials, which is how widening the range from 2020 to 2010 broke
    a league whose cookies were perfectly good.

    So an auth failure is only believed when *nothing* succeeded. One good
    season proves the cookies work, which makes every other 401 a statement
    about that season rather than about the credentials.

    Newest first, so the proof usually arrives on the first request.
    """
    found, successes, auth_failures = [], 0, 0
    for year in sorted({int(y) for y in years}, reverse=True):
        try:
            payload = _get(creds, league_id, year, "mTeam")
        except EspnUnavailable:
            continue  # transient; treat as unknown rather than as "no season"
        except EspnAuthError:
            auth_failures += 1
            continue
        successes += 1
        if payload.get("teams"):
            found.append(int(year))
    if not successes and auth_failures:
        raise EspnAuthError(AUTH_MESSAGE)
    return sorted(found)


def _teams_frame(payload: dict, league_id: str, year: int) -> pd.DataFrame:
    """One row per team-season, carrying the manager as well as the name.

    **`team_id` is a slot in the league, not a franchise, and the name is not
    an identity either.** Both move. Gerald has owned three different slots
    across the archive; the name "Jean Machine" followed a manager from slot 12
    to slot 17 while slot 12 went to someone else. Grouping an "all-time
    record" on either one silently splits one person's history into three rows
    and merges two people's into one.

    The member id is the thing that stays put, so it is stored alongside the
    display name. First owner only: ESPN lists the primary first, and a
    co-owned team otherwise has no single answer.
    """
    members = {m.get("id"): (f"{m.get('firstName', '')} {m.get('lastName', '')}").strip()
               for m in (payload.get("members") or [])}
    rows = []
    for t in payload.get("teams") or []:
        record = ((t.get("record") or {}).get("overall") or {})
        owners = t.get("owners") or []
        owner_id = owners[0] if owners else None
        rows.append({
            "owner_id": owner_id,
            "owner_name": members.get(owner_id) or None,
            # Free: already on the team object. Names live on mSettings, which
            # is a different view, so the id is stored and resolved at read
            # time (DIVISION_NAMES in src/ask.py).
            "division_id": t.get("divisionId"),
            "team_id": t.get("id"),
            "team_name": t.get("name") or f"Team {t.get('id')}",
            "abbrev": t.get("abbrev"),
            "wins": record.get("wins"),
            "losses": record.get("losses"),
            "ties": record.get("ties"),
            "points_for": record.get("pointsFor"),
            "points_against": record.get("pointsAgainst"),
            "final_standing": t.get("rankCalculatedFinal") or t.get("playoffSeed"),
            "draft_projected_rank": t.get("draftDayProjectedRank"),
            "year": year,
            "league_id": str(league_id),
        })
    return pd.DataFrame(rows)


# ESPN's `winner` is the authoritative result, not a points comparison: a
# later scoring correction can leave the two sides equal (or inverted) without
# changing who the league recorded as having won that week.
WINNER_OUTCOME = {"HOME": ("W", "L"), "AWAY": ("L", "W"), "TIE": ("T", "T")}


def _team_weeks_frame(payload: dict, league_id: str, year: int) -> pd.DataFrame:
    """Week-by-week results, which nothing else we store carries.

    Season totals can't answer anything about *when* a team won - starts,
    streaks, collapses - and the notebook's original way of finding out walked
    17 weeks of box scores per season. The `mMatchup` schedule has every
    matchup of the season in one response, so this costs one request, not one
    per week.

    `is_playoff` comes from `matchupPeriodCount` on the `mSettings` view,
    requested in the same call. Weeks past it are the bracket, where most of
    the league isn't playing and a win means something different - and the
    regular season has been 14 weeks in some years and 15 in others, so the
    boundary can't be hardcoded. It is the single easiest thing to get wrong
    in any "best/worst record" question.

    `outcome` uses ESPN's own vocabulary - W/L/T, plus U for a week that
    hasn't been played - so an in-progress season reads as unplayed rather
    than as a loss.

    `playoff_tier` is ESPN's own bracket label and is the reason this asks for
    `mMatchupScore` rather than `mMatchup`. The two views return the same
    schedule, but only `mMatchupScore` carries `playoffTierType` - without it
    a week-16 game between the champion and the team that finished eighth are
    the same row, and the only way back to which was the final is guesswork
    over the standings. Stored raw; `src/ask.py` is where it becomes the word
    "Championship", because naming a round is a presentation choice and this
    is a mirror of what ESPN said.
    """
    schedule = payload.get("schedule") or []
    settings = (payload.get("settings") or {}).get("scheduleSettings") or {}
    regular_weeks = settings.get("matchupPeriodCount")

    rows = []
    for matchup in schedule:
        home, away = matchup.get("home") or {}, matchup.get("away") or {}
        # An odd team count gives someone a bye: one side is absent, and that
        # is not a game anyone played.
        if not home or not away:
            continue
        week = matchup.get("matchupPeriodId")
        home_outcome, away_outcome = WINNER_OUTCOME.get(matchup.get("winner"), ("U", "U"))
        tier = matchup.get("playoffTierType")
        for side, opponent, outcome in ((home, away, home_outcome),
                                        (away, home, away_outcome)):
            rows.append({
                "league_id": str(league_id),
                "year": year,
                "week": week,
                "team_id": side.get("teamId"),
                "opponent_id": opponent.get("teamId"),
                "score": side.get("totalPoints"),
                "opponent_score": opponent.get("totalPoints"),
                "outcome": outcome,
                "is_playoff": None if regular_weeks is None else int(week > regular_weeks),
                # "NONE" is ESPN's value for a regular-season game. Kept as
                # NULL so the column means "which bracket" and not "which
                # bracket, or the string NONE".
                "playoff_tier": tier if tier and tier != "NONE" else None,
            })
    return pd.DataFrame(rows)


def _drafts_frame(payload: dict, league_id: str, year: int) -> pd.DataFrame:
    snapshot = parse_draft_detail(payload)
    rows = [{
        "player_id": p.player_id,
        "overallPickNumber": p.overall_pick,
        "roundId": p.round_id,
        "roundPickNumber": p.round_pick,
        "team_id": p.team_id,
        "autoDraftTypeId": 1 if p.autodrafted else 0,
        "lineupSlotId": None,
        "year": year,
        "league_id": str(league_id),
    } for p in snapshot.picks]
    return pd.DataFrame(rows)


def _players_frame(payload: dict, league_id: str, year: int) -> pd.DataFrame:
    """Season totals per player, actual and projected, under this league's scoring."""
    rows = []
    for entry in payload.get("players") or []:
        p = entry.get("player") or {}
        stats = p.get("stats") or []
        actual = next((s for s in stats if s.get("statSourceId") == ACTUAL
                       and s.get("statSplitTypeId") == SEASON_TOTAL), None)
        projected = next((s for s in stats if s.get("statSourceId") == PROJECTED
                          and s.get("statSplitTypeId") == SEASON_TOTAL), None)
        if actual is None and projected is None:
            continue
        detail = (actual or {}).get("stats") or {}
        row = {
            "player_id": p.get("id"),
            "player_name": p.get("fullName"),
            "year": year,
            "league_id": str(league_id),
            # eligibleSlots is the only reliable source of position - see
            # position_from_eligible_slots in notebooks/utils.py for the bug
            # that taught us not to use lineupSlot.
            "eligible_slots": json.dumps(p.get("eligibleSlots") or []),
            "points": (actual or {}).get("appliedTotal"),
            "avg_points": (actual or {}).get("appliedAverage"),
            "projected_points": (projected or {}).get("appliedTotal"),
            "projected_avg_points": (projected or {}).get("appliedAverage"),
        }
        for stat_id, col in STAT_IDS.items():
            row[col] = detail.get(stat_id)
        # Games played isn't reported directly; the average divides into the
        # total, which is what the notebook's figure has always meant.
        total, avg = row["points"], row["avg_points"]
        row["games_played"] = round(total / avg) if (total and avg) else None
        rows.append(row)

    df = pd.DataFrame(rows)
    if df.empty:
        return df
    df["position"] = df["eligible_slots"].map(position_from_eligible_slots).map(normalize_position)
    return df


def pull_season(creds: EspnCredentials, league_id: str, year: int) -> dict:
    """Everything one season contributes. Empty frames when it didn't exist."""
    teams = _teams_frame(_get(creds, league_id, year, "mTeam"), league_id, year)
    if teams.empty:
        return {"teams": teams, "drafts": pd.DataFrame(),
                "players_stats": pd.DataFrame(), "team_weeks": pd.DataFrame()}
    drafts = _drafts_frame(_get(creds, league_id, year, "mDraftDetail"), league_id, year)
    players = _players_frame(
        _get(creds, league_id, year, "kona_player_info",
             headers={"x-fantasy-filter": json.dumps(PLAYER_FILTER)}),
        league_id, year,
    )
    # Both views in one request - ESPN accepts a repeated `view` parameter, and
    # the playoff boundary is useless without the schedule it applies to.
    team_weeks = _team_weeks_frame(
        _get(creds, league_id, year, ["mMatchupScore", "mSettings"]), league_id, year)
    return {"teams": teams, "drafts": drafts, "players_stats": players,
            "team_weeks": team_weeks}


def store_season(engine, league_id: str, year: int, frames: dict) -> dict:
    """Replace this league-season's rows, leaving every other league alone.

    Delete-then-insert rather than append, so re-running a pull is idempotent
    instead of doubling the data - the mistake NB02's ADP insert documents.
    """
    written = {}
    # `team_weeks` arrived after the first databases were built, and `to_sql`
    # below is what creates a table the first time - so the delete has to skip
    # what isn't there yet rather than fail the whole pull.
    existing = set(inspect(engine).get_table_names())
    with engine.begin() as conn:
        for table, df in frames.items():
            if df is None or df.empty or table not in existing:
                continue
            conn.execute(
                text(f"DELETE FROM {table} WHERE league_id = :lid AND year = :yr"),
                {"lid": str(league_id), "yr": year},
            )
    for table, df in frames.items():
        if df is None or df.empty:
            continue
        df.to_sql(table, engine, if_exists="append", index=False)
        written[table] = len(df)
    return written


# Lineup slots that are not a starting spot. Everything else is a started
# player, which is what separates "had a good week" from "was good enough to
# be trusted with a good week".
BENCH_SLOTS = {20, 21}


def _roster_week_frame(payload: dict, league_id: str, year: int, week: int) -> pd.DataFrame:
    """Every rostered player for one week, with that week's points.

    The one thing season totals cannot tell you: *who owned a player when he
    scored*. Without it a waiver pickup in week 9 is indistinguishable from a
    draft pick, and a points total says nothing about whether anyone had the
    sense to start him.

    One request per week per season - about 290 for the whole archive, which
    is why this is a separate pull rather than part of `pull_season`.
    """
    rows = []
    for matchup in payload.get("schedule") or []:
        if matchup.get("matchupPeriodId") != week:
            continue
        for side in ("home", "away"):
            team = matchup.get(side) or {}
            team_id = team.get("teamId")
            roster = team.get("rosterForCurrentScoringPeriod") or {}
            for entry in roster.get("entries") or []:
                player = (entry.get("playerPoolEntry") or {}).get("player") or {}
                scored = next(
                    (s for s in (player.get("stats") or [])
                     if s.get("scoringPeriodId") == week and s.get("statSourceId") == ACTUAL),
                    None)
                slot = entry.get("lineupSlotId")
                rows.append({
                    "league_id": str(league_id), "year": year, "week": week,
                    "team_id": team_id,
                    "player_id": entry.get("playerId") or player.get("id"),
                    "player_name": player.get("fullName"),
                    "lineup_slot": slot,
                    "started": int(slot not in BENCH_SLOTS) if slot is not None else None,
                    "points": (scored or {}).get("appliedTotal"),
                })
    return pd.DataFrame(rows)


def pull_roster_week(creds: EspnCredentials, league_id: str, year: int,
                     week: int) -> pd.DataFrame:
    """One week of rosters. `mBoxscore` only returns them with a period set."""
    payload = _get(creds, league_id, year, "mBoxscore",
                   params={"scoringPeriodId": week})
    return _roster_week_frame(payload, league_id, year, week)


# The earliest season for which ESPN still serves per-week player scoring.
#
# Measured, not guessed: asking `kona_player_info` for week 8 of each season
# returns ~1,100 players with a week stat from 2018 on, and ~150 players with
# none at all for 2009-2017. The old seasons keep a player *list* - who was
# drafted, who finished where - but the weekly splits behind it are gone, and
# no other view brings them back (see `pull_player_week` for the ones tried).
PLAYER_WEEK_FROM_SEASON = 2018

# statSplitTypeId 1 is a single scoring period, as opposed to 0 (the season
# total). Both arrive in the same `stats` list, and taking the first match on
# scoringPeriodId alone will happily hand back a season total for week 1.
WEEK_SPLIT = 1


def _player_week_frame(payload: dict, league_id: str, year: int,
                       week: int) -> pd.DataFrame:
    """What every player in the pool scored in one week, league scoring applied.

    `roster_weeks` answers this only for players somebody owned, and only from
    2020. This is the whole player universe - which is what a question like
    "how many points did Kamara score in week 15" actually means, since the
    asker rarely knows or cares whose bench he was sitting on.
    """
    rows = []
    for item in payload.get("players") or []:
        player = item.get("player") or {}
        stats = player.get("stats") or []

        def pick(source: int):
            return next((s for s in stats
                         if s.get("scoringPeriodId") == week
                         and s.get("statSourceId") == source
                         and s.get("statSplitTypeId") == WEEK_SPLIT), None)

        actual = pick(ACTUAL)
        # No actual stat means the player was not in the league's universe that
        # week - a rookie a year early, a retirement. A genuine zero still
        # arrives as a stat block with appliedTotal 0.0, and is kept: "he
        # scored nothing" is an answer.
        if actual is None:
            continue
        projected = pick(PROJECTED)
        rows.append({
            "league_id": str(league_id), "year": year, "week": week,
            "player_id": item.get("id") or player.get("id"),
            "player_name": player.get("fullName"),
            "eligible_slots": player.get("eligibleSlots"),
            "points": actual.get("appliedTotal"),
            "projected_points": (projected or {}).get("appliedTotal"),
        })

    df = pd.DataFrame(rows)
    if df.empty:
        return df
    df["position"] = (df["eligible_slots"].map(position_from_eligible_slots)
                      .map(normalize_position))
    return df.drop(columns=["eligible_slots"])


def pull_player_week(creds: EspnCredentials, league_id: str, year: int,
                     week: int) -> pd.DataFrame:
    """One week of player scoring, for every player ESPN will list.

    `kona_player_info` with a `scoringPeriodId` is the only view that serves
    this for a migrated season. The obvious alternatives were tried and do not:
    `mBoxscore` returns an empty `rosterForCurrentScoringPeriod` before 2020,
    and `mRoster` returns one static end-of-season roster for every week of
    the year, so reading ownership out of it would be fiction. Per-week
    *scoring* survives the migration; per-week *ownership* does not.
    """
    payload = _get(creds, league_id, year, "kona_player_info",
                   headers={"x-fantasy-filter": json.dumps(PLAYER_FILTER)},
                   params={"scoringPeriodId": week})
    return _player_week_frame(payload, league_id, year, week)
