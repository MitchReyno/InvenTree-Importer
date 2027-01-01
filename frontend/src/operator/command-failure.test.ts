import { describe, expect, it } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { DATASHEET_FETCH_REFUSALS } from '@invimport/contracts/media'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import {
  classifyFailure,
  definiteRefusal,
  failureMessage,
  isRefused,
  leavesEarlierSendUnknown,
  outcomeUnknown,
} from './command-failure'

const refused = (status: number, code: string) =>
  classifyFailure(new IntakeRequestError(status, code))

describe('classifyFailure', () => {
  it('never retries what was sent to an earlier history', () => {
    expect(classifyFailure(new HistoryChanged(200))).toEqual({
      kind: 'boundary',
      code: 'history_changed',
    })
    // It was stopped before it was sent, so nothing can have applied.
    expect(classifyFailure(new HistoryChanged())).toEqual({
      kind: 'rejected',
      code: 'history_changed',
    })
  })

  it('knows a write it held back, and one the server refused, did not apply', () => {
    expect(classifyFailure(new WritesBlocked('update_required'))).toEqual({
      kind: 'rejected',
      code: 'update_required',
    })
    expect(refused(422, 'nsn_invalid')).toEqual({ kind: 'rejected', code: 'nsn_invalid' })
  })

  it('tells another client’s save from a refusal', () => {
    expect(refused(409, 'revision_conflict').kind).toBe('conflict')
    expect(refused(412, 'stale').kind).toBe('conflict')
    expect(refused(409, 'batch_archived').kind).toBe('rejected')
  })

  it('leaves the outcome open when the server failed or never answered', () => {
    expect(refused(500, 'revision_conflict')).toEqual({
      kind: 'uncertain',
      code: 'revision_conflict',
    })
    expect(classifyFailure(new TypeError('Failed to fetch'))).toEqual({
      kind: 'uncertain',
      code: null,
    })
  })
})

describe('failureMessage', () => {
  it('says what a known refusal means, and that input is kept after an unknown one', () => {
    expect(failureMessage({ kind: 'rejected', code: 'nsn_invalid' })).toMatch(/13 digits/)
    expect(failureMessage(refused(409, 'stored_data_damaged'))).toMatch(
      /this attempt saved nothing.*If an earlier attempt got no answer, check/,
    )
    expect(failureMessage({ kind: 'rejected', code: 'unlisted' })).toBe(
      'The server did not accept this change. Your input is kept.',
    )
    expect(failureMessage({ kind: 'rejected', code: null })).toBe(
      'The server did not accept this change. Your input is kept.',
    )
  })

  it('says in its own words why a datasheet couldn’t be fetched', () => {
    const words = DATASHEET_FETCH_REFUSALS.map((code) => failureMessage({ kind: 'rejected', code }))
    expect(new Set(words).size).toBe(DATASHEET_FETCH_REFUSALS.length)
    expect(words).not.toContain(failureMessage({ kind: 'rejected', code: null }))
  })

  it('says what may be done next', () => {
    expect(failureMessage({ kind: 'boundary', code: null })).toMatch(/database was restored/)
    expect(failureMessage({ kind: 'boundary', code: 'unlisted' })).toMatch(/database was restored/)
    expect(failureMessage({ kind: 'conflict', code: null })).toMatch(/^Another client saved first/)
    expect(failureMessage({ kind: 'uncertain', code: null })).toMatch(/exact same request and key/)
  })

  it('tells a definite refusal from an outcome not known', () => {
    for (const error of [
      new IntakeRequestError(409, 'batch_archived'),
      new IntakeRequestError(412, 'revision_conflict'),
      new IntakeRequestError(503, 'setup_required'),
      new WritesBlocked('no_database'),
    ]) {
      expect(isRefused(error), error.message).toBe(true)
    }
    for (const error of [
      new IntakeRequestError(500, 'internal_error'),
      new TypeError('Failed to fetch'),
      new HistoryChanged(200),
    ]) {
      expect(isRefused(error), error.message).toBe(false)
      expect(definiteRefusal(error), error.message).toBeNull()
    }
    expect(definiteRefusal(new IntakeRequestError(409, 'batch_archived'))).toEqual({
      kind: 'retry',
      beforeLookup: false,
      message: 'Resume this batch before changing it.',
    })
    expect(definiteRefusal(new IntakeRequestError(400, 'invalid_request'))).toMatchObject({
      beforeLookup: true,
    })
  })

  it('leaves an unanswered send unknown until a refusal settles it', () => {
    const outdated = new WritesBlocked('update_required')
    const archived = new IntakeRequestError(409, 'batch_archived')
    expect([outcomeUnknown(outdated, false), outcomeUnknown(outdated, true)]).toEqual([false, true])
    expect([outcomeUnknown(archived, false), outcomeUnknown(archived, true)]).toEqual([
      false,
      false,
    ])
    expect(outcomeUnknown(new TypeError('Failed to fetch'), false)).toBe(true)
  })

  it('says which refusals leave an earlier send of the same command unknown', () => {
    for (const error of [
      new WritesBlocked('no_access'),
      new WritesBlocked('no_database'),
      new IntakeRequestError(401, 'sign_in_required'),
      new IntakeRequestError(409, 'update_required'),
      new IntakeRequestError(400, 'invalid_request'),
      new IntakeRequestError(409, 'payload_conflict'),
    ]) {
      expect(leavesEarlierSendUnknown(error), error.message).toBe(true)
    }
    expect(leavesEarlierSendUnknown(new IntakeRequestError(409, 'lot_already_approved'))).toBe(
      false,
    )
  })
})
