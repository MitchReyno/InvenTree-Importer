import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, expect, test, describe } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import { linkEffectKey } from '#/execution/effects/fourth-effects-scope.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fourthEffectsFixture, keyHash, type FourthEffects } from '#test/support/fourth-effects.ts'

useSystemClock()

describe('fourth-effects-sequence', () => {
  /**
   * What can land between any two calls one `/4` attempt makes (before an intent, after it commits,
   * after its send and before its result is retained, after its result commits): a changed fake
   * fault, a lost link committing late or never arriving, an operator cancel, another label keying
   * the created item, the supervisor stopping apply (so a committed intent is proven not sent), or a
   * crash of the apply child.
   */
  const FAULTS = [
    '',
    '',
    'scan_unreadable',
    'scan_lost',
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
    | { kind: 'drop_late_link' }
    | { kind: 'cancel' }
    | { kind: 'stop' }
    | { kind: 'foreign_key' }
    | { kind: 'take_stock' }
    | { kind: 'delete_stock' }
    | { kind: 'delete_part' }
    | { kind: 'crash' }

  const SEEDS = Number(process.env.FOURTH_SEQUENCE_SEEDS ?? 12)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.FOURTH_SEQUENCE_FIRST_SEED ?? 1)
  const ATTEMPTS = 10
  // A run settles within a few recoveries once faults stop: verify, resume, resend and settle.
  const DRAIN_ROUNDS = 10
  // The drain's stopped resends make no progress, so it gets a round back for each.
  const DRAIN_STOPS = 2
  // Operator checks and changed items in the drain are extra rounds too.
  const DRAIN_EXTRAS = 3

  /**
   * `lost_links` loses every link send until a late commit lands it, so seeds reach a lost resend,
   * the once-only rule and a label before the resend; `mixed` draws every fault.
   */
  const PROFILE = process.env.FOURTH_SEQUENCE_PROFILE === 'lost_links' ? 'lost_links' : 'mixed'
  const LOST_LINK_FAULTS = ['link_deferred', 'link_deferred', 'read_unavailable']
  /** How often the supervisor stops apply after an intent commits; lost resends need it most. */
  const STOP_AT_COMMIT = PROFILE === 'lost_links' ? 0.12 : 0.04
  /** The fault left in place between attempts. */
  const RESTING_FAULT = PROFILE === 'lost_links' ? 'link_deferred' : ''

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

  function event(next: () => number, phase: string, kind: string, settling: boolean): Event | null {
    // Only a stop between an intent's commit and its health check proves the request unsent.
    if (phase === 'intent_committed' && next() < STOP_AT_COMMIT) {
      return { kind: 'stop' }
    }
    // A settle's scan result is retained before the settle is recorded: a late link landing there
    // is the residual risk the design records.
    if (settling && phase === 'result_committed' && kind === 'verify' && next() < 0.4) {
      return { kind: 'commit_late_link' }
    }
    const roll = next()
    // An attempt passes some 25 checkpoints, so crashes and cancels stay rare enough to get far.
    if (roll < 0.74) {
      return null
    }
    if (roll < 0.9) {
      return {
        kind: 'fault',
        value: pick(next, PROFILE === 'lost_links' ? LOST_LINK_FAULTS : FAULTS),
      }
    }
    if (roll < 0.92) {
      return { kind: 'commit_late_link' }
    }
    if (roll < 0.93) {
      return { kind: 'drop_late_link' }
    }
    if (roll < 0.94) {
      return { kind: 'cancel' }
    }
    if (roll < 0.965) {
      return { kind: 'foreign_key' }
    }
    if (roll < 0.972) {
      return { kind: 'take_stock' }
    }
    if (roll < 0.975) {
      return { kind: 'delete_stock' }
    }
    if (roll < 0.977) {
      return { kind: 'delete_part' }
    }
    if (roll < 0.985) {
      return { kind: 'stop' }
    }
    return { kind: 'crash' }
  }

  /**
   * What lands while the run is idle between attempts: mostly a label, a changed or deleted item or
   * a late link, the events a recovery choice was made without seeing.
   */
  function idleEvent(next: () => number): Event | null {
    const roll = next()
    if (roll < 0.3) {
      return null
    }
    if (roll < 0.52) {
      return { kind: 'foreign_key' }
    }
    if (roll < 0.57) {
      return { kind: 'take_stock' }
    }
    if (roll < 0.59) {
      return { kind: 'delete_stock' }
    }
    if (roll < 0.6) {
      return { kind: 'delete_part' }
    }
    if (roll < 0.65) {
      return { kind: 'commit_late_link' }
    }
    if (roll < 0.7) {
      return { kind: 'drop_late_link' }
    }
    // A link lost before it commits is what offers a resend; it is otherwise rare in a run.
    if (roll < 0.85) {
      return { kind: 'fault', value: 'link_deferred' }
    }
    return {
      kind: 'fault',
      value: pick(next, PROFILE === 'lost_links' ? LOST_LINK_FAULTS : FAULTS),
    }
  }

  class Crash extends Error {}

  /** What happened to items outside the journal. */
  interface World {
    /** Each item another label keyed, with how many requests the fake had answered by then. */
    labels: Map<string, number>
  }

  /** The supervisor's stop signal for the current attempt. */
  interface Supervisor {
    stopping: boolean
  }

  async function land(
    f: FourthEffects,
    runId: string,
    step: Event,
    world: World,
    supervisor: Supervisor,
  ) {
    if (step.kind === 'fault') {
      await f.fixture.fake.fault(step.value)
    } else if (step.kind === 'commit_late_link') {
      await f.fixture.fake.commitDeferredLinks()
    } else if (step.kind === 'drop_late_link') {
      await f.fixture.fake.dropDeferredLinks()
    } else if (step.kind === 'stop') {
      supervisor.stopping = true
    } else if (step.kind === 'cancel') {
      await transaction(f.fixture.db.pool, (client) =>
        cancelRun(client, runId, f.fixture.identity.actor),
      ).catch(() => undefined)
    } else if (step.kind === 'take_stock' || step.kind === 'delete_stock') {
      const [item] = await f.fixture.fake.items()
      if (item) {
        await (step.kind === 'take_stock'
          ? f.fixture.fake.takeFromItem(item.pk)
          : f.fixture.fake.deleteItem(item.pk))
      }
    } else if (step.kind === 'delete_part') {
      // InvenTree deletes the Part's stock items with it.
      await f.fixture.fake.deletePart('144')
    } else if (step.kind === 'foreign_key') {
      const unkeyed = (await f.fixture.fake.items()).find((item) => item.barcode_hash === '')
      if (unkeyed) {
        await f.fixture.fake.keyItem(unkeyed.pk, `FOREIGN-${unkeyed.pk}`)
        world.labels.set(unkeyed.pk, (await f.fixture.fake.records()).length)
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
   * - while the run's key names the line's item, its link is unknown or confirmed. The one
   *   exception is a link the operator settled as `link_not_attributed`, which a lost link may
   *   still land on (a recorded residual risk of design D4);
   * - a link is settled unlinked only once its resend went out, or something stopped it: another
   *   label, or an item read that proved nothing (a deleted item reads as 404). A changed
   *   quantity never stops it;
   * - an unknown create leaves the run requiring recovery, and a run holds at most one unknown
   *   effect (the journal refuses every create while one exists, except the link's own resend).
   */
  async function invariants(f: FourthEffects, runId: string, world: World) {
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
    if (link.conflict === 'link_not_attributed') {
      const stopped =
        stock.remotePks.some((pk) => world.labels.has(pk)) ||
        (await unprovableItemReads(f, runId)) > 0
      assert.ok(links.length === 2 || stopped, 'a link is settled unlinked only after its resend')
    }
    if (keyedLineItem && link.conflict !== 'link_not_attributed') {
      assert.notStrictEqual(
        link.certainty,
        'none',
        'a link that keyed the line item is never unwritten',
      )
    }
    // Someone may delete the item afterwards, taking its barcode with it.
    const itemExists = items.some((item) => stock.remotePks.includes(item.pk))
    if (link.certainty === 'confirmed') {
      assert.strictEqual(stock.certainty, 'confirmed')
    }
    if (link.certainty === 'confirmed' && itemExists) {
      assert.deepEqual(
        keyed.map((item) => item.pk),
        stock.remotePks,
      )
    }
    const records = await f.fixture.fake.records()
    for (const [pk, keyedAt] of world.labels) {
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
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    if (unknowns.length) {
      assert.strictEqual((await f.snapshot(runId)).state, 'recovery_required')
    }
    return { stock, link }
  }

  /** Item reads before a link that answered something other than a 200. */
  async function unprovableItemReads(f: FourthEffects, runId: string) {
    const { rows } = await f.fixture.db.pool.query(
      `SELECT count(*)::int AS n FROM executor_supported_intent i
       JOIN executor_supported_result r ON r.intent_id = i.id
      WHERE i.run_id = $1 AND convert_from(i.request_bytes, 'UTF8') LIKE '%"before_link"%'
        AND r.status IS DISTINCT FROM 200 AND r.outcome = 'response'`,
      [runId],
    )
    return rows[0].n as number
  }

  /** The journal facts an applied recovery must add to: intents, receipts and conflicts. */
  async function journalFacts(f: FourthEffects, runId: string) {
    const { rows } = await f.fixture.db.pool.query(
      `SELECT (SELECT count(*) FROM executor_supported_intent WHERE run_id = $1)
          + (SELECT count(*) FROM executor_supported_assessment WHERE run_id = $1)
          + (SELECT count(*) FROM executor_supported_conflict WHERE run_id = $1) AS n`,
      [runId],
    )
    return Number(rows[0].n)
  }

  /**
   * An offered recovery that runs without interruption changes the journal: Review never offers a
   * recovery that apply then skips.
   */
  async function assertProgress(f: FourthEffects, runId: string, before: number, action: string) {
    assert.notStrictEqual(
      await journalFacts(f, runId),
      before,
      `an applied ${action} changes the run's journal`,
    )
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

  /**
   * Once faults stop and every lost link has landed, been refused or been dropped, applying
   * offered recoveries settles the run, or leaves only unknowns that InvenTree alone can settle.
   * Verifying a confirmed step is not progress, so it is chosen only as an extra event, as are a
   * changed or deleted item. It stops each chosen resend before it is sent half the time, at most
   * twice.
   */
  async function drain(
    f: FourthEffects,
    runId: string,
    world: World,
    next: () => number,
    log: string[],
  ) {
    let stops = 0
    let extras = 0
    for (let round = 0; round < DRAIN_ROUNDS + stops + extras; round += 1) {
      const snapshot = await f.snapshot(runId)
      const states = await f.states(runId)
      if (snapshot.state !== 'recovery_required') {
        return
      }
      const confirmedStep = (key: string) =>
        states.find((state) => state.operationKey === key)?.certainty === 'confirmed'
      const all = offered(states, true)
      const choices = all.filter(
        (choice) => choice.action !== 'verify_effect' || !confirmedStep(choice.key),
      )
      if (!choices.length) {
        break
      }
      const checks = all.filter(
        (choice) => choice.action === 'verify_effect' && confirmedStep(choice.key),
      )
      const extra = extras < DRAIN_EXTRAS ? next() : 1
      if (extra < 0.1) {
        extras += 1
        const change = next() < 0.7 ? 'take_stock' : 'delete_stock'
        log.push(`drain ${round}: ${change}`)
        await land(f, runId, { kind: change }, world, { stopping: false })
        continue
      }
      const operatorCheck = extra < 0.3 && checks.length > 0
      if (operatorCheck) {
        extras += 1
      }
      const choice = pick(next, operatorCheck ? checks : choices)
      log.push(`drain ${round}: select ${choice.action} ${choice.key.slice(0, 8)}`)
      const recoveryIds = [await f.recover(runId, choice.key, choice.action)]
      const before = await journalFacts(f, runId)
      // A resend stopped after its intent commits is proven unsent, so it must stay offered.
      const stopResend = choice.action === 'resend_link' && stops < DRAIN_STOPS && next() < 0.5
      const supervisor: Supervisor = { stopping: false }
      try {
        await f.apply(runId, {
          recoveryIds,
          stopped: () => supervisor.stopping,
          checkpoint: async (phase, kind) => {
            supervisor.stopping ||= stopResend && phase === 'intent_committed' && kind === 'create'
          },
        })
        await assertProgress(f, runId, before, choice.action)
      } catch (error) {
        if (!stopResend || error instanceof chai.AssertionError) {
          throw error
        }
        stops += 1
        log.push('  stopped before the resend was sent')
      }
      await invariants(f, runId, world)
      log.push(`  -> ${(await f.snapshot(runId)).state} ${describeStates(await f.states(runId))}`)
    }
    const states = await f.states(runId)
    const settled = (await f.snapshot(runId)).state !== 'recovery_required'
    assert.ok(
      settled || onlyManualInspection(states),
      'recoveries settle the run, or leave only unknowns InvenTree alone can settle',
    )
  }

  /** Each step's state, for a failing seed's log. */
  function describeStates(states: SupportedState[]) {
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
      const world: World = { labels: new Map() }
      await f.fixture.fake.fault(RESTING_FAULT)
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        let recoveryIds: string[] = []
        let settling = false
        let selected = ''
        let before = 0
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
          settling = choice.action === 'settle_without_link'
          selected = choice.action
          try {
            recoveryIds = [await f.recover(runId, choice.key, choice.action)]
            before = await journalFacts(f, runId)
          } catch (error) {
            log.push(`  refused ${(error as Error).message}`)
            continue
          }
        } else {
          log.push('attempt 0: apply')
        }
        const supervisor: Supervisor = { stopping: false }
        let interrupted = false
        const idle = idleEvent(next)
        if (idle) {
          log.push(`  idle: ${idle.kind}${'value' in idle ? `=${idle.value}` : ''}`)
          await land(f, runId, idle, world, supervisor)
          supervisor.stopping = false
        }
        try {
          await f.apply(runId, {
            recoveryIds,
            stopped: () => supervisor.stopping,
            checkpoint: async (phase, kind) => {
              const step = event(next, phase, kind, settling)
              if (!step) {
                return
              }
              log.push(`  ${phase}/${kind}: ${step.kind}${'value' in step ? `=${step.value}` : ''}`)
              interrupted ||=
                step.kind === 'cancel' || step.kind === 'stop' || step.kind === 'crash'
              await land(f, runId, step, world, supervisor)
            },
          })
        } catch (error) {
          interrupted = true
          log.push(`  stopped ${error instanceof Crash ? 'crash' : (error as Error).message}`)
        }
        const cancelled = (await f.snapshot(runId)).cancellationRequested
        if (recoveryIds.length && !interrupted && !cancelled) {
          await assertProgress(f, runId, before, selected)
        }
        await f.fixture.fake.fault(RESTING_FAULT)
        await invariants(f, runId, world)
        log.push(`  -> ${(await f.snapshot(runId)).state} ${describeStates(await f.states(runId))}`)
      }
      const { stock } = await invariants(f, runId, world)
      if (stock.certainty === 'unknown') {
        await expect(
          f.reserve({ operations: [f.stock('b')] }),
          'a later round is refused',
        ).rejects.toThrow()
        log.push('later round refused')
      }
      // Faults stop, and every lost link lands (or is refused) or never arrives, whatever the
      // journal concluded.
      await f.fixture.fake.fault('')
      if (next() < 0.5) {
        log.push(`late links committed: ${await f.fixture.fake.commitDeferredLinks()}`)
      } else {
        log.push(`late links dropped: ${await f.fixture.fake.dropDeferredLinks()}`)
      }
      await invariants(f, runId, world)
      await drain(f, runId, world, next, log)
      if (process.env.FOURTH_SEQUENCE_TRACE) {
        console.log(`seed ${seed}:
${log.join('\n')}`)
      }
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  test(
    'seeded /4 attribution sequences keep one create and one key on one item, and always settle',
    { timeout: 900000 },
    async () => {
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        await sequence(seed)
      }
    },
  )
})
