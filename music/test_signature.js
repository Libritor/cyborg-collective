// Proof for signature.js: how a person's calm or aroused recordings become pace, bell and leading voices.
// Run: node music/test_signature.js -> "PASS <n> assertions", exit 0.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  SIDES, PULSE_BPM, CHAINS_BPM, PATTERN_LENGTH, BELL, sideOf, balanceOf, readTendency, soundOf, homeBpm, chainsBpm,
  pattern, bellNotes, leanWords, chainsPlan,
} from "./signature.js";

let assertions = 0;
const failures = [];
function check(condition, label) {
  assertions += 1;
  if (condition) console.log(`  ok   ${label}`);
  else { failures.push(label); console.log(`  FAIL ${label}`); }
}
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const count = (xs, k) => xs.filter((x) => x === k).length;

// a made-up person: `calm` recordings low in the record, `aroused` high, the rest in the middle
function person(calm, middle, aroused) {
  const files = [];
  for (let i = 0; i < calm; i += 1) files.push({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, place: 0.05 + 0.2 * (i / Math.max(1, calm)), side: "calm" });
  for (let i = 0; i < middle; i += 1) files.push({ date: `2026-02-${String(i + 1).padStart(2, "0")}`, place: 0.4 + 0.2 * (i / Math.max(1, middle)), side: "middle" });
  for (let i = 0; i < aroused; i += 1) files.push({ date: `2026-03-${String(i + 1).padStart(2, "0")}`, place: 0.72 + 0.25 * (i / Math.max(1, aroused)), side: "aroused" });
  return { files };
}

console.log("sides and the balance");
check(sideOf(0.1) === "calm" && sideOf(0.5) === "middle" && sideOf(0.9) === "aroused", "the lowest third is calm, the highest aroused");
check(sideOf(1 / 3) === "middle" && sideOf(2 / 3) === "middle", "the two cut points belong to the middle");
check(near(balanceOf({ delta: 0.2, theta: 0.2, alpha: 0.2, beta: 0.2, gamma: 0.2 }), 0), "equal fast and slow power balances at 0");
check(balanceOf({ delta: 0.2, theta: 0.1, alpha: 0.1, beta: 0.4, gamma: 0.2 }) > 0, "more fast than slow is positive");
check(balanceOf({ delta: 0.2, theta: 0.3, alpha: 0.3 }) === null && balanceOf(null) === null, "a missing band gives no balance");

console.log("reading a person's tendency");
const calmOne = readTendency(person(9, 2, 1));
const arousedOne = readTendency(person(1, 2, 9));
const evenOne = readTendency(person(4, 4, 4));
check(calmOne.known && calmOne.n === 12 && calmOne.counts.calm === 9 && calmOne.counts.aroused === 1, "counts each side");
check(near(calmOne.lean, -8 / 12) && near(arousedOne.lean, 8 / 12) && evenOne.lean === 0, "lean is (aroused - calm) / all");
check(near(calmOne.home, 0.5 - 4 / 12) && near(evenOne.home, 0.5), "home is the lean as a place in the record");
check(!readTendency({ files: [{ shares: {} }] }).known && !readTendency({}).known && !readTendency(null).known, "a file without places is not known");
check(readTendency({ files: [{ place: 0.9 }] }).counts.aroused === 1, "a side is worked out from the place when the file gives none");
check(readTendency({ files: [{ place: 0.1 }, {}] }).known === false, "one unplaced recording makes the whole unknown");

console.log("what a place sounds like");
const slow = soundOf(0);
const quick = soundOf(1);
const mid = soundOf(0.5);
check(near(slow.bpm, PULSE_BPM[0]) && near(quick.bpm, PULSE_BPM[1]) && near(mid.bpm, 90), "the pulse runs 48 to 132, 90 in the middle");
check(near(slow.beatS, 60 / 48) && near(quick.beatS, 60 / 132), "a beat lasts 60 / bpm seconds");
check(slow.hold > mid.hold && mid.hold > quick.hold && slow.glide > quick.glide, "calm holds notes longer and glides more slowly");
check(slow.depth < quick.depth, "the drone swells further when aroused");
check(slow.gains[0] > 1 && slow.gains[4] < 1 && quick.gains[0] < 1 && quick.gains[4] > 1, "low voices lead when calm, high voices when aroused");
check(slow.gains.length === 5 && mid.gains.every((g, i) => g > Math.min(slow.gains[i], quick.gains[i]) && g < Math.max(slow.gains[i], quick.gains[i])), "the middle lies between the two ends in every voice");
check(soundOf(-3).bpm === slow.bpm && soundOf(7).bpm === quick.bpm && soundOf(NaN).bpm === mid.bpm, "places outside the record are held at its ends; no place is the middle");
check(slow.side === "calm" && quick.side === "aroused", "a sound knows its side");
check(homeBpm(calmOne) < homeBpm(evenOne) && homeBpm(evenOne) < homeBpm(arousedOne) && homeBpm(evenOne) === 90, "an often-calm person's own pace is slower than an often-aroused one's");
check(homeBpm(arousedOne) - homeBpm(calmOne) >= 40, "and clearly so (40 beats a minute or more apart for 9 of 12 against 1 of 12)");
check(chainsBpm(calmOne) >= CHAINS_BPM[0] && chainsBpm(arousedOne) <= CHAINS_BPM[1] && chainsBpm(calmOne) < chainsBpm(arousedOne) && chainsBpm(evenOne) === 128, "the chains' tempo follows, inside 96 to 160");

