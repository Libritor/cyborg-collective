// Which flickering dinosaur is the person looking at? Steady-state visual
// evoked potentials (SSVEP): a picture that flickers at f Hz drives the visual
// cortex at f (and 2f). An electrode over the back of the head (Oz, on the
// Muse 2's extra electrode, AUX) shows extra power at the frequency of the
// picture the person looks at.
//
// Plain module, no browser calls: node tests it against made-up EEG whose
// answer is known (dino/test_dino.mjs).
//
// Method, for one window of 4 s:
//   1. each channel: remove the mean and the slope, Hann window
//   2. power at f and at 2f, from the window's Fourier sum at exactly that
//      frequency, against the mean power at 8 neighbouring frequencies
//      (1.25 to 2 Hz away): a signal-to-noise ratio, summed over harmonics
//   3. channels are combined with weights (AUX counts most)
//   4. each target's log score becomes a z score against the same target's
//      scores in windows where the person looked at something else
//      (from the calibration): a flicker that is simply strong everywhere,
//      or a frequency near the alpha rhythm, does not win by itself
//   5. a window "decides" for the best target only if its z is above
//      DECIDE_Z and clear of the second by DECIDE_MARGIN

export const FS = 256
export const WINDOW_S = 4 // longer windows read weaker responses: see the README's table
export const STEP_S = 0.25
export const HARMONICS = [1, 2]
export const NEIGHBOURS = [-2, -1.75, -1.5, -1.25, 1.25, 1.5, 1.75, 2]
export const DECIDE_Z = 2.0
export const DECIDE_MARGIN = 0.75
// A choice is reported only if at least this share of the windows decided.
// Pure noise decides in about one window in eight (see the test).
export const MIN_DECIDED_SHARE = 0.25
// A dinosaur goes into the creature with at least this share of the decisions.
export const MIN_PICK_SHARE = 0.15
export const MAX_PICKS = 3

/** Flicker frequencies that a screen of `refreshHz` can show exactly
 *  (a whole number of frames per cycle), near 6.7, 8.6, 12 and 15 Hz. Their
 *  second harmonics do not land on another target, and 10 Hz (alpha) is left out. */
export function chooseFrequencies(refreshHz, wanted = [6.67, 8.57, 12, 15]) {
  const used = new Set()
  return wanted.map((w) => {
    let best = null
    for (let n = 3; n <= 40; n++) {
      if (used.has(n)) continue
      const f = refreshHz / n
      if (best == null || Math.abs(f - w) < Math.abs(best.f - w)) best = { n, f }
    }
    used.add(best.n)
    return { frames: best.n, hz: best.f }
  })
}

/** Power of `x` (already windowed) at frequency `f`. */
function powerAt(x, f, fs) {
  let re = 0
  let im = 0
  const w = (2 * Math.PI * f) / fs
  // Rotation by recurrence: one sin and one cos per window, not per sample.
  const cw = Math.cos(w)
  const sw = Math.sin(w)
  let c = 1
  let s = 0
  for (let i = 0; i < x.length; i++) {
    re += x[i] * c
    im -= x[i] * s
    const c2 = c * cw - s * sw
    s = s * cw + c * sw
    c = c2
  }
  return re * re + im * im
}

const hannCache = new Map()
function hann(n) {
  let h = hannCache.get(n)
  if (!h) {
    h = new Float64Array(n)
    for (let i = 0; i < n; i++) h[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
    hannCache.set(n, h)
  }
  return h
}

/** Mean and slope removed, Hann window applied. */
export function prepare(samples) {
  const n = samples.length
  let sx = 0
  let sy = 0
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    sx += i
    sy += samples[i]
    sxx += i * i
    sxy += i * samples[i]
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1)
  const icpt = (sy - slope * sx) / n
  const h = hann(n)
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) out[i] = (samples[i] - icpt - slope * i) * h[i]
  return out
}

/** Signal-to-noise of one prepared channel at target frequency `f`, summed over harmonics. */
export function snr(x, f, fs = FS) {
  let total = 0
  for (const h of HARMONICS) {
    const fh = f * h
    if (fh + 2.5 > fs / 2) continue
    const p = powerAt(x, fh, fs)
    let noise = 0
    for (const d of NEIGHBOURS) noise += powerAt(x, fh + d, fs)
    noise /= NEIGHBOURS.length
    total += p / (noise || 1e-12)
  }
  return total
}

