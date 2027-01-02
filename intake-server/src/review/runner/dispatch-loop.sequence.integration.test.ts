import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import { assert, chai, describe, test } from 'vitest'
import { database } from '#/db/database.ts'
import { snapshot } from '#/execution/authority.service.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { lockExclusiveProcess, type ProcessLock } from '#/workers/process-lock.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import {
  chooseEffect,
  dispatchRows,
  guardHolder,
  hostClaimed,
  readRun,
  requestCancel,
  startedDispatch,
} from '#test/support/manual-dispatch.ts'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import { dispatchLoop } from './dispatch-loop.ts'
import { applyRunner, RunnerLockLostError } from './runner-lock.ts'
import { runnerSteps } from './runner-steps.service.ts'
import { settleRevokedDispatches, WriterBusyError, type DispatchWork } from './runner.service.ts'
import { writerTurns } from './writer-turns.ts'

useSystemClock()

const SEEDS = Number(process.env.DISPATCH_LOOP_SEEDS ?? 12)
const FIRST_SEED = Number(process.env.DISPATCH_LOOP_FIRST_SEED ?? 1)
/** Events one sequence sees before everything is put right and the loop must settle it all. */
const EVENTS = 12
/** The most pauses a loop may take to settle everything once nothing is wrong. */
const PAUSES_TO_SETTLE = 12

/**
 * What can land between any two calls the runner or its child makes:
 * - `kill`: the runner and its child die, and the host claim the child had is left behind;
 * - `take_over`: the runner's lock connection ends without it noticing, and another runner starts;
 * - `cancel`, `choose` and `start`: the operator's buttons;
 * - `pass`: the pass over cancelled runs, which runs beside the loop;
 * - `writer_away` and `writer_back`: the writer check starts or stops failing;
 * - `refuse`: the next claim fails for good;
 * - `clear_claim`: the operator clears a host claim left behind.
 */
const KINDS = [
  'kill',
  'take_over',
  'cancel',
  'cancel',
  'choose',
  'choose',
  'start',
  'pass',
  'writer_away',
  'writer_back',
  'refuse',
  'clear_claim',
] as const
type Kind = (typeof KINDS)[number]

class Killed extends Error {}

/** One runner process: its lock, and whether it has been killed. */
interface Runner {
  db: ReturnType<typeof database>
  lock: ProcessLock
  dead: boolean
  pauses: number
}

class World {
  readonly log: string[] = []
  readonly runs: string[] = []
  readonly launched = new Map<string, number>()
  private readonly random
  /** Each runner's database, by its lock's connection; those still holding one end last. */
  private readonly held = new Map<PoolClient, Runner['db']>()
  private readonly applying = new Set<string>()
  private events = 0
  private healed = false
  private busy = false
  private writerAway = false
  private refusing = false
  private current!: Runner

  constructor(
    private readonly fixture: ManualFixture,
    seed: number,
    private readonly reached: Set<string>,
  ) {
    this.random = generator(seed)
  }

  async run() {
    await this.start()
    this.current = await this.newRunner()
    for (let runners = 0; ; runners += 1) {
      assert.ok(runners <= EVENTS + 1, 'each runner that ended was killed or replaced')
      const runner = this.current
      const ended = await this.loop(runner)
      this.log.push(`runner ended: ${ended}`)
      if (ended === 'stopped' && this.current === runner) {
        break
      }
      // A process that ended has no connections, which count towards its role's limit.
      await this.end(runner.lock.owner)
      if (this.current === runner) {
        this.current = await this.newRunner()
      }
    }
    await this.settled()
  }

  async close() {
    for (const owner of [...this.held.keys()]) {
      await this.end(owner)
    }
  }

  /** Ends a runner's connections, its lock's first. */
  private async end(owner: PoolClient) {
    const db = this.held.get(owner)
    this.held.delete(owner)
    if (db) {
      owner.release(true)
      await db.close()
    }
  }

  /** Runs one runner's loop until it is killed, replaced or stopped. */
  private async loop(runner: Runner) {
    const lifecycle = {
      stopping: () => this.healed && runner.pauses > PAUSES_TO_SETTLE,
      halt: new AbortController().signal,
      pause: () => this.pause(runner),
    }
    const steps = runnerSteps({
      pool: this.pool(runner),
      config: this.fixture.runnerConfig,
      fence: runner.lock.fence,
      turns: writerTurns(),
      lifecycle,
      checkWriter: async () => this.checkWriter(),
      work: this.work(runner),
    })
    try {
      await dispatchLoop(steps, lifecycle, () => undefined)
      return 'stopped'
    } catch (error) {
      if (error instanceof Killed) {
        return 'killed'
      }
      if (error instanceof RunnerLockLostError) {
        assert.notStrictEqual(this.current, runner, 'only a replaced runner loses its lock')
        return 'replaced'
      }
      throw error
    }
  }

