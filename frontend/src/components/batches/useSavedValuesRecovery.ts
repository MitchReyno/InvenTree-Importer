import { useEffect, useEffectEvent, useRef } from 'react'
import type { FreshRead } from '#/queries/useFreshRead'

/** How often, at least, saved values are read again while they can't be read. */
const SAVED_VALUES_RETRY_MS = 5000

/** The saved values' one timer: the poll, and no slower than the retry while they can't be read. */
export function savedValuesInterval(poll: number | false, unavailable: boolean) {
  return unavailable ? Math.min(poll || SAVED_VALUES_RETRY_MS, SAVED_VALUES_RETRY_MS) : poll
}

/** Gives `recovered` the first newly verified read after the saved values couldn't be read. */
export function useSavedValuesRecovery<T>(
  unavailable: boolean,
  { verifiedData, verifiedOrder }: Pick<FreshRead<T>, 'verifiedData' | 'verifiedOrder'>,
  recovered: (value: T) => void,
) {
  const take = useEffectEvent(recovered)
  const outage = useRef(false)
  // The last read verified before the outage. The one that ends it can have started before the
  // outage was noticed, so it is told by being another read, not by when it started.
  const before = useRef(0)
  useEffect(() => {
    const order = verifiedOrder ?? 0
    if (unavailable) {
      outage.current = true
    } else if (!outage.current) {
      before.current = order
    } else if (verifiedData !== undefined && order > before.current) {
      outage.current = false
      before.current = order
      take(verifiedData)
    }
  }, [unavailable, verifiedData, verifiedOrder])
}
