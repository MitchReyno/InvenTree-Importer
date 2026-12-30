import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { CaptureSnapshotDto } from '@invimport/contracts'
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
}

/** The operator's own move of one observation to another lot, or out of any lot. */
export function ObservationMove({ batch, observationId, lotId, name, edit, disabled }: Props) {
  const targets = batch.lots.filter((lot) => !lot.retired && lot.id !== lotId)
  const choice = useRegionChoice(() => regionPlace(batch.evidence_observations, observationId))
  const target = choice.value
  // A move that was saved without an answer has put it where it was sent.
  const changed = choice.dropped !== '' && choice.dropped !== (lotId ?? 'none')
  if (!targets.length && lotId === null) {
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
        onChange={choice.choose}
      />
      <Button
        type="button"
        disabled={disabled || !edit || !target}
        onClick={() =>
          void choice.send(async () =>
            edit?.({
              kind: 'observation_move',
              observation_id: observationId,
              lot_id: target === 'none' ? null : target,
            }),
          )
        }
      >
        Move
      </Button>
      {changed && <Small role="status">{regionChanged(name)}</Small>}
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
