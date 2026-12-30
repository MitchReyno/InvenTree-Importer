import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim, longestAlone, notedPhotos } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { replaceSession } from './session-replacement.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0]]
const PROPOSAL = testId('7', 1)
const OWN = testId('a', 7)

/** Three lots, waiting for a group until `claimed`. */
function world(setup?: Parameters<typeof fakeLotClaim>[0]) {
  const fake = fakeLotClaim({
    ...setup,
    tables: { processing_lot_restart: [], agent_slot: [], ...setup?.tables },
    routes: [
      // `selectJobSubjectStage` and `lockJobQueueState`
      {
        match: 'SELECT subject_id,stage FROM processing_job WHERE id=$1 AND batch_id=$2',
        reply: ([id, batch_id]) => fake.find('processing_job', { id, batch_id }),
      },
      {
        match: 'SELECT revision,state,current_attempt_id,retry_match FROM processing_job',
        reply: ([id]) => fake.find('processing_job', { id }),
      },
      // `lockJobAndSessionAttempt`: a claimed lot's work is its membership of the group
      {
        match: 'w.group_lineage_id IS NOT NULL AS grouped, w.membership_state',
        reply: ([id]) => {
          const job = fake.job(id)!
          const attempt_id = job.current_attempt_id
          return fake
            .find('processing_attempt_lot', { job_id: id, attempt_id })
            .map(({ input_id, state: membership_state }) => ({
              revision: job.revision,
              current_attempt_id: attempt_id,
              number: '1',
              input_id,
              session_state: fake.find('agent_session', { attempt_id })[0]!.session_state,
              grouped: true,
              membership_state,
            }))
        },
      },
      // `selectJobsHoldingSlots`: a group's slot is not its first lot's
      {
        match: 'SELECT DISTINCT a.job_id',
        reply: ([ids]) =>
          fake.tables
            .agent_slot!.filter(
              ({ attempt_id }) => !fake.find('processing_lot_group', { attempt_id }).length,
            )
            .flatMap(({ attempt_id }) => fake.find('processing_attempt', { id: attempt_id }))
            .filter(({ job_id }) => (ids as unknown[]).includes(job_id)),
      },
      // `selectInputManifest`
      {
        match: 'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
        reply: ([id]) => fake.find('processing_input', { id }),
      },
      // `insertLotRestart`
      {
        match: 'INSERT INTO public.processing_lot_restart(job_id)',
        reply: ([job_id]) => {
          fake.tables.processing_lot_restart!.push({ job_id })
          return []
        },
      },
      ...(setup?.routes ?? []),
    ],
  })
  /** Starts the job's session afresh, as it is now or as `change` says it was last seen. */
  const replace = (id: string, change: object = {}, key = 'replace') => {
    const { current_attempt_id, revision } = fake.job(id)!
    return replaceSession(fake.pool, fake.config, BATCH, id, key, {
      expected_capture_revision: '2',
      expected_revision: String(revision),
      attempt_id: current_attempt_id as string | null,
      ...change,
    })
  }
  const refusal = (id: string, change?: object) =>
    replace(id, change).then(
      () => 'replaced',
      (error: { code?: string }) => error.code,
    )
  const claimed = async () => {
    assert.strictEqual(await fake.claim(), 1)
    return String(fake.job(FIRST.job)!.current_attempt_id)
  }
  /** A session of the first lot's own, from before any group, has yet to be reaped. */
  const holdSlot = () => {
    fake.tables.processing_attempt!.push({ id: OWN, job_id: FIRST.job, state: 'failed' })
    fake.tables.agent_slot!.push({ attempt_id: OWN })
  }
  /** The first lot's work failed before any session took it. */
  const failUnclaimed = () =>
    Object.assign(fake.job(FIRST.job)!, { state: 'failed', unclaimed_since: null })
  const restarts = () => fake.tables.processing_lot_restart!.map(({ job_id }) => job_id)
  return { ...fake, claimed, failUnclaimed, holdSlot, refusal, replace, restarts }
}

