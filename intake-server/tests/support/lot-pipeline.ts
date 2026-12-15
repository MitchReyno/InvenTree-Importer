import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { systemClock } from '#/time/clock.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { seedPhoto } from './sessions.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { singleProvider } from './agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import sharp from 'sharp'
import { BlobStore } from '#/media/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/store-identity.service.ts'
import { transaction } from '#/db/database.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { discardLog } from '#/events/log.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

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
      matchSearch(fixture.api.pool, fixture.config, reader, undefined, systemClock),
      undefined,
      undefined,
      systemClock,
    )
    if (!settled.length && !scan.pageFilled) {
      // Lots Match queued wait unclaimed; the session worker's claim groups them.
      await claimLotGroups(
        fixture.writer.pool,
        fixture.config,
        lotClaimRuns(discardLog(systemClock)),
      )
      return outcomes
    }
    outcomes.push(...settled)
  }
}

/**
 * Settles every committed Match search as if InvenTree held nothing under the lot's keys: a
 * remote search with no candidates, so Examine's weak-key lots clear at once instead of being
 * identified first, as PR-C's tests expect of a batch that needs no identification.
 */
export async function settleClear(fixture: Fixture) {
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
      undefined,
      undefined,
      systemClock,
    )
    if (!settled.length && !scan.pageFilled) {
      await claimLotGroups(
        fixture.writer.pool,
        fixture.config,
        lotClaimRuns(discardLog(systemClock)),
      )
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

/**
 * A batch whose lead session has formed lots, with the tool server and runner wired up. With
 * `stageInputs`, the test-only switch is on from the start, so the lead and its successors seal
 * `/7`. A `shared-vm-agent/3` or `/4` batch runs its sessions with the synthetic driver. With `images`,
 * the photo has real bytes in a blob store the tool server reads, so a fetch gives the session
 * its image.
 */
export async function formedBatch(
  t: { after: (fn: () => Promise<void>) => void },
  {
    stageInputs = false,
    images = false,
    identify = false,
    note = '16 MHz crystal; LED 0603 red ×500',
    profileId = 'synthetic-session/1',
    beforeExamine,
    beforeLeadTurn,
    beforeMatch,
    lotsPerSession = { research: 1, images: 1 },
    fixture: given,
    store: givenStore,
  }: {
    stageInputs?: boolean
    images?: boolean
    /**
     * Settles the lead's searches as Match would, so Examine's weak-key lots are identified
     * first. Without it each search settles as one that found nothing in InvenTree, so Research
     * and Images queue in full.
     */
    identify?: boolean
    /** The photo's note, which scripts what the synthetic sessions find. */
    note?: string
    profileId?: 'synthetic-session/1' | 'shared-vm-agent/3' | 'shared-vm-agent/4'
    /** Runs after the batch is created and before its lead seals, such as to observe records. */
    beforeExamine?: (fixture: Fixture, batchId: string) => Promise<void>
    /** Runs after the lead is queued and before its first turn, such as to set the drain fence. */
    beforeLeadTurn?: (fixture: Fixture, batchId: string) => Promise<void>
    /** Runs after the lead seals its identities and before Match queues successors. */
    beforeMatch?: (fixture: Fixture, batchId: string) => Promise<void>
    /** Each stage's lots per session; one by default. */
    lotsPerSession?: { research: number; images: number }
    /** A fixture to form the batch on instead of a new Processing one; it is disposed after. */
    fixture?: Fixture
    /** The blob store the photo's bytes go to, instead of a new one under `images`. */
    store?: BlobStore
  } = {},
) {
  const fixture = given ?? (await processingFixture({ profileId }))
  if (stageInputs) {
    fixture.config.syntheticRoute = 'local'
  }
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), 'stable-identity-')))
  const store = givenStore
    ? givenStore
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
    log: discardLog(systemClock),
    clock: systemClock,
  }
  const server = await startSessionToolServer(serverOptions)
  t.after(async () => {
    await server.close()
    await fixture.dispose()
    await rm(stateRoot, { recursive: true, force: true })
  })
  const deps = {
    pool: fixture.runner.pool,
    config: fixture.config,
    host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot, env: {} },
    toolUrl: server.url,
    drivers: { [profileId]: syntheticSessionDriver },
  }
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
  await beforeExamine?.(fixture, batchId)
  await triggerExamine(fixture.writer.pool, fixture.config, {
    log: discardLog(systemClock),
    quietMs: 0,
  })
  const lead = await fixture.db.pool.query<{ id: string; current_attempt_id: string }>(
    "SELECT id,current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
    [batchId],
  )
  const leadAttempt = lead.rows[0].current_attempt_id
  await beforeLeadTurn?.(fixture, batchId)
  const leadTurn = await runSessionTurn(deps, leadAttempt, new AbortController().signal)
  if (leadTurn !== 'finished') {
    const failures = await fixture.db.pool.query(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
      [leadAttempt],
    )
    assert.fail(`lead turn ${leadTurn}: ${JSON.stringify(failures.rows)}`)
  }
  // Under `/7` the lead's identities request Match searches, which the API settles.
  if (stageInputs) {
    await beforeMatch?.(fixture, batchId)
    if (identify) {
      await settleMatch(fixture)
    } else {
      await settleClear(fixture)
    }
  }
  const read = async () => (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  const lot = async (label: string) => (await read()).lots.find((item) => item.label === label)!
  const successors = async (lotId: string) => {
    // Lots queued since wait unclaimed until the session worker's claim groups them.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(discardLog(systemClock)))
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
  return {
    fixture,
    deps,
    server,
    serverOptions,
    store,
    batchId,
    leadJob: lead.rows[0].id,
    leadAttempt,
    read,
    lot,
    successors,
    identities,
    pinned,
  }
}
