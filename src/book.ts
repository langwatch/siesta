import {
  checkTarget,
  type NoteInput,
  nodesAbove,
  nodesFrom,
  prepareNote,
  rootOf,
} from "./log.ts";
import { checkNap, isOpened, napPrompt, pendingNaps } from "./nap.ts";
import { checkLine } from "./text.ts";
import { type Block, blockName, parseBlock } from "./tree.ts";
import {
  type Author,
  type Entry,
  type Limits,
  MemoryError,
  type Provenance,
  type Source,
  type SummaryNode,
} from "./types.ts";
import { recall, renderWake, type Visible, type Wake, zoom } from "./wake.ts";

/**
 * Where one layer's log and summaries live. Laze keeps them in Postgres, the CLI in files.
 * `append` assigns ids in order under the store's own lock and returns the stored entries.
 */
export interface MemoryStore {
  entries(): Promise<readonly Entry[]>;
  nodes(): Promise<readonly SummaryNode[]>;
  /** Both at once, for a store that decides what to open of one from the other. */
  snapshot?(): Promise<{ readonly entries: readonly Entry[]; readonly nodes: readonly SummaryNode[] }>;
  append(entries: readonly Omit<Entry, "id">[]): Promise<readonly Entry[]>;
  /** Bulk load with ids kept; refuses unless the log is empty. */
  importEntries(entries: readonly Entry[]): Promise<void>;
  /** Stores a node; false when one is already there. */
  putNode(node: SummaryNode): Promise<boolean>;
  dropNodes(blocks: readonly Block[]): Promise<void>;
  /** Blanks an entry's text and pins for a removal; the entry and its id stay. */
  blank(id: number): Promise<void>;
}

/** What may be read where the commands run; a host may need the log to answer. */
export type VisibleHere = (log: {
  readonly entries: readonly Entry[];
  readonly nodes: readonly SummaryNode[];
}) => Visible | Promise<Visible>;

export type Outcome = { readonly message: string; readonly nextNap?: string | undefined };

/** One layer of memory over a store: the commands of `laze memory`. */
export class MemoryBook {
  readonly store: MemoryStore;
  readonly limits: Limits;
  readonly command: string;
  /** Naps join only lines this shows; everything shows by default. */
  readonly visibleHere: VisibleHere;
  constructor({ store, limits, command, visibleHere = () => () => true }: {
    store: MemoryStore;
    limits: Limits;
    command: string;
    visibleHere?: VisibleHere;
  }) {
    this.store = store;
    this.limits = limits;
    this.command = command;
    this.visibleHere = visibleHere;
  }

  private async readBoth() {
    const [entries, nodes] = await Promise.all([this.store.entries(), this.store.nodes()]);
    return { entries, nodes };
  }

  private async load() {
    const { entries, nodes } = this.store.snapshot ? await this.store.snapshot() : await this.readBoth();
    entries.forEach((entry, index) => {
      if (entry.id !== index) throw new Error(`memory log is not dense at #${index}`);
    });
    return { entries, nodes };
  }

  /** The naps to do here, and the first one whose entries are all opened. */
  private async naps() {
    const { entries, nodes } = await this.load();
    const limits = this.limits;
    const visible = await this.visibleHere({ entries, nodes });
    const pending = pendingNaps({ entries, nodes, limits, visible });
    const next = pending.find((block) => isOpened({ block, entries, nodes, limits }));
    return { entries, nodes, pending, next };
  }

  /** The prompt of the next nap, or undefined when none is left to do here. */
  async nextNap(): Promise<string | undefined> {
    const { entries, nodes, pending, next } = await this.naps();
    if (!next) return undefined;
    return napPrompt({ block: next, entries, nodes, limits: this.limits, command: this.command, left: pending.length - 1 });
  }

  async note(input: NoteInput): Promise<Outcome & { entry: Entry }> {
    const prepared = prepareNote({ input, entryBytes: this.limits.entryBytes });
    const [entry] = await this.store.append([prepared]);
    if (!entry) throw new Error("the store appended nothing");
    return { entry, message: `Saved as #${entry.id}.`, nextNap: await this.nextNap() };
  }

  async correct({
    id,
    text,
    tag,
    author,
    source,
    pins,
    at,
  }: {
    id: number;
    text: string;
    tag: Provenance | undefined;
    author: Author;
    source: Source;
    pins?: readonly string[];
    at: string;
  }): Promise<Outcome & { entry: Entry; dropped: readonly Block[] }> {
    const before = await this.load();
    checkTarget({ entries: before.entries, id });
    const target = rootOf({ entries: before.entries, id });
    const prepared = prepareNote({
      input: { text, tag, author, source, pins: pins ?? [], at, origin: `correction of #${target}` },
      entryBytes: this.limits.entryBytes,
    });
    const [entry] = await this.store.append([{ ...prepared, corrects: target }]);
    if (!entry) throw new Error("the store appended nothing");
    const dropped = nodesAbove({ nodes: before.nodes, id: target, total: entry.id + 1 });
    await this.store.dropNodes(dropped);
    const rebuilt = dropped.length > 0 ? `\ndropped ${dropped.map(blockName).join(" · ")}: nap them again.` : "";
    return {
      entry,
      dropped,
      message: `appended #${entry.id} [${entry.tag}] correction of #${target}${rebuilt}`,
      nextNap: await this.nextNap(),
    };
  }

