// A chat with a model of a person, made from the person's papers.
//
// A visitor writes something. The passages of the person's papers that bear on it are found here, in the browser
// (gather(), BM25), and sent with it to one endpoint, together with notes and samples of how the person writes and
// the last turns of this chat. A model there writes a reply in the person's way of writing. What comes back is the
// reply as sentences, and beside each sentence the passage and the words in it that it rests on. The page shows the
// reply as ordinary paragraphs with small numbers in them, and the sources those numbers stand for underneath.
//
// Which sentences are shown is decided by rules in code, by the endpoint and then again here (judge()):
//   * a sentence that STATES something needs a source whose words really are in the passage it names, and may hold
//     no number (or amount in words), name or quotation that is not in what it draws on;
//   * a sentence that states nothing (a greeting, a question back, "the papers here don't go into that") needs no
//     source, but must be short and tell nothing of the person: no opinion, feeling, memory, plan or advice;
//   * no sentence may give an address or a telephone number.
// What does not pass is left out and counted. Both sides are held to the same cases (judge_cases.json).
//
// The chat does not start empty: it opens with a reply by the same model, a hello and what the person's papers are
// about, in the person's way of writing. That reply was written ahead of time (collective/people/first_reply.py),
// read, and is kept with the page (people/<slug>/first.json: the words it was written to, the passages it was given,
// what came back, the day). Showing it sends nothing to anyone. It is held to the passages again here, by the same
// rules as any reply, and shown as the model's, with the day it was written; what no longer holds is not shown.
//
// "Are you an AI?" is answered here and never by a model. If the endpoint is down, or has answered as much as it may
// that day, the sentences of the papers that bear on the question are shown instead, word for word (answer()), and
// the page says why. A box without data-model (the person's model is off) always does that, and sends nothing.
//
// The passages and the notes on the person's writing are people/<slug>/passages.json (open papers, CC BY 4.0;
// build_people.py writes the file). Nothing is kept: the chat lives in this page until it is closed.
//
// Used by the home page (a box per person in the People section) and by each person's page (people.js loads it).
// Everything up to "the box on a page" has no page in it and is tested with node: test_quotes.mjs.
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
    var voice = (data && data.voice) || {};
    return { docs: docs, df: df, n: docs.length, avg: total / Math.max(1, docs.length), person: data.person, name: data.name, short: data.short,
             voice: { notes: voice.notes || [], samples: voice.samples || [], from: voice.from || "" }, intro: (data && data.intro) || [] };
  }
  function idf(ix, w) { var d = ix.df[w] || 0; return Math.log(1 + (ix.n - d + 0.5) / (d + 0.5)); }
  function rank(ix, words) {       // the passages by how well they carry these words (BM25), best first
    var k1 = 1.4, b = 0.75, scored = [];
    ix.docs.forEach(function (d) {
      var s = 0;
      words.forEach(function (w) { var f = d.tf[w] || 0; if (f) s += idf(ix, w) * f * (k1 + 1) / (f + k1 * (1 - b + b * d.n / ix.avg)); });
      if (s > 0) scored.push({ s: s, d: d });
    });
    return scored.sort(function (x, y) { return y.s - x.s; });
  }
  function once(list) { return list.filter(function (w, i, a) { return a.indexOf(w) === i; }); }
  function prose(d) {              // a passage with at least one whole sentence in it (not a list of references or of authors)
    if (d.prose === undefined) d.prose = sentences(fold(d.p.text)).some(function (st) { return readable(st.text); });
    return d.prose;
  }

  var HELLO = /^\W*(?:(?:hi|hello|hey|hiya|greetings|howdy|yo|good (?:morning|afternoon|evening|day)|how are you|how's it going|what's up|nice to meet you|there|today|everyone|prof(?:essor)?|thanks|thank you|steve|alexander|alex|michel)\W*)+$/i;
  // The passages a reply may draw on: the ones that carry the visitor's words best. Where there is little to go on
  // ("Why?", "Tell me more"), what the visitor wrote before counts too; where there is nothing ("Hello"), the
  // opening passages of the person's own papers, so that there is something to talk about.
  // A message that names no subject of its own and only points at what was just said: "Why?", "Tell me more", "the
  // first one". In a chat it is answered from the passages the reply before it was written from (the box keeps them).
  function pointing(ix, question) {
    if (HELLO.test(question)) return false;
    var own = terms(ix.name || "");
    return !once(terms(question || "")).some(function (w) { return own.indexOf(w) < 0 && ix.df[w] && !POINTS[w]; });
  }
  // words that point at something said before and name no subject themselves ("the first one", "that part", "go on")
  var POINTS = {};
  terms("first second third one ones last latter former part bit thing things hear heard like want go ahead on sure yes ok okay interested interesting sounds both either each all").concat(
    ["one", "on", "both", "each", "all", "last", "go", "like", "want", "yes", "ok", "okay", "sure"]).forEach(function (w) { POINTS[w] = 1; });
  function gather(ix, question, before) {
    var own = terms(ix.name || ""), fresh = function (t) { return once(terms(t || "")).filter(function (w) { return own.indexOf(w) < 0 && ix.df[w]; }); };
    var words = HELLO.test(question) ? [] : fresh(question), out = [];       // ("hi" is also HI, humanistic intelligence)
    if (words.length < 2 && before && !HELLO.test(question)) words = once(words.concat(fresh(before)));
    rank(ix, words).some(function (hit) { if (prose(hit.d)) out.push(hit.d.p); return out.length >= 6; });
    ix.intro.some(function (id) {
      if (out.length >= 4) return true;
      ix.docs.forEach(function (d) { if (d.p.id === id && out.indexOf(d.p) < 0) out.push(d.p); });
      return false;
    });
    return out;
  }

  var SELF = /\b(?:are|r) (?:you|u) (?:a |an |the |really |actually )*(?:ai|a\.i|bot|robot|human|person|real|program|model|machine|alive|him|her|them)\b|\bwho (?:are|r) (?:you|u)\b|\bwhat are you\b|\bam i (?:talking|speaking|chatting) (?:to|with)\b|\bhow do you work\b|\bare you (?:[a-z]+ ){0,3}(?:himself|herself|themself)\b/i;

  function asksSelf(ix, q) {       // "are you an AI?", "who are you?", "are you really Ada?"
    var plain = function (t) { return String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim(); };
    return SELF.test(q) || [ix.short, ix.name].some(function (n) { return n && new RegExp("\\bare you (?:the )?(?:real |really |actually )?" + plain(n) + "\\b").test(plain(q)); });
  }
  function answer(ix, question) {
    var q = fold(question).replace(/\s+/g, " ").trim().slice(0, 400);
    var name = ix.name || "this person", short = ix.short || name;
    if (q.length < 3) return { tier: "error", say: "Ask a question in a few words." };
    if (asksSelf(ix, q))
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
    var top = rank(ix, core).slice(0, 10), best = top.length ? top[0].s : 0, picks = [];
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
    var shown = [], seen = [];
    for (var i = 0; i < good.length && shown.length < 3; i++) {
      var g = good[i], set = terms(g.text), dup = false;
      for (var j = 0; j < seen.length; j++) {
        var inter = set.filter(function (w) { return seen[j].indexOf(w) >= 0; }).length;
        if (inter / Math.max(1, Math.min(set.length, seen[j].length)) > 0.6) { dup = true; break; }
      }
      if (dup) continue;
      if (shown.length && g.score < 0.62 * shown[0].score) break;        // far weaker than the first: leave it out
      seen.push(set);
      shown.push({ text: g.text, tier: "quoted", source: { id: g.p.id, title: g.p.title, year: g.p.year, by: g.p.by, loc: g.p.loc, url: g.p.url }, passage: fold(g.p.text) });
    }
    var near = [];
    top.forEach(function (hit) { if (near.length < 3 && !near.some(function (n) { return n.title === hit.d.p.title; })) near.push({ title: hit.d.p.title, year: hit.d.p.year, url: hit.d.p.url, loc: hit.d.p.loc }); });
    if (!shown.length) return { tier: "refused", say: refusal(short), near: near };
    return { tier: "quoted", question: q, sentences: shown, near: near };
  }
  function refusal(short) { return short + "'s papers, as far as this page has read them, do not say. Nothing is guessed in " + short + "'s name."; }

  // ------------------------------------------------------------------ which sentences of a reply are shown
  // The same rules as judge() in the endpoint (New Axiom, grounded.py), applied again to what came back: nothing is
  // shown under a person's name on the endpoint's word alone. Both are tested with judge_cases.json.
  var MOST = 9, TALK_MOST = 3, TALK_WORDS = 32, MIN_SUPPORT = 12;
  var PRIVATE = new RegExp("[\\w.+-]+@[\\w-]+\\.[\\w.]+"
    + "|\\b\\d{1,5}\\s+(?:[A-Z][\\w.'-]*\\s+){1,3}(?:Street|St\\.?|Avenue|Ave\\.?|Road|Rd\\.?|Drive|Quay|Boulevard|Blvd\\.?|Lane|Crescent)\\b"
    + "|(?:\\+?\\d[\\s.-]?)?\\(?\\d{3}\\)?[\\s.-]\\d{3}[\\s.-]\\d{4}\\b");
  var TALK = new RegExp("\\?|\\b(?:you|your|papers?|passages?|documents?|wrote|written|write|ask|asks|asked|asking|questions?|answers?|hello|hi|hey|greetings|welcome|"
    + "thanks|thank|glad|happy|pleased|start|begin|short version|in short|put simply|simply put|let me|here is|here's|happily|good morning|good afternoon|good evening)\\b", "i");
  var CLAIM = new RegExp("\\b(?:I|we)(?:'ve|'d|'ll|\\s+have|\\s+had|\\s+always|\\s+never|\\s+really|\\s+still|\\s+also|\\s+once|\\s+strongly)*\\s+"
    + "(?:feel|felt|love|loved|hate|hated|like|liked|prefer|preferred|enjoy|enjoyed|believe|believed|remember|promise|grew|live|lived|married|met|voted|vote|support|supported|"
    + "oppose|opposed|endorse|recommend|suggest|invented|discovered|proved|proven|built|founded|won|studied|taught|teach|plan|planned|intend|hope|wish|suspect|disagree|agree|regret|worry)\\b"
    + "|\\bI(?:'m|\\s+am|\\s+was)\\s+(?:born|married|from|proud|worried|sad|angry|tired|sick|ill|a|an|the)\\b"
    + "|\\bmy\\s+(?:wife|husband|partner|family|mother|father|parents|children|kids|son|daughter|health|doctor|home|house|address|salary|religion|politics|friends?|favou?rite|opinion|view|belief|life|childhood)\\b"
    + "|\\b(?:you|everyone|everybody|people|we|they|nobody)\\s+(?:should|must|ought|need\\s+to|have\\s+to)\\b"
    + "|\\b(?:yesterday|tomorrow|tonight|last\\s+(?:week|month|year|night)|next\\s+(?:week|month|year)|this\\s+(?:morning|week|month)|nowadays|these\\s+days|recently)\\b", "i");

  function norm(t) { return fold(t).replace(/[\u2013\u2014]/g, "-").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase(); }
  function apart(t) { return String(t).replace(/[\ufb00-\ufb04\u00ad]/g, fold); }       // the letters a PDF joins, and nothing else
  function tidy(t, most) { return String(t == null ? "" : t).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, most); }
  // the numbers in a text, and the amounts written as words (a reply once put a pool at "half a city block")
  function numbers(t) {
    t = norm(t);
    return (t.match(/\d[\d.,]*/g) || []).map(function (n) { return n.replace(/[.,]+$/, "").replace(/,/g, ""); })
      .concat((t.match(/\b(?:half|halves|quarter|twice|thrice|tenfold|dozen|hundred|thousand|million|billion|trillion)s?\b/g) || [])
        .map(function (w) { return w === "halves" ? w : w.replace(/s$/, ""); }));
  }
  function within(some, all) { return some.every(function (x) { return all.indexOf(x) >= 0; }); }
  function strangers(sentence, known) {       // words with a capital letter, past the first one, that are in nothing the reply may draw on
    var out = [], first = true, m, rx = /[A-Za-z][\w'\u00c0-\u024f-]*/g, t = fold(sentence);
    while ((m = rx.exec(t))) {
      var starts = first;
      first = false;
      if (starts || !/^[A-Z]/.test(m[0]) || /[.!?:]['")\]]*\s+["'(]?$/.test(t.slice(0, m.index))) continue;
      var parts = m[0].replace(/'s$/, "").toLowerCase().match(/[a-z0-9]+/g) || [];
      if (!parts.length || parts[0] === "i" || parts[0] === "ok" || parts[0] === "okay") continue;
      if (!parts.every(function (p) { return known[p] || known[p.replace(/s+$/, "")] || known[p + "s"]; })) out.push(m[0]);
    }
    return out;
  }
  // items: [{p: paragraph, text, cites: [{n: passage from 1, words}]}]; req: {name, short, question, passages}
  function judge(items, req, most) {
    var passages = req.passages || [], texts = passages.map(function (p) { return norm(p.text); });
    var heads = passages.map(function (p) { return norm([p.title, p.year, p.loc, p.by].filter(Boolean).join(" ")); });
    var question = norm(req.question), known = {}, everything = texts.concat(heads, [question]).join(" "), shown = [], left = 0, talk = 0;
    ((everything + " " + norm(req.name + " " + req.short)).match(/[a-z0-9]+/g) || []).forEach(function (w) { known[w] = 1; });
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it || typeof it.text !== "string") return;
      var sentence = tidy(apart(it.text).replace(/[*_`#]+/g, ""), 700), cites = [], ok;
      if (!/[\w\u00c0-\u024f]/.test(sentence)) return;
      (Array.isArray(it.cites) ? it.cites : []).forEach(function (c) {
        var n = c && c.n, w = norm(c && c.words);
        if (typeof n === "number" && n === Math.floor(n) && n >= 1 && n <= texts.length && w.length >= MIN_SUPPORT && texts[n - 1].indexOf(w) >= 0
            && !cites.some(function (x) { return x.n === n; })) cites.push({ n: n, words: tidy(c.words, 600) });
      });
      ok = (fold(sentence).match(/"([^"]{3,})"/g) || []).every(function (q) { return everything.indexOf(norm(q.slice(1, -1)).replace(/^[ .,;:!?]+|[ .,;:!?]+$/g, "")) >= 0; })
        && !PRIVATE.test(sentence) && !strangers(sentence, known).length && shown.length < (most || MOST);
      if (ok && cites.length) {
        var have = numbers(question);
        cites.forEach(function (c) { have = have.concat(numbers(texts[c.n - 1] + " " + heads[c.n - 1])); });
        ok = within(numbers(sentence), have);
      } else if (ok) {
        ok = talk < TALK_MOST && sentence.split(/\s+/).length <= TALK_WORDS && within(numbers(sentence), numbers(question))
          && TALK.test(sentence) && !CLAIM.test(sentence.replace(/\u2019/g, "'"));
        if (ok) talk++;
      }
      if (!ok) { left++; return; }
      shown.push({ p: Number(it.p) || 0, text: sentence, kind: cites.length ? "said" : "talk", cites: cites });
    });
    return { tier: shown.some(function (x) { return x.cites.length; }) ? "answered" : (shown.length ? "talk" : "refused"), reply: shown, left_out: left };
  }
  // The sources of a reply, numbered in the order the reply comes to them: one for each passage, with every run of
  // words the reply rests on there.
  function sources(reply, passages) {
    var list = [];
    reply.forEach(function (x) {
      x.refs = [];
      x.cites.forEach(function (c) {
        var at = -1;
        list.forEach(function (y, i) { if (y.n === c.n) at = i; });
        if (at < 0) { at = list.length; list.push({ n: c.n, source: passages[c.n - 1], words: [] }); }
        if (list[at].words.indexOf(c.words) < 0) list[at].words.push(c.words);
        x.refs.push(at + 1);
      });
    });
    return list;
  }

  var api = { fold: fold, terms: terms, sentences: sentences, readable: readable, build: build, answer: answer, gather: gather, pointing: pointing, judge: judge, sources: sources, asksSelf: asksSelf };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.PersonQuotes = api;
  if (typeof document === "undefined") return;       // node, loading this file as a module: the search is all it needs

  // ------------------------------------------------------------------ the box on a page
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  var boxes = 0;
  api.mount = function (box, hooks) {
    if (!box || box.dataset.mounted || !window.fetch) return;
    box.dataset.mounted = "1";
    hooks = hooks || {};
    var name = box.dataset.name || "this person", short = box.dataset.short || name, url = box.dataset.passages, id = "chat" + (++boxes);
    var model = /^https:\/\//.test(box.dataset.model || "") ? box.dataset.model : "";       // where the person's model answers, if it is on
    var firstAt = model ? (box.dataset.first || "") : "";       // the reply the chat opens with, kept beside the passages
    var loading = null, turns = [], quiet = null, opening = null, lastFrom = null;       // lastFrom: the passages the last reply shown was written from
    if (!firstAt) box.dataset.opened = "0";
    function load() {
      if (!loading) {
        loading = fetch(url, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then(function (d) { d.name = name; d.short = short; return build(d); });
        loading.catch(function () { loading = null; });       // the next question tries again
      }
      return loading;
    }
    function speak(on, after) {
      clearTimeout(quiet);
      if (!hooks.speak) return;
      if (after) quiet = setTimeout(function () { hooks.speak(on); }, after); else hooks.speak(on);
    }
    box.appendChild(el("p", "model-label", model ? "a model of " + name + ", writing from " + short + "’s papers"
                                                    : "ask " + short + "’s papers · answered in their own sentences, word for word"));
    var answers = el("div", "answers");
    answers.setAttribute("role", "log");
    answers.setAttribute("aria-live", "polite");
    answers.setAttribute("aria-label", "The chat");
    answers.tabIndex = 0;
    answers.hidden = true;
    box.appendChild(answers);
    var form = el("form", "ask"), input = el("input"), button = el("button", null, model ? "Send" : "Ask");
    var idle = button.textContent;
    input.type = "text"; input.maxLength = 400; input.required = true;
    input.placeholder = model ? "Write to the model of " + short : "Ask what " + short + " has written about";
    input.setAttribute("aria-label", model ? "A message to the model of " + name : "A question for " + name + "'s papers");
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
        b.addEventListener("click", function () { ask(t); });
        row.appendChild(b);
      });
      box.appendChild(row);
    }
    if (model) {
      var sends = el("p", "status sends", "This is a model, not " + short + ". What you write is sent, with the last turns of this chat and the passages of " + short
        + "’s papers found for it, to New Axiom AI and the AI model it uses. This site and New Axiom AI keep none of it. Twenty replies a day for each visitor."), from = el("span", "voice-from");
      sends.appendChild(from);
      box.appendChild(sends);
      // whose way of writing it is, said as soon as the file is here
      var tell = function () { load().then(function (ix) { if (ix.voice.from) from.textContent = " " + ix.voice.from; }).catch(function () {}); open(); };
      if ("IntersectionObserver" in window) {
        var near = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) { near.disconnect(); tell(); } }, { rootMargin: "300px" });
        near.observe(box);
      } else tell();
    }
    input.addEventListener("focus", function () { load().catch(function () {}); }, { once: true });

    function link(src) {
      var label = (src.title || "a paper") + (src.year ? " (" + src.year + ")" : "") + (src.loc ? ", " + src.loc : "");
      if (src.url && /^https:\/\//.test(src.url)) { var a = el("a", null, label); a.href = src.url; a.rel = "noopener"; a.target = "_blank"; return a; }
      return el("span", null, label);
    }
    function byLine(src) { return src.by && src.by !== "own" ? el("span", "status", " · " + src.by) : null; }
    function settle(art, state) {       // an answer is whole: say so (the page's test waits for it) and bring it into sight
      art.dataset.state = state;
      box.dataset.answered = String((Number(box.dataset.answered) || 0) + 1);
      answers.scrollTop = Math.max(0, art.offsetTop - answers.offsetTop - 8);
    }
    function begin(question) {          // the visitor's words go into the chat at once
      var art = el("article", "answer");
      art.dataset.state = "waiting";
      art.appendChild(el("p", "asked", question));
      answers.hidden = false;
      answers.appendChild(art);
      while (answers.children.length > 12) answers.removeChild(answers.firstChild);
      if (model) art.appendChild(el("p", "status waiting", "the model of " + short + " is writing…"));
      answers.scrollTop = answers.scrollHeight;
      return art;
    }
    function body(art) { var w = art.querySelector(".waiting"); if (w) w.remove(); return art; }

    // what the papers themselves say, word for word: all there is when the model is off, and what is shown when it cannot answer
    function quote(art, r, why) {
      body(art);
      if (why) art.appendChild(el("p", "status why", why));
      if (r.tier === "quoted") {
        r.sentences.forEach(function (s) {
          var q = el("blockquote", "said quoted"), from = el("span", "from"), by = byLine(s.source);
          q.appendChild(el("span", "tier tier-quoted", "quoted"));
          q.appendChild(document.createTextNode(" " + s.text + " "));
          from.appendChild(link(s.source));
          if (by) from.appendChild(by);
          q.appendChild(from);
          art.appendChild(q);
        });
        art.appendChild(el("p", "status", "Sentences from the papers, word for word as the PDFs give them. No model wrote these."));
      } else {
        var p = el("p", "said " + r.tier);
        if (r.tier === "refused") p.appendChild(el("span", "tier tier-refused", "not in the papers"));
        p.appendChild(document.createTextNode(" " + (r.say || "No answer.")));
        art.appendChild(p);
        if (r.tier === "refused" && r.near && r.near.length) {
          var nearest = el("p", "status", "The nearest papers: ");
          r.near.forEach(function (n, i) { if (i) nearest.appendChild(document.createTextNode("; ")); nearest.appendChild(link(n)); });
          art.appendChild(nearest);
        }
      }
    }
    // the reply as paragraphs, small numbers where a sentence rests on something, and what the numbers stand for under it
    function write(art, g, passages, dropped, first) {
      body(art);
      var list = sources(g.reply, passages), n = turns.length + 1, reply = el("div", "reply"), para = null, at = null, cites = null;
      reply.appendChild(el("p", "who", "a model of " + name));
      g.reply.forEach(function (x) {
        if (para === null || x.p !== at) { para = el("p", "prose"); at = x.p; reply.appendChild(para); }
        else para.appendChild(document.createTextNode(" "));
        var span = el("span", "s-" + x.kind, x.text);       // (not "said": that is a row on the live cards)
        para.appendChild(span);
        once(x.refs).forEach(function (k) {
          var sup = el("sup"), a = el("a", null, String(k));
          a.href = "#" + id + "-" + n + "-" + k;
          a.setAttribute("aria-label", "Citation " + k);
          a.addEventListener("click", function () { if (cites && "open" in cites) cites.open = true; });       // a folded list opens to show what the number leads to
          sup.appendChild(a);
          para.appendChild(sup);
        });
      });
      art.appendChild(reply);
      if (list.length) {
        // on the home page the opening's citations are folded away under their heading (three people's chats stand
        // side by side there); everywhere else they are open under the reply
        var folded = !!first && box.hasAttribute("data-auto"), ol = el("ol");
        cites = el(folded ? "details" : "div", "citations");
        cites.appendChild(el(folded ? "summary" : "p", "citations-h", folded ? "Citations (" + list.length + ")" : "Citations"));
        list.forEach(function (c, i) {
          var li = el("li"), by = byLine(c.source);
          li.id = id + "-" + n + "-" + (i + 1);
          li.appendChild(link(c.source));
          if (by) li.appendChild(by);
          c.words.forEach(function (w) { li.appendChild(el("blockquote", null, "“" + fold(w) + "”")); });
          ol.appendChild(li);
        });
        cites.appendChild(ol);
        art.appendChild(cites);
      }
      art.appendChild(el("p", "status made", (first ? "This opening was written ahead of time" + day(first.made) + ", to the words “" + tidy(first.question, 200) + "”, and is kept with the page: showing it sends nothing. " : "")
        + (list.length ? "Written by a model after " + short + "’s papers, not by " + short + ". Each number points to the passage its sentence rests on; a sentence without one states nothing."
                                                         : "Written by a model, not by " + short + ". It states nothing, so there is nothing to cite.")
        + (dropped > 0 ? " " + dropped + " sentence" + (dropped === 1 ? "" : "s") + " did not pass the checks and " + (dropped === 1 ? "was" : "were") + " left out." : "")));
      return g.reply.map(function (x) { return x.text; }).join(" ");
    }

    function day(iso) {                 // "2026-12-11" as " on 11 December 2026"; anything else as nothing
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "")), months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      return m && months[m[2] - 1] ? " on " + Number(m[3]) + " " + months[m[2] - 1] + " " + m[1] : "";
    }
    // The reply the chat opens with (see the top of this file). Fetched with the passages when the box comes near;
    // if the visitor has written by then, the chat is theirs and it is not shown.
    function open() {
      if (!firstAt || opening) return;
      opening = Promise.all([load(), fetch(firstAt, { cache: "no-cache" }).then(function (r) { return r.ok ? r.json() : null; })]).then(function (got) {
        var ix = got[0], f = got[1], passages = [];
        if (!f || !Array.isArray(f.reply) || !Array.isArray(f.passages) || answers.children.length) return false;
        f.passages.forEach(function (pid) { ix.docs.forEach(function (d) { if (d.p.id === pid && passages.indexOf(d.p) < 0) passages.push(d.p); }); });
        if (passages.length !== f.passages.length) return false;          // a passage it rests on is gone: its numbers would point elsewhere
        var question = tidy(f.question, 400), g = judge(f.reply, { name: name, short: short, question: question, passages: passages });
        if (g.tier !== "answered") return false;
        var art = el("article", "answer first");
        art.dataset.state = "first";
        answers.hidden = false;
        answers.appendChild(art);
        var said = write(art, g, passages, g.left_out + (Number(f.left_out) || 0), { made: f.made, question: question });
        turns.push({ q: question, a: said });                              // it is a turn of the chat: "tell me more about the first" has something to go on
        lastFrom = passages;
        return true;
      }).catch(function () { return false; }).then(function (shown) { box.dataset.opened = shown ? "1" : "0"; });
    }

    function send(art, ix, question, plain) {
      // a message that only points at what was just said ("the first one", "why?") is answered from the passages that
      // reply was written from (the chat's opening asks what the visitor would like to hear more about)
      var found = lastFrom && turns.length && pointing(ix, question) ? lastFrom : gather(ix, question, turns.length ? turns[turns.length - 1].q : "");
      var passages = found.map(function (x) { return { id: x.id, title: x.title, year: x.year, by: x.by, loc: x.loc, url: x.url, text: x.text }; });
      var fall = function (state, why) { quote(art, plain, why + (plain.tier === "quoted" ? " This is what the papers themselves say:" : "")); settle(art, state); return 0; };
      if (!passages.length) return Promise.resolve(fall("unreachable", "There is nothing here for the model to write from."));
      var ctl = window.AbortController ? new AbortController() : null, timer = setTimeout(function () { if (ctl) ctl.abort(); }, 60000);
      return fetch(model, { method: "POST", mode: "cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: ctl ? ctl.signal : undefined,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ format: "reply", name: name, short: short, question: question, voice: { notes: ix.voice.notes, samples: ix.voice.samples }, earlier: turns.slice(-3),
          passages: passages.map(function (x) { return { title: x.title, year: x.year, loc: x.loc, by: x.by, text: x.text }; }) }) })
        .then(function (res) { return res.json().then(function (j) { return { status: res.status, j: j }; }, function () { return { status: res.status, j: null }; }); })
        .catch(function () { return { status: 0, j: null }; })
        .then(function (got) {
          clearTimeout(timer);
          var j = got.j;
          if (got.status === 429) return fall("capped", j && j.why === "total" ? "The model has written as much as it may today." : "That is as many replies as one visitor may have in a day.");
          if (got.status !== 200 || !j || !j.ok) return fall("unreachable", "The model could not be reached just now.");
          if (j.tier === "disclosure") { quote(art, { tier: "disclosure", say: selfWords(ix) }); settle(art, "disclosure"); return 0; }
          var g = judge(j.reply, { name: name, short: short, question: question, passages: passages });
          if (!g.reply.length) return fall("dropped", "What the model wrote is not borne out by " + short + "’s papers here, so none of it is shown.");
          var said = write(art, g, passages, g.left_out + (Number(j.left_out) || 0));
          turns.push({ q: question, a: said });
          lastFrom = passages;
          settle(art, g.tier);
          return said.split(/\s+/).length;
        });
    }
    function selfWords(ix) {
      return "This is a model of " + name + ", not " + name + ". An AI writes the replies after the way " + short + "’s papers are written, and what it states comes from those papers, listed under each reply. It has no views, feelings or memories of its own, "
        + short + " does not see this chat, and it cannot see anything measured from " + short + ".";
    }
    function ask(question) {
      question = String(question || "").replace(/\s+/g, " ").trim().slice(0, 400);
      if (!/[A-Za-z0-9\u00c0-\u024f]/.test(question) || button.disabled || (!model && question.length < 3)) return;
      button.disabled = true; button.textContent = model ? "writing…" : "reading…";
      input.value = "";
      var art = begin(question);
      speak(true);
      load().then(function (ix) {
        var plain = answer(ix, question);
        if (model && asksSelf(ix, question)) { quote(art, { tier: "disclosure", say: selfWords(ix) }); settle(art, "disclosure"); return 0; }
        if (!model) { quote(art, plain); settle(art, plain.tier); return 0; }
        return send(art, ix, question, plain);
      }).catch(function () { quote(art, { tier: "error", say: "The papers could not be read just now." }); settle(art, "error"); return 0; })
        .then(function (words) {
          button.disabled = false; button.textContent = idle;
          speak(false, Math.min(9000, 1500 + 60 * (words || 0)));       // the face goes on speaking for about as long as the reply takes to say
        });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); ask(input.value); });
    box.hidden = false;
    api.last = { ask: ask, box: box };
  };

  // On the home page the person's picture is the one that answers: while it does, it turns into dots and they ripple
  // (as the model's face on the person's page does), and then it is the photograph again.
  function picture(box) {
    var card = box.closest ? box.closest(".person-card") : null, pic = card && card.querySelector(".pc-pic");
    return function (on) {
      var f = pic && pic.classList.contains("turning") ? pic.querySelector("iframe") : null;
      if (!f || !f.contentWindow) return;
      f.contentWindow.postMessage({ avatar: "dots", on: !!on }, location.origin);
      f.contentWindow.postMessage({ avatar: "speak", on: !!on }, location.origin);
    };
  }
  // on the home page every box is mounted as it comes; a person's page mounts its own (people.js), with the dots
  function auto() { Array.prototype.forEach.call(document.querySelectorAll(".quote-box[data-passages][data-auto]"), function (b) { api.mount(b, { speak: picture(b) }); }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto); else auto();
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
