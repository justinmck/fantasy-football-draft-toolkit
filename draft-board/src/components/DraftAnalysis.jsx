import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * Draft analysis, computed live over whatever seasons are selected.
 *
 * This replaced a gallery of PNGs from a notebook run against a single season.
 * Those could not be filtered, could not be hovered, and quietly aged into
 * showing last year's draft as though it were this one. Serving the picks
 * themselves instead means any window of seasons, and a dot you can point at
 * to find out who it was.
 *
 * SVG by hand rather than a charting library: four charts over a few thousand
 * points does not justify the dependency, and the axes and type then match the
 * tables beside them instead of arriving with a library's own opinions.
 *
 * VORP is value over replacement, and replacement level is set per season from
 * that season's league size - this league has run from eight teams to
 * fourteen, so a single baseline would inflate every pick in the small years.
 *
 * Everything that compares across seasons uses `vorp_adj` instead: VORP in
 * standard deviations of that season's own draft. Raw points are not
 * comparable here. PPR arrived in 2024 and widened the distribution by about
 * a fifth, and a fourteen-team draft makes 224 picks where 2009 made 30, so
 * an all-time leaderboard built on raw VORP was largely a leaderboard of
 * recent seasons. Raw points are still shown beside the adjusted figure -
 * they are what people remember - but they are never what is ranked.
 */

/** Season-adjusted draft value, in standard deviations. */
const fmtSd = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(2)}`);

const AXIS = "rgba(148,163,184,0.22)";
const FAINT = "#64748b";
const ACCENT = "#60a5fa";

const POS_COLOR = {
  QB: "#f472b6", RB: "#34d399", WR: "#60a5fa",
  TE: "#fbbf24", K: "#a78bfa", "D/ST": "#94a3b8", DST: "#94a3b8",
};

export const fmt1 = (v) => (v == null ? "—" : Number(v).toFixed(1));

/**
 * Normal CDF, via Abramowitz & Stegun 7.1.26. Accurate to ~1e-7, which is
 * several orders of magnitude finer than anything reported here needs.
 */
function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-z * z / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937
            + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/**
 * Two-tailed p for a correlation, via Fisher's z transform.
 *
 * r on its own says how tight a relationship is, not whether it is real: with
 * twelve points an r of 0.5 is noise, and with two thousand it is certain.
 * That is the thing a trend line drawn through a cloud most invites you to get
 * wrong, so the number that answers it is reported beside it.
 */
export function pValue(r, n) {
  if (!(n > 3) || !Number.isFinite(r) || Math.abs(r) >= 1) return null;
  const z = Math.atanh(r) * Math.sqrt(n - 3);
  return Math.max(0, Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))));
}

export const fmtP = (p) =>
  p == null ? "" : p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`;

/** Least-squares fit, for the "is this even a trend?" line. */
export function linearFit(points) {
  const n = points.length;
  if (n < 3) return null;
  const sx = points.reduce((a, p) => a + p.x, 0);
  const sy = points.reduce((a, p) => a + p.y, 0);
  const sxx = points.reduce((a, p) => a + p.x * p.x, 0);
  const sxy = points.reduce((a, p) => a + p.x * p.y, 0);
  const d = n * sxx - sx * sx;
  if (!d) return null;
  const slope = (n * sxy - sx * sy) / d;
  const intercept = (sy - slope * sx) / n;
  const my = sy / n;
  const ssTot = points.reduce((a, p) => a + (p.y - my) ** 2, 0);
  const ssRes = points.reduce((a, p) => a + (p.y - (slope * p.x + intercept)) ** 2, 0);
  return { slope, intercept, r: ssTot ? Math.sign(slope) * Math.sqrt(1 - ssRes / ssTot) : 0 };
}

/**
 * A scatter you can point at.
 *
 * Hit-testing is nearest-point-within-a-radius in screen space rather than a
 * handler per circle: two thousand elements each with their own listener is
 * what makes a chart like this feel heavy.
 */
const tick = (v) => {
  const a = Math.abs(v);
  return a >= 100 ? String(Math.round(v))
       : a >= 10 ? v.toFixed(0)
       : a >= 1 ? v.toFixed(1)
       : v.toFixed(2);
};

