// Dino Print: the page. Owns the headband (or the made-up EEG), the flicker,
// the calibration, the choice, and the creature's 3-D view and files.
// The measuring is in ssvep.js, the creature in blend.js; both are tested in
// node (dino/test_dino.mjs).
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  FS, WINDOW_S, STEP_S, chooseFrequencies, windowScores, fitBaseline, zScores, decide,
  calibrationReport, summariseChoice,
} from './ssvep.js?v=1'
import { makeCreature, toStl } from './blend.js?v=1'
import { Muse, Ring, CHANNELS } from './muse.js?v=1'

const $ = (id) => document.getElementById(id)
const W = WINDOW_S * FS
const LEAD = FS / 2 // a window counts only if the same thing was shown for 0.5 s before it too
const STEP = STEP_S * FS
const REST_S = 6
const GAP_S = 1.5
const CUE_S = 7
const CHOOSE_S = 40

// Labels kept with each sample: what the screen showed when it arrived.
const IDLE = -9
const REST = -1
const GAP = -2
const CHOOSING = 100

const state = {
  dinos: [], // { id, name, picture }
  meta: null,
  fields: null,
  source: null, // 'muse' or 'simulated'
  bandName: null,
  label: IDLE,
  phase: 'idle', // idle, calibrating, choosing
  weights: null, // channel weights for this session
  targets: null, // [{ frames, hz }]
  refreshHz: null,
  dropped: 0,
  frames: 0,
  calWindows: [],
  base: null,
  report: null,
  decisions: [],
  choice: null,
  creature: null, // { weights, source, mesh }
  lastCount: 0,
  started: null,
  raw: { cal: null, choose: null },
}
const ring = new Ring(FS, 240, [...CHANNELS, 'LABEL'])
const quality = {}

// --- start: the dinosaurs and their fields ----------------------------------

async function load() {
  const meta = await (await fetch('fields/fields.json')).json()
  state.meta = meta
  state.dinos = meta.dinos.map((d) => ({ id: d.id, name: d.name, picture: `pictures/${d.id}.png` }))
  buildTiles()
  buildShares()
  buildSliders()
  state.fields = await Promise.all(meta.dinos.map(async (d) => new Int8Array(await (await fetch('fields/' + d.file)).arrayBuffer())))
}

function buildTiles() {
  const grid = $('flicker-grid')
  grid.replaceChildren(...state.dinos.map((d, i) => {
    const t = document.createElement('div')
    t.className = 'ftile'
    t.dataset.i = i
    t.innerHTML = `<img src="${d.picture}" alt=""><span class="fname">${d.name}</span>`
    // Made-up EEG: the pointer over a tile stands in for the eyes on it.
    t.addEventListener('pointerenter', () => { sim.look = i })
    t.addEventListener('pointerleave', () => { if (sim.look === i) sim.look = -1 })
    return t
  }))
}

function buildShares() {
  $('shares').replaceChildren(...state.dinos.map((d, i) => {
    const s = document.createElement('div')
    s.className = 'share'
    s.innerHTML = `<img src="${d.picture}" alt=""><b>${d.name}</b> <small id="share-n-${i}">0 windows</small><div class="bar"><i id="share-${i}"></i></div>`
    return s
  }))
}

function buildSliders() {
  $('sliders').replaceChildren(...state.dinos.map((d, i) => {
    const l = document.createElement('label')
    l.innerHTML = `<span>${d.name}</span><input type="range" min="0" max="100" value="${i === 0 ? 60 : i === 1 ? 40 : 0}" id="hand-${i}"><output id="hand-o-${i}"></output>`
    const input = l.querySelector('input')
    const out = l.querySelector('output')
    const show = () => { out.textContent = input.value + '%' }
    input.addEventListener('input', show)
    show()
    return l
  }))
}

// --- the headband -------------------------------------------------------------

const muse = new Muse()

function onSamples(name, samples) {
  ring.push(name, samples)
  // TP9 is the clock: each of its packets carries the label of what was on the screen.
  if (name === 'TP9') ring.push('LABEL', new Float32Array(samples.length).fill(state.label))
}

