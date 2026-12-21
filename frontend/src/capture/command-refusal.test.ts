import { describe, expect, it } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { captureCommandRefusal } from './command-refusal'

describe('captureCommandRefusal', () => {
  it('keeps the input for an exact retry when the outcome is not known', () => {
    expect(captureCommandRefusal(new Error('network'))).toEqual({ kind: 'unknown' })
    expect(captureCommandRefusal(new IntakeRequestError(500, 'internal'))).toEqual({
      kind: 'unknown',
    })
  })

  it('reads another client’s save first as a conflict', () => {
    expect(captureCommandRefusal(new IntakeRequestError(412, 'revision_conflict'))).toEqual({
      kind: 'conflict',
    })
  })

  it('reads a moved-on question apart from other refusals, so it is read again', () => {
    expect(captureCommandRefusal(new IntakeRequestError(409, 'field_question_changed'))).toEqual({
      kind: 'question_changed',
    })
  })

  it('releases the input on a refusal that applied nothing, with words for each', () => {
    for (const code of [
      'invalid_field_answer',
      'field_answers_unavailable',
      'packaging_too_long',
    ]) {
      const refusal = captureCommandRefusal(new IntakeRequestError(422, code))
      expect(refusal.kind, code).toBe('refused')
      expect(refusal.kind === 'refused' && refusal.message.length > 0, code).toBe(true)
    }
  })
})
