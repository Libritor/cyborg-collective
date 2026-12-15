'use strict';
const Groove = (() => {
  const TE = typeof TimingEngine !== 'undefined' ? TimingEngine : require('./timing-engine.js');
  // The shared form, metric grid and step timing, and the one pitch resolver.
  const MC = typeof MusicalContext !== 'undefined' ? MusicalContext : require('./musical-context.js');
  const P = typeof Pitch !== 'undefined' ? Pitch : require('./pitch.js');
  const V = typeof Voices !== 'undefined' ? Voices : require('./voices.js');
  // The three music nodes. step() runs them in a fixed order every sixteenth.
  const HN = typeof HarmonyNode !== 'undefined' ? HarmonyNode : require('./nodes/harmony.js');
  const GN = typeof GrooveNode !== 'undefined' ? GrooveNode : require('./nodes/groove.js');
  const MN = typeof MelodyNode !== 'undefined' ? MelodyNode : require('./nodes/melody.js');
  const lanes = ['pulse', 'bass', 'pad', 'kick', 'snare', 'hat'];
  // Bass, fifth, pad voices and hook tones of every chord: Harmony's table.
  const chords = HN.chords;

  const pulseVoices = Object.freeze({
    reed: 'Analog reed',
    pluck: 'Detuned pluck',
    bell: 'FM bell keys',
    organ: 'Psychedelic organ',
  });

  const padStyles = Object.freeze({
    warm: 'Warm analog breath',
    shimmer: 'Octave shimmer',
    brass: 'Synth brass swell',
  });

  const patchSources = {
    wave: 'Slow wave',
    manual: 'Hand dial',
    sampleHold: 'Sample & hold',
    markov: 'Markov surprise',
    eeg: 'EEG Engagement Ratio',
    heart: 'Heart lift',
    beat: 'Beat pulse',
    chord: 'Chord change',
    eeg2: 'EEG Engagement Ratio B',
    heart2: 'Heart lift B',
    arousal: 'EEG Arousal Ratio',
  };
  const optionalTypes = ['wave', 'manual', 'sampleHold'];
  const MAX_OPTIONAL = 8;
  const copies = optionalTypes.flatMap(type =>
    Array.from({length: MAX_OPTIONAL - 1}, (_, i) => type + (i + 2)));
  const instanceType = id => id === 'inputs2' ? 'inputs' : copies.includes(id) ? id.slice(0, -1) : id;
  const standardSources = Object.keys(patchSources);
  for (const id of copies) patchSources[id] = patchSources[instanceType(id)] + ' ' + id.slice(-1);
  function sourceKeys(p) {
    return [...standardSources, ...copies.filter(id => Object.hasOwn(p.sources, id))];
  }
  // The three original controls have default settings even when parked in the tray.
  // A numbered copy exists until deleted, whether or not it has its first cable.
  function optionalIds(p) {
    return [...optionalTypes, ...copies].filter(id => p.layout?.[id] ||
      (copies.includes(id) && Object.hasOwn(p.sources, id)) || p.routes?.some(c => c.source === id));
  }
  const optionalCount = p => optionalIds(p).length;
  function validateInstances(p) {
    const ids = optionalIds(p);
    if (ids.length > MAX_OPTIONAL) throw Error('A rack holds at most 8 optional modules.');
    for (const id of ids) {
      if (!Object.hasOwn(p.sources, id)) throw Error('Missing source settings for ' + id + '.');
    }
  }

  // Each output's shape: centred sources rest at 0.5 and push both ways;
  // one-sided sources rest at 0 and only push up. Every target, preview and
  // meter reads a source through this table (simEeg/af7Replay are EEG modes).
  const patchSourceShapes = Object.freeze({
    wave: 'centred', manual: 'centred', sampleHold: 'centred',
    eeg: 'centred', simEeg: 'centred', af7Replay: 'centred',
    markov: 'oneSided', heart: 'oneSided', heart2: 'oneSided',
    beat: 'oneSided', chord: 'oneSided', eeg2: 'centred', arousal: 'centred',
    ...Object.fromEntries(copies.map(id => [id, 'centred'])),
  });
  // Percussion lift is odds: it has no lower side.
  const ONE_SIDED_TARGETS = Object.freeze(['lift']);
  const NOT_INVERTIBLE_REASON = 'Percussion lift has no lower side';

  const patchShapers = {
    direct: 'Direct',
    invert: 'Invert',
  };

  const patchTargets = {
    cutoff: 'Pulse brightness',
    pan: 'Pulse pan',
    reverb: 'Space (reverb)',
    warmth: 'Warmth (drive)',
    padDuck: 'Pad breath',
    lift: 'Percussion lift',
    redraw: 'Redraw',
    spread: 'Spread',
    leap: 'Leap',
  };

  const WAVE_SHAPES = Object.freeze(['sine', 'triangle', 'saw', 'square']);
  const DEFAULT_LAYOUT = Object.freeze({
    // D2c rack: sources on the left, destinations stacked on the right (Stereo
    // Out, Harmony, Melody, Groove), leaving a clear lane for the cable inspector.
    inputs: Object.freeze({ x: 0, y: 0 }),
    inputs2: Object.freeze({ x: 0, y: 855 }),
    melody: Object.freeze({ x: 260, y: 535 }),
    harmony: Object.freeze({ x: 260, y: 300 }),
    groove: Object.freeze({ x: 260, y: 1076 }),
    stereoOut: Object.freeze({ x: 260, y: 0 }),
  });

  // Percussion lift: the chance, per bar, of a soft triplet-shaker pickup on
  // beat 4. W4 rule: chance = Lift fader (liftBase) + the sum over active lift
  // cables of max(0, push) × depth, clamped to 0–100%. The written answer in
  // bar 8 is never touched, and an explicit triplet edit always wins.
  // Songs saved before W4 with a lift cable carry liftCeiling: 0.4 (the old
  // fixed ceiling, LIFT_MAX_ODDS): their cable sum is clamped to 0–1 and
  // scaled by it, exactly as before. New songs have no ceiling.
  const LIFT_MAX_ODDS = 0.4;
  const LIFT_FIGURE = GN.LIFT_FIGURE;
  const liftBase = p => (Number.isFinite(p?.liftBase) ? clamp(p.liftBase, 0, 1) : 0);
  const liftCeiling = p => (Number.isFinite(p?.liftCeiling) ? clamp(p.liftCeiling, 0, 1) : 1);
  // The one rule for whether a downbeat draws: the Lift fader is up, or an
  // unbypassed lift cable plays. Live scheduler, offline render and test driver share it.
  function liftActive(p) {
    if (liftBase(p) > 0) return true;
    return !p?.bypass && Array.isArray(p?.routes) && p.routes.some(c => c && c.target === 'lift' && !c.bypass);
  }
  // Pickup hits that can actually sound in this bar: LIFT_FIGURE cells whose
  // triplet slot is empty (a written hit wins). Bar 8 and a solo add none.
  function liftAddedHits(p, bar) {
    if (MC.bar(bar).ending || (p.solo || []).some(Boolean)) return 0;
    const row = tripletBar(p, bar);
    return Object.keys(LIFT_FIGURE).filter(k => !row[k]).length;
  }
  // The pickup figure on its own, for Audition: [{ t, index, level }] with t in
  // seconds from the first hit, at this tempo and swing.
  function liftFigureHits(bpm, swing = 0) {
    const empty = Array(12).fill(0), out = [];
    let t = 0;
    for (let i = 0; i < 16; i++) {
      for (const h of GN.triplets(empty, i, swing, bpm, true)) out.push({ t: t + h.offset, index: h.index, level: h.level });
      t += MC.timing(bpm, swing, i).stepTime;
    }
    const t0 = out.length ? out[0].t : 0;
    return out.map(h => ({ ...h, t: h.t - t0 }));
  }

  const palettes = {
    afterimage: {
      name: 'Afterimage · Night drive',
      note: 'Driving 4-on-the-floor synthwave pulse (120 BPM, straight)',
      progression: ['Am9','Am9','Fmaj7','Fmaj7','Cmaj7/G','Dm9','Am9/E','E7'],
      groove: 'afterimage',
      bpm: 120,
      swing: 0,
      voices: { pulse: { base: 'reed' }, bass: { base: 'authored' }, pad: { base: 'brass' } },
      padDuck: 0.45,
      echoMode: 'off',
      reverb: 0.24,
      warmth: 0.18,
      wavePeriodBars: 2,
      routes: [],
    },
    dubDrift: {
      name: 'Midnight Dub · Half-time echo',
      note: '8-bar call-and-response dub with ping-pong bells & shimmer pad (86 BPM)',
      progression: ['Em9','Em9','Cmaj9','Cmaj9','Am9','Em9','Bm7','Em9'],
      groove: 'dub',
      bpm: 86,
      swing: 0.10,
      voices: { pulse: { base: 'bell' }, bass: { base: 'authored' }, pad: { base: 'shimmer' } },
      padDuck: 0.55,
      echoMode: 'pingpong',
      reverb: 0.52,
      warmth: 0.35,
      wavePeriodBars: 4,
      routes: [{ id: 'r1', source: 'wave', target: 'cutoff', depth: 1, shaper: 'direct', bypass: false }],
    },
    garageSwing: {
      name: 'Neon 2-Step · Swung garage',
      note: '8-bar UKG bounce with breathing bass gaps & detuned pluck (126 BPM, 18% swing)',
      progression: ['Fmaj9','Em7','Dm9','Cmaj9','Fmaj9','G6','Em7','Am9'],
      groove: 'garage',
      bpm: 126,
      swing: 0.18,
      voices: { pulse: { base: 'pluck' }, bass: { base: 'authored' }, pad: { base: 'warm' } },
      padDuck: 0.50,
      echoMode: 'centre',
      reverb: 0.28,
      warmth: 0.25,
      wavePeriodBars: 2,
      routes: [{ id: 'r1', source: 'wave', target: 'cutoff', depth: 1, shaper: 'direct', bypass: false }],
    },
    motorik: {
      name: 'Motorik Haze · Psychedelic pulse',
      note: 'Driving Krautrock pulse, modal drone, warm organ & pan sweep (116 BPM)',
      progression: ['D7sus4','D7sus4','Cadd9','G9sus4','D7sus4','Cadd9','G9sus4','D7sus4'],
      groove: 'motorik',
      bpm: 116,
      swing: 0,
      voices: { pulse: { base: 'organ' }, bass: { base: 'authored' }, pad: { base: 'brass' } },
      padDuck: 0.25,
      echoMode: 'pingpong',
      reverb: 0.45,
      warmth: 0.55,
      wavePeriodBars: 4,
      routes: [{ id: 'r1', source: 'wave', target: 'pan', depth: 1, shaper: 'direct', bypass: false }],
    },
    ambient: {
      name: 'Glass Horizon · Ambient drift',
      note: '8-bar bell call-and-response over wide octave shimmer pad (76 BPM)',
      progression: ['Fmaj9','Cmaj9','Am9','G6','Fmaj9','Dm9','Cmaj9','G6'],
      groove: 'ambient',
      bpm: 76,
      swing: 0.06,
      voices: { pulse: { base: 'bell' }, bass: { base: 'authored' }, pad: { base: 'shimmer' } },
      padDuck: 0.0,
      echoMode: 'pingpong',
      reverb: 0.72,
      warmth: 0.20,
      wavePeriodBars: 4,
      routes: [{ id: 'r1', source: 'wave', target: 'cutoff', depth: 1, shaper: 'direct', bypass: false }],
    },
    // Sprint D+E: the owner's own song, built on Glass Horizon's groove and hooks.
    // Unlike the other presets it carries authored score edits, pitch moves, bar
    // volumes, its Markov settings and its Hand dial (applyPalette copies them).
    glassLoops: {
      name: 'Glass Loops · Ambient groove',
      note: 'The owner\u2019s rework of Glass Horizon: a busier rhythm and moved pitches under a sine lead, learned Markov hook (76 BPM)',
      progression: ['Fmaj9', 'Cmaj9', 'Am9', 'G6', 'Fmaj9', 'Dm9', 'Cmaj9', 'G6'],
      groove: 'ambient',
      bpm: 76,
      swing: 0.06,
      voices: { pulse: { base: 'sine' }, bass: { base: 'authored' }, pad: { base: 'shimmer' } },
      padDuck: 0,
      echoMode: 'pingpong',
      reverb: 0.67,
      warmth: 1,
      wavePeriodBars: 4,
      routes: [{ id: 'r7', source: 'manual', target: 'lift', depth: 1, shaper: 'direct', bypass: false }],
      hookMode: 'learned',
      manualValue: 0,
      chain: {'scope': 'replies', 'redraw': 1, 'spread': 1.1, 'leap': -1, 'memory': 1, 'seed': 612, 'pins': {}, 'holds': {}, 'rerolls': {'0': 1}},
      edits: {'3/1/0': 2, '3/0/1': 2, '3/0/2': 1, '3/0/3': 2, '3/0/8': 1, '3/0/7': 2, '3/0/12': 1, '3/0/13': 2, '3/1/6': 1, '3/1/7': 1, '3/1/13': 2, '3/1/14': 1, '3/3/4': 1, '3/3/8': 1, '3/3/12': 1, '3/5/2': 1, '3/5/10': 1, '3/4/1': 0, '3/4/2': 1, '3/4/10': 1, '2/0/3': 1, '2/0/4': 1, '2/0/5': 1, '2/0/10': 1, '2/0/11': 1, '2/0/15': 1, '2/0/14': 1, '2/0/13': 1, '2/1/6': 1, '2/1/3': 1, '2/1/2': 1, '2/1/4': 1, '2/1/5': 1, '2/1/7': 1, '2/1/13': 1, '2/1/14': 1, '2/1/15': 1, '2/4/2': 1, '2/3/4': 1, '2/5/1': 0, '2/5/2': 1, '2/3/8': 1, '2/5/10': 1, '2/3/12': 1, '1/0/3': 1, '1/0/2': 1, '1/0/1': 1, '1/0/7': 1, '1/0/6': 1, '1/0/5': 1, '1/0/8': 1, '1/0/12': 1, '1/0/13': 1, '1/0/15': 1, '1/1/6': 1, '1/1/7': 1, '1/1/14': 1, '1/1/12': 1, '1/1/13': 1, '1/1/11': 1, '1/1/10': 1, '1/1/9': 1, '1/1/1': 1, '1/1/2': 1, '1/1/3': 1, '1/4/2': 1, '1/5/2': 1, '1/3/4': 1, '1/3/8': 1, '1/5/10': 1, '1/3/12': 1, '1/4/10': 1, '0/0/3': 1, '0/0/5': 1, '0/0/4': 1, '0/0/10': 1, '0/0/11': 1, '0/0/15': 1, '0/0/14': 1, '0/0/13': 1, '0/1/2': 1, '0/1/1': 1, '0/1/7': 1, '0/1/9': 1, '0/1/10': 1, '0/1/14': 1, '0/1/15': 1, '0/1/13': 1, '0/1/12': 1, '0/5/2': 1, '0/5/10': 1, '0/4/14': 1, '0/3/8': 1, '4/5/3': 0, '4/4/3': 0, '4/5/2': 1, '4/4/2': 1, '4/3/4': 1, '4/5/10': 1, '4/3/8': 1, '4/3/12': 1, '4/4/14': 1, '5/5/2': 1, '5/3/4': 1, '5/3/8': 1, '5/5/10': 1, '5/3/12': 1, '5/1/1': 1, '5/1/2': 1, '5/1/4': 1, '5/1/3': 1, '5/1/7': 1, '5/1/6': 1, '5/1/9': 1, '5/1/10': 1, '5/1/11': 1, '5/1/13': 1, '5/1/14': 1, '5/1/15': 1, '5/0/9': 1, '5/0/11': 1, '5/0/14': 1, '5/0/15': 1, '5/0/4': 1, '5/0/5': 1, '5/0/2': 1, '5/0/1': 1, '4/0/1': 1, '4/0/2': 1, '4/0/5': 1, '4/0/4': 1, '4/0/9': 1, '4/0/8': 1, '4/0/12': 1, '4/0/11': 1, '4/0/14': 1, '4/0/15': 1, '6/0/3': 1, '6/0/4': 1, '6/0/1': 1, '6/5/2': 1, '6/3/4': 1, '6/3/8': 1, '6/5/10': 1, '6/3/12': 1, '6/4/10': 1, '6/4/6': 1, '6/4/2': 1, '6/4/14': 1, '5/4/10': 1, '5/4/14': 1, '5/4/2': 1, '7/5/2': 1, '7/3/4': 1, '7/4/6': 1, '7/5/10': 1, '7/3/8': 1, '7/4/14': 1, '7/0/1': 1, '7/0/0': 1, '7/0/7': 1, '7/0/6': 1, '7/0/11': 1, '7/0/10': 1, '7/0/9': 1, '7/0/13': 1, '7/0/14': 1, '7/0/3': 1, '7/0/4': 1, '7/0/5': 1, '6/0/8': 1, '6/0/7': 1, '6/0/5': 1, '6/0/11': 1, '6/0/10': 1, '6/0/0': 1, '7/1/7': 1, '7/1/6': 1, '7/1/5': 1, '7/1/4': 1, '7/1/3': 1, '7/1/2': 1, '6/1/7': 1, '6/1/6': 1, '6/1/5': 1, '6/1/4': 1, '6/1/3': 1, '6/1/2': 1, '3/1/4': 1, '3/1/3': 1, '3/1/2': 1, '3/1/1': 1, '4/1/7': 1, '4/1/6': 1, '4/1/5': 1, '4/1/4': 1, '4/1/3': 1, '4/1/2': 1, '4/1/1': 1, '4/1/9': 1, '4/1/10': 1, '4/1/11': 1, '4/1/14': 1, '4/1/13': 1, '4/1/15': 1, '0/1/5': 1, '0/1/6': 1, '0/0/2': 1},
      pitches: {'3/1/8': 2, '3/0/1': 1, '3/0/2': 2, '3/0/3': 1, '3/0/8': 1, '3/0/7': 3, '3/0/12': 4, '3/0/13': 2, '3/1/13': 2, '3/1/14': 2, '2/0/3': 1, '2/0/4': 1, '2/0/5': 2, '2/0/10': 1, '2/0/11': 1, '2/0/15': 1, '2/0/14': 2, '2/0/13': 2, '2/1/6': 1, '2/1/3': 1, '2/1/2': 1, '2/1/4': 1, '2/1/5': 1, '2/1/7': 1, '2/1/13': -1, '2/1/15': 2, '1/0/3': 2, '1/0/2': 2, '1/0/1': 2, '1/0/7': 3, '1/0/6': 1, '1/0/5': 1, '1/0/8': 4, '1/0/12': 4, '1/0/13': 4, '1/0/14': 2, '1/0/15': 1, '1/1/6': 1, '1/1/7': 1, '1/1/14': 1, '1/1/12': -1, '1/1/13': 1, '1/1/11': -1, '1/1/10': 2, '1/1/9': -1, '1/1/1': 1, '1/1/2': 1, '1/1/3': 1, '0/0/3': 1, '0/0/5': 1, '0/0/4': 1, '0/0/10': 1, '0/0/11': 1, '0/0/15': 1, '0/0/14': 2, '0/0/13': 3, '0/1/2': 1, '0/1/1': 1, '0/1/7': 1, '0/1/9': 2, '0/1/10': 2, '0/1/14': 1, '0/1/15': 1, '0/1/13': 2, '0/1/12': -1, '5/1/1': 2, '5/1/2': 1, '5/1/4': 1, '5/1/3': 1, '5/1/7': 1, '5/1/6': 1, '5/1/11': -1, '5/1/13': 1, '5/1/14': -1, '5/1/15': -1, '5/0/11': 1, '5/0/13': 1, '5/0/14': 4, '5/0/15': 2, '5/0/4': 2, '5/0/5': 2, '5/0/2': 1, '5/0/1': 1, '5/0/9': 4, '4/0/1': 1, '4/0/2': 1, '4/0/5': 3, '4/0/4': 3, '4/0/9': 3, '4/0/8': 3, '4/0/12': 1, '4/0/11': 1, '4/0/14': 4, '4/0/15': 4, '6/0/3': 3, '6/0/4': 3, '6/0/1': 1, '7/0/1': 1, '7/0/0': 1, '7/0/7': 2, '7/0/6': 2, '7/0/9': 1, '7/0/13': 1, '7/0/14': 1, '7/0/3': 2, '7/0/4': 2, '7/0/5': 2, '6/0/8': 4, '6/0/7': 4, '6/0/5': 3, '6/0/11': 1, '6/0/10': 1, '6/0/0': 1, '7/1/7': 1, '7/1/6': 1, '7/1/5': 1, '7/1/4': 1, '7/1/3': 1, '7/1/2': 1, '6/1/7': 1, '6/1/6': 1, '6/1/5': 1, '6/1/4': 1, '6/1/3': 1, '6/1/2': 1, '3/1/4': 1, '3/1/3': 1, '3/1/2': 1, '3/1/1': 1, '4/1/7': 2, '4/1/6': 2, '4/1/5': 2, '4/1/4': 2, '4/1/3': 2, '4/1/2': 2, '4/1/1': 2, '4/1/9': 1, '4/1/10': 1, '4/1/11': 1, '4/1/14': 1, '4/1/13': 1, '4/1/15': 1, '0/1/5': 1, '0/1/6': 1, '0/0/2': 1},
      volumes: {'2/2': -5, '0/2': -10, '1/2': -8},
    },
  };

  const progression = palettes.afterimage.progression;

  function waveShape(shape, phase) {
    const p = phase >= 0 && phase < 1 ? phase : ((phase % 1) + 1) % 1;
    if (shape === 'triangle') return p < 0.5 ? -1 + 4 * p : 3 - 4 * p;
    if (shape === 'saw') return 2 * p - 1;
    if (shape === 'square') return p < 0.5 ? -1 : 1;
    return -Math.cos(2 * Math.PI * p);
  }
  const wave = phase => waveShape('sine', phase);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const names = ['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
  const note = midi => (midi%12===8?'G♯':names[midi%12]) + (Math.floor(midi/12)-1);

  function normalizeLayout(raw) {
    const out = {};
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    for (const key of [...Object.keys(DEFAULT_LAYOUT), ...optionalTypes, ...copies]) {
      const entry = src[key];
      const valid = entry && typeof entry === 'object' && !Array.isArray(entry) &&
        typeof entry.x === 'number' && Number.isFinite(entry.x) && entry.x >= -1000 && entry.x <= 5000 &&
        typeof entry.y === 'number' && Number.isFinite(entry.y) && entry.y >= -1000 && entry.y <= 5000;
      if (!valid && !DEFAULT_LAYOUT[key]) continue;
      out[key] = valid ? { x: entry.x, y: entry.y } : { ...DEFAULT_LAYOUT[key] };
    }
    return out;
  }

  function maxRouteNum(routes) {
    let max = 0;
    if (Array.isArray(routes)) {
      for (const r of routes) {
        const m = /^r([1-9][0-9]*)$/.exec(r?.id || '');
        if (m) max = Math.max(max, Number(m[1]));
      }
    }
    return max;
  }

  function syncRouteSeq(p, cur = p._routeSeq || 0) {
    const next = Math.max(cur, maxRouteNum(p.routes));
    Object.defineProperty(p, '_routeSeq', { value: next, writable: true, configurable: true, enumerable: false });
    return next;
  }

  // Phase D (FILE-1): one budget for writing and reading a project file, in
  // UTF-8 bytes. The largest song the desk can make (512 free notes, 64 cables,
  // a 60-character four-byte name) is about 96 KB, so the budget leaves room
  // for the format to grow. Cables are the only list without another ceiling.
  const PROJECT_MAX_BYTES = 512 * 1024;
  const MAX_ROUTES = 64;
  function projectFileBytes(text) {
    let n = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  function normalizeRoutes(routes) {
    if (!Array.isArray(routes)) throw new Error('Invalid patchbay cable.');
    if (routes.length > MAX_ROUTES) throw new Error('A song holds at most ' + MAX_ROUTES + ' cables.');
    const ids = new Set();
    const known = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
    return routes.map(r => {
      if (!r || typeof r.id !== 'string' || !/^r[1-9][0-9]*$/.test(r.id) ||
          !Number.isSafeInteger(Number(r.id.slice(1))) || ids.has(r.id) ||
          !known(patchSources, r.source) || !known(patchTargets, r.target) ||
          !known(patchShapers, r.shaper ?? 'direct')) throw new Error('Invalid patchbay cable.');
      if (r.source === 'markov' && ['redraw', 'spread', 'leap'].includes(r.target))
        throw new Error('Invalid patchbay cable: markov cannot target melody parameters.');
      const depth = r.depth ?? 1;
      if (!Number.isFinite(depth) || depth < 0 || depth > 1) throw new Error('Invalid project field: cable.depth');
      ids.add(r.id);
      return { id: r.id, source: r.source, target: r.target, depth, shaper: r.shaper ?? 'direct', bypass: r.bypass === true };
    });
  }

  function nextRouteId(p) {
    const n = syncRouteSeq(p) + 1;
    if (!Number.isSafeInteger(n)) throw new Error('Cable IDs exhausted.');
    Object.defineProperty(p, '_routeSeq', { value: n, writable: true, configurable: true, enumerable: false });
    return 'r' + n;
  }

  function nextRng(seed) {
    let x = (seed >>> 0) || 1;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17; x >>>= 0;
    x ^= x << 5; x >>>= 0;
    return x >>> 0;
  }

  // Independent seeded stream for the percussion lift, drawn once per downbeat
  // while liftActive(p).
  function createLiftState(seed = 612) {
    return { rng: (((seed >>> 0) ^ 0x51ed270b) >>> 0) || 1, bar: null, lift: false, odds: 0, u: null, draws: 0, cancelled: false };
  }

  // An optional cap for callers supplying raw odds. Resolved step odds
  // already include legacy cable scaling and use the full probability range.
  function advanceLift(state, bar, odds, ceiling = 1) {
    if (bar === 7) return { ...state, bar, lift: false, odds: 0, u: null, cancelled: false };
    const rng = nextRng(state.rng);
    const u = rng / 4294967296;
    const o = clamp(Number.isFinite(odds) ? odds : 0, 0, ceiling);
    return { rng, bar, lift: u < o, odds: o, u, draws: state.draws + 1, cancelled: false };
  }

  function barRandom(seed, barIndex) {
    let x = ((seed >>> 0) ^ Math.imul((barIndex | 0) + 1, 0x9e3779b1)) >>> 0;
    x = nextRng(nextRng(x || 1));
    return x / 4294967296;
  }

  function setup() {
    const out = {
      bpm: 120,
      volume: .78,
      palette: 'afterimage',
      groove: 'afterimage',
      swing: 0,
      padDuck: 0.42,
      reverb: 0.24,
      warmth: 0.18,
      progression: [...progression],
      variation: false,
      hookMode: 'original',
      echoMode: 'off',
      groups: progression.map((_,i)=>i),
      bypass: false,
      mute: lanes.map(()=>false),
      solo: lanes.map(()=>false),
      edits: {},
      pitches: {},
      lengths: {},
      triplets: {},
      volumes: {},
      freeNotes: {},
      voices: V.cloneVoices(V.DEFAULT_VOICES),
      sources: {
        wave: { shape: 'sine', periodBars: 2 },
        manual: { value: 0.5 },
        sampleHold: { seed: 612 },
        eeg: { mode: 'sim' },
      },
      liftSeed: 612,
      liftBase: 0,
      routes: [],
      chain: {
        scope: 'whole',
        redraw: 0.5,
        spread: 1,
        leap: 0,
        memory: 1,
        seed: 612,
        pins: {},
        holds: {},
        rerolls: {},
      },
      layout: normalizeLayout(null),
    };
    syncRouteSeq(out, 0);
    return out;
  }

  function applyPalette(p, key) {
    const pal = palettes[key];
    if (!pal) return false;
    p.palette = key;
    p.progression = [...pal.progression];
    p.groups = pal.progression.map((_, i) => i);
    p.edits = { ...(pal.edits || {}) };
    p.pitches = { ...(pal.pitches || {}) };
    p.lengths = { ...(pal.lengths || {}) };
    delete p.recordingSettings;
    delete p.recording2;
    for (const id of copies) {
      if (p.sources) delete p.sources[id];
      if (p.layout) delete p.layout[id];
    }
    delete p.kept;
    delete p.fixedPushes;
    p.triplets = {};
    p.volumes = { ...(pal.volumes || {}) };
    p.freeNotes = {};
    p.routes = pal.routes.map(r => ({ ...r }));
    p.liftBase = pal.liftBase ?? 0;
    delete p.liftCeiling; // The migration scale belongs to the replaced song.
    syncRouteSeq(p, 0);
    p.chain = structuredClone(pal.chain || setup().chain);
    if (pal.hookMode) p.hookMode = pal.hookMode;
    p.groove = pal.groove;
    p.swing = pal.swing;
    p.voices = V.cloneVoices(pal.voices);
    p.padDuck = pal.padDuck;
    p.echoMode = pal.echoMode;
    p.reverb = pal.reverb;
    p.warmth = pal.warmth;
    p.bypass = false;
    if (!p.sources || typeof p.sources !== 'object') p.sources = structuredClone(setup().sources);
    p.sources.wave = { shape: 'sine', periodBars: pal.wavePeriodBars };
    if (pal.manualValue !== undefined) p.sources.manual = { ...(p.sources.manual || {}), value: pal.manualValue };
    return true;
  }

  function members(p,bar) {
    return p.groups.map((id,i)=>id===p.groups[bar]?i:-1).filter(i=>i>=0);
  }
  // C5 free notes. A bar plays the free notes stored under every bar it is
  // linked with, so linked bars share them without copies and IDs stay unique.
  const FREE_PER_BAR = 64;
  const noteNum = n => Number(/^n([1-9][0-9]*)$/.exec(n?.id || '')?.[1] || 0);
  function maxNoteNum(freeNotes) {
    let max = 0;
    for (const list of Object.values(freeNotes || {})) for (const n of list || []) max = Math.max(max, noteNum(n));
    return max;
  }
  function syncNoteSeq(p, cur = p._noteSeq || 0) {
    const next = Math.max(cur, maxNoteNum(p.freeNotes));
    Object.defineProperty(p, '_noteSeq', { value: next, writable: true, configurable: true, enumerable: false });
    return next;
  }
  // Phase D (FILE-2): the one way a decoded song replaces the live one. The
  // live object stays the same object (the desk holds references to it); keys
  // the incoming song lacks go, and both ID counters come from the incoming
  // song, which Object.assign alone would drop because they are hidden.
  function installProject(target, source) {
    for (const k of Object.keys(target)) if (!Object.hasOwn(source, k)) delete target[k];
    Object.assign(target, source);
    syncRouteSeq(target, source._routeSeq || 0);
    syncNoteSeq(target, source._noteSeq || 0);
    return target;
  }
  function nextNoteId(p) {
    const n = syncNoteSeq(p) + 1;
    Object.defineProperty(p, '_noteSeq', { value: n, writable: true, configurable: true, enumerable: false });
    return 'n' + n;
  }
  function freeNotesOf(p, bar) {
    if (!p.freeNotes) return [];
    const out = [];
    for (const m of members(p, bar)) for (const n of p.freeNotes[m] || []) out.push(n);
    return out.sort((a, b) => a.tick - b.tick || a.lane - b.lane || noteNum(a) - noteNum(b));
  }
  function findFreeNote(p, id) {
    for (const [key, list] of Object.entries(p.freeNotes || {})) {
      const index = (list || []).findIndex(n => n.id === id);
      if (index >= 0) return { key, index, note: list[index] };
    }
    return null;
  }
  // Adds a note to the bar (and so to its linked bars). Returns its ID, or null when full.
  function addFreeNote(p, bar, note, id = null) {
    if (freeNotesOf(p, bar).length >= FREE_PER_BAR) return null;
    const clean = { id: id || nextNoteId(p), lane: note.lane, tick: note.tick, midi: note.midi, length: note.length, velocity: note.velocity };
    if (note.timed === true) clean.timed = true;
    p.freeNotes ||= {};
    (p.freeNotes[bar] ||= []).push(clean);
    syncNoteSeq(p);
    return clean.id;
  }
  function updateFreeNote(p, id, patch) {
    const hit = findFreeNote(p, id);
    if (!hit) return null;
    const prev = { ...hit.note };
    Object.assign(hit.note, patch, { id });
    // Undo restores a complete pre-W5 note, which has no timing flag.
    if ((patch.id === id && patch.timed === undefined) || patch.timed === false) delete hit.note.timed;
    return prev;
  }
  function removeFreeNote(p, id) {
    const hit = findFreeNote(p, id);
    if (!hit) return null;
    p.freeNotes[hit.key].splice(hit.index, 1);
    if (!p.freeNotes[hit.key].length) delete p.freeNotes[hit.key];
    return { key: hit.key, index: hit.index, note: hit.note };
  }
  // A bar leaving its group hands the notes it stores to a bar that stays.
  function handOverFreeNotes(p, bar) {
    const own = p.freeNotes?.[bar];
    if (!own) return;
    const stay = members(p, bar).find(m => m !== bar);
    delete p.freeNotes[bar];
    if (stay !== undefined) p.freeNotes[stay] = [...(p.freeNotes[stay] || []), ...own];
  }
  function setChord(p,bar,chord) {
    for(const member of members(p,bar))p.progression[member]=chord;
  }
  function setLevel(p,bar,lane,stepIdx,level) {
    for(const member of members(p,bar))p.edits[member+'/'+lane+'/'+stepIdx]=level;
  }
  // Durations are ticks, independent of the editor snap and of swing.
  // A missing override keeps the style's authored gate.
  function getLength(p,bar,lane,i) {
    return p.lengths?.[bar+'/'+lane+'/'+i] ?? null;
  }
  function setLength(p,bar,lane,i,ticks) {
    assertBarLane(bar,lane);
    if(lane>2 || !Number.isInteger(i) || i<0 || i>15)throw Error('Invalid length position');
    if(ticks!==null && (!Number.isInteger(ticks)||ticks<1||ticks>TE.TICKS_PER_BAR))throw Error('Invalid note length');
    p.lengths ||= {};
    for(const member of members(p,bar)){
      const key=member+'/'+lane+'/'+i;
      if(ticks===null)delete p.lengths[key];
      else p.lengths[key]=ticks;
    }
  }
  function barLengths(p,bar) {
    return [0,1,2].map(lane=>Array.from({length:16},(_,i)=>getLength(p,bar,lane,i)));
  }
  function getPitchShift(p,bar,lane,stepIdx) {
    if(!p.pitches)return 0;
    return p.pitches[bar+'/'+lane+'/'+stepIdx]||0;
  }
  function setPitch(p,bar,lane,stepIdx,shift) {
    if(!p.pitches)p.pitches={};
    const [lo,hi]=lane===0?[-4,8]:[-2,3];
    const s=clamp(Math.round(shift),lo,hi);
    for(const member of members(p,bar)){
      const k=member+'/'+lane+'/'+stepIdx;
      if(s===0)delete p.pitches[k];
      else p.pitches[k]=s;
    }
  }
  function setTriplet(p,bar,tIdx,level) {
    if(!p.triplets)p.triplets={};
    const idx=clamp(Math.round(tIdx),0,11);
    const val=clamp(Math.round(level),0,2);
    for(const member of members(p,bar)){
      const k=member+'/'+idx;
      if(val===0)delete p.triplets[k];
      else p.triplets[k]=val;
    }
  }
  function tripletBar(p,bar) {
    const tr=p.triplets||{};
    return Array.from({length:12},(_,t)=>tr[bar+'/'+t]||0);
  }
  function assertBarLane(bar,lane) {
    if(!Number.isInteger(bar)||bar<0||bar>7)throw new Error('Invalid bar: '+bar);
    if(!Number.isInteger(lane)||lane<0||lane>6)throw new Error('Invalid lane: '+lane);
  }
  function getBarVolume(p,bar,lane) {
    assertBarLane(bar,lane);
    return (p.volumes&&p.volumes[bar+'/'+lane])||0;
  }
  function setBarVolume(p,bar,lane,dB) {
    assertBarLane(bar,lane);
    if(!p.volumes)p.volumes={};
    const n=Number(dB);
    const val=Number.isFinite(n)?clamp(Math.round(n),-24,6):0;
    for(const member of members(p,bar)){
      const k=member+'/'+lane;
      if(val===0)delete p.volumes[k];
      else p.volumes[k]=val;
    }
  }
  function linkBar(p,bar,source) {
    if(p.groups[bar]===p.groups[source])return;
    // Like its step edits, the bar's own free notes give way to the source's.
    handOverFreeNotes(p,bar);
    p.groups[bar]=p.groups[source];
    p.progression[bar]=p.progression[source];
    for(const dict of [p.edits,p.pitches,p.lengths,p.triplets,p.volumes,p.kept]){
      if(!dict)continue;
      for(const key of Object.keys(dict))if(key.startsWith(bar+'/'))delete dict[key];
      for(const [key,value] of Object.entries(dict)){
        if(key.startsWith(source+'/'))dict[bar+key.slice(key.indexOf('/'))]=value;
      }
    }
  }
  function separateBar(p,bar) {
    // The bar keeps the free notes it plays, as copies with new IDs.
    const shared=members(p,bar).length>1?freeNotesOf(p,bar).map(n=>({...n})):null;
    if(shared)handOverFreeNotes(p,bar);
    p.groups[bar]=Math.max(...p.groups)+1;
    if(shared)for(const n of shared)addFreeNote(p,bar,n);
  }
  function resetBar(p,bar) {
    for(const member of members(p,bar)){
      for(const dict of [p.edits,p.pitches,p.lengths,p.triplets,p.volumes,p.kept]){
        if(!dict)continue;
        for(const key of Object.keys(dict))if(key.startsWith(member+'/'))delete dict[key];
      }
    }
  }
  function rotateBar(p,bar,delta=1) {
    const lengths=barLengths(p,bar);
    const kept=p.kept && { ...p.kept };
    const snapScores=Array.from({length:16},(_,i)=>step(p,bar*16+i).score);
    const snapPulseShift=Array.from({length:16},(_,i)=>getPitchShift(p,bar,0,i));
    const snapBassShift=Array.from({length:16},(_,i)=>getPitchShift(p,bar,1,i));
    for(let i=0;i<16;i++){
      const src=((i-delta)%16+16)%16;
      if(kept)for(const m of members(p,bar))for(const lane of [0,1]){
        const key=m+'/'+lane+'/'+i, value=kept[bar+'/'+lane+'/'+src];
        if(value)p.kept[key]=value;else delete p.kept[key];
      }
      for(let k=0;k<lanes.length;k++){
        if(k<3)setLength(p,bar,k,i,lengths[k][src]);
        if(k===2 && !lengths[2].some(Boolean))continue;
        setLevel(p,bar,k,i,snapScores[src][k]);
      }
      setPitch(p,bar,0,i,snapPulseShift[src]);
      setPitch(p,bar,1,i,snapBassShift[src]);
    }
  }
  function copyBarTo(p,fromBar,toBar) {
    if(p.groups[fromBar]===p.groups[toBar])return;
    const lengths=barLengths(p,fromBar);
    const notes=freeNotesOf(p,fromBar);
    const snapScores=Array.from({length:16},(_,i)=>step(p,fromBar*16+i).score);
    const snapPulseShift=Array.from({length:16},(_,i)=>getPitchShift(p,fromBar,0,i));
    const snapBassShift=Array.from({length:16},(_,i)=>getPitchShift(p,fromBar,1,i));
    const snapTrips=tripletBar(p,fromBar);
    const snapVols=Array.from({length:7},(_,k)=>getBarVolume(p,fromBar,k));
    resetBar(p,toBar);
    if(p.kept)for(const [k,value] of Object.entries(p.kept)){
      if(k.startsWith(fromBar+'/'))for(const m of members(p,toBar))p.kept[m+k.slice(1)]=value;
    }
    if(p.freeNotes)for(const member of members(p,toBar))delete p.freeNotes[member];
    for(const note of notes)addFreeNote(p,toBar,note);
    setChord(p,toBar,p.progression[fromBar]);
    for(let i=0;i<16;i++){
      for(let k=0;k<lanes.length;k++){
        if(k<3)setLength(p,toBar,k,i,lengths[k][i]);
        if(k===2 && snapScores[i][k]===1)continue;
        setLevel(p,toBar,k,i,snapScores[i][k]);
      }
      setPitch(p,toBar,0,i,snapPulseShift[i]);
      setPitch(p,toBar,1,i,snapBassShift[i]);
    }
    for(let t=0;t<12;t++)setTriplet(p,toBar,t,snapTrips[t]);
    for(let k=0;k<7;k++)setBarVolume(p,toBar,k,snapVols[k]);
  }
  function euclideanPattern(pulses,steps=16) {
    const k=clamp(Math.round(pulses),0,steps);
    if(k===0)return Array(steps).fill(0);
    return Array.from({length:steps},(_,i)=>((i*k)%steps)<k?(i===0?2:1):0);
  }
  function applyEuclidean(p,bar,lane,pulses) {
    if(lane===2)return;
    const pat=euclideanPattern(pulses,16);
    for(let i=0;i<16;i++)setLevel(p,bar,lane,i,pat[i]);
  }

  // One cache per scheduled sixteenth, shared by the performer, the lift
  // draw, all destinations, capture and presentation. Never reuse across steps.
  function sourceValue(p, key, ctx = {}) {
    const cache = ctx.sourceCache;
    if (!cache) return readSource(p, key, ctx);
    if (!Object.hasOwn(cache, key)) cache[key] = readSource(p, key, ctx);
    return cache[key];
  }
  function readSource(p, sKey, { signals, motionTick = 0, scoreTick = motionTick, phase, surprise, chordChange } = {}) {
    const src = p.sources?.[sKey];
    const type = instanceType(sKey);
    if (type === 'manual') return clamp(src?.value ?? 0.5, 0, 1);
    if (type === 'sampleHold') return barRandom((src?.seed || 612) ^ 0x9e3779b9, Math.floor(motionTick / 16));
    if (sKey === 'markov') return p.hookMode === 'learned' && Number.isFinite(surprise) ? clamp(surprise, 0, 1) : 0;
    if (sKey === 'eeg' || sKey === 'simEeg' || sKey === 'af7Replay') return clamp(signals?.eeg ?? 0.5, 0, 1);
    if (sKey === 'eeg2' || sKey === 'arousal') return clamp(signals?.[sKey] ?? 0.5, 0, 1);
    if (sKey === 'heart' || sKey === 'heart2') return clamp(signals?.[sKey] ?? 0, 0, 1);
    if (sKey === 'beat') return Number(scoreTick % 4 === 0);
    if (sKey === 'chord') {
      const bar = Math.floor(scoreTick / 16) % 8;
      return Number(scoreTick % 16 === 0 && (chordChange ??
        (motionTick === 0 || p.progression[bar] !== p.progression[(bar + 7) % 8])));
    }
    // Only the original wave inherits the transport's phase continuity
    // when its rate changes. Copies derive their phase independently of it.
    const periodSteps = 16 * (src?.periodBars || 2);
    const ph = sKey === 'wave' && Number.isFinite(phase) ? phase : (motionTick % periodSteps) / periodSteps;
    return (waveShape(src?.shape || 'sine', ph + (src?.phase ?? 0)) + 1) / 2;
  }

  // One-sided into one-sided has no lower side to push towards, so Invert
  // plays as direct there. The route's saved shaper is never rewritten.
  function invertible(source, target) {
    return !(patchSourceShapes[source] === 'oneSided' && ONE_SIDED_TARGETS.includes(target));
  }
  // An unavailable input (signals.eegOk / heartOk === false) contributes
  // nothing: the cable stays, it just adds no push before Invert and summing.
  function sourceAvailable(sKey, signals) {
    if (sKey === 'eeg' || sKey === 'simEeg' || sKey === 'af7Replay') return signals?.eegOk !== false;
    if (sKey === 'heart') return signals?.heartOk !== false;
    if (sKey === 'eeg2' || sKey === 'heart2' || sKey === 'arousal')
      return signals?.[sKey+'Ok'] !== false && Number.isFinite(signals?.[sKey]);
    return true;
  }
  // A cable's signed push in [-1, 1] before depth and the target's scale, or
  // null when its input is unavailable. Centred: v*2-1; one-sided: v.
  // Invert negates it (for centred, (1-v)*2-1: the same, bit-exact with old traces).
  function cablePush(p, cable, ctx = {}) {
    const automation = p.fixedPushes?.[cable.id];
    const position = ctx.scoreTick ?? (ctx.motionTick % 128);
    if (automation?.source === cable.source && Number.isInteger(position) && position >= 0 && position < automation.values.length) {
      const push = automation.values[position];
      const inverted = cable.shaper === 'invert' && invertible(cable.source,cable.target);
      return push === null || inverted === automation.inverted ? push : -push;
    }
    if (!sourceAvailable(cable.source, ctx.signals)) return null;
    const v = sourceValue(p, cable.source, ctx);
    const inv = cable.shaper === 'invert' && invertible(cable.source, cable.target);
    if (patchSourceShapes[cable.source] === 'oneSided') return inv ? -v : v;
    return (inv ? 1 - v : v) * 2 - 1;
  }

  // History keeps only signed musical modulation before depth. No transport
  // handles, sensor records or device identifiers are needed to replay it.
  function capturePushes(p, event, {signals, surprise, motionTick, chordChange, sourceCache} = {}) {
    const scoreTick = event.bar * 16 + event.i;
    const ctx = {signals, surprise, chordChange, sourceCache:sourceCache ?? Object.create(null), phase:event.phase, scoreTick, motionTick:motionTick ?? event.motionStep ?? scoreTick};
    return Object.fromEntries(p.routes.map(cable => [cable.id, cablePush(p,cable,ctx)]));
  }

  // The untouched score is the common path. Don't scan earlier steps or
  // allocate a length vector when this song has no overrides.
  function hasGridLengths(p) {
    for (const key in p.lengths) if (Object.hasOwn(p.lengths,key)) return true;
    return false;
  }

  // A timed onset covers the style's later hits in its bar, without
  // deleting them or changing what the chain learns. Another timed note
  // wins immediately. Only the latest such onset matters, even if shorter.
  // At the exact same tick a timed roll note wins over a grid hit.
  function coveredHit(p,bar,lane,i,swing,notes,form,dir,harmony,groove) {
    const at = TE.stepOnsetTicks(i,swing);
    let last = -1, end = -1;
    for (const n of notes) {
      if (n.tick > at) break;
      if (n.lane !== lane || !n.timed) continue;
      last = n.tick;
      end = last + n.length;
    }
    if (last === at) return true;
    if (getLength(p,bar,lane,i)) return false;
    for (let j = i - 1; j >= 0; j--) {
      const length = getLength(p,bar,lane,j);
      if (!length) continue;
      const onset = TE.stepOnsetTicks(j,swing);
      if (onset <= last) break;
      const active = p.edits[bar+'/'+lane+'/'+j] ?? (lane===0 ?
        MN.note(groove,form,j,dir).accent : HN.bass(groove,form,j,harmony).accent);
      if (active) return at < onset + length - 1e-9;
    }
    return at < end - 1e-9;
  }

  function step(p, tick, chord = p.progression[Math.floor(tick/16)%8], motionTick = tick, opts = null) {
    const i = tick % 16, bar = Math.floor(tick / 16) % 8;
    const groove = p.groove || 'afterimage';
    const hookMode = p.hookMode || (p.variation ? 'variation' : 'original');
    const useVariation = hookMode === 'learned' ? false : (hookMode === 'variation' || !!p.variation);

    // Fixed order. The clock's form for this bar; Harmony's chord; the bar's
    // direction (which Melody decides and Groove follows); then each node's
    // written part at this step. Nodes never read one another.
    const form = MC.bar(bar), ending = form.ending;
    const harmony = HN.context(chord), { pad } = harmony;
    const dir = MN.direction(form, hookMode === 'learned' ? 'original' : hookMode, useVariation);
    const bassPart = HN.bass(groove, form, i, harmony);
    const drums = GN.step(groove, form, i, dir);
    const hook = MN.note(groove, form, i, dir);
    const written = [hook.accent, bassPart.accent, 1, drums.kick, drums.snare, drums.hat];

    const score = written.map((v, k) => p.edits[bar + '/' + k + '/' + i] ?? v);
    const soloing = p.solo.some(Boolean);
    const level = score.map((v, k) => p.mute[k] || (soloing && !p.solo[k]) ? 0 : v);
    let gains = null;
    if (p.volumes) {
      for (let k = 0; k < 7; k++) {
        if (p.volumes[bar + '/' + k]) {
          gains = Array.from({ length: 7 }, (_, j) => {
            const db = p.volumes[bar + '/' + j];
            return db ? 10 ** (db / 20) : 1;
          });
          break;
        }
      }
    }
    const waveCfg = p.sources?.wave || { shape: 'sine', periodBars: 2 };
    const periodSteps = 16 * (waveCfg.periodBars || 2);
    const phase = opts && Number.isFinite(opts.phase) ? opts.phase : (motionTick % periodSteps) / periodSteps;
    const echoMode = p.echoMode || 'off';
    // The transport passes its own tempo so gates, echoes and triplets always
    // agree with the clock that actually schedules them.
    const bpm = Number.isFinite(opts?.bpm) ? opts.bpm : p.bpm;
    const { swing, stepTime, echoDelay } = MC.timing(bpm, p.swing, i);
    const notes = freeNotesOf(p, bar);
    const lengths = hasGridLengths(p) ? [0,1,2].map(k => getLength(p,bar,k,i)) : null;
    let covered;
    if(lengths || notes.length)for(let lane=0;lane<2;lane++){
      if(!score[lane] || !coveredHit(p,bar,lane,i,swing,notes,form,dir,harmony,groove)) continue;
      covered ||= [false,false];
      covered[lane] = true;
      level[lane] = 0;
    }
    const echoSend = i === 6 && level[0] > 0 && (echoMode === 'centre' || echoMode === 'pingpong');
    // Gate units for the synth and frozen takes are multiples of this step.
    // Keep ticks too so a held note can be retimed at a tempo boundary.
    const keptPulse = p.kept?.[bar+'/0/'+i], keptBass = p.kept?.[bar+'/1/'+i];
    const keptBar = p.kept?.[bar+'/2/0'];
    const pulseGate = lengths?.[0] ? TE.ticksToSeconds(lengths[0], bpm) / stepTime : keptPulse?.gate ?? hook.gate;
    const bassGate = lengths?.[1] ? TE.ticksToSeconds(lengths[1], bpm) / stepTime : keptBass?.gate ?? bassPart.gate;

    // Harmonic pitch shift overrides for Pulse (lane 0) and Bass (lane 1)
    const pShift = getPitchShift(p, bar, 0, i);
    let pulsePitch = MN.pitch(harmony, hook, i, dir, { shift: pShift, levelEdited: p.edits[bar + '/0/' + i] !== undefined });
    if (keptPulse) {
      // A variation starts from the realized MIDI pitch. Score edits then
      // transpose it along this chord's hook ladder, including octave carry.
      const idx = harmony.hook.findIndex(m => (keptPulse.midi - m) % 12 === 0);
      pulsePitch = !pShift ? keptPulse.midi : clamp(idx < 0 ? keptPulse.midi + pShift :
        P.hook(harmony,idx+pShift,keptPulse.midi-harmony.hook[idx]),36,108);
    }
    let melodyMeta = null;
    if (hookMode === 'learned' && opts?.melody && score[0] > 0) {
      pulsePitch = opts.melody.midi;
      melodyMeta = { cause: opts.melody.cause, writtenMidi: opts.melody.writtenMidi, slot: opts.melody.slot };
    }

    const bShift = getPitchShift(p, bar, 1, i);
    const bassPitch = keptBass ? clamp(P.bass(keptBass.midi,bShift),12,72) : P.bass(bassPart.note, bShift);

    // Canonical cable patchbay evaluation
    let outCutoff = 1500;
    let outPan = 0;
    let outReverb = clamp(p.reverb ?? 0.24, 0, 1);
    let outWarmth = clamp(p.warmth ?? 0.18, 0, 1);
    let outPadDuck = clamp(p.padDuck ?? 0.42, 0, 0.85);
    let liftOdds = liftBase(p);

    if (!p.bypass && Array.isArray(p.routes) && p.routes.length > 0) {
      const ctx = { signals: opts?.signals, motionTick, scoreTick:bar*16+i, phase, surprise: opts?.surprise,
        chordChange: opts?.chordChange, sourceCache: opts?.sourceCache ?? Object.create(null) };
      let cOct = 0, pSum = 0, rSum = 0, wSum = 0, dSum = 0, lSum = 0;
      for (const cable of p.routes) {
        if (!cable || cable.bypass || !Object.hasOwn(patchTargets, cable.target)) continue;
        const bip = cablePush(p, cable, ctx);
        if (bip === null) continue;
        const cDepth = clamp(cable.depth ?? 1, 0, 1);
        // Lift is odds with no lower side: a push below rest adds nothing.
        if (cable.target === 'lift') lSum += Math.max(0, bip) * cDepth;
        else if (cable.target === 'cutoff') cOct += bip * 1.25 * cDepth;
        else if (cable.target === 'pan') pSum += bip * 0.8 * cDepth;
        else if (cable.target === 'reverb') rSum += bip * 0.45 * cDepth;
        else if (cable.target === 'warmth') wSum += bip * 0.45 * cDepth;
        else if (cable.target === 'padDuck') dSum += bip * 0.40 * cDepth;
      }
      outCutoff = 1500 * 2 ** clamp(cOct, -2.2, 2.2);
      outPan = clamp(pSum, -0.95, 0.95);
      outReverb = clamp(outReverb + rSum, 0, 1);
      outWarmth = clamp(outWarmth + wSum, 0, 1);
      outPadDuck = clamp(outPadDuck + dSum, 0, 0.85);
      liftOdds = clamp(liftOdds + clamp(lSum, 0, 1) * liftCeiling(p), 0, 1);
    }

    // A kept pickup is now written into the triplet row. Do not draw a new
    // pickup over a fixed performance. A live Lift cable or a new fader
    // setting can still add hits to the unoccupied slots.
    if (keptBar && keptBar.base === liftBase(p) && !p.routes.some(c =>
      c.target === 'lift' && !c.bypass && p.fixedPushes?.[c.id]?.source !== c.source)) liftOdds = 0;

    // Triplet shaker hits heard in this sixteenth (Groove), with the heart
    // lift's pickup if this bar drew one. A solo silences the shaker.
    const lifted = !!opts?.lift && !ending;
    const triplets = soloing ? [] : GN.triplets(tripletBar(p, bar), i, swing, bpm, lifted);

    const padBloom = i === 0 && keptBar ? keptBar.bloom : HN.bloom(p.progression, bar, i, chord);
    const hasEdit = lanes.some((_, k) => p.edits[bar + '/' + k + '/' + i] !== undefined)
      || pShift !== 0 || bShift !== 0;

    const ev = {
      version: 3,
      i,
      bar,
      chord,
      groove,
      swing,
      voices: V.cloneVoices(p.voices),
      padDuck: outPadDuck,
      padBloom,
      reverb: outReverb,
      warmth: outWarmth,
      time: stepTime,
      score,
      level,
      pulse: pulsePitch,
      gate: pulseGate,
      bass: bassPitch,
      bassGate,
      pad: [...pad],
      phase,
      bypass: !!p.bypass,
      variation: useVariation,
      hookMode,
      tail: 'original',
      echoMode,
      echoSend,
      echoDelay,
      bpm,
      triplets,
      liftOdds,
      lift: lifted,
      snareEcho: groove === 'dub' && level[4] === 2,
      cutoff: outCutoff,
      pan: outPan,
      edited: hasEdit,
      ending,
      fill: (ending || form.fill) && i >= 14,
    };
    if (lengths?.some(Boolean)) { ev.lengths = lengths; ev.edited = true; }
    if (covered) ev.covered = covered;
    if (i===0 && keptBar?.reset) ev.resetLengths = true;
    if (melodyMeta) ev.melody = melodyMeta;
    if (gains) ev.gains = gains;
    // Free notes starting in this step's swung window, offset from its onset in
    // seconds. Swing never moves them; mute and solo apply. Only steps that
    // have some carry the field, so every other event is unchanged.
    if (notes.length) {
      const [from, to] = TE.stepWindow(i, swing);
      const onset = TE.stepOnsetTicks(i, swing);
      const free = [];
      for (const n of notes) {
        if (n.tick < from || n.tick >= to || p.mute[n.lane] || (soloing && !p.solo[n.lane])) continue;
        free.push({ lane: n.lane, midi: n.midi, offset: TE.ticksToSeconds(n.tick - onset, bpm),
          duration: TE.ticksToSeconds(n.length, bpm), velocity: n.velocity,
          ...(n.timed ? { ticks: n.length } : {}) });
      }
      if (free.length) ev.free = free;
    }
    return ev;
  }

  // Materialize the selected occurrences in chronological order, one
  // independent score bar each. Opening this copy never mutates the source.
  function keepVariation(project, occurrences, fixedCableIds = []) {
    if (!Array.isArray(occurrences) || occurrences.length < 1 || occurrences.length > 8 ||
      occurrences.some(o => !Array.isArray(o?.events) || o.events.length !== 16 ||
        o.events.some((e,i) => !e || e.i !== i || e.bar !== o.bar))) throw Error('Choose one to eight complete bars.');
    const p = structuredClone(project);
    syncRouteSeq(p,project._routeSeq);
    syncNoteSeq(p,project._noteSeq);
    p.kept ||= {};
    p.hookMode = 'original';
    p.variation = false;
    p.chain.holds = {};
    p.chain.pins = {};
    p.chain.rerolls = {};
    const first = occurrences[0].events[0];
    p.bpm = first.bpm;
    p.swing = first.swing;
    p.voices = V.cloneVoices(first.voices);
    p.echoMode = first.echoMode;
    p.mute.fill(false);
    p.solo.fill(false);
    delete p.fixedPushes;
    for (const id of new Set(fixedCableIds)) {
      const cable = p.routes.find(c => c.id === id);
      if (!cable) throw Error('Unknown cable: '+id);
      const values = occurrences.flatMap(o => o.events.map((e,i) => {
        const value = (o.pushes?.[i] ?? e.pushes)?.[id];
        if (value === undefined) throw Error('Missing capture for cable '+id+'. Choose Live or capture those bars again.');
        return value;
      }));
      p.fixedPushes ||= {};
      p.fixedPushes[id] = {source:cable.source, inverted:cable.shaper==='invert' && invertible(cable.source,cable.target), values};
    }
    for (const [bar,occurrence] of occurrences.entries()) {
      const events = occurrence.events;
      const down = events[0];
      if (members(p,bar).length>1) separateBar(p,bar);
      resetBar(p,bar);
      delete p.freeNotes[bar];
      p.progression[bar] = down.chord;
      p.kept[bar+'/2/0'] = {bloom:!!down.padBloom, reset:!!down.resetLengths, base:liftBase(p)};
      for(const [lane,gain] of (down.gains || []).entries()) setBarVolume(p,bar,lane,20*Math.log10(gain));
      for (const e of events) {
        const i=e.i;
        for(let lane=0;lane<6;lane++) {
          const key=bar+'/'+lane+'/'+i;
          // A covered hit is still a written note. Shortening its predecessor
          // in the copy must reveal the hit again.
          const level=e.covered?.[lane] ? e.score[lane] : e.level[lane];
          p.edits[key]=level;
          if(e.lengths?.[lane]) p.lengths[key]=e.lengths[lane];
          if(lane<2 && level) p.kept[key]={midi:lane===0?e.pulse:e.bass,gate:lane===0?e.gate:e.bassGate};
        }
        for(const h of e.triplets || []) p.triplets[bar+'/'+h.index]=h.level;
        for(const note of e.free || []) {
          const tick=Math.round(TE.stepOnsetTicks(i,e.swing)+note.offset*e.bpm*TE.TPQ/60);
          const length=note.ticks ?? Math.round(note.duration*e.bpm*TE.TPQ/60);
          if(!addFreeNote(p,bar,{lane:note.lane,tick,midi:note.midi,length,velocity:note.velocity,timed:!!note.ticks}))
            throw Error('Too many free notes in captured bar '+(bar+1)+'.');
        }
      }
      // Coverage is computed before mute and solo. If the original covering
      // note was muted too, its hidden style hit must not reappear on Keep.
      for (const e of events) if (e.covered) {
        const resolved = step(p,bar*16+e.i);
        for (const lane of [0,1]) if (e.covered[lane] && resolved.level[lane]) {
          const key=bar+'/'+lane+'/'+e.i;
          p.edits[key]=0;
          delete p.kept[key];
        }
      }
    }
    return p;
  }

  function arrangementPreview(p) {
    const barsOut = [];
    const primarySource = Array.isArray(p.routes) && p.routes.length ? p.routes[0].source : 'wave';
    for (let bar = 0; bar < 8; bar++) {
      const notes = [], controls = [];
      for (let i = 0; i < 16; i++) {
        const tick = bar * 16 + i;
        const baseEv = step(p, tick, p.progression[bar], tick);
        if (baseEv.score[0] > 0 && !baseEv.covered?.[0]) notes.push({ i, midi: baseEv.pulse, accent: baseEv.score[0], gate: baseEv.lengths?.[0] ? baseEv.lengths[0] / 24 : baseEv.gate });
        controls.push(sourceValue(p, primarySource, { motionTick: tick, phase: baseEv.phase }));
      }
      barsOut.push({ bar, chord: p.progression[bar], notes, varNotes: [], controls });
    }
    return { bars: barsOut };
  }

  function cloneChain(ch) {
    const def = setup().chain;
    const c = ch || def;
    const holds = {};
    for (const [k, v] of Object.entries(c.holds || {})) {
      holds[k] = { revision: v.revision, pitches: [...v.pitches] };
    }
    return {
      scope: c.scope ?? def.scope,
      redraw: c.redraw ?? def.redraw,
      spread: c.spread ?? def.spread,
      leap: c.leap ?? def.leap,
      memory: c.memory ?? def.memory,
      seed: c.seed ?? def.seed,
      pins: { ...(c.pins || {}) },
      holds,
      rerolls: { ...(c.rerolls || {}) },
    };
  }

  function cloneFreeNotes(raw) {
    const out = {};
    for (const [bar, list] of Object.entries(raw || {})) {
      if (Array.isArray(list) && list.length) {
        out[bar] = list.map(n => ({ ...n }));
      }
    }
    return out;
  }

  // The graph and
  // file reader share the same port owners. Reject an unknown instance
  // instead of silently redirecting its cables to the first of its kind.
  const inputPorts = Object.freeze({
    melody: Object.freeze(['cutoff', 'pan', 'redraw', 'spread', 'leap']),
    harmony: Object.freeze(['padDuck']), groove: Object.freeze(['lift']),
    stereoOut: Object.freeze(['reverb', 'warmth']),
  });
  const outputPorts = Object.freeze({
    inputs: Object.freeze(['eeg', 'heart', 'arousal']), inputs2: Object.freeze(['eeg2', 'heart2']),
    melody: Object.freeze(['markov']), groove: Object.freeze(['beat']), harmony: Object.freeze(['chord']),
    ...Object.fromEntries(copies.map(id => [id, Object.freeze([id])])),
    wave: Object.freeze(['wave']), manual: Object.freeze(['manual']), sampleHold: Object.freeze(['sampleHold']),
  });
  const owners = ports => Object.fromEntries(Object.entries(ports).flatMap(([id, names]) => names.map(key => [key, id])));
  const sourceIds = owners(outputPorts), targetIds = owners(inputPorts);
  const baseModules = ['inputs', 'melody', 'wave', 'manual', 'sampleHold', 'harmony', 'groove', 'stereoOut'];
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  function rackModules(sources, secondary) {
    const ids = [...baseModules, ...copies.filter(id => Object.hasOwn(sources,id))];
    if (secondary) ids.push('inputs2');
    return ids.map(id => ({id, type:instanceType(id)}));
  }
  function rackSlots(secondary, arousal) {
    const metrics = {eeg:'engagement-ratio.v1', heart:'heart-lift.v1'};
    if (arousal) metrics.arousal = 'arousal-ratio.v1';
    const slots = [{id:'body', moduleId:'inputs', metrics}];
    if (secondary) slots.push({id:'body2', moduleId:'inputs2',
      metrics:{eeg2:'engagement-ratio.v1', heart2:'heart-lift.v1'}});
    return slots;
  }
  function validateRack(src, routes) {
    // Original v5 files had one input slot and no Arousal metric.
    const secondary = src.modules?.some?.(m => m?.id === 'inputs2') === true;
    const modules = rackModules(src.sources,secondary);
    if (!Array.isArray(src.modules) || src.modules.length !== modules.length ||
      !modules.every(known => src.modules.some(m => record(m) && known.id === m.id && known.type === m.type))) {
      throw new Error('Invalid or unsupported project modules.');
    }
    const slots = rackSlots(secondary, src.inputSlots?.[0]?.metrics?.arousal !== undefined);
    if (!Array.isArray(src.inputSlots) || src.inputSlots.length !== slots.length ||
        !slots.every((expected, i) => {
          const slot = src.inputSlots[i];
          return record(slot) && slot.id === expected.id && slot.moduleId === expected.moduleId &&
            record(slot.metrics) && Object.keys(slot.metrics).length === Object.keys(expected.metrics).length &&
            Object.entries(expected.metrics).every(([k,v]) => slot.metrics[k] === v);
        }) || (!secondary && src.recording2 !== undefined)) {
      throw new Error('Invalid or unsupported project inputSlots or metrics.');
    }
    for (const [i, route] of routes.entries()) {
      const cable = src.routes[i];
      if (cable.sourceId !== sourceIds[route.source] || cable.targetId !== targetIds[route.target] ||
          !modules.some(m => m.id === cable.sourceId) ||
          (route.source === 'arousal' && !slots[0].metrics.arousal)) {
        throw new Error('Invalid patchbay cable endpoint: ' + route.id);
      }
    }
  }
  function waveSettings(raw,id) {
    if (!record(raw) || !WAVE_SHAPES.includes(raw.shape) || ![1,2,4].includes(raw.periodBars) ||
        (raw.phase !== undefined && (!Number.isFinite(raw.phase) || raw.phase < 0 || raw.phase > 1)))
      throw Error('Invalid project field: sources.' + id);
    return {shape:raw.shape, periodBars:raw.periodBars, ...(raw.phase !== undefined ? {phase:raw.phase} : {})};
  }
  function copySettings(sources) {
    const settings = {};
    for (const id of copies) {
      if (!Object.hasOwn(sources,id)) continue;
      const type = instanceType(id), raw = sources[id];
      if (type === 'wave') settings[id] = waveSettings(raw,id);
      else if (type === 'manual' && record(raw) && Number.isFinite(raw.value) && raw.value >= 0 && raw.value <= 1)
        settings[id] = {value:raw.value};
      else if (type === 'sampleHold' && record(raw) && Number.isInteger(raw.seed) && raw.seed > 0 && raw.seed <= 4294967295)
        settings[id] = {seed:raw.seed};
      else throw Error('Invalid project field: sources.' + id);
    }
    return settings;
  }
  function secondarySettings(raw) {
    if (!record(raw) || !['frontal','contact','AF7','AF8','TP9','TP10'].includes(raw.channel))
      throw Error('Invalid recording2 channel.');
    return {...recordingSettings(raw), channel:raw.channel};
  }
  function lengthSettings(raw) {
    if (!record(raw)) throw new Error('Invalid project field: lengths');
    const result = {};
    for (const [key, ticks] of Object.entries(raw)) {
      if (!/^[0-7]\/[0-2]\/([0-9]|1[0-5])$/.test(key) || !Number.isInteger(ticks) || ticks < 1 || ticks > 384) {
        throw new Error('Invalid project field: lengths (' + key + ')');
      }
      result[key] = ticks;
    }
    return result;
  }
  // Only the exceptions that the style cannot express survive Keep.
  // Whitelist each value on both read and write. Never serialize a capture
  // record, device metadata or sensor buffers into a project.
  function keptSettings(raw) {
    if (!record(raw)) throw Error('Invalid kept score.');
    const clean = {};
    for (const [key,n] of Object.entries(raw)) {
      if (!record(n)) throw Error('Invalid kept note.');
      if (/^[0-7]\/2\/0$/.test(key)) {
        if (typeof n.bloom !== 'boolean' || typeof n.reset !== 'boolean' ||
            !Number.isFinite(n.base) || n.base<0 || n.base>1) throw Error('Invalid kept bar.');
        clean[key] = {bloom:n.bloom,reset:n.reset,base:n.base};
        continue;
      }
      const match = /^[0-7]\/([01])\/([0-9]|1[0-5])$/.exec(key);
      if (!match || !Number.isInteger(n.midi) ||
          (match[1] === '0' ? n.midi<36 || n.midi>108 : n.midi<12 || n.midi>72) ||
          !Number.isFinite(n.gate) || n.gate<=0 || n.gate>32) throw Error('Invalid kept note '+key+'.');
      clean[key]={midi:n.midi,gate:n.gate};
    }
    return clean;
  }

  function fixedSettings(raw, routes, writing=false) {
    if (!record(raw)) throw Error('Invalid fixed cable settings.');
    const clean = {};
    for (const [id,track] of Object.entries(raw)) {
      const route = routes.find(c=>c.id===id);
      // A deleted or reconnected cable leaves its old values available for
      // Undo in memory only. Do not export them.
      if (writing && (!route || route.source!==track?.source)) continue;
      if (!route || !record(track) || route.source!==track.source ||
          typeof track.inverted!=='boolean' || !Array.isArray(track.values) ||
          !track.values.length || track.values.length>128 || track.values.length%16 ||
          !track.values.every(v=>v===null || (Number.isFinite(v) && Math.abs(v)<=1)))
        throw Error('Invalid fixed cable '+id+'.');
      clean[id] = {source:track.source,inverted:track.inverted,values:[...track.values]};
    }
    return clean;
  }

  function recordingSettings(raw) {
    if (!record(raw) || !Number.isFinite(raw.startSec) || raw.startSec < 0 ||
      typeof raw.loop !== 'boolean' || typeof raw.restart !== 'boolean') {
      throw new Error('Invalid project field: recordingSettings');
    }
    // Never write source identity, filenames, sample buffers or the running cursor.
    return { startSec: raw.startSec, loop: raw.loop, restart: raw.restart };
  }

  function serializeProject(p, name = 'Untitled loop') {
    const cleanName = String(name || 'Untitled loop').trim().slice(0, 60) || 'Untitled loop';
    const defSources = setup().sources;
    const src = p.sources || defSources;
    const payload = {
      format: '6ense-daw',
      version: 5,
      name: cleanName,
      savedAt: new Date().toISOString(), // purity-ok: file metadata, never music
      project: {
        bpm: p.bpm,
        volume: p.volume,
        palette: p.palette,
        groove: p.groove,
        swing: p.swing,
        padDuck: p.padDuck,
        reverb: p.reverb,
        warmth: p.warmth,
        progression: [...p.progression],
        variation: !!p.variation,
        hookMode: p.hookMode,
        echoMode: p.echoMode,
        groups: [...p.groups],
        bypass: !!p.bypass,
        mute: [...p.mute],
        solo: [...p.solo],
        edits: { ...(p.edits || {}) },
        pitches: { ...(p.pitches || {}) },
        lengths: lengthSettings(p.lengths ?? {}),
        ...(p.kept ? {kept:keptSettings(p.kept)} : {}),
        ...(p.fixedPushes ? {fixedPushes:fixedSettings(p.fixedPushes,p.routes,true)} : {}),
        modules: rackModules(src,true),
        inputSlots: rackSlots(true,true),
        ...(p.recording2 !== undefined ? { recording2: secondarySettings(p.recording2) } : {}),
        ...(p.recordingSettings !== undefined ? { recordingSettings: recordingSettings(p.recordingSettings) } : {}),
        triplets: { ...(p.triplets || {}) },
        volumes: { ...(p.volumes || {}) },
        freeNotes: cloneFreeNotes(p.freeNotes),
        ...(Math.max(p._noteSeq || 0, maxNoteNum(p.freeNotes)) > 0 ? { noteSeq: Math.max(p._noteSeq || 0, maxNoteNum(p.freeNotes)) } : {}),
        voices: V.validateVoices(p.voices || V.DEFAULT_VOICES),
        sources: {
          ...copySettings(src),
          wave: waveSettings(src.wave ?? defSources.wave,'wave'),
          manual: { value: src.manual?.value ?? 0.5 },
          sampleHold: { seed: src.sampleHold?.seed ?? 612 },
          eeg: { mode: src.eeg?.mode || 'sim', channel: src.eeg?.channel },
        },
        liftSeed: p.liftSeed ?? 612,
        liftBase: liftBase(p),
        ...(Number.isFinite(p.liftCeiling) ? { liftCeiling: liftCeiling(p) } : {}),
        routeSeq: Math.max(p._routeSeq || 0, maxRouteNum(p.routes)),
        routes: Array.isArray(p.routes) ? p.routes.map((r, idx) => ({
          id: r.id || ('r' + (idx + 1)),
          sourceId: sourceIds[r.source], source: r.source,
          targetId: targetIds[r.target], target: r.target,
          depth: r.depth,
          shaper: r.shaper || 'direct',
          bypass: !!r.bypass,
        })) : [],
        chain: cloneChain(p.chain),
        layout: normalizeLayout(p.layout),
      },
    };
    return JSON.stringify(payload, null, 2);
  }

  function deserializeProject(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      if (projectFileBytes(raw) > PROJECT_MAX_BYTES) throw new Error('Project file is larger than 512 KB.');
      try { data = JSON.parse(raw); }
      catch { throw new Error('Invalid JSON project file.'); }
    }
    if (data?.format === '6ense-daw' && Number.isInteger(data.version)) {
      if (data.version > 5) {
        throw new Error(`Project format version ${data.version} needs a newer Chain of Loops. Open it in a version of the desk that supports this file.`);
      }
      if (data.version >= 1 && data.version <= 3) {
        throw new Error(`This file was made with an older Chain of Loops (version ${data.version}). This desk opens versions 4 and 5.`);
      }
    }
    if (!data || data.format !== '6ense-daw' || ![4, 5].includes(data.version) || !data.project || typeof data.project !== 'object' || Array.isArray(data.project)) {
      throw new Error('Unsupported 6ense-daw project format.');
    }
    const src = data.project;
    const out = setup();
    const numIn = (val, min, max, label) => {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
        throw new Error(`Invalid project field: ${label}`);
      }
      return val;
    };
    out.bpm = Math.round(numIn(src.bpm, 55, 195, 'bpm'));
    out.volume = src.volume !== undefined ? numIn(src.volume, 0, 1, 'volume') : out.volume;
    out.swing = numIn(src.swing ?? 0, 0, 0.25, 'swing');
    out.reverb = numIn(src.reverb ?? 0.24, 0, 1, 'reverb');
    out.warmth = numIn(src.warmth ?? 0.18, 0, 1, 'warmth');
    out.padDuck = numIn(src.padDuck ?? 0.42, 0, 0.85, 'padDuck');

    if (!['afterimage', 'dub', 'garage', 'motorik', 'ambient'].includes(src.groove)) {
      throw new Error('Invalid groove template.');
    }
    out.groove = src.groove;
    if (!['original', 'variation', 'learned'].includes(src.hookMode)) {
      throw new Error('Invalid hookMode.');
    }
    out.hookMode = src.hookMode;
    out.variation = out.hookMode === 'variation';
    if (!['off', 'centre', 'pingpong'].includes(src.echoMode)) throw new Error('Invalid echoMode.');
    out.echoMode = src.echoMode;
    if (src.palette && Object.hasOwn(palettes, src.palette)) out.palette = src.palette;

    if (!Array.isArray(src.progression) || src.progression.length !== 8 || !src.progression.every(c => Object.hasOwn(chords, c))) {
      throw new Error('Invalid 8-bar chord progression.');
    }
    out.progression = [...src.progression];

    if (!Array.isArray(src.groups) || src.groups.length !== 8 || !src.groups.every(g => Number.isInteger(g) && g >= 0)) {
      throw new Error('Invalid bar link groups.');
    }
    out.groups = [...src.groups];
    out.bypass = !!src.bypass;
    if (Array.isArray(src.mute) && src.mute.length === lanes.length) out.mute = src.mute.map(Boolean);
    if (Array.isArray(src.solo) && src.solo.length === lanes.length) out.solo = src.solo.map(Boolean);

    out.voices = V.validateVoices(src.voices);

    if (!src.sources || typeof src.sources !== 'object' || Array.isArray(src.sources)) {
      throw new Error('Invalid project field: sources');
    }
    const sm = src.sources.manual;
    if (!sm || typeof sm !== 'object' || Array.isArray(sm)) {
      throw new Error('Invalid project field: sources.manual');
    }
    const manualVal = numIn(sm.value, 0, 1, 'sources.manual.value');
    const ss = src.sources.sampleHold;
    if (!ss || typeof ss !== 'object' || Array.isArray(ss) ||
      !Number.isInteger(ss.seed) || ss.seed < 1 || ss.seed > 4294967295) {
      throw new Error('Invalid project field: sources.sampleHold.seed');
    }
    const se = src.sources.eeg;
    if (!se || typeof se !== 'object' || Array.isArray(se) || !['sim', 'af7', 'recording', 'live'].includes(se.mode)) {
      throw new Error('Invalid project field: sources.eeg.mode');
    }
    if (se.channel !== undefined && !['frontal', 'contact', 'AF7', 'AF8', 'TP9', 'TP10'].includes(se.channel)) {
      throw new Error('Invalid project field: sources.eeg.channel');
    }
    out.sources = {
      wave: waveSettings(src.sources.wave,'wave'),
      manual: { value: manualVal },
      sampleHold: { seed: ss.seed },
      eeg: se.channel ? { mode: se.mode, channel: se.channel } : { mode: se.mode },
    };

    const liftSeed = src.liftSeed === undefined ? 612 : src.liftSeed;
    if (!Number.isInteger(liftSeed) || liftSeed < 1 || liftSeed > 4294967295) {
      throw new Error('Invalid project field: liftSeed');
    }
    out.liftSeed = liftSeed;

    out.edits = {};
    if (src.edits && typeof src.edits === 'object') {
      for (const [k, v] of Object.entries(src.edits)) {
        if (!/^[0-7]\/[0-5]\/([0-9]|1[0-5])$/.test(k) || !Number.isInteger(v) || v < 0 || v > 2) {
          throw new Error(`Invalid step edit ${k}`);
        }
        out.edits[k] = v;
      }
    }
    out.pitches = {};
    if (src.pitches && typeof src.pitches === 'object') {
      for (const [k, v] of Object.entries(src.pitches)) {
        if (!/^[0-7]\/[01]\/([0-9]|1[0-5])$/.test(k) || !Number.isInteger(v) || v < -4 || v > 8) {
          throw new Error(`Invalid pitch edit ${k}`);
        }
        if (v !== 0) out.pitches[k] = v;
      }
    }
    out.triplets = {};
    if (src.triplets && typeof src.triplets === 'object') {
      for (const [k, v] of Object.entries(src.triplets)) {
        if (!/^[0-7]\/([0-9]|1[01])$/.test(k) || !Number.isInteger(v) || v < 0 || v > 2) {
          throw new Error(`Invalid triplet edit ${k}`);
        }
        if (v !== 0) out.triplets[k] = v;
      }
    }
    out.routes = normalizeRoutes(data.version === 4 && src.routes === undefined ? [] : src.routes);
    out.lengths = {};
    if (data.version === 5) {
      validateRack(src, out.routes);
      Object.assign(out.sources,copySettings(src.sources));
      if (src.recording2 !== undefined) out.recording2 = secondarySettings(src.recording2);
      out.lengths = lengthSettings(src.lengths);
      if (src.kept !== undefined) out.kept = keptSettings(src.kept);
      if (src.fixedPushes !== undefined) out.fixedPushes = fixedSettings(src.fixedPushes,out.routes);
      if (src.recordingSettings !== undefined) out.recordingSettings = recordingSettings(src.recordingSettings);
    }
    // W4: liftBase is optional (absent = 0). A file without it was saved before
    // W4; if it has a lift cable it keeps the old 40% scaling through liftCeiling.
    out.liftBase = src.liftBase === undefined ? 0 : numIn(src.liftBase, 0, 1, 'liftBase');
    if (src.liftCeiling !== undefined) out.liftCeiling = numIn(src.liftCeiling, 0, 1, 'liftCeiling');
    else if (src.liftBase === undefined && out.routes.some(r => r.target === 'lift')) out.liftCeiling = LIFT_MAX_ODDS;
    if (src.chain !== undefined) {
      if (!src.chain || typeof src.chain !== 'object' || Array.isArray(src.chain)) {
        throw new Error('Invalid project field: chain');
      }
      const c = src.chain;
      const { scope = 'whole', redraw = 0.5, spread = 1, leap = 0, memory = 1, seed = 612 } = c;
      if (!['whole', 'replies'].includes(scope)) throw new Error('Invalid project field: chain.scope');
      numIn(redraw, 0, 1, 'chain.redraw');
      numIn(spread, 0.5, 4, 'chain.spread');
      numIn(leap, -2, 2, 'chain.leap');
      if (![0, 1, 2, '1+2R'].includes(memory)) throw new Error('Invalid project field: chain.memory');
      if (!Number.isInteger(seed) || seed < 1 || seed > 4294967295) {
        throw new Error('Invalid project field: chain.seed');
      }
      const pins = {};
      if (c.pins !== undefined) {
        if (!c.pins || typeof c.pins !== 'object' || Array.isArray(c.pins)) {
          throw new Error('Invalid project field: chain.pins');
        }
        for (const [k, v] of Object.entries(c.pins)) {
          if (!/^[0-7]\/([0-9]|1[0-5])$/.test(k) || v !== true) {
            throw new Error(`Invalid project field: chain.pins (${k})`);
          }
          pins[k] = true;
        }
      }
      const holds = {};
      if (c.holds !== undefined) {
        if (!c.holds || typeof c.holds !== 'object' || Array.isArray(c.holds)) {
          throw new Error('Invalid project field: chain.holds');
        }
        for (const [k, v] of Object.entries(c.holds)) {
          if (!/^[0-7]$/.test(k) || !v || typeof v !== 'object' || Array.isArray(v) ||
            typeof v.revision !== 'string' || !Array.isArray(v.pitches) || v.pitches.length !== 16 ||
            !v.pitches.every(m => m === null || (Number.isInteger(m) && m >= 36 && m <= 108))) {
            throw new Error(`Invalid project field: chain.holds (${k})`);
          }
          holds[k] = { revision: v.revision, pitches: [...v.pitches] };
        }
      }
      const rerolls = {};
      if (c.rerolls !== undefined) {
        if (!c.rerolls || typeof c.rerolls !== 'object' || Array.isArray(c.rerolls)) {
          throw new Error('Invalid project field: chain.rerolls');
        }
        for (const [k, v] of Object.entries(c.rerolls)) {
          if (!/^[0-7]$/.test(k) || !Number.isInteger(v) || v < 1 || v > 1000000) {
            throw new Error(`Invalid project field: chain.rerolls (${k})`);
          }
          rerolls[k] = v;
        }
      }
      out.chain = { scope, redraw, spread, leap, memory, seed, pins, holds, rerolls };
    }
    if (src.volumes !== undefined) {
      if (!src.volumes || typeof src.volumes !== 'object' || Array.isArray(src.volumes)) {
        throw new Error('Invalid project field: volumes');
      }
      for (const [k, v] of Object.entries(src.volumes)) {
        if (!/^[0-7]\/[0-6]$/.test(k) || !Number.isInteger(v) || v < -24 || v > 6 || v === 0) {
          throw new Error(`Invalid project field: volumes (${k})`);
        }
        out.volumes[k] = v;
      }
    }
    if (src.freeNotes !== undefined) {
      if (!src.freeNotes || typeof src.freeNotes !== 'object' || Array.isArray(src.freeNotes)) {
        throw new Error('Invalid project field: freeNotes');
      }
      const seenNoteIds = new Set();
      for (const [barKey, list] of Object.entries(src.freeNotes)) {
        if (!/^[0-7]$/.test(barKey) || !Array.isArray(list) || list.length > 64) {
          throw new Error(`Invalid project field: freeNotes (${barKey})`);
        }
        const clean = [];
        for (const n of list) {
          if (!n || typeof n !== 'object' || Array.isArray(n) ||
            typeof n.id !== 'string' || !/^n[1-9][0-9]*$/.test(n.id) || seenNoteIds.has(n.id) ||
            (n.lane !== 0 && n.lane !== 1) ||
            !Number.isInteger(n.tick) || n.tick < 0 || n.tick > 383 ||
            (data.version === 5 && n.timed !== undefined && typeof n.timed !== 'boolean') ||
            !Number.isInteger(n.length) || n.length < 1 || n.length > 3072 ||
            !Number.isInteger(n.velocity) || n.velocity < 1 || n.velocity > 127) {
            throw new Error(`Invalid project field: freeNotes (${barKey})`);
          }
          const [lo, hi] = n.lane === 0 ? P.RANGES.pulse : P.RANGES.bass;
          if (!Number.isInteger(n.midi) || n.midi < lo || n.midi > hi) {
            throw new Error(`Invalid project field: freeNotes (${barKey})`);
          }
          seenNoteIds.add(n.id);
          clean.push({ id: n.id, lane: n.lane, tick: n.tick, midi: n.midi, length: n.length, velocity: n.velocity,
            ...(data.version === 5 && n.timed ? { timed: true } : {}) });
        }
        if (clean.length) out.freeNotes[barKey] = clean;
      }
    }
    out.layout = normalizeLayout(src.layout);
    validateInstances(out);
    const noteSeq = src.noteSeq === undefined ? 0 : src.noteSeq;
    if (!Number.isSafeInteger(noteSeq) || noteSeq < 0) throw new Error('Invalid project field: noteSeq');
    syncNoteSeq(out, noteSeq);
    // Linked bars share their free notes, so a linked group also holds at most 64.
    for (let b = 0; b < 8; b++) {
      if (freeNotesOf(out, b).length > FREE_PER_BAR) throw new Error(`Invalid project field: freeNotes (${b})`);
    }
    const seq = src.routeSeq === undefined ? 0 : src.routeSeq;
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Invalid project field: routeSeq');
    syncRouteSeq(out, seq);
    const name = String(data.name || 'Imported loop').trim().slice(0, 60) || 'Imported loop';
    return { name, project: out };
  }

  return {
    lanes,
    chords,
    palettes,
    pulseVoices,
    padStyles,
    patchSources, sourceKeys, instanceType, MAX_OPTIONAL, optionalIds, optionalCount, validateInstances,
    patchSourceShapes,
    NOT_INVERTIBLE_REASON,
    invertible,
    sourceAvailable,
    cablePush,
    patchShapers,
    patchTargets,
    WAVE_SHAPES,
    DEFAULT_LAYOUT,
    LIFT_MAX_ODDS,
    LIFT_FIGURE,
    liftBase,
    liftCeiling,
    liftActive,
    liftAddedHits,
    liftFigureHits,
    setup,
    applyPalette,
    sourceValue,
    capturePushes,
    keepVariation,
    step,
    note,
    wave,
    waveShape,
    normalizeLayout,
    syncRouteSeq,
    nextRouteId,
    FREE_PER_BAR,
    freeNotesOf,
    findFreeNote,
    addFreeNote,
    updateFreeNote,
    removeFreeNote,
    installProject,
    PROJECT_MAX_BYTES,
    MAX_ROUTES,
    projectFileBytes,
    nextNoteId,
    normalizeRoutes,
    members,
    setChord,
    setLevel,
    getLength,
    setLength,
    getPitchShift,
    setPitch,
    setTriplet,
    tripletBar,
    getBarVolume,
    setBarVolume,
    linkBar,
    separateBar,
    resetBar,
    rotateBar,
    copyBarTo,
    euclideanPattern,
    applyEuclidean,
    nextRng,
    createLiftState,
    advanceLift,
    barRandom,
    arrangementPreview,
    inputPorts, outputPorts,
    serializeProject,
    deserializeProject,
  };
})();
if(typeof module!=='undefined')module.exports=Groove;
