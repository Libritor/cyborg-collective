"""The People section of the home page, and the chat with a model of each person: do they do what they say?

    python test_ask.py [URL] [--shots FOLDER] [--real]

Without a URL the repository this file sits in is served on a free local port; give https://6ense.com/ to check
what is published.

The replies come from one endpoint on another site. So that this test neither spends that endpoint's daily
allowance nor depends on it, the endpoint is STOOD IN FOR here: the browser's request to it is answered by this
file. Its reply has two paragraphs: a greeting, two sentences the passages bear out, a question back, and also
things that must not be shown (a sentence whose source is made up, one with a number of its own, an opinion).
What is checked is what the PAGE does with that. `--real` adds one message to the real endpoint at the end (it
answers only pages on its allowed origins, so only with the published site's URL).

  * the home page has the People section above the record, with a card for each person in people/index.json: the
    picture, the name as a link to the person's page, and a chat;
  * each chat OPENS with a reply by the person's model that was written ahead of time and is kept with the page
    (people/<slug>/first.json): it is shown as the model's, with the day it was written and the words it was written
    to, every sentence of it is in that file and its citations are words of the person's passages, and showing it
    sends nothing to anyone. On the home page its citations are folded under their heading and open at a click on
    a number; on the person's page they are open;
  * a message is answered with a reply in paragraphs, small numbers in it, and UNDER it the citations those numbers
    lead to: each with the paper, year and page, a link, and words that are in that person's passages. The things
    that must not be shown are not on the page, and it says how many were left out;
  * what is sent is the message, the person's name, notes and samples of how the person writes, the last turns of
    this chat, and passages of that person's papers: nothing else, no cookie, no e-mail address, to one address only;
  * a message is sent with the turns before it (the opening is one), and a second with the first and its reply;
    another person's chat is not sent with either. A message that names no subject and only points back ("Why?",
    "the first one") is sent with the passages the reply before it was written from;
  * the picture that answers turns into dots while it does, and is the photograph again afterwards;
  * "Are you an AI?" is answered by the page, without any model: it is a model, not the person;
  * when the day's replies are spent, or the endpoint cannot be reached, or nothing it wrote holds, the papers' own
    sentences are shown and the page says why;
  * no link leads to the other site; with scripts off there is no chat, and the cards and the papers still stand;
  * the same chat is on each person's page, which says what it is, whose writing the style is taken from, and that
    the person agreed.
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


HELD = ["Thank you for asking!", "In the papers it is put much like this.", "And elsewhere it is put another way.", "Would you like to hear more?"]
NEVER = ["This was made up and rests on nothing.", "It happened exactly 987654 times.", "I believe your question is the best one."]


# In the page: nothing may be opened. In a picture's frame: what it is told, and what it did about it (read just after
# its own code has dealt with the message). Kept as a list, so that a slow machine cannot miss it.
HEAR = """
window.__opened = []; window.open = function (u) { window.__opened.push(String(u)); return null; };
window.__heard = [];
addEventListener('message', function (e) {
  if (!e.data || !e.data.avatar) return;
  setTimeout(function () { var s = window.__avatar && window.__avatar.state; window.__heard.push([e.data.avatar, !!e.data.on, s ? !!s.dots : null, s ? s.toSpeak : null]); }, 0);
});
"""


class StandIn:
    """Answers the page's request to the endpoint. mode: "reply" (see the top of this file), "none" (a reply of which
    nothing holds), "cap" (the day's replies are spent), "down" (the request fails). It waits until let go when held."""

    def __init__(self):
        self.mode, self.posts = "reply", []

    def handle(self, route):
        req = route.request
        cors = {"Access-Control-Allow-Origin": req.headers.get("origin") or "*", "Vary": "Origin"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=dict(cors, **{"Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type"}))
        try:
            body = json.loads(req.post_data or "{}")
        except ValueError:
            body = {}
        self.posts.append({"body": body, "headers": dict(req.headers)})
        if self.mode == "down":
            return route.abort()
        if self.mode == "cap":
            return route.fulfill(status=429, headers=cors, content_type="application/json",
                                 body=json.dumps({"ok": False, "rate_limited": True, "why": "visitor", "retry_after": 3600, "cap": {"limit": 20, "used": 20}}))
        texts = [p.get("text") or "" for p in body.get("passages") or []]
        last = len(texts)
        true = lambda n, a, b: [{"n": n, "words": texts[n - 1][a:b]}]
        bad = [{"p": 0, "text": NEVER[0], "kind": "said", "cites": [{"n": 1, "words": "words that stand in no passage of any paper at all"}]},
               {"p": 1, "text": NEVER[1], "kind": "said", "cites": true(1, 0, 90)},
               {"p": 1, "text": NEVER[2], "kind": "talk", "cites": []}]
        good = [{"p": 0, "text": HELD[0], "kind": "talk", "cites": []}, {"p": 0, "text": HELD[1], "kind": "said", "cites": true(1, 0, 120)}, bad[0],
                {"p": 1, "text": HELD[2], "kind": "said", "cites": true(last, 10, 130)}, bad[1], bad[2], {"p": 1, "text": HELD[3], "kind": "talk", "cites": []}]
        out = {"ok": True, "format": "reply", "tier": "answered", "left_out": 1, "model": "stand-in", "cap": {"limit": 20, "used": 1},
               "reply": bad if self.mode == "none" else good}
        return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(out))


