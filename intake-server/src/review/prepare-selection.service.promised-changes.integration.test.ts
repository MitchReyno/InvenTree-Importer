import { FIRST_PKS } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { CHANGE_PROMISES, type ChangePromise } from '@invimport/contracts'
import { answerEffect } from '#test/support/create-answers.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { finishRound } from '#test/support/losing-rounds.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'

useSystemClock()

const { tolerance, grade, power, maker, supplier } = PART_144
const MOVED = '7%'

type Batch = Awaited<ReturnType<typeof releasedBatch>>
type Step = Awaited<ReturnType<Batch['states']>>[number]

/**
 * A round that is refused the lot's stock, so the lot can go again; `meanwhile` is what someone does
 * in InvenTree between its approval and its sends.
 */
async function released(batch: Batch, meanwhile: () => Promise<unknown> = async () => {}) {
  await batch.price(REFUSED_PRICE)
  const runId = await batch.approved(await batch.prepared())
  await meanwhile()
  await batch.apply(runId)
  await batch.price(TAKEN_PRICE)
  const states = await batch.states(runId)
  return (kind: Step['kind']) => states.find((state) => state.kind === kind)!
}

async function valueBatch(t: TestContext) {
  const batch = await releasedBatch(t)
  await batch.accepted(batch.valueChange(tolerance, '1%'))
  return batch
}

/** Someone deletes the parameter a value replaces. */
const deleteTolerance = ({ fixture }: Batch) =>
  fixture.db.pool.query('DELETE FROM fake_parameter WHERE pk = $1', [tolerance.pk])

async function supplierBatch(t: TestContext) {
  const batch = await releasedBatch(t)
  const choice = { company: await batch.company(supplier), number: 'SKU-1' }
  await batch.accepted(batch.companyPart('supplier', choice))
  const clear = () => batch.accepted(batch.companyPart('supplier', null, { base: choice }))
  return { ...batch, choice, clear }
}

/** A lot that fills the Part's missing power, which InvenTree gives a value or loses by hand. */
async function fillBatch(t: TestContext) {
  const batch = await releasedBatch(t, { option: 'fill_gaps_1' })
  const fill = (value: string | null, base: string | null = null) => ({
    ...batch.valueChange({ pk: 1, template: power, data: 'x' }, value, { base }),
    expected: undefined,
  })
  await batch.accepted(fill('0.1 W'))
  const match = async () => {
    const path = `/batches/${batch.batchId}/match/checks`
    const { status } = await batch.fixture.http(path, { lot_ids: [batch.a] })
    assert.strictEqual(status, 202)
    await batch.decide(batch.a)
  }
  return { ...batch, fill, match }
}

/** The Part's manufacturer part from Yageo, as InvenTree has it, and the lot's choice of another. */
async function otherNumber(t: TestContext) {
  const batch = await releasedBatch(t)
  const choice = { company: await batch.company(maker), number: 'MPN-1' }
  await batch.accepted(batch.companyPart('manufacturer', choice))
  const seed = () =>
    batch.fake.seedMatch({
      manufacturerParts: [
        {
          pk: 601,
          part: 144,
          mpn: 'MPN-2',
          manufacturer: maker.pk,
          manufacturer_name: maker.name,
        },
      ],
    })
  await released(batch, seed)
  assert.deepEqual(await batch.codes(), ['company_part_present'])
  return { ...batch, choice }
}

/**
 * A round that kept the one record of `kind` as someone had changed it, its `column` now
 * `found`, and was refused the stock. Gives the record's ID.
 */
async function keptRound(
  batch: Batch,
  {
    kind,
    fault,
    table,
    column,
    found,
  }: Record<'kind' | 'fault' | 'table' | 'column' | 'found', string>,
) {
  const { fake, fixture } = batch
  const { pool } = fixture.db
  await batch.price(REFUSED_PRICE)
  const runId = await batch.approved(await batch.prepared())
  await fake.fault(fault as Parameters<typeof fake.fault>[0])
  await batch.apply(runId)
  await fake.fault('none')
  const lost = (await batch.states(runId)).find((state) => state.kind === kind)!
  const { rows } = await pool.query(
    `UPDATE ${table} SET ${column} = $1 WHERE pk >= $2 RETURNING pk::text`,
    [found, FIRST_PKS.supported],
  )
  const remotePk = rows[0].pk as string
  await answerEffect(batch, runId, lost.operationKey, { kind: 'name_record', remotePk })
  await answerEffect(batch, runId, lost.operationKey, { kind: 'keep_as_found', remotePk })
  await finishRound(pool, batch, runId)
  await batch.price(TAKEN_PRICE)
  return remotePk
}

const keptSupplier = (batch: Batch, column = 'sku', found = 'SKU-9') =>
  keptRound(batch, {
    kind: 'add_supplier_part',
    fault: 'supplier_part_create_lost',
    table: 'fake_supplier_part',
    column,
    found,
  })

