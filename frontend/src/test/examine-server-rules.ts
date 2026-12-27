import { createHash } from 'node:crypto'

import type {
  ExamineFactsV1Dto,
  ExamineIdentityV2Dto,
  ValueSourceReferenceDto,
} from '@invimport/contracts'

type Examine = ExamineIdentityV2Dto | ExamineFactsV1Dto
type Reliance = Examine['relies_on']['sources'][number]

/** What of a batch the server checks an Examine record against. */
export type ExamineBatch = {
  notes: readonly { id: string; text: string }[]
  lots: readonly { id: string; observation_set_version?: string }[]
  /** The schema of each proposal a record may rely on, by id. */
  proposals: ReadonlyMap<string, string>
  evidence_observations?: readonly {
    id: string
    revision: string
    status: string
    lot_id: string | null
  }[]
}

function references(value: Examine): ValueSourceReferenceDto[] {
  if (value.schema_version === 'examine-identity/2') {
    return [
      ...value.candidates.flatMap((candidate) => candidate.sources),
      ...(value.maker?.sources ?? []),
      ...(value.nsn?.sources ?? []),
    ]
  }
  return (['quantity', 'packaging', 'date_code', 'condition', 'nos_signals'] as const).flatMap(
    (name) => {
      const fact = value[name]
      if (!fact || !('value' in fact)) {
        return []
      }
      return [
        ...(fact.sources ?? []),
        ...(fact.alternatives ?? []).flatMap((other) => other.sources),
      ]
    },
  )
}

function relied(reference: ValueSourceReferenceDto, sources: readonly Reliance[]) {
  return sources.some((entry) => {
    switch (reference.kind) {
      case 'evidence_observation':
        return (
          entry.kind === 'evidence_observation' &&
          entry.evidence_observation_id === reference.evidence_observation_id
        )
      case 'media_version':
        return entry.kind === 'media_version' && entry.version_id === reference.version_id
      case 'note':
        return entry.kind === 'note' && entry.note_id === reference.note_id
      case 'inbox_item':
        return entry.kind === 'inbox_item' && entry.inbox_item_id === reference.inbox_item_id
    }
  })
}

/**
 * Why the intake server would refuse this Examine record from a `/7` session of this batch; empty
 * when it takes it. Media versions are not checked: the batch carries no media.
 */
export function examineRefusals(value: Examine, batch: ExamineBatch): string[] {
  const refusals: string[] = []
  const { fields, sources } = value.relies_on
  const facts = value.schema_version === 'examine-facts/1'
  const ownSet = sources.some(
    (source) => source.kind === 'observation_set' && source.lot_id === value.subject_id,
  )

  // refuseExamineReliance, intake-server/src/agents/tools/handlers.service.ts.
  if (facts && (fields.length !== 1 || fields[0] !== 'quantity')) {
    refusals.push('facts rely on quantity alone')
  }
  if (!facts && fields.includes('quantity')) {
    refusals.push('an identity does not rely on quantity')
  }
  if (facts && sources.some((source) => source.kind === 'proposal')) {
    refusals.push('facts rest on evidence, not a proposal')
  }
  if (
    facts &&
    sources.some(
      (source) => source.kind === 'observation_set' && source.lot_id !== value.subject_id,
    )
  ) {
    refusals.push('facts cite only their own lot’s observation set')
  }
  if (
    !facts &&
    sources.some(
      (source) =>
        source.kind === 'proposal' && batch.proposals.get(source.proposal_id) === 'examine-facts/1',
    )
  ) {
    refusals.push('an identity does not rest on the lot’s facts')
  }
  // requireOwnObservationSet and reliedObservationSet (processing/stable-identity.service.ts).
  if (facts && !ownSet) {
    refusals.push('facts rely on their lot’s observation set')
  }
  if (!facts) {
    const named =
      value.candidates.length > 0 ||
      [value.maker, value.nsn, value.undetermined, value.match_notes].some(
        (item) => item !== undefined,
      )
    if ((named || fields.includes('identity')) && !(ownSet && fields.includes('identity'))) {
      refusals.push('an identity relies on identity and its lot’s observation set')
    }
  }
  // refuseExamineReliance's activeNamedMembers and requireCurrentReliance's changedObservation.
  for (const source of sources) {
    if (source.kind !== 'evidence_observation') {
      continue
    }
    const row = batch.evidence_observations?.find(
      (item) => item.id === source.evidence_observation_id,
    )
    if (!row || row.status !== 'active' || row.lot_id !== value.subject_id) {
      refusals.push(`observation ${source.evidence_observation_id} is not an active one of the lot`)
    } else if (row.revision !== source.revision) {
      refusals.push(
        `observation ${source.evidence_observation_id} is not at revision ${source.revision}`,
      )
    }
  }
  // requireOwnMarkings (agents/tools/handlers.service.ts): a marking names an active observation of the lot.
  if (value.schema_version === 'examine-identity/2') {
    for (const marking of value.markings) {
      const row = batch.evidence_observations?.find((item) => item.id === marking.observation_id)
      if (!row || row.status !== 'active' || row.lot_id !== value.subject_id) {
        refusals.push(`a marking names observation ${marking.observation_id} outside the lot`)
      }
    }
  }
  // requireCurrentReliance's selectMovedLot: a relied observation set is its lot's current one.
  for (const source of sources) {
    if (source.kind !== 'observation_set') {
      continue
    }
    const current = batch.lots.find((lot) => lot.id === source.lot_id)?.observation_set_version
    if (current !== source.version) {
      refusals.push(`lot ${source.lot_id}'s observation set is not at version ${source.version}`)
    }
  }
  // requireDeliveredSources over proposalCitations (processing/provenance.ts): a cited note is the
  // batch's at the digest cited, at the top level, in reliance, or in an identity's match notes.
  const matchNotes =
    value.schema_version === 'examine-identity/2'
      ? (value.match_notes ?? []).flatMap((note) => note.sources ?? [])
      : []
  for (const source of [...value.sources, ...sources, ...matchNotes]) {
    if (source.kind !== 'note') {
      continue
    }
    const note = batch.notes.find((item) => item.id === source.note_id)
    if (!note) {
      refusals.push(`note ${source.note_id} is not in the batch`)
    } else if (
      createHash('sha256').update(note.text, 'utf8').digest('hex') !== source.text_sha256
    ) {
      refusals.push(`note ${source.note_id} has changed since it was cited`)
    }
  }
  // refuseUnreliedReferences.
  if (references(value).some((reference) => !relied(reference, sources))) {
    refusals.push('a value names a source it does not rely on')
  }
  return refusals
}
