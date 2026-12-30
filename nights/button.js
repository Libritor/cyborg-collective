// The front page's small button for the newest recorded night: pressed, it plays the night right there, one part
// after the other, and the live band keeps quiet meanwhile. Without scripts, or in a browser that cannot play the
// recording (WebM, Opus), it stays what it is in the page: a link to the page of the night.
(() => {
  "use strict";
  const link = document.getElementById("night-play");
  if (!link || !link.dataset.first) return;
  let able = "";
  try { able = new Audio().canPlayType('audio/webm; codecs="opus"'); } catch (e) { able = ""; }
  if (!able) return;
  const idle = link.textContent;
  const what = idle.replace(/^\S+\s+(hear\s+)?/, "");            // "the night of 30 December"
  const zone = Number(link.dataset.zone) || 0;
  const two = (n) => String(n).padStart(2, "0");
  const clock = (at) => {
    const d = new Date((at + zone * 60) * 1000);
    const h = d.getUTCHours();
    return `${h % 12 || 12}:${two(d.getUTCMinutes())} ${h < 12 ? "am" : "pm"}`;
  };
  // the first part is known from the page, so that the press itself starts the sound; the rest is asked for then
  let parts = [{ href: new URL(link.dataset.first, location.href).href, began: Number(link.dataset.began) || 0 }];
  let asked = false;
  const ear = new Audio();
  ear.preload = "none";
  let k = 0;
  let want = false;
  const state = { get playing() { return want && !ear.paused; }, get part() { return k; }, get parts() { return parts.length; }, get at() { return parts[k].began + ear.currentTime; } };
  window.__nightButton = state;

  function band(quiet) {                       // the live band and the recording never sound together
    window.__bandYield = quiet;
    if (window.__band && window.__band.yieldTo) window.__band.yieldTo(quiet);
  }
  function show() {
    const at = ear.src ? ` · ${clock(parts[k].began + ear.currentTime)}` : "";
    link.textContent = want ? `❚❚ pause ${what}${at}` : ear.src ? `▶ ${what}${at}` : idle;
    link.setAttribute("aria-pressed", want ? "true" : "false");
  }
  function rest() {
    const list = link.dataset.nights;
    if (asked || !list) return;
    asked = true;
    fetch(list).then((r) => (r.ok ? r.json() : null)).then((j) => {
      const night = j && (j.nights || []).find((n) => n.id === link.dataset.night);
      if (!night) return;
      const folder = new URL(list, location.href);
      parts = night.parts.map((p) => ({ href: new URL(p.file, folder).href, began: p.began }));
    }).catch(() => { /* the first part plays; the page of the night has all of it */ });
  }
  function play() {
    if (!ear.src) ear.src = parts[k].href;
    want = true;
    band(true);
    rest();
    const p = ear.play();
    if (p && p.catch) p.catch(() => { want = false; band(false); show(); });
    show();
  }
  function pause() {
    want = false;
    ear.pause();
    band(false);
    show();
  }
  ear.addEventListener("timeupdate", show);
  ear.addEventListener("ended", () => {
    if (k + 1 < parts.length) {
      k += 1;
      ear.src = parts[k].href;
      if (want) { const p = ear.play(); if (p && p.catch) p.catch(pause); }
    } else {                                   // the night is over: back to its beginning, and the band goes on
      k = 0;
      ear.removeAttribute("src");
      pause();
    }
  });
  ear.addEventListener("error", () => { if (ear.src) pause(); });
  link.setAttribute("role", "button");
  link.addEventListener("click", (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;       // opened as a link on purpose
    ev.preventDefault();
    if (want) pause(); else play();
  });
  link.addEventListener("keydown", (ev) => { if (ev.key === " ") { ev.preventDefault(); link.click(); } });
  show();
})();
