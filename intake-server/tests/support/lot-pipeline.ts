import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { setAutoTags } from './batch-routes.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { systemClock } from '#/time/clock.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CaptureSnapshotDto, StageProfileId } from '@invimport/contracts'
import { takeFormedTemplate } from './formed-batch-template.ts'
import { processingFixture, type FormedBatchSource } from './processing.ts'
import { seedPhoto } from './sessions.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { singleProvider } from './agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import {
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import sharp from 'sharp'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { transaction } from '#/db/database.ts'
import { hostAgentProfile } from '#/processing/sessions/session-policy.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

export type Batch = Awaited<ReturnType<typeof formedBatch>>

/**
 * Requests a search for each lot Capture has rebound and settles every committed Match search
 * as the API's sweep would, on the API's role, with the
 * InvenTree reader given (none: every remote read is unavailable).
 */
export async function settleMatch(fixture: Fixture, reader?: MatchReader) {
  const outcomes: string[] = []
  const looked = driftMemory(systemClock)
  for (;;) {
    const scan = await requestDriftedSearches(fixture.api.pool, fixture.config, looked)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, reader),
    )
    if (!settled.length && !scan.pageFilled) {
      // Lots Match queued wait unclaimed; the session worker's claim groups them.
      await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
      return outcomes
    }
    outcomes.push(...settled)
  }
}

/** Applies one batch of waiting Identify results, as the session worker does, on its role. */
export function applyIdentifyResults(fixture: Fixture) {
  return applyPendingIdentityWork(fixture.writer.pool, fixture.config)
}

/**
 * Settles every committed Match search as if InvenTree held nothing under the lot's keys: a
 * remote search with no candidates, so Examine's weak-key lots clear at once instead of being
 * identified first, as PR-C's tests expect of a batch that needs no identification.
 */
export async function settleClear(fixture: Fixture) {
  // TODO(#1171): Match settles a request without a searchable key as `local_only`, not a remote search.
  const looked = driftMemory(systemClock)
  for (;;) {
    const scan = await requestDriftedSearches(fixture.api.pool, fixture.config, looked)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      async (request) => ({
        schema_version: 'bench-intake-match-result/1',
        lot_id: request.lot_id,
        generation: request.generation,
        target_context_id: fixture.config.targetContextId,
        searched: 'remote',
        keys: request.keys,
        candidates: [],
        verdict: 'none',
        notes: [],
      }),
    )
    if (!settled.length && !scan.pageFilled) {
      await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
      return
    }
  }
}

/** A plain 768×512 photo whose image the session can be given, published to the store. */
async function storedPhoto(fixture: Fixture, store: BlobStore) {
  const bytes = await sharp({
    create: { width: 768, height: 512, channels: 3, background: { r: 40, g: 90, b: 160 } },
  })
    .png()
    .toBuffer()
  await transaction(fixture.db.pool, (client) => store.publish(client, bytes))
  return { original: bytes, preview: bytes }
}

export async function photoWithNote(
  fixture: Fixture,
  batchId: string,
  label: string,
  note: string,
  /** With a store, the photo has real bytes, so a fetch gives the session its image. */
  store?: BlobStore,
) {
  const content = store ? await storedPhoto(fixture, store) : undefined
  const photo = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, label, 0, content)
  await fixture.db.pool.query(
    'INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
    [randomUUID(), batchId, photo.evidence, note, fixture.identity.actor],
  )
  return photo
}

export interface Successor {
  job_id: string
  stage: string
  job_state: string
  attempt_id: string
  attempt_state: string
  input_bytes: Buffer
  input_digest: Buffer
}

export interface FormedBatchOptions {
  images?: boolean
  /**
   * Settles the lead's searches as Match would, so Examine's weak-key lots are identified
   * first. Without it each search settles as one that found nothing in InvenTree, so Research
   * and Images queue in full.
   */
  identify?: boolean
  /** Turns the batch's Auto tags on before its lead seals. */
  autoTags?: boolean
  /** The photo's note, which scripts what the synthetic sessions find. */
  note?: string
  profileId?: StageProfileId
  /** Runs after the batch is created and before its lead seals, such as to observe records. */
  beforeExamine?: (fixture: Fixture, batchId: string) => Promise<void>
  /** Runs after the lead seals its identities and before Match queues successors. */
  beforeMatch?: (fixture: Fixture, batchId: string, store?: BlobStore) => Promise<void>
  /** Each stage's lots per session; one by default. */
  lotsPerSession?: { research: number; images: number }
  /** A fixture to form the batch on instead of a new Processing one; it is disposed after. */
  fixture?: Fixture
  /** The blob store the photo's bytes go to, instead of a new one under `images`. */
  store?: BlobStore
}

