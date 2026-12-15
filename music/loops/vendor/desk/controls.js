'use strict';
// D2c · one shared range control for mixer banks (upright), single controls,
// cable depth, Play's sound card and the compact rows.
//
// Gesture contract: a drag previews on `input` and commits ONE command on
// `change`. Escape or pointer cancellation during a gesture restores the value
// it started from and records nothing. Arrow, Page, Home and End keys are the
// native ones (each press is its own committed step). The accessible name is
// the visible label (or a longer name that contains it); the value text
// carries units. A separate violet "Now" value and marker show where cables
// move the value on the presented step; it never moves the handle and is not
// announced (no live region).
let rangeControlSeq = 0, rangeActive = null;
// Assigned in bindings.js: the inspector's depth, the compact Hand dial and Swing.
let signalDepthCtl = null, manualDialCtl = null, swingCtl = null;
// Escape cancels a gesture in progress wherever focus is (the innermost mode).
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && rangeActive?.cancel()) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
function rangeControl(o) {
  const { label, min = 0, max = 100, step = 1, unit = '%', vertical = false, inline = false,
    format = v => Math.round(v) + unit, onPreview = null, onCommit = null } = o;
  let input = o.input || null;
  const host = input?.closest('label') || null;
  if (!input) { input = document.createElement('input'); input.type = 'range'; }
  if (!input.id) input.id = o.id || 'range' + (++rangeControlSeq);
  Object.assign(input, { min: String(min), max: String(max), step: String(step) });
  if (o.value !== undefined) input.value = String(o.value);
  if (vertical) input.setAttribute('orient', 'vertical');
  const box = make('div', 'range-control' + (vertical ? ' upright' : ' level') + (inline ? ' inline' : '') + (o.cls ? ' ' + o.cls : ''));
  const lab = make('label', 'rc-label', label); lab.htmlFor = input.id;
  if (o.name && o.name !== label) input.setAttribute('aria-label', o.name);
  else input.removeAttribute('aria-label');
  const out = o.output || make('output');
  out.classList.add('rc-value'); out.htmlFor = input.id;
  const track = make('span', 'rc-track');
  const mark = make('span', 'rc-now-mark'); mark.setAttribute('aria-hidden', 'true'); mark.hidden = true;
  track.append(input, mark);
  const now = make('span', 'rc-now'); now.hidden = true;
  now.setAttribute('aria-live', 'off');
  box.append(lab, now, track, out);
  if (host) { if (host.id) box.id = host.id; box.hidden = host.hidden; host.replaceWith(box); }
  if (o.parent) o.parent.append(box);

  let committed = input.valueAsNumber, start = null, held = false, refuse = null;
  const read = () => input.valueAsNumber;
  const show = v => {
    const text = format(v);
    if (out.textContent !== text) out.textContent = text;
    input.setAttribute('aria-valuetext', text);
  };
  show(committed);
  function cancel() {
    if (start === null) return false;
    const prev = start; start = null; if (rangeActive === api) rangeActive = null;
    input.value = String(prev); show(prev);
    onPreview?.(prev, { cancel: true });
    refuse = held ? prev : null;     // the pointer is still down: ignore the rest of this drag
    return true;
  }
  // One gesture ends as one commit or one cancel. Some engines (WebKit when the
  // layout changes under the pointer) end a drag without firing change; then
  // the release itself commits what was previewed.
  function finish() {
    const v = read(), prev = start ?? committed; start = null; if (rangeActive === api) rangeActive = null;
    if (prev !== v) { committed = v; onCommit?.(v, prev); }
  }
  input.addEventListener('pointerdown', () => { held = true; refuse = null; });
  const release = () => { if (!held) return; held = false; setTimeout(() => { if (held) return; refuse = null; if (start !== null) finish(); }, 0); };
  window.addEventListener('pointerup', release, true);
  input.addEventListener('pointercancel', () => { cancel(); held = false; refuse = null; });
  input.addEventListener('lostpointercapture', release);
  input.addEventListener('input', e => {
    if (refuse !== null) { input.value = String(refuse); e.stopImmediatePropagation(); return; }
    if (start === null) { start = committed; rangeActive = api; }
    const v = read(); show(v); onPreview?.(v, { cancel: false });
  });
  input.addEventListener('change', e => {
    if (refuse !== null) { input.value = String(refuse); e.stopImmediatePropagation(); return; }
    finish();
  });
  // Home is always the minimum and End the maximum. WebKit maps them by inline
  // direction, which the upright (vertical-lr, rtl) mode reverses.
  input.addEventListener('keydown', e => {
    if ((e.key !== 'Home' && e.key !== 'End') || e.altKey || e.ctrlKey || e.metaKey || input.disabled) return;
    e.preventDefault();
    const target = e.key === 'Home' ? min : max;
    if (read() === target) return;
    input.value = String(target);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const api = {
    box, input, output: out, label: lab,
    get dragging() { return start !== null; },
    // A redraw never moves the handle under a gesture in progress.
    set(v) {
      committed = v;
      if (start !== null) return;
      if (read() !== v) input.value = String(v);
      show(read());
    },
    preview(v) { if (start === null) { if (read() !== v) input.value = String(v); show(read()); } },
    disabled(on) { input.disabled = !!on; box.classList.toggle('disabled', !!on); },
    // The violet Now value: null hides it. `at` places the marker (0..1).
    now(v, at) {
      const hide = v === null || v === undefined;
      if (now.hidden !== hide) now.hidden = hide;
      if (mark.hidden !== hide) mark.hidden = hide;
      if (hide) return;
      const text = 'Now ' + format(v);
      if (now.textContent !== text) now.textContent = text;
      const f = Math.max(0, Math.min(1, at ?? (v - min) / (max - min)));
      box.style.setProperty('--now', f.toFixed(4));
    },
    cancel,
  };
  return api;
}

// The mix: one state, every surface. Play's sound card, the transport volume,
// Stereo Out's faders and Harmony's Pad breath all register here, so a change
// in one shows in the others in the same frame.
const mixControls = { volume: [], reverb: [], warmth: [], padDuck: [] };
const MIX_RANGE = { volume: [0, 100], reverb: [0, 100], warmth: [0, 100], padDuck: [0, 85] };
const MIX_LABEL = { volume: 'master level', reverb: 'Space', warmth: 'Warmth', padDuck: 'Pad breath' };
function mixControl(key, opts) {
  const [min, max] = MIX_RANGE[key];
  const ctl = rangeControl({ min, max, step: 1, unit: '%', ...opts,
    onPreview: v => previewMix(key, v / 100, ctl),
    onCommit: (v, prev) => commitMix(key, v / 100, prev / 100) });
  ctl.set(Math.round(project[key] * 100));
  mixControls[key].push(ctl);
  return ctl;
}
function previewMix(key, value, from) {
  project[key] = value; setDirty(true);
  if (key === 'volume') {
    if (sound) sound.output.gain.setTargetAtTime(value, ctx.currentTime, .015);
    if (abSound) abSound.output.gain.setTargetAtTime(value, ctx.currentTime, .015);
    setComparisonVolume(value);
    for (const id of ['before', 'after']) $(id).volume = value;
  }
  for (const c of mixControls[key]) if (c !== from) c.preview(Math.round(value * 100));
}
function commitMix(key, value, prev) {
  project[key] = prev;
  if (Math.abs(prev - value) < 1e-9) return;
  dispatch(M.commands.setMacro({ [key]: value }));
}
function syncMix(locked) {
  for (const [key, list] of Object.entries(mixControls))
    for (const c of list) { c.set(Math.round(project[key] * 100)); c.disabled(locked && key !== 'volume'); }
}
// Set/Now: the presented event's value beside the set one, only where a cable
// reaches the target. A bypassed route leaves Now at the set value.
function mixNow(e) {
  for (const key of ['reverb', 'warmth', 'padDuck']) {
    const routed = !!e && project.routes.some(r => r.target === key);
    const v = routed && Number.isFinite(e[key]) ? Math.round(e[key] * 100) : null;
    for (const c of mixControls[key]) c.now(v);
  }
}
