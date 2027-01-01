import { assert, describe, test } from 'vitest'
import { decisionModes, outcomeRecord } from '#/processing/match/outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeLotWork, lotInput, outcomeRow } from '#test/support/fake-lot-work.ts'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import {
  claimGate,
  type ClaimBlock,
  type ClaimGate,
  type ClaimSubject,
} from './claim-gate.service.ts'

const { job, lot } = LOTS[0]!

type Stage = 'research' | 'images'

/** A session's claim for a lot Match has cleared, whose identity is current. */
async function world(change: { stage?: Stage } = {}) {
  const state = {
    retired: false,
    stale: false,
    repaired: false,
  }
  const repairs: string[] = []
  const outcome = outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))
  const fake = fakeLotWork({
    tables: { processing_match_outcome: [outcomeRow(outcome)] },
    routes: [
      // `selectLotRetirement`
      {
        match: 'SELECT 1 FROM public.capture_lot_retirement WHERE lot_id=$1',
        reply: ([id]) => (state.retired && id === lot ? [{}] : []),
      },
      // `selectFailingProposals`
      {
        match: 'WITH RECURSIVE scoped(id)',
        reply: ([, ids]) => (state.stale ? (ids as string[]).map((id) => ({ root: id, id })) : []),
      },
    ],
  })
  const { bytes, digest } = lotInput(lot)
  const research = decodeSessionInput(bytes, digest)
  const client = await fake.pool.connect()
  const claim = (subject: Partial<ClaimSubject> = {}) =>
    claimGate(
      client,
      {
        manifest: {
          ...research,
          ...(change.stage && { stage: change.stage }),
        } as ClaimSubject['manifest'],
        grouped: false,
        attemptId: GROUP.attempt,
        jobId: job,
        ...subject,
      },
      {
        repair: async (_client, lotId) => {
          repairs.push(lotId)
          return state.repaired
        },
      },
    )
  const match = () => fake.find('processing_match', { lot_id: lot })[0]!
  return { ...fake, claim, match, repairs, state }
}

const RUN: ClaimGate = { kind: 'run' }
const CANCEL: ClaimGate = { kind: 'cancel' }
const waits = (block: ClaimBlock, repaired = false): ClaimGate => ({
  kind: 'wait',
  block,
  repaired,
})

describe('claim-gate.service', () => {
  test('a lot’s session runs under the identity it was sealed with', async () => {
    const { claim, repairs } = await world()

    assert.deepEqual(await claim(), RUN)
    assert.deepEqual(repairs, [lot])
  })

  test('a lot Review retired ends its session', async () => {
    const { claim, state } = await world()
    state.retired = true

    assert.deepEqual(await claim(), CANCEL)
  })

  test('an identity no longer current holds the session', async () => {
    const { claim, state } = await world()
    Object.assign(state, { stale: true, repaired: true })
    assert.deepEqual(await claim(), waits('identity', true))

    state.repaired = false
    assert.deepEqual(await claim(), waits('identity'), 'somebody else had repaired it')
  })

  test('while Match is still deciding the lot, it waits for Match', async () => {
    for (const stage of ['research', 'images'] as const) {
      const { claim, match, state } = await world({ stage })
      match().state = 'question'
      state.stale = true

      assert.deepEqual(await claim(), waits('match'), stage)
    }
  })

  test('a group’s lots are checked one by one elsewhere, not here', async () => {
    const { claim, match, repairs, state } = await world()
    Object.assign(state, { retired: true, stale: true })
    match().state = 'question'

    assert.deepEqual(await claim({ grouped: true }), RUN)
    assert.deepEqual(repairs, [])
  })

  test('the lead runs with no lot, Match outcome or identity to check', async () => {
    const { claim, match, queries, repairs, state } = await world()
    Object.assign(state, { retired: true, stale: true })
    match().state = 'question'
    const manifest = sessionPrincipal({ stage: 'examine' }).manifest
    const from = queries.length

    assert.deepEqual(await claim({ manifest }), RUN)
    assert.deepEqual(repairs, [])
    assert.lengthOf(queries, from)
  })
})
