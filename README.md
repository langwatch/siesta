# laze-memory

The engine behind Laze agent memory: an append-only log, checked naps, the wake renderer, recall,
zoom, an OptMem importer and a small CLI. Laze consumes it as a package; the design record is
ADR-192 in the Laze repository (`dev/docs/adr/192-person-and-agent-memory-log.md`).

## Credit

Based on OptMem by Victor Taelin (github.com/VictorTaelin/OptMem). The core is OptMem's: an
append-only log of one-line memories, a bounded "wake" view made of summaries of aligned
power-of-two ranges, compressed in pairs ("naps") by the agent that is working, `zoom` to open a
summary into its two halves down to raw entries, and `recall` to search everything. The block
cover (`src/tree.ts`) is a port of OptMem's `cover`.

## What changed and why

Measured on 12 days of OptMem use by the agents that build Laze (audit of 2026-10-26).

- **The wake is in the prompt every turn, not read on demand.** First done by hand on OptMem by
  rendering WAKE.md into the system prompt. About 70% of the facts agents used came from summary
  lines; 15% rising to 23% existed only in the wake, decisive about 14 times. So summaries have to
  be right, and agents should never have to remember to read them.
- **Provenance tags** (`[said]`, `[decided]`, `[verified]`, `[inferred]`, `[observed]`). A guess
  about a licence was stored as fact and a nap carried it forward until the owner corrected it.
- **Verbatim quotes and pins, checked without a model.** A nap dropped `XDG_RUNTIME_DIR=/run/user/0`
  from a command, which then failed. `nap` now refuses a line that loses a quoted span of a
  `[said]` or `[decided]` source or a pinned span, or that drops an `[inferred]` tag, and its byte
  limit grows by the spans it must keep. The refusal names the fix and writes nothing.
- **Scope per entry, from where it was learned.** One memory serves DMs and channels: a line shows
  only where everyone in the conversation could see its source. A summary with a hidden half
  opens to its visible half. The host checks visibility live (`Visible`).
- **`correct` rebuilds.** In OptMem a correction is a new note while the old summary keeps saying
  the wrong thing until someone runs `forget` and `nap` by hand; one stale summary sat next to its
  correction for three days. `correct` appends the fix, drops every summary above the entry, and
  naps read the corrected text.
- **Capture helpers.** 30 owner corrections in 12 days (4.5% of his messages), many repeats, and 11
  of 26 never noted. `ruleCandidates` finds rule-like sentences in a person's message and
  `rulesMissing` finds rules of a compaction summary that memory lacks. Both only propose notes to
  the agent.
- **No refusal on wake.** OptMem's `wake` refuses until a pending nap is done. A wake in a system
  prompt cannot refuse, so a missing summary renders as its halves and the oldest lines are left
  out past 125% of the budget, with a line saying so.
- **Recall** is case-insensitive full text with one typo allowed per word, where OptMem's
  case-sensitive regex made agents miss entries.
- **Markdown log.** OptMem's fixed-width records become one markdown section per entry, with a
  meta comment so the file parses back to the same entries. Hosts may keep entries anywhere
  (`MemoryStore`); Laze keeps them in Postgres, sealed with the workspace key.

## Layout

```
src/types.ts       entries, summary nodes, provenance, sources, limits
src/log.ts         notes, corrections and removals applied to entries
src/tree.ts        blocks and the wake cover (from OptMem)
src/nap.ts         nap prompts and the checks
src/wake.ts        the wake, zoom and recall
src/book.ts        MemoryBook: the commands over a MemoryStore
src/format.ts      the markdown log
src/extract.ts     rule candidates and the compaction diff
src/optmem.ts      OptMem LOG.txt and TREE import (read-only)
src/cli.ts         laze-memory CLI over a folder (src/file-store.ts)
```

## Use

```bash
npm install && npm test && npm run build
LAZE_MEMORY_DIR=~/.laze-memory node dist/cli.js init
node dist/cli.js note --verified "the deploy runner needs 3 min"
node dist/cli.js wake
node dist/cli.js import-optmem ~/.optmem/memory   # into an empty memory; reads only
```

`npm run pack:laze` writes the tarball Laze vendors under `vendor/laze-memory/`.
