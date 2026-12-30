// The choir: Muse Harmony for several people at once.
//
// Muse Harmony gives one head five voices, one per brain-wave band, over a drone. When several people share, the
// page used to average them into one head. Here each person keeps their own five voices instead: one Muse Harmony
// each (harmonysynth.js, unchanged), all in the same key, so whatever they do together stays in tune; one drone
// for everyone; each person at their own place from left to right.
//
// One thing differs from the program, and it is for the night. The program reads a band against its first ten
// seconds and keeps that reading for good. Over a night that would leave every voice at one end of its range as
// soon as the person fell asleep. So a singer's reading starts the same way (the median and the spread of the
// first ten seconds) and then follows the person slowly, with a time constant of a quarter of an hour: a change is
// heard as it happens, and the voice finds the middle of its range again afterwards.
//
// A person whose headband has lost contact keeps their last notes, quieter, and their reading stands still until
// the contact is back. Nobody is averaged with anybody.
//
// Nobody waits in silence. A singer is heard from their first moment: for their first ten seconds, while their
// reading is being taken, their voices hold the middle of their ranges (as one head alone does while it is being
// read). A singer whose stream stops for a moment is held in the same way, and let go only after twenty seconds;
// if they come back later, their reading is still there.
//
// The first half of this file is pure (node tests it, test_choir.js); createChoir makes the sound.

import { createHarmony } from "./harmonysynth.js?v=1";
import { makeKey, logShares, noteName, DEFAULTS } from "./harmony.js?v=1";
import { sharesFromViews } from "./hearing.js?v=3";

export const CHOIR = Object.freeze({
  most: 8,                 // singers at once; more people than this wait their turn, in the order of their pseudonyms
  calibrateS: DEFAULTS.calibrateS,
  driftS: 900,             // how slowly a singer's reading follows the person
  minSpread: DEFAULTS.minSpread,
  heldGain: 0.4,           // how loud a singer is while their headband has no contact, or their stream has stopped
  width: 0.7,              // the singers stand between -width and +width, left to right
  graceS: 20,              // a singer whose stream stops keeps their place, held, this long before they are let go
  rememberS: 1800,         // and their reading is kept this long, so that coming back is not starting again
});

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pstdev = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};
const five = (v) => Array.isArray(v) && v.length === 5 && v.every(Number.isFinite);

/** One person's five bands as log10 shares of their power (delta first), from their view; null when a band is missing. */
export function logpOf(view) {
  return logShares(sharesFromViews([view]));
}

/**
 * Who sings, from the views of the people playing now (relay.js sharers): at most `most`, in the order of their
 * pseudonyms, each `{ id, name, logp, contact }`. A view with no band powers yet is left out.
 */
export function singersFrom(views, most = CHOIR.most) {
  const out = [];
  for (const view of Array.isArray(views) ? views : []) {
    if (!view || view.gone || typeof view.pseudonym !== "string") continue;
    const logp = logpOf(view);
    if (!logp) continue;
    out.push({ id: view.pseudonym, name: typeof view.name === "string" && view.name.trim() ? view.name.trim().slice(0, 40) : view.pseudonym,
               logp, contact: view.inContact !== false && !view.held });
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, Math.max(1, most));
}

/** Where `n` singers stand, left to right: one in the middle, two either side of it, more spread evenly. */
export function places(n, width = CHOIR.width) {
  if (n <= 1) return n === 1 ? [0] : [];
  return Array.from({ length: n }, (_, i) => Math.round((-width + (2 * width * i) / (n - 1)) * 1000) / 1000);
}

/**
 * A singer's reading of their own bands. `step(logp, now)` gives how far each band stands from the reading, in
 * spreads (what the mapper calls z), or null during the first `calibrateS` seconds. After those the centre and the
 * spread follow the person with time constant `driftS`; `hold()` keeps the clock moving through a stretch with no
 * contact so that the stretch is not taken for one long step afterwards.
 */
