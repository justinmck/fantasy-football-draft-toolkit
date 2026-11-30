import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Every game in the archive, and the lineup behind the ones that have one.
 *
 * The archive's other tables aggregate; this one does the opposite. A season
 * row says a team went 9-5, which is the answer to a question nobody in a
 * league actually asks. "What did I lose by in week 9" is the question, and
 * until now the only way to get it was to scroll ESPN's own history.
 *
 * Three eras, and the page is explicit about which one a row belongs to
 * rather than letting an empty panel imply the data is broken:
 *
 *   2020 onward  both lineups, starters and bench, every player's points
 *   2018-2019    final score only; ESPN kept the scoring but not the rosters
 *   2009-2017    final score only
 *
 * The game list arrives in one request and the lineups are fetched per game.
 * The log is a few hundred kilobytes; the rosters behind it are twenty times
 * that, and almost none of it is ever opened.
 */

const fmt1 = (v) => (v == null ? "—" : Number(v).toFixed(1));

/** Points, trimmed of a pointless .0 - a box score is read, not computed on. */
const pts = (v) => (v == null ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));

const SORTS = {
  date: { label: "Season", value: (g) => g.year * 100 + g.week },
  margin: { label: "Margin", value: (g) => g.margin },
  total: { label: "Combined", value: (g) => g.total },
};

