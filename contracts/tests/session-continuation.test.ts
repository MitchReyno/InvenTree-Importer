import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionContinuation, type SessionStateDto } from '../src/index.ts'

// Written out by hand from the intake server: `RESUMABLE` and the wake sweep for `message`, the
// sweep's pause filter for `paused`, `queueSessionResume`'s newest-attempt rule for `replaced`.
const LIVE: Record<SessionStateDto, string> = {
  waiting_input: 'message',
  finished: 'message',
  interrupted: 'message',
  queued: 'queued',
  waiting_for_capacity: 'queued',
  running: 'running',
  cancelling: 'running',
  failed: 'fresh',
  resume_unavailable: 'fresh',
  cancelled: 'fresh',
  waiting_for_login: 'sign_in',
}

const PAUSED: Record<SessionStateDto, string> = {
  ...LIVE,
  waiting_input: 'paused',
  finished: 'paused',
  interrupted: 'paused',
  queued: 'paused',
  waiting_for_capacity: 'paused',
}

const states = Object.keys(LIVE) as SessionStateDto[]

test('a current session in a live batch continues by its state', () => {
  for (const state of states) {
    const continuation = sessionContinuation({
      state,
      current: true,
      paused: false,
      archived: false,
    })
    assert.equal(continuation, LIVE[state], state)
  }
})

test('a paused batch holds what a message or the queue would continue', () => {
  for (const state of states) {
    const continuation = sessionContinuation({
      state,
      current: true,
      paused: true,
      archived: false,
    })
    assert.equal(continuation, PAUSED[state], state)
  }
})

test('a replaced attempt is history, whatever its batch, and an archived batch comes first', () => {
  for (const state of states) {
    for (const paused of [false, true]) {
      for (const archived of [false, true]) {
        const facts = { state, paused, archived }
        assert.equal(sessionContinuation({ ...facts, current: false }), 'replaced', state)
        if (archived) {
          assert.equal(sessionContinuation({ ...facts, current: true }), 'archived', state)
        }
      }
    }
  }
})
