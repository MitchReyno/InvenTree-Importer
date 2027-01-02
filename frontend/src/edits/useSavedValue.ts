import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useBatchCommands, useEdits, useRecordSaving } from '#/context'
import { reportDirty, type DirtyReport } from '#/navigation/unsaved-changes'
import type { Sender } from './edits'
import type { SavedValue } from './saved-value'

type Options = {
  /** Nothing can be typed, so the field shows what is saved. */
  disabled: boolean
  /** What the value belongs to, such as a Part's name, for the page's list of unsaved work. */
  of: string
  /** The list of unsaved work the page has now, kept stable between renders. */
  report: DirtyReport
}

/**
 * One saved value as a form draws and changes it. The page's store holds the edit, so the form
 * keeps none of its own. `shown` is what to draw until the batch is read.
 */
export function useSavedValue<Value>(
  definition: SavedValue<Value>,
  shown: Value,
  { disabled, of, report }: Options,
) {
  const edits = useEdits()
  const { editOrUnknown, forgetUnanswered } = useBatchCommands()
  const { setSaving } = useRecordSaving()
  useSyncExternalStore(edits.subscribe, edits.version)
  const view = edits.look(definition, shown)
  const { key, label } = definition

  // Told by the store and not by the form, so it can't go on counting an edit that has ended.
  useEffect(() => {
    const change = {
      label: `${of} · ${label.toLowerCase()}`,
      discard: () => edits.discard(key),
    }
    let told: boolean | undefined

    function tell() {
      const unsaved = edits.unsaved(key)
      if (unsaved !== told) {
        told = unsaved
        reportDirty(report, unsaved, unsaved ? [change] : [])
      }
    }

    tell()
    const stop = edits.subscribe(tell)
    return () => {
      stop()
      report(false)
    }
  }, [edits, key, label, of, report])

  const leave = useCallback(() => edits.leave(key), [edits, key])
  // A field that is disabled, or goes, is never left.
  const off = disabled || view.gone
  useEffect(() => {
    if (off) {
      leave()
    }
  }, [off, leave])
  useEffect(() => leave, [leave])

  const reads = useRef(new Map<string, number>())

  /** Tells the edit when a picker of its form starts and ends reading a record into the batch. */
  const reading = (picker: string) => (now: boolean) => {
    const token = reads.current.get(picker)
    if (now) {
      reads.current.set(picker, edits.pick(definition, view.saved))
    } else if (token !== undefined) {
      reads.current.delete(picker)
      edits.picked(key, token)
    }
  }

  const sender: Sender = {
    async send(change, revision, replan) {
      const saved = await editOrUnknown(change, revision, undefined, replan)
      return typeof saved === 'object' ? saved : false
    },
    forget: forgetUnanswered,
  }

  async function deliver(send: () => ReturnType<typeof edits.again>) {
    setSaving(true)
    try {
      await send()
    } finally {
      setSaving(false)
    }
  }

  return {
    ...view,
    // Over the value this drew, which is newer than `shown` while the page waits to follow a read.
    type: (text: string) => edits.type(definition, text, view.saved),
    /** `next` is given the value as it is then. `over` is what it replaces, where that changes. */
    change: (next: (value: Value) => Value, over?: Value) =>
      edits.change(definition, next, view.saved, over),
    reading,
    readingOf: (picker: string) => view.standing === 'reading' && reads.current.has(picker),
    enter: () => edits.enter(key),
    away: () => edits.away(key),
    leave,
    keepMine: () => edits.keepMine(definition),
    takeSaved: () => edits.discard(key),
    save: () => deliver(() => edits.save(definition, sender)),
    again: () => deliver(() => edits.again(sender)),
  }
}

export type HeldValue<Value> = ReturnType<typeof useSavedValue<Value>>
