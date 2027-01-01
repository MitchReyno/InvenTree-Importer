import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { START_FRESH_REFUSAL_TEXT, START_FRESH_REFUSALS } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { invalidateStartFreshReads, startFreshReason, startFreshRefusal } from './start-fresh'

describe('start-fresh', () => {
  it('gives a reason only when it would be refused', () => {
    const [reason] = START_FRESH_REFUSALS

    expect(startFreshReason(undefined)).toBeUndefined()
    expect(startFreshReason({ allowed: true })).toBeUndefined()
    expect(startFreshReason({ allowed: false, reason })).toBe(START_FRESH_REFUSAL_TEXT[reason])
  })

  it('explains the server’s refusals, a stale read among them, and nothing else', () => {
    const refusal = (code: string) => startFreshRefusal(new IntakeRequestError(409, code))

    for (const code of START_FRESH_REFUSALS) {
      expect(refusal(code)).toBe(START_FRESH_REFUSAL_TEXT[code])
    }
    // Shortening notes can't help a lot with too many photos, so it is never the only advice.
    expect(refusal('media_input_capacity')).toMatch(/Remove some photos or documents.*may be/)
    expect(refusal('processing_input_capacity')).toMatch(/Shorten long notes, or remove some/)
    expect(refusal('stale_attempt')).toMatch(/^The session changed/)
    expect(refusal('revision_conflict')).toMatch(/^The batch changed/)
    expect(refusal('internal_error')).toBeUndefined()
    expect(startFreshRefusal(new Error('stale_attempt'))).toBeUndefined()
  })

  it('reads again what says whether it would be accepted, for this server alone', () => {
    const client = new QueryClient()
    const scope: ServerScope = {
      origin: 'http://intake',
      actorId: 'actor',
      targetId: 'target',
      targetContextId: 'context',
    }
    const other = { ...scope, targetId: 'another target' }
    const keys = {
      processing: [...serverQueryKey(scope, 'processing'), 'batch'],
      sessions: serverQueryKey(scope, 'agent-sessions'),
      capture: serverQueryKey(scope, 'capture'),
      elsewhere: serverQueryKey(other, 'processing'),
    }
    for (const key of Object.values(keys)) {
      client.setQueryData(key, 'read')
    }

    invalidateStartFreshReads(client, scope)

    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated

    expect(stale(keys.processing)).toBe(true)
    expect(stale(keys.sessions)).toBe(true)
    expect(stale(keys.capture)).toBe(false)
    expect(stale(keys.elsewhere)).toBe(false)
  })
})
