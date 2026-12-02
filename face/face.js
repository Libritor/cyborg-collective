// face.js: the page's controller. It owns the camera, the loop that reads each picture, the colour sampling, and
// what is written and drawn on the page. The measuring itself is in the modules beside it (rppg.js, dsp.js,
// expression.js, eyes.js, arousal.js); the face model is in landmarks.js.
//
// Nothing here sends anything: there is no fetch, no socket and no storage in this file, and the page's
// Content-Security-Policy would stop one if there were.

import { createFaceLandmarker, landmarkBox, faceBounds, averageEAR, FOREHEAD, LEFT_CHEEK, RIGHT_CHEEK } from './landmarks.js';
import { RppgEngine } from './rppg.js';
import { EyeTracker } from './eyes.js';
import { readExpression, EXPRESSIONS } from './expression.js';
import { ArousalEstimator } from './arousal.js';
import { SteadyJudge } from './steady.js';

const WINDOW_S = 12;          // seconds of skin colour the pulse is counted from
const BASELINE_S = 20;        // seconds of clean readings taken as the person's own baseline
const TICK_MS = 333;          // how often the numbers are recomputed and written
const HOLD_MS = 3000;         // a pulse that drops out is shown greyed for this long, then goes
const STALE_S = 2.0;          // no fresh skin colour for this long = no signal
const GAP_S = 1.0;            // a hole this long in the colour trace starts the window again

const $ = (id) => document.getElementById(id);
const video = $('cam');
const overlay = $('overlay');
const stage = $('stage');
const sampler = document.createElement('canvas');   // a small copy of each picture, to read colours from
const sctx = sampler.getContext('2d', { willReadFrequently: true });

const params = new URLSearchParams(location.search);
const PREFER = params.get('engine') === 'cpu' ? 'cpu' : 'gpu';

const rppg = new RppgEngine({ windowSec: WINDOW_S, minSec: 6 });
const eyes = new EyeTracker({ earThreshold: 0.21 });
const arousal = new ArousalEstimator({ calibrationSec: BASELINE_S });
const judge = new SteadyJudge();   // steady = the same rhythm, clean, for eight seconds running

// what the page knows at this moment; the page's test reads it as window.__face.state
const state = {
  running: false,
  model: 'none',              // none | loading | GPU | CPU | failed
  face: false,
  frames: 0, samples: 0, fps: 0,
  pulse: 'idle',              // idle | collecting | reading | steady | low | none
  bpm: null, quality: 0, progress: 0, rmssd: null, sdnn: null,
  heldFor: 0,                 // seconds the present clean rhythm has held; steady at judge.holdSec
  expression: null,           // { dominant, share, shares }
  ear: null, blinks: 0, closure: null,
  arousal: null, arousalState: 'idle', baselineLeft: 0,
  status: '',
};
window.__face = { state, engine: rppg, judge };

let stream = null;
let landmarker = null;
let frameId = 0, tickId = 0;
let lastTs = 0;               // the model wants times that only go up
let lastSampleT = 0;          // when skin colour was last read
let shown = { bpm: null, at: 0 };
let boxes = null;             // the skin patches of the present picture, for the drawing
let points = null;            // the face's points of the present picture
let exprSum = null, exprN = 0;
let fpsCount = 0, fpsAt = 0;
const useVideoFrames = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

// ---------------------------------------------------------------- words on the page
function say(text) {
  state.status = text;
  $('cam-status').textContent = text;
}

function cameraError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The camera was not allowed, so nothing is read. Allow it for this page in the address bar, then press Start again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The camera could not be opened: another program may be using it.';
  return 'The camera could not be opened' + (err && err.message ? ': ' + err.message : '.');
}

// ---------------------------------------------------------------- the camera
async function start() {
  if (state.running) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    say('This browser gives the page no camera. A camera is only offered on a secure address (https) in a current browser.');
    return;
  }
  $('start').disabled = true;
  say('Asking for the camera…');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
  } catch (err) {
    $('start').disabled = false;
    say(cameraError(err));
    return;
  }
  video.srcObject = stream;
  for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => { if (state.running) stop('The camera stopped.'); });
  await video.play().catch(() => {});

  resetReadings();
  state.running = true;
  $('stop').disabled = false;
  $('hint').hidden = true;
  fpsAt = performance.now(); fpsCount = 0;
  schedule();
  tickId = setInterval(tick, TICK_MS);

  if (!landmarker && state.model !== 'failed') {
    state.model = 'loading';
    say('The camera is on. Loading the face model (about 13 MB, the first time)…');
    try {
      const made = await createFaceLandmarker({ numFaces: 1, prefer: PREFER });
      landmarker = made.landmarker;
      state.model = made.delegate;
    } catch (err) {
      state.model = 'failed';
    }
    if (!state.running) return;         // stopped while the model was loading
    rppg.reset(); judge.reset(); lastSampleT = 0;      // start the window from the first picture the model reads
  }
  say(runningWords());
}

