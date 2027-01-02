import { useState } from 'react'
import { Small, Button } from '#/components/ui'
import { Field, Input, Label } from '#/forms'
import type { CaptureObserve, Reference, Snapshot } from '#/capture/types'
import { chosenReference, observedChoices } from '#/capture/observed-reference'
import { RecordPicker } from './RecordPicker'

type ReferenceFieldProps = {
  title: string
  model: 'part' | 'location'
  value: Reference
  defaults: boolean
  batch: Snapshot
  /** Set by the enclosing form, whose fieldset doesn't reach the picker. */
  disabled?: boolean
  onChange: (value: Reference) => void
  /** Told while a pick is being read, when `value` is still the earlier choice. */
  onReading: (reading: boolean) => void
  observe: CaptureObserve
}

export function ReferenceField({
  title,
  model,
  value,
  defaults,
  batch,
  disabled = false,
  onChange,
  onReading,
  observe,
}: ReferenceFieldProps) {
  const [pk, setPk] = useState('')

  return (
    <Field>
      <RecordPicker
        batch={batch}
        kind={model}
        label={`${title} selection`}
        placeholder={`Choose a ${title.toLowerCase()}…`}
        fixed={[
          ...(defaults ? [] : [{ value: 'inherit', label: 'Use batch default' }]),
          { value: 'unset', label: 'Not selected' },
          { value: 'unknown', label: 'Explicitly unknown' },
          { value: 'clear', label: 'Explicitly clear' },
        ]}
        choices={observedChoices(batch, (item) => item.model === model)}
        value={value.mode === 'set' ? value.value.observation_id : value.mode}
        disabled={disabled}
        onReading={onReading}
        onChange={(choice, read) => {
          const chosen = chosenReference(batch, model, choice, read)
          onChange(
            chosen
              ? { mode: 'set', value: chosen }
              : { mode: choice as 'unset' | 'unknown' | 'clear' | 'inherit' },
          )
        }}
      />
      <Label>
        {title} record ID
        <Input
          inputMode="numeric"
          value={pk}
          onChange={(e) => setPk(e.target.value)}
          placeholder="Existing numeric ID"
        />
      </Label>
      <Button
        type="button"
        onClick={() => {
          void observe(model, pk)
        }}
      >
        Read {title.toLowerCase()}
      </Button>
      <Small>
        Find one in InvenTree by name or ID above, or read it by ID here and then select it. Reading
        changes nothing in InvenTree, and is not a selection or approval.
      </Small>
    </Field>
  )
}