/** One team's half of a box score. */
function Lineup({ side }) {
  const [showBench, setShowBench] = useState(false);
  // The starters must add up to the scoreboard. When they do not, something is
  // wrong with the data and saying so is better than printing a total that
  // silently disagrees with the score above it.
  const mismatch = side.score != null
    && Math.abs((side.starters_total || 0) - side.score) > 0.05;

  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 border-b border-line pb-2">
        <div className="min-w-0">
          <p className="truncate text-[13.5px] font-semibold text-ink">{side.manager}</p>
          <p className="truncate text-[11.5px] text-ink-faint">{side.name}</p>
        </div>
        <span className="font-serif text-[22px] leading-none text-ink">{pts(side.score)}</span>
      </div>

      <table className="mt-2 w-full">
        <tbody>
          {side.starters.map((p, i) => (
            <tr key={`${p.player_name}-${i}`} className="border-b border-line/40">
              <td className="w-12 py-1 text-[10.5px] uppercase tracking-[0.07em] text-ink-faint">
                {p.slot}
              </td>
              <td className="py-1 text-[12.5px] text-ink">
                <span className="block truncate">{p.player_name}</span>
              </td>
              <td className="w-14 py-1 text-right text-[12.5px] tabular-nums text-ink">
                {pts(p.points)}
              </td>
            </tr>
          ))}
          <tr>
            <td />
            <td className="pt-2 text-[11.5px] uppercase tracking-[0.07em] text-ink-faint">
              Starters
            </td>
            <td className="pt-2 text-right text-[12.5px] font-semibold tabular-nums text-ink">
              {pts(side.starters_total)}
            </td>
          </tr>
        </tbody>
      </table>

      {mismatch && (
        <p className="mt-1 text-[11px] text-bad">
          Starters add to {fmt1(side.starters_total)}, scoreboard says {fmt1(side.score)}.
        </p>
      )}

      {side.bench?.length > 0 && (
        <>
          <button
            onClick={() => setShowBench((b) => !b)}
            className="mt-2 flex items-center gap-1 text-[11.5px] text-ink-muted
              transition-colors hover:text-ink"
          >
            <ChevronDown size={12}
              className={`transition-transform ${showBench ? "rotate-180" : ""}`} />
            Bench · {pts(side.bench_total)} pts left on it
          </button>
          {showBench && (
            <table className="mt-1 w-full">
              <tbody>
                {side.bench.map((p, i) => (
                  <tr key={`${p.player_name}-${i}`} className="border-b border-line/30">
                    <td className="w-12 py-1 text-[10.5px] uppercase tracking-[0.07em]
                      text-ink-faint">{p.position || "—"}</td>
                    <td className="py-1 text-[12.5px] text-ink-muted">
                      <span className="block truncate">{p.player_name}</span>
                    </td>
                    <td className="w-14 py-1 text-right text-[12.5px] tabular-nums
                      text-ink-muted">{pts(p.points)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}

/** The panel under an expanded row. */
function Detail({ game, state, scoringFrom }) {
  if (!game.detail) {
    return (
      <div className="px-4 py-4 text-[12.5px] leading-relaxed text-ink-muted">
        <p>
          Final score only. ESPN serves one static end-of-season roster for every
          week of a migrated season, so there is no honest way to say who was in
          a lineup in {game.year}.
        </p>
        {scoringFrom != null && game.year >= scoringFrom && (
          <p className="mt-2 text-ink-faint">
            Individual player scores for {game.year} <em>are</em> in the archive —
            ask the bot what anyone scored that week. What is missing is whose
            team they were on.
          </p>
        )}
      </div>
    );
  }
  if (state?.loading) {
    return <div className="px-4 py-4 text-[12.5px] text-ink-faint">Loading the lineups…</div>;
  }
  if (state?.error || state?.data?.available === false) {
    return (
      <div className="px-4 py-4 text-[12.5px] text-ink-faint">
        {state?.data?.reason || "Could not load the lineups for this game."}
      </div>
    );
  }
  if (!state?.data) return null;

  return (
    <div className="grid gap-8 px-4 py-4 sm:grid-cols-2">
      {state.data.teams.map((side) => <Lineup key={side.team_id} side={side} />)}
    </div>
  );
}

export default function BoxScores({ apiUrl, years, franchise }) {
  const [log, setLog] = useState(null);
  const [failed, setFailed] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [details, setDetails] = useState({});
  const [sort, setSort] = useState({ key: "date", dir: "desc" });
  // 1,467 games is a lot of table rows to paint for someone who wanted to
  // look at one of them.
  const [limit, setLimit] = useState(150);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiUrl}/stats/games`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (!cancelled) setLog(d); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [apiUrl]);

  // Changing the filters should not leave a row open somewhere off-screen.
  useEffect(() => { setOpenId(null); setLimit(150); }, [years, franchise, sort]);

  const games = useMemo(() => {
    const all = log?.games || [];
    const inYears = (y) => !years?.length || years.includes(y);
    const mine = (g) => franchise === "all" || !franchise
      || g.home_manager === franchise || g.away_manager === franchise;
    const dir = sort.dir === "desc" ? -1 : 1;
    const value = SORTS[sort.key].value;
    return all.filter((g) => inYears(g.year) && mine(g))
      .sort((a, b) => {
        const d = (value(a) - value(b)) * dir;
        // Ties fall back to the calendar, so a sort by margin does not
        // scramble games that were decided by the same amount.
        return d || (b.year * 100 + b.week) - (a.year * 100 + a.week);
      });
  }, [log, years, franchise, sort]);

  // Fetch once per game, whoever asks first. Hovering a row starts it, so by
  // the time the click lands the lineups are usually already here - the
  // request is ~2ms of SQL and one round trip, and the gap between pointing
  // at something and clicking it is longer than that.
  const load = (game) => {
    if (!game.detail) return;
    setDetails((d) => {
      if (d[game.id]) return d;                 // in flight, loaded, or failed
      fetch(`${apiUrl}/stats/games/${game.year}/${game.week}/${game.home_id}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data) => setDetails((x) => ({ ...x, [game.id]: { data } })))
        .catch(() => setDetails((x) => ({ ...x, [game.id]: { error: true } })));
      return { ...d, [game.id]: { loading: true } };
    });
  };

  const open = (game) => {
    if (openId === game.id) { setOpenId(null); return; }
    setOpenId(game.id);
    load(game);
  };

  const onSort = (key) => setSort((s) => (s.key === key
    ? { key, dir: s.dir === "desc" ? "asc" : "desc" }
    : { key, dir: "desc" }));

  if (failed) {
    return <p className="text-[13px] text-ink-faint">The game log could not be loaded.</p>;
  }
  if (!log) {
    return <p className="text-[13px] text-ink-faint">Loading the game log…</p>;
  }
  if (!log.available) {
    return <p className="text-[13px] text-ink-faint">
      The game log appears once league history has been pulled.
    </p>;
  }

  const shown = games.slice(0, limit);

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
        <p className="text-[12px] text-ink-faint">
          {games.length.toLocaleString()} {games.length === 1 ? "game" : "games"}
          {log.detail_from != null && (
            <> · lineups from {log.detail_from}</>
          )}
        </p>
        <div className="flex items-center gap-3 text-[11.5px]">
          <span className="text-ink-faint">Sort</span>
          {Object.entries(SORTS).map(([key, s]) => (
            <button key={key} onClick={() => onSort(key)}
              className={`transition-colors ${sort.key === key
                ? "font-semibold text-ink" : "text-ink-muted hover:text-ink"}`}>
              {s.label}{sort.key === key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}
            </button>
          ))}
        </div>
      </div>

      <div className="border-t border-line">
        {shown.map((g) => {
          const isOpen = openId === g.id;
          const homeWon = g.winner === "home";
          const awayWon = g.winner === "away";
          return (
            <div key={g.id} className="border-b border-line">
              <button
                onClick={() => open(g)}
                onPointerEnter={() => load(g)}
                onFocus={() => load(g)}
                aria-expanded={isOpen}
                className="grid w-full items-center gap-3 px-1 py-2.5 text-left
                  transition-colors hover:bg-surface-hover"
                style={{ gridTemplateColumns:
                  "minmax(5.5rem,auto) minmax(0,1fr) minmax(4.5rem,auto) 1.25rem" }}
              >
                <span className="text-[11.5px] text-ink-faint">
                  {g.year} · Wk {g.week}
                  {g.is_playoff ? (
                    <span className="ml-1.5 text-accent-hover">PO</span>
                  ) : null}
                </span>

                <span className="min-w-0 text-[13px]">
                  <span className={homeWon ? "font-semibold text-ink" : "text-ink-muted"}>
                    {g.home_manager || g.home_name}
                  </span>
                  <span className="text-ink-faint"> v </span>
                  <span className={awayWon ? "font-semibold text-ink" : "text-ink-muted"}>
                    {g.away_manager || g.away_name}
                  </span>
                </span>

                <span className="text-right text-[13px] tabular-nums">
                  <span className={homeWon ? "font-semibold text-ink" : "text-ink-muted"}>
                    {pts(g.home_score)}
                  </span>
                  <span className="text-ink-faint">–</span>
                  <span className={awayWon ? "font-semibold text-ink" : "text-ink-muted"}>
                    {pts(g.away_score)}
                  </span>
                </span>

                <ChevronDown size={14}
                  className={`justify-self-end text-ink-faint transition-transform
                    ${isOpen ? "rotate-180" : ""}`} />
              </button>

              {isOpen && (
                <div className="border-t border-line bg-surface-panel">
                  <Detail game={g} state={details[g.id]} scoringFrom={log.scoring_from} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {games.length > shown.length && (
        <button
          onClick={() => setLimit((n) => n + 300)}
          className="mt-4 border border-line px-3 py-1.5 text-[12.5px] text-ink-muted
            transition-colors hover:bg-surface-hover hover:text-ink"
        >
          Show more · {(games.length - shown.length).toLocaleString()} remaining
        </button>
      )}

      {!games.length && (
        <p className="py-6 text-[13px] text-ink-faint">No games in the selected window.</p>
      )}
    </div>
  );
}
