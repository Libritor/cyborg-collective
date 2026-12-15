'use strict';
// MuseLog recording adapter. The live adapter also calls analyze() with
// consecutive, in-contact samples of the same length and sample rate.
const MuseRecording = (() => {
  const B = typeof BodySignals !== 'undefined' ? BodySignals : require('./body-signals.js');
  const DSP = typeof SignalDSP !== 'undefined' ? SignalDSP : require('./signal-dsp.js');
  const electrodes = ['TP9', 'AF7', 'AF8', 'TP10'];
  const fs = 256, windowSize = 4 * fs, blockSize = 64 * fs;

  // MuseLog lib/core/signal_quality.dart, kept separate from the selected
  // electrodes for the musical output. Never read labels or AROUSAL_INDEX.
  const contactReason = 'Arousal needs four seconds with three contacts, including two good';
  const goodContact = (okay, good) => okay >= 3 && good >= 2;
  function analyze(windows, channel = 'frontal', blocked = '') {
    const requested = channel === 'frontal' ? ['AF7', 'AF8'] : channel === 'contact' ? electrodes : [channel];
    const channels = [];
    let mean = null;
    for (const name of requested) {
      const samples = windows[name];
      if (!samples || samples.length !== windowSize || !samples.every(Number.isFinite)) continue;
      const result = DSP.welchPsd(samples, fs, { winSize: 512, hopSize: 256 });
      if (!blocked && requested.length > 1) {
        const reason = DSP.arousalGate(result);
        if (reason) blocked = name + ' · ' + reason;
      }
      channels.push(name);
      if (!mean) mean = result;
      else for (let i = 0; i < mean.psd.length; i++) mean.psd[i] += result.psd[i];
    }
    if (!mean) return null;
    // Averaging linear power spectra before band integration also averages
    // each band's power. Opposite-polarity channels cannot cancel each other.
    if (channels.length > 1) {
      for (let i = 0; i < mean.psd.length; i++) mean.psd[i] /= channels.length;
    }
    return { channels, ...DSP.measureEeg(mean, blocked) };
  }

  function createReader({ maxRows = 1843200, maxSamples = 7200 } = {}) {
    const columns = [], segments = [], blocks = {}, contact = [];
    let count = 0, clockIndex = -1, packetIndex = -1;
    let priorSec = null, priorClock = null, priorStamp = null;
    // The existing reader owns decoding, column selection, row validation and
    // heart resampling. This sink sees only ordered, timestamped rows.
    const eeg = {
      header(names) {
        clockIndex = names.indexOf('clock_time');
        packetIndex = names.indexOf('packet_type');
        for (const name of electrodes) {
          const prefix = name.toLowerCase();
          const raw = names.indexOf(prefix + '_raw');
          if (raw < 0) continue;
          const hsi = names.indexOf(prefix + '_connection_strength(hsi)');
          columns.push({ name, raw, hsi });
          blocks[name] = [];
        }
        return columns.length > 0;
      },
      sample(cells, seconds) {
        if (!columns.length || (packetIndex >= 0 && cells[packetIndex].trim().toUpperCase() !== 'EEG')) return;
        // MuseLog timestamps a burst of samples together. Preserve their order
        // at 256 Hz. Split at interruptions instead of filling time with zeros.
        const stamp = cells[clockIndex];
        let clockGap = 0;
        if (stamp && stamp !== priorStamp) {
          const clock = B.writerClockMs(stamp);
          if (Number.isFinite(clock)) {
            if (priorClock !== null) clockGap = (clock - priorClock) / 1000;
            priorClock = clock;
          }
          priorStamp = stamp;
        }
        if (!count || seconds - priorSec > 0.25 || clockGap > 0.25) {
          segments.push({ start: seconds, offset: count });
        }
        priorSec = seconds;
        const offset = count % blockSize;
        if (!offset) contact.push(new Uint8Array(blockSize));
        let okay = 0, good = 0;
        for (const col of columns) {
          const data = blocks[col.name];
          if (!offset) data.push(new Float32Array(blockSize));
          const code = Number(cells[col.hsi]);
          if (code === 1 || code === 2) okay++;
          if (code === 1) good++;
          const raw = cells[col.raw].trim();
          // NaN marks unavailable samples and keeps every channel aligned.
          data[data.length - 1][offset] = (code === 1 || code === 2) && raw ? Number(raw) : NaN;
        }
        contact[contact.length - 1][offset] = +goodContact(okay, good);
        count++;
      },
    };
    const reader = B.createHeartCsvReader({ maxRows, maxSamples, eeg });
    return {
      push: reader.push,
      end() {
        const heart = reader.end();
        if (!count && !heart) throw Error('Recording has no readable EEG or heart data.');
        const last = segments[segments.length - 1];
        const durationSec = count ? last.start + (count - last.offset) / fs : heart.durationSec;
        return {
          heart,
          eeg: count ? { blocks, segments, count, contact } : null,
          channels: count ? columns.map(c => c.name) : [],
          missingContact: columns.filter(c => c.hsi < 0).map(c => c.name),
          gaps: Math.max(0, segments.length - 1),
          durationSec,
        };
      },
    };
  }

  function slice(blocks, start, length) {
    const block = Math.floor(start / blockSize);
    const offset = start % blockSize;
    if (offset + length <= blockSize) return blocks[block].subarray(offset, offset + length);
    const data = new Float32Array(length);
    const tail = blocks[block].subarray(offset);
    data.set(tail);
    data.set(blocks[block + 1].subarray(0, length - tail.length), tail.length);
    return data;
  }

  function follow(recording, { channel = 'frontal', elapsedSec = 0, startSec = 0, loop = true, startT = 0, contactLost } = {}) {
    const { eeg, channels, durationSec } = recording;
    const duration = durationSec - startSec;
    const first = Math.floor(startT / B.FRAME_SEC);
    let segment = 0;
    function analyzeFrame(k) {
      if (!eeg || duration < 4) return null;
      const elapsed = elapsedSec + (k - first) * B.FRAME_SEC;
      if (elapsed < 4 || (!loop && elapsed > duration)) return null;
      const position = loop && elapsed > duration ? (elapsed % duration || duration) : elapsed;
      const t = startSec + position;
      const { segments, blocks, count } = eeg;
      if (t < segments[segment].start) segment = 0;
      while (segment + 1 < segments.length && segments[segment + 1].start <= t) segment++;
      const current = segments[segment];
      const end = current.offset + Math.floor((t - current.start) * fs);
      // Across a repeat join the tail to the new head. Neither part may
      // extend through an acquisition gap or precede the chosen start point.
      const head = Math.min(windowSize, Math.floor(position * fs));
      const tail = windowSize - head;
      if (end - head < current.offset || end > (segments[segment + 1]?.offset ?? count)) return null;
      if (tail && count - tail < segments[segments.length - 1].offset) return null;
      const windows = {};
      for (const name of channels) {
        const data = blocks[name];
        if (!tail) windows[name] = slice(data, end - head, head);
        else {
          const joined = new Float32Array(windowSize);
          joined.set(slice(data, count - tail, tail));
          if (head) joined.set(slice(data, end - head, head), tail);
          windows[name] = joined;
        }
      }
      const good = eeg.contact && !slice(eeg.contact, end - head, head).includes(0) &&
        (!tail || !slice(eeg.contact, count - tail, tail).includes(0));
      return analyze(windows, channel, good ? '' : contactReason);
    }
    return B.createEegFollower({ kind: 'recorded', analyzeFrame, startT, contactLost });
  }

  function followHeart(recording, { startSec = 0, loop = true, startT = 0, contactLost } = {}) {
    if (!recording.eeg && !startSec && loop) {
      return B.createHeartFollower(recording.heart, { startT, contactLost });
    }
    const durationSec = recording.durationSec - startSec;
    const origin = Math.floor(startT / B.FRAME_SEC) * B.FRAME_SEC;
    const samples = recording.heart.samples
      .filter(s => s.t >= startSec && s.t < recording.durationSec)
      .map(s => ({ ...s, t: origin + s.t - startSec }));
    return B.createHeartFollower({ kind: 'recorded', durationSec, samples, loop: loop && durationSec > 0 }, { startT, contactLost });
  }

  return { createReader, analyze, follow, followHeart, contactReason, goodContact };
})();
if (typeof module !== 'undefined') module.exports = MuseRecording;
