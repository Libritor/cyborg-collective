// Proof for the choir (choir.js): several people each keeping five voices of their own.
// Who sings and where they stand, a singer's reading of their own bands (the first ten seconds as the program
// takes them, then following the person slowly), and the choir itself on a stand-in for the browser's audio.
// Run: node music/test_choir.js -> "PASS <n> assertions", exit 0.

import { CHOIR, logpOf, singersFrom, places, createReading, createChoir, notesLine } from "./choir.js";
import { makeKey, degrees, DEFAULT_RANGES, DEFAULTS } from "./harmony.js?v=1";

let assertions = 0;
const failures = [];
function check(condition, label, detail = "") {
  assertions += 1;
  if (condition) console.log(`  ok   ${label}`);
  else { failures.push(label); console.log(`  FAIL ${label}${detail ? `   <- ${detail}` : ""}`); }
}
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- a stand-in for the browser's audio: nodes that remember what they were told
function param(value = 0) {
  const p = { value, target: value, calls: 0 };
  const to = (v) => { p.target = v; p.value = v; p.calls += 1; };
  p.setValueAtTime = (v) => to(v);
  p.setTargetAtTime = (v) => to(v);
  p.linearRampToValueAtTime = (v) => to(v);
  p.cancelScheduledValues = () => {};
  return p;
}
function fakeContext() {
  const made = { oscillators: 0, started: 0, stopped: 0, panners: [], gains: [], compressors: [] };
  const node = (extra = {}) => ({ connect() {}, disconnect() {}, ...extra });
  const ctx = {
    currentTime: 0, destination: node(), made,
    createGain: () => { const n = node({ gain: param(1) }); made.gains.push(n); return n; },
    createWaveShaper: () => node({ curve: null, oversample: "none" }),
    createChannelSplitter: () => node(),
    createChannelMerger: () => node(),
    createDelay: () => node({ delayTime: param(0) }),
    createStereoPanner: () => { const n = node({ pan: param(0) }); made.panners.push(n); return n; },
    createPeriodicWave: () => ({}),
    createDynamicsCompressor: () => { const n = node({ threshold: param(-24), knee: param(30), ratio: param(12), attack: param(0.003), release: param(0.25) }); made.compressors.push(n); return n; },
    createOscillator: () => { made.oscillators += 1; return node({ frequency: param(440), detune: param(0), setPeriodicWave() {}, start() { made.started += 1; }, stop() { made.stopped += 1; } }); },
  };
  return ctx;
}

// ---- one person's bands, from their view
const view = (pseudonym, shares, more = {}) => {
  // a view carries delta, theta and gamma as shares of the whole, and alpha and beta as shares of alpha + theta + beta
  const three = shares.alpha + shares.theta + shares.beta;
  return { pseudonym, delta: shares.delta, theta: shares.theta, gamma: shares.gamma, alphaShare: shares.alpha / three, betaShare: shares.beta / three, inContact: true, held: false, ...more };
};
const AWAKE = { delta: 0.2, theta: 0.15, alpha: 0.35, beta: 0.22, gamma: 0.08 };
const ASLEEP = { delta: 0.62, theta: 0.2, alpha: 0.08, beta: 0.07, gamma: 0.03 };
const logs = (s) => ["delta", "theta", "alpha", "beta", "gamma"].map((k) => Math.log10(s[k]));

