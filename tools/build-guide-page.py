#!/usr/bin/env python3
"""Writes hyperzebra-guide.html: English usage guides of HyperZebra as one plain page, mainly for
AI tools (games with sprites, background tasks and closures, the hz command line, hz mcp with 3D).
Not linked from the visible pages.

Usage: python3 tools/build-guide-page.py
The sources are English Markdown files in the HyperZebra sources (see PARTS); they are
translations of the Japanese documents of the same names with -ja.
"""
import datetime
import importlib.util
import os
import re

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.join(SITE, "..", "..", "HyperZebra")
OUT = os.path.join(SITE, "hyperzebra-guide.html")
PARTS = ["SPRITES.md", "TASKS-CLOSURES.md", "COMMAND-LINE.md", "MCP.md"]

# the Markdown converter of the stack format page
_spec = importlib.util.spec_from_file_location("format_page", os.path.join(os.path.dirname(__file__), "build-format-page.py"))
fmt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fmt)


def main():
    md = ["# HyperZebra usage guide\n"]
    for name in PARTS:
        text = open(os.path.join(REPO, name), encoding="utf-8").read()
        # "This is the English version of …" only matters in the sources
        text = re.sub(r"\s*This is the English version of\s.*?\.(?=\s)", "", text, count=1, flags=re.S)
        text = re.sub(r"^(#{1,5}) ", r"#\1 ", text, flags=re.M)
        md.append(text)
    title, body, toc = fmt.convert("\n\n".join(md))
    nav = ["<nav aria-label=\"Contents\"><h2 id=\"contents\">Contents</h2>\n<ul>"]
    for level, a, text in toc:
        nav.append(f'<li class="l{level}"><a href="#{a}">{text}</a></li>')
    nav.append("</ul></nav>")
    intro = ("<p class=\"note\">How to use parts of <a href=\"https://github.com/pgostation/HyperZebra\">HyperZebra</a> "
             "that go beyond HyperCard: 2D games (game loop, sprites, tweens, way finding, input, tiles, camera, particles, save data), "
             "ruby and typewriter text, background tasks and closures, the <code>hz</code> command line (running stacks, "
             "unit tests, dialogues, movies, git, game engine assets, converting, exporting, Godot projects) and the "
             "<code>hz mcp</code> server for AI assistants (scripts, playing, the card's 3D space and shaders). Generated from the HyperZebra sources and meant mainly for AI tools. "
             f"See also the <a href=\"{fmt.SYNTAX_PAGE}\">HyperZebraTalk syntax reference</a> and the "
             "<a href=\"hyperzebra-stack-format.html\">stack file format</a>. "
             f"Generated {datetime.date.today().isoformat()}.</p>")
    body = body.replace("</h1>", "</h1>\n" + intro + "\n" + "\n".join(nav), 1)
    page = ("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
            "<title>HyperZebra Usage Guide</title>\n"
            "<meta name=\"description\" content=\"HyperZebra usage guide: 2D games with the game loop, sprites, actions, "
            "tweens, way finding, touch, tiles, camera, particles and save data; ruby and typewriter text; background tasks, background computation "
            "and closures; the hz command line (hz run, hz test, hz dialogue, hz movie, git text form, hz import, hz migrate, hz convert, hz export, hz signal, hz godot); "
            "the hz mcp server for AI assistants, with 3D and shader tools.\">\n"
            "<link rel=\"canonical\" href=\"https://pgostation.github.io/HyperZebra-site/hyperzebra-guide.html\">\n"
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
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
