import { CI_COUNTS, executedTuples, runs } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { stopFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { attachRecordFiles, stopRecordFiles } from '#/review/record-files.service.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { captureLogs } from '#test/support/logs.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { sendNextRecordFiles, type RecordFilesPass } from './record-files-pass.service.ts'

useSystemClock()

/**
 * One round's files, with what the operator and the runner do landing between passes and at each
 * gap within one: during the writer check, before the child starts and once it has ended.
 */
describe('record-files-pass-sequence', () => {
  const EVENTS = ['cancel', 'stop', 'try_again', 'try_again', 'resume', 'take_turn'] as const
  const WAITS = ['writer_identity_unreadable', 'server_version_unsupported'] as const
  const FAULTS = [...WAITS, 'refused', 'refused', 'refused', 'child_lost', null] as const
  type Wait = (typeof WAITS)[number]
  type Gap = 'between' | 'writer check' | 'start' | 'child ended'
  type Event = (typeof EVENTS)[number] | 'settle_revoked'
  /** Orders that chance seldom reaches, one of which starts each seed; the rest is by chance. */
  const OPENINGS: (readonly [Gap, Event])[][] = [
    [
      ['start', 'take_turn'],
      ['between', 'cancel'],
      ['between', 'try_again'],
    ],
    [
      ['start', 'take_turn'],
      ['start', 'cancel'],
      ['child ended', 'try_again'],
    ],
    [
      ['between', 'cancel'],
      ['between', 'try_again'],
    ],
    [
      ['start', 'take_turn'],
      ['between', 'stop'],
      ['between', 'resume'],
      ['between', 'try_again'],
    ],
    [
      ['between', 'stop'],
      ['between', 'resume'],
    ],
    [
      ['child ended', 'resume'],
      ['child ended', 'cancel'],
      ['child ended', 'settle_revoked'],
      ['child ended', 'try_again'],
    ],
    [
      ['child ended', 'resume'],
      ['child ended', 'stop'],
    ],
    [],
  ]
  const REACHED = [
    'asked after a cancellation',
    'cancelled',
    'done',
    'failed',
    'interrupted',
    'put back',
    'resumed after a stop',
    'said why it waits',
    'stopped',
    'writer waited for',
  ]
  const HARNESS = 'intake/record-files-pass'
  const SEEDS = Number(process.env.FILE_SEQUENCE_SEEDS ?? runs(HARNESS))
  const FIRST_SEED = Number(process.env.FILE_SEQUENCE_FIRST_SEED ?? 1)
  /** A pull request runs each opening once, briefly; the seeds only Deep runs go on for longer. */
  const passesOf = (seed: number) => (seed <= CI_COUNTS[HARNESS] ? 3 : 6)

  type Random = ReturnType<typeof generator>

  interface World {
    round: Awaited<ReturnType<typeof recordFilesRound>>
    log: string[]
    /** What is left of the seed's opening. */
    opening: (readonly [Gap, Event])[]
    reached: Set<string>
    /** What the operator last asked of the files, or null when only the runner has. */
    word: 'cancel' | 'stop' | 'ask' | null
    cancelled: boolean
    /** A stop or cancellation nothing has followed that would send files again. */
    held: boolean
    /** Whether a child was started all the same. */
    startedHeld: boolean
    /** The latest dispatch whose files are to be sent and no child has been started for. */
    due: number | null
    /** The latest dispatch a child was started for. */
    started: number
    /** The pass's turn, which a dispatch takes. */
    turn: AbortController
    /** How many ended requests have been checked. */
    checked: number
  }

  const snapshot = ({ round }: World) => manualRunSnapshot(round.client, round.config, RUN.runId)
  const open = ({ round }: World) => round.requests().some((row) => row.state !== 'ended')

  function command(world: World) {
    const revision = String(world.round.tables.manual_run![0]!.revision)
    const key = `key-${world.log.length}`
    return { runId: RUN.runId, key, input: { expected_run_revision: revision } }
  }

  async function ask(world: World) {
    try {
      await attachRecordFiles(world.round.pool, world.round.config, command(world))
    } catch (error) {
      if ((error as { code?: string }).code !== 'record_files_not_offered') {
        throw error
      }
      return
    }
    world.word = 'ask'
    world.held = false
    const latest = world.round.dispatches().length
    world.due = latest > world.started ? latest : world.due
    if (world.cancelled) {
      world.reached.add('asked after a cancellation')
    }
  }

  async function land(world: World, event: Event) {
    const { round } = world
    switch (event) {
      case 'cancel':
        // As the cancel command does for a round that isn't complete.
        await cancelRun(round.client, RUN.runId, RUN.actorId)
        await stopFiles(round.client, RUN.runId, BigInt(round.dispatches().length))
        world.word = 'cancel'
        world.cancelled = true
        world.held = true
        world.due = null
        return
      case 'stop': {
        const events = round.events().length
        await stopRecordFiles(round.pool, round.config, command(world))
        // It says nothing when there was nothing to stop.
        if (round.events().length > events) {
          world.word = 'stop'
          world.held = true
          world.due = null
        }
        return
      }
      case 'try_again':
        return ask(world)
      case 'resume': {
        // The dispatch of a resumed step, whose end makes the files due once more, but for a
        // cancelled round only when the operator has asked since.
        const { sequence } = round.queueNext()
        if (!world.cancelled || world.due !== null) {
          if (world.held) {
            world.reached.add('resumed after a stop')
          }
          world.held = false
          world.due = Number(sequence)
        }
        world.word = open(world) ? world.word : null
        return
      }
      case 'take_turn':
        world.turn.abort()
        return
      case 'settle_revoked':
        // As the runner's loop does for a cancelled dispatch, whatever is being sent.
        runDispatches(world)
    }
  }

  async function perhaps(world: World, random: Random | null, at: Gap, probability = 0.35) {
    if (world.opening.length) {
      while (world.opening[0]?.[0] === at) {
        const [, event] = world.opening.shift()!
        world.log.push(`${at}: ${event} (opening)`)
        await land(world, event)
      }
      return
    }
    if (random?.chance(probability)) {
      const event = random.pick(EVENTS)!
      world.log.push(`${at}: ${event}`)
      await land(world, event)
    }
  }

  /** One pass, whose gaps take events; `random` is null once they stop. */
  async function pass(world: World, random: Random | null) {
    const { round } = world
    // Files are left for what follows a child's end only if this one's are refused.
    const opening = world.opening[0]?.[0] === 'child ended' ? 'refused' : null
    const fault = world.opening.length ? opening : (random?.pick(FAULTS) ?? null)
    world.log.push(`pass: ${fault ?? 'no fault'}`)
    round.faults.instead = ([method]) =>
      fault === 'refused' && method === 'sendRecordFile' ? { status: 400, body: {} } : undefined
    world.turn = new AbortController()
    const wait = WAITS.find((reason) => reason === fault)

    const changes: Partial<RecordFilesPass> = {
      checkWriter: async () => {
        await perhaps(world, random, 'writer check')
        if (wait) {
          world.reached.add('writer waited for')
          throw new Error(wait)
        }
      },
      start: async (input) => {
        world.startedHeld ||= world.held
        world.started = round.dispatches().length
        world.due = null
        await perhaps(world, random, 'start')
        if (fault === 'child_lost') {
          return { completed: Promise.reject(new Error('lost')), stop: async () => undefined }
        }
        const child = await round.pass.start!(input)
        const completed = child.completed.then(async (result) => {
          await perhaps(world, random, 'child ended')
          return result
        })
        return { ...child, completed }
      },
    }
    const due = await sendNextRecordFiles({ ...round.pass, ...changes }, world.turn.signal).catch(
      async (error: Error) => {
        assert.strictEqual(error.message, wait)
        await checkWait(world, wait!)
        return true
      },
    )
    await checkEnds(world)
    return due
  }

  /** Files still queued after a failed writer check say which check, whatever landed during it. */
  async function checkWait(world: World, wait: Wait) {
    const { record_files: files } = await snapshot(world)
    if (files!.state === 'queued') {
      assert.strictEqual(files!.waiting_on, wait)
      world.reached.add('said why it waits')
    } else {
      assert.notProperty(files, 'waiting_on')
    }
  }

  /**
   * A request ends as stopped or cancelled only when that was the operator's last word, and covers
   * no dispatch whose files are still to be sent.
   */
  async function checkEnds(world: World) {
    const requests = world.round.requests()
    assert.isFalse(world.startedHeld, 'nothing is sent after a stop until it is asked for')
    assert.isAtMost(requests.filter((row) => row.state !== 'ended').length, 1)
    assert.isFalse(
      requests.some((row) => row.state === 'sending'),
      'a pass leaves nothing sending',
    )
    const ended = requests.filter((row) => row.state === 'ended')
    assert.isTrue(ended.every((row) => row.wait_code === null))
    for (const { end_code: end, dispatch_sequence: covers } of ended.slice(world.checked)) {
      world.log.push(`  ended ${String(end)}`)
      world.reached.add(String(end))
      if (end === 'stopped' || end === 'cancelled') {
        assert.notStrictEqual(world.word, 'ask', `an accepted Try again ended as ${end}`)
      }
      if (world.due !== null && Number(covers) >= world.due) {
        const { record_files: files } = await snapshot(world)
        assert.strictEqual(files!.attached, files!.total, `${String(end)} covers files never sent`)
      }
      // What was asked has been answered; what follows is the runner's own.
      world.word = null
      world.due = world.cancelled ? null : world.due
    }
    world.checked = ended.length
    if (requests.some((row) => row.state === 'queued' && row.actor_id === null)) {
      world.reached.add('put back')
    }
  }

  /** The runner's dispatches come before its next pass. */
  function runDispatches({ round }: World) {
    for (const dispatch of round.dispatches()) {
      dispatch.state = 'finished'
    }
  }

  async function passesUntilIdle(world: World) {
    runDispatches(world)
    for (let left = 4; await pass(world, null); left -= 1) {
      assert.isAbove(left, 0, 'the passes end')
    }
  }

  async function sequence(seed: number, reached: Set<string>) {
    const random = generator(seed)
    const log: string[] = []
    const world: World = {
      round: await recordFilesRound(),
      log,
      opening: [...OPENINGS[(seed - 1) % OPENINGS.length]!],
      reached,
      word: null,
      cancelled: false,
      held: false,
      startedHeld: false,
      due: null,
      started: 0,
      turn: new AbortController(),
      checked: 0,
    }
    try {
      for (let index = 0; index < passesOf(seed); index += 1) {
        for (let events = 0; events < 3; events += 1) {
          await perhaps(world, random, 'between', 0.5)
        }
        if (random.chance(0.7)) {
          runDispatches(world)
        }
        await pass(world, random)
      }
      log.push('drain')
      await passesUntilIdle(world)
      runDispatches(world)
      const { record_files: files } = await snapshot(world)
      assert.strictEqual(files!.state, 'ended')
      if (files!.attached < files!.total) {
        await ask(world)
        assert.strictEqual(world.word, 'ask', 'files left are offered')
        await passesUntilIdle(world)
      }
      assert.isTrue((await world.round.reasons()).every(([, reason]) => reason === null))
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    }
  }

  test('no accepted Try again is lost, and a stop or cancellation holds until one', async (t) => {
    captureLogs(t)
    const reached = new Set<string>()
    const executed = executedTuples(HARNESS, 'default')
    try {
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        executed.add(seed, passesOf(seed))
        await sequence(seed, reached)
      }
    } finally {
      executed.report()
    }
    if (FIRST_SEED === 1 && SEEDS >= CI_COUNTS[HARNESS]) {
      assert.deepEqual([...reached].sort(), REACHED, 'the seeds of a pull request reach it all')
    }
  })
})
