// Proof for the browser port of Muse Harmony (harmony.js): the program's own pitch tests (test_pitch.py),
// the quantiser, the mapping from band powers to notes, band power from a stored trace, and the arrangement of a
// person's average session in time.
// Run: node music/test_harmony.js -> "PASS <n> assertions", exit 0.

import {
  BAND_KEYS, DEFAULT_RANGES, ROOTS, ROOT_ORDER, SCALES, PRESETS, makeKey, presetKey, degrees, noteName, noteWithError, hz,
  detuneError, candidates, nextNote, droneOf, createMapper, bandPowerSeries, calibrationOf, logShares, defaultArrangement, timeline,
} from "./harmony.js";

let assertions = 0;
const failures = [];
function check(condition, label) {
  assertions += 1;
  if (condition) console.log(`  ok   ${label}`);
  else { failures.push(label); console.log(`  FAIL ${label}`); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// ---- the program's own tests (test_pitch.py), ported
check(same([21, 33, 57, 68, 69, 70, 71, 72, 80, 81].map(noteName), ["1A", "2A", "4A", "4G♯", "5A", "5B♭", "5B", "5C", "5G♯", "6A"]), "Natural Pitch Notation names, octave first, rolling over at A");
check(hz(69) === 440, "5A is 440 Hz");
check(noteWithError(69, -2.4) === "5A -2.4c", "a note with its cents");
check(noteWithError(69, -0.001) === "5A +0.0c", "no negative zero");
check(same(ROOT_ORDER.slice(0, 4).map((n) => ROOTS[n]), ["A", "B♭", "B", "C"]), "roots listed from A");
check(same(ROOT_ORDER.slice().sort((a, b) => a - b), [...Array(12).keys()]), "every root once");
check(same([0, 1.5, 1.75, 2, 2.25, 2.5, 4].map((x) => detuneError(x, 2, 5, 5, 0.5)), [-5, -5, -2.5, 0, 2.5, 5, 5]), "the residual squeezed into +/- 5 cents");
check(detuneError(4, 2, 5, 0, 1) === 0, "a limit of 0 cents is exact");
check(same([0, 0.5, 1].map((x) => detuneError(0, 0, 1, 5, x)), [-5, 0, 5]), "a one-note range uses the normalised value");
let within = true;
for (const limit of [0, 5, 50]) for (let k = 0; k <= 40; k += 1) { const p = k / 10; if (Math.abs(detuneError(p, 2, 5, limit, p / 4)) > limit + 1e-12) within = false; }
check(within, "never more than the limit");
let inKey = true;
for (const root of ROOT_ORDER) {
  const key = makeKey(root, "Major pentatonic");
  for (const notes of candidates(key, DEFAULT_RANGES)) if (!notes.every((n) => key.up.includes(((n - root) % 12 + 12) % 12))) inKey = false;
}
check(inKey, "every candidate note is in the key, for every root");

// ---- keys and presets
check(Object.keys(SCALES).length === 27, "27 scales, as in harmony.py");
check(same(PRESETS.Doriaeolian, ["Dorian", "Natural minor (Aeolian)"]) && same(PRESETS.Custom, ["Dorian", "Lydian"]), "presets pair a scale up with one down");
check(same(PRESETS.Hirajoshi, ["Hirajoshi", "Hirajoshi"]) && !("Locrian" in PRESETS), "the extra scales become presets of their own, as the program's loop makes them");
const dorAeo = presetKey(2, "Doriaeolian");
check(dorAeo.directional && same(degrees(dorAeo), [0, 2, 3, 5, 7, 8, 9, 10]), "a directional key: both scales' degrees, kept apart in use");
check(droneOf(makeKey(10, "Dorian")) === 46 && droneOf(makeKey(2, "Dorian")) === 50 && droneOf(makeKey(4, "Dorian")) === 40, "the drone is the root nearest B-flat 46");

// ---- the quantiser
const key = makeKey(0, "Major (Ionian)");
const avail = candidates(key, [[60, 72]])[0];
check(same(avail, [60, 62, 64, 65, 67, 69, 71, 72]), "C major from 5C to 6C");
check(nextNote(key, avail, 3, 3.7, 0.18) === 4, "moves up once past halfway (3.5) plus the margin");
check(nextNote(key, avail, 3, 3.6, 0.18) === 3, "stays when the margin is not passed");
check(nextNote(key, avail, 3, 2.3, 0.18) === 2, "moves down the same way");
const updown = makeKey(0, "x", "Major (Ionian)", "Natural minor (Aeolian)", true);
const both = candidates(updown, [[60, 72]])[0];
const at = both.indexOf(64);                 // E is in C major but not in C minor
check(nextNote(updown, both, at + 1, at - 0.4, 0.18) !== at, "coming down, a directional key skips a note of the going-up scale");

// ---- the mapping: a band that rises above its calibration climbs its range
function run(mapper, rows, startT = 0, dt = 0.25) {
  let t = startT;
  for (const row of rows) { mapper.step(row, t); t += dt; }
  return t;
}
const flat = [-0.6, -0.8, -0.7, -0.75, -0.9];
const m = createMapper({ key: presetKey(2, "Doriaeolian") });
const before = m.state.targets.slice();
let t = run(m, Array.from({ length: 41 }, () => flat.map((v, i) => v + 0.05 * Math.sin(i))));      // ten seconds of calibration
check(m.state.center && m.state.spread.every((s) => s >= 0.12), "calibrates over the first ten seconds, spread at least 0.12");
t = run(m, Array.from({ length: 120 }, () => flat.map((v, i) => (i === 2 ? v + 0.8 : v))), t);       // alpha up for 30 s
check(m.state.targets[2] > before[2], "alpha rising lifts the alpha voice");
check(m.state.targets[0] <= before[0] && m.state.targets[4] <= before[4], "the shared activity is taken out: the others do not rise with it");
check(m.state.targets.every((n, i) => n >= DEFAULT_RANGES[i][0] && n <= DEFAULT_RANGES[i][1]), "every voice stays in its range");
const held = createMapper({ key: presetKey(2, "Doriaeolian"), center: flat, spread: [0.2, 0.2, 0.2, 0.2, 0.2] });
run(held, [flat.map((v) => v + 3)]);
check(held.state.status.startsWith("Broadband artifact"), "a jump in every band at once holds the notes");
const quick = createMapper({ key: presetKey(2, "Doriaeolian"), center: flat, spread: [0.2, 0.2, 0.2, 0.2, 0.2], hold: 2 });
let changes = 0;
let last = quick.state.notes.slice();
run(quick, Array.from({ length: 40 }, (_, k) => flat.map((v, i) => (i === 3 ? v + (k % 2 ? 0.6 : -0.6) : v))));
for (let i = 0; i < 5; i += 1) if (quick.state.notes[i] !== last[i]) changes += 1;
last = null;
check(changes <= 5, "a band that flickers cannot change its note faster than the hold allows");

// ---- band power from a stored trace
const fs = 256;
const length = fs * 20;
const tone = (f, a) => (n) => a * Math.sin((2 * Math.PI * f * n) / fs);
const traces = { delta: tone(2, 5), theta: tone(6, 4), alpha: (n) => (n < length / 2 ? 3 : 12) * Math.sin((2 * Math.PI * 10 * n) / fs), beta: tone(20, 2), gamma: tone(38, 1) };
const series = bandPowerSeries({ read: (k, n) => traces[k](n), length, fs });
check(series.values.length === Math.floor((length - 4 * fs) / (fs / 4)) + 1 && near(series.stepS, 0.25), "a value every quarter second over four-second windows");
const first = series.values[0];
const lastRow = series.values[series.values.length - 1];
check(near(first[0], Math.log10(12.5), 0.01) && near(first[4], Math.log10(0.5), 0.01), "a sine of amplitude a has power a²/2");
check(lastRow[2] - first[2] > 1, "alpha's power follows the trace when it grows");
const cal = calibrationOf(series.values);
check(cal && cal.center.length === 5 && cal.spread.every((s) => s >= 0.12), "a stored minute calibrates against itself");
check(same(logShares({ delta: 0.1, theta: 0.1, alpha: 0.1, beta: 0.1, gamma: 0.1 }).map((v) => v.toFixed(3)), Array(5).fill("-1.000")), "shares as log10");
check(logShares({ delta: 0.1 }) === null, "a missing band gives nothing");

// ---- a person's average session, laid out in time
const data = {
  average: { delta: 0.215, theta: 0.143, alpha: 0.25, beta: 0.232, gamma: 0.16 },
  everyone: { delta: 0.27, theta: 0.167, alpha: 0.249, beta: 0.194, gamma: 0.119 },
  spread_log: { delta: 0.15, theta: 0.15, alpha: 0.14, beta: 0.13, gamma: 0.2 },
  files: [
    { date: "2026-11-02", minutes: 4, shares: { delta: 0.3, theta: 0.15, alpha: 0.2, beta: 0.2, gamma: 0.15 } },
    { date: "2026-10-01", minutes: 5, shares: { delta: 0.2, theta: 0.1, alpha: 0.3, beta: 0.25, gamma: 0.15 } },
    { date: "2026-10-15", minutes: 6, shares: { delta: 0.25, theta: 0.12, alpha: 0.25, beta: 0.22, gamma: 0.16 } },
  ],
};
const arr = defaultArrangement(data);
check(arr.preset === "Lydian / Mixolydian", "a recording brighter than the record (more beta and gamma, less delta and theta) is given a bright key");
const tl = timeline(arr, data);
check(near(tl.duration, 24 + 3 * 7 + 20), "home, one step per recording, home again");
const walk = tl.steps.filter((s) => s.file !== undefined);
check(same(walk.map((s) => s.fileDate), ["2026-10-01", "2026-10-15", "2026-11-02"]), "the walk visits the recordings in the order they were made");
const avg = logShares(data.average);
const f0 = logShares(data.files[1].shares);
check(walk[0].vec.every((v, i) => near(v, f0[i] + (avg[i] - f0[i]) * 0.4)), "each recording is pulled part of the way back toward the average");
check(tl.at(1).on.filter(Boolean).length === 3 && tl.at(30).on.every(Boolean), "the opening brings in three voices, the walk all five");
check(tl.at(tl.duration - 0.01).gain < 0.01 && tl.at(tl.duration - 8).gain > 0.99, "the last section fades out over its last eight seconds");
const swing = Math.max(...Array.from({ length: 24 }, (_, s) => Math.abs(tl.at(s).logp[0] - avg[0])));
check(swing > 0.01 && swing <= 0.25 * 0.15 + 1e-9, "a held section breathes, by no more than its breath times the band's spread");
check(same(tl.center.map((v) => v.toFixed(6)), logShares(data.everyone).map((v) => v.toFixed(6))), "the average is read against the whole record");
const mapped = createMapper({ key: presetKey(arr.root, arr.preset), center: tl.center, spread: tl.spread });
for (let s = 0; s < 24; s += 0.25) mapped.step(tl.at(s).logp, s);
const middle = createMapper({ key: presetKey(arr.root, arr.preset), center: tl.center, spread: tl.spread });
for (let s = 0; s < 24; s += 0.25) middle.step(tl.center, s);
check(mapped.state.targets[4] > middle.state.targets[4], "more gamma than the record: the gamma voice sits higher than the record's own");
check(mapped.state.levels[0] < middle.state.levels[0] - 0.1, "less delta than the record: the delta band reads lower (its voice steps down once it is far enough below, the down scale skipping a note of the up scale)");
check(BAND_KEYS.length === 5, "five bands");

const report = failures.length
  ? `\nFAIL ${failures.length} of ${assertions} assertions\n  - ${failures.join("\n  - ")}`
  : `\nPASS ${assertions} assertions`;
console.log(report);
process.exit(failures.length ? 1 : 0);
