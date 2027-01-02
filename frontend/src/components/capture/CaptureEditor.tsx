import { useState } from 'react'
import { Small, Button, SegmentedControl } from '#/components/ui'
import { ChoicePicker, Fieldset, Form, Input, Label, TextArea } from '#/forms'
import { Controller, useForm } from 'react-hook-form'
import type { Snapshot } from '#/capture/types'
import {
  captureEditorDefaults,
  captureEditorChange,
  captureEditorFields,
  type CaptureEditorValues,
} from '#/capture/editor-model'
import { CaptureContextFields } from './CaptureContextFields'
import { CaptureContextSummary } from './CaptureContextSummary'
import { PartCreationFields } from './PartCreationFields'
import { QuantityField } from './QuantityField'
import { AssignedLocationField } from './AssignedLocationField'
import { ReferenceField } from './ReferenceField'
import type { CaptureEdit } from '#/capture/types'
import { useFieldEdit, useInputReport } from '#/capture/useFieldEdit'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useBatchCommands } from '#/context'

type EditorProps = {
  batch: Snapshot
  selected: string
  frozen: boolean
  onDirty: (value: boolean) => void
  edit: CaptureEdit
}

const PART_ACTIONS = [
  { id: 'reuse', label: 'Reuse a Part' },
  { id: 'create', label: 'Create a Part' },
]

export function CaptureEditor({ batch, selected, frozen, onDirty, edit }: EditorProps) {
  const { observe } = useBatchCommands()
  const lot = batch.lots.find((l) => l.id === selected)
  const part = batch.parts.find((p) => p.id === selected)
  let labelCaption = 'Lot label'
  if (part || selected === 'add_part') {
    labelCaption = 'Part label'
  }

  // Defaults belong to this selected editor's lifetime. Polling does not reset human input.
  const { register, control, handleSubmit, formState, watch, getValues } =
    useForm<CaptureEditorValues>({
      defaultValues: captureEditorDefaults(batch, selected),
    })

  // The fieldset disables native inputs; the pickers take it as a prop.
  const locked = frozen || formState.isSubmitting

  // Until a chosen record is read, the form still holds the earlier one: it can't be saved, and
  // the choice is unsaved. The batch reads one at a time, and this form is off meanwhile.
  const [reading, setReading] = useState(false)
  const adding = selected.startsWith('add_')
  const values = watch()
  const draft = useFieldEdit({
    batch,
    read(from) {
      const there =
        adding ||
        from.lots.some((item) => item.id === selected && !item.retired) ||
        from.parts.some((item) => item.id === selected)
      return there
        ? captureEditorFields(from, selected, captureEditorDefaults(from, selected))
        : null
    },
    entered: captureEditorFields(batch, selected, values),
    change: (on, names) => captureEditorChange(on, selected, values, names),
  })
  const dirty = reading || draft.unsaved
  useReportDirty(dirty, onDirty)

  const report = (entered: CaptureEditorValues) =>
    onDirty(reading || draft.differing(captureEditorFields(batch, selected, entered)).length > 0)

  useInputReport(watch, report, dirty)

  return (
    <Form onSubmit={handleSubmit(() => draft.save(edit))}>
      <Fieldset disabled={locked}>
        <Label>
          {labelCaption}
          <Input required maxLength={256} {...register('label')} />
        </Label>
        {(lot || selected === 'add_lot') && (
          <Controller
            name="partId"
            control={control}
            render={({ field }) => (
              <ChoicePicker
                label="Shared Part proposal"
                noun="Part proposals"
                placeholder="Choose a Part proposal…"
                choices={[
                  { value: '', label: 'Not linked yet' },
                  ...batch.parts.map((p) => ({ value: p.id, label: p.label })),
                ]}
                value={field.value}
                disabled={locked}
                onChange={field.onChange}
              />
            )}
          />
        )}
        {lot && (
          <>
            <Controller
              name="quantity"
              control={control}
              render={({ field }) => (
                <QuantityField value={field.value} onChange={field.onChange} />
              )}
            />
            <Controller
              name="location"
              control={control}
              render={({ field }) => (
                <ReferenceField
                  title="Location"
                  model="location"
                  value={field.value}
                  defaults={false}
                  batch={batch}
                  disabled={locked}
                  onChange={field.onChange}
                  onReading={setReading}
                  observe={observe}
                />
              )}
            />
          </>
        )}
        {lot && (
          <>
            <CaptureContextSummary batch={batch} subjectId={lot.id} />
            <Controller
              name="captureContext"
              control={control}
              render={({ field }) => (
                <CaptureContextFields
                  value={field.value}
                  batch={batch}
                  disabled={locked}
                  observe={observe}
                  onChange={field.onChange}
                  onReading={setReading}
                />
              )}
            />
          </>
        )}
        {part && (
          <Controller
            name="partLocation"
            control={control}
            render={({ field }) => (
              <AssignedLocationField
                label="Location for this Part's lots"
                scope="Applies to linked lots that use the batch default. A lot's own location still wins; this is not an inventory Part field."
                value={field.value.mode === 'unset' ? undefined : field.value}
                batch={batch}
                disabled={locked}
                onChange={field.onChange}
                onReading={setReading}
              />
            )}
          />
        )}
        {part && (
          <Controller
            name="partMode"
            control={control}
            render={({ field }) => (
              <Label as="div">
                Part action
                <SegmentedControl
                  label="Part action"
                  options={PART_ACTIONS}
                  value={field.value}
                  disabled={locked}
                  onChange={(id) => field.onChange(id === 'create' ? 'create' : 'reuse')}
                />
              </Label>
            )}
          />
        )}
        {part && watch('partMode') === 'create' && (
          <PartCreationFields
            batch={batch}
            control={control}
            register={register}
            disabled={locked}
            observe={observe}
            onReading={setReading}
            onParameters={() => report(getValues())}
          />
        )}
        {part && watch('partMode') === 'reuse' && (
          <Controller
            name="choice"
            control={control}
            render={({ field }) => (
              <ReferenceField
                title="Existing Part"
                model="part"
                value={field.value}
                defaults
                batch={batch}
                disabled={locked}
                onChange={field.onChange}
                onReading={setReading}
                observe={observe}
              />
            )}
          />
        )}
        {selected === 'add_lot' && (
          <Label>
            Human observation / note
            <TextArea maxLength={8192} {...register('text')} />
          </Label>
        )}
        <Button type="submit" disabled={frozen || reading || (!dirty && !adding)}>
          Save human changes
        </Button>
        {!dirty && !frozen && !adding && (
          <Small>Saved values are unchanged. Edit a field to save a new revision.</Small>
        )}
      </Fieldset>
      {dirty && (
        <Button
          type="button"
          disabled={formState.isSubmitting}
          onClick={() => {
            onDirty(false)
            /* Remount through explicit reset rather than silently dropping stale values. */ locationReload()
          }}
        >
          Discard unsaved input
        </Button>
      )}
    </Form>
  )
}

function locationReload() {
  window.location.reload()
}
