import type { LiveCursorDto, LiveFrameDto, LiveTopicDto } from '../live.ts'
import { LIVE_PROTOCOL, LiveTopic } from '../live.ts'
import { Type } from '@sinclair/typebox'
import { CursorSequence, Id } from '../scalars.ts'
import { checked, checkedPart } from './checked.ts'

/** A read that names its batch and the stream position it was read at. */
export type StreamRead = { cursor: LiveCursorDto } & ({ id: string } | { batch_id: string })

const batchOf = (read: StreamRead) => ('batch_id' in read ? read.batch_id : read.id)

const Cursor = Type.Object({ stream_id: Id, sequence: CursorSequence })
const StreamReadInput = Type.Union([
  Type.Object({ cursor: Cursor, batch_id: Id }),
  Type.Object({ cursor: Cursor, id: Id }),
])
const ReadyOptions = Type.Object(
  { truncated: Type.Optional(Type.Boolean()), history_id: Type.Optional(Type.String()) },
  { additionalProperties: false },
)

/**
 * The `changed` frame announcing the window that ends at `read`'s cursor. The server sends no
 * progress yet, so no window's status is covered (`intake-server/src/live/pass-frames.ts`).
 */
export function liveChanged(read: StreamRead, topics: readonly LiveTopicDto[]): LiveFrameDto {
  checkedPart('StreamRead', StreamReadInput, read)
  checkedPart('LiveTopics', Type.Array(LiveTopic), topics)
  return checked('LiveFrame', {
    type: 'changed',
    protocol: LIVE_PROTOCOL,
    batch_id: batchOf(read),
    stream_id: read.cursor.stream_id,
    sequence: read.cursor.sequence,
    reset: false,
    topics: [...topics],
    progress_count: 0,
    status_covered: false,
  })
}

/** The `ready` frame for a subscription at each read's cursor. */
export function liveReady(
  reads: readonly StreamRead[],
  options: { truncated?: boolean; history_id?: string } = {},
): LiveFrameDto {
  checkedPart('LiveReadyOptions', ReadyOptions, options)
  checkedPart('LiveReads', Type.Array(StreamReadInput), reads)
  // The server sends one head per batch, each on its own stream (`live/projection.service.ts`).
  for (const key of [(read: StreamRead) => read.cursor.stream_id, batchOf]) {
    const named = reads.map(key)
    const repeated = named.find((name, index) => named.indexOf(name) !== index)
    if (repeated) {
      throw new Error(`LiveFrame refuses the built value: /cursors ${repeated} is listed twice`)
    }
  }
  return checked('LiveFrame', {
    type: 'ready',
    protocol: LIVE_PROTOCOL,
    cursors: reads.map((read) => ({ ...read.cursor, batch_id: batchOf(read) })),
    truncated: options.truncated ?? false,
    ...(options.history_id === undefined ? {} : { history_id: options.history_id }),
  })
}

/** The `agent_settings` frame a socket's pass sends when it reads a new settings revision. */
export function liveAgentSettings(revision: string): LiveFrameDto {
  return checked('LiveFrame', { type: 'agent_settings', protocol: LIVE_PROTOCOL, revision })
}
