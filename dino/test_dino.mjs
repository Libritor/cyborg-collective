// Tests of dino/: the reading of the flicker from made-up EEG whose answer is
// known, and the creature's solid.   node dino/test_dino.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  FS, WINDOW_S, STEP_S, chooseFrequencies, windowScores, fitBaseline, zScores, decide,
  calibrationReport, summariseChoice,
} from './ssvep.js'
import { makeCreature, edgeReport, volume, toStl } from './blend.js'

let failed = 0
function test(name, fn) {
  try {
    fn()
    console.log('ok  ', name)
  } catch (e) {
    failed++
    console.log('FAIL', name, '\n     ', e.message)
  }
}

// --- made-up EEG -------------------------------------------------------------

function rng(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function gauss(r) {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())
}

/**
 * `plan`: [{ seconds, look }] (look = target index or -1). EEG of three
 * channels at 256 Hz: pink noise of about 10 uV, alpha at 10 Hz that waxes and
 * wanes, mains at 60 Hz, blinks, and the flicker response of the target looked
 * at (amplitude `amp` uV at f, half at 2f; a third of that on TP9 and TP10).
 */
function makeEeg(plan, freqs, amp, seed) {
  const r = rng(seed)
  const n = Math.round(plan.reduce((a, p) => a + p.seconds, 0) * FS)
  const ch = { AUX: new Float32Array(n), TP9: new Float32Array(n), TP10: new Float32Array(n) }
  const cue = new Int8Array(n)
  let i0 = 0
  for (const p of plan) {
    const i1 = i0 + Math.round(p.seconds * FS)
    cue.fill(p.look, i0, i1)
    i0 = i1
  }
  for (const [name, gain] of [['AUX', 1], ['TP9', 0.33], ['TP10', 0.33]]) {
    const x = ch[name]
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
    const phase = freqs.map(() => r() * 2 * Math.PI)
    const alphaPhase = r() * 6
    for (let i = 0; i < n; i++) {
      const w = gauss(r)
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362
      b6 = w * 0.115926
      const t = i / FS
      let v = pink * 3.3 + 4 * Math.max(0, Math.sin(0.4 * t + alphaPhase)) * Math.sin(2 * Math.PI * 10.1 * t)
      v += 3 * Math.sin(2 * Math.PI * 60 * t)
      if (name === 'AUX' && cue[i] >= 0) {
        const f = freqs[cue[i]]
        const ph = phase[cue[i]]
        v += gain * amp * (Math.sin(2 * Math.PI * f * t + ph) + 0.5 * Math.sin(4 * Math.PI * f * t + 2 * ph))
      } else if (cue[i] >= 0) {
        const f = freqs[cue[i]]
        v += gain * amp * Math.sin(2 * Math.PI * f * t)
      }
      x[i] = v
    }
  }
  // A blink every 4 s, on the channels near the eyes most (here: all, small).
  for (let s = 2 * FS; s < n; s += 4 * FS) for (let k = 0; k < 60; k++) for (const x of Object.values(ch)) x[s + k] += 40 * Math.sin((Math.PI * k) / 60)
  return { ch, cue, n }
}

const WEIGHTS = { AUX: 1, TP9: 0.35, TP10: 0.35 }
const W = WINDOW_S * FS

/** Windows every 0.25 s. `cued`: only those that lie in one part of the plan,
 *  from 0.5 s after it starts (as the page does in the calibration). */
function windows(eeg, freqs, cued = true) {
  const out = []
  const step = STEP_S * FS
  for (let end = W; end <= eeg.n; end += step) {
    const start = end - W
    const c = eeg.cue[start]
    let same = true
    for (let i = start - FS / 2; i < end; i += 16) if (i < 0 || eeg.cue[i] !== c) same = false
    if (cued && !same) continue
    const ch = {}
    for (const [k, x] of Object.entries(eeg.ch)) ch[k] = x.subarray(start, end)
    out.push({ cue: c, scores: windowScores(ch, freqs, WEIGHTS) })
  }
  return out
}

