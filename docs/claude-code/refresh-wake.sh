#!/bin/sh
# Writes `siesta wake` to ~/.siesta/WAKE.md, which CLAUDE.md imports.
# SessionStart runs it always; PostToolUse (Bash) runs it with "post-tool" and
# only rewrites after a memory write.
set -u
OUT="${SIESTA_WAKE_FILE:-$HOME/.siesta/WAKE.md}"
if [ "${1:-}" = "post-tool" ]; then
  cat | grep -Eq 'siesta +(note|nap|forget|correct|remove)' || exit 0
fi
siesta wake > "$OUT.tmp" 2>/dev/null && mv "$OUT.tmp" "$OUT"
exit 0
