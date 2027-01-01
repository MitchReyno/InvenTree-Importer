import type { PoolClient } from 'pg'
import type { SessionGroupLotDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { readContinuations, viewKey } from './continuation.service.ts'
import { groupMembers } from './group/group-members.service.ts'
import { selectHeldGroupLots } from './session-reads.repository.ts'

/**
 * The lots each lot group's attempt serves, its anchor lot first and the rest in the order they
 * joined, each with its own job's state, whether Match holds it, and how the session continues
 * from it. Attempts that aren't lot groups have no entry.
 */
export async function readSessionLots(
  client: PoolClient,
  config: ProcessingConfig,
  attemptIds: readonly string[],
) {
  const lots = new Map<string, SessionGroupLotDto[]>()
  const members = await groupMembers(client, attemptIds)
  const views = [...members].flatMap(([attemptId, group]) =>
    group.map((member) => ({ attemptId, jobId: member.jobId })),
  )
  const continuations = await readContinuations(client, config, views)
  for (const [attemptId, group] of members) {
    const projected = group.map((member): SessionGroupLotDto => {
      const continuation = continuations.get(viewKey({ attemptId, jobId: member.jobId }))
      return {
        job_id: member.jobId,
        lot_id: member.lotId,
        state: member.state,
        membership: member.membership,
        held: member.held,
        ...(continuation ? { continuation } : {}),
      }
    })
    lots.set(attemptId, projected)
  }
  return lots
}

/**
 * The lot jobs Match holds in the live lot groups of the caller's account (one batch, or all), so a
 * group's row routes through a lot still working in it.
 */
export async function heldGroupLots(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string | null,
) {
  const rows = await selectHeldGroupLots(
    client,
    config.actorId,
    config.targetId,
    config.targetContextId,
    batchId,
  )
  return rows.map((row) => row.jobId)
}
