"""Browser check of the choir on the home page: several people sharing at once, each with five voices of their own.

    python music/test_choir_page.py [FOLDER]      -> "PASS <n> checks", exit 0

It serves this repository to itself, opens the home page in Chromium (playwright), and imitates live sharers by
handing frames to the page's own relay object; nothing is sent to any server. With FOLDER, a screenshot is saved.

What it shows: one person alone plays as before (one Muse Harmony, the choir silent); when two more arrive the
choir takes over (each a singer, the one head made of their average silent), the panel and the note say so; when
they leave, the one head sounds again. And in the other music (the chains) the choir never sounds.
"""
import functools
import http.server
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
if OUT:
    OUT.mkdir(parents=True, exist_ok=True)

checks, failures = 0, []


def check(ok, label, detail=""):
    global checks
    checks += 1
    print("  %s %s%s" % ("ok  " if ok else "FAIL", label, ("   <- " + str(detail)[:400]) if (detail and not ok) else ""), flush=True)
    if not ok:
        failures.append(label)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = "http://127.0.0.1:%d/" % server.server_address[1]

# pretend people: every half second each hands the page a contact frame and a band-power frame, as a headband does
FEED = """(people) => {
  window.__pretend = window.__pretend || {};
  for (const p of people) {
    if (window.__pretend[p.who]) continue;
    let k = 0;
    const feed = () => {
      const r = window.__band.relay;
      r.ingest({ t: 'quality', pseudonym: p.who, playable: true, name: p.name, hsi: { TP9: 1, AF7: 1, AF8: 1, TP10: 1 } });
      k += 1;
      const w = Math.min(1, k / 40) * (p.drift || 0);          // over twenty seconds: delta up, alpha down
      const row = { delta: 0.2 + 0.4 * w, theta: 0.12, alpha: 0.4 - 0.3 * w, beta: 0.2 - 0.08 * w, gamma: 0.08 - 0.02 * w };
      r.ingest({ t: 'bands', pseudonym: p.who, rel: { TP9: row, AF7: row, AF8: row, TP10: row } });
    };
    feed();
    window.__pretend[p.who] = setInterval(feed, 500);
  }
}"""
LEAVE = """(who) => { for (const w of who) { clearInterval(window.__pretend[w]); delete window.__pretend[w]; window.__band.relay.ingest({ t: 'leave', pseudonym: w }); } }"""
# what reaches the loudspeaker: everything the page connects to the context's destination passes this ear first
SPEAKER = """(() => {
  const d = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'destination');
  Object.defineProperty(BaseAudioContext.prototype, 'destination', { configurable: true, get() {
    if (!this.__spk) {
      const real = d.get.call(this);
      const g = this.createGain(); g.connect(real);
      const a = this.createAnalyser(); a.fftSize = 4096; g.connect(a);
      this.__spk = g; this.__spkEar = a;          // the page has more than one audio context: each keeps its own ear
      const self = this;
      // and what a small loudspeaker gives of it (the drone is a low B flat that a laptop hardly plays): above 200 Hz,
      // written down ten times a second, so that a quiet stretch cannot pass unseen
      const h1 = this.createBiquadFilter(); h1.type = 'highpass'; h1.frequency.value = 200;
      const h2 = this.createBiquadFilter(); h2.type = 'highpass'; h2.frequency.value = 200;
      const high = this.createAnalyser(); high.fftSize = 2048; g.connect(h1); h1.connect(h2); h2.connect(high);
      window.__spkLog = window.__spkLog || [];
      setInterval(() => { if (!window.__band || window.__band.ctx !== self) return;      // the band's own context only
        const b = new Float32Array(high.fftSize); high.getFloatTimeDomainData(b); let s = 0; for (const v of b) s += v * v; window.__spkLog.push(Math.sqrt(s / b.length)); }, 100);
    }
    return this.__spk;
  } });
})();"""
# how loud two points of the page are: the choir's output, and the one head's
EARS = """() => {
  const ctx = window.__band.ctx;
  const ear = (node) => { const a = ctx.createAnalyser(); a.fftSize = 4096; node.connect(a); return a; };
  window.__ears = { choir: ear(window.__choir.output), one: ear(window.__harmony.output) };
}"""
QUIETEST = """() => {
  const l = window.__spkLog.splice(0).sort((a, b) => a - b);
  const r = (v) => Math.round(v * 10000) / 10000;
  if (!l.length) return null;
  console.log('LOUDNESS ' + JSON.stringify({ n: l.length, least: r(l[0]), tenth: r(l[Math.floor(l.length / 10)]), middle: r(l[l.length >> 1]), most: r(l[l.length - 1]) }));
  return r(l[0]);
}"""
BLINK = """(who) => { clearInterval(window.__pretend[who]); delete window.__pretend[who]; }"""
NOT_QUIET = 0.012          # above 200 Hz at the loudspeaker; the drone alone gives about 0.005 there
HEAR = """async () => {
  const rms = (a) => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); let s = 0; for (const v of b) s += v * v; return Math.sqrt(s / b.length); };
  let choir = 0, one = 0, speaker = 0;
  for (let i = 0; i < 12; i += 1) { choir = Math.max(choir, rms(window.__ears.choir)); one = Math.max(one, rms(window.__ears.one)); speaker = Math.max(speaker, rms(window.__band.ctx.__spkEar)); await new Promise((r) => setTimeout(r, 120)); }
  return { choir, one, speaker };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--js-flags=--max-old-space-size=256"])
    errors = []
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    # the real relay is not asked: whoever happens to be sharing there must not walk into this check
    ctx.route("**/*", lambda route: route.abort() if "onrender.com" in route.request.url else route.continue_())
    ctx.add_init_script(SPEAKER)
    # and no socket opens at all (a route does not catch sockets): somebody may really be sharing while this runs
    ctx.add_init_script("window.WebSocket = class { constructor() { this.readyState = 0; } close() {} send() {} addEventListener() {} removeEventListener() {} };")
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: print("     " + m.text, flush=True) if m.text.startswith("LOUDNESS") else None)
    page.goto(URL, wait_until="load")
    page.wait_for_function("window.__band && window.__player && window.__player.playing", timeout=30000)
    check(page.evaluate("window.__player.engine") == "harmony" and page.evaluate("typeof window.__choir") == "object", "the page plays Muse Harmony and has a choir ready")
    page.evaluate(EARS)

    print("one person", flush=True)
    page.evaluate(FEED, [{"who": "ash-fox-11", "name": "Ada"}])
    page.wait_for_function("window.__band.relay.sharers(Date.now() / 1000).length === 1", timeout=10000)
    time.sleep(13)
    heard = page.evaluate(HEAR)
    check(page.evaluate("window.__choir.state.running") is False and page.evaluate("window.__player.singers") == 0, "one person alone: the choir does not sing")
    check(heard["one"] > 0.01 and heard["choir"] < 1e-4, "the one head sounds as before, and the choir is silent", heard)
    check(heard["speaker"] > 0.01, "and it reaches the loudspeaker", heard)
    note = page.inner_text("#listen-note")
    check("Five voices, one per brain-wave band, over a drone" in note and "the person sharing now" in note, "the note says what it said before", note[:200])

    print("three people", flush=True)
    page.evaluate(QUIETEST)
    page.evaluate(FEED, [{"who": "moth-owl-22", "name": "Bo", "drift": 1}, {"who": "wren-elk-33", "name": ""}])
    page.wait_for_function("window.__player.singers === 3", timeout=10000)
    check(True, "when two more arrive, three sing")
    time.sleep(8)
    least = page.evaluate(QUIETEST)
    check(least is not None and least > NOT_QUIET, "and there is no quiet stretch while the choir takes over: the newcomers are heard from their first moment", least)
    time.sleep(6)
    singers = page.evaluate("window.__choir.list()")
    check([s["name"] for s in singers] == ["Ada", "Bo", "wren-elk-33"] and all(s["state"] == "singing" for s in singers), "each under their name (or pseudonym), all singing after their ten seconds", singers)
    heard = page.evaluate(HEAR)
    check(heard["choir"] > 0.01 and heard["one"] < 1e-3, "the choir sounds, and the one head made of their average is silent", heard)
    check(heard["speaker"] > 0.01, "and the choir reaches the loudspeaker, not only the drawing of the waves", heard)
    lines = set()
    for _ in range(14):
        lines.add(page.evaluate("document.querySelector('#harmony').innerText"))
        time.sleep(1.4)
    told = " | ".join(sorted(l.replace("\n", " ")[-110:] for l in lines))
    check(all("3 people sharing live, each with five voices of their own" in l for l in lines), "the panel says three people sing, each with five voices of their own", told)
    check(sum(1 for n in ("Ada’s", "Bo’s", "wren-elk-33’s") if any(n in l for l in lines)) == 3, "and shows each singer's notes in turn", told)
    note = page.inner_text("#listen-note")
    check("Five voices for each of the 3 people sharing now, one per brain-wave band, over one drone." in note, "the note says it too, in one line", note[:240])
    notes = page.evaluate("['ash-fox-11', 'moth-owl-22'].map((id) => window.__choir.stateOf(id).targets)")
    time.sleep(8)
    later = page.evaluate("['ash-fox-11', 'moth-owl-22'].map((id) => window.__choir.stateOf(id).targets)")
    check(later[1][0] >= notes[1][0] and later[1][0] > later[0][0] and later[1][2] < later[0][2], "the one whose delta rises and alpha falls: their voices have moved, the steady one's have not followed",
          {"Ada": later[0], "Bo": later[1]})
    if OUT:
        page.locator("#harmony").scroll_into_view_if_needed()
        page.screenshot(path=str(OUT / "choir_three.png"))

    print("a stream that stops for a few seconds", flush=True)
    page.evaluate(QUIETEST)
    page.evaluate(BLINK, "moth-owl-22")
    seen = set()
    for _ in range(18):                            # nine seconds without a frame from Bo (the page calls a head silent after four)
        time.sleep(0.5)
        seen.add((page.evaluate("window.__player.singers"), next(s["state"] for s in page.evaluate("window.__choir.list()") if s["id"] == "moth-owl-22")))
    check({n for n, _ in seen} == {3} and ("held" in {st for _, st in seen}), "the singer keeps their place, held; the choir does not start over", sorted(seen))
    page.evaluate(FEED, [{"who": "moth-owl-22", "name": "Bo", "drift": 1}])
    time.sleep(2.5)
    check(next(s["state"] for s in page.evaluate("window.__choir.list()") if s["id"] == "moth-owl-22") == "singing", "and sings again as soon as the stream is back")
    least = page.evaluate(QUIETEST)
    check(least is not None and least > NOT_QUIET, "with no quiet stretch from beginning to end", least)

    print("back to one", flush=True)
    page.evaluate(LEAVE, ["moth-owl-22", "wren-elk-33"])
    time.sleep(6)
    check(page.evaluate("window.__player.singers") == 3 and page.evaluate("window.__choir.state.running") is True, "when two leave, the choir holds them for a little while")
    page.wait_for_function("window.__player.singers === 0 && window.__choir.state.running === false", timeout=40000)
    time.sleep(3)
    least = page.evaluate(QUIETEST)
    check(least is not None and least > NOT_QUIET, "and the change back to one head makes no quiet stretch either", least)
    heard = page.evaluate(HEAR)
    check(heard["one"] > 0.01 and heard["choir"] < 1e-3 and heard["speaker"] > 0.01, "when they leave, the one head sounds again, at the loudspeaker, and the choir falls silent", heard)
    check("3 people" not in page.evaluate("document.querySelector('#harmony').innerText"), "and the panel is the one person's again")

    print("the other music", flush=True)
    page.evaluate(FEED, [{"who": "moth-owl-22", "name": "Bo"}])
    page.wait_for_function("window.__player.singers === 2", timeout=10000)
    page.locator('.style-option[data-engine="chains"]').first.click()
    page.wait_for_function("window.__player.engine === 'chains'", timeout=10000)
    time.sleep(3)
    heard = page.evaluate(HEAR)
    check(page.evaluate("window.__choir.state.running") is False and page.evaluate("window.__player.singers") == 0 and heard["choir"] < 1e-3, "in the chains the choir does not sing", heard)
    page.locator('.style-option[data-engine="harmony"]').first.click()
    page.wait_for_function("window.__player.engine === 'harmony' && window.__player.singers === 2", timeout=15000)
    time.sleep(1.5)
    check(all(s["state"] == "singing" for s in page.evaluate("window.__choir.list()")), "and back in Muse Harmony the two sing again, at once: their readings were kept",
          page.evaluate("window.__choir.list()"))
    check(not errors, "no errors on the page", errors[:3])
    browser.close()

server.shutdown()
print("\n%s" % ("FAIL %d of %d checks\n  - %s" % (len(failures), checks, "\n  - ".join(failures)) if failures else "PASS %d checks" % checks))
sys.exit(1 if failures else 0)
