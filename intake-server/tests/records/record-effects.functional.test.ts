import { useSystemClock } from '#test/support/clocks.ts'
import { assert, afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import { createHash } from 'node:crypto'
import { mediaService } from '#/media/media.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { companyCreateKey } from '#/execution/effects/effects-plan.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { installHostDecoder } from '#test/support/host-decoder.ts'

useSystemClock()

describe('record-effects', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
    'base64',
  )

  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  async function prepare(fixture: Fixture, batch: CaptureSnapshotDto, lotId: string) {
    const scope = { expected_batch_revision: batch.revision, selected_lot_ids: [lotId] }
    const reviewed = await fixture.http(`/batches/${batch.id}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    return fixture.http(`/batches/${batch.id}/preparations`, scope)
  }

  function approval(preview: ManualPreviewDto) {
    return {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    }
  }

  async function apply(fixture: Fixture, runId: string) {
    const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const started = await fixture.http(`/runs/${runId}/start`, {
      expected_run_revision: before.revision,
    })
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    const command = (
      await fixture.db.pool.query(
        'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
        [runId],
      )
    ).rows[0]
    return executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
    )
  }

  /** Packet A resolves to the batch default, which becomes a new-location draft. */
  async function draftedBatch(
    fixture: Fixture,
    parentPk: string | null = '43',
    logoFor: (
      batchId: string,
    ) => Promise<{ evidence_id: string; version_id: string } | null> = async () => null,
  ) {
    const capture = await fixture.seedCapture()
    const logo = await logoFor(capture.batch.id)
    const batch = capture.batch
    const parentObservation = parentPk
      ? batch.observations.find((item) => item.model === 'location' && item.pk === parentPk)!
      : null
    const locationDraft = randomUUID()
    const companyDraft = randomUUID()
    await capture.edit({
      kind: 'batch_settings',
      title: batch.title,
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
            parent: parentObservation
              ? {
                  observation_id: parentObservation.id,
                  target_context_id: parentObservation.target_context_id,
                  model: 'location',
                  pk: parentObservation.pk,
                }
              : null,
          },
        },
        {
          draft_id: companyDraft,
          kind: 'company',
          value: { name: 'Acme Reels', description: '', also_manufacturer: true, logo },
        },
      ],
    })
    return { capture, locationDraft, companyDraft }
  }

  async function approved(fixture: Fixture, batch: CaptureSnapshotDto, lotId: string) {
    const prepared = await prepare(fixture, batch, lotId)
    assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
    const preview = prepared.value.preparation as ManualPreviewDto
    const accepted = await fixture.http(
      `/preparations/${preview.id}/approvals`,
      approval(preview),
      randomUUID(),
    )
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
    return accepted.value.run_id as string
  }

  async function posts(fixture: Fixture, path: string) {
    return (await fixture.fake.records()).filter(
      (value) => value.method === 'POST' && value.path === path,
    ).length
  }

  test(
    'a new supplier logo is sent once as the company image and confirmed from the output',
    { timeout: 120000 },
    async () => {
      const image = hostDecoder.image
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const { capture, companyDraft } = await draftedBatch(fixture, '43', async (batchId) => {
          const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
          const uploaded = (await repository.upload(
            batchId,
            randomUUID(),
            '1',
            'logo.png',
            png,
          )) as {
            evidence_id: string
            version: { id: string }
          }
          await decodeQueuedMedia(fixture.db.pool, fixture.store!, fixture.config, image)
          return { evidence_id: uploaded.evidence_id, version_id: uploaded.version.id }
        })
        const runId = await approved(fixture, capture.batch, capture.a.id)
        await fixture.fake.fault('record_without_image')
        assert.strictEqual((await apply(fixture, runId)).state, 'recovery_required')
        await fixture.fake.fault('none')
        const unconfirmed = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        const pending = unconfirmed.supported_effects!.find(
          (effect) => effect.operation_key === companyCreateKey(companyDraft),
        )!
        assert.strictEqual(
          pending.certainty,
          'unknown',
          'an output without the image is not confirmed',
        )
        const selected = await fixture.http(`/runs/${runId}/recover`, {
          expected_run_revision: unconfirmed.revision,
          assessment_keys: [pending.operation_key],
        })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        const command = (
          await fixture.db.pool.query(
            'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
            [runId],
          )
        ).rows[0]
        await executeManualDispatch(
          fixture.runner.pool,
          fixture.runnerConfig,
          command.workflow_id,
          JSON.parse(command.payload_bytes.toString('utf8')),
        )
        const companies = (await fixture.fake.records()).filter(
          (value) => value.method === 'POST' && value.path === '/api/company/',
        )
        assert.strictEqual(companies.length, 1)
        assert.match(companies[0].body.toString('latin1'), /name="image"; filename="bench-/)
        const stored = (
          await fixture.db.pool.query("SELECT image_sha256 FROM fake_record WHERE family='company'")
        ).rows[0]
        assert.strictEqual(stored.image_sha256, createHash('sha256').update(png).digest('hex'))
        const state = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        const create = state.supported_effects!.find(
          (effect) => effect.operation_key === companyCreateKey(companyDraft),
        )!
        assert.strictEqual(create.certainty, 'confirmed')
        assert.strictEqual(create.verification, 'matches', 'the stored company carries the image')
        assert.notStrictEqual(create.inputs.image, '')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a stock attachment completes on stock placed in a location created by the same run',
    { timeout: 120000 },
    async () => {
      const image = hostDecoder.image
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const { capture } = await draftedBatch(fixture)
        const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
        const uploaded = (await repository.upload(
          capture.batch.id,
          randomUUID(),
          '1',
          'label.png',
          png,
        )) as { evidence_id: string; version: { id: string } }
        await decodeQueuedMedia(fixture.db.pool, fixture.store!, fixture.config, image)
        const linked = await editMedia(
          fixture.api.pool,
          fixture.config,
          capture.batch.id,
          randomUUID(),
          {
            expected_revision: (await repository.snapshot(capture.batch.id)).revision,
            change: {
              kind: 'link',
              evidence_id: uploaded.evidence_id,
              subject_id: capture.a.id,
              linked: true,
            },
          } as never,
        )
        await editMedia(fixture.api.pool, fixture.config, capture.batch.id, randomUUID(), {
          expected_revision: (linked as { revision: string }).revision,
          change: {
            kind: 'select_attachment',
            subject_id: capture.a.id,
            mode: 'selected',
            version_id: uploaded.version.id,
            destination: 'lot_attachment',
          },
        })
        const refreshed = (await fixture.http(`/batches/${capture.batch.id}`))
          .value as CaptureSnapshotDto
        const runId = await approved(fixture, refreshed, capture.a.id)
        assert.strictEqual((await apply(fixture, runId)).state, 'settled_complete')
        assert.strictEqual(await posts(fixture, '/api/stock/attachment/'), 1)
        const state = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        assert.strictEqual(
          state.attachments?.[0].certainty,
          'confirmed',
          JSON.stringify(state.attachments),
        )
      } finally {
        await fixture.dispose()
      }
    },
  )
})
