// A person's page. The page is whole without this file: every number on it was written by build_people.py.
// This adds two things on top: times in the reader's own clock, and the head as something that turns (a head from
// a scan, or a photograph raised into relief: both come in a frame, and both answer the same few messages).
(function () {
  "use strict";

  // 1. Times. The page prints UTC; here they become the reader's own time, with the UTC kept as the title.
  document.querySelectorAll("time[datetime]").forEach(function (t) {
    var d = new Date(t.getAttribute("datetime"));
    if (isNaN(d)) return;
    t.title = t.textContent;
    t.textContent = d.toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  });

  // 2. The head. The still picture is a link to the head's own page and stays if nothing else can be had.
  //    Over it goes the head itself in a frame (head/?embed=1), which turns when dragged; the slider opens it.
  //    A page can hold two (a head from a scan, and a photograph in relief): each has its own frame and slider.
  Array.prototype.forEach.call(document.querySelectorAll(".person-head"), function (box, order) {
    var stage = box.querySelector(".head-stage[data-live]");
    if (!stage) return;
    var pic = stage.querySelector(".head-pic"), slider = stage.querySelector("input[type=range]"), label = stage.querySelector(".head-slider");
    var frame = null, live = false;
    var amount = function () { return slider ? Number(slider.value) / Number(slider.max) : 0.3; };
    var send = function () {
      if (live && frame && frame.contentWindow) frame.contentWindow.postMessage({ head: "cut", amount: amount() }, location.origin);
    };
    var start = function () {
      if (frame) return;
      var can = false;
      try {
        // tried, not assumed: a browser can know of 3-D drawing and still be unable to do it on this machine
        var probe = document.createElement("canvas"), gl = probe.getContext("webgl2") || probe.getContext("webgl");
        can = !!gl && !(navigator.connection && navigator.connection.saveData);
        var lose = gl && gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      } catch (e) { can = false; }
      if (!can) return;                       // the picture stands
      frame = document.createElement("iframe");
      frame.className = "head-live";
      frame.title = "The head in three dimensions: drag to turn it";
      frame.tabIndex = -1;                    // the picture's link stays the way in for a keyboard
      frame.setAttribute("aria-hidden", "true");
      frame.setAttribute("scrolling", "no");
      frame.src = stage.dataset.live + "&cut=" + amount().toFixed(3);
      stage.insertBefore(frame, stage.firstChild);
    };
    addEventListener("message", function (e) {
      if (!frame || e.origin !== location.origin || e.source !== frame.contentWindow || !e.data) return;
      if (e.data.head === "ready") {
        live = true;
        box.classList.add("turning");
        if (label) label.hidden = false;
        send();
      } else if (e.data.head === "failed") {
        live = false;
        box.classList.remove("turning");
        if (label) label.hidden = true;
        frame.remove();
      } else if (e.data.head === "open" && pic) {
        location.href = pic.href;
      }
    });
    if (slider) slider.addEventListener("input", send);
    var wait = 600 + 500 * order;             // one after the other, so two heads do not ask for the machine at once
    if (document.readyState === "complete") setTimeout(start, wait); else addEventListener("load", function () { setTimeout(start, wait); });
  });

  // 2b. The model's face, where the person's picture is a relief: the same photograph drawn as dots, in a frame of
  //     its own on the generated side. It is shown only once it has been drawn (nothing stands in for it), and the
  //     dots ripple while the model is reading and for a moment after it has answered.
  var face = document.querySelector(".model-face[data-live]"), faceFrame = null, faceLive = false, quiet = null;
  function speak(on) {
    if (!faceLive || !faceFrame || !faceFrame.contentWindow) return;
    clearTimeout(quiet);
    faceFrame.contentWindow.postMessage({ avatar: "speak", on: !!on }, location.origin);
  }
  if (face) {
    var startFace = function () {
      if (faceFrame) return;
      var can = false;
      try {
        var probe = document.createElement("canvas"), gl = probe.getContext("webgl2") || probe.getContext("webgl");
        can = !!gl && !(navigator.connection && navigator.connection.saveData);
        var lose = gl && gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      } catch (e) { can = false; }
      if (!can) return;                       // no face: the words beside it are not shown either
      faceFrame = document.createElement("iframe");
      faceFrame.title = "The model's face: the photograph drawn as dots";
      faceFrame.tabIndex = -1;
      faceFrame.setAttribute("aria-hidden", "true");
      faceFrame.setAttribute("scrolling", "no");
      faceFrame.src = face.dataset.live;
      face.querySelector(".face-stage").appendChild(faceFrame);
    };
    addEventListener("message", function (e) {
      if (!faceFrame || e.origin !== location.origin || e.source !== faceFrame.contentWindow || !e.data) return;
      if (e.data.head === "ready") { faceLive = true; face.hidden = false; }
      else if (e.data.head === "failed") { faceLive = false; face.hidden = true; faceFrame.remove(); }
    });
    if (document.readyState === "complete") setTimeout(startFace, 900); else addEventListener("load", function () { setTimeout(startFace, 900); });
  }

  // 2c. The box that answers by quoting the person's papers (quotes.js): fetched only when the page has one, so a
  //     page without papers loads nothing more. While it reads and for a moment after, the model's face ripples.
  var qbox = document.querySelector(".quote-box[data-passages]");
  if (qbox && window.fetch) {
    var qs = document.createElement("script");
    qs.src = "../../quotes.js";
    qs.onload = function () { if (window.PersonQuotes && window.PersonQuotes.mount) window.PersonQuotes.mount(qbox, { speak: speak }); };
    document.head.appendChild(qs);
  }

  // 2d. The average session as music (music/average.js, a module that brings Muse Harmony with it): fetched only
  //     when the page has the box, that is when the person has recordings. Nothing sounds until the play button.
  if (document.getElementById("average-music") && window.fetch) {
    var ms = document.createElement("script");
    ms.type = "module";
    ms.src = "../../music/average.js?v=3";
    document.head.appendChild(ms);
  }

  // 3. The model of the person. The relay says whether it is switched on for this person; until it is, the page
  //    keeps its plain card saying it is not. Every answer arrives already checked by the relay (persona.py):
  //    each sentence is quoted or grounded and carries its source, or it was left out. Nothing here decides that;
  //    this only draws it. While a person's model is under review, only a page opened with the keeper's key
  //    (people/<slug>/#review=<key>) is answered; the key stays in this tab and goes nowhere but the relay.
  var model = document.getElementById("model"), slug = document.body.dataset.slug;
  if (!model || !slug || !window.fetch) return;
  var RELAY = "https://cyborg-collective-relay.onrender.com";
  var name = model.dataset.name || "this person", short = model.dataset.short || name;
  var key = null;
  try {
    var m = /[#&]review=([^&]+)/.exec(location.hash);
    if (m) { sessionStorage.setItem("collective.review_key", decodeURIComponent(m[1])); history.replaceState(null, "", location.pathname + location.search); }
    key = sessionStorage.getItem("collective.review_key");
  } catch (e) { key = null; }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function link(src) {
    var label = (src.title || "a passage") + (src.year ? " (" + src.year + ")" : "") + (src.loc ? ", " + src.loc : "");
    if (src.url && /^https?:\/\//.test(src.url)) {
      var a = el("a", null, label);
      a.href = src.url; a.rel = "noopener"; a.target = "_blank";
      return a;
    }
    return el("span", null, label);
  }
  function getJson(url, options) {
    return fetch(url, options).then(function (r) { return r.ok || r.status === 404 || r.status === 400 ? r.json() : Promise.reject(new Error("HTTP " + r.status)); });
  }
  function findBase() {            // a relay serving this page answers on the page's own address; otherwise the Collective's relay
    return getJson("../../persona", { cache: "no-store" }).then(function (j) { return j && j.people ? { base: "../..", list: j } : Promise.reject(); })
      .catch(function () { return getJson(RELAY + "/persona", { cache: "no-store" }).then(function (j) { return { base: RELAY, list: j }; }); });
  }

  findBase().then(function (found) {
    var me = (found.list.people || []).filter(function (p) { return p.slug === slug; })[0];
    if (!me || !me.ready || !(me.model === "on" || (me.model === "review" && key))) return;      // the plain card stays
    var base = found.base, earlier = [], headers = { "content-type": "application/json" };
    if (key) headers["x-publisher-key"] = key;
    var off = model.querySelector(".model-off");
    var box = el("div", "ask-box");
    box.appendChild(el("p", "model-label", "a model of " + name + ", reading " + short + "’s published words" + (me.model === "review" ? " · under review: only this tab is answered" : "")));
    var form = el("form", "ask"), input = el("input"), button = el("button", null, "Ask");
    input.type = "text"; input.maxLength = 400; input.required = true;
    input.placeholder = "Ask what " + short + " has written about";
    input.setAttribute("aria-label", "A question for the model of " + name);
    button.type = "submit";
    form.appendChild(input); form.appendChild(button);
    box.appendChild(form);
    box.appendChild(el("p", "status", "It answers only from " + me.passages + " passages of " + me.sources + " things " + short + " published. Each sentence says whether it is "
      + "quoted or grounded and names its source; a sentence with no source is left out. It cannot see the measured side of this page, and questions are not kept."));
    var read = el("details", "read"), list = el("ul");
    read.appendChild(el("summary", null, "What it has read"));
    read.appendChild(list);
    box.appendChild(read);
    getJson(base + "/persona/" + slug + "/sources").then(function (j) {
      (j.sources || []).forEach(function (s) {
        var li = el("li");
        li.appendChild(link(s));
        if (s.by && s.by !== "own") li.appendChild(el("span", "status", " · " + s.by));
        list.appendChild(li);
      });
    }).catch(function () {});
    var answers = el("div", "answers");
    answers.setAttribute("aria-live", "polite");
    box.appendChild(answers);
    if (off) off.hidden = true;
    var rh = model.querySelector(".reading-h");
    if (rh) rh.textContent = "What it answers from";       // the page was written while the model was off
    model.insertBefore(box, model.querySelector(".model-face") || rh || null);

    function sounded(into) {
      var p = el("p", "sounded", "How much did that sound like " + short + "? ");
      [["1", "not at all"], ["2", ""], ["3", ""], ["4", ""], ["5", "exactly"]].forEach(function (pair) {
        var b = el("button", null, pair[0] + (pair[1] ? " · " + pair[1] : ""));
        b.type = "button";
        b.addEventListener("click", function () {
          fetch(base + "/persona/" + slug + "/sounded", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ score: Number(pair[0]) }) })
            .then(function () { return getJson(base + "/persona/" + slug + "/sounded"); })
            .then(function (j) {
              p.textContent = j.counts ? "Counted. So far " + j.n + " visitors: " + [1, 2, 3, 4, 5].map(function (k) { return k + " × " + j.counts[k]; }).join(", ") + ". A count of impressions, not a study."
                : "Counted. The counts are shown once three visitors have answered.";
            }).catch(function () { p.textContent = "That could not be counted."; });
        });
        p.appendChild(b);
      });
      into.appendChild(p);
    }

    function draw(question, r) {
      var art = el("article", "answer");
      art.appendChild(el("p", "asked", question));
      if (r.tier === "answered") {
        (r.sentences || []).forEach(function (s) {
          var p = el("p", "said");
          p.appendChild(el("span", "tier tier-" + s.tier, s.tier));
          p.appendChild(document.createTextNode(" " + s.text + " "));
          var from = el("span", "from");
          (s.sources || []).slice(0, 3).forEach(function (src, i) { if (i) from.appendChild(document.createTextNode("; ")); from.appendChild(link(src)); });
          p.appendChild(from);
          var rest = el("details", "rests");
          rest.appendChild(el("summary", null, "the words it rests on"));
          (s.sources || []).forEach(function (src) { rest.appendChild(el("blockquote", null, src.words || "")); });
          p.appendChild(rest);
          art.appendChild(p);
        });
        var notes = [];
        if (r.left_out) notes.push(r.left_out + " sentence" + (r.left_out === 1 ? "" : "s") + " with no source left out");
        if (r.misquoted) notes.push(r.misquoted + " left out for putting in quotation marks words that are in no passage");
        if (r.cut_short) notes.push("the answer was cut short");
        if (notes.length) art.appendChild(el("p", "status", notes.join("; ") + "."));
        sounded(art);
      } else {
        var p = el("p", "said " + r.tier);
        if (r.tier === "refused") p.appendChild(el("span", "tier tier-refused", "refused"));
        p.appendChild(document.createTextNode(" " + (r.say || "No answer.")));
        art.appendChild(p);
        if (r.tier === "refused" && r.near && r.near.length) {
          var near = el("p", "status", "The nearest things it has read: ");
          r.near.forEach(function (n, i) { if (i) near.appendChild(document.createTextNode("; ")); near.appendChild(link(n)); });
          art.appendChild(near);
        }
      }
      answers.insertBefore(art, answers.firstChild);
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var question = input.value.trim();
      if (question.length < 3 || button.disabled) return;
      button.disabled = true; button.textContent = "reading…";
      speak(true);
      fetch(base + "/persona/" + slug + "/ask", { method: "POST", headers: headers, body: JSON.stringify({ question: question, earlier: earlier.slice(-2) }) })
        .then(function (r) { return r.json(); })
        .then(function (r) { draw(question, r); if (r.tier === "answered" || r.tier === "refused") { earlier.push(question); input.value = ""; } })
        .catch(function () { draw(question, { tier: "error", say: "The model could not be reached just now." }); })
        .then(function () { button.disabled = false; button.textContent = "Ask"; quiet = setTimeout(function () { speak(false); }, 2500); });
    });
  }).catch(function () {});
})();
