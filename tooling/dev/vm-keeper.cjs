/**
 * The host side of the VM's turn keeper: whether the installed keeper is this checkout's, its
 * install (which fences turns first and leaves admission closed), reopening admission once the
 * relays run, and the per-VM serialisation of `pnpm vm:setup` and `pnpm dev`.
 */
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { mkdirSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { processStartedAt } = require('./supervisor-lock.cjs')

/** The keeper's files, as `turn-keeper.sh` copies them into the VM. */
const KEEPER_FILES = [
  'bench-turn.mjs',
  'bench-turn-keeper.initd',
  'container-specs.mjs',
  'docker.mjs',
  'journal.mjs',
  'keeper.mjs',
  'turn-keeper.mjs',
]
const KEEPER_DIRECTORY = 'tooling/deployment/keeper'
const INSTALLED_MARKER = '/opt/bench-turn-keeper/.installed'
const INSTALLED_CONFIG = '/var/lib/bench-turn-keeper/config.json'
const PROBE = `cat ${INSTALLED_MARKER} 2>/dev/null; echo; cat ${INSTALLED_CONFIG} 2>/dev/null; true`
const INSTALL_TIMEOUT_MS = 5 * 60_000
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

/** Whether the VM runs this checkout's keeper, configured for this guest directory and image. */
async function keeperCurrent(context) {
  const { exec, plan, env, guestDir, repository, digest } = context
  const output = await exec(
    'limactl',
    ['shell', '--workdir=/', plan.name, 'sudo', 'sh', '-c', PROBE, 'sh'],
    { timeout: GUEST_COMMAND_TIMEOUT_MS, env },
  )
  const [marker = '', config = ''] = output.split('\n')
  return (
    marker.trim() === (await keeperMarker(repository)) &&
    config.trim() === keeperConfig({ guestDir, image: plan.image, digest })
  )
}

/**
 * Closes admission and drains the keeper's runs (or, on a VM without one, restarts Docker and
 * removes every turn container), then installs this checkout's keeper and config, closed.
 */
async function installKeeper(context) {
  const { exec, plan, env, guestDir, repository, digest, write } = context
  await exec(
    'bash',
    [
      join(repository, 'tooling/deployment/bridge/turn-keeper.sh'),
      plan.name,
      guestDir,
      plan.image,
      digest,
      await keeperMarker(repository),
    ],
    { timeout: INSTALL_TIMEOUT_MS, env, stderr: (line) => write?.err(`turn keeper: ${line}\n`) },
  )
}

/** Opens admission for the runner image the relays use; the keeper refuses any other digest. */
async function openTurns({ exec, plan, env, digest }) {
  try {
    await exec(
      'limactl',
      ['shell', '--workdir=/', plan.name, 'sudo', 'bench-turn', 'open', digest],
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

/** The host processes relaying turns for `vm`, from any checkout or release. */
function hostRelays(vm, { ps = readProcessTable } = {}) {
  const pattern = new RegExp(`(^|/|\\s)relay\\.mjs\\s+${vm}(\\s|$)`)
  return ps()
    .filter(({ command }) => pattern.test(command))
    .map(({ pid }) => pid)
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
  const lima = env.LIMA_HOME || join(env.HOME || homedir(), '.lima')
  return join(lima, '_bench-intake', `${vm}.lock`)
}

/**
 * Takes the host lock for `vm`, which `pnpm vm:setup` and `pnpm dev` share across checkouts. A
 * lock whose holder is gone, or is another process now using its pid, is taken over. Resolves a
 * release function; the lock is also released when this process exits.
 */
function claimVmLock(vm, { env, startedAt = processStartedAt } = {}) {
  const path = lockPath(vm, env)
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  const record = JSON.stringify({ pid: process.pid, started_at: startedAt(process.pid) ?? null })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, record, { flag: 'wx', mode: 0o600 })
      let held = true
      const release = () => {
        if (held) {
          held = false
          process.off('exit', release)
          try {
            if (readFileSync(path, 'utf8') === record) {
              unlinkSync(path)
            }
          } catch {}
        }
      }
      process.once('exit', release)
      return release
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
    const holder = readHolder(path)
    if (holder && holderLive(holder, startedAt)) {
      throw new VmKeeperError('vm_refresh_lock_held', `${vm} by pid ${holder.pid}`)
    }
    try {
      unlinkSync(path)
    } catch {}
  }
  throw new VmKeeperError('vm_refresh_lock_held', vm)
}

function readHolder(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function holderLive(holder, startedAt) {
  if (!Number.isInteger(holder.pid) || holder.pid <= 0) {
    return false
  }
  const live = startedAt(holder.pid)
  return live !== undefined && (holder.started_at === null || live === holder.started_at)
}

module.exports = {
  KEEPER_FILES,
  VmKeeperError,
  checkNoRelays,
  claimVmLock,
  hostRelays,
  installKeeper,
  keeperConfig,
  keeperCurrent,
  keeperMarker,
  lockPath,
  openTurns,
}
