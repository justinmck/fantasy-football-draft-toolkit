import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

/**
 * A checkbox dropdown. Replaces the free-text search box: picking seasons is
 * the filter people actually want, and typing a team name was a worse way of
 * doing what the franchise select already does.
 *
 * Empty selection means "everything" rather than "nothing" - it is the state
 * the control opens in, and a table showing zero rows on first paint would
 * read as broken.
 */
export default function Dropdown({ label, options, selected, onChange, allLabel, format = String,
                   multi = true }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", (e) => e.key === "Escape" && setOpen(false));
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const toggle = (opt) => {
    if (!multi) { onChange([opt]); setOpen(false); return; }
    onChange(selected.includes(opt)
      ? selected.filter((o) => o !== opt)
      : [...selected, opt]);
  };

  const summary = selected.length === 0 || (multi && selected.length === options.length)
    ? allLabel
    : selected.length === 1
      ? format(selected[0])
      : `${selected.length} selected`;

  return (
    <div className="relative" ref={ref}>
      <span className="mb-1 block text-[10.5px] uppercase tracking-[0.08em] text-ink-faint">
        {label}
      </span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-9 min-w-[12rem] items-center justify-between gap-3 border px-3
          text-[13px] text-ink transition-colors ${
            open ? "border-accent bg-surface-raised" : "border-line bg-surface hover:border-accent/50"}`}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown size={14}
                     className={`shrink-0 text-ink-faint transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute z-30 mt-1 max-h-72 w-full min-w-[12rem] overflow-y-auto
          scroll-slim border border-accent/40 bg-surface-panel shadow-2xl shadow-black/60">
          <button
            type="button"
            onClick={() => { onChange([]); if (!multi) setOpen(false); }}
            className="flex w-full items-center gap-2.5 border-b border-line px-3 py-2.5
              text-left text-[12.5px] uppercase tracking-[0.06em] text-ink-faint
              hover:bg-surface-hover hover:text-ink"
          >
            <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center border
              ${selected.length === 0 ? "border-accent bg-accent/25" : "border-line"}`}>
              {selected.length === 0 && <Check size={10} className="text-accent" />}
            </span>
            {allLabel}
          </button>
          {options.map((opt) => {
            const on = selected.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                onClick={() => toggle(opt)}
                className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px]
                  tabular-nums transition-colors hover:bg-surface-hover
                  ${on ? "text-ink" : "text-ink-muted hover:text-ink"}`}
              >
                <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center border
                  ${on ? "border-accent bg-accent/25" : "border-line"}`}>
                  {on && <Check size={10} className="text-accent" />}
                </span>
                <span className="truncate">{format(opt)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
