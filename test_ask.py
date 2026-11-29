"""The People section of the home page, and the box that answers from a person's papers: do they do what they say?

    python test_ask.py [URL] [--shots FOLDER] [--real]

Without a URL the repository this file sits in is served on a free local port; give https://6ense.com/ to check
what is published.

The model's answers come from one endpoint on another site. So that this test neither spends that endpoint's daily
allowance nor depends on it, the endpoint is STOOD IN FOR here: the browser's request to it is answered by this
file, which replies with one sentence the passages support, one they do not, and a count of one more left out.
What is checked is what the PAGE does with that. `--real` adds one question to the real endpoint at the end.

  * the home page has the People section above the record, with a card for each person in people/index.json: the
    picture, the name as a link to the person's page, and a box to ask;
  * asked one of its own suggested questions, a box shows the model's answer above the papers' own sentences: only
    the sentence whose words are in the passage it names (the unsupported one sent back is NOT shown, and the page
    says how many were left out); under it, sentences that are word for word in that person's passages.json;
  * what goes to the endpoint is the person's name, the question, and passages of that person's papers: nothing
    else, no cookie, and it goes nowhere but that one address;
  * asked about the weather, the box says the papers do not say, and asked what it is, that it is not the person:
    both without asking any model;
  * when the endpoint says the day's answers are spent, or cannot be reached, the papers' sentences are still
    shown and the page says which;
  * no link leads to the other site, and nothing is copied or opened;
  * the same box is on each person's page, which says the model is switched on;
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
ENDPOINT = "https://newaxiomai.com/api/grounded_answer"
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
MADE_UP = "This sentence was made up by the stand-in and rests on nothing."


class StandIn:
    """Answers the page's request to the endpoint. mode: "answer" (one supported sentence, one not, one more counted
    as left out), "cap" (the day's answers are spent), "down" (the request fails)."""

    def __init__(self):
        self.mode, self.posts = "answer", []

    def handle(self, route):
        req = route.request
        origin = req.headers.get("origin") or "*"
        cors = {"Access-Control-Allow-Origin": origin, "Vary": "Origin"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=dict(cors, **{"Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type"}))
        try:
            body = json.loads(req.post_data or "{}")
        except ValueError:
            body = {}
        self.posts.append({"body": body, "headers": dict(req.headers), "method": req.method})
        if self.mode == "down":
            return route.abort()
        if self.mode == "cap":
            return route.fulfill(status=429, headers=cors, content_type="application/json",
                                 body=json.dumps({"ok": False, "rate_limited": True, "why": "visitor", "retry_after": 3600, "cap": {"limit": 20, "used": 20}}))
        first = (body.get("passages") or [{}])[0].get("text") or ""
        words = first[:140]
        out = {"ok": True, "tier": "answered", "left_out": 1, "misquoted": 0, "model": "stand-in", "cap": {"limit": 20, "used": 1},
               "sentences": [{"text": "In the paper I describe it this way.", "n": 1, "words": words, "tier": "grounded"},
                             {"text": MADE_UP, "n": 1, "words": "words that stand in no passage of any paper at all", "tier": "grounded"}]}
        return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(out))


