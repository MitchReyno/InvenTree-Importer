import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { decisionModes, outcomeRecord } from '#/processing/match/outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeLotWork, lotInput, outcomeRow } from '#test/support/fake-lot-work.ts'
import {
  claimGate,
  type ClaimBlock,
  type ClaimGate,
  type ClaimSubject,
} from './claim-gate.service.ts'

const { job, lot } = LOTS[0]!
const PINNED = testId('7', 1)

type Stage = 'research' | 'images' | 'inventory' | 'examine'

/** A session's claim for a lot Match has cleared, whose identity and steps are current. */
async function world(change: { stage?: Stage; schema?: 'bench-intake-input/6' } = {}) {
  const state = {
    retired: false,
    pin: { current: true, repaired: false },
    /** The steps with a proposal that still holds. */
    fresh: ['research', 'images'],
  }
  const pins: (readonly string[])[] = []
  const outcome = outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))
  const fake = fakeLotWork({
    tables: { processing_match_outcome: [outcomeRow(outcome)] },
    routes: [
      // `selectLotRetirement`
      {
        match: 'SELECT 1 FROM public.capture_lot_retirement WHERE lot_id=$1',
        reply: ([id]) => (state.retired && id === lot ? [{}] : []),
      },
      // `selectFreshSuccessorStages`
      {
        match: 'SELECT DISTINCT j.stage FROM public.processing_job j',
        reply: () => state.fresh.map((stage) => ({ stage })),
      },
    ],
  })
  const { bytes, digest } = lotInput(lot, undefined, undefined, [PINNED])
  const research = decodeSessionInput(bytes, digest)
  const client = await fake.pool.connect()
  const claim = (turnCount: bigint, subject: Partial<ClaimSubject> = {}) =>
    claimGate(
      client,
      {
        manifest: {
          ...research,
          ...(change.stage && { stage: change.stage }),
          ...(change.schema && { schema_version: change.schema }),
        } as ClaimSubject['manifest'],
        grouped: false,
        turnCount,
        attemptId: GROUP.attempt,
        jobId: job,
        batchId: research.batch_id,
        ...subject,
      },
      async (_client, pinned) => {
        pins.push(pinned)
        return state.pin
      },
    )
  const match = () => fake.find('processing_match', { lot_id: lot })[0]!
  return { ...fake, claim, match, pins, state }
}

const RUN: ClaimGate = { kind: 'run' }
const CANCEL: ClaimGate = { kind: 'cancel' }
const waits = (block: ClaimBlock, repaired = false): ClaimGate => ({
  kind: 'wait',
  block,
  repaired,
})

describe('claim-gate.service', () => {
  test('a lot’s session runs, on its first turn and later ones', async () => {
    const { claim, pins } = await world()

    assert.deepEqual(await claim(0n), RUN)
    assert.deepEqual(await claim(1n), RUN)
    assert.deepEqual(pins, [[PINNED], [PINNED]])
  })

  test('a lot Review retired ends its session, whatever turn it is on', async () => {
    const { claim, state } = await world()
    state.retired = true

    assert.deepEqual(await claim(0n), CANCEL)
    assert.deepEqual(await claim(3n), CANCEL)
  })

  test('a broken identity ends a session before its first turn, and holds a later one', async () => {
    const { claim, state } = await world()
    state.pin = { current: false, repaired: true }

    assert.deepEqual(await claim(0n), CANCEL)
    assert.deepEqual(await claim(1n), waits('identity', true))

    state.pin = { current: false, repaired: false }
    assert.deepEqual(await claim(1n), waits('identity'), 'somebody else had repaired it')
  })

  test('while Match is still deciding the lot, it waits without asking about its identity', async () => {
    for (const stage of ['research', 'images'] as const) {
      const { claim, match, pins } = await world({ stage })
      match().state = 'question'

      assert.deepEqual(await claim(1n), waits('match'), stage)
      assert.deepEqual(pins, [])
    }
  })

  test('a group’s lots are checked one by one elsewhere, not here', async () => {
    const { claim, match, pins, state } = await world()
    state.retired = true
    state.pin = { current: false, repaired: false }
    match().state = 'question'

    assert.deepEqual(await claim(0n, { grouped: true }), RUN)
    assert.deepEqual(await claim(1n, { grouped: true }), RUN)
    assert.deepEqual(pins, [])
  })

  test('Inventory waits for current Research and Images, and never for Match', async () => {
    const { claim, match, state } = await world({ stage: 'inventory' })
    match().state = 'question'
    assert.deepEqual(await claim(1n), RUN)

    for (const fresh of [['research'], ['images'], []]) {
      state.fresh = fresh
      assert.deepEqual(await claim(1n), waits('inventory'), fresh.join())
    }
  })

  test('an earlier input’s session resumes whatever Match and its identity say', async () => {
    const { claim, match, state } = await world({ schema: 'bench-intake-input/6' })
    match().state = 'question'
    state.pin = { current: false, repaired: false }

    assert.deepEqual(await claim(1n), RUN)
    assert.deepEqual(await claim(0n), CANCEL, 'its first turn still needs the identity')
  })
})
