import '#/time/install.ts'
import { clock } from '#/time/clock.ts'
import {
  CLEANUP_CHANNEL,
  cleanCredentials,
  scheduleCleanup,
} from '../credentials/credential-cleanup.service.ts'
import {
  RAW_OUTPUT_RETENTION,
  RAW_OUTPUT_STORE_DEADLINE_MS,
  RawOutputConnection,
  rawOutputConnectionAvailable,
  rawOutputRetentionAllowed,
  startRawOutputSweep,
  startRawOutputWriter,
  type RawOutputWriter,
} from '#/agents/raw-output/storage.service.ts'
import { rawOutputEvents } from '#/agents/raw-output/events.ts'
import { dispatchVersion, nextObserver } from '#/agents/credentials/credential-holds.repository.ts'
import { observeDefault } from '#/agents/credentials/credential-default.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import {
  DEFAULT_POOL_CONNECTIONS,
  database,
  prewarm,
  relax,
  restoreIdleExpiry,
} from '#/db/database.ts'
import { compatibleSchema } from '#/operations/compatibility.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { hostAgentProfile, vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { privateDirectory } from '#/agents/environment.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import {
  applyPendingIdentityWork,
  identityWorkRuns,
} from '#/processing/match/identity-work.service.ts'
import {
  claimLotGroups,
  lotClaimRuns,
  WORKER_CLAIM_PACING,
} from '#/processing/lot-claim.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import {
  recheckSettledCapacity,
  requireFreeCapacity,
  SETTLED_REAP_RECHECK_MS,
  type HeldCapacityChecks,
} from '#/agents/held-capacity.service.ts'
import { evidenceImageMode } from '#/agents/tools/image-delivery.service.ts'
import { evidenceDelivery } from '#/agents/shared-vm/evidence/stage-evidence.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { configuredImageOperations } from '#/agents/tools/image-tools.service.ts'
import { drivingTurns } from './driving-turns.ts'
import {
  interruptRunningSessions,
  syntheticSessionDriver,
  type SessionRunnerDeps,
} from './session-runner.service.ts'
import { wakePendingSessions } from './session-execution.service.ts'
import { sessionStarts, workerStartSteps } from './session-starts.service.ts'
import { sessionSlotsToSpare } from './slots.service.ts'
import { deliverMissingInstructions } from '#/agents/instructions.service.ts'
import { localDatabaseUrl } from './database-urls.ts'
import { readSessionWorkerConfig } from './worker-config.ts'
import { runWorkerPasses, type PassStep } from './worker-passes.ts'
import { runStartedWorker, sessionStopCode } from './worker-stop.ts'
import { serveProviderStatusRequests } from '#/agents/providers/provider-status-channel.ts'
import {
  COMMAND_REQUEST_CHANNEL,
  credentialCommandServer,
  type WorkerCommandAnswer,
} from '#/agents/credentials/credential-command-channel.ts'
import type { CredentialCommand } from '#/agents/shared-vm/credentials/credential-command.ts'
import type { BridgeProviderStatuses } from '#/agents/shared-vm/coordinator.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import { storeCheckList } from '#/agents/credentials/check-list.service.ts'
import { profileCatalogReaders } from '#/agents/model-catalog/readers.ts'
import {
  modelCatalogWorker,
  type ModelCatalogWorker,
} from '#/agents/model-catalog/worker.service.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { failureRun } from '#/events/failure-run.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import { log } from '#/events/log.ts'

/** The channel a refresh request notifies; the worker also checks for requests every pass. */
const MODEL_CATALOG_CHANNEL = 'bench_model_catalog'

/**
 * How long a stopping worker waits for its turns to settle, so a confirmed reap releases its slot.
 * Inside the development launcher's 45 s stop grace.
 */
const SHUTDOWN_TURN_SETTLE_MS = 30_000
/** Time an unconfirmed turn gets to record its pending reap once proof waits end. */
const UNCONFIRMED_SETTLE_MS = 2_000

/** A worker without the VM bridge has no provider status to read. */
async function statusNotConfigured(): Promise<BridgeProviderStatuses> {
  return {
    claude: { state: 'unknown', reason: 'not_configured' },
    codex: { state: 'unknown', reason: 'not_configured' },
  }
}

/** A worker with no VM bridge has no guest to send a credential command to. */
async function commandNotConfigured(command: CredentialCommand): Promise<WorkerCommandAnswer> {
  return { provider: command.provider, outcome: 'not_configured' }
}

