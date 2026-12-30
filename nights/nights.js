// Nights: one player for a whole night that was recorded in parts.
//
// The page itself lists the parts as plain links (each plays by itself, scripts or no scripts). This reads that list
// and makes of it one line from the night's first minute to its last: where there is music, the hours, and where the
// listener is. Pressing anywhere on the line plays the night from there. Nothing is fetched but the sound itself,
// one part at a time, from this site.
(() => {
  "use strict";
  let able = "";
  try { able = new Audio().canPlayType('audio/webm; codecs="opus"'); } catch (e) { able = ""; }
  const two = (n) => String(n).padStart(2, "0");
  // a clock time at the place of the recording, whatever the listener's own zone
  const clock = (at, zone, secs) => {
    const d = new Date((at + zone * 60) * 1000);
    const h = d.getUTCHours();
    return `${h % 12 || 12}:${two(d.getUTCMinutes())}${secs ? `:${two(d.getUTCSeconds())}` : ""} ${h < 12 ? "am" : "pm"}`;
  };
  const long = (s) => {
    const n = Math.max(0, Math.round(s));
    const h = Math.floor(n / 3600);
    return h ? `${h}:${two(Math.floor((n % 3600) / 60))}:${two(n % 60)}` : `${Math.floor(n / 60)}:${two(n % 60)}`;
  };
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const players = [];

  function mount(section) {
    const parts = [...section.querySelectorAll(".ng-parts a[data-began]")]
      .map((a) => ({ href: a.href, began: Number(a.dataset.began), seconds: Number(a.dataset.seconds) }))
      .filter((p) => Number.isFinite(p.began) && p.seconds > 0)
      .sort((x, y) => x.began - y.began);
    const box = section.querySelector(".ng-player");
    if (!parts.length || !box) return;
    if (!able) {
      box.hidden = false;
      box.append(el("p", "ng-say", "This browser cannot play these recordings (WebM, Opus). Chrome, Edge and Firefox can."));
      return;
    }
    const zone = Number(section.dataset.zone) || 0;
    const t0 = parts[0].began;
    const t1 = parts[parts.length - 1].began + parts[parts.length - 1].seconds;
    const span = Math.max(1, t1 - t0);
    const music = parts.reduce((s, p) => s + p.seconds, 0);
    const before = [];
    parts.reduce((s, p, i) => { before[i] = s; return s + p.seconds; }, 0);
    const pct = (at) => `${(Math.min(Math.max((at - t0) / span, 0), 1) * 100).toFixed(3)}%`;

    // ---- what is on the page
    const row = el("div", "ng-row");
    const button = el("button", "ng-play", "Play");
    button.type = "button";
    const now = el("span", "ng-clock", clock(t0, zone));
    const of = el("span", "ng-of", `0:00 of ${long(music)} of music`);
    const say = el("p", "ng-say");
    say.setAttribute("role", "status");
    row.append(button, now, of, say);
    const line = el("div", "ng-line");
    const strip = el("div", "ng-strip");
    const blocks = parts.map((p) => {
      const b = el("i", "p");
      b.style.left = pct(p.began);
      b.style.width = `${((p.seconds / span) * 100).toFixed(3)}%`;
      strip.append(b);
      return b;
    });
    const hours = el("div", "ng-hours");
    const first = el("span", "first", clock(t0, zone));
    const last = el("span", "last", clock(t1, zone));
    first.style.left = "0";
    last.style.left = "100%";
    hours.append(first, last);
    for (let at = Math.ceil((t0 + zone * 60) / 3600) * 3600 - zone * 60; at < t1; at += 3600) {
      const mark = el("i", "h");
      mark.style.left = pct(at);
      strip.append(mark);
      const where = (at - t0) / span;
      if (where > 0.07 && where < 0.93) {            // not on top of the two ends
        const d = new Date((at + zone * 60) * 1000);
        const h = d.getUTCHours();
        const label = el("span", "", `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`);
        label.style.left = pct(at);
        hours.append(label);
      }
    }
    const head = el("i", "head");
    head.style.left = "0%";
    strip.append(head);
    const seek = el("input", "ng-seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = String(Math.round(span));
    seek.step = "5";
    seek.value = "0";
    seek.setAttribute("aria-label", "Where in the night");
    line.append(strip, seek);
    box.append(row, line, hours);
    box.hidden = false;
    const list = section.querySelector("details.ng-list");
    if (list) list.open = false;                   // the plain list of parts stays, folded away under the line

    // ---- the sound: two players, so that the next part is ready before this one ends
    const ears = [new Audio(), new Audio()];
    ears.forEach((a) => { a.preload = "auto"; });
    let cur = 0;                      // which of the two is sounding
    let k = -1;                       // which part it holds
    let ready = -1;                   // which part the other one holds, ready
    let want = false;                 // the listener wants it playing
    let dragging = false;

    // ---- the brain waves under the line, where the night has them: one clock for the music and the picture
    const brain = section.querySelector(".ng-brain");
    let minutes = null;
    let shown = t0;
    const tell = (at) => {
      if (!brain || !minutes) return;
      const i = Math.floor((at - minutes.began) / minutes.step_s);
      brain.querySelectorAll(".ng-heat").forEach((fig) => {
        const who = minutes.people.find((p) => p.slug === fig.dataset.person);
        const read = fig.querySelector(".ng-read");
        if (!who || !read) return;
        const col = who.minutes[i];
        read.textContent = "";
        read.append(el("b", "", clock(at, zone)), col
          ? ` · ${minutes.bands.map((b, j) => `${b} ${Math.round(col[j] * 100)} %`).join(" · ")}`
          : " · no reading");
      });
    };
    if (brain) {
      fetch(brain.dataset.minutes).then((r) => (r.ok ? r.json() : null)).then((j) => { minutes = j; tell(shown); }).catch(() => { /* the picture stands without its numbers */ });
      brain.querySelectorAll(".ng-mapbox").forEach((box) => {
        const when = (ev) => { const r = box.getBoundingClientRect(); return t0 + Math.min(Math.max((ev.clientX - r.left) / Math.max(1, r.width), 0), 1) * span; };
        box.addEventListener("pointermove", (ev) => tell(when(ev)));
        box.addEventListener("pointerleave", () => tell(shown));
        box.addEventListener("click", (ev) => {        // hear the night from the minute pressed on
          const [i, off] = find(when(ev));
          seek.value = String(Math.round(parts[i].began + off - t0));
          go(i, off, want);
        });
      });
    }

    const show = (at) => {
      shown = at;
      section.style.setProperty("--at", pct(at));
      tell(at);
      head.style.left = pct(at);
      now.textContent = clock(at, zone);
      seek.setAttribute("aria-valuetext", clock(at, zone));
      const i = k < 0 ? 0 : k;
      const done = before[i] + Math.min(Math.max(at - parts[i].began, 0), parts[i].seconds);
      of.textContent = `${long(done)} of ${long(music)} of music`;
      blocks.forEach((b, j) => b.classList.toggle("now", j === k));
    };
    /** The part that holds this moment, and how far into it; a moment between two parts belongs to the next one. */
    const find = (at) => {
      for (let i = 0; i < parts.length; i += 1) {
        if (at < parts[i].began) return [i, 0];
        if (at < parts[i].began + parts[i].seconds) return [i, at - parts[i].began];
      }
      const z = parts.length - 1;
      return [z, Math.max(0, parts[z].seconds - 1)];
    };
    const play = (a) => {
      const p = a.play();
      if (p && p.catch) p.catch(() => { want = false; mark(); say.textContent = "The browser held the sound back: press Play."; });
    };
    function mark() {
      button.textContent = want ? "Pause" : "Play";
      button.setAttribute("aria-pressed", want ? "true" : "false");
    }
    function go(i, off, sound) {
      say.textContent = "";
      const a = ears[cur];
      if (i === ready && off < 1) {                // the other player already holds this part
        a.pause();
        cur = 1 - cur;
        ready = -1;
        k = i;
        if (sound) play(ears[cur]);
      } else if (i !== k) {
        k = i;
        a.src = parts[i].href;
        a.load();
        if (off > 0.5) a.addEventListener("loadedmetadata", () => { try { a.currentTime = off; } catch (e) { /* it plays from its start */ } }, { once: true });
        if (sound) play(a);
      } else {
        try { a.currentTime = off; } catch (e) { /* not loaded yet */ }
        if (sound && a.paused) play(a);
      }
      show(parts[i].began + off);
    }
    ears.forEach((a) => {
      a.addEventListener("timeupdate", () => {
        if (a !== ears[cur] || k < 0) return;
        const at = parts[k].began + a.currentTime;
        if (!dragging) { seek.value = String(Math.round(at - t0)); show(at); }
        if (k + 1 < parts.length && ready !== k + 1 && parts[k].seconds - a.currentTime < 25) {
          ready = k + 1;                           // the next part, fetched before it is needed
          ears[1 - cur].src = parts[ready].href;
          ears[1 - cur].load();
        }
      });
      a.addEventListener("ended", () => {
        if (a !== ears[cur]) return;
        if (k + 1 < parts.length) go(k + 1, 0, want);
        else { want = false; mark(); }
      });
      a.addEventListener("error", () => {
        if (a !== ears[cur] || !a.src) return;
        want = false;
        mark();
        say.textContent = "That part of the night did not load.";
      });
    });
    button.addEventListener("click", () => {
      want = !want;
      mark();
      if (!want) { ears[cur].pause(); return; }
      players.forEach((stop) => { if (stop !== halt) stop(); });       // one night at a time
      if (k < 0) go(0, 0, true);
      else play(ears[cur]);
    });
    seek.addEventListener("input", () => { dragging = true; const at = t0 + Number(seek.value); head.style.left = pct(at); now.textContent = clock(at, zone); });
    seek.addEventListener("change", () => {
      dragging = false;
      const [i, off] = find(t0 + Number(seek.value));
      if (want) players.forEach((stop) => { if (stop !== halt) stop(); });
      go(i, off, want);
    });
    function halt() { want = false; mark(); ears.forEach((a) => a.pause()); }
    players.push(halt);
    section.__night = { parts, go, find, state: () => ({ k, want, at: k < 0 ? null : parts[k].began + ears[cur].currentTime, paused: ears[cur].paused, ready }) };
  }

  document.querySelectorAll("section.night").forEach(mount);
})();
