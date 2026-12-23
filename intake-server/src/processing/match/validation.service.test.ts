import { assert, describe, test } from 'vitest'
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
  })

  test("the operator's chosen Part blocks only when it is gone or cannot be read", () => {
    const chosen = (chosenPart: NonNullable<Found['chosenPart']>) =>
      kinds(standing('add_stock'), { candidates: 'not_searched', chosenPart })

    assert.deepEqual(chosen({ pk: PK, has_image: true } as never), [])
    assert.deepEqual(chosen('unavailable'), [{ kind: 'unavailable' }])
    assert.deepEqual(chosen('not_found'), [{ kind: 'target_not_found', part_pk: PK }])
  })

  test('an earlier approval of the same lot always blocks, beside whatever else does', () => {
    const contribution = { readable: false } as const

    assert.deepEqual(kinds(standing('clear'), { candidates: 'unavailable', contribution }), [
      { kind: 'contribution', hit: contribution },
      { kind: 'unavailable' },
    ])
  })

  test('a declined earlier draft is named, and any other disagreement says what to do', () => {
    const prior = { kind: 'prior', pk: '77' } as const

    assert.include(targetDisagreement({ kind: 'new_part' }, prior), 'InvenTree Part 77')
    for (const [decided, resolved] of [
      [{ kind: 'existing', pk: PK }, prior],
      [{ kind: 'new_part' }, { kind: 'existing', pk: PK }],
    ] as const) {
      assert.include(targetDisagreement(decided, resolved), 'Decide again in the Match step')
    }
  })
})
