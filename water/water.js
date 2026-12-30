// The water record: Digital Waters' sites on a small map, and one site's history, day by day.
//
// This page asks one computer for it, the Collective's relay (GET water/record), which reads Digital Waters'
// open feed and keeps the days in memory. Nothing is asked of Digital Waters, or of anyone else, from here.
// Everything the relay sends is treated as text from elsewhere: names are written as text, never as markup,
// numbers must be numbers, and a picture is shown only from the relay's own picture address.
(() => {
  "use strict";
  const DEFAULT_RELAY = "https://cyborg-collective-relay.onrender.com/";
  const PUBLISHED = /(^|\.)6ense\.com$/i;         // the published site is files only: there the relay is the one above
  const PICTURE = /^water\/record\/picture\/\d{1,9}\/\d{1,6}\?c=\d{1,12}$/;
  const DAY_MS = 86400000;
  const SVG = "http://www.w3.org/2000/svg";
  const SOON_MS = 20000, LATER_MS = 600000;      // asked again this often: while the record is being read, and after
  const $ = id => document.getElementById(id);
  const statusEl = $("wr-status"), listEl = $("wr-sites"), panel = $("wr-site"), map = $("wmap"), dots = $("wm-sites");
  if (!statusEl || !listEl || !panel) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (tag, attrs, text) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const fmt = (d, o) => new Date(d * DAY_MS).toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
  const full = d => fmt(d, { day: "numeric", month: "short", year: "numeric" });
  const monthYear = d => fmt(d, { month: "short", year: "numeric" });
  const count = n => n.toLocaleString("en-US");
  const isoDay = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(typeof s === "string" ? s : ""); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS : null; };
  const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);

  // ---------------- where the relay is ----------------
  function toHttp(u) {                            // a relay's address as given (wss://host/live, https://host/): its http base
    try {
      const url = new URL(String(u).replace(/^ws/, "http"));
      if (!/^https?:$/.test(url.protocol) || (location.protocol === "https:" && url.protocol === "http:")) return "";
      return url.origin + url.pathname.replace(/live\/?$/, "").replace(/[^/]*$/, "");
    } catch { return ""; }
  }
  async function relayBase() {
    const q = new URLSearchParams(location.search).get("relay");
    if (q && toHttp(q)) return toHttp(q);
    try { const saved = localStorage.getItem("collective.relay"); if (saved && toHttp(saved)) return toHttp(saved); } catch { /* no storage */ }
    if (/^https?:$/.test(location.protocol) && !PUBLISHED.test(location.hostname)) {   // when a relay itself serves this page, it is one folder up
      try {
        const up = new URL("../", location.href).href;
        const r = await fetch(up + "stats", { cache: "no-store" });
        if (r.ok && typeof (await r.json()).people === "number") return up;
      } catch { /* not a relay */ }
    }
    return DEFAULT_RELAY;
  }

  // ---------------- what the relay sent, cleaned ----------------
  function tidy(j) {
    if (!j || !Array.isArray(j.sites)) throw new Error("not a record");
    const sites = [];
    for (const s of j.sites.slice(0, 40)) {
      if (!s || !Number.isInteger(s.id) || !Array.isArray(s.series)) continue;
      const series = [];
      for (const row of s.series.slice(0, 5000)) {
        if (!Array.isArray(row) || !Number.isInteger(row[0]) || !Number.isInteger(row[1]) || row[1] < 0) continue;
        series.push({ d: row[0], n: row[1], t: num(row[2]), lo: num(row[3]), hi: num(row[4]), turb: num(row[5]) });
      }
      if (!series.length) continue;
      series.sort((a, b) => a.d - b.d);
      const pictures = [];
      for (const p of (Array.isArray(s.pictures) ? s.pictures : []).slice(0, 8)) {
        const d = p ? isoDay(p.day) : null;
        if (d != null && typeof p.src === "string" && PICTURE.test(p.src)) pictures.push({ d, src: p.src });
      }
      sites.push({
        id: s.id, name: (typeof s.name === "string" && s.name.trim() ? s.name : "Site " + s.id).slice(0, 80),
        about: typeof s.about === "string" ? s.about.slice(0, 240) : "",
        lat: num(s.lat), lon: num(s.lon), reporting: s.reporting === true, series, pictures,
        first: series[0].d, last: series[series.length - 1].d, readings: series.reduce((a, r) => a + r.n, 0),
      });
    }
    return { whole: j.whole === true, backTo: isoDay(j.back_to), sites };
  }

  // ---------------- asking ----------------
  let base = "", record = null, chosen = null, failed = 0, timer = 0, lastText = "", charts = [];
  async function load() {
    clearTimeout(timer);
    try {
      if (!base) base = await relayBase();
      const r = await fetch(base + "water/record", { cache: "no-cache" });
      if (!r.ok) throw new Error("status " + r.status);
      const text = await r.text();
      failed = 0;
      if (text !== lastText) { record = tidy(JSON.parse(text)); lastText = text; draw(); } else say();
    } catch { failed++; say(); }
    timer = setTimeout(load, record && record.whole && !failed ? LATER_MS : SOON_MS);
  }
  function say() {
    let text;
    if (!record) text = failed ? "The relay did not answer, so there is nothing to show yet. It is asked again every few seconds." : "Asking the relay for the record…";
    else if (failed) text = "The relay is not answering now. This is what it last sent.";
    else if (!record.whole) text = record.sites.length && record.backTo != null
      ? `The relay is still reading the record: back to ${full(record.backTo)} so far. The page fills in by itself.`
      : "The relay has just begun to read the record. The page fills in by itself.";
    else if (!record.sites.length) text = "The record is empty now.";
    else text = `${record.sites.length} ${record.sites.length === 1 ? "site" : "sites"}, ${count(record.sites.reduce((a, s) => a + s.readings, 0))} readings. Pick a site on the map or in the list.`;
    statusEl.textContent = text;
  }

  // ---------------- the list and the map ----------------
  function byDefault() {
    const m = /^#site-(\d{1,9})$/.exec(location.hash);
    if (m && record.sites.some(s => s.id === +m[1])) return +m[1];
    const live = record.sites.find(s => s.reporting);
    if (live) return live.id;
    return record.sites.slice().sort((a, b) => b.last - a.last || b.series.length - a.series.length)[0].id;
  }
  function choose(id) {
    if (!record || !record.sites.some(s => s.id === id)) return;
    chosen = id;
    try { history.replaceState(null, "", "#site-" + id); } catch { /* a page opened as a file */ }
    drawList(); drawMap(); drawSite();
  }
  const spanWords = s => (monthYear(s.first) === monthYear(s.last) ? monthYear(s.first) : `${monthYear(s.first)} to ${monthYear(s.last)}`);
  const box = map ? { s: +map.dataset.south, w: +map.dataset.west, n: +map.dataset.north, e: +map.dataset.east, W: +map.dataset.w, H: +map.dataset.h } : null;
  function place(s) {
    if (!box || !dots || s.lat == null || s.lon == null) return null;
    const x = (s.lon - box.w) / (box.e - box.w) * box.W, y = (box.n - s.lat) / (box.n - box.s) * box.H;
    return x >= 0 && x <= box.W && y >= 0 && y <= box.H ? [x, y] : null;
  }
  function drawList() {
    listEl.replaceChildren(...record.sites.map(s => {
      const li = el("li"), b = el("button");
      b.type = "button";
      b.dataset.id = s.id;
      b.setAttribute("aria-pressed", s.id === chosen ? "true" : "false");
      const name = el("span", "n", s.name);
      b.append(name);
      if (s.reporting) b.append(el("span", "badge", "reporting now"));
      b.append(el("span", "s", `${spanWords(s)} · ${count(s.series.length)} ${s.series.length === 1 ? "day" : "days"}${place(s) ? "" : " · not on this map"}`));
      b.addEventListener("click", () => choose(s.id));
      li.append(b);
      return li;
    }));
  }
  function drawMap() {
    if (!dots) return;
    const order = record.sites.filter(s => s.id !== chosen).concat(record.sites.filter(s => s.id === chosen));   // the chosen one on top
    dots.replaceChildren(...order.map(s => {
      const at = place(s);
      if (!at) return null;
      const on = s.id === chosen;
      const g = svg("g", { class: "site" + (on ? " chosen" : "") + (s.reporting ? " reporting" : ""), tabindex: "0", role: "button",
                           "aria-label": s.name + (s.reporting ? ", reporting now" : ""), "aria-pressed": on ? "true" : "false", "data-id": s.id });
      g.append(svg("title", {}, s.name), svg("circle", { class: "hit", cx: at[0], cy: at[1], r: 34 }));
      if (s.reporting) g.append(svg("circle", { class: "ring", cx: at[0], cy: at[1], r: on ? 30 : 25 }));
      g.append(svg("circle", { class: "dot", cx: at[0], cy: at[1], r: on ? 18 : 13 }));
      if (on) {
        const left = at[0] > box.W * 0.55;
        g.append(svg("text", { class: "label", x: at[0] + (left ? -30 : 30), y: at[1] + 12, "text-anchor": left ? "end" : "start" }, s.name));
      }
      g.addEventListener("click", () => choose(s.id));
      g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(s.id); const again = dots.querySelector(`[data-id="${s.id}"]`); if (again) again.focus(); } });
      return g;
    }).filter(Boolean));
  }

  // ---------------- one chart: a day's value as a line, its lowest to highest as a band ----------------
  function nice(lo, hi) {                              // a scale of round numbers with at most five steps
    if (!(hi > lo)) { lo -= 0.5; hi += 0.5; }
    for (let p = Math.pow(10, Math.floor(Math.log10((hi - lo) / 5))); ; p *= 10) {
      for (const m of [1, 2, 5]) {
        const step = m * p, a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
        if ((b - a) / step <= 5.001) return { lo: a, hi: b, step };
      }
    }
  }
  function monthTicks(d0, d1, most) {
    if (d1 - d0 <= 45) {
      const out = [];
      for (let d = d0; d <= d1; d += 7) out.push([d, fmt(d, { day: "numeric", month: "short" })]);
      return out;
    }
    const firsts = [], a = new Date(d0 * DAY_MS);
    for (let y = a.getUTCFullYear(), m = a.getUTCMonth(); ; m++) {
      if (m > 11) { m = 0; y++; }
      const d = Date.UTC(y, m, 1) / DAY_MS;
      if (d > d1) break;
      if (d >= d0) firsts.push([d, y, m]);
    }
    const every = [1, 2, 3, 6, 12].find(k => firsts.filter(f => f[2] % k === 0).length <= most) || 12;
    const kept = firsts.filter(f => f[2] % every === 0);
    return kept.map((f, i) => [f[0], f[2] === 0 || i === 0 ? monthYear(f[0]) : fmt(f[0], { month: "short" })]);
  }
  function chart(parent, o) {
    const wrap = el("div", "wr-chart");
    wrap.append(el("h3", "", o.title));
    parent.append(wrap);
    if (!o.rows.length) { wrap.append(el("p", "none", o.none)); return; }
    wrap.append(el("p", "how", o.how));
    const plot = el("div", "wr-plot"), tip = el("div", "tip");
    plot.tabIndex = 0;
    plot.setAttribute("role", "img");
    plot.setAttribute("aria-label", o.label);
    tip.hidden = true;
    wrap.append(plot);
    const rows = o.rows;
    const render = () => {
      const W = Math.max(240, Math.round(plot.clientWidth)), H = 200, L = 38, R = 12, T = 14, B = 24;
      const d0 = o.first, d1 = Math.max(o.last, o.first + 13);
      const x = d => L + (d - d0) / (d1 - d0) * (W - L - R);
      const sc = nice(o.zero ? 0 : Math.min(...rows.map(r => (r.lo != null ? r.lo : r.v))), Math.max(...rows.map(r => (r.hi != null ? r.hi : r.v))));
      const y = v => T + (sc.hi - v) / (sc.hi - sc.lo) * (H - T - B);
      const P = v => Math.round(v * 10) / 10;
      const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
      for (let v = sc.lo; v <= sc.hi + sc.step / 2; v += sc.step) {
        s.append(svg("line", { class: "grid", x1: L, x2: W - R, y1: P(y(v)), y2: P(y(v)) }),
                 svg("text", { class: "axis", x: L - 6, y: P(y(v)) + 4, "text-anchor": "end" }, sc.step < 1 ? v.toFixed(1) : String(Math.round(v))));
      }
      for (const [d, words] of monthTicks(d0, d1, Math.max(2, Math.floor((W - L - R) / 76)))) {
        const px = x(d);
        s.append(svg("line", { class: "grid", x1: P(px), x2: P(px), y1: H - B, y2: H - B + 4 }),
                 svg("text", { class: "axis", x: P(px), y: H - 6, "text-anchor": px - L < 22 ? "start" : W - R - px < 22 ? "end" : "middle" }, words));
      }
      const runs = [];                                     // days one after another make a line; a gap breaks it
      for (const r of rows) { const last = runs[runs.length - 1]; if (last && r.d - last[last.length - 1].d === 1) last.push(r); else runs.push([r]); }
      for (const run of runs) {
        if (o.band && run.every(r => r.lo != null && r.hi != null)) {
          if (run.length > 1) s.append(svg("path", { class: "band", d: "M" + run.map(r => `${P(x(r.d))} ${P(y(r.hi))}`).join("L") + "L" + run.slice().reverse().map(r => `${P(x(r.d))} ${P(y(r.lo))}`).join("L") + "Z" }));
          else s.append(svg("line", { class: "stem", x1: P(x(run[0].d)), x2: P(x(run[0].d)), y1: P(y(run[0].hi)), y2: P(y(run[0].lo)) }));
        }
      }
      for (const run of runs) {
        if (run.length > 1) s.append(svg("path", { class: "line", d: "M" + run.map(r => `${P(x(r.d))} ${P(y(r.v))}`).join("L") }));
        else s.append(svg("circle", { class: "lone", cx: P(x(run[0].d)), cy: P(y(run[0].v)), r: 1.75 }));
      }
      const rule = svg("line", { class: "rule", y1: T, y2: H - B }), pick = svg("circle", { class: "pick", r: 4.5 });
      rule.style.display = pick.style.display = "none";
      s.append(rule, pick);
      plot.replaceChildren(s, tip);
      let at = -1;
      const hide = () => { at = -1; rule.style.display = pick.style.display = "none"; tip.hidden = true; };
      const show = i => {
        at = Math.max(0, Math.min(rows.length - 1, i));
        const r = rows[at], px = x(r.d);
        rule.setAttribute("x1", P(px)); rule.setAttribute("x2", P(px));
        pick.setAttribute("cx", P(px)); pick.setAttribute("cy", P(y(r.v)));
        rule.style.display = pick.style.display = "";
        tip.textContent = o.words(r);
        tip.hidden = false;
        const half = tip.offsetWidth / 2;
        tip.style.left = Math.max(half, Math.min(W - half, px)) + "px";
      };
      plot.onpointermove = e => {
        const px = e.clientX - plot.getBoundingClientRect().left;
        let best = 0;
        for (let i = 1; i < rows.length; i++) if (Math.abs(x(rows[i].d) - px) < Math.abs(x(rows[best].d) - px)) best = i;
        show(best);
      };
      plot.onpointerleave = () => { if (document.activeElement !== plot) hide(); };
      plot.onfocus = () => { if (at < 0) show(rows.length - 1); };
      plot.onblur = hide;
      plot.onkeydown = e => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show((at < 0 ? rows.length - 1 : at) + (e.key === "ArrowLeft" ? -1 : 1)); }
        else if (e.key === "Home") { e.preventDefault(); show(0); }
        else if (e.key === "End") { e.preventDefault(); show(rows.length - 1); }
        else if (e.key === "Escape") hide();
      };
    };
    charts.push(render);
    render();
  }

  // ---------------- the chosen site ----------------
  function drawSite() {
    const s = record.sites.find(x => x.id === chosen);
    charts = [];
    if (!s) { panel.hidden = true; return; }
    panel.hidden = false;
    panel.replaceChildren();
    panel.dataset.id = s.id;
    const h = el("h2", "", s.name);
    if (s.reporting) h.append(el("span", "badge", "reporting now"));
    panel.append(h);
    if (s.about) { const p = el("p", "about"); p.append(el("span", "by", "Digital Waters: "), document.createTextNode(s.about)); panel.append(p); }
    panel.append(el("p", "facts", `${s.first === s.last ? full(s.first) : `${full(s.first)} to ${full(s.last)}`} · ${count(s.series.length)} ${s.series.length === 1 ? "day" : "days"} with readings · ${count(s.readings)} readings`));

    const temps = s.series.filter(r => r.t != null).map(r => ({ d: r.d, v: r.t, lo: r.lo, hi: r.hi, n: r.n }));
    const turbs = s.series.filter(r => r.turb != null).map(r => ({ d: r.d, v: r.turb, n: r.n }));
    chart(panel, {
      title: "Water temperature, °C", how: "Each day’s median, with that day’s lowest and highest.", none: "No temperature readings at this site.",
      rows: temps, band: true, zero: false, first: s.first, last: s.last,
      label: temps.length ? `Water temperature at ${s.name}, by day, ${full(s.first)} to ${full(s.last)}: daily medians from ${Math.min(...temps.map(r => r.v)).toFixed(1)} to ${Math.max(...temps.map(r => r.v)).toFixed(1)} °C. The table below has every day.` : "",
      words: r => `${full(r.d)} · ${r.v.toFixed(1)} °C${r.lo != null && r.hi != null ? ` (${r.lo.toFixed(1)} to ${r.hi.toFixed(1)})` : ""} · ${count(r.n)} ${r.n === 1 ? "reading" : "readings"}`,
    });
    chart(panel, {
      title: "Turbidity, estimated, NTU", how: "Each day’s median of Digital Waters’ estimate. Not a calibrated sensor.", none: record.whole ? "Digital Waters gives no turbidity estimate for this site." : "No turbidity estimate in the days read so far.",
      rows: turbs, band: false, zero: true, first: s.first, last: s.last,
      label: turbs.length ? `Estimated turbidity at ${s.name}, by day, ${full(s.first)} to ${full(s.last)}: daily medians from ${Math.round(Math.min(...turbs.map(r => r.v)))} to ${Math.round(Math.max(...turbs.map(r => r.v)))} NTU. The table below has every day.` : "",
      words: r => `${full(r.d)} · about ${Math.round(r.v)} NTU, estimated`,
    });

    if (s.pictures.length) {
      const sec = el("div", "wr-pictures"), row = el("div", "row");
      sec.append(el("h3", "", "Under water"), row);
      for (const p of s.pictures) {
        const f = el("figure"), img = new Image();
        img.loading = "lazy"; img.decoding = "async"; img.width = 540; img.height = 540;
        img.alt = `The sensor’s picture under water at ${s.name}, ${full(p.d)}`;
        img.addEventListener("error", () => f.remove());
        img.src = base + p.src;
        f.append(img, el("figcaption", "", full(p.d)));
        row.append(f);
      }
      panel.append(sec);
    }

    const table = el("details", "wr-table");
    table.append(el("summary", "", "Every day as a table"));
    table.addEventListener("toggle", () => {
      if (!table.open || table.querySelector("table")) return;
      const t = el("table"), head = el("tr"), body = el("tbody");
      for (const w of ["Day", "Readings", "Median °C", "Lowest", "Highest", "Turbidity, est., NTU"]) { const th = el("th", "", w); th.scope = "col"; head.append(th); }
      const one = v => (v == null ? "" : v.toFixed(1));
      for (const r of s.series.slice().reverse()) {
        const tr = el("tr");
        for (const w of [full(r.d), count(r.n), one(r.t), one(r.lo), one(r.hi), r.turb == null ? "" : String(Math.round(r.turb))]) tr.append(el("td", "", w));
        body.append(tr);
      }
      const th = el("thead"); th.append(head);
      t.append(th, body);
      const scroll = el("div", "scroll"); scroll.tabIndex = 0; scroll.append(t);
      table.append(scroll);
    });
    panel.append(table);
  }

  function draw() {
    say();
    if (!record || !record.sites.length) { listEl.replaceChildren(); if (dots) dots.replaceChildren(); panel.hidden = true; charts = []; return; }
    if (chosen == null || !record.sites.some(s => s.id === chosen)) chosen = byDefault();
    drawList(); drawMap(); drawSite();
  }

  let width = 0;
  if (window.ResizeObserver) new ResizeObserver(() => { const w = panel.clientWidth; if (w && w !== width) { width = w; for (const r of charts) r(); } }).observe(panel);
  addEventListener("hashchange", () => { const m = /^#site-(\d{1,9})$/.exec(location.hash); if (m && +m[1] !== chosen) choose(+m[1]); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
  load();
})();
