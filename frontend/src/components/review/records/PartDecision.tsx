import { useState } from 'react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { categoryChoices } from '#/records/catalogue-drafts'
import { Link, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { Input, Label } from '#/forms'
import { SaveRow, useDraft, useRecordSave, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  /** The Part with no spec, or for an agent-made lot with no Part, the lots the new one is for. */
  subject: { partId: string } | { lotIds: readonly string[] }
  /** The proposed start, which prefills the form. */
  proposed?: { name: string; categoryId?: string }
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** A Part with no spec: choose an existing Part, or start a new one from a name and category. */
export function PartDecision({ batch, subject, proposed, save, disabled, report }: Props) {
  const [draft, setDraft, , reset] = useDraft(
    { name: proposed?.name ?? '', category: proposed?.categoryId ?? '' },
    report,
  )
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const [reading, setReading] = useState(false)
  const category = categoryChoices(batch).find((item) => item.value === draft.category)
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
            category: category.reference,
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
