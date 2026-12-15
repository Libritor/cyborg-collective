"""The Projects page: the cards of www.mersivity.com/projects.htm that one person is an author of.

    python projects/build_projects.py --fetch     read mersivity.com again: rewrites cards.json and img/
    python projects/build_projects.py             write index.html from cards.json

The Mersivity page lists every paper of the team as a card (picture, short title, venue, one line) in groups, and
each card opens that paper's own page there, which names the authors. --fetch reads the page, then each paper's
page, keeps the cards whose authors include AUTHOR, in the page's own order and groups, and copies their pictures
here (the site loads nothing from another site). What a card says is copied word for word. Cards that are left out
are listed in cards.json under "left_out", with the authors their pages give, so the choice can be checked.

own.json, written by hand, is what this site adds to that: the paragraph on the thread through the work (it links
to cards on the page), the conversations (a picture and a line each), and projects the Mersivity page does not list
yet, which are drawn as the same card but open nothing. Their pictures sit in img/ beside the copied ones.

Only the standard library is used. A page here has no script: it is plain HTML and one small stylesheet.
"""
import datetime
import html
import http.client
import json
import os
import re
import sys
import time
import urllib.request

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
SITE = "https://www.mersivity.com/"
SOURCE = SITE + "projects.htm"
AUTHOR = "Alexander Vicol"
MATCH = "Vicol"                                   # how the author is looked for in a paper's author line
PERSON_PAGE = "../people/alexander-vicol/"

# What is said under each group's heading here. The headings themselves are the Mersivity page's.
LEADS = {
    "ieee2026": "ICCE (Dubai), CBMS (Limassol), ICMA (Changchun) and GEM (Berlin). Each card opens the paper's page, which links to the paper on IEEE Xplore.",
    "symposium": "Papers in the open-access proceedings of the Mersivity / WaterHCI Symposium on Zenodo: summer 2025, December 2025 and 2026.",
    "icce2027": "Accepted at the IEEE International Conference on Consumer Electronics, held in Las Vegas, January 8 to 11, 2027.",
    "current": "Work in progress whose papers are not yet published.",
}


def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (projects page builder)"})
    for attempt in range(4):                      # the site sometimes drops one connection out of sixty
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            break
        except (OSError, http.client.HTTPException):
            if attempt == 3:
                raise
            time.sleep(3 * (attempt + 1))
    return data if binary else data.decode("utf-8")


def text(fragment):
    """The words of a piece of HTML: tags off, entities read, spaces single."""
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", fragment))).strip()


def write(path, data):
    """Whole file or nothing: written beside the target, then moved over it."""
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
    os.replace(tmp, path)


CARD = re.compile(
    r'<a class="project-card" href="research/(?P<slug>[a-z0-9-]+)\.htm">\s*'
    r'<img src="(?P<img>[^"]+)" alt="(?P<alt>[^"]*)">\s*'
    r'(?:<span class="card-badge">(?P<badge>[^<]*)</span>\s*)?'
    r'<div class="card-body">\s*'
    r'<div class="card-title">(?P<title>.*?)</div>\s*'
    r'<div class="card-venue">(?P<venue>.*?)</div>\s*'
    r'<div class="card-blurb">(?P<blurb>.*?)</div>', re.S)
GROUP = re.compile(r'<h3 class="grid-group" id="group-(?P<id>[a-z0-9]+)">(?P<title>.*?)\s*<small>', re.S)


