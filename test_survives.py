"""What has to stay true for this site to outlive its own changes. Run it before every push.

    python test_survives.py [URL]        -> "PASS <n> checks", exit 0

The site is built in layers, and each layer is allowed to fail without taking the ones under it down:

    1. plain pages     index.html's words, record.html: no script needed
    2. the record      app.js fills the tables from data/*.json and projects.json
    3. live            the relay (another computer): who is sharing now, the lists it keeps
    4. the band        music/: sound and the two panels at the top
    5. extras          splat-view.js, video-rtc.js, the 3-D views

The checks below take the layers away one at a time and look at what is left. They also check the rules that
keep it that way: nothing is loaded from another site, every file a page asks for is in the repository, each
module is asked for under one version tag, and record.html matches the data.

Without a URL the repository is served on a free local port. Give http://6ense.com/ to check what is published
(the file checks still read this folder).
"""
import functools
import glob
import html
import importlib.util
import json
import os
import re
import subprocess
import sys
import threading

sys.dont_write_bytecode = True
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = os.path.dirname(os.path.abspath(__file__))
RELAY = "cyborg-collective-relay.onrender.com"        # the one other computer the site talks to, and only for what is live
passed, failed = 0, []


def check(ok, what, detail=""):
    global passed
    if ok:
        passed += 1
    else:
        failed.append(what)
        print("  FAIL %s %s" % (what, str(detail)[:300]))


def read(rel):
    return open(os.path.join(ROOT, rel), encoding="utf-8").read()


def pages():
    out = [p for p in glob.glob(os.path.join(ROOT, "**", "*.html"), recursive=True) if os.sep + "vendor" + os.sep not in p and "test_" not in os.path.basename(p)]
    return sorted(os.path.relpath(p, ROOT).replace("\\", "/") for p in out)


def scripts():
    out = [p for p in glob.glob(os.path.join(ROOT, "**", "*.js"), recursive=True)
           if os.sep + "vendor" + os.sep not in p and not os.path.basename(p).startswith("test_") and os.sep + "node_modules" + os.sep not in p]
    return sorted(os.path.relpath(p, ROOT).replace("\\", "/") for p in out)