function runningWords() {
  if (state.model === 'failed') return 'Reading. The face model could not be loaded, so the pulse is read from the middle of the picture: keep your forehead there. Expression and eyes need the model.';
  return 'Reading' + (state.model === 'CPU' ? ' (the face model is running on the processor, which is slower).' : '.');
}

function stop(why) {
  state.running = false;
  if (frameId) {
    if (useVideoFrames) video.cancelVideoFrameCallback(frameId); else cancelAnimationFrame(frameId);
    frameId = 0;
  }
  if (tickId) { clearInterval(tickId); tickId = 0; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  video.srcObject = null;
  $('start').disabled = false;
  $('stop').disabled = true;
  $('hint').hidden = false;
  resetReadings();
  render();
  drawOverlay();
  drawWave(null);
  say(typeof why === 'string' ? why + ' Nothing is being read.' : 'The camera is off. Nothing is being read.');
}

function resetReadings() {
  rppg.reset(); eyes.reset(); arousal.reset(); judge.reset();
  lastSampleT = 0; shown = { bpm: null, at: 0 };
  boxes = null; points = null; exprSum = null; exprN = 0;
  Object.assign(state, {
    face: false, frames: 0, samples: 0, fps: 0, pulse: 'idle', bpm: null, quality: 0, progress: 0, heldFor: 0,
    rmssd: null, sdnn: null, expression: null, ear: null, blinks: 0, closure: null, arousal: null, arousalState: 'idle', baselineLeft: 0,
  });
}

// ---------------------------------------------------------------- one picture
function schedule() {
  if (!state.running) return;
  frameId = useVideoFrames ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
}

// Mean colour of a patch of the small copy. `rect` is in fractions of the picture.
function meanColour(rect) {
  const sw = sampler.width, sh = sampler.height;
  const x0 = Math.max(0, Math.floor(rect.x * sw));
  const y0 = Math.max(0, Math.floor(rect.y * sh));
  const w = Math.min(sw - x0, Math.ceil(rect.w * sw));
  const h = Math.min(sh - y0, Math.ceil(rect.h * sh));
  if (w <= 0 || h <= 0) return null;
  const data = sctx.getImageData(x0, y0, w, h).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const R = data[i], G = data[i + 1], B = data[i + 2];
    if (R + G + B < 60 || Math.min(R, G, B) > 245) continue;   // nearly black or blown out: not skin the camera can read
    r += R; g += G; b += B; n++;
  }
  if (n < 8) return null;
  return { r: r / n, g: g / n, b: b / n };
}

const MIDDLE = { x: 0.36, y: 0.16, w: 0.28, h: 0.20 };   // where a forehead usually is, when there is no model to find it

function pushColour(t, parts) {
  const have = parts.filter((p) => p.c);
  if (!have.length) return;
  let r = 0, g = 0, b = 0, wsum = 0;
  for (const p of have) { r += p.c.r * p.w; g += p.c.g * p.w; b += p.c.b * p.w; wsum += p.w; }
  if (lastSampleT && t - lastSampleT > GAP_S) rppg.reset();   // a hole in the trace (the face left, the tab was hidden)
  rppg.push(t, r / wsum, g / wsum, b / wsum);
  lastSampleT = t;
  state.samples++;
}

