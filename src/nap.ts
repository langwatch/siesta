import { type EntryView, requiredBytes, viewsOf } from "./log.ts";
import {
  bytesOf,
  containsVerbatim,
  pastLimit,
  quotesOf,
  sourceKey,
  sourceTag,
  tagText,
  uniq,
} from "./text.ts";
import { type Block, blockName, cover, halvesOf } from "./tree.ts";
import {
  type Entry,
  type Limits,
  MemoryError,
  PROVENANCES,
  type Provenance,
  type Source,
  type SummaryNode,
} from "./types.ts";

/** Average bytes of one wake line, to turn a token budget into a line budget. */
export const LINE_BYTES = 300;
export const linesFor = (tokens: number): number => Math.max(8, Math.floor((tokens * 4) / LINE_BYTES));

const keyOf = ([lo, hi]: Block) => `${lo}-${hi}`;
export const nodeMap = (nodes: readonly SummaryNode[]) =>
  new Map(nodes.map((node) => [keyOf([node.lo, node.hi]), node]));

/** The host's live check: may every person in this conversation read this source now? */
export type Visible = (source: Source) => boolean;

const live = (view: EntryView): boolean => !view.removed && !view.applied;

/** Entries a block still shows: a block with one or none renders as is and needs no nap. */
const liveIn = ({ block: [lo, hi], views }: { block: Block; views: readonly EntryView[] }): number =>
  views.slice(lo, hi).filter(live).length;

/**
 * The summaries the wake needs here that are not napped yet, in the order to nap them: the one
 * that takes the most lines out of the wake first, then the oldest. With `visible`, a block that
 * holds a line hidden here is opened into its halves, so a nap never joins a line someone here
 * may not read and never waits for one. A sealed line counts as visible until it is opened.
 */
export function pendingNaps({
  entries,
  nodes,
  limits,
  visible = () => true,
}: {
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  limits: Limits;
  visible?: Visible;
}): Block[] {
  const have = nodeMap(nodes);
  const views = viewsOf({ entries });
  const shownHere = (view: EntryView) => view.entry.sealed === true || view.sources.every(visible);
  const showsHere = (block: Block): boolean => {
    const node = have.get(keyOf(block));
    if (node) return node.sources.every(visible);
    const [lo, hi] = block;
    if (hi - lo <= limits.rawMax) return views.slice(lo, hi).filter(live).every(shownHere);
    return halvesOf(block).every(showsHere);
  };
  /** Lines the wake prints for a block today. */
  const linesOf = (block: Block): number => {
    const node = have.get(keyOf(block));
    if (node?.sources.every(visible)) return 1;
    if (block[1] - block[0] === 1) return views.slice(...block).filter((view) => live(view) && shownHere(view)).length;
    return halvesOf(block).reduce((sum, half) => sum + linesOf(half), 0);
  };
  const ready = (block: Block): boolean =>
    block[1] - block[0] <= limits.rawMax ||
    halvesOf(block).every((half) => have.has(keyOf(half)) || liveIn({ block: half, views }) <= 1);
  const out = new Map<string, Block>();
  const visit = (block: Block): void => {
    const size = block[1] - block[0];
    if (size < 2 || liveIn({ block, views }) <= 1) return;
    const node = have.get(keyOf(block));
    if (node?.sources.every(visible)) return;
    const napped = node === undefined && showsHere(block);
    if (napped) out.set(keyOf(block), block);
    if (!napped || size > limits.rawMax) for (const half of halvesOf(block)) visit(half);
  };
  for (const block of cover({ total: entries.length, lines: linesFor(limits.wakeTokens) })) visit(block);
  return [...out.values()]
    .map((block) => ({ block, ready: ready(block), lines: linesOf(block) }))
    .sort((a, b) => Number(b.ready) - Number(a.ready) || (a.ready ? b.lines - a.lines : a.block[1] - a.block[0] - (b.block[1] - b.block[0])) || a.block[0] - b.block[0])
    .map(({ block }) => block);
}

/** Whether the host opened everything a nap of this block reads. */
export function isOpened({
  block,
  entries,
  nodes,
  limits,
}: {
  block: Block;
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  limits: Limits;
}): boolean {
  return rawRangesOf({ block, nodes, limits }).every(([lo, hi]) => entries.slice(lo, hi).every((entry) => !entry.sealed));
}