async function connect() {
  if (!Muse.available()) {
    $('band-status').textContent = 'This browser has no Web Bluetooth. Use Chrome or Edge on a computer, on a secure page (https) or on localhost.'
    return
  }
  $('band-status').textContent = 'Choose the Muse in the list the browser shows...'
  try {
    muse.onSamples = onSamples
    muse.onBattery = (p) => { state.battery = p }
    muse.onDisconnect = () => {
      $('band-status').textContent = 'The headband disconnected.'
      if (state.phase !== 'idle') stopRun('The headband disconnected, so the run stopped.')
    }
    state.bandName = await muse.connect()
    state.source = 'muse'
    $('band-status').textContent = `Connected: ${state.bandName}. Wait a few seconds for the signal below to settle.`
    ready()
  } catch (e) {
    $('band-status').textContent = 'Could not connect: ' + (e.message || e) + ' (Is the Muse on, and not connected to a phone app?)'
  }
}

// --- made-up EEG ---------------------------------------------------------------
// Noise like a real band's (pink, about 10 uV), an alpha rhythm, mains hum,
// and a flicker response of 2.5 uV at the rate of the tile looked at: in the
// calibration, the tile asked for; while choosing, the tile under the pointer.

const sim = { timer: null, look: -1, t: 0 }

function gauss() {
  return Math.sqrt(-2 * Math.log(Math.random() + 1e-12)) * Math.cos(2 * Math.PI * Math.random())
}

function simulate() {
  state.source = 'simulated'
  state.bandName = 'made-up EEG'
  $('band-status').textContent = 'Made-up EEG. In the calibration it follows the frame; while choosing, put the pointer on the dinosaur you would look at. Nothing here is read from a brain.'
  const per = 12
  const pink = {}
  for (const c of CHANNELS) pink[c] = new Float64Array(7)
  sim.timer = setInterval(() => {
    const out = {}
    for (const c of CHANNELS) out[c] = new Float32Array(per)
    let look = -1
    if (state.phase === 'calibrating' && state.label >= 0) look = state.label
    if (state.phase === 'choosing') look = sim.look
    for (let i = 0; i < per; i++) {
      const t = sim.t++ / FS
      for (const c of CHANNELS) {
        const b = pink[c]
        const w = gauss()
        b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852
        b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898
        let v = 3.3 * (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362)
        b[6] = w * 0.115926
        v += 4 * Math.max(0, Math.sin(0.4 * t)) * Math.sin(2 * Math.PI * 10.1 * t) + 3 * Math.sin(2 * Math.PI * 60 * t)
        if (look >= 0 && state.targets) {
          const f = state.targets[look].hz
          const gain = c === 'AUX' ? 1 : c === 'TP9' || c === 'TP10' ? 0.33 : 0.1
          v += gain * 2.5 * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t))
        }
        out[c][i] = v
      }
    }
    for (const c of CHANNELS) onSamples(c, out[c])
  }, (1000 * per) / FS)
  ready()
}

// --- signal quality -----------------------------------------------------------

function spread(x) {
  let m = 0
  for (const v of x) m += v
  m /= x.length
  let s = 0
  for (const v of x) s += (v - m) ** 2
  return Math.sqrt(s / x.length)
}

function showQuality() {
  if (!state.source) return
  const row = $('chan-row')
  if (!row.children.length) {
    row.replaceChildren(...CHANNELS.map((c) => {
      const d = document.createElement('div')
      d.className = 'chan' + (c === 'AUX' ? ' main' : '')
      d.innerHTML = `<b>${c}</b><span id="q-${c}">-</span> uV`
      return d
    }))
    $('channels').hidden = false
  }
  for (const c of CHANNELS) {
    const x = ring.last(c, 2 * FS)
    const s = x ? spread(x) : null
    quality[c] = s
    $('q-' + c).textContent = s == null ? '-' : s.toFixed(1)
    const box = $('q-' + c).parentElement
    box.classList.toggle('good', s != null && s >= 3 && s <= 40)
    box.classList.toggle('bad', s == null || s < 1 || s > 100)
  }
  $('aux-note').textContent = auxGood()
    ? 'The back-of-head electrode (AUX) gives a signal: it will be used, with the two behind the ears.'
    : 'No usable signal from the back-of-head electrode (AUX) yet. Check that it is plugged in and touches the skin. Without it the page uses the two behind the ears, which pick up much less of the flicker.'
}

