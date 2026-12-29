import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type ManufacturerReferenceDto,
  type RecordChangeDto,
  type SupplierReferenceDto,
} from '@invimport/contracts'
import { FieldChanged } from '#/components/capture/FieldChanged'
import {
  companyChoices,
  companyChoiceValue,
  type CompanyReference,
} from '#/records/company-choices'
import { ChoicePicker, Input, Label } from '#/forms'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  role: 'manufacturer' | 'supplier'
  current: { company: CompanyReference; code: string } | null
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** A company and its code as the form holds them: no company until one is chosen. */
type Sourcing = { company: CompanyReference | null; code: string }

const NONE: Sourcing = { company: null, code: '' }

const normalized = ({ company, code }: Sourcing): Sourcing => ({ company, code: code.trim() })

/** A Part's manufacturer part (company and MPN) or supplier part (company and SKU). */
export function SourcingEditor({ batch, partId, role, current, save, disabled, report }: Props) {
  const saved = current ?? NONE
  const draft = useFieldDraft<Sourcing>(saved, report, { normalize: normalized })
  const { value, changed } = draft
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const choices = companyChoices(batch, role)
  const chosen = companyChoiceValue(value.company)
  const known = choices.some((item) => item.value === chosen)
  const code = role === 'manufacturer' ? 'MPN' : 'SKU'

  /**
   * The edit saving `next` over `base`, the company and code the Part had when it was made. The
   * casts hold because the choices are the role's own.
   */
  function edit(next: Sourcing & { company: CompanyReference }, base: Sourcing): RecordChangeDto {
    return role === 'manufacturer'
      ? {
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: partId },
          operation: {
            op: 'set_mpn',
            company: next.company as ManufacturerReferenceDto,
            mpn: next.code,
            base: base.company && {
              company: base.company as ManufacturerReferenceDto,
              mpn: base.code,
            },
          },
        }
      : {
          kind: 'record',
          target: { kind: 'supplier_part', part_subject_id: partId },
          operation: {
            op: 'set_sku',
            company: next.company as SupplierReferenceDto,
            sku: next.code,
            base: base.company && {
              company: base.company as SupplierReferenceDto,
              sku: base.code,
            },
          },
        }
  }

  return (
    <>
      <ChoicePicker
        label={role === 'manufacturer' ? 'Manufacturer' : 'Supplier'}
        clearable
        noun={`${role}s`}
        placeholder={`Choose an observed ${role}…`}
        choices={choices.map(({ value, label }) => ({ value, label }))}
        value={chosen}
        disabled={disabled || busy}
        onChange={(next) =>
          draft.setValue({
            ...value,
            company: choices.find((item) => item.value === next)?.company ?? null,
          })
        }
      />
      <Label>
        {code}
        <Input
          value={value.code}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => draft.setValue({ ...value, code: event.target.value })}
        />
      </Label>
      {changed && (
        <FieldChanged
          label={role === 'manufacturer' ? 'Manufacturer and MPN' : 'Supplier and SKU'}
          now={
            current
              ? `${specReferenceLabel(batch, current.company) ?? `a ${role} no longer in this batch`}, ${current.code}`
              : 'empty'
          }
          disabled={disabled || busy}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      <SaveRow
        label={current ? 'Save' : `Add ${role} part`}
        disabled={disabled || !draft.dirty || changed || !known || !value.code.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() =>
          void draft.save(async ({ company, code: sent }, base) =>
            company ? send(edit({ company, code: sent }, base)) : false,
          )
        }
      />
    </>
  )
}
