#!/usr/bin/env python3
"""Writes hyperzebra-stack-format.html from HZB_STACK_FORMAT.md: the .hzb stack file format as
one plain English page, mainly for AI tools. Not linked from the visible pages.

Usage: python3 tools/build-format-page.py [HZB_STACK_FORMAT.md [HZB_TEXT_FORM.md]]

A small Markdown converter for what that document uses: headings, paragraphs, lists (with
indented continuation lines), tables, fenced code, `code`, **bold**, *italic* and links.
Links to other .md files become plain names (those documents are not on the site).
"""
import datetime
import html
import os
import re
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SRC = os.path.join(SITE, "..", "..", "HyperZebra", "HZB_STACK_FORMAT.md")
# the text form (for git), appended to the page as its last part
TEXT_FORM_SRC = os.path.join(SITE, "..", "..", "HyperZebra", "HZB_TEXT_FORM.md")
OUT = os.path.join(SITE, "hyperzebra-stack-format.html")
SYNTAX_PAGE = "hyperzebratalk-syntax.html"


def inline(s):
    # code spans first (kept aside as placeholders), so that **`x`** and links around code work
    codes = []

    def keep(m):
        codes.append("<code>" + html.escape(m.group(1)) + "</code>")
        return f"\x00{len(codes) - 1}\x00"
    t = re.sub(r"`([^`]+)`", keep, s)
    t = html.escape(t, quote=False)

    def link(m):
        text, url = m.group(1), m.group(2)
        if url.endswith(".md") or ".md#" in url:
            return text
        return f'<a href="{html.escape(url)}">{text}</a>'
    t = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link, t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
    t = re.sub(r"(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])", r"<em>\1</em>", t)
    return re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], t)


def slug(text, used):
    plain = re.sub(r"&[a-z]+;", " ", re.sub(r"<[^>]+>", "", text))
    s = re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-") or "s"
    base, n = s, 2
    while s in used:
        s, n = f"{base}-{n}", n + 1
    used.add(s)
    return s


def split_row(line):
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    cells, cur, in_code = [], "", False
    for c in line:
        if c == "`":
            in_code = not in_code
        if c == "|" and not in_code:
            cells.append(cur.strip())
            cur = ""
        else:
            cur += c
    cells.append(cur.strip())
    return cells


