// Muse Harmony, in the browser: the part with no sound in it.
//
// A port of Muse Harmony 2.1.3 (Python: harmony.py, config.py and the analysis loop of engine.py), shared with the
// Collective as a folder of its own. Five EEG bands each hold one sustained voice that moves along a scale, over a
// drone on the key's root. A band's power is read against a calibration (its median and spread over the first ten
// seconds), the activity all five share is taken out, the rest is smoothed, and the voice steps to the next note of
// the scale only when the band has moved past it by more than a margin and the note has been held long enough.
// Notes are named in Natural Pitch Notation: the octave first, 5A = 440 Hz, and the octave rolls over at A.
//
// This file is pure, so node can test it (test_harmony.js); harmonysynth.js makes the sound, harmonypanel.js draws
// the notes, and average.js plays a person's average session through it.

export const BAND_KEYS = Object.freeze(["delta", "theta", "alpha", "beta", "gamma"]);
export const BAND_NAMES = Object.freeze(["Delta", "Theta", "Alpha", "Beta", "Gamma"]);
// The same red to violet as the program's own palette ("Aurora"), delta first.
export const BAND_COLORS = Object.freeze(["#f05252", "#f39a45", "#72ce80", "#48b8e9", "#a28bfa"]);
export const DEFAULT_RANGES = Object.freeze([[34, 43], [46, 55], [58, 67], [70, 79], [82, 91]]);   // MIDI, one range per band
export const DEFAULT_BIASES = Object.freeze([0, -0.13, 0.09, -0.18, 0.17]);
export const DEFAULT_VOLUMES = Object.freeze([0.45, 0.55, 0.6, 0.25, 0.12]);
export const DEFAULTS = Object.freeze({
  tau: 2, hyst: 0.18, glide: 0.7, hold: 2, master: 0.18,      // the program's "params" row, in its order
  contrast: 0.3, drone: 0.2, detune: 5, calibrateS: 10, minSpread: 0.12,
});
export const MAX_DETUNE_CENTS = 50;

