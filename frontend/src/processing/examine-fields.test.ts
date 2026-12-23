import { describe, expect, it } from 'vitest'
import type { ProcessingJobDto } from '@invimport/contracts'
import { examinedFacts, examinedIdentity, examineIds } from '#/test/examine-records'
import { examineRecords } from './examine-fields'

type Proposal = ProcessingJobDto['proposals'][number]

const proposal = (id: string, value: unknown, currentness?: Proposal['currentness']) =>
  ({ id, message_id: id, value, ...(currentness ? { currentness } : {}) }) as Proposal

const photos = new Map([[examineIds.version, 'photo' as const]])

describe('examineRecords', () => {
  it('lists the lot’s identity and facts, each value with its level and sources', () => {
    const records = examineRecords(
      [
        proposal(examineIds.facts, examinedFacts, { state: 'current' }),
        proposal(examineIds.identity, examinedIdentity, { state: 'current' }),
      ],
      examineIds.lot,
      photos,
    )

    expect(records.map((record) => record.kind)).toEqual(['identity', 'facts'])
    const [candidate] = records[0].fields
    expect(candidate).toMatchObject({ label: 'Candidate', value: 'LM337T', confidence: 'high' })
    expect(candidate.kind === 'value' && candidate.sources.kinds).toEqual([
      { kind: 'observation', count: 2 },
    ])
    const [quantity, dateCode] = records[1].fields
    expect(quantity).toMatchObject({ value: '500', confidence: 'medium', why: 'The reel label.' })
    expect(quantity.kind === 'value' && quantity.sources.kinds).toEqual([
      { kind: 'photo', count: 1 },
    ])
    expect(dateCode).toEqual({
      key: 'date_code',
      label: 'Date code',
      kind: 'undetermined',
      why: 'The code is scratched off.',
    })
  })

  it('says why a record stopped being current when none has replaced it', () => {
    const records = examineRecords(
      [
        proposal('facts', examinedFacts, { state: 'stale', reason: 'evidence_removed' }),
        proposal('other-lot', { ...examinedIdentity, subject_id: 'elsewhere' }),
      ],
      examineIds.lot,
      photos,
    )

    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ proposalId: 'facts', stale: 'evidence_removed' })
    expect(records[0].fields[0]).toMatchObject({ value: '500' })
  })

  it('marks a record provisional while a question is open, and drops one with nothing to show', () => {
    const nameless = {
      ...examinedIdentity,
      candidates: [{ confidence: 'low' as const, sources: examinedIdentity.candidates[0].sources }],
    }
    const records = examineRecords(
      [
        proposal('i', nameless, { state: 'current' }),
        proposal('f', examinedFacts, { state: 'provisional' }),
      ],
      examineIds.lot,
      photos,
    )

    expect(records.map((record) => [record.kind, record.provisional])).toEqual([['facts', true]])
  })

  it('names a candidate by everything it gives, and keeps one that gives only its maker', () => {
    const sources = examinedIdentity.candidates[0].sources
    const named = {
      ...examinedIdentity,
      candidates: [
        {
          manufacturer: 'ST',
          mpn: 'LM337T',
          type: 'TO-220',
          description: 'Negative regulator',
          confidence: 'high' as const,
          sources,
        },
        { manufacturer: 'ON Semi', confidence: 'low' as const, sources },
      ],
    }
    const [identity] = examineRecords(
      [proposal('i', named, { state: 'current' })],
      examineIds.lot,
      photos,
    )

    expect(
      identity!.fields
        .slice(0, 2)
        .map((field) => [field.label, field.kind === 'value' && field.value]),
    ).toEqual([
      ['Candidate', 'ST · LM337T · TO-220 · Negative regulator'],
      ['Other candidate', 'ON Semi'],
    ])
  })

  it('shows the current record, wherever the read places it', () => {
    const [identity] = examineRecords(
      [
        proposal('older', examinedIdentity, { state: 'stale', reason: 'source_superseded' }),
        proposal('newer', examinedIdentity, { state: 'current' }),
      ],
      examineIds.lot,
      photos,
    )
    expect(identity).toMatchObject({ proposalId: 'newer' })
    expect(identity.stale).toBeUndefined()
  })

  it('says which candidate the lot takes each identity field from', () => {
    const [{ sources }] = examinedIdentity.candidates

    const picksOf = (value: object) =>
      examineRecords(
        [proposal('i', { ...examinedIdentity, ...value }, { state: 'current' })],
        examineIds.lot,
        photos,
      )[0].fields.map((field) => field.kind === 'value' && field.picks)

    const candidates = [
      { type: 'Regulator', confidence: 'low', sources },
      { mpn: 'LM337T', manufacturer: ' ST  Micro ', confidence: 'low', sources },
      { mpn: 'LM317T', confidence: 'low', sources },
    ]
    expect(picksOf({ candidates })).toEqual([{}, { mpn: 'LM337T', manufacturer: 'ST Micro' }, {}])
    expect(
      picksOf({
        candidates,
        maker: { name: 'ON Semi', method: 'text', confidence: 'high', sources },
      }),
    ).toEqual([{}, { mpn: 'LM337T' }, {}, { manufacturer: 'ON Semi' }])
  })

  it('keeps the lot’s identity when a newer record only reads its markings', () => {
    const { maker: _maker, nsn: _nsn, match_notes: _notes, ...rest } = examinedIdentity
    const markingsOnly = {
      ...rest,
      candidates: [],
      relies_on: { ...examinedIdentity.relies_on, fields: ['markings' as const] },
    }
    const [identity] = examineRecords(
      [
        proposal('markings', markingsOnly, { state: 'current' }),
        proposal(examineIds.identity, examinedIdentity, { state: 'current' }),
      ],
      examineIds.lot,
      photos,
    )

    expect(identity).toMatchObject({ kind: 'identity', proposalId: examineIds.identity })
  })

  it('says a value conflicts when its own alternatives differ', () => {
    const conflicting = {
      ...examinedFacts,
      quantity: {
        ...examinedFacts.quantity!,
        alternatives: [
          {
            value: '50',
            confidence: 'low' as const,
            sources: [{ kind: 'media_version' as const, version_id: examineIds.version }],
          },
        ],
      },
    }
    const [facts] = examineRecords([proposal('f', conflicting)], examineIds.lot, photos)

    expect(facts.fields[0].kind === 'value' && facts.fields[0].sources).toMatchObject({
      conflict: true,
      conflicting: 2,
      others: [{ value: '50', from: [{ step: 'examine', alternative: true, confidence: 'low' }] }],
    })
  })
})
