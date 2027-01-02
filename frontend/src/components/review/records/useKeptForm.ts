import { useState } from 'react'
import { useDirtySources } from '#/operator/useDirtySources'
import { useLastView } from '#/records/useLastView'

/**
 * Keeps a form while it has unsaved work, whatever a later read takes away. `view` is what the form
 * is drawn with, or null while the batch has nothing for it to edit. It is then drawn as it last
 * was, `closed`, until its work is saved or dropped. The form must report through `reportFor`.
 *
 * `subject` says which thing `view` is of, where another can take its place. The form keeps one's
 * work from the next, which is drawn once that work is gone. Key the form by the `subject` returned.
 */
export function useKeptForm<View extends object>(
  view: View | null,
  report: (dirty: boolean) => void,
  subject = '',
) {
  const drafts = useDirtySources(report)
  const [held, setHeld] = useState(subject)
  const replaced = view !== null && subject !== held
  if (replaced && !drafts.dirty) {
    setHeld(subject)
  }
  const current = replaced && drafts.dirty ? null : view
  const last = useLastView(current)
  return {
    shown: current ?? (drafts.dirty ? last : null),
    closed: current === null,
    subject: held,
    reportFor: drafts.forSource,
    /** Drops a closed form with its work. */
    discard: drafts.clear,
  }
}
