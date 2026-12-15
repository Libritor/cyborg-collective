'use strict';
// C5/C6 piano roll: free notes for the selected bar, in the Melody workstation
// (lead) and the Harmony workstation (bass), under a collapsed "Free notes"
// disclosure below the simple score. Every add, move, resize, velocity change
// or delete is one DeskModel command, so it is one undo step. Clashes are
// allowed: a note outside the chord is outlined, never moved.
//
// C6 rule: the roll only ever edits a note it shows. Every command first checks
// that the note belongs to the displayed bar group and lane; a change of bar,
// link group or lane clears the selection and cancels a drag in progress.
const pianoRoll = (() => {
  const LANES = { melody: 0, harmony: 1 };
  const LANE_NAMES = ['Lead', 'Bass'];
  const ROWS = 25;                                   // two octaves and a top note
  const RANGE = [Pitch.RANGES.pulse, Pitch.RANGES.bass];
  const START = [60, 28];                            // lowest row when a workstation first opens
  const BAR = TimingEngine.TICKS_PER_BAR, BEAT = TimingEngine.TPQ;
  const box = $('pianoRoll'), grid = $('rollGrid');
  const low = [...START];                            // lowest visible pitch, per lane
  let lane = null, context = '', selected = null, cursor = { tick: 0, midi: 64 }, gesture = null, key = '', erase = false;
  const playhead = make('i', 'roll-playhead');
  playhead.setAttribute('aria-hidden', 'true');

  const snap = () => Number($('rollSnap').value);
  const pitchName = m => G.note(m);
  const locked = () => !!replay || !!preview;
  const chordTones = bar => {
    const [b, f, pad, hook] = G.chords[project.progression[bar]];
    return new Set([b, f, ...pad, ...hook].map(m => m % 12));
  };
  const place = tick => {
    const beat = Math.floor(tick / BEAT) + 1, rest = tick % BEAT;
    return 'beat ' + beat + (rest ? ' tick ' + rest : '');
  };
  const lengthText = len => {
    const beats = len / BEAT;
    return Number.isInteger(beats) ? beats + (beats === 1 ? ' beat' : ' beats') : len + ' ticks';
  };
  // Quiet notes are dim amber, loud ones bright: velocity reads at a glance.
  const velocityColour = v => {
    const t = v / 127, mix = (a, b) => Math.round(a + (b - a) * t);
    return `rgb(${mix(0x6b, 0xff)},${mix(0x52, 0xb4)},${mix(0x2c, 0x54)})`;
  };
  const notes = () => G.freeNotesOf(project, selectedBar).filter(n => n.lane === lane);
  // The one gate for every edit: a note the roll is showing right now (this bar's
  // group, this lane, inside the pitch window), or nothing.
  const inWindow = n => n.midi >= low[lane] && n.midi < low[lane] + ROWS;
  const visible = id => (id && lane !== null && notes().find(n => n.id === id && inWindow(n))) || null;
  const describe = (n, tones) => pitchName(n.midi) + ', ' + place(n.tick) + ', length ' + lengthText(n.length) +
    ', velocity ' + n.velocity + (tones.has(n.midi % 12) ? '' : ', outside ' + project.progression[selectedBar]);
  const clampMidi = m => Math.max(RANGE[lane][0], Math.min(RANGE[lane][1], m));
  const clampTick = t => Math.max(0, Math.min(BAR - 1, t));
  const clampLen = l => Math.max(1, Math.min(3072, l));
  const snapped = t => Math.round(t / snap()) * snap();
  const what = () => LANE_NAMES[lane] + ' note · bar ' + (selectedBar + 1);
  const status = text => { $('rollStatus').textContent = text; };
  function follow(midi) {                            // keep a pitch inside the visible window
    if (midi < low[lane]) low[lane] = midi;
    if (midi >= low[lane] + ROWS) low[lane] = midi - ROWS + 1;
    low[lane] = Math.max(RANGE[lane][0], Math.min(RANGE[lane][1] - ROWS + 1, low[lane]));
  }
  function cancelGesture() {
    if (!gesture) return;
    if (grid.hasPointerCapture?.(gesture.pointer)) grid.releasePointerCapture(gesture.pointer);
    gesture = null;
  }
  // `checked`: the caller validated the note before moving the window to follow it.
  function edit(id, patch, verb, message, checked = false) {
    if (locked() || (!checked && !visible(id))) { selected = null; refresh(); return false; }
    if(patch.length!==undefined)patch.timed=true;
    dispatch(M.commands.updateFreeNote(id, patch, verb + ' ' + what()));
    if (message) status(message);
    return true;
  }
  function add(tick, midi) {
    if (locked() || lane === null) return;
    if (G.freeNotesOf(project, selectedBar).length >= G.FREE_PER_BAR) { status('This bar already holds ' + G.FREE_PER_BAR + ' free notes.'); return; }
    const note = { lane, tick: clampTick(tick), midi: clampMidi(midi), length: Number($('rollLength').value || $('rollLength').dataset.next), timed:true, velocity: Number($('rollVelocity').value) || 96 };
    const cmd = M.commands.addFreeNote(selectedBar, note, 'add ' + what());
    dispatch(cmd);
    if (!cmd.id) return;
    selected = cmd.id; refresh();
    status('Added ' + pitchName(note.midi) + ' at ' + place(note.tick) + '.');
    focusSelected();
  }
  function remove(id) {
    const n = visible(id);
    if (locked() || !n) { selected = null; refresh(); return; }
    // Focus moves to the next note in time, or back to the grid.
    const list = notes(), at = list.indexOf(n), next = list[at + 1] || list[at - 1] || null;
    dispatch(M.commands.removeFreeNote(id, 'delete ' + what()));
    selected = null; cursor = { tick: n.tick, midi: n.midi };
    refresh();
    status('Deleted ' + pitchName(n.midi) + ' at ' + place(n.tick) + '.' + (erase ? ' Erase mode is on; Esc turns it off.' : ''));
    const target = next && grid.querySelector(`[data-note="${next.id}"]`);
    if (target && !erase) { selected = next.id; refresh(); focusSelected(); } else grid.focus();
  }
  function focusSelected() { grid.querySelector(`[data-note="${selected}"]`)?.focus(); }
  function setErase(on) {
    erase = on;
    press($('rollErase'), erase);
    box.classList.toggle('erasing', erase);
    status(erase ? 'Erase mode: click notes to delete them. Esc turns it off.' : 'Erase mode off.');
  }
  const refresh = () => {
    if (selected && !visible(selected)) selected = null;
    key = ''; render();
  };
  // A new pitch window: end any drag, keep the cursor inside it, and drop a
  // selection it no longer shows (refresh).
  function shiftWindow(by) {
    cancelGesture();
    low[lane] += by; follow(low[lane]); follow(low[lane] + ROWS - 1);
    cursor = { tick: cursor.tick, midi: Math.max(low[lane], Math.min(low[lane] + ROWS - 1, cursor.midi)) };
    refresh();
  }

  function render() {
    const isLocked = locked(), tones = chordTones(selectedBar), list = notes();
    const sel = visible(selected);
    const k = JSON.stringify([lane, selectedBar, low[lane], project.progression[selectedBar], list, selected, cursor, isLocked, snap(), erase]);
    $('rollCount').textContent = String(list.length);
    if (k === key) return;
    key = k;
    const keepFocus = grid.contains(document.activeElement) ? document.activeElement.dataset.note || 'grid' : null;
    $('rollTitle').textContent = 'Bar ' + (selectedBar + 1) + ' · ' + LANE_NAMES[lane] + ' · ' + project.progression[selectedBar];
    const rows = [];
    for (let r = ROWS - 1; r >= 0; r--) {
      const midi = low[lane] + r, row = make('div', 'roll-row' + (tones.has(midi % 12) ? ' tone' : '') + (midi % 12 === 0 ? ' octave' : ''));
      row.style.top = ((ROWS - 1 - r) / ROWS * 100) + '%';
      row.append(make('span', 'roll-key', midi % 12 === 0 || tones.has(midi % 12) ? pitchName(midi) : ''));
      rows.push(row);
    }
    const marks = [1, 2, 3].map(b => { const m = make('i', 'roll-beat'); m.style.left = (b / 4 * 100) + '%'; return m; });
    // The editing cursor: a dashed cell where Enter adds. The playback line is a separate, solid bar.
    const cur = make('i', 'roll-cursor');
    cur.setAttribute('aria-hidden', 'true');
    Object.assign(cur.style, { left: (cursor.tick / BAR * 100) + '%', top: ((low[lane] + ROWS - 1 - cursor.midi) / ROWS * 100) + '%', height: (100 / ROWS) + '%' });
    const els = list.filter(inWindow).map(n => {
      const el = make('button', 'roll-note' + (tones.has(n.midi % 12) ? '' : ' clash') + (n.id === selected ? ' selected' : '') + (n.tick + n.length > BAR ? ' sustains' : ''));
      el.type = 'button'; el.dataset.note = n.id; el.disabled = isLocked;
      el.setAttribute('aria-label', describe(n, tones) + (n.tick + n.length > BAR ? ', sustains past the bar line' : ''));
      el.setAttribute('aria-pressed', String(n.id === selected));
      el.title = 'Free note · placed by you. ' + describe(n, tones) + (n.tick + n.length > BAR ? ' · sustains past the bar line' : '') +
        '. Plays exactly as placed; the chain never redraws or learns from it.';
      Object.assign(el.style, {
        left: (n.tick / BAR * 100) + '%', width: (Math.min(n.length, BAR - n.tick) / BAR * 100) + '%',
        top: ((low[lane] + ROWS - 1 - n.midi) / ROWS * 100) + '%', height: (100 / ROWS) + '%',
        background: velocityColour(n.velocity),
      });
      el.append(make('span', 'roll-edge'));            // shows the resize cursor; the hit test is geometric
      return el;
    });
    grid.replaceChildren(...rows, ...marks, cur, playhead, ...els);
    grid.setAttribute('aria-label', 'Free-note grid, bar ' + (selectedBar + 1) + ', cursor at ' + pitchName(cursor.midi) + ', ' + place(cursor.tick) +
      '. Arrow keys move the cursor, Enter adds a note.');
    const below = list.filter(n => n.midi < low[lane]).length, above = list.filter(n => n.midi >= low[lane] + ROWS).length;
    $('rollRange').textContent = pitchName(low[lane]) + '–' + pitchName(low[lane] + ROWS - 1) + (below || above ? ` · ${above} above, ${below} below` : '');
    $('rollSelected').textContent = sel ? 'Selected: ' + pitchName(sel.midi) + ' · ' + place(sel.tick) + ' · ' + lengthText(sel.length) : 'No note selected';
    const duration=$('rollLength'), ticks=sel?.length??Number(duration.dataset.next);
    $('rollLengthName').textContent=sel?'Length':'Next length';
    duration.options[0].textContent=ticks+' ticks';
    duration.value=String(ticks);
    if(duration.selectedIndex<0)duration.selectedIndex=0;
    duration.disabled=isLocked;
    $('rollVelocityName').textContent = sel ? 'Velocity' : 'Next note velocity';
    $('rollVelocity').disabled = isLocked;
    if (document.activeElement !== $('rollVelocity')) $('rollVelocity').value = sel ? sel.velocity : ($('rollVelocity').dataset.next || 96);
    $('rollVelocityOut').textContent = $('rollVelocity').value;
    $('rollDelete').disabled = isLocked || !sel;
    for (const id of ['rollAdd', 'rollSnap', 'rollDown', 'rollUp', 'rollErase']) $(id).disabled = isLocked;
    moveHead();
    if (keepFocus === 'grid') grid.focus({ preventScroll: true });
    else if (keepFocus) grid.querySelector(`[data-note="${keepFocus}"]`)?.focus({ preventScroll: true });
  }

  // The playback line follows the presented transport time on the swung step
  // windows, so it agrees with the score columns and the sound. It is drawn only
  // while the displayed bar group is sounding (muted lanes included) and never
  // re-renders notes, so focus and drags survive it.
  function moveHead() {
    const e = running ? shown?.event : null;
    const on = !!e && lane !== null && !box.hidden && G.members(project, selectedBar).includes(e.bar) && !replay && !preview;
    playhead.hidden = !on;
    if (!on) return;
    const [start, end] = TimingEngine.stepWindow(e.i, project.swing);
    const frac = shown.t !== undefined && e.time ? Math.max(0, Math.min(1, (ctx.currentTime - shown.t) / e.time)) : 0;
    playhead.style.left = ((start + (end - start) * frac) / BAR * 100) + '%';
  }

  function sync() {
    const part = $('view-score').dataset.part;
    const next = Object.hasOwn(LANES, part) ? LANES[part] : null;
    box.hidden = next === null;
    if (next === null) { lane = null; context = ''; key = ''; cancelGesture(); if (erase) setErase(false); return; }
    // A new bar, link group or lane is a new context: forget the selection, end any drag.
    const ctxKey = next + '|' + G.members(project, selectedBar).join(',');
    if (ctxKey !== context) {
      if (next !== lane) cursor = { tick: 0, midi: low[next] + 12 };
      lane = next; context = ctxKey; selected = null; key = '';
      cancelGesture();
    }
    if (selected && !visible(selected)) selected = null;
    if (locked()) cancelGesture();
    render();
  }

  // Pointer: one click selects a note; dragging moves it, dragging its right edge
  // resizes it; a click on an empty place adds. The preview moves the element and
  // one command commits on release. In erase mode a click deletes.
  const point = e => {
    const r = grid.getBoundingClientRect();
    return { tick: (e.clientX - r.left) / r.width * BAR, row: Math.floor((e.clientY - r.top) / r.height * ROWS), r };
  };
  grid.addEventListener('pointerdown', e => {
    if (e.button !== 0 || locked() || lane === null) return;
    const el = e.target.closest('.roll-note');
    const p = point(e);
    if (!el) {
      if (erase) return;
      const midi = low[lane] + ROWS - 1 - p.row;
      cursor = { tick: clampTick(Math.floor(p.tick / snap()) * snap()), midi: clampMidi(midi) };
      add(cursor.tick, cursor.midi);
      e.preventDefault();
      return;
    }
    const n = visible(el.dataset.note);
    if (!n) { refresh(); return; }
    e.preventDefault();
    if (erase) { remove(n.id); return; }
    if (selected !== n.id) { selected = n.id; refresh(); }
    const live = grid.querySelector(`[data-note="${n.id}"]`);
    gesture = { id: n.id, el: live, pointer: e.pointerId, ctx: context, mode: live.getBoundingClientRect().right - e.clientX <= 8 ? 'resize' : 'move', start: p, from: { ...n }, patch: null };
    grid.setPointerCapture(e.pointerId);
    live.focus({ preventScroll: true });
  });
  grid.addEventListener('pointermove', e => {
    if (!gesture || e.pointerId !== gesture.pointer) return;
    const p = point(e), dTick = snapped(p.tick - gesture.start.tick), dRow = p.row - gesture.start.row;
    const f = gesture.from;
    gesture.patch = gesture.mode === 'resize'
      ? { length: clampLen(f.length + dTick) }
      : { tick: clampTick(f.tick + dTick), midi: clampMidi(f.midi - dRow) };
    const n = { ...f, ...gesture.patch };
    Object.assign(gesture.el.style, {
      left: (n.tick / BAR * 100) + '%', width: (Math.min(n.length, BAR - n.tick) / BAR * 100) + '%',
      top: ((low[lane] + ROWS - 1 - n.midi) / ROWS * 100) + '%',
    });
  });
  const endGesture = e => {
    if (!gesture || e.pointerId !== gesture.pointer) return;
    const { id, patch, from, ctx: started } = gesture;
    cancelGesture();
    if (started !== context) { refresh(); return; }
    if (patch && Object.entries(patch).some(([k, v]) => from[k] !== v)) {
      const n = { ...from, ...patch };
      if (patch.length) edit(id, patch, 'resize', 'Length ' + lengthText(n.length) + '.');
      else edit(id, patch, 'move', 'Moved to ' + pitchName(n.midi) + ', ' + place(n.tick) + '.');
    } else {
      refresh();
      status('Selected ' + pitchName(from.midi) + ', ' + place(from.tick) + '.');
    }
    focusSelected();
  };
  grid.addEventListener('pointerup', endGesture);
  grid.addEventListener('pointercancel', () => { cancelGesture(); refresh(); });

  // Keyboard: on the grid, arrows move the cursor and Enter adds; on a note,
  // arrows move it a semitone or a snap step, Shift+←/→ changes its length,
  // Delete removes it and Escape returns to the grid (or leaves erase mode).
  box.addEventListener('keydown', e => {
    if (e.key === 'Escape' && erase) { e.preventDefault(); e.stopPropagation(); setErase(false); }
  }, true);
  grid.addEventListener('keydown', e => {
    if (locked() || lane === null) return;
    const el = e.target.closest('.roll-note');
    const step = Math.max(1, snap());
    if (!el) {
      const move = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowRight: [step, 0], ArrowLeft: [-step, 0] }[e.key];
      if (move) {
        e.preventDefault();
        cursor = { tick: clampTick(cursor.tick + move[0]), midi: clampMidi(cursor.midi + move[1]) };
        follow(cursor.midi); refresh();
        status('Cursor ' + pitchName(cursor.midi) + ', ' + place(cursor.tick) + '.');
      } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(cursor.tick, cursor.midi); }
      return;
    }
    const n = visible(el.dataset.note);
    if (!n) return;
    selected = n.id;
    let patch = null, verb = 'move';
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { patch = { length: clampLen(n.length + (e.key === 'ArrowRight' ? step : -step)) }; verb = 'resize'; }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') patch = { midi: clampMidi(n.midi + (e.key === 'ArrowUp' ? 1 : -1)) };
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') patch = { tick: clampTick(n.tick + (e.key === 'ArrowRight' ? step : -step)) };
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(n.id); return; }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cursor = { tick: n.tick, midi: n.midi }; selected = null; refresh(); grid.focus(); return; }
    if (!patch) return;
    e.preventDefault();
    if (Object.entries(patch).every(([k, v]) => n[k] === v)) return;
    // n was validated above; the window then follows the new pitch so the
    // edited note stays shown and selected across the last visible row.
    if (patch.midi !== undefined) follow(patch.midi);
    edit(n.id, patch, verb, describe({ ...n, ...patch }, chordTones(selectedBar)) + '.', true);
    focusSelected();
  });
  grid.addEventListener('focusin', e => {
    const el = e.target.closest('.roll-note');
    if (el && selected !== el.dataset.note && visible(el.dataset.note)) { selected = el.dataset.note; refresh(); focusSelected(); }
  });

  $('rollAdd').onclick = () => add(cursor.tick, cursor.midi);
  $('rollDelete').onclick = () => { if (selected) remove(selected); };
  $('rollErase').onclick = () => setErase(!erase);
  $('rollSnap').onchange = refresh;
  $('rollLength').onchange = () => {
    const n=visible(selected), length=Number($('rollLength').value);
    if(!length)return;
    if(n)edit(n.id,{length},'resize','Length '+lengthText(length)+'.');
    else $('rollLength').dataset.next=String(length);
  };
  $('rollUp').onclick = () => shiftWindow(12);
  $('rollDown').onclick = () => shiftWindow(-12);
  $('rollVelocity').oninput = () => { $('rollVelocityOut').textContent = $('rollVelocity').value; };
  // With a note selected (and visible), Velocity edits it; otherwise it sets the next note's velocity.
  $('rollVelocity').onchange = () => {
    const v = Number($('rollVelocity').value), n = visible(selected);
    if (!n) {
      selected = null;
      $('rollVelocity').dataset.next = String(v);
      status('New notes will have velocity ' + v + '.');
      refresh();
      return;
    }
    if (n.velocity !== v) edit(n.id, { velocity: v }, 'velocity of', 'Velocity ' + v + '.');
  };
  // Esc inside the roll belongs to the roll (leave erase mode, or a note back to
  // the grid) rather than closing the workstation.
  const ownsEscape = e => box.contains(e.target) && (erase || !!e.target.closest?.('.roll-note'));
  // A replaced song is a new context: note IDs restart, so a kept selection
  // could name a different note in the new song.
  function reset() { selected = null; context = ''; cancelGesture(); if (erase) setErase(false); }
  return { sync, playhead: moveHead, ownsEscape, reset };
})();