function auxGood() {
  const s = quality.AUX
  return s != null && s >= 1 && s <= 100
}

// --- the screen: refresh rate and the flicker -----------------------------------

function measureRefresh() {
  return new Promise((resolve) => {
    const times = []
    const step = (t) => {
      times.push(t)
      if (times.length < 90) requestAnimationFrame(step)
      else {
        const dt = times.slice(1).map((v, i) => v - times[i]).sort((a, b) => a - b)
        resolve(1000 / dt[Math.floor(dt.length / 2)])
      }
    }
    requestAnimationFrame(step)
  })
}

let flickerOn = false
let cueTile = -1

function flickerLoop() {
  const tiles = [...$('flicker-grid').children]
  const period = 1000 / state.refreshHz
  let last = null
  const step = (t) => {
    if (state.phase === 'idle') return
    if (last != null && t - last > 1.5 * period) state.dropped += Math.round((t - last) / period) - 1
    last = t
    state.frames++
    const f = state.frames
    tiles.forEach((tile, i) => {
      const n = state.targets[i].frames
      tile.classList.toggle('on', flickerOn && f % n < n / 2)
      tile.classList.toggle('cued', i === cueTile)
    })
    tick(t)
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

let schedule = []
let onDone = null

/** Runs `steps` ([{ label, seconds, flicker, cue, text }]) on the flicker screen. */
async function run(phase, steps, done) {
  if (!state.refreshHz) {
    state.refreshHz = await measureRefresh()
    state.targets = chooseFrequencies(state.refreshHz)
    $('screen-status').textContent = `Screen: ${state.refreshHz.toFixed(1)} Hz. Flicker rates: ` +
      state.dinos.map((d, i) => `${d.name} ${state.targets[i].hz.toFixed(2)} Hz`).join(', ') + '.'
  }
  state.phase = phase
  state.weights = auxGood() ? { AUX: 1, TP9: 0.35, TP10: 0.35 } : { TP9: 1, TP10: 1 }
  state.dropped = 0
  state.frames = 0
  state.lastCount = ring.count.LABEL
  let t = 0
  schedule = steps.map((s) => ({ ...s, from: (t += s.seconds) - s.seconds, to: t }))
  onDone = done
  state.started = null
  $('flicker').hidden = false
  const note = $('flicker').querySelector('.sim-note')
  if (state.source === 'simulated' && !note) {
    const p = document.createElement('p')
    p.className = 'sim-note'
    p.textContent = 'MADE-UP EEG: not read from a brain'
    $('flicker').appendChild(p)
  }
  document.documentElement.requestFullscreen?.().catch(() => {})
  flickerLoop()
}

function tick(now) {
  if (state.started == null) state.started = now
  const t = (now - state.started) / 1000
  const step = schedule.find((s) => t >= s.from && t < s.to)
  if (!step) {
    const done = onDone
    finishRun()
    done && done()
    return
  }
  state.label = step.label
  flickerOn = step.flicker
  cueTile = step.cue ?? -1
  $('cross').hidden = !step.cross
  $('cue').textContent = step.text ? step.text.replace('{s}', Math.ceil(step.to - t)) : ''
}

function finishRun() {
  state.phase = 'idle'
  state.label = IDLE
  flickerOn = false
  cueTile = -1
  $('flicker').hidden = true
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
}

function stopRun(why) {
  finishRun()
  $('screen-status').textContent = why || 'Stopped.'
}

// --- windows: every quarter second while a run is on ---------------------------

function windowTick() {
  if (state.phase === 'idle') return
  const c = ring.count.LABEL
  if (c - state.lastCount < STEP || c < W + LEAD) return
  state.lastCount = c
  const labels = ring.last('LABEL', W + LEAD)
  const l = labels[0]
  for (const v of labels) if (v !== l) return
  const channels = {}
  for (const name of Object.keys(state.weights)) {
    const x = ring.last(name, W)
    if (!x) return
    channels[name] = x
  }
  const scores = windowScores(channels, state.targets.map((t) => t.hz), state.weights)
  if (state.phase === 'calibrating' && (l === REST || (l >= 0 && l < state.dinos.length))) {
    state.calWindows.push({ cue: l, scores })
  } else if (state.phase === 'choosing' && l === CHOOSING) {
    const d = decide(zScores(scores, state.base))
    state.decisions.push(d)
    showShares()
  }
}

// --- calibration -----------------------------------------------------------------

function calibrate() {
  const order = [...state.dinos.keys(), ...state.dinos.keys()]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]]
  }
  const steps = [{ label: REST, seconds: REST_S, flicker: false, cross: true, text: '' }]
  for (const k of order) {
    steps.push({ label: GAP, seconds: GAP_S, flicker: true, cue: k, text: `Next: the ${state.dinos[k].name}` })
    steps.push({ label: k, seconds: CUE_S, flicker: true, cue: k, text: '' })
  }
  state.calWindows = []
  const from = ring.count.LABEL
  run('calibrating', steps, () => {
    state.raw.cal = keepRaw(from)
    finishCalibration()
  })
}

