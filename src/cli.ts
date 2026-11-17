#!/usr/bin/env node
import { parseArgs } from "node:util";

import { MemoryBook } from "./book.ts";
import { FileStore } from "./file-store.ts";
import { readOptMem } from "./optmem-files.ts";
import { DEFAULT_LIMITS, MemoryError, PROVENANCES, type Provenance, type Source } from "./types.ts";

const USAGE = `siesta: an append-only memory for agents, with naps the tool checks.

  siesta init                         create the memory in $SIESTA_DIR (default ~/.siesta)
  siesta wake                         print the wake
  siesta note --<provenance> "<line>" [--pin '<span>'] [--source you|team|conv:<id>[:<label>]]
  siesta nap [<a-b> "<line>"]         print the next nap, or save one
  siesta zoom <a-b>                   open a summary into its halves
  siesta recall <words>               search every entry
  siesta correct <N> --<provenance> "<line>"
  siesta remove <N>                   blank an entry and drop the summaries above it
  siesta forget <a-b>                 drop a summary and everything above it
  siesta import-optmem <memory dir>   load an OptMem memory (LOG.txt, TREE/) into an empty one, ids kept; reads only

SIESTA_COMMAND is what agents run, in the wake and nap prompts (default siesta).
SIESTA_TITLE names the memory in the wake's heading (default this machine).

Provenance is one of ${PROVENANCES.map((tag) => `--${tag}`).join(" ")}.`;

function sourceOf(text: string | undefined): Source {
  if (!text || text === "you") return { kind: "you" };
  if (text === "team") return { kind: "team" };
  const match = /^conv:([^:]+)(?::(.+))?$/.exec(text);
  if (!match) throw new MemoryError("memory_entry_invalid", `--source is you, team or conv:<id>[:<label>], not ${text}`);
  return match[2] ? { kind: "conversation", id: match[1] as string, label: match[2] } : { kind: "conversation", id: match[1] as string };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      pin: { type: "string", multiple: true },
      source: { type: "string" },
      tokens: { type: "string" },
      help: { type: "boolean", short: "h" },
      ...Object.fromEntries(PROVENANCES.map((tag) => [tag, { type: "boolean" as const }])),
    },
  });
  const [command, ...rest] = positionals;
  if (!command || values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const dir = process.env.SIESTA_DIR ?? `${process.env.HOME}/.siesta`;
  const limits = { ...DEFAULT_LIMITS, ...(values.tokens ? { wakeTokens: Number(values.tokens) } : {}) };
  const tags = PROVENANCES.filter((tag) => (values as Record<string, unknown>)[tag] === true);
  if (tags.length > 1) throw new MemoryError("memory_entry_invalid", "Give one provenance, not several.");
  const tag: Provenance | undefined = tags[0];
  const author = { kind: "agent" as const, id: process.env.USER ?? "cli", name: process.env.USER ?? "cli" };
  const at = new Date().toISOString();
  const all = () => true;
  const print = ({ message, nextNap }: { message: string; nextNap?: string | undefined }) =>
    process.stdout.write(`${message}${nextNap ? `\n\n${nextNap}` : ""}\n`);

  if (command === "init") {
    FileStore.init({ dir });
    process.stdout.write(`Memory at ${dir}.\n`);
    return 0;
  }
  const store = new FileStore({ dir });
  // A wrapper that serves several memories (one per project, say) tells agents its own command.
  const book = new MemoryBook({ store, limits, command: process.env.SIESTA_COMMAND || "siesta" });
  switch (command) {
    case "wake": {
      const wake = await book.wake({ title: process.env.SIESTA_TITLE || "this machine", visible: all, view: "local", now: new Date() });
      process.stdout.write(`${wake.text}\n`);
      return 0;
    }
    case "note":
      print(await book.note({ text: rest.join(" "), tag, author, source: sourceOf(values.source), pins: values.pin ?? [], at }));
      return 0;
    case "nap":
      print(await book.nap({ block: rest[0], text: rest[1], napper: `agent ${author.name}`, at }));
      return 0;
    case "zoom":
      process.stdout.write(`${await book.zoom({ block: rest[0] ?? "", visible: all })}\n`);
      return 0;
    case "recall":
      process.stdout.write(`${await book.recall({ query: rest.join(" "), visible: all })}\n`);
      return 0;
    case "correct":
      print(
        await book.correct({
          id: Number(rest[0]),
          text: rest.slice(1).join(" "),
          tag,
          author,
          source: sourceOf(values.source),
          pins: values.pin ?? [],
          at,
        }),
      );
      return 0;
    case "remove":
      print(await book.remove({ id: Number(rest[0]), author, at }));
      return 0;
    case "forget":
      print(await book.forget({ block: rest[0] ?? "" }));
      return 0;
    case "import-optmem": {
      const { entries, nodes } = readOptMem({ dir: rest[0] ?? "", at });
      await store.importEntries(entries);
      for (const node of nodes) await store.putNode(node);
      process.stdout.write(`Imported ${entries.length} entries, #0 to #${entries.length - 1}, and ${nodes.length} summaries.\n`);
      return 0;
    }
    default:
      process.stderr.write(`No such command: ${command}\n\n${USAGE}\n`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof MemoryError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(2);
    }
    throw error;
  },
);
