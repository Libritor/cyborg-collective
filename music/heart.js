// A heart, heard: what a watch's or a strap's heart rate does to the music on the home page.
//
// The Wearables build of MuseLog sends `wearable` frames about once a second for a Garmin watch (source "garmin":
// the heart rate the watch broadcasts over Bluetooth) or a chest strap ("hr_strap"), only for a source the person
// switched on, and the band hears them only from a sharer who opened their headband to the music (relay.js,
// onWearable). This file keeps each such sharer's latest rate, with the lowest steady rate seen during the share
// standing for their rest, and says what the two musics change:
//   The Chains of Mar(G)off: the tempo follows the heart, folded into the band's range (96 to 160 bpm, the same
//     fold the day's piece applies to a recording's pulse); and a heart above its own rest raises the band's
//     arousal, which brings in the ghost kicks and busier drums.
//   Muse Harmony: the drone swells with every beat (harmonysynth.js); and above rest the voices hold each note for
//     less long and glide faster, so a quicker heart moves the harmony sooner.
// Pure, so node can test it (test_heart.js).

export const HEART_SOURCES = Object.freeze(["garmin", "hr_strap"]);
export const SOURCE_NAMES = Object.freeze({ garmin: "a Garmin watch", hr_strap: "a heart-rate strap" });
export const HEART_FRESH_S = 10;                 // a rate older than this is not a heart any more
export const TEMPO_WINDOW = Object.freeze([96, 160]);
export const LIFT_SPAN_BPM = 30;                 // this far above rest counts as fully lifted
const STEADY_N = 15;                             // a rest is the median of this many readings, never one reading

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The heart rate in a `wearable` frame, or null: a source that carries one, a plausible rate, contact not lost. */
export function heartFrame(frame) {
  if (!frame || typeof frame !== "object" || !HEART_SOURCES.includes(frame.source)) return null;
  const bpm = Number(frame.bpm);
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 230 || frame.contact === false) return null;
  return { source: frame.source, bpm, device: typeof frame.device === "string" ? frame.device.slice(0, 40) : "" };
}

/** A heart rate as a tempo the band can play: doubled or halved into the window. */
export function foldTempo(bpm, window = TEMPO_WINDOW) {
  let t = bpm;
  while (t < window[0]) t *= 2;
  while (t > window[1]) t /= 2;
  // the window is narrower than an octave, so a heart of 161 to 191 halves to below it: take the nearer edge
  if (t < window[0]) t = window[0] - t <= t * 2 - window[1] ? window[0] : window[1];
  return Math.round(t);
}

/** The hearts of the people the band is following, one per sharer. */
export function createHearts() {
  const hearts = new Map();          // pseudonym -> { source, bpm, device, at, recent: [], rest }

  function push(pseudonym, frame, at) {
    const h = heartFrame(frame);
    if (!h || typeof pseudonym !== "string" || !pseudonym) return false;
    const key = `${pseudonym}|${h.source}`;
    const one = hearts.get(key) || { pseudonym, source: h.source, recent: [], rest: null, low: null };
    one.bpm = h.bpm;
    one.device = h.device || one.device || "";
    one.at = at;
    one.recent.push(h.bpm);
    if (one.recent.length > STEADY_N) one.recent.shift();
    const steady = median(one.recent);
    // rest: the lowest steady rate of the share, a median of at least three readings so one odd reading cannot set
    // it; before there are three, the readings so far
    if (one.recent.length >= 3) one.low = one.low === null ? steady : Math.min(one.low, steady);
    one.rest = one.low ?? steady;
    hearts.set(key, one);
    return true;
  }

  function forget(pseudonym) {
    for (const key of [...hearts.keys()]) if (key.startsWith(`${pseudonym}|`)) hearts.delete(key);
  }

  /**
   * The heart the music follows among `pseudonyms` (the sharers it is playing): the freshest, a Garmin watch first
   * when two are equally fresh. Null when none has sent a rate in the last HEART_FRESH_S seconds.
   */
  function current(pseudonyms, at) {
    const wanted = new Set(pseudonyms || []);
    let best = null;
    for (const h of hearts.values()) {
      if (!wanted.has(h.pseudonym) || !(at - h.at <= HEART_FRESH_S)) continue;
      const better = !best || h.at > best.at + 1 || (Math.abs(h.at - best.at) <= 1 && h.source === "garmin" && best.source !== "garmin");
      if (better) best = h;
    }
    if (!best) return null;
    const lift = clamp((best.bpm - best.rest) / LIFT_SPAN_BPM, 0, 1);
    return { pseudonym: best.pseudonym, source: best.source, device: best.device, bpm: best.bpm, rest: best.rest, lift };
  }

  return { push, forget, current, get size() { return hearts.size; } };
}

/** The chains under a heart: the tempo it sets, and the mix with its arousal raised by the lift above rest. */
export function chainsFromHeart(mix, heart) {
  if (!heart) return { tempo: null, mix };
  const arousal = clamp(Math.max(Number(mix && mix.arousal) || 0, 0.35 + 0.6 * heart.lift), 0, 1);
  return { tempo: foldTempo(heart.bpm), mix: { ...mix, arousal } };
}

/** Muse Harmony under a heart: how long a note is held and the glide, and the beat for the drone. */
export function harmonyFromHeart(heart, base = { hold: 2, glide: 0.7 }) {
  if (!heart) return null;
  return {
    hold: base.hold * (1 - 0.6 * heart.lift),
    glide: base.glide * (1 - 0.5 * heart.lift),
    beatS: 60 / heart.bpm,
    depth: 0.9,
  };
}

/** What the note says a heart is doing to the music that is playing ("chains" or "harmony"). */
export function heartNote(engine, heart) {
  if (!heart) return "";
  const from = heart.source === "garmin" ? "A Garmin watch" : "A heart-rate strap";
  return engine === "harmony"
    ? `${from} is sending a heart rate (${Math.round(heart.bpm)} bpm): the drone swells with every beat, and the further the heart is above its own rest, the sooner the voices move and the faster they glide.`
    : `${from} is sending a heart rate (${Math.round(heart.bpm)} bpm): the band plays at the heart's pace (${foldTempo(heart.bpm)} bpm, folded into 96 to 160), and the further the heart is above its own rest, the busier the drums.`;
}

/** One line for the status and the note: whose heart, how fast, from what. */
export function heartWords(heart) {
  if (!heart) return "";
  const from = heart.source === "garmin" ? `a Garmin watch${heart.device ? ` (${heart.device})` : ""}` : (SOURCE_NAMES[heart.source] || heart.source);
  return `♥ ${Math.round(heart.bpm)} bpm from ${from}`;
}
