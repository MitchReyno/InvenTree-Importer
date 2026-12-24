import { assert, describe, test } from 'vitest'
import { answerFacts, supportedState } from '#test/support/effects-run-plan.ts'
import {
  answerOffered,
  checksRecord,
  isCreateAnswer,
  notMadeFrom,
  recordLost,
  recordToCheck,
  type RecordCheck,
} from './create-answers.ts'
import type { SupportedState } from './effects-state.service.ts'

const SENT = new Date('2026-09-01T00:00:00Z')
const later = (minutes: number) => new Date(SENT.getTime() + minutes * 60_000)
const lost = (fields: Partial<SupportedState> = {}) =>
  supportedState({
    kind: 'create_part',
    certainty: 'unknown',
    createIntentId: 'sent',
    answerFacts: answerFacts({ sentAt: SENT }),
    ...fields,
  })
const check = (found: RecordCheck['found']): RecordCheck => ({
  intentId: 'read',
  remotePk: '42',
  found,
  fields: ['name'],
})

describe('create-answers', () => {
  test('a record is lost only while its create is unknown and nothing names it', () => {
    assert.isTrue(recordLost(lost()))
    assert.isFalse(recordLost(lost({ remotePks: ['42'] })))
    assert.isFalse(recordLost(lost({ certainty: 'none' })))
    assert.isFalse(recordLost(lost({ certainty: 'confirmed' })))
    assert.isFalse(recordLost(lost({ conflict: 'create_not_made' })))
    assert.isFalse(recordLost(lost({ kind: 'stock_tags' })))
  })

  test('“nothing was made” waits five minutes from the send; naming a record doesn’t', () => {
    assert.deepEqual(notMadeFrom({ sentAt: SENT }), later(5))
    assert.isFalse(answerOffered(lost(), 'settle_not_made', later(4.99)))
    assert.isTrue(answerOffered(lost(), 'settle_not_made', later(5)))
    assert.isTrue(answerOffered(lost(), 'name_record', SENT))
  })

  test('a record is kept only once a check read the right one and it differed', () => {
    const offered = (found: RecordCheck['found'], fields: Partial<SupportedState> = {}) => {
      const facts = answerFacts({ sentAt: SENT, check: check(found) })
      return answerOffered(lost({ answerFacts: facts, ...fields }), 'keep_as_found', later(60))
    }

    assert.isTrue(offered('differs'))
    assert.isTrue(offered('differs', { remotePks: ['42'], kind: 'part_image' }))
    for (const found of ['elsewhere', 'older', 'missing', 'unreadable'] as const) {
      assert.isFalse(offered(found), found)
    }
    assert.isFalse(offered('differs', { conflict: 'part_missing' }))
    assert.isFalse(offered('differs', { certainty: 'confirmed' }))
  })

  test('an effect whose facts weren’t read offers no answer', () => {
    assert.isFalse(answerOffered(lost({ answerFacts: null }), 'name_record', later(60)))
  })

  test('a check reads the record named, or else the one the write gave', () => {
    const named = { kind: 'name_record', remotePk: '7' }

    assert.deepEqual(recordToCheck(lost(), named), { remotePk: '7', createIntentId: 'sent' })
    assert.deepEqual(recordToCheck(lost({ remotePks: ['42'] }), undefined), {
      remotePk: '42',
      createIntentId: 'sent',
    })
    assert.isNull(recordToCheck(lost(), { kind: 'verify_effect', remotePk: null }))
    assert.isNull(recordToCheck(lost({ remotePks: ['1', '2'] }), undefined))
    assert.isNull(recordToCheck(lost({ createIntentId: null }), named))
  })

  test('an answer is told from every other recovery', () => {
    assert.isTrue(['name_record', 'settle_not_made', 'keep_as_found'].every(isCreateAnswer))
    assert.isFalse(isCreateAnswer('settle_without_link'))
    assert.isTrue(checksRecord({ kind: 'verify_effect' }) && checksRecord({ kind: 'name_record' }))
    assert.isFalse(checksRecord({ kind: 'settle_not_made' }) || checksRecord(undefined))
  })
})
