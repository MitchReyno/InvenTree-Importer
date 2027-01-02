import type { CaptureSnapshotDto } from '@invimport/contracts'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { partSourcing, sourcingText, type Sourcing } from '#/edits/part-sourcing'
import { useSavedValue } from '#/edits/useSavedValue'
import { Input, Label } from '#/forms'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { companyChoices, companyChoiceValue, companyChosen } from '#/records/company-choices'
import { partName } from '#/records/model'
import { leaving, SavedValueRow } from './SavedValueRow'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  role: 'manufacturer' | 'supplier'
  /** What the record was drawn with. */
  shown: Sourcing
  disabled: boolean
  report: DirtyReport
}

/** A Part's manufacturer part (company and MPN) or supplier part (company and SKU). */
export function SourcingEditor({ batch, partId, role, shown, disabled, report }: Props) {
  const definition = partSourcing(partId, role)
  const held = useSavedValue(definition, shown, {
    disabled,
    of: partName(batch, partId),
    report,
  })
  const { value, saved } = held
  const choices = companyChoices(batch, role)
  const chosen = companyChoiceValue(value.company)
  const known = choices.some((item) => item.value === chosen)
  const off = disabled || held.gone

  return (
    <>
      <RecordPicker
        key={held.drops}
        batch={batch}
        kind={role}
        label={role === 'manufacturer' ? 'Manufacturer' : 'Supplier'}
        clearable
        placeholder={`Choose a ${role}…`}
        choices={choices}
        value={chosen}
        disabled={off}
        onReading={held.reading('company')}
        onChange={(next, read) => {
          const company = companyChosen(choices, next, read)
          held.change((now) => ({ ...now, company }))
        }}
      />
      <Label>
        {role === 'manufacturer' ? 'MPN' : 'SKU'}
        <Input
          value={held.text}
          maxLength={256}
          disabled={off}
          onChange={(event) => held.type(event.target.value)}
          onBlur={leaving(held)}
        />
      </Label>
      <SavedValueRow
        held={held}
        label={definition.label}
        name={`${role} part`}
        now={sourcingText(batch, role, saved)}
        save={saved.company ? 'Save' : `Add ${role} part`}
        disabled={disabled}
        valid={known && value.code !== ''}
      />
    </>
  )
}
