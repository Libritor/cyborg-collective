// The band on the home page: one button, the same engine as listen.html.
//
// The band plays by default, on every visit. On arrival it starts by itself
// wherever the browser lets a page sound without a gesture. Where the browser
// does not (most do not, for a first visit), everything but the sound starts
// anyway: the wand sweeps the stored minute and the chains step through the
// day's piece, in silence, and the sound joins on the visitor's first tap or
// key press, anywhere on the page. The button stops it for this visit only.
// The kit is prerendered at load, which needs no gesture. While people who opened
// their headband to the music are sharing, the band follows them; when nobody is,
// it plays a piece generated from one session of the record, chosen for the day,
// and says so. Nothing here is a recording.
//
// While it plays, a wand of lights draws brain waves in the panel beside the title,
// the way a SWIM draws a wave (swim.js), with microvolts up the side and seconds
// along the bottom, and a short note says what is being heard (hearing.js). Under
// the panel the band's two chains are drawn for the bar that is sounding: the
// chord walk and the signal chain, from the bar itself and the controls it was
// generated from (chains.js), so a visitor can see how the music is made. The
// waves are the samples themselves wherever there are samples to draw: a stored
// minute of the session the day's piece is made from (music/eeg/), or the raw
// trace of a live sharer who opened their headband to the music and sends one.
// Where there are only band powers, the waves show those, and the note says so.

import { renderKit } from "./kit.js";
import { createGenerator, nextBar, aggregate } from "./generator.js";
import { createLoop } from "./loop.js";
import { createRelay, DEFAULT_RELAY } from "./relay.js";
import { createIdle } from "./idle.js";
// The ?v= on these three (and inside swim.js and eegbands.js) goes up whenever one of them changes what it exports:
// the host lets a browser keep a module for ten minutes, and a new player handed an old hearing.js does not load.
import { createSwim } from "./swim.js?v=5";
import { createChains } from "./chains.js?v=1";
import { concentrationParts, getConcentrationWeights } from "./conditioner.js";
import { decodeCounts, splitBands, createLiveBands } from "./eegbands.js?v=3";
import { BANDS, hearingNote, panelCaption, powerWaves, sharesFromMedians, sharesFromViews } from "./hearing.js?v=3";
import { createAudible } from "./audible.js";
// Muse Harmony, the second music a visitor can choose: five voices, one per band, over a drone (harmony.js)
import { createHarmony } from "./harmonysynth.js?v=1";
import { presetKey, bandPowerSeries, calibrationOf, logShares, DEFAULTS } from "./harmony.js?v=1";
// a live sharer's heart (a Garmin watch or a strap, sent from the Wearables build) steers both musics
import { createHearts, chainsFromHeart, harmonyFromHeart, heartWords, heartNote } from "./heart.js?v=1";
import { createHarmonyPanel } from "./harmonypanel.js?v=1";
import { createChoir, singersFrom, CHOIR } from "./choir.js?v=2";
// "Music style": the two musics as two labelled options, one choice for the whole site (stylepicker.js)
import { createStylePicker, savedStyle } from "./stylepicker.js?v=2";

/** A stable small hash, so the day's piece is the same for every visitor that day. */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** The sessions a stored minute of EEG is published for (music/eeg/index.json): stamp -> entry. */
async function storedMinutes() {
  try {
    const r = await fetch("music/eeg/index.json", { cache: "no-store" });
    if (!r.ok) return new Map();
    const index = await r.json();
    return new Map((index.sessions || []).filter((e) => e && e.stamp && e.file).map((e) => [e.stamp, e]));
  } catch {
    return new Map();
  }
}

/**
 * The row of the record the piece is made from. When a stored minute is
 * published, it is that session, so that what is drawn and what is played come
 * from the same recording; with several, the most recent, so the page plays
 * what was recorded last. Only when none is published does the day choose, among
 * sessions at least five minutes long with a device summary to seed from.
 */
