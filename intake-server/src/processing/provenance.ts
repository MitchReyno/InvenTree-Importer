import type {
  ProcessingInputV7Dto,
  ProcessingRelianceDto,
  ValueSourceReferenceDto,
  StageProposalDto,
  ResearchV1Dto,
  ProcessingSourceDto,
  WebPageSourceDto,
} from '@invimport/contracts'
import { sha256 } from '#/db/authority.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { decodeMediaInputs, type MediaInputVersion } from '#/media/inputs.service.ts'
import type { processingProposalLinks } from './schema.ts'

interface DeliveredEvidence {
  batchId: string
  notes: ProcessingInputV7Dto['notes']
  media: { manifest: string; sha256: string }
}

/**
 * Checks note and media citations against exactly what one input delivered. Notes must match
 * their text digest and media must match the pinned version; automation intent is never evidence.
 */
export function deliveredSourceCheck(
  delivered: DeliveredEvidence,
  extraVersions: readonly Pick<MediaInputVersion, 'versionId' | 'evidenceId' | 'digest'>[] = [],
) {
  const notesById = new Map(
    evidenceNotes(delivered.notes, delivered.batchId).map((note) => [note.id, note]),
  )
  const media = decodeMediaInputs(
    Buffer.from(delivered.media.manifest, 'utf8'),
    Buffer.from(delivered.media.sha256, 'hex'),
  )
  const versionsById = new Map(
    [...media.versions, ...extraVersions].map((version) => [version.versionId, version]),
  )
  return (source: ProcessingSourceDto): boolean => {
    if (source.kind === 'note') {
      const note = notesById.get(source.note_id)
      return Boolean(
        note && sha256(Buffer.from(note.text, 'utf8')).toString('hex') === source.text_sha256,
      )
    }
    const version = versionsById.get(source.version_id)
    return version?.evidenceId === source.evidence_id && version.digest === source.sha256
  }
}

/** A source a proposal cites: delivered evidence or a note, or an agent-reported web page. */
export type ProposalCitation = ProcessingSourceDto | WebPageSourceDto

/** Every source a proposal cites: its top-level sources and those of each value. */
export function proposalCitations(proposal: StageProposalDto): ProposalCitation[] {
  const fromNotes = (
    proposal.schema_version === 'images/1' || proposal.schema_version === 'examine-facts/1'
      ? []
      : (proposal.match_notes ?? [])
  ).flatMap((note) => note.sources ?? [])
  switch (proposal.schema_version) {
    // Examine's values name entries of its reliance, which the reliance checks cover.
    case 'examine-identity/2':
      return [...proposal.sources, ...fromNotes]
    case 'examine-facts/1':
      return [...proposal.sources]
    case 'research-identity/1':
      return [
        ...proposal.sources,
        ...(proposal.mpn_evidence?.sources ?? []),
        ...(proposal.manufacturer_evidence?.sources ?? []),
        ...(proposal.aliases ?? []).flatMap((alias) => alias.sources),
        ...(proposal.cross_references ?? []).flatMap((reference) => reference.sources),
        ...fromNotes,
      ]
    case 'research/1':
      return [...proposal.sources, ...researchValueSources(proposal), ...fromNotes]
    case 'images/1':
      return [...proposal.sources]
  }
}

/** The observations Examine's markings read, which its identity rests on. */
export function markedObservations(proposal: StageProposalDto) {
  if (proposal.schema_version !== 'examine-identity/2') {
    return []
  }
  return proposal.markings.map((marking) => ({
    kind: 'evidence_observation' as const,
    evidence_observation_id: marking.observation_id,
    revision: '1',
  }))
}

type LinkedSource = ProposalCitation | ProcessingRelianceDto['sources'][number]
type NamedSource = Pick<
  typeof processingProposalLinks.$inferInsert,
  'kind' | 'sourceId' | 'version'
>

/** The row a source names, or null for a web page, which nothing here holds. */
function namedSource(source: LinkedSource): NamedSource | null {
  switch (source.kind) {
    case 'web_page':
      return null
    case 'evidence_observation':
      return { kind: source.kind, sourceId: source.evidence_observation_id }
    case 'media_version':
      return { kind: source.kind, sourceId: source.version_id }
    case 'note':
      return { kind: source.kind, sourceId: source.note_id }
    case 'inbox_item':
      return { kind: source.kind, sourceId: source.inbox_item_id }
    case 'proposal':
      return { kind: source.kind, sourceId: source.proposal_id }
    case 'observation_set':
      return { kind: source.kind, sourceId: source.lot_id, version: BigInt(source.version) }
  }
}

