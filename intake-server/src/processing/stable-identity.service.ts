import type { PoolClient } from 'pg'
import { slotTurnChild } from '#/agents/reads.service.ts'
import type { CaptureSnapshotDto, StageProposalDto, RevisionChangeDto } from '@invimport/contracts'
import {
  cascadeAll,
  notifyRevision,
  staleChanges,
  type RevisionContext,
} from './currentness.service.ts'
import { brokenBases, notCurrent } from './identity-basis.service.ts'
import { supersedeJobAttempts } from './jobs/job-queue.service.ts'
import { correctedIdentity, correctionStands } from './match/correction.service.ts'
import { workRestsOn } from './match/queue.service.ts'
import { decodeIdentity, lockMatch, readMatch, requestSearch } from './match/state.service.ts'
import { searchKeysOf } from './match/identity.service.ts'
import { SUCCESSOR_STAGES } from './supersede.service.ts'
import { lockLotObservationSet, lotRetirement } from '#/capture/reads.service.ts'
import {
  insertBrokenPinsStale,
  insertCorrectedStale,
  insertRegroupedStale,
  insertSuccessorStale,
} from './proposal-staleness.repository.ts'
import {
  lockLotStageJobSession,
  selectProposalOwners,
  selectProposalsBuiltOn,
  advisoryLockIdentityBasis,
  selectOtherLotIdentities,
  selectOtherLotFacts,
  selectFreshJobProposals,
  selectStableLotIdentity,
} from './attempts/attempt-currentness.repository.ts'
import {
  selectProposalAttemptId,
  selectProposalKinds,
  selectProposalValueBytes,
} from './proposals.repository.ts'

export { SUCCESSOR_STAGES } from './supersede.service.ts'

/**
 * Attempt states that end a successor. A stable identity stops any other one, and tells one that
 * has run that its work rests on the old identity.
 */
const ENDED_STATES = ['superseded', 'cancelled', 'failed'] as const

/** The observation set version an identity proposal relies on for its own lot, if any. */
export function reliedObservationSet(proposal: StageProposalDto): string | null {
  if (!proposal.relies_on.fields.includes('identity')) {
    return null
  }
  for (const source of proposal.relies_on.sources) {
    if (source.kind === 'observation_set' && source.lot_id === proposal.subject_id) {
      return source.version
    }
  }
  return null
}

export { lotRegrouped } from './regroup.service.ts'

async function markStale(
  client: PoolClient,
  proposalIds: readonly string[],
  reason: 'lot_regrouped',
) {
  if (!proposalIds.length) {
    return
  }
  await insertRegroupedStale(
    client,
    proposalIds.map((proposalId) => ({ proposalId, reason })),
  )
}

/**
 * The Examine lead session published an identity for a lot. Caller holds the capture lock and the
 * lot's subject head. When the identity relies on the lot's current observation set it is stable:
 * it requests a Match search and its successors' earlier work stops; Match queues them once the
 * search settles. Work resting only on an operator's correction that still stands goes on. An
 * identity relying on an older set is stale at once.
 */
