import { describe, expect, it } from 'vitest'
import {
  freshUnavailable,
  isAgentStage,
  lastingRefusal,
  liveRead,
  lotStage,
  nextFocusAfter,
  onStep,
  refusalAfterLeaving,
  refusedFrom,
  unreadAfterFailureMessage,
  type StartFreshContext,
} from './workspace-rules'

describe('steps', () => {
  it('knows the steps that run a model, and the ones a lot has', () => {
    expect(isAgentStage('examine')).toBe(true)
    expect(isAgentStage('match')).toBe(false)
    expect(isAgentStage('overview')).toBe(false)

    expect(lotStage('research')).toBe('research')
    expect(lotStage('images')).toBe('images')
    expect(lotStage('examine')).toBeNull()
  })

  it('shows a job on its own step and on the overview', () => {
    expect(onStep('research', 'research')).toBe(true)
    expect(onStep('research', 'images')).toBe(false)
    expect(onStep('research', 'overview')).toBe(true)
  })
})

describe('liveRead', () => {
  const read = { isSuccess: true, isError: false, fetchStatus: 'idle' }

  it('takes a read that landed, and withholds one that failed or paused', () => {
    expect(liveRead(read)).toBe(true)
    expect(liveRead({ ...read, fetchStatus: 'fetching' })).toBe(true)
    expect(liveRead({ ...read, isSuccess: false })).toBe(false)
    expect(liveRead({ ...read, isError: true })).toBe(false)
    expect(liveRead({ ...read, fetchStatus: 'paused' })).toBe(false)
  })
})

const ready: StartFreshContext = {
  replaceable: true,
  archived: false,
  offline: false,
  blocked: false,
  source: { current: true, failed: false },
  settings: { revision: '5', current: true, failed: false },
}
const allowed = { allowed: true } as const
const notReplaceable = { allowed: false, reason: 'session_not_replaceable' } as const
const noMedia = { allowed: false, reason: 'media_not_ready' } as const
const retired = { allowed: false, reason: 'subject_retired' } as const

const ARCHIVED = /archived/
const NO_MEDIA = /isn’t ready/
const RETIRED = /lot was retired/

describe('freshUnavailable', () => {
  it('has no reason for a job that may start fresh, or whose eligibility is not known', () => {
    expect(freshUnavailable({ start_fresh: allowed }, ready)).toBeUndefined()
    expect(freshUnavailable(undefined, ready)).toBeUndefined()
  })

  it('names the setup, then the archive, then the read, then what is waited for, then the job', () => {
    const job = { start_fresh: retired }
    const waiting = { ...ready, blocked: true }
    const failed = { ...waiting, offline: true }
    const archived = { ...failed, archived: true }

    expect(freshUnavailable(job, { ...archived, replaceable: false })).toBe(
      'Start fresh is not available for this setup.',
    )
    expect(freshUnavailable(job, archived)).toMatch(ARCHIVED)
    expect(freshUnavailable(job, failed)).toBe('Processing status is unavailable.')
    expect(freshUnavailable(job, waiting)).toBe('Updating…')
    expect(freshUnavailable(job, ready)).toMatch(RETIRED)
  })

  it('waits for the read a decision came from, and for the settings it used', () => {
    const decided = { start_fresh: { ...allowed, settings_revision: '5' } }
    const settings = { revision: '5', current: true, failed: false }

    expect(freshUnavailable(decided, ready)).toBeUndefined()
    expect(freshUnavailable(decided, { ...ready, settings: undefined })).toBeUndefined()
    expect(freshUnavailable(decided, { ...ready, source: { current: false, failed: false } })).toBe(
      'Updating…',
    )
    expect(freshUnavailable(decided, { ...ready, settings: { ...settings, revision: '6' } })).toBe(
      'Updating…',
    )
    expect(freshUnavailable(decided, { ...ready, settings: { ...settings, failed: true } })).toBe(
      'Status unavailable',
    )
  })
})

