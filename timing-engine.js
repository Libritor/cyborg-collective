'use strict';
const TimingEngine = (() => {
  const TPQ = 96;
  const TICKS_PER_BAR = 384;
  const SIXTEENTH = 24;
  const TRIPLET_EIGHTH = 32;
  const DOTTED_EIGHTH = 72;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function ticksToSeconds(ticks, bpm) {
    return (60 / bpm) * (ticks / TPQ);
  }

  function stepDuration(bpm, stepIndex, swing = 0) {
    const base = ticksToSeconds(SIXTEENTH, bpm);
    const s = clamp(swing || 0, 0, 0.25);
    return stepIndex % 2 === 0 ? base * (1 + s) : base * (1 - s);
  }

  function advancePhase(phase, deltaTicks, periodBars) {
    const periodTicks = Math.max(1, periodBars || 2) * TICKS_PER_BAR;
    return (((phase + deltaTicks / periodTicks) % 1) + 1) % 1;
  }

  // Fractional ticks from the bar origin at which a (possibly swung) sixteenth starts.
  // Swing lengthens the even sixteenth of each pair and shortens the odd one.
  function stepOnsetTicks(stepIndex, swing = 0) {
    const s = clamp(swing || 0, 0, 0.25);
    const pair = Math.floor(stepIndex / 2) * 2 * SIXTEENTH;
    return stepIndex % 2 === 0 ? pair : pair + SIXTEENTH * (1 + s);
  }

  // The swung window [start, end) of one sixteenth, in ticks from the bar start.
  function stepWindow(stepIndex, swing = 0) {
    return [stepOnsetTicks(stepIndex, swing), stepIndex >= 15 ? TICKS_PER_BAR : stepOnsetTicks(stepIndex + 1, swing)];
  }
  // The step whose swung window holds an absolute tick, and the tick's offset
  // from that step's onset. Used for triplets and free notes (C5), which swing never moves.
  function stepOfTick(tick, swing = 0) {
    let step = Math.min(15, Math.floor(tick / SIXTEENTH));
    while (step > 0 && tick < stepWindow(step, swing)[0]) step--;
    while (step < 15 && tick >= stepWindow(step, swing)[1]) step++;
    return { step, offsetTicks: tick - stepOnsetTicks(step, swing) };
  }

  // Straight eighth-note triplets (12 per bar) that start inside the actual,
  // swung window of one sixteenth. Each triplet sits at its absolute 32-tick
  // position from the bar origin, so swing never moves it, and every triplet
  // belongs to exactly one step. offsetTicks is measured from the step onset.
  function tripletHitsInStep(stepIndex, swing = 0) {
    const [start, end] = stepWindow(stepIndex, swing);
    const hits = [];
    for (let k = 0; k < 12; k++) {
      const tick = k * TRIPLET_EIGHTH;
      if (tick >= start && tick < end) hits.push({ index: k, offsetTicks: tick - start });
    }
    return hits;
  }

  function createTransport({ bpm = 120, periodBars = 2, startBar = 0 } = {}) {
    const state = {
      bpm: clamp(Math.round(bpm), 55, 195),
      queuedBpm: null,
      periodBars: Math.max(1, periodBars || 2),
      scoreBar: ((startBar % 8) + 8) % 8,
      scoreStep: 0,
      elapsedTicks: Math.max(0, startBar) * TICKS_PER_BAR,
      // Seconds of musical time since Play. Signal inputs are read on this timeline.
      elapsedSec: 0,
      wavePhase: ((startBar % Math.max(1, periodBars || 2)) / Math.max(1, periodBars || 2)),
    };

    return {
      get bpm() { return state.bpm; },
      get queuedBpm() { return state.queuedBpm; },
      get periodBars() { return state.periodBars; },
      get scoreBar() { return state.scoreBar; },
      get scoreStep() { return state.scoreStep; },
      get elapsedTicks() { return state.elapsedTicks; },
      get wavePhase() { return state.wavePhase; },
      get elapsedSec() { return state.elapsedSec; },
      queueBpm(nextBpm) {
        state.queuedBpm = clamp(Math.round(nextBpm), 55, 195);
        return state.queuedBpm;
      },
      setPeriodBars(bars) {
        state.periodBars = Math.max(1, bars || 2);
      },
      // cueBar: an explicit jump; loopBar: the bar being repeated. Neither: the next bar.
      prepareDownbeat({ cueBar = null, loopBar = null } = {}) {
        let bpmApplied = false;
        if (state.queuedBpm !== null) {
          state.bpm = state.queuedBpm;
          state.queuedBpm = null;
          bpmApplied = true;
        }
        const bar = cueBar ?? loopBar;
        if (bar !== null) state.scoreBar = ((bar % 8) + 8) % 8;
        return { bpmApplied, bpm: state.bpm, scoreBar: state.scoreBar };
      },
      advanceStep(swing = 0) {
        const snap = {
          bar: state.scoreBar,
          step: state.scoreStep,
          elapsedTicks: state.elapsedTicks,
          wavePhase: state.wavePhase,
          elapsedSec: state.elapsedSec,
          dt: stepDuration(state.bpm, state.scoreStep, swing),
          bpm: state.bpm,
          echoDelay: ticksToSeconds(DOTTED_EIGHTH, state.bpm),
        };
        state.elapsedTicks += SIXTEENTH;
        state.elapsedSec += snap.dt;
        state.wavePhase = advancePhase(state.wavePhase, SIXTEENTH, state.periodBars);
        state.scoreStep += 1;
        if (state.scoreStep >= 16) {
          state.scoreStep = 0;
          state.scoreBar = (state.scoreBar + 1) % 8;
        }
        return snap;
      },
    };
  }

  return {
    TPQ,
    TICKS_PER_BAR,
    SIXTEENTH,
    TRIPLET_EIGHTH,
    DOTTED_EIGHTH,
    ticksToSeconds,
    stepDuration,
    advancePhase,
    stepOnsetTicks,
    tripletHitsInStep,
    stepWindow,
    stepOfTick,
    createTransport,
  };
})();
if (typeof module !== 'undefined') module.exports = TimingEngine;
