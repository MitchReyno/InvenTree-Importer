#!/bin/bash
# Before rolling the agent VM back to a release older than credential versions (design decisions
# 7 and 10): closes the turn keeper, drains its turns, then rebuilds the layout the older image
# reads, `claude-store` and `codex-state/account`, from the guest defaults. Admission stays closed;
# the older release's relays don't use the keeper.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?paired directory inside VM}
image=${3:?runner image of this release}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ ]]
guest() { limactl shell --workdir=/ "$vm" "$@"; }
guest sudo timeout 30 bench-turn close >/dev/null
guest sudo timeout 480 bench-turn drain 60000 >/dev/null
guest sudo install -d -m 0700 -o 1000 -g 1000 "$dir/claude-store" "$dir/codex-state" \
  "$dir/claude-versions" "$dir/codex-versions" "$dir/codex-threads/subscription"
guest sudo docker run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --user=1000:1000 --tmpfs=/tmp:rw,nosuid,nodev,size=16m \
  --mount "type=bind,src=$dir/claude-store,dst=/run/claude-store" \
  --mount "type=bind,src=$dir/codex-state,dst=/run/codex-state" \
  --mount "type=bind,src=$dir/claude-versions,dst=/run/claude-versions,readonly" \
  --mount "type=bind,src=$dir/codex-versions,dst=/run/codex-versions,readonly" \
  --mount "type=bind,src=$dir/codex-threads/subscription,dst=/run/codex-threads,readonly" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/rollback-main.mjs
