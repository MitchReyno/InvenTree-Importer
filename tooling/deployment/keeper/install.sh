#!/bin/sh
# Runs as root in the VM: fences turns, then installs the staged keeper and its config. Admission
# is left closed; only the managed launcher reopens it, once its relays run.
set -eu
staged=$1 guest_dir=$2 image=$3 digest=$4 marker=$5
installed=/opt/bench-turn-keeper
state=/var/lib/bench-turn-keeper

turn_containers() {
  docker ps -a --format '{{.Names}}' | grep -E '^bench-(turn|tool)-' || true
}

command -v node >/dev/null 2>&1 || apk add --no-cache nodejs >/dev/null
if [ ! -x /etc/init.d/bench-turn-keeper ]; then
  # First install. No relay runs (the host checked), so nothing can start a legacy launch, but an
  # older launcher may have left a create in flight: restarting Docker settles it.
  rc-service docker restart >/dev/null
  i=0
  until docker info >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || { echo docker_unavailable >&2; exit 1; }
    sleep 1
  done
  turn_containers | xargs -r docker rm -f >/dev/null
  if [ -n "$(turn_containers)" ]; then
    echo legacy_turn_containers_remain >&2
    exit 1
  fi
else
  bench-turn close >/dev/null
  bench-turn drain 60000 >/dev/null || { echo turn_keeper_drain_failed >&2; exit 1; }
fi

install -d -m 0700 "$state"
printf '{"guest_dir":"%s","image":"%s","digest":"%s"}\n' "$guest_dir" "$image" "$digest" > "$state/config.json.tmp"
mv "$state/config.json.tmp" "$state/config.json"
printf '%s\n' "$marker" > "$staged/.installed"
if cmp -s "$staged/.installed" "$installed/.installed" 2>/dev/null; then
  rm -rf "$staged"
else
  rm -rf "$installed.old"
  if [ -d "$installed" ]; then
    mv "$installed" "$installed.old"
  fi
  mv "$staged" "$installed"
  rm -rf "$installed.old"
  install -m 0755 "$installed/bench-turn-keeper.initd" /etc/init.d/bench-turn-keeper
  printf '#!/bin/sh\nexec node %s/bench-turn.mjs "$@"\n' "$installed" > /usr/local/bin/bench-turn
  chmod 0755 /usr/local/bin/bench-turn
  rc-update add bench-turn-keeper default >/dev/null
  # Drained above, so a restart finds no run journaled and leaves Docker alone.
  rc-service bench-turn-keeper restart >/dev/null
fi
rc-service bench-turn-keeper status >/dev/null 2>&1 || rc-service bench-turn-keeper start >/dev/null
i=0
until bench-turn status >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 30 ] || { echo turn_keeper_unavailable >&2; exit 1; }
  sleep 1
done
