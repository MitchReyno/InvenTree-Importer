/**
 * `pnpm vm:setup` prepares the agent VM in one rerunnable command, and `pnpm dev` keeps its runner
 * image current. Both use the checks and steps in `vm-provision.cjs`, so they agree on "current".
 */
const { constants } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const {
  confirmVmChildren,
  ensureVmRunning,
  finishVm,
  resolveGuestDir,
  runCommand,
  startVmChildren,
} = require('./vm.cjs')
const {
  VmSetupError,
  browserPolicyCurrent,
  guestMemoryCurrent,
  buildImages,
  checkHostIdentityAlone,
  checkOperatorKey,
  checkPairing,
  checkPrerequisites,
  checkRunnerTag,
  ensureBrowserPolicy,
  ensureGuestMemory,
  ensureGuestServices,
  ensureOperatorKey,
  ensurePairing,
  ensureVm,
  ensureVmSize,
  guestImageDigest,
  loadRunner,
  releaseRunner,
  currentLocalRunner,
  pinCurrentRunner,
  reclaimRunnerImages,
  vmStatus,
  servicesState,
  sourceDigest,
} = require('./vm-provision.cjs')

/** The operator key file's name in the development state directory. */
const VM_OPERATOR_KEY_FILE = 'vm-operator-key'

/** Names the default guest directory before the guest exists to look it up. */
const GUEST_DIR_LABEL = '~/bench-intake-guest in the guest'

const STANDARD_WRITE = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
}

/** Codes that already say what went wrong; any other failure is reported by its step. */
const NAMED_FAILURES = new Set([
  'vm_setup_prerequisite_missing',
  'vm_pairing_mismatch',
  'vm_operator_key_mismatch',
  'vm_guest_service_start_failed',
  'vm_guest_service_provision_failed',
  'vm_guest_service_conflict',
  'vm_runner_image_name_reserved',
  'vm_disk_full',
  'vm_setup_cancelled',
])

/** How a step's result reads; `changed` and anything else read as done. */
const STEP_RESULTS = { done: 'already done', deferred: 'left as it is while the VM runs' }

/**
 * Runs one step, reports whether it changed anything, and names the step when it fails. A
 * cancelled run stops before the next step, so the cleanup after it still runs.
 */
async function step(name, write, action, signal) {
  if (signal?.aborted) {
    throw new VmSetupError('vm_setup_cancelled', name)
  }
  let result
  try {
    result = await action()
  } catch (error) {
    if (error instanceof VmSetupError && NAMED_FAILURES.has(error.code)) {
      throw error
    }
    throw new VmSetupError('vm_setup_step_failed', name, { cause: error })
  }
  write.out(`${name}: ${STEP_RESULTS[result] ?? 'done'}\n`)
  return result
}

/** Builds the images unless the local runner already carries the current digest. */
async function ensureImages(context) {
  context.runner = await pinCurrentRunner(context)
  if (context.runner) {
    return 'done'
  }
  context.write.out('Building the app, guest and runner images; this takes a few minutes.\n')
  context.runner = await buildImages(context)
  return 'changed'
}

/**
 * Reports what a reclaim freed. A failed reclaim is reported and skipped: it only frees space, and
 * a load that then runs out of space fails as `vm_disk_full`.
 */
async function reclaimSuperseded(context, options = {}) {
  const { plan, write } = context
  try {
    const reclaimed = await reclaimRunnerImages(context, options)
    if (reclaimed) {
      write.out(`Removed superseded runner images from VM ${plan.name}, freeing ${reclaimed}.\n`)
    }
  } catch (error) {
    // A cancelled start stops here rather than going on as if the reclaim had only failed.
    if (options.signal?.aborted) {
      throw error
    }
    write.err(`Could not remove superseded runner images from VM ${plan.name}; continuing.\n`)
  }
}

/** Loads the runner after making room for it: `vm:setup` may run beside `pnpm dev`'s relays. */
async function ensureRunnerLoaded(context) {
  if ((await guestImageDigest(context)) === context.digest) {
    return 'done'
  }
  await reclaimSuperseded(context)
  // The image the images step found or built, not whatever the runner tag names by now.
  await loadRunner(context, context.runner)
  return 'changed'
}

/**
 * The pairing and key are checked before anything is built or written, so a mismatch stops the
 * run with nothing changed.
 */
async function checkIdentity(context) {
  await checkPairing(context)
  await checkOperatorKey(context)
  return 'done'
}

