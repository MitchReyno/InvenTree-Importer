import { expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import {
  boughtAsChoices,
  boughtAsText,
  boughtAsValue,
  offersChoice,
  pickedValue,
  usesPlaceholder,
  type BoughtAsRead,
} from './bought-as'

const option = (pk: string, number: string, pack = '1', placeholder = false) => ({
  choice: { pk },
  number,
  pack_size: pack,
  placeholder,
  from_other_lot: false,
})

const CUT = option('1', 'M-CT')
const REEL = option('2', 'M-ND', '2500')

function read(fields: Partial<BoughtAsRead>): BoughtAsRead {
  const value: BoughtAsRead = {
    state: 'read',
    supplier_name: 'Mouser',
    basis: { part: { pk: '144' }, supplier: { pk: '72' }, numbers: [] },
    options: [CUT, REEL],
    outcome: 'unclear',
    found: null,
    chosen: null,
    ...fields,
  }
  validate('LotBoughtAs', value)
  return value
}

const numbered = (...numbers: string[]) => ({ basis: { ...read({}).basis, numbers } })

test('each supplier part is offered by its number and pack, and so is having no number', () => {
  const made = option('3', 'NO-SKU-1A2B3C4D', '1', true)
  const choices = boughtAsChoices(read({ options: [REEL, made] }))
  expect(choices.map(({ value, label }) => [value, label])).toEqual([
    ['pk:2', 'M-ND · packs of 2500'],
    ['pk:3', 'NO-SKU-1A2B3C4D (Placeholder) · single pieces'],
    ['none', 'This lot has no number'],
  ])
  expect([boughtAsValue({ number: 'N-1' }), boughtAsValue(null)]).toEqual(['number:N-1', ''])
})

test('a choice is offered only when there is something to say', () => {
  expect(offersChoice(read({}))).toBe(true)
  expect(offersChoice(read({ outcome: 'missing', options: [] }))).toBe(true)
  expect(offersChoice(read({ outcome: 'found', found: CUT.choice }))).toBe(true)
  expect(offersChoice(read({ outcome: 'found', found: CUT.choice, options: [CUT] }))).toBe(false)
  expect(offersChoice(read({ outcome: 'none', options: [] }))).toBe(false)
  // One already made can always be taken back.
  expect(offersChoice(read({ outcome: 'none', options: [], chosen: { no_number: true } }))).toBe(
    true,
  )
})

test('each outcome says what the lot goes on as, or what is in the way', () => {
  expect(boughtAsText(read({ outcome: 'found', found: REEL.choice }))).toBe(
    'It goes on the order as “M-ND” from Mouser.',
  )
  expect(boughtAsText(read({}))).toBe(
    'This lot has no part number, and its Part has “M-CT” and “M-ND” from Mouser. Choose which one it was bought as.',
  )
  expect(boughtAsText(read({ ...numbered('X-1'), options: [CUT] }))).toMatch(
    /^This lot’s part number is “X-1”, and its Part has “M-CT” from Mouser\./,
  )
  expect(boughtAsText(read({ ...numbered('A', 'B', 'C'), outcome: 'missing', options: [] }))).toBe(
    'This lot’s part number is “A”, “B” and 1 more, and its Part has none from Mouser. Add it to the Part, or say that the lot has no number.',
  )
  expect(boughtAsText(read({ outcome: 'none', options: [] }))).toMatch(
    /Batch settings decide what such lots go on the order as\.$/,
  )
})

test('a choice is told from the numbers, and from one the Part no longer has', () => {
  const none = read({ ...numbered('X-1'), chosen: { no_number: true } })
  expect(boughtAsText(none)).toMatch(/^This lot has no part number, and/)
  expect(boughtAsText(read({ outcome: 'gone', chosen: { pk: '9' } }))).toBe(
    'What was chosen for this lot is no longer one of its Part’s from Mouser. Choose again.',
  )
})

test('a number another lot adds is said to be that lot’s, and needs it', () => {
  const added = { ...option('1', 'M-ND'), choice: { number: 'M-ND' }, from_other_lot: true }
  const found = read({ options: [added], outcome: 'found', found: added.choice })
  expect(boughtAsText(found)).toBe(
    'Prepared with the lot that adds it, or after, it goes on the order as “M-ND” from Mouser. Before that, batch settings decide.',
  )
  // Choosing it stops the lot from going on without it.
  expect(offersChoice(found)).toBe(true)
  expect(boughtAsText({ ...found, chosen: added.choice })).toMatch(
    /Before that, this lot has to wait/,
  )
  expect(boughtAsText(read({ ...numbered('M-CT'), options: [added] }))).toBe(
    'This lot’s part number is “M-CT”, and another lot adds “M-ND” from Mouser to its Part. Choose which one it was bought as. Before one is added, this lot has to wait.',
  )
  expect(boughtAsChoices(found)[0]!.label).toBe('M-ND · added with another lot')
})

test('a Part InvenTree doesn’t buy has to be changed there first', () => {
  const refused = read({ options: [], outcome: 'not_purchaseable' })
  expect(boughtAsText(refused)).toMatch(/purchaseable, so it takes no supplier part from Mouser/)
  // A lot with a number can still be said to have none, which batch settings may then allow.
  expect(offersChoice(refused)).toBe(false)
  expect(offersChoice({ ...refused, ...numbered('X') })).toBe(true)
})

test('a choice by number names its option, however either is written', () => {
  const chosen = { number: 'm-nd' }
  expect(pickedValue(read({ chosen }), chosen)).toBe('pk:2')
  expect(pickedValue(read({}), { number: 'X' })).toBe('number:X')
})

test('a made-up number is known for one, and the supplier’s own is not', () => {
  const made = option('3', 'NO-SKU-1A2B3C4D', '1', true)

  const on = (found: typeof made) =>
    read({ options: [made, CUT], outcome: 'found', found: found.choice })

  expect(usesPlaceholder(on(made))).toBe(true)
  expect(usesPlaceholder(on(CUT))).toBe(false)
  expect(usesPlaceholder(read({ options: [made, CUT] }))).toBe(false)
})
