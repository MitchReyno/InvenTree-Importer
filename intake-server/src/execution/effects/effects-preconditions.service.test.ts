import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun, LATER_RUN, recordsOf } from '#test/support/effects-run.ts'
import { deletedReply, written, type Call, type Fields } from '#test/support/fake-inventory.ts'
import { newRecordsPlan, type NewRecords } from '#test/support/new-records-plan.ts'

useSystemClock()

type Asked = { kind: string; pk: string }
const asked = ([method, given]: Call) => (method === 'read' ? (given as Asked) : null)

/** Runs new records with the catalogue record `kind` answered as `reply`, once `when` allows. */
async function run(
  kind: string,
  reply: { status: number; body: unknown } | 'drop',
  when: (inventory: { records: Map<string, Fields> }) => boolean = () => true,
  makes: NewRecords['makes'] = 'part',
) {
  const { plan } = newRecordsPlan({ makes, tags: ['smd'] })
  const started: Awaited<ReturnType<typeof effectsRun>> = await effectsRun(plan, (call) =>
    asked(call)?.kind === kind && when(started.inventory) ? reply : undefined,
  )
  const settled = await started.apply()
  const made = started.inventory
    .writes()
    .map(([method, sent]) => (method === 'sendSupported' ? sent : method))
  return { made, state: settled.state }
}
const EFFECTS = ['create_part', 'parameter', 'manufacturer', 'supplier', 'sendPartAttachment']
const partMade = ({ records }: { records: Map<string, Fields> }) => records.has('create_part:8101')