  async remove({ id, author, at }: { id: number; author: Author; at: string }): Promise<Outcome & { dropped: readonly Block[] }> {
    const before = await this.load();
    const target = checkTarget({ entries: before.entries, id });
    const [entry] = await this.store.append([
      {
        at,
        author,
        tag: "observed",
        source: target.source,
        text: `removed #${id}`,
        pins: [],
        removes: id,
      },
    ]);
    if (!entry) throw new Error("the store appended nothing");
    await this.store.blank(id);
    const dropped = nodesAbove({ nodes: before.nodes, id, total: entry.id + 1 });
    await this.store.dropNodes(dropped);
    return { dropped, message: `removed #${id} (#${entry.id})`, nextNap: await this.nextNap() };
  }

  async nap({ block: name, text, napper, at }: { block?: string | undefined; text?: string | undefined; napper: string; at: string }): Promise<Outcome> {
    const { entries, nodes, next } = await this.naps();
    if (name === undefined || text === undefined) {
      const next = await this.nextNap();
      return { message: next ?? "Nothing left to compress." };
    }
    const block = parseBlock(name);
    if (!next) return { message: "Nothing left to compress." };
    if (block[0] !== next[0] || block[1] !== next[1]) {
      if (nodes.some((node) => node.lo === block[0] && node.hi === block[1])) {
        return { message: `${blockName(block).slice(1)} is already settled.`, nextNap: await this.nextNap() };
      }
      throw new MemoryError(
        "memory_block_invalid",
        `Wrong block: ${name}. Naps go in order; the next is ${blockName(next).slice(1)}. Run: ${this.command} nap`,
      );
    }
    const node = checkNap({ block, text, entries, nodes, limits: this.limits, napper, at });
    const saved = await this.store.putNode(node);
    return {
      message: saved ? `${blockName(block).slice(1)} saved (${node.checks}).` : `${blockName(block).slice(1)} was settled meanwhile.`,
      nextNap: await this.nextNap(),
    };
  }

  async forget({ block: name }: { block: string }): Promise<Outcome> {
    const block = parseBlock(name);
    const { nodes } = await this.load();
    const dropped = nodesFrom({ nodes, block });
    if (dropped.length === 0) throw new MemoryError("memory_block_invalid", `No summary at ${name}.`);
    await this.store.dropNodes(dropped);
    return {
      message: `Forgot ${dropped.length} summar${dropped.length === 1 ? "y" : "ies"}, from ${blockName(block).slice(1)} up. The log is untouched.`,
      nextNap: await this.nextNap(),
    };
  }

  async zoom({ block, visible }: { block: string; visible: Visible }): Promise<string> {
    const { entries, nodes } = await this.load();
    return zoom({ block: parseBlock(block), entries, nodes, visible });
  }

  async recall({ query, visible }: { query: string; visible: Visible }): Promise<string> {
    const { entries } = await this.load();
    return recall({ query: checkLine({ text: query, limit: 1000 }), entries, visible });
  }

  async wake({
    title,
    visible,
    view,
    now,
    since,
    pending,
  }: {
    title: string;
    visible: Visible;
    view: string;
    now: Date;
    since?: number;
    pending?: number;
  }): Promise<Wake> {
    const { entries, nodes } = await this.load();
    return renderWake({
      title,
      entries,
      nodes,
      limits: this.limits,
      visible,
      view,
      now,
      command: this.command,
      ...(since !== undefined ? { since } : {}),
      ...(pending !== undefined ? { pending } : {}),
    });
  }
}

/** A store held in memory: for tests and for hosts that load and save around one command. */
export class ArrayStore implements MemoryStore {
  log: Entry[];
  tree: SummaryNode[];
  constructor({ entries = [], nodes = [] }: { entries?: Entry[]; nodes?: SummaryNode[] } = {}) {
    this.log = entries;
    this.tree = nodes;
  }
  async entries() {
    return this.log;
  }
  async nodes() {
    return this.tree;
  }
  async append(entries: readonly Omit<Entry, "id">[]) {
    const out = entries.map((entry, index): Entry => ({ ...entry, id: this.log.length + index }));
    this.log.push(...out);
    return out;
  }
  async importEntries(entries: readonly Entry[]) {
    if (this.log.length > 0) throw new MemoryError("memory_import_not_empty", "This memory already has entries.");
    this.log.push(...entries);
  }
  async putNode(node: SummaryNode) {
    if (this.tree.some((have) => have.lo === node.lo && have.hi === node.hi)) return false;
    this.tree.push(node);
    return true;
  }
  async dropNodes(blocks: readonly Block[]) {
    const gone = new Set(blocks.map(([lo, hi]) => `${lo}-${hi}`));
    this.tree = this.tree.filter((node) => !gone.has(`${node.lo}-${node.hi}`));
  }
  async blank(id: number) {
    const entry = this.log[id];
    if (entry) this.log[id] = { ...entry, text: "", pins: [], blanked: true };
  }
}
