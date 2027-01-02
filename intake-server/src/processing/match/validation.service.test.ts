import { assert, describe, test } from 'vitest'
import type { MatchContributionHitDto } from '@invimport/contracts'
import { LOT, lotCandidate, partCandidate } from '#test/support/match-results.ts'
import { decisionModes, outcomeRecord } from './outcome.ts'
import { targetDisagreement, validationFindings } from './validation.service.ts'

type Standing = Parameters<typeof validationFindings>[0]
type Found = Parameters<typeof validationFindings>[1]
type Decision = 'add_stock' | 'new_part' | 'clear'

const PK = '144'
const stock = (pk: string, quantity: string) => ({ pk, batch: '2407', quantity })

/** An outcome that covered these Parts, each with the stock quantities it recorded. */
function standing(
  decision: Decision,
  covered: Record<string, Record<string, string | undefined>> = {},
): Standing {
  const basis =
    decision === 'clear' ? ({ kind: 'clear' } as const) : ({ kind: 'decision', decision } as const)
  const modes = decisionModes(decision === 'clear' ? 'new_part' : decision, partCandidate())
  return {
    outcome: outcomeRecord(LOT, 1n, basis, modes),
    targetPartPk: decision === 'add_stock' ? PK : null,
    madePartPk: null,
    covered: new Map(
      Object.entries(covered).map(([pk, items]) => [pk, { stock: new Map(Object.entries(items)) }]),
    ),
  }
}

const kinds = (held: Standing, found: Found) => validationFindings(held, found)

