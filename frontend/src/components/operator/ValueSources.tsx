import styled from 'styled-components'
import type { RecordSourceEntryDto, RecordSourcesDto } from '@invimport/contracts'
import { PhotoStage } from '#/components/ui'
import { WebPageLink } from '#/components/processing/WebPageLink'
import { observationCrop } from '#/media/types'
import { batchHref } from '#/navigation/batch-route'
import type { KnownSources } from '#/operator/value-evidence'
import { STEP_LABELS } from '#/records/model'
import { color, radius, space, type } from '#/theme/generated/tokens'

const stepLabel = (step: string) => STEP_LABELS[step] ?? step

type EntryProps = { known: KnownSources; entry: RecordSourceEntryDto }

/** One source: its kind, then what it is, linked to where the operator can see it. */
function SourceEntry({ known, entry }: EntryProps) {
  switch (entry.kind) {
    case 'observation': {
      const observation = known.observations.find(
        (item) => item.id === entry.evidence_observation_id,
      )
      // A reading corrected or moved since it was cited is not what the value relied on.
      const changed = observation && observation.revision !== entry.revision
      return (
        <Item>
          <Kind>Observation</Kind>
          {observation && changed ? (
            <Observed>
              <Gone>Changed since; now reads</Gone>
              <a href={batchHref(known.batchId, { tab: 'processing', step: 'examine' })}>
                {observation.words}
              </a>
            </Observed>
          ) : observation ? (
            <Observed>
              {observation.crop && (
                <Crop>
                  <PhotoStage
                    image={{ src: observationCrop(known.batchId, observation.id) }}
                    alt={`Crop of the observation: ${observation.words}`}
                    fit="contain"
                  />
                </Crop>
              )}
              <a href={batchHref(known.batchId, { tab: 'processing', step: 'examine' })}>
                {observation.words}
              </a>
            </Observed>
          ) : (
            <Gone>No longer in the batch</Gone>
          )}
        </Item>
      )
    }
    // TODO(#1110): two versions of one file read alike and open the same file.
    case 'photo':
    case 'document':
      return (
        <Item>
          <Kind>{entry.kind === 'photo' ? 'Photo' : 'Document'}</Kind>
          <a href={batchHref(known.batchId, { tab: 'capture', photoId: entry.evidence_id })}>
            Open in Capture
          </a>
        </Item>
      )
    case 'note': {
      const note = known.notes.find((item) => item.id === entry.note_id)
      return (
        <Item>
          <Kind>Note</Kind>
          {note ? (
            <a href={batchHref(known.batchId, { tab: 'capture' })}>{note.text}</a>
          ) : (
            <Gone>No longer in the batch</Gone>
          )}
        </Item>
      )
    }
    case 'answer':
      // An inbox item is any answer or reply the operator sent the session; no page shows one alone.
      return (
        <Item>
          <Kind>Answer</Kind>
          <span>Your answer or reply</span>
        </Item>
      )
    case 'web_page':
      return (
        <Item>
          <Kind>Web page</Kind>
          <span>
            <WebPageLink
              page={{
                kind: 'web_page',
                url: entry.url,
                ...(entry.title ? { title: entry.title } : {}),
              }}
            />
            <Muted> · agent-reported</Muted>
          </span>
        </Item>
      )
  }
}

/** A value's sources, each by kind and opening its evidence. */
export function SourceList({
  known,
  entries,
}: {
  known: KnownSources
  entries: readonly RecordSourceEntryDto[]
}) {
  return (
    <List aria-label="Sources">
      {entries.map((entry, index) => (
        <SourceEntry key={index} known={known} entry={entry} />
      ))}
    </List>
  )
}

type Other = RecordSourcesDto['others'][number]

/** Who gave a value: each step, and each step that offered it as an alternative. */
function givenBy(from: Other['from']) {
  const parts = from.map((given) =>
    given.alternative ? `${stepLabel(given.step)}’s alternative` : stepLabel(given.step),
  )
  const unique = [...new Set(parts)]

  return unique.length > 1
    ? `${unique.slice(0, -1).join(', ')}, and ${unique[unique.length - 1]}`
    : unique[0]
}

type ConflictListProps = {
  known: KnownSources
  /** The value the record shows, with the step that gave it and its sources. */
  shown: { value: string; step: string; entries: readonly RecordSourceEntryDto[] }
  others: readonly Other[]
}

/** Each different value in conflict once: the shown one first, then the others in order. */
export function ConflictList({ known, shown, others }: ConflictListProps) {
  return (
    <Conflicts>
      <Value>
        <h4>
          {shown.value} · shown, from {stepLabel(shown.step)}
        </h4>
        {shown.entries.length > 0 && <SourceList known={known} entries={shown.entries} />}
      </Value>
      {others.map((other) => (
        <Value key={other.value}>
          <h4>
            {other.value} · from {givenBy(other.from)}
          </h4>
          {other.from.some((given) => given.sources.length > 0) && (
            <SourceList known={known} entries={other.from.flatMap((given) => given.sources)} />
          )}
        </Value>
      ))}
    </Conflicts>
  )
}

const List = styled.ul`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Item = styled.li`
  display: grid;
  grid-template-columns: 86px minmax(0, 1fr);
  gap: ${space[3]};
  align-items: start;
  overflow-wrap: anywhere;
`

const Kind = styled.span`
  color: ${color.muted};
`

const Observed = styled.span`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  min-width: 0;
`

const Crop = styled.span`
  display: block;
  flex: none;
  width: 48px;
  height: 36px;
  overflow: hidden;
  border-radius: ${radius.sm};
  background: ${color.photoStage};
`

const Gone = styled.span`
  color: ${color.muted};
  font-style: italic;
`

const Muted = styled.span`
  color: ${color.muted};
`

const Conflicts = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[4]};
`

const Value = styled.section`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  padding-top: ${space[3]};
  border-top: 1px solid ${color.line};
  h4 {
    margin: 0;
    ${type.bodyStrong}
  }
`
