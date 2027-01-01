import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { READ_LEVEL_HEADER, type SessionContinuationDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { levelZeroIssues } from '#test/support/read-level-zero.ts'
import { leadSession, storedSessionQuestion } from '#test/support/sessions.ts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { SessionResumeUnavailable } from './turn/turn-error.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import {
  SEED,
  CASES,
  generator,
  type Outcome,
  OUTCOMES,
  CANCELLABLE,
  REPLACEABLE,
  recordingScheduler,
  setArchived,
  jobRevision,
  send,
  scriptedRunner,
  type Runner,
  probe,
  clearBatchSteps,
  replace,
  readContinuation,
  assertAgrees,
  key,
} from '#test/support/continuation.ts'
import { executedTuples, testCleanup } from '@invimport/test-kit'

useSystemClock()

describe('session-continuation', () => {
  /**
   * A lead session's continuations against its gates; see `../../../support/continuation.ts`. The
   * lead waits for no Match outcome and shares its session with no other job.
   */
  type SingleCase = {
    outcome: Outcome
    job: 'current' | 'moved_on'
    cancel: boolean
    paused: boolean
    archived: boolean
  }

  function singleCase(random: ReturnType<typeof generator>): SingleCase {
    const outcome = random.pick(OUTCOMES)
    // Start fresh is what moves a lead's job on, and it replaces only some outcomes.
    const movesOn = REPLACEABLE.has(outcome) && random.chance(0.35)
    const job = movesOn ? 'moved_on' : 'current'
    return {
      outcome,
      job,
      cancel: job === 'current' && CANCELLABLE.has(outcome) && random.chance(0.4),
      paused: random.chance(0.5),
      archived: random.chance(0.4),
    }
  }

  /** The driver a turn ends in each outcome with, as a provider or the tools would end it. */
  function endingIn(
    fixture: Fixture,
    outcome: Outcome,
    batchId: string,
    session: { job: string; attempt: string; input: string; command: string },
    lotId: string,
  ): SessionDriver {
    switch (outcome) {
      case 'finished':
        return async () => undefined
      case 'waiting_input':
        // An open question when the turn settles leaves it waiting for the operator.
        return async () => {
          await storedSessionQuestion(fixture, session, {
            kind: 'quantity',
            subject_id: lotId,
            prompt: 'How many are in the packet?',
            reason: 'The label only says approximately 20.',
            fields: ['quantity'],
            assumption: 'Using 20 until counted.',
          })
        }
      case 'interrupted':
        return async () => {
          throw new NativeSessionError('agent_process_failed')
        }
      case 'failed':
        return async () => {
          throw new NativeSessionError('agent_input_invalid')
        }
      case 'resume_unavailable':
        return async () => {
          throw new SessionResumeUnavailable()
        }
      case 'waiting_for_login':
        return async () => {
          throw new NativeSessionError('agent_login_required')
        }
      case 'queued':
        // An item that arrives during the turn is still pending when it settles, so it requeues.
        return async () => {
          await submitSessionInbox(fixture.db.pool, {
            binding: fixture.config,
            batchId,
            lineageId: session.job,
            actorId: fixture.config.actorId,
            idempotencyKey: `chat:${randomUUID()}`,
            kind: 'chat',
            payload: { text: 'One more thing' },
          })
        }
    }
  }

  /** One copy of a case: the session's attempt, and the runner and server that settled it. */
  interface Copy {
    fixture: Fixture
    runner: Runner
    batchId: string
    job: string
    attempt: string
  }

  /** Builds one case through the runner and the routes. */
  async function arrange(fixture: Fixture, runner: Runner, facts: SingleCase): Promise<Copy> {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const session = await leadSession(fixture, capture, { state: 'queued' })
    const settled = await runner.claim(
      session.attempt,
      endingIn(fixture, facts.outcome, batchId, session, capture.packetA.id),
    )
    assert.strictEqual(settled, facts.outcome, `the turn settles ${facts.outcome}`)
    if (facts.job === 'moved_on') {
      assert.strictEqual(await replace(fixture, batchId, session.job, session.attempt), 'accepted')
    }
    if (facts.cancel) {
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${session.job}/cancellation`,
        { expected_revision: await jobRevision(fixture, session.job), attempt_id: session.attempt },
      )
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
    }
    if (facts.paused) {
      await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
    }
    if (facts.archived) {
      await setArchived(fixture, batchId, true)
    }
    return { fixture, runner, batchId, job: session.job, attempt: session.attempt }
  }

  /** Leaves a case's batch where no later case's sweep touches it. */
  async function retire(fixture: Fixture, batchId: string) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }

  /** Checks a case's continuation, each probe on a copy of its own that `build` makes. */
  async function checkCase(build: () => Promise<Copy>, label: string) {
    const copies: Copy[] = []
    try {
      // The replacement route on a copy of its own, so its answer doesn't change what is probed.
      const copy = await build()
      copies.push(copy)
      const { fixture } = copy
      const continuation = await readContinuation(
        fixture,
        copy.batchId,
        copy.job,
        copy.attempt,
        label,
      )
      const replacedBefore = await replace(fixture, copy.batchId, copy.job, copy.attempt)
      let replacedAfter = replacedBefore
      if (replacedBefore !== 'accepted') {
        await clearBatchSteps(fixture, copy.batchId)
        replacedAfter = await replace(fixture, copy.batchId, copy.job, copy.attempt)
      }
      // Each probe on its own copy, read first so every copy is known to read alike.
      const probed = async (sender: 'viewer' | null) => {
        const next = await build()
        copies.push(next)
        assert.deepEqual(
          await readContinuation(next.fixture, next.batchId, next.job, next.attempt, label),
          continuation,
          `${label}: every copy reads alike`,
        )
        const from = sender && next.job
        return probe(next.fixture, next.runner, next.batchId, next.attempt, from)
      }
      const alone = await probed(null)
      const own = await probed('viewer')
      assertAgrees(
        continuation,
        {
          viewer: copy.job,
          alone,
          from: { [copy.job]: own },
          replacement: { before: replacedBefore, after: replacedAfter },
          // No case here holds a lot in Match or edits evidence.
          causes: [],
        },
        label,
      )
      return continuation
    } finally {
      for (const { fixture, batchId } of copies) {
        await retire(fixture, batchId)
      }
    }
  }

  test(
    `the continuation of a lead session matches its gates (seed ${SEED}, ${CASES} cases)`,
    { timeout: process.env.TEST_PROFILE === 'deep' ? 3_000_000 : 300_000 },
    async () => {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      const runner = await scriptedRunner({
        pool: fixture.runner.pool,
        config: fixture.config,
        toolUrl: 'http://127.0.0.1:1/unused',
      })
      const random = generator(SEED)
      const seen = new Map<string, number>()
      let reached = 0
      try {
        for (let index = 0; index < CASES; index += 1) {
          reached = index + 1
          const facts = singleCase(random)
          const label = `seed ${SEED} case ${index} ${JSON.stringify(facts)}`
          try {
            const continuation = await checkCase(() => arrange(fixture, runner, facts), label)
            seen.set(key(continuation), (seen.get(key(continuation)) ?? 0) + 1)
          } catch (error) {
            process.stderr.write(`continuation case failed: ${label}\n`)
            throw error
          }
        }
        process.stdout.write(`continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
      } finally {
        executedTuples('intake/continuation', 'lead').add(SEED, reached).report()
        await runner.dispose()
        await fixture.dispose()
      }
    },
  )

  /** Cases kept whatever the generator draws. */
  const REGRESSIONS: [string, SingleCase, SessionContinuationDto][] = [
    [
      'an interruption a message resumes',
      { outcome: 'interrupted', job: 'current', cancel: false, paused: false, archived: false },
      { action: 'message', needs: [] },
    ],
    [
      'an interruption in a paused batch waits for its agents',
      { outcome: 'interrupted', job: 'current', cancel: false, paused: true, archived: false },
      { action: 'message', needs: ['resume_agents'] },
    ],
    [
      'an archived and paused interruption needs both Resume and unarchive',
      { outcome: 'interrupted', job: 'current', cancel: false, paused: true, archived: true },
      { action: 'message', needs: ['resume_agents', 'unarchive'] },
    ],
    [
      'an archived VM crash settled failed needs unarchive before Start fresh',
      { outcome: 'failed', job: 'current', cancel: false, paused: false, archived: true },
      { action: 'fresh', needs: ['unarchive'], stopped: 'failed' },
    ],
    [
      'a session cancelled before the sweep reads as cancelled',
      { outcome: 'interrupted', job: 'current', cancel: true, paused: false, archived: false },
      { action: 'fresh', needs: [], stopped: 'cancelled' },
    ],
    [
      // The replacement route refuses the archive first, then the session the sweep hasn't
      // settled yet.
      'an idle session cancelled in an archived batch is refused for the archive, then the sweep',
      { outcome: 'waiting_input', job: 'current', cancel: true, paused: false, archived: true },
      {
        action: 'fresh',
        needs: ['unarchive'],
        stopped: 'cancelled',
        fresh_refusal: 'session_not_replaceable',
      },
    ],
    [
      'a session Start fresh replaced is history',
      { outcome: 'interrupted', job: 'moved_on', cancel: false, paused: false, archived: false },
      { action: 'replaced', needs: [] },
    ],
    [
      "a session that can't be resumed needs a fresh one",
      {
        outcome: 'resume_unavailable',
        job: 'current',
        cancel: false,
        paused: false,
        archived: false,
      },
      { action: 'fresh', needs: [], stopped: 'resume_unavailable' },
    ],
    [
      'a queued session in a paused batch waits for its agents',
      { outcome: 'queued', job: 'current', cancel: false, paused: true, archived: false },
      { action: 'queued', needs: ['resume_agents'] },
    ],
    [
      'a signed-out session needs sign-in and a fresh session',
      {
        outcome: 'waiting_for_login',
        job: 'current',
        cancel: false,
        paused: false,
        archived: false,
      },
      { action: 'fresh', needs: ['sign_in'], stopped: 'waiting_for_login' },
    ],
  ]

  for (const [name, facts, expected] of REGRESSIONS) {
    test(`regression: ${name}`, async () => {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      const runner = await scriptedRunner({
        pool: fixture.runner.pool,
        config: fixture.config,
        toolUrl: 'http://127.0.0.1:1/unused',
      })
      try {
        const build = () => arrange(fixture, runner, facts)
        assert.deepEqual(await checkCase(build, name), expected)
      } finally {
        await runner.dispose()
        await fixture.dispose()
      }
    })
  }

  test('regression: a session whose lot went back to the queue is history', async (t) => {
    const build = async (): Promise<Copy> => {
      const batch = await formedBatch(t)
      const { fixture, batchId } = batch
      const lot = await batch.lot('led 0603 red')
      const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
      const runner = await scriptedRunner(batch.deps)
      testCleanup(t).after(() => runner.dispose())
      const settled = await runner.claim(research.attempt_id, async () => {
        throw new NativeSessionError('agent_process_failed')
      })
      assert.strictEqual(settled, 'interrupted')
      // Start fresh leaves the lot unclaimed until a worker claims it into a group.
      await fixture.beforeClaim(async () => {
        const replaced = await replace(fixture, batchId, research.job_id, research.attempt_id)
        assert.strictEqual(replaced, 'accepted')
      })
      const job = await fixture.db.pool.query<{ state: string }>(
        'SELECT state FROM processing_job WHERE id=$1',
        [research.job_id],
      )
      assert.strictEqual(job.rows[0].state, 'unclaimed')
      return { fixture, runner, batchId, job: research.job_id, attempt: research.attempt_id }
    }

    assert.deepEqual(await checkCase(build, 'requeued lot'), { action: 'history', needs: [] })
  })

  for (const outcome of ['interrupted', 'resume_unavailable'] as const) {
    test(`the header reads an interrupted session as ${outcome === 'interrupted' ? 'waiting' : 'failed'} when it ${outcome === 'interrupted' ? 'can' : 'can’t'} resume`, async () => {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      const runner = await scriptedRunner({
        pool: fixture.runner.pool,
        config: fixture.config,
        toolUrl: 'http://127.0.0.1:1/unused',
      })
      try {
        const { batchId, job } = await arrange(fixture, runner, {
          outcome,
          job: 'current',
          cancel: false,
          paused: false,
          archived: false,
        })
        const config = fixture.config as unknown as HeaderReadConfig
        const unresumable = outcome === 'resume_unavailable'
        // Inside the batch and from outside it, the job and its stage's counts agree.
        for (const open of [batchId, undefined]) {
          const read = await headerWork(fixture.db.pool, config, open)
          const item = read.work.find((entry) => entry.kind === 'processing' && entry.id === job)
          assert.strictEqual(
            item?.kind === 'processing' && item.state,
            'interrupted',
            JSON.stringify(item),
          )
          assert.strictEqual(
            item?.kind === 'processing' && item.resume_unavailable === true,
            unresumable,
          )
          const steps = read.batch_steps?.find((entry) => entry.batch_id === batchId)?.steps
          const stage = Object.values(steps ?? {}).find((step) => step.jobs > 0 && step.ready === 0)
          assert.deepEqual(
            [stage?.failed, stage?.waiting],
            unresumable ? [1, 0] : [0, 1],
            String(open),
          )
        }
      } finally {
        await runner.dispose()
        await fixture.dispose()
      }
    })
  }

  test('a running turn reads as running, and a send waits for it', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await leadSession(fixture, capture, { state: 'queued' })
      let during: SessionContinuationDto | undefined
      let sent = ''
      let woke = true
      const settled = await runner.claim(session.attempt, async () => {
        during = await readContinuation(fixture, batchId, session.job, session.attempt, 'running')
        sent = await send(fixture, batchId, session.job, session.attempt)
        const { enqueued, scheduler } = recordingScheduler()
        await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
        woke = enqueued.includes(session.attempt)
      })
      assert.deepEqual(during, { action: 'running', needs: [] })
      assert.strictEqual(sent, 'accepted')
      assert.strictEqual(woke, false)
      // The send arrived during the turn, so the turn settles queued to read it.
      assert.strictEqual(settled, 'queued')
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a build from before read levels gets every read without continuations, as it validates them', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const { batchId, job, attempt } = await arrange(fixture, runner, {
        outcome: 'interrupted',
        job: 'current',
        cancel: false,
        paused: false,
        archived: false,
      })
      const levelZero = { ...clientLevel, [READ_LEVEL_HEADER]: undefined }
      const reads = [
        ['AgentSessionList', `/agent-sessions?batch_id=${batchId}`],
        ['ProcessingSnapshot', `/batches/${batchId}/processing`],
        ['SessionHistory', `/batches/${batchId}/processing/${job}/history?attempt_id=${attempt}`],
      ] as const
      for (const [name, path] of reads) {
        const current = (await fixture.http(path)).value
        const old = await fixture.http(path, undefined, undefined, levelZero)
        assert.strictEqual(old.status, 200, name)
        assert.ok(JSON.stringify(current).includes('"continuation"'), `${name} names it for today`)
        assert.ok(!JSON.stringify(old.value).includes('"continuation"'), `${name} leaves it out`)
        assert.deepEqual(levelZeroIssues(name, old.value), [], `${name}: an old build takes it`)
        // Without the field, the old build would refuse today's response.
        assert.notDeepEqual(levelZeroIssues(name, current), [], `${name}: today's needs the level`)
        // Otherwise the response is the same.
        assert.deepEqual(
          old.value,
          JSON.parse(
            JSON.stringify(current, (field, value) =>
              field === 'continuation' ? undefined : value,
            ),
          ),
          `${name}: nothing else differs`,
        )
      }
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })
})
