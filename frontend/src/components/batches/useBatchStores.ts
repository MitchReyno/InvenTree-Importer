import { useMemo } from 'react'
import { createEdits } from '#/edits/edits'
import { createAnswerOutcomes } from '#/processing/answer-outcomes'
import { createDrawerRestore } from '#/processing/drawer-restore'
import { createSavedStatus } from '#/processing/saved-status'

/** What one batch's pages keep above their remounts; another batch starts with its own. */
export function useBatchStores(id: string) {
  // Above Processing's remount key, so a drawer open when an answer reloads comes back.
  const drawerRestore = useMemo(createDrawerRestore, [id])
  // Confirmed answers outlive Processing's remounts until a read shows them answered.
  const answerOutcomes = useMemo(createAnswerOutcomes, [id])
  // Processing's saved-but-unread status outlives the same remounts.
  const savedStatus = useMemo(createSavedStatus, [id])
  // An edit outlives the form it was made in.
  const edits = useMemo(createEdits, [id])

  return { drawerRestore, answerOutcomes, savedStatus, edits }
}
