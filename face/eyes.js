// eyes.js: blinks and eye closure from the eye aspect ratio (EAR).
// EAR under the threshold = the eye is counted as closed. A closed-to-open change is a blink.
// The closure score blends PERCLOS (the share of the last few seconds with the eyes closed) with
// how long the present closure has lasted. It says how much the eyes were shut, which is one
// sign of drowsiness; it does not say that the person is tired.
//
// Everything is counted in seconds, not in pictures, so a slow camera gives the same numbers as
// a fast one.

export class EyeTracker {
  constructor({ earThreshold = 0.21, perclosSec = 4, longClosureSec = 0.4 } = {}) {
    this.earThreshold = earThreshold;       // below this the eye is counted as closed
    this.perclosSec = perclosSec;           // seconds kept for PERCLOS
    this.longClosureSec = longClosureSec;   // a closure this long is more than a blink
    this.reset();
  }

  reset() {
    this.history = [];          // recent samples: { t, closed }
    this.closedSince = null;    // when the present closure began
    this.blinks = 0;
    this.lastEar = 0;
  }

  // The face left the picture: forget the moment, keep the blink count of the session.
  clearTransient() {
    this.history = [];
    this.closedSince = null;
    this.lastEar = 0;
  }

  // One EAR sample in (t in seconds, only ever going up), the present state out.
  update(ear, t) {
    this.lastEar = ear;
    const closed = ear < this.earThreshold;

    if (closed && this.closedSince == null) this.closedSince = t;
    if (!closed && this.closedSince != null) { this.blinks++; this.closedSince = null; }
    const closedFor = this.closedSince == null ? 0 : t - this.closedSince;

    this.history.push({ t, closed });
    while (this.history.length && this.history[0].t < t - this.perclosSec) this.history.shift();
    let shut = 0;
    for (const h of this.history) if (h.closed) shut++;
    const perclos = shut / this.history.length;

    // 0..100: mostly the share of time closed, partly a closure that is lasting now
    const lasting = Math.min(1, closedFor / this.longClosureSec);
    const score = Math.round(100 * Math.max(0, Math.min(1, 0.7 * perclos * 3 + 0.3 * lasting)));

    let status = 'open';
    if (closedFor >= this.longClosureSec) status = 'long closure';
    else if (score > 40) status = 'often closed';

    return { ear, score, perclos, closedFor, blinks: this.blinks, status };
  }
}
