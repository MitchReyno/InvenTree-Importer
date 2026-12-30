import { useState } from 'react'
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

interface FieldEdit<K extends keyof Snapshot> {
  batch: Pick<Snapshot, K>
  /** What is edited, where one form edits several in turn. */
  subject?: string
  /** The fields as saved in a batch; null when what is edited isn't in it. */
  read: (batch: Pick<Snapshot, K>) => EditFields | null
  /** The same fields as the form would save them now. */
  entered: EditFields
  /** The edit of just the fields named, on `batch`. */
  change: (batch: Pick<Snapshot, K>, names: readonly string[]) => CaptureEditDto['change']
}

interface Over {
  subject: string | undefined
  fields: EditFields
}

/**
 * A form's edit, from one comparison: the fields that would be saved differently. They decide
 * whether there is anything to save, what is sent, and what must be as the operator saw it. The
 * server takes each field a change names as a correction, so no other is ever named.
 */
export function useFieldEdit<K extends keyof Snapshot>({
  batch,
  subject,
  read,
  entered,
  change,
}: FieldEdit<K>) {
  // The values the draft is over: those the form opened on, or last saved.
  const [over, setOver] = useState<Over>(() => ({ subject, fields: read(batch) ?? {} }))
  let before = over.fields
  if (over.subject !== subject) {
    before = read(batch) ?? {}
    setOver({ subject, fields: before })
  }
  const changed = Object.keys(entered).filter((name) => !same(entered[name], before[name]))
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
      setOver({ subject, fields: entered })
    }
    return saved
  }

  return { changed, unsaved, save }
}
