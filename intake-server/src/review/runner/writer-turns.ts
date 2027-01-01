/**
 * Who may send now. One apply child at a time may hold the writer claim, and a dispatch comes
 * first: files being sent are told to stop, and it starts once they have.
 */
export interface WriterTurns {
  dispatch<T>(work: () => Promise<T>): Promise<T>
  /** Runs `work` unless a dispatch or other files have the turn; null when they do. */
  files<T>(work: (stop: AbortSignal) => Promise<T>): Promise<T> | null
}

export function writerTurns(): WriterTurns {
  let dispatches = 0
  let files: { stop: AbortController; ended: Promise<unknown> } | null = null

  return {
    async dispatch(work) {
      dispatches += 1
      try {
        files?.stop.abort()
        await files?.ended.catch(() => undefined)
        return await work()
      } finally {
        dispatches -= 1
      }
    },

    files(work) {
      if (dispatches > 0 || files) {
        return null
      }
      const stop = new AbortController()
      const ended = work(stop.signal).finally(() => {
        files = null
      })
      files = { stop, ended }
      return ended
    },
  }
}
