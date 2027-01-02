import type { CaptureSnapshotDto } from '@invimport/contracts'
import { recordScope } from '@invimport/contracts'
import { observedCompanyLabel } from '#/records/company-choices'
import { companiesFor, partName, referenceTo } from '#/records/model'
import { Small } from '#/components/ui'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { PartsJoined } from './PartsJoined'
import { SaveRow, useDraft, useRecordSave, useShownAtPick, type Save } from './draft'

type Props = {
  batch: CaptureSnapshotDto
  role: 'manufacturer' | 'supplier'
  pk: string
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
}

/** Points every Part using this company, in this role, at another existing company. */
export function CompanyEditor({ batch, role, pk, save, disabled, report }: Props) {
  const [draft, setDraft, , reset, { reading, setReading }] = useDraft<{
    choice: string
    parts?: string[]
  }>({ choice: '' }, report)
  const { send, problem, busy, retry } = useRecordSave(batch, save, reset)
  const options = companiesFor(batch, role).filter((item) => item.pk !== pk)
  const chosen = options.find((item) => item.id === draft.choice)
  const target = { kind: 'company' as const, role, pk }
  const { partIds } = recordScope(batch, target)
  const [shown, onReading] = useShownAtPick(partIds, setReading)
  const seen = draft.parts ?? shown
  const joined = busy || !chosen ? [] : partIds.filter((id) => !seen.includes(id))

  return (
    <>
      <RecordPicker
        batch={batch}
        kind={role}
        label={`Use another ${role}`}
        clearable
        placeholder={`Choose a ${role}…`}
        choices={options.map((item) => ({ value: item.id, label: observedCompanyLabel(item) }))}
        exclude={[pk]}
        value={draft.choice}
        disabled={disabled || busy}
        onReading={onReading}
        onChange={(choice) => setDraft(choice ? { choice, parts: seen } : { choice })}
      />
      <PartsJoined
        label={`Parts using this ${role}`}
        parts={joined.map((id) => partName(batch, id))}
        disabled={disabled || busy || reading}
        onKeep={() => setDraft({ ...draft, parts: partIds })}
        onTake={reset}
      />
      <SaveRow
        disabled={disabled || reading || !chosen || joined.length > 0}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() =>
          void (
            chosen &&
            send({
              kind: 'record',
              target,
              operation: {
                op: 'map_to_existing',
                reference: referenceTo(chosen),
                base_parts: seen,
              },
            })
          )
        }
      />
      <Small>Only an existing {role} can be chosen here.</Small>
    </>
  )
}