describe('effects-preconditions.service', () => {
  test('a new location needs its parent', async () => {
    const { made, state } = await run('get_location', { status: 404, body: {} }, undefined, 'all')

    assert.deepEqual([made, state], [[], 'settled_incomplete'])
  })

  test('a deleted parent rules out the new location and the stock placed in it', async () => {
    const { plan, keys } = newRecordsPlan({ makes: 'all' })
    const started = await effectsRun(plan, (call) =>
      asked(call)?.kind === 'get_location' ? deletedReply('create_location') : undefined,
    )
    assert.strictEqual((await started.apply()).state, 'settled_incomplete')
    for (const [key, ruledOut] of [
      [keys.createLocation, true],
      [keys.newStock, true],
      [keys.createCompany, false],
    ] as const) {
      assert.strictEqual((await started.state(key)).targetDeleted, ruledOut)
    }
    await expect(started.recover(keys.createLocation, 'resume_effect')).rejects.toThrow()
  })

  test('a new Part needs its catalogue still as it was mapped', async () => {
    for (const [kind, reply] of [
      ['get_category', { status: 404, body: {} }],
      ['get_category', { status: 200, body: { pk: '82', name: 'Capacitors' } }],
      ['get_category', 'drop'],
      ['get_parameter_template', { status: 200, body: { pk: '11', name: 'Resistance' } }],
      [
        'get_parameter_template',
        { status: 200, body: { pk: '11', name: 'R', model_type: 'part.part', enabled: false } },
      ],
      [
        'get_category_parameter',
        { status: 200, body: { pk: '31', category: '82', template: '11' } },
      ],
      [
        'get_company',
        {
          status: 200,
          body: { pk: '71', name: 'Shop', is_manufacturer: false, is_supplier: true },
        },
      ],
    ] as const) {
      const { made } = await run(kind, reply)
      assert.deepEqual(made, [], `${kind} ${JSON.stringify(reply)}`)
    }
  })

  test('a parameter needs a template that still takes Parts', async () => {
    for (const change of [{ enabled: false }, { model_type: 'company.company' }]) {
      const body = { pk: '11', name: 'Resistance', model_type: 'part.part', enabled: true }
      const { made } = await run(
        'get_parameter_template',
        { status: 200, body: { ...body, ...change } },
        partMade,
      )
      assert.deepEqual(made, ['create_part'])
    }
  })

  test('a maker or seller needs a company that still is one', async () => {
    const company = { pk: '71', name: 'Acme', is_manufacturer: false, is_supplier: true }
    const maker = await run('get_company', { status: 200, body: company }, partMade)
    assert.deepEqual(maker.made, ['create_part', 'parameter'])

    const seller = { pk: '72', name: 'Shop', is_manufacturer: true, is_supplier: false }
    const { plan } = newRecordsPlan({ makes: 'part' })
    const started = await effectsRun(plan, (call) => {
      const read = asked(call)
      const now = read?.kind === 'get_company' && read.pk === '72' && partMade(started.inventory)
      return now ? { status: 200, body: seller } : undefined
    })
    await started.apply()
    assert.strictEqual(started.inventory.writes().at(-1)![1], 'manufacturer')
  })

  describe('a parameter, maker or seller', () => {
    const sent = ['create_part', 'parameter', 'manufacturer', 'supplier']
    /** Answers `asks`'s reads as `reply` once the write before `kind` is made. */
    async function stoppedAt(kind: string, asks: string, reply: { status: number; body: unknown }) {
      const { plan, keys } = newRecordsPlan({ makes: 'part' })
      const started: Awaited<ReturnType<typeof effectsRun>> = await effectsRun(plan, (call) => {
        const [method, given] = call
        const read = method === 'readSupported' ? given : asked(call)?.kind
        const due = started.inventory.writes().length === sent.indexOf(kind)
        return read === asks && due ? reply : undefined
      })
      const settled = await started.apply()
      assert.strictEqual(settled.state, 'settled_incomplete')
      const made = started.inventory.writes().map(([, given]) => given)
      return { ...started, keys, made }
    }

    test('is not sent once its new Part is gone, and nothing else is either', async () => {
      for (const kind of sent.slice(1)) {
        const { keys, made, state } = await stoppedAt(kind, 'get_part', deletedReply('create_part'))
        assert.deepEqual(made, sent.slice(0, sent.indexOf(kind)), kind)
        assert.ok((await state(keys.newStock)).targetDeleted, kind)
      }
    })

    test('waits for a Part that cannot be read, or answers as another', async () => {
      for (const reply of [
        { status: 503, body: {} },
        { status: 200, body: { pk: '8102', name: 'New Part' } },
      ]) {
        for (const kind of sent.slice(1)) {
          const { keys, made, recover } = await stoppedAt(kind, 'get_part', reply)
          assert.deepEqual(made, sent.slice(0, sent.indexOf(kind)), kind)
          await recover(keys[kind as 'parameter' | 'manufacturer' | 'supplier'], 'resume_effect')
        }
      }
    })

    test('a seller needs its maker’s record still there, on the same Part', async () => {
      const gone = await stoppedAt('supplier', 'manufacturer', deletedReply('manufacturer'))
      assert.deepEqual(gone.made, sent.slice(0, 3))
      assert.ok((await gone.state(gone.keys.supplier)).targetDeleted)
      assert.ok(!(await gone.state(gone.keys.newStock)).targetDeleted)

      const moved = { status: 200, body: { pk: '9102', part: '8109' } }
      const { keys, made, state } = await stoppedAt('supplier', 'manufacturer', moved)
      assert.deepEqual(made, sent.slice(0, 3))
      assert.ok(!(await state(keys.supplier)).targetDeleted)
    })
  })

  test('stock on a new Part needs it still as it was made', async () => {
    const part = { pk: '8101', name: 'New Part', category: '81', tags: ['smd'] }
    const changes = [{ name: 'Renamed' }, { category: '82' }, { category: null }, { tags: [] }]
    for (const change of changes) {
      const { made } = await run('get_tagged_part', { status: 200, body: { ...part, ...change } })
      assert.deepEqual(made, EFFECTS, JSON.stringify(change))
    }
    // Tags added since do not matter.
    const more = await run('get_tagged_part', {
      status: 200,
      body: { ...part, tags: ['smd', 'reel'] },
    })
    assert.include(more.made, 'create_stock')
  })

  test('a record in no location asks for none', async () => {
    const { plan } = newRecordsPlan({ unplaced: true })
    const { apply, inventory } = await effectsRun(plan)

    assert.strictEqual((await apply()).state, 'settled_complete')
    const locations = inventory.calls.map(asked).filter((read) => read?.kind === 'get_location')
    assert.deepEqual(
      locations.map((read) => read!.pk),
      ['12001'],
    )
  })

  test('stock needs its location', async () => {
    const { made } = await run('get_location', { status: 404, body: {} }, partMade)

    assert.deepEqual(made, EFFECTS)
  })

  describe('stock on a Part with a file from an earlier run', () => {
    async function later(changed: boolean) {
      const planned = newRecordsPlan({ makes: 'file' })
      const first = await effectsRun(planned.plan)
      await first.apply()
      const second = newRecordsPlan({
        makes: 'file',
        earlier: await recordsOf(first, planned),
        lines: 20,
      })
      await first.approveLater(second.plan)
      if (changed) {
        const [path] = first.inventory.files.keys()
        first.inventory.files.set(path!, Buffer.from('another file'))
      }
      const before = first.inventory.writes().length
      await first.applyRun(LATER_RUN.runId, second.plan)
      const reads = first.tables
        .executor_supported_intent!.filter(
          (row) => row.run_id === LATER_RUN.runId && row.kind === 'read',
        )
        .map((row) => JSON.parse(String(row.request_bytes)))
      return { made: first.inventory.writes().slice(before), reads, planned }
    }

    test('checks that file first, against the run that sent it', async () => {
      const { made, reads, planned } = await later(false)

      assert.lengthOf(
        made.filter((write) => written(write) === 'create_stock'),
        2,
      )
      const checks = reads.filter(({ kind }) => kind === 'get_part_attachment')
      assert.lengthOf(checks, 1)
      assert.deepInclude(checks[0], { pk: '13001', partPk: '8101' })
      assert.isString(checks[0].originalIntentId)
      assert.isNull(planned.transfer.prior)
    })

    test('is not made once the file has changed', async () => {
      assert.lengthOf((await later(true)).made, 0)
    })
  })
})
