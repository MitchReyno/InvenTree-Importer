#!/bin/sh
# Runs as root in the agent VM: compressed swap, swappiness and memory-pressure sampling.
# Safe to run again; changes made here take effect at once except psi=1, which needs a restart.
set -eu

# --- zram swap: half of RAM (uncompressed), lz4, at priority 100, set up at every boot.
cat > /etc/local.d/zram.start <<'EOF'
#!/bin/sh
set -eu
grep -q '^/dev/zram0 ' /proc/swaps && exit 0
modprobe zram num_devices=1
# A device an earlier failed start left sized but not swapped on is reset before reuse.
if [ "$(cat /sys/block/zram0/disksize)" != 0 ]; then
  echo 1 > /sys/block/zram0/reset
fi
echo lz4 > /sys/block/zram0/comp_algorithm
awk '/^MemTotal:/ { print int($2 / 2) "K" }' /proc/meminfo > /sys/block/zram0/disksize
mkswap /dev/zram0 >/dev/null
swapon -p 100 /dev/zram0
EOF
cat > /etc/local.d/zram.stop <<'EOF'
#!/bin/sh
grep -q '^/dev/zram0 ' /proc/swaps && swapoff /dev/zram0
[ -e /sys/block/zram0/reset ] && echo 1 > /sys/block/zram0/reset
exit 0
EOF
chmod 755 /etc/local.d/zram.start /etc/local.d/zram.stop
rc-update add local default >/dev/null
/etc/local.d/zram.start

# --- zram swap-in is cheap, so pages are swapped in preference to dropping file cache.
echo 'vm.swappiness = 100' > /etc/sysctl.d/90-swap.conf
sysctl -q -w vm.swappiness=100

# --- one line every 10 s in /var/log/mem-pressure.log, kept to two files of 20 MiB.
cat > /usr/local/bin/mem-pressure-sample <<'EOF'
#!/bin/sh
# VM: pressure some/full avg10,avg60; swap-in/out counters; MemAvailable, SwapFree; zram
# original/compressed MiB. Each container: name, pressure full avg10, swap MiB, oom_kill count.
log=/var/log/mem-pressure.log
while :; do
  if [ -f "$log" ] && [ "$(wc -c < "$log")" -gt 20971520 ]; then
    mv "$log" "$log.1"
  fi
  {
    printf '%s ' "$(date -Iseconds)"
    if [ -r /proc/pressure/memory ]; then
      awk '{ printf "%s:%s,%s ", $1, substr($2, 7), substr($3, 7) }' /proc/pressure/memory
    else
      printf 'psi:off '
    fi
    awk '/^(pswpin|pswpout) / { printf "%s=%s ", $1, $2 }' /proc/vmstat
    awk '/^(MemAvailable|SwapFree):/ { printf "%s%dM ", $1, $2 / 1024 }' /proc/meminfo
    if [ -r /sys/block/zram0/mm_stat ]; then
      awk '{ printf "zram=%dM/%dM ", $1 / 1048576, $2 / 1048576 }' /sys/block/zram0/mm_stat
    fi
    docker ps --no-trunc --format '{{.ID}} {{.Names}}' 2>/dev/null | while read -r id name; do
      c=/sys/fs/cgroup/docker/$id
      [ -d "$c" ] || continue
      full=$(awk '/^full/ { print substr($2, 7) }' "$c/memory.pressure" 2>/dev/null)
      swap=$(awk '{ printf "%d", $1 / 1048576 }' "$c/memory.swap.current" 2>/dev/null)
      oom=$(awk '/^oom_kill / { print $2 }' "$c/memory.events" 2>/dev/null)
      printf '[%s full=%s swap=%sM oom_kill=%s] ' "$name" "${full:--}" "${swap:--}" "${oom:--}"
    done
    echo
  } >> "$log"
  sleep 10
done
EOF
chmod 755 /usr/local/bin/mem-pressure-sample
cat > /etc/init.d/mem-pressure <<'EOF'
#!/sbin/openrc-run
description="Samples VM and container memory pressure into /var/log/mem-pressure.log"
command=/usr/local/bin/mem-pressure-sample
command_background=true
pidfile=/run/mem-pressure.pid
depend() { need docker; }
EOF
chmod 755 /etc/init.d/mem-pressure
rc-update add mem-pressure default >/dev/null
rc-service mem-pressure restart >/dev/null 2>&1 || rc-service mem-pressure start >/dev/null

# --- Alpine's virt kernel builds pressure stall information but leaves it off without psi=1.
# limine-efi-updater copies only the EFI binary, so this edit survives kernel updates.
# Limine names the line `cmdline:` or `kernel_cmdline:`; every entry must end up with psi=1.
conf=/boot/limine/limine.conf
if [ ! -f "$conf" ]; then
  echo "guest_memory_psi_unset: $conf was not found" >&2
  exit 1
fi
sed -i -E '/^[[:space:]]*(kernel_)?cmdline:/{/(^|[[:space:]])psi=1([[:space:]]|$)/!s/$/ psi=1/}' "$conf"
if ! grep -qE '^[[:space:]]*(kernel_)?cmdline:' "$conf" ||
  grep -E '^[[:space:]]*(kernel_)?cmdline:' "$conf" | grep -qvE '(^|[[:space:]])psi=1([[:space:]]|$)'; then
  echo "guest_memory_psi_unset: no kernel command line in $conf took psi=1" >&2
  exit 1
fi
if [ ! -r /proc/pressure/memory ]; then
  echo "memory pressure metrics start after the VM next restarts" >&2
fi
