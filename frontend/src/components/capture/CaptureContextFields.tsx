import { useState } from 'react'
import type { CaptureLotContextDto } from '@invimport/contracts'
import type { Snapshot } from '#/capture/types'
import { Small, Button } from '#/components/ui'
import { Field, Input, Label, Select, TextArea } from '#/forms'
import type { CaptureObserve } from '#/capture/types'
import { chosenReference, observedChoices } from '#/capture/observed-reference'
import { isCompanyFor } from '#/records/model'
import { RecordPicker } from './RecordPicker'

type Props = {
  value: CaptureLotContextDto
  batch: Snapshot
  /** Set by the enclosing form, whose fieldset doesn't reach the picker. */
  disabled?: boolean
  onChange: (value: CaptureLotContextDto) => void
  /** Told while a supplier is being read, when `value` still holds the earlier one. */
  onReading: (reading: boolean) => void
  observe: CaptureObserve
}

type Mode = 'inherit' | 'unset' | 'unknown' | 'clear'

export function CaptureContextFields({
  value,
  batch,
  disabled = false,
  onChange,
  onReading,
  observe,
}: Props) {
  const [pk, setPk] = useState('')
  const supplier = value.supplier
  return (
    <>
      <Field>
        <RecordPicker
          batch={batch}
          kind="supplier"
          label="Supplier selection"
          placeholder="Choose a supplier…"
          fixed={[
            { value: 'inherit', label: 'Use batch default' },
            { value: 'unset', label: 'Not selected' },
            { value: 'unknown', label: 'Explicitly unknown' },
            { value: 'clear', label: 'Explicitly clear' },
          ]}
          choices={observedChoices(batch, (item) => isCompanyFor(item, 'supplier'))}
          value={supplier.mode === 'set' ? supplier.value.observation_id : supplier.mode}
          disabled={disabled}
          onReading={onReading}
          onChange={(choice, read) => {
            const chosen = chosenReference(batch, 'company', choice, read)
            onChange({
              ...value,
              supplier: chosen ? { mode: 'set', value: chosen } : { mode: choice as Mode },
            })
          }}
        />
        <Label>
          Supplier record ID
          <Input inputMode="numeric" value={pk} onChange={(event) => setPk(event.target.value)} />
        </Label>
        <Button type="button" onClick={() => void observe('company', pk)}>
          Read supplier
        </Button>
        <Small>
          Find a supplier in InvenTree by name or ID above, or read it by ID here and then select
          it. Nothing is created or changed in InvenTree.
        </Small>
      </Field>
      <Field>
        <Label>
          Purchase date mode
          <Select
            value={value.purchase_date.mode}
            onChange={(event) =>
              onChange({
                ...value,
                purchase_date:
                  event.target.value === 'set'
                    ? { mode: 'set', value: '' }
                    : { mode: event.target.value as Mode },
              })
            }
          >
            <option value="inherit">Use batch default</option>
            <option value="unset">Not selected</option>
            <option value="unknown">Explicitly unknown</option>
            <option value="clear">Explicitly clear</option>
            <option value="set">Human calendar date</option>
          </Select>
        </Label>
        {value.purchase_date.mode === 'set' && (
          <Label>
            Purchase date
            <Input
              type="date"
              required
              value={value.purchase_date.value}
              onChange={(event) =>
                onChange({ ...value, purchase_date: { mode: 'set', value: event.target.value } })
              }
            />
          </Label>
        )}
      </Field>
      <Field>
        <Label>
          Capture tags mode
          <Select
            value={value.tags.mode}
            onChange={(event) =>
              onChange({
                ...value,
                tags:
                  event.target.value === 'set'
                    ? { mode: 'set', value: [] }
                    : { mode: event.target.value as Mode },
              })
            }
          >
            <option value="inherit">Use batch default</option>
            <option value="unset">Not selected</option>
            <option value="unknown">Explicitly unknown</option>
            <option value="clear">Explicitly clear</option>
            <option value="set">Human tags</option>
          </Select>
        </Label>
        {value.tags.mode === 'set' && (
          <Label>
            Capture tags (one per line)
            <TextArea
              value={value.tags.value.join('\n')}
              onChange={(event) =>
                onChange({ ...value, tags: { mode: 'set', value: event.target.value.split('\n') } })
              }
            />
            <Small>
              Up to 32 distinct tags, 100 characters each. These are human capture context; Part
              creation tags are separate choices.
            </Small>
          </Label>
        )}
      </Field>
    </>
  )
}