async function pieceOfTheDay() {
  try {
    const [r, minutes] = await Promise.all([fetch("data/index.json", { cache: "no-store" }), storedMinutes()]);
    if (!r.ok) return null;
    const index = await r.json();
    const seeded = (index.sessions || []).filter((row) => row && row.stamp && Array.isArray(row.devices) && row.devices.length);
    const drawn = seeded.filter((row) => minutes.has(row.stamp)).sort((a, b) => String(b.date || b.stamp).localeCompare(String(a.date || a.stamp)));
    let row = drawn[0];                     // a session whose minute is published needs no minimum length: the minute is there
    if (!row) {
      const rows = seeded.filter((r) => (r.minutes || 0) >= 5);
      if (!rows.length) return null;
      const day = new Date().toISOString().slice(0, 10);
      const rank = (r) => hash(`${day}|${r.stamp}`);
      rows.sort((a, b) => rank(a) - rank(b));
      row = rows[0];
    }
    const summary = row.devices.find((d) => d && d.bands_median) || row.devices[0];
    return { stamp: row.stamp, date: row.date, minutes: row.minutes, summary, eeg: minutes.get(row.stamp) || null };
  } catch {
    return null;
  }
}

/** The stored minute of a session, split into its five bands, as a source for the waves; null when it cannot be had. */
async function storedSource(entry) {
  try {
    const r = await fetch(`music/eeg/${entry.file}`);
    if (!r.ok) return null;
    const buffer = await r.arrayBuffer();
    const lead = Number.isInteger(entry.lead) && entry.lead >= 0 ? entry.lead : 0;
    const length = entry.samples - 2 * lead;
    if (!(entry.fs > 0) || !(entry.uv_per_count > 0) || buffer.byteLength !== entry.samples * 2 || !(length > 0)) return null;
    // the bands are filtered over the whole file; the `lead` samples at each end are where the filters settle, and are not drawn
    const bands = splitBands(decodeCounts(buffer, entry.uv_per_count), entry.fs);
    return {
      kind: "record", fs: entry.fs, length, electrode: entry.electrode, seconds: Math.round(length / entry.fs),
      startS: Number.isFinite(entry.from_s) ? entry.from_s : undefined,      // where in the recording the minute starts
      read: (key, n) => (bands[key] && n >= 0 && n < length ? bands[key][lead + n] : undefined),
    };
  } catch {
    return null;
  }
}

const RAW_FRESH_MS = 2500;       // a live head's raw trace is drawn while its frames keep coming

