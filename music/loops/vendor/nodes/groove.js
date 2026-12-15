'use strict';
// Groove node: kick, snare, hats and the triplet shaker. Each style writes its
// kit pattern; bar 4 (the fill) and bar 8 (the ending) add their pickups. The
// node never chooses notes or reads the chord. Pure.
const GrooveNode = (() => {
  const TE = typeof TimingEngine !== 'undefined' ? TimingEngine : require('../timing-engine.js');

  // The heart lift's soft shaker pickup on beat 4: triplet cells 10, 11, 12.
  const LIFT_FIGURE = Object.freeze({ 9: 1, 10: 1, 11: 2 });

  // Each style's written kit at one step: levels 0 (rest), 1 (soft), 2 (accent).
  function kit(groove, form, i) {
    const lift = form.fill, ending = form.ending;
    if (groove === 'afterimage') return {
      kick: i === 0 || i === 8 ? 2 : i === 4 || (!ending && !lift && i === 12) ? 1 : 0,
      snare: i === 4 || i === 12 ? 2 : (lift || ending) && i === 15 ? 1 : 0,
      hat: i % 4 === 2 ? 2 : i === 0 || i === 8 || ((lift || ending) && i === 15) ? 1 : 0,
    };
    if (groove === 'dub') return {
      kick: i === 0 ? 2 : i === 10 ? 2 : (ending && i === 14) ? 1 : 0,
      snare: i === 8 ? 2 : ((lift || ending) && i === 15) ? 1 : 0,
      hat: i === 2 || i === 6 || i === 14 ? 2 : i === 4 || i === 12 ? 1 : 0,
    };
    if (groove === 'garage') return {
      kick: i === 0 || i === 10 ? 2 : (ending && i === 14) ? 1 : 0,
      snare: i === 4 || i === 12 ? 2 : i === 7 || i === 15 ? 1 : 0,
      hat: i === 2 || i === 6 || i === 10 || i === 14 ? 2 : i === 3 || i === 11 || i === 15 ? 1 : 0,
    };
    if (groove === 'motorik') return {
      kick: i === 0 || i === 8 ? 2 : i === 2 || i === 6 || i === 10 || i === 14 ? 1 : 0,
      snare: i === 4 || i === 12 ? 2 : ((lift || ending) && i === 15) ? 1 : 0,
      hat: i % 2 === 0 ? (i % 4 === 2 ? 2 : 1) : 0,
    };
    // ambient
    return { kick: i === 0 ? 1 : 0, snare: 0, hat: i === 6 || i === 14 ? 1 : 0 };
  }

  // The kit after Melody's direction: a Markov lift adds a soft snare pickup on
  // the last sixteenth where the style left it empty (never in Ambient).
  function step(groove, form, i, dir) {
    const k = kit(groove, form, i);
    if (dir.lift && i === 15 && groove !== 'ambient' && k.snare === 0) k.snare = 1;
    return k;
  }

  // Triplet shaker hits that start inside this sixteenth: written cells first,
  // then the heart lift's figure where the row is empty. Offsets are seconds
  // after the step onset on the straight 32-tick grid.
  function triplets(row, i, swing, bpm, lifted) {
    const out = [];
    for (const hit of TE.tripletHitsInStep(i, swing)) {
      let level = row[hit.index], lift = false;
      if (!level && lifted && LIFT_FIGURE[hit.index]) { level = LIFT_FIGURE[hit.index]; lift = true; }
      if (level) out.push({ index: hit.index, level, offset: TE.ticksToSeconds(hit.offsetTicks, bpm), lift });
    }
    return out;
  }

  return { LIFT_FIGURE, kit, step, triplets };
})();
if (typeof module !== 'undefined') module.exports = GrooveNode;