/** The steps after the VM is running, in order. */
async function provisionGuest(context) {
  const { write, signal } = context
  await step('Pairing and operator key checks', write, () => checkIdentity(context), signal)
  await step('Images', write, () => ensureImages(context), signal)
  await step('Runner image in the VM', write, () => ensureRunnerLoaded(context), signal)
  await step('Pairing', write, () => ensurePairing(context), signal)
  await step('Operator key', write, () => ensureOperatorKey(context), signal)
  await step('Browser policy', write, () => ensureBrowserPolicy(context), signal)
  await step('Guest memory', write, () => ensureGuestMemory(context), signal)
  await step('Guest services', write, () => ensureGuestServices(context), signal)
  // The services now run the current image, so the one they ran before is unused.
  await reclaimSuperseded(context)
}

function nextSteps(plan) {
  return [
    '',
    `VM ${plan.name} is ready. To use it, set these in .env and restart pnpm dev:`,
    '',
    '  INTAKE_USE_MOCK_AI_AGENTS=false',
    '  INTAKE_RUN_AGENTS_IN_VM=true',
    '',
    `Then sign in under Settings › Agents with the operator key in ${plan.keyFile},`,
    `as the README's "VM agent runner" section describes.`,
    '',
  ].join('\n')
}

/**
 * The whole setup. The VM is stopped at the end only if this run started it and it isn't kept,
 * including after a failed step.
 */
async function runVmSetup({
  plan,
  repository,
  origin,
  keyFile,
  exec = runCommand,
  env,
  write = STANDARD_WRITE,
  signal,
  settleMs,
  digestOf = sourceDigest,
}) {
  const context = { plan, repository, origin, keyFile, exec, env, write, signal, settleMs }
  checkRunnerTag(plan)
  await checkPrerequisites({ exec, env })
  context.digest = await digestOf(repository)
  let booted = false
  context.onBoot = () => {
    booted = true
  }
  let failure = null
  try {
    let status
    try {
      status = await vmStatus(context)
    } catch (error) {
      throw new VmSetupError('vm_setup_step_failed', 'VM', { cause: error })
    }
    if (status === '') {
      // No VM yet, so no guest side: a host pairing or key already here is refused before a VM
      // and its disk are created.
      context.guestDir = plan.guestDir ?? GUEST_DIR_LABEL
      await step(
        'Pairing and operator key checks',
        write,
        () => checkHostIdentityAlone(context),
        signal,
      )
    }
    if (status !== '') {
      // A new VM is created at the template's size; an existing one may predate it.
      await step('VM size', write, () => ensureVmSize(context, status), signal)
    }
    await step('VM', write, async () => ((await ensureVm(context)) ? 'changed' : 'done'), signal)
    context.guestDir = await resolveGuestDir(plan, { exec, env, write })
    await provisionGuest(context)
  } catch (error) {
    failure = error
  }
  // A runner this run built is no longer needed under its build tag, loaded or not.
  await releaseRunner(context, context.runner)
  // The VM is stopped after a failure too; a failed stop is a failed run.
  const stopped = await finishVm(plan, booted, { exec, env, write })
  if (failure) {
    throw failure
  }
  if (!stopped) {
    throw new VmSetupError('vm_stop_failed', plan.name)
  }
  write.out(nextSteps({ ...plan, keyFile }))
}

/**
 * Before `pnpm dev` starts the relays: removes what a stopped VM left, checks the guest image, the
 * services and the browser policy, and runs only the steps still needed. A `localBuild` started
 * earlier is awaited before the local image is checked. Resolves true when it refreshed anything.
 */
