#!/bin/sh
# Samples turn memory in the selected VM while a run goes on: each turn container's cgroup
# memory.peak and memory.current, and the VM's MemAvailable. Read-only: it starts, stops and
# changes nothing. One tab-separated line a container a sample, until interrupted or the count ends.
set -eu
vm=${1:?provide the VM name}
interval=${2:-2}
samples=${3:-0}
case "$vm" in -*|*[!a-z0-9-]*) exit 2 ;; esac
case "$interval" in ''|*[!0-9]*) exit 2 ;; esac
case "$samples" in ''|*[!0-9]*) exit 2 ;; esac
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
n=0
while [ "$samples" -eq 0 ] || [ "$n" -lt "$samples" ]; do
  sample
  n=$((n + 1))
  sleep "$interval"
done
