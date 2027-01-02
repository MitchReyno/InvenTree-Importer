import { useEffect, useRef, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import { sameValue, type CaptureEditDto, type CaptureSnapshotDto } from '@invimport/contracts'
import type { EditBasis, Replan } from '#/capture/types'
import type { FormChange } from '#/edits/kinds'
import {
  editFieldDraft,
  keepFieldDraft,
  savedUnseen,
  sentAfter,
  settleDraft,
  type FieldDraft,
} from '#/records/field-draft'
import { refusal } from '#/records/model'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { Button } from '#/components/ui'
import { useRetryReload, useRecordSaving } from '#/context'
import { useUnsaved } from './useUnsaved'

/**
 * Sends a record edit; `basis` is what it stands on besides the batch's revision. It gives the
 * saved batch when the server returned one, whose revision a follow-up names as `after`.
 * `replan` plans the edit again when the batch moved on, and `given` is the whole answer it is
 * part of. It gives false when nothing was saved, and null when its answer was lost.
 */
export type Save<Change extends CaptureEditDto['change'] = FormChange> = (
  change: Change,
  basis?: EditBasis,
  after?: string,
  replan?: Replan,
  given?: string,
) => Promise<CaptureSnapshotDto | boolean | null>

/** The save of a whole record, which confirms proposed values too. */
export type RecordSave = Save<CaptureEditDto['change']>

/**
 * A local draft that reports itself dirty until it matches the saved value again. While clean it
 * follows the saved value, so a save elsewhere neither discards it nor leaves it stale. A field
 * whose draft is saved over its value uses `useFieldDraft`. `landed` says a draft that never
 * equals `saved`, such as a choice, is already what the batch holds, so it is dropped.
 */
export function useDraft<T>(
  saved: T,
  report: (dirty: boolean) => void,
  landed?: (value: T) => boolean,
) {
  const { value, setValue, dirty, reset, reading, setReading, amend } = useFieldDraft(
    saved,
    report,
    { landed },
  )
  return [value, setValue, dirty, reset, { reading, setReading, amend }] as const
}

/**
 * A draft of one saved field. It is saved over the value the operator saw: once someone else saves
 * another, `changed` holds until they keep theirs (`keep`) or take the new one (`reset`). `save`
 * sends the normalised draft with the saved value it replaces, which the server checks again.
 *
 * `reading` is set while a pick is read into the batch. It counts as unsaved, so leaving the record
 * asks first. Until it ends the field keeps what it showed at the pick, and a value saved meanwhile
 * is then asked about.
 */
export function useFieldDraft<T>(
  saved: T,
  report: (dirty: boolean) => void,
  { normalize, landed }: { normalize?: (value: T) => T; landed?: (value: T) => boolean } = {},
) {
  // Null while the draft follows `saved`; a dirty draft is never replaced by a newer save.
  const [held, setDraft] = useState<FieldDraft<T> | null>(null)
  const draft = held && landed?.(held.value) ? null : settleDraft(held, saved, normalize)
  // What the field shows with no draft while a pick is read; null while none is.
  const [atPick, setAtPick] = useState<{ value: T } | null>(null)
  if (draft !== held) {
    setDraft(draft)
    if (!draft && held && atPick) {
      setAtPick({ value: landed ? saved : held.value })
    }
  }
  const shown = atPick ? atPick.value : saved
  const value = draft ? draft.value : shown
  const dirty = draft !== null && !draft.acceptedOver
  const { reading, tellEdited, setReading: tellReading } = useUnsaved(dirty, report)

  function setReading(now: boolean) {
    tellReading(now)
    setAtPick((before) => (now ? (before ?? { value: saved }) : null))
    // However the read ends, a value saved meanwhile is asked about, not put in the field's place.
    if (!now && atPick && !sameValue(atPick.value, saved)) {
      setDraft((current) => current ?? { value: atPick.value, base: atPick.value })
    }
  }

  const open = useRef(false)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])

  function setValue(next: T) {
    const edited = editFieldDraft(draft ?? (atPick && { value: shown, base: shown }), next, saved)
    setDraft(edited)
    if (!edited && atPick) {
      setAtPick({ value: next })
    }
    tellEdited(edited !== null)
  }

  function reset() {
    setDraft(null)
    // A reply can land once this editor closed, when the source may be another's.
    if (open.current) {
      tellEdited(false)
    }
  }

  const keep = () => setDraft(keepFieldDraft(draft, saved))

  /** Changes what a draft notes beside the operator's input; nothing once the draft is gone. */
  const amend = (change: (value: T) => T) =>
    setDraft((now) => now && { ...now, value: change(now.value) })

  async function save<R>(send: (value: T, base: T) => Promise<R>): Promise<R> {
    const sent = normalize ? normalize(value) : value
    const before = draft?.sent
    setDraft((now) => now && { ...now, sent })
    const accepted = await send(sent, saved)
    if (accepted) {
      // Keep what the server stored until it is read back, so the accepted value reads as saved.
      setDraft((now) => now && { ...now, value: sent, acceptedOver: { saved } })
    } else {
      setDraft((now) => now && { ...now, sent: sentAfter(accepted, sent, before) })
    }
    return accepted
  }

  return {
    value,
    setValue,
    dirty,
    changed: savedUnseen(draft, saved),
    reset,
    keep,
    amend,
    save,
    reading,
    setReading,
  }
}

/**
 * What a form showed when the pick being read was made, or shows now while none is. A draft is made
 * over this, so a change saved during the read is asked about. It is never what the form displays.
 */
export function useShownAtPick<T>(shown: T, setReading: (reading: boolean) => void) {
  const [atPick, setAtPick] = useState<{ shown: T } | null>(null)

  function onReading(now: boolean) {
    setAtPick((before) => (now ? (before ?? { shown }) : null))
    setReading(now)
  }

  return [atPick ? atPick.shown : shown, onReading] as const
}

/** Sends `sent` for a draft that notes it itself, which keeps it only while it may have landed. */
export async function sendNoted<T, D extends { sent?: T }, R>(
  amend: (change: (draft: D) => D) => void,
  sent: T,
  before: T | undefined,
  send: () => Promise<R>,
) {
  amend((draft) => ({ ...draft, sent }))
  const result = await send()
  amend((draft) => ({ ...draft, sent: sentAfter(result, sent, before) }))
}

/**
 * Checks a record edit against the loaded batch, then sends it. A refused or failed save keeps the
 * draft and offers to load current values, so the operator retries explicitly. `onSaved` clears
 * a draft that does not follow the saved value, such as a choice to map.
 */
export function useRecordSave<Change extends CaptureEditDto['change'] = FormChange>(
  batch: CaptureSnapshotDto,
  save: Save<Change>,
  onSaved?: () => void,
) {
  const [problem, setProblem] = useState('')
  const [unsaved, setUnsaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const reload = useRetryReload()
  const { setSaving } = useRecordSaving()

  async function send(
    change: Change,
    basis?: EditBasis,
    after?: string,
    replan?: Replan,
    given?: string,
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
      const saved = await (replan
        ? save(change, basis, after, replan, given)
        : save(change, ...(basis ? [basis] : [])))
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

  return {
    send,
    problem,
    busy,
    retry,
    /** Another save of the form takes over what the last one was told. */
    forget() {
      setProblem('')
      setUnsaved(false)
    },
  }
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
