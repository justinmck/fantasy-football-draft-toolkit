"""The game log and box scores.

The trap here is `team_weeks`: it holds two rows per game, one from each
side. Listing it straight shows every game twice - once as a win and once as
a loss - and the duplicate is invisible unless you count.
"""

import sqlite3

import pytest

from src.ask import LINEUP_SLOTS, MCFL_LEAGUE_ID, SLOT_ORDER, box_score, game_log


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "archive.db"
    con = sqlite3.connect(path)
    con.executescript("""
        CREATE TABLE team_weeks (league_id TEXT, year INT, week INT, team_id INT,
            opponent_id INT, score REAL, opponent_score REAL, outcome TEXT,
            is_playoff INT);
        CREATE TABLE team_managers (league_id TEXT, year INT, team_id INT,
            manager TEXT, team_name TEXT);
        CREATE TABLE roster_weeks (league_id TEXT, year INT, week INT, team_id INT,
            player_id INT, player_name TEXT, lineup_slot INT, started INT, points REAL);
        CREATE TABLE player_weeks (league_id TEXT, year INT, week INT, player_id INT,
            player_name TEXT, position TEXT, points REAL, projected_points REAL);
    """)
    L = MCFL_LEAGUE_ID
    con.executemany(
        "INSERT INTO team_weeks VALUES (?,?,?,?,?,?,?,?,?)", [
            # 2021 week 1, both sides of one game.
            (L, 2021, 1, 1, 2, 101.0, 90.0, "W", 0),
            (L, 2021, 1, 2, 1, 90.0, 101.0, "L", 0),
            # 2015 week 1: no lineups exist for that era.
            (L, 2015, 1, 1, 2, 80.0, 95.0, "L", 0),
            (L, 2015, 1, 2, 1, 95.0, 80.0, "W", 0),
            # A playoff game, and an unplayed week that must not be listed.
            (L, 2021, 15, 1, 2, 77.0, 77.0, "T", 1),
            (L, 2021, 15, 2, 1, 77.0, 77.0, "T", 1),
            (L, 2021, 16, 1, 2, 0.0, 0.0, "U", 0),
            (L, 2021, 16, 2, 1, 0.0, 0.0, "U", 0),
        ])
    con.executemany("INSERT INTO team_managers VALUES (?,?,?,?,?)", [
        (L, 2021, 1, "Justin", "Flying Eagles"),
        (L, 2021, 2, "Sam", "Stretchy Pups"),
        (L, 2015, 1, "Justin", "Flying Eagles"),
        (L, 2015, 2, "Sam", "Stretchy Pups"),
    ])
    con.executemany("INSERT INTO roster_weeks VALUES (?,?,?,?,?,?,?,?,?)", [
        (L, 2021, 1, 1, 10, "A Quarterback", 0, 1, 61.0),
        (L, 2021, 1, 1, 11, "A Back", 2, 1, 40.0),
        (L, 2021, 1, 1, 12, "A Bench Guy", 20, 0, 31.0),
        (L, 2021, 1, 2, 20, "Their Quarterback", 0, 1, 90.0),
    ])
    con.executemany("INSERT INTO player_weeks VALUES (?,?,?,?,?,?,?,?)", [
        (L, 2021, 1, 10, "A Quarterback", "QB", 61.0, 20.0),
        (L, 2021, 1, 12, "A Bench Guy", "WR", 31.0, 9.0),
        (L, 2018, 1, 99, "Someone", "RB", 12.0, 10.0),
    ])
    con.commit()
    con.close()
    return path


def test_each_game_appears_once(db):
    log = game_log(db)
    assert log["available"]
    ids = [g["id"] for g in log["games"]]
    assert len(ids) == len(set(ids))
    # Two played games in 2021 and one in 2015 - not six.
    assert len(ids) == 3


def test_unplayed_weeks_are_not_games(db):
    assert all(g["week"] != 16 for g in game_log(db)["games"])


def test_playoff_games_are_included_and_flagged(db):
    games = game_log(db)["games"]
    assert sum(1 for g in games if g["is_playoff"]) == 1


def test_winner_margin_and_tie(db):
    by_id = {g["id"]: g for g in game_log(db)["games"]}
    won = by_id["2021-1-1"]
    assert won["winner"] == "home" and won["margin"] == 11.0
    assert won["total"] == 191.0
    assert by_id["2021-15-1"]["winner"] == "tie"
    # The 2015 game is listed from team 1's side, who lost it.
    assert by_id["2015-1-1"]["winner"] == "away"


def test_floors_come_from_the_data_not_a_constant(db):
    log = game_log(db)
    assert log["detail_from"] == 2021     # earliest roster_weeks year
    assert log["scoring_from"] == 2018    # earliest player_weeks year


def test_detail_flag_tracks_the_roster_floor(db):
    by_id = {g["id"]: g for g in game_log(db)["games"]}
    assert by_id["2021-1-1"]["detail"] is True
    assert by_id["2015-1-1"]["detail"] is False


def test_box_score_splits_starters_from_bench(db):
    box = box_score(2021, 1, 1, db)
    assert box["available"]
    mine = next(t for t in box["teams"] if t["team_id"] == 1)
    assert [p["player_name"] for p in mine["starters"]] == ["A Quarterback", "A Back"]
    assert [p["player_name"] for p in mine["bench"]] == ["A Bench Guy"]
    assert mine["bench_total"] == 31.0
    assert mine["manager"] == "Justin"


def test_starters_add_up_to_the_scoreboard(db):
    box = box_score(2021, 1, 1, db)
    for side in box["teams"]:
        assert side["starters_total"] == side["score"]


def test_both_sides_are_returned(db):
    box = box_score(2021, 1, 1, db)
    assert sorted(t["team_id"] for t in box["teams"]) == [1, 2]
    assert [t["score"] for t in box["teams"]] == [101.0, 90.0]


def test_starters_are_ordered_by_slot(db):
    slots = [p["slot"] for p in box_score(2021, 1, 1, db)["teams"][0]["starters"]]
    assert slots == sorted(slots, key=lambda s: SLOT_ORDER[s])


def test_a_season_without_lineups_says_so(db):
    out = box_score(2015, 1, 1, db)
    assert out["available"] is False
    assert "2015" in out["reason"]


def test_a_game_that_never_happened(db):
    assert box_score(1999, 1, 1, db)["available"] is False


def test_every_slot_in_the_data_has_a_name():
    for slot in (0, 2, 3, 4, 5, 6, 16, 17, 20, 21, 23):
        assert slot in LINEUP_SLOTS
        assert LINEUP_SLOTS[slot] in SLOT_ORDER