function frame() {
  if (!state.running) return;
  schedule();
  if (video.readyState < 2 || !video.videoWidth) return;

  const sw = 256, sh = Math.max(1, Math.round(video.videoHeight * (256 / video.videoWidth)));
  if (sampler.width !== sw || sampler.height !== sh) { sampler.width = sw; sampler.height = sh; }
  sctx.drawImage(video, 0, 0, sw, sh);

  const nowMs = performance.now();
  const t = nowMs / 1000;
  state.frames++; fpsCount++;
  if (nowMs - fpsAt >= 1000) { state.fps = Math.round((fpsCount * 1000) / (nowMs - fpsAt)); fpsCount = 0; fpsAt = nowMs; }

  let face = false;
  boxes = null; points = null;

  if (landmarker) {
    let ts = nowMs;
    if (ts <= lastTs) ts = lastTs + 1;
    lastTs = ts;
    let result = null;
    try { result = landmarker.detectForVideo(video, ts); } catch (_) { result = null; }
    const all = result && result.faceLandmarks;
    if (all && all.length) {
      face = true;
      let best = 0, area = 0;
      for (let i = 0; i < all.length; i++) {
        const b = faceBounds(all[i]);
        if (b.w * b.h > area) { area = b.w * b.h; best = i; }
      }
      const lm = all[best];
      points = lm;
      boxes = [landmarkBox(lm, FOREHEAD, 0.15), landmarkBox(lm, LEFT_CHEEK, 0.18), landmarkBox(lm, RIGHT_CHEEK, 0.18)];
      pushColour(t, [
        { c: meanColour(boxes[0]), w: 0.5 },
        { c: meanColour(boxes[1]), w: 0.25 },
        { c: meanColour(boxes[2]), w: 0.25 },
      ]);

      const e = eyes.update(averageEAR(lm), t);
      state.ear = e.ear; state.blinks = e.blinks; state.closure = e.score;

      const cats = result.faceBlendshapes && result.faceBlendshapes[best] && result.faceBlendshapes[best].categories;
      const x = cats ? readExpression(cats) : null;
      if (x) {
        if (!exprSum) { exprSum = {}; for (const k of EXPRESSIONS) exprSum[k] = 0; }
        for (const k of EXPRESSIONS) exprSum[k] += x.shares[k];
        exprN++;
      }
    } else if (state.face) {
      eyes.clearTransient();
    }
  } else if (state.model === 'failed') {
    boxes = [MIDDLE];
    pushColour(t, [{ c: meanColour(MIDDLE), w: 1 }]);
  }
  state.face = face;
  drawOverlay();
}

// ---------------------------------------------------------------- the numbers, three times a second
function tick() {
  if (!state.running) return;
  const now = performance.now();
  const t = now / 1000;
  const reading = !!landmarker || state.model === 'failed';
  const stale = !lastSampleT || t - lastSampleT > STALE_S;

  state.progress = Math.round(rppg.progress() * 100);
  let res = null;
  if (reading && !stale) res = rppg.compute();

  const levelShown = !['idle', 'baseline', 'held'].includes(state.arousalState);
  if (!reading) {
    state.pulse = 'idle';
  } else if (stale) {
    state.pulse = (lastSampleT || state.frames > 30) ? 'none' : 'collecting';
    state.quality = 0; state.progress = 0; state.bpm = null; state.rmssd = null; state.sdnn = null; state.heldFor = 0;
    judge.reset();
    if (levelShown) state.arousalState = 'held';
  } else if (!res) {
    state.pulse = 'collecting';
    state.quality = 0; state.bpm = null; state.rmssd = null; state.sdnn = null; state.heldFor = 0;
    judge.reset();
    if (levelShown) state.arousalState = 'held';
  } else {
    // The engine's quality says how far one rhythm stands out now. Only the judge says steady: the same rhythm,
    // clean, for eight seconds running. Under 25 % no number is shown; between, the number is a reading being made.
    const held = judge.update(t, res.rawBpm, res.quality);
    const steady = held.steady && res.bpm != null;
    state.quality = res.quality;
    state.heldFor = held.heldFor;
    state.pulse = steady ? 'steady' : res.quality > 25 ? 'reading' : 'low';
    state.bpm = state.pulse === 'low' ? null : res.bpm;
    // beat-to-beat variation, and the arousal index that rests on it, only from a pulse that is steady
    state.rmssd = steady && res.hrv ? Math.round(res.hrv.rmssd) : null;
    state.sdnn = steady && res.hrv ? Math.round(res.hrv.sdnn) : null;
    const a = arousal.update(t, res.bpm, state.rmssd, steady ? res.quality : 0);
    state.arousal = a.calibrating ? null : a.index;
    state.arousalState = a.calibrating ? 'baseline' : (a.held ? 'held' : a.level);
    state.baselineLeft = a.calibrating ? Math.max(0, Math.ceil(BASELINE_S - a.elapsed)) : 0;
  }
  if (state.bpm != null) shown = { bpm: state.bpm, at: now };

  if (exprN) {
    const shares = {};
    let dominant = EXPRESSIONS[0];
    for (const k of EXPRESSIONS) { shares[k] = exprSum[k] / exprN; if (shares[k] > shares[dominant]) dominant = k; }
    state.expression = { dominant, share: shares[dominant], shares };
    for (const k of EXPRESSIONS) exprSum[k] = 0;
    exprN = 0;
  } else if (!state.face) {
    state.expression = null; state.ear = null; state.closure = null;
  }

  render();
  drawWave(res && res.waveform ? res.waveform : null, res ? res.fs : 30);
}

