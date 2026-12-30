#!/usr/bin/env python3
"""The pages that keep the visitor's screen on (awake.js): do they hold the browser's screen wake lock?

    python test_awake.py        (needs playwright with chromium)

Serves this folder on this computer and opens the front page and the band's page: each must hold a screen wake
lock soon after it opens, take it again after it was let go, and do without it, with no error, in a browser that
has no such thing. No page is allowed to reach the relay (the sockets are stubbed).
"""
import functools
import http.server
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
PAGES = ["index.html", "music/listen.html"]
NO_SOCKETS = "window.WebSocket = class { constructor() { this.readyState = 3; } close() {} send() {} addEventListener() {} };"
NO_LOCK = "Object.defineProperty(Navigator.prototype, 'wakeLock', { get() { return undefined; }, configurable: true });"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


passed, failed = 0, []


def check(ok, what, got=None):
    global passed
    if ok:
        passed += 1
        print("  ok   %s" % what, flush=True)
    else:
        failed.append(what)
        print("  FAIL %s   <- %s" % (what, str(got)[:300]), flush=True)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(HERE)))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d/" % server.server_address[1]
STATE = "() => window.__awake ? { can: window.__awake.can, held: window.__awake.held, asked: window.__awake.asked, refused: window.__awake.refused } : null"

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chromium")      # the full browser, windowless: the small headless one has no wake lock
    for rel in PAGES:
        print(rel)
        text = (HERE / rel).read_text(encoding="utf-8")
        check("awake.js?v=" in text, "the page loads awake.js")
        ctx = browser.new_context()
        ctx.add_init_script(NO_SOCKETS)
        ctx.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
        page = ctx.new_page()
        # a windowless browser refuses the lock unless told otherwise; a browser with a window grants it to a page in front
        ctx.new_cdp_session(page).send("Browser.grantPermissions", {"permissions": ["wakeLockScreen"], "origin": base.rstrip("/")})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + rel, wait_until="domcontentloaded")
        page.wait_for_function("window.__awake && (window.__awake.held || window.__awake.refused)", timeout=20000)
        st = page.evaluate(STATE)
        check(st["can"] and st["held"] and not st["refused"], "it holds the screen awake soon after it opens", st)
        page.evaluate("() => window.__awake.release()")
        page.wait_for_function("!window.__awake.held", timeout=5000)
        page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function("window.__awake.held", timeout=5000)
        st = page.evaluate(STATE)
        check(st["held"] and st["asked"] == 2, "let go, it takes it again when the page comes back to the front", st)
        check(not [e for e in errors if "wake" in e.lower() or "awake" in e.lower()], "no error from it", errors[:2])
        ctx.close()

        ctx = browser.new_context()
        ctx.add_init_script(NO_SOCKETS)
        ctx.add_init_script(NO_LOCK)
        ctx.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + rel, wait_until="domcontentloaded")
        page.wait_for_function("window.__awake && true", timeout=20000)
        page.wait_for_timeout(500)
        st = page.evaluate(STATE)
        check(st["can"] is False and not st["held"] and not [e for e in errors if "wake" in e.lower()], "a browser without it: the page goes on, with no error", (st, errors[:2]))
        ctx.close()
    browser.close()
server.shutdown()
print("\n%s %d checks%s" % ("PASS" if not failed else "FAIL", passed, "" if not failed else ", %d failed: %s" % (len(failed), "; ".join(failed))))
sys.exit(1 if failed else 0)