describe('validation.service', () => {
  test('what the decision covered, found again as it was, blocks nothing', () => {
    const candidates = [partCandidate({ stock: [stock('9001', '500')] }), lotCandidate]

    assert.deepEqual(kinds(standing('add_stock', { [PK]: { '9001': '500' } }), { candidates }), [])
    // An older decision recorded no quantity, so there is none to compare.
    assert.deepEqual(
      kinds(standing('add_stock', { [PK]: { '9001': undefined } }), { candidates }),
      [],
    )
    assert.deepEqual(kinds(standing('clear'), { candidates: [] }), [])
  })

  test('a Part or stock the decision never showed blocks, and so does a changed quantity', () => {
    const candidates = [partCandidate({ stock: [stock('9001', '400'), stock('9002', '1')] })]

    assert.deepEqual(kinds(standing('clear'), { candidates }), [
      { kind: 'part_not_covered', part_pk: PK, name: 'RES-0144' },
    ])
    assert.deepEqual(kinds(standing('add_stock', { [PK]: { '9001': '500' } }), { candidates }), [
      { kind: 'stock_not_covered', part_pk: PK, stock_pk: '9001' },
      { kind: 'stock_not_covered', part_pk: PK, stock_pk: '9002' },
    ])

    // Combined scenario: changed stock, uncovered stock, uncovered Parts with IPN and name fallback,
    // and a missing target Part are all reported together in order.
    const fallbackPart = partCandidate({
      part: { pk: '200', name: 'Fallback Name', has_image: false },
      stock: [],
    })
    delete fallbackPart.part.ipn
    const ipnPart = partCandidate({
      part: { pk: '201', name: 'Ignored Name', ipn: 'IPN-201', has_image: false },
      stock: [],
    })
    const combined = [
      partCandidate({
        stock: [stock('10', '5'), stock('11', '3'), stock('12', '99'), stock('13', '1')],
      }),
      fallbackPart,
      ipnPart,
    ]
    const held: Standing = {
      ...standing('add_stock', { [PK]: { '10': '5', '11': '2', '12': undefined } }),
      targetPartPk: '999',
    }
    assert.deepEqual(kinds(held, { candidates: combined }), [
      { kind: 'stock_not_covered', part_pk: PK, stock_pk: '11' },
      { kind: 'stock_not_covered', part_pk: PK, stock_pk: '13' },
      { kind: 'part_not_covered', part_pk: '200', name: 'Fallback Name' },
      { kind: 'part_not_covered', part_pk: '201', name: 'IPN-201' },
      { kind: 'target_not_found', part_pk: '999' },
    ])
  })

  test('the Part an earlier round made for the lot is covered, and nothing else is', () => {
    const made = { ...standing('clear'), madePartPk: PK }
    const other = partCandidate({ part: { pk: '200', name: 'Other', has_image: false } })

    assert.deepEqual(kinds(made, { candidates: [partCandidate()] }), [])
    // Another lot's stock with the same batch code is for the operator to look at.
    const candidates = [partCandidate({ stock: [stock('9001', '500')] }), other]
    assert.deepEqual(kinds(made, { candidates }), [
      { kind: 'stock_not_covered', part_pk: PK, stock_pk: '9001' },
      { kind: 'part_not_covered', part_pk: '200', name: 'Other' },
    ])
  })

  test('a Part stock was to be added to that is not found again blocks', () => {
    assert.deepEqual(kinds(standing('add_stock', { [PK]: {} }), { candidates: [] }), [
      { kind: 'target_not_found', part_pk: PK },
    ])
  })

  test('only a new Part may go unsearched for want of a strong key', () => {
    assert.deepEqual(kinds(standing('new_part'), { candidates: 'not_searched' }), [])
    for (const decision of ['clear', 'add_stock'] as const) {
      assert.deepEqual(kinds(standing(decision), { candidates: 'not_searched' }), [
        { kind: 'unsearchable' },
      ])
    }
    assert.deepEqual(kinds(standing('new_part'), { candidates: 'unavailable' }), [
      { kind: 'unavailable' },
    ])
    assert.deepEqual(kinds(standing('clear'), { candidates: 'unavailable' }), [
      { kind: 'unavailable' },
    ])
  })

  test("the operator's chosen Part blocks only when it is gone or cannot be read", () => {
    const chosen = (chosenPart: NonNullable<Found['chosenPart']>) =>
      kinds(standing('add_stock'), { candidates: 'not_searched', chosenPart })

    assert.deepEqual(chosen({ pk: PK, has_image: true, active: true }), [])
    assert.deepEqual(chosen('unavailable'), [{ kind: 'unavailable' }])
    assert.deepEqual(chosen('not_found'), [{ kind: 'target_not_found', part_pk: PK }])
  })

  test('a Part chosen over what was found is read by itself, and what was found is still compared', () => {
    const other = partCandidate({ part: { pk: '200', name: 'Other', has_image: false } })
    const held: Standing = { ...standing('add_stock', { '200': {} }), own: true }
    const chosen = (found: Partial<Found>, active = true, from = held) =>
      kinds(from, {
        candidates: [other],
        chosenPart: { pk: PK, has_image: true, active },
        ...found,
      })

    assert.deepEqual(chosen({}), [])
    assert.deepEqual(chosen({ candidates: [other, partCandidate()] }), [], 'found since')
    const inactive = [{ kind: 'target_inactive' as const, part_pk: PK }]
    assert.deepEqual(chosen({}, false), inactive)
    const knew = { ...held, inactiveAccepted: true }
    assert.deepEqual(chosen({}, false, knew), [])
    assert.deepEqual(chosen({ candidates: 'not_searched' }, false, knew), [], 'with no photos')
    assert.deepEqual(chosen({}, true, { ...held, covered: new Map() }), [
      { kind: 'part_not_covered', part_pk: '200', name: 'Other' },
    ])
    assert.deepEqual(chosen({ candidates: 'unavailable', chosenPart: 'unavailable' }), [
      { kind: 'unavailable' },
    ])
  })

  test('a found Part that became inactive since the decision blocks, unless the operator knew', () => {
    const held = standing('add_stock', { [PK]: {} })
    const found = { candidates: [partCandidate()], inactive: [PK] }
    assert.deepEqual(kinds(held, found), [{ kind: 'target_inactive', part_pk: PK }])
    assert.deepEqual(kinds({ ...held, inactiveAccepted: true }, found), [])
    assert.deepEqual(kinds(held, { ...found, inactive: ['200'] }), [], 'another Part')
    const fresh = standing('new_part', { [PK]: {} })
    assert.deepEqual(kinds(fresh, found), [], 'no stock goes to it')
  })

  test('an earlier approval of the same lot always blocks, beside whatever else does', () => {
    const contribution = { readable: false } as const

    assert.deepEqual(kinds(standing('clear'), { candidates: 'unavailable', contribution }), [
      { kind: 'contribution', hit: contribution },
      { kind: 'unavailable' },
    ])

    const readableHit: MatchContributionHitDto = {
      readable: true,
      batch_id: '00000000-0000-4000-8000-000000000010',
      run_id: '00000000-0000-4000-8000-000000000011',
      stock: 'created',
    }
    assert.deepEqual(
      kinds(standing('add_stock'), {
        candidates: 'not_searched',
        contribution: readableHit,
        chosenPart: { pk: PK, has_image: false, active: true },
      }),
      [{ kind: 'contribution', hit: readableHit }],
    )
  })

  test('a declined earlier draft is named, and any other disagreement says what to do', () => {
    const prior = { kind: 'prior', pk: '77' } as const

    assert.include(
      targetDisagreement({ kind: 'new_part', declined: ['77'] }, prior),
      'InvenTree Part 77',
    )
    for (const [decided, resolved] of [
      [{ kind: 'existing', pk: PK }, prior],
      [
        { kind: 'new_part', declined: [] },
        { kind: 'existing', pk: PK },
      ],
      [
        { kind: 'existing', pk: PK },
        { kind: 'existing', pk: '200' },
      ],
    ] as const) {
      assert.include(targetDisagreement(decided, resolved), 'Decide again in the Match step')
    }
  })
})
