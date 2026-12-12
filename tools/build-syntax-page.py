#!/usr/bin/env python3
"""Writes hyperzebratalk-syntax.html: the script editor's reference (HyperTalkReference.java)
as one plain English page, mainly for AI tools. Not linked from the visible pages.

Usage: python3 tools/build-syntax-page.py [path/to/HyperTalkReference.java]
"""
import datetime
import html
import os
import re
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SRC = os.path.join(SITE, "..", "..", "HyperZebra", "src", "script", "HyperTalkReference.java")
OUT = os.path.join(SITE, "hyperzebratalk-syntax.html")


def read_source(path):
    src = open(path, encoding="utf-8").read()
    cats = re.findall(r'new Category\("([^"]+)","([^"]+)"\)', src)
    blocks = re.findall(r'private static final String DATA\d+="""\n(.*?)""";', src, re.S)
    if not cats or not blocks:
        sys.exit("could not find the categories or the data in " + path)
    return cats, "".join(blocks)


def parse(data):
    """Same rules as HyperTalkReference.parse."""
    entries, section = [], None
    for raw in data.split("\n"):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("##"):
            section = line[2:].strip()
            continue
        if example_line(line):
            if not entries:
                sys.exit("an example before any entry: " + line)
            # the expected text keeps its spaces (strip took the line's own indent and its trailing ones)
            entries[-1]["example"].append(raw.lstrip() if line.startswith("=") else line)
            continue
        f = re.split(r"\s*\|\|\s*", line)
        if len(f) < 3 or section is None:
            sys.exit("bad reference line: " + line)
        key = f[0]
        oxt, hz = key.startswith("@"), key.startswith("*")
        if hz or oxt:
            key = key[1:]
        cats = [section]
        if len(f) > 3:
            cats += [c for c in re.split(r"[, ]+", f[3]) if c and c not in cats]
        entries.append(dict(key=key, syntax=f[1], en=f[2], hz=hz or oxt, oxt=oxt, cats=cats, example=[]))
    return entries


def example_line(line):
    """An example line after an entry: "> statement", ">! statement" (shown, not run), "= output"."""
    if "||" in line:
        return False
    return line.startswith(("> ", ">! ", "= ")) or line == "="


def example_display(lines):
    """As the script editor's reference shows it: the statements, and "→ …" for what they put into the message box."""
    out = []
    for l in lines:
        i = 2 if l.startswith(">!") else 1
        text = l[i + 1:] if i < len(l) and l[i] == " " else l[i:]
        out.append("  → " + text if l.startswith("=") else text)
    return "\n".join(out)


