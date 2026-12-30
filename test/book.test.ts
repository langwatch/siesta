import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ArrayStore,
  checkNap,
  DEFAULT_LIMITS,
  type Entry,
  MemoryBook,
  MemoryError,
  napPrompt,
  type Source,
  type SummaryNode,
  logFromMarkdown,
  logToMarkdown,
  parseBlock,
  pendingNaps,
  renderWake,
  ruleCandidates,
  rulesMissing,
} from "../src/index.ts";

const agent = { kind: "agent" as const, id: "chief", name: "Chief" };
const dm: Source = { kind: "you" };
const ops: Source = { kind: "conversation", id: "C_ops", label: "#ops" };
const deals: Source = { kind: "conversation", id: "C_deals", label: "#deals" };
const at = "2026-10-27T09:00:00.000Z";
const tiny = { ...DEFAULT_LIMITS, wakeTokens: 600, rawMax: 2 };

function book(limits = DEFAULT_LIMITS, entries: Entry[] = []) {
  return new MemoryBook({ store: new ArrayStore({ entries }), limits, command: "laze memory" });
}

async function refusal(promise: Promise<unknown>): Promise<MemoryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MemoryError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("notes", () => {
  it("saves a tagged note with its source and says its id", async () => {
    const memory = book();
    const out = await memory.note({ text: '"never deploy on Fridays"', tag: "said", author: agent, source: dm, at });
    assert.equal(out.message, "Saved as #0.");
    assert.equal(out.entry.tag, "said");
    assert.deepEqual(out.entry.source, dm);
  });

  it("refuses a note without exactly one provenance", async () => {
    const error = await refusal(book().note({ text: "a line", tag: undefined, author: agent, source: dm, at }));
    assert.equal(error.code, "memory_entry_invalid");
    assert.match(error.message, /--said.*--observed/);
  });

  it("refuses a said entry with no quote", async () => {
    const error = await refusal(book().note({ text: "he likes Fridays", tag: "said", author: agent, source: dm, at }));
    assert.match(error.message, /quotes the person's words/);
  });

  it("refuses a note over the byte limit and shows the part to cut", async () => {
    const text = `${"a".repeat(270)} tail-past-the-limit`;
    const error = await refusal(book().note({ text, tag: "verified", author: agent, source: dm, at }));
    assert.equal(error.code, "memory_entry_too_long");
    assert.match(error.message, /refused: 290 bytes, limit 280/);
    assert.match(error.message, /over the limit: "…-the-limit"/);
  });

  it("keeps a pin, and refuses a pin that is not part of the line", async () => {
    const out = await book().note({
      text: "Fix: `systemctl --user kill openclaw`",
      tag: "verified",
      author: agent,
      source: dm,
      pins: ["systemctl --user kill openclaw"],
      at,
    });
    assert.deepEqual(out.entry.pins, ["systemctl --user kill openclaw"]);
    const error = await refusal(
      book().note({ text: "Fix: restart it", tag: "verified", author: agent, source: dm, pins: ["kill -9"], at }),
    );
    assert.match(error.message, /not part of the line/);
  });
});

async function filled(limits = tiny, lines: { text: string; tag: Entry["tag"]; source?: Source; pins?: string[] }[]) {
  const memory = book(limits);
  for (const line of lines) {
    await memory.note({ text: line.text, tag: line.tag, author: agent, source: line.source ?? dm, pins: line.pins ?? [], at });
  }
  return memory;
}

describe("naps", () => {
  const pin = "XDG_RUNTIME_DIR=/run/user/0 systemctl --user kill -s KILL openclaw-gateway";
  const lines = [
    { text: "Laze prod moved to laze-prod", tag: "verified" as const },
    { text: "vmd disables hotplug under 40 bits", tag: "verified" as const },
    { text: `Gateway wedge fix: \`${pin}\``, tag: "verified" as const, pins: [pin] },
    { text: 'Rogerio: "Forge gets no fixes"', tag: "decided" as const },
  ];

  it("refuses a nap that drops a pin or a quote, and writes nothing", async () => {
    const fillers = Array.from({ length: 20 }, (_, i) => ({ text: `f${i}`, tag: "observed" as const }));
    const memory = await filled(tiny, [...lines, ...fillers]);
    const store = memory.store as ArrayStore;
    const next = await memory.nap({ napper: "agent nova", at });
    assert.match(next.message, /Compress memories #0-1/);
    const saved = await memory.nap({ block: "0-1", text: "Laze prod on laze-prod, hotplug off.", napper: "agent nova", at });
    assert.match(saved.nextNap ?? "", /Keep verbatim:\n  quote  "Forge gets no fixes"\n  pin    `XDG/);
    const before = store.tree.length;
    const error = await refusal(
      memory.nap({ block: "2-3", text: "Fix: systemctl --user kill -s KILL openclaw-gateway. OpenClaw stopped.", napper: "agent nova", at }),
    );
    assert.equal(error.code, "memory_nap_refused");
    assert.match(error.message, /refused: nap 2-3 loses 2 verbatim spans/);
    assert.match(error.message, /pin missing/);
    assert.match(error.message, /quote missing:\n {4}"Forge gets no fixes"/);
    assert.match(error.message, /Nothing was written/);
    assert.equal(store.tree.length, before);
    const ok = await memory.nap({ block: "2-3", text: `Fix: \`${pin}\`. "Forge gets no fixes"`, napper: "agent nova", at });
    assert.match(ok.message, /2-3 saved \(1 quote kept, 1 pin kept, 0 inferred\)/);
  });

  it("refuses a nap that turns a guess into a fact, and accepts it with the tag kept", async () => {
    const memory = await filled(tiny, [
      { text: "Laze is a Kylon clone", tag: "verified" },
      { text: "rush is third-party (no LICENSE)", tag: "inferred" },
    ]);
    for (let i = 0; i < 20; i += 1) await memory.note({ text: `filler ${i}`, tag: "observed", author: agent, source: dm, at });
    const error = await refusal(memory.nap({ block: "0-1", text: "Laze is a Kylon clone; rush is third-party.", napper: "a", at }));
    assert.match(error.message, /turns an \[inferred\] entry into a plain fact/);
    const ok = await memory.nap({ block: "0-1", text: "Laze is a Kylon clone; [inferred] rush looks third-party.", napper: "a", at });
    assert.match(ok.message, /0-1 saved \(0 quotes kept, 0 pins kept, 1 inferred\)/);
  });

  it("refuses naps out of order, naming the next block", async () => {
    const memory = await filled(tiny, Array.from({ length: 24 }, (_, i) => ({ text: `line ${i}`, tag: "observed" as const })));
    const error = await refusal(memory.nap({ block: "4-5", text: "x", napper: "a", at }));
    assert.equal(error.code, "memory_block_invalid");
    assert.match(error.message, /the next is 0-1/);
  });

  it("refuses a block id that is not a block", () => {
    assert.throws(() => parseBlock("5-7"), /5-7 is not a block/);
  });

  it("raises the byte limit by the spans a nap must keep", async () => {
    const long = "k".repeat(200);
    const memory = await filled(tiny, [
      { text: `a \`${long}\``, tag: "verified", pins: [long] },
      { text: "b", tag: "observed" },
      ...Array.from({ length: 20 }, (_, i) => ({ text: `f${i}`, tag: "observed" as const })),
    ]);
    const prompt = await memory.nap({ napper: "a", at });
    assert.match(prompt.message, /at most 483 bytes/);
    const ok = await memory.nap({ block: "0-1", text: `${"x".repeat(250)} \`${long}\``, napper: "a", at });
    assert.match(ok.message, /saved/);
  });

  const quoted = (count: number, length: number) =>
    Array.from({ length: count }, (_, i) => ({ text: `"${String(i).padStart(3, "0")}${"q".repeat(length - 3)}"`, tag: "said" as const }));
  const offered = (prompt: string) => ({
    limit: Number(/at most (\d+) bytes/.exec(prompt)?.[1]),
    spans: [...prompt.matchAll(/^  quote  "(.*)"$/gm)].map((match) => match[1] ?? ""),
    block: /^Compress memories #(\S+)/.exec(prompt)?.[1] ?? "",
  });

  it("offers room for many short quotes with their marks", async () => {
    const memory = await filled(DEFAULT_LIMITS, []);
    const spans = Array.from({ length: 16 }, (_, i) => Array.from({ length: 40 }, (_, j) => `"${i.toString(36)}${j.toString(36)}z"`).join(" "));
    const entries = spans.map((text, id) => ({ id, at, author: agent, tag: "said" as const, source: dm, text, pins: [] }));
    const line = `all: ${spans.join(" ")}`;
    const node = checkNap({ block: [0, 16], text: line, entries, nodes: [], limits: memory.limits, napper: "a", at });
    assert.equal(node.quotes.length, 640);
  });

  it("keeps every quote of sixteen full lines", async () => {
    const entries = quoted(16, 278).map((line, id) => ({ id, at, author: agent, source: dm, pins: [], ...line }));
    const prompt = napPrompt({ block: [0, 16], entries, nodes: [], limits: DEFAULT_LIMITS, command: "siesta" });
    assert.equal(offered(prompt).spans.length, 16);
    assert.doesNotMatch(prompt, /need not stay/);
  });

  it("never offers past napBytes, and every nap of a log of quotes can be finished", async () => {
    const limits = { ...DEFAULT_LIMITS, wakeTokens: 600 };
    const memory = await filled(limits, quoted(128, 278));
    let prompt = (await memory.nap({ napper: "a", at })).message;
    let naps = 0;
    let shortened = 0;
    while (prompt.startsWith("Compress")) {
      const { limit, spans, block } = offered(prompt);
      assert.ok(limit <= limits.napBytes, `${limit}`);
      if (/need not stay word for word/.test(prompt)) shortened += 1;
      const done = await memory.nap({ block, text: spans.map((span) => `"${span}"`).join(" "), napper: "a", at });
      assert.match(done.message, /saved/);
      naps += 1;
      prompt = done.nextNap ?? "";
    }
    assert.ok(naps > 8);
    assert.ok(shortened > 0);
  });

  it("lets the oldest quotes go before any pin, and says so", () => {
    const limits = { ...DEFAULT_LIMITS, napBytes: 420 };
    const entries = [
      { id: 0, tag: "verified" as const, text: "run `kill -9 gateway`", pins: ["kill -9 gateway"] },
      { id: 1, tag: "said" as const, text: `"${"a".repeat(100)}"`, pins: [] },
      { id: 2, tag: "said" as const, text: `"${"b".repeat(100)}"`, pins: [] },
      { id: 3, tag: "observed" as const, text: "done", pins: [] },
    ].map((line) => ({ ...line, at, author: agent, source: dm }));
    const prompt = napPrompt({ block: [0, 4], entries, nodes: [], limits, command: "siesta" });
    assert.match(prompt, /pin    `kill -9 gateway`/);
    assert.deepEqual(offered(prompt).spans, ["b".repeat(100)]);
    assert.match(prompt, /1 older quote or pin need not stay word for word: the log keeps them/);
    const text = `\`kill -9 gateway\` "${"b".repeat(100)}"`;
    const node = checkNap({ block: [0, 4], text, entries, nodes: [], limits, napper: "a", at });
    assert.equal(node.checks, "1 quote kept, 1 pin kept, 0 inferred, 1 left to the log");
  });
});

describe("corrections, removals and forget", () => {
  it("appends a correction, drops every node above and naps the corrected text", async () => {
    const memory = await filled(tiny, [
      { text: "Laze is a Kylon clone", tag: "verified" },
      { text: "rush is third-party", tag: "inferred" },
      ...Array.from({ length: 22 }, (_, i) => ({ text: `f${i}`, tag: "observed" as const })),
    ]);
    await memory.nap({ block: "0-1", text: "Laze, Kylon clone; [inferred] rush third-party", napper: "a", at });
    const out = await memory.correct({
      id: 1,
      text: '"rush is open source by our dev Alex"',
      tag: "said",
      author: { kind: "person", id: "owen", name: "Owen" },
      source: { kind: "team" },
      at,
    });
    assert.match(out.message, /correction of #1/);
    assert.deepEqual(out.dropped, [[0, 2]]);
    assert.match(out.nextNap ?? "", /rush is open source by our dev Alex/);
    assert.match(out.nextNap ?? "", /corrected by #24/);
    const store = memory.store as ArrayStore;
    assert.equal(store.log[1]?.text, "rush is third-party");
    const error = await refusal(memory.nap({ block: "0-1", text: "Laze, Kylon clone; rush is by Alex", napper: "a", at }));
    assert.match(error.message, /quote missing/);
  });

  it("refuses to correct an entry that does not exist", async () => {
    const error = await refusal(book().correct({ id: 9999, text: "x", tag: "verified", author: agent, source: dm, at }));
    assert.equal(error.code, "memory_entry_not_found");
  });

  it("removal blanks the text and appends a removal entry", async () => {
    const memory = await filled(tiny, [{ text: "secret plan", tag: "verified" }]);
    await memory.remove({ id: 0, author: { kind: "person", id: "owen", name: "Owen" }, at });
    const store = memory.store as ArrayStore;
    assert.equal(store.log[0]?.text, "");
    assert.equal(store.log[1]?.removes, 0);
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at) });
    assert.doesNotMatch(wake.text, /secret plan/);
  });

  it("forget drops a summary and everything above it, and keeps the log", async () => {
    const memory = await filled(tiny, Array.from({ length: 24 }, (_, i) => ({ text: `line ${i}`, tag: "observed" as const })));
    await memory.nap({ block: "0-1", text: "lines 0 and 1", napper: "a", at });
    const out = await memory.forget({ block: "0-1" });
    assert.match(out.message, /Forgot 1 summary/);
    assert.equal((memory.store as ArrayStore).log.length, 24);
    assert.equal((await refusal(memory.forget({ block: "0-1" }))).code, "memory_block_invalid");
  });
});