export async function onLeadIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  proposal: StageProposalDto,
  proposalId: string,
): Promise<'searching' | 'not_stable' | null> {
  const version = reliedObservationSet(proposal)
  if (version === null) {
    return null
  }
  const lotId = proposal.subject_id
  const lots = await lockLotObservationSet(client, lotId)
  if (!lots[0] || lots[0].version.toString() !== version) {
    await markStale(client, [proposalId], 'lot_regrouped')
    return 'not_stable'
  }
  /** Successors that have run: their work rests on the old identity, so they start again. */
  const released = new Map<(typeof SUCCESSOR_STAGES)[number], string>()
  /** Successor jobs whose current work hasn't ended, which this identity stops for Match. */
  const unended = new Map<(typeof SUCCESSOR_STAGES)[number], string>()
  for (const stage of SUCCESSOR_STAGES) {
    const [job] = await lockLotStageJobSession(client, snapshot.id, lotId, stage)
    if (!job || (ENDED_STATES as readonly string[]).includes(job.attemptState)) {
      continue
    }
    unended.set(stage, job.id)
    // One that has not started yet, or whose first turn started nothing, has nothing to be told.
    const unstarted =
      (job.attemptState === 'queued' && (job.turnCount ?? 0n) === 0n) ||
      (await firstTurnStartedNothing(client, job))
    if (!unstarted) {
      released.set(stage, job.id)
    }
  }
  const revisedBy = {
    origin: { by: 'session' as const, attemptId: await proposalAttempt(client, proposalId) },
    briefRevision: snapshot.revision,
  }
  const published = {
    kind: 'proposal' as const,
    proposal_id: proposalId,
    proposal_kind: proposal.schema_version,
    state: 'published' as const,
  }
  // The new identity replaces the lot's earlier ones: they can't be the stable identity again,
  // whatever happens to this one.
  const retired = await retireEarlierIdentities(client, snapshot.id, lotId, proposalId)
  const retiredChanges = await staleChanges(client, retired, 'source_superseded')
  // What was built on them is stale too, by lineage; each is told once, below.
  const dependents = new Map<string, string[]>()
  await cascadeAll(client, retired, 'source_superseded', revisedBy, dependents)

  // An operator's correction stands over Examine's republished identity while the draft keeps
  // the identifiers they confirmed, or the lot is on an existing Part.
  const lot = snapshot.lots.find((item) => item.id === lotId)
  const row = await lockMatch(client, lotId)
  const corrected =
    lot && row && (await correctionStands(client, snapshot, lot, row))
      ? await correctedIdentity(client, snapshot, lot, row)
      : undefined

  if (corrected && !corrected.changed) {
    // The lot is still what the operator said, so work resting on that alone goes on.
    for (const stage of SUCCESSOR_STAGES) {
      const job = unended.get(stage)
      const untouched = job !== undefined && !dependents.has(job)
      if (untouched && (await workRestsOn(client, snapshot.id, lotId, stage, corrected.identity))) {
        released.delete(stage)
        unended.delete(stage)
      }
    }
  }

  for (const stage of SUCCESSOR_STAGES) {
    const releasedJob = released.get(stage)
    if (releasedJob) {
      // A released session is told once, with what the cascade made stale of its own work.
      const cascaded = dependents.get(releasedJob) ?? []
      dependents.delete(releasedJob)
      await releaseSuccessor(
        client,
        releasedJob,
        proposalId,
        proposal.summary,
        [
          published,
          ...retiredChanges,
          ...(await staleChanges(client, cascaded, 'source_superseded')),
        ],
        revisedBy,
      )
    }
    const current = unended.get(stage)
    if (current) {
      await supersedeJobAttempts(client, current)
    }
  }
  for (const [lineage, ids] of [...dependents].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    await notifyRevision(
      client,
      lineage,
      `identity:${proposalId}:${lineage}`,
      {
        fields: ['identity'],
        reason: `Examine revised a lot's identity, which what this session published relied on: ${proposal.summary}`,
        changes: [
          published,
          ...retiredChanges,
          ...(await staleChanges(client, ids, 'source_superseded')),
        ],
      },
      revisedBy,
    )
  }
  if (corrected) {
    await requestSearch(client, {
      batchId: snapshot.id,
      lotId,
      identity: corrected.identity,
      keys: corrected.keys,
      coreKeys: corrected.coreKeys,
      reason: 'operator',
    })
    return 'searching'
  }
  await requestSearch(client, {
    batchId: snapshot.id,
    lotId,
    identity: { kind: 'examine', proposal_id: proposalId },
    // The one builder every search request uses.
    ...(await searchKeysOf(client, { kind: 'examine', proposal_id: proposalId })),
    reason: 'examine',
  })
  return 'searching'
}

