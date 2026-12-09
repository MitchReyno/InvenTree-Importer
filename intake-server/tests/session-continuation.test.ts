import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionContinuationDto, SessionStateDto } from '@invimport/contracts'
import { decideContinuation, type ContinuationFacts } from '#/agents/session/continuation.ts'
import type { GroupMember } from '#/agents/session/group-members.ts'

/**
 * The action for a current session of one job in a live batch, written out by hand from the
 * runner: `RESUMABLE` (`session-runner.ts`) and the wake sweep resume the idle states on a message,
 * the queue claims queued ones, and Start fresh replaces the stopped ones.
 */
const ACTION: Record<SessionStateDto, SessionContinuationDto['action']> = {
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
  waiting_for_login: 'fresh',
}

const STATES = Object.keys(ACTION) as SessionStateDto[]

function facts(state: SessionStateDto | null, change: Partial<ContinuationFacts> = {}) {
  return {
    sessionState: state,
    attemptState: 'running',
    job: 'current',
    paused: false,
    archived: false,
    group: null,
    freshRefusal: null,
    ...change,
  } satisfies ContinuationFacts
}

function member(jobId: string, change: Partial<GroupMember> = {}): GroupMember {
  return {
    jobId,
    lotId: `lot-${jobId}`,
    state: 'running',
    membership: 'active',
    held: false,
    current: true,
    ...change,
  }
}

test('a current session in a live batch continues by its state alone', () => {
  for (const state of STATES) {
    const continuation = decideContinuation(facts(state))
    assert.equal(continuation.action, ACTION[state], state)
    assert.deepEqual(
      continuation.needs,
      state === 'waiting_for_login' ? ['sign_in'] : [],
      `${state} needs`,
    )
  }
  assert.deepEqual(decideContinuation(facts(null)), { action: 'none', needs: [] })
})

test('pause gates what the wake sweep or claim does, archive also gates Start fresh, in order', () => {
  for (const state of STATES) {
    const action = ACTION[state]
    const waits = action === 'message' || action === 'queued'
    const paused = decideContinuation(facts(state, { paused: true }))
    const archived = decideContinuation(facts(state, { archived: true }))
    const both = decideContinuation(facts(state, { paused: true, archived: true }))
    const signIn = state === 'waiting_for_login' ? (['sign_in'] as const) : []
    assert.equal(paused.action, action, state)
    assert.deepEqual(paused.needs, [...(waits ? ['resume_agents'] : []), ...signIn], state)
    const unarchive = waits || action === 'fresh' ? ['unarchive'] : []
    assert.deepEqual(archived.needs, [...unarchive, ...signIn], state)
    assert.deepEqual(
      both.needs,
      [...(waits ? ['resume_agents'] : []), ...unarchive, ...signIn],
      `${state} archived and paused`,
    )
  }
})

test('a session whose job moved on is replaced, and one whose job waits unclaimed is history', () => {
  for (const state of STATES) {
    for (const batch of [{}, { paused: true }, { archived: true }]) {
      assert.deepEqual(decideContinuation(facts(state, { ...batch, job: 'moved_on' })), {
        action: 'replaced',
        needs: [],
      })
      assert.deepEqual(decideContinuation(facts(state, { ...batch, job: 'unclaimed' })), {
        action: 'history',
        needs: [],
      })
    }
  }
})

test('a committed cancel is final before the worker settles the session row', () => {
  for (const state of STATES.filter((state) => ACTION[state] !== 'running')) {
    assert.deepEqual(
      decideContinuation(facts(state, { attemptState: 'cancelled' })),
      {
        action: 'fresh',
        needs: [],
        stopped: 'cancelled',
      },
      state,
    )
  }
  // A running turn still settles first.
  assert.equal(
    decideContinuation(facts('running', { attemptState: 'cancelled' })).action,
    'running',
  )
})

test('a group lot that Match holds or that left is sent through a peer, or waits when none can take it', () => {
  const group = (viewer: string, members: GroupMember[]) => ({
    group: { viewerJobId: viewer, members },
  })
  const active = member('a')
  const held = member('b', { held: true })
  const departed = member('c', { membership: 'cancelled', state: 'cancelled' })

  assert.deepEqual(decideContinuation(facts('interrupted', group('a', [active, held]))), {
    action: 'message',
    needs: [],
  })
  assert.deepEqual(decideContinuation(facts('interrupted', group('b', [active, held]))), {
    action: 'message',
    needs: [],
    lot: { standing: 'held', via: { job_id: 'a', lot_id: 'lot-a' } },
  })
  assert.deepEqual(
    decideContinuation(facts('waiting_input', { ...group('c', [active, departed]), paused: true })),
    {
      action: 'message',
      needs: ['resume_agents'],
      lot: { standing: 'departed', via: { job_id: 'a', lot_id: 'lot-a' } },
    },
  )
  assert.deepEqual(decideContinuation(facts('interrupted', group('b', [held, departed]))), {
    action: 'none',
    needs: [],
    lot: { standing: 'held', via: null },
  })
  // A group every lot left is over, whatever its session row says.
  assert.deepEqual(
    decideContinuation(
      facts('interrupted', { ...group('c', [departed]), attemptState: 'superseded' }),
    ),
    { action: 'history', needs: [] },
  )
  // Only a message needs a lot that reads; a stopped group is replaced through any of its lots.
  assert.equal(decideContinuation(facts('failed', group('b', [held]))).action, 'fresh')
})

test('Start fresh refused for a reason no step clears says so; an archived batch is a step', () => {
  assert.deepEqual(decideContinuation(facts('failed', { freshRefusal: 'match_waiting' })), {
    action: 'fresh',
    needs: [],
    stopped: 'failed',
    fresh_refusal: 'match_waiting',
  })
  assert.deepEqual(
    decideContinuation(facts('failed', { archived: true, freshRefusal: 'batch_archived' })),
    { action: 'fresh', needs: ['unarchive'], stopped: 'failed' },
  )
  // Only a session a fresh one continues carries the refusal.
  assert.deepEqual(decideContinuation(facts('interrupted', { freshRefusal: 'match_waiting' })), {
    action: 'message',
    needs: [],
  })
})
