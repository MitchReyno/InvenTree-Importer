#!/bin/bash
# The optional third argument runs the trusted app in host Docker.
set -euo pipefail
umask 077
vm=${1:?provide the dedicated qualification VM name}
image=${2:?provide the guest-loaded app image}
app_image=${3:-}
root=$(cd "$(dirname "$0")/../../../.." && pwd)
state=$(mktemp -d)
id=$(openssl rand -hex 8)
remote="/tmp/bench-pair-$id"
db="bench-dispatch-$id"
app="bench-coordinator-$id"
relay=''
sibling=''
lifecycle=${INTAKE_TEST_VM_LIFECYCLE:-}
guest() { limactl shell --workdir=/ "$vm" sudo "$@"; }
# Each scenario mode runs on the one controlled runner target its tests are written for.
case $lifecycle in
  '' | controlled) target='' ;;
  capacity) target=controlled-lifecycle deadline=900 ;;
  admission) target=controlled-provider deadline=1200 ;;
  gate-cancel) target=controlled-provider deadline=420 ;;
  greeting-cancel) target=controlled-greeting deadline=420 ;;
  *) echo "smoke: unknown INTAKE_TEST_VM_LIFECYCLE $lifecycle" >&2; exit 2 ;;
esac
if [[ -n $target ]]; then
  # The scenario tests read the VM's container events and markers with limactl themselves.
  if [[ -n "$app_image" ]]; then
    echo "smoke: mode $lifecycle runs from the checkout only, without an app image" >&2
    exit 2
  fi
  label=$(guest docker image inspect --format '{{ index .Config.Labels "bench.fixture-target" }}' "$image")
  if [[ $label != "$target" ]]; then
    echo "smoke: mode $lifecycle needs the $target runner; $image is labelled '${label}'" >&2
    exit 2
  fi
  echo "smoke: mode $lifecycle on $image ($(guest docker image inspect --format '{{.Id}}' "$image"), $label)"
