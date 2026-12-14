#!/bin/sh
# The default controlled smoke runs two synthetic turns and one per key route.
# Match the keeper's SESSION_RELATIVE and journalTurn's digest and outcome.
set -eu
pair=${1:?provide the smoke pairing directory}

check_route() {
  root=$pair/$1
  count=0
  for file in "$root"/*/*; do
    [ ! -L "${file%/*}" ] && [ -f "$file" ] && [ ! -L "$file" ] || continue
    relative=${file#"$root"/}
    printf '%s\n' "$relative" | grep -Eq '^[0-9a-f-]{36}/[0-9a-f-]{36}-[1-9][0-9]{0,18}$' || continue
    if awk 'NR == 1 { digest = length($0) == 64 && $0 ~ /^[0-9a-f]+$/ }
            NR == 2 { completed = $0 == "done" }
            END { exit !(digest && NR == 2 && completed) }' "$file"; then
      count=$((count + 1))
    fi
  done
  if [ "$count" -ne "$2" ]; then
    echo "smoke: expected $2 completed journals in $1, found $count" >&2
    exit 1
  fi
}

check_route sessions 2
check_route claude-key-plain-sessions 1
check_route codex-key-plain-sessions 1
