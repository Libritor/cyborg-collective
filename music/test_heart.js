// Proof for heart.js (a Garmin watch's or a strap's heart rate steering the music) and for the relay's onWearable
// hook (consenting sharers only), using a sample Garmin share.
// Run: node music/test_heart.js -> "PASS <n> assertions", exit 0.

import { heartFrame, foldTempo, createHearts, chainsFromHeart, harmonyFromHeart, heartWords, heartNote, HEART_FRESH_S } from "./heart.js";
import { createRelay } from "./relay.js";

let assertions = 0;
const failures = [];
function check(condition, label) {
  assertions += 1;
  if (condition) console.log(`  ok   ${label}`);
  else { failures.push(label); console.log(`  FAIL ${label}`); }
}

// a sample of what the Wearables build sends for a Garmin watch, once a second
const garmin = (bpm, extra = {}) => ({ t: "wearable", source: "garmin", ts: 0, bpm, rr_ms: [], contact: null, rmssd_ms: null, sdnn_ms: null, rr_count_60s: 0, device: "Forerunner 265", maker: "Garmin", ...extra });

// ---- frames
check(heartFrame(garmin(72)).bpm === 72 && heartFrame(garmin(72)).device === "Forerunner 265", "a Garmin frame gives its heart rate and model");
check(heartFrame({ t: "wearable", source: "hr_strap", bpm: 64 }).source === "hr_strap", "a strap's frame counts as well");
check(heartFrame({ t: "wearable", source: "oura", resting_hr: 52 }) === null, "a ring's daily summary does not: it is not a live heart");
check(heartFrame(garmin(null)) === null && heartFrame(garmin(12)) === null && heartFrame(garmin(400)) === null, "no rate, or an impossible one, is no heart");
check(heartFrame(garmin(70, { contact: false })) === null, "a sensor that says it lost contact is no heart");

// ---- tempo
check(foldTempo(60) === 120 && foldTempo(72) === 144 && foldTempo(100) === 100, "a heart folds into the band's 96 to 160 bpm");
check(foldTempo(170) === 160 && foldTempo(180) === 96, "a heart that halves to below the window takes the nearer edge");
let inside = true;
for (let b = 30; b <= 230; b += 1) { const t = foldTempo(b); if (t < 96 || t > 160) inside = false; }
check(inside, "every heart from 30 to 230 bpm lands inside the window");
check(foldTempo(50) === 100 && foldTempo(48) === 96 && foldTempo(45) === 96, "a slow heart is doubled until it is in range (45 doubles past it: the nearer edge)");

// ---- hearts over a share: rest, lift, freshness
const hearts = createHearts();
for (let s = 0; s < 30; s += 1) hearts.push("calm-heron-12", garmin(64 + (s % 3)), 1000 + s);
let h = hearts.current(["calm-heron-12"], 1029);
check(h && h.source === "garmin" && h.rest >= 64 && h.rest <= 66, "at rest, the rest is the steady rate", JSON.stringify(h));
check(h.lift < 0.1, "and the lift is near nothing");
for (let s = 30; s < 60; s += 1) hearts.push("calm-heron-12", garmin(94), 1000 + s);
h = hearts.current(["calm-heron-12"], 1059);
check(h.bpm === 94 && h.rest <= 66 && h.lift > 0.9, "a heart 30 bpm over its rest is fully lifted; the rest stays the lowest steady rate", JSON.stringify(h));
check(hearts.current(["calm-heron-12"], 1059 + HEART_FRESH_S + 1) === null, "after ten silent seconds there is no heart");
check(hearts.current(["someone-else"], 1059) === null, "only the sharers the music is playing count");
hearts.push("calm-heron-12", { t: "wearable", source: "hr_strap", bpm: 80, device: "Polar H10" }, 1059);
check(hearts.current(["calm-heron-12"], 1059).source === "garmin", "a watch and a strap equally fresh: the Garmin watch is followed");
const spike = createHearts();
spike.push("x", garmin(40), 0);
for (let s = 1; s < 20; s += 1) spike.push("x", garmin(70), s);
check(spike.current(["x"], 19).rest >= 69, "one odd first reading does not become the rest");
const early = createHearts();
for (let s = 0; s < 3; s += 1) early.push("y", garmin(64), s);
for (let s = 3; s < 30; s += 1) early.push("y", garmin(98), s);
check(early.current(["y"], 29).rest === 64 && early.current(["y"], 29).lift === 1, "a heart that speeds up three readings into the share is lifted: the rest it set stays");
hearts.forget("calm-heron-12");
check(hearts.current(["calm-heron-12"], 1059) === null, "a sharer who leaves takes their heart along");