console.log("who sings");
{
  const got = logpOf(view("a", AWAKE));
  check(got.length === 5 && got.every((v, i) => near(v, logs(AWAKE)[i], 1e-9)), "a person's five bands come back as the log of their shares, delta first", JSON.stringify(got));
  check(logpOf({ pseudonym: "a", delta: 0.3 }) === null && logpOf(null) === null, "a view with a band missing gives nothing");
  const many = singersFrom([view("wren-2", AWAKE, { name: "  Ada  " }), view("ash-1", ASLEEP), view("zed-9", AWAKE, { inContact: false }),
                            view("moth-4", AWAKE, { held: true }), { pseudonym: "no-bands" }, view("gone-1", AWAKE, { gone: true })]);
  check(same(many.map((p) => p.id), ["ash-1", "moth-4", "wren-2", "zed-9"]), "the singers are the people with band powers, in the order of their pseudonyms", JSON.stringify(many.map((p) => p.id)));
  check(many[2].name === "Ada" && many[0].name === "ash-1", "a singer goes by the name they typed, else by their pseudonym");
  check(many[0].contact === true && many[3].contact === false && many[1].contact === false, "a headband with no contact, or silent for a while, is marked so");
  const crowd = singersFrom(Array.from({ length: 12 }, (_, i) => view(`p-${String(i).padStart(2, "0")}`, AWAKE)));
  check(crowd.length === CHOIR.most && crowd[0].id === "p-00" && crowd[CHOIR.most - 1].id === `p-0${CHOIR.most - 1}`, `at most ${CHOIR.most} sing at once`);
  check(same(places(0), []) && same(places(1), [0]) && same(places(2), [-0.7, 0.7]) && same(places(3), [-0.7, 0, 0.7]) && same(places(5), [-0.7, -0.35, 0, 0.35, 0.7]),
        "one stands in the middle, two either side, more spread evenly from left to right", JSON.stringify([places(2), places(5)]));
}

console.log("a singer's reading of their own bands");
{
  const r = createReading();
  const base = logs(AWAKE);
  let t = 0, z = null, firstAt = null;
  // ten seconds awake, with a little movement in each band
  for (; t <= 12; t += 0.25) {
    z = r.step(base.map((v, i) => v + 0.05 * Math.sin(t * (i + 1))), t);
    if (z && firstAt === null) firstAt = t;
  }
  check(firstAt === 10, "nothing is read for the first ten seconds, as in the program", String(firstAt));
  check(r.state.center.every((c, i) => Math.abs(c - base[i]) < 0.05) && r.state.spread.every((s) => s >= DEFAULTS.minSpread), "then the centre is the middle of those seconds and the spread is never under the program's least");
  check(createReading().step([1, 2, 3], 0) === null && createReading().step([1, 2, 3, 4, NaN], 0) === null, "what is not five numbers is not read");

  // the person falls asleep: delta up, alpha down. Heard at once...
  const asleep = logs(ASLEEP);
  const just = r.step(asleep, t);
  check(just[0] > 2 && just[2] < -2, "a change is heard as it happens: delta stands well above the reading, alpha well under it", JSON.stringify(just.map((v) => +v.toFixed(2))));
  // ...and after an hour of it the reading has followed, so the voices are back near the middle of their ranges
  for (let k = 0; k < 3600 * 4; k += 1) { t += 0.25; z = r.step(asleep, t); }
  check(z.every((v) => Math.abs(v) < 0.2), "after an hour of the same sleep the reading has followed: every band is back near the middle", JSON.stringify(z.map((v) => +v.toFixed(2))));
  check(r.state.spread.every((s) => s >= DEFAULTS.minSpread), "and the spread has not fallen under the least");

  // the time it takes: about two thirds of the way after one time constant
  const q = createReading({ driftS: 600 });
  for (let s = 0; s <= 10; s += 0.25) q.step([0, 0, 0, 0, 0], s);
  let zz = null;
  for (let s = 10.25; s <= 610; s += 0.25) zz = q.step([1, 1, 1, 1, 1], s);
  check(Math.abs(q.state.center[0] - (1 - Math.exp(-1))) < 0.01, "the reading follows with the time constant it is given", String(q.state.center[0]));

  // the program's way: no following at all
  const fixed = createReading({ driftS: 0 });
  for (let s = 0; s <= 10; s += 0.25) fixed.step([0, 0, 0, 0, 0], s);
  for (let s = 10.25; s <= 2000; s += 0.25) zz = fixed.step([0.5, 0.5, 0.5, 0.5, 0.5], s);
  check(fixed.state.center.every((c) => c === 0) && zz.every((v) => near(v, 0.5 / DEFAULTS.minSpread, 1e-9)), "with no following the first ten seconds stand for good, as in the program");

  // an hour with no contact is not one long step when the contact comes back
  const gap = createReading({ driftS: 600 });
  for (let s = 0; s <= 10; s += 0.25) gap.step([0, 0, 0, 0, 0], s);
  for (let s = 10.25; s <= 3600; s += 0.25) gap.hold(s);
  gap.step([1, 1, 1, 1, 1], 3600.25);
  check(gap.state.center[0] < 0.001, "a stretch with no contact is not taken for one long step afterwards", String(gap.state.center[0]));
  const lost = createReading({ driftS: 600 });
  for (let s = 0; s <= 10; s += 0.25) lost.step([0, 0, 0, 0, 0], s);
  lost.step([1, 1, 1, 1, 1], 5000);
  check(lost.state.center[0] < 0.01, "nor is any silence: a step counts for five seconds at most", String(lost.state.center[0]));
}

