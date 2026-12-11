import type { CaptureSnapshotDto } from '../capture.ts'
import type { BatchRecordsDto } from '../records.ts'
import { projectRecords, type RecordsInput } from '../records-projection.ts'
import { checked } from './checked.ts'

/**
 * The Records read the server would send for these reads: it runs the same projection the
 * server's Records route runs, so a fixture cannot hold records the reads don't produce.
 */
export function batchRecords(
  capture: CaptureSnapshotDto,
  input: Partial<Omit<RecordsInput, 'capture'>> = {},
): BatchRecordsDto {
  return checked(
    'BatchRecords',
    projectRecords({ processing: undefined, lotGroups: null, ...input, capture }),
  )
}
