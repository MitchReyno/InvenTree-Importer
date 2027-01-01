import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { runs } from '@invimport/test-kit'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { check, fc } from '@invimport/test-kit/sequence'
import {
  READ_LEVEL_HEADER,
  type CaptureSnapshotDto,
  type MediaEditDto,
  type StartFreshRefusal,
} from '@invimport/contracts'
import { forReadLevel } from '#/api/read-level.ts'
import { olderBuildIssues } from '#test/support/read-level-zero.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { formedBatch, settleClear, type Fixture } from '#test/support/lot-pipeline.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { backendPid, observeAnyBlocked } from '#test/support/pg-locks.ts'
import {
  claimPass,
  researchJobs,
  stageJobs,
  requeue,
  seedNotedPhotos,
  waitedFor,
  type ResearchJob,
} from '#test/support/queued-research.ts'
import { grantMedia } from '#/media/grants.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { readSessionHistory } from '#/agents/tools/history.service.ts'
import { MAX_PROCESSING_INPUT_BYTES } from './limits.ts'
import { decodeSessionInput } from './session-input.ts'
import type { LotClaimPacing } from './lot-claim.service.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import { edit, processingOf } from '#test/support/batch-routes.ts'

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
 * Links the operator's lots to a new draft Part with a confirmed MPN, which gives Match keys to
 * search them by, and settles the searches, which queues the lots. Returns the Part's ID.
 */
