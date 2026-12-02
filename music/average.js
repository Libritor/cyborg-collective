// A person's average session, as music, on their page (people/<slug>/): it plays by default, as the home page's
// music does, and the visitor chooses its style.
//
// build_people.py writes music.json beside the page: the person's average share of power in each band (each
// recording counted once), the same for the whole record, how far one recording strays, each usable recording's
// shares, and an arrangement that says how to play them. Two styles can play it, the site's two musics:
//   Muse Harmony: the arrangement in time (harmony.js timeline): the average, then the person's own recordings
//     one after another, each pulled part of the way back toward the average, then the average again; read against
//     the whole record, so a band the person has more of than most sits higher in its voice. It goes round again.
//   The Chains of Mar(G)off: the band's idle piece (idle.js), generated from the average as if it were one session.
// Nothing is a recording, and the summaries hold one value per band per recording, not how it moved within one.
//
// On arrival the sound starts at once where the browser allows it; where it does not (most, on a first visit),
// the first tap or key press anywhere on the page starts it. The ♪ button at the top of the page and the one in
// the section stop it for this visit. The style is one choice for the whole site (stylepicker.js).

import { createHarmony } from "./harmonysynth.js?v=1";
import { presetKey, timeline, defaultArrangement, DEFAULTS } from "./harmony.js?v=1";
import { createHarmonyPanel } from "./harmonypanel.js?v=1";
import { createStylePicker, savedStyle, styleName } from "./stylepicker.js?v=1";
import { createAudible } from "./audible.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const GESTURES = ["pointerdown", "keydown", "touchend", "click"];

