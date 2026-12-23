import { useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'
import { groupPendingInbox } from '#/agents/session/lot-delivery.service.ts'
import { queueSessionResume } from '#/agents/session/session-runner.service.ts'
import { smokeWorld, type SmokeSession } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  configureFakeCli,
  deadline,
  failureCodes,
  inVm,
  progress,
  sessionFile,
  sessionState,
  smokeMode,
} from '../support/vm-smoke.ts'

useSystemClock()

describe('shared-vm-ask-resume', () => {
  /**
   * `smoke.sh` mode `ask-resume` on the `controlled-provider` runner. The test wakes the session
   * itself; the session worker's own wake-up is the host worker test's.
   */
  const skip = smokeMode !== 'ask-resume'
  /** One turn: its guest's start, the CLI's calls and the guest's removal. */
  const TURN_MS = 150_000
  const EVENTS = 'events.jsonl'

  type World = Awaited<ReturnType<typeof smokeWorld>>
  type CliEvent = { event: string; [field: string]: unknown }

  /** One session, given no message during a turn: only `read_inbox` can bring it the answer. */
  async function world(t: Parameters<typeof smokeWorld>[0]) {
    const made = await smokeWorld(t, {
      sessions: 1,
      sessionLimit: 1,
      nextDelivery: async () => undefined,
    })
    const [session] = made.sessions
    const lot = await made.pool.query<{ subject_id: string }>(
      'SELECT subject_id FROM processing_job WHERE id=$1',
      [session.job],
    )
    return { made, session, subjectId: lot.rows[0].subject_id }
  }

  const turn = (made: World, session: SmokeSession, what: string) =>
    before(made.run(session), deadline(TURN_MS), what)

  const events = async (session: SmokeSession) =>
    (await sessionFile(session, EVENTS))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CliEvent)

  /** What the guest's supervisor journaled for the attempt's turn (`journalTurn`, `journal.ts`). */
  async function journaled(session: SmokeSession, turnNumber: number) {
    const path = `sessions/${session.lineage}/${session.attempt}-${turnNumber}`
    const record = await inVm(['cat', `${process.env.INTAKE_TEST_VM_GUEST}/${path}`])
    const [digest, outcome] = record.split('\n')
    assert.match(digest, /^[0-9a-f]{64}$/)
    return outcome
  }

  /** Items the session's group has yet to acknowledge. */
  const pending = (made: World, session: SmokeSession) =>
    transaction(made.pool, async (client) => {
      const group = await lotGroupOf(client, session.attempt)
      assert.ok(group, 'a stage session runs as a lot group')
      return groupPendingInbox(client, group, true)
    })

  /** Answers the session's open question through the route the app uses. */
  async function answer({ fixture }: World, session: SmokeSession) {
    const processing = (await fixture.http(`/batches/${session.batch}/processing`))
      .value as ProcessingSnapshotDto
    const job = processing.jobs.find((each) => each.id === session.job)
    const question = job?.questions.find((each) => each.state === 'open')
    assert.ok(question, 'the turn left an open question')
    const capture = (await fixture.http(`/batches/${session.batch}`)).value as CaptureSnapshotDto
    const answered = await fixture.http(
      `/batches/${session.batch}/questions/${question.id}/answers`,
      {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: question.revision,
        expected_capture_revision: capture.revision,
        attempt_id: question.attempt_id,
        input_sha256: question.input_sha256,
        steps: [
          { step_id: 'same_part', value: { kind: 'choice', option_id: 'same' } },
          { step_id: 'left', value: { kind: 'number', value: '380', basis: 'estimated' } },
          { step_id: 'place', value: { kind: 'choice', option_id: 'drawer_r4' } },
        ],
      },
    )
    assert.equal(answered.status, 200, JSON.stringify(answered.value))
    return { question: question.id, answer: (answered.value as { answer_id: string }).answer_id }
  }

  test(
    'a VM turn asks, and the next resumes its provider session with the answer',
    { skip, timeout: 540_000 },
    async (t) => {
      const { made, session, subjectId } = await world(t)
      await configureFakeCli(session, {
        mode: 'ask-steps',
        toolProfile: true,
        subjectId,
        // An answer about the identity would hold the lot until Examine publishes a new one.
        fields: ['quantity'],
        log: EVENTS,
      })
      progress('ask-resume: the turn that asks')
      assert.equal(await turn(made, session, 'the asking turn'), 'waiting_input')
      const asked = (await events(session)).find((each) => each.event === 'asked')
      assert.equal(asked?.ok, true, JSON.stringify(asked))
      const first = await sessionState(made.pool, session.attempt)
      assert.ok(first.native_session_id, 'the first turn recorded its provider session')
      assert.equal(await journaled(session, 1), 'done')

      const given = await answer(made, session)
      assert.equal(given.question, asked.id)
      assert.ok((await pending(made, session)) > 0, 'the answer waits in the inbox')
      const woken = await transaction(made.fixture.runner.pool, (client) =>
        queueSessionResume(client, session.job),
      )
      assert.equal(woken, session.attempt)

      progress('ask-resume: the turn that reads the answer')
      assert.equal(await turn(made, session, 'the resumed turn'), 'finished')
      const logged = await events(session)
      const read = logged.find((each) => each.event === 'answer')
      const payload = read?.payload as { question_id: string; answer_id: string } | undefined
      assert.equal(payload?.question_id, given.question)
      assert.equal(payload?.answer_id, given.answer)
      const resumed = logged.filter((each) => each.event === 'resume')
      assert.deepEqual(
        resumed.map((each) => each.id),
        [first.native_session_id],
      )
      const second = await sessionState(made.pool, session.attempt)
      assert.equal(second.native_session_id, first.native_session_id)
      assert.equal(await journaled(session, 2), 'done')
      assert.equal(await pending(made, session), 0, 'the answer was acknowledged')
      assert.equal(made.commandsRecorded(session), 2)
      // The version `seed-versions.sh` made the default, which the keeper mounts.
      const store = `${process.env.INTAKE_TEST_VM_GUEST}/claude-versions/token/store.json`
      const seeded = JSON.parse(await inVm(['cat', store])) as { default: string }
      const mounted = await made.pool.query<{
        turn: string
        provider: string
        version: string | null
      }>(
        `SELECT turn_count::text AS turn, provider || ' ' || authentication AS provider,
           version_id AS version
         FROM agent_attempt_credential WHERE attempt_id=$1 ORDER BY turn_count`,
        [session.attempt],
      )
      assert.deepEqual(
        mounted.rows.map((row) => [row.turn, row.provider, row.version]),
        [
          ['1', 'claude subscription', seeded.default],
          ['2', 'claude subscription', seeded.default],
        ],
      )
      assert.deepEqual(await failureCodes(made.pool, session.attempt), [])
      await made.noGuestLeft()
      assertionPassed(t.name)
    },
  )

  test(
    'a provider that exits mid-turn is journaled and reported failed',
    { skip, timeout: 420_000 },
    async (t) => {
      const { made, session } = await world(t)
      await configureFakeCli(session, { mode: 'crash', toolProfile: true, log: EVENTS })
      assert.equal(await turn(made, session, 'the crashing turn'), 'failed')
      // It exited after its first tool call, so the turn had really started.
      const called = (await events(session)).filter((each) => each.event === 'tool')
      assert.deepEqual(
        called.map((each) => [each.name, each.ok]),
        [['status', true]],
      )
      assert.equal(await journaled(session, 1), 'agent_turn_failed')
      assert.equal((await failureCodes(made.pool, session.attempt)).length, 1)
      await made.noGuestLeft()
      assertionPassed(t.name)
    },
  )
})
