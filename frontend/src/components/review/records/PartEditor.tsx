import {
  referenceKey,
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type RecordChangeDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import { useState, type RefObject } from 'react'
import { Banner, Button, Link, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { MappingPicker } from '#/components/capture/MappingPicker'
import { useReadCount } from '#/capture/useReadCount'
import { CheckboxLabel, Fieldset, Input, Label } from '#/forms'
import { batchHref } from '#/navigation/batch-route'
import { savedUnseen, settleDraft } from '#/records/field-draft'
import { categoryChoices, existingPk, linkChoices } from '#/records/catalogue-drafts'
import { useLastShown } from '#/records/useLastShown'
import { FieldChanged } from '#/components/capture/FieldChanged'
import {
  SaveRow,
  sendNoted,
  useDraft,
  useFieldDraft,
  useRecordSave,
  useShownAtPick,
  type Save,
} from './draft'
import { KeptForm } from './KeptForm'
import { ParameterEditor, NewParameter, templateLabel } from './ParameterEditor'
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
  /** The batch no longer has the Part's record. */
  dropped: boolean
  /** The record's title, which takes the focus when a parameter goes with it. */
  recordTitle: RefObject<HTMLElement | null>
}

const partParameters = (spec: CapturePartSpecDto) => spec.parameters

const parameterKey = ({ template }: Parameter) => referenceKey(template)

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
  dropped,
  recordTitle,
}: Props) {
  const target = { kind: 'part' as const, part_subject_id: partId }
  const reuse = record?.reuse
  const reasoning = record?.category_reason
  const reusing = useRecordSave(batch, save)
  const parameters = useLastShown(spec, partParameters, parameterKey)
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
        onSave={(value, base, send) =>
          send({ kind: 'record', target, operation: { op: 'set_name', value, base } })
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
        onSave={(value, _base, send) =>
          send({
            kind: 'record',
            target,
            operation: { op: 'set_tags', tags: tagList(value), base: spec.tags },
          })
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
        {parameters.map(({ row, current }) => {
          const key = parameterKey(row)
          return (
            <KeptForm
              key={key}
              view={current ? { batch, parameter: row } : null}
              why={(shown) => `${templateLabel(shown.batch, row)} was removed from this Part.`}
              disabled={disabled}
              report={reportFor(`parameter:${key}`)}
              dropped={dropped}
              recordTitle={recordTitle}
            >
              {(view, form) => (
                <ParameterEditor
                  {...view}
                  partId={partId}
                  save={save}
                  disabled={form.disabled}
                  report={form.reportFor('value')}
                />
              )}
            </KeptForm>
          )
        })}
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
        The Part’s image is confirmed in{' '}
        <Link href={batchHref(batch.id, { tab: 'processing', step: 'images' })}>
          Processing › Images
        </Link>
        .
      </Small>
    </>
  )
}

// TODO(#1421): a saved tag that contains a comma is split in two.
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
  /** The form the server stores, which is sent. */
  normalize?: (value: string) => string
  /** Sends the value over `base`, the saved one it replaces. */
  onSave: (
    value: string,
    base: string,
    send: ReturnType<typeof useRecordSave>['send'],
  ) => ReturnType<Save>
  save: Save
}) {
  const draft = useFieldDraft(saved, report, { normalize })
  const { value, changed } = draft
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  return (
    <>
      <Label>
        {label}
        <Input
          value={value}
          maxLength={maxLength}
          disabled={disabled || busy}
          onChange={(event) => draft.setValue(event.target.value)}
        />
      </Label>
      {hint && <Small>{hint}</Small>}
      {changed && (
        <FieldChanged
          label={label}
          now={saved || 'empty'}
          disabled={disabled || busy}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      <SaveRow
        label={`Save ${label.toLowerCase()}`}
        disabled={disabled || !draft.dirty || changed || (required && !value.trim())}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void draft.save((next, base) => onSave(next, base, send))}
      />
    </>
  )
}

/** Parameters by `referenceKey` of their template: `pk:<pk>` or `draft:<id>`. */

/** The PKs or draft IDs among dropped parameter keys (`pk:<pk>` or `draft:<id>`). */
function droppedKeys(drop: readonly string[], prefix: 'pk:' | 'draft:') {
  return drop.flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : []))
}

type Parameter = CapturePartSpecDto['parameters'][number]

type CategoryDraft = {
  category: string
  mappings: Record<string, string>
  /** Each dropped parameter as the operator saw it, so a value saved since is not dropped unseen. */
  drop: Record<string, Parameter>
  /** The category the move was started from, sent so a move saved meanwhile is not undone. */
  from?: CapturePartSpecDto['category']
  /** The category this form last sent, whose answer may have been lost. */
  sent?: CapturePartSpecDto['category']
}

const NO_MOVE: CategoryDraft = { category: '', mappings: {}, drop: {} }