const keptFill = (batch: Batch) =>
  keptRound(batch, {
    kind: 'parameter_fill',
    fault: 'parameter_fill_drop',
    table: 'fake_parameter',
    column: 'data',
    found: '0.25 W',
  })

/**
 * A round that kept the value it was to write over, which holds `found` when it is checked: as it
 * was, for a PATCH that never landed. The round was refused the stock.
 */
async function keptValue(
  batch: Batch,
  kind: 'parameter_change' | 'parameter_fill',
  row: { pk: number },
  found: string,
) {
  const { fake, fixture } = batch
  await batch.price(REFUSED_PRICE)
  const runId = await batch.approved(await batch.prepared())
  await fake.fault('parameter_fill_drop')
  await batch.apply(runId)
  await fake.fault('none')
  await batch.setValue(row, found)
  const { operationKey } = (await batch.states(runId)).find((state) => state.kind === kind)!
  const recoveryIds = [await batch.recover(runId, operationKey, 'verify_effect')]
  await batch.apply(runId, { recoveryIds })
  const answer = { kind: 'keep_as_found', remotePk: String(row.pk) } as const
  await answerEffect(batch, runId, operationKey, answer)
  await finishRound(fixture.db.pool, batch, runId)
  const kept = (await batch.states(runId)).find((state) => state.kind === kind)!
  assert.strictEqual(kept.conflict, 'record_kept_as_found')
  await batch.price(TAKEN_PRICE)
}

/** The next round stops on another value there, until it is confirmed over or cleared. */
async function assertMoved(batch: Batch) {
  assert.deepEqual(await batch.codes(), ['existing_value_changed'])

  const moved = { ...tolerance, data: MOVED }
  await batch.accepted(batch.valueChange(moved, '1%', { base: '1%' }))
  assert.include(await batch.planned(), 'parameter_change')

  await batch.accepted(batch.valueChange(moved, null, { base: '1%' }))
  assert.notInclude(await batch.planned(), 'parameter_change')
}

type Case = (t: TestContext) => Promise<void>