/** Options that change the sealed batch. A hook, a blob or a given fixture is formed every time. */
function formedBatchReuseKey(options: FormedBatchOptions): string | undefined {
  if (
    options.images ||
    options.fixture ||
    options.store ||
    options.beforeExamine ||
    options.beforeMatch
  ) {
    return undefined
  }
  const lots = options.lotsPerSession ?? { research: 1, images: 1 }
  return JSON.stringify({
    identify: options.identify === true,
    autoTags: options.autoTags === true,
    note: options.note ?? '16 MHz crystal; LED 0603 red ×500',
    profileId: options.profileId ?? 'synthetic-session/1',
    researchLots: lots.research,
    imageLots: lots.images,
  })
}

function sealedSource(fixture: Fixture, databaseName: string): FormedBatchSource {
  return {
    databaseName,
    identity: {
      actor: fixture.identity.actor,
      target: fixture.identity.target,
      context: fixture.identity.context,
    },
    config: {
      actorId: fixture.config.actorId,
      targetId: fixture.config.targetId,
      targetContextId: fixture.config.targetContextId,
      channelSecret: fixture.config.channelSecret,
      profileId: fixture.config.profileId,
      credentialRef: fixture.config.credentialRef,
      apiKey: fixture.config.apiKey,
    },
  }
}

/**
 * A batch whose lead session has formed lots, with the tool server and runner wired up. A
 * provider profile's batch runs its sessions with the synthetic driver. With `images`,
 * the photo has real bytes in a blob store the tool server reads, so a fetch gives the session
 * its image.
 *
 * A call with the same options as an earlier one in this process clones that sealed batch instead
 * of running the lead again. A hook, real image bytes, a given fixture or a given store still forms
 * its own database, because those change the lead or keep bytes outside it.
 */
export async function formedBatch(t: TestHooks, options: FormedBatchOptions = {}) {
  const key = formedBatchReuseKey(options)
  if (key) {
    const template = await takeFormedTemplate(key, (templateName) =>
      sealFormedBatch(templateName, options),
    )
    return openSealedBatch(t, template.source, template, options.profileId ?? 'synthetic-session/1')
  }
  return formFreshBatch(t, options)
}

async function sealFormedBatch(templateName: string, options: FormedBatchOptions) {
  const fixture = await processingFixture({
    profileId: options.profileId ?? 'synthetic-session/1',
  })
  let formed: Awaited<ReturnType<typeof runLead>> | undefined
  try {
    formed = await runLead(fixture, options)
    const source = sealedSource(fixture, templateName)
    const leadCheckpoint = await readFile(
      join(formed.stateRoot, 'sessions', formed.leadJob, 'synthetic-lead.json'),
    )
    await formed.server.close()
    await rm(formed.stateRoot, { recursive: true, force: true })
    await fixture.retainAsTemplate(templateName)
    return {
      source,
      batchId: formed.batchId,
      leadJob: formed.leadJob,
      leadAttempt: formed.leadAttempt,
      leadCheckpoint,
    }
  } catch (error) {
    await releaseSealAttempt(formed, fixture).catch((cleanup: unknown) => {
      throw new AggregateError([error, cleanup], 'formed_batch_seal_failed')
    })
    throw error
  }
}

function throwCleanupFailures(failures: unknown[]) {
  if (failures.length === 1) {
    throw failures[0]
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, 'formed_batch_cleanup_failed')
  }
}

const formedReleases = new WeakMap<TestHooks, Array<() => Promise<void>>>()

/** One hook releases every formed batch in the test, so one failure still releases the others. */
// TODO(#1869): a deep run keeps every sequence's database until the end, filling the local server.
function onFormedBatchEnd(t: TestHooks, release: () => Promise<void>) {
  // TODO(#1075): a Vitest retry keeps the old release list and registers no new hook.
  let releases = formedReleases.get(t)
  if (!releases) {
    releases = []
    formedReleases.set(t, releases)
    const batchReleases = releases
    testCleanup(t).after(async () => {
      const failures: unknown[] = []
      for (const releaseBatch of batchReleases) {
        await releaseBatch().catch((error: unknown) => {
          failures.push(error)
        })
      }
      throwCleanupFailures(failures)
    })
  }
  releases.push(release)
}

