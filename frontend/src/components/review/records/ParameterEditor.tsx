import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
} from '@invimport/contracts'
import { Button } from '#/components/ui'
import { useEdits, useRecordSaving } from '#/context'
import { parameterTarget, parameterValue } from '#/edits/part-parameter'
import { useSavedValue } from '#/edits/useSavedValue'
import { Input, Label } from '#/forms'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { partName } from '#/records/model'
import { useRecordSave, type Save } from './draft'
import { leaving, SavedValueRow } from './SavedValueRow'

type Parameter = CapturePartSpecDto['parameters'][number]

type Props = {
  batch: CaptureSnapshotDto
  partId: string
  parameter: Parameter
  save: Save
  disabled: boolean
  /** It is removed as Records shows it, so not while a newer read of Records is awaited. */
  removable?: boolean
  report: DirtyReport
}

/** What a parameter is called, by its template. */
export const templateLabel = (batch: CaptureSnapshotDto, parameter: Parameter) =>
  specReferenceLabel(batch, parameter.template) ?? 'A template no longer in this batch'

/** One parameter on one Part: change its value or remove it. */
export function ParameterEditor({
  batch,
  partId,
  parameter,
  save,
  disabled,
  removable = !disabled,
  report,
}: Props) {
  const edits = useEdits()
  const name = templateLabel(batch, parameter)
  const definition = parameterValue(partId, parameter, name)
  const held = useSavedValue(definition, parameter.value, {
    disabled,
    of: partName(batch, partId),
    report,
  })
  const removal = useRecordSave(batch, save)
  const { saving } = useRecordSaving()

  async function remove() {
    const operation = { op: 'remove_parameter' as const, base: parameter }
    const target = parameterTarget(partId, parameter.template)
    // A removed parameter takes what was typed for it.
    if (await removal.send({ kind: 'record', target, operation })) {
      edits.discard(definition.key)
    }
  }

  return (
    <>
      <Label>
        {name}
        <Input
          value={held.text}
          maxLength={256}
          disabled={disabled || held.gone || removal.busy}
          onChange={(event) => held.type(event.target.value)}
          onBlur={leaving(held)}
        />
      </Label>
      <SavedValueRow
        held={held}
        label={name}
        name={name}
        now={held.saved}
        save={`Save ${name}`}
        disabled={disabled || removal.busy}
        valid={held.value !== ''}
        problem={removal.problem}
        retry={removal.retry}
        onSave={removal.forget}
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={!removable || removal.busy || saving}
          onClick={() => void remove()}
        >
          Remove {name}
        </Button>
      </SavedValueRow>
    </>
  )
}
