// A person's average session, as music, on their page (people/<slug>/, the box #average-music).
//
// build_people.py writes music.json beside the page: the person's average share of power in each band (weighted
// by length), the same for the whole record, how far one recording strays, each usable recording's shares, and an
// arrangement that says how to play them. Two musics can play it, as on the home page:
//   Muse Harmony: the arrangement in time (harmony.js timeline): the average, then the person's own recordings
//     one after another, each pulled part of the way back toward the average, then the average again; read against
//     the whole record, so a band the person has more of than most sits higher in its voice.
//   The Chains of Mar(G)off: the band's idle piece (idle.js), generated from the average as if it were one session.
// Nothing is a recording, and the summaries hold one value per band per recording, not how it moved within one.

import { createHarmony } from "./harmonysynth.js?v=1";
import { presetKey, timeline, defaultArrangement, DEFAULTS } from "./harmony.js?v=1";
import { createHarmonyPanel } from "./harmonypanel.js?v=1";

const ENGINE_KEY = "collective.music.engine";
const ENGINES = { harmony: "Muse Harmony", chains: "The Chains of Mar(G)off" };

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export async function mountAverage(root) {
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

  const controls = el("div", "average-controls");
  const button = el("button", "nav-btn average-play", "▶ play the average session");
  button.type = "button";
  const picker = el("select", "nav-btn music-engine");
  picker.setAttribute("aria-label", "Which music plays it");
  for (const [value, label] of Object.entries(ENGINES)) {
    const option = el("option", "", label);
    option.value = value;
    picker.append(option);
  }
  try { const saved = localStorage.getItem(ENGINE_KEY); if (saved in ENGINES) picker.value = saved; } catch { /* default */ }
  const line = el("span", "average-line", `${clock(plan.duration)} with Muse Harmony`);
  controls.append(button, picker, line);
  const fig = el("figure");
  fig.hidden = true;
  const panel = createHarmonyPanel({ root: fig, title: "Muse Harmony" });
  const progress = el("div", "average-progress");
  const bar = el("i");
  progress.append(bar);
  progress.hidden = true;
  root.append(controls, progress, fig);

  const state = { playing: false, engine: picker.value, t: 0, section: null, file: null };
  window.__average = { state, plan, arrangement };
  let ctx = null;
  let harmony = null;
  let timer = null;
  let t0 = 0;
  let chains = null;           // the other music, loaded only when chosen

  function describeIdle() {
    line.textContent = state.engine === "harmony"
      ? `${clock(plan.duration)} with Muse Harmony`
      : "a piece the chains generate from the average, until stopped";
  }

  function stepHarmony() {
    const t = ctx.currentTime - t0;
    if (t >= plan.duration) { stop(); return; }
    const at = plan.at(t);
    state.t = t;
    state.section = at.label;
    state.file = at.fileDate;
    const st = harmony.feed(at.logp, t, { on: at.on, gain: at.gain, fade: 0.6 });
    const where = at.fileDate ? `${at.label}: ${at.fileDate}` : at.label;
    panel.show({ ...st, on: at.on }, `${where} · ${clock(t)} of ${clock(plan.duration)}`);
    bar.style.width = `${(t / plan.duration) * 100}%`;
    line.textContent = `playing ${where}`;
  }

  async function startHarmony() {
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
    line.textContent = "loading the chains…";
    const [{ renderKit }, { createLoop }, { createIdle }] = await Promise.all([
      import("./kit.js"), import("./loop.js"), import("./idle.js"),
    ]);
    const kit = await renderKit(ctx.sampleRate);
    const idle = createIdle({ stamp: `average:${data.slug || ""}`, summary: data.summary || {}, bars: 16, bpm: 120 });
    const loop = createLoop({ ctx, kit, pullBar: (i) => idle.pullBar(i % 16), bpm: idle.bpm, muted: ["lead"] });
    await loop.play();
    chains = loop;
    line.textContent = `the chains, generated from the average · ${Math.round(idle.bpm)} bpm`;
  }

  async function start() {
    if (state.playing) return;
    state.playing = true;
    state.engine = picker.value;
    button.textContent = "■ stop";
    button.setAttribute("aria-pressed", "true");
    try {
      ctx = ctx || new AudioContext();
      await ctx.resume();
      if (state.engine === "harmony") await startHarmony();
      else await startChains();
    } catch (err) {
      line.textContent = `could not start the sound: ${err.message}`;
      stop();
    }
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (harmony) { harmony.stop(1.2); harmony = null; }
    if (chains) { chains.stop(); chains = null; }
    state.playing = false;
    button.textContent = "▶ play the average session";
    button.setAttribute("aria-pressed", "false");
    fig.hidden = true;
    progress.hidden = true;
    bar.style.width = "0";
    describeIdle();
  }

  button.addEventListener("click", () => (state.playing ? stop() : start()));
  picker.addEventListener("change", () => {
    try { localStorage.setItem(ENGINE_KEY, picker.value); } catch { /* this visit only */ }
    const was = state.playing;
    if (was) stop();
    state.engine = picker.value;
    describeIdle();
    if (was) start();
  });
  describeIdle();
  return { start, stop, state };
}

// people.js adds this module to the page when the page has the box
const box = document.getElementById("average-music");
if (box) mountAverage(box);
