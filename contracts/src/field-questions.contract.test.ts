import { Value } from '@sinclair/typebox/value'
import { assert, test } from 'vitest'
import { AgentDecisionSettings, DEFAULT_DECISION_SETTINGS } from './agents.ts'
import { FieldBasis } from './capture.ts'
import { FieldQuestion, FieldQuestionChanged } from './field-questions.ts'

const id = '00000000-0000-4000-8000-000000000110'
const question = {
  lot_id: id,
  field: 'quantity',
  prompt: 'How many resistors are in the bag?',
  read_as: ['about a hundred'],
  step: {
    id: 'quantity',
    prompt: 'How many resistors are in the bag?',
    assumption: 'Uses 50 until answered',
    answer: { kind: 'number' },
  },
  basis: 'a'.repeat(64),
}

test('a field question names an asking field, at most eleven readings and an opaque basis', () => {
  assert.isTrue(Value.Check(FieldQuestion, question))
  assert.isTrue(Value.Check(FieldQuestion, { ...question, read_as: Array(11).fill('x') }))
  assert.isFalse(Value.Check(FieldQuestion, { ...question, field: 'nos' }))
  assert.isFalse(Value.Check(FieldQuestion, { ...question, read_as: Array(12).fill('x') }))
  assert.isFalse(Value.Check(FieldQuestion, { ...question, read_as: ['x'.repeat(81)] }))
  assert.isFalse(Value.Check(FieldQuestion, { ...question, basis: 'not a digest' }))
  assert.isTrue(Value.Check(FieldQuestionChanged, { questions: [question] }))
  const basis = { lot_id: id, basis: 'b'.repeat(64) }
  assert.isTrue(Value.Check(FieldBasis, { ...basis, manufacturer_name: 'Lite-On' }))
  assert.isTrue(Value.Check(FieldBasis, { ...basis, manufacturer_name: null }))
  // An answer can't leave out how its manufacturer was found.
  assert.isFalse(Value.Check(FieldBasis, basis))
  assert.isFalse(Value.Check(FieldBasis, { lot_id: id, manufacturer_name: null }))
})

test('the decision settings default to provisional Low values and an important quantity', () => {
  assert.isTrue(Value.Check(AgentDecisionSettings, DEFAULT_DECISION_SETTINGS))
  assert.deepEqual(DEFAULT_DECISION_SETTINGS, {
    low_confidence: 'provisional',
    important_fields: ['quantity'],
  })
  const all = {
    low_confidence: 'holding',
    important_fields: ['quantity', 'packaging', 'date_code', 'condition'],
  }
  assert.isTrue(Value.Check(AgentDecisionSettings, all))
  // MPN and manufacturer are always important, so the setting never names them.
  assert.isFalse(Value.Check(AgentDecisionSettings, { ...all, important_fields: ['mpn'] }))
  assert.isFalse(
    Value.Check(AgentDecisionSettings, { ...all, important_fields: ['quantity', 'quantity'] }),
  )
  assert.isFalse(Value.Check(AgentDecisionSettings, { ...all, low_confidence: 'asked' }))
})
