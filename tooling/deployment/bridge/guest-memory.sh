#!/bin/bash
# Applies the guest memory setup (zram swap, swappiness, pressure sampling) to a VM. The script's
# installed copy is the record that it ran: it is moved into place only after a run succeeds.
set -euo pipefail
vm=${1:?VM name}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ ]]
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
installed=/usr/local/sbin/bench-guest-memory
# Each run stages its own copy, so two overlapping runs never run or publish each other's.
staged="$installed.new.$$"
guest install -D -m 0755 /dev/stdin "$staged" < "$(dirname "$0")/../guest/memory.sh"
if ! guest sh "$staged"; then
  guest rm -f "$staged"
  exit 1
fi
guest mv "$staged" "$installed"
