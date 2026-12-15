'use strict';
// One place turns written degrees into MIDI notes. The melody writes a degree
// into the chord's four hook tones (a fifth degree is the first tone an octave
// up); the bass writes a step on a fixed interval ladder. The resolver never
// clamps, so it reproduces the written notes exactly; RANGES state where every
// instrument must stay, and the invariant tests hold the engine to them.
const Pitch = (() => {
  // Bass pitch edits: Score's -2…3 steps, as semitones from the written note.
  const BASS_SEMITONES = Object.freeze({ '-2': -12, '-1': -5, '0': 0, '1': 7, '2': 12, '3': 19 });
  const RANGES = Object.freeze({ pulse: Object.freeze([36, 108]), bass: Object.freeze([12, 72]) });

  // The harmonic context of one chord: what Harmony publishes for a bar.
  function harmony(name, table) {
    const entry = table[name];
    if (!entry) throw new Error('Unknown chord: ' + name);
    const [root, fifth, pad, hook] = entry;
    return { name, root, fifth, pad, hook };
  }

  function hook(h, degree, octaveShift = 0) {
    const index = ((degree % 4) + 4) % 4;
    return h.hook[index] + octaveShift + Math.floor(degree / 4) * 12;
  }

  function bass(written, step = 0) {
    return written + (BASS_SEMITONES[String(step)] || 0);
  }

  const pitchClass = midi => ((midi % 12) + 12) % 12;
  // True when a note belongs to the chord's pad or hook tones, in any octave.
  function inChord(h, midi) {
    const pcs = new Set([h.root, h.fifth, ...h.pad, ...h.hook].map(pitchClass));
    return pcs.has(pitchClass(midi));
  }

  return { BASS_SEMITONES, RANGES, harmony, hook, bass, pitchClass, inChord };
})();
if (typeof module !== 'undefined') module.exports = Pitch;
