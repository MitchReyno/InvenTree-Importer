import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import {
  absenceFinding,
  companyPartAbsent,
  companyPartRows,
  isCompanyPartStep,
} from './company-part-absence.service.ts'
import type { CompanyPartKind } from './existing-part-changes.ts'

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const list = (rows: unknown[], count = rows.length) => bytes({ count, results: rows })
const part = Number(EXISTING_PART)
const maker = (manufacturer = 71) => ({
  pk: 9,
  part,
  MPN: 'A',
  manufacturer,
  manufacturer_detail: { name: 'Intel' },
  part_detail: { pk: part, name: 'Part', IPN: '', image: null },
})

useSystemClock()

const supplied = {
  pk: 8,
  part,
  SKU: 'S',
  supplier: 72,
  supplier_detail: { name: 'Mouser' },
  manufacturer_part_detail: null,
  part_detail: { pk: part, name: 'Part', IPN: '', image: null },
}

/** Asks for the company's parts, and gives the answer with what was requested and recorded. */
async function check(kind: CompanyPartKind, reply: () => Response) {
  const { plan } = changesPlan(everyChange())
  const { deps, context, tables } = await effectsRun(plan)
  const asked: object[] = []
  const transport = {
    matchList: async (_: unknown, operation: object) => {
      asked.push(operation)
      return reply()
    },
  }
  const step = { ...plan.effects.find((effect) => effect.kind === kind)!, kind }
  const role = kind === 'add_supplier_part' ? 'supplier' : 'manufacturer'
  const body = { part: EXISTING_PART, [role]: role === 'supplier' ? '72' : '71' }
  const next = await companyPartAbsent(deps, context, transport, step, body, undefined)
  const conflicts = tables.executor_supported_conflict!.map((row) => row.reason)
  return { next, asked, conflicts }
}

describe('company-part-absence', () => {
  test('a company part is sent only when the Part has none of that company', async () => {
    for (const [kind, rows, filter, reason] of [
      [
        'add_manufacturer_part',
        [maker()],
        { kind: 'list_manufacturer_parts', manufacturer: '71' },
        'manufacturer_part_present',
      ],
      [
        'add_supplier_part',
        [supplied],
        { kind: 'list_supplier_parts', supplier: '72' },
        'supplier_part_present',
      ],
    ] as const) {
      const asked = [{ ...filter, part: EXISTING_PART, limit: 100, offset: 0 }]
      assert.deepEqual(await check(kind, () => new Response(list([]))), {
        next: 'send',
        asked,
        conflicts: [],
      })
      assert.deepEqual(await check(kind, () => new Response(list([...rows]))), {
        next: 'conflict',
        asked,
        conflicts: [reason],
      })
    }
  })

  test('a refused, partial or lost list stops the run and records no conflict', async () => {
    for (const reply of [
      () => new Response(bytes({ part: ['Select a valid choice.'] }), { status: 400 }),
      () => new Response(list([], 1)),
      () => {
        throw new Error('connection dropped')
      },
    ]) {
      const { next, conflicts } = await check('add_supplier_part', reply)
      assert.deepEqual([next, conflicts], ['stop', []])
    }
  })

  test('only a whole empty list shows a company has no part', () => {
    const finding = (rows: unknown[], count?: number) =>
      absenceFinding(
        companyPartRows('add_manufacturer_part', EXISTING_PART, '71', list(rows, count))!,
      )
    assert.strictEqual(finding([]), 'absent')
    assert.strictEqual(finding([], 1), 'unknown')
    assert.strictEqual(finding([maker()], 200), 'present')
  })

  test('another company’s rows and a refusal are no list at all', () => {
    const rows = (reply: Buffer) =>
      companyPartRows('add_manufacturer_part', EXISTING_PART, '71', reply)
    assert.isNull(rows(list([maker(73)])))
    assert.isNull(rows(bytes({ manufacturer: ['Select a valid choice.'] })))
  })

  test('only the steps that add to an existing Part are checked', () => {
    assert.isTrue(isCompanyPartStep({ kind: 'add_supplier_part' }))
    assert.isFalse(isCompanyPartStep({ kind: 'supplier' }))
    assert.isFalse(isCompanyPartStep({}))
  })
})
