import { useEffect, useEffectEvent } from 'react'

/** How often saved values are read again while they can't be read. */
const SAVED_VALUES_RETRY_MS = 5000

/** While saved values can't be read, reads them again every few seconds until it works. */
export function useSavedValuesRetry(unavailable: boolean, retry: () => Promise<void>) {
  const attempt = useEffectEvent(retry)
  // A timer, stopped on recovery or unmount; each attempt waits for the last to finish. An
  // attempt under way is left to finish, so the read that recovers is adopted.
  useEffect(() => {
    if (!unavailable) {
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const schedule = () => {
      timer = setTimeout(() => {
        void attempt().then(() => {
          if (!stopped) {
            schedule()
          }
        })
      }, SAVED_VALUES_RETRY_MS)
    }

    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [unavailable])
}
