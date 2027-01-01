// The VM smoke tests load this module in an image without Vitest, so it asserts with Node's.
import assert from 'node:assert/strict'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type {
  ProcessingInputV7Dto,
  SealedMatchDto,
  SessionToolResultDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { closeWithin } from '#/agents/session/session-runner.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { queueJob } from '#/processing/jobs/job-queue.service.ts'
import { currentBinding, currentOutcome, readMatch } from '#/processing/match/state.service.ts'
import { reserveProcessingMedia, reservedMediaFor } from '#/processing/media.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import type { Fixture } from './lot-pipeline.ts'

/** The input an attempt sealed. */
export async function inputOf(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{
    id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT i.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a
     JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
    [attemptId],
  )
  const row = rows.rows[0]
  return {
    inputId: row.id,
    bytes: row.manifest_bytes,
    digest: row.manifest_digest.toString('hex'),
    manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
  }
}

type LotInput = Extract<ProcessingInputV7Dto, { subject_id: string }>

/** `inputOf`, for a Research or Images attempt. */
export async function lotInputOf(fixture: Fixture, attemptId: string) {
  const { manifest, ...input } = await inputOf(fixture, attemptId)
  assert.ok(manifest.subject_id !== null, 'the attempt works on a lot')
  return { ...input, manifest: manifest as LotInput }
}

/** Puts a queued or settled session in a running turn and returns its capability. */
export async function running(fixture: Fixture, attemptId: string) {
  await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
    attemptId,
  ])
  await fixture.db.pool.query(
    "UPDATE agent_session SET session_state='running' WHERE attempt_id=$1",
    [attemptId],
  )
  return transaction(fixture.runner.pool, (client) => issueSessionCapability(client, attemptId))
}

/** An MCP client on the session tool server, which the caller closes. */
export async function connect(url: string, token: string) {
  const client = new Client({ name: 'stage-session-test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  return client
}

type Succeeded = Extract<SessionToolResultDto, { ok: true }>
type Refused = Extract<SessionToolResultDto, { ok: false }>

/** Either result's fields, for assertions; `image_items` counts the image items it carried. */
export type StageToolResult = Partial<Omit<Succeeded, 'ok'>> &
  Partial<Omit<Refused, 'ok'>> & { ok: boolean; image_items: number }

/** A tool's result as the session reads it. */
export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<StageToolResult> {
  const result = await client.callTool({ name, arguments: args })
  const imageItems = ((result.content ?? []) as { type: string }[]).filter(
    (item) => item.type === 'image',
  ).length
  return { ...(result.structuredContent as unknown as StageToolResult), image_items: imageItems }
}

/**
 * Opens MCP clients for the test body and closes them before the fixtures go, so the tool
 * server's close never waits on an open connection.
 */
export async function withClients(
  work: (open: (url: string, token: string) => Promise<Client>) => Promise<void>,
) {
  const clients: Client[] = []
  try {
    await work(async (url, token) => {
      const client = await connect(url, token)
      clients.push(client)
      return client
    })
  } finally {
    await Promise.all(clients.map((client) => closeWithin(client, 5_000)))
  }
}

/**
 * Queues a lot stage again, pinned to the identities given, in the mode given. With no
 * outcome given, it seals the lot's current Match outcome and Capture binding, so Match's claim
 * gate lets it run; a
 * mode the outcome wouldn't set is how tests reach the other modes. The job's earlier attempt is
 * superseded. Returns the new attempt.
 */
export async function requeueLot(
  fixture: Fixture,
  batchId: string,
  lotId: string,
  stage: 'research' | 'images',
  match: SealedMatchDto,
  pinnedProposalIds: readonly string[],
) {
  return transaction(fixture.writer.pool, async (client) => {
    const capture = await captureInTransaction(client, fixture.config, batchId, true)
    const row = await readMatch(client, lotId)
    const identity = row ? { identity_revision: row.identityRevision.toString() } : {}
    const current = row && match.outcome === null ? await currentOutcome(client, row) : undefined
    const sealed: SealedMatchDto = current
      ? {
          outcome: { revision: current.outcome.revision, basis: current.outcome.basis },
          mode: match.mode,
          binding: await currentBinding(client, lotId),
          ...identity,
        }
      : { ...identity, ...match }
    await prepareMediaTransaction(client)
    const media = reservedMediaFor(
      await reserveProcessingMedia(client, fixture.config, capture.snapshot, [lotId]),
      lotId,
    )
    const queued = await queueJob(
      client,
      fixture.config,
      capture.snapshot,
      lotId,
      stage,
      media,
      pinnedProposalIds,
      { lockSettings: false, match: sealed, ungrouped: true },
    )
    return queued.attemptId!
  })
}

/**
 * The attempts a Start or Start fresh receipt led to: those it names, or, for lots that waited
 * unclaimed (a `/2` receipt names none), the attempts the session worker's claim gave their jobs.
 */
export async function receiptAttempts(fixture: Fixture, receipt: unknown): Promise<string[]> {
  const { job_ids: jobIds, attempt_ids: attemptIds } = receipt as {
    job_ids: string[]
    attempt_ids: string[]
  }
  if (attemptIds.length) {
    return attemptIds
  }
  await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
  const rows = await fixture.db.pool.query<{ id: string; attempt: string }>(
    'SELECT id, current_attempt_id AS attempt FROM processing_job WHERE id = ANY($1::uuid[])',
    [jobIds],
  )
  const byJob = new Map(rows.rows.map((row) => [row.id, row.attempt]))
  return jobIds.map((jobId) => byJob.get(jobId)!)
}
