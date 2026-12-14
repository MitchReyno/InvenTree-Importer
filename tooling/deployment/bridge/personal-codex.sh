#!/bin/bash
# Reuse the paired guest identity, with a separate guest home and egress socket. Nothing is published.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?private paired directory}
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
guest sudo install -d -m 0700 -o 1000 -g 1000 "$dir/codex-state" "$dir/codex-egress" "$dir/codex-management-egress" "$dir/codex-versions" "$dir/codex-threads" "$dir/codex-threads/subscription"
# Replaces only this provider's containers, and only when they belong to this installation; the state and egress directories stay.
bash "$(dirname "$0")/replace-containers.sh" "$vm" "$dir" bench-codex-egress bench-codex-management
base=(--detach --restart=unless-stopped --read-only --tmpfs=/tmp:rw,nosuid,nodev,size=48m --cap-drop=ALL --security-opt=no-new-privileges --user=1000:1000 --pids-limit=100 --memory=384m -e INTAKE_VM_CODEX_SUBSCRIPTION=1)
start egress bench-codex-egress "${base[@]}" --name bench-codex-egress -e INTAKE_VM_MANAGEMENT_EGRESS=1 \
  --mount "type=bind,src=$dir/codex-management-egress,dst=/run/management-egress" \
  --mount "type=bind,src=$dir/codex-egress,dst=/run/egress" "$image" python3 /opt/guest-tools/guest-egress.py
# The guest pairing identity authenticates its private status-only endpoint to the coordinator.
# It has no network: sign-ins reach OpenAI only through the egress socket. It owns the sign-in
# versions and the thread store, moves today's signed-in home into them on every start, and asks
# the turn keeper to retire a version before deleting it.
start credential bench-codex-management "${base[@]}" --network=none --name bench-codex-management \
  --mount "type=bind,src=$dir/guest,dst=/run/bench-pair,readonly" \
  -e NODE_USE_ENV_PROXY=1 -e HTTPS_PROXY=http://127.0.0.1:14318 -e NO_PROXY=localhost,127.0.0.1 \
  --mount "type=bind,src=$dir/codex-egress,dst=/run/egress,readonly" \
  --mount "type=bind,src=$dir/codex-management-egress,dst=/run/management-egress,readonly" \
  --mount "type=bind,src=$dir/codex-state,dst=/run/codex-state" \
  --mount "type=bind,src=$dir/codex-versions,dst=/run/codex-versions" \
  --mount "type=bind,src=$dir/codex-threads/subscription,dst=/run/codex-threads" \
  --mount "type=bind,src=/run/bench-turn-keeper-retire,dst=/run/bench-turn-keeper-retire,readonly" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/credential-main.mjs
