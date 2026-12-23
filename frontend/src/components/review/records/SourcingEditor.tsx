import {
  isDraftReference,
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type RecordChangeDto,
} from '@invimport/contracts'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { companiesFor, referenceTo } from '#/records/model'
import { ChoicePicker, Input, Label } from '#/forms'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type Company = NonNullable<CapturePartSpecDto['manufacturer']>['company']
type Observed = NonNullable<CapturePartSpecDto['supplier']>['company']

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  role: 'manufacturer' | 'supplier'
  current: { company: Company; code: string } | null
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** A company and its code as the form holds them: no company until one is chosen. */
type Sourcing = { company: Company | null; code: string }

const NONE: Sourcing = { company: null, code: '' }

const normalized = ({ company, code }: Sourcing): Sourcing => ({ company, code: code.trim() })

/** A picker value: an observation ID, or `draft:<id>` for a manufacturer this batch drafted. */
const choiceOf = (company: Company | null) =>
  company === null
    ? ''
    : isDraftReference(company)
      ? `draft:${company.draft_id}`
      : company.observation_id

/** A Part's manufacturer part (company and MPN) or supplier part (company and SKU). */
export function SourcingEditor({ batch, partId, role, current, save, disabled, report }: Props) {
  const saved = current ?? NONE
  const draft = useFieldDraft<Sourcing>(saved, report, { normalize: normalized })
  const { value, changed } = draft
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const drafts =
    role === 'manufacturer'
      ? (batch.catalogue_drafts ?? []).filter((item) => item.kind === 'manufacturer')
      : []
  const choices: { value: string; label: string; company: Company }[] = [
    ...companiesFor(batch, role).map((item) => ({
      value: item.id,
      label: item.label,
      company: referenceTo(item),
    })),
    ...drafts.map((item) => ({
      value: `draft:${item.draft_id}`,
      label: `${(item.value as { name: string }).name} (new)`,
      company: { draft_id: item.draft_id, kind: 'manufacturer' as const },
    })),
  ]
  const chosen = choiceOf(value.company)
  const known = choices.some((item) => item.value === chosen)
  const code = role === 'manufacturer' ? 'MPN' : 'SKU'

  /** The edit saving `next` over `base`, the company and code the Part had when it was made. */
  function edit(next: Sourcing & { company: Company }, base: Sourcing): RecordChangeDto {
    return role === 'manufacturer'
      ? {
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: partId },
          operation: {
            op: 'set_mpn',
            company: next.company,
            mpn: next.code,
            base: base.company && { company: base.company, mpn: base.code },
          },
        }
      : {
          kind: 'record',
          target: { kind: 'supplier_part', part_subject_id: partId },
          operation: {
            op: 'set_sku',
            company: next.company as Observed,
            sku: next.code,
            base: base.company && { company: base.company as Observed, sku: base.code },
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
