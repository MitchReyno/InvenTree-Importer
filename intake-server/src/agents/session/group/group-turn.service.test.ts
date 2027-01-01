import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { decisionModes, outcomeRecord } from '#/processing/match/outcome.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { attempt, BATCH, GROUP, LOTS, membership } from '#test/support/fake-lot-group.ts'
import { fakeLotWork, outcomeRow } from '#test/support/fake-lot-work.ts'
import { storedMatch } from '#test/support/match-results.ts'
import {
  claimGroupLots,
  groupLive,
  groupOpenQuestions,
  memberBlock,
  memberClaim,
  memberRunnable,
  memberWork,
  retainHeldLotWaits,
} from './group-turn.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]

/** A group of three lots Match has cleared. */
async function world() {
  const retired = new Set<unknown>()
  /** The proposals with a stale row of their own, their basis already repaired. */
  const stale = new Set<unknown>()
  const fake = fakeLotWork({
    tables: {
      processing_match_outcome: LOTS.map(({ lot }) =>
        outcomeRow(outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))),
      ),
    },
    routes: [
      // `selectLotRetirement`
      {
        match: 'SELECT 1 FROM public.capture_lot_retirement WHERE lot_id=$1',
        reply: ([lot]) => (retired.has(lot) ? [{}] : []),
      },
      // `selectFailingProposals`: a stale row counts only where the caller asks for them
      {
        match: /^WITH RECURSIVE scoped\(id\)/,
        reply: ([, pins, withStale]) =>
          (pins as unknown[])
            .filter((id) => withStale && stale.has(id))
            .map((id) => ({ root: id, id })),
      },
      // `selectInputManifests`
      {
        match: 'SELECT id, manifest_bytes, manifest_digest FROM public.processing_input',
        reply: ([ids]) =>
          fake.tables.processing_input!.filter(({ id }) => (ids as unknown[]).includes(id)),
      },
      // `selectMemberOpenQuestion`
      {
        match: 'JOIN public.processing_attempt_lot m ON m.attempt_id=q.attempt_id',
        reply: ([attempt_id]) =>
          fake
            .find('processing_question', { attempt_id, state: 'open' })
            .filter(
              ({ job_id }) =>
                fake.find('processing_attempt_lot', { attempt_id, job_id, state: 'active' }).length,
            ),
      },
      // `selectAnyCurrentMember`
      {
        match:
          /^SELECT 1 FROM public\.processing_attempt_lot m\s+JOIN public\.processing_job j .*LIMIT 1$/s,
        reply: ([attempt_id]) =>
          fake
            .find('processing_attempt_lot', { attempt_id, state: 'active' })
            .filter(
              ({ job_id }) =>
                fake.find('processing_job', { id: job_id, current_attempt_id: attempt_id }).length,
            ),
      },
      // `updateReadyJobWaiting`
      {
        match: /^UPDATE public\.processing_job SET state=\$3/,
        reply: ([id, attempt, state]) => {
          const rows = fake.find('processing_job', {
            id,
            current_attempt_id: attempt,
            state: 'ready',
          })
          rows.forEach((row) => Object.assign(row, { state }))
          return rows
        },
      },
    ],
  })
  const client = await fake.pool.connect()
  const group = {
    attemptId: GROUP.attempt,
    lineageId: GROUP.lineage,
    stage: 'research',
    lotsPerSession: 3,
  } as Parameters<typeof claimGroupLots>[1]
  /** Match asks about the lot, so its work waits. */
  const hold = (lot: string) => {
    fake.find('processing_match', { lot_id: lot })[0]!.state = 'question'
  }
  const first = async () => (await memberWork(client, GROUP.attempt))[0]!
  /** The first lot's identity went stale. */
  const breakIdentity = () => {
    const proposal = testId('8', 1)
    Object.assign(
      fake.find('processing_match', { lot_id: FIRST.lot })[0]!,
      storedMatch(FIRST.lot, { kind: 'examine', proposal_id: proposal }, { batch_id: BATCH }),
    )
    stale.add(proposal)
  }
  const members = () =>
    fake.find('processing_attempt_lot', { attempt_id: GROUP.attempt }).map(({ state }) => state)
  return {
    ...fake,
    breakIdentity,
    claim: () => claimGroupLots(client, group),
    client,
    first,
    hold,
    members,
    retired,
  }
}

