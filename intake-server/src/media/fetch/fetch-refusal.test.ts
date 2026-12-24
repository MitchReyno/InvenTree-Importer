import { assert, describe, test } from 'vitest'
import { FETCH_REFUSALS, FetchRefusal, refuseFetch } from './fetch-refusal.ts'

describe('fetch-refusal', () => {
  test('each reason is a conflict with its own words, and keeps its cause for the log', () => {
    const cause = new Error('ECONNRESET')
    const refusal = new FetchRefusal('datasheet_unreachable', { cause })

    assert.deepInclude(refusal, { statusCode: 409, code: 'datasheet_unreachable', cause })
    assert.throws(() => refuseFetch('datasheet_not_pdf'), 'datasheet_not_pdf')
    const words = Object.values(FETCH_REFUSALS)
    assert.strictEqual(new Set(words).size, words.length)
  })
})
