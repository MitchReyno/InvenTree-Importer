import { assert, describe, test } from 'vitest'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import type { TemplateValues } from '#/inventory/parameter-values.ts'
import { unreadRecords } from '#test/support/unread-records.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { readChangeFacts, type ChangeReads } from './change-reads.service.ts'

useSystemClock()

const FAILED = { kind: 'unavailable', reason: 'status' } as const
const RULES: TemplateValues = {
  checkbox: false,
  choices: [],
  units: null,
  selectionList: null,
  unique: 'none',
}

interface Held {
  parameters?: { pk: string; template: string; data: string }[]
  /** MPNs or SKUs, by row PK. */
  company?: Record<string, string | null>
  /** The comments of manufacturer part 3001's files. */
  attachments?: string[]
  /** The total a list states, when it isn't what it brought. */
  count?: number
  /** Lists that fail. */
  refused?: string[]
  locked?: boolean
  purchaseable?: boolean
  /** The Part's own detail fails. */
  unread?: boolean
  template?: MatchRecordResult<{ pk: string; values: typeof RULES }>
  roles?: { name?: string; manufacturer?: boolean; supplier?: boolean } | null
}

/** InvenTree as `held` says, and what was read of it, in order. */
function target({
  parameters = [],
  company = {},
  attachments = [],
  count,
  refused = [],
  ...held
}: Held = {}) {
  const read: string[] = []
  const reader = {
    ...unreadRecords,
    targetContextId: 'context',
    async list({ kind }: { kind: string }) {
      read.push(kind)
      if (refused.includes(kind)) {
        return FAILED
      }
      if (kind === 'list_manufacturer_part_attachments') {
        const owner = { model_type: 'manufacturerpart', model_id: '3001' }
        const files = attachments.map((comment, index) => ({ pk: `${index}`, comment, ...owner }))
        return { kind: 'found', count: count ?? files.length, rows: files }
      }
      const rows =
        kind === 'list_part_parameters'
          ? parameters
          : Object.entries(company).map(([pk, number]) => ({ pk, MPN: number, SKU: number }))
      const scoped = rows.map((row) => ({ ...row, model_type: 'part.part', model_id: '144' }))
      return { kind: 'found', count: count ?? rows.length, rows: scoped }
    },
    async partFlags(pk: string) {
      read.push('part')
      const { locked = false, purchaseable = true } = held
      return held.unread ? FAILED : { kind: 'found', value: { pk, locked, purchaseable } }
    },
    async template(pk: string) {
      read.push('template')
      return held.template ?? { kind: 'found', value: { pk, values: RULES } }
    },
    async company(pk: string) {
      read.push('company')
      return held.roles === null
        ? { kind: 'not_found' }
        : {
            kind: 'found',
            value: { pk, name: 'Acme', manufacturer: true, supplier: true, ...held.roles },
          }
    },
  } as unknown as MatchReader
  return { reader, read }
}

const DEADLINE = Number.MAX_SAFE_INTEGER
const row = { pk: '55', template: '12', data: '10 kΩ' }
const change = { template: '12', value: '4.7 kΩ', expected: { row: '55', data: '10 kΩ' } }
const fill = { ...change, expected: null }
const maker = { role: 'manufacturer', pk: '71', name: 'Acme', number: 'MPN-1' } as const
const supplier = { ...maker, role: 'supplier' } as const

async function parameterState(held: Held, parameter: ChangeReads['parameters'][number] = change) {
  const { reader } = target(held)
  const reads = { part: '144', parameters: [parameter], companies: [] }
  return (await readChangeFacts(reader, reads, DEADLINE)).parameters[0]!.state
}

async function company(held: Held, choice: ChangeReads['companies'][number] = maker) {
  const { reader } = target(held)
  const reads = { part: '144', parameters: [], companies: [choice] }
  const { role: _role, ...fact } = (await readChangeFacts(reader, reads, DEADLINE)).companies[0]!
  return fact
}

