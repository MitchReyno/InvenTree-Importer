/**
 * The agent VM's side of `pnpm dev`: boots and stops the Lima instance, and launches one relay per
 * provider. Commands and `launch` are passed in so tests can substitute them.
 */
const { spawn } = require('node:child_process')
const { constants } = require('node:os')
const { join, posix } = require('node:path')
const { lstat: fsLstat } = require('node:fs/promises')
const { commandLogger } = require('./log-format.cjs')
const { DevelopmentSettingsError, validGuestDirectory } = require('./settings.cjs')
const { setTimeout: delay } = require('node:timers/promises')

/** Names the launcher keeps through source reloads and stops the app for when they exit. */
const VM_CHILD_NAMES = [
  'vm-relay-claude',
  'vm-relay-codex',
  'vm-relay-claude-key',
  'vm-relay-codex-key',
]

/** A cold Lima boot takes about 36 s on an M1; this allows for a slow first boot or busy host. */
const VM_BOOT_TIMEOUT_MS = 180_000
const VM_STATUS_TIMEOUT_MS = 15_000
const VM_STOP_TIMEOUT_MS = 60_000
/** Healthy relays print nothing; a bad port or argument makes them exit within this. */
const CHILD_SETTLE_MS = 1000
/** How long a command gets to exit after SIGTERM before its group is killed. */
const KILL_GRACE_MS = 5000

/**
 * Runs a command in its own process group and resolves with its standard output, so a terminal
 * Ctrl-C cannot interrupt it. With `discardOutput` it holds no pipe to the launcher either, and
 * finishes even if the launcher quits.
 */
function runCommand(
  command,
  args,
  { timeout, signal, env, stderr, discardOutput = false, killGraceMs = KILL_GRACE_MS } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const child = spawn(command, args, {
      detached: true,
      env,
      stdio: discardOutput ? 'ignore' : ['ignore', 'pipe', stderr ? 'pipe' : 'ignore'],
    })
    let stdout = ''
    let timer
    let killTimer

    const signalGroup = (name) => {
      try {
        process.kill(-child.pid, name)
      } catch {}
    }

    const terminate = () => {
      signalGroup('SIGTERM')
      killTimer ??= setTimeout(() => signalGroup('SIGKILL'), killGraceMs)
    }

    if (timeout) {
      timer = setTimeout(terminate, timeout)
    }
    signal?.addEventListener('abort', terminate, { once: true })
    child.stdout?.on('data', (bytes) => {
      stdout += bytes
    })
    let partial = ''
    child.stderr?.on('data', (bytes) => {
      const lines = (partial + bytes).split('\n')
      partial = lines.pop()
      for (const line of lines) {
        stderr(line)
      }
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (partial) {
        stderr(partial)
      }
      clearTimeout(timer)
      clearTimeout(killTimer)
      signal?.removeEventListener('abort', terminate)
      if (code === 0) {
        resolve(stdout)
      } else {
        reject(new Error('command_failed'))
      }
    })
  })
}

const STANDARD_WRITE = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
}

/** Lima's own messages, in the same line as the app services, so a slow boot shows its cause. */
function limaMessages(write) {
  return commandLogger(write, 'limactl')
}

async function vmRunning(plan, { exec = runCommand, signal, env, write = STANDARD_WRITE } = {}) {
  let status
  try {
    status = await exec('limactl', ['list', '--format', '{{.Status}}', plan.name], {
      timeout: VM_STATUS_TIMEOUT_MS,
      signal,
      env,
      stderr: limaMessages(write),
    })
  } catch {
    throw new Error('vm_start_failed')
  }
  const value = status.trim()
  if (value === '') {
    throw new Error('vm_start_failed')
  }
  return value === 'Running'
}

async function startVm(plan, { exec = runCommand, signal, env, write = STANDARD_WRITE } = {}) {
  try {
    await exec('limactl', ['start', '--tty=false', plan.name], {
      timeout: VM_BOOT_TIMEOUT_MS,
      signal,
      env,
      stderr: limaMessages(write),
    })
  } catch {
    throw new Error('vm_start_failed')
  }
}

/**
 * Boots the VM when it is not running. `onBoot` runs before the boot starts, so a cancelled or failed
 * boot is still treated as this run's; callers record the boot there. Resolves true when it booted.
 */
async function ensureVmRunning(plan, { exec = runCommand, signal, env, write, onBoot }) {
  const running = await vmRunning(plan, { exec, signal, env, write })
  signal?.throwIfAborted()
  if (running) {
    return false
  }
  onBoot()
  await startVm(plan, { exec, signal, env, write })
  return true
}

/** The pairing files the session worker and the relays need. */
const PAIRING_FILES = ['ca.pem', 'cert.pem', 'key.pem']
/** The guest directory's name in the guest user's home, as the README pairs it. */
const GUEST_DIR_NAME = 'bench-intake-guest'

/** Refuses before any boot or service when the pairing directory lacks its certificates. */
async function checkPairing(pairDir, { lstat = fsLstat } = {}) {
  for (const file of PAIRING_FILES) {
    let stat
    try {
      stat = await lstat(join(pairDir, file))
    } catch {
      stat = null
    }
    if (!stat?.isFile()) {
      throw new DevelopmentSettingsError('vm_pairing_missing', [
        {
          name: 'INTAKE_VM_PAIR',
          hint: 'run pnpm vm:setup to pair the VM, or set INTAKE_VM_MANAGED=false',
        },
      ])
    }
  }
}

