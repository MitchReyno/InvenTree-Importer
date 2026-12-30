import { DecodeError } from '@invimport/contracts/json'
import { CaptureError } from '#/capture/model.ts'
import { log } from '#/events/log.ts'
import { clock } from '#/time/clock.ts'
import { ProcessingError } from './model.ts'

/** How long a batch's failure is logged once for: the header is read every few seconds. */
export const UNREADABLE_LOG_MS = 10 * 60_000

/**
 * Lets a read across batches leave out one whose own records can't be read. Only a failure our own
 * code found in those records counts. Any other, such as a database error that leaves the
 * transaction unusable, fails the whole read.
 */
export function unreadableBatches() {
  const logged = new Map<string, number>()

  return {
    /** What `read` gives for the batch, or undefined when its records can't be read. */
    async readable<T extends object | number>(
      batchId: string,
      read: () => T | Promise<T>,
    ): Promise<T | undefined> {
      try {
        return await read()
      } catch (error) {
        if (
          !(error instanceof DecodeError) &&
          !(error instanceof ProcessingError) &&
          !(error instanceof CaptureError)
        ) {
          throw error
        }
        const last = logged.get(batchId)
        if (last === undefined || clock.now() - last >= UNREADABLE_LOG_MS) {
          logged.set(batchId, clock.now())
          log.warn({ event: 'batch_left_out_unreadable', batch_id: batchId, error })
        }
        return undefined
      }
    },
  }
}

export type UnreadableBatches = ReturnType<typeof unreadableBatches>