describe('session-replacement.service', () => {
  describe('a lot of a session', () => {
    test('leaves it to wait for a new one, once, and the others go on', async () => {
      const { claim, claimed, groups, job, replace, restarts, stateOf, states } = world()
      const attempt = await claimed()

      const receipt = await replace(SECOND.job)

      assert.deepEqual(receipt, {
        schema_version: 'bench-intake-processing-receipt/2',
        batch_id: BATCH,
        job_ids: [SECOND.job],
        attempt_ids: [],
      })
      assert.deepEqual(states(), ['queued', 'unclaimed', 'queued'])
      assert.strictEqual(stateOf('processing_attempt', attempt), 'queued')
      assert.deepEqual(restarts(), [SECOND.job])
      assert.deepInclude(job(SECOND.job)!.retry_match as object, {
        outcome: { revision: '1', basis: { kind: 'clear' } },
        mode: { stage: 'research', mode: 'full' },
      })

      await claim()
      const [, again] = groups()
      assert.deepEqual(
        again!.map(({ subject }) => subject!.id),
        [SECOND.lot],
      )
    })

    test('replaced again under the same key is the same receipt', async () => {
      const { claimed, job, replace, restarts } = world()
      const attempt_id = await claimed()
      const seen = { attempt_id, expected_revision: String(job(SECOND.job)!.revision) }

      const receipt = await replace(SECOND.job, seen)

      assert.deepEqual(await replace(SECOND.job, seen), receipt)
      assert.lengthOf(restarts(), 1)
    })

    test('can be replaced after it failed or was cancelled, but not once finished', async () => {
      const outcomes = []
      // Each membership with the job state `updateLeavingJobState` gives it
      for (const [ended, state] of [
        ['cancelled', 'cancelled'],
        ['failed', 'failed'],
        ['finished', 'ready'],
        ['released', 'superseded'],
      ]) {
        const { claimed, find, job, refusal } = world()
        const attempt_id = await claimed()
        Object.assign(find('processing_attempt_lot', { attempt_id, job_id: SECOND.job })[0]!, {
          state: ended,
          ended_at: 'now',
        })
        job(SECOND.job)!.state = state
        outcomes.push(await refusal(SECOND.job))
      }
      const refused = 'session_not_replaceable'
      assert.deepEqual(outcomes, ['replaced', 'replaced', refused, refused])
    })
  })

  test('a lot that failed before any session took it waits again', async () => {
    const { failUnclaimed, replace, restarts, states } = world()
    failUnclaimed()

    await replace(FIRST.job)

    assert.strictEqual(states()[0], 'unclaimed')
    assert.deepEqual(restarts(), [FIRST.job])
  })

  test('a lot its next claim would fail for its size keeps what it has', async () => {
    const longest = await longestAlone()
    // Finished by a session that then failed, never finished by one, and never taken by one.
    for (const ended of ['finished', 'failed', undefined]) {
      const photos = notedPhotos(FIRST.lot, 10, longest + 1)
      const { claim, failUnclaimed, find, job, refusal, restarts, states } = world({
        cap: 1,
        batch: { photos },
      })
      if (ended) {
        photos[0]!.note = 'n'
        await claim()
        photos[0]!.note = 'n'.repeat(longest + 1)
        const { current_attempt_id: attempt_id } = job(FIRST.job)!
        Object.assign(find('processing_attempt_lot', { attempt_id })[0]!, {
          state: ended,
          ended_at: 'now',
        })
        find('agent_session', { attempt_id })[0]!.session_state = 'failed'
        find('processing_attempt', { id: attempt_id })[0]!.state = 'failed'
        job(FIRST.job)!.state = ended === 'finished' ? 'ready' : 'failed'
      } else {
        failUnclaimed()
      }
      const before = { ...job(FIRST.job)! }

      assert.strictEqual(await refusal(FIRST.job), 'processing_input_capacity', ended)
      assert.deepEqual(job(FIRST.job), before)
      assert.deepEqual(restarts(), [])

      photos[0]!.note = 'n'.repeat(longest)
      assert.strictEqual(await refusal(FIRST.job), 'replaced', ended)
      await claim()
      assert.strictEqual(states()[0], 'queued', ended)
    }
  })

  test('nothing is replaced, or stopped, when it is refused', async () => {
    const { claimed, config, holdSlot, refusal, restarts, searchAgain, states, tables } = world()
    const attempt_id = await claimed()
    tables.agent_slot!.push({ attempt_id })

    assert.strictEqual(
      await refusal(FIRST.job, { expected_capture_revision: '1' }),
      'revision_conflict',
    )
    for (const seen of [
      { expected_revision: '99' },
      { attempt_id: testId('a', 8) },
      { attempt_id: null },
    ]) {
      assert.strictEqual(await refusal(FIRST.job, seen), 'stale_attempt', JSON.stringify(seen))
    }
    holdSlot()
    assert.strictEqual(await refusal(FIRST.job), 'session_reap_pending')
    tables.agent_slot!.pop()
    const { channelSecret } = config
    config.channelSecret = ''
    assert.strictEqual(await refusal(FIRST.job), 'processing_channel_unconfigured')
    config.channelSecret = channelSecret
    assert.deepEqual(states(), ['queued', 'queued', 'queued'])
    assert.deepEqual(restarts(), [])

    // Another lot's search leaves this one's as it was
    searchAgain(SECOND.lot, {})
    assert.strictEqual(await refusal(SECOND.job), 'match_waiting')
    assert.strictEqual(await refusal(FIRST.job), 'replaced')
  })

  test('a lot whose identity broke waits for Examine to give another', async () => {
    const { claimed, examine, refusal, state } = world()
    examine(FIRST.lot, PROPOSAL)
    await claimed()
    state.stale = [PROPOSAL]

    assert.strictEqual(await refusal(FIRST.job), 'identity_waiting')

    state.stale = []
    assert.strictEqual(await refusal(FIRST.job), 'replaced')
  })

  test('a lot since retired, or no job of the batch, has nothing to replace', async () => {
    const retired = world({ batch: { retiredLots: [FIRST.lot] } })
    assert.strictEqual(await retired.refusal(FIRST.job), 'subject_retired')

    const { config, pool } = world()
    await expect(
      replaceSession(pool, config, BATCH, testId('2', 9), 'none', {
        expected_capture_revision: '2',
        expected_revision: '1',
        attempt_id: null,
      }),
    ).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
  })

  test('work that failed unclaimed is refused as a claimed lot’s is', async () => {
    const attempt = async (arrange: (setup: ReturnType<typeof world>) => unknown) => {
      const setup = world()
      setup.failUnclaimed()
      await arrange(setup)
      const code = await setup.refusal(FIRST.job)
      assert.lengthOf(setup.restarts(), code === 'replaced' ? 1 : 0)
      return code
    }

    assert.strictEqual(await attempt(() => {}), 'replaced')
    assert.strictEqual(
      await attempt(({ job }) => {
        Object.assign(job(FIRST.job)!, { state: 'unclaimed', unclaimed_since: 'now' })
      }),
      'session_not_replaceable',
    )
    assert.strictEqual(await attempt(({ holdSlot }) => holdSlot()), 'session_reap_pending')
    assert.strictEqual(
      await attempt(({ searchAgain }) => searchAgain(FIRST.lot, {})),
      'match_waiting',
    )
  })
})
