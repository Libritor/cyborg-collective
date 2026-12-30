// While this page is in front, ask the device to keep its screen on (no dimming, no lock, no screen saver), so that
// the music and the live cards do not stop when nobody touches it. This is the browser's own Screen Wake Lock: the
// browser lets go of it by itself when the page is hidden or closed, and may refuse it (battery saver); then the
// page works as before. Nothing is fetched, and nothing else about the device is changed.
(() => {
  "use strict";
  const state = { can: !!(navigator.wakeLock && navigator.wakeLock.request), held: false, asked: 0, refused: "" };
  window.__awake = state;
  if (!state.can) return;
  let lock = null;
  let asking = false;
  async function ask() {
    if (lock || asking || document.visibilityState !== "visible") return;
    asking = true;
    state.asked += 1;
    try {
      const got = await navigator.wakeLock.request("screen");
      lock = got;
      state.held = true;
      state.refused = "";
      got.addEventListener("release", () => {
        if (lock === got) { lock = null; state.held = false; }
        setTimeout(ask, 10000);                    // let go while still in front (it happens): ask again, unhurried
      });
    } catch (e) {
      state.refused = (e && e.name) || "refused";
    } finally {
      asking = false;
    }
  }
  state.release = () => (lock ? lock.release() : Promise.resolve());
  document.addEventListener("visibilitychange", ask);
  addEventListener("pageshow", ask);
  addEventListener("focus", ask);
  addEventListener("pointerdown", ask, { passive: true });   // a browser that wants a touch first gets one here
  ask();
})();
