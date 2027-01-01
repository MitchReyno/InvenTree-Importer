import { describe, expect, it } from 'vitest'
import { holdings, unreadHoldings } from '#/test/existing-part'
import {
  companyPartText,
  heldCompanyParts,
  heldFrom,
  heldParameters,
  parameterProblem,
} from './part-holdings'

const why = (held: object) => ('why' in held ? held.why : 'whole')

const row = { row_pk: '1', template_pk: '2', name: 'Note', data: 'x' }
const maker = { row_pk: '7101', company_pk: '601', company: 'Vishay', number: 'CRCW-10K' }

describe('what can be changed on a Part', () => {
  it('is every row of a whole list', () => {
    expect(heldParameters(holdings(), 'RES-0144')).toMatchObject({ rows: { length: 3 } })
    expect(heldCompanyParts(holdings(), 'manufacturer', 'RES-0144')).toEqual({ rows: [maker] })
    expect(heldCompanyParts(holdings(), 'supplier', 'RES-0144')).toEqual({ rows: [] })
  })

  it('is no parameter of a locked Part, which can still take company parts', () => {
    const locked = holdings({ locked: true })
    expect(why(heldParameters(locked, 'RES-0144'))).toMatch(/^RES-0144 is locked in InvenTree/)
    expect(why(heldCompanyParts(locked, 'supplier', 'RES-0144'))).toBe('whole')
  })

  it('is no company part of a Part that isn’t purchaseable, whose parameters can still change', () => {
    const sold = holdings({
      purchaseable: false,
      manufacturer_parts: null,
      supplier_parts: null,
    })
    for (const role of ['manufacturer', 'supplier'] as const) {
      expect(why(heldCompanyParts(sold, role, 'RES-0144'))).toMatch(/isn’t purchaseable/)
    }
    expect(why(heldParameters(sold, 'RES-0144'))).toBe('whole')
  })

  it('is nothing of a list InvenTree refused, or gave in part, and says which', () => {
    const refused = holdings({ parameters: null, supplier_parts: null })
    expect(why(heldParameters(refused, 'RES-0144'))).toMatch(/didn’t give RES-0144’s parameters/)
    expect(why(heldCompanyParts(refused, 'supplier', 'RES-0144'))).toMatch(
      /didn’t give RES-0144’s supplier parts/,
    )
    const partial = holdings({ parameters: { rows: [row], complete: false } })
    expect(why(heldParameters(partial, 'RES-0144'))).toMatch(/gave only some/)
    const rows = Array.from({ length: 100 }, (_, index) => ({ ...row, row_pk: `${index + 1}` }))
    const long = holdings({ parameters: { rows, complete: false } })
    expect(why(heldParameters(long, 'RES-0144'))).toMatch(/more than 100 parameters/)
  })

  it('is nothing of a Part that is gone or can’t be read, and never blames its flags', () => {
    for (const [status, words] of [
      ['not_found', /no longer has RES-0144/],
      ['unavailable', /couldn’t show RES-0144/],
    ] as const) {
      const read = unreadHoldings(status)
      expect(why(heldParameters(read, 'RES-0144'))).toMatch(words)
      expect(why(heldCompanyParts(read, 'manufacturer', 'RES-0144'))).toMatch(words)
    }
  })
})

it('only a value of up to 500 characters can be replaced', () => {
  expect(parameterProblem(row, 'RES-0144')).toBeNull()
  expect(parameterProblem({ ...row, data: '€'.repeat(500) }, 'RES-0144')).toBeNull()
  expect(parameterProblem({ ...row, data: '€'.repeat(501) }, 'RES-0144')).toMatch(/over 500/)
  expect(parameterProblem({ ...row, data: ' ' }, 'RES-0144')).toMatch(/no value for it now/)
  expect(parameterProblem(undefined, 'RES-0144')).toMatch(/has no such parameter/)
})

it('a company part is the same, another number, or none of that company', () => {
  const unnumbered = { ...maker, row_pk: '7102', number: null }
  const rows = [unnumbered, maker]
  expect(heldFrom(rows, { pk: '601' }, 'CRCW-10K')).toEqual({ kind: 'same', row: maker })
  expect(heldFrom(rows, { pk: '601' }, 'crcw-10k')).toEqual({ kind: 'other', row: unnumbered })
  expect(heldFrom(rows, { pk: '12' }, 'CRCW-10K')).toEqual({ kind: 'none' })
  // A company drafted in the batch is known only by its name, which InvenTree keeps unique.
  expect(heldFrom(rows, { name: 'Vishay' }, 'CRCW-10K')).toEqual({ kind: 'same', row: maker })
  expect(heldFrom(rows, { name: 'vishay' }, 'CRCW-10K')).toEqual({ kind: 'none' })
  expect(rows.map(companyPartText)).toEqual([
    'one without a number from Vishay',
    'CRCW-10K from Vishay',
  ])
  expect(companyPartText({ ...maker, number: 'NO-SKU-1A2B3C4D' })).toBe(
    'NO-SKU-1A2B3C4D (Placeholder) from Vishay',
  )
})
