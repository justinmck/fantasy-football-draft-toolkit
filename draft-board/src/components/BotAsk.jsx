import React, { useCallback, useState } from "react";
import { Check, Copy, Link2, Loader2, Send } from "lucide-react";

import { Button } from "./primitives";

/**
 * McFL-Bot: ask the league database a question in English.
 *
 * The Analysis tab answers the questions someone thought of in advance. This
 * answers the ones nobody did — "has anyone ever started 0-6?" — by letting the
 * model write SQL and read its own results back.
 *
 * Two things here are load-bearing rather than decorative:
 *
 * **The copy-link button.** The answer is only half the point; the other half
 * is pasting it into the league's group chat, where the preview card renders
 * the headline and the chart inline. Without a one-tap way to get that link,
 * people screenshot the screen instead and the chart arrives as a blurry crop.
 *
 * **The SQL disclosure.** The model can write a wrong query as easily as a
 * right one, and a league stat nobody can check is worth less than no stat.
 * It is collapsed because most people will never open it, and present because
 * the one time it matters, it matters a lot.
 *
 * Markdown is rendered into React elements rather than through
 * `dangerouslySetInnerHTML`, so model output cannot inject markup here at all.
 */

// --- a very small markdown subset, as React -------------------------------
//
// The model emits headings, bold, bullets and pipe tables. Tables are the
// reason this exists: a leaderboard rendered as preformatted text is not a
// table, and tables were the point.

function inline(text, keyPrefix) {
  // Split on **bold** and `code`, keeping the delimiters' contents.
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
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i += 1; continue; }

    // Pipe table: header, divider, body.
    if (trimmed.startsWith("|") && isDivider(lines[i + 1])) {
      const header = cells(trimmed);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        body.push(cells(lines[i]));
        i += 1;
      }
      out.push(
        <div key={`t-${i}`} className="my-3 overflow-x-auto scroll-slim">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                {header.map((h, c) => (
                  <th key={c} className="border-b border-line px-2.5 py-1.5 text-left
                    font-semibold text-ink-muted whitespace-nowrap">
                    {inline(h, `h${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="border-b border-line/60 px-2.5 py-1.5
                      text-ink whitespace-nowrap">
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
        <h3 key={`h-${i}`} className="mt-4 mb-1.5 text-sm font-semibold text-ink">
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
        <ul key={`u-${i}`} className="my-2 list-disc space-y-1 pl-5 text-[13.5px] leading-relaxed
          text-ink-muted">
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
      <p key={`p-${i}`} className="my-2 text-[13.5px] leading-relaxed text-ink-muted">
        {inline(para.join(" "), `pp${i}`)}
      </p>,
    );
  }
  return <>{out}</>;
}

// --- the panel -------------------------------------------------------------

export default function BotAsk({ apiUrl, getAuthHeaders, onToken }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [copied, setCopied] = useState(false);
  const [showSql, setShowSql] = useState(false);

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
      if (res.status === 401) {
        // Not signed in for the bot yet — this is the normal first visit, not
        // an error worth shouting about.
        setNeedsPassphrase(true);
        return;
      }
      if (res.status === 429) {
        setError("Easy — that's a lot of questions. Try again in a minute.");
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
          : "McFL-Bot isn't set up yet — the passphrase is missing on the server.");
        return;
      }
      const { token } = await res.json();
      onToken?.(token);
      setNeedsPassphrase(false);
      setPassphrase("");
      // They already asked once and got the prompt instead of an answer;
      // making them press Ask again is a pointless second step.
      if (question.trim()) submit(question);
    } catch {
      setError("Can't reach the server.");
    }
  }, [apiUrl, passphrase, onToken, question, submit]);

  const shareUrl = answer ? `${apiUrl}${answer.url}` : "";

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard is blocked in some contexts; the link is visible either way.
    }
  }, [shareUrl]);

  return (
    <main className="mx-auto max-w-3xl p-4 pb-16">
      <header className="mb-4">
        <h1 className="text-lg font-semibold text-ink">McFL-Bot</h1>
        <p className="mt-0.5 text-[13px] text-ink-faint">
          Ask the league's eighteen seasons anything. Answers come with the SQL behind them.
        </p>
      </header>

      {needsPassphrase && (
        <div className="card mb-4 p-4">
          <p className="text-[13.5px] text-ink">One-time setup</p>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">
            Asking costs real money, so it's behind the league passphrase. Paste it once and
            this device remembers.
          </p>
          <div className="mt-3 flex gap-2">
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && join()}
              placeholder="League passphrase"
              className="h-9 flex-1 rounded border border-line bg-surface-sunken px-3 text-sm
                text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
            />
            <Button onClick={join} tone="solid" size="md">Unlock</Button>
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="Has anyone ever started 0-6?"
          maxLength={500}
          className="h-11 flex-1 rounded-lg border border-line bg-surface-sunken px-3.5 text-sm
            text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
        />
        <Button onClick={() => submit()} tone="solid" size="lg" disabled={busy || !question.trim()}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
          {busy ? "Thinking" : "Ask"}
        </Button>
      </div>

      {busy && (
        <p className="mt-4 text-[13px] text-ink-faint">
          Writing SQL, running it, and reading the results — usually ten seconds or so.
        </p>
      )}

      {error && (
        <div className="card mt-4 border-bad/30 p-3.5 text-[13px] text-bad">{error}</div>
      )}

      {answer && (
        <article className="card mt-5 p-5">
          <p className="text-[13px] text-ink-faint">{answer.question}</p>
          <div className="mt-2">
            <Markdown text={answer.answer} />
          </div>

          {(answer.charts || []).map((c) => (
            <img
              key={c.id}
              src={`${apiUrl}/charts/${c.id}.png`}
              alt={c.title || "chart"}
              className="mt-3 w-full rounded-lg border border-line"
            />
          ))}

          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Button onClick={copy} tone="primary" size="md">
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? "Copied" : "Copy link for the group chat"}
            </Button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-ink-faint hover:text-ink"
            >
              <Link2 size={13} /> Open the shareable page
            </a>
          </div>

          {(answer.queries || []).length > 0 && (
            <div className="mt-3">
              <button
                onClick={() => setShowSql((v) => !v)}
                className="text-xs text-ink-faint hover:text-ink"
              >
                {showSql ? "Hide" : "Show"} the SQL behind this
              </button>
              {showSql && (
                <div className="mt-2 space-y-2">
                  {answer.queries.map((q, n) => (
                    <div key={n}>
                      <pre className="overflow-x-auto scroll-slim rounded bg-surface-sunken p-2.5
                        font-mono text-[11.5px] leading-relaxed text-ink-muted">
                        {q.sql}
                      </pre>
                      {q.error && <p className="mt-1 text-[11.5px] text-bad">{q.error}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </article>
      )}
    </main>
  );
}