/** Closes a seal that failed after the lead returned, then disposes the database it was building. */
async function releaseSealAttempt(
  formed: Awaited<ReturnType<typeof runLead>> | undefined,
  fixture: Fixture,
) {
  const failures: unknown[] = []
  if (formed) {
    await formed.server.close().catch((error: unknown) => {
      failures.push(error)
    })
    await rm(formed.stateRoot, { recursive: true, force: true }).catch((error: unknown) => {
      failures.push(error)
    })
  }
  await fixture.dispose().catch((error: unknown) => {
    failures.push(error)
  })
  throwCleanupFailures(failures)
}

async function openSealedBatch(
  t: TestHooks,
  source: FormedBatchSource,
  sealed: {
    batchId: string
    leadJob: string
    leadAttempt: string
    leadCheckpoint: Buffer
  },
  profileId: NonNullable<FormedBatchOptions['profileId']>,
) {
  const fixture = await processingFixture({ source, profileId })
  let stateRoot: string | undefined
  let server: Awaited<ReturnType<typeof startSessionToolServer>> | undefined
  // Registered before the checkpoint or the server, so a failure still drops this attempt.
  onFormedBatchEnd(t, async () => {
    const failures: unknown[] = []
    await server?.close().catch((error: unknown) => {
      failures.push(error)
    })
    await fixture.dispose().catch((error: unknown) => {
      failures.push(error)
    })
    if (stateRoot) {
      await rm(stateRoot, { recursive: true, force: true }).catch((error: unknown) => {
        failures.push(error)
      })
    }
    throwCleanupFailures(failures)
  })
  stateRoot = await realpath(await mkdtemp(join(tmpdir(), 'stable-identity-')))
  // The lead's checkpoint is not in the database. A resumed turn continues from it, so a clone
  // that starts empty treats the lead as new and does not extend the lots the seal already formed.
  const sessionDir = join(stateRoot, 'sessions', sealed.leadJob)
  await mkdir(sessionDir, { recursive: true, mode: 0o700 })
  await writeFile(join(sessionDir, 'synthetic-lead.json'), sealed.leadCheckpoint, { mode: 0o600 })
  const serverOptions = {
    pool: fixture.runner.pool,
    writerPool: fixture.writer.pool,
    config: fixture.config,
    store: undefined,
    statusIntervalMs: 0,
    evidenceDelivery: deliveryOf(profileId),
    clock: systemClock,
  }
  server = await startSessionToolServer(serverOptions)
  return {
    fixture,
    deps: sessionDeps(fixture, stateRoot, server.url, profileId),
    server,
    serverOptions,
    store: undefined,
    batchId: sealed.batchId,
    leadJob: sealed.leadJob,
    leadAttempt: sealed.leadAttempt,
    ...batchReaders(fixture, sealed.batchId),
  }
}

async function formFreshBatch(t: TestHooks, options: FormedBatchOptions) {
  const fixture =
    options.fixture ??
    (await processingFixture({ profileId: options.profileId ?? 'synthetic-session/1' }))
  let formed: Awaited<ReturnType<typeof runLead>>
  try {
    formed = await runLead(fixture, options)
  } catch (error) {
    await fixture.dispose().catch((cleanup: unknown) => {
      throw new AggregateError([error, cleanup], 'formed_batch_failed')
    })
    throw error
  }
  onFormedBatchEnd(t, async () => {
    const failures: unknown[] = []
    await formed.server.close().catch((error: unknown) => {
      failures.push(error)
    })
    await fixture.dispose().catch((error: unknown) => {
      failures.push(error)
    })
    await rm(formed.stateRoot, { recursive: true, force: true }).catch((error: unknown) => {
      failures.push(error)
    })
    throwCleanupFailures(failures)
  })
  return {
    fixture,
    deps: formed.deps,
    server: formed.server,
    serverOptions: formed.serverOptions,
    store: formed.store,
    batchId: formed.batchId,
    leadJob: formed.leadJob,
    leadAttempt: formed.leadAttempt,
    ...batchReaders(fixture, formed.batchId),
  }
}

function sessionDeps(
  fixture: Fixture,
  stateRoot: string,
  toolUrl: string,
  profileId: NonNullable<FormedBatchOptions['profileId']>,
) {
  return {
    pool: fixture.runner.pool,
    config: fixture.config,
    host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
    toolUrl,
    drivers: { [profileId]: hostAgentProfile(profileId) ? hostStandIn : syntheticSessionDriver },
  }
}

/** The scripted driver in a host CLI's place: the tool server alone releases its photos. */
const hostStandIn: SessionDriver = (turn, context) =>
  syntheticSessionDriver(turn, { ...context, releaseView: undefined })

/** Host images travel inline, as `src/agents/session/session-worker-main.ts` sets without a VM. */
function deliveryOf(profileId: string) {
  return hostAgentProfile(profileId) ? ('inline' as const) : undefined
}