export function Scatter({ points, xLabel, yLabel, height = 300, fit = true, colorOf, tip,
                   invertY = false, yTick = tick, markZeroCross = false, roundMarks }) {
  const [hover, setHover] = useState(null);
  const wrapRef = useRef(null);

  if (!points.length) {
    return <p className="py-10 text-center text-[13px] text-ink-faint">
      No drafted players in the selected seasons.
    </p>;
  }

  const W = 760, H = height;
  const pad = { t: 16, r: 18, b: 38, l: 50 };
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  const yMin = Math.min(...ys), yMax = Math.max(...ys);
  const yPad = (yMax - yMin) * 0.08 || 1;

  const px = (x) => pad.l + ((x - xMin) / (xMax - xMin || 1)) * (W - pad.l - pad.r);
  // `invertY` flips the axis instead of negating the data. Negating meant the
  // ticks read -1, -7, -14 for first, seventh and last place, and the fitted
  // slope came back with its sign reversed - so the caption said "sloping
  // down" while the line went up.
  const frac = (y) => (y - (yMin - yPad)) / ((yMax + yPad) - (yMin - yPad) || 1);
  const py = (y) => pad.t + (invertY ? frac(y) : 1 - frac(y)) * (H - pad.t - pad.b);

  const f = fit ? linearFit(points) : null;
  const yTicks = [yMin, (yMin + yMax) / 2, yMax];
  const xTicks = [xMin, (xMin + xMax) / 2, xMax];

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scale = W / rect.width;
    const mx = (e.clientX - rect.left) * scale;
    const my = (e.clientY - rect.top) * scale;
    let best = null, bestD = 18 * 18;
    for (const p of points) {
      const d = (px(p.x) - mx) ** 2 + (py(p.y) - my) ** 2;
      if (d < bestD) { bestD = d; best = p; }
    }
    setHover(best ? { p: best, left: (px(best.x) / W) * 100, top: py(best.y) } : null);
  };

  return (
    <div className="relative" ref={wrapRef}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full"
           onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {yTicks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={py(t)} y2={py(t)} stroke={AXIS} />
            <text x={pad.l - 8} y={py(t) + 3.5} textAnchor="end" fontSize="10" fill={FAINT}>
              {yTick(t)}
            </text>
          </g>
        ))}
        {ys.some((v) => v < 0) && yMin < 0 && yMax > 0 && (
          <line x1={pad.l} x2={W - pad.r} y1={py(0)} y2={py(0)}
                stroke="rgba(148,163,184,0.5)" strokeWidth="1" />
        )}

        {/* Round boundaries. Drawn under the points, and derived from the
            selected seasons rather than assumed: this league has run with 8,
            10, 12 and 14 teams, so "round 6" is pick 41 in one era and 71 in
            another. */}
        {(roundMarks || []).map((m) => (
          px(m.pick) > pad.l && px(m.pick) < W - pad.r ? (
            <g key={m.round}>
              <line x1={px(m.pick)} x2={px(m.pick)} y1={H - pad.b - 8} y2={H - pad.b}
                    stroke={AXIS} strokeWidth="1" />
              <text x={px(m.pick)} y={H - pad.b - 12} textAnchor="middle"
                    fontSize="8.5" fill={FAINT} opacity="0.85">R{m.round}</text>
            </g>
          ) : null
        ))}

        {points.map((p, i) => {
          const on = hover?.p === p;
          return (
            <circle key={i} cx={px(p.x)} cy={py(p.y)} r={on ? 5 : 2.6}
                    fill={colorOf ? colorOf(p) : ACCENT}
                    fillOpacity={on ? 1 : 0.55}
                    stroke={on ? "#fff" : "none"} strokeWidth={on ? 1.2 : 0} />
          );
        })}

        {f && (
          <line x1={px(xMin)} y1={py(f.slope * xMin + f.intercept)}
                x2={px(xMax)} y2={py(f.slope * xMax + f.intercept)}
                stroke="#e2e8f0" strokeWidth="1.8" strokeOpacity="0.8" />
        )}

        {/* Where the fitted line crosses zero. Since values are season-adjusted,
            zero is the average player drafted that year, not replacement level -
            so this is the point at which the average pick stops beating the
            room rather than stops being startable. */}
        {markZeroCross && f && f.slope !== 0 && (() => {
          const x0 = -f.intercept / f.slope;
          if (!(x0 > xMin && x0 < xMax)) return null;
          return (
            <g>
              <line x1={px(x0)} x2={px(x0)} y1={pad.t} y2={H - pad.b}
                    stroke="#f87171" strokeWidth="1.3" strokeDasharray="4 3" opacity="0.9" />
              <text x={px(x0) + 6} y={pad.t + 11} fontSize="9.5" fill="#f87171">
                avg pick = draft average · #{Math.round(x0)}
              </text>
            </g>
          );
        })()}

        {xTicks.map((t, i) => (
          <text key={i} x={px(t)} y={H - pad.b + 16} textAnchor="middle"
                fontSize="10" fill={FAINT}>{tick(t)}</text>
        ))}
        <text x={(W + pad.l) / 2} y={H - 6} textAnchor="middle" fontSize="10.5" fill={FAINT}>
          {xLabel}
        </text>
        <text x={12} y={H / 2} textAnchor="middle" fontSize="10.5" fill={FAINT}
              transform={`rotate(-90 12 ${H / 2})`}>{yLabel}</text>
      </svg>

      {hover && (
        <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full
          whitespace-nowrap border border-line bg-surface-sunken px-2.5 py-1.5 text-[12px]
          shadow-xl"
             style={{ left: `${hover.left}%`, top: `${(hover.top / H) * 100}%`, marginTop: -8 }}>
          {tip(hover.p)}
        </div>
      )}

      {f && (
        <p className="mt-1 text-right text-[11px] text-ink-faint">
          trend r = {f.r.toFixed(2)} · R² = {(f.r * f.r).toFixed(2)} ·{" "}
          {fmtP(pValue(f.r, points.length))} · n = {points.length.toLocaleString()}
        </p>
      )}
    </div>
  );
}

