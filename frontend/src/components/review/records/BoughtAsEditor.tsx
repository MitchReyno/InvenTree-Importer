import { useState } from 'react'
import { sameValue, type BoughtAsDto, type CaptureSnapshotDto } from '@invimport/contracts'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { ChoicePicker } from '#/forms'
import { boughtAsChoices, pickedValue, type BoughtAsRead } from '#/records/bought-as'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  read: BoughtAsRead
  /** The newest read, which `read` can be behind once the form is kept as it was. */
  latest: BoughtAsRead | undefined
  /** `read` is of the batch as it is now. */
  ready: boolean
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** The operator's choice of supplier part for one lot. It is saved with what it was made for. */
export function BoughtAsEditor({
  batch,
  lotId,
  read,
  latest,
  ready,
  save,
  disabled,
  report,
}: Props) {
  const draft = useFieldDraft<BoughtAsDto | null>(read.chosen, report, {
    // The answer to a save can be lost, and the choice then shows up in the next read.
    landed: (choice) => latest !== undefined && sameValue(choice, latest.chosen),
  })
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const choices = boughtAsChoices(read)
  const picked = pickedValue(read, draft.value)
  const known = picked === '' || choices.some(({ value }) => value === picked)
  // Kept because an unsaved choice InvenTree no longer offers has no other name to show.
  const [label, setLabel] = useState('')
  const missing =
    draft.dirty && !known && label
      ? [{ value: picked, label: `${label} (not offered now)`, disabled: true }]
      : []

  const confirm = () =>
    draft.save((choice, base) =>
      send({ kind: 'choose_bought_as', lot_id: lotId, basis: read.basis, choice, base }),
    )

  return (
    <>
      <ChoicePicker
        label="This lot was bought as"
        clearable
        noun="supplier parts"
        placeholder="Choose what it was bought as…"
        choices={[
          ...missing,
          ...choices.map((option) => ({ value: option.value, label: option.label })),
        ]}
        value={picked}
        disabled={disabled || busy}
        onChange={(next) => {
          const option = choices.find(({ value }) => value === next)
          setLabel(option?.label ?? '')
          draft.setValue(option?.choice ?? null)
        }}
      />
      {draft.changed && (
        <FieldChanged
          label="What it was bought as"
          now={
            choices.find(({ value }) => value === pickedValue(read, read.chosen))?.label ??
            'nothing chosen'
          }
          disabled={disabled || busy}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      <SaveRow
        label="Save what it was bought as"
        disabled={disabled || !ready || !draft.dirty || draft.changed || !known}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void confirm()}
      />
    </>
  )
}
