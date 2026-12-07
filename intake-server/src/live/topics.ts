import { LIVE_TOPICS, type LiveTopicDto } from '@invimport/contracts'

/**
 * The topics a batch-stream event changes. A browser refetches the reads of an event's topics;
 * every topic but `sessions` and `status` covers all of its batch's reads.
 */
export type LiveTopic = LiveTopicDto

/**
 * Every kind a batch-stream event may have, with the topics it changes. `appendEvent` accepts
 * only these keys, and the kinds the installed triggers write are checked against them too.
 *
 * A writer that changes Processing state (an attempt, job, lane, mode or proposal) emits
 * `processing_changed`, even when it also changes a session; `sessions` kinds are for writes
 * that change only session, slot, inbox or outbox rows.
 */
export const EVENT_KIND_TOPICS = {
  capture_changed: ['capture'],
  capture_observation: ['capture'],
  media_retained: ['media'],
  media_prepared: ['media'],
  media_removed: ['media'],
  media_restored: ['media'],
  media_changed: ['media'],
  processing_changed: ['processing'],
  manual_reviewed: ['review'],
  manual_approved: ['review'],
  manual_preparation_started: ['review'],
  manual_prepared: ['review'],
  manual_preparation_blocked: ['review'],
  manual_run_changed: ['review'],
  session_changed: ['sessions'],
  session_inbox_changed: ['sessions'],
  session_slot_released: ['sessions'],
  /** A status line; its payload names the outbox row (`batch_id`, `session_id`, `seq`). */
  session_status: ['status'],
} as const satisfies Record<string, readonly LiveTopic[]>

export type EventKind = keyof typeof EVENT_KIND_TOPICS

/** Whether a retained or trigger-written kind is one this server maps to topics. */
export function isEventKind(kind: string): kind is EventKind {
  return Object.hasOwn(EVENT_KIND_TOPICS, kind)
}

/**
 * The topics of a window's retained kinds, in the contract's order, or null when a kind has no
 * mapping, so the window goes out as a reset.
 */
export function windowTopics(kinds: readonly string[]): LiveTopic[] | null {
  const touched = new Set<LiveTopic>()
  for (const kind of kinds) {
    if (!isEventKind(kind)) {
      return null
    }
    for (const topic of EVENT_KIND_TOPICS[kind]) {
      touched.add(topic)
    }
  }
  return LIVE_TOPICS.filter((topic) => touched.has(topic))
}
