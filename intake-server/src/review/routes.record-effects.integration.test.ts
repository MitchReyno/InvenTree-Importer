import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('record-effects', () => {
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
    async function renameLocation(name: string) {
      const current = capture.batch
      const drafts = current.reference_drafts!.map(({ draft_id, kind, value }) =>
        kind === 'location'
          ? { draft_id, kind, value: { ...value, name } }
          : { draft_id, kind, value },
      )
      await capture.edit({
        kind: 'batch_settings',
        title: current.title,
        default_location: { mode: 'draft', draft_id: locationDraft },
        intent: current.settings_intent!.value,
        notes: { batch: null, order: null },
        drafts,
      } as never)
    }
    return { capture, locationDraft, companyDraft, renameLocation }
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

  test('without the /2 capability a draft is a truthful unavailable intent', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { capture } = await draftedBatch(fixture)
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      }
      const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
      assert.strictEqual(reviewed.status, 409)
      assert.strictEqual(reviewed.value.code, 'record_creation_unavailable')
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('editing the supplier draft after review requires a fresh review', async () => {
    const fixture = await manualFixture({ records: true })
    try {
      const { capture } = await draftedBatch(fixture)
      const scope = () => ({
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      })
      assert.strictEqual(
        (await fixture.http(`/batches/${capture.batch.id}/reviews`, scope())).status,
        200,
      )
      const current = capture.batch
      await capture.edit({
        kind: 'batch_settings',
        title: current.title,
        default_location: {
          mode: 'draft',
          draft_id: current.reference_drafts!.find((draft) => draft.kind === 'location')!.draft_id,
        },
        intent: current.settings_intent!.value,
        notes: { batch: null, order: null },
        drafts: current.reference_drafts!.map(({ draft_id, kind, value }) =>
          kind === 'company'
            ? {
                draft_id,
                kind,
                value: { ...value, name: 'Acme Reels Pty', also_manufacturer: false },
              }
            : { draft_id, kind, value },
        ),
      } as never)
      const stale = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope())
      assert.notStrictEqual(stale.value.status, 'prepared', JSON.stringify(stale.value))
      const fresh = await prepare(fixture, capture.batch, capture.a.id)
      assert.strictEqual(fresh.value.status, 'prepared', JSON.stringify(fresh.value))
      const preview = fresh.value.preparation as ManualPreviewDto
      const company = preview.supported_effects!.find((effect) => effect.kind === 'create_company')!
      assert.strictEqual(company.inputs.name, 'Acme Reels Pty')
      assert.strictEqual(
        (await fixture.fake.records()).filter((v) => v.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('cancellation, a changed draft and an unreadable parent all stop before any create', async () => {
    const fixture = await manualFixture({ records: true })
    try {
      const { capture, renameLocation } = await draftedBatch(fixture)
      const runId = await approved(fixture, capture.batch, capture.a.id)
      const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
      const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
        expected_run_revision: before.revision,
      })
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
      assert.strictEqual(
        (await fixture.fake.records()).filter((v) => v.method === 'POST').length,
        0,
      )

      const other = await manualFixture({ records: true })
      try {
        const drafted = await draftedBatch(other)
        const prepared = await prepare(other, drafted.capture.batch, drafted.capture.a.id)
        const preview = prepared.value.preparation as ManualPreviewDto
        await drafted.renameLocation('Reel shelf 2')
        const stale = await other.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
          randomUUID(),
        )
        assert.strictEqual(stale.status, 409, 'a changed draft makes the preparation stale')
        await other.fake.fault('read_unavailable')
        const blocked = await prepare(other, drafted.capture.batch, drafted.capture.a.id)
        assert.strictEqual(blocked.value.status, 'blocked', JSON.stringify(blocked.value))
        await other.fake.fault('none')
        const corrected = await prepare(other, drafted.capture.batch, drafted.capture.a.id)
        assert.strictEqual(corrected.value.status, 'prepared', 'the draft stays correctable')
        assert.strictEqual(
          (await other.fake.records()).filter((v) => v.method === 'POST').length,
          0,
        )
      } finally {
        await other.dispose()
      }
      void renameLocation
    } finally {
      await fixture.dispose()
    }
  })
})
