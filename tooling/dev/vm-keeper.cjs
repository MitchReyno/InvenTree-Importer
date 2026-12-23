/**
 * The host side of the VM's turn keeper: whether the installed keeper is this checkout's, its
 * install (which fences turns first and leaves admission closed), reopening admission once the
 * relays run, and the per-VM serialisation of `pnpm vm:setup` and `pnpm dev`.
 */
const { spawn, spawnSync } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { mkdirSync, statSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { isAbsolute, join } = require('node:path')

/** The keeper's files, as `turn-keeper.sh` copies them into the VM. */
const KEEPER_FILES = [
  'bench-turn.mjs',
  'bench-turn-keeper.initd',
  'container-specs.mjs',
  'docker.mjs',
  'journal.mjs',
  'keeper.mjs',
  'service-log.mjs',
  'turn-keeper.mjs',
]
const KEEPER_DIRECTORY = 'tooling/deployment/keeper'
const INSTALLED_MARKER = '/opt/bench-turn-keeper/.installed'
const INSTALLED_CONFIG = '/var/lib/bench-turn-keeper/config.json'
/**
 * Prints one line each: the marker, the config, and `ready` when the keeper answers, since installed
 * bytes alone don't prove a running keeper after an interrupted install. Command substitution drops
 * the files' own trailing newlines.
 */
function keeperProbe(marker = INSTALLED_MARKER, config = INSTALLED_CONFIG) {
  return `printf '%s\\n' "$(cat ${marker} 2>/dev/null)" "$(cat ${config} 2>/dev/null)"; timeout 10 bench-turn status >/dev/null 2>&1 && echo ready; true`
}

/** The probe's fields, as `keeperCurrent` compares them. */
function parseKeeperProbe(output) {
  const [marker = '', config = '', ready = ''] = output.split('\n')
  return { marker: marker.trim(), config: config.trim(), ready: ready.trim() === 'ready' }
}
// Each keeper call has its own deadline in the guest, so a keeper that stops answering fails the
// call rather than the host's whole command; the drain's matches the installer's.
const FENCE =
  'timeout 30 bench-turn close >/dev/null && timeout 480 bench-turn drain 60000 >/dev/null'
// Above every guest deadline under the install lock, the drain's 480 s included.
const INSTALL_TIMEOUT_MS = 15 * 60_000
const GUEST_COMMAND_TIMEOUT_MS = 60_000

class VmKeeperError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code)
    this.code = code
    this.detail = detail
  }
}

