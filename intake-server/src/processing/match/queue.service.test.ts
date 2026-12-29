import type {
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchOutcomeDto,
  SealedMatchDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { EXAMINED, fakeLotWork } from '#test/support/fake-lot-work.ts'
import { partCandidate, storedMatch, UNBOUND } from '#test/support/match-results.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './outcome.ts'
import { reconcileOutcomeStages } from './queue.service.ts'

useSystemClock()

const [, { lot: LOT, job: JOB }] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0]]
const [IDENTITY, OWN, OTHERS] = [EXAMINED, testId('7', 2), testId('7', 3)]
const BOUND: MatchBindingDto = { ...UNBOUND, part_pk: '144' }

const outcome = (revision: bigint, basis: MatchOutcomeDto['basis'] = { kind: 'clear' }) =>
  outcomeRecord(
    LOT,
    revision,
    basis,
    basis.kind === 'identify'
      ? IDENTIFY_MODES
      : decisionModes(basis.kind === 'decision' ? basis.decision : 'new_part', partCandidate()),
  )
const FIRST = outcome(1n)
const SECOND = outcome(2n)

/**
 * A lot whose Research a group is working on, sealed under the first outcome and one identity,
 * with no Images job yet.
 */
async function world({
  sealed = sealedMatchFor(FIRST, 'research', UNBOUND),
  turns = '1',
  attempt = 'running',
  pins = [IDENTITY],
  stale = [],
}: {
  sealed?: SealedMatchDto
  turns?: string
  attempt?: string
  pins?: string[]
  /** The proposals no longer current. */
  stale?: string[]
} = {}) {
  const fake = fakeLotWork({
    pins,
    sealed,
    turns,
    own: [OWN],
    routes: [
      // `selectFailingProposals`
      {
        match: /\$1::uuid.*\$2::uuid\[\]/s,
        reply: ([, ids]) =>
          (ids as string[]).filter((id) => stale.includes(id)).map((id) => ({ root: id, id })),
      },
    ],
  })
  fake.find('processing_attempt', { id: GROUP.attempt })[0]!.state = attempt
  const client = await fake.pool.connect()
  /** What each stage the new outcome wants still needs, for an identity with `amendments`. */
  const settle = async (
    next: MatchOutcomeDto,
    { amendments = [] as string[], base = IDENTITY, kept = false } = {},
  ) => {
    const identity: MatchIdentityDto = {
      kind: 'examine',
      proposal_id: base,
      ...(amendments.length ? { amendments } : {}),
    }
    // Match stores the lot's identity before it settles the lot's stages.
    const { identity_bytes } = storedMatch(LOT, identity)
    Object.assign(fake.find('processing_match', { lot_id: LOT })[0]!, { identity_bytes })
    const { existing, fresh } = await reconcileOutcomeStages(
      client,
      { id: BATCH, revision: '7' } as CaptureSnapshotDto,
      LOT,
      next,
      identity,
      kept,
    )
    return { existing, fresh }
  }
  const modes = () =>
    fake
      .told()
      .flatMap(({ lineage, changes }) =>
        changes.filter(({ kind }) => kind === 'match').map(({ to, mode }) => [lineage, to, mode]),
      )
  const state = () => fake.job(JOB)!.state
  return { ...fake, modes, settle, state }
}

