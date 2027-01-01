import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import type { ManualPreviewDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { importRounds, REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { confirmImages, crops } from '#test/support/stage-images.ts'
import {
  answer,
  draftLots,
  res0144,
  settle,
  stageFixture,
} from '#test/support/stage-preparation.ts'
import { snapshotOf, prepare, prepared } from '#test/support/batch-routes.ts'
import { MPN, MAKER } from '#test/support/known-parts.ts'
import { applyPreviewed } from '#test/support/previewed-commands.ts'

useSystemClock()

/**
 * Two lots of one new Part, whose first round made the Part and was refused the first lot's stock.
 * Where Match found Part 144 for them, each was decided a new Part.
 */
async function partMade(t: TestContext, found = false) {
  const records = found ? res0144() : { categories: [{ pk: 81, name: 'Components' }] }
  const fixture = await stageFixture(t, records)
  const maker = { pk: Number(MAKER), name: 'Yageo', is_manufacturer: true, is_supplier: false }
  await fixture.fake.seedCatalogue({ companies: [maker] })
  const { capture, batchId, lots } = await draftLots(fixture)
  const [a, b] = lots as [string, string]
  await settle(fixture)
  for (const lot of lots) {
    if (found) {
      await answer(fixture, batchId, lot, 'new_part')
    }
    const [part, stock] = await crops(fixture, batchId, lot, 2)
    await confirmImages(fixture, batchId, lot, part!, [stock!])
  }
  await settle(fixture)
  const price = async (to: typeof REFUSED_PRICE | typeof TAKEN_PRICE) => {
    const held = (await snapshotOf(fixture, batchId)).stock.lots.find((lot) => lot.lot_id === a)
    const base = { price: held?.price ?? { mode: 'inherit' } }
    await capture.edit({ kind: 'lot', id: a, stock: { price: to, base } })
  }
  const approve = (preview: ManualPreviewDto) =>
    fixture.http(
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
  const { round } = importRounds(fixture, {
    prepared: (selected = [a]) => prepared(fixture, batchId, selected),
    approve,
  })
  const issues = async (lot = a) => {
    const result = await prepare(fixture, batchId, [lot])
    return result.status === 'blocked' ? result.issues : []
  }

  await price(REFUSED_PRICE)
  const first = await round()
  const step = (kind: string) => first.states.find((state) => state.kind === kind)!
  assert.strictEqual(step('create_part').certainty, 'confirmed')
  assert.isTrue(step('create_stock').rejected)
  await price(TAKEN_PRICE)
  return { capture, fixture, batchId, a, b, round, issues, pk: step('create_part').remotePks[0]! }
}

describe('preparing a lot whose Part an earlier round made', () => {
  test('the next rounds add its stock, and a lot sharing its draft, to that Part', async (t) => {
    const { fixture, a, b, round, pk } = await partMade(t)

    for (const lot of [a, b]) {
      const { result, states } = await round([lot])
      assert.notInclude(
        states.map(({ kind }) => kind),
        'create_part',
      )
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    }
    assert.deepEqual(
      (await fixture.fake.items()).map((item) => String(item.part)),
      [pk, pk],
    )
  })

  test('a lot decided a new Part keeps to the one made for it, until Match shows it and it’s declined', async (t) => {
    const { fixture, batchId, a, b, round, issues, pk } = await partMade(t, true)

    const { result } = await round([a])
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    assert.deepEqual(
      (await fixture.fake.items()).map((item) => String(item.part)),
      [pk],
    )
    assert.deepEqual(await issues(b), [])

    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [b] })
    await settle(fixture)
    await answer(fixture, batchId, b, 'new_part')
    assert.deepEqual(
      (await issues(b)).map(({ code }) => code),
      ['match_target_disagrees'],
    )
  })

  test('another Part with its number still stops it', async (t) => {
    const { fixture, issues } = await partMade(t)
    await fixture.fake.seedMatch({
      parts: [{ pk: 77, name: 'Spare 0603' }],
      manufacturerParts: [
        { pk: 78, part: 77, mpn: MPN, manufacturer: Number(MAKER), manufacturer_name: 'Yageo' },
      ],
    })

    const found = await issues()

    assert.deepEqual(
      found.map(({ code }) => code),
      ['match_part_not_covered'],
    )
    assert.include(found[0]!.message, 'Spare 0603 now matches')
  })

  test('its Part renamed in InvenTree stops it, naming the lot', async (t) => {
    const { fixture, a, issues, pk } = await partMade(t)
    await fixture.db.pool.query(
      `UPDATE fake_part SET body = body || '{"name": "Renamed"}' WHERE pk = $1`,
      [pk],
    )

    const [found, ...others] = await issues()

    assert.isEmpty(others)
    assert.deepInclude(found, { code: 'target_choice_changed', lot_id: a })
    assert.include(found!.message, `made for “${MPN}” has another name`)
  })

  test('its Part gone from InvenTree stops it, and a new Part in its place is made', async (t) => {
    const { capture, fixture, batchId, a, round, issues, pk } = await partMade(t)
    const { choice } = (await snapshotOf(fixture, batchId)).parts.find(
      ({ id }) => id === capture.partId,
    )!
    await fixture.fake.deletePart(pk)

    assert.deepEqual(
      (await issues()).map(({ code, lot_id: lot, message }) => ({ code, lot, message })),
      [
        {
          code: 'inventory_read_unavailable',
          lot: a,
          message: `The Part an earlier round made for “${MPN}” couldn’t be read in InvenTree. Prepare again. If it was deleted there, move this lot to a new Part proposal in Review.`,
        },
      ],
    )

    const { revision } = await snapshotOf(fixture, batchId)
    const moved = await applyPreviewed(fixture.http, `/batches/${batchId}/restructures`, {
      expected_revision: revision,
      change: {
        kind: 'move_lots',
        lot_ids: [a],
        destination: { kind: 'new', label: 'Made again' },
      },
    })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const now = await snapshotOf(fixture, batchId)
    const draft = now.lots.find(({ id }) => id === a)!.part_subject_id!
    assert.notStrictEqual(draft, capture.partId)
    const drafted = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: now.revision,
      change: { kind: 'part', id: draft, choice },
    })
    assert.strictEqual(drafted.status, 200, JSON.stringify(drafted.value))
    await settle(fixture)

    const { result, states } = await round([a])
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const again = states.find(({ kind }) => kind === 'create_part')!.remotePks[0]!
    assert.notStrictEqual(again, pk)
    assert.deepEqual(
      (await fixture.fake.items()).map((item) => String(item.part)),
      [again],
    )
  })

  test('a draft renumbered since is no longer the Part that round made', async (t) => {
    const { capture, fixture, batchId, a } = await partMade(t)
    const { parts } = await snapshotOf(fixture, batchId)
    const { choice } = parts.find(({ id }) => id === capture.partId)!
    assert(choice?.mode === 'create')
    const manufacturer = { ...choice.spec.manufacturer!, mpn: 'RC0603FR-0720KL' }
    const spec = { ...choice.spec, manufacturer }
    await capture.edit({ kind: 'part', id: capture.partId, choice: { ...choice, spec } })
    await settle(fixture)
    const { revision } = await snapshotOf(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: [a] }
    await fixture.http(`/batches/${batchId}/reviews`, scope)

    const { status, value } = await fixture.http(`/batches/${batchId}/preparations`, scope)

    assert.deepEqual([status, value.code], [409, 'prior_part_spec_changed'])
  })
})
