"""The site's menu, written into the top of every page.

One list (menu.json) and one stylesheet (menu.css) make the same strip on every page: whose site this is, and
to its right the pages, in one line. (An entry of menu.json may still be a group: {"group": name,
"items": [...]}; since 1 Jan 2027 the list has none.) Every entry opens a page of its own: what is a part of the
front page (the people, the record, who is sharing now) is reached on the front page, not from the menu, and the
pages under those have no place marked. The strip is plain HTML inside each page, so it is there
with scripts off and it cannot differ from page to page. Links are relative, so a copy of the site served from
another address works.

The same list says which pages the site has, so this file also tells search engines where each one stands: a
canonical address in each page's head (https://6ense.com/..., a folder's index.html being the folder), and beside
the pages sitemap.xml (every page's address) and robots.txt (which names the sitemap). A page whose content depends
on what follows the "?" in its address ("no_address" in menu.json) gets no canonical address and is not in the sitemap.

    python site_menu.py            write the menu into every page listed in menu.json, and sitemap.xml and robots.txt
    python site_menu.py --check    change nothing; fail if a page lacks the current menu, if a page is not
                                   listed, if the menu points at something that is not there, or if the sitemap
                                   is not the list of pages
    python site_menu.py --file PATH --as index.html
                                   write it into a file kept somewhere else (the front page's source), as if it
                                   stood at that place in the site

A script that writes a page can call stamp_file(path) afterwards, or simply run this file. Standard library only.
"""
import argparse
import glob
import hashlib
import html
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
START = "<!-- site-menu: written by site_menu.py from menu.json; change those, not these lines -->"
END = "<!-- /site-menu -->"
BLOCK = re.compile(r"[ \t]*<!-- site-menu:.*?<!-- /site-menu -->[ \t]*\r?\n?", re.S)
LINK = re.compile(r"[ \t]*<link\b[^>]*\bdata-site-menu\b[^>]*>[ \t]*\r?\n?")      # the stylesheet's link and the canonical address
SITE = "https://6ense.com/"
BODY = re.compile(r"<body\b[^>]*>[ \t]*\r?\n?")
SKIP_DIRS = {".git", "node_modules", "vendor", "__pycache__"}

# Only on the pages that fill the window with a 3-D view ("fixed" in menu.json); every other page gets no script.
# It runs before the page is drawn. Shown inside another page, or drawn as a still picture, such a page carries
# no menu; otherwise the strip is pinned over its top and the page is told how tall the strip is.
SCRIPT = ('<script>(function(){var d=document.documentElement,m=document.getElementById("site-menu");'
          'if(/[?&](embed|still)\\b/.test(location.search)){d.classList.add("sm-off");return}'
          'if(!m||!m.hasAttribute("data-fixed"))return;d.classList.add("sm-fixed");'
          'function fit(){d.style.setProperty("--sm-h",m.offsetHeight+"px")}fit();'
          'if(window.ResizeObserver)new ResizeObserver(fit).observe(m);addEventListener("resize",fit)})();</script>')


def load():
    with open(os.path.join(HERE, "menu.json"), encoding="utf-8") as f:
        return json.load(f)


def version():
    with open(os.path.join(HERE, "menu.css"), "rb") as f:
        return hashlib.sha1(f.read().replace(b"\r\n", b"\n")).hexdigest()[:8]


def esc(s):
    return html.escape(s, quote=True)


def leaves(menu):
    for it in menu["items"]:
        for leaf in it.get("items", [it]):
            yield leaf


def href_for(target, root, home):
    """A place in the site, as a link from a page `root` below the top ("" at the top, "../" one folder down)."""
    if target == "":
        return root or "./"
    if target.startswith("#"):
        return target if home else (root or "./") + target
    return root + target