async function refreshRunner({
  plan,
  guestDir,
  repository,
  origin,
  keyFile,
  exec = runCommand,
  env,
  write = STANDARD_WRITE,
  settleMs,
  localBuild,
  freshBoot = false,
  signal,
  digestOf = sourceDigest,
}) {
  const context = {
    plan,
    guestDir,
    repository,
    origin,
    keyFile,
    exec,
    env,
    write,
    settleMs,
    // A refresh only verifies the operator key; only setup makes one.
    keyVerifyOnly: true,
    // Ctrl-C stops a build mid-way; nothing is loaded or reprovisioned after it.
    buildSignal: signal,
  }
  checkRunnerTag(plan)
  // A pairing that doesn't match its guest would never authenticate; nothing starts on it.
  await checkPairing(context)
  // Only a VM this run just booted can have no turn under way: another relay may be using one
  // that was already running. Then turn containers left by its last stop can go, with their images.
  await reclaimSuperseded(context, { leftoverTurns: freshBoot, signal })
  context.digest = await digestOf(repository)
  const imageCurrent = (await guestImageDigest(context)) === context.digest
  const policyCurrent = !plan.tools || (await browserPolicyCurrent(context))
  const memoryCurrent = await guestMemoryCurrent(context)
  const services = await servicesState(context)
  const servicesCurrent = Object.values(services).every(({ state }) => state === 'current')
  if (imageCurrent && policyCurrent && memoryCurrent && servicesCurrent) {
    return false
  }
  // A key mismatch stops the refresh before anything is built, loaded or reprovisioned. Only setup
  // makes a key: with both missing, the refresh refuses rather than creating a new identity.
  await checkOperatorKey(context, { allowNone: false })
  if (!imageCurrent) {
    write.out(`Refreshing the runner image in VM ${plan.name}.\n`)
    let owned = null
    try {
      const built = await localBuild
      if (built?.error) {
        throw built.error
      }
      // The image the early build made, if it built these sources; else a current local one.
      let runner = built?.digest === context.digest ? built.runner : null
      if (!runner) {
        owned = (await pinCurrentRunner(context)) ?? (await buildImages(context))
        runner = owned
      }
      signal?.throwIfAborted()
      await loadRunner(context, runner)
    } catch (error) {
      if (signal?.aborted || (error instanceof VmSetupError && error.code === 'vm_disk_full')) {
        throw error
      }
      throw new VmSetupError('vm_runner_image_refresh_failed', plan.image, { cause: error })
    } finally {
      await releaseRunner(context, owned)
    }
  }
  signal?.throwIfAborted()
  if (!policyCurrent) {
    try {
      await ensureBrowserPolicy(context)
    } catch (error) {
      throw new VmSetupError('vm_setup_step_failed', `browser policy in ${plan.name}:${guestDir}`, {
        cause: error,
      })
    }
  }
  signal?.throwIfAborted()
  if (!memoryCurrent) {
    try {
      await ensureGuestMemory(context)
    } catch (error) {
      throw new VmSetupError('vm_setup_step_failed', `guest memory in ${plan.name}`, {
        cause: error,
      })
    }
  }
  // Checks the operator key before reprovisioning, and starts stopped services.
  // A Ctrl-C during the policy install changes no service.
  signal?.throwIfAborted()
  const servicesResult = await ensureGuestServices(context)
  if (servicesResult === 'changed') {
    // The services may have moved off an image, this run's load or an earlier one's.
    await reclaimSuperseded(context, { signal })
  }
  return true
}

/**
 * Builds the local images if they are older than the checkout, while the VM boots. Resolves with
 * the digest it built and a tag naming the runner it made, `{}` when nothing needed building, or
 * `{ error }` on failure rather than rejecting, for the refresh to report. `cancel` stops it;
 * `release` removes the runner's build tag once it is no longer needed.
 */
function startLocalBuild({
  plan,
  repository,
  env,
  signal,
  exec = runCommand,
  write = STANDARD_WRITE,
  digestOf = sourceDigest,
}) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const context = { plan, repository, env, exec, write, buildSignal: controller.signal }
  const build = async () => {
    context.digest = await digestOf(repository)
    if (await currentLocalRunner(context)) {
      return {}
    }
    write.out('Building the runner images while the VM starts.\n')
    return { digest: context.digest, runner: await buildImages(context) }
  }
  const result = build()
    .catch((error) => ({ error }))
    .finally(() => signal?.removeEventListener('abort', cancel))
  const release = async () => releaseRunner(context, (await result).runner)
  return { result, cancel, release }
}

/**
 * The launcher's VM side, in order: boot (recorded through `onBoot` before it starts, so the
 * launcher's shutdown stops a VM this run booted even after a failure), the guest directory, the
 * runner refresh, then the tunnel and relays. A failed refresh starts no relay. A stale local
 * image is built while the VM boots, and that build is finished or stopped before this returns.
 */
