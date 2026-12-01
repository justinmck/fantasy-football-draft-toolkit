import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

import ArchiveGraphs from "./ArchiveGraphs";
import Dropdown from "./Dropdown";
import BoxScores from "./BoxScores";
import DraftAnalysis from "./DraftAnalysis";
import SkillAnalysis from "./SkillAnalysis";

/**
 * The archive below the ask box: a nav of views, each a filterable table.
 *
 * Deliberately not powered by the model. These are the numbers worth showing
 * before anyone asks anything, they are the same for every visitor, and a few
 * milliseconds of SQL is the right price - a model call per page view would
 * cost real money to render a leaderboard that only changes on Sundays.
 *
 * All-time records are aggregated **client-side from the per-season rows**
 * rather than read from the server's precomputed totals, because the season
 * picker can select any subset of years: "all-time" is just the case where
 * every year is selected. One source of truth, any window.
 *
 * Sorting is client-side too - the whole archive is 184 team-seasons and 17
 * franchises. Paginating that would be ceremony.
 */

const fmtPct = (v) => (v == null ? "—" : v.toFixed(3).replace(/^0/, ""));
const fmtNum = (v, d = 0) =>
  v == null ? "—" : Number(v).toLocaleString(undefined, {
    minimumFractionDigits: d, maximumFractionDigits: d,
  });

