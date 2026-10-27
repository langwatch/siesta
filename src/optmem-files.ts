import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { entriesFromOptMem, nodesFromOptMem, parseOptMemLog } from "./optmem.ts";
import type { Entry, SummaryNode } from "./types.ts";

/** Reads an OptMem memory folder (LOG.txt and TREE/<size>). Opens files read-only, never writes. */
export function readOptMem({ dir, at }: { dir: string; at: string }): { entries: Entry[]; nodes: SummaryNode[] } {
  const entries = entriesFromOptMem(parseOptMemLog(readFileSync(join(dir, "LOG.txt"))));
  const tree = join(dir, "TREE");
  const levels = new Map<number, Uint8Array>();
  if (existsSync(tree)) {
    for (const name of readdirSync(tree)) {
      if (/^\d+$/.test(name)) levels.set(Number(name), readFileSync(join(tree, name)));
    }
  }
  return { entries, nodes: nodesFromOptMem({ levels, entries, at }) };
}
