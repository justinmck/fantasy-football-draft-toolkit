"""McFL-Bot: answer natural-language questions about the league.

The Analysis tab answers the questions someone thought of in advance. This
answers the ones nobody did - "has anyone ever started 0-6?" - by letting the
model write SQL against the league database and read its own results back.

**Why a `run_sql` tool rather than a menu of analysis functions.** The
questions worth asking are the ones you didn't anticipate; a fixed endpoint can
only answer what it was written for, and nobody was ever going to pre-write
`worst_six_week_starts()`. The tradeoff is that the model can write a *wrong*
query, which is why every answer carries the SQL that produced it - an answer
you cannot check is worth less than no answer.

**Safety is the connection, not a blocklist.** The database is opened with
`mode=ro`, so SQLite itself refuses writes. Scanning the query text for `DROP`
is the usual approach and is trivially defeated; this cannot be, and it also
covers the ways a `SELECT` alone could misbehave. The auth database is never
opened here at all.

SQL errors are returned to the model as text rather than raised, because a
wrong column name is recoverable - it reads the error and tries again, which is
exactly what a person does.
"""

from __future__ import annotations

import json
import math
import os
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

from anthropic import Anthropic, beta_tool

MODEL = "claude-opus-5-5"
EFFORT = "low"
MAX_ROWS = 300          # one answer's worth; wider than any sane leaderboard
MAX_TOOL_TURNS = 12     # a runaway loop costs money, not just time

# The league this bot is about. The database holds more than one league, and
# an unscoped query silently blends them.
MCFL_LEAGUE_ID = "780575"

# The league moved from standard scoring to PPR in 2024. This is the single
# biggest discontinuity in the archive - average points per team-week jump from
# ~77 to ~106 - and without it every cross-era points comparison is nonsense
# and every "record" is just a post-2024 season. It is not recorded anywhere in
# ESPN's data, so it lives here.
PPR_FROM_SEASON = 2024

# Franchise identity is the manager, not the team id and not the name - both
# move around (see `_teams_frame` in src/espn_history.py). ESPN's first-listed
# owner is the primary one, which is right everywhere except here: Peoria Peas
# was co-owned by Jason and Gerald with Jason listed first, and the league
# counts it as Gerald's. Keyed (year, team_id) so it can only ever affect the
# seasons it names.
OWNER_OVERRIDES = {
    (2010, 2): "{CC33EEC0-A7E8-459B-936D-8CDF13479DEA}",   # Peoria Peas -> Gerald
    (2011, 2): "{CC33EEC0-A7E8-459B-936D-8CDF13479DEA}",
}


def _db_path() -> Path:
    """The working database - the one the backfill writes to.

    Deliberately resolved from `DATABASE_URL` the same way `src/settings.py`
    does, rather than hardcoding, so this cannot drift from where the app
    actually stores data.
    """
    configured = os.getenv("DATABASE_URL")
    if configured and configured.startswith("sqlite:///"):
        return Path(configured[len("sqlite:///"):])
    return Path(__file__).resolve().parent.parent / "data" / "runtime" / "fantasy_data.db"