/** Ranked horizontal bars, hoverable. */
export function Bars({ rows, format, note }) {
  if (!rows.length) return <p className="py-6 text-[13px] text-ink-faint">{note}</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
  const diverging = rows.some((r) => r.value < 0);
  return (
    <div className="divide-y divide-line/40">
      {rows.map((r) => (
        <div key={r.label} title={r.title || ""}
             className="grid items-center gap-3 py-1.5 hover:bg-surface-hover/40"
             style={{ gridTemplateColumns: "minmax(7rem,12rem) minmax(0,1fr) 6.5rem" }}>
          <span className="truncate text-[12.5px] text-ink">{r.label}</span>
          <span className="relative block h-2.5 w-full bg-surface-hover">
            <span className="absolute top-0 h-full"
                  style={{
                    background: r.color || "rgba(96,165,250,0.75)",
                    left: diverging ? (r.value < 0 ? `${50 - (Math.abs(r.value) / max) * 50}%` : "50%") : 0,
                    width: `${(Math.abs(r.value) / max) * (diverging ? 50 : 100)}%`,
                  }} />
          </span>
          <span className="text-right text-[12.5px] tabular-nums text-ink-muted">
            {format(r.value)}
            {r.n != null && (
              <span className="ml-1.5 text-[10.5px] text-ink-faint">n={r.n}</span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

export const Panel = ({ title, blurb, children, footnote }) => (
  <section className="border border-line bg-surface-panel p-5">
    <h3 className="font-serif text-[18px] text-ink">{title}</h3>
    <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-ink-muted">{blurb}</p>
    <div className="mt-4">{children}</div>
    {footnote && <p className="mt-2 text-[11.5px] text-ink-faint">{footnote}</p>}
  </section>
);

export default function DraftAnalysis({ apiUrl, years }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`${apiUrl}/stats/draft`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { if (live) setData(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [apiUrl]);

  const picks = useMemo(() => {
    const all = data?.picks || [];
    return years?.length ? all.filter((p) => years.includes(p.year)) : all;
  }, [data, years]);

  // Median first pick of each round across the selected seasons. Median, not
  // minimum: with mixed league sizes the minimum would put every boundary at
  // the eight-team position and compress the whole axis.
  const roundMarks = useMemo(() => {
    const firsts = {};
    for (const p of picks) {
      if (!p.round || !p.pick) continue;
      const k = `${p.year}|${p.round}`;
      firsts[k] = Math.min(firsts[k] ?? Infinity, p.pick);
    }
    const byRound = {};
    for (const [k, v] of Object.entries(firsts)) {
      const r = Number(k.split("|")[1]);
      (byRound[r] ||= []).push(v);
    }
    return Object.entries(byRound)
      .map(([r, vals]) => {
        const sorted = vals.sort((a, b) => a - b);
        return { round: Number(r), pick: sorted[Math.floor(sorted.length / 2)] };
      })
      .filter((m) => m.round > 1)
      .sort((a, b) => a.round - b.round);
  }, [picks]);

  const byRound = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      if (!p.round) continue;
      (agg[p.round] ||= { label: `Round ${p.round}`, round: p.round, total: 0, n: 0 });
      agg[p.round].total += p.vorp_adj ?? 0;
      agg[p.round].n += 1;
    }
    return Object.values(agg).sort((a, b) => a.round - b.round)
      .map((r) => ({ label: r.label, value: r.total / r.n, n: r.n }));
  }, [picks]);

  // Measured over each position's own starter depth, not over everyone
  // drafted - see the server note on `position_depth`.
  const byPosition = useMemo(() => {
    const rows = (data?.position_depth || [])
      .filter((r) => !years?.length || years.includes(r.year));
    const agg = {};
    for (const r of rows) {
      (agg[r.position] ||= { label: r.position, total: 0, n: 0 });
      agg[r.position].total += (r.mean_vorp_adj ?? 0) * r.counted;
      agg[r.position].n += r.counted;
    }
    return Object.values(agg)
      .filter((r) => r.n)
      .map((r) => ({ label: r.label, value: r.total / r.n, n: r.n,
                     color: POS_COLOR[r.label] }))
      .sort((a, b) => b.value - a.value);
  }, [data, years]);

  const byFranchise = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      (agg[p.franchise] ||= { label: p.franchise, total: 0, n: 0 });
      agg[p.franchise].total += p.vorp_adj ?? 0;
      agg[p.franchise].n += 1;
    }
    return Object.values(agg)
      // Twenty-five picks is roughly two drafts. Ten let a single good season
      // top the table, which is a fact about sample size, not about drafting.
      .filter((r) => r.n >= 25)
      .map((r) => ({ label: r.label, value: r.total / r.n, n: r.n }))
      .sort((a, b) => b.value - a.value);
  }, [picks]);

  // One point per team-season: did drafting well lead to finishing well?
  const teamSeasons = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      if (p.standing == null) continue;
      const k = `${p.year}|${p.franchise}`;
      (agg[k] ||= { year: p.year, franchise: p.franchise, standing: p.standing, total: 0, n: 0 });
      agg[k].total += p.vorp_adj ?? 0;
      agg[k].n += 1;
    }
    return Object.values(agg).filter((r) => r.n >= 5)
      .map((r) => ({ ...r, x: r.total / r.n, y: r.standing }));
  }, [picks]);

  // Ranked on the season-adjusted figure, which is the whole point: on raw
  // VORP half of this list was 2024 onward, three seasons out of eighteen.
  const steals = useMemo(() => [...picks]
    .filter((p) => p.adp != null && p.vorp_adj != null)
    .sort((a, b) => b.vorp_adj - a.vorp_adj).slice(0, 10), [picks]);
  const busts = useMemo(() => [...picks]
    .filter((p) => p.pick <= 36 && p.vorp_adj != null)
    .sort((a, b) => a.vorp_adj - b.vorp_adj).slice(0, 10), [picks]);

  if (failed) {
    return <p className="text-[13.5px] text-ink-faint">Draft analysis is unavailable.</p>;
  }
  if (!data) {
    return <p className="text-[13.5px] text-ink-faint">Loading the draft archive…</p>;
  }

  const scatter = picks.filter((p) => p.pick != null)
    .map((p) => ({ ...p, x: p.pick, y: p.vorp_adj }))
    .filter((p) => p.y != null);

  return (
    <div className="grid gap-5">
      <Panel
        title="Draft pick vs. value returned"
        blurb={`Every drafted player in the selected seasons: where they were taken against
                the value they returned, measured in standard deviations of that season's own
                draft. The spread inside each round is the point — late picks regularly beat
                early ones. Hover any dot for the player.
                ${picks.length.toLocaleString()} picks shown.`}
        footnote="Coloured by position. Value is season-adjusted: PPR arrived in 2024 and
                  widened the spread by about a fifth, and a fourteen-team draft makes far
                  more picks than an eight-team one, so raw points would rank recent seasons
                  above the rest by construction. Zero is the average player drafted that
                  year. The red line is where the fitted trend crosses it — past that point
                  the average pick stops beating the room. The spread does not collapse
                  there: the hits keep coming all draft, they just stop being the
                  expectation."
      >
        <Scatter
          points={scatter} xLabel="Draft pick" yLabel="Draft value (season σ)"
          height={330} markZeroCross
          roundMarks={roundMarks}
          colorOf={(p) => POS_COLOR[p.position] || ACCENT}
          tip={(p) => (
            <>
              <span className="font-semibold text-ink">{p.player}</span>
              <span className="text-ink-faint"> · {p.position} · {p.year}</span>
              <br />
              <span className="text-ink-muted">
                Pick {p.pick} · {p.franchise} · {fmtSd(p.vorp_adj)}σ
                <span className="text-ink-faint"> ({fmt1(p.vorp)} pts)</span>
              </span>
            </>
          )}
        />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Where the value comes from, by round"
               blurb="Average value per pick, by round, in standard deviations of that
                      season's draft. This is the shape the scatter above is made of: the
                      drop is steep early and flat for most of the draft."
               footnote="Later rounds thin out as league and draft size changed over the
                         years. Season-adjusted, so a round is not flattered by how many
                         of its picks happen to fall in PPR seasons.">
          <Bars rows={byRound} format={fmtSd} note="No picks in range." />
        </Panel>

        <Panel title="Who drafts best"
               blurb="Average value per pick, by manager, in standard deviations of each
                      season's draft. Twenty-five-pick minimum, across every team name they
                      have run."
               footnote="Average rather than total, so a manager with more seasons isn't
                         rewarded for volume alone — and season-adjusted, so neither is one
                         who happens to have drafted more often since PPR arrived.">
          <Bars rows={byFranchise} format={fmtSd} note="Not enough picks in range." />
        </Panel>
      </div>

      <Panel
        title="Positional value, at starter depth"
        blurb="Average value of the players who actually start: the top few at each position
               each season, where 'few' is that season's league size times the lineup
               requirement, in standard deviations of that season's draft. Running backs are
               worth the early picks; defences are not."
        footnote="Measured this way on purpose. Averaging over everyone drafted compares how
                  deep people draft a position, not what it is worth - 680 drafted receivers
                  are mostly unstartable and drag the mean to nothing, while nearly every
                  drafted kicker is a starter. Same slice of each pool, so the six are
                  comparable. n is the number of starter-slots counted."
      >
        <Bars rows={byPosition} format={fmtSd} note="No picks in range." />
      </Panel>

      <Panel
        title="Did drafting well actually win anything?"
        blurb="One dot per team-season: average draft value against where they finished.
               First place is at the top, so a line rising to the right means better drafts
               really did finish higher. A negative r says the same thing — finishing
               position goes *down* as draft value goes up, and lower is better."
      >
        <Scatter
          points={teamSeasons}
          xLabel="Average draft value per pick (season σ)"
          yLabel="Finish (1st at top)" height={290}
          invertY
          // Finishing position is an integer; "7.5th place" is not a thing.
          yTick={(v) => String(Math.round(v))}
          tip={(p) => (
            <>
              <span className="font-semibold text-ink">{p.franchise}</span>
              <span className="text-ink-faint"> · {p.year}</span>
              <br />
              <span className="text-ink-muted">
                Finished {p.standing} · {fmtSd(p.x)}σ per pick
              </span>
            </>
          )}
        />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Best picks on record"
               blurb="The highest value any drafted player returned, in the selected seasons.">
          <PickList rows={steals} />
        </Panel>
        <Panel title="Worst early picks"
               blurb="Taken in the first three rounds and didn't return it.">
          <PickList rows={busts} />
        </Panel>
      </div>
    </div>
  );
}

const PickList = ({ rows }) => (
  <div className="divide-y divide-line/40">
    {rows.map((p, i) => (
      <div key={`${p.year}-${p.pick}-${i}`}
           className="flex items-baseline justify-between gap-3 py-1.5 hover:bg-surface-hover/40">
        <span className="min-w-0 text-[13px] text-ink">
          <span className="truncate">{p.player}</span>
          <span className="text-ink-faint"> · {p.position} · {p.year}</span>
          <span className="block truncate text-[11.5px] text-ink-faint">{p.franchise}</span>
        </span>
        <span className="shrink-0 text-right text-[12.5px] tabular-nums text-ink-muted">
          pick {p.pick} · {fmtSd(p.vorp_adj)}σ
          <span className="block text-[11px] text-ink-faint">{fmt1(p.vorp)} pts</span>
        </span>
      </div>
    ))}
    {!rows.length && <p className="py-6 text-[13px] text-ink-faint">Nothing in range.</p>}
  </div>
);