def say(pg, box, message):
    """Write one message and wait for what comes of it; returns it as the page shows it."""
    before = box.get_attribute("data-answered") or "0"
    box.locator("form.ask input").fill(message)
    box.locator("form.ask button").click()
    pg.wait_for_function("([b, n]) => (b.dataset.answered || '0') !== n && !b.querySelector('form.ask button').disabled", arg=[box.element_handle(), before], timeout=90000)
    art = box.locator(".answer").last
    return art.evaluate("""(a) => {
        const own = (e) => Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
        const top = (e) => e ? Math.round(e.getBoundingClientRect().top) : null;
        return {
            state: a.dataset.state, asked: a.querySelector('.asked').textContent, text: a.innerText,
            who: (a.querySelector('.reply .who') || {}).textContent || '',
            paragraphs: Array.from(a.querySelectorAll('.reply .prose')).map(p => Array.from(p.querySelectorAll('span')).map(s => [s.className, s.textContent])),
            refs: Array.from(a.querySelectorAll('.reply sup a')).map(x => [x.textContent, x.getAttribute('href')]),
            citations: Array.from(a.querySelectorAll('.citations li')).map(li => ({id: li.id, link: (li.querySelector('a') || {}).href || '', label: (li.querySelector('a') || {}).textContent || '',
                                                                                 words: Array.from(li.querySelectorAll('blockquote')).map(b => b.textContent)})),
            // the reply reads as paragraphs: sentences run on, and a small number stands on the line its sentence ends on
            runs: Array.from(a.querySelectorAll('.reply .prose span')).every(x => getComputedStyle(x).display === 'inline')
                  && Array.from(a.querySelectorAll('.reply .prose sup')).every(x => { const r = x.previousElementSibling.getClientRects(), l = r[r.length - 1], t = x.getBoundingClientRect();
                                                                                     return t.top < l.bottom && t.bottom > l.top && t.left >= l.right - 2; }),
            plain: getComputedStyle(a).borderLeftWidth === '0px' && getComputedStyle(a).borderRadius === '0px',
            under: top(a.querySelector('.citations')) > top(a.querySelector('.reply')),
            quotes: Array.from(a.querySelectorAll('blockquote.quoted')).map(own), said: a.querySelector(':scope > p.said') ? a.querySelector(':scope > p.said').innerText : '',
            notes: Array.from(a.querySelectorAll(':scope > p.status')).map(p => p.textContent).join(' ') }; }""")


