import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { RecordFileEnd } from '#/execution/schema.ts'
import {
  endOpenRequest,
  insertRequest,
  moveRequest,
  selectLatestRequests,
  setOpenRequestStop,
  setQueuedWait,
} from './record-file-requests.repository.ts'

export type RecordFileRequest = Awaited<ReturnType<typeof selectLatestRequests>>[number]

/** The run's newest request to send its files, which is its open one when it has one. */
export async function latestRequest(
  client: Pool | PoolClient,
  runId: string,
): Promise<RecordFileRequest | null> {
  const [request] = await selectLatestRequests(client, [runId])
  return request ?? null
}

/** Asks for a round's files as of its latest dispatch; the runner itself asks with no actor. */
export async function requestFiles(
  client: PoolClient,
  runId: string,
  actorId: string | null,
  dispatchSequence: bigint,
): Promise<string> {
  const id = randomUUID()
  await insertRequest(client, { id, runId, actorId, dispatchSequence })
  return id
}

/**
 * Asks the round's open request to stop, if it has one; the runner ends it. The stop covers the
 * round's dispatches up to its latest, so a step resumed afterwards still gets its files.
 */
export async function stopFiles(
  client: PoolClient,
  runId: string,
  dispatchSequence: bigint,
): Promise<void> {
  await setOpenRequestStop(client, runId, { stopRequested: true, dispatchSequence })
}

/**
 * Takes back a stop the runner hasn't yet ended the request for. The request is then the
 * operator's, since the runner sends none of its own for a cancelled round.
 */
export async function continueFiles(
  client: PoolClient,
  runId: string,
  actorId: string,
): Promise<void> {
  await setOpenRequestStop(client, runId, { stopRequested: false, actorId })
}

/** Records why a queued request can't be sent for now, or null; false when that was known already. */
export async function noteWait(
  client: PoolClient,
  runId: string,
  waitCode: string | null,
): Promise<boolean> {
  const request = await latestRequest(client, runId)
  if (request?.state !== 'queued' || request.waitCode === waitCode) {
    return false
  }
  await setQueuedWait(client, request.id, waitCode)
  return true
}

export async function takeUpRequest(client: PoolClient, id: string, dispatchSequence: bigint) {
  await moveRequest(client, id, 'queued', { state: 'sending', dispatchSequence })
}

/** Puts back a request that gave way, for the runner to take up again. */
export async function putBackRequest(client: PoolClient, id: string, dispatchSequence: bigint) {
  await moveRequest(client, id, 'sending', { state: 'queued', dispatchSequence })
}

/** Ends a request, for good. `dispatchSequence` is the dispatch it covers, if not the one it has. */
export async function endRequest(
  client: PoolClient,
  id: string,
  endCode: RecordFileEnd,
  dispatchSequence?: bigint,
) {
  await endOpenRequest(client, id, { state: 'ended', endCode, dispatchSequence })
}