/** A copy of `record` without `key`. */
function without<T>(record: Record<string, T>, key: string) {
  const { [key]: _removed, ...rest } = record
  return rest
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
  const current = referenceKey(spec.category)

  const isCurrent = (choice: string) =>
    categoryChoices(batch).some(
      (item) => item.value === choice && referenceKey(item.reference) === current,
    )

  const [draft, setDraft, , reset, { reading, setReading, amend }] = useDraft<CategoryDraft>(
    NO_MOVE,
    report,
    (value) => isCurrent(value.category),
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  // Observed categories and the batch's category drafts, so a Part can move into a draft.
  const categories = categoryChoices(batch).filter(
    (item) => referenceKey(item.reference) !== current,
  )
  const category = categories.find((item) => item.value === draft.category)
  const [readingCategory, setReadingCategory] = useState(false)
  const onReading = useReadCount(setReading)
  const [shown, onCategory] = useShownAtPick(spec.category, (now) => {
    setReadingCategory(now)
    onReading(now)
  })
  const from = draft.from ?? shown
  const moved =
    !busy &&
    category !== undefined &&
    savedUnseen(
      settleDraft({ value: category.reference, base: from, sent: draft.sent }, spec.category),
      spec.category,
    )
  const droppedChanged = busy
    ? []
    : spec.parameters.filter((parameter) => {
        const read = draft.drop[referenceKey(parameter.template)] as Parameter | undefined
        return read !== undefined && read.value !== parameter.value
      })

  const linked = spec.parameters.map((parameter) => {
    const key = referenceKey(parameter.template)
    const links = category ? linkChoices(batch, category.reference, parameter.template) : []
    const value = draft.mappings[key] ?? ''
    const link = links.find((item) => item.value === value)
    return { parameter, key, links, value, link, dropped: key in draft.drop }
  })
  const outdated = linked.some(({ value, link, dropped }) => value && !link && !dropped)

  function submit() {
    if (!category) {
      return
    }
    const mappings = linked.flatMap(({ parameter, link, dropped }) => {
      if (!link || dropped) {
        return []
      }
      const template = parameter.template
      return [
        'pk' in template
          ? { template_pk: template.pk, category_mapping: link.reference }
          : { template_draft_id: template.draft_id, category_mapping: link.reference },
      ]
    })
    const drops = spec.parameters.filter(
      (parameter) => referenceKey(parameter.template) in draft.drop,
    )
    const dropped = drops.map((parameter) => referenceKey(parameter.template))
    const droppedDrafts = droppedKeys(dropped, 'draft:')
    const change: RecordChangeDto = {
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: category.reference,
        parameter_mappings: mappings,
        drop_parameters: droppedKeys(dropped, 'pk:'),
        ...(droppedDrafts.length ? { drop_draft_parameters: droppedDrafts } : {}),
        base: spec.category,
        base_dropped: drops,
      },
    }
    void sendNoted(amend, category.reference, draft.sent, () => send(change))
  }

  return (
    <Fieldset>
      <legend>Category</legend>
      <CategoryPicker
        batch={batch}
        label="Move to category"
        use="part"
        placeholder="Choose a category…"
        fixed={[
          {
            value: '',
            label: `Keep ${specReferenceLabel(batch, spec.category) ?? 'the current category'}`,
          },
        ]}
        exclude={spec.category}
        value={draft.category}
        disabled={disabled || busy}
        onReading={onCategory}
        onChange={(value) =>
          setDraft(
            value ? { category: value, mappings: {}, drop: {}, from, sent: draft.sent } : NO_MOVE,
          )
        }
      />
      {moved && (
        <FieldChanged
          label="Category"
          now={specReferenceLabel(batch, spec.category) ?? 'a category no longer in this batch'}
          disabled={disabled || busy || reading}
          onKeep={() => setDraft({ ...draft, from: spec.category, sent: undefined })}
          onTake={reset}
        />
      )}
      {category &&
        linked.map(({ parameter, key, links, value, dropped }) => {
          const name = templateLabel(batch, parameter)
          return (
            <div key={key}>
              <MappingPicker
                key={`${existingPk(category.reference)}:${existingPk(parameter.template)}`}
                batch={batch}
                category={existingPk(category.reference)}
                template={existingPk(parameter.template)}
                label={`${name} in ${category.label}`}
                clearable
                placeholder="Choose a mapping…"
                choices={links.map((link) => ({ value: link.value, label: link.label }))}
                value={value}
                disabled={disabled || busy || readingCategory || dropped}
                onReading={onReading}
                onChange={(next) =>
                  // A read can end after another category is chosen.
                  amend((now) =>
                    now.category === draft.category
                      ? { ...now, mappings: { ...now.mappings, [key]: next } }
                      : now,
                  )
                }
              />
              <CheckboxLabel>
                <input
                  type="checkbox"
                  checked={dropped}
                  disabled={disabled || busy || reading}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      drop: event.target.checked
                        ? { ...draft.drop, [key]: parameter }
                        : without(draft.drop, key),
                    })
                  }
                />
                Drop {name}
              </CheckboxLabel>
              {droppedChanged.includes(parameter) && (
                <FieldChanged
                  label={name}
                  now={parameter.value}
                  disabled={disabled || busy || reading}
                  onKeep={() => setDraft({ ...draft, drop: { ...draft.drop, [key]: parameter } })}
                  onTake={() => setDraft({ ...draft, drop: without(draft.drop, key) })}
                />
              )}
            </div>
          )
        })}
      <SaveRow
        label="Save category"
        disabled={
          disabled || reading || !category || moved || outdated || droppedChanged.length > 0
        }
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={submit}
      />
      <Small>A category drafted in this batch is listed with “(new)”.</Small>
    </Fieldset>
  )
}
