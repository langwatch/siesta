<siesta>
## Memory

Your memory is Siesta. The `<memory>` block below is `siesta wake`, rendered once
a day. Newer lines reach every session and subagent in the conversation, under
"New memories (Siesta)".

@~/.siesta/WAKE.md

### While working: write memories

Run `siesta note --<tag> "<one line, max 280 bytes>"` when you learn something
that should outlive this session: a decision and who made it, a trap with its
symptom and fix, a fact the person teaches you. Tags: `--said` (their words,
quoted), `--decided`, `--verified` (you checked it), `--inferred` (a guess),
`--observed` (a system event).

One durable fact per note, about 40 words. Never work state ("PR opened", "CI
green"). A first theory is not a fact: tag it `--inferred` or wait. Run
`siesta recall <words>` first when the fact may already exist.

If `siesta note` asks for a compression, or the memory block ends with "pending
compression", run `siesta nap` and do it before your next action. The nap line
replaces two memories for every future session: keep the trap, command or
decision over the story; when they disagree the later one wins.

### When a memory is wrong

`siesta correct <N> --<tag> "<right claim>"` fixes an entry and redoes every summary
above it. Do it in the session that caught it.

### When you need an old memory

`siesta recall <words>` searches every entry. `siesta zoom <a-b>` opens a
summary into its two halves; zoom before acting on a summary that names a
command or a path. Never edit files under the memory folder by hand.

### Subagents: read, never write

A subagent never runs `siesta note`, `nap`, `correct` or `forget`; it may
`recall` and `zoom`. When you spawn one, tell it: "You are a subagent. Don't
run siesta."
</siesta>
