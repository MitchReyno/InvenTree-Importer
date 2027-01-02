import type { ReactNode } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { observationImage } from '#/media/images'
import {
  HelpButton,
  Small,
  Subheading,
  Button,
  Pill,
  SourceChip,
  RegionChip,
  REGION_CHIP_HEIGHT,
} from '#/components/ui'
import { Field } from '#/forms'
import { ObservationMove } from './ObservationMove'
import { operatorReading, readingLine, readingSource } from '#/operator/value-evidence'
import { ReadingMark } from './ReadingMark'
import { SameItemNote } from './SameItemNote'
import { observationNames } from '#/operator/observation-names'
import { useShownRegions, type ShownRegion } from '#/operator/useShownRegions'
import type { CaptureEdit } from '#/capture/types'

type Lot = CaptureSnapshotDto['lots'][number]
type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]

interface Props {
  batch: CaptureSnapshotDto
  lot: Lot
  edit?: CaptureEdit
  disabled: boolean
}

function Reading({ observation, evidence }: { observation: Observation; evidence: ReactNode }) {
  const words = readingLine(observation.readings)
  // Provenance shows when the reading said what it came from or how sure it is, or the operator
  // made or changed it.
  const said =
    observation.readings.source_kind ||
    observation.readings.confidence ||
    observation.operator_edited ||
    operatorReading(observation)
  return (
    <span>
      {words}
      {observation.visible_count !== null && <> · {observation.visible_count} visible</>}
      {observation.region.kind === 'lines' && (
        <>
          {' '}
          · lines {observation.region.from_line}–{observation.region.to_line}
        </>
      )}
      {said && (
        <>
          {' '}
          <ReadingMark
            readings={observation.readings}
            operator={operatorReading(observation)}
            chip={
              <SourceChip
                {...readingSource(observation)}
                field="Reading"
                value={words}
                evidence={evidence}
              />
            }
          />
        </>
      )}
    </span>
  )
}

/**
 * The observations a lot is formed from, as crops of their regions, and the lead session's
 * suggestions for it. Accepting or dismissing a suggestion is the operator's own edit.
 */
