import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.ts'
import { linkEffectKey } from '#/execution/effects/fourth-effects-scope.ts'
import type { SupportedState } from '#/execution/effects/effects-state.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fourthEffectsFixture, keyHash, type FourthEffects } from '../support/fourth-effects.ts'

/**
 * What can land between any two calls one `/4` attempt makes (before an intent, after it commits,
 * after its send and before its result is retained, after its result commits): a changed fake
 * fault, a lost link committing late, an operator cancel, another label keying the created item,
 * or a crash of the apply child.
 */
const FAULTS = [
  '',
  '',
  'scan_unreadable',
  'link_lost',
  'link_deferred',
  'link_deferred',
  'drop_response',
  'read_unavailable',
  'attachment_drop',
  'key_taken',
]
type Event =
  | { kind: 'fault'; value: string }
  | { kind: 'commit_late_link' }
  | { kind: 'cancel' }
  | { kind: 'foreign_key' }
  | { kind: 'crash' }

const SEEDS = Number(process.env.FOURTH_SEQUENCE_SEEDS ?? 12)
// A wide search runs as several processes, each from its own first seed.
const FIRST_SEED = Number(process.env.FOURTH_SEQUENCE_FIRST_SEED ?? 1)
const ATTEMPTS = 10

/** mulberry32: a fixed seed gives the same sequence on every run. */
function random(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(next: () => number, values: readonly T[]) {
  return values[Math.floor(next() * values.length)]
}

function event(next: () => number): Event | null {
  const roll = next()
  // An attempt passes some 25 checkpoints, so crashes and cancels stay rare enough to get far.
  if (roll < 0.74) {
    return null
  }
  if (roll < 0.9) {
    return { kind: 'fault', value: pick(next, FAULTS) }
  }
  if (roll < 0.93) {
    return { kind: 'commit_late_link' }
  }
  if (roll < 0.94) {
    return { kind: 'cancel' }
  }
  if (roll < 0.985) {
    return { kind: 'foreign_key' }
  }
  return { kind: 'crash' }
}

/**
 * What lands while the run is idle between attempts: mostly a label or a late link, the events
 * a recovery choice was made without seeing.
 */
function idleEvent(next: () => number): Event | null {
  const roll = next()
  if (roll < 0.3) {
    return null
  }
  if (roll < 0.6) {
    return { kind: 'foreign_key' }
  }
  if (roll < 0.7) {
    return { kind: 'commit_late_link' }
  }
  // A link lost before it commits is what offers a resend; it is otherwise rare in a run.
  if (roll < 0.85) {
    return { kind: 'fault', value: 'link_deferred' }
  }
  return { kind: 'fault', value: pick(next, FAULTS) }
}

class Crash extends Error {}

/** Each foreign-keyed item, with how many requests the fake had answered when it was keyed. */
type Foreign = Map<string, number>

async function land(f: FourthEffects, runId: string, step: Event, foreign: Foreign) {
  if (step.kind === 'fault') {
    await f.fixture.fake.fault(step.value)
  } else if (step.kind === 'commit_late_link') {
    await f.fixture.fake.commitDeferredLinks()
  } else if (step.kind === 'cancel') {
    await transaction(f.fixture.db.pool, (client) =>
      cancelRun(client, runId, f.fixture.identity.actor),
    ).catch(() => undefined)
  } else if (step.kind === 'foreign_key') {
    const unkeyed = (await f.fixture.fake.items()).find((item) => item.barcode_hash === '')
    if (unkeyed) {
      await f.fixture.fake.keyItem(unkeyed.pk, `FOREIGN-${unkeyed.pk}`)
      foreign.set(unkeyed.pk, (await f.fixture.fake.records()).length)
    }
  } else {
    throw new Crash('crash')
  }
}

/**
 * The invariants after every step:
 * - the line's stock is created at most once, and its link sent once and resent at most once;
 * - the run's key names at most one item, and a confirmed link names the confirmed item;
 * - no link is sent to an item whose read before it showed another label. InvenTree has no
 *   conditional link, so a label applied between that read and the link is overwritten (a
 *   recorded limit of design D4); the test allows only that window.
 * - while the run's key names the line's item, its link is unknown or confirmed, never `none`;
 * - an unknown create leaves the run requiring recovery.
 */
async function invariants(f: FourthEffects, runId: string, foreign: Foreign) {
  const creates = await f.requests('POST', '/api/stock/')
  assert.ok(creates.length <= 1, 'the line is created at most once')
  const links = await f.requests('POST', '/api/barcode/link/')
  assert.ok(links.length <= 2, 'a link is sent once and resent at most once')
  const key = keyHash(f.stock('a').barcode)
  const items = await f.fixture.fake.items()
  const keyed = items.filter((item) => item.barcode_hash === key)
  assert.ok(keyed.length <= 1, 'one key names at most one item')
  const states = await f.states(runId)
  const stock = states.find((state) => state.operationKey === f.capture.a.id)!
  const link = states.find((state) => state.operationKey === linkEffectKey(f.capture.a.id))!
  const keyedLineItem = keyed.some((item) => stock.remotePks.includes(item.pk))
  if (keyedLineItem) {
    assert.notEqual(link.certainty, 'none', 'a link that keyed the line item is never unwritten')
  }
  if (link.certainty === 'confirmed') {
    assert.equal(stock.certainty, 'confirmed')
    assert.deepEqual(
      keyed.map((item) => item.pk),
      stock.remotePks,
    )
  }
  const records = await f.fixture.fake.records()
  for (const [pk, keyedAt] of foreign) {
    records.forEach((sent, index) => {
      if (
        index < keyedAt ||
        sent.method !== 'POST' ||
        sent.path !== '/api/barcode/link/' ||
        String(JSON.parse(sent.body.toString('utf8')).stockitem) !== pk
      ) {
        return
      }
      const readAfterLabel = records
        .slice(keyedAt, index)
        .some((read) => read.method === 'GET' && read.path === `/api/stock/${pk}/`)
      assert.ok(!readAfterLabel, `no link is sent to item ${pk} after a read showed its label`)
    })
  }
  if (states.some((state) => state.certainty === 'unknown')) {
    assert.equal((await f.snapshot(runId)).state, 'recovery_required')
  }
  return { stock, link }
}

function offered(states: SupportedState[], recoveryRequired: boolean) {
  return states.flatMap((state) => {
    const action = supportedEffectResultState(
      state,
      { inactive: true, recoveryRequired },
      states,
    ).recovery_action
    return action ? [{ key: state.operationKey, action }] : []
  })
}

/**
 * A run needing recovery offers something unless each unknown is one only InvenTree can settle:
 * no attributed record, or several (design D4's lost create and two-row reply).
 */
function onlyManualInspection(states: SupportedState[]) {
  return states
    .filter((state) => state.certainty === 'unknown')
    .every((state) => state.remotePks.length !== 1)
}

/** Each step's state, for a failing seed's log. */
function describe(states: SupportedState[]) {
  return states
    .map((state) => `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}`)
    .join(' ')
}

async function sequence(seed: number) {
  const next = random(seed)
  const log: string[] = []
  const f = await fourthEffectsFixture()
  try {
    const version = await f.seedVersion('image/png', Buffer.from(`sequence photo ${seed}`))
    const { runId } = await f.reserve({
      evidence: [version],
      attachments: [f.attachment('a', version)],
    })
    const foreign: Foreign = new Map()
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      let recoveryIds: string[] = []
      if (attempt > 0) {
        const snapshot = await f.snapshot(runId)
        const states = await f.states(runId)
        const choices = offered(states, snapshot.state === 'recovery_required')
        if (!choices.length) {
          log.push(`attempt ${attempt}: nothing offered (${snapshot.state})`)
          if (snapshot.state === 'recovery_required') {
            assert.ok(onlyManualInspection(states), 'a run needing recovery offers a recovery')
          }
          break
        }
        // Verifying a confirmed step changes little, so unsettled steps are chosen more often.
        const unsettled = choices.filter(
          (choice) =>
            states.find((state) => state.operationKey === choice.key)?.certainty !== 'confirmed',
        )
        const choice = pick(next, unsettled.length && next() < 0.85 ? unsettled : choices)
        log.push(`attempt ${attempt}: select ${choice.action} ${choice.key.slice(0, 8)}`)
        try {
          recoveryIds = [await f.recover(runId, choice.key, choice.action)]
        } catch (error) {
          log.push(`  refused ${(error as Error).message}`)
          continue
        }
      } else {
        log.push('attempt 0: apply')
      }
      const idle = idleEvent(next)
      if (idle) {
        log.push(`  idle: ${idle.kind}${'value' in idle ? `=${idle.value}` : ''}`)
        await land(f, runId, idle, foreign)
      }
      try {
        await f.apply(runId, {
          recoveryIds,
          checkpoint: async (phase, kind) => {
            const step = event(next)
            if (!step) {
              return
            }
            log.push(`  ${phase}/${kind}: ${step.kind}${'value' in step ? `=${step.value}` : ''}`)
            await land(f, runId, step, foreign)
          },
        })
      } catch (error) {
        log.push(`  stopped ${error instanceof Crash ? 'crash' : (error as Error).message}`)
      }
      await f.fixture.fake.fault('')
      await invariants(f, runId, foreign)
      log.push(`  -> ${(await f.snapshot(runId)).state} ${describe(await f.states(runId))}`)
    }
    // Every lost link has landed or been refused by now, whatever the journal concluded.
    log.push(`late links committed: ${await f.fixture.fake.commitDeferredLinks()}`)
    const { stock } = await invariants(f, runId, foreign)
    if (stock.certainty === 'unknown') {
      await assert.rejects(f.reserve({ operations: [f.stock('b')] }), 'a later round is refused')
      log.push('later round refused')
    }
  } catch (error) {
    assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
  } finally {
    await f.dispose()
  }
}

test(
  'seeded /4 attribution sequences keep one create, one key on one item, and block on unknowns',
  { timeout: 900000 },
  async () => {
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
      await sequence(seed)
    }
  },
)
