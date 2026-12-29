import type { Pool } from 'pg'
import { assert, chai, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun, snapshot } from '#/execution/authority.service.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import {
  attemptDispatch,
  chooseEffect,
  dispatchRows,
  guardHolder,
  listedPass,
  readRun,
  selectedRecoveries,
  startedDispatch,
  writer,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import type { DispatchWork } from './runner.service.ts'

useSystemClock()

/**
 * What can land between any two calls one attempt makes: a cancel, the supervisor stopping apply,
 * the apply child killed, or every connection to the intake database refused until it returns.
 */
const EVENTS = ['cancel', 'stop', 'crash', 'database_lost'] as const
type Event = (typeof EVENTS)[number]

/** `drop_response` loses a stock create's PK; `malformed` keeps it unconfirmed; the rest are links'. */
const FAULTS = ['', '', 'drop_response', 'malformed', 'link_lost', 'link_deferred'] as const

const SEEDS = Number(process.env.INTERRUPTED_DISPATCH_SEEDS ?? 10)
const FIRST_SEED = Number(process.env.INTERRUPTED_DISPATCH_FIRST_SEED ?? 1)
const DISPATCHES = 6
/** The most attempts one dispatch can need: it is lost at the claim, at its settle, then decided. */
const ATTEMPTS = 4

interface World {
  databaseLost: boolean
  stopping: boolean
  /** Whether anything but a cancel has cut this dispatch's apply short. */
  cutShort: boolean
  launched: Map<string, number>
  /** Outcomes the seeds must reach between them. */
  reached: Set<string>
}

class Killed extends Error {}

/** A pool of the intake database, refusing connections while it is lost. */
function reachable(pool: Pool, world: World): Pool {
  const connect = async () => {
    refuseLost(world)
    return pool.connect()
  }
  const query = async (...given: Parameters<Pool['query']>) => {
    refuseLost(world)
    return pool.query(...given)
  }
  return new Proxy(pool, {
    get: (target, name) =>
      name === 'connect' ? connect : name === 'query' ? query : Reflect.get(target, name, target),
  })
}

function refuseLost(world: World) {
  if (world.databaseLost) {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  }
}

/** The runner's work, with apply in this process and events landing between its calls. */
function work(
  fixture: ManualFixture,
  dispatch: StartedDispatch,
  world: World,
  between: (call: string, events?: readonly Event[]) => Event | null,
  finishPass: () => Promise<number>,
): DispatchWork {
  const pool = reachable(fixture.apply.pool, world)
  return {
    apply: async () => {
      world.launched.set(dispatch.workflowId, (world.launched.get(dispatch.workflowId) ?? 0) + 1)
      world.stopping = false
      assert.strictEqual(await finishPass(), 0, 'the loop settles no claimed dispatch')
      assert.strictEqual(
        await guardHolder(fixture, dispatch.runId),
        1,
        'apply starts with its source',
      )
      const checkpoint = async (phase: string, kind: string) => {
        const event = between(`${phase}/${kind}`)
        if (event === 'cancel') {
          await transaction(fixture.db.pool, (client) =>
            cancelRun(client, dispatch.runId, fixture.identity.actor),
          )
        } else if (event === 'crash') {
          throw new Killed('apply_child_killed')
        } else if (event === 'stop') {
          world.stopping = true
        } else if (event === 'database_lost') {
          world.databaseLost = true
        }
      }
      const result = await applyInProcess(
        { ...fixture, apply: { ...fixture.apply, pool } },
        dispatch.runId,
        {
          recoveryIds: selectedRecoveries(dispatch),
          stopped: () => world.stopping,
          checkpoint,
        },
      )
      // Apply has released its source by now; only the runner's own settlement is left to lose.
      world.databaseLost ||= between('applied', ['database_lost']) !== null
      return result
    },
    release: async (_config, authority) => {
      await settleRun(pool, authority)
    },
  }
}

/** Requests that write to InvenTree, by path; a key scan posts but stores nothing. */
async function writes(fixture: ManualFixture) {
  const records = await fixture.fake.records()
  const count = (path: string) =>
    records.filter((row) => row.method === 'POST' && row.path === path).length
  return { stock: count('/api/stock/'), link: count('/api/barcode/link/') }
}

/** What the operator can choose for an effect that isn't confirmed yet. */
async function offers(fixture: ManualFixture, runId: string) {
  const run = await readRun(fixture, runId)
  return run.supported_effects!.filter(
    ({ certainty, recovery_action }) => recovery_action && certainty !== 'confirmed',
  )
}

/**
 * The invariants once a dispatch is decided:
 * - it was launched at most once and isn't left claimed;
 * - the stock create reached InvenTree at most once, and the link once more for each resend chosen;
 * - the source is held only while a write is unknown or nothing was asked yet, never by a journal
 *   that is settled;
 * - a held source has a way forward, unless its unknown create named no record to check.
 */
