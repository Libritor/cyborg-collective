"""The portfolio page: a short selection of the work, in pictures.

    python portfolio/build_portfolio.py            write portfolio/index.html, then the site's menu into it
    python portfolio/build_portfolio.py --check    change nothing; fail if the page on disk is not what would be written,
                                                   if a picture is missing, or if a piece names a card that is not there

What is written by hand is portfolio.json. A piece that names a card (its "slug") takes the venue, the authors and
the link from projects/cards.json, which projects/build_projects.py reads from mersivity.com, so the two pages agree.
The page carries no script. Standard library only.
"""
import html
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ME = "Alexander Vicol"


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def esc(s):
    return html.escape(s, quote=True)


def linked(s):
    """Plain words with [words](address) links."""
    out, last = [], 0
    for m in re.finditer(r"\[([^\]]+)\]\(([^)\s]+)\)", s):
        out.append(esc(s[last:m.start()]))
        out.append('<a href="%s">%s</a>' % (esc(m.group(2)), esc(m.group(1))))
        last = m.end()
    out.append(esc(s[last:]))
    return "".join(out)


def outside(href):
    return ' rel="noopener"' if re.match(r"https?://", href) else ""


def cards():
    data = load(os.path.join(ROOT, "projects", "cards.json"))
    by, groups = {}, []
    for g in data["groups"]:
        groups.append(g)
        for c in g["cards"]:
            by[c["slug"]] = c
    return data, groups, by


def authors_short(people):
    names = [p.strip() for p in people.split(",") if p.strip()]
    if len(names) <= 3:
        return ", ".join(names)
    return ", ".join(names[:2]) + ", et al."


def counts(groups):
    """The numbers of the tiles, counted from the cards (so they are the Projects page's own)."""
    n = {"ieee2026": 0, "icce2027": 0, "symposium": 0, "first": 0, "all": 0}
    for g in groups:
        title = g.get("title", "")
        key = ("ieee2026" if "IEEE conferences in 2026" in title else "icce2027" if "ICCE 2027" in title
               else "symposium" if "Symposium" in title else None)
        if not key:
            continue                                   # a project with no paper yet is not counted among the papers
        for c in g["cards"]:
            n["all"] += 1
            n[key] += 1
            people = [p.strip() for p in (c.get("people") or "").split(",") if p.strip()]
            if people and people[0] == ME:
                n["first"] += 1
    return n


def piece(p, sizes, by, first, wide=False):
    name = p["img"]
    if name not in sizes:
        raise SystemExit("no picture for %r: run the picture step first (sizes.json)" % name)
    w, h = sizes[name]
    card = by.get(p["slug"]) if p.get("slug") else None
    if p.get("slug") and not card:
        raise SystemExit("piece %r names a card that is not in projects/cards.json: %r" % (name, p["slug"]))
    venue = p.get("venue") or (card["venue"] if card else "")
    who = authors_short(card["people"]) if card and card.get("people") else ""
    line = " · ".join(x for x in (venue, who) if x)
    links = []
    if card and card.get("link"):
        links.append((card["link"], "The paper's page"))
    for m in p.get("more", []):
        links.append((m["href"], m["text"]))
    links_html = ""
    if links:
        links_html = '<span class="piece-links">%s</span>' % " ".join(
            '<a href="%s"%s>%s</a>' % (esc(a), outside(a), esc(t)) for a, t in links)
    lazy = "" if first else ' loading="lazy"'
    return ('    <figure class="piece%s" id="w-%s"><a class="piece-pic" href="img/%s.jpg" title="The picture at full size">'
            '<img src="img/%s.jpg" width="%d" height="%d"%s alt="%s"></a>'
            '<figcaption><b>%s</b><span class="piece-venue">%s</span><span class="piece-words">%s</span>%s</figcaption></figure>'
            % (" wide" if wide else "", esc(name), esc(name), esc(name), w, h, lazy, esc(p["alt"]), esc(p["title"]), esc(line), esc(p["words"]), links_html))