export const ROOTS = Object.freeze(["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "G♯", "A", "B♭", "B"]);
export const ROOT_ORDER = Object.freeze([9, 10, 11, 0, 1, 2, 3, 4, 5, 6, 7, 8]);     // A first, as the program lists them

const STANDARD = {
  "Major pentatonic": [0, 2, 4, 7, 9],
  "Minor pentatonic": [0, 3, 5, 7, 10],
  "Major (Ionian)": [0, 2, 4, 5, 7, 9, 11],
  "Natural minor (Aeolian)": [0, 2, 3, 5, 7, 8, 10],
  "Dorian": [0, 2, 3, 5, 7, 9, 10],
  "Lydian": [0, 2, 4, 6, 7, 9, 11],
  "Mixolydian": [0, 2, 4, 5, 7, 9, 10],
  "Phrygian": [0, 1, 3, 5, 7, 8, 10],
  "Harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "Whole tone": [0, 2, 4, 6, 8, 10],
  "Chromatic": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
const EXTRA = {
  "Locrian": [0, 1, 3, 5, 6, 8, 10], "Melodic minor": [0, 2, 3, 5, 7, 9, 11], "Lydian dominant": [0, 2, 4, 6, 7, 9, 10],
  "Double harmonic": [0, 1, 4, 5, 7, 8, 11], "Hirajoshi": [0, 2, 3, 7, 8], "Octatonic W-H": [0, 2, 3, 5, 6, 8, 9, 11],
  "Octatonic H-W": [0, 1, 3, 4, 6, 7, 9, 10], "Enigmatic": [0, 1, 4, 6, 8, 10, 11], "Lydiaeolian": [0, 2, 3, 6, 7, 8, 10],
  "Major-minor hybrid": [0, 2, 3, 4, 5, 7, 9, 10], "Hungarian minor": [0, 2, 3, 6, 7, 8, 11], "Prometheus": [0, 2, 4, 6, 9, 10],
  "Blues minor": [0, 3, 5, 6, 7, 10], "Insen": [0, 1, 5, 7, 10], "Neapolitan minor": [0, 1, 3, 5, 7, 8, 11],
  "Neapolitan major": [0, 1, 3, 5, 7, 9, 11],
};
export const SCALES = Object.freeze({ ...STANDARD, ...EXTRA });

// A preset names a scale for going up and one for coming down. Doriaeolian and Mixolocrian are the program's own
// experimental readings, which its README says are not verified definitions.
const PRESET_LIST = {
  "Doriaeolian": ["Dorian", "Natural minor (Aeolian)"], "Mixolocrian": ["Mixolydian", "Locrian"],
  "Phrydorian": ["Dorian", "Phrygian"], "Lydian / Aeolian": ["Lydian", "Natural minor (Aeolian)"],
  "Classical melodic minor": ["Melodic minor", "Natural minor (Aeolian)"], "Major / minor pentatonic": ["Major pentatonic", "Minor pentatonic"],
  "Lydian / Mixolydian": ["Lydian", "Mixolydian"], "Ionian / Phrygian": ["Major (Ionian)", "Phrygian"],
  "Dorian / harmonic minor": ["Dorian", "Harmonic minor"], "Whole tone / Lydian": ["Whole tone", "Lydian"],
  "Octatonic alternating": ["Octatonic W-H", "Octatonic H-W"], "Neapolitan alternating": ["Neapolitan major", "Neapolitan minor"],
};
for (const name of Object.keys(SCALES).slice(Object.keys(STANDARD).length + 2)) if (!(name in PRESET_LIST)) PRESET_LIST[name] = [name, name];
PRESET_LIST.Custom = ["Dorian", "Lydian"];
export const PRESETS = Object.freeze(PRESET_LIST);

const mod = (n, m) => ((n % m) + m) % m;
const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A key: its root (a pitch class, C = 0), the scale for going up, the one for coming down, and whether they differ in use. */
export function makeKey(root, name, up = null, down = null, directional = false) {
  const scale = (n) => {
    const s = SCALES[n];
    if (!s) throw new Error(`no scale called ${n}`);
    return s.slice();
  };
  return { root: mod(root, 12), name, up: scale(up || name), down: scale(down || name), directional: !!directional };
}

/** A key from a preset's name: its two scales, used one up and one down when they differ. */
export function presetKey(root, preset) {
  const pair = PRESETS[preset];
  if (!pair) return makeKey(root, preset in SCALES ? preset : "Major pentatonic");
  return makeKey(root, preset, pair[0], pair[1], pair[0] !== pair[1]);
}

export function degrees(key) {
  return [...new Set([...key.up, ...key.down])].sort((a, b) => a - b);
}

/** Natural Pitch Notation: 1A = 27.5 Hz, 5A = 440 Hz, the octave rolls over at A. */
export function noteName(n) {
  n = Math.trunc(n);
  return `${Math.floor((n - 9) / 12)}${ROOTS[mod(n, 12)]}`;
}

export function noteWithError(n, cents) {
  const c = Math.abs(cents) < 0.05 ? 0 : cents;          // no "-0.0"
  return `${noteName(n)} ${c < 0 ? "-" : "+"}${Math.abs(c).toFixed(1)}c`;
}

export function hz(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * Where the band sits inside its note, as cents off it: the residual within a quantiser cell, squeezed into
 * +/- limit. Position is in scale-degree units. A range of one note uses the normalised value instead.
 */
export function detuneError(position, index, count, limit, normalized) {
  const residual = count > 1 ? 2 * (position - index) : 2 * normalized - 1;
  return limit * clip(residual, -1, 1);
}

/** For each band, the notes of its range that are in the key (either scale). */
export function candidates(key, ranges) {
  const deg = new Set(degrees(key));
  return ranges.map(([lo, hi]) => {
    const out = [];
    for (let n = lo; n <= hi; n += 1) if (deg.has(mod(n - key.root, 12))) out.push(n);
    return out;
  });
}

/**
 * The note a voice moves to: the next one in the direction the band is going (in the going-up scale when it rises,
 * the coming-down one when it falls, if the key keeps them apart), but only once the band is past the halfway
 * point to it by more than the margin `hyst`. Otherwise the voice stays.
 */
export function nextNote(key, available, old, position, hyst) {
  const direction = position > old ? 1 : -1;
  const allowed = new Set(key.directional ? (direction > 0 ? key.up : key.down) : degrees(key));
  for (let j = old + direction; direction > 0 ? j < available.length : j > -1; j += direction) {
    if (allowed.has(mod(available[j] - key.root, 12))) return direction * (position - (old + j) / 2) > hyst ? j : old;
  }
  return old;
}

/** The drone: the key's root nearest the program's B-flat (MIDI 46). */
export function droneOf(key) {
  return 46 + (mod(key.root - 10 + 6, 12) - 6);
}

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pstdev = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

/**
 * The analysis loop of engine.py, one step at a time: log band powers in, a note and its cents for each voice out.
 * `center` and `spread` may be given (a stored average session is read against the whole record); without them the
 * first `calibrateS` seconds are the calibration, as in the program.
 */
export function createMapper({
  key = makeKey(10, "Major pentatonic"), ranges = DEFAULT_RANGES, biases = DEFAULT_BIASES,
  contrast = DEFAULTS.contrast, tau = DEFAULTS.tau, hyst = DEFAULTS.hyst, hold = DEFAULTS.hold,
  detune = DEFAULTS.detune, calibrateS = DEFAULTS.calibrateS, minSpread = DEFAULTS.minSpread,
  center = null, spread = null, artifactHold = true,
} = {}) {
  const state = {
    key, ranges, scales: [], counts: [], notes: [0, 0, 0, 0, 0], smooth: [2, 2, 2, 2, 2], changed: [0, 0, 0, 0, 0],
    directions: [0, 0, 0, 0, 0], targets: [0, 0, 0, 0, 0], errors: [0, 0, 0, 0, 0], levels: [0.5, 0.5, 0.5, 0.5, 0.5],
    active: [true, true, true, true, true], drone: 46, center: center ? center.slice() : null,
    spread: spread ? spread.map((s) => Math.max(s, minSpread)) : null, baseline: [], start: null, last: null,
    status: center ? "Ready" : "Starting",
  };
  const settings = { biases: biases.slice(), contrast, tau, hyst, hold, detune };

  function placeNotes(now) {
    state.scales = candidates(state.key, state.ranges);
    state.counts = state.scales.map((v) => Math.max(1, v.length));
    state.notes = state.smooth.map((s, i) => Math.round(clip(s / 4 + settings.biases[i], 0, 1) * (state.counts[i] - 1)));
    state.changed = state.notes.map(() => now);
    state.active = state.scales.map((v) => v.length > 0);
    state.targets = state.scales.map((v, i) => (v.length ? v[state.notes[i]] : state.targets[i]));
    state.errors = [0, 0, 0, 0, 0];
    state.drone = droneOf(state.key);
  }
  placeNotes(0);

  function setKey(next, ranges = state.ranges, now = state.last || 0) {
    state.key = next;
    state.ranges = ranges;
    placeNotes(now);
  }

  /** A new calibration: given (a stored minute read against itself), or null to take the next ten seconds, as the program's button does. */
  function calibrate(nextCenter = null, nextSpread = null) {
    state.center = nextCenter ? nextCenter.slice() : null;
    state.spread = nextCenter && nextSpread ? nextSpread.map((s) => Math.max(s, minSpread)) : null;
    state.baseline = [];
    state.start = null;
    state.smooth = [2, 2, 2, 2, 2];
    placeNotes(state.last || 0);
    state.status = state.center ? "Ready" : "Starting";
  }

  /** One step: `logp` is the five bands' log10 power (delta first), `now` in seconds. */
  function step(logp, now) {
    if (!Array.isArray(logp) || logp.length !== 5 || !logp.every(Number.isFinite)) return state;
    if (state.start === null) { state.start = now; state.last = now; }
    const dt = Math.min(1, Math.max(0, now - state.last));
    state.last = now;
    if (!state.center) {
      state.baseline.push(logp.slice());
      state.status = `Calibrating: ${Math.max(0, Math.round(calibrateS - (now - state.start)))} s`;
      if (now - state.start >= calibrateS && state.baseline.length) {
        state.center = [0, 1, 2, 3, 4].map((i) => median(state.baseline.map((row) => row[i])));
        state.spread = [0, 1, 2, 3, 4].map((i) => Math.max(pstdev(state.baseline.map((row) => row[i])), minSpread));
      }
      return state;
    }
    let z = logp.map((v, i) => (v - state.center[i]) / state.spread[i]);
    if (artifactHold && z.filter((v) => v > 7).length >= 3) {
      state.status = "Broadband artifact: holding notes";
      return state;
    }
    const mean = z.reduce((a, b) => a + b, 0) / 5;
    z = z.map((v) => v - settings.contrast * mean);
    const k = 1 - Math.exp(-dt / Math.max(0.05, settings.tau));
    const limit = clip(settings.detune, 0, MAX_DETUNE_CENTS);
    for (let i = 0; i < 5; i += 1) {
      const desired = clip(2 + z[i] * 0.85, 0, 4);
      state.smooth[i] += (desired - state.smooth[i]) * k;
      const normalized = clip(state.smooth[i] / 4 + settings.biases[i], 0, 1);
      const position = normalized * (state.counts[i] - 1);
      if (!state.scales[i].length) continue;
      const old = state.notes[i];
      if (now - state.changed[i] >= settings.hold) {
        state.notes[i] = nextNote(state.key, state.scales[i], old, position, settings.hyst);
        if (state.notes[i] !== old) { state.changed[i] = now; state.directions[i] = state.notes[i] > old ? 1 : -1; }
      }
      state.errors[i] = detuneError(position, state.notes[i], state.counts[i], limit, normalized);   // hold governs note changes only
      state.targets[i] = state.scales[i][state.notes[i]];
    }
    state.levels = state.smooth.map((s) => s / 4);
    state.status = "Playing";
    return state;
  }

  return { state, settings, step, setKey, calibrate };
}

/**
 * Band power through a stored minute: the five band-passed traces (eegbands.js splitBands, read(key, n)) squared
 * and averaged over a window, every `stepS` seconds, as log10. The program uses a four-second Welch window; this
 * is the same window on traces already split into bands.
 */
export function bandPowerSeries({ read, length, fs, windowS = 4, stepS = 0.25 }) {
  const win = Math.max(1, Math.round(windowS * fs));
  const hop = Math.max(1, Math.round(stepS * fs));
  if (!(length >= win)) return { stepS, values: [] };
  const sums = BAND_KEYS.map((key) => {
    const acc = new Float64Array(length + 1);
    for (let n = 0; n < length; n += 1) {
      const v = read(key, n);
      acc[n + 1] = acc[n] + (Number.isFinite(v) ? v * v : 0);
    }
    return acc;
  });
  const values = [];
  for (let s = 0; s + win <= length; s += hop) {
    values.push(sums.map((acc) => Math.log10(Math.max((acc[s + win] - acc[s]) / win, 1e-12))));
  }
  return { stepS: hop / fs, values };
}

/** The median and spread of a series, per band: a stored minute is read against itself. */
export function calibrationOf(values, minSpread = DEFAULTS.minSpread) {
  if (!values.length) return null;
  return {
    center: [0, 1, 2, 3, 4].map((i) => median(values.map((row) => row[i]))),
    spread: [0, 1, 2, 3, 4].map((i) => Math.max(pstdev(values.map((row) => row[i])), minSpread)),
  };
}

/** Five log10 values from shares of power ({delta: 0.27, ...}); null when a band is missing. */
export function logShares(shares) {
  if (!shares) return null;
  const out = BAND_KEYS.map((k) => (Number.isFinite(shares[k]) && shares[k] > 0 ? Math.log10(shares[k]) : NaN));
  return out.every(Number.isFinite) ? out : null;
}

// ------------------------------------------------------------------ a person's average session, arranged

/**
 * What a person's music.json holds (written by build_people.py): `average` and `everyone` (each band's share of
 * the power, weighted by length), `spread_log` (how far one recording's log share strays, across the record), and
 * `files` (each usable recording's shares and date). An arrangement says how to play them: sections, in order,
 * each a stretch of time over a vector of band powers (the average, the whole record, or the person's own
 * recordings one after another), with the voices that sound in it and how much they breathe.
 */
export function defaultArrangement(data) {
  const avg = logShares(data && data.average);
  const all = logShares(data && data.everyone);
  const sd = (data && data.spread_log) || {};
  const z = (k, i) => (avg && all && sd[k] > 0 ? (avg[i] - all[i]) / sd[k] : 0);
  const bright = z("beta", 3) + z("gamma", 4) - z("delta", 0) - z("theta", 1);
  const calm = z("alpha", 2);
  const preset = bright > 0.6 ? "Lydian / Mixolydian" : calm > 0.3 ? "Doriaeolian" : "Major / minor pentatonic";
  const files = Array.isArray(data && data.files) ? data.files.length : 0;
  return {
    by: "rule", title: "The average session", root: 2, preset, glide: 1.2, hold: 2.5, tau: 2.5, detune: 5, echo: 0.22, drone: 0.2,
    sections: [
      { kind: "home", label: "the average", seconds: 24, voices: ["delta", "theta", "alpha"], breath: 0.25 },
      ...(files ? [{ kind: "walk", label: "each recording", each: 7, pull: 0.4, max: 12, order: "date", breath: 0.15 }] : []),
      { kind: "home", label: "the average again", seconds: 20, breath: 0.25, fadeOut: 8 },
    ],
    why: ["No arrangement was written for this page, so a rule chose the key from the band balance."],
  };
}

const BREATH_PERIODS = [23, 17, 29, 13, 19];        // seconds: slow, and never in step

/**
 * The arrangement laid out in time: at(t) gives the band powers to play at second t (log10, delta first), the
 * section, which voices sound, and how loud the piece is there. A walk visits the person's recordings, each pulled
 * part of the way back toward their average so the piece stays theirs; every section breathes a little around
 * its vector so a held chord still moves.
 */
export function timeline(arrangement, data) {
  const avg = logShares(data.average);
  const all = logShares(data.everyone) || avg;
  if (!avg) throw new Error("no average session");
  const sd = BAND_KEYS.map((k) => (data.spread_log && data.spread_log[k] > 0 ? data.spread_log[k] : 0.15));
  const files = (Array.isArray(data.files) ? data.files : []).map((f, i) => ({ ...f, index: i, log: logShares(f.shares) })).filter((f) => f.log);
  const steps = [];
  let t = 0;
  for (const [n, s] of (arrangement.sections || []).entries()) {
    const voices = Array.isArray(s.voices) && s.voices.length ? s.voices : BAND_KEYS;
    const on = BAND_KEYS.map((k) => voices.includes(k));
    const base = { section: n, label: s.label || s.kind, on, breath: Number.isFinite(s.breath) ? s.breath : 0.2, gain: Number.isFinite(s.gain) ? s.gain : 1 };
    if (s.kind === "walk") {
      let pick = Array.isArray(s.files) ? s.files.map((i) => files.find((f) => f.index === i)).filter(Boolean) : files.slice();
      if (s.order === "date") pick.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      if (s.order === "far") pick.sort((a, b) => dist(b.log, avg) - dist(a.log, avg));
      pick = pick.slice(0, Number.isInteger(s.max) ? s.max : 12);
      const pull = clip(Number.isFinite(s.pull) ? s.pull : 0.4, 0, 1);
      for (const f of pick) {
        const vec = f.log.map((v, i) => v + (avg[i] - v) * pull);
        steps.push({ ...base, from: t, to: t + (s.each || 7), vec, file: f.index, fileDate: f.date || null });
        t += s.each || 7;
      }
    } else {
      const vec = s.kind === "everyone" ? all.slice() : avg.slice();
      steps.push({ ...base, from: t, to: t + (s.seconds || 20), vec, fadeIn: s.fadeIn || 0, fadeOut: s.fadeOut || 0 });
      t += s.seconds || 20;
    }
  }
  const duration = t;
  function at(time) {
    const x = clip(time, 0, Math.max(0, duration - 1e-6));
    const st = steps.find((s) => x >= s.from && x < s.to) || steps[steps.length - 1];
    const logp = st.vec.map((v, i) => v + st.breath * sd[i] * Math.sin((2 * Math.PI * time) / BREATH_PERIODS[i] + i * 1.3));
    let gain = st.gain;
    if (st.fadeIn) gain *= clip((x - st.from) / st.fadeIn, 0, 1);
    if (st.fadeOut) gain *= clip((st.to - x) / st.fadeOut, 0, 1);
    return { logp, on: st.on, gain, section: st.section, label: st.label, file: st.file === undefined ? null : st.file, fileDate: st.fileDate || null };
  }
  return { duration, steps, at, center: all, spread: sd };
}

function dist(a, b) {
  return Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));
}
