#!/bin/sh
# Runs as root in the VM: fences turns, then installs the staged keeper and its config. Admission
# is left closed; only the managed launcher reopens it, once its relays run. Safe to rerun after
# an interruption at any point: the code marker is published last, once the keeper answers.
set -eu
staged=$1 guest_dir=$2 image=$3 digest=$4 marker=$5
installed=/opt/bench-turn-keeper
state=/var/lib/bench-turn-keeper

turn_containers() {
  docker ps -a --format '{{.Names}}' | grep -E '^bench-(turn|tool)-' || true
}

# Waits for the keeper to answer; it recovers any journaled run before it listens.
wait_for_keeper() {
  i=0
  until bench-turn status >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || { echo turn_keeper_unavailable >&2; exit 1; }
    sleep 1
  done
}

command -v node >/dev/null 2>&1 || apk add --no-cache nodejs >/dev/null
if [ -x /etc/init.d/bench-turn-keeper ] && [ -x /usr/local/bin/bench-turn ]; then
  # A keeper is installed, maybe stopped by an earlier interrupted install: start it so it
  # recovers its journal, then fence it.
  rc-service bench-turn-keeper status >/dev/null 2>&1 || rc-service bench-turn-keeper start >/dev/null
  wait_for_keeper
  bench-turn close >/dev/null
  bench-turn drain 60000 >/dev/null || { echo turn_keeper_drain_failed >&2; exit 1; }
else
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
fi

install -d -m 0700 "$state"
printf '{"guest_dir":"%s","image":"%s","digest":"%s"}\n' "$guest_dir" "$image" "$digest" > "$state/config.json.tmp"
mv "$state/config.json.tmp" "$state/config.json"
if [ "$(cat "$installed/.installed" 2>/dev/null)" = "$marker" ]; then
  rm -rf "$staged"
else
  # Unpublished first, so an interruption from here on reinstalls on the next run.
  rm -f "$installed/.installed"
  rm -rf "$installed.old"
  if [ -d "$installed" ]; then
    mv "$installed" "$installed.old"
  fi
  mv "$staged" "$installed"
  rm -rf "$installed.old"
  printf '#!/bin/sh\nexec node %s/bench-turn.mjs "$@"\n' "$installed" > /usr/local/bin/bench-turn.tmp
  chmod 0755 /usr/local/bin/bench-turn.tmp
  mv /usr/local/bin/bench-turn.tmp /usr/local/bin/bench-turn
  install -m 0755 "$installed/bench-turn-keeper.initd" /etc/init.d/bench-turn-keeper
  rc-update add bench-turn-keeper default >/dev/null
  # Drained above, so a restart finds no run journaled and leaves Docker alone.
  rc-service bench-turn-keeper restart >/dev/null
fi
rc-service bench-turn-keeper status >/dev/null 2>&1 || rc-service bench-turn-keeper start >/dev/null
wait_for_keeper
printf '%s\n' "$marker" > "$installed/.installed.tmp"
mv "$installed/.installed.tmp" "$installed/.installed"