function finishCalibration() {
  const n = state.dinos.length
  const cues = state.calWindows.filter((w) => w.cue >= 0).length
  if (cues < 20) {
    $('cal-result').hidden = false
    $('cal-verdict').textContent = `Only ${cues} windows of EEG came in during the calibration, too few to say anything. Check the headband and try again.`
    return
  }
  state.base = fitBaseline(state.calWindows)
  const r = (state.report = calibrationReport(state.calWindows, state.base, n))
  $('cal-result').hidden = false
  const pct = (v) => Math.round(v * 100) + '%'
  $('cal-table').innerHTML = '<tr><th>Asked to look at</th><th>Windows</th><th>Read</th><th>Right</th></tr>' +
    r.per.map((p, i) => `<tr><td>${state.dinos[i].name}</td><td>${p.windows}</td><td>${p.decided}</td><td>${p.right}</td></tr>`).join('') +
    `<tr><th>All</th><th>${r.total}</th><th>${r.decided}</th><th>${r.right}</th></tr>`
  const said = {
    strong: 'Strong: your brain was read clearly. The choice will be yours.',
    usable: 'Usable: your brain was read some of the time. Look at each dinosaur a little longer while choosing.',
    weak: 'Weak: the page could not tell reliably which dinosaur you looked at. A choice now would be mostly chance. Check the back-of-head electrode and calibrate again, or mix by hand below.',
  }[r.verdict]
  $('cal-verdict').innerHTML = `<span class="verdict-${r.verdict}">${said}</span> It named the dinosaur asked for in ${r.right} of ${r.total} windows (${pct(r.hit)}); when it named one, it was right ${pct(r.accuracy)} of the time (chance: ${pct(r.chance)}).` +
    (state.dropped > state.frames * 0.02 ? ` The screen dropped ${state.dropped} frames of ${state.frames}, so the flicker was not steady: close other programs and try again.` : '') +
    (state.weights.AUX ? '' : ' (Read from the two electrodes behind the ears only: no signal from the back of the head.)')
  $('choose-go').disabled = false
}

// --- choosing -----------------------------------------------------------------

function choose() {
  state.decisions = []
  showShares()
  $('choice').hidden = false
  $('choice-verdict').textContent = ''
  const from = ring.count.LABEL
  run('choosing', [
    { label: GAP, seconds: 2, flicker: true, text: 'Look at the dinosaurs you like' },
    { label: CHOOSING, seconds: CHOOSE_S, flicker: true, text: '' },
  ], () => {
    state.raw.choose = keepRaw(from)
    finishChoice()
  })
}

