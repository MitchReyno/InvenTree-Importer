import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import type {
  CaptureEditDto,
  CaptureSnapshotDto,
  InboxListDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'

useSystemClock()

describe('inbox', () => {
  const list = (value: unknown) => value as InboxListDto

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
      assert.strictEqual(inbox.workflow!.lots, 2)
      assert.strictEqual(inbox.workflow!.ready, 0)
      assert.strictEqual(inbox.workflow!.needs_review, 2)
      assert.strictEqual(inbox.workflow!.thumbnail, null)
      assert.strictEqual(inbox.workflow!.latest_round, null)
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
      assert.strictEqual(inbox.workflow!.ready, 1)
      assert.strictEqual(inbox.workflow!.needs_review, 1)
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
      assert.strictEqual(inbox.workflow!.approved, 1)
      assert.strictEqual(inbox.workflow!.ready, 0)
      assert.strictEqual(inbox.workflow!.latest_round?.run_id, approved.value.run_id)
      assert.strictEqual(inbox.workflow!.latest_round?.confirmed_stock, 0)
      assert.strictEqual(inbox.workflow!.latest_round?.state, 'queued')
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
      assert.strictEqual(before.workflow!.thumbnail, null)
      const [command] = (
        await fixture.db.pool.query<{ id: string; version_id: string }>(
          'SELECT id, version_id FROM media_decode_command WHERE batch_id=$1',
          [seeded.batch.id],
        )
      ).rows
      await fixture.db.pool.query(
        "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','inbox-fixture/1')",
        [command.id],
      )
      await fixture.db.pool.query(
        `INSERT INTO media_preview(id,batch_id,version_id,command_id,page,width,height,blob_digest)
         VALUES($1,$2,$3,$4,1,3,2,$5)`,
        [
          randomUUID(),
          seeded.batch.id,
          command.version_id,
          command.id,
          createHash('sha256').update(png).digest(),
        ],
      )
      const media = await repository.snapshot(seeded.batch.id)
      const ready = list((await fixture.http('/inbox')).value).batches[0]
      assert.deepEqual(ready.workflow!.thumbnail, {
        preview_id: media.evidence[0].versions[0].pages[0].preview_id,
        label: 'Retained packet',
        width: media.evidence[0].versions[0].pages[0].width,
        height: media.evidence[0].versions[0].pages[0].height,
        sizes: media.evidence[0].versions[0].pages[0].sizes,
      })
      assert.ok(receipt)
      assert.deepEqual(await fixture.fake.records(), requestsBefore)
    } finally {
      await fixture.dispose()
    }
  })

  test('inbox question and active-job totals match the Processing read as a session asks and the operator edits', async (t) => {
    const { formedBatch } = await import('#test/support/lot-pipeline.ts')
    const { runSessionTurn } = await import('#/agents/session/session-runner.service.ts')
    const { inboxProjection } = await import('#/inbox/projection.service.ts')
    const { fieldQuestionMemory } = await import('#/processing/field-question-memory.ts')
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
    assert.ok(research)

    async function compare() {
      const destination = (await fixture.http(`/batches/${batchId}/processing`))
        .value as ProcessingSnapshotDto
      const inbox = await inboxProjection(
        fixture.db.pool,
        fixture.config,
        {},
        fixture.config,
        fieldQuestionMemory(),
      )
      const workflow = inbox.batches[0].workflow!
      assert.strictEqual(
        workflow.open_questions,
        destination.jobs.flatMap((job) => job.questions).filter((item) => item.state === 'open')
          .length,
      )
      assert.strictEqual(
        workflow.active_jobs,
        destination.jobs.filter((job) => job.state === 'queued' || job.state === 'running').length,
      )
      return workflow
    }

    async function edit(change: CaptureEditDto['change']) {
      const edited = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await batch.read()).revision,
        change,
      })
      assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
    }

    const queued = await compare()
    assert.strictEqual(queued.open_questions, 0)
    assert.ok(queued.active_jobs > 0)

    const turn = await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const asked = await compare()
    assert.strictEqual(asked.open_questions, 1)
    assert.strictEqual(asked.active_jobs, queued.active_jobs - 1)

    await edit({ kind: 'lot', id: lot.id, quantity: { mode: 'set', value: '19' } })
    await compare()
    await edit({ kind: 'note', subject_id: null, text: 'New shared human evidence.' })
    await compare()
  })
})
