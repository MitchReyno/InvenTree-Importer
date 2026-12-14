import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SESSION_LOT_DEPARTURES,
  type SessionContinuationDto,
  type SessionStateDto,
} from '@invimport/contracts'
import {
  decideContinuation,
  type ContinuationFacts,
  type ContinuationGates,
  type LotGate,
} from '#/agents/session/continuation.ts'
import type { GroupMember } from '#/agents/session/group-members.ts'
import { crashStreakAfter } from '#/agents/session/crash-limit.ts'
import { describe } from 'node:test'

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
      crashLimited: false,
      group: null,
      freshRefusal: null,
      gates: OPEN,
      ...change,
    } satisfies ContinuationFacts
  }

  /** Gates that pass: the inbox takes the lot's send and nothing parks it. */
  const OPEN: ContinuationGates = { lots: [lot('a')], claim: [], wakes: false, idles: false }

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

  test('a crash-limited interrupted session needs Start fresh, whatever its gates say', () => {
    // Gates that would wake it are not read: the sweep never queues a crash-limited session.
    const waking: ContinuationGates = { ...OPEN, wakes: true }
    for (const batch of [
      {},
      { paused: true },
      { archived: true },
      { paused: true, archived: true },
    ]) {
      const continuation = decideContinuation(
        facts('interrupted', { ...batch, crashLimited: true, gates: waking }),
      )
      assert.deepEqual(
        continuation,
        {
          action: 'fresh',
          needs: 'archived' in batch ? ['unarchive'] : [],
          stopped: 'crashed',
        },
        JSON.stringify(batch),
      )
    }
    assert.deepEqual(
      decideContinuation(
        facts('interrupted', { crashLimited: true, freshRefusal: 'match_waiting' }),
      ),
      { action: 'fresh', needs: [], stopped: 'crashed', fresh_refusal: 'match_waiting' },
    )
    // Only a crash-limited session with other lots still active in it is marked shared.
    const crashed = (members: GroupMember[]) =>
      decideContinuation(
        facts('interrupted', { crashLimited: true, group: { viewerJobId: 'a', members } }),
      ).lot_group
    assert.equal(crashed([member('a'), member('b')]), true)
    // A one-lot group, and the last lot left in one, have no other lot to name.
    assert.equal(crashed([member('a')]), undefined)
    assert.equal(crashed([member('a'), member('b', { membership: 'released' })]), undefined)
    assert.equal(crashed([member('a'), member('b', { membership: 'cancelled' })]), undefined)
    // A lot started fresh has moved to another session.
    assert.equal(crashed([member('a'), member('b', { current: false })]), undefined)
    assert.equal(
      decideContinuation(
        facts('failed', { group: { viewerJobId: 'a', members: [member('a'), member('b')] } }),
      ).lot_group,
      undefined,
    )
    // Cancellation, a newer attempt and a requeue come first; other states ignore the fact.
    assert.equal(
      decideContinuation(facts('interrupted', { crashLimited: true, attemptState: 'cancelled' }))
        .stopped,
      'cancelled',
    )
    assert.equal(
      decideContinuation(facts('interrupted', { crashLimited: true, job: 'moved_on' })).action,
      'replaced',
    )
    for (const state of STATES.filter((state) => state !== 'interrupted')) {
      assert.deepEqual(
        decideContinuation(facts(state, { crashLimited: true })),
        decideContinuation(facts(state)),
        state,
      )
    }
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
        lot: {
          standing: 'departed',
          departure: 'cancelled',
          via: { job_id: 'a', lot_id: 'lot-a' },
        },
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
    assert.equal(decideContinuation(facts('failed', group('b', [held]))).action, 'fresh')
  })

  test("a group lot's standing is the same on every outcome that keeps it in the group", () => {
    // A departed lot's job state is deliberately not its membership: how it left comes from the
    // membership whatever the job reads now (a later session's state, or superseded once archived).
    type StandingCase = [
      string,
      GroupMember,
      NonNullable<SessionContinuationDto['lot']> | undefined,
    ]
    const departures = SESSION_LOT_DEPARTURES.map((departure): StandingCase => [
      `departed (${departure})`,
      member('v', { membership: departure, state: 'superseded' }),
      { standing: 'departed', departure, via: null },
    ])
    const standings: StandingCase[] = [
      ['held', member('v', { held: true }), { standing: 'held', via: null }],
      ['reading', member('v'), undefined],
      ...departures,
      [
        'departed (cancelled, job since queued)',
        member('v', { membership: 'cancelled', state: 'queued' }),
        { standing: 'departed', departure: 'cancelled', via: null },
      ],
    ]
    const peer = member('p')
    for (const [standing, viewer, expected] of standings) {
      const members = [viewer, peer]
      // The inbox takes an active, unheld lot's send (`readsLot`).
      const gates: ContinuationGates = {
        lots: members.map((item) =>
          lot(item.jobId, { reads: item.membership === 'active' && !item.held }),
        ),
        claim: [],
        wakes: false,
        idles: false,
      }
      for (const state of STATES) {
        for (const crashLimited of [false, true]) {
          for (const archived of [false, true]) {
            const label = `${standing} viewer, ${state}${crashLimited ? ', crash-limited' : ''}${archived ? ', archived' : ''}`
            const continuation = decideContinuation(
              facts(state, {
                crashLimited,
                archived,
                gates,
                group: { viewerJobId: 'v', members },
              }),
            )
            if (!expected) {
              assert.equal(continuation.lot, undefined, label)
              continue
            }
            const routed = continuation.action === 'message' || continuation.action === 'queued'
            assert.deepEqual(
              continuation.lot,
              { ...expected, via: routed ? { job_id: 'p', lot_id: 'lot-p' } : null },
              label,
            )
          }
        }
      }
      // A session the lot's job no longer holds, or one every lot left, is not the lot's to stand in.
      for (const ended of [
        { job: 'moved_on' },
        { job: 'unclaimed' },
        { attemptState: 'superseded' },
      ] as const) {
        const continuation = decideContinuation(
          facts('interrupted', { ...ended, gates, group: { viewerJobId: 'v', members } }),
        )
        assert.equal(continuation.lot, undefined, `${standing} viewer, ${JSON.stringify(ended)}`)
      }
    }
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
          gates: { lots: [], claim: ['match', 'inventory'], wakes: false, idles: false },
        }),
      ),
      { action: 'queued', needs: [], waits_for: ['match', 'inventory'] },
    )
    assert.deepEqual(
      decideContinuation(
        facts('queued', { gates: { lots: [], claim: 'settles', wakes: false, idles: false } }),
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
    const idles = { lots: [lot('a')], claim: [], wakes: false, idles: true }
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

  test('an idle session the sweep wakes with no new message reads as queued', () => {
    assert.deepEqual(
      decideContinuation(
        facts('finished', {
          paused: true,
          gates: { lots: [lot('a')], claim: [], wakes: true, idles: false },
        }),
      ),
      { action: 'queued', needs: ['resume_agents'] },
    )
  })

  test('the crash streak grows on an interruption, clears on a clean settlement and keeps otherwise', () => {
    assert.equal(crashStreakAfter('interrupted', 2), 3)
    for (const clean of ['finished', 'waiting_input', 'queued'] as const) {
      assert.equal(crashStreakAfter(clean, 2), 0, clean)
    }
    for (const other of [
      'failed',
      'cancelled',
      'resume_unavailable',
      'waiting_for_login',
    ] as const) {
      assert.equal(crashStreakAfter(other, 2), 2, other)
    }
  })
})
