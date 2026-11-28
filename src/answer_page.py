"""The public page one McFL-Bot answer lives at.

Its whole reason for existing is the iMessage preview card. Apple fetches the
URL from its own servers with no cookies and no session, so this page must
render for an unauthenticated request or the answer never appears in the group
chat - which is the entire point of giving answers permalinks.

That makes every byte here attacker-reachable in one specific sense: the model
wrote most of it. So the renderer escapes first and formats second. Nothing
takes a shortcut through `innerHTML`, and no model output reaches the page
without passing through `escape()`.

Markdown is rendered by hand rather than with a dependency. The model emits a
small, predictable subset - headings, bold, bullets, pipe tables - and a
50-line renderer over escaped text is a smaller risk than a parser that has to
be kept current.
"""

from __future__ import annotations

import os
import re
from html import escape

# Absolute, because Open Graph image URLs are fetched by Apple out of band and
# a relative one simply does not resolve. Without this set, the card renders
# without its chart.
def public_base_url() -> str:
    return os.getenv("PUBLIC_BASE_URL", "").rstrip("/")


_BOLD = re.compile(r"\*\*(.+?)\*\*")
_CODE = re.compile(r"`([^`]+)`")


def _inline(text: str) -> str:
    """Escape, then re-introduce only bold and code. Order matters."""
    out = escape(text)
    out = _BOLD.sub(r"<strong>\1</strong>", out)
    out = _CODE.sub(r"<code>\1</code>", out)
    return out


def _is_table_divider(line: str) -> bool:
    stripped = line.strip().strip("|")
    return bool(stripped) and set(stripped) <= set("-: |")


def render_markdown(text: str) -> str:
    """The subset the model actually emits. Everything is escaped first."""
    lines = (text or "").split("\n")
    html, i = [], 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Pipe table: a header row, a divider, then body rows.
        if (stripped.startswith("|") and i + 1 < len(lines)
                and _is_table_divider(lines[i + 1])):
            header = [c.strip() for c in stripped.strip("|").split("|")]
            i += 2
            body = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                body.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            html.append("<table><thead><tr>"
                        + "".join(f"<th>{_inline(c)}</th>" for c in header)
                        + "</tr></thead><tbody>")
            for row in body:
                html.append("<tr>" + "".join(f"<td>{_inline(c)}</td>" for c in row)
                            + "</tr>")
            html.append("</tbody></table>")
            continue

        if stripped.startswith("#"):
            level = min(len(stripped) - len(stripped.lstrip("#")), 6)
            html.append(f"<h{level + 1}>{_inline(stripped.lstrip('#').strip())}"
                        f"</h{level + 1}>")
            i += 1
            continue

        if stripped.startswith(("- ", "* ")):
            items = []
            while i < len(lines) and lines[i].strip().startswith(("- ", "* ")):
                items.append(_inline(lines[i].strip()[2:]))
                i += 1
            html.append("<ul>" + "".join(f"<li>{it}</li>" for it in items) + "</ul>")
            continue

        para = []
        while i < len(lines) and lines[i].strip() and not lines[i].strip().startswith(
                ("|", "#", "- ", "* ")):
            para.append(lines[i].strip())
            i += 1
        html.append(f"<p>{_inline(' '.join(para))}</p>")
    return "\n".join(html)


def headline(answer: str, limit: int = 90) -> str:
    """The first real sentence, for the preview card's title.

    The card is often all anyone reads - it is what shows up in the group chat
    - so this has to carry the answer, not the question.
    """
    for line in (answer or "").split("\n"):
        stripped = line.strip().lstrip("#").strip()
        stripped = _BOLD.sub(r"\1", stripped).replace("`", "")
        if stripped and not stripped.startswith(("|", "-", "*")):
            return stripped[:limit] + ("..." if len(stripped) > limit else "")
    return "McFL-Bot"


_STYLE = """
:root { color-scheme: light dark; --fg:#111; --muted:#666; --line:#e3e3e3; --bg:#fff; }
@media (prefers-color-scheme: dark) {
  :root { --fg:#eee; --muted:#9a9a9a; --line:#333; --bg:#151515; }
}
* { box-sizing: border-box; }
body { margin:0; padding:24px 16px 64px; background:var(--bg); color:var(--fg);
  font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif; }
main { max-width: 760px; margin: 0 auto; }
.q { color:var(--muted); font-size:15px; margin:0 0 4px; }
h1 { font-size:22px; line-height:1.3; margin:0 0 20px; }
table { border-collapse:collapse; width:100%; margin:18px 0; font-size:14px;
  display:block; overflow-x:auto; }
th,td { border-bottom:1px solid var(--line); padding:7px 10px; text-align:left;
  white-space:nowrap; }
th { font-weight:600; }
code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:13px; }
img.chart { max-width:100%; height:auto; margin:18px 0; border:1px solid var(--line);
  border-radius:8px; }
details { margin-top:36px; border-top:1px solid var(--line); padding-top:14px; }
summary { cursor:pointer; color:var(--muted); font-size:14px; }
pre { background:rgba(127,127,127,.12); padding:11px; border-radius:7px;
  overflow-x:auto; font-size:12.5px; }
footer { margin-top:40px; color:var(--muted); font-size:13px; }
"""


def render_page(answer: dict) -> str:
    """One answer as a standalone, self-contained HTML page."""
    base = public_base_url()
    title = headline(answer["answer"])
    question = answer["question"]
    charts = answer.get("charts") or []
    og_image = f"{base}/charts/{charts[0]['id']}.png" if charts and base else ""

    chart_html = "".join(
        f'<img class="chart" src="/charts/{escape(c["id"])}.png" '
        f'alt="{escape(c.get("title", "chart"))}">' for c in charts)

    sql_html = "".join(
        f"<pre>{escape(q.get('sql', ''))}</pre>"
        + (f"<p class='q'>{escape(q['error'])}</p>" if q.get("error") else "")
        for q in (answer.get("queries") or []))

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title>
<meta name="robots" content="noindex, nofollow">
<meta property="og:type" content="article">
<meta property="og:title" content="{escape(title)}">
<meta property="og:description" content="{escape(question)}">
{f'<meta property="og:image" content="{escape(og_image)}">' if og_image else ''}
<meta name="twitter:card" content="{'summary_large_image' if og_image else 'summary'}">
<style>{_STYLE}</style>
</head>
<body><main>
<p class="q">{escape(question)}</p>
{render_markdown(answer["answer"])}
{chart_html}
{f'<details><summary>Show the SQL behind this</summary>{sql_html}</details>' if sql_html else ''}
<footer>McFL-Bot &middot; {escape(answer.get("created_at", "")[:10])}</footer>
</main></body>
</html>"""
