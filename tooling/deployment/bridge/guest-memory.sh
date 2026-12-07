#!/bin/bash
# Applies the guest memory setup (zram swap, swappiness, pressure sampling) to a VM. The script's
# installed copy is the record that it ran: it is moved into place only after a run succeeds.
set -euo pipefail
vm=${1:?VM name}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ ]]
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
installed=/usr/local/sbin/bench-guest-memory
# Each run stages its own copy. Overlapping runs (pnpm vm:setup beside pnpm dev) take turns under
# a guest lock, and one that finds the same script already installed changes nothing.
staged="$installed.new.$$"
guest install -D -m 0755 /dev/stdin "$staged" < "$(dirname "$0")/../guest/memory.sh"
guest timeout 300 flock /run/bench-guest-memory.lock sh -c '
  if cmp -s "$1" "$2"; then
    rm -f "$1"
    exit 0
  fi
  if ! sh "$1"; then
    rm -f "$1"
    exit 1
  fi
  mv "$1" "$2"
' sh "$staged" "$installed"
