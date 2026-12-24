import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ArrayStore, DEFAULT_LIMITS, MemoryBook, parseOptMemLog, readOptMem } from "../src/index.ts";

const record = (text: string, width: number) => {
  const bytes = new TextEncoder().encode(text);
  const out = new Uint8Array(width).fill(0x20);
  out.set(bytes);
  out[width - 1] = 0x0a;
  return out;
};

function optmemDir(lines: string[], summaries: Record<number, string[]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "optmem-"));
  writeFileSync(join(dir, "LOG.txt"), Buffer.concat(lines.map((line) => record(line, 320))));
  mkdirSync(join(dir, "TREE"));
  for (const [size, texts] of Object.entries(summaries)) {
    writeFileSync(join(dir, "TREE", size), Buffer.concat(texts.map((text) => record(text, 288))));
  }
  return dir;
}

describe("OptMem import", () => {
  const lines = [
    "#0 2026-08-07 Granola API ignores limit; paginate by cursor.",
    '#1 2026-10-14 Rogerio 10-14: Laze schedules are "event-sourced, never cron".',
    "#2 2026-10-15 Rogerio 10-15: Laze specs are Gherkin first.",
    "#3 2026-10-16 Correction to #0: Granola returns 10 per page, paginate by cursor.",
    "#4 2026-10-17 LangWatch prod LWQL slots on Laze agents.",
    "#5 2026-10-18 Laze gate runs under lazegate.slice.",
  ];

  it("keeps ids and dates, reads provenance and corrections, and keeps every line private", () => {
    const { entries } = readOptMem({ dir: optmemDir(lines), at: "2026-10-27T00:00:00Z" });
    assert.deepEqual(entries.map((entry) => entry.id), [0, 1, 2, 3, 4, 5]);
    assert.equal(entries[1]?.at, "2026-10-14T00:00:00Z");
    assert.deepEqual(entries.map((entry) => entry.tag), ["unknown", "decided", "decided", "unknown", "unknown", "unknown"]);
    assert.equal(entries[3]?.corrects, 0);
    assert.deepEqual(entries.map((entry) => entry.source.kind), ["you", "you", "you", "you", "you", "you"]);
  });

  it("imports summaries with the sources and quotes of their entries", () => {
    const { nodes } = readOptMem({ dir: optmemDir(lines, { 2: ["granola and schedules", "gherkin; correction"] }), at: "x" });
    assert.equal(nodes.length, 2);
    assert.deepEqual(nodes[0]?.quotes, ["event-sourced, never cron"]);
    assert.deepEqual(nodes[0]?.sources.map((source) => source.kind), ["you"]);
  });

  it("refuses a malformed record, naming it, before anything is written", () => {
    assert.throws(() => parseOptMemLog(Buffer.concat([record(lines[0] as string, 320), record("garbage", 320)])), /record 2/);
  });

  it("refuses an import into a memory that has entries", async () => {
    const store = new ArrayStore();
    const book = new MemoryBook({ store, limits: DEFAULT_LIMITS, command: "laze memory" });
    await book.note({ text: "x1", tag: "observed", author: { kind: "agent", id: "a", name: "a" }, source: { kind: "you" }, at: "x" });
    await assert.rejects(store.importEntries([]), /already has entries/);
  });

  it("never changes the source files", () => {
    const dir = optmemDir(lines);
    const before = statSync(join(dir, "LOG.txt"));
    const bytes = readFileSync(join(dir, "LOG.txt"));
    readOptMem({ dir, at: "x" });
    const after = statSync(join(dir, "LOG.txt"));
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(readFileSync(join(dir, "LOG.txt")), bytes);
  });
});

describe("wake budget", () => {
  it("leaves out the oldest lines when missing naps would overflow the budget", async () => {
    const store = new ArrayStore();
    const book = new MemoryBook({ store, limits: { ...DEFAULT_LIMITS, wakeTokens: 600 }, command: "laze memory" });
    for (let i = 0; i < 60; i += 1) {
      await book.note({ text: `line ${i} ${"x".repeat(200)}`, tag: "observed", author: { kind: "agent", id: "a", name: "a" }, source: { kind: "you" }, at: "x" });
    }
    const wake = await book.wake({ title: "t", visible: () => true, view: "DM", now: new Date() });
    assert.match(wake.text, /older lines without a summary left out until naps catch up/);
    assert.match(wake.text, /line 59/);
    assert.doesNotMatch(wake.text, /line 0 /);
  });
});