def convert(md):
    lines = md.split("\n")
    out, used, toc = [], set(), []
    i, title = 0, None
    para = []

    def flush():
        if para:
            out.append("<p>" + inline(" ".join(para)) + "</p>")
            para.clear()

    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if s.startswith("```"):
            flush()
            lang = s[3:].strip()
            i += 1
            code = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code.append(lines[i])
                i += 1
            cls = f' class="language-{html.escape(lang)}"' if lang else ""
            out.append(f"<pre><code{cls}>" + html.escape("\n".join(code)) + "</code></pre>")
            i += 1
            continue
        m = re.match(r"(#{1,6})\s+(.*)", s)
        if m:
            flush()
            level, text = len(m.group(1)), inline(m.group(2))
            if level == 1 and title is None:
                title = re.sub(r"<[^>]+>", "", text)
                out.append(f"<h1>{text}</h1>")
            else:
                a = slug(text, used)
                out.append(f'<h{level} id="{a}">{text}</h{level}>')
                if level <= 3:
                    toc.append((level, a, text))
            i += 1
            continue
        if s.startswith("|"):
            flush()
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append(split_row(lines[i]))
                i += 1
            head, body = rows[0], [r for r in rows[1:] if not all(re.fullmatch(r":?-+:?", c) for c in r)]
            out.append("<div class=\"table\"><table>\n<thead><tr>" + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead>\n<tbody>")
            for r in body:
                out.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>")
            out.append("</tbody></table></div>")
            continue
        m = re.match(r"(\s*)([-*]|\d+\.)\s+(.*)", line)
        if m and not para:
            flush()
            ordered = m.group(2)[0].isdigit()
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>")
            while i < len(lines):
                m = re.match(r"(\s*)([-*]|\d+\.)\s+(.*)", lines[i])
                if not m:
                    break
                item, blocks = [m.group(3)], ""
                i += 1
                while i < len(lines) and lines[i].startswith("  ") and lines[i].strip() and not re.match(r"\s*([-*]|\d+\.)\s", lines[i]):
                    if lines[i].strip().startswith("```"):  # fenced code of the item, less its indent
                        indent = len(lines[i]) - len(lines[i].lstrip())
                        i += 1
                        code = []
                        while i < len(lines) and not lines[i].strip().startswith("```"):
                            code.append(lines[i][indent:] if not lines[i][:indent].strip() else lines[i])
                            i += 1
                        i += 1
                        blocks += (inline(" ".join(item)) if item else "") + "<pre><code>" + html.escape("\n".join(code)) + "</code></pre>"
                        item = []
                        continue
                    item.append(lines[i].strip())
                    i += 1
                out.append("<li>" + blocks + (inline(" ".join(item)) if item else "") + "</li>")
                if i < len(lines) and not lines[i].strip():
                    j = i + 1
                    if j < len(lines) and re.match(r"(\s*)([-*]|\d+\.)\s+", lines[j]):
                        i = j
            out.append(f"</{tag}>")
            continue
        if not s:
            flush()
        else:
            para.append(s)
        i += 1
    flush()
    return title or "HyperZebra stack file format", "\n".join(out), toc


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    text_src = sys.argv[2] if len(sys.argv) > 2 else TEXT_FORM_SRC
    md = open(src, encoding="utf-8").read()
    # one page: the text form becomes its last "##" part (its headings one level down)
    tf = open(text_src, encoding="utf-8").read()
    tf = re.sub(r"^(#{1,5}) ", r"#\1 ", tf, flags=re.M)
    tf = re.sub(r"^## .*", "## Text form (for git)", tf, count=1, flags=re.M)
    # the Japanese original is not on the site: this part replaces it
    tf = tf.replace("This is the English version of GIT-TEXT-FORMAT-SPEC-ja.md; it describes",
                    "This part describes")
    title, body, toc = convert(md + "\n\n" + tf)
    body = body.replace("GIT-TEXT-FORMAT-SPEC-ja.md: the <em>text form</em>, the same stack split into files for git (Japanese).",
                        '<a href="#text-form-for-git"><em>Text form</em></a> (below): the same stack split into files for git.')
    body = body.replace("See GIT-TEXT-FORMAT-SPEC-ja.md.", 'See <a href="#text-form-for-git">Text form</a>.')
    nav = ["<nav aria-label=\"Contents\"><h2 id=\"contents\">Contents</h2>\n<ul>"]
    for level, a, text in toc:
        nav.append(f'<li class="l{level}"><a href="#{a}">{text}</a></li>')
    nav.append("</ul></nav>")
    intro = ("<p class=\"note\">This page is the specification of HyperZebra's own stack file format (.hzb), "
             "generated from the document in the <a href=\"https://github.com/pgostation/HyperZebra\">HyperZebra</a> "
             "sources and meant mainly for AI tools. Documents named here without a link are in the development "
             f"sources only. The script language is listed on <a href=\"{SYNTAX_PAGE}\">HyperZebraTalk syntax reference</a>. "
             f"Generated {datetime.date.today().isoformat()}.</p>")
    # the note goes right after the h1
    body = body.replace("</h1>", "</h1>\n" + intro + "\n" + "\n".join(nav), 1)
    page = ("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
            "<title>HyperZebra Stack Format</title>\n"
            "<meta name=\"description\" content=\"Specification of the HyperZebra stack file format (.hzb, format 11): "
            "the ZIP container, the _stack.xml document (stack, backgrounds, cards, parts, shapes, panels, sprites, "
            "tiles, resources), the versioning rules for readers and writers, and the text form used to keep stacks in git.\">\n"
            "<link rel=\"canonical\" href=\"https://pgostation.github.io/HyperZebra-site/hyperzebra-stack-format.html\">\n"
            "<style>\n"
            ":root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1b;--muted:#666;--code:#f3f2ee;--line:#ddd}\n"
            "@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#e8e8e8;--muted:#9a9a9a;--code:#232323;--line:#333}}\n"
            "body{background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,sans-serif;max-width:960px;margin:0 auto;padding:16px}\n"
            "h1{font-size:1.6em}h2{margin-top:2em;border-bottom:1px solid var(--line)}h3{margin-top:1.6em}h4{margin-top:1.4em}\n"
            "pre{background:var(--code);padding:8px 10px;overflow-x:auto}\n"
            "code{font:13px/1.45 ui-monospace,Menlo,monospace}p code,li code,td code{background:var(--code);padding:0 3px}\n"
            ".table{overflow-x:auto}table{border-collapse:collapse;margin:.6em 0}th,td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}\n"
            ".note{color:var(--muted)}nav li.l3{margin-left:1.2em}nav ul{padding-left:1.2em}\n"
            "</style>\n</head>\n<body>\n<main>\n" + body + "\n</main>\n</body>\n</html>\n")
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(page)
    print(f"wrote {OUT} ({title})")


if __name__ == "__main__":
    main()
