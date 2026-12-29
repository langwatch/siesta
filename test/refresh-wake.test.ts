import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const repo = join(import.meta.dirname, "..");
const script = join(repo, "docs/claude-code/refresh-wake.sh");
const existing = ["first", "second", "third", "fourth"];

let home: string;
let bin: string;
let env: Record<string, string>;
const run = (command: string, args: readonly string[], input = "") =>
  execFileSync(command, args, { env, input, encoding: "utf8" });
const siesta = (...args: string[]) => run(join(bin, "siesta"), args);
const wakeFile = () => readFileSync(join(home, ".siesta/WAKE.md"), "utf8");

/** What the hook adds to the conversation of one agent. */
function hook(event: string, { session = "s1", agent = "", source = "", tool = "Bash", command = "ls" } = {}): string {
  const payload = {
    session_id: session,
    cwd: "/",
    ...(agent ? { agent_id: agent } : {}),
    hook_event_name: event,
    ...(source ? { source } : {}),
    ...(event === "PostToolUse" ? { tool_name: tool, tool_input: { command, agent_id: "not-this-one" } } : {}),
  };
  const out = run(script, ["hook"], JSON.stringify(payload));
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
}
const write = (...args: string[]) => {
  siesta(...args);
  run(script, ["lines", ...(args[0] === "forget" ? [args[1]!] : [])]);
};

describe("docs/claude-code/refresh-wake.sh", () => {
  before(() => {
    bin = mkdtempSync(join(tmpdir(), "siesta-bin-"));
    writeFileSync(join(bin, "siesta"), `#!/bin/sh\nexec "${process.execPath}" "${join(repo, "src/cli.ts")}" "$@"\n`);
    chmodSync(join(bin, "siesta"), 0o755);
  });
  after(() => rmSync(bin, { recursive: true, force: true }));
  beforeEach(() => {
    // A session start leaves a refresh running in the background, which can still write here.
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    home = mkdtempSync(join(tmpdir(), "siesta-home-"));
    mkdirSync(join(home, ".siesta"));
    env = { HOME: home, PATH: `${bin}:${process.env.PATH}` };
    siesta("init");
    for (const line of existing) siesta("note", "--verified", line);
    run(script, ["lines"]);
  });

  it("keeps the day's WAKE.md as it is and shows a new line once per agent", () => {
    const block = wakeFile();
    assert.match(block, /third/);
    assert.equal(hook("SessionStart", { source: "startup" }), "");
    write("note", "--said", 'a "quoted" back\\slash');
    assert.equal(wakeFile(), block);
    assert.match(hook("PostToolUse"), /#4 \[said\] \[you\] a "quoted" back\\slash/);
    assert.equal(hook("PostToolUse"), "");
    assert.match(hook("SubagentStart", { agent: "a1" }), /quoted/);
    assert.equal(hook("PostToolUse", { agent: "a1" }), "");
  });

  it("keeps a line for the next call when the tool starts an agent", () => {
    hook("SessionStart", { source: "startup" });
    write("note", "--verified", "fresh");
    assert.equal(hook("PostToolUse", { tool: "Agent" }), "");
    assert.match(hook("PostToolUse"), /fresh/);
  });

  it("numbers a write made in the tool call the hook is called for", () => {
    hook("SessionStart", { source: "startup" });
    siesta("note", "--verified", "fresh");
    assert.match(hook("PostToolUse", { command: "siesta note --verified fresh" }), /fresh/);
  });

  it("tells running agents about a correction, a removal and a dropped summary", () => {
    hook("SessionStart", { source: "startup" });
    write("correct", "0", "--verified", "first, fixed");
    write("remove", "1");
    run(script, ["lines", "2-3"]);
    const shown = hook("UserPromptSubmit");
    assert.match(shown, /#4 .* corrects #0: first, fixed/);
    assert.match(shown, /#5 .* #1 was removed/);
    assert.match(shown, /summary #2-3 was dropped/);
  });

  it("shows the lines again after a compaction, not after a resume", () => {
    hook("SessionStart", { source: "startup" });
    write("note", "--verified", "fresh");
    assert.match(hook("PostToolUse"), /fresh/);
    assert.equal(hook("SessionStart", { source: "resume" }), "");
    assert.match(hook("SessionStart", { source: "compact" }), /fresh/);
  });

  it("loses nothing when the day turns under a running session", () => {
    hook("SessionStart", { source: "startup" });
    const path = join(home, ".siesta/WAKE.md");
    writeFileSync(path, wakeFile().replace(/day="[^"]*"/, 'day="2000-01-01"'));
    write("note", "--verified", "before the turn");
    assert.match(wakeFile(), /before the turn/);
    write("note", "--verified", "after the turn");
    const shown = hook("PostToolUse");
    assert.match(shown, /before the turn/);
    assert.match(shown, /after the turn/);
  });

  it("stays under the hook's size limit and says how many lines it left out", () => {
    hook("SessionStart", { source: "startup" });
    for (let i = 0; i < 50; i++) siesta("note", "--verified", `line ${i} ${"x".repeat(230)}`);
    run(script, ["lines"]);
    const shown = hook("PostToolUse");
    assert.ok(shown.length < 10_000);
    assert.match(shown, /line 49 /);
    assert.match(shown, /\(\d+ older new lines left out: /);
    assert.equal(hook("PostToolUse"), "");
  });

  it("does nothing without a memory", () => {
    rmSync(join(home, ".siesta"), { recursive: true });
    assert.equal(hook("PostToolUse"), "");
    assert.ok(!existsSync(join(home, ".siesta/WAKE.md")));
  });
});
