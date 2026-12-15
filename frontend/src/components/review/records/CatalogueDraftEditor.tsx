import { useEffect, useState } from 'react'

import type { CaptureCatalogueDraftRecordDto, CaptureSnapshotDto } from '@invimport/contracts'

import { StockFieldChanged } from '#/components/capture/StockFieldChanged'
import { Button, Small } from '#/components/ui'
import { CheckboxLabel, ChoicePicker, Fieldset, Input, Label } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import {
  categoryChoices,
  DRAFT_KIND_LABELS,
  draftConflicts,
  draftEditChange,
  draftOf,
  draftRetireChange,
  draftTextWith,
  editDraft,
  keepDraftEdit,
  NO_DRAFT_EDITS,
  settledDraftEdits,
  takeSavedDraft,
  TOP_LEVEL,
  type DraftEdits,
  type DraftField,
  type DraftText,
} from '#/records/catalogue-drafts'

import { SaveRow, useRecordSave, type Save } from './draft'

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
  // A saved draft that catches up with the edits makes them clean with no event here.
  useEffect(() => {
    report(dirty)
  }, [dirty, report])
  useReportDirty(dirty, report)

  function update(next: DraftEdits) {
    setEdits(next)
    report(isDirty(next))
  }

  return { edits: settled, dirty, update }
}

/**
 * Edits or retires one catalogue draft. A save sends only the fields the operator changed, each
 * with the value it began from, so a field saved meanwhile is kept. A field saved meanwhile in one
 * they changed is shown, and nothing is sent until they keep or take each.
 */
export function CatalogueDraftEditor({ batch, draftId, unapplied, save, disabled, report }: Props) {
  const saved = draftOf(batch, draftId)
  const { edits, dirty, update } = useDraftEdits(saved, report)
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const [invalid, setInvalid] = useState('')
  if (!saved) {
    return <Small>This draft was retired.</Small>
  }
  const off = disabled || busy
  const kind = DRAFT_KIND_LABELS[saved.kind]
  const shown = draftTextWith(saved, edits)
  const conflicts = draftConflicts(edits, batch, saved)

  const type = (patch: Partial<DraftText>) => {
    setInvalid('')
    update(editDraft(edits, saved, patch))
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
      Not created by this deployment yet: creating a {kind} needs the fifth effects version, which
      isn’t provisioned yet. The draft is kept with this batch.
    </Small>
  )
  const retire = (
    <Button
      size="sm"
      variant="ghost"
      disabled={off || dirty}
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
        <StockFieldChanged
          label={FIELD_NAMES[field]}
          now={conflict.now}
          disabled={off}
          onKeep={() => update(keepDraftEdit(edits, saved, field))}
          onTake={() => update(takeSavedDraft(edits, field))}
        />
      )
    )
  }

  const parents = categoryChoices(batch).filter((item) => item.value !== `draft:${saved.draft_id}`)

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
          <ChoicePicker
            label="Parent category"
            noun="categories"
            placeholder="Choose a parent…"
            choices={[
              { value: TOP_LEVEL, label: 'Top level' },
              ...parents.map(({ value, label }) => ({ value, label })),
            ]}
            value={shown.parent}
            disabled={off}
            onChange={(value) => type({ parent: value })}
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
        disabled={off || !dirty || conflicts.length > 0}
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
