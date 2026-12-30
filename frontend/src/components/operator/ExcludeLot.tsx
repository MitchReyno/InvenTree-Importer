import { useEffect, useState } from 'react'
import styled from 'styled-components'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { space } from '#/theme/generated/tokens'
import { Button } from '#/components/ui'
import { Input, Label } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import type { CaptureEdit } from '#/capture/types'
import { useFieldEdit } from '#/capture/useFieldEdit'

type Lot = CaptureSnapshotDto['lots'][number]

/** The reason form for leaving a lot out of the batch; a lot already out is included again. */
export function ExcludeForm({
  batch,
  lot,
  disabled,
  edit,
  onDone,
  onDirtyChange,
}: {
  batch: Pick<CaptureSnapshotDto, 'lots'>
  lot: Lot
  disabled: boolean
  edit: CaptureEdit
  onDone: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const kept = reason.trim()
  const draft = useFieldEdit({
    batch,
    read(from) {
      const now = from.lots.find((item) => item.id === lot.id && !item.retired)
      return now ? { exclusion: now.excluded?.reason ?? null } : null
    },
    entered: { exclusion: kept || null },
    change: () => ({ kind: 'lot_exclusion', lot_id: lot.id, reason: kept }),
  })
  const { unsaved } = draft
  useReportDirty(unsaved, onDirtyChange)
  useEffect(() => {
    onDirtyChange(unsaved)
  }, [unsaved, onDirtyChange])

  return (
    <Form
      aria-label={`Exclude ${lot.label}`}
      onSubmit={async (event) => {
        event.preventDefault()
        setSaving(true)
        try {
          // The batch edit resolves false when the save was refused or not confirmed.
          if ((await draft.save(edit)) !== false) {
            onDone()
          }
        } finally {
          setSaving(false)
        }
      }}
    >
      <Label>
        Why leave {lot.label} out?
        <Input
          value={reason}
          maxLength={500}
          disabled={disabled || saving}
          onChange={(event) => {
            setReason(event.target.value.replace(/[\r\n]/g, ' '))
          }}
        />
      </Label>
      <span>
        <Button type="submit" size="sm" variant="primary" disabled={disabled || saving || !unsaved}>
          Exclude this lot
        </Button>{' '}
        <Button size="sm" variant="ghost" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
      </span>
    </Form>
  )
}

const Form = styled.form`
  display: grid;
  gap: ${space[3]};
`
