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
#
# And that is exactly how the first scheduled run failed. launchd fired the
# missed 06:00 job the moment the laptop woke at 06:23, before Wi-Fi had
# re-associated. Every ESPN request failed, `available_seasons` reported that
# the league had no seasons, and the script exited 1 having shipped nothing -
# leaving the site a week stale with the only evidence a one-line log nobody
# reads. Hence the two things below: wait for the network before starting, and
# say so out loud when the refresh does not happen.
set -euo pipefail

log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

# Shout, rather than fail quietly. A refresh that did not happen is invisible
# until someone notices the archive is a week behind, which is a bad way to
# find out.
notify() {
  log "FAILED: $*"
  osascript -e "display notification \"$1\" with title \"McFL refresh failed\"" \
    >/dev/null 2>&1 || true
}
trap 'notify "Exited unexpectedly - see data/refresh.log"' ERR

# A woken laptop has an interface before it has a route. Nothing here works
# without ESPN, so wait for ESPN specifically rather than for a ping: any HTTP
# response at all proves the path is open, including the 401 an unauthenticated
# probe earns.
wait_for_network() {
  local host="lm-api-reads.fantasy.espn.com" waited=0
  while (( waited < 600 )); do
    if curl -s -o /dev/null --max-time 10 "https://$host/" 2>/dev/null; then
      (( waited > 0 )) && log "network up after ${waited}s"
      return 0
    fi
    sleep 15
    waited=$(( waited + 15 ))
  done
  return 1
}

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

if ! wait_for_network; then
  notify "No route to ESPN after 10 minutes - the archive is unchanged."
  exit 1
fi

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

log "=== refresh from $SINCE ==="

# Three attempts, widely spaced. The failure this guards against is a network
# that is up but not yet usable, or an ESPN blip - both of which are over in
# minutes. A fourth attempt would not be telling us anything new.
pull() {
  "$PY" notebooks/backfill_history.py  --since "$SINCE" \
    && "$PY" notebooks/pull_rosters.py      --since "$SINCE" \
    && "$PY" notebooks/pull_player_weeks.py --since "$SINCE"
}

for attempt in 1 2 3; do
  if pull; then
    break
  fi
  if (( attempt == 3 )); then
    notify "ESPN pull failed three times - the archive is unchanged."
    exit 1
  fi
  log "pull attempt $attempt failed; retrying in 120s"
  sleep 120
done

# The derived tables the bot reads are rebuilt on boot by `src/ask.py`
# (`ensure_team_managers`, `ensure_team_luck`), so shipping the file and
# restarting is enough - there is no separate recompute step to forget.

if [[ "$SHIP" -eq 0 ]]; then
  log "=== local only, not shipped ==="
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
log "=== shipping $(du -h "$OUT" | cut -f1) to $APP ==="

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

log "=== done ==="
