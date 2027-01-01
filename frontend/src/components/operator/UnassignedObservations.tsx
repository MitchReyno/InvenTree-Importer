import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import { shownRegion, type CaptureEditDto, type CaptureSnapshotDto } from '@invimport/contracts'
import { observationImage } from '#/media/images'
import {
  HelpButton,
  Small,
  Subheading,
  Button,
  RegionChip,
  REGION_CHIP_HEIGHT,
} from '#/components/ui'
import { Field } from '#/forms'
import { ObservationMove } from './ObservationMove'
import { observationNames } from './observation-names'
import { SameItemNote } from './SameItemNote'
import { markedWith } from '#/operator/same-item'
import type { CaptureEdit } from '#/capture/types'

type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]

interface Props {
  batch: CaptureSnapshotDto
  edit?: CaptureEdit
  disabled: boolean
}

/**
 * Observations in no lot, with the lead session's suggestions for them: lots it would add them
 * to, and revisions of the ones the operator edited. Each decision is the operator's own edit.
 */
export function UnassignedObservations({ batch, edit, disabled }: Props) {
  const observations = batch.evidence_observations
  const lots = new Map(batch.lots.filter((lot) => !lot.retired).map((lot) => [lot.id, lot.label]))
  // Also those left on a lot the operator split, merged or retired.
  const unassigned = observations.filter(
    (o) => o.status === 'active' && (o.lot_id === null || !lots.has(o.lot_id)),
  )
  if (!unassigned.length) {
    return null
  }

  const names = observationNames(observations)

  const describe = (o: Observation) => names.get(o.id) ?? 'unread item'

  const marks = (observation: Observation) =>
    markedWith(observations, observation.id).map((id) => names.get(id) ?? 'unread item')

  const decide = (change: Extract<CaptureEditDto['change'], { kind: 'observation_suggestion' }>) =>
    void edit?.(change)

  return (
    <section aria-label="Unassigned observations">
      <TitleRow>
        <Subheading>Unassigned observations</Subheading>
        <HelpButton
          label="About unassigned observations"
          explanation="Items you or the Examine agent recorded that are not in any current lot."
        />
      </TitleRow>
      <List>
        {unassigned.map((observation) => {
          const revisions = observations.filter(
            (o) => o.status === 'suggested' && o.supersedes_observation_id === observation.id,
          )
          const targets = observation.suggested_lot_ids.filter((id) => lots.has(id))
          return (
            <li key={observation.id}>
              {observation.region.kind === 'pixels' && (
                <RegionChip
                  image={observationImage(
                    batch.id,
                    { ...observation, region: observation.region },
                    'thumbnail',
                  )}
                  alt={`Region: ${describe(observation)}`}
                  height={REGION_CHIP_HEIGHT.review}
                />
              )}
              <span>{describe(observation)}</span>
              <SameItemNote others={marks(observation)}>
                {(describedBy) => (
                  <>
                    <ObservationMove
                      batch={batch}
                      observationId={observation.id}
                      lotId={null}
                      name={describe(observation)}
                      edit={edit}
                      disabled={disabled}
                      describedBy={describedBy}
                    />
                    {targets.map((lotId) => (
                      <Field key={lotId}>
                        <Button
                          type="button"
                          aria-label={`Add ${describe(observation)} to ${lots.get(lotId)}`}
                          aria-describedby={describedBy}
                          disabled={disabled || !edit}
                          onClick={() =>
                            decide({
                              kind: 'observation_suggestion',
                              observation_id: observation.id,
                              lot_id: lotId,
                              decision: 'accept',
                              shown: shownRegion(observations, observation.id)!,
                            })
                          }
                        >
                          Add to {lots.get(lotId)}
                        </Button>
                        <Button
                          type="button"
                          aria-label={`Dismiss ${describe(observation)} for ${lots.get(lotId)}`}
                          disabled={disabled || !edit}
                          onClick={() =>
                            decide({
                              kind: 'observation_suggestion',
                              observation_id: observation.id,
                              lot_id: lotId,
                              decision: 'dismiss',
                            })
                          }
                        >
                          Dismiss
                        </Button>
                      </Field>
                    ))}
                  </>
                )}
              </SameItemNote>
              {revisions.map((revision) => (
                <Field key={revision.id}>
                  <Small>Suggested revision: {describe(revision)}</Small>
                  <Button
                    type="button"
                    aria-label={`Use the suggested revision: ${describe(revision)}`}
                    disabled={disabled || !edit}
                    onClick={() =>
                      decide({
                        kind: 'observation_suggestion',
                        observation_id: revision.id,
                        decision: 'accept',
                      })
                    }
                  >
                    Use this revision
                  </Button>
                  <Button
                    type="button"
                    aria-label={`Dismiss the suggested revision: ${describe(revision)}`}
                    disabled={disabled || !edit}
                    onClick={() =>
                      decide({
                        kind: 'observation_suggestion',
                        observation_id: revision.id,
                        decision: 'dismiss',
                      })
                    }
                  >
                    Dismiss
                  </Button>
                </Field>
              ))}
            </li>
          )
        })}
      </List>
    </section>
  )
}

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  margin-bottom: ${space[5]};
  ${Subheading} {
    margin: 0;
  }
`

const List = styled.ul`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: ${space[4]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[4]};
    /* A name made from a reading's text can hold a long unbroken run. */
    overflow-wrap: anywhere;
  }
`
