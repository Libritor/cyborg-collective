"""Browser check: a sample Garmin share, fed into the home page's music, steers both musics.

    python -m http.server 8771 --bind 127.0.0.1        (in the repository root, in another terminal)
    python music/test_garmin.py [URL] [FOLDER]         -> "PASS <n> of <n>", exit 0

URL defaults to the local copy; give https://6ense.com/ to check the published page. With FOLDER, a screenshot is
saved there. The sample sharer and their watch are handed to the page's own relay object; nothing is sent to any
server. Needs playwright with its Chromium.
"""
import sys
import time

from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8771/"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
results = []


def check(ok, label, detail=""):
    results.append(bool(ok))
    print(("  ok   " if ok else "  FAIL ") + label + (("  [" + str(detail) + "]") if detail != "" else ""))


# a sample share: one person who opened their headband to the music, band powers twice a second and a Garmin
# Forerunner's broadcast heart rate once a second; window.__garminBpm sets the rate the sample sends
FEED = """(() => {
  const who = 'calm-heron-12';
  window.__garminBpm = 64;
  window.__band.relay.ingest({ t: 'join', pseudonym: who, playable: true, tier: 'arousal' });
  const rel = { delta: [0.5, 0.45, 0.48, 0.52], theta: [0.3, 0.28, 0.31, 0.3], alpha: [0.6, 0.55, 0.58, 0.62],
                beta: [0.35, 0.33, 0.36, 0.34], gamma: [0.1, 0.12, 0.11, 0.1] };
  let n = 0;
  window.__feed = setInterval(() => {
    n += 1;
    window.__band.relay.ingest({ t: 'bands', pseudonym: who, playable: true, rel });
    window.__band.relay.ingest({ t: 'quality', pseudonym: who, hsi: { TP9: 1, AF7: 1, AF8: 1, TP10: 1 } });
    if (n % 2 === 0) window.__band.relay.ingest({ t: 'wearable', pseudonym: who, source: 'garmin', bpm: window.__garminBpm,
      rr_ms: [], contact: null, rmssd_ms: null, device: 'Forerunner 265', maker: 'Garmin', battery: 81 });
  }, 500);
})();"""

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--js-flags=--max-old-space-size=256"])
    errors = []
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE, wait_until="load")
    page.wait_for_function("window.__band && window.__player && window.__player.playing", timeout=40000)
    time.sleep(3)                      # let the public relay's opening snapshot pass, so it cannot prune the sample
    page.evaluate("localStorage.removeItem('collective.music.engine')")
    if page.evaluate("window.__player.engine") != "chains":
        page.click("#music-style [data-engine=chains]")
    page.evaluate(FEED)
    page.wait_for_function("window.__player.heart && window.__player.heart.source === 'garmin'", timeout=20000)
    h = page.evaluate("window.__player.heart")
    check(h["bpm"] == 64 and h["device"] == "Forerunner 265", "the chains hear the sample Garmin heart", h)
    page.wait_for_function("window.__player.tempo === 128", timeout=20000)
    check(True, "and play at its pace: 64 bpm folded to 128")
    status = page.text_content("#listen-status") or ""
    check("♥ 64 bpm from a Garmin watch (Forerunner 265)" in status, "the line under the menu says so", status[:120])
    note = page.text_content("#listen-note") or ""
    check("A Garmin watch is sending a heart rate" in note, "the note explains what the heart does")
    time.sleep(5)                      # a few readings at rest first, as a wearer sitting down to share would send
    page.evaluate("window.__garminBpm = 98")
    page.wait_for_function("window.__player.tempo === 98 && window.__player.heart.lift > 0.9", timeout=40000)
    check(True, "a faster heart: tempo 98, fully lifted above its rest (rest stays the lowest steady rate)", page.evaluate("window.__player.heart"))
    page.click("#music-style [data-engine=harmony]")
    page.wait_for_function("window.__player.engine === 'harmony' && window.__harmony.heart", timeout=20000)
    b0 = page.evaluate("window.__harmony.synth.state.beats")
    time.sleep(3)
    b1 = page.evaluate("window.__harmony.synth.state.beats")
    check(4 <= b1 - b0 <= 6, "Muse Harmony: the drone beats with the heart (98 bpm is about 5 beats in 3 s)", b1 - b0)
    hold = page.evaluate("window.__harmony.mapper.settings.hold")
    check(hold < 1.0, "and its voices hold their notes for less long", hold)
    foot = page.text_content("#harmony .harmony-foot") or ""
    check("♥ 98 bpm" in foot, "its panel names the heart", foot[:100])
    if SHOTS:
        page.screenshot(path=SHOTS + "/garmin_harmony.png")
    page.evaluate("clearInterval(window.__feed)")
    page.wait_for_function("window.__player.heart === null", timeout=30000)
    check(True, "when the watch goes quiet, the heart lets go")
    page.wait_for_function("window.__harmony.heart === null", timeout=10000)
    check(page.evaluate("window.__harmony.mapper.settings.hold") == 2, "and Muse Harmony's hold goes back to its own 2 s")
    page.evaluate("localStorage.removeItem('collective.music.engine')")
    ctx.close()
    browser.close()
    check(not errors, "no script errors", errors[:5])

print("\n%s %d of %d" % ("PASS" if all(results) else "FAIL", sum(results), len(results)))
sys.exit(0 if all(results) else 1)
