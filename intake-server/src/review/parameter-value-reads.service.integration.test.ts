import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { catalogueBatch, COMPONENTS } from '#test/support/catalogue-batch.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

const GRADE = 5002
const SERIAL = 5003
const RESISTANCE = 5004
const LIST = 7

describe('a new Part’s values against InvenTree’s own lists', () => {
  test('one outside a selection list blocks its lot, and one in it is sent', async (t) => {
    const { capture, fake, useTemplate, issues, prepared, applied, tree, sent } =
      await catalogueBatch(t)
    await fake.seedCatalogue({
      templates: [
        // A list replaces the choices beside it.
        { pk: GRADE, name: 'Range', choices: 'Industrial', selectionlist: LIST },
      ],
      selectionEntries: [
        { pk: 1, list: LIST, value: 'Commercial' },
        { pk: 2, list: LIST, value: 'Industrial', active: false },
      ],
    })
    for (const value of ['Industrial', 'commercial']) {
      await useTemplate(String(GRADE), value)
      const [issue, ...others] = await issues()
      assert.isEmpty(others)
      assert.deepEqual([issue!.code, issue!.lot_id], ['catalogue_value_refused', capture.a.id])
      assert.include(issue!.message, `“${value}”: it isn’t in use in the selection list`)
    }
    await useTemplate(String(GRADE), 'Commercial')
    const preview = await prepared()
    assert.isTrue((await tree(preview)).complete)
    await applied(preview)
    assert.strictEqual((await sent('/api/parameter/'))[0]!.data, 'Commercial')
  })

  test('one another Part has blocks its lot, by that Part, when it can be read', async (t) => {
    const { fake, useTemplate, issues, prepared, applied, tree } = await catalogueBatch(t)
    await fake.seedCatalogue({
      templates: [
        { pk: SERIAL, name: 'Serial', unique: 1 },
        { pk: RESISTANCE, name: 'Pull-up', units: 'ohm', unique: 1 },
      ],
    })
    const row = { model_type: 'part', model_id: 29 }
    await fake.seedMatch({
      parts: [{ pk: 29, name: 'Existing Part 29', category: COMPONENTS }],
      parameters: [
        { pk: 3001, template: SERIAL, data: 'SN-1', ...row },
        { pk: 3002, template: RESISTANCE, data: '1 kΩ', ...row },
      ],
    })
    for (const [pk, value] of [
      [SERIAL, 'sn-1'],
      [RESISTANCE, '1000'],
    ] as const) {
      await useTemplate(String(pk), value)
      const [issue, ...others] = await issues()
      assert.isEmpty(others)
      assert.strictEqual(issue!.code, 'catalogue_value_refused')
      assert.include(issue!.message, `“${value}”`)
      assert.include(issue!.message, 'Part #29 has it')
    }

    await useTemplate(String(SERIAL), 'SN-2')
    await fake.fault('list_count_ahead')
    const unread = (await issues()).find(({ message }) => message.includes('Serial'))
    assert.strictEqual(unread?.code, 'inventory_read_unavailable')
    await fake.fault('none')
    const preview = await prepared()
    assert.isTrue((await tree(preview)).complete)
    await applied(preview)
  })

  test('two rounds given one value: the second is told InvenTree refused it', async (t) => {
    const batch = await catalogueBatch(t)
    const { capture, fake, fixture, addLotIn, useTemplate, useTemplateIn } = batch
    const { issues, prepared, applied, approve } = batch
    await fake.seedCatalogue({ templates: [{ pk: SERIAL, name: 'Serial', unique: 1 }] })
    const other = await addLotIn(String(COMPONENTS))
    await useTemplate(String(SERIAL), 'SN-1')
    await useTemplateIn(other, String(SERIAL), 'SN-1')
    // Prepared together, one of the two is blocked and names the other.
    const [repeated, ...others] = await issues([capture.a.id, other])
    assert.isEmpty(others)
    assert.strictEqual(repeated!.code, 'catalogue_value_refused')
    const name = repeated!.lot_id === other ? 'NMC27C256' : 'HM6116'
    assert.include(repeated!.message, `the new Part “${name}” has it`)

    const second = await prepared([other])
    await applied(await prepared([capture.a.id]))
    const { status, value } = await approve(second)
    assert.strictEqual(status, 200, JSON.stringify(value))
    const runId = value.run_id as string
    const { state } = await applyInProcess(fixture, runId)
    assert.notStrictEqual(state, 'settled_complete')
    const { states } = importRounds(fixture, batch)
    // The run's row says InvenTree refused the value (`refusalText`, frontend catalogue-results.ts).
    assert.deepEqual(
      (await states(runId)).flatMap(({ kind, rejected, refusedFields: fields }) =>
        rejected ? [[kind, ...fields]] : [],
      ),
      [['parameter', 'data']],
    )
  })
})
