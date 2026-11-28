"""Reaching seasons ESPN has moved off the current endpoint.

A league's recent seasons live at `/seasons/{year}/segments/0/leagues/{id}`.
Older ones are served only from `/leagueHistory/{id}?seasonId={year}`, and the
modern path 404s for them. Asking only the modern path therefore reports a
league as having begun whenever ESPN last migrated it, which from the caller's
side is indistinguishable from the league not existing yet - the real league
this was found on has seasons before the earliest one the pull could see.

The two endpoints also disagree about shape: `leagueHistory` answers with a
one-element list where the other answers with an object.
"""
import pytest

from src.espn_draft import EspnAuthError, EspnCredentials, EspnUnavailable
from src import espn_history

CREDS = EspnCredentials(swid="{AAAAAAAA-1111-2222-3333-444444444444}", espn_s2="x",
                        league_id="780575")
LEAGUE = "780575"


class FakeResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


@pytest.fixture
def calls(monkeypatch):
    """Record every outbound URL, and reply from a per-URL script."""
    seen = []
    script = {}

    def fake_fetch(creds, url, params, headers):
        seen.append((url, dict(params or {})))
        for fragment, response in script.items():
            if fragment in url:
                return response
        return FakeResponse(404)

    monkeypatch.setattr(espn_history, "_fetch", fake_fetch)
    return seen, script


class TestHistoricalFallback:
    def test_a_modern_season_costs_one_request(self, calls):
        seen, script = calls
        script["/seasons/2025/"] = FakeResponse(200, {"teams": [{"id": 1}]})
        out = espn_history._get(CREDS, LEAGUE, 2025, "mTeam")
        assert out == {"teams": [{"id": 1}]}
        assert len(seen) == 1, "a season that works must not also hit the fallback"

    def test_a_migrated_season_falls_back_and_is_unwrapped(self, calls):
        seen, script = calls
        script["/seasons/2016/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(200, [{"teams": [{"id": 7}]}])
        out = espn_history._get(CREDS, LEAGUE, 2016, "mTeam")
        assert out == {"teams": [{"id": 7}]}, "the list wrapper must be unwrapped"
        assert len(seen) == 2
        assert seen[1][1]["seasonId"] == 2016, "leagueHistory selects the season by param"

    def test_a_season_missing_from_both_is_not_an_error(self, calls):
        seen, script = calls
        script["/seasons/2011/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(404)
        assert espn_history._get(CREDS, LEAGUE, 2011, "mTeam") == {}

    def test_an_empty_history_list_is_not_an_index_error(self, calls):
        _, script = calls
        script["/seasons/2011/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(200, [])
        assert espn_history._get(CREDS, LEAGUE, 2011, "mTeam") == {}

    def test_a_401_on_the_modern_path_still_falls_back(self, calls):
        """ESPN answers 401 - not 404 - for some migrated seasons.

        For this league that is exactly 2018 and 2019, both of which
        `leagueHistory` serves perfectly well. Treating the 401 as an auth
        failure dropped both seasons from every pull, and `available_seasons`
        hid it: one good season proves the cookies work, so the 401s were
        swallowed as "the league did not exist yet". 2018 is the only season
        in league history with a 0-6 start in it.
        """
        seen, script = calls
        script["/seasons/2018/"] = FakeResponse(401)
        script["/leagueHistory/"] = FakeResponse(200, [{"teams": [{"id": 3}]}])
        assert espn_history._get(CREDS, LEAGUE, 2018, "mTeam") == {"teams": [{"id": 3}]}
        assert len(seen) == 2

    def test_bad_cookies_raise_once_the_fallback_also_rejects(self, calls):
        """The cost of the fix: genuinely bad cookies now spend two requests.

        Worth it - a wasted request on a sign-in that was going to fail anyway
        is cheaper than silently losing two seasons of league history.
        """
        seen, script = calls
        script["/seasons/2016/"] = FakeResponse(401)
        script["/leagueHistory/"] = FakeResponse(401)
        with pytest.raises(EspnAuthError):
            espn_history._get(CREDS, LEAGUE, 2016, "mTeam")
        assert len(seen) == 2

    def test_auth_failure_on_the_fallback_still_raises(self, calls):
        _, script = calls
        script["/seasons/2016/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(403)
        with pytest.raises(EspnAuthError):
            espn_history._get(CREDS, LEAGUE, 2016, "mTeam")

    def test_a_server_error_is_unavailable_not_a_missing_season(self, calls):
        _, script = calls
        script["/seasons/2016/"] = FakeResponse(500)
        with pytest.raises(EspnUnavailable):
            espn_history._get(CREDS, LEAGUE, 2016, "mTeam")


class TestAvailableSeasons:
    def test_seasons_found_only_via_history_are_reported(self, calls):
        """The whole point: a league whose early years have been migrated must
        not be reported as having started later than it did."""
        _, script = calls
        script["/seasons/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(200, [{"teams": [{"id": 1}]}])
        found = espn_history.available_seasons(CREDS, LEAGUE, range(2016, 2019))
        assert found == [2016, 2017, 2018]

    def test_a_year_with_no_teams_either_way_is_skipped(self, calls):
        _, script = calls
        script["/seasons/"] = FakeResponse(404)
        script["/leagueHistory/"] = FakeResponse(200, [{"teams": []}])
        assert espn_history.available_seasons(CREDS, LEAGUE, range(2016, 2019)) == []


class TestAuthFailureIsNotAlwaysAuthFailure:
    """ESPN answers 401 for a season your league never had.

    You hold no membership in a league-season that never happened, so "you
    weren't in this league in 2010" and "these cookies are bad" arrive as the
    same status code. Treating the first as the second meant widening the probe
    range from 2020 to 2010 aborted every pull with "ESPN rejected these
    credentials" - against credentials that worked perfectly for 2020-2025.
    """

    def _by_year(self, monkeypatch, table):
        seen = []

        def fake_get(creds, league_id, year, view, headers=None):
            seen.append(year)
            outcome = table.get(year, "missing")
            if outcome == "auth":
                raise EspnAuthError("nope")
            if outcome == "down":
                raise EspnUnavailable("nope")
            if outcome == "missing":
                return {}
            return {"teams": [{"id": 1}]}

        monkeypatch.setattr(espn_history, "_get", fake_get)
        return seen

    def test_early_years_that_401_do_not_abort_the_probe(self, monkeypatch):
        table = {y: "auth" for y in range(2010, 2020)}
        table.update({y: "ok" for y in range(2020, 2026)})
        self._by_year(monkeypatch, table)
        assert espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026)) == \
            list(range(2020, 2026))

    def test_dead_cookies_still_raise(self, monkeypatch):
        """Nothing succeeded, so the 401s really were about the credentials."""
        table = {y: "auth" for y in range(2010, 2026)}
        self._by_year(monkeypatch, table)
        with pytest.raises(EspnAuthError):
            espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026))

    def test_newest_season_is_probed_first(self, monkeypatch):
        """So a genuine auth failure is disproved on the first request rather
        than after sixteen."""
        seen = self._by_year(monkeypatch, {y: "ok" for y in range(2010, 2026)})
        espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026))
        assert seen[0] == 2025
        assert seen == sorted(seen, reverse=True)

    def test_a_league_with_no_seasons_at_all_is_empty_not_an_error(self, monkeypatch):
        self._by_year(monkeypatch, {y: "missing" for y in range(2010, 2026)})
        assert espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026)) == []

    def test_transient_outages_are_not_mistaken_for_dead_cookies(self, monkeypatch):
        self._by_year(monkeypatch, {y: "down" for y in range(2010, 2026)})
        assert espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026)) == []

    def test_results_come_back_in_ascending_order(self, monkeypatch):
        table = {y: "auth" for y in range(2010, 2018)}
        table.update({y: "ok" for y in range(2018, 2026)})
        self._by_year(monkeypatch, table)
        out = espn_history.available_seasons(CREDS, LEAGUE, range(2010, 2026))
        assert out == sorted(out), "callers store seasons in order"