async function confirmSharedPart(fixture: Fixture, batchId: string, lotIds: readonly string[]) {
  const refs = await observeCatalogue(fixture, batchId)
  const added = await edit(fixture, batchId, { kind: 'add_part', label: 'Shared Part' })
  const partId = added.parts.find((item) => item.label === 'Shared Part')!.id
  for (const id of lotIds) {
    await edit(fixture, batchId, { kind: 'lot', id, part_subject_id: partId })
  }
  await edit(fixture, batchId, {
    kind: 'part',
    id: partId,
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
  await settleClear(fixture)
  return partId
}

/**
 * A batch whose lots were each claimed once for Research. The two operator lots, `linked`,
 * share a draft Part whose attachment the test chooses and clears as Review's picker does; `other`
 * is one of Examine's lots, with no Part.
 */
async function sharedPartBatch(t: TestContext, research: number) {
  const own = ownedResources(t)
  const batch = await formedBatch(
    { after: own },
    {
      note: '16 MHz crystal',
      lotsPerSession: { research, images: 8 },
    },
  )
  const { fixture, batchId } = batch

  const [other] = await researchJobs(fixture, batchId)
  const packets = (await batch.read()).lots.filter((lot) => lot.origin !== 'agent')
  assert.strictEqual(packets.length, 2)
  const packetIds = packets.map((lot) => lot.id)
  const partId = await confirmSharedPart(fixture, batchId, packetIds)

  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
  const photo = (await media.snapshot()).evidence[0].versions.find(
    (version) => version.kind === 'original',
  )!

  const linked = (await researchJobs(fixture, batchId)).filter((job) =>
    packetIds.includes(job.subject_id),
  )
  assert.strictEqual(linked.length, 2)

  function attach(mode: 'selected' | 'unset' | 'declined') {
    const change: MediaEditDto['change'] = {
      kind: 'select_attachment',
      subject_id: partId,
      mode,
      version_id: mode === 'selected' ? photo.id : null,
      destination: 'part_attachment',
    }
    return media.applied(change)
  }

  /**
   * A claim pass with an attachment edit sent once it has locked the batch, and held open until
   * PostgreSQL reports the edit waiting. Returns whether the pass got far enough to send it.
   */
  async function claimDuring(pacing: LotClaimPacing, mode: 'selected' | 'unset') {
    let landing: Promise<unknown> | undefined
    try {
      await claimPass(fixture, {
        ...pacing,
        slotsToSpare: async (client, config) => {
          if (!landing) {
            // Owned, so a test that times out joins the edit before its database goes.
            landing = ownedTask(own, () => attach(mode))
            await observeAnyBlocked(fixture.db.pool, await backendPid(client))
          }
          return pacing.slotsToSpare(client, config)
        },
      })
    } finally {
      await Promise.allSettled([landing])
    }
    await landing
    return landing !== undefined
  }

  return {
    fixture,
    batchId,
    linked,
    other,
    attach,
    processing: () => processingOf(fixture, batchId),
    research: () => researchJobs(fixture, batchId),
    requeue: (job: ResearchJob) => requeue(fixture, batchId, job),
    claim: (pacing: LotClaimPacing) => claimPass(fixture, pacing),
    claimDuring,
  }
}

/** Every read of the lot's session says why it can't start fresh, and the command refuses the same way. */
async function refusesStartFresh(
  { fixture, batchId }: { fixture: Fixture; batchId: string },
  job: ResearchJob,
  reason: StartFreshRefusal,
) {
  const refusal = { allowed: false, reason }
  const shown = (await processingOf(fixture, batchId)).jobs.find((row) => row.id === job.id)!
  assert.deepEqual(shown.start_fresh, refusal)
  const history = await readSessionHistory(fixture.api.pool, fixture.config, batchId, job.id)
  assert.deepEqual(history.session.start_fresh, refusal)
  const capture = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  await expect(
    replaceSession(fixture.api.pool, fixture.config, batchId, job.id, randomUUID(), {
      expected_capture_revision: capture.revision,
      expected_revision: shown.revision,
      attempt_id: shown.attempt_id!,
    }),
  ).rejects.toMatchObject({ code: reason })
}

describe('lot claim inputs', () => {
  test('a lot whose Part has a selected attachment waits with its reason while the others are claimed', async (t) => {
    const batch = await sharedPartBatch(t, 5)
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

  test('a lot with both stages waiting shows its reason on each, and each is claimed once it is cleared', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const { fixture, batchId } = batch
    const [lot] = batch.linked
    const images = await stageJobs(fixture, batchId, 'images')
    const waiting = [lot, images.find((job) => job.subject_id === lot.subject_id)!]
    for (const job of waiting) {
      await requeue(fixture, batchId, job)
    }
    const shown = async () => {
      const { jobs } = await batch.processing()
      return waiting.map(({ id }) => {
        const job = jobs.find((row) => row.id === id)!
        return [job.state, job.blocked_code]
      })
    }

    await batch.attach('selected')
    assert.strictEqual(await batch.claim(UNPACED), 0)
    assert.deepEqual(await shown(), [
      ['unclaimed', 'unsupported_processing_input'],
      ['unclaimed', 'unsupported_processing_input'],
    ])
    await batch.attach('unset')
    assert.deepEqual(await shown(), [
      ['unclaimed', undefined],
      ['unclaimed', undefined],
    ])
    assert.strictEqual(await batch.claim(UNPACED), 2)
    assert.deepEqual(await shown(), [
      ['queued', undefined],
      ['queued', undefined],
    ])
  })

  test('a lot whose photo notes alone pass the input limit fails, and the others are claimed', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const { fixture, batchId, other } = batch
    // 29 notes of 8,000 characters: under the 256 KiB of one media scope, over the 240 KiB of an input.
    await seedNotedPhotos(fixture, batchId, other.subject_id, { count: 29, text: 'n'.repeat(8000) })
    const stages = ['research', 'images'] as const
    for (const stage of stages) {
      for (const job of await stageJobs(fixture, batchId, stage)) {
        await batch.requeue(job)
      }
    }

    // A group for each stage.
    assert.strictEqual(await batch.claim(UNPACED), 2)
    for (const stage of stages) {
      const jobs = await stageJobs(fixture, batchId, stage)
      const states = new Map(jobs.map((job) => [job.subject_id, job.state]))
      assert.strictEqual(states.get(other.subject_id), 'failed')
      for (const { subject_id } of batch.linked) {
        assert.strictEqual(states.get(subject_id), 'queued')
      }
    }
    const shown = (await batch.processing()).jobs.filter(
      (job) => job.subject_id === other.subject_id,
    )
    assert.deepEqual(
      shown.map((job) => [job.stage, job.state, job.blocked_code, job.attempt_id]),
      stages.toSorted().map((stage) => [stage, 'failed', 'media_input_capacity', undefined]),
    )
  })

  test('a lot that fails its first wait for its size is listed with the reason, and Start takes it once it fits', async (t) => {
    let photos: string[] = []
    const { fixture, batchId } = await formedBatch(t, {
      note: '16 MHz crystal',
      beforeMatch: async (formed, id) => {
        const capture = (await formed.http(`/batches/${id}`)).value as CaptureSnapshotDto
        const found = capture.lots.find((lot) => lot.origin === 'agent')!
        photos = await seedNotedPhotos(formed, id, found.id, { count: 29, text: 'n'.repeat(8000) })
      },
    })
    const capture = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const lot = capture.lots.find((candidate) => candidate.origin === 'agent')!
    const shown = async () =>
      (await processingOf(fixture, batchId)).jobs
        .filter((job) => job.subject_id === lot.id && job.stage === 'research')
        .map((job) => [job.state, job.blocked_code])
    const { rows } = await fixture.db.pool.query(
      'SELECT 1 FROM processing_attempt_lot m JOIN processing_job j ON j.id=m.job_id WHERE j.subject_id=$1',
      [lot.id],
    )
    assert.lengthOf(rows, 0, 'a session took the lot')
    assert.deepEqual(await shown(), [['failed', 'media_input_capacity']])

    await fixture.db.pool.query(
      `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
       SELECT gen_random_uuid(), $1, id, 2, 'Bench.', $2 FROM unnest($3::uuid[]) id`,
      [batchId, fixture.identity.actor, photos],
    )
    const started = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: capture.revision,
      subject_ids: [lot.id],
      stages: ['research'],
    })
    assert.strictEqual(started.status, 202, JSON.stringify(started.value))
    await claimPass(fixture, UNPACED)
    assert.deepEqual(await shown(), [['queued', undefined]])
  })

  test('a lot whose input fits alone but not with its group’s lot IDs gets a session of its own', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const { fixture, batchId, linked, other } = batch
    const attemptOf = async (job: ResearchJob) =>
      (await batch.research()).find((row) => row.id === job.id)!.current_attempt_id
    const inputOf = async (job: ResearchJob) => {
      const { rows } = await fixture.db.pool.query<{ bytes: Buffer; digest: Buffer }>(
        `SELECT i.manifest_bytes AS bytes, i.manifest_digest AS digest FROM processing_input i
         JOIN processing_attempt_lot m ON m.input_id=i.id WHERE m.attempt_id=$1 AND m.job_id=$2`,
        [await attemptOf(job), job.id],
      )
      return rows[0]
    }
    const inputSize = async () => (await inputOf(other)).bytes.length
    const groupOf = async (job: ResearchJob) => {
      const { bytes, digest } = await inputOf(job)
      const input = decodeSessionInput(bytes, digest)
      return 'group' in input ? input.group?.lot_ids : undefined
    }
    await seedNotedPhotos(fixture, batchId, other.subject_id, { count: 14, text: 'n'.repeat(8000) })
    const [last] = await seedNotedPhotos(fixture, batchId, other.subject_id, {
      count: 1,
      text: 'n',
    })
    await batch.requeue(other)
    assert.strictEqual(await batch.claim(UNPACED), 1)
    // The input holds a note twice.
    const longer = Math.floor((MAX_PROCESSING_INPUT_BYTES - (await inputSize())) / 2)
    const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
    await media.applied({
      kind: 'evidence_note',
      evidence_id: last,
      text: 'n'.repeat(1 + longer),
    })
    for (const job of [...linked, other]) {
      await batch.requeue(job)
    }

    assert.strictEqual(await batch.claim(UNPACED), 2)

    const [first, second] = await Promise.all(linked.map(attemptOf))
    assert.ok(first)
    assert.strictEqual(second, first)
    assert.notStrictEqual(await attemptOf(other), first)
    // Each input names the lots it ended up with, not those first tried.
    const pair = linked.map((job) => job.subject_id)
    assert.deepEqual(await Promise.all([...linked, other].map(groupOf)), [
      pair,
      pair,
      [other.subject_id],
    ])
    // Two more lot IDs would have been over.
    assert.isAbove(await inputSize(), MAX_PROCESSING_INPUT_BYTES - 2 * linked[0].subject_id.length)
  })

  test('an edit made while a claim fails a lot lands after the failure, not between the two', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const { fixture, batchId } = batch
    const [lot] = batch.linked
    await seedNotedPhotos(fixture, batchId, lot.subject_id, { count: 29, text: 'n'.repeat(8000) })
    await batch.requeue(lot)

    // The lot fails on the inputs the claim read, so the attachment must not be saved by then.
    assert.ok(await batch.claimDuring(UNPACED, 'selected'))
    const failed = (await batch.research()).find((job) => job.id === lot.id)
    assert.strictEqual(failed?.state, 'failed')
    const events = await fixture.db.pool.query<{ kind: string }>(
      `SELECT e.kind FROM ui_event e JOIN capture_batch b ON b.stream_id=e.stream_id
       WHERE b.id=$1 ORDER BY e.sequence DESC LIMIT 2`,
      [batchId],
    )
    assert.deepEqual(events.rows.map((row) => row.kind).reverse(), [
      'processing_changed',
      'media_changed',
    ])
  })

  test('an attachment changed while the claim runs waits for it, and counts from the next group', async (t) => {
    const batch = await sharedPartBatch(t, 5)
    const all = [...batch.linked, batch.other]
    const attempts = async (jobs: readonly ResearchJob[]) => {
      const now = new Map((await batch.research()).map((job) => [job.id, job.current_attempt_id]))
      return jobs.map((job) => now.get(job.id))
    }

    // Chosen too late to hold the lots: the group was sealed without it.
    for (const job of all) {
      await batch.requeue(job)
    }
    assert.ok(await batch.claimDuring(UNPACED, 'selected'))
    const sealed = await attempts(all)
    assert.ok(sealed[0])
    assert.strictEqual(new Set(sealed).size, 1)

    // Cleared too late for the first group, which leaves the linked lots to a later one.
    for (const job of all) {
      await batch.requeue(job)
    }
    assert.ok(await batch.claimDuring(UNPACED, 'unset'))
    await batch.claim(UNPACED)
    const [first, second, other] = await attempts(all)
    assert.ok(first && other)
    assert.strictEqual(second, first)
    assert.notStrictEqual(other, first)
  })

  /**
   * A batch with no note anywhere, so a session would start from photos alone: two operator lots of
   * one Part, each claimed once for Research, the first with `photos` photos and the second with one.
   */
  async function photoOnlyBatch(t: TestContext, photos: number) {
    const { fixture } = await formedBatch(t, {
      note: '16 MHz crystal',
      lotsPerSession: { research: 5, images: 8 },
    })
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const created = await fixture.http('/batches', { title: 'Bare', note: '' })
    assert.strictEqual(created.status, 201, JSON.stringify(created.value))
    const batchId = (created.value as CaptureSnapshotDto).id
    const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
    /** A photo linked before the test's first edit, without an edit for each of up to 64. */
    const linkedPhoto = async (lotId: string) => {
      const photo = await seedPhoto(fixture, batchId, { width: 10, height: 10 })
      await fixture.db.pool.query(
        `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
         VALUES($1,$2,$3,$4,true,1,$5)`,
        [randomUUID(), batchId, photo.evidence, lotId, fixture.identity.actor],
      )
      return photo
    }
    const addPhoto = async (lotId: string) => {
      const photo = await seedPhoto(fixture, batchId, { width: 10, height: 10 })
      await media.applied({
        kind: 'link',
        evidence_id: photo.evidence,
        subject_id: lotId,
        linked: true,
      })
      return photo
    }
    const lotIds: string[] = []
    for (const label of ['First', 'Second']) {
      const change = { kind: 'add_lot', label, note: '', part_subject_id: null }
      const { lots } = await edit(fixture, batchId, change)
      lotIds.push(lots.find((lot) => lot.label === label)!.id)
    }
    const [first, second] = lotIds
    const firstPhoto = await linkedPhoto(first)
    for (let count = 1; count < photos; count += 1) {
      await linkedPhoto(first)
    }
    const secondPhoto = await linkedPhoto(second)
    const partId = await confirmSharedPart(fixture, batchId, lotIds)
    /** Each lot's Research and Images jobs, the first lot's before the second's. */
    const lotJobs = async () => {
      const research = await researchJobs(fixture, batchId)
      const images = await stageJobs(fixture, batchId, 'images')
      return lotIds.map((lotId) =>
        [research, images].map((jobs) => jobs.find((job) => job.subject_id === lotId)!),
      )
    }
    const requeueBoth = async () => {
      for (const job of (await lotJobs()).flat()) {
        await requeue(fixture, batchId, job)
      }
    }
    await requeueBoth()

    /** What a lot's two stages share; a lot whose stages differ fails the test. */
    const same = <T>([research, images]: T[]) => {
      assert.strictEqual(images, research)
      return research
    }
    const states = async () => (await lotJobs()).map((jobs) => same(jobs.map((job) => job.state)))
    const blockers = async () => {
      const { jobs } = await processingOf(fixture, batchId)
      return (await lotJobs()).map((own) =>
        same(own.map(({ id }) => jobs.find((job) => job.id === id)!.blocked_code)),
      )
    }

    return {
      fixture,
      batchId,
      partId,
      first,
      firstPhoto,
      secondPhoto,
      media,
      addPhoto,
      requeueBoth,
      states,
      blockers,
      claim: () => claimPass(fixture, UNPACED),
    }
  }

  // Each count of sealed groups below covers both stages.
  test('a lot whose only photo is removed after it is queued waits with its reason until it has another', async (t) => {
    const batch = await photoOnlyBatch(t, 1)
    await batch.media.applied({ kind: 'remove', evidence_ids: [batch.firstPhoto.evidence] })

    assert.strictEqual(await batch.claim(), 2)
    assert.deepEqual(await batch.states(), ['unclaimed', 'queued'])
    assert.deepEqual(await batch.blockers(), ['retained_evidence_required', undefined])
    // A tab from before the reason existed still reads the batch, without it.
    const read = await processingOf(batch.fixture, batch.batchId)
    assert.isNotEmpty(olderBuildIssues('ProcessingSnapshot', read, 5))
    const older = forReadLevel({ [READ_LEVEL_HEADER]: '5' }, read)
    assert.deepEqual(olderBuildIssues('ProcessingSnapshot', older, 5), [])

    await batch.addPhoto(batch.first)
    assert.strictEqual(await batch.claim(), 2)
    assert.deepEqual(await batch.states(), ['queued', 'queued'])
  })

  test('Start fresh is refused for a claimed lot whose inputs no session can take now', async (t) => {
    const attached = await sharedPartBatch(t, 5)
    await attached.attach('selected')
    await refusesStartFresh(attached, attached.linked[0], 'unsupported_processing_input')

    const bare = await photoOnlyBatch(t, 1)
    assert.strictEqual(await bare.claim(), 2)
    await bare.media.applied({ kind: 'remove', evidence_ids: [bare.firstPhoto.evidence] })
    const lot = (await researchJobs(bare.fixture, bare.batchId)).find(
      (job) => job.subject_id === bare.first,
    )!
    await refusesStartFresh(bare, lot, 'retained_evidence_required')
  })

  test('a lot the attachment itself puts over the media limit waits for it to be cleared', async (t) => {
    const batch = await photoOnlyBatch(t, 64)
    const attach = (versionId: string | null) =>
      batch.media.applied({
        kind: 'select_attachment',
        subject_id: batch.partId,
        mode: versionId === null ? 'unset' : 'selected',
        version_id: versionId,
        destination: 'part_attachment',
      })
    await attach(batch.secondPhoto.version)

    assert.strictEqual(await batch.claim(), 0)
    assert.deepEqual(await batch.states(), ['unclaimed', 'unclaimed'])
    assert.deepEqual(await batch.blockers(), [
      'unsupported_processing_input',
      'unsupported_processing_input',
    ])

    // Their 65 photos are more than one input takes, so each lot gets its own session.
    await attach(null)
    assert.strictEqual(await batch.claim(), 4)
    assert.deepEqual(await batch.states(), ['queued', 'queued'])

    // Over the limit on its own photos, the first lot fails once the attachment no longer holds it.
    await batch.addPhoto(batch.first)
    await batch.requeueBoth()
    await attach(batch.secondPhoto.version)
    assert.strictEqual(await batch.claim(), 0)
    assert.deepEqual(await batch.states(), ['unclaimed', 'unclaimed'])
    await attach(null)
    assert.deepEqual(await batch.blockers(), [undefined, undefined])
    assert.strictEqual(await batch.claim(), 2)
    assert.deepEqual(await batch.states(), ['failed', 'queued'])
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
      // `during` sends the attachment edit once the claim has locked the batch, so it waits and
      // lands after the claim commits.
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
            const pacing = { ...UNPACED, quietMs: QUIET_MS, maxWaitMs: MAX_WAIT_MS }
            let landed: boolean | undefined
            if (during === undefined) {
              await batch.claim(pacing)
            } else if (await batch.claimDuring(pacing, during ? 'selected' : 'unset')) {
              // A pass with nothing queued never asks for a slot, so its edit is never sent.
              landed = during
            }
            await checkClaim(landed)
            selected = landed ?? selected
          }

          /** The lots one round takes from the queue, none when it waits. */
          function groupFrom(queue: readonly string[], attached: boolean) {
            const free = queue.filter((id) => !attached || !linkedIds.includes(id))
            const quiet = queue.every((id) => waited.get(id)! >= QUIET_MS)
            const overdue = free.some((id) => waited.get(id)! >= MAX_WAIT_MS)
            return free.length === CAP || quiet || overdue ? free : []
          }

          /** `landed` is the attachment choice that landed while the pass ran, if one did. */
          async function checkClaim(landed: boolean | undefined) {
            const now = new Map((await batch.research()).map((job) => [job.id, job]))
            const queue = [...waited.keys()]
            const taken = queue.filter((id) => now.get(id)!.state !== 'unclaimed')
            assert.ok(taken.every((id) => now.get(id)!.state === 'queued'))
            const attemptsOf = (ids: readonly string[]) => [
              ...new Set(ids.map((id) => now.get(id)!.current_attempt_id)),
            ]
            // The first round holds the batch's lock, so an edit sent during it waits for its commit.
            const first = groupFrom(queue, selected)
            assert.deepEqual(
              first.filter((id) => !taken.includes(id)),
              [],
              'the first group missed a lot',
            )
            // The next round may run before or after the edit, so it takes what the edit freed or nothing.
            const later = taken.filter((id) => !first.includes(id))
            if (later.length > 0) {
              assert.ok(first.length > 0 && landed !== undefined, 'a lot was taken out of turn')
              const rest = queue.filter((id) => !first.includes(id))
              assert.deepEqual(later, groupFrom(rest, landed))
              assert.lengthOf(attemptsOf(later), 1)
            }
            assert.isAtMost(attemptsOf(first).length, 1)
            assert.lengthOf(attemptsOf(taken), (first.length ? 1 : 0) + (later.length ? 1 : 0))
            for (const id of taken) {
              waited.delete(id)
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
        },
      )
    },
  )
})
