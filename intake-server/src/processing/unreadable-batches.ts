import { DecodeError } from '@invimport/contracts/json'
import { IntakeError } from '#/errors/intake-error.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'

/** The refusals that mean a batch's own stored records are inconsistent or over a limit. */
const UNREADABLE_CODES: ReadonlySet<string> = new Set([
  'capture_capacity',
  'media_input_capacity',
  'native_source_binding_invalid',
  'noncanonical_retained_input',
  'operator_review_capacity',
  'processing_capacity',
  'processing_media_binding_invalid',
  'retained_message_binding_invalid',
  'retained_preparation_corrupt',
  'retained_proposal_binding_invalid',
  'retained_question_binding_invalid',
  'retained_question_figure_missing',
])

function unreadable(error: unknown) {
  return (
    error instanceof DecodeError ||
    (error instanceof IntakeError && UNREADABLE_CODES.has(error.code))
  )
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
