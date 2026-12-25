#!/bin/bash
# siesta memory for running agents, in two parts:
#  - WAKE.md: `siesta wake`, imported by CLAUDE.md. rendered once a day (the day turns at
#    05:00), so the instructions agents started with stay the same all day.
#  - new-lines.md: every line written since, numbered, kept 14 days. the hook adds the
#    lines an agent has not seen to its conversation.
# modes:
#   hook          claude code hook (SessionStart, SubagentStart, UserPromptSubmit, PostToolUse)
#   lines [a-b]   number the new log entries (and say summary a-b was dropped), render the day's WAKE.md if due
#   new [n]       print the lines after n, or the ones WAKE.md does not have
set -u
ROOT="${SIESTA_DIR:-$HOME/.siesta}"
OUT="${SIESTA_WAKE_FILE:-$ROOT/WAKE.md}"
NEW="$ROOT/new-lines.md"
SEEN="$ROOT/seen"

# Number of the last line WAKE.md holds, from its first line; empty when it has none.
wake_seq() {
  local first=""
  { IFS= read -r first < "$OUT"; } 2>/dev/null
  case "$first" in *'new-lines-after="'*) ;; *) return ;; esac
  first="${first#*new-lines-after=\"}"; first="${first%%\"*}"
  case "$first" in ''|*[!0-9]*) return ;; esac
  base="$first"
}

# Runs on every tool call: bash builtins only until there is something new to show.
if [ "${1:-}" = hook ]; then
  LC_ALL=C
  IFS= read -r -d '' -n 4000 in
  # A memory write: number its lines now, so this agent and the others get them.
  case "$in" in *siesta\ note*|*siesta\ correct*|*siesta\ remove*|*siesta\ forget*)
    f="${in#*siesta forget }"; [ "$f" = "$in" ] && f=""
    "$0" lines "${f%%[!0-9-]*}" </dev/null >/dev/null 2>&1 ;;
  esac
  { read -r _ top _ _ _ last _ prev < "$NEW"; } 2>/dev/null
  case "${top:-}" in ''|*[!0-9]*) top="" ;; esac
  case "$in" in *'"session_id":"'*) ;; *) exit 0 ;; esac
  # The tool's own input and output come after its name and can hold any key.
  head="${in%%\"tool_name\"*}"
  s="${head#*\"session_id\":\"}"; s="${s%%\"*}"
  ev="${head#*\"hook_event_name\":\"}"; ev="${ev%%\"*}"
  a=main
  case "$head" in *'"agent_id":"'*) a="${head#*\"agent_id\":\"}"; a="${a%%\"*}" ;; esac
  case "$s$a" in *[!A-Za-z0-9_-]*) exit 0 ;; esac
  case "$ev" in SessionStart|SubagentStart|UserPromptSubmit|PostToolUse) ;; *) exit 0 ;; esac
  # A plugin starts agents through this tool as well, and what a hook adds to that call
  # reaches no conversation: the next tool call or prompt shows the lines.
  case "${in#"$head"}" in '"tool_name":"Agent"'*|'"tool_name":"Task"'*) exit 0 ;; esac
  F="$SEEN/$s.$a"; B="$SEEN/$s.base"
  mark=""
  { read -r mark < "$F"; } 2>/dev/null
  case "$mark" in *[!0-9]*) mark="" ;; esac

  if [ "$ev" = SessionStart ] || [ "$ev" = SubagentStart ] || [ -z "$mark" ]; then
    [ -d "$SEEN" ] || mkdir -p "$SEEN" 2>/dev/null
    base=""; wake_seq
    # Rendered moments ago: this process may have read the block before.
    if [ -n "$base" ] && [ -n "${prev:-}" ] && [ -n "$(find "$OUT" -mmin -2 2>/dev/null)" ]; then
      case "$prev" in *[!0-9]*) ;; *) [ "$prev" -lt "$base" ] && base="$prev" ;; esac
    fi
    [ -n "$base" ] || base="${top:-0}"
    if [ "$ev" = SessionStart ] && [ "$a" = main ]; then
      # .base is what this process reads as its memory block; its subagents get the same copy.
      echo "$base" > "$B" 2>/dev/null
      # A resumed conversation still holds what it was shown.
      case "$head" in *'"source":"resume"'*) ;; *) mark="" ;; esac
      # Detached, so a session never waits for it.
      "$0" lines </dev/null >/dev/null 2>&1 &
    else
      own=""
      { read -r own < "$B"; } 2>/dev/null
      case "$own" in ''|*[!0-9]*) echo "$base" > "$B" 2>/dev/null ;; *) base="$own" ;; esac
      if [ "$ev" = SessionStart ]; then mark=""; fi
      if [ "$ev" = SubagentStart ] && [ -z "$mark" ]; then
        # A fork starts with its parent's conversation, additions included.
        case "$head" in *'"agent_type":"fork"'*) { read -r mark < "$SEEN/$s.main"; } 2>/dev/null ;; esac
      fi
    fi
    [ -n "$mark" ] || mark="$base"
    echo "$mark" > "$F" 2>/dev/null || exit 0
  fi
  [ -n "$top" ] && [ "$mark" -lt "$top" ] || exit 0

  # Parallel tool calls run this at once: one shows the lines, the others leave.
  if ! mkdir "$F.lock" 2>/dev/null; then
    [ -n "$(find "$F.lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] && rmdir "$F.lock" 2>/dev/null
    exit 0
  fi
  trap 'rmdir "$F.lock" 2>/dev/null' EXIT
  { read -r mark < "$F"; } 2>/dev/null
  # Claude Code cuts a hook's context at 10,000 characters.
  awk -F'\t' -v mark="$mark" -v ev="$ev" -v out="$F" -v cap=9000 '
    NR == 1 { split($0, h, " "); top = h[2]; next }
    $1 + 0 > mark + 0 { n++; text[n] = $3 }
    END {
      if (top + 0 <= mark + 0) exit
      for (i = n; i > 0; i--) {
        if (used + length(text[i]) + 1 > cap) break
        used += length(text[i]) + 1; body = body "\n" text[i]; shown++
      }
      left = top - mark - shown
      if (left > 0) body = body "\n(" left " older new lines left out: read them with ~/.siesta/refresh-wake.sh new " mark ")"
      head = "New memories (Siesta), newest first. Your memory block does not have them; where they disagree with it, they win."
      body = head body
      gsub(/\\/, "\\\\", body); gsub(/"/, "\\\"", body); gsub(/\n/, "\\n", body); gsub(/[\001-\037]/, " ", body)
      if (shown + left > 0)
        printf "{\"hookSpecificOutput\":{\"hookEventName\":\"%s\",\"additionalContext\":\"%s\"}}\n", ev, body
      print top > out
    }' "$NEW" 2>/dev/null
  exit 0
