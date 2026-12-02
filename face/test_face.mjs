// The camera page's measuring code, checked in node against inputs whose answer is known.
//
//     node face/test_face.mjs        -> "PASS <n> checks", exit 0
//
// The pulse: colour traces are made up with a pulse of a known rate in them (plus breathing drift, noise and an
// uneven frame clock, as a camera gives), and the rate that comes out is compared with the rate that went in. A
// trace with no pulse in it, and a dead one, must come out as no pulse. The other modules are checked the same way:
// a shape that is a smile must read as happy, a closure of known length as one blink, and so on.
import { RppgEngine } from './rppg.js';
import * as dsp from './dsp.js';
import { readExpression, EXPRESSIONS } from './expression.js';
import { EyeTracker } from './eyes.js';
import { ArousalEstimator } from './arousal.js';
import { landmarkBox, faceBounds, averageEAR, LEFT_EYE, RIGHT_EYE } from './landmarks.js';
import { SteadyJudge } from './steady.js';

let passed = 0;
const failed = [];
function check(ok, what, detail = '') {
  if (ok) passed++;
  else { failed.push(what); console.log('  FAIL ' + what + (detail ? '  (' + detail + ')' : '')); }
}

// a fixed sequence of "random" numbers, so that the test gives the same answer every time
let seed = 12345;
function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
function gauss() { return (rnd() + rnd() + rnd() + rnd() - 2) * 0.7; }

// A skin-colour trace with a pulse at `bpm` in it, read at about `fps` pictures a second with an uneven clock.
function trace(bpm, seconds, fps, noise, amp = 2.2) {
  const f = bpm / 60;
  const engine = new RppgEngine({ windowSec: Math.min(12, seconds), minSec: 6 });
  let t = 0;
  while (t < seconds) {
    const p = Math.sin(2 * Math.PI * f * t);
    const drift = 1.5 * Math.sin(2 * Math.PI * 0.25 * t);      // breathing
    engine.push(t, 180 - 0.3 * amp * p + drift + noise * gauss(), 120 + amp * p + drift + noise * gauss(), 110 - 0.1 * amp * p + drift + noise * gauss());
    t += (1 / fps) * (0.85 + 0.3 * rnd());
  }
  return engine.compute();
}

console.log('pulse');
for (const bpm of [54, 66, 78, 96, 120]) {
  const res = trace(bpm, 14, 30, 0.35);
  check(!!res && res.bpm != null && Math.abs(res.bpm - bpm) <= 3, 'a pulse of ' + bpm + ' a minute comes out within 3', res ? 'read ' + res.bpm + ', quality ' + res.quality + ' %' : 'nothing');
}
for (const fps of [10, 15, 24]) {
  const res = trace(72, 14, fps, 0.35);
  check(!!res && res.bpm != null && Math.abs(res.bpm - 72) <= 3, 'and from a slow camera too (' + fps + ' pictures a second)', res ? 'read ' + res.bpm : 'nothing');
}
const clean = trace(72, 14, 30, 0.2);
const none = trace(72, 14, 30, 1.5, 0.0);
check(!!clean && clean.quality > 60, 'a clean pulse has high signal quality', clean && clean.quality + ' %');
check(!!none && none.quality < clean.quality - 20 && none.quality <= 55, 'noise with no pulse in it has low signal quality: never "steady"', none && none.quality + ' %');
const dead = (() => {
  const e = new RppgEngine({ windowSec: 12, minSec: 6 });
  for (let t = 0; t < 12; t += 1 / 30) e.push(t, 100, 100, 100);
  return e.compute();
})();
check(!!dead && dead.quality < 15 && dead.bpm == null, 'a dead picture (one colour, never changing) gives no pulse at all', dead && JSON.stringify({ q: dead.quality, bpm: dead.bpm }));
check(new RppgEngine().compute() === null && trace(72, 4, 30, 0.2) === null, 'under six seconds of colour nothing is said');
const hrv = trace(72, 16, 30, 0.15);
check(!!hrv && !!hrv.hrv && hrv.hrv.rmssd >= 0 && Math.abs(hrv.hrv.meanHr - 72) < 4, 'beat-to-beat variation is given for a clean pulse, and its beats agree with the rate', hrv && hrv.hrv && JSON.stringify(hrv.hrv));
check(!none.hrv, 'and not for noise');
const tone = new Float64Array(300);
for (let i = 0; i < 300; i++) tone[i] = Math.sin(2 * Math.PI * 1.2 * (i / 30));
check(Math.abs(dsp.estimateHR(tone, 30).bpm - 72) < 1, 'a pure 1.2 Hz tone is 72 a minute');
{
  // exactly regular beats 0.8 s apart have no variation; alternating 0.7 / 0.9 s have a known one
  const even = [0, 24, 48, 72, 96, 120];
  const alt = [0, 21, 48, 69, 96, 117, 144];
  const a = dsp.hrvFromBeats(even, 30), b = dsp.hrvFromBeats(alt, 30);
  check(a && a.rmssd === 0 && a.sdnn === 0 && Math.abs(a.meanHr - 75) < 0.01, 'regular beats: no variation, 75 a minute');
  check(b && Math.abs(b.rmssd - 200) < 1e-6, 'beats alternating 700 and 900 ms: RMSSD is 200 ms', b && b.rmssd);
}

