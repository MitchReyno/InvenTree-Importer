import type { CaptureSnapshotDto, RecordFieldDto } from '@invimport/contracts'
import { DESCRIPTION_LIMIT, DescriptionField } from '#/components/ui'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'
import { FieldSourceChip } from './FieldSourceChip'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  saved: string
  /** The saved description's field, for its source chip. */
  field?: RecordFieldDto
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** InvenTree keeps a Part description on one line. */
function oneLine(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

/** A new Part's description with its count; a save over InvenTree's limit waits for a shorter one. */
export function PartDescriptionField({
  batch,
  partId,
  saved,
  field,
  save,
  disabled,
  report,
}: Props) {
  const {
    value,
    setValue,
    dirty,
    changed,
    reset,
    keep,
    save: saveDraft,
  } = useFieldDraft(saved, report, { normalize: oneLine })
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const normalized = oneLine(value)
  const over = Array.from(normalized).length > DESCRIPTION_LIMIT.default

  const submit = () =>
    saveDraft((next, base) =>
      send({
        kind: 'record',
        target: { kind: 'part', part_subject_id: partId },
        operation: { op: 'set_description', value: next || null, base: base || null },
      }),
    )

  return (
    <>
      <DescriptionField
        label="Description"
        value={value}
        counted={normalized}
        limit={DESCRIPTION_LIMIT.default}
        source={field && <FieldSourceChip batch={batch} label="Description" field={field} />}
        disabled={disabled || busy}
        onChange={setValue}
      />
      {changed && (
        <FieldChanged
          label="Description"
          now={saved || 'empty'}
          disabled={disabled || busy}
          onKeep={keep}
          onTake={reset}
        />
      )}
      <SaveRow
        label="Save description"
        disabled={disabled || !dirty || changed || over}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void submit()}
      />
    </>
  )
}
