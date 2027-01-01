import { notCurrent } from '#/processing/identity-basis.service.ts'
import type { PoolClient } from 'pg'
import { type MatchIdentityDto, type ResearchIdentityV1Dto } from '@invimport/contracts'
import { lineageLive, revisionSent, toldStale } from '#/agents/tools/inbox.service.ts'
import { batchRevision } from '#/capture/reads.service.ts'
import { restingOnRemoved } from '#/processing/brief/brief-removal.service.ts'
import { notifyRevision, staleChanges } from '#/processing/currentness.service.ts'
import type { StaleReason } from '#/processing/model.ts'
import { leadJobOfBatch, researchJobOfLot, staleReasons } from '#/processing/reads.service.ts'
import { staleAmendments } from './amendment-currentness.service.ts'
import { amendedFields, identityProposals } from './identity.service.ts'
import { selectSearchedAmendments } from './searches.repository.ts'

/** What a drop's item is keyed by before the amendment, for the session that gets it. */
const TOLD = { research: 'dropped_amendment', examine: 'context:dropped_amendment' } as const

/** Why an amendment no longer holds, as its sessions are told. */
const WHY: Record<StaleReason, string> = {
  source_superseded: 'something it relied on was replaced',
  evidence_removed: 'evidence it relied on was deleted',
  answer_received: 'the operator answered a question about something it relied on',
  operator_correction: 'the operator corrected something it relied on',
  lot_regrouped: 'the observations it relied on changed',
}

/** The identity without its stale amendments; the same object when it has none. */
export async function withoutStaleAmendments<K extends MatchIdentityDto['kind']>(
  client: PoolClient,
  identity: Extract<MatchIdentityDto, { kind: K }>,
): Promise<Extract<MatchIdentityDto, { kind: K }>>
export async function withoutStaleAmendments(
  client: PoolClient,
  identity: MatchIdentityDto,
): Promise<MatchIdentityDto> {
  const stale = await staleAmendments(client, identity.amendments)
  if (!stale.length) {
    return identity
  }
  const { amendments = [], ...rest } = identity
  const kept = amendments.filter((id) => !stale.includes(id))
  return kept.length ? { ...rest, amendments: kept } : rest
}

/** What an identity's amendments are merged into, as text: Examine's identity or the operator's. */
function baseOf(identity: MatchIdentityDto) {
  return identity.kind === 'examine'
    ? `examine:${identity.proposal_id}`
    : `operator:${identity.revision}`
}

/** Whether two identities start from the same proposal, or the same words of the operator's. */
function sameBase(before: MatchIdentityDto, after: MatchIdentityDto) {
  return baseOf(before) === baseOf(after)
}

/** Whether an identity starts from one of Examine's that is still current. */
const examineHolds = async (client: PoolClient, identity: MatchIdentityDto) =>
  identity.kind === 'examine' && (await notCurrent(client, [identity.proposal_id])).size === 0

/**
 * The stale amendments a new identity leaves out while the base they were merged into still holds:
 * it keeps that base, or is a correction that only their going brought up. Whoever replaces a base
 * tells of that instead.
 */
export async function droppedBy(
  client: PoolClient,
  before: MatchIdentityDto,
  after: MatchIdentityDto,
) {
  const kept = new Set(after.amendments ?? [])
  const left = (before.amendments ?? []).filter((id) => !kept.has(id))
  if (!left.length || !(sameBase(before, after) || (await examineHolds(client, before)))) {
    return []
  }
  return staleAmendments(client, left)
}

/** These amendments as they were published. */
async function amendmentsOf(client: PoolClient, ids: readonly string[]) {
  const only: MatchIdentityDto = { kind: 'operator', revision: '1', amendments: [...ids] }
  return (await identityProposals(client, only)).amendments
}

/** Why each amendment is stale. One no stale write reached rests on something replaced. */
async function reasonsOf(client: PoolClient, ids: readonly string[]) {
  const written = await staleReasons(client, ids)
  return new Map(
    ids.map((id): [string, StaleReason] => [id, written.get(id) ?? 'source_superseded']),
  )
}

