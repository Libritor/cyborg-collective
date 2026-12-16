"""The projects of one person, as mersivity.com shows them: a page of cards, and a page for each project.

    python projects/build_projects.py --fetch     read mersivity.com again: rewrites cards.json, pages.json and the pictures
    python projects/build_projects.py             write the pages from cards.json, pages.json and own.json
    python projects/build_projects.py --check     change nothing; fail if a page is not what those three give

www.mersivity.com/projects.htm lists every paper of the team as a card (a square picture, a short title, the venue,
one line), in groups, and each card opens that paper's own page there (research/<slug>.htm): the full title, the
venue, pictures, a summary, the abstract, the authors and the links. --fetch reads the page, then each paper's page,
and keeps the cards whose authors include AUTHOR, in the page's own order and groups. What a card says and what a
paper's page says are copied word for word, and every picture is copied here (the site loads nothing from another
site): a card's picture to img/<slug>.jpg, a page's pictures to <slug>/. Cards that are left out are listed in
cards.json under "left_out", with the authors their pages give, so the choice can be checked.

The pages written are index.html (the cards: this is the site's portfolio) and <slug>/index.html for each card, so a
card opens the project's page on this site, as it does on mersivity.com. Inside a project's page a link to another
project goes to that project's page here if it has one, and to mersivity.com if not. ../portfolio/index.html, the
address of an earlier page, is written as a plain page that passes the visitor on to the cards.

own.json, written by hand, is what this site adds: the types of project the cards can be narrowed to and each
card's types, cards kept off the page ('not_shown': their own pages stay), the line on the thread through the work, the conversations (a
picture and a line each), and projects the Mersivity page does not list yet, which are drawn as the same card but
open nothing. Their pictures sit in img/ beside the copied ones.

publications.json, also this site's own, is the publication list drawn under the cards: every paper, in groups,
with the venue, the DOI where there is one and the project's page here where there is one. It is not read from
mersivity.com (the cards are that site's choice of projects; the list is every paper), and no card is counted from it.

Only the standard library is used. No page here has a script: narrowing the cards to one type is done by the
stylesheet, from a row of plain radio buttons.
"""
import datetime
import hashlib
import html
import http.client
import importlib.util
import json
import os
import re
import shutil
import sys
import time
import urllib.request

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SITE = "https://www.mersivity.com/"
SOURCE = SITE + "projects.htm"
AUTHOR = "Alexander Vicol"
MATCH = "Vicol"                                   # how the author is looked for in a paper's author line
PERSON_PAGE = "../people/alexander-vicol/"
MENU_PLACE = "portfolio"                          # the entry of menu.json these pages stand under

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
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
    os.replace(tmp, path)


