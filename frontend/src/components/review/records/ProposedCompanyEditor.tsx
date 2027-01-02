import {
  sameSaved,
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import {
  companyChoices,
  companyChoiceValue,
  companyChosen,
  observedCompanyLabel,
  type CompanyReference,
} from '#/records/company-choices'
import { partName, specOf } from '#/records/model'
import { makerChange, manufacturerClash, offerReuses } from '#/records/catalogue-drafts'
import { Small } from '#/components/ui'
import { useEdits, useRecordSaving } from '#/context'
import { NO_SOURCING, proposedSourcing, sourcingChange, sourcingText } from '#/edits/part-sourcing'
import { useSavedValue } from '#/edits/useSavedValue'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { CompanyDecision } from './CompanyDecision'
import { useRecordSave, type Save } from './draft'
import { SavedValueRow } from './SavedValueRow'

type Proposed = NonNullable<BatchRecordDto['proposed']>

/**
 * A proposed new company: the operator uses the likely existing match, picks another company of
 * the role, or, where the deployment can create one, drafts it. Each sets that role, with the
 * proposed number, on its Part.
 */
export function ProposedCompanyEditor({
  batch,
  record,
  proposed,
  save,
  disabled,
  pressable = !disabled,
  report,
}: {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  proposed: Proposed
  save: Save
  disabled: boolean
  /** The buttons send what Records proposes, so not while a newer read of it is awaited. */
  pressable?: boolean
  report: DirtyReport
}) {
  const edits = useEdits()
  const { send, problem, busy, retry, forget } = useRecordSave(batch, save)
  // One record per Part: the projection asks only about a Part being created.
  const partId = record.part_ids.find((id) => specOf(batch, id) !== null)
  const spec = partId ? specOf(batch, partId) : null
  const definition = proposedSourcing(partId ?? '', proposed.role)
  const held = useSavedValue(definition, NO_SOURCING, {
    disabled,
    of: partId ? partName(batch, partId) : proposed.name,
    report,
  })
  const companies = companyChoices(batch, proposed.role)
  const number = proposed.number
  const noun = proposed.role === 'manufacturer' ? 'part number' : 'SKU'
  const scope = partId
    ? `Sets the ${proposed.role} of ${partName(batch, partId)} to the chosen company${number ? `, with ${noun} ${number}` : ''}.`
    : 'The Part it was proposed for is no longer being created.'

  /** A button's choice is used in place of one picked below it. */
  async function press(change: Parameters<typeof send>[0]) {
    if (await send(change)) {
      edits.discard(definition.key)
    }
  }

  /** Uses `company`. Proposed only while the Part has none, so one saved meanwhile is refused. */
  function use(company: CompanyReference) {
    if (partId && number) {
      void press(sourcingChange(partId, proposed.role, { company, code: number }, NO_SOURCING))
    }
  }

  const { saving } = useRecordSaving()
  const blocked = disabled || busy || !number || !partId
  const reading = held.standing === 'reading'
  // A company saved elsewhere meanwhile wasn't picked here.
  const picked = sameSaved(held.value, held.saved) ? null : held.value.company
  const chosen = companyChoiceValue(picked)
  const clash = proposed.can_create ? manufacturerClash(batch, proposed.name) : undefined
  const reused = offerReuses(
    batch,
    { field: 'manufacturer', name: proposed.name, reason: null },
    null,
  )
  const reusedLabel = reused
    ? specReferenceLabel(batch, { draft_id: reused.draft_id, kind: reused.kind })
    : undefined
  // The Part's manufacturer as this page read it, so a newer one is refused, not replaced.
  const create =
    proposed.can_create && proposed.role === 'manufacturer' && !clash && spec && partId && number
      ? {
          label: reusedLabel
            ? `Use ${reusedLabel} as the manufacturer`
            : `Create ${proposed.name} as a new manufacturer`,
          detail: reusedLabel
            ? `This batch already drafts ${reusedLabel}, so the Part uses that draft.`
            : 'It is kept with this batch as a draft until it is created.',
          onClick: () =>
            void press(
              makerChange(batch, spec, partId, proposed.name, number, () => crypto.randomUUID()),
            ),
        }
      : undefined
  return (
    <>
      <CompanyDecision
        role={proposed.role}
        proposed={{ name: proposed.name, reason: proposed.reason ?? 'No reason was given.' }}
        likely={
          proposed.likely
            ? {
                label: observedCompanyLabel({
                  label: proposed.likely.label,
                  pk: proposed.likely.reference.pk,
                }),
                reason: proposed.likely.why,
              }
            : null
        }
        scope={scope}
        disabled={blocked || reading || saving || !pressable}
        onUseLikely={() => use(proposed.likely!.reference)}
        note={
          clash ??
          record.decision?.detail ??
          (proposed.role === 'supplier'
            ? 'Use an existing company, or a new supplier added in Capture’s batch settings.'
            : 'Creating a new manufacturer is not supported yet.')
        }
        create={create}
      />
      {!number && (
        <Small>
          No {noun} was proposed, so set the {proposed.role} on the Part instead.
        </Small>
      )}
      <RecordPicker
        key={held.drops}
        batch={batch}
        kind={proposed.role}
        label={`Use another ${proposed.role}`}
        clearable
        placeholder={`Choose a ${proposed.role}…`}
        choices={companies}
        value={chosen}
        disabled={blocked}
        onReading={held.reading('company')}
        onChange={(next, read) => {
          const company = companyChosen(companies, next, read)
          // Proposed only while the Part has none, so that is what it replaces.
          held.change(
            () => (company && number ? { company, code: number } : NO_SOURCING),
            NO_SOURCING,
          )
        }}
      />
      <SavedValueRow
        held={held}
        label={definition.label}
        name={`${proposed.role} part`}
        now={sourcingText(batch, proposed.role, held.saved)}
        save={`Use this ${proposed.role}`}
        disabled={blocked}
        valid={companies.some((item) => item.value === chosen)}
        problem={problem}
        retry={retry}
        onSave={() => {
          forget()
          // The number the form names now, which can be newer than the pick.
          held.change((now) => ({ ...now, code: number ?? now.code }))
        }}
      />
    </>
  )
}