/**
 * The reason as its sessions are told it. `evidence_removed` is also written for an observation that
 * left the lot (`observationRemoved`), so only evidence known to be deleted now is called that.
 */
function whyStale(reason: StaleReason, deleted: boolean) {
  return reason === 'evidence_removed' && !deleted
    ? 'evidence it relied on was deleted, or an observation it relied on left the lot'
    : WHY[reason]
}

/**
 * Tells the sessions that may propose the lot's next identity, its Research and the batch's Examine
 * lead, that Match no longer uses these amendments and why. Each is told once. What an
 * amendment said is left to the brief (`droppedAmendments`), which withholds deleted evidence. The
 * lead's item waits for its next turn (`wakingInboxItem`). Gives whether anyone was told.
 */
export async function tellStaleAmendments(
  client: PoolClient,
  lot: { batchId: string; lotId: string; from: bigint; to: bigint },
  stale: readonly string[],
) {
  if (!stale.length) {
    return false
  }
  const [research] = (await researchJobOfLot(client, lot.lotId)).rows
  const [lead] = (await leadJobOfBatch(client, lot.batchId)).rows
  const readers = [
    ...(research ? [{ lineage: research.id, key: TOLD.research }] : []),
    ...(lead ? [{ lineage: lead.id, key: TOLD.examine }] : []),
  ]
  const reasons = await reasonsOf(client, stale)
  const deleted = await restingOnRemoved(client, lot.batchId, stale)
  const amendments = await amendmentsOf(client, stale)
  const briefRevision = (await batchRevision(client, lot.batchId)).rows[0]!.revision
  let told = false
  for (const { lineage, key } of readers) {
    if (!(await lineageLive(client, lineage))) {
      continue
    }
    for (const amendment of amendments) {
      const idempotencyKey = `${key}:${amendment.id}`
      if (await revisionSent(client, lineage, idempotencyKey)) {
        continue
      }
      const reason = reasons.get(amendment.id)!
      await notifyRevision(
        client,
        lineage,
        idempotencyKey,
        {
          fields: ['identity'],
          reason: `Research's amendment to this lot's identity went stale because ${whyStale(reason, deleted.has(amendment.id))}, so Match no longer uses it, for the identity or for a question. Your brief lists it as a dropped_amendment, with what it said, or with withheld saying why that is left out. That is context only: don't cite it, and rest a new identity on current sources.`,
          changes: [
            {
              kind: 'identity',
              lot_id: lot.lotId,
              from: lot.from.toString(),
              to: lot.to.toString(),
              fields: amendedFields(amendment.value),
            },
            ...(await staleChanges(client, [amendment.id], reason)),
          ],
        },
        { origin: { by: 'app' }, briefRevision },
      )
      told = true
    }
  }
  return told
}

/** An amendment Match no longer uses for its lot, with what it said. */
export interface DroppedAmendment {
  lotId: string
  proposalId: string
  reason: StaleReason
  value: ResearchIdentityV1Dto
}

/**
 * The stale amendments of these lots that no longer count: those merged into their identities as
 * they are based now, dropped already or about to be, in the order they were merged, and those
 * dropped under an earlier base. The latter are the ones any session was told of, since one that
 * starts later wasn't. Each keeps the reason that was told, whatever happens to its evidence later.
 */
export async function droppedAmendments(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<DroppedAmendment[]> {
  if (!lotIds.length) {
    return []
  }
  const searched = await selectSearchedAmendments(client, lotIds)
  const told = await toldStale(client, batchId, lotIds, Object.values(TOLD))
  const ids = new Set([...searched.rows.map(({ id }) => id), ...told.keys()])
  const stale = await staleAmendments(client, [...ids])
  if (!stale.length) {
    return []
  }
  const reasons = await reasonsOf(client, stale)
  const amendments = await amendmentsOf(client, stale)
  return amendments.map(({ id, value }) => ({
    lotId: value.subject_id,
    proposalId: id,
    reason: told.get(id) ?? reasons.get(id)!,
    value,
  }))
}
