// Muse Harmony's sound, in Web Audio: synthesizer.py rebuilt as a node graph.
//
// Six voices (one per band, then the drone), each a sine with a little second and third harmonic, less bright the
// higher the voice, the same mix the program adds sample by sample. Pitch glides toward the note in pitch space
// (the oscillators' detune, in cents), loudness eases in and out, each voice sits at its own place left to right,
// a 0.31-second echo crosses from one side to the other, and the whole is rounded off by the same tanh the program
// uses. createHarmony puts the mapper of harmony.js in front of it: feed it band powers and it plays. A heart rate
// (a Garmin watch or a strap, heart.js) makes the drone swell with every beat and loosens the voices.

import { createMapper, makeKey, DEFAULTS, DEFAULT_VOLUMES, MAX_DETUNE_CENTS } from "./harmony.js?v=1";

const H2 = [0.16, 0.28, 0.23, 0.1, 0.06, 0.08];
const H3 = [0.05, 0.08, 0.1, 0.035, 0.02, 0.02];
const PANS = [0, -0.55, 0.35, -0.3, 0.65, 0];
const ECHO_S = 0.31;
const ECHO_FEEDBACK = 0.3;
const ECHO_WET = 0.22;

function tanhCurve(drive) {
  const n = 2049;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;          // the shaper's input runs -1..1; the stage before it halves the signal
    curve[i] = Math.tanh(2 * drive * x);
  }
  return curve;
}

/** The node graph. `level` scales the result so it sits beside the other music on the page. */
export function createHarmonySynth({ ctx, destination = null, level = 2.2 } = {}) {
  const out = ctx.createGain();
  out.gain.value = 0;
  out.connect(destination || ctx.destination);
  const shaper = ctx.createWaveShaper();
  shaper.curve = tanhCurve(0.65);
  shaper.oversample = "2x";
  shaper.connect(out);
  const half = ctx.createGain();
  half.gain.value = 0.5;
  half.connect(shaper);

  const bus = ctx.createGain();                    // the dry stereo mix of the six voices
  bus.channelCount = 2;
  bus.channelCountMode = "explicit";
  bus.connect(half);
  // the echo: each side's delay feeds the other side's (the program writes old[:, ::-1] back into its ring)
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  bus.connect(split);
  const delays = [ctx.createDelay(1), ctx.createDelay(1)];
  const backs = delays.map((d, side) => {
    d.delayTime.value = ECHO_S;
    split.connect(d, side);
    const back = ctx.createGain();
    back.gain.value = ECHO_FEEDBACK;
    d.connect(back);
    const wet = ctx.createGain();
    wet.gain.value = ECHO_WET;
    d.connect(wet);
    wet.connect(merge, 0, side);
    return back;
  });
  backs[0].connect(delays[1]);
  backs[1].connect(delays[0]);
  merge.connect(half);

  const voices = [];
  for (let i = 0; i < 6; i += 1) {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    pan.pan.value = PANS[i];
    let beatNode = null;
    if (i === 5) {                                 // the drone: a heartbeat rides on it when there is a heart to follow
      beatNode = ctx.createGain();
      beatNode.gain.value = 1;
      gain.connect(beatNode);
      beatNode.connect(pan);
    } else {
      gain.connect(pan);
    }
    pan.connect(bus);
    const wave = ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0]), new Float32Array([0, 1, H2[i], H3[i]]), { disableNormalization: true });
    voices.push({ gain, pan, wave, osc: null, ref: null, beat: beatNode });
  }

  let running = false;
  const state = { running: false, pitches: [0, 0, 0, 0, 0, 0], beats: 0 };

  function start() {
    if (running) return;
    running = true;
    state.running = true;
    const now = ctx.currentTime;
    for (const v of voices) {
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(v.wave);
      osc.frequency.value = 440;
      osc.connect(v.gain);
      osc.start(now);
      v.osc = osc;
      v.ref = null;
    }
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(level, now + 0.6);
  }

  function stop(fadeS = 0.5) {
    if (!running) return;
    running = false;
    state.running = false;
    const now = ctx.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + fadeS);
    for (const v of voices) {
      const osc = v.osc;
      v.osc = null;
      if (osc) { try { osc.stop(now + fadeS + 0.05); } catch { /* already stopped */ } }
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setTargetAtTime(0, now, 0.08);
      if (v.beat) { v.beat.gain.cancelScheduledValues(now); v.beat.gain.setValueAtTime(1, now); }
    }
  }

  /**
   * One heartbeat on the drone at `at` (the context's clock): a swell and, when the beats leave room for it, a
   * softer second one, the two sounds of a heart. `period` is the time to the next beat, so a fast heart's swells
   * never run into each other.
   */
  function beat(at, depth = 0.9, period = 0.8) {
    const v = voices[5];
    if (!running || !v.beat) return;
    const g = v.beat.gain;
    const span = Math.min(0.5, 0.85 * period);
    g.setValueAtTime(1, at);
    g.linearRampToValueAtTime(1 + depth, at + 0.05);
    g.linearRampToValueAtTime(1, at + span * 0.45);
    if (period > 0.45) {
      g.linearRampToValueAtTime(1 + depth * 0.5, at + span * 0.6);
      g.linearRampToValueAtTime(1, at + span);
    }
    state.beats += 1;
  }

  /**
   * Where each voice should be: `pitches` are MIDI numbers with cents as fractions (six: five bands and the drone),
   * `gains` the six loudnesses. Glide and fade are time constants in seconds, as in the program.
   */
  function set({ pitches, gains, glide = DEFAULTS.glide, fade = 0.08 }) {
    if (!running) return;
    const now = ctx.currentTime;
    voices.forEach((v, i) => {
      if (!v.osc || !Number.isFinite(pitches[i])) return;
      if (v.ref === null) {
        // the oscillator sits on the first note it is given; later notes are reached through detune, so a glide
        // moves evenly in pitch, as the program's does
        v.ref = Math.round(pitches[i]);
        v.osc.frequency.setValueAtTime(440 * 2 ** ((v.ref - 69) / 12), now);
        v.osc.detune.setValueAtTime((pitches[i] - v.ref) * 100, now);
      } else {
        v.osc.detune.setTargetAtTime((pitches[i] - v.ref) * 100, now, Math.max(0.005, glide / 3));
      }
      v.gain.gain.setTargetAtTime(Math.max(0, gains[i] || 0), now, fade);
      state.pitches[i] = pitches[i];
    });
  }

  return { start, stop, set, beat, output: out, state, get level() { return level; } };
}

