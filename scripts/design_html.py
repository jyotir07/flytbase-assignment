"""Render docs/DESIGN.md to a print-ready HTML file matching the original DESIGN.pdf look (A4, Segoe UI).

    python scripts/design_html.py docs/DESIGN.md design.html
    node scripts/print_pdf.mjs "$(pwd)/qa" "$(pwd)/design.html" docs/DESIGN.pdf   # prints the page count; must be 2

Needs the `markdown` package (pip install markdown). Keep design.html out of the repo.
"""
import re
import sys

import markdown

src, out = sys.argv[1], sys.argv[2]
lines = open(src, encoding="utf-8").read().splitlines()

fixed = []
list_item = re.compile(r"^\s*([-*]|\d+\.)\s")
for line in lines:
    m = re.match(r"^( +)", line)
    if m and list_item.match(line):
        line = " " * (len(m.group(1)) * 2) + line.lstrip(" ")
    if list_item.match(line) and fixed and fixed[-1].strip() and not list_item.match(fixed[-1]) and not fixed[-1].startswith(" "):
        fixed.append("")
    fixed.append(line)

body = markdown.markdown("\n".join(fixed), extensions=["tables", "sane_lists"])

css = """
@page { size: A4; margin: 13mm 14mm 12mm 14mm; }
body { font-family: 'Segoe UI', sans-serif; font-size: 8.6pt; line-height: 1.38; color: #222; margin: 0; }
h1 { font-size: 15pt; margin: 0 0 4pt; }
h2 { font-size: 10.2pt; margin: 8pt 0 3pt; padding-bottom: 1.5pt; border-bottom: 1px solid #bbb; }
p { margin: 2pt 0 3pt; }
ul, ol { margin: 2pt 0 3pt; padding-left: 15pt; }
li { margin: 0 0 1pt; }
code { font-family: Consolas, monospace; font-size: 7.6pt; background: #f1f1f1; padding: 0 2pt; border-radius: 2pt; }
table { border-collapse: collapse; width: 100%; margin: 3pt 0 4pt; }
th, td { border: 1px solid #aaa; padding: 2pt 4pt; text-align: left; vertical-align: top; }
th { background: #eee; }
tr { break-inside: avoid; }
"""
html = f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>Live Incident Response and its independent QA system</title><style>{css}</style></head><body>{body}</body></html>"
open(out, "w", encoding="utf-8").write(html)
print("wrote", out)
