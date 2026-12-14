#!/bin/sh
# Runs as root in the VM: fences turns, then installs the staged keeper and its config. Admission
# is left closed; the refresh reopens it when it finishes. Installs are serialised in the VM by a
# file lock held for the whole run, whatever happens to the host that started them. Safe to rerun after
# an interruption at any point: a keeper that doesn't answer is fenced through Docker instead, and
# the code marker is published last, once the keeper answers.
set -eu
staged=$1 guest_dir=$2 image=$3 digest=$4 marker=$5
# Tests install under a scratch root; the VM uses the real paths.
root=${BENCH_TURN_KEEPER_ROOT:-}
installed=$root/opt/bench-turn-keeper
state=$root/var/lib/bench-turn-keeper
initd=$root/etc/init.d/bench-turn-keeper
client=$root/usr/local/bin/bench-turn

# Every Docker, keeper and OpenRC call made under the install lock has a deadline in the guest, so
# a stalled engine can't keep the lock after the host has given up.
# A keeper-made create or run call for a turn container, as `endOrphanCalls` in docker.mjs matches it.
launch_calls='docker (create|run) .*--name bench-t'

# Prints the turn containers Docker lists; a failed listing fails the install rather than reading
# as none.
turn_containers() {
  names=$(timeout 30 docker ps -a --format '{{.Names}}') || { echo docker_list_failed >&2; return 1; }
  printf '%s\n' "$names" | grep -E '^bench-(turn|tool)-' || true
}

# OpenRC, without the install lock's descriptor: a service it starts would otherwise hold the lock
# for its whole life, and the next install would wait on it forever.
rc() {
  timeout 150 rc-service "$@" 9>&-
}

# Waits up to `$1` seconds for the keeper to answer; it recovers any journaled run before it listens.
keeper_answers() {
  end=$(($(date +%s) + $1))
  until timeout 10 bench-turn status >/dev/null 2>&1; do
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 1
  done
}

# Without a working keeper to drain: end every launch call still running, such as one a relay that
# died mid-launch left behind, so none can reach Docker after this; restart Docker, which ends every
# container and any create in flight; then remove every turn container. No relay runs (the host
# checked).
hard_fence() {
  # TODO(#575): a legacy tool-turn shell paused between Docker calls survives this and can launch later.
  pkill -9 -f "$launch_calls" 9>&- || true
  if pgrep -f "$launch_calls" >/dev/null 2>&1; then
    echo turn_launches_remain >&2
    exit 1
  fi
  rc docker restart >/dev/null
  end=$(($(date +%s) + 60))
  until timeout 10 docker info >/dev/null 2>&1; do
    [ "$(date +%s)" -lt "$end" ] || { echo docker_unavailable >&2; exit 1; }
    sleep 1
  done
  left=$(turn_containers) || exit 1
  if [ -n "$left" ]; then
    printf '%s\n' "$left" | xargs timeout 60 docker rm -f >/dev/null || true
    left=$(turn_containers) || exit 1
  fi
  if [ -n "$left" ]; then
    echo turn_containers_remain >&2
    exit 1
  fi
}

install -d -m 0700 "$state"
exec 9>>"$state/install.lock"
flock 9
# A host can die while its guest is staging or waiting for this lock.
if [ "$(cat "$state/install.claim")" != "${6:?installation claim}" ]; then
  echo install_superseded >&2
  exit 1
fi
# Staging directories interrupted installs left behind. One waiting for this lock is newer.
find "$root/opt" -maxdepth 1 -name 'bench-turn-keeper.new.*' -mmin +60 -exec rm -rf {} +

command -v node >/dev/null 2>&1 || apk add --no-cache nodejs >/dev/null
fenced=''
if [ -x "$initd" ] && [ -x "$client" ]; then
  # A keeper is installed, maybe stopped by an earlier interrupted install: start it so it
  # recovers its journal, then fence it.
  rc bench-turn-keeper status >/dev/null 2>&1 || rc bench-turn-keeper start >/dev/null 2>&1 || true
  # TODO(#597): 120 s can cut short a slow but healthy startup recovery, which then gets fenced.
  if rc bench-turn-keeper status >/dev/null 2>&1 && keeper_answers 120; then
    BENCH_TURN_INSTALL_CLAIM="$6" timeout 30 bench-turn close >/dev/null
    # Past the drain's own budget (60 s, then DRAIN_REMOVAL_MS in keeper.mjs, 335 s), so a removal
    # that needs a Docker restart can finish within it.
    BENCH_TURN_INSTALL_CLAIM="$6" timeout 480 bench-turn drain 60000 >/dev/null || { echo turn_keeper_drain_failed >&2; exit 1; }
    fenced=1
  else
    # Its files are incomplete, for one: an install interrupted mid-replacement.
    echo turn_keeper_unanswered_fencing_docker >&2
    rc bench-turn-keeper stop >/dev/null 2>&1 || true
    if pgrep -f 'bench-turn-keeper/turn-keeper.mjs' >/dev/null 2>&1; then
      echo turn_keeper_still_running >&2
      exit 1
    fi
    rm -f "$installed/.installed"
  fi
fi
if [ -z "$fenced" ]; then
  # Closed on disk while no keeper runs, so the next one to start comes up closed.
  printf '{"open":false}' > "$state/admission.json.tmp"
  mv "$state/admission.json.tmp" "$state/admission.json"
fi
# First install, or a keeper that couldn't be drained.
[ -n "$fenced" ] || hard_fence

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
  printf '#!/bin/sh\nexec node %s/bench-turn.mjs "$@"\n' "$installed" > "$client.tmp"
  chmod 0755 "$client.tmp"
  mv "$client.tmp" "$client"
  install -m 0755 "$installed/bench-turn-keeper.initd" "$initd"
  rc-update add bench-turn-keeper default >/dev/null
  # Fenced above: a drained keeper finds no run journaled, and after a Docker fence any run it
  # journaled has no container left.
  rc bench-turn-keeper restart >/dev/null
fi
rc bench-turn-keeper status >/dev/null 2>&1 || rc bench-turn-keeper start >/dev/null
keeper_answers 120 || { echo turn_keeper_unavailable >&2; exit 1; }
case $(timeout 10 bench-turn status) in
  *'"open":false'*) ;;
  *) echo turn_keeper_not_closed >&2; exit 1 ;;
esac
printf '%s\n' "$marker" > "$installed/.installed.tmp"
mv "$installed/.installed.tmp" "$installed/.installed"
