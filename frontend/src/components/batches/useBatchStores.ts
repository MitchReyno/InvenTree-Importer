import { useMemo } from 'react'
import { createAnswerOutcomes } from '#/processing/answer-outcomes'
import { createDrawerRestore } from '#/processing/drawer-restore'
import { createSavedStatus } from '#/processing/saved-status'

/** What one batch's Processing keeps above its remounts; another batch starts with its own. */
export function useBatchStores(id: string) {
  // Above Processing's remount key, so a drawer open when an answer reloads comes back.
  const drawerRestore = useMemo(createDrawerRestore, [id])
  // Confirmed answers outlive Processing's remounts until a read shows them answered.
  const answerOutcomes = useMemo(createAnswerOutcomes, [id])
  // Processing's saved-but-unread status outlives the same remounts.
  const savedStatus = useMemo(createSavedStatus, [id])

  return { drawerRestore, answerOutcomes, savedStatus }
}