const PULSE_WORDS = { idle: 'not reading', collecting: 'collecting', reading: 'reading, not yet steady', steady: 'steady', low: 'low signal', none: 'no signal' };

function setBar(fillId, barId, numId, value) {
  const v = value == null ? null : Math.max(0, Math.min(100, Math.round(value)));
  $(fillId).style.width = (v == null ? 0 : v) + '%';
  $(barId).setAttribute('aria-valuenow', v == null ? 0 : v);
  $(numId).textContent = v == null ? '–' : v + ' %';
}

function render() {
  const now = performance.now();
  const bpm = $('bpm');
  const live = state.bpm != null;
  const held = !live && shown.bpm != null && state.running && now - shown.at < HOLD_MS;
  bpm.textContent = live ? state.bpm : held ? shown.bpm : '–';
  bpm.classList.toggle('held', held);
  bpm.classList.toggle('tentative', live && state.pulse !== 'steady');   // grey until the rhythm has held

  const ps = $('pulse-state');
  ps.dataset.state = state.pulse;
  const building = state.pulse === 'reading' && state.heldFor >= 1;
  ps.textContent = building ? 'holding: ' + Math.floor(state.heldFor) + ' of ' + judge.holdSec + ' s' : PULSE_WORDS[state.pulse];

  const on = state.running && state.pulse !== 'idle';
  setBar('quality-fill', 'quality-bar', 'quality-n', on && state.pulse !== 'collecting' ? state.quality : null);
  setBar('buffer-fill', 'buffer-bar', 'buffer-n', on ? state.progress : null);
  $('rmssd').textContent = state.rmssd == null ? '–' : state.rmssd;
  $('sdnn').textContent = state.sdnn == null ? '–' : state.sdnn;
  $('hrv-note').hidden = state.rmssd != null;

  const x = state.expression;
  $('expr-now').textContent = x ? x.dominant + ' · ' + Math.round(x.share * 100) + ' %'
    : state.running ? (state.model === 'failed' ? 'needs the face model' : state.model === 'loading' ? 'loading the face model' : 'no face in the picture') : '–';
  for (const li of $('expr-bars').children) {
    const fill = li.querySelector('i'), num = li.querySelector('[data-n]');
    const k = fill.dataset.e;
    const v = x ? Math.round(x.shares[k] * 100) : null;
    fill.style.width = (v == null ? 0 : v) + '%';
    num.textContent = v == null ? '–' : v + ' %';
    li.classList.toggle('lead', !!x && x.dominant === k);
  }

  $('ear').textContent = state.ear == null ? '–' : state.ear.toFixed(2);
  $('blinks').textContent = state.blinks;
  $('closure').textContent = state.closure == null ? '–' : state.closure;

  const as = $('arousal-state');
  $('arousal').textContent = state.arousal == null ? '–' : state.arousal;
  if (!state.running || state.arousalState === 'idle') { as.dataset.state = 'idle'; as.textContent = state.running ? 'waiting for a pulse' : 'not reading'; }
  else if (state.arousalState === 'baseline') { as.dataset.state = 'baseline'; as.textContent = state.baselineLeft > 0 ? 'learning your baseline: ' + state.baselineLeft + ' s' : 'learning your baseline: needs a steady pulse'; }
  else if (state.arousalState === 'held') { as.dataset.state = 'low'; as.textContent = 'held: the pulse is not clean'; }
  else { as.dataset.state = 'steady'; as.textContent = state.arousalState; }
}

