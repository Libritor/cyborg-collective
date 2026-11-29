// A person's papers, asked a question.
//
// A visitor types a question. The passages of the person's papers that bear on it are found (BM25, in the browser),
// and the sentences in them that carry the question are shown word for word, each with the paper and page it stands
// on: that part needs no model, and when no sentence carries the question the answer is that the papers do not say.
//
// Where the person's model is switched on (the box carries data-model, written by build_people.py from the roster),
// the question and those passages are also sent to one endpoint, which has a model write a short answer in the
// person's voice from the passages and from nothing else. Each sentence of that answer names a passage and gives the
// words in it that it rests on. The endpoint drops any sentence whose words are not there before it replies, and
// this page checks every sentence again (check(), below) before showing it; what does not pass is left out and
// counted. The sentences from the papers stay under the answer, so a reader can always see what it stands on. If the
// endpoint is down, or has answered as much as it may that day, the page shows the papers' sentences and says so.
//
// The passages are people/<slug>/passages.json (open papers, CC BY 4.0; build_people.py writes the file). With no
// model switched on, nothing a visitor types leaves the page. With one, the question and the passages found for it
// go to that endpoint and nowhere else, and the page says so under the box.
//
// Used by the home page (a box per person in the People section) and by each person's page (people.js loads it).
// The search and the check have no page in them and are tested with node: test_quotes.mjs.
(function (root) {
  "use strict";

  var STOP = {};
  ("a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing down during each " +
   "few for from further had has have having he her here hers him his how i if in into is it its just me more most my no nor not now of off on once only or other our " +
   "out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when " +
   "where which while who whom why will with would you your yours tell say says said think thinks know written wrote write paper papers work works research " +
   "describe explain mean means meant please kind give gave").split(" ").forEach(function (w) { STOP[w] = 1; });

  function fold(text) {            // the letters a PDF joins into one sign, apart again; quotation marks and dashes plain
    return String(text || "").replace(/ﬀ/g, "ff").replace(/ﬁ/g, "fi").replace(/ﬂ/g, "fl").replace(/ﬃ/g, "ffi").replace(/ﬄ/g, "ffl")
      .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/­/g, "");
  }
  function stem(w) {               // light: plurals and the commonest endings, so "recordings" finds "record"
    if (w.length > 5 && /ings$/.test(w)) return w.slice(0, -4);
    if (w.length > 5 && /ing$/.test(w)) return w.slice(0, -3);
    if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + "y";
    if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && /s$/.test(w) && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
    if (w.length > 4 && /ed$/.test(w)) return w.slice(0, -2);
    return w;
  }
  function terms(text, keepStop) {
    // letters with full stops between them are one word: "S.W.I.M." is found as "swim", "E.E.G." as "eeg"
    var out = [], m, rx = /[a-z0-9]+(?:-[a-z0-9]+)*/g,
        s = fold(text).replace(/\b(?:[A-Za-z]\.){2,}(?:[A-Za-z]\b)?/g, function (x) { return x.replace(/\./g, "") + " "; }).toLowerCase();
    while ((m = rx.exec(s))) {
      var parts = m[0].indexOf("-") > 0 ? m[0].split("-").concat([m[0].replace(/-/g, "")]) : [m[0]];   // "state-of-float" is found as its words and whole
      for (var i = 0; i < parts.length; i++) {
        var w = parts[i];
        if (!w || (!keepStop && STOP[w]) || (w.length < 2 && !/\d/.test(w))) continue;
        out.push(stem(w));
      }
    }
    return out;
  }

  var ABBR = /(?:\b(?:Fig|Figs|Eq|Eqs|Sec|Ref|Refs|Dr|Prof|Mr|Ms|vs|etc|al|approx|No|Vol|pp|e\.g|i\.e|cf|ca|St)\.)$/i;
  function sentences(text) {       // the sentences of a passage; one never runs across a paragraph's end
    var out = [];
    String(text || "").split(/\n\s*\n/).forEach(function (para) { Array.prototype.push.apply(out, sentencesOf(para.replace(/\s+/g, " ").trim())); });
    return out;
  }
  function sentencesOf(text) {     // [{text, a, z}] of one paragraph
    var s = String(text || ""), out = [], start = 0, rx = /[.!?]["')\]]?(?=\s+(?:["'(\[]?[A-Z0-9]))/g, m;
    while ((m = rx.exec(s))) {
      var end = m.index + m[0].length, piece = s.slice(start, end);
      if (ABBR.test(piece.replace(/["')\]]$/, "")) || /\b[A-Z]\.$/.test(piece)) continue;      // "Fig. 3", "S. Mann": not an end
      out.push({ text: piece.trim(), a: start, z: end });
      start = end;
    }
    if (start < s.length && s.slice(start).trim()) out.push({ text: s.slice(start).trim(), a: start, z: s.length });
    return out;
  }
  function readable(t) {           // a sentence worth quoting: prose, not a reference, a caption, a byline or a formula
    if (t.length < 55 || t.length > 430) return false;
    var letters = (t.match(/[A-Za-z]/g) || []).length;
    if (letters / t.length < 0.72) return false;
    if (/^(?:Fig(?:ure)?\.?|Table|TABLE|Algorithm|Index Terms|Keywords|Abstract)\b/.test(t)) return false;
    if (/@|https?:\/\/|\bdoi\b|\barXiv\b|\bvol\.|\bpp\.|\bet al\.,? \d{4}|\bProc(?:eedings)?\.? of\b|\bIEEE (?:Trans|Int|Conf)|University of [A-Z][a-z]+,? [A-Z][a-z]+, (?:Canada|USA)/.test(t)) return false;
    if (/^\[?\d+\]?\s+[A-Z]\.\s/.test(t) || /^\[\d+\]/.test(t)) return false;                 // a numbered reference
    if ((t.match(/\[\d+(?:[-,\s]+\d+)*\]/g) || []).length > 3) return false;                  // a run of citations
    if (!/[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{2,}/.test(t)) return false;                           // three plain words in a row
    if (!/[.!?]["')\]]?$/.test(t)) return false;                                              // cut off (a column's end)
    if (!/^["'(]?[A-Z0-9]/.test(t)) return false;                                             // starts mid-sentence
    if (/^See\b|^Note that Fig|^As (?:shown|seen) in (?:Fig|Table)/.test(t)) return false;         // points at a picture this page does not have
    if (/\backnowledg|\bthank(?:s|ful)?\b|\bfunded by\b|\bgrant (?:no|number)\b/i.test(t)) return false;  // thanks, not a statement
    // a caption or a heading has no verb in it; a sentence that says something nearly always has one of these
    if (!/\b(?:is|are|was|were|be|been|has|have|had|can|could|will|would|may|might|must|should|do|does|did|we|it|they|this|that|these|which|who)\b/i.test(t)) return false;
    // prose has small words in it; the labels of a diagram, run together by the PDF, have almost none
    var all = fold(t).toLowerCase().match(/[a-z]+/g) || [], small = 0;
    all.forEach(function (w) { if (STOP[w]) small++; });
    if (all.length < 8 || small / all.length < 0.2) return false;
    return true;
  }

  function build(data) {           // an index over one person's passages
    var rows = (data && data.passages) || [], df = {}, docs = [], total = 0;
    rows.forEach(function (p) {
      var tf = {}, t = terms(p.text).concat(terms(p.title), terms(p.title));     // the title counts twice
      t.forEach(function (w) { tf[w] = (tf[w] || 0) + 1; });
      Object.keys(tf).forEach(function (w) { df[w] = (df[w] || 0) + 1; });
      docs.push({ tf: tf, n: t.length, p: p });
      total += t.length;
    });
    return { docs: docs, df: df, n: docs.length, avg: total / Math.max(1, docs.length), person: data.person, name: data.name, short: data.short };
  }
  function idf(ix, w) { var d = ix.df[w] || 0; return Math.log(1 + (ix.n - d + 0.5) / (d + 0.5)); }

  var SELF = /\b(?:are|r) (?:you|u) (?:a |an |the |really |actually )*(?:ai|a\.i|bot|robot|human|person|real|program|model|machine|alive|him|her|them)\b|\bwho (?:are|r) (?:you|u)\b|\bwhat are you\b|\bam i (?:talking|speaking|chatting) (?:to|with)\b|\bhow do you work\b|\bare you (?:[a-z]+ ){0,3}(?:himself|herself|themself)\b/i;

  function answer(ix, question) {
    var q = fold(question).replace(/\s+/g, " ").trim().slice(0, 400);
    var name = ix.name || "this person", short = ix.short || name;
    if (q.length < 3) return { tier: "error", say: "Ask a question in a few words." };
    if (SELF.test(q) || new RegExp("\\bare you " + short.toLowerCase() + "\\b", "i").test(q))
      return { tier: "disclosure", say: "This is not " + name + ". It is a search of the papers " + short + " published: it answers only by quoting sentences from them, word for word, and when they do not say, it says so. No model writes anything here." };
    var qt = terms(q).filter(function (w, i, a) { return a.indexOf(w) === i; });
    // the person's own name in a question is no clue to which passage is meant
    var own = terms(name);
    var core = qt.filter(function (w) { return own.indexOf(w) < 0; });
    if (!core.length) core = qt;
    if (!core.length) return { tier: "refused", say: refusal(short), near: [] };
    var weight = {}, sum = 0;
    core.forEach(function (w) { weight[w] = idf(ix, w); sum += weight[w]; });
    var known = core.filter(function (w) { return ix.df[w]; });
    if (!known.length) return { tier: "refused", say: refusal(short), near: [] };
    var asksWhat = /^\s*(?:so\s+|and\s+)?(?:what|who)(?:'s|\s+(?:is|are|was|were))\b/i.test(q);
    function firstAt(list, wanted) { for (var i = 0; i < list.length; i++) if (wanted.indexOf(list[i]) >= 0) return i; return 99; }
    // passages by BM25
    var k1 = 1.4, b = 0.75, scored = [];
    ix.docs.forEach(function (d) {
      var s = 0;
      core.forEach(function (w) { var f = d.tf[w] || 0; if (f) s += weight[w] * f * (k1 + 1) / (f + k1 * (1 - b + b * d.n / ix.avg)); });
      if (s > 0) scored.push({ s: s, d: d });
    });
    scored.sort(function (x, y) { return y.s - x.s; });
    var top = scored.slice(0, 10), best = top.length ? top[0].s : 0, picks = [];
    top.forEach(function (hit) {
      sentences(fold(hit.d.p.text)).forEach(function (st) {
        if (!readable(st.text)) return;
        var have = {}, st_terms = terms(st.text);
        st_terms.forEach(function (w) { have[w] = 1; });
        var got = 0, n = 0;
        core.forEach(function (w) { if (have[w]) { got += weight[w]; n++; } });
        if (!n) return;
        var cover = got / sum;                                             // how much of the question the sentence carries
        var defines = /\b(?:is|are) (?:a|an|the|our)\b|\bwe (?:present|introduce|propose|describe|built|build|developed|develop|show|report)\b|\bthis (?:paper|work|study)\b/i.test(st.text) ? 0.12 : 0;
        // "what is X?" is best met by a sentence that begins by saying what X is
        if (asksWhat && n === core.length && /^.{0,70}?\b(?:is|are|was|refers to|stands for)\b/i.test(st.text) && firstAt(st_terms, core) <= 6) defines += 0.3;
        picks.push({ score: cover + 0.25 * hit.s / best + defines - Math.max(0, st.text.length - 300) / 1500, cover: cover, n: n, text: st.text, p: hit.d.p });
      });
    });
    // a sentence must carry enough of the question: every word of a short one, most of the weight of a long one
    var need = core.length <= 2 ? 0.999 : 0.5;
    picks.sort(function (x, y) { return y.score - x.score; });
    var good = picks.filter(function (x) { return x.cover >= need || (x.cover >= 0.34 && x.n >= 2); });
    good.sort(function (x, y) { return y.score - x.score; });
    var shown = [], seen = [], stood = [];
    for (var i = 0; i < good.length && shown.length < 3; i++) {
      var g = good[i], set = terms(g.text), dup = false;
      for (var j = 0; j < seen.length; j++) {
        var inter = set.filter(function (w) { return seen[j].indexOf(w) >= 0; }).length;
        if (inter / Math.max(1, Math.min(set.length, seen[j].length)) > 0.6) { dup = true; break; }
      }
      if (dup) continue;
      if (shown.length && g.score < 0.62 * shown[0].score) break;        // far weaker than the first: leave it out
      seen.push(set);
      if (stood.indexOf(g.p) < 0) stood.push(g.p);
      shown.push({ text: g.text, tier: "quoted", source: { id: g.p.id, title: g.p.title, year: g.p.year, by: g.p.by, loc: g.p.loc, url: g.p.url }, passage: fold(g.p.text) });
    }
    var near = [];
    top.forEach(function (hit) { if (near.length < 3 && !near.some(function (n) { return n.title === hit.d.p.title; })) near.push({ title: hit.d.p.title, year: hit.d.p.year, url: hit.d.p.url, loc: hit.d.p.loc }); });
    if (!shown.length) return { tier: "refused", say: refusal(short), near: near };
    // the passages a model may be handed with the question: the ones the quoted sentences stand in, then the next best
    top.forEach(function (hit) { if (stood.length < 5 && stood.indexOf(hit.d.p) < 0) stood.push(hit.d.p); });
    var passages = stood.slice(0, 5).map(function (x) { return { id: x.id, title: x.title, year: x.year, by: x.by, loc: x.loc, url: x.url, text: x.text }; });
    return { tier: "quoted", question: q, sentences: shown, near: near, passages: passages };
  }
  function refusal(short) { return short + "'s papers, as far as this page has read them, do not say. Nothing is guessed in " + short + "'s name."; }

  // What a model sent back, held to the passages it was given. A sentence is kept only if it names one of those
  // passages and the words it gives as support are in that passage, and only if anything it puts in quotation marks
  // is in a passage word for word. The endpoint checks the same before it replies; this is the page checking again,
  // so that nothing is shown under a person's name on the endpoint's word alone.
  function norm(t) { return fold(t).replace(/[\u2013\u2014]/g, "-").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase(); }
  function check(sentences, passages) {
    var texts = (passages || []).map(function (x) { return norm(x.text); }), all = texts.join(" "), kept = [];
    (Array.isArray(sentences) ? sentences : []).forEach(function (st) {
      if (!st || typeof st.text !== "string" || typeof st.words !== "string") return;
      var n = Number(st.n), words = norm(st.words);
      if (!(n >= 1 && n <= texts.length) || n !== Math.floor(n) || words.length < 12 || texts[n - 1].indexOf(words) < 0) return;
      var quotes = fold(st.text).match(/"[^"]{3,}"/g) || [], bad = false;
      quotes.forEach(function (q) { if (all.indexOf(norm(q.slice(1, -1)).replace(/^[ .,;:]+|[ .,;:]+$/g, "")) < 0) bad = true; });
      if (bad) return;
      var src = passages[n - 1];
      kept.push({ text: st.text.replace(/\s+/g, " ").trim().slice(0, 600), tier: quotes.length ? "quoted" : "grounded", n: n,
                  words: st.words.replace(/\s+/g, " ").trim().slice(0, 500),
                  source: { id: src.id, title: src.title, year: src.year, by: src.by, loc: src.loc, url: src.url } });
    });
    return kept.slice(0, 5);
  }

  var api = { fold: fold, terms: terms, sentences: sentences, readable: readable, build: build, answer: answer, check: check };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.PersonQuotes = api;
  if (typeof document === "undefined") return;       // node, loading this file as a module: the search is all it needs

  // ------------------------------------------------------------------ the box on a page
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  api.mount = function (box, hooks) {
    if (!box || box.dataset.mounted || !window.fetch) return;
    box.dataset.mounted = "1";
    hooks = hooks || {};
    var name = box.dataset.name || "this person", short = box.dataset.short || name, url = box.dataset.passages;
    var model = /^https:\/\//.test(box.dataset.model || "") ? box.dataset.model : "";       // where the person's model answers, if it is on
    var index = null, loading = null;
    function load() {
      if (!loading) loading = fetch(url, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (d) { d.name = name; d.short = short; index = build(d); return index; });
      return loading;
    }
    box.appendChild(el("p", "model-label", model ? "a model of " + name + ", answering from " + short + "’s papers"
                                                    : "ask " + short + "’s papers · answered in their own sentences, word for word"));
    var form = el("form", "ask"), input = el("input"), button = el("button", null, "Ask");
    input.type = "text"; input.maxLength = 400; input.required = true;
    input.placeholder = "Ask what " + short + " has written about";
    input.setAttribute("aria-label", "A question for " + name + "'s papers");
    button.type = "submit";
    form.appendChild(input); form.appendChild(button);
    box.appendChild(form);
    var tries = (box.dataset.try || "").split("|").filter(Boolean);
    if (tries.length) {
      var row = el("p", "tries");
      row.appendChild(document.createTextNode("Try: "));
      tries.slice(0, 3).forEach(function (t) {
        var b = el("button", null, t);
        b.type = "button";
        b.addEventListener("click", function () { input.value = t; ask(t); });
        row.appendChild(b);
      });
      box.appendChild(row);
    }
    if (model) box.appendChild(el("p", "status sends", "A question is sent, with the passages of " + short + "’s papers found for it, to New Axiom AI, which writes the answer and keeps neither. Twenty answers a day for each visitor."));
    var answers = el("div", "answers");
    answers.setAttribute("aria-live", "polite");
    box.appendChild(answers);
    input.addEventListener("focus", function () { load().catch(function () {}); }, { once: true });

    function link(src) {
      var label = (src.title || "a paper") + (src.year ? " (" + src.year + ")" : "") + (src.loc ? ", " + src.loc : "");
      if (src.url && /^https:\/\//.test(src.url)) { var a = el("a", null, label); a.href = src.url; a.rel = "noopener"; a.target = "_blank"; return a; }
      return el("span", null, label);
    }
    function byLine(src) { return src.by && src.by !== "own" ? el("span", "status", " · " + src.by) : null; }
    function draw(question, r) {       // -> the place the model's answer will go, when one is asked for
      var art = el("article", "answer"), slot = null;
      art.appendChild(el("p", "asked", question));
      if (r.tier === "quoted") {
        if (model) {
          slot = el("div", "model-answer");
          slot.dataset.state = "waiting";
          slot.appendChild(el("p", "status waiting", "the model is reading the passages…"));
          art.appendChild(slot);
          art.appendChild(el("p", "from-papers", "From the papers themselves, word for word:"));
        }
        r.sentences.forEach(function (s) {
          var q = el("blockquote", "said quoted");
          q.appendChild(el("span", "tier tier-quoted", "quoted"));
          q.appendChild(document.createTextNode(" " + s.text + " "));
          var from = el("span", "from"), by = byLine(s.source);
          from.appendChild(link(s.source));
          if (by) from.appendChild(by);
          q.appendChild(from);
          art.appendChild(q);
        });
        art.appendChild(el("p", "status", "Sentences from the papers, word for word as the PDFs give them." + (model ? " No model wrote these." : " Nothing above was written by a model.")));
      } else {
        var p = el("p", "said " + r.tier);
        if (r.tier === "refused") p.appendChild(el("span", "tier tier-refused", "not in the papers"));
        p.appendChild(document.createTextNode(" " + (r.say || "No answer.")));
        art.appendChild(p);
        if (r.tier === "refused" && r.near && r.near.length) {
          var near = el("p", "status", "The nearest papers: ");
          r.near.forEach(function (n, i) { if (i) near.appendChild(document.createTextNode("; ")); near.appendChild(link(n)); });
          art.appendChild(near);
        }
      }
      answers.insertBefore(art, answers.firstChild);
      while (answers.children.length > 4) answers.removeChild(answers.lastChild);      // the last four stay on the page
      box.dataset.answered = String((Number(box.dataset.answered) || 0) + 1);
      return slot;
    }
    // The model's answer, put in its place above the papers' sentences: only what passes check(); otherwise words
    // that say plainly why there is none. data-state says which, for the page's test.
    function show(slot, status, j, r) {
      slot.textContent = "";
      var say = function (state, text) { slot.dataset.state = state; slot.appendChild(el("p", "status", text)); };
      if (status === 200 && j && j.tier === "answered") {
        var kept = check(j.sentences, r.passages);
        if (!kept.length) return say("dropped", "The model's answer did not hold up against the passages, so none of it is shown. The sentences below are from the papers themselves.");
        slot.appendChild(el("p", "model-label", "a model of " + name + ", answering from " + short + "’s papers"));
        kept.forEach(function (s) {
          var p = el("p", "said " + s.tier), from = el("span", "from"), by = byLine(s.source), rest = el("details", "rests");
          p.appendChild(el("span", "tier tier-" + s.tier, s.tier));
          p.appendChild(document.createTextNode(" " + s.text + " "));
          from.appendChild(link(s.source));
          if (by) from.appendChild(by);
          p.appendChild(from);
          rest.appendChild(el("summary", null, "the words it rests on"));
          rest.appendChild(el("blockquote", null, s.words));
          p.appendChild(rest);
          slot.appendChild(p);
        });
        var out = ((Array.isArray(j.sentences) ? j.sentences.length : 0) - kept.length) + (Number(j.left_out) || 0) + (Number(j.misquoted) || 0);
        slot.dataset.state = "answered";
        slot.dataset.kept = String(kept.length);
        slot.appendChild(el("p", "status", "Written by a model (New Axiom AI) from the passages found for this question, in " + short + "’s voice. It is not " + short + ". Every sentence above was checked against the passage it cites, where it was written and again on this page"
          + (out > 0 ? "; " + out + " sentence" + (out === 1 ? "" : "s") + " that did not pass " + (out === 1 ? "was" : "were") + " left out" : "") + "."));
        return;
      }
      if (status === 200 && j && j.tier === "disclosure") return say("disclosure", j.say || ("This is a model of " + name + ", not " + name + "."));
      if (status === 200 && j && j.tier === "refused") return say("refused", "The model found no answer to that in these passages. The sentences below are the nearest the papers come.");
      if (status === 429) return say("capped", (j && j.why === "total" ? "The model has answered as much as it may today." : "That is as many answers as one visitor may have from the model in a day.") + " The sentences below are from the papers themselves.");
      say("unreachable", "The model could not be reached just now. The sentences below are from the papers themselves.");
    }
    function askModel(slot, r) {
      var ctl = window.AbortController ? new AbortController() : null, timer = setTimeout(function () { if (ctl) ctl.abort(); }, 45000);
      return fetch(model, { method: "POST", mode: "cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: ctl ? ctl.signal : undefined,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name, short: short, question: r.question,
          passages: r.passages.map(function (x) { return { title: x.title, year: x.year, loc: x.loc, by: x.by, text: x.text }; }) }) })
        .then(function (res) { return res.json().then(function (j) { return { status: res.status, j: j }; }, function () { return { status: res.status, j: null }; }); })
        .then(function (got) { clearTimeout(timer); show(slot, got.status, got.j, r); },
              function () { clearTimeout(timer); show(slot, 0, null, r); });
    }
    function ask(question) {
      question = String(question || "").trim();
      if (question.length < 3 || button.disabled) return;
      button.disabled = true; button.textContent = "reading…";
      if (hooks.speak) hooks.speak(true);
      load().then(function (ix) {
        var r = answer(ix, question), slot = draw(question, r);
        input.value = "";
        if (slot) return askModel(slot, r);
      }).catch(function () { draw(question, { tier: "error", say: "The papers could not be read just now." }); })
        .then(function () { button.disabled = false; button.textContent = "Ask"; if (hooks.speak) setTimeout(function () { hooks.speak(false); }, 2500); });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); ask(input.value); });
    box.hidden = false;
    api.last = { ask: ask, box: box };
  };

  // on the home page every box is mounted as it comes; a person's page mounts its own (people.js), with the dots
  function auto() { Array.prototype.forEach.call(document.querySelectorAll(".quote-box[data-passages][data-auto]"), function (b) { api.mount(b); }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto); else auto();
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
