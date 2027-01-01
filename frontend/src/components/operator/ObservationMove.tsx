import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { ChoicePicker } from '#/forms'
import type { CaptureEdit } from '#/capture/types'
import { regionChanged, regionPlace, useRegionChoice } from '#/operator/useRegionChoice'
import type { ShownRegion } from '#/operator/useShownRegions'

interface Props {
  batch: CaptureSnapshotDto
  region: ShownRegion
  /** The observation's current lot, if it is in a live one. */
  lotId: string | null
  name: string
  edit?: CaptureEdit
  disabled: boolean
}

/** The operator's own move of one observation to another lot, or out of any lot. */
export function ObservationMove({ batch, region, lotId, name, edit, disabled }: Props) {
  const targets = batch.lots.filter((lot) => !lot.retired && lot.id !== lotId)
  const choice = useRegionChoice(
    () => regionPlace(batch.evidence_observations, region.id),
    (value) => value === (lotId ?? 'none'),
  )
  const target = choice.value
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
        describedBy={region.describedBy}
        onChange={choice.choose}
      />
      <Button
        type="button"
        aria-describedby={region.describedBy}
        disabled={disabled || !edit || !target}
        onClick={() =>
          void choice.send(async () =>
            edit?.({
              kind: 'observation_move',
              observation_id: region.id,
              lot_id: target === 'none' ? null : target,
              shown: region.shown,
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
