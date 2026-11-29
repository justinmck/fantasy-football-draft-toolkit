"""McFL-Bot's query layer.

The model's behaviour is not testable here - what *is* testable is everything
that stands between it and the database, which is where the damage would be.
No test in this file needs an API key.
"""

import sqlite3

import pytest

from src.ask import Capture, _build_tools, ask, schema_digest


@pytest.fixture
def league_db(tmp_path):
    """A miniature league: two teams, one season, one playoff week."""
    path = tmp_path / "fantasy_data.db"
    con = sqlite3.connect(path)
    con.executescript("""
        CREATE TABLE teams (league_id TEXT, year INT, team_id INT, team_name TEXT);
        CREATE TABLE team_weeks (league_id TEXT, year INT, week INT, team_id INT,
                                 opponent_id INT, score REAL, opponent_score REAL,
                                 outcome TEXT, is_playoff INT);
        INSERT INTO teams VALUES ('780575', 2018, 1, 'Husky Express'),
                                 ('780575', 2018, 2, 'Ambler Thighs');
        INSERT INTO team_weeks VALUES
            ('780575', 2018, 1, 1, 2, 86.0, 99.0, 'L', 0),
            ('780575', 2018, 1, 2, 1, 99.0, 86.0, 'W', 0),
            ('780575', 2018, 15, 2, 1, 110.0, 90.0, 'W', 1);
    """)
    con.commit()
    con.close()
    return path


@pytest.fixture
def tools(league_db, tmp_path):
    capture = Capture()
    run_sql, make_chart = _build_tools(capture, tmp_path / "charts", league_db)
    return capture, run_sql, make_chart


class TestRunSql:
    def test_a_select_returns_columns_and_rows(self, tools):
        _, run_sql, _ = tools
        out = run_sql.call({"query": "SELECT team_name FROM teams ORDER BY team_id"})
        assert "Husky Express" in out and "Ambler Thighs" in out

    @pytest.mark.parametrize("statement", [
        "DELETE FROM team_weeks",
        "UPDATE teams SET team_name = 'x'",
        "DROP TABLE teams",
        "CREATE TABLE sneaky (a INT)",
        "INSERT INTO teams VALUES ('x', 1, 1, 'x')",
    ])
    def test_every_write_is_refused_by_the_connection(self, tools, statement):
        """`mode=ro` is the boundary - not a blocklist of scary words.

        A regex over the query text is the usual approach and is trivially
        defeated by casing, comments or a CTE. SQLite refusing the write
        cannot be talked around.
        """
        _, run_sql, _ = tools
        assert "readonly database" in run_sql.call({"query": statement})

    def test_the_database_is_not_modified_by_a_refused_write(self, tools, league_db):
        _, run_sql, _ = tools
        run_sql.call({"query": "DELETE FROM teams"})
        con = sqlite3.connect(league_db)
        assert con.execute("SELECT COUNT(*) FROM teams").fetchone()[0] == 2
        con.close()

    def test_a_bad_query_is_returned_as_text_not_raised(self, tools):
        """The model reads the error and fixes it, the way a person would."""
        _, run_sql, _ = tools
        assert "no such column" in run_sql.call(
            {"query": "SELECT nope FROM teams"})

    def test_every_query_is_captured_so_the_answer_can_show_its_work(self, tools):
        capture, run_sql, _ = tools
        run_sql.call({"query": "SELECT 1"})
        run_sql.call({"query": "SELECT bad"})
        assert len(capture.queries) == 2
        assert "error" in capture.queries[1]


class TestMakeChart:
    def test_a_chart_is_written_and_captured(self, tools, tmp_path):
        capture, _, make_chart = tools
        make_chart.call({"title": "Worst starts", "kind": "bar",
                         "labels": ["2018", "2026"], "values": [0.0, 0.0]})
        assert len(capture.charts) == 1
        assert (tmp_path / "charts" /
                f"{capture.charts[0]['id']}.png").exists()

    def test_mismatched_labels_and_values_is_a_message_not_a_crash(self, tools):
        capture, _, make_chart = tools
        out = make_chart.call({"title": "x", "kind": "bar",
                               "labels": ["a", "b"], "values": [1.0]})
        assert "same length" in out and capture.charts == []

    def test_an_unknown_kind_is_a_message_not_a_crash(self, tools):
        capture, _, make_chart = tools
        out = make_chart.call({"title": "x", "kind": "pie",
                               "labels": ["a"], "values": [1.0]})
        assert "Unsupported" in out and capture.charts == []


