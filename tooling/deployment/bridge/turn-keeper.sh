#!/bin/bash
# Fences turns on a VM and installs the turn keeper with this checkout's code and the guest's
# installation (guest directory, runner image and its digest). Admission is left closed.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?private guest directory}
image=${3:?runner image}
digest=${4:?runner image digest}
marker=${5:?installation marker}
claim=${6:-}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ && $digest =~ ^[0-9a-f]{64}$ && $marker =~ ^[0-9a-f]{64}$ ]]
keeper=$(dirname "$0")/../keeper
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
# A standalone install takes its own claim. Managed starts already own one from the probe.
if [[ -z $claim ]]; then
  # The host must observe the owner it replaces. A delayed standalone shell
  # cannot take over after a managed start has claimed the keeper.
  expected=$(guest sh -ec '
    file=/var/lib/bench-turn-keeper/install.claim
    if test -f "$file"; then cat "$file"; else echo none; fi')
  [[ $expected == none || $expected =~ ^[0-9a-f-]{36}$ ]]
  claim=$(guest sh -ec '
    state=/var/lib/bench-turn-keeper
    install -d -m 0700 "$state"
    exec 9>>"$state/install.lock"
    flock 9
    # As in claimInstall, wait for admission handlers whose client has exited.
    exec 8>>"$state/admission.lock"
    flock 8
    owner=none
    if test -f "$state/install.claim"; then owner=$(cat "$state/install.claim"); fi
    test "$owner" = "$1" || exit 1
    cat /proc/sys/kernel/random/uuid > "$state/install.claim.next"
    mv "$state/install.claim.next" "$state/install.claim"
    cat "$state/install.claim"' sh "$expected")
fi
[[ $claim =~ ^[0-9a-f-]{36}$ ]]
# One staging directory per install, so an install waiting for the VM's install lock keeps its own.
staged=$(guest mktemp -d /opt/bench-turn-keeper.new.XXXXXX)
[[ $staged =~ ^/opt/bench-turn-keeper\.new\.[A-Za-z0-9]+$ ]]
guest chmod 0755 "$staged"
COPYFILE_DISABLE=1 tar -C "$keeper" -cf - bench-turn.mjs bench-turn-keeper.initd container-specs.mjs docker.mjs journal.mjs keeper.mjs service-log.mjs turn-keeper.mjs \
  | guest tar -C "$staged" -xf -
guest sh -s -- "$staged" "$dir" "$image" "$digest" "$marker" "$claim" < "$keeper/install.sh"
