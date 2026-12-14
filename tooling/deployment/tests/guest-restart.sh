#!/bin/sh
# Stops and restarts the explicitly selected qualification VM. Run only on a drained test VM.
set -eu
vm=${1:?dedicated test VM} candidate=${2:?candidate runner image} previous=${3:?compatible previous image}
case "$vm" in -*|*[!a-z0-9-]*) exit 2 ;; esac
volume=bench-restart-$(openssl rand -hex 8)
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
boot=$(guest cat /proc/sys/kernel/random/boot_id)
guest docker volume create "$volume" >/dev/null
trap 'guest docker volume rm "$volume" >/dev/null' EXIT
run() {
  guest docker run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --tmpfs /tmp:size=8m -v "$volume:/home/node" "$1" node --input-type=module -e '
      import * as journal from "./src/agents/shared-vm/journal.ts";
      const phase = process.argv[1];
      const replayed = async () => { throw Error("attempt to replay completed turn"); };
      const outcome = await journal.journalTurn("/home/node/restart-entry",{turn:"1",case:"restart"},async () => {
        if (phase !== "first") return replayed();
        return "done";
      });
      if (outcome !== "done") throw Error("unexpected terminal outcome");
      // A failed turn with a cause: the candidate records it with its detail record, and the
      // previous image reads the same entry through the outcome-only journalTurn.
      const failed = {turn:"1",case:"detail"};
      if (phase === "rollback") {
        const recorded = await journal.journalTurn("/home/node/restart-detail",failed,replayed);
        if (recorded !== "agent_turn_failed") throw Error("unexpected rollback outcome");
      } else {
        // The codec needs a loader; the runner image has tsx for its guest.
        const { register } = await import("tsx/esm/api");
        register();
        const { journalEnvelope } = await import("./src/agents/shared-vm/turn-end.ts");
        const end = await journal.journalTurnEnd("/home/node/restart-detail",failed,async () => {
          if (phase !== "first") return replayed();
          return {outcome:"agent_turn_failed",cause:"agent_memory_exhausted"};
        },{envelope:journalEnvelope("claude")});
        if (end.outcome !== "agent_turn_failed" || end.cause !== "agent_memory_exhausted") throw Error("unexpected recorded detail");
      }
    ' "$2"
}
run "$candidate" first
limactl stop "$vm"
limactl start --tty=false "$vm"
test "$boot" != "$(guest cat /proc/sys/kernel/random/boot_id)"
run "$previous" rollback
run "$candidate" replacement
echo 'Verified guest reboot, compatible runner rollback, a recorded cause kept across it and no repeat execution.'