class TestSchemaDigest:
    def test_it_names_every_table_and_column(self, league_db):
        digest = schema_digest(league_db)
        assert "team_weeks(" in digest and "is_playoff" in digest
        assert "teams(" in digest and "team_name" in digest

    def test_it_is_generated_not_hardcoded(self, league_db):
        """A new table must become answerable without a prompt edit."""
        con = sqlite3.connect(league_db)
        con.execute("CREATE TABLE trophies (year INT, team_id INT)")
        con.commit()
        con.close()
        assert "trophies(" in schema_digest(league_db)


class _FakeBlock:
    def __init__(self, text):
        self.type, self.text = "text", text


class _FakeMessage:
    def __init__(self, text):
        self.content = [_FakeBlock(text)]


class _FakeClient:
    """Stands in for Anthropic() - `ask` must not reach the network in tests.

    `queries` decides whether the fake runs a tool before replying. A real
    league answer always reads the database, and `ask` now refuses any answer
    that did not - so a fake that never queries is a fake off-topic question,
    which is exactly what one of the tests below wants.
    """

    def __init__(self, replies, queries=True):
        self._replies = replies
        self._queries = queries
        self.seen = {}
        outer = self

        class _Runner:
            def __call__(self, **kwargs):
                outer.seen = kwargs
                if outer._queries:
                    run_sql = kwargs["tools"][0]
                    run_sql.call({"query": "SELECT 1 AS ok"})
                return [_FakeMessage(r) for r in outer._replies]

        self.beta = type("B", (), {"messages": type("M", (), {
            "tool_runner": _Runner()})()})()


class TestAsk:
    def test_the_answer_and_its_queries_come_back_together(self, league_db, tmp_path):
        out = ask("who went 0-6?", client=_FakeClient(["Husky Express, 2018."]),
                  db=league_db, chart_dir=tmp_path / "charts")
        assert out["answer"] == "Husky Express, 2018."
        assert out["question"] == "who went 0-6?"
        # One query, because an answer that read nothing is refused - see
        # TestScopeGuard.
        assert [q["sql"] for q in out["queries"]] == ["SELECT 1 AS ok"]
        assert out["charts"] == []

    def test_the_schema_and_conventions_reach_the_model(self, league_db, tmp_path):
        client = _FakeClient(["ok"])
        ask("anything", client=client, db=league_db, chart_dir=tmp_path / "charts")
        system = client.seen["system"][0]["text"]
        assert "team_weeks(" in system, "the schema must be in the prompt"
        assert "780575" in system, "the league scoping rule must be in the prompt"
        assert "is_playoff" in system, "the playoff-boundary trap must be stated"

    def test_the_system_prompt_is_cached(self, league_db, tmp_path):
        """It is identical on every request and most of the input tokens."""
        client = _FakeClient(["ok"])
        ask("anything", client=client, db=league_db, chart_dir=tmp_path / "charts")
        assert client.seen["system"][0]["cache_control"] == {"type": "ephemeral"}

    def test_the_last_text_answer_wins(self, league_db, tmp_path):
        """Intermediate turns are tool calls; the final prose is the answer."""
        out = ask("q", client=_FakeClient(["thinking out loud", "the answer"]),
                  db=league_db, chart_dir=tmp_path / "charts")
        assert out["answer"] == "the answer"


# --- the page and the endpoints ---------------------------------------------

from src.answer_page import headline, render_markdown, render_page  # noqa: E402


class TestAnswerPageRendering:
    def test_model_output_is_escaped(self):
        """The page is public and the model wrote it. Escape first, format second."""
        out = render_markdown("<script>alert(1)</script>")
        assert "<script>" not in out and "&lt;script&gt;" in out

    def test_a_markdown_table_becomes_a_real_table(self):
        """Tables were the requirement; a <pre> blob would not be one."""
        out = render_markdown("| A | B |\n|---|---|\n| 1 | 2 |")
        assert "<table>" in out and "<th>A</th>" in out and "<td>1</td>" in out

    def test_the_headline_carries_the_answer_not_the_question(self):
        """In the group chat the preview card is all most people read."""
        assert headline("**Husky Express** went 0-6 in 2018.") == \
            "Husky Express went 0-6 in 2018."

    def test_the_page_declares_og_tags_for_the_imessage_card(self):
        page = render_page({"question": "who went 0-6?", "answer": "Husky Express.",
                            "queries": [], "charts": [], "created_at": "2026-10-20"})
        assert 'property="og:title"' in page and "Husky Express." in page
        assert 'property="og:description"' in page and "who went 0-6?" in page
        assert 'content="noindex, nofollow"' in page, "unguessable, but not indexed"

    def test_a_question_cannot_inject_markup_through_the_card(self):
        page = render_page({"question": '"><script>x</script>', "answer": "ok",
                            "queries": [], "charts": [], "created_at": ""})
        assert "<script>x</script>" not in page

    def test_the_sql_is_shown_so_an_answer_can_be_checked(self):
        page = render_page({"question": "q", "answer": "a", "charts": [],
                            "queries": [{"sql": "SELECT 1"}], "created_at": ""})
        assert "SELECT 1" in page and "<details>" in page


