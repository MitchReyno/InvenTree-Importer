import type { CaptureObservationDto } from '@invimport/contracts'
import {
  fittingChoices,
  heldRecords,
  unfitRecord,
  unreadRecords,
  type RecordKind,
} from '#/records/record-options'
import { CataloguePicker, type CataloguePickerProps } from './CataloguePicker'

const KINDS = {
  manufacturer: { reads: 'company', noun: 'manufacturers' },
  supplier: { reads: 'company', noun: 'suppliers' },
  parameter_template: { reads: 'parameter_template', noun: 'templates' },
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

/** Chooses an existing manufacturer, supplier or parameter template, found by name or ID. */
export function RecordPicker({ kind, choices, exclude = [], ...props }: Props) {
  const { batch, value } = props
  const fitting = fittingChoices(batch, kind, choices, value)
  return (
    <CataloguePicker
      {...props}
      model={kind}
      {...KINDS[kind]}
      list={(records) => ({
        held: heldRecords(batch, fitting, records, value),
        found: unreadRecords(batch, fitting, records, exclude),
      })}
      unfit={(observation) => unfitRecord(kind, observation)}
    />
  )
}
