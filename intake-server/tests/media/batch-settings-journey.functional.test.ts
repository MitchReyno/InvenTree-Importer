import { useSystemClock } from '#test/support/clocks.ts'
import { assert, afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import { mediaService } from '#/media/media.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { installHostDecoder } from '#test/support/host-decoder.ts'

useSystemClock()

describe('batch-settings-journey', () => {
  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
    'base64',
  )

  test(
    'one connected journey: autosave conflict and reconnect, location resolution, a counted lot and supervised record creation',
    { timeout: 180000 },
    async () => {
      const image = hostDecoder.image
      const fixture = await manualFixture({ records: true, media: true, processing: true })
      try {
        const capture = await fixture.seedCapture()
        const batchId = capture.batch.id
        const read = async () =>
          (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto

        // 1. Autosave against a stale revision is refused; a fresh read then saves the drafts.
        const stale = capture.batch.revision
        await capture.edit({ kind: 'lot', id: capture.a.id, quantity: { mode: 'unset' } })
        const parent = capture.batch.observations.find(
          (item) => item.model === 'location' && item.pk === '43',
        )!
        const locationDraft = randomUUID()
        const companyDraft = randomUUID()
        const settings = (current: CaptureSnapshotDto) => ({
          kind: 'batch_settings',
          title: current.title,
          default_location: { mode: 'draft', draft_id: locationDraft },
          intent: {
            supplier: { absent: false, selection: { mode: 'draft', draft_id: companyDraft } },
            order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
            shared_tags: { manual: [], auto: false },
          },
          notes: { batch: null, order: null },
          drafts: [
            {
              draft_id: locationDraft,
              kind: 'location',
              value: {
                name: 'Reel shelf',
                description: 'Opened reels',
                parent: {
                  observation_id: parent.id,
                  target_context_id: parent.target_context_id,
                  model: 'location',
                  pk: '43',
                },
              },
            },
            {
              draft_id: companyDraft,
              kind: 'company',
              value: { name: 'Acme Reels', description: '', also_manufacturer: true, logo: null },
            },
          ],
        })
        const conflict = await fixture.http(`/batches/${batchId}/edits`, {
          expected_revision: stale,
          change: settings(capture.batch),
        })
        assert.ok(conflict.status >= 400 && conflict.status < 500, JSON.stringify(conflict.value))
        assert.deepEqual(
          (await read()).settings_intent,
          capture.batch.settings_intent,
          'a refused save writes nothing',
        )
        const reconnected = await read()
        const saved = await fixture.http(`/batches/${batchId}/edits`, {
          expected_revision: reconnected.revision,
          change: settings(reconnected),
        })
        assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
        let batch = saved.value as CaptureSnapshotDto
        assert.strictEqual(batch.settings_intent?.default_location_draft, locationDraft)
        assert.strictEqual(
          (await fixture.fake.records()).filter((v) => v.method === 'POST').length,
          0,
        )

        // 2. Location resolution: Packet A uses the unset batch default's draft; B keeps its own.
        assert.strictEqual(batch.defaults.location.mode, 'unset')
        assert.strictEqual(batch.lots.find((lot) => lot.id === capture.b.id)?.location.mode, 'set')

        // 3. A decoded label photo joins Packet A, and the operator enters its count.
        const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
        const uploaded = (await repository.upload(
          batchId,
          randomUUID(),
          '1',
          'label.png',
          png,
        )) as {
          evidence_id: string
          version: { id: string; digest: string }
        }
        await decodeQueuedMedia(fixture.db.pool, fixture.store!, fixture.config, image)
        await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: (await repository.snapshot(batchId)).revision,
          change: {
            kind: 'link',
            evidence_id: uploaded.evidence_id,
            subject_id: capture.a.id,
            linked: true,
          },
        })
        // The count the operator enters after reading the label.
        const counted = await fixture.http(`/batches/${batchId}/edits`, {
          expected_revision: (await read()).revision,
          change: { kind: 'lot', id: capture.a.id, quantity: { mode: 'set', value: '17' } },
        })
        assert.strictEqual(counted.status, 200, JSON.stringify(counted.value))

        // 4. Review, prepare, approve and run; then read the created records back from the target.
        batch = await read()
        const scope = { expected_batch_revision: batch.revision, selected_lot_ids: [capture.a.id] }
        assert.strictEqual((await fixture.http(`/batches/${batchId}/reviews`, scope)).status, 200)
        const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
        assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
        const preview = prepared.value.preparation as ManualPreviewDto
        assert.strictEqual(preview.effects[0].quantity, '17')
        assert.deepEqual(
          preview.supported_effects?.map((effect) => effect.kind),
          ['create_location', 'create_company'],
        )
        const approved = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          {
            preparation_id: preview.id,
            expected_plan_sha256: preview.plan_sha256,
            expected_review_fingerprint: preview.review_fingerprint,
            selected_lot_ids: preview.selected_lot_ids,
            expected_target_revision: preview.target_revision,
          },
          randomUUID(),
        )
        assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
        const runId = approved.value.run_id as string
        const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        await fixture.http(`/runs/${runId}/start`, { expected_run_revision: before.revision })
        const dispatch = (
          await fixture.db.pool.query(
            'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
            [runId],
          )
        ).rows[0]
        const outcome = await executeManualDispatch(
          fixture.runner.pool,
          fixture.runnerConfig,
          dispatch.workflow_id,
          JSON.parse(dispatch.payload_bytes.toString('utf8')),
        )
        assert.strictEqual(outcome.state, 'settled_complete')
        const run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        const created = (kind: string) =>
          run.supported_effects!.find((effect) => effect.kind === kind)!.remote_pks[0]
        const location = await fetch(
          `${fixture.fake.origin}/api/stock/location/${created('create_location')}/`,
          {
            headers: { authorization: 'Token owned-fake-token' },
          },
        )
        assert.deepEqual(await location.json(), {
          pk: created('create_location'),
          name: 'Reel shelf',
          description: 'Opened reels',
          parent: '43',
        })
        const company = await fetch(
          `${fixture.fake.origin}/api/company/${created('create_company')}/`,
          {
            headers: { authorization: 'Token owned-fake-token' },
          },
        )
        assert.deepEqual(await company.json(), {
          pk: created('create_company'),
          name: 'Acme Reels',
          description: '',
          is_supplier: true,
          is_manufacturer: true,
        })
        const stock = await fetch(
          `${fixture.fake.origin}/api/stock/${run.confirmed_stock_ids[0]}/`,
          {
            headers: { authorization: 'Token owned-fake-token' },
          },
        )
        const stored = await stock.json()
        assert.strictEqual(stored.location, created('create_location'))
        assert.strictEqual(stored.quantity, '17')
      } finally {
        await fixture.dispose()
      }
    },
  )
})
