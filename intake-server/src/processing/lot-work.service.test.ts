import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { attempt, BATCH, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import {
  EXAMINED,
  fakeLotWork,
  SEALED,
  type FakeLotWorkOptions,
} from '#test/support/fake-lot-work.ts'
import { lotGroupOf } from './lot-groups.service.ts'
import { UNBOUND } from '#test/support/match-results.ts'
import {
  claimLotWork,
  endUnclaimedLot,
  endUnclaimedStages,
  finishLotWork,
  leaveGroup,
  queueLotWork,
  restartFinishedLot,
  settleFailedGroup,
  type QueuedStepSource,
} from './lot-work.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const NEXT = testId('a', 9)

async function world(options: FakeLotWorkOptions = {}) {
  const fake = fakeLotWork(options)
  const client = await fake.pool.connect()
  const group = (await lotGroupOf(client, GROUP.attempt))!
  const requeue = (lot: typeof FIRST, step: QueuedStepSource = { kept: null }) =>
    queueLotWork(
      client,
      fake.config,
      BATCH,
      { id: lot.job, subject_id: lot.lot, stage: 'research' },
      { requeue: true, step },
    )
  const states = () => LOTS.map(({ job }) => fake.job(job)!.state)
  return { ...fake, client, group, requeue, states }
}

describe('lot-work.service', () => {
  describe('a lot’s stage', () => {
    test('first waits unclaimed, with its step’s instructions as saved', async () => {
      const { client, config, job } = await world()
      const id = testId('2', 9)
      const images = { id, subject_id: FIRST.lot, stage: 'images' as const }
      const settings = { stage_instructions: { images: 'White background.' } } as never

      const generation = await queueLotWork(client, config, BATCH, images, {
        requeue: false,
        step: { settings },
      })

      assert.strictEqual(generation, '1')
      assert.deepInclude(job(id), {
        state: 'unclaimed',
        current_attempt_id: null,
        queue_generation: '1',
        step_instructions: 'White background.',
      })
    })

    test('queued again leaves its group and waits under the next generation', async () => {
      const { job, members, requeue, told } = await world()

      assert.strictEqual(await requeue(SECOND, { kept: 'As before.' }), '2')

      assert.deepInclude(job(SECOND.job), {
        state: 'unclaimed',
        current_attempt_id: null,
        step_instructions: 'As before.',
      })
      assert.deepEqual(members(), ['active', 'released', 'active'])
      assert.deepEqual(told()[0]!.changes, [
        { kind: 'lot_left', lot_id: SECOND.lot, why: 'released' },
      ])
    })

    test('queued again while it waits takes the messages waiting with it, and only then', async () => {
      const { client, requeue, tables } = await world()
      await requeue(SECOND)
      const row = { session_lineage_id: SECOND.job, queue_generation: '2', to_attempt_id: null }
      tables.agent_session_inbox_handover!.push(row)

      await requeue(SECOND)
      assert.strictEqual(row.queue_generation, '3')

      await endUnclaimedLot(client, SECOND.job, 'cancelled')
      await requeue(SECOND)
      assert.strictEqual(row.queue_generation, '3')
    })

    test('has no instructions with none saved, or under a profile that seals none', async () => {
      const { config, job, requeue } = await world()

      await requeue(SECOND, {})
      assert.isNull(job(SECOND.job)!.step_instructions)

      config.profileId = 'synthetic-session/1'
      await requeue(THIRD, { kept: 'Ignored.' })
      assert.isNull(job(THIRD.job)!.step_instructions)
    })
  })

  describe('a claim', () => {
    test('takes the entries it read', async () => {
      const { client, job, requeue } = await world()
      await requeue(SECOND)

      await claimLotWork(client, NEXT, [{ jobId: SECOND.job, generation: '2' }])

      assert.deepInclude(job(SECOND.job), {
        state: 'queued',
        current_attempt_id: NEXT,
        unclaimed_since: null,
      })
    })

    test('fails when an entry was queued again, or ended, since', async () => {
      const { client, requeue } = await world()
      await requeue(SECOND)
      const claim = (generation: string) =>
        claimLotWork(client, NEXT, [{ jobId: SECOND.job, generation }])

      await expect(claim('1')).rejects.toThrow('lot_claim_entry_changed')
      await endUnclaimedLot(client, SECOND.job, 'cancelled')
      await expect(claim('2')).rejects.toThrow('lot_claim_entry_changed')
    })
  })

  describe('an unclaimed entry', () => {
    test('ends only as the one named', async () => {
      const { client, job, requeue } = await world()
      await requeue(SECOND)

      assert.isFalse(await endUnclaimedLot(client, SECOND.job, 'cancelled', '1'))
      assert.strictEqual(job(SECOND.job)!.state, 'unclaimed')
      assert.isTrue(await endUnclaimedLot(client, SECOND.job, 'cancelled', '2'))
      assert.isFalse(await endUnclaimedLot(client, SECOND.job, 'failed'))
      assert.strictEqual(job(SECOND.job)!.state, 'cancelled')
    })

    test('ends with its lot’s stages, and work already claimed does not', async () => {
      const { client, requeue, states } = await world()
      await requeue(SECOND)

      await endUnclaimedStages(client, SECOND.lot, ['images'], 'superseded')
      assert.deepEqual(states(), ['running', 'unclaimed', 'running'])

      for (const { lot } of LOTS) {
        await endUnclaimedStages(client, lot, ['research', 'images'], 'superseded')
      }
      assert.deepEqual(states(), ['running', 'superseded', 'running'])
    })
  })

  describe('a lot that leaves its group', () => {
    test('has its own state from then on, once', async () => {
      const { client, group, states, told } = await world()

      assert.isTrue(await leaveGroup(client, group, SECOND.job, 'cancelled', 'cancelled'))
      assert.isTrue(await leaveGroup(client, group, SECOND.job, 'finished', 'ready'))

      assert.deepEqual(states(), ['running', 'cancelled', 'running'])
      assert.lengthOf(told(), 1)
    })

    test('says whether any other lot is left', async () => {
      const { client, group } = await world()
      const left = []
      for (const { job } of LOTS) {
        left.push(await leaveGroup(client, group, job, 'released'))
      }

      assert.deepEqual(left, [true, true, false])
    })

    test('because Match skips its stage reads superseded, unless it already ended', async () => {
      const { client, group, members, states } = await world()
      await leaveGroup(client, group, THIRD.job, 'finished', 'ready')

      await finishLotWork(client, SECOND.job)
      await finishLotWork(client, THIRD.job)

      assert.deepEqual(states(), ['running', 'superseded', 'ready'])
      assert.deepEqual(members(), ['active', 'finished', 'finished'])
    })
  })

  describe('after a group’s session fails', () => {
    test('each lot is done, waits once more, or stays failed', async () => {
      const { client, config, fail, failedBefore, finished, job, members, states, told } =
        await world()
      fail()
      finished.add(FIRST.lot)
      failedBefore.add(THIRD.job)

      await settleFailedGroup(client, config, GROUP.attempt)

      assert.deepEqual(states(), ['ready', 'unclaimed', 'failed'])
      assert.deepEqual(members(), ['finished', 'failed', 'failed'])
      assert.deepInclude(job(SECOND.job), {
        queue_generation: '2',
        retry_match: SEALED,
        step_instructions: 'Prefer the datasheet.',
      })
      assert.deepEqual(told(), [], 'the failed session is told nothing')
    })

    test('a lot finished with a stale proposal that left its identity waits once more', async () => {
      const dropped = testId('7', 8)
      for (const [stale, states] of [
        [[dropped], ['unclaimed', 'unclaimed', 'unclaimed']],
        [[], ['ready', 'unclaimed', 'unclaimed']],
      ] as const) {
        const lots = await world({
          pins: [EXAMINED, dropped],
          routes: [
            // `selectFailingProposals`
            {
              match: /\$1::uuid.*\$2::uuid\[\]/s,
              reply: ([, ids]) =>
                stale
                  .filter((id) => (ids as string[]).includes(id))
                  .map((id) => ({ root: id, id })),
            },
          ],
        })
        lots.fail()
        lots.finished.add(FIRST.lot)

        await settleFailedGroup(lots.client, lots.config, GROUP.attempt)

        assert.deepEqual(lots.states(), [...states])
      }
    })

    test('a lot waits again in the mode it had applied, not the one it was sealed with', async () => {
      const { applied, client, config, fail, job } = await world()
      const mode = { stage: 'research', mode: 'identify' } as const
      applied(SECOND.lot, mode)
      fail()

      await settleFailedGroup(client, config, GROUP.attempt)

      assert.deepInclude(job(SECOND.job)!.retry_match, {
        mode,
        outcome: { revision: '2', basis: { kind: 'identify' } },
        binding: UNBOUND,
        identity_revision: '2',
      })
      assert.deepEqual(job(FIRST.job)!.retry_match, SEALED)
    })

    test('a lot it finished starts again for a notice, unless its group before failed too', async () => {
      const lots = await world()
      const { client, config, failedBefore, job, members, states } = lots
      lots.fail()
      for (const lot of [FIRST, SECOND]) {
        lots.finished.add(lot.lot)
      }
      failedBefore.add(SECOND.job)
      await settleFailedGroup(client, config, GROUP.attempt)
      const restart = ({ job: jobId, lot: lotId, input: inputId }: typeof FIRST) =>
        restartFinishedLot(client, config, GROUP.attempt, { jobId, lotId, inputId })

      await restart(FIRST)
      await restart(SECOND)

      assert.deepEqual(states(), ['unclaimed', 'failed', 'unclaimed'])
      assert.deepInclude(job(FIRST.job), {
        queue_generation: '2',
        retry_match: SEALED,
        step_instructions: 'Prefer the datasheet.',
      })
      assert.strictEqual(job(SECOND.job)!.current_attempt_id, GROUP.attempt)
      assert.deepEqual(members().slice(0, 2), ['finished', 'finished'])
    })

    test('a lot that then fails while it waits keeps the failed attempt, and one released from its group has none', async () => {
      const { client, config, fail, job, requeue } = await world()
      await requeue(THIRD)
      fail()
      job(THIRD.job)!.state = 'unclaimed'
      await settleFailedGroup(client, config, GROUP.attempt)

      for (const lot of [FIRST, THIRD]) {
        assert.isTrue(await endUnclaimedLot(client, lot.job, 'failed'))
      }

      assert.deepInclude(job(FIRST.job), { state: 'failed', current_attempt_id: GROUP.attempt })
      assert.deepInclude(job(THIRD.job), { state: 'failed', current_attempt_id: null })
    })

    test('a session of one lot’s own is left to its caller', async () => {
      const { client, config, states, tables } = await world()
      tables.processing_attempt!.push(attempt(NEXT, SECOND.job, { state: 'failed' }))

      await settleFailedGroup(client, config, NEXT)

      assert.deepEqual(states(), ['running', 'running', 'running'])
    })
  })
})
