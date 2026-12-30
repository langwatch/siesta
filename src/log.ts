import {
  backticksOf,
  bytesOf,
  checkLine,
  containsVerbatim,
  quotesOf,
  sourceKey,
  uniq,
} from "./text.ts";
import { type Block, blocksAbove } from "./tree.ts";
import {
  type Author,
  type Entry,
  MemoryError,
  PROVENANCES,
  type Provenance,
  type Source,
  type SummaryNode,
} from "./types.ts";

/** An entry as summaries and the wake read it: corrections applied, removals hidden. */
export type EntryView = {
  readonly entry: Entry;
  readonly text: string;
  readonly tag: Provenance;
  readonly pins: readonly string[];
  /** Sources of the entry and of the correction that replaced its text. */
  readonly sources: readonly Source[];
  readonly correctedBy?: number;
  readonly removed: boolean;
  /** A correction or removal entry: its effect is shown at its target, so it says nothing itself. */
  readonly applied: boolean;
};

/** The id an edit should target: corrections of corrections go to the first entry. */
export function rootOf({ entries, id }: { entries: readonly Entry[]; id: number }): number {
  let current = entries[id];
  const seen = new Set<number>();
  while (current?.corrects !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    current = entries[current.corrects];
  }
  return current?.id ?? id;
}

export function viewsOf({ entries }: { entries: readonly Entry[] }): EntryView[] {
  const latest = new Map<number, Entry>();
  const removed = new Set<number>();
  for (const entry of entries) {
    if (entry.corrects !== undefined) latest.set(entry.corrects, entry);
    if (entry.removes !== undefined) removed.add(entry.removes);
  }
  return entries.map((entry) => {
    const applied =
      (entry.corrects !== undefined && entry.corrects < entry.id) ||
      (entry.removes !== undefined && entry.removes < entry.id);
    const fix = latest.get(entry.id);
    const isRemoved = removed.has(entry.id) || entry.blanked === true;
    return {
      entry,
      text: isRemoved ? "" : (fix?.text ?? entry.text),
      tag: fix?.tag ?? entry.tag,
      pins: isRemoved ? [] : (fix?.pins ?? entry.pins),
      sources: uniq(fix ? [entry.source, fix.source] : [entry.source], sourceKey),
      ...(fix ? { correctedBy: fix.id } : {}),
      removed: isRemoved,
      applied,
    };
  });
}

export type NoteInput = {
  readonly text: string;
  readonly tag: Provenance | undefined;
  readonly author: Author;
  readonly source: Source;
  readonly pins?: readonly string[];
  readonly origin?: string;
  readonly at: string;
};

/** Validates a note and returns the entry to append, without its id. */
export function prepareNote({
  input,
  entryBytes,
}: {
  input: NoteInput;
  entryBytes: number;
}): Omit<Entry, "id"> {
  if (!input.tag || !PROVENANCES.includes(input.tag)) {
    throw new MemoryError(
      "memory_entry_invalid",
      `Every entry needs one provenance: ${PROVENANCES.map((tag) => `--${tag}`).join(", ")}.`,
    );
  }
  const text = checkLine({ text: input.text, limit: entryBytes });
  if (input.tag === "said" && quotesOf(text).length === 0) {
    throw new MemoryError(
      "memory_entry_invalid",
      `a [said] entry quotes the person's words in double quotes, like: "never deploy on Fridays"`,
    );
  }
  const pins = uniq([...(input.pins ?? []).map((pin) => pin.trim()).filter(Boolean)]);
  for (const pin of pins) {
    if (!containsVerbatim(text, pin)) {
      throw new MemoryError("memory_entry_invalid", `the pin is not part of the line: \`${pin}\``);
    }
  }
  return {
    at: input.at,
    author: input.author,
    tag: input.tag,
    source: input.source,
    text,
    pins: uniq([...pins, ...(/!pin\b/.test(text) ? backticksOf(text) : [])]),
    ...(input.origin ? { origin: input.origin } : {}),
  };
}

/** Summary nodes that hold entry `id` and exist: a correction or removal drops them all. */
export function nodesAbove({
  nodes,
  id,
  total,
}: {
  nodes: readonly SummaryNode[];
  id: number;
  total: number;
}): Block[] {
  const above = new Set(blocksAbove({ id, total }).map(([lo, hi]) => `${lo}-${hi}`));
  return nodes
    .filter((node) => above.has(`${node.lo}-${node.hi}`))
    .map((node): Block => [node.lo, node.hi])
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
}

/** Nodes at or above a block: what `forget` drops. */
export function nodesFrom({ nodes, block }: { nodes: readonly SummaryNode[]; block: Block }): Block[] {
  const [lo, hi] = block;
  return nodes
    .filter((node) => node.lo <= lo && node.hi >= hi)
    .map((node): Block => [node.lo, node.hi])
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
}

export function checkTarget({ entries, id }: { entries: readonly Entry[]; id: number }): Entry {
  const entry = Number.isInteger(id) ? entries[id] : undefined;
  if (!entry) throw new MemoryError("memory_entry_not_found", `No entry #${id}. The log holds #0 to #${entries.length - 1}.`);
  return entry;
}

/** What a kept span takes beyond its own bytes: its two marks and a space. */
const SPAN_MARKS = 3;

/** The room the spans a nap must keep take in its line. */
export const requiredBytes = (spans: readonly string[]): number =>
  uniq(spans).reduce((sum, span) => sum + bytesOf(span) + SPAN_MARKS, 0);
