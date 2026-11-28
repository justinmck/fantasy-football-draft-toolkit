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
 */

const AXIS = "rgba(148,163,184,0.22)";
const FAINT = "#64748b";
const ACCENT = "#60a5fa";

const POS_COLOR = {
  QB: "#f472b6", RB: "#34d399", WR: "#60a5fa",
  TE: "#fbbf24", K: "#a78bfa", "D/ST": "#94a3b8", DST: "#94a3b8",
};

const fmt1 = (v) => (v == null ? "—" : Number(v).toFixed(1));

/** Least-squares fit, for the "is this even a trend?" line. */
function linearFit(points) {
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
function Scatter({ points, xLabel, yLabel, height = 300, fit = true, colorOf, tip }) {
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
  const py = (y) => pad.t + (1 - (y - (yMin - yPad)) / ((yMax + yPad) - (yMin - yPad) || 1))
                            * (H - pad.t - pad.b);

  const f = fit ? linearFit(points) : null;
  const yTicks = [yMin, (yMin + yMax) / 2, yMax];
  const xTicks = [xMin, Math.round((xMin + xMax) / 2), xMax];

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
              {Math.round(t)}
            </text>
          </g>
        ))}
        {ys.some((v) => v < 0) && yMin < 0 && yMax > 0 && (
          <line x1={pad.l} x2={W - pad.r} y1={py(0)} y2={py(0)}
                stroke="rgba(148,163,184,0.5)" strokeWidth="1" />
        )}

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

        {xTicks.map((t, i) => (
          <text key={i} x={px(t)} y={H - pad.b + 16} textAnchor="middle"
                fontSize="10" fill={FAINT}>{t}</text>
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
          trend r = {f.r.toFixed(2)}
        </p>
      )}
    </div>
  );
}

/** Ranked horizontal bars, hoverable. */
function Bars({ rows, format, note }) {
  if (!rows.length) return <p className="py-6 text-[13px] text-ink-faint">{note}</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 1);
  const diverging = rows.some((r) => r.value < 0);
  return (
    <div className="divide-y divide-line/40">
      {rows.map((r) => (
        <div key={r.label} title={r.title || ""}
             className="grid items-center gap-3 py-1.5 hover:bg-surface-hover/40"
             style={{ gridTemplateColumns: "minmax(7rem,13rem) minmax(0,1fr) 4.5rem" }}>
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
          </span>
        </div>
      ))}
    </div>
  );
}

const Panel = ({ title, blurb, children, footnote }) => (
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

  const byPosition = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      if (!p.position) continue;
      (agg[p.position] ||= { label: p.position, value: 0, n: 0 });
      agg[p.position].value += p.vorp;
      agg[p.position].n += 1;
    }
    return Object.values(agg)
      .map((r) => ({ ...r, color: POS_COLOR[r.label], title: `${r.n} picks` }))
      .sort((a, b) => b.value - a.value);
  }, [picks]);

  const byFranchise = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      (agg[p.franchise] ||= { label: p.franchise, total: 0, n: 0 });
      agg[p.franchise].total += p.vorp;
      agg[p.franchise].n += 1;
    }
    return Object.values(agg)
      .filter((r) => r.n >= 10)
      .map((r) => ({ label: r.label, value: r.total / r.n, title: `${r.n} picks` }))
      .sort((a, b) => b.value - a.value);
  }, [picks]);

  // One point per team-season: did drafting well lead to finishing well?
  const teamSeasons = useMemo(() => {
    const agg = {};
    for (const p of picks) {
      if (p.standing == null) continue;
      const k = `${p.year}|${p.franchise}`;
      (agg[k] ||= { year: p.year, franchise: p.franchise, standing: p.standing, total: 0, n: 0 });
      agg[k].total += p.vorp;
      agg[k].n += 1;
    }
    return Object.values(agg).filter((r) => r.n >= 5)
      .map((r) => ({ x: r.total / r.n, y: r.standing, ...r }));
  }, [picks]);

  const steals = useMemo(() => [...picks].filter((p) => p.adp != null)
    .sort((a, b) => b.vorp - a.vorp).slice(0, 10), [picks]);
  const busts = useMemo(() => [...picks].filter((p) => p.pick <= 36)
    .sort((a, b) => a.vorp - b.vorp).slice(0, 10), [picks]);

  if (failed) {
    return <p className="text-[13.5px] text-ink-faint">Draft analysis is unavailable.</p>;
  }
  if (!data) {
    return <p className="text-[13.5px] text-ink-faint">Loading the draft archive…</p>;
  }

  const scatter = picks.filter((p) => p.pick != null)
    .map((p) => ({ ...p, x: p.pick, y: p.vorp }));

  return (
    <div className="grid gap-5">
      <Panel
        title="Draft pick vs. value returned"
        blurb={`Every drafted player in the selected seasons: where they were taken against
                the value they returned above a replacement-level starter. The spread inside
                each round is the point — late picks regularly beat early ones. Hover any dot
                for the player. ${picks.length.toLocaleString()} picks shown.`}
        footnote="Coloured by position. Replacement level is set per season from that season's
                  league size, so an eight-team year is not graded against a fourteen-team one."
      >
        <Scatter
          points={scatter} xLabel="Draft pick" yLabel="VORP" height={330}
          colorOf={(p) => POS_COLOR[p.position] || ACCENT}
          tip={(p) => (
            <>
              <span className="font-semibold text-ink">{p.player}</span>
              <span className="text-ink-faint"> · {p.position} · {p.year}</span>
              <br />
              <span className="text-ink-muted">
                Pick {p.pick} · {p.franchise} · VORP {fmt1(p.vorp)}
              </span>
            </>
          )}
        />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Where the value sits, by position"
               blurb="Total value above replacement returned by each position's drafted players.">
          <Bars rows={byPosition} format={(v) => Math.round(v).toLocaleString()}
                note="No picks in range." />
        </Panel>

        <Panel title="Who drafts best"
               blurb="Average value per pick, by franchise. Ten-pick minimum, grouped by manager."
               footnote="Average rather than total, so a manager with more seasons isn't
                         rewarded for volume alone.">
          <Bars rows={byFranchise} format={fmt1} note="Not enough picks in range." />
        </Panel>
      </div>

      <Panel
        title="Did drafting well actually win anything?"
        blurb="One dot per team-season: average draft value against where they finished. The
               y-axis runs 1st at the top, so a line sloping down means better drafts really
               did finish higher."
      >
        <Scatter
          points={teamSeasons.map((r) => ({ ...r, y: -r.standing }))}
          xLabel="Average VORP per pick" yLabel="Finish (1st at top)" height={290}
          tip={(p) => (
            <>
              <span className="font-semibold text-ink">{p.franchise}</span>
              <span className="text-ink-faint"> · {p.year}</span>
              <br />
              <span className="text-ink-muted">
                Finished {p.standing} · {fmt1(p.x)} VORP per pick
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
        <span className="min-w-0 truncate text-[13px] text-ink">
          {p.player}
          <span className="text-ink-faint"> · {p.position} · {p.year}</span>
        </span>
        <span className="shrink-0 text-right text-[12.5px] tabular-nums text-ink-muted">
          pick {p.pick} · {fmt1(p.vorp)}
        </span>
      </div>
    ))}
    {!rows.length && <p className="py-6 text-[13px] text-ink-faint">Nothing in range.</p>}
  </div>
);
