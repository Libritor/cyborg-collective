'use strict';
// Harmony node: the chord each bar plays, its pad, and the bass. The bass
// belongs here because its pitches follow the chord root; its rhythm is each
// style's written figure. Pure: reads only the chord name, the bar's place in
// the form and the step.
const HarmonyNode = (() => {
  const P = typeof Pitch !== 'undefined' ? Pitch : require('../pitch.js');

  // [bass root, fifth, pad voices, hook tones] in MIDI notes.
  const chords = {
    Am9:      [33, 40, [59, 60, 64, 67], [64, 69, 72, 71]],
    Fmaj7:    [29, 36, [57, 60, 64, 65], [64, 69, 72, 69]],
    'Cmaj7/G':[31, 43, [59, 60, 64, 67], [64, 67, 72, 71]],
    Dm9:      [38, 45, [57, 60, 64, 65], [64, 69, 72, 69]],
    'Am9/E':  [28, 40, [59, 60, 64, 67], [64, 69, 72, 71]],
    E7:       [28, 35, [59, 62, 64, 68], [64, 68, 71, 74]],
    G6:       [31, 38, [59, 62, 64, 67], [62, 67, 71, 69]],
    Em7:      [28, 35, [59, 62, 64, 67], [64, 67, 71, 74]],
    'B♭maj7': [34, 41, [57, 62, 65, 70], [65, 70, 74, 72]],
    D7sus4:   [38, 45, [57, 60, 62, 67], [62, 67, 69, 72]],
    Cadd9:    [36, 43, [57, 60, 62, 67], [64, 67, 72, 74]],
    G9sus4:   [31, 38, [57, 60, 62, 65], [62, 65, 69, 72]],
    Em9:      [28, 35, [59, 62, 66, 67], [64, 67, 71, 74]],
    Cmaj9:    [36, 43, [59, 62, 64, 67], [64, 67, 71, 74]],
    Bm7:      [35, 42, [57, 62, 66, 69], [66, 69, 71, 74]],
    Fmaj9:    [29, 36, [57, 60, 64, 67], [64, 67, 69, 72]],
  };

  // What Harmony publishes for a bar: { name, root, fifth, pad, hook }.
  const context = name => P.harmony(name, chords);

  // The pad blooms on bar 1 and whenever the chord changes.
  const bloom = (progression, bar, i, chord) => i === 0 && (bar === 0 || chord !== progression[(bar + 7) % 8]);

  // Each style's bass figure for one bar: [step, note, gate, accent].
  function figure(groove, form, h) {
    const { root, fifth } = h, { bar, ending, response, contrast } = form;
    if (groove === 'afterimage') {
      const bf = [[2,root,1.65,2],[6,fifth,.95,1],[9,root+12,1.6,2],[13,fifth,1.5,1]];
      if (bar === 5) bf.push([15, root - 2, .7, 1]);
      if (ending) bf[3] = [13, root + 4, 1.65, 2];
      return bf;
    }
    if (groove === 'dub') {
      const bf = response
        ? [[0,root,2.2,2],[6,fifth,1.4,1],[10,root+12,1.6,1]]
        : [[0,root,2.5,2],[6,root,1.4,1],[10,fifth,2.2,2],[14,root+12,1.2,1]];
      if (contrast) bf.push([12, fifth + 12, 1.1, 1]);
      if (ending) bf[3] = [14, root + 7, 1.8, 2];
      return bf;
    }
    if (groove === 'garage') {
      // Response bars drop beat-4 bass so the 2-step shuffle and snare breathe.
      const bf = response
        ? [[0,root,1.4,2],[3,root+12,.9,1],[6,fifth,1.2,1],[10,root,1.4,2]]
        : [[0,root,1.4,2],[3,root+12,.9,1],[6,fifth,1.2,1],[10,root,1.6,2],[13,fifth,1.1,1]];
      if (contrast) bf[1] = [3, root + 12, 1.0, 2];
      if (ending) bf[bf.length - 1] = [13, root + 4, 1.5, 2];
      return bf;
    }
    if (groove === 'motorik') {
      const bf = contrast
        ? [[0,root,1.3,2],[2,root+12,1.1,1],[4,root,1.3,1],[6,fifth,1.2,2],[8,root,1.3,2],[10,root+12,1.1,1],[12,fifth,1.2,1],[14,root+12,1.2,2]]
        : [[0,root,1.3,2],[2,root,1.1,1],[4,root,1.3,1],[6,fifth,1.2,2],[8,root,1.3,2],[10,root,1.1,1],[12,fifth,1.2,1],[14,root+12,1.2,2]];
      if (ending) bf[7] = [14, root + 7, 1.6, 2];
      return bf;
    }
    // ambient
    return contrast ? [[0,root,5.5,2],[8,fifth+12,4.5,1]] : [[0,root,5.5,2],[8,fifth,4.5,1]];
  }

  // The written bass at one step. A step with no note holds the root, silent.
  function bass(groove, form, i, h) {
    const [, note, gate, accent] = figure(groove, form, h).find(n => n[0] === i) || [i, h.root, .75, 0];
    return { note, gate, accent };
  }

  return { chords, context, bloom, figure, bass };
})();
if (typeof module !== 'undefined') module.exports = HarmonyNode;
