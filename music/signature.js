// Calm or aroused: where a person's recordings sit in the whole record, and how their music shows it.
//
// build_people.py gives every recording one number, the balance of its fast bands to its slow ones,
// log10((beta + gamma) / (theta + alpha)) of the shares of band power, and writes into the person's music.json
// where each of their recordings falls among all the recordings of the record: its `place` (the share of the
// record below it, 0 to 1) and its `side` (the lowest third of the record is the calm side, the highest third the
// aroused side). A person who is often calm has most recordings on the calm side; one who is often aroused, on
// the other. This file turns that into sound, by the same rule for everyone:
//
//   the pulse   48 beats a minute at the calm end of the record, 132 at the aroused end
//   the bell    one stroke on every beat: a low note for a recording on the calm side, a middle note for one in
//               the middle, a high note for one on the aroused side. Where the piece plays the person's average,
//               the bell goes through their recordings in their proportions, so an often-calm person is heard as
//               mostly low strokes at a slow pace and an often-aroused one as mostly high strokes at a quick one
//   the voices  toward the calm end notes are held long, glide slowly and the low voices lead; toward the aroused
//               end they change sooner, glide quickly and the high voices lead
//   the chains  the band's tempo runs from 96 to 160 beats a minute the same way, and its bars follow the
//               person's recordings, quiet for a calm one and busy for an aroused one
//
// It is a balance of band power, not a reading of mood: muscle in the jaw or the forehead raises the fast bands
// too. Pure, so node can test it (test_signature.js); average.js plays it and pulse.js is the bell.

export const SIDES = Object.freeze(["calm", "middle", "aroused"]);
export const PULSE_BPM = Object.freeze([48, 132]);
export const CHAINS_BPM = Object.freeze([96, 160]);
export const HOLD_S = Object.freeze([3.2, 1.0]);         // how long a voice keeps a note: calm end, aroused end
export const GLIDE_S = Object.freeze([1.8, 0.45]);       // how slowly it slides to the next
export const SWELL = Object.freeze([0.5, 1.0]);          // how far the drone swells on a beat
// which voices lead (delta, theta, alpha, beta, gamma): a factor on each voice's own loudness
export const CALM_GAINS = Object.freeze([1.3, 1.25, 1.15, 0.6, 0.4]);
export const AROUSED_GAINS = Object.freeze([0.7, 0.8, 0.95, 1.7, 2.3]);
export const PATTERN_LENGTH = 12;
// the bell's stroke on each side: loudness, how long it rings (seconds), how much of its octave sounds with it
export const BELL = Object.freeze({
  calm: Object.freeze({ gain: 0.2, decay: 1.2, bright: 0.06 }),
  middle: Object.freeze({ gain: 0.22, decay: 0.75, bright: 0.18 }),
  aroused: Object.freeze({ gain: 0.24, decay: 0.4, bright: 0.38 }),
});

const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, p) => a + (b - a) * p;
const mod = (n, m) => ((n % m) + m) % m;

/** The side a place in the record is on: the lowest third is calm, the highest third aroused. */
export function sideOf(place) {
  return place < 1 / 3 ? "calm" : place > 2 / 3 ? "aroused" : "middle";
}

/** The balance of fast to slow, from shares of band power ({delta, theta, alpha, beta, gamma}); null when a band is missing. */
export function balanceOf(shares) {
  if (!shares) return null;
  const fast = shares.beta + shares.gamma;
  const slow = shares.theta + shares.alpha;
  return Number.isFinite(fast) && Number.isFinite(slow) && fast > 0 && slow > 0 ? Math.log10(fast / slow) : null;
}

/**
 * What music.json says about how calm or aroused the person's recordings are. `known` is false when the file was
 * written before recordings were placed (then nothing here steers the music). `lean` runs from -1 (every recording
 * on the calm side) to +1 (every one on the aroused side); `home` is the same as a place in the record, 0 to 1.
 */
export function readTendency(data) {
  const files = Array.isArray(data && data.files) ? data.files : [];
  const rows = files.map((f) => (f && Number.isFinite(f.place)
    ? { place: clip(f.place, 0, 1), side: SIDES.includes(f.side) ? f.side : sideOf(f.place), date: f.date || null }
    : null));
  const known = rows.length > 0 && rows.every(Boolean);
  const counts = { calm: 0, middle: 0, aroused: 0 };
  if (known) for (const r of rows) counts[r.side] += 1;
  const n = known ? rows.length : 0;
  const lean = n ? (counts.aroused - counts.calm) / n : 0;
  return { known, n, counts, lean, home: 0.5 + lean / 2, files: known ? rows : [] };
}