def load(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return json.load(f)


CARD = re.compile(
    r'<a class="project-card" href="research/(?P<slug>[a-z0-9-]+)\.htm">\s*'
    r'<img src="(?P<img>[^"]+)" alt="(?P<alt>[^"]*)">\s*'
    r'(?:<span class="card-badge">(?P<badge>[^<]*)</span>\s*)?'
    r'<div class="card-body">\s*'
    r'<div class="card-title">(?P<title>.*?)</div>\s*'
    r'<div class="card-venue">(?P<venue>.*?)</div>\s*'
    r'<div class="card-blurb">(?P<blurb>.*?)</div>', re.S)
GROUP = re.compile(r'<h3 class="grid-group" id="group-(?P<id>[a-z0-9]+)">(?P<title>.*?)\s*<small>', re.S)
CRUMB = re.compile(r'[ \t]*<p class="research-crumb">.*?</p>[ \t]*\n?', re.S)
FIG = re.compile(r'src="\.\./figs/research2026/([A-Za-z0-9_.-]+?)(?:\?[^"]*)?"')
PICTURE = (".jpg", ".jpeg", ".png", ".gif", ".webp")


def body_of(paper, slug):
    """What a paper's page says between its two "back to the list" lines: the title, the venue, the pictures, the
    summary, the abstract, the authors and the links, as that page's own HTML."""
    main = paper[paper.index("<main>") + len("<main>"):paper.index("</main>")]
    crumbs = list(CRUMB.finditer(main))
    if len(crumbs) != 2:
        sys.exit("research/%s.htm has %d lines back to the list, not two: its markup has changed" % (slug, len(crumbs)))
    body = main[crumbs[0].end():crumbs[1].start()].strip("\n")
    rest = re.sub(r'src="\.\./figs/research2026/[^"]+"', "", body)
    odd = re.findall(r'\bsrc="([^"]*)"', rest)
    if odd or "<script" in body.lower() or "<iframe" in body.lower() or "<style" in body.lower():
        sys.exit("research/%s.htm carries something this builder does not copy (%s): look at it first" % (slug, odd[:2] or "a script, a frame or a style"))
    return body


def fetch():
    page = get(SOURCE)
    a, b = page.index("<!-- research-grid:start"), page.index("<!-- research-grid:end")
    grid = page[a:b]
    marks = [(m.start(), "group", m) for m in GROUP.finditer(grid)] + [(m.start(), "card", m) for m in CARD.finditer(grid)]
    said = grid.count('class="project-card"')
    if said != sum(1 for m in marks if m[1] == "card"):
        sys.exit("the page has %d cards but %d were read: its markup has changed" % (said, sum(1 for m in marks if m[1] == "card")))
    groups, left_out, pages = [], [], {}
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
            "link": slug + "/",                   # the project's page on this site
            "source": SITE + "research/%s.htm" % slug,
        }
        if MATCH not in people:
            left_out.append({"slug": slug, "title": card["title"], "group": groups[-1]["id"], "people": people})
            print("  left out  %-30s %s" % (slug, people[:90] or "(the page names nobody)"))
            continue
        write(os.path.join(HERE, "img", slug + ".jpg"), get(SITE + m.group("img").split("?")[0], binary=True))
        body = body_of(paper, slug)
        names = []
        for name in FIG.findall(body):            # the page's pictures, copied beside the page that will show them
            if name not in names:
                names.append(name)
                write(os.path.join(HERE, slug, name), get(SITE + "figs/research2026/" + name, binary=True))
        for name in os.listdir(os.path.join(HERE, slug)) if os.path.isdir(os.path.join(HERE, slug)) else []:
            if name.lower().endswith(PICTURE) and name not in names:
                os.remove(os.path.join(HERE, slug, name))          # a picture the page no longer shows
        pages[slug] = {"body": FIG.sub(lambda f: 'src="%s"' % f.group(1), body), "pictures": names}
        groups[-1]["cards"].append(card)
        print("  kept      %-30s %-28s %d pictures" % (slug, card["venue"], len(names)))
    kept = {c["slug"] for g in groups for c in g["cards"]}
    own = load("own.json")
    ours = {p["slug"] for p in own.get("projects", [])} | {t["img"][:-4] for t in (own.get("conversations") or {}).get("items", [])}
    for name in os.listdir(os.path.join(HERE, "img")):                  # a picture whose card is gone goes too
        if name.endswith(".jpg") and name[:-4] not in kept and name[:-4] not in ours:
            os.remove(os.path.join(HERE, "img", name))
    today = datetime.date.today().isoformat()
    data = {"source": SOURCE, "fetched": today, "author": AUTHOR, "groups": [g for g in groups if g["cards"]], "left_out": left_out}
    write(os.path.join(HERE, "cards.json"), json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    write(os.path.join(HERE, "pages.json"), json.dumps({
        "about": "What each kept paper's page on mersivity.com says between its two lines back to the list, as that page's own HTML, with its pictures' addresses cut down to their file names (the files are in <slug>/). Written by build_projects.py --fetch; not by hand.",
        "source": SITE + "research/", "fetched": today, "pages": pages}, indent=1, ensure_ascii=False) + "\n")
    print("%d cards kept in %d groups, %d left out, %d pictures on the projects' pages" % (
        len(kept), len(data["groups"]), len(left_out), sum(len(p["pictures"]) for p in pages.values())))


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


def look_version():
    """The stylesheet's address changes when the stylesheet does, so no browser keeps an old look."""
    with open(os.path.join(HERE, "projects.css"), "rb") as f:
        return hashlib.sha1(f.read().replace(b"\r\n", b"\n")).hexdigest()[:8]


def here_body(body, kept):
    """A paper's page, as copied, made to stand on this site: a link to another project goes to that project's page
    here if it has one and to mersivity.com if not, the first picture is fetched at once and the rest as they come
    near, and a link that opens a new window does not hand the new page this one."""
    def href(m):
        v = m.group(1)
        other = re.fullmatch(r"([a-z0-9-]+)\.htm(?:#.*)?", v)
        if other:                                 # another project: its page here if it has one
            return 'href="../%s/"' % other.group(1) if other.group(1) in kept else 'href="%sresearch/%s.htm"' % (SITE, other.group(1))
        if v.startswith("../projects.htm"):
            return 'href="../"'
        if re.fullmatch(r"https?://(?:www\.)?6ense\.com/?", v):
            return 'href="../../"'
        if v.startswith("../"):                   # anything else of the Mersivity site stays there
            return 'href="%s%s"' % (SITE, v[3:])
        return m.group(0)
    body = re.sub(r'href="([^"]*)"', href, body)
    body = re.sub(r'(href="\.\./\.\./")\s+target="_blank"(?:\s+rel="noopener")?', r"\1", body)      # this site, in this window
    body = re.sub(r'(<a\b[^>]*target="_blank")(?![^>]*\brel=)', r'\1 rel="noopener"', body)
    seen = []

    def picture(m):
        seen.append(1)
        return m.group(0) if len(seen) == 1 else m.group(0) + ' loading="lazy"'
    return re.sub(r"<img\b", picture, body)


def publications(pages):
    """The publication list under the cards, from publications.json: a heading and a numbered list for each group.
    It stands in a <div>, not a <section>, so that narrowing the cards to one type of project leaves it as it is."""
    if not os.path.exists(os.path.join(HERE, "publications.json")):
        return []
    pubs = load("publications.json")
    me = pubs["me"]

    def stop(s):                                      # a full stop, unless the words already end a sentence
        return s if s.endswith((".", "?", "!")) else s + "."

    def people(names):
        return ", ".join("<b>%s</b>%s" % (esc(me), esc(n[len(me):])) if n.startswith(me) else esc(n) for n in names)

    out = ['<div class="pubs" id="publications">', "  <h2>Publications</h2>", '  <p class="sub">%s</p>' % esc(pubs["lead"])]
    for g in pubs["groups"]:
        out.append('  <h3 id="%s">%s <small>(%d)</small></h3>' % (g["id"], esc(g["title"]), len(g["items"])))
        note = esc(g.get("note", ""))
        if g.get("doi"):                              # a volume with one DOI for all its papers
            note += ' <a href="https://doi.org/%s" target="_blank" rel="noopener">doi.org/%s</a>' % (esc(g["doi"]), esc(g["doi"]))
        if note.strip():
            out.append('  <p class="pub-note">%s</p>' % note.strip())
        out.append("  <ol>")
        for it in g["items"]:
            slug = it.get("slug")
            if slug and slug not in pages:
                sys.exit("publications.json: %r names a project page that is not on this site: %s" % (it["title"], slug))
            if it.get("doi"):
                title = '<a class="pub-title" href="https://doi.org/%s" target="_blank" rel="noopener">%s</a>' % (esc(it["doi"]), esc(it["title"]))
            elif slug:
                title = '<a class="pub-title" href="%s/">%s</a>' % (slug, esc(it["title"]))
            else:
                title = '<span class="pub-title">%s</span>' % esc(it["title"])
            line = "%s %s%s" % (stop(people(it["authors"])), title, "" if it["title"].endswith((".", "?", "!")) else ".")
            if it.get("where"):
                line += " " + esc(stop(it["where"]))
            if it.get("note"):
                line += ' <span class="pub-more">%s</span>' % esc(it["note"])
            if it.get("doi") and slug:
                line += ' <a class="pub-page" href="%s/">Project page</a>' % slug
            out.append("    <li>%s</li>" % line)
        out.append("  </ol>")
    out.append("</div>")
    return out


def pages_of():
    """Every page this builder writes, as {path from the site's root: text}, before the site's menu is put on."""
    data, own, copied = load("cards.json"), load("own.json"), load("pages.json")
    groups = data["groups"]
    kept = {c["slug"] for g in groups for c in g["cards"]}
    for p in own.get("projects", []):                 # a project this site lists itself goes last in its group
        next(g for g in groups if g["id"] == p["group"])["cards"].append(dict(p, own=True, badge="", full_title=p["title"]))
    every = [c for g in groups for c in g["cards"]]   # every card there is, on the page or kept off it
    hidden = own.get("not_shown", [])                 # cards kept off the page: a project's own page stays at its address
    lost = [s for s in hidden if s not in {c["slug"] for c in every}]
    if lost:
        sys.exit("own.json: not_shown names cards that are not there: %s" % lost)
    groups = [dict(g, cards=[c for c in g["cards"] if c["slug"] not in hidden]) for g in groups]
    groups = [g for g in groups if g["cards"]]        # a group with no card left on the page is not drawn
    cards = [c for g in groups for c in g["cards"]]
    total = len(cards)
    more = sum(1 for c in cards if c.get("own"))
    slugs = {c["slug"] for c in cards}
    types = own["types"]
    known = [t["id"] for t in types]
    kind = own["type_of"]
    for c in every:                                   # every card says what type of project it is, in own.json's words
        mine = kind.get(c["slug"], "").split()
        if not mine or [t for t in mine if t not in known]:
            sys.exit("own.json: type_of must give %s one or more of %s (it gives %r)" % (c["slug"], known, kind.get(c["slug"])))
    stray = sorted(set(kind) - {c["slug"] for c in every})
    if stray:
        sys.exit("own.json: type_of names cards that are not there: %s" % stray)
    count = {t: sum(1 for c in cards if t in kind[c["slug"]].split()) for t in known}
    talks = own.get("conversations") or {"items": []}
    when = datetime.date.fromisoformat(data["fetched"])
    stamp = "%d %s %d" % (when.day, when.strftime("%b"), when.year)
    version = look_version()
    jumps = [(g["id"], g["title"], len(g["cards"])) for g in groups]
    if talks["items"]:
        jumps.insert(0, (talks["id"], talks["title"], len(talks["items"])))

    # ---- the cards
    # Narrowing to one type of project with no script: a radio button for each type stands before the groups, and
    # the rules below (one set per type) take away the cards that are not of the chosen type, and a group left empty.
    rules = []
    for t in known:
        empty = [g["id"] for g in groups if not any(t in kind[c["slug"]].split() for c in g["cards"])]
        rules.append('#t-%s:checked ~ section .project-card:not([data-type~="%s"])%s { display: none; }'
                     % (t, t, "".join(", #t-%s:checked ~ #%s, #t-%s:checked ~ .project-groups a[href=\"#%s\"]" % (t, g, t, g) for g in empty)))
    rules.append(", ".join('#t-%s:checked ~ .project-filter label[for="t-%s"]' % (t, t) for t in ["all"] + known)
                 + " { background: var(--pj-on); color: var(--pj-on-ink); outline-color: var(--pj-on); }")
    rules.append(", ".join('#t-%s:focus-visible ~ .project-filter label[for="t-%s"]' % (t, t) for t in ["all"] + known)
                 + " { box-shadow: 0 0 0 3px var(--pj-ring); }")
    out = []
    out.append("""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Portfolio · Cyborg Collective</title>
<meta name="description" content="The papers and projects %s is an author of, with Steve Mann and the Mersivity team at the University of Toronto: cyborg psychology, brain sensing, extended reality, wearables and water. Each has its own page.">
<link rel="stylesheet" href="../style.css">
<link rel="stylesheet" href="projects.css?v=%s">
<style>
%s
</style>
</head>
<body class="projects-page">
<main>
<header class="top">
  <p class="crumbs"><a href="../">Cyborg Collective</a></p>
  <h1>Portfolio</h1>
  <p class="tag">Papers and projects by <a href="%s">%s</a>, with Steve Mann and the Mersivity team at the University of Toronto. Each card opens its own page.</p>
%s
</header>
<input class="pf" type="radio" name="type" id="t-all" checked>
%s
<nav class="project-groups" aria-label="Groups on this page">
  %s
</nav>
<div class="project-filter" role="group" aria-label="Show one type of project">
  <span class="pf-cap">Type of project</span>
  <label for="t-all">All <small>(%d)</small></label>%s
</div>""" % (esc(data["author"]), version, "\n".join(rules), PERSON_PAGE, esc(data["author"]),
             "\n".join('  <p class="tag thread">%s</p>' % threaded(p, slugs) for p in own.get("thread", [])),
             "\n".join('<input class="pf" type="radio" name="type" id="t-%s">' % t for t in known),
             "".join('<a href="#%s">%s <small>(%d)</small></a>' % (i, esc(t), n) for i, t, n in jumps)
             + ('<a href="#publications">Publications</a>' if os.path.exists(os.path.join(HERE, "publications.json")) else ""),
             total, "".join('<label for="t-%s">%s <small>(%d)</small></label>' % (t["id"], esc(t["label"]), count[t["id"]]) for t in types)))
    if talks["items"]:                                 # people the work was talked through with: a picture and a line each
        out.append('<section id="%s">' % talks["id"])
        out.append('  <h2>%s <small>(%d)</small></h2>' % (esc(talks["title"]), len(talks["items"])))
        out.append('  <p class="sub">%s</p>' % esc(talks["lead"]))
        out.append('  <div class="talks">')
        for t in talks["items"]:
            where = [x for x in (t["where"], t["when"]) if x]
            v = t.get("video")
            if v:                                      # the picture plays: the call itself, from where the talk begins.
                # A plain <video> with the browser's own controls and no script; nothing is fetched until it is played.
                if not os.path.exists(os.path.join(HERE, v["file"])):
                    sys.exit("own.json: %s has a video, %s, that is not in projects/" % (t["who"], v["file"]))
                pic = ('<video controls playsinline preload="none" poster="img/%s" width="%d" height="%d" aria-label="%s">'
                       '<source src="%s" type="video/mp4"><a href="%s">%s</a></video>'
                       % (esc(t["img"]), v["width"], v["height"], esc(v["label"]), esc(v["file"]), esc(v["file"]), esc(v["label"])))
                where.append("video, %d min" % v["minutes"])
            else:
                pic = '<img src="img/%s" width="%d" height="%d" loading="lazy" alt="%s">' % (esc(t["img"]), t["width"], t["height"], esc(t["alt"]))
            out.append(
                '    <figure class="talk%s">%s'
                '<figcaption><b>%s</b><span class="talk-where">%s</span><span class="talk-said">%s</span></figcaption></figure>'
                % (" plays" if v else "", pic, esc(t["who"]), esc(" · ".join(where)), esc(t["said"])))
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
            lead += " %s %s listed by this site and %s no page yet." % (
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
                out.append('    <a class="project-card" id="p-%s" data-type="%s" href="%s" title="%s">%s</a>'
                           % (c["slug"], kind[c["slug"]], esc(c["link"]), esc(c["full_title"] or c["title"]), inside))
            else:                                 # no page to open yet: the same card, not a link
                out.append('    <div class="project-card own" id="p-%s" data-type="%s">%s</div>' % (c["slug"], kind[c["slug"]], inside))
        out.append("  </div>")
        out.append("</section>")
        first = False
    out += publications({c["slug"] for c in every if c["link"]})
    out.append("""</main>
<footer>
  <p>The cards that open a page, with their pictures and their words, and the page each one opens, are those of <a href="%s">the Publications page of mersivity.com</a>, read on %s and kept to the ones whose authors include %s. The types of project, the paragraph on the thread, the conversations and any card that opens nothing are this site's own (<code>projects/own.json</code>), and so is the publication list (<code>projects/publications.json</code>). Written by <code>projects/build_projects.py</code>. <a href="../">Cyborg Collective</a></p>
</footer>
</body>
</html>
""" % (esc(data["source"]), stamp, esc(data["author"])))
    made = {"projects/index.html": "\n".join(out)}

    # ---- a page for each card that opens one: what its page on mersivity.com says, between two lines back to the cards
    for c in every:
        if not c["link"]:
            continue
        slug = c["slug"]
        if slug not in copied["pages"]:
            sys.exit("pages.json has no page for %s: run build_projects.py --fetch" % slug)
        # the way back lands on the project's card; a project kept off the page has no card, so it lands on the page
        back = '<p class="research-crumb"><a href="../%s">&larr; All projects</a></p>' % ("" if slug in hidden else "#p-" + slug)
        made["projects/%s/index.html" % slug] = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%s · Cyborg Collective</title>
<meta name="description" content="%s">
<link rel="stylesheet" href="../../style.css">
<link rel="stylesheet" href="../projects.css?v=%s">
</head>
<body class="projects-page project-page">
<main>
    %s

%s

    %s
</main>
<footer>
  <p>This page is the project's page on mersivity.com, <a href="%s">%s</a>, word for word and with its own pictures, read on %s. <a href="../">All projects</a> · <a href="../../">Cyborg Collective</a></p>
</footer>
</body>
</html>
""" % (esc(c["title"]), esc(c["blurb"]), version, back, here_body(copied["pages"][slug]["body"], kept), back,
       esc(c["source"]), esc(c["source"].split("//", 1)[1].replace("www.", "")), stamp)

    # ---- the address of the earlier portfolio page: a plain page that passes the visitor on to the cards
    made["portfolio/index.html"] = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Portfolio · Cyborg Collective</title>
<meta http-equiv="refresh" content="0; url=../projects/">
<link rel="stylesheet" href="../style.css">
</head>
<body>
<main>
<p>The portfolio is the page of projects: <a href="../projects/">6ense.com/projects/</a>.</p>
</main>
</body>
</html>
"""
    return made, {"cards": total, "groups": len(groups), "own": more, "talks": len(talks["items"]), "pages": len(made) - 2}


def site_menu():
    spec = importlib.util.spec_from_file_location("site_menu", os.path.join(ROOT, "site_menu.py"))
    sm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sm)
    return sm


def with_menu(made):
    """The pages as they stand on the site: with the site's menu at the top, where menu.json gives a page one."""
    if not os.path.exists(os.path.join(ROOT, "site_menu.py")):
        return made
    sm = site_menu()
    menu = sm.load()
    return {rel: (t if rel == "portfolio/index.html" else sm.stamp_text(t, {"path": rel, "here": MENU_PLACE}, menu)) for rel, t in made.items()}


def old_folders(made):
    """Folders of projects that are no longer on the page (a card that went): a page and its pictures, nothing else."""
    keep = {rel.split("/")[1] for rel in made if rel.count("/") == 2 and rel.startswith("projects/")} | {"img"}
    gone = []
    for name in sorted(os.listdir(HERE)):
        d = os.path.join(HERE, name)
        if os.path.isdir(d) and name not in keep and not name.startswith((".", "_")):
            inside = os.listdir(d)
            if "index.html" in inside and all(f == "index.html" or f.lower().endswith(PICTURE) for f in inside):
                gone.append(name)
    return gone


def build():
    made, n = pages_of()
    for rel, t in with_menu(made).items():
        write(os.path.join(ROOT, *rel.split("/")), t)
    for name in old_folders(made):
        shutil.rmtree(os.path.join(HERE, name))
        print("removed %s/: its card is no longer on the page" % name)
    print("index.html: %d cards in %d groups (%d of them this site's own), %d conversations; %d project pages; ../portfolio/ passes on to it"
          % (n["cards"], n["groups"], n["own"], n["talks"], n["pages"]))


def check():
    made, n = pages_of()
    bad = []
    for rel, t in with_menu(made).items():
        path = os.path.join(ROOT, *rel.split("/"))
        if not os.path.exists(path):
            bad.append(rel + ": not there")
        elif open(path, encoding="utf-8").read() != t:      # line endings aside: a checkout may have changed them
            bad.append(rel + ": not what cards.json, pages.json and own.json give")
    bad += ["projects/%s/: a project's folder whose card is no longer on the page" % name for name in old_folders(made)]
    copied = load("pages.json")["pages"]
    for slug, p in sorted(copied.items()):
        for name in p["pictures"]:
            if not os.path.exists(os.path.join(HERE, slug, name)):
                bad.append("projects/%s/%s: a picture the page shows is not there" % (slug, name))
    for b in bad[:12]:
        print("FAIL", b)
    print("%s: %d pages" % ("PASS" if not bad else "FAIL (run projects/build_projects.py)", len(made)))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    if "--check" in sys.argv:
        check()
    if "--fetch" in sys.argv:
        fetch()
    build()
