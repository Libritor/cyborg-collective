// arousal.js: an experimental arousal index from the pulse.
//
// Sympathetic arousal shows as a faster heart and less beat-to-beat variation (RMSSD). The
// first stretch of a session (calibrationSec) is taken as the person's own baseline; after it
// the index says how far the pulse has moved from that baseline, 0..100. It is a coarse
// measure of arousal against one's own first seconds, from readings that are themselves
// estimates. It is not a measure of stress, and it says nothing about guilt or lying: neither
// can be read from a face or a pulse.

export class ArousalEstimator {
  constructor({ calibrationSec = 30 } = {}) {
    this.calibrationSec = calibrationSec;
    this.reset();
  }

  reset() {
    this.baselineHr = null;
    this.baselineRmssd = null;
    this._hrAcc = []; this._rmssdAcc = [];
    this._startT = null;
    this.smoothed = 0;
  }

  // hr in beats a minute, rmssd in ms (null while there is none), quality 0..100.
  update(t, hr, rmssd, quality) {
    if (this._startT == null) this._startT = t;
    const elapsed = t - this._startT;

    // only readings from a clean pulse teach the baseline or move the index
    const good = quality > 45 && hr && hr > 40 && hr < 180;

    if (elapsed < this.calibrationSec) {
      if (good) { this._hrAcc.push(hr); if (rmssd) this._rmssdAcc.push(rmssd); }
      return { index: null, calibrating: true, elapsed };
    }

    if (this.baselineHr == null && this._hrAcc.length >= 5) {
      this._hrAcc.sort((a, b) => a - b);
      this.baselineHr = this._hrAcc[this._hrAcc.length >> 1];
      if (this._rmssdAcc.length >= 3) {
        this._rmssdAcc.sort((a, b) => a - b);
        this.baselineRmssd = this._rmssdAcc[this._rmssdAcc.length >> 1];
      }
    }
    if (this.baselineHr == null) {
      // the baseline stretch passed without enough clean readings: keep learning, say nothing yet
      if (good) { this._hrAcc.push(hr); if (rmssd) this._rmssdAcc.push(rmssd); }
      return { index: null, calibrating: true, elapsed };
    }
    if (!good) {
      return { index: this.smoothed, calibrating: false, baselineHr: this.baselineHr, held: true };
    }

    // pulse part: full scale at 25 beats a minute over the baseline
    const hrComp = Math.max(0, Math.min(1, (hr - this.baselineHr) / 25));
    // variability part: RMSSD falling under its baseline raises the index
    let hrvComp = 0;
    if (this.baselineRmssd && rmssd) {
      hrvComp = Math.max(0, Math.min(1, (this.baselineRmssd - rmssd) / this.baselineRmssd));
    }
    const index = Math.round(100 * Math.max(0, Math.min(1, 0.6 * hrComp + 0.4 * hrvComp)));
    this.smoothed = Math.round(0.8 * this.smoothed + 0.2 * index);

    let level = 'near baseline';
    if (this.smoothed > 66) level = 'well above baseline';
    else if (this.smoothed > 33) level = 'above baseline';

    return { index: this.smoothed, level, calibrating: false, baselineHr: this.baselineHr };
  }
}