/** A hash of the keeper's code, which marks the installed copy as this checkout's. */
async function keeperMarker(repository) {
  const hash = createHash('sha256')
  for (const name of KEEPER_FILES) {
    hash.update(`${name}\0`)
    hash.update(await readFile(join(repository, KEEPER_DIRECTORY, name)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** The config the keeper must hold: the guest directory, the runner image and its digest. */
function keeperConfig({ guestDir, image, digest }) {
  return JSON.stringify({ guest_dir: guestDir, image, digest })
}

// Wait out an installer that outlived its host. A delayed installer still outside the
// lock must see this claim before it can touch the running keeper.
function underInstallLock(command) {
  return [
    'set -eu',
    'state=${BENCH_TURN_KEEPER_ROOT:-}/var/lib/bench-turn-keeper',
    'install -d -m 0700 "$state"',
    'exec 9>>"$state/install.lock"',
    'flock 9',
    command,
  ].join('\n')
}

// Never replace an owner the host did not observe. Only a live host can answer
// a changed owner, so a delayed shell alone cannot supersede a newer claim.
function claimInstall(probe) {
  return underInstallLock(
    [
      // A timed-out bench-turn client can leave its keeper handler running.
      'exec 8>>"$state/admission.lock"',
      'flock 8',
      'owner=none',
      'if test -f "$state/install.claim"; then owner=$(cat "$state/install.claim"); fi',
      'if test "$owner" != "$2"; then echo "owner $owner"; exit 0; fi',
      'printf "%s" "$1" > "$state/install.claim.next"',
      'mv "$state/install.claim.next" "$state/install.claim"',
      'exec 8>&-',
      probe,
    ].join('\n'),
  )
}

async function claimAndProbe({ exec, plan, env, installClaim }) {
  let expected = 'none'
  // Usually the first call observes the previous owner and the second replaces it.
  // One old shell arriving between those calls can require a third.
  for (let attempt = 0; attempt < 3; attempt++) {
    const output = await exec(
      'limactl',
      [
        'shell',
        '--workdir=/',
        plan.name,
        'sudo',
        'sh',
        '-c',
        claimInstall(keeperProbe()),
        'sh',
        installClaim,
        expected,
      ],
      { timeout: INSTALL_TIMEOUT_MS, env },
    )
    if (!output.startsWith('owner ')) {
      return output
    }
    expected = output.slice('owner '.length).trim()
    if (!/^[a-f0-9-]{36}$/.test(expected)) {
      break
    }
  }
  throw new VmKeeperError('vm_refresh_lock_unavailable', plan.name)
}

/** Claim the install even on a no-refresh start, then check the installed keeper under the lock. */
async function keeperCurrent(context) {
  const { plan, guestDir, repository, digest } = context
  context.installClaim ??= randomUUID()
  const output = await claimAndProbe(context)
  const { marker, config, ready } = parseKeeperProbe(output)
  return (
    ready &&
    marker === (await keeperMarker(repository)) &&
    config === keeperConfig({ guestDir, image: plan.image, digest })
  )
}

/**
 * Closes admission and drains the keeper's runs (or, on a VM without one, restarts Docker and
 * removes every turn container), then installs this checkout's keeper and config, closed.
 */
async function installKeeper(context) {
  const { exec, plan, env, guestDir, repository, digest, write } = context
  // Again just before the VM changes: a relay may have started while images were prepared.
  ;(context.checkRelays ?? checkNoRelays)(plan.name, { env })
  await exec(
    'bash',
    [
      join(repository, 'tooling/deployment/bridge/turn-keeper.sh'),
      plan.name,
      guestDir,
      plan.image,
      digest,
      await keeperMarker(repository),
      context.installClaim,
    ],
    { timeout: INSTALL_TIMEOUT_MS, env, stderr: (line) => write?.err(`turn keeper: ${line}\n`) },
  )
}

// Keep the lock from the claim check through the last admission change.
function claimedAction(command) {
  return underInstallLock(
    [
      'test -n "$1" && test "$(cat "$state/install.claim")" = "$1" || exit 1',
      'export BENCH_TURN_INSTALL_CLAIM="$1"',
      command,
    ].join('\n'),
  )
}

/** Closes admission and drains the keeper's runs, for a refresh that leaves the keeper as it is. */
async function fenceTurns({ exec, plan, env, installClaim, checkRelays = checkNoRelays }) {
  checkRelays(plan.name, { env })
  // A force-quit host may have left this shell waiting to close a successor's keeper.
  const fence = claimedAction(FENCE)
  await exec(
    'limactl',
    ['shell', '--workdir=/', plan.name, 'sudo', 'sh', '-c', fence, 'sh', installClaim],
    {
      timeout: INSTALL_TIMEOUT_MS,
      env,
    },
  )
}

/** Opens admission for the runner image the relays use; the keeper refuses any other digest. */
async function openTurns({ exec, plan, env, digest, installClaim }) {
  try {
    await exec(
      'limactl',
      [
        'shell',
        '--workdir=/',
        plan.name,
        'sudo',
        'sh',
        '-c',
        claimedAction('timeout 30 bench-turn open "$2"'),
        'sh',
        installClaim,
        digest,
      ],
      {
        timeout: GUEST_COMMAND_TIMEOUT_MS,
        env,
      },
    )
  } catch (error) {
    throw Object.assign(new VmKeeperError('vm_turn_keeper_open_failed', plan.name), {
      cause: error,
    })
  }
}

/**
 * The host processes relaying turns for `vm` in this Lima home, from any checkout or release. The
 * home is the one `claimVmLock` locks under. A relay whose home can't be read counts as this VM's.
 */
function hostRelays(
  vm,
  { env = process.env, ps = readProcessTable, environmentOf = readProcessEnvironment } = {},
) {
  const pattern = new RegExp(`(^|/|\\s)relay\\.mjs\\s+${vm}(\\s|$)`)
  const home = directoryId(limaHome(env))
  return ps()
    .filter(({ command }) => pattern.test(command))
    .filter(({ pid }) => {
      const theirs = relayHomeId(environmentOf(pid))
      return home === undefined || theirs === undefined || theirs === home
    })
    .map(({ pid }) => pid)
}

/** Lima's home for commands run with `env`, as Lima resolves it. */
function limaHome(env) {
  return env.LIMA_HOME || join(env.HOME || homedir(), '.lima')
}

/** A directory's identity however its path is spelled; undefined when it can't be read. */
function directoryId(path) {
  if (!path || !isAbsolute(path)) {
    return undefined
  }
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return undefined
  }
}

/** A process's command and environment on one line, as `ps` prints them; empty when it can't. */
function readProcessEnvironment(pid) {
  const result = spawnSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' },
  })
  return result.status === 0 ? result.stdout.replace(/\n$/, '') : ''
}

/**
 * The identity of the Lima home in a relay's environment, or undefined when the text doesn't settle
 * it: `ps` leaves the environment out for a process it may not read, and separates variables with
 * spaces, so a value may run past what looks like the next variable.
 */
function relayHomeId(text) {
  const valuesOf = (name) =>
    [...text.matchAll(new RegExp(`(?<=\\s)${name}=`, 'g'))].map((match) =>
      text.slice(match.index + match[0].length),
    )
  const limaHomes = valuesOf('LIMA_HOME')
  const homes = valuesOf('HOME')
  const inHome = !/^\S/.test(limaHomes[0] ?? '')
  const candidates = inHome ? homes : limaHomes
  if (limaHomes.length > 1 || candidates.length !== 1) {
    return undefined
  }
  const [rest] = candidates
  // Every place the value could end, so its real end is always one of them.
  const ends = [...rest.matchAll(/(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g)].map(({ index }) => index)
  const paths = ends.map((end) => rest.slice(0, end))
  const ids = new Set(paths.map((path) => directoryId(inHome ? join(path, '.lima') : path)))
  ids.delete(undefined)
  return ids.size === 1 ? [...ids][0] : undefined
}

function readProcessTable() {
  const result = spawnSync('ps', ['-axo', 'pid=,command='], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' },
  })
  if (result.error || result.status !== 0) {
    throw new VmKeeperError('vm_process_list_failed')
  }
  return result.stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, command]) => ({ pid: Number(pid), command }))
}