async function startManagedVm(plan, options) {
  const {
    onBoot,
    onRefreshed,
    signal,
    env,
    repository,
    origin,
    keyFile,
    launch,
    execPath,
    steps = {},
  } = options
  const {
    ensureRunning = ensureVmRunning,
    guestDirectory = resolveGuestDir,
    refresh = refreshRunner,
    startBuild = startLocalBuild,
    startChildren = startVmChildren,
    confirmChildren = confirmVmChildren,
  } = steps
  const bootAndRefresh = async (localBuild) => {
    let booted = false
    const recordBoot = () => {
      booted = true
      onBoot?.()
    }
    await ensureRunning(plan, { signal, env, onBoot: recordBoot })
    signal?.throwIfAborted()
    const guestDir = await guestDirectory(plan, { env, signal })
    signal?.throwIfAborted()
    const refreshed = await refresh({
      plan,
      guestDir,
      repository,
      origin,
      keyFile,
      env,
      localBuild: localBuild.result,
      freshBoot: booted,
      signal,
    })
    if (refreshed) {
      onRefreshed?.()
    }
    return guestDir
  }

  // A reserved runner tag is refused before the build could overwrite the image it names.
  checkRunnerTag(plan)
  const localBuild = startBuild({ plan, repository, env, signal })
  let guestDir
  try {
    guestDir = await bootAndRefresh(localBuild)
  } finally {
    // A build the refresh didn't wait for (its guest image was current) is not needed.
    localBuild.cancel()
    await localBuild.result
    await localBuild.release?.()
  }
  signal?.throwIfAborted()
  const children = startChildren(
    { ...plan, guestDir },
    { launch, execPath, repository, baseEnv: env },
  )
  return { children, confirmed: confirmChildren(children, { signal }) }
}

/** With the VM unmanaged, only the local image is compared, so the VM is never touched. */
async function staleImageWarning({
  plan,
  repository,
  exec = runCommand,
  env,
  digestOf = sourceDigest,
}) {
  const digest = await digestOf(repository)
  if (await currentLocalRunner({ exec, env, plan, digest })) {
    return null
  }
  return `The runner image ${plan.image} is older than this checkout; run pnpm vm:setup to refresh it.\n`
}

/** Explains a setup failure in one line, naming what it concerns. */
function failureLine(error) {
  if (!(error instanceof VmSetupError)) {
    return error?.message ?? String(error)
  }
  const detail = Array.isArray(error.detail) ? error.detail.join(' and ') : error.detail
  return detail ? `${error.code}: ${detail}` : error.code
}

/** The browser origin `pnpm dev` serves, which the guest management services are bound to. */
async function developmentOrigin(settings, env) {
  const { readTailnetIdentity, tailscaleOption } = require('./tailnet.cjs')
  const tailscale = tailscaleOption(settings, [])
  if (tailscale) {
    return (await readTailnetIdentity('tailscale', tailscale.port, env)).origin
  }
  return `http://127.0.0.1:${Number(settings.INTAKE_DEV_PORT || 4330)}`
}

/**
 * The environment Lima and Docker commands get, in `pnpm vm:setup` and `pnpm dev` alike: the base
 * process settings, Lima's home, and whatever selects the Docker engine, so both use the same one.
 */
function hostToolEnv(environment = process.env) {
  const names = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'LANG',
    'LIMA_HOME',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_CONFIG',
  ]
  return Object.fromEntries(
    names.filter((key) => environment[key]).map((key) => [key, environment[key]]),
  )
}

async function main() {
  const repository = resolve(__dirname, '../..')
  const env = hostToolEnv()
  const { developmentEnvironment } = require('./environment.cjs')
  const { resolveVmSetup } = require('./settings.cjs')
  const settings = await developmentEnvironment(repository)
  const { stateDirectory } = await import(
    pathToFileURL(join(repository, 'intake-server/src/dev/pg-identity.ts')).href
  )
  const state = stateDirectory(settings)
  const plan = resolveVmSetup(settings, { stateDirectory: state })
  const origin = await developmentOrigin(settings, env)
  // Steps run in their own process groups, so a Ctrl-C reaches only this process: the first one
  // stops the run after the current step and still stops a VM it started; the next quits at once.
  const cancel = new AbortController()
  const stop = (name) => {
    if (cancel.signal.aborted) {
      process.exit(128 + constants.signals[name])
    }
    process.stderr.write('Stopping after the current step; press Ctrl-C again to quit at once.\n')
    cancel.abort()
  }
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(name, stop)
  }
  await runVmSetup({
    plan,
    repository,
    origin,
    keyFile: join(state, VM_OPERATOR_KEY_FILE),
    env,
    signal: cancel.signal,
  })
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${failureLine(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = {
  runVmSetup,
  refreshRunner,
  startManagedVm,
  startLocalBuild,
  hostToolEnv,
  staleImageWarning,
  VM_OPERATOR_KEY_FILE,
  failureLine,
  VmSetupError,
}