/** Explicit supervised process for the session profiles. The web process never launches it. */
async function main(started: () => void) {
  rawOutputEvents.enable()
  const { config, channelSecret, vmBridge, host, agentDatabaseUrl } = readSessionWorkerConfig(
    process.env,
  )
  // With retention on, every pool the worker uses is opened in full at startup and kept, so raw
  // output's one connection, opened last, can't take a connection any of them needs later.
  const keepOpen = RAW_OUTPUT_RETENTION
  const db = database(agentDatabaseUrl, DEFAULT_POOL_CONNECTIONS, undefined, { keepOpen })
  // Without the `agent_writer` connection the lot-forming tools refuse and nothing else changes.
  const writer = process.env.INTAKE_AGENT_WRITER_DATABASE_URL
    ? database(
        localDatabaseUrl(process.env.INTAKE_AGENT_WRITER_DATABASE_URL),
        DEFAULT_POOL_CONNECTIONS,
        undefined,
        { keepOpen },
      )
    : undefined
  let rawOutputConnection: RawOutputConnection | undefined
  let owner: PoolClient | undefined
  const evidenceImage = evidenceImageMode(process.env.INTAKE_VM_EVIDENCE_IMAGE)
  // The guest treats an unset mode as file. A host session has no guest file, so it
  // keeps inline delivery and the byte budget.
  const evidenceDeliveryMode = vmBridge
    ? evidenceDelivery(process.env.INTAKE_VM_EVIDENCE_DELIVERY)
    : 'inline'
  let tools: Awaited<ReturnType<typeof startSessionToolServer>> | undefined
  let bridge: Awaited<ReturnType<typeof startSessionBridge>> | undefined
  let statusRequests: ReturnType<typeof serveProviderStatusRequests> | undefined
  let credentialCommands: ReturnType<typeof credentialCommandServer> | undefined
  let cleanup: ReturnType<typeof scheduleCleanup> | undefined
  let catalog: ModelCatalogWorker | undefined
  const shutdown = new AbortController()
  const examineSkipped = new Map<string, string>()
  const examineRetrying = new Set<string>()
  const claimRuns = lotClaimRuns()
  const identityWork = identityWorkRuns()
  const turns = drivingTurns()
  let ownerLost = false
  let ownerError: unknown
  // Declared here so shutdown can wait for it: a `let` inside `try` is not visible to `finally`.
  let settledRecheck: Promise<void> | undefined
  let rawOutputSweep: { close: () => Promise<void> } | undefined
  let rawOutputWriter: RawOutputWriter | undefined
  try {
    if (!(await compatibleSchema(db.pool))) {
      throw new Error('database_version_quarantined')
    }
    await privateDirectory(host.stateRoot)
    const lock = await lockAgentSupervisor(db.pool, config)
    // Owned first, so a failure below still releases the lock's connection.
    owner = lock.owner
    owner.on('error', (error) => {
      ownerLost = true
      ownerError = error
      shutdown.abort()
    })
    // Pairing files and the listener are checked before recovery changes any retained session.
    if (vmBridge) {
      // Reserve a distinct range for every worker lifetime, including after restarts.
      let order = (await nextObserver(db.pool)) << 32n
      bridge = await startSessionBridge(vmBridge.pair, vmBridge.port, {
        evidenceImage,
        protectedHosts: vmBridge.protectedHosts,
        commandAvailable: () => cleanup?.request(),
        beginObservation(provider, authentication) {
          const requested = ++order
          return (fact) => observeDefault(db.pool, { provider, authentication }, fact, requested)
        },
        selectVersion: (kind) => dispatchVersion(db.pool, kind),
      })
    }
    // Held slots are checked through the bridge, so it starts first; nothing has run yet.
    const capacityChecks: HeldCapacityChecks = {
      confirmVmReaped: bridge?.confirmReaped,
      // Losing the lock ends the checks; the releases run on its connection and fail with it.
      signal: shutdown.signal,
    }
    await requireFreeCapacity(owner, config, capacityChecks)
    catalog = modelCatalogWorker({
      versioned: vmAgentProfile(config.profileId),
      pool: db.pool,
      scope: config,
      reader: profileCatalogReaders({
        profileId: config.profileId,
        host,
        secret: channelSecret,
        guest: bridge,
      }),
      providers: async () => {
        const settings = await readAgentSettings(db.pool, config)
        return (['claude', 'codex'] as const).map((provider) => ({
          provider,
          authentication: settings.providers[provider].authentication,
          enabled: settings.providers[provider].enabled,
        }))
      },
    })

    const catalogRuns = failureRun({
      failed: 'model_catalog_pass_retrying',
      recovered: 'model_catalog_pass_recovered',
    })

    const catalogPass = () => {
      void catalog?.pass().then(
        () => catalogRuns.succeeded(),
        (error: unknown) => catalogRuns.failed({ error }),
      )
    }

    // From the worker's own pool: its role's connection limit leaves no room for another, so the
    // catalogue's refresh notifications share the status listener's connection.
    // Credential commands arrive on that same connection, sealed; replies are short pool queries.
    const commandBridge = bridge
    credentialCommands = credentialCommandServer(
      db.pool,
      config,
      commandBridge
        ? async (command, budgetMs, workDeadline) =>
            storeCheckList(
              db.pool,
              await commandBridge.credentialCommand(command, budgetMs, undefined, workDeadline),
            )
        : commandNotConfigured,
    )
    // This process now owns the actor, so no other worker can be running these turns.
    await interruptRunningSessions(db.pool, config, lock.fence)
    const store = process.env.INTAKE_BLOB_ROOT
      ? await BlobStore.initialize(
          process.env.INTAKE_BLOB_ROOT,
          await readMediaStoreIdentity(db.pool),
        )
      : undefined
    tools = await startSessionToolServer({
      evidenceDelivery: evidenceDeliveryMode,
      pool: db.pool,
      writerPool: writer?.pool,
      cropCacheDir: join(host.stateRoot, 'region-crops'),
      config,
      store,
      imageOperations: configuredImageOperations(process.env),
    })
    // TODO(#537): no process test shows retention off runs no raw output work.
    // With retention off no raw output work runs, so it opens no connection. On, every other
    // connection is opened in full and held first, and raw output opens its one connection only
    // if the role, database and server still have room for it. Both happen before any session starts,
    // while nothing else uses the pools, so what the check counts is what the worker holds.
    // Each pool with its budget and the idle timeout it goes back to if raw output stays off.
    const budgetedPools: BudgetedPool[] = RAW_OUTPUT_RETENTION
      ? [
          [db.pool, DEFAULT_POOL_CONNECTIONS, ORDINARY_IDLE_MS],
          ...(writer ? [[writer.pool, DEFAULT_POOL_CONNECTIONS, ORDINARY_IDLE_MS] as const] : []),
        ]
      : []
    const poolsHeld = RAW_OUTPUT_RETENTION && (await prewarmPools(budgetedPools))
    if (poolsHeld) {
      rawOutputConnection = await openRawOutputConnection(
        agentDatabaseUrl,
        db.pool,
        shutdown.signal,
        () => poolsFull(budgetedPools),
      )
    }
    // Records are stored only while the store's connection can't log a bound value. The sweep
    // binds no text, so it runs whenever the connection is open.
    const storesRawOutput =
      rawOutputConnection !== undefined &&
      (await rawOutputRetentionAllowed(rawOutputConnection, shutdown.signal))
    // The last check of the budget, after the last startup probe: a pool that lost a client
    // meanwhile could need the slot raw output holds, so raw output gives it back.
    if (rawOutputConnection?.available && !poolsFull(budgetedPools)) {
      rawOutputEvents.emit('raw_output_connection_unavailable')
      await rawOutputConnection.close()
    }
    // Raw output stayed off, or lost its connection during the check: the pools go back to
    // ordinary use, holding only what they need, as they would with retention off.
    if (RAW_OUTPUT_RETENTION && !rawOutputConnection?.available) {
      await relaxPools(budgetedPools)
    }
    if (storesRawOutput && rawOutputConnection?.available) {
      rawOutputWriter = startRawOutputWriter(rawOutputConnection, shutdown.signal)
    }
    // Losing the connection ends raw output for the process; nothing reopens it. The pools kept
    // open for its budget get their idle timeout back, so a client closes once it sits idle,
    // but none is closed now: turns may be using the pools, and a drain could make one dial.
    rawOutputConnection?.onLost(() => {
      void rawOutputWriter?.close()
      void rawOutputSweep?.close()
      for (const [pool, , idleMs] of budgetedPools) {
        restoreIdleExpiry(pool, idleMs)
      }
    })
    // Started only once raw output's connection is settled: its LISTEN connection then comes from
    // the pool's open connections, never a dial still in flight while the budget is counted.
    if (bridge) {
      const send = bridge.credentialCommand
      cleanup = scheduleCleanup(
        () =>
          cleanCredentials(
            db.pool,
            (command, budget) => send(command, budget, shutdown.signal),
            shutdown.signal,
          ),
        () => log.warn({ event: 'credential_cleanup_failed' }),
      )
    }
    const statusBridge = bridge
    statusRequests = serveProviderStatusRequests(
      db.pool,
      config,
      statusBridge
        ? (budgetMs, alone, workDeadline) =>
            statusBridge.providerStatus(budgetMs, alone, workDeadline)
        : async () => {
            const status = await statusNotConfigured()
            if (hostAgentProfile(config.profileId)) {
              status.hostKeys = {
                claude: Boolean(host.env.ANTHROPIC_API_KEY?.trim()),
                codex: Boolean(host.env.OPENAI_API_KEY?.trim()),
              }
            }
            return status
          },
      {
        [MODEL_CATALOG_CHANNEL]: catalogPass,
        [CLEANUP_CHANNEL]: () => cleanup?.request(),
        [COMMAND_REQUEST_CHANNEL]: credentialCommands.receive,
      },
    )
    const deps: SessionRunnerDeps = {
      pool: db.pool,
      config,
      host,
      toolUrl: tools.url,
      fence: lock.fence,
      onCliVersion: (selection, version) => {
        void catalog
          ?.cliVersionReported(selection.provider, selection.authentication, version)
          .catch(() => undefined)
      },
      drivers: {
        'synthetic-session/1': syntheticSessionDriver,
        'shared-vm-agent/4': bridge?.driver,
      },
      // Every session of a worker with a bridge runs in the VM, so the VM's size bounds them all.
      turnCapacity: bridge?.turnCapacity,
      rawOutputWriter,
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.on(signal, () => shutdown.abort())
    }
    writeMarker(
      'stdout',
      'Bench Intake session supervisor ready. No session starts until a queued command is claimed.',
    )
    started()
    let recheckNotBefore = 0
    if (rawOutputConnection?.available) {
      rawOutputSweep = startRawOutputSweep(rawOutputConnection, shutdown.signal)
    }

    const recheckRuns = failureRun({
      failed: 'agent_reap_recheck_retrying',
      recovered: 'agent_reap_recheck_recovered',
    })

    const startSettledRecheck = () => {
      if (settledRecheck || shutdown.signal.aborted || clock.now() < recheckNotBefore || !owner) {
        return
      }
      const supervisor = owner
      // The live set, not a copy: a turn that starts while this check runs is still skipped.
      settledRecheck = recheckSettledCapacity(
        supervisor,
        config,
        capacityChecks,
        turns.drivingAttemptIds(),
      )
        .then(
          () => recheckRuns.succeeded(),
          (error: unknown) => {
            if (!shutdown.signal.aborted) {
              recheckRuns.failed({ error })
            }
          },
        )
        .finally(() => {
          settledRecheck = undefined
          recheckNotBefore = clock.now() + SETTLED_REAP_RECHECK_MS
        })
    }

    const relayRuns = failureRun({
      failed: 'instruction_relay_retrying',
      recovered: 'instruction_relay_recovered',
    })
    const starts = sessionStarts(workerStartSteps(deps, shutdown.signal), turns, shutdown.signal)
    const claimPacing = {
      ...WORKER_CLAIM_PACING,
      // A session set aside isn't waiting for a slot, so it holds no lot back.
      slotsToSpare: (client: PoolClient) => sessionSlotsToSpare(client, config, starts.aside()),
    }
    const writerSteps: PassStep[] = writer
      ? [
          {
            // Lead jobs and evidence notices first, so this pass wakes and starts them.
            name: 'examine_trigger',
            run: () =>
              triggerExamine(writer.pool, config, {
                skipped: examineSkipped,
                retrying: examineRetrying,
              }),
          },
          {
            // Research's amendments and match notes, recorded on the runner connection, are merged
            // here; a piece that fails stays pending for the next pass.
            name: 'identity_work',
            run: () => applyPendingIdentityWork(writer.pool, config, undefined, identityWork),
          },
          {
            // Unclaimed lots are grouped into sessions here, after Match has had its say.
            name: 'lot_claim',
            run: () => claimLotGroups(writer.pool, config, claimRuns, claimPacing),
          },
        ]
      : []
    const steps: PassStep[] = [
      ...writerSteps,
      {
        // A failed relay pass, whatever the failure, must not stop wake-ups or starts.
        name: 'instruction_relay',
        run: () =>
          deliverMissingInstructions(db.pool, config).then(
            () => relayRuns.succeeded(),
            (error: unknown) => relayRuns.failed({ error }),
          ),
      },
      { name: 'wake', run: () => wakePendingSessions(db.pool, config) },
      // Last, so what this pass queued starts in it.
      { name: 'start', run: () => starts.pass() },
    ]

    const startBesidePass = () => {
      // Starts any read that is due and returns; reads run beside the pass, one per provider.
      catalogPass()
      // A slot whose turn already ended is asked again. The check does not block this pass.
      startSettledRecheck()
    }

    await runWorkerPasses(steps, startBesidePass, shutdown.signal)
    if (ownerLost) {
      throw new Error('agent_supervisor_lock_lost', { cause: ownerError })
    }
  } finally {
    shutdown.abort()
    // Stopped turns settle before anything they need closes: a VM turn's reap proof needs the
    // bridge, and its settlement the pool. Past the bound, a slot stays held.
    await turns.settle(SHUTDOWN_TURN_SETTLE_MS)
    // Past the bound no proof counts: an unconfirmed turn settles keeping its slot for the next start.
    bridge?.endProofWaits()
    await turns.settle(UNCONFIRMED_SETTLE_MS)
    // The recheck uses the supervisor connection. Let it finish, or abort, before that connection closes.
    await settledRecheck
    // Stops at its next batch once shutdown aborted, before the pool closes.
    await rawOutputSweep?.close()
    // Turns have handed over their records; the ones still queued are dropped.
    await rawOutputWriter?.close()
    // First, so a stopping worker holds no connection it isn't using.
    await statusRequests?.close()
    await credentialCommands?.close()
    await cleanup?.close()
    // Before the bridge closes, so a guest read in flight ends by its abort, not a lost peer.
    await catalog?.close()
    bridge?.close()
    await tools?.close()
    owner?.release(true)
    await writer?.close()
    await rawOutputConnection?.close()
    // Anything still queued for stderr is dropped; a write in flight finishes on its own.
    rawOutputEvents.close()
    await db.close()
  }
}

