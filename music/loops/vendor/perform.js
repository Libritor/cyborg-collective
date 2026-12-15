'use strict';
// W1 · one execution path. The live scheduler (desk/scheduler.js), the offline
// render (tools/render-check.js), the test driver (tests/helpers/drive.cjs)
// and the deterministic session harness (tests/helpers/session.cjs) all turn
// a musical position, a project, an input frame and the performance state
// into resolved events through performStep(). Callers keep only what is
// theirs: sound output, logging, the desk's bar navigation and its views.
// Pure: no clock, storage, DOM or timers. The engines can be passed in, so the
// offline render can drive an older engine kept as a reference.
const Perform = (() => {
  // Classic scripts declare the engines as global bindings; Node requires them.
  const req = file => (typeof require === 'function' ? require(file) : null);
  const defaultEngines = () => ({
    G: typeof Groove !== 'undefined' ? Groove : req('./groove-engine.js'),
    T: typeof TimingEngine !== 'undefined' ? TimingEngine : req('./timing-engine.js'),
    CE: typeof ChainEngine !== 'undefined' ? ChainEngine : req('./chain-engine.js'),
  });

  // Percussion lift is drawn only while Lift is active: W4's rule (the Lift fader
  // up, or an unbypassed cable into Lift with the patch not bypassed), shared with
  // the desk and the offline render through Groove.liftActive. An engine from
  // before W4 (a ?src= reference) has no liftActive: then a cable decides.
  function liftCableActive(p, G = defaultEngines().G) {
    if (G && typeof G.liftActive === 'function') return G.liftActive(p);
    return !p.bypass && Array.isArray(p.routes) && p.routes.some(c => c && c.target === 'lift' && !c.bypass);
  }

  // The performance state for one Play from `startBar`. transport: the
  // musical clock; lift: the seeded lift stream; performer and snapshot: the
  // Markov melody (absent when the engine has none); controls: the melody
  // controls last read; chord: the chord of the bar now playing.
  function createState(p, { startBar = 0, engines = null, snapshot = null, transport = null } = {}) {
    const E = engines || defaultEngines();
    const periodBars = p.sources?.wave?.periodBars || p.wavePeriodBars || 2;
    const tr = transport || E.T.createTransport({ bpm: p.bpm, periodBars, startBar });
    const snap = E.CE ? (snapshot || E.CE.compileScore(p)) : null;
    return {
      engines: E,
      transport: tr,
      lift: E.G.createLiftState ? E.G.createLiftState(p.liftSeed ?? p.markovSeed ?? 612) : null,
      snapshot: snap,
      performer: snap ? E.CE.createPerformer(p, snap) : null,
      controls: null,
      chord: p.progression[tr.scoreBar],
    };
  }

  // One sixteenth. frame:
  //   signals(sec) → { eeg, heart, eegOk?, heartOk? } read on the transport's
  //     musical seconds (or undefined for engines without inputs);
  //   navigate(scoreBar) → { cueBar, loopBar } at a downbeat (default: none);
  //   repeat: boolean, or a function read after navigate (a bar repeats);
  //   onDownbeat(prep, state): after the downbeat is prepared, before the step
  //     (the desk applies a tempo change and a pending score here);
  //   stepOpts: extra options for the engine's step (an older engine's tail).
  // Returns the transport snapshot, the resolved event and what was decided.
  function performStep(state, p, frame = {}) {
    const { G, T, CE } = state.engines;
    const tr = state.transport;
    const isDownbeat = tr.scoreStep === 0;
    const previousChord = state.chord;
    let jump = false, prep = null, nav = null;
    if (isDownbeat) {
      nav = frame.navigate ? frame.navigate(tr.scoreBar) : { cueBar: null, loopBar: null };
      jump = nav.cueBar !== null && nav.cueBar !== undefined;
      prep = tr.prepareDownbeat({ cueBar: jump ? nav.cueBar : null, loopBar: nav.loopBar ?? null });
      if (frame.onDownbeat) frame.onDownbeat(prep, state);
      state.chord = p.progression[tr.scoreBar];
    }
    const repeat = typeof frame.repeat === 'function' ? !!frame.repeat() : !!frame.repeat;
    const snap = tr.advanceStep(p.swing);
    const signals = frame.signals ? frame.signals(snap.elapsedSec) : undefined;
    const stepTick = snap.bar * 16 + snap.step;
    const motion = Math.floor(snap.elapsedTicks / T.SIXTEENTH);
    // Musical gates are one sixteenth long. A repeat or cue retriggers a
    // chord only when the sounding chord differs. Start always articulates it.
    const chordChange = isDownbeat && (snap.elapsedSec === 0 || previousChord !== state.chord);
    const opts = { ...(frame.stepOpts || {}), phase: snap.wavePhase, signals, bpm: snap.bpm,
      motionTick:motion, scoreTick:stepTick, sourceCache:Object.create(null), chordChange };
    let melody = null;
    if (p.hookMode === 'learned' && state.performer) {
      if (isDownbeat || !state.controls) {
        state.performer.downbeat({ bar: snap.bar, cued: jump, repeat, startStep: snap.step });
      }
      if (snap.step % 4 === 0 || !state.controls) {
        state.controls = CE.effectiveControls(p, opts);
        // Markov samples regular cables once per beat. Capture the same
        // sample with gates released too, so a pulse cannot latch high for
        // the entire beat. Lift samples the downbeat only, once per bar.
        const gate = c => (c.source === 'beat' || c.source === 'chord') &&
          (c.target === 'redraw' || c.target === 'spread' || c.target === 'leap');
        if (!p.bypass && p.routes?.some(gate)) {
          const resting = CE.effectiveControls({...p, routes:p.routes.filter(c => !gate(c))}, opts);
          Object.defineProperty(state.controls,'afterPulse',{value:resting});
        }
      } else if (state.controls.afterPulse) {
        state.controls = state.controls.afterPulse;
      }
      melody = state.performer.step({ bar: snap.bar, i: snap.step, controls: state.controls });
      opts.melody = melody;
      opts.surprise = state.performer.surprise;
    } else if (state.controls) {
      // Leaving the Markov melody: the next time it starts, it starts fresh.
      state.performer = CE.createPerformer(p, state.snapshot);
      state.controls = null;
    }
    // One lift draw per downbeat, from the odds at that downbeat, on its own seeded stream.
    let liftDrawn = false;
    if (isDownbeat && state.lift) {
      const odds = G.step(p, stepTick, state.chord, motion, opts).liftOdds;
      if (liftCableActive(p, G)) {
        // step() scales only cable contributions for pre-W4 projects.
        // The player's base chance can still reach 100% in those songs.
        state.lift = G.advanceLift(state.lift, snap.bar, odds);
        liftDrawn = true;
      } else {
        state.lift = { ...state.lift, bar: snap.bar, lift: false, odds: 0, u: null, cancelled: false };
      }
    }
    const L = state.lift;
    opts.lift = !!(L && L.bar === snap.bar && L.lift && !L.cancelled);
    const event = G.step(p, stepTick, state.chord, motion, opts);
    // The synth and a frozen replay must both distinguish a natural barline
    // from a jump. Keep the original event shape for songs without timed notes.
    if (isDownbeat && (jump || nav.loopBar != null) &&
        (Object.keys(p.lengths || {}).length || Object.values(p.freeNotes || {}).some(notes => notes.some(n => n.timed)))) {
      event.resetLengths = true;
    }
    return { snap, event, opts, signals, melody, isDownbeat, jump, prep, nav, liftDrawn, stepTick, motion, chord: state.chord };
  }

  return { liftCableActive, createState, performStep, defaultEngines };
})();
if (typeof module !== 'undefined') module.exports = Perform;