console.log("the bell's round");
const p1 = pattern({ calm: 9, middle: 2, aroused: 1 });
check(p1.length === PATTERN_LENGTH && count(p1, "calm") === 9 && count(p1, "middle") === 2 && count(p1, "aroused") === 1, "strokes are shared as the recordings are");
const p2 = pattern({ calm: 1, middle: 13, aroused: 10 });
check(count(p2, "calm") === 0 && count(p2, "middle") === 7 && count(p2, "aroused") === 5, "1, 13 and 10 of 24 become 0, 7 and 5 of 12 (largest remainders, the fuller side on a tie)");
const p3 = pattern({ calm: 1, middle: 1, aroused: 1 });
check(count(p3, "calm") === 4 && count(p3, "middle") === 4 && count(p3, "aroused") === 4, "the whole record is thirds");
check(!p3.some((s, i) => s === p3[(i + 1) % p3.length]), "and no side is struck twice running there");
const p4 = pattern({ calm: 6, middle: 0, aroused: 6 });
check(!p4.some((s, i) => s === p4[(i + 1) % p4.length]), "two equal sides alternate");
check(pattern({ calm: 0, middle: 0, aroused: 0 }).every((s) => s === "middle"), "no recordings: the middle note");
check(pattern({ calm: 3, middle: 2, aroused: 1 }, 6).join() === pattern({ calm: 3, middle: 2, aroused: 1 }, 6).join(), "the same counts give the same round");
check(pattern({ calm: 16, middle: 23, aroused: 11 }).every((s) => SIDES.includes(s)), "every stroke is one of the three sides");

console.log("the bell's notes");
const inA = bellNotes(9, [0, 2, 4, 6, 7, 9, 10, 11]);
check(inA.calm === 57 && inA.middle === 64 && inA.aroused === 73, "in A (Lydian / Mixolydian): A, the E above, the C sharp over the octave");
const inD = bellNotes(2, [0, 2, 3, 5, 7, 8, 9, 10]);
check(inD.calm === 62 && inD.middle === 69 && inD.aroused === 77, "in D (Doriaeolian): D, A, the F over the octave (a minor third)");
check([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].every((r) => { const n = bellNotes(r); return n.calm >= 55 && n.calm <= 66 && n.calm < n.middle && n.middle < n.aroused; }), "in every key the low note stays where a small speaker carries it, and the three rise");
check(bellNotes(0, [0, 1, 3, 5, 6, 8, 10]).middle - bellNotes(0, [0, 1, 3, 5, 6, 8, 10]).calm === 6, "a scale with no fifth takes its nearest");
check(BELL.calm.decay > BELL.aroused.decay && BELL.calm.bright < BELL.aroused.bright && BELL.calm.gain <= BELL.aroused.gain, "the calm stroke rings longer, the aroused one is brighter");

console.log("in words");
check(leanWords(calmOne) === "more often on the calm side" && leanWords(arousedOne) === "more often on the aroused side", "a clear lean is said plainly");
check(leanWords(readTendency(person(1, 10, 1))) === "mostly in the record's middle", "a person in the middle is said to be there");
check(leanWords(evenOne) === "as often calm as aroused", "an even spread is said to be even");
check(leanWords(readTendency(person(6, 5, 5))) === "a little more often calm than aroused", "a small lean is called small");
check(leanWords(readTendency({})) === "", "nothing is said of an unknown tendency");

console.log("the chains");
const plan = chainsPlan(calmOne, 16);
check(plan.arousal.length === 16 && plan.arousal.every((a) => a >= 0 && a <= 1), "one place for each of 16 bars");
check(plan.arousal.filter((a) => a < 1 / 3).length >= 11, "an often-calm person's bars are mostly calm (9 of 12 recordings: 11 or more of 16 bars)");
check(chainsPlan(arousedOne, 16).arousal.filter((a) => a > 2 / 3).length >= 11, "an often-aroused person's bars are mostly aroused");
check(plan.bpm === chainsBpm(calmOne), "and the tempo is the person's");
const few = chainsPlan(readTendency({ files: [{ place: 0.2 }, { place: 0.8 }] }), 16);
check(few.arousal.filter((a) => a === 0.2).length === 8 && few.arousal.slice(0, 8).every((a) => a === 0.2), "fewer recordings than bars: each fills its share, in the order recorded");
check(chainsPlan(readTendency({}), 8).arousal.every((a) => a === 0.5), "an unknown tendency plays the middle");

// the published people, if this is run in the site's folder: what the page prints is what this file computes
console.log("the people on the site");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "people");
let seen = 0;
for (const slug of ["steve-mann", "alexander-vicol", "michel-herrera-viyella"]) {
  const path = join(root, slug, "music.json");
  if (!existsSync(path)) continue;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data.tendency) continue;
  seen += 1;
  const t = readTendency(data);
  check(t.known && t.n === data.files.length, `${slug}: every recording is placed`);
  check(t.counts.calm === data.tendency.calm && t.counts.middle === data.tendency.middle && t.counts.aroused === data.tendency.aroused, `${slug}: the counts are the file's`);
  check(homeBpm(t) === data.tendency.pulse_bpm && chainsBpm(t) === data.tendency.chains_bpm, `${slug}: the paces are the ones the page prints`);
  check(pattern(t.counts).join() === data.tendency.pattern.join(), `${slug}: the bell's round is the one the page prints`);
  check(data.files.every((f) => f.side === sideOf(f.place)), `${slug}: every side follows from its place`);
}
console.log(`  (${seen} people with placed recordings)`);

if (failures.length) {
  console.log(`FAIL ${failures.length} of ${assertions} assertions`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`PASS ${assertions} assertions`);
