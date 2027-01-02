"""Browser check: the "Music style" picker on the home page, and the average session playing on each person's page.

    python -m http.server 8771 --bind 127.0.0.1        (in the repository root, in another terminal)
    python music/test_music_styles.py [URL] [FOLDER]   -> "PASS <n> of <n>", exit 0

URL defaults to the local copy; give https://6ense.com/ to check the published pages. With FOLDER, screenshots are
saved there. Needs playwright with its Chromium.
"""
import sys
import time

from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8771/"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
results = []

# a browser that holds sound back until a real tap, as most do on a first visit (from music/test_home_page.py)
HOLD_SOUND = """(() => {
  const Real = window.AudioContext;
  let touched = false;
  for (const type of ['pointerdown', 'mousedown', 'keydown', 'touchend']) {
    window.addEventListener(type, (event) => { if (event.isTrusted) touched = true; }, true);
  }
  const waiting = [];
  window.AudioContext = class extends Real {
    constructor(...args) { super(...args); if (!touched) super.suspend(); }
    resume() {
      if (!touched) return new Promise((resolve) => { waiting.push(resolve); });
      return super.resume().then(() => { while (waiting.length) waiting.shift()(); });
    }
  };
})();"""


def check(ok, label, detail=""):
    results.append(bool(ok))
    print(("  ok   " if ok else "  FAIL ") + label + (("  [" + str(detail) + "]") if detail != "" else ""))


# the link under the options that leads to the page of the chosen style (the front page: the band's own page)
MORE_JS = "() => { const a = document.querySelector('#music-style .ms-more'); return a ? { shown: !a.hidden && a.getBoundingClientRect().height > 0, href: a.getAttribute('href'), words: a.textContent } : null; }"

RMS_JS = """async () => {
  const target = window.__harmony.output, ctx = target.context;
  const a = ctx.createAnalyser(); a.fftSize = 2048; target.connect(a);
  const buf = new Float32Array(a.fftSize); let best = 0;
  for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 100)); a.getFloatTimeDomainData(buf);
    let s = 0; for (const v of buf) s += v * v; best = Math.max(best, Math.sqrt(s / buf.length)); }
  return best;
}"""