export function createReading({ calibrateS = CHOIR.calibrateS, driftS = CHOIR.driftS, minSpread = CHOIR.minSpread } = {}) {
  const state = { center: null, spread: null, variance: null, rows: [], start: null, last: null };
  function step(logp, now) {
    if (!five(logp) || !Number.isFinite(now)) return null;
    if (state.start === null) state.start = now;
    const dt = state.last === null ? 0 : Math.min(5, Math.max(0, now - state.last));
    state.last = now;
    if (!state.center) {
      state.rows.push(logp.slice());
      if (now - state.start < calibrateS) return null;
      state.center = [0, 1, 2, 3, 4].map((i) => median(state.rows.map((row) => row[i])));
      state.variance = [0, 1, 2, 3, 4].map((i) => Math.max(pstdev(state.rows.map((row) => row[i])), minSpread) ** 2);
      state.spread = state.variance.map(Math.sqrt);
      state.rows = [];
    } else if (driftS > 0 && dt > 0) {
      const k = 1 - Math.exp(-dt / driftS);
      for (let i = 0; i < 5; i += 1) {
        const off = logp[i] - state.center[i];
        state.variance[i] += (off * off - state.variance[i]) * k;
        state.center[i] += off * k;
        state.spread[i] = Math.max(Math.sqrt(state.variance[i]), minSpread);
      }
    }
    return logp.map((v, i) => (v - state.center[i]) / state.spread[i]);
  }
  function hold(now) {
    if (Number.isFinite(now) && state.last !== null) state.last = now;
  }
  return { state, step, hold };
}

/**
 * The choir itself. `feed(people, now)` a few times a second with singersFrom(...) and the audio clock; it takes
 * singers on and lets them go as the list changes. `onTick`, when set, is called after every feed with what each
 * singer did: that is what a recording of the night writes down. `output` carries everything the choir sounds.
 */
