import { useEffect, useState, useSyncExternalStore } from 'react'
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
  const [refused, setRefused] = useState(false)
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

  // A field that is disabled, or goes, is never left.
  useEffect(() => {
    if (disabled) {
      edits.leave(key)
    }
  }, [disabled, edits, key])
  useEffect(() => () => edits.leave(key), [edits, key])

  const sender: Sender = {
    async send(change, revision, replan) {
      const saved = await editOrUnknown(change, revision, undefined, replan)
      return typeof saved === 'object' ? saved : false
    },
    forget: forgetUnanswered,
  }

  async function deliver(send: () => ReturnType<typeof edits.again>) {
    setRefused(false)
    setSaving(true)
    try {
      setRefused((await send()) === false)
    } finally {
      setSaving(false)
    }
  }

  return {
    ...view,
    /** The last save saved nothing. The page says why. */
    refused,
    type: (text: string) => edits.type(definition, text, shown),
    leave: () => edits.leave(key),
    keepMine: () => edits.keepMine(definition),
    takeSaved: () => edits.discard(key),
    save: () => deliver(() => edits.save(definition, sender)),
    again: () => deliver(() => edits.again(sender)),
  }
}
