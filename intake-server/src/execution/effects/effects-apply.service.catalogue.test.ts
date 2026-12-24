import { assert, describe, expect, test } from 'vitest'
import { cataloguePlan, SMALL, type CatalogueRecords } from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import {
  deletedReply,
  onCreate,
  written,
  type Call,
  type Instead,
} from '#test/support/fake-inventory.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { sentCreateBody } from './effects-sent-body.service.ts'

useSystemClock()

/** Each create, in the smallest plan that has it, with the read that finds its record. */
const CREATES = [
  ['create_category', 'memory', '14001', 'get_category', SMALL.memory],
  ['create_template', 'resistance', '14101', 'get_parameter_template', SMALL.resistance],
  ['create_category_link', 'resistanceLink', '14201', 'get_category_parameter', SMALL.resistance],
  ['create_manufacturer', 'acme', '14301', 'get_company', SMALL.acme],
] as const

async function catalogueRun(records: CatalogueRecords, instead?: Instead) {
  const planned = cataloguePlan(records)
  return { ...planned, ...(await effectsRun(planned.plan, instead)) }
}
type Run = Awaited<ReturnType<typeof catalogueRun>>

const kindsSent = (run: Pick<Run, 'inventory'>) => run.inventory.writes().map(written)

/** Whether a call reads one record. */
const reads = ([method, asked]: Call, kind: string, pk: string) => {
  const { kind: named, pk: of } = (asked ?? {}) as { kind?: string; pk?: string }
  return method === 'read' && named === kind && of === pk
}