fi

if [ "${1:-}" = new ]; then
  from="${2:-}"
  if [ -z "$from" ]; then base=""; wake_seq; from="${base:-0}"; fi
  awk -F'\t' -v from="$from" 'NR > 1 && $1 + 0 > from + 0 { print $2 " " $3 }' "$NEW" 2>/dev/null
  exit 0
fi

[ -f "$ROOT/LOG.md" ] || exit 0
[ -d "$SEEN" ] && find "$SEEN" -mindepth 1 -mtime +30 -exec rm -rf {} + 2>/dev/null
tries=0
until mkdir "$ROOT/.new-lines.lock" 2>/dev/null; do
  [ -n "$(find "$ROOT/.new-lines.lock" -maxdepth 0 -mmin +2 2>/dev/null)" ] && rmdir "$ROOT/.new-lines.lock" 2>/dev/null
  tries=$((tries + 1)); [ "$tries" -gt 10 ] && exit 0
  sleep 1
done
trap 'rmdir "$ROOT/.new-lines.lock" 2>/dev/null' EXIT

# first line of new-lines.md: seq <last number> log <last entry> base <WAKE.md's number> prev <the day before's>
base=""; wake_seq
seq="${base:-0}"; log=-1; was=0; prev=0
{ read -r _ seq _ log _ was _ prev < "$NEW"; } 2>/dev/null
now=$(date -u +%Y-%m-%dT%H:%MZ)
old=$(( $(date +%s) - 14 * 86400 ))
old=$(date -u -r "$old" +%Y-%m-%dT%H:%MZ 2>/dev/null || date -u -d "@$old" +%Y-%m-%dT%H:%MZ)
save() { # save <base> <prev>: the kept lines, then the entries after <log>, with a new first line
  awk -F'\t' -v seq="$seq" -v mark="$log" -v base="$1" -v prev="$2" -v now="$now" -v old="$old" -v dropped="${3:-}" -v first="$log" '
    function add(text) { gsub(/\t/, " ", text); if (first >= 0) line[++n] = (++seq) "\t" now "\t" text }
    !entries && FNR > 1 && NF > 2 { if ($2 >= old) line[++n] = $0; next }
    !entries { next }
    /^## #[0-9]+ · / {
      split($0, part, " · "); id = substr(part[1], 5) + 0; tag = part[4]; link = part[5]; entry = id > mark
      if (id > top) top = id
      next
    }
    entry && link ~ /^removes/ { add("#" id " " tag " " substr(link, 9) " was removed: do not act on it."); entry = 0; next }
    entry && NF { add("#" id " " tag (link ? " " link ":" : "") " " $0); entry = 0 }
    END {
      if (dropped != "") add("summary #" dropped " was dropped as wrong or outdated: do not act on it, its lines are in siesta zoom " dropped)
      print "seq " seq " log " (top > mark ? top : mark) " base " base " prev " prev
      for (i = 1; i <= n; i++) print line[i]
    }' "$([ -f "$NEW" ] && echo "$NEW" || echo /dev/null)" entries=1 "$ROOT/LOG.md" > "$NEW.tmp" && mv "$NEW.tmp" "$NEW"
}
save "$was" "$prev" "${2:-}" || exit 0

day=$(( $(date +%s) - 5 * 3600 ))
day=$(date -r "$day" +%F 2>/dev/null || date -d "@$day" +%F)
first=""
{ IFS= read -r first < "$OUT"; } 2>/dev/null
case "$first" in *"new-lines-after="*"day=\"$day\""*) exit 0 ;; esac
wake=$(siesta wake 2>/dev/null) && [ -n "$wake" ] || exit 0
read -r _ seq _ log _ < "$NEW"
{
  echo '<memory name="siesta" new-lines-after="'"$seq"'" day="'"$day"'">'
  echo 'Rendered once a day; newer lines, corrections and dropped summaries arrive in the conversation under "New memories (Siesta)".'
  echo
  printf '%s\n' "$wake" | sed '/^- [0-9]* naps\{0,1\} pending: /d'
  echo '</memory>'
} > "$OUT.tmp" && mv "$OUT.tmp" "$OUT" && save "$seq" "$was"
exit 0
