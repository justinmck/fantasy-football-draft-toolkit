"""Season-adjusted VORP.

The thing being defended against: PPR (2024) and league growth both inflate
raw VORP, so an all-time leaderboard built on it ranks recent seasons above
the rest by construction rather than by anyone drafting better.
"""

import pytest

from src.ask import _standardize_by_season


def picks_for(year, values):
    return [{"year": year, "vorp": v} for v in values]


def test_identical_shapes_score_identically_at_different_scales():
    # The same draft, every number multiplied by two - which is roughly what
    # PPR did. The adjusted values must not move.
    small = picks_for(2023, [0, 10, 20, 30, 40])
    big = picks_for(2024, [0, 20, 40, 60, 80])
    _standardize_by_season(small + big, [], [2023, 2024])
    assert [p["vorp_adj"] for p in small] == [p["vorp_adj"] for p in big]


def test_zero_is_the_average_pick_of_that_season():
    season = picks_for(2024, [10, 20, 30])
    _standardize_by_season(season, [], [2024])
    assert season[1]["vorp_adj"] == 0.0
    assert season[0]["vorp_adj"] < 0 < season[2]["vorp_adj"]


def test_a_season_of_one_pick_has_no_spread_to_divide_by():
    season = picks_for(2009, [42])
    _standardize_by_season(season, [], [2009])
    assert season[0]["vorp_adj"] is None


def test_a_season_where_everyone_scored_the_same():
    season = picks_for(2009, [5, 5, 5])
    _standardize_by_season(season, [], [2009])
    assert all(p["vorp_adj"] is None for p in season)


def test_ranking_within_a_season_is_preserved():
    season = picks_for(2024, [-50, 0, 7, 120])
    _standardize_by_season(season, [], [2024])
    adj = [p["vorp_adj"] for p in season]
    assert adj == sorted(adj)


def test_a_bigger_draft_does_not_win_by_being_bigger():
    # Thirty picks and two hundred picks drawn over the same range. On raw
    # VORP the big draft owns both extremes; adjusted, its best pick should
    # not beat the small draft's best by much.
    small = picks_for(2009, [i for i in range(0, 300, 10)])
    big = picks_for(2025, [i for i in range(0, 300, 1)] + [300])
    _standardize_by_season(small + big, [], [2009, 2025])
    best_small = max(p["vorp_adj"] for p in small)
    best_big = max(p["vorp_adj"] for p in big)
    assert abs(best_small - best_big) < 0.25


def test_position_rows_are_adjusted_on_the_same_scale():
    season = picks_for(2024, [0, 10, 20, 30, 40])
    depth = [{"year": 2024, "position": "RB", "mean_vorp": 20.0}]
    _standardize_by_season(season, depth, [2024])
    # The mean of the season, so it sits at zero like the middle pick.
    assert depth[0]["mean_vorp_adj"] == 0.0


def test_position_rows_without_a_mean_are_left_alone():
    depth = [{"year": 2024, "position": "K", "mean_vorp": None}]
    _standardize_by_season(picks_for(2024, [0, 10]), depth, [2024])
    assert "mean_vorp_adj" not in depth[0]


@pytest.mark.parametrize("values", [[0, 1], [-5, 5], [100, 200, 300]])
def test_adjusted_values_are_centred(values):
    season = picks_for(2024, values)
    _standardize_by_season(season, [], [2024])
    assert abs(sum(p["vorp_adj"] for p in season)) < 0.02
