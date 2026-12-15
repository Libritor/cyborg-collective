'use strict';
const SignalDSP = (() => {
  const SIGNAL_CONFIG = Object.freeze({
    fs: 256,
    winSec: 2.0,
    overlap: 0.5,
    // Bands are half-open [lo, hi): a bin on an edge belongs to the upper band
    // only. Theta and alpha keep their conventional, overlapping display labels,
    // so the ratio uses one contiguous 4–13 Hz denominator instead of summing
    // them, which used to count the 7.5 and 8 Hz bins twice.
    bands: Object.freeze({
      delta: [1, 4],
      theta: [4, 8],
      alpha: [7.5, 13],
      lowBeta: [13, 20],
      beta: [13, 30],
      emg: [25, 45],
      ratioDenominator: [4, 13],
    }),
    ratioFloor: 1e-6,
    ratioLogMin: -0.9,
    ratioLogMax: 0.5,
    iafMinHz: 7.5,
    iafMaxHz: 13.0,
    iafMinProminenceDb: 3.0,
    maxEmgRatio: 0.9,
    emaTauSec: 1.5,
    holdSec: 2.0,
    fallbackSec: 6.0,
  });

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function fft(re, im) {
    const n = re.length;
    if (!n || (n & (n - 1)) !== 0 || im.length !== n) {
      throw new Error('FFT length must be a matching power of 2.');
    }
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      while (j & bit) {
        j ^= bit;
        bit >>= 1;
      }
      j ^= bit;
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const angle = (-2 * Math.PI) / len;
      const wLenRe = Math.cos(angle);
      const wLenIm = Math.sin(angle);
      for (let i = 0; i < n; i += len) {
        let wRe = 1;
        let wIm = 0;
        for (let j = 0; j < half; j++) {
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wLenRe - wIm * wLenIm;
          wIm = wRe * wLenIm + wIm * wLenRe;
          wRe = nextWRe;
        }
      }
    }
  }

  function welchPsd(samples, fs = SIGNAL_CONFIG.fs, { winSize = 512, hopSize = 256 } = {}) {
    if (!samples || samples.length < winSize) {
      throw new Error('Need at least winSize samples for Welch PSD.');
    }
    if ((winSize & (winSize - 1)) !== 0) {
      throw new Error('winSize must be a power of 2.');
    }
    const hann = new Float64Array(winSize);
    let winEnergy = 0;
    for (let i = 0; i < winSize; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
      hann[i] = w;
      winEnergy += w * w;
    }
    const bins = winSize / 2 + 1;
    const psd = new Float64Array(bins);
    const re = new Float64Array(winSize);
    const im = new Float64Array(winSize);
    let segments = 0;
    const scale = 1 / (fs * winEnergy);

    for (let start = 0; start + winSize <= samples.length; start += hopSize) {
      let mean = 0;
      for (let i = 0; i < winSize; i++) mean += samples[start + i];
      mean /= winSize;
      for (let i = 0; i < winSize; i++) {
        re[i] = (samples[start + i] - mean) * hann[i];
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        const mag2 = re[k] * re[k] + im[k] * im[k];
        const factor = k === 0 || k === winSize / 2 ? 1 : 2;
        psd[k] += mag2 * scale * factor;
      }
      segments++;
    }
    for (let k = 0; k < bins; k++) psd[k] /= segments;
    const df = fs / winSize;
    const freqs = new Float64Array(bins);
    for (let k = 0; k < bins; k++) freqs[k] = k * df;
    return { freqs, psd, df, segments, units: 'µV²/Hz' };
  }

  function bandPower(psdResult, loHz, hiHz) {
    const { freqs, psd, df } = psdResult;
    let total = 0;
    for (let k = 0; k < freqs.length; k++) {
      if (freqs[k] >= loHz && freqs[k] < hiHz) total += psd[k] * df;
    }
    return total;
  }

  function fitBaselineLog10(freqs, psd) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let k = 0; k < freqs.length; k++) {
      const f = freqs[k];
      if ((f >= 5 && f <= 7) || (f >= 14 && f <= 18)) {
        const x = Math.log10(f);
        const y = Math.log10(psd[k] + 1e-12);
        sx += x; sy += y; sxx += x * x; sxy += x * y; n++;
      }
    }
    if (n < 2) return () => Math.log10(1e-12);
    const denom = n * sxx - sx * sx;
    const slope = Math.abs(denom) > 1e-12 ? (n * sxy - sx * sy) / denom : 0;
    const intercept = (sy - slope * sx) / n;
    return f => slope * Math.log10(Math.max(f, 0.5)) + intercept;
  }

  function estimateIAF(psdResult, cfg = SIGNAL_CONFIG) {
    const emgPower = bandPower(psdResult, cfg.bands.emg[0], cfg.bands.emg[1]);
    const corePower = bandPower(psdResult, 4, 20);
    const emgRatio = emgPower / Math.max(corePower, cfg.ratioFloor);
    if (emgRatio > cfg.maxEmgRatio) {
      return {
        ok: false, peakHz: null, peakPower: 0, prominenceDb: 0, emgRatio,
        reason: 'High-frequency EMG noise',
      };
    }

    const { freqs, psd } = psdResult;
    let bestK = -1;
    let bestVal = -Infinity;
    for (let k = 0; k < freqs.length; k++) {
      if (freqs[k] >= cfg.iafMinHz && freqs[k] <= cfg.iafMaxHz) {
        if (psd[k] > bestVal) { bestVal = psd[k]; bestK = k; }
      }
    }
    if (bestK < 0 || bestVal <= 0) {
      return {
        ok: false, peakHz: null, peakPower: 0, prominenceDb: 0, emgRatio,
        reason: 'No clear alpha peak',
      };
    }

    let peakHz = freqs[bestK];
    if (bestK > 0 && bestK < freqs.length - 1 &&
        freqs[bestK - 1] >= cfg.iafMinHz && freqs[bestK + 1] <= cfg.iafMaxHz) {
      const y1 = Math.log10(psd[bestK - 1] + 1e-12);
      const y2 = Math.log10(psd[bestK] + 1e-12);
      const y3 = Math.log10(psd[bestK + 1] + 1e-12);
      const denom = y1 - 2 * y2 + y3;
      if (denom < -1e-12) {
        const delta = clamp(0.5 * (y1 - y3) / denom, -0.5, 0.5);
        peakHz += delta * psdResult.df;
      }
    }

    const baselineAt = fitBaselineLog10(freqs, psd);
    const prominenceDb = 10 * (Math.log10(bestVal + 1e-12) - baselineAt(peakHz));
    if (prominenceDb < cfg.iafMinProminenceDb) {
      return {
        ok: false, peakHz: null, peakPower: bestVal, prominenceDb, emgRatio,
        reason: 'No clear alpha peak',
      };
    }
    return {
      ok: true, peakHz, peakPower: bestVal, prominenceDb, emgRatio,
      reason: 'Clean alpha peak',
    };
  }

  function modifiedLowBetaRatio(psdResult, cfg = SIGNAL_CONFIG) {
    const delta = bandPower(psdResult, cfg.bands.delta[0], cfg.bands.delta[1]);
    const theta = bandPower(psdResult, cfg.bands.theta[0], cfg.bands.theta[1]);
    const alpha = bandPower(psdResult, cfg.bands.alpha[0], cfg.bands.alpha[1]);
    const lowBeta = bandPower(psdResult, cfg.bands.lowBeta[0], cfg.bands.lowBeta[1]);
    const emg = bandPower(psdResult, cfg.bands.emg[0], cfg.bands.emg[1]);
    const core = bandPower(psdResult, 4, 20);
    const thetaAlpha = bandPower(psdResult, cfg.bands.ratioDenominator[0], cfg.bands.ratioDenominator[1]);
    const denom = Math.max(thetaAlpha, cfg.ratioFloor);
    const ratio = lowBeta / denom;
    const emgRatio = emg / Math.max(core, cfg.ratioFloor);
    const usable = Number.isFinite(ratio) && emgRatio <= cfg.maxEmgRatio && thetaAlpha > cfg.ratioFloor * 10;
    const normalized = clamp(
      (Math.log10(Math.max(ratio, 1e-9)) - cfg.ratioLogMin) / (cfg.ratioLogMax - cfg.ratioLogMin),
      0, 1
    );
    return {
      ratio,
      normalized,
      usable,
      emgRatio,
      bands: { delta, theta, alpha, lowBeta, emg, thetaAlpha },
      label: 'Modified low-beta ratio (13–20 Hz / 4–13 Hz)',
    };
  }

  // MuseLog preprocessing_dart.dart uses both endpoints of each band. In
  // particular a bin at 30 Hz contributes to BOTH beta and gamma. Engagement
  // retains its original half-open bins and contiguous denominator.
  const arousalBands = Object.freeze({
    theta: [4, 8], alpha: [8, 13], beta: [13, 30], gamma: [30, 40],
  });
  const unavailable = reason => ({ usable: false, ratio: null, reason });
  function arousalFromPower(bands, units) {
    if (units !== 'µV²') return unavailable('Expected linear absolute power in µV²');
    for (const key of Object.keys(arousalBands)) {
      if (!Number.isFinite(bands?.[key]) || bands[key] < 0) return unavailable('Missing or invalid ' + key);
    }
    const denominator = bands.theta + bands.alpha;
    if (!Number.isFinite(denominator) || denominator <= 10 * SIGNAL_CONFIG.ratioFloor) {
      return unavailable('Too little theta and alpha power');
    }
    const ratio = (bands.beta + bands.gamma) / (denominator + 1e-12);
    return Number.isFinite(ratio) ? { usable: true, ratio, bands, reason: '' } : unavailable('Invalid ratio');
  }

  // Check each contributing channel before pooling. A noisy channel can
  // otherwise be masked by a second electrode with a strong alpha rhythm.
  function arousalGate(spectrum) {
    if (spectrum?.units !== 'µV²/Hz') return 'Expected a linear spectrum in µV²/Hz';
    const {freqs, psd, df} = spectrum;
    if (!(df > 0 && df <= 1) || !freqs?.length || freqs.length !== psd?.length ||
        freqs[freqs.length - 1] < 45) return 'Incomplete spectrum for gamma and noise check';
    let noise = 0, core = 0;
    for (let i = 0; i * df <= 45; i++) {
      const hz = i * df;
      if (freqs[i] !== hz || !Number.isFinite(psd[i]) || psd[i] < 0) return 'Invalid spectrum at ' + hz + ' Hz';
      if (hz >= 25 && hz < 45) noise += psd[i];
      if (hz >= 4 && hz < 20) core += psd[i];
    }
    return noise * df > SIGNAL_CONFIG.maxEmgRatio * Math.max(SIGNAL_CONFIG.ratioFloor, core * df)
      ? 'High-frequency noise in the 25–45 Hz band' : '';
  }
  function arousalRatio(spectrum, blocked = '') {
    const reason = blocked || arousalGate(spectrum);
    if (reason) return unavailable(reason);
    const {psd, df} = spectrum;
    const bands = {};
    for (const [name, [lo, hi]] of Object.entries(arousalBands)) {
      let power = 0;
      for (let i = Math.ceil(lo / df); i * df <= hi; i++) power += psd[i] * df;
      bands[name] = power;
    }
    return arousalFromPower(bands, 'µV²');
  }

  const EEG_METRICS = Object.freeze({
    eeg: Object.freeze({ name: 'EEG Engagement Ratio', version: 'engagement-ratio.v1',
      bands: ['lowBeta', 'ratioDenominator', 'emg'], measure: modifiedLowBetaRatio,
      mapping: 'baseline-relative.v1' }),
    arousal: Object.freeze({ name: 'EEG Arousal Ratio', version: 'arousal-ratio.v1',
      bands: ['theta', 'alpha', 'beta', 'gamma', 'emg'], measure: arousalRatio,
      mapping: 'baseline-relative.v1', experimental: true }),
  });
  function measureEeg(psd, blocked = '') {
    return { psd, iaf: estimateIAF(psd), ratio: EEG_METRICS.eeg.measure(psd),
      arousal: EEG_METRICS.arousal.measure(psd, blocked) };
  }

  function createConditioner(cfg = SIGNAL_CONFIG) {
    let neutral = 0.5;
    let applied = neutral;
    let lastGood = neutral;
    let badSec = 0;
    let state = 'live';

    return {
      reset(initialNeutral = 0.5) {
        neutral = clamp(initialNeutral, 0, 1);
        applied = neutral;
        lastGood = neutral;
        badSec = 0;
        state = 'live';
        return { value: applied, raw: applied, state, badSec, reason: 'Reset' };
      },
      update({ value, usable, dtSec = 0.25, reason = '' }) {
        const dt = Math.max(0, dtSec);
        if (usable && Number.isFinite(value)) {
          badSec = 0;
          const alpha = dt > 0 ? 1 - Math.exp(-dt / cfg.emaTauSec) : 1;
          applied = clamp(applied + alpha * (clamp(value, 0, 1) - applied), 0, 1);
          lastGood = applied;
          state = 'live';
          return { value: applied, raw: value, state, badSec, reason: 'Clean input' };
        }
        badSec += dt;
        if (badSec <= cfg.holdSec) {
          applied = lastGood;
          state = 'held';
          return {
            value: applied, raw: value, state, badSec,
            reason: reason || 'Artefact — holding control',
          };
        }
        const decayAlpha = dt > 0 ? 1 - Math.exp(-dt / Math.max(0.5, (cfg.fallbackSec - cfg.holdSec) * 0.5)) : 1;
        applied = clamp(applied + decayAlpha * (neutral - applied), 0, 1);
        state = badSec >= cfg.fallbackSec ? 'fallback' : 'held';
        return {
          value: applied,
          raw: value,
          state,
          badSec,
          reason: state === 'fallback'
            ? 'Prolonged noise — returned to manual/neutral'
            : (reason || 'Holding through artefact'),
        };
      },
      getState() {
        return { value: applied, lastGood, badSec, state, neutral };
      },
    };
  }

  function generateSyntheticEEG({
    fs = 256,
    seconds = 4,
    alphaHz = 10,
    alphaAmpUv = 18,
    thetaAmpUv = 7,
    lowBetaAmpUv = 6,
    emgAmpUv = 0,
    baseNoiseUv = 2.5,
    seed = 42,
  } = {}) {
    const n = Math.round(fs * seconds);
    const out = new Float64Array(n);
    let rng = seed >>> 0 || 1;
    const rand = () => {
      rng ^= rng << 13; rng >>>= 0;
      rng ^= rng >>> 17; rng >>>= 0;
      rng ^= rng << 5; rng >>>= 0;
      return rng / 4294967296;
    };
    const gauss = () => {
      const u1 = Math.max(1e-9, rand());
      const u2 = rand();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };
    const emgFreqs = [29, 34, 41, 48, 57, 68];
    let pink = 0;
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      const g = gauss();
      pink = 0.85 * pink + 0.15 * g;
      let v = alphaAmpUv * Math.sin(2 * Math.PI * alphaHz * t)
        + thetaAmpUv * Math.sin(2 * Math.PI * 6.0 * t + 0.7)
        + lowBetaAmpUv * Math.sin(2 * Math.PI * 16.5 * t + 1.3)
        + baseNoiseUv * (0.65 * pink + 0.35 * g);
      if (emgAmpUv > 0) {
        let emg = 0;
        for (let m = 0; m < emgFreqs.length; m++) {
          emg += Math.sin(2 * Math.PI * emgFreqs[m] * t + m * 1.1);
        }
        v += emgAmpUv * (0.28 * emg + 0.45 * gauss());
      }
      out[i] = v;
    }
    return out;
  }

  function decodeAf7Bin(arrayBuffer, { uv_per_count = 0.40293040293040294, lead = 512 } = {}) {
    const view = new DataView(arrayBuffer);
    const total = Math.floor(view.byteLength / 2);
    if (total <= lead * 2) {
      throw new Error('Recording buffer too short for lead trim.');
    }
    const len = total - lead * 2;
    const out = new Float64Array(len);
    let mean = 0;
    for (let i = 0; i < len; i++) {
      const uv = view.getUint16((lead + i) * 2, true) * uv_per_count;
      out[i] = uv;
      mean += uv;
    }
    mean /= len;
    for (let i = 0; i < len; i++) out[i] -= mean;
    return out;
  }

  return {
    SIGNAL_CONFIG, EEG_METRICS, measureEeg, arousalFromPower, arousalGate, arousalRatio,
    fft,
    welchPsd,
    bandPower,
    estimateIAF,
    modifiedLowBetaRatio,
    createConditioner,
    generateSyntheticEEG,
    decodeAf7Bin,
  };
})();
if (typeof module !== 'undefined') module.exports = SignalDSP;
