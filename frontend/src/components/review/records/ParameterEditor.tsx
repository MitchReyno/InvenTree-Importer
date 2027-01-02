import { useState } from 'react'
import {
  isDraftReference,
  referenceKey,
  sameValue,
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import { existingPk, linkChoices, templateChoices } from '#/records/catalogue-drafts'
import { Button } from '#/components/ui'
import { Input, Label } from '#/forms'
import { savedUnseen, settleDraft } from '#/records/field-draft'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { MappingPicker } from '#/components/capture/MappingPicker'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { SaveRow, sendNoted, useDraft, useFieldDraft, useRecordSave, type Save } from './draft'
import { useRecordSaving } from '#/context'
import { useReadCount } from '#/capture/useReadCount'

type Parameter = CapturePartSpecDto['parameters'][number]

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  parameter: Parameter
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

const trimmed = (value: string) => value.trim()

/** What a parameter is called, by its template. */
export const templateLabel = (batch: CaptureSnapshotDto, parameter: Parameter) =>
  specReferenceLabel(batch, parameter.template) ?? 'A template no longer in this batch'

/** The record a parameter is, by its template's PK or draft identity. */
export function parameterTarget(partId: string, template: Parameter['template']) {
  return isDraftReference(template)
    ? { kind: 'parameter' as const, part_subject_id: partId, template_draft_id: template.draft_id }
    : { kind: 'parameter' as const, part_subject_id: partId, template_pk: template.pk }
}

/** One parameter on one Part: change its value or remove it. */
export function ParameterEditor({ batch, partId, parameter, save, disabled, report }: Props) {
  const draft = useFieldDraft(parameter.value, report, { normalize: trimmed })
  const { value, changed } = draft
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const { saving } = useRecordSaving()
  const name = templateLabel(batch, parameter)
  const target = parameterTarget(partId, parameter.template)

  async function remove() {
    const operation = { op: 'remove_parameter' as const, base: parameter }
    // A removed parameter takes what was typed for it.
    if (await send({ kind: 'record', target, operation })) {
      draft.reset()
    }
  }

  return (
    <>
      <Label>
        {name}
        <Input
          value={value}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => draft.setValue(event.target.value)}
        />
      </Label>
      {changed && (
        <FieldChanged
          label={name}
          now={parameter.value}
          disabled={disabled || busy}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      <SaveRow
        label={`Save ${name}`}
        disabled={disabled || !draft.dirty || changed || !value.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() =>
          void draft.save((next, base) =>
            send({
              kind: 'record',
              target,
              operation: {
                op: 'set_parameter',
                template: parameter.template,
                category_mapping: parameter.category_mapping,
                value: next,
                base: { ...parameter, value: base },
              },
            }),
          )
        }
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || busy || saving}
          onClick={() => void remove()}
        >
          Remove {name}
        </Button>
      </SaveRow>
    </>
  )
}

type NewDraft = {
  template: string
  mapping: string
  value: string
  /** The Part's parameter with this template, added since, that the operator chose to replace. */
  over?: Parameter
  /** The parameter this form last sent, whose answer may have been lost. */
  sent?: Parameter
}

/**
 * Adds a parameter from a template the Part can use, InvenTree's or drafted, linked in the Part's
 * category by an observed mapping or a link draft.
 */
export function NewParameter({
  batch,
  partId,
  spec,
  save,
  disabled,
  report,
}: Omit<Props, 'parameter'> & { spec: CapturePartSpecDto }) {
  /** The Part's parameter now for the draft's template, and the one the draft adds. */
  const reach = ({ template: value, mapping: link, value: typed }: NewDraft) => {
    const template = templateChoices(batch).find((item) => item.value === value)?.reference
    const mapping =
      template &&
      linkChoices(batch, spec.category, template).find((item) => item.value === link)?.reference
    const key = template && referenceKey(template)
    return {
      added: spec.parameters.find((item) => referenceKey(item.template) === key),
      wanted: template && mapping && { template, category_mapping: mapping, value: trimmed(typed) },
    }
  }

  const [draft, setDraft, , reset, { reading, setReading, amend }] = useDraft<NewDraft>(
    { template: '', mapping: '', value: '' },
    report,
    (value) => {
      const { added, wanted } = reach(value)
      return added !== undefined && wanted !== undefined && sameValue(added, wanted)
    },
  )
  const [readingTemplate, setReadingTemplate] = useState(false)
  const onReading = useReadCount(setReading)
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const used = new Set(spec.parameters.map((item) => referenceKey(item.template)))
  const templates = templateChoices(batch).filter(
    (item) => item.value === draft.template || !used.has(referenceKey(item.reference)),
  )
  const template = templates.find((item) => item.value === draft.template)
  const mappings = template ? linkChoices(batch, spec.category, template.reference) : []
  const mapping = mappings.find((item) => item.value === draft.mapping)
  const { added, wanted } = reach(draft)
  const changed =
    !busy &&
    added !== undefined &&
    savedUnseen(
      settleDraft<Parameter | null>(
        { value: wanted ?? null, base: draft.over ?? null, sent: draft.sent },
        added,
      ),
      added,
    )

  function add() {
    if (!wanted) {
      return
    }
    void sendNoted(amend, wanted, draft.sent, () =>
      send({
        kind: 'record',
        target: parameterTarget(partId, wanted.template),
        operation: { op: 'set_parameter', ...wanted, base: added ?? null },
      }),
    )
  }

  return (
    <>
      <RecordPicker
        batch={batch}
        kind="parameter_template"
        label="Add a parameter"
        clearable
        placeholder="Choose a template…"
        choices={templates}
        exclude={spec.parameters.flatMap(({ template: taken }) =>
          'pk' in taken ? [taken.pk] : [],
        )}
        value={draft.template}
        disabled={disabled || busy}
        onReading={(now) => {
          setReadingTemplate(now)
          onReading(now)
        }}
        onChange={(value) => setDraft({ template: value, mapping: '', value: draft.value })}
      />
      {template && (
        <>
          <MappingPicker
            key={`${existingPk(spec.category)}:${existingPk(template.reference)}`}
            batch={batch}
            category={existingPk(spec.category)}
            template={existingPk(template.reference)}
            label="Mapping in this category"
            clearable
            placeholder="Choose a mapping…"
            choices={mappings.map(({ value, label }) => ({ value, label }))}
            value={draft.mapping}
            disabled={disabled || busy || readingTemplate}
            onReading={onReading}
            onChange={(value) =>
              // A read can end after another template is chosen.
              amend((now) => (now.template === draft.template ? { ...now, mapping: value } : now))
            }
          />
          <Label>
            Value
            <Input
              value={draft.value}
              maxLength={256}
              disabled={disabled || busy}
              // TODO(#1968): drops a mapping read since this was drawn.
              onChange={(event) => setDraft({ ...draft, value: event.target.value })}
            />
          </Label>
        </>
      )}
      {template && changed && (
        <FieldChanged
          label={template.label}
          now={added.value}
          disabled={disabled || busy || reading}
          onKeep={() => setDraft({ ...draft, over: added, sent: undefined })}
          onTake={reset}
        />
      )}
      <SaveRow
        label="Add parameter"
        disabled={disabled || reading || !template || !mapping || !draft.value.trim() || changed}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={add}
      />
    </>
  )
}