/** A budgeted pool, its connection count, and the idle timeout of its ordinary use. */
type BudgetedPool = readonly [Pool, number, number]

/** The app pools' idle timeout (`database()`). */
const ORDINARY_IDLE_MS = 5000

/**
 * Returns every budgeted pool to ordinary use, closing its idle clients now. Only at startup,
 * before any turn uses the pools; one that fails is left as it is.
 */
async function relaxPools(pools: readonly BudgetedPool[]) {
  for (const [pool, , idleMs] of pools) {
    await relax(pool, idleMs).catch(() => undefined)
  }
}

/** Whether each pool still holds all of its budgeted connections, open or checked out. */
function poolsFull(pools: readonly BudgetedPool[]) {
  return pools.every(([pool, count]) => pool.totalCount >= count)
}

/** Opens every pool in full. A failure leaves raw output off for the process, never the worker. */
async function prewarmPools(pools: readonly BudgetedPool[]) {
  try {
    for (const [pool, count] of pools) {
      await prewarm(pool, count)
    }
    return true
  } catch (error) {
    rawOutputEvents.emit('raw_output_connection_unavailable', { error })
    return false
  }
}

/**
 * Raw output's one connection, if the role, database and server still have room for it. Any
 * failure leaves raw output off for the process, never the worker.
 */
