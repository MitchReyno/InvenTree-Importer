import type { PoolClient } from 'pg'
import { validate, type ManualIssueDto } from '@invimport/contracts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { DRAFTED_SPEC, lotEffect, partBinding } from '#test/support/catalogue-plan.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { listReadJournal } from '#test/support/list-read-journal.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { TemplateValues } from '#/inventory/parameter-values.ts'
import type { MatchListOperation } from '#/inventory/transport.ts'
import {
  observeParameterValues,
  requireParameterValueReads,
} from './parameter-value-reads.service.ts'

const [LOT, OTHER_LOT] = [id(101), id(102)]
const SCOPE = { batchId: id(1), commandId: id(2) }
const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const TEMPLATE = '11'
const EXISTING = DRAFTED_SPEC.parameters.find(
  ({ template }) => 'pk' in template && template.pk === TEMPLATE,
)!
const ANY: TemplateValues = {
  checkbox: false,
  choices: [],
  units: null,
  selectionList: null,
  unique: 'none',
}

type Kind = MatchListOperation['kind']
type Answer = { rows: object[]; count?: number } | null
type Lists = Partial<Record<Kind, Answer | ((operation: MatchListOperation) => Answer)>>

/** InvenTree's lists, by kind; one not given is empty and null can't be read. */
function inventory(lists: Lists) {
  const asked: MatchListOperation[] = []
  const reader = {
    targetContextId: id(3),
    async list(operation: MatchListOperation) {
      asked.push(operation)
      const given = lists[operation.kind]
      const answer = typeof given === 'function' ? given(operation) : given
      return answer === null
        ? { kind: 'unavailable', reason: 'status' }
        : { kind: 'found', rows: [], count: answer?.rows.length ?? 0, ...answer }
    },
  } as unknown as MatchReader
  return { reader, asked }
}

const part = (value: string, subject = id(401), name = 'Part') =>
  partBinding({ ...DRAFTED_SPEC, name, parameters: [{ ...EXISTING, value }] }, null, subject)

async function observed(
  t: TestContext,
  rules: Partial<TemplateValues>,
  value: string,
  lists: Lists = {},
  { parts = [part(value)], label = 'Grade' } = {},
) {
  useClock(t, manualClock().clock)
  const { reader, asked } = inventory(lists)
  const journal = listReadJournal()
  const lots = [LOT, OTHER_LOT]
  const effects = parts.map((one, at) => lotEffect(lots[at]!, one))
  const issues = await observeParameterValues(
    journal.pool,
    reader,
    SCOPE,
    { material: { effects }, parts, catalogue: [] },
    new Map([[TEMPLATE, { label, values: { ...ANY, ...rules } }]]),
    10_000,
  )
  issues.forEach((issue) => validate('ManualIssue', issue))
  return { issues, asked, kinds: asked.map(({ kind }) => kind), journal, parts }
}
const said = ({ issues }: { issues: ManualIssueDto[] }) =>
  issues.map(({ code, message }) => `${code}: ${message}`)

/** Parts whose value is the same number, more than are each read. */
const MORE_PARTS = { rows: ['1', '2', '3', '4', '5'].map((pk) => ({ pk })), count: 9 }
const entry = (value: string) => ({ pk: '1', list: '7', value, active: true })
const held = (data: string, model_type = 'part.part', model_id = '29') => ({
  pk: '3001',
  template: TEMPLATE,
  model_type,
  model_id,
  data,
})