def forms(syntax):
    """The forms of an entry (two or more spaces apart); a pilcrow is a line break."""
    out = []
    for form in re.split(r" {2,}", syntax.strip()):
        # "¶ ¶" (an empty line) is where the body goes
        parts = re.split(r"¶", form)
        lines = []
        for l in parts:
            l = l.strip()
            if l:
                lines.append(l)
            elif lines and lines[-1] != "  ...":
                lines.append("  ...")
        out.append("\n".join(lines))
    return out


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "x"


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    cats, data = read_source(src)
    entries = parse(data)
    titles = dict(cats)

    def title(cid):
        if cid in titles:
            t = titles[cid]
            if "." in cid and cid.split(".")[0] in titles:
                t = titles[cid.split(".")[0]] + ": " + t
            return t
        return cid

    used = set()
    def anchor(cid, key):
        a = cid.replace(".", "-") + "-" + slug(key)
        base, n = a, 2
        while a in used:
            a, n = base + "-" + str(n), n + 1
        used.add(a)
        return a

    e = html.escape
    out = []
    w = out.append
    n_hz = sum(1 for x in entries if x["hz"])
    w("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
      "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
      "<title>HyperZebraTalk Syntax</title>\n"
      "<meta name=\"description\" content=\"Complete syntax list of HyperZebraTalk, the scripting language of HyperZebra "
      "(HyperCard 2.x HyperTalk plus HyperZebra extensions): commands, functions, control structures, chunks, operators, "
      "constants, object references, messages and properties, one entry per form, in plain text for AI tools.\">\n"
      "<link rel=\"canonical\" href=\"https://pgostation.github.io/HyperZebra-site/hyperzebratalk-syntax.html\">\n"
      "<style>\n"
      ":root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1b;--muted:#666;--code:#f3f2ee;--line:#ddd}\n"
      "@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#e8e8e8;--muted:#9a9a9a;--code:#232323;--line:#333}}\n"
      "body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;max-width:960px;margin:0 auto;padding:16px}\n"
      "h1{font-size:1.6em}h2{margin-top:2em;border-bottom:1px solid var(--line)}h3{font-size:1em;margin:1.2em 0 .2em}\n"
      "pre{background:var(--code);padding:6px 10px;overflow-x:auto;margin:.2em 0;white-space:pre-wrap}\n"
      "code{font:13px/1.45 ui-monospace,Menlo,monospace}p{margin:.2em 0}.meta{color:var(--muted);font-size:.9em}\n"
      "nav ul{columns:2;padding-left:1.2em}@media (max-width:600px){nav ul{columns:1}}\n"
      "</style>\n</head>\n<body>\n")
    w("<h1>HyperZebraTalk syntax reference</h1>\n")
    w("<p>HyperZebraTalk is the scripting language of "
      "<a href=\"https://github.com/pgostation/HyperZebra\">HyperZebra</a>: HyperCard 2.x HyperTalk plus HyperZebra's "
      "extensions. This page lists every entry of the reference built into HyperZebra's script editor "
      f"({len(entries)} entries, {n_hz} of them HyperZebra extensions). It is generated from the application's source "
      f"and meant mainly for AI tools; people can use the Reference Manual in the application. Generated {datetime.date.today().isoformat()}.</p>\n")
    w("<h2 id=\"notation\">Notation</h2>\n<ul>\n"
      "<li><code>[...]</code> is optional; <code>a|b</code> chooses one of the words (the alternatives never contain spaces).</li>\n"
      "<li><code>&lt;name&gt;</code> is a placeholder for an expression, a container, an object or a name.</li>\n"
      "<li>A backquote makes the next character literal: <code>`[</code> and <code>`]</code> are real brackets "
      "(as in <code>&lt;var&gt;`[&lt;n&gt;`]</code>, written <code>myArray[2]</code> in a script).</li>\n"
      "<li>Each line of a syntax block is one form of the entry; in multi-line forms (control structures, handlers) the line breaks are part of the syntax.</li>\n"
      "<li><b>HyperZebra extension</b> marks entries that are not in HyperCard. <b>Also in OpenXTalk</b> marks extensions written the same way in OpenXTalk/LiveCode.</li>\n"
      "<li>In multi-line forms, <code>...</code> on a line of its own stands for the statements of the body.</li>\n"
      "<li>Entries with &quot;Also in&quot; belong to several sections and are listed once, in their first section.</li>\n"
      "<li>In an example, <code>→</code> starts what the statements above it put into the message box.</li>\n"
      "</ul>\n")
    w("<nav aria-label=\"Sections\"><h2 id=\"sections\">Sections</h2>\n<ul>\n")
    by_cat = {}
    for x in entries:
        by_cat.setdefault(x["cats"][0], []).append(x)
    order = [c for c, _ in cats if c in by_cat] + [c for c in by_cat if c not in titles]
    for cid in order:
        w(f"<li><a href=\"#{e(cid.replace('.', '-'))}\">{e(title(cid))}</a> ({len(by_cat[cid])})</li>\n")
    w("</ul>\n</nav>\n<main>\n")
    for cid in order:
        w(f"<section>\n<h2 id=\"{e(cid.replace('.', '-'))}\">{e(title(cid))}</h2>\n")
        for x in by_cat[cid]:
            w(f"<article id=\"{e(anchor(cid, x['key']))}\">\n<h3>{e(x['key'])}</h3>\n")
            fs = forms(x["syntax"])
            sep = "\n\n" if any("\n" in f for f in fs) else "\n"
            w("<pre><code>" + e(sep.join(fs)) + "</code></pre>\n")
            w(f"<p>{e(x['en'])}</p>\n")
            if x["example"]:
                w("<p class=\"meta\">Example:</p>\n<pre><code>" + e(example_display(x["example"])) + "</code></pre>\n")
            meta = []
            if x["oxt"]:
                meta.append("HyperZebra extension; also in OpenXTalk")
            elif x["hz"]:
                meta.append("HyperZebra extension")
            else:
                meta.append("HyperCard")
            if len(x["cats"]) > 1:
                meta.append("Also in: " + ", ".join(title(c) for c in x["cats"][1:]))
            w(f"<p class=\"meta\">{e('. '.join(meta))}</p>\n</article>\n")
        w("</section>\n")
    w("</main>\n</body>\n</html>\n")
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("".join(out))
    print(f"wrote {OUT}: {len(entries)} entries")


if __name__ == "__main__":
    main()
