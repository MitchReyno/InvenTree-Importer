import type { ReactNode } from 'react'
import type {
  SessionHistoryDetailsDto,
  SessionHistoryEntryDto,
  SessionHistoryLinkDto,
  MediaKinds,
  RecordSourceEntryDto,
} from '@invimport/contracts'
import { VALUE_FIELD_WORDS } from '@invimport/contracts'
import {
  Button,
  KeyValue,
  Small,
  UndeterminedValue,
  ValueChip,
  type KeyValueRow,
} from '#/components/ui'
import { ObservationSource } from '#/components/operator/ObservationSource'
import { knownObservation, sourcesCount } from '#/operator/value-evidence'
import { examineFields, type ExamineField } from '#/processing/examine-fields'
import { keptWords } from '#/processing/kept-output'
import { researchFields } from '#/processing/research-fields'
import { DetailLabel, DetailList } from './history-styles'
import { HistoryLink, type HistoryContext } from './history/HistoryLink'
import { ProcessingSources } from './ProcessingSources'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'proposal' }>
/** What names a proposal's sources: its entry's links and the observations it relies on. */
type Naming = {
  links: readonly SessionHistoryLinkDto[]
  /** Absent before read level 4. */
  observations?: ReturnType<typeof knownObservation>[]
  context: HistoryContext
}
type Reliance = Details['proposal']['relies_on']['sources'][number]
const CURRENTNESS = {
  current: 'Current',
  provisional: 'Provisional until you answer the questions it relies on',
  stale: 'Stale',
}

const RELIANCE_WORDS: Record<Reliance['kind'], string> = {
  note: 'a note',
  media_version: 'a photo',
  evidence_observation: 'an observation',
  observation_set: 'the lot’s observations',
  inbox_item: 'one of your inputs',
  proposal: 'another proposal',
}

/** An observation by its reading, a photo or note by the entry's own link, or else in words. */
function sourceView(source: Reliance, { links, observations, context }: Naming) {
  if (source.kind === 'evidence_observation' && observations) {
    return (
      <ObservationSource
        known={{ batchId: context.batchId, observations }}
        observationId={source.evidence_observation_id}
        revision={source.revision}
      />
    )
  }
  const link = links.find(
    (candidate) =>
      (source.kind === 'media_version' &&
        candidate.kind === 'capture_evidence' &&
        candidate.version_id === source.version_id) ||
      (source.kind === 'note' && candidate.kind === 'note' && candidate.note_id === source.note_id),
  )
  return link ? <HistoryLink link={link} context={context} /> : RELIANCE_WORDS[source.kind]
}

function sourceList(sources: readonly Reliance[], naming: Naming): ReactNode {
  return (
    <DetailList>
      {sources.map((source, index) => (
        <li key={index}>{sourceView(source, naming)}</li>
      ))}
    </DetailList>
  )
}

/** A value's source as the history entry names it. */
function entrySource(entry: RecordSourceEntryDto, naming: Naming): ReactNode {
  switch (entry.kind) {
    case 'photo':
    case 'document':
      return sourceView({ kind: 'media_version', version_id: entry.version_id } as Reliance, naming)
    case 'note':
      return sourceView({ kind: 'note', note_id: entry.note_id } as Reliance, naming)
    case 'observation':
      return sourceView({ ...entry, kind: 'evidence_observation' }, naming)
    case 'answer':
      return RELIANCE_WORDS.inbox_item
    case 'web_page':
      return (
        <HistoryLink
          link={{ kind: 'external_url', url: entry.url, label: entry.title ?? entry.url }}
          context={naming.context}
        />
      )
  }
}

/** A typed record's value with a compact chip; a field it could not determine with its reason. */
function typedRow(field: ExamineField, naming: Naming): KeyValueRow {
  if (field.kind === 'undetermined') {
    return {
      key: field.key,
      label: field.label,
      value: 'Could not determine',
      content: <UndeterminedValue field={field.label} why={field.why} />,
      state: 'plain',
    }
  }
  const { sources } = field

  const list = (entries: readonly RecordSourceEntryDto[]) =>
    entries.length
      ? entries.map((entry, index) => (
          <span key={index}>
            {index > 0 && ', '}
            {entrySource(entry, naming)}
          </span>
        ))
      : 'no sources'

  return {
    key: field.key,
    label: field.label,
    value: field.value,
    ...(field.note
      ? {
          content: (
            <>
              {field.value}
              <Small>{field.note}</Small>
            </>
          ),
        }
      : {}),
    state: 'plain',
    source: (
      <ValueChip
        compact
        field={field.label}
        value={field.value}
        confidence={field.confidence}
        sources={sourcesCount(sources)}
        why={field.why}
        sourceList={
          <DetailList aria-label="Sources">
            {sources.entries.map((entry, index) => (
              <li key={index}>{entrySource(entry, naming)}</li>
            ))}
          </DetailList>
        }
        conflicts={
          <DetailList aria-label="Values in conflict">
            <li>
              {field.value} · shown: {list(sources.entries)}
            </li>
            {sources.others.map((other) => (
              <li key={other.value}>
                {other.value} · the alternative:{' '}
                {list(other.from.flatMap((giver) => giver.sources))}
              </li>
            ))}
          </DetailList>
        }
      />
    ),
  }
}

/** The output a kept one came from: a way to its entry while the history shown holds it. */
function EarlierOutput({ id, context }: { id: string; context: HistoryContext }) {
  const entryId = context.outputEntry?.(id)
  return entryId && context.showEntry ? (
    <Button size="sm" variant="link" onClick={() => context.showEntry?.(entryId)}>
      an earlier output
    </Button>
  ) : (
    'an earlier output'
  )
}

/**
 * A proposal as retained: its summary and currentness, each structured value with a source chip
 * that lists its own sources, what it relies on, and its top-level sources (a web page among them
 * marked agent-reported).
 */
export function ProposalDetails({
  entry,
  details,
  context,
}: {
  entry: SessionHistoryEntryDto
  details: Details
  context: HistoryContext
}) {
  const { proposal, currentness } = details
  const naming: Naming = {
    links: entry.links,
    observations: details.cited_observations?.map(knownObservation),
    context,
  }

  // A photo or document's kind is not in the history; the compact chip shows only the count.
  const media: MediaKinds = new Map()
  const fields =
    examineFields(proposal, details.proposal_id, media) ??
    researchFields(proposal, details.proposal_id, media, details.category_check) ??
    []
  const rows = fields.map((field) => typedRow(field, naming))
  const { values } = proposal.relies_on

  return (
    <>
      <p>{proposal.summary}</p>
      <DetailLabel>{CURRENTNESS[currentness.state]}</DetailLabel>
      {details.kept_from && (
        <p>
          Kept from <EarlierOutput id={details.kept_from} context={context} /> {keptWords(details)}
        </p>
      )}
      {rows.length > 0 && <KeyValue rows={rows} />}
      {values && (
        <p>Used the lot’s {values.map(({ field }) => VALUE_FIELD_WORDS[field]).join(', ')}.</p>
      )}
      <p>Relies on {proposal.relies_on.fields.join(', ')}, from:</p>
      {sourceList(proposal.relies_on.sources, naming)}
      <ProcessingSources proposal={proposal} />
    </>
  )
}
