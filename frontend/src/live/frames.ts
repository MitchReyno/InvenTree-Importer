import { validate, type LiveFrameDto, type LiveReadyCursorDto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'

/** The longest socket message read, in UTF-16 code units; checked before any parsing. */
const MAX_FRAME_LENGTH = 65_536

/** One socket message as a frame of the live contract; throws for anything else. */
export function parseLiveFrame(data: unknown): LiveFrameDto {
  if (typeof data !== 'string' || data.length > MAX_FRAME_LENGTH) {
    throw new Error('invalid_frame')
  }
  const value = strictJson(data)
  validate('LiveFrame', value)
  return value as LiveFrameDto
}

/** Throws when a `ready` names a stream twice, which the contract allows at different sequences. */
export function refuseRepeatedStreams(cursors: readonly LiveReadyCursorDto[]) {
  if (new Set(cursors.map((cursor) => cursor.stream_id)).size !== cursors.length) {
    throw new Error('duplicate_cursor')
  }
}

/**
 * The binding a frame advances, returned as the same object so the caller can move it on. Its
 * stream must be in the socket's latest `ready`, bound to the same batch, and the frame must be
 * ahead of it; throws otherwise.
 */
export function boundCursor(
  bindings: readonly LiveReadyCursorDto[] | undefined,
  frame: LiveReadyCursorDto,
): LiveReadyCursorDto {
  const cursor = bindings?.find((candidate) => candidate.stream_id === frame.stream_id)
  if (!cursor) {
    throw new Error('unknown_stream')
  }
  if (cursor.batch_id !== frame.batch_id) {
    throw new Error('stream_batch_mismatch')
  }
  if (BigInt(frame.sequence) <= BigInt(cursor.sequence)) {
    throw new Error('cursor_not_ahead')
  }
  return cursor
}

/** Whether a `ready` puts any stream the page holds a cursor for behind that cursor. */
export function headsRegressed(
  held: readonly LiveReadyCursorDto[],
  ready: readonly LiveReadyCursorDto[],
) {
  return ready.some((cursor) => {
    const known = held.find((candidate) => candidate.stream_id === cursor.stream_id)
    return known !== undefined && BigInt(cursor.sequence) < BigInt(known.sequence)
  })
}
