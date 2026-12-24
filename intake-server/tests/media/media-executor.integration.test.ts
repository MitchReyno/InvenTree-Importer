import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import {
  validate,
  type MediaSnapshotDto,
  type ManualPreviewDto,
  type ManualRunDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { manualFixture } from '#test/support/manual.ts'
import { mediaService } from '#/media/media.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import { inProcessDispatchApply } from '#test/support/in-process-apply.ts'

useSystemClock()

describe('media-executor', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
    'base64',
  )

  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  async function latestDispatch(fixture: Fixture, runId: string) {
    const dispatch = await fixture.db.pool.query<{ workflow_id: string; payload_bytes: Buffer }>(
      `SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id
     WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1`,
      [runId],
    )
    const command = dispatch.rows[0]
    return executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
      undefined,
      inProcessDispatchApply(fixture),
    )
  }

  async function preparedAttachment(fixture: Fixture) {
    assert.ok(fixture.store)
    const capture = await fixture.seedCapture()
    const digest = createHash('sha256').update(png).digest()
    const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
    await transaction(fixture.db.pool, async (client) => {
      await fixture.store!.publish(client, png)
      await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
        capture.batch.id,
      ])
      await client.query(
        'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [digest, String(png.length)],
      )
      await client.query(
        'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
        [ids.evidence, capture.batch.id, 'literal.png', fixture.identity.actor],
      )
      await client.query(
        `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
         VALUES($1,$2,$3,'original',$4,'image/png',$5)`,
        [ids.version, capture.batch.id, ids.evidence, digest, fixture.identity.actor],
      )
      await client.query(
        "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'media-executor-fixture/1')",
        [ids.decode, capture.batch.id, ids.version],
      )
      await client.query(
        "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','media-executor-fixture/1')",
        [ids.decode],
      )
    })
    const repository = mediaService(fixture.api.pool, fixture.config, fixture.store)
    let snapshot = await repository.snapshot(capture.batch.id)
    assert.strictEqual(snapshot.evidence[0].versions[0].state, 'ready')
    for (const change of [
      {
        kind: 'link' as const,
        evidence_id: ids.evidence,
        subject_id: capture.a.id,
        linked: true,
      },
      {
        kind: 'select_attachment' as const,
        subject_id: capture.a.id,
        mode: 'selected' as const,
        version_id: ids.version,
        destination: 'lot_attachment' as const,
      },
    ]) {
      const changed = await editMedia(
        fixture.api.pool,
        fixture.config,
        capture.batch.id,
        randomUUID(),
        {
          expected_revision: snapshot.revision,
          change,
        },
      )
      validate('MediaSnapshot', changed)
      snapshot = changed as MediaSnapshotDto
    }
    const scope = {
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.a.id],
    }
    const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const result = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
    assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    assert.strictEqual(result.value.status, 'prepared', JSON.stringify(result.value))
    const preview = result.value.preparation as ManualPreviewDto
    assert.strictEqual(preview.capability, 'owned-fake-media/1')
    assert(preview.attachments?.length === 1)
    assert.strictEqual(
      preview.attachments[0].blob_sha256,
      createHash('sha256').update(png).digest('hex'),
    )
    const accepted = await fixture.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    const runId: string = accepted.value.run_id
    return { capture, preview, runId }
  }

  async function requestStart(fixture: Fixture, runId: string) {
    const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const start = await fixture.http(`/runs/${runId}/start`, {
      expected_run_revision: run.revision,
    })
    assert.strictEqual(start.status, 200, JSON.stringify(start.value))
    return latestDispatch(fixture, runId)
  }

  async function requestRecovery(fixture: Fixture, runId: string) {
    const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    assert(run.attachments?.length === 1)
    const accepted = await fixture.http(`/runs/${runId}/recover`, {
      expected_run_revision: run.revision,
      attachment_keys: [run.attachments[0].artifact_key],
    })
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    return latestDispatch(fixture, runId)
  }

  test('attachment no-effect repair preserves original approval and performs no second stock POST', async () => {
    const fixture = await manualFixture({ media: true })
    try {
      const { runId } = await preparedAttachment(fixture)
      await fixture.fake.fault('attachment_no_effect')
      const incomplete = await requestStart(fixture, runId)
      assert.deepEqual(incomplete.confirmedStockIds, ['7101'])
      assert.strictEqual(incomplete.state, 'settled_incomplete')
      assert.strictEqual(incomplete.attachments[0].certainty, 'none')
      await fixture.fake.fault('none')
      const repaired = await requestRecovery(fixture, runId)
      assert.strictEqual(repaired.state, 'settled_complete')
      assert.strictEqual(repaired.attachments[0].certainty, 'confirmed')
      assert.strictEqual(repaired.attachments[0].remotePk, '8101')
      const posts = (await fixture.fake.records()).filter((request) => request.method === 'POST')
      assert.strictEqual(posts.filter((request) => request.path === '/api/stock/').length, 1)
      assert.strictEqual(
        posts.filter((request) => request.path === '/api/stock/attachment/').length,
        2,
      )
      assert.deepEqual(
        posts
          .filter((request) => request.path === '/api/stock/attachment/')
          .map((request) => request.body),
        [png, png],
      )
      const stored = await fixture.db.pool.query<{ bytes: Buffer; stock: string }>(
        'SELECT bytes,stock FROM fake_attachment',
      )
      assert.deepEqual(stored.rows, [{ bytes: png, stock: '7101' }])
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS count FROM executor_approval'))
          .rows[0].count,
        1,
      )

      await fixture.db.pool.query('DELETE FROM fake_attachment WHERE pk=8101')
      const removed = await requestRecovery(fixture, runId)
      assert.strictEqual(removed.attachments[0].certainty, 'confirmed')
      assert.strictEqual(removed.attachments[0].verification, 'missing_or_changed')
      assert.strictEqual(
        (await fixture.fake.records()).filter((request) => request.method === 'POST').length,
        posts.length,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('lost attachment ACK stays unknown until explicit hash-and-destination verification, never replacement', async () => {
    const fixture = await manualFixture({ media: true })
    try {
      const { runId } = await preparedAttachment(fixture)
      await fixture.fake.fault('attachment_drop_response')
      const unknown = await requestStart(fixture, runId)
      assert.strictEqual(unknown.state, 'recovery_required')
      assert.strictEqual(unknown.attachments[0].certainty, 'unknown')
      await fixture.fake.fault('attachment_wrong_destination')
      const wrong = await requestRecovery(fixture, runId)
      assert.strictEqual(wrong.attachments[0].certainty, 'unknown')
      await fixture.fake.fault('attachment_changed_content')
      const corrupt = await requestRecovery(fixture, runId)
      assert.strictEqual(corrupt.attachments[0].certainty, 'unknown')
      const verification = await fixture.db.pool.query<{
        outcome: string
        verified_digest: Buffer | null
      }>(
        'SELECT outcome,verified_digest FROM executor_attachment_verification WHERE run_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',
        [runId],
      )
      assert.deepEqual(verification.rows, [
        { outcome: 'missing_or_changed', verified_digest: null },
      ])
      await fixture.fake.fault('none')
      const verified = await requestRecovery(fixture, runId)
      assert.strictEqual(verified.state, 'settled_complete')
      assert.strictEqual(verified.attachments[0].certainty, 'confirmed')
      const posts = (await fixture.fake.records()).filter((request) => request.method === 'POST')
      assert.deepEqual(
        posts.map((request) => request.path),
        ['/api/stock/', '/api/stock/attachment/'],
      )
    } finally {
      await fixture.dispose()
    }
  })
})