const record = (r) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`;

/** Points, trimmed of a pointless .0 - a score is read, not computed on. */
const pts = (v) => (v == null ? "\u2014"
  : Number.isInteger(v) ? String(v) : Number(v).toFixed(1));

/**
 * The roll of champions, newest first. Its own view.
 *
 * The all-time table counts titles; this says whose they were. A column
 * reading "4" is a fact about a manager, but a league remembers the games -
 * so each row is the final itself: the team as it was named that season, who
 * it beat, and the score.
 *
 * Teams, not managers, because that is what a title is won under. Several
 * people have run four or five team names across the archive and the trophy
 * belongs to the one that was on the roster that December.
 *
 * No heading of its own: the view supplies the title and the blurb, the same
 * as every other table here.
 */
function Champions({ rows }) {
  if (!rows?.length) {
    return (
      <p className="text-[13px] text-ink-faint">
        No finals on record yet.
      </p>
    );
  }
  return (
    <section>
      <div className="border-t border-line">
        {rows.map((c) => (
          <div key={c.year}
               className="grid items-baseline gap-3 border-b border-line py-2.5"
               style={{ gridTemplateColumns:
                 "3.25rem minmax(0,1fr) minmax(4.5rem,auto)" }}>
            <span className="font-serif text-[16px] text-ink-muted tabular-nums">
              {c.year}
            </span>
            <span className="min-w-0 text-[13px]">
              {/* The manager goes in brackets rather than after a separator:
                  "Husky Express · Kristin beat Luke's Cool Guys" reads as
                  Kristin having beaten them, which is the wrong subject. */}
              <span className="font-semibold text-ink">{c.team}</span>
              {c.manager && (
                <span className="text-ink-faint"> ({c.manager})</span>
              )}
              <span className="text-ink-faint"> beat </span>
              <span className="text-ink-muted">{c.runner_up}</span>
            </span>
            <span className="text-right text-[13px] tabular-nums">
              <span className="font-semibold text-ink">{pts(c.score)}</span>
              <span className="text-ink-faint">{"\u2013"}</span>
              <span className="text-ink-muted">{pts(c.runner_up_score)}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** A horizontal bar drawn in the cell, scaled across the column. */
const Spark = ({ value, max }) => (
  <span className="ml-2 inline-block h-1.5 w-16 align-middle bg-surface-hover">
    <span className="block h-full bg-accent/70"
          style={{ width: `${Math.max(0, Math.min(1, (value || 0) / (max || 1))) * 100}%` }} />
  </span>
);


function SortableTable({ columns, rows, sort, onSort }) {
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const get = col.sortValue || ((r) => r[col.key]);
    const out = [...rows].sort((a, b) => {
      const av = get(a), bv = get(b);
      if (typeof av === "string" || typeof bv === "string") {
        return sort.dir === "asc"
          ? String(av).localeCompare(String(bv))
          : String(bv).localeCompare(String(av));
      }
      return sort.dir === "asc" ? (av ?? 0) - (bv ?? 0) : (bv ?? 0) - (av ?? 0);
    });
    // A rule line wherever the scoring era changes in the order being shown,
    // so the jump reads as a rule change rather than as a trend.
    return out.map((r, i) => ({
      ...r,
      _eraBreak: r.ppr !== undefined && i > 0 && out[i - 1].ppr !== r.ppr,
    }));
  }, [rows, sort, columns]);

  return (
    <div className="overflow-x-auto scroll-slim border border-line">
      <table className="w-full border-collapse text-[13.5px]">
        <thead>
          <tr className="bg-surface-sunken">
            {columns.map((c) => (
              <th key={c.key}
                  onClick={() => onSort(c.key)}
                  className={`cursor-pointer select-none whitespace-nowrap border-b border-line
                    px-3 py-2.5 text-[10.5px] font-semibold uppercase tracking-[0.08em]
                    text-ink-faint hover:text-ink ${c.right ? "text-right" : "text-left"}`}>
                {c.label}
                {sort.key === c.key && (
                  <span className="ml-1 text-accent">{sort.dir === "desc" ? "↓" : "↑"}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <tr key={r._key ?? i}
                className={`hover:bg-surface-hover/40 ${
                  r.ppr ? "bg-accent/[0.05]" : ""} ${
                  r._eraBreak ? "border-t-2 border-accent/50" : ""}`}>
              {columns.map((c) => (
                <td key={c.key}
                    className={`whitespace-nowrap border-b border-line/50 px-3 py-2
                      ${c.right ? "text-right tabular-nums" : ""}
                      ${c.strong ? "text-ink" : "text-ink-muted"}`}>
                  {c.render ? c.render(r) : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
          {!sorted.length && (
            <tr><td colSpan={columns.length}
                    className="px-3 py-6 text-center text-[13px] text-ink-faint">
              No seasons selected.
            </td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export const VIEWS = {
  current: {
    nav: "Current season",
    title: "This season, so far",
    blurb: "Where everyone stands, and whether the standings are telling the truth. " +
           "Expected wins asks, each week, what fraction of the league a team outscored " +
           "- so it keeps the scoring and throws away the schedule.",
    sort: { key: "expected", dir: "desc" },
  },
  records: {
    nav: "All-time records",
    title: "All-time franchise records",
    blurb: "Every manager's combined regular-season record, across every team name and " +
           "every ESPN account they have run. Sorted by seasons played.",
    sort: { key: "seasons", dir: "desc" },
  },
  champions: {
    nav: "Champions",
    title: "Every champion",
    blurb: "Won on the field, not in the standings: the winner of each season's final. " +
           "In most years that is not the team that finished first in the regular season.",
    sort: { key: "year", dir: "desc" },
  },
  seasons: {
    nav: "Seasons",
    title: "Season standings",
    blurb: "Final regular-season standings, one row per team-season.",
    sort: { key: "year", dir: "desc" },
  },
  box: {
    nav: "Box scores",
    title: "Every game on record",
    // No hardcoded count: it grows every Sunday.
    blurb: "Every game the archive holds, newest first. Open one for the full " +
           "box score — both lineups, every starter, and what was left on the bench. " +
           "Lineups exist from 2020; before that ESPN kept the final score and not " +
           "the rosters.",
    sort: { key: "year", dir: "desc" },
  },
  league: {
    nav: "League analysis",
    title: "League analysis",
    blurb: "The archive as shapes rather than rows: how scoring moved, who has won and " +
           "lost most, who the schedule treated well — and underneath, what a record is " +
           "actually made of.",
    sort: { key: "year", dir: "asc" },
  },
  draft: {
    nav: "Draft analysis",
    title: "Draft analysis",
    blurb: "Every drafted pick on record, graded on the value it returned. Where draft " +
           "value actually comes from, who finds it, and whether finding it wins anything. " +
           "Narrow the seasons to ask the same questions of any window.",
    sort: { key: "year", dir: "asc" },
  },
};

export default function ArchiveViews({ stats, apiUrl, view = "records" }) {
  const [years, setYears] = useState([]);          // empty = every season
  // Box scores only. The week list comes up from the game log rather than
  // being hardcoded 1-17: the regular season has been 14, 15 and 16 weeks
  // long in different years, and the playoffs move with it.
  const [weeks, setWeeks] = useState([]);
  const [weekOptions, setWeekOptions] = useState([]);
  const [franchise, setFranchise] = useState("all");
  const [sort, setSort] = useState(VIEWS[view].sort);

  // Each view has its own natural ordering, so switching resets to it rather
  // than carrying over a column the new table may not even have.
  useEffect(() => { setSort(VIEWS[view].sort); }, [view]);
  const onSort = (key) =>
    setSort((s) => (s.key === key
      ? { key, dir: s.dir === "desc" ? "asc" : "desc" }
      : { key, dir: "desc" }));

  const allYears = useMemo(
    () => [...new Set((stats?.standings || []).map((r) => r.year))].sort((a, b) => b - a),
    [stats],
  );
  // One entry per manager, not per team name - the same person has run as many
  // as six different team names.
  const names = useMemo(
    () => [...new Set((stats?.standings || []).map((r) => r.franchise || r.name))].sort(),
    [stats],
  );
  // The most recent name a franchise used, so the label is stable no matter
  // which seasons are selected.
  const latestName = useMemo(() => {
    const out = {};
    for (const r of [...(stats?.standings || [])].sort((a, b) => b.year - a.year)) {
      if (!(r.team_id in out)) out[r.team_id] = r.name;
    }
    return out;
  }, [stats]);

  const inYears = (y) => years.length === 0 || years.includes(y);

  // One row per manager, folded from team-seasons. `keep` decides which
  // seasons count, which is the whole difference between the two callers
  // below.
  const foldFranchises = (rows, keep) => {
    const agg = {};
    for (const r of rows) {
      if (!keep(r.year)) continue;
      const f = (agg[r.owner_key] ||= {
        _key: r.owner_key, team_id: r.team_id, name: r.franchise || r.name,
        seasons: 0, wins: 0, losses: 0, ties: 0, titles: 0, last_places: 0,
        points_for: 0, games: 0,
      });
      f.seasons += 1;
      f.wins += r.wins || 0;
      f.losses += r.losses || 0;
      f.ties += r.ties || 0;
      f.points_for += r.points_for || 0;
      f.games += (r.wins || 0) + (r.losses || 0) + (r.ties || 0);
      // Only once the season's final has been played. ESPN's standing is
      // live all year, so an unguarded count puts a trophy next to whoever
      // happens to lead in November.
      if (r.decided && r.final_standing === 1) f.titles += 1;
      if (r.decided && r.final_standing === r.league_size) f.last_places += 1;
    }
    return Object.values(agg)
      .filter((f) => franchise === "all" || f.name === franchise)
      .map((f) => ({
        ...f,
        // Ties count a half - the only reading that keeps 0-5-1 from scoring
        // the same as 0-6.
        win_pct: f.games ? (f.wins + 0.5 * f.ties) / f.games : 0,
        ppg: f.games ? f.points_for / f.games : 0,
      }));
  };

  // The all-time table. All-time means all-time: it has no Seasons control
  // and must not inherit one left behind by another view.
  const recordRows = useMemo(
    () => foldFranchises(stats?.standings || [], () => true),
    [stats, franchise, latestName]);

  // The same fold for the league-analysis charts, which do sit under a
  // Seasons control. Separate rather than conditional, because the two
  // genuinely want different numbers from the same rows: the charts moved
  // when the window changed but the three franchise panels didn't, which
  // read as the filter being broken.
  const windowRows = useMemo(
    () => foldFranchises(stats?.standings || [], inYears),
    [stats, franchise, latestName, years]);

  // The live season, joined to its luck row. Sorted by what the scoring
  // deserved rather than by the standings, so the gap is the story.
  const currentRows = useMemo(() => {
    const all = stats?.standings || [];
    if (!all.length) return [];
    const year = Math.max(...all.map((r) => r.year));
    const luckBy = Object.fromEntries(
      (stats.luck || []).filter((l) => l.year === year)
        .map((l) => [l.team_id, l]));
    return all.filter((r) => r.year === year).map((r) => {
      const l = luckBy[r.team_id] || {};
      return { ...r, _key: r.team_id, _year: year,
               actual: l.actual ?? null, expected: l.expected ?? null,
               luck: l.diff ?? null };
    });
  }, [stats]);

  const seasonRows = useMemo(() => (stats?.standings || [])
    .filter((r) => inYears(r.year)
                && (franchise === "all" || (r.franchise || r.name) === franchise))
    .map((r) => ({ ...r, _key: `${r.year}-${r.team_id}` })), [stats, years, franchise]);

  const scoringRows = useMemo(() => (stats?.scoring || [])
    .filter((r) => inYears(r.year))
    .map((r) => ({ ...r, _key: r.year })), [stats, years]);

  if (!stats) return null;
  if (!stats.available) {
    return (
      <section className="mt-14 border-t border-line pt-8">
        <p className="text-[13.5px] text-ink-faint">
          The archive tables appear once league history has been pulled.
        </p>
      </section>
    );
  }

  const maxPpg = Math.max(...recordRows.map((f) => f.ppg || 0), 1);
  const maxAvg = Math.max(...scoringRows.map((s) => s.avg_score || 0), 1);

  const COLUMNS = {
    current: [
      { key: "final_standing", label: "Pos", right: true, strong: true },
      { key: "franchise", label: "Manager", strong: true },
      { key: "division", label: "Div", render: (r) => r.division || "—" },
      { key: "wins", label: "Record", right: true, render: record,
        sortValue: (r) => r.win_pct },
      { key: "points_for", label: "Points for", right: true,
        render: (r) => fmtNum(r.points_for) },
      // Points against is half of what luck means here: a team can be below
      // .500 on scoring that would have won most other schedules.
      { key: "points_against", label: "Points against", right: true,
        render: (r) => fmtNum(r.points_against) },
      { key: "expected", label: "Expected wins", right: true, strong: true,
        render: (r) => (r.expected == null ? "—" : r.expected.toFixed(1)) },
      { key: "luck", label: "Luck", right: true,
        render: (r) => (r.luck == null ? "—" : (
          <span className={r.luck > 0.5 ? "text-good" : r.luck < -0.5 ? "text-bad" : ""}>
            {r.luck > 0 ? "+" : ""}{r.luck.toFixed(1)}
          </span>
        )) },
      // "Projected" read as a live forecast of where they will finish. It is
      // ESPN's draft-day number and has not moved since August.
      { key: "projected", label: "Initial projection", right: true,
        render: (r) => r.projected ?? "—" },
    ],
    records: [
      { key: "name", label: "Manager", strong: true },
      { key: "seasons", label: "Seasons", right: true },
      { key: "wins", label: "Record", right: true, render: record, sortValue: (r) => r.wins },
      { key: "win_pct", label: "Win %", right: true, strong: true,
        render: (r) => fmtPct(r.win_pct) },
      { key: "titles", label: "Titles", right: true },
      { key: "last_places", label: "Last place finishes", right: true },
      { key: "ppg", label: "Pts / game", right: true,
        render: (r) => (
          <span className="inline-flex items-center justify-end">
            {fmtNum(r.ppg, 1)}<Spark value={r.ppg} max={maxPpg} />
          </span>
        ) },
    ],
    seasons: [
      { key: "year", label: "Season", strong: true },
      { key: "franchise", label: "Manager", strong: true },
      { key: "name", label: "Team name" },
      { key: "division", label: "Div", render: (r) => r.division || "—" },
      { key: "wins", label: "Record", right: true, render: record,
        sortValue: (r) => r.win_pct },
      { key: "win_pct", label: "Win %", right: true, render: (r) => fmtPct(r.win_pct) },
      { key: "points_for", label: "Points for", right: true,
        render: (r) => fmtNum(r.points_for) },
      { key: "points_against", label: "Points against", right: true,
        render: (r) => fmtNum(r.points_against) },
      { key: "final_standing", label: "Finish", right: true, strong: true,
        render: (r) => `${r.final_standing} of ${r.league_size}` },
    ],
    scoring: [
      { key: "year", label: "Season", strong: true,
        render: (r) => (
          <span className="inline-flex items-center gap-2">
            {r.year}
            {r.year === stats.ppr_from && (
              <span className="rounded-sm bg-accent/20 px-1.5 py-0.5 text-[9.5px] font-semibold
                uppercase tracking-[0.07em] text-accent-hover">
                PPR starts
              </span>
            )}
          </span>
        ) },
      { key: "teams", label: "Teams", right: true, render: (r) => r.teams },
      { key: "format", label: "Scoring", right: true,
        render: (r) => (
          <span className={r.ppr ? "text-accent-hover" : "text-ink-faint"}>{r.format}</span>
        ) },
      { key: "avg_score", label: "Avg pts / team-week", right: true, strong: true,
        render: (r) => (
          <span className="inline-flex items-center justify-end">
            {fmtNum(r.avg_score, 1)}<Spark value={r.avg_score} max={maxAvg} />
          </span>
        ) },
      { key: "team_weeks", label: "Team-weeks played", right: true,
        render: (r) => fmtNum(r.team_weeks) },
    ],
  };

  const rows = { records: recordRows, seasons: seasonRows, league: windowRows,
                 draft: [], box: [], current: currentRows }[view];
  const windowLabel = years.length === 0
    ? `${allYears[allYears.length - 1]}–${allYears[0]}`
    : [...years].sort((a, b) => a - b).join(", ");

  return (
    <section>
      <p className="text-[10.5px] uppercase tracking-[0.15em] text-ink-faint">
        Explore the archive
      </p>
      <h2 className="mt-2 font-serif text-[30px] leading-tight text-ink">{VIEWS[view].title}</h2>
      <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-ink-muted">
        {VIEWS[view].blurb}
      </p>

      {view !== "current" && view !== "champions" && (
      <div className="mt-5 flex flex-wrap items-end gap-4 border border-line bg-surface-panel p-4">
        {view !== "records" && view !== "current" && (
          <Dropdown
            label="Seasons"
            options={allYears}
            selected={years}
            onChange={setYears}
            allLabel="All seasons"
          />
        )}
        {view === "box" && weekOptions.length > 0 && (
          <Dropdown
            label="Week / round"
            options={weekOptions}
            selected={weeks}
            onChange={setWeeks}
            allLabel="All weeks"
            format={(w) => (w === "playoffs" ? "Playoffs"
              : w === "regular" ? "Regular season"
              // A round carries its own name; only the numbers need one.
              : typeof w === "number" ? `Week ${w}` : w)}
          />
        )}
        {view !== "league" && view !== "draft" && view !== "current" && (
          // Single-select, same control: a native <select> renders its popup in
          // the OS's own styling, which on macOS is a white menu dropped on top
          // of a dark page.
          <Dropdown
            label="Franchise"
            options={names}
            selected={franchise === "all" ? [] : [franchise]}
            onChange={(next) => setFranchise(next.length ? next[0] : "all")}
            allLabel="All managers"
            multi={false}
          />
        )}
        <span className="ml-auto self-end pb-1.5 text-right text-[12px] text-ink-faint">
          {view === "draft" || view === "box"
            ? "live from the database"
            : view === "league"
            ? `${windowRows.length} managers`
            : `${rows.length} ${rows.length === 1 ? "row" : "rows"}`}
          {/* Only when it says something: next to "All seasons" the full range
              is just the same fact twice. */}
          {years.length > 0 && (
            <span className="ml-2 hidden sm:inline">· {windowLabel}</span>
          )}
        </span>
      </div>
      )}

      <div className="mt-4">
        {view === "draft" ? <DraftAnalysis apiUrl={apiUrl} years={years} />
          : view === "champions" ? <Champions rows={stats.champions} />
          : view === "box" ? (
            <BoxScores apiUrl={apiUrl} years={years} franchise={franchise}
                       weeks={weeks} onWeekOptions={setWeekOptions} />
          )
          : view === "league" ? (
            <div className="grid gap-5">
              <ArchiveGraphs stats={{ ...stats, scoring: scoringRows }}
                             franchises={windowRows} years={years} />
              {/* The decomposition sits under the league-wide shapes because it
                  explains them: the charts above show what happened, this
                  shows how much of it anyone chose. */}
              <div className="mt-4 border-t border-line pt-8">
                <p className="text-[10.5px] uppercase tracking-[0.15em] text-ink-faint">
                  What a record is made of
                </p>
                <h3 className="mt-2 font-serif text-[26px] leading-tight text-ink">
                  Draft, waivers, and the draw
                </h3>
                <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-ink-muted">
                  Expected wins removes the schedule. Weekly rosters say who owned each
                  player the week he scored. Between them, the rest of a record splits
                  into what a manager drafted and what they added afterwards.
                </p>
                <div className="mt-5">
                  <SkillAnalysis apiUrl={apiUrl} years={years} />
                </div>
              </div>
            </div>
          )
          : <SortableTable columns={COLUMNS[view]} rows={rows} sort={sort} onSort={onSort} />}

      </div>

      <p className="mt-3 text-[11.5px] text-ink-faint">
        {view === "champions"
          ? "One row per season. A season appears once its final has been played, " +
            "so the season in progress is absent rather than being awarded to " +
            "whoever currently leads."
          : view === "current"
          ? "Luck is actual wins minus expected. A positive number means the standings " +
            "flatter them; a negative one means their scoring deserved better."
          : view === "box"
          ? "Regular season and playoffs both. Filter by week, or by round — the " +
            "final has been week 16 and week 17, so Championship is the only way " +
            "to ask for all of them at once. Placement games are teams knocked out " +
            "of the bracket playing for fifth; Consolation is everyone who missed " +
            "it. Scores are ESPN's final figures for the week; from 2024 a playoff " +
            "home team carries a three-point bonus, which the box score shows as " +
            "its own line."
          : view === "draft"
          ? "Computed from every drafted pick on record. Hover a dot for the player."
          : <>{view !== "graphs" && "Click a column heading to sort. "}
              Regular season only — playoff weeks are excluded.</>}
        {view === "scoring" && (
          <> The league moved from standard scoring to <strong className="text-ink-muted">PPR
          in {stats.ppr_from}</strong>, which is why points per team-week jump by roughly a
          third that year. Totals either side of that line are not comparable.</>
        )}
      </p>
    </section>
  );
}
