import {
  specReferenceLabel,
  type ManufacturerReferenceDto,
  type SupplierReferenceDto,
  type BatchRecordDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import {
  companyChoices,
  observedCompanyLabel,
  type CompanyReference,
} from '#/records/company-choices'
import { partName, specOf } from '#/records/model'
import { makerChange, manufacturerClash, offerReuses } from '#/records/catalogue-drafts'
import { Small } from '#/components/ui'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { CompanyDecision } from './CompanyDecision'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'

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
  report,
}: {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  proposed: Proposed
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}) {
  const [other, setOther, , reset, { reading, setReading }] = useDraft('', report)
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  // One record per Part: the projection asks only about a Part being created.
  const partId = record.part_ids.find((id) => specOf(batch, id) !== null)
  const spec = partId ? specOf(batch, partId) : null
  const companies = companyChoices(batch, proposed.role)
  const number = proposed.number
  const noun = proposed.role === 'manufacturer' ? 'part number' : 'SKU'
  const scope = partId
    ? `Sets the ${proposed.role} of ${partName(batch, partId)} to the chosen company${number ? `, with ${noun} ${number}` : ''}.`
    : 'The Part it was proposed for is no longer being created.'

  /** Uses `company`; the casts hold because each role's choices are its own. */
  function use(company: CompanyReference) {
    if (!partId || !number) {
      return
    }
    void send(
      proposed.role === 'manufacturer'
        ? {
            kind: 'record',
            target: { kind: 'manufacturer_part', part_subject_id: partId },
            operation: {
              op: 'set_mpn',
              company: company as ManufacturerReferenceDto,
              mpn: number,
              // Proposed only while the Part has none, so one saved meanwhile is refused.
              base: null,
            },
          }
        : {
            kind: 'record',
            target: { kind: 'supplier_part', part_subject_id: partId },
            operation: {
              op: 'set_sku',
              company: company as SupplierReferenceDto,
              sku: number,
              base: null,
            },
          },
    )
  }

  const blocked = disabled || busy || !number || !partId
  const chosen = companies.find((item) => item.value === other)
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
            void send(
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
        disabled={blocked || reading}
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
        batch={batch}
        kind={proposed.role}
        label={`Use another ${proposed.role}`}
        clearable
        placeholder={`Choose a ${proposed.role}…`}
        choices={companies}
        value={other}
        disabled={blocked}
        onReading={setReading}
        onChange={(next) => setOther(next)}
      />
      <SaveRow
        label={`Use this ${proposed.role}`}
        disabled={blocked || reading || !chosen}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => chosen && use(chosen.company)}
      />
    </>
  )
}
