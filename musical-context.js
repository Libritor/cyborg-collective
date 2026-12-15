'use strict';
// The shared, read-only musical context every music node reads: where a step
// sits in the form, how strong its beat is, and how long it lasts. Nodes never
// count bars or convert time themselves; the clock does it once, here.
const MusicalContext = (() => {
  const TE = typeof TimingEngine !== 'undefined' ? TimingEngine : require('./timing-engine.js');

  // The eight-bar form every preset follows. Roles name the phrase each bar
  // plays; a boundary is where a chain may choose (entry to bars 3, 5 and 7);
  // anchors (bars 1 and 8) always play as written.
  const FORM = Object.freeze([
    { role: 'call' },
    { role: 'response', response: true },
    { role: 'call', boundary: true },
    { role: 'response', response: true, fill: true },
    { role: 'contrast', contrast: true, boundary: true },
    { role: 'contrast', contrast: true },
    { role: 'build', boundary: true },
    { role: 'answer', ending: true },
  ].map((b, bar) => Object.freeze({
    bar, role: b.role, response: !!b.response, contrast: !!b.contrast, fill: !!b.fill,
    ending: !!b.ending, boundary: !!b.boundary, anchor: bar === 0 || bar === 7,
  })));
  const BOUNDARIES = Object.freeze(FORM.filter(b => b.boundary).map(b => b.bar));

  // Metric weight of each sixteenth: 4 downbeat, 3 beat 3, 2 beats 2 and 4,
  // 1 the eighth offbeats, 0 the remaining sixteenths.
  const WEIGHTS = Object.freeze(Array.from({ length: 16 }, (_, i) =>
    i === 0 ? 4 : i === 8 ? 3 : i % 4 === 0 ? 2 : i % 2 === 0 ? 1 : 0));

  // A dotted eighth: the echo's tap spacing.
  const ECHO_TICKS = TE.DOTTED_EIGHTH;

  function bar(index) {
    return FORM[((index % 8) + 8) % 8];
  }

  // Seconds are derived from ticks in one place, from the tempo the transport
  // actually plays and the project's swing.
  function timing(bpm, swing, step) {
    const s = Math.min(0.25, Math.max(0, swing || 0));
    return {
      bpm,
      swing: s,
      stepTime: TE.stepDuration(bpm, step, s),
      echoTicks: ECHO_TICKS,
      echoDelay: TE.ticksToSeconds(ECHO_TICKS, bpm),
    };
  }

  // Everything a node may read about one step.
  function at(tick, { bpm, swing } = {}) {
    const step = ((tick % 16) + 16) % 16;
    const b = bar(Math.floor(tick / 16));
    return { tick, step, weight: WEIGHTS[step], ...b, ...timing(bpm, swing, step) };
  }

  return { FORM, BOUNDARIES, WEIGHTS, ECHO_TICKS, bar, timing, at };
})();
if (typeof module !== 'undefined') module.exports = MusicalContext;