// ---- what each music does with it
const resting = { bpm: 64, lift: 0, source: "garmin", device: "Forerunner 265" };
const racing = { bpm: 110, lift: 1, source: "garmin", device: "Forerunner 265" };
const c0 = chainsFromHeart({ C: 0.4, arousal: 0.2 }, resting);
const c1 = chainsFromHeart({ C: 0.4, arousal: 0.2 }, racing);
check(c0.tempo === 128 && c1.tempo === 110, "the chains play at the heart's pace, folded");
check(Math.abs(c0.mix.arousal - 0.35) < 1e-9 && Math.abs(c1.mix.arousal - 0.95) < 1e-9 && c1.mix.C === 0.4, "above rest the band's arousal rises (to 0.95 at +30 bpm); the rest of the mix is kept");
check(chainsFromHeart({ arousal: 0.99 }, resting).mix.arousal === 0.99, "a heart never calms a band the headband has made busy");
check(chainsFromHeart({ arousal: 0.2 }, null).tempo === null, "no heart, no change");
const m0 = harmonyFromHeart(resting);
const m1 = harmonyFromHeart(racing);
check(Math.abs(m0.beatS - 60 / 64) < 1e-9 && m0.hold === 2 && m0.glide === 0.7, "Muse Harmony at rest: a beat per heartbeat, its own hold and glide");
check(Math.abs(m1.hold - 0.8) < 1e-9 && Math.abs(m1.glide - 0.35) < 1e-9, "a racing heart: notes held 0.8 s instead of 2, glides twice as fast");
check(harmonyFromHeart(null) === null, "no heart, Muse Harmony as it was");
check(heartWords(resting) === "♥ 64 bpm from a Garmin watch (Forerunner 265)", "the status line names the watch");
check(heartNote("chains", resting).includes("128 bpm") && heartNote("harmony", resting).includes("drone swells"), "the note says what the heart does to the music that is playing");

// ---- the relay hands wearable frames over for consenting sharers only
const seen = [];
const relay = createRelay({ url: null, onWearable: (who, frame) => seen.push([who, frame.source, frame.bpm]) });
relay.ingest({ t: "snapshot", people: [
  { pseudonym: "calm-heron-12", playable: true, last: { wearables: { garmin: { bpm: 66, device: "Forerunner 265" } } } },
  { pseudonym: "shy-lynx-03", playable: false, last: { wearables: { garmin: { bpm: 90 } } } },
] });
check(seen.length === 1 && seen[0][0] === "calm-heron-12" && seen[0][1] === "garmin" && seen[0][2] === 66, "a snapshot seeds the watch of a sharer already playing; one who did not open to the music is left out");
relay.ingest({ pseudonym: "calm-heron-12", ...garmin(71) });
relay.ingest({ pseudonym: "shy-lynx-03", ...garmin(95) });
check(seen.length === 2 && seen[1][2] === 71, "live watch frames reach the music only from a consenting sharer");
relay.ingest({ t: "profile", pseudonym: "calm-heron-12", playable: false });
relay.ingest({ pseudonym: "calm-heron-12", ...garmin(72) });
check(seen.length === 2, "and stop the moment consent is withdrawn");

const report = failures.length
  ? `\nFAIL ${failures.length} of ${assertions} assertions\n  - ${failures.join("\n  - ")}`
  : `\nPASS ${assertions} assertions`;
console.log(report);
process.exit(failures.length ? 1 : 0);