/**
 * Muse Harmony whole: the mapper and the synth. `feed(logp, now)` with the five bands' log10 power, a few times a
 * second; `on` says which band voices sound (all, unless an arrangement brings them in one by one) and `gain`
 * scales the whole (a fade at the end of a piece).
 */
export function createHarmony({ ctx, destination = null, key = makeKey(10, "Major pentatonic"), level, mapper: options = {}, volumes = DEFAULT_VOLUMES, master = DEFAULTS.master, drone = DEFAULTS.drone, glide = DEFAULTS.glide } = {}) {
  const synth = createHarmonySynth({ ctx, destination, level });
  const mapper = createMapper({ key, ...options });
  const mix = { volumes: volumes.slice(), master, drone, glide };
  const base = { hold: mapper.settings.hold, glide };
  let heart = null;          // harmonyFromHeart(...) of the heart the music follows, or null
  let nextBeat = null;

  /** Follow a heart (heart.js harmonyFromHeart) or, with null, let it go: hold and glide go back to their own. */
  function setHeart(h) {
    heart = h;
    mapper.settings.hold = h ? h.hold : base.hold;
    mix.glide = h ? h.glide : base.glide;
    if (!h) nextBeat = null;
  }

  function feed(logp, now, { on = null, gain = 1, fade = 0.08 } = {}) {
    const st = mapper.step(logp, now);
    const limit = Math.min(Math.max(mapper.settings.detune, 0), MAX_DETUNE_CENTS);
    const pitches = st.targets.map((n, i) => n + Math.min(limit, Math.max(-limit, st.errors[i])) / 100);
    pitches.push(st.drone);
    const gains = mix.volumes.map((v, i) => v * mix.master * gain * (st.active[i] ? 1 : 0) * (!on || on[i] ? 1 : 0));
    gains.push(mix.drone * mix.master * gain);
    synth.set({ pitches, gains, glide: mix.glide, fade });
    if (heart && synth.state.running) {            // the beats, scheduled a little ahead of the context's clock
      const t = ctx.currentTime;
      if (nextBeat === null || nextBeat < t) nextBeat = t + 0.05;
      while (nextBeat < t + 0.6) {
        synth.beat(nextBeat, heart.depth, heart.beatS);
        nextBeat += heart.beatS;
      }
    }
    return st;
  }

  return {
    feed, mapper, synth, mix,
    calibrate: (center, spread) => mapper.calibrate(center, spread),
    setHeart,
    get heart() { return heart; },
    start: () => synth.start(),
    stop: (fadeS) => synth.stop(fadeS),
    get state() { return mapper.state; },
    get output() { return synth.output; },
  };
}
