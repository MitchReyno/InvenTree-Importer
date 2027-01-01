import { useEffect, useState } from 'react'
import type { CaptureCatalogueDraftRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { CheckboxLabel, Fieldset, Input, Label } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { FieldChanged } from '#/components/capture/FieldChanged'
import {
  DRAFT_KIND_LABELS,
  NO_DRAFT_EDITS,
  TOP_LEVEL_CHOICE,
  draftConflicts,
  draftEditChange,
  draftOf,
  draftRetireChange,
  draftTextWith,
  editDraft,
  keepDraftEdit,
  settledDraftEdits,
  takeSavedDraft,
  type DraftEdits,
  type DraftField,
  type DraftText,
} from '#/records/catalogue-drafts'
import { SaveRow, useRecordSave, useShownAtPick, type Save } from './draft'

type Draft = CaptureCatalogueDraftRecordDto

type Props = {
  batch: CaptureSnapshotDto
  draftId: string
  unapplied: boolean
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

const FIELD_NAMES: Record<DraftField, string> = {
  name: 'Name',
  parent: 'Parent category',
  units: 'Units',
  choices: 'Choices',
  checkbox: 'Checkbox',
}

const isDirty = (edits: DraftEdits) => Object.keys(edits.bases).length > 0

/**
 * The fields the operator changed, each with the saved value it began from. An edit the saved
 * draft catches up with is done; one whose field was saved otherwise since is a conflict.
 */
function useDraftEdits(saved: Draft | undefined, report: (dirty: boolean) => void) {
  const [edits, setEdits] = useState<DraftEdits>(NO_DRAFT_EDITS)
  const settled = saved ? settledDraftEdits(edits, saved) : edits
  if (settled !== edits) {
    setEdits(settled)
  }
  const dirty = isDirty(settled)
  // A pick still being read is unsaved, as in `useFieldDraft`.
  const [reading, setReading] = useState(false)
  const unsaved = dirty || reading
  // A saved draft that catches up with the edits makes them clean with no event here.
  useEffect(() => {
    report(unsaved)
  }, [unsaved, report])
  useReportDirty(unsaved, report)

  function update(next: DraftEdits) {
    setEdits(next)
    report(isDirty(next) || reading)
  }

  return { edits: settled, dirty, update, reading, setReading }
}

/**
 * Edits or retires one catalogue draft. A save sends only the fields the operator changed, each
 * with the value it began from, so a field saved meanwhile is kept. A field saved meanwhile in one
 * they changed is shown, and nothing is sent until they keep or take each.
 */
export function CatalogueDraftEditor({ batch, draftId, unapplied, save, disabled, report }: Props) {
  const saved = draftOf(batch, draftId)
  const { edits, dirty, update, reading, setReading } = useDraftEdits(saved, report)
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const [atPick, onReading] = useShownAtPick(saved, setReading)
  const [invalid, setInvalid] = useState('')
  if (!saved) {
    return <Small>This draft was retired.</Small>
  }
  const off = disabled || busy
  const kind = DRAFT_KIND_LABELS[saved.kind]
  const shown = draftTextWith(saved, edits)
  const conflicts = draftConflicts(edits, batch, saved)

  const type = (patch: Partial<DraftText>, over = saved) => {
    setInvalid('')
    update(editDraft(edits, saved, patch, over))
  }

  async function saveDraft() {
    if (!saved) {
      return
    }
    const result = draftEditChange(batch, saved, edits)
    if ('problem' in result) {
      setInvalid(result.problem)
      return
    }
    if (await send(result.change)) {
      update(NO_DRAFT_EDITS)
    }
  }

  const unappliedNote = unapplied && (
    <Small>
      Not created by this deployment: it isn’t set up to add catalogue records to InvenTree. The
      draft is kept with this batch.
    </Small>
  )
  const retire = (
    <Button
      size="sm"
      variant="ghost"
      disabled={off || reading || dirty}
      onClick={() => void send(draftRetireChange(saved))}
    >
      Retire this draft
    </Button>
  )

  if (saved.kind === 'category_parameter') {
    return (
      <>
        <Small>A link is fixed once drafted; retire it and draft another to change it.</Small>
        {unappliedNote}
        {retire}
        {problem && <Small role="alert">{problem}</Small>}
      </>
    )
  }

  /** A field saved by someone else since the operator began editing it. */
  const changed = (field: DraftField) => {
    const conflict = conflicts.find((item) => item.field === field)
    return (
      conflict && (
        <FieldChanged
          label={FIELD_NAMES[field]}
          now={conflict.now}
          disabled={off || reading}
          onKeep={() => update(keepDraftEdit(edits, saved, field))}
          onTake={() => update(takeSavedDraft(edits, field))}
        />
      )
    )
  }

  return (
    <Fieldset>
      <legend>New {kind}</legend>
      {unappliedNote}
      <Label>
        Name
        <Input
          value={shown.name}
          maxLength={100}
          disabled={off}
          onChange={(event) => type({ name: event.target.value })}
        />
      </Label>
      {changed('name')}
      {saved.kind === 'category' && (
        <>
          <CategoryPicker
            batch={batch}
            label="Parent category"
            use="parent"
            placeholder="Choose a parent…"
            fixed={TOP_LEVEL_CHOICE}
            exclude={{ draft_id: saved.draft_id, kind: 'category' }}
            value={shown.parent}
            disabled={off}
            onReading={onReading}
            onChange={(value) => type({ parent: value }, atPick)}
          />
          {changed('parent')}
        </>
      )}
      {saved.kind === 'parameter_template' && (
        <>
          <Label>
            Units
            <Input
              value={shown.units}
              maxLength={25}
              disabled={off}
              onChange={(event) => type({ units: event.target.value })}
            />
          </Label>
          {changed('units')}
          <Label>
            Choices
            <Input
              value={shown.choices}
              disabled={off}
              onChange={(event) => type({ choices: event.target.value })}
            />
          </Label>
          <Small>Separate choices with commas; a choice can’t contain one.</Small>
          {changed('choices')}
          <CheckboxLabel>
            <input
              type="checkbox"
              checked={shown.checkbox}
              disabled={off}
              onChange={(event) => type({ checkbox: event.target.checked })}
            />
            Checkbox
          </CheckboxLabel>
          {changed('checkbox')}
        </>
      )}
      {invalid && <Small role="alert">{invalid}</Small>}
      <SaveRow
        disabled={off || reading || !dirty || conflicts.length > 0}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void saveDraft()}
      >
        {retire}
      </SaveRow>
    </Fieldset>
  )
}