console.log('steady');
{
  // the rule itself, on readings written out by hand: three a second
  const feed = (j, from, to, bpm, q) => { let r = null; for (let t = from; t < to - 1e-9; t += 1 / 3) r = j.update(t, typeof bpm === 'function' ? bpm(t) : bpm, q); return r; };
  let j = new SteadyJudge();
  check(feed(j, 0, 7.9, 72, 80).steady === false, 'a clean rhythm that has held for under eight seconds is not yet steady');
  check(feed(j, 7.9, 9, 72, 80).steady === true, 'held for eight seconds, it is');
  check(j.update(9, 72, 50).steady === false && feed(j, 9.34, 17, 72, 80).steady === false && feed(j, 17, 18, 72, 80).steady === true,
    'one reading under the quality line breaks it, and it takes eight more seconds to be steady again');
  j = new SteadyJudge();
  check(feed(j, 0, 20, (t) => (t < 5 ? 72 : 110), 80).steady === true && j.since >= 5 - 1e-9, 'a rhythm that jumps starts the count again from the jump', j.since);
  j = new SteadyJudge();
  check(feed(j, 0, 30, (t) => 72 + 6 * Math.sin(t), 90).steady === false, 'a rhythm that keeps moving by more than 4 beats a minute is never steady, however clean');
  j = new SteadyJudge();
  check(feed(j, 0, 30, (t) => 72 + 0.2 * t, 90).steady === true, 'a heart that speeds up slowly (12 beats a minute over a minute) stays steady');
  j = new SteadyJudge();
  check(feed(j, 0, 30, null, 90).steady === false && feed(j, 30, 60, 72, 55).steady === false, 'no rate, or a quality on the line and not above it, is never steady');
}
{
  // The rule against colour with NO pulse in it: sensor noise, and colour that wanders slowly, at a middling pace
  // and fast, as the skin patches of a moving face give. 25 one-minute runs of each. The engine's quality score
  // alone passes its line by chance; the rule must never be fooled.
  const g12 = () => { let u = 0; for (let i = 0; i < 12; i++) u += rnd(); return u - 6; };
  function readings({ seconds = 60, amp = 0, bpm = 72, walk = 0, rho = 0.97, white = 0.3 }) {
    const e = new RppgEngine({ windowSec: 12, minSec: 6 });
    let t = 0, wr = 0, wg = 0, wb = 0, next = 6;
    const out = [];
    while (t < seconds) {
      wr = rho * wr + walk * g12(); wg = rho * wg + walk * g12(); wb = rho * wb + walk * g12();
      const p = Math.sin(2 * Math.PI * (bpm / 60) * t), drift = 1.5 * Math.sin(2 * Math.PI * 0.25 * t);
      e.push(t, 180 - 0.3 * amp * p + drift + wr + white * g12(), 120 + amp * p + drift + wg + white * g12(), 110 - 0.1 * amp * p + drift + wb + white * g12());
      t += (1 / 30) * (0.85 + 0.3 * rnd());
      if (t >= next) { out.push({ t, r: e.compute() }); next += 1 / 3; }
    }
    return out;
  }
  function judged(rows, truth) {
    const j = new SteadyJudge();
    let byScore = 0, byRule = 0, first = null, wrong = 0;
    for (const { t, r } of rows) {
      if (r && r.quality > 55) byScore++;
      const s = r ? j.update(t, r.rawBpm, r.quality) : j.update(t, null, 0);
      if (s.steady) { byRule++; if (first == null) first = t; if (truth != null && Math.abs(r.rawBpm - truth) > 4) wrong++; }
    }
    return { byScore, byRule, first, wrong };
  }
  seed = 24680;
  const kinds = [{ walk: 0 }, { walk: 0.3, rho: 0.97 }, { walk: 0.15, rho: 0.99 }, { walk: 0.5, rho: 0.9 }];
  let runs = 0, scoreFooled = 0, ruleFooled = 0;
  for (const kind of kinds) {
    for (let i = 0; i < 25; i++) {
      const k = judged(readings(kind));
      runs++; if (k.byScore) scoreFooled++; if (k.byRule) ruleFooled++;
    }
  }
  check(scoreFooled >= 15, 'colour with no pulse: the quality score alone passes its line by chance in a good share of ' + runs + ' one-minute runs (' + scoreFooled + ')', scoreFooled);
  check(ruleFooled === 0, 'the same ' + runs + ' minutes are never called steady by the rule', ruleFooled + ' runs fooled it');
  console.log('  (no pulse, ' + runs + ' one-minute runs: the score alone passed its line in ' + scoreFooled + ', the rule in ' + ruleFooled + ')');
  // and a real pulse in wandering colour is accepted, soon, at the right rate
  let accepted = 0, latest = 0, wrong = 0, wrongByScore = 0;
  for (let i = 0; i < 12; i++) {
    const rows = readings({ amp: 1.0, walk: 0.15, rho: 0.97 });
    const k = judged(rows, 72);
    if (k.first != null) { accepted++; latest = Math.max(latest, k.first); }
    wrong += k.wrong;
    wrongByScore += rows.filter(({ r }) => r && r.quality > 55 && Math.abs(r.rawBpm - 72) > 4).length;
  }
  check(accepted === 12 && latest <= 30 && wrong === 0, 'a pulse of 72 in wandering colour is called steady in every one of 12 runs, within half a minute, never at a wrong rate', JSON.stringify({ accepted, latest, wrong, wrongByScore }));
}

