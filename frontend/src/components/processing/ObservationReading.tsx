import styled from 'styled-components'
import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { PhotoStage, SourceChip } from '#/components/ui'
import { operatorReading, readingSource, readingWords } from '#/operator/value-evidence'
import { ReadingMark } from '#/components/operator/ReadingMark'
import { observationCrop } from '#/media/types'
import { space } from '#/theme/generated/tokens'
import { CropFallback } from './figures/CropFallback'
import { EntryCrop } from './history-styles'

type CurrentObservation = NonNullable<
  Extract<SessionHistoryDetailsDto, { kind: 'observation' }>['current']
>

/** A server from before read level 4 names no author, and its entries read as Examine's. */
const BEFORE_AUTHORSHIP = { origin: 'agent' as const, operator_edited: false }

/** An observation's crop, its reading with the source chip, and how many were visible. */
export function ObservationReading({
  observation,
  batchId,
}: {
  observation: CurrentObservation
  batchId: string
}) {
  const authored = { ...(observation.authorship ?? BEFORE_AUTHORSHIP), ...observation }
  const { source, certainty, tone, why } = readingSource(authored)
  const reading = readingWords(observation.readings)
  return (
    <Observation>
      <EntryCrop>
        <PhotoStage
          image={{ src: observationCrop(batchId, observation.id) }}
          alt={`Crop of the observation: ${reading}`}
          fit="contain"
          fallback={<CropFallback />}
        />
      </EntryCrop>
      <span>
        {reading}{' '}
        <ReadingMark
          readings={observation.readings}
          operator={operatorReading(authored)}
          chip={
            <SourceChip
              source={source}
              certainty={certainty}
              tone={tone}
              value={reading}
              why={why}
            />
          }
        />
        {observation.visible_count !== null && ` · ${observation.visible_count} visible`}
      </span>
    </Observation>
  )
}

const Observation = styled.span`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  overflow-wrap: anywhere;
`
