import { type EntryView, viewsOf } from "./log.ts";
import { linesFor, nodeMap, pendingNaps, type Visible } from "./nap.ts";
import { normalise, sourceTag, tagText } from "./text.ts";
import { type Block, blockName, cover, halvesOf } from "./tree.ts";
import {
  type Entry,
  type Limits,
  PROVENANCE_MEANING,
  PROVENANCES,
  type Source,
  type SummaryNode,
} from "./types.ts";

export type { Visible } from "./nap.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
export const UNCONFIRMED_AFTER_DAYS = 7;
export const UNCONFIRMED_MAX = 3;

function entryLine(view: EntryView): string {
  const corrected = view.correctedBy !== undefined ? ` (corrected by #${view.correctedBy})` : "";
  return `#${view.entry.id} [${view.tag}] ${view.sources.map(sourceTag).join(" ")} ${view.text}${corrected}`;
}

const nodeLine = (node: SummaryNode): string =>
  `${blockName([node.lo, node.hi])} ${tagText(node.tags)} ${node.sources.map(sourceTag).join(" ")} ${node.text}`;

/** One line of the wake. A sealed one holds the place of a line the host did not open. */
type WakeLine = Readonly<{ kind: "summary" | "entry" | "sealed"; text: string }>;

/** One block as the wake shows it: its summary when visible, else its visible parts. */
function renderBlock({
  block,
  views,
  nodes,
  visible,
}: {
  block: Block;
  views: readonly EntryView[];
  nodes: ReadonlyMap<string, SummaryNode>;
  visible: Visible;
}): WakeLine[] {
  const [lo, hi] = block;
  if (hi - lo === 1) {
    const view = views[lo];
    if (!view || view.removed || view.applied) return [];
    if (view.entry.sealed) return [{ kind: "sealed", text: "" }];
    return view.sources.every(visible) ? [{ kind: "entry", text: entryLine(view) }] : [];
  }
  const node = nodes.get(`${lo}-${hi}`);
  if (node && node.sources.every(visible)) return [{ kind: "summary", text: nodeLine(node) }];
  return halvesOf(block).flatMap((half) => renderBlock({ block: half, views, nodes, visible }));
}

export type WakeInput = {
  /** "Owen (person)" or "Chief (agent)". */
  readonly title: string;
  readonly entries: readonly Entry[];
  readonly nodes: readonly SummaryNode[];
  readonly limits: Limits;
  readonly visible: Visible;
  /** What the conversation is, for the header: "DM", "#ops". */
  readonly view: string;
  readonly now: Date;
  /** The command agents run: `laze memory`. */
  readonly command: string;
  /** Entries at or after this id go in "New since this session started". */
  readonly since?: number;
  /** Naps to ask for, when the host already counted them: 0 asks for none. */
  readonly pending?: number;
};

export type Wake = {
  /** The whole wake: header, memory, new lines, unconfirmed guesses. */
  readonly text: string;
  /** Only "New since this session started"; empty when nothing is new. */
  readonly tail: string;
  /** How many entries the log holds: the next `since`. */
  readonly total: number;
  readonly pending: number;
};

export function header({ title, command, view, at, pending }: {
  title: string;
  command: string;
  view: string;
  at: string;
  pending: number;
}): string[] {
  return [
    `# Memory: ${title}`,
    `<!-- siesta v1 · rendered ${at} · view: ${view} -->`,
    "",
    "## How to read this",
    `- Oldest first. #a-b is a summary of entries a..b; #N is one entry. Open a summary with \`${command} zoom a-b\`; search all of it with \`${command} recall <words>\`.`,
    `- Provenance: ${PROVENANCES.map((tag) => `[${tag}] ${PROVENANCE_MEANING[tag]}`).join(" · ")}.`,
    "- Scope: [you] the person's DMs only · [team] the whole workspace · [#channel] members of that channel. A line shows only where everyone here could see where it was learned.",
    '- "Quoted text" and `pinned commands` are verbatim. Copy them, never paraphrase.',
    `- Team facts are not kept here: search chat, threads and the wiki (\`laze search\`, \`laze wiki\`) with the asker's permissions. Team decisions go straight into the right wiki page.`,
    `- Wrong line? \`${command} correct <N> "..."\`. New fact? \`${command} note --<provenance> "..."\`. Never edit memory files; they are rebuilt from the log.`,
    ...(pending > 0 ? [`- ${pending} nap${pending === 1 ? "" : "s"} pending: run \`${command} nap\` when you have a moment.`] : []),
  ];
}

/** Missing naps or hidden summaries open into more lines; past this share of the budget the oldest are left out. */
export const OVER_BUDGET = 1.25;
/** The share of the budget the newest entries keep, however much the summaries take. */
export const ENTRIES_SHARE = 0.25;

/** Every summary stays; the oldest lines without one are left out when the wake is too long. */
function withinBudget({ lines, bytes, command, pending }: {
  lines: readonly WakeLine[];
  bytes: number;
  command: string;
  pending: number;
}): string[] {
  const size = (line: WakeLine) => line.text.length + 1;
  const summaries = lines.filter((line) => line.kind === "summary").reduce((sum, line) => sum + size(line), 0);
  let left = Math.max(bytes - summaries, Math.floor(bytes * ENTRIES_SHARE));
  let out = 0;
  let full = false;
  const kept: string[] = [];
  for (const line of lines.toReversed()) {
    if (line.kind !== "summary") {
      full ||= line.kind === "sealed" || size(line) > left;
      if (full) {
        out += 1;
        continue;
      }
      left -= size(line);
    }
    kept.push(line.text);
  }
  if (out === 0) return kept.reverse();
  const nap = pending > 0 ? ` until naps catch up: run \`${command} nap\`, or` : ":";
  return [`(${out} older line${out === 1 ? "" : "s"} without a summary left out${nap} \`${command} recall\` to search them)`, ...kept.reverse()];
}

