import type { CaptureSnapshotDto } from '../capture.ts'
import type { BatchRecordsDto } from '../records.ts'
import { projectRecords, type RecordsInput } from '../records-projection.ts'
import { BatchMatch } from '../match.ts'
import { checked, checkedPart } from './checked.ts'

/**
 * The Records read the server would send for these reads: it runs the same projection the
 * server's Records route runs, so a fixture cannot hold records the reads don't produce.
 */
export function batchRecords(
  capture: CaptureSnapshotDto,
  input: Partial<Omit<RecordsInput, 'capture'>> = {},
): BatchRecordsDto {
  // Every value the caller supplies is checked before anything is derived from it.
  checked('CaptureSnapshot', capture)
  // Only an absent read is skipped; `null` or another wrong value is refused.
  if (input.processing !== undefined) {
    checked('ProcessingSnapshot', input.processing)
  }
  if (input.match !== undefined) {
    checkedPart('BatchMatch', BatchMatch, input.match)
  }
  return checked(
    'BatchRecords',
    projectRecords({ processing: undefined, lotGroups: null, ...input, capture }),
  )
}
