import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type {
  CaptureAssignedLocationChangeDto,
  CaptureAssignedLocationDto,
  CaptureObservationDto,
} from '@invimport/contracts'
import type { Snapshot } from '#/capture/types'
import { chosenReference, observedChoices } from '#/capture/observed-reference'
import { Field } from '#/forms'
import { RecordPicker } from './RecordPicker'

type Props = {
  label: string
  /** What the assignment applies to, shown as the field's description. */
  scope: string
  value: CaptureAssignedLocationDto | undefined
  batch: Snapshot
  disabled?: boolean
  /** Sits directly in its container instead of in its own field box. */
  inline?: boolean
  onChange: (value: CaptureAssignedLocationChangeDto) => void
  /** Told while a pick is being read, when `value` is still the earlier choice. */
  onReading: (reading: boolean) => void
}

/**
 * A shared-Part or evidence-group location assignment: none (lower levels apply), explicitly no
 * location, or a location from InvenTree. It is an application default, never an inventory field.
 */
export function AssignedLocationField({
  label,
  scope,
  value,
  batch,
  disabled = false,
  inline,
  onChange,
  onReading,
}: Props) {
  const current =
    value === undefined ? 'unset' : value.mode === 'set' ? value.value.observation_id : 'clear'

  function choose(choice: string, read?: CaptureObservationDto) {
    const chosen = chosenReference(batch, 'location', choice, read)
    if (chosen) {
      onChange({ mode: 'set', value: chosen })
    } else {
      onChange({ mode: choice === 'clear' ? 'clear' : 'unset' })
    }
  }

  const Box = inline ? InlineField : Field
  return (
    <Box>
      <RecordPicker
        batch={batch}
        kind="location"
        label={label}
        placeholder="Choose a location…"
        fixed={[
          { value: 'unset', label: 'No assignment' },
          { value: 'clear', label: 'Explicitly no location' },
        ]}
        choices={observedChoices(batch, (item) => item.model === 'location')}
        value={current}
        disabled={disabled}
        status={scope}
        onReading={onReading}
        onChange={choose}
      />
    </Box>
  )
}

const InlineField = styled.div`
  display: grid;
  gap: ${space[2]};
`
