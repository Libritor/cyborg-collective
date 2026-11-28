// A person's page. The page is whole without this file: every number on it was written by build_people.py.
// This adds two things on top: times in the reader's own clock, and the head as something that turns.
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
  var box = document.querySelector(".person-head"), stage = box && box.querySelector(".head-stage[data-live]");
  if (stage) {
    var pic = stage.querySelector(".head-pic"), slider = stage.querySelector("#head-cut"), label = stage.querySelector(".head-slider");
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
    if (document.readyState === "complete") setTimeout(start, 600); else addEventListener("load", function () { setTimeout(start, 600); });
  }
})();