async function invariants(fixture: ManualFixture, runId: string, world: World, resends: number) {
  const rows = await dispatchRows(fixture, runId)
  assert.ok(
    rows.every(({ state }) => state === 'finished' || state === 'interrupted'),
    `every dispatch is settled: ${JSON.stringify(rows)}`,
  )
  assert.ok(
    [...world.launched.values()].every((count) => count === 1),
    'none launches twice',
  )

  const sent = await writes(fixture)
  assert.ok(sent.stock <= 1, 'the stock create is sent once')
  assert.ok(sent.link <= 1 + resends, 'the link is sent again only when chosen')

  const { state } = await snapshot(fixture.db.pool, runId)
  const held = (await guardHolder(fixture, runId)) === 1
  const settled = state === 'settled_complete' || state === 'settled_incomplete'
  assert.strictEqual(held, !settled, `a ${state} run ${settled ? 'frees' : 'keeps'} its source`)
  world.reached.add(state)
  if (held) {
    const unknown = (await readRun(fixture, runId)).supported_effects!.filter(
      ({ certainty }) => certainty === 'unknown',
    )
    const lostCreate = unknown.some((effect) => !effect.remote_pks.length)
    assert.ok(
      lostCreate || (await offers(fixture, runId)).length,
      'a held source has a way forward',
    )
  }
}

async function sequence(seed: number, reached: Set<string>) {
  const random = generator(seed)
  const log: string[] = []
  const fixture = await manualFixture({ media: true, fourth: true })
  const world: World = {
    databaseLost: false,
    stopping: false,
    cutShort: false,
    launched: new Map(),
    reached,
  }
  try {
    let dispatch = await startedDispatch(fixture)
    const { runId } = dispatch
    let resends = 0
    for (let round = 0; round < DISPATCHES; round += 1) {
      const fault = random.pick(FAULTS)
      await fixture.fake.fault(fault)
      log.push(`dispatch ${round}: fault=${fault}`)
      world.cutShort = false
      const runnerPool = reachable(fixture.runner.pool, world)
      const between = (call: string, events: readonly Event[] = EVENTS) => {
        // A dispatch passes some 20 checkpoints, so most of them see nothing happen.
        const event = !world.databaseLost && random.chance(0.08) ? random.pick(events) : null
        if (event) {
          log.push(`  ${call}: ${event}`)
          reached.add(event)
          world.cutShort ||= event !== 'cancel'
        }
        return event
      }
      // The runner's loop lists the dispatch before its claim and decides it after.
      const pass = await listedPass(fixture)
      const tooMany = `decided within ${ATTEMPTS} attempts`
      for (let attempt = 0; ; attempt += 1) {
        assert.ok(attempt < ATTEMPTS, tooMany)
        // The runner's workflow ends when an attempt decides or throws, and retries a wait.
        const ended = await attemptDispatch(
          fixture,
          dispatch,
          writer('ok'),
          runnerPool,
          () => false,
          work(fixture, dispatch, world, between, pass.finish),
        ).then(
          ({ kind }) => kind,
          (error: Error) => {
            for (const thrown of [error, error.cause]) {
              if (thrown instanceof chai.AssertionError) {
                throw thrown
              }
            }
            assert.strictEqual(error.message, 'apply_interrupted_inspect_original_run')
            assert.ok(world.cutShort, 'a cancel ends a dispatch normally')
            return 'threw'
          },
        )
        log.push(`  attempt ${attempt}: ${ended}`)
        world.databaseLost = false
        if (ended !== 'waiting') {
          break
        }
        reached.add('settle_retried')
      }
      await pass.finish()
      await fixture.fake.fault('')
      await invariants(fixture, runId, world, resends)
      const choices = await offers(fixture, runId)
      if (!choices.length) {
        break
      }
      const choice = random.pick(choices)
      log.push(`chosen: ${choice.recovery_action} ${choice.kind}`)
      reached.add(choice.recovery_action!)
      resends += choice.recovery_action === 'resend_link' ? 1 : 0
      dispatch = await chooseEffect(fixture, runId, choice)
    }
    if (process.env.INTERRUPTED_DISPATCH_TRACE) {
      console.log(`seed ${seed}:\n${log.join('\n')}`)
    }
  } catch (error) {
    assert.fail(`seed ${seed}:\n${log.join('\n')}\n${(error as Error).stack}`)
  } finally {
    await fixture.dispose()
  }
}

describe('interrupted-dispatch-sequence', () => {
  test(
    'seeded interruptions send each write once, settle every dispatch and never strand its source',
    { timeout: 900000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        await sequence(seed, reached)
      }
      if (FIRST_SEED === 1 && SEEDS >= 10) {
        const wanted = [
          ...EVENTS,
          'settle_retried',
          'settled_complete',
          'settled_incomplete',
          'recovery_required',
        ]
        assert.deepEqual(
          wanted.filter((outcome) => reached.has(outcome)),
          wanted,
          'the default seeds reach every event and outcome',
        )
      }
    },
  )
})
