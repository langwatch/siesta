#!/bin/sh
# Installs siesta so every Claude Code session on this machine (rush and baker
# chats, sandboxed baker agents) gets two memories:
#   siesta ...          about the person, shared by every session
#   siesta project ...  about the git repo the session runs in
# Safe to run again. Usage: docs/claude-code/install.sh /path/to/siesta-x.y.z.tgz (from npm pack)
set -eu
TGZ="$1"
MEM="$HOME/.claude/siesta"
SETTINGS="$HOME/.claude/settings.json"
GLOBAL_MD="$HOME/.claude/CLAUDE.md"

# 1. CLI: global npm install, plus a wrapper in ~/.local/bin that pins node
#    and picks the memory. Memories live under ~/.claude because baker's
#    agent sandbox may write there and nowhere else in the home folder.
#    A machine without node on PATH passes one: NODE=/path/to/node.
NODE="${NODE:-$(node -p process.execPath)}"
# Homebrew's Cellar path changes on every upgrade; its opt link does not.
case "$NODE" in */Cellar/node/*) NODE="$(brew --prefix)/opt/node/bin/node" ;; esac
mkdir -p "$HOME/.local/bin"
if command -v npm >/dev/null 2>&1; then
  npm install -g --no-audit --no-fund "$TGZ" >/dev/null
  CLI="$(npm root -g)/siesta/dist/cli.js"
  NPM_BIN="$(npm prefix -g)/bin"
else
  # siesta has no runtime dependencies: unpacking it is the whole install.
  rm -rf "$HOME/.local/lib/siesta" && mkdir -p "$HOME/.local/lib/siesta"
  tar -xzf "$TGZ" -C "$HOME/.local/lib/siesta" --strip-components=1
  CLI="$HOME/.local/lib/siesta/dist/cli.js"
  NPM_BIN=""
fi
cat > "$HOME/.local/bin/siesta" <<EOF
#!/bin/sh
# siesta, with two memories. Written by docs/claude-code/install.sh.
#   siesta <command>          the person's memory, shared by every project
#   siesta project <command>  this git repo's memory (worktrees share it)
set -eu
if [ "\${1:-}" = project ]; then
  shift
  common="\$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || {
    echo "siesta project: not inside a git repo. Use plain siesta for the person's memory." >&2
    exit 2
  }
  root="\$(dirname "\$common")"
  export SIESTA_DIR="$MEM/projects/\$(printf %s "\$root" | tr -c 'A-Za-z0-9\n' '-')"
  export SIESTA_COMMAND="siesta project" SIESTA_TITLE="project \$(basename "\$root")"
  if [ ! -f "\$SIESTA_DIR/LOG.md" ]; then
    case "\${1:-}" in
      note|import-optmem) "$NODE" "$CLI" init >/dev/null ;;
      init|""|-h|--help) ;;
      *) echo "No project memory for \$(basename "\$root") yet. Start it with: siesta project note --<tag> \"...\"" ; exit 0 ;;
    esac
  fi
else
  export SIESTA_DIR="$MEM" SIESTA_COMMAND="siesta" SIESTA_TITLE="the person, every project"
fi
exec "$NODE" "$CLI" "\$@"
EOF
chmod +x "$HOME/.local/bin/siesta"
# npm's own bin link may come first on PATH: point it at the wrapper too.
[ -n "$NPM_BIN" ] && ln -sfn "$HOME/.local/bin/siesta" "$NPM_BIN/siesta"

# 2. The person's memory.
mkdir -p "$MEM/projects"
[ -f "$MEM/LOG.md" ] || "$HOME/.local/bin/siesta" init >/dev/null
[ -e "$HOME/.siesta" ] || ln -s "$MEM" "$HOME/.siesta"

# 3. Wake script. The person's wake goes to WAKE.md, which CLAUDE.md imports.
#    The project's wake is printed at session start: Claude Code adds a
#    SessionStart hook's output to the context, and an import path is fixed.
cat > "$MEM/refresh-wake.sh" <<'EOF'
#!/bin/sh
# SessionStart: rewrite the person's WAKE.md, print this repo's wake.
# PostToolUse (Bash), with "post-tool": rewrite WAKE.md after a memory write.
set -u
export PATH="$HOME/.local/bin:$HOME/.local/share/npm-global/bin:/opt/homebrew/bin:$PATH"
MEM="$HOME/.claude/siesta"
if [ "${1:-}" = "post-tool" ]; then
  cat | grep -Eq 'siesta +(note|nap|forget|correct|remove|import-optmem)' || exit 0
fi
siesta wake > "$MEM/WAKE.md.tmp" 2>/dev/null && mv "$MEM/WAKE.md.tmp" "$MEM/WAKE.md"
[ "${1:-}" = "post-tool" ] && exit 0
cd "${CLAUDE_PROJECT_DIR:-$PWD}" 2>/dev/null || exit 0
wake="$(siesta project wake 2>/dev/null)" || exit 0
case "$wake" in "# Memory:"*) printf '%s\n' "$wake" ;; esac
exit 0
EOF
chmod +x "$MEM/refresh-wake.sh"
"$MEM/refresh-wake.sh" >/dev/null

# 4. Hooks and env, merged; backup once.
mkdir -p "$HOME/.claude"
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
[ -f "$SETTINGS.pre-siesta.bak" ] || cp "$SETTINGS" "$SETTINGS.pre-siesta.bak"
python3 - "$SETTINGS" "$MEM" <<'EOF'
import json, sys
path, mem = sys.argv[1], sys.argv[2]
d = json.load(open(path))
cmd = mem + "/refresh-wake.sh"
hooks = d.setdefault("hooks", {})
def add(event, matcher, command):
    lst = hooks.setdefault(event, [])
    if any(h.get("command") == command for e in lst for h in e.get("hooks", [])):
        return
    entry = {"hooks": [{"type": "command", "command": command}]}
    if matcher:
        entry = {"matcher": matcher, **entry}
    lst.append(entry)
add("SessionStart", None, cmd)
add("PostToolUse", "Bash", cmd + " post-tool")
d.setdefault("env", {})["SIESTA_DIR"] = mem
with open(path, "w") as f:
    json.dump(d, f, indent=2)
    f.write("\n")
EOF

# 5. CLAUDE.md block, replaced whole between its tags; backup once.
touch "$GLOBAL_MD"
[ -f "$GLOBAL_MD.pre-siesta.bak" ] || cp "$GLOBAL_MD" "$GLOBAL_MD.pre-siesta.bak"
BLOCK="$(mktemp)"
cat > "$BLOCK" <<'EOF'
<siesta>
## Memory

Your memory is Siesta, in two layers:

- **The person's memory**, shared by every session in every project: the
  `<memory>` block below (`siesta wake`).
- **This repo's memory**, printed at session start as "# Memory: project
  <repo>" when the repo has one (`siesta project wake`). Worktrees share it.

@~/.claude/siesta/WAKE.md

### While working: write memories

Pick the layer by what the fact is about:

- About the person (how they work, their preferences, tools, accounts,
  decisions that hold everywhere): `siesta note --<tag> "<line>"`.
- About this repo (its commands, traps, architecture, decisions about this
  code): `siesta project note --<tag> "<line>"`.

Tags: `--said` (their words, quoted), `--decided`, `--verified` (you checked
it), `--inferred` (a guess), `--observed` (a system event). One line, at most
280 bytes, about 40 words, one durable fact. Never work state ("PR opened",
"CI green"). A first theory is not a fact: tag it `--inferred` or wait. Run
`siesta recall <words>` and `siesta project recall <words>` first when the
fact may already exist.

If a note asks for a compression, or a memory block says naps are pending,
run the nap command it prints (`siesta nap` or `siesta project nap`) and do it
before your next action. The nap line replaces two memories for every future
session: keep the trap, command or decision over the story; when they
disagree the later one wins.

### When a memory is wrong

`siesta [project] correct <N> --<tag> "<right claim>"` fixes an entry and redoes
every summary above it. Do it in the session that caught it.

### When you need an old memory

`siesta [project] recall <words>` searches every entry. `siesta [project] zoom <a-b>`
opens a summary into its two halves; zoom before acting on a summary that
names a command or a path. Never edit files under the memory folder by hand.

### Subagents: read, never write

A subagent never runs `note`, `nap`, `correct` or `forget` on either layer; it
may `recall` and `zoom`. When you spawn one, tell it: "You are a subagent.
Don't run siesta."
</siesta>
EOF
python3 - "$GLOBAL_MD" "$BLOCK" <<'EOF'
import re, sys
path, block = sys.argv[1], open(sys.argv[2]).read().rstrip("\n")
s = open(path).read()
if re.search(r"(?ms)^<siesta>\n.*?^</siesta>", s):
    s = re.sub(r"(?ms)^<siesta>\n.*?^</siesta>", lambda _: block, s, count=1)
else:
    s = s.rstrip("\n") + "\n\n" + block + "\n"
open(path, "w").write(s)
EOF
rm -f "$BLOCK"

echo "siesta installed: person memory $(grep -c '^## #' "$MEM/LOG.md") entries, $(ls "$MEM/projects" | wc -l | tr -d ' ') project memories"