describe('change-reads.service', () => {
  test('a value is expected only while its own row still holds what Review showed', async () => {
    const list = 'list_part_parameters'
    const cases: [Held, string][] = [
      [{ parameters: [row] }, 'expected'],
      [{ parameters: [{ ...row, data: '10 kΩ ' }] }, 'changed'],
      [{ parameters: [{ ...row, pk: '56' }] }, 'changed'],
      // Records has nothing to confirm a value over.
      [{ parameters: [] }, 'gone'],
      [{ parameters: [{ ...row, data: ' ' }] }, 'gone'],
      [{ parameters: [{ ...row, data: 'x'.repeat(501) }] }, 'gone'],
      [{ parameters: [{ ...row, data: '4.7 kΩ' }] }, 'held'],
      // A list that isn't whole shows a changed row, but not one gone.
      [{ parameters: [{ ...row, data: '1' }], count: 101 }, 'changed'],
      [{ parameters: [], count: 101 }, 'unknown'],
      [{ parameters: [row], refused: [list] }, 'unknown'],
      [{ parameters: [row], locked: true }, 'locked'],
      [{ parameters: [row], unread: true }, 'unknown'],
      [{ parameters: [row], template: { kind: 'not_found' } }, 'template_deleted'],
      [{ parameters: [row], template: FAILED }, 'unknown'],
    ]
    for (const [held, state] of cases) {
      assert.strictEqual(await parameterState(held), state, JSON.stringify(held))
    }
  })

  test('a fill an earlier round made is held only while the Part has it', async () => {
    const made = { ...fill, made: true }
    const cases: [Held, ChangeReads['parameters'][number], string][] = [
      [{ parameters: [{ ...row, data: '4.7 kΩ' }] }, made, 'held'],
      [{ parameters: [row] }, made, 'expected'],
      [{ parameters: [] }, made, 'expected'],
      [{ refused: ['list_part_parameters'] }, made, 'unknown'],
      [{ refused: ['list_part_parameters'] }, fill, 'expected'],
    ]
    for (const [held, parameter, state] of cases) {
      assert.strictEqual(await parameterState(held, parameter), state, JSON.stringify(held))
    }
  })

  test('a value that moved is kept for the issue, only where one other value was read', async () => {
    const cases: [Held, string | undefined][] = [
      [{ parameters: [{ ...row, data: '1 kΩ' }] }, '1 kΩ'],
      // Someone made the row again.
      [{ parameters: [{ ...row, pk: '56', data: '1 kΩ' }] }, '1 kΩ'],
      [{ parameters: [{ ...row, pk: '56' }] }, undefined],
      // Neither of two speaks for the parameter.
      [
        {
          parameters: [
            { ...row, data: '1 kΩ' },
            { ...row, pk: '56', data: '2 kΩ' },
          ],
        },
        undefined,
      ],
    ]
    for (const [held, value] of cases) {
      const { reader } = target(held)
      const reads = { part: '144', parameters: [change], companies: [] }
      const { parameters } = await readChangeFacts(reader, reads, DEADLINE)
      assert.deepEqual(parameters, [
        { template: '12', state: 'changed', ...(value === undefined ? {} : { held: value }) },
      ])
    }
  })

  test('only the first value that moved is kept, so the validation stays in its bound', async () => {
    const { reader } = target({
      parameters: ['12', '13', '14'].map((template, at) => ({
        pk: String(at + 55),
        template,
        data: at === 0 ? change.value : '1 kΩ',
      })),
    })
    const parameters = ['12', '13', '14'].map((template, at) => ({
      ...change,
      template,
      expected: { ...change.expected, row: String(at + 55) },
    }))
    const facts = await readChangeFacts(
      reader,
      { part: '144', parameters, companies: [] },
      DEADLINE,
    )
    assert.deepEqual(facts.parameters, [
      { template: '12', state: 'held' },
      { template: '13', state: 'changed', held: '1 kΩ' },
      { template: '14', state: 'changed' },
    ])
  })

  test('a value its template wouldn’t keep is refused, for a fill as for a change', async () => {
    const values = { ...RULES, choices: ['10 kΩ'] }
    const template: Held['template'] = { kind: 'found', value: { pk: '12', values } }
    for (const parameter of [change, fill]) {
      assert.strictEqual(
        await parameterState({ parameters: [row], template }, parameter),
        'refused',
      )
      assert.strictEqual(
        await parameterState({ parameters: [row], locked: true }, parameter),
        'locked',
      )
    }
    assert.strictEqual(await parameterState({}, fill), 'expected')
    // Nothing was there to change, so its template is what went.
    const gone = { template: { kind: 'not_found' } } as const
    assert.strictEqual(await parameterState(gone, fill), 'template_deleted')
  })

  test('a manufacturer part’s datasheet is read only when one is to be added to it', async () => {
    const wanted = { ...maker, datasheet: true } as const
    const held = { company: { 3001: 'MPN-1' } }
    assert.notProperty(await company(held), 'datasheet')
    assert.notProperty(await company({}, wanted), 'datasheet')
    assert.notProperty(await company({ company: { 3001: 'OTHER' } }, wanted), 'datasheet')

    const list = 'list_manufacturer_part_attachments'
    const cases: [Held, string][] = [
      [{ attachments: [] }, 'absent'],
      [{ attachments: ['Drawing'] }, 'absent'],
      [{ attachments: ['Datasheet from the maker'] }, 'present'],
      [{ refused: [list] }, 'unknown'],
    ]
    for (const [files, datasheet] of cases) {
      const fact = await company({ ...held, ...files }, wanted)
      assert.deepEqual([fact.state, fact.datasheet], ['held', datasheet])
    }
  })

  test('nothing more is read of a value already held', async () => {
    const held = target({ parameters: [{ ...row, data: '4.7 kΩ' }] })
    const reads = { part: '144', parameters: [change], companies: [] }
    await readChangeFacts(held.reader, reads, DEADLINE)
    assert.deepEqual(held.read, ['list_part_parameters'])

    const companies = target()
    await readChangeFacts(
      companies.reader,
      { part: '144', parameters: [], companies: [maker] },
      DEADLINE,
    )
    assert.deepEqual(companies.read, ['part', 'company', 'list_manufacturer_parts'])
  })

  test('only a whole empty list proves a company has no part', async () => {
    const none = { row: null, number: null }
    for (const [choice, list] of [
      [maker, 'list_manufacturer_parts'],
      [supplier, 'list_supplier_parts'],
    ] as const) {
      assert.deepEqual(await company({}, choice), { ...none, state: 'absent' })
      assert.deepEqual(await company({ count: 1 }, choice), { ...none, state: 'unknown' })
      assert.deepEqual(await company({ refused: [list] }, choice), { ...none, state: 'unknown' })
      assert.deepEqual(await company({ company: { 31: 'X-1', 32: 'MPN-1' }, count: 200 }, choice), {
        state: 'held',
        row: '32',
        number: 'MPN-1',
      })
      assert.deepEqual(await company({ company: { 31: 'X-1' } }, choice), {
        state: 'other',
        row: '31',
        number: 'X-1',
      })
    }
    assert.deepEqual(await company({ company: { 31: null } }), {
      state: 'other',
      row: '31',
      number: null,
    })
  })

  test('a company deleted, renamed or without the role is no longer the one chosen', async () => {
    const changed = { row: null, number: null, state: 'changed' } as const
    for (const roles of [null, { name: 'Acme Ltd' }, { manufacturer: false }]) {
      assert.deepEqual(await company({ roles }), changed)
    }
    assert.strictEqual((await company({ roles: { supplier: false } }, supplier)).state, 'changed')
    assert.strictEqual((await company({ roles: { supplier: false } })).state, 'absent')
    // One an earlier run made may be renamed.
    const renamed = { roles: { name: 'Acme Ltd' } }
    assert.strictEqual((await company(renamed, { ...maker, name: null })).state, 'absent')
  })

  const drafted = { ...maker, pk: null, name: null }

  test('a maker not made yet has no parts, so only the Part is read', async () => {
    const { reader, read } = target()
    const reads = { part: '144', parameters: [], companies: [drafted] }
    const { companies } = await readChangeFacts(reader, reads, DEADLINE)
    assert.strictEqual(companies[0]!.state, 'absent')
    assert.deepEqual(read, ['part'])
  })

  test('a Part that isn’t purchaseable takes no company’s part, made yet or not', async () => {
    const none = { row: null, number: null }
    for (const choice of [maker, supplier, drafted]) {
      const refused = await company({ purchaseable: false }, choice)
      assert.deepEqual(refused, { ...none, state: 'not_purchaseable' })
      assert.deepEqual(await company({ unread: true }, choice), { ...none, state: 'unknown' })
    }
    const parameters = { parameters: [row], purchaseable: false }
    assert.strictEqual(await parameterState(parameters), 'expected')
  })

  test('without a reader, or once the budget is spent, nothing is proved', async (t) => {
    const reads = { part: '144', parameters: [change], companies: [maker] }
    const facts = await readChangeFacts(undefined, reads, DEADLINE)
    assert.deepEqual(
      [...facts.parameters, ...facts.companies].map(({ state }) => state),
      ['unknown', 'unknown'],
    )

    const manual = manualClock()
    useClock(t, manual.clock)
    const timeouts: (number | undefined)[] = []
    const late = {
      ...unreadRecords,
      targetContextId: 'context',
      list: async (_operation: unknown, timeoutMs?: number) => {
        timeouts.push(timeoutMs)
        return FAILED
      },
    } as unknown as MatchReader
    await readChangeFacts(late, reads, manual.clock.now() - 5)
    assert.deepEqual(timeouts, [1])
  })
})
