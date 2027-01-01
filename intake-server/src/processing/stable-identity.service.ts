import type { PoolClient } from 'pg'
import { holdStoppedLots } from './identity-notices.service.ts'
import type { CaptureSnapshotDto, StageProposalDto, RevisionChangeDto } from '@invimport/contracts'
import {
  cascadeAll,
  notifyRevision,
  staleChanges,
  type RevisionContext,
} from './currentness.service.ts'
import { brokenBases, notCurrent } from './identity-basis.service.ts'
import { correctedIdentity, correctionStands, examineSearch } from './match/correction.service.ts'
import { identitySources } from './match/modes.service.ts'
import { lockMatch, movesIdentity, requestSearch } from './match/state.service.ts'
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

/** Attempt states that end a successor: its session works on the lot no more. */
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
 * it requests a Match search, and the lot's sessions keep the lot. What they published goes stale
 * when the identity's revision moves, and Match's settlement tells them how to go on. An identity
 * relying on an older set is stale at once.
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
  const working = await successorsThatRan(client, snapshot.id, lotId)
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
  const replaced = [published, ...(await staleChanges(client, retired, 'source_superseded'))]
  // What was built on them is stale too, by lineage; each is told once, below.
  const dependents = new Map<string, string[]>()
  await cascadeAll(client, retired, 'source_superseded', revisedBy, dependents)

  const request = await leadSearch(client, snapshot, lotId, proposalId)
  const moves = await movesIdentity(client, lotId, request)
  for (const jobId of working) {
    const cascaded = dependents.get(jobId) ?? []
    dependents.delete(jobId)
    if (moves || cascaded.length) {
      await tellSuccessor(client, jobId, proposalId, {
        moves,
        summary: proposal.summary,
        replaced,
        cascaded,
        context: revisedBy,
      })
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
        changes: [...replaced, ...(await staleChanges(client, ids, 'source_superseded'))],
      },
      revisedBy,
    )
  }
  await requestSearch(client, { batchId: snapshot.id, lotId, ...request })
  return 'searching'
}

/** The lot's Research and Images jobs whose current session has had a turn and isn't over. */
async function successorsThatRan(client: PoolClient, batchId: string, lotId: string) {
  const jobs: string[] = []
  for (const stage of SUCCESSOR_STAGES) {
    const [job] = await lockLotStageJobSession(client, batchId, lotId, stage)
    const over = !job || (ENDED_STATES as readonly string[]).includes(job.attemptState)
    if (!over && (job.turnCount ?? 0n) > 0n) {
      jobs.push(job.id)
    }
  }
  return jobs
}

/**
 * The search Examine's new identity asks for. An operator's correction stands over it while the
 * draft keeps the identifiers they confirmed, or the lot is on an existing Part. Identifiers the
 * draft already had become a correction when this identity says otherwise.
 */
async function leadSearch(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  proposalId: string,
) {
  const lot = snapshot.lots.find((item) => item.id === lotId)
  const row = await lockMatch(client, lotId)
  if (lot && row && (await correctionStands(client, snapshot, lot, row))) {
    const next = await correctedIdentity(client, snapshot, lot, row)
    const { identity, keys, coreKeys, operatorKeys } = next
    return { identity, keys, coreKeys, operatorKeys, reason: 'operator' as const }
  }
  const examined = { kind: 'examine' as const, proposal_id: proposalId }
  if (!lot) {
    return {
      identity: examined,
      ...(await searchKeysOf(client, examined)),
      reason: 'examine' as const,
    }
  }
  const next = await examineSearch(client, snapshot, lot, examined)
  const reason = next.identity.kind === 'examine' ? ('examine' as const) : ('operator' as const)
  return { ...next, reason }
}

/**
 * Tells a session that has worked on the lot that Examine published another identity for it, and
 * which of its outputs that makes stale: all of them when the lot's identity says something else
 * now (`moves`), otherwise those that cited the identity it replaced (`cascaded`).
 */
async function tellSuccessor(
  client: PoolClient,
  jobId: string,
  proposalId: string,
  told: {
    moves: boolean
    summary: string
    /** The new identity, and the earlier ones it retired. */
    replaced: readonly RevisionChangeDto[]
    cascaded: readonly string[]
    context: RevisionContext
  },
) {
  const fresh = told.moves
    ? (await selectFreshJobProposals(client, jobId, client)).map((row) => row.id)
    : []
  if (fresh.length) {
    await insertSuccessorStale(
      client,
      fresh.map((id) => ({ proposalId: id, reason: 'source_superseded' as const })),
    )
  }
  const effect = told.moves
    ? 'What this session published for the lot rests on the earlier identity.'
    : 'The lot has the same identifiers as before, but what is listed here cited the identity it replaces.'
  await notifyRevision(
    client,
    jobId,
    `identity:${proposalId}`,
    {
      fields: ['identity'],
      reason: `Examine revised the lot's identity: ${told.summary} ${effect} The lot stays in this session and waits while Match checks it; you are then told what to decide.`,
      changes: [
        ...told.replaced,
        ...(await staleChanges(client, [...told.cascaded, ...fresh], 'source_superseded')),
      ],
    },
    told.context,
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
 * Every current proposal that rests on the identities given, at any depth through
 * `proposal` sources, the identities included: what retiring them makes stale.
 */
export async function builtOn(client: PoolClient, ids: readonly string[]) {
  if (!ids.length) {
    return []
  }
  const rows = await selectProposalsBuiltOn(client, ids)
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
 * The lot's stable identity: the lead's latest identity proposal about the lot relying on its
 * current observation set (`reliedObservationSet`'s rule) that hasn't gone stale. None for a lot
 * Examine hasn't identified.
 */
export async function stableIdentityOf(client: PoolClient, batchId: string, lotId: string) {
  const rows = await selectStableLotIdentity(client, batchId, lotId)
  return rows.rows.map((row) => row.id)
}

/**
 * The lot's stable identity, when its value is these bytes and it is current. A stale amendment
 * merged into it doesn't count: Match drops that one alone and tells the sessions, while storing
 * the identity again would drop every amendment.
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
  return (await pinnedIdentityCurrent(client, [stable])) ? stable : undefined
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
 * A successor's claim's backstop behind every stale-row write: a broken basis found under the lot's
 * identity is made stale, with what was built on it, and the session that published it is told,
 * once, whichever claim finds it first. Returns whether this one did, so the caller publishes.
 */
export async function repairLotIdentity(client: PoolClient, lotId: string): Promise<boolean> {
  const sources = await identitySources(client, lotId)
  if (await pinnedIdentityCurrent(client, sources)) {
    return false
  }
  const broken = await brokenBases(client, sources)
  if (!broken.length) {
    return false
  }
  // One repair per batch at a time, so claims staling related identities never wait on each other.
  await advisoryLockIdentityBasis(client, broken[0])
  const written = await insertBrokenPinsStale(client, broken, 'source_superseded')
  const fresh = written.rows.map((row) => row.id)
  if (!fresh.length) {
    return false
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
  for (const batchId of new Set(owners.rows.map((owner) => owner.batch_id))) {
    await holdStoppedLots(client, batchId)
  }
  return true
}

/** Whether Review retired the lot, so no session works on it again. */
export async function lotRetired(client: PoolClient, lotId: string) {
  const rows = await lotRetirement(client, lotId)
  return Boolean(rows.rowCount)
}
