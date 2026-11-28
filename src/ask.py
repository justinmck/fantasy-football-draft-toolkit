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
