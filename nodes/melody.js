'use strict';
// Melody node: the pulse hook. Each style writes one phrase cell per role in
// the form (call, response, contrast, build, answer) plus a variation cell
// that a chain may choose at a boundary. Degrees index the chord's hook tones;
// the pitch resolver turns them into notes. Pure.
const MelodyNode = (() => {
  const P = typeof Pitch !== 'undefined' ? Pitch : require('../pitch.js');

  // Afterimage: a fixed first half (the call) and a second half that the form
  // and the tail choose. [step, degree, gate, accent]
  const AFTERIMAGE = {
    call:      [[0,0,1.5,2],[2,0,.55,1],[3,1,2.6,2],[6,2,1.55,2]],
    tail:      [[8,3,1.6,2],[10,1,.65,1],[11,0,1.7,1],[14,1,1.35,2]],
    variation: [[8,3,2.4,2],[11,2,.75,1],[13,1,.65,1],[14,0,1.45,2]],
    answer:    [[8,2,1.45,2],[10,1,2.45,2],[14,0,1.7,2]],
  };

  // The other styles: one whole-bar cell per role. [step, degree, gate, accent, octaveShift]
  const CELLS = {
    dub: {
      call:      [[2,0,1.4,2,0],[6,2,2.0,2,0]],
      response:  [[4,1,1.3,1,0],[9,3,1.2,2,0],[11,2,1.6,2,12],[14,0,1.8,1,0]],
      contrast:  [[0,0,1.6,2,0],[6,2,1.8,2,12],[10,3,1.6,2,0],[13,1,1.4,1,0]],
      build:     [[2,1,1.4,1,0],[6,2,1.5,2,0],[9,3,1.2,2,12],[12,1,1.3,1,0],[14,0,1.8,2,0]],
      variation: [[2,0,1.2,2,0],[6,3,1.6,2,12],[9,2,1.3,2,0],[11,3,1.4,2,12],[14,0,2.1,2,0]],
      answer:    [[6,2,1.8,2,0],[10,1,2.0,2,0],[14,0,2.4,2,0]],
    },
    garage: {
      call:      [[0,0,1.1,2,0],[3,2,1.1,2,0],[6,3,1.4,2,0],[10,1,1.2,1,0]],
      response:  [[2,1,1.0,1,0],[5,2,1.1,2,0],[8,3,1.2,2,0],[11,2,1.1,1,12],[14,0,1.5,2,0]],
      contrast:  [[0,0,1.2,2,0],[3,1,1.0,1,0],[6,2,1.3,2,12],[9,3,1.1,2,0],[12,2,1.1,1,0],[14,0,1.4,2,0]],
      build:     [[0,1,1.1,2,0],[3,2,1.1,2,0],[6,3,1.3,2,0],[9,3,1.2,2,12],[11,2,1.1,1,0],[14,0,1.6,2,0]],
      variation: [[0,0,1.1,2,0],[3,2,1.1,2,0],[6,3,1.3,2,0],[9,3,1.1,2,12],[11,2,1.1,2,0],[14,0,1.6,2,0]],
      answer:    [[0,0,1.2,2,0],[6,2,1.3,2,0],[9,2,1.2,2,0],[12,1,1.4,2,0],[14,0,1.8,2,0]],
    },
    motorik: {
      call:      [[0,0,1.7,2,0],[2,1,1.3,1,0],[6,2,1.7,2,0],[8,1,1.5,1,0],[12,0,1.6,2,0]],
      response:  [[0,2,1.6,2,0],[4,3,1.4,2,0],[6,2,1.5,1,0],[10,3,1.6,2,12],[14,1,1.5,2,0]],
      contrast:  [[0,0,1.5,2,0],[2,1,1.3,1,0],[4,2,1.4,2,0],[6,3,1.6,2,0],[9,3,1.4,2,12],[11,2,1.4,1,0],[14,0,1.7,2,0]],
      build:     [[0,2,1.6,2,0],[3,3,1.3,1,0],[6,3,1.6,2,12],[8,2,1.5,2,0],[11,1,1.3,1,0],[14,0,1.9,2,0]],
      variation: [[0,0,1.6,2,0],[4,2,1.5,2,0],[6,3,1.7,2,12],[8,3,1.8,2,0],[11,2,1.3,2,0],[14,1,1.7,2,0]],
      answer:    [[0,0,1.8,2,0],[6,3,2.0,2,0],[8,3,2.0,2,0],[11,2,1.8,2,0],[14,0,2.2,2,0]],
    },
    ambient: {
      call:      [[0,0,2.8,2,0],[6,2,2.8,2,0],[12,1,2.6,1,0]],
      response:  [[4,2,2.6,1,0],[9,3,2.8,2,12],[14,1,2.6,1,0]],
      contrast:  [[0,0,2.6,2,0],[3,1,2.4,1,0],[6,2,2.6,2,0],[10,3,2.6,2,12],[13,2,2.4,1,0]],
      build:     [[2,1,2.5,1,0],[6,3,2.8,2,0],[9,2,2.5,1,12],[13,0,2.8,2,0]],
      variation: [[0,0,2.6,2,0],[6,3,2.6,2,12],[9,3,2.6,2,0],[12,2,2.4,1,0],[14,0,2.8,2,0]],
      answer:    [[2,1,2.8,1,0],[8,2,3.0,2,0],[12,0,3.4,2,0]],
    },
  };

  // The bar's direction, decided before any node plays a step: whether the
  // hook takes its variation, and whether the Markov variation lifts (the
  // hook jumps an octave on step 15 and Groove adds a snare pickup on 16).
  function direction(form, hookMode, useVariation) {
    return { variation: useVariation, lift: hookMode === 'markov' && useVariation && !form.ending };
  }

  // The phrase cell the bar plays.
  function cell(groove, form, dir) {
    if (groove === 'afterimage') {
      const A = AFTERIMAGE;
      return [...A.call, ...(form.ending ? A.answer : dir.variation ? A.variation : A.tail)];
    }
    // Bar 8 always answers; a variation replaces only a boundary bar.
    return CELLS[groove][form.ending ? 'answer' : dir.variation && form.boundary ? 'variation' : form.role];
  }

  // The written hook at one step. A step with no note rests on degree 0.
  function note(groove, form, i, dir) {
    const [, degree, gate, accent, octShift = 0] = cell(groove, form, dir).find(n => n[0] === i) || [i, 0, .65, 0, 0];
    return { degree, gate, accent, octShift };
  }

  // The sounding pitch: the written degree plus any Score pitch edit, with the
  // lift's octave jump on step 15 unless that step's level was edited.
  function pitch(h, n, i, dir, { shift = 0, levelEdited = false } = {}) {
    const jump = dir.lift && i === 14 && !levelEdited ? 12 : 0;
    return P.hook(h, n.degree + shift, n.octShift + jump);
  }

  return { AFTERIMAGE, CELLS, direction, cell, note, pitch };
})();
if (typeof module !== 'undefined') module.exports = MelodyNode;
