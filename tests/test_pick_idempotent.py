"""Clicking "Taken" twice must not draft the player twice.

`pick` documented itself as not idempotent and left deduping to callers. That
held for the ESPN poller, which dedupes against a high-water mark, and did not
hold for a person clicking a button faster than the row could disappear. During
a live draft three rapid clicks put the same player in the log three times,
each consuming a roster slot and skewing every recommendation after it.
"""
import pytest

from src.state import DraftSession

NEEDS = {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "FLEX": 1, "K": 1, "DST": 1}


@pytest.fixture
def s():
    return DraftSession(12, dict(NEEDS), rounds=16)


class TestRepeatedPicks:
    def test_the_same_player_is_logged_once(self, s):
        for _ in range(4):
            s.pick(101, "RB", mine=False, player_name="Jahmyr Gibbs")
        assert len(s.draft_log) == 1

    def test_a_repeated_pick_does_not_consume_extra_roster_slots(self, s):
        s.pick(101, "RB", mine=True, player_name="Gibbs")
        after_one = dict(s.roster_state)
        for _ in range(3):
            s.pick(101, "RB", mine=True, player_name="Gibbs")
        assert dict(s.roster_state) == after_one

    def test_it_returns_the_slot_the_first_call_filled(self, s):
        first = s.pick(101, "RB", mine=True, player_name="Gibbs")
        again = s.pick(101, "RB", mine=True, player_name="Gibbs")
        assert again == first

    def test_picks_remaining_only_moves_once(self, s):
        s.pick(101, "RB", mine=True)
        left = s.picks_remaining()
        s.pick(101, "RB", mine=True)
        assert s.picks_remaining() == left

    def test_different_players_still_accumulate(self, s):
        s.pick(101, "RB", mine=False)
        s.pick(102, "WR", mine=False)
        s.pick(103, "TE", mine=False)
        assert len(s.draft_log) == 3

    def test_pick_numbers_stay_contiguous(self, s):
        """A skipped duplicate must not leave a hole in the numbering."""
        s.pick(101, "RB", mine=False)
        s.pick(101, "RB", mine=False)
        s.pick(102, "WR", mine=False)
        assert [e["pick_number"] for e in s.draft_log] == [1, 2]

    def test_someone_elses_pick_then_mine_is_still_blocked(self, s):
        """Once a player is gone they are gone, whoever took them."""
        s.pick(101, "RB", mine=False)
        s.pick(101, "RB", mine=True)
        assert len(s.draft_log) == 1
        assert s.draft_log[0]["is_my_pick"] is False
