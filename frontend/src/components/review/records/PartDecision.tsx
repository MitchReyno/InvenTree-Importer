import { sameValue, type CaptureSnapshotDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { categoryChoices } from '#/records/catalogue-drafts'
import { specOf } from '#/records/model'
import { Link, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { Input, Label } from '#/forms'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'

type Subject = { partId: string } | { lotIds: readonly string[] }

type Props = {
  batch: CaptureSnapshotDto
  /** The batch as last read, which `batch` can be behind once the form is kept as it was. */
  latest: CaptureSnapshotDto
  /** The Part with no spec, or for an agent-made lot with no Part, the lots the new one is for. */
  subject: Subject
  /** The proposed start, which prefills the form. */
  proposed?: { name: string; categoryId?: string }
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** What the Part started for each of `subject` holds, or null for one without a new Part. */
function startedFor(batch: CaptureSnapshotDto, subject: Subject) {
  if ('partId' in subject) {
    return [specOf(batch, subject.partId)]
  }
  return subject.lotIds.map((lotId) => {
    const partId = batch.lots.find((lot) => lot.id === lotId)?.part_subject_id
    return partId ? specOf(batch, partId) : null
  })
}

/** A Part with no spec: choose an existing Part, or start a new one from a name and category. */
export function PartDecision({ batch, latest, subject, proposed, save, disabled, report }: Props) {
  const categoryOf = (value: string) =>
    categoryChoices(batch).find((item) => item.value === value)?.reference

  const [draft, setDraft, , reset, { reading, setReading }] = useDraft(
    { name: proposed?.name ?? '', category: proposed?.categoryId ?? '' },
    report,
    // The answer to a start can be lost, and the Part then shows up in the next read.
    ({ name, category }) =>
      startedFor(latest, subject).every(
        (spec) =>
          spec !== null &&
          spec.name === name.trim() &&
          sameValue(spec.category, categoryOf(category)),
      ),
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const category = categoryOf(draft.category)
  return (
    <>
      <Small>
        Choose an existing Part in the{' '}
        <Link
          href={batchHref(
            batch.id,
            { tab: 'review', view: 'lots' },
            `?edit=${'partId' in subject ? subject.partId : subject.lotIds[0]}`,
          )}
        >
          {'partId' in subject ? 'shared Part editor' : 'lot editor'}
        </Link>
        , or start a new one here.
      </Small>
      <Label>
        New Part name
        <Input
          value={draft.name}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </Label>
      <CategoryPicker
        batch={batch}
        label="Existing category"
        use="part"
        placeholder="Search categories by name or ID"
        clearable
        value={draft.category}
        disabled={disabled || busy}
        onReading={setReading}
        onChange={(value) => setDraft({ ...draft, category: value })}
      />
      <SaveRow
        label="Start a new Part"
        disabled={disabled || reading || !category || !draft.name.trim()}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => {
          if (!category) {
            return
          }
          const spec = {
            name: draft.name.trim(),
            category,
            parameters: [],
            manufacturer: null,
            supplier: null,
            tags: [],
          }
          void send(
            'partId' in subject
              ? { kind: 'part', id: subject.partId, choice: { mode: 'create', spec } }
              : { kind: 'start_part', label: spec.name, spec, lot_ids: [...subject.lotIds] },
          )
        }}
      />
    </>
  )
}