/**
 * Raw log scores of one window, one per target.
 * `channels`: { name: Float32Array of WINDOW_S * FS samples }.
 * `weights`: { name: weight } (channels not listed are not used).
 */
export function windowScores(channels, targets, weights) {
  const prepared = []
  for (const [name, w] of Object.entries(weights)) {
    if (w > 0 && channels[name]) prepared.push([prepare(channels[name]), w])
  }
  return targets.map((f) => {
    let s = 0
    let wsum = 0
    for (const [x, w] of prepared) {
      s += w * snr(x, f)
      wsum += w
    }
    return Math.log(s / (wsum || 1) + 1e-6)
  })
}

/**
 * The person's own baseline, from calibration windows: for each target, the
 * mean and spread of its score in windows where the person looked at
 * something else (`cue` = index of the dinosaur looked at, or -1 for rest).
 */
export function fitBaseline(windows) {
  const k = windows[0].scores.length
  const base = []
  for (let t = 0; t < k; t++) {
    const v = windows.filter((w) => w.cue !== t).map((w) => w.scores[t])
    const mean = v.reduce((a, b) => a + b, 0) / v.length
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, v.length - 1))
    base.push({ mean, sd: Math.max(sd, 0.05) })
  }
  return base
}

export function zScores(scores, base) {
  return scores.map((s, t) => (s - base[t].mean) / base[t].sd)
}

/** The target this window decides for, or -1. */
export function decide(z, minZ = DECIDE_Z, margin = DECIDE_MARGIN) {
  let best = -1
  let second = -Infinity
  for (let t = 0; t < z.length; t++) {
    if (best < 0 || z[t] > z[best]) {
      if (best >= 0) second = Math.max(second, z[best])
      best = t
    } else second = Math.max(second, z[t])
  }
  return z[best] >= minZ && z[best] - second >= margin ? best : -1
}

/**
 * How well the calibration's own cues are read back, per window: of the
 * windows during a cue, how many decided, and how many of those were right.
 * The baseline is fitted on the windows where each target was not looked at,
 * so the right answer is never used to fit the target it scores.
 */
export function calibrationReport(windows, base, nTargets) {
  const per = Array.from({ length: nTargets }, () => ({ windows: 0, decided: 0, right: 0 }))
  for (const w of windows) {
    if (w.cue < 0) continue
    const d = decide(zScores(w.scores, base))
    const p = per[w.cue]
    p.windows++
    if (d >= 0) {
      p.decided++
      if (d === w.cue) p.right++
    }
  }
  const sum = (key) => per.reduce((a, p) => a + p[key], 0)
  const decided = sum('decided')
  const right = sum('right')
  const total = sum('windows')
  const accuracy = decided ? right / decided : 0
  // Right out of all cue windows: what a person would see.
  const hit = total ? right / total : 0
  const chance = 1 / nTargets
  let verdict
  if (hit >= 0.5 && accuracy >= 0.8) verdict = 'strong'
  else if (hit >= 0.25 && accuracy >= 0.5) verdict = 'usable'
  else verdict = 'weak'
  return { per, decided, right, total, accuracy, hit, chance, verdict }
}

/**
 * The choice: counts of the windows that decided for each target, while the
 * person looked at whatever they liked. Gives the shares and the picks, or
 * `clear: false` when too few windows decided to say anything.
 *
 * The shares are of the windows read, so a rate that is read less often (12 Hz
 * sits near the alpha rhythm) gets a little less than its time. Dividing by
 * each rate's calibration read rate was tried on made-up EEG and made the mix
 * worse (two cues per dinosaur are too few to measure that rate well).
 */
export function summariseChoice(decisions, nTargets) {
  const counts = new Array(nTargets).fill(0)
  let decided = 0
  for (const d of decisions) {
    if (d >= 0) {
      counts[d]++
      decided++
    }
  }
  const share = counts.map((c) => (decided ? c / decided : 0))
  const decidedShare = decisions.length ? decided / decisions.length : 0
  const clear = decidedShare >= MIN_DECIDED_SHARE
  let picks = []
  if (clear) {
    picks = share
      .map((s, t) => ({ t, s }))
      .filter((p) => p.s >= MIN_PICK_SHARE)
      .sort((a, b) => b.s - a.s)
      .slice(0, MAX_PICKS)
    const tot = picks.reduce((a, p) => a + p.s, 0)
    picks = picks.map((p) => ({ target: p.t, weight: p.s / tot }))
  }
  return { counts, decided, windows: decisions.length, decidedShare, share, clear, picks }
}
