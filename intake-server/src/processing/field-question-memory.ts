import { clock } from '#/time/clock.ts'

/**
 * How long a count stands while its batch's stream stays put. A backstop for a write that opens or
 * closes a question without appending an event.
 */
export const FIELD_QUESTION_COUNT_MS = 10 * 60_000

/**
 * How many field questions each batch had when they were last worked out. A question is derived
 * from the batch's own rows, and every write to those appends to the batch's stream, so a count
 * read under one stream head stands until that head moves.
 */
export function fieldQuestionMemory() {
  const counts = new Map<string, { head: string; count: number | undefined; at: number }>()

  return {
    /**
     * The batch's count under this head, undefined when its records couldn't be read, and whether
     * it is old enough to work out again.
     */
    recall(batchId: string, head: string) {
      const known = counts.get(batchId)
      if (known?.head !== head) {
        return undefined
      }
      return { count: known.count, due: clock.now() - known.at >= FIELD_QUESTION_COUNT_MS }
    },

    /** Keeps what a snapshot that read the stream at this head worked out. */
    record(batchId: string, head: string, count: number | undefined) {
      counts.set(batchId, { head, count, at: clock.now() })
    },
  }
}

export type FieldQuestionMemory = ReturnType<typeof fieldQuestionMemory>