def schema_digest(db: Path | None = None) -> str:
    """Every table and column, as compact text for the system prompt.

    Generated rather than written down, so a new table (like `team_weeks`)
    becomes answerable without anyone remembering to update a prompt.
    """
    path = db or _db_path()
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        tables = [r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        lines = []
        for table in tables:
            cols = [f"{r[1]} {r[2]}" for r in con.execute(f"PRAGMA table_info('{table}')")]
            lines.append(f"{table}({', '.join(cols)})")
        return "\n".join(lines)
    finally:
        con.close()


# The things that make an answer wrong rather than merely imprecise. Every one
# of these was a mistake made while answering these questions by hand.
CONVENTIONS = f"""\
## The league

McFL is league_id '{MCFL_LEAGUE_ID}'. Unless the question names another league,
scope every query to it - the database holds a second league, and an unscoped
query silently blends them into one.

Seasons run 2009-2026. 2026 is in progress.

## Traps that produce confident wrong answers

- **The regular season is not a fixed length.** 14 weeks in most years, 15 in
  2021-2023. Never hardcode it. `team_weeks.is_playoff` already encodes the
  boundary - use it instead of comparing week numbers to a constant.
- **Compare win rate, not win totals**, across seasons of different lengths.
- **The league changed size**: 8 teams through 2016, 10 in 2017-2019, 12 in
  2020-2023, 14 from 2024. "Finished last" means something different in each.
- **Scoring levels differ sharply by era.** 2024 teams routinely outscored
  2011 teams by hundreds of points. Which way to handle that depends on the
  question, and getting this backwards is the most common complaint:
  - Comparing *teams* across seasons ("worst season ever", "best manager")?
    Normalise against that season's league mean, and say that you did.
  - Asking for a record or a total ("highest scoring game", "most points in a
    season")? **The raw number is the answer.** Give it plainly. If the era
    matters, add one line underneath - do not lead with an adjusted ranking
    and bury the literal one.
- **The league switched from standard scoring to PPR in 2024.** That is the
  cause of the jump from roughly 77 to 106 points per team-week, not a change
  in how good anyone is. Say so when it is relevant, and never present a
  post-2024 points total as an all-time record without noting that seasons
  before 2024 were scored differently. Nothing in the database records this -
  it is stated here because it is the single most misleading thing about the
  archive.
- **`outcome` is 'U' for a week that has not been played.** An in-progress
  season will read as a long losing streak if you treat U as a loss. Exclude
  U, but see the next point.
- **Filter U *after* numbering the weeks, not before.** Removing unplayed
  weeks and then taking "the first six rows" can silently promote week 7 into
  the opening six. Number by `week`, then filter.
- **Ties exist** and break naive win/loss arithmetic. A team that went 0-5-1
  is winless but is not 0-6.
- **`GROUP_CONCAT` does not guarantee order.** Do not use it to build a
  sequence like 'LLWLL' and then read meaning from the order.

## Answering

**Answer the question that was asked, not a more interesting one next to it.**
Where a plain reading is obvious - "top 5 highest scoring games" means the
five biggest scores - give exactly that. A cleverer framing offered *instead
of* the answer reads as dodging the question. Caveats go underneath, in a
line, and only when they change what someone would conclude.

Query first, answer second - never from memory. If a query errors, read the
error and fix it. Call `make_chart` when a comparison across several teams or
seasons is easier to see than to read; skip it for a single number or a
two-row answer.

Keep it short - this is read on a phone, in a group chat. Lead with the direct
answer in a sentence or two. State the span you actually checked ("18 seasons,
2009-2026"), because a silently truncated range is how these answers go wrong.
"""


def _finite(value):
    """`inf` and `nan` are not JSON, and a division in SQL produces both.

    A query like `points / games` over a team with no games played returns
    infinity, which sails through SQLite and pandas and then 500s the endpoint
    at `json.dumps` - after the model has already been paid for. Nulling them
    here costs nothing and the model reads a null as "no value", which is what
    it means.
    """
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


class Capture:
    """What the tools did on one request, so the UI can show its work."""

    def __init__(self) -> None:
        self.queries: list[dict] = []
        self.charts: list[dict] = []


def _build_tools(capture: Capture, chart_dir: Path, db: Path):
    """Tools bound to one request's capture - no shared mutable state."""

    @beta_tool
    def run_sql(query: str) -> str:
        """Run a read-only SQL query against the McFL league database.

        Args:
            query: A single SQLite SELECT statement.
        """
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            cursor = con.execute(query)
            columns = [d[0] for d in cursor.description or []]
            rows = [[_finite(v) for v in r] for r in cursor.fetchmany(MAX_ROWS)]
            capture.queries.append({"sql": query, "columns": columns, "rows": rows})
            return json.dumps({"columns": columns, "rows": rows,
                               "truncated": len(rows) == MAX_ROWS}, default=str)
        except sqlite3.Error as exc:
            # Handed back, not raised: a wrong column name is recoverable, and
            # the model fixes it the same way a person would.
            capture.queries.append({"sql": query, "error": str(exc)})
            return f"SQL error: {exc}"
        finally:
            con.close()

    @beta_tool
    def make_chart(title: str, kind: str, labels: list[str],
                   values: list[float], y_label: str = "") -> str:
        """Render a chart of query results and attach it to the answer.

        Args:
            title: Chart title.
            kind: One of "bar", "barh", or "line".
            labels: Category labels (x axis, or y axis for "barh").
            values: One numeric value per label.
            y_label: Optional axis label for the values.
        """
        if kind not in ("bar", "barh", "line"):
            return f"Unsupported chart kind {kind!r} - use bar, barh or line."
        if len(labels) != len(values):
            return (f"labels and values must be the same length "
                    f"({len(labels)} vs {len(values)}).")
        if not labels:
            return "Nothing to chart - labels is empty."

        # Imported here, not at module import: matplotlib is a notebook
        # dependency and the API should not fail to boot without it.
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        chart_id = uuid.uuid4().hex[:12]
        chart_dir.mkdir(parents=True, exist_ok=True)
        path = chart_dir / f"{chart_id}.png"

        fig, ax = plt.subplots(figsize=(8, 4.5), dpi=140)
        if kind == "line":
            ax.plot(labels, values, marker="o")
        elif kind == "barh":
            ax.barh(labels, values)
            ax.invert_yaxis()
        else:
            ax.bar(labels, values)
            if max(len(str(x)) for x in labels) > 6:
                plt.setp(ax.get_xticklabels(), rotation=45, ha="right")
        ax.set_title(title)
        if y_label:
            ax.set_ylabel(y_label) if kind != "barh" else ax.set_xlabel(y_label)
        fig.tight_layout()
        fig.savefig(path)
        plt.close(fig)

        capture.charts.append({"id": chart_id, "title": title, "path": str(path)})
        return f"Chart created: {chart_id} ({title})"

    return [run_sql, make_chart]


def ask(question: str, *, client: Anthropic | None = None,
        db: Path | None = None, chart_dir: Path | None = None) -> dict:
    """Answer one question. Returns the prose, the SQL behind it, and charts."""
    path = db or _db_path()
    charts_to = chart_dir or (path.parent / "charts")
    capture = Capture()
    api = client or Anthropic()

    system = [{
        "type": "text",
        # Identical on every request, so it is worth caching: the schema and
        # conventions are most of the input tokens and none of the variation.
        "text": f"You are McFL-Bot, the fantasy league's analyst.\n\n"
                f"## Database schema\n\n{schema_digest(path)}\n\n{CONVENTIONS}",
        "cache_control": {"type": "ephemeral"},
    }]

    runner = api.beta.messages.tool_runner(
        model=MODEL,
        max_tokens=8000,
        system=system,
        # Thinking cannot be switched off on this model - it 400s at every
        # effort level - so effort is the only lever, and output tokens are
        # ~80% of the bill once the schema is cached. `low` roughly halves the
        # cost of a question for a task that is mostly "write SQL against a
        # schema you were handed".
        output_config={"effort": EFFORT},
        tools=_build_tools(capture, charts_to, path),
        messages=[{"role": "user", "content": question}],
    )

    answer, turns = "", 0
    usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
    for message in runner:
        turns += 1
        if turns > MAX_TOOL_TURNS:
            break
        answer = "".join(b.text for b in message.content if b.type == "text") or answer
        # Accumulated across turns, because the bill is per turn and a question
        # that needed four queries costs four times what the estimate assumed.
        u = getattr(message, "usage", None)
        if u is not None:
            usage["input"] += getattr(u, "input_tokens", 0) or 0
            usage["output"] += getattr(u, "output_tokens", 0) or 0
            usage["cache_read"] += getattr(u, "cache_read_input_tokens", 0) or 0
            usage["cache_write"] += getattr(u, "cache_creation_input_tokens", 0) or 0

    return {"question": question, "answer": answer, "turns": turns,
            "queries": capture.queries, "charts": capture.charts, "usage": usage}


# --- answer permalinks -------------------------------------------------------
#
# Every answer gets its own URL so it can be pasted into the league's iMessage
# group, where the preview card renders the headline and the chart inline.
# Apple's crawler fetches that page with no cookies and no session, so the page
# has to be readable without signing in - which is why the id is 128 bits of
# randomness rather than a counter. Not secret, but not enumerable: the
# "anyone with the link" model.

ANSWERS_TABLE = """
CREATE TABLE IF NOT EXISTS bot_answers (
    id          TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL,
    question    TEXT NOT NULL,
    answer      TEXT NOT NULL,
    queries     TEXT NOT NULL,
    charts      TEXT NOT NULL
)
"""


def new_answer_id() -> str:
    """128 bits, URL-safe. Guessing one is not a realistic attack."""
    return secrets.token_urlsafe(16)


def save_answer(result: dict, *, db: Path | None = None) -> str:
    """Persist one answer and return its permalink id."""
    path = db or _db_path()
    answer_id = result.get("id") or new_answer_id()
    con = sqlite3.connect(path)
    try:
        con.execute(ANSWERS_TABLE)
        con.execute(
            "INSERT OR REPLACE INTO bot_answers "
            "(id, created_at, question, answer, queries, charts) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (answer_id, datetime.now(timezone.utc).isoformat(),
             result["question"], result["answer"],
             json.dumps(result["queries"], default=str),
             json.dumps(result["charts"], default=str)),
        )
        con.commit()
    finally:
        con.close()
    return answer_id