function showShares() {
  const s = summariseChoice(state.decisions, state.dinos.length)
  s.counts.forEach((c, i) => {
    $('share-' + i).style.width = Math.round(s.share[i] * 100) + '%'
    $('share-n-' + i).textContent = `${c} window${c === 1 ? '' : 's'}`
  })
  return s
}

function finishChoice() {
  const s = (state.choice = showShares())
  const pct = (v) => Math.round(v * 100) + '%'
  if (!s.clear) {
    $('choice-verdict').innerHTML = `<span class="verdict-weak">No clear choice.</span> Only ${s.decided} of ${s.windows} windows (${pct(s.decidedShare)}) named a dinosaur; at least ${pct(0.25)} are needed. That is about what noise alone gives, so no creature is made from it. Try again, looking at each dinosaur for longer, or mix by hand.`
    return
  }
  const names = s.picks.map((p) => `${pct(p.weight)} ${state.dinos[p.target].name}`).join(', ')
  const weak = state.report && state.report.verdict === 'weak'
  $('choice-verdict').innerHTML = `Your brain chose: <b>${names}</b>. ${s.decided} of ${s.windows} windows named a dinosaur.` +
    (weak ? ' <span class="verdict-weak">The calibration was weak, so treat this as partly chance.</span>' : '')
  const weights = state.dinos.map((_, i) => (s.picks.find((p) => p.target === i) || { weight: 0 }).weight)
  showCreature(weights, state.source === 'simulated' ? 'simulated' : weak ? 'brain (weak reading)' : 'brain')
}

// --- the creature ---------------------------------------------------------------

let view = null

function setupView() {
  const stage = $('stage3d')
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  stage.appendChild(renderer.domElement)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#1c2029')
  scene.add(new THREE.HemisphereLight('#ffffff', '#445', 1.4))
  const sun = new THREE.DirectionalLight('#ffffff', 2.2)
  sun.position.set(1, 2, 1.5)
  scene.add(sun)
  const camera = new THREE.PerspectiveCamera(35, 4 / 3, 0.01, 20)
  camera.position.set(0.9, 0.6, 1.3)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(0, 0.25, 0)
  controls.autoRotate = true
  controls.autoRotateSpeed = 1.5
  const resize = () => {
    const w = stage.clientWidth
    const h = stage.clientHeight
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  new ResizeObserver(resize).observe(stage)
  resize()
  renderer.setAnimationLoop(() => {
    controls.update()
    renderer.render(scene, camera)
  })
  return { scene, mesh: null }
}

function showCreature(weights, source) {
  if (!state.fields) {
    $('mix-text').textContent = 'The dinosaurs are still loading; try again in a moment.'
    return
  }
  const { mesh } = makeCreature(state.fields, weights, state.meta)
  state.creature = { weights, source, mesh, made: new Date().toISOString() }
  try {
    view = view || setupView()
    $('stage-note').hidden = true
    if (view.mesh) {
      view.scene.remove(view.mesh)
      view.mesh.geometry.dispose()
    }
    const { dims, voxel, origin } = state.meta
    const pos = new Float32Array(mesh.positions.length)
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = (mesh.positions[i] - dims[0] / 2) * voxel
      pos[i + 1] = mesh.positions[i + 1] * voxel + origin[1]
      pos[i + 2] = (mesh.positions[i + 2] - dims[2] / 2) * voxel
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
    g.computeVertexNormals()
    view.mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#8fb996', roughness: 0.65, metalness: 0.05 }))
    view.scene.add(view.mesh)
  } catch (e) {
    $('stage-note').hidden = false
    $('stage-note').textContent = 'This browser cannot draw in 3-D (' + (e.message || e) + '); the print file below still works.'
  }
  const parts = weights.map((w, i) => [w, i]).filter(([w]) => w > 0).sort((a, b) => b[0] - a[0])
  $('mix-text').innerHTML = parts.map(([w, i]) => `<b>${Math.round(w * 100)}%</b> ${state.dinos[i].name}`).join(' + ') +
    `<br><small class="status">Chosen by: ${source}.</small>`
  $('creature-sub').textContent = 'Drag to turn it; scroll to come closer.'
  $('stl').disabled = false
  $('record').disabled = false
  $('creature').scrollIntoView({ behavior: 'smooth' })
}

function fileName(ext) {
  const c = state.creature
  const names = c.weights.map((w, i) => [w, i]).filter(([w]) => w > 0).sort((a, b) => b[0] - a[0])
    .map(([w, i]) => `${state.dinos[i].id}${Math.round(w * 100)}`).join('-')
  const by = c.source.startsWith('brain') ? 'brain' : c.source
  return `dino-print_${names}_${by}_${c.made.slice(0, 16).replace(/[:T]/g, '-')}.${ext}`
}

function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function keepRaw(from) {
  const n = ring.count.LABEL - from
  if (n <= 0 || n > ring.n) return null
  const out = { fs: FS, labels: Array.from(ring.last('LABEL', n)) }
  for (const c of ['TP9', 'TP10', 'AUX']) {
    const x = ring.last(c, n)
    if (x) out[c] = Array.from(x, (v) => Math.round(v * 100) / 100)
  }
  return out
}

function record() {
  const c = state.creature
  const rec = {
    what: 'Dino Print: a creature chosen by a brain (Cyborg Collective)',
    made: c.made,
    chosen_by: c.source,
    headband: state.bandName,
    electrodes: state.weights,
    mix: Object.fromEntries(state.dinos.map((d, i) => [d.id, Math.round(c.weights[i] * 1000) / 1000])),
    screen_hz: state.refreshHz && Math.round(state.refreshHz * 100) / 100,
    flicker_hz: state.targets && Object.fromEntries(state.dinos.map((d, i) => [d.id, Math.round(state.targets[i].hz * 100) / 100])),
    method: { window_s: WINDOW_S, step_s: STEP_S },
    calibration: state.report && {
      verdict: state.report.verdict, windows: state.report.total, read: state.report.decided, right: state.report.right,
      per_dinosaur: Object.fromEntries(state.dinos.map((d, i) => [d.id, state.report.per[i]])),
    },
    choice: state.choice && { windows: state.choice.windows, read: state.choice.decided, counts: Object.fromEntries(state.dinos.map((d, i) => [d.id, state.choice.counts[i]])) },
    print_file: fileName('stl'),
  }
  if ($('keep-raw').checked) rec.raw_eeg = { note: 'uV; labels: -1 rest, -2 between, 0..3 the dinosaur asked for, 100 choosing', calibration: state.raw.cal, choosing: state.raw.choose }
  download(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }), fileName('json'))
}

