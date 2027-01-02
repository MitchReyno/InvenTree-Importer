import { assert, describe, test } from 'vitest'
import { mayReplace, permissionStanding, sameSaved, valueStanding } from './replaced-value.ts'

const ignoringCase = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

/** The same three values, alike by the default comparison, and only by the caller's own. */
const spelled = (...values: [string, string, string]) => [
  { values, same: undefined },
  {
    values: values.map((value, at) => [value, value.toLowerCase(), value.toUpperCase()][at]),
    same: ignoringCase,
  },
]

describe('a value saved over another', () => {
  test('compares what the values hold, whatever the order of their fields', () => {
    assert.isTrue(sameSaved({ a: '1', b: [null] }, { b: [null], a: '1' }))
    assert.isFalse(sameSaved(['a', 'b'], ['b', 'a']))
  })

  test('takes the same thing written differently for another value, never for no change', () => {
    const pairs = [
      ['Bag', 'Bag '],
      ['1', '1.0'],
      ['', null],
    ]
    for (const [saved, written] of pairs) {
      assert.isFalse(sameSaved(saved, written))
      assert.isFalse(mayReplace(saved, { base: 'Old', value: written }))
      assert.equal(valueStanding({ base: 'Old', value: written }, saved), 'clash')
    }
  })

  test('may be saved over what it replaces or already is, and nothing else', () => {
    const edit = { base: 'Old', value: 'Mine' }
    assert.deepEqual(
      ['Old', 'Mine', 'Theirs'].map((saved) => mayReplace(saved, edit)),
      [true, true, false],
    )
  })

  test('is compared as the caller compares', () => {
    assert.isFalse(mayReplace('OLD', { base: 'old', value: 'mine' }))
    assert.isTrue(mayReplace('OLD', { base: 'old', value: 'mine' }, ignoringCase))
  })
})

describe('a form’s value', () => {
  test.each([
    // base, value, saved, standing, and the same while a change is on its way
    ['Old', 'Old', 'Old', 'untouched', 'agreed'],
    ['Old', 'Old', 'Theirs', 'untouched', 'clash'],
    // Also where it was changed and changed back: it is what this was typed over.
    ['Old', 'Mine', 'Old', 'edited', 'edited'],
    ['Old', 'Mine', 'Mine', 'agreed', 'agreed'],
    ['Old', 'Mine', 'Theirs', 'clash', 'clash'],
  ])('taken from %s, now %s, with %s saved, is %s', (base, value, saved, standing, waiting) => {
    for (const { values, same } of spelled(base, value, saved)) {
      const held = { base: values[0], value: values[1] }
      assert.equal(valueStanding(held, values[2], { same }), standing)
      assert.equal(valueStanding(held, values[2], { same, pending: true }), waiting)
    }
  })
})

describe('a permission', () => {
  test.each([
    // draft, before, value, standing, and the same while a change is on its way
    ['Mine', 'Old', 'Mine', 'lasts', 'lasts'],
    ['Mine', 'Old', 'Old', 'put back', 'ended'],
    ['Mine', 'Old', 'Mine!', 'ended', 'ended'],
    // Given only for a change on its way, so there is no edit of its own.
    ['Old', 'Old', 'Old', 'put back', 'lasts'],
    ['Old', 'Old', 'Mine', 'ended', 'ended'],
  ])('for %s over %s, with %s shown, %s', (draft, before, value, standing, waiting) => {
    for (const { values, same } of spelled(draft, before, value)) {
      const permission = { draft: values[0], before: values[1] }
      assert.equal(permissionStanding(values[2], permission, { same }), standing)
      assert.equal(permissionStanding(values[2], permission, { same, pending: true }), waiting)
    }
  })
})