/** The relays' guest directory: the explicit one, or the default looked up in the booted guest. */
async function resolveGuestDir(
  plan,
  { exec = runCommand, env, signal, write = STANDARD_WRITE } = {},
) {
  if (plan.guestDir) {
    return plan.guestDir
  }
  let home
  try {
    home = await exec(
      'limactl',
      ['shell', '--workdir=/', plan.name, 'sh', '-c', 'printf %s "$HOME"'],
      {
        timeout: VM_STATUS_TIMEOUT_MS,
        env,
        signal,
        stderr: limaMessages(write),
      },
    )
  } catch {
    throw new Error('vm_guest_dir_unavailable')
  }
  const guestDir = posix.join(home.trim() || '.', GUEST_DIR_NAME)
  if (!home.trim().startsWith('/') || !validGuestDirectory(guestDir)) {
    throw new Error('vm_guest_dir_unavailable')
  }
  return guestDir
}

/** Only a VM this run booted is stopped: one that was already running may be in use elsewhere. */
function shouldStopVm(plan, booted) {
  return booted && !plan.keepRunning
}

async function stopVm(plan, { exec = runCommand, env } = {}) {
  try {
    // No pipes back: once signalled, the stop must not die writing to a launcher that has quit.
    await exec('limactl', ['stop', plan.name], {
      timeout: VM_STOP_TIMEOUT_MS,
      env,
      discardOutput: true,
    })
  } catch {
    throw new Error('vm_stop_failed')
  }
}

/**
 * The VM step of shutdown: stops a VM this run booted unless it is kept. Never throws, so the
 * launcher's lock release after it always runs; a failed stop names the command to run and
 * resolves false, so the launcher can exit with a failure.
 */
async function finishVm(plan, booted, { exec = runCommand, env, write = STANDARD_WRITE } = {}) {
  if (!shouldStopVm(plan, booted)) {
    return true
  }
  write.out(`Stopping VM ${plan.name}.\n`)
  try {
    await stopVm(plan, { exec, env })
    return true
  } catch {
    write.err(`vm_stop_failed: run limactl stop ${plan.name}\n`)
    return false
  }
}

const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

/** The conventional exit status for a process ended by a signal. */
function signalExitCode(name) {
  return 128 + constants.signals[name]
}

/**
 * While shutdown still has a VM to stop, or a live app's writer token to remove, holds the next Ctrl-C (or other stop signal) so the stop is
 * not skipped; the one after that quits at once, so a stop not yet started is skipped. Returns the release.
 */
function guardVmStop(
  plan,
  booted,
  {
    liveApp = false,
    on = (name, handler) => process.on(name, handler),
    off = (name, handler) => process.off(name, handler),
    write = STANDARD_WRITE,
    exit = (code) => process.exit(code),
  } = {},
) {
  const stopsVm = plan !== null && shouldStopVm(plan, booted)
  if (!stopsVm && !liveApp) {
    return () => {}
  }
  const stopping = stopsVm ? `the app and VM ${plan.name}` : 'the app'
  let held = false

  const hold = (signal) => {
    if (held) {
      exit(signalExitCode(signal))
      return
    }
    held = true
    // A closed terminal (SIGHUP) or a process manager (SIGTERM) gets no Ctrl-C hint.
    if (signal === 'SIGINT') {
      write.err(`Stopping ${stopping} first; press Ctrl-C again to quit without waiting.\n`)
    }
  }

  for (const name of SHUTDOWN_SIGNALS) {
    on(name, hold)
  }
  return () => {
    for (const name of SHUTDOWN_SIGNALS) {
      off(name, hold)
    }
  }
}

function relayEnv(plan, baseEnv, flags) {
  return {
    ...baseEnv,
    ...flags,
    INTAKE_VM_EVIDENCE_DELIVERY: plan.evidenceDelivery ?? 'file',
  }
}

/** Launches the relays and returns them at once, so the caller owns them before waiting. */
function startVmChildren(plan, { launch, execPath, repository, baseEnv }) {
  const relay = join(repository, 'tooling/deployment/bridge/relay.mjs')
  const relayArgs = [relay, plan.name, plan.port, plan.guestDir, plan.image]

  const neverReady = () => false

  const routes = [
    { INTAKE_VM_CLAUDE_SUBSCRIPTION: '1' },
    { INTAKE_VM_CODEX_SUBSCRIPTION: '1' },
    { INTAKE_VM_API_KEY_PROVIDER: 'claude' },
    { INTAKE_VM_API_KEY_PROVIDER: 'codex' },
  ]
  return VM_CHILD_NAMES.map((name, i) =>
    launch(
      name,
      execPath,
      relayArgs,
      { cwd: repository, env: relayEnv(plan, baseEnv, routes[i]) },
      neverReady,
    ),
  )
}

/** Fails startup, by name, when a relay exits within the settle window. */
async function confirmVmChildren(items, { settleMs = CHILD_SETTLE_MS, signal } = {}) {
  const settleTimer = new AbortController()
  const settleSignal = signal ? AbortSignal.any([signal, settleTimer.signal]) : settleTimer.signal
  const firstExit = Promise.race(items.map((item) => item.exited.then(() => item)))
  const settled = delay(settleMs, null, { signal: settleSignal })
  let stopped
  try {
    stopped = await Promise.race([firstExit, settled])
  } finally {
    settleTimer.abort()
    settled.catch(() => {})
  }
  if (stopped) {
    throw new Error(`${stopped.name}_stopped_during_startup`)
  }
}

module.exports = {
  checkPairing,
  resolveGuestDir,
  runCommand,
  ensureVmRunning,
  vmRunning,
  startVm,
  stopVm,
  shouldStopVm,
  finishVm,
  guardVmStop,
  startVmChildren,
  confirmVmChildren,
  VM_CHILD_NAMES,
}
