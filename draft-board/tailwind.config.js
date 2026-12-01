/** @type {import('tailwindcss').Config} */

// Semantic tokens rather than raw palette classes.
//
// The app previously reached straight for `slate-900`, `emerald-400` and 119
// separate `bg-white/[0.03]` overlays. That produces the translucent, heavily
// rounded, glow-shadowed look common to generated dashboards — and it made a
// restyle a find-and-replace across two 2000-line files.
//
// The reference is FantasyPros, measured from their live ADP table rather than
// from memory: Poppins, `border-radius: 0`, 40px rows, 12px cell text, 11px
// uppercase headers at weight 500 with *normal* letter-spacing, and no cell
// borders. Their surfaces are white; ours stay dark by choice, so these are
// solid dark steps rather than white at 3% opacity — same structure, inverted.
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Poppins", "ui-sans-serif", "system-ui", "-apple-system", "sans-serif"],
      },
      colors: {
        // Surface ladder. Every one is opaque: a translucent panel picks up
        // whatever is behind it, which is what made the old cards look hazy.
        surface: {
          DEFAULT: "#0a0e14",   // page
          panel: "#111722",     // cards, the table
          raised: "#18202c",    // table header, hover, active tab
          hover: "#1e2836",
          sunken: "#070a0f",    // expanded row, code blocks
        },
        line: {
          DEFAULT: "#222c3a",   // every divider and outline
          strong: "#2e3a4d",
        },
        // Every step clears WCAG AA (4.5:1) against all three surfaces, checked
        // by compositing rather than by eye - the previous ladder was inherited
        // from slate-500/600 and bottomed out at 2.4:1, which is unreadable.
        // Separation between steps is ~1.4x luminance, so the hierarchy still
        // reads.
        ink: {
          DEFAULT: "#e8edf4",   // primary text          15.3:1 on panel
          muted: "#b6c2d2",     // secondary              9.9:1
          faint: "#94a3b8",     // tertiary, headers      7.0:1
          ghost: "#7e8ea4",     // rank numbers, hints    5.4:1
        },
        // Interactive: links, active states, focus, primary buttons. Emerald
        // stops being the brand here and goes back to meaning "good value",
        // which is what it means in the data.
        // Two roles, two values, because they have opposite contrast needs.
        // As *text* on a dark panel the accent must be light (4.9:1); as a
        // *fill* behind white text it must be dark (5.2:1). One value cannot
        // do both - #3b82f6 as a button fill puts white text at 3.7:1, which
        // is how the primary call to action ended up failing AA.
        accent: {
          DEFAULT: "#3b82f6",   // text, icons, active edges — 4.9:1 on panel
          hover: "#60a5fa",
          soft: "#1e3a8a",
          fill: "#2563eb",      // button backgrounds — 5.2:1 with white text
          "fill-hover": "#1d4ed8",
        },
        // The one light surface on the site: the ask card.
        //
        // Everything else is dark by choice, and the card that matters most
        // was losing to its neighbours because it was the same dark as them -
        // a panel among panels. Parchment is the only thing on the page that
        // is not, so it reads as the object rather than as another section,
        // and it suits a page that calls itself a reference desk.
        //
        // A light surface needs its own ink ladder; the dark one is unusable
        // on it. Same method as above - composited, not eyeballed - and the
        // ratios are against `paper.DEFAULT`:
        //   ink 12.6:1, muted 7.1:1, faint 5.2:1, all clearing AA.
        // `line` is 3.5:1, the threshold for a control boundary rather than
        // for text. The accent is deliberately absent as *text* here:
        // #2563eb on parchment is 3.8:1 and fails. It stays a fill, where
        // white on it is 5.2:1.
        //
        // The parchment was lighter to begin with and read as glare rather
        // than as paper. It is a shade deeper now, and the ink went down with
        // it so nothing lost contrast in the move. The card is defined by its
        // own edge rather than by a rule across the top - a 3px accent bar on
        // a light card is the brightest and the darkest thing on the page
        // meeting along one line, which is the harshest edge available.
        paper: {
          DEFAULT: "#e6dcc9",   // the card
          field: "#f3ece0",     // the input, lifted off the card
          hover: "#dad0ba",
          edge: "#cfc0a4",      // the card's own border
          line: "#857051",      // control boundaries on paper
          ink: "#1f1b16",
          muted: "#4a443c",
          faint: "#5f574d",
        },
        good: "#34d399",
        bad: "#f87171",
        warn: "#fbbf24",
      },
      borderRadius: {
        // FantasyPros' tables are square. Panels and rows get 2px so edges read
        // as crisp rather than hard; controls keep a little more.
        DEFAULT: "2px",
        sm: "2px",
        md: "3px",
        lg: "4px",
        xl: "6px",
        "2xl": "6px",
      },
      fontSize: {
        // The measured table scale.
        cell: ["12px", { lineHeight: "16px" }],
        head: ["11px", { lineHeight: "14px" }],
      },
    },
  },
  plugins: [],
};