def _matchup(week, home_id, home_pts, away_id, away_pts, winner):
    return {"matchupPeriodId": week,
            "home": {"teamId": home_id, "totalPoints": home_pts},
            "away": {"teamId": away_id, "totalPoints": away_pts},
            "winner": winner}


class TestTeamWeeksFrame:
    """Week-by-week results - the thing season totals cannot answer."""

    def _payload(self, schedule, regular_weeks=14):
        return {"schedule": schedule,
                "settings": {"scheduleSettings": {"matchupPeriodCount": regular_weeks}}}

    def test_one_matchup_becomes_a_row_for_each_side(self):
        df = espn_history._team_weeks_frame(
            self._payload([_matchup(1, 11, 104.0, 8, 85.0, "HOME")]), LEAGUE, 2018)
        assert len(df) == 2
        home = df[df.team_id == 11].iloc[0]
        away = df[df.team_id == 8].iloc[0]
        assert (home.outcome, away.outcome) == ("W", "L")
        assert home.opponent_id == 8 and home.opponent_score == 85.0

    def test_a_tie_is_a_tie_for_both_sides(self):
        df = espn_history._team_weeks_frame(
            self._payload([_matchup(5, 1, 90.0, 2, 90.0, "TIE")]), LEAGUE, 2021)
        assert set(df.outcome) == {"T"}

    def test_an_unplayed_week_is_U_not_a_loss(self):
        """An in-progress season must not read as a losing streak."""
        df = espn_history._team_weeks_frame(
            self._payload([_matchup(7, 1, 0.0, 2, 0.0, "UNDECIDED")]), LEAGUE, 2026)
        assert set(df.outcome) == {"U"}

    def test_weeks_past_the_regular_season_are_flagged_as_playoffs(self):
        """The boundary moves - 14 weeks some years, 15 in others."""
        df = espn_history._team_weeks_frame(
            self._payload([_matchup(14, 1, 100.0, 2, 90.0, "HOME"),
                           _matchup(15, 1, 100.0, 2, 90.0, "HOME")]), LEAGUE, 2018)
        assert set(df[df.week == 14].is_playoff) == {0}
        assert set(df[df.week == 15].is_playoff) == {1}

    def test_a_bye_is_not_a_game(self):
        """An odd team count leaves one side absent - nobody played."""
        df = espn_history._team_weeks_frame(
            self._payload([{"matchupPeriodId": 3, "home": {"teamId": 1, "totalPoints": 90.0},
                            "away": {}, "winner": "UNDECIDED"}]), LEAGUE, 2015)
        assert df.empty

    def test_no_settings_leaves_the_playoff_flag_unknown(self):
        """Better an honest null than a guessed boundary."""
        df = espn_history._team_weeks_frame(
            {"schedule": [_matchup(1, 1, 100.0, 2, 90.0, "HOME")]}, LEAGUE, 2018)
        assert df.is_playoff.isna().all()
