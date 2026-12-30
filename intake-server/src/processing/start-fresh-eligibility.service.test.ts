import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim, longestAlone, notedPhotos } from '#test/support/fake-lot-claim.ts'
import { decisionModes, outcomeRecord } from './match/outcome.ts'
import { partCandidate } from '#test/support/match-results.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import {
  replaceableSession,
  startFreshEligibility,
  subjectRetired,
} from './start-fresh-eligibility.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0]]
const PROPOSAL = testId('7', 1)

/** Three lots waiting for a group, with what Start fresh says of the first two. */
function world(batch?: Parameters<typeof fakeLotClaim>[0]) {
  const held: string[] = []
  const fake = fakeLotClaim({
    ...batch,
    routes: [
      // `selectCurrentJobs`
      {
        match: 'SELECT j.id, j.batch_id, j.subject_id, j.stage, j.retry_match, s.session_state',
        reply: ([ids]) =>
          (ids as string[]).map((id) => {
            const job = fake.job(id)!
            const attempt_id = job.current_attempt_id
            const [member] = fake.find('processing_attempt_lot', { job_id: id, attempt_id })
            const [input] = member ? fake.find('processing_input', { id: member.input_id }) : []
            return {
              ...job,
              batch_id: BATCH,
              job_state: job.state,
              attempt_id,
              session_state: fake.find('agent_session', { attempt_id })[0]?.session_state ?? null,
              grouped: member !== undefined,
              membership_state: member?.state ?? null,
              manifest_bytes: input?.manifest_bytes ?? null,
              manifest_digest: input?.manifest_digest ?? null,
            }
          }),
      },
      // `selectJobsHoldingSlots`
      { match: 'SELECT DISTINCT a.job_id', reply: () => held.map((job_id) => ({ job_id })) },
    ],
  })
  const eligibility = async () => {
    const found = await startFreshEligibility(await fake.pool.connect(), fake.config, [
      FIRST.job,
      SECOND.job,
    ])
    return [FIRST, SECOND].map(({ job }) => {
      const result = found.get(job)!
      return result.allowed ? 'allowed' : result.reason
    })
  }
  /** The first lot's work failed before any session took it. */
  const failUnclaimed = () =>
    Object.assign(fake.job(FIRST.job)!, { state: 'failed', unclaimed_since: null })
  return { ...fake, eligibility, failUnclaimed, held }
}

describe('start-fresh-eligibility.service', () => {
  test('a session that ended or cannot go on may be replaced', () => {
    for (const session of [
      'cancelled',
      'failed',
      'interrupted',
      'resume_unavailable',
      'waiting_for_login',
    ]) {
      assert.isTrue(replaceableSession(false, null, session), session)
    }
    for (const session of ['running', 'waiting_for_input', 'complete', null]) {
      assert.isFalse(replaceableSession(false, null, session), String(session))
    }
  })

  test("a grouped lot goes by its own membership, whatever its group's session does", () => {
    for (const membership of ['active', 'cancelled', 'failed']) {
      assert.isTrue(replaceableSession(true, membership, 'running'), membership)
    }
    for (const membership of ['complete', 'moved', null]) {
      assert.isFalse(replaceableSession(true, membership, 'failed'), String(membership))
    }
  })

  test('a lot its group finished may start again only once that session failed', () => {
    assert.isTrue(replaceableSession(true, 'finished', 'failed'))
    assert.isFalse(replaceableSession(true, 'finished', 'running'))
    assert.isFalse(replaceableSession(true, 'finished', 'complete'))
  })

  test('only a lot can be retired; a batch job has none', () => {
    const snapshot = {
      lots: [{ id: 'live' }, { id: 'retired', retired: true }],
    } as unknown as CaptureSnapshotDto

    assert.isTrue(subjectRetired(snapshot, 'retired'))
    assert.isFalse(subjectRetired(snapshot, 'live'))
    assert.isFalse(subjectRetired(snapshot, null))
  })

  test('a claimed lot may start again unless its own Match or identity holds it', async () => {
    const { claim, eligibility, examine, held, searchAgain, state } = world()
    examine(FIRST.lot, PROPOSAL)
    await claim()
    assert.deepEqual(await eligibility(), ['allowed', 'allowed'])

    state.stale = [PROPOSAL]
    searchAgain(SECOND.lot, {})
    assert.deepEqual(await eligibility(), ['identity_waiting', 'match_waiting'])

    held.push(FIRST.job)
    assert.deepEqual(await eligibility(), ['session_reap_pending', 'match_waiting'])
  })

  test('a lot that stopped before reading a new outcome starts again under it, unless it skips the stage', async () => {
    const { claim, conclude, eligibility, examine } = world()
    examine(FIRST.lot, PROPOSAL)
    await claim()
    const decide = (revision: bigint, decision: 'new_part' | 'add_stock') =>
      conclude(
        outcomeRecord(
          FIRST.lot,
          revision,
          { kind: 'decision', decision },
          decisionModes(decision, partCandidate()),
        ),
      )

    decide(2n, 'new_part')
    assert.strictEqual((await eligibility())[0], 'allowed')

    decide(3n, 'add_stock')
    assert.strictEqual((await eligibility())[0], 'match_waiting')
  })

  test('work that failed before a session took it waits for the same things', async () => {
    const { eligibility, examine, failUnclaimed, searchAgain, state } = world()
    examine(FIRST.lot, PROPOSAL)
    failUnclaimed()
    // The second lot still waits for its first session.
    assert.deepEqual(await eligibility(), ['allowed', 'session_not_replaceable'])

    state.stale = [PROPOSAL]
    assert.strictEqual((await eligibility())[0], 'identity_waiting')

    searchAgain(FIRST.lot, {})
    assert.strictEqual((await eligibility())[0], 'match_waiting')
  })

  test('a lot its next claim would fail for its size may not start again', async () => {
    const longest = await longestAlone()
    // Finished by a session that then failed, never finished by one, and never taken by one.
    for (const ended of ['finished', 'failed', undefined]) {
      const photos = notedPhotos(FIRST.lot, 10, longest)
      const { claim, eligibility, failUnclaimed, find, job } = world({ cap: 1, batch: { photos } })
      if (ended) {
        await claim()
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
      assert.strictEqual((await eligibility())[0], 'allowed', ended)

      photos[0]!.note += 'n'

      assert.strictEqual((await eligibility())[0], 'processing_input_capacity', ended)
    }
  })

  test('nothing starts again for a retired lot or an archived batch', async () => {
    const retired = world({ batch: { retiredLots: [FIRST.lot] } })
    retired.failUnclaimed()
    assert.strictEqual((await retired.eligibility())[0], 'subject_retired')

    const archived = world({ batch: { archived: true } })
    archived.failUnclaimed()
    assert.strictEqual((await archived.eligibility())[0], 'batch_archived')
  })
})
