import { describe, expect, it } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import { captureCommandRefusal } from './command-refusal'

describe('captureCommandRefusal', () => {
  it('keeps the input for an exact retry when the outcome is not known', () => {
    expect(captureCommandRefusal(new Error('network'))).toEqual({ kind: 'unknown' })
    expect(captureCommandRefusal(new IntakeRequestError(500, 'internal'))).toEqual({
      kind: 'unknown',
    })
  })

  it('reads lost access as nothing applied, whether or not the command was sent', () => {
    for (const error of [
      new WritesBlocked('no_access'),
      new IntakeRequestError(401, 'sign_in_required'),
      new IntakeRequestError(403, 'access_unverified'),
      new IntakeRequestError(503, 'setup_required'),
    ]) {
      expect(captureCommandRefusal(error)).toMatchObject({ kind: 'refused' })
    }
  })

  it('reads any other 4xx as refused, with or without words of its own', () => {
    for (const [code, message] of [
      ['lot_already_approved', /already approved/],
      ['location_proposal_stale', /proposed location changed/],
      ['a_code_added_later', /did not accept this change/],
    ] as const) {
      const refusal = captureCommandRefusal(new IntakeRequestError(409, code))
      expect(refusal, code).toEqual({ kind: 'refused', message: expect.stringMatching(message) })
    }
  })

  it('says a region is not as it was shown, and to choose again', () => {
    expect(captureCommandRefusal(new IntakeRequestError(409, 'region_changed'))).toEqual({
      kind: 'region_changed',
      message: expect.stringMatching(/region changed after you chose.*Choose again/),
    })
  })

  it.each([
    ['proposal_changed', /propose here changed.*nothing was saved/],
    ['proposed_values_unavailable', /can’t be read now.*nothing was saved/],
  ])('reads %s as a proposed value not offered, in its own words', (code, words) => {
    expect(captureCommandRefusal(new IntakeRequestError(409, code))).toEqual({
      kind: 'not_offered',
      message: expect.stringMatching(words),
    })
  })

  it('reads a command this page couldn’t send as refused', () => {
    expect(captureCommandRefusal(new WritesBlocked('no_database'))).toMatchObject({
      kind: 'refused',
    })
  })

  it('keeps the input when the database was restored after it was sent', () => {
    expect(captureCommandRefusal(new HistoryChanged(200))).toEqual({ kind: 'unknown' })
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

  it('names the companies a manufacturer’s name could be', () => {
    const companies = [
      { pk: '61', name: 'Lite-On' },
      { pk: '62', name: 'LITE-ON' },
    ]
    const refused = new IntakeRequestError(
      409,
      'company_ambiguous',
      undefined,
      undefined,
      undefined,
      companies,
    )
    expect(captureCommandRefusal(refused)).toEqual({
      kind: 'company_ambiguous',
      message: expect.stringContaining('Lite-On (#61), LITE-ON (#62)'),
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
  // Each is thrown inside the edit's transaction, which it rolls back:
  // `confirmFill` (intake-server/src/capture/capture.service.ts) and `confirmCompanyPart`
  // (intake-server/src/capture/existing-part-choices.service.ts).
  it('releases a refused change to an existing Part, saying what to do', () => {
    const generic = 'The server did not accept this change. Your input is kept.'
    for (const [status, code] of [
      [422, 'invalid_parameter_fill'],
      [422, 'parameter_not_changed'],
      [409, 'existing_part_not_used'],
      [409, 'fill_not_decided'],
      [409, 'fill_template_not_missing'],
      [409, 'fill_source_mismatch'],
      [422, 'invalid_company_part_number'],
      [409, 'company_draft_unavailable'],
      [422, 'company_role_incompatible'],
      [409, 'lot_retired'],
    ] as const) {
      const refusal = captureCommandRefusal(new IntakeRequestError(status, code))
      expect(refusal.kind, code).toBe('refused')
      expect(refusal.kind === 'refused' && refusal.message, code).not.toBe(generic)
    }
  })
})