/** What a place in the record sounds like. */
export function soundOf(place) {
  const p = clip(Number.isFinite(place) ? place : 0.5, 0, 1);
  const bpm = lerp(PULSE_BPM[0], PULSE_BPM[1], p);
  return {
    place: p, side: sideOf(p), bpm, beatS: 60 / bpm,
    hold: lerp(HOLD_S[0], HOLD_S[1], p), glide: lerp(GLIDE_S[0], GLIDE_S[1], p), depth: lerp(SWELL[0], SWELL[1], p),
    gains: CALM_GAINS.map((g, i) => lerp(g, AROUSED_GAINS[i], p)),
  };
}

/** The pace of the person's own sections, in whole beats a minute, and the band's tempo for the chains. */
export function homeBpm(tendency) {
  return Math.round(lerp(PULSE_BPM[0], PULSE_BPM[1], clip(tendency.home, 0, 1)));
}
export function chainsBpm(tendency) {
  return Math.round(lerp(CHAINS_BPM[0], CHAINS_BPM[1], clip(tendency.home, 0, 1)));
}

/**
 * The bell's round: `length` strokes shared among the three sides as the counts are (largest remainders; on a tie
 * the side with more recordings gets the stroke), then spread out so each side comes round as evenly as it can.
 */
export function pattern(counts, length = PATTERN_LENGTH) {
  const total = SIDES.reduce((s, k) => s + Math.max(0, counts[k] || 0), 0);
  if (!total) return Array.from({ length }, () => "middle");
  const exact = SIDES.map((k) => (Math.max(0, counts[k] || 0) / total) * length);
  const slots = exact.map(Math.floor);
  const order = SIDES.map((k, i) => i).sort((a, b) => (exact[b] - slots[b]) - (exact[a] - slots[a]) || (counts[SIDES[b]] || 0) - (counts[SIDES[a]] || 0) || a - b);
  for (let i = 0, left = length - slots.reduce((a, b) => a + b, 0); left > 0; i += 1, left -= 1) slots[order[i % 3]] += 1;
  const placed = [0, 0, 0];
  const out = [];
  for (let i = 0; i < length; i += 1) {
    let best = -1;
    let owed = -Infinity;
    for (let s = 0; s < 3; s += 1) {
      if (placed[s] >= slots[s]) continue;
      const due = (slots[s] * (i + 1)) / length - placed[s];
      if (due > owed + 1e-9) { owed = due; best = s; }
    }
    placed[best] += 1;
    out.push(SIDES[best]);
  }
  return out;
}

/**
 * The bell's three notes in a key (MIDI): the root, placed between G below middle C and the F sharp above it so a
 * phone's speaker still carries it; the fifth above (or the scale's nearest to one); and the third above the
 * octave, major or minor as the scale has it.
 */
export function bellNotes(root, scaleDegrees = [0, 2, 4, 7, 9]) {
  const has = (d) => scaleDegrees.includes(d);
  const low = 55 + mod(root - 7, 12);
  const fifth = has(7) ? 7 : has(6) ? 6 : has(8) ? 8 : 7;
  const third = has(4) ? 4 : has(3) ? 3 : has(5) ? 5 : 4;
  return { calm: low, middle: low + fifth, aroused: low + 12 + third };
}

/** In words, for the line under the music: how the recordings lean. */
export function leanWords(tendency) {
  if (!tendency.known) return "";
  const { calm, middle, aroused } = tendency.counts;
  if (middle > calm + aroused && Math.abs(tendency.lean) < 0.15) return "mostly in the record's middle";
  if (tendency.lean >= 0.15) return "more often on the aroused side";
  if (tendency.lean <= -0.15) return "more often on the calm side";
  return tendency.lean > 0 ? "a little more often aroused than calm" : tendency.lean < 0 ? "a little more often calm than aroused" : "as often calm as aroused";
}

/**
 * For the chains: the band's tempo, and for each bar the place of one of the person's recordings. The recordings
 * are taken at even steps through their order from calmest to most aroused, so the bars are calm and aroused as
 * often as the recordings are, and then played in the order they were recorded.
 */
export function chainsPlan(tendency, bars = 16) {
  const bpm = chainsBpm(tendency);
  if (!tendency.known) return { bpm, arousal: Array.from({ length: bars }, () => 0.5) };
  const ranked = tendency.files.map((f, index) => ({ index, place: f.place })).sort((a, b) => a.place - b.place || a.index - b.index);
  const picked = [];
  for (let i = 0; i < bars; i += 1) picked.push(ranked[Math.min(ranked.length - 1, Math.floor(((i + 0.5) * ranked.length) / bars))]);
  picked.sort((a, b) => a.index - b.index || a.place - b.place);
  return { bpm, arousal: picked.map((f) => f.place) };
}