/** Refuses to refresh a VM while relays for it run, so no older launcher starts a turn meanwhile. */
function checkNoRelays(vm, options) {
  const pids = hostRelays(vm, options)
  if (pids.length > 0) {
    throw new VmKeeperError(
      'vm_relays_running',
      `${vm} (pids ${pids.join(', ')}); stop pnpm dev first, or let its next start refresh the VM`,
    )
  }
}

function lockPath(vm, env = process.env) {
  return join(limaHome(env), '_bench-intake', `${vm}.lock`)
}

/**
 * Holds an exclusive `flock` on the file named by its argument for as long as its standard input
 * stays open, so the kernel frees the lock when the claiming process exits, however it exits.
 * Prints `locked` once held; exits 3 if another process holds it.
 */
const LOCK_HOLDER = [
  'use Fcntl qw(:flock);',
  'open(my $lock, ">>", $ARGV[0]) or exit 2;',
  'flock($lock, LOCK_EX | LOCK_NB) or exit 3;',
  '$| = 1; print "locked\\n";',
  '1 while <STDIN>;',
].join(' ')

/**
 * Takes the host lock for `vm`, which `pnpm vm:setup` and `pnpm dev` share across checkouts. The
 * lock is a kernel file lock, so a crashed holder never leaves it taken and two claims can't both
 * succeed. Resolves a release function; the lock is also released when this process exits.
 */
async function claimVmLock(vm, { env = process.env } = {}) {
  const path = lockPath(vm, env)
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  // Its own process group, so a Ctrl-C that this process survives can't free the lock.
  const holder = spawn('perl', ['-e', LOCK_HOLDER, path], {
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: true,
  })
  const outcome = await new Promise((resolve) => {
    let output = ''
    holder.stdout.on('data', (bytes) => {
      output += bytes
      if (output.includes('locked\n')) resolve('locked')
    })
    holder.once('error', () => resolve('unavailable'))
    holder.once('exit', (code) => resolve(code === 3 ? 'held' : 'unavailable'))
  })
  if (outcome !== 'locked') {
    holder.kill()
    throw new VmKeeperError(
      outcome === 'held' ? 'vm_refresh_lock_held' : 'vm_refresh_lock_unavailable',
      vm,
    )
  }
  // Held for the process's life without keeping it running.
  holder.stdout.destroy()
  holder.stdin.unref?.()
  holder.unref()
  let held = true
  return function release() {
    if (held) {
      held = false
      holder.stdin.end()
    }
  }
}

module.exports = {
  KEEPER_FILES,
  VmKeeperError,
  checkNoRelays,
  claimInstall,
  claimVmLock,
  fenceTurns,
  hostRelays,
  installKeeper,
  keeperConfig,
  keeperCurrent,
  keeperMarker,
  keeperProbe,
  lockPath,
  parseKeeperProbe,
  openTurns,
  readProcessEnvironment,
}
