'use strict';
// Collective /live is a broadcast. Retain only roster metadata until the
// musician chooses a sharer. Never replay a snapshot's old physiological data.
const MuseLive = (() => {
  const B = typeof BodySignals === 'undefined' ? require('./body-signals.js') : BodySignals;
  const R = typeof MuseRecording === 'undefined' ? require('./muse-recording.js') : MuseRecording;
  const DEFAULT_URL = 'wss://cyborg-collective-relay.onrender.com/live';
  const CHANNELS = ['TP9', 'AF7', 'AF8', 'TP10'];
  const FS = 256, WINDOW = 4 * FS, HOP = FS * B.FRAME_SEC, STALE_MS = 4000;
  const validName = name => typeof name === 'string' && name.trim() && name.length <= 128;

  // Four seconds per channel. A bad electrode must supply a clean contiguous
  // window before rejoining an average. A missing batch breaks all four.
  function eegStream(channel, contactLost) {
    const wanted = name => channel === 'contact' || name === channel || (channel === 'frontal' && name.startsWith('AF'));
    const samples = CHANNELS.map(() => new Float32Array(WINDOW));
    const runs = [0, 0, 0, 0];
    let latest = null, received = 0, sequence = null, stamp = null, lastN = 0;
    let hsi = null, lastAt = -Infinity, goodContact = false, goodRun = 0;
    let problem = 'Waiting for raw EEG at 256 Hz';
    const follower = B.createEegFollower({
      kind: 'live', contactLost,
      analyzeFrame() {
        const windows = {};
        for (const [i, name] of CHANNELS.entries()) {
          if (runs[i] >= WINDOW) windows[name] = samples[i];
        }
        return R.analyze(windows, channel, goodRun >= WINDOW ? '' : R.contactReason);
      },
    });
    function quality(codes) {
      // Contact is a state. An unchanged HSI need not be rebroadcast.
      hsi = {};
      for (const name of CHANNELS) {
        const code = codes?.[name];
        hsi[name] = [1, 2, 4].includes(code) ? code : null;
      }
      Object.freeze(hsi);
      const codesSeen = Object.values(hsi);
      goodContact = R.goodContact(codesSeen.filter(c => c === 1 || c === 2).length, codesSeen.filter(c => c === 1).length);
      if (!goodContact) {
        goodRun = 0;
        // A quality message can arrive between batches. Withdraw the old
        // metric immediately, even when Engagement still has good contact.
        if (latest?.value.arousalOk) latest = { ...latest, value: { ...latest.value,
          arousalOk:false, arousal:0.5, arousalRaw:null, arousalReason:R.contactReason } };
      }
      CHANNELS.forEach((name, i) => {
        if (hsi[name] !== 1 && hsi[name] !== 2) runs[i] = 0;
      });
    }
    function append(frame, now) {
      const { x, fs, seq } = frame;
      const names = frame.ch ?? frame.channels ?? CHANNELS;
      const time = frame.ts0 ?? frame.ts;
      if (seq != null && (!Number.isSafeInteger(seq) || (sequence !== null && seq <= sequence))) return;
      if (stamp !== null && Number.isFinite(time) && (time < stamp || (seq == null && time === stamp))) return;
      if (fs !== FS) {
        problem = 'Raw EEG must be 256 Hz';
        lastAt = -Infinity;
        runs.fill(0);goodRun = 0;
        return;
      }
      const n = x?.[0]?.length;
      if (!Array.isArray(x) || x.length !== 4 || !(n > 0 && n <= FS * 2) ||
          !x.every(row => Array.isArray(row) && row.length === n) ||
          !Array.isArray(names) || names.length !== 4 || !CHANNELS.every(name => names.includes(name))) return;
      const gap = (sequence !== null && seq != null && seq !== sequence + 1) ||
        (stamp !== null && Number.isFinite(time) && time - stamp > 500 + 1000 * lastN / FS);
      if (gap) { runs.fill(0); goodRun = 0; }
      sequence = seq ?? null;
      stamp = Number.isFinite(time) ? time : null;
      lastN = n;
      lastAt = now;
      problem = '';
      const rows = CHANNELS.map(name => x[names.indexOf(name)]);
      for (let offset = 0; offset < n;) {
        const count = Math.min(n - offset, HOP - received % HOP);
        CHANNELS.forEach((name, i) => {
          if (!hsi || (hsi[name] !== 1 && hsi[name] !== 2)) {
            runs[i] = 0;
            return;
          }
          const buffer = samples[i];
          buffer.copyWithin(0, count);
          for (let j = 0; j < count; j++) {
            const v = rows[i][offset + j];
            buffer[WINDOW - count + j] = v;
            runs[i] = Number.isFinite(v) && Number.isFinite(buffer[WINDOW - count + j]) ? runs[i] + 1 : 0;
          }
        });
        offset += count;
        received += count;
        if (goodContact) goodRun += count;
        if (received % HOP === 0) {
          const value = follower.advanceTo(received / FS - B.FRAME_SEC);
          latest = { value, acquiredMs: stamp, arrivedMs: now, seq: sequence ?? received / HOP };
        }
      }
    }
    function reason(now) {
      if (problem) return problem;
      if (now - lastAt >= STALE_MS) return 'EEG stale';
      if (!hsi) return 'Waiting for contact quality';
      const inContact = CHANNELS.some(name => wanted(name) && (hsi[name] === 1 || hsi[name] === 2));
      if (!inContact) return 'Check contact on ' + CHANNELS.filter(wanted).join(' or ') + ' or choose another channel';
      if (!CHANNELS.some((name, i) => wanted(name) && runs[i] >= WINDOW))
        return 'Waiting for four seconds of EEG in contact';
      const f = follower.peek();
      // Between two analysis hops an old average can still include a lost electrode.
      if (f?.channels?.some(name => runs[CHANNELS.indexOf(name)] < WINDOW)) return 'Updating EEG channels';
      return f?.quality === 'usable' ? '' : f?.reason || 'Check electrode contact';
    }
    return { append, quality, reason, frame: () => latest, peek: () => latest?.value ?? null, get hsi() { return hsi; }, get lastAt() { return lastAt; } };
  }

  function heartStream(contactLost) {
    const timeline = { kind: 'live', samples: [] };
    const follower = B.createHeartFollower(timeline, { contactLost });
    let latest = null, start = null, lastAt = -Infinity, valid = false;
    let seq = 0, stamp = null;
    function append(frame, now) {
      if (Number.isFinite(frame.ts) && stamp !== null && frame.ts <= stamp) return;
      stamp = Number.isFinite(frame.ts) ? frame.ts : null;
      seq++;
      if (start === null) start = now;
      lastAt = now;
      valid = frame.ok === true && Number.isFinite(frame.bpm) && frame.bpm >= B.HEART.minBpm && frame.bpm <= B.HEART.maxBpm;
      // Only the unconsumed fraction of a 250 ms frame is pending. Bound
      // it even when a relay floods a frame with duplicate readings.
      if (timeline.samples.length >= 16) timeline.samples.shift();
      const source = typeof frame.source === 'string' ? frame.source.slice(0, 64) : undefined;
      timeline.samples.push({ t: (now - start) / 1000, ok: valid, bpm: valid ? frame.bpm : null, source });
      tick(now);
    }
    function tick(now) {
      if (start !== null && now - lastAt < STALE_MS) {
        const value = follower.advanceTo((now - start) / 1000);
        if (value !== latest?.value) latest = { value, acquiredMs: stamp, arrivedMs: lastAt, seq };
      }
    }
    function reason(now) {
      if (lastAt === -Infinity) return 'Waiting for heart readings';
      if (now - lastAt >= STALE_MS) return 'Heart stale';
      if (!valid || contactLost()) return 'No heart contact';
      return follower.peek().state === 'live' ? '' : follower.peek().reason;
    }
    return { append, tick, reason, frame: () => latest, peek: follower.peek, get lastAt() { return lastAt; } };
  }

  function create({ onChange = () => {}, channel = 'frontal', eegLost = () => false, heartLost = () => false,
    now = () => performance.now(), wall = Date.now, Socket = globalThis.WebSocket, timers = globalThis } = {}) {
    const roster = new Map();
    let sharers = null, reconnectSince = -Infinity;
    let socket = null, timer = null, retry = null, url, selected = '', previous = '';
    let connection = 'disconnected', lastFrame = -Infinity, opening = null;
    let lastOptics = -Infinity, lastQuality = -Infinity;
    // An unflagged packet after a drop must never undo a music opt-out.
    const denied = new Set();
    let eeg, heart;
    function reset() {
      lastFrame = lastOptics = lastQuality = -Infinity;
      eeg = eegStream(channel, eegLost);
      heart = heartStream(heartLost);
    }
    reset();
    function status() {
      const at = now(), info = roster.get(selected);
      const connected = connection === 'receiving';
      let state = connection, reason = '';
      if (!connected) reason = 'Relay ' + connection;
      else if (!selected) reason = roster.size ? 'Choose your MuseLog name or pseudonym' :
        opening !== null ? 'Waiting for the stream list' : 'No streams listed. Start sharing in MuseLog.';
      else if (!info) { state = 'stale'; reason = 'Stream not listed. Check the name or select the current pseudonym.'; }
      else if (info.playable === false) { state = 'degraded'; reason = 'Music is disabled for this share'; }
      else if (at - lastFrame >= STALE_MS) { state = 'stale'; reason = 'No incoming frames for four seconds'; }
      const eegReason = reason || (info?.tier && info.tier !== 'raw' ? 'Choose the raw tier in MuseLog for EEG' : eeg.reason(at));
      const heartReason = reason || heart.reason(at);
      if (!reason) {
        if (!eegReason && eeg.peek()?.warming) state = 'warming up';
        else if (!eegReason && !heartReason) state = 'usable';
        else if (eegReason || heartReason) state = 'degraded';
        reason = [eegReason, heartReason].filter(Boolean).join(' · ');
      }
      return { state, reason, selected, connected, sharers: sharers ??= Object.freeze([...roster.keys()].sort()),
        eegOk: !eegReason, heartOk: !heartReason, eegReason, heartReason };
    }
    // A compact view for Lab only. No samples, rates in bpm, or identities.
    function diagnostics(s = status()) {
      if (!s.connected || !s.selected || s.state === 'stale' || roster.get(s.selected)?.playable === false) return null;
      const at = now();
      return {
        contact: at - Math.max(eeg.lastAt, lastQuality) < STALE_MS ? eeg.hsi : null,
        used: s.eegOk ? eeg.peek()?.channels || [] : [],
        raw: at - eeg.lastAt < STALE_MS,
        optics: at - lastOptics < STALE_MS,
        heartSeen: Number.isFinite(heart.lastAt)
      };
    }
    function publish() {
      heart.tick(now());
      const value = status(), key = JSON.stringify([value, diagnostics(value)]);
      if (previous !== key) { previous = key; onChange(value); }
    }
    // A MuseLog display name is optional and can change. Resolve it only
    // on an explicit selection, then stay bound to the relay pseudonym.
    const displayName = id => roster.get(id)?.display || '';
    function resolveName(value) {
      const key = validName(value) ? value.trim() : '';
      if (!key || roster.has(key)) return key;
      let match = '';
      for (const [id, person] of roster) {
        if (person.display.toLowerCase() !== key.toLowerCase()) continue;
        if (match) return null;
        match = id;
      }
      return match || key;
    }
    function select(name) {
      const next = validName(name) ? name.trim() : '';
      if (next && next === selected) return;
      selected = next;
      reset();
      lastFrame = now();
      publish();
    }
    function member(person) {
      const name = person.pseudonym, old = roster.get(name);
      const flag = person.playable ?? person.last?.playable;
      if (flag === false) denied.add(name);
      if (flag === true) denied.delete(name);
      const playable = denied.has(name) ? false : (flag === true || old?.playable);
      const tier = person.tier ?? old?.tier;
      if (old && name === selected && (old.playable !== playable || old.tier !== tier)) reset();
      if (!old) sharers = null;
      const display = Object.hasOwn(person,'name') || person.t === 'join' || !person.t
        ? (validName(person.name) ? person.name.trim() : '') : old?.display || '';
      if (display !== old?.display) previous = '';
      roster.set(name, { playable, tier, display });
    }
    function ingest(frame) {
      if (!frame || typeof frame.t !== 'string') return;
      if (frame.t === 'snapshot' && Array.isArray(frame.people)) {
        sharers = null;
        const present = new Set();
        for (const person of frame.people) {
          if (!validName(person?.pseudonym)) continue;
          present.add(person.pseudonym);
          member(person);
        }
        for (const name of roster.keys()) if (!present.has(name)) roster.delete(name);
        if (!present.has(selected)) reset();
        publish();
        return;
      }
      const name = frame.pseudonym;
      if (!validName(name)) return;
      if (frame.t === 'leave') {
        sharers = null;
        roster.delete(name);
        if (name === selected) reset();
        publish();
        return;
      }
      // Reject replayed permission changes before they can affect a new socket.
      // A revocation still takes effect immediately.
      const stamp = frame.ts0 ?? frame.ts;
      if (Number.isFinite(stamp) && (stamp < reconnectSince || wall() - stamp >= STALE_MS)
          && (frame.playable ?? frame.last?.playable) !== false) return;
      const known = roster.has(name);
      const metadata = !known || frame.playable != null || frame.tier != null || frame.t === 'profile' || frame.t === 'join';
      if (metadata) member(frame);
      if (name !== selected || roster.get(name).playable === false) {
        if (metadata || name === selected) publish();
        return;
      }
      const at = now();
      if (at - lastFrame >= STALE_MS) reset();
      lastFrame = at;
      if ((frame.t === 'quality' || frame.t === 'eeg') && Number.isFinite(eeg.lastAt) && at - eeg.lastAt >= STALE_MS)
        eeg = eegStream(channel, eegLost);
      if (frame.t === 'quality') {
        lastQuality = at;
        eeg.quality(frame.hsi);
      }
      if (frame.t === 'optics') lastOptics = at;
      if (frame.t === 'eeg' && (!roster.get(name).tier || roster.get(name).tier === 'raw')) {
        if (eeg.hsi && at - Math.max(lastQuality, eeg.lastAt) >= STALE_MS) eeg = eegStream(channel, eegLost);
        eeg.append(frame, at);
      }
      if (frame.t === 'hr') {
        if (at - heart.lastAt >= STALE_MS) heart = heartStream(heartLost);
        heart.append(frame, at);
      }
      publish();
    }
    function open() {
      let ws;
      try { ws = new Socket(url); }
      catch (error) {
        if (connection !== 'reconnecting') throw error;
        retry = timers.setTimeout(open, 2000);
        return;
      }
      socket = ws;
      opening = now();
      ws.onopen = () => {
        if (socket !== ws) return;
        if (connection === 'reconnecting') reconnectSince = wall();
        connection = 'receiving';
        publish();
      };
      ws.onmessage = event => {
        if (socket !== ws || typeof event.data !== 'string') return;
        let frame;
        try { frame = JSON.parse(event.data); } catch { return; }
        if ((frame?.t === 'snapshot' && Array.isArray(frame.people)) || validName(frame?.pseudonym)) opening = null;
        ingest(frame);
      };
      ws.onclose = () => lost(ws);
    }
    function lost(ws) {
      if (socket !== ws) return;
      socket = null;
      opening = null;
      reset();
      roster.clear();
      sharers = null;
      connection = 'reconnecting';
      retry = timers.setTimeout(open, 2000);
      publish();
    }
    function watch() {
      if (socket && opening !== null && now() - opening >= 12000) {
        const stalled = socket;
        lost(stalled);
        stalled.close();
      } else publish();
    }
    function disconnect() {
      timers.clearInterval(timer);
      timers.clearTimeout(retry);
      const old = socket;
      socket = null;
      old?.close();
      roster.clear();
      sharers = null;
      denied.clear();
      reconnectSince = -Infinity;
      connection = 'disconnected';
      select('');
    }
    function connect(address = DEFAULT_URL) {
      const target = new URL(address);
      if (!['ws:', 'wss:'].includes(target.protocol) || target.username || target.password || target.hash)
        throw Error('Enter a ws:// or wss:// relay address.');
      disconnect();
      url = target.href;
      open();
      connection = 'connecting';
      timer = timers.setInterval(watch, 250);
      publish();
    }
    function setChannel(next) {
      if (next === channel) return;
      channel = next;
      const contact = eeg.hsi;
      eeg = eegStream(channel, eegLost);
      if (contact) eeg.quality(contact);
      publish();
    }

    // Only acquisition advances the followers. Score, meters, previews and
    // look-ahead may read the latest result at any musical position.
    const readEeg = () => status().eegOk ? eeg.peek() : null;
    const idle = B.createHeartFollower({ kind: 'live', samples: [] }).peek();
    const readHeart = () => {
      const { heartOk, heartReason } = status();
      return heartOk ? heart.peek() : { ...idle, state: 'unavailable', reason: heartReason };
    };
    return { connect, disconnect, select, setChannel, status, diagnostics, displayName, resolveName,
      eegFollower: { frame: () => eeg.frame(), peek: readEeg, advanceTo: readEeg, reanalyzeLatest: readEeg },
      heartFollower: { frame: () => heart.frame(), peek: readHeart, advanceTo: readHeart } };
  }
  return { create, DEFAULT_URL };
})();
if (typeof module !== 'undefined') module.exports = MuseLive;