/** A promise made in more than one state has a case for each. */
const CASES: Record<ChangePromise, Case | Record<string, Case>> = {
  confirmed_or_cleared: {
    async 'its value was changed first'(t) {
      const batch = await valueBatch(t)
      const step = await released(batch, () => batch.setValue(tolerance, MOVED))
      assert.strictEqual(step('parameter_change').conflict, 'existing_value_changed')
      await assertMoved(batch)
    },
    async 'another value was kept as found'(t) {
      const batch = await valueBatch(t)
      await keptValue(batch, 'parameter_change', tolerance, MOVED)
      await assertMoved(batch)
    },
  },

  cleared: {
    async 'its parameter is gone'(t) {
      const batch = await valueBatch(t)
      const step = await released(batch, () => deleteTolerance(batch))
      assert.strictEqual(step('parameter_change').conflict, 'parameter_missing')
      assert.deepEqual(await batch.codes(), ['existing_value_gone'])

      await batch.accepted(batch.valueChange(tolerance, null, { base: '1%' }))

      assert.notInclude(await batch.planned(), 'parameter_change')
    },
    async 'someone filled it in'(t) {
      const batch = await fillBatch(t)
      const step = await released(batch, () =>
        batch.fake.seedMatch({
          parameters: [
            { pk: 3009, template: power, data: '0.25 W', model_type: 'part', model_id: 144 },
          ],
        }),
      )
      assert.strictEqual(step('parameter_fill').conflict, 'parameter_present')
      assert.deepEqual(await batch.codes(), ['parameter_fill_no_longer_missing'])

      await batch.accepted(batch.fill(null, '0.1 W'))

      assert.notInclude(await batch.planned(), 'parameter_fill')
    },
    async 'a filled value was kept as found, and is there still'(t) {
      const batch = await fillBatch(t)
      await keptFill(batch)
      assert.deepEqual(await batch.codes(), ['parameter_fill_no_longer_missing'])

      await batch.accepted(batch.fill(null, '0.1 W'))

      assert.notInclude(await batch.planned(), 'parameter_fill')
    },
  },

  cleared_first: {
    async 'its Part has another number'(t) {
      const { accepted, companyPart, choice, planned } = await otherNumber(t)

      await accepted(companyPart('manufacturer', null, { base: choice }))

      assert.notInclude(await planned(), 'add_manufacturer_part')
    },
    async 'a company part was kept as found, and is there still'(t) {
      const batch = await supplierBatch(t)
      await keptSupplier(batch)
      assert.deepEqual(await batch.codes(), ['company_part_present'])

      await batch.clear()

      assert.notInclude(await batch.planned(), 'add_supplier_part')
    },
    async 'a round made it, and its parameter is gone since'(t) {
      const batch = await valueBatch(t)
      const step = await released(batch)
      assert.strictEqual(step('parameter_change').certainty, 'confirmed')
      await deleteTolerance(batch)
      assert.deepEqual(await batch.codes(), ['existing_value_gone'])

      await batch.accepted(batch.valueChange(tolerance, null, { base: '1%' }))

      assert.notInclude(await batch.planned(), 'parameter_change')
    },
  },

  async number_chosen(t) {
    const { accepted, companyPart, choice, planned } = await otherNumber(t)

    await accepted(companyPart('manufacturer', { ...choice, number: 'MPN-2' }, { base: choice }))

    assert.notInclude(await planned(), 'add_manufacturer_part')
  },

  async held_already(t) {
    const batch = await releasedBatch(t)
    const choice = { company: await batch.company(maker), number: 'MPN-1' }
    await batch.accepted(batch.companyPart('manufacturer', choice))
    const step = await released(batch)
    assert.strictEqual(step('add_manufacturer_part').certainty, 'confirmed')

    assert.notInclude(await batch.planned(), 'add_manufacturer_part')
  },

  async one_per_company(t) {
    await otherNumber(t)
  },

  async part_unlocked(t) {
    const batch = await valueBatch(t)
    const step = await released(batch, () => batch.fake.lockPart('144'))
    assert.strictEqual(step('parameter_change').conflict, 'part_locked')
    assert.include(await batch.codes(), 'part_locked')

    await batch.fake.lockPart('144', false)

    assert.include(await batch.planned(), 'parameter_change')
  },

  async part_purchaseable(t) {
    const batch = await supplierBatch(t)
    const step = await released(batch, () => batch.fake.setPurchaseable('144', false))
    assert.strictEqual(step('add_supplier_part').conflict, 'part_not_purchaseable')
    assert.include(await batch.codes(), 'part_not_purchaseable')

    await batch.fake.setPurchaseable('144', true)

    assert.include(await batch.planned(), 'add_supplier_part')
  },

  other_or_fixed: {
    async 'a company without its role'(t) {
      const batch = await supplierBatch(t)
      const { accepted, companyPart, company, choice, fake } = batch
      const isSupplier = (pk: number, is: boolean) =>
        fake.setCompanyRoles(String(pk), { manufacturer: pk === maker.pk, supplier: is })
      const step = await released(batch, () => isSupplier(supplier.pk, false))
      assert.strictEqual(step('add_supplier_part').conflict, 'company_role_missing')
      assert.isNotEmpty(await batch.codes())

      await isSupplier(supplier.pk, true)
      assert.include(await batch.planned(), 'add_supplier_part')

      await isSupplier(supplier.pk, false)
      await isSupplier(maker.pk, true)
      const other = { company: await company(maker), number: 'SKU-2' }
      await accepted(companyPart('supplier', other, { base: choice }))
      assert.include(await batch.planned(), 'add_supplier_part')
    },
    async 'a value InvenTree refused'(t) {
      const batch = await valueBatch(t)
      const step = await released(batch, () => batch.fake.fault('reject_parameter'))
      assert.isTrue(step('parameter_change').rejected)

      // It takes the value once whatever refused it there is fixed.
      await batch.fake.fault('none')
      assert.include(await batch.planned(), 'parameter_change')

      await batch.accepted(batch.valueChange(tolerance, '2%', { base: '1%' }))
      assert.include(await batch.planned(), 'parameter_change')
    },
    async 'a value its template no longer takes'(t) {
      const batch = await releasedBatch(t)
      const choices = (to: string) =>
        batch.fixture.db.pool.query('UPDATE fake_template SET choices = $2 WHERE pk = $1', [
          grade.template,
          to,
        ])
      await batch.accepted(batch.valueChange(grade, 'Military'))
      const step = await released(batch, () => choices('Commercial,Industrial'))
      assert.strictEqual(step('parameter_change').conflict, 'parameter_value_refused')
      assert.deepEqual(await batch.codes(), ['parameter_value_refused'])

      await choices('Commercial,Industrial,Military')
      assert.include(await batch.planned(), 'parameter_change')

      await choices('Commercial,Industrial')
      await batch.accepted(batch.valueChange(grade, 'Industrial', { base: 'Military' }))
      assert.include(await batch.planned(), 'parameter_change')
    },
  },

  checked_again: {
    async 'a changed value, back as it was'(t) {
      const batch = await valueBatch(t)
      await released(batch, () => batch.setValue(tolerance, MOVED))

      await batch.setValue(tolerance, tolerance.data)

      assert.include(await batch.planned(), 'parameter_change')
    },
    async 'a filled value whose empty parameter was deleted'(t) {
      const batch = await fillBatch(t)
      await batch.fake.seedMatch({
        parameters: [{ pk: 3009, template: power, data: '', model_type: 'part', model_id: 144 }],
      })
      const step = await released(batch, () =>
        batch.fixture.db.pool.query('DELETE FROM fake_parameter WHERE pk = 3009'),
      )
      assert.strictEqual(step('parameter_fill').conflict, 'parameter_missing')

      assert.include(await batch.planned(), 'parameter_fill')
    },
  },

  kept_sent_again: {
    async 'a changed value InvenTree never saved'(t) {
      const batch = await valueBatch(t)
      await keptValue(batch, 'parameter_change', tolerance, tolerance.data)

      assert.include(await batch.planned(), 'parameter_change')

      await batch.accepted(batch.valueChange(tolerance, null, { base: '1%' }))
      assert.notInclude(await batch.planned(), 'parameter_change')
    },
    async 'a value over an empty one, which InvenTree never saved'(t) {
      const batch = await fillBatch(t)
      const empty = { pk: 3009, template: power, data: '' }
      await batch.fake.seedMatch({ parameters: [{ ...empty, model_type: 'part', model_id: 144 }] })
      await keptValue(batch, 'parameter_fill', empty, '')

      assert.include(await batch.planned(), 'parameter_fill')

      await batch.accepted(batch.fill(null, '0.1 W'))
      assert.notInclude(await batch.planned(), 'parameter_fill')
    },
    async 'a company part that is another company’s'(t) {
      const batch = await supplierBatch(t)
      await batch.fake.setCompanyRoles(String(maker.pk), { manufacturer: true, supplier: true })
      await keptSupplier(batch, 'supplier', String(maker.pk))

      assert.include(await batch.planned(), 'add_supplier_part')
    },
    async 'a company part'(t) {
      const batch = await supplierBatch(t)
      const remotePk = await keptSupplier(batch)
      await batch.fake.deleteOwnRecord('supplier', remotePk)

      assert.include(await batch.planned(), 'add_supplier_part')

      await batch.clear()
      assert.notInclude(await batch.planned(), 'add_supplier_part')
    },
    async 'a filled value'(t) {
      const batch = await fillBatch(t)
      const remotePk = await keptFill(batch)
      await batch.fake.deleteOwnRecord('parameter', remotePk)

      assert.include(await batch.planned(), 'parameter_fill')

      await batch.accepted(batch.fill(null, '0.1 W'))
      assert.notInclude(await batch.planned(), 'parameter_fill')
    },
  },

  undone_confirmed: {
    async 'a changed value'(t) {
      const batch = await valueBatch(t)
      const step = await released(batch)
      assert.strictEqual(step('parameter_change').certainty, 'confirmed')
      await batch.setValue(tolerance, tolerance.data)
      assert.deepEqual(await batch.codes(), ['made_change_undone'])

      await batch.accepted(batch.valueChange(tolerance, '1%', { base: '1%' }))
      assert.include(await batch.planned(), 'parameter_change')

      await batch.accepted(batch.valueChange(tolerance, null, { base: '1%' }))
      assert.notInclude(await batch.planned(), 'parameter_change')
    },
    async 'a company part'(t) {
      const batch = await supplierBatch(t)
      const step = await released(batch)
      await batch.fake.deleteOwnRecord('supplier', step('add_supplier_part').remotePks[0]!)
      assert.deepEqual(await batch.codes(), ['made_change_undone'])

      await batch.accepted(batch.companyPart('supplier', batch.choice, { base: batch.choice }))
      assert.include(await batch.planned(), 'add_supplier_part')

      await batch.clear()
      assert.notInclude(await batch.planned(), 'add_supplier_part')
    },
  },

  async matched_again(t) {
    const batch = await fillBatch(t)
    const step = await released(batch)
    await batch.match()
    await batch.fake.deleteOwnRecord('parameter', step('parameter_fill').remotePks[0]!)
    assert.deepEqual(await batch.codes(), ['made_change_undone'])

    await batch.match()
    await batch.accepted(batch.fill('0.1 W', '0.1 W'))

    assert.include(await batch.planned(), 'parameter_fill')
  },

  async sent_if_gone(t) {
    const batch = await fillBatch(t)
    const step = await released(batch)

    await batch.accepted(batch.fill('0.1 W', '0.1 W'))
    assert.notInclude(await batch.planned(), 'parameter_fill')

    await batch.fake.deleteOwnRecord('parameter', step('parameter_fill').remotePks[0]!)
    assert.include(await batch.planned(), 'parameter_fill')
  },
}

describe('what the pages promise of a change to an existing Part', () => {
  for (const [key, promise] of Object.entries(CHANGE_PROMISES)) {
    const kept = CASES[key as ChangePromise]
    if (typeof kept === 'function') {
      test(promise, kept)
      continue
    }
    for (const [state, each] of Object.entries(kept)) {
      test(`${promise}: ${state}`, each)
    }
  }
})
