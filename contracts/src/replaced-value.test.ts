import { assert, describe, test } from 'vitest'
import { mayReplace, permissionStanding, sameSaved, valueStanding } from './replaced-value.ts'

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

  test('stands by who changed it', () => {
    const edited = { base: 'Old', value: 'Mine' }
    const untouched = { base: 'Old', value: 'Old' }
    assert.equal(valueStanding(untouched, 'Theirs'), 'untouched')
    assert.equal(valueStanding(edited, 'Mine'), 'agreed')
    // Also where it was changed and changed back: it is what this was typed over.
    assert.equal(valueStanding(edited, 'Old'), 'edited')
    assert.equal(valueStanding(edited, 'Theirs'), 'clash')
  })

  test('counts a change it doesn’t show yet', () => {
    const waiting = { base: 'Old', value: 'Old' }
    assert.equal(valueStanding(waiting, 'Theirs', { pending: true }), 'clash')
    assert.equal(valueStanding(waiting, 'Old', { pending: true }), 'agreed')
  })

  test('uses the caller’s own comparison', () => {
    const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()
    assert.equal(valueStanding({ base: 'old', value: 'OLD' }, 'Theirs', { same }), 'untouched')
    assert.isTrue(mayReplace('OLD', { base: 'old', value: 'mine' }, same))
  })

  test('is allowed for one draft only', () => {
    const permission = { draft: 'Mine', before: 'Old' }
    assert.equal(permissionStanding('Mine', permission), 'lasts')
    assert.equal(permissionStanding('Old', permission), 'put back')
    assert.equal(permissionStanding('Mine!', permission), 'ended')
    assert.equal(permissionStanding('Old', permission, { pending: true }), 'ended')
  })
})