const freqs = chooseFrequencies(60).map((f) => f.hz)

function calibrationPlan(seed) {
  const r = rng(seed)
  const order = [0, 1, 2, 3, 0, 1, 2, 3].sort(() => r() - 0.5)
  const plan = [{ seconds: 6, look: -1 }]
  for (const t of order) plan.push({ seconds: 1.5, look: -1 }, { seconds: 7, look: t })
  return plan
}

function session(amp, seed, choosePlan) {
  const cal = windows(makeEeg(calibrationPlan(seed), freqs, amp, seed), freqs)
  const base = fitBaseline(cal)
  const report = calibrationReport(cal, base, 4)
  const ch = windows(makeEeg(choosePlan, freqs, amp, seed + 1000), freqs, false)
  const decisions = ch.map((w) => decide(zScores(w.scores, base)))
  return { report, choice: summariseChoice(decisions, 4) }
}

// --- tests -------------------------------------------------------------------

test('a 60 Hz screen: 6.67, 8.57, 12 and 15 Hz (9, 7, 5 and 4 frames)', () => {
  const f = chooseFrequencies(60)
  assert.deepEqual(f.map((x) => x.frames), [9, 7, 5, 4])
  const g = chooseFrequencies(144)
  assert.equal(new Set(g.map((x) => x.frames)).size, 4)
  for (const x of g) assert.ok(Math.abs(x.hz - 10) > 1, 'no target near the alpha rhythm: ' + x.hz)
})

test('the flicker looked at is read back from made-up EEG (2 uV at Oz, 4 sessions)', () => {
  let hit = 0
  let acc = 0
  for (const seed of [11, 12, 13, 14]) {
    const { report } = session(2, seed, [{ seconds: 5, look: 0 }])
    console.log('      calibration: right %d of %d cue windows (%s), %d%% of decided, verdict %s',
      report.right, report.total, (100 * report.hit).toFixed(0) + '%', Math.round(100 * report.accuracy), report.verdict)
    hit += report.hit / 4
    acc += report.accuracy / 4
  }
  assert.ok(acc >= 0.9, 'accuracy ' + acc)
  assert.ok(hit >= 0.5, 'hit ' + hit)
})

test('the mix follows how long each dinosaur was looked at (24 s T. rex, 16 s Nessie)', () => {
  const plan = [{ seconds: 12, look: 0 }, { seconds: 8, look: 2 }, { seconds: 12, look: 0 }, { seconds: 8, look: 2 }]
  const { choice } = session(2, 21, plan)
  console.log('      choice:', choice.picks.map((p) => `${p.target}: ${Math.round(p.weight * 100)}%`).join(', '),
    `(${Math.round(choice.decidedShare * 100)}% of windows decided)`)
  assert.ok(choice.clear)
  assert.deepEqual(choice.picks.map((p) => p.target), [0, 2])
  assert.ok(Math.abs(choice.picks[0].weight - 0.6) < 0.15, 'weight ' + choice.picks[0].weight)
})

test('no flicker response at all (a fake signal): "no clear choice" in at least 19 of 20 sessions', () => {
  let clear = 0
  let weak = 0
  let decided = 0
  for (let s = 0; s < 20; s++) {
    const { report, choice } = session(0, 100 + s, [{ seconds: 40, look: 0 }])
    if (choice.clear) clear++
    if (report.verdict === 'weak') weak++
    decided += choice.decidedShare
  }
  console.log('      noise only: %d of 20 sessions gave a choice; calibration said weak in %d of 20; windows decided %s%%',
    clear, weak, (5 * decided).toFixed(1))
  assert.ok(clear <= 1, clear + ' sessions gave a choice from noise')
  assert.ok(weak >= 19, 'calibration said weak in only ' + weak)
})

