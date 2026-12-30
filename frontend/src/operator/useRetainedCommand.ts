import { useRef, useState } from 'react'
import { useTrackCommand } from '#/context'
import { isBoundaryBlock, WritesBlocked } from '#/lifecycle/write-gate'
import {
  classifyFailure,
  failureMessage,
  leavesEarlierSendUnknown,
  refusedForAccess,
  type CommandFailure,
} from './command-failure'

interface Intent<I> {
  input: I
  key: string
  dispatched: boolean
  boundary: boolean
}

export interface RetainedCommand<I, R> {
  busy: boolean
  failure: CommandFailure | null
  message: string
  /** True while an uncertain intent must be retried exactly or explicitly discarded. */
  pending: boolean
  /** True once a retained intent hit a history or update boundary and can only be discarded. */
  boundary: boolean
  hasPendingIntent: () => boolean
  /** The latest failure as it is now, for a caller that awaited an attempt. */
  failureNow: () => { code: string | null; message: string } | null
  submit: (input: I) => Promise<R | null>
  retry: () => Promise<R | null>
  discard: () => void
}

/**
 * Binds one payload to one idempotency key until the server confirms or definitely refuses it.
 * An uncertain or boundary-interrupted outcome keeps the payload and key until resolved or
 * explicitly discarded; a boundary stops retry without erasing an earlier unconfirmed attempt.
 */
export function useRetainedCommand<I, R>(
  send: (input: I, key: string) => Promise<R>,
): RetainedCommand<I, R> {
  const track = useTrackCommand()
  const intent = useRef<Intent<I> | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, showFailure] = useState<CommandFailure | null>(null)
  const latestFailure = useRef<CommandFailure | null>(null)

  function setFailure(value: CommandFailure | null) {
    latestFailure.current = value
    showFailure(value)
  }

  async function run(current: Intent<I>) {
    setBusy(true)
    setFailure(null)
    try {
      const result = await track(() => send(current.input, current.key))
      intent.current = null
      return result
    } catch (error) {
      const classified = classifyFailure(error)
      let shownFailure = classified
      if (classified.kind === 'boundary') {
        current.dispatched = true
        current.boundary = true
      } else if (classified.kind === 'uncertain') {
        current.dispatched = true
      } else if (error instanceof WritesBlocked && current.dispatched) {
        if (isBoundaryBlock(error.reason)) {
          current.boundary = true
          shownFailure = { kind: 'boundary', code: error.reason }
        }
      } else if (!current.dispatched || !leavesEarlierSendUnknown(error)) {
        intent.current = null
      } else if (!refusedForAccess(error)) {
        // It says nothing of the earlier send, which stays unconfirmed.
        shownFailure = { kind: 'uncertain', code: classified.code }
      }
      setFailure(shownFailure)
      return null
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    failure,
    message: failure ? failureMessage(failure) : '',
    pending: intent.current !== null,
    boundary: intent.current?.boundary ?? false,
    hasPendingIntent: () => intent.current !== null,
    failureNow() {
      const latest = latestFailure.current
      return latest && { code: latest.code, message: failureMessage(latest) }
    },

    submit(input) {
      if (intent.current?.boundary) {
        return Promise.resolve(null)
      }
      if (intent.current) {
        return run(intent.current)
      }
      intent.current = { input, key: crypto.randomUUID(), dispatched: false, boundary: false }
      return run(intent.current)
    },

    retry() {
      if (!intent.current || intent.current.boundary) {
        return Promise.resolve(null)
      }
      return run(intent.current)
    },

    discard() {
      intent.current = null
      setFailure(null)
    },
  }
}
