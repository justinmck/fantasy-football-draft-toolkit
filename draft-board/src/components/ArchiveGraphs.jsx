import React from "react";

/**
 * The archive, drawn.
 *
 * Inline SVG rather than a charting library: three charts over at most twenty
 * points each does not justify 100 kB of dependency, and hand-drawn axes mean
 * the type and the rules match the tables beside them instead of arriving with
 * a library's own opinions.
 *
 * Every chart here answers a question the tables can only imply. The scoring
 * line is the clearest: a column of numbers shows 77 then 106, but the shape
 * is what makes it obvious that something changed by rule rather than by
 * degree.
 */

const AXIS = "rgba(148,163,184,0.25)";
const INK_FAINT = "#64748b";

function LineChart({ points, breakAt, breakLabel, yLabel }) {
  if (!points?.length) return null;

  const W = 720, H = 260;
  const pad = { t: 14, r: 16, b: 30, l: 44 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  // Padded so the line never runs along the frame, and never zero-based:
  // the question is how the level moved, not how far it is from zero.
  const yMin = Math.floor((Math.min(...ys) - 6) / 10) * 10;
  const yMax = Math.ceil((Math.max(...ys) + 6) / 10) * 10;

  const px = (x) => pad.l + ((x - xMin) / (xMax - xMin || 1)) * (W - pad.l - pad.r);
  const py = (y) => pad.t + (1 - (y - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);

  const path = points.map((p, i) => `${i ? "L" : "M"}${px(p.x)},${py(p.y)}`).join(" ");
  const ticks = [yMin, (yMin + yMax) / 2, yMax];
  // Every other year, so the labels never collide at this width.
  const xTicks = points.filter((_, i) => i % 2 === 0 || i === points.length - 1);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
         aria-label={yLabel}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={py(t)} y2={py(t)} stroke={AXIS} strokeWidth="1" />
          <text x={pad.l - 8} y={py(t) + 3.5} textAnchor="end"
                fontSize="10" fill={INK_FAINT}>{Math.round(t)}</text>
        </g>
      ))}

      {breakAt != null && px(breakAt) > pad.l && (
        <g>
          <line x1={px(breakAt)} x2={px(breakAt)} y1={pad.t} y2={H - pad.b}
                stroke="#60a5fa" strokeWidth="1" strokeDasharray="3 3" opacity="0.8" />
          <text x={px(breakAt) + 5} y={pad.t + 10} fontSize="9.5" fill="#60a5fa"
                letterSpacing="0.06em">{breakLabel}</text>
        </g>
      )}

      <path d={path} fill="none" stroke="#60a5fa" strokeWidth="2"
            strokeLinejoin="round" strokeLinecap="round" />
      {points.map((p) => (
        <circle key={p.x} cx={px(p.x)} cy={py(p.y)} r="2.8"
                fill={p.highlight ? "#93c5fd" : "#60a5fa"}>
          <title>{`${p.x}: ${p.y}`}</title>
        </circle>
      ))}

      {xTicks.map((p) => (
        <text key={p.x} x={px(p.x)} y={H - pad.b + 15} textAnchor="middle"
              fontSize="10" fill={INK_FAINT}>{p.x}</text>
      ))}
    </svg>
  );
}

/**
 * Ranked horizontal bars. The label is the row, the bar is the comparison.
 *
 * Zero rows are dropped by default, because a list of everyone who has never
 * won a title is not a chart. Where zero is a real measurement rather than an
 * absence - a win percentage of .000 - the caller turns that off, or the
 * franchise silently disappears from its own league.
 */
function BarRows({ rows, format, max, zeroNote, dropZero = true }) {
  if (!rows?.length) return null;
  const top = Math.max(max ?? Math.max(...rows.map((r) => r.value)), 1);
  const shown = dropZero ? rows.filter((r) => r.value > 0) : rows;
  return (
    <div className="divide-y divide-line/40">
      {(shown.length ? shown : rows).map((r) => (
        <div key={r.label} title={r.title || ""}
             className="grid items-center gap-3 py-1.5"
             style={{ gridTemplateColumns: "minmax(8rem,14rem) minmax(0,1fr) 3.5rem" }}>
          <span className="truncate text-[12.5px] text-ink" title={r.label}>{r.label}</span>
          <span className="h-2.5 w-full bg-surface-hover">
            <span className="block h-full bg-accent/75"
                  style={{ width: `${Math.max(0, Math.min(1, r.value / top)) * 100}%` }} />
          </span>
          <span className="text-right text-[12.5px] tabular-nums text-ink-muted">
            {format(r.value)}
          </span>
        </div>
      ))}
      {!shown.length && zeroNote && (
        <p className="py-3 text-[12.5px] text-ink-faint">{zeroNote}</p>
      )}
    </div>
  );
}

