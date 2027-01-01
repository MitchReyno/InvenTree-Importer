import { useEffect, useState } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { StartFreshEligibilityDto } from '@invimport/contracts'
import { FAILED_READ_RECOVERY_MS } from '#/queries/useFreshRead'

/** How often the agent settings are read again while a display or decision depends on them. */
export const SETTINGS_VERIFY_MS = 45_000

/** How old the settings a decision is compared with may be, however quiet the connection. */
const SETTINGS_MAX_AGE_MS = 60_000

export function settingsAreRecent(readAt: number) {
  return Date.now() - readAt < SETTINGS_MAX_AGE_MS
}

/** `settingsAreRecent`, turning false on its own once the read is too old. */
export function useRecentSettings(readAt: number) {
  const [expired, setExpired] = useState<number | null>(null)
  // A timer, since nothing else renders when a read only gets older.
  useEffect(() => {
    const timer = setTimeout(
      () => setExpired(readAt),
      Math.max(0, readAt + SETTINGS_MAX_AGE_MS - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [readAt])

  return expired !== readAt && settingsAreRecent(readAt)
}

/** A caller's own poll interval, or the settings check's when that is sooner. */
export function settingsInterval(poll: number | false) {
  return poll === false ? SETTINGS_VERIFY_MS : Math.min(poll, SETTINGS_VERIFY_MS)
}

/**
 * Reads the older side again while Start fresh decisions and the agent settings disagree: at once,
 * then at the failed-read pace until they agree. A settings frame usually does this first; this
 * covers a missed one, and either read landing first on a new page.
 */
export function useSettingsCatchUp(
  decisions: readonly (StartFreshEligibilityDto | undefined)[],
  decisionsKey: QueryKey,
  settingsRevision: string | undefined,
  settingsKey: QueryKey,
) {
  const queryClient = useQueryClient()
  const used = decisions.flatMap((decision) => decision?.settings_revision ?? [])
  const behind =
    settingsRevision !== undefined && used.some((one) => BigInt(one) < BigInt(settingsRevision))
  const ahead =
    settingsRevision !== undefined && used.some((one) => BigInt(one) > BigInt(settingsRevision))
  const decisionsHash = JSON.stringify(decisionsKey)
  const settingsHash = JSON.stringify(settingsKey)

  // Starts reads, which only an effect may do.
  useEffect(() => {
    if (!behind && !ahead) {
      return
    }

    const catchUp = () => {
      if (document.visibilityState === 'hidden') {
        return
      }
      if (behind) {
        void queryClient.invalidateQueries({ queryKey: JSON.parse(decisionsHash) as QueryKey })
      }
      if (ahead) {
        void queryClient.invalidateQueries({ queryKey: JSON.parse(settingsHash) as QueryKey })
      }
    }

    catchUp()
    const timer = setInterval(catchUp, FAILED_READ_RECOVERY_MS)
    return () => clearInterval(timer)
  }, [queryClient, behind, ahead, decisionsHash, settingsHash])
}
