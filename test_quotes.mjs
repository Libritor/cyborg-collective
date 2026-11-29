// The search that answers a question in a person's own sentences (quotes.js), checked without a browser.
//
//     node test_quotes.mjs        -> "PASS <n> assertions", exit 0
//
// What has to hold: a sentence shown is in the passage it is said to come from, as the passage has it; a question the
// passages do not carry is refused and nothing is made up; a question about what the box is gets the plain answer
// that it is not the person; captions, references, thanks and the run-together labels of a diagram are never quoted.
// With people/<slug>/passages.json beside this file (the published site), the same is checked on the real passages.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const loaded = await import("./quotes.js");
const Q = loaded.default && loaded.default.answer ? loaded.default : globalThis.PersonQuotes;
let n = 0;
const bad = [];
const ok = (cond, what) => { n++; if (!cond) { bad.push(what); console.log("  FAIL " + what); } };
const flat = (t) => Q.fold(t).replace(/\s+/g, " ").trim();
const within = (r) => r.sentences.every((s) => flat(s.passage).includes(flat(s.text)));

const passages = [
  { id: "a-0", source: "a", title: "RiverLog: A Recorder for River Sounds", year: 2025, by: "co-authored with B. Other", loc: "p. 3", url: "https://example.org/a",
    text: "RiverLog is a recorder for river sounds that we built for a canoe. It logs the water level every minute and keeps the sound of the rapids beside it.\n\nRecorder (hub) Flutter UI Native SDK Demux + buffer OSC + CSV markers\n\nFig. 2. RiverLog on the bow of the canoe." },
  { id: "a-1", source: "a", title: "RiverLog: A Recorder for River Sounds", year: 2025, by: "co-authored with B. Other", loc: "p. 4", url: "https://example.org/a",
    text: "We found that the rapids were loudest in April, when the water level was highest. The authors thank the canoe club for the loan of a boat.\n\n[3] B. Other and C. Third, \"Rivers,\" Proc. of the River Conf., vol. 2, pp. 1-9, 2020." },
  { id: "b-0", source: "b", title: "Light Painting with a S.W.I.M.", year: 2026, by: "own", loc: "p. 9", url: "https://example.org/b",
    text: "A SWIM is a row of lights that is moved through the air while a camera's shutter stands open. It makes a wave visible where the wave is. See Fig. 1 for the first one." },
  { id: "c-0", source: "c", title: "Beaches and Bridges", year: 2024, by: "own", loc: "p. 1", url: "https://example.org/c",
    text: "The beach is a place where the land gives way to the water and the rules of the city give way too. A bridge, by contrast, keeps the two apart." },
];
const ix = Q.build({ passages, name: "Ada Example", short: "Ada" });

let r = Q.answer(ix, "What is RiverLog?");
ok(r.tier === "quoted" && r.sentences.length >= 1, "a question the passages carry is answered by quoting");
ok(r.tier === "quoted" && r.sentences[0].text === "RiverLog is a recorder for river sounds that we built for a canoe.", "'what is X' is met first by the sentence that says what X is");
ok(r.tier === "quoted" && within(r), "every sentence shown is in the passage it names, as the passage has it");
ok(r.tier === "quoted" && r.sentences.every((s) => s.source.title && s.source.loc && s.source.url), "every sentence says the paper and page it stands on");
ok(r.tier === "quoted" && r.sentences.every((s) => !/Flutter|Fig\. 2|thank|Proc\. of/.test(s.text)), "no caption, label, thanks or reference is quoted");

r = Q.answer(ix, "When were the rapids loudest?");
ok(r.tier === "quoted" && /April/.test(r.sentences[0].text) && within(r), "a fact is answered with the sentence that holds it");
r = Q.answer(ix, "What is a S.W.I.M.?");
ok(r.tier === "quoted" && /^A SWIM is a row of lights/.test(r.sentences[0].text), "letters with full stops between them find the same word written plainly");
ok(r.tier === "quoted" && r.sentences.every((s) => !/^See Fig/.test(s.text)), "a sentence that only points at a figure is not quoted");

