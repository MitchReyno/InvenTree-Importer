import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART, STREAM } from '#test/support/fake-manual-run.ts'
import { operatorReview } from './projection.service.ts'

useSystemClock()

const [FIRST, SECOND] = LOTS as [string, string]

describe('projection.service', () => {
  const project = ({ client, config }: ReturnType<typeof fakeManualBatch>) =>
    operatorReview(client, config, BATCH)

  test('each lot is shown with its Part, the lots sharing it and its review', async () => {
    const batch = fakeManualBatch()
    await batch.review()

    const { cursor, lots, ...rest } = await project(batch)

    assert.deepEqual(rest, {
      batch_id: BATCH,
      revision: '1',
      retired_lots: [],
      instructions: [],
    })
    assert.strictEqual(cursor.stream_id, STREAM)
    assert.deepEqual(
      lots,
      [
        [FIRST, 'Lot 1', SECOND],
        [SECOND, 'Lot 2', FIRST],
      ].map(([lot_id, label, other]) => ({
        lot_id: lot_id!,
        label: label!,
        part_subject_id: PART,
        shared_lot_ids: [other!],
        review_state: 'reviewed' as const,
        approved: false,
        issues: [],
        predecessor_lot_ids: [],
      })),
    )
  })

  test('an approved lot names its run, and the rest of the source waits for it', async () => {
    const batch = fakeManualBatch()
    const { approve } = await batch.prepared({ ...batch.scope, selected_lot_ids: [FIRST] })
    const { run_id } = (await approve()) as { run_id: string }

    const { lots } = await project(batch)

    assert.deepEqual(
      lots.map((lot) => [
        lot.approved,
        lot.issues.map((found) => [found.code, found.subject_id, found.run_id]),
      ]),
      [
        [true, [['original_contribution_already_approved', FIRST, run_id]]],
        [false, [['source_history_unsettled', null, run_id]]],
      ],
    )
  })

  test('a warning carries the digest a dismissal must name', async () => {
    const batch = fakeManualBatch()
    batch.tables.capture_note = []

    const { lots } = await project(batch)

    for (const lot of lots) {
      const [warning] = lot.issues
      assert.deepInclude(warning, {
        code: 'no_supporting_evidence',
        severity: 'warning',
        disposition: null,
      })
      assert.match(warning!.dependency_digest!, /^[0-9a-f]{64}$/)
    }
  })

  test('a lot the operator set aside says why', async () => {
    const batch = fakeManualBatch()
    const at = new Date('2026-01-02T00:00:00.000Z')
    Object.assign(batch.tables.capture_lot![0]!, { excluded_reason: 'Broken', excluded_at: at })

    const { lots } = await project(batch)

    assert.deepEqual(lots[0]!.excluded, { reason: 'Broken', at: at.toISOString() })
    assert.notProperty(lots[1]!, 'excluded')
  })

  test('another operator’s batch does not exist', async () => {
    const batch = fakeManualBatch()
    batch.config.actorId = testId('a', 9)

    await expect(project(batch)).rejects.toMatchObject({ code: 'not_found' })
  })
})
