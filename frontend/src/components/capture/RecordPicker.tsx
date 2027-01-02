import type { CaptureObservationDto } from '@invimport/contracts'
import {
  fittingChoices,
  heldRecords,
  readModel,
  unfitRecord,
  unreadRecords,
  type RecordKind,
} from '#/records/record-options'
import { CataloguePicker, type CataloguePickerProps } from './CataloguePicker'

const NOUNS = {
  manufacturer: 'manufacturers',
  supplier: 'suppliers',
  parameter_template: 'templates',
  location: 'locations',
  part: 'Parts',
} as const

type Props = CataloguePickerProps & {
  kind: RecordKind
  /** The batch's own that can be the answer: observations by ID, and drafts as `draft:<id>`. */
  choices: readonly { value: string; label: string }[]
  /** InvenTree IDs that can't be the answer, such as the record being replaced. */
  exclude?: readonly string[]
  /** Given the value to store, and the observation behind it when it was just read. */
  onChange: (value: string, read?: CaptureObservationDto) => void
  /** Called when the choice already shown is picked again, which isn't a change. */
  onReselect?: () => void
}

/** Chooses an existing company, parameter template, location or Part, found by name or ID. */
export function RecordPicker({ kind, choices, exclude = [], ...props }: Props) {
  const { batch, value } = props
  const fitting = fittingChoices(batch, kind, choices, value)
  return (
    <CataloguePicker
      {...props}
      model={kind}
      reads={readModel(kind)}
      noun={NOUNS[kind]}
      list={(records) => ({
        held: heldRecords(batch, fitting, records, value),
        found: unreadRecords(batch, fitting, records, exclude),
      })}
      unfit={(observation) => unfitRecord(kind, observation)}
    />
  )
}
