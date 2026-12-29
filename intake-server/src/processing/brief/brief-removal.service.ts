import { removedBatchVersions } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import type { BriefEntryDto, ResearchIdentityV1Dto } from '@invimport/contracts'
import { removedEvidenceAndNotes } from '#/media/removal/removal.service.ts'
import {
  selectObservationsOnRemovedMedia,
  selectProposalsOnSetsHolding,
} from '#/processing/inputs.repository.ts'
import { unseal } from '#/processing/model.ts'
import { selectProposalsWithStale } from '#/processing/proposals.repository.ts'

/** What of the batch's removed evidence an entry may name: items, versions, notes, observations. */
async function removedMedia(client: PoolClient, batchId: string) {
  const { evidence, notes } = await removedEvidenceAndNotes(client, batchId)
  if (!evidence.size) {
    return null
  }
  const versions = await removedBatchVersions(client, batchId)
  const observations = await selectObservationsOnRemovedMedia(client, batchId)
  return {
    evidence,
    notes,
    versions: new Set(versions.rows.map((row) => row.id)),
    observations: new Set(observations.rows.map((row) => row.id)),
  }
}

type Removed = NonNullable<Awaited<ReturnType<typeof removedMedia>>>

/** Whether a value names any removed item, version, note or observation anywhere within it. */
function namesRemoved(value: unknown, removed: Removed) {
  const ids = JSON.stringify(value).match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
  )
  return (ids ?? []).some(
    (id) =>
      removed.evidence.has(id) ||
      removed.versions.has(id) ||
      removed.notes.has(id) ||
      removed.observations.has(id),
  )
}

/** An observation without its links to observations on removed evidence. */
function withoutRemovedLinks(
  observation: Extract<BriefEntryDto, { kind: 'observation' }>['observation'],
  removed: Removed,
) {
  const { same_item_as: sameItem, ...rest } = observation
  return {
    ...rest,
    ...(sameItem !== undefined && !removed.observations.has(sameItem)
      ? { same_item_as: sameItem }
      : {}),
    supersedes_observation_id:
      observation.supersedes_observation_id !== null &&
      removed.observations.has(observation.supersedes_observation_id)
        ? null
        : observation.supersedes_observation_id,
  }
}

/** The agents' outputs an entry gives: the one it holds, or those a lot's values are from. */
function outputsOf(entry: BriefEntryDto): string[] {
  if (entry.kind === 'identity' || entry.kind === 'facts' || entry.kind === 'dropped_amendment') {
    return [entry.proposal_id]
  }
  return entry.kind === 'values'
    ? entry.values.flatMap(({ from }) => (from?.kind === 'agent' ? [from.proposal_id] : []))
    : []
}

/** These outputs and every one they rely on, at any depth, each with those it names itself. */
async function withRelied(client: PoolClient, ids: readonly string[]) {
  const outputs = new Map<string, { value: unknown; relied: string[] }>()
  let next = [...new Set(ids)]
  while (next.length) {
    const rows = await selectProposalsWithStale(client, next)
    for (const row of rows.rows) {
      const value = unseal(row.value_bytes, row.value_digest) as Pick<
        ResearchIdentityV1Dto,
        'relies_on'
      >
      const relied = value.relies_on.sources.flatMap((source) =>
        source.kind === 'proposal' ? [source.proposal_id] : [],
      )
      outputs.set(row.id, { value, relied })
    }
    const named = rows.rows.flatMap((row) => outputs.get(row.id)!.relied)
    next = [...new Set(named)].filter((id) => !outputs.has(id))
  }
  return outputs
}

/**
 * Of these outputs, those citing or relying on removed evidence: by name, through a lot's set of
 * observations, or through an output they rely on.
 */
