import {
  referenceKey,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import { MappingPicker } from '#/components/capture/MappingPicker'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { Button, Small } from '#/components/ui'
import { addedParameter, NO_PARAMETER } from '#/edits/part-parameter'
import { useSavedValue } from '#/edits/useSavedValue'
import { Input, Label } from '#/forms'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import {
  existingPk,
  linkChoices,
  referenceChoice,
  templateChoices,
} from '#/records/catalogue-drafts'
import { partName, referenceTo, type Observed } from '#/records/model'
import { leaving, SavedValueRow } from './SavedValueRow'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  spec: CapturePartSpecDto
  disabled: boolean
  report: DirtyReport
}

/** The template a picker's value stands for: one just `read`, which the batch may not hold yet. */
function templateChosen(
  choices: ReturnType<typeof templateChoices>,
  value: string,
  read?: CaptureObservationDto,
) {
  if (read) {
    return { reference: referenceTo(read as Observed<'parameter_template'>), label: read.label }
  }
  const found = choices.find((item) => item.value === value)
  return found ? { reference: found.reference, label: found.label } : null
}

/**
 * Adds a parameter from a template the Part can use, InvenTree's or drafted, linked in the Part's
 * category by an observed mapping or a link draft.
 */
export function NewParameter({ batch, partId, spec, disabled, report }: Props) {
  const held = useSavedValue(addedParameter(partId), NO_PARAMETER, {
    disabled,
    of: partName(batch, partId),
    report,
  })
  const { template, mapping } = held.value
  const chosen = template ? referenceChoice(template.reference) : ''
  const used = new Set(spec.parameters.map((item) => referenceKey(item.template)))
  const templates = templateChoices(batch).filter(
    (item) => item.value === chosen || !used.has(referenceKey(item.reference)),
  )
  const retired = template !== null && !templates.some((item) => item.value === chosen)
  const mappings = template ? linkChoices(batch, spec.category, template.reference) : []
  const link = mapping ? referenceChoice(mapping) : ''
  const reading = held.standing === 'reading'
  const off = disabled || held.gone

  return (
    <>
      <RecordPicker
        key={held.drops}
        batch={batch}
        kind="parameter_template"
        label="Add a parameter"
        clearable
        placeholder="Choose a template…"
        choices={templates}
        exclude={spec.parameters.flatMap(({ template: taken }) =>
          'pk' in taken ? [taken.pk] : [],
        )}
        value={chosen}
        // What is being saved would otherwise stay as the next one's value.
        disabled={off || held.sending !== undefined}
        onReading={held.reading('template')}
        onChange={(value, read) => {
          const next = templateChosen(templates, value, read)
          // Only a template the Part lacks is offered, so that is what it replaces.
          held.change(
            (now) => (next ? { ...now, template: next, mapping: null } : NO_PARAMETER),
            NO_PARAMETER,
          )
        }}
      />
      {retired && (
        <Small role="alert">
          {template.label} was retired, so it can’t be added. Choose another template to keep the
          value, or discard it.{' '}
          <Button
            size="sm"
            variant="ghost"
            disabled={off || held.sending !== undefined}
            onClick={held.takeSaved}
          >
            Discard new parameter
          </Button>
        </Small>
      )}
      {template && (
        <>
          <MappingPicker
            key={`${held.drops}:${existingPk(spec.category)}:${existingPk(template.reference)}`}
            batch={batch}
            category={existingPk(spec.category)}
            template={existingPk(template.reference)}
            label="Mapping in this category"
            clearable
            placeholder="Choose a mapping…"
            choices={mappings.map(({ value, label }) => ({ value, label }))}
            value={link}
            disabled={off || retired || held.readingOf('template')}
            onReading={held.reading('mapping')}
            onChange={(value, read) => {
              const next = read
                ? referenceTo(read as Observed<'category_parameter'>)
                : (mappings.find((item) => item.value === value)?.reference ?? null)
              held.change((now) =>
                // A read can end after another template is chosen.
                now.template &&
                referenceKey(now.template.reference) === referenceKey(template.reference)
                  ? { ...now, mapping: next }
                  : now,
              )
            }}
          />
          <Label>
            Value
            <Input
              value={held.text}
              maxLength={256}
              disabled={off || retired}
              onChange={(event) => held.type(event.target.value)}
              onBlur={leaving(held)}
            />
          </Label>
        </>
      )}
      <SavedValueRow
        held={held}
        label={template?.label ?? 'New parameter'}
        name="new parameter"
        now={held.saved.value || 'not on this Part'}
        save="Add parameter"
        disabled={disabled}
        valid={
          !reading &&
          !retired &&
          mappings.some((item) => item.value === link) &&
          held.value.value !== ''
        }
      />
    </>
  )
}
