"""A camera card whose computer sends no picture says so, and is not counted as live.

    python test_cameras.py

A camera's card reaches the page through the relay, which only passes on what the camera's computer says. The
picture itself is fetched by the browser from the address on the card, and that address can be dead while the card
is still announced (a quick tunnel's address stops existing when the tunnel restarts). This test serves the site
from this folder, stands in for the relay inside the browser (no network), and sends the page a camera card three
ways: an address that does not exist, an address that answers but sends no picture, and a picture that arrives.

    1. dead address        no player is made, the card says the address does not answer, 0 cameras live
    2. answers, no picture the player is taken away after ten seconds, the card says so, 0 cameras live
    3. a picture arrives   the player stays, no such words, 1 camera live
    4. the card leaves     the count goes with it

Needs playwright (with its Chromium). Exit code 0 when every check passes.
"""
import functools
import http.server
import json
import os
import sys
import threading
import time

from playwright.sync_api import sync_playwright

sys.dont_write_bytecode = True
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = os.path.dirname(os.path.abspath(__file__))
RELAY = "wss://cyborg-collective-relay.onrender.com/live"
fails = []
count = 0


def check(ok, what, detail=""):
    global count
    count += 1
    print("  %s  %s%s" % ("ok  " if ok else "FAIL", what, "" if ok or detail in ("", None) else "   <- %s" % (detail,)))
    if not ok:
        fails.append(what)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve(folder):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=folder))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, "http://127.0.0.1:%d" % srv.server_address[1]


def card(base):
    cam = {"ts": int(time.time() * 1000), "base": base, "owner": "Test",
           "cameras": [{"id": "one", "label": "Test camera", "model": "a test", "online": True, "since": int(time.time() * 1000) - 60000,
                        "viewers": None, "note": None, "recording": None,
                        "streams": {"hd": {"src": "one", "width": 640, "height": 360, "codec": "h264"}}}]}
    person = {"pseudonym": "test-cam", "tier": "camera", "device": "Test", "since": time.time() - 60, "kind": "camera",
              "name": "Test", "last": {"camera": cam}}
    agg = {"t": "aggregate", "n": 0, "usable_n": 0, "cameras": 1, "scanners": 0, "rel_alpha_mean": None, "arousal_mean": None}
    return [{"t": "snapshot", "people": [person]}, agg]


STATE = """() => { const c = document.querySelector('#live .card.camera'); return {
  card: !!c, players: document.querySelectorAll('camera-stream').length,
  words: c ? (c.querySelector('.cam-silent') || {textContent: ''}).textContent : '',
  asking: c ? !!c.querySelector('.cam-off:not(.cam-silent)') : false,
  live: document.getElementById('cams').textContent.trim() }; }"""


def visit(browser, site, base, picture=False):
    """Open the home page with a stand-in relay that announces one camera at `base`. Returns the page and a way to tell it more."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    if picture:                                        # every video says it has a picture, as one that is playing would
        ctx.add_init_script("Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get() { return 4; } });")
    pg = ctx.new_page()
    socks = []                                         # the head's frame listens to the relay as well: every socket is told

    def relay(ws):
        socks.append(ws)
        for m in card(base):
            ws.send(json.dumps(m))

    def tell(message):
        for ws in socks:
            ws.send(json.dumps(message))
    pg.route_web_socket(RELAY, relay)
    pg.goto(site + "/", wait_until="domcontentloaded")
    pg.wait_for_selector("#live .card.camera", timeout=30000)
    pg.locator("#live .card.camera").scroll_into_view_if_needed()
    return ctx, pg, tell


def main():
    site_srv, site = serve(ROOT)
    empty = os.path.join(ROOT, "trust")                # any folder: a computer that answers, and has no camera stream
    gate_srv, gate = serve(empty)
    with sync_playwright() as p:
        b = p.chromium.launch()

        print("1. an address that does not exist")
        ctx, pg, tell = visit(b, site, "https://camera-gateway.invalid")
        pg.wait_for_function("() => document.querySelector('#live .cam-silent')", timeout=20000)
        s = pg.evaluate(STATE)
        check(s["players"] == 0 and "does not answer" in s["words"] and "camera-gateway.invalid" in s["words"],
              "no player is made, and the card says which address does not answer", s)
        check(s["live"] == "0", "the camera is not counted as live (the relay said 1)", s["live"])
        pg.wait_for_timeout(4000)
        again = dict(card("https://camera-gateway.invalid")[0]["people"][0]["last"]["camera"], t="camera", pseudonym="test-cam", kind="camera", tier="camera")
        tell(again)
        pg.wait_for_timeout(800)
        s2 = pg.evaluate(STATE)
        check(s2["players"] == 0 and s2["words"] == s["words"] and s2["live"] == "0", "the card being announced again changes nothing: still no player", s2)
        ctx.close()

        print("2. an address that answers and sends no picture")
        ctx, pg, tell = visit(b, site, gate)
        pg.wait_for_selector("camera-stream", timeout=15000)
        s = pg.evaluate(STATE)
        check(s["players"] == 1 and not s["words"] and s["live"] == "1", "at first the player is there and the camera counts: it is being asked", s)
        pg.wait_for_function("() => document.querySelector('#live .cam-silent')", timeout=30000)
        s = pg.evaluate(STATE)
        check(s["players"] == 0 and "answered but sent no picture" in s["words"], "ten seconds of nothing: the player is taken away and the card says so", s)
        check(s["live"] == "0", "and the camera is no longer counted as live", s["live"])
        ctx.close()

        print("3. a picture arrives")
        ctx, pg, tell = visit(b, site, gate, picture=True)
        pg.wait_for_selector("camera-stream", timeout=15000)
        pg.wait_for_timeout(14000)
        s = pg.evaluate(STATE)
        check(s["players"] == 1 and not s["words"] and s["live"] == "1", "after fourteen seconds the player is still there, no words over it, 1 camera live", s)

        print("4. the card leaves")
        tell({"t": "leave", "pseudonym": "test-cam"})
        tell({"t": "aggregate", "n": 0, "usable_n": 0, "cameras": 0, "scanners": 0, "rel_alpha_mean": None, "arousal_mean": None})
        pg.wait_for_function("() => !document.querySelector('#live .card.camera')", timeout=10000)
        s = pg.evaluate(STATE)
        check(not s["card"] and s["players"] == 0 and s["live"] == "0", "the card and its player go, and the count with them", s)
        ctx.close()
        b.close()
    site_srv.shutdown()
    gate_srv.shutdown()
    print("\n%s  %d of %d checks failed" % ("FAIL" if fails else "PASS", len(fails), count))
    for f in fails:
        print("  -", f)
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
