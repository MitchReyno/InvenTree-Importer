import { useState } from 'react'
import styled from 'styled-components'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { space } from '#/theme/generated/tokens'
import { Button } from '#/components/ui'
import { Input, Label } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useReplan } from '#/capture/replan'
import type { CaptureEdit } from '#/capture/types'

type Lot = CaptureSnapshotDto['lots'][number]

/** The reason form for leaving a lot out of the batch; a lot already out is included again. */
export function ExcludeForm({
  lot,
  disabled,
  edit,
  onDone,
  onDirtyChange,
}: {
  lot: Lot
  disabled: boolean
  edit: CaptureEdit
  onDone: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const kept = reason.trim()
  const unsaved = reason !== ''
  useReportDirty(unsaved, onDirtyChange)
  const replan = useReplan(unsaved)

  function exclude() {
    const change = { kind: 'lot_exclusion' as const, lot_id: lot.id, reason: kept }
    // Only a lot still in the batch is offered this form, so the reason replaces none.
    const again = replan(
      { exclusion: null },
      (latest) => {
        const now = latest.lots.find((item) => item.id === lot.id && !item.retired)
        return now ? { exclusion: now.excluded?.reason ?? null } : null
      },
      () => change,
    )
    return edit(change, undefined, undefined, again)
  }

  return (
    <Form
      aria-label={`Exclude ${lot.label}`}
      onSubmit={async (event) => {
        event.preventDefault()
        setSaving(true)
        try {
          // The batch edit resolves false when the save was refused or not confirmed.
          if ((await exclude()) !== false) {
            setReason('')
            onDirtyChange(false)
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
            const next = event.target.value.replace(/[\r\n]/g, ' ')
            setReason(next)
            onDirtyChange(next !== '')
          }}
        />
      </Label>
      <span>
        <Button type="submit" size="sm" variant="primary" disabled={disabled || saving || !kept}>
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
