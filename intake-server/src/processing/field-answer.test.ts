import { assert, describe, test } from 'vitest'
import type { AskedField, FieldAnswerDto, QuestionStepDto } from '@invimport/contracts'
import { TEST_IDS, captureLot, captureSnapshot } from '@invimport/contracts/testing'
import { CaptureError } from '#/capture/model.ts'
import { fieldAnswerChange } from './field-answer.ts'

const basis = 'b'.repeat(64)
const capture = captureSnapshot({
  revision: '2',
  lots: [captureLot({ origin: 'agent', revision: '2' })],
})

const value = (raw: unknown, text: string) => ({
  value: raw,
  text,
  sources: 1,
  path: '',
  editable: true,
})

function asked(
  field: FieldAnswerDto['field'],
  answer: QuestionStepDto['answer'],
  values: AskedField['values'],
): AskedField {
  return {
    question: {
      lot_id: TEST_IDS.lot,
      field,
      prompt: 'Which?',
      step: { id: field, prompt: 'Which?', assumption: 'Held until answered', answer },
      basis,
    },
    values,
  }
}

const choice = (labels: string[], other: boolean): QuestionStepDto['answer'] => ({
  kind: 'choice',
  options: labels.map((label, index) => ({ id: `${index}`, label })),
  other,
})

const answer = (
  field: FieldAnswerDto['field'],
  given: FieldAnswerDto['answer'],
): FieldAnswerDto => ({
  lot_id: TEST_IDS.lot,
  field,
  basis,
  expected_capture_revision: '2',
  answer: given,
})

function refused(run: () => unknown) {
  try {
    run()
  } catch (error) {
    assert.instanceOf(error, CaptureError)
    return (error as CaptureError).code
  }
  return assert.fail('the answer was applied')
}

describe('field answer', () => {
  const quantity = asked('quantity', choice(['Keep 50', '100'], true), [
    value('50', '50'),
    value('100', '100'),
  ])

  test('an option sends the value at its index as the lot’s quantity, Keep included', () => {
    for (const [option, expected] of [
      ['0', '50'],
      ['1', '100'],
    ]) {
      assert.deepEqual(
        fieldAnswerChange(
          capture,
          answer('quantity', { kind: 'choice', option_id: option }),
          quantity,
        ),
        { kind: 'lot', id: TEST_IDS.lot, quantity: { mode: 'set', value: expected } },
      )
    }
  })

  test('a typed quantity is sent as given; an option not offered or text is refused', () => {
    assert.deepEqual(
      fieldAnswerChange(capture, answer('quantity', { kind: 'number', value: '2.5' }), quantity),
      { kind: 'lot', id: TEST_IDS.lot, quantity: { mode: 'set', value: '2.5' } },
    )
    assert.strictEqual(
      refused(() =>
        fieldAnswerChange(
          capture,
          answer('quantity', { kind: 'choice', option_id: '2' }),
          quantity,
        ),
      ),
      'invalid_field_answer',
    )
    assert.strictEqual(
      refused(() =>
        fieldAnswerChange(
          capture,
          answer('quantity', { kind: 'text', text: 'about a hundred' }),
          quantity,
        ),
      ),
      'invalid_field_answer',
    )
  })

  test('a choice with no typed answer refuses a typed one', () => {
    const closed = asked('quantity', choice(['Keep 50', '100'], false), quantity.values)
    assert.strictEqual(
      refused(() =>
        fieldAnswerChange(capture, answer('quantity', { kind: 'number', value: '70' }), closed),
      ),
      'invalid_field_answer',
    )
  })

  test('a packaging option sends the structured value at its index with the lot’s own base', () => {
    const reel = { kind: 'reel', seal: 'sealed' }
    const tube = { kind: 'tube', seal: 'opened' } as const
    const packaging = asked('packaging', choice(['Keep Reel', 'Tube'], false), [
      value(reel, 'Reel, sealed'),
      value(tube, 'Tube, opened'),
    ])
    const change = fieldAnswerChange(
      capture,
      answer('packaging', { kind: 'choice', option_id: '1' }),
      packaging,
    )
    assert.deepEqual(change, {
      kind: 'lot',
      id: TEST_IDS.lot,
      stock: {
        packaging: { mode: 'set', value: tube },
        base: { packaging: { mode: 'inherit' } },
      },
    })
  })

  test('a typed condition is sent when it names a condition, and refused when it names none', () => {
    const condition = asked('condition', { kind: 'text' }, [])
    assert.deepEqual(
      fieldAnswerChange(capture, answer('condition', { kind: 'text', text: 'used' }), condition),
      {
        kind: 'lot',
        id: TEST_IDS.lot,
        stock: {
          condition: { mode: 'set', value: 'attention' },
          base: { condition: { mode: 'inherit' } },
        },
      },
    )
    assert.strictEqual(
      refused(() =>
        fieldAnswerChange(capture, answer('condition', { kind: 'text', text: 'shiny' }), condition),
      ),
      'invalid_field_answer',
    )
  })

  test('a typed date code is the lot’s stock batch', () => {
    const date = asked('date_code', { kind: 'text' }, [])
    assert.deepEqual(
      fieldAnswerChange(capture, answer('date_code', { kind: 'text', text: '2318' }), date),
      {
        kind: 'lot',
        id: TEST_IDS.lot,
        stock: { batch: { mode: 'set', value: '2318' }, base: { batch: { mode: 'inherit' } } },
      },
    )
  })
})
