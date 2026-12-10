#!/bin/bash
# Fences turns on a VM and installs the turn keeper with this checkout's code and the guest's
# installation (guest directory, runner image and its digest). Admission is left closed.
set -euo pipefail
vm=${1:?VM name}
dir=${2:?private guest directory}
image=${3:?runner image}
digest=${4:?runner image digest}
marker=${5:?installation marker}
[[ $vm =~ ^[a-z0-9][a-z0-9-]*$ && $dir =~ ^/[a-zA-Z0-9_./-]+$ && $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ && $digest =~ ^[0-9a-f]{64}$ && $marker =~ ^[0-9a-f]{64}$ ]]
keeper=$(dirname "$0")/../keeper
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
staged=/opt/bench-turn-keeper.new
guest rm -rf "$staged"
guest install -d -m 0755 "$staged"
COPYFILE_DISABLE=1 tar -C "$keeper" -cf - bench-turn.mjs bench-turn-keeper.initd container-specs.mjs docker.mjs journal.mjs keeper.mjs turn-keeper.mjs \
  | guest tar -C "$staged" -xf -
guest sh -s -- "$staged" "$dir" "$image" "$digest" "$marker" < "$keeper/install.sh"
