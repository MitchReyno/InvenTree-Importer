import { removedBatchVersions } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import type { BriefEntryDto } from '@invimport/contracts'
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
  if (entry.kind === 'identity' || entry.kind === 'facts') {
    return [entry.proposal_id]
  }
  if (entry.kind === 'dropped_amendment') {
    // With the outputs it relies on, such as Examine's identity, whose evidence is its own too.
    const relied = entry.proposal?.relies_on.sources ?? []
    return [
      entry.proposal_id,
      ...relied.flatMap((source) => (source.kind === 'proposal' ? [source.proposal_id] : [])),
    ]
  }
  return entry.kind === 'values'
    ? entry.values.flatMap(({ from }) => (from?.kind === 'agent' ? [from.proposal_id] : []))
    : []
}

/**
 * Of the outputs the entries give, those citing or relying on removed evidence, by name or through
 * a lot's set of observations.
 */
async function outputsOnRemoved(
  client: PoolClient,
  entries: readonly BriefEntryDto[],
  removed: Removed,
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(entries.flatMap(outputsOf))]
  if (!ids.length) {
    return new Set()
  }
  const outputs = await selectProposalsWithStale(client, ids)
  const holding = await selectProposalsOnSetsHolding(client, ids, [...removed.observations])
  return new Set([
    ...outputs.rows
      .filter((row) => namesRemoved(unseal(row.value_bytes, row.value_digest), removed))
      .map((row) => row.id),
    ...holding.rows.map((row) => row.id),
  ])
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
  const onRemoved = await outputsOnRemoved(client, entries, removed)
  return entries.flatMap((entry) => {
    const kept = deliverable(entry, removed, onRemoved)
    // Whatever still names removed evidence after that isn't delivered at all.
    return kept && !namesRemoved(kept, removed) ? [kept] : []
  })
}
