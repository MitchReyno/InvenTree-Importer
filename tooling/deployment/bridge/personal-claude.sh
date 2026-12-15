#!/bin/bash
# Run after pair.sh. Nothing is published: the coordinator reaches these services through the pairing.
set -euo pipefail
umask 077
vm=${1:?VM name}
dir=${2:?paired directory inside VM}
image=${3:?personal runner image}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ ]]
guest() { limactl shell --workdir=/ "$vm" "$@"; }
# Records each service's launch on standard error, then starts it in the guest.
. "$(dirname "$0")/launch-record.sh"
run_id=$(node -p 'crypto.randomUUID()')
start() {
  local role=$1 container=$2
  shift 2
  launch_record "$run_id" "$role" "$container" "$image" run "$@"
  guest sudo docker run "$@"
}
guest test -d "$dir/guest"
guest sudo install -d -m 0700 -o 1000 -g 1000 "$dir/claude-store" "$dir/claude-versions" "$dir/claude-versions/key" "$dir/claude-versions/key/checks" "$dir/egress"
# Replaces only this provider's containers, and only when they belong to this installation; the store and egress directories stay.
bash "$(dirname "$0")/replace-containers.sh" "$vm" "$dir" bench-claude-egress bench-claude-management bench-claude-catalog
base=(--detach --restart=unless-stopped --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=1000:1000)
start egress bench-claude-egress "${base[@]}" --tmpfs=/tmp:rw,nosuid,nodev,size=16m --pids-limit=48 --memory=128m --name bench-claude-egress \
  --mount "type=bind,src=$dir/egress,dst=/run/egress" "$image" python3 /opt/guest-tools/guest-egress.py
# The guest pairing identity authenticates its private status-only endpoint to the coordinator.
# The management service settles near 150 MiB, so it gets the same cap as the Codex one. It has no
# network: token checks reach Anthropic only through the egress socket, which `fetch` finds by
# NODE_USE_ENV_PROXY. It owns the token versions, empties today's store into them on every start,
# and asks the turn keeper to retire a version before deleting it.
start credential bench-claude-management "${base[@]}" --network=none --tmpfs=/tmp:rw,nosuid,nodev,size=16m --pids-limit=48 --memory=384m \
  --name bench-claude-management \
  -e NODE_USE_ENV_PROXY=1 -e HTTPS_PROXY=http://127.0.0.1:14316 -e NO_PROXY=127.0.0.1,localhost \
  --mount "type=bind,src=$dir/guest,dst=/run/bench-pair,readonly" \
  --mount "type=bind,src=$dir/egress,dst=/run/egress,readonly" \
  --mount "type=bind,src=$dir/claude-store,dst=/run/claude-store" \
  --mount "type=bind,src=$dir/claude-versions,dst=/run/claude-versions" \
  --mount "type=bind,src=/run/bench-turn-keeper-retire,dst=/run/bench-turn-keeper-retire,readonly" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/credential-main.mjs
# The model catalogue reads the models endpoint with the token version a request names, so like a
# turn it has no network: only the Anthropic-only egress socket. It reads the versions, never
# writes them, and its pairing identity authenticates the catalogue endpoint.
start catalog bench-claude-catalog "${base[@]}" --network=none --tmpfs=/tmp:rw,nosuid,nodev,size=64m --pids-limit=128 \
  --memory=512m --name bench-claude-catalog \
  --mount "type=bind,src=$dir/guest,dst=/run/bench-pair,readonly" \
  --mount "type=bind,src=$dir/egress,dst=/run/egress,readonly" \
  -e NODE_USE_ENV_PROXY=1 -e HTTPS_PROXY=http://127.0.0.1:14316 -e NO_PROXY=127.0.0.1,localhost \
  --mount "type=bind,src=$dir/claude-versions,dst=/run/claude-versions,readonly" \
  --mount "type=bind,src=$dir/claude-versions/key/checks,dst=/run/claude-versions/key/checks" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/catalog-main.mjs
