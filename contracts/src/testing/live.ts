import type { LiveCursorDto, LiveFrameDto, LiveTopicDto } from '../live.ts'
import { LIVE_PROTOCOL } from '../live.ts'
import { checked } from './checked.ts'

/** A read that names its batch and the stream position it was read at. */
export type StreamRead = { cursor: LiveCursorDto } & ({ id: string } | { batch_id: string })

const batchOf = (read: StreamRead) => ('batch_id' in read ? read.batch_id : read.id)

/**
 * The `changed` frame announcing the window that ends at `read`'s cursor. The server sends no
 * progress yet, so no window's status is covered (`intake-server/src/live/routes.ts`).
 */
export function liveChanged(
  read: StreamRead,
  topics: readonly LiveTopicDto[],
  options: { progress_count?: number; status_covered?: boolean } = {},
): LiveFrameDto {
  return checked('LiveFrame', {
    type: 'changed',
    protocol: LIVE_PROTOCOL,
    batch_id: batchOf(read),
    stream_id: read.cursor.stream_id,
    sequence: read.cursor.sequence,
    reset: false,
    topics: [...topics],
    progress_count: options.progress_count ?? 0,
    status_covered: options.status_covered ?? false,
  })
}

/** The `ready` frame for a subscription at each read's cursor. */
export function liveReady(
  reads: readonly StreamRead[],
  options: { truncated?: boolean; history_id?: string } = {},
): LiveFrameDto {
  return checked('LiveFrame', {
    type: 'ready',
    protocol: LIVE_PROTOCOL,
    cursors: reads.map((read) => ({ ...read.cursor, batch_id: batchOf(read) })),
    truncated: options.truncated ?? false,
    ...(options.history_id ? { history_id: options.history_id } : {}),
  })
}
