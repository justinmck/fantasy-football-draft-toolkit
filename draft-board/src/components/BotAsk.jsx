import React, { useCallback, useEffect, useState } from "react";
import { ArrowUp, Check, ClipboardList, Copy, Link2, Loader2 } from "lucide-react";

import ArchiveViews, { VIEWS } from "./ArchiveViews";

/**
 * McFL-Bot: ask the league database a question in English.
 *
 * Laid out as a reference desk rather than as another panel of the draft
 * board - masthead, standfirst, one card that does the work - because this is
 * a page people open once to settle an argument, not a dense live-draft tool.
 * It keeps the app's dark palette; only the structure is borrowed.
 *
 * Two things here are load-bearing rather than decorative:
 *
 * **The copy-link button.** The answer is half the point; the other half is
 * pasting it into the league's group chat, where the preview card renders the
 * headline and the chart inline. Without a one-tap way to get that link people
 * screenshot the screen instead, and the chart arrives as a blurry crop.
 *
 * **The SQL disclosure.** The model can write a wrong query as easily as a
 * right one, and a league stat nobody can check is worth less than no stat.
 * Collapsed because most people will never open it; present because the one
 * time it matters, it matters a lot.
 *
 * Markdown is rendered into React elements rather than through
 * `dangerouslySetInnerHTML`, so model output cannot inject markup at all.
 */

// --- a very small markdown subset, as React -------------------------------
//
// The model emits headings, bold, bullets and pipe tables. Tables are the
// reason this exists: a leaderboard rendered as preformatted text is not a
// table, and tables were the point.

function inline(text, keyPrefix) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.filter(Boolean).map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={key} className="font-semibold text-ink">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={key} className="rounded bg-surface-sunken px-1 py-0.5 font-mono text-[12px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

const isDivider = (line) => {
  const s = (line || "").trim().replace(/^\||\|$/g, "");
  return s.length > 0 && /^[-:\s|]+$/.test(s);
};

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

