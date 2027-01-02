#!/usr/bin/env python3
"""Write the Scans list (scans/index.html) again from what is published here, with the published template.

The publisher (scans/tools/scan_publish.py) works from the scans' own folder, which is on another computer. This does
the part of its work that needs nothing but this repository:

  scans/index.html   from scans/runs/<scan>/meta.json, in the order of scans/scans.json, by scans/tools/scan_pages.py
  the stamp of scans/scans.css on the four scans pages (index, how, view, live), so no browser keeps an old look

and then has site_menu.py put the site's menu back at the top of the list.

    python scans_relist.py            write
    python scans_relist.py --check    write nothing; say whether the list is what the template makes of the scans

A change to the list's layout is made in scans/tools/scan_pages.py (and scans/scans.css), then this is run. The
publisher's own copy of those two files has to be given the same change, or its next run puts the old layout back.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SCANS = os.path.join(ROOT, "scans")
MENU = re.compile(r"<!-- site-menu:.*?<!-- /site-menu -->\n?", re.S)
MENU_LINK = re.compile(r'<link\b[^>]*\bdata-site-menu>\n?')      # the menu's stylesheet and the page's canonical address
STAMP = re.compile(r'(href="scans\.css\?v=)[0-9a-f]{8}(")')


def read(path):
    with open(path, "rb") as fh:
        return fh.read().decode("utf-8").replace("\r\n", "\n")


def write(path, text):
    """In the line endings the file already has, and whole or not at all."""
    crlf = os.path.exists(path) and b"\r\n" in open(path, "rb").read()
    with open(path + ".tmp", "wb") as fh:
        fh.write((text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))
    os.replace(path + ".tmp", path)


def stamp():
    """As the publisher makes it: the first eight digits of the SHA-1 of the stylesheet, with plain line ends."""
    return hashlib.sha1(read(os.path.join(SCANS, "scans.css")).encode("utf-8")).hexdigest()[:8]


def metas():
    order = [s["id"] for s in json.loads(read(os.path.join(SCANS, "scans.json")))["scans"]]
    return [json.loads(read(os.path.join(SCANS, "runs", sid, "meta.json"))) for sid in order]


def list_page():
    sys.path.insert(0, os.path.join(SCANS, "tools"))
    import scan_pages
    return scan_pages.list_page(metas(), stamp())


def bare(page):
    """The page without what site_menu.py adds to it."""
    return MENU_LINK.sub("", MENU.sub("", page))


def main():
    page, now = list_page(), stamp()
    path = os.path.join(SCANS, "index.html")
    if "--check" in sys.argv:
        same = bare(read(path)) == page
        late = [n for n in ("index.html", "how.html", "view.html", "live.html") if f'href="scans.css?v={now}"' not in read(os.path.join(SCANS, n))]
        print("scans/index.html is what the template makes of the scans" if same else "scans/index.html differs from what the template makes: run  python scans_relist.py")
        if late:
            print("the stylesheet's stamp (%s) is not on: %s" % (now, ", ".join(late)))
        return 0 if same and not late else 1
    write(path, page)
    for name in ("how.html", "view.html", "live.html"):
        p = os.path.join(SCANS, name)
        text = read(p)
        new, n = STAMP.subn(r"\g<1>%s\g<2>" % now, text)
        if n != 1:
            raise SystemExit("%s: expected one link to scans.css with a stamp, found %d" % (name, n))
        if new != text:
            write(p, new)
    subprocess.run([sys.executable, "-X", "utf8", os.path.join(ROOT, "site_menu.py")], check=True, stdout=subprocess.DEVNULL)
    print("written: scans/index.html (%d scans), stylesheet stamp %s" % (len(metas()), now))
    return 0


if __name__ == "__main__":
    sys.exit(main())
