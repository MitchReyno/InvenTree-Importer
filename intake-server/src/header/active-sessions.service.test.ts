import { testId } from '@invimport/contracts/testing'
import { assert, describe, test, type TestContext } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { BATCH, LOTS, OWNER } from '#test/support/fake-lot-group.ts'
import { lotInput } from '#test/support/fake-lot-work.ts'
import { fakeTables, type Row } from '#test/support/fake-tables.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { activeHeaderSessions } from './active-sessions.service.ts'

const config = {
  actorId: OWNER.actor_id,
  targetId: OWNER.target_id,
  targetContextId: OWNER.target_context_id,
} as ProcessingConfig
const INPUT = lotInput(LOTS[0]!.lot)
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()

useSystemClock()

interface Session {
  /** The attempt's state; `running` unless given. */
  state?: string
  sessionState?: string
  holdsSlot?: boolean
  batch?: string
  /** Its job has gone on to a later attempt. */
  replaced?: boolean
  owner?: Partial<typeof OWNER>
  /** Its input's bytes no longer match their digest. */
  corrupt?: boolean
  /** Its latest status line, when it isn't text. */
  status?: unknown
}

/** The sessions the header lists, the first of `given` queued first. */
async function listed(given: Session[], batchId?: string) {
  const rows = given.map((session, index) => ({ n: index + 1, session }))
  const ids = (n: number) => ({
    attempt: testId('a', n),
    job: testId('2', n),
    command: testId('4', n),
    input: testId('3', n),
  })
  const table = (row: (n: number, session: Session) => Row) =>
    rows.map(({ n, session }) => row(n, session))
  const { pool } = fakeTables({
    agent_session: table((n, session) => ({
      attempt_id: ids(n).attempt,
      queued_at: at(n),
      started_at: at(n),
      finished_at: null,
      native_session_id: null,
      actual_model: 'claude-opus-5',
      sent_effort: null,
      progress: 'responding',
      session_state: session.sessionState ?? 'running',
      session_lineage_id: ids(n).job,
      capability_sha256: null,
      turn_count: '1',
      startup_timeouts: 0,
      crashed_turns: 0,
      queued_since: at(n),
    })),
    processing_attempt: table((n, session) => ({
      id: ids(n).attempt,
      batch_id: session.batch ?? BATCH,
      job_id: ids(n).job,
      number: '1',
      input_id: ids(n).input,
      profile_id: 'shared-vm-agent/4',
      command_id: ids(n).command,
      channel_digest: Buffer.alloc(32),
      state: session.state ?? 'running',
      last_sequence: '0',
    })),
    processing_input: table((n, session) => ({
      id: ids(n).input,
      manifest_bytes: session.corrupt ? Buffer.from('{}') : INPUT.bytes,
      manifest_digest: INPUT.digest,
    })),
    processing_job: table((n, session) => ({
      id: ids(n).job,
      stage: 'research',
      current_attempt_id: session.replaced ? testId('a', 900) : ids(n).attempt,
    })),
    command: table((n, session) => ({ id: ids(n).command, ...OWNER, ...session.owner })),
    agent_slot: rows
      .filter(({ session }) => session.holdsSlot)
      .map(({ n }) => ({ attempt_id: ids(n).attempt })),
    agent_session_outbox: [
      { text: 'Reading the label.', seq: '1' },
      { text: 'Checking the datasheet.', seq: '2' },
    ].map(({ text, seq }) => ({
      session_id: ids(1).attempt,
      seq,
      kind: 'status',
      payload: { text: rows[0]?.session.status ?? text },
      created_at: at(Number(seq)),
    })),
  })
  const { sessions, truncated } = await activeHeaderSessions(await pool.connect(), config, batchId)
  return { sessions, truncated, order: sessions.map((row) => Number(row.attempt_id.slice(-12))) }
}

describe('active-sessions.service', () => {
  test('a session whose input can’t be read is left out, and the list says it is partial', async (t: TestContext) => {
    captureLogs(t)
    const { order, truncated } = await listed([{ corrupt: true }, {}])

    assert.deepEqual(order, [2])
    assert.isTrue(truncated)
  })

  test('so is a session whose latest status is no longer text', async (t: TestContext) => {
    captureLogs(t)
    const { order, truncated } = await listed([{ status: {} }, {}])

    assert.deepEqual(order, [2])
    assert.isTrue(truncated)
  })

  test('a session says what it runs, how far it is and its latest status', async () => {
    const { sessions, truncated } = await listed([{ holdsSlot: true }, { state: 'queued' }])

    assert.isFalse(truncated)
    assert.deepInclude(sessions[0], {
      attempt_id: testId('a', 1),
      batch_id: BATCH,
      stage: 'research',
      state: 'running',
      selection: { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5' },
      actual_model: 'claude-opus-5',
      progress: 'responding',
      occupies_lane: true,
      latest_status: { text: 'Checking the datasheet.', at: at(2), seq: '2' },
      current: true,
    })
    assert.deepInclude(sessions[1], { occupies_lane: false, latest_status: null })
  })

  test('only work under way is listed: queued, running, waiting or holding a slot', async () => {
    const { order, sessions } = await listed([
      { state: 'ready' },
      { state: 'cancelled', holdsSlot: true, replaced: true },
      { state: 'waiting_for_user', sessionState: 'waiting_input' },
      { state: 'queued' },
      { state: 'failed' },
    ])

    assert.deepEqual(order, [2, 4, 3])
    assert.isFalse(sessions[0]!.current, 'its job has a later attempt')
  })

  test('slot holders come first, then the open batch’s, then the newest', async () => {
    const open = testId('b', 2)
    const given = [{ batch: open }, {}, { batch: open }, { holdsSlot: true }]

    assert.deepEqual((await listed(given, open)).order, [4, 3, 1, 2])
    assert.deepEqual((await listed(given)).order, [4, 3, 2, 1])
  })

  test('another operator’s, target’s or context’s sessions are not listed', async () => {
    const other = testId('9', 9)

    const { order } = await listed([
      { owner: { actor_id: other } },
      { owner: { target_id: other } },
      { owner: { target_context_id: other } },
      {},
    ])

    assert.deepEqual(order, [4])
  })

  test('fifty are listed, saying when there are more', async () => {
    const many = (count: number) => listed(Array.from({ length: count }, () => ({})))

    const [fifty, more] = [await many(50), await many(51)]

    assert.deepEqual([fifty.sessions.length, fifty.truncated], [50, false])
    assert.deepEqual([more.sessions.length, more.truncated], [50, true])
  })
})