def fetch():
    page = get(SOURCE)
    a, b = page.index("<!-- research-grid:start"), page.index("<!-- research-grid:end")
    grid = page[a:b]
    marks = [(m.start(), "group", m) for m in GROUP.finditer(grid)] + [(m.start(), "card", m) for m in CARD.finditer(grid)]
    said = grid.count('class="project-card"')
    if said != sum(1 for m in marks if m[1] == "card"):
        sys.exit("the page has %d cards but %d were read: its markup has changed" % (said, sum(1 for m in marks if m[1] == "card")))
    groups, left_out = [], []
    os.makedirs(os.path.join(HERE, "img"), exist_ok=True)
    for _, kind, m in sorted(marks, key=lambda t: t[0]):
        if kind == "group":
            groups.append({"id": m.group("id"), "title": text(m.group("title")), "cards": []})
            continue
        slug = m.group("slug")
        paper = get(SITE + "research/%s.htm" % slug)
        full = re.search(r"<h1>(.*?)</h1>", paper, re.S)
        who = re.search(r"<h3>([^<]*)</h3>\s*<p>(.*?)</p>\s*<h3>Links</h3>", paper, re.S)
        people = text(who.group(2)) if who else ""
        card = {
            "slug": slug,
            "title": text(m.group("title")),
            "venue": text(m.group("venue")),
            "blurb": text(m.group("blurb")),
            "alt": html.unescape(m.group("alt")),
            "badge": text(m.group("badge") or ""),
            "full_title": text(full.group(1)) if full else "",
            "people_label": text(who.group(1)) if who else "",
            "people": people,
            "link": SITE + "research/%s.htm" % slug,
        }
        if MATCH not in people:
            left_out.append({"slug": slug, "title": card["title"], "group": groups[-1]["id"], "people": people})
            print("  left out  %-30s %s" % (slug, people[:90] or "(the page names nobody)"))
            continue
        write(os.path.join(HERE, "img", slug + ".jpg"), get(SITE + m.group("img").split("?")[0], binary=True))
        groups[-1]["cards"].append(card)
        print("  kept      %-30s %s" % (slug, card["venue"]))
    kept = {c["slug"] for g in groups for c in g["cards"]}
    own = json.load(open(os.path.join(HERE, "own.json"), encoding="utf-8"))
    ours = {p["slug"] for p in own.get("projects", [])} | {t["img"][:-4] for t in (own.get("conversations") or {}).get("items", [])}
    for name in os.listdir(os.path.join(HERE, "img")):                  # a picture whose card is gone goes too
        if name.endswith(".jpg") and name[:-4] not in kept and name[:-4] not in ours:
            os.remove(os.path.join(HERE, "img", name))
    data = {"source": SOURCE, "fetched": datetime.date.today().isoformat(), "author": AUTHOR,
            "groups": [g for g in groups if g["cards"]], "left_out": left_out}
    write(os.path.join(HERE, "cards.json"), json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    print("%d cards kept in %d groups, %d left out" % (len(kept), len(data["groups"]), len(left_out)))


def esc(s):
    return html.escape(s, quote=True)


def threaded(paragraph, slugs):
    """A paragraph of own.json's thread as HTML: [words](slug) becomes a link to that card on this page."""
    def link(m):
        if m.group(2) not in slugs:
            sys.exit("own.json: the thread links to a card that is not on the page: %s" % m.group(2))
        return '<a href="#p-%s">%s</a>' % (m.group(2), esc(m.group(1)))
    parts = re.split(r"(\[[^\]]+\]\([a-z0-9-]+\))", paragraph)
    return "".join(re.sub(r"\[([^\]]+)\]\(([a-z0-9-]+)\)", link, p) if p.startswith("[") else esc(p) for p in parts)


def build():
    data = json.load(open(os.path.join(HERE, "cards.json"), encoding="utf-8"))
    own = json.load(open(os.path.join(HERE, "own.json"), encoding="utf-8"))
    groups = data["groups"]
    papers = sum(len(g["cards"]) for g in groups)
    for p in own.get("projects", []):                 # a project this site lists itself goes last in its group
        next(g for g in groups if g["id"] == p["group"])["cards"].append(dict(p, own=True, badge="", full_title=p["title"]))
    total = sum(len(g["cards"]) for g in groups)
    more = total - papers
    slugs = {c["slug"] for g in groups for c in g["cards"]}
    talks = own.get("conversations") or {"items": []}
    when = datetime.date.fromisoformat(data["fetched"])
    stamp = "%d %s %d" % (when.day, when.strftime("%b"), when.year)
    version = datetime.date.today().strftime("%Y%m%d")
    jumps = [(g["id"], g["title"], len(g["cards"])) for g in groups]
    if talks["items"]:
        jumps.insert(0, (talks["id"], talks["title"], len(talks["items"])))
    out = []
    out.append("""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Projects · Cyborg Collective</title>
<meta name="description" content="The papers and projects %s is an author of, with Steve Mann and the Mersivity team at the University of Toronto: cyborg psychology, brain sensing, extended reality, wearables and water.">
<link rel="stylesheet" href="../style.css">
<link rel="stylesheet" href="projects.css?v=%s">
</head>
<body class="projects-page">
<main>
<header class="top">
  <p class="crumbs"><a href="../">Cyborg Collective</a></p>
  <h1>Projects</h1>
  <p class="tag">The %d papers and projects on mersivity.com that <a href="%s">%s</a>, who built this site, is an author of, with Steve Mann and the Mersivity team at the University of Toronto%s. Each card opens the project's own page on mersivity.com: a summary, the abstract, the authors and the link to the paper. A short selection, in pictures, is on the <a href="../portfolio/">Portfolio</a> page.</p>
%s
</header>
<nav class="project-groups" aria-label="Groups on this page">
  %s
</nav>""" % (esc(data["author"]), version, papers, PERSON_PAGE, esc(data["author"]),
             ", and %s more in progress" % ("one" if more == 1 else more) if more else "",
             "\n".join('  <p class="tag thread">%s</p>' % threaded(p, slugs) for p in own.get("thread", [])),
             "".join('<a href="#%s">%s <small>(%d)</small></a>' % (i, esc(t), n) for i, t, n in jumps)))
    if talks["items"]:                                 # people the work was talked through with: a picture and a line each
        out.append('<section id="%s">' % talks["id"])
        out.append('  <h2>%s <small>(%d)</small></h2>' % (esc(talks["title"]), len(talks["items"])))
        out.append('  <p class="sub">%s</p>' % esc(talks["lead"]))
        out.append('  <div class="talks">')
        for t in talks["items"]:
            out.append(
                '    <figure class="talk"><img src="img/%s" width="%d" height="%d" loading="lazy" alt="%s">'
                '<figcaption><b>%s</b><span class="talk-where">%s</span><span class="talk-said">%s</span></figcaption></figure>'
                % (esc(t["img"]), t["width"], t["height"], esc(t["alt"]), esc(t["who"]),
                   esc(" · ".join(x for x in (t["where"], t["when"]) if x)), esc(t["said"])))
        out.append("  </div>")
        out.append("</section>")
    first = True
    for g in groups:
        out.append('<section id="%s">' % g["id"])
        out.append('  <h2>%s <small>(%d)</small></h2>' % (esc(g["title"]), len(g["cards"])))
        lead = LEADS.get(g["id"], "")
        odd = [c for c in g["cards"] if g["id"] == "ieee2026" and not c["venue"].startswith("IEEE ")]
        if odd:                                   # the Mersivity page keeps a current project among its first cards
            one = len(odd) == 1
            lead += " %s %s here too, as on the Mersivity page: %s not yet published." % (
                " and ".join(c["title"] for c in odd), "sits" if one else "sit",
                "a current project whose paper is" if one else "current projects whose papers are")
        mine = [c for c in g["cards"] if c.get("own")]
        if mine:                                  # said plainly: these cards are this site's, and open nothing yet
            one = len(mine) == 1
            lead += " %s %s listed by this site and %s no page on mersivity.com yet." % (
                " and ".join(c["title"] for c in mine), "is" if one else "are", "has" if one else "have")
        if lead:
            out.append('  <p class="sub">%s</p>' % esc(lead))
        out.append('  <div class="project-grid">')
        for c in g["cards"]:
            inside = ('<img src="img/%s.jpg" width="600" height="600"%s alt="%s">%s'
                      '<span class="card-body"><b class="card-title">%s</b><span class="card-venue">%s</span><span class="card-blurb">%s</span></span>'
                      % (c["slug"], "" if first else ' loading="lazy"', esc(c["alt"]),
                         '<span class="card-badge">%s</span>' % esc(c["badge"]) if c["badge"] else "",
                         esc(c["title"]), esc(c["venue"]), esc(c["blurb"])))
            if c["link"]:
                out.append('    <a class="project-card" id="p-%s" href="%s" title="%s">%s</a>' % (c["slug"], esc(c["link"]), esc(c["full_title"] or c["title"]), inside))
            else:                                 # no page to open yet: the same card, not a link
                out.append('    <div class="project-card own" id="p-%s">%s</div>' % (c["slug"], inside))
        out.append("  </div>")
        out.append("</section>")
        first = False
    out.append("""</main>
<footer>
  <p>The cards that open a page, with their pictures and their words, are those of <a href="%s">the Publications page of mersivity.com</a>, read on %s and kept to the ones whose authors include %s. The paragraph on the thread, the conversations and any card that opens nothing are this site's own (<code>projects/own.json</code>). Written by <code>projects/build_projects.py</code>. <a href="../">Cyborg Collective</a></p>
</footer>
</body>
</html>
""" % (esc(data["source"]), stamp, esc(data["author"])))
    write(os.path.join(HERE, "index.html"), "\n".join(out))
    menu = os.path.join(os.path.dirname(HERE), "site_menu.py")      # the site's menu, written into the top of every page: this page gets it back
    if os.path.exists(menu):
        import subprocess
        subprocess.run([sys.executable, menu], check=True)
    print("index.html: %d cards in %d groups (%d of them this site's own), %d conversations" % (total, len(groups), more, len(talks["items"])))


if __name__ == "__main__":
    if "--fetch" in sys.argv:
        fetch()
    build()
