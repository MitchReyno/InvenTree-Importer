import type {
  ProcessingInputV6Dto,
  ProcessingRelianceDto,
  ValueSourceReferenceDto,
  RetainedSessionProposalDto,
  ResearchV1Dto,
  SessionProposalDto,
  ProcessingSourceDto,
  StageProposalDto,
  WebPageSourceDto,
} from '@invimport/contracts'
import { sha256 } from '#/db/authority.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { decodeMediaInputs, type MediaInputVersion } from '#/media/inputs.service.ts'
interface DeliveredEvidence {
  batchId: string
  notes: ProcessingInputV6Dto['notes']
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

/** Every source a session catalogue value cites, including choices, companies and alternatives. */
export function catalogueSources(proposal: Pick<SessionProposalDto, 'catalogue'>) {
  const catalogue = proposal.catalogue
  if (!catalogue) {
    return []
  }
  return [
    ...(catalogue.category?.sources ?? []),
    ...catalogue.parameters.flatMap((parameter) => [
      ...parameter.sources,
      ...(parameter.alternatives ?? []).flatMap((other) => other.sources),
    ]),
    ...(catalogue.manufacturer
      ? [...catalogue.manufacturer.sources, ...catalogue.manufacturer.company.sources]
      : []),
    ...(catalogue.supplier
      ? [...catalogue.supplier.sources, ...catalogue.supplier.company.sources]
      : []),
    ...(catalogue.description?.sources ?? []),
  ]
}

/** A source a proposal cites: delivered evidence or a note, or an agent-reported web page. */
export type ProposalCitation = ProcessingSourceDto | WebPageSourceDto

/** Every source a session proposal cites: its top-level sources and those of each value. */
export function proposalCitations(proposal: RetainedSessionProposalDto): ProposalCitation[] {
  if (
    proposal.schema_version === 'bench-intake-proposal/5' ||
    proposal.schema_version === 'bench-intake-proposal/6'
  ) {
    return [...proposal.sources, ...catalogueSources(proposal)]
  }
  return stageOutputSources(proposal)
}

/** Every source a typed stage output cites, at the top level and in each of its values. */
function stageOutputSources(proposal: StageProposalDto): ProposalCitation[] {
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
  ]
}

type ExamineValuesDto = Extract<
  RetainedSessionProposalDto,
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
export function valueSourceEntries(
  proposal: RetainedSessionProposalDto,
): ProcessingRelianceDto['sources'] {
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