async function runLead(fixture: Fixture, options: FormedBatchOptions) {
  const images = options.images === true
  const identify = options.identify === true
  const note = options.note ?? '16 MHz crystal; LED 0603 red ×500'
  const profileId = options.profileId ?? 'synthetic-session/1'
  const lotsPerSession = options.lotsPerSession ?? { research: 1, images: 1 }
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), 'stable-identity-')))
  let server: Awaited<ReturnType<typeof startSessionToolServer>> | undefined
  try {
    const store = options.store
      ? options.store
      : images
        ? await BlobStore.initialize(
            join(stateRoot, 'blobs'),
            await readMediaStoreIdentity(fixture.db.pool),
          )
        : undefined
    const serverOptions = {
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      store,
      statusIntervalMs: 0,
      evidenceDelivery: deliveryOf(profileId),
      clock: systemClock,
    }
    server = await startSessionToolServer(serverOptions)
    const deps = sessionDeps(fixture, stateRoot, server.url, profileId)
    // Room for the lead session and both lots' successors at once; queue order is tested elsewhere.
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 8,
        // One lot per session, as these tests were written for; lot groups have tests of their own.
        lots_per_session: lotsPerSession,
      }),
    )
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    await photoWithNote(fixture, batchId, 'Tray', note, store)
    if (options.autoTags) {
      await setAutoTags(fixture, batchId, true)
    }
    await options.beforeExamine?.(fixture, batchId)
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const lead = await fixture.db.pool.query<{ id: string; current_attempt_id: string }>(
      "SELECT id,current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
      [batchId],
    )
    const leadAttempt = lead.rows[0].current_attempt_id
    const leadTurn = await runSessionTurn(deps, leadAttempt, new AbortController().signal)
    if (leadTurn !== 'finished') {
      const failures = await fixture.db.pool.query(
        'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
        [leadAttempt],
      )
      assert.fail(`lead turn ${leadTurn}: ${JSON.stringify(failures.rows)}`)
    }
    // The lead's identities request Match searches, which the API settles.
    await options.beforeMatch?.(fixture, batchId, store)
    if (identify) {
      await settleMatch(fixture)
    } else {
      await settleClear(fixture)
    }
    return {
      stateRoot,
      store,
      server,
      serverOptions,
      deps,
      batchId,
      leadJob: lead.rows[0].id,
      leadAttempt,
    }
  } catch (error) {
    const failures: unknown[] = [error]
    await server?.close().catch((cleanup: unknown) => {
      failures.push(cleanup)
    })
    await rm(stateRoot, { recursive: true, force: true }).catch((cleanup: unknown) => {
      failures.push(cleanup)
    })
    if (failures.length === 1) {
      throw error
    }
    throw new AggregateError(failures, 'formed_batch_lead_failed')
  }
}

/** A batch's lots, their stage jobs and identities, as tests read them, whatever formed it. */
export function batchReaders(fixture: Fixture, batchId: string) {
  const read = async () => (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  const lot = async (label: string) => (await read()).lots.find((item) => item.label === label)!
  const successors = async (lotId: string) => {
    // Lots queued since wait unclaimed until the session worker's claim groups them.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    return (
      await fixture.db.pool.query<Successor>(
        `SELECT j.id AS job_id,j.stage,j.state AS job_state,a.id AS attempt_id,a.state AS attempt_state,
           i.manifest_bytes AS input_bytes,i.manifest_digest AS input_digest
         FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
         JOIN processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
         JOIN processing_input i ON i.id=m.input_id
         WHERE j.subject_id=$1 AND j.stage IN ('research','images') ORDER BY j.stage`,
        [lotId],
      )
    ).rows
  }
  const identities = async (lotId: string) =>
    (
      await fixture.db.pool.query<{ id: string; stale: string | null }>(
        `SELECT p.id,s.reason AS stale FROM processing_proposal p
         JOIN processing_attempt a ON a.id=p.attempt_id JOIN processing_job j ON j.id=a.job_id
         JOIN processing_message m ON m.id=p.message_id
         LEFT JOIN processing_proposal_stale s ON s.proposal_id=p.id
         WHERE j.stage='examine' AND p.relies_on->'fields' ? 'identity'
           AND p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','observation_set','lot_id',$1::text))
         ORDER BY m.sequence,p.id`,
        [lotId],
      )
    ).rows
  const pinned = (row: Successor) =>
    decodeSessionInput(row.input_bytes, row.input_digest).pinned_proposal_ids
  return { read, lot, successors, identities, pinned }
}
