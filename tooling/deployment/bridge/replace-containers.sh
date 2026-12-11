#!/bin/bash
# Removes the named guest containers so a provisioning script can recreate them, but only when each
# existing one mounts nothing outside this installation's directory, except the turn keeper's
# retire socket's directory for the credential management containers (`vm-provision.cjs` keeps the
# same rule). A container that belongs to another installation, or one Docker can't list or
# inspect, stops the script before anything is removed.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?paired directory inside VM}
shift 2
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $# -gt 0 ]]
guest() { limactl shell --workdir=/ "$vm" "$@"; }
. "$(dirname "$0")/container-listing.sh"
existing=()
for name in "$@"; do
  if ! listing=$(container_listing "$name"); then
    echo "vm_guest_service_unknown: $name" >&2
    exit 5
  fi
  if [[ -z $listing ]]; then
    continue
  fi
  if ! mounts=$(guest sudo docker inspect --format '{{range .Mounts}}{{.Source}} {{end}}' "$name"); then
    echo "vm_guest_service_unknown: $name" >&2
    exit 5
  fi
  # Ownership needs evidence: a container with no mounts here isn't this installation's.
  if [[ -z ${mounts// /} ]]; then
    echo "vm_guest_service_conflict: $name" >&2
    exit 4
  fi
  for source in $mounts; do
    management=0
    [[ $name == bench-claude-management || $name == bench-codex-management ]] && management=1
    if [[ $management == 1 && $source == /run/bench-turn-keeper-retire ]]; then
      continue
    fi
    if [[ $source != "$dir/"* ]]; then
      echo "vm_guest_service_conflict: $name" >&2
      exit 4
    fi
  done
  existing+=("$name")
done
if (( ${#existing[@]} > 0 )); then
  guest sudo docker rm -f "${existing[@]}" >/dev/null
fi
