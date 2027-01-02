import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { SessionContinuationDto, SessionStateDto } from '@invimport/contracts'
import {
  decideContinuation,
  gateAction,
  readsGates,
  readsIdleGate,
  readsWakeGate,
  type ContinuationFacts,
  type ContinuationGates,
  type LotGate,
} from '#/agents/session/continuation.service.ts'
import type { GroupMember } from './group/group-members.service.ts'

useSystemClock()

describe('session-continuation', () => {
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
      gates: OPEN,
      ...change,
    } satisfies ContinuationFacts
  }

  /** Gates that pass: the inbox takes the lot's send and nothing parks it. */
  const OPEN: ContinuationGates = {
    lots: [lot('a')],
    claim: [],
    wakes: false,
    idles: false,
    settling: false,
  }

  function lot(jobId: string, change: Partial<LotGate> = {}): LotGate {
    return { jobId, lotId: `lot-${jobId}`, reads: true, waits: [], ...change }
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
      assert.strictEqual(continuation.action, ACTION[state], state)
      assert.deepEqual(
        continuation.needs,
        state === 'waiting_for_login' ? ['sign_in'] : [],
        `${state} needs`,
      )
    }
    assert.deepEqual(decideContinuation(facts(null)), { action: 'none', needs: [] })
  })

  test('unread gate flags do not affect decideContinuation', () => {
    for (const state of STATES) {
      const action = ACTION[state]
      const gated = action === 'message' || action === 'queued' ? action : null
      assert.strictEqual(gateAction(facts(state)), gated, state)
      assert.strictEqual(readsGates(facts(state)), gated !== null, state)
    }
    assert.strictEqual(readsWakeGate('message'), true)
    assert.strictEqual(readsWakeGate('queued'), false)
    assert.strictEqual(readsIdleGate('queued', []), true)
    assert.strictEqual(readsIdleGate('queued', ['match']), false)
    assert.strictEqual(readsIdleGate('message', []), false)
    for (const state of ['queued', 'waiting_for_capacity'] as const) {
      for (const claim of [[], ['match'], ['identity']] as const) {
        for (const idles of [false, true]) {
          assert.deepEqual(
            decideContinuation(
              facts(state, { gates: { ...OPEN, claim: [...claim], wakes: true, idles } }),
            ),
            decideContinuation(
              facts(state, { gates: { ...OPEN, claim: [...claim], wakes: false, idles } }),
            ),
            `${state} claim=${claim.join(',')} idles=${idles}: wakes is unused`,
          )
        }
      }
      for (const claim of [['match'], ['identity']] as const) {
        assert.deepEqual(
          decideContinuation(
            facts(state, { gates: { ...OPEN, claim: [...claim], wakes: false, idles: true } }),
          ),
          decideContinuation(
            facts(state, { gates: { ...OPEN, claim: [...claim], wakes: false, idles: false } }),
          ),
          `${state} blocked claim=${claim.join(',')}: idles is unused`,
        )
      }
    }
    for (const state of ['waiting_input', 'finished', 'interrupted'] as const) {
      for (const wakes of [false, true]) {
        assert.deepEqual(
          decideContinuation(facts(state, { gates: { ...OPEN, wakes, idles: true } })),
          decideContinuation(facts(state, { gates: { ...OPEN, wakes, idles: false } })),
          `${state} wakes=${wakes}: idles is unused`,
        )
      }
    }
  })

  test('pause gates what the wake sweep or claim does, archive also gates Start fresh, in order', () => {
    for (const state of STATES) {
      const action = ACTION[state]
      const waits = action === 'message' || action === 'queued'
      const paused = decideContinuation(facts(state, { paused: true }))
      const archived = decideContinuation(facts(state, { archived: true }))
      const both = decideContinuation(facts(state, { paused: true, archived: true }))
      const signIn = state === 'waiting_for_login' ? (['sign_in'] as const) : []
      assert.strictEqual(paused.action, action, state)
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
    assert.strictEqual(
      decideContinuation(facts('running', { attemptState: 'cancelled' })).action,
      'running',
    )
  })

  test('a lot that left a running group is told so, and the lots it still works on are not', () => {
    const active = member('a')
    const held = member('b', { held: true })
    const skipped = member('c', { membership: 'finished', state: 'superseded' })
    const seenFrom = (viewer: string, members: GroupMember[]) =>
      decideContinuation(facts('running', { group: { viewerJobId: viewer, members }, gates: null }))

    const running: SessionContinuationDto = { action: 'running', needs: [] }
    const members = [held, active, skipped]
    assert.deepEqual(seenFrom('a', members), running)
    assert.deepEqual(seenFrom('b', members), running)
    assert.deepEqual(seenFrom('c', members), {
      ...running,
      lot: { standing: 'departed', via: { job_id: 'a', lot_id: 'lot-a' } },
    })
    assert.deepEqual(seenFrom('c', [held, skipped]), {
      ...running,
      lot: { standing: 'departed', via: null },
    })
  })

  test('a group lot that Match holds or that left is sent through a peer, or waits when none can take it', () => {
    // The inbox takes an active, unheld lot's send (`readsLot`); a held or departed lot's it refuses.
    const group = (viewer: string, members: GroupMember[]) => ({
      group: { viewerJobId: viewer, members },
      gates: {
        lots: members.map((item) =>
          lot(item.jobId, {
            reads: item.membership === 'active' && !item.held,
            waits: item.held ? ['match' as const] : [],
          }),
        ),
        claim: [],
        wakes: false,
        idles: false,
        settling: false,
      },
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
      decideContinuation(
        facts('waiting_input', { ...group('c', [active, departed]), paused: true }),
      ),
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
      waits_for: ['match'],
    })
    // With no lot to message, the batch's steps still stand in front of Match clearing one.
    assert.deepEqual(
      decideContinuation(facts('interrupted', { ...group('b', [held]), paused: true })),
      {
        action: 'none',
        needs: ['resume_agents'],
        lot: { standing: 'held', via: null },
        waits_for: ['match'],
      },
    )
    // A group every lot left is over, whatever its session row says.
    assert.deepEqual(
      decideContinuation(
        facts('interrupted', { ...group('c', [departed]), attemptState: 'superseded' }),
      ),
      { action: 'history', needs: [] },
    )
    // Only a message needs a lot that reads; a stopped group is replaced through any of its lots.
    assert.strictEqual(decideContinuation(facts('failed', group('b', [held]))).action, 'fresh')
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

  test("a message the inbox takes but no turn reads yet is queued until the runner's gate clears", () => {
    const sealed = decideContinuation(
      facts('interrupted', {
        gates: {
          lots: [lot('a', { waits: ['identity'] })],
          claim: ['identity'],
          wakes: false,
          idles: false,
          settling: false,
        },
      }),
    )
    assert.deepEqual(sealed, { action: 'message', needs: [], waits_for: ['identity'] })
    // A held lot's message goes through a lot whose items wake a turn, before one that would wait.
    const viewer = member('a', { held: true })
    const parked = member('b')
    const runnable = member('c')
    assert.deepEqual(
      decideContinuation(
        facts('waiting_input', {
          group: { viewerJobId: 'a', members: [viewer, parked, runnable] },
          gates: {
            lots: [
              lot('a', { reads: false, waits: ['match'] }),
              lot('b', { waits: ['identity'] }),
              lot('c'),
            ],
            claim: [],
            wakes: false,
            idles: false,
            settling: false,
          },
        }),
      ),
      {
        action: 'message',
        needs: [],
        lot: { standing: 'held', via: { job_id: 'c', lot_id: 'lot-c' } },
      },
    )
  })

  test('a queued turn the claim would park, or settle, says so', () => {
    assert.deepEqual(
      decideContinuation(
        facts('queued', {
          gates: {
            lots: [],
            claim: ['match', 'identity'],
            wakes: false,
            idles: false,
            settling: false,
          },
        }),
      ),
      { action: 'queued', needs: [], waits_for: ['match', 'identity'] },
    )
    assert.deepEqual(
      decideContinuation(
        facts('queued', {
          gates: { lots: [], claim: 'settles', wakes: false, idles: false, settling: false },
        }),
      ),
      {
        action: 'history',
        needs: [],
      },
    )
    assert.throws(() => decideContinuation(facts('queued', { gates: null })), /gates_unread/)
  })

  test('a queued group read from a lot whose sends the inbox refuses says so, with a peer if any', () => {
    const held = member('a', { held: true })
    const group = { viewerJobId: 'a', members: [held, member('b')] }
    assert.deepEqual(
      decideContinuation(
        facts('queued', {
          group,
          gates: {
            lots: [lot('a', { reads: false, waits: ['match'] }), lot('b')],
            claim: [],
            wakes: false,
            idles: false,
            settling: false,
          },
        }),
      ),
      {
        action: 'queued',
        needs: [],
        lot: { standing: 'held', via: { job_id: 'b', lot_id: 'lot-b' } },
      },
    )
  })

  test('a queued resume with nothing left to do reads as the idle session its claim leaves', () => {
    const idles = { lots: [lot('a')], claim: [], wakes: false, idles: true, settling: false }
    assert.deepEqual(decideContinuation(facts('queued', { gates: idles })), {
      action: 'message',
      needs: [],
    })
    // While the claim waits it stays queued; the claim puts it back only once it runs.
    assert.deepEqual(
      decideContinuation(facts('queued', { gates: { ...idles, claim: ['match'] } })),
      {
        action: 'queued',
        needs: [],
        waits_for: ['match'],
      },
    )
  })

  test('a session holding only young value notices waits for them to settle, idle or put back idle', () => {
    const settling = { lots: [lot('a')], claim: [], wakes: false, idles: false, settling: true }
    const waiting: SessionContinuationDto = {
      action: 'queued',
      needs: [],
      waits_for: ['notices_settling'],
    }
    assert.deepEqual(decideContinuation(facts('finished', { gates: settling })), waiting)
    assert.deepEqual(
      decideContinuation(facts('queued', { gates: { ...settling, idles: true } })),
      waiting,
    )
    // What else would hold the turn is said first.
    assert.deepEqual(
      decideContinuation(facts('finished', { gates: { ...settling, claim: ['match'] } })),
      { ...waiting, waits_for: ['match', 'notices_settling'] },
    )
    // The control: any item that may wake it now does.
    assert.deepEqual(
      decideContinuation(facts('finished', { gates: { ...settling, wakes: true } })),
      { action: 'queued', needs: [] },
    )
  })

  test('an idle session the sweep wakes with no new message reads as queued', () => {
    assert.deepEqual(
      decideContinuation(
        facts('finished', {
          paused: true,
          gates: { lots: [lot('a')], claim: [], wakes: true, idles: false, settling: false },
        }),
      ),
      { action: 'queued', needs: ['resume_agents'] },
    )
  })
})
