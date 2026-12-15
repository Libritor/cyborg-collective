'use strict';
// Brain and heart inputs for the desk: pure, deterministic and Node-testable.
//
// Every value here carries its timestamp, source, units, validity and age. The
// followers advance only on input-timeline seconds: the transport's musical
// seconds during Play, or a pausable preview clock while stopped. Redrawing a
// view never advances them. Smoothing runs on a fixed 0.25 s frame grid, so the
// same input timeline gives the same values however often the screen asks.
//
// Nothing in this file interprets a measurement as mood, diagnosis or a
// psychedelic state. A conditioned value is a musical control the player chose.
const BodySignals = (() => {
  const DSP = typeof SignalDSP !== 'undefined' ? SignalDSP : require('./signal-dsp.js');

  const FRAME_SEC = 0.25;
  // The EEG control is the ratio's change from this listener's own running
  // baseline: neutral (50%) at the baseline, so engaging a route never jumps.
  const EEG_BASELINE = Object.freeze({ warmupFrames: 20, tauSec: 60, gain: 1.5 });
  const MAX_CATCH_UP_SEC = 8;   // a longer gap is treated as missing data, not replayed

  const HEART = Object.freeze({
    minBpm: 30,
    maxBpm: 220,
    freshSec: 5,         // a reading older than this is stale
    holdSec: 12,         // hold the last lift this long, then fade to neutral
    jumpFraction: 0.25,  // a reading this far from the running median needs confirmation
    confirmReadings: 3,  // consecutive consistent readings that accept a real change
    confirmGapSec: 3,    // candidates further apart than this are not consecutive
    restWindow: 15,      // rest is the lowest median of this many accepted readings
    restMinReadings: 5,
    liftSpanBpm: 25,     // this far above rest is full lift
    tauSec: 6,           // smoothing of the applied lift
    maxSlewPerSec: 0.08, // the applied lift never moves faster than this
    fadeTauSec: 4,       // return to neutral after a prolonged loss
  });

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const median = xs => {
    const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  function xorshift(seed) {
    let x = (seed >>> 0) || 1;
    return () => {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x >>>= 0; x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
  }

  // ---------------------------------------------------------------- heart input

  // RFC 4180 decoder for whole text or chunks. push(chunk) accepts strings or
  // UTF-8 bytes (Uint8Array) and returns the records completed so far; quote
  // state, a partial field, a CR awaiting its LF and a partial UTF-8 character
  // all carry across chunk boundaries. end() returns the last record and
  // rejects an unterminated quoted field. A leading BOM is dropped. Lenient
  // only where alignment cannot suffer: a quote inside an unquoted field, or
  // text after a closing quote, is kept as literal text.
  function createCsvDecoder() {
    const utf8 = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
    // 0 field start · 1 unquoted · 2 inside quotes · 3 just after a quote inside quotes
    let state = 0, field = '', record = [], skipLF = false, first = true, line = 1, quoteLine = 0, out = [];
    function endField() { record.push(field); field = ''; state = 0; }
    function feed(s) {
      if (first && s.length) { if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); first = false; }
      let mark = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (skipLF) { skipLF = false; if (c === 10) { mark = i + 1; continue; } }
        if (state === 2) {
          if (c === 34) { field += s.slice(mark, i); state = 3; mark = i + 1; } else if (c === 10) line++;
          continue;
        }
        if (state === 3) {
          if (c === 34) { field += '"'; state = 2; mark = i + 1; continue; }
          state = 1;
        }
        if (c === 44) { field += s.slice(mark, i); endField(); mark = i + 1; }
        else if (c === 10 || c === 13) {
          field += s.slice(mark, i); endField(); out.push(record); record = [];
          line++; skipLF = c === 13; mark = i + 1;
        } else if (c === 34 && state === 0) { state = 2; quoteLine = line; mark = i + 1; }
        else state = 1;
      }
      field += s.slice(mark);
    }
    function take() { const r = out; out = []; return r; }
    return {
      push(chunk) {
        feed(typeof chunk === 'string' ? chunk : utf8.decode(chunk, { stream: true }));
        return take();
      },
      end() {
        if (utf8) feed(utf8.decode());
        if (state === 2) {
          const err = new Error('The file has an unterminated quoted field starting on line ' + quoteLine +
            '. Each " inside a quoted field must be doubled (""), and the file may have been cut off.');
          err.code = 'unterminated-quote';
          throw err;
        }
        if (field !== '' || record.length || state !== 0) { endField(); out.push(record); record = []; }
        return take();
      },
      get line() { return line; },
    };
  }
  function decodeCsv(text) {
    const d = createCsvDecoder();
    return d.push(text).concat(d.end());
  }

  const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  // The MuseLog writer's CLOCK_TIME: DateFormat('yyyy-MM-dd HH:mm:ss.SSS'), local
  // wall time with no zone. Read as naive wall time, so only differences matter.
  const WRITER_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;
  function writerClockMs(raw) {
    const m = WRITER_CLOCK.exec(raw);
    if (!m) return NaN;
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return NaN;
    return Date.UTC(y, mo - 1, d, h, mi, s) + Number((m[7] || '0').padEnd(3, '0'));
  }

  // Column choice by header name, in any order (case-insensitive):
  //   time:  ms_ELAPSED (device, ms)  >  t_s | time_s | seconds  >
  //          CLOCK_TIME (device, writer format)  >  timestamp | time (ISO 8601 or epoch ms)
  //   rate:  hr_bpm | bpm | heart_rate        valid: hr_signal_ok | ok | contact (optional)
  //   source: hr_source (optional)
  function selectHeartColumns(header, eeg) {
    const names = header.map(h => h.trim().toLowerCase());
    const find = list => names.findIndex(h => list.includes(h));
    const ms = find(['ms_elapsed']), rel = find(['t_s', 'time_s', 'seconds']);
    const clock = find(['clock_time']), abs = find(['timestamp', 'time']);
    const bpm = find(['hr_bpm', 'bpm', 'heart_rate']);
    const time = ms >= 0 ? { col: ms, format: 'elapsed-ms' } : rel >= 0 ? { col: rel, format: 'seconds' }
      : clock >= 0 ? { col: clock, format: 'clock' } : abs >= 0 ? { col: abs, format: 'timestamp' } : null;
    const hasEeg = eeg?.header(names);
    if (!time || (bpm < 0 && !hasEeg)) {
      if(eeg)throw new Error('Recording needs a time column (ms_ELAPSED, t_s, CLOCK_TIME or timestamp) and either raw EEG or a rate column (HR_BPM or bpm).');
      throw new Error('Heart file needs a time column (ms_ELAPSED, t_s, CLOCK_TIME or timestamp) and a rate column (HR_BPM or bpm).');
    }
    return {
      width: header.length, time: time.col, format: time.format, timeColumn: header[time.col].trim(),
      bpm, ok: find(['hr_signal_ok', 'ok', 'contact']), source: find(['hr_source']),
      device: time.format === 'elapsed-ms' || time.format === 'clock',
    };
  }

  // Time of one row in ms (device) or s (generic), or NaN. Blank is never zero.
  function rowTime(raw, format) {
    raw = raw.trim();
    if (raw === '') return NaN;
    if (format === 'clock') return writerClockMs(raw);
    if (format === 'timestamp') return /^\d+(\.\d+)?$/.test(raw) ? Number(raw) / 1000 : Date.parse(raw) / 1000;
    if (!NUMBER.test(raw)) return NaN;
    const v = Number(raw);
    if (!Number.isFinite(v)) return NaN;
    return format === 'elapsed-ms' && v < 0 ? NaN : v;
  }

  // Streaming heart CSV reader: push(chunk) any number of times, then end()
  // returns the timeline. Required columns are checked when the header arrives,
  // so a bad file throws before the caller replaces anything.
  //
  // Device files (ms_ELAPSED or CLOCK_TIME) repeat the latest estimate on every
  // EEG row, so row count says nothing about how many heart measurements exist.
  // They are resampled causally to at most one observation per elapsed second:
  // the last row of each second at its own time. A contact loss or a source
  // change earlier in that second marks the observation `interrupted`. Seconds
  // with no rows stay gaps. Generic files keep their original times.
  // maxRows bounds the rows read; maxSamples bounds the observations kept.
  // Either limit throws an error with code 'limit'.
  function createHeartCsvReader({ maxRows = 200000, maxSamples = Infinity, eeg = null } = {}) {
    const csv = createCsvDecoder();
    let cols = null, t0 = null, last = -Infinity, bucket = null, done = false, clockSeen = 0;
    const samples = [];
    const rejected = { unreadableTime: 0, outOfOrder: 0 };
    const counts = { rows: 0, missingSignal: 0, badRate: 0, carried: 0, interrupted: 0, malformed: 0 };

    function reading(cells) {
      const rawBpm = cells[cols.bpm].trim();
      const okRaw = cols.ok >= 0 ? cells[cols.ok].trim().toLowerCase() : '1';
      const flagged = ['1', 'true', 'yes'].includes(okRaw);
      let bpm = null;
      if (flagged && rawBpm !== '') {
        if (NUMBER.test(rawBpm) && Number.isFinite(Number(rawBpm))) bpm = Number(rawBpm);
        else counts.badRate++;
      } else counts.missingSignal++;
      const s = { t: 0, bpm, ok: bpm !== null };
      if (cols.source >= 0) s.source = cells[cols.source].trim();
      return s;
    }
    function limit(text) { const err = new Error(text); err.code = 'limit'; return err; }
    function keep(s) {
      if (samples.length >= maxSamples) throw limit('Heart file has more than ' + maxSamples + ' readings.');
      samples.push(s);
    }
    function emit(b) {
      const s = b.s;
      if (b.interrupted && s.ok) { s.interrupted = true; counts.interrupted++; }
      keep(s);
    }
    function row(cells) {
      if (cells.every(c => c.trim() === '')) return;           // blank line
      if (!cols) { cols = selectHeartColumns(cells, eeg); return; }
      if (++counts.rows > maxRows) throw limit('Heart file has more than ' + maxRows + ' rows.');
      if (cells.length !== cols.width) { counts.malformed++; return; }
      const t = rowTime(cells[cols.time], cols.format);
      if (cols.format === 'clock' && cells[cols.time].trim() !== '') clockSeen++;
      if (!Number.isFinite(t)) { rejected.unreadableTime++; return; }
      if (t0 === null) t0 = t;
      const rel = t - t0;
      if (!cols.device) {
        if (rel <= last) { rejected.outOfOrder++; return; }
        last = rel;
        eeg?.sample(cells, rel);
        if (cols.bpm < 0) return;
        const s = reading(cells); s.t = rel;
        delete s.source;   // generic files keep the established {t, bpm, ok} shape
        keep(s);
        return;
      }
      if (rel < last) { rejected.outOfOrder++; return; }
      last = rel;
      eeg?.sample(cells, rel / 1000);
      if (cols.bpm < 0) return;
      const s = reading(cells); s.t = rel / 1000;
      const k = Math.floor(rel / 1000);
      if (bucket && bucket.k === k) {
        counts.carried++;
        if (!bucket.s.ok || (s.source !== undefined && s.source !== bucket.s.source)) bucket.interrupted = true;
        bucket.s = s;
      } else {
        if (bucket) emit(bucket);
        bucket = { k, s, interrupted: false };
      }
    }
    return {
      push(chunk) {
        if (done) throw new Error('Heart file reader already finished.');
        for (const r of csv.push(chunk)) row(r);
      },
      end() {
        if (done) throw new Error('Heart file reader already finished.');
        done = true;
        for (const r of csv.end()) row(r);
        if (!cols) throw new Error('Heart file is empty.');
        if (bucket) emit(bucket);
        if (cols.bpm < 0 && t0 !== null) return null;
        if (!samples.length) {
          if (cols.format === 'clock' && clockSeen) {
            throw new Error('Heart file CLOCK_TIME values are not in the recorder format (yyyy-MM-dd HH:mm:ss.SSS) and the file has no ms_ELAPSED column. Export again with ms_ELAPSED selected, or supply t_s and bpm columns.');
          }
          throw new Error('Heart file has no readable rows.');
        }
        return {
          kind: 'recorded', units: 'bpm', samples, durationSec: samples[samples.length - 1].t + 1, rejected,
          format: cols.format, timeColumn: cols.timeColumn,
          resampled: cols.device,                      // at most one observation per elapsed second
          estimateTime: cols.device ? 'unknown' : 'row', // a carried estimate's measurement time is not in the file
          counts,
        };
      },
    };
  }

  // A local CSV of heart-rate readings (whole text). See createHeartCsvReader.
  // Rows with an empty rate or a false/blank valid flag are kept as explicit
  // "no signal" readings. Rows with a blank or unreadable time, or a time before
  // the previous row (generic files: not after it), are rejected and counted.
  function parseHeartCsv(text, opts) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Heart file is empty.');
    const r = createHeartCsvReader(opts);
    r.push(text);
    return r.end();
  }

  // A deterministic three-minute heart trace at one reading per second. It rests,
  // rises by about 22 bpm, holds, loses contact for 8 s, sends one implausible
  // reading, makes an abrupt but sustained step and settles back to rest.
  function simulatedHeart(seed = 7) {
    const rand = xorshift(seed);
    const samples = [];
    for (let t = 0; t < 180; t++) {
      let bpm;
      if (t < 40) bpm = 62;
      else if (t < 80) bpm = 62 + 22 * (t - 40) / 40;
      else if (t < 110) bpm = 84;
      else if (t < 140) bpm = 84 - 18 * (t - 110) / 30;
      else if (t < 160) bpm = 88;        // abrupt, sustained step up from 66
      else bpm = 63;
      bpm += (rand() - 0.5) * 2;
      if (t >= 112 && t < 120) samples.push({ t, bpm: null, ok: false });     // contact lost
      else if (t === 130) samples.push({ t, bpm: 191, ok: true });            // implausible jump
      else samples.push({ t, bpm: Math.round(bpm * 10) / 10, ok: true });
    }
    return { kind: 'simulated', units: 'bpm', samples, durationSec: 180, rejected: { unreadableTime: 0, outOfOrder: 0 } };
  }

  // Follows a heart timeline (looping it) and returns an estimated rate and a
  // lift above the listener's own rest. A rate derived from BPM readings is an
  // estimate: it can drive a slow change in intensity, never a beat alignment.
  // startT: input time at which following begins (earlier readings still set
  // the history). contactLost(t): simulate a lost strap or sensor.
  function createHeartFollower(timeline, { startT = 0, contactLost = () => false, cfg = HEART } = {}) {
    const samples = timeline.samples, dur = timeline.durationSec;
    let frameT = Math.floor(startT / FRAME_SEC) * FRAME_SEC - FRAME_SEC, next = 0, loop = 0;
    let accepted = [], pending = [], lowMedian = null, lastAcceptT = null;
    let lift = 0, rejectedJumps = 0, rejectedRange = 0, lastReason = 'Waiting for readings';
    let latest = null, lastBpm = null, lastSeenAt = null, lastSource;

    // A jump is confirmed only by consecutive valid estimates from one source.
    // Anything that breaks that chain discards the pending candidates.
    function ingest(s, at) {
      const gap = lastSeenAt !== null && at - lastSeenAt > cfg.confirmGapSec;
      lastSeenAt = at;
      if (!s.ok) { pending = []; lastReason = 'No contact'; return; }
      if (!(s.bpm >= cfg.minBpm && s.bpm <= cfg.maxBpm)) { pending = []; rejectedRange++; lastReason = 'Implausible rate rejected'; return; }
      const switched = s.source !== undefined && lastSource !== undefined && s.source !== lastSource;
      if (s.source !== undefined) lastSource = s.source;
      if (gap || switched || s.interrupted) pending = [];
      const ref = accepted.length ? median(accepted.slice(-5).map(a => a.bpm)) : null;
      if (ref !== null && Math.abs(s.bpm - ref) / ref > cfg.jumpFraction) {
        pending.push(s.bpm);
        if (pending.length < cfg.confirmReadings) { rejectedJumps++; lastReason = 'Sudden jump held for confirmation'; return; }
        const spread = Math.max(...pending) - Math.min(...pending);
        if (spread / median(pending) > cfg.jumpFraction) { pending = pending.slice(1); rejectedJumps++; lastReason = 'Sudden jump held for confirmation'; return; }
        accepted = pending.map(bpm => ({ bpm, t: at })); // a confirmed change restarts the median
        pending = [];
        lastReason = 'Confirmed change';
      } else {
        pending = [];
        accepted.push({ bpm: s.bpm, t: at });
        lastReason = 'Live';
      }
      if (accepted.length > cfg.restWindow) accepted.shift();
      lastAcceptT = at;
      lastBpm = s.bpm;
      if (accepted.length >= cfg.restMinReadings) {
        const m = median(accepted.map(a => a.bpm));
        lowMedian = lowMedian === null ? m : Math.min(lowMedian, m);
      }
    }

    function frame(t) {
      // Ingest every reading stamped at or before this frame, looping the file.
      for (;;) {
        if (next >= samples.length) {
          if (timeline.kind === 'live' || timeline.loop === false || !samples.length) break;
          next = 0;
          loop++;
        }
        const at = (loop ? loop * dur : 0) + samples[next].t;
        if (at > t) break;
        ingest(contactLost(at) ? { t: samples[next].t, bpm: null, ok: false } : samples[next], at);
        next++;
      }
      // The live adapter appends only new readings, never replays history.
      if (timeline.kind === 'live' && next) {
        samples.splice(0, next);
        next = 0;
      }
      const age = lastAcceptT === null ? Infinity : t - lastAcceptT;
      const bpm = accepted.length ? median(accepted.slice(-5).map(a => a.bpm)) : null;
      const rest = lowMedian ?? (accepted.length ? median(accepted.map(a => a.bpm)) : null);
      let state, target;
      if (lastAcceptT === null) { state = 'waiting'; target = 0; }
      else if (age <= cfg.freshSec) { state = 'live'; target = clamp((bpm - rest) / cfg.liftSpanBpm, 0, 1); }
      else if (age <= cfg.holdSec) { state = 'held'; target = lift; }
      else { state = 'fallback'; target = 0; }
      const tau = state === 'fallback' ? cfg.fadeTauSec : cfg.tauSec;
      const step = (target - lift) * (1 - Math.exp(-FRAME_SEC / tau));
      const slew = cfg.maxSlewPerSec * FRAME_SEC;
      lift = clamp(lift + clamp(step, -slew, slew), 0, 1);
      const reason = state === 'held' ? 'Stale reading · holding lift'
        : state === 'fallback' ? 'No usable reading · returning to neutral'
        : state === 'waiting' ? 'Waiting for readings' : lastReason;
      latest = {
        t, kind: timeline.kind, units: 'bpm', estimated: true,
        bpm, lastBpm, rest, ageSec: age, state, reason,
        liftTarget: target, lift,
        rejected: { range: rejectedRange, jumps: rejectedJumps },
      };
    }

    return {
      // Advance to input time t (seconds). Earlier times are ignored.
      advanceTo(t) {
        if (!(t >= frameT + FRAME_SEC)) return latest || this.peek();
        if (t - frameT > MAX_CATCH_UP_SEC && latest) frameT = Math.floor((t - MAX_CATCH_UP_SEC) / FRAME_SEC) * FRAME_SEC;
        while (frameT + FRAME_SEC <= t + 1e-9) { frameT += FRAME_SEC; frame(frameT); }
        return latest;
      },
      peek() {
        return latest || { t: 0, kind: timeline.kind, units: 'bpm', estimated: true, bpm: null, lastBpm: null, rest: null, ageSec: Infinity, state: 'waiting', reason: 'Waiting for readings', liftTarget: 0, lift: 0, rejected: { range: 0, jumps: 0 } };
      },
    };
  }

  // ------------------------------------------------------------------ EEG input

  // Follows a simulated or recorded EEG timeline through Welch spectra on the
  // 0.25 s frame grid. Alpha peak (Hz), the modified low-beta ratio, signal
  // quality and the conditioned control stay distinct in every frame.
  //   kind 'simulated': params() returns the current oscillator settings
  //   kind 'recorded':  samples (µV, fs Hz) replayed by timestamp and looped
  // contactLost(t) marks frames with no usable signal (dropout simulation).
  function createEegFollower({ kind = 'simulated', samples = null, analyzeFrame = null, fs = 256, params = () => ({}), contactLost = () => false, seed = 42, startT = 0 } = {}) {
    const win = 4 * fs;
    let frameIndex = Math.floor(startT / FRAME_SEC) - 1, frameT = frameIndex * FRAME_SEC, latest = null, gapNote = '';
    // Each metric has its own 5 s warm-up, 60 s moving centre and smoothing.
    // Invalid frames may advance a fade, never a baseline.
    function createMapping() {
      const cond = DSP.createConditioner();
      const warm = [];
      let baseline = null;
      function relative(norm) {
        if (warm.length < EEG_BASELINE.warmupFrames) { warm.push(norm); baseline = median(warm); }
        else baseline += (norm - baseline) * (1 - Math.exp(-FRAME_SEC / EEG_BASELINE.tauSec));
        return clamp(0.5 + EEG_BASELINE.gain * (norm - baseline), 0, 1);
      }
      return { cond, relative, get baseline() { return baseline; },
        get warming() { return warm.length < EEG_BASELINE.warmupFrames; } };
    }
    const engagement = createMapping(), arousal = createMapping();
    // External electrodes can sit entirely below the display scale. Center
    // before clipping so real variation still reaches the control. Ignore
    // sub-0.1% power ratios, where logging leakage would magnify tiny changes.
    function baselineInput(ratio) {
      if (!analyzeFrame && ratio.normalized !== undefined) return ratio.normalized;
      const { ratioLogMin, ratioLogMax } = DSP.SIGNAL_CONFIG;
      return (Math.log10(Math.max(ratio.ratio, 0.001)) - ratioLogMin) / (ratioLogMax - ratioLogMin);
    }
    const firstFrame = frameIndex + 1;

    function windowAt(k) {
      if (kind !== 'simulated') {
        if (!samples || samples.length < win) return null;
        const start = (k * Math.round(FRAME_SEC * fs)) % samples.length;
        if (start + win <= samples.length) return samples.subarray(start, start + win);
        const wrapped = new Float32Array(win);
        const tail = samples.subarray(start);
        wrapped.set(tail);
        wrapped.set(samples.subarray(0, win - tail.length), tail.length);
        return wrapped;
      }
      const p = params();
      return DSP.generateSyntheticEEG({
        fs, seconds: 4,
        alphaHz: p.alphaHz ?? 10, alphaAmpUv: p.alphaAmpUv ?? 18,
        lowBetaAmpUv: p.lowBetaAmpUv ?? 7, emgAmpUv: p.emgAmpUv ?? 0,
        seed: seed + (k % 17),
      });
    }

    function analyze(k) {
      if (analyzeFrame) return analyzeFrame(k);
      const segmentSamples = windowAt(k);
      if (!segmentSamples) return null;
      const psd = DSP.welchPsd(segmentSamples, fs, { winSize: 512, hopSize: 256 });
      return DSP.measureEeg(psd);
    }

    function frame(t, k, dtSec) {
      const lost = contactLost(t);
      const a = lost ? null : analyze(k);
      const usable = !!a && a.ratio.usable;
      const reason = lost ? 'No signal' : !a ? 'Waiting for four seconds of valid EEG' : a.iaf.ok ? (a.ratio.usable ? 'Clean' : 'Denominator low') : a.iaf.reason;
      const rel = usable ? engagement.relative(baselineInput(a.ratio)) : NaN;
      const arousalOk = !!a?.arousal?.usable;
      const arousalReason = a?.arousal?.reason ?? reason;
      const arousalValue = arousalOk ? arousal.relative(baselineInput(a.arousal)) : NaN;
      const mapped = arousal.cond.update({ value: arousalValue, usable: arousalOk, dtSec, reason: arousalReason });
      const c = engagement.cond.update({ value: rel, usable, dtSec, reason: gapNote || reason });
      gapNote = '';
      latest = {
        t, kind, frame: k,
        ...(analyzeFrame ? { channels: a?.channels || [] } : {}),
        psd: a ? a.psd : null,
        alphaPeakHz: a && a.iaf.ok ? a.iaf.peakHz : null,
        iaf: a ? a.iaf : null,
        ratio: a ? a.ratio.ratio : null,
        ratioNormalized: a ? a.ratio.normalized : null,
        baseline: engagement.baseline,
        warming: engagement.warming,
        arousalRaw: arousalOk ? a.arousal.ratio : null,
        arousal: arousalOk ? mapped.value : 0.5,
        arousalOk, arousalReason, arousalWarming: arousal.warming,
        arousalVariant: a?.channels?.length ? a.channels.join(' + ') + (a.channels.length === 1 ? ' · single channel' : '')
          : kind === 'simulated' ? 'Simulation' : analyzeFrame ? 'Waiting for input' : 'AF7 · local variant',
        relative: Number.isFinite(rel) ? rel : null,
        quality: !a ? 'no signal' : usable ? 'usable' : 'gated',
        control: c.value,
        state: c.state,
        heldSec: c.badSec,
        reason: c.state === 'fallback' ? 'Prolonged loss · control back at neutral' : c.reason,
      };
    }

    return {
      advanceTo(t) {
        if (!(t >= frameT + FRAME_SEC)) return latest;
        if (t - frameT > MAX_CATCH_UP_SEC && latest) {
          // A long pause (hidden tab, stopped clock) is missing data, not something to replay.
          const gap = t - frameT - FRAME_SEC;
          const skip = Math.floor(gap / FRAME_SEC);
          frameT += skip * FRAME_SEC; frameIndex += skip;
          arousal.cond.update({ value: NaN, usable: false, dtSec: gap });
          const c = engagement.cond.update({ value: NaN, usable: false, dtSec: gap, reason: 'No samples for ' + gap.toFixed(0) + ' s' });
          gapNote = c.state === 'fallback' ? '' : 'Recovering after a gap';
        }
        while (frameT + FRAME_SEC <= t + 1e-9) {
          frameT += FRAME_SEC; frameIndex++;
          frame(frameT, frameIndex, frameIndex === firstFrame ? 0 : FRAME_SEC);
        }
        return latest;
      },
      // Recompute the spectrum of the latest frame for display after a setting
      // changes. The conditioner and the timeline stay where they are.
      reanalyzeLatest() {
        if (!latest || kind !== 'simulated' || contactLost(latest.t)) return latest;
        const a = analyze(Math.max(0, frameIndex));
        return { ...latest, psd: a.psd, iaf: a.iaf, alphaPeakHz: a.iaf.ok ? a.iaf.peakHz : null, ratio: a.ratio.ratio, ratioNormalized: a.ratio.normalized,
          arousalRaw: a.arousal.ratio, arousalOk: a.arousal.usable, arousalReason: a.arousal.reason,
          arousal: a.arousal.usable ? latest.arousal : 0.5 };
      },
      peek() { return latest; },
    };
  }

  // One input port for local followers and push-driven relay metrics.
  // Acquisition time is on the source clock, arrival on the receiving clock.
  // Local frames advance only on the desk clock. Peeking never advances time.
  function createInput({ now }) {
    let follower = null, mode = null, latest = null;
    function disconnect() { follower = null; mode = null; latest = null; }
    function connect(source, next) {
      disconnect();
      mode = source;
      follower = next;
    }
    function read(t) {
      if (!follower) return null;
      if (mode === 'live') return follower.frame?.() ?? null;
      const value = follower.advanceTo(t);
      if (!value) return null;
      if (latest?.value !== value) {
        latest = { value, acquiredMs: value.t * 1000, arrivedMs: now(), seq: Math.round(value.t / FRAME_SEC) };
      }
      return latest;
    }
    function status() {
      const value = follower?.peek();
      return { mode, state: value?.state ?? (mode ? 'waiting' : 'disconnected') };
    }
    return { connect, disconnect, status, read };
  }

  return { createInput, FRAME_SEC, HEART, EEG_BASELINE, writerClockMs, decodeCsv, createCsvDecoder, createHeartCsvReader, parseHeartCsv, simulatedHeart, createHeartFollower, createEegFollower };
})();
if (typeof module !== 'undefined') module.exports = BodySignals;
