#!/bin/bash
# The optional third argument runs the trusted app in host Docker.
set -euo pipefail
umask 077
vm=${1:?provide the dedicated qualification VM name}
image=${2:?provide the guest-loaded app image}
app_image=${3:-}
root=$(cd "$(dirname "$0")/../../../.." && pwd)
lifecycle=${INTAKE_TEST_VM_LIFECYCLE:-}
# Each scenario mode runs on the one controlled runner target its tests are written for, with a
# deadline for each step and one for the whole mode, cleanup apart.
mode_deadline=''
case $lifecycle in
  '' | controlled) target='' ;;
  capacity) target=controlled-lifecycle deadline=900 mode_deadline=2400 ;;
  admission) target=controlled-provider deadline=1200 mode_deadline=1800 ;;
  gate-cancel) target=controlled-provider deadline=420 mode_deadline=900 ;;
  greeting-cancel) target=controlled-greeting deadline=420 mode_deadline=600 ;;
  raw-output) target=controlled-provider deadline=600 mode_deadline=1500 ;;
  *) echo "smoke: unknown INTAKE_TEST_VM_LIFECYCLE $lifecycle" >&2; exit 2 ;;
esac
if [[ -n $target && -n "$app_image" ]]; then
  # The scenario tests read the VM's container events and markers with limactl themselves.
  echo "smoke: mode $lifecycle runs from the checkout only, without an app image" >&2
  exit 2
fi
# The run's names, before anything is allocated, so cleanup can find whatever was.
id=$(openssl rand -hex 8)
remote="/tmp/bench-pair-$id"
# The launch witness's PID file in the VM, outside the pairing directory guests can see.
witness_file="/tmp/bench-witness-$id.pid"
db="bench-dispatch-$id"
app="bench-coordinator-$id"
state=''
body=''
# How long cleanup may take, on top of the mode's deadline: a relay stops within 20 s.
cleanup_seconds=${INTAKE_TEST_VM_CLEANUP:-180}
limactl_bin=$(command -v limactl)

# Runs a command for at most $1 seconds (none when $1 is not positive), its output going to the
# file $2; 124 when it ran out. The command gets its own process group, which is killed when the
# command ends or its time runs out, so no descendant outlives it or holds the caller's output.
bounded() {
  local seconds=$1 out=$2 pid end status
  shift 2
  if ((seconds <= 0)); then return 124; fi
  set -m
  "$@" < /dev/null > "$out" 2>&1 &
  pid=$!
  set +m
  end=$((SECONDS + seconds))
  while kill -0 "$pid" 2>/dev/null; do
    if ((SECONDS >= end)); then
      kill -KILL -- "-$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 0.2
  done
  wait "$pid"
  status=$?
  kill -KILL -- "-$pid" 2>/dev/null || true
  return "$status"
}

# Every process the run starts is in one process group, the body's, so ending that group ends
# all of them. Its ID is taken in a section where a signal only marks the run as interrupted, so
# cleanup can never run between the launch and the registration.
signalled=0
critical=0
on_signal() {
  signalled=$1
  if ((critical == 0)); then exit "$1"; fi
}

# A probe for the registration gaps: sends this shell the signal inside the named gap.
probe() {
  if [[ ${INTAKE_TEST_VM_SIGNAL_PROBE:-} == "$1" ]]; then kill -TERM "$smoke_shell"; fi
}

# This run's guest containers: each turn its relays launched, by the run ID the guard recorded.
# TODO(#478): tool turns only; the default mode's bench-turn-<run> guests are neither removed nor checked.
run_guests() {
  if [[ -n $state && -f $state/guest-runs ]]; then
    awk '{ print "bench-tool-" $0; print "bench-tool-" $0 "-peer"; print "bench-tool-" $0 "-egress" }' "$state/guest-runs"
  fi
}

