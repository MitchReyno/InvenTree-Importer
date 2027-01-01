import { check, fc } from '@invimport/test-kit/sequence'
import { assert, describe, test } from 'vitest'
import { companiesAgree, partNumber } from './identifiers.ts'
import {
  SOURCE_SUMMARY_KINDS,
  summariseSources,
  type GivenValue,
  type ValueComparison,
} from './sources-summary.ts'

const photo = { kind: 'photo', label: 'Reel label' } as const
const otherPhoto = { kind: 'photo', label: 'Reel side' } as const
const page = { kind: 'web_page', label: 'Datasheet' } as const
const reading = { kind: 'observation', label: 'Label reading' } as const
const answer = { kind: 'answer', label: 'Quantity answer' } as const

const examine = (value: unknown) => ({ value, from: 'examine' })
const alternative = (value: unknown) => ({ value, from: 'research alternative' })

function partNumberSummary(value: string, earlier: string[], alternatives: string[] = []) {
  return summariseSources({
    value,
    compare: 'part_number',
    sources: [page],
    earlier: earlier.map(examine),
    alternatives: alternatives.map(alternative),
  })
}

describe('summariseSources', () => {
  test('no sources and nothing else given', () => {
    assert.deepStrictEqual(summariseSources({ value: '10', compare: 'exact', sources: [] }), {
      count: 0,
      kinds: [],
      sources: [],
      conflict: false,
      others: [],
      conflicting: 0,
    })
  })

  test('sources counted by kind, in the display order', () => {
    const sources = [page, photo, answer, reading, otherPhoto]
    const summary = summariseSources({ value: '10', compare: 'exact', sources })
    assert.strictEqual(summary.count, 5)
    assert.deepStrictEqual(summary.kinds, [
      { kind: 'photo', count: 2 },
      { kind: 'observation', count: 1 },
      { kind: 'answer', count: 1 },
      { kind: 'web_page', count: 1 },
    ])
    assert.deepStrictEqual(summary.sources, [
      { kind: 'web_page', label: 'Datasheet' },
      { kind: 'photo', label: 'Reel label' },
      { kind: 'answer', label: 'Quantity answer' },
      { kind: 'observation', label: 'Label reading' },
      { kind: 'photo', label: 'Reel side' },
    ])
    assert.strictEqual(summary.conflict, false)
  })

  test('a declared alternative is a conflict, kept with who gave it', () => {
    const summary = partNumberSummary('LM337T', [], ['LM317T'])
    assert.strictEqual(summary.conflict, true)
    assert.deepStrictEqual(summary.others, [{ value: 'LM317T', from: ['research alternative'] }])
    assert.strictEqual(summary.conflicting, 2)
  })

  test('two steps giving the value differently shows × 2', () => {
    const summary = partNumberSummary('LM337T', ['LM317T'])
    assert.deepStrictEqual(summary.others, [{ value: 'LM317T', from: ['examine'] }])
    assert.strictEqual(summary.conflicting, 2)
  })

  test('a value given by an earlier step and as an alternative is one value', () => {
    const summary = partNumberSummary('LM337T', ['LM317T'], ['lm317 t'])
    assert.deepStrictEqual(summary.others, [
      { value: 'LM317T', from: ['examine', 'research alternative'] },
    ])
    assert.strictEqual(summary.conflicting, 2)
  })

  test('an alternative the same as the shown value is no conflict', () => {
    const summary = partNumberSummary('LM337T', [], ['lm337t'])
    assert.strictEqual(summary.conflict, false)
    assert.strictEqual(summary.conflicting, 0)
  })

  test('a refinement of an earlier value is not a conflict', () => {
    const cases: [earlier: string, later: string][] = [
      ['1N4148W', '1N4148W-7-F'],
      ['1n4148 w', '1N4148W-7-F'],
      ['1N4148W', '1N4148W'],
      ['１Ｎ４１４８Ｗ', '1N4148W-7-F'],
    ]
    for (const [earlier, later] of cases) {
      const summary = partNumberSummary(later, [earlier])
      assert.strictEqual(summary.conflict, false, `${earlier} → ${later}`)
      assert.deepStrictEqual(summary.others, [], `${earlier} → ${later}`)
    }
  })

  test('a later value that drops a suffix is a conflict', () => {
    assert.strictEqual(partNumberSummary('1N4148W', ['1N4148W-7-F']).conflict, true)
  })

  test('only the earlier values that differ are listed', () => {
    const summary = partNumberSummary('1N4148W-7-F', ['1N4148W', '1N914'])
    assert.deepStrictEqual(summary.others, [{ value: '1N914', from: ['examine'] }])
  })

  test('manufacturers compare by Match’s company rule', () => {
    const agreeing: [earlier: string, later: string][] = [
      ['Texas Instruments', 'Texas Instruments Inc.'],
      ['texas instruments incorporated', 'Texas Instruments'],
      ['Diodes', 'Diodes Incorporated'],
    ]
    const company = (value: string, earlier: string[], alternatives: string[] = []) =>
      summariseSources({
        value,
        compare: 'company',
        sources: [page],
        earlier: earlier.map(examine),
        alternatives: alternatives.map(alternative),
      })
    for (const [earlier, later] of agreeing) {
      assert.strictEqual(company(later, [earlier]).conflict, false, `${earlier} → ${later}`)
    }
    const summary = company('Motorola', ['Texas Instruments Inc.'], ['TEXAS INSTRUMENTS'])
    assert.deepStrictEqual(summary.others, [
      { value: 'Texas Instruments Inc.', from: ['examine', 'research alternative'] },
    ])
    assert.strictEqual(summary.conflicting, 2)
  })

  test('facts compare exactly, ignoring only key order', () => {
    const fact = (value: unknown, alternatives: unknown[]) =>
      summariseSources({
        value,
        compare: 'exact',
        sources: [photo],
        alternatives: alternatives.map(alternative),
      })
    const quantity = fact('10', ['12', '12'])
    assert.deepStrictEqual(quantity.others, [
      { value: '12', from: ['research alternative', 'research alternative'] },
    ])
    assert.strictEqual(quantity.conflicting, 2)
    const sealed = { kind: 'reel', seal: 'sealed' }
    assert.strictEqual(fact(sealed, [{ seal: 'sealed', kind: 'reel' }]).conflict, false)
    assert.strictEqual(fact(['a', 'b'], [['b', 'a']]).conflict, true)
  })
})

