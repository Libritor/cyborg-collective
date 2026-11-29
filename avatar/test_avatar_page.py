"""The page that turns a person's photograph in relief (avatar/): does it do what its words say?

    python avatar/test_avatar_page.py [URL] [--shots FOLDER]

Without a URL the repository this file sits in is served on a free local port; give http://6ense.com/ to check
what is published. For every person in people/index.json whose folder holds a relief:

  * the files are there, describe themselves, and carry none of the camera's notes;
  * from straight in front the drawing IS the photograph (compared point for point with the photograph itself);
  * turned, it is a different picture, and with the slider at "flat" the depth is gone;
  * it turns only as far as the page says, however far it is dragged;
  * drawn as dots it is not the photograph;
  * nothing is fetched from another site;
  * on the person's page the relief arrives over the photograph, the slider reaches it, and the model's face is dots.

A person who does not exist, or a name that is not a name, gets words and no error.
"""
import functools
import http.server
import json
import os
import sys
import threading
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = ("avatar.json", "photo.jpg", "depth.png", "back.jpg", "back_mask.png", "still.jpg")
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


def mean_diff(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / max(len(a), 1)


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
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
                                    "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"])
        reliefs = []
        for person in people:
            slug = person["slug"]
            page_html = get(url + "people/%s/" % slug).decode("utf-8")
            if 'src="avatar/still.jpg"' not in page_html:
                continue
            reliefs.append(slug)
            print("avatar of %s" % slug)
            # ---- the files
            meta = None
            try:
                bodies = {f: get(url + "people/%s/avatar/%s" % (slug, f)) for f in FILES}
                meta = json.loads(bodies["avatar.json"])
                check(True, "the six files are there (%d KB in all)" % (sum(len(v) for v in bodies.values()) // 1024))
            except Exception as exc:  # noqa: BLE001
                check(False, "the six files are there", exc)
                continue
            check(meta["grid"] >= 256 and meta["height"]["high"] > meta["height"]["low"] and 1.5 < meta["camera"]["distance"] < 8, "avatar.json describes a relief", meta.get("height"))
            check("estimate" in meta["what"] and "Not a scan" in meta["what"], "avatar.json says in words that the depth is an estimate and not a scan")
            check(all(b"Exif" not in bodies[f][:4096] for f in ("photo.jpg", "back.jpg", "still.jpg")), "the pictures carry none of the camera's notes")
            c = meta.get("checks", {})
            # at the middle landmark the depth and the face mesh are within 7 % of the face's height (r2 is kept beside
            # it but not judged: eyewear stands in front of the skin the mesh assumes, and r2 falls though the fit holds)
            check(c.get("face_fit_middle_miss", 1) <= 0.07 and c.get("near_far_separation", 0) >= 1.5, "the depth agreed with the face's proportions when it was made (middle miss %s of a face height)" % c.get("face_fit_middle_miss"), c)

            # ---- the drawing
            pg = b.new_page(viewport={"width": 480, "height": 480})
            errors, outside = [], []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.on("request", lambda r: outside.append(r.url) if not r.url.startswith(url) and not r.url.startswith("data:") and not r.url.startswith("blob:") else None)
            pg.goto(url + "avatar/?who=%s&embed=1&still=1" % slug, wait_until="load")
            try:
                pg.wait_for_function("window.__avatar && (window.__avatar.ready || window.__avatar.failed)", timeout=90000)
            except Exception as exc:  # noqa: BLE001
                check(False, "the page gets ready", exc)
                pg.close()
                continue
            st = pg.evaluate("({ready: __avatar.ready, tri: __avatar.triangles, pts: __avatar.points})")
            check(st["ready"] and st["tri"] > 20000 and st["pts"] > 2000 and not errors, "the relief is built (%d triangles, %d dots)" % (st["tri"], st["pts"]), errors[:2])
            pg.evaluate("__avatar.set({yaw: 0, pitch: 0, relief: 1, dots: false})")
            front, photo = pg.evaluate("__avatar.pixels(64)"), pg.evaluate("__avatar.photo(64)")
            d_front = mean_diff(front, photo)
            check(d_front < 9.0, "from straight in front the drawing is the photograph (mean difference %.1f of 255)" % d_front)
            pg.evaluate("__avatar.set({yaw: 0.5, pitch: 0, relief: 1})")
            turned = pg.evaluate("__avatar.pixels(64)")
            check(mean_diff(turned, photo) > 2.5 * max(d_front, 2.0), "turned, it is another picture (%.1f)" % mean_diff(turned, photo))
            if shots:
                pg.screenshot(path=os.path.join(shots, slug + "_turned.png"))
            pg.evaluate("__avatar.set({yaw: 0.5, pitch: 0, relief: 0})")
            flat = pg.evaluate("__avatar.pixels(64)")
            check(mean_diff(flat, turned) > 1.5, "with the slider at flat the depth is gone (%.1f from the relief, same angle)" % mean_diff(flat, turned))
            pg.evaluate("__avatar.set({yaw: 0, pitch: 0, relief: 0})")
            check(mean_diff(pg.evaluate("__avatar.pixels(64)"), photo) < 9.0, "flat and from the front it is the photograph too")
            pg.evaluate("__avatar.set({yaw: 0.3, pitch: 0, relief: 1, dots: true})")
            dots = pg.evaluate("__avatar.pixels(64)")
            pg.evaluate("__avatar.set({yaw: 0.3, pitch: 0, relief: 1, dots: false})")
            check(mean_diff(dots, pg.evaluate("__avatar.pixels(64)")) > 8.0, "drawn as dots it is not the photograph")
            if shots:
                pg.evaluate("__avatar.set({yaw: 0.3, dots: true})")
                pg.screenshot(path=os.path.join(shots, slug + "_dots.png"))
            check(not outside, "nothing is fetched from another site", outside[:2])
            pg.close()

            # ---- the limits, by hand: a live page (no ?still), dragged far both ways
            pg = b.new_page(viewport={"width": 480, "height": 480})
            pg.goto(url + "avatar/?who=%s&embed=1" % slug, wait_until="load")
            pg.wait_for_function("window.__avatar && window.__avatar.ready", timeout=90000)
            pg.mouse.move(240, 240)
            pg.mouse.down()
            pg.mouse.move(-2000, 240, steps=6)
            far_one = pg.evaluate("__avatar.state.toYaw")
            pg.mouse.move(4000, 2400, steps=6)
            far_two, far_up = pg.evaluate("__avatar.state.toYaw"), pg.evaluate("__avatar.state.toPitch")
            pg.mouse.up()
            check(abs(abs(far_one) - 0.5) < 1e-6 and abs(abs(far_two) - 0.5) < 1e-6 and far_one * far_two < 0 and abs(far_up) <= 0.2 + 1e-6,
                  "dragged as far as it goes, it stops at half a radian each way", (far_one, far_two, far_up))
            pg.close()

            # ---- on the person's page
            pg = b.new_page(viewport={"width": 1280, "height": 900})
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(url + "people/%s/" % slug, wait_until="load")
            try:
                pg.wait_for_selector(".relief-head.turning", timeout=60000)
                pg.wait_for_selector(".model-face:not([hidden])", timeout=60000)
                arrived = True
            except Exception:  # noqa: BLE001
                arrived = False
            check(arrived and pg.locator(".relief-head .head-slider:visible").count() == 1 and not errors, "people/%s/: the relief arrives over the photograph, with its slider and the model's face" % slug, errors[:2])
            if arrived:
                frames = [f for f in pg.frames if "avatar/?who=" in f.url]
                main_f = next((f for f in frames if "dots=1" not in f.url), None)
                face_f = next((f for f in frames if "dots=1" in f.url), None)
                pg.locator("#relief-amount").evaluate("(el) => { el.value = 0; el.dispatchEvent(new Event('input', {bubbles: true})); }")
                pg.wait_for_timeout(300)
                check(main_f is not None and main_f.evaluate("__avatar.state.toRelief") == 0, "the page's slider reaches the relief (flat)")
                check(face_f is not None and face_f.evaluate("__avatar.state.dots") is True, "the model's face is drawn as dots")
                text = pg.inner_text("#person")
                check("not a scan" in text and "estimate" in text, "the words beside it say: an estimate, not a scan")
            pg.close()
            # the page stands with scripts off: the photograph, and no empty frame for a face
            ctx = b.new_context(java_script_enabled=False, viewport={"width": 1280, "height": 900})
            pg = ctx.new_page()
            pg.goto(url + "people/%s/" % slug, wait_until="load")
            check(pg.locator('.relief-head img[src="avatar/still.jpg"]').is_visible() and not pg.locator(".model-face").is_visible() and pg.locator(".head-slider:visible").count() == 0,
                  "scripts off: the photograph stands, and nothing that needs a script shows")
            ctx.close()

        check(len(reliefs) >= 1, "at least one person has a relief", reliefs)
        print("no such person, and a name that is not a name")
        for who, label in (("nobody-of-that-name", "an unknown person"), ("..%2F..%2Fhead", "a path instead of a name"), ("", "no name")):
            pg = b.new_page(viewport={"width": 480, "height": 480})
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(url + "avatar/?who=" + who, wait_until="load")
            pg.wait_for_function("window.__avatar && (window.__avatar.ready || window.__avatar.failed)", timeout=60000)
            said = pg.evaluate("__avatar.failed || ''")
            check(bool(said) and not errors and pg.locator("#say").inner_text().strip() == said, "%s: words, and no error" % label, (said, errors[:1]))
            pg.close()
        b.close()
    if server:
        server.shutdown()
    print("%s %d checks%s" % ("PASS" if not failed else "FAIL", passed + len(failed), "" if not failed else " (%d failed)" % len(failed)))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
