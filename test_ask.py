"""The People section of the home page, and the box that answers from a person's papers: do they do what they say?

    python test_ask.py [URL] [--shots FOLDER]

Without a URL the repository this file sits in is served on a free local port; give https://6ense.com/ to check
what is published.

  * the home page has the People section above the record, with a card for each person in people/index.json: the
    picture, the name as a link to the person's page, and a box to ask;
  * asked one of its own suggested questions, a box answers with sentences that are, word for word, in that person's
    passages.json, each naming the paper and page; asked about the weather it says the papers do not say; asked what
    it is, it says it is not the person;
  * while a question is asked and answered, nothing is sent anywhere (the passages are fetched from this site, and
    that is all);
  * the button for New Axiom AI copies the question and the passages and opens newaxiomai.com, and only when pressed;
  * the same box is on each person's page;
  * with scripts off there is no box (it could do nothing) and the cards and the papers are still there.
"""
import functools
import http.server
import json
import os
import re
import sys
import threading
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
passed, failed = 0, []


def check(ok, what, detail=""):
    global passed
    if ok:
        passed += 1
        print("  ok    " + what)
    else:
        failed.append(what)
        print("  FAIL  " + what + (("   " + str(detail)) if detail != "" else ""))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a, **k):
        pass


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "collective-site-test"}), timeout=60) as r:
        return r.read()


def fold(t):
    for a, b in (("ﬀ", "ff"), ("ﬁ", "fi"), ("ﬂ", "fl"), ("ﬃ", "ffi"), ("ﬄ", "ffl"), ("‘", "'"), ("’", "'"), ("“", '"'), ("”", '"'), ("­", "")):
        t = t.replace(a, b)
    return re.sub(r"\s+", " ", t).strip()


STUB = """
window.__opened = []; window.__copied = [];
window.open = function (u) { window.__opened.push(String(u)); return null; };
try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: function (t) { window.__copied.push(String(t)); return Promise.resolve(); } }, configurable: true }); } catch (e) {}
"""


