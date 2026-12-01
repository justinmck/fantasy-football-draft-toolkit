"""The roll of champions.

Two things here are easy to get wrong and invisible when you do:

1. The winner of a final is ESPN's recorded outcome, not the larger score.
   Two finals in this archive were reached through semifinals that finished
   level on points and were still recorded as wins.
2. A season whose final has not been played has no champion. ESPN publishes
   `rankCalculatedFinal` all year, so reading the standings instead would
   crown whoever happened to be leading in November.
"""

import sqlite3

import pytest

from src.ask import MCFL_LEAGUE_ID, archive_stats


def _db(tmp_path, team_weeks, teams):
    path = tmp_path / "archive.db"
    con = sqlite3.connect(path)
    con.executescript("""
        CREATE TABLE team_weeks (league_id TEXT, year INT, week INT, team_id INT,
            opponent_id INT, score REAL, opponent_score REAL, outcome TEXT,
            is_playoff INT, playoff_tier TEXT, playoff_round TEXT);
        CREATE TABLE teams (team_id INT, team_name TEXT, abbrev TEXT,
            division_id INT, division_name TEXT, wins INT, losses INT, ties INT,
            points_for REAL, points_against REAL, draft_projected_rank INT,
            final_standing INT, year INT, league_id TEXT, owner_id TEXT,
            owner_name TEXT);
    """)
    con.executemany(
        "INSERT INTO team_weeks VALUES (?,?,?,?,?,?,?,?,?,?,?)", team_weeks)
    con.executemany(
        "INSERT INTO teams VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", teams)
    con.commit()
    con.close()
    return path


L = MCFL_LEAGUE_ID


def _team(team_id, name, year, standing, wins=9, losses=5):
    return (team_id, name, name[:4].upper(), 0, "", wins, losses, 0,
            1000.0, 900.0, 0, standing, year, L, f"owner-{team_id}", f"Owner {team_id}")


def _regular(year, week, a, b, a_score, b_score, outcome):
    """Both rows of one regular-season game."""
    flip = {"W": "L", "L": "W", "T": "T"}[outcome]
    return [
        (L, year, week, a, b, a_score, b_score, outcome, 0, None, None),
        (L, year, week, b, a, b_score, a_score, flip, 0, None, None),
    ]


def _final(year, week, a, b, a_score, b_score, outcome):
    flip = {"W": "L", "L": "W", "T": "T"}[outcome]
    return [
        (L, year, week, a, b, a_score, b_score, outcome, 1,
         "WINNERS_BRACKET", "Championship"),
        (L, year, week, b, a, b_score, a_score, flip, 1,
         "WINNERS_BRACKET", "Championship"),
    ]


@pytest.fixture
def played(tmp_path):
    """One finished season: team 2 wins the final despite finishing second."""
    rows = _regular(2021, 1, 1, 2, 110.0, 90.0, "W") + \
        _final(2021, 16, 1, 2, 95.0, 120.0, "L")
    teams = [_team(1, "Flying Eagles", 2021, 2), _team(2, "Husky Express", 2021, 1)]
    return _db(tmp_path, rows, teams)


def test_the_final_names_the_champion(played):
    champs = archive_stats(db=played)["champions"]
    assert len(champs) == 1
    c = champs[0]
    assert c["year"] == 2021
    assert c["team"] == "Husky Express"
    assert c["runner_up"] == "Flying Eagles"
    assert c["score"] == 120.0
    assert c["runner_up_score"] == 95.0


def test_champion_comes_from_the_outcome_not_the_scoreboard(tmp_path):
    """A final recorded as a win for the side with the lower number.

    This is not hypothetical for the brackets feeding these games: 2010 and
    2012 both had a semifinal end level on points with a winner recorded.
    Comparing the two numbers would hand the trophy to the wrong team.
    """
    rows = _regular(2012, 1, 1, 2, 100.0, 90.0, "W") + \
        _final(2012, 16, 1, 2, 88.0, 88.0, "W")
    teams = [_team(1, "Flying Eagles", 2012, 1), _team(2, "Husky Express", 2012, 2)]
    champs = archive_stats(db=_db(tmp_path, rows, teams))["champions"]
    assert champs[0]["team"] == "Flying Eagles"
    assert champs[0]["runner_up"] == "Husky Express"


def test_a_season_without_a_final_has_no_champion(tmp_path):
    """The live season. ESPN already calls someone first; the league does not."""
    rows = _regular(2026, 1, 1, 2, 110.0, 90.0, "W")
    teams = [_team(1, "Flying Eagles", 2026, 1), _team(2, "Husky Express", 2026, 2)]
    stats = archive_stats(db=_db(tmp_path, rows, teams))
    assert stats["champions"] == []
    # And the franchise totals agree rather than contradicting the roll.
    assert all(f["titles"] == 0 for f in stats["franchises"])
    assert all(r["decided"] is False for r in stats["standings"])


def test_newest_first_and_one_row_per_season(tmp_path):
    rows = []
    teams = []
    for year in (2019, 2020, 2021):
        rows += _regular(year, 1, 1, 2, 110.0, 90.0, "W")
        rows += _final(year, 16, 1, 2, 120.0, 95.0, "W")
        teams += [_team(1, "Flying Eagles", year, 1),
                  _team(2, "Husky Express", year, 2)]
    champs = archive_stats(db=_db(tmp_path, rows, teams))["champions"]
    assert [c["year"] for c in champs] == [2021, 2020, 2019]


def test_no_round_column_is_an_empty_roll_not_a_crash(tmp_path):
    """An archive pulled before the bracket existed. No roll, but no error."""
    path = tmp_path / "old.db"
    con = sqlite3.connect(path)
    con.executescript("""
        CREATE TABLE team_weeks (league_id TEXT, year INT, week INT, team_id INT,
            opponent_id INT, score REAL, opponent_score REAL, outcome TEXT,
            is_playoff INT);
        CREATE TABLE teams (team_id INT, team_name TEXT, abbrev TEXT,
            division_id INT, division_name TEXT, wins INT, losses INT, ties INT,
            points_for REAL, points_against REAL, draft_projected_rank INT,
            final_standing INT, year INT, league_id TEXT, owner_id TEXT,
            owner_name TEXT);
    """)
    con.executemany("INSERT INTO team_weeks VALUES (?,?,?,?,?,?,?,?,?)", [
        (L, 2015, 1, 1, 2, 110.0, 90.0, "W", 0),
        (L, 2015, 1, 2, 1, 90.0, 110.0, "L", 0),
        (L, 2015, 16, 1, 2, 120.0, 95.0, "W", 1),
        (L, 2015, 16, 2, 1, 95.0, 120.0, "L", 1),
    ])
    con.executemany("INSERT INTO teams VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
        _team(1, "Flying Eagles", 2015, 1), _team(2, "Husky Express", 2015, 2)])
    con.commit()
    con.close()

    stats = archive_stats(db=path)
    assert stats["champions"] == []
    # The fallback still counts the title: a played playoff game is enough to
    # call the season over, which is better than emptying the cabinet.
    assert sum(f["titles"] for f in stats["franchises"]) == 1