def ask(pg, box, question, wait_model=True):
    """Type a question into one box and wait for its answer (and, where a model is asked, for that to settle)."""
    before = box.get_attribute("data-answered") or "0"       # the box counts its answers (it keeps only the last four on the page)
    box.locator("form.ask input").fill(question)
    box.locator("form.ask button").click()
    pg.wait_for_function("([b, n]) => (b.dataset.answered || '0') !== n", arg=[box.element_handle(), before], timeout=30000)
    first = box.locator(".answer").first
    slot = first.locator(".model-answer")
    if wait_model and slot.count():
        pg.wait_for_function("(e) => e.dataset.state && e.dataset.state !== 'waiting'", arg=slot.element_handle(), timeout=90000)
    text_of = "(e) => Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()"
    return {"asked": first.locator(".asked").inner_text(),
            "state": slot.get_attribute("data-state") if slot.count() else None,
            "model": [{"text": s.evaluate(text_of), "tier": s.locator(".tier").inner_text(), "from": s.locator(".from").inner_text(),
                       "words": s.locator("details blockquote").evaluate("(e) => e.textContent")} for s in slot.locator("p.said").all()] if slot.count() else [],
            "model_note": " ".join(slot.locator("p.status").all_inner_texts()) if slot.count() else "",
            "quotes": [{"text": q.evaluate(text_of), "from": q.locator(".from").inner_text(), "href": q.locator(".from a").get_attribute("href") if q.locator(".from a").count() else None}
                       for q in first.locator("blockquote.quoted").all()],
            "said": first.locator(":scope > p.said").inner_text() if first.locator(":scope > p.said").count() else "",
            "tier": "quoted" if first.locator("blockquote.quoted").count() else (first.locator(":scope > p.said").get_attribute("class") or "").replace("said", "").strip()}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
    real = "--real" in sys.argv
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
    in_passages = lambda slug, text: any(fold(text).lower() in p.lower() for p in passages[slug])
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required",
                                    "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"])
        print("home: the People section")
        stand = StandIn()
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(STUB)
        ctx.route(ENDPOINT, stand.handle)
        pg = ctx.new_page()
        errors, sent = [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        tops = pg.evaluate("() => ({people: document.getElementById('people').getBoundingClientRect().top + scrollY, record: document.getElementById('record').getBoundingClientRect().top + scrollY})")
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
        pg.on("request", lambda r: sent.append((r.method, r.url)))       # from here on, anything the page sends is noted
        modelled = 0
        for person in people:
            slug = person["slug"]
            if slug not in passages:
                continue
            box = pg.locator('#people .person-card:has(a[href="people/%s/"]) .quote-box' % slug)
            on = bool(box.get_attribute("data-model"))
            modelled += on
            check(box.get_attribute("data-model") in (None, ENDPOINT), "%s: the box sends to the one endpoint, or to none" % slug, box.get_attribute("data-model"))
            tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
            check(len(tries) >= 1 and box.locator(".tries button").count() == min(3, len(tries)), "%s: the box offers questions to try" % slug, tries)
            if on:
                check(("a model of " + person["name"]) in box.locator(".model-label").first.inner_text() and "sent" in box.locator(".sends").inner_text()
                      and "keeps neither" in box.locator(".sends").inner_text(), "%s: the box says it is a model, and where a question goes" % slug)
            stand.mode, n0 = "answer", len(stand.posts)
            a = ask(pg, box, tries[0])
            texts = [fold(q["text"]) for q in a["quotes"]]
            check(a["tier"] == "quoted" and texts and all(in_passages(slug, x) for x in texts), "%s, \"%s\": under the answer, sentences that are in the person's passages, word for word (%d)" % (slug, tries[0], len(texts)), a["said"] or texts[:1])
            check(all(q["href"] and q["href"].startswith("https://") and re.search(r"\(\d{4}\), p\. \d+", q["from"]) for q in a["quotes"]), "%s: each of them names its paper, year and page, with a link" % slug)
            if on:
                check(a["state"] == "answered" and len(a["model"]) == 1 and a["model"][0]["text"] == "In the paper I describe it this way.",
                      "%s: of the two sentences the endpoint sent back, the page shows the one the passage supports" % slug, (a["state"], a["model"]))
                check(MADE_UP not in box.inner_text(), "%s: the sentence that rests on nothing is not on the page" % slug)
                check(a["model"] and in_passages(slug, a["model"][0]["words"]) and re.search(r"\(\d{4}\), p\. \d+", a["model"][0]["from"]),
                      "%s: the words it rests on are in the person's passages, and it names the paper and page" % slug, a["model"])
                check("2 sentences that did not pass were left out" in a["model_note"] and "It is not " in a["model_note"],
                      "%s: the page says how many sentences were left out (one by the endpoint, one by the page), and that it is not the person" % slug, a["model_note"])
                posts = stand.posts[n0:]
                body = posts[0]["body"] if posts else {}
                check(len(posts) == 1 and set(body) == {"name", "short", "question", "passages"} and body["name"] == person["name"] and body["question"] == tries[0],
                      "%s: one request, holding the name, the question and the passages, and nothing else" % slug, (len(posts), sorted(body)))
                check(1 <= len(body.get("passages") or []) <= 5 and all(set(x) == {"title", "year", "loc", "by", "text"} and in_passages(slug, x["text"]) for x in body.get("passages") or []),
                      "%s: every passage sent is one of the person's own (%d)" % (slug, len(body.get("passages") or [])))
                check(posts and "cookie" not in {k.lower() for k in posts[0]["headers"]} and not (posts[0]["headers"].get("referer") or ""), "%s: no cookie and no referrer goes with it" % slug)
            n1 = len(stand.posts)
            a = ask(pg, box, "What is the weather in Toronto tomorrow?")
            check(a["tier"] == "refused" and "do not say" in a["said"] and not a["quotes"] and a["state"] is None, "%s: the weather is not in the papers, and the box says so" % slug, a)
            a = ask(pg, box, "Are you an AI?")
            check(a["tier"] == "disclosure" and ("This is not " + person["name"]) in a["said"], "%s: asked what it is, it says it is not the person" % slug, a)
            check(len(stand.posts) == n1, "%s: neither of those was sent to any model" % slug)
            if on:
                stand.mode = "cap"
                a = ask(pg, box, tries[0])
                check(a["state"] == "capped" and a["quotes"] and "as many answers" in a["model_note"], "%s: when the day's answers are spent, the papers' sentences are shown and the page says why" % slug, a["model_note"])
                stand.mode = "down"
                a = ask(pg, box, tries[0])
                check(a["state"] == "unreachable" and a["quotes"] and "could not be reached" in a["model_note"], "%s: when the endpoint cannot be reached, the same" % slug, a["model_note"])
                stand.mode = "answer"
        away = sorted({u.split("?")[0] for m, u in sent if not u.startswith(url) and not u.startswith("data:") and not u.startswith("blob:") and "onrender.com" not in u})
        check(away in ([], [ENDPOINT]), "while asking, the page reached no other site than the one endpoint", away)
        check(not [u for m, u in sent if "weather" in u.lower() or "toronto" in u.lower()], "no question was put into any address the page asked for")
        fetched = sorted({u.split("?")[0].replace(url, "") for m, u in sent if "passages.json" in u})
        check(len(fetched) == len(passages), "each person's passages were fetched from this site", fetched)
        check(pg.evaluate("window.__opened.length") == 0 and pg.evaluate("window.__copied.length") == 0, "nothing was copied and no window was opened")
        check(pg.locator('#people a[href*="newaxiomai"]').count() == 0 and pg.locator("#people .handoff").count() == 0, "no link in the People section leads to the other site")
        check(modelled == len(passages), "the model is on for everyone with papers (%d of %d)" % (modelled, len(passages)))
        if shots:
            pg.locator("#people").scroll_into_view_if_needed()
            pg.locator("#people").screenshot(path=os.path.join(shots, "home_people.png"))
        check(not errors, "no script error on the home page", errors[:2])
        ctx.close()
        # a phone
        ctx = b.new_context(viewport={"width": 390, "height": 800})
        ctx.route(ENDPOINT, stand.handle)
        pg = ctx.new_page()
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        box = pg.locator("#people .quote-box").first
        ask(pg, box, [t for t in (box.get_attribute("data-try") or "").split("|") if t][0])
        wide = pg.evaluate("() => { const s = document.getElementById('people'); return Math.max(...Array.from(s.querySelectorAll('*')).map(e => e.getBoundingClientRect().right)) - document.documentElement.clientWidth; }")
        check(wide <= 1, "on a phone the People section fits the screen's width, with an answer in it", wide)
        ctx.close()

        print("each person's page")
        for person in people:
            slug = person["slug"]
            ctx = b.new_context(viewport={"width": 1280, "height": 900})
            ctx.route(ENDPOINT, stand.handle)
            pg = ctx.new_page()
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(url + "people/%s/" % slug, wait_until="load")
            if slug in passages:
                pg.wait_for_selector("#model .quote-box form.ask", timeout=30000)
                box = pg.locator("#model .quote-box")
                tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
                stand.mode = "answer"
                a = ask(pg, box, tries[0])
                texts = [fold(q["text"]) for q in a["quotes"]]
                check(a["tier"] == "quoted" and texts and all(in_passages(slug, x) for x in texts) and not errors,
                      "people/%s/: under the answer, sentences from the person's passages" % slug, errors[:2] or a["said"])
                if box.get_attribute("data-model"):
                    check(a["state"] == "answered" and len(a["model"]) == 1 and MADE_UP not in box.inner_text(), "people/%s/: the model's answer is shown, without the sentence that rests on nothing" % slug, a["state"])
                    text = pg.inner_text("#model")
                    check("Switched on." in text and "it is not " + (person["name"].split()[0]) in text and "agreed to this" in text, "people/%s/: the page says the model is switched on, that it is not the person, and that the person agreed" % slug)
                    check(("a model that answers in the person's voice") in pg.inner_text(".agreed"), "people/%s/: the agreement at the top of the page covers the model" % slug)
                check(pg.locator('#model a[href*="newaxiomai"]').count() == 0, "people/%s/: no link to the other site" % slug)
                if shots:
                    pg.locator("#model").screenshot(path=os.path.join(shots, "page_%s.png" % slug))
            else:
                check(pg.locator(".quote-box").count() == 0, "people/%s/: no open paper, so no box" % slug)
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

        if real:
            print("one question to the real endpoint (it counts against this address's twenty for the day)")
            first = next(q for q in people if q["slug"] in passages)
            ctx = b.new_context(viewport={"width": 1280, "height": 900})
            pg = ctx.new_page()
            pg.goto(url + "people/%s/" % first["slug"], wait_until="load")
            pg.wait_for_selector("#model .quote-box form.ask", timeout=30000)
            box = pg.locator("#model .quote-box")
            tries = [t for t in (box.get_attribute("data-try") or "").split("|") if t]
            a = ask(pg, box, tries[0])
            print("     state: %s; %d sentence(s) shown; note: %s" % (a["state"], len(a["model"]), a["model_note"][:160]))
            for s in a["model"]:
                print("       [%s] %s" % (s["tier"], s["text"][:150]))
            check(a["state"] in ("answered", "refused", "capped"), "the real endpoint replied, and the page showed what it may (%s)" % a["state"], a["model_note"])
            if a["state"] == "answered":
                check(all(in_passages(first["slug"], s["words"]) for s in a["model"]), "every sentence shown rests on words that are in %s's passages" % first["slug"])
            if shots:
                pg.locator("#model").screenshot(path=os.path.join(shots, "real_%s.png" % first["slug"]))
            ctx.close()
        b.close()
    if server:
        server.shutdown()
    print("%s %d checks%s" % ("PASS" if not failed else "FAIL", passed + len(failed), "" if not failed else " (%d failed)" % len(failed)))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