const POOLS: Record<ValueComparison, unknown[]> = {
  part_number: ['LM317T', 'lm317 t', 'ＬＭ３１７Ｔ', 'LM317', 'LM337T', 'LM337T-ND', 'LM337'],
  company: [
    'Texas Instruments',
    'TEXAS INSTRUMENTS INC.',
    'TI',
    'Motorola',
    'Vishay',
    'Vishay Siliconix',
    'Vishay Intertechnology',
  ],
  exact: ['10', '12', ['a', 'b'], ['b', 'a'], { kind: 'reel' }, { kind: 'bag' }],
}

/** The same value for the field, written out again here rather than taken from the code. */
function same(compare: ValueComparison, a: unknown, b: unknown) {
  if (compare === 'part_number') {
    return partNumber(a as string) === partNumber(b as string)
  }
  if (compare === 'company') {
    return companiesAgree(a as string, b as string)
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

// TODO(#1068): kinds come from the constant under test, and the exact pool never reorders keys.
function draws(compare: ValueComparison) {
  const pick = fc.integer({ min: 0, max: POOLS[compare].length - 1 })
  const given = fc.array(pick, { maxLength: 6 })
  const kinds = fc.array(fc.constantFrom(...SOURCE_SUMMARY_KINDS), { maxLength: 6 })
  return fc.tuple(pick, given, given, kinds)
}

describe('summariseSources over random values', () => {
  for (const compare of ['part_number', 'company', 'exact'] as const) {
    test(`${compare}: each different value once, and the count matches`, async () => {
      await check(
        'contracts/sources-summary',
        compare,
        [draws(compare)],
        ([shown, before, alts, sourceKinds]) => {
          const pool = POOLS[compare]
          const value = pool[shown]
          const tag = (prefix: string) => (index: number, at: number) => ({
            value: pool[index],
            from: `${prefix}${at}`,
          })
          const earlier: GivenValue<string>[] = before.map(tag('earlier'))
          const alternatives: GivenValue<string>[] = alts.map(tag('alternative'))
          const sources = sourceKinds.map((kind, at) => ({ kind, label: `source${at}` }))
          const input = { value, compare, sources, earlier, alternatives }
          const untouched = structuredClone(input)
          const summary = summariseSources(input)
          assert.deepStrictEqual(input, untouched, 'the input was changed')
          const listed = summary.others.flatMap((other) => other.from)

          assert.strictEqual(new Set(listed).size, listed.length, 'a giver is listed twice')
          for (const given of [...earlier, ...alternatives]) {
            const isEarlier = given.from.startsWith('earlier')
            const refined =
              compare === 'part_number' &&
              partNumber(value as string).startsWith(partNumber(given.value as string))
            const quiet = same(compare, given.value, value) || (isEarlier && refined)
            assert.strictEqual(listed.includes(given.from), !quiet, `${given.from}: ${given.value}`)
          }
          for (const [index, other] of summary.others.entries()) {
            assert.isFalse(same(compare, other.value, value), 'the shown value is listed')
            for (const later of summary.others.slice(index + 1)) {
              assert.isFalse(same(compare, other.value, later.value), 'one value is listed twice')
            }
            for (const from of other.from) {
              const given = [...earlier, ...alternatives].find((entry) => entry.from === from)
              assert.isTrue(
                same(compare, given?.value, other.value),
                `${from} is in the wrong group`,
              )
              const earlierGroups = summary.others.slice(0, index)
              assert.isFalse(
                earlierGroups.some((group) => same(compare, group.value, given?.value)),
                `${from} skipped an earlier group it matches`,
              )
            }
          }
          const order = [...earlier, ...alternatives].map((given) => given.from)
          const position = (from: string) => order.indexOf(from)
          const heads = summary.others.map((other) => other.from[0] ?? '')
          assert.deepStrictEqual(
            heads,
            [...heads].sort((a, b) => position(a) - position(b)),
            'groups out of order',
          )
          for (const other of summary.others) {
            const head = [...earlier, ...alternatives].find((given) => given.from === other.from[0])
            assert.isNotEmpty(other.from, 'a group has no giver')
            assert.isDefined(head, 'a group’s first giver is not an input')
            assert.deepStrictEqual(
              other.value,
              head?.value,
              'a group is not its first giver’s value',
            )
            assert.deepStrictEqual(
              other.from,
              [...other.from].sort((a, b) => position(a) - position(b)),
              'givers out of order',
            )
          }
          assert.strictEqual(summary.conflict, summary.others.length > 0)
          assert.strictEqual(summary.conflicting, summary.conflict ? summary.others.length + 1 : 0)
          assert.strictEqual(summary.count, sources.length)
          assert.deepStrictEqual(summary.sources, untouched.sources)
          const expectedKinds = SOURCE_SUMMARY_KINDS.map((kind) => ({
            kind,
            count: sourceKinds.filter((drawn) => drawn === kind).length,
          })).filter((entry) => entry.count > 0)
          assert.deepStrictEqual(summary.kinds, expectedKinds)
          assert.deepStrictEqual(
            Object.keys(summary).sort(),
            ['conflict', 'conflicting', 'count', 'kinds', 'others', 'sources'],
            'an output field is unchecked',
          )
          assert.deepStrictEqual(summariseSources(input), summary)
        },
      )
    })
  }
})