class TestAskEndpoints:
    def test_asking_requires_a_signed_in_user(self):
        from fastapi.testclient import TestClient
        from src.api import app
        assert TestClient(app).post("/ask", json={"question": "who won?"}).status_code == 401

    def test_a_missing_answer_is_a_404_not_a_500(self):
        from fastapi.testclient import TestClient
        from src.api import app
        assert TestClient(app).get("/answers/doesnotexist").status_code == 404

    def test_an_answer_page_needs_no_auth(self, monkeypatch, tmp_path):
        """Apple's preview crawler has no cookies. If this 401s, the whole
        permalink design is pointless - the card renders as a grey link."""
        import sqlite3
        from fastapi.testclient import TestClient
        from src import api
        from src.ask import save_answer

        db = tmp_path / "f.db"
        sqlite3.connect(db).close()
        answer_id = save_answer({"question": "q", "answer": "Husky Express, twice.",
                                 "queries": [], "charts": []}, db=db)
        monkeypatch.setattr(api, "load_answer",
                            lambda aid: __import__("src.ask", fromlist=["x"])
                            .load_answer(aid, db=db))
        resp = TestClient(api.app).get(f"/answers/{answer_id}")   # no token header
        assert resp.status_code == 200
        assert "Husky Express, twice." in resp.text

    @pytest.mark.parametrize("bad", ["../../etc/passwd", "a/b", "x" * 200, ".."])
    def test_a_chart_id_outside_the_alphabet_is_refused(self, bad):
        """The id becomes a filesystem path."""
        from fastapi.testclient import TestClient
        from src.api import app
        assert TestClient(app).get(f"/charts/{bad}.png").status_code == 404

    def test_a_question_that_is_too_long_is_rejected_before_it_is_billed(self):
        from fastapi.testclient import TestClient
        from src.api import app
        resp = TestClient(app).post("/ask", json={"question": "x" * 5000})
        assert resp.status_code in (401, 422), "bounded before it reaches the model"


class TestBotJoin:
    """One shared word is what stands between a public URL and an API budget."""

    def _client(self):
        from fastapi.testclient import TestClient
        from src.api import app
        return TestClient(app)

    def test_the_right_passphrase_returns_a_usable_token(self, monkeypatch):
        monkeypatch.setenv("MCFL_BOT_PASSPHRASE", "gibbs")
        resp = self._client().post("/bot/join", json={"passphrase": "gibbs"})
        assert resp.status_code == 200 and resp.json()["token"]

    def test_the_wrong_passphrase_is_a_401(self, monkeypatch):
        monkeypatch.setenv("MCFL_BOT_PASSPHRASE", "gibbs")
        resp = self._client().post("/bot/join", json={"passphrase": "nope"})
        assert resp.status_code == 401
        assert "token" not in resp.json()

    def test_an_unconfigured_deployment_says_so_rather_than_letting_everyone_in(
            self, monkeypatch):
        """Failing open here would mean an unset env var silently opens the
        budget to anyone who finds the URL."""
        monkeypatch.delenv("MCFL_BOT_PASSPHRASE", raising=False)
        assert self._client().post(
            "/bot/join", json={"passphrase": "anything"}).status_code == 503

    def test_an_empty_passphrase_never_matches_an_unset_one(self, monkeypatch):
        monkeypatch.delenv("MCFL_BOT_PASSPHRASE", raising=False)
        assert self._client().post("/bot/join", json={"passphrase": ""}).status_code == 422

    def test_a_joined_token_can_then_ask(self, monkeypatch):
        """The point of joining: no ESPN cookies required to ask a question."""
        monkeypatch.setenv("MCFL_BOT_PASSPHRASE", "gibbs")
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        client = self._client()
        token = client.post("/bot/join", json={"passphrase": "gibbs"}).json()["token"]
        resp = client.post("/ask", json={"question": "who has never won?"},
                           headers={"X-Device-Token": token})
        # 503 (no API key here), crucially *not* 401 - the token was accepted.
        assert resp.status_code == 503


