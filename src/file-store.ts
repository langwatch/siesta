import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { MemoryStore } from "./book.ts";
import { entryToMarkdown, logFromMarkdown, logToMarkdown, nodeFromMarkdown, nodeToMarkdown } from "./format.ts";
import type { Block } from "./tree.ts";
import { type Entry, MemoryError, type SummaryNode } from "./types.ts";

function withLock<T>(dir: string, run: () => T): T {
  const lock = join(dir, ".lock");
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (Date.now() - started > 10_000) throw new MemoryError("memory_locked", `${lock} is held; remove it if no command runs.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return run();
  } finally {
    rmdirSync(lock);
  }
}

/** One layer in a folder: LOG.md (append-only) and tree/<lo>-<hi>.md per summary. */
export class FileStore implements MemoryStore {
  readonly dir: string;
  constructor({ dir }: { dir: string }) {
    if (!existsSync(join(dir, "LOG.md"))) {
      throw new MemoryError("memory_not_found", `No memory at ${dir}. Create one with: SIESTA_DIR=${dir} siesta init`);
    }
    this.dir = dir;
  }

  static init({ dir }: { dir: string }): FileStore {
    mkdirSync(join(dir, "tree"), { recursive: true });
    if (!existsSync(join(dir, "LOG.md"))) writeFileSync(join(dir, "LOG.md"), "");
    return new FileStore({ dir });
  }

  private readLog(): Entry[] {
    return logFromMarkdown(readFileSync(join(this.dir, "LOG.md"), "utf8"));
  }

  async entries() {
    return this.readLog();
  }

  async nodes() {
    const tree = join(this.dir, "tree");
    if (!existsSync(tree)) return [];
    return readdirSync(tree)
      .filter((name) => name.endsWith(".md"))
      .map((name) => nodeFromMarkdown(readFileSync(join(tree, name), "utf8")));
  }

  async append(entries: readonly Omit<Entry, "id">[]) {
    return withLock(this.dir, () => {
      const base = this.readLog().length;
      const out = entries.map((entry, index): Entry => ({ ...entry, id: base + index }));
      appendFileSync(join(this.dir, "LOG.md"), out.map((entry) => `${entryToMarkdown(entry)}\n`).join(""));
      return out;
    });
  }

  async importEntries(entries: readonly Entry[]) {
    withLock(this.dir, () => {
      if (this.readLog().length > 0) throw new MemoryError("memory_import_not_empty", "This memory already has entries.");
      writeFileSync(join(this.dir, "LOG.md"), `${logToMarkdown(entries)}\n`);
    });
  }

  async putNode(node: SummaryNode) {
    const path = join(this.dir, "tree", `${node.lo}-${node.hi - 1}.md`);
    return withLock(this.dir, () => {
      if (existsSync(path)) return false;
      writeFileSync(path, nodeToMarkdown(node));
      return true;
    });
  }

  async dropNodes(blocks: readonly Block[]) {
    withLock(this.dir, () => {
      for (const [lo, hi] of blocks) rmSync(join(this.dir, "tree", `${lo}-${hi - 1}.md`), { force: true });
    });
  }

  /** The one rewrite of LOG.md: a removal blanks the removed entry's text. */
  async blank(id: number) {
    withLock(this.dir, () => {
      const log = this.readLog().map((entry) =>
        entry.id === id ? { ...entry, text: "", pins: [], blanked: true } : entry,
      );
      writeFileSync(join(this.dir, "LOG.md"), `${logToMarkdown(log)}\n`);
    });
  }
}
