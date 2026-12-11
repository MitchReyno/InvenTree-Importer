#!/bin/bash
# Before rolling the agent VM back to a release older than credential versions (design decisions
# 7 and 10): closes the turn keeper, drains its turns, and removes both credential management
# containers, so no importer can take back what the conversion restores; the older release's
# scripts recreate them, which they couldn't with the retire socket's mount in place. Then it
# finishes what the management processes' start would (an interrupted import moves threads into
# the thread store, so it is mounted read-write), rebuilds the layout the older image reads,
# `claude-store` and `codex-state/account`, from the guest defaults, and marks each versions store
# as handed over. It converts only once Docker confirms both management containers gone.
# Admission stays closed; the older release's relays don't use the keeper.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?paired directory inside VM}
image=${3:?runner image of this release}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ ]]
guest() { limactl shell --workdir=/ "$vm" "$@"; }
. "$(dirname "$0")/container-listing.sh"
management=(bench-claude-management bench-codex-management)
guest sudo timeout 30 bench-turn close >/dev/null
guest sudo timeout 480 bench-turn drain 60000 >/dev/null
bash "$(dirname "$0")/replace-containers.sh" "$vm" "$dir" "${management[@]}"
for name in "${management[@]}"; do
  if ! listing=$(container_listing "$name") || [[ -n $listing ]]; then
    echo "vm_guest_service_not_removed: $name" >&2
    exit 5
  fi
done
guest sudo install -d -m 0700 -o 1000 -g 1000 "$dir/claude-store" "$dir/codex-state" \
  "$dir/claude-versions" "$dir/codex-versions" "$dir/codex-threads/subscription"
guest sudo docker run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --user=1000:1000 --tmpfs=/tmp:rw,nosuid,nodev,size=16m \
  --mount "type=bind,src=$dir/claude-store,dst=/run/claude-store" \
  --mount "type=bind,src=$dir/codex-state,dst=/run/codex-state" \
  --mount "type=bind,src=$dir/claude-versions,dst=/run/claude-versions" \
  --mount "type=bind,src=$dir/codex-versions,dst=/run/codex-versions" \
  --mount "type=bind,src=$dir/codex-threads/subscription,dst=/run/codex-threads" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/rollback-main.mjs
