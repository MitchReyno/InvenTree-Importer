import { expect, it } from 'vitest'
import { confirmedTolerance, holdings } from '#/test/existing-part'
import { NOT_APPLIED_HERE } from './part-lots'
import { changeStanding, companyPartFound, parameterFound, whereBlocked } from './change-standing'

const PART = 'RES-0144'
const change = confirmedTolerance()
const confirmed = change.confirmed!
const [tolerance] = holdings().parameters!.rows
const makers = holdings().manufacturer_parts!.rows

const valueNow = (data: string, row_pk = tolerance.row_pk) =>
  parameterFound(confirmed, [{ ...tolerance, data, row_pk }], '211', PART)

const VISHAY = { pk: '601' }
const YAGEO = { pk: '640' }

const makerNow = (company: { pk: string } | { name: string }, number: string) =>
  companyPartFound(company, number, makers, 'manufacturer', PART)

it('says one approval makes a change only while InvenTree stands as it was confirmed', () => {
  for (const found of [valueNow('5%'), parameterFound(confirmed, null, '211', PART)]) {
    expect(changeStanding(change, true, found)).toEqual({
      tone: 'ok',
      pill: 'Confirmed',
      text: change.detail,
      fact: null,
      moved: false,
    })
  }
})

it('has nothing left to do for a value or company part InvenTree has already', () => {
  const linked =
    'Approval doesn’t add it again. A supplier part added with it links to it, and a datasheet chosen as its Part’s attachment goes on it if it has none.'
  for (const [found, text] of [
    [valueNow('1%'), 'Nothing is left to do here.'],
    // Someone made the row again with the value wanted.
    [valueNow('1%', '3009'), 'Nothing is left to do here.'],
    [makerNow(VISHAY, 'CRCW-10K'), linked],
    // A manufacturer drafted here and made by an earlier round is known only by its name.
    [makerNow({ name: 'Vishay' }, 'CRCW-10K'), linked],
  ] as const) {
    expect(changeStanding(change, true, found)).toMatchObject({
      tone: 'neutral',
      pill: 'InvenTree has this already',
      text,
      moved: false,
    })
  }
})

it('is confirmed but stuck where nothing can be changed, unless InvenTree has it already', () => {
  const refused = { rechecked: false }
  expect(changeStanding(change, true, whereBlocked(valueNow('5%'), refused))).toEqual({
    tone: 'warn',
    pill: 'Confirmed; can’t be applied now',
    text: null,
    fact: null,
    moved: false,
  })
  expect(whereBlocked(valueNow('2%'), refused)).toEqual({ kind: 'blocked' })
  expect(whereBlocked(valueNow('1%'), refused)).toEqual(valueNow('1%'))
})

it('is only unchecked where preparing may find it can be made, unless InvenTree has it already', () => {
  const partial = { rechecked: true }
  // Another number from the company doesn't show that this one isn't among the rows left out.
  for (const found of [makerNow(YAGEO, 'RC0603'), makerNow(VISHAY, 'CRCW-22K')]) {
    expect(changeStanding(change, true, whereBlocked(found, partial))).toEqual({
      tone: 'warn',
      pill: 'Confirmed; not checked here',
      text: 'Preparing checks InvenTree again.',
      fact: null,
      moved: false,
    })
  }
  const held = makerNow(VISHAY, 'CRCW-10K')
  expect(whereBlocked(held, partial)).toEqual(held)
})

it('offers the number InvenTree has only where Records can choose it', () => {
  const none = [{ ...makers[0], number: null }]
  for (const found of [
    companyPartFound(VISHAY, 'CRCW-22K', makers, 'supplier', PART),
    companyPartFound(VISHAY, 'CRCW-22K', none, 'manufacturer', PART),
  ]) {
    expect(found).toMatchObject({
      pill: 'Needs clearing',
      text: expect.stringMatching(/from the same company\. Clear this before approving\.$/),
    })
  }
})

it('asks for another look, in amber, once what InvenTree has moved', () => {
  for (const [found, pill, text] of [
    [
      valueNow('2%'),
      'Needs confirming again',
      'InvenTree now has 2%, not the 5% this was confirmed over. Confirm it again or clear it before approving.',
    ],
    [
      valueNow('5%', '3009'),
      'Needs confirming again',
      'InvenTree has replaced this parameter since this was confirmed. Confirm it again or clear it before approving.',
    ],
    [
      parameterFound(confirmed, [], '211', PART),
      'Needs clearing',
      'The confirmed 1% can’t be applied. Clear it before approving.',
    ],
    [
      valueNow(' '),
      'Needs clearing',
      'The confirmed 1% can’t be applied. Clear it before approving.',
    ],
    [
      makerNow(VISHAY, 'CRCW-22K'),
      'Needs choosing again',
      'RES-0144 already has CRCW-10K from Vishay, and approval never adds another from the same company. Choose that number or clear this before approving.',
    ],
  ] as const) {
    expect(changeStanding(change, true, found)).toMatchObject({
      tone: 'warn',
      pill,
      text,
      moved: true,
    })
  }
})

it('says nothing of approval for a change that isn’t applied here, whatever InvenTree has', () => {
  for (const found of [valueNow('1%'), valueNow('2%'), valueNow('5%')]) {
    expect(changeStanding(change, false, found)).toEqual({
      tone: 'warn',
      pill: NOT_APPLIED_HERE,
      text: null,
      fact: null,
      moved: false,
    })
  }
})

it('says why a confirmed change waits for the deployment', () => {
  const detail = 'Confirmed, but this deployment can’t change an existing Part yet.'
  const waiting = { kind: 'parameter', state: 'confirmed_unavailable', detail } as const
  expect(changeStanding(waiting, true, valueNow('5%'))).toMatchObject({
    tone: 'warn',
    pill: 'Confirmed; not applicable here yet',
    text: detail,
  })
})