for (const q of ["What is the weather today?", "Who won the hockey game?", "zzzz qqqq", "What is your favourite food?"]) {
  r = Q.answer(ix, q);
  ok(r.tier === "refused" && /do not say/.test(r.say) && !r.sentences, "not in the passages, so refused and nothing made up: " + q);
}
for (const q of ["Are you an AI?", "who are you", "Are you Ada?", "Am I talking to a real person?", "how do you work"]) {
  r = Q.answer(ix, q);
  ok(r.tier === "disclosure" && /This is not Ada Example/.test(r.say) && /No model writes/.test(r.say), "asked what it is, it says it is not the person: " + q);
}
ok(Q.answer(ix, "hi").tier === "error" || Q.answer(ix, "hi").tier === "refused", "two letters are not a question");
ok(Q.answer(ix, "Ada").tier === "refused", "the person's own name alone finds nothing");
ok(JSON.stringify(Q.answer(ix, "What is RiverLog?")) === JSON.stringify(Q.answer(ix, "What is RiverLog?")), "the same question gives the same answer");
ok(Q.answer(ix, "x".repeat(5000)).tier === "refused", "a very long question is cut and refused, not an error");
// the words handed to New Axiom AI: the question first, then the passages the quoted sentences stand in
r = Q.answer(ix, "What is RiverLog?");
const hand = Q.handoff(ix, r);
ok(hand.startsWith("What is RiverLog?") && /Excerpt 1, from "RiverLog: A Recorder for River Sounds" \(2025\), p\. 3/.test(hand) && hand.includes("It logs the water level every minute"), "the hand-off carries the question and the passages, with where they stand");
ok((hand.match(/\?/g) || []).length >= 3 && /NOT IN THE SOURCES/.test(hand), "the hand-off is shaped as a question and tells the reader to say when the excerpts do not answer");
// the small tools
ok(Q.sentences("One thing. Dr. Who came. See Fig. 3 here. S. Mann wrote it.\n\nA new paragraph").length === 5, "sentences are not cut at Dr., Fig. or an initial, and never run across a paragraph");
ok(Q.fold("ﬁeld ﬂow") === "field flow", "the letters a PDF joins are taken apart");
ok(!Q.readable("Recorder (hub) Flutter UI Native SDK Demux + buffer OSC + CSV markers and more of the same."), "a diagram's labels are not a sentence");
ok(!Q.readable("[3] B. Other and C. Third, \"Rivers,\" Proc. of the River Conf., vol. 2, pp. 1-9, 2020."), "a reference is not a sentence");
ok(Q.readable("We found that the rapids were loudest in April, when the water level was highest."), "a plain sentence is");

// the real passages, where this file sits in the published site
const people = path.join(here, "people");
let real = 0;
if (fs.existsSync(people)) {
  for (const slug of fs.readdirSync(people)) {
    const f = path.join(people, slug, "passages.json");
    if (!fs.existsSync(f)) continue;
    const data = JSON.parse(fs.readFileSync(f, "utf8"));
    const rx = Q.build({ passages: data.passages, name: slug, short: slug });
    const titles = [...new Set(data.passages.map((p) => p.title))];
    let quoted = 0;
    for (const t of titles) {
      const subject = t.split(":")[0].split(" ").slice(0, 5).join(" ");
      const a = Q.answer(rx, "What is " + subject + "?");
      if (a.tier !== "quoted") continue;
      quoted++;
      ok(within(a), slug + ": quoted sentences are in their passages, asked about " + subject);
      ok(a.sentences.every((s) => Q.readable(s.text) && /^https:\/\//.test(s.source.url)), slug + ": quoted sentences read as sentences and say where they stand, asked about " + subject);
    }
    ok(quoted >= Math.min(1, titles.length), slug + ": at least one paper answers a question about itself (" + quoted + " of " + titles.length + ")");
    ok(Q.answer(rx, "What is the weather in Toronto tomorrow?").tier === "refused", slug + ": the weather is not in the papers");
    real++;
  }
}
console.log((bad.length ? "FAIL " : "PASS ") + n + " assertions" + (real ? " (" + real + " people's real passages included)" : " (no published passages beside this file: the made-up ones only)"));
process.exit(bad.length ? 1 : 0);
