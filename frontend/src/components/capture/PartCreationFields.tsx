import type { Control, UseFormRegister } from 'react-hook-form'
import { Controller, useFieldArray, useWatch } from 'react-hook-form'
import {
  referenceKey,
  specReferenceLabel,
  supplierDrafts,
  type CaptureObservationDto,
} from '@invimport/contracts'
import type { CaptureEditorValues } from '#/capture/editor-model'
import type { Snapshot } from '#/capture/types'
import { Small, Button } from '#/components/ui'
import { Input, Label, Field, type PickerChoice } from '#/forms'
import { CategoryPicker } from './CategoryPicker'
import { MappingPicker } from './MappingPicker'
import { MappingReader } from './MappingReader'
import { RecordPicker } from './RecordPicker'
import { useReadCount } from '#/capture/useReadCount'
import { chosenRecord, existingPk, linkChoices } from '#/records/catalogue-drafts'
import { isCompanyFor, isPartTemplate } from '#/records/model'
import type { CaptureObserve } from '#/capture/types'

interface Props {
  batch: Snapshot
  control: Control<CaptureEditorValues>
  register: UseFormRegister<CaptureEditorValues>
  /** Set by the enclosing form, whose fieldset doesn't reach the pickers. */
  disabled: boolean
  observe: CaptureObserve
  /** Told while a chosen record is being read, when the form still holds the earlier choice. */
  onReading: (reading: boolean) => void
  /** Told as a parameter is added or removed, which the form tells its watchers only later. */
  onParameters: () => void
}

/** The batch's observed records that `include` accepts, as picker choices. */
function observed(
  batch: Snapshot,
  include: (item: CaptureObservationDto) => boolean,
): PickerChoice[] {
  return batch.observations
    .filter(include)
    .map((item) => ({ value: item.id, label: `${item.label} (#${item.pk})` }))
}

/** The batch's catalogue drafts of `kind`, so a Part that uses one keeps it when saved here. */
function drafted(batch: Snapshot, kind: string): PickerChoice[] {
  return batch.catalogue_drafts
    .filter((item) => item.kind === kind)
    .map((item) => ({
      value: `draft:${item.draft_id}`,
      label: specReferenceLabel(batch, { draft_id: item.draft_id, kind: item.kind }) ?? 'Draft',
    }))
}

