#!/usr/bin/env node
const { createRequire } = require('node:module')
const { mkdir, lstat, readFile, writeFile, realpath, rename } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { createServer: netServer } = require('node:net')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { watchCode, snapshot } = require('./dev/watch.cjs')
const {
  resolveDevelopmentSettings,
  resolveVmSetup,
  targetEnvironment,
  settingsRefusalLines,
  withTargetSettingNames,
  startupSummary,
  DevelopmentSettingsError,
} = require('./dev/settings.cjs')
const { launch, stop, stopInOrder, startupGroup, failureCode } = require('./dev/process.cjs')
const { developmentEnvironment } = require('./dev/environment.cjs')
const { launcherArguments } = require('./dev/arguments.cjs')
const { useSavedServer } = require('./dev/saved-servers.cjs')
const {
  agentChildEnvironment,
  apiChildEnvironment,
  apiTargetEnv,
  setupWriterEnvironment,
  applyRunnerConfigPath,
  startsApplyRunner,
  startSupervision,
  supervisedEnv,
} = require('./dev/stack.cjs')
const { readTailnetIdentity, tailscaleOption } = require('./dev/tailnet.cjs')
const {
  VmSetupError,
  failureLine,
  hostToolEnv,
  startManagedVm,
  staleImageWarning,
} = require('./dev/vm-setup.cjs')
const { claimSupervisorLock, processStartedAt } = require('./dev/supervisor-lock.cjs')
const { bindSessionEnd, finishOwnedRun } = require('./dev/session.cjs')
const { listenForPause, pausedSession, superviseWithPauses } = require('./dev/pause.cjs')
const { checkPairing, finishVm, guardVmStop, VM_CHILD_NAMES } = require('./dev/vm.cjs')
const { openSavedLogs } = require('./dev/saved-logs.cjs')
const { designationRequest, openLiveApp, refusalLines } = require('./dev/live-app.cjs')

const repository = resolve(__dirname, '..')
const intake = join(repository, 'intake-server')
const intakeRequire = createRequire(join(intake, 'package.json'))
const {
  DOCKER_NOT_RUNNING_MESSAGE,
  DOCKER_NOT_RUNNING_STATUS,
  DockerNotRunningError,
  dockerPath,
  requireDockerDaemon,
} = intakeRequire('#/dev/docker-cli.ts')
// The launcher's redactor is this process's, which `launch` uses for every child line.
const { registerConfigSecrets, registerEnvironmentSecrets, registerSecret } =
  intakeRequire('#/redaction/secrets.ts')
const baseEnv = Object.fromEntries(
  ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG']
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]),
)
// The same environment `pnpm vm:setup` gives Lima and Docker, so both use the same engine.
const vmEnv = hostToolEnv()

/** Every profile runs agent sessions, so this is the only processing worker. */
const SESSION_WORKER = {
  entry: 'src/agents/session/session-worker-main.ts',
  ready: 'session supervisor ready',
}

/**
 * The session worker reports ready once its startup check of held slots is done: up to 45 s for
 * each of up to 8 held VM turns, asked one at a time (`STARTUP_REAP_CHECK_MS`, `MAX_SESSION_SLOTS`
 * in intake-server/src/agents), on top of an ordinary start.
 */
const AGENTS_READY_MS = 30_000 + 8 * 45_000

// Survive source reloads: the browser keeps its connection through these.
const FRONT_DOOR = new Set(['ui', 'tailnet', 'tailscale-serve'])
// The relays reconnect to the restarted worker.
const KEPT_THROUGH_RELOAD = new Set([...FRONT_DOOR, ...VM_CHILD_NAMES])

function isVmChild(item) {
  return VM_CHILD_NAMES.includes(item.name)
}

/**
 * The app first, then the VM relays: a stopping agent worker confirms its VM turns
 * were reaped through a relay's next connection, which a stopped relay never makes.
 */
function stopOwned(items) {
  return stopInOrder([items.filter((item) => !isVmChild(item)), items.filter(isVmChild)], stop)
}