def build():
    d = load(os.path.join(HERE, "portfolio.json"))
    sizes = load(os.path.join(HERE, "sizes.json"))
    data, groups, by = cards()
    n = counts(groups)
    stamp = re.sub(r"\D", "", data.get("fetched", "")) or "1"
    L = []
    a = L.append
    a("<!doctype html>")
    a('<html lang="en">')
    a("<head>")
    a('<meta charset="utf-8">')
    a('<meta name="viewport" content="width=device-width, initial-scale=1">')
    a("<title>%s · %s · Cyborg Collective</title>" % (esc(d["kicker"]), esc(d["title"])))
    a('<meta name="description" content="A short selection of the work of Alexander Vicol, with Steve Mann and the Mersivity team '
      'at the University of Toronto, in pictures: wearable brain sensing outdoors, the instruments built for it, and the community round it.">')
    a('<link rel="stylesheet" href="../style.css">')
    a('<link rel="stylesheet" href="portfolio.css?v=%s">' % stamp)
    a("</head>")
    a('<body class="portfolio-page">')
    a("<main>")
    a('<header class="top pf-head">')
    a('  <div class="pf-words">')
    a('  <p class="crumbs"><a href="../">Cyborg Collective</a> › %s</p>' % esc(d["kicker"]))
    a("  <h1>%s</h1>" % esc(d["title"]))
    for para in d["lead"]:
        a('  <p class="tag">%s</p>' % linked(para))
    a("  </div>")
    po = d["portrait"]
    a('  <a class="pf-portrait" href="%s" title="%s"><img src="%s" width="%d" height="%d" alt="%s"></a>'
      % (esc(po["href"]), esc(po["caption"]), esc(po["src"]), po["width"], po["height"], esc(po["alt"])))
    a("</header>")
    a('<div class="tiles pf-tiles">')
    a('  <a class="tile" href="../projects/#ieee2026"><b>%d</b><span>papers published at IEEE conferences in 2026</span></a>' % n["ieee2026"])
    a('  <a class="tile" href="../projects/#icce2027"><b>%d</b><span>more accepted at IEEE ICCE 2027</span></a>' % n["icce2027"])
    a('  <a class="tile" href="../projects/#symposium"><b>%d</b><span>in the open Mersivity Symposium Proceedings</span></a>' % n["symposium"])
    a('  <a class="tile" href="../projects/"><b>%d</b><span>of these %d papers as first author</span></a>' % (n["first"], n["all"]))
    a("</div>")
    nav = ['<a href="#%s">%s</a>' % (esc(g["id"]), esc(g["title"])) for g in d["groups"]]
    nav.append('<a href="#%s">%s</a>' % (esc(d["press"]["id"]), esc(d["press"]["title"])))
    nav.append('<a href="#%s">%s</a>' % (esc(d["more"]["id"]), esc(d["more"]["title"])))
    a('<nav class="project-groups pf-nav" aria-label="Parts of this page">')
    a("  " + "".join(nav))
    a("</nav>")
    first = True
    for g in d["groups"]:
        a('<section id="%s">' % esc(g["id"]))
        a("  <h2>%s</h2>" % esc(g["title"]))
        a('  <p class="sub">%s</p>' % esc(g["lead"]))
        a('  <div class="pieces">')
        k = len(g["pieces"])
        for i, p in enumerate(g["pieces"]):
            a(piece(p, sizes, by, first, wide=(k % 3 == 2 and i >= k - 2)))     # a last row of two shares the width in halves
            first = False
        a("  </div>")
        a("</section>")
    pr = d["press"]
    a('<section id="%s">' % esc(pr["id"]))
    a("  <h2>%s</h2>" % esc(pr["title"]))
    a('  <p class="sub">%s</p>' % esc(pr["lead"]))
    a('  <ul class="press">')
    for it in pr["items"]:
        a('    <li><b>%s</b> <span class="press-when">%s</span><a href="%s"%s>%s</a><span class="press-line">%s</span></li>'
          % (esc(it["outlet"]), esc(it["when"]), esc(it["href"]), outside(it["href"]), esc(it["headline"]), esc(it["line"])))
    a("  </ul>")
    a("</section>")
    mo = d["more"]
    a('<section id="%s">' % esc(mo["id"]))
    a("  <h2>%s</h2>" % esc(mo["title"]))
    a('  <div class="pf-doors">')
    for it in mo["doors"]:
        a('    <a class="pf-door" href="%s"%s><b>%s</b><span>%s</span></a>' % (esc(it["href"]), outside(it["href"]), esc(it["title"]), esc(it["words"])))
    a("  </div>")
    a("</section>")
    a("</main>")
    a("<footer>")
    a('  <p>%s <a href="../">Cyborg Collective</a></p>' % d["foot"])
    a("</footer>")
    a("</body>")
    a("</html>")
    return "\n".join(L) + "\n", d, sizes


def strip_menu(page):
    page = re.sub(r"[ \t]*<!-- site-menu:.*?<!-- /site-menu -->[ \t]*\r?\n?", "", page, flags=re.S)
    return re.sub(r"[ \t]*<link\b[^>]*\bdata-site-menu\b[^>]*>[ \t]*\r?\n?", "", page)


def main():
    page, d, sizes = build()
    out = os.path.join(HERE, "index.html")
    missing = [n for n in sizes if not os.path.exists(os.path.join(HERE, "img", n + ".jpg"))]
    used = {p["img"] for g in d["groups"] for p in g["pieces"]}
    if "--check" in sys.argv:
        bad = []
        if missing:
            bad.append("pictures missing: %s" % ", ".join(missing))
        if used - set(sizes):
            bad.append("pieces with no size: %s" % ", ".join(sorted(used - set(sizes))))
        if not os.path.exists(out):
            bad.append("portfolio/index.html is not there")
        else:
            with open(out, encoding="utf-8") as f:
                have = f.read().replace("\r\n", "\n")
            if strip_menu(have) != page:
                bad.append("portfolio/index.html is not what portfolio.json and the cards would give: run build_portfolio.py")
        for b in bad:
            print("FAIL", b)
        print("portfolio: %d pieces, %d pictures, %s" % (len(used), len(sizes), "ok" if not bad else "%d problem(s)" % len(bad)))
        sys.exit(1 if bad else 0)
    if missing:
        raise SystemExit("pictures missing in portfolio/img: %s" % ", ".join(missing))
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    os.replace(tmp, out)
    print("wrote portfolio/index.html: %d pieces in %d groups, %d press lines" % (len(used), len(d["groups"]), len(d["press"]["items"])))
    subprocess.run([sys.executable, os.path.join(ROOT, "site_menu.py")], check=True)


if __name__ == "__main__":
    main()
