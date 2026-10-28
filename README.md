<p align="center">
  <img src="docs/brand/siesta-icon.png" width="180" alt="siesta's icon: a plush sloth fast asleep in a woven hammock between two wooden posts, a zz above and a yellow SIESTA tag on the hammock">
</p>

<h1 align="center">siesta</h1>

<p align="center">
  memory for ai agents that stays small and stays true.<br>
  an append-only log, a short summary of it in every prompt, and naps the tool checks so nothing important gets dropped.
</p>

between the laze and the rush, it breaks work in two. siesta is the engine behind memory in [laze](https://laze.langwatch.ai), and it works on its own with any agent that can run a command, the same way optmem does.

## install

```sh
git clone https://github.com/langwatch/siesta && cd siesta
npm install && npm run build && npm link
siesta init
```

needs node 22.18 or newer. the memory lives in `~/.siesta`, or wherever `SIESTA_DIR` points.

## use

| | |
| --- | --- |
| `siesta wake` | the memory, as the agent should read it at the start of every session |
| `siesta note --verified "<line>"` | one memory, one line, 280 bytes at most |
| `siesta nap` | the next summary to write, or `siesta nap 16-31 "<line>"` to save one |
| `siesta recall <words>` | search every entry, any case, one typo forgiven |
| `siesta zoom 16-31` | open a summary into its two halves |
| `siesta correct 569 --said '"<their words>"'` | fix an entry; every summary above it is redone |
| `siesta forget 16-31` | drop a bad summary; the next nap rebuilds it |
| `siesta remove 874` | blank an entry for good |
| `siesta import-optmem ~/.optmem/memory` | bring an optmem memory over, ids kept, every line `[you]`, `[decided]` where the line names the person and `[unknown]` otherwise; it only reads |

every entry carries one of six tags, and the wake explains them to the agent reading it:

| tag | means |
| --- | --- |
| `[said]` | the person's words, quoted |
| `[decided]` | the person's decision |
| `[verified]` | an agent checked it |
| `[inferred]` | a guess, check before acting |
| `[observed]` | a system event |
| `[unknown]` | imported with no record of who said it (an optmem line that does not name the person); check before acting |

and where it was learned: `[you]` for a dm with the person, `[team]`, or `[#channel]`. a line only shows where everyone in the conversation could already see where it came from. the host says who can see what, live, so a channel locked down later takes its lines with it.

## naps

when the wake gets bigger than its budget, the oldest neighbours get squashed into one line. the agent that's working writes that line, same as optmem: it has the context and it's on the same account. siesta checks it with plain string rules, no model, and says no when:

- a quote from a `[said]` or `[decided]` line went missing
- a pinned span went missing (`--pin` on a note, for commands and key names)
- an `[inferred]` line came out sounding like a fact
- it's too long (it prints the byte count and the bit past the limit, so you only cut once)

```
$ siesta nap 712-715 "OpenClaw gateway wedge fix: systemctl --user kill -s KILL --kill-whom=main openclaw-gateway."
refused: nap 712-715 loses 2 verbatim spans
  pin missing:
    `XDG_RUNTIME_DIR=/run/user/0 systemctl --user kill -s KILL --kill-whom=main openclaw-gateway`
  quote missing:
    "Forge gets no fixes"
fix the line and run the same command again. Nothing was written.
```

the byte limit grows by the size of what has to be kept, so a nap is never impossible.

## what changed from optmem

siesta is built on [optmem](https://github.com/VictorTaelin/OptMem) by victor taelin. the core is optmem's: an append-only log of one-line memories, a bounded wake made of summaries of aligned power-of-two ranges, compressed in pairs by the working agent, `zoom` down to raw entries and `recall` over everything. the block cover in `src/tree.ts` is a port of optmem's.

what's different, and why. the numbers are from 12 days of optmem on the agents that build laze, audited on 2026-10-26.

- **the wake goes in the prompt every turn.** we first did this by hand, rendering optmem's wake into the system prompt. about 70% of the facts agents used came from summary lines, and 15% rising to 23% only existed in the wake, which settled things about 14 times. so summaries have to be right, and agents shouldn't have to remember to read them.
- **provenance tags.** an agent's guess about a licence went in as a fact and a nap carried it along until the owner corrected it.
- **checked quotes and pins.** a nap dropped `XDG_RUNTIME_DIR=/run/user/0` from a command, which then failed as root.
- **scope per entry.** one memory serves dms and channels without leaking one into the other.
- **`correct` redoes the summaries.** in optmem a correction is a new note and the old summary keeps saying the wrong thing until someone runs `forget` and `nap`. one sat next to its correction for three days.
- **capture helpers.** the owner corrected agents 30 times in 12 days (4.5% of his messages), and 11 of 26 corrections were never noted. `ruleCandidates` spots rule-like sentences in a message and `rulesMissing` spots rules in a compaction summary that memory doesn't have. both only suggest a note; the agent decides.
- **wake never refuses.** optmem won't wake until a pending nap is done, which a system prompt can't wait for. a missing summary shows as its halves, and past 125% of the budget the oldest lines are left out with a line saying so.
- **recall forgives.** any case, one typo per word. optmem's case-sensitive regex made agents miss things.
- **markdown log.** one section per entry with a meta comment, so the file reads fine and parses back to the same entries. hosts keep entries wherever they like through `MemoryStore`; laze keeps them in postgres, encrypted per workspace.

## in other apps

```ts
import { MemoryBook, ArrayStore, DEFAULT_LIMITS } from "siesta";

const book = new MemoryBook({ store: new ArrayStore(), limits: DEFAULT_LIMITS, command: "my-agent memory" });
await book.note({ text: '"never deploy on fridays"', tag: "said", author, source: { kind: "you" }, at });
const { text } = await book.wake({ title: "Owen (person)", visible: (source) => true, view: "DM", now: new Date() });
```

`command` is the name the host gives its own commands, so laze's agents read `laze memory nap` in their prompts and never see the word siesta.

## build

```sh
npm test            # node's test runner, about 3 s
npm run typecheck
npm run pack:laze   # the tarball laze vendors
```

## license

private for now.
