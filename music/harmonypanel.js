// What Muse Harmony is playing, drawn: one row per band, gamma at the top and delta at the bottom (the program's
// own order), each with the note its voice holds in Natural Pitch Notation, how high the band sits against its
// calibration, and which way the voice last moved. The key and the drone are named above the rows.

import { BAND_NAMES, BAND_COLORS, ROOTS, noteName } from "./harmony.js?v=1";

export function createHarmonyPanel({ root, title = "Muse Harmony" } = {}) {
  const state = { shown: false, notes: [] };
  if (!root) return { show() {}, hide() {}, state };
  root.classList.add("harmony-panel");
  root.replaceChildren();
  const head = document.createElement("figcaption");
  const name = document.createElement("b");
  name.textContent = title;
  const key = document.createElement("span");
  key.className = "harmony-key";
  head.append(name, " ", key);
  const rows = document.createElement("div");
  rows.className = "harmony-rows";
  const cells = [];
  for (let i = 4; i >= 0; i -= 1) {
    const row = document.createElement("div");
    row.className = "harmony-row";
    row.style.setProperty("--band", BAND_COLORS[i]);
    const label = document.createElement("span");
    label.className = "harmony-band";
    label.textContent = BAND_NAMES[i];
    const note = document.createElement("span");
    note.className = "harmony-note";
    const meter = document.createElement("span");
    meter.className = "harmony-meter";
    const fill = document.createElement("i");
    meter.append(fill);
    const way = document.createElement("span");
    way.className = "harmony-way";
    row.append(label, note, meter, way);
    rows.append(row);
    cells[i] = { row, note, fill, way };
  }
  const foot = document.createElement("p");
  foot.className = "harmony-foot";
  root.append(head, rows, foot);

  /** st = the mapper's state (harmony.js); `line` says where the piece is. */
  function show(st, line = "") {
    if (!st) return;
    root.hidden = false;
    state.shown = true;
    key.textContent = `${ROOTS[st.key.root]} ${st.key.name} · drone ${noteName(st.drone)}`;
    for (let i = 0; i < 5; i += 1) {
      const c = cells[i];
      const on = st.active[i] && !(st.on && st.on[i] === false);
      c.row.classList.toggle("quiet", !on);
      c.note.textContent = on ? noteName(st.targets[i]) : "·";
      c.fill.style.width = `${Math.round(Math.min(1, Math.max(0, st.levels[i])) * 100)}%`;
      c.way.textContent = st.directions[i] > 0 ? "↑" : st.directions[i] < 0 ? "↓" : "";
    }
    state.notes = st.targets.map((n) => noteName(n));
    foot.textContent = line || st.status || "";
  }

  function hide() {
    root.hidden = true;
    state.shown = false;
  }

  return { show, hide, state };
}
