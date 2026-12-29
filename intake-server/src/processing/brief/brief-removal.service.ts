import { removedBatchVersions } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import type { BriefEntryDto } from '@invimport/contracts'
import { removedEvidenceAndNotes } from '#/media/removal/removal.service.ts'
import { staleAmendments } from '#/processing/match/amendment-currentness.service.ts'
import {
  selectProposalsOnPastSets,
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

/** What an output names as a source, anywhere in its value. */
function sourcesIn(value: unknown): Record<string, unknown>[] {
  if (typeof value !== 'object' || value === null) {
    return []
  }
  const within = Object.values(value).flatMap(sourcesIn)
  return 'kind' in value ? [value as Record<string, unknown>, ...within] : within
}

/** These outputs and every one they name as a source, at any depth, each with those it names. */
async function withRelied(client: PoolClient, ids: readonly string[]) {
  const outputs = new Map<string, { value: unknown; relied: string[]; message: boolean }>()
  let next = [...new Set(ids)]
  while (next.length) {
    const rows = await selectProposalsWithStale(client, next)
    for (const row of rows.rows) {
      const value = unseal(row.value_bytes, row.value_digest)
      const sources = sourcesIn(value)
      outputs.set(row.id, {
        value,
        relied: sources
          .filter((source) => source.kind === 'proposal')
          .map((source) => String(source.proposal_id)),
        message: sources.some((source) => source.kind === 'inbox_item'),
      })
    }
    const named = rows.rows.flatMap((row) => outputs.get(row.id)!.relied)
    next = [...new Set(named)].filter((id) => !outputs.has(id))
  }
  return outputs
}

type Outputs = Awaited<ReturnType<typeof withRelied>>

/** These outputs and every one of `outputs` relying on them, at any depth. */
function withReliant(outputs: Outputs, found: Iterable<string>): ReadonlySet<string> {
  const all = new Set(found)
  let before = -1
  while (before !== all.size) {
    before = all.size
    for (const [id, { relied }] of outputs) {
      if (relied.some((other) => all.has(other))) {
        all.add(id)
      }
    }
  }
  return all
}

const idsOf = (rows: readonly { id: string }[]) => rows.map((row) => row.id)

interface OnRemoved {
  /** Citing or relying on removed evidence, by name or through a lot's set of observations. */
  deleted: ReadonlySet<string>
  /** Those of them sure to: they name it, or are an identity that kept it. A lot's set now isn't proof. */
  known: ReadonlySet<string>
  /**
   * Those that may: on a set of observations that has changed since, whose earlier members aren't
   * kept, in a batch where an observation's evidence was removed.
   */
  unchecked: ReadonlySet<string>
  /** Those citing a message its session was sent, which can repeat what evidence showed. */
  messages: ReadonlySet<string>
}

/** Which of these outputs rest on removed evidence, themselves or through one they rely on. */
async function outputsOnRemoved(
  client: PoolClient,
  ids: readonly string[],
  removed: Removed,
): Promise<OnRemoved> {
  const outputs = await withRelied(client, ids)
  if (!outputs.size) {
    return { deleted: new Set(), known: new Set(), unchecked: new Set(), messages: new Set() }
  }
  const all = [...outputs.keys()]
  const holding = await selectProposalsOnSetsHolding(client, all, [...removed.observations])
  const naming = all.filter((id) => namesRemoved(outputs.get(id)!.value, removed))
  // TODO(#1525): a set's earlier members aren't kept, so facts miss this and amendments guess.
  const past = removed.observations.size ? (await selectProposalsOnPastSets(client, all)).rows : []
  return {
    deleted: withReliant(outputs, [...naming, ...idsOf(holding.rows)]),
    known: withReliant(outputs, [...naming, ...idsOf(holding.rows.filter((row) => row.kept))]),
    unchecked: withReliant(outputs, idsOf(past)),
    messages: withReliant(
      outputs,
      all.filter((id) => outputs.get(id)!.message),
    ),
  }
}

/** Of these outputs of the batch, those known to rest on evidence since removed. */
export async function restingOnRemoved(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const removed = await removedMedia(client, batchId)
  return removed ? (await outputsOnRemoved(client, ids, removed)).known : new Set()
}

/**
 * Why what a stale amendment said is withheld, or null when it may be given: only once everything
 * behind it could be checked.
 */
function withholding(id: string, { deleted, known, unchecked, messages }: OnRemoved) {
  if (known.has(id)) {
    return 'evidence_deleted' as const
  }
  return deleted.has(id) || unchecked.has(id) || messages.has(id)
    ? ('evidence_unchecked' as const)
    : null
}

/** The pinned amendments that are stale and may rest on removed evidence, as a dropped one may. */
async function pinnedAndDropped(
  client: PoolClient,
  entries: readonly BriefEntryDto[],
  onRemoved: OnRemoved,
): Promise<ReadonlySet<string>> {
  const pinned = entries.flatMap((entry) =>
    entry.kind === 'identity' &&
    entry.proposal.schema_version === 'research-identity/1' &&
    withholding(entry.proposal_id, onRemoved) === 'evidence_unchecked'
      ? [entry.proposal_id]
      : [],
  )
  return new Set(await staleAmendments(client, pinned))
}

/** The entry as it may still be delivered, or null when it is about removed evidence. */
function deliverable(
  entry: BriefEntryDto,
  removed: Removed,
  onRemoved: OnRemoved & { dropped: ReadonlySet<string> },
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
      return onRemoved.deleted.has(entry.proposal_id) || onRemoved.dropped.has(entry.proposal_id)
        ? null
        : entry
    case 'facts':
    case 'values':
      // An output resting on removed evidence is withheld whole, and so are the values from it.
      return outputsOf(entry).some((id) => onRemoved.deleted.has(id)) ? null : entry
    case 'dropped_amendment': {
      // Its session is still told what it lost and why it isn't given what the amendment said.
      const withheld = withholding(entry.proposal_id, onRemoved)
      return withheld ? { ...entry, proposal: null, withheld } : entry
    }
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
  const dropped = await pinnedAndDropped(client, entries, onRemoved)
  return entries.flatMap((entry) => {
    const kept = deliverable(entry, removed, { ...onRemoved, dropped })
    // Whatever still names removed evidence after that isn't delivered at all.
    return kept && !namesRemoved(kept, removed) ? [kept] : []
  })
}
