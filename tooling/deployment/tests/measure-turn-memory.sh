#!/bin/sh
# Samples turn memory in the selected VM while a run goes on: each turn container's cgroup
# memory.peak and memory.current, and the VM's MemAvailable. Read-only: it starts, stops and
# changes nothing. One tab-separated line a container a sample, until interrupted or the count ends.
# Each sample has a deadline (the fourth argument, 30 s by default); a sample that misses it is
# stopped with everything it started, and the run exits 124.
set -eu
vm=${1:?provide the VM name}
interval=${2:-2}
samples=${3:-0}
limit=${4:-30}
case "$vm" in -*|*[!a-z0-9-]*) exit 2 ;; esac
case "$interval" in ''|*[!0-9]*) exit 2 ;; esac
case "$samples" in ''|*[!0-9]*) exit 2 ;; esac
case "$limit" in ''|0|*[!0-9]*) exit 2 ;; esac
out=$(mktemp)
trap 'rm -f "$out"' EXIT
printf 'time\tcontainer\tmemory_peak\tmemory_current\tvm_mem_available_kib\n'
# One shell in the VM a sample, so a sample's lines share one time and one MemAvailable.
sample() {
  limactl shell --workdir=/ "$vm" sudo sh -s <<'EOF'
set -eu
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
available=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)
docker ps --no-trunc --filter name=bench-tool- --format '{{.ID}} {{.Names}}' |
  while read -r id name; do
    # The cgroup v2 directory of the container, under either Docker cgroup driver.
    dir=$(find /sys/fs/cgroup -maxdepth 4 -type d \( -name "$id" -o -name "docker-$id.scope" \) | head -n 1)
    peak=unreadable current=unreadable
    if [ -n "$dir" ]; then
      peak=$(cat "$dir/memory.peak" 2>/dev/null || echo unreadable)
      current=$(cat "$dir/memory.current" 2>/dev/null || echo unreadable)
    fi
    printf '%s\t%s\t%s\t%s\t%s\n' "$now" "$name" "$peak" "$current" "$available"
  done
printf '%s\tvm\t-\t-\t%s\n' "$now" "$available"
EOF
}
# Runs one sample in its own process group, its output to a file, so a stalled limactl and
# anything it started are killed at the deadline and no leftover holds this script's output.
bounded_sample() {
  set -m
  sample > "$out" &
  pid=$!
  set +m
  ticks=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$ticks" -ge $((limit * 5)) ]; then
      kill -KILL -- "-$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      echo "measure-turn-memory: a sample ran past ${limit}s" >&2
      exit 124
    fi
    sleep 0.2
    ticks=$((ticks + 1))
  done
  status=0
  wait "$pid" || status=$?
  kill -KILL -- "-$pid" 2>/dev/null || true
  cat "$out"
  return "$status"
}
n=0
while [ "$samples" -eq 0 ] || [ "$n" -lt "$samples" ]; do
  bounded_sample
  n=$((n + 1))
  sleep "$interval"
done
