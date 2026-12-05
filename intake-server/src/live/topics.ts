/**
 * The topics a batch-stream event changes. A browser refetches the reads of an event's topics;
 * every topic but `sessions` covers all of its batch's reads.
 */
export type LiveTopic = 'capture' | 'media' | 'processing' | 'review' | 'sessions'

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
} as const satisfies Record<string, readonly LiveTopic[]>

export type EventKind = keyof typeof EVENT_KIND_TOPICS

/** Whether a retained or trigger-written kind is one this server maps to topics. */
export function isEventKind(kind: string): kind is EventKind {
  return Object.hasOwn(EVENT_KIND_TOPICS, kind)
}