export async function mountAverage(root, { top = null } = {}) {
  if (!root || root.dataset.mounted) return null;
  root.dataset.mounted = "1";
  let data;
  try {
    const r = await fetch(root.dataset.music || "music.json", { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (err) {
    root.append(el("p", "status", `The music could not load: ${err.message}`));
    return null;
  }
  const arrangement = data.arrangement || defaultArrangement(data);
  const plan = timeline(arrangement, data);
  const who = (document.getElementById("model") && document.getElementById("model").dataset.short) || "this person";

  const state = { playing: false, waiting: false, stopped: false, engine: savedStyle("harmony"), t: 0, section: null, file: null, rounds: 0 };
  window.__average = { state, plan, arrangement };

  // the section: the style, the button and where the piece is, then the voices' panel
  const picker = createStylePicker({ value: state.engine, onChange: (key) => switchTo(key), id: "average-style" });
  const controls = el("div", "average-controls");
  const button = el("button", "nav-btn average-play", "♪ listen");
  button.type = "button";
  const line = el("span", "average-line", "");
  controls.append(button, line);
  const fig = el("figure");
  fig.hidden = true;
  const panel = createHarmonyPanel({ root: fig, title: "Muse Harmony" });
  const progress = el("div", "average-progress");
  const bar = el("i");
  progress.append(bar);
  progress.hidden = true;
  root.append(picker.el, controls, progress, fig);

  // the top of the page: the music is playing, which style, how to stop it, where to read about it
  let topButton = null;
  let topLine = null;
  let topPicker = null;
  if (top) {
    topButton = el("button", "nav-btn", "♪ listen");
    topButton.type = "button";
    topLine = el("span", "nav-note", "");
    const link = el("a", "", "about this music");
    link.href = "#average";
    // the style, at the top as well: the music starts up here, so the choice is up here too, beside its stop button
    topPicker = createStylePicker({ value: state.engine, onChange: (key) => switchTo(key), id: "person-style", compact: true });
    top.replaceChildren(topButton, topPicker.el, topLine, " · ", link);
    top.hidden = false;
  }

  const ctx = new AudioContext();
  const audible = createAudible({ ctx });
  let harmony = null;
  let timer = null;
  let t0 = 0;
  let chains = null;           // the other style, loaded only when chosen
  let chainsTempo = null;

  function say(text) {
    line.textContent = text;
    if (topLine) topLine.textContent = text;
  }
  function describe() {
    const name = styleName(state.engine);
    for (const b of [button, topButton].filter(Boolean)) {
      b.textContent = state.playing ? "♪ stop" : "♪ listen";
      b.setAttribute("aria-pressed", state.playing ? "true" : "false");
    }
    if (state.playing && ctx.state !== "running" && !document.hidden) { say("the sound was interrupted: tap anywhere to bring it back"); return; }
    if (state.playing && state.engine === "harmony") {
      const where = state.file ? `${state.section}: ${state.file}` : state.section;
      say(`${who}'s average session · ${name} · ${where || "starting"}`);
    } else if (state.playing) {
      say(`${who}'s average session · ${name}${chainsTempo ? ` · ${chainsTempo} bpm` : ""}`);
    } else if (state.waiting) {
      say(`${who}'s average session, as ${name}: tap anywhere or press a key for sound`);
    } else if (state.stopped) {
      say(`stopped · ♪ plays ${who}'s average session again`);
    } else {
      say(`${who}'s average session, as ${name}`);
    }
  }

  function stepHarmony() {
    let t = ctx.currentTime - t0;
    if (t >= plan.duration) {                     // the last section fades out and the first fades in: round again
      t0 += plan.duration;
      t -= plan.duration;
      state.rounds += 1;
    }
    const at = plan.at(t);
    state.t = t;
    state.section = at.label;
    state.file = at.fileDate;
    const st = harmony.feed(at.logp, ctx.currentTime, { on: at.on, gain: at.gain, fade: 0.6 });
    const where = at.fileDate ? `${at.label}: ${at.fileDate}` : at.label;
    panel.show({ ...st, on: at.on }, `${where} · ${clock(t)} of ${clock(plan.duration)}`);
    bar.style.width = `${(t / plan.duration) * 100}%`;
    describe();
  }

  function startHarmony() {
    const key = presetKey(Number.isInteger(arrangement.root) ? arrangement.root : 2, arrangement.preset || "Doriaeolian");
    harmony = createHarmony({
      ctx, key,
      glide: Number.isFinite(arrangement.glide) ? arrangement.glide : DEFAULTS.glide,
      drone: Number.isFinite(arrangement.drone) ? arrangement.drone : DEFAULTS.drone,
      mapper: {
        center: plan.center, spread: plan.spread,
        tau: Number.isFinite(arrangement.tau) ? arrangement.tau : DEFAULTS.tau,
        hold: Number.isFinite(arrangement.hold) ? arrangement.hold : DEFAULTS.hold,
        detune: Number.isFinite(arrangement.detune) ? arrangement.detune : DEFAULTS.detune,
        artifactHold: false,
      },
    });
    harmony.start();
    t0 = ctx.currentTime;
    fig.hidden = false;
    progress.hidden = false;
    stepHarmony();
    timer = setInterval(stepHarmony, 250);
  }

  async function startChains() {
    say("loading the chains…");
    const [{ renderKit }, { createLoop }, { createIdle }] = await Promise.all([
      import("./kit.js"), import("./loop.js"), import("./idle.js"),
    ]);
    const kit = await renderKit(ctx.sampleRate);
    if (!state.playing || state.engine !== "chains") return;      // stopped or switched while the kit was rendering
    const idle = createIdle({ stamp: `average:${data.slug || ""}`, summary: data.summary || {}, bars: 16, bpm: 120 });
    const loop = createLoop({ ctx, kit, pullBar: (i) => idle.pullBar(i % 16), bpm: idle.bpm, muted: ["lead"] });
    await loop.play();
    chains = loop;
    chainsTempo = Math.round(idle.bpm);
  }

  let starting = false;
  async function start() {
    if (state.playing || starting) return;
    starting = true;
    try {
      await ctx.resume();                 // where the browser holds the sound back, this waits for the gesture that frees it
      state.playing = true;
      state.waiting = false;
      state.stopped = false;
      if (state.engine === "harmony") startHarmony();
      else await startChains();
    } catch (err) {
      say(`could not start the sound: ${err.message}`);
      stopSound();
      state.playing = false;
    } finally {
      starting = false;
    }
    describe();
  }

  function stopSound() {
    if (timer) clearInterval(timer);
    timer = null;
    if (harmony) { harmony.stop(1.2); harmony = null; }
    if (chains) { chains.stop(); chains = null; }
    chainsTempo = null;
    fig.hidden = true;
    progress.hidden = true;
    bar.style.width = "0";
  }

  function stop(byVisitor = true) {
    stopSound();
    state.playing = false;
    state.stopped = !!byVisitor;          // for this visit only: the next visit plays again
    if (byVisitor) audible.rest();
    describe();
  }

  function switchTo(key) {
    picker.set(key);                       // the two pickers always agree
    if (topPicker) topPicker.set(key);
    const was = state.playing || state.waiting || starting;
    if (state.playing) stop(false);
    state.engine = key;
    describe();
    if (was || !state.stopped) { audible.open(); ctx.resume().catch(() => {}); start(); }
  }

  function toggle(event) {
    if (event) event.stopPropagation();
    if (state.playing) { stop(); return; }
    audible.open();
    ctx.resume().catch(() => {});
    start();
  }
  button.addEventListener("click", toggle);
  if (topButton) topButton.addEventListener("click", toggle);

  // any gesture anywhere brings the sound in, as on the home page; the buttons and the style speak for themselves
  function onGesture(event) {
    if (state.stopped) return;
    if (event.target && event.target.closest && event.target.closest(".average-play, #average-style, #person-music button, #person-style")) return;
    if (state.playing) {
      if (document.hidden) return;
      if (audible.wants()) audible.open();
      if (ctx.state !== "running") ctx.resume().then(describe, () => {});
      return;
    }
    audible.open();
    ctx.resume().catch(() => {});
    start();
  }
  for (const type of GESTURES) document.addEventListener(type, onGesture, { capture: true, passive: true });

  document.addEventListener("visibilitychange", () => {
    if (!state.playing) return;
    if (document.hidden) { audible.rest(); ctx.suspend().catch(() => {}); }
    else { if (audible.state.loop !== "none") audible.open(); ctx.resume().then(describe, () => {}); }
  });
  ctx.addEventListener("statechange", () => { if (state.playing) describe(); });

  // arrival: sound at once where the browser allows it, otherwise on the first touch
  try { await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 400))]); } catch { /* wait for a gesture */ }
  if (ctx.state === "running") await start();
  else { state.waiting = true; describe(); }
  return { start, stop, state };
}

// people.js adds this module to the page when the page has the box
const box = document.getElementById("average-music");
if (box) mountAverage(box, { top: document.getElementById("person-music") });
