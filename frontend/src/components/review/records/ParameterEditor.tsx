import {
  isDraftReference,
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import { mappingsFor, partTemplates, referenceTo } from '#/records/model'
import { Button } from '#/components/ui'
import { ChoicePicker, Input, Label } from '#/forms'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'
import { useRecordSaving } from '#/context'

type Parameter = CapturePartSpecDto['parameters'][number]

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  parameter: Parameter
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

const templateLabel = (batch: CaptureSnapshotDto, parameter: Parameter) =>
  specReferenceLabel(batch, parameter.template) ?? 'A template no longer in this batch'

/** The record a parameter is, by its template's PK or draft identity. */
export function parameterTarget(partId: string, template: Parameter['template']) {
  return isDraftReference(template)
    ? { kind: 'parameter' as const, part_subject_id: partId, template_draft_id: template.draft_id }
    : { kind: 'parameter' as const, part_subject_id: partId, template_pk: template.pk }
}

/** One parameter on one Part: change its value or remove it. */
export function ParameterEditor({ batch, partId, parameter, save, disabled, report }: Props) {
  const [value, setValue, dirty, , baseValue] = useDraft(parameter.value, report)
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const { saving } = useRecordSaving()
  const name = templateLabel(batch, parameter)
  const target = parameterTarget(partId, parameter.template)
  // A parameter on a draft says what it was edited from, so a newer value is refused.
  const drafted =
    isDraftReference(parameter.template) || isDraftReference(parameter.category_mapping)
  return (
    <>
      <Label>
        {name}
        <Input
          value={value}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => setValue(event.target.value)}
        />
      </Label>
      <SaveRow
        label={`Save ${name}`}
        disabled={disabled || !dirty || !value.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={async () => {
          const trimmed = value.trim()
          const saved = await send({
            kind: 'record',
            target,
            operation: {
              op: 'set_parameter',
              template: parameter.template,
              category_mapping: parameter.category_mapping,
              value: trimmed,
              ...(drafted ? { base: { ...parameter, value: baseValue } } : {}),
            },
          })
          // Keep what the server stored, so the accepted value reads as saved.
          if (saved) {
            setValue(trimmed)
          }
        }}
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || busy || saving}
          onClick={() =>
            void send({ kind: 'record', target, operation: { op: 'remove_parameter' } })
          }
        >
          Remove {name}
        </Button>
      </SaveRow>
    </>
  )
}

type NewDraft = { template: string; mapping: string; value: string }

/** Adds a parameter from an observed template mapped in the Part's category. */
export function NewParameter({
  batch,
  partId,
  spec,
  save,
  disabled,
  report,
}: Omit<Props, 'parameter'> & { spec: CapturePartSpecDto }) {
  const [draft, setDraft, , reset] = useDraft<NewDraft>(
    { template: '', mapping: '', value: '' },
    report,
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const used = new Set(
    spec.parameters.flatMap((item) => ('pk' in item.template ? [item.template.pk] : [])),
  )
  const templates = partTemplates(batch).filter((item) => !used.has(item.pk))
  const template = templates.find((item) => item.id === draft.template)
  // A draft category has no existing mappings; its parameters come from draft links.
  const mappings =
    template && 'pk' in spec.category ? mappingsFor(batch, spec.category.pk, template.pk) : []
  const mapping = mappings.find((item) => item.id === draft.mapping)
  return (
    <>
      <ChoicePicker
        label="Add a parameter"
        clearable
        noun="templates"
        placeholder="Choose an observed template…"
        choices={templates.map((item) => ({ value: item.id, label: item.label }))}
        value={draft.template}
        disabled={disabled || busy}
        onChange={(value) => setDraft({ ...draft, template: value, mapping: '' })}
      />
      {template && (
        <>
          <ChoicePicker
            label="Mapping in this category"
            clearable
            noun="mappings"
            placeholder="Choose a mapping…"
            choices={mappings.map((item) => ({ value: item.id, label: item.label }))}
            value={draft.mapping}
            disabled={disabled || busy}
            onChange={(value) => setDraft({ ...draft, mapping: value })}
          />
          <Label>
            Value
            <Input
              value={draft.value}
              maxLength={256}
              disabled={disabled || busy}
              onChange={(event) => setDraft({ ...draft, value: event.target.value })}
            />
          </Label>
        </>
      )}
      <SaveRow
        label="Add parameter"
        disabled={disabled || !template || !mapping || !draft.value.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() =>
          void (
            template &&
            mapping &&
            send({
              kind: 'record',
              target: { kind: 'parameter', part_subject_id: partId, template_pk: template.pk },
              operation: {
                op: 'set_parameter',
                template: referenceTo(template),
                category_mapping: referenceTo(mapping),
                value: draft.value.trim(),
              },
            })
          )
        }
      />
    </>
  )
}
