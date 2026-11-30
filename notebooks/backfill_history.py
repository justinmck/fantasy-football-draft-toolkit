"""Backfill a league's full season history, including week-by-week results.

The database was built from a 2020-onward pull, so anything older simply was
not there — and `team_weeks` is new, so weekly results were not there for any
season. Both gaps are invisible in normal use: a question like "has anyone
ever started 0-6?" returns a confident answer drawn from whatever subset of
seasons happens to be stored.

Two fixes landed alongside this script, and it exists to apply them:

1. `_get` now falls back to `leagueHistory` on 401 as well as 404. ESPN answers
   the modern path with 401 for some migrated seasons — for this league exactly
   2018 and 2019 — and treating that as an auth failure dropped both seasons
   from every pull. 2018 is the only 0-6 start in league history.
2. `EARLIEST_SEASON` moved from 2010 to 2009, which is the oldest season this
   league returns at all.

Idempotent: `store_season` deletes this league-season's rows before inserting,
so re-running costs requests, not duplicates.

    python notebooks/backfill_history.py [--since 2009] [--league-id ...]
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

_REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_REPO_ROOT))

from src.db import engine  # noqa: E402
from src.espn_draft import EspnCredentials, EspnAuthError  # noqa: E402
from src.espn_history import available_seasons, pull_season, store_season  # noqa: E402
from src.migrations import add_playoff_tier  # noqa: E402

EARLIEST = 2009


def main() -> int:
    load_dotenv()
    parser = argparse.ArgumentParser()
    parser.add_argument("--since", type=int, default=EARLIEST)
    parser.add_argument("--until", type=int, default=None,
                        help="Defaults to the current calendar year.")
    parser.add_argument("--league-id", default=os.getenv("LEAGUE_ID"))
    args = parser.parse_args()

    import datetime
    until = args.until or datetime.date.today().year

    creds = EspnCredentials(args.league_id, os.getenv("SWID"), os.getenv("ESPN_S2"))
    if not all([args.league_id, creds.swid, creds.espn_s2]):
        print("Missing LEAGUE_ID / SWID / ESPN_S2 — check .env", file=sys.stderr)
        return 1

    try:
        seasons = available_seasons(creds, args.league_id, range(args.since, until + 1))
    except EspnAuthError as exc:
        print(f"ESPN rejected the credentials: {exc}", file=sys.stderr)
        return 1

    if not seasons:
        print(f"No seasons found for league {args.league_id} in {args.since}-{until}")
        return 1

    # Before the first insert, not after: `store_season` appends with pandas,
    # which fails outright if the frame carries a column the table lacks.
    add_playoff_tier(engine)

    print(f"League {args.league_id}: {len(seasons)} seasons — {seasons[0]}-{seasons[-1]}")
    totals: dict[str, int] = {}
    for year in seasons:
        frames = pull_season(creds, args.league_id, year)
        written = store_season(engine, args.league_id, year, frames)
        for table, n in written.items():
            totals[table] = totals.get(table, 0) + n
        summary = ", ".join(f"{t}={n}" for t, n in sorted(written.items()))
        print(f"  {year}: {summary or 'nothing'}")

    print("\nTotals written:")
    for table, n in sorted(totals.items()):
        print(f"  {table}: {n}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