console.log("the choir");
{
  const ctx = fakeContext();
  const key = makeKey(10, "Major pentatonic");
  const allowed = new Set(degrees(key));
  const inKey = (n) => allowed.has((((n - key.root) % 12) + 12) % 12);
  const choir = createChoir({ ctx, key });
  const ticks = [];
  choir.onTick = (tick) => ticks.push(tick);
  check(choir.state.running === false && choir.list().length === 0, "it is silent until it is started");
  choir.start();
  check(ctx.made.started === 6, "starting it starts the drone's own six oscillators and nobody else's", String(ctx.made.started));

  // three people: one staying awake, one falling asleep, one waking up
  const person = (id, name, shares, contact = true) => ({ id, name, logp: logs(shares), contact });
  const mix = (a, b, w) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] * (1 - w) + b[k] * w]));
  let told = null;
  for (let t = 0; t <= 12; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("moth", "moth", AWAKE), person("wren", "Wim", ASLEEP)], t); }
  check(choir.list().length === 3 && ctx.made.started === 6 * 4, "each person who joins gets six oscillators of their own", `${choir.list().length} singers, ${ctx.made.started} started`);
  const pans = ctx.made.panners.filter((p) => p.pan.calls > 0).map((p) => p.pan.target);
  check(same(pans.slice().sort((a, b) => a - b), [-0.7, 0, 0.7]), "the three stand left, middle and right", JSON.stringify(pans));
  check(told.every((s) => s.state === "singing" && s.notes.length === 5 && s.z.length === 5), "after their ten seconds all three sing", JSON.stringify(told.map((s) => s.state)));
  check(told.every((s) => s.notes.every((n, i) => n >= DEFAULT_RANGES[i][0] && n <= DEFAULT_RANGES[i][1] && inKey(n))), "every note is in the key and in its band's range, so the people are in tune whatever they do",
        JSON.stringify(told.map((s) => s.notes)));
  check(same(told.map((s) => s.id), ["ash", "moth", "wren"]) && same(told.map((s) => s.name), ["Ada", "moth", "Wim"]) && same(told.map((s) => s.place), [-0.7, 0, 0.7]), "what is told of a step names each singer and their place");
  check(ticks.length === 49 && ticks[48].t === 12 && ticks[0].singers.every((s) => s.state === "calibrating" && s.z === null && s.notes.length === 5 && s.notes.every(inKey)),
        "every step is told to whoever listens, from the first, where each holds the middle of their ranges while their reading is taken", JSON.stringify(ticks[0]));
  check(same(ticks[0].singers[0].notes, ticks[0].singers[2].notes) && ticks[39].singers.every((s) => s.state === "calibrating") && ticks[40].singers.every((s) => s.state === "singing"),
        "for their first ten seconds, and no longer", JSON.stringify([ticks[39].singers.map((s) => s.state), ticks[40].singers.map((s) => s.state)]));

  // now they part ways: ash stays, moth falls asleep, wren wakes
  for (let t = 12.25; t <= 60; t += 0.25) {
    ctx.currentTime = t;
    const w = Math.min(1, (t - 12) / 20);
    told = choir.feed([person("ash", "Ada", AWAKE), person("moth", "moth", mix(AWAKE, ASLEEP, w)), person("wren", "Wim", mix(ASLEEP, AWAKE, w))], t);
  }
  const [ash, moth, wren] = told;
  check(moth.notes[0] > ash.notes[0] && moth.notes[2] < ash.notes[2], "the one who falls asleep: their delta voice has climbed and their alpha voice has sunk, while the one who stayed awake holds",
        JSON.stringify({ ash: ash.notes, moth: moth.notes }));
  check(wren.notes[0] < ash.notes[0] && wren.notes[2] > ash.notes[2], "the one who wakes goes the other way: nobody is averaged with anybody", JSON.stringify({ wren: wren.notes }));
  check(told.every((s) => s.notes.every(inKey)), "and all of it is still in the key");
  check(notesLine(ash.notes).split(" ").length === 5 && /^\d[A-G]/.test(notesLine(ash.notes)), "a singer's notes can be written as names", notesLine(ash.notes));

  // a headband loses contact
  const before = choir.stateOf("moth").targets.slice();
  for (let t = 60.25; t <= 70; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("moth", "moth", AWAKE, false), person("wren", "Wim", AWAKE)], t); }
  check(told[1].state === "held" && same(choir.stateOf("moth").targets, before), "a headband with no contact: that singer keeps their last notes", JSON.stringify(told[1]));
  for (let t = 70.25; t <= 72; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("moth", "moth", ASLEEP), person("wren", "Wim", AWAKE)], t); }
  check(told[1].state === "singing", "and sings again when the contact is back");

  // somebody's stream stops for a moment: they keep their place, held, and are back at once
  const mothNotes = choir.stateOf("moth").targets.slice();
  for (let t = 72.25; t <= 80; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("wren", "Wim", AWAKE)], t); }
  check(choir.list().length === 3 && told[1].id === "moth" && told[1].state === "held" && same(told.map((s) => s.place), [-0.7, 0, 0.7]) && same(told[1].notes, mothNotes),
        "a singer whose stream stops for a few seconds keeps their place and their notes", JSON.stringify(told[1]));
  ctx.currentTime = 80.25;
  told = choir.feed([person("ash", "Ada", AWAKE), person("moth", "moth", ASLEEP), person("wren", "Wim", AWAKE)], 80.25);
  check(told[1].state === "singing" && ctx.made.started === 6 * 4, "and sings again the moment it is back, with no new start", `${told[1].state}, ${ctx.made.started} started`);

  // somebody leaves for good; somebody new comes
  for (let t = 80.5; t <= 100; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("wren", "Wim", AWAKE)], t); }
  check(choir.list().length === 3 && told[1].state === "held", "for twenty seconds they are still held");
  for (let t = 100.25; t <= 102; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("wren", "Wim", AWAKE)], t); }
  check(choir.list().length === 2 && same(told.map((s) => s.place), [-0.7, 0.7]) && choir.stateOf("moth") === null, "then they are let go, and the others stand either side of the middle");
  ctx.currentTime = 103;
  told = choir.feed([person("ash", "Ada", AWAKE), person("bee", "Bea", AWAKE), person("wren", "Wim", AWAKE)], 103);
  check(told[1].id === "bee" && told[1].state === "calibrating" && told[1].notes.length === 5 && told[1].z === null && told[0].state === "singing",
        "a newcomer is heard at once, in the middle of their ranges, while the others go on singing", JSON.stringify(told[1]));

  // the levels: many voices are turned down together, and there is one drone
  const bus = ctx.made.gains.find((g) => near(g.gain.target, 0.85 / Math.sqrt(3), 1e-9));
  check(!!bus && ctx.made.compressors.length === 1, "three singers are turned down together (by the square root of three) and pass one limiter");
  check(choir.drone.mix.drone === DEFAULTS.drone, "the drone is the choir's own, at the level one head's drone has");

  // somebody who was let go comes back later: their reading is still there
  for (let t = 103.25; t <= 130; t += 0.25) { ctx.currentTime = t; told = choir.feed([person("ash", "Ada", AWAKE), person("bee", "Bea", AWAKE), person("wren", "Wim", AWAKE)], t); }
  ctx.currentTime = 400;
  told = choir.feed([person("ash", "Ada", AWAKE), person("bee", "Bea", AWAKE), person("moth", "moth", ASLEEP), person("wren", "Wim", AWAKE)], 400);
  const back = told.find((s) => s.id === "moth");
  check(back.state === "singing" && back.z !== null, "somebody who comes back five minutes later sings at once: their reading was kept", JSON.stringify(back));
  ctx.currentTime = 401;
  choir.stop();
  check(choir.state.running === false && choir.list().length === 0 && choir.state.singers === 0, "stopping it lets everybody go");
  choir.start();
  ctx.currentTime = 402;
  told = choir.feed([person("ash", "Ada", AWAKE)], 402);
  check(told.length === 1 && told[0].place === 0 && told[0].state === "singing", "one person alone stands in the middle, and a choir that starts again does not start their reading again", JSON.stringify(told));
  choir.stop(0);
  const late = createChoir({ ctx: fakeContext(), key, rememberS: 60 });
  late.start();
  for (let t = 0; t <= 12; t += 0.25) late.feed([person("ash", "Ada", AWAKE)], t);
  for (let t = 12.25; t <= 40; t += 0.25) late.feed([], t);
  told = late.feed([person("ash", "Ada", AWAKE)], 200);
  check(told[0].state === "calibrating", "a reading is not kept for ever: after a long while the person is read afresh", JSON.stringify(told[0]));
  late.stop(0);
  let threw = false;
  const loud = createChoir({ ctx: fakeContext(), key });
  loud.onTick = () => { throw new Error("a listener that fails"); };
  loud.start();
  try { loud.feed([person("ash", "Ada", AWAKE)], 0); } catch { threw = true; }
  check(!threw, "a listener that fails does not stop the music");
  loud.stop(0);
}

