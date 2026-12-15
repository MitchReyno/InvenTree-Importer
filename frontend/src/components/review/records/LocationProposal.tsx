import { useState } from 'react'
import styled from 'styled-components'

import type {
  BatchRecordDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'

import { Button, Small } from '#/components/ui'
import { useBatchCommands } from '#/context'
import { space } from '#/theme/generated/tokens'

import { SaveRow, useRecordSave, type Save } from './draft'

type Proposal = NonNullable<BatchRecordDto['location_proposal']>

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  proposal: Proposal
  save: Save
  disabled: boolean
}

const UNREAD =
  'This location couldn’t be read in the current InvenTree target, so it wasn’t set. Check InvenTree again in Processing › Match.'

/** The batch's observation of the proposed location, if Capture already holds one. */
function heldObservation(batch: CaptureSnapshotDto, proposal: Proposal) {
  return batch.observations.find(
    (item) =>
      item.model === 'location' &&
      item.pk === proposal.pk &&
      item.target_context_id === proposal.target_context_id,
  )
}

/**
 * A location the app proposes for `/7` lots, each with its reason, until the operator confirms
 * it. Confirming one Capture doesn't hold first reads it through the bounded location read in
 * the proposal's target context, which a changed context refuses, then sets the lot's location
 * with `confirm_location`, which the server refuses once the proposal no longer stands.
 */
export function LocationProposal({ batch, record, proposal, save, disabled }: Props) {
  const { observe } = useBatchCommands()
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const [unread, setUnread] = useState(false)
  const [reading, setReading] = useState(false)

  async function retainedObservation(): Promise<CaptureObservationDto | null> {
    const held = heldObservation(batch, proposal)
    if (held) {
      return held
    }
    setReading(true)
    try {
      return await observe('location', proposal.pk, proposal.target_context_id)
    } finally {
      setReading(false)
    }
  }

  async function confirm(reason: Proposal['reasons'][number]) {
    setUnread(false)
    const observation = await retainedObservation()
    if (!observation) {
      setUnread(true)
      return
    }
    // The server checks the lot's Match decision still proposes it, so a stale panel can't save it.
    await send({
      kind: 'confirm_location',
      lot_id: reason.lot_id,
      part_pk: reason.part_pk,
      location: {
        observation_id: observation.id,
        target_context_id: observation.target_context_id,
        model: 'location',
        pk: observation.pk,
      },
    })
  }

  return (
    <Section aria-label="Proposed location">
      <Small>
        Proposed by the app. Each lot keeps its current location until you confirm this one for it.
      </Small>
      <List>
        {proposal.reasons.map((reason) => {
          const lot = batch.lots.find((item) => item.id === reason.lot_id)
          const label = lot?.label ?? 'A lot'
          return (
            <Item key={reason.lot_id}>
              <span>
                {label}: {reason.reason}
              </span>
              <Button
                size="sm"
                disabled={disabled || busy || reading}
                busy={reading}
                onClick={() => void confirm(reason)}
              >
                Confirm for {label}
              </Button>
            </Item>
          )
        })}
      </List>
      {unread && <Small role="alert">{UNREAD}</Small>}
      {(problem || retry) && (
        <SaveRow
          label="Confirm"
          disabled
          busy={busy}
          problem={problem}
          retry={retry}
          onSave={() => undefined}
        />
      )}
      <Small>
        {record.lot_ids.length === 1 ? 'One lot' : `${record.lot_ids.length} lots`} could go here.
      </Small>
    </Section>
  )
}

const Section = styled.section`
  display: grid;
  gap: ${space[3]};
`

const List = styled.ul`
  display: grid;
  gap: ${space[3]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Item = styled.li`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`
