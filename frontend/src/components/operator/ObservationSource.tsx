import styled from 'styled-components'
import { Link, PhotoStage } from '#/components/ui'
import { observationCrop } from '#/media/types'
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
          <PhotoStage
            image={{ src: observationCrop(known.batchId, observation.id) }}
            alt={`Crop of the observation: ${observation.words}`}
            fit="contain"
          />
        </Crop>
      )}
      <Link href={batchHref(known.batchId, { tab: 'processing', step: 'examine' })}>
        {observation.words}
      </Link>
    </Observed>
  )
}

const Observed = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[3]};
  max-width: 100%;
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