export function renderWake(input: WakeInput): Wake {
  const { entries, nodes, limits, visible } = input;
  const total = entries.length;
  const upTo = Math.min(input.since ?? total, total);
  const views = viewsOf({ entries });
  const byKey = nodeMap(nodes);
  const blocks = cover({ total: upTo, lines: linesFor(limits.wakeTokens) });
  const rendered = blocks.flatMap((block) => renderBlock({ block, views, nodes: byKey, visible }));
  const pending = input.pending ?? pendingNaps({ entries, nodes, limits, visible }).length;
  const memory = withinBudget({ lines: rendered, bytes: Math.floor(limits.wakeTokens * 4 * OVER_BUDGET), command: input.command, pending });
  const fresh = views
    .slice(upTo)
    .filter((view) => !view.removed && !view.applied && view.sources.every(visible))
    .map(entryLine);
  const cutoff = input.now.getTime() - UNCONFIRMED_AFTER_DAYS * DAY_MS;
  const unconfirmed = views
    .filter(
      (view) =>
        view.tag === "inferred" &&
        !view.removed &&
        !view.applied &&
        Date.parse(view.entry.at) < cutoff &&
        view.sources.every(visible),
    )
    .slice(0, UNCONFIRMED_MAX)
    .map(entryLine);
  const tail = fresh.length > 0 ? ["## New since this session started", ...fresh].join("\n") : "";
  const text = [
    ...header({ title: input.title, command: input.command, view: input.view, at: input.now.toISOString(), pending }),
    "",
    "## Memory",
    ...(memory.length > 0 ? memory : ["(nothing yet)"]),
    ...(tail ? ["", tail] : []),
    ...(unconfirmed.length > 0
      ? ["", "## Unconfirmed: ask when it fits, then correct or confirm", ...unconfirmed]
      : []),
  ].join("\n");
  return { text, tail, total, pending };
}

/** A node opened into its halves, each as the wake would show it. */
export function zoom({
  block,
  entries,
  nodes,
  visible,
}: {
  block: Block;
  entries: readonly Entry[];
  nodes: readonly SummaryNode[];
  visible: Visible;
}): string {
  const views = viewsOf({ entries });
  const byKey = nodeMap(nodes);
  const total = entries.length;
  if (block[0] >= total) return `${blockName(block)} is beyond the memory: it holds ${total} entries.`;
  const node = byKey.get(`${block[0]}-${block[1]}`);
  const out: string[] = [];
  if (node && node.sources.every(visible)) {
    out.push(`# ${nodeLine(node)}`, `napped by: ${node.napper} · ${node.at.slice(0, 10)} · checks: ${node.checks}`, "");
  } else if (node) {
    out.push(`# ${blockName(block)} (part of it is hidden in this conversation)`, "");
  } else {
    out.push(`# ${blockName(block)} (not compressed yet)`, "");
  }
  for (const half of halvesOf(block)) {
    if (half[0] >= total) continue;
    if (half[1] - half[0] === 1) {
      const view = views[half[0]] as EntryView;
      out.push(view.sources.every(visible) ? entryLine(view) : `#${half[0]} (hidden in this conversation)`);
      continue;
    }
    const part = byKey.get(`${half[0]}-${half[1]}`);
    if (!part) out.push(`${blockName(half)} not compressed yet`);
    else out.push(part.sources.every(visible) ? nodeLine(part) : `${blockName(half)} (hidden in this conversation)`);
  }
  return out.join("\n");
}

const wordsOf = (text: string) => normalise(text.toLowerCase()).split(/[^\p{L}\p{N}_.:/-]+/u).filter(Boolean);

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function wordMatches(query: string, word: string): boolean {
  if (word.includes(query)) return true;
  return query.length >= 4 && editDistanceAtMostOne(query, word);
}

/** Case-insensitive search over every entry, with one typo allowed per word of four letters or more. */
export function recall({
  query,
  entries,
  visible,
  maxBytes = 20_000,
}: {
  query: string;
  entries: readonly Entry[];
  visible: Visible;
  maxBytes?: number;
}): string {
  const terms = wordsOf(query);
  if (terms.length === 0) return "Search for at least one word.";
  const hits: string[] = [];
  for (const view of viewsOf({ entries }).reverse()) {
    if (view.removed || !view.sources.every(visible)) continue;
    const words = wordsOf(view.text);
    if (!terms.every((term) => words.some((word) => wordMatches(term, word)))) continue;
    hits.push(`#${view.entry.id} ${view.entry.at.slice(0, 10)} ${entryLine(view).replace(/^#\d+ /, "")}`);
  }
  if (hits.length === 0) return "No match.";
  const out: string[] = [];
  let size = 0;
  for (const hit of hits) {
    size += hit.length + 1;
    if (size > maxBytes) break;
    out.push(hit);
  }
  out.push(out.length < hits.length ? `Newest ${out.length} of ${hits.length} matches. Narrow the search.` : `${hits.length} match${hits.length === 1 ? "" : "es"}.`);
  return out.join("\n");
}