/**
 * The top three on a podium, the rest as bars underneath.
 *
 * A ranked bar chart is the right shape for "who has won most" but the wrong
 * shape for a trophy cabinet: the winner looks like the top row of a table.
 * Three blocks and a step up to the middle says the same numbers in the
 * language the subject is actually in.
 *
 * Ties share a place and share a height. Two managers on three titles are
 * both second, and neither is pushed down to third - the alternative is
 * picking one on alphabetical order and calling it a ranking.
 */
function Podium({ rows, format, max, dropZero = true }) {
  const ranked = dropZero ? rows.filter((r) => r.value > 0) : rows;

  // Distinct values, so a tie does not consume two of the three places.
  const places = [...new Set(ranked.map((r) => r.value))].slice(0, 3);
  // Fewer than three places is not a podium - two blocks and a gap reads as a
  // rendering fault. A narrow enough season filter can produce it, so fall
  // back to the bars rather than to an empty panel.
  if (places.length < 3) {
    return <BarRows rows={ranked} format={format} max={max} dropZero={dropZero} />;
  }
  const top = places.map((v) => ranked.filter((r) => r.value === v));
  const rest = ranked.filter((r) => !places.includes(r.value));

  // Second, first, third - the order they stand in, not the order they rank.
  const order = [1, 0, 2];
  // Indexed by place, not by position on the page. Writing these in the order
  // they are drawn put the winner on the short block.
  const HEIGHT = ["h-28", "h-20", "h-14"];
  const TONE = [
    "bg-accent/45 border-accent/70",
    "bg-accent/30 border-accent/50",
    "bg-accent/20 border-accent/40",
  ];
  const ORDINAL = ["1st", "2nd", "3rd"];

  return (
    <div>
      <div className="grid grid-cols-3 items-end gap-2 sm:gap-3">
        {order.map((place) => {
          const group = top[place];
          if (!group) return <div key={place} />;
          return (
            <div key={place} className="flex flex-col items-center">
              {/* Names above, the count inside. Both a count and a rank
                  printed as bare numerals put "3" above a block marked 2 and
                  "2" above a block marked 3, which reads as a mistake - so
                  the rank is spelled as an ordinal and only one number on
                  each column is a number. */}
              <div className="mb-1.5 flex min-h-[2.75rem] flex-col items-center justify-end gap-0.5">
                {group.map((r) => (
                  <span key={r.label}
                        className="max-w-full truncate text-center text-[12.5px] text-ink"
                        title={r.label}>
                    {r.label}
                  </span>
                ))}
              </div>
              <div className={`flex w-full flex-col items-center justify-between border-t
                py-1.5 ${HEIGHT[place]} ${TONE[place]}`}>
                <span className="font-serif text-[20px] leading-none text-ink">
                  {format(group[0].value)}
                </span>
                <span className="text-[10px] uppercase tracking-[0.1em] text-ink-muted">
                  {ORDINAL[place]}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {rest.length > 0 && (
        <div className="mt-4 border-t border-line pt-2">
          <BarRows rows={rest} format={format} dropZero={dropZero}
                   max={max ?? Math.max(...ranked.map((r) => r.value), 1)} />
        </div>
      )}
    </div>
  );
}

const Panel = ({ title, blurb, children, footnote }) => (
  <section className="border border-line bg-surface-panel p-5">
    <h3 className="font-serif text-[18px] text-ink">{title}</h3>
    <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-ink-muted">{blurb}</p>
    <div className="mt-4">{children}</div>
    {footnote && <p className="mt-3 text-[11.5px] text-ink-faint">{footnote}</p>}
  </section>
);

export default function ArchiveGraphs({ stats, franchises, years }) {
  if (!stats?.available) return null;

  const inYears = (y) => !years?.length || years.includes(y);
  const luck = (stats.luck || []).filter((r) => inYears(r.year));
  // ESPN's draft-day projected finish, published from 2021 only.
  const projected = (stats.standings || [])
    .filter((r) => inYears(r.year) && r.beat_projection != null);
  const overachievers = [...projected].sort((a, b) => b.beat_projection - a.beat_projection)
    .slice(0, 8)
    .map((r) => ({ label: `${r.franchise} ${r.year}`, value: r.beat_projection,
                   title: `projected ${r.projected}, finished ${r.final_standing}` }));
  const underachievers = [...projected].sort((a, b) => a.beat_projection - b.beat_projection)
    .slice(0, 8)
    .map((r) => ({ label: `${r.franchise} ${r.year}`, value: -r.beat_projection,
                   title: `projected ${r.projected}, finished ${r.final_standing}` }));

  const luckiest = luck.slice(0, 8).map((r) => ({
    label: `${r.franchise} ${r.year}`, value: r.diff,
  }));
  const unluckiest = luck.slice(-8).reverse().map((r) => ({
    label: `${r.franchise} ${r.year}`, value: r.diff,
  }));

  const scoring = (stats.scoring || []).map((s) => ({
    x: s.year, y: s.avg_score, highlight: s.ppr,
  }));

  const byWin = [...franchises]
    .filter((f) => f.seasons >= 3)
    .sort((a, b) => b.win_pct - a.win_pct)
    .map((f) => ({ label: f.name, value: f.win_pct }));

  const byTitles = [...franchises]
    .sort((a, b) => b.titles - a.titles || b.seasons - a.seasons)
    .map((f) => ({ label: f.name, value: f.titles }));

  const byLast = [...franchises]
    .sort((a, b) => b.last_places - a.last_places || b.seasons - a.seasons)
    .map((f) => ({ label: f.name, value: f.last_places }));

  return (
    <div className="grid gap-5">
      <Panel
        title="League scoring, 2009 to now"
        blurb="Average points per team per played regular-season week. The step in 2024 is the
               move from standard scoring to PPR — a rule change, not a sudden outbreak of
               competence."
        footnote="Not zero-based: the question is how the level moved, not how far it sits
                  above zero."
      >
        <LineChart points={scoring} breakAt={stats.ppr_from} breakLabel="PPR"
                   yLabel="Average points per team-week by season" />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title="All-time win percentage"
          blurb="Franchises with at least three seasons, grouped by manager so a rename or a
                 move between team slots doesn't split a record in two."
        >
          {/* .000 is a record, not a blank, so zero rows stay. */}
          <Podium rows={byWin} dropZero={false}
                  max={Math.max(...byWin.map((r) => r.value), 0.6)}
                  format={(v) => v.toFixed(3).replace(/^0/, "")} />
        </Panel>

        <Panel
          title="Championships"
          blurb="Titles won. The champion is whoever wins the final, which in most
                 years is not the team that finished first in the regular season."
          footnote="Managers level on titles share a place rather than being separated by
                    something that isn't titles."
        >
          {byTitles.some((r) => r.value > 0)
            ? <Podium rows={byTitles} format={(v) => String(v)} />
            : <p className="py-3 text-[12.5px] text-ink-faint">
                No titles recorded for the selected seasons.
              </p>}
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title="Luckiest seasons"
          blurb="Wins above what their scoring deserved. Expected wins asks, each week, what
                 fraction of the league you outscored - so it keeps the scoring and throws away
                 the schedule."
        >
          <BarRows rows={luckiest} format={(v) => `+${v.toFixed(1)}`}
                   max={Math.max(...luck.map((r) => Math.abs(r.diff)), 1)}
                   zeroNote="No seasons in range." />
        </Panel>
        <Panel
          title="Unluckiest seasons"
          blurb="The same number the other way: teams that scored like a contender and lost
                 anyway, because the schedule put their good weeks against someone's better
                 ones."
        >
          <BarRows rows={unluckiest.map((r) => ({ ...r, value: Math.abs(r.value) }))}
                   format={(v) => `-${v.toFixed(1)}`}
                   max={Math.max(...luck.map((r) => Math.abs(r.diff)), 1)}
                   zeroNote="No seasons in range." />
        </Panel>
      </div>

      {projected.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel
            title="Beat the projection"
            blurb="Places finished above where ESPN projected them on draft day. Projections
                   only exist from 2021, so this covers the recent seasons only."
          >
            <BarRows rows={overachievers} format={(v) => `+${v}`}
                     max={Math.max(...projected.map((r) => Math.abs(r.beat_projection)), 1)}
                     zeroNote="No projections in range." />
          </Panel>
          <Panel
            title="Fell short of it"
            blurb="The same number the other way. The record is a team projected first and
                   finishing last."
          >
            <BarRows rows={underachievers} format={(v) => `-${v}`}
                     max={Math.max(...projected.map((r) => Math.abs(r.beat_projection)), 1)}
                     zeroNote="No projections in range." />
          </Panel>
        </div>
      )}

      <Panel
        title="Last-place finishes"
        blurb="The other end of the table. League size changed from eight to fourteen, so
               'last' means a different depth of misery depending on the year."
      >
        <BarRows rows={byLast} format={(v) => String(v)}
                 zeroNote="No last-place finishes for the selected seasons." />
      </Panel>
    </div>
  );
}
