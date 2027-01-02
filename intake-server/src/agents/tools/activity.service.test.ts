import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { captureSnapshot, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import { OUTBOX_STREAM, type StoredHistoryRow } from '#/agents/model.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { readBatchActivity } from './activity.service.ts'
import type { HistoryContext } from './history-entries.service.ts'

type Entry = SessionHistoryEntryDto
type ActionRow = StoredHistoryRow & { job_id: string }

/** The batch's stored rows; `activity.service.integration.test.ts` reads real ones. */
const batch = vi.hoisted(() => ({
  jobs: [] as object[],
  sessions: new Set<string>(),
  rows: [] as ActionRow[],
  entries: [] as Entry[],
  asked: [] as unknown[][],
  context: undefined as HistoryContext | undefined,
  statuses: new Map<string, { text: string; at: string; seq: string }>(),
  acked: [] as object[],
  states: [] as { attemptId: string; state: string }[],
}))
vi.mock('#/capture/capture.service.ts', async (original) => ({
  ...(await original<object>()),
  captureInTransaction: async () => ({ snapshot: captureSnapshot() }),
}))
vi.mock('#/processing/reads.service.ts', async (original) => ({
  ...(await original<object>()),
  batchJobAttempts: async () => ({ rows: batch.jobs }),
}))
vi.mock('#/processing/sessions/session-history-job.service.ts', () => ({
  jobsWithSessionHistory: async () => batch.sessions,
}))
vi.mock('./history.repository.ts', async (original) => ({
  ...(await original<object>()),
  selectActionRows: async (_client: unknown, ...asked: unknown[]) => {
    batch.asked.push(asked)
    return { rows: batch.rows }
  },
}))
vi.mock('#/agents/reads.service.ts', async (original) => ({
  ...(await original<object>()),
  sessionStatesOf: async () => batch.states,
}))
vi.mock('./inbox.repository.ts', async (original) => ({
  ...(await original<object>()),
  selectAckedSeqs: async () => ({ rows: batch.acked }),
}))
vi.mock('./history-entries.service.ts', () => ({
  resolveHistoryEntries: async (_client: unknown, context: HistoryContext) => {
    batch.context = context
    return batch.entries
  },
}))
vi.mock('./outbox.service.ts', () => ({
  latestStatuses: async (_client: unknown, attempts: string[]) =>
    new Map([...batch.statuses].filter(([attempt]) => attempts.includes(attempt))),
}))

describe('a batch’s activity', () => {
  const [LEAD, LOT_JOB, OTHER] = [testId('3', 1), testId('3', 2), testId('3', 3)]
  const [LEAD_ATTEMPT, LOT_ATTEMPT] = [testId('a', 1), testId('a', 2)]
  const LOT = testId('4', 1)
  const AT = '2026-11-06T09:00:00.000Z'

  /** An observation a session recorded, as its outbox row is stored. */
  const row = (jobId: string, attemptId: string, seq: string): ActionRow => ({
    job_id: jobId,
    stream: OUTBOX_STREAM,
    attempt_id: attemptId,
    attempt_number: '1',
    seq,
    kind: 'observation',
    payload: { evidence_observation_id: testId('5', Number(seq)) },
    created_at: new Date(AT),
    item_id: null,
    actor_id: null,
    idempotency_key: null,
  })
  /** What the rows resolve to: an observation since dropped from Capture. */
  const entry = (attemptId: string, seq: string): Entry => ({
    id: `outbox:${attemptId}:${seq}`,
    at: AT,
    summary: 'Recorded an observation',
    links: [],
    who: 'agent',
    attempt: 1,
    details: { kind: 'observation', current: null },
  })

  async function read(limit?: number) {
    const { pool, queries } = fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/i, reply: () => [] },
    ])
    const activity = await readBatchActivity(pool, {} as ProcessingConfig, testId('b', 1), limit)
    return { activity, statements: queries.map(({ text }) => text) }
  }

  beforeEach(() => {
    const job = (id: string, stage: string, subject_id: string | null, attempt: string) => ({
      id,
      stage,
      subject_id,
      current_attempt_id: attempt,
      attempt_stands: true,
    })
    Object.assign(batch, {
      jobs: [
        job(LEAD, 'examine', null, LEAD_ATTEMPT),
        job(LOT_JOB, 'research', LOT, LOT_ATTEMPT),
        job(OTHER, 'images', LOT, testId('a', 3)),
      ],
      sessions: new Set([LEAD, LOT_JOB]),
      rows: [row(LOT_JOB, LOT_ATTEMPT, '2'), row(LEAD, LEAD_ATTEMPT, '1')],
      entries: [entry(LOT_ATTEMPT, '2'), entry(LEAD_ATTEMPT, '1')],
      states: [{ attemptId: LOT_ATTEMPT, state: 'running' }],
      asked: [],
      context: undefined,
      statuses: new Map([[LOT_ATTEMPT, { text: 'Waiting for the count', at: AT, seq: '3' }]]),
      acked: [{ session_lineage_id: LOT_JOB, acked_seq: '4' }],
    })
  })

  test('each action names its job, with that job’s latest status as the note', async () => {
    const { activity } = await read()
    assert.deepEqual(
      activity.entries.map(({ job_id, stage, subject_id, agent_note }) => ({
        job_id,
        stage,
        subject_id,
        note: agent_note?.text ?? null,
      })),
      [
        { job_id: LOT_JOB, stage: 'research', subject_id: LOT, note: 'Waiting for the count' },
        { job_id: LEAD, stage: 'examine', subject_id: null, note: null },
      ],
    )
  })

  test('the last status of an attempt stopped or being stopped is no note', async () => {
    const notes = async () => (await read()).activity.entries.map(({ agent_note }) => agent_note)
    batch.states = [{ attemptId: LOT_ATTEMPT, state: 'cancelling' }]
    assert.deepEqual(await notes(), [null, null])
    batch.states = []
    batch.jobs = batch.jobs.map((job) => ({ ...job, attempt_stands: false }))
    assert.deepEqual(await notes(), [null, null])
  })

  test('only jobs with a session are read, each against its own inbox position', async () => {
    await read(7)
    assert.deepEqual(batch.asked[0][0], [LEAD, LOT_JOB])
    assert.strictEqual(batch.asked[0].at(-1), 7)
    assert.deepEqual([...batch.context!.jobs.keys()], [LEAD, LOT_JOB])
    assert.deepEqual([...batch.context!.ackedSeq], [[LOT_JOB, 4n]])
  })

  test('a batch no session has worked in reads no actions', async () => {
    Object.assign(batch, { sessions: new Set(), rows: [], entries: [] })
    assert.deepEqual((await read()).activity, {
      entries: [],
      stream_cursor: captureSnapshot().cursor,
    })
    assert.isEmpty(batch.asked)
  })

  test('the whole answer comes from one unchanging, read-only view', async () => {
    const { statements } = await read()
    assert.match(statements[1], /REPEATABLE READ READ ONLY/)
  })

  test('actions that no longer match their rows are refused, never shown against another job', async () => {
    batch.entries = batch.entries.slice(1)
    const refused = await read().catch((error: Error & { code: string }) => error)
    assert.propertyVal(refused, 'code', 'batch_activity_rows_mismatch')
  })
})
