import { useEffect, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import type { CaptureEditDto, CaptureSnapshotDto, RecordChangeDto } from '@invimport/contracts'
import type { Replan } from '#/capture/types'
import { refusal } from '#/records/model'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { Button } from '#/components/ui'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useRecordReload, useRecordSaving } from '#/context'

/**
 * Sends a record edit; `fieldBasis` names the identity question it answers, when it does. It gives
 * the saved batch when the server returned one, whose revision a follow-up names as `after`.
 * `replan` plans the edit again when the batch moved on.
 */
export type Save = (
  change: CaptureEditDto['change'],
  fieldBasis?: NonNullable<CaptureEditDto['field_basis']>,
  after?: string,
  replan?: Replan,
) => Promise<CaptureSnapshotDto | boolean>

/**
 * A local draft that reports itself dirty until it matches the saved value again. While clean it
 * follows the saved value, so a save elsewhere neither discards it nor leaves it stale. `base` is
 * the saved value the draft was started from, which an edit sends so a newer save is refused
 * rather than overwritten; `rebase` keeps the draft over the value saved now.
 */
export function useDraft<T>(saved: T, report: (dirty: boolean) => void) {
  // Null while the draft follows `saved`; a dirty draft is never replaced by a newer save.
  const [draft, setDraft] = useState<{ value: T; base: T } | null>(null)
  const savedText = JSON.stringify(saved)
  // Once the saved value catches up with the draft, the draft follows `saved` again.
  if (draft && JSON.stringify(draft.value) === savedText) {
    setDraft(null)
  }
  const value = draft ? draft.value : saved
  const base = draft ? draft.base : saved
  const dirty = draft !== null && JSON.stringify(draft.value) !== savedText
  // A saved value that catches up with the draft makes it clean with no event here.
  useEffect(() => {
    report(dirty)
  }, [dirty, report])
  useReportDirty(dirty, report)

  function setValue(next: T) {
    const differs = JSON.stringify(next) !== savedText
    setDraft(differs ? { value: next, base: draft ? draft.base : saved } : null)
    report(differs)
  }

  function reset() {
    setDraft(null)
    report(false)
  }

  /** Keeps the draft, or `next` in its place, over the value saved now. */
  function rebase(next?: T) {
    if (draft) {
      setDraft({ value: next ?? draft.value, base: saved })
    }
  }

  return [value, setValue, dirty, reset, base, rebase] as const
}

/**
 * Checks a record edit against the loaded batch, then sends it. A refused or failed save keeps the
 * draft and offers to load current values, so the operator retries explicitly. `onSaved` clears
 * a draft that does not follow the saved value, such as a choice to map.
 */
export function useRecordSave(batch: CaptureSnapshotDto, save: Save, onSaved?: () => void) {
  const [problem, setProblem] = useState('')
  const [unsaved, setUnsaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const reload = useRecordReload()
  const { setSaving } = useRecordSaving()

  async function send(
    change: RecordChangeDto | CaptureEditDto['change'],
    fieldBasis?: NonNullable<CaptureEditDto['field_basis']>,
    after?: string,
    replan?: Replan,
  ) {
    if (change.kind === 'record') {
      const refused = refusal(batch, change)
      if (refused) {
        setProblem(refused)
        return false
      }
    }
    setProblem('')
    setUnsaved(false)
    setBusy(true)
    setSaving(true)
    try {
      const saved = await (replan ? save(change, fieldBasis, after, replan) : save(change))
      setUnsaved(!saved)
      if (saved) {
        onSaved?.()
      }
      return saved
    } finally {
      setBusy(false)
      setSaving(false)
    }
  }

  const retry =
    unsaved && reload
      ? async () => {
          if (await reload()) {
            setUnsaved(false)
          }
        }
      : undefined

  return { send, problem, busy, retry }
}

export function SaveRow({
  label = 'Save',
  disabled,
  busy,
  problem,
  retry,
  onSave,
  children,
}: {
  label?: string
  disabled: boolean
  busy: boolean
  problem: string
  /** Offered after a refused save: loads current values and keeps this draft. */
  retry?: () => Promise<void>
  onSave: () => void
  children?: ReactNode
}) {
  const { saving } = useRecordSaving()
  return (
    <Row>
      <Button size="sm" disabled={disabled || busy || saving} busy={busy} onClick={onSave}>
        {label}
      </Button>
      {children}
      {problem && <Problem role="alert">{problem}</Problem>}
      {retry && (
        <Button size="sm" variant="ghost" onClick={() => void retry()}>
          Load current values, keep this draft
        </Button>
      )}
    </Row>
  )
}

const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const Problem = styled.span`
  color: ${color.bad};
  font-size: ${typeVar.small.size};
`
