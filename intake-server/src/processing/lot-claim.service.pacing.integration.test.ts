import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { sessionSlotsToSpare } from '#/agents/session/slots.service.ts'
import { transaction } from '#/db/database.ts'
import { queueLotWork } from './lot-work.service.ts'
import { claimLotGroups, lotClaimRuns, type LotClaimPacing } from './lot-claim.service.ts'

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

  async function researchJobs(fixture: Fixture, batchId: string) {
    const rows = await fixture.db.pool.query<{
      id: string
      subject_id: string
      state: string
      current_attempt_id: string | null
    }>(
      `SELECT id, subject_id, state, current_attempt_id FROM processing_job
       WHERE batch_id=$1 AND stage='research' ORDER BY id`,
      [batchId],
    )
    return rows.rows
  }

  type Job = Awaited<ReturnType<typeof researchJobs>>[number]

  async function jobNow(fixture: Fixture, batchId: string, job: Job) {
    const jobs = await researchJobs(fixture, batchId)
    return jobs.find((item) => item.id === job.id)!
  }

  /** Queues a lot's Research again, as Match or Start does. */
  async function requeue(fixture: Fixture, batchId: string, job: Job, stepText?: string) {
    await transaction(fixture.api.pool, (client) =>
      queueLotWork(
        client,
        fixture.config,
        batchId,
        { id: job.id, subject_id: job.subject_id, stage: 'research' },
        { requeue: true, ...(stepText === undefined ? {} : { step: { kept: stepText } }) },
      ),
    )
  }

  /** Moves the time a job joined the queue into the past. */
  async function waitedFor(fixture: Fixture, job: Job, ms: number) {
    const moved = await fixture.db.pool.query(
      `UPDATE processing_job SET unclaimed_since = now() - $2::double precision * interval '1 millisecond'
       WHERE id=$1 AND state='unclaimed'`,
      [job.id, ms],
    )
    assert.strictEqual(moved.rowCount, 1)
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
    const pacing = { quietMs: 20_000, slotsToSpare: SLOT_TO_SPARE }

    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, first)).state, 'unclaimed')

    // The older lot alone has waited long enough; the newer one still holds the group back.
    await waitedFor(fixture, first, 60_000)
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

  test('a queue holding a full group is sealed without waiting', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 2, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { quietMs: 600_000, slotsToSpare: SLOT_TO_SPARE }

    // One lot is short of the cap of two, so it waits.
    await requeue(fixture, batchId, third)
    assert.strictEqual(await claim(fixture, pacing), 0)
    assert.strictEqual((await jobNow(fixture, batchId, third)).state, 'unclaimed')

    // Three wait now: the oldest two fill a group at once, and the one left over waits on.
    await requeue(fixture, batchId, first)
    await requeue(fixture, batchId, second)
    assert.strictEqual(await claim(fixture, pacing), 1)
    const sealed = (await researchJobs(fixture, batchId)).filter((job) => job.state !== 'unclaimed')
    assert.strictEqual(sealed.length, 2)
    assert.ok(sealed[0].current_attempt_id)
    assert.strictEqual(sealed[1].current_attempt_id, sealed[0].current_attempt_id)
  })

  test('lots that cannot share a session do not count towards a full group', async (t) => {
    const { fixture, batchId } = await threeLots(t, { research: 2, images: 8 })
    const [first, second, third] = await researchJobs(fixture, batchId)
    const pacing = { quietMs: 600_000, slotsToSpare: SLOT_TO_SPARE }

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
    const pacing = { quietMs: 0, slotsToSpare: sessionSlotsToSpare }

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