/**
 * Every source a proposal names, once for each way it names it: relied on, cited or marked. An
 * Examine value's sources are references to what the proposal relies on, so they add none.
 */
export function proposalLinks(proposal: StageProposalDto) {
  const named = [
    ...proposal.relies_on.sources.map((source) => ({ relation: 'relied' as const, source })),
    ...proposalCitations(proposal).map((source) => ({ relation: 'cited' as const, source })),
    ...markedObservations(proposal).map((source) => ({ relation: 'marked' as const, source })),
  ]
  const links = new Map<string, NamedSource & { relation: 'relied' | 'cited' | 'marked' }>()
  for (const { relation, source } of named) {
    const link = namedSource(source)
    if (link) {
      links.set([relation, link.kind, link.sourceId, link.version ?? ''].join(' '), {
        relation,
        ...link,
      })
    }
  }
  return [...links.values()]
}

function researchValueSources(proposal: ResearchV1Dto) {
  const datasheet = proposal.datasheet
  return [
    ...(proposal.category?.sources ?? []),
    ...[proposal.name, proposal.type, proposal.description].flatMap((value) => [
      ...(value?.sources ?? []),
      ...(value?.alternatives ?? []).flatMap((other) => other.sources),
    ]),
    ...(proposal.manufacturer
      ? [
          ...proposal.manufacturer.sources,
          ...proposal.manufacturer.company.sources,
          ...(proposal.manufacturer.alternatives ?? []).flatMap((other) => other.sources),
        ]
      : []),
    ...(proposal.parameters ?? []).flatMap((parameter) => [
      ...parameter.sources,
      ...(parameter.alternatives ?? []).flatMap((other) => other.sources),
    ]),
    ...(datasheet ? [...datasheet.sources, ...(datasheet.version ? [datasheet.version] : [])] : []),
    ...(proposal.conflicts ?? []).flatMap((conflict) => conflict.sources),
    ...(proposal.tags ?? []).flatMap((tag) => tag.sources),
  ]
}

type ExamineValuesDto = Extract<
  StageProposalDto,
  { schema_version: 'examine-identity/2' | 'examine-facts/1' }
>

/** Every value source reference an Examine output gives, with its path. */
export function examineReferences(
  proposal: ExamineValuesDto,
): { reference: ValueSourceReferenceDto; path: string }[] {
  const at = (path: string, sources: readonly ValueSourceReferenceDto[] | undefined) =>
    (sources ?? []).map((reference, index) => ({
      reference,
      path: `/proposal/${path}/sources/${index}`,
    }))

  if (proposal.schema_version === 'examine-identity/2') {
    return [
      ...proposal.candidates.flatMap((candidate, index) =>
        at(`candidates/${index}`, candidate.sources),
      ),
      ...at('maker', proposal.maker?.sources),
      ...at('nsn', proposal.nsn?.sources),
    ]
  }
  return (['quantity', 'packaging', 'date_code', 'condition', 'nos_signals'] as const).flatMap(
    (field) => {
      const fact = proposal[field]
      if (!fact || !('value' in fact)) {
        return []
      }
      return [
        ...at(field, fact.sources),
        ...(fact.alternatives ?? []).flatMap((other, index) =>
          at(`${field}/alternatives/${index}`, other.sources),
        ),
      ]
    },
  )
}

/** Whether a value's source reference names an entry of the output's relied-on sources. */
export function referenceRelied(
  reference: ValueSourceReferenceDto,
  reliance: ProcessingRelianceDto['sources'],
): boolean {
  return reliance.some((entry) => {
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

/** The relied-on entries an Examine output's values name as their sources, each once. */
export function valueSourceEntries(proposal: StageProposalDto): ProcessingRelianceDto['sources'] {
  if (
    proposal.schema_version !== 'examine-identity/2' &&
    proposal.schema_version !== 'examine-facts/1'
  ) {
    return []
  }
  const references = examineReferences(proposal).map((item) => item.reference)
  return proposal.relies_on.sources.filter((entry) =>
    references.some((reference) => referenceRelied(reference, [entry])),
  )
}
