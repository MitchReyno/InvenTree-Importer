import { IntakeError } from '#/errors/intake-error.ts'
import { isStoredDataFault } from '#/errors/stored-data-fault.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'

/** The refusals that mean a batch holds more than a read takes. */
const OVER_LIMIT: ReadonlySet<string> = new Set(['capture_capacity', 'processing_capacity'])

function unreadable(error: unknown) {
  return isStoredDataFault(error) || (error instanceof IntakeError && OVER_LIMIT.has(error.code))
}

/**
 * Lets a read across batches leave out one whose own records can't be read. Only a failure our own
 * code found in those records counts. Any other, such as a database error that leaves the
 * transaction unusable or a batch that isn't there, fails the whole read.
 */
export function unreadableBatches() {
  const runs = keyedFailureRun({
    failed: 'batch_left_out_unreadable',
    recovered: 'batch_readable_again',
  })

  return {
    /**
     * What `read` gives, or undefined when the batch's records can't be read. `part` names what of
     * the batch it reads, since one part can fail while another goes through.
     */
    async readable<T extends object | number>(
      batchId: string,
      part: string,
      read: () => T | Promise<T>,
    ): Promise<T | undefined> {
      const key = `${batchId} ${part}`
      const fields = { batch_id: batchId, part }
      try {
        const value = await read()
        runs.succeeded(key, fields)
        return value
      } catch (error) {
        if (!unreadable(error)) {
          throw error
        }
        runs.failed(key, { ...fields, error })
        return undefined
      }
    },
  }
}

export type UnreadableBatches = ReturnType<typeof unreadableBatches>