describe('the lists a new Part’s values are checked against', () => {
  test('are read only for a template that has one, and a value it could take', async (t) => {
    assert.isEmpty((await observed(t, {}, 'Military')).asked)
    assert.isEmpty((await observed(t, { selectionList: '7', units: 'V' }, 'high')).asked)
    const made = partBinding(part('Military').spec, PRIOR)
    const { asked } = await observed(t, { selectionList: '7' }, '', {}, { parts: [made] })
    assert.isEmpty(asked)
  })

  test('a selection list takes only a value in use, in the same case', async (t) => {
    const listed = { list_selection_entries: { rows: [entry('Military')] } }
    const rules = { selectionList: '7' }
    const taken = await observed(t, rules, ' Military ', listed)
    assert.isEmpty(taken.issues)
    assert.deepEqual(taken.asked, [
      {
        kind: 'list_selection_entries',
        selection_list: '7',
        value: 'Military',
        limit: 100,
        offset: 0,
      },
    ])
    const [refused, ...others] = said(await observed(t, rules, 'military', listed))
    assert.isEmpty(others)
    assert.include(refused, 'catalogue_value_refused: InvenTree would refuse “military”')
  })

  test('a selection list with nothing in use takes any value', async (t) => {
    const { issues, asked } = await observed(t, { selectionList: '7' }, 'Military')
    assert.isEmpty(issues)
    assert.lengthOf(asked, 2)
  })

  test('a value put in use between the two reads is taken', async (t) => {
    const lists = {
      list_selection_entries: (operation: MatchListOperation) => ({
        rows: 'value' in operation ? [] : [entry('Military')],
      }),
    }
    assert.isEmpty((await observed(t, { selectionList: '7' }, 'Military', lists)).issues)
  })

  test('a list that can’t be read says to prepare again', async (t) => {
    const search = { search_template_values: null }
    const counted = {
      list_selection_entries: (operation: MatchListOperation) => ({
        rows: [],
        count: 'value' in operation ? 0 : 3,
      }),
    }
    const second = {
      list_selection_entries: (operation: MatchListOperation) =>
        'value' in operation ? { rows: [] } : null,
    }
    for (const [rules, value, lists] of [
      [{ selectionList: '7' }, 'A', { list_selection_entries: null }],
      [{ selectionList: '7' }, 'A', second],
      [{ selectionList: '7' }, 'A', counted],
      [{ unique: 'parts' }, 'A', search],
      [{ unique: 'parts' }, '1', { list_parts_by_value: null }],
      [
        { unique: 'parts' },
        '1',
        { list_parts_by_value: { rows: [{ pk: '29' }] }, list_part_parameters: null },
      ],
    ] as [Partial<TemplateValues>, string, Lists][]) {
      const [text] = said(await observed(t, rules, value, lists))
      assert.match(text!, /^inventory_read_unavailable: .*; prepare again\.$/)
    }
  })

  test('text a template takes once is refused in any case, on the records its rule covers', async (t) => {
    const rows = [held('AB-10'), { ...held('ab-1', 'company.company'), pk: '3002' }]
    const lists = { search_template_values: { rows } }
    assert.isEmpty((await observed(t, { unique: 'parts' }, 'AB-1', lists)).issues)
    const [other] = said(await observed(t, { unique: 'all' }, 'AB-1', lists))
    assert.include(other, 'takes each value once, and another record has it')
    const onPart = { search_template_values: { rows: [held('ab-1')] } }
    const result = await observed(t, { unique: 'parts' }, 'AB-1', onPart)
    assert.include(said(result)[0], 'catalogue_value_refused')
    assert.include(said(result)[0], 'Part #29 has it')
    assert.deepEqual(result.kinds, ['search_template_values'])
  })

  test('a plain number is looked for by value, however many values hold its digits', async (t) => {
    const lists = {
      list_parts_by_value: { rows: [{ pk: '29' }] },
      list_part_parameters: { rows: [held('1.0')] },
      search_template_values: { rows: [held('10')], count: 900 },
    }
    const free = await observed(t, { unique: 'parts' }, '1', lists)
    assert.isEmpty(free.issues)
    assert.deepEqual(free.kinds, ['list_parts_by_value', 'list_part_parameters'])
    const taken = { ...lists, list_part_parameters: { rows: [held('1')] } }
    assert.include(said(await observed(t, { unique: 'parts' }, '1', taken))[0], 'Part #29 has it')
  })

  test('a number with units is refused however it is written', async (t) => {
    const rules = { unique: 'parts', units: 'ohm' } as const
    const { issues, kinds } = await observed(t, rules, '1 kΩ', {
      list_parts_by_value: { rows: [{ pk: '29' }] },
    })
    assert.include(issues[0]!.message, 'Part #29 has it')
    assert.deepEqual(kinds, ['list_parts_by_value'])
    const all = await observed(t, { ...rules, unique: 'all' }, '1 kΩ')
    assert.isEmpty(all.issues)
    assert.deepEqual(all.kinds, ['list_parts_by_value', 'search_template_values'])
  })

  test('a checkbox’s word is never looked for by value, which finds every Part ticked alike', async (t) => {
    const { issues, kinds } = await observed(t, { unique: 'parts', checkbox: true }, '1', {
      list_parts_by_value: { rows: [], count: 900 },
      search_template_values: { rows: [held('True')] },
    })
    assert.isEmpty(issues)
    assert.deepEqual(kinds, ['search_template_values'])
  })

  test('text too common to check says what to change, not to prepare again', async (t) => {
    const lists = {
      search_template_values: (operation: MatchListOperation) => {
        const { offset } = operation as { offset: number }
        const rows = Array.from({ length: 100 }, (_, n) => ({
          ...held(`A${offset + n}`),
          pk: String(offset + n + 1),
        }))
        return { rows, count: 900 }
      },
    }
    const [text] = said(await observed(t, { unique: 'parts' }, 'A', lists))
    assert.include(text, 'write a longer value, or let the parameter repeat values in InvenTree')
  })

  test('a number more Parts have than are each read can’t be checked', async (t) => {
    const lists = { list_parts_by_value: MORE_PARTS }
    const [text] = said(await observed(t, { unique: 'parts' }, '1', lists))
    assert.include(text, 'Preparing again won’t help')
  })

  test('two new Parts of a round can’t have one value', async (t) => {
    const parts = [part('AB-1', id(401), 'First'), part('ab-1', id(402), 'Second')]
    const { issues } = await observed(t, { unique: 'parts' }, '', {}, { parts })
    assert.deepEqual(
      issues.map(({ code, lot_id: lot }) => [code, lot]),
      [['catalogue_value_refused', OTHER_LOT]],
    )
    assert.include(issues[0]!.message, 'the new Part “First” has it')
    assert.isEmpty((await observed(t, {}, '', {}, { parts })).issues)
  })

  test('two new Parts of a round are compared as InvenTree stores the first', async (t) => {
    const box = { checkbox: true, unique: 'parts' } as const
    const volts = { units: 'V', unique: 'parts' } as const
    for (const [rules, first, second, refused] of [
      [box, 'yes', 'yes', false],
      [box, 'yes', 'true', true],
      [box, 'true', 'yes', false],
      [box, 'no', 'FALSE', true],
      [volts, '1 V', '1.0 V', true],
      [volts, '1', '1 mV', false],
    ] as const) {
      const parts = [part(first, id(401), 'First'), part(second, id(402), 'Second')]
      const { issues } = await observed(t, rules, '', {}, { parts })
      assert.lengthOf(issues, refused ? 1 : 0, `${first}, ${second}`)
    }
  })

  test('another record’s number is found however its decimals are written', async (t) => {
    const rules = { units: 'V', unique: 'all' } as const
    for (const stored of ['0.5', '5e-1 V']) {
      const rows = [held(stored, 'company.company')]
      const { issues, asked } = await observed(t, rules, '0.50', {
        search_template_values: { rows },
      })
      assert.include(issues[0]!.message, 'another record has it')
      assert.notProperty(asked.at(-1), 'search', 'no text is in both')
    }
    const { issues } = await observed(t, rules, '1', {
      search_template_values: (operation) => ({
        rows: Array.from({ length: 100 }, (_, at) => ({
          ...held(`${(operation as { offset: number }).offset + at + 2}`),
          pk: String(5000 + (operation as { offset: number }).offset + at),
        })),
        count: 900,
      }),
    })
    assert.include(issues[0]!.message, 'won’t help: let the parameter repeat values in InvenTree')
  })

  test('a row answered twice or not at all means the list wasn’t read', async (t) => {
    const twice = { rows: [{ pk: '29' }, { pk: '29' }] }
    const entries = { rows: [entry('Military'), entry('Military')] }
    const short = { rows: [], count: 1 }
    for (const { issues } of [
      await observed(t, { unique: 'parts' }, '1', { list_parts_by_value: twice }),
      await observed(t, { unique: 'parts' }, '1', { list_parts_by_value: short }),
      await observed(t, { selectionList: '7' }, 'Military', { list_selection_entries: entries }),
    ]) {
      assert.deepEqual(
        issues.map(({ code }) => code),
        ['inventory_read_unavailable'],
      )
    }
  })

  test('fits an issue however long the names and value', async (t) => {
    const long = '𝄞'.repeat(256)
    const options = { label: long }
    const taken = { list_selection_entries: { rows: [entry('A')] } }
    for (const [rules, lists] of [
      [{ selectionList: '7' }, taken],
      [{ selectionList: '7' }, { list_selection_entries: null }],
      [{ unique: 'parts' }, { list_parts_by_value: MORE_PARTS }],
    ] as [Partial<TemplateValues>, Lists][]) {
      assert.lengthOf((await observed(t, rules, long, lists, options)).issues, 1)
    }
    const parts = [part(long, id(401), long), part(long, id(402), long)]
    assert.lengthOf(
      (await observed(t, { unique: 'parts' }, '', {}, { ...options, parts })).issues,
      1,
    )
  })
})

describe('reopening a preparation', () => {
  test('needs each new Part’s reads whole and answered', async (t) => {
    const { journal, parts } = await observed(t, { selectionList: '7' }, 'Military')
    const reopened = (of = parts) =>
      requireParameterValueReads(journal.pool as unknown as PoolClient, SCOPE, of)
    assert.deepEqual(
      journal.intents.map(({ subject_kind: kind, lot_id: subject }) => [kind, subject]),
      [
        ['part', id(401)],
        ['part', id(401)],
      ],
    )
    await reopened()

    const corrupt = /retained_preparation_corrupt/
    await expect(reopened([])).rejects.toThrow(corrupt)
    const [first] = journal.intents
    first!.sequence = 3
    await expect(reopened()).rejects.toThrow(corrupt)
    first!.sequence = 1
    const [result] = journal.results
    result!.outcome = 'unavailable'
    await expect(reopened()).rejects.toThrow(corrupt)
    result!.outcome = 'found'
    await expect(reopened()).rejects.toThrow(corrupt)
    result!.outcome = 'empty'
    await reopened()
    journal.results.pop()
    await expect(reopened()).rejects.toThrow(corrupt)
  })
})