console.log('expression');
const shape =(o) => Object.entries(o).map(([categoryName, score]) => ({ categoryName, score }));
const sum = (x) => EXPRESSIONS.reduce((s, k) => s + x.shares[k], 0);
const cases = [
  ['a still face', {}, 'neutral'],
  ['raised mouth corners', { mouthSmileLeft: 0.8, mouthSmileRight: 0.8 }, 'happy'],
  ['lowered mouth corners and raised inner brows', { mouthFrownLeft: 0.7, mouthFrownRight: 0.7, browInnerUp: 0.5 }, 'sad'],
  ['lowered brows and pressed lips', { browDownLeft: 0.8, browDownRight: 0.8, mouthPressLeft: 0.5, mouthPressRight: 0.5 }, 'angry'],
  ['an open jaw and raised brows', { jawOpen: 0.8, browOuterUpLeft: 0.7, browOuterUpRight: 0.7, browInnerUp: 0.4 }, 'surprised'],
  ['wide eyes, raised inner brows and a stretched mouth', { eyeWideLeft: 0.8, eyeWideRight: 0.8, browInnerUp: 0.7, mouthStretchLeft: 0.6, mouthStretchRight: 0.6 }, 'fearful'],
  ['a wrinkled nose and a raised upper lip', { noseSneerLeft: 0.8, noseSneerRight: 0.8, mouthUpperUpLeft: 0.6, mouthUpperUpRight: 0.6 }, 'disgusted'],
];
for (const [what, coeffs, want] of cases) {
  const x = readExpression(shape({ _neutral: 0, ...coeffs }));
  check(!!x && x.dominant === want && Math.abs(sum(x) - 1) < 1e-9, what + ' reads as ' + want + ', and the shares sum to 1', x && x.dominant + ' ' + x.share.toFixed(2));
}
check(readExpression(null) === null && readExpression([]) === null, 'no shape numbers, no expression');

console.log('eyes');
// one closure of 0.2 s in 6 s of open eyes, read at 30 and at 10 pictures a second
function watch(fps, closures, seconds = 6) {
  const e = new EyeTracker();
  let last = null;
  for (let i = 0; i <= seconds * fps; i++) {
    const t = i / fps;
    const shut = closures.some(([a, b]) => t >= a && t < b);
    last = e.update(shut ? 0.12 : 0.30, t);
  }
  return { e, last };
}
const fast = watch(30, [[3, 3.2]]), slow = watch(10, [[3, 3.2]]);
check(fast.last.blinks === 1 && slow.last.blinks === 1, 'a closure of a fifth of a second is one blink, from a fast camera and from a slow one', fast.last.blinks + ' and ' + slow.last.blinks);
check(fast.last.status === 'open' && fast.last.score < 20, 'after it the eyes read as open again', JSON.stringify(fast.last));
const three = watch(30, [[1, 1.15], [2.5, 2.7], [4, 4.1]]);
check(three.last.blinks === 3, 'three closures are three blinks');
const long30 = watch(30, [[5, 99]]), long10 = watch(10, [[5, 99]]);
check(long30.last.status === 'long closure' && long10.last.status === 'long closure' && Math.abs(long30.last.closedFor - long10.last.closedFor) < 0.11,
  'eyes shut for a second read as a long closure, counted in seconds whatever the camera', long30.last.closedFor + ' s and ' + long10.last.closedFor + ' s');
