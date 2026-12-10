#!/bin/sh
# Runs inside the dedicated Linux VM. Only the paired supervisor owns the journal and TLS identity.
# relay.mjs runs it after launch-record.sh, which defines launch_record. Standard output carries
# the supervisor's TLS stream, so nothing else may write to it.
set -eu
directory=$1 image=$2 provider=$3
case $provider in claude|codex) ;; *) exit 2 ;; esac
delivery=${5:-file}
case $delivery in inline|file) ;; *) echo invalid_evidence_delivery >&2; exit 2 ;; esac
turn=$(mktemp -d)
run_id=${4:?operator run identity required}
case "$run_id" in *[!a-f0-9-]*|'') exit 2 ;; esac
name=bench-tool-$run_id
worker_id=''
cleanup() {
  # Removal of this individual Docker container ends its descendants. A missing receipt
  # or a failed engine operation leaves the coordinator's slot held for investigation.
  if [ -n "$worker_id" ] && docker rm -f "$worker_id" >/dev/null 2>&1 && [ -f "$turn/reap/turn" ]; then
    if read -r digest relative < "$turn/reap/turn" &&
       printf '%s' "$digest" | grep -Eq '^[0-9a-f]{64}$' &&
       printf '%s' "$relative" | grep -Eq '^[0-9a-f-]{36}/[0-9a-f-]{36}-[1-9][0-9]{0,18}$' &&
       [ "$(head -n 1 "$directory/sessions/$relative")" = "$digest" ]; then
      printf '%s\n' "$digest" | install -m 0444 /dev/stdin "$directory/sessions/$relative.reaped.tmp"
      mv "$directory/sessions/$relative.reaped.tmp" "$directory/sessions/$relative.reaped"
    fi
  fi
  docker rm -f "$name" "$name-peer" "$name-egress" >/dev/null 2>&1 || true
  rm -rf "$turn"
}
trap cleanup EXIT
trap 'exit 1' TERM HUP INT
install -d -m 0700 -o 1000 -g 1000 "$turn/rpc" "$turn/reap"
install -d -m 0700 -o 1000 -g 1000 "$directory/tool-sessions"
# The supervisor writes this turn's web policy here; egress reads it and the worker never sees it.
install -d -m 0700 -o 1000 -g 1000 "$turn/egress" "$turn/policy"
# One inspection names the image every container runs and whether it carries the raw output
# handshake, so a tag moved during the turn changes neither. A missing label means off.
inspected=$(docker image inspect --format '{{.Id}} {{index .Config.Labels "io.bench-intake.raw-output-handshake"}}' "$image")
image=${inspected%% *}
case "$image" in sha256:*) ;; *) exit 2 ;; esac
handshake=0
[ "${inspected#* }" = 1 ] && handshake=1
# start <role> <name> <docker run arguments>...: records the container's launch, then starts it.
start() {
  role=$1 container=$2
  shift 2
  launch_record "$run_id" "$role" "$container" "$image" run "$@"
  docker run "$@"
}
isolated() {
  role=$1 container=$2
  shift 2
  start "$role" "$container" --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=128 "$@"
}

if [ "$provider" = claude ]; then
  envarg=INTAKE_VM_CLAUDE_SUBSCRIPTION=1
  set -- --volume "$directory/claude-store:/run/claude-store:ro" --volume "$turn/egress:/run/egress:ro" \
    --tmpfs /home/node/.claude:uid=1000,gid=1000,mode=700,size=32m --tmpfs /home/node/.config:uid=1000,gid=1000,mode=700,size=4m
else
  envarg=INTAKE_VM_CODEX_SUBSCRIPTION=1
  set -- --volume "$directory/codex-state:/run/codex-state" --volume "$turn/egress:/run/egress:ro"
fi
start egress "$name-egress" -d --name "$name-egress" --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=24 --memory=64m --env "$envarg" \
  --volume "$turn/egress:/run/egress" --volume "$turn/policy:/run/policy:ro" "$image" python3 /opt/guest-tools/guest-egress.py >/dev/null
if [ -f "$directory/browser-seccomp.json" ]; then
  set -- --security-opt "seccomp=$directory/browser-seccomp.json" "$@"
fi
worker_id=$(isolated worker "$name" -d --name "$name" --memory=640m --tmpfs /tmp:rw,nosuid,nodev,size=64m \
  --env "$envarg" --env "INTAKE_VM_EVIDENCE_DELIVERY=$delivery" --env "INTAKE_VM_RAW_OUTPUT_HANDSHAKE=$handshake" "$@" --volume "$turn/rpc:/run/turn" \
  --volume "$directory/tool-sessions:/home/node/sessions" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/tool-worker.mjs)
i=0
while [ "$i" -lt 150 ]; do
  [ -S "$turn/rpc/worker.sock" ] && break
  i=$((i + 1))
  sleep .1
done
test -S "$turn/rpc/worker.sock"
isolated supervisor "$name-peer" --rm -i --name "$name-peer" --memory=256m --tmpfs /tmp:size=16m \
  --env "$envarg" --env INTAKE_VM_TOOL_WORKER=1 --env INTAKE_VM_REAP_PROOF=1 --env "INTAKE_VM_RAW_OUTPUT_HANDSHAKE=$handshake" --volume "$turn/reap:/run/reap" --volume "$turn/policy:/run/policy" --volume "$turn/rpc:/run/turn:ro" \
  --volume "$directory/guest:/run/bench-pair:ro" --volume "$directory/sessions:/home/node/sessions" \
  "$image" node --no-experimental-strip-types --enable-source-maps dist/guest/guest-main.mjs
