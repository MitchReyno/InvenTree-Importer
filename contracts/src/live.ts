import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { CursorSequence, Digest, Id, IsoTime } from './scalars.ts'
import { statusLine } from './processing.ts'
import { SessionHistoryCursor, SessionHistoryEntryId } from './sessions.ts'

export const LIVE_PROTOCOL = 'bench-intake-live/3' as const
export const LIVE_MAX_STREAMS = 100
export const LIVE_REPLAY_WINDOW = 128
/** The most transcript summaries one window's `progress` frames carry, across all sessions. */
export const LIVE_PROGRESS_ENTRIES = 8
/** The most `progress` frames one window may announce; the browser buffers no more per stream. */
export const LIVE_MAX_PROGRESS_FRAMES = 16

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

/**
 * What a window's committed events changed. Every topic but `sessions` and `status` covers all of
 * its batch's reads; `status` is session status lines alone.
 */
export const LIVE_TOPICS = [
  'capture',
  'media',
  'processing',
  'review',
  'sessions',
  'status',
] as const
export const LiveTopic = Type.Union(LIVE_TOPICS.map((topic) => Type.Literal(topic)))

const protocol = Type.Literal(LIVE_PROTOCOL)
export const LiveCursor = object({ stream_id: Id, sequence: CursorSequence })
const cursors = Type.Array(LiveCursor, { maxItems: LIVE_MAX_STREAMS, uniqueItems: true })
/** A `ready` cursor names its stream's batch, so each `changed` frame can be checked against it. */
export const LiveReadyCursor = object({ stream_id: Id, sequence: CursorSequence, batch_id: Id })
export const LiveSubscribe = object({
  type: Type.Literal('subscribe'),
  protocol,
  csrf_token: Digest,
  cursors,
})
/** A session's newest status line in a window, with its outbox sequence. */
const progressStatus = object({ seq: CursorSequence, text: statusLine, at: IsoTime })
/** A display-only summary of one transcript entry, keyed by its authoritative history ID. */
const progressEntry = object({
  id: SessionHistoryEntryId,
  at: IsoTime,
  summary: Type.String({ minLength: 1, maxLength: 300 }),
})

const changed = (reset: boolean, minTopics: number) =>
  object({
    type: Type.Literal('changed'),
    protocol,
    batch_id: Id,
    stream_id: Id,
    sequence: CursorSequence,
    reset: Type.Literal(reset),
    topics: Type.Array(LiveTopic, {
      minItems: minTopics,
      maxItems: LIVE_TOPICS.length,
      uniqueItems: true,
    }),
    /** How many `progress` frames the server sent for this window, just before this frame. */
    progress_count: Type.Integer({ minimum: 0, maximum: LIVE_MAX_PROGRESS_FRAMES }),
    /** True only when every session's newest status line and its status sort coverage were sent. */
    status_covered: Type.Boolean(),
  })

export const LiveFrame = Type.Union([
  object({
    type: Type.Literal('ready'),
    protocol,
    cursors: Type.Array(LiveReadyCursor, { maxItems: LIVE_MAX_STREAMS, uniqueItems: true }),
    truncated: Type.Boolean(),
    /** The database history the server serves; sent from the restored-history boundary on. */
    history_id: Type.Optional(Id),
  }),
  changed(false, 1),
  // A reset names every topic: nothing in its window is described.
  changed(true, LIVE_TOPICS.length),
  /**
   * Display-only activity for one session in the window ending at `sequence`. It never verifies a
   * read or a command; the browser publishes it only with the matching `changed` frame.
   */
  object({
    type: Type.Literal('progress'),
    protocol,
    batch_id: Id,
    stream_id: Id,
    sequence: CursorSequence,
    session_id: Id,
    status: Type.Union([progressStatus, Type.Null()]),
    // TODO(#2018): no page reads `min_sort` or `entries`.
    /** The lowest history position of the window's status rows, as a history cursor. */
    min_sort: Type.Union([SessionHistoryCursor, Type.Null()]),
    entries: Type.Array(progressEntry, { maxItems: LIVE_PROGRESS_ENTRIES }),
  }),
  /** The agent settings were saved: a hint to read, like `changed`, for state no batch owns. */
  object({ type: Type.Literal('agent_settings'), protocol, revision: CursorSequence }),
  object({ type: Type.Literal('heartbeat'), protocol }),
])
/**
 * Where approvals write: the owned test fake, the local development InvenTree or an external
 * server designated as writable, or nowhere (a read-only target).
 */
export const ApplyTarget = Type.Union(
  (['owned_test', 'local_inventree', 'designated_server', 'none'] as const).map((value) =>
    Type.Literal(value),
  ),
)
export type ApplyTargetDto = Static<typeof ApplyTarget>

export const Readiness = object({
  status: Type.Literal('ready'),
  api_version: Type.Literal('bench-intake-app/1'),
  deployment: Type.Literal('restricted-local-development'),
  /** How the server decides who may use it. */
  identity: Type.Union([Type.Literal('development_key'), Type.Literal('inventree_login')]),
  /** Whether the processing profile gives sessions web access. */
  web: Type.Union([Type.Literal('available'), Type.Literal('unavailable')]),
  media: Type.Union([Type.Literal('configured'), Type.Literal('disabled')]),
  updates: Type.Literal('websocket-with-polling-fallback'),
  apply: Type.Literal('separately-supervised'),
  apply_target: ApplyTarget,
})
export const liveSchemas = { LiveCursor, LiveReadyCursor, LiveSubscribe, LiveFrame, Readiness }
export type LiveTopicDto = Static<typeof LiveTopic>
export type LiveCursorDto = Static<typeof LiveCursor>
export type LiveReadyCursorDto = Static<typeof LiveReadyCursor>
export type LiveSubscribeDto = Static<typeof LiveSubscribe>
export type LiveFrameDto = Static<typeof LiveFrame>
export type ReadinessDto = Static<typeof Readiness>
