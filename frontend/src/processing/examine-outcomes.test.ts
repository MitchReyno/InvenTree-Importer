import { describe, expect, it } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import type { ExamineField, ExamineRecord } from './examine-fields'
import { askedBy, askedOf, lotOfRecords, outcomeOf } from './examine-outcomes'

const lotWith = (changes: object) =>
  lotOfRecords(
    [
      {
        type: 'stock_item',
        lot_ids: ['lot-1'],
        fields: [],
        ...changes,
      } as unknown as BatchRecordDto,
    ],
    'lot-1',
  )

const examined = (
  kind: ExamineRecord['kind'],
  more: Partial<ExamineRecord> = {},
): ExamineRecord => ({
  kind,
  proposalId: 'p-1',
  fields: [],
  ...more,
})

const field = (key: string, picks?: object) =>
  ({ key, label: key, kind: 'value', value: 'Read', ...(picks ? { picks } : {}) }) as ExamineField

describe('askedBy', () => {
  it('asks on the value each field is taken from', () => {
    expect(askedBy(field('candidate:1', { mpn: 'A', manufacturer: 'B' }))).toEqual([
      'mpn',
      'manufacturer',
    ])
    expect(askedBy(field('candidate:0', {}))).toEqual([])
    expect(askedBy(field('date_code'))).toEqual(['date_code'])
    expect(askedBy(field('nsn'))).toEqual([])
  })
})

describe('askedOf', () => {
  it('splits the lot’s questions between its identity and its facts', () => {
    const [mpn, quantity] = (['mpn', 'quantity'] as const).map((name) => ({
      field: name,
      line: 'question' as const,
    }))
    const lot = lotWith({ asked: [mpn, quantity] })
    expect(askedOf(lot, 'identity')).toEqual([mpn])
    expect(askedOf(lot, 'facts')).toEqual([quantity])
    expect(askedOf(undefined, 'facts')).toEqual([])
  })
})

describe('outcomeOf', () => {
  const held = { value: 'LM337T', proposal_id: 'p-1', used: 'held' }

  it('marks an identity value only while the lot takes that value from that record', () => {
    const lot = lotWith({ identity: { mpn: held } })
    const candidate = field('candidate:0', { mpn: 'LM337T' })
    expect(outcomeOf(lot, examined('identity'), candidate)).toBe(held)
    expect(outcomeOf(lot, examined('identity', { proposalId: 'p-0' }), candidate)).toBeUndefined()
    expect(
      outcomeOf(lot, examined('identity'), field('candidate:0', { mpn: 'LM317T' })),
    ).toBeUndefined()
  })

  it('reads a fact from the field it fills, or from the values still waiting', () => {
    const origin = { kind: 'step', step: 'examine', proposal_id: 'p-1', used: 'provisional' }
    const filled = lotWith({ fields: [{ name: 'batch', value: '2318', origin }] })
    expect(outcomeOf(filled, examined('facts'), field('date_code'))).toBe(origin)
    const waiting = { ...held, field: 'batch' }
    const lot = lotWith({ proposed_values: [waiting] })
    expect(outcomeOf(lot, examined('facts'), field('date_code'))).toBe(waiting)
    expect(
      outcomeOf(lot, examined('facts', { stale: 'evidence_removed' }), field('date_code')),
    ).toBeUndefined()
  })
})
