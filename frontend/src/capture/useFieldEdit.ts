import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FieldValues, UseFormWatch } from 'react-hook-form'
import type { CaptureEditDto } from '@invimport/contracts'
import { same, useReplan, type Replaced } from './replan'
import type { CaptureEdit, Snapshot } from './types'

/** What a form would save, by the name a change gives each field. */
export type EditFields = Record<string, unknown>

/** What the operator calls a field, where a change names it otherwise. */
const NAMES: Record<string, string> = {
  part_subject_id: 'shared Part',
  context: 'details',
  choice: 'Part choice',
}

interface FieldEdit {
  batch: Snapshot
  /** The fields as saved in a batch; null when what is edited isn't in it. */
  read: (batch: Snapshot) => EditFields | null
  /** The same fields as the form would save them now. */
  entered: EditFields
  /** The edit of just the fields named, on `batch`. */
  change: (batch: Snapshot, names: readonly string[]) => CaptureEditDto['change']
}

/**
 * A form's edit, from one comparison: the fields that would be saved differently. They decide
 * whether there is anything to save, what is sent, and what must be as the operator saw it. The
 * server takes each field a change names as a correction, so no other is ever named.
 */
export function useFieldEdit({ batch, read, entered, change }: FieldEdit) {
  // The values the draft is over: those the form opened on, or last saved.
  const [before, setBefore] = useState<EditFields>(() => read(batch) ?? entered)

  /** The fields that would be saved differently, for what is entered or is just being entered. */
  const differing = (fields: EditFields) =>
    Object.keys(fields).filter((name) => !same(fields[name], before[name]))

  const changed = differing(entered)
  const unsaved = changed.length > 0
  const replan = useReplan(unsaved)

  const replaced = (from: EditFields): Replaced =>
    Object.fromEntries(changed.map((name) => [NAMES[name] ?? name, from[name]]))

  async function save(edit: CaptureEdit) {
    const saved = await edit(
      change(batch, changed),
      undefined,
      undefined,
      replan(
        replaced(before),
        (latest) => {
          const saved = read(latest)
          return saved && replaced(saved)
        },
        (latest) => change(latest, changed),
      ),
    )
    if (saved !== false) {
      setBefore(entered)
    }
    return saved
  }

  return { changed, differing, unsaved, save }
}

/**
 * Tells `report` the values as each input event sets them, so leaving right after one is guarded,
 * and again once a save has settled what is unsaved.
 */
export function useInputReport<T extends FieldValues>(
  watch: UseFormWatch<T>,
  report: (entered: T) => void,
  ...settled: boolean[]
) {
  const latest = useRef(report)
  useLayoutEffect(() => {
    latest.current = report
  })
  useEffect(() => {
    const input = watch((entered) => latest.current(entered as T))
    return () => input.unsubscribe()
  }, [watch])
  const state = settled.join()
  useEffect(() => {
    latest.current(watch())
  }, [watch, state])
}
