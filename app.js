(() => {
  "use strict";
  const CH = ["TP9", "AF7", "AF8", "TP10"];
  const BANDS = ["delta", "theta", "alpha", "beta", "gamma"];
  // the app's palettes: EEG channels blue/red/green/orange, bands
  // red/orange/green/blue/purple, axes X red / Y green / Z blue
  const EEG_COLORS = ["#2196f3", "#f44336", "#4caf50", "#ff9800"];
  const BAND_COLORS = ["#f44336", "#ff9800", "#4caf50", "#2196f3", "#9c27b0"];
  const XYZ_COLORS = ["#f44336", "#4caf50", "#2196f3"];
  const cssVar = n => getComputedStyle(document.body).getPropertyValue(n).trim();
  function prepCanvas(cv, cssHeight) {
    const dpr = devicePixelRatio || 1;
    const W = cv.clientWidth || 300;
    cv.width = Math.round(W * dpr); cv.height = Math.round(cssHeight * dpr);
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, cssHeight);
    return { ctx, W, H: cssHeight };
  }
  // grid + axis labels the way the app's charts draw them
  function axes(ctx, W, H, { left, bottom, yMin, yMax, yUnit, seconds, yTicks = 4, xTicks = 5 }) {
    const grid = "rgba(128,128,128,0.2)", muted = cssVar("--muted") || "#888";
    ctx.font = "9px system-ui, sans-serif"; ctx.fillStyle = muted; ctx.strokeStyle = grid; ctx.lineWidth = 1;
    const pw = W - left - 4, ph = H - bottom - 4;
    for (let i = 0; i <= yTicks; i++) {
      const y = 4 + ph - ph * i / yTicks;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(W - 4, y); ctx.stroke();
      const v = yMin + (yMax - yMin) * i / yTicks;
      ctx.textAlign = "right"; ctx.fillText(Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2), left - 3, y + 3);
    }
    for (let i = 0; i <= xTicks; i++) {
      const x = left + pw * i / xTicks;
      ctx.beginPath(); ctx.moveTo(x, 4); ctx.lineTo(x, 4 + ph); ctx.stroke();
      ctx.textAlign = "center"; ctx.fillText(`${(-seconds + seconds * i / xTicks).toFixed(0)}`, x, H - 1);
    }
    ctx.textAlign = "left"; ctx.fillText(yUnit, 2, 10);
    ctx.textAlign = "right"; ctx.fillText("s", W - 4, H - 1);
    return { x0: left, y0: 4, pw, ph };
  }
  const $ = id => document.getElementById(id);

  // ---------------- live: the Cyborg Collective relay ----------------
  const people = new Map();
  const grid = $("grid"), empty = $("empty"), linkEl = $("link");
  function tierLabel(t) {
    return { presence: "presence only", quality: "contact quality", bands: "band powers",
             arousal: "estimate + heart", raw: "raw EEG" }[t] || t;
  }
  function card(p) {
    const el = document.createElement("section");
    el.className = "card";
    el.innerHTML = `
      <h3 style="margin:0 0 4px;font-size:16px"><span class="name"></span><span class="badge tier"></span><span class="badge dev"></span></h3>
      <div class="said"><span class="pseud" hidden></span><span class="chip activity" hidden></span></div>
      <div class="mood" hidden><canvas class="moodgrid" width="54" height="54"></canvas><div class="moodside"><span class="moodchip"></span><span class="moodtext"></span></div></div>
      <div class="moodlog" hidden></div>
      <div class="facts"><span class="fact model"></span><span class="fact batt"></span><span class="fact since"></span><span class="fact auxq"></span></div>
      <svg class="horseshoe" viewBox="0 0 156 86" role="img" aria-label="contact quality per electrode">
        <path d="M 12 70 A 48 58 0 0 1 108 70" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-width="2"/>
        ${[["TP9", 12, 66], ["AF7", 38, 18], ["AF8", 82, 18], ["TP10", 108, 66]].map(([c, x, y]) =>
          `<g class="el" data-ch="${c}"><title>${c}: no data</title><circle cx="${x}" cy="${y}" r="8" fill="#9ca3af"/><text x="${x}" y="${y + 20}" text-anchor="middle">${c}</text></g>`).join("")}
        <g class="el aux" data-ch="AUX" hidden><title>aux electrode (derived)</title><circle cx="140" cy="42" r="8" fill="#9ca3af"/><text x="140" y="62" text-anchor="middle">AUX</text></g>
      </svg>
      <div class="est"><b>—</b><small></small></div>
      <div class="reason"></div>
      <div class="hr"></div>
      <div class="checkin" hidden></div>
      <div class="chart-title raw-title" hidden>EEG · last 10 s · band-passed 0.7–35 Hz · one lane per channel
        <span class="legend">${CH.map((c, i) => `<i style="background:${EEG_COLORS[i]}"></i>${c}`).join("")}</span></div>
      <canvas class="raw" height="150" hidden></canvas>
      <div class="chart-title bands-title" hidden>Band powers · relative · mean of channels in contact</div>
      <canvas class="bands" height="96" hidden></canvas>
      <table class="bandtable" hidden><thead><tr><th>rel. power</th>${CH.map(c => `<th>${c}</th>`).join("")}</tr></thead>
        <tbody>${BANDS.map(b => `<tr data-band="${b}"><td>${b}</td>${CH.map(() => "<td>—</td>").join("")}</tr>`).join("")}</tbody></table>
      <div class="chart-title imu-title" hidden>Motion</div>
      <div class="imu" hidden></div>
      <div class="chart-title optics-title" hidden>Optics · last 20 s
        <span class="legend"><i style="background:#ef5350"></i>730 nm<i style="background:#42a5f5"></i>850 nm</span></div>
      <canvas class="optics-chart" height="90" hidden></canvas>
      <div class="optics" hidden></div>
      <div class="chart-title wear-title" hidden>Wearables · switched on by the person, each named by its source</div>
      <div class="wearables" hidden></div>`;
    el.querySelector(".name").textContent = p.pseudonym;
    el.querySelector(".tier").textContent = tierLabel(p.tier);
    el.querySelector(".dev").textContent = p.device || "";
    return el;
  }
  function ensure(msg) {
    if (msg.kind === "camera") return ensureCamera(msg);
    if (msg.kind === "scanner") return ensureScanner(msg);
    let p = people.get(msg.pseudonym);
    if (!p) {
      p = { pseudonym: msg.pseudonym, tier: msg.tier, device: msg.device, raw: CH.map(() => []) };
      p.el = card(p); grid.appendChild(p.el); people.set(msg.pseudonym, p); empty.hidden = true;
      if (msg.name || msg.activity || msg.mood) setProfile(p, msg);
    }
    return p;
  }
  // what the person typed: name (else the pseudonym), what they are doing,
  // and their own mood rating. Labelled self-rated; never from the signal.
  function setProfile(p, m) {
    const name = p.el.querySelector(".name"), pseud = p.el.querySelector(".pseud");
    const act = p.el.querySelector(".chip.activity"), mood = p.el.querySelector(".mood");
    if (m.name) { name.textContent = m.name; pseud.textContent = p.pseudonym; pseud.hidden = false; }
    else { name.textContent = p.pseudonym; pseud.hidden = true; }
    if (m.activity) { act.textContent = m.activity; act.hidden = false; } else act.hidden = true;
    if (m.mood && m.mood.arousal) {
      mood.hidden = false;
      const col = moodColor(m.mood.arousal, m.mood.valence);
      drawMood(mood.querySelector("canvas"), m.mood.arousal, m.mood.valence, col);
      const chip = mood.querySelector(".moodchip");
      chip.textContent = m.mood.phrase || moodPhrase(m.mood.arousal, m.mood.valence);
      chip.style.background = col; chip.style.color = moodInk(m.mood.arousal);
      mood.querySelector(".moodtext").textContent =
        `self-rated · ${m.mood.valence}/9 pleasant · ${m.mood.arousal}/9 awake${m.mood.word ? ` · “${m.mood.word}”` : ""}`;
    } else mood.hidden = true;
    if (Array.isArray(m.mood_history)) setMoodLog(p, m.mood_history);
  }
  // words and colour for a grid position: valence (how pleasant) sets the hue
  // red → green, arousal (how awake) sets the brightness dim → bright
  const valenceWord = v => v <= 2 ? "rough" : v <= 4 ? "low" : v === 5 ? "okay" : v <= 7 ? "good" : "great";
  const arousalWord = a => a <= 2 ? "sleepy" : a <= 4 ? "foggy" : a === 5 ? "steady" : a <= 7 ? "alert" : "wired";
  const moodPhrase = (a, v) => `feeling ${valenceWord(v)} and ${arousalWord(a)}`;
  const moodColor = (a, v) => `hsl(${Math.round((v - 1) / 8 * 130)} 65% ${Math.round(30 + (a - 1) / 8 * 25)}%)`;
  const moodInk = a => (a >= 6 ? "#111" : "#fff");
  function drawMood(cv, arousal, valence, col) {
    const s = cv.width, ctx = cv.getContext("2d"), cell = s / 9;
    ctx.clearRect(0, 0, s, s);
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue("--line") || "#ccc";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 9; i++) {
      ctx.beginPath(); ctx.moveTo(i * cell + 0.5, 0); ctx.lineTo(i * cell + 0.5, s); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * cell + 0.5); ctx.lineTo(s, i * cell + 0.5); ctx.stroke();
    }
    ctx.fillStyle = col || "#4f46e5";
    ctx.fillRect((valence - 1) * cell + 1, (9 - arousal) * cell + 1, cell - 1, cell - 1);
  }
  // every mood the person stated during this share, as coloured chips with the time
  function setMoodLog(p, history) {
    const el = p.el.querySelector(".moodlog");
    if (!history || history.length < 2) { el.hidden = true; return; }
    el.hidden = false; el.innerHTML = "";
    const lab = document.createElement("span"); lab.className = "moodlog-label"; lab.textContent = "mood log:"; el.appendChild(lab);
    for (const h of history.slice(-12)) {
      const c = document.createElement("span");
      c.className = "moodlog-chip";
      c.style.background = moodColor(h.arousal, h.valence); c.style.color = moodInk(h.arousal);
      const t = h.ts ? new Date(h.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      c.textContent = `${t} ${h.phrase || moodPhrase(h.arousal, h.valence)}${h.word ? ` “${h.word}”` : ""}`;
      el.appendChild(c);
    }
  }
  function fmtCheckin(c) {
    const r = c.self_rating, parts = [];
    if (c.date) parts.push(c.date);
    if (r && r.arousal) parts.push(`self-rated ${r.arousal}/9 · ${r.valence}/9${r.word ? ` “${r.word}”` : ""}`);
    if (c.estimate_median != null) parts.push(`resting estimate ${Math.round(c.estimate_median * 100)}%`);
    else parts.push("resting estimate: no claim");
    if (c.usable_fraction != null) parts.push(`${Math.round(c.usable_fraction * 100)}% usable`);
    if (c.sleep_hours != null) parts.push(`sleep ${c.sleep_hours} h`);
    if (c.caffeine) parts.push(c.caffeine);
    if (c.hr_bpm_mean != null) parts.push(`♥ ${Math.round(c.hr_bpm_mean)}`);
    return parts.join(" · ");
  }
  function setCheckin(p, c) {
    const el = p.el.querySelector(".checkin");
    el.hidden = false;
    el.textContent = `today's check-in: ${fmtCheckin(c)}${c.publish ? " · published" : ""}`;
  }
  function remove(pseudonym) {
    const p = people.get(pseudonym);
    if (!p) return;
    if (p.players) for (const id of [...p.players.keys()]) stopPlayer(p, id);
    if (p.splat) p.splat.destroy();
    if (gateways.delete(pseudonym)) scheduleBags();
    clearTimeout(p.retryTimer);
    p.el.remove(); people.delete(pseudonym);
    showEmpty(); showCameraCount();
  }
  // the horseshoe: the app's contact indicator, same colours (good / ok / poor)
  const hsiColor = v => (v === 1 ? "#16a34a" : v === 2 ? "#d97706" : v == null ? "#9ca3af" : "#dc2626");
  const hsiWord = v => (v === 1 ? "good" : v === 2 ? "ok" : v == null ? "no data" : "poor");
  function setQuality(p, q) {
    p.hsi = q.hsi || null;
    for (const c of CH) {
      const g = p.el.querySelector(`.horseshoe .el[data-ch="${c}"]`);
      const v = q.hsi ? q.hsi[c] : undefined;
      g.querySelector("circle").setAttribute("fill", hsiColor(v));
      g.querySelector("title").textContent = `${c}: ${hsiWord(v)}`;
    }
  }
  function setAux(p, aux) {
    const g = p.el.querySelector(".horseshoe .el.aux");
    const a = (aux || [])[0];
    // SVG elements have no `hidden` property; toggle the attribute itself
    if (!a) { g.setAttribute("hidden", ""); return; }
    g.removeAttribute("hidden");
    g.querySelector("circle").setAttribute("fill", hsiColor(a.hsi));
    g.querySelector("text").textContent = a.channel === "AUX_L" ? "AUX L" : "AUX R";
    g.querySelector("title").textContent = `${a.channel}: ${hsiWord(a.hsi)} (derived from the signal, ${Math.round(a.std_uv)} µV)`;
  }
  function setArousal(p, a) {
    const est = p.el.querySelector(".est"), reason = p.el.querySelector(".reason");
    if (a.index === null || a.index === undefined || a.label === "no_claim") {
      est.className = "est noclaim"; est.querySelector("b").textContent = "no claim";
      est.querySelector("small").textContent = `contact ${Math.round((a.quality?.score ?? 0) * 100)}%`;
      reason.textContent = a.reason || "signal unusable";
    } else {
      est.className = "est"; est.querySelector("b").textContent = Math.round(a.index * 100) + "%";
      est.querySelector("small").textContent =
        `activation estimate · ${a.label} · confidence ${Math.round(a.confidence * 100)}% · contact ${Math.round((a.quality?.score ?? 0) * 100)}%`;
      reason.textContent = "";
    }
  }
  function setHr(p, h) {
    p.el.querySelector(".hr").textContent = h.ok
      ? `♥ ${Math.round(h.bpm)} bpm · RMSSD ${Math.round(h.rmssd_ms)} ms · SDNN ${Math.round(h.sdnn_ms)} ms · ${h.beats} beats/10 s · from ${h.source}`
      : `♥ detecting beats (${h.beats} found in 10 s, need 6) · from ${h.source}`;
  }
  function fmtSince(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
  }
  // facts about the kit: model, battery, how long the window has been open,
  // and the aux electrode's signal-derived quality when one is plugged in
  function setDevice(p, d) {
    p.device = d;
    const el = p.el;
    el.querySelector(".fact.model").textContent = d.model ? d.model : "";
    el.querySelector(".fact.batt").textContent = d.battery == null ? "" : `battery ${d.battery}%`;
    el.querySelector(".fact.since").textContent = d.since ? `sharing for ${fmtSince(d.since)}` : "";
    const aux = (d.aux || []).map(a => `${a.channel === "AUX_L" ? "AUX L" : "AUX R"} ${a.hsi === 1 ? "good" : a.hsi === 2 ? "ok" : "poor"} (derived, ${Math.round(a.std_uv)} µV)`);
    el.querySelector(".fact.auxq").textContent = aux.join(" · ");
    setAux(p, d.aux);
  }
  setInterval(() => { for (const p of people.values()) if (p.device?.since) p.el.querySelector(".fact.since").textContent = `sharing for ${fmtSince(p.device.since)}`; }, 15000);
  // other wearables the person switched on: a heart-rate strap (live), an
  // Oura ring (the day's summaries), Ray-Ban Meta glasses (captures)
  function setWearable(p, m) {
    p.wear = p.wear || {};
    p.wear[m.source] = m;
    const el = p.el.querySelector(".wearables"); el.hidden = false;
    p.el.querySelector(".wear-title").hidden = false;
    el.innerHTML = "";
    const row = (label, text, img) => {
      const d = document.createElement("div"); d.className = "wear-row";
      const b = document.createElement("b"); b.textContent = label + " ";
      d.appendChild(b); d.appendChild(document.createTextNode(text));
      if (img) { const i = document.createElement("img"); i.src = img; i.alt = "latest capture"; d.appendChild(i); }
      el.appendChild(d);
    };
    const hm = s => (s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
    for (const [src, w] of Object.entries(p.wear)) {
      if (src === "garmin") {
        // a Garmin watch broadcasting its heart rate over Bluetooth (the watch's "Broadcast Heart Rate")
        row("♥ Garmin", w.contact === false
          ? `${w.device || "watch"}: no contact`
          : `${w.device || "watch"}: ${w.bpm != null ? w.bpm + " bpm" : "—"}${w.rmssd_ms != null ? ` · RMSSD ${Math.round(w.rmssd_ms)} ms (60-s RR)` : ""}${w.battery != null ? ` · battery ${w.battery} %` : ""} · from the watch's heart-rate broadcast`);
      } else if (src === "hr_strap") {
        row("♥ strap", w.contact === false
          ? `${w.device || ""}: no contact`
          : `${w.device || ""}: ${w.bpm != null ? w.bpm + " bpm" : "—"}${w.rmssd_ms != null ? ` · RMSSD ${Math.round(w.rmssd_ms)} ms · SDNN ${Math.round(w.sdnn_ms)} ms (60-s RR)` : ` · HRV after ${Math.max(0, 20 - (w.rr_count_60s || 0))} more beats`}${w.contact === true ? " · contact ok" : ""}`);
      } else if (src === "oura") {
        const parts = [];
        if (w.sleep_score != null) parts.push(`sleep ${w.sleep_score}`);
        if (w.readiness_score != null) parts.push(`readiness ${w.readiness_score}`);
        if (w.activity_score != null) parts.push(`activity ${w.activity_score}`);
        if (w.resting_hr != null) parts.push(`resting HR ${w.resting_hr}`);
        if (w.avg_hrv_ms != null) parts.push(`HRV ${Math.round(w.avg_hrv_ms)} ms`);
        if (w.total_sleep_min != null) parts.push(`slept ${(w.total_sleep_min / 60).toFixed(1)} h`);
        if (w.steps != null) parts.push(`${w.steps.toLocaleString()} steps`);
        if (w.stress) parts.push(`stress: ${w.stress}`);
        if (w.latest_hr_bpm != null) parts.push(`latest HR ${w.latest_hr_bpm} at ${hm(w.latest_hr_at)}`);
        row(`Oura ${w.day || ""}`, parts.join(" · ") || "no data for the day yet");
      } else if (src === "rayban") {
        row("Ray-Ban Meta", `${w.photos ?? 0} photos · ${w.videos ?? 0} videos${w.last_captured_at ? ` · last ${hm(w.last_captured_at)}` : ""}`,
          w.thumbnail_png ? `data:image/png;base64,${w.thumbnail_png}` : null);
      } else {
        row(src, JSON.stringify(w).slice(0, 160));
      }
    }
  }
  // motion as the app shows it: a tile per axis, X red / Y green / Z blue
  function setImu(p, m) {
    const el = p.el.querySelector(".imu"); el.hidden = false;
    p.el.querySelector(".imu-title").hidden = false;
    if (!el.firstChild) {
      el.innerHTML = ["gyro", "accel"].map(k => `<div class="imu-row"><span class="imu-label">${k === "gyro" ? "gyroscope °/s" : "accelerometer g"}</span>${["X", "Y", "Z"].map((ax, i) =>
        `<span class="tile-v" data-k="${k}${i}" style="border-color:${XYZ_COLORS[i]};color:${XYZ_COLORS[i]}"><b>${ax}</b> <span>—</span></span>`).join("")}</div>`).join("");
    }
    const f = v => (v == null ? "—" : ((v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2)));
    (m.gyro || []).forEach((v, i) => { el.querySelector(`[data-k="gyro${i}"] span`).textContent = f(v); });
    (m.accel || []).forEach((v, i) => { el.querySelector(`[data-k="accel${i}"] span`).textContent = f(v); });
  }
  // optics as the app's fNIRS chart: 730 nm red and 850 nm blue over 20 s
  // (mean of the sites that report), plus the per-site 850/730 ratios
  function setOptics(p, o) {
    const el = p.el.querySelector(".optics"); el.hidden = false;
    p.el.querySelector(".optics-title").hidden = false;
    const parts = [];
    const r730 = [], r850 = [];
    if (o.sites) {
      const names = { left_outer: "L out", left_inner: "L in", right_inner: "R in", right_outer: "R out" };
      for (const [k, v] of Object.entries(o.sites)) {
        if (!v) continue;
        if (v.ratio != null) parts.push(`${names[k] || k} 850/730 ${v.ratio.toFixed(3)}`);
        if (Number.isFinite(v.r730)) r730.push(v.r730);
        if (Number.isFinite(v.r850)) r850.push(v.r850);
      }
    }
    if (o.ppg) {
      const pp = Object.entries(o.ppg).filter(([, v]) => v != null).map(([k, v]) => `${k} ${Math.round(v)}`);
      if (pp.length) parts.push(`PPG ${pp.join(" · ")}`);
    }
    el.textContent = parts.length ? parts.join(" · ") : "no optical data on this model";
    if (!r730.length && !r850.length) return;
    p.opt = p.opt || [];
    const t = o.ts || Date.now();
    p.opt.push({ t, a: r730.length ? r730.reduce((x, y) => x + y, 0) / r730.length : null,
                 b: r850.length ? r850.reduce((x, y) => x + y, 0) / r850.length : null });
    p.opt = p.opt.filter(s => t - s.t <= 20000);
    const cv = p.el.querySelector("canvas.optics-chart"); cv.hidden = false;
    const { ctx, W, H } = prepCanvas(cv, 90);
    const vals = p.opt.flatMap(s => [s.a, s.b]).filter(Number.isFinite);
    if (vals.length < 2) return;
    let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < 1) { hi = lo + 1; }
    const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
    const ax = axes(ctx, W, H, { left: 44, bottom: 12, yMin: lo, yMax: hi, yUnit: "µA", seconds: 20, yTicks: 3, xTicks: 4 });
    for (const [key, col] of [["a", "#ef5350"], ["b", "#42a5f5"]]) {
      ctx.beginPath(); ctx.strokeStyle = col; ctx.lineWidth = 1.5; let started = false;
      for (const s of p.opt) {
        if (!Number.isFinite(s[key])) continue;
        const x = ax.x0 + ax.pw * (1 - (t - s.t) / 20000), y = ax.y0 + ax.ph * (1 - (s[key] - lo) / (hi - lo));
        started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true;
      }
      ctx.stroke();
    }
  }
  // band powers as the app's bar chart: one bar per band in the app's
  // colours, mean over the channels in contact, with the per-channel table
  function drawBands(p, b) {
    const cv = p.el.querySelector("canvas.bands"); cv.hidden = false;
    p.el.querySelector(".bands-title").hidden = false;
    const { ctx, W, H } = prepCanvas(cv, 96);
    const table = p.el.querySelector("table.bandtable"); table.hidden = false;
    const left = 30, bottom = 14, pw = W - left - 4, ph = H - bottom - 6;
    const yMax = 0.6;
    ctx.font = "9px system-ui, sans-serif"; ctx.strokeStyle = "rgba(128,128,128,0.2)"; ctx.fillStyle = cssVar("--muted") || "#888";
    for (let i = 0; i <= 3; i++) {
      const y = 6 + ph - ph * i / 3;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(W - 4, y); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(`${Math.round(yMax * 100 * i / 3)}%`, left - 3, y + 3);
    }
    const gw = pw / BANDS.length;
    BANDS.forEach((name, i) => {
      const vals = b.rel[name] || [];
      const nums = vals.filter(Number.isFinite); // null = channel without contact
      const mean = nums.length ? nums.reduce((x, y) => x + y, 0) / nums.length : 0;
      const row = table.querySelector(`tr[data-band="${name}"]`);
      if (row) {
        const abs = (b.abs && b.abs[name]) || [];
        CH.forEach((_, k) => {
          const td = row.children[k + 1];
          td.textContent = Number.isFinite(vals[k]) ? `${Math.round(vals[k] * 100)}%` : "—";
          td.title = Number.isFinite(abs[k]) ? `absolute ${abs[k].toFixed(3)} (log10 µV²)` : "no contact";
        });
      }
      const h = Math.max(2, Math.min(1, mean / yMax) * ph);
      const x = left + i * gw + gw * 0.2;
      ctx.fillStyle = BAND_COLORS[i];
      ctx.beginPath(); ctx.roundRect(x, 6 + ph - h, gw * 0.6, h, 3); ctx.fill();
      ctx.fillStyle = cssVar("--ink") || "#333"; ctx.textAlign = "center";
      ctx.fillText(`${(mean * 100).toFixed(0)}%`, x + gw * 0.3, 6 + ph - h - 3);
      ctx.fillStyle = cssVar("--muted") || "#888";
      ctx.fillText(name, x + gw * 0.3, H - 2);
    });
  }
  // raw EEG drawn like a clinical strip: each channel in its own lane in its
  // colour, band-passed 0.7–35 Hz so drift and mains noise do not bury the
  // rhythms, one min/max column per pixel so nothing aliases, one µV scale
  // shared by the lanes, last 10 s. A channel off the scalp is dimmed.
  const FS = 256, EEG_SECONDS = 10;
  function biquad(type, fc, fs, q = Math.SQRT1_2) {
    const w = 2 * Math.PI * fc / fs, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * q);
    const a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
    let b0, b1, b2;
    if (type === "hp") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; }
    else { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
  }
  function runBiquad(f, x) {
    const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
    f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
    return y;
  }
  function drawRaw(p, e) {
    const cv = p.el.querySelector("canvas.raw"); cv.hidden = false;
    p.el.querySelector(".raw-title").hidden = false;
    const maxLen = FS * EEG_SECONDS;
    p.filt = p.filt || CH.map(() => ({ hp: biquad("hp", 0.7, FS), lp: biquad("lp", 35, FS), primed: false }));
    e.x.forEach((arr, i) => {
      const f = p.filt[i];
      for (const v of arr) {
        if (!Number.isFinite(v)) { p.raw[i].push(NaN); continue; }
        if (!f.primed) { f.hp.x1 = f.hp.x2 = v; f.primed = true; } // start the high-pass at the signal's level
        p.raw[i].push(runBiquad(f.lp, runBiquad(f.hp, v)));
      }
      if (p.raw[i].length > maxLen) p.raw[i].splice(0, p.raw[i].length - maxLen);
    });

    const { ctx, W, H } = prepCanvas(cv, 200);
    const left = 44, right = 8, bottom = 12, pw = W - left - right, laneH = (H - bottom) / CH.length;
    const inContact = CH.map(c => !p.hsi || p.hsi[c] == null || p.hsi[c] <= 2);
    // one scale for every lane: the 95th percentile of |x| over the last 5 s
    // of the channels in contact, so a blink does not rescale the strip
    const spreads = p.raw.map((arr, i) => {
      if (!inContact[i]) return null;
      const v = arr.slice(-FS * 5).filter(Number.isFinite).map(Math.abs).sort((a, b) => a - b);
      return v.length < 50 ? null : v[Math.floor(v.length * 0.95)];
    }).filter(x => x != null);
    const A = Math.max(20, spreads.length ? Math.max(...spreads) * 1.25 : 50); // half-range per lane, µV

    const grid = "rgba(128,128,128,0.2)", muted = cssVar("--muted") || "#888";
    ctx.font = "9px system-ui, sans-serif"; ctx.strokeStyle = grid; ctx.lineWidth = 1;
    for (let s = 0; s <= EEG_SECONDS; s += 2) {
      const x = left + pw * s / EEG_SECONDS;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H - bottom); ctx.stroke();
      ctx.fillStyle = muted; ctx.textAlign = "center"; ctx.fillText(`${s - EEG_SECONDS}`, x, H - 2);
    }
    ctx.textAlign = "right"; ctx.fillText("s", W - 1, H - 2);
    CH.forEach((c, i) => {
      const top = i * laneH, mid = top + laneH / 2;
      ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(left, top + laneH); ctx.lineTo(W - right, top + laneH); ctx.stroke();
      ctx.fillStyle = EEG_COLORS[i]; ctx.textAlign = "right"; ctx.font = "bold 10px system-ui, sans-serif";
      ctx.fillText(c, left - 6, mid + 3);
      ctx.font = "9px system-ui, sans-serif"; ctx.fillStyle = muted;
      ctx.fillText(`±${A.toFixed(0)}`, left - 6, mid + 13);
      if (i === 0) { ctx.textAlign = "left"; ctx.fillText("µV, 0.7–35 Hz", left + 3, 9); }
      if (!inContact[i]) { ctx.textAlign = "left"; ctx.fillStyle = muted; ctx.fillText("no contact", left + 3, mid - laneH / 2 + 9 + (i === 0 ? 10 : 0)); }
    });

    const cols = Math.max(1, Math.floor(pw));
    p.raw.forEach((arr, i) => {
      const n = arr.length; if (n < 2) return;
      const top = i * laneH, mid = top + laneH / 2, amp = laneH / 2 - 3, offset = maxLen - n;
      ctx.beginPath(); ctx.strokeStyle = EEG_COLORS[i]; ctx.lineWidth = 1; ctx.globalAlpha = inContact[i] ? 0.95 : 0.25;
      let prevMax = null;
      for (let px = 0; px < cols; px++) {
        const s0 = Math.floor(px * maxLen / cols) - offset, s1 = Math.max(s0 + 1, Math.floor((px + 1) * maxLen / cols) - offset);
        let lo = Infinity, hi = -Infinity;
        for (let k = Math.max(0, s0); k < Math.min(n, s1); k++) { const v = arr[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
        if (!Number.isFinite(lo)) { prevMax = null; continue; }
        const x = left + px + 0.5;
        const yHi = mid - Math.max(-1, Math.min(1, hi / A)) * amp, yLo = mid - Math.max(-1, Math.min(1, lo / A)) * amp;
        if (prevMax === null) ctx.moveTo(x, yHi); else ctx.lineTo(x, yHi);
        ctx.lineTo(x, yLo);
        prevMax = yLo;
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    });
  }
  // ---------------- cameras: a card from the computer the cameras hang off ----------------
  // The gateway says where its video is served from (an https address) and
  // which cameras are on; this browser opens the stream there directly, so
  // the picture never passes through the relay and nothing of it is kept.
  const QUALITY_ORDER = ["sd", "hd"];
  const gateways = new Map(); // pseudonym -> base address, for the bag listing under The record
  const fmtBytes = b => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.round(b / 1e3)} kB`);
  function cameraCard(p) {
    const el = document.createElement("section");
    el.className = "card camera";
    el.innerHTML = `
      <h3 style="margin:0 0 4px;font-size:16px"><span class="name"></span><span class="badge tier">cameras</span><span class="badge dev"></span></h3>
      <div class="facts"><span class="fact where"></span><span class="fact since"></span></div>
      <div class="cams"></div>
      <p class="status camnote">Live picture from the computer these cameras hang off, fetched by this browser from that computer's own gateway; the relay carries only this card and the Collective keeps none of the picture. Its recordings (ROS 2 bags) are listed under The record while the gateway is on.</p>`;
    el.querySelector(".name").textContent = "Cameras";
    el.querySelector(".dev").textContent = p.device || "";
    return el;
  }
  function ensureCamera(msg) {
    let p = people.get(msg.pseudonym);
    if (!p) {
      p = { pseudonym: msg.pseudonym, kind: "camera", tier: "camera", device: msg.device, name: msg.name,
            since: msg.since, players: new Map(), cams: new Map(), seen: new Set(), quiet: new Set(), answers: null };
      p.el = cameraCard(p); p.el.classList.add("waiting");               // not on the page until a picture arrives
      grid.appendChild(p.el); people.set(msg.pseudonym, p); showEmpty();
    }
    return p;
  }
  // A card says a camera is on because its computer told the relay so; the relay passes that on and never sees the
  // picture. Whether a picture reaches THIS browser is another matter: the address a gateway gave can stop existing
  // (a quick tunnel's does when it restarts) while the gateway goes on announcing it, and a camera can be on with
  // nothing coming from it. A camera that is not being used should not put a black box on the page. So a camera's
  // card is on the page only while a picture is arriving from one of its cameras: the address is asked first, the
  // player asks for the picture while the card is still out of sight, and the card comes into sight with the first
  // picture. No answer, or no picture within SILENT_MS, and there is no card; the address is asked again every
  // RETRY_MS. Only cameras whose picture arrives here are counted as live.
  const SILENT_MS = 10000, RETRY_MS = 60000;
  let relayCameras = 0;
  function showEmpty() {                                                    // "nobody is sharing": when no card is in sight
    empty.hidden = [...people.values()].some(q => !q.el.classList.contains("waiting"));
  }
  function showCameraCount() {
    let unseen = 0;                                                         // on, the relay says, with no picture arriving here
    for (const p of people.values()) if (p.kind === "camera") for (const [id, c] of p.cams) if (c.online && !p.seen.has(id)) unseen += 1;
    if ($("cams")) $("cams").textContent = Math.max(0, relayCameras - unseen);
  }
  function showCard(p) {                                                    // in sight with a picture, or with a headset's splats
    p.el.classList.toggle("waiting", !(p.seen.size || p.splat));
    for (const blk of p.el.querySelectorAll(".cam")) blk.classList.toggle("waiting", !p.seen.has(blk.dataset.id));
    if (p.cams.size) p.el.querySelector(".camnote").hidden = !p.seen.size;
    p.el.dataset.picture = p.seen.size ? "arriving" : (p.answers === null || p.players.size ? "asking" : "none");
    showEmpty(); showCameraCount();
  }
  function retryLater(p) {
    if (!p.retryTimer) p.retryTimer = setTimeout(() => { p.retryTimer = 0; askGateway(p); }, RETRY_MS);
  }
  function noPicture(p, id) {
    stopPlayer(p, id);
    p.seen.delete(id); p.quiet.add(id);
    showCard(p); retryLater(p);
  }
  // any answer at all from the address means the computer is there (the reply itself cannot be read across sites,
  // and need not be); a failure means the address is dead
  async function askGateway(p) {
    const base = p.base;
    let ok = true;
    try { await fetch(`${base}/`, { mode: "no-cors", cache: "no-store" }); } catch { ok = false; }
    if (people.get(p.pseudonym) !== p || p.base !== base) return;         // the card went, or moved, meanwhile
    p.answers = ok;
    for (const id of p.cams.keys()) {
      if (!ok) noPicture(p, id);
      else if (!p.players.has(id)) showCamera(p, id, p.el.querySelector(`.cam[data-id="${id}"] .cam-q`)?.value, true);
    }
    showCard(p);
    scheduleBags();
  }
  function watchPlayer(p, id, pl) {
    const tick = () => {
      if (p.players.get(id) !== pl) return;                                // replaced, or the card is gone
      const el = pl.el, v = el.video, shown = p.seen.has(id);
      // a picture is arriving when the player holds a frame of it and the stream has moved on since the last look
      // (a camera that stops leaves its last frame in the player: that is not a picture arriving)
      const at = v ? Math.max(v.currentTime || 0, v.buffered && v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0) : 0;
      const arriving = !!v && v.readyState >= 2 && at > pl.at;
      pl.at = at;
      // not asking, so silence means nothing: the tab hidden, the card scrolled out of view, or the visitor's own pause
      const resting = document.hidden || (el.wsState === WebSocket.CLOSED && el.pcState === WebSocket.CLOSED) || (shown && !!v && v.paused);
      if (resting || arriving) pl.heard = Date.now();
      if (arriving && !shown) {
        p.seen.add(id); p.quiet.delete(id);
        showCard(p);
        if (!pl.rest && "IntersectionObserver" in window) {               // in sight now: from here on it rests when scrolled away, as the player would by itself
          pl.rest = new IntersectionObserver(es => es.forEach(e => {
            if (!e.isIntersecting) el.disconnectedCallback(); else if (el.isConnected) el.connectedCallback();
          }), { threshold: 0.1 });
          pl.rest.observe(el);
        }
      }
      if (Date.now() - pl.heard < SILENT_MS) { setTimeout(tick, 1000); return; }
      noPicture(p, id);
    };
    setTimeout(tick, 1000);
  }
  function setCamera(p, m) {
    const moved = p.base !== m.base;
    p.base = m.base;
    if (moved) { p.answers = null; clearTimeout(p.retryTimer); p.retryTimer = 0; }
    if (m.owner) p.name = m.owner;
    p.el.querySelector(".name").textContent = "Cameras";
    p.el.querySelector(".badge.tier").textContent = "cameras";
    p.el.querySelector(".camnote").hidden = false;
    let host = m.base; try { host = new URL(m.base).host; } catch {}
    p.el.querySelector(".fact.where").textContent = `served from ${host}`;
    if (p.since) p.el.querySelector(".fact.since").textContent = `gateway on for ${fmtSince(p.since * 1000)}`;
    const wrap = p.el.querySelector(".cams");
    const seen = new Set();
    for (const c of m.cameras || []) {
      seen.add(c.id);
      let blk = wrap.querySelector(`.cam[data-id="${c.id}"]`);
      if (!blk) {
        blk = document.createElement("div"); blk.className = "cam"; blk.dataset.id = c.id;
        blk.innerHTML = `<div class="cam-head"><b class="cam-label"></b><span class="cam-facts"></span><select class="cam-q" title="picture size"></select></div>
          <div class="cam-view"></div><div class="cam-rec status"></div>`;
        wrap.appendChild(blk);
        blk.querySelector(".cam-q").onchange = () => showCamera(p, c.id, blk.querySelector(".cam-q").value, true);
      }
      blk.querySelector(".cam-label").textContent = c.label || c.id;
      const sel = blk.querySelector(".cam-q");
      const qualities = Object.keys(c.streams || {}).sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b));
      const want = sel.value && qualities.includes(sel.value) ? sel.value : qualities[0];
      sel.innerHTML = qualities.map(q => { const s = c.streams[q]; return `<option value="${q}">${s.height ? `${s.height}p` : q}</option>`; }).join("");
      sel.value = want || ""; sel.hidden = qualities.length < 2;
      const facts = [c.model, c.online ? "on" : "off", c.viewers != null ? `${c.viewers} watching` : "",
                     c.since ? `on for ${fmtSince(c.since)}` : ""].filter(Boolean);
      blk.querySelector(".cam-facts").textContent = facts.join(" · ");
      const r = c.recording;
      blk.querySelector(".cam-rec").textContent = r
        ? `recorded as ${r.format || "ROS 2 bag"}${r.topic ? ` · ${r.topic}` : ""}${r.fps ? ` · ${r.fps} fps` : ""}${r.bags != null ? ` · ${r.bags} bag${r.bags === 1 ? "" : "s"}` : ""}${r.bytes ? ` · ${fmtBytes(r.bytes)}` : ""} · kept on the camera's own computer`
        : "not recorded";
      p.cams.set(c.id, c);
      showCamera(p, c.id, want, false);
    }
    for (const blk of [...wrap.querySelectorAll(".cam")]) if (!seen.has(blk.dataset.id)) { stopPlayer(p, blk.dataset.id); p.seen.delete(blk.dataset.id); p.quiet.delete(blk.dataset.id); p.cams.delete(blk.dataset.id); blk.remove(); }
    gateways.set(p.pseudonym, m.base);
    if (moved) askGateway(p);
    showCard(p);
    scheduleBags();
  }
  function stopPlayer(p, id) {
    const pl = p.players.get(id);
    if (pl) { if (pl.rest) pl.rest.disconnect(); pl.el.remove(); p.players.delete(id); }
  }
  // (re)open a camera's stream only when its address changes: the card is
  // refreshed every few seconds and the picture must not restart with it
  function showCamera(p, id, quality, force) {
    const c = p.cams.get(id), blk = p.el.querySelector(`.cam[data-id="${id}"]`), view = blk.querySelector(".cam-view");
    const st = c.streams && c.streams[quality];
    if (!c.online || !st) {
      stopPlayer(p, id); p.seen.delete(id); p.quiet.delete(id);
      view.innerHTML = `<div class="cam-off">${c.online ? "no stream offered" : "camera off"}</div>`; return;
    }
    if (p.answers !== true) { stopPlayer(p, id); view.innerHTML = ""; return; }   // the address is being asked, or did not answer: no player
    const url = `${p.base.replace(/^http/, "ws")}/api/ws?src=${encodeURIComponent(st.src)}`;
    const cur = p.players.get(id);
    if (cur && cur.url === url && !force) return;
    if (!cur && p.quiet.has(id) && !force) return;                         // no picture last time, and the next asking is already set
    stopPlayer(p, id); view.innerHTML = "";
    const el = document.createElement("camera-stream");
    el.mode = "mse,hls,mp4"; el.media = "video";
    el.visibilityThreshold = 0;                                            // it asks while its card is still out of sight; watchPlayer rests it once in sight
    el.src = url;
    view.appendChild(el);
    const pl = { el, url, heard: Date.now(), at: 0 };
    p.players.set(id, pl);
    watchPlayer(p, id, pl);
  }

  // A headset's gateway can also send what the headset's depth sensing sees, as splats: coloured blobs laid down
  // from depth and the camera's colour (splat-view.js draws them). Unlike a camera's picture these do pass through
  // the relay, which keeps none of them, and the card says so.
  function setSplat(p, m) {
    if (!window.SplatView) return;
    if (!p.splat) {
      const blk = document.createElement("div"); blk.className = "splat";
      blk.innerHTML = `<div class="cam-head"><b>Splat sensor</b><span class="splat-facts"></span></div>
        <div class="splat-view"></div>
        <p class="status splat-note">What the headset's depth sensing sees, as coloured blobs laid down from depth and the camera's colour: one for each 2 cm of surface, filling in as the wearer looks around. They are not a trained Gaussian-splat scene. Drag to turn it; click it, then scroll, to zoom. These blobs do pass through the relay, which keeps none of them. <a href="scans/live.html">See it large, each one drawn as a Gaussian</a>.</p>`;
      p.el.querySelector(".camnote").before(blk);
      p.splat = window.SplatView.create(blk.querySelector(".splat-view"));
      showCard(p);                                                           // a headset's splats bring the card into sight by themselves
      window.__splat = p.splat;
      if (!p.cams.size) {
        // a gateway that sends splats and no pictures: the card is the headset's, and the note about pictures does not apply
        p.el.querySelector(".name").textContent = p.name || "Headset";
        p.el.querySelector(".badge.tier").textContent = "splats";
        p.el.querySelector(".camnote").hidden = true;
      }
    }
    if (m) p.splat.add(m);
    const n = p.splat.count();
    p.el.querySelector(".splat-facts").textContent = n
      ? `${n.toLocaleString()} splats here${m && m.total ? ` · ${m.total.toLocaleString()} held by the headset's computer` : ""}`
      : "waiting for the first splats";
  }

  // ---------------- a phone scanning a head or a place (MuseLog, Scan in 3-D) ----------------
  // The card says how far the scan has got; the phone's own picture is shown
  // only when the person switched that on, straight from the phone through
  // the relay, kept nowhere. The splat is made afterwards, on a computer.
  const SCAN_STATE = {
    ready: "about to start", capturing: "taking pictures", saving: "saving the recording",
    uploading: "sending the recording", uploaded: "sent: a computer now makes the splat",
    "kept on the phone": "finished; kept on the phone" };
  function scannerCard(p) {
    const el = document.createElement("section");
    el.className = "card scanner";
    el.innerHTML = `
      <h3 style="margin:0 0 4px;font-size:16px"><span class="name"></span><span class="badge tier">scanning</span><span class="badge dev"></span></h3>
      <div class="facts"><span class="fact what"></span><span class="fact count"></span><span class="fact state"></span></div>
      <div class="scan-row">
        <figure class="scan-frame" hidden><img alt="What the phone's camera sees right now" decoding="async"><figcaption>the phone's camera, live · kept nowhere</figcaption></figure>
        <div class="scan-ring" role="img" aria-label="How far the scan has got">
          <svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="50"/><circle class="arc" cx="60" cy="60" r="50" transform="rotate(-90 60 60)"/></svg>
          <b class="scan-n">0</b><span class="scan-l">pictures</span>
        </div>
      </div>
      <h4 class="imu-title" hidden>Phone motion</h4><div class="imu" hidden></div>
      <p class="status scan-note">A phone taking pictures for a 3-D scan. When the scan is finished the recording is sent as a ROS 2 bag, a computer with a graphics card trains a Gaussian splat from its pictures, and the splat is listed under <a href="#record">The record</a>. Nothing here is a Gaussian yet: a phone has no depth sensor to place them with while it scans.</p>`;
    el.querySelector(".name").textContent = p.name || p.pseudonym;
    el.querySelector(".dev").textContent = p.device || "";
    return el;
  }
  function ensureScanner(msg) {
    let p = people.get(msg.pseudonym);
    if (!p) {
      p = { pseudonym: msg.pseudonym, kind: "scanner", tier: "scan", device: msg.device, name: msg.name };
      p.el = scannerCard(p); grid.appendChild(p.el); people.set(msg.pseudonym, p); empty.hidden = true;
    }
    if (msg.name && msg.name !== p.name) { p.name = msg.name; p.el.querySelector(".name").textContent = msg.name; }
    return p;
  }
  const mmss = s => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  function setScan(p, m) {
    p.scan = m;
    const head = m.what === "head", el = p.el;
    el.querySelector(".what").textContent = (head ? "a head" : "a place") + (m.title ? `: ${m.title}` : "");
    const n = m.pictures ?? 0;
    el.querySelector(".count").textContent = `${n} picture${n === 1 ? "" : "s"}` +
      (m.seconds != null ? ` · ${mmss(m.seconds)}` : "") + (m.eeg ? " · with brain waves" : "");
    let state = SCAN_STATE[m.state] || m.state || "";
    if (m.state === "uploading" && m.bytes) state += ` (${Math.min(100, Math.round(100 * (m.sent || 0) / m.bytes))} %)`;
    if (m.state === "capturing" && m.will_upload === false) state += " · stays on the phone";
    el.querySelector(".state").textContent = state;
    // the ring: how far round a head; for a place, only the count
    const turn = head ? Math.min(1, (m.angle || 0) / 360) : 0, C = 2 * Math.PI * 50;
    const arc = el.querySelector(".arc");
    arc.style.strokeDasharray = `${(turn * C).toFixed(1)} ${C.toFixed(1)}`;
    el.querySelector(".scan-n").textContent = head ? `${Math.min(360, m.angle || 0)}°` : String(n);
    el.querySelector(".scan-l").textContent = head ? "round the head" : "pictures";
    if (m.frames_live === false || m.state !== "capturing") {
      // no picture is being sent (any more): do not leave the last one standing
      const fig = el.querySelector(".scan-frame");
      if (m.frames_live === false || m.state === "uploaded" || m.state === "kept on the phone") { fig.hidden = true; fig.querySelector("img").removeAttribute("src"); }
    }
  }
  function setFrame(p, m) {
    if (typeof m.jpg !== "string" || !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(m.jpg)) return;
    const fig = p.el.querySelector(".scan-frame");
    fig.querySelector("img").src = "data:image/jpeg;base64," + m.jpg;
    fig.hidden = false;
  }

  // ---------------- scans sent from phones (listed at the foot of The record) ----------------
  // From the relay's scan box: what was sent, where it stands, and the splat
  // once a computer has made it. Never a picture: the relay hands those to
  // the computer that makes the splat and to nobody else.
  const PHONE_SCAN_STATE = { waiting: "waiting for a computer to make the splat", processing: "a computer is making the splat now",
    published: "", failed: "no splat could be made", "being removed": "being removed" };
  let liveUrl = "";            // the relay socket this page is on
  let scanBoxKnown = false;    // that relay has said it has a scan box (its aggregate counts scanners)
  async function loadPhoneScans() {
    const box = $("phone-scans"), rows = $("phone-scan-rows");
    if (!box || !rows || !liveUrl) return;
    let list = null;
    try {
      const r = await fetch(liveUrl.replace(/^ws/, "http").replace(/\/live\/?$/, "/scanbox/list"), { cache: "no-store" });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.scans)) list = j.scans; }
    } catch {}
    window.__phoneScans = list;
    if (!list || !list.length) { box.hidden = true; rows.replaceChildren(); return; }
    rows.replaceChildren(...list.map(s => {
      const li = document.createElement("li");
      const what = s.title || (s.kind === "head" ? "A head" : "A place");
      const who = s.name || s.pseudonym || "";
      const when = s.uploaded_at ? new Date(s.uploaded_at * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
      const facts = [s.kind === "head" ? "a head" : "a place", who && `by ${who}`, when,
        s.pictures && `${s.pictures} pictures`, s.duration_s && mmss(s.duration_s),
        s.topics && s.topics["/muse/eeg"] ? "with brain waves" : "",
        s.splats && `${s.splats.toLocaleString()} Gaussians`].filter(Boolean).join(" · ");
      const safe = typeof s.url === "string" && /^(?:https?:\/\/|\.?\/)?[A-Za-z0-9._~\/?=&%-]+$/.test(s.url) && !/^\/\//.test(s.url);
      const state = PHONE_SCAN_STATE[s.state] ?? s.state ?? "";
      li.innerHTML = (s.state === "published" && safe ? `<a href="${escapeHtml(s.url)}"><b>${escapeHtml(what)}</b></a>` : `<b>${escapeHtml(what)}</b>`) +
        ` <span class="badge ${s.state === "published" ? "ok" : ""}">${escapeHtml(s.state === "published" ? "Gaussian splat" : state)}</span>` +
        `<small>${escapeHtml(facts)}${s.note && s.state === "failed" ? ` · ${escapeHtml(s.note)}` : ""}</small>`;
      return li;
    }));
    box.hidden = false;
  }

  // ---------------- water: Digital Waters' sensors, passed on by the relay ----------------
  // The relay asks Digital Waters' open feed (this page asks no other site for anything) and sends what it holds:
  // in the snapshot, and again whenever a sensor has a new reading. Per sensor: the newest reading, the last day's
  // readings for the two small lines, and where the relay serves the sensor's newest picture from. One card for
  // all the sensors, kept last in the grid; it stays while the relay is away, and says how old its readings are.
  // With them come a few words about the whole record the relay holds (how many sites, since when). The card
  // shows that record too, a site at a time: its pictures under water and its two lines by day, drawn by
  // water/water.js, which asks the relay for it. So the card stays, with those, when no sensor has reported for a
  // day; and it links to the record's own page, water/.
  const WATER_DAY_S = 24 * 3600;
  const WATER_LATE_MS = 20 * 60000;            // a reading older than this is said to be late, and is not counted
  const WATER_BREAK_S = 20 * 60;               // a gap this long between two readings breaks the line
  const SPARK_W = 300, SPARK_H = 44, SPARK_PAD = 6;
  let water = null, waterEl = null, waterSkew = 0, waterRec = null, waterRecSeen = "";
  const relayHttp = path => liveUrl.replace(/^ws/, "http").replace(/\/live\/?$/, "/" + path);
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const agoWords = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };
  function waterCard() {
    const el = document.createElement("section");
    el.className = "card water";
    el.innerHTML = `
      <h3 style="margin:0 0 4px;font-size:16px"><span class="name">Water</span><span class="badge tier">Digital Waters</span></h3>
      <div class="facts"><span class="fact heard"></span></div>
      <div class="sensors"></div>
      <div class="water-rec" hidden></div>
      <p class="status water-record" hidden></p>
      <p class="status water-note">From <a href="https://dashboard.digitalwaters.org/">Digital Waters</a>’ sensors, about one reading every five minutes, passed on by the relay with their permission, uncorrected. Turbidity is their model’s estimate, not a calibrated sensor. Nothing here says whether the water is safe.</p>`;
    return el;
  }
  function sensorBlock(id) {
    const el = document.createElement("div");
    el.className = "sensor"; el.dataset.id = id;
    el.innerHTML = `
      <div class="sensor-head"><b class="sensor-name"></b><span class="sensor-when"></span></div>
      <div class="sensor-row">
        <figure class="sensor-pic" hidden><img alt="What this sensor’s camera sees under water" width="1080" height="1080" decoding="async"><figcaption>the sensor’s own picture, under water</figcaption></figure>
        <div class="sensor-nums">
          <div class="sensor-num" data-k="temp"><b class="v"></b><span class="l">water temperature</span><div class="spark" role="img"></div><span class="range"></span></div>
          <div class="sensor-num" data-k="turbidity"><b class="v"></b><span class="l">turbidity, estimated</span><div class="spark" role="img"></div><span class="range"></span></div>
          <div class="sensor-colour" hidden><i class="swatch"></i><span class="l"></span></div>
        </div>
      </div>`;
    const fig = el.querySelector(".sensor-pic"), img = fig.querySelector("img");
    img.addEventListener("load", () => { fig.hidden = false; });
    img.addEventListener("error", () => { fig.hidden = true; });
    for (const box of el.querySelectorAll(".spark")) wireSpark(box);
    return el;
  }
  // a small line over the last day, now at its right edge: no axes, the range written under it, a point to read
  // off under the pointer. The scale never zooms in further than `span`, so that a sensor's last digit flickering
  // does not look like weather.
  function drawSpark(box, range, pts, o, nowS) {
    pts = pts.filter(q => Number.isFinite(q[1]) && q[0] >= nowS - WATER_DAY_S && q[0] <= nowS + 600);
    const stamp = `${pts.length}:${pts.length ? pts[pts.length - 1][0] : 0}:${Math.floor(nowS / 300)}`;
    if (box.dataset.stamp === stamp) return;
    box.dataset.stamp = stamp;
    box._pts = [];
    if (pts.length < 2) { box.hidden = true; range.textContent = ""; return; }
    let lo = Infinity, hi = -Infinity;
    for (const q of pts) { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; }
    const span = Math.max(hi - lo, o.span) * 1.1, base = (lo + hi) / 2 - span / 2;
    const X = t => Math.min(SPARK_W, Math.max(0, (t - (nowS - WATER_DAY_S)) / WATER_DAY_S * SPARK_W));
    const Y = v => SPARK_PAD + (1 - (v - base) / span) * (SPARK_H - 2 * SPARK_PAD);
    let d = "", prev = null;
    for (const q of pts) {
      const x = X(q[0]), y = Y(q[1]);
      d += `${prev === null || q[0] - prev > WATER_BREAK_S ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
      prev = q[0];
      box._pts.push({ x, y, t: q[0], v: q[1] });
    }
    const last = box._pts[box._pts.length - 1];
    box.querySelector("path").setAttribute("d", d);
    const dot = box.querySelector(".dot");
    dot.style.left = `${last.x / SPARK_W * 100}%`; dot.style.top = `${last.y}px`;
    box._o = o;
    box.hidden = false;
    hideSparkPick(box);
    const hours = Math.max(1, Math.round((pts[pts.length - 1][0] - pts[0][0]) / 3600));
    range.textContent = `${hours >= 23 ? "24 h" : `${hours} h`}: ${lo.toFixed(o.digits)} to ${hi.toFixed(o.digits)} ${o.unit}`;
    box.setAttribute("aria-label", `${o.what} over the last ${hours >= 23 ? 24 : hours} hours: ${lo.toFixed(o.digits)} to ${hi.toFixed(o.digits)} ${o.unit}, now ${last.v.toFixed(o.digits)} ${o.unit}`);
  }
  function hideSparkPick(box) { for (const c of box.querySelectorAll(".rule, .pick, .tip")) c.hidden = true; }
  function wireSpark(box) {
    box.innerHTML = `<svg viewBox="0 0 ${SPARK_W} ${SPARK_H}" preserveAspectRatio="none" aria-hidden="true"><path d=""/></svg><i class="dot"></i><i class="rule" hidden></i><i class="pick" hidden></i><span class="tip" hidden></span>`;
    const show = ev => {
      const pts = box._pts || [];
      if (!pts.length) return;
      const r = box.getBoundingClientRect();
      const x = (ev.clientX - r.left) / Math.max(1, r.width) * SPARK_W;
      let best = pts[0];
      for (const q of pts) if (Math.abs(q.x - x) < Math.abs(best.x - x)) best = q;
      const left = best.x / SPARK_W * 100;
      const rule = box.querySelector(".rule"), pick = box.querySelector(".pick"), tip = box.querySelector(".tip");
      rule.style.left = `${left}%`;
      pick.style.left = `${left}%`; pick.style.top = `${best.y}px`;
      tip.textContent = `${clock(best.t * 1000)} · ${best.v.toFixed(box._o.digits)} ${box._o.unit}`;
      tip.style.left = `${Math.min(78, Math.max(22, left))}%`;
      rule.hidden = pick.hidden = tip.hidden = false;
    };
    box.addEventListener("pointermove", show);
    box.addEventListener("pointerdown", show);
    box.addEventListener("pointerleave", () => hideSparkPick(box));
  }
  function fillSensor(el, s, now) {
    el.querySelector(".sensor-name").textContent = String(s.name || "Sensor").slice(0, 80);
    const age = now - s.t * 1000, late = age > WATER_LATE_MS;
    el.classList.toggle("late", late);
    el.querySelector(".sensor-when").textContent = `${late ? "last reading" : "reading of"} ${clock(s.t * 1000)} · ${agoWords(age)}`;
    const series = (Array.isArray(s.series) ? s.series : []).filter(q => Array.isArray(q) && Number.isFinite(q[0]));
    const number = (k, col, v, words, o) => {
      const blk = el.querySelector(`.sensor-num[data-k="${k}"]`), has = Number.isFinite(v);
      blk.hidden = !has;
      if (!has) return;
      blk.querySelector(".v").textContent = words(v);
      drawSpark(blk.querySelector(".spark"), blk.querySelector(".range"), series.map(q => [q[0], q[col]]), o, now / 1000);
    };
    number("temp", 1, s.temp, v => `${v.toFixed(1)} °C`, { unit: "°C", span: 1, digits: 2, what: "Water temperature" });
    number("turbidity", 2, s.turbidity, v => `${Math.round(v)} NTU`, { unit: "NTU", span: 10, digits: 1, what: "Estimated turbidity" });
    const col = el.querySelector(".sensor-colour"), c = s.colour;
    const rgb = Array.isArray(c) && c.length === 3 && c.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
    col.hidden = !rgb;
    if (rgb) {
      col.querySelector(".swatch").style.background = `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
      col.querySelector(".l").textContent = "the water’s colour in the picture" + (Number.isInteger(s.clarity) ? ` · clarity ${s.clarity} of 255` : "");
    }
    // the picture: only what the relay itself serves, asked for once per reading, and not while the tab is hidden
    const fig = el.querySelector(".sensor-pic"), img = fig.querySelector("img");
    const path = typeof s.picture === "string" && /^water\/picture\/\d{1,9}\?c=\d{1,12}$/.test(s.picture) ? s.picture : "";
    if (!path) { fig.hidden = true; img.removeAttribute("src"); el.dataset.picture = ""; }
    else if (el.dataset.picture !== path && !document.hidden && liveUrl) { el.dataset.picture = path; img.src = relayHttp(path); }
  }
  function drawWater() {
    if (!water) return;
    const now = Date.now() + waterSkew;
    const list = water.sensors.filter(s => s && Number.isFinite(s.t) && now - s.t * 1000 < WATER_DAY_S * 1000).slice(0, 12);
    if ($("waters")) $("waters").textContent = list.filter(s => now - s.t * 1000 <= WATER_LATE_MS).length;
    const rec = water.record, kept = rec && Number.isInteger(rec.sites) && rec.sites > 0;
    if (!kept && waterRec) { waterRec.stop(); waterRec = null; waterRecSeen = ""; if (waterEl) waterEl.querySelector(".water-rec").hidden = true; }
    if (!list.length && !kept) { if (waterEl) { waterEl.remove(); waterEl = null; } return; }
    if (!waterEl) { waterEl = waterCard(); grid.appendChild(waterEl); }
    if (kept && window.WaterRecord && liveUrl) {          // the record itself: asked for when the relay says it has changed
      if (!waterRec) waterRec = window.WaterRecord.mount(waterEl.querySelector(".water-rec"), relayHttp(""), "water/");
      const seen = [rec.sites, rec.first, rec.last, rec.readings, rec.whole].join(" ");
      if (waterRecSeen && waterRecSeen !== seen) waterRec.refresh();
      waterRecSeen = seen;
    }
    waterEl.querySelector(".heard").textContent = !list.length ? "No sensor has reported in the last day."
      : water.ok === false ? "the feed is not answering now; these are its last readings" : "";
    const line = waterEl.querySelector(".water-record");
    line.hidden = !kept;
    if (kept) {
      const since = /^\d{4}-\d\d-\d\d$/.test(rec.first || "") ? new Date(rec.first + "T00:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", month: "short", year: "numeric" }) : "";
      const words = `: ${rec.sites} ${rec.sites === 1 ? "site" : "sites"}${since ? `, since ${since}` : ""}${rec.whole === false ? ", still being read" : ""}.`;
      if (line.dataset.words !== words) {
        const a = document.createElement("a");
        a.href = "water/";
        a.textContent = "The water record";
        line.replaceChildren(a, document.createTextNode(words));
        line.dataset.words = words;
      }
    }
    const box = waterEl.querySelector(".sensors"), seen = new Set();
    const late = s => now - s.t * 1000 > WATER_LATE_MS;
    list.sort((a, b) => late(a) - late(b) || String(a.name).localeCompare(String(b.name)));   // the ones reporting first
    list.forEach((s, i) => {
      const id = String(s.id);
      seen.add(id);
      let el = [...box.children].find(c => c.dataset.id === id);
      if (!el) el = sensorBlock(id);
      if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
      fillSensor(el, s, now);
    });
    for (const c of [...box.children]) if (!seen.has(c.dataset.id)) c.remove();
  }
  function setWater(m) {
    if (!m || !Array.isArray(m.sensors)) return;
    water = m;
    if (Number.isFinite(m.now)) waterSkew = m.now * 1000 - Date.now();   // ages go by the relay's clock, not this device's
    drawWater();
  }
  setInterval(drawWater, 30000);                                          // "4 min ago" moves on between readings
  document.addEventListener("visibilitychange", () => { if (!document.hidden) drawWater(); });

  function aggregate(a) {
    // the relay served this page with a stamp of its script and stylesheet;
    // when the relay reports a different one, the page has changed: reload
    if (window.ASSET_V && a.asset_v && a.asset_v !== window.ASSET_V) { location.reload(); return; }
    $("n").textContent = a.n;
    relayCameras = a.cameras ?? 0; showCameraCount();   // less the cameras no picture arrives from here
    if ($("scanners")) $("scanners").textContent = a.scanners ?? 0;
    // a relay that counts scanners has a scan box: ask it once for what phones have sent
    if (!scanBoxKnown && a.scanners != null) { scanBoxKnown = true; loadPhoneScans(); }
    $("usable").textContent = a.n ? `${a.usable_n} / ${a.n}` : "—";
    $("alpha").textContent = a.rel_alpha_mean == null ? "—" : (a.rel_alpha_mean * 100).toFixed(0) + "%";
    $("arousal").textContent = a.arousal_mean == null ? "—" : (a.arousal_mean * 100).toFixed(0) + "%";
  }
  function handle(msg) {
    switch (msg.t) {
      case "snapshot":
        for (const p of msg.people) {
          if (p.kind === "camera") { const q = ensureCamera(p); if (p.last?.camera) setCamera(q, p.last.camera); if (p.last?.splat) setSplat(q, null); continue; }
          if (p.kind === "scanner") { const q = ensureScanner(p); if (p.last?.scan) setScan(q, p.last.scan); if (p.last?.imu) setImu(q, p.last.imu); continue; }
          const q = ensure(p);
          setProfile(q, p);
          if (p.last?.device) setDevice(q, p.last.device);
          if (p.last?.quality) setQuality(q, p.last.quality);
          if (p.last?.arousal) setArousal(q, p.last.arousal);
          if (p.last?.hr) setHr(q, p.last.hr);
          if (p.last?.bands) drawBands(q, p.last.bands);
          if (p.last?.imu) setImu(q, p.last.imu);
          if (p.last?.optics) setOptics(q, p.last.optics);
          if (p.last?.checkin) setCheckin(q, p.last.checkin);
          for (const [src, w] of Object.entries(p.last?.wearables || {})) setWearable(q, { ...w, source: src });
        }
        if (msg.water) setWater(msg.water);
        break;
      case "water": setWater(msg); break;
      case "wearable": setWearable(ensure(msg), msg); break;
      case "camera": setCamera(ensureCamera(msg), msg); break;
      case "splat": setSplat(ensureCamera(msg), msg); break;
      case "scan": setScan(ensureScanner(msg), msg); break;
      case "frame": setFrame(ensureScanner(msg), msg); break;
      case "scans_changed": loadPhoneScans(); break;
      case "join": case "presence": ensure(msg); break;
      case "profile": { const q = ensure(msg); if (q.kind !== "scanner") setProfile(q, msg); break; }  // a scanner's name is set by ensure
      case "device": setDevice(ensure(msg), msg); break;
      case "imu": setImu(ensure(msg), msg); break;
      case "optics": setOptics(ensure(msg), msg); break;
      case "checkin": setCheckin(ensure(msg), msg); if (msg.publish) loadCheckins(); break;
      case "checkins_changed": loadCheckins(); break;
      case "shares_changed": loadShares(); break;
      case "record_changed": reloadStreamed(); break;
      case "leave": remove(msg.pseudonym); break;
      case "aggregate": aggregate(msg); break;
      case "quality": setQuality(ensure(msg), msg); break;
      case "arousal": setArousal(ensure(msg), msg); break;
      case "hr": setHr(ensure(msg), msg); break;
      case "bands": drawBands(ensure(msg), msg); break;
      case "eeg": drawRaw(ensure(msg), msg); break;
    }
  }
  // the Collective's own relay, used when none is configured and none serves the page
  const DEFAULT_RELAY = "wss://cyborg-collective-relay.onrender.com/live";
  function relayUrl() {
    const q = new URLSearchParams(location.search).get("relay");
    try {
      if (q) { localStorage.setItem("collective.relay", q); return q; }
      const saved = localStorage.getItem("collective.relay") || "";
      // a secure page cannot open an insecure socket: drop such a leftover
      if (saved && location.protocol === "https:" && /^ws:/.test(saved)) { localStorage.removeItem("collective.relay"); return ""; }
      return saved;
    } catch { return q || ""; }
  }
  // when the relay itself serves this page, its sockets live on the same origin
  async function sameOriginRelay() {
    if (!/^https?:$/.test(location.protocol)) return "";
    try {
      const r = await fetch("stats", { cache: "no-store" });
      if (!r.ok) return "";
      const j = await r.json();
      if (typeof j.people !== "number") return "";
      return location.origin.replace(/^http/, "ws") + location.pathname.replace(/[^/]*$/, "") + "live";
    } catch { return ""; }
  }
  async function connect() {
    let url = relayUrl();
    if (!url) url = await sameOriginRelay();
    if (!url) url = DEFAULT_RELAY;
    let ws;
    try { ws = new WebSocket(url); } catch { linkEl.textContent = "relay address invalid."; return; }
    liveUrl = url;
    linkEl.textContent = "connecting to the relay…";
    ws.onopen = () => { linkEl.textContent = "live"; };
    ws.onmessage = ev => { try { handle(JSON.parse(ev.data)); } catch {} };
    ws.onclose = () => { linkEl.textContent = "relay offline; retrying…"; scanBoxKnown = false; for (const k of [...people.keys()]) remove(k); setTimeout(connect, 5000); };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  connect();

  // ---------------- check-ins people chose to publish (listed under the record) ----------------
  // From the relay when it serves this page (or is configured), else from
  // data/checkins.json exported at deploy time.
  async function loadCheckins() {
    const rows = $("checkin-rows"), note = $("checkin-note");
    if (!rows) return;
    let list = null, source = "";
    const relay = relayUrl() || DEFAULT_RELAY;
    const bases = [];
    if (/^https?:$/.test(location.protocol)) bases.push("checkins");
    if (relay) bases.push(relay.replace(/^ws/, "http").replace(/\/live\/?$/, "/checkins"));
    for (const b of bases) {
      try {
        const r = await fetch(b, { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        if (Array.isArray(j.checkins)) { list = j.checkins; source = j.storage ? "relay" : "relay (no store)"; break; }
      } catch {}
    }
    if (!list) {
      try {
        const r = await fetch("data/checkins.json", { cache: "no-store" });
        if (r.ok) { const j = await r.json(); list = Array.isArray(j) ? j : (j.checkins || []); source = "last export"; }
      } catch {}
    }
    if (!list) { note.textContent = "no check-ins available on this page yet."; return; }
    rows.innerHTML = "";
    for (const c of list) {
      const tr = document.createElement("tr");
      const r = c.self_rating || {};
      const when = c.date || (c.ts ? new Date(c.ts).toISOString().slice(0, 10) : "");
      const cells = [
        when,
        c.name || c.pseudonym || "",
        c.activity || "",
        r.arousal ? `${r.arousal}/9 · ${r.valence}/9${r.word ? ` “${r.word}”` : ""}` : "—",
        c.sleep_hours != null ? `${c.sleep_hours} h` : "—",
        c.caffeine || "—",
        c.estimate_median != null ? `${Math.round(c.estimate_median * 100)}%` : "no claim",
        c.usable_fraction != null ? `${Math.round(c.usable_fraction * 100)}%` : "—",
        c.hr_bpm_mean != null ? `${Math.round(c.hr_bpm_mean)} bpm` : "—",
      ];
      for (const v of cells) { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td); }
      rows.appendChild(tr);
    }
    note.textContent = list.length
      ? `${list.length} published check-in${list.length === 1 ? "" : "s"} · ${source}. A check-in is the person's own rating and numbers; the resting estimate is the median over usable windows of a 3-minute eyes-open baseline.`
      : "Nobody has published a check-in yet.";
  }
  loadCheckins();

  // ---------------- shared live sessions (listed under the record) ----------------
  // Shares the person allowed to be logged: from the relay (same origin or
  // configured), else from data/shares.json exported at deploy time.
  // who has a page of their own: people/index.json says which logged share belongs to whom, so a name typed by
  // somebody else never becomes a link to that person's page
  let peopleByShare = null;
  async function loadPeople() {
    if (peopleByShare) return peopleByShare;
    peopleByShare = {};
    try {
      const r = await fetch("people/index.json", { cache: "no-store" });
      if (r.ok) for (const p of ((await r.json()).people || [])) for (const id of (p.share_ids || [])) peopleByShare[id] = p;
    } catch {}
    return peopleByShare;
  }

  async function loadShares() {
    const rows = $("share-rows"), note = $("share-note");
    if (!rows) return;
    const people = await loadPeople();
    let list = null, source = "";
    const relay = relayUrl() || DEFAULT_RELAY;
    const bases = [];
    if (/^https?:$/.test(location.protocol)) bases.push("shares");
    if (relay) bases.push(relay.replace(/^ws/, "http").replace(/\/live\/?$/, "/shares"));
    for (const b of bases) {
      try {
        const r = await fetch(b, { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        if (Array.isArray(j.shares)) { list = j.shares; source = "relay"; break; }
      } catch {}
    }
    if (!list) {
      try {
        const r = await fetch("data/shares.json", { cache: "no-store" });
        if (r.ok) { const j = await r.json(); list = Array.isArray(j) ? j : (j.shares || []); source = "last export"; }
      } catch {}
    }
    if (!list) { note.textContent = "no share log available on this page yet."; return; }
    rows.innerHTML = "";
    const fmtLen = s => (s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
    for (const s of list) {
      const tr = document.createElement("tr");
      // the relay stamps in UTC; rows kept before it said so carry no offset
      const when = s.started_at ? new Date(utc(s.started_at)).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
      const cells = [
        when, s.name || s.pseudonym || "", s.activity || "", fmtLen(s.duration_s || 0), tierLabel(s.tier),
      ];
      cells.forEach((v, i) => {
        const td = document.createElement("td"), person = i === 1 && people[s.id];
        if (person) {
          const a = document.createElement("a");
          a.href = `people/${person.slug}/`; a.textContent = v; a.title = `${person.name}: everything under this name`;
          td.appendChild(a);
        } else td.textContent = v;
        tr.appendChild(td);
      });
      // moods stated during the share, as coloured chips with the time
      const tdm = document.createElement("td");
      for (const h of (s.mood_history || []).slice(-8)) {
        const c = document.createElement("span");
        c.className = "moodlog-chip";
        c.style.background = moodColor(h.arousal, h.valence); c.style.color = moodInk(h.arousal);
        const t = h.ts ? new Date(h.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        c.textContent = `${t} ${h.phrase || moodPhrase(h.arousal, h.valence)}${h.word ? ` “${h.word}”` : ""}`;
        tdm.appendChild(c); tdm.appendChild(document.createTextNode(" "));
      }
      if (!tdm.firstChild) tdm.textContent = "—";
      tr.appendChild(tdm);
      const rest = [
        s.estimate_mean != null ? `${Math.round(s.estimate_mean * 100)}% (${Math.round((s.usable_fraction || 0) * 100)}% usable)` : (s.windows ? `no claim (${Math.round((s.usable_fraction || 0) * 100)}% usable)` : "—"),
        s.hr_mean != null ? `${Math.round(s.hr_mean)} bpm` : "—",
        s.reason || "",
      ];
      for (const v of rest) { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td); }
      rows.appendChild(tr);
    }
    note.textContent = list.length
      ? `${list.length} logged share${list.length === 1 ? "" : "s"} · ${source}. Estimate = mean of the usable 2-s windows the page showed; pulse = mean of the heart-rate readings that were ok.`
      : "No share has been logged yet.";
  }
  loadShares();

  // ---------------- camera recordings: ROS 2 bags on the camera's own computer ----------------
  // Listed from each gateway on the page while it is on (GET <base>/bags); the
  // files stay there and download from there. Nothing is copied to the relay.
  let bagsTimer = 0;
  function scheduleBags() { clearTimeout(bagsTimer); bagsTimer = setTimeout(loadBags, 800); }
  const fmtLenS = s => (s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
  async function loadBags() {
    const rows = $("bag-rows"), note = $("bag-note");
    if (!rows) return;
    const all = [];
    let reachable = 0;
    for (const [who, base] of gateways) {
      if (people.get(who)?.answers === false) continue;                    // a dead address is asked by askGateway, once a minute
      try {
        const r = await fetch(`${base}/bags`, { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        reachable++;
        for (const b of j.bags || []) all.push({ ...b, who, base });
      } catch {}
    }
    all.sort((a, b) => (b.start || 0) - (a.start || 0));
    rows.innerHTML = "";
    for (const b of all.slice(0, 200)) {
      const tr = document.createElement("tr");
      const cells = [
        b.start ? new Date(b.start).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "",
        b.camera || "", b.topic || "",
        b.end && b.start ? fmtLenS((b.end - b.start) / 1000) + (b.recording ? " so far" : "") : (b.recording ? "recording…" : ""),
        b.messages != null ? String(b.messages) : "", b.bytes != null ? fmtBytes(b.bytes) : "",
      ];
      for (const v of cells) { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td); }
      const td = document.createElement("td");
      const a = document.createElement("a"); a.href = `${b.base}/bags/${b.path}`; a.textContent = b.recording ? "mcap (so far)" : "mcap"; td.appendChild(a);
      if (b.metadata) { td.appendChild(document.createTextNode(" · ")); const a2 = document.createElement("a"); a2.href = `${b.base}/bags/${b.metadata}`; a2.textContent = "metadata.yaml"; td.appendChild(a2); }
      tr.appendChild(td);
      rows.appendChild(tr);
    }
    note.textContent = gateways.size === 0
      ? "Listed while a camera gateway is on; the bags stay on the camera's own computer and download from there."
      : reachable === 0 ? "The camera gateway did not answer; its bags are listed when it does."
      : all.length ? `${all.length} bag${all.length === 1 ? "" : "s"} · ROS 2 bag files (MCAP; sensor_msgs/msg/CompressedImage, JPEG frames); open with ros2 bag play or Foxglove. Kept on the camera's own computer, oldest removed when its space runs out.`
      : "No recordings yet.";
  }
  setInterval(() => { if (gateways.size) loadBags(); }, 60000);
  loadBags();

  // ---------------- the record: past recordings ----------------
  const fmtDate = s => { const d = new Date(s); return isNaN(d) ? s : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); };
  const localIso = s => { const d = new Date(s); if (isNaN(d) || !/[Z+]|-\d{2}:\d{2}$/.test(String(s).slice(10))) return String(s); const p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const monthKey = s => localIso(s).slice(0, 7);
  let projects = [], sessions = [], catalogued = [], streamed = [];
  // sessions people streamed and chose to keep: from the relay, else the deploy-time snapshot
  async function loadStreamed() {
    const relay = relayUrl() || DEFAULT_RELAY;
    const bases = [];
    if (/^https?:$/.test(location.protocol)) bases.push("record");
    bases.push(relay.replace(/^ws/, "http").replace(/\/live\/?$/, "/record"));
    for (const b of bases) {
      try {
        const r = await fetch(b, { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        if (Array.isArray(j.sessions)) return tagStreamed(j.sessions, b.replace(/\/?record$/, ""));
      } catch {}
    }
    try {
      const r = await fetch("data/record.json", { cache: "no-store" });
      if (r.ok) { const j = await r.json(); return tagStreamed(j.sessions || [], (j.relay ? "https://" + j.relay : "")); }
    } catch {}
    return [];
  }
  const utc = d => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(d)) ? d + "Z" : d;
  function tagStreamed(list, base) {
    for (const s of list) {
      s.source = "stream";
      s.date = utc(s.date);
      if (s.stream) s.stream.ended_at = utc(s.stream.ended_at);
      for (const d of s.devices || []) { d.date = utc(d.date); d.start = utc(d.start); d.end = utc(d.end); }
      for (const d of s.devices || []) if (d.preview) d.preview_url = (base ? base + "/" : "") + "record/previews/" + d.preview;
    }
    return list;
  }
  function combine() {
    sessions = [...catalogued, ...streamed].sort((a, b) => localIso(a.date || "").localeCompare(localIso(b.date || "")));
  }
  async function reloadStreamed() {
    streamed = await loadStreamed();
    combine(); buildRecord();
  }
  function projectOf(dateIso) {
    const d = (dateIso || "").slice(0, 10);
    for (const p of projects) { if (p.stamps && p.stamps.includes(d)) return p; }
    for (const p of projects) { if (d >= p.from && d <= p.to) return p; }
    return null;
  }
  // a session from the lab's shared folders is tagged by its folder; the phone's by date
  function projectFor(s) {
    if (s.project_folder) {
      let p = projects.find(x => x.id === "folder:" + s.project_folder);
      if (!p) {
        const summary = s.source === "stream"
          ? "Sessions people streamed to the Collective and chose to keep, at the tier they shared; each can be removed from their phone."
          : "A shared folder of the lab's recordings, catalogued as found; participant names replaced by pseudonyms.";
        p = { id: "folder:" + s.project_folder, name: s.project_folder, folder: true, from: "", to: "", summary, links: [] }; projects.push(p);
      }
      return p;
    }
    return projectOf(s.date);
  }
  function cleanFrac(dev) {
    const v = Object.values(dev.clean_epoch_frac || {});
    return v.length ? Math.max(...v) : null;
  }
  function render() {
    const fp = $("f-project").value, fm = $("f-month").value, fu = $("f-usable").checked;
    const rows = $("rows"); rows.innerHTML = "";
    let shown = 0;
    for (const s of sessions.slice().reverse()) {
      const devs = s.devices.filter(d => d.kind !== "events");
      const usable = devs.some(d => d.usable);
      if (fu && !usable) continue;
      const p = projectFor(s);
      if (fp && (!p || p.id !== fp)) continue;
      if (fm && monthKey(s.date) !== fm) continue;
      shown++;
      const best = devs.filter(d => d.usable).sort((a, b) => (cleanFrac(b) ?? -1) - (cleanFrac(a) ?? -1))[0];
      const cf = best ? cleanFrac(best) : null;
      const pulse = devs.map(d => d.pulse).find(x => x && x.valid >= 2);
      const tr = document.createElement("tr"); tr.className = "row";
      const who = s.source === "stream" ? `${escapeHtml(s.stream?.name || s.stream?.pseudonym || "someone")} · ` : "";
      tr.innerHTML = `<td>${fmtDate(s.date)}</td><td>${p ? p.name : "<span class='status'>untagged</span>"}</td>
        <td>${s.minutes}</td><td>${who}${devs.map(d => d.tag).join(", ")}${s.source === "stream" ? `<span class='badge'>streamed · ${tierLabel(s.stream?.tier)}</span>` : ""}${best && !best.hsi_streamed ? "<span class='badge'>no contact field</span>" : ""}</td>
        <td>${cf == null ? "—" : `<span class="q"><i style="width:${Math.round(cf * 100)}%"></i></span> ${Math.round(cf * 100)}%`}</td>
        <td>${pulse ? `${Math.round(pulse.bpm_mean)} bpm` : "—"}</td>`;
      tr.onclick = () => toggleDetail(tr, s, devs);
      rows.appendChild(tr);
    }
    $("count").textContent = `${shown} sessions shown`;
  }
  function toggleDetail(tr, s, devs) {
    const next = tr.nextElementSibling;
    if (next && next.classList.contains("detail")) { next.remove(); return; }
    const d = document.createElement("tr"); d.className = "detail";
    const td = document.createElement("td"); td.colSpan = 6;
    td.innerHTML = devs.map(dev => {
      if (!dev.usable) return `<div><b>${dev.tag}</b>: ${dev.error ? "could not be read" : "too short to summarise"} (${(dev.size / 1e6).toFixed(1)} MB)</div>`;
      const kv = [];
      kv.push(["duration", `${(dev.duration_s / 60).toFixed(1)} min at ${dev.fs_est ? dev.fs_est.toFixed(0) : "?"} Hz`]);
      kv.push(["raw rms (µV)", CH.map(c => dev.raw_rms_uv?.[c] != null ? `${c} ${Math.round(dev.raw_rms_uv[c])}` : "").filter(Boolean).join(" · ")]);
      kv.push(["clean epochs", CH.map(c => dev.clean_epoch_frac?.[c] != null ? `${c} ${Math.round(dev.clean_epoch_frac[c] * 100)}%` : "").filter(Boolean).join(" · ")]);
      if (dev.hsi_streamed) kv.push(["contact (good share)", CH.map(c => dev.hsi?.[c]?.["1"] != null ? `${c} ${Math.round(dev.hsi[c]["1"] * 100)}%` : "").filter(Boolean).join(" · ")]);
      else kv.push(["contact field", "not streamed by this app version; amplitude gate only"]);
      if (dev.bands_median) kv.push(["band medians (log10, best channel)", BANDS.map(b => { const o = dev.bands_median[b]; if (!o) return ""; const v = Math.max(...Object.values(o)); return `${b} ${v.toFixed(2)}`; }).filter(Boolean).join(" · ")]);
      if (dev.pulse) kv.push(["pulse", `${dev.pulse.bpm_mean.toFixed(0)} ± ${(dev.pulse.bpm_sd ?? 0).toFixed(0)} bpm on ${dev.pulse.valid}/${dev.pulse.windows} windows (${dev.pulse.channel})`]);
      if (dev.gyro_rms != null) kv.push(["head rotation (gyro rms)", dev.gyro_rms.toFixed(0)]);
      if (dev.battery) kv.push(["battery", `${dev.battery[0]}% → ${dev.battery[1]}%`]);
      if (dev.estimate && dev.estimate.windows) kv.push(["activation estimate", dev.estimate.mean != null ? `${Math.round(dev.estimate.mean * 100)}% over ${Math.round((dev.estimate.usable_fraction || 0) * 100)}% usable windows` : `no claim (${Math.round((dev.estimate.usable_fraction || 0) * 100)}% usable)`]);
      if (dev.truncated) kv.push(["kept", "the capture reached its size limit; the summary covers what was kept"]);
      const prev = dev.preview ? `<img class="preview" src="${dev.preview_url || `data/previews/${dev.preview}`}" alt="band powers and contact over time">` : "";
      return `<div style="margin:6px 0 12px"><b>${dev.tag}</b> <span class="status">${dev.file}</span><div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start;margin-top:6px">${prev}<div class="kv">${kv.map(([k, v]) => `<div><b>${k}</b><br>${v}</div>`).join("")}</div></div></div>`;
    }).join("") + (s.manifest ? `<div class="status">manifest: participant ${s.manifest.participant ?? "—"}, consent ${s.manifest.consent ?? "—"}${s.events != null ? `, ${s.events} events` : ""}</div>` : "")
      + (s.source === "stream" ? `<div class="status">streamed live by ${escapeHtml(s.stream?.name || s.stream?.pseudonym || "someone")} at the ${tierLabel(s.stream?.tier)} tier${s.stream?.activity ? ` while ${escapeHtml(s.stream.activity)}` : ""}; ${(s.stream?.mood_history || []).length} mood${(s.stream?.mood_history || []).length === 1 ? "" : "s"} stated; ended: ${escapeHtml(s.stream?.reason || "")}. Kept at the person's choice; they can remove it from their phone.</div>` : "");
    d.appendChild(td);
    tr.after(d);
  }
  function months(list) {
    const counts = new Map();
    for (const s of list) { const k = monthKey(s.date); counts.set(k, (counts.get(k) || 0) + s.minutes); }
    const keys = [...counts.keys()].sort();
    const max = Math.max(...counts.values(), 1);
    $("months").innerHTML = keys.map(k => `<div style="height:${Math.max(3, counts.get(k) / max * 100)}%" data-label="${k}: ${(counts.get(k) / 60).toFixed(1)} h"></div>`).join("");
    $("months-x").innerHTML = `<span>${keys[0] || ""}</span><span>recording hours per month</span><span>${keys[keys.length - 1] || ""}</span>`;
    const fm = $("f-month");
    for (const k of keys) { const o = document.createElement("option"); o.value = k; o.textContent = k; fm.appendChild(o); }
  }
  function totals(list) {
    const devFiles = list.reduce((n, s) => n + s.devices.filter(d => d.kind !== "events").length, 0);
    const minutes = list.reduce((n, s) => n + s.minutes, 0);
    const usable = list.filter(s => s.devices.some(d => d.usable)).length;
    const withPulse = list.filter(s => s.devices.some(d => d.pulse && d.pulse.valid >= 2)).length;
    const first = localIso(list[0]?.date || "").slice(0, 10) || "—", last = localIso(list[list.length - 1]?.date || "").slice(0, 10) || "—";
    $("totals").innerHTML = [
      [list.length, "recording sessions"], [devFiles, "headband files"], [(minutes / 60).toFixed(1), "hours recorded"],
      [usable, "sessions with usable EEG"], [withPulse, "sessions with a pulse"], [`${first} → ${last}`, "first to last"]
    ].map(([b, s]) => `<div class="tile"><b>${b}</b><span>${s}</span></div>`).join("");
  }
  function escapeHtml(v) { return String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  // (re)build totals, the month bars, the filters and the rows from `sessions`
  function buildRecord() {
    for (const id of ["f-project", "f-month"]) { const sel = $(id); while (sel.options.length > 1) sel.remove(1); }
    totals(sessions); months(sessions); renderProjects(sessions); render();
  }
  function renderProjects(list) {
    const fp = $("f-project");
    for (const s of list) projectFor(s);          // registers the folder projects
    // projects remain as tags and as the filter's options; the section is gone
    for (const p of projects) {
      const o = document.createElement("option"); o.value = p.id; o.textContent = p.name; fp.appendChild(o);
    }
  }
  async function load() {
    try {
      const [idx, pj, st] = await Promise.all([fetch("data/index.json", { cache: "no-store" }).then(r => r.json()), fetch("projects.json", { cache: "no-store" }).then(r => r.json()), loadStreamed()]);
      projects = pj.projects || []; catalogued = idx.sessions || []; streamed = st || [];
      combine(); buildRecord();
      $("built").textContent = `Catalogue built ${idx.built}. Sessions whose contact field was not streamed are judged by amplitude alone.`;
      for (const id of ["f-project", "f-month", "f-usable"]) $(id).onchange = render;
    } catch (e) {
      $("rows").innerHTML = `<tr><td colspan="6" class="status">The record is not loaded yet (${e.message}).</td></tr>`;
    }
  }
  load();
})();

// The People section: each person's photograph turns in place once the section comes into sight and the machine can
// draw it (the same frame a person's page uses: avatar/?who=<slug>&embed=1). Until then, and wherever 3-D cannot be
// drawn, the photograph itself stands. A press on the picture that is not a drag opens the person's page.
(function () {
  "use strict";
  var pics = Array.prototype.slice.call(document.querySelectorAll(".person-card .pc-pic[data-live]"));
  if (!pics.length || !("IntersectionObserver" in window)) return;
  var can = null;
  function able() {
    if (can !== null) return can;
    try {
      var probe = document.createElement("canvas"), gl = probe.getContext("webgl2") || probe.getContext("webgl");
      can = !!gl && !(navigator.connection && navigator.connection.saveData);
      var lose = gl && gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    } catch (e) { can = false; }
    return can;
  }
  function start(pic, order) {
    if (pic.dataset.started || !able()) return;
    pic.dataset.started = "1";
    setTimeout(function () {
      var frame = document.createElement("iframe");
      frame.title = "The photograph in three dimensions: drag to turn it";
      frame.tabIndex = -1;
      frame.setAttribute("aria-hidden", "true");
      frame.setAttribute("scrolling", "no");
      frame.src = pic.dataset.live;
      addEventListener("message", function (e) {
        if (e.origin !== location.origin || e.source !== frame.contentWindow || !e.data) return;
        if (e.data.head === "ready") pic.classList.add("turning");
        else if (e.data.head === "failed") { pic.classList.remove("turning"); frame.remove(); }
        else if (e.data.head === "open") { var a = pic.closest("a"); if (a) location.href = a.href; }
      });
      pic.appendChild(frame);
    }, 300 * order);
  }
  var seen = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) { if (en.isIntersecting) { start(en.target, pics.indexOf(en.target)); seen.unobserve(en.target); } });
  }, { rootMargin: "200px" });
  pics.forEach(function (p) { seen.observe(p); });
})();