/**
 * A successor that has run, on a lot whose identity Examine republished: what it published
 * rests on the old identity, so its current proposals are stale (`source_superseded`), and it
 * is told so in a revision before it is queued again from the new identity, whose new attempt
 * reads that revision from the lineage's inbox.
 */
async function releaseSuccessor(
  client: PoolClient,
  jobId: string,
  proposalId: string,
  summary: string,
  /** The new identity, and the earlier ones it retired. */
  identity: readonly RevisionChangeDto[],
  context: RevisionContext,
) {
  const stale = await selectFreshJobProposals(client, jobId, client)
  const ids = stale.map((row) => row.id).sort()
  if (ids.length) {
    await insertSuccessorStale(
      client,
      ids.map((id) => ({ proposalId: id, reason: 'source_superseded' as const })),
    )
  }
  await notifyRevision(
    client,
    jobId,
    `identity:${proposalId}`,
    {
      fields: ['identity'],
      reason: `Examine revised the lot's identity: ${summary} What this session published for the lot rests on the earlier identity, so it starts again from the new one.`,
      changes: [...identity, ...(await staleChanges(client, ids, 'source_superseded'))],
    },
    context,
  )
}

/**
 * The lot's other identities from the lead that are still current, made stale
 * (`source_superseded`) by the one just published. Returns their ids.
 */
async function retireEarlierIdentities(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string,
) {
  const ids = await earlierIdentities(client, batchId, lotId, proposalId)
  if (ids.length) {
    await insertSuccessorStale(
      client,
      ids.map((id) => ({ proposalId: id, reason: 'source_superseded' as const })),
    )
  }
  return ids
}

/**
 * Every current proposal of the batch that rests on the identities given, at any depth through
 * `proposal` sources, the identities included: what retiring them makes stale.
 */
export async function builtOn(client: PoolClient, batchId: string, ids: readonly string[]) {
  if (!ids.length) {
    return []
  }
  const rows = await selectProposalsBuiltOn(client, batchId, ids)
  return rows.rows.map((row) => row.id)
}

/** The lot's current identities from the lead, other than `proposalId`, which a new one retires. */
export async function earlierIdentities(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string,
) {
  const earlier = await selectOtherLotIdentities(client, batchId, lotId, proposalId)
  return earlier.rows.map((row) => row.id)
}

/**
 * A lot has one current facts record: publishing one marks the lot's earlier ones stale as
 * superseded. Nothing rests on a facts record, so nothing cascades. Caller holds the capture lock.
 */
export async function supersedeEarlierFacts(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string,
) {
  const earlier = (await selectOtherLotFacts(client, batchId, lotId, proposalId)).rows.map(
    (row) => row.id,
  )
  if (earlier.length) {
    await insertCorrectedStale(client, earlier, 'source_superseded')
  }
  return earlier
}

/** The lot's current facts record from the lead, if any: at most one is current. */
export async function currentLotFacts(client: PoolClient, batchId: string, lotId: string) {
  const rows = await selectOtherLotFacts(client, batchId, lotId, null)
  return rows.rows[0]?.id
}

/** Each proposal's kind, by id. */
export async function proposalKinds(client: PoolClient, ids: readonly string[]) {
  if (!ids.length) {
    return new Map<string, string>()
  }
  const rows = await selectProposalKinds(client, ids)
  return new Map(rows.rows.map((row) => [row.id, row.kind]))
}

/** The attempt that published a proposal. */
async function proposalAttempt(client: PoolClient, proposalId: string) {
  const rows = await selectProposalAttemptId(client, proposalId)
  return rows.rows[0].attempt_id
}

/**
 * Whether a running first turn has started nothing yet, as while it waits for a runner
 * connection (no child recorded and no provider session reported): it may go back to the queue with no turn counted, so it is replaced like a queued
 * one. Read after the job lock in its own statement, so a child recorded before that lock is seen;
 * one recorded after it finds its attempt superseded and refuses.
 */
