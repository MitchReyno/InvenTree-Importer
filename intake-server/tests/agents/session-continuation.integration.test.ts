import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  CRASHED_TURN_LIMIT,
  READ_LEVEL_HEADER,
  type SessionContinuationDto,
} from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { levelZeroIssues } from '#test/support/read-level-zero.ts'
import { legacySessionQuestion, lotSession, nextSessionAttempt } from '#test/support/sessions.ts'
import { type Fixture } from '#test/support/lot-pipeline.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { type SessionDriver } from '#/agents/session/session-runner.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { supersedeJobAttempts } from '#/processing/supersede.ts'
import { transaction } from '#/db/database.ts'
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
import { executedTuples } from '@invimport/test-kit'
import { describe } from 'node:test'

describe('session-continuation', () => {
  /** One-lot sessions' continuations against their gates; see `../../../support/continuation.ts`. */
  type SingleCase = {
    outcome: Outcome
    /**
     * For an `interrupted` outcome, the turns that crashed in a row (default 1): each after the first
     * is woken by the sweep for the chat message the earlier ones left unread.
     */
    crashes?: number
    job: 'current' | 'moved_on' | 'unclaimed'
    cancel: boolean
    paused: boolean
    archived: boolean
  }

  function singleCase(random: ReturnType<typeof generator>): SingleCase {
    // Interrupted twice as often, so the crash run it carries is drawn often enough.
    const outcome = random.pick([...OUTCOMES, 'interrupted'] as const)
    const job = random.pick(['current', 'current', 'current', 'moved_on', 'unclaimed'] as const)
    const cancel = job === 'current' && CANCELLABLE.has(outcome) && random.chance(0.4)
    const paused = random.chance(0.5)
    const archived = random.chance(0.4)
    // A single crash is the regressions' and the other facts' case; the generator draws runs.
    const crashes =
      outcome === 'interrupted' ? random.pick([2, CRASHED_TURN_LIMIT, CRASHED_TURN_LIMIT]) : 1
    return { outcome, crashes, job, cancel, paused, archived }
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
          await legacySessionQuestion(fixture, session, {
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

  /** Builds one case through the runner and the routes. */
  async function arrange(fixture: Fixture, runner: Runner, facts: SingleCase) {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    const settled = await runner.claim(
      session.attempt,
      endingIn(fixture, facts.outcome, batchId, session, capture.packetA.id),
    )
    assert.equal(settled, facts.outcome, `the turn settles ${facts.outcome}`)
    for (let crash = 1; crash < (facts.crashes ?? 1); crash += 1) {
      // The crashed turns never read it, so each sweep wakes the session for it again.
      if (crash === 1) {
        assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      }
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.ok(enqueued.includes(session.attempt), `crash ${crash + 1}: the sweep wakes it`)
      const crashed = await runner.claim(
        session.attempt,
        endingIn(fixture, 'interrupted', batchId, session, capture.packetA.id),
      )
      assert.equal(crashed, 'interrupted', `crash ${crash + 1} settles interrupted`)
    }
    if (facts.job === 'moved_on') {
      if (REPLACEABLE.has(facts.outcome)) {
        assert.equal(await replace(fixture, batchId, session.job, session.attempt), 'accepted')
      } else {
        // A retry or restart takes over from a session Start fresh doesn't replace; the helper
        // seals the next attempt as `nextSessionAttempt`'s callers' retries do.
        await nextSessionAttempt(fixture, capture, session, capture.packetA, 2, {
          id: 'synthetic-session/1',
        })
      }
    }
    if (facts.job === 'unclaimed') {
      // A `/7` lot Start fresh or Match requeues waits unclaimed (`queueLotWork`); this fixture's
      // session has no lot pipeline, so the requeue is written as `lot-groups.functional.test.ts` writes it.
      await transaction(fixture.writer.pool, async (client) => {
        await supersedeJobAttempts(client, session.job)
        await client.query(
          `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
           revision=revision+1 WHERE id=$1`,
          [session.job],
        )
      })
    }
    if (facts.cancel) {
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${session.job}/cancellation`,
        { expected_revision: await jobRevision(fixture, session.job), attempt_id: session.attempt },
      )
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
    }
    if (facts.paused) {
      await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
    }
    if (facts.archived) {
      await setArchived(fixture, batchId, true)
    }
    return { batchId, job: session.job, attempt: session.attempt }
  }

  /** Leaves a case's batch where no later case's sweep touches it. */
  async function retire(fixture: Fixture, batchId: string) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }

  async function checkSingleCase(
    fixture: Fixture,
    runner: Runner,
    facts: SingleCase,
    label: string,
  ) {
    const copies: { batchId: string }[] = []
    try {
      // The replacement route on a copy of its own, so its answer doesn't change what is probed.
      const copy = await arrange(fixture, runner, facts)
      copies.push(copy)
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
        const next = await arrange(fixture, runner, facts)
        copies.push(next)
        assert.deepEqual(
          await readContinuation(fixture, next.batchId, next.job, next.attempt, label),
          continuation,
          `${label}: every copy reads alike`,
        )
        return probe(fixture, runner, next.batchId, next.attempt, sender && next.job)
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
          // A one-lot case holds nothing in Match and edits no evidence.
          causes: [],
        },
        label,
      )
      return continuation
    } finally {
      for (const { batchId } of copies) {
        await retire(fixture, batchId)
      }
    }
  }

  test(
    `the continuation of a one-lot session matches its gates (seed ${SEED}, ${CASES} cases)`,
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
            const continuation = await checkSingleCase(fixture, runner, facts, label)
            seen.set(key(continuation), (seen.get(key(continuation)) ?? 0) + 1)
          } catch (error) {
            process.stderr.write(`continuation case failed: ${label}\n`)
            throw error
          }
        }
        process.stdout.write(`continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
      } finally {
        executedTuples('intake/continuation', 'one-lot').add(SEED, reached).report()
        await runner.dispose()
        await fixture.dispose()
      }
    },
  )

  /**
   * Hand-written regressions for each one-lot case review rounds 1 to 3 found, so a change to the
   * generator can't lose one.
   */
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
      // Found by seed 4900. The replacement route refuses the archive first, then the session the
      // sweep hasn't settled yet.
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
      'a session whose lot went back to the queue is history',
      { outcome: 'interrupted', job: 'unclaimed', cancel: false, paused: false, archived: false },
      { action: 'history', needs: [] },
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
      'a session whose turns crashed to the limit needs Start fresh',
      {
        outcome: 'interrupted',
        crashes: CRASHED_TURN_LIMIT,
        job: 'current',
        cancel: false,
        paused: false,
        archived: false,
      },
      { action: 'fresh', needs: [], stopped: 'crashed' },
    ],
    [
      'a crash-limited session in a paused, archived batch needs only unarchive before Start fresh',
      {
        outcome: 'interrupted',
        crashes: CRASHED_TURN_LIMIT,
        job: 'current',
        cancel: false,
        paused: true,
        archived: true,
      },
      { action: 'fresh', needs: ['unarchive'], stopped: 'crashed' },
    ],
    [
      'a session below the crash limit with its message unread is queued',
      {
        outcome: 'interrupted',
        crashes: CRASHED_TURN_LIMIT - 1,
        job: 'current',
        cancel: false,
        paused: false,
        archived: false,
      },
      { action: 'queued', needs: [] },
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
        assert.deepEqual(await checkSingleCase(fixture, runner, facts, name), expected)
      } finally {
        await runner.dispose()
        await fixture.dispose()
      }
    })
  }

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
          assert.equal(
            item?.kind === 'processing' && item.state,
            'interrupted',
            JSON.stringify(item),
          )
          assert.equal(item?.kind === 'processing' && item.resume_unavailable === true, unresumable)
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
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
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
      assert.equal(sent, 'accepted')
      assert.equal(woke, false)
      // The send arrived during the turn, so the turn settles queued to read it.
      assert.equal(settled, 'queued')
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
        assert.equal(old.status, 200, name)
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
