"""A camera's card is on the page only while a picture is arriving from it, and only then is it counted as live.

    python test_cameras.py

A camera's card reaches the page through the relay, which only passes on what the camera's computer says. The
picture itself is fetched by the browser from the address on the card. That address can be dead while the card is
still announced (a quick tunnel's address stops existing when the tunnel restarts), and a camera can be on with
nothing coming from it. A camera that is not being used must not put a black box on the page. This test serves the
site from this folder, stands in for the relay inside the browser (no network), and sends the page a camera card:

    1. dead address         no player is made, no card is in sight, "nobody is sharing" stays, 0 cameras live
    2. answers, no picture  the player asks out of sight; after ten seconds it is taken away; never a card in sight
    3. a picture arrives    the card comes into sight with its player, 1 camera live
    4. the picture stops    the card goes out of sight again and the count with it (the last frame is not left up)
    5. it comes back        at a new address, with a picture: in sight again
    6. the card leaves      the count goes with it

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


def camera(base):
    return {"ts": int(time.time() * 1000), "base": base, "owner": "Test",
            "cameras": [{"id": "one", "label": "Test camera", "model": "a test", "online": True, "since": int(time.time() * 1000) - 60000,
                         "viewers": None, "note": None, "recording": None,
                         "streams": {"hd": {"src": "one", "width": 640, "height": 360, "codec": "h264"}}}]}


def card(base):
    person = {"pseudonym": "test-cam", "tier": "camera", "device": "Test", "since": time.time() - 60, "kind": "camera",
              "name": "Test", "last": {"camera": camera(base)}}
    agg = {"t": "aggregate", "n": 0, "usable_n": 0, "cameras": 1, "scanners": 0, "rel_alpha_mean": None, "arousal_mean": None}
    return [{"t": "snapshot", "people": [person]}, agg]


def again(base):                                       # the card as the relay sends it every few seconds
    return dict(camera(base), t="camera", pseudonym="test-cam", kind="camera", tier="camera")


# what a visitor would see: a card counts as in sight only if it has a size and is not hidden
STATE = """() => { const c = document.querySelector('#live .card.camera'), e = document.getElementById('empty');
  const seen = el => { if (!el) return false; const r = el.getBoundingClientRect(), s = getComputedStyle(el);
                       return r.width > 40 && r.height > 40 && s.visibility !== 'hidden' && s.display !== 'none'; };
  return { card: !!c, inSight: seen(c), picture: c ? c.dataset.picture || '' : '', players: document.querySelectorAll('camera-stream').length,
    view: seen(c && c.querySelector('.cam-view')), black: [...document.querySelectorAll('#live .cam-view, #live .cam-off')].filter(seen).length,
    nobody: seen(e), live: document.getElementById('cams').textContent.trim() }; }"""

# every video says what window.__picture says: a picture that keeps coming, or none
PICTURE = """window.__picture = %s;
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get() { return window.__picture ? 4 : 0; } });
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { get() { return window.__picture ? performance.now() / 1000 : 0; }, set(v) {} });
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', { get() { return false; } });"""


