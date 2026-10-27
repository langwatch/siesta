import type { Entry, Provenance, Source, SummaryNode } from "./types.ts";
import { MemoryError } from "./types.ts";
import { quotesOf, sourceKey, uniq } from "./text.ts";
import { viewsOf } from "./log.ts";
import { PROVENANCES } from "./types.ts";

/** OptMem's fixed record width: memory i lives at byte i * 320 of LOG.txt. */
export const OPTMEM_RECORD = 320;

export type OptMemLine = { readonly id: number; readonly date: string; readonly text: string };

/** Reads an OptMem LOG.txt buffer. Never writes; refuses the whole file on one bad record. */
export function parseOptMemLog(buffer: Uint8Array): OptMemLine[] {
  if (buffer.length % OPTMEM_RECORD !== 0) {
    throw new MemoryError(
      "memory_import_invalid",
      `LOG.txt is ${buffer.length} bytes, not a whole number of ${OPTMEM_RECORD}-byte records`,
    );
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const out: OptMemLine[] = [];
  for (let i = 0; i < buffer.length / OPTMEM_RECORD; i += 1) {
    const line = decoder.decode(buffer.subarray(i * OPTMEM_RECORD, (i + 1) * OPTMEM_RECORD)).trimEnd();
    const match = /^#(\d+) (\d{4}-\d{2}-\d{2}) (.*)$/s.exec(line);
    if (!match || Number(match[1]) !== i) {
      throw new MemoryError("memory_import_invalid", `record ${i + 1} is not "#${i} <date> <text>": ${line.slice(0, 60)}`);
    }
    out.push({ id: i, date: match[2] as string, text: (match[3] as string).trim() });
  }
  return out;
}

/** Lines about LangWatch (its prod, customers, repo, ops) or the person's own life stay in their DMs. */
const LANGWATCH = /langwatch|\blw[#\s-]|\blw\b|lw-prod|lwql|clickhouse|nexus|customer\.io|posthog|metabase|breach|backbase|langevals|aigateway|scenario#|saas#|\bplg\b|newsletter|granola|gmail|nova\b|tv[- ]agent|stremio|\btv\b|wife|avatar|heygen/i;
const LAZE = /\blaze\b/i;
/** "Rogerio 10-25:", "(Rogerio 10-21)", "Rogerio: ...", "Rogerio asked/decided/wants/said ...". */
const PERSON_DECIDED =
  /\(?\bRog[eé]rio(?: \d{2}-\d{2})?\)?:|\(Rog[eé]rio[ ,)]|\bRog[eé]rio \d{2}-\d{2}\b|\bRog[eé]rio (?:said|says|asked|asks|wants|decided|approved|rule|agreed|prefers)\b/;

export function provenanceOf(text: string): Provenance {
  if (/^Correction to #\d+/i.test(text)) return PERSON_DECIDED.test(text) ? "decided" : "verified";
  if (!PERSON_DECIDED.test(text)) return "observed";
  return quotesOf(text).length > 0 ? "said" : "decided";
}

export function sourceOf(text: string): Source {
  return LAZE.test(text) && !LANGWATCH.test(text) ? { kind: "team" } : { kind: "you" };
}

/** OptMem lines as Laze entries, ids kept; "Correction to #N" becomes a correction of N. */
export function entriesFromOptMem(lines: readonly OptMemLine[]): Entry[] {
  return lines.map((line) => {
    const correction = /^Correction to #(\d+)\b[:.,]?\s*/i.exec(line.text);
    const corrects = correction ? Number(correction[1]) : undefined;
    return {
      id: line.id,
      at: `${line.date}T00:00:00Z`,
      author: { kind: "import", id: "optmem", name: "OptMem import" },
      tag: provenanceOf(line.text),
      source: sourceOf(line.text),
      text: line.text,
      pins: [],
      origin: `optmem #${line.id}`,
      ...(corrects !== undefined && corrects < line.id ? { corrects } : {}),
    };
  });
}

/** OptMem's summary record width: block k of size s lives at byte k * 288 of TREE/<s>. */
export const OPTMEM_TREE_RECORD = 288;

/**
 * OptMem summaries as summary nodes, so an imported memory renders within budget at once.
 * Each takes the tags, sources and required spans of the entries under it; zoom marks them.
 */
export function nodesFromOptMem({
  levels,
  entries,
  at,
}: {
  /** Block size to the raw TREE/<size> file. */
  levels: ReadonlyMap<number, Uint8Array>;
  entries: readonly Entry[];
  at: string;
}): SummaryNode[] {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const views = viewsOf({ entries });
  const out: SummaryNode[] = [];
  for (const [size, buffer] of [...levels.entries()].sort((a, b) => a[0] - b[0])) {
    const count = Math.floor(buffer.length / OPTMEM_TREE_RECORD);
    for (let k = 0; k < count; k += 1) {
      const lo = k * size;
      const hi = lo + size;
      if (hi > entries.length) break;
      const text = decoder.decode(buffer.subarray(k * OPTMEM_TREE_RECORD, (k + 1) * OPTMEM_TREE_RECORD)).trim();
      if (!text) continue;
      const under = views.slice(lo, hi).filter((view) => !view.removed && !view.applied);
      out.push({
        lo,
        hi,
        text,
        tags: PROVENANCES.filter((tag) => under.some((view) => view.tag === tag)),
        sources: uniq(under.flatMap((view) => view.sources), sourceKey),
        pins: uniq(under.flatMap((view) => view.pins)),
        quotes: uniq(
          under.filter((view) => view.tag === "said" || view.tag === "decided").flatMap((view) => quotesOf(view.text)),
        ),
        napper: "OptMem import",
        at,
        checks: "imported from OptMem, not checked",
      });
    }
  }
  return out;
}
