import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import { seedPhoto } from '#test/support/sessions.ts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import {
  researchJobs,
  requeue,
  waitedFor,
  type ResearchJob,
} from '#test/support/queued-research.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { sessionSlotsToSpare } from '#/agents/session/slots.service.ts'
import { transaction } from '#/db/database.ts'
import {
  claimLotGroups,
  lotClaimRuns,
  type LotClaimPacing,
  WORKER_CLAIM_PACING,
} from './lot-claim.service.ts'

useSystemClock()

describe('lot claim pacing', () => {
  const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

  const SLOT_TO_SPARE = () => Promise.resolve(1)

  /** A `/7` batch of three lots, each already claimed once for Research and Images. */
  async function threeLots(t: TestContext, lotsPerSession: { research: number; images: number }) {
    return formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      note: THREE_LOTS,
      lotsPerSession,
    })
  }

  async function jobNow(fixture: Fixture, batchId: string, job: ResearchJob) {
    const jobs = await researchJobs(fixture, batchId)
    return jobs.find((item) => item.id === job.id)!
  }

  function claim(fixture: Fixture, pacing: LotClaimPacing) {
    return claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), pacing)
  }

  async function saveConcurrency(
    fixture: Fixture,
    sessionConcurrency: number,
    lotsPerSession: { research: number; images: number },
  ) {
    const settings = await readAgentSettings(fixture.api.pool, fixture.config)
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: settings.revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: sessionConcurrency,
        lots_per_session: lotsPerSession,
      }),
    )
  }

  function spareSlots(fixture: Fixture) {
    return transaction(fixture.writer.pool, (client) => sessionSlotsToSpare(client, fixture.config))
  }

  test('a queue short of a full group waits until its newest lot has been still for the quiet period', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 5, images: 8 })
    const [first, second] = await researchJobs(fixture, batchId)
    await requeue(fixture, batchId, first)
    await requeue(fixture, batchId, second)
    // The deadlines the spec sets; the waits below only bracket them.
    assert.strictEqual(WORKER_CLAIM_PACING.quietMs, 20_000)
    assert.strictEqual(WORKER_CLAIM_PACING.maxWaitMs, 60_000)
    const pacing = { ...WORKER_CLAIM_PACING, slotsToSpare: SLOT_TO_SPARE }

    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, first)).state, 'unclaimed')

    // The older lot alone has waited long enough; the newer one still holds the group back.
    await waitedFor(fixture, first, 50_000)
    await waitedFor(fixture, second, 15_000)
    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, first)).state, 'unclaimed')
    assert.strictEqual((await jobNow(fixture, batchId, second)).state, 'unclaimed')

    await waitedFor(fixture, second, 25_000)
    assert.strictEqual(await claim(fixture, pacing), 1)
    const sealedFirst = await jobNow(fixture, batchId, first)
    const sealedSecond = await jobNow(fixture, batchId, second)
    assert.ok(sealedFirst.current_attempt_id)
    assert.strictEqual(sealedSecond.current_attempt_id, sealedFirst.current_attempt_id)
  })

  test('a lot requeued again and again holds the others back only until the oldest has waited 60 seconds', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 5, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { ...WORKER_CLAIM_PACING, slotsToSpare: SLOT_TO_SPARE }
    await requeue(fixture, batchId, first)
    await requeue(fixture, batchId, second)

    await requeue(fixture, batchId, third)
    await waitedFor(fixture, first, 50_000)
    await waitedFor(fixture, second, 30_000)
    await waitedFor(fixture, third, 30_000)
    // Queued again just now, the third restarts the quiet period while the others wait on.
    await requeue(fixture, batchId, third)
    assert.strictEqual(await claim(fixture, pacing), 0)

    await requeue(fixture, batchId, third)
    await waitedFor(fixture, first, 60_000)
    assert.strictEqual(await claim(fixture, pacing), 1)
    const sealed = await researchJobs(fixture, batchId)
    assert.ok(sealed[0].current_attempt_id)
    assert.deepEqual(
      sealed.map((job) => job.current_attempt_id),
      sealed.map(() => sealed[0].current_attempt_id),
    )
  })

  /** Links four ready photos with 24 kB notes to the lot: it fits one input, but three such lots don't. */
  async function addLongNotes(fixture: Fixture, batchId: string, lotId: string) {
    for (let count = 0; count < 4; count += 1) {
      const photo = await seedPhoto(fixture, batchId, { width: 10, height: 10 })
      await fixture.db.pool.query(
        `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
         VALUES($1,$2,$3,$4,true,1,$5)`,
        [randomUUID(), batchId, photo.evidence, lotId, fixture.identity.actor],
      )
      await fixture.db.pool.query(
        `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
         VALUES($1,$2,$3,1,$4,$5)`,
        [randomUUID(), batchId, photo.evidence, '袋'.repeat(8000), fixture.identity.actor],
      )
    }
  }

  test('lots whose media fits no one session wait for the quiet period, but no longer than 60 seconds', async (t) => {
    // A cap of three, so the count of lots alone never makes the claim wait.
    const { fixture, batchId } = await threeLots(t, { research: 3, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { ...WORKER_CLAIM_PACING, slotsToSpare: SLOT_TO_SPARE }
    for (const job of [first, second, third]) {
      await addLongNotes(fixture, batchId, job.subject_id)
      await requeue(fixture, batchId, job)
    }
    await waitedFor(fixture, first, 50_000)
    await waitedFor(fixture, second, 30_000)
    assert.strictEqual(await claim(fixture, pacing), 0)

    await requeue(fixture, batchId, third)
    await waitedFor(fixture, first, 60_000)
    assert.strictEqual(await claim(fixture, pacing), 1)
    assert.deepEqual(
      (await researchJobs(fixture, batchId)).map((job) => job.state),
      ['queued', 'unclaimed', 'unclaimed'],
    )
  })

  test('a queue holding a full group is sealed without waiting', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 2, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { quietMs: 600_000, maxWaitMs: 1_800_000, slotsToSpare: SLOT_TO_SPARE }

    // One lot is short of the cap of two, so it waits.
    await requeue(fixture, batchId, third)
    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, third)).state, 'unclaimed')

    // Three wait now: the oldest two fill a group at once, and the one left over waits on.
    await requeue(fixture, batchId, first)
    await requeue(fixture, batchId, second)
    assert.strictEqual(await claim(fixture, pacing), 1)
    const oldest = await jobNow(fixture, batchId, third)
    assert.ok(oldest.current_attempt_id)
    assert.strictEqual(
      (await jobNow(fixture, batchId, first)).current_attempt_id,
      oldest.current_attempt_id,
    )
    assert.strictEqual((await jobNow(fixture, batchId, second)).state, 'unclaimed')
  })

  test('lots that cannot share a session do not count towards a full group', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 2, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { quietMs: 600_000, maxWaitMs: 1_800_000, slotsToSpare: SLOT_TO_SPARE }

    // Two rows wait, as many as the cap, but the second's step text keeps it out of the first's group.
    await requeue(fixture, batchId, first)
    await requeue(fixture, batchId, second, 'Check the second source as well.')
    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, first)).state, 'unclaimed')
    assert.strictEqual((await jobNow(fixture, batchId, second)).state, 'unclaimed')

    // A lot that can share the first's session fills the group, and the odd one waits on.
    await requeue(fixture, batchId, third)
    assert.strictEqual(await claim(fixture, pacing), 1)
    const sealedFirst = await jobNow(fixture, batchId, first)
    assert.ok(sealedFirst.current_attempt_id)
    assert.strictEqual(
      (await jobNow(fixture, batchId, third)).current_attempt_id,
      sealedFirst.current_attempt_id,
    )
    assert.strictEqual((await jobNow(fixture, batchId, second)).state, 'unclaimed')
  })

  test('no group is sealed while no session queued now could take a slot', async (t) => {
    const lotsPerSession = { research: 1, images: 8 }
    const { fixture, batchId } = await threeLots(t, lotsPerSession)
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { quietMs: 0, maxWaitMs: 0, slotsToSpare: sessionSlotsToSpare }

    // Three one-lot Research sessions and one Images session wait, and no slot is held.
    await saveConcurrency(fixture, 8, lotsPerSession)
    assert.strictEqual(await spareSlots(fixture), 4)

    // Its own session is superseded, so three still wait for the three slots.
    await saveConcurrency(fixture, 3, lotsPerSession)
    await requeue(fixture, batchId, first)
    assert.strictEqual(await spareSlots(fixture), 0)
    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, first)).state, 'unclaimed')

    // A fourth slot leaves room for one more session, and sealing it uses that room.
    await saveConcurrency(fixture, 4, lotsPerSession)
    assert.strictEqual(await spareSlots(fixture), 1)
    assert.strictEqual(await claim(fixture, pacing), 1)
    assert.ok((await jobNow(fixture, batchId, first)).current_attempt_id)
    assert.strictEqual(await spareSlots(fixture), 0)

    // Two lots wait with room for one session: the older is sealed and the other waits on.
    await requeue(fixture, batchId, second)
    await requeue(fixture, batchId, third)
    await waitedFor(fixture, second, 5_000)
    await saveConcurrency(fixture, 3, lotsPerSession)
    assert.strictEqual(await spareSlots(fixture), 1)
    assert.strictEqual(await claim(fixture, pacing), 1)
    assert.ok((await jobNow(fixture, batchId, second)).current_attempt_id)
    assert.strictEqual((await jobNow(fixture, batchId, third)).state, 'unclaimed')
  })
})