async function firstTurnStartedNothing(
  client: PoolClient,
  job: {
    attemptId: string
    attemptState: string
    turnCount: bigint | null
    providerSessionId: string | null
  },
) {
  // A provider that reported its session has started, whatever was recorded.
  if (job.attemptState !== 'running' || job.turnCount !== 1n || job.providerSessionId !== null) {
    return false
  }
  const slots = await slotTurnChild(client, job.attemptId)
  return slots[0]?.turnChild === 'none'
}

/**
 * The lot's stable identity: the lead's latest identity proposal about the lot relying on its
 * current observation set (`reliedObservationSet`'s rule) that hasn't gone stale. None for a lot
 * Examine hasn't identified.
 */
export async function stableIdentityOf(client: PoolClient, batchId: string, lotId: string) {
  const rows = await selectStableLotIdentity(client, batchId, lotId)
  return rows.rows.map((row) => row.id)
}

/**
 * The lot's stable identity, when its value is these bytes and it is current, as are the
 * amendments merged into it: storing it again drops a stale one from a lot on Examine's identity.
 */
export async function identicalIdentity(
  client: PoolClient,
  batchId: string,
  lotId: string,
  valueBytes: Buffer,
) {
  const [stable] = await stableIdentityOf(client, batchId, lotId)
  if (!stable) {
    return undefined
  }
  const [stored] = (await selectProposalValueBytes(client, stable)).rows
  if (!stored?.value_bytes.equals(valueBytes)) {
    return undefined
  }
  const row = await readMatch(client, lotId)
  const amendments = (row && decodeIdentity(row).amendments) ?? []
  return (await pinnedIdentityCurrent(client, [stable, ...amendments])) ? stable : undefined
}

/**
 * Whether the identities a successor is pinned to are still current: none of them has a stale
 * row (what they rest on is staled by its own cascade), and none of them, nor anything they rest
 * on, has a broken basis. A read only, for preflights and replacement.
 */
export async function pinnedIdentityCurrent(client: PoolClient, pinned: readonly string[]) {
  if (!pinned.length) {
    return true
  }
  return (await notCurrent(client, pinned)).size === 0
}

/**
 * A successor's claim: as `pinnedIdentityCurrent`, and the backstop behind every stale-row write.
 * A broken basis found here is made stale, with what was built on it, and the session that
 * published it is told, once, whichever claim finds it first; `repaired` says this one did, so
 * the caller publishes.
 */
export async function claimPinnedIdentity(
  client: PoolClient,
  pinned: readonly string[],
): Promise<{ current: boolean; repaired: boolean }> {
  if (await pinnedIdentityCurrent(client, pinned)) {
    return { current: true, repaired: false }
  }
  const broken = await brokenBases(client, pinned)
  if (!broken.length) {
    return { current: false, repaired: false }
  }
  // One repair per batch at a time, so claims staling related identities never wait on each other.
  await advisoryLockIdentityBasis(client, broken[0])
  const written = await insertBrokenPinsStale(client, broken, 'source_superseded')
  const fresh = written.rows.map((row) => row.id)
  if (!fresh.length) {
    return { current: false, repaired: false }
  }
  const owners = await selectProposalOwners(client, fresh)
  for (const owner of owners.rows) {
    const context: RevisionContext = { origin: { by: 'app' }, briefRevision: owner.revision }
    await cascadeAll(client, [owner.id], 'source_superseded', context)
    // A retired lot gets no new identity, so Examine isn't asked for one.
    if (owner.retired) {
      continue
    }
    await notifyRevision(
      client,
      owner.lineage,
      `basis:${owner.id}`,
      {
        fields: ['identity'],
        reason:
          'Capture no longer matches what this identity rested on when it was published; read the lot again and publish its identity.',
        changes: await staleChanges(client, [owner.id], 'source_superseded'),
      },
      context,
    )
  }
  return { current: false, repaired: true }
}

/** Whether Review retired the lot, so no session works on it again. */
export async function lotRetired(client: PoolClient, lotId: string) {
  const rows = await lotRetirement(client, lotId)
  return Boolean(rows.rowCount)
}
