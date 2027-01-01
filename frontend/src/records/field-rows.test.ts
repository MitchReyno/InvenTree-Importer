import { describe, expect, it } from 'vitest'
import type { AskingField, BatchRecordDto } from '@invimport/contracts'
import { fieldRows, partRecordOf } from './field-rows'

const record = (changes: object = {}) =>
  ({
    key: 'stock_item:lot-1',
    type: 'stock_item',
    fields: [{ name: 'quantity', value: '50', origin: { kind: 'operator' } }],
    part_ids: [],
    lot_ids: ['lot-1'],
    ...changes,
  }) as unknown as BatchRecordDto

const none = new Set<AskingField>()

const ids = (rows: ReturnType<typeof fieldRows>) => rows.map((row) => row.id)

describe('fieldRows', () => {
  it('adds a row for a field that is asked or has an unsaved answer', () => {
    const asked = record({ asked: [{ field: 'date_code', line: 'question' }] })
    expect(ids(fieldRows(asked, none))).toEqual(['quantity', 'batch'])
    expect(ids(fieldRows(record(), new Set(['condition'] as const)))).toEqual([
      'quantity',
      'condition',
    ])
  })

  it('leads with the MPN and manufacturer while they are asked, held or stop approval', () => {
    const using = (use: object) => record({ identity: { mpn: { value: 'LM337T', ...use } } })

    for (const use of [{ used: 'held' }, { used: 'provisional', blocks: true }]) {
      const rows = fieldRows(using(use), none)
      expect(ids(rows)).toEqual(['mpn', 'manufacturer', 'quantity'])
      expect(rows[0].waiting).toMatchObject({ value: 'LM337T' })
    }
    expect(ids(fieldRows(using({ used: 'accepted' }), none))).toEqual(['quantity'])
    expect(ids(fieldRows(using({ used: 'provisional' }), none))).toEqual(['quantity'])
  })

  it('shows a held value in its row only while nothing is saved there', () => {
    const held = { field: 'quantity', value: '500', state: 'proposed', used: 'held' }
    const empty = [{ name: 'quantity', value: null, origin: { kind: 'operator' } }]
    const waiting = fieldRows(record({ fields: empty, proposed_values: [held] }), none)
    expect(waiting[0].waiting).toMatchObject({ value: '500' })
    expect(fieldRows(record({ proposed_values: [held] }), none)[0].waiting).toBeUndefined()
  })
})

describe('partRecordOf', () => {
  it('finds the lot’s Part, or the one proposed for the lot', () => {
    const started = record({ key: 'part:p', type: 'part', part_ids: ['p'], lot_ids: [] })
    const proposed = record({ key: 'part:lot-1', type: 'part' })
    expect(partRecordOf(record({ part_ids: ['p'], lot_ids: ['lot-2'] }), [started])).toBe(started)
    expect(partRecordOf(record(), [started, proposed])).toBe(proposed)
  })
})