def load_answer(answer_id: str, *, db: Path | None = None) -> dict | None:
    """One stored answer, or None. Read-only, like everything else here."""
    path = db or _db_path()
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        row = con.execute(
            "SELECT id, created_at, question, answer, queries, charts "
            "FROM bot_answers WHERE id = ?", (answer_id,)).fetchone()
    except sqlite3.Error:
        return None  # table not created yet - no answers have been stored
    finally:
        con.close()
    if row is None:
        return None
    return {"id": row[0], "created_at": row[1], "question": row[2],
            "answer": row[3], "queries": json.loads(row[4]),
            "charts": json.loads(row[5])}


# --- archive stats, for the tabs --------------------------------------------
#
# The bot answers questions someone thought to ask. These are the numbers worth
# showing before anyone asks anything - and they cost a few milliseconds of SQL
# rather than a model call, so the landing page is free to render them.

def archive_stats(db: Path | None = None) -> dict:
    """Season scoring and all-time franchise records for one league."""
    path = db or _db_path()
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        if not con.execute("SELECT name FROM sqlite_master WHERE type='table' "
                           "AND name='team_weeks'").fetchone():
            return {"available": False}

        # Points per team per *played* week, so a 14-week season and a 15-week
        # one compare, and an in-progress season is not dragged down by the
        # weeks it has not played yet.
        scoring = [dict(r) for r in con.execute("""
            SELECT tw.year,
                   ROUND(AVG(tw.score), 1)        AS avg_score,
                   COUNT(*)                       AS team_weeks,
                   COUNT(DISTINCT tw.team_id)     AS teams
            FROM team_weeks tw
            WHERE tw.league_id = ? AND tw.outcome IN ('W','L','T') AND tw.is_playoff = 0
            GROUP BY tw.year ORDER BY tw.year
        """, (MCFL_LEAGUE_ID,))]
        for r in scoring:
            r["ppr"] = r["year"] >= PPR_FROM_SEASON
            r["format"] = "PPR" if r["ppr"] else "Standard"

        # Franchises are keyed on team_id, which survives the renames; the name
        # shown is the most recent one they used.
        franchises = [dict(r) for r in con.execute("""
            WITH latest AS (
                SELECT team_id, team_name,
                       ROW_NUMBER() OVER (PARTITION BY team_id ORDER BY year DESC) AS rn
                FROM teams WHERE league_id = ?
            ),
            sized AS (
                SELECT year, COUNT(*) AS teams FROM teams
                WHERE league_id = ? GROUP BY year
            )
            SELECT t.team_id,
                   l.team_name                                   AS name,
                   COUNT(*)                                      AS seasons,
                   SUM(t.wins)                                   AS wins,
                   SUM(t.losses)                                 AS losses,
                   SUM(t.ties)                                   AS ties,
                   SUM(CASE WHEN t.final_standing = 1 THEN 1 ELSE 0 END)          AS titles,
                   SUM(CASE WHEN t.final_standing = s.teams THEN 1 ELSE 0 END)    AS last_places,
                   ROUND(SUM(t.points_for) * 1.0 /
                         NULLIF(SUM(t.wins + t.losses + t.ties), 0), 1)           AS ppg
            FROM teams t
            JOIN latest l ON l.team_id = t.team_id AND l.rn = 1
            JOIN sized  s ON s.year = t.year
            WHERE t.league_id = ? AND (t.wins + t.losses + t.ties) > 0
            GROUP BY t.team_id ORDER BY 1
        """, (MCFL_LEAGUE_ID, MCFL_LEAGUE_ID, MCFL_LEAGUE_ID))]

        for f in franchises:
            games = (f["wins"] or 0) + (f["losses"] or 0) + (f["ties"] or 0)
            # Ties count a half, which is the only reading that keeps a 0-5-1
            # season from scoring the same as 0-6.
            f["win_pct"] = round(((f["wins"] or 0) + 0.5 * (f["ties"] or 0)) / games, 3) \
                if games else 0.0
            f["games"] = games

        # Every team-season, which is what the Seasons view filters down.
        standings = [dict(r) for r in con.execute("""
            WITH sized AS (
                SELECT year, COUNT(*) AS teams FROM teams
                WHERE league_id = ? GROUP BY year
            )
            SELECT t.year, t.team_id, t.team_name AS name, t.owner_id,
                   t.wins, t.losses, t.ties,
                   t.points_for, t.points_against, t.final_standing,
                   s.teams AS league_size
            FROM teams t JOIN sized s ON s.year = t.year
            WHERE t.league_id = ? AND (t.wins + t.losses + t.ties) > 0
            ORDER BY t.year DESC, t.final_standing
        """, (MCFL_LEAGUE_ID, MCFL_LEAGUE_ID))]

        for r in standings:
            games = (r["wins"] or 0) + (r["losses"] or 0) + (r["ties"] or 0)
            r["win_pct"] = round(((r["wins"] or 0) + 0.5 * (r["ties"] or 0)) / games, 3) \
                if games else 0.0
            # Falls back to the slot when the owner is unknown, so a database
            # that has not been re-pulled still groups sanely rather than
            # collapsing every nameless team into one franchise.
            r["owner_key"] = (OWNER_OVERRIDES.get((r["year"], r["team_id"]))
                              or r["owner_id"] or f"team:{r['team_id']}")

        # The label for each franchise: the most recent name that manager used.
        latest = {}
        for r in sorted(standings, key=lambda r: -r["year"]):
            latest.setdefault(r["owner_key"], r["name"])
        for r in standings:
            r["franchise"] = latest[r["owner_key"]]

        # Luck: wins you'd expect from your scores, against wins you got.
        #
        # Head-to-head records conflate scoring with the schedule - a team can
        # outscore the league all year and lose to whoever happened to be hot.
        # Expected wins fixes the schedule by asking, each week, what fraction
        # of the league you outscored ("all-play"). The gap between that and
        # the real record is the part of a season nobody controls.
        weeks = con.execute("""
            SELECT year, week, team_id, score, outcome FROM team_weeks
            WHERE league_id = ? AND is_playoff = 0 AND outcome IN ('W','L','T')
        """, (MCFL_LEAGUE_ID,)).fetchall()

        by_week: dict = {}
        for w in weeks:
            by_week.setdefault((w["year"], w["week"]), []).append(w)

        expected: dict = {}
        for (year, _), rows_ in by_week.items():
            n = len(rows_)
            if n < 2:
                continue
            for r in rows_:
                beat = sum(1 for o in rows_
                           if o["team_id"] != r["team_id"] and r["score"] > o["score"])
                tied = sum(0.5 for o in rows_
                           if o["team_id"] != r["team_id"] and r["score"] == o["score"])
                e = expected.setdefault((year, r["team_id"]), {"exp": 0.0, "act": 0.0, "n": 0})
                e["exp"] += (beat + tied) / (n - 1)
                e["act"] += 1.0 if r["outcome"] == "W" else 0.5 if r["outcome"] == "T" else 0.0
                e["n"] += 1

        name_of = {(r["year"], r["team_id"]): r["franchise"] for r in standings}
        luck = [{
            "year": y, "team_id": tid,
            "franchise": name_of.get((y, tid)),
            "expected": round(v["exp"], 2),
            "actual": round(v["act"], 2),
            "diff": round(v["act"] - v["exp"], 2),
            "games": v["n"],
        } for (y, tid), v in expected.items() if v["n"] >= 5 and name_of.get((y, tid))]

        return {
            "available": True,
            "seasons": len(scoring),
            "ppr_from": PPR_FROM_SEASON,
            "luck": sorted(luck, key=lambda r: -r["diff"]),
            "scoring": scoring,
            "standings": standings,
            "franchises": sorted(franchises, key=lambda f: -f["win_pct"]),
        }
    finally:
        con.close()


