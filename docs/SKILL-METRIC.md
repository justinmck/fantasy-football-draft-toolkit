# Separating skill from luck

**Status:** not started. The groundwork (luck, draft value) is live; the
transaction half is not. Written down so this can be picked up cold.

## The question

Who is actually the most skilful manager — accounting for the fact that a
third of a season's record is the schedule, and that a team is built by
drafting, by waivers, and by trades, not just by drafting.

## What already exists

- **Schedule luck is measured.** `archive_stats()` in `src/ask.py` computes
  expected wins per team-season by all-play: each week, the fraction of the
  league you outscored. Against actual wins it comes out r = 0.81,
  R² = 0.65 over 184 team-seasons, so **~35% of win variance is schedule**.
  The average team lands 1.05 wins from what its scoring deserved.
- **Draft value is measured.** `draft_analysis()` returns every pick on record
  with VORP, graded against that season's own league size.

Expected wins is the right target variable for a skill metric: it is the
record you earned from your scoring, with the draw taken out.

## What is missing, and why

Nothing in the database says who rostered a player, or when.

- `players_stats.team_id` is **NULL for all 11,518 rows**. `_players_frame`
  in `src/espn_history.py` never captured it.
- `acquisition_type` is not captured either.
- `teams` has no acquisitions / drops / trades counts.

So there is currently no way to distinguish a player you drafted from one you
picked off waivers in week 9.

## The cheap tier (rejected as insufficient, documented so nobody redoes it)

`kona_player_info` carries `onTeamId`, and the `mTeam` payload carries per-team
`transactionCounter` totals. Capturing those costs **no extra requests** and
gives "points on your end-of-season roster from players you did not draft".

It was most of an afternoon's work and it answers the wrong question: an
end-of-season roster misses every player picked up and dropped mid-season,
which is most of what waiver skill actually is. A manager who streams
defences all year looks identical to one who never touched the wire.

## The proper tier

**1. Pull transactions.** ESPN view `mTransactions2` on the same endpoint
`src/espn_history._get` already uses. One request per season. Each entry has a
type (ADD / DROP / TRADE / WAIVER), a team, a player, and a scoring period.

**2. Store weekly rosters.** View `mRoster` with `scoringPeriodId` set, one
request per week per season — this is the expensive part, roughly 18 x 17 =
~300 requests. New table `roster_weeks(league_id, year, week, team_id,
player_id, lineup_slot)`.

**3. Attribute points by possession.** Join `roster_weeks` to weekly player
scores so every point lands with whoever actually rostered it that week. This
is the thing neither tier above can do.

**4. Decompose.** For each team-season:
   - `drafted_value` — VORP from players they drafted, while rostered
   - `acquired_value` — VORP from players they added, while rostered
   - `expected_wins` — already computed
   Then regress expected wins on the two value terms. The residual is what
   neither explains.

## Caveats to carry into the result

- **Weekly player scores are not stored yet.** `players_stats` holds season
  totals only. Step 3 needs per-week scoring, which is another view
  (`mMatchup` box scores) and another pull.
- **Pre-2020 seasons have thin coverage.** `players_stats` has only 30 rows
  for 2009 against 224 for 2025, so early years will have gaps regardless.
- **PPR changed in 2024** (`PPR_FROM_SEASON` in `src/ask.py`). Any
  cross-era points comparison has to normalise against the season mean.
- Sample size: 184 team-seasons total, ~15 per manager at best. A skill
  estimate from that will have wide error bars and should be reported with
  them.
