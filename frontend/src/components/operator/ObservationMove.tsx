import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import { shownRegion, type CaptureSnapshotDto } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { ChoicePicker } from '#/forms'
import type { CaptureEdit } from '#/capture/types'
import { regionChanged, regionPlace, useRegionChoice } from '#/operator/useRegionChoice'

interface Props {
  batch: CaptureSnapshotDto
  observationId: string
  /** The observation's current lot, if it is in a live one. */
  lotId: string | null
  name: string
  edit?: CaptureEdit
  disabled: boolean
  /** The id of what says which mark a move ends. */
  describedBy?: string
}

/** The operator's own move of one observation to another lot, or out of any lot. */
export function ObservationMove({
  batch,
  observationId,
  lotId,
  name,
  edit,
  disabled,
  describedBy,
}: Props) {
  const targets = batch.lots.filter((lot) => !lot.retired && lot.id !== lotId)
  const choice = useRegionChoice(
    () => regionPlace(batch.evidence_observations, observationId),
    (value) => value === (lotId ?? 'none'),
  )
  const target = choice.value
  const shown = shownRegion(batch.evidence_observations, observationId)
  if (!shown || (!targets.length && lotId === null)) {
    return null
  }
  return (
    <Move>
      <ChoicePicker
        label={`Move ${name} to`}
        clearable
        noun="lots"
        placeholder="Choose a lot…"
        choices={[
          ...targets.map((lot) => ({ value: lot.id, label: lot.label })),
          ...(lotId !== null ? [{ value: 'none', label: 'No lot' }] : []),
        ]}
        value={target}
        disabled={disabled || !edit}
        describedBy={describedBy}
        onChange={choice.choose}
      />
      <Button
        type="button"
        aria-describedby={describedBy}
        disabled={disabled || !edit || !target}
        onClick={() =>
          void choice.send(async () =>
            edit?.({
              kind: 'observation_move',
              observation_id: observationId,
              lot_id: target === 'none' ? null : target,
              shown,
            }),
          )
        }
      >
        Move
      </Button>
      {choice.dropped && <Small role="status">{regionChanged(name)}</Small>}
    </Move>
  )
}

const Move = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[3]};
  > :first-child {
    flex: 1 1 200px;
    min-width: 0;
  }
`