console.log("who chose to be kept (what a recording of a night goes by)");
{
  const { createRelay } = await import("./relay.js");
  let t = 1000;
  const relay = createRelay({ url: "", clock: () => t });
  const row = { delta: 0.2, theta: 0.12, alpha: 0.4, beta: 0.2, gamma: 0.08 };
  const frames = (who) => {
    relay.ingest({ t: "quality", pseudonym: who, hsi: { TP9: 1, AF7: 1, AF8: 1, TP10: 1 } });
    relay.ingest({ t: "bands", pseudonym: who, rel: { TP9: row, AF7: row, AF8: row, TP10: row } });
  };
  relay.ingest({ t: "snapshot", people: [{ pseudonym: "kept-1", playable: true, logged: true }, { pseudonym: "not-kept-2", playable: true, logged: false }, { pseudonym: "silent-3", playable: true }] });
  relay.ingest({ t: "join", pseudonym: "joined-4", playable: true, logged: true });
  for (const who of ["kept-1", "not-kept-2", "silent-3", "joined-4"]) frames(who);
  t += 0.5;
  for (const who of ["kept-1", "not-kept-2", "silent-3", "joined-4"]) frames(who);
  const views = Object.fromEntries(relay.sharers(t).map((v) => [v.pseudonym, v.logged]));
  check(Object.keys(views).length === 4 && views["kept-1"] === true && views["joined-4"] === true && views["not-kept-2"] === false && views["silent-3"] === false, "a person's view says whether they left keep this share on; nothing said counts as no", JSON.stringify(views));
  relay.ingest({ t: "bands", pseudonym: "not-kept-2", logged: true, rel: { TP9: row, AF7: row, AF8: row, TP10: row } });
  check(relay.sharers(t).find((v) => v.pseudonym === "not-kept-2").logged === false, "and only the relay's word when they join counts, not a later frame's");
  relay.close();
}

const report = failures.length
  ? `\nFAIL ${failures.length} of ${assertions} assertions\n  - ${failures.join("\n  - ")}`
  : `\nPASS ${assertions} assertions`;
console.log(report);
setTimeout(() => process.exit(failures.length ? 1 : 0), 10);