fi
cleanup() {
  if [[ -n "$sibling" ]]; then kill "$sibling" 2>/dev/null || true; fi
  if [[ -n "$relay" ]]; then kill "$relay" 2>/dev/null || true; fi
  if [[ -n "$sibling" ]]; then wait "$sibling" 2>/dev/null || true; fi
  if [[ -n "$relay" ]]; then wait "$relay" 2>/dev/null || true; fi
  if [[ -n "$app_image" ]]; then docker rm -f "$app" >/dev/null 2>&1 || true; fi
  docker rm -f "$db" >/dev/null 2>&1 || true
  limactl shell --workdir=/ "$vm" sudo rm -rf "$remote" >/dev/null
  rm -rf "$state"
}
trap cleanup EXIT
# Starts the relay with the given lanes, replacing a running one.
start_relay() {
  if [[ -n "$relay" ]]; then
    kill "$relay" 2>/dev/null || true
    wait "$relay" 2>/dev/null || true
  fi
  export INTAKE_TEST_VM_RELAY_TURNS=$1
  INTAKE_VM_RELAY_TURNS=$1 "${relay_command[@]}" &
  relay=$!
}
# Runs one scenario step under the mode's deadline and a stall watchdog: the step is ended, in
# its own process group, once it runs past the deadline or prints nothing for the stall time.
watched() {
  local step=$1 stall=${INTAKE_TEST_VM_STALL:-150} log size last started now
  shift
  log="$state/$step.log"
  : > "$log"
  set -m
  "$@" > >(tee -a "$log") 2>&1 &
  local pid=$!
  set +m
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
    kill -TERM -- "-$pid" 2>/dev/null || true
    sleep 5
    kill -KILL -- "-$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    return 124
  done
  wait "$pid"
}
test_file() { node --import tsx --test --test-concurrency=1 "$@"; }
# Fails unless the step's log shows each named case passed: a name pattern that matches nothing,
# or a case skipped for the wrong mode, otherwise passes as an empty run.
passed() {
  local step=$1 name
  shift
  for name in "$@"; do
    if ! grep -qF "✔ $name (" "$state/$step.log"; then
      echo "smoke: $lifecycle step $step did not pass: $name" >&2
      return 1
    fi
  done
}
# The scenario modes: each step is one process test, or one case of it, against fresh relays.
scenarios() {
  # The tests' session limit; the relay control raises the lanes to it.
  export INTAKE_TEST_VM_SESSION_LIMIT=4
  case $lifecycle in
    capacity)
      # VM capacity binds below the default lanes; then the relay's lanes bind below both.
      start_relay 8
      watched vm-bound test_file --test-name-pattern='VM capacity' tests/process/shared-vm-capacity.test.ts
      passed vm-bound 'with VM capacity binding, an extra session stays queued without claiming'
      start_relay 2
      watched relay-bound test_file --test-name-pattern='relay lanes' tests/process/shared-vm-capacity.test.ts
      passed relay-bound 'with relay lanes binding, an extra session claims and is requeued without a command'
      # Each control lifts its case's limit, so the case's first assertion must fail.
      start_relay 8
      INTAKE_TEST_VM_CONTROL=1 watched vm-control test_file --test-name-pattern='VM capacity' tests/process/shared-vm-capacity.test.ts
      passed vm-control 'with VM capacity binding, an extra session stays queued without claiming'
      start_relay "$INTAKE_TEST_VM_SESSION_LIMIT"
      INTAKE_TEST_VM_CONTROL=1 watched relay-control test_file --test-name-pattern='relay lanes' tests/process/shared-vm-capacity.test.ts
      passed relay-control 'with relay lanes binding, an extra session claims and is requeued without a command'
      ;;
    admission)
      start_relay 8
      watched admission test_file tests/process/shared-vm-admission.test.ts
      passed admission 'a CLI always too slow to admit is requeued for each counted retry, then fails for admission' 'a CLI too slow to admit once is requeued once, then finishes' 'a second turn starts no guest until the first turn held at admission reports its start'
      INTAKE_TEST_VM_CONTROL=1 watched admission-bypass test_file --test-name-pattern='second turn starts no guest' tests/process/shared-vm-admission.test.ts
      passed admission-bypass 'a second turn starts no guest until the first turn held at admission reports its start'
      ;;
    gate-cancel)
      start_relay 8
      watched gate-cancel test_file tests/process/shared-vm-gate-cancel.test.ts
      passed gate-cancel 'a turn cancelled at the startup gate settles cancelled while its sibling holds the gate'
      INTAKE_TEST_VM_CONTROL=1 watched gate-bypass test_file tests/process/shared-vm-gate-cancel.test.ts
      passed gate-bypass 'a turn cancelled at the startup gate settles cancelled while its sibling holds the gate'
      ;;
    greeting-cancel)
      start_relay 8
      watched greeting-cancel test_file tests/process/shared-vm-greeting-cancel.test.ts
      passed greeting-cancel 'a turn cancelled while its guest is held before greeting has its containers removed'
      ;;
  esac
  local left
  left=$(guest docker ps -aq --filter name=bench-tool- | wc -l)
  if ((left != 0)); then
    echo "smoke: $left guest containers left in the VM after $lifecycle" >&2
    return 1
  fi
  echo "smoke: $lifecycle passed"
}
cd "$state"
"$root/tooling/deployment/bridge/pair.sh" "$vm" "$state/host" "$remote"
if [[ $lifecycle == controlled || -n $target ]]; then
  export INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1
  guest install -m 0444 /dev/stdin "$remote/browser-seccomp.json" < "$root/tooling/deployment/guest/browser-seccomp.json"
fi
if [[ $lifecycle == admission || $lifecycle == gate-cancel ]]; then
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
if [[ -n $target ]]; then
  export INTAKE_TEST_VM_NAME="$vm" INTAKE_TEST_VM_GUEST="$remote"
  cd "$root/intake-server"
  scenarios
  exit
fi
"${relay_command[@]}" &
relay=$!
cd "$root/intake-server"
if [[ $lifecycle == controlled ]]; then
  "${relay_command[@]}" &
  sibling=$!
  "${test_node[@]}" --import tsx --test tests/process/shared-vm-cancellation.test.ts
  exit
fi
"${test_node[@]}" --import tsx --test tests/process/shared-vm.test.ts
"${test_node[@]}" --import tsx --test --test-name-pattern="the session worker runs a synthetic session" tests/process/session-worker.test.ts
count=$(limactl shell --workdir=/ "$vm" sudo grep -rlx done "$remote/sessions" | wc -l)
test "$count" -eq 4
