import type { CaptureSnapshotDto, RecordFieldDto } from '@invimport/contracts'
import { DESCRIPTION_LIMIT, DescriptionField } from '#/components/ui'
import { partDescription } from '#/edits/part-text'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { FieldSourceChip } from './FieldSourceChip'
import { SavedField } from './SavedField'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  /** What the record was drawn with. */
  shown: string | null
  /** The Part's name. */
  of: string
  /** The saved description's field, for its source chip. */
  field?: RecordFieldDto
  disabled: boolean
  report: DirtyReport
}

/** A new Part's description with its count; a save over InvenTree's limit waits for a shorter one. */
export function PartDescriptionField({ batch, partId, field, ...held }: Props) {
  return (
    <SavedField
      {...held}
      definition={partDescription(partId)}
      valid={(value) => Array.from(value ?? '').length <= DESCRIPTION_LIMIT.default}
    >
      {({ text, value, disabled, onText, onLeave }) => (
        <DescriptionField
          label="Description"
          value={text}
          counted={value ?? ''}
          limit={DESCRIPTION_LIMIT.default}
          source={field && <FieldSourceChip batch={batch} label="Description" field={field} />}
          disabled={disabled}
          onChange={onText}
          onLeave={onLeave}
        />
      )}
    </SavedField>
  )
}
