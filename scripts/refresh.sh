#!/usr/bin/env bash
#
# The weekly refresh.
#
# Three pulls and a ship. By default it refreshes only the season in progress,
# which is the only one that changes: every earlier season is finished and its
# rows will not move again. Pass a year to go back further (a corrected score,
# a re-pull after a schema change).
#
#   scripts/refresh.sh              # current season, pull and ship
#   scripts/refresh.sh --since 2018 # rebuild more of the archive
#   scripts/refresh.sh --no-ship    # local only, leave production alone
#
# Credentials stay here. SWID and espn_s2 are bearer tokens for a whole ESPN
# account, so this runs on the machine that already has them in `.env` rather
# than in CI with the cookies copied into a secret store. The cost of that
# choice is that the laptop has to be awake; `launchctl` will run a missed job
# when it next is.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

PY="$REPO/.venv/bin/python"
FLY="${FLYCTL:-$HOME/.fly/bin/flyctl}"
APP="${FLY_APP:-mcfl-history}"
SHIP=1
SINCE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --since) SINCE="$2"; shift 2 ;;
    --no-ship) SHIP=0; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# The season in progress, taken from the data rather than from the clock: a
# calendar year is not a fantasy season, and in January the answer is still
# last autumn.
if [[ -z "$SINCE" ]]; then
  SINCE="$("$PY" - <<'PY'
import sys; sys.path.insert(0, ".")
from sqlalchemy import text
from src.db import engine
with engine.connect() as c:
    print(c.execute(text("SELECT MAX(year) FROM team_weeks")).scalar())
PY
)"
fi

echo "=== refresh from $SINCE ==="
"$PY" notebooks/backfill_history.py  --since "$SINCE"
"$PY" notebooks/pull_rosters.py      --since "$SINCE"
"$PY" notebooks/pull_player_weeks.py --since "$SINCE"

# The derived tables the bot reads are rebuilt on boot by `src/ask.py`
# (`ensure_team_managers`, `ensure_team_luck`), so shipping the file and
# restarting is enough - there is no separate recompute step to forget.

if [[ "$SHIP" -eq 0 ]]; then
  echo "=== local only, not shipped ==="
  exit 0
fi

DB="$("$PY" -c "import sys; sys.path.insert(0,'.'); from src.settings import DB_URL; print(DB_URL.replace('sqlite:///',''))")"
OUT="$(mktemp -t mcfl-refresh).db"
trap 'rm -f "$OUT"' EXIT

# VACUUM INTO rather than `cp`: it takes a consistent snapshot while the
# database is in use, and drops the free pages a season of delete-then-insert
# leaves behind - about two thirds of the file.
"$PY" -c "
import sqlite3, sys
src, dst = sys.argv[1], sys.argv[2]
con = sqlite3.connect(src)
con.execute('VACUUM INTO ?', (dst,))
con.close()
" "$DB" "$OUT"
echo "=== shipping $(du -h "$OUT" | cut -f1) to $APP ==="

# Uploaded beside the live file and moved into place, rather than written over
# it: a half-uploaded SQLite file that the app reopens is a corrupt archive,
# and `mv` within one filesystem is atomic. The restart is there because the
# running process holds its own handle on the old inode.
"$FLY" ssh sftp put "$OUT" /data/fantasy_data.db.new -a "$APP"

# sftp and `ssh console` both connect as root, so the uploaded file arrives
# owned by root - and the app runs as uid 10001. The bot reads the archive
# read-only but *writes* to it (`bot_answers`, which backs every permalink),
# so without this the first question after a refresh 500s on "attempt to write
# a readonly database" with an answer already paid for. Chown before the move,
# so the file is never live with the wrong owner.
"$FLY" ssh console -a "$APP" -C "sh -c 'chown 10001:10001 /data/fantasy_data.db.new && chmod 644 /data/fantasy_data.db.new && mv /data/fantasy_data.db.new /data/fantasy_data.db'"
"$FLY" apps restart "$APP"  # positional: `apps restart` takes no -a

echo "=== done ==="