def visit(browser, site, base, picture=False):
    """Open the home page with a stand-in relay that announces one camera at `base`. Returns the page and a way to tell it more."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.add_init_script(PICTURE % ("true" if picture else "false"))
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
    pg.wait_for_selector("#live .card.camera", state="attached", timeout=30000)
    pg.locator("#live").scroll_into_view_if_needed()
    return ctx, pg, tell


def main():
    site_srv, site = serve(ROOT)
    empty = os.path.join(ROOT, "trust")                # any folder: a computer that answers, and has no camera stream
    gate_srv, gate = serve(empty)
    gate2_srv, gate2 = serve(empty)
    with sync_playwright() as p:
        b = p.chromium.launch()

        print("1. an address that does not exist")
        ctx, pg, tell = visit(b, site, "https://camera-gateway.invalid")
        pg.wait_for_function("() => (document.querySelector('#live .card.camera') || {dataset: {}}).dataset.picture === 'none'", timeout=20000)
        s = pg.evaluate(STATE)
        check(s["players"] == 0 and not s["inSight"] and s["black"] == 0, "no player is made, and no card or black box is in sight", s)
        check(s["nobody"], "the page still says that nobody is sharing", s)
        check(s["live"] == "0", "the camera is not counted as live (the relay said 1)", s["live"])
        pg.wait_for_timeout(4000)
        tell(again("https://camera-gateway.invalid"))
        pg.wait_for_timeout(800)
        s2 = pg.evaluate(STATE)
        check(s2 == s, "the card being announced again changes nothing", s2)
        ctx.close()

        print("2. an address that answers and sends no picture")
        ctx, pg, tell = visit(b, site, gate)
        pg.wait_for_selector("camera-stream", state="attached", timeout=15000)
        s = pg.evaluate(STATE)
        check(s["players"] == 1 and not s["inSight"] and s["black"] == 0 and s["picture"] == "asking",
              "the player asks for the picture with its card still out of sight", s)
        check(s["live"] == "0" and s["nobody"], "meanwhile 0 cameras live, and nobody is sharing", s)
        pg.wait_for_function("() => document.querySelector('#live .card.camera').dataset.picture === 'none'", timeout=30000)
        s = pg.evaluate(STATE)
        check(s["players"] == 0 and not s["inSight"] and s["black"] == 0 and s["live"] == "0" and s["nobody"],
              "ten seconds of nothing: the player is taken away, and there was never a card in sight", s)
        ctx.close()

        print("3. a picture arrives")
        ctx, pg, tell = visit(b, site, gate, picture=True)
        pg.wait_for_function("() => document.querySelector('#live .card.camera').dataset.picture === 'arriving'", timeout=20000)
        s = pg.evaluate(STATE)
        check(s["inSight"] and s["view"] and s["players"] == 1, "the card comes into sight with its player", s)
        check(s["live"] == "1" and not s["nobody"], "1 camera live, and the page no longer says nobody is sharing", s)
        pg.locator("#live .card.camera .cam-view").scroll_into_view_if_needed()      # scrolled away, a player rests and is not watched
        pg.wait_for_timeout(13000)
        tell(again(gate))
        pg.wait_for_timeout(500)
        s = pg.evaluate(STATE)
        check(s["inSight"] and s["players"] == 1 and s["live"] == "1", "thirteen seconds on it is still there, and being announced again does not restart it", s)

        print("4. the picture stops")
        pg.evaluate("() => { window.__picture = false; }")
        pg.wait_for_function("() => document.querySelector('#live .card.camera').dataset.picture === 'none'", timeout=30000)
        s = pg.evaluate(STATE)
        check(not s["inSight"] and s["black"] == 0 and s["players"] == 0, "the card goes out of sight; its last frame is not left up", s)
        check(s["live"] == "0" and s["nobody"], "0 cameras live, and nobody is sharing again", s)

        print("5. it comes back at a new address")
        pg.evaluate("() => { window.__picture = true; }")
        tell(again(gate2))
        pg.wait_for_function("() => document.querySelector('#live .card.camera').dataset.picture === 'arriving'", timeout=20000)
        pg.locator("#live .card.camera .cam-view").scroll_into_view_if_needed()
        s = pg.evaluate(STATE)
        check(s["inSight"] and s["players"] == 1 and s["live"] == "1" and not s["nobody"], "the card is in sight again with its player, 1 camera live", s)

        print("6. the card leaves")
        tell({"t": "leave", "pseudonym": "test-cam"})
        tell({"t": "aggregate", "n": 0, "usable_n": 0, "cameras": 0, "scanners": 0, "rel_alpha_mean": None, "arousal_mean": None})
        pg.wait_for_function("() => !document.querySelector('#live .card.camera')", timeout=10000)
        s = pg.evaluate(STATE)
        check(not s["card"] and s["players"] == 0 and s["live"] == "0" and s["nobody"], "the card and its player go, and the count with them", s)
        ctx.close()
        b.close()
    for srv in (site_srv, gate_srv, gate2_srv):
        srv.shutdown()
    print("\n%s  %d of %d checks failed" % ("FAIL" if fails else "PASS", len(fails), count))
    for f in fails:
        print("  -", f)
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
