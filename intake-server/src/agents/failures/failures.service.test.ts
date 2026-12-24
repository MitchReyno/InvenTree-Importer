import type { SessionFailureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { FAKE_BATCH, FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import {
  failureCause,
  latestSessionFailures,
  readSessionFailure,
  retainSessionFailure,
} from './failures.service.ts'

useSystemClock()

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const ATTEMPT = testId('a', 1)
const FAILURE = testId('6', 1)
const [JOB, GROUPED, OTHER] = [testId('2', 1), testId('2', 2), testId('2', 3)]
const STORED_ADVICE = 'Check the model name in Settings.'

/** A failed turn, as the runner records one. */
const diagnostic = (change: Partial<SessionFailureDto> = {}): SessionFailureDto => ({
  id: FAILURE,
  category: 'provider_network',
  summary: 'Claude refused the turn.',
  recovery: STORED_ADVICE,
  details_available: true,
  attempt_id: ATTEMPT,
  lineage_id: JOB,
  turn: '2',
  timestamp: '2026-01-01T00:00:00.000Z',
  correlation_id: testId('6', 9),
  code: 'agent_turn_failed',
  stage: 'turn',
  provider: 'claude',
  model: 'claude-opus-5',
  cli_version: '2.1.319',
  provider_session_id: null,
  causes: [],
  truncated: false,
  ...change,
})

/** The operator's session, whose lot group also serves `GROUPED`, and the failures it has. */
function world(failures: SessionFailureDto[] = [], status?: string) {
  const state = {
    refuse: null as Error | null,
    /** What the session is doing now, and the attempt its job names: it has been replaced. */
    session: 'failed',
    attempt: 'superseded',
    current: testId('a', 2),
  }
  const stored: unknown[][] = []
  const fake = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION|SAVEPOINT|RELEASE)/, reply: () => [] },
    // `insertSessionFailure`
    {
      match: 'INSERT INTO agent_session_failure',
      reply: (values) => {
        if (state.refuse) {
          throw state.refuse
        }
        stored.push([...values])
        return []
      },
    },
    // `selectScopedFailure`
    {
      match: 'SELECT failure.diagnostic, attempt.job_id',
      reply: ([id, attempt, ...owner]) => {
        const { actorId, targetContextId, targetId } = FAKE_BINDING
        const own = [actorId, targetId, targetContextId].every((value, i) => value === owner[i])
        return failures
          .filter((row) => own && row.id === id && row.attempt_id === attempt)
          .map((row) => ({ diagnostic: row, job_id: JOB }))
      },
    },
    // `selectLatestFailures`
    {
      match: 'SELECT failure.attempt_id, failure.diagnostic',
      reply: ([ids]) =>
        failures
          .filter((row) => (ids as string[]).includes(row.attempt_id))
          .map((row) => ({ attempt_id: row.attempt_id, diagnostic: row })),
    },
    // `selectContinuationFacts`
    {
      match: 'SELECT v.attempt_id, v.job_id, a.batch_id',
      reply: ([attempts, jobs]) =>
        (attempts as string[]).map((attempt_id, index) => ({
          attempt_id,
          job_id: (jobs as string[])[index],
          batch_id: FAKE_BATCH,
          session_state: state.session,
          turn_count: '2',
          attempt_state: state.attempt,
          current_attempt_id: state.current,
          paused: false,
          archived: false,
        })),
    },
    // `selectLotGroupMembers`: the jobs run on, in this attempt or the one that replaced it
    {
      match: /^select .* from "processing_attempt_lot" inner join "processing_job"/s,
      reply: () => {
        const current = state.current === ATTEMPT
        return [JOB, GROUPED].map((job, index) => [
          ATTEMPT,
          job,
          testId('1', index + 1),
          'running',
          current ? 'active' : 'released',
          false,
          current,
        ])
      },
    },
    // `selectLatestStatuses`
    {
      match: /^select distinct on \("agent_session_outbox"\."session_id"\)/,
      reply: () => (status ? [[ATTEMPT, { text: status }, '2026-01-01 00:00:00+00', '3']] : []),
    },
  ])
  const pool = fake.pool as unknown as Pool
  const client = pool as unknown as PoolClient
  const read = (job?: string, id = FAILURE, config = CONFIG) =>
    readSessionFailure(pool, config, ATTEMPT, id, job)
  const latest = async () =>
    (await latestSessionFailures(client, CONFIG, [{ attemptId: ATTEMPT, jobId: JOB }])).get(ATTEMPT)
  const statements = () => fake.queries.map(({ text }) => text)
  return { client, latest, queries: fake.queries, read, state, statements, stored }
}

const notFound = { code: 'session_failure_not_found', statusCode: 404 }