# --- draft analysis, across the whole archive --------------------------------

_DRAFT_CACHE: dict = {}


def _db_fingerprint(path: Path) -> tuple:
    """mtime and size, so the cache drops the moment the database is replaced."""
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return (0, 0)


def draft_analysis(engine=None, db: Path | None = None) -> dict:
    """Every drafted pick in league history, with the value it returned.

    The notebook figures this replaces were a single season rendered to PNG.
    Serving the picks themselves instead lets the page draw any window of
    seasons, and lets someone hover a dot and find out who it was.

    VORP comes from `src/analysis.load_draft_season`, which sets replacement
    level from *that season's* league size - this league has run anywhere from
    eight to fourteen teams, and grading a 2010 draft against a fourteen-team
    baseline would inflate every pick in it and hand an all-time leaderboard to
    whoever played the most small-league seasons.

    Cached on the database's mtime and size: it is ~2,800 picks over eighteen
    seasons of pandas, which is too slow to redo on every page load and
    instantly stale the moment the file is replaced.
    """
    from sqlalchemy import create_engine

    from src.analysis import _Ctx, load_draft_season

    path = db or _db_path()
    key = _db_fingerprint(path)
    if _DRAFT_CACHE.get("key") == key:
        return _DRAFT_CACHE["value"]

    # A league-scoped context, not a bare engine: every join in the draft query
    # is filtered on league_id, and a context without one matches nothing and
    # returns an empty frame for every season rather than failing.
    base = engine or create_engine(f"sqlite:///{path}")
    ctx = _Ctx(base, MCFL_LEAGUE_ID)
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute(
            "SELECT year, team_id, team_name, owner_id FROM teams WHERE league_id = ?",
            (MCFL_LEAGUE_ID,)).fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        con.close()

    owner_of, latest = {}, {}
    for r in sorted(rows, key=lambda r: -r["year"]):
        key_ = (OWNER_OVERRIDES.get((r["year"], r["team_id"]))
                or r["owner_id"] or f"team:{r['team_id']}")
        owner_of[(r["year"], r["team_id"])] = key_
        latest.setdefault(key_, r["team_name"])

    years = sorted({r["year"] for r in rows})
    picks = []
    for year in years:
        try:
            df = load_draft_season(ctx, year)
        except Exception:                      # a season missing a table is not fatal
            continue
        if df is None or df.empty:
            continue
        for rec in df.to_dict("records"):
            owner = owner_of.get((year, rec.get("team_id")))
            vorp = rec.get("vorp")
            if vorp is None or (isinstance(vorp, float) and not math.isfinite(vorp)):
                continue
            picks.append({
                "year": year,
                "pick": int(rec["pick"]) if rec.get("pick") is not None else None,
                "round": int(rec["round"]) if rec.get("round") is not None else None,
                "player": rec.get("player_name"),
                "position": rec.get("position"),
                "franchise": latest.get(owner) or rec.get("team_name"),
                "vorp": round(float(vorp), 1),
                "points": round(float(rec.get("points") or 0), 1),
                "adp": (round(float(rec["adp"]), 1)
                        if rec.get("adp") is not None and math.isfinite(rec["adp"] or float("nan"))
                        else None),
                "standing": rec.get("final_standing"),
            })

    # Positional value, measured at starter depth.
    #
    # Averaging VORP over *every* drafted player at a position does not compare
    # positions, it compares how deep people draft them: 680 drafted receivers
    # are mostly unstartable and drag the mean to zero, while nearly every
    # drafted kicker is a starter. Taking the top `starters` at each position
    # in each season - where starters is that league size times the lineup
    # requirement - measures all six over the same slice of their own pool.
    #
    # Returned per (year, position) so the page can still filter by season.
    need = {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "K": 1, "DST": 1, "D/ST": 1}
    teams_by_year = {}
    for r in rows:
        teams_by_year[r["year"]] = teams_by_year.get(r["year"], 0) + 1

    grouped: dict = {}
    for p_ in picks:
        if p_["position"]:
            grouped.setdefault((p_["year"], p_["position"]), []).append(p_["vorp"])

    depth = []
    for (year, pos), vals in grouped.items():
        starters = max(1, round(need.get(pos, 1) * teams_by_year.get(year, 12)))
        top = sorted(vals, reverse=True)[:starters]
        depth.append({
            "year": year, "position": pos,
            "starters": starters,
            "drafted": len(vals),
            "mean_vorp": round(sum(top) / len(top), 1),
            "counted": len(top),
        })

    out = {"available": bool(picks), "years": years, "picks": picks,
           "position_depth": sorted(depth, key=lambda d: (d["year"], d["position"]))}
    _DRAFT_CACHE.update(key=key, value=out)
    return out
