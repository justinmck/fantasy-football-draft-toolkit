import React, { useEffect, useMemo, useState } from "react";

import { Bars, Panel, Scatter, fmt1, fmtP, linearFit, pValue } from "./DraftAnalysis";

/**
 * What a manager actually did, with the schedule taken out.
 *
 * A record is three things stacked: the players you drafted, the players you
 * added afterwards, and the draw. The draw is already measured - expected
 * wins keeps the scoring and throws the schedule away - so the rest is the
 * roster, and `roster_weeks` says who owned each player the week he scored.
 *
 * Everything here is *started* points, because points on a bench are not a
 * record, and everything is indexed to the league average of its own season,
 * so 2023 and 2025 compare despite PPR arriving in 2024.
 */

const idx = (v) => (v == null ? "—" : v.toFixed(2));

export default function SkillAnalysis({ apiUrl, years }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`${apiUrl}/stats/skill`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { if (live) setData(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [apiUrl]);

  // Honours the shared season picker, but it can only ever show the seasons
  // ESPN keeps weekly rosters for - narrowing past those empties it.
  const teams = useMemo(() => {
    const all = data?.teams || [];
    return years?.length ? all.filter((t) => years.includes(t.year)) : all;
  }, [data, years]);

  const byManager = useMemo(() => {
    const agg = {};
    for (const t of teams) {
      const a = (agg[t.manager] ||= { manager: t.manager, n: 0,
                                      drafted: 0, acquired: 0, bench: 0, exp: 0 });
      a.n += 1;
      a.drafted += t.drafted_idx ?? 0;
      a.acquired += t.acquired_idx ?? 0;
      a.bench += t.bench_idx ?? 0;
      a.exp += t.expected_wins ?? 0;
    }
    return Object.values(agg)
      .filter((a) => a.n >= 3)
      .map((a) => ({ ...a, drafted: a.drafted / a.n, acquired: a.acquired / a.n,
                     bench: a.bench / a.n, exp: a.exp / a.n }))
      .sort((x, y) => y.drafted - x.drafted);
  }, [teams]);

  if (failed) return <p className="text-[13.5px] text-ink-faint">Skill analysis is unavailable.</p>;
  if (!data) return <p className="text-[13.5px] text-ink-faint">Loading…</p>;
  if (!teams.length) {
    return (
      <p className="text-[13.5px] text-ink-faint">
        No weekly rosters in the selected seasons — these only exist from{" "}
        {data.from_season}.
      </p>
    );
  }
  if (!data.available) {
    return (
      <p className="text-[13.5px] text-ink-faint">
        This needs weekly rosters, which have not been pulled yet.
      </p>
    );
  }

  const draftPts = teams.filter((t) => t.drafted_idx != null)
    .map((t) => ({ ...t, x: t.drafted_idx, y: t.expected_wins }));
  const acqPts = teams.filter((t) => t.acquired_idx != null)
    .map((t) => ({ ...t, x: t.acquired_idx, y: t.expected_wins }));

  const fitDraft = linearFit(draftPts);
  const fitAcq = linearFit(acqPts);

  const tip = (p) => (
    <>
      <span className="font-semibold text-ink">{p.manager}</span>
      <span className="text-ink-faint"> · {p.year}</span><br />
      <span className="text-ink-muted">
        {fmt1(p.expected_wins)} expected wins · drafted {idx(p.drafted_idx)} ·
        acquired {idx(p.acquired_idx)}
      </span>
    </>
  );

  return (
    <div className="grid gap-5">
      <div className="border-l-[3px] border-accent/60 bg-surface-panel px-4 py-3">
        <p className="text-[13px] leading-relaxed text-ink-muted">
          <strong className="text-ink">{data.seasons[0]}–{data.seasons[data.seasons.length - 1]} only.</strong>{" "}
          ESPN keeps weekly rosters for about seven seasons and returns nothing before
          that, so this is {teams.length} team-seasons rather than the whole archive.
          Each manager has at most seven observations — read the direction, not the
          decimal place.
        </p>
      </div>

      <Panel
        title="Drafting explains about half of it"
        blurb="Each dot is a team-season: the value its drafted players produced when
               started, against the wins its scoring deserved. 1.0 is an average draft for
               that season, so the PPR change does not read as skill."
      >
        <Scatter points={draftPts} xLabel="Drafted value (1.0 = league average)"
                 yLabel="Expected wins" height={300} tip={tip} />
      </Panel>

      <Panel
        title="Waivers and trades explain almost none of it"
        blurb="The same chart for players picked up after the draft. The line is flat: in
               this league, what you add afterwards barely moves where you finish."
        footnote="That is not 'waivers are useless'. Every team has to cover byes and
                  injuries, so acquired points land in much the same range for everyone -
                  and a team leaning hard on them is usually fixing a bad draft rather
                  than building on a good one."
      >
        <Scatter points={acqPts} xLabel="Acquired value (1.0 = league average)"
                 yLabel="Expected wins" height={300} tip={tip} />
      </Panel>

      <Panel
        title="Where each manager's roster came from"
        blurb="Averages across their seasons since 2020, indexed to the league. Three-season
               minimum."
        footnote="Drafted and acquired are started points. Bench is points left on the
                  bench - a lineup decision, and the one number here where high is not
                  obviously good."
      >
        <div className="overflow-x-auto scroll-slim border border-line">
          <table className="w-full border-collapse text-[13.5px]">
            <thead>
              <tr className="bg-surface-sunken">
                {["Manager", "Seasons", "Drafted", "Acquired", "Bench", "Expected wins"]
                  .map((h, i) => (
                    <th key={h} className={`whitespace-nowrap border-b border-line px-3 py-2.5
                      text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-faint
                      ${i ? "text-right" : "text-left"}`}>{h}</th>
                  ))}
              </tr>
            </thead>
            <tbody>
              {byManager.map((m) => (
                <tr key={m.manager} className="hover:bg-surface-hover/40">
                  <td className="border-b border-line/50 px-3 py-2 text-ink">{m.manager}</td>
                  <td className="border-b border-line/50 px-3 py-2 text-right tabular-nums
                    text-ink-muted">{m.n}</td>
                  <td className="border-b border-line/50 px-3 py-2 text-right tabular-nums
                    text-ink">{idx(m.drafted)}</td>
                  <td className="border-b border-line/50 px-3 py-2 text-right tabular-nums
                    text-ink-muted">{idx(m.acquired)}</td>
                  <td className="border-b border-line/50 px-3 py-2 text-right tabular-nums
                    text-ink-muted">{idx(m.bench)}</td>
                  <td className="border-b border-line/50 px-3 py-2 text-right tabular-nums
                    text-ink">{fmt1(m.exp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="The numbers behind it"
             blurb="Correlation of each component with expected wins, across every
                    team-season since 2020.">
        <Bars
          rows={[
            { label: "Drafted value", value: fitDraft?.r ?? 0 },
            { label: "Acquired value", value: fitAcq?.r ?? 0 },
          ]}
          format={(v) => v.toFixed(2)}
        />
        <p className="mt-3 text-[12px] leading-relaxed text-ink-faint">
          Drafted value: r = {fitDraft?.r.toFixed(2)}, R² = {(fitDraft ? fitDraft.r ** 2 : 0).toFixed(2)},{" "}
          {fmtP(pValue(fitDraft?.r ?? 0, draftPts.length))}. Acquired value: r ={" "}
          {fitAcq?.r.toFixed(2)}, R² = {(fitAcq ? fitAcq.r ** 2 : 0).toFixed(2)},{" "}
          {fmtP(pValue(fitAcq?.r ?? 0, acqPts.length))}. R² is the share of the variation
          explained — so the draft accounts for about half of what a team's scoring
          deserved, and everything after it for essentially none.
        </p>
      </Panel>
    </div>
  );
}
