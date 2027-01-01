import { canonicalRecord, DecodeError } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { partCandidate } from '#test/support/match-results.ts'
import { matchQuestion } from './questions.ts'
import { decodeQuestionContent } from './stored-question.ts'

const candidate = partCandidate()
const content = matchQuestion('candidates', 'Packet A', {
  keys: candidate.matched_by.map(({ key }) => key),
  candidates: [candidate],
  notes: [],
})

/** The row a question is stored in, holding `value`. */
function decode(value: unknown, fields: object = {}) {
  const questionBytes = Buffer.from(canonicalRecord(value))
  return decodeQuestionContent({
    kind: 'candidates',
    questionBytes,
    questionDigest: sha256(questionBytes),
    ...fields,
  } as Parameters<typeof decodeQuestionContent>[0])
}

describe('stored-question', () => {
  test('a question reads back as it was asked', () => {
    assert.deepEqual(decode(content), content)
  })

  test('one that changed, or is for another kind or more than one step, is corrupt', () => {
    const [step] = content.steps

    assert.throws(() => decode(content, { questionDigest: sha256('x') }), 'match_question_corrupt')
    assert.throws(() => decode(content, { kind: 'conflict' }), 'match_question_corrupt')
    for (const value of [null, { ...content, steps: [] }, { ...content, steps: [step, step] }]) {
      assert.throws(() => decode(value), 'match_question_corrupt')
    }
  })

  test('its step, keys and candidates must each still be ones the contract allows', () => {
    for (const change of [
      { steps: [{ id: 'decision' }] },
      { keys: [{ kind: 'mpn' }] },
      { candidates: [{ kind: 'part' }] },
    ]) {
      assert.throws(() => decode({ ...content, ...change }), 'invalid_contract')
    }
  })

  test('one with no list of keys or candidates can’t be read', () => {
    for (const change of [{ keys: null }, { candidates: {} }]) {
      assert.throws(() => decode({ ...content, ...change }), DecodeError)
    }
  })
})
