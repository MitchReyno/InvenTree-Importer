import { useCallback, useEffect, useRef, useState } from 'react'
import type { TrackCommand } from '#/context'

/**
 * The batch's commands awaiting their answers, so the page isn't replaced under one. `newest` is
 * the newest revision read so far; `sentAt` is what it was when the first of them was sent.
 */
export function useCommandsInFlight(newest: string | undefined) {
  const count = useRef(0)
  const [sentAt, setSentAt] = useState<string>()
  const known = useRef(newest)
  useEffect(() => {
    known.current = newest
  }, [newest])

  const track = useCallback<TrackCommand>(async (command) => {
    if (count.current === 0) {
      setSentAt(known.current)
    }
    count.current += 1
    try {
      return await command()
    } finally {
      count.current -= 1
      if (count.current === 0) {
        setSentAt(undefined)
      }
    }
  }, [])

  return { sentAt, inFlightNow: () => count.current > 0, track }
}
