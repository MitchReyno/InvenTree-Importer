import styled from 'styled-components'
import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { EnlargeButton, PhotoStage, SourceChip } from '#/components/ui'
import { operatorReading, readingSource, readingWords } from '#/operator/value-evidence'
import { ReadingMark } from '#/components/operator/ReadingMark'
import { containSizes, observationImage } from '#/media/images'
import { space } from '#/theme/generated/tokens'
import { CropFallback } from './figures/CropFallback'
import { ENTRY_CROP, EntryCrop } from './history-styles'

type CurrentObservation = NonNullable<
  Extract<SessionHistoryDetailsDto, { kind: 'observation' }>['current']
>

/** An observation's crop, its reading with the source chip, and how many were visible. */
export function ObservationReading({
  observation,
  batchId,
}: {
  observation: CurrentObservation
  batchId: string
}) {
  const authored = { ...observation.authorship, ...observation }
  const { source, certainty, tone, why } = readingSource(authored)
  const reading = readingWords(observation.readings)
  const { region } = observation
  const alt = `Crop of the observation: ${reading}`
  return (
    <Observation>
      {region.kind === 'pixels' && (
        <EntryCrop>
          <EnlargeButton
            image={observationImage(batchId, { ...observation, region }, 'zoom')}
            alt={alt}
          >
            <PhotoStage
              image={observationImage(
                batchId,
                { ...observation, region },
                'card',
                containSizes(ENTRY_CROP, region),
              )}
              alt={alt}
              fit="contain"
              fallback={<CropFallback />}
            />
          </EnlargeButton>
        </EntryCrop>
      )}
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