def ask(pg, box, question):
    """Type a question into one box and wait for its answer; returns the newest answer as a dict."""
    before = box.get_attribute("data-answered") or "0"       # the box counts its answers (it keeps only the last four on the page)
    box.locator("form.ask input").fill(question)
    box.locator("form.ask button").click()
    pg.wait_for_function("([b, n]) => (b.dataset.answered || '0') !== n", arg=[box.element_handle(), before], timeout=30000)
    first = box.locator(".answer").first
    return {"asked": first.locator(".asked").inner_text(),
            "quotes": [{"text": q.evaluate("(e) => Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()"),
                        "from": q.locator(".from").inner_text(), "href": q.locator(".from a").get_attribute("href") if q.locator(".from a").count() else None}
                       for q in first.locator("blockquote.quoted").all()],
            "said": first.locator("p.said").inner_text() if first.locator("p.said").count() else "",
            "tier": "quoted" if first.locator("blockquote.quoted").count() else (first.locator("p.said").get_attribute("class") or "").replace("said", "").strip()}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
    server = None
    if args and args[0].startswith("http"):
        url = args[0].rstrip("/") + "/"
    else:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = "http://127.0.0.1:%d/" % server.server_address[1]
    if shots:
        os.makedirs(shots, exist_ok=True)
    people = json.loads(get(url + "people/index.json"))["people"]
    passages = {}
    for person in people:
        try:
            passages[person["slug"]] = [fold(p["text"]) for p in json.loads(get(url + "people/%s/passages.json" % person["slug"]))["passages"]]
        except Exception:  # noqa: BLE001  (a person with no open paper has no passages and no box)
            pass
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required",
                                    "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"])
        print("home: the People section")
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(STUB)
        pg = ctx.new_page()
        errors, sent = [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        tops = pg.evaluate("() => ({people: document.getElementById('people').getBoundingClientRect().top + scrollY, record: document.getElementById('record').getBoundingClientRect().top + scrollY, height: document.getElementById('people').getBoundingClientRect().height})")
        check(tops["people"] < tops["record"], "the People section stands above the record (%d px against %d px down the page)" % (tops["people"], tops["record"]))
        cards = pg.locator("#people .person-card")
        check(cards.count() == len(people) and pg.locator("#people a.door.person").count() == len(people), "a card for each person in the list", (cards.count(), len(people)))
        for person in people:
            card = pg.locator('#people .person-card:has(a[href="people/%s/"])' % person["slug"])
            has_box = person["slug"] in passages
            check(card.count() == 1 and card.locator("b").inner_text().strip() == person["name"] and card.locator(".pc-pic img, .pc-pic svg").count() == 1
                  and card.locator(".quote-box form.ask").count() == (1 if has_box else 0), "%s: picture, name, and %s" % (person["name"], "a box to ask" if has_box else "no box (no open paper)"))
        pg.locator("#people").scroll_into_view_if_needed()
        try:
            pg.wait_for_selector("#people .pc-pic.turning", timeout=45000)
            turning = pg.locator("#people .pc-pic.turning").count()
        except Exception:  # noqa: BLE001
            turning = 0
        check(turning >= 1, "the pictures turn in place once the section is in sight (%d of %d)" % (turning, pg.locator("#people .pc-pic[data-live]").count()))
        # from here on, anything the page sends is noted
        pg.on("request", lambda r: sent.append(r.url))
        for person in people:
            if person["slug"] not in passages:
                continue
            card = pg.locator('#people .person-card:has(a[href="people/%s/"])' % person["slug"])
            box = card.locator(".quote-box")
            tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
            check(len(tries) >= 1 and box.locator(".tries button").count() == min(3, len(tries)), "%s: the box offers questions to try" % person["slug"], tries)
            for t in tries[:2]:
                a = ask(pg, box, t)
                texts = [fold(q["text"]) for q in a["quotes"]]
                check(a["tier"] == "quoted" and texts and all(any(x in ptext for ptext in passages[person["slug"]]) for x in texts),
                      "%s, \"%s\": answered in sentences that are in the person's passages, word for word (%d)" % (person["slug"], t, len(texts)), a["said"] or texts[:1])
                check(all(q["href"] and q["href"].startswith("https://") and re.search(r"\(\d{4}\), p\. \d+", q["from"]) for q in a["quotes"]), "%s: each sentence names its paper, year and page, with a link" % person["slug"])
            a = ask(pg, box, "What is the weather in Toronto tomorrow?")
            check(a["tier"] == "refused" and "do not say" in a["said"] and not a["quotes"], "%s: the weather is not in the papers, and the box says so" % person["slug"], a)
            a = ask(pg, box, "Are you an AI?")
            check(a["tier"] == "disclosure" and ("This is not " + person["name"]) in a["said"], "%s: asked what it is, it says it is not the person" % person["slug"], a)
        away = [u for u in sent if not u.startswith(url) and not u.startswith("data:") and not u.startswith("blob:")]
        asked_in_url = [u for u in sent if "weather" in u.lower() or "toronto" in u.lower()]
        check(not asked_in_url, "no question was put into any address the page asked for", asked_in_url[:2])
        check(all("newaxiom" not in u for u in sent), "nothing went to New Axiom AI while asking", [u for u in sent if "newaxiom" in u][:2])
        fetched = sorted({u.split("?")[0].replace(url, "") for u in sent if "passages.json" in u})
        check(len(fetched) == len(passages) and not [u for u in away if "onrender.com" not in u], "asking fetched each person's passages from this site and nothing else from elsewhere", (fetched, away[:3]))
        check(pg.evaluate("window.__opened.length") == 0 and pg.evaluate("window.__copied.length") == 0, "nothing was copied or opened until the button was pressed")
        # the button
        first = next(q for q in people if q["slug"] in passages)
        box = pg.locator('#people .person-card:has(a[href="people/%s/"]) .quote-box' % first["slug"])
        tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
        ask(pg, box, tries[0])
        box.locator(".answer").first.locator(".handoff button").click()
        pg.wait_for_function("window.__copied.length > 0", timeout=10000)
        opened, copied = pg.evaluate("window.__opened"), pg.evaluate("window.__copied")
        check(len(opened) == 1 and opened[0].startswith("https://newaxiomai.com/"), "the button opens New Axiom AI", opened)
        check(len(copied) == 1 and copied[0].startswith(tries[0]) and "Excerpt 1" in copied[0] and "NOT IN THE SOURCES" in copied[0], "and copies the question with the passages the answer stood in")
        check("its own wording" in box.locator(".answer").first.locator(".handoff").inner_text(), "and the page says that what New Axiom AI writes is its own wording")
        if shots:
            pg.locator("#people").scroll_into_view_if_needed()
            pg.locator("#people").screenshot(path=os.path.join(shots, "home_people.png"))
        check(not errors, "no script error on the home page", errors[:2])
        over = pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        ctx.close()
        # a phone
        ctx = b.new_context(viewport={"width": 390, "height": 800})
        pg = ctx.new_page()
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        wide = pg.evaluate("() => { const s = document.getElementById('people'); return Math.max(...Array.from(s.querySelectorAll('*')).map(e => e.getBoundingClientRect().right)) - document.documentElement.clientWidth; }")
        check(wide <= 1, "on a phone the People section fits the screen's width", wide)
        ctx.close()

        print("each person's page")
        for person in people:
            ctx = b.new_context(viewport={"width": 1280, "height": 900})
            pg = ctx.new_page()
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(url + "people/%s/" % person["slug"], wait_until="load")
            if person["slug"] in passages:
                pg.wait_for_selector("#model .quote-box form.ask", timeout=30000)
                box = pg.locator("#model .quote-box")
                tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
                a = ask(pg, box, tries[0])
                texts = [fold(q["text"]) for q in a["quotes"]]
                check(a["tier"] == "quoted" and texts and all(any(x in ptext for ptext in passages[person["slug"]]) for x in texts) and not errors,
                      "people/%s/: the box answers from the person's passages" % person["slug"], errors[:2] or a["said"])
                check("Quoting only" in pg.inner_text("#model") and "No model writes" in pg.inner_text("#model"), "people/%s/: the page says the box only quotes" % person["slug"])
                if shots:
                    pg.locator("#model").screenshot(path=os.path.join(shots, "page_%s.png" % person["slug"]))
            else:
                check(pg.locator(".quote-box").count() == 0, "people/%s/: no open paper, so no box" % person["slug"])
            ctx.close()

        print("scripts off")
        ctx = b.new_context(java_script_enabled=False, viewport={"width": 1280, "height": 900})
        pg = ctx.new_page()
        pg.goto(url, wait_until="load")
        check(pg.locator("#people a.door.person").count() == len(people) and pg.locator("#people .quote-box:visible").count() == 0 and pg.locator("#people .pc-pic img:visible").count() >= 1,
              "home: the cards and their pictures stand, and no box that could do nothing")
        for person in people:
            if person["slug"] not in passages:
                continue
            pg.goto(url + "people/%s/" % person["slug"], wait_until="load")
            check(pg.locator(".quote-box:visible").count() == 0 and pg.locator("ol.reading li").count() >= 1, "people/%s/: no box, and the papers are listed" % person["slug"])
        ctx.close()
        b.close()
    if server:
        server.shutdown()
    print("%s %d checks%s" % ("PASS" if not failed else "FAIL", passed + len(failed), "" if not failed else " (%d failed)" % len(failed)))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
