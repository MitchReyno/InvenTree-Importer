import { describe, expect, it } from 'vitest'
import { identityAnswerEdits, identityAnswerKind } from './identity-answer'
import { IDENTITY_IDS, identityBatch, identityId, identityRef } from '#/test/identity-batch'

const ids = () => {
  let n = 0
  return () => `0b6f9a52-4e1d-4c1a-9f65-${(0xd00 + n++).toString(16).padStart(12, '0')}`
}

const lite = identityRef(IDENTITY_IDS.company, 'company', '61')
const leds = identityRef(IDENTITY_IDS.category, 'category', '81')

const spec = (manufacturer: object | null) => ({
  name: 'Red LED',
  category: leds,
  parameters: [],
  manufacturer,
  supplier: null,
  tags: [],
})

describe('identityAnswerEdits', () => {
  it('starts a Part for a lot with none, with the observed manufacturer', () => {
    const batch = identityBatch()
    expect(identityAnswerKind(batch, IDENTITY_IDS.lot)).toBe('start')
    expect(
      identityAnswerEdits(
        batch,
        IDENTITY_IDS.lot,
        {
          mpn: ' LTST-C191KRKT ',
          manufacturer: 'lite-on',
          name: 'Red LED',
          categoryId: IDENTITY_IDS.category,
        },
        ids(),
      ),
    ).toEqual({
      manufacturerName: 'lite-on',
      edits: [
        {
          kind: 'start_part',
          label: 'Red LED',
          spec: spec({ company: lite, mpn: 'LTST-C191KRKT' }),
          lot_ids: [IDENTITY_IDS.lot],
        },
      ],
    })
  })

  it('drafts a manufacturer the catalogue lacks first, then uses the draft', () => {
    const newId = ids()
    const planned = identityAnswerEdits(
      identityBatch(),
      IDENTITY_IDS.lot,
      { mpn: 'X1', manufacturer: 'Kingbright', name: 'Red LED', categoryId: IDENTITY_IDS.category },
      newId,
    )
    expect('edits' in planned && planned.edits).toEqual([
      {
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [
          {
            draft_id: '0b6f9a52-4e1d-4c1a-9f65-000000000d00',
            kind: 'manufacturer',
            value: { name: 'Kingbright' },
          },
        ],
      },
      expect.objectContaining({
        kind: 'start_part',
        spec: expect.objectContaining({
          manufacturer: {
            company: { draft_id: '0b6f9a52-4e1d-4c1a-9f65-000000000d00', kind: 'manufacturer' },
            mpn: 'X1',
          },
        }),
      }),
    ])
  })

  it('creates the spec of a linked Part with none, never a second Part', () => {
    const batch = identityBatch({ mode: 'unset' })
    expect(identityAnswerKind(batch, IDENTITY_IDS.lot)).toBe('create')
    expect(
      identityAnswerEdits(
        batch,
        IDENTITY_IDS.lot,
        { mpn: 'X1', manufacturer: 'Lite-On', name: 'Red LED', categoryId: IDENTITY_IDS.category },
        ids(),
      ),
    ).toEqual({
      manufacturerName: 'Lite-On',
      edits: [
        {
          kind: 'part',
          id: IDENTITY_IDS.part,
          choice: { mode: 'create', spec: spec({ company: lite, mpn: 'X1' }) },
        },
      ],
    })
  })

  it('sets a started Part’s MPN and manufacturer, with no name or category asked', () => {
    const batch = identityBatch({ mode: 'create', spec: spec(null) })
    expect(identityAnswerKind(batch, IDENTITY_IDS.lot)).toBe('set_mpn')
    expect(
      identityAnswerEdits(batch, IDENTITY_IDS.lot, { mpn: 'X1', manufacturer: 'Lite-On' }, ids()),
    ).toEqual({
      manufacturerName: 'Lite-On',
      edits: [
        {
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: IDENTITY_IDS.part },
          operation: { op: 'set_mpn', company: lite, mpn: 'X1', base: null },
        },
      ],
    })
  })

  it('makes the identity from the manufacturer the operator saw, not one saved since', () => {
    const maker = { company: lite, mpn: 'X9' }
    const seen = identityBatch({ mode: 'create', spec: spec(null) })
    const latest = identityBatch({ mode: 'create', spec: spec(maker) })
    const answer = { mpn: 'X1', manufacturer: 'Lite-On' }

    const base = (planned: object) =>
      (planned as { edits: { operation: { base: unknown } }[] }).edits[0].operation.base

    expect(base(identityAnswerEdits(latest, IDENTITY_IDS.lot, answer, ids()))).toEqual(maker)
    expect(base(identityAnswerEdits(latest, IDENTITY_IDS.lot, answer, ids(), seen))).toBeNull()
  })

  it('sets a started Part’s identity with a new manufacturer in one edit, drafting it first', () => {
    const batch = identityBatch({ mode: 'create', spec: spec(null) })
    const planned = identityAnswerEdits(
      batch,
      IDENTITY_IDS.lot,
      { mpn: 'X1', manufacturer: 'Kingbright' },
      ids(),
    )
    const maker = { draft_id: '0b6f9a52-4e1d-4c1a-9f65-000000000d00', kind: 'manufacturer' }
    expect(planned).toEqual({
      manufacturerName: 'Kingbright',
      edits: [
        {
          kind: 'catalogue_draft',
          op: 'create',
          drafts: [{ ...maker, value: { name: 'Kingbright' } }],
          then: {
            kind: 'record',
            target: { kind: 'manufacturer_part', part_subject_id: IDENTITY_IDS.part },
            operation: { op: 'set_mpn', company: maker, mpn: 'X1', base: null },
          },
        },
      ],
    })
  })

  it('never picks between manufacturers whose names differ only in case', () => {
    const batch = identityBatch({ mode: 'create', spec: spec(null) })
    const known = batch.observations.find(({ model }) => model === 'company')!
    const other = { ...known, id: IDENTITY_IDS.lot, pk: '62', label: 'LITE-ON' }
    const answer = { mpn: 'X1', manufacturer: 'LITE-ON' }
    for (const observations of [
      [known, other],
      [other, known],
    ]) {
      const held = { ...batch, observations }
      expect(identityAnswerEdits(held, IDENTITY_IDS.lot, answer, ids())).toEqual({
        problem: expect.stringMatching(/Lite-On \(#61\).*LITE-ON|LITE-ON \(#62\).*Lite-On/),
      })
      expect(
        identityAnswerEdits(held, IDENTITY_IDS.lot, { ...answer, manufacturerPk: '61' }, ids()),
      ).toMatchObject({ manufacturerName: null, edits: [{ operation: { company: lite } }] })
    }
  })

  it('asks for what is missing instead of sending a partial identity', () => {
    const batch = identityBatch()
    expect(
      identityAnswerEdits(batch, IDENTITY_IDS.lot, { mpn: 'X1', manufacturer: ' ' }, ids()),
    ).toEqual({ problem: 'Give both the MPN and the manufacturer.' })
    expect(
      identityAnswerEdits(batch, IDENTITY_IDS.lot, { mpn: 'X1', manufacturer: 'Lite-On' }, ids()),
    ).toEqual({ problem: 'Name the new Part and choose its category.' })
  })

  it('takes no identity edit for a lot mapped to an existing Part', () => {
    const batch = identityBatch({ mode: 'set', value: identityRef(identityId(904), 'part', '7') })
    expect(identityAnswerKind(batch, IDENTITY_IDS.lot)).toBeUndefined()
  })
})
