import type { AgentSessionDto, AgentSessionListDto } from '@invimport/contracts'
import { continuationFor } from '@invimport/contracts/testing'
import { withContinuation, type Given } from './continuation'

/** Fixed identities for session list fixtures, valid under the contract's ID patterns. */
export const S = {
  batch: (n: number) => `40000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  job: (n: number) => `50000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  attempt: (n: number) => `60000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  lot: (n: number) => `70000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  failure: (n: number) => `80000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
}

const AT = '2026-11-06T01:00:00.000Z'

/**
 * One session row: a queued Research session with no earlier attempts. It and its lots continue as
 * the server says for its states, unless given.
 */
export function sessionRow(partial: Partial<Given<AgentSessionDto>> = {}): AgentSessionDto {
  const row = {
    attempt_id: S.attempt(1),
    batch_id: S.batch(1),
    job_id: S.job(1),
    subject_id: S.lot(1),
    stage: 'research',
    state: 'queued',
    latest_on_job: true,
    attempt_number: 1,
    selection: { provider: 'codex', authentication: 'subscription', model: 'chosen-model' },
    settings_revision: '1',
    queued_at: AT,
    started_at: null,
    finished_at: null,
    state_since: AT,
    native_session_id: null,
    actual_model: null,
    progress: 'queued',
    occupies_lane: false,
    session_state: 'queued',
    latest_status: null,
    archived: false,
    runs_on: 'agent_vm',
    web: { public_pages: true, prefer_datasheets: true },
    start_fresh: { allowed: false, reason: 'session_not_replaceable' },
    earlier_attempts: [],
    earlier_attempt_count: 0,
    ...partial,
  } satisfies Given<AgentSessionDto>
  return withContinuation<AgentSessionDto>(row, () =>
    continuationFor({
      session_state: row.session_state,
      attempt_state: row.state,
      current: row.latest_on_job,
      paused: row.paused === true,
      archived: row.archived,
    }),
  )
}

/** A list read with nothing in it, overridden as a test needs. */
export function sessionList(partial: Partial<AgentSessionListDto> = {}): AgentSessionListDto {
  return {
    sessions: [],
    filter: 'all',
    counts: { needs_attention: 0, working: 0, waiting: 0, queued: 0, done_today: 0, all: 0 },
    totals: { slots_in_use: 0, queued: 0, waiting: 0 },
    batches: [],
    paused_batch_ids: [],
    next_before: null,
    ...partial,
  }
}

export type SessionNames = {
  titles: Readonly<Record<string, string>>
  /** Lot labels by subject. */
  labels: Readonly<Record<string, string>>
  /** Lots that are not retired. */
  live: readonly string[]
}

/**
 * The list as the server sends it to a read with `include_display`: each batch with its title, and
 * each row with its batch's title and its lot's label and liveness (`sessionRow` in
 * `intake-server/src/agents/session/sessions.service.ts`). A name already given stays.
 */
export function withDisplay(
  list: AgentSessionListDto,
  { titles, labels, live }: SessionNames,
): AgentSessionListDto {
  return {
    ...list,
    batches: list.batches.map((batch) => ({ title: titles[batch.batch_id], ...batch })),
    sessions: list.sessions.map((row) => ({
      batch_title: titles[row.batch_id],
      subject_label: row.subject_id === null ? null : (labels[row.subject_id] ?? null),
      subject_live_lot: row.subject_id !== null && live.includes(row.subject_id),
      ...row,
    })),
  }
}
