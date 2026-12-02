// The bell of a person's average session: one short stroke on every beat (signature.js says which note and how
// fast). A sine with a little of its octave above it, struck and left to ring: low, soft and long on the calm
// side, high, bright and short on the aroused side. It has its own way out, so stopping it never clicks the voices.

export function createPulse({ ctx, destination = null, level = 0.8 } = {}) {
  const out = ctx.createGain();
  out.gain.value = level;
  out.connect(destination || ctx.destination);
  const state = { strikes: 0, last: null };
  const ringing = new Set();

  /** One stroke at `at` (the context's clock) on the MIDI note `midi`. */
  function strike(at, midi, { gain = 0.2, decay = 0.7, bright = 0.2 } = {}) {
    if (!Number.isFinite(midi) || !(gain > 0)) return;
    const f = 440 * 2 ** ((midi - 69) / 12);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(gain, at + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    env.connect(out);
    const partials = [[f, 1], [2 * f, bright]].filter(([, g]) => g > 0);
    const oscs = partials.map(([freq, g]) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, at);
      const part = ctx.createGain();
      part.gain.value = g;
      osc.connect(part);
      part.connect(env);
      osc.start(at);
      osc.stop(at + decay + 0.05);
      return osc;
    });
    ringing.add(env);
    oscs[0].onended = () => { ringing.delete(env); env.disconnect(); };
    state.strikes += 1;
    state.last = { at, midi, gain, decay, bright };
  }

  /** Let it die away and go: strokes already in the air fade with it. */
  function stop(fadeS = 0.3) {
    const now = ctx.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + fadeS);
    setTimeout(() => { try { out.disconnect(); } catch { /* already gone */ } }, (fadeS + 1.5) * 1000);
  }

  return { strike, stop, output: out, state };
}