# ------------------------------------------------------------------ the files themselves
def file_checks():
    print("files")
    pj = json.loads(read("projects.json"))
    ok = isinstance(pj, dict) and isinstance(pj.get("projects"), list) and all(isinstance(p, dict) and p.get("id") and p.get("name") for p in pj["projects"])
    check(ok, "projects.json is an object with a list of projects, as the page reads it", type(pj).__name__)

    idx = json.loads(read("data/index.json"))
    rec = read("record.html")
    rows = len(re.findall(r"<tr><td>", rec))
    check(rows == len(idx["sessions"]), "record.html lists every session in data/index.json", "%d rows for %d sessions: run build_record.py" % (rows, len(idx["sessions"])))
    check("<script" not in rec.lower(), "record.html has no script on it")
    check(str(idx.get("built", "?")) in rec, "record.html was written from this catalogue (same build stamp)")

    # nothing is loaded from another site: a page that needs someone else's server stops when that server changes
    outside = []
    load = re.compile(r"""<(?:script|link|img|iframe|video|audio|source)\b[^>]*?\b(?:src|href)=["']?(https?:)?//[^"'\s>]+""", re.I)
    for rel in pages():
        text = read(rel)
        # a page's canonical address (site_menu.py) is a <link> that loads nothing: it says where the page itself stands
        outside += ["%s: %s" % (rel, m.group(0)[-80:]) for m in load.finditer(text) if not re.match(r'<link rel="canonical" href="https://6ense\.com/', m.group(0))]
        for m in re.finditer(r'<script type="importmap">(.*?)</script>', text, re.S):
            outside += ["%s: importmap %s" % (rel, u) for u in re.findall(r'"(https?://[^"]+)"', m.group(1))]
    for rel in scripts():
        outside += ["%s: %s" % (rel, m.group(0)[:90]) for m in re.finditer(r"""(?:\bfrom\s*|\bimport\s*\(\s*|importScripts\s*\(\s*)["'](?:https?:)?//[^"']+""", read(rel))]
    check(not outside, "no page or script loads code, styles, pictures or film from another site", outside[:4])

    # every local file a page or a module asks for is here
    missing = []
    for rel in pages():
        base = os.path.dirname(rel)
        for m in re.finditer(r"""<(?:script|link)\b[^>]*?\b(?:src|href)=["']?([^"'\s>]+)""", read(rel), re.I):
            u = m.group(1).split("?")[0].split("#")[0]
            if u and not re.match(r"(https?:)?//|data:|mailto:", u) and not os.path.exists(os.path.normpath(os.path.join(ROOT, base, u))):
                missing.append("%s -> %s" % (rel, u))
    imports = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}/[^"'?]+)(?:\?v=(\w+))?["']""")
    tags = {}
    for rel in scripts() + pages():
        base = os.path.dirname(rel)
        for m in imports.finditer(read(rel)):
            target = os.path.normpath(os.path.join(base, m.group(1))).replace("\\", "/")
            if not os.path.exists(os.path.join(ROOT, target)):
                missing.append("%s -> %s" % (rel, m.group(1)))
            tags.setdefault(target, set()).add(m.group(2))
    check(not missing, "every file a page or a module asks for is in the repository", missing[:5])
    # one module, one address: asked for under two version tags it would load twice and the two copies would not share state
    mixed = {t: sorted(str(v) for v in vs) for t, vs in tags.items() if len(vs) > 1 and not t.endswith("player.js")}
    check(not mixed, "each module is asked for under one version tag everywhere", mixed)

    # the head is shown as shape and grey: no scanner file and no patient field may ever sit beside it
    leaked = []
    for name in sorted(os.listdir(os.path.join(ROOT, "head"))):
        full = os.path.join(ROOT, "head", name)
        if os.path.isfile(full) and not name.endswith(".py"):
            blob = open(full, "rb").read()
            if b"DICM" in blob[:256] or b"PatientName" in blob or b"PatientBirth" in blob or b"PatientID" in blob:
                leaked.append(name)
    check(not leaked, "head/ holds no scanner file and no patient field", leaked)

    # the home page's slider steps through a sheet of pictures: the sheet must hold as many as the page says
    m = re.search(r'data-sheet="([^"]+)" data-frames="(\d+)" data-cols="(\d+)"', read("index.html"))
    sheet_ok = False
    if m and os.path.exists(os.path.join(ROOT, m.group(1))):
        from PIL import Image
        w, h = Image.open(os.path.join(ROOT, m.group(1))).size
        frames, cols = int(m.group(2)), int(m.group(3))
        cell = w // cols
        sheet_ok = w % cols == 0 and h % cell == 0 and (h // cell) * cols >= frames > (h // cell - 1) * cols
    check(sheet_ok, "the head's sheet of pictures holds the number of pictures the home page's slider steps through", m.groups() if m else "no sheet named")

    # the electrodes' names over the home page's picture stand where the picture's own record says its dots are
    wrote = sorted((name, float(left), float(top), float(hide)) for hide, left, top, name in
                   re.findall(r'<span class="head-site"[^>]*data-hide-at="([\d.]+)" style="left:([\d.]+)%;top:([\d.]+)%">([A-Z0-9]+)</span>', read("index.html")))
    drawn = sorted((e["name"], e["left"], e["top"], e["hide_at"]) for e in json.loads(read("head/picture.json")).get("sites", []) if e["facing"])
    check(len(wrote) >= 2 and wrote == drawn, "the home page names the electrodes its picture shows (%s), each where its dot is" % ", ".join(w[0] for w in wrote),
          "page %s, picture %s: run head/test_head_page.py --still and copy the line it prints into index.html" % (wrote, drawn))

    vend = os.path.join(ROOT, "space", "vendor", "three")
    check(os.path.exists(os.path.join(vend, "LICENSE")) and os.path.getsize(os.path.join(vend, "three.module.min.js")) > 500000,
          "the 3-D library the rooms page uses is kept beside it, with its licence")

    # the scans: the list is a plain page that names exactly the scans that are there, and the viewer's libraries are beside it
    sv = os.path.join(ROOT, "scans", "vendor")
    check(all(os.path.exists(os.path.join(sv, f)) for f in ("THREE_LICENSE", "SPARK_LICENSE", "three.module.js", "three.core.js", "spark.module.min.js")),
          "the libraries the scans' viewer uses are kept beside it, with their licences")
    listed = sorted(s["id"] for s in json.loads(read("scans/scans.json"))["scans"])
    have = sorted(d for d in os.listdir(os.path.join(ROOT, "scans", "runs")) if os.path.isdir(os.path.join(ROOT, "scans", "runs", d)))
    check(listed == have and "<script" not in read("scans/index.html").lower() and all('id="%s"' % s in read("scans/index.html") for s in listed),
          "the list of scans is a page with no script that names exactly the scans that are there", (listed, have))
    # the scans pages wear the home page's look: its stylesheet first, and the colours scans.css repeats for the laptop are the same ones
    tokens = lambda css: [re.sub(r"\s+", " ", t) for t in re.findall(r"--bg:[^}]+", css)]
    here, home = tokens(read("scans/scans.css")), tokens(read("style.css"))
    linked = [rel for rel in ("scans/index.html", "scans/how.html", "scans/view.html", "scans/live.html")
              if re.search(r'<link rel="stylesheet" href="\.\./style\.css">\s*<link rel="stylesheet" href="scans\.css\?v=\w+">', read(rel))]
    check(len(home) == 3 and here == home and len(linked) == 4, "the scans pages load the home page's stylesheet, and the colours repeated in scans.css are its own", (here, home, linked))
    # how a scan is made: a plain page, every tool it names is beside it, and none of them names somebody's own folders
    how = read("scans/how.html")
    named = re.findall(r'href="(tools/[^"]+)"', how)
    gone = [t for t in named if not os.path.exists(os.path.join(ROOT, "scans", t))]
    private = [t for t in sorted(os.listdir(os.path.join(ROOT, "scans", "tools")))
               if re.search(r"[A-Za-z]:[\\/]+Users[\\/]+\w", open(os.path.join(ROOT, "scans", "tools", t), encoding="utf-8", errors="replace").read())]
    check("<script" not in how.lower() and len(named) >= 15 and not gone and not private,
          "how a scan is made: a page with no script, with the %d tools it names beside it and no private folder named in them" % len(named), (gone, private))
    # the home page holds three sections: Live now, People and The record. The camera's, Scans in 3-D and Trust were
    # taken off it on 16 Dec 2026 and stay off; their pages keep their addresses. The list of scans sent from phones,
    # which stood inside Scans in 3-D, is at the foot of The record
    home = read("index.html")
    back = [k for k in ('id="camera"', 'id="scans"', 'id="trust"', 'id="receipt"', 'id="tiers"', 'id="anticipation"', "#trust", "#scans", "#camera") if k in home]
    rec = home[home.index('<section id="record">'):]
    rec = rec[:rec.index("</section>")]
    check(not back and re.findall(r'<section id="(\w+)">', home) == ["live", "proceedings", "people", "record"] and 'id="phone-scans"' in rec and 'id="phone-scan-rows"' in rec,
          "the home page: its sections are Live now, Proceedings, People and The record, and the list of scans from phones stands in The record", back)
    check(not re.search(r'href="#(?:scans|trust|camera)"', read("app.js")), "the home page's script points at no section that is gone")
    check(os.path.exists(os.path.join(ROOT, "trust", "reality_gates_preprint_2026.pdf")), "the preprint keeps its address (trust/reality_gates_preprint_2026.pdf)")

    # the camera page: its face library and model are kept beside it, unchanged from their publishers' copies
    import hashlib
    fv = os.path.join(ROOT, "face", "vendor", "mediapipe")
    listed = {name: digest for digest, name in re.findall(r"^    ([0-9a-f]{64})  (\S+)$", read("face/vendor/mediapipe/README.md"), re.M)}
    wrong = [n for n, h in listed.items() if not os.path.exists(os.path.join(fv, n)) or hashlib.sha256(open(os.path.join(fv, n), "rb").read()).hexdigest() != h]
    check(len(listed) == 6 and not wrong and os.path.exists(os.path.join(fv, "LICENSE")),
          "the face library and model the camera page uses are kept beside it with their licence, each file the one its publisher gives (%d checksums)" % len(listed), wrong)
    # ... and it may talk to no other site: the rule is in the page for the browser to keep, and none of the page's
    # own scripts sends or stores anything
    m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', read("face/index.html"))
    rule = {d.split()[0]: d.split()[1:] for d in m.group(1).split(";") if d.strip()} if m else {}
    sends = [rel for rel in scripts() if rel.startswith("face/")
             and re.search(r"\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage|sessionStorage|indexedDB|document\.cookie", read(rel))]
    check(rule.get("default-src") == ["'self'"] and rule.get("connect-src") == ["'self'"] and rule.get("form-action") == ["'none'"] and not sends,
          "the camera page carries the rule that lets it talk to no other site, and none of its own scripts sends or stores anything", (rule, sends))

    # people: a page only for someone in the list; a share is on a page only if the list gives it to that person;
    # nobody else's typed name is on anyone's page; each page is written whole, with one script on top of it
    pidx = json.loads(read("people/index.json"))["people"]
    slugs = [p["slug"] for p in pidx]
    check(len(slugs) >= 1 and all(os.path.exists(os.path.join(ROOT, "people", s, "index.html")) for s in slugs), "people: everyone in people/index.json has a page", slugs)
    # the Mersivity team (build_team.py): everyone its team page shows has a page here, with the portrait; a teammate
    # without a page of the kind above has one that holds the name, the role and the portrait, and claims nothing more
    team = json.loads(read("people/index.json")).get("team", [])
    mates = [m for m in team if not m["own_page"]]
    stray = [d for d in os.listdir(os.path.join(ROOT, "people")) if os.path.isdir(os.path.join(ROOT, "people", d)) and d not in slugs and d not in [m["slug"] for m in mates]]
    check(not stray, "people: there is no page for anyone who is not in the list", stray)
    check(len(team) >= 10 and {m["slug"] for m in team if m["own_page"]} <= set(slugs) and not {m["slug"] for m in mates} & set(slugs),
          "team: the list names the team, and says of each whether the page is their own or a teammate's", len(team))
    check(all(os.path.exists(os.path.join(ROOT, "people", m["slug"], f)) for m in team for f in ("index.html", "swim.jpg", "swim_640.jpg")),
          "team: everyone on the team has a page and the portrait")
    for m in mates:
        text = read("people/%s/index.html" % m["slug"])
        check(m["name"] in text and html.escape(m["role"]) in text and "https://www.mersivity.com/team.htm" in text and 'src="swim.jpg"' in text,
              "people/%s: a teammate's page has the name, the role, the portrait and the way to the team page" % m["slug"])
        check("<script" not in text.lower() and 'class="agreed"' not in text and "passages.json" not in text and "no recordings under this name" in text,
              "people/%s: a teammate's page brings no script, claims no agreement and no model, and says nothing was recorded" % m["slug"])
        check(sorted(os.listdir(os.path.join(ROOT, "people", m["slug"]))) == ["index.html", "swim.jpg", "swim_640.jpg"],
              "people/%s: the folder holds the page and the portrait and nothing else" % m["slug"])
    home_, list_ = read("index.html"), read("people/index.html")
    check(all('href="people/%s/"' % m["slug"] in home_ and 'href="%s/"' % m["slug"] in list_ for m in team),
          "team: the front page and the People page lead to every teammate")

    # search engines: the front page names the site the ways it is written, and every page says where it stands
    m_ld = re.search(r'<script type="application/ld\+json">(.*?)</script>', home_, re.S)
    ld = json.loads(m_ld.group(1)) if m_ld else {}
    check(ld.get("name") == "6ense" and {"Sixth Sense", "6th Sense", "SixthSense", "6thSense", "6ense.com"} <= set(ld.get("alternateName", [])) and ld.get("url") == "https://6ense.com/",
          "search: the front page gives the site's name and the ways it is written", ld.get("alternateName"))
    check("6sense" not in home_.lower().replace("6sense.com", ""), "search: the front page does not take 6sense, another company's name")
    check(re.search(r"<title>6ense\b", home_) and '<link rel="canonical" href="https://6ense.com/"' in home_ and 'property="og:title"' in home_,
          "search: the front page's title begins with 6ense, and it has its address and what a shared link shows")
    check("also written 6th Sense" in home_, "search: the other ways of writing 6ense are words a visitor can read, not hidden ones")
    check("https://6ense.com/people/jett-lu/" in read("sitemap.xml") and "Sitemap: https://6ense.com/sitemap.xml" in read("robots.txt"),
          "search: the sitemap lists the pages and robots.txt names it")
    claimed = [i for p in pidx for i in p["share_ids"]]
    check(len(claimed) == len(set(claimed)), "people: no share is listed under two people")
    logged = json.loads(read("data/shares.json")).get("shares", [])
    theirs = {s.get("name") for s in logged if s.get("id") in set(claimed)}
    others = {s.get("name") for s in logged if s.get("name") and s.get("id") not in set(claimed)} - theirs
    for p in pidx:
        text = read("people/%s/index.html" % p["slug"])
        on_page = set(re.findall(r'<tr data-id="(\d+-[0-9a-f]+)"', text))
        check(on_page == set(p["share_ids"]), "people/%s: the shares on the page are the ones the list gives that person" % p["slug"], (len(on_page), len(p["share_ids"])))
        check('class="agreed"' in text and p["name"] in text, "people/%s: the page says what the person agreed to" % p["slug"])
        tags = re.findall(r"<script\b[^>]*>", text)
        check(tags == ['<script src="../../people.js">'], "people/%s: one script, on top of a page written without it" % p["slug"], tags)
        check('href="people/%s/"' % p["slug"] in home, "home: links to the page of %s" % p["name"])
        gone = [n for n in re.findall(r'src="(previews/[^"]+)"', text) if not os.path.exists(os.path.join(ROOT, "people", p["slug"], n))]
        check(not gone, "people/%s: every picture the page shows is in the repository" % p["slug"], gone[:3])
        leaks = [n for n in others if re.search(r"\b%s\b" % re.escape(n), text)]
        check(not leaks, "people/%s: a name somebody else typed is not on the page" % p["slug"], leaks)
        check("bpm" not in text or "not steady" in text or "steady" in text, "people/%s: a pulse is printed with its rule beside it" % p["slug"])

    # a person's chat opens with a kept reply (quotes.js: article.answer.first). While that is all the chat holds it
    # is shown whole, with nothing to scroll; the box is capped, and scrolls, only once the visitor has written
    check(".quote-box .answers:has(> .answer.first:only-child) { max-height: none; overflow-y: visible; }" in read("style.css")
          and 'el("article", "answer first")' in read("quotes.js"),
          "people: a chat that holds only its kept opening is shown whole, with nothing to scroll")
    # projects (the site's portfolio): cards copied from the Publications page of mersivity.com, kept to one person's
    # papers, and for each card the project's own page, copied from that site too. Plain HTML with no script; every
    # picture is in the repository; every card's paper names the person; a card opens a page of this site, never
    # another site; and the pages are the ones the lists give
    pj = json.loads(read("projects/cards.json"))
    cards = [c for g in pj["groups"] for c in g["cards"]]
    own = json.loads(read("projects/own.json"))
    hidden = own.get("not_shown", [])                  # cards own.json keeps off the page; a project's own page stays
    shown = [c for c in cards if c["slug"] not in hidden]
    ptext = read("projects/index.html")
    gone = [c["slug"] for c in cards if not os.path.exists(os.path.join(ROOT, "projects", "img", c["slug"] + ".jpg"))]
    check(len(cards) >= 10 and not gone and "<script" not in ptext.lower(),
          "projects: a page with no script, and every card's picture is in the repository (%d cards)" % len(cards), gone[:3])
    check(all(pj["author"].split()[-1] in c["people"] for c in cards), "projects: every card's paper names %s among its authors" % pj["author"])
    opened = re.findall(r'<a class="project-card" id="p-([a-z0-9-]+)" data-type="[a-z ]+" href="([^"]+)"', ptext)
    check(sorted(opened) == sorted((c["slug"], c["slug"] + "/") for c in shown) and all(html.escape(c["title"]) in ptext for c in shown),
          "projects: every card opens the project's own page on this site, not another site (%d)" % len(opened),
          [o for o in opened if o[1] != o[0] + "/"][:3])
    check(not [s for s in hidden if 'id="p-%s"' % s in ptext] and len(shown) >= 10,
          "projects: a card own.json keeps off the page is not on it (%d kept off)" % len(hidden), [s for s in hidden if 'id="p-%s"' % s in ptext])
    copied = json.loads(read("projects/pages.json"))["pages"]
    wrong = []
    for c in cards:
        rel = "projects/%s/index.html" % c["slug"]
        if not os.path.exists(os.path.join(ROOT, *rel.split("/"))):
            wrong.append(rel + ": not there")
            continue
        one = read(rel)
        if "<script" in one.lower() or "<iframe" in one.lower():
            wrong.append(rel + ": a script or a frame")
        if one.count('<p class="research-crumb"><a href="../%s">' % ("" if c["slug"] in hidden else "#p-" + c["slug"])) != 2:
            wrong.append(rel + ": no way back to its card (or to the page, if its card is kept off it), above and below")
        h1 = re.search(r"<h1>(.*?)</h1>", one, re.S)                      # the title as read: tags off, entities read, spaces single
        if not h1 or re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", h1.group(1)))).strip() != c["full_title"]:
            wrong.append(rel + ": the paper's title is not on it")
        srcs = re.findall(r'<img\b[^>]*\bsrc="([^"]+)"', one)
        wrong += ["%s: a picture from elsewhere or not in the repository (%s)" % (rel, s) for s in srcs
                  if "/" in s or not os.path.exists(os.path.join(ROOT, "projects", c["slug"], s))]
        if sorted(set(srcs)) != sorted(copied[c["slug"]]["pictures"]):
            wrong.append(rel + ": not the pictures pages.json names")
        wrong += ["%s: a link to another project that leaves the site though that project has a page here (%s)" % (rel, s)
                  for s in re.findall(r'href="https://www\.mersivity\.com/research/([a-z0-9-]+)\.htm"', one.split("<footer>")[0]) if s in copied]
    check(len(copied) == len(cards) and not wrong,
          "projects: each card's page is here with its pictures, no script, the paper's title, and the way back to its card (%d pages)" % len(copied), wrong[:4])
    done = subprocess.run([sys.executable, "-I", "-X", "utf8", os.path.join(ROOT, "projects", "build_projects.py"), "--check"], capture_output=True, text=True)
    check(done.returncode == 0, "projects: the pages are the ones cards.json, pages.json and own.json give (else run projects/build_projects.py)",
          (done.stdout or done.stderr).strip()[-300:])
    check('href="projects/"' in read("index.html").split("</nav>")[0] and ">Portfolio</a>" in read("index.html").split("</nav>")[0],
          "home: the menu's Portfolio opens the projects")
    # narrowing to one type of project: the types and each card's types are own.json's, and the row of plain radio
    # buttons that does it (no script) has one for every type and one for all
    kinds = [k["id"] for k in own["types"]]
    every = [c["slug"] for c in cards] + [m["slug"] for m in own["projects"]]
    untyped = [s for s in every if not own["type_of"].get(s, "").split() or [k for k in own["type_of"][s].split() if k not in kinds]]
    check(len(kinds) >= 3 and not untyped and sorted(own["type_of"]) == sorted(every), "projects: every card has one or more of the types of project own.json names (%d types)" % len(kinds), untyped[:4])
    check(re.findall(r'<input class="pf" type="radio" name="type" id="t-([a-z]+)"( checked)?>', ptext) == [("all", " checked")] + [(k, "") for k in kinds]
          and all('<label for="t-%s">' % k in ptext for k in ["all"] + kinds)
          and all('data-type="%s"' % own["type_of"][s] in ptext for s in every if s not in hidden),
          "projects: a plain radio button for every type and one for all, each with its label, and every card carries its types")
    # what the site adds itself (projects/own.json): a paragraph whose links land on cards of the page, the
    # conversations (a picture and words each), and projects with no page yet, drawn as cards that open nothing
    talks = own["conversations"]["items"]
    mine = [m for m in own["projects"] if m["slug"] not in hidden]
    lost = [x for x in [t["img"] for t in talks] + [m["slug"] + ".jpg" for m in own["projects"]] if not os.path.exists(os.path.join(ROOT, "projects", "img", x))]
    ucl = [t for t in talks if t["who"] == "UCL"]
    check(len(ucl) == 1 and ucl[0]["said"] == "On a call with Suhan and Kio of UCL.",
          "projects: the UCL picture says only that the call took place, and nothing of what was said on it", [t["said"] for t in ucl])
    check(len(talks) >= 3 and not lost and all('%s="img/%s"' % ("poster" if t.get("video") else "src", t["img"]) in ptext and html.escape(t["who"]) in ptext and t["alt"] and t["said"] for t in talks),
          "projects: every conversation has its picture in the repository, a name, words, and a description of the picture (%d)" % len(talks), lost[:3])
    # a conversation that plays: a plain <video> with the browser's own controls, whose file is in the repository and
    # under the size GitHub takes; nothing of it is fetched until it is played, it never starts by itself, and it is
    # the only kind of <video> on the page
    plays = [t for t in talks if t.get("video")]
    wrong = []
    for t in plays:
        v = t["video"]
        f = os.path.join(ROOT, "projects", v["file"])
        tag = '<video controls playsinline preload="none" poster="img/%s" width="%d" height="%d" aria-label="%s"><source src="%s" type="video/mp4">' % (
            t["img"], v["width"], v["height"], html.escape(v["label"]), v["file"])
        if not os.path.exists(f) or not 1e6 < os.path.getsize(f) < 95e6:
            wrong.append(v["file"] + ": not there, or not between 1 and 95 MB")
        else:
            head = open(f, "rb").read(1 << 20)                      # its index is at the front, so that it plays as it arrives
            at = head.find(b"mvhd")
            if head[4:8] != b"ftyp" or at < 0:
                wrong.append(v["file"] + ": not an MP4 with its index at the front")
            else:
                wide = head[at + 4] == 1                           # version 1 keeps its times in 64 bits
                scale = int.from_bytes(head[at + (24 if wide else 16):at + (28 if wide else 20)], "big")
                ticks = int.from_bytes(head[at + (28 if wide else 20):at + (36 if wide else 24)], "big")
                if not scale or abs(ticks / scale / 60 - v["minutes"]) > 1:
                    wrong.append("%s: %.1f minutes long, and own.json says %d" % (v["file"], ticks / scale / 60 if scale else 0, v["minutes"]))
        if tag not in ptext:
            wrong.append(t["who"] + ": the player is not on the page as the builder writes it")
    check(not wrong and ptext.count("<video") == len(plays) and "autoplay" not in ptext and not re.search(r'<(?:video|source)[^>]+(?:src|poster)="(?:[a-z]+:)?//', ptext),
          "projects: a conversation that plays is a plain player over its picture, its file here, fetched only when played (%d)" % len(plays), wrong)
    check(all('<div class="project-card own" id="p-%s" data-type=' % m["slug"] in ptext and not m["link"] for m in mine) and ptext.count('class="project-card own"') == len(mine),
          "projects: a project with no page yet is a card that opens nothing (%d)" % len(mine))
    aims = re.findall(r'<p class="tag thread">.*?</p>', ptext, re.S)
    hrefs = [h for a in aims for h in re.findall(r'href="#(p-[a-z0-9-]+)"', a)]
    words = len(re.sub(r"<[^>]+>", " ", ptext.split('<header class="top">')[1].split("</header>")[0]).split())
    check(len(aims) == len(own["thread"]) >= 1 and all('id="%s"' % h in ptext for h in hrefs) and words <= 80,
          "projects: the words at the top are few (%d, no more than 80), the thread among them, and a link in it lands on a card of the page (%d links)" % (words, len(hrefs)),
          [h for h in hrefs if 'id="%s"' % h not in ptext])
    # portfolio/: the projects page is the portfolio. The address of the earlier page (it is in links given out)
    # passes the visitor on to the cards, with a plain link beside the instruction to the browser, and no script
    ftext = read("portfolio/index.html")
    check('<meta http-equiv="refresh" content="0; url=../projects/">' in ftext and '<a href="../projects/">' in ftext and "<script" not in ftext.lower()
          and sorted(os.listdir(os.path.join(ROOT, "portfolio"))) == ["index.html"],
          "portfolio/: the old address passes the visitor on to the projects, by a plain link too, and holds nothing else")


# ------------------------------------------------------------------ the pages in a browser, layers taken away
ROWS = "() => document.querySelectorAll('#rows tr.row').length"
SIDEWAYS = "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
VISIBLE_TEXT = """() => { const out = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const e = n.parentElement; if (!n.textContent.trim() || !e || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(e.tagName)) continue;
    const r = e.getClientRects(); if (r.length && getComputedStyle(e).visibility !== 'hidden') out.push(n.textContent.trim()); }
  return out.join(' \\n '); }"""


def browser_checks(url, serve):
    from playwright.sync_api import sync_playwright
    projects = [p["name"] for p in json.loads(read("projects.json"))["projects"]]
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"])

        def page(js=True, width=1280, height=900, block=()):
            ctx = b.new_context(viewport={"width": width, "height": height}, java_script_enabled=js)
            pg = ctx.new_page()
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)[:160]))
            if block:
                pg.route("**/*", lambda route: route.abort() if any(k in route.request.url for k in block) else route.continue_())
            return pg, errors

        print("1. scripts off: the plain pages stand alone")
        pg, _ = page(js=False)
        pg.goto(url, wait_until="load")
        text = pg.inner_text("body")
        check("Cyborg Collective" in text and "A window the person opens" in text, "home, scripts off: says what the page is")
        check("How this page is honest" in text and "no claim" in text, "home, scripts off: the honesty list is there")
        note = pg.locator(".noscript-note")
        check(note.count() == 1 and note.is_visible() and note.locator('a[href="record.html"]').count() == 1, "home, scripts off: a note points to the record as a plain page")
        stale = [w for w in ("connecting…", "loading…", "loading the band", "Nobody is sharing a headband right now") if pg.get_by_text(w, exact=False).first.is_visible()] if True else []
        check(not stale, "home, scripts off: nothing claims to be loading, connecting or empty", stale)
        check(pg.locator("table.sessions:visible").count() == 0 and pg.locator("#listen:visible").count() == 0, "home, scripts off: no empty tables, no dead button")
        check(pg.locator('a[href^="space/"], a[href="#people"], a[href="#record"], a[href="#live"]').count() == 0 and not os.path.exists(os.path.join(ROOT, "space", "runs")),
              "home: the rooms are gone (no link, no files), and no link only moves down the page: the menu's entries each open a page of their own")
        r = pg.context.request.get(url + "space/")
        check(r.status == 200 and 'url=../scans/' in r.text() and "<script" not in r.text(), "the rooms' old address passes the visitor on to the scans, with no script", r.status)
        check(pg.locator('nav a[href="scans/"]').count() == 1, "home: the menu links to the scans")
        # the proceedings are a plain link to where they are published. Nothing of Zenodo is loaded into the page:
        # Zenodo does not let its pages be shown inside another site, and a frame that shows nothing would only
        # add to its count of views without anybody having seen it.
        check(pg.locator('#proceedings a[href="https://doi.org/10.5281/zenodo.25823937"]').count() == 1 and pg.locator("#proceedings").is_visible()
              and pg.locator('iframe[src*="zenodo"], img[src*="zenodo"], script[src*="zenodo"], link[href*="zenodo"]').count() == 0,
              "home, scripts off: the proceedings are there as a link to their DOI, and nothing of Zenodo is loaded into the page")
        check(pg.locator("#camera, #scans, #trust, #receipt, #tiers, #anticipation").count() == 0
              and pg.locator('a[href="#trust"], a[href="#scans"], a[href="#camera"]').count() == 0,
              "home, scripts off: the camera, scans and Trust sections are off the page, and nothing points at them")
        heads = [h.strip() for h in pg.locator("main h2").all_inner_texts()]
        check(heads == ["Live now", "Proceedings", "People", "The record"], "home, scripts off: its sections are Live now, Proceedings, People and The record", heads)
        for f, kind in (("trust/reality_gates_preprint_2026.pdf", "application/pdf"), ("trust/danger_curve.svg", "image/svg+xml")):
            r = pg.context.request.get(url + f)
            check(r.status == 200 and kind in r.headers.get("content-type", ""), "trust: %s answers as %s" % (f, kind), (r.status, r.headers.get("content-type")))
        pg.goto(url + "trust/anticipation/", wait_until="load")
        body = pg.inner_text("body")
        check("How far ahead can a headband be read?" in body and "What this does not show" in body and pg.locator("table.numbers").count() >= 5,
              "anticipation page, scripts off: the reading, the tables and the limits are there")
        for f, kind in (("trust/anticipation/skill_by_horizon.svg", "image/svg+xml"), ("trust/anticipation/skill_by_horizon.pdf", "application/pdf"),
                        ("trust/anticipation/code.zip", "zip"), ("trust/anticipation/PREDICTIONS.md", "text/")):
            r = pg.context.request.get(url + f)
            check(r.status == 200 and kind in r.headers.get("content-type", ""), "anticipation: %s answers as %s" % (f, kind), (r.status, r.headers.get("content-type")))
        check(all(pg.locator('a[href="%s"]' % h).count() >= 1 for h in ("PREDICTIONS.md", "FORECAST.md", "PROPOSALS.md", "PROPOSALS_BLIND.md", "code.zip")),
              "anticipation page: the pre-registration, every cell, both ledgers and the code are offered as files")
        check("ChanBefore" not in body and "SARAH" not in body and "tagged SM" not in body, "anticipation page: no other wearer is named")
        check(pg.locator('a[href*="#trust"]').count() == 0, "anticipation page: nothing on it points at the Trust section, which is off the home page")
        pg.goto(url, wait_until="load")
        pg.goto(url + "scans/", wait_until="load")
        listed = json.loads(read("scans/scans.json"))["scans"]
        check(pg.locator("article.scan").count() == len(listed) and pg.locator("article.scan img").count() >= len(listed)
              and all(pg.locator('article#%s a[href="view.html?scan=%s"]' % (s["id"], s["id"])).count() >= 1 for s in listed),
              "scans, scripts off: every scan is listed with its picture, its numbers and its link (%d)" % len(listed))
        for s in listed:
            r = pg.context.request.get(url + "scans/runs/%s/picture.jpg" % s["id"])
            check(r.status == 200 and "image/jpeg" in r.headers.get("content-type", ""), "scans: the picture of %s answers" % s["id"], r.status)
        pg.goto(url + "scans/view.html?scan=%s" % (listed[0]["id"] if listed else "none"), wait_until="load")
        check(pg.locator("#plain").is_visible() and pg.locator('#plain a[href="./"]').count() == 1, "a scan's 3-D view, scripts off: it says so and points to the list")
        pg.goto(url + "scans/live.html", wait_until="load")
        check(pg.locator("#plain").is_visible() and pg.locator('#plain a[href="./"]').count() == 1 and not pg.locator("#panel").is_visible(),
              "the live page, scripts off: it says so and points to the list")
        pg.goto(url + "scans/how.html", wait_until="load")
        check("The chain" in pg.inner_text("body") and pg.locator('a[href="tools/quest_scan.py"]').count() == 1 and pg.context.request.get(url + "scans/tools/quest_scan.py").status == 200,
              "how a scan is made, scripts off: the chain is told and the tools are there to take")
        pg.goto(url, wait_until="load")
        pg.goto(url + "record.html", wait_until="load")
        n = pg.locator("table.sessions tbody tr").count()
        check(n == len(json.loads(read("data/index.json"))["sessions"]), "record.html, scripts off: every session is on the page (%d rows)" % n)
        check(any(name in pg.inner_text("body") for name in projects), "record.html: sessions carry their project names")
        pg.goto(url, wait_until="load")
        check(pg.locator('nav a[href="face/"]').count() == 1, "home, scripts off: the menu opens the camera page")
        pg.goto(url + "face/", wait_until="load")
        check(pg.locator("#plain").is_visible() and pg.locator("#start").is_hidden() and pg.locator("table.face-how tbody tr").count() == 10 and "does not score lying" in pg.inner_text("#not"),
              "the camera page, scripts off: it says the camera part is left out, shows no dead button, and still tells how each number is made and what it does not do")
        pg.goto(url, wait_until="load")
        pg.goto(url + "head/", wait_until="load")
        check(pg.locator("#plain").is_visible() and pg.locator("#plain img[src='still.png']").count() == 1 and "CT scan" in pg.inner_text("#plain"),
              "the head, scripts off: its still picture and its words stand in")
        check(pg.context.request.get(url + "head/still.png").status == 200, "the head: the still picture answers")
        pg.goto(url, wait_until="load")
        check(pg.locator('.head-link a[href="head/"] img').count() == 1 and pg.locator(".head-link").is_visible(), "home, scripts off: the picture of the head is there and links to it")
        check(pg.locator('.head-link a[href*="fletcher"]').count() == 1 and "Mann" not in pg.inner_text(".head-link"), "home: the head is offered as a head, with Rich Fletcher named as the inspiration")
        check(pg.locator(".head-slider:visible").count() == 0 and pg.locator(".head-link img:visible").count() == 1, "home, scripts off: no slider that could not move anything; the still picture stands")
        names = pg.evaluate("""() => { const pic = document.querySelector('.head-pic').getBoundingClientRect();
          return [...document.querySelectorAll('.head-site')].filter((n) => n.getClientRects().length).map((n) => { const r = n.getBoundingClientRect();
            return { name: n.textContent, inside: r.left >= pic.left - 1 && r.right <= pic.right + 1 && r.top >= pic.top - 1 && r.bottom <= pic.bottom + 1 }; }); }""")
        check(sorted(n["name"] for n in names) == ["AF7", "AF8", "TP9"] and all(n["inside"] for n in names),
              "home, scripts off: the electrodes the picture shows carry their names, inside the picture", names)
        pg.context.close()

        print("2. the relay gone: the record and the band carry on")
        pg, errors = page(block=(RELAY,))
        pg.goto(url + "?relay=wss://127.0.0.1:9/live", wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#rows tr.row').length > 300", timeout=60000)
        cells = pg.evaluate("() => [...document.querySelectorAll('#rows tr.row td:nth-child(2)')].map(td => td.textContent.trim())")
        named = {c for c in cells if c in projects}
        check(len(cells) > 300, "relay gone: the record's table is filled (%d rows)" % len(cells))
        check(len(named) >= 3, "relay gone: sessions are tagged with their projects (%d of the projects appear)" % len(named), sorted(named))
        pg.wait_for_function("() => window.__band || /could not load/.test(document.getElementById('listen-status').textContent)", timeout=60000)
        check(pg.evaluate("() => !!window.__band"), "relay gone: the band still loads (it plays from the record)", pg.inner_text("#listen-status"))
        check(pg.inner_text("#link").strip() != "live", "relay gone: the page does not claim to be live (%s)" % pg.inner_text("#link").strip()[:40])
        check(not errors, "relay gone: no script error", errors[:2])
        pg.context.close()

        print("3. the band gone: the page says so and the record carries on")
        pg, errors = page(block=("/music/",))
        pg.goto(url, wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#rows tr.row').length > 300", timeout=60000)
        pg.wait_for_function("() => /could not load/.test(document.getElementById('listen-status').textContent)", timeout=30000)
        check(True, "band gone: the record's table is filled and the menu says the band could not load")
        check(not errors, "band gone: no script error", errors[:2])
        pg.context.close()

        print("4. the extras gone: the record carries on")
        pg, errors = page(block=("splat-view.js", "video-rtc.js"))
        pg.goto(url, wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#rows tr.row').length > 300", timeout=60000)
        check(not errors, "splat and camera viewers gone: the record's table is filled, no script error", errors[:2])
        pg.context.close()

        print("5. the catalogue gone: the page says so and points to nothing broken")
        pg, errors = page(block=("data/index.json",))
        pg.goto(url, wait_until="load")
        pg.wait_for_function("() => /not loaded/.test(document.getElementById('rows').textContent)", timeout=30000)
        check("A window the person opens" in pg.inner_text("body") and not errors, "catalogue gone: the words are there, the table says it is not loaded, no script error", errors[:2])
        pg.context.close()

        print("6. the head on the home page: it turns, it opens, and the pictures stand in where it cannot be drawn")
        turning = "() => document.querySelector('.head-link').classList.contains('turning')"
        where = "() => { const h = document.querySelector('.head-live').contentWindow.__head; return Object.assign(h.where(), { drawn: h.drawn }); }"
        pg, errors = page()
        pg.goto(url, wait_until="load")
        pg.wait_for_function(turning, timeout=60000)
        pg.wait_for_timeout(600)
        lay = pg.evaluate("""() => { const f = document.querySelector('.head-live').getBoundingClientRect(), box = document.querySelector('.head-link'), i = box.querySelector('img').getBoundingClientRect();
          return { same: Math.abs(f.left - i.left) < 1 && Math.abs(f.top - i.top) < 1 && Math.abs(f.width - i.width) < 1 && Math.abs(f.height - i.height) < 1,
            still: getComputedStyle(box.querySelector('img')).visibility, ink: document.querySelector('.head-live').contentWindow.__head.coverage() }; }""")
        check(lay["same"] and lay["still"] == "hidden" and lay["ink"]["covered"] > 0.3, "the head itself stands exactly where its picture stood (drawn over %.0f %% of the frame)" % (100 * lay["ink"]["covered"]), lay)
        named = pg.evaluate("""() => { const f = document.querySelector('.head-live'), at = f.getBoundingClientRect();
          const mine = [...document.querySelectorAll('.head-site')].map((n) => { const r = n.getBoundingClientRect(); return { name: n.textContent, x: r.left + r.width / 2, y: r.top, seen: getComputedStyle(n).visibility !== 'hidden' }; });
          const its = [...f.contentDocument.querySelectorAll('.site')].filter((n) => n.getClientRects().length).map((n) => { const r = n.getBoundingClientRect(); return { name: n.textContent, x: at.left + r.left + r.width / 2, y: at.top + r.top }; });
          return { mine, its }; }""")
        apart = [abs(a["x"] - b["x"]) + abs(a["y"] - b["y"]) for a in named["mine"] for b in named["its"] if a["name"] == b["name"]]
        check(sorted(n["name"] for n in named["its"]) == ["AF7", "AF8", "TP9"] and not any(n["seen"] for n in named["mine"]),
              "the head in its frame names its electrodes itself (AF7, AF8, TP9; TP10 is round the back), and the picture's names make way", named)
        check(len(apart) == 3 and max(apart) < 3, "and each name stands where the picture's name stood (within %.1f px)" % max(apart or [99]), apart)
        w0 = pg.evaluate(where)
        box = pg.locator(".head-live").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 80, cy + 20, steps=8); pg.mouse.up()
        pg.wait_for_timeout(1200)
        w1 = pg.evaluate(where)
        check(abs(w1["azimuth"] - w0["azimuth"]) > 0.5 and abs(w1["polar"] - w0["polar"]) > 0.05 and pg.url.rstrip("/") == url.rstrip("/"),
              "dragging it turns it, and the page stays where it is", (w0, w1, pg.url))
        pg.locator("#head-cut").fill("15")
        pg.wait_for_timeout(400)
        w2 = pg.evaluate(where)
        check(w2["cut"] < w1["cut"] - 30 and abs(w2["azimuth"] - w1["azimuth"]) < 0.2, "the slider opens it further, turned as it is (cut %.0f mm -> %.0f mm)" % (w1["cut"], w2["cut"]), (w1, w2))
        pg.locator("#head-cut").fill("7.5")
        pg.wait_for_timeout(300)
        check(abs(pg.evaluate(where)["cut"] - (w0["cut"] + (w2["cut"] - w0["cut"]) * (7.5 - 6) / (15 - 6))) < 1.5, "and stops anywhere between the sheet's pictures")
        y0 = pg.evaluate("() => scrollY")
        pg.mouse.move(cx, cy); pg.mouse.wheel(0, 400)
        pg.wait_for_timeout(500)
        w3 = pg.evaluate(where)
        check(pg.evaluate("() => scrollY") - y0 >= 300 and abs(w3["distance"] - w2["distance"]) < 0.01, "a mouse wheel over the head scrolls the page; the head does not swallow it to zoom")
        pg.evaluate("() => scrollTo(0, 0)")
        pg.wait_for_timeout(3500)                                           # the turn it was given dies away
        d0 = pg.evaluate(where)["drawn"]
        for _ in range(12):                                                 # sooner on a computer that draws fast, later on one that does not
            pg.wait_for_timeout(1500)
            d1 = pg.evaluate(where)["drawn"]
            if d1 == d0:
                break
            d0 = d1
        pg.wait_for_timeout(1500)
        check(pg.evaluate(where)["drawn"] == d0, "left alone it is not drawn again: it costs nothing while nothing moves")
        check(not errors, "the turning head: no script error", errors[:2])
        pg.mouse.click(cx, cy)
        pg.wait_for_url("**/head/", timeout=15000)
        check(pg.url.endswith("/head/"), "a click on it that does not drag still opens the head's own page, as the picture did")
        pg.context.close()

        ctx = b.new_context(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True, device_scale_factor=2)
        pg = ctx.new_page()
        pg.goto(url, wait_until="load")
        pg.wait_for_function(turning, timeout=60000)
        pg.wait_for_timeout(600)
        cdp = ctx.new_cdp_session(pg)

        def finger(dx, dy):
            box = pg.locator(".head-live").bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y, "id": 1}]})
            for k in range(1, 13):
                cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x + dx * k / 12, "y": y + dy * k / 12, "id": 1}]})
                pg.wait_for_timeout(16)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            pg.wait_for_timeout(900)

        w0, y0 = pg.evaluate(where), pg.evaluate("() => scrollY")
        finger(0, -200)
        w1, y1 = pg.evaluate(where), pg.evaluate("() => scrollY")
        check(y1 - y0 > 100 and abs(w1["polar"] - w0["polar"]) < 0.01 and abs(w1["azimuth"] - w0["azimuth"]) < 0.05,
              "a phone: a finger moving up over the head scrolls the page (%d px) and does not tip the head" % (y1 - y0), (w0, w1))
        finger(150, 0)
        w2, y2 = pg.evaluate(where), pg.evaluate("() => scrollY")
        check(abs(w2["azimuth"] - w1["azimuth"]) > 0.5 and y2 == y1, "a phone: a finger moving sideways on the head turns it, and the page stays put", (w1, w2, y1, y2))
        ctx.close()

        pg, errors = page(block=("vendor/three/",))                         # the 3-D library does not arrive: the frame says so and goes
        pg.goto(url, wait_until="load")
        pg.wait_for_function("() => document.querySelector('.head-link').classList.contains('sliding')", timeout=30000)
        check(not pg.evaluate(turning) and pg.locator(".head-live").count() == 0 and pg.locator(".head-frames").is_visible(),
              "where the head cannot be drawn, its frame is taken away and the sheet of pictures takes over")
        pg.context.close()

        pg, errors = page(block=("head/?embed",))                           # no head at all: the sheet, as before the head could turn
        pg.goto(url, wait_until="load")
        pg.locator("#head-cut").focus()                                     # touching the slider asks for the sheet at once
        pg.wait_for_function("() => document.querySelector('.head-link').classList.contains('sliding')", timeout=30000)
        at = lambda: pg.evaluate("() => document.querySelector('.head-frames').style.backgroundPosition")   # noqa: E731
        seen = []
        for value in ("0", "6", "13", "20"):
            pg.locator("#head-cut").fill(value)
            seen.append(at())
        check(len(set(seen)) == 4 and seen[0] == "0% 0%" and seen[3] == "100% 100%", "the slider steps through the pictures, closed first and fully open last", seen)
        shown = {}
        for value in ("6", "13", "20"):
            pg.locator("#head-cut").fill(value)
            shown[value] = sorted(pg.evaluate("() => [...document.querySelectorAll('.head-site')].filter((n) => n.getClientRects().length).map((n) => n.textContent)"))
        check(shown == {"6": ["AF7", "AF8", "TP9"], "13": ["TP9"], "20": []}, "a name goes when the cut takes its electrode's dot away: forehead first, then the ear", shown)
        check(pg.evaluate("() => getComputedStyle(document.querySelector('.head-link img')).visibility") == "hidden" and pg.locator(".head-frames").is_visible(),
              "while it slides, the sheet's picture stands where the still was")
        check(not errors, "the slider: no script error", errors[:2])
        pg.context.close()
        pg, errors = page(block=("head/open.webp", "head/?embed"))
        pg.goto(url, wait_until="load")
        pg.locator("#head-cut").fill("15")
        pg.wait_for_timeout(1200)
        check(pg.locator(".head-link img").is_visible() and not pg.evaluate("() => document.querySelector('.head-link').classList.contains('sliding')")
              and not pg.evaluate(turning) and not errors, "the head and the sheet both gone: the still picture stands, and nothing breaks", errors[:2])
        pg.context.close()
        pg, errors = page(block=("head/open.webp",))
        pg.goto(url, wait_until="load")
        pg.wait_for_function(turning, timeout=60000)
        pg.locator("#head-cut").fill("15")
        pg.wait_for_timeout(500)
        check(pg.evaluate(where)["cut"] < 90 and not errors, "the sheet gone but the head here: the slider opens the head itself", errors[:2])
        pg.context.close()

        print("7. a phone: nothing slides sideways")
        for path in ("", "record.html", "head/", "face/", "scans/", "scans/how.html", "scans/live.html?relay=off", "trust/anticipation/", "people/", "projects/", "projects/sixense/", "projects/eye-as-a-camera/") + tuple("people/%s/" % q["slug"] for q in json.loads(read("people/index.json"))["people"] + json.loads(read("people/index.json")).get("team", [])[2:4]):
            pg, _ = page(width=390, height=844)
            pg.goto(url + path, wait_until="load")
            if path == "":
                pg.wait_for_function("() => document.querySelectorAll('#rows tr.row').length > 300", timeout=60000)
            pg.wait_for_timeout(1500)
            over = pg.evaluate(SIDEWAYS)
            check(over <= 0, "phone, %s: the page is as wide as the screen" % (path or "home"), "%d px too wide" % over)
            pg.context.close()

        print("8. people: each page stands with scripts off; with them on the head turns and names link")
        pidx = json.loads(read("people/index.json"))["people"]
        for person in pidx:
            path = "people/%s/" % person["slug"]
            pg, _ = page(js=False)
            pg.goto(url + path, wait_until="load")
            check(pg.inner_text("h1").strip() == person["name"] and pg.locator(".agreed").is_visible(), "%s, scripts off: the name and what was agreed" % path)
            # a person with recordings under the name has the signature and the comparison; a person with none (a
            # photograph and papers only) has a page that says so and prints no numbers at all
            if person["share_ids"] or pg.locator('[data-k="hours"]').count():
                check(pg.locator("table.compare tbody tr").count() >= 10 and pg.locator(".signature svg").count() == 4, "%s, scripts off: the signature and the comparison are on the page" % path)
            else:
                check("No headband recordings are kept under this name" in pg.inner_text("#person") and pg.locator(".tile, table.compare, .signature, table.person-shares").count() == 0,
                      "%s, scripts off: no recordings under the name, said in words, and no numbers printed" % path)
            check(pg.locator("table.person-shares tbody tr").count() == len(person["share_ids"]), "%s, scripts off: every share the list gives is a row" % path)
            check(pg.locator(".head-slider:visible").count() == 0, "%s, scripts off: no slider that would do nothing" % path)
            check("measured" in pg.inner_text("#person h2") and "generated" in pg.inner_text("#model h2"), "%s: measured and generated are labelled apart" % path)
            pg.context.close()
        pg, errors = page()
        pg.goto(url + "people/", wait_until="load")
        check(pg.locator("a.door.person").count() == len(pidx) and not errors, "people/: a door for each person", errors[:2])
        pg.context.close()
        for person in [q for q in pidx if "data-live=" in read("people/%s/index.html" % q["slug"])][:1]:
            pg, errors = page()
            pg.goto(url + "people/%s/" % person["slug"], wait_until="load")
            try:
                pg.wait_for_selector(".person-head.turning", timeout=30000)
                turning = True
            except Exception:
                turning = False
            # a page can hold two heads (one from a scan, and a photograph in relief): each that has arrived shows its own slider
            arrived = pg.locator(".person-head.turning").count()
            check(turning and arrived >= 1 and pg.locator(".person-head.turning .head-slider:visible").count() == arrived and not errors,
                  "people/%s: the head arrives, turns, and its slider shows" % person["slug"], errors[:2])
            pg.context.close()
        # names in the share log: with the relay away the page reads the snapshot the people pages were written from
        pg, errors = page(block=(RELAY,))
        pg.goto(url, wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#share-rows tr').length > 0", timeout=60000)
        links = pg.evaluate("() => [...document.querySelectorAll('#share-rows td a')].map(a => a.getAttribute('href'))")
        logged = {s.get("id") for s in json.loads(read("data/shares.json")).get("shares", [])}
        want = sum(1 for q in pidx for i in q["share_ids"] if i in logged)
        check(set(links) <= {"people/%s/" % q["slug"] for q in pidx} and len(links) == want, "home: a name in the share log links to a person's page only for the shares the list gives them", (len(links), want))
        check(pg.locator("#people a.door.person").count() == len(pidx), "home: the People section names each of them")
        pg.context.close()

        print("9. projects: the cards stand with scripts off, five across on a wide screen and two on a phone")
        pj = json.loads(read("projects/cards.json"))
        own = json.loads(read("projects/own.json"))
        hidden = own.get("not_shown", [])                                   # cards kept off the page
        left = [[c for c in g["cards"] if c["slug"] not in hidden] for g in pj["groups"]]
        want = sum(len(g) for g in left)
        sections = len([g for g in left if g]) + 1                          # the groups with a card on the page, and the conversations before them
        look = """async () => { for (const i of document.images) i.loading = 'eager';
          await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
          const tops = [...document.querySelector('.project-grid').children].map(c => Math.round(c.getBoundingClientRect().top));
          return { cards: document.querySelectorAll('a.project-card').length, groups: document.querySelectorAll('main > section > h2').length,
            broken: [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')),
            across: tops.filter(t => t === tops[0]).length,
            away: [...document.querySelectorAll('a.project-card')].filter(a => a.href !== new URL(a.id.slice(2) + '/', location.href).href).length,
            shown: [...document.querySelectorAll('.project-card')].filter(c => c.getClientRects().length).length,
            corners: [...new Set([...document.querySelectorAll('.project-card, .talk')].map(c => getComputedStyle(c).borderTopLeftRadius))],
            untitled: [...document.querySelectorAll('.project-card')].filter(a => !a.querySelector('.card-title').textContent.trim() || !a.querySelector('.card-venue').textContent.trim() || !a.querySelector('img').alt).length,
            own: document.querySelectorAll('div.project-card.own').length,
            talks: [...document.querySelectorAll('.talks .talk')].map(f => { const m = f.querySelector('img, video'), i = m.getBoundingClientRect(), c = f.querySelector('figcaption').getBoundingClientRect();
              return { top: Math.round(f.getBoundingClientRect().top), beside: c.left >= i.right - 1, words: f.querySelector('figcaption').innerText.trim().length,
                plays: m.tagName === 'VIDEO', controls: m.tagName === 'VIDEO' && m.controls && m.preload === 'none' && !m.autoplay && m.paused, wide: Math.round(i.width), high: Math.round(i.height) }; }),
            sideways: document.documentElement.scrollWidth - innerWidth }; }"""
        pg, errors = page(js=False, width=1440)
        pg.goto(url + "projects/", wait_until="load")
        r = pg.evaluate(look)
        check(r["cards"] == want and r["groups"] == sections and pg.inner_text("h1").strip() == "Portfolio" and not errors,
              "projects/, scripts off: every card is on the page under its group's heading (%d cards, %d groups)" % (want, sections - 1), r)
        mine = [m for m in own["projects"] if m["slug"] not in hidden]
        check(r["own"] == len(mine) and "cyborg psychology" in pg.inner_text("header").lower(),
              "projects/: the thread is named at the top, and any project of the site's own stands among the cards (%d)" % r["own"], r["own"])
        top = pg.evaluate("""() => { const ps = [...document.querySelectorAll('header.top .tag')];
          return { wide: Math.max(...ps.map(p => Math.round(p.getBoundingClientRect().width / parseFloat(getComputedStyle(p).fontSize) / 0.6))),
                   size: Math.min(...ps.map(p => parseFloat(getComputedStyle(p).fontSize))), lines: ps.reduce((n, p) => n + Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)), 0) }; }""")
        check(top["wide"] <= 76 and top["size"] >= 16 and top["lines"] <= 8,
              "projects/, a wide screen: the words at the top are in lines of no more than 76 letters, no smaller than 16 px, eight lines at most", top)
        tk = r["talks"]
        check(len(tk) == len(own["conversations"]["items"]) and all(t["words"] > 30 and not t["beside"] for t in tk)
              and [t["top"] == tk[0]["top"] for t in tk] == [i < 3 for i in range(len(tk))] and len({t["top"] for t in tk}) == -(-len(tk) // 3),
              "projects/, a wide screen: the conversations stand three across, each picture over its words (%d)" % len(tk), tk)
        playing = [t for t in tk if t["plays"]]
        check(len(playing) == len([t for t in own["conversations"]["items"] if t.get("video")]) and all(t["controls"] and t["high"] == tk[-1]["high"] for t in playing),
              "projects/, scripts off: a conversation that plays shows the browser's own controls over its picture, as tall as the other pictures, and waits to be played (%d)" % len(playing), playing)
        aim = re.search(r"\]\(([a-z0-9-]+)\)", " ".join(own["thread"]))    # the thread may link to cards; if it does, the first one is tried
        if aim:
            pg.locator('header .tag.thread a[href="#p-%s"]' % aim.group(1)).click()
            seen = "() => { const r = document.getElementById('p-%s').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }" % aim.group(1)
            try:
                pg.wait_for_function(seen, timeout=8000)                    # the page scrolls there smoothly
            except Exception:
                pass
            check(pg.evaluate(seen) and pg.url.endswith("#p-" + aim.group(1)), "projects/: a link in the paragraph on the thread brings its card into view")
        check(not r["broken"] and not r["untitled"] and not r["away"], "projects/: every card has its picture, a title, a venue, and opens the project's page on this site", r)
        check(r["corners"] == ["0px"], "projects/: the cards and the conversations have square corners, as on mersivity.com", r["corners"])
        check(r["across"] == 5, "projects/, a wide screen: five cards across", r["across"])
        check(pg.locator('.crumbs a[href="../"]').count() == 1 and pg.locator('header a[href="../people/alexander-vicol/"]').count() == 1, "projects/: the page leads back to the home page and to its author's page")
        # narrowed to one type of project, still with scripts off: only that type's cards are left, and all come back
        kind = {s: v for s, v in own["type_of"].items() if s not in hidden}
        for k in (own["types"][0]["id"], own["types"][-1]["id"]):
            n = sum(1 for v in kind.values() if k in v.split())
            pg.locator('.project-filter label[for="t-%s"]' % k).click()
            f = pg.evaluate(look)
            check(f["shown"] == n and 0 < n < len(kind) and not pg.locator("#conversations").is_visible(),
                  "projects/, scripts off, narrowed to one type (%s): its %d cards are left and the rest are gone" % (k, n), f["shown"])
        pg.locator('.project-filter label[for="t-all"]').click()
        check(pg.evaluate(look)["shown"] == len(kind) and pg.locator("#conversations").is_visible(), "projects/: \"All\" brings every card back")
        # a card opens the project's page on this site, with its pictures, and the page leads back to its card
        pg.locator("#p-watermann").click()
        pg.wait_for_load_state("load")
        one = pg.evaluate("""async () => { for (const i of document.images) i.loading = 'eager';
          await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
          return { h1: document.querySelector('h1').innerText, pictures: document.images.length, broken: [...document.images].filter(i => !i.naturalWidth).length,
            sideways: document.documentElement.scrollWidth - innerWidth, back: document.querySelectorAll('.research-crumb a').length }; }""")
        check(pg.url == url + "projects/watermann/" and one["h1"].startswith("Watermann") and one["pictures"] >= 2 and not one["broken"] and one["sideways"] <= 0 and one["back"] == 2 and not errors,
              "projects/: a card opens the project's own page on this site, with its title and its pictures", (pg.url, one, errors[:2]))
        pg.locator(".research-crumb a").first.click()
        pg.wait_for_load_state("load")
        check(pg.url == url + "projects/#p-watermann", "projects/watermann/: the line at the top leads back to its card", pg.url)
        pg.goto(url + "portfolio/", wait_until="load")
        try:
            pg.wait_for_url(url + "projects/", timeout=15000)
        except Exception:
            pass
        check(pg.url == url + "projects/", "portfolio/: the old address lands on the projects", pg.url)
        pg.context.close()
        pg, _ = page(width=390, height=844)
        pg.goto(url + "projects/", wait_until="load")
        r = pg.evaluate(look)
        check(r["across"] == 2 and not r["broken"], "projects/, a phone: two cards across, every picture there", r)
        check(all(t["beside"] != t["plays"] for t in r["talks"]) and all(t["wide"] > 300 for t in r["talks"] if t["plays"]) and r["sideways"] <= 0,
              "projects/, a phone: each conversation is a small picture with its words beside it, one that plays is the full width over its words, nothing sideways", r["talks"])
        pg.context.close()
        pg, _ = page(js=False)
        pg.goto(url, wait_until="load")
        link = pg.locator('nav a[href="projects/"]')
        check(link.count() == 1 and link.is_visible() and link.inner_text().strip() == "Portfolio", "home, scripts off: the menu's Portfolio opens the projects")
        pg.context.close()
        b.close()


# ------------------------------------------------------------------ the menu at the top of every page
def site_menu():
    spec = importlib.util.spec_from_file_location("site_menu", os.path.join(ROOT, "site_menu.py"))
    sm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sm)
    return sm


def menu_file_checks():
    print("the menu, files")
    sm = site_menu()
    menu = sm.load()
    bad = sm.problems(menu)
    check(not bad, "every page carries the current menu, every page is listed in menu.json, and the menu points only at what is there", bad[:4])
    hrefs = [leaf["href"] for leaf in sm.leaves(menu)] + ([menu["by"]["href"]] if menu.get("by") else [])
    check(not any("//" in h or h.startswith("/") for h in hrefs), "the menu's links are all inside the site and relative", hrefs)
    check(not any("listen.html" in h for h in hrefs) and 'href: "music/listen.html?relay=1"' in read("music/player.js"),
          "the band's page (MarGoth Chains) is not in the menu: the front page leads to it, on a See more under the music style once it is picked")
    check("Dream Music" in [leaf["label"] for leaf in sm.leaves(menu)] and "<h1>Dream Music</h1>" in read("nights/index.html"),
          "the recorded nights are called Dream Music, in the menu and on their page")
    labels = [leaf["label"] for leaf in sm.leaves(menu)]
    check(labels[:3] == ["Overview", "Scans", "Portfolio"], "the scans stand right before the portfolio in the menu", labels)
    scans = read("scans/index.html")
    check(scans.index('class="card scan"') < scans.index('class="tiles"') < scans.index("chain-panel"),
          "the Scans page opens with the scans; its numbers and the chain come after them")
    plain = [p["path"] for p, _ in sm.pages(menu) if not p.get("fixed")]
    block = re.compile(r"<!-- site-menu:.*?<!-- /site-menu -->", re.S)
    with_script = [p for p in plain if "<script" in (block.search(read(p)) or [""])[0]]
    check(not with_script, "the menu brings no script to a page, except those that fill the window with a 3-D view", with_script)


OWN_LOOK = ()      # pages with a look of their own. None since 2 Jan 2027: the band's page (music/listen.html) wears the site's look


def scroll_bar_checks():
    print("scroll bars, files")
    sm = site_menu()
    css = read("style.css")
    check("scrollbar-color: var(--bar)" in css and css.count("--bar: #") == 3,
          "style.css gives the scroll bars the site's colours: one for the light look, one for each way into the dark one")
    bare = [q["path"] for q, _ in sm.pages(sm.load())
            if q["path"] not in OWN_LOOK and "style.css" not in read(q["path"]) and "scrollbar-color" not in read(q["path"])]
    check(not bare, "every page takes the scroll bars' colours from style.css or says them itself", bare)
    band, band_css = read("music/listen.html"), read("music/margoth.css")
    check('href="../style.css"' in band and band.index('href="../style.css"') < band.index("margoth.css"),
          "the band's page wears the site's look: it takes style.css first, and its own stylesheet adds only what that page has")
    caps = [v.strip() for v in re.findall(r"[^-]max-width:([^;}]+)", re.sub(r"@media[^{]*|/\*.*?\*/", "", band_css, flags=re.S))]
    check("--page" not in band_css and all(v.endswith("ch") or v in ("168px", "150px") for v in caps),
          "the band's page takes the whole width: its stylesheet stops only a line of words (ch) and the small drawings at a width", caps)


MENU_LOOK = """() => {
  const m = document.getElementById('site-menu');
  if (!m) return null;
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom <= innerHeight && r.top >= 0 && r.left >= 0 && r.right <= innerWidth + 1; };
  const links = [...m.querySelectorAll('nav a')];
  const r = m.getBoundingClientRect();
  const view = document.getElementById('view'), side = document.getElementById('side');
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right), wide: innerWidth,
    shown: getComputedStyle(m).display !== 'none', pinned: getComputedStyle(m).position,
    links: links.length, seen: links.filter(seen).length, labels: links.map(a => a.textContent.trim()),
    here: links.filter(a => a.getAttribute('aria-current')).map(a => a.textContent.trim()),
    brand: seen(m.querySelector('.sm-brand')), by: [...m.querySelectorAll('.sm-by a, .sm-by2 a')].filter(seen).length,
    open: seen(m.querySelector('.sm-open')), spill: m.scrollWidth - m.clientWidth,
    viewTop: view ? Math.round(view.getBoundingClientRect().top) : null, sideTop: side && getComputedStyle(side).display !== 'none' ? Math.round(side.getBoundingClientRect().top) : null,
    hrefs: links.map(a => a.href).concat([...m.querySelectorAll('.sm-brand, .sm-by a')].map(a => a.href)) };
}"""


def menu_checks(url):
    from playwright.sync_api import sync_playwright
    print("the menu, in a browser")
    sm = site_menu()
    menu = sm.load()
    label = {leaf["key"]: leaf["label"] for leaf in sm.leaves(menu)}
    want = [leaf["label"] for leaf in sm.leaves(menu)]

    def address(p):
        rel = p["path"]
        rel = rel[:-len("index.html")] if rel.endswith("index.html") else rel
        return url + rel + ("?who=steve-mann" if p["path"].startswith("avatar/") else "")

    listed = [p for p, _ in sm.pages(menu)]
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"])

        def ctx(width, height, js=True):
            c = b.new_context(viewport={"width": width, "height": height}, java_script_enabled=js)
            return c, c.new_page()

        # a desk: on every page the whole menu is in the first screen, the same list, with the page's own place marked
        c, pg = ctx(1280, 800)
        for q in listed:
            pg.goto(address(q), wait_until="load", timeout=90000)
            pg.wait_for_timeout(300)
            r = pg.evaluate(MENU_LOOK)
            # a line saying who built the site is shown only if menu.json has "by" (taken out on 15 Dec 2026), and never
            # on the full-window pages, which carry a smaller strip
            by = 1 if menu.get("by") and not q.get("fixed") else 0
            ok = bool(r) and r["shown"] and r["top"] == 0 and r["bottom"] <= 130 and r["labels"] == want and r["seen"] == len(want) and r["brand"] and r["by"] == by and r["spill"] <= 0
            check(ok, "%s: the menu is at the top, every page in it in sight, and no line on who built the site unless menu.json has one" % q["path"], r and {k: r[k] for k in ("top", "bottom", "seen", "links", "by", "spill")})
            place = [label[q["here"]]] if q.get("here") else []      # a page under a part of the front page (a person, the record) has no entry of its own
            check(bool(r) and r["here"] == place, "%s: the menu marks where the visitor is (%s)" % (q["path"], place[0] if place else "no entry: none marked"), r and r["here"])
            if q["path"] == "music/listen.html":      # the whole width of the window, in the colours of the front page
                w = pg.evaluate("() => { const r = (s) => Math.round(document.querySelector(s).getBoundingClientRect().width); return { page: document.documentElement.clientWidth, main: r('main'), bar: r('.mg-bar'), desk: r('.mg-stage'), gutter: parseFloat(getComputedStyle(document.querySelector('main')).paddingLeft), ground: getComputedStyle(document.body).backgroundColor, type: getComputedStyle(document.querySelector('h1')).fontFamily }; }")
                check(w["main"] == w["bar"] == w["page"] and w["desk"] == w["page"] - 2 * w["gutter"] and w["gutter"] <= 24,
                      "the band's page takes the whole width of the window, with the site's margin at the sides", w)
                check(w["type"].startswith("system-ui"), "the band's page is set in the site's type", w["type"])
            if q["path"] not in OWN_LOOK:
                bar = pg.evaluate("() => getComputedStyle(document.documentElement).scrollbarColor")
                check(bar not in ("auto", "", None), "%s: the scroll bars are in the site's colours" % q["path"], bar)
            if q.get("fixed"):
                check(bool(r) and r["pinned"] == "fixed" and r["viewTop"] == r["bottom"] and r["sideTop"] == r["bottom"] + 8,
                      "%s: the 3-D view and its panels begin under the menu, which stays in place" % q["path"], r and {k: r[k] for k in ("pinned", "bottom", "viewTop", "sideTop")})
        # the links answer, from the top of the site, one folder down and two folders down
        for rel in ("", "projects/", "people/steve-mann/"):
            pg.goto(url + rel, wait_until="domcontentloaded", timeout=90000)
            r = pg.evaluate(MENU_LOOK)
            dead = []
            for h in sorted(set(x.split("#")[0] for x in r["hrefs"])):
                try:
                    if pg.request.get(h, timeout=60000).status != 200:
                        dead.append(h)
                except Exception as e:
                    dead.append(h + " " + str(e)[:60])
            check(not dead, "from /%s every link in the menu opens a page" % rel, dead)
        pg.goto(url + "projects/", wait_until="load")
        pg.keyboard.press("Tab")
        check(pg.evaluate("() => document.activeElement.classList.contains('sm-skip') && document.activeElement.getBoundingClientRect().top >= 0"),
              "the first press of Tab offers a way past the menu")
        c.close()

        # scripts off: the menu is plain HTML
        c, pg = ctx(1280, 800, js=False)
        for q in listed:
            pg.goto(address(q), wait_until="load", timeout=90000)
            r = pg.evaluate(MENU_LOOK)
            check(bool(r) and r["top"] == 0 and r["seen"] == len(want) and r["here"] == ([label[q["here"]]] if q.get("here") else []), "%s, scripts off: the menu is there whole" % q["path"], r and {k: r[k] for k in ("top", "seen", "here")})
        c.close()

        # a phone: a line of the pages under the name as the page opens, to slide sideways; "Menu" opens the whole list.
        # With or without scripts, and without pushing the page's own top out of the first screen.
        for js in (True, False):
            c, pg = ctx(390, 844, js=js)
            how = "" if js else ", scripts off"
            for rel in ("", "projects/", "head/", "record.html"):
                pg.goto(url + rel, wait_until="load", timeout=90000)
                r = pg.evaluate(MENU_LOOK)
                if rel == "head/":      # a page that fills the window keeps its height: the name and "Menu" only, on one line, until Menu is touched
                    strip = bool(r) and r["seen"] == 0 and r["open"] and r["brand"] and r["bottom"] <= 50 and r["right"] <= r["wide"] and r["spill"] <= 0
                else:
                    strip = bool(r) and 3 <= r["seen"] < len(want) and r["open"] and r["brand"] and r["bottom"] <= 90 and r["right"] <= r["wide"] and r["spill"] <= 0
                pg.click("#site-menu .sm-open")
                pg.wait_for_timeout(200)
                r2 = pg.evaluate(MENU_LOOK)
                check(strip and r2["seen"] == len(want) and r2["by"] == (1 if menu.get("by") else 0) and r2["spill"] <= 0,
                      ("/%s, a phone%s: the name and Menu on one line, no taller than 50 px; Menu shows every page" if rel == "head/" else
                       "/%s, a phone%s: a line of the pages under the name, no taller than 90 px; Menu shows every page") % (rel, how),
                      {"before": r and {k: r[k] for k in ("seen", "open", "bottom", "spill")}, "after": r2 and {k: r2[k] for k in ("seen", "by", "spill")}})
                if rel == "head/" and js:
                    check(r["viewTop"] == r["bottom"] and r2["viewTop"] == r2["bottom"], "head/, a phone: the head begins under the menu, closed or open", {"closed": (r["bottom"], r["viewTop"]), "open": (r2["bottom"], r2["viewTop"])})
            c.close()

        # a page shown inside another, or drawn as a still picture, carries no menu
        c, pg = ctx(480, 480)
        for rel in ("head/?embed=1", "head/?still=1", "avatar/?who=steve-mann&embed=1"):
            pg.goto(url + rel, wait_until="load", timeout=90000)
            r = pg.evaluate(MENU_LOOK)
            check(bool(r) and not r["shown"] and r["viewTop"] == 0, "%s: no menu, and the picture fills its frame as before" % rel, r and {k: r[k] for k in ("shown", "viewTop")})
        c.close()
        b.close()


def main():
    url = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None
    if url and not url.endswith("/"):
        url += "/"
    file_checks()
    menu_file_checks()
    scroll_bar_checks()
    server = None
    if not url:
        spec = importlib.util.spec_from_file_location("test_server", os.path.join(ROOT, "test_server.py"))
        sp = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sp)                      # the little server answers byte ranges, which films need
        sp.Handler.extensions_map = dict(sp.Handler.extensions_map, **{".md": "text/markdown"})   # as GitHub Pages answers it; Python before 3.10 has no type for .md
        server = sp.Server(("127.0.0.1", 0), functools.partial(sp.Handler, directory=ROOT))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = "http://127.0.0.1:%d/" % server.server_address[1]
    browser_checks(url, server is not None)
    menu_checks(url)
    if server:
        server.shutdown()
    print("PASS %d checks" % passed if not failed else "FAIL %d of %d: %s" % (len(failed), passed + len(failed), failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
