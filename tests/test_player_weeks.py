"""The per-week player parser.

Two things here are easy to get wrong and silent when you do: picking a season
total for a week because both carry the same `scoringPeriodId`, and dropping a
genuine zero because it looks like missing data.
"""

import pandas as pd

from src.espn_history import PLAYER_WEEK_FROM_SEASON, _player_week_frame

ACTUAL, PROJECTED = 0, 1
SEASON_SPLIT, WEEK_SPLIT = 0, 1


def _stat(period, source, split, total):
    return {"scoringPeriodId": period, "statSourceId": source,
            "statSplitTypeId": split, "appliedTotal": total}


def _player(pid, name, stats, slots=(2, 3)):
    return {"id": pid, "player": {"id": pid, "fullName": name,
                                  "eligibleSlots": list(slots), "stats": stats}}


def test_takes_the_week_not_the_season_total():
    # Both blocks are tagged with scoringPeriodId 8. Matching on the period
    # alone hands back 190.4 as a single week's score.
    payload = {"players": [_player(1, "Alvin Kamara", [
        _stat(8, ACTUAL, SEASON_SPLIT, 190.4),
        _stat(8, ACTUAL, WEEK_SPLIT, 12.3),
        _stat(8, PROJECTED, WEEK_SPLIT, 15.1),
    ])]}
    df = _player_week_frame(payload, "780575", 2019, 8)
    assert len(df) == 1
    row = df.iloc[0]
    assert row["points"] == 12.3
    assert row["projected_points"] == 15.1
    assert row["year"] == 2019 and row["week"] == 8
    assert row["league_id"] == "780575"


def test_a_zero_is_a_result_and_is_kept():
    payload = {"players": [_player(2, "Benched Kicker",
                                   [_stat(5, ACTUAL, WEEK_SPLIT, 0.0)])]}
    df = _player_week_frame(payload, "780575", 2021, 5)
    assert len(df) == 1
    assert df.iloc[0]["points"] == 0.0


def test_a_player_with_no_week_stat_is_dropped():
    # In the pool but not in the league that week - a rookie a year early.
    payload = {"players": [
        _player(3, "Not Yet", [_stat(0, ACTUAL, SEASON_SPLIT, 0.0)]),
        _player(4, "Played", [_stat(5, ACTUAL, WEEK_SPLIT, 9.0)]),
    ]}
    df = _player_week_frame(payload, "780575", 2021, 5)
    assert list(df["player_name"]) == ["Played"]


def test_other_weeks_are_ignored():
    payload = {"players": [_player(5, "Someone", [
        _stat(4, ACTUAL, WEEK_SPLIT, 30.0),
        _stat(5, ACTUAL, WEEK_SPLIT, 3.0),
        _stat(6, ACTUAL, WEEK_SPLIT, 20.0),
    ])]}
    df = _player_week_frame(payload, "780575", 2021, 5)
    assert df.iloc[0]["points"] == 3.0


def test_missing_projection_is_null_not_zero():
    payload = {"players": [_player(6, "Waiver Add",
                                   [_stat(5, ACTUAL, WEEK_SPLIT, 14.0)])]}
    df = _player_week_frame(payload, "780575", 2021, 5)
    assert pd.isna(df.iloc[0]["projected_points"])


def test_position_is_derived():
    payload = {"players": [_player(7, "A Back",
                                   [_stat(5, ACTUAL, WEEK_SPLIT, 14.0)],
                                   slots=(2, 3, 23, 7, 20, 21))]}
    df = _player_week_frame(payload, "780575", 2021, 5)
    assert df.iloc[0]["position"] == "RB"
    assert "eligible_slots" not in df.columns


def test_empty_payload_is_an_empty_frame_not_a_crash():
    assert _player_week_frame({}, "780575", 2021, 5).empty


def test_the_floor_is_the_measured_one():
    # 2017 and earlier return a player list with no weekly splits at all; the
    # pull script refuses to walk them rather than writing 11 seasons of
    # nothing. If this constant moves, that measurement was redone.
    assert PLAYER_WEEK_FROM_SEASON == 2018