  private async pause(runner: Runner) {
    this.requireAlive(runner)
    await this.between(runner, 'pause', 0.9)
    this.requireAlive(runner)
    if (this.events < EVENTS) {
      return
    }
    if (!this.healed) {
      this.healed = true
      this.writerAway = false
      this.refusing = false
      await this.clearClaim()
      await this.pass()
    }
    runner.pauses += 1
  }

  /** A connection for the runner; a dead one gets none, and anything may happen before it. */
  private pool(runner: Runner): Pool {
    const { pool } = runner.db
    const ready = async () => {
      this.requireAlive(runner)
      await this.between(runner, 'connect', 0.12)
      this.requireAlive(runner)
    }
    const connect = () => ready().then(() => pool.connect())
    const query = (...given: Parameters<Pool['query']>) => ready().then(() => pool.query(...given))
    return new Proxy(pool, {
      get: (target, name) =>
        name === 'connect' ? connect : name === 'query' ? query : Reflect.get(target, name, target),
    })
  }

  private work(runner: Runner): DispatchWork {
    return {
      apply: async (_config, { runId, dispatchId, recoveryIds }) => {
        this.launched.set(dispatchId, (this.launched.get(dispatchId) ?? 0) + 1)
        // Forked, and not yet holding the writer's lock.
        await this.between(runner, 'forked', 0.2)
        this.requireAlive(runner)
        this.applying.add(runId)
        try {
          return await applyInProcess(this.fixture, runId, {
            recoveryIds,
            dispatchId,
            checkpoint: async (phase, kind) => {
              await this.between(runner, `${phase}/${kind}`, 0.1)
              this.requireAlive(runner)
            },
          })
        } catch (error) {
          if (error instanceof Error && error.message === 'apply_superseded') {
            this.reached.add('superseded')
          }
          throw error
        } finally {
          this.applying.delete(runId)
          if (runner.dead) {
            await new ExternalGate(this.fixture.runnerConfig.gateRoot).claim()
          }
        }
      },
      release: async (_config, authority) => {
        await settleRun(this.fixture.apply.pool, authority)
      },
    }
  }

  private requireAlive(runner: Runner) {
    if (runner.dead) {
      throw new Killed('runner_killed')
    }
  }

  private checkWriter() {
    if (this.refusing) {
      this.refusing = false
      this.reached.add('refused')
      throw new Error('something_permanent')
    }
    if (this.writerAway) {
      throw new Error('writer_identity_unreadable')
    }
  }

  private async newRunner(): Promise<Runner> {
    const { runnerDatabaseUrl, deploymentId } = this.fixture.runnerConfig
    const db = database(runnerDatabaseUrl)
    const runner = { db, lock: await lockExclusiveProcess(db.pool, applyRunner(deploymentId)) }
    this.held.set(runner.lock.owner, db)
    return { ...runner, dead: false, pauses: 0 }
  }

  /** Lets one event land here, sometimes. An event's own calls see no others. */
  private async between(runner: Runner, call: string, probability: number) {
    if (this.busy || this.events >= EVENTS || !this.random.chance(probability)) {
      return
    }
    // While a child runs, mostly what ends or outlives it; a replaced runner isn't replaced again.
    const likely: readonly Kind[] = this.applying.size
      ? ['kill', 'kill', 'take_over', 'take_over', 'cancel', ...KINDS]
      : KINDS
    const kinds = likely.filter((kind) => kind !== 'take_over' || this.current === runner)
    const kind = this.random.pick(kinds)
    this.busy = true
    try {
      const done = await this.happen(kind, runner)
      if (done) {
        this.events += 1
        this.log.push(`  ${call}: ${kind}`)
        this.reached.add(kind)
      }
    } finally {
      this.busy = false
    }
  }

  private async happen(kind: Kind, runner: Runner): Promise<boolean> {
    switch (kind) {
      case 'kill':
        runner.dead = true
        if (this.current === runner) {
          // Its server connection ends with it, which frees the lock at once.
          await this.dropLock(runner)
        }
        return true
      case 'take_over':
        await this.takeOver(runner)
        return true
      case 'start':
        return this.runs.length < 3 && this.start()
      case 'pass':
        await this.pass()
        return true
      case 'writer_away':
      case 'writer_back':
        this.writerAway = kind === 'writer_away'
        return true
      case 'refuse':
        this.refusing = true
        return true
      case 'clear_claim':
        return this.clearClaim()
      default:
        return this.operate(kind)
    }
  }

