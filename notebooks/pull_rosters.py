"""Pull weekly rosters for the whole archive.

The one thing season totals cannot answer: who owned a player when he scored,
and whether anyone started him. That is the difference between a draft pick
and a week-9 waiver claim, and between a good roster and a well-managed one.

One request per week per season - roughly 290 for eighteen years - which is
why this is its own script rather than part of `backfill_history.py`.
Idempotent: each (season, week) is deleted before it is written, so a run
interrupted halfway can simply be run again.

    python notebooks/pull_rosters.py [--since 2009] [--league-id ...]
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv
from sqlalchemy import text

_REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_REPO_ROOT))

from src.db import engine  # noqa: E402
from src.espn_draft import EspnAuthError, EspnCredentials, EspnUnavailable  # noqa: E402
from src.espn_history import pull_roster_week  # noqa: E402

DDL = """
CREATE TABLE IF NOT EXISTS roster_weeks (
    league_id TEXT, year INTEGER, week INTEGER, team_id INTEGER,
    player_id INTEGER, player_name TEXT,
    lineup_slot INTEGER, started INTEGER, points REAL
)
"""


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
    ap.add_argument("--since", type=int, default=2009)
    ap.add_argument("--league-id", default=os.getenv("LEAGUE_ID"))
    args = ap.parse_args()

    creds = EspnCredentials(args.league_id, os.getenv("SWID"), os.getenv("ESPN_S2"))
    if not all([args.league_id, creds.swid, creds.espn_s2]):
        print("Missing LEAGUE_ID / SWID / ESPN_S2 - check .env", file=sys.stderr)
        return 1

    with engine.begin() as conn:
        conn.execute(text(DDL))

    schedule = {y: w for y, w in weeks_for(args.league_id).items() if y >= args.since}
    total = sum(len(w) for w in schedule.values())
    print(f"{len(schedule)} seasons, {total} weeks to pull")

    done = failed = written = 0
    for year in sorted(schedule):
        season_rows = 0
        for week in schedule[year]:
            try:
                df = pull_roster_week(creds, args.league_id, year, week)
            except (EspnUnavailable, EspnAuthError) as exc:
                failed += 1
                print(f"  {year} wk{week}: {type(exc).__name__}", file=sys.stderr)
                continue
            done += 1
            if df.empty:
                continue
            with engine.begin() as conn:
                conn.execute(text(
                    "DELETE FROM roster_weeks WHERE league_id = :l AND year = :y "
                    "AND week = :w"), {"l": str(args.league_id), "y": year, "w": week})
            df.to_sql("roster_weeks", engine, if_exists="append", index=False)
            season_rows += len(df)
            written += len(df)
        print(f"  {year}: {len(schedule[year])} weeks, {season_rows} roster rows")

    print(f"\n{done}/{total} weeks pulled, {failed} failed, {written} rows written")
    return 1 if failed and not written else 0


if __name__ == "__main__":
    raise SystemExit(main())
