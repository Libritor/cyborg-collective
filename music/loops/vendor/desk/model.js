'use strict';
// The desk's pure pieces: stored-take validation, older-format classification,
// unified undoable commands, and view models. No DOM, no storage, no clock,
// so Node tests cover them directly.
const DeskModel = (() => {
  const getGroove = () => (typeof Groove !== 'undefined' ? Groove : require('../groove-engine.js'));
  const getVoices = () => (typeof Voices !== 'undefined' ? Voices : require('../voices.js'));

  const MAX_TAKE_EVENTS = 128;

  function validLengths(e) {
    if (e.covered !== undefined && (!Array.isArray(e.covered) || e.covered.length !== 2 ||
      !e.covered.every(b => typeof b === 'boolean'))) return false;
    if (e.resetLengths !== undefined && typeof e.resetLengths !== 'boolean') return false;
    if (e.lengths !== undefined && (!Array.isArray(e.lengths) || e.lengths.length !== 3 ||
      !e.lengths.every(n => n === null || (Number.isInteger(n) && n >= 1 && n <= 384)))) return false;
    const timed = e.lengths !== undefined || (Array.isArray(e.free) && e.free.some(n => n?.ticks !== undefined));
    return !timed || (Number.isFinite(e.bpm) && e.bpm >= 55 && e.bpm <= 195);
  }

  function validTake(t, chords) {
    return !!t && Array.isArray(t.events) && t.events.length > 0 && t.events.length <= MAX_TAKE_EVENTS &&
      t.events.every(e => e && e.version === 3 && validLengths(e) &&
        Number.isFinite(e.time) && e.time > 0 && Array.isArray(e.level) && Array.isArray(e.pad) &&
        Object.hasOwn(chords, e.chord) &&
        !!e.voices && typeof e.voices === 'object' &&
        typeof e.voices.pulse?.base === 'string' &&
        typeof e.voices.bass?.base === 'string' &&
        typeof e.voices.pad?.base === 'string' &&
        (e.free === undefined || (Array.isArray(e.free) &&
          e.free.every(fn => fn && (fn.lane === 0 || fn.lane === 1) && Number.isInteger(fn.midi) &&
            (fn.ticks === undefined || (Number.isInteger(fn.ticks) && fn.ticks >= 1 && fn.ticks <= 3072)) &&
            Number.isFinite(fn.offset) && fn.offset >= 0 && Number.isFinite(fn.duration) && fn.duration > 0 &&
            Number.isInteger(fn.velocity) && fn.velocity >= 1 && fn.velocity <= 127))) &&
        (e.triplets === undefined || Array.isArray(e.triplets) &&
          e.triplets.every(h => h && Number.isFinite(h.offset) && h.offset >= 0 && (h.level === 1 || h.level === 2))) &&
        (e.gains === undefined || (Array.isArray(e.gains) && e.gains.length === 7 &&
          e.gains.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 2))));
  }

  function assertValidTake(t, chords) {
    if (!t || !Array.isArray(t.events) || t.events.length === 0 || t.events.length > MAX_TAKE_EVENTS) {
      throw new Error('Invalid take.');
    }
    const first = t.events[0];
    const ver = first && typeof first === 'object' ? (first.version ?? 1) : null;
    if (Number.isInteger(ver) && ver < 3) {
      throw new Error(`This take was made with an older Chain of Loops (version ${ver}). This desk opens version 3 takes only.`);
    }
    if (Number.isInteger(ver) && ver > 3) {
      throw new Error(`Take event version ${ver} needs a newer Chain of Loops.`);
    }
    if (!validTake(t, chords)) throw new Error('Invalid take.');
    return t;
  }

  const validTakes = (list, chords) => Array.isArray(list) ? list.filter(t => validTake(t, chords)) : [];

  function classifyStoredProject(rawInput) {
    const raw = typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
    let data = rawInput;
    if (typeof rawInput === 'string') {
      try { data = JSON.parse(rawInput); }
      catch { return { status: 'invalid', error: 'Invalid JSON project file.' }; }
    }
    if (data?.format === '6ense-daw' && Number.isInteger(data.version) && data.version >= 1 && data.version <= 3) {
      return {
        status: 'older',
        version: data.version,
        name: String(data.name || 'Untitled loop'),
        raw,
      };
    }
    try {
      const loaded = getGroove().deserializeProject(data);
      return { status: 'valid', loaded, raw };
    } catch (err) {
      return { status: 'invalid', error: err.message };
    }
  }

  // Phase D · FILE-3: the saved-project catalogue as three name-keyed maps with
  // no prototype, so any name, `__proto__` included, is an ordinary key. A
  // change is planned on a copy, written, and only then published by the desk.
  // Entries this desk cannot read (a newer format, a damaged entry) are kept
  // and written back unchanged.
  const bag = () => Object.create(null);
  function readProjectCatalogue(text) {
    const cat = { saved: bag(), older: bag(), unknown: bag() };
    let data = null;
    try { data = JSON.parse(text || '{}'); } catch { return cat; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return cat;
    for (const [name, value] of Object.entries(data)) {
      const raw = typeof value === 'string' ? value : JSON.stringify(value);
      const res = classifyStoredProject(value);
      if (res.status === 'valid') cat.saved[name] = raw;
      else if (res.status === 'older') cat.older[name] = { name, version: res.version, raw };
      else cat.unknown[name] = value;
    }
    return cat;
  }
  const copyCatalogue = cat => ({
    saved: Object.assign(bag(), cat.saved), older: Object.assign(bag(), cat.older), unknown: Object.assign(bag(), cat.unknown || {}),
  });
  function catalogueText(cat) {
    const out = bag();
    for (const [k, v] of Object.entries(cat.unknown || {})) out[k] = v;
    for (const [k, v] of Object.entries(cat.older)) out[k] = v.raw;
    for (const [k, v] of Object.entries(cat.saved)) out[k] = v;
    return JSON.stringify(out);
  }
  // `known`: the stored text of each name as this tab last read or wrote it.
  // Overwriting a name whose stored text has changed since is a conflict.
  // W1 · a name held by an older-format entry or by one this desk cannot read
  // is occupied: the save is refused (occupied: 'older' | 'unknown') unless the
  // player chose Replace (opts.replace), so nothing is deleted silently.
  function occupiedBy(stored, name) {
    if (Object.hasOwn(stored.older, name)) return 'older';
    if (Object.hasOwn(stored.unknown || {}, name)) return 'unknown';
    return null;
  }
  function planProjectSave(stored, known, name, json, { replace = false } = {}) {
    const there = Object.hasOwn(stored.saved, name) ? stored.saved[name] : undefined;
    if (there !== undefined && there !== (Object.hasOwn(known, name) ? known[name] : undefined)) return { conflict: true, occupied: null, next: null };
    const occupied = occupiedBy(stored, name);
    if (occupied && !replace) return { conflict: false, occupied, next: null };
    const next = copyCatalogue(stored);
    if (occupied) { delete next.older[name]; delete next.unknown[name]; }
    next.saved[name] = json;
    return { conflict: false, occupied: null, replaced: occupied, next };
  }
  // W1 · project revisions and safe replacement, as pure bookkeeping for one
  // tab session. The desk (desk/state.js, desk/scheduler.js) and the
  // deterministic session harness (tests/helpers/session.cjs) drive the same
  // transitions. revision: raised by every committed edit and by every song
  // installed. A request is one staged replacement: it is prepared (decoded,
  // compiled) outside the scheduler, the outgoing song is stored at some
  // revision (ack: storage accepted; kept: at least held in memory), and the
  // swap is eligible only while that revision is still the current one.
  // A newer request cancels the pending one.
  function createSession(id) {
    return { id: String(id), revision: 0, seq: 0, request: null };
  }
  const isCurrent = (s, id) => !!s.request && s.request.id === id;
  // A committed edit. True when a pending replacement must store the song again.
  function edit(s) { s.revision++; return !!s.request; }
  function stage(s, name, { override = false } = {}) {
    const superseded = s.request;
    if (superseded) superseded.state = 'cancelled';
    const request = { id: ++s.seq, session: s.id, name, state: 'preparing', prepared: false, ack: null, kept: null, refused: false, override: !!override };
    s.request = request;
    return { request, superseded };
  }
  function markPrepared(s, id) {
    if (!isCurrent(s, id)) return false;
    s.request.prepared = true;
    if (s.request.state === 'preparing') s.request.state = 'waiting';
    return true;
  }
  // One attempt to store the outgoing song as it stood at `revision`.
  function markStored(s, id, revision, ok) {
    if (!isCurrent(s, id)) return false;
    const r = s.request;
    r.kept = revision;
    if (ok) { r.ack = revision; r.refused = false; } else r.refused = true;
    return true;
  }
  const needsStore = s => !!s.request && s.request.kept !== s.revision;
  function eligible(s) {
    const r = s.request;
    if (!r || !r.prepared) return false;
    return r.ack === s.revision || (r.override && r.kept === s.revision);
  }
  // Open anyway: the copy of the outgoing song is kept for this visit only.
  function allowUnstored(s, id) {
    if (!isCurrent(s, id)) return false;
    s.request.override = true;
    return true;
  }
  function cancelRequest(s, id = s.request?.id) {
    if (!isCurrent(s, id)) return null;
    const r = s.request; s.request = null; r.state = 'cancelled';
    return r;
  }
  // The downbeat swap: the request is done and a new song is open.
  function completeSwap(s) {
    const r = s.request; s.request = null;
    if (r) r.state = 'swapped';
    s.revision++;
    return r;
  }
  // Stop while a request waits: it is opened stopped, through the same
  // recovery check as any stopped load (force only after Open anyway).
  function takeOnStop(s) {
    const r = s.request; s.request = null;
    if (!r) return null;
    r.state = 'stopped';
    return { request: r, force: r.override };
  }
  // What a waiting request is waiting for, for the status line.
  function waitState(s) {
    const r = s.request;
    if (!r) return null;
    if (!r.prepared) return 'preparing';
    if (eligible(s)) return 'ready';
    if (r.refused && !r.override && r.kept === s.revision) return 'refused';
    return 'storing';
  }
  // Browser and deterministic clock share the same deferred tasks. A pending
  // store can serve the newest selection, but preparation is request-specific.
  function replacements(s, { deferPrepare, deferStore, prepare, checkpoint, onStored }) {
    let queued = false;
    function queueStore() {
      if (queued || !s.request) return;
      queued = true;
      deferStore(() => {
        queued = false;
        if (!needsStore(s)) return;
        const req = s.request, revision = s.revision;
        const ok = checkpoint(req.name, req);
        if (markStored(s, req.id, revision, ok)) onStored(req, ok);
      });
    }
    function begin(next) {
      const result = stage(s, next.name, { override: !!next.force });
      const req = result.request;
      req.next = next;
      req.prep = null;
      deferPrepare(() => {
        if (!isCurrent(s, req.id)) return;
        req.prep = prepare(next);
        markPrepared(s, req.id);
      });
      queueStore();
      return result;
    }
    function takeReady(transport, canSwap = eligible) {
      if (transport.scoreStep !== 0 || !canSwap(s)) return null;
      const req = completeSwap(s);
      const incoming = req.prep.project;
      transport.queueBpm(incoming.bpm);
      transport.setPeriodBars(incoming.sources.wave.periodBars);
      return req;
    }
    return { begin, queueStore, takeReady };
  }
  const session = { create: createSession, edit, replacements, stage, markPrepared, markStored, needsStore, eligible, allowUnstored, cancel: cancelRequest, completeSwap, takeOnStop, waitState };

  // W1 · recovery copies are keyed per tab session (FILE-FORMAT.md §2a).
  // Older desks wrote one shared key; it is still read, never written.
  const RECOVERY_LEGACY_KEY = '6ense.daw.recovery.v1';
  const RECOVERY_TAB_PREFIX = '6ense.daw.recovery.v1.tab.';
  const RECOVERY_KEEP = 8;
  const recoveryKey = id => RECOVERY_TAB_PREFIX + id;
  const isRecoveryKey = key => key === RECOVERY_LEGACY_KEY || String(key).startsWith(RECOVERY_TAB_PREFIX);
  function parseRecovery(text) {
    try {
      const rec = JSON.parse(text || 'null');
      return rec && typeof rec.file === 'string' && typeof rec.name === 'string' ? rec : null;
    } catch { return null; }
  }
  // entries: [{ key, text }] from storage. The order a tab tries them when it
  // opens: its own copy first (a reload keeps it), then the newest of the rest.
  function recoveryCandidates(entries, id) {
    const own = recoveryKey(id), out = [];
    for (const { key, text } of entries) {
      if (!isRecoveryKey(key)) continue;
      const rec = parseRecovery(text);
      if (rec) out.push({ key, rec, own: key === own });
    }
    const at = c => (typeof c.rec.at === 'string' ? c.rec.at : '');
    return out.sort((a, b) => (b.own - a.own) || (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
  }
  // Keys to remove when this tab writes its own copy: other tabs' copies past
  // the newest RECOVERY_KEEP − 1. The shared legacy key is left alone.
  function recoveryPrune(entries, id, keep = RECOVERY_KEEP) {
    const own = recoveryKey(id);
    const tabs = recoveryCandidates(entries.filter(e => e.key !== own && e.key !== RECOVERY_LEGACY_KEY), id);
    const valid = new Set(tabs.map(c => c.key));
    const broken = entries.filter(e => String(e.key).startsWith(RECOVERY_TAB_PREFIX) && e.key !== own && !valid.has(e.key)).map(e => e.key);
    return [...tabs.slice(Math.max(0, keep - 1)).map(c => c.key), ...broken];
  }
  const recovery = { LEGACY_KEY: RECOVERY_LEGACY_KEY, TAB_PREFIX: RECOVERY_TAB_PREFIX, KEEP: RECOVERY_KEEP, key: recoveryKey, isKey: isRecoveryKey, parse: parseRecovery, candidates: recoveryCandidates, prune: recoveryPrune };

  function planProjectDelete(stored, name) {
    const next = copyCatalogue(stored);
    delete next.saved[name];
    return next;
  }
  // Takes have no keys: keep every stored take, then add ours that are new.
  function mergeTakes(stored, ours) {
    const seen = new Set(stored.map(t => JSON.stringify(t)));
    return [...stored, ...ours.filter(t => !seen.has(JSON.stringify(t)))];
  }
  // A take's name says how long it is. Repeating one bar four times is 64
  // steps of music that touched one bar, not "1 bar".
  function takeName(index, events) {
    const steps = events.length, bars = steps / 16;
    const distinct = [...new Set(events.map(e => e.bar))];
    const long = (Number.isInteger(bars) ? bars : bars.toFixed(1)) + (bars === 1 ? ' bar' : ' bars') + ' long';
    return 'Take ' + index + ' · ' + steps + ' steps (' + long + ') · ' +
      (distinct.length === 1 ? 'bar ' + (distinct[0] + 1) + ' only' : distinct.length + ' different bars');
  }

  function classifyStoredTake(rawInput, chords) {
    const raw = typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);
    let data = rawInput;
    if (typeof rawInput === 'string') {
      try { data = JSON.parse(rawInput); }
      catch { return { status: 'invalid' }; }
    }
    if (validTake(data, chords)) {
      return { status: 'valid', take: data, raw };
    }
    if (data && Array.isArray(data.events) && data.events.length > 0 && data.events.length <= MAX_TAKE_EVENTS) {
      const plausibleOld = data.events.every(e =>
        e && Number.isFinite(e.time) && e.time > 0 && Array.isArray(e.level) && Array.isArray(e.pad) &&
        Object.hasOwn(chords, e.chord)
      );
      if (plausibleOld && data.events.every(e => [1,2].includes(e.version ?? 1))) {
        return {
          status: 'older',
          version: data.events[0]?.version ?? 1,
          name: String(data.name || 'Older take'),
          raw,
        };
      }
    }
    return { status: 'invalid' };
  }

  // Splits a serialized JSON array string into exact per-element raw substrings,
  // so older entries in localStorage can be downloaded unchanged byte for byte.
  function splitJsonArrayElements(rawArrayJson) {
    if (typeof rawArrayJson !== 'string') return [];
    const s = rawArrayJson.trim();
    if (!s.startsWith('[') || !s.endsWith(']')) return [];
    const out = [];
    let i = 1;
    const len = s.length - 1;
    while (i < len) {
      while (i < len && /\s|,/.test(s[i])) i++;
      if (i >= len) break;
      const start = i;
      let depth = 0;
      let inStr = false;
      let esc = false;
      while (i < len) {
        const ch = s[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === '{' || ch === '[') depth++;
          else if (ch === '}' || ch === ']') depth--;
          else if (ch === ',' && depth === 0) break;
        }
        i++;
      }
      const elem = s.slice(start, i).trim();
      if (elem) out.push(elem);
    }
    return out;
  }

  // Snapshots of state, newest last. Undo steps back one change at a time.
  function history(limit = 20) {
    let items = [];
    return {
      push(snapshot) { items = [...items, snapshot].slice(-limit); },
      pop() { const top = items[items.length - 1]; items = items.slice(0, -1); return top; },
      peek: () => items[items.length - 1],
      size: () => items.length,
      clear() { items = []; },
    };
  }

  // UX-2 bar navigation, kept apart from the song and its undo history. Four
  // separate things: the edit selection, the presented (playing) bar, a cue
  // request and the loop target. The scheduler commits a downbeat ahead of the
  // audio clock (schedule) and the screen presents it later (present); a request
  // that arrives in between waits for the following downbeat. Bars are 0-based.
  const wrap8 = b => ((b % 8) + 8) % 8;
  const barNav = {
    initial: (o = {}) => ({ selected: 0, playing: null, cue: null, loop: null, pendingLoop: null, committed: null, follow: true, running: false, ...o }),
    // Browse or edit. Playing: never touches audio or the queue, turns Follow off.
    // Stopped: sets the start (and moves an active loop with it).
    select(s, bar) {
      bar = wrap8(bar);
      if (s.running) return { ...s, selected: bar, follow: false };
      return { ...s, selected: bar, cue: null, loop: s.loop === null ? null : bar };
    },
    // Jump at the next available downbeat. An active or pending loop moves with it.
    cue(s, bar) {
      bar = wrap8(bar);
      if (!s.running) return barNav.select(s, bar);
      return { ...s, cue: bar, loop: s.loop === null ? null : bar, pendingLoop: s.pendingLoop === null ? null : bar };
    },
    // Loop this bar from the next available downbeat; the newest request replaces a cue.
    loop(s, bar) {
      bar = wrap8(bar);
      if (!s.running) return { ...s, selected: bar, cue: null, loop: bar };
      if (s.loop === bar && s.cue === null && s.pendingLoop === null) return s;
      return { ...s, cue: null, pendingLoop: bar };
    },
    // Resume normal progression. An explicit cue still plays.
    exitLoop: s => ({ ...s, loop: null, pendingLoop: null }),
    follow: (s, on) => ({ ...s, follow: !!on, selected: on && s.running && s.playing !== null ? s.playing : s.selected }),
    start: s => ({ ...s, running: true, playing: null, cue: null, pendingLoop: null, committed: null, loop: s.loop === null ? null : s.selected }),
    stop: s => ({ ...s, running: false, playing: null, cue: null, pendingLoop: null, committed: null }),
    // The scheduler reaches a downbeat. natural: the bar the transport would play next.
    schedule(s, natural) {
      const cued = s.cue !== null || s.pendingLoop !== null;
      const bar = s.cue ?? s.pendingLoop ?? s.loop ?? wrap8(natural);
      const loop = s.pendingLoop ?? s.loop;
      return { bar, cued, loop, state: { ...s, cue: null, pendingLoop: null, loop, committed: { bar, cued, loopStart: s.pendingLoop !== null } } };
    },
    // A step reaches the screen. A presented downbeat clears what was committed for it.
    present(s, { bar, downbeat = false }) {
      const next = { ...s, playing: bar };
      if (downbeat) next.committed = null;
      if (s.follow) next.selected = bar;
      return next;
    },
    // What the rail shows. committedBar is named only when a newer request waits behind it.
    view(s) {
      const c = s.committed, waiting = s.cue !== null || s.pendingLoop !== null;
      const pendingLoop = s.pendingLoop ?? (c?.loopStart ? c.bar : null);
      return {
        selectedBar: s.selected,
        playingBar: s.running ? s.playing : null,
        queuedBar: s.cue ?? (c?.cued && !c.loopStart ? c.bar : null),
        committedBar: waiting && c ? c.bar : null,
        pendingLoop,
        loopBar: s.loop,
        looping: s.loop !== null && (!s.running || (s.playing === s.loop && !c?.loopStart)),
        follow: s.follow,
      };
    },
  };

  // One bar-rail button. Its accessible name is the words it shows, then a
  // visually hidden status, so the name always contains the visible text.
  function barButton({ index, chord, playing = false, editing = false, queued = false, looping = false, loopNext = false, hasVolumes = false, freeNotes = 0 }) {
    const label = 'Bar ' + (index + 1);
    const status = (playing ? ', playing' : '') + (editing ? ', editing' : '') + (looping ? ', looping' : '') + (queued ? ', cued' : '') + (loopNext ? ', loop next' : '') +
      (hasVolumes ? ', volumes changed' : '') + (freeNotes ? ', ' + freeNotes + (freeNotes === 1 ? ' free note' : ' free notes') : '');
    return { label, chord, status, name: label + ' ' + chord + status };
  }

  // The rail's three status lines. s: { running, replay, preview, bar, step,
  // chord, selectedBar, queuedBar, committedBar, pendingLoop, loopBar, looping,
  // stagedName, follow, playingBar } (the navigation fields from barNav.view).
  function railText(s) {
    const locked = !!s.replay || !!s.preview;
    const mode = s.replay ? 'Take' : s.preview ? 'Pad' : 'Playing';
    const loopMark = !locked && s.looping ? ' · loop' : '';
    const position = (!s.running && s.replay ? 'Take stopped'
      : s.running ? mode + ' · bar ' + ((s.bar ?? s.selectedBar) + 1) + loopMark
      : 'Start at bar ' + (s.selectedBar + 1) + loopMark)
      + (s.running && s.chord != null ? ' · ' + s.chord + ' · beat ' + (Math.floor(s.step / 4) + 1) : '');
    const first = s.committedBar != null ? 'bar ' + (s.committedBar + 1) + ' (already scheduled), then ' : '';
    const cue = s.stagedName ? 'Next downbeat → load “' + s.stagedName + '”'
      : locked ? ''
      : s.queuedBar != null ? 'Next downbeat → ' + first + 'bar ' + (s.queuedBar + 1) + (s.loopBar != null && s.loopBar === s.queuedBar ? ' · loop' : '')
      : s.pendingLoop != null ? 'Next downbeat → ' + first + 'loop bar ' + (s.pendingLoop + 1)
      : s.running ? 'Cue a bar to jump there.' : 'Select a bar to start there.';
    const status = locked ? '' : 'Editing bar ' + (s.selectedBar + 1)
      + (s.playingBar != null ? ' · playing bar ' + (s.playingBar + 1) + (s.looping ? ' (loop)' : '') : '')
      + (s.queuedBar != null ? ' · next bar ' + (s.queuedBar + 1) : '')
      + (s.pendingLoop != null ? ' · loop bar ' + (s.pendingLoop + 1) + ' next' : '')
      + (s.follow && s.running ? ' · following' : '');
    return { position, cue, status };
  }

  // The phrase line under the score: what the hook is playing in this bar.
  function phraseText(e) {
    if (!e.version) return 'Frozen original desk';
    if (e.hookMode === 'learned') {
      const base = e.melody?.cause === 'drawn' ? 'Markov (drawn)'
        : e.melody?.cause === 'held' ? 'Markov (held)'
        : e.melody?.cause === 'pinned' ? 'Markov (pinned)'
        : 'Markov';
      return base + (e.fill ? ' · fill' : '') + (e.edited ? ' · step edit' : '');
    }
    const tail = e.variation ? 'Variation' : 'Original hook';
    return (e.ending ? 'Written answer' : tail) + (e.fill ? ' · fill' : '') + (e.edited ? ' · step edit' : '');
  }

  // The Play summary of a custom patch. Bypassed cables are listed apart and
  // never counted or named as active destinations.
  function routeText({ routes, bypass, targets }) {
    if (bypass) return { label: 'Patch bypassed', value: '' };
    const live = routes.filter(c => !c.bypass), off = routes.length - live.length;
    const label = live.length + ' active connection' + (live.length === 1 ? '' : 's') + (off ? ' · ' + off + ' bypassed' : '');
    return { label, value: [...new Set(live.map(c => targets[c.target]))].join(' · ') };
  }

  // Height of a hook-card note in its 0–36 viewBox. The presets' melodies span
  // MIDI 62–86 in every mode, so that range fills the card; edited notes
  // beyond it stay on the card's edge instead of being clipped away.
  function hookY(midi) {
    return Math.max(0, Math.min(33, 32 - (midi - 62) * 1.25));
  }

  // The save pill. Projects and takes live only in this browser's storage on
  // this device: the desk has no account, server, analytics or uploads.
  function saveText({ dirty, stored }) {
    if (dirty) return { text: '• Unsaved changes', tone: 'warn',
      title: 'Changed since the last save. Save keeps it in this browser on this device; nothing is uploaded.' };
    if (stored) return { text: 'Saved on this device', tone: 'teal',
      title: 'Kept in this browser’s own storage on this device. Nothing is uploaded; there is no account or server.' };
    return { text: 'Not saved yet', tone: '',
      title: 'Save keeps this project in this browser on this device. Nothing is uploaded.' };
  }

  // Echo repeats fall a dotted eighth apart.
  function echoText(bpm) {
    const ms = Math.round(15000 / bpm * 3);
    return 'Step 7 send · dotted-eighth repeats (' + ms + ' ms / ' + (ms * 2) + ' ms at ' + bpm + ' BPM)';
  }

  const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const midiName = midi => (midi % 12 === 8 ? 'G♯' : NOTE_NAMES[midi % 12]) + (Math.floor(midi / 12) - 1);
  const ORDINALS = ['1st', '2nd', '3rd', '4th'];

  const CHARACTERS = Object.freeze({
    calm: Object.freeze({ scope: 'whole', redraw: 0.35, spread: 0.8, leap: -2 }),
    open: Object.freeze({ scope: 'whole', redraw: 0.5, spread: 1, leap: 0 }),
    wild: Object.freeze({ scope: 'whole', redraw: 1, spread: 2, leap: 0 }),
  });

  function characterOf(chain) {
    if (!chain || typeof chain !== 'object') return 'custom';
    const eq = (a, b) => Math.abs(Number(a) - b) < 1e-9;
    for (const [name, c] of Object.entries(CHARACTERS)) {
      if (chain.scope === c.scope && eq(chain.redraw, c.redraw) && eq(chain.spread, c.spread) && eq(chain.leap, c.leap)) {
        return name;
      }
    }
    return 'custom';
  }

  function learnedText({ hookMode, transitions = 0, holdReleasedByEdit = false, held = false, repeat = false, bar = 0, scope = 'whole', changedCount = 0 } = {}) {
    if (hookMode !== 'learned') return 'Written · Markov is off';
    if (transitions === 0) return 'Too few notes to learn from · add notes in Score';
    if (holdReleasedByEdit) return `Hold released after edit · bar ${bar + 1} drawing again`;
    if (held) return 'Held · roll again or resume';
    if (repeat) return 'Repeat holds this bar · play all bars to draw again';
    const nextDrawBar = scope === 'replies' ? ([2, 4, 6].find(b => b > bar) ?? 2) : (bar + 1) % 8;
    return `Bar ${bar + 1} · ${changedCount} ${changedCount === 1 ? 'pitch' : 'pitches'} changed · next draw bar ${nextDrawBar + 1}`;
  }

  function formatBarList(bars) {
    const nums = bars.map(b => b + 1);
    if (nums.length === 1) return `bar ${nums[0]}`;
    return `bars ${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]}`;
  }

  function formatDb(dB) {
    const n = Math.round(Number(dB) || 0);
    if (n === 0) return '0 dB';
    return (n < 0 ? '\u2212' + Math.abs(n) : '+' + n) + ' dB';
  }

  function volumeLabel(laneName, bar, members = null) {
    if (Array.isArray(members) && members.length > 1) {
      return `${laneName} volume, ${formatBarList(members)} (linked)`;
    }
    return `${laneName} volume, bar ${bar + 1}`;
  }

  function undoStack(limit = 30) {
    const h = history(limit);
    return {
      ...h,
      buttonText() {
        const top = h.peek();
        if (!top) return 'Undo';
        if (top.kind === 'roll') return `Undo roll · bar ${top.bar + 1}`;
        if (top.kind === 'hold') return `Undo hold · bar ${top.bar + 1}`;
        if (top.kind === 'release') return `Undo release · bar ${top.bar + 1}`;
        if (top.kind === 'keep') return `Undo keep · ${formatBarList(top.bars)}`;
        if (top.kind === 'character') return 'Undo character';
        if (top.kind === 'volume') return top.allBars ? 'Undo volume · all bars' : `Undo volume · bar ${top.bar + 1}`;
        if (top.label) return `Undo ${top.label}`;
        return 'Undo';
      },
    };
  }

  // Undo labels name the cable they touch, as "Slow wave → Pulse brightness".
  function cableName(r) {
    const G = getGroove();
    return r ? (G.patchSources[r.source] || r.source) + ' → ' + (G.patchTargets[r.target] || r.target) : 'cable';
  }
  function routeVerb(patch) {
    if ('source' in patch || 'target' in patch) return 'reconnect';
    const keys = Object.keys(patch);
    if (keys.length === 1) return { depth: 'depth', bypass: 'bypass', shaper: 'polarity' }[keys[0]] || 'cable edit';
    return 'cable edit';
  }

  // Unified pure command constructors: { kind, label, apply(p), invert(p) }.
  // Each command captures the minimal pre-image on first apply so invert(apply(p))
  // restores p identically, while route IDs remain monotonic across the session.
  function snapScoreTables(p) {
    return {
      progression: [...p.progression],
      groups: [...p.groups],
      edits: { ...(p.edits || {}) },
      pitches: { ...(p.pitches || {}) },
      lengths: p.lengths && { ...p.lengths },
      kept: p.kept && structuredClone(p.kept),
      fixedPushes: p.fixedPushes && structuredClone(p.fixedPushes),
      triplets: { ...(p.triplets || {}) },
      volumes: { ...(p.volumes || {}) },
      freeNotes: structuredClone(p.freeNotes || {}),
    };
  }
  function restoreScoreTables(p, snap) {
    p.progression = [...snap.progression];
    p.groups = [...snap.groups];
    p.edits = { ...snap.edits };
    p.pitches = { ...snap.pitches };
    if (snap.kept) p.kept = structuredClone(snap.kept); else delete p.kept;
    if (snap.fixedPushes) p.fixedPushes = structuredClone(snap.fixedPushes); else delete p.fixedPushes;
    if (snap.lengths) p.lengths = { ...snap.lengths }; else delete p.lengths;
    p.triplets = { ...snap.triplets };
    p.volumes = { ...snap.volumes };
    // The note counter is not restored, so an undone note's ID is never handed out again.
    p.freeNotes = structuredClone(snap.freeNotes);
  }

  // Allocate on a scratch project so a rejected batch consumes no IDs.
  function prepareRoutes(p, specs) {
    const G = getGroove();
    const scratch = { _routeSeq: p._routeSeq || 0, routes: [...p.routes, ...specs] };
    const routes = G.normalizeRoutes(specs.map(r => ({
      ...r, id: r.id ?? G.nextRouteId(scratch), depth: r.depth ?? 0.75,
    })));
    G.validateInstances({ ...p, routes });
    return routes;
  }

  // A group contains independent source settings. Core instruments are
  // anchors: selecting one keeps cables to its inputs without cloning a synth.
  function copyModules(p, ids) {
    const G = getGroove(), selected = new Set(ids);
    // The compact list also lets the musician duplicate a parked original.
    const sources = G.sourceKeys(p).filter(id => selected.has(id) &&
      ['wave','manual','sampleHold'].includes(G.instanceType(id)));
    if (!sources.length) throw Error('Select a Slow wave, Hand dial or Sample & hold.');
    const targets = new Set([...selected].flatMap(id => G.inputPorts[id] || []));
    return structuredClone({
      modules: sources.map(id => ({ id, settings:p.sources[id] })),
      routes: p.routes.filter(r => sources.includes(r.source) && targets.has(r.target))
        .map(r => ({ ...r, fixed:p.fixedPushes?.[r.id] })),
    });
  }

  // Start in the clear column opposite the destinations. Allow the board
  // to grow downwards when a performer has moved a card into a free slot.
  function freePosition(layout) {
    for (let y=0; y<=5000; y+=216) {
      const x=552;
      if (Object.entries(layout).every(([id,pos]) => {
        const height = { melody:540, harmony:235, groove:285, stereoOut:300, inputs:235 }[id] || 216;
        return pos.x+272<=x || pos.x>=x+232 || pos.y+height<=y || pos.y>=y+216;
      })) return { x,y };
    }
    throw Error('No space for this group. Reset the layout and try again.');
  }

  const commands = {
    pasteModules(clipboard, verb='paste') {
      let previous;
      return {
        kind:'source-paste', label:verb+' modules', added:[],
        apply(p) {
          const G = getGroove();
          const taken = new Set(G.optionalIds(p)), remap = new Map();
          if (!clipboard?.modules?.length) throw Error('Copy a module first.');
          if (taken.size+clipboard.modules.length>G.MAX_OPTIONAL) throw Error('A rack holds at most '+G.MAX_OPTIONAL+' optional modules. Remove one first.');
          const layout = { ...p.layout }, sources = { ...p.sources };
          const fixed = { ...p.fixedPushes };
          for (const {id,settings} of clipboard.modules) {
            const type = G.instanceType(id);
            if (!['wave','manual','sampleHold'].includes(type)) throw Error('Unsupported module.');
            let fresh = type;
            for (let n=2;n<=G.MAX_OPTIONAL;n++) if (!taken.has(type+n)) { fresh=type+n;break; }
            taken.add(fresh); remap.set(id,fresh);
            sources[fresh] = { ...settings };
            layout[fresh] = freePosition(layout);
          }
          const batch = clipboard.routes.map(({id,source,fixed,...route}) => ({ ...route,source:remap.get(source) }));
          // Allocate all module and cable IDs on a draft. Failure leaves even
          // the original cable counter intact.
          const routes = prepareRoutes({ ...p, _routeSeq:p._routeSeq, layout, sources }, [...p.routes, ...batch]);
          clipboard.routes.forEach((r,i)=>{
            if (r.fixed?.source === r.source) {
              const next = routes[p.routes.length+i];
              fixed[next.id] = { ...structuredClone(r.fixed), source:next.source };
            }
          });
          previous = { layout:p.layout, sources:p.sources, routes:p.routes, fixed:p.fixedPushes };
          this.added = [...remap.values()];
          this.label = verb+' '+(this.added.length===1 ? G.patchSources[this.added[0]] : this.added.length+' modules');
          Object.assign(p, { layout,sources,routes });
          if (Object.keys(fixed).length) p.fixedPushes = fixed;
          G.syncRouteSeq(p);
        },
        invert(p) {
          const { layout,sources,routes,fixed } = previous;
          Object.assign(p, { layout,sources,routes });
          if (fixed) p.fixedPushes=fixed; else delete p.fixedPushes;
        },
      };
    },
    setLayout(layout, label='move module') {
      const next = getGroove().normalizeLayout(layout);
      let previous;
      return {
        kind: 'layout', label,
        apply(p) { getGroove().validateInstances({ ...p, layout:next }); previous ??= p.layout; p.layout = next; },
        invert(p) { p.layout = previous; },
      };
    },
    addRoute(spec) {
      let assigned = null;
      return {
        kind: 'route-add',
        label: 'add cable',
        apply(p) {
          const G = getGroove();
          const routes = prepareRoutes(p, [...p.routes, assigned || spec]);
          assigned = routes[routes.length - 1];
          this.label = 'add ' + cableName(assigned);
          p.routes = routes;
          G.syncRouteSeq(p);
        },
        invert(p) {
          p.routes = p.routes.filter(r => r.id !== assigned.id);
        },
      };
    },
    removeRoute(id) {
      let removed = null;
      let removedIdx = -1;
      return {
        kind: 'route-remove',
        label: 'remove cable',
        apply(p) {
          const idx = p.routes.findIndex(r => r.id === id);
          if (idx < 0) return;
          if (!removed) {
            removedIdx = idx;
            removed = { ...p.routes[idx] };
            this.label = 'remove ' + cableName(removed);
          }
          p.routes.splice(idx, 1);
        },
        invert(p) {
          if (!removed) return;
          p.routes.splice(Math.min(removedIdx, p.routes.length), 0, { ...removed });
        },
      };
    },
    updateRoute(id, patch) {
      let prev = null;
      return {
        kind: 'route-update',
        label: 'cable edit',
        apply(p) {
          const idx = p.routes.findIndex(r => r.id === id);
          if (idx < 0) return;
          if (!prev) {
            prev = { ...p.routes[idx] };
            this.label = routeVerb(patch) + ' · ' + cableName(prev);
          }
          const next = { ...p.routes[idx], ...patch, id: p.routes[idx].id };
          next.bypass = !!next.bypass;
          const G = getGroove();
          const route = G.normalizeRoutes([next])[0];
          G.validateInstances({ ...p, routes:p.routes.map((r,i)=>i===idx?route:r) });
          p.routes[idx] = route;
        },
        invert(p) {
          if (!prev) return;
          const idx = p.routes.findIndex(r => r.id === id);
          if (idx >= 0) p.routes[idx] = { ...prev };
        },
      };
    },
    reconnectRoute(id, { source, target }) {
      const patch = {};
      if (source !== undefined) patch.source = source;
      if (target !== undefined) patch.target = target;
      return { ...commands.updateRoute(id, patch), kind: 'route-reconnect', label: 'reconnect cable' };
    },
    reorderRoutes(orderIds) {
      let prevOrder = null;
      return {
        kind: 'route-reorder',
        label: 'reorder cables',
        apply(p) {
          if (!prevOrder) prevOrder = p.routes.map(r => r.id);
          const byId = new Map(p.routes.map(r => [r.id, r]));
          if (!Array.isArray(orderIds) || orderIds.length !== byId.size ||
              new Set(orderIds).size !== byId.size || !orderIds.every(id => byId.has(id))) {
            throw new Error('Invalid cable order.');
          }
          p.routes = orderIds.map(id => byId.get(id));
        },
        invert(p) {
          if (!prevOrder) return;
          const byId = new Map(p.routes.map(r => [r.id, r]));
          p.routes = prevOrder.map(id => byId.get(id)).filter(Boolean);
        },
      };
    },
    setRoutes(nextRoutes, nextBypass = undefined) {
      let prevRoutes = null;
      let prevBypass = false;
      let resolvedNext = null;
      return {
        kind: 'route-set',
        label: 'routing',
        apply(p) {
          const G = getGroove();
          if (!prevRoutes) {
            resolvedNext = prepareRoutes(p, nextRoutes);
            prevRoutes = p.routes.map(r => ({ ...r }));
            prevBypass = p.bypass;
          }
          p.routes = resolvedNext.map(r => ({ ...r }));
          G.syncRouteSeq(p);
          if (nextBypass !== undefined) p.bypass = !!nextBypass;
        },
        invert(p) {
          if (!prevRoutes) return;
          p.routes = prevRoutes.map(r => ({ ...r }));
          p.bypass = prevBypass;
        },
      };
    },
    // C6: an optional source leaves the desk with every cable it feeds, as one
    // step. Its settings stay, so putting it back sounds the same.
    removeSource(source) {
      const names = getGroove().patchSources;
      let prev = null;
      return {
        kind: 'source-remove',
        label: 'remove ' + (names[source] || source),
        apply(p) {
          if (!prev) {
            prev = { routes: p.routes.map(r => ({ ...r })), layout:p.layout, settings:p.sources?.[source] };
            const n = p.routes.filter(r => r.source === source).length;
            this.label = 'remove ' + (names[source] || source) + (n ? ' · ' + n + (n === 1 ? ' cable' : ' cables') : '');
          }
          p.routes = p.routes.filter(r => r.source !== source);
          const layout = { ...(p.layout || {}) };
          delete layout[source];
          if (getGroove().instanceType(source)!==source) delete p.sources[source];
          p.layout = layout;
        },
        invert(p) {
          if (!prev) return;
          p.routes = prev.routes.map(r => ({ ...r }));
          p.layout = prev.layout;
          if (prev.settings) p.sources[source]=prev.settings;
        },
      };
    },
    setPatchBypass(bypass) {
      let prev = null;
      return {
        kind: 'patch-bypass',
        label: bypass ? 'bypass patch' : 'resume patch',
        apply(p) {
          if (prev === null) prev = p.bypass;
          p.bypass = !!bypass;
        },
        invert(p) {
          if (prev !== null) p.bypass = prev;
        },
      };
    },
    setSource(sourceKey, patch) {
      let prev = null;
      return {
        kind: 'source',
        label: (sourceKey==='eeg'?'EEG input':getGroove().patchSources[sourceKey]||'source') + ' setting',
        apply(p) {
          if (!prev) prev = { ...p.sources[sourceKey] };
          p.sources[sourceKey] = { ...p.sources[sourceKey], ...patch };
        },
        invert(p) {
          if (prev) p.sources[sourceKey] = { ...prev };
        },
      };
    },
    setLiftSeed(seed) {
      let prev = null;
      return {
        kind: 'lift-seed',
        label: 'lift seed',
        apply(p) {
          if (prev === null) prev = p.liftSeed;
          p.liftSeed = seed;
        },
        invert(p) {
          if (prev !== null) p.liftSeed = prev;
        },
      };
    },
    setVoice(role, spec) {
      let prev = null;
      return {
        kind: 'voice',
        label: `${role} voice`,
        apply(p) {
          const V = getVoices();
          if (!prev) prev = { ...p.voices[role] };
          p.voices[role] = V.normalizeVoice(role, spec);
        },
        invert(p) {
          if (prev) p.voices[role] = { ...prev };
        },
      };
    },
    setMacro(patch) {
      let prev = null;
      return {
        kind: 'macro',
        label: 'macro',
        apply(p) {
          if (!prev) {
            prev = {};
            for (const k of Object.keys(patch)) prev[k] = p[k];
          }
          Object.assign(p, patch);
        },
        invert(p) {
          if (prev) Object.assign(p, prev);
        },
      };
    },
    setMix({ lane, solo, mute }) {
      let prev = null;
      return {
        kind: 'mix',
        label: 'mix',
        apply(p) {
          if (!prev) prev = { solo: [...p.solo], mute: [...p.mute] };
          if (solo !== undefined) p.solo[lane] = !!solo;
          if (mute !== undefined) p.mute[lane] = !!mute;
          if (solo === true) p.mute[lane] = false;
        },
        invert(p) {
          if (!prev) return;
          p.solo = [...prev.solo];
          p.mute = [...prev.mute];
        },
      };
    },
    setStep(bar, lane, stepIdx, level) {
      let prev = null;
      return {
        kind: 'step',
        label: `step · bar ${bar + 1}`,
        bar,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().setLevel(p, bar, lane, stepIdx, level);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    setRecordingSettings({startSec, loop, restart}) {
      let previous;
      return {
        kind: 'recording-settings', label: 'recording playback',
        apply(p) {
          previous = p.recordingSettings;
          p.recordingSettings = {startSec, loop, restart};
        },
        invert(p) {
          if (previous) p.recordingSettings = previous;
          else delete p.recordingSettings;
        },
      };
    },
    setLength(bar, lane, stepIdx, ticks) {
      let prev = null;
      return {
        kind: 'length', label: `length · bar ${bar + 1}`, bar,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().setLength(p, bar, lane, stepIdx, ticks);
        },
        invert(p) { if (prev) restoreScoreTables(p, prev); },
      };
    },
    setPitch(bar, lane, stepIdx, shift, ensureLevel = null) {
      let prev = null;
      return {
        kind: 'pitch',
        label: `pitch · bar ${bar + 1}`,
        bar,
        apply(p) {
          const G = getGroove();
          if (!prev) prev = snapScoreTables(p);
          if (ensureLevel !== null) G.setLevel(p, bar, lane, stepIdx, ensureLevel);
          G.setPitch(p, bar, lane, stepIdx, shift);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    setTriplet(bar, tIdx, level) {
      let prev = null;
      return {
        kind: 'triplet',
        label: `triplet · bar ${bar + 1}`,
        bar,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().setTriplet(p, bar, tIdx, level);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    clearTriplets(bar) {
      let prev = null;
      return {
        kind: 'triplet',
        label: `clear triplets · bar ${bar + 1}`,
        bar,
        apply(p) {
          const G = getGroove();
          if (!prev) prev = snapScoreTables(p);
          for (let t = 0; t < 12; t++) G.setTriplet(p, bar, t, 0);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    setTripletPattern(bar, pat) {
      let prev = null;
      return {
        kind: 'triplet',
        label: `triplet pattern · bar ${bar + 1}`,
        bar,
        apply(p) {
          const G = getGroove();
          if (!prev) prev = snapScoreTables(p);
          pat.forEach((v, t) => G.setTriplet(p, bar, t, v));
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    setChord(bar, chord) {
      let prev = null;
      return {
        kind: 'chord',
        label: `chord · bar ${bar + 1}`,
        bar,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().setChord(p, bar, chord);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    pasteBar(fromBar, toBar) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `paste · bar ${toBar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().copyBarTo(p, fromBar, toBar);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    rotateBar(bar, delta) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `shift · bar ${bar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().rotateBar(p, bar, delta);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    resetBar(bar) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `reset · bar ${bar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().resetBar(p, bar);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    applyEuclidean(bar, lane, pulses) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `Euclidean · bar ${bar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().applyEuclidean(p, bar, lane, pulses);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    linkBar(bar, source) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `link · bar ${bar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().linkBar(p, bar, source);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    // C5 free notes: one command per add, move, resize, velocity change or delete.
    addFreeNote(bar, note, label = `add note · bar ${bar + 1}`) {
      let id = null;
      return {
        kind: 'free-note',
        label,
        apply(p) {
          const G = getGroove();
          id = G.addFreeNote(p, bar, note, id);
        },
        invert(p) { if (id) getGroove().removeFreeNote(p, id); },
        get id() { return id; },
      };
    },
    updateFreeNote(id, patch, label = 'edit note') {
      let prev = null;
      return {
        kind: 'free-note',
        label,
        apply(p) {
          const was = getGroove().updateFreeNote(p, id, patch);
          if (!prev) prev = was;
        },
        invert(p) { if (prev) getGroove().updateFreeNote(p, id, prev); },
      };
    },
    removeFreeNote(id, label = 'delete note') {
      let removed = null;
      return {
        kind: 'free-note',
        label,
        apply(p) { removed = getGroove().removeFreeNote(p, id); },
        invert(p) {
          if (!removed) return;
          p.freeNotes ||= {};
          (p.freeNotes[removed.key] ||= []).splice(removed.index, 0, removed.note);
        },
      };
    },
    separateBar(bar) {
      let prev = null;
      return {
        kind: 'bar-tool',
        label: `separate · bar ${bar + 1}`,
        apply(p) {
          if (!prev) prev = snapScoreTables(p);
          getGroove().separateBar(p, bar);
        },
        invert(p) {
          if (prev) restoreScoreTables(p, prev);
        },
      };
    },
    setHookMode(mode) {
      let prev = null;
      return {
        kind: 'hook-mode',
        label: 'phrasing',
        apply(p) {
          if (!prev) prev = { hookMode: p.hookMode, variation: p.variation };
          p.hookMode = mode;
          p.variation = mode === 'variation';
        },
        invert(p) {
          if (prev) {
            p.hookMode = prev.hookMode;
            p.variation = prev.variation;
          }
        },
      };
    },
    setCharacter(name) {
      let prev = null;
      return {
        kind: 'character',
        label: 'character',
        apply(p) {
          if (!prev) {
            prev = {
              scope: p.chain.scope,
              redraw: p.chain.redraw,
              spread: p.chain.spread,
              leap: p.chain.leap,
            };
          }
          Object.assign(p.chain, CHARACTERS[name]);
        },
        invert(p) {
          if (prev) Object.assign(p.chain, prev);
        },
      };
    },
    setChain(patch) {
      let prev = null;
      return {
        kind: 'chain',
        label: 'Markov setting',
        apply(p) {
          if (!prev) {
            prev = {};
            for (const k of Object.keys(patch)) prev[k] = p.chain[k];
          }
          Object.assign(p.chain, patch);
        },
        invert(p) {
          if (prev) Object.assign(p.chain, prev);
        },
      };
    },
    togglePin(key) {
      let prev = null;
      return {
        kind: 'pin',
        label: 'pin',
        apply(p) {
          if (prev === null) prev = Object.hasOwn(p.chain.pins, key);
          if (p.chain.pins[key]) delete p.chain.pins[key];
          else p.chain.pins[key] = true;
        },
        invert(p) {
          if (prev === null) return;
          if (prev) p.chain.pins[key] = true;
          else delete p.chain.pins[key];
        },
      };
    },
    rollBar(bar) {
      let prev = null;
      return {
        kind: 'roll',
        bar,
        apply(p) {
          if (!prev) {
            prev = {
              hasReroll: Object.hasOwn(p.chain.rerolls, bar),
              reroll: p.chain.rerolls[bar],
              hold: p.chain.holds[bar] ? structuredClone(p.chain.holds[bar]) : null,
            };
          }
          p.chain.rerolls[bar] = (prev.reroll || 0) + 1;
          delete p.chain.holds[bar];
        },
        invert(p) {
          if (!prev) return;
          if (prev.hasReroll) p.chain.rerolls[bar] = prev.reroll;
          else delete p.chain.rerolls[bar];
          if (prev.hold) p.chain.holds[bar] = structuredClone(prev.hold);
          else delete p.chain.holds[bar];
        },
      };
    },
    holdBar(bar, holdObj) {
      let prevHold = undefined;
      return {
        kind: 'hold',
        bar,
        apply(p) {
          if (prevHold === undefined) {
            prevHold = p.chain.holds[bar] ? structuredClone(p.chain.holds[bar]) : null;
          }
          p.chain.holds[bar] = structuredClone(holdObj);
        },
        invert(p) {
          if (prevHold === undefined) return;
          if (prevHold) p.chain.holds[bar] = structuredClone(prevHold);
          else delete p.chain.holds[bar];
        },
      };
    },
    releaseHold(bar) {
      let prevHold = undefined;
      return {
        kind: 'release',
        bar,
        apply(p) {
          if (prevHold === undefined) {
            prevHold = p.chain.holds[bar] ? structuredClone(p.chain.holds[bar]) : null;
          }
          delete p.chain.holds[bar];
        },
        invert(p) {
          if (prevHold) p.chain.holds[bar] = structuredClone(prevHold);
        },
      };
    },
    keepBar(bar, edits, linkedBars) {
      let prevPitches = null;
      let prevHolds = null;
      const bars = [...linkedBars];
      return {
        kind: 'keep',
        bars,
        apply(p) {
          const G = getGroove();
          if (!prevPitches) {
            prevPitches = { ...(p.pitches || {}) };
            prevHolds = structuredClone(p.chain.holds || {});
          }
          for (const ed of edits) G.setPitch(p, bar, 0, ed.step, ed.newShift);
          for (const b of bars) delete p.chain.holds[b];
        },
        invert(p) {
          if (!prevPitches) return;
          p.pitches = { ...prevPitches };
          p.chain.holds = structuredClone(prevHolds || {});
        },
      };
    },
    setBarVolume(bar, lane, dB) {
      let prevVolumes = null;
      return {
        kind: 'volume',
        bar,
        allBars: false,
        apply(p) {
          if (!prevVolumes) prevVolumes = { ...(p.volumes || {}) };
          getGroove().setBarVolume(p, bar, lane, dB);
        },
        invert(p) {
          if (prevVolumes) p.volumes = { ...prevVolumes };
        },
      };
    },
    setAllBarsVolume(lane, dB) {
      let prevVolumes = null;
      return {
        kind: 'volume',
        bar: 0,
        allBars: true,
        apply(p) {
          const G = getGroove();
          if (!prevVolumes) prevVolumes = { ...(p.volumes || {}) };
          for (let b = 0; b < 8; b++) G.setBarVolume(p, b, lane, dB);
        },
        invert(p) {
          if (prevVolumes) p.volumes = { ...prevVolumes };
        },
      };
    },
  };

  function setNodePosition(project, nodeId, pos) {
    const G = getGroove();
    if (!project.layout || typeof project.layout !== 'object') {
      project.layout = G.normalizeLayout(null);
    }
    if (Object.hasOwn(G.DEFAULT_LAYOUT, nodeId) &&
      pos && typeof pos.x === 'number' && Number.isFinite(pos.x) && pos.x >= -1000 && pos.x <= 5000 &&
      typeof pos.y === 'number' && Number.isFinite(pos.y) && pos.y >= -1000 && pos.y <= 5000) {
      project.layout[nodeId] = { x: pos.x, y: pos.y };
    }
    return project.layout;
  }

  function resetLayout(project) {
    project.layout = getGroove().normalizeLayout(null);
    return project.layout;
  }

  function keepBarEdits({ snapshotBar, resolvedNotes, currentShifts }) {
    const edits = [];
    for (const o of snapshotBar) {
      const note = resolvedNotes[o.step];
      if (!note) continue;
      if (note.cause !== 'drawn' && !(note.cause === 'held' && note.midi !== o.writtenMidi)) continue;
      const currentShift = currentShifts ? currentShifts[o.step] : o.currentShift;
      const oldDeg = o.writtenDegree + currentShift;
      const baseOct = Math.floor(oldDeg / 4) * 4;
      let chosenSlot = note.slot;
      if (note.cause === 'held') {
        const matches = [0, 1, 2, 3].filter(j => o.hook[j] + o.carry === note.midi);
        const inRange = matches.find(j => {
          const s = baseOct + j - o.writtenDegree;
          return s >= -4 && s <= 8;
        });
        chosenSlot = inRange ?? matches[0] ?? note.slot;
      }
      const newDeg = baseOct + chosenSlot;
      const newShift = newDeg - o.writtenDegree;
      if (newShift < -4 || newShift > 8) {
        return { ok: false, step: o.step, newShift };
      }
      edits.push({ step: o.step, newShift, oldShift: currentShift });
    }
    return { ok: true, edits };
  }

  // C6 capture. Records what was actually presented, step by step, and keeps a
  // bar's pass only once all 16 steps of it were presented in order from step 0.
  // A note is stored as heard: under Hear written its pitch is the written one.
  function createCapture() {
    return { current: null, passes: {}, order: 0 };
  }
  function capturePresented(cap, { bar, i, note, heardMidi, revision }) {
    if (i === 0) cap.current = { bar, revision, next: 0, notes: Array(16).fill(null) };
    const cur = cap.current;
    if (!cur || cur.bar !== bar || cur.next !== i || cur.revision !== revision) { cap.current = null; return cap; }
    if (note) {
      const midi = Number.isInteger(heardMidi) ? heardMidi : note.midi;
      cur.notes[i] = midi === note.midi ? { ...note } : { ...note, midi, cause: midi === note.writtenMidi ? 'kept' : note.cause };
    }
    cur.next++;
    if (i === 15) {
      cap.passes[bar] = { revision, notes: cur.notes, order: ++cap.order };
      cap.current = null;
    }
    return cap;
  }
  // The newest complete pass of any bar in the group, if it matches the current score.
  function lastPass(cap, groupBars, revision) {
    let best = null;
    for (const b of groupBars) {
      const pass = cap.passes[b];
      if (pass && pass.revision === revision && (!best || pass.order > best.order)) best = { ...pass, bar: b };
    }
    return best;
  }

  function formatMergedOdds(odds, fmt) {
    return odds.map(o => `${fmt(o.midi)} ${Math.round(o.p * 100)}%`).join(' · ');
  }

  function formatRedrawCoin(note) {
    const coin = note.u.redraw, threshold = note.redraw;
    const rounded = [coin.toFixed(2), threshold.toFixed(2)];
    // Preserve the comparison when rounding would make the two values look equal.
    return rounded[0] === rounded[1] && coin !== threshold ? [String(coin), String(threshold)] : rounded;
  }

  function whyText(note, { bar = 0, prevMidi = null, noteName = midiName } = {}) {
    const b = bar + 1;
    const s = note.step + 1;
    const W = noteName(note.writtenMidi);
    const P = noteName(note.midi);
    if (note.cause === 'drawn') {
      const oddsStr = formatMergedOdds(note.odds, noteName);
      const [uR, effR] = formatRedrawCoin(note);
      return `Bar ${b}, step ${s} · drawn. Written ${W}, plays ${P}. After ${noteName(prevMidi)} the odds were ${oddsStr}. Redraw coin ${uR} was under ${effR}, so it drew. Note coin ${note.u.slot.toFixed(2)} picked ${P}.`;
    }
    if (note.cause === 'kept') {
      if (note.odds?.length === 0) return `Bar ${b}, step ${s} · kept as written (${P}). All alternatives were outside the Pulse range.`;
      const [uR, effR] = formatRedrawCoin(note);
      const base = `Bar ${b}, step ${s} · kept as written (${P}). Redraw coin ${uR} was not under ${effR}.`;
      if (note.odds && prevMidi != null) {
        return `${base} After ${noteName(prevMidi)} the odds were ${formatMergedOdds(note.odds, noteName)}.`;
      }
      return base;
    }
    if (note.cause === 'first') {
      return `Bar ${b}, step ${s} · first note (${P}). The bar’s first note always plays as written to set the starting tone.`;
    }
    if (note.cause === 'pinned') {
      return `Bar ${b}, step ${s} · pinned (${P}). Protected by you; plays as written and still guides the next note.`;
    }
    if (note.cause === 'held') {
      return `Bar ${b}, step ${s} · held (${P}). This bar is held, so it plays the same pitches without drawing again.`;
    }
    if (note.cause === 'out-of-scope') {
      return `Bar ${b}, step ${s} · out of scope (${P}). Under Replies, only steps 9–16 of bars 3, 5, and 7 are eligible.`;
    }
    return `Bar ${b}, step ${s} · no transitions yet (${P}). Add more notes in Score so Markov has moves to count.`;
  }

  function chainText(snapshot) {
    if (!snapshot || snapshot.transitions === 0) return 'Nothing to learn from yet';
    let bestI = 0, bestJ = 0, maxCount = -1;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        if (snapshot.counts[i][j] > maxCount) {
          maxCount = snapshot.counts[i][j];
          bestI = i;
          bestJ = j;
        }
      }
    }
    const moves = snapshot.transitions === 1 ? 'move' : 'moves';
    return `Learned from ${snapshot.transitions} ${moves}. Most common: ${ORDINALS[bestI]} → ${ORDINALS[bestJ]} hook tone (${maxCount}).`;
  }

  // Keep the four pitches on one row. Longer jumps can then use the space
  // above and below the row without running through an intervening pitch.
  const NODE_POS = [42, 120, 200, 278].map(x => ({ x, y: 64 }));

  function transitionPath(from, to) {
    const a = NODE_POS[from], b = NODE_POS[to];
    if (from === to) {
      return `M ${a.x - 10} ${a.y - 18} C ${a.x - 18} ${a.y - 44} ${a.x + 18} ${a.y - 44} ${a.x + 10} ${a.y - 18}`;
    }
    const direction = Math.sign(to - from);
    const span = Math.abs(to - from);
    if (span === 1) {
      const y = a.y - direction * 4;
      return `M ${a.x + direction * 20} ${y} Q ${(a.x + b.x) / 2} ${y - direction * 16} ${b.x - direction * 22} ${y}`;
    }
    // Forward skips arch above the notes, returns below. Give the longest
    // jump its own height and attachment points when both skips are present.
    const outer = span === 3;
    const inset = direction * (outer ? 5 : 15);
    const y = a.y - direction * (outer ? 21 : 16);
    const bend = a.y - direction * (outer ? 72 : 56);
    const run = direction * (outer ? 12 : 34);
    return `M ${a.x + inset} ${y} C ${a.x + run} ${bend} ${b.x - run} ${bend} ${b.x - inset} ${y}`;
  }

  function chainGraph(snapshot, { chordHooks = null, noteName = midiName, last = null } = {}) {
    const text = chainText(snapshot);
    const counts = snapshot.counts;
    let maxCount = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        if (counts[i][j] > maxCount) maxCount = counts[i][j];
      }
    }
    const nodes = [0, 1, 2, 3].map(slot => {
      const note = chordHooks ? noteName(chordHooks[slot]) : '';
      return {
        slot,
        x: NODE_POS[slot].x,
        y: NODE_POS[slot].y,
        ordinal: ORDINALS[slot],
        note,
        label: note ? `${ORDINALS[slot]} · ${note}` : ORDINALS[slot],
        active: !!(last && last.to === slot),
      };
    });
    const edges = [];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const count = counts[i][j];
        if (count <= 0) continue;
        const fromNote = nodes[i].note, toNote = nodes[j].note;
        const title = `${ORDINALS[i]}${fromNote ? ` (${fromNote})` : ''} → ${ORDINALS[j]}${toNote ? ` (${toNote})` : ''}: ${count} ${count === 1 ? 'move' : 'moves'}`;
        edges.push({
          from: i,
          to: j,
          count,
          selfLoop: i === j,
          width: 1 + 3 * (count / maxCount),
          d: transitionPath(i, j),
          active: !!(last && last.from === i && last.to === j),
          title,
        });
      }
    }
    return { text, maxCount, nodes, edges };
  }

  const fmtSigned = (x, digits = 1) => {
    const n = Number(x);
    return n < 0 ? '−' + Math.abs(n).toFixed(digits) : n.toFixed(digits);
  };

  function melodyJackText(chain, eff) {
    const cap = eff.capped || {};
    return {
      redraw: `Redraw ${Math.round(chain.redraw * 100)}% → ${Math.round(eff.redraw * 100)}%${cap.redraw ? ' · capped' : ''}`,
      spread: `Spread ${Number(chain.spread).toFixed(1)} → ${Number(eff.spread).toFixed(1)}${cap.spread ? ' · capped' : ''}`,
      leap: `Leap ${fmtSigned(chain.leap)} → ${fmtSigned(eff.leap)}${cap.leap ? ' · capped' : ''}`,
    };
  }

  function melodyMeterNorm(chain, eff) {
    const pct = (v, lo, hi) => Math.max(0, Math.min(100, ((Number(v) - lo) / (hi - lo)) * 100));
    return {
      redraw: { chosen: pct(chain.redraw, 0, 1), effective: pct(eff.redraw, 0, 1) },
      spread: { chosen: pct(chain.spread, 0.5, 4), effective: pct(eff.spread, 0.5, 4) },
      leap: { chosen: pct(chain.leap, -2, 2), effective: pct(eff.leap, -2, 2) },
    };
  }

  function nextOnsetOddsText({ hookMode, transitions = 0, held = false, odds = null, noteName = midiName } = {}) {
    if (hookMode !== 'learned' || transitions === 0 || held || !odds || !odds.length) {
      return 'Next onset: written';
    }
    return `Next onset: ${formatMergedOdds(odds, noteName)}`;
  }

  function labTraceRows({ snapshot, trace = [], memory = 1, noteName = midiName } = {}) {
    return trace.map(entry => {
      const showRow = (entry.cause === 'drawn' || entry.cause === 'kept') && entry.prev !== null && entry.prev !== undefined;
      let row = '—';
      if (showRow) {
        if (memory === 0) row = `dest [${snapshot.dest.join(', ')}]`;
        else {
          const r = snapshot.counts[entry.prev];
          const s = r[0] + r[1] + r[2] + r[3];
          row = s > 0 ? `[${r.join(', ')}]` : `dest [${snapshot.dest.join(', ')}]`;
        }
      }
      let coins = '—';
      if (entry.u && entry.u.redraw !== undefined) {
        coins = entry.u.slot !== undefined
          ? `${Number(entry.u.redraw).toFixed(2)} / ${Number(entry.u.slot).toFixed(2)}`
          : `${Number(entry.u.redraw).toFixed(2)} / —`;
      }
      const wMidi = entry.writtenMidi ?? entry.midi;
      return {
        step: entry.step + 1,
        written: noteName(wMidi),
        row,
        coins,
        result: `${noteName(entry.midi)} · slot ${entry.slot + 1} · ${entry.cause}`,
      };
    });
  }

  function pushKeepUndo(stack, { bars, prevPitches, prevHolds }) {
    stack.push({ kind: 'keep', bars, prevPitches, prevHolds });
  }

  return {
    MAX_TAKE_EVENTS, validTake, assertValidTake, validTakes,
    classifyStoredProject, classifyStoredTake, splitJsonArrayElements,
    history, barNav, barButton, railText,
    phraseText, routeText, hookY, saveText, echoText,
    readProjectCatalogue, catalogueText, occupiedBy, planProjectSave, planProjectDelete, mergeTakes, takeName,
    session, recovery,
    CHARACTERS, characterOf, learnedText, undoStack, commands,
    copyModules, freePosition, setNodePosition, resetLayout, keepBarEdits, pushKeepUndo, createCapture, capturePresented, lastPass,
    formatDb, volumeLabel,
    whyText, chainText, chainGraph,
    melodyJackText, melodyMeterNorm, nextOnsetOddsText, labTraceRows,
  };
})();
if (typeof module !== 'undefined') module.exports = DeskModel;