// --- wiring -----------------------------------------------------------------------

function ready() {
  $('connect').disabled = true
  $('simulate').disabled = true
  $('calibrate-go').disabled = false
  setInterval(showQuality, 500)
  setInterval(windowTick, 50)
}

$('agree').addEventListener('change', () => {
  const ok = $('agree').checked && !state.source
  $('connect').disabled = !ok || !Muse.available()
  $('simulate').disabled = !ok
  $('band-status').textContent = !ok ? 'Tick the box above first.'
    : Muse.available() ? 'Ready to connect.' : 'This browser has no Web Bluetooth (use Chrome or Edge, on https or localhost). You can still try it with made-up EEG.'
})
$('connect').addEventListener('click', connect)
$('simulate').addEventListener('click', simulate)
$('calibrate-go').addEventListener('click', calibrate)
$('choose-go').addEventListener('click', choose)
$('stop').addEventListener('click', () => stopRun())
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.phase !== 'idle') stopRun() })
$('stl').addEventListener('click', () => {
  const { buffer } = toStl(state.creature.mesh)
  download(new Blob([buffer], { type: 'model/stl' }), fileName('stl'))
})
$('record').addEventListener('click', record)
$('hand-go').addEventListener('click', () => {
  const v = state.dinos.map((_, i) => Number($('hand-' + i).value))
  const sum = v.reduce((a, b) => a + b, 0)
  if (!sum) return
  showCreature(v.map((x) => x / sum), 'hand (not from the brain)')
})

load().catch((e) => { $('band-status').textContent = 'Could not load the dinosaurs: ' + e.message })