/** The entries a nap of this block reads as they are: all of a small block, a large one's halves without a summary. */
export function rawRangesOf({
  block,
  nodes,
  limits,
}: {
  block: Block;
  nodes: readonly SummaryNode[];
  limits: Limits;
}): Block[] {
  if (block[1] - block[0] <= limits.rawMax) return [block];
  const have = nodeMap(nodes);
  return halvesOf(block).filter((half) => !have.has(keyOf(half)));
}

type Inputs = {
  lines: string[];
  tags: Provenance[];
  sources: Source[];
  pins: string[];
  quotes: string[];
  inferredFrom: string[];
  /** Older quotes and pins let go so the line stays within `napBytes`. */
  letGo: number;
};

/**
 * The spans a nap must keep, within the longest line one is offered: the oldest quotes are let
 * go first, then the oldest pins. The log still holds every one of them.
 */
function withinNapBytes({ pins, quotes, limits }: { pins: readonly string[]; quotes: readonly string[]; limits: Limits }) {
  const room = limits.napBytes - limits.entryBytes;
  const keptPins = [...pins];
  const keptQuotes = [...quotes];
  while (keptPins.length + keptQuotes.length > 0 && requiredBytes([...keptPins, ...keptQuotes]) > room) {
    (keptQuotes.length > 0 ? keptQuotes : keptPins).shift();
  }
  const letGo = pins.length + quotes.length - keptPins.length - keptQuotes.length;
  return { pins: keptPins, quotes: keptQuotes, letGo };
}

function viewLine(view: EntryView): string {
  const { entry } = view;
  if (view.removed) return `#${entry.id} (removed)`;
  if (view.applied && entry.corrects !== undefined) return `#${entry.id} (correction of #${entry.corrects}, applied there)`;
  if (view.applied && entry.removes !== undefined) return `#${entry.id} (removal of #${entry.removes})`;
  const corrected = view.correctedBy !== undefined ? ` (corrected by #${view.correctedBy})` : "";
  const scope = view.sources.map(sourceTag).join(" ");
  return `#${entry.id} ${entry.at.slice(0, 10)} [${view.tag}] ${scope} ${view.text}${corrected}`;
}

function inputsOf({
  block,
  views,
  nodes,
  limits,
}: {
  block: Block;
  views: readonly EntryView[];
  nodes: ReadonlyMap<string, SummaryNode>;
  limits: Limits;
}): Inputs {
  const [lo, hi] = block;
  const out: Inputs = { lines: [], tags: [], sources: [], pins: [], quotes: [], inferredFrom: [], letGo: 0 };
  const raw = (from: number, to: number, liveOnly = false) => {
    for (const view of views.slice(from, to)) {
      const dead = view.removed || view.applied;
      if (dead && liveOnly) continue;
      out.lines.push(viewLine(view));
      if (dead) continue;
      out.tags.push(view.tag);
      out.sources.push(...view.sources);
      out.pins.push(...view.pins);
      if (view.tag === "said" || view.tag === "decided") out.quotes.push(...quotesOf(view.text));
      if (view.tag === "inferred") out.inferredFrom.push(`#${view.entry.id} [inferred] "${view.text}"`);
    }
  };
  if (hi - lo <= limits.rawMax) {
    raw(lo, hi);
  } else {
    for (const half of halvesOf(block)) {
      const node = nodes.get(keyOf(half));
      if (!node && liveIn({ block: half, views }) <= 1) {
        raw(half[0], half[1], true);
        continue;
      }
      if (!node) {
        throw new MemoryError("memory_nap_refused", `${blockName(half)} is not napped yet: nap it first.`);
      }
      out.lines.push(`${blockName(half)} ${tagText(node.tags)} ${node.sources.map(sourceTag).join(" ")} ${node.text}`);
      out.tags.push(...node.tags);
      out.sources.push(...node.sources);
      out.pins.push(...node.pins);
      out.quotes.push(...node.quotes);
      if (node.tags.includes("inferred")) out.inferredFrom.push(`${blockName(half)} [inferred] "${node.text}"`);
    }
  }
  out.tags = PROVENANCES.filter((tag) => out.tags.includes(tag));
  out.sources = uniq(out.sources, sourceKey);
  return { ...out, ...withinNapBytes({ pins: uniq(out.pins), quotes: uniq(out.quotes), limits }) };
}