  /** Ends the lock's connection at the server, and waits until the lock is free. */
  private async dropLock({ lock }: Runner) {
    await this.fixture.db.pool.query('SELECT pg_terminate_backend($1, 5000)', [
      lock.fence.backendPid,
    ])
  }

  /** The new runner looks at once, as its loop does, even while the old one's child still runs. */
  private async takeOver(runner: Runner) {
    const { fixture } = this
    await this.dropLock(runner)
    this.current = await this.newRunner()
    const steps = runnerSteps({
      pool: this.current.db.pool,
      config: fixture.runnerConfig,
      fence: this.current.lock.fence,
      turns: writerTurns(),
      lifecycle: { stopping: () => false, halt: new AbortController().signal },
      checkWriter: async () => undefined,
      work: this.work(this.current),
    })
    await steps.recover().then(
      () => this.reached.add('inspected_at_once'),
      (error: unknown) => {
        if (!(error instanceof WriterBusyError)) {
          throw error
        }
        assert.isNotEmpty([...this.applying], 'only a running child keeps the writer busy')
        this.reached.add('writer_busy')
      },
    )
  }

  private async start() {
    const { runId } = await startedDispatch(this.fixture)
    this.runs.push(runId)
    return true
  }

  private async pass() {
    await settleRevokedDispatches(
      this.fixture.runner.pool,
      this.fixture.runnerConfig,
      undefined,
      this.work(this.current),
    )
  }

  private async clearClaim() {
    if (this.applying.size || !hostClaimed(this.fixture)) {
      return false
    }
    await rm(join(this.fixture.runnerConfig.gateRoot, 'writer'), { recursive: true })
    this.reached.add('clear_claim')
    return true
  }

  private async operate(kind: 'cancel' | 'choose') {
    const runId = this.random.pick(this.runs)
    const run = await readRun(this.fixture, runId)
    if (kind === 'cancel') {
      if (run.state === 'settled_complete') {
        return false
      }
      await requestCancel(this.fixture, runId)
      return true
    }
    const busy = run.dispatch_state === 'queued' || run.dispatch_state === 'running'
    const offers = run.supported_effects!.filter(
      ({ certainty, recovery_action }) => recovery_action && certainty !== 'confirmed',
    )
    if (busy || !offers.length) {
      return false
    }
    await chooseEffect(this.fixture, runId, this.random.pick(offers))
    return true
  }

  /** What holds once nothing more is wrong and the loop has gone round. */
  private async settled() {
    const creates = (await this.fixture.fake.records()).filter(
      (row) => row.method === 'POST' && row.path === '/api/stock/',
    )
    assert.ok(creates.length <= this.runs.length, 'each run creates its stock at most once')
    assert.ok(
      [...this.launched.values()].every((count) => count === 1),
      'no dispatch is launched twice',
    )
    for (const runId of this.runs) {
      const rows = await dispatchRows(this.fixture, runId)
      const states = JSON.stringify(rows)
      assert.ok(
        rows.every(({ state }) => state === 'finished' || state === 'interrupted'),
        `every dispatch is settled: ${states}`,
      )
      for (const { state, safe_code } of rows) {
        this.reached.add(safe_code ?? state)
      }
      const { state } = await snapshot(this.fixture.db.pool, runId)
      const over = state === 'settled_complete' || state === 'settled_incomplete'
      const held = (await guardHolder(this.fixture, runId)) === 1
      assert.strictEqual(held, !over, `a ${state} run’s source: ${states}`)
    }
  }
}

async function sequence(seed: number, reached: Set<string>) {
  const fixture = await manualFixture()
  const world = new World(fixture, seed, reached)
  try {
    await world.run()
    if (process.env.DISPATCH_LOOP_TRACE) {
      console.log(`seed ${seed}:\n${world.log.join('\n')}`)
    }
  } catch (error) {
    const { stack, message } = error as Error
    const shown = error instanceof chai.AssertionError ? message : ''
    assert.fail(`seed ${seed}:\n${world.log.join('\n')}\n${shown}\n${stack}`)
  } finally {
    await world.close()
    await fixture.dispose()
  }
}

describe('dispatch-loop sequence', () => {
  test(
    'seeded kills, takeovers, cancels and refusals launch each dispatch once and settle them all',
    { timeout: 900_000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        await sequence(seed, reached)
      }
      if (FIRST_SEED === 1 && SEEDS >= 12) {
        const wanted = [
          ...new Set<string>(KINDS),
          'refused',
          'finished',
          'dispatch_refused',
          'dispatch_cancelled',
          'original_run_inspection_required',
          'inspected_at_once',
          'writer_busy',
          'superseded',
        ]
        assert.deepEqual(
          wanted.filter((outcome) => !reached.has(outcome)),
          [],
          'the default seeds reach every event and outcome',
        )
      }
    },
  )
})
