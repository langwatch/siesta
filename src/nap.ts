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
import { type Block, blockName, cover, halvesOf, neededBlocks } from "./tree.ts";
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

/** The summaries the wake needs that are not napped yet, in the order they must be napped. */
export function pendingNaps({
  entries,
  nodes,
  limits,
}: {
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  limits: Limits;
}): Block[] {
  const have = nodeMap(nodes);
  const views = viewsOf({ entries });
  const blocks = cover({ total: entries.length, lines: linesFor(limits.wakeTokens) });
  return neededBlocks({ blocks, rawMax: limits.rawMax }).filter(
    (block) => !have.has(keyOf(block)) && liveIn({ block, views }) > 1,
  );
}

/** Entries a block still shows: a block with one or none renders as is and needs no nap. */
const liveIn = ({ block: [lo, hi], views }: { block: Block; views: readonly EntryView[] }): number =>
  views.slice(lo, hi).filter((view) => !view.removed && !view.applied).length;

type Inputs = {
  lines: string[];
  tags: Provenance[];
  sources: Source[];
  pins: string[];
  quotes: string[];
  inferredFrom: string[];
};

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
  const out: Inputs = { lines: [], tags: [], sources: [], pins: [], quotes: [], inferredFrom: [] };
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
  out.pins = uniq(out.pins);
  out.quotes = uniq(out.quotes);
  return out;
}

export const napLimit = ({ inputs, limits }: { inputs: Pick<Inputs, "pins" | "quotes">; limits: Limits }) =>
  limits.entryBytes + requiredBytes([...inputs.pins, ...inputs.quotes]);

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
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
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
    checks: `${plural(inputs.quotes.length, "quote")} kept, ${plural(inputs.pins.length, "pin")} kept, ${inputs.inferredFrom.length} inferred`,
  };
}