async function outputsOnRemoved(
  client: PoolClient,
  ids: readonly string[],
  removed: Removed,
): Promise<ReadonlySet<string>> {
  const outputs = await withRelied(client, ids)
  if (!outputs.size) {
    return new Set()
  }
  const holding = await selectProposalsOnSetsHolding(
    client,
    [...outputs.keys()],
    [...removed.observations],
  )
  const onRemoved = new Set(holding.rows.map((row) => row.id))
  for (const [id, { value }] of outputs) {
    if (namesRemoved(value, removed)) {
      onRemoved.add(id)
    }
  }
  // What relies on one of them does too, until a pass adds none.
  let found = -1
  while (found !== onRemoved.size) {
    found = onRemoved.size
    for (const [id, { relied }] of outputs) {
      if (relied.some((other) => onRemoved.has(other))) {
        onRemoved.add(id)
      }
    }
  }
  return onRemoved
}

/** Of these outputs of the batch, those resting on evidence since removed. */
export async function restingOnRemoved(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const removed = await removedMedia(client, batchId)
  return removed ? outputsOnRemoved(client, ids, removed) : new Set()
}

/** The entry as it may still be delivered, or null when it is about removed evidence. */
function deliverable(
  entry: BriefEntryDto,
  removed: Removed,
  onRemoved: ReadonlySet<string>,
): BriefEntryDto | null {
  switch (entry.kind) {
    case 'evidence':
      return removed.evidence.has(entry.evidence_id) || removed.versions.has(entry.version_id)
        ? null
        : entry
    case 'observation':
      return removed.versions.has(entry.observation.evidence_version_id)
        ? null
        : { ...entry, observation: withoutRemovedLinks(entry.observation, removed) }
    case 'keep_out':
      return removed.versions.has(entry.evidence_version_id) ? null : entry
    case 'note':
      return (entry.evidence_id !== null && removed.evidence.has(entry.evidence_id)) ||
        removed.notes.has(entry.note_id)
        ? null
        : entry
    case 'correction':
      return removed.observations.has(entry.observation_id) ? null : entry
    case 'identity':
    case 'facts':
    case 'values':
      // An output resting on removed evidence is withheld whole, and so are the values from it.
      return outputsOf(entry).some((id) => onRemoved.has(id)) ? null : entry
    case 'dropped_amendment':
      // Its session is still told what it lost, without what the evidence said.
      return outputsOf(entry).some((id) => onRemoved.has(id)) ? { ...entry, proposal: null } : entry
    case 'lot':
      return {
        ...entry,
        observation_ids: entry.observation_ids.filter((id) => !removed.observations.has(id)),
        suggested_observation_ids: entry.suggested_observation_ids.filter(
          (id) => !removed.observations.has(id),
        ),
        reexamine_reasons: entry.reexamine_reasons.filter(
          (reason) => !removed.observations.has(reason.observation_id),
        ),
      }
    case 'answer':
    case 'batch':
    case 'instruction':
    case 'lot_edit':
    case 'part':
    case 'question':
    case 'setting_note':
    case 'step_guidance':
    case 'vocabulary':
    case 'match':
      return entry
  }
}

/**
 * A brief's entries without what concerns evidence removed since they were assembled: its
 * evidence, observations and their corrections, notes, keep-out regions, pinned identities and lot
 * values that cite or rely on it, what a dropped amendment on it said, and its observations in lot
 * entries. A sealed brief keeps its bytes; this is applied wherever entries reach a session, as
 * nothing of removed evidence may.
 */
export async function withoutRemovedMedia(
  client: PoolClient,
  batchId: string,
  entries: readonly BriefEntryDto[],
): Promise<BriefEntryDto[]> {
  const removed = await removedMedia(client, batchId)
  if (!removed) {
    return [...entries]
  }
  const onRemoved = await outputsOnRemoved(client, entries.flatMap(outputsOf), removed)
  return entries.flatMap((entry) => {
    const kept = deliverable(entry, removed, onRemoved)
    // Whatever still names removed evidence after that isn't delivered at all.
    return kept && !namesRemoved(kept, removed) ? [kept] : []
  })
}