describe('queue.service', () => {
  test('work already under the outcome goes on, and a stage with no job is queued', async () => {
    const { modes, settle, state } = await world()

    assert.deepEqual(await settle(FIRST), { existing: [], fresh: ['images'] })

    assert.strictEqual(state(), 'running')
    assert.deepEqual(modes(), [])
  })

  test('a session that has run is given a new outcome’s mode, not started again', async () => {
    const { modes, settle, state } = await world()

    assert.deepEqual(await settle(SECOND), { existing: [], fresh: ['images'] })

    assert.deepEqual(modes(), [[JOB, '2', SECOND.research]])
    assert.strictEqual(state(), 'running')
  })

  describe('work is queued afresh', () => {
    test('when its session never ran a turn', async () => {
      const { modes, settle } = await world({ turns: '0', attempt: 'queued' })

      assert.deepEqual((await settle(SECOND)).existing, ['research'])
      assert.deepEqual(modes(), [])
    })

    test('when the lot was bound to another Part', async () => {
      const { modes, settle } = await world({
        sealed: sealedMatchFor(FIRST, 'research', BOUND),
      })

      assert.deepEqual((await settle(SECOND)).existing, ['research'])
      assert.deepEqual(modes(), [])
    })

    test('when the identity gained an amendment the session did not publish', async () => {
      const { modes, settle } = await world()

      assert.deepEqual((await settle(SECOND, { amendments: [OWN] })).existing, [])
      assert.lengthOf(modes(), 1)
      assert.deepEqual((await settle(SECOND, { amendments: [OTHERS] })).existing, ['research'])
      assert.lengthOf(modes(), 1)
    })

    test('when Examine gave the lot another identity', async () => {
      const { modes, settle } = await world()

      assert.deepEqual((await settle(SECOND, { base: OTHERS })).existing, ['research'])
      assert.deepEqual(modes(), [])
    })

    test('when it was cancelled or failed, unless the same decision was kept', async () => {
      for (const ended of ['cancelled', 'failed'] as const) {
        const { job, leave, settle } = await world()
        leave(JOB, ended)
        job(JOB)!.state = ended

        assert.deepEqual((await settle(SECOND, { kept: true })).existing, [], ended)
        assert.deepEqual((await settle(SECOND)).existing, ['research'], ended)
      }
    })
  })

  describe('a stage the outcome skips', () => {
    const added = outcome(2n, { kind: 'decision', decision: 'add_stock' })

    test('ends, with the lot leaving its group finished', async () => {
      const { members, settle, state } = await world()

      assert.deepEqual(await settle(added), { existing: [], fresh: ['images'] })

      assert.strictEqual(state(), 'superseded')
      assert.deepEqual(members(), ['active', 'finished', 'active'])
    })

    test('ends while it still waits for a group', async () => {
      const { job, leave, settle, state } = await world()
      leave(JOB, 'released')
      Object.assign(job(JOB)!, {
        state: 'unclaimed',
        current_attempt_id: null,
        unclaimed_since: 'now',
      })

      await settle(added)

      assert.strictEqual(state(), 'superseded')
    })
  })

  test('Images waits unqueued while Research identifies the lot', async () => {
    const { modes, settle } = await world()
    const identify = outcome(2n, { kind: 'identify' })

    assert.deepEqual(await settle(identify), { existing: [], fresh: [] })
    assert.deepEqual(modes(), [[JOB, '2', identify.research]])
  })

  describe('when a search kept the decision', () => {
    test('a turn it interrupted is told to go on, once', async () => {
      const { modes, settle } = await world()

      await settle(FIRST, { kept: true })
      await settle(FIRST, { kept: true })

      assert.deepEqual(modes(), [[JOB, '1', FIRST.research]])
    })

    test('a lot that finished in its group is left as it is', async () => {
      const { finished, job, leave, modes, settle } = await world()
      finished.add(LOT)
      leave(JOB, 'finished')
      job(JOB)!.state = 'ready'

      assert.deepEqual((await settle(FIRST, { kept: true })).existing, [])
      assert.deepEqual(modes(), [])
    })

    test('a finished lot starts again once a stale amendment it began with has left', async () => {
      for (const [stale, amendments, existing] of [
        [[OTHERS], [], ['research']],
        [[OTHERS], [OTHERS], []],
        [[], [], []],
      ] as const) {
        const { finished, job, modes, settle } = await world({
          pins: [IDENTITY, OTHERS],
          stale: [...stale],
        })
        finished.add(LOT)
        job(JOB)!.state = 'ready'

        const settled = await settle(FIRST, { amendments: [...amendments], kept: true })
        assert.deepEqual(settled.existing, [...existing])
        assert.deepEqual(modes(), [])
      }
    })

    test('a turn whose lot has finished already is told nothing', async () => {
      const { finished, modes, settle } = await world()
      finished.add(LOT)

      assert.deepEqual((await settle(FIRST, { kept: true })).existing, [])
      assert.deepEqual(modes(), [])
    })
  })
})