describe('effects-apply.service', () => {
  describe('a batch’s catalogue drafts', () => {
    test('are created in order, then the Part that names them, as each body is read back', async () => {
      const run = await catalogueRun({})

      assert.strictEqual((await run.apply()).state, 'settled_complete')
      assert.deepEqual(kindsSent(run), [
        'create_category',
        'create_category',
        'create_template',
        'create_category_link',
        'create_template',
        'create_category_link',
        'create_category_link',
        'create_manufacturer',
        'create_part',
        'parameter',
        'parameter',
        'parameter',
        'manufacturer',
        'supplier',
        'create_stock',
        'sendStockLink',
      ])
      const { records } = run.inventory
      assert.deepInclude(records.get('create_category:14002'), { name: 'EPROM', parent: '14001' })
      assert.deepInclude(records.get('create_category_link:14203'), {
        category: '14002',
        template: '11',
      })
      assert.deepInclude(records.get('create_part:8101'), {
        category: '14002',
        copy_category_parameters: false,
      })
      assert.deepInclude(records.get('other:9101'), { template: '14101', data: '10' })
      assert.deepInclude(records.get('other:9104'), { manufacturer: '14301', part: '8101' })

      const states = await run.states()
      const sent = run.inventory.writes().filter(([method]) => method === 'sendSupported')
      const steps = [...run.plan.effects, ...run.plan.operations].filter(
        (step) => !('kind' in step) || step.kind !== 'link_stock_barcode',
      )
      assert.lengthOf(sent, steps.length)
      for (const [index, step] of steps.entries()) {
        const state = states.find(({ operationKey }) => operationKey === step.operationKey)!
        const body = await sentCreateBody(run.pool, run.context.runId, run.plan, step, state)
        assert.deepEqual<unknown>(body, JSON.parse(sent[index]![2] as string))
      }
    })

    test('a create with no answer stops the run before anything that needs it', async () => {
      for (const [kind, name, , , records] of CREATES) {
        const run = await catalogueRun(records, onCreate(kind, 'drop'))

        assert.strictEqual((await run.apply()).state, 'recovery_required', kind)
        assert.strictEqual(kindsSent(run).at(-1), kind)
        assert.deepInclude(await run.state(run.keys[name]), { certainty: 'unknown' })
        const sent = run.inventory.writes().length

        await run.apply()
        assert.lengthOf(run.inventory.writes(), sent, 'nothing is sent again')
      }
    })

    test('a refusal names its fields, settles, and rules out what needed it', async () => {
      const units = caseNamed('template_create_units_invalid').response
      const twice = caseNamed('category_create_duplicate_under_parent').response
      for (const [kind, name, reply, refusedFields] of [
        ['create_template', 'resistance', units, ['units']],
        ['create_category', 'memory', twice, []],
      ] as const) {
        const run = await catalogueRun(SMALL[name], onCreate(kind, reply))

        assert.strictEqual((await run.apply()).state, 'settled_incomplete')
        assert.isNull(run.tables.executor_guard![0]!.active_run, 'it frees its source')
        assert.deepInclude(await run.state(run.keys[name]), {
          certainty: 'none',
          rejected: true,
          refusedFields: [...refusedFields],
        })
        assert.lengthOf(
          kindsSent(run).filter((sent) => sent === kind),
          1,
        )
        assert.notInclude(kindsSent(run), 'create_part')
        assert.strictEqual((await run.state(run.keys.createPart)).ruledOutBy, 'not_made')
        const sent = run.inventory.writes().length

        await run.apply()
        assert.lengthOf(run.inventory.writes(), sent, 'nothing is sent again')
      }
    })

    test('one whose reply named only its record is settled by reading it', async () => {
      for (const [kind, name, pk, , records] of CREATES) {
        const run = await catalogueRun(records, onCreate(kind, { status: 201, body: { pk } }))
        await run.apply()
        assert.deepInclude(await run.state(run.keys[name]), { certainty: 'unknown' })
        const sent = run.inventory.writes().length

        await run.apply([await run.recover(run.keys[name], 'verify_effect')])

        assert.deepInclude(
          await run.state(run.keys[name]),
          { certainty: 'confirmed', verification: 'matches' },
          kind,
        )
        assert.lengthOf(run.inventory.writes(), sent)
      }
    })

    test('one deleted before it was confirmed rules out what needs it', async () => {
      for (const [kind, name, pk, , records] of CREATES) {
        const lost = onCreate(kind, { status: 201, body: { pk } })
        const run = await catalogueRun(records, (call) =>
          call[0] === 'readSupported' && call[1] === kind ? deletedReply(kind) : lost(call),
        )
        await run.apply()
        const settled = await run.apply([await run.recover(run.keys[name], 'verify_effect')])

        assert.strictEqual(settled.state, 'settled_incomplete')
        assert.deepInclude(await run.state(run.keys[name]), {
          certainty: 'none',
          conflict: 'own_record_missing',
        })
        assert.isTrue((await run.state(run.keys.createPart)).targetDeleted, kind)
        assert.isTrue((await run.state(run.keys.stock)).targetDeleted, kind)
        assert.strictEqual(kindsSent(run).at(-1), kind)
      }
    })

    test('a confirmed one found deleted before the Part rules out the Part', async () => {
      for (const [kind, name, pk, read, records] of CREATES) {
        // The link's own read of its template passes; the Part's read then finds the record gone.
        const last = kind === 'create_template' ? 'create_category_link:14201' : `${kind}:${pk}`
        const run: Run = await catalogueRun(records, (call) =>
          reads(call, read, pk) && run.inventory.records.has(last) ? deletedReply(kind) : undefined,
        )
        assert.strictEqual((await run.apply()).state, 'settled_incomplete')

        assert.deepInclude(await run.state(run.keys[name]), {
          certainty: 'confirmed',
          recordDeleted: true,
        })
        assert.isTrue((await run.state(run.keys.createPart)).targetDeleted, kind)
        assert.isTrue((await run.state(run.keys.stock)).targetDeleted, kind)
        assert.notInclude(kindsSent(run), 'create_part')
        assert.notInclude(kindsSent(run), 'create_stock')
      }
    })

    test('a parent found deleted before a create rules out all below it', async () => {
      const run = await catalogueRun({}, (call) =>
        reads(call, 'get_category', '81') ? deletedReply('create_category') : undefined,
      )
      await run.apply()

      for (const name of ['memory', 'eprom', 'gradeLink', 'createPart', 'stock'] as const) {
        assert.isTrue((await run.state(run.keys[name])).targetDeleted, name)
      }
      // The run stopped there; a manufacturer names nothing, so it can still be resumed.
      await run.apply([await run.recover(run.keys.acme, 'resume_effect')])
      assert.strictEqual((await run.state(run.keys.acme)).certainty, 'confirmed')
    })

    test('one found changed since holds what needs it until it is checked again', async () => {
      let renamed = true
      const run: Run = await catalogueRun(SMALL.memory, (call) => {
        const [method] = call
        if (method === 'readSupported' && renamed) {
          return { status: 200, body: { pk: '14001', name: 'Memories', parent: 81 } }
        }
        // The Part's own read is refused once, so the run stops before it.
        return reads(call, 'get_category', '14001') && renamed
          ? { status: 403, body: { detail: 'No permission.' } }
          : undefined
      })
      const { createPart, memory } = run.keys
      await run.apply()
      await run.apply([await run.recover(memory, 'verify_effect')])
      assert.isTrue((await run.state(createPart)).dependencyUnconfirmed)
      await expect(run.recover(createPart, 'resume_effect')).rejects.toThrow(
        'effect_create_not_recoverable',
      )

      renamed = false
      await run.apply([await run.recover(memory, 'verify_effect')])
      await run.apply([await run.recover(createPart, 'resume_effect')])
      assert.strictEqual(kindsSent(run).at(-1), 'create_part')
    })

    test('an unreadable parent proves nothing, so nothing is sent or ruled out', async () => {
      const run = await catalogueRun(SMALL.memory, ([method]) =>
        method === 'read' ? { status: 403, body: { detail: 'No permission.' } } : undefined,
      )
      await run.apply()

      assert.lengthOf(run.inventory.writes(), 0)
      assert.isFalse((await run.state(run.keys.memory)).targetDeleted)
    })
  })
})
