import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { CaptureSnapshotDto, MediaEditDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { formedBatch, settleClear, type Fixture } from '#test/support/lot-pipeline.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  researchJobs,
  requeue,
  waitedFor,
  type ResearchJob,
} from '#test/support/queued-research.ts'
import { grantMedia } from '#/media/grants.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { claimLotGroups, lotClaimRuns, type LotClaimPacing } from './lot-claim.service.ts'

useSystemClock()

/** Retains the category and manufacturer a confirmed Part spec cites, as the pickers would. */
async function observeCatalogue(fixture: Fixture, batchId: string) {
  const observe = async (model: 'category' | 'company', pk: string, mapping: object) => {
    const id = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$5,now(),$7)`,
      [
        id,
        batchId,
        fixture.config.targetId,
        fixture.config.targetContextId,
        model,
        pk,
        { kind: model, ...mapping },
      ],
    )
    return { observation_id: id, target_context_id: fixture.config.targetContextId, model, pk }
  }
  return {
    category: await observe('category', '81', {}),
    company: await observe('company', '61', { manufacturer: true, supplier: false }),
  }
}

/**
 * A `/7` batch whose lots were each claimed once for Research. The two operator lots, `linked`,
 * share a draft Part whose attachment the test chooses and clears as Review's picker does; `other`
 * is one of Examine's lots, with no Part.
 */
async function sharedPartBatch(t: TestContext, research: number) {
  const batch = await formedBatch(t, {
    stageInputs: true,
    note: '16 MHz crystal',
    lotsPerSession: { research, images: 8 },
  })
  const { fixture, batchId } = batch

  async function edit(change: unknown) {
    const response = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: (await batch.read()).revision,
      change,
    })
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    return response.value as CaptureSnapshotDto
  }

  const [other] = await researchJobs(fixture, batchId)
  const refs = await observeCatalogue(fixture, batchId)
  const added = await edit({ kind: 'add_part', label: 'Shared Part' })
  const part = added.parts.find((item) => item.label === 'Shared Part')!
  const packets = added.lots.filter((lot) => lot.origin !== 'agent')
  assert.strictEqual(packets.length, 2)
  for (const lot of packets) {
    await edit({ kind: 'lot', id: lot.id, part_subject_id: part.id })
  }
  await edit({
    kind: 'part',
    id: part.id,
    choice: {
      mode: 'create',
      spec: {
        name: '1N4148W-7-F',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: null,
        tags: [],
      },
    },
  })
  // The confirmed MPN gives Match keys to search the operator's lots by, which queues them.
  await settleClear(fixture)

  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
  const photo = (await media.snapshot()).evidence[0].versions.find(
    (version) => version.kind === 'original',
  )!

  const packetIds = packets.map((lot) => lot.id)
  const linked = (await researchJobs(fixture, batchId)).filter((job) =>
    packetIds.includes(job.subject_id),
  )
  assert.strictEqual(linked.length, 2)

  function attach(mode: 'selected' | 'unset' | 'declined') {
    const change: MediaEditDto['change'] = {
      kind: 'select_attachment',
      subject_id: part.id,
      mode,
      version_id: mode === 'selected' ? photo.id : null,
      destination: 'part_attachment',
    }
    return media.applied(change)
  }

  async function processing() {
    const response = await fixture.http(`/batches/${batchId}/processing`)
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    return response.value as ProcessingSnapshotDto
  }

  return {
    fixture,
    batchId,
    linked,
    other,
    attach,
    processing,
    research: () => researchJobs(fixture, batchId),
    requeue: (job: ResearchJob) => requeue(fixture, batchId, job),
    claim: (pacing: LotClaimPacing) =>
      claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), pacing),
  }
}

describe('lot claim inputs', () => {
  test('a lot whose Part has a selected attachment waits with its reason while the others are claimed', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const logs = captureLogs(t)
    for (const job of [...batch.linked, batch.other]) {
      await batch.requeue(job)
    }
    await batch.attach('selected')

    assert.strictEqual(await batch.claim(UNPACED), 1)
    const claimed = new Map((await batch.research()).map((job) => [job.id, job]))
    assert.strictEqual(claimed.get(batch.other.id)?.state, 'queued')
    const shown = new Map((await batch.processing()).jobs.map((job) => [job.id, job]))
    for (const { id } of batch.linked) {
      assert.strictEqual(claimed.get(id)?.state, 'unclaimed')
      assert.strictEqual(shown.get(id)?.blocked_code, 'unsupported_processing_input')
    }
    assert.strictEqual(shown.get(batch.other.id)?.blocked_code, undefined)
    assert.deepEqual(
      logs.records.filter((record) => record.event === 'lot_claim_retrying'),
      [],
    )

    // Clearing the attachment is all it takes: the next pass claims both lots together.
    await batch.attach('unset')
    const cleared = await batch.processing()
    assert.ok(cleared.jobs.every((job) => job.blocked_code === undefined))
    assert.strictEqual(await batch.claim(UNPACED), 1)
    const after = new Map((await batch.research()).map((job) => [job.id, job]))
    const [first, second] = batch.linked.map(({ id }) => after.get(id)!)
    assert.ok(first.current_attempt_id)
    assert.strictEqual(second.current_attempt_id, first.current_attempt_id)
  })

  test('a lot held back by its attachment does not end the quiet period for the others', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    await batch.attach('selected')
    await batch.requeue(batch.linked[0])
    await waitedFor(batch.fixture, batch.linked[0], 3_600_000)
    await batch.requeue(batch.other)

    const paced = { ...UNPACED, quietMs: 600_000, maxWaitMs: 1_800_000 }
    assert.strictEqual(await batch.claim(paced), 0)
    const other = (await batch.research()).find((job) => job.id === batch.other.id)!
    assert.strictEqual(other.state, 'unclaimed')
  })

  const QUIET_MS = 20_000
  const MAX_WAIT_MS = 60_000
  const CAP = 3
  /** One case's budget on a loaded machine. */
  const RUN_MS = 45_000
  /** Its multiples fall seconds short of the quiet period and the bound, so a slow pass crosses neither. */
  const TICK_MS = 7_000

  const EVENT = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('requeue'), lot: fc.nat(2) }) },
    {
      weight: 3,
      arbitrary: fc.record({ kind: fc.constant('wait'), ticks: fc.integer({ min: 1, max: 4 }) }),
    },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('attach'), selected: fc.boolean() }) },
    {
      weight: 4,
      // `during` sends the attachment edit once the claim has locked the batch, so it lands
      // between the claim's choice of lots and its commit.
      arbitrary: fc.record({
        kind: fc.constant('claim'),
        during: fc.option(fc.boolean(), { nil: undefined }),
      }),
    },
  ) as fc.Arbitrary<
    | { kind: 'requeue'; lot: number }
    | { kind: 'wait'; ticks: number }
    | { kind: 'attach'; selected: boolean }
    | { kind: 'claim'; during?: boolean }
  >

  test(
    'random requeues, waits, attachment changes and claims keep every lot claimable',
    { timeout: runs('intake/lot-claim') * RUN_MS + 60_000 },
    async (t) => {
      const batch = await sharedPartBatch(t, CAP)
      const logs = captureLogs(t)
      const jobs = [...batch.linked, batch.other]
      const linkedIds = batch.linked.map((job) => job.id)

      await check(
        'intake/lot-claim',
        'attachments and pacing',
        [fc.array(EVENT, { minLength: 4, maxLength: 8 })],
        async (events) => {
          let selected = false
          const waited = new Map<string, number>()
          await batch.attach('unset')
          for (const job of jobs) {
            await batch.requeue(job)
            waited.set(job.id, 0)
          }

          const attach = async (next: boolean) => {
            await batch.attach(next ? 'selected' : 'unset')
          }

          for (const event of events) {
            if (event.kind === 'requeue') {
              await batch.requeue(jobs[event.lot])
              waited.set(jobs[event.lot].id, 0)
            } else if (event.kind === 'wait') {
              for (const [jobId, ms] of waited) {
                waited.set(jobId, ms + event.ticks * TICK_MS)
              }
            } else if (event.kind === 'attach') {
              await attach(event.selected)
              selected = event.selected
            } else {
              await claimAndCheck(event.during)
            }
            if (event.kind === 'attach' || event.kind === 'claim') {
              await checkRead()
            }
          }

          // Whatever came before, with a lot just queued again: a pass takes no lot the attachment
          // holds, one after it is cleared takes both, and a lone lot past the bound is taken too.
          const drain = async (attached: boolean, overdue: readonly ResearchJob[]) => {
            await attach(attached)
            selected = attached
            await batch.requeue(batch.other)
            waited.set(batch.other.id, 0)
            for (const job of overdue) {
              await batch.requeue(job)
              waited.set(job.id, MAX_WAIT_MS)
            }
            await claimAndCheck(undefined)
            await checkRead()
          }
          await drain(true, batch.linked)
          await drain(false, batch.linked)
          await drain(false, batch.linked.slice(0, 1))
          assert.ok(!linkedIds.some((id) => waited.has(id)))

          async function claimAndCheck(during: boolean | undefined) {
            for (const job of jobs) {
              const ms = waited.get(job.id)
              if (ms !== undefined) {
                await waitedFor(batch.fixture, job, ms)
              }
            }
            let landing: Promise<void> | undefined
            await batch.claim({
              quietMs: QUIET_MS,
              maxWaitMs: MAX_WAIT_MS,
              slotsToSpare: () => {
                if (during !== undefined) {
                  landing ??= attach(during)
                }
                return Promise.resolve(1)
              },
            })
            await landing
            if (landing) {
              // A second group's round can follow the edit, so only what holds either way is checked.
              const either = during === selected ? selected : undefined
              await checkClaim(either)
              selected = during!
            } else {
              await checkClaim(selected)
            }
          }

          /** `attached` is undefined when the attachment changed while the pass ran. */
          async function checkClaim(attached: boolean | undefined) {
            const now = new Map((await batch.research()).map((job) => [job.id, job]))
            const recent = [...waited.values()].some((ms) => ms < QUIET_MS)
            const groups = new Map<string, string[]>()
            for (const jobId of [...waited.keys()]) {
              const job = now.get(jobId)!
              const linked = linkedIds.includes(jobId)
              if (job.state === 'unclaimed') {
                const free = !linked || attached === false
                assert.ok(
                  !free || waited.get(jobId)! < MAX_WAIT_MS,
                  `${jobId} waited past the bound`,
                )
                continue
              }
              assert.strictEqual(job.state, 'queued', `${jobId} left the queue without a session`)
              assert.ok(!linked || attached !== true, `${jobId} was sealed with an attachment`)
              const members = groups.get(job.current_attempt_id!) ?? []
              groups.set(job.current_attempt_id!, [...members, jobId])
            }
            for (const members of groups.values()) {
              const oldest = Math.max(...members.map((jobId) => waited.get(jobId)!))
              assert.ok(
                !recent || members.length === CAP || oldest >= MAX_WAIT_MS,
                'a group short of the cap was sealed inside the quiet period',
              )
            }
            for (const jobId of [...groups.values()].flat()) {
              waited.delete(jobId)
            }
          }

          async function checkRead() {
            const shown = new Map((await batch.processing()).jobs.map((job) => [job.id, job]))
            for (const { id: jobId } of jobs) {
              const held = waited.has(jobId) && selected && linkedIds.includes(jobId)
              assert.strictEqual(
                shown.get(jobId)?.blocked_code,
                held ? 'unsupported_processing_input' : undefined,
              )
              assert.strictEqual(shown.get(jobId)?.state === 'unclaimed', waited.has(jobId))
            }
          }

          assert.deepEqual(
            logs.records.filter((record) => record.event === 'lot_claim_retrying'),
            [],
          )
        },
      )
    },
  )
})
