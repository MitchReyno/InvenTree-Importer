import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import type { Pool } from 'pg'
import { assert, describe, test } from 'vitest'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { cleanupScope, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { setSessionState } from '#/agents/session/session-transition.service.ts'
import { transaction } from '#/db/database.ts'
import { grantMedia } from '#/media/grants.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { replace } from '#test/support/continuation.ts'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { seedNotedPhotos } from '#test/support/queued-research.ts'
import { reliedNow } from '#test/support/relied-values.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { inputOf, lotInputOf, running } from '#test/support/stage-sessions.ts'
import { ageNotices } from '#test/support/value-notices.ts'
import { claimLotGroups, lotClaimRuns } from './lot-claim.service.ts'

useSystemClock()

/** A deep run of a sequence takes minutes. */
const SEQUENCE_TIME = { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 }

/** Longer than a value notice waits to settle (`NOTICE_PERIODS`). */
const SETTLED_SECONDS = 3_600

/** The pool, with `gaps` run one at a time before each read and transaction the caller starts. */
function gapped(pool: Pool, gaps: (() => Promise<unknown>)[]) {
  return new Proxy(pool, {
    get(target, name) {
      if (name === 'connect' || name === 'query') {
        return async (...args: unknown[]) => {
          await gaps.shift()?.()
          return (target[name] as (...given: unknown[]) => unknown)(...args)
        }
      }
      const value = Reflect.get(target, name) as unknown
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}

/** A lot in Research on its own, in a batch whose Match has cleared it. */
async function researching(t: TestHooks) {
  const batch = await formedBatch(t, { note: 'LED 0603 red ×500' })
  const { fixture, batchId } = batch
  const { pool } = fixture.db
  const session = tools(batch)
  const [{ id: lotId }] = (await snapshotOf(fixture, batchId)).lots.filter(
    (lot) => lot.origin === 'agent',
  )
  const jobId = (await batch.successors(lotId)).find((row) => row.stage === 'research')!.job_id
  await grantMedia(pool, fixture.api.name, 'api')
  const media = mediaEditor(fixture.api.pool, fixture.config, batchId)

  const now = async () => {
    const { rows } = await pool.query<{
      state: string
      attempt: string | null
      membership: string | null
      failed: boolean
      attempts: number
    }>(
      `SELECT j.state, j.current_attempt_id AS attempt, m.state AS membership,
         COALESCE(a.state='failed', false) AS failed,
         (SELECT count(*)::int FROM processing_attempt_lot x WHERE x.job_id=j.id) AS attempts
       FROM processing_job j
       LEFT JOIN processing_attempt a ON a.id=j.current_attempt_id
       LEFT JOIN processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
       WHERE j.id=$1`,
      [jobId],
    )
    return rows[0]
  }
  /** The keys of the lot's notices no session has acknowledged, oldest first. */
  const unread = async () =>
    (
      await pool.query<{ key: string }>(
        `SELECT i.idempotency_key AS key FROM agent_session_inbox i
         LEFT JOIN agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
         WHERE i.session_lineage_id=$1 AND i.seq>COALESCE(c.acked_seq,0) ORDER BY i.seq`,
        [jobId],
      )
    ).rows.map((row) => row.key)
  /** The operator's quantity now. */
  let held = '500'
  const quantity = async (value: string) => {
    held = value
    await fixture.beforeClaim(() =>
      edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } }),
    )
  }
  /**
   * Examine asks how many there are and the operator answers with the quantity they already gave.
   * Research is told if its output names it, which stays in force (`answerSessionQuestion`).
   */
  const tell = async () => {
    const lead = await running(fixture, batch.leadAttempt)
    const asked = await result(
      session.ask(lead, { ...syntheticQuestion(lotId), conflict: randomUUID() }),
    )
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    const { digest } = await inputOf(fixture, batch.leadAttempt)
    const answered = await fixture.beforeClaim(async () =>
      fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: batch.leadAttempt,
        input_sha256: digest,
        steps: [
          { step_id: 'left', value: { kind: 'number', value: held, basis: 'counted' } },
          { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
        ],
      }),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }
  const observed = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = snapshot.lots.find((item) => item.id === lotId)!
    const observation = snapshot.evidence_observations.find(
      (item) => item.id === lot.evidence_observation_ids[0],
    )!
    const cited = {
      kind: 'evidence_observation',
      evidence_observation_id: observation.id,
      revision: observation.revision,
    }
    return { lot, observation, cited }
  }
  /** The session reads its inbox: the keys of the items it is given, and what acknowledges them. */
  const deliver = async () => {
    const token = await running(fixture, (await now()).attempt!)
    const page = await result(session.read_inbox(token, { after_seq: '0' }))
    assert.strictEqual(page.ok, true, JSON.stringify(page))
    const { rows } = await pool.query<{ key: string }>(
      `SELECT idempotency_key AS key FROM agent_session_inbox
       WHERE session_lineage_id=$1 AND id=ANY($2::uuid[]) ORDER BY seq`,
      [jobId, (page.items as { id: string }[]).map(({ id }) => id)],
    )
    return { token: page.read_token as string | undefined, keys: rows.map((row) => row.key) }
  }
  const acknowledge = async (read_token: string) => {
    const token = await running(fixture, (await now()).attempt!)
    const page = await result(session.read_inbox(token, { after_seq: '0', read_token }))
    assert.strictEqual(page.ok, true, JSON.stringify(page))
  }
  const readInbox = async () => {
    const { token } = await deliver()
    if (token) {
      await acknowledge(token)
    }
  }
  const publish = async () => {
    const { attempt } = await now()
    const { manifest } = await lotInputOf(fixture, attempt!)
    const { note, reliesOn } = citations(manifest)
    const { cited } = await observed()
    const stored = await result(
      session.propose(await running(fixture, attempt!), {
        proposal: {
          schema_version: 'research/1',
          subject_id: lotId,
          summary: 'A red LED.',
          sources: [note],
          relies_on: {
            ...reliesOn,
            sources: [...reliesOn.sources, cited],
            values: [await reliedNow(batch, lotId, 'quantity')],
          },
        },
      }),
    )
    assert.strictEqual(stored.ok, true, JSON.stringify(stored))
    return String(stored.id)
  }
  const end = async (state: 'finished' | 'failed') => {
    const { attempt } = await now()
    await running(fixture, attempt!)
    const settled = await transaction(fixture.runner.pool, (client) =>
      setSessionState(client, attempt!, jobId, state),
    )
    assert.strictEqual(settled, state)
  }
  /** One worker pass, with `gaps` landing before each of its steps, and any left over after it. */
  const pass = async (gaps: (() => Promise<unknown>)[] = []) => {
    const runs = lotClaimRuns()
    const failed = (_key: string, fields: { error?: unknown }) => {
      throw fields.error
    }
    await claimLotGroups(
      gapped(fixture.writer.pool, gaps),
      fixture.config,
      {
        settle: { ...runs.settle, failed },
        claim: { ...runs.claim, failed },
        restart: { ...runs.restart, failed },
      },
      UNPACED,
    )
    for (const gap of gaps) {
      await gap()
    }
  }
  const stale = async (id: string) =>
    (await pool.query('SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1', [id]))
      .rowCount !== 0
  await quantity(held)
  await readInbox()
  assert.deepEqual(await unread(), [])
  return {
    ...{
      batch,
      fixture,
      batchId,
      jobId,
      lotId,
      now,
      unread,
      quantity,
      tell,
      deliver,
      acknowledge,
      publish,
      end,
    },
    ...{ media, pass, stale },
    /** How the lot's part in an earlier attempt ended. */
    membershipIn: async (attempt: string) =>
      (
        await pool.query<{ state: string }>(
          'SELECT state FROM processing_attempt_lot WHERE job_id=$1 AND attempt_id=$2',
          [jobId, attempt],
        )
      ).rows[0].state,
    /** Research reads its inbox, publishes and ends its turn. */
    finish: async () => {
      await readInbox()
      const id = await publish()
      await end('finished')
      return id
    },
    /** The operator corrects the count of the observation Research relied on. */
    count: async (visible_count: number) => {
      const { observation } = await observed()
      await fixture.beforeClaim(() =>
        edit(fixture, batchId, {
          kind: 'observation',
          observation_id: observation.id,
          evidence_version_id: observation.evidence_version_id,
          page: observation.page,
          region: observation.region,
          visible_count,
        }),
      )
    },
    /** Examine names the lot as something else, so its Match identity gets a new revision. */
    identify: async (mpn: string) => {
      const { lot, observation, cited } = await observed()
      const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const published = await result(
        session.propose(await running(fixture, batch.leadAttempt), {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [note],
            relies_on: { fields: ['identity'], sources: [note, set, cited] },
            markings: [{ observation_id: observation.id, text: ['LED'] }],
            candidates: [
              {
                mpn,
                manufacturer: 'Kingbright',
                confidence: 'high',
                sources: [{ kind: 'note', note_id: note.note_id }],
              },
            ],
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      await settleClear(fixture)
    },
    settleValues: () => ageNotices(batch, jobId, SETTLED_SECONDS),
    startFresh: async () => {
      const { attempt } = await now()
      return fixture.beforeClaim(() => replace(fixture, batchId, jobId, attempt!))
    },
    /** The lot's Research as Processing shows it. */
    shown: async () => {
      const read = await fixture.http(`/batches/${batchId}/processing`)
      const { jobs } = read.value as ProcessingSnapshotDto
      return jobs.find((job) => job.id === jobId)
    },
  }
}

type Lot = Awaited<ReturnType<typeof researching>>

/** The lot's Research finished, then its session failed and recovery let the lot go. */
async function finishedThenFailed(t: TestHooks) {
  const lot = await researching(t)
  const output = await lot.finish()
  await lot.end('failed')
  await lot.pass()
  const { state, membership, attempt } = await lot.now()
  assert.deepEqual([state, membership], ['ready', 'finished'])
  return { ...lot, output, failedAttempt: attempt! }
}

describe('a notice to a lot whose group finished it and then failed', () => {
  test('starts it again when a count correction staled its output, and its next session reads it', async (t) => {
    const lot = await finishedThenFailed(t)

    await lot.count(12)
    assert.isTrue(await lot.stale(lot.output))
    const notices = await lot.unread()
    assert.lengthOf(notices, 1)
    await lot.pass()

    const next = await lot.now()
    assert.strictEqual(next.state, 'queued')
    assert.notStrictEqual(next.attempt, lot.failedAttempt)
    assert.deepEqual(await lot.unread(), notices)
    assert.isFalse(await lot.stale(await lot.finish()))
    assert.deepEqual(await lot.unread(), [])
    assert.strictEqual((await lot.now()).state, 'ready')
  })

  test('leaves it Done with its output shown while that is in force, until Start fresh', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const notices = await lot.unread()
    assert.lengthOf(notices, 1)

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt, attempts: 1 })
    const shown = await lot.shown()
    assert.deepInclude(shown, { state: 'ready', start_fresh: { allowed: true } })
    assert.include(shown?.proposals.map((proposal) => proposal.id) ?? [], lot.output)

    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
    assert.deepEqual(await lot.unread(), notices)
    await lot.finish()
    assert.deepEqual(await lot.unread(), [])
  })

  test('starts it with every notice that waited once one takes its output out of force', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const waiting = await lot.unread()
    await lot.pass()
    await lot.count(12)

    await lot.pass()

    assert.strictEqual((await lot.now()).state, 'queued')
    const unread = await lot.unread()
    assert.lengthOf(unread, 2)
    assert.includeMembers(unread, waiting)
  })

  test('is started once for a new identity, by Match, and its session reads what waited', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const waiting = await lot.unread()

    await lot.identify('KP-1')
    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'queued', attempts: 2 })
    assert.includeMembers(await lot.unread(), waiting)
  })

  test('starts nothing while a changed value settles, and once when it has', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.quantity('480')
    assert.match((await lot.unread()).join(), /^value:/)
    assert.isTrue(await lot.stale(lot.output))
    await lot.pass()
    assert.strictEqual((await lot.now()).attempt, lot.failedAttempt)

    await lot.settleValues()
    await lot.pass()
    await lot.pass()

    const next = await lot.now()
    assert.deepEqual([next.state, next.attempts], ['queued', 2])
  })

  test('starts it in the pass that recovers it when its first notice comes in between', async (t) => {
    const lot = await researching(t)
    await lot.finish()
    await lot.end('failed')
    const { attempt } = await lot.now()
    const settled: unknown[] = []

    // Before the read of failed groups, before the recovery's transaction, then after it.
    const idle = async () => undefined
    await lot.pass([
      idle,
      idle,
      async () => {
        settled.push((await lot.now()).membership)
        await lot.count(12)
      },
    ])

    assert.deepEqual(settled, ['finished'])
    const next = await lot.now()
    assert.strictEqual(next.state, 'queued')
    assert.notStrictEqual(next.attempt, attempt)
  })

  test('gets its one retry when the session started for the notice fails before finishing', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    await lot.pass()
    await lot.end('failed')
    await lot.pass()
    const third = await lot.now()
    assert.deepEqual([third.state, third.attempts], ['queued', 3])

    await lot.end('failed')
    await lot.pass()

    const { state, attempts } = await lot.now()
    assert.deepEqual([state, attempts], ['failed', 3])
  })

  test('shows it Failed when its input has grown too large, until it fits again', async (t) => {
    const lot = await finishedThenFailed(t)
    // Over the 240 KiB of an input, under the 256 KiB of a lot's media.
    const evidence = await seedNotedPhotos(lot.fixture, lot.batchId, lot.lotId, {
      count: 29,
      text: 'n'.repeat(8000),
    })
    await lot.count(12)
    const notices = await lot.unread()

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.shown(), {
      state: 'failed',
      start_fresh: { allowed: false, reason: 'processing_input_capacity' },
    })
    assert.deepInclude(await lot.now(), { attempt: lot.failedAttempt, attempts: 1 })
    for (const evidence_id of evidence) {
      await lot.media.applied({ kind: 'evidence_note', evidence_id, text: 'Blurred.' })
    }
    assert.deepInclude(await lot.shown(), { start_fresh: { allowed: true } })
    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
    assert.deepEqual(await lot.unread(), notices)
  })

  test('is marked Failed, not queued, when it has more photos than one session takes', async (t) => {
    const lot = await finishedThenFailed(t)
    await seedNotedPhotos(lot.fixture, lot.batchId, lot.lotId, { count: 65, text: 'Bench.' })
    await lot.count(12)

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), {
      state: 'failed',
      attempt: lot.failedAttempt,
      attempts: 1,
    })
    assert.deepInclude(await lot.shown(), {
      start_fresh: { allowed: false, reason: 'media_input_capacity' },
    })
  })

  test('leaves a paused batch’s lot as it is until Resume', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    const { pool } = lot.fixture.db
    await pool.query('INSERT INTO agent_batch_pause(batch_id,actor_id) VALUES($1,$2)', [
      lot.batchId,
      lot.fixture.identity.actor,
    ])
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'ready')

    await pool.query('DELETE FROM agent_batch_pause WHERE batch_id=$1', [lot.batchId])
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
  })

  test('is left Failed when its group before failed too, until Start fresh', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    await lot.pass()
    await lot.finish()
    await lot.end('failed')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'ready')
    await lot.count(13)
    const notices = await lot.unread()

    await lot.pass()
    await lot.pass()

    const { state, attempts } = await lot.now()
    assert.deepEqual([state, attempts], ['failed', 2])
    assert.deepInclude(await lot.shown(), { state: 'failed', start_fresh: { allowed: true } })

    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.deepEqual(await lot.unread(), notices)
    // Start fresh earns it another start for a notice.
    await lot.finish()
    await lot.end('failed')
    await lot.pass()
    await lot.count(14)
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
  })

  type Notice = 'told' | 'value' | 'count'
  type Turn = 'deliver' | 'acknowledge' | 'publish' | 'finished' | 'failed'
  type Event = Notice | Turn | 'settle' | 'identify' | 'fresh'
  type Step = Event | { pass: (Notice | undefined)[] }

  // Mostly ones that stale the output, as those start the lot again.
  const notice = fc.oneof(
    { weight: 6, arbitrary: fc.constant(undefined) },
    { weight: 2, arbitrary: fc.constant<Notice>('told') },
    { weight: 5, arbitrary: fc.constantFrom<Notice>('value', 'count') },
  )
  const mostly = fc.integer({ min: 0, max: 3 }).map((chance) => chance > 0)

  /** A notice that leaves the output in force, where there was one. */
  const milder = (name: Notice | undefined) => name && 'told'

  /**
   * One turn and the pass after it, with a notice or none at every point between their calls, then
   * perhaps one more event and its pass. In half of the rounds what was published `stands` until
   * then, as finished work seldom would otherwise.
   */
  const round = fc
    .record({
      at: fc.array(notice, { minLength: 6, maxLength: 6 }),
      publishes: mostly,
      fails: mostly,
      stands: fc.boolean(),
      gaps: fc.array(notice, { maxLength: 6 }),
      then: fc.constantFrom(undefined, 'count', 'count', 'value', 'settle', 'identify', 'fresh'),
    })
    .map(({ at: drawn, publishes, fails, stands, gaps, then }) => {
      const at = drawn.map((name, index) => (stands && index > 2 ? milder(name) : name))
      const turn: (Turn | undefined)[] = [
        'deliver',
        'acknowledge',
        publishes ? 'publish' : undefined,
        'finished',
        fails ? 'failed' : undefined,
      ]
      const events: (Step | undefined)[] = turn.flatMap((call, index) => [at[index], call])
      return [
        ...events,
        at[5],
        { pass: stands ? gaps.map(milder) : gaps },
        then,
        then && { pass: [] },
      ].filter((step): step is Step => step !== undefined)
    })

  // Notices land anywhere: before the turn, between its calls, a read's delivery and its
  // acknowledgement included, after it fails and between the reads and transactions of the pass that
  // recovers it.
  test(
    'in any order, reaches a session, waits beside output in force or leaves the lot Failed',
    SEQUENCE_TIME,
    async (t) => {
      await check(
        'intake/finished-lot-notices',
        'one lot',
        [fc.array(round, { minLength: 4, maxLength: 5 })],
        (rounds) =>
          cleanupScope(async (scope) => {
            await sequence(await researching(scope), rounds.flat())
          }, t),
      )
    },
  )

  async function sequence(lot: Lot, steps: Step[]) {
    let counted = 0
    let named = 0
    /** Groups that failed since the lot's identity changed, and since Start fresh. */
    let failures = 0
    let sinceFresh = 0
    /** The lot's output in force, and the attempt that published it. */
    let output: { id: string; attempt: string | null } | undefined
    /** A delivery its session hasn't acknowledged, and what it held. */
    let delivered: { token: string; attempt: string | null; keys: string[] } | undefined
    /** Whether the lot's session can take a turn. */
    const live = async () => {
      const { attempt, membership, failed } = await lot.now()
      return attempt !== null && membership === 'active' && !failed
    }
    const send = {
      told: () => lot.tell(),
      value: async () => {
        counted += 1
        output = undefined
        await lot.quantity(String(counted))
      },
      count: async () => {
        counted += 1
        output = undefined
        await lot.count(counted)
      },
    }
    /** Waking notices nobody has read; one still settling wakes nobody yet. */
    const waking = async () => {
      await lot.settleValues()
      return lot.unread()
    }
    const run = {
      ...send,
      deliver: async () => {
        if (await live()) {
          const { attempt } = await lot.now()
          const { token, keys } = await lot.deliver()
          assert.deepEqual(keys, await lot.unread(), 'a notice was not delivered')
          delivered = token ? { token, attempt, keys } : undefined
        }
      },
      acknowledge: async () => {
        if (delivered && (await live()) && (await lot.now()).attempt === delivered.attempt) {
          const { token, keys } = delivered
          const later = (await lot.unread()).filter((key) => !keys.includes(key))
          await lot.acknowledge(token)
          assert.deepEqual(await lot.unread(), later, 'acknowledged what it was not given')
        }
        delivered = undefined
      },
      publish: async () => {
        if (await live()) {
          const { attempt } = await lot.now()
          output = { id: await lot.publish(), attempt }
        }
      },
      finished: async () => {
        if (await live()) {
          await lot.end('finished')
        }
      },
      failed: async () => {
        if (await live()) {
          failures += 1
          sinceFresh += 1
          await lot.end('failed')
        }
      },
      settle: () => lot.settleValues(),
      identify: async () => {
        named += 1
        output = undefined
        failures = 0
        await lot.identify(`KP-${named}`)
      },
      fresh: async () => {
        const { state, attempt } = await lot.now()
        if (state === 'failed' && attempt) {
          await lot.pass()
          if ((await lot.now()).state === 'failed') {
            failures = 0
            sinceFresh = 0
            assert.strictEqual(await lot.startFresh(), 'accepted')
          }
        }
      },
    }
    for (const step of steps) {
      const before = await lot.now()
      const unread = await lot.unread()
      // Output that goes out of force once the pass has looked is left for the next pass.
      const stood = output !== undefined && output.attempt === before.attempt
      const urgent = stood ? [] : unread.filter((key) => !key.startsWith('value:'))
      if (typeof step === 'string') {
        await run[step]()
      } else {
        await lot.pass(step.pass.map((name) => async () => name && send[name]()))
        const after = await lot.now()
        if (after.attempts > before.attempts) {
          assert.isAtMost(failures, 2, 'started again past the limit')
          if (failures === 2) {
            const left = await lot.membershipIn(before.attempt!)
            assert.notStrictEqual(left, 'finished', 'a notice started it after two failures')
          }
        }
        if (after.state === 'failed') {
          assert.isAtLeast(sinceFresh, 2, 'failed with a start left')
        }
        if (!unread.length && before.state === 'ready' && step.pass.every((name) => !name)) {
          assert.deepEqual(after, before, 'finished work started again for nothing')
        }
        if (urgent.length && after.state === 'ready' && after.attempt !== output?.attempt) {
          assert.strictEqual(after.membership, 'active', 'a pass left a notice with no session')
        }
      }
      if (output) {
        const after = await lot.now()
        assert.isFalse(await lot.stale(output.id), `${JSON.stringify(step)} lost work that stands`)
        if (step !== 'fresh') {
          assert.strictEqual(after.attempt, output.attempt, 'hid the output in force')
        }
        if (typeof step !== 'string' && after.membership === 'finished') {
          assert.strictEqual(after.state, 'ready', 'finished work does not read as Done')
        }
      }
    }
    // Everything still unread reaches a session or waits beside the output in force, or the
    // operator sees the lot Failed.
    await waking()
    await lot.pass()
    await lot.pass()
    const settled = await lot.now()
    const waits = await waking()
    if (settled.state === 'ready' && settled.membership === 'finished' && !output) {
      assert.deepEqual(waits, [], 'a notice was left with no session to read it')
    }
    assert.notStrictEqual(settled.state, 'unclaimed', 'the lot waits for a session it can have')
    if (settled.state === 'failed') {
      assert.deepInclude(await lot.shown(), { start_fresh: { allowed: true } })
    }
    // With nothing new, more passes start nothing.
    await lot.pass()
    assert.deepEqual(await lot.now(), settled)
    if (output && settled.membership === 'finished') {
      const proposals = (await lot.shown())?.proposals.map((proposal) => proposal.id)
      assert.include(proposals ?? [], output.id, 'the output in force is not shown')
      assert.strictEqual(await lot.startFresh(), 'accepted')
      await lot.pass()
      assert.deepEqual(await lot.unread(), waits, 'its next session is not given what waited')
    }
  }
})