# Stops the run's processes, removes the containers and directories it made, then checks each is
# gone, all before one absolute deadline. Signals no longer interrupt it. Anything left or not
# confirmed gone fails the run, and the run's IDs, paths and logs are kept for whoever follows up.
cleanup() {
  local status=$? end left=() guests existing name out scratch
  trap '' INT TERM HUP
  trap - EXIT
  set +e
  probe cleanup
  # Nothing is allocated before the state directory, so without one there is nothing to remove.
  if [[ -z $state ]]; then exit "$status"; fi
  scratch="$state/cleanup.out"
  end=$((SECONDS + cleanup_seconds))
  remaining() { echo $((end - SECONDS)); }
  if [[ -n $body ]]; then
    # A relay stops its own guests on SIGTERM: 20 s for a launcher, then 10 s for its removal.
    kill -TERM -- "-$body" 2>/dev/null
    local stop_by=$((SECONDS + 40))
    while kill -0 -- "-$body" 2>/dev/null && ((SECONDS < stop_by && SECONDS < end)); do sleep 0.5; done
    kill -KILL -- "-$body" 2>/dev/null
    sleep 0.5
  fi
  guests=$(run_guests)
  # The keeper owns every turn container: each run is stopped through it, which removes its
  # containers and confirms them gone. A run it already removed answers at once.
  if [[ -n $guests && -f $state/guest-runs ]]; then
    while read -r run_id; do
      bounded "$(remaining)" /dev/null "$limactl_bin" shell --workdir=/ "$vm" sudo bench-turn stop "$run_id"
    done < "$state/guest-runs"
  fi
  bounded "$(remaining)" /dev/null "$limactl_bin" shell --workdir=/ "$vm" sudo sh -c "$WITNESS_STOP" witness-stop "$witness_file"
  bounded "$(remaining)" /dev/null "$limactl_bin" shell --workdir=/ "$vm" sudo rm -rf "$remote"
  if [[ -n "$app_image" ]]; then bounded "$(remaining)" /dev/null docker rm -f "$app"; fi
  bounded "$(remaining)" /dev/null docker rm -f "$db"

  # What is left: processes, guest containers, the pairing directory, host containers.
  if [[ -n $body ]] && kill -0 -- "-$body" 2>/dev/null; then left+=("process group $body"); fi
  if bounded "$(remaining)" "$scratch" "$limactl_bin" shell --workdir=/ "$vm" sudo sh -c \
    'if [ -e "$1" ]; then echo "directory $1"; fi; if [ -e "$2" ]; then echo "witness $2"; fi
    docker ps -a --format "{{.Names}}" --filter name=bench-tool-' \
    sh "$remote" "$witness_file"; then
    out=$(< "$scratch")
    if grep -q '^directory ' <<< "$out"; then left+=("VM pairing directory $remote"); fi
    if grep -q '^witness ' <<< "$out"; then left+=("VM launch witness $witness_file"); fi
    for name in $(comm -12 <(sort <<< "$guests") <(grep -v '^directory \|^witness ' <<< "$out" | sort)); do
      left+=("VM container $name")
    done
  else
    left+=("VM pairing directory $remote and guests unconfirmed: limactl failed or ran out of time")
  fi
  for name in "$db" ${app_image:+"$app"}; do
    if ! bounded "$(remaining)" "$scratch" docker ps -aq --filter "name=^$name\$"; then
      left+=("host container $name unconfirmed")
    elif [[ -s $scratch ]]; then
      left+=("host container $name")
    fi
  done
  if [[ -s $state/limactl-refused ]]; then
    echo "smoke: refused VM commands into a personal service:" >&2
    cat "$state/limactl-refused" >&2
    left+=("a refused command into a personal service")
  fi
  if ((${#left[@]})); then
    printf 'smoke: cleanup failed: %s\n' "${left[@]}" >&2
    echo "smoke: run $id kept for follow-up: local $state, VM $remote, database $db${app_image:+, app $app}" >&2
    if [[ -n $guests ]]; then echo "smoke: guest launches: $(tr '\n' ' ' <<< "$guests")" >&2; fi
    exit $((status ? status : 1))
  fi
  if ! bounded "$(remaining)" /dev/null rm -rf "$state"; then
    echo "smoke: cleanup failed: local directory $state not removed in time (run $id)" >&2
    exit $((status ? status : 1))
  fi
  exit "$status"
}
smoke_shell=$$
trap cleanup EXIT
trap 'on_signal 129' HUP
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
critical=1
state=$(mktemp -d)
probe allocation
critical=0
if ((signalled)); then exit "$signalled"; fi

guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
source "$root/tooling/deployment/tests/dispatch/witness.sh"

# Puts a guard in front of limactl for every mode. It refuses any `docker exec` in the VM and any
# command naming one of the VM's other containers or the personal pairing directory, recording
# it, and records the run ID of each tool turn a relay launches, for cleanup. An inventory that
# cannot be read stops the run.
# TODO(#477): refuses a forwarding relay's own pumps too, so a forwarding run on an empty VM fails.
guard_vm() {
  local real names
  real=$limactl_bin
  mkdir -m 700 "$state/bin"
  # Every container in the VM now except guests: the personal services and anything else.
  names=$(guest docker ps -a --format '{{.Names}}')
  grep -v '^bench-tool-' <<< "$names" | grep -v '^$' > "$state/personal" || true
  cat > "$state/bin/limactl" <<EOF
#!/bin/bash
args=("\$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  arg=\${args[i]}
  refused=''
  if [[ \$arg == docker && \${args[i + 1]:-} == exec ]] || [[ \$arg == /var/tmp/bench-personal* ]]; then
    refused=\$arg
  fi
  while IFS= read -r name; do
    if [[ -n \$name && \$arg == "\$name" ]]; then refused=\$arg; fi
  done < "$state/personal"
  if [[ -n \$refused ]]; then
    printf '%s\n' "\${args[*]:0:10}" >> "$state/limactl-refused"
    echo "smoke: refused a VM command into a personal service: \$refused" >&2
    exit 97
  fi
  if [[ \$arg == bench-turn && \${args[i + 1]:-} == launch && \${args[i + 3]:-} != none && \${args[i + 4]:-} == tools ]]; then printf '%s\n' "\${args[i + 2]:-}" >> "$state/guest-runs"; fi
done
exec "$real" "\$@"
EOF
  chmod 0700 "$state/bin/limactl"
  export PATH="$state/bin:$PATH"
}

# The VM's turn keeper admits no turn while closed; `pnpm vm:setup` leaves it open.
check_keeper_open() {
  local status
  if ! status=$("$limactl_bin" shell --workdir=/ "$vm" sudo bench-turn status) || [[ $status != *'"open":true'* ]]; then
    echo "smoke: VM $vm has no open turn keeper; run pnpm vm:setup first" >&2
    return 1
  fi
}

# Starts the relay with the given lanes, replacing a running one.
start_relay() {
  if [[ ${INTAKE_VM_STATUS_FORWARDING:-} != 0 ]]; then
    echo "smoke: mode $lifecycle would forward provider status into the personal services" >&2
    return 1
  fi
  stop_relay
  export INTAKE_TEST_VM_RELAY_TURNS=$1
  # Its error output, guest launches included, is kept for the tests to read.
  INTAKE_VM_RELAY_TURNS=$1 "${relay_command[@]}" 2> >(tee -a "$state/relay.log" >&2) &
  relay=$!
}

stop_relay() {
  if [[ -n "$relay" ]]; then
    kill "$relay" 2>/dev/null || true
    wait "$relay" 2>/dev/null || true
    relay=''
  fi
}

# A process's descendants, deepest first.
descendants() {
  local child
  for child in $(ps -A -o pid= -o ppid= | awk -v parent="$1" '$2 == parent { print $1 }'); do
    descendants "$child"
    echo "$child"
  done
}

# Signals a process and its descendants. Each stays in the body's process group, so cleanup ends
# any the walk misses.
kill_tree() {
  kill "-$1" $(descendants "$2") "$2" 2>/dev/null || true
}

# Runs one scenario step under the mode's deadline and a stall watchdog: the step and its
# descendants are ended once it runs past the deadline or prints nothing for the stall time.
watched() {
  local step=$1 stall=${INTAKE_TEST_VM_STALL:-150} log size last started now
  shift
  log="$state/$step.log"
  : > "$log"
  "$@" > >(tee -a "$log") 2>&1 &
  local pid=$!
  probe step
  started=$SECONDS last=$SECONDS size=0
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1
    now=$(wc -c < "$log")
    if ((now != size)); then size=$now last=$SECONDS; fi
    if ((SECONDS - started > ${INTAKE_TEST_VM_DEADLINE:-$deadline})); then
      echo "smoke: $lifecycle step $step passed its ${INTAKE_TEST_VM_DEADLINE:-$deadline}s deadline" >&2
    elif ((SECONDS - last > stall)); then
      echo "smoke: $lifecycle step $step stalled: no output for ${stall}s" >&2
    else
      continue
    fi
    kill_tree TERM "$pid"
    sleep 5
    kill_tree KILL "$pid"
    wait "$pid" 2>/dev/null || true
    return 124
  done
  wait "$pid"
}
test_file() { node --import tsx --test --test-concurrency=1 "$@"; }

# Docker's own list of the containers that start in the VM from now on: the launch check's witness
# of what really ran; see witness.sh.
start_witness() {
  witness_start "$state/started.log" "$witness_file"
}

# Stops the relays, then fails unless every guest container Docker saw start has its own launch
# record with its bundle command; see check-launches.cjs. A container named as the end marker,
# started last, proves the witness still captured events at the end of the run.
check_launches() {
  local marker="bench-witness-end-$id"
  stop_relay
  if [[ -n $sibling ]]; then
    kill "$sibling" 2>/dev/null || true
    wait "$sibling" 2>/dev/null || true
    sibling=''
  fi
  witness_finish "$marker" "$image" || return 1
  "${runtime:-node}" "$root/tooling/deployment/tests/dispatch/check-launches.cjs" "$state/relay.log" "$state/started.log" "$marker"
}
# Fails unless the step's log shows each named case passed, with the assertion of the run it
# was (`normal` or `control`): a name pattern that matches nothing, a case skipped for the wrong
# mode or a control flag the step did not set otherwise passes, or passes the other assertion.
passed() {
  local step=$1 run=$2 name
  shift 2
  for name in "$@"; do
    if ! grep -qF "✔ $name (" "$state/$step.log" ||
      ! grep -qxF "smoke: assertion $run passed: $name" "$state/$step.log"; then
      echo "smoke: $lifecycle step $step did not pass its $run assertion: $name" >&2
      return 1
    fi
  done
  if [[ -s $state/limactl-refused ]]; then
    echo "smoke: $lifecycle step $step tried to reach a personal service" >&2
    return 1
  fi
}
# The scenario modes: each step is one process test, or one case of it, against fresh relays.
# Every step sets its control flag, so an inherited one cannot turn a normal step into a control.
scenarios() {
  # The tests' session limit; the relay control raises the lanes to it.
  export INTAKE_TEST_VM_SESSION_LIMIT=4
  case $lifecycle in
    capacity)
      # VM capacity binds below the default lanes; then the relay's lanes bind below both.
      local vm_case='with VM capacity binding, an extra session stays queued without claiming'
      local relay_case='with relay lanes binding, an extra session claims and is requeued without a command'
      start_relay 8
      INTAKE_TEST_VM_CONTROL=0 watched vm-bound test_file --test-name-pattern='^(?:.+ )?with VM capacity binding, an extra session stays queued without claiming$' tests/agents/shared-vm-capacity.functional.test.ts
      passed vm-bound normal "$vm_case"
      start_relay 2
      INTAKE_TEST_VM_CONTROL=0 watched relay-bound test_file --test-name-pattern='^(?:.+ )?with relay lanes binding, an extra session claims and is requeued without a command$' tests/agents/shared-vm-capacity.functional.test.ts
      passed relay-bound normal "$relay_case"
      # Each control lifts its case's limit, so the case's first assertion must fail.
      start_relay 8
      INTAKE_TEST_VM_CONTROL=1 watched vm-control test_file --test-name-pattern='^(?:.+ )?with VM capacity binding, an extra session stays queued without claiming$' tests/agents/shared-vm-capacity.functional.test.ts
      passed vm-control control "$vm_case"
      start_relay "$INTAKE_TEST_VM_SESSION_LIMIT"
      INTAKE_TEST_VM_CONTROL=1 watched relay-control test_file --test-name-pattern='^(?:.+ )?with relay lanes binding, an extra session claims and is requeued without a command$' tests/agents/shared-vm-capacity.functional.test.ts
      passed relay-control control "$relay_case"
      ;;
    admission)
      local gate_case='a second turn starts no guest until the first turn held at admission reports its start'
      start_relay 8
      INTAKE_TEST_VM_CONTROL=0 watched admission test_file tests/agents/shared-vm-admission.functional.test.ts
      passed admission normal 'a CLI always too slow to admit is requeued for each counted retry, then fails for admission' 'a CLI too slow to admit once is requeued once, then finishes' "$gate_case"
      INTAKE_TEST_VM_CONTROL=1 watched admission-bypass test_file --test-name-pattern='^(?:.+ )?a second turn starts no guest until the first turn held at admission reports its start$' tests/agents/shared-vm-admission.functional.test.ts
      passed admission-bypass control "$gate_case"
      ;;
    gate-cancel)
      local gate_case='a turn cancelled at the startup gate settles cancelled while its sibling holds the gate'
      start_relay 8
      INTAKE_TEST_VM_CONTROL=0 watched gate-cancel test_file tests/agents/shared-vm-gate-cancel.functional.test.ts
      passed gate-cancel normal "$gate_case"
      INTAKE_TEST_VM_CONTROL=1 watched gate-bypass test_file tests/agents/shared-vm-gate-cancel.functional.test.ts
      passed gate-bypass control "$gate_case"
      ;;
    raw-output)
      local claude_case='a Claude VM tool turn stores its record without the token it started with or either saved during it'
      local codex_case='a Codex VM subscription tool turn stores a withheld record'
      start_relay 2
      INTAKE_TEST_VM_RAW_OUTPUT_PROVIDER=claude INTAKE_TEST_VM_CONTROL=0 watched raw-output-claude test_file tests/agents/shared-vm-raw-output-vm.functional.test.ts
      passed raw-output-claude normal "$claude_case"
      # The Codex subscription relay offers the `codex tools` route.
      export INTAKE_VM_CLAUDE_SUBSCRIPTION=0 INTAKE_VM_CODEX_SUBSCRIPTION=1
      start_relay 2
      INTAKE_TEST_VM_RAW_OUTPUT_PROVIDER=codex INTAKE_TEST_VM_CONTROL=0 watched raw-output-codex test_file tests/agents/shared-vm-raw-output-vm.functional.test.ts
      passed raw-output-codex normal "$codex_case"
      ;;
    greeting-cancel)
      start_relay 8
      INTAKE_TEST_VM_CONTROL=0 watched greeting-cancel test_file tests/agents/shared-vm-greeting-cancel.functional.test.ts
      passed greeting-cancel normal 'a turn cancelled while its guest is held before greeting has its containers removed'
      ;;
  esac
  stop_relay
  check_launches
  # The tests remove their own guests; cleanup only confirms it.
  local guests left
  guests=$(run_guests)
  left=$(comm -12 <(sort <<< "$guests") <(guest docker ps -a --format '{{.Names}}' --filter name=bench-tool- | sort) | wc -l)
  if ((left != 0)); then
    echo "smoke: $left guest containers of this run left in the VM after $lifecycle" >&2
    return 1
  fi
  echo "smoke: $lifecycle passed"
}