export const napLimit = ({ inputs, limits }: { inputs: Pick<Inputs, "pins" | "quotes">; limits: Limits }) =>
  limits.entryBytes + requiredBytes([...inputs.pins, ...inputs.quotes]);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The prompt for the next nap, as the tool prints it to the working agent. */
export function napPrompt({
  block,
  entries,
  nodes,
  limits,
  command,
  left = 0,
}: {
  block: Block;
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  limits: Limits;
  command: string;
  left?: number;
}): string {
  const inputs = inputsOf({ block, views: viewsOf({ entries }), nodes: nodeMap(nodes), limits });
  const name = blockName(block).slice(1);
  const keep: string[] = [];
  for (const quote of inputs.quotes) keep.push(`  quote  "${quote}"`);
  for (const pin of inputs.pins) keep.push(`  pin    \`${pin}\``);
  return [
    `Compress memories #${name} into one line of at most ${napLimit({ inputs, limits })} bytes.`,
    "Keep what has lasting effect, drop what does not. Invent nothing. Later lines win over earlier ones.",
    ...(inputs.inferredFrom.length > 0 && inputs.tags.some((tag) => tag !== "inferred")
      ? ["Keep the [inferred] tag on the clause that came from a guess."]
      : []),
    "",
    ...inputs.lines.map((line) => `  ${line}`),
    ...(keep.length > 0 ? ["", "Keep verbatim:", ...keep] : []),
    ...(inputs.letGo > 0
      ? [`${plural(inputs.letGo, "older quote or pin", "older quotes and pins")} need not stay word for word: the log keeps them.`]
      : []),
    "",
    ...(left > 0 ? [`${left === 1 ? "1 nap remains" : `${left} naps remain`} after this one.`] : []),
    `Run: ${command} nap ${name} "<your line>"`,
  ].join("\n");
}

/** Checks a nap with string and tag rules only, and returns the node to store. */
export function checkNap({
  block,
  text,
  entries,
  nodes,
  limits,
  napper,
  at,
}: {
  block: Block;
  text: string;
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  limits: Limits;
  napper: string;
  at: string;
}): SummaryNode {
  const name = blockName(block).slice(1);
  const line = text.trim();
  if (!line || /[\r\n]/.test(line)) {
    throw new MemoryError("memory_nap_refused", `refused: a nap is one line of text. Nothing was written.`);
  }
  const inputs = inputsOf({ block, views: viewsOf({ entries }), nodes: nodeMap(nodes), limits });
  const problems: string[] = [];
  const missingPins = inputs.pins.filter((pin) => !containsVerbatim(line, pin));
  const missingQuotes = inputs.quotes.filter((quote) => !containsVerbatim(line, quote));
  for (const pin of missingPins) problems.push(`  pin missing:\n    \`${pin}\``);
  for (const quote of missingQuotes) problems.push(`  quote missing:\n    "${quote}"`);
  if (problems.length > 0) {
    const count = missingPins.length + missingQuotes.length;
    throw new MemoryError(
      "memory_nap_refused",
      `refused: nap ${name} loses ${count} verbatim span${count === 1 ? "" : "s"}\n${problems.join("\n")}\nfix the line and run the same command again. Nothing was written.`,
    );
  }
  const mixed = inputs.inferredFrom.length > 0 && inputs.tags.some((tag) => tag !== "inferred");
  if (mixed && !line.includes("[inferred]")) {
    throw new MemoryError(
      "memory_nap_refused",
      `refused: nap ${name} turns an [inferred] entry into a plain fact\n  ${inputs.inferredFrom.join("\n  ")}\nkeep the tag on that clause, for example: "... [inferred] <the guess> ...". Nothing was written.`,
    );
  }
  const limit = napLimit({ inputs, limits });
  const size = bytesOf(line);
  if (size > limit) {
    throw new MemoryError(
      "memory_nap_refused",
      `refused: ${size} bytes, limit ${limit}\n  over the limit: "…${pastLimit(line, limit)}"\ncut ${size - limit} bytes and run again. Nothing was written.`,
    );
  }
  return {
    lo: block[0],
    hi: block[1],
    text: line,
    tags: inputs.tags,
    sources: inputs.sources,
    pins: inputs.pins,
    quotes: inputs.quotes,
    napper,
    at,
    checks: `${plural(inputs.quotes.length, "quote")} kept, ${plural(inputs.pins.length, "pin")} kept, ${inputs.inferredFrom.length} inferred${inputs.letGo > 0 ? `, ${inputs.letGo} left to the log` : ""}`,
  };
}