export async function mountPlayer({ button, status, mark = null, note = null, panel = null, caption = null, chains = null, ask = null, relayUrl = DEFAULT_RELAY, allow = [] } = {}) {
  const ctx = new AudioContext();
  // an iPhone's silent switch silences a page's sound unless the page says it is playback (audible.js)
  const audible = createAudible({ ctx });
  window.__audible = audible;
  const say = (text) => { if (status) status.textContent = text; };
  // waiting: the band has started but the browser is holding the sound back until the visitor touches the page;
  // preview: the wand is sweeping in that silence; stopped: the visitor pressed the button to stop it
  const state = { playing: false, waiting: false, preview: false, stopped: false, mode: "idle", heads: 0, piece: null, bars: 0, waves: null, shares: null, singers: 0, engine: savedStyle("harmony"), heart: null, tempo: null };
  window.__player = state;

  let kit;
  try { kit = await renderKit(ctx.sampleRate); }
  catch (err) { say("the band could not load: " + err.message); return null; }

  // who is sharing, and who opened their headband to the music
  const rawHeads = new Map();      // pseudonym -> the raw trace of a head that sends one, split as it arrives
  function onRaw(pseudonym, frame) {
    if (!Array.isArray(frame.x)) return;
    const fs = frame.fs > 0 ? frame.fs : 256;
    let head = rawHeads.get(pseudonym);
    if (!head || head.fs !== fs) {
      head = { fs, at: 0, channel: -1, bands: createLiveBands(fs) };
      const { bands } = head;
      head.source = { kind: "live", fs, electrode: null, read: bands.read, received: () => bands.state.received };
      rawHeads.set(pseudonym, head);
    }
    if (head.channel < 0) {
      // one electrode per head: the best seated one when the first raw frame arrives
      const names = Array.isArray(frame.ch) && frame.ch.length === frame.x.length ? frame.ch : ["TP9", "AF7", "AF8", "TP10"];
      const view = liveViews().find((v) => v.pseudonym === pseudonym);
      const seat = (name) => (view && view.hsi && Number.isInteger(view.hsi[name]) ? view.hsi[name] : 2.5);
      const order = ["TP9", "TP10", "AF7", "AF8"].filter((name) => names.includes(name));
      order.sort((a, b) => seat(a) - seat(b));
      head.channel = order.length ? names.indexOf(order[0]) : 0;
      head.source.electrode = names[head.channel] || null;
    }
    const samples = frame.x[head.channel];
    if (!Array.isArray(samples)) return;
    head.bands.push(samples);
    head.at = performance.now();
  }

  // each admitted sharer's heart, from the `wearable` frames of a Garmin watch or a strap they switched on
  const hearts = createHearts();
  window.__hearts = hearts;
  const relay = createRelay({
    url: relayUrl, allow,
    onSharers: () => describe(),
    onLeave: (pseudonym) => { rawHeads.delete(pseudonym); hearts.forget(pseudonym); describe(); },
    onStale: () => describe(),
    onRaw,
    onWearable: (pseudonym, frame) => hearts.push(pseudonym, frame, Date.now() / 1000),
  });

  const BAND_BPM = 132;
  const gen = createGenerator({ seed: 5, tonicMidi: 57, bpm: BAND_BPM, cruelty: 0.15 });
  let idle = null;
  const piece = await pieceOfTheDay();
  if (piece) {
    idle = createIdle({ stamp: piece.stamp, summary: piece.summary, bars: 16, bpm: 132 });
    state.piece = piece.stamp;
  }

  function liveViews() {
    const at = Date.now() / 1000;
    return relay.sharers(at).filter((v) => v && v.admitted !== false);
  }

  /** The heart the music follows: a live sharer's watch or strap that sent a rate in the last ten seconds, or null. */
  function liveHeart() {
    const views = liveViews();
    const h = views.length ? hearts.current(views.map((v) => v.pseudonym), Date.now() / 1000) : null;
    state.heart = h ? { bpm: h.bpm, source: h.source, device: h.device, rest: h.rest, lift: h.lift } : null;
    return h;
  }

  // what each bar was generated from, kept until the bar is announced: the chains panel draws it
  const made = new Map();
  const RESTING = Object.freeze({ C: 0.3, alphaShare: 0.35, arousal: 0.3, motion: 0.3, asymmetry: 0.2 });
  function pullBar(index) {
    state.bars = index;
    for (const key of made.keys()) if (key < index - 8) made.delete(key);
    const views = liveViews();
    if (views.length) {
      state.mode = "live"; state.heads = views.length;
      // a heart, when one is coming in, sets the tempo and lifts the arousal (heart.js)
      const heart = liveHeart();
      const steered = chainsFromHeart(aggregate(views, Date.now() / 1000), heart);
      gen.bpm = steered.tempo || BAND_BPM;
      state.tempo = gen.bpm;
      const mix = steered.mix;
      made.set(index, { mix, parts: concentrationParts(views[0]), source: `${views.length} ${views.length === 1 ? "person" : "people"} sharing live${heart ? ` · ${heartWords(heart)}` : ""}` });
      return nextBar(gen, mix);
    }
    state.heart = null;
    gen.bpm = BAND_BPM;
    state.heads = 0;
    if (idle) {
      state.mode = "record";
      made.set(index, { mix: idle.controls(index % 16), parts: null, source: "the session's summary" });
      return idle.pullBar(index % 16);
    }
    state.mode = "vamp";
    made.set(index, { mix: RESTING, parts: null, source: "a resting pattern" });
    return nextBar(gen, { ...RESTING });
  }

  // the waves are drawn from whatever the band is playing from: a live head's raw trace if one is coming in,
  // the stored minute of the day's session if nobody is live, and band powers where there is no trace to draw
  const pieceShares = piece ? sharesFromMedians(piece.summary && piece.summary.bands_median) : null;
  const recordSource = piece && piece.eeg ? await storedSource(piece.eeg) : null;
  let waves = null;
  let powers = null;               // the stand-in for when there are only band powers, remade when they change
  function powerSource(shares) {
    const key = JSON.stringify(shares);
    if (!powers || powers.key !== key) {
      powers = powerWaves(shares, 256, waves ? waves.state.pxPerUv : 1);
      powers.key = key;
    }
    return powers;
  }
  function waveSource() {
    const views = liveViews();
    if (views.length) {
      const fresh = performance.now() - RAW_FRESH_MS;
      const head = views.map((v) => rawHeads.get(v.pseudonym)).find((h) => h && h.at >= fresh);
      state.shares = sharesFromViews(views);
      return head ? head.source : powerSource(state.shares);
    }
    state.shares = pieceShares;
    return recordSource || powerSource(pieceShares);
  }
  const about = (source) => (source ? { kind: source.kind, electrode: source.electrode || null, seconds: source.seconds || null } : null);
  /** What the note says the waves are: null when the wand is not moving (the visitor asked the system for less motion). */
  function waveInfo() {
    if (!waves || waves.state.reduced) return null;
    return about(waveSource());
  }
  /** The line over the panel: what is in it now. Silent, or held still, it shows the stored minute, whoever is live. */
  function showCaption() {
    if (!caption || !waves) return;
    const moving = state.playing && !waves.state.reduced;
    caption.textContent = panelCaption({
      shown: moving ? about(waveSource()) : about(recordSource),
      piece, live: liveViews().length, playing: state.playing, still: state.playing && waves.state.reduced,
      silent: state.waiting,
    });
  }
  const chainView = createChains({ root: chains });
  window.__chains = chainView;

  // While the sound is held back the chains step through the day's piece on a wall clock, one bar at a time, as the
  // silent wand does: the bars are the ones the band will play (idle.js answers the same for the same index).
  let silentTimer = null;
  let silentBar = 0;
  function silentStep() {
    const i = silentBar % 16;
    chainView.show({
      data: idle.pullBar(i), mix: idle.controls(i), parts: null, weights: getConcentrationWeights(),
      bar: silentBar, tempo: idle.bpm, source: "the session's summary", silent: true,
    });
    silentBar += 1;
  }
  function startSilent() {
    if (!idle || !chains || silentTimer) return;
    chains.hidden = false;
    silentBar = 0;
    silentStep();
    silentTimer = setInterval(silentStep, (240 / idle.bpm) * 1000);
  }
  function stopSilent() {
    if (silentTimer) clearInterval(silentTimer);
    silentTimer = null;
  }
  function onBar(event) {
    describe();
    const from = made.get(event.bar) || {};
    chainView.show({
      data: event.data, mix: from.mix || null, parts: from.parts || null, weights: getConcentrationWeights(),
      bar: event.bar, tempo: event.tempo, source: from.source || "",
    });
    if (!waves) return;
    const source = waveSource();
    state.waves = waves.state.reduced ? null : { kind: source.kind, electrode: source.electrode || null };
    waves.setSource(source);
    waves.bar(event.time, event.tempo);
  }

  const loop = createLoop({ ctx, kit, pullBar, bpm: idle ? idle.bpm : 132, muted: ["lead"], onBar });
  // the waves swell with whichever music is sounding: both feed one tap, which goes nowhere but to the waves
  const tap = ctx.createGain();
  loop.voices.master.connect(tap);
  waves = createSwim({ audio: ctx, tap, mark, panel });

  // ---- Muse Harmony: the program's own default key (B-flat, major pentatonic), fed four times a second from the
  // same place the waves come from: live heads, else the stored minute (there and back, read against itself)
  const harmony = createHarmony({ ctx, key: presetKey(10, "Major pentatonic") });
  harmony.output.connect(tap);
  window.__harmony = harmony;
  // several people at once: each keeps five voices of their own (choir.js); one person, or nobody, plays as before
  const choir = createChoir({ ctx, key: presetKey(10, "Major pentatonic") });   // to the loudspeaker, as the one head goes
  choir.output.connect(tap);                                                    // and to the waves
  window.__choir = choir;
  const recordSeries = recordSource ? bandPowerSeries({ read: recordSource.read, length: recordSource.length, fs: recordSource.fs }) : null;
  const recordCal = recordSeries && recordSeries.values.length ? calibrationOf(recordSeries.values) : null;
  let harmonyPanel = null;
  if (chains && chains.parentNode) {
    const fig = document.createElement("figure");
    fig.id = "harmony";
    fig.hidden = true;
    chains.parentNode.insertBefore(fig, chains.nextSibling);
    harmonyPanel = createHarmonyPanel({ root: fig });
  }
  const HARMONY_TEMPO = 60;              // the wand sweeps one bar, four seconds, at a time
  let feedTimer = null;
  let barTimer = null;
  let feedFrom = null;
  let feedT0 = 0;
  function harmonyInput() {
    const views = liveViews();
    if (views.length) return { kind: "live", logp: logShares(sharesFromViews(views)) };
    if (recordCal) {
      const n = recordSeries.values.length;
      const k = Math.max(0, Math.floor((ctx.currentTime - feedT0) / recordSeries.stepS));
      const i = Math.floor(k / n) % 2 ? n - 1 - (k % n) : k % n;
      return { kind: "record", logp: recordSeries.values[i] };
    }
    return { kind: "powers", logp: logShares(pieceShares) };
  }
  /** The people who could each sing with five voices of their own: everybody live whose band powers have arrived. */
  function together() {
    const views = liveViews();
    return views.length ? singersFrom(views) : [];
  }
  // The choir sings while two or more people play, and for a little while after one of them falls away: a stream
  // that stops for a few seconds must not send the music back to one head and then start the choir over.
  let choirOn = false;
  let lastTwo = -Infinity;
  function harmonyLine(kind) {
    const live = liveViews().length;
    if (kind === "live") return `${live} ${live === 1 ? "person" : "people"} sharing live: ${harmony.state.center ? "playing" : "calibrating on the first ten seconds"}${state.heart ? ` · ${heartWords(state.heart)}` : ""}`;
    if (kind === "record") return `the stored minute of session ${state.piece}, band power every quarter second`;
    return "the session's band powers (no trace to read)";
  }
  function harmonyStep() {
    const input = harmonyInput();
    if (input.kind !== feedFrom) {
      feedFrom = input.kind;
      if (input.kind === "record") harmony.calibrate(recordCal.center, recordCal.spread);
      else harmony.calibrate(null, null);         // live heads calibrate over their first ten seconds, as in the program
    }
    // a live heart: the drone beats with it and the voices loosen as it rises above its rest
    const heart = input.kind === "live" ? liveHeart() : null;
    if (input.kind !== "live") state.heart = null;           // nobody live: no heart to follow, and the line says so
    harmony.setHeart(harmonyFromHeart(heart, { hold: DEFAULTS.hold, glide: DEFAULTS.glide }));
    const at = ctx.currentTime;
    const present = input.kind === "live" ? together() : [];
    if (present.length >= 2) {
      choirOn = true;
      lastTwo = at;
    } else if (choirOn && at - lastTwo > CHOIR.graceS) {
      choirOn = false;
    }
    if (choirOn) {
      if (!choir.state.running) choir.start();
      choir.setHeart(harmony.heart);
      choir.feed(present, at);                      // whoever has fallen silent is held in their place by the choir itself
    } else if (choir.state.running) {
      choir.stop(0.8);
    }
    const many = choirOn ? choir.list() : [];
    if (state.singers !== many.length) {
      state.singers = many.length;
      showNote();                                   // the note says how many sing
    }
    // while the choir sings, the one head made of everybody's average is still fed, silently: it is ready when they leave
    if (input.logp) harmony.feed(input.logp, at, choirOn ? { gain: 0, fade: 0.4 } : {});
    if (harmonyPanel && state.playing) {
      const who = many.length ? many[Math.floor(at / 8) % many.length] : null;
      const theirs = who ? choir.stateOf(who.id) : null;
      if (theirs) harmonyPanel.show(theirs, `${many.length} people sharing live, each with five voices of their own · these are ${who.name}’s`);
      else harmonyPanel.show(harmony.state, harmonyLine(input.kind));
    }
  }
  function harmonyBar() {
    if (!waves) return;
    const source = waveSource();
    state.waves = waves.state.reduced ? null : { kind: source.kind, electrode: source.electrode || null };
    waves.setSource(source);
    waves.bar(ctx.currentTime, HARMONY_TEMPO);
    describe();
  }
  function startHarmony() {
    harmony.start();
    feedT0 = ctx.currentTime;
    feedFrom = null;
    harmonyStep();
    feedTimer = setInterval(harmonyStep, 250);
    harmonyBar();
    barTimer = setInterval(harmonyBar, (240 / HARMONY_TEMPO) * 1000);
  }
  function stopHarmony() {
    if (feedTimer) clearInterval(feedTimer);
    if (barTimer) clearInterval(barTimer);
    feedTimer = null;
    barTimer = null;
    harmony.stop();
    choir.stop();
    choirOn = false;
    state.singers = 0;
    if (harmonyPanel) harmonyPanel.hide();
  }
  /** The note, for Muse Harmony: the same layout, its own words. */
  function harmonyWords(base, live) {
    const singing = live >= 2 ? state.singers : 0;
    const from = live
      ? `the ${live === 1 ? "person" : `${live} people`} sharing now`
      : recordCal ? `a stored minute of session ${state.piece}`
        : "the band powers of the day's session";
    return {
      ...base,
      title: "Muse Harmony",
      what: singing
        ? `Five voices for each of the ${singing} people sharing now, one per brain-wave band, over one drone.`
        : `Five voices, one per brain-wave band, over a drone, made as it plays from ${from}.`,
      how: "When a band rises, its voice steps up the scale.",
      more: { text: "The other music shows every rule", href: base.more.href },
    };
  }
  waves.setStill(recordSource);                    // while the band is silent the panel shows the start of the stored minute, still
  window.__waves = waves;

  // the note that says what is being heard: shown when the music starts, gone when it stops
  let noteClosed = false;
  let noteKey = null;
  function showNote() {
    if (!note || noteClosed) return;
    const live = liveViews().length;
    const drawn = waveInfo();
    const key = `${state.engine}|${live}|${state.singers}|${state.piece}|${drawn ? `${drawn.kind}:${drawn.electrode}` : "none"}|${state.heart ? `${state.heart.source}:${Math.round(state.heart.bpm / 5)}` : "-"}`;
    if (key !== noteKey) {
      noteKey = key;
      const base = hearingNote({ live, piece: live ? null : (idle ? piece : null), waves: drawn });
      const plain = state.engine === "harmony" ? harmonyWords(base, live) : base;
      const words = live && state.heart ? { ...plain, how: `${plain.how} ${heartNote(state.engine, state.heart)}` } : plain;
      const el = (tag, text, cls) => {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (cls) node.className = cls;
        return node;
      };
      const close = el("button", "×", "x");
      close.type = "button";
      close.title = "Close this note";
      close.setAttribute("aria-label", "Close this note");
      close.addEventListener("click", (event) => { event.stopPropagation(); noteClosed = true; note.hidden = true; });
      const first = el("p");
      first.append(el("b", `${words.title}. `), words.what);
      const parts = [close, first, el("p", words.how)];
      if (words.waves) {
        const legend = el("p", `${words.waves[0]} `);
        BANDS.forEach((band, i) => {
          const chip = el("span", "", "band-chip");
          const dot = el("i");
          dot.style.background = band.color;
          chip.append(dot, band.key);
          legend.append(chip, i < BANDS.length - 1 ? " " : "");
        });
        legend.append(`. ${words.waves[1]}`);
        parts.push(legend);
      }
      const last = el("p", "♪ stops it · ", "foot");
      const link = el("a", words.more.text);
      link.href = words.more.href;
      last.append(link);
      parts.push(last);
      note.replaceChildren(...parts);
    }
    if (note.hidden) {
      // under the menu when the menu is in sight; otherwise pinned to the corner of the window, so a visitor
      // far down the page still learns why there is music and how to stop it
      const nav = document.querySelector(".band-bar") || document.querySelector("nav");
      const box = nav ? nav.getBoundingClientRect() : null;
      note.classList.toggle("floating", !box || box.bottom < 0 || box.top > window.innerHeight);
    }
    note.hidden = false;
    stepAside();
  }

  // On a phone the pinned note lands on the head's picture, which is in the first screenful there. Where it does,
  // it says its piece for a few seconds and then goes to its place under the menu, beside the button and the line
  // that says what is playing. Looked at again on every bar, so a note the head scrolls under steps aside as well.
  const NOTE_OVER_HEAD_MS = 9000;
  let aside = null;
  function stepAside() {
    if (aside || !note || note.hidden || !note.classList.contains("floating")) return;
    const stage = document.querySelector(".head-stage");
    if (!stage) return;
    const a = note.getBoundingClientRect();
    const b = stage.getBoundingClientRect();
    if (!(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)) return;
    aside = setTimeout(() => { aside = null; note.classList.remove("floating"); }, NOTE_OVER_HEAD_MS);
  }

  function describe() {
    showCaption();
    if (ask) ask.hidden = !state.waiting;
    if (!state.playing) {
      say(window.__bandYield ? "quiet while the recorded night plays" : state.stopped ? "stopped · ♪ plays it again" : state.waiting ? "tap anywhere or press a key for sound" : "starting the band");
      return;
    }
    if (ctx.state !== "running" && !document.hidden) {
      // a phone call, another app's sound, a return from the background: the phone has taken the sound away
      say("the sound was interrupted: tap anywhere to bring it back");
      return;
    }
    const views = liveViews();
    const by = state.engine === "harmony" ? "Muse Harmony: " : "";
    if (views.length) say(`${by}playing ${views.length} ${views.length === 1 ? "person" : "people"} sharing live${state.heart ? ` · ${heartWords(state.heart)}` : ""} · ♪ stops it`);
    else if (by && recordCal) say(`${by}nobody is sharing, so it plays the stored minute of session ${state.piece} · ♪ stops it`);
    else if (idle) say(`${by}nobody is sharing: a piece generated from the record, session ${state.piece} · ♪ stops it`);
    else say(`${by}playing · ♪ stops it`);
    showNote();                                   // the note follows who is playing (a head joins, the last one leaves)
  }

  let starting = false;
  async function start() {
    if (state.playing || starting || window.__bandYield) return;      // a recorded night has the floor (yieldTo)
    starting = true;
    // where the browser has not let the page sound yet, this waits for the gesture that does
    try {
      if (state.engine === "harmony") { await ctx.resume(); startHarmony(); }
      else await loop.play();
    } catch (err) { say("could not start audio: " + err.message); return; } finally { starting = false; }
    if (window.__bandYield) { loop.stop(); stopHarmony(); describe(); return; }    // a recorded night began meanwhile
    state.playing = true;
    state.waiting = false;
    state.preview = false;
    state.stopped = false;
    stopSilent();
    button.setAttribute("aria-pressed", "true");
    button.textContent = "♪ stop";
    waves.start();
    if (chains) chains.hidden = state.engine !== "chains";    // the chains are drawn while there is a bar to draw
    describe();
  }

  function stop(byVisitor = true) {
    if (!state.playing) return;
    loop.stop();
    stopHarmony();
    state.playing = false;
    button.setAttribute("aria-pressed", "false");
    button.textContent = "♪ listen";
    state.stopped = !!byVisitor;          // for this visit only: the next visit starts again
    state.waiting = false;
    state.preview = false;
    stopSilent();
    audible.rest();
    waves.stop();
    if (aside) { clearTimeout(aside); aside = null; }
    if (note) note.hidden = true;
    if (chains) chains.hidden = true;
    chainView.clear();
    describe();
  }

  // Another sound of the page (the front page's recorded night) takes the floor: the band keeps quiet while it
  // plays and goes on by itself afterwards, unless the visitor had stopped the band themselves.
  function yieldTo(on) {
    window.__bandYield = !!on;
    if (on) { if (state.playing) stop(false); else describe(); return; }
    if (!state.stopped && !state.playing) { audible.open(); ctx.resume().catch(() => {}); start(); } else describe();
  }

  // Which music: "Music style", two labelled options in the music's own column, right above the panel of the music it
  // picks (on a phone, under the menu); one choice for the whole site, kept on this browser. Picking the other one
  // while the music plays switches at once; picking one before the sound has started starts it (the click is the
  // gesture the browser waits for).
  function switchTo(next) {
    if (next === state.engine) return;
    const was = state.playing;
    if (was) stop(false);
    state.engine = next;
    stopSilent();
    if (was || !state.stopped) { audible.open(); ctx.resume().catch(() => {}); start(); }
    else describe();
  }
  // "See more": once MarGoth Chains is the chosen style a link to the band's own page stands under the options. It is
  // the way to that page (asked for on 1 Jan 2027: out of the site's menu, on a "See more" where it is picked to be heard).
  const picker = createStylePicker({ value: state.engine, onChange: switchTo,
    more: { key: "chains", href: "music/listen.html?relay=1", text: "See more →", title: "MarGoth Chains: the whole instrument, with its desk and its keys" } });
  if (chains && chains.parentNode) chains.parentNode.insertBefore(picker.el, chains);
  else (status || button).insertAdjacentElement("afterend", picker.el);

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (state.playing) { stop(); return; }
    audible.open();
    ctx.resume().catch(() => {});
    start();
  });

  // Any gesture, anywhere, brings the sound in: a tap on a link or a field counts as much as a tap on the page.
  // The context is resumed inside every gesture, because a browser only honours the call made in one, and
  // start() is already waiting on it if an earlier touch did not count (a scroll, a modifier key). On a phone the
  // touch that counts is the lifting of the finger (touchend) or the click a screen reader sends in its place.
  // The page goes on listening while the band plays: a phone can take the sound away again (a call, another app,
  // a return from the background), and the next touch brings it back.
  const GESTURES = ["pointerdown", "keydown", "touchend", "click"];
  function onGesture(event) {
    if (state.stopped || window.__bandYield) return;
    if (event.target && event.target.closest && event.target.closest("#listen, #music-style, .night-bar")) return;   // the buttons and the picker speak for themselves
    if (state.playing) {
      if (document.hidden) return;
      if (audible.wants()) audible.open();
      if (ctx.state !== "running") (state.engine === "harmony" ? ctx.resume() : loop.resume()).then(describe, () => {});
      return;
    }
    audible.open();
    ctx.resume().catch(() => {});
    start();
  }

  /**
   * On arrival, every visit: sound at once where the browser allows it. Where it does not, the wand and the chains
   * start in silence and the page asks for the one tap or key press the browser wants.
   */
  async function arrive() {
    for (const type of GESTURES) document.addEventListener(type, onGesture, { capture: true, passive: true });
    try { await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 400))]); } catch { /* refused: wait for a gesture */ }
    if (state.playing || starting || state.stopped) return;
    if (ctx.state === "running") { await start(); return; }
    state.waiting = true;
    state.preview = waves.preview({ source: recordSource, tempo: idle ? idle.bpm : 132 });
    if (state.preview && state.engine === "chains") startSilent();          // not for a visitor who asked for less motion: their page stays still
    describe();
  }

  // a hidden tab throttles timers to about 1 Hz; the loop suspends the context and reanchors
  document.addEventListener("visibilitychange", () => {
    if (!state.playing) return;
    const harmonyOn = state.engine === "harmony";
    if (document.hidden) { audible.rest(); if (harmonyOn) ctx.suspend().catch(() => {}); else loop.suspend(); }
    else { if (audible.state.loop !== "none") audible.open(); (harmonyOn ? ctx.resume() : loop.resume()).then(describe, () => {}); }
  });
  // the line under the menu says so when the phone has taken the sound away, and stops saying so when it is back
  ctx.addEventListener("statechange", () => { if (state.playing) describe(); });

  button.disabled = false;
  describe();
  arrive();
  return { start, stop, yieldTo, state, loop, relay, ctx, waves, harmony, choir, tap, picker };
}
