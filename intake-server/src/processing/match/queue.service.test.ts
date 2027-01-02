import type {
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchOutcomeDto,
  SealedMatchDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { HOLD_OVER } from '#/processing/identity-notices.service.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { EXAMINED, fakeLotWork } from '#test/support/fake-lot-work.ts'
import { partCandidate, storedMatch, UNBOUND } from '#test/support/match-results.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './outcome.ts'
import { reconcileOutcomeStages } from './queue.service.ts'

useSystemClock()

const [, { lot: LOT, job: JOB }] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0]]
const [IDENTITY, OTHERS] = [EXAMINED, testId('7', 3)]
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
/** What the session was sealed with, for a lot bound so. */
const sealedFor = (binding: MatchBindingDto): SealedMatchDto => ({
  ...sealedMatchFor(FIRST, 'research', binding),
  identity_revision: '1',
})

/**
 * A lot whose Research a group is working on, sealed under the first outcome and one identity,
 * with no Images job yet.
 */
async function world({
  sealed = sealedFor(UNBOUND),
  turns = '1',
  attempt = 'running',
}: {
  sealed?: SealedMatchDto
  turns?: string
  attempt?: string
} = {}) {
  const fake = fakeLotWork({
    sealed,
    turns,
    routes: [
      // `selectRequestBytes`: no search is kept here, so what the identity said isn't known
      {
        match: 'SELECT request_bytes FROM public.processing_match_search',
        reply: () => [],
      },
    ],
  })
  fake.find('processing_attempt', { id: GROUP.attempt })[0]!.state = attempt
  const client = await fake.pool.connect()
  /** What each stage the new outcome wants still needs, for an identity with `amendments`. */
  const settle = async (
    next: MatchOutcomeDto,
    { amendments = [] as string[], base = IDENTITY, kept = false, identityRevision = '1' } = {},
  ) => {
    const identity: MatchIdentityDto = {
      kind: 'examine',
      proposal_id: base,
      ...(amendments.length ? { amendments } : {}),
    }
    // Match stores the lot's identity before it settles the lot's stages.
    const { identity_bytes } = storedMatch(LOT, identity)
    Object.assign(fake.find('processing_match', { lot_id: LOT })[0]!, {
      identity_bytes,
      identity_revision: identityRevision,
    })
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

  test('so is one that never ran a turn', async () => {
    const { modes, settle } = await world({ turns: '0', attempt: 'queued' })

    assert.deepEqual((await settle(SECOND)).existing, [])
    assert.deepEqual(modes(), [[JOB, '2', SECOND.research]])
  })

  test('a session goes on whatever changed in the identity, and whoever changed it', async () => {
    for (const change of [{ amendments: [OTHERS] }, { base: OTHERS }]) {
      const { modes, settle } = await world()

      const settled = await settle(FIRST, { ...change, identityRevision: '2' })

      assert.deepEqual(settled.existing, [])
      assert.deepEqual(modes(), [[JOB, '1', FIRST.research]])
    }
  })

  test('the outputs to decide on come with the mode, once for each search', async () => {
    const { settle, told, undecided } = await world()
    undecided.set(LOT, [{ id: OTHERS, kind: 'research/1', reason: 'answer_received' }])

    await settle(SECOND)
    // The session has published another since, and the settlement is read again.
    undecided.delete(LOT)
    await settle(SECOND)

    const [item, ...more] = told()
    assert.deepEqual(more, [])
    assert.deepInclude(item!.changes, {
      kind: 'proposal',
      proposal_id: OTHERS,
      proposal_kind: 'research/1',
      state: 'stale',
      reason: 'answer_received',
    })
    assert.include(item!.reason, 'keep it with keep_output')
    assert.include(item!.reason, HOLD_OVER)
  })

  describe('work is queued afresh', () => {
    test('when the lot was bound to another Part', async () => {
      const { modes, settle } = await world({
        sealed: sealedFor(BOUND),
      })

      assert.deepEqual((await settle(SECOND)).existing, ['research'])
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

    test('a turn whose lot has finished already is told nothing', async () => {
      const { finished, modes, settle } = await world()
      finished.add(LOT)

      assert.deepEqual((await settle(FIRST, { kept: true })).existing, [])
      assert.deepEqual(modes(), [])
    })
  })
})
