import { assert, describe, test } from 'vitest'
import type { RecordConfirmChangeDto, RecordProposedValueDto } from './records.ts'
import type { BatchRecordsDto } from './records.ts'
import { addAllTags, stillOffered } from './records-offered.ts'
import { testId } from './testing/index.ts'

const PART = testId('4', 1)
const LOT = testId('5', 1)
const FULL = Array.from({ length: 32 }, (_, n) => `Tag ${n}`)

const setTags = (held: string[], added: string[]): RecordConfirmChangeDto => ({
  kind: 'record',
  target: { kind: 'part', part_subject_id: PART },
  operation: { op: 'set_tags', tags: [...held, ...added], base: [...held] },
})
const proposed = (field: string, value: string, confirm: RecordConfirmChangeDto | null) =>
  ({
    field,
    label: field,
    value,
    step: 'research',
    state: 'proposed',
    confirm,
  }) as unknown as RecordProposedValueDto
const tags = (held: string[], suggested: string[]) => [
  proposed('name', 'Crystal', null),
  ...suggested.map((name) =>
    proposed('tag', name, held.length < 32 ? setTags(held, [name]) : null),
  ),
]
const records = (...all: object[]) => ({ records: all }) as unknown as BatchRecordsDto
const quantity = (value: string): RecordConfirmChangeDto => ({
  kind: 'lot',
  id: LOT,
  quantity: { mode: 'set', value },
})

describe('addAllTags', () => {
  test('adds every suggested tag to those the Part has, in one edit', () => {
    assert.deepEqual(addAllTags(tags(['Bench'], ['SMD', 'Audio'])), {
      count: 2,
      change: setTags(['Bench'], ['SMD', 'Audio']),
    })
  })

  test('is not offered for one tag, for none that can be added, or for more than fit', () => {
    assert.isUndefined(addAllTags(tags([], ['SMD'])))
    assert.isUndefined(addAllTags(tags(FULL, ['SMD', 'Audio'])))
    assert.isUndefined(addAllTags(tags(FULL.slice(1), ['SMD', 'Audio'])))
    assert.strictEqual(addAllTags(tags(FULL.slice(2), ['SMD', 'Audio']))?.count, 2)
  })
})

describe('stillOffered', () => {
  const offers = records(
    { key: 'part:none' },
    { key: `part:${PART}`, proposed_values: tags(['Bench'], ['SMD', 'Audio']) },
    {
      key: `stock_item:${LOT}`,
      proposed_values: [proposed('quantity', '5', quantity('5'))],
      confirm_all: { kind: 'lot', id: LOT, label: 'Reel' },
    },
  )

  test('a value’s own change, Confirm all and Add all tags are offered', () => {
    for (const change of [
      quantity('5'),
      { kind: 'lot', id: LOT, label: 'Reel' } as const,
      setTags(['Bench'], ['SMD']),
      setTags(['Bench'], ['SMD', 'Audio']),
      // Key order says nothing.
      { quantity: { value: '5', mode: 'set' }, id: LOT, kind: 'lot' } as const,
    ]) {
      assert.isTrue(stillOffered(offers, change), JSON.stringify(change))
    }
  })

  test('another value, subject or base is not', () => {
    for (const change of [
      quantity('6'),
      { ...quantity('5'), id: testId('5', 2) },
      setTags(['Bench'], ['Audio', 'SMD']),
      setTags([], ['SMD']),
      { ...setTags(['Bench'], ['SMD']), target: { kind: 'part', part_subject_id: LOT } },
    ] as RecordConfirmChangeDto[]) {
      assert.isFalse(stillOffered(offers, change), JSON.stringify(change))
    }
    assert.isFalse(stillOffered(records(), quantity('5')))
  })
})