def opening_of(pg, box):
    """The reply the chat opened with, as the page shows it, or None when it opened with nothing."""
    box.scroll_into_view_if_needed()
    pg.wait_for_function("(b) => b.dataset.opened", arg=box.element_handle(), timeout=30000)
    if box.get_attribute("data-opened") != "1":
        return None
    return box.locator(".answer.first").evaluate("""(a) => { const c = a.querySelector('.citations'); return {
        leads: a === a.parentElement.firstElementChild, asked: !!a.querySelector('.asked'), who: (a.querySelector('.reply .who') || {}).textContent || '',
        sentences: Array.from(a.querySelectorAll('.reply .prose span')).map(s => s.textContent),
        refs: Array.from(a.querySelectorAll('.reply sup a')).map(x => x.getAttribute('href').slice(1)),
        citations: Array.from(a.querySelectorAll('.citations li')).map(li => ({id: li.id, link: (li.querySelector('a') || {}).href || '', words: Array.from(li.querySelectorAll('blockquote')).map(b => b.textContent)})),
        folded: !!c && c.tagName === 'DETAILS' && !c.open, open: !!c && (c.tagName !== 'DETAILS' || c.open),
        note: (a.querySelector(':scope > p.made') || {}).textContent || '' }; }""")


def quiet_relay(pg):
    """Nobody is sharing while this test runs: the relay is stood in for, so that what the page asks for does not
    depend on who happens to be live (a camera's card makes the page ask that camera's computer)."""
    def relay(ws):
        ws.send(json.dumps({"t": "snapshot", "people": []}))
        ws.send(json.dumps({"t": "aggregate", "n": 0, "usable_n": 0, "cameras": 0, "scanners": 0, "rel_alpha_mean": None, "arousal_mean": None}))
    pg.route_web_socket(re.compile(r"^wss://[^/]*onrender\.com/"), relay)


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
    files, passages, firsts = {}, {}, {}
    for person in people:
        try:
            files[person["slug"]] = json.loads(get(url + "people/%s/passages.json" % person["slug"]))
            passages[person["slug"]] = [fold(p["text"]).lower() for p in files[person["slug"]]["passages"]]
        except Exception:  # noqa: BLE001  (a person with no open paper has no passages and no chat)
            pass
        try:
            firsts[person["slug"]] = json.loads(get(url + "people/%s/first.json" % person["slug"]))
        except Exception:  # noqa: BLE001  (no opening reply is kept for this person: the chat starts empty)
            pass
    MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

    def check_opening(slug, name, where, o, folded):
        """The chat's opening against the file it comes from. Returns it as a turn of the chat ({q, a}), or None."""
        f = firsts.get(slug)
        if not f:
            check(o is None, "%s: no opening reply is kept, and the chat starts empty" % where)
            return None
        y, m, d = f["made"].split("-")
        kept = [fold(x["text"]) for x in f["reply"]]
        check(o is not None and o["leads"] and not o["asked"] and o["who"] == "a model of " + name, "%s: the chat opens with a reply, headed as the model's, with no message above it" % where, o and (o["leads"], o["asked"], o["who"]))
        if o is None:
            return None
        check([fold(t) for t in o["sentences"]] == kept and len(kept) >= 3, "%s: every sentence of the opening is in first.json, in its order (%d)" % (where, len(kept)), o["sentences"][:2])
        check(o["citations"] and o["refs"] and set(o["refs"]) == {c["id"] for c in o["citations"]} and all(c["link"].startswith("https://") and c["words"] and all(inside(slug, bare(w)) for w in c["words"]) for c in o["citations"]),
              "%s: its numbers lead to citations, each with a link and words that are in the person's passages (%d)" % (where, len(o["citations"])), o["citations"][:1])
        check("written ahead of time on %d %s %s" % (int(d), MONTHS[int(m) - 1], y) in o["note"] and f["question"] in o["note"] and "sends nothing" in o["note"] and "not by " in o["note"],
              "%s: it says it was written ahead of time, on which day and to which words, by a model and not by the person" % where, o["note"])
        check(o["folded"] if folded else o["open"], "%s: its citations are %s" % (where, "folded under their heading" if folded else "open under it"), (o["folded"], o["open"]))
        return {"q": f["question"], "a": " ".join(o["sentences"])}
    inside = lambda slug, text: any(fold(text).lower() in p for p in passages[slug])
    bare = lambda quoted: re.sub(r'^["“]|["”]$', "", quoted.strip())
    first_try = lambda box: [t for t in (box.get_attribute("data-try") or "").split("|") if t]

    def check_reply(slug, where, a):
        check(a["state"] == "answered" and [[t for _, t in p] for p in a["paragraphs"]] == [HELD[:2], HELD[2:]],
              "%s: the reply is shown as two paragraphs, holding what the passages bear out and what states nothing" % where, (a["state"], a["paragraphs"]))
        check(a["runs"] and a["plain"], "%s: it reads as paragraphs (sentences run on, the numbers stand on their lines), in the chat and in no box of its own" % where, (a["runs"], a["plain"]))
        check(not any(x in a["text"] for x in NEVER) and "987654" not in a["text"], "%s: the made-up source, the number of its own and the opinion are not on the page" % where)
        check("4 sentences did not pass the checks and were left out" in a["notes"] and "not by " in a["notes"], "%s: it says how many were left out (one by the endpoint, three here), and that a model wrote it" % where, a["notes"])
        check(a["under"] and len(a["citations"]) == 2 and [r[0] for r in a["refs"]] == ["1", "2"] and [r[1][1:] for r in a["refs"]] == [c["id"] for c in a["citations"]],
              "%s: the citations stand under the reply, and the small numbers in it lead to them" % where, (a["refs"], [c["id"] for c in a["citations"]]))
        check(all(c["link"].startswith("https://") and re.search(r"\(\d{4}\), p\. \d+", c["label"]) and c["words"] and all(inside(slug, bare(w)) for w in c["words"]) for c in a["citations"]),
              "%s: each citation names the paper, year and page, with a link and words that are in the person's passages" % where, a["citations"])

    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required",
                                    "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"])
        print("home: the People section")
        stand = StandIn()
        ctx = b.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(HEAR)
        ctx.route(ENDPOINT, stand.handle)
        pg = ctx.new_page()
        quiet_relay(pg)
        errors, sent = [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        tops = pg.evaluate("() => ['people', 'record'].map(i => document.getElementById(i).getBoundingClientRect().top + scrollY)")
        check(tops[0] < tops[1], "the People section stands above the record (%d px against %d px down the page)" % tuple(tops))
        check(pg.locator("#people .person-card").count() == len(people) and pg.locator("#people a.door.person").count() == len(people), "a card for each person in the list")
        for person in people:
            card = pg.locator('#people .person-card:has(a[href="people/%s/"])' % person["slug"])
            has = person["slug"] in passages
            check(card.count() == 1 and card.locator("b").first.inner_text().strip() == person["name"] and card.locator(".pc-pic img, .pc-pic svg").count() == 1
                  and card.locator(".quote-box form.ask").count() == (1 if has else 0), "%s: picture, name, and %s" % (person["name"], "a chat" if has else "no chat (no open paper)"))
        pg.locator("#people").scroll_into_view_if_needed()
        try:
            pg.wait_for_function("() => document.querySelectorAll('#people .pc-pic.turning').length === document.querySelectorAll('#people .pc-pic[data-live]').length", timeout=60000)
        except Exception:  # noqa: BLE001
            pass
        turning = pg.locator("#people .pc-pic.turning").count()
        check(turning == pg.locator("#people .pc-pic[data-live]").count() and turning >= 1, "the pictures turn in place once the section is in sight (%d)" % turning)
        pg.on("request", lambda r: sent.append(r.url))            # from here on, anything the page asks for is noted
        on = 0
        for person in people:
            slug, name = person["slug"], person["name"]
            if slug not in passages:
                continue
            card = '#people .person-card:has(a[href="people/%s/"])' % slug
            box = pg.locator(card + " .quote-box")
            at = box.get_attribute("data-model")
            check(at == ENDPOINT, "%s: the model is on, and the chat sends to the one endpoint" % slug, at)
            on += at == ENDPOINT
            tries = first_try(box)
            check(len(tries) >= 1 and box.locator(".tries button").count() == min(3, len(tries)), "%s: there are messages to try" % slug, tries)
            try:
                pg.wait_for_function("(e) => e.textContent.length > 20", arg=box.locator(".voice-from").element_handle(), timeout=20000)
            except Exception:  # noqa: BLE001
                pass
            told = box.locator(".sends").inner_text()
            check(("a model of " + name) in box.locator(".model-label").first.inner_text() and "not " in told and "keep none of it" in told and files[slug]["voice"]["from"] in told,
                  "%s: it says it is a model, where a message goes, and whose way of writing it has" % slug, told)
            # what the chat opens with: written ahead of time, and nothing is sent to show it
            n0 = len(stand.posts)
            opened = check_opening(slug, name, slug, opening_of(pg, box), folded=True)
            check(len(stand.posts) == n0, "%s: the opening was shown without anything being sent" % slug, len(stand.posts) - n0)
            if opened:
                box.locator(".answer.first .reply sup a").first.click()
                check(box.locator(".answer.first details.citations").evaluate("d => d.open"), "%s: a click on one of its numbers opens the citations" % slug)
            before = [opened] if opened else []
            # a message
            stand.mode, n0 = "reply", len(stand.posts)
            frame = pg.locator(card + " .pc-pic iframe").element_handle().content_frame()
            frame.evaluate("window.__heard.length = 0")
            a = say(pg, box, tries[0])
            try:
                frame.wait_for_function("() => window.__heard.some(h => h[0] === 'dots' && h[1] && h[2]) && window.__heard.some(h => h[0] === 'speak' && h[1] && h[3] === 1)", timeout=15000)
                speaking = True
            except Exception:  # noqa: BLE001
                speaking = frame.evaluate("window.__heard")
            check(a["asked"] == tries[0] and a["who"] == "a model of " + name, "%s: the message stands in the chat, and the reply says whose model it is" % slug, (a["asked"], a["who"]))
            check_reply(slug, slug, a)
            check(speaking is True, "%s: while it answers, the picture turns into dots, and they move" % slug, speaking)
            body = stand.posts[n0]["body"] if len(stand.posts) > n0 else {}
            check(len(stand.posts) == n0 + 1 and set(body) == {"format", "name", "short", "question", "voice", "earlier", "passages"} and body["format"] == "reply"
                  and body["name"] == name and body["question"] == tries[0] and body["earlier"] == before,
                  "%s: one request, holding the message, the opening before it, and what it is to be answered from, and nothing else" % slug, (sorted(body), body.get("earlier")))
            check(set(body["voice"]) == {"notes", "samples"} and body["voice"]["notes"] == files[slug]["voice"]["notes"] and len(body["voice"]["samples"]) >= 3
                  and all(inside(slug, x) for x in body["voice"]["samples"]), "%s: with notes on how the person writes, and samples that are in the person's passages" % slug)
            check(1 <= len(body["passages"]) <= 6 and all(set(x) == {"title", "year", "loc", "by", "text"} and inside(slug, x["text"]) for x in body["passages"]),
                  "%s: and passages of the person's own papers (%d)" % (slug, len(body["passages"])))
            heads = {k.lower(): v for k, v in stand.posts[n0]["headers"].items()}
            check("cookie" not in heads and not heads.get("referer") and not re.search(r"[\w.+-]+@[\w-]+\.\w", json.dumps(body)), "%s: no cookie, no referrer and no e-mail address goes with it" % slug)
            # a second one, in the same chat
            written_from = [x["text"] for x in body["passages"]]
            a = say(pg, box, "Why?")
            body = stand.posts[-1]["body"]
            check([x["text"] for x in body["passages"]] == written_from, "%s: a message that only points back (\"Why?\") is sent with the passages the reply before it was written from" % slug)
            check(body["question"] == "Why?" and body["earlier"] == before + [{"q": tries[0], "a": " ".join(HELD)}] and a["state"] == "answered",
                  "%s: the next message is sent with the turns before it and the reply as it was shown, and nothing of another chat" % slug, body.get("earlier"))
            ids = box.locator(".citations li").evaluate_all("l => l.map(x => x.id)")
            check(box.locator(".answer").count() == 2 + len(before) and box.locator(".answer .asked").first.inner_text() == tries[0] and len(set(ids)) == len(ids) == 4 + box.locator(".answer.first .citations li").count(),
                  "%s: the chat keeps its order, and every citation has an address of its own" % slug, ids)
            # what it is
            n1 = len(stand.posts)
            a = say(pg, box, "Are you an AI?")
            check(a["state"] == "disclosure" and ("This is a model of %s, not %s" % (name, name)) in a["said"] and len(stand.posts) == n1, "%s: asked what it is, the page says so itself, and no model is asked" % slug, a["said"])
            # a hello
            a = say(pg, box, "Hello!")
            intro = {x["id"]: fold(x["text"]) for x in files[slug]["passages"] if x["id"] in files[slug]["intro"]}
            check(a["state"] == "answered" and all(fold(x["text"]) in intro.values() for x in stand.posts[-1]["body"]["passages"]), "%s: a hello is sent with the opening passages of the person's papers" % slug)
            # when there is no reply to show
            for mode, state, words in (("none", "dropped", "not borne out"), ("cap", "capped", "as many replies"), ("down", "unreachable", "could not be reached")):
                stand.mode = mode
                a = say(pg, box, tries[0])
                check(a["state"] == state and words in a["notes"] and a["quotes"] and all(inside(slug, q) for q in a["quotes"]) and not a["paragraphs"] and not any(x in a["text"] for x in NEVER),
                      "%s: %s: the papers' own sentences are shown, word for word, and the page says why" % (slug, {"none": "nothing the model wrote holds", "cap": "the day's replies are spent", "down": "the endpoint cannot be reached"}[mode]),
                      (a["state"], a["notes"][:120], a["quotes"][:1]))
            stand.mode = "reply"
            try:
                frame.wait_for_function("() => { const h = window.__heard, last = h[h.length - 1]; return last && !last[1] && !window.__avatar.state.dots && window.__avatar.state.toSpeak === 0; }", timeout=30000)
                back = True
            except Exception:  # noqa: BLE001
                back = False
            others = [f for f in pg.frames if "avatar/?who=" in f.url and f != frame]
            check(all(not f.evaluate("window.__avatar.state.dots") for f in others), "%s: the other people's pictures did not turn into dots" % slug)
            check(back, "%s: afterwards the picture is the photograph again" % slug)
        away = sorted({u.split("?")[0] for u in sent if not u.startswith(url) and not u.startswith("data:") and not u.startswith("blob:") and "onrender.com" not in u})
        check(away == [ENDPOINT], "through all of it the page reached no other site than the one endpoint", away)
        check(on == len(passages) and pg.evaluate("window.__opened.length") == 0 and pg.locator('#people a[href*="newaxiomai"]').count() == 0, "the model is on for everyone with papers; no window was opened and no link leads to the other site")
        if shots:
            pg.locator("#people").screenshot(path=os.path.join(shots, "home_people.png"))
        check(not errors, "no script error on the home page", errors[:2])
        ctx.close()
        # a phone, with a reply in the chat
        ctx = b.new_context(viewport={"width": 390, "height": 800})
        ctx.route(ENDPOINT, stand.handle)
        pg = ctx.new_page()
        quiet_relay(pg)
        pg.goto(url, wait_until="load")
        pg.wait_for_selector("#people .quote-box form.ask", timeout=30000)
        box = pg.locator("#people .quote-box").first
        opening_of(pg, box)
        say(pg, box, first_try(box)[0])
        wide = pg.evaluate("() => Math.max(...Array.from(document.getElementById('people').querySelectorAll('*')).map(e => e.getBoundingClientRect().right)) - document.documentElement.clientWidth")
        check(wide <= 1, "on a phone the People section fits the screen's width, with a reply in it", wide)
        if shots:
            pg.locator("#people .person-card").first.screenshot(path=os.path.join(shots, "phone_card.png"))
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
                n0 = len(stand.posts)
                check_opening(slug, person["name"], "people/%s/" % slug, opening_of(pg, box), folded=False)
                check(len(stand.posts) == n0, "people/%s/: the opening was shown without anything being sent" % slug)
                a = say(pg, box, first_try(box)[0])
                check_reply(slug, "people/%s/" % slug, a)
                text = pg.inner_text("#model")
                check("Switched on." in text and "it is not " + person["name"].split()[0] in text and "agreed to this" in text and files[slug]["voice"]["from"] in text,
                      "people/%s/: the page says the model is on, that it is not the person, whose writing the style is taken from, and that the person agreed" % slug)
                check("voice and way of writing" in pg.inner_text(".agreed"), "people/%s/: the agreement at the top of the page covers the way of writing" % slug)
                check(pg.locator('#model a[href*="newaxiomai"]').count() == 0 and not errors, "people/%s/: no link to the other site, and no script error" % slug, errors[:2])
                if shots:
                    pg.locator("#model .quote-box").screenshot(path=os.path.join(shots, "page_%s.png" % slug))
            else:
                check(pg.locator(".quote-box").count() == 0, "people/%s/: no open paper, so no chat" % slug)
            ctx.close()

        print("scripts off")
        ctx = b.new_context(java_script_enabled=False, viewport={"width": 1280, "height": 900})
        pg = ctx.new_page()
        pg.goto(url, wait_until="load")
        check(pg.locator("#people a.door.person").count() == len(people) and pg.locator("#people .quote-box:visible").count() == 0 and pg.locator("#people .pc-pic img:visible").count() >= 1,
              "home: the cards and their pictures stand, and no chat that could do nothing")
        for person in people:
            if person["slug"] in passages:
                pg.goto(url + "people/%s/" % person["slug"], wait_until="load")
                check(pg.locator(".quote-box:visible").count() == 0 and pg.locator("ol.reading li").count() >= 1, "people/%s/: no chat, and the papers are listed" % person["slug"])
        ctx.close()

        if real:
            print("one message to the real endpoint (it counts against this address's twenty for the day)")
            ctx = b.new_context(viewport={"width": 1280, "height": 1000})
            pg = ctx.new_page()
            pg.goto(url, wait_until="load")
            slug = next(q["slug"] for q in people if q["slug"] in passages)
            box = pg.locator('#people .person-card:has(a[href="people/%s/"]) .quote-box' % slug)
            box.locator("form.ask").wait_for(timeout=30000)
            a = say(pg, box, first_try(box)[0])
            print("     state: %s | %s" % (a["state"], a["notes"][:150]))
            for para in a["paragraphs"]:
                print("       " + " ".join(t for _, t in para))
            for c in a["citations"]:
                print("       - %s: %s" % (c["label"][:80], c["words"][0][:80]))
            check(a["state"] == "answered" and a["paragraphs"] and a["citations"], "the real endpoint wrote a reply, and the page shows it with its citations", (a["state"], a["notes"]))
            check(all(inside(slug, bare(w)) for c in a["citations"] for w in c["words"]), "every run of words cited is in %s's passages" % slug)
            if shots:
                box.locator("xpath=ancestor::article[contains(@class,'person-card')]").screenshot(path=os.path.join(shots, "real_%s.png" % slug))
            ctx.close()
        b.close()
    if server:
        server.shutdown()
    print("%s %d checks%s" % ("PASS" if not failed else "FAIL", passed + len(failed), "" if not failed else " (%d failed)" % len(failed)))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