function Markdown({ text }) {
  const lines = String(text || "").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i += 1; continue; }

    if (trimmed.startsWith("|") && isDivider(lines[i + 1])) {
      const header = cells(trimmed);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        body.push(cells(lines[i]));
        i += 1;
      }
      out.push(
        <div key={`t-${i}`} className="my-5 overflow-x-auto scroll-slim">
          <table className="w-full border-collapse text-[13.5px]">
            <thead>
              <tr>
                {header.map((h, c) => (
                  <th key={c} className="whitespace-nowrap border-b-2 border-accent/50 px-3 py-2
                    text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-faint">
                    {inline(h, `h${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r} className="hover:bg-surface-hover/40">
                  {row.map((cell, c) => (
                    <td key={c} className="whitespace-nowrap border-b border-line/70 px-3 py-2 text-ink">
                      {inline(cell, `r${r}c${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (trimmed.startsWith("#")) {
      out.push(
        <h3 key={`h-${i}`} className="mt-7 mb-2 font-serif text-[19px] text-ink">
          {inline(trimmed.replace(/^#+\s*/, ""), `hh${i}`)}
        </h3>,
      );
      i += 1;
      continue;
    }

    if (/^[-*]\s/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i += 1;
      }
      out.push(
        <ul key={`u-${i}`} className="my-3 list-disc space-y-1.5 pl-5 text-[14.5px]
          leading-[1.65] text-ink-muted">
          {items.map((it, n) => <li key={n}>{inline(it, `li${n}`)}</li>)}
        </ul>,
      );
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim()
           && !/^[|#]|^[-*]\s/.test(lines[i].trim())) {
      para.push(lines[i].trim());
      i += 1;
    }
    out.push(
      <p key={`p-${i}`} className="my-3 text-[14.5px] leading-[1.7] text-ink-muted">
        {inline(para.join(" "), `pp${i}`)}
      </p>,
    );
  }
  return <>{out}</>;
}


/**
 * The answer as plain text, for pasting somewhere that has never heard of
 * markdown - which is every group chat.
 *
 * The answer only. The question used to be prepended, which made sense when
 * this was imagined as a transcript; in practice people paste these into a
 * thread where the question has just been asked out loud, and re-stating it
 * reads like a bot talking to itself.
 *
 * Markdown tables are the real work. Pasted raw they arrive as a wall of
 * pipes, so columns are padded to a common width and numeric ones are
 * right-aligned, which lines up in any monospace view - iMessage, Slack,
 * Discord - and stays readable in a proportional one. The rule under the
 * header is drawn to the width of the table it belongs to rather than an
 * arbitrary length.
 */
const NUMERIC = /^[-+(]?[$]?[\d,.]+%?\)?$/;

function toPlainText({ answer, url }) {
  const strip = (t) => String(t)
    .replace(/\*\*(.+?)\*\*/g, "$1")          // bold
    .replace(/(^|[\s(])\*([^*\n]+?)\*/g, "$1$2") // italic, not a bullet
    .replace(/`([^`]+)`/g, "$1")               // code
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");   // links keep their text

  const lines = String(answer || "").split("\n");
  const out = [];
  let i = 0;

  const isDiv = (l) => {
    const t = (l || "").trim().replace(/^\||\|$/g, "");
    return t.length > 0 && /^[-:\s|]+$/.test(t);
  };
  const cols = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => strip(c.trim()));

  // A blank line before a new block, but never two, and never one at the top.
  const breakBefore = () => {
    while (out.length && out[out.length - 1] === "") out.pop();
    if (out.length) out.push("");
  };

  while (i < lines.length) {
    const trimmed = (lines[i] || "").trim();

    if (trimmed.startsWith("|") && isDiv(lines[i + 1])) {
      const head = cols(trimmed);
      const body = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        body.push(cols(lines[i])); i += 1;
      }
      const table = [head, ...body];
      const widths = head.map((_, c) =>
        Math.max(...table.map((r) => (r[c] || "").length)));
      // Right-align a column only if every value in it is a number. A column
      // of names right-aligned looks like a mistake; a column of points
      // left-aligned is hard to compare, which is the whole point of a table.
      const right = head.map((_, c) =>
        body.length > 0 && body.every((r) => NUMERIC.test((r[c] || "").trim())));

      const line = (r) => r.map((cell, c) => {
        const v = cell || "";
        if (c === r.length - 1 && !right[c]) return v;
        return right[c] ? v.padStart(widths[c]) : v.padEnd(widths[c]);
      }).join("  ").trimEnd();

      breakBefore();
      out.push(line(head));
      out.push("-".repeat(widths.reduce((a, b) => a + b, 0) + 2 * (widths.length - 1)));
      for (const r of body) out.push(line(r));
      continue;
    }

    if (!trimmed) { if (out.length) out.push(""); i += 1; continue; }

    // A heading is a line of its own with air above it, not a line of hashes.
    if (/^#+\s/.test(trimmed)) {
      breakBefore();
      out.push(strip(trimmed.replace(/^#+\s*/, "")));
      i += 1;
      continue;
    }

    out.push(strip(trimmed.replace(/^[-*]\s+/, "\u2022 ")));
    i += 1;
  }

  const body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return url ? `${body}\n\n${url}` : body;
}

// Grounded in what the archive can actually answer well, and in the questions
// that turned out to be interesting while building it.
//
// Each one was checked against the archive by hand before being listed - not
// that the bot phrases it well, but that the rows exist to answer it at all. A
// suggestion that comes back "I can't answer that from the archive" is worse
// than no suggestion, because it is the site telling you, in its own words,
// that the first thing it offered you doesn't work.
//
// So none of these cross the three data floors (player_weeks from 2018,
// roster_weeks from 2020, projected ranks from 2021). They are whole-archive
// questions, which is also what someone who has just arrived is most likely to
// want: the league's history, not last Tuesday.
//
// "Undefeated" stays in even though the answer is no - nobody has ever done it
// - because "has anyone" questions are worth asking precisely when you don't
// know, and the near-misses are the interesting part of that answer.
//
// Ordered so the opening few read as an invitation rather than as a database
// query. The strip starts from the left, so the first two are what most people
// see before it has moved at all.
const SUGGESTIONS = [
  "Has anyone ever started 0-6?",
  "Who's won the most championships?",
  "How bad is Husky Express?",
  "What's the biggest blowout in league history?",
  "Who has the most last-place finishes?",
  "Which team has been the unluckiest?",
  "Has anyone gone undefeated in the regular season?",
  "What's the closest Championship ever?",
  "Who scored the most points and still missed the playoffs?",
  "Which franchise chokes in the playoffs?",
  "Who has the best all-time win percentage?",
  "Has a last-place team ever won the title the next year?",
  "Which manager has the longest title drought?",
  "Who has the best record against the Flying Eagles?",
];

// --- the page --------------------------------------------------------------

export default function BotAsk({ apiUrl, getAuthHeaders, onToken }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [showSql, setShowSql] = useState(false);
  const [held, setHeld] = useState(false);
  const [stats, setStats] = useState(null);
  // "ask" is its own page rather than a card stacked above the tables: the
  // two are different jobs, and the bot reads as an afterthought under a
  // leaderboard.
  const [view, setView] = useState("ask");

  // Free: plain SQL on the server, no model call, so it loads with the page
  // rather than waiting for anyone to ask something.
  useEffect(() => {
    let live = true;
    fetch(`${apiUrl}/stats`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setStats(d); })
      .catch(() => { /* the tables are a bonus; the ask box still works */ });
    return () => { live = false; };
  }, [apiUrl]);

  const submit = useCallback(async (text) => {
    const q = (text ?? question).trim();
    if (!q || busy) return;
    setBusy(true);
    setError(null);
    setAnswer(null);
    setCopied(false);
    setShowSql(false);
    try {
      const res = await fetch(`${apiUrl}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ question: q }),
      });
      if (res.status === 401) { setNeedsPassphrase(true); return; }
      if (res.status === 429) {
        setError("That's a lot of questions. Try again in a minute.");
        return;
      }
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        setError(detail?.detail || "McFL-Bot couldn't answer that one.");
        return;
      }
      setAnswer(await res.json());
    } catch {
      setError("Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }, [apiUrl, getAuthHeaders, busy, question]);

  // `getAuthHeaders` is a function, deliberately. Taking the headers as a plain
  // prop froze them at the parent's last render - before the passphrase has
  // been exchanged for a token - so unlocking worked and the very next question
  // still went out unauthenticated and came back 401.
  const join = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/bot/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase }),
      });
      if (!res.ok) {
        setError(res.status === 401
          ? "That's not the league passphrase."
          : "McFL-Bot isn't set up yet - the passphrase is missing on the server.");
        return;
      }
      const { token } = await res.json();
      onToken?.(token);
      setNeedsPassphrase(false);
      setPassphrase("");
      if (question.trim()) submit(question);
    } catch {
      setError("Can't reach the server.");
    }
  }, [apiUrl, passphrase, onToken, question, submit]);

  // The page's own origin, not the API base: with the single-origin deploy
  // they are the same, and this still produces a working link when `apiUrl`
  // is the empty string.
  const shareUrl = answer ? `${window.location.origin}${answer.url}` : "";

  // Touch has no hover, so the CSS pause never fires on a phone and every tap
  // is aimed at a chip that is still moving. `:active` covers it in Chrome,
  // but iOS only applies `:active` to an ancestor under conditions that are
  // not worth betting the only control on the page on - so the press is
  // tracked explicitly here as well.
  //
  // The resume is deliberately late. A tap is touchend *then* click, and the
  // browser hit-tests the click at the touch point; restarting the animation
  // on touchend risks the chip sliding out from under the finger in between,
  // which is exactly the bug the pause exists to prevent.
  const hold = useCallback(() => setHeld(true), []);
  const release = useCallback(() => {
    setTimeout(() => setHeld(false), 600);
  }, []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked; the link is visible either way */ }
  }, [shareUrl]);

  const copyText = useCallback(async () => {
    if (!answer) return;
    try {
      await navigator.clipboard.writeText(toPlainText({ ...answer, url: shareUrl }));
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
    } catch { /* clipboard blocked */ }
  }, [answer, shareUrl]);

  return (
    <div className="min-h-screen bg-surface">
      {/* The banner first, then one ribbon under it.

          The order matters more than it looks: the name has to arrive before
          the navigation, or the first thing a visitor reads is a list of
          sections belonging to a site they cannot yet name. The eyebrow line
          that used to sit on top said "McFL · Fantasy Football League" directly
          above a masthead reading McFL Stats, so it has been folded into the
          ribbon and only its useful half - the span of the archive - kept. */}
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-4xl flex-wrap items-end justify-between gap-4 px-5 py-9">
          <div className="flex items-center gap-4">
            {/* The crest beside the wordmark. The full banner was tried here
                and is too loud for a masthead that already says the name. */}
            <img src="/logo.png" alt="" aria-hidden="true"
                 className="h-14 w-auto shrink-0" />
            <div>
            <h1 className="font-serif text-[34px] leading-none tracking-[-0.01em] text-ink">
              McFL Stats
            </h1>
            <p className="mt-2 text-[14px] text-ink-muted">
              Every season has a story. Here are the numbers.
            </p>
            </div>
          </div>
          <div className="text-[12px] leading-relaxed text-ink-faint sm:text-right">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-good" />
              Live archive
            </span>
            {/* Both counts come from the archive. The games figure used to be
                hardcoded at 2,976, which was team-weeks: every game counted
                once from each side. */}
            <p>
              {stats?.seasons ? `${stats.seasons} seasons` : "The archive"}
              {stats?.games ? ` · ${stats.games.toLocaleString()} games` : ""}
            </p>
          </div>
        </div>
      </header>

      <nav className="border-b border-line bg-surface-sunken">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-x-5 gap-y-1
          px-5 py-3">
          <button onClick={() => setView("ask")}
                  className={`text-[13px] transition-colors ${
                    view === "ask" ? "font-semibold text-ink" : "text-ink-muted hover:text-ink"}`}>
            Ask McFL-Bot
          </button>
          <span className="h-3.5 w-px bg-line" />
          {Object.entries(VIEWS).map(([id, v]) => (
            <button key={id} onClick={() => setView(id)}
                    className={`text-[13px] transition-colors ${
                      view === id ? "font-semibold text-ink" : "text-ink-muted hover:text-ink"}`}>
              {v.nav}
            </button>
          ))}
          {/* The date range used to sit here, pushed right. Seven nav items
              and it no longer fits a 4xl container at any window width - the
              row wraps and the last tab is orphaned on a second line beside
              it. Dropped rather than hidden at a breakpoint: the masthead
              already gives the season count and the footer already gives the
              range, so it was the third place on the page saying it. */}
        </div>
      </nav>

      <main className="mx-auto max-w-4xl px-5 py-11">
        {view === "ask" && (<>
        {/* No hero above this. The masthead already says McFL Stats and the
            nav already says 2009-2026; a third heading saying "Ask the
            archive" over "Eighteen seasons of league history" was the same
            fact a third time, and it pushed the only thing anyone came for
            most of the way down the screen. The card is the page. */}
        {/* Its own edge, not a rule across the top. A 3px accent bar on a
            light card puts the brightest and the darkest things on the page
            along one line, which is the harshest edge available - and a drop
            shadow is no help here, since a black shadow on a near-black page
            is invisible. The border is the whole treatment. */}
        <section className="border border-paper-edge bg-paper p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-serif text-[20px] text-paper-ink">McFL Stat-Bot 🤖</h3>
            <span className="text-[11.5px] text-paper-faint">
              Natural-language archive queries
            </span>
          </div>
          <p className="mt-1 text-[14px] text-paper-muted">
            Ask a question. Settle a debate. Check the record.
          </p>

          {needsPassphrase && (
            <div className="mt-4 border border-paper-line/40 bg-paper-field p-4">
              <p className="text-[14px] text-paper-ink">One-time setup</p>
              <p className="mt-1 text-[13.5px] text-paper-muted">
                Asking costs real money, so it's behind the league passphrase. Paste it
                once and this device remembers.
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && join()}
                  placeholder="League passphrase"
                  className="h-10 flex-1 rounded-none border border-paper-line/60 bg-white px-3
                    text-[14px] text-paper-ink placeholder:text-paper-faint
                    outline-none focus:border-accent"
                />
                <button onClick={join}
                        className="h-10 bg-accent-fill px-4 text-[13px] font-semibold text-white
                          hover:bg-accent-fill-hover">
                  Unlock
                </button>
              </div>
            </div>
          )}

          <div className="mt-4 flex flex-col gap-2 border border-paper-line/60 bg-paper-field p-2
            sm:flex-row sm:items-center">
            {/* The placeholder is not a sample question. The buttons
                underneath are the samples, and a placeholder that looks like
                one reads as already filled in. */}
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              placeholder="What do you want to know?"
              maxLength={500}
              className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[16px] text-paper-ink
                placeholder:text-paper-faint outline-none"
            />
            {/* Disabled gets its own colours rather than opacity: on the dark
                panel 40% read as "off", but on parchment it is a pale blue
                button that still looks pressable. */}
            <button
              onClick={() => submit()}
              disabled={busy || !question.trim()}
              className="inline-flex h-11 items-center justify-center gap-2 bg-accent-fill px-5
                text-[14px] font-semibold text-white transition-colors
                hover:bg-accent-fill-hover disabled:cursor-not-allowed
                disabled:bg-paper-hover disabled:text-paper-muted"
            >
              {busy && <Loader2 size={15} className="animate-spin" />}
              {busy ? "Thinking" : "Ask McFL Stat-Bot 🤖"}
              {!busy && <ArrowUp size={15} />}
            </button>
          </div>

          {/* Two identical copies, travelling half the track's width. The
              second is scenery - hidden from assistive tech and skipped by
              Tab - so the list is announced once even though it is drawn
              twice. Rounded here and nowhere else on the site: the rest is
              square by design, but these are the one control that is an
              offer rather than a part of the furniture, and a softer shape
              is what reads as "you can pick one of these". */}
          {!answer && !busy && (
            <div
              className={`marquee -mx-6 mt-3.5 px-6 ${held ? "marquee-held" : ""}`}
              onTouchStart={hold}
              onTouchEnd={release}
              onTouchCancel={release}
            >
              <div className="marquee-track">
                {[0, 1].map((copy) => (
                  <div key={copy} className="flex shrink-0 gap-2 pr-2"
                       aria-hidden={copy === 1 ? true : undefined}>
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        tabIndex={copy === 1 ? -1 : undefined}
                        onClick={() => { setQuestion(s); submit(s); }}
                        className="shrink-0 whitespace-nowrap rounded-[14px] border
                          border-paper-line/50 px-3.5 py-1.5 text-[12.5px]
                          text-paper-muted transition-colors hover:border-accent
                          hover:bg-paper-hover hover:text-paper-ink"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="mt-4 text-[11.5px] leading-relaxed text-paper-faint">
            Answers are generated from the league database and come with the SQL behind
            them. Figures come from ESPN's record of the league; if something looks wrong,
            check the query.
          </p>
        </section>

        {busy && (
          <p className="mt-7 text-[14px] text-ink-muted">
            Writing SQL, running it, and reading the results — usually ten seconds or so.
          </p>
        )}

        {error && (
          <div className="mt-7 border-l-[3px] border-bad bg-bad/10 px-4 py-3 text-[14px] text-bad">
            {error}
          </div>
        )}

        {answer && (
          <article className="mt-10 border-t border-line pt-7">
            <p className="font-serif text-[15px] italic text-ink-faint">{answer.question}</p>
            <div className="mt-3">
              <Markdown text={answer.answer} />
            </div>

            {(answer.charts || []).map((c) => (
              <img
                key={c.id}
                src={`${apiUrl}/charts/${c.id}.png`}
                alt={c.title || "chart"}
                className="mt-5 w-full border border-line bg-white"
              />
            ))}

            <div className="mt-7 flex flex-wrap items-center gap-3 border-t border-line pt-5">
              <button onClick={copy}
                      className="inline-flex h-10 items-center gap-2 bg-accent-fill px-4
                        text-[13px] font-semibold text-white hover:bg-accent-fill-hover">
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "Copied" : "Copy link for the group chat"}
              </button>
              <button onClick={copyText}
                      className="inline-flex h-10 items-center gap-2 border border-line
                        bg-surface-raised px-4 text-[13px] text-ink-muted
                        hover:border-accent/50 hover:text-ink">
                {copiedText ? <Check size={14} /> : <ClipboardList size={14} />}
                {copiedText ? "Copied as text" : "Copy the answer as text"}
              </button>
              <a href={shareUrl} target="_blank" rel="noreferrer"
                 className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-faint
                   underline decoration-dotted underline-offset-2 hover:text-ink">
                <Link2 size={13} /> Open the shareable page
              </a>
            </div>

            {(answer.queries || []).length > 0 && (
              <div className="mt-4">
                <button onClick={() => setShowSql((v) => !v)}
                        className="text-[12.5px] text-ink-faint underline decoration-dotted
                          underline-offset-2 hover:text-ink">
                  {showSql ? "Hide" : "Show"} the SQL behind this
                </button>
                {showSql && (
                  <div className="mt-2.5 space-y-2">
                    {answer.queries.map((q, n) => (
                      <div key={n}>
                        <pre className="overflow-x-auto scroll-slim border border-line
                          bg-surface-sunken p-3 font-mono text-[12px] leading-relaxed text-ink-muted">
                          {q.sql}
                        </pre>
                        {q.error && <p className="mt-1 text-[12px] text-bad">{q.error}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>
        )}
        </>)}

        {view !== "ask" && (
          <ArchiveViews stats={stats} apiUrl={apiUrl} view={view} />
        )}
      </main>

      <footer className="mt-16 border-t border-line">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2
          px-5 py-6 text-[12px] text-ink-faint">
          <span className="font-serif text-[14px] text-ink-muted">McFL Stats</span>
          <span>Independent league archive · 2009–2026</span>
        </div>
      </footer>
    </div>
  );
}