describe("wake, visibility, recall and zoom", () => {
  it("explains the format and points to search for team facts", async () => {
    const memory = await filled(DEFAULT_LIMITS, [{ text: '"no own sounds"', tag: "said" }]);
    const wake = await memory.wake({ title: "Owen (person)", visible: () => true, view: "DM", now: new Date(at) });
    assert.match(wake.text, /^# Memory: Owen \(person\)/);
    assert.match(wake.text, /\[inferred\] a guess, check before acting/);
    assert.match(wake.text, /Team facts are not kept here/);
    assert.match(wake.text, /#0 \[said\] \[you\] "no own sounds"/);
  });

  it("shows a line only where its source is visible", async () => {
    const memory = await filled(DEFAULT_LIMITS, [
      { text: '"my wife is due in March"', tag: "said", source: dm },
      { text: "deal size is 40k", tag: "verified", source: deals },
      { text: "standup at 10", tag: "verified", source: ops },
    ]);
    const inOps = (source: Source) => source.kind === "conversation" && source.id === "C_ops";
    const wake = await memory.wake({ title: "Chief", visible: inOps, view: "#ops", now: new Date(at) });
    assert.doesNotMatch(wake.text, /wife|40k/);
    assert.match(wake.text, /standup at 10/);
    assert.equal(await memory.recall({ query: "deal", visible: inOps }), "No match.");
  });

  it("opens a summary with a hidden half into its visible half", async () => {
    const memory = await filled(tiny, [
      { text: "deal size is 40k", tag: "verified", source: deals },
      { text: "standup at 10", tag: "verified", source: ops },
      ...Array.from({ length: 22 }, (_, i) => ({ text: `f${i}`, tag: "observed" as const, source: ops })),
    ]);
    await memory.nap({ block: "0-1", text: "deal 40k; standup at 10", napper: "a", at });
    const inOps = (source: Source) => source.kind === "conversation" && source.id === "C_ops";
    const wake = await memory.wake({ title: "Chief", visible: inOps, view: "#ops", now: new Date(at) });
    assert.doesNotMatch(wake.text, /40k/);
    assert.match(wake.text, /#1 \[verified\] \[#ops\] standup at 10/);
  });

  it("renders unnapped nodes as their halves and counts pending naps", async () => {
    const memory = await filled(tiny, Array.from({ length: 24 }, (_, i) => ({ text: `line ${i}`, tag: "observed" as const })));
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at) });
    assert.match(wake.text, /#0 \[observed\] \[you\] line 0/);
    assert.match(wake.text, /naps? pending/);
  });

  it("asks no nap for a block that shows one line or none, and naps around it", async () => {
    const entries: Entry[] = Array.from({ length: 24 }, (_, id) => ({
      id,
      at,
      author: agent,
      tag: "observed" as const,
      source: dm,
      text: id < 8 && id !== 5 ? "" : `line ${id}`,
      pins: [],
      ...(id < 8 && id !== 5 ? { blanked: true } : {}),
    }));
    const limits = { ...tiny, rawMax: 4 };
    const memory = book(limits, entries);
    const pending = pendingNaps({ entries, nodes: [], limits });
    assert.deepEqual(pending.filter(([lo]) => lo < 8), []);
    assert.ok(pending.length > 0);
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at) });
    assert.match(wake.text, /#5 \[observed\] \[you\] line 5/);
    assert.doesNotMatch(wake.text, /#0 /);
  });

  it("naps a block whose half shows one line from that line", () => {
    const entries: Entry[] = Array.from({ length: 8 }, (_, id) => ({
      id,
      at,
      author: agent,
      tag: "observed" as const,
      source: dm,
      text: id < 4 && id !== 1 ? "" : `line ${id}`,
      pins: [],
      ...(id < 4 && id !== 1 ? { blanked: true } : {}),
    }));
    const limits = { ...tiny, rawMax: 4 };
    const half = checkNap({ block: [4, 8], text: "lines 4 to 7", entries, nodes: [], limits, napper: "a", at });
    const prompt = napPrompt({ block: [0, 8], entries, nodes: [half], limits, command: "siesta" });
    assert.match(prompt, /#1 \S+ \[observed\] \[you\] line 1/);
    assert.doesNotMatch(prompt, /#0 /);
    const node = checkNap({ block: [0, 8], text: "line 1; lines 4 to 7", entries, nodes: [half], limits, napper: "a", at });
    assert.deepEqual(node.tags, ["observed"]);
  });

  it("puts lines after the session start in the tail", async () => {
    const memory = await filled(DEFAULT_LIMITS, [{ text: "one", tag: "observed" }]);
    await memory.note({ text: "two", tag: "verified", author: agent, source: dm, at });
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at), since: 1 });
    assert.equal(wake.tail, "## New since this session started\n#1 [verified] [you] two");
  });

  it("lists at most three unconfirmed guesses older than a week", async () => {
    const memory = book();
    const old = "2026-10-01T00:00:00.000Z";
    for (let i = 0; i < 5; i += 1) await memory.note({ text: `guess ${i}`, tag: "inferred", author: agent, source: dm, at: old });
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at) });
    const section = wake.text.split("## Unconfirmed")[1] ?? "";
    assert.equal(section.match(/guess/g)?.length, 3);
  });

  it("recall ignores case and one typo, newest first", async () => {
    const memory = await filled(DEFAULT_LIMITS, [
      { text: "OpenClaw gateway wedges at heap cap", tag: "verified" },
      { text: "OpenClaw cron at 04:00", tag: "verified" },
    ]);
    const hits = await memory.recall({ query: "openclaw gatway", visible: () => true });
    assert.match(hits, /#0 .*wedges/);
    assert.match(hits, /1 match\./);
    const both = await memory.recall({ query: "OPENCLAW", visible: () => true });
    assert.ok(both.indexOf("#1") < both.indexOf("#0"));
  });

  it("zoom prints the node, its napper and its halves", async () => {
    const memory = await filled(tiny, Array.from({ length: 24 }, (_, i) => ({ text: `line ${i}`, tag: "observed" as const })));
    await memory.nap({ block: "0-1", text: "lines 0 and 1", napper: "agent nova", at });
    const out = await memory.zoom({ block: "0-1", visible: () => true });
    assert.match(out, /# #0-1 \[observed\] \[you\] lines 0 and 1/);
    assert.match(out, /napped by: agent nova/);
    assert.match(out, /#1 \[observed\] \[you\] line 1/);
  });
});

describe("a wake over its budget", () => {
  const lineOf = (id: number, extra: Partial<Entry> = {}): Entry => ({
    id,
    at,
    author: agent,
    tag: "observed",
    source: dm,
    text: `line ${id} ${"x".repeat(100)}`,
    pins: [],
    ...extra,
  });
  const logOf = (total: number, extra: (id: number) => Partial<Entry> = () => ({})) =>
    Array.from({ length: total }, (_, id) => lineOf(id, extra(id)));
  const limits = { ...tiny, rawMax: 16 };
  const wakeOf = (entries: Entry[], nodes: SummaryNode[], visible = (_: Source) => true) =>
    renderWake({ title: "Owen", entries, nodes, limits, visible, view: "DM", now: new Date(at), command: "laze memory" });
  const napped = (entries: Entry[], block: readonly [number, number]) =>
    checkNap({ block, text: `summary of ${block[0]} to ${block[1] - 1}`, entries, nodes: [], limits, napper: "a", at });

  it("keeps an old summary and leaves out the oldest lines without one", () => {
    const entries = logOf(200);
    const wake = wakeOf(entries, [napped(entries, [0, 16])]);
    assert.match(wake.text, /#0-15 .*summary of 0 to 15/);
    assert.doesNotMatch(wake.text, /#16 \[/);
    assert.match(wake.text, /#199 \[/);
    assert.match(wake.text, /\(\d+ older lines without a summary left out until naps catch up/);
  });

  it("counts an unopened line as pending and left out, as an opened one", () => {
    const opened = logOf(200);
    const sealed = logOf(200, (id) => (id < 120 ? { sealed: true, text: "", source: { kind: "team" } } : {}));
    assert.equal(wakeOf(sealed, []).pending, wakeOf(opened, []).pending);
    const left = (text: string) => Number(/\((\d+) older/.exec(text)?.[1]);
    assert.equal(left(wakeOf(sealed, []).text), left(wakeOf(opened, []).text));
  });

  it("asks first for the nap that takes the most lines out, the oldest of those", () => {
    const entries = logOf(200);
    const pending = pendingNaps({ entries, nodes: [], limits });
    assert.deepEqual(pending[0], [0, 16]);
    const next = pendingNaps({ entries, nodes: [napped(entries, [0, 16])], limits });
    assert.deepEqual(next[0], [16, 32]);
    const sizes = pending.filter(([lo, hi]) => hi - lo <= 16).map(([lo, hi]) => hi - lo);
    assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  });

  it("naps around a line hidden here, and never joins it", () => {
    const entries = logOf(200, (id) => ({ source: id === 5 ? deals : ops }));
    const inOps = (source: Source) => source.kind === "conversation" && source.id === "C_ops";
    const pending = pendingNaps({ entries, nodes: [], limits, visible: inOps });
    assert.ok(pending.length > 0);
    assert.ok(pending.every(([lo, hi]) => hi <= 5 || lo > 5));
    assert.ok(pending.some(([lo, hi]) => lo === 0 && hi === 4));
    assert.ok(pendingNaps({ entries, nodes: [], limits }).some(([lo, hi]) => lo === 0 && hi === 16));
  });

  it("asks for the parts of a summary that is hidden here", () => {
    const entries = logOf(200, (id) => ({ source: id === 5 ? deals : ops }));
    const inOps = (source: Source) => source.kind === "conversation" && source.id === "C_ops";
    const pending = pendingNaps({ entries, nodes: [napped(entries, [0, 16])], limits, visible: inOps });
    assert.ok(pending.some(([lo, hi]) => lo === 8 && hi === 16));
  });

  it("refuses a nap of a block with a line hidden here, and says the one to do", async () => {
    const entries = logOf(200, (id) => ({ source: id === 5 ? deals : ops }));
    const inOps = (source: Source) => source.kind === "conversation" && source.id === "C_ops";
    const memory = new MemoryBook({ store: new ArrayStore({ entries }), limits, command: "laze memory", visibleHere: () => inOps });
    const error = await refusal(memory.nap({ block: "0-15", text: "x", napper: "a", at }));
    assert.match(error.message, /the next is 16-31/);
    const { message } = await memory.nap({ napper: "a", at });
    assert.match(message, /Compress memories #16-31/);
  });

  it("empties the queue when every nap offered is done, and the wake then fits", async () => {
    const entries = logOf(300);
    const memory = new MemoryBook({ store: new ArrayStore({ entries }), limits, command: "laze memory" });
    for (let i = 0; i < 100; i += 1) {
      const block = /nap (\d+-\d+) "/.exec((await memory.nap({ napper: "a", at })).message)?.[1];
      if (!block) break;
      await memory.nap({ block, text: `summary of ${block}`, napper: "a", at });
    }
    const wake = await memory.wake({ title: "Owen", visible: () => true, view: "DM", now: new Date(at) });
    assert.equal(wake.pending, 0);
    assert.doesNotMatch(wake.text, /left out/);
  });
});

describe("markdown and capture", () => {
  it("round-trips the log through markdown", async () => {
    const memory = await filled(DEFAULT_LIMITS, [
      { text: "Fix: `a --b`", tag: "verified", pins: ["a --b"], source: ops },
      { text: '"xy"', tag: "said" },
    ]);
    const log = (memory.store as ArrayStore).log;
    const markdown = logToMarkdown(log);
    assert.match(markdown, /^## #0 · 2026-10-27 09:00Z · agent Chief · \[verified\] \[#ops\]/);
    assert.deepEqual(logFromMarkdown(markdown), log);
  });

  it("finds rule-like sentences in a person's message", () => {
    assert.deepEqual(ruleCandidates("Thanks! From now on, never post in #general without asking. Cool."), [
      "From now on, never post in #general without asking.",
    ]);
    assert.deepEqual(ruleCandidates("Looks good to me."), []);
  });

  it("proposes only compaction rules memory does not hold", async () => {
    const memory = await filled(DEFAULT_LIMITS, [{ text: "always run the gates before pushing", tag: "verified" }]);
    const missing = rulesMissing({
      rules: ["Always run gates before pushing", "Never print secrets"],
      entries: (memory.store as ArrayStore).log,
    });
    assert.deepEqual(missing, ["Never print secrets"]);
  });
});
