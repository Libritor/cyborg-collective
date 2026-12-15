'use strict';
// Pure Markov melody engine: counter-based hash, score compiler, odds & sampling,
// step/bar resolver, signal modulation, and the stateful performer.
const ChainEngine = (() => {
  const MC = typeof MusicalContext !== 'undefined' ? MusicalContext : require('./musical-context.js');
  const P = typeof Pitch !== 'undefined' ? Pitch : require('./pitch.js');
  const HN = typeof HarmonyNode !== 'undefined' ? HarmonyNode : require('./nodes/harmony.js');
  const MN = typeof MelodyNode !== 'undefined' ? MelodyNode : require('./nodes/melody.js');
  const getGroove = () => (typeof Groove !== 'undefined' ? Groove : require('./groove-engine.js'));

  const ENGINE_VERSION = 1;
  const NODE_MELODY = 1;
  const PURPOSE = Object.freeze({ REDRAW: 1, SLOT: 2 });
  const SCALE = Object.freeze({ redraw: 0.35, spread: 1, leap: 2 });

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sum4 = arr => arr[0] + arr[1] + arr[2] + arr[3];

  // Counter-based Murmur3-style 32-bit hash and unit draw in [0, 1).
  function mix32(h, v) {
    v = Math.imul(v >>> 0, 0xcc9e2d51);
    v = (v << 15) | (v >>> 17);
    v = Math.imul(v, 0x1b873593);
    h ^= v;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
    return h >>> 0;
  }

  function fmix32(h) {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function hash32(seed, ints) {
    let h = seed >>> 0;
    for (const v of ints) h = mix32(h, v);
    return fmix32((h ^ ints.length) >>> 0);
  }

  const unit = (seed, ints) => hash32(seed, ints) / 4294967296;

  const draw = ({ seed, pass, bar, step, reroll, purpose }) =>
    unit(seed, [ENGINE_VERSION, NODE_MELODY, pass, bar, step, reroll, purpose]);

  // W1 · everything compileScore reads, as one string: the desk recompiles
  // only when this changes, so a volume, mix, cable or voice edit never
  // recompiles. (The snapshot's revision covers lane 0 only; equal keys always
  // give equal revisions.)
  function compileKey(project) {
    return JSON.stringify([project.groove, project.progression, project.edits, project.pitches || {}]);
  }

  // Compile the written lane-0 score (ignoring mute, solo, and volumes).
  function compileScore(project) {
    const G = getGroove();
    const copy = {
      ...project,
      hookMode: 'original',
      variation: false,
      mute: G.lanes.map(() => false),
      solo: G.lanes.map(() => false),
    };
    const groove = project.groove;
    const bars = [];
    const lane0Edits = [];
    const lane0Pitches = [];

    for (let b = 0; b < 8; b++) {
      const form = MC.bar(b);
      const dir = MN.direction(form, 'original', false);
      const hook = [...HN.context(project.progression[b]).hook];
      const onsets = [];
      for (let i = 0; i < 16; i++) {
        const key = b + '/0/' + i;
        const editVal = project.edits[key];
        if (editVal !== undefined) lane0Edits.push([key, editVal]);
        const currentShift = G.getPitchShift(project, b, 0, i);
        if (currentShift !== 0) lane0Pitches.push([key, currentShift]);

        const e = G.step(copy, b * 16 + i);
        if (e.score[0] === 0) continue;

        const n = MN.note(groove, form, i, dir);
        const writtenDegree = n.degree;
        const deg = writtenDegree + currentShift;
        const slot = ((deg % 4) + 4) % 4;
        const carry = n.octShift + Math.floor(deg / 4) * 12;
        onsets.push({
          step: i,
          slot,
          carry,
          writtenDegree,
          currentShift,
          writtenMidi: e.pulse,
          hook,
        });
      }
      bars.push(onsets);
    }

    const counts = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
    const dest = [0, 0, 0, 0];
    const pair = Array.from({ length: 16 }, () => [0, 0, 0, 0]);
    let transitions = 0;

    for (let b = 0; b < 8; b++) {
      const onsets = bars[b];
      for (let k = 1; k < onsets.length; k++) {
        const prev = onsets[k - 1].slot;
        const next = onsets[k].slot;
        counts[prev][next] += 1;
        dest[next] += 1;
        transitions += 1;
        if (k >= 2) {
          pair[4 * onsets[k - 2].slot + prev][next] += 1;
        }
      }
    }

    const revision = JSON.stringify([groove, project.progression, lane0Edits, lane0Pitches]);
    return { revision, bars, counts, dest, pair, transitions };
  }

  function eligible(scope, bar, step) {
    return scope === 'whole' || ((bar === 2 || bar === 4 || bar === 6) && step >= 8);
  }

  // Prior probabilities/pseudo-counts per slot for Model 0, 1, 2, or 1+2R.
  function slotPrior(snapshot, prev, prev2, memory, bar) {
    if (memory === 0) return snapshot.dest.map(c => c + 0.25);
    const row1 = sum4(snapshot.counts[prev]) > 0 ? snapshot.counts[prev] : snapshot.dest;
    const useTwo = memory === 2 || (memory === '1+2R' && MC.bar(bar).response);
    if (!useTwo || prev2 === null || prev2 === undefined) {
      return row1.map(c => c + 0.25);
    }
    const s1 = sum4(row1);
    const one = row1.map(c => (c + 0.25) / (s1 + 1));
    const row2 = snapshot.pair[4 * prev2 + prev];
    const s2 = sum4(row2);
    return row2.map((c, j) => (c + 2 * one[j]) / (s2 + 2));
  }

  // Compute slot distribution q and merged-by-MIDI odds for one onset.
  function computeOdds(snapshot, { prev, prev2 = null, last, onset, spread = 1, leap = 0, memory = 1, bar = 0 }) {
    const [lo, hi] = P.RANGES.pulse;
    const cand = [0, 1, 2, 3].map(j => onset.hook[j] + onset.carry);
    const excluded = cand.map(m => m < lo || m > hi);
    if (excluded.every(Boolean)) {
      return { q: [0, 0, 0, 0], odds: [], allExcluded: true };
    }

    const prior = slotPrior(snapshot, prev, prev2, memory, bar);
    const expW = [0, 0, 0, 0];
    let sumExp = 0;
    for (let j = 0; j < 4; j++) {
      if (!excluded[j]) {
        const dist = Math.min(Math.abs(cand[j] - last), 12) / 12;
        expW[j] = Math.pow(prior[j], 1 / spread) * Math.exp(leap * dist);
        sumExp += expW[j];
      }
    }
    const q = expW.map(w => w / sumExp);

    const byMidi = new Map();
    for (let j = 0; j < 4; j++) {
      if (!excluded[j]) byMidi.set(cand[j], (byMidi.get(cand[j]) || 0) + q[j]);
    }
    const odds = Array.from(byMidi.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([midi, p]) => ({ midi, p }));

    return { q, odds, allExcluded: false };
  }

  // Sample a slot using stable MIDI-then-slot ascending order and strict u < cdf.
  function sampleSlot(q, cand, u) {
    const order = [0, 1, 2, 3].sort((a, b) => cand[a] - cand[b] || a - b);
    let cdf = 0;
    let lastPositive = -1;
    for (const j of order) {
      if (q[j] > 0) lastPositive = j;
      cdf += q[j];
      if (u < cdf) return j;
    }
    return lastPositive >= 0 ? lastPositive : 0;
  }

  function beginBar(snapshot, bar, chain = {}) {
    const hold = chain.holds?.[bar];
    const held = !!(hold && hold.revision === snapshot.revision);
    return {
      bar,
      onsets: snapshot.bars[bar],
      k: 0,
      prev: null,
      prev2: null,
      last: null,
      held,
      heldPitches: held ? hold.pitches : null,
      reroll: chain.rerolls?.[bar] || 0,
    };
  }

  function resolveStep(ctx, state, i, controls) {
    const o = state.onsets[state.k];
    if (!o || o.step !== i) return null;
    state.k += 1;

    const chain = ctx.chain || ctx;
    const snapshot = ctx.snapshot;
    const seed = chain.seed;
    const pass = ctx.pass;
    const reroll = ctx.reroll ?? state.reroll;
    const pins = chain.pins || {};
    const scope = controls.scope ?? chain.scope;
    const memory = controls.memory ?? chain.memory ?? 1;
    const redraw = controls.redraw;
    const spread = controls.spread;
    const leap = controls.leap;

    let note;
    if (state.held) {
      note = {
        step: i,
        midi: state.heldPitches[i],
        slot: o.slot,
        writtenMidi: o.writtenMidi,
        cause: 'held',
        pChange: 0,
      };
    } else if (state.k === 1) {
      note = { step: i, midi: o.writtenMidi, slot: o.slot, writtenMidi: o.writtenMidi, cause: 'first', pChange: 0 };
    } else if (snapshot.transitions === 0) {
      note = { step: i, midi: o.writtenMidi, slot: o.slot, writtenMidi: o.writtenMidi, cause: 'no-data', pChange: 0 };
    } else if (pins[state.bar + '/' + i]) {
      note = { step: i, midi: o.writtenMidi, slot: o.slot, writtenMidi: o.writtenMidi, cause: 'pinned', pChange: 0 };
    } else if (!eligible(scope, state.bar, i)) {
      note = { step: i, midi: o.writtenMidi, slot: o.slot, writtenMidi: o.writtenMidi, cause: 'out-of-scope', pChange: 0 };
    } else {
      const { q, odds, allExcluded } = computeOdds(snapshot, {
        prev: state.prev,
        prev2: state.prev2,
        last: state.last,
        onset: o,
        spread,
        leap,
        memory,
        bar: state.bar,
      });
      const cand = [0, 1, 2, 3].map(j => o.hook[j] + o.carry);
      let sameProb = 0;
      for (let j = 0; j < 4; j++) {
        if (cand[j] === o.writtenMidi) sameProb += q[j];
      }
      const pChange = allExcluded ? 0 : redraw * Math.max(0, 1 - sameProb);
      const uRedraw = draw({ seed, pass, bar: state.bar, step: i, reroll, purpose: PURPOSE.REDRAW });
      if (!allExcluded && uRedraw < redraw) {
        const uSlot = draw({ seed, pass, bar: state.bar, step: i, reroll, purpose: PURPOSE.SLOT });
        const slot = sampleSlot(q, cand, uSlot);
        note = {
          step: i,
          midi: cand[slot],
          slot,
          writtenMidi: o.writtenMidi,
          cause: 'drawn',
          redraw,
          odds,
          pChange,
          u: { redraw: uRedraw, slot: uSlot },
        };
      } else {
        note = {
          step: i,
          midi: o.writtenMidi,
          slot: o.slot,
          writtenMidi: o.writtenMidi,
          cause: 'kept',
          redraw,
          odds,
          pChange,
          u: { redraw: uRedraw },
        };
      }
    }

    state.prev2 = state.prev;
    state.prev = note.slot;
    state.last = note.midi;
    return note;
  }

  function resolveBar(snapshot, bar, ctx) {
    const chain = ctx.chain || ctx;
    const state = beginBar(snapshot, bar, chain);
    const controls = {
      scope: chain.scope,
      redraw: chain.redraw,
      spread: chain.spread,
      leap: chain.leap,
      memory: chain.memory,
    };
    const rCtx = {
      snapshot,
      chain,
      pass: ctx.pass,
      reroll: ctx.reroll,
    };
    const out = [];
    for (let i = 0; i < 16; i++) {
      out.push(resolveStep(rCtx, state, i, controls));
    }
    return out;
  }

  // Evaluate patchbay cables targeting redraw, spread, or leap (§7.7).
  function effectiveControls(project, opts = {}) {
    const G = getGroove();
    const chain = project.chain || { scope: 'whole', redraw: 0.5, spread: 1, leap: 0, memory: 1 };
    const sum = { redraw: 0, spread: 0, leap: 0 };

    if (!project.bypass && Array.isArray(project.routes)) {
      for (const cable of project.routes) {
        if (!cable || cable.bypass || cable.source === 'markov' || !Object.hasOwn(SCALE, cable.target)) continue;
        const depth = clamp(cable.depth ?? 1, 0, 1);
        if (depth === 0) continue;
        const d = G.cablePush(project, cable, opts);
        if (d === null) continue;
        sum[cable.target] += d * depth * SCALE[cable.target];
      }
    }

    const rawRedraw = chain.redraw + sum.redraw;
    const rawSpread = chain.spread * (2 ** sum.spread);
    const rawLeap = chain.leap + sum.leap;

    const redraw = clamp(rawRedraw, 0, 1);
    const spread = clamp(rawSpread, 0.5, 4);
    const leap = clamp(rawLeap, -2, 2);

    return {
      scope: chain.scope,
      memory: chain.memory,
      redraw,
      spread,
      leap,
      capped: {
        redraw: rawRedraw !== redraw,
        spread: rawSpread !== spread,
        leap: rawLeap !== leap,
      },
    };
  }

  // Odds are already merged by MIDI pitch by computeOdds.
  function noteSurprise(note) {
    if (!note?.odds?.length) return 0;
    const picked = note.odds.find(candidate => candidate.midi === note.midi);
    return 1 - (picked?.p ?? 0);
  }

  // Stateful performer shared by the scheduler, drive.cjs, and render-check.js.
  function createPerformer(project, initialSnapshot) {
    let snap = initialSnapshot;
    let pass = 0;
    let lastBar = null;
    let barState = null;
    let repeatHold = null;
    let lastMove = null;
    let surprise = 0;
    let surpriseNote = null;
    let lastBarTrace = [];
    const realizedByBar = Array(8).fill(null);

    function downbeat({ bar, cued = false, repeat = false, startStep = 0 }) {
      if (!cued && !repeat && lastBar === 7 && bar === 0) {
        pass += 1;
        realizedByBar.fill(null);
      }
      barState = beginBar(snap, bar, project.chain);
      if (startStep) barState.onsets = barState.onsets.filter(onset => onset.step >= startStep);
      if (!repeat || startStep) {
        repeatHold = null;
      } else if (barState.held) {
        // A manual hold takes priority. Its pitches then carry on under Repeat
        // if the manual hold is released without rolling again.
        repeatHold = { bar, reroll: barState.reroll, pitches: barState.heldPitches };
      } else if (repeatHold?.bar === bar && repeatHold.reroll === barState.reroll) {
        barState.held = true;
        barState.heldPitches = repeatHold.pitches;
      } else {
        // A new bar or explicit reroll gets one pass to build its Repeat hold.
        repeatHold = { bar, reroll: barState.reroll, pitches: Array(16).fill(null) };
      }
      lastBar = bar;
      lastBarTrace = [];
      realizedByBar[bar] = Array(16).fill(null);
    }

    function step({ bar, i, controls }) {
      const chain = project.chain;
      const ctrl = controls || {
        scope: chain.scope,
        redraw: chain.redraw,
        spread: chain.spread,
        leap: chain.leap,
        memory: chain.memory,
      };
      const prevBefore = barState.prev;
      const prevMidi = barState.last;
      const note = resolveStep({ snapshot: snap, chain, pass }, barState, i, ctrl);
      realizedByBar[bar][i] = note;
      if (repeatHold && repeatHold.bar === bar && !barState.held) {
        repeatHold.pitches[i] = note ? note.midi : null;
      }
      if (note) {
        surprise = noteSurprise(note);
        surpriseNote = { midi:note.midi, prevMidi };
        lastMove = prevBefore === null ? null : { from: prevBefore, to: note.slot, bar, step: i };
        lastBarTrace.push({
          step: i,
          prev: prevBefore,
          slot: note.slot,
          midi: note.midi,
          writtenMidi: note.writtenMidi,
          cause: note.cause,
          u: note.u || null,
          odds: note.odds || null,
        });
      }
      return note;
    }

    function setSnapshot(nextSnapshot) {
      if (nextSnapshot && nextSnapshot.revision !== snap.revision) repeatHold = null;
      snap = nextSnapshot;
    }

    function realizedBar(bar) {
      return realizedByBar[bar];
    }

    function getState() {
      return {
        pass,
        lastBar,
        lastMove,
        lastBarTrace: [...lastBarTrace],
        realizedByBar: realizedByBar.map(b => (b ? [...b] : null)),
        snapshot: snap,
      };
    }

    return { downbeat, step, setSnapshot, realizedBar, getState, get surprise() { return surprise; }, get surpriseNote() { return surpriseNote; } };
  }

  return {
    ENGINE_VERSION,
    NODE_MELODY,
    PURPOSE,
    mix32,
    fmix32,
    hash32,
    unit,
    draw,
    compileScore,
    compileKey,
    eligible,
    computeOdds,
    sampleSlot,
    beginBar,
    resolveStep,
    resolveBar,
    effectiveControls,
    createPerformer,
    noteSurprise,
  };
})();
if (typeof module !== 'undefined') module.exports = ChainEngine;
