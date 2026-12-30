import { describe, expect, it } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { processingCommandRefusal } from './command-refusal'

const refused = (status: number, code: string) => new IntakeRequestError(status, code)

describe('processingCommandRefusal', () => {
  it.each([
    [409, 'subject_retired', /successor lots/],
    [412, 'revision_conflict', /batch changed/],
    [412, 'stale_attempt', /session changed/],
    [409, 'attempt_terminal', /already finished/],
    [409, 'match_waiting', /^Nothing selected can start now/],
    [409, 'media_not_ready', /isn’t ready.*couldn’t be read/],
    [409, 'media_input_capacity', /more photos, documents or notes/],
    [409, 'processing_capacity', /more work than one batch can hold/],
    [409, 'batch_archived', /Resume it first/],
    [409, 'stored_data_damaged', /this attempt saved nothing.*check whether it was saved/],
    [409, 'a_code_added_later', /was not accepted/],
  ])('says why %i %s was refused', (status, code, words) => {
    expect(processingCommandRefusal(refused(status, code))).toMatch(words)
  })

  it('gives Start fresh its own reasons, and other refusals the shared ones', () => {
    const startFresh = { startFresh: true }

    expect(processingCommandRefusal(refused(412, 'stale_attempt'), startFresh)).toMatch(
      /^Start fresh was refused: The session changed/,
    )
    expect(processingCommandRefusal(refused(409, 'a_code_added_later'), startFresh)).toMatch(
      /^The command was not accepted/,
    )
  })

  it('says nothing when the outcome, or an earlier send’s, is not known', () => {
    for (const failure of [
      new TypeError('Failed to fetch'),
      refused(500, 'internal_error'),
      new WritesBlocked('update_required'),
    ]) {
      expect(processingCommandRefusal(failure, { unanswered: true })).toBeUndefined()
    }
    expect(processingCommandRefusal(new TypeError('Failed to fetch'))).toBeUndefined()
  })

  it('says a first send that was blocked wasn’t sent', () => {
    expect(processingCommandRefusal(new WritesBlocked('update_required'))).toMatch(
      /reload the page/,
    )
  })
})
