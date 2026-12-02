// steady.js: when a pulse reading may be called steady.
//
// The engine gives each reading a signal quality: how far one rhythm stands out of the noise in the last twelve
// seconds. That alone is not enough to trust a number. Colour that wanders with no pulse in it (a face that moves,
// a light that flickers) throws up a rhythm by chance now and then, and for a moment it looks as clean as a heart.
// What chance does not do is keep the same rhythm standing: a peak made of noise fades or moves within seconds, a
// heart stays where it is.
//
// So a reading is steady only when, for `holdSec` seconds running, every reading had a quality above `minQuality`
// and they all named the same rate, within `maxSpreadBpm` of each other. Anything less is a reading still being
// made. test_face.mjs feeds this hours of wandering colour with no pulse in it and counts how often it is fooled.

export class SteadyJudge {
  constructor({ holdSec = 8, minQuality = 55, maxSpreadBpm = 4 } = {}) {
    this.holdSec = holdSec;
    this.minQuality = minQuality;
    this.maxSpreadBpm = maxSpreadBpm;
    this.reset();
  }

  reset() {
    this.since = null;        // when the present unbroken run of good readings began
    this.recent = [];         // its readings of the last holdSec seconds: { t, bpm }
  }

  // One reading in: t in seconds, the engine's unsmoothed rate (null when it gave none) and its quality.
  // Out: { steady, heldFor (seconds the present run has lasted), spread (beats a minute across its last holdSec) }.
  update(t, bpm, quality) {
    if (bpm == null || !(quality > this.minQuality)) {
      this.reset();
      return { steady: false, heldFor: 0, spread: 0 };
    }
    if (this.since == null) this.since = t;
    this.recent.push({ t, bpm });
    while (this.recent.length && this.recent[0].t < t - this.holdSec) this.recent.shift();
    let lo = Infinity, hi = -Infinity;
    for (const r of this.recent) { if (r.bpm < lo) lo = r.bpm; if (r.bpm > hi) hi = r.bpm; }
    if (hi - lo > this.maxSpreadBpm) {
      // the rhythm moved: the run starts again from this reading
      this.since = t;
      this.recent = [{ t, bpm }];
      return { steady: false, heldFor: 0, spread: hi - lo };
    }
    const heldFor = t - this.since;
    return { steady: heldFor >= this.holdSec, heldFor, spread: hi - lo };
  }
}
