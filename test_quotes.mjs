// What the chat with a model of a person does without a page (quotes.js): the search, and the rules for what is shown.
//
//     node test_quotes.mjs        -> "PASS <n> assertions", exit 0
//
// What has to hold: a sentence shown is in the passage it is said to come from, as the passage has it; a question the
// passages do not carry is refused and nothing is made up; a question about what the box is gets the plain answer
// that it is not the person; captions, references, thanks and the run-together labels of a diagram are never quoted;
// a message is sent with passages that bear on it (a hello with the opening ones, a bare "Why?" with those of the
// message before); and what a model sends back is shown by the rules of judge(), which has to give every case of
// judge_cases.json the result written there (the endpoint is held to the same file).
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
// the passages a message is sent with
const ids = (q, before, over = {}) => Q.gather(Object.assign(Q.build({ passages, name: "Ada Example", short: "Ada", intro: ["c-0", "b-0"], voice: { notes: ["n"], samples: ["s"], from: "f" } }), over), q, before).map((p) => p.id);
ok(ids("When were the rapids loudest?")[0] === "a-1", "a question is sent with the passage that bears on it first");
ok(JSON.stringify(ids("Hello!")) === '["c-0","b-0"]' && JSON.stringify(ids("hi there, how are you?")) === '["c-0","b-0"]', "a hello is sent with the opening passages");
ok(ids("Why?", "When were the rapids loudest?")[0] === "a-1" && ids("Why?")[0] === "c-0", "a bare 'Why?' is sent with the passages of the message before it");
ok(ids("What about the beach?", "When were the rapids loudest?")[0] === "c-0", "a new subject is not looked up under the old one");
ok(ids("zzzz qqqq").length === 2 && ids("zzzz qqqq", "", { intro: [] }).length === 0, "words that are in no paper: the opening passages, and nothing if there are none");
ok(ids("Ada Example, tell me about the canoe").length >= 1 && ids("river water lights beach bridge canoe rapids recorder sound").length <= 6, "at most six passages are sent");
const junk = Q.build({ passages: [{ id: "j", title: "T", loc: "p. 1", url: "https://x", text: "[3] B. Other and C. Third, \"Canoes,\" Proc. of the River Conf., vol. 2, pp. 1-9, 2020." }], name: "Ada", short: "Ada" });
ok(Q.gather(junk, "What about canoes?").length === 0, "a list of references is never sent");
for (const [q, want] of [["Are you an AI?", true], ["are you really Ada?", true], ["Are you the real Ada Example?", true], ["Who are you?", true], ["What is RiverLog?", false], ["Are you adapting the recorder?", false]])
  ok(Q.asksSelf(ix, q) === want, (want ? "" : "not ") + "a question about what it is: " + q);

// which sentences of a reply are shown: the cases both sides share
const C = JSON.parse(fs.readFileSync(path.join(here, "judge_cases.json"), "utf8"));
const req = { name: C.name, short: C.short, question: C.question, passages: C.passages };
const item = (c, p = 0) => ({ p, text: c.text, cites: c.cites.map(([n, words]) => ({ n, words })) });
const whole = Q.judge(C.cases.map((c) => item(c)), req, 99), kinds = new Map(whole.reply.map((x) => [x.text, x.kind]));
for (const c of C.cases) ok((kinds.get(c.text) || "out") === c.want, "shared case: " + c.why);
for (const c of C.alone) { const j = Q.judge([item(c)], req); ok((j.reply.length ? j.reply[0].kind : "out") === c.want && j.tier === (c.want === "talk" ? "talk" : "refused"), "shared case: " + c.why); }
ok(whole.left_out === C.cases.filter((c) => c.want === "out").length, "what is not shown is counted");
ok(Q.judge(Array(20).fill(item(C.cases[0])), req).reply.length === 9, "at most nine sentences are shown");
for (const odd of [null, undefined, "a string", [null, 1, "x", {}, { text: 5 }, { text: "Hi?", cites: "no" }], [{ text: C.cases[0].text, cites: [null, { n: "1", words: C.cases[0].cites[0][1] }, { n: 1.5, words: "x" }, { n: 1 }] }]])
  ok(!Q.judge(odd, req).reply.some((x) => x.cites.length), "what is not a reply, or whose sources are not sources, states nothing");
ok(Q.judge([item(C.cases[0])], { ...req, passages: [] }).tier === "refused", "no passages to hold it to: nothing stated is shown");
// the citations under a reply
const named = (why) => { const c = C.cases.find((x) => x.why === why); if (!c) throw new Error("no shared case called: " + why); return c; };
const two = Q.judge([item(named("a name that is in the passage")), item(named("letters a PDF joined are the same words")), item(named("a statement whose words are in the passage it cites"), 1)], req), list = Q.sources(two.reply, C.passages);
ok(list.length === 2 && list[0].n === 1 && list[1].n === 2 && JSON.stringify(two.reply.map((x) => x.refs)) === "[[1],[2],[1]]", "each passage is one citation, numbered in the order the reply comes to it");
ok(list[0].words.length === 2 && list[0].source === C.passages[0], "with every run of words the reply rests on there, and its source taken from the page's own passage");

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
    const rx = Q.build({ ...data, name: slug, short: slug });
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
    const hello = Q.gather(rx, "Hello!");
    ok(hello.length >= 1 && hello.every((p) => data.intro.includes(p.id)), slug + ": a hello is sent with the opening passages of the papers the way of writing is taken from");
    ok(data.voice.notes.length >= 3 && data.voice.samples.length >= 3 && data.voice.from.length > 20, slug + ": how the person writes is there, and whose writing it is");
    ok(data.voice.samples.every((x) => data.passages.some((p) => flat(p.text).includes(flat(x)))), slug + ": every sample is in the passages, word for word");
    ok(!/[\w.+-]+@[\w-]+\.\w/.test(JSON.stringify(data)), slug + ": no e-mail address is published or sent");
    real++;
  }
}
console.log((bad.length ? "FAIL " : "PASS ") + n + " assertions" + (real ? " (" + real + " people's real passages included)" : " (no published passages beside this file: the made-up ones only)"));
process.exit(bad.length ? 1 : 0);
