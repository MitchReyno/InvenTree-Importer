import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { withKeptReads } from '#/capture/kept-reads'

/** Longer than the server gives InvenTree to answer one read. */
export const RECORD_READ_LIMIT_MS = 30_000

/** `read`, or a failure once it has run too long, so nothing waits on it for ever. */
export function withinLimit<T>(read: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('record_read_overdue')), RECORD_READ_LIMIT_MS)
    void read.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/**
 * Holds what a page shows while records are read into its batch. A pick is saved over what its
 * form showed, so that may not change between the pick and its answer. `holds` is false on a page
 * whose forms replace nothing, and ends any wait when the operator leaves one that does.
 */
export function useRecordReads(holds: boolean) {
  const running = useRef(0)
  const [reading, setReading] = useState(false)
  const waiting = useRef<(() => void)[]>([])
  const held = holds && reading

  const release = useCallback(() => {
    for (const go of waiting.current.splice(0)) {
      go()
    }
  }, [])

  const holding = useRef(holds)
  useEffect(() => {
    holding.current = holds
    if (!holds) {
      release()
    }
    return () => {
      holding.current = false
      release()
    }
  }, [holds, release])

  /** Counts `read` as running until its caller has acted on it. */
  function track<T>(read: Promise<T>): Promise<T> {
    running.current += 1
    setReading(true)

    const ended = () => {
      running.current -= 1
      if (running.current === 0) {
        setReading(false)
        release()
      }
    }

    // Queued behind the caller's own wait, so its choice is made over what was shown.
    queueMicrotask(() => void read.then(ended, ended))
    return read
  }

  /** Settles once no read holds the page, at once when none does. */
  async function ended() {
    while (holding.current && running.current > 0) {
      await new Promise<void>((resolve) => waiting.current.push(resolve))
    }
  }

  return { held, track, ended }
}

/** `latest`, or while `held`, the batch as the hold began with only the records read since. */
export function useHeldBatch(latest: CaptureSnapshotDto | null, held: boolean) {
  const [kept, setKept] = useState<{ batch: CaptureSnapshotDto | null } | null>(null)
  if (held !== (kept !== null)) {
    setKept(held ? { batch: latest } : null)
  }
  return useMemo(() => {
    const shown = held && kept ? kept.batch : latest
    return shown && withKeptReads(shown, latest)
  }, [held, kept, latest])
}