async function openRawOutputConnection(
  connectionString: string,
  checkPool: Pool,
  signal: AbortSignal,
  /** Whether every budgeted pool still holds all its connections; checked before and after. */
  stillFull: () => boolean,
) {
  try {
    if (!stillFull()) {
      rawOutputEvents.emit('raw_output_connection_unavailable')
      return undefined
    }
    if (!(await rawOutputConnectionAvailable(checkPool, signal))) {
      return undefined
    }
    // Checked again right before the dial: a pool may have lost a client during the probe.
    if (!stillFull()) {
      rawOutputEvents.emit('raw_output_connection_unavailable')
      return undefined
    }
    const connection = await RawOutputConnection.open(
      connectionString,
      clock.now() + RAW_OUTPUT_STORE_DEADLINE_MS,
      signal,
    )
    // A pool that lost a connection while raw output dialed could need the slot it took.
    if (!stillFull()) {
      await connection.close()
      rawOutputEvents.emit('raw_output_connection_unavailable')
      return undefined
    }
    return connection
  } catch (error) {
    rawOutputEvents.emit('raw_output_connection_unavailable', { error })
    return undefined
  }
}

runEntrypoint('session-worker', () => runStartedWorker(main), undefined, {
  event: 'session_agent_stopped',
  code: sessionStopCode,
})