def block(menu, page, nl="\n"):
    depth = page["path"].count("/")
    root = "../" * depth
    home = bool(page.get("home"))
    here = page.get("here", "")

    def link(leaf):
        cur = ' aria-current="page"' if leaf["key"] == here else ""
        return '<a href="%s" title="%s"%s>%s</a>' % (esc(href_for(leaf["href"], root, home)), esc(leaf["title"]), cur, esc(leaf["label"]))

    rows = []
    for n, it in enumerate(menu["items"]):
        if "group" in it:
            cap = "sm-g%d" % n
            inner = "".join("<li>%s</li>" % link(leaf) for leaf in it["items"])
            rows.append('<li class="sm-group"><span class="sm-cap" id="%s">%s</span><ul aria-labelledby="%s">%s</ul></li>'
                        % (cap, esc(it["group"]), cap, inner))
        else:
            rows.append("<li>%s</li>" % link(it))
    b, by = menu["brand"], menu.get("by")             # "by" (a line saying who built the site) is there only if menu.json has it
    tag = menu.get("tag")                             # so is "tag" (a line of words after the name): the pages stand there now
    by_html = '%s <a href="%s" title="%s">%s</a>' % (esc(by["text"]), esc(href_for(by["href"], root, home)), esc(by["title"]), esc(by["name"])) if by else ""
    lines = [
        START,
        '<div id="site-menu" data-here="%s"%s>' % (esc(here), " data-fixed" if page.get("fixed") else ""),
        '<a class="sm-skip" href="#sm-after">Skip the menu</a>',
        '<input class="sm-switch" id="sm-switch" type="checkbox" aria-label="Show the whole list of pages">',
        '<div class="sm-top"><a class="sm-brand" href="%s" title="%s"><b>%s</b>%s</a>%s%s'
        '<label class="sm-open" for="sm-switch">Menu</label></div>'
        % (esc(href_for("", root, home)), esc(b["title"]), esc(b["mark"]), esc(b["name"]),
           '<p class="sm-tag">%s</p>' % esc(tag) if tag else "", '<p class="sm-by">%s</p>' % by_html if by else ""),
        '<nav aria-label="The pages of this site"><ul>',
    ] + rows + [
        "</ul></nav>",
    ] + (['<p class="sm-by2">%s</p>' % by_html] if by else []) + [
        '</div><span id="sm-after" tabindex="-1"></span>',
    ] + ([SCRIPT] if page.get("fixed") else []) + [END]
    return nl.join(lines) + nl


def address(path):
    """Where a page stands on the web: a folder's index.html is the folder itself."""
    return SITE + (path[:-len("index.html")] if path.endswith("index.html") else path)


def sitemap(menu):
    """sitemap.xml: the address of every page that has one, in the order of menu.json."""
    rows = ["  <url><loc>%s</loc></url>" % html.escape(address(page["path"])) for page, f in pages(menu)
            if not page.get("no_address") and os.path.exists(f)]
    return "\n".join(['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'] + rows + ["</urlset>", ""])


ROBOTS = "User-agent: *\nAllow: /\n\nSitemap: %ssitemap.xml\n" % SITE


def stamp_text(text, page, menu=None, ver=None):
    """The page's HTML with the current menu at the top of its body, and in its head the stylesheet's link and the
    page's canonical address."""
    menu = menu or load()
    ver = ver or version()
    nl = "\r\n" if "\r\n" in text else "\n"
    root = "../" * page["path"].count("/")
    link = '<link rel="stylesheet" href="%smenu.css?v=%s" data-site-menu>%s' % (root, ver, nl)
    if not page.get("no_address"):
        link = '<link rel="canonical" href="%s" data-site-menu>%s' % (html.escape(address(page["path"])), nl) + link
    text = LINK.sub("", text)
    at = text.lower().find("</head>")
    if at < 0:
        raise ValueError("%s: no </head>" % page["path"])
    text = text[:at] + link + text[at:]
    text = BLOCK.sub("", text)
    m = BODY.search(text)
    if not m:
        raise ValueError("%s: no <body>" % page["path"])
    head = m.group(0) if m.group(0).endswith("\n") else m.group(0) + nl
    return text[:m.start()] + head + block(menu, page, nl) + text[m.end():]


def pages(menu):
    """Every page the menu is written into: (page entry with its real path, absolute file)."""
    out = []
    for p in menu["pages"]:
        if "*" in p["path"]:
            for f in sorted(glob.glob(os.path.join(HERE, *p["path"].split("/")))):
                rel = os.path.relpath(f, HERE).replace(os.sep, "/")
                out.append((dict(p, path=rel), f))
        else:
            out.append((p, os.path.join(HERE, *p["path"].split("/"))))
    return out


def read(path):
    with open(path, "rb") as f:
        return f.read().decode("utf-8")


def write(path, text):
    tmp = path + ".menu-tmp"
    with open(tmp, "wb") as f:
        f.write(text.encode("utf-8"))
    os.replace(tmp, path)