# how loud the bell is by itself (its own way out), over two seconds
BELL_JS = """async () => {
  const target = window.__average.pulse.output, ctx = target.context;
  const a = ctx.createAnalyser(); a.fftSize = 2048; target.connect(a);
  const buf = new Float32Array(a.fftSize); let best = 0;
  for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 100)); a.getFloatTimeDomainData(buf);
    let s = 0; for (const v of buf) s += v * v; best = Math.max(best, Math.sqrt(s / buf.length)); }
  return best;
}"""
SIDE_WORDS = {"calm": "on the calm side", "middle": "in the middle", "aroused": "on the aroused side"}
paces = {}

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--js-flags=--max-old-space-size=256"])
    errors = []

    def page_at(url, width=1366, height=900, hold=False):
        ctx = browser.new_context(viewport={"width": width, "height": height})
        if hold:
            ctx.add_init_script(HOLD_SOUND)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "404" not in m.text and "Failed to load resource" not in m.text else None)
        page.goto(url, wait_until="load")
        return ctx, page

    def checked(page, group):
        return page.eval_on_selector_all(group + " .style-option", "els => els.filter(e => e.getAttribute('aria-checked') === 'true').map(e => e.dataset.engine)")

    print("home page")
    ctx, page = page_at(BASE)
    page.wait_for_selector("#music-style .style-option", timeout=30000)
    opts = page.eval_on_selector_all("#music-style .style-option", "els => els.map(e => [e.dataset.engine, e.querySelector('b').textContent])")
    check(opts == [["harmony", "Muse Harmony"], ["chains", "MarGoth Chains"]], "Music style offers both, each with its name, Muse Harmony first (on the left)", opts)
    check(page.text_content("#music-style .ms-label") == "Music style", "under a visible label")
    check(page.evaluate("document.getElementById('music-style').nextElementSibling.id === 'chains' && document.querySelector('.band-col').contains(document.getElementById('music-style'))"), "in the music's column, right above the panel of the music it picks")
    page.wait_for_function("window.__player && window.__player.playing", timeout=30000)
    check(checked(page, "#music-style") == ["harmony"] and page.evaluate("window.__player.engine") == "harmony",
          "Muse Harmony is chosen by default, for a browser that has never chosen")
    check(page.evaluate("localStorage.getItem('collective.music.engine')") is None, "and nothing is written down until the visitor chooses")
    more = page.evaluate(MORE_JS)
    check(bool(more) and not more["shown"], "while Muse Harmony is the choice there is no See more", more)
    time.sleep(3)
    check(page.evaluate("window.__harmony.synth.state.running") and not page.evaluate("document.getElementById('harmony').hidden")
          and page.evaluate("document.getElementById('chains').hidden"), "Muse Harmony plays, with its panel, and the chains panel stays away")
    rms = page.evaluate(RMS_JS)
    check(rms > 0.005, "it makes sound", round(rms, 4))
    if SHOTS:
        page.screenshot(path=SHOTS + "/home_style.png")
    page.click("#music-style [data-engine=chains]")
    page.wait_for_function("window.__player.playing && window.__player.engine === 'chains'", timeout=30000)
    check(checked(page, "#music-style") == ["chains"] and not page.evaluate("document.getElementById('chains').hidden"), "picking the chains marks them and brings their panel")
    more = page.evaluate(MORE_JS)
    check(bool(more) and more["shown"] and more["href"] == "music/listen.html?relay=1" and more["words"].startswith("See more"),
          "picked to be heard, MarGoth Chains shows a See more that leads to the band's own page", more)
    check(page.evaluate("document.querySelector('#site-menu a[href*=\"listen.html\"]') === null"), "and that page is not in the site's menu")
    page.focus("#music-style [data-engine=chains]")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("window.__player.playing && window.__player.engine === 'harmony'", timeout=15000)
    check(checked(page, "#music-style") == ["harmony"], "the arrow keys move the choice, as in any radio group")
    page.click("#music-style [data-engine=chains]")
    page.wait_for_function("window.__player.engine === 'chains'", timeout=15000)
    page.reload(wait_until="load")
    page.wait_for_selector("#music-style .style-option", timeout=30000)
    check(checked(page, "#music-style") == ["chains"], "the choice is remembered on reload")
    page.wait_for_function("window.__player.playing", timeout=30000)
    page.click("#listen")
    time.sleep(0.4)
    check(not page.evaluate("window.__player.playing"), "the listen button still stops it")
    ctx.close()

    print("home page, first visit, where the browser holds sound back until a tap")
    ctx, page = page_at(BASE, hold=True)
    page.wait_for_selector("#music-style .style-option", timeout=30000)
    page.wait_for_function("window.__player && window.__player.waiting", timeout=15000)
    check(not page.evaluate("window.__player.playing") and page.evaluate("window.__player.engine") == "harmony"
          and "tap anywhere" in (page.text_content("#listen-status") or ""), "the page asks for a tap, with Muse Harmony waiting", page.text_content("#listen-status"))
    page.click("h1")
    page.wait_for_function("window.__player.playing && window.__harmony.synth.state.running", timeout=15000)
    page.wait_for_function("!document.getElementById('harmony').hidden", timeout=5000)      # the panel is drawn at the next reading, a quarter of a second on
    check(page.evaluate("window.__player.engine") == "harmony" and page.evaluate("document.getElementById('chains').hidden"), "the first tap anywhere starts Muse Harmony, with its panel")
    ctx.close()

    print("home page on a phone")
    ctx, page = page_at(BASE, 390, 844)
    page.wait_for_selector("#music-style .style-option", timeout=30000)
    over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
    check(over <= 0, "no sideways scroll at 390 px", over)
    if SHOTS:
        page.screenshot(path=SHOTS + "/home_style_phone.png", full_page=True)
    page.evaluate("localStorage.removeItem('collective.music.engine')")
    ctx.close()

    for slug in ("steve-mann", "alexander-vicol"):
        print("person page", slug)
        ctx, page = page_at(BASE + "people/%s/" % slug)
        page.wait_for_function("window.__average && window.__average.state.playing", timeout=20000)
        check(True, "the average session plays on arrival, without a click")
        check(page.evaluate("!document.getElementById('person-music').hidden") and (page.text_content("#person-music button") or "").startswith("♪ stop"),
              "a ♪ stop button at the top of the page")
        top = page.text_content("#person-music") or ""
        check("average session" in top and "Muse Harmony" in top, "the top line names the music and its style", top[:90])
        check(checked(page, "#average-style") == ["harmony"], "Muse Harmony is the style the first time")
        check(page.evaluate("document.querySelectorAll('body > script:not([type=module])').length") == 1, "the page itself still carries one script tag")
        time.sleep(2)
        check(page.evaluate("window.__average.state.t") > 1, "the arrangement moves on", page.evaluate("window.__average.state.section"))
        # the signature: how often the person's recordings are calm or aroused, on the page and in the sound
        sig = page.evaluate("""() => { const a = window.__average, s = document.getElementById('tendency'), b = document.querySelector('#average b[data-k=pulse]');
          return { known: a.tendency.known, n: a.tendency.n, counts: a.tendency.counts, dots: document.querySelectorAll('#tendency .tend-dot').length,
                   page: s ? [s.dataset.calm, s.dataset.middle, s.dataset.aroused].map(Number) : null, pulse: s ? Number(s.dataset.pulse) : null,
                   chains: s ? Number(s.dataset.chains) : null, home: a.home, bpm: a.state.bpm, strikes: a.pulse ? a.pulse.state.strikes : 0,
                   printed: b ? Number(b.textContent) : null, round: a.pattern }; }""")
        counts = sig["counts"]
        paces[slug] = sig["pulse"]
        check(sig["known"] and sig["dots"] == sig["n"] and sig["page"] == [counts["calm"], counts["middle"], counts["aroused"]],
              "a strip shows one dot for each recording, with the calm, middle and aroused counts the music uses", sig["page"])
        check(sig["home"]["bpm"] == sig["pulse"] == sig["printed"] and sig["bpm"] is not None and abs(sig["bpm"] - sig["pulse"]) < 1,
              "the average plays at the pace the page prints", "%s beats a minute" % sig["pulse"])
        check(sig["strikes"] >= 2 and "beats a minute" in (page.text_content("#person-music") or ""), "a bell strikes on the beat, and the top line says the pace", sig["strikes"])
        check(all(sig["round"].count(k) > 0 for k in counts if counts[k] * 12 >= sig["n"]) and len(sig["round"]) == 12,
              "the bell's round holds every side the person is on for a twelfth of their recordings or more", sig["round"])
        bell = page.evaluate(BELL_JS)
        check(bell > 0.005, "the bell is heard", round(bell, 4))
        # into the walk, at the recording furthest from the person's own pace: it sounds at its own place and its dot lights up
        walk = page.evaluate("""() => { const a = window.__average, f = a.tendency.files;
          const steps = a.plan.steps.filter(s => s.file !== undefined);
          const far = steps.slice().sort((x, y) => Math.abs(f[y.file].place - a.tendency.home) - Math.abs(f[x.file].place - a.tendency.home))[0];
          a.seek(far.from + 0.2);
          return { file: far.file, place: f[far.file].place, side: f[far.file].side, each: far.to - far.from }; }""")
        time.sleep(min(2.4, walk["each"] - 0.6))
        now = page.evaluate("""() => { const a = window.__average, d = document.querySelector('#tendency .tend-dot.now');
          return { bpm: a.state.bpm, side: a.state.side, dot: d ? Number(d.dataset.i) : null, lit: document.querySelectorAll('#tendency .tend-dot.now').length,
                   line: document.getElementById('person-music').textContent }; }""")
        want = 48 + 84 * walk["place"]
        check(now["dot"] == walk["file"] and now["lit"] == 1 and now["side"] == walk["side"], "in the walk, the dot of the recording being played lights up", now["dot"])
        check(abs(now["bpm"] - want) < abs(sig["pulse"] - want) * 0.5 + 1, "and the pace moves to that recording's own",
              "%.0f, on the way from %s to %.0f" % (now["bpm"], sig["pulse"], want))
        check(SIDE_WORDS[walk["side"]] in now["line"], "the top line says which side that recording is on", SIDE_WORDS[walk["side"]])
        page.evaluate("window.__average.plan.duration = 4")
        page.wait_for_function("window.__average.state.rounds >= 1", timeout=15000)
        check(page.evaluate("window.__average.state.playing"), "at the end it goes round again, still playing")
        if SHOTS:
            page.screenshot(path=SHOTS + "/person_top_%s.png" % slug)
            page.locator("#average").screenshot(path=SHOTS + "/average_%s.png" % slug)
        check(page.locator("#person-music #person-style .style-option").count() == 2, "the style can be chosen at the top of the page too")
        page.click("#person-style [data-engine=chains]")
        check(checked(page, "#average-style") == ["chains"] and checked(page, "#person-style") == ["chains"], "picking it at the top moves the choice in the section as well")
        page.wait_for_function("window.__average.state.playing && window.__average.state.engine === 'chains'", timeout=15000)
        page.wait_for_function("document.querySelector('#person-music').textContent.includes('MarGoth Chains') && document.querySelector('#person-music').textContent.includes('bpm')", timeout=60000)
        check(True, "picking the chains switches the music")
        tempo = page.evaluate("window.__average.chains && window.__average.chains.bpm")
        check(tempo == sig["chains"] and ("%d bpm" % sig["chains"]) in (page.text_content("#person-music") or ""), "the chains play at the person's tempo, the one the page prints", tempo)
        check(not page.evaluate("document.querySelector('#tendency .tend-dot.now')"), "no dot stays lit once Muse Harmony has stopped")
        page.click("#person-music button")
        time.sleep(0.4)
        check(not page.evaluate("window.__average.state.playing") and "stopped" in (page.text_content("#person-music") or ""), "the top button stops it")
        page.click("h1")
        time.sleep(0.6)
        check(not page.evaluate("window.__average.state.playing"), "and a later tap does not start it again on this visit")
        over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check(over <= 0, "no sideways scroll", over)
        page.evaluate("localStorage.removeItem('collective.music.engine')")
        ctx.close()

        ctx, page = page_at(BASE + "people/%s/" % slug, 390, 844, hold=True)
        page.wait_for_selector("#average-music .average-play", timeout=20000)
        time.sleep(1)
        waiting = page.evaluate("window.__average.state.waiting") and not page.evaluate("window.__average.state.playing")
        check(waiting and "tap anywhere" in (page.text_content("#person-music") or ""), "where the browser holds sound back, the page asks for a tap")
        page.click("h1")
        page.wait_for_function("window.__average.state.playing", timeout=15000)
        check(True, "the first tap anywhere starts it")
        over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check(over <= 0, "no sideways scroll at 390 px", over)
        if SHOTS:
            page.locator("#average").screenshot(path=SHOTS + "/average_%s_phone.png" % slug)
        ctx.close()

    print("the people, side by side")
    print("  pace of each person's own sections (48 = every recording on the calm side, 132 = every one on the aroused side):", paces)
    check(all(48 <= v <= 132 for v in paces.values()), "every pace lies between the calm end and the aroused end")

    print("a person with no recordings")
    ctx, page = page_at(BASE + "people/michel-herrera-viyella/")
    check(page.locator("#average").count() == 0 and page.locator("#person-music").count() == 0, "no section, no music, no button at the top")
    ctx.close()
    browser.close()
    check(not errors, "no script errors", errors[:5])

print("\n%s %d of %d" % ("PASS" if all(results) else "FAIL", sum(results), len(results)))
sys.exit(0 if all(results) else 1)
