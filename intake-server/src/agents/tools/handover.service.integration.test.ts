import { randomUUID } from 'node:crypto'
import { afterAll, assert, describe, expect, test } from 'vitest'
import { executedTuples, fullCorpus, runs, testCleanup } from '@invimport/test-kit'
import { type SessionHistoryDto } from '@invimport/contracts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  generator,
  jobRevision,
  recordingScheduler,
  scriptedRunner,
} from '#test/support/continuation.ts'
import { groupBatch, requeueLot, stageJobs } from '#test/support/lot-jobs.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import type { SessionDriver } from '#/agents/session/session-runner.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { submitSessionInbox } from './inbox.service.ts'
import { captureRevision } from '#test/support/batch-routes.ts'

useSystemClock()

/**
 * Who is given a chat message that names its session. A failure prints the seed and the steps;
 * `HANDOVER_SEED` and `HANDOVER_CASES` search further.
 */
describe('handover.service', () => {
  const SEED = Number(process.env.HANDOVER_SEED ?? 459)
  const CASES = Number(process.env.HANDOVER_CASES ?? runs('intake/chat-handover'))
  const STEPS = 14
  /** A sequence takes up to 45 seconds beside other database files. */
  const TIMEOUT = 180_000

  type SessionTurn = Parameters<SessionDriver>[0]
  type Hooks = Parameters<typeof groupBatch>[0]
  type Entry = SessionHistoryDto['entries'][number]

  /** A three-lot research group with a scripted runner, and the operator's and sweeps' actions. */
  async function chatGroup(t: Hooks) {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const runner = await scriptedRunner(batch.deps)
    testCleanup(t).after(() => runner.dispose())
    const lots = () => stageJobs(fixture, batchId, 'research')

    return {
      fixture,
      batchId,
      lots,
      lot: async (jobId: string) => (await lots()).find((job) => job.job_id === jobId)!,
      send: (
        jobId: string,
        attemptId: string | undefined,
        text: string,
        key: string = randomUUID(),
      ) =>
        submitSessionInbox(fixture.api.pool, {
          binding: fixture.config,
          batchId,
          lineageId: jobId,
          actorId: fixture.config.actorId,
          idempotencyKey: `chat:${key}`,
          kind: 'chat',
          payload: { text },
          ...(attemptId ? { attemptId } : {}),
        }),
      /** Presses Start fresh, then sends the same request again, as a retry of a lost reply does. */
      startFresh: async (jobId: string, attemptId: string | null) => {
        const key = randomUUID()
        const input = {
          expected_capture_revision: await captureRevision(fixture, batchId),
          expected_revision: await jobRevision(fixture, jobId),
          attempt_id: attemptId,
        }
        const press = () =>
          replaceSession(fixture.api.pool, fixture.config, batchId, jobId, key, input)
        const receipt = await press()
        assert.deepEqual(await press(), receipt)
      },
      cancel: async (jobId: string, attemptId: string | undefined) =>
        cancelProcessing(fixture.api.pool, fixture.config, batchId, jobId, randomUUID(), {
          expected_revision: await jobRevision(fixture, jobId),
          ...(attemptId ? { attempt_id: attemptId } : {}),
        }),
      /** How many session changes the batch's readers were told of. */
      sessionEvents: async () => {
        const { rows } = await fixture.db.pool.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ui_event e JOIN capture_batch b ON b.stream_id=e.stream_id
            WHERE b.id=$1 AND e.kind='session_changed'`,
          [batchId],
        )
        return rows[0].count
      },
      release: (jobId: string) => requeueLot(fixture, batchId, jobId),
      claim: () => claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED),
      turn: async (attemptId: string, driver: (turn: SessionTurn) => Promise<void>) => {
        await wakePendingSessions(
          fixture.runner.pool,
          fixture.config,
          recordingScheduler().scheduler,
        )
        return runner.claim(attemptId, async (turn) => driver(turn))
      },
      history: async (jobId: string, attemptId?: string) => {
        const read = await fixture.http(
          `/batches/${batchId}/processing/${jobId}/history${attemptId ? `?attempt_id=${attemptId}` : ''}`,
        )
        assert.strictEqual(read.status, 200, JSON.stringify(read.value))
        return read.value as SessionHistoryDto
      },
    }
  }

  /** Takes every item the turn is given, acknowledging each. */
  async function readAll(turn: SessionTurn) {
    const given: string[] = []
    for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
      given.push(item.text)
      turn.onDelivered(item.seq)
    }
    return given
  }

  function message(read: SessionHistoryDto, text: string) {
    return read.entries.find(
      (entry): entry is Extract<Entry, { read: boolean }> =>
        entry.details.kind === 'chat' && entry.details.text === text,
    )
  }

  /** What a history says of a message, without the entry's own facts. */
  function standing(read: SessionHistoryDto, text: string) {
    const entry = message(read, text)
    if (!entry) {
      return null
    }
    const { read: seen, delivered, undelivered, moved_from, moved_to } = entry
    return {
      read: seen,
      ...(delivered ? { delivered } : {}),
      ...(undelivered ? { undelivered } : {}),
      ...(moved_from ? { moved_from } : {}),
      ...(moved_to !== undefined ? { moved_to } : {}),
    }
  }

  test('a message to a session its lot is released from stays with it, not delivered', async (t) => {
    const group = await chatGroup(t)
    const [a, b] = await group.lots()
    const first = a.attempt_id!
    await group.send(a.job_id, first, 'For the first session')
    await group.send(a.job_id, undefined, 'For whichever session')
    await group.release(a.job_id)
    await group.claim()
    const next = (await group.lot(a.job_id)).attempt_id!
    assert.notStrictEqual(next, first)

    let given: string[] = []
    await group.turn(next, async (turn) => {
      given = await readAll(turn)
    })

    assert.isTrue(given.some((text) => text.includes('For whichever session')))
    assert.isFalse(given.some((text) => text.includes('For the first session')))
    // The next session's acknowledgement passed the message; that isn't the first one reading it.
    const expected = { read: false, undelivered: 'not_delivered' as const }
    for (const read of [
      await group.history(a.job_id, first),
      await group.history(b.job_id, first),
      await group.history(a.job_id),
    ]) {
      assert.deepEqual(standing(read, 'For the first session'), expected)
    }
    assert.isNull(standing(await group.history(a.job_id, next), 'For the first session'))
  })

  test('Start fresh moves one lot’s unread messages to its replacement, and says so in both sessions', async (t) => {
    const group = await chatGroup(t)
    const [a, b] = await group.lots()
    const first = a.attempt_id!
    await group.turn(first, async (turn) => {
      await readAll(turn)
      await group.send(a.job_id, first, 'Given, never confirmed')
      await turn.nextDelivery()
      throw new NativeSessionError('agent_process_failed')
    })
    await group.send(a.job_id, first, 'Unread')
    await group.send(b.job_id, first, 'Through lot B')

    await group.startFresh(a.job_id, first)

    const old = await group.history(a.job_id, first)
    assert.deepEqual(standing(old, 'Unread'), { read: false, moved_to: null })
    assert.deepEqual(standing(old, 'Given, never confirmed'), {
      read: false,
      undelivered: 'unconfirmed',
    })
    assert.deepEqual(standing(old, 'Through lot B'), { read: false })

    await group.claim()
    const next = (await group.lot(a.job_id)).attempt_id!
    let given: string[] = []
    await group.turn(next, async (turn) => {
      given = await readAll(turn)
    })
    let kept: string[] = []
    await group.turn(first, async (turn) => {
      kept = await readAll(turn)
    })

    assert.strictEqual(given.filter((text) => text.includes('"Unread"')).length, 1)
    assert.isFalse(given.some((text) => /Given, never confirmed|Through lot B/.test(text)))
    assert.isTrue(kept.some((text) => text.includes('Through lot B')))
    assert.isFalse(kept.some((text) => text.includes('"Unread"')))
    assert.deepEqual(standing(await group.history(b.job_id, first), 'Unread'), {
      read: false,
      moved_to: next,
    })
    for (const read of [await group.history(a.job_id, next), await group.history(a.job_id)]) {
      assert.deepEqual(standing(read, 'Unread'), { read: true, moved_from: first })
    }
  })

  test('a restarted lot’s messages follow a second Start fresh, and end undelivered if the entry is cancelled', async (t) => {
    const group = await chatGroup(t)
    const [a, b] = await group.lots()
    const first = a.attempt_id!
    for (const lot of [a, b]) {
      await group.send(lot.job_id, first, `Unread through ${lot.lot_id}`)
      await group.startFresh(lot.job_id, first)
    }
    // The claim fails an entry whose inputs no session can take; its job then has no session.
    await group.fixture.db.pool.query(
      "UPDATE processing_job SET state='failed', unclaimed_since=NULL WHERE id=$1",
      [a.job_id],
    )
    const old = async (lot: typeof a) =>
      standing(await group.history(lot.job_id, first), `Unread through ${lot.lot_id}`)
    assert.deepEqual(await old(a), { read: false, undelivered: 'not_delivered' })
    await group.startFresh(a.job_id, null)
    assert.deepEqual(await old(a), { read: false, moved_to: null })
    await group.cancel(b.job_id, undefined)
    assert.deepEqual(await old(b), { read: false, undelivered: 'not_delivered' })

    // Queued again without Start fresh, lot B's next session isn't given the message.
    await group.release(b.job_id)
    await group.claim()
    assert.deepEqual(await old(a), {
      read: false,
      moved_to: (await group.lot(a.job_id)).attempt_id,
    })
    assert.isNotNull((await group.lot(b.job_id)).attempt_id)
    assert.deepEqual(await old(b), { read: false, undelivered: 'not_delivered' })
  })

  test('a restarted lot queued again before a session takes it keeps its messages', async (t) => {
    const group = await chatGroup(t)
    const [a] = await group.lots()
    const first = a.attempt_id!
    await group.send(a.job_id, first, 'Unread')
    await group.startFresh(a.job_id, first)
    // As an edit to the lot does while it waits.
    await group.release(a.job_id)
    const old = async () => standing(await group.history(a.job_id, first), 'Unread')
    assert.deepEqual(await old(), { read: false, moved_to: null })
    await group.claim()
    assert.deepEqual(await old(), {
      read: false,
      moved_to: (await group.lot(a.job_id)).attempt_id,
    })
  })

  test('giving a message tells open pages once, and the history then says it was delivered', async (t) => {
    const group = await chatGroup(t)
    const [a] = await group.lots()
    const attempt = a.attempt_id!
    await group.send(a.job_id, attempt, 'Count again')
    assert.deepEqual(standing(await group.history(a.job_id, attempt), 'Count again'), {
      read: false,
    })

    await group.turn(attempt, async (turn) => {
      const before = await group.sessionEvents()
      const given = await turn.nextDelivery()
      assert.include(given?.text, 'Count again')
      assert.strictEqual(await group.sessionEvents(), before + 1)
      assert.deepEqual(standing(await group.history(a.job_id, attempt), 'Count again'), {
        read: false,
        delivered: true,
      })

      turn.onDelivered(given!.seq)
      await readAll(turn)
    })

    assert.deepEqual(standing(await group.history(a.job_id, attempt), 'Count again'), {
      read: true,
    })
  })

  test('Start fresh between a turn’s own calls moves only what the turn wasn’t given', async (t) => {
    const group = await chatGroup(t)
    const [a] = await group.lots()
    const first = a.attempt_id!
    await group.turn(first, async (turn) => {
      await readAll(turn)
      await group.send(a.job_id, first, 'Given')
      const item = await turn.nextDelivery()
      assert.include(item?.text, 'Given')
      await group.send(a.job_id, first, 'Unread')
      await group.startFresh(a.job_id, first)
      turn.onDelivered(item!.seq)
      assert.isFalse((await readAll(turn)).some((text) => text.includes('Unread')))
    })
    await group.claim()
    const next = (await group.lot(a.job_id)).attempt_id!
    let given: string[] = []
    await group.turn(next, async (turn) => {
      given = await readAll(turn)
    })

    assert.isTrue(given.some((text) => text.includes('Unread')))
    assert.isFalse(given.some((text) => text.includes('"Given"')))
    const old = await group.history(a.job_id, first)
    assert.deepEqual(standing(old, 'Unread'), { read: false, moved_to: next })
    assert.deepEqual(standing(old, 'Given'), { read: false, undelivered: 'unconfirmed' })
  })

  test('a repeated send returns its receipt only for the session it named', async (t) => {
    const group = await chatGroup(t)
    const [a] = await group.lots()
    const first = a.attempt_id!
    const key = randomUUID()
    const receipt = await group.send(a.job_id, first, 'Once', key)
    await group.startFresh(a.job_id, first)
    await group.claim()
    const next = (await group.lot(a.job_id)).attempt_id!

    assert.deepEqual(await group.send(a.job_id, first, 'Once', key), receipt)
    for (const other of [next, undefined]) {
      await expect(group.send(a.job_id, other, 'Once', key)).rejects.toMatchObject({
        code: 'idempotency_conflict',
      })
    }
  })

  /** What the operator did with one message, and the sessions given it. */
  interface Sent {
    text: string
    jobId: string
    named: string
    /** The session it belongs to; null while it waits for a restarted lot's replacement. */
    owner: string | null
    /** Where it was moved from, in order. */
    earlier: string[]
    given: Set<string>
  }

  /** One seeded run: random actions between turns and between a turn's own calls. */
  async function runSequence(
    t: Hooks,
    seed: number,
    reached: Record<'moved' | 'movedInTurn' | 'renewed' | 'notDelivered' | 'unconfirmed', number>,
  ) {
    const random = generator(seed)
    const steps: string[] = []
    const group = await chatGroup(t)
    const jobs = (await group.lots()).map((lot) => lot.job_id)
    const name = (id: string | null) => (id === null ? 'none' : id.slice(0, 8))
    const sent: Sent[] = []
    /** Sessions that failed, and the lots that left each session by the operator's cancel. */
    const failed = new Set<string>()
    const left = new Set<string>()
    let texts = 0
    let inTurn = false

    const claim = async () => {
      steps.push('claim')
      await group.claim()
      for (const item of sent.filter((candidate) => candidate.owner === null)) {
        const { attempt_id } = await group.lot(item.jobId)
        if (attempt_id !== null) {
          item.owner = attempt_id
        }
      }
    }
    /** One action on any lot, or mostly on the lots of the session whose turn is running. */
    const act = async (within?: string) => {
      const held = (await group.lots()).filter((lot) => within && lot.attempt_id === within)
      const jobId = held.length && random.chance(0.8) ? random.pick(held).job_id : random.pick(jobs)
      const lot = await group.lot(jobId)
      const current = lot.attempt_id
      const action = random.pick([
        'send',
        'send',
        'send',
        'fresh',
        'fresh',
        'release',
        'release',
        'cancel',
        'claim',
      ])
      if (current === null && random.chance(0.4)) {
        steps.push(`queue waiting ${name(jobId)} again`)
        reached.renewed += sent.some((item) => item.jobId === jobId && item.owner === null) ? 1 : 0
        return group.release(jobId)
      }
      if (action === 'claim' || current === null) {
        return claim()
      }
      if (action === 'send') {
        texts += 1
        const text = `message ${texts}`
        const accepted = await group.send(jobId, current, text).then(
          () => true,
          (error: { code?: string }) => {
            assert.strictEqual(error.code, 'session_not_reading')
            return false
          },
        )
        steps.push(`send ${text} to ${name(current)} via ${name(jobId)}: ${accepted}`)
        if (accepted) {
          sent.push({ text, jobId, named: current, owner: current, earlier: [], given: new Set() })
        }
        return
      }
      if (action === 'fresh') {
        const accepted = await group.startFresh(jobId, current).then(
          () => true,
          (error: { code?: string }) => {
            if (!error.code) {
              throw error
            }
            return false
          },
        )
        steps.push(`fresh ${name(jobId)} from ${name(current)}: ${accepted}`)
        if (!accepted) {
          return
        }
        left.delete(`${jobId}:${current}`)
        for (const item of sent) {
          if (item.jobId === jobId && item.owner === current && !item.given.has(current)) {
            item.earlier.push(current)
            item.owner = null
            reached.moved += 1
            reached.movedInTurn += inTurn ? 1 : 0
          }
        }
        // A second press names a session the lot has left.
        await expect(group.startFresh(jobId, current)).rejects.toThrow()
        return
      }
      if (action === 'release') {
        steps.push(`release ${name(jobId)} from ${name(current)}`)
        return group.release(jobId)
      }
      const cancelled = await group.cancel(jobId, current).then(
        () => true,
        () => false,
      )
      steps.push(`cancel ${name(jobId)} in ${name(current)}: ${cancelled}`)
      if (cancelled) {
        left.add(`${jobId}:${current}`)
      }
    }
    const take = async (turn: SessionTurn, attemptId: string) => {
      const item = await turn.nextDelivery()
      const found = item && sent.find(({ text }) => item.text.includes(JSON.stringify(text)))
      steps.push(
        `  ${name(attemptId)} given ${found?.text ?? item?.text.slice(0, 40) ?? 'nothing'}`,
      )
      if (found) {
        assert.strictEqual(found.owner, attemptId, `${found.text} belongs to its owner`)
        found.given.add(attemptId)
        assert.strictEqual(found.given.size, 1, `${found.text} is given to one session`)
      }
      return item
    }
    const turnOf = async (attemptId: string, injected: boolean) => {
      const ending = injected ? random.pick(['ends', 'ends', 'crashes', 'fails']) : 'ends'
      steps.push(`turn of ${name(attemptId)} (${ending})`)
      inTurn = true
      const settled = await group.turn(attemptId, async (turn) => {
        const between = async () => {
          if (injected && random.chance(0.6)) {
            await act(attemptId)
          }
        }
        await between()
        for (let item = await take(turn, attemptId); item; item = await take(turn, attemptId)) {
          await between()
          turn.onDelivered(item.seq)
          await between()
        }
        if (ending !== 'ends') {
          throw new NativeSessionError(
            ending === 'fails' ? 'agent_input_invalid' : 'agent_process_failed',
          )
        }
      })
      inTurn = false
      steps.push(`  settled ${settled}`)
      if (settled === 'failed') {
        failed.add(attemptId)
      }
    }
    const check = async () => {
      const now = new Map((await group.lots()).map((lot) => [lot.job_id, lot.attempt_id]))
      const sessions = [...new Set(sent.flatMap((item) => [item.named, ...now.values()]))]
      const reads = new Map<string, SessionHistoryDto>()
      for (const attemptId of sessions) {
        if (attemptId === null) {
          continue
        }
        const via = sent.find((item) => item.named === attemptId)?.jobId
        const holder = jobs.find((jobId) => now.get(jobId) === attemptId)
        reads.set(attemptId, await group.history((via ?? holder)!, attemptId))
      }
      for (const item of sent) {
        const label = `${item.text}, owned by ${name(item.owner)}`
        for (const [attemptId, read] of reads) {
          const shown = standing(read, item.text)
          const moved = item.earlier.indexOf(attemptId)
          if (attemptId !== item.owner && moved === -1) {
            assert.isNull(shown, `${label}: not in ${name(attemptId)}`)
            continue
          }
          assert.ok(shown, `${label}: in ${name(attemptId)}`)
          if (attemptId !== item.owner) {
            const to = moved + 1 < item.earlier.length ? item.earlier[moved + 1] : item.owner
            assert.strictEqual(shown.moved_to, to, `${label}: moved on from ${name(attemptId)}`)
            continue
          }
          const reading =
            now.get(item.jobId) === attemptId &&
            !failed.has(attemptId) &&
            !left.has(`${item.jobId}:${attemptId}`)
          const given = item.given.has(attemptId)
          assert.isTrue(!shown.read || given, `${label}: read only once given`)
          assert.strictEqual(shown.moved_to, undefined, label)
          reached.notDelivered += shown.undelivered === 'not_delivered' ? 1 : 0
          reached.unconfirmed += shown.undelivered === 'unconfirmed' ? 1 : 0
          assert.strictEqual(
            shown.delivered,
            !shown.read && reading && given ? true : undefined,
            `${label}: with the session, unread`,
          )
          const ended = given ? 'unconfirmed' : 'not_delivered'
          assert.strictEqual(
            shown.undelivered,
            shown.read || reading ? undefined : ended,
            `${label}: how it ended`,
          )
        }
      }
    }

    try {
      for (let step = 0; step < STEPS; step += 1) {
        const holding = [
          ...new Set(
            (await group.lots()).flatMap((lot) => (lot.attempt_id ? [lot.attempt_id] : [])),
          ),
        ]
        if (holding.length && random.chance(0.4)) {
          await turnOf(random.pick(holding), true)
        } else {
          await act()
        }
        await check()
      }
      // Left alone, every message whose session can still read it is read.
      await claim()
      for (const lot of await group.lots()) {
        if (lot.attempt_id) {
          await turnOf(lot.attempt_id, false)
        }
      }
      await check()
      for (const item of sent) {
        const lot = await group.lot(item.jobId)
        const lost = failed.has(item.owner ?? '') || left.has(`${item.jobId}:${item.owner}`)
        if (item.owner !== null && lot.attempt_id === item.owner && !lost) {
          const shown = standing(await group.history(item.jobId, item.owner), item.text)
          assert.isTrue(shown?.read, `${item.text} was read by ${name(item.owner)}`)
        }
      }
    } catch (error) {
      throw new Error(`HANDOVER_SEED=${seed} failed after:\n${steps.join('\n')}`, { cause: error })
    }
  }

  describe('each message reaches one session at most, however restarts, releases and turns interleave', () => {
    const executed = executedTuples('intake/chat-handover', 'sequence')
    const reached = { moved: 0, movedInTurn: 0, renewed: 0, notDelivered: 0, unconfirmed: 0 }
    for (let seed = SEED; seed < SEED + CASES; seed += 1) {
      test(`seed ${seed}`, { timeout: TIMEOUT }, async (t) => {
        await runSequence(t, seed, reached)
        executed.add(seed, STEPS)
      })
    }

    afterAll(() => {
      executed.report()
      if (fullCorpus()) {
        for (const [event, count] of Object.entries(reached)) {
          assert.isAbove(count, 0, `the seeds reach a message ${event}`)
        }
      }
    })
  })
})
