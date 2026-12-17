import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, InboxListDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'
import { installHostDecoder } from '#test/support/host-decoder.ts'

useSystemClock()

describe('inbox', () => {
  const list = (value: unknown) => value as InboxListDto

  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  test('inbox searches before pagination, treats wildcard text literally and scopes every result', async () => {
    const fixture = await manualFixture()
    try {
      const old = await fixture.http('/batches', { title: 'Old 100%_part', note: '' })
      assert.strictEqual(old.status, 201)
      for (let index = 0; index < 101; index++) {
        assert.strictEqual(
          (await fixture.http('/batches', { title: `Recent ${index}`, note: '' })).status,
          201,
        )
      }
      const recent = await fixture.http('/inbox?archived=exclude')
      assert.strictEqual(recent.status, 200, JSON.stringify(recent.value))
      assert.strictEqual(list(recent.value).batches.length, 10)
      assert.strictEqual(list(recent.value).truncated, true)
      const next = list((await fixture.http('/inbox?archived=exclude&offset=10')).value)
      assert.strictEqual(next.batches.length, 10)
      assert.strictEqual(
        next.batches.some((batch) =>
          list(recent.value).batches.some((previous) => previous.id === batch.id),
        ),
        false,
      )
      const found = await fixture.http('/inbox?q=100%25_')
      assert.strictEqual(found.status, 200, JSON.stringify(found.value))
      assert.deepEqual(
        list(found.value).batches.map((batch) => batch.id),
        [(old.value as CaptureSnapshotDto).id],
      )
      assert.strictEqual(list(found.value).truncated, false)
      assert.strictEqual(
        list((await fixture.http('/inbox?q=not-retained')).value).batches.length,
        0,
      )
      assert.strictEqual((await fixture.http('/inbox?offset=-1')).status, 400)
      assert.strictEqual((await fixture.http('/inbox?unexpected=x')).status, 400)
      const foreign = await seedAuthority(fixture.db.pool)
      await captureService(fixture.db.pool, {
        actorId: foreign.actor,
        targetId: foreign.target,
        targetContextId: foreign.context,
      }).create(randomUUID(), { title: 'Foreign private', note: '' })
      assert.strictEqual(list((await fixture.http('/inbox?q=Foreign')).value).batches.length, 0)
      const sameActorForeignTarget = await captureService(fixture.db.pool, {
        actorId: fixture.identity.actor,
        targetId: foreign.target,
        targetContextId: foreign.context,
      }).create(randomUUID(), { title: 'Other target', note: '' })
      assert.ok(sameActorForeignTarget)
      assert.strictEqual(list((await fixture.http('/inbox?q=Other')).value).batches.length, 0)
    } finally {
      await fixture.dispose()
    }
  })

  test('inbox observes exact review changes, archive visibility and original approval outcomes without target traffic', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      async function current() {
        const result = await fixture.http('/inbox')
        assert.strictEqual(result.status, 200, JSON.stringify(result.value))
        return list(result.value).batches.find((batch) => batch.id === seeded.batch.id)!
      }
      let inbox = await current()
      assert.strictEqual(inbox.workflow.lots, 2)
      assert.strictEqual(inbox.workflow.ready, 0)
      assert.strictEqual(inbox.workflow.needs_review, 2)
      assert.strictEqual(inbox.workflow.thumbnail, null)
      assert.strictEqual(inbox.workflow.latest_round, null)
      assert.strictEqual(
        (
          await fixture.http(`/batches/${seeded.batch.id}/reviews`, {
            expected_batch_revision: seeded.batch.revision,
            selected_lot_ids: [seeded.a.id],
          })
        ).status,
        200,
      )
      inbox = await current()
      assert.strictEqual(inbox.workflow.ready, 1)
      assert.strictEqual(inbox.workflow.needs_review, 1)
      const prepared = await fixture.http(`/batches/${seeded.batch.id}/preparations`, {
        expected_batch_revision: seeded.batch.revision,
        selected_lot_ids: [seeded.a.id],
      })
      const preview = prepared.value.preparation
      assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
      const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      })
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
      inbox = await current()
      assert.strictEqual(inbox.workflow.approved, 1)
      assert.strictEqual(inbox.workflow.ready, 0)
      assert.strictEqual(inbox.workflow.latest_round?.run_id, approved.value.run_id)
      assert.strictEqual(inbox.workflow.latest_round?.confirmed_stock, 0)
      assert.strictEqual(inbox.workflow.latest_round?.state, 'queued')
      const saved = (await fixture.http(`/batches/${seeded.batch.id}`)).value as CaptureSnapshotDto
      assert.strictEqual(
        (
          await fixture.http(`/batches/${saved.id}/edits`, {
            expected_revision: saved.revision,
            change: { kind: 'batch', archived: true },
          })
        ).status,
        200,
      )
      assert.strictEqual(
        list((await fixture.http('/inbox?archived=exclude')).value).batches.length,
        0,
      )
      assert.strictEqual(
        list((await fixture.http('/inbox?archived=include')).value).batches[0].archived,
        true,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('inbox publishes only a ready retained original preview and never sends an inventory request', async () => {
    const fixture = await manualFixture({ media: true })
    try {
      const { mediaService } = await import('#/media/media.service.ts')
      const { decodeQueuedMedia } = await import('#test/support/media-decode.ts')
      const sharp = (await import('sharp')).default
      const seeded = await fixture.seedCapture()
      assert.ok(fixture.store)
      const requestsBefore = await fixture.fake.records()
      const repository = mediaService(fixture.db.pool, fixture.config, fixture.store)
      const png = await sharp({
        create: { width: 3, height: 2, channels: 3, background: '#e8b6c9' },
      })
        .png()
        .toBuffer()
      const receipt = await repository.upload(
        seeded.batch.id,
        randomUUID(),
        '1',
        'Retained packet',
        png,
      )
      const before = list((await fixture.http('/inbox')).value).batches[0]
      assert.strictEqual(before.workflow.thumbnail, null)
      await decodeQueuedMedia(fixture.db.pool, fixture.store, fixture.config, hostDecoder.image)
      const media = await repository.snapshot(seeded.batch.id)
      const ready = list((await fixture.http('/inbox')).value).batches[0]
      assert.deepEqual(ready.workflow.thumbnail, {
        preview_id: media.evidence[0].versions[0].pages[0].preview_id,
        label: 'Retained packet',
      })
      assert.ok(receipt)
      assert.deepEqual(await fixture.fake.records(), requestsBefore)
    } finally {
      await fixture.dispose()
    }
  })

  test('inbox question and active-job totals match Processing currentness after human dependency edits', async () => {
    const { processingFixture } = await import('#test/support/processing.ts')
    const { claimProcessingCommand, acceptEnvelope } =
      await import('#/processing/runner.service.ts')
    const { inboxProjection } = await import('#/inbox/projection.service.ts')
    const { strictJson } = await import('@invimport/contracts/json')
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      assert.strictEqual(
        (
          await fixture.http(`/batches/${capture.batch.id}/processing`, {
            schema_version: 'bench-intake-processing/1',
            expected_capture_revision: capture.batch.revision,
            subject_ids: [capture.packetA.id, capture.packetB.id],
            stages: ['reading'],
          })
        ).status,
        202,
      )
      const initial = (await fixture.http(`/batches/${capture.batch.id}/processing`)).value
      const job = initial.jobs.find(
        (value: { subject_id: string }) => value.subject_id === capture.packetA.id,
      )
      const retained = await fixture.db.pool.query(
        'SELECT c.workflow_id,c.payload_bytes FROM command c JOIN processing_attempt a ON a.command_id=c.id WHERE a.id=$1',
        [job.attempt_id],
      )
      const command = await claimProcessingCommand(
        fixture.runner.pool,
        fixture.config,
        retained.rows[0].workflow_id,
        strictJson(retained.rows[0].payload_bytes.toString('utf8')),
        'processing/2',
      )
      assert.ok(command)
      assert.strictEqual(
        await acceptEnvelope(fixture.runner.pool, fixture.config, command.channelToken, {
          schema_version: 'bench-intake-runner/2',
          job_id: command.payload.job_id,
          attempt_id: command.payload.attempt_id,
          command_id: command.payload.command_id,
          input_sha256: command.payload.input_sha256,
          profile_id: 'synthetic-research/2',
          handler_version: 'processing/2',
          sequence: '1',
          kind: 'question',
          payload: {
            kind: 'quantity',
            subject_id: capture.packetA.id,
            prompt: 'Count Packet A?',
            reason: 'Retained approximate count needs human input.',
          },
        }),
        'accepted',
      )
      async function compare() {
        const destination = (await fixture.http(`/batches/${capture.batch.id}/processing`)).value
        const inbox = await inboxProjection(fixture.db.pool, fixture.config, {}, fixture.config)
        const workflow = inbox.batches[0].workflow
        assert.strictEqual(
          workflow.open_questions,
          destination.jobs
            .flatMap((value: { questions: { state: string }[] }) => value.questions)
            .filter((value: { state: string }) => value.state === 'open').length,
        )
        assert.strictEqual(
          workflow.active_jobs,
          destination.jobs.filter(
            (value: { state: string }) => value.state === 'queued' || value.state === 'running',
          ).length,
        )
        return workflow
      }
      assert.strictEqual((await compare()).open_questions, 1)
      await capture.edit({
        kind: 'lot',
        id: capture.packetA.id,
        quantity: { mode: 'set', value: '19' },
      })
      assert.strictEqual((await compare()).open_questions, 0)
      const raw = await fixture.db.pool.query(
        'SELECT state FROM processing_question WHERE job_id=$1',
        [job.id],
      )
      assert.strictEqual(
        raw.rows[0].state,
        'open',
        'The inbox must apply logical supersession, not count this raw row',
      )
      await capture.edit({
        kind: 'note',
        subject_id: null,
        text: 'New shared human evidence supersedes the old input.',
      })
      assert.strictEqual((await compare()).active_jobs, 0)
    } finally {
      await fixture.dispose()
    }
  })
})
