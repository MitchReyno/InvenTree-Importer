import {
  referenceKey,
  specReferenceLabel,
  type BatchRecordDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'

import { Banner, Button, Link, Small } from '#/components/ui'
import { CheckboxLabel, ChoicePicker, Fieldset, Input, Label } from '#/forms'
import { batchHref } from '#/navigation/batch-route'
import { categoryChoices, linkChoices } from '#/records/catalogue-drafts'

import { SaveRow, useDraft, useRecordSave, type Save } from './draft'
import { NewParameter, ParameterEditor } from './ParameterEditor'
import { PartDescriptionField } from './PartDescriptionField'
import { SourcingEditor } from './SourcingEditor'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  spec: CapturePartSpecDto
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
  /** Some draft on the page is unsaved, such as one of this Part's fields or a question. */
  dirty?: boolean
  /**
   * The Part's record: the existing Part its step did not reuse, its category reasoning and who
   * set its fields.
   */
  record?: Pick<BatchRecordDto, 'reuse' | 'category_reason'> &
    Partial<Pick<BatchRecordDto, 'fields'>>
}

/** One Part's own fields; each section saves on its own and says what it applies to. */
export function PartEditor({
  batch,
  partId,
  spec,
  save,
  disabled,
  reportFor,
  dirty = false,
  record,
}: Props) {
  const target = { kind: 'part' as const, part_subject_id: partId }
  const reuse = record?.reuse
  const reasoning = record?.category_reason
  const reusing = useRecordSave(batch, save)
  return (
    <>
      {reuse && (
        <Banner tone="info" icon="≈">
          Not reusing {reuse.label}: {reuse.reason}{' '}
          <Button
            size="sm"
            variant="link"
            disabled={disabled || dirty || reusing.busy}
            onClick={() =>
              void reusing.send({
                kind: 'part',
                id: partId,
                choice: { mode: 'set', value: reuse.reference },
              })
            }
          >
            Use {reuse.label} instead
          </Button>
          {/* Reusing replaces this Part's record, so its unsaved drafts would be lost. */}
          {dirty && <Small> Save or discard this Part’s changes first.</Small>}
          {reusing.problem && <Small role="alert"> {reusing.problem}</Small>}
          {reusing.retry && (
            <Button size="sm" variant="ghost" onClick={() => void reusing.retry?.()}>
              Load current values
            </Button>
          )}
        </Banner>
      )}
      <TextField
        batch={batch}
        label="Name"
        saved={spec.name}
        maxLength={256}
        disabled={disabled}
        report={reportFor('name')}
        normalize={(value) => value.trim()}
        onSave={(value, send) =>
          send({ kind: 'record', target, operation: { op: 'set_name', value } })
        }
        save={save}
        required
      />
      <PartDescriptionField
        batch={batch}
        partId={partId}
        saved={spec.description ?? ''}
        field={record?.fields?.find((item) => item.name === 'description')}
        save={save}
        disabled={disabled}
        report={reportFor('description')}
      />
      <TextField
        batch={batch}
        label="Tags"
        hint="Separate tags with commas."
        saved={spec.tags.join(', ')}
        maxLength={3300}
        disabled={disabled}
        report={reportFor('tags')}
        normalize={(value) => tagList(value).join(', ')}
        onSave={(value, send) =>
          send({ kind: 'record', target, operation: { op: 'set_tags', tags: tagList(value) } })
        }
        save={save}
      />
      <CategoryField
        batch={batch}
        partId={partId}
        spec={spec}
        save={save}
        disabled={disabled}
        report={reportFor('category')}
      />
      {reasoning && (
        <Small>
          {[
            reasoning.reason && `Chosen because ${reasoning.reason.replace(/\.$/, '')}.`,
            reasoning.alternative &&
              `Alternative considered: ${reasoning.alternative.name}${reasoning.alternative.reason ? ` (${reasoning.alternative.reason.replace(/\.$/, '')})` : ''}.`,
          ]
            .filter(Boolean)
            .join(' ')}
        </Small>
      )}
      <Fieldset>
        <legend>Parameters</legend>
        {spec.parameters.length === 0 && <Small>No parameters.</Small>}
        {spec.parameters.map((parameter) => (
          <ParameterEditor
            key={referenceKey(parameter.template)}
            batch={batch}
            partId={partId}
            parameter={parameter}
            save={save}
            disabled={disabled}
            report={reportFor(`parameter:${referenceKey(parameter.template)}`)}
          />
        ))}
        <NewParameter
          batch={batch}
          partId={partId}
          spec={spec}
          save={save}
          disabled={disabled}
          report={reportFor('parameter:new')}
        />
      </Fieldset>
      <Fieldset>
        <legend>Sourcing</legend>
        <SourcingEditor
          batch={batch}
          partId={partId}
          role="manufacturer"
          current={
            spec.manufacturer && { company: spec.manufacturer.company, code: spec.manufacturer.mpn }
          }
          save={save}
          disabled={disabled}
          report={reportFor('manufacturer')}
        />
        <SourcingEditor
          batch={batch}
          partId={partId}
          role="supplier"
          current={spec.supplier && { company: spec.supplier.company, code: spec.supplier.sku }}
          save={save}
          disabled={disabled}
          report={reportFor('supplier')}
        />
      </Fieldset>
      <Small>
        Part images come from evidence chosen in{' '}
        <Link href={batchHref(batch.id, { tab: 'capture' })}>Capture</Link>. Changing an existing
        InvenTree Part is not supported yet.
      </Small>
    </>
  )
}

