import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const cli = join(import.meta.dirname, "..", "src", "cli.ts");
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function memory(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "siesta-cli-"));
  dirs.push(dir);
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, SIESTA_COMMAND: "", SIESTA_TITLE: "", ...env, SIESTA_DIR: dir },
      encoding: "utf8",
    });
  run("init");
  return run;
}

describe("cli", () => {
  it("names itself siesta and this machine by default", () => {
    const run = memory();
    const wake = run("wake");
    assert.match(wake, /^# Memory: this machine$/m);
    assert.match(wake, /`siesta zoom a-b`/);
  });

  it("takes the command agents run and the wake's title from the environment", () => {
    const run = memory({ SIESTA_COMMAND: "siesta project", SIESTA_TITLE: "project rush" });
    const wake = run("wake");
    assert.match(wake, /^# Memory: project rush$/m);
    assert.match(wake, /`siesta project zoom a-b`/);
    let out = "";
    for (let i = 0; i < 10; i += 1) out = run("note", "--verified", `fact ${i}`, "--tokens", "600");
    assert.match(out, /Run: siesta project nap \d+-\d+ "<your line>"/);
  });
});
