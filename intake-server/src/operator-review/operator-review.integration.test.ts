import { settingsSave } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type {
  BulkEditResultDto,
  CaptureSnapshotDto,
  ManualPreviewDto,
  OperatorReviewDto,
  RestructureResultDto,
} from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { applyPreviewed } from '#test/support/previewed-commands.ts'

useSystemClock()

describe('operator-review', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  async function operator(fixture: Fixture, batchId: string) {
    const result = await fixture.http(`/batches/${batchId}/operator-review`)
    assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    return result.value as OperatorReviewDto
  }

  function lotState(review: OperatorReviewDto, lotId: string) {
    return review.lots.find((lot) => lot.lot_id === lotId)?.review_state
  }

  async function review(fixture: Fixture, batchId: string, lotIds: string[]) {
    const current = await snapshotOf(fixture, batchId)
    return fixture.http(`/batches/${batchId}/reviews`, {
      expected_batch_revision: current.revision,
      selected_lot_ids: lotIds,
    })
  }

  async function bulk(
    fixture: Fixture,
    batchId: string,
    lotIds: string[],
    change: Record<string, unknown>,
    preview: boolean,
  ) {
    const current = await snapshotOf(fixture, batchId)
    const path = `/batches/${batchId}/bulk-edits`
    const command = { expected_revision: current.revision, lot_ids: lotIds, change }
    return preview
      ? fixture.http(path, { ...command, preview })
      : applyPreviewed(fixture.http, path, command)
  }

  async function restructure(
    fixture: Fixture,
    batchId: string,
    change: Record<string, unknown>,
    preview = false,
  ) {
    const current = await snapshotOf(fixture, batchId)
    const path = `/batches/${batchId}/restructures`
    const command = { expected_revision: current.revision, change }
    return preview
      ? fixture.http(path, { ...command, preview })
      : applyPreviewed(fixture.http, path, command)
  }

  async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
    const current = await snapshotOf(fixture, batchId)
    return fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change,
    })
  }

  /** Every durable trace an operator command can leave for one batch and key. */
  async function commandTraces(fixture: Fixture, batchId: string, key: string) {
    const result = await fixture.db.pool.query(
      `SELECT
  (SELECT count(*)::int FROM capture_revision WHERE batch_id=$1) AS revisions,
  (SELECT count(*)::int FROM capture_selection WHERE batch_id=$1) AS selections,
  (SELECT s.head::text FROM ui_stream s JOIN capture_batch b ON b.stream_id=s.id WHERE b.id=$1) AS head,
  (SELECT count(*)::int FROM idempotency_record WHERE key=$2) AS idempotency`,
      [batchId, key],
    )
    return result.rows[0]
  }

  async function selectionCount(fixture: Fixture, batchId: string) {
    const result = await fixture.db.pool.query(
      'SELECT count(*)::int AS count FROM capture_selection WHERE batch_id=$1',
      [batchId],
    )
    return result.rows[0].count as number
  }

  test('shared Part edits invalidate A and B; lot-only and default edits stay scoped', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const { a, b } = seeded

      assert.strictEqual((await review(fixture, batchId, [a.id, b.id])).status, 200)
      let current = await operator(fixture, batchId)
      assert.strictEqual(lotState(current, a.id), 'reviewed')
      assert.strictEqual(lotState(current, b.id), 'reviewed')
      assert.deepEqual(current.lots.find((lot) => lot.lot_id === a.id)?.shared_lot_ids, [b.id])

      const sharedKey = randomUUID()
      const traces = await commandTraces(fixture, batchId, sharedKey)
      const bulkInput = {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        lot_ids: [b.id],
        change: { quantity: { mode: 'set', value: '24' } },
      }
      const previewed = await fixture.http(
        `/batches/${batchId}/bulk-edits`,
        { ...bulkInput, preview: true },
        sharedKey,
      )
      assert.strictEqual(previewed.status, 200, JSON.stringify(previewed.value))
      const preview = previewed.value as BulkEditResultDto
      assert.strictEqual(preview.status, 'previewed')
      assert.deepEqual(preview.impact.invalidated_review_subject_ids, [b.id])
      assert.deepEqual(preview.impact.affected_lot_ids, [b.id])
      assert.strictEqual((await snapshotOf(fixture, batchId)).revision, seeded.batch.revision)
      assert.strictEqual(lotState(await operator(fixture, batchId), b.id), 'reviewed')
      // A preview leaves no revision, event, selection or idempotency record behind.
      assert.deepEqual(await commandTraces(fixture, batchId, sharedKey), traces)

      const applied = await fixture.http(
        `/batches/${batchId}/bulk-edits`,
        { ...bulkInput, preview: false, previewed: preview.impact },
        sharedKey,
      )
      assert.strictEqual(applied.status, 200, JSON.stringify(applied.value))
      assert.strictEqual((applied.value as BulkEditResultDto).status, 'applied')
      current = await operator(fixture, batchId)
      assert.strictEqual(lotState(current, a.id), 'reviewed')
      assert.strictEqual(lotState(current, b.id), 'changed_after_review')

      assert.strictEqual((await review(fixture, batchId, [a.id, b.id])).status, 200)
      const location = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '44',
      })
      const defaultChange = await edit(
        fixture,
        batchId,
        settingsSave(await snapshotOf(fixture, batchId), {
          default_location: {
            mode: 'set',
            value: {
              observation_id: location.value.id,
              target_context_id: location.value.target_context_id,
              model: 'location',
              pk: '44',
            },
          },
        }),
      )
      assert.strictEqual(defaultChange.status, 200)
      current = await operator(fixture, batchId)
      assert.strictEqual(lotState(current, a.id), 'changed_after_review', 'A inherits the default')
      assert.strictEqual(lotState(current, b.id), 'reviewed', 'B keeps its explicit override')

      assert.strictEqual((await review(fixture, batchId, [a.id, b.id])).status, 200)
      const part = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'part',
        pk: '30',
      })
      const shared = await edit(fixture, batchId, {
        kind: 'part',
        id: seeded.partId,
        choice: {
          mode: 'set',
          value: {
            observation_id: part.value.id,
            target_context_id: part.value.target_context_id,
            model: 'part',
            pk: '30',
          },
        },
      })
      assert.strictEqual(shared.status, 200)
      current = await operator(fixture, batchId)
      assert.strictEqual(lotState(current, a.id), 'changed_after_review')
      assert.strictEqual(lotState(current, b.id), 'changed_after_review')
    } finally {
      await fixture.dispose()
    }
  })

  test('a lot reviewed after the preview stops the apply, which leaves no trace', async () => {
    const fixture = await manualFixture()
    try {
      const { a, batch } = await fixture.seedCapture()
      const path = `/batches/${batch.id}/bulk-edits`
      const command = {
        expected_revision: batch.revision,
        lot_ids: [a.id],
        change: { quantity: { mode: 'set', value: '24' } },
      }
      const unseen = await fixture.http(path, { ...command, preview: false })
      assert.strictEqual(unseen.status, 400, JSON.stringify(unseen.value))
      const key = randomUUID()
      const preview = await fixture.http(path, { ...command, preview: true }, key)
      const { impact } = preview.value as BulkEditResultDto
      assert.deepEqual(impact.invalidated_review_subject_ids, [])
      assert.strictEqual((await review(fixture, batch.id, [a.id])).status, 200)
      const traces = await commandTraces(fixture, batch.id, key)

      const applied = await fixture.http(
        path,
        { ...command, preview: false, previewed: impact },
        key,
      )

      assert.strictEqual(applied.status, 409)
      assert.strictEqual(applied.value.code, 'impact_changed')
      assert.deepEqual(await commandTraces(fixture, batch.id, key), traces)
      assert.strictEqual(lotState(await operator(fixture, batch.id), a.id), 'reviewed')
      const again = await applyPreviewed(fixture.http, path, command, key)
      assert.strictEqual(again.status, 200, JSON.stringify(again.value))
      assert.deepEqual((again.value as BulkEditResultDto).impact.invalidated_review_subject_ids, [
        a.id,
      ])
    } finally {
      await fixture.dispose()
    }
  })

  test('bulk edits are atomic, keep unnamed selections and exact strings, and reject stale revisions', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const { a, b } = seeded
      const before = await selectionCount(fixture, batchId)
      const revision = (await snapshotOf(fixture, batchId)).revision

      const unset = {
        expected_revision: revision,
        lot_ids: [a.id],
        change: { quantity: { mode: 'unset' } },
      }
      const early = await fixture.http(`/batches/${batchId}/bulk-edits`, {
        ...unset,
        preview: true,
      })
      const late = { ...unset, preview: false, previewed: early.value.impact }

      const partial = await bulk(
        fixture,
        batchId,
        [a.id, randomUUID()],
        { quantity: { mode: 'unknown' } },
        false,
      )
      assert.strictEqual(partial.status, 404)
      assert.strictEqual(partial.value.code, 'subject_not_found')
      assert.strictEqual(await selectionCount(fixture, batchId), before)
      assert.strictEqual((await snapshotOf(fixture, batchId)).revision, revision)

      const exact = await bulk(
        fixture,
        batchId,
        [a.id, b.id],
        { quantity: { mode: 'set', value: '9999999999999.999999' } },
        false,
      )
      assert.strictEqual(exact.status, 200, JSON.stringify(exact.value))
      let saved = await snapshotOf(fixture, batchId)
      const savedA = saved.lots.find((lot) => lot.id === a.id)!
      const savedB = saved.lots.find((lot) => lot.id === b.id)!
      assert.deepEqual(savedA.quantity, { mode: 'set', value: '9999999999999.999999' })
      assert.deepEqual(savedA.location, { mode: 'inherit' })
      assert.strictEqual(savedB.location.mode, 'set')

      const cleared = await bulk(fixture, batchId, [b.id], { location: { mode: 'clear' } }, false)
      assert.strictEqual(cleared.status, 200)
      saved = await snapshotOf(fixture, batchId)
      assert.deepEqual(saved.lots.find((lot) => lot.id === b.id)!.quantity, {
        mode: 'set',
        value: '9999999999999.999999',
      })

      const stale = await fixture.http(`/batches/${batchId}/bulk-edits`, late)
      assert.strictEqual(stale.status, 412)
      assert.strictEqual(stale.value.recovery, 'refresh')
    } finally {
      await fixture.dispose()
    }
  })

  test('previews report stale preparations; split, merge and move keep lineage and refuse retired lots', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const { a, b } = seeded
      assert.strictEqual((await review(fixture, batchId, [a.id])).status, 200)
      const scope = {
        expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
        selected_lot_ids: [a.id],
      }
      const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
      assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
      const preparation = prepared.value.preparation as ManualPreviewDto

      const unrelated = await bulk(
        fixture,
        batchId,
        [b.id],
        { quantity: { mode: 'set', value: '5' } },
        true,
      )
      assert.deepEqual((unrelated.value as BulkEditResultDto).impact.stale_preparation_ids, [])
      const related = await restructure(
        fixture,
        batchId,
        {
          kind: 'move_lots',
          lot_ids: [a.id],
          destination: { kind: 'new', label: 'Separate resistor' },
        },
        true,
      )
      const relatedImpact = (related.value as RestructureResultDto).impact
      assert.deepEqual(relatedImpact.stale_preparation_ids, [preparation.id])
      assert.deepEqual(relatedImpact.created_part, { part_id: null, label: 'Separate resistor' })

      const split = await restructure(fixture, batchId, {
        kind: 'split_lot',
        lot_id: b.id,
        children: [
          { label: 'Packet B1', quantity: '10' },
          { label: 'Packet B2', quantity: '13' },
        ],
      })
      assert.strictEqual(split.status, 200, JSON.stringify(split.value))
      const splitResult = split.value as RestructureResultDto
      assert.deepEqual(splitResult.impact.retired_lot_ids, [b.id])
      const childIds = splitResult.impact.created_lots.map((lot) => lot.lot_id!)
      assert.strictEqual(childIds.length, 2)

      const afterSplit = await operator(fixture, batchId)
      assert.deepEqual(afterSplit.retired_lots[0].successor_lot_ids, [...childIds].sort())
      assert.ok(!afterSplit.lots.some((lot) => lot.lot_id === b.id))
      for (const childId of childIds) {
        assert.deepEqual(
          afterSplit.lots.find((lot) => lot.lot_id === childId)?.predecessor_lot_ids,
          [b.id],
        )
      }
      const savedChild = (await snapshotOf(fixture, batchId)).lots.find(
        (lot) => lot.id === childIds[0],
      )!
      assert.strictEqual(savedChild.location.mode, 'set', 'explicit location override is copied')
      assert.strictEqual(savedChild.part_subject_id, seeded.partId)

      const editRetired = await edit(fixture, batchId, { kind: 'lot', id: b.id, label: 'Renamed' })
      assert.strictEqual(editRetired.status, 409)
      assert.strictEqual(editRetired.value.code, 'lot_retired')
      const noteRetired = await edit(fixture, batchId, {
        kind: 'note',
        subject_id: b.id,
        text: 'x',
      })
      assert.strictEqual(noteRetired.value.code, 'lot_retired')
      const reviewRetired = await review(fixture, batchId, [b.id])
      assert.strictEqual(reviewRetired.value.code, 'lot_retired')
      const prepareRetired = await fixture.http(`/batches/${batchId}/preparations`, {
        expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
        selected_lot_ids: [b.id],
      })
      assert.strictEqual(prepareRetired.value.status, 'blocked')
      assert.strictEqual(prepareRetired.value.issues[0].code, 'lot_retired')
      const splitAgain = await restructure(fixture, batchId, {
        kind: 'split_lot',
        lot_id: b.id,
        children: [
          { label: 'x', quantity: '1' },
          { label: 'y', quantity: '2' },
        ],
      })
      assert.strictEqual(splitAgain.value.code, 'lot_retired')

      const unconfirmed = await restructure(fixture, batchId, {
        kind: 'merge_lots',
        lot_ids: childIds,
        label: 'Packet B again',
        quantity: '23',
        part_subject_id: seeded.partId,
      })
      assert.strictEqual(unconfirmed.status, 400)
      const duplicate = await restructure(fixture, batchId, {
        kind: 'merge_lots',
        lot_ids: [childIds[0], childIds[0]],
        label: 'Packet B again',
        quantity: '23',
        part_subject_id: seeded.partId,
        confirm_same_physical_contribution: true,
      })
      assert.strictEqual(duplicate.status, 400)

      const other = await fixture.http('/batches', { title: 'Other batch', note: 'Other' })
      const otherLot = await fixture.http(`/batches/${other.value.id}/edits`, {
        expected_revision: other.value.revision,
        change: { kind: 'add_lot', label: 'Foreign', note: 'Foreign', part_subject_id: null },
      })
      const crossBatch = await restructure(fixture, batchId, {
        kind: 'merge_lots',
        lot_ids: [childIds[0], otherLot.value.lots[0].id],
        label: 'Mixed',
        quantity: '1',
        part_subject_id: null,
        confirm_same_physical_contribution: true,
      })
      assert.strictEqual(crossBatch.status, 404)

      const merged = await restructure(fixture, batchId, {
        kind: 'merge_lots',
        lot_ids: childIds,
        label: 'Packet B again',
        quantity: '23',
        part_subject_id: seeded.partId,
        confirm_same_physical_contribution: true,
      })
      assert.strictEqual(merged.status, 200, JSON.stringify(merged.value))
      const mergedId = (merged.value as RestructureResultDto).impact.created_lots[0].lot_id!
      const afterMerge = await operator(fixture, batchId)
      assert.deepEqual(
        afterMerge.lots.find((lot) => lot.lot_id === mergedId)?.predecessor_lot_ids,
        [...childIds].sort(),
      )
      assert.strictEqual(afterMerge.retired_lots.length, 3)
      const lineage = await fixture.db.pool.query(
        'SELECT count(*)::int AS count FROM capture_lot_lineage WHERE batch_id=$1',
        [batchId],
      )
      assert.strictEqual(lineage.rows[0].count, 4)
    } finally {
      await fixture.dispose()
    }
  })

  test('merge preserves exact lineage and retirement revisions above the safe integer range', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const split = await restructure(fixture, batchId, {
        kind: 'split_lot',
        lot_id: seeded.b.id,
        children: [
          { label: 'B1', quantity: '10' },
          { label: 'B2', quantity: '13' },
        ],
      })
      assert.strictEqual(split.status, 200, JSON.stringify(split.value))
      const children = (split.value as RestructureResultDto).impact.created_lots.map(
        (lot) => lot.lot_id!,
      )
      const priorRevision = '9007199254740992'
      const mergedRevision = '9007199254740993'
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        batchId,
        priorRevision,
      ])
      const merged = await restructure(fixture, batchId, {
        kind: 'merge_lots',
        lot_ids: children,
        label: 'Merged B',
        quantity: '23',
        part_subject_id: seeded.partId,
        confirm_same_physical_contribution: true,
      })
      assert.strictEqual(merged.status, 200, JSON.stringify(merged.value))
      assert.strictEqual((await snapshotOf(fixture, batchId)).revision, mergedRevision)
      const mergedId = (merged.value as RestructureResultDto).impact.created_lots[0].lot_id!
      const lineage = await fixture.db.pool.query<{
        predecessor_lot_id: string
        successor_lot_id: string
        revision: string
      }>(
        'SELECT predecessor_lot_id,successor_lot_id,revision FROM capture_lot_lineage WHERE batch_id=$1 AND action=$2 ORDER BY predecessor_lot_id',
        [batchId, 'merge'],
      )
      assert.deepEqual(
        lineage.rows,
        [...children].sort().map((id) => ({
          predecessor_lot_id: id,
          successor_lot_id: mergedId,
          revision: mergedRevision,
        })),
      )
      const retired = await fixture.db.pool.query<{ lot_id: string; revision: string }>(
        'SELECT lot_id,revision FROM capture_lot_retirement WHERE batch_id=$1 AND lot_id=ANY($2::uuid[]) ORDER BY lot_id',
        [batchId, children],
      )
      assert.deepEqual(
        retired.rows,
        [...children].sort().map((id) => ({ lot_id: id, revision: mergedRevision })),
      )
      const projected = await operator(fixture, batchId)
      assert.strictEqual(projected.revision, mergedRevision)
      for (const id of children) {
        const predecessor = projected.retired_lots.find((lot) => lot.lot_id === id)
        assert.strictEqual(predecessor?.retired_revision, mergedRevision)
        assert.deepEqual(predecessor?.successor_lot_ids, [mergedId])
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('restructuring refuses a lot whose original contribution is approved', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      assert.strictEqual((await review(fixture, batchId, [seeded.a.id])).status, 200)
      const prepared = await fixture.http(`/batches/${batchId}/preparations`, {
        expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
        selected_lot_ids: [seeded.a.id],
      })
      const preview = prepared.value.preparation as ManualPreviewDto
      const split = {
        kind: 'split_lot',
        lot_id: seeded.a.id,
        children: [
          { label: 'A1', quantity: '7' },
          { label: 'A2', quantity: '10' },
        ],
      }
      const before = await restructure(fixture, batchId, split, true)
      const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      })
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))

      const refused = await fixture.http(`/batches/${batchId}/restructures`, {
        expected_revision: before.value.revision,
        preview: false,
        previewed: before.value.impact,
        change: split,
      })
      assert.strictEqual(refused.status, 409)
      assert.strictEqual(refused.value.code, 'lot_already_approved')
      const moved = await restructure(fixture, batchId, {
        kind: 'move_lots',
        lot_ids: [seeded.a.id],
        destination: { kind: 'none' },
      })
      assert.strictEqual(moved.value.code, 'lot_already_approved')
      assert.strictEqual(
        (await operator(fixture, batchId)).lots.find((lot) => lot.lot_id === seeded.a.id)?.approved,
        true,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('warnings gate review until a reasoned dismissal that survives restart and goes stale on edit', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const added = await edit(fixture, batchId, {
        kind: 'add_lot',
        label: 'Loose bag',
        note: '',
        part_subject_id: seeded.partId,
      })
      const lotC = (added.value as CaptureSnapshotDto).lots.find(
        (lot) => lot.label === 'Loose bag',
      )!
      assert.strictEqual(
        (
          await edit(fixture, batchId, {
            kind: 'lot',
            id: lotC.id,
            quantity: { mode: 'set', value: '5' },
          })
        ).status,
        200,
      )

      const gated = await review(fixture, batchId, [lotC.id])
      assert.strictEqual(gated.status, 409)
      assert.strictEqual(gated.value.code, 'warning_unresolved')

      const warning = (await operator(fixture, batchId)).lots
        .find((lot) => lot.lot_id === lotC.id)!
        .issues.find((value) => value.code === 'no_supporting_evidence')!
      assert.strictEqual(warning.severity, 'warning')
      const revision = (await snapshotOf(fixture, batchId)).revision
      const dismiss = (body: Record<string, unknown>) =>
        fixture.http(`/batches/${batchId}/issue-dispositions`, {
          expected_batch_revision: revision,
          subject_id: lotC.id,
          code: 'no_supporting_evidence',
          dependency_digest: warning.dependency_digest,
          reason: 'Counted at the bench; the bag has no label.',
          ...body,
        })
      assert.strictEqual(
        (await dismiss({ dependency_digest: '0'.repeat(64) })).value.code,
        'stale_issue',
      )
      assert.strictEqual(
        (await dismiss({ code: 'quantity_required' })).value.code,
        'issue_not_dismissible',
      )
      const missing = await dismiss({ subject_id: seeded.a.id })
      assert.strictEqual(missing.status, 404)
      assert.strictEqual(missing.value.code, 'issue_not_found')

      const accepted = await dismiss({})
      assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
      assert.strictEqual((await review(fixture, batchId, [lotC.id])).status, 200)

      await fixture.stop()
      await fixture.start()
      let restarted = await operator(fixture, batchId)
      let issue = restarted.lots
        .find((lot) => lot.lot_id === lotC.id)!
        .issues.find((value) => value.code === 'no_supporting_evidence')!
      assert.strictEqual(issue.disposition?.reason, 'Counted at the bench; the bag has no label.')
      assert.strictEqual(lotState(restarted, lotC.id), 'reviewed')

      assert.strictEqual(
        (
          await edit(fixture, batchId, {
            kind: 'lot',
            id: lotC.id,
            quantity: { mode: 'set', value: '6' },
          })
        ).status,
        200,
      )
      restarted = await operator(fixture, batchId)
      issue = restarted.lots
        .find((lot) => lot.lot_id === lotC.id)!
        .issues.find((value) => value.code === 'no_supporting_evidence')!
      assert.strictEqual(issue.disposition, null)
      assert.strictEqual(lotState(restarted, lotC.id), 'changed_after_review')
    } finally {
      await fixture.dispose()
    }
  })

  test('instructions keep versions and refuse unknown evidence groups', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const instruct = async (text: string, groupId: string | null = null, base = '') =>
        fixture.http(`/batches/${batchId}/instructions`, {
          expected_revision: (await snapshotOf(fixture, batchId)).revision,
          group_id: groupId,
          text,
          base,
        })
      assert.strictEqual((await instruct('Same order, separate packets.')).status, 200)
      const second = await instruct(
        'Same order; packets B are counted.',
        null,
        'Same order, separate packets.',
      )
      assert.strictEqual(second.status, 200)
      const instructions = (second.value as OperatorReviewDto).instructions
      assert.strictEqual(instructions.length, 1)
      assert.strictEqual(instructions[0].text, 'Same order; packets B are counted.')
      const versions = await fixture.db.pool.query(
        'SELECT count(*)::int AS count FROM capture_instruction WHERE batch_id=$1',
        [batchId],
      )
      assert.strictEqual(versions.rows[0].count, 2)

      const unknown = await instruct('Unknown group', randomUUID())
      assert.strictEqual(unknown.status, 404)
      assert.strictEqual(unknown.value.code, 'group_not_found')
    } finally {
      await fixture.dispose()
    }
  })

  for (const duringReads of [false, true]) {
    test(`duplicate warnings ${duringReads ? 'block publication after target reads' : 'hide retained preparations until dismissed'}`, async () => {
      const fixture = await manualFixture()
      let pending: ReturnType<typeof fixture.http> | undefined
      try {
        const seeded = await fixture.seedCapture()
        const batchId = seeded.batch.id
        assert.strictEqual(
          (await edit(fixture, batchId, { kind: 'add_part', label: 'Separate proposal' })).status,
          200,
        )
        const separate = (await snapshotOf(fixture, batchId)).parts.find(
          (part) => part.id !== seeded.partId,
        )!
        assert.strictEqual(
          (
            await edit(fixture, batchId, {
              kind: 'lot',
              id: seeded.b.id,
              part_subject_id: separate.id,
            })
          ).status,
          200,
        )
        assert.strictEqual((await review(fixture, batchId, [seeded.a.id])).status, 200)
        const scope = {
          expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
          selected_lot_ids: [seeded.a.id],
        }
        let preview: ManualPreviewDto | undefined
        if (duringReads) {
          await fixture.fake.fault('hold_reads')
          const count = (await fixture.fake.records()).length
          pending = fixture.http(`/batches/${batchId}/preparations`, scope)
          for (let attempt = 0; attempt < 100; attempt++) {
            if ((await fixture.fake.records()).length >= count + 2) {
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
          assert.strictEqual((await fixture.fake.records()).length, count + 2)
        } else {
          const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
          assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
          preview = prepared.value.preparation as ManualPreviewDto
          assert.deepEqual(
            (await fixture.http(`/batches/${batchId}/manual`)).value.preparations.map(
              (item: ManualPreviewDto) => item.id,
            ),
            [preview.id],
          )
        }
        const original = (await snapshotOf(fixture, batchId)).parts.find(
          (part) => part.id === seeded.partId,
        )!
        assert.strictEqual(
          (
            await edit(fixture, batchId, {
              kind: 'part',
              id: separate.id,
              choice: original.choice,
            })
          ).status,
          200,
        )
        if (duringReads) {
          await fixture.fake.fault('none')
          const blocked = await pending!
          assert.strictEqual(blocked.value.status, 'blocked', JSON.stringify(blocked.value))
          assert.strictEqual(
            blocked.value.issues.some(
              (item: { code: string }) => item.code === 'warning_unresolved',
            ),
            true,
          )
          assert.strictEqual(
            blocked.value.issues.some(
              (item: { code: string }) => item.code === 'stale_preparation',
            ),
            false,
          )
          assert.strictEqual(
            (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_preparation'))
              .rows[0].n,
            0,
          )
        } else {
          assert.deepEqual(
            (await fixture.http(`/batches/${batchId}/manual`)).value.preparations,
            [],
          )
          const current = await operator(fixture, batchId)
          const warning = current.lots
            .find((lot) => lot.lot_id === seeded.a.id)!
            .issues.find((item) => item.code === 'possible_duplicate_part')!
          const dismissed = await fixture.http(`/batches/${batchId}/issue-dispositions`, {
            expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
            subject_id: seeded.partId,
            code: 'possible_duplicate_part',
            dependency_digest: warning.dependency_digest,
            reason: 'Separate proposals intentionally reference the same existing Part.',
          })
          assert.strictEqual(dismissed.status, 200, JSON.stringify(dismissed.value))
          const rereviewed = await review(fixture, batchId, [seeded.a.id])
          assert.strictEqual(rereviewed.status, 200, JSON.stringify(rereviewed.value))
          const prepared = await fixture.http(`/batches/${batchId}/preparations`, {
            expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
            selected_lot_ids: [seeded.a.id],
          })
          assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
          assert.deepEqual(
            (await fixture.http(`/batches/${batchId}/manual`)).value.preparations.map(
              (item: ManualPreviewDto) => item.id,
            ),
            [prepared.value.preparation.id],
          )
        }
        assert.strictEqual(
          (await fixture.fake.records()).filter((record) => record.method === 'POST').length,
          0,
        )
      } finally {
        await fixture.fake.fault('none')
        await pending?.catch(() => undefined)
        await fixture.dispose()
      }
    })
  }

  test('move preview reports a preparation blocked only by a new sibling duplicate warning and rolls back', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      assert.strictEqual(
        (await edit(fixture, batchId, { kind: 'add_part', label: 'Unused proposal' })).status,
        200,
      )
      const original = (await snapshotOf(fixture, batchId)).parts.find(
        (part) => part.id === seeded.partId,
      )!
      const other = (await snapshotOf(fixture, batchId)).parts.find(
        (part) => part.id !== seeded.partId,
      )!
      assert.strictEqual(
        (await edit(fixture, batchId, { kind: 'part', id: other.id, choice: original.choice }))
          .status,
        200,
      )
      assert.strictEqual((await review(fixture, batchId, [seeded.a.id])).status, 200)
      const prepared = await fixture.http(`/batches/${batchId}/preparations`, {
        expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
        selected_lot_ids: [seeded.a.id],
      })
      assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
      const previewId = prepared.value.preparation.id
      const before = await snapshotOf(fixture, batchId)
      const change = {
        kind: 'move_lots',
        lot_ids: [seeded.b.id],
        destination: { kind: 'existing', part_subject_id: other.id },
      }
      const preview = await restructure(fixture, batchId, change, true)
      assert.strictEqual(preview.status, 200, JSON.stringify(preview.value))
      assert.deepEqual(preview.value.impact.stale_preparation_ids, [previewId])
      assert.deepEqual(await snapshotOf(fixture, batchId), before)
      assert.deepEqual(
        (await fixture.http(`/batches/${batchId}/manual`)).value.preparations.map(
          (value: ManualPreviewDto) => value.id,
        ),
        [previewId],
      )
      const applied = await restructure(fixture, batchId, change)
      assert.strictEqual(applied.status, 200, JSON.stringify(applied.value))
      assert.deepEqual(applied.value.impact.stale_preparation_ids, [previewId])
      assert.deepEqual((await fixture.http(`/batches/${batchId}/manual`)).value.preparations, [])
      assert.strictEqual(
        (await fixture.fake.records()).filter((record) => record.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('an excluded lot carries its reason, cannot be reviewed into a preparation, and returns when included', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const { a } = seeded
      const exclude = async (reason: string | null) => {
        const current = await snapshotOf(fixture, batchId)
        const result = await fixture.http(`/batches/${batchId}/edits`, {
          expected_revision: current.revision,
          change: { kind: 'lot_exclusion', lot_id: a.id, reason },
        })
        assert.strictEqual(result.status, 200, JSON.stringify(result.value))
      }

      await exclude('Bent leads')
      let current = await operator(fixture, batchId)
      const lot = current.lots.find((item) => item.lot_id === a.id)!
      assert.strictEqual(lot.excluded?.reason, 'Bent leads')
      assert.ok(lot.issues.some((item) => item.code === 'lot_excluded'))
      assert.notStrictEqual((await review(fixture, batchId, [a.id])).status, 200)

      await exclude(null)
      current = await operator(fixture, batchId)
      const back = current.lots.find((item) => item.lot_id === a.id)!
      assert.strictEqual(back.excluded, undefined)
      assert.strictEqual(
        back.issues.some((item) => item.code === 'lot_excluded'),
        false,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('excluding refuses a lot whose original contribution is approved', async () => {
    const fixture = await manualFixture()
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      assert.strictEqual((await review(fixture, batchId, [seeded.a.id])).status, 200)
      const prepared = await fixture.http(`/batches/${batchId}/preparations`, {
        expected_batch_revision: (await snapshotOf(fixture, batchId)).revision,
        selected_lot_ids: [seeded.a.id],
      })
      const preview = prepared.value.preparation as ManualPreviewDto
      const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      })
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))

      const before = await snapshotOf(fixture, batchId)
      const refused = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: before.revision,
        change: { kind: 'lot_exclusion', lot_id: seeded.a.id, reason: 'Changed my mind' },
      })
      assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
      assert.strictEqual(refused.value.code, 'lot_already_approved')
      const after = await snapshotOf(fixture, batchId)
      assert.strictEqual(after.revision, before.revision)
      assert.strictEqual(after.lots.find((lot) => lot.id === seeded.a.id)?.excluded, undefined)
    } finally {
      await fixture.dispose()
    }
  })
})
