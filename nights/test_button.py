#!/usr/bin/env python3
"""The front page's button for the newest recorded night (nights/button.js), tried in a browser.

    python nights/test_button.py        (needs playwright with chromium)

Serves this site's folder on this computer, with the relay out of reach (sockets stubbed, other sites refused).
With scripts off the button is a link to the page of the night, right above "Live now". With scripts it plays
the night there: sound comes, the live band keeps quiet for as long as it plays (a tap elsewhere does not wake
it), the recording goes on from one part into the next, and pausing it lets the band go on.
"""
import functools
import http.server
import json
import os
import re
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

SITE = Path(__file__).resolve().parent.parent
NO_SOCKETS = "window.WebSocket = class { constructor() { this.readyState = 3; } close() {} send() {} addEventListener() {} };"
COUNT = "(() => { const A = window.Audio; window.__ears = []; window.Audio = function (...x) { const a = new A(...x); window.__ears.push(a); return a; }; window.Audio.prototype = A.prototype; })();"
LOUD = """async () => { const ear = (window.__ears || []).find((a) => !a.paused && a.currentTime > 0 && /\\.webm/.test(a.src)); if (!ear) return -1;
  const ctx = new AudioContext(); await ctx.resume(); const an = ctx.createAnalyser(); an.fftSize = 2048;
  ctx.createMediaElementSource(ear).connect(an); an.connect(ctx.destination); const buf = new Float32Array(an.fftSize); let most = 0;
  for (let i = 0; i < 12; i += 1) { await new Promise((r) => setTimeout(r, 100)); an.getFloatTimeDomainData(buf); let q = 0; for (const v of buf) q += v * v; most = Math.max(most, Math.sqrt(q / buf.length)); }
  return most; }"""
STATE = "() => ({ night: window.__nightButton ? { playing: window.__nightButton.playing, part: window.__nightButton.part, parts: window.__nightButton.parts } : null, band: window.__band ? window.__band.state.playing : null, yielding: !!window.__bandYield, text: document.getElementById('night-play').textContent, status: document.getElementById('listen-status').textContent })"


class Quiet(http.server.SimpleHTTPRequestHandler):
    """Answers range requests, as the site's host does: without them a browser cannot move about in a sound file."""
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".webm": "audio/webm"}

    def log_message(self, *a):
        pass

    def send_head(self):
        path = self.translate_path(self.path)
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", (self.headers.get("Range") or "").strip())
        if not m or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        first = int(m.group(1))
        last = min(size - 1, int(m.group(2))) if m.group(2) else size - 1
        if first > last:
            self.send_error(416)
            return None
        f = open(path, "rb")
        f.seek(first)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", "bytes %d-%d/%d" % (first, last, size))
        self.send_header("Content-Length", str(last - first + 1))
        self.end_headers()
        self._left = last - first + 1
        return f

    def copyfile(self, source, outputfile):
        left = getattr(self, "_left", None)
        if left is None:
            return super().copyfile(source, outputfile)
        self._left = None
        while left > 0:
            chunk = source.read(min(65536, left))
            if not chunk:
                break
            outputfile.write(chunk)
            left -= len(chunk)


passed, failed = 0, []


def check(ok, what, got=None):
    global passed
    if ok:
        passed += 1
        print("  ok   %s" % what, flush=True)
    else:
        failed.append(what)
        print("  FAIL %s   <- %s" % (what, str(got)[:400]), flush=True)


record = json.loads((SITE / "nights" / "nights.json").read_text(encoding="utf-8"))
night = max(record["nights"], key=lambda n: n["began"])
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d/" % server.server_address[1]

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])

    print("with scripts off")
    ctx = browser.new_context(java_script_enabled=False, viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
    page.goto(base, wait_until="domcontentloaded")
    link = page.locator("#night-play")
    check(link.count() == 1 and link.is_visible() and link.get_attribute("href") == "nights/", "the button is a plain link to the page of the night")
    where = page.evaluate("() => { const a = document.getElementById('night-play').getBoundingClientRect(), h = document.querySelector('#live h2').getBoundingClientRect(); return [a.bottom, h.top, h.top - a.bottom]; }")
    check(0 <= where[2] < 60, "it stands right above “Live now”", where)
    said = page.locator(".night-bar").inner_text()
    check(all(n in said for n in night["names"]) and (SITE / "nights" / night["parts"][0]["file"]).exists() and link.get_attribute("data-first") == "nights/" + night["parts"][0]["file"],
          "it names the people of the newest night and points at its first part", said)
    ctx.close()

    print("with scripts")
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.add_init_script(NO_SOCKETS)
    ctx.add_init_script(COUNT)
    page = ctx.new_page()
    errors, asked = [], []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    page.on("request", lambda r: asked.append(r.url))
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
    page.goto(base, wait_until="domcontentloaded")
    page.wait_for_function("window.__band && window.__band.state.playing && window.__nightButton", timeout=60000)
    st = page.evaluate(STATE)
    check(st["band"] is True and st["night"]["playing"] is False and st["text"].startswith("▶ hear the night of"), "on arrival the band plays and the night waits to be asked", st)
    check(not [u for u in asked if u.endswith(".webm")], "no recording is fetched before the button is pressed")

    page.locator("#night-play").click()
    page.wait_for_function("window.__nightButton.playing && (window.__ears || []).some((a) => a.currentTime > 1.5)", timeout=30000)
    st = page.evaluate(STATE)
    check(st["night"]["playing"] and st["band"] is False and st["yielding"], "pressed, the night plays and the band is quiet", st)
    check("quiet while the recorded night plays" in st["status"], "the band's line says why it is quiet", st["status"])
    check(st["text"].startswith("❚❚ pause the night of") and (" am" in st["text"] or " pm" in st["text"]), "the button turns into pause, with the night's own clock", st["text"])
    loud = page.evaluate(LOUD)
    check(loud > 0.01, "there is sound in what plays (level %.3f)" % loud, loud)
    page.mouse.click(640, 700)                    # a tap elsewhere would have started the band
    page.keyboard.press("ArrowDown")
    page.wait_for_timeout(1500)
    st = page.evaluate(STATE)
    check(st["night"]["playing"] and st["band"] is False, "a tap or a key elsewhere does not wake the band meanwhile", st)

    if len(night["parts"]) > 1:
        page.wait_for_function("window.__nightButton.parts > 1", timeout=10000)
        page.evaluate("() => { const ear = window.__ears.find((a) => /\\.webm/.test(a.src)); ear.currentTime = ear.duration - 2; }")
        page.wait_for_function("window.__nightButton.part === 1 && window.__nightButton.playing && window.__ears.some((a) => /0002\\.webm/.test(a.src) && a.currentTime > 0.5)", timeout=40000)
        st = page.evaluate(STATE)
        check(st["night"]["part"] == 1 and st["band"] is False, "at a part's end the night goes on into the next by itself", st)

    page.locator("#night-play").click()
    page.wait_for_function("!window.__nightButton.playing && window.__band.state.playing", timeout=20000)
    st = page.evaluate(STATE)
    check(st["band"] is True and not st["yielding"] and st["text"].startswith("▶ the night of"), "paused, the band goes on, and the button offers the night again from where it stopped", st)
    other = [u for u in asked if not u.startswith(base)]
    check(not [e for e in errors if "night" in e.lower()], "no error from the button", errors[:3])
    ctx.close()
    browser.close()
server.shutdown()
print("\n%s %d checks%s" % ("PASS" if not failed else "FAIL", passed, "" if not failed else ", %d failed: %s" % (len(failed), "; ".join(failed))))
sys.exit(1 if failed else 0)
