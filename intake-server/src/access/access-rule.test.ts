import { assert, describe, test } from 'vitest'
import {
  accessFrom,
  FRESH_MS,
  isDue,
  OUTAGE_MS,
  resultAfter,
  type CheckAnswer,
  type CheckResult,
} from './access-rule.ts'

describe('access rule', () => {
  const stored = [undefined, 'granted', 'denied', 'unusable'] as const

  // The design's transition table, row by row.
  const transitions: Record<CheckAnswer, readonly (CheckResult | undefined)[]> = {
    granted: ['granted', 'granted', 'granted', 'granted'],
    denied: ['denied', 'denied', 'denied', 'denied'],
    unusable: ['unusable', 'unusable', 'denied', 'unusable'],
    unreachable: [undefined, 'granted', 'denied', 'unusable'],
  }

  test('each answer changes each stored result as the table says', () => {
    for (const [answer, expected] of Object.entries(transitions)) {
      const results = stored.map((result) => resultAfter(result, answer as CheckAnswer))
      assert.deepStrictEqual(results, expected, answer)
    }
  })

  test('only a granting answer ever widens access', () => {
    const allows = (result: CheckResult | undefined) => accessFrom(result, 0) === 'allowed'
    for (const result of stored) {
      for (const answer of ['denied', 'unusable', 'unreachable'] as const) {
        assert.isFalse(
          !allows(result) && allows(resultAfter(result, answer)),
          `${result} ${answer}`,
        )
      }
    }
  })

  test('a grant lasts a minute, then fifteen only while nothing better can be learned', () => {
    assert.isFalse(isDue('granted', FRESH_MS - 1))
    assert.isTrue(isDue('granted', FRESH_MS))
    assert.strictEqual(accessFrom('granted', OUTAGE_MS - 1), 'allowed')
    assert.strictEqual(accessFrom('granted', OUTAGE_MS), 'access_unverified')
  })

  test('no result is checked at once, an unusable one after ten seconds, a denial after sixty', () => {
    assert.isTrue(isDue(undefined, 0))
    assert.deepStrictEqual([isDue('unusable', 9_999), isDue('unusable', 10_000)], [false, true])
    assert.deepStrictEqual([isDue('denied', 59_999), isDue('denied', 60_000)], [false, true])
  })

  test('a grant made in the future is checked again and never used as it is', () => {
    assert.isTrue(isDue('granted', -1))
    assert.strictEqual(accessFrom('granted', -1), 'access_unverified')
    assert.strictEqual(accessFrom('denied', -1), 'access_denied')
  })

  test('a denial stays a denial however old, and nothing else says denied', () => {
    assert.strictEqual(accessFrom('denied', OUTAGE_MS * 10), 'access_denied')
    assert.strictEqual(accessFrom('unusable', 0), 'access_unverified')
    assert.strictEqual(accessFrom(undefined, 0), 'access_unverified')
  })
})