# Everything that allocates or waits on the VM, Docker or the tests, run as its own process
# group so the mode's deadline can end all of it.
run_body() {
  # Everything it starts stays in its process group.
  set +m
  relay=''
  sibling=''
  guard_vm
  # Status and catalogue forwarding starts processes in the provider's containers. A VM that
  # already holds containers (a personal installation's services) gets none: forwarding is off,
  # and a run that asks for it is refused before anything reaches those containers.
  if [[ -s $state/personal ]]; then
    if [[ ${INTAKE_VM_STATUS_FORWARDING:-} == 1 ]]; then
      echo "smoke: $vm already runs other containers ($(tr '\n' ' ' < "$state/personal")); a run with status forwarding (INTAKE_VM_STATUS_FORWARDING=1) needs a dedicated VM" >&2
      exit 2
    fi
    export INTAKE_VM_STATUS_FORWARDING=0
  fi
  if [[ -n $target ]]; then
    # The scenario modes never forward, whatever the VM holds.
    export INTAKE_VM_STATUS_FORWARDING=0
    label=$(guest docker image inspect --format '{{ index .Config.Labels "bench.fixture-target" }}' "$image")
    if [[ $label != "$target" ]]; then
      echo "smoke: mode $lifecycle needs the $target runner; $image is labelled '${label}'" >&2
      exit 2
    fi
    echo "smoke: mode $lifecycle on $image ($(guest docker image inspect --format '{{.Id}}' "$image"), $label)"
  fi
  cd "$state"
  # Helpers' temporary files (pairing's staging, each test's directories) go under the run's own
  # state, so cleanup removes them even when a helper is killed before its own cleanup runs.
  mkdir -m 700 "$state/tmp"
  export TMPDIR="$state/tmp"
  "$root/tooling/deployment/bridge/pair.sh" "$vm" "$state/host" "$remote"
  if [[ $lifecycle == controlled || -n $target ]]; then
    export INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1
    guest install -m 0444 /dev/stdin "$remote/browser-seccomp.json" < "$root/tooling/deployment/guest/browser-seccomp.json"
  fi
  if [[ $lifecycle == admission || $lifecycle == gate-cancel || $lifecycle == raw-output ]]; then
    # The subscription tool worker refuses a turn before its CLI starts without a stored token, so
    # the run gets an inert sentinel one. No real account or token is read or copied.
    mkdir "$state/claude-store"
    (cd "$root/intake-server" && node --import tsx --input-type=module -e '
      import { credentialStore } from "#/agents/shared-vm/claude-credential.ts"
      const store = credentialStore(process.argv[1])
      store.change(store.status().revision, "sk-ant-oat01-smoke-sentinel-token")
      store.close()
    ' "$state/claude-store")
    guest install -d -o 1000 -g 1000 -m 0700 "$remote/claude-store"
    guest install -o 1000 -g 1000 -m 0600 /dev/stdin "$remote/claude-store/claude.sqlite" < "$state/claude-store/claude.sqlite"
  fi
  if [[ $lifecycle == raw-output ]]; then
    # The test saves tokens to its host copy of the store, then into the guest's.
    export INTAKE_TEST_VM_CLAUDE_STORE="$state/claude-store"
    # An inert Codex account the CLI loads (`codex login status` reports it signed in): an ID token
    # with a placeholder subject and signature, and an opaque canary for its access token.
    guest install -d -o 1000 -g 1000 -m 0700 "$remote/codex-state" "$remote/codex-state/account"
    printf '%s\n' '{"OPENAI_API_KEY":null,"tokens":{"id_token":"eyJhbGciOiJub25lIn0.eyJzdWIiOiJpbmVydC1maXh0dXJlIn0.aW5lcnQ","access_token":"codex-account-canary-5f1e0c9b","refresh_token":"inert"}}' |
      guest install -o 1000 -g 1000 -m 0600 /dev/stdin "$remote/codex-state/account/auth.json"
  fi
  pw=$(openssl rand -hex 32)
  if [[ -n "$app_image" ]]; then
    network=(--network=none)
  else
    network=(-p 127.0.0.1::5432)
  fi
  docker run -d --rm --name "$db" "${network[@]}" -e POSTGRES_PASSWORD="$pw" postgres:17 >/dev/null
  for i in {1..45}; do docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break; sleep 1; done
  export INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox
  if [[ -n "$app_image" ]]; then
    export INTAKE_TEST_ADMIN_URL="postgresql://postgres:$pw@127.0.0.1:5432/postgres"
    export INTAKE_VM_PORT=14313 INTAKE_VM_PAIR=/tmp/bench-pair
    docker run --rm -d --name "$app" --network="container:$db" --cap-drop=ALL --security-opt=no-new-privileges \
      --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m --memory=900m --cpus=2 \
      -v "$root/test-kit:/app/intake-server/node_modules/@invimport/test-kit:ro" \
      -v "$root/intake-server/tests:/app/intake-server/tests:ro" \
      -e INTAKE_TEST_VM_LIFECYCLE -e INTAKE_TEST_ADMIN_URL -e INTAKE_TEST_ALLOW_CREATE_DATABASE -e INTAKE_VM_PORT -e INTAKE_VM_PAIR \
      "$app_image" sleep infinity >/dev/null
    COPYFILE_DISABLE=1 tar -C "$state/host" -cf - . | docker exec -i "$app" sh -ec 'umask 077; mkdir /tmp/bench-pair; tar -xf - --no-same-owner -C /tmp/bench-pair'
    if command -v node >/dev/null; then runtime=node; else
      docker cp "$app:/usr/local/bin/node" "$state/node"
      runtime="$state/node"
    fi
    relay_command=("$runtime" "$root/tooling/deployment/bridge/relay.mjs" "$vm" "$INTAKE_VM_PORT" "$remote" "$image" "$app")
    test_node=(docker exec "$app" node)
  else
    dbport=$(docker port "$db" 5432/tcp | cut -d: -f2)
    export INTAKE_TEST_ADMIN_URL="postgresql://postgres:$pw@127.0.0.1:$dbport/postgres"
    export INTAKE_VM_PAIR="$state/host"
    export INTAKE_VM_PORT=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
    relay_command=(node "$root/tooling/deployment/bridge/relay.mjs" "$vm" "$INTAKE_VM_PORT" "$remote" "$image")
    test_node=(node)
  fi
  start_witness
  # Every mode launches through the keeper.
  check_keeper_open
  if [[ -n $target ]]; then
    export INTAKE_TEST_VM_NAME="$vm" INTAKE_TEST_VM_GUEST="$remote" INTAKE_TEST_VM_RELAY_LOG="$state/relay.log"
    : > "$state/relay.log"
    cd "$root/intake-server"
    scenarios
    exit
  fi
  # Their error output, guest launches included, is kept for the launch check.
  "${relay_command[@]}" 2> >(tee -a "$state/relay.log" >&2) &
  relay=$!
  cd "$root/intake-server"
  if [[ $lifecycle == controlled ]]; then
    "${relay_command[@]}" 2> >(tee -a "$state/relay.log" >&2) &
    sibling=$!
    "${test_node[@]}" --import tsx --test tests/agents/shared-vm-cancellation.functional.test.ts
    check_launches
    exit
  fi
  "${test_node[@]}" --import tsx --test tests/agents/shared-vm.functional.test.ts
  "${test_node[@]}" --import tsx --test --test-name-pattern='^(?:.+ )?the session worker runs a synthetic session, waits for an answer and resumes with it$' tests/agents/session-worker.functional.test.ts
  count=$(limactl shell --workdir=/ "$vm" sudo grep -rlx done "$remote/sessions" | wc -l)
  test "$count" -eq 4
  check_launches
}

begun=$SECONDS
if [[ -n $mode_deadline ]]; then mode_deadline=${INTAKE_TEST_VM_MODE_DEADLINE:-$mode_deadline}; fi
critical=1
set -m
run_body &
probe launch
body=$!
set +m
critical=0
if ((signalled)); then exit "$signalled"; fi
while kill -0 "$body" 2>/dev/null; do
  if [[ -n $mode_deadline ]] && ((SECONDS - begun > mode_deadline)); then
    echo "smoke: mode $lifecycle passed its ${mode_deadline}s deadline" >&2
    exit 124
  fi
  sleep 1
done
wait "$body"
