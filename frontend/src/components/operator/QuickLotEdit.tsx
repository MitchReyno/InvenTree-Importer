import { useEffect, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { Small, Button } from '#/components/ui'
import { ChoicePicker, Fieldset, Form, Input, Label, Select } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { reportDirty, type DirtyReport, type UnsavedChange } from '#/navigation/unsaved-changes'
import type { CaptureEdit } from '#/capture/types'
import { useFieldEdit, useInputReport } from '#/capture/useFieldEdit'

type Lot = CaptureSnapshotDto['lots'][number]
type Mode = 'inherit' | 'set' | 'unknown' | 'clear' | 'unset'

export const QUICK_QUANTITY_INPUT_ID = 'review-quick-quantity'

/** Exact decimal string with up to six fractional digits; matches the shared Quantity scalar. */
const QUANTITY_PATTERN = /^(?=.*[1-9])(0|[1-9][0-9]{0,12})(\.[0-9]{0,5}[1-9])?$/

interface Values {
  quantityMode: Mode
  quantity: string
  /** `mode:<inherit|clear|unknown|unset>` or `observation:<id>`. */
  location: string
}

interface Props {
  batch: CaptureSnapshotDto
  lot: Lot
  disabled: boolean
  edit: CaptureEdit
  onDirtyChange?: DirtyReport
}

function initialValues(lot: Lot): Values {
  const location =
    lot.location.mode === 'set'
      ? `observation:${lot.location.value.observation_id}`
      : `mode:${lot.location.mode}`
  return {
    quantityMode: lot.quantity.mode,
    quantity: lot.quantity.mode === 'set' ? lot.quantity.value : '',
    location,
  }
}

/** The lot's fields as these values would save them. */
const fieldsOf = (values: Values) => ({
  quantity: quantityChange(values),
  location: values.location,
})

function quantityChange(values: Values): Lot['quantity'] {
  if (values.quantityMode === 'set') {
    return { mode: 'set', value: values.quantity.trim() }
  }
  return { mode: values.quantityMode }
}

function locationChange(batch: CaptureSnapshotDto, value: string): Lot['location'] {
  const [kind, id] = value.split(':')
  if (kind === 'mode') {
    return { mode: id as Exclude<Mode, 'set'> }
  }
  const observation = batch.observations.find((item) => item.id === id)
  if (!observation) {
    throw new Error('location_observation_missing')
  }
  return {
    mode: 'set',
    value: {
      observation_id: observation.id,
      target_context_id: observation.target_context_id,
      model: 'location',
      pk: observation.pk,
    },
  }
}

/** Lot-only edits: no other lot's review depends on these fields. */
export function QuickLotEdit({ batch, lot, disabled, edit, onDirtyChange }: Props) {
  const {
    register,
    control,
    handleSubmit,
    watch,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ defaultValues: initialValues(lot) })
  const values = watch()
  const { quantityMode } = values
  const locations = batch.observations.filter((item) => item.model === 'location')

  const lotIn = (from: CaptureSnapshotDto) =>
    from.lots.find((item) => item.id === lot.id && !item.retired)

  const draft = useFieldEdit({
    batch,
    read(from) {
      const now = lotIn(from)
      return now ? fieldsOf(initialValues(now)) : null
    },
    entered: fieldsOf(values),
    change: (on, names) => ({
      kind: 'lot',
      id: lot.id,
      ...(names.includes('quantity') ? { quantity: quantityChange(values) } : {}),
      ...(names.includes('location') ? { location: locationChange(on, values.location) } : {}),
    }),
  })

  // A save in flight keeps its values: until it is answered nothing is offered to drop.
  const saving = useRef(false)

  // What the last save or read left, which a discard returns to.
  const kept = useRef(values)
  useEffect(() => {
    if (!draft.unsaved) {
      kept.current = values
    }
  })

  const [discard] = useState(() => () => {
    if (!saving.current) {
      reset(kept.current)
    }
  })

  /** Each changed field is named by lot, and dropped with the whole editor's discard. */
  const named = (fields: string[]): UnsavedChange[] =>
    saving.current ? [] : fields.map((field) => ({ label: `${lot.label} · ${field}`, discard }))

  const unsaved = draft.unsaved || isSubmitting
  useReportDirty(unsaved, onDirtyChange, named(draft.changed))

  const report = (entered: Values) => {
    const fields = draft.differing(fieldsOf(entered))
    reportDirty(onDirtyChange, fields.length > 0 || saving.current, named(fields))
  }

  useInputReport(watch, report, unsaved, isSubmitting)

  async function save() {
    saving.current = true
    reportDirty(onDirtyChange, true, [])
    try {
      await draft.save(edit)
    } finally {
      saving.current = false
    }
  }

  return (
    <Form onSubmit={handleSubmit(save)} aria-label={`Edit ${lot.label}`}>
      {/* Locked while it saves: the answer remounts Review, which would drop anything typed since. */}
      <Fieldset disabled={disabled || isSubmitting}>
        <Label>
          Quantity
          <Select {...register('quantityMode')}>
            <option value="set">Exact quantity</option>
            <option value="inherit">Not given</option>
            <option value="unknown">Explicitly unknown</option>
            <option value="clear">Explicitly cleared</option>
            <option value="unset">Not selected</option>
          </Select>
        </Label>
        {quantityMode === 'set' && (
          <Label>
            Exact pieces
            <Input
              id={QUICK_QUANTITY_INPUT_ID}
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={errors.quantity ? true : undefined}
              {...register('quantity', {
                validate: (value) =>
                  QUANTITY_PATTERN.test(value.trim()) || 'Enter an exact positive quantity.',
              })}
            />
          </Label>
        )}
        {errors.quantity && <Small role="alert">{errors.quantity.message}</Small>}
        <Controller
          name="location"
          control={control}
          render={({ field }) => (
            <ChoicePicker
              label="Location"
              noun="locations"
              placeholder="Choose a location…"
              choices={[
                { value: 'mode:inherit', label: 'Use batch default' },
                { value: 'mode:clear', label: 'No location (explicit)' },
                { value: 'mode:unknown', label: 'Explicitly unknown' },
                { value: 'mode:unset', label: 'Not selected' },
                ...locations.map((item) => ({
                  value: `observation:${item.id}`,
                  label: `${item.label} (#${item.pk})`,
                })),
              ]}
              value={field.value}
              disabled={disabled || isSubmitting}
              onChange={field.onChange}
            />
          )}
        />
        <Small>Affects only this lot. Read another location in Capture to add it here.</Small>
        <Button type="submit" disabled={!draft.unsaved}>
          Save lot values
        </Button>
      </Fieldset>
      <Button type="button" disabled={!draft.unsaved || isSubmitting} onClick={discard}>
        Discard lot edits
      </Button>
    </Form>
  )
}
