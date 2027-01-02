import { FIRST_PKS } from '#test/fixtures/mock-inventree/shared.ts'
import type {
  BoughtAsBasisDto,
  BoughtAsDto,
  LotBoughtAsDto,
  RestructureResultDto,
} from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { orderedBatch, ORDERED_PART } from '#test/support/ordered-batch.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'
import { applyPreviewed } from '#test/support/previewed-commands.ts'

useSystemClock()

const [CUT, REEL] = [String(ORDERED_PART), String(ORDERED_PART + 1)]
const TWO = [
  { pk: ORDERED_PART, sku: 'M-144' },
  { pk: ORDERED_PART + 1, sku: 'M-144-ND' },
]

/** An ordered batch whose Part Mouser sells as these, with what Records asks and says of its lot. */
async function boughtAs(t: TestContext, parts = TWO, extraLots = 0) {
  const batch = await orderedBatch(t, parts, extraLots)
  const { fixture, batchId, a } = batch
  const read = async (lot = a) => {
    const { status, value } = await fixture.http(`/batches/${batchId}/lots/${lot}/bought-as`)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as LotBoughtAsDto
  }
  const shown = async () => {
    const value = await read()
    return value.state === 'read' ? value : assert.fail(value.state)
  }
  const change = async (choice: BoughtAsDto | null, fields: object = {}) => {
    const { basis, chosen: base } = await shown()
    return { kind: 'choose_bought_as', lot_id: a, basis, choice, base, ...fields }
  }
  const choose = async (choice: BoughtAsDto | null) => batch.accepted(await change(choice))
  return { ...batch, read, shown, change, choose }
}

