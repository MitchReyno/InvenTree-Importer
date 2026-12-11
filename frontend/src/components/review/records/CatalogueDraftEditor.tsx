import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Banner, Button, Small } from '#/components/ui'
import { CheckboxLabel, ChoicePicker, Fieldset, Input, Label } from '#/forms'
import { observed, referenceTo } from '#/records/model'
import {
  DRAFT_KIND_LABELS,
  draftConflicts,
  draftOf,
  draftRetireChange,
  draftUpdateChange,
  draftValueText,
  rebaseDraft,
  type DraftValues,
} from '#/records/catalogue-drafts'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

const FIELD_NAMES: Record<string, string> = {
  name: 'Name',
  parent: 'Parent category',
  units: 'Units',
  choices: 'Choices',
  checkbox: 'Checkbox',
}

const TOP_LEVEL = 'top'

/**
 * Edits or retires one catalogue draft. Each change is sent with the value the editor started
 * from, and a field someone else has saved since must be kept or given up before Save.
 */
export function CatalogueDraftEditor({ batch, record, save, disabled, report }: Props) {
  const reference = record.catalogue_draft!
  const saved = draftOf(batch, reference.draft_id)
  const savedValues = (saved?.value ?? {}) as DraftValues
  const [edited, setEdited, dirty, reset, base, rebase] = useDraft<DraftValues>(savedValues, report)
  // The draft as the editor started from it, whose values an update sends as its bases.
  const startedFrom = saved && ({ ...saved, value: base } as typeof saved)
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  if (!saved || !startedFrom) {
    return <Small>This draft was retired.</Small>
  }
  const conflicts = draftConflicts(startedFrom, saved, edited)
  const kind = DRAFT_KIND_LABELS[saved.kind]
  const unapplied = record.catalogue_unapplied && (
    <Small>
      Not created by this deployment yet: creating a {kind} needs the fifth effects version, which
      isn’t provisioned yet. The draft is kept with this batch.
    </Small>
  )
  const retire = (
    <Button
      size="sm"
      variant="ghost"
      disabled={disabled || busy || dirty}
      onClick={() => void send(draftRetireChange(saved))}
    >
      Retire this draft
    </Button>
  )

  if (saved.kind === 'category_parameter') {
    return (
      <>
        <Small>A link is fixed once drafted; retire it and draft another to change it.</Small>
        {unapplied}
        {retire}
        {problem && <Small role="alert">{problem}</Small>}
      </>
    )
  }

  const set = (field: string, value: unknown) => setEdited({ ...edited, [field]: value })

  const categories = [
    ...observed(batch, 'category').map((item) => ({
      value: item.id,
      label: item.label,
      reference: referenceTo(item) as unknown,
    })),
    ...(batch.catalogue_drafts ?? [])
      .filter((item) => item.kind === 'category' && item.draft_id !== saved.draft_id)
      .map((item) => ({
        value: `draft:${item.draft_id}`,
        label: draftValueText(batch, 'parent', { draft_id: item.draft_id, kind: 'category' }),
        reference: { draft_id: item.draft_id, kind: 'category' } as unknown,
      })),
  ]
  const parent = edited.parent as { draft_id?: string; observation_id?: string } | null
  const parentValue =
    parent === null || parent === undefined
      ? TOP_LEVEL
      : parent.draft_id
        ? `draft:${parent.draft_id}`
        : (parent.observation_id ?? TOP_LEVEL)

  return (
    <Fieldset>
      <legend>New {kind}</legend>
      {unapplied}
      <Label>
        Name
        <Input
          value={String(edited.name ?? '')}
          maxLength={100}
          disabled={disabled || busy}
          onChange={(event) => set('name', event.target.value)}
        />
      </Label>
      {saved.kind === 'category' && (
        <ChoicePicker
          label="Parent category"
          noun="categories"
          placeholder="Choose a parent…"
          choices={[
            { value: TOP_LEVEL, label: 'Top level' },
            ...categories.map(({ value, label }) => ({ value, label })),
          ]}
          value={parentValue}
          disabled={disabled || busy}
          onChange={(value) =>
            set(
              'parent',
              value === TOP_LEVEL
                ? null
                : (categories.find((item) => item.value === value)?.reference ?? null),
            )
          }
        />
      )}
      {saved.kind === 'parameter_template' && (
        <>
          <Label>
            Units
            <Input
              value={String(edited.units ?? '')}
              maxLength={25}
              disabled={disabled || busy || edited.checkbox === true}
              onChange={(event) =>
                set('units', event.target.value.trim() ? event.target.value : null)
              }
            />
          </Label>
          <Label>
            Choices
            <Input
              value={(edited.choices as string[]).join(', ')}
              disabled={disabled || busy}
              onChange={(event) =>
                set(
                  'choices',
                  event.target.value
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean),
                )
              }
            />
          </Label>
          <Small>Separate choices with commas; a choice can’t contain one.</Small>
          <CheckboxLabel>
            <input
              type="checkbox"
              checked={edited.checkbox === true}
              disabled={disabled || busy}
              onChange={(event) => set('checkbox', event.target.checked)}
            />
            Checkbox
          </CheckboxLabel>
          {edited.checkbox === true && edited.units !== null && (
            <Small role="alert">A checkbox template has no units. Clear the units first.</Small>
          )}
        </>
      )}
      {conflicts.map((field) => (
        <Banner key={field} tone="warn">
          {FIELD_NAMES[field] ?? field} changed since you started editing: now{' '}
          {draftValueText(batch, field, savedValues[field])}.{' '}
          <Button
            size="sm"
            variant="link"
            onClick={() => rebase(rebaseDraft(startedFrom, saved, edited))}
          >
            Keep mine
          </Button>{' '}
          <Button size="sm" variant="link" onClick={reset}>
            Take the new value
          </Button>
        </Banner>
      ))}
      <SaveRow
        disabled={disabled || !dirty || conflicts.length > 0 || !String(edited.name ?? '').trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => {
          const change = draftUpdateChange(startedFrom, edited)
          if (change) {
            void send(change)
          }
        }}
      >
        {retire}
      </SaveRow>
    </Fieldset>
  )
}