// ---------------------------------------------------------------- drawing
const ink = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function sizeCanvas(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return dpr;
}

// where the picture sits inside the stage (it is fitted whole, so a tall picture leaves bars at the sides)
function pictureRect(W, H) {
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
  const s = Math.min(W / vw, H / vh);
  return { x: (W - vw * s) / 2, y: (H - vh * s) / 2, w: vw * s, h: vh * s };
}

function drawOverlay() {
  const dpr = sizeCanvas(overlay);
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!state.running) return;
  const p = pictureRect(overlay.width, overlay.height);
  if (points && $('show-points').checked) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    const r = 0.9 * dpr;
    for (const q of points) ctx.fillRect(p.x + q.x * p.w - r / 2, p.y + q.y * p.h - r / 2, r, r);
  }
  if (boxes && $('show-skin').checked) {
    const clean = state.pulse === 'steady';
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = clean ? 'rgba(74, 222, 128, 0.95)' : 'rgba(255, 255, 255, 0.85)';
    ctx.setLineDash(clean ? [] : [6 * dpr, 4 * dpr]);    // a whole line once the pulse is steady, a broken one until then
    for (const b of boxes) ctx.strokeRect(p.x + b.x * p.w, p.y + b.y * p.h, b.w * p.w, b.h * p.h);
    ctx.setLineDash([]);
  }
}

// The pulse wave against seconds: the newest sample at the right edge. No unit up the side, because the wave has
// none; the height is scaled to the wave itself.
function drawWave(wave, fs = 30) {
  const canvas = $('wave');
  const dpr = sizeCanvas(canvas);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const pad = { l: 8 * dpr, r: 8 * dpr, t: 8 * dpr, b: 20 * dpr };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b, mid = pad.t + plotH / 2;
  const muted = ink('--muted') || '#6b7280', line = ink('--line') || '#e5e7eb', accent = ink('--accent') || '#1f4e79';

  ctx.font = (11 * dpr) + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textBaseline = 'top';
  ctx.strokeStyle = line; ctx.lineWidth = dpr; ctx.fillStyle = muted;
  ctx.beginPath(); ctx.moveTo(pad.l, mid); ctx.lineTo(W - pad.r, mid); ctx.stroke();
  for (let s = 0; s <= WINDOW_S; s += 2) {                 // a tick every two seconds, counted back from now
    const x = W - pad.r - (s / WINDOW_S) * plotW;
    ctx.beginPath(); ctx.moveTo(x, pad.t + plotH); ctx.lineTo(x, pad.t + plotH + 4 * dpr); ctx.stroke();
    if (plotW / dpr < 420 && s % 4) continue;               // a narrow chart names every other tick
    const label = s === 0 ? 'now' : '−' + s + ' s';
    ctx.textAlign = s === 0 ? 'right' : s === WINDOW_S ? 'left' : 'center';
    ctx.fillText(label, x, pad.t + plotH + 6 * dpr);
  }
  if (!wave || wave.length < 8) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(state.running ? 'no wave yet' : 'the camera is off', pad.l + plotW / 2, mid - 14 * dpr);
    return;
  }
  const mags = Array.from(wave, Math.abs).sort((a, b) => a - b);
  const top = mags[Math.floor(mags.length * 0.98)] || mags[mags.length - 1] || 1;
  const pxPerSample = plotW / (WINDOW_S * fs);
  const x0 = W - pad.r - (wave.length - 1) * pxPerSample;
  ctx.strokeStyle = accent; ctx.lineWidth = 2 * dpr; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < wave.length; i++) {
    const v = Math.max(-1.15, Math.min(1.15, wave[i] / top));
    const x = x0 + i * pxPerSample, y = mid - v * (plotH / 2) * 0.82;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

// ---------------------------------------------------------------- wiring
$('start').addEventListener('click', start);
$('stop').addEventListener('click', () => stop());
$('show-skin').addEventListener('change', drawOverlay);
$('show-points').addEventListener('change', drawOverlay);
video.addEventListener('loadedmetadata', () => {
  if (video.videoWidth && video.videoHeight) stage.style.aspectRatio = video.videoWidth + ' / ' + video.videoHeight;
});
window.addEventListener('resize', () => { drawOverlay(); if (!state.running) drawWave(null); });
window.addEventListener('pagehide', () => { if (state.running) stop(); });
render();
drawWave(null);
