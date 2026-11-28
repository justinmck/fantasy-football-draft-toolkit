import React from "react";

/**
 * The draft-analysis figures from the notebooks.
 *
 * These are PNGs committed under `docs/charts/`, produced by NB03, NB04 and
 * NB05 and copied into the bundle at build time. They are *not* live: they
 * show the analysis as it stood when those notebooks last ran, against the
 * 2025 season. That is worth stating on the page rather than letting someone
 * read a 2025 chart as this week's news - so every figure carries its season,
 * and the section says plainly where the numbers come from.
 *
 * Everything else on this site is generated from the database on request. This
 * one section is a gallery, and is marked as such.
 */

const SEASON = 2025;

const GROUPS = [
  {
    heading: "Where draft value actually comes from",
    figures: [
      {
        src: "draft_pick_vs_vorp.png",
        title: "Draft pick vs. value over replacement",
        caption: "Every drafted player, pick number against the value they returned above a " +
                 "replacement-level starter. The spread inside each round is the point: late " +
                 "picks regularly beat early ones, which is the whole argument for drafting " +
                 "on value rather than on name.",
      },
      {
        src: "vorp_by_pos.png",
        title: "Total value by position",
        caption: "How much value above replacement each position produced in total. Positions " +
                 "where the drop from starter to replacement is steep are worth paying up for; " +
                 "flat ones can wait.",
      },
    ],
  },
  {
    heading: "Did drafting well actually win anything?",
    figures: [
      {
        src: "avg_vorp.png",
        title: "Average value of drafted players, by team",
        caption: "Each manager's draft, averaged. A ranking of who left the draft room with " +
                 "the most value on paper.",
      },
      {
        src: "corr_vorp_standings.png",
        title: "Draft value vs. final standing",
        caption: "The honest test of the chart above: did the teams that drafted well finish " +
                 "well? Note the y-axis runs 1st at the top, so a downward trend would mean " +
                 "drafting better led to finishing better.",
      },
    ],
  },
  {
    heading: "Steals and reaches",
    figures: [
      {
        src: "steals_paid_off.png",
        title: "The ten biggest steals",
        caption: "Players drafted much later than the market expected. Green marks the ones " +
                 "who actually returned the value - falling in the draft and being good are " +
                 "different things.",
      },
      {
        src: "reaches_paid_off.png",
        title: "The ten biggest reaches",
        caption: "The opposite: taken well ahead of where the market had them. Green marks " +
                 "the reaches that were vindicated anyway.",
      },
    ],
  },
  {
    heading: "How much projections are worth",
    figures: [
      {
        src: "projection_accuracy_scatter.png",
        title: "Projected vs. actual value",
        caption: "Preseason projection against what the player really did. The tighter to the " +
                 "diagonal, the more the projection was worth believing.",
      },
      {
        src: "projection_accuracy_trend.png",
        title: "Projection error, season by season",
        caption: "Whether preseason projections have got any better over time.",
      },
      {
        src: "adp_benchmark_spearman.png",
        title: "Projections vs. the market",
        caption: "Rank correlation of preseason projections and of average draft position " +
                 "against what actually happened - i.e. whether the projections beat simply " +
                 "trusting where the field drafted people.",
      },
    ],
  },
];

export default function DraftAnalysis() {
  return (
    <div className="grid gap-9">
      <div className="border-l-[3px] border-accent/60 bg-surface-panel px-4 py-3">
        <p className="text-[13px] leading-relaxed text-ink-muted">
          <strong className="text-ink">A snapshot, not a live view.</strong> These figures come
          from the project notebooks and show the {SEASON} season as of the last time they were
          run. Everything else on this site is generated from the database when you load it.
        </p>
      </div>

      {GROUPS.map((g) => (
        <section key={g.heading}>
          <h3 className="font-serif text-[22px] text-ink">{g.heading}</h3>
          <div className="mt-4 grid gap-5 lg:grid-cols-2">
            {g.figures.map((f) => (
              <figure key={f.src} className="border border-line bg-surface-panel p-4">
                {/* White behind the plot: matplotlib writes these with a white
                    canvas, so a dark panel would frame a white rectangle. */}
                <a href={`/figures/${f.src}`} target="_blank" rel="noreferrer"
                   title="Open full size">
                  <img src={`/figures/${f.src}`} alt={f.title}
                       loading="lazy"
                       className="w-full border border-line bg-white" />
                </a>
                <figcaption className="mt-3">
                  <p className="text-[14px] font-semibold text-ink">{f.title}</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">{f.caption}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