describe('lot-bought-as.service', () => {
  test('a lot that could be either is asked about until it’s said, and goes on as was said', async (t) => {
    const { a, choose, issues, plan, prepared, shown } = await boughtAs(t)
    const before = await shown()
    assert.deepInclude(before, { outcome: 'unclear', found: null, chosen: null })
    assert.deepEqual(
      before.options.map(({ choice, number, pack_size: pack, placeholder }) => [
        choice,
        number,
        pack,
        placeholder,
      ]),
      [
        [{ pk: CUT }, 'M-144', '1', false],
        [{ pk: REEL }, 'M-144-ND', '1', false],
      ],
    )
    assert.deepEqual(before.basis.part, { pk: '144' })
    assert.strictEqual((await issues())[0]!.code, 'order_supplier_part_unclear')

    await choose({ pk: REEL })
    assert.deepInclude(await shown(), {
      outcome: 'found',
      found: { pk: REEL },
      chosen: { pk: REEL },
    })
    const { purchaseOrder } = await plan(await prepared())
    assert.deepEqual(
      purchaseOrder!.lots.map((lot) => [lot.stockOperationKey, lot.supplierPart]),
      [[a, { pk: REEL }]],
    )
  })

  test('approval refuses a plan made before the choice changed', async (t) => {
    const { approve, choose, prepared } = await boughtAs(t)
    await choose({ pk: REEL })
    const preview = await prepared()
    await choose({ pk: CUT })
    const { status, value } = await approve(preview)
    assert.deepEqual([status, value.code], [409, 'stale_preparation'])
  })

  test('a chosen supplier part settles a number InvenTree can’t take, until it’s gone', async (t) => {
    const { accepted, choose, companyPart, fixture, issues, mouser, plan, prepared, sells, shown } =
      await boughtAs(t, [])
    await accepted(companyPart('supplier', { company: mouser, number: 'M-9' }))
    const planned = await shown()
    assert.deepEqual([planned.options[0]!.choice, planned.outcome], [{ number: 'M-9' }, 'found'])
    await sells([TWO[0]!])
    assert.deepInclude(await shown(), { outcome: 'unclear', found: null })
    await choose({ pk: CUT })
    const { purchaseOrder } = await plan(await prepared())
    assert.deepEqual(purchaseOrder!.lots[0]!.supplierPart, { pk: CUT })
    await fixture.db.pool.query('DELETE FROM fake_supplier_part WHERE pk = $1', [CUT])
    await sells([TWO[1]!])
    assert.deepInclude(await shown(), { outcome: 'gone', found: null })
    assert.strictEqual((await issues())[0]!.code, 'order_supplier_part_unclear')
  })

  test('two lots of one Part are told what preparing both does with the number one of them adds', async (t) => {
    const batch = await boughtAs(t, [])
    const { a, accepted, b, choose, companyPart, issues, mouser, plan, prepared, shown } = batch
    const reel = { company: mouser, number: 'M-REEL' }
    await accepted(companyPart('supplier', reel, { lot_id: b }))
    const both = [a, b]
    const lineOf = async () => {
      const { purchaseOrder } = await plan(await prepared(both))
      const [mine, theirs] = both.map(
        (lot) => purchaseOrder!.lots.find((item) => item.stockOperationKey === lot)!.supplierPart,
      )
      assert.deepEqual(mine, theirs)
    }
    const says = async (outcome: string) => {
      const value = await shown()
      assert.strictEqual(value.outcome, outcome)
      assert.deepEqual(
        value.options.map(({ choice, from_other_lot: other }) => [choice, other]),
        [[{ number: 'M-REEL' }, true]],
      )
    }

    // No number of its own.
    await says('found')
    await lineOf()

    await choose({ no_number: true })
    await says('found')
    await lineOf()

    await choose({ number: 'M-REEL' })
    await says('found')
    await lineOf()
    // Prepared without the lot that adds it, the choice is asked about and not passed over.
    const [alone] = await issues([a])
    assert.strictEqual(alone!.code, 'order_supplier_part_unclear')
    assert.include(alone!.message, 'with the lot that adds it, or after')
  })

  test('a lot adds its supplier part until InvenTree has the lot, and nothing after', async (t) => {
    const batch = await boughtAs(t, [], 1)
    const { accepted, apply, approve, b, choose, companyPart, fixture, lots, mouser } = batch
    const { prepared, shown } = batch
    // The order has to be made already: while a round makes it, no lot is asked about.
    await apply(await prepared([lots[2]!]))
    await accepted(companyPart('supplier', { company: mouser, number: 'M-REEL' }, { lot_id: b }))
    await choose({ number: 'M-REEL' })
    const waiting = await shown()
    assert.deepEqual([waiting.outcome, waiting.options[0]?.from_other_lot], ['found', true])

    const { status, value } = await approve(await prepared([b]))
    assert.strictEqual(status, 200, JSON.stringify(value))
    assert.deepEqual(await shown(), waiting)

    await applyInProcess(fixture, value.run_id as string)
    const added = await shown()
    assert.deepEqual([added.outcome, added.options[0]?.from_other_lot], ['found', false])
    await fixture.db.pool.query('DELETE FROM fake_supplier_part WHERE pk >= $1', [
      FIRST_PKS.supported,
    ])
    const deleted = await shown()
    assert.deepEqual([deleted.outcome, deleted.options], ['gone', []])
  })

  test('the lots a split or merge makes were bought as what they came from was', async (t) => {
    const { a, choose, fixture, batchId, read } = await boughtAs(t)
    await choose({ pk: REEL })
    const restructure = async (change: object) => {
      const { revision } = (await fixture.http(`/batches/${batchId}`)).value
      const body = { expected_revision: revision, change }
      const { status, value } = await applyPreviewed(
        fixture.http,
        `/batches/${batchId}/restructures`,
        body,
      )
      assert.strictEqual(status, 200, JSON.stringify(value))
      return (value as RestructureResultDto).impact.created_lots.map(({ lot_id: id }) => id!)
    }
    const chosenOf = async (lot: string) => {
      const value = await read(lot)
      return value.state === 'read' ? value.chosen : assert.fail(value.state)
    }
    const children = await restructure({
      kind: 'split_lot',
      lot_id: a,
      children: [
        { label: 'Loose', quantity: '7' },
        { label: 'Taped', quantity: '10' },
      ],
    })
    for (const child of children) {
      assert.deepEqual(await chosenOf(child), { pk: REEL })
    }
    const [merged] = await restructure({
      kind: 'merge_lots',
      lot_ids: children,
      label: 'Together',
      quantity: '17',
      part_subject_id: (await fixture.http(`/batches/${batchId}`)).value.lots.find(
        (lot: { id: string }) => lot.id === children[0],
      ).part_subject_id,
      confirm_same_physical_contribution: true,
    })
    assert.deepEqual(await chosenOf(merged!), { pk: REEL })
  })

  test('only a lot on the batch’s order is asked about, and only of the batch', async (t) => {
    const { accepted, batchId, b, fixture, ordered, read } = await boughtAs(t)
    assert.strictEqual((await read(b)).state, 'read')
    const other = await fixture.http(`/batches/${batchId}/lots/${batchId}/bought-as`)
    assert.deepEqual([other.status, other.value.code], [404, 'subject_not_found'])
    await accepted(await ordered({ enabled: false }))
    assert.deepEqual(await read(), { state: 'not_ordered' })
  })

  test('a choice for what the lot no longer is is refused', async (t) => {
    const { a, change, refused, shown } = await boughtAs(t)
    const { basis } = await shown()
    const refusedFor = async (other: Partial<BoughtAsBasisDto>) =>
      refused(await change({ pk: REEL }, { basis: { ...basis, ...other } }))
    assert.strictEqual(await refusedFor({ part: { pk: '145' } }), 'record_field_changed')
    assert.strictEqual(await refusedFor({ part: { part_subject_id: a } }), 'subject_not_found')
    assert.strictEqual(await refusedFor({ supplier: { draft_id: a } }), 'company_draft_unavailable')
    assert.strictEqual(
      await refused(await change({ pk: REEL }, { base: { pk: CUT } })),
      'record_field_changed',
    )
  })

  test('a choice counts exactly while the lot’s number is the one it was made for', async (t) => {
    const batch = await boughtAs(t)
    const { accepted, choose, companyPart, issues, mouser, shown } = batch
    const next = seededRandom(5)
    let number: string | null = null
    let said: { choice: BoughtAsDto; number: string | null } | null = null
    const steps: string[] = []
    for (let step = 0; step < 14; step += 1) {
      const saves = next() < 0.5
      if (saves) {
        const choice = pick(next, [{ pk: CUT }, { pk: REEL }, { no_number: true as const }, null])
        steps.push(`choose ${JSON.stringify(choice)}`)
        await choose(choice)
        said = choice && { choice, number }
      } else {
        const value = pick(next, ['M-9', 'M-8', null])
        steps.push(`number ${value}`)
        const given = (sku: string | null) => sku && { company: mouser, number: sku }
        const change = companyPart('supplier', given(value) as never, { base: given(number) })
        await accepted(change)
        number = value
      }
      const chosen = said?.number === number ? said.choice : null
      const { chosen: counts, outcome } = await shown()
      assert.deepEqual(counts, chosen, steps.join('; '))
      const settled = chosen !== null && 'pk' in chosen
      assert.strictEqual(outcome, settled ? 'found' : 'unclear', steps.join('; '))
      // Preparation decides as Records was told.
      if (!settled) {
        assert.include(
          (await issues()).map(({ code }) => code),
          'order_supplier_part_unclear',
          steps.join('; '),
        )
      }
    }
  })
})