export function PartCreationFields({
  batch,
  control,
  register,
  disabled,
  observe,
  onReading,
  onParameters,
}: Props) {
  const parameters = useFieldArray({ control, name: 'parameters' })
  const onPickerReading = useReadCount(onReading)
  const category = chosenRecord(batch, 'category', useWatch({ control, name: 'categoryId' }))
  const mapped = useWatch({ control, name: 'parameters' })

  return (
    <Field>
      <MappingReader observe={observe} />
      <Label>
        New Part name
        <Input required maxLength={256} {...register('partName')} />
      </Label>
      <Controller
        name="categoryId"
        control={control}
        rules={{ required: 'Choose a category.' }}
        render={({ field, fieldState }) => (
          <CategoryPicker
            batch={batch}
            label="Existing category"
            use="part"
            placeholder="Search categories by name or ID"
            clearable
            value={field.value}
            disabled={disabled}
            status={fieldState.error?.message}
            required
            invalid={Boolean(fieldState.error)}
            inputRef={field.ref}
            onChange={field.onChange}
            onReading={onPickerReading}
          />
        )}
      />
      {parameters.fields.map((parameter, index) => {
        const template = chosenRecord(batch, 'parameter_template', mapped[index]?.templateId ?? '')
        const mappings = category && template ? linkChoices(batch, category, template) : []

        const fits = (value: string) => mappings.some((mapping) => mapping.value === value)

        return (
          <Field key={parameter.id}>
            <Controller
              name={`parameters.${index}.templateId`}
              control={control}
              rules={{ required: 'Choose a template.' }}
              render={({ field, fieldState }) => (
                <RecordPicker
                  batch={batch}
                  kind="parameter_template"
                  label="Parameter template"
                  clearable
                  placeholder="Search templates by name or ID"
                  choices={[
                    ...observed(batch, isPartTemplate),
                    ...drafted(batch, 'parameter_template'),
                  ]}
                  value={field.value}
                  disabled={disabled}
                  status={fieldState.error?.message}
                  required
                  invalid={Boolean(fieldState.error)}
                  inputRef={field.ref}
                  onChange={(value) => field.onChange(value)}
                  onReading={onPickerReading}
                />
              )}
            />
            <Controller
              name={`parameters.${index}.mappingId`}
              control={control}
              rules={{
                required: 'Choose a mapping.',
                validate: (value) =>
                  fits(value) || 'Choose a mapping for this category and template.',
              }}
              render={({ field, fieldState }) => (
                <MappingPicker
                  key={`${category && referenceKey(category)}:${template && referenceKey(template)}`}
                  batch={batch}
                  category={category ? existingPk(category) : ''}
                  template={template ? existingPk(template) : ''}
                  label="Category parameter mapping"
                  clearable
                  placeholder="Choose a mapping…"
                  choices={mappings.map(({ value, label }) => ({ value, label }))}
                  value={field.value}
                  disabled={disabled}
                  // Putting the category or template back makes it fit, without this field being checked.
                  status={fits(field.value) ? undefined : fieldState.error?.message}
                  required
                  invalid={Boolean(fieldState.error) && !fits(field.value)}
                  inputRef={field.ref}
                  onChange={(value) => field.onChange(value)}
                  onReading={onPickerReading}
                />
              )}
            />
            <Label>
              Parameter value
              <Input required maxLength={256} {...register(`parameters.${index}.value`)} />
            </Label>
            <Button
              type="button"
              onClick={() => {
                parameters.remove(index)
                onParameters()
              }}
            >
              Remove parameter
            </Button>
          </Field>
        )
      })}
      <Button
        type="button"
        onClick={() => {
          parameters.append({ templateId: '', mappingId: '', value: '' })
          onParameters()
        }}
      >
        Add mapped parameter
      </Button>
      <Controller
        name="manufacturerId"
        control={control}
        render={({ field }) => (
          <RecordPicker
            batch={batch}
            kind="manufacturer"
            label="Existing manufacturer"
            placeholder="Choose a manufacturer…"
            fixed={[{ value: '', label: 'No manufacturer relationship' }]}
            choices={[
              ...observed(batch, (item) => isCompanyFor(item, 'manufacturer')),
              ...drafted(batch, 'manufacturer'),
            ]}
            value={field.value}
            disabled={disabled}
            onChange={(value) => field.onChange(value)}
            onReading={onPickerReading}
          />
        )}
      />
      <Label>
        Manufacturer part number
        <Input maxLength={256} {...register('mpn')} />
      </Label>
      <Controller
        name="supplierId"
        control={control}
        render={({ field }) => (
          <RecordPicker
            batch={batch}
            kind="supplier"
            label="Existing supplier"
            placeholder="Choose a supplier…"
            fixed={[{ value: '', label: 'No supplier relationship' }]}
            choices={[
              ...observed(batch, (item) => isCompanyFor(item, 'supplier')),
              ...supplierDrafts(batch).map(({ draft_id, value }) => ({
                value: `draft:${draft_id}`,
                label: `${value.name} (new)`,
              })),
            ]}
            value={field.value}
            disabled={disabled}
            onChange={(value) => field.onChange(value)}
            onReading={onPickerReading}
          />
        )}
      />
      <Label>
        Supplier SKU
        <Input maxLength={256} {...register('sku')} />
      </Label>
      <Label>
        New Part tags (comma separated)
        <Input maxLength={8192} {...register('tags')} />
      </Label>
      <Small>
        Names may create new tags when this shared Part is created. Reusing an existing Part never
        replaces its tags.
      </Small>
    </Field>
  )
}
