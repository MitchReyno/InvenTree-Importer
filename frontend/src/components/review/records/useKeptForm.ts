import { useDirtySources } from '#/operator/useDirtySources'
import { useLastView } from '#/records/useLastView'

/**
 * Keeps a form while it has unsaved work, whatever a later read takes away. `view` is what the form
 * is drawn with, or null while the batch has nothing for it to edit. It is then drawn as it last
 * was, `closed`, until its work is saved or dropped. The form must report through `reportFor`.
 */
export function useKeptForm<View extends object>(
  view: View | null,
  report: (dirty: boolean) => void,
) {
  const drafts = useDirtySources(report)
  const last = useLastView(view)
  return {
    shown: view ?? (drafts.dirty ? last : null),
    closed: view === null,
    reportFor: drafts.forSource,
    /** Drops a closed form with its work. */
    discard: drafts.clear,
  }
}