const tagList = (value: string) => [
  ...new Set(
    value
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
  ),
]

function TextField({
  batch,
  label,
  hint,
  saved,
  maxLength,
  required = false,
  disabled,
  report,
  normalize = (value) => value,
  onSave,
  save,
}: {
  batch: CaptureSnapshotDto
  label: string
  hint?: string
  saved: string
  maxLength: number
  required?: boolean
  disabled: boolean
  report: (dirty: boolean) => void
  /** The form the server stores; it is sent, and kept as the draft once accepted. */
  normalize?: (value: string) => string
  onSave: (value: string, send: ReturnType<typeof useRecordSave>['send']) => Promise<boolean>
  save: Save
}) {
  const [value, setValue, dirty] = useDraft(saved, report)
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  return (
    <>
      <Label>
        {label}
        <Input
          value={value}
          maxLength={maxLength}
          disabled={disabled || busy}
          onChange={(event) => setValue(event.target.value)}
        />
      </Label>
      {hint && <Small>{hint}</Small>}
      <SaveRow
        label={`Save ${label.toLowerCase()}`}
        disabled={disabled || !dirty || (required && !value.trim())}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={async () => {
          const normalized = normalize(value)
          if (await onSave(normalized, send)) {
            setValue(normalized)
          }
        }}
      />
    </>
  )
}

/** Parameters by `referenceKey` of their template: `pk:<pk>` or `draft:<id>`. */
type Template = CapturePartSpecDto['parameters'][number]['template']

/** The PKs or draft IDs among dropped parameter keys (`pk:<pk>` or `draft:<id>`). */
function droppedKeys(drop: readonly string[], prefix: 'pk:' | 'draft:') {
  return drop.flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : []))
}

type CategoryDraft = {
  category: string
  mappings: Record<string, string>
  drop: string[]
  /** The category the move was started from, sent so a move saved meanwhile is not undone. */
  from?: CapturePartSpecDto['category']
}

/** A category change maps or drops each parameter in the new category; nothing is guessed. */
function CategoryField({
  batch,
  partId,
  spec,
  save,
  disabled,
  report,
}: {
  batch: CaptureSnapshotDto
  partId: string
  spec: CapturePartSpecDto
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}) {
  const [draft, setDraft, , reset] = useDraft<CategoryDraft>(
    { category: '', mappings: {}, drop: [] },
    report,
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const current = referenceKey(spec.category)
  // Observed categories and the batch's category drafts, so a Part can move into a draft.
  const categories = categoryChoices(batch).filter(
    (item) => referenceKey(item.reference) !== current,
  )
  const category = categories.find((item) => item.value === draft.category)

  const templateLabel = (template: Template) =>
    specReferenceLabel(batch, template) ?? 'A template no longer in this batch'

  const linksFor = (template: Template) =>
    category ? linkChoices(batch, category.reference, template) : []

  function submit() {
    if (!category) {
      return
    }
    const mappings = spec.parameters.flatMap((parameter) => {
      const key = referenceKey(parameter.template)
      const link = linksFor(parameter.template).find((item) => item.value === draft.mappings[key])
      if (!link || draft.drop.includes(key)) {
        return []
      }
      const template = parameter.template
      return [
        'pk' in template
          ? { template_pk: template.pk, category_mapping: link.reference }
          : { template_draft_id: template.draft_id, category_mapping: link.reference },
      ]
    })
    const droppedDrafts = droppedKeys(draft.drop, 'draft:')
    void send({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: category.reference,
        parameter_mappings: mappings,
        drop_parameters: droppedKeys(draft.drop, 'pk:'),
        ...(droppedDrafts.length ? { drop_draft_parameters: droppedDrafts } : {}),
        base: draft.from ?? spec.category,
      },
    })
  }

  return (
    <Fieldset>
      <legend>Category</legend>
      <ChoicePicker
        label="Move to category"
        noun="categories"
        placeholder="Choose a category…"
        choices={[
          {
            value: '',
            label: `Keep ${specReferenceLabel(batch, spec.category) ?? 'the current category'}`,
          },
          ...categories.map(({ value, label }) => ({ value, label })),
        ]}
        value={draft.category}
        disabled={disabled || busy}
        onChange={(value) =>
          setDraft({ category: value, mappings: {}, drop: [], from: draft.from ?? spec.category })
        }
      />
      {category &&
        spec.parameters.map((parameter) => {
          const name = templateLabel(parameter.template)
          const key = referenceKey(parameter.template)
          const dropped = draft.drop.includes(key)
          return (
            <div key={key}>
              <ChoicePicker
                label={`${name} in ${category.label}`}
                clearable
                noun="mappings"
                placeholder="Choose a mapping…"
                choices={linksFor(parameter.template).map(({ value, label }) => ({ value, label }))}
                value={draft.mappings[key] ?? ''}
                disabled={disabled || busy || dropped}
                onChange={(value) =>
                  setDraft({
                    ...draft,
                    mappings: { ...draft.mappings, [key]: value },
                  })
                }
              />
              <CheckboxLabel>
                <input
                  type="checkbox"
                  checked={dropped}
                  disabled={disabled || busy}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      drop: event.target.checked
                        ? [...draft.drop, key]
                        : draft.drop.filter((item) => item !== key),
                    })
                  }
                />
                Drop {name}
              </CheckboxLabel>
            </div>
          )
        })}
      <SaveRow
        label="Save category"
        disabled={disabled || !category}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={submit}
      />
      <Small>A category drafted in this batch is listed with “(new)”.</Small>
    </Fieldset>
  )
}