test('how the reading falls off with a weaker response (for the README)', () => {
  const rows = []
  for (const amp of [0.5, 1, 1.5, 2, 3]) {
    let hit = 0
    let acc = 0
    for (let s = 0; s < 4; s++) {
      const { report } = session(amp, 300 + s, [{ seconds: 3, look: 0 }])
      hit += report.hit / 4
      acc += report.accuracy / 4
    }
    rows.push(`${amp} uV: ${Math.round(hit * 100)}% of cue windows right, ${Math.round(acc * 100)}% of decided`)
  }
  console.log('      ' + rows.join('\n      '))
})

// --- the creature ------------------------------------------------------------

const meta = JSON.parse(readFileSync(new URL('./fields/fields.json', import.meta.url)))
const fields = meta.dinos.map((d) => new Int8Array(readFileSync(new URL('./fields/' + d.file, import.meta.url))))

for (const [name, w] of [['one dinosaur (T. rex)', [1, 0, 0, 0]], ['60% T. rex, 40% Triceratops', [0.6, 0.4, 0, 0]],
  ['50% T. rex, 50% Nessie', [0.5, 0, 0.5, 0]], ['three: 40/30/30', [0.4, 0.3, 0, 0.3]]]) {
  test('creature, ' + name + ': one piece, no holes, facing out, 120 mm long', () => {
    const { mesh } = makeCreature(fields, w, meta)
    assert.ok(mesh.indices.length > 3000)
    const e = edgeReport(mesh)
    console.log('      %d triangles; holes %d, pinched edges %d of %d', mesh.indices.length / 3, e.holes, e.pinches, e.edges)
    assert.equal(e.holes, 0, 'holes')
    assert.equal(e.flipped, 0, 'flipped edges')
    assert.ok(e.pinches <= e.edges * 0.001, 'pinched edges ' + e.pinches)
    assert.ok(volume(mesh) > 0, 'faces inwards')
    const stl = toStl(mesh)
    assert.equal(stl.buffer.byteLength, 84 + 50 * (mesh.indices.length / 3))
    assert.ok(Math.abs(Math.max(stl.size[0], stl.size[1]) - 120) < 1e-3)
    assert.ok(stl.size[2] > 20 && stl.size[2] < 120)
  })
}


// --- the headband's packets --------------------------------------------------

const { decodeEeg, Ring } = await import('./muse.js')
test('a Muse EEG packet: packet number and 12 samples, 0.488 uV a step around 2048', () => {
  const raw = [2048, 2049, 0, 4095, 2048 + 205, 2048 - 205, 1, 2, 3, 4, 5, 6]
  const b = new Uint8Array(20)
  b[0] = 0x01
  b[1] = 0x02
  for (let i = 0; i < 12; i += 2) {
    const a = raw[i]
    const c = raw[i + 1]
    const o = 2 + (i / 2) * 3
    b[o] = a >> 4
    b[o + 1] = ((a & 0xf) << 4) | (c >> 8)
    b[o + 2] = c & 0xff
  }
  const { index, samples } = decodeEeg(new DataView(b.buffer))
  assert.equal(index, 0x0102)
  assert.deepEqual(samples.map((v) => Math.round(v / 0.48828125) + 2048), raw)
  assert.ok(Math.abs(samples[4] - 100.1) < 0.05)
})

test('the ring keeps the last samples in order', () => {
  const r = new Ring(4, 2, ['AUX'])
  r.push('AUX', [1, 2, 3, 4, 5])
  r.push('AUX', [6, 7, 8, 9, 10])
  assert.deepEqual(Array.from(r.last('AUX', 3)), [8, 9, 10])
  assert.equal(r.last('AUX', 9), null)
})

const { createHash } = await import('node:crypto')
test("the page's rule allows its import map by the map's own hash", () => {
  // The browser hashes the script as parsed, with each line ending in a bare line feed.
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8').split('\r').join('')
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]
  const hash = createHash('sha256').update(map).digest('base64')
  assert.ok(html.includes(`'sha256-${hash}'`), 'edit the hash in the Content-Security-Policy to ' + hash)
})

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exitCode = failed ? 1 : 0
