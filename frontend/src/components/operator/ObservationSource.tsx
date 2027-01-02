import styled from 'styled-components'
import { EnlargeButton, Link, PhotoStage } from '#/components/ui'
import { containSizes, observationImage } from '#/media/images'
import { batchHref } from '#/navigation/batch-route'
import type { KnownSources } from '#/operator/value-evidence'
import { color, radius, space } from '#/theme/generated/tokens'

/** An observation a value cites: its crop and reading, linked to Examine where it is shown. */
export function ObservationSource({
  known,
  observationId,
  revision,
}: {
  known: Pick<KnownSources, 'batchId' | 'observations'>
  observationId: string
  /** The observation's revision when it was cited. */
  revision: string
}) {
  const observation = known.observations.find((item) => item.id === observationId)
  if (!observation) {
    return <Gone>No longer in the batch</Gone>
  }
  // A reading corrected or moved since it was cited is not what the value relied on.
  const changed = observation.revision !== revision
  return (
    <Observed>
      {changed && <Gone>Changed since; now reads</Gone>}
      {!changed && observation.crop && (
        <Crop>
          <EnlargeButton
            image={observationImage(known.batchId, observation.crop, 'zoom')}
            alt={`Crop of the observation: ${observation.words}`}
          >
            <PhotoStage
              image={observationImage(
                known.batchId,
                observation.crop,
                'thumbnail',
                containSizes(CROP, observation.crop.region),
              )}
              alt={`Crop of the observation: ${observation.words}`}
              fit="contain"
            />
          </EnlargeButton>
        </Crop>
      )}
      <Link href={batchHref(known.batchId, { tab: 'processing', step: 'examine' })}>
        {observation.words}
      </Link>
    </Observed>
  )
}

const CROP = { width: 48, height: 36 }

const Observed = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[3]};
  max-width: 100%;
`

const Crop = styled.span`
  display: block;
  flex: none;
  width: ${CROP.width}px;
  height: ${CROP.height}px;
  overflow: hidden;
  border-radius: ${radius.sm};
  background: ${color.photoStage};
`

const Gone = styled.span`
  color: ${color.muted};
  font-style: italic;
`
