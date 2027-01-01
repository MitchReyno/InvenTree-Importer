import { FIRST_PKS } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { assert, describe, expect, test } from 'vitest'
import {
  existingPartChangeKey,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import {
  manufacturerPartAddition,
  suppliedBy,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import {
  changeOf,
  existingPartFixture,
  HELD,
  partHolds,
  reserveChanges,
  runChanges,
  writesSent,
} from '#test/support/existing-part-run.ts'
import type { Effects } from '#test/support/effects-fixture.ts'
import { assertRefusalsSettled, laterRun } from '#test/support/part-effects.ts'

useSystemClock()

describe('existing-part-changes', () => {
  async function withFixture(body: (f: Effects) => Promise<void>) {
    const f = await existingPartFixture()
    try {
      await body(f)
    } finally {
      await f.dispose()
    }
  }

  /** What a page is told of each change once the run has stopped. */
  async function results(f: Effects, runId: string, changes: ExistingPartChange[]) {
    const states = await f.states(runId)
    return changes.map((change) => {
      const state = states.find((item) => item.operationKey === existingPartChangeKey(change))!
      const run = { inactive: true, recoveryRequired: false }
      return {
        certainty: state.certainty,
        ...supportedEffectResultState(state, run, states),
      }
    })
  }

  const PARAMETER = `PATCH /api/parameter/${HELD.value.pk}/`
  const MAKER_PART = 'POST /api/company/part/manufacturer/'
  const SUPPLIER_PART = 'POST /api/company/part/'

  test('a run replaces reviewed values and adds both company parts, then its stock', async () => {
    await withFixture(async (f) => {
      const { runId } = await reserveChanges(f)
      assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

      assert.deepEqual(await partHolds(f), {
        parameters: { 5501: '4.7 kΩ', 5502: 'Military' },
        manufacturerParts: [{ number: 'MPN-1', company: 'Acme' }],
        supplierParts: [{ number: 'SKU-1', company: 'DigiKey' }],
      })
      assert.deepEqual((await writesSent(f, runId)).slice(0, 6), [
        'POST /api/company/',
        PARAMETER,
        `PATCH /api/parameter/${HELD.grade.pk}/`,
        MAKER_PART,
        SUPPLIER_PART,
        // The stock line's key scan, before its create.
        'POST /api/barcode/',
      ])
      const { rows } = await f.fixture.db.pool.query(
        'SELECT manufacturer_part AS part FROM fake_supplier_part WHERE pk >= $1',
        [FIRST_PKS.supported],
      )
      const [made] = (
        await f.fixture.db.pool.query('SELECT pk FROM fake_manufacturer_part WHERE pk >= $1', [
          FIRST_PKS.supported,
        ])
      ).rows
      assert.deepEqual(rows, [{ part: String(made.pk) }])
    })
  })

  test('a value changed since the review is kept, and the rest of the run goes on', async () => {
    await withFixture(async (f) => {
      const changes = runChanges()
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.changeOwnRecord('parameter', String(HELD.value.pk))
      const { parameters } = await partHolds(f)

      assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')

      const after = await partHolds(f)
      assert.strictEqual(after.parameters[5501], parameters[5501])
      assert.strictEqual(after.parameters[5502], 'Military')
      assert.notInclude(await writesSent(f, runId), PARAMETER)
      const [value, ...others] = await results(f, runId, changes)
      assert.deepEqual(value, {
        certainty: 'none',
        recovery_action: null,
        conflict: 'existing_value_changed',
        existing_record: { pk: '5501', value: parameters[5501]! },
      })
      assert.deepEqual(
        others.map(({ certainty }) => certainty),
        ['confirmed', 'confirmed', 'confirmed'],
      )
      assert.include(await writesSent(f, runId), 'POST /api/stock/')
    })
  })

  test('a parameter deleted since, or whose template no longer takes the value, is left', async () => {
    await withFixture(async (f) => {
      const changes = runChanges().slice(0, 2)
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.deleteOwnRecord('parameter', String(HELD.value.pk))
      await f.fixture.db.pool.query(
        "UPDATE fake_template SET choices = 'Commercial,Industrial' WHERE pk = $1",
        [HELD.grade.template],
      )
      await f.apply(runId)
      assert.deepEqual(await results(f, runId, changes), [
        { certainty: 'none', recovery_action: null, conflict: 'parameter_missing' },
        { certainty: 'none', recovery_action: null, conflict: 'parameter_value_refused' },
      ])
      assert.deepEqual((await partHolds(f)).parameters, { 5502: 'Commercial' })
    })
  })

  test('a deleted template took its parameter with it, which the list proves', async () => {
    await withFixture(async (f) => {
      const changes = [changeOf(HELD.value, '4.7 kΩ')]
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.deleteCatalogue('template', String(HELD.value.template))
      await f.apply(runId)
      const [value] = await results(f, runId, changes)
      assert.strictEqual(value!.conflict, 'parameter_missing')
    })
  })

  test('a locked Part keeps its values, though company parts are still added', async () => {
    await withFixture(async (f) => {
      const changes = runChanges()
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.lockPart('144')
      await f.apply(runId)
      const found = await results(f, runId, changes)
      assert.deepEqual(
        found.map(({ certainty, conflict }) => conflict ?? certainty),
        ['part_locked', 'part_locked', 'confirmed', 'confirmed'],
      )
      assert.deepEqual((await partHolds(f)).parameters, { 5501: '10 kΩ', 5502: 'Commercial' })
    })
  })

  test('a company part of that company, whatever its number, is never added beside', async () => {
    await withFixture(async (f) => {
      const maker = manufacturerPartAddition()
      const changes = [maker, suppliedBy(maker)]
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.seedMatch({
        manufacturerParts: [
          {
            pk: 88,
            part: 144,
            mpn: 'OTHER',
            manufacturer: HELD.maker,
            manufacturer_name: 'Intel',
          },
        ],
      })
      await f.apply(runId)

      assert.deepEqual(await results(f, runId, changes), [
        {
          certainty: 'none',
          recovery_action: null,
          conflict: 'manufacturer_part_present',
          existing_record: { pk: '88', value: 'OTHER' },
        },
        { certainty: 'none', recovery_action: null, not_sent_because: 'not_made' },
      ])
      const sent = await writesSent(f, runId)
      assert.notInclude(sent, MAKER_PART)
      assert.notInclude(sent, SUPPLIER_PART)
      assert.include(sent, 'POST /api/stock/')
    })
  })

  test('a supplier part conflict names the one the Part has', async () => {
    await withFixture(async (f) => {
      const changes = [supplierPartAddition()]
      const { runId } = await reserveChanges(f, changes)
      const held = { part: 144, supplier: HELD.supplier, supplier_name: 'DigiKey' }
      await f.fixture.fake.seedMatch({
        supplierParts: [
          { ...held, pk: 90, sku: 'OLD' },
          { ...held, pk: 91, sku: 'SKU-1' },
        ],
      })
      await f.apply(runId)
      assert.deepEqual(await results(f, runId, changes), [
        {
          certainty: 'none',
          recovery_action: null,
          conflict: 'supplier_part_present',
          existing_record: { pk: '91', value: 'SKU-1' },
        },
      ])
    })
  })

  test('a deleted maker rules out its manufacturer part, and the supplier part of it', async () => {
    await withFixture(async (f) => {
      const maker = manufacturerPartAddition()
      const changes = [maker, suppliedBy(maker), supplierPartAddition({ supplier: '74' })]
      await f.fixture.fake.seedCatalogue({
        companies: [{ pk: 74, name: 'Mouser', is_manufacturer: false, is_supplier: true }],
      })
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.deleteCatalogue('company', String(HELD.maker))
      assert.notStrictEqual((await f.apply(runId)).state, 'settled_complete')
      await f.apply(runId, { recoveryIds: await resumeAll(f, runId) })

      const found = await results(f, runId, changes)
      assert.deepEqual(found.slice(0, 2), [
        { certainty: 'none', recovery_action: null, target_deleted: true },
        { certainty: 'none', recovery_action: null, target_deleted: true },
      ])
      assert.strictEqual(found[2]!.certainty, 'confirmed')
    })
  })

  const NOT_SENT = { certainty: 'none', recovery_action: null } as const
  const notStock = (path: string) => !/stock|barcode/.test(path)

  test('a company that lost its role is a conflict, and the stock is still added', async () => {
    await withFixture(async (f) => {
      const maker = manufacturerPartAddition()
      const changes = [maker, suppliedBy(maker), supplierPartAddition({ supplier: '74' })]
      await f.fixture.fake.seedCatalogue({
        companies: [{ pk: 74, name: 'Mouser', is_manufacturer: false, is_supplier: true }],
      })
      const { runId } = await reserveChanges(f, changes)
      const { fake } = f.fixture
      await fake.setCompanyRoles(String(HELD.maker), { manufacturer: false, supplier: true })
      await fake.setCompanyRoles('74', { manufacturer: true, supplier: false })

      assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')

      assert.deepEqual(await results(f, runId, changes), [
        { ...NOT_SENT, conflict: 'company_role_missing' },
        { ...NOT_SENT, not_sent_because: 'not_made' },
        { ...NOT_SENT, conflict: 'company_role_missing' },
      ])
      const sent = await writesSent(f, runId)
      assert.isEmpty(sent.filter(notStock))
      assert.include(sent, 'POST /api/stock/')
    })
  })

  test('a Part no longer purchaseable takes no company part, and still takes the rest', async () => {
    await withFixture(async (f) => {
      const changes = [changeOf(HELD.value, '4.7 kΩ'), supplierPartAddition()]
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.setPurchaseable('144', false)

      assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')

      const [value, supplier] = await results(f, runId, changes)
      assert.strictEqual(value!.certainty, 'confirmed')
      assert.deepEqual(supplier, { ...NOT_SENT, conflict: 'part_not_purchaseable' })
      const sent = await writesSent(f, runId)
      assert.deepEqual(sent.filter(notStock), [PARAMETER])
      assert.include(sent, 'POST /api/stock/')
    })
  })

  describe('a list over the 64 KiB the journal keeps', () => {
    /** InvenTree keeps 500 characters a value (`Parameter.data`, common/models.py). */
    async function seedLargeList(f: Effects) {
      const templates = Array.from({ length: 95 }, (_, index) => 6000 + index)
      await f.fixture.fake.seedCatalogue({
        templates: [
          ...templates.map((pk) => ({ pk, name: `Note ${pk}` })),
          { pk: 13, name: 'Package' },
        ],
      })
      await f.fixture.fake.seedMatch({
        parameters: templates.map((template) => ({
          pk: template + 1000,
          template,
          data: 'Ω'.repeat(500),
          model_type: 'part',
          model_id: 144,
        })),
      })
    }

    test('still proves what a change and a fill need', async () => {
      await withFixture(async (f) => {
        await seedLargeList(f)
        const changes = [changeOf(HELD.value, '4.7 kΩ')]
        const { runId } = await f.reserve({
          existingPartChanges: changes,
          gapsFills: [
            {
              kind: 'parameter',
              partSubjectId: changes[0]!.partSubjectId,
              part: '144',
              template: '13',
              value: 'Reel',
              expected: { row: null },
            },
          ],
        })

        assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

        const { rows } = await f.fixture.db.pool.query(
          `SELECT DISTINCT response_bytes IS NULL AS dropped, response_size > 65536 AS large
           FROM executor_supported_result result
           JOIN executor_supported_intent intent ON intent.id = result.intent_id
           WHERE convert_from(intent.request_bytes, 'UTF8') LIKE '%list_part_parameters%'`,
        )
        assert.deepEqual(rows, [{ dropped: true, large: true }])
      })
    })

    test('still shows a changed value, though not what it is now', async () => {
      await withFixture(async (f) => {
        await seedLargeList(f)
        const changes = [changeOf(HELD.value, '4.7 kΩ')]
        const { runId } = await reserveChanges(f, changes)
        await f.fixture.fake.changeOwnRecord('parameter', String(HELD.value.pk))
        await f.apply(runId)
        assert.deepEqual(await results(f, runId, changes), [
          { ...NOT_SENT, conflict: 'existing_value_changed' },
        ])
      })
    })
  })

  test('a list that proves nothing stops the run before the write', async () => {
    for (const fault of ['list_count_ahead', 'read_unavailable']) {
      await withFixture(async (f) => {
        const { runId } = await reserveChanges(f, [supplierPartAddition()])
        await f.fixture.fake.fault(fault)
        await f.apply(runId)
        assert.deepEqual(await writesSent(f, runId), [], fault)
      })
    }
  })

  test('a changed value whose reply was lost is checked, never sent again', async () => {
    await withFixture(async (f) => {
      const changes = [changeOf(HELD.value, '4.7 kΩ')]
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.fault('parameter_update_lost')
      await f.apply(runId)
      const key = existingPartChangeKey(changes[0]!)
      const [lost] = await results(f, runId, changes)
      assert.deepInclude(lost, { certainty: 'unknown', recovery_action: 'verify_effect' })
      await f.fixture.fake.fault('none')

      const recovery = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [recovery] })
      assert.strictEqual((await results(f, runId, changes))[0]!.certainty, 'confirmed')
      assert.deepEqual(
        (await writesSent(f, runId)).filter((sent) => sent === PARAMETER),
        [PARAMETER],
      )
    })
  })

  describe('a change InvenTree refuses', () => {
    /** Applies the run, with `event` after `change`'s last read and before its write. */
    async function applyWith(
      f: Effects,
      runId: string,
      change: ExistingPartChange,
      event: () => Promise<unknown>,
    ) {
      return f.apply(runId, {
        checkpoint: async (phase, request, intentId) => {
          const sending = (await f.states(runId)).find((state) => state.createIntentId === intentId)
          if (
            phase === 'intent_committed' &&
            request === 'create' &&
            sending?.operationKey === existingPartChangeKey(change)
          ) {
            await event()
          }
        },
      })
    }

    test('a value is left as it was, unchecked, and the stock is still added', async () => {
      await withFixture(async (f) => {
        const changes = [changeOf(HELD.value, '4.7 kΩ')]
        const { runId } = await reserveChanges(f, changes)

        const { state } = await applyWith(f, runId, changes[0]!, () =>
          f.fixture.fake.lockPart('144'),
        )

        assert.strictEqual(state, 'settled_incomplete')
        assert.deepEqual(await results(f, runId, changes), [NOT_SENT])
        assert.deepEqual(await assertRefusalsSettled(f, runId, await f.states(runId)), [
          'parameter_change',
        ])
        assert.strictEqual((await partHolds(f)).parameters[HELD.value.pk], HELD.value.data)
        const sent = await writesSent(f, runId)
        assert.lengthOf(
          sent.filter((path) => path === PARAMETER),
          1,
        )
        assert.include(sent, 'POST /api/stock/')
        await laterRun(f)
      })
    })

    test('a manufacturer part rules out its supplier part, and the stock is still added', async () => {
      await withFixture(async (f) => {
        const maker = manufacturerPartAddition()
        const changes = [maker, suppliedBy(maker)]
        const { runId } = await reserveChanges(f, changes)

        const { state } = await applyWith(f, runId, maker, () =>
          f.fixture.fake.setCompanyRoles(String(HELD.maker), {
            manufacturer: false,
            supplier: true,
          }),
        )

        assert.strictEqual(state, 'settled_incomplete')
        assert.deepEqual(await results(f, runId, changes), [
          NOT_SENT,
          { ...NOT_SENT, not_sent_because: 'not_made' },
        ])
        assert.deepEqual(await assertRefusalsSettled(f, runId, await f.states(runId)), [
          'add_manufacturer_part',
        ])
        const sent = await writesSent(f, runId)
        assert.notInclude(sent, SUPPLIER_PART)
        assert.include(sent, 'POST /api/stock/')
        await laterRun(f)
      })
    })

    test('a supplier part settles alone', async () => {
      await withFixture(async (f) => {
        const maker = manufacturerPartAddition()
        const changes = [maker, suppliedBy(maker)]
        const { runId } = await reserveChanges(f, changes)

        const { state } = await applyWith(f, runId, changes[1]!, () =>
          f.fixture.fake.setPurchaseable('144', false),
        )

        assert.strictEqual(state, 'settled_incomplete')
        const [made, refused] = await results(f, runId, changes)
        assert.strictEqual(made!.certainty, 'confirmed')
        assert.deepEqual(refused, NOT_SENT)
        assert.deepEqual(await assertRefusalsSettled(f, runId, await f.states(runId)), [
          'add_supplier_part',
        ])
        assert.include(await writesSent(f, runId), 'POST /api/stock/')
        await laterRun(f)
      })
    })
  })

  describe('a manufacturer part whose reply was lost', () => {
    async function withLost(
      body: (f: Effects, runId: string, changes: ExistingPartChange[]) => Promise<void>,
    ) {
      await withFixture(async (f) => {
        const maker = manufacturerPartAddition()
        const changes = [maker, suppliedBy(maker)]
        const { runId } = await reserveChanges(f, changes)
        await f.fixture.fake.fault('manufacturer_part_create_lost')
        assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
        await f.fixture.fake.fault('none')
        await body(f, runId, changes)
        assert.lengthOf(
          (await writesSent(f, runId)).filter((sent) => sent === MAKER_PART),
          1,
        )
      })
    }

    test('stays unknown and holds its supplier part, until someone answers', async () => {
      await withLost(async (f, runId, changes) => {
        const [lost, waiting] = await results(f, runId, changes)
        assert.deepInclude(lost, { certainty: 'unknown', recovery_action: null })
        assert.isNotNull(lost!.effect_answers!.lost)
        assert.deepEqual(waiting, NOT_SENT)
        await expect(laterRun(f)).rejects.toThrow()
      })
    })

    test('is found by its ID, and its supplier part is then made on it', async () => {
      await withLost(async (f, runId, changes) => {
        const { rows } = await f.fixture.db.pool.query<{ pk: string }>(
          'SELECT pk::text FROM fake_manufacturer_part WHERE pk >= $1',
          [FIRST_PKS.supported],
        )
        const { pk } = rows[0]!

        await answerEffect(f, runId, existingPartChangeKey(changes[0]!), {
          kind: 'name_record',
          remotePk: pk,
        })
        await f.apply(runId, { recoveryIds: await resumeAll(f, runId) })

        assert.deepEqual(
          (await results(f, runId, changes)).map(({ certainty }) => certainty),
          ['confirmed', 'confirmed'],
        )
        const supplier = await f.fixture.db.pool.query(
          'SELECT manufacturer_part AS part FROM fake_supplier_part WHERE pk >= $1',
          [FIRST_PKS.supported],
        )
        assert.deepEqual(supplier.rows, [{ part: pk }])
      })
    })

    test('never made, or kept as it is, rules out its supplier part and lets the stock go on', async () => {
      for (const kept of [false, true]) {
        await withLost(async (f, runId, changes) => {
          const key = existingPartChangeKey(changes[0]!)
          if (kept) {
            const { rows } = await f.fixture.db.pool.query<{ pk: string }>(
              `UPDATE fake_manufacturer_part SET mpn = 'OTHER' WHERE pk >= $1 RETURNING pk::text`,
              [FIRST_PKS.supported],
            )
            const remotePk = rows[0]!.pk
            await answerEffect(f, runId, key, { kind: 'name_record', remotePk })
            await answerEffect(f, runId, key, { kind: 'keep_as_found', remotePk })
          } else {
            await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })
          }
          await f.apply(runId, { recoveryIds: await resumeAll(f, runId) })

          const [maker, supplier] = await results(f, runId, changes)
          assert.strictEqual(maker!.conflict, kept ? 'record_kept_as_found' : 'create_not_made')
          assert.deepEqual(supplier, {
            ...NOT_SENT,
            not_sent_because: kept ? 'kept_as_found' : 'not_made',
          })
          const sent = await writesSent(f, runId)
          assert.notInclude(sent, SUPPLIER_PART)
          assert.include(sent, 'POST /api/stock/')
          assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
          await laterRun(f)
        })
      }
    })
  })

  test('a changed value on a Part deleted since settles, naming the Part', async () => {
    await withFixture(async (f) => {
      const changes = [changeOf(HELD.value, '4.7 kΩ')]
      const { runId } = await reserveChanges(f, changes)
      await f.fixture.fake.fault('parameter_update_lost')
      await f.apply(runId)
      await f.fixture.fake.fault('none')
      await f.fixture.fake.deletePart('144')
      const key = existingPartChangeKey(changes[0]!)
      const recovery = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [recovery] })
      const [value] = await results(f, runId, changes)
      assert.deepEqual(value, {
        certainty: 'none',
        recovery_action: null,
        conflict: 'part_missing',
      })
    })
  })

  /** Selects every resume the run offers, as the operator would one by one. */
  async function resumeAll(f: Effects, runId: string) {
    const states = await f.states(runId)
    const run = { inactive: true, recoveryRequired: false }
    const ids: string[] = []
    for (const state of states) {
      if (supportedEffectResultState(state, run, states).recovery_action === 'resume_effect') {
        ids.push(await f.recover(runId, state.operationKey, 'resume_effect'))
      }
    }
    return ids
  }
})