async function freePort(requested = 0) {
  const server = netServer()
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(requested, '127.0.0.1', done)
  })
  const port = server.address().port
  await new Promise((done) => server.close(done))
  return port
}

// TODO(#860): setup output is inherited, so it skips redaction and the saved run.
async function run(command, args, env, cwd = repository, signal, options = {}) {
  signal?.throwIfAborted()
  const child = spawn(command, args, { cwd, env, stdio: 'inherit', shell: false, detached: true })
  let timer
  const abort = () => {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
      timer = setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }, 2000)
    }
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) {
    abort()
  }
  let code
  try {
    code = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('close', done)
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }

  if (signal?.aborted) {
    throw new Error('development_setup_failed')
  }
  // The child already printed the sentence. A generic setup failure would hide it.
  if (options.explainedStatus !== undefined && code === options.explainedStatus) {
    throw new DockerNotRunningError(true)
  }
  if (code !== 0) {
    throw new Error('development_setup_failed')
  }
}

function applicationArgs(entry) {
  return ['--import', pathToFileURL(intakeRequire.resolve('tsx')).href, entry]
}

async function publishRunning(root, origin, children, pause) {
  const described = []
  for (const item of children) {
    const startedAt = processStartedAt(item.child.pid)
    described.push({
      name: item.name,
      pid: item.child.pid,
      ...(startedAt ? { startedAt } : {}),
      ...(item.group ? { group: true } : {}),
    })
  }
  const file = join(root, `running-${randomUUID()}.json`)
  await writeFile(
    file,
    JSON.stringify({
      supervisor: process.pid,
      origin,
      children: described,
      ...(pause ? { pause } : {}),
    }),
    { mode: 0o600, flag: 'wx' },
  )
  await rename(file, join(root, 'running.json'))
}

async function privateState(root) {
  if (root === repository || root.startsWith(repository + '/')) {
    throw new Error('development_state_must_be_outside_repository')
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const stat = await lstat(root)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    (await realpath(root)) !== root
  ) {
    throw new Error('private_development_directory_required')
  }
  return claimSupervisorLock(root)
}

// After the terminal closes, writes to it fail; shutdown must still stop what this run started.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => {})
}

/**
 * One run of the app. `carried` is what a paused run before it left, and a pause that ends this
 * one is recorded on `turn` (`superviseWithPauses`).
 */
async function main(carried, turn) {
  const asked = launcherArguments(process.argv.slice(2))
  if (asked.help) {
    process.stdout.write(
      'pnpm dev — retained local app on http://127.0.0.1:4330; Ctrl-C or closing the terminal stops app processes and keeps data/PostgreSQL. --tailscale also serves it over HTTPS on your tailnet. --server uses a server saved by pnpm dev:connect. --designate (pnpm dev:designate) lets a live app write to the external InvenTree its settings name. See docs/development.md.\n',
    )
    return
  }
  const major = Number(process.versions.node.split('.')[0])
  if (major !== 24) {
    throw new Error('pinned_node_24_required')
  }
  const saved = await useSavedServer(await developmentEnvironment(repository), {
    server: asked.server,
    hold: true,
  })
  try {
    saved.lines.forEach((text) => process.stdout.write(`${text}\n`))
    await runApp(saved.settings, asked, carried, turn)
  } finally {
    await saved.release()
  }
}

