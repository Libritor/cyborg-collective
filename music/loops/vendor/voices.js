'use strict';
// Pure voice registry and validation for Lead (pulse), Bass, and Pad.
// Shared by groove-engine.js, groove-sound.js, and desk validation.
const Voices = (() => {
  const ROLES = Object.freeze(['pulse', 'bass', 'pad']);
  const KNOB_KEYS = Object.freeze(['attack', 'release', 'brightness', 'detune']);
  const KNOB_RANGES = Object.freeze({
    attack: Object.freeze([0.001, 0.5]),
    release: Object.freeze([0.02, 2]),
    brightness: Object.freeze([200, 8000]),
    detune: Object.freeze([0, 25]),
  });

  const freezeVoice = spec => Object.freeze({
    ...spec,
    roles: Object.freeze([...spec.roles]),
    ...(spec.partials ? { partials: Object.freeze([...spec.partials]) } : {}),
    envelope: Object.freeze({ ...spec.envelope }),
    filter: Object.freeze({ ...spec.filter }),
    echo: Object.freeze({ ...spec.echo }),
  });

  const REGISTRY = Object.freeze({
    reed: freezeVoice({
      id: 'reed',
      label: 'Analog reed',
      roles: ['pulse'],
      partials: [0, 1, 0.32, 0.49, 0.12, 0.23, 0.08, 0.12, 0.05, 0.06],
      envelope: { attack: 0.007, release: 0.12, sustain: 0.52 },
      filter: { cutoff: 1500, Q: 0.86 },
      detune: 0,
      outputTrim: 1,
      echo: { type: 'partials', cutoff: 1850, Q: 0.7 },
    }),
    pluck: freezeVoice({
      id: 'pluck',
      label: 'Detuned pluck',
      roles: ['pulse'],
      oscillator: 'sawtooth',
      envelope: { attack: 0.005, release: 0.15, sustain: 0.38 },
      filter: { cutoff: 2400, Q: 2.2 },
      detune: 6,
      outputTrim: 1,
      echo: { type: 'pluck', cutoff: 4200, Q: 1.5 },
    }),
    bell: freezeVoice({
      id: 'bell',
      label: 'FM bell keys',
      roles: ['pulse'],
      oscillator: 'sine',
      envelope: { attack: 0.004, release: 0.28, sustain: 0.35 },
      filter: { cutoff: 3200, Q: 0.7 },
      detune: 0,
      outputTrim: 1,
      echo: { type: 'sine', cutoff: 1850, Q: 0.7 },
    }),
    organ: freezeVoice({
      id: 'organ',
      label: 'Psychedelic organ',
      roles: ['pulse'],
      partials: [0, 1, 0.72, 0.55, 0.35, 0.18, 0.25, 0.08, 0.15],
      envelope: { attack: 0.018, release: 0.18, sustain: 0.68 },
      filter: { cutoff: 1850, Q: 0.7 },
      detune: 5,
      outputTrim: 1,
      echo: { type: 'partials', cutoff: 1850, Q: 0.7 },
    }),
    authored: freezeVoice({
      id: 'authored',
      label: 'Authored bass',
      roles: ['bass'],
      partials: [0, 1, 0.45, 0.24, 0.12, 0.06],
      envelope: { attack: 0.01, release: 0.18, sustain: 0.55 },
      filter: { cutoff: 1150, Q: 1.1 },
      detune: 0,
      outputTrim: 1,
      echo: { type: 'partials', cutoff: 1150, Q: 1.1 },
    }),
    warm: freezeVoice({
      id: 'warm',
      label: 'Warm analog breath',
      roles: ['pad'],
      oscillator: 'sawtooth',
      envelope: { attack: 0.5, release: 0.86, sustain: 0.875 },
      filter: { cutoff: 1850, Q: 0.9 },
      detune: 8,
      outputTrim: 1,
      echo: { type: 'sawtooth', cutoff: 1850, Q: 0.9 },
    }),
    shimmer: freezeVoice({
      id: 'shimmer',
      label: 'Octave shimmer',
      roles: ['pad'],
      partials: [0, 1, 0.62, 0.34, 0.15, 0.15, 0.07, 0.06, 0.035],
      envelope: { attack: 0.5, release: 0.86, sustain: 0.875 },
      filter: { cutoff: 2200, Q: 0.65 },
      detune: 6,
      outputTrim: 1,
      echo: { type: 'partials', cutoff: 2200, Q: 0.65 },
    }),
    brass: freezeVoice({
      id: 'brass',
      label: 'Synth brass swell',
      roles: ['pad'],
      oscillator: 'sawtooth',
      envelope: { attack: 0.5, release: 0.86, sustain: 0.833 },
      filter: { cutoff: 2600, Q: 1.5 },
      detune: 7,
      outputTrim: 1,
      echo: { type: 'sawtooth', cutoff: 2600, Q: 1.5 },
    }),
    sine: freezeVoice({
      id: 'sine',
      label: 'Sine',
      roles: ['pulse', 'bass', 'pad'],
      oscillator: 'sine',
      envelope: { attack: 0.008, release: 0.18, sustain: 0.6 },
      filter: { cutoff: 2400, Q: 0.7 },
      detune: 0,
      outputTrim: 1,
      echo: { type: 'sine', cutoff: 2400, Q: 0.7 },
    }),
    triangle: freezeVoice({
      id: 'triangle',
      label: 'Triangle',
      roles: ['pulse', 'bass', 'pad'],
      oscillator: 'triangle',
      envelope: { attack: 0.008, release: 0.18, sustain: 0.6 },
      filter: { cutoff: 2200, Q: 0.7 },
      detune: 0,
      outputTrim: 1,
      echo: { type: 'triangle', cutoff: 2200, Q: 0.7 },
    }),
    saw: freezeVoice({
      id: 'saw',
      label: 'Saw',
      roles: ['pulse', 'bass', 'pad'],
      oscillator: 'sawtooth',
      envelope: { attack: 0.01, release: 0.2, sustain: 0.55 },
      filter: { cutoff: 1800, Q: 0.9 },
      detune: 4,
      outputTrim: 1,
      echo: { type: 'sawtooth', cutoff: 1800, Q: 0.9 },
    }),
    square: freezeVoice({
      id: 'square',
      label: 'Square',
      roles: ['pulse', 'bass', 'pad'],
      oscillator: 'square',
      envelope: { attack: 0.008, release: 0.18, sustain: 0.55 },
      filter: { cutoff: 1600, Q: 0.9 },
      detune: 4,
      outputTrim: 1,
      echo: { type: 'square', cutoff: 1600, Q: 0.9 },
    }),
  });

  const DEFAULT_VOICES = Object.freeze({
    pulse: Object.freeze({ base: 'reed' }),
    bass: Object.freeze({ base: 'authored' }),
    pad: Object.freeze({ base: 'warm' }),
  });

  // A plain wave is a voice offered in every role. The synth plays it from its
  // registry entry alone (oscillator, envelope, filter, detune, echo), so a new
  // plain voice needs no synth code: see VOICE-RECIPE.md.
  const isPlain = v => ROLES.every(r => v.roles.includes(r));
  const PLAIN_OSCILLATORS = Object.freeze(Object.fromEntries(
    Object.values(REGISTRY).filter(isPlain).map(v => [v.id, v.oscillator])));

  function forRole(role) {
    return Object.values(REGISTRY).filter(v => v.roles.includes(role));
  }

  function defaultsFor(role, base) {
    const desc = REGISTRY[base];
    if (!desc || !desc.roles.includes(role)) {
      throw new Error(`Invalid project field: voices.${role}.base`);
    }
    const isPadWave = role === 'pad' && ['sine', 'triangle', 'saw', 'square'].includes(base);
    return {
      attack: isPadWave ? 0.45 : desc.envelope.attack,
      release: isPadWave ? 0.86 : desc.envelope.release,
      brightness: desc.filter.cutoff,
      detune: desc.detune,
    };
  }

  function normalizeVoice(role, spec) {
    if (!ROLES.includes(role)) throw new Error(`Invalid project field: voices.${role}`);
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new Error(`Invalid project field: voices.${role}`);
    }
    const base = spec.base;
    if (typeof base !== 'string' || !Object.hasOwn(REGISTRY, base) || !REGISTRY[base].roles.includes(role)) {
      throw new Error(`Invalid project field: voices.${role}.base`);
    }
    for (const k of Object.keys(spec)) {
      if (k !== 'base' && !KNOB_KEYS.includes(k)) {
        throw new Error(`Invalid project field: voices.${role}.${k}`);
      }
    }
    const defs = defaultsFor(role, base);
    const out = { base };
    for (const k of KNOB_KEYS) {
      if (spec[k] === undefined) continue;
      const v = spec[k];
      const [lo, hi] = KNOB_RANGES[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
        throw new Error(`Invalid project field: voices.${role}.${k}`);
      }
      if (Math.abs(v - defs[k]) > 1e-9) out[k] = v;
    }
    return out;
  }

  function validateVoices(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Invalid project field: voices');
    }
    for (const k of Object.keys(raw)) {
      if (!ROLES.includes(k)) throw new Error(`Invalid project field: voices.${k}`);
    }
    return {
      pulse: normalizeVoice('pulse', raw.pulse),
      bass: normalizeVoice('bass', raw.bass),
      pad: normalizeVoice('pad', raw.pad),
    };
  }

  // Slider steps for the voice editor, in the stored units.
  const KNOB_STEPS = Object.freeze({ attack: 0.0001, release: 0.001, brightness: 10, detune: 0.25 });

  // Level match per role (C4): a plain wave lands within 1.5 LU of the role's
  // default voice on the same notes (tools/browser/voices.browser.cjs, measured
  // 12 December 2026 in Chromium). Authored voices keep trim 1: their levels
  // are each preset's authored balance, frozen by the reference renders.
  const TRIMS = Object.freeze({
    pulse: Object.freeze({ sine: 0.82, triangle: 1, saw: 1.46, square: 0.82 }),
    bass: Object.freeze({ sine: 0.92, triangle: 1.03, saw: 1.16, square: 0.81 }),
    pad: Object.freeze({ sine: 0.6, triangle: 0.73, saw: 1.2, square: 0.69 }),
  });
  function trimFor(role, base) {
    const t = TRIMS[role][base];
    return typeof t === 'number' ? t : REGISTRY[base].outputTrim;
  }

  // The synth's view of one note's voice. Each knob acts as a ratio or an
  // offset from its base's default, so a voice at its defaults plays the very
  // same audio graph as before knobs existed:
  //   brightRatio  multiplies the voice's filter frequencies
  //   detuneScale  multiplies the voice's own detune (null: no default detune,
  //                the synth adds a pair at ±detune instead)
  //   attackScale  multiplies the voice's own attack times
  //   releaseDelta lengthens (+) or shortens (−) each note's tail, in seconds
  function resolve(role, spec) {
    const raw = spec === undefined || spec === null ? DEFAULT_VOICES[role]
      : typeof spec === 'string' ? { base: spec } : spec;
    const v = normalizeVoice(role, raw);
    const d = defaultsFor(role, v.base);
    const k = {};
    for (const key of KNOB_KEYS) k[key] = v[key] === undefined ? d[key] : v[key];
    return {
      base: v.base,
      ...k,
      defaults: d,
      isDefault: Object.keys(v).length === 1,
      brightRatio: v.brightness === undefined ? 1 : k.brightness / d.brightness,
      detuneScale: d.detune > 0 ? (v.detune === undefined ? 1 : k.detune / d.detune) : null,
      attackScale: v.attack === undefined ? 1 : k.attack / d.attack,
      releaseDelta: v.release === undefined ? 0 : k.release - d.release,
      trim: trimFor(role, v.base),
      sustain: REGISTRY[v.base].envelope.sustain,
      Q: REGISTRY[v.base].filter.Q,
    };
  }

  // Knob sliders run 0–SLIDER_MAX in whole steps, so one arrow key is one
  // audible step; times and brightness move on a log scale. Only the default's
  // own position means the default, so it is never written to the file.
  const SLIDER_MAX = 100;
  const LOG_KNOBS = Object.freeze(['attack', 'release', 'brightness']);
  function toSlider(key, value) {
    const [lo, hi] = KNOB_RANGES[key];
    const x = LOG_KNOBS.includes(key) ? Math.log(value / lo) / Math.log(hi / lo) : (value - lo) / (hi - lo);
    return Math.max(0, Math.min(SLIDER_MAX, Math.round(x * SLIDER_MAX)));
  }
  function fromSlider(key, pos, def) {
    if (def !== undefined && pos === toSlider(key, def)) return def;
    const [lo, hi] = KNOB_RANGES[key], x = Math.max(0, Math.min(1, pos / SLIDER_MAX));
    const raw = LOG_KNOBS.includes(key) ? lo * (hi / lo) ** x : lo + (hi - lo) * x;
    const step = KNOB_STEPS[key];
    return Math.max(lo, Math.min(hi, +(Math.round(raw / step) * step).toFixed(6)));
  }

  function formatKnob(key, value) {
    if (key === 'attack' || key === 'release') {
      if (value >= 1) return `${+value.toFixed(2)} s`;
      return value < 0.01 ? `${+(value * 1000).toFixed(1)} ms` : `${Math.round(value * 1000)} ms`;
    }
    if (key === 'brightness') return value >= 1000 ? `${+(value / 1000).toFixed(1)} kHz` : `${Math.round(value)} Hz`;
    return `${+value.toFixed(2)} cents`;
  }

  function cloneVoices(voices) {
    const src = voices || DEFAULT_VOICES;
    return {
      pulse: { ...(src.pulse || DEFAULT_VOICES.pulse) },
      bass: { ...(src.bass || DEFAULT_VOICES.bass) },
      pad: { ...(src.pad || DEFAULT_VOICES.pad) },
    };
  }

  return {
    ROLES,
    KNOB_KEYS,
    KNOB_RANGES,
    KNOB_STEPS,
    REGISTRY,
    TRIMS,
    isPlain,
    PLAIN_OSCILLATORS,
    DEFAULT_VOICES,
    forRole,
    defaultsFor,
    normalizeVoice,
    validateVoices,
    cloneVoices,
    resolve,
    trimFor,
    formatKnob,
    SLIDER_MAX,
    toSlider,
    fromSlider,
  };
})();
if (typeof module !== 'undefined') module.exports = Voices;
