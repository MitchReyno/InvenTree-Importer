# Docker's own start events in the VM: the launch check's independent witness (check-launches.cjs).
# Sourced by smoke.sh and live-tools.sh, which define `guest` to run a root command in the VM.
#
# The collector runs in the VM and writes its PID to a file there, and is stopped there: ending
# only the local limactl leaves it running in the VM, holding one of the VM's SSH sessions.

# TODO(#546): an interrupted start or marker launch can leave a collector or marker in the VM.
# Stops the collector whose PID file is $1, if that process is still the collector.
WITNESS_STOP='if [ -s "$1" ]; then
  pid=$(cat "$1")
  if [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = docker ]; then kill "$pid"; fi
fi
rm -f "$1"'

witness=''
witness_log=''
witness_pid_file=''

# Records into $1 the name of each container that starts in the VM from now on; the collector's
# PID goes in the VM file $2.
witness_start() {
  local since waited
  witness_log=$1 witness_pid_file=$2
  since=$(guest date +%s)
  # Replaying from the start time covers the stream's own start-up.
  guest sh -c 'echo $$ > "$1" && exec docker events --since "$2" --filter type=container \
    --filter event=start --format "{{.Actor.Attributes.name}}"' witness "$witness_pid_file" "$since" \
    > "$witness_log" &
  witness=$!
  for ((waited = 0; waited < 20; waited++)); do
    if guest test -s "$witness_pid_file"; then return 0; fi
    kill -0 "$witness" 2>/dev/null || break
    sleep 0.5
  done
  echo 'witness: the Docker event collector did not start' >&2
  return 1
}

# Proves the record covers the run, then stops it: starts a container named $1 from image $2
# after everything else, and waits for its name in the log. Fails if the collector stopped early.
witness_finish() {
  local marker=$1 image=$2 waited status=0
  if [[ -z $witness ]] || ! kill -0 "$witness" 2>/dev/null; then
    echo 'witness: the Docker event collector stopped before the run ended' >&2
    status=1
  elif guest docker run --rm --network=none --entrypoint true --name "$marker" "$image" >/dev/null; then
    for ((waited = 0; waited < 30; waited++)); do
      grep -qxF "$marker" "$witness_log" && break
      sleep 1
    done
  else
    status=1
  fi
  witness_stop || status=1
  return "$status"
}

# Stops the collector in the VM, then waits for its local stream to end. Safe to call again.
witness_stop() {
  local waited
  if [[ -n $witness_pid_file ]]; then
    guest sh -c "$WITNESS_STOP" witness-stop "$witness_pid_file" || return 1
    witness_pid_file=''
  fi
  if [[ -n $witness ]]; then
    for ((waited = 0; waited < 20; waited++)); do
      kill -0 "$witness" 2>/dev/null || break
      sleep 0.5
    done
    kill "$witness" 2>/dev/null || true
    wait "$witness" 2>/dev/null || true
    witness=''
  fi
}