export function createChoir({
  ctx, destination = null, key = makeKey(10, "Major pentatonic"), level, most = CHOIR.most,
  calibrateS = CHOIR.calibrateS, driftS = CHOIR.driftS, minSpread = CHOIR.minSpread, heldGain = CHOIR.heldGain, width = CHOIR.width,
  graceS = CHOIR.graceS, rememberS = CHOIR.rememberS,
} = {}) {
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(destination || ctx.destination);
  const limiter = ctx.createDynamicsCompressor();      // many voices at once: held under the level one head plays at
  limiter.threshold.value = -12;
  limiter.knee.value = 12;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.01;
  limiter.release.value = 0.3;
  limiter.connect(out);
  const bus = ctx.createGain();
  bus.gain.value = 1;
  bus.connect(limiter);

  const still = { center: [0, 0, 0, 0, 0], spread: [1, 1, 1, 1, 1] };        // a mapper that is handed z directly
  const NONE = [false, false, false, false, false];
  const drone = createHarmony({ ctx, destination: bus, key, level, mapper: still });   // no band voice ever sounds on this one
  const singers = new Map();
  const remembered = new Map();                        // id -> the reading of a singer who was let go, for a while
  let running = false;
  let lastNow = 0;
  const state = { running: false, singers: 0, ticks: 0 };
  const MIDDLE = [0, 0, 0, 0, 0];                      // every band at its own reading: the middle of each range

  function join(person, now) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0;
    pan.connect(bus);
    const harmony = createHarmony({ ctx, destination: pan, key, level, mapper: still, drone: 0 });
    const s = { id: person.id, name: person.name, harmony, pan, reading: createReading({ calibrateS, driftS, minSpread }), z: null, state: "calibrating", since: null, missing: null };
    const before = remembered.get(person.id);
    if (before && now - before.at <= rememberS) {      // somebody who was here a moment ago: their reading stands
      s.reading = before.reading;
      s.reading.hold(now);
      s.z = before.z;
    }
    remembered.delete(person.id);
    if (running) harmony.start();
    singers.set(person.id, s);
    return s;
  }
  function leave(s, fadeS = 0.8) {
    singers.delete(s.id);
    if (s.reading.state.center) remembered.set(s.id, { reading: s.reading, z: s.z, at: lastNow });
    s.harmony.stop(fadeS);
    setTimeout(() => { try { s.pan.disconnect(); } catch { /* already gone */ } }, (fadeS + 0.3) * 1000);
  }

  function feed(people, now, { gain = 1 } = {}) {
    lastNow = now;
    const list = (Array.isArray(people) ? people : []).filter((p) => p && typeof p.id === "string").slice(0, Math.max(1, most));
    const here = new Map(list.map((p) => [p.id, p]));
    // a singer whose stream has stopped keeps their place for a while; only then are they let go
    for (const s of [...singers.values()]) {
      if (here.has(s.id)) { s.missing = null; continue; }
      if (s.missing === null) s.missing = now;
      if (now - s.missing > graceS) leave(s);
    }
    for (const [id, was] of remembered) if (now - was.at > rememberS) remembered.delete(id);
    const ids = [...new Set([...here.keys(), ...singers.keys()])].sort().slice(0, Math.max(1, most));
    const at = places(ids.length, width);
    const t = ctx.currentTime;
    bus.gain.setTargetAtTime(0.85 / Math.sqrt(Math.max(1, ids.length)), t, 0.3);
    const told = [];
    ids.forEach((id, i) => {
      const p = here.get(id) || null;
      const s = singers.get(id) || join(p, now);
      if (p) s.name = p.name;
      s.pan.pan.setTargetAtTime(at[i], t, 0.5);
      const reading = !!p && p.contact !== false && five(p.logp);
      const z = reading ? s.reading.step(p.logp, now) : null;
      if (!reading) s.reading.hold(now);
      let st;
      if (z) {
        s.z = z;
        if (s.state !== "singing") { s.state = "singing"; s.since = now; }
        st = s.harmony.feed(z, now, { gain, fade: 0.25 });
      } else if (reading) {                             // their first ten seconds: heard already, in the middle of each range
        if (s.state !== "calibrating") { s.state = "calibrating"; s.since = now; }
        st = s.harmony.feed(MIDDLE, now, { gain, fade: 0.25 });
      } else {                                          // no contact, or no stream for a moment: the last notes, quieter
        if (s.state !== "held") { s.state = "held"; s.since = now; }
        st = s.harmony.feed(s.z || MIDDLE, now, { gain: gain * heldGain, fade: 0.6 });
      }
      told.push({ id: s.id, name: s.name, state: s.state, place: at[i], z: s.z ? s.z.map((v) => Math.round(v * 100) / 100) : null,
                  notes: st.targets.slice(), cents: st.errors.map((v) => Math.round(v * 10) / 10) });
    });
    drone.feed(MIDDLE, now, { on: NONE, gain: ids.length ? gain : 0, fade: 0.4 });
    state.singers = ids.length;
    state.ticks += 1;
    if (typeof api.onTick === "function") {
      try { api.onTick({ t: now, singers: told }); } catch { /* a listener's fault is not the music's */ }
    }
    return told;
  }

  function start() {
    if (running) return;
    running = true;
    state.running = true;
    drone.start();
    for (const s of singers.values()) s.harmony.start();
  }
  function stop(fadeS = 0.5) {
    if (!running) return;
    running = false;
    state.running = false;
    drone.stop(fadeS);
    for (const s of [...singers.values()]) leave(s, fadeS);
    state.singers = 0;
  }

  const api = {
    feed, start, stop, state, onTick: null,
    setHeart: (h) => drone.setHeart(h),                 // a heart to follow: the drone beats with it, as for one head
    list: () => [...singers.values()].map((s) => ({ id: s.id, name: s.name, state: s.state })),
    /** The mapper's state of one singer (what the panel draws), or null. */
    stateOf: (id) => (singers.has(id) ? singers.get(id).harmony.state : null),
    get output() { return out; },
    get drone() { return drone; },
  };
  return api;
}

/** A singer's five notes as names ("3D 4F ..."), for a line of words. */
export function notesLine(notes) {
  return Array.isArray(notes) ? notes.map((n) => noteName(n)).join(" ") : "";
}