describe('lastingRefusal', () => {
  const none = new Set<string>()
  const job = { subject_id: 'lot', start_fresh: allowed }

  it('leaves the attempt’s own state to the reads, and keeps every other refusal', () => {
    expect(lastingRefusal(job, ready, none)).toBeUndefined()
    expect(lastingRefusal({ ...job, start_fresh: notReplaceable }, ready, none)).toBeUndefined()
    expect(lastingRefusal({ ...job, start_fresh: retired }, ready, none)).toMatch(RETIRED)
    expect(lastingRefusal({ ...job, start_fresh: noMedia }, ready, none)).toMatch(NO_MEDIA)
    expect(lastingRefusal(undefined, { ...ready, offline: true }, none)).toBe(
      'Processing status is unavailable.',
    )
  })

  it('doesn’t give a refusal decided with other settings as the reason', () => {
    const overtaken = { ...job, start_fresh: { ...noMedia, settings_revision: '4' } }
    expect(lastingRefusal(overtaken, ready, none)).toBe('Updating…')
  })

  it('knows a retired lot whatever its job says, but the archive comes first', () => {
    const gone = new Set(['lot'])
    expect(lastingRefusal(job, ready, gone)).toMatch(RETIRED)
    expect(lastingRefusal({ ...job, subject_id: null }, ready, gone)).toBeUndefined()
    expect(lastingRefusal(job, { ...ready, archived: true }, gone)).toMatch(ARCHIVED)
    expect(lastingRefusal(job, { ...ready, replaceable: false }, gone)).toBe(
      'Start fresh is not available for this setup.',
    )
  })
})

describe('nextFocusAfter', () => {
  const questions = [
    { id: 'answered', step: 'research' },
    { id: 'elsewhere', step: 'images' },
    { id: 'next', step: 'research' },
    { id: 'later', step: 'research' },
  ] as const

  it('goes to the step’s next open question, then to its Answered heading', () => {
    const page = { view: 'research', onSessionPage: false } as const
    expect(nextFocusAfter('answered', { ...page, questions })).toEqual({
      kind: 'question',
      questionId: 'next',
    })
    expect(nextFocusAfter('answered', { ...page, questions: questions.slice(0, 2) })).toEqual({
      kind: 'answered',
    })
  })

  it('finds the form later on a session page, and stays put on the overview', () => {
    expect(
      nextFocusAfter('answered', { view: 'research', onSessionPage: true, questions }),
    ).toEqual({ kind: 'page_form', after: 'answered' })
    expect(
      nextFocusAfter('answered', { view: 'overview', onSessionPage: false, questions }),
    ).toBeNull()
  })
})

describe('a refused command', () => {
  const fromDrawer = { message: 'Refused', drawer: { jobId: 'job', attemptId: 'attempt' } }
  const unclaimed = { message: 'Refused', drawer: { jobId: 'job', attemptId: null } }
  const fromPage = { message: 'Refused', drawer: null }

  it('belongs to the drawer session it was sent from', () => {
    expect(refusedFrom(fromDrawer, 'job', 'attempt')).toBe(true)
    expect(refusedFrom(unclaimed, 'job', 'attempt')).toBe(true)
    expect(refusedFrom(fromDrawer, 'job', 'another')).toBe(false)
    expect(refusedFrom(fromDrawer, 'another', 'attempt')).toBe(false)
    expect(refusedFrom(fromPage, 'job', 'attempt')).toBe(false)
    expect(refusedFrom(null, 'job', 'attempt')).toBe(false)
  })

  it('goes with its drawer, and stays when it was the page’s or another session’s', () => {
    expect(refusalAfterLeaving(fromDrawer, 'job')).toBeNull()
    expect(refusalAfterLeaving(fromDrawer, 'another')).toBe(fromDrawer)
    expect(refusalAfterLeaving(fromDrawer, null)).toBe(fromDrawer)
    expect(refusalAfterLeaving(fromPage, 'job')).toBe(fromPage)
    expect(refusalAfterLeaving(null, 'job')).toBeNull()
  })

  it('says what is known when the read after it failed too', () => {
    const retry = { kind: 'retry', beforeLookup: true, message: 'Refused' } as const
    expect(unreadAfterFailureMessage({ kind: 'stale' }, undefined)).toMatch(/Your answer is kept/)
    expect(unreadAfterFailureMessage(retry, undefined)).toMatch(/The answer form says/)
    expect(unreadAfterFailureMessage({ ...retry, beforeLookup: false }, undefined)).toMatch(
      /Refresh before sending/,
    )
    expect(unreadAfterFailureMessage({ kind: 'invalid' }, 'Why.')).toMatch(/Refresh before sending/)
    expect(unreadAfterFailureMessage(null, 'The batch is archived.')).toMatch(
      /^The batch is archived\. Current status is unavailable/,
    )
    expect(unreadAfterFailureMessage(null, undefined)).toMatch(/^Command not confirmed/)
  })
})
