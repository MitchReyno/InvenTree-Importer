import {
  isDraftReference,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'

import { ChoicePicker, Input, Label } from '#/forms'
import { companiesFor, referenceTo } from '#/records/model'

import { SaveRow, useDraft, useRecordSave, type Save } from './draft'

type Company = NonNullable<CapturePartSpecDto['manufacturer']>['company']

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  role: 'manufacturer' | 'supplier'
  current: { company: Company; code: string } | null
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** A picker value: an observation ID, or `draft:<id>` for a manufacturer this batch drafted. */
const choiceOf = (company: Company | undefined) =>
  company === undefined
    ? ''
    : isDraftReference(company)
      ? `draft:${company.draft_id}`
      : company.observation_id

/** A Part's manufacturer part (company and MPN) or supplier part (company and SKU). */
export function SourcingEditor({ batch, partId, role, current, save, disabled, report }: Props) {
  const [draft, setDraft, dirty, , base] = useDraft(
    { company: choiceOf(current?.company), code: current?.code ?? '' },
    report,
  )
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
  const company = choices.find((item) => item.value === draft.company)?.company
  const code = role === 'manufacturer' ? 'MPN' : 'SKU'
  return (
    <>
      <ChoicePicker
        label={role === 'manufacturer' ? 'Manufacturer' : 'Supplier'}
        clearable
        noun={`${role}s`}
        placeholder={`Choose an observed ${role}…`}
        choices={choices.map(({ value, label }) => ({ value, label }))}
        value={draft.company}
        disabled={disabled || busy}
        onChange={(value) => setDraft({ ...draft, company: value })}
      />
      <Label>
        {code}
        <Input
          value={draft.code}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => setDraft({ ...draft, code: event.target.value })}
        />
      </Label>
      <SaveRow
        label={current ? 'Save' : `Add ${role} part`}
        disabled={disabled || !dirty || !company || !draft.code.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={async () => {
          if (!company) {
            return
          }
          const code = draft.code.trim()
          // Choosing a draft, or leaving one, says what the Part had when editing started.
          const started = choices.find((item) => item.value === base.company)?.company
          const drafted =
            isDraftReference(company) || (started !== undefined && isDraftReference(started))
          const saved = await send(
            role === 'manufacturer'
              ? {
                  kind: 'record',
                  target: { kind: 'manufacturer_part', part_subject_id: partId },
                  operation: {
                    op: 'set_mpn',
                    company,
                    mpn: code,
                    ...(drafted
                      ? { base: started ? { company: started, mpn: base.code } : null }
                      : {}),
                  },
                }
              : {
                  kind: 'record',
                  target: { kind: 'supplier_part', part_subject_id: partId },
                  operation: {
                    op: 'set_sku',
                    company: company as Extract<Company, { pk: string }>,
                    sku: code,
                  },
                },
          )
          // Keep what the server stored, so the accepted value reads as saved.
          if (saved) {
            setDraft({ ...draft, code })
          }
        }}
      />
    </>
  )
}