describe('group-turn.service', () => {
  test('a group’s work is each active lot with the input sealed for it', async () => {
    const { client, leave } = await world()
    leave(SECOND.job, 'released')

    const work = await memberWork(client, GROUP.attempt)

    assert.deepEqual(
      work.map(({ jobId, manifest }) => [jobId, manifest.subject_id]),
      [
        [FIRST.job, FIRST.lot],
        [THIRD.job, THIRD.lot],
      ],
    )
    assert.deepEqual(await memberWork(client, testId('a', 9)), [])
  })

  test('a lot runs while Match allows it', async () => {
    const { client, first, hold } = await world()
    const member = await first()
    assert.isNull(await memberBlock(client, GROUP.attempt, member))
    assert.isTrue(await memberRunnable(client, GROUP.attempt, member))

    hold(FIRST.lot)

    assert.strictEqual(await memberBlock(client, GROUP.attempt, member), 'match')
    assert.isFalse(await memberRunnable(client, GROUP.attempt, member))
  })

  test('a lot whose identity went stale waits', async () => {
    const { breakIdentity, client, first } = await world()
    breakIdentity()

    assert.strictEqual(await memberBlock(client, GROUP.attempt, await first()), 'identity')
  })

  describe('claiming a lot', () => {
    const claimed = async ({ broken = false, held = false, gone = false } = {}) => {
      const { breakIdentity, client, first, hold, retired } = await world()
      if (broken) {
        breakIdentity()
      }
      if (held) {
        hold(FIRST.lot)
      }
      if (gone) {
        retired.add(FIRST.lot)
      }
      return memberClaim(client, GROUP.attempt, await first(), { repair: async () => broken })
    }

    test('runs it, holds it for Match, or lets a retired one go', async () => {
      assert.deepEqual(await claimed(), { outcome: 'runnable', repaired: false })
      assert.deepEqual(await claimed({ held: true }), {
        outcome: 'waits',
        block: 'match',
        repaired: false,
      })
      assert.deepEqual(await claimed({ gone: true }), { outcome: 'retired', repaired: false })
    })

    test('a broken identity holds it', async () => {
      assert.deepEqual(await claimed({ broken: true }), {
        outcome: 'waits',
        block: 'identity',
        repaired: true,
      })
    })
  })

  describe('claiming the group', () => {
    test('runs while any lot can, and waits while none can', async () => {
      const { claim, hold } = await world()
      assert.deepEqual(await claim(), { state: 'run', changed: false })

      hold(FIRST.lot)
      hold(SECOND.lot)
      assert.deepEqual(await claim(), { state: 'run', changed: false })

      hold(THIRD.lot)
      assert.deepEqual(await claim(), { state: 'waiting', changed: false })
    })

    test('a retired lot leaves it, and with none left it is cancelled', async () => {
      const { claim, members, retired } = await world()

      retired.add(FIRST.lot)
      assert.deepEqual(await claim(), { state: 'run', changed: true })
      assert.deepEqual(members(), ['cancelled', 'active', 'active'])

      retired.add(SECOND.lot).add(THIRD.lot)
      assert.deepEqual(await claim(), { state: 'cancelled', changed: true })
      assert.deepEqual(members(), ['cancelled', 'cancelled', 'cancelled'])
    })
  })

  test('claiming it keeps a lot whose identity went stale', async () => {
    const { breakIdentity, claim, members } = await world()
    breakIdentity()

    assert.deepEqual(await claim(), { state: 'run', changed: false })
    assert.deepEqual(members(), ['active', 'active', 'active'])
  })

  test('its open questions are those of the lots still in it', async () => {
    const { client, leave, tables } = await world()
    assert.isFalse(await groupOpenQuestions(client, GROUP.attempt))

    tables.processing_question!.push({
      id: testId('5', 1),
      batch_id: BATCH,
      attempt_id: GROUP.attempt,
      job_id: FIRST.job,
      state: 'open',
    })
    assert.isTrue(await groupOpenQuestions(client, GROUP.attempt))

    leave(FIRST.job, 'released')
    assert.isFalse(await groupOpenQuestions(client, GROUP.attempt))
  })

  test('it is live while one of its lots names it as current', async () => {
    const { client, find, tables } = await world()
    for (const { job } of [FIRST, SECOND]) {
      Object.assign(find('processing_job', { id: job })[0]!, {
        state: 'superseded',
        current_attempt_id: null,
      })
    }
    assert.isTrue(await groupLive(client, GROUP.attempt))

    const next = testId('a', 2)
    tables.processing_attempt!.push(attempt(next, THIRD.job, { number: '2' }))
    tables.processing_attempt_lot!.push(membership(next, THIRD.job, THIRD.input))
    find('processing_job', { id: THIRD.job })[0]!.current_attempt_id = next
    assert.isFalse(await groupLive(client, GROUP.attempt))
  })

  test('once the turn ends, a held lot with nothing published waits for Match', async () => {
    const { client, finished, hold, job } = await world()
    for (const { job: id } of LOTS) {
      job(id)!.state = 'ready'
    }
    hold(FIRST.lot)
    hold(SECOND.lot)
    finished.add(SECOND.lot)

    await retainHeldLotWaits(client, GROUP.attempt)

    assert.deepEqual(
      LOTS.map(({ job: id }) => job(id)!.state),
      ['waiting_for_user', 'ready', 'ready'],
    )
  })
})
