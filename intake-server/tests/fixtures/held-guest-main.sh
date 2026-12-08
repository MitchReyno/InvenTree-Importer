#!/bin/sh
# Entrypoint of the controlled-greeting runner. Runs every command at once, as the command
# itself, except the greeting peer's guest-main.ts while /run/bench-pair/hold exists in the VM.
set -eu
for arg in "$@"; do
  if [ "$arg" = src/agents/shared-vm/guest-main.ts ]; then
    if [ -e /run/bench-pair/hold ]; then
      echo held >&2
      while [ -e /run/bench-pair/hold ]; do sleep 0.2; done
    fi
    break
  fi
done
exec "$@"