async function runApp(settings, asked, carried, turn) {
  registerEnvironmentSecrets(settings)
  // The same state directory rule as the database identity; it holds the default VM pairing.
  const { stateDirectory: developmentStateDirectory } = await import(
    pathToFileURL(join(intake, 'src/dev/pg-identity.ts')).href
  )
  // Every switch is resolved and refused here, before any service or state is touched.
  const developmentState = developmentStateDirectory(settings)
  const resolved = resolveDevelopmentSettings(settings, {
    stateDirectory: developmentState,
    repository,
  })
  const targetValues = targetEnvironment(settings, resolved.targetSettings)
  // Pure config only; application processes keep their existing pinned tsx entrypoints.
  const { developmentTarget, developmentCredential, developmentStateRoot } = await import(
    pathToFileURL(join(intake, 'src/dev/target.ts')).href
  )
  const target = withTargetSettingNames(() => developmentTarget(targetValues), settings)
  const targetKey = withTargetSettingNames(
    () => developmentCredential(targetValues, target),
    settings,
  )
  const designation = designationRequest(asked, target)
  const writerFiles = await import(pathToFileURL(join(intake, 'src/dev/writer-files.ts')).href)
  const live = await openLiveApp({
    target,
    designation,
    repository,
    env: baseEnv,
    writerFiles,
    writerTokenFile: resolved.live?.writerTokenFile,
  })
  // A designation starts no process of the app, so it needs no VM.
  const managedVm = designation ? null : resolved.vm
  // Printed before setup, so an overridden setting is visible even if startup later fails.
  process.stdout.write(startupSummary(target.kind, resolved, { commit: live?.commit }))
  // The same PATH and HOME the service child gets. A shell DOCKER_HOST that the child never
  // receives must not make this check pass while startup then fails.
  const docker = await dockerPath(baseEnv)
  requireDockerDaemon(docker, baseEnv)
  if (managedVm) {
    // A missing pairing is refused before any service starts or the VM boots.
    await checkPairing(resolved.vm.pair)
  } else if (!designation && resolved.agentsInVm && !resolved.mockAgents) {
    await warnIfRunnerStale(settings, developmentState)
  }
  // An empty value counts as unset.
  const port = Number(settings.INTAKE_DEV_PORT || 4330)
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4310 || port === 4350) {
    throw new Error('invalid_development_port')
  }
  let addressInUse = false
  try {
    await freePort(port)
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
    addressInUse = true
  }
  const tailscale = designation ? undefined : tailscaleOption(settings)
  // Fail before any setup when the tailnet cannot be served.
  const tailnet = tailscale && (await readTailnetIdentity('tailscale', tailscale.port, baseEnv))
  const { serverIdentity, stateDirectory } = await import(
    pathToFileURL(join(intake, 'src/dev/pg-identity.ts')).href
  )
  const { readLocalInventree } = await import(
    pathToFileURL(join(intake, 'src/dev/local-inventree.ts')).href
  )
  // The database server comes first: the state root is scoped to its identity.
  const preparing = new AbortController()
  const startup = new AbortController()
  let closeWatch = () => {}
  let children = []
  let closing = false
  let intentional = false
  let restart = Promise.resolve()
  let resolveStop = () => {}
  const stopped = new Promise((done) => {
    resolveStop = done
  })
  let release = async () => {}
  let reportStop = false
  // The settings are read again after a pause, and may name another VM.
  const sameVm = carried?.vmName === managedVm?.name
  let vmBooted = sameVm && Boolean(carried?.vmBooted)
  // Set while a command may pause the app.
  let pauses
  let stoppedCleanly = false
  const shutdown = () => {
    if (closing) return
    closing = true
    preparing.abort()
    startup.abort()
    // The VM side stops once the app has exited (`stopOwned`).
    for (const item of children.filter((child) => !isVmChild(child))) {
      item.terminate()
    }
    resolveStop()
  }

  async function stopOwnVm() {
    if (managedVm && !(await finishVm(managedVm, vmBooted, { env: vmEnv }))) {
      process.exitCode = 1
    }
  }

  /** Children the app cannot run without: when one exits outside shutdown, the app stops. */
  function stopAppWhenExited(items) {
    for (const item of items) {
      void item.exited.then(() => {
        if (!closing) {
          process.stderr.write(`${item.name} stopped; stopping the app.\n`)
          process.exitCode = 1
          shutdown()
        }
      })
    }
  }

  // Opened only now, so a run that refuses its settings leaves no saved run behind.
  const savedLogs = await openSavedLogs({
    stateDirectory: developmentState,
    repository,
    warn: (line) => process.stderr.write(`${line}\n`),
  })

  /** `launch`, saving the child's redacted lines under its service name. */
  function launchSaved(name, command, args, options, ready) {
    return launch(name, command, args, { ...options, log: savedLogs.sink(name) }, ready)
  }

  // SIGHUP is what a closed terminal delivers. The parent watch covers a launcher that exits first.
  const session = bindSessionEnd(shutdown)
  if (carried?.take()) {
    shutdown()
  }
  try {
    if (carried && !sameVm) {
      await carried.finishVm()
    }
    const started = await startSupervision(targetValues, target, {
      baseEnv,
      stateDirectory,
      startServices: (childEnv) =>
        run(
          process.execPath,
          [join(intake, 'scripts/dev-services.cjs'), 'start'],
          childEnv,
          repository,
          preparing.signal,
          { explainedStatus: DOCKER_NOT_RUNNING_STATUS },
        ),
      startLocalInventree: (childEnv) =>
        run(
          process.execPath,
          [join(repository, 'tooling/inventree-dev/cli.cjs'), 'up'],
          childEnv,
          repository,
          preparing.signal,
          { explainedStatus: DOCKER_NOT_RUNNING_STATUS },
        ),
      serverIdentity: (values) => serverIdentity(values),
      readLocalInventree: (values) => readLocalInventree(values),
      stateRoot: developmentStateRoot,
      privateState,
    })
    release = started.release
    reportStop = true
    if (closing) return
    // Orphans can hold the public port; reclaim stops them before this second check.
    if (addressInUse && !designation) {
      await freePort(port)
    }
    const { serviceEnv, prepared } = started
    // The local InvenTree's read token, read during supervision setup.
    if (prepared.key) {
      registerSecret(prepared.key, 'inventory token')
    }
    const root = prepared.root
    if (live) {
      await live.claim(root)
      await live.watch((error) => {
        process.stderr.write(
          error
            ? 'Source watcher failed; stopping safely.\n'
            : 'Source code changed. A live app runs only code that is on main, so it is stopping.\n',
        )
        process.exitCode = 1
        shutdown()
      })
    }
    const publicOrigin = `http://127.0.0.1:${port}`
    if (managedVm) {
      startup.signal.throwIfAborted()
      const vmSide = await startManagedVm(managedVm, {
        signal: startup.signal,
        env: vmEnv,
        repository,
        launch: launchSaved,
        execPath: process.execPath,
        onBoot: () => {
          vmBooted = true
          process.stdout.write(`Starting VM ${managedVm.name}.\n`)
        },
        onRefreshed: () => {
          process.stdout.write(
            `Runner image and guest services in VM ${managedVm.name} are current.\n`,
          )
        },
      })
      const vmChildren = vmSide.children
      children.push(...vmChildren)
      await vmSide.confirmed
      stopAppWhenExited(vmChildren)
      // Recorded now, so a run killed during the long setup below still has them reclaimed.
      await publishRunning(root, publicOrigin, children)
    }
    // The local read key exists only once `dev:inventree up` has run.
    const readKey = target.kind === 'local-inventree' ? prepared.key : targetKey
    const env = { ...serviceEnv, INTAKE_APP_STATE: root }
    const setupEnv = {
      ...env,
      INTAKE_PROCESSING_PROFILE: resolved.profile,
      INTAKE_SYNTHETIC_ROUTE: resolved.syntheticRoute,
      INTAKE_TARGET_PROFILE: target.kind,
      ...(target.kind === 'read-only'
        ? { INTAKE_READ_ORIGIN: target.origin, INTAKE_CREDENTIAL_REF: target.credentialRef }
        : {}),
      ...(target.live ? { INTAKE_LIVE_APP: '1' } : {}),
      ...setupWriterEnvironment({
        target,
        resolved,
        publicOrigin,
        readKey,
        designation,
      }),
      ...(settings.INTAKE_DEV_ADMIN_URL
        ? { INTAKE_DEV_ADMIN_URL: settings.INTAKE_DEV_ADMIN_URL }
        : {}),
    }
    await live?.requireSameSource()
    await run(
      process.execPath,
      applicationArgs('src/dev/setup.ts'),
      setupEnv,
      intake,
      startup.signal,
    )
    if (designation) {
      process.stdout.write('Designated for writing. Start the live app with `pnpm dev`.\n')
      return
    }
    const state = JSON.parse(await readFile(join(root, 'app.json'), 'utf8'))
    registerConfigSecrets(state)
    const sourceRoots = [
      join(intake, 'src'),
      join(repository, 'contracts/src'),
      join(repository, 'media-decoder/src'),
      join(intake, 'migrations'),
    ]
    const initialSources = await Promise.all(sourceRoots.map(snapshot))
    const decoderRoots = [join(repository, 'media-decoder/src'), join(repository, 'contracts/src')]
    let decoderDigest = (await Promise.all(decoderRoots.map(snapshot))).join(':')
    let image = settings.INTAKE_MEDIA_DECODER_IMAGE
    if (!image) {
      const file = join(root, `decoder-${randomUUID()}.txt`)
      await run(
        process.execPath,
        [join(intake, 'scripts/build-media-image.cjs'), '--output-file', file],
        env,
        repository,
        startup.signal,
      )
      image = (await readFile(file, 'utf8')).trim()
    }
    if (!/^sha256:[a-f0-9]{64}$/.test(image)) {
      throw new Error('immutable_decoder_required')
    }
    const apiPort = await freePort()
    // Replacement read tokens live beside this state; the API creates and checks the directory.
    const secretsDir = resolved.secretsDir ?? join(root, 'secrets')
    if (resolved.access.localClient) {
      const { provideLocalSignIn } = intakeRequire('#/dev/local-sign-in.ts')
      resolved.access.clientId = await provideLocalSignIn(settings, secretsDir)
    }
    const scope = {
      INTAKE_ACTOR_ID: state.identity.actor,
      INTAKE_TARGET_ID: state.identity.target,
      INTAKE_TARGET_CONTEXT_ID: state.identity.context,
      INTAKE_PROCESSING_CHANNEL_SECRET: state.channelSecret,
      INTAKE_BLOB_ROOT: state.blobRoot,
    }
    const profile = resolved.profile
    const { readAgentWriterUrl } = await import(
      pathToFileURL(join(intake, 'src/dev/agent-writer.ts')).href
    )
    const writerUrl = await readAgentWriterUrl(root, state.databaseName)
    if (!writerUrl) {
      throw new Error('agent_writer_required')
    }
    let starting = false
    async function start() {
      if (closing) {
        return
      }
      starting = true
      intentional = false
      const group = startupGroup(startup.signal)

      function child(name, entry, extra, ready) {
        if (closing) {
          throw new Error('development_stopping')
        }
        const owned = launchSaved(
          name,
          process.execPath,
          entry.endsWith('.cjs') ? [entry] : applicationArgs(entry),
          { cwd: intake, env: supervisedEnv(env, scope, extra) },
          ready,
        )
        children.push(owned)
        void owned.exited.then(() => {
          if (!intentional && !closing && !starting) {
            process.stderr.write(`${name} stopped; stopping the app.\n`)
            process.exitCode = 1
            shutdown()
          }
        })
        return group.watch(owned)
      }

      if (state.version === 1) {
        await child('inventory', 'src/dev/fake-main.ts', {}, (text) =>
          text.includes('DEV_FAKE_READY'),
        ).ready()
      }
      const targetEnv = apiTargetEnv(target, state, readKey, { readOnly: resolved.readOnly })
      await child(
        'api',
        'src/main.ts',
        apiChildEnvironment({
          resolved,
          publicOrigin,
          apiPort,
          state,
          targetEnv,
          targetKind: target.kind,
          secretsDir,
          tailnet,
        }),
        (text) => text.includes('"web_ready"'),
      ).ready()
      if (startsApplyRunner(state, resolved.readOnly)) {
        await live?.requireSameSource()
        await child(
          'apply',
          'src/review/runner/runner-main.ts',
          { INTAKE_RUNNER_CONFIG: applyRunnerConfigPath(state) },
          (text) => text.includes('manual runner ready'),
        ).ready()
      }
      await child('media', 'src/dev/media-main.ts', { INTAKE_MEDIA_DECODER_IMAGE: image }, (text) =>
        text.includes('DEV_MEDIA_READY'),
      ).ready()
      const agentEnv = agentChildEnvironment({
        resolved,
        settings,
        profile,
        root,
        state,
        writerUrl,
        publicOrigin,
        tailnet,
        targetEnv,
        decoderImage: image,
      })
      await child('agents', SESSION_WORKER.entry, agentEnv, (text) =>
        text.includes(SESSION_WORKER.ready),
      ).ready(AGENTS_READY_MS)
      group.confirm()
      starting = false
      await publishRunning(root, publicOrigin, children, pauses?.path)
    }
    await start()
    startup.signal.throwIfAborted()
    const ui = launchSaved(
      'ui',
      process.execPath,
      [join(repository, 'tooling/dev/ui.cjs')],
      {
        cwd: repository,
        env: {
          ...env,
          INTAKE_DEV_PUBLIC_PORT: String(port),
          INTAKE_DEV_API_PORT: String(apiPort),
        },
      },
      (text) => text.includes('DEV_UI_READY'),
    )
    children.push(ui)
    await ui.ready(30000, startup.signal)
    void ui.exited.then(() => {
      if (!closing) {
        process.exitCode = 1
        shutdown()
      }
    })
    if (tailnet) {
      const gatewayPort = await freePort()
      const gateway = launchSaved(
        'tailnet',
        process.execPath,
        [join(repository, 'tooling/dev/tailnet.cjs')],
        {
          cwd: repository,
          env: {
            ...baseEnv,
            INTAKE_DEV_PUBLIC_PORT: String(port),
            INTAKE_DEV_TAILNET_GATEWAY_PORT: String(gatewayPort),
            INTAKE_DEV_TAILNET_ORIGIN: tailnet.origin,
            INTAKE_DEV_TAILNET_LOGIN: tailnet.login,
          },
        },
        (text) => text.includes('DEV_TAILNET_READY'),
      )
      children.push(gateway)
      await gateway.ready(10000, startup.signal)
      // Foreground serve: tailscaled drops the config when this process exits.
      const serve = launchSaved(
        'tailscale-serve',
        'tailscale',
        ['serve', `--https=${tailscale.port}`, `http://127.0.0.1:${gatewayPort}`],
        // The CLI may be a wrapper script; the binary must get the signal to remove its config.
        { cwd: repository, env: baseEnv, group: true },
        (text) => {
          if (text.includes('Serve is not enabled')) {
            throw new Error('tailscale_serve_not_enabled')
          }
          return text.includes(`proxy http://127.0.0.1:${gatewayPort}`)
        },
      )
      children.push(serve)
      await serve.ready(30000, startup.signal)
      stopAppWhenExited([gateway, serve])
    }
    // A live app is never paused: what pauses one is about to delete its data.
    if (!live) {
      pauses = await listenForPause({
        stateDirectory: developmentState,
        onPause: (lease) => {
          if (closing) {
            lease.close()
            return
          }
          process.stdout.write('Pausing for a command that changes the development data.\n')
          turn.paused = { lease, session: pausedSession() }
          shutdown()
        },
      }).catch(() => {
        process.stderr.write('Commands that wipe development data need pnpm dev stopped first.\n')
        return undefined
      })
    }
    await publishRunning(root, publicOrigin, children, pauses?.path)
    // A live app's own watcher has been running since before setup, and never restarts anything.
    // TODO(#1542): it ends with a force-killed launcher, whose children keep running.
    closeWatch = live
      ? live.closeWatch
      : await watchCode(
          sourceRoots,
          (error) => {
            if (error) {
              process.stderr.write('Source watcher failed; stopping safely.\n')
              process.exitCode = 1
              shutdown()
              return
            }
            restart = restart
              .then(async () => {
                if (closing) {
                  return
                }
                process.stdout.write(
                  'Source code changed; draining and restarting application services.\n',
                )
                intentional = true
                await stop(children.filter((item) => !KEPT_THROUGH_RELOAD.has(item.name)))
                children = children.filter((item) => KEPT_THROUGH_RELOAD.has(item.name))
                if (!closing) {
                  try {
                    await run(
                      process.execPath,
                      applicationArgs('src/dev/setup.ts'),
                      setupEnv,
                      intake,
                      startup.signal,
                    )
                    const nextDigest = (await Promise.all(decoderRoots.map(snapshot))).join(':')
                    if (nextDigest !== decoderDigest && !settings.INTAKE_MEDIA_DECODER_IMAGE) {
                      const file = join(root, `decoder-${randomUUID()}.txt`)
                      await run(
                        process.execPath,
                        [join(intake, 'scripts/build-media-image.cjs'), '--output-file', file],
                        env,
                        repository,
                        startup.signal,
                      )
                      image = (await readFile(file, 'utf8')).trim()
                    }
                    decoderDigest = nextDigest
                    await start()
                  } catch {
                    intentional = true
                    await stop(children.filter((item) => !KEPT_THROUGH_RELOAD.has(item.name)))
                    children = children.filter((item) => KEPT_THROUGH_RELOAD.has(item.name))
                    starting = false
                    process.stderr.write(
                      'Application reload failed; fix source code to retry. Retained data is unchanged.\n',
                    )
                  }
                }
              })
              .catch(() => {
                process.exitCode = 1
                shutdown()
              })
            return restart
          },
          200,
          initialSources,
        )
    process.stdout.write(
      `Development app ready: ${publicOrigin}\n${tailnet ? `Tailnet: ${tailnet.origin} (${tailnet.login} only)\n` : ''}Data retained in the configured private development namespace.\n`,
    )
    await stopped
  } finally {
    session.close()
    pauses?.close()
    // A second Ctrl-C would otherwise skip the stop of a VM this run booted, or a live app's cleanup.
    const releaseVmGuard = guardVmStop(managedVm, vmBooted, { liveApp: Boolean(live) })
    closing = true
    closeWatch()
    live?.closeWatch()
    try {
      await restart
      intentional = true
      await finishOwnedRun(children, stopOwned)
      stoppedCleanly = true
    } finally {
      try {
        // A paused run keeps its VM for the next one.
        if (turn.paused && stoppedCleanly) {
          Object.assign(turn.paused, { vmName: managedVm?.name, vmBooted, finishVm: stopOwnVm })
        } else {
          await stopOwnVm()
        }
      } finally {
        try {
          try {
            await live?.removeRunnerConfig()
          } finally {
            await release()
          }
        } finally {
          releaseVmGuard()
        }
        await savedLogs.finish()
        if (reportStop && !designation && !turn.paused) {
          process.stdout.write('Development app stopped; retained data and PostgreSQL preserved.\n')
        }
      }
    }
  }
}
/**
 * With the VM unmanaged, a runner image older than the checkout is only reported: `pnpm dev`
 * doesn't touch a VM it doesn't manage.
 */
async function warnIfRunnerStale(settings, stateDirectory) {
  const plan = resolveVmSetup(settings, { stateDirectory })
  try {
    const warning = await staleImageWarning({ plan, repository, env: vmEnv })
    if (warning) {
      process.stderr.write(warning)
    }
  } catch {
    process.stderr.write(
      'Could not check the runner image; run pnpm vm:setup if it is out of date.\n',
    )
  }
}

superviseWithPauses(main).catch((error) => {
  if (error instanceof DevelopmentSettingsError) {
    process.stderr.write(`${settingsRefusalLines(error).join('\n')}\n`)
    process.exitCode = 1
    return
  }
  if (error instanceof DockerNotRunningError) {
    if (!error.explained) {
      process.stderr.write(`${DOCKER_NOT_RUNNING_MESSAGE}\n`)
    }
    process.exitCode = 1
    return
  }
  // A VM setup failure names the step, service or paths it concerns.
  const line = error instanceof VmSetupError ? failureLine(error) : failureCode(error)
  process.stderr.write(`${refusalLines(error, line).join('\n')}\n`)
  process.exitCode = 1
})