def stamp_file(path, as_path=None, menu=None):
    """Write the menu into one page. Returns True when the file changed."""
    menu = menu or load()
    rel = as_path or os.path.relpath(os.path.abspath(path), HERE).replace(os.sep, "/")
    page = None
    for p in menu["pages"]:
        pat = "^" + re.escape(p["path"]).replace(r"\*", "[^/]+") + "$"
        if re.match(pat, rel):
            page = dict(p, path=rel)
            break
    if page is None:
        raise SystemExit("%s is not a page listed in menu.json" % rel)
    old = read(path)
    new = stamp_text(old, page, menu)
    if new != old:
        write(path, new)
    return new != old


def problems(menu):
    bad = []
    listed = set()
    for page, f in pages(menu):
        listed.add(page["path"])
        if not os.path.exists(f):
            bad.append("%s: listed in menu.json but not there" % page["path"])
            continue
        text = read(f)
        if stamp_text(text, page, menu) != text:
            bad.append("%s: does not carry the current menu (run: python site_menu.py)" % page["path"])
    skip = set(menu.get("not_pages", []))
    for top, dirs, files in os.walk(HERE):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if name.endswith(".html"):
                rel = os.path.relpath(os.path.join(top, name), HERE).replace(os.sep, "/")
                if rel not in listed and rel not in skip:
                    bad.append("%s: a page that menu.json neither lists under pages nor sets aside under not_pages" % rel)
    home = read(os.path.join(HERE, "index.html")) if os.path.exists(os.path.join(HERE, "index.html")) else ""
    keys = [leaf["key"] for leaf in leaves(menu)]
    if len(keys) != len(set(keys)):
        bad.append("menu.json: two entries share a key")
    for page, _ in pages(menu):                       # a page may have no place in the menu (no "here"): then none is marked
        if page.get("here") and page["here"] not in keys:
            bad.append("%s: its place in the menu (%r) is not an entry" % (page["path"], page.get("here")))
    for name, want in (("sitemap.xml", sitemap(menu)), ("robots.txt", ROBOTS)):
        f = os.path.join(HERE, name)
        if not os.path.exists(f) or read(f).replace("\r\n", "\n") != want:
            bad.append("%s: not the list of pages as menu.json has it (run: python site_menu.py)" % name)
    on_home = [leaf["label"] for leaf in leaves(menu) if leaf["href"].startswith("#")]
    if on_home:                                       # since 1 Jan 2027: every entry opens a page of its own
        bad.append("menu: %s only move down the front page; every entry opens a page of its own" % ", ".join(on_home))
    for leaf in list(leaves(menu)) + ([dict(menu["by"], label="the name")] if menu.get("by") else []):
        target = leaf["href"]
        if target.startswith("#"):
            if not re.search(r'\bid="%s"' % re.escape(target[1:]), home):
                bad.append("menu: %s points at %s, which the front page does not have" % (leaf["label"], target))
            continue
        path = target.split("#")[0].split("?")[0]
        if path == "" or path.endswith("/"):
            path += "index.html"
        if not os.path.exists(os.path.join(HERE, *path.split("/"))):
            bad.append("menu: %s points at %s, which is not there" % (leaf["label"], target))
    return bad


def main():
    ap = argparse.ArgumentParser(description="Write the site's menu into every page.")
    ap.add_argument("--check", action="store_true", help="change nothing; fail if anything is out of step")
    ap.add_argument("--file", help="a page kept outside the site folder")
    ap.add_argument("--as", dest="as_path", help="with --file: where that page stands in the site, e.g. index.html")
    a = ap.parse_args()
    menu = load()
    if a.file:
        if not a.as_path:
            raise SystemExit("--file needs --as")
        print(("written: " if stamp_file(a.file, a.as_path, menu) else "already current: ") + a.file)
        return
    if a.check:
        bad = problems(menu)
        for line in bad:
            print("FAIL", line)
        print("menu: %d pages checked, %d problems" % (len(pages(menu)), len(bad)))
        sys.exit(1 if bad else 0)
    changed = 0
    for page, f in pages(menu):
        if not os.path.exists(f):
            print("missing:", page["path"])
            continue
        if stamp_file(f, page["path"], menu):
            changed += 1
            print("written:", page["path"])
    for name, want in (("sitemap.xml", sitemap(menu)), ("robots.txt", ROBOTS)):
        f = os.path.join(HERE, name)
        if not os.path.exists(f) or read(f).replace("\r\n", "\n") != want:
            write(f, want)
            print("written:", name)
    print("menu %s: %d pages, %d changed" % (version(), len(pages(menu)), changed))


if __name__ == "__main__":
    main()