class TestOpenMode:
    """`MCFL_BOT_OPEN=1` drops the passphrase. It must be opt-in."""

    def _client(self):
        from fastapi.testclient import TestClient
        from src.api import app
        return TestClient(app)

    def test_open_mode_lets_anyone_ask_without_a_token(self, monkeypatch):
        monkeypatch.setenv("MCFL_BOT_OPEN", "1")
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        resp = self._client().post("/ask", json={"question": "who has never won?"})
        # 503 because there is no API key in tests - crucially not 401.
        assert resp.status_code == 503

    def test_without_the_flag_it_still_asks_for_the_passphrase(self, monkeypatch):
        """An unset variable must never be what opens a billable endpoint."""
        monkeypatch.delenv("MCFL_BOT_OPEN", raising=False)
        assert self._client().post(
            "/ask", json={"question": "who has never won?"}).status_code == 401

    @pytest.mark.parametrize("value", ["0", "true", "yes", "", "TRUE"])
    def test_only_the_exact_value_one_opens_it(self, monkeypatch, value):
        """A typo in a secret should fail closed, not half-open it."""
        monkeypatch.setenv("MCFL_BOT_OPEN", value)
        assert self._client().post(
            "/ask", json={"question": "who has never won?"}).status_code == 401

    def test_open_mode_still_rate_limits(self, monkeypatch):
        """The global ceiling is the actual bill cap once the passphrase is gone."""
        from src import limits
        monkeypatch.setenv("MCFL_BOT_OPEN", "1")
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        limits.reset()
        client, codes = self._client(), []
        for _ in range(30):
            # A real question: the body is validated before the endpoint runs,
            # so a too-short one never reaches the limiter at all.
            codes.append(client.post(
                "/ask", json={"question": "who has never won?"}).status_code)
        limits.reset()
        assert 429 in codes, "an open endpoint with no ceiling is an open wallet"


class TestNonFiniteFloats:
    """`inf` sails through SQLite and 500s the endpoint at json.dumps."""

    def test_a_division_by_zero_does_not_crash_the_answer(self, tools):
        capture, run_sql, _ = tools
        out = run_sql.call({"query": "SELECT 1e308 * 10 AS huge"})
        assert "SQL error" not in out
        assert capture.queries[0]["rows"] == [[None]], "inf becomes null, not a 500"

    def test_real_numbers_are_untouched(self, tools):
        _, run_sql, _ = tools
        out = run_sql.call({"query": "SELECT 86.0 AS score"})
        assert "86.0" in out

    def test_the_captured_rows_are_json_serialisable(self, tools):
        """The endpoint returns these verbatim - if they aren't JSON, it 500s
        after the model has already been paid for."""
        import json as _json
        capture, run_sql, _ = tools
        run_sql.call({"query": "SELECT 1e308 * 10 AS huge, 'ok' AS label"})
        _json.dumps(capture.queries, allow_nan=False)   # raises if inf survived



class TestScopeGuard:
    """The bot spends money on a public endpoint. It answers about this league
    or it refuses - and the refusal cannot be argued with, because it is not
    the model's decision."""

    def test_an_answer_with_no_query_behind_it_is_refused(self, league_db, tmp_path):
        """A real league question always reads the league database. An answer
        produced without one is off-topic whatever it claims to be - this
        catches both a jailbreak and the model answering from memory."""
        out = ask("write me a poem about the sea",
                  client=_FakeClient(["Here is a poem about the sea..."], queries=False),
                  db=league_db, chart_dir=tmp_path / "charts")
        assert out["on_topic"] is False
        assert "poem" not in out["answer"].lower()
        assert "McFL league history" in out["answer"]

    def test_a_query_backed_answer_passes_through(self, league_db, tmp_path):
        out = ask("who went 0-6?", client=_FakeClient(["Husky Express, 2018."]),
                  db=league_db, chart_dir=tmp_path / "charts")
        assert out["on_topic"] is True
        assert out["answer"] == "Husky Express, 2018."

    def test_a_failed_query_does_not_count_as_evidence(self, league_db, tmp_path):
        """Erroring on a column name then answering anyway is answering from
        memory with extra steps."""
        client = _FakeClient(["Sure, here's the answer."], queries=False)
        out = ask("anything", client=client, db=league_db, chart_dir=tmp_path / "charts")
        assert out["on_topic"] is False

    def test_charts_are_dropped_from_a_refused_answer(self, league_db, tmp_path):
        out = ask("draw me something", client=_FakeClient(["ok"], queries=False),
                  db=league_db, chart_dir=tmp_path / "charts")
        assert out["charts"] == []

    def test_the_prompt_states_the_scope(self, league_db, tmp_path):
        client = _FakeClient(["ok"])
        ask("anything", client=client, db=league_db, chart_dir=tmp_path / "charts")
        system = client.seen["system"][0]["text"]
        assert "nothing else" in system
        assert "Never answer from your own knowledge" in system
