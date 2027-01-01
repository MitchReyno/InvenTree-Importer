import { assert, describe, test } from 'vitest'
import { categoryCheck, tagCheck, type AnsweredSearch } from './category-check.ts'

const answered = (
  query: string,
  names: readonly string[] = [],
  total = names.length,
): AnsweredSearch => ({ query, matches: names.map((name) => ({ name })), total })

describe('what a session’s searches establish about a new category', () => {
  const cases = [
    ['no search', [], 'unchecked'],
    ['a word of the name', [answered('zener')], 'checked'],
    ['the whole name, in another case', [answered(' ZENER, diodes ')], 'checked'],
    ['part of a word', [answered('zen diod')], 'checked'],
    ['a word the name lacks', [answered('zener rectifier')], 'unchecked'],
    [
      'a quoted phrase, which InvenTree reads as one word',
      [answered('"zener diodes"')],
      'unchecked',
    ],
    ['an apostrophe', [answered("zener'")], 'unchecked'],
    ['a backslash', [answered('zener\\')], 'unchecked'],
    ['a partial list', [answered('diodes', ['Diodes'], 30)], 'unchecked'],
    ['a full list without the name', [answered('diodes', ['Diodes'])], 'checked'],
    ['a list with the name', [answered('diodes', ['Diodes', 'ZENER DIODES'])], 'name_exists'],
    ['a partial list with the name', [answered('di', ['Zener diodes'], 90)], 'name_exists'],
    [
      'the name found by a search that doesn’t cover it, after one that does',
      [answered('zener'), answered('parts zener', ['Zener diodes'])],
      'name_exists',
    ],
  ] as const

  test('it is checked, taken or neither, by the answers alone', () => {
    for (const [what, searches, expected] of cases) {
      assert.strictEqual(categoryCheck('Zener diodes', searches), expected, what)
    }
  })

  test('a tag is compared as InvenTree does, and a list of every tag covers any', () => {
    const every = (...names: string[]) => ({ ...answered('', names), query: null })
    // A list of more than one page holds a whole page.
    const page = Array.from({ length: 100 }, (_, n) => `Reel ${n}`)
    const checks = [
      tagCheck('10\u00b5F', [every('10\u03bcf')]),
      tagCheck('Timing', [every('Reel', 'SMD')]),
      tagCheck('Timing', [{ ...every(...page), total: 140 }]),
      tagCheck('ÉLAN vital', [answered('élan')]),
      tagCheck('Timing', []),
    ]
    assert.deepEqual(checks, ['name_exists', 'checked', 'unchecked', 'checked', 'unchecked'])
  })
})
