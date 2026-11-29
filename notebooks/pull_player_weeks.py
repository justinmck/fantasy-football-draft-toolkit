"""Pull per-week player scoring for the whole archive.

`roster_weeks` says what a player scored only if somebody owned him, and only
from 2020. This is the other half: every player ESPN will list, scored under
this league's settings for that season, week by week.

It is what makes "how many points did Kamara score in week 15 of 2019" a
question with an answer. Ownership that far back is gone for good - ESPN
returns one static end-of-season roster for every week of a migrated season -
but the scoring survives, and from 2018 the league's own scoring rules are
applied to it.

2017 and earlier keep a player list and nothing else: ~150 players, no weekly
splits, no totals. No view brings them back; `src/espn_history.py` records
which ones were tried.

    python notebooks/pull_player_weeks.py [--since 2018] [--league-id ...]

Idempotent: each (season, week) is deleted before it is written, so a run
interrupted halfway can simply be run again.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import text

_REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_REPO_ROOT))

from src.db import engine  # noqa: E402
from src.espn_draft import EspnAuthError, EspnCredentials, EspnUnavailable  # noqa: E402
from src.espn_history import PLAYER_WEEK_FROM_SEASON, pull_player_week  # noqa: E402

DDL = """
CREATE TABLE IF NOT EXISTS player_weeks (
    league_id TEXT, year INTEGER, week INTEGER,
    player_id INTEGER, player_name TEXT, position TEXT,
    points REAL, projected_points REAL
)
"""

# Every lookup is "this player, this week", and without an index that is a
# full scan of ~100k rows on a 512 MB machine.
INDEXES = [
    "CREATE INDEX IF NOT EXISTS ix_player_weeks_name "
    "ON player_weeks (league_id, player_name, year, week)",
    "CREATE INDEX IF NOT EXISTS ix_player_weeks_week "
    "ON player_weeks (league_id, year, week)",
]


def weeks_for(league_id: str) -> dict[int, list[int]]:
    """The weeks that were actually played, from `team_weeks`."""
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT DISTINCT year, week FROM team_weeks "
            "WHERE league_id = :l AND outcome IN ('W','L','T') ORDER BY year, week"
        ), {"l": str(league_id)}).fetchall()
    out: dict[int, list[int]] = {}
    for year, week in rows:
        out.setdefault(int(year), []).append(int(week))
    return out


def main() -> int:
    load_dotenv()
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", type=int, default=PLAYER_WEEK_FROM_SEASON)
    ap.add_argument("--league-id", default=os.getenv("LEAGUE_ID"))
    args = ap.parse_args()

    creds = EspnCredentials(args.league_id, os.getenv("SWID"), os.getenv("ESPN_S2"))
    if not all([args.league_id, creds.swid, creds.espn_s2]):
        print("Missing LEAGUE_ID / SWID / ESPN_S2 - check .env", file=sys.stderr)
        return 1

    if args.since < PLAYER_WEEK_FROM_SEASON:
        print(f"ESPN serves no weekly player stats before "
              f"{PLAYER_WEEK_FROM_SEASON}; starting there.", file=sys.stderr)
        args.since = PLAYER_WEEK_FROM_SEASON

    with engine.begin() as conn:
        conn.execute(text(DDL))
        for stmt in INDEXES:
            conn.execute(text(stmt))

    schedule = {y: w for y, w in weeks_for(args.league_id).items() if y >= args.since}
    total = sum(len(w) for w in schedule.values())
    print(f"{len(schedule)} seasons, {total} weeks to pull")

    done = failed = written = 0
    for year in sorted(schedule):
        season_rows = 0
        for week in schedule[year]:
            try:
                df = pull_player_week(creds, args.league_id, year, week)
            except (EspnUnavailable, EspnAuthError) as exc:
                failed += 1
                print(f"  {year} wk{week}: {type(exc).__name__}", file=sys.stderr)
                continue
            done += 1
            if df.empty:
                continue
            with engine.begin() as conn:
                conn.execute(text(
                    "DELETE FROM player_weeks WHERE league_id = :l AND year = :y "
                    "AND week = :w"), {"l": str(args.league_id), "y": year, "w": week})
            df.to_sql("player_weeks", engine, if_exists="append", index=False)
            season_rows += len(df)
            written += len(df)
        print(f"  {year}: {len(schedule[year])} weeks, {season_rows} player-weeks")

    print(f"\n{done}/{total} weeks pulled, {failed} failed, {written} rows written")
    return 1 if failed and not written else 0


if __name__ == "__main__":
    raise SystemExit(main())