export function LotObservations({ batch, lot, edit, disabled }: Props) {
  const observations = batch.evidence_observations
  const names = observationNames(observations)
  const regionOf = useShownRegions(observations, names)
  const members = observations.filter((observation) => observation.lot_id === lot.id)
  const suggested = observations.filter((observation) =>
    observation.suggested_lot_ids.includes(lot.id),
  )
  if (!members.length && !suggested.length) {
    return null
  }
  const active = members.filter((observation) => observation.status === 'active')

  // Suggested revisions of this lot's observations the operator has edited.
  const revisions = observations.filter(
    (observation) =>
      observation.status === 'suggested' &&
      members.some((member) => member.id === observation.supersedes_observation_id),
  )

  /** The current lot a suggested region is in, which it leaves when it is added to this one. */
  const lotItLeaves = (region: ShownRegion | null) =>
    batch.lots.find((other) => other.id === region?.shown.lot_id && !other.retired)

  const describe = (observation: Observation) => names.get(observation.id) ?? 'unread item'

  const crop = (observation: Observation) =>
    observation.region.kind === 'pixels' ? (
      <RegionChip
        image={observationImage(
          batch.id,
          { ...observation, region: observation.region },
          'thumbnail',
        )}
        larger={observationImage(batch.id, { ...observation, region: observation.region }, 'zoom')}
        alt={`Region: ${describe(observation)}`}
        height={REGION_CHIP_HEIGHT.review}
      />
    ) : null

  /** Turns down a suggested lot, or without one, a suggested revision. */
  const dismiss = (observation: Observation, lotId?: string) =>
    void edit?.({
      kind: 'observation_suggestion',
      observation_id: observation.id,
      ...(lotId ? { lot_id: lotId } : {}),
      decision: 'dismiss',
    })

  const takeRevision = (observation: Observation) =>
    void edit?.({
      kind: 'observation_suggestion',
      observation_id: observation.id,
      decision: 'accept',
    })

  const addToLot = (region: ShownRegion) =>
    void edit?.({
      kind: 'observation_suggestion',
      observation_id: region.id,
      lot_id: lot.id,
      decision: 'accept',
      shown: region.shown,
    })

  return (
    <section aria-label="Observations">
      <Subheading>
        Observations{' '}
        {lot.origin === 'agent' &&
          (lot.operator_edited ? (
            <Pill tone="neutral">Edited</Pill>
          ) : (
            <Pill status="new">New</Pill>
          ))}
      </Subheading>
      {lot.estimated_quantity && (
        <Estimate>
          <Small>
            Estimated {lot.estimated_quantity} · {lot.quantity_basis}
          </Small>
          <HelpButton
            label="About the estimate"
            explanation="An estimate Examine is sure of is used as the quantity. Any other waits for you to confirm or replace it."
          />
        </Estimate>
      )}
      <List>
        {active.map((observation) => {
          const region = regionOf(observation.id)
          return (
            <li key={observation.id}>
              {crop(observation)}
              <Reading observation={observation} evidence={crop(observation)} />
              {observation.operator_edited && <Pill tone="neutral">Edited</Pill>}
              <SameItemNote region={region} />
              {region && (
                <ObservationMove
                  batch={batch}
                  region={region}
                  lotId={lot.id}
                  name={describe(observation)}
                  edit={edit}
                  disabled={disabled}
                />
              )}
            </li>
          )
        })}
      </List>
      {suggested.length > 0 && (
        <Field>
          <strong>Suggested by the Examine session</strong>
          <List>
            {suggested.map((observation) => {
              const region = regionOf(observation.id)
              const leaves = lotItLeaves(region)
              const leavesId = `${region?.noteId}-lot`
              return (
                <li key={observation.id} aria-label="Suggested observation">
                  {crop(observation)}
                  <Reading observation={observation} evidence={crop(observation)} />
                  {leaves && (
                    <Small id={leavesId}>Now in {leaves.label}. Adding it moves it here.</Small>
                  )}
                  <SameItemNote region={region} />
                  <Button
                    type="button"
                    aria-label={`Add ${describe(observation)} to ${lot.label}`}
                    aria-describedby={
                      [leaves && leavesId, region?.describedBy].filter(Boolean).join(' ') ||
                      undefined
                    }
                    disabled={disabled || !edit || !region}
                    onClick={() => region && addToLot(region)}
                  >
                    Add to this lot
                  </Button>
                  <Button
                    type="button"
                    aria-label={`Dismiss ${describe(observation)} for ${lot.label}`}
                    disabled={disabled || !edit}
                    onClick={() => dismiss(observation, lot.id)}
                  >
                    Dismiss
                  </Button>
                </li>
              )
            })}
          </List>
        </Field>
      )}
      {revisions.length > 0 && (
        <Field>
          <strong>Suggested revisions of your observations</strong>
          <List>
            {revisions.map((observation) => (
              <li key={observation.id} aria-label="Suggested revision">
                {crop(observation)}
                <Reading observation={observation} evidence={crop(observation)} />
                <Button
                  type="button"
                  aria-label={`Use the suggested revision: ${describe(observation)}`}
                  disabled={disabled || !edit}
                  onClick={() => takeRevision(observation)}
                >
                  Use this revision
                </Button>
                <Button
                  type="button"
                  aria-label={`Dismiss the suggested revision: ${describe(observation)}`}
                  disabled={disabled || !edit}
                  onClick={() => dismiss(observation)}
                >
                  Dismiss
                </Button>
              </li>
            ))}
          </List>
        </Field>
      )}
    </section>
  )
}

const Estimate = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
`

const List = styled.ul`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: ${space[3]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[4]};
    /* A reading's text, and the names made from it, can hold a long unbroken run. */
    overflow-wrap: anywhere;
  }
`
