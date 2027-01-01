import { useSystemClock } from '#test/support/clocks.ts'
// A VM turn cut short between any two of its calls, with a guest of this build and one from before
// refusals and failed inbox reads had frames. A better-named cause must never settle a turn: each
// settled attempt has the turn's journal or the keeper's removal record behind it, and one with
// neither keeps its slot until the record lands. The coordinator, the guest's turn handler and its
// journal are the real ones; the provider is scripted, and `vm-lanes.ts` cites the keeper.
// `FAULT_SEQUENCE_SEEDS` widens the search, `FAULT_SEQUENCE_FIRST_SEED` starts it later and
// `FAULT_SEQUENCE_TRACE=1` prints each passing seed's events.
import { assert, describe, test } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { NativeSessionError, VmWorkerLost } from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  laneContext,
  laneManifest,
  laneTurn,
  laneWorld,
  realGuest,
  type StartedLane,
} from '#test/support/vm-lanes.ts'
import { RunnerFrameError } from './frames.ts'
import { recordedOutcome } from './journal.ts'
import type { nativeTurn } from './turns/native-turn.ts'
import { readInboxReply, TURN_FAULTS_FIELD } from './turns/turn-faults.ts'

useSystemClock()

describe('shared-vm-fault-sequence', () => {
  const VERSION = 'a'.repeat(32)
  /** Any body this long is over the 4 MiB an ordinary frame may hold (`frames.ts`, `limit`). */
  const OVER_FRAME_LIMIT = 4 * 1024 * 1024
  /** The inbox polls a turn makes after reporting its provider. */
  const POLLS = 3

  const FAULTS = [
    'none',
    // Cancelled as its command goes out, before its guest can have acted on it.
    'cancel_at_start',
    'cancel',
    'disconnect',
    // The guest sends bytes that aren't a frame, or a frame no turn takes.
    'malformed_frame',
    'unknown_frame',
    // The coordinator's own reply is over the frame limit.
    'oversized_reply',
    'inbox_failure',
    // The guest gives the turn up with its connection open, over a frame its worker sent.
    'refused_turn',
    // The guest's tool worker goes away without a result, with the guest's connection open.
    'lost_tool_worker',
  ] as const
  type Fault = (typeof FAULTS)[number]

  interface Plan {
    fault: Fault
    /** The poll the fault lands before, or in for the coordinator's own faults. */
    at: number
    /** What follows a failed inbox read before the guest can report it. */
    then: 'none' | 'disconnect' | 'cancel'
    /** Whether the provider's turn succeeds when nothing cuts it short. */
    succeeds: boolean
    /** The run's removal record is held back when its connection ends. */
    hold: boolean
    /** A guest from before these frames: it offers none. */
    older: boolean
  }

  const PLAN: Plan = {
    fault: 'none',
    at: 1,
    then: 'none',
    succeeds: true,
    hold: false,
    older: false,
  }

  /**
   * An older guest's greeting on this build's guest. Its coordinator then asks for nothing, so
   * the guest sends no refusal and the coordinator's failed inbox read closes the connection.
   */
  function asOlderGuest(socket: TLSSocket) {
    const write = socket.write.bind(socket)
    socket.write = ((packet: Buffer, done: () => void) => {
      socket.write = write
      const greeting = JSON.parse(packet.subarray(4).toString('utf8'))
      assert.strictEqual(greeting[TURN_FAULTS_FIELD], 1, 'this build offers the frames')
      delete greeting[TURN_FAULTS_FIELD]
      const data = Buffer.from(JSON.stringify(greeting))
      const header = Buffer.alloc(4)
      header.writeUInt32BE(data.length)
      return write(Buffer.concat([header, data]), done)
    }) as typeof socket.write
  }

  /** A bridge and its lanes, running one planned attempt at a time. */
  async function faultWorld(t: TestHooks) {
    let plan = PLAN
    let cancel = () => {}
    const runs = new Map<string, number>()
    const guests: Promise<unknown>[] = []

    const runNative =
      (lane: StartedLane): typeof nativeTurn =>
      async ({ identity }, _opening, request) => {
        runs.set(identity.attemptId, (runs.get(identity.attemptId) ?? 0) + 1)
        await request({ provider: { providerSessionId: 'p', actualModel: 'm' } })
        for (let poll = 0; poll < POLLS; poll++) {
          if (poll === plan.at) {
            await guestFault(lane, plan.fault)
          }
          const reply = await request({ nextDelivery: true })
          try {
            readInboxReply(reply)
          } catch (error) {
            await guestFault(lane, plan.then)
            throw error
          }
        }
        if (!plan.succeeds) {
          throw new Error('provider_failed')
        }
      }

    const guestFault = async (lane: StartedLane, fault: Fault) => {
      if (fault === 'cancel') {
        cancel()
        await delay(20)
      } else if (fault === 'disconnect') {
        // The turn aborts on the close, so nothing after it can be journaled.
        const closed = once(lane.socket, 'close')
        lane.socket.destroy()
        await closed
      } else if (fault === 'malformed_frame') {
        lane.socket.write(Buffer.alloc(4))
      } else if (fault === 'unknown_frame') {
        const data = Buffer.from('{"unknown":true}')
        const header = Buffer.alloc(4)
        header.writeUInt32BE(data.length)
        lane.socket.write(Buffer.concat([header, data]))
      } else if (fault === 'refused_turn') {
        // As `tool-client.ts` rejects when it can't take its worker's frame.
        throw new ResearchReapPendingError({ cause: new RunnerFrameError('runner_frame_limit') })
      } else if (fault === 'lost_tool_worker') {
        throw new ResearchReapPendingError({ cause: new RunnerFrameError('runner_disconnected') })
      }
    }

    const world = await laneWorld(
      t,
      {
        serve: (lane) => {
          if (plan.older) {
            asOlderGuest(lane.socket)
          }
          guests.push(
            // guest-main.ts closes the connection of a guest whose turn rejects.
            realGuest(world, lane, runNative(lane)).catch(() => {
              lane.socket.destroy()
            }),
          )
        },
      },
      { startedTeardownMs: 200, journalProbeMs: 4_000 },
    )
    world.keeper.versions.add(VERSION)
    world.keeper.defaults.claude = VERSION
    await world.offer('claude')

    /**
     * Runs one attempt to its end and checks what every attempt must keep. `meanwhile` runs beside
     * it, and is given what removes the attempt's run.
     */
    const attempt = async (
      next: Plan,
      meanwhile?: (removeRun: () => Promise<void>) => Promise<void>,
    ) => {
      plan = next
      const stop = new AbortController()

      cancel = () => stop.abort()

      world.keeper.holdRemovals = plan.hold
      const context = laneContext(laneManifest('claude'), { signal: stop.signal })
      let polls = 0
      const turn = {
        ...laneTurn,
        nextDelivery: async () => {
          const poll = polls
          polls += 1
          if (poll === plan.at && plan.fault === 'inbox_failure') {
            throw new Error('private database text')
          }
          return poll === plan.at && plan.fault === 'oversized_reply'
            ? { text: 'x'.repeat(OVER_FRAME_LIMIT), seq: 1n }
            : undefined
        },
        onDelivered: () => {},
      } as unknown as SessionTurn
      context.value.sendGate = async (send) => {
        await send()
        if (plan.fault === 'cancel_at_start') {
          stop.abort()
        }
      }

      const command = () => JSON.parse((context.children[0] as { command: string }).command)
      const recorded = () =>
        existsSync(join(world.recordsDir, command().credential.run_id + '.removed'))
      const cancelled = [plan.fault, plan.then].some((fault) => fault.startsWith('cancel'))
      const running = world.bridge.driver(turn, context.value).then(
        () => 'done' as const,
        (error: unknown) => error,
      )
      if (cancelled && plan.hold) {
        while (!stop.signal.aborted) {
          await delay(10)
        }
        // Held for a while only: a cancelled turn waits up to 45 s for its proof.
        const early = await Promise.race([running, delay(700, 'waiting')])
        assert.strictEqual(early, 'waiting', 'a cancelled turn waits for its removal record')
        world.keeper.holdRemovals = false
        await world.keeper.remove(command().credential.run_id)
      }
      await meanwhile?.(async () => {
        world.keeper.holdRemovals = false
        await world.keeper.remove(command().credential.run_id)
      })
      const settled = await running

      assert.strictEqual(context.children.length, 1, 'one command is ever recorded')
      const sent = command()
      assert.ok((runs.get(sent.attemptId) ?? 0) <= 1, 'the provider runs at most once')
      const journal = await recordedOutcome(
        join(world.sessionsRoot, sent.lineage, `${sent.attemptId}-${sent.turn}`),
        sent,
      ).catch(() => undefined)
      if (settled instanceof ResearchReapPendingError) {
        assert.strictEqual(journal, undefined, 'a recorded outcome settles the turn')
        assert.ok(plan.hold, 'only a run not known gone stays unconfirmed')
        assert.strictEqual(recorded(), false)
        // The slot is released later, by the same proof.
        world.keeper.holdRemovals = false
        await world.keeper.remove(sent.credential.run_id)
        assert.strictEqual(
          await world.bridge.confirmReaped(JSON.stringify(sent), AbortSignal.timeout(5000)),
          true,
        )
      } else if (settled instanceof NativeSessionError && settled.code === 'agent_process_failed') {
        assert.strictEqual(recorded(), true, 'an interruption settles from a removal record')
      } else {
        assert.ok(journal, 'any other end settles from the journal')
        assert.strictEqual(settled === 'done', journal === 'done')
      }
      return { settled, attemptId: sent.attemptId as string }
    }

    const close = async () => {
      world.bridge.close()
      await Promise.all(guests)
    }

    return { attempt, close }
  }

  /** The cause an unconfirmed turn stores, by the fault that cut it short. */
  const PENDING_CAUSE: Partial<Record<Fault, string>> = {
    disconnect: 'agent_vm_unavailable',
    malformed_frame: 'agent_protocol_invalid',
    unknown_frame: 'agent_protocol_invalid',
    oversized_reply: 'agent_frame_capacity',
    refused_turn: 'agent_frame_capacity',
  }

  /** The end each plan must reach, as its code and the stored code of its cause. */
  function expected(plan: Plan) {
    if (plan.fault === 'none') {
      return plan.succeeds ? ['done'] : ['agent_turn_failed', undefined]
    }
    let cut: Fault = plan.fault
    if ((cut === 'refused_turn' || cut === 'lost_tool_worker') && plan.older) {
      // It only closes the connection.
      cut = 'disconnect'
    }
    if (cut === 'inbox_failure' && !plan.older) {
      if (plan.then === 'none') {
        return ['agent_delivery_failed', undefined]
      }
      cut = plan.then
    }
    if (cut.startsWith('cancel')) {
      return ['agent_process_failed', undefined]
    }
    const cause = PENDING_CAUSE[cut]
    if (plan.hold) {
      return ['research_reap_unconfirmed', cause]
    }
    // The guest is gone, which is why its connection was lost.
    return ['agent_process_failed', cut === 'disconnect' ? undefined : cause]
  }

  function label(settled: unknown) {
    if (settled instanceof ResearchReapPendingError) {
      return [settled.code, settled.interruption?.code]
    }
    if (settled instanceof NativeSessionError) {
      const { cause } = settled
      // An untyped provider error reaches the coordinator as `agent_unknown`.
      const code = cause instanceof NativeSessionError ? cause.code : undefined
      return [settled.code, code === 'agent_unknown' ? undefined : code]
    }
    return [settled === 'done' ? 'done' : String(settled)]
  }

  test('each fault settles by its proof, names its cause and is logged once', async (t) => {
    const logs = captureLogs(t, {
      keep: ({ event }) => event === 'vm_turn_interrupted' || event === 'vm_inbox_read_failed',
    })
    const world = await faultWorld(t)
    const plans: Plan[] = [
      ...FAULTS.map((fault) => ({ ...PLAN, fault })),
      { ...PLAN, fault: 'disconnect', hold: true },
      { ...PLAN, fault: 'oversized_reply', hold: true },
      { ...PLAN, fault: 'cancel_at_start', hold: true },
      { ...PLAN, fault: 'inbox_failure', older: true },
      { ...PLAN, fault: 'refused_turn', hold: true },
      { ...PLAN, fault: 'refused_turn', older: true },
      { ...PLAN, fault: 'inbox_failure', then: 'disconnect' },
    ]
    for (const plan of plans) {
      const before = logs.records.length
      const { settled, attemptId } = await world.attempt(plan)
      const name = JSON.stringify(plan)
      assert.deepEqual(label(settled), expected(plan), name)
      const written = logs.records.slice(before)
      const cancelled = plan.fault.startsWith('cancel')
      const settledByProbe = label(settled)[0] === 'agent_process_failed' && !cancelled
      if (settledByProbe) {
        // Only a fault with a named cause may count towards the session's crash limit.
        const [, cause] = expected(plan)
        const lost = cause === undefined || cause === 'agent_vm_unavailable'
        assert.strictEqual(settled instanceof VmWorkerLost, lost, name)
      }
      const tellsGuest = plan.fault === 'inbox_failure' && !plan.older
      assert.deepEqual(
        written.map((record) => [record.event, record.attempt_id]),
        [
          ...(tellsGuest ? [['vm_inbox_read_failed', attemptId]] : []),
          ...(settledByProbe ? [['vm_turn_interrupted', attemptId]] : []),
        ],
        name,
      )
    }
    await world.close()
  })

  test('a refused probe is no answer: the next guest is asked, and its proof settles the turn', async (t) => {
    const logs = captureLogs(t, { keep: ({ event }) => event === 'vm_probe_refused' })
    const world = await faultWorld(t)
    const { settled, attemptId } = await world.attempt(
      { ...PLAN, fault: 'disconnect', hold: true },
      async (removeRun) => {
        const giveUp = AbortSignal.timeout(3_000)
        while (logs.records.length === 0 && !giveUp.aborted) {
          await delay(10)
        }
        // The first guest found neither a journal nor a record; the run is removed only now.
        await removeRun()
      },
    )
    assert.deepEqual(label(settled), ['agent_process_failed', undefined])
    assert.deepEqual(
      logs.records.map((record) => [record.attempt_id, record.refusal]),
      [[attemptId, 'turn_outcome_missing']],
    )
    await world.close()
  })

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

  const SEEDS = Number(process.env.FAULT_SEQUENCE_SEEDS ?? '4')
  const FIRST_SEED = Number(process.env.FAULT_SEQUENCE_FIRST_SEED ?? '1')
  const ATTEMPTS_PER_SEED = 6

  test('attempts cut short at any call settle only with proof, across guest versions', async (t) => {
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
      const random = generator(seed)
      const trace: string[] = []
      try {
        const world = await faultWorld(t)
        for (let index = 0; index < ATTEMPTS_PER_SEED; index++) {
          const plan: Plan = {
            fault: random.pick(FAULTS),
            at: random.pick([0, 1, 2]),
            then: random.pick(['none', 'none', 'disconnect', 'cancel'] as const),
            succeeds: random.chance(0.6),
            hold: random.chance(0.3),
            older: random.chance(0.3),
          }
          if (plan.fault !== 'inbox_failure' || plan.older) {
            plan.then = 'none'
          }
          trace.push(JSON.stringify(plan))
          const { settled } = await world.attempt(plan)
          trace.push('settled ' + label(settled).join(' '))
          assert.deepEqual(label(settled), expected(plan))
        }
        await world.close()
        if (process.env.FAULT_SEQUENCE_TRACE === '1') {
          process.stderr.write(`seed ${seed}\n${trace.join('\n')}\n`)
        }
      } catch (error) {
        assert.fail(`seed ${seed}: ${(error as Error).stack}\n${trace.join('\n')}`)
      }
    }
  })
})