check(Math.abs(long30.last.perclos - 0.25) < 0.03 && Math.abs(long10.last.perclos - 0.25) < 0.06, 'and one second shut out of the last four is a quarter', long30.last.perclos + ' and ' + long10.last.perclos);
three.e.clearTransient();
check(three.e.blinks === 3 && three.e.history.length === 0, 'when the face leaves, the moment is forgotten and the blink count is kept');
check(watch(30, []).last.blinks === 0 && watch(30, []).last.score === 0, 'open eyes throughout: no blink, no closure');

console.log('arousal');
{
  const a = new ArousalEstimator({ calibrationSec: 20 });
  let r = null;
  for (let t = 0; t < 20; t += 1 / 3) r = a.update(t, 70, 40, 80);
  check(r.calibrating && r.index === null, 'during the first 20 seconds nothing is said');
  for (let t = 20; t < 40; t += 1 / 3) r = a.update(t, 70, 40, 80);
  check(!r.calibrating && a.baselineHr === 70 && r.index === 0 && r.level === 'near baseline', 'at the baseline the index is 0', JSON.stringify(r));
  for (let t = 40; t < 80; t += 1 / 3) r = a.update(t, 95, 20, 80);
  check(r.index >= 75 && r.index <= 80 && r.level === 'well above baseline', '25 beats a minute faster with half the variation: the index settles at 80', JSON.stringify(r));
  const before = r.index;
  r = a.update(80, 150, 5, 10);
  check(r.index === before && r.held === true, 'a reading from a poor pulse does not move it');
}
{
  const a = new ArousalEstimator({ calibrationSec: 20 });
  let r = null;
  for (let t = 0; t < 40; t += 1 / 3) r = a.update(t, 70, 40, 10);          // never a clean reading
  check(r.calibrating && r.index === null && a.baselineHr === null, 'with no clean pulse in the first 20 seconds there is no baseline, and no index is shown');
  for (let t = 40; t < 45; t += 1 / 3) r = a.update(t, 72, 40, 80);
  check(!r.calibrating && a.baselineHr === 72, 'the baseline is learnt once clean readings come', JSON.stringify(r));
}

console.log('geometry');
{
  const pts = [];
  for (let i = 0; i < 478; i++) pts.push({ x: 0.5, y: 0.5 });
  const corners = [[0.2, 0.3], [0.6, 0.3], [0.2, 0.5], [0.6, 0.5]];
  [10, 67, 69, 104].forEach((idx, i) => { pts[idx] = { x: corners[i][0], y: corners[i][1] }; });
  const box = landmarkBox(pts, [10, 67, 69, 104], 0.1);
  check(Math.abs(box.x - 0.24) < 1e-9 && Math.abs(box.y - 0.32) < 1e-9 && Math.abs(box.w - 0.32) < 1e-9 && Math.abs(box.h - 0.16) < 1e-9, 'a patch is the box round its points, drawn in by its margin', JSON.stringify(box));
  const all = faceBounds([{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.9 }, { x: 0.4, y: 0.5 }]);
  check(Math.abs(all.w - 0.6) < 1e-9 && Math.abs(all.h - 0.7) < 1e-9, 'the face box spans all its points');
  // both eyes 0.10 wide and 0.03 high: the ratio is 0.30
  for (const eye of [LEFT_EYE, RIGHT_EYE]) {
    pts[eye.h[0]] = { x: 0.30, y: 0.40 }; pts[eye.h[1]] = { x: 0.40, y: 0.40 };
    for (const [up, down] of eye.v) { pts[up] = { x: 0.35, y: 0.385 }; pts[down] = { x: 0.35, y: 0.415 }; }
  }
  check(Math.abs(averageEAR(pts) - 0.30) < 1e-9, 'an eye 0.10 wide and 0.03 high has an opening of 0.30', averageEAR(pts));
}

console.log(failed.length ? 'FAIL ' + failed.length + ' of ' + (passed + failed.length) + ': ' + failed.join('; ') : 'PASS ' + passed + ' checks');
process.exit(failed.length ? 1 : 0);
