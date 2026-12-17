import { useSystemClock } from '#test/support/clocks.ts'
// A seeded randomised sequence over lanes started for one credential version (design decision 6).
// Credential saves, sign-outs, retirements, dropped connections and held removals are injected
// between the coordinator's calls inside one dispatch: after the start line and before the
// keeper resolves it, before the guest greets, inside `recordChild`, in the send gate, and
// before a probe lane starts or greets. Lanes that greet use the real guest turn handler.
// Invariants are checked after every attempt; a failure prints its seed and events.
// `LANE_SEQUENCE_SEEDS` widens the search, `LANE_SEQUENCE_FIRST_SEED` starts it later and
// `LANE_SEQUENCE_TRACE=1` prints each passing seed's events, to check what the search reaches.
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import type { nativeTurn } from './turns/native-turn.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import {
  laneContext,
  laneManifest,
  laneTurn,
  laneWorld,
  realGuest,
  type LaneBinding,
  type LaneKind,
  type StartedLane,
} from '#test/support/vm-lanes.ts'

useSystemClock()

describe('shared-vm-lane-sequence', () => {
  const SEEDS = Number(process.env.LANE_SEQUENCE_SEEDS ?? '8')
  const FIRST_SEED = Number(process.env.LANE_SEQUENCE_FIRST_SEED ?? '1')
  const ATTEMPTS_PER_SEED = 6
  const INITIAL_VERSIONS = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(32))

  /** A small deterministic generator (mulberry32). */
  function generator(seed: number) {
    let state = seed >>> 0
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0
      let value = state
      value = Math.imul(value ^ (value >>> 15), value | 1)
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
    return {
      chance: (p: number) => next() < p,
      pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)],
    }
  }

  /** How a dispatched attempt's turn goes, chosen before it starts. */
  type Plan = 'done' | 'fail' | 'drop_at_record' | 'drop_in_turn'

  interface Attempt {
    id: string
    kind: LaneKind
    plan: Plan
    /** The selector its start line must carry. */
    selector: string
    /** Whether its run's removal is held when its connection drops. */
    hold: boolean
    children: { command: string }[]
    settled?: unknown
  }

  async function runSeed(t: TestHooks, seed: number, trace: string[]) {
    const random = generator(seed)
    const known = [...INITIAL_VERSIONS]
    const attempts = new Map<string, Attempt>()
    // Every turn the guest ran: which lane ran it, for which attempt.
    const ran: { attempt: string; lane: LaneBinding }[] = []
    // Every lane started, with the commands its guest received.
    const lanes: StartedLane[] = []
    const guests: Promise<unknown>[] = []
    // The event injected at a point inside a dispatch; `busy` keeps injections from nesting.
    let droppedProbe = false
    let busy = false
    let checks = 0

    /** A newly checked version, which the guest now holds. */
    const checked = () => {
      checks += 1
      const version = checks.toString(16).padStart(32, 'e')
      known.push(version)
      world.keeper.versions.add(version)
      return version
    }

    const inject = async (point: string) => {
      if (busy) {
        return
      }
      busy = true
      try {
        const event = random.pick([
          'none',
          'none',
          'none',
          'save',
          'save',
          'sign_out',
          'retire',
        ] as const)
        trace.push(`${point}:${event}`)
        if (event === 'save') {
          // A save chooses a version the guest holds, or one just checked.
          const held = known.filter(
            (id) => world.keeper.versions.has(id) && !world.keeper.retired.has(id),
          )
          const version = random.chance(0.3) || held.length === 0 ? checked() : random.pick(held)
          world.keeper.defaults.claude = version
          trace.push(`saved:${version.slice(0, 1)}`)
        } else if (event === 'sign_out') {
          world.keeper.defaults.claude = null
        } else if (event === 'retire') {
          // The keeper refuses a version a journaled run still names (`keeper.mjs`, `retire`).
          const live = new Set(
            [...world.keeper.runs.values()]
              .filter((run) => !existsSync(join(world.recordsDir, run.run_id + '.removed')))
              .map((run) => run.version_id),
          )
          const candidates = known.filter((id) => world.keeper.versions.has(id) && !live.has(id))
          if (candidates.length) {
            const version = random.pick(candidates)
            world.keeper.retired.add(version)
            trace.push(`retired:${version.slice(0, 1)}`)
          }
        }
      } finally {
        busy = false
      }
    }

    const runNativeFor =
      (lane: StartedLane): typeof nativeTurn =>
      async (context, _opening, request) => {
        const attempt = attempts.get(context.identity.attemptId)!
        ran.push({ attempt: attempt.id, lane: lane.binding })
        await request({ provider: { providerSessionId: 'p-' + attempt.id, actualModel: 'm' } })
        if (attempt.plan === 'fail') {
          throw new Error('provider_failed')
        }
        if (attempt.plan === 'drop_in_turn') {
          world.keeper.holdRemovals = attempt.hold
          await inject('in_turn')
          lane.socket.destroy()
          await delay(20)
          throw new Error('dropped')
        }
      }

    const world = await laneWorld(
      t,
      {
        beforeResolve: (_route, selector) => inject(`start(${selector.slice(0, 7)})`),
        beforeGreet: async (binding) => {
          await inject(`greet(${binding.selector.slice(0, 7)})`)
          // A held removal lands before the probe reads, or not at all.
          if (binding.selector === 'probe' && world.keeper.holdRemovals && random.chance(0.5)) {
            world.keeper.holdRemovals = false
            for (const attempt of attempts.values()) {
              const run = runOf(attempt)
              if (run && attempt.hold) {
                await world.keeper.remove(run)
                trace.push('removal_landed')
              }
            }
          }
        },
        serve: (lane) => {
          lanes.push(lane)
          // A relay can lose its first probe before greeting. Leave a later probe
          // available after cleanup, including for the startup removal check.
          if (lane.selector === 'probe' && !droppedProbe && random.chance(0.4)) {
            droppedProbe = true
            trace.push('probe_lost_before_greeting')
            lane.socket.destroy()
            return
          }
          guests.push(
            realGuest(world, lane, runNativeFor(lane)).catch(() => {
              lane.socket.destroy()
            }),
          )
        },
      },
      { startedTeardownMs: 200 },
    )
    for (const id of known) {
      world.keeper.versions.add(id)
    }
    world.keeper.defaults.claude = known[0]
    await world.offer('claude', 'plain')
    await world.offer('claude', 'tools')

    for (let index = 0; index < ATTEMPTS_PER_SEED; index++) {
      droppedProbe = false
      const kind = random.pick(['plain', 'tools'] as const)
      const plan = random.pick(['done', 'done', 'fail', 'drop_at_record', 'drop_in_turn'] as const)
      const named = random.chance(0.3) ? random.pick(known) : undefined
      const hold = random.chance(0.4)
      world.keeper.holdRemovals = false
      let laneOfAttempt: StartedLane | undefined
      const context = laneContext(laneManifest('claude', kind), {
        credentialVersion: named,
        onRecord: async () => {
          await inject('record')
          if (plan === 'drop_at_record') {
            laneOfAttempt = lanes.find((lane) => lane.binding.run_id === runOfChild(context))
            laneOfAttempt?.socket.destroy()
          }
        },
      })
      context.value.sendGate = async (send) => {
        await inject('send')
        await send()
      }
      const attempt: Attempt = {
        id: context.value.identity.attemptId,
        kind,
        plan,
        selector: named ?? 'default',
        hold,
        children: context.children as { command: string }[],
      }
      attempts.set(attempt.id, attempt)
      trace.push(`dispatch ${index} ${kind} ${plan} ${attempt.selector.slice(0, 7)} hold=${hold}`)
      attempt.settled = await world.bridge.driver(laneTurn, context.value).then(
        () => 'done',
        (error: unknown) => error,
      )
      trace.push(`settled ${settlementLabel(attempt.settled)}`)
      await checkAttempt(attempt)
      if (attempt.settled instanceof ResearchReapPendingError) {
        // The held removal lands; a later startup check confirms the run gone from its record.
        world.keeper.holdRemovals = false
        await world.keeper.remove(runOf(attempt)!)
        const confirmed = await world.bridge.confirmReaped(
          attempt.children[0].command,
          AbortSignal.timeout(4000),
        )
        trace.push(`reaped ${confirmed}`)
        assert.strictEqual(confirmed, true, 'a removed run is confirmed by its record')
      }
    }
    world.bridge.close()
    await Promise.all(guests)

    function runOfChild(context: { children: unknown[] }) {
      const child = context.children[0] as { command: string } | undefined
      return child ? JSON.parse(child.command).credential.run_id : undefined
    }

    function runOf(attempt: Attempt): string | undefined {
      return runOfChild(attempt)
    }

    async function checkAttempt(attempt: Attempt) {
      const command = attempt.children[0] ? JSON.parse(attempt.children[0].command) : undefined
      const run = command ? world.keeper.runs.get(command.credential.run_id) : undefined
      const turns = ran.filter((entry) => entry.attempt === attempt.id)
      if (command) {
        // The recorded command names exactly what the keeper mounted for the lane it was sent on.
        assert.ok(run, 'the command names a run the keeper journaled')
        if (!run) {
          return
        }
        assert.deepEqual(command.credential, {
          route: 'claude',
          version_id: run.version_id,
          run_id: run.run_id,
        })
        assert.strictEqual(
          run.credential_missing,
          false,
          'no command goes to a guest missing its credential',
        )
        assert.strictEqual(
          run.selector,
          attempt.selector,
          'the lane was started with the turn’s selector',
        )
        // Only that one lane ever ran the attempt's turn, and it was the lane named.
        for (const turn of turns) {
          assert.deepEqual(turn.lane, run, 'a guest ran only a command naming its own mount')
        }
      }
      assert.ok(turns.length <= 1, 'the turn ran at most once')
      if (attempt.plan === 'drop_at_record') {
        assert.strictEqual(
          turns.length,
          0,
          'a guest whose connection went before the send ran nothing',
        )
      }
      for (const turn of ran) {
        assert.notStrictEqual(turn.lane.selector, 'probe', 'a probe lane never runs a turn')
      }
      const settled = attempt.settled
      if (settled === 'done') {
        assert.strictEqual(attempt.plan, 'done', 'only a turn that finished settles done')
        assert.strictEqual(turns.length, 1)
        return
      }
      // A connection lost once the command may have gone: nothing ran, or the turn was cut off.
      const lost = attempt.plan === 'drop_in_turn' || attempt.plan === 'drop_at_record'
      if (settled instanceof ResearchReapPendingError) {
        // The probe found neither a terminal journal nor, yet, the run's removal record.
        assert.ok(lost, 'only a lost connection leaves a reap pending')
        return
      }
      assert.ok(settled instanceof NativeSessionError, settlementLabel(settled))
      if (settled.code === 'agent_login_required') {
        assert.strictEqual(attempt.children.length, 0, 'a missing credential sends nothing')
        assert.strictEqual(turns.length, 0)
        return
      }
      if (settled.code === 'agent_process_failed') {
        assert.ok(lost, 'only a lost connection settles interrupted')
        assert.ok(
          existsSync(join(world.recordsDir, run!.run_id + '.removed')),
          'settled interrupted only from a removal record',
        )
        return
      }
      if (settled.code === 'agent_vm_unavailable') {
        assert.strictEqual(attempt.plan, 'drop_at_record')
        return
      }
      assert.strictEqual(attempt.plan, 'fail', settlementLabel(settled))
    }

    return
  }

  function settlementLabel(value: unknown) {
    if (value instanceof NativeSessionError) {
      return value.code
    }
    if (value instanceof Error) {
      return value.constructor.name + ':' + value.message
    }
    return String(value)
  }

  test('lanes started for one credential version keep their invariants under injected saves, sign-outs, drops and held removals', async (t) => {
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
      const trace: string[] = []
      try {
        await runSeed(t, seed, trace)
        if (process.env.LANE_SEQUENCE_TRACE === '1') {
          process.stderr.write(`seed ${seed}\n${trace.join('\n')}\n`)
        }
      } catch (error) {
        assert.fail(
          `seed ${seed}: ${settlementLabel(error)}\n${(error as Error).stack}\n${trace.join('\n')}`,
        )
      }
    }
  })
})