describe('failures.service', () => {
  describe('keeping a failure', () => {
    test('stores it with its turn', async () => {
      const { client, stored } = world()

      assert.isTrue(await retainSessionFailure(client, diagnostic()))

      const [id, attempt, turn, bytes] = stored[0]!
      assert.deepEqual([id, attempt, turn], [FAILURE, ATTEMPT, '2'])
      assert.deepEqual(JSON.parse(String(bytes)), diagnostic())
    })

    test('one that cannot be kept leaves the settlement it is part of standing', async () => {
      const lost = world()
      lost.state.refuse = new Error('statement timeout')
      assert.isFalse(await retainSessionFailure(lost.client, diagnostic()))

      const invalid = world()
      const unlisted = diagnostic({ category: 'other' as never })
      assert.isFalse(await retainSessionFailure(invalid.client, unlisted))
      assert.lengthOf(invalid.stored, 0)

      for (const { statements } of [lost, invalid]) {
        assert.deepEqual(statements().slice(-2), [
          'ROLLBACK TO SAVEPOINT session_failure',
          'RELEASE SAVEPOINT session_failure',
        ])
      }
    })
  })

  describe('a failure’s cause', () => {
    const providerError = { kind: 'rate_limit', result: null, http_status: 429 } as const
    const cause = (code: string) => ({ code, summary: 'Because.' })

    test('is the innermost code that says more than that the turn failed', () => {
      assert.deepEqual(
        failureCause(
          diagnostic({
            causes: [
              cause('agent_policy_refused'),
              cause('agent_tool_refused'),
              cause('agent_unknown'),
            ],
          }),
        ),
        { code: 'agent_tool_refused', provider: 'claude' },
      )
      assert.deepEqual(failureCause(diagnostic({ code: 'resume_unavailable' })), {
        code: 'resume_unavailable',
        provider: 'claude',
      })
    })

    test('is the provider’s own error where no code says more', () => {
      assert.deepEqual(failureCause(diagnostic({ provider_error: providerError })), {
        code: 'agent_turn_failed',
        provider: 'claude',
        provider_error: providerError,
      })
    })

    test('is absent where neither does, or the code is no longer listed', () => {
      assert.isUndefined(failureCause(diagnostic()))
      assert.isUndefined(failureCause(diagnostic({ causes: [cause('retired_code')] })))
    })
  })

  describe('the latest failures', () => {
    test('are summarised with their cause and the session’s last status', async () => {
      const failed = diagnostic({ code: 'agent_tool_refused' })

      assert.deepEqual(await world([failed], 'Reading the label.').latest(), {
        id: FAILURE,
        category: 'provider_network',
        summary: 'Claude refused the turn.',
        recovery: STORED_ADVICE,
        details_available: true,
        failed_at: '2026-01-01T00:00:00.000Z',
        cause: { code: 'agent_tool_refused', provider: 'claude' },
        last_status: { text: 'Reading the label.', at: '2026-01-01T00:00:00.000Z' },
      })
      const plain = await world([diagnostic()]).latest()
      assert.notProperty(plain, 'cause')
      assert.notProperty(plain, 'last_status')
    })

    test('a session that has not failed has none, and no sessions ask nothing', async () => {
      const { client, latest, queries } = world()
      assert.isUndefined(await latest())

      const from = queries.length
      assert.strictEqual((await latestSessionFailures(client, CONFIG, [])).size, 0)
      assert.lengthOf(queries, from)
    })

    test('an interruption’s advice follows the session as it is now', async () => {
      const { latest, state } = world([diagnostic({ category: 'interrupted' })])
      Object.assign(state, { session: 'running', attempt: 'running', current: ATTEMPT })
      assert.match((await latest())!.recovery, /^Wait until the process is confirmed stopped/)

      Object.assign(state, { session: 'failed', attempt: 'superseded', current: testId('a', 2) })
      const { recovery } = (await latest())!
      assert.notMatch(recovery, /^Wait until/)
      assert.notStrictEqual(recovery, STORED_ADVICE)
    })
  })

  describe('reading one failure', () => {
    test('gives it whole, as its own job or another lot of the group sees it', async () => {
      const { read } = world([diagnostic()])

      assert.deepEqual(await read(), diagnostic())
      assert.deepEqual(await read(JOB), diagnostic())
      assert.deepEqual(await read(GROUPED), diagnostic())
    })

    test('is not found from a lot outside the group, or another operator', async () => {
      const { read } = world([diagnostic()])

      await expect(read(OTHER)).rejects.toMatchObject(notFound)
      await expect(read(JOB, testId('6', 2))).rejects.toMatchObject(notFound)
      for (const key of ['actorId', 'targetId', 'targetContextId']) {
        const other = { ...CONFIG, [key]: testId('9', 9) }
        await expect(read(JOB, FAILURE, other)).rejects.toMatchObject(notFound)
      }
    })

    test('reads one snapshot, and writes nothing', async () => {
      const { read, statements } = world([diagnostic()])
      await read()

      assert.include(statements()[1], 'REPEATABLE READ READ ONLY')
      assert.strictEqual(statements().at(-1), 'COMMIT')
    })
  })
})
