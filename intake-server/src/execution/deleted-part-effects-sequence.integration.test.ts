import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, test, describe } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { generator } from '#test/support/continuation.ts'
import {
  PART,
  PART_EFFECT_KINDS,
  partEffect,
  partEffectsFixture,
  UNPROVING_PART_READS,
  type PartEffects,
  type PartEffectsVersion,
} from '#test/support/part-effects.ts'

useSystemClock()

describe('deleted-part-effects-sequence', () => {
  /**
   * What can land between any two calls one attempt makes, and between attempts: the Part being
   * deleted, a changed fake fault, an operator cancel, the supervisor stopping apply, or a crash of
   * the apply child.
   */
  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'delete_part' }
    | { kind: 'cancel' }
    | { kind: 'stop' }
    | { kind: 'crash' }

  /** Lost or misread replies to the writes; the ones that keep a PK leave more to check. */
  const WRITE_FAULTS = [
    'none',
    'part_image_drop',
    'part_image_wrong_content',
    'parameter_fill_drop',
    'parameter_wrong_part',
  ]
  const FAULTS: Record<PartEffectsVersion, readonly string[]> = {
    3: [...WRITE_FAULTS, 'part_attachment_drop', 'part_attachment_wrong_content'],
    4: [...WRITE_FAULTS, 'attachment_drop', 'attachment_wrong_bytes'],
  }
  const MISSING = ['part_missing', 'attachment_parent_missing']

  const SEEDS = Number(process.env.DELETED_PART_SEEDS ?? 8)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.DELETED_PART_FIRST_SEED ?? 1)
  const ATTEMPTS = 8
  // One check for each effect the attempts could leave unknown, and one more for a cancelled run.
  const DRAIN_ROUNDS = 8

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  /** What happened outside the journal, and what the journal may not go back on. */
  interface World {
    version: PartEffectsVersion
    deleted: boolean
    stopping: boolean
    /** Settled and confirmed effects, by key. */
    final: Map<string, string>
    /** Writes the fake had answered when an effect settled on the deleted Part. */
    settledPaths: Map<string, number>
  }

  /** Every write re-reads the Part first, so a refused read is drawn less often than a lost write. */
  function fault(random: Random, world: World): Event {
    const value = random.chance(0.25)
      ? random.pick(['read_unavailable', ...UNPROVING_PART_READS])
      : random.pick(FAULTS[world.version])
    return { kind: 'fault', value }
  }

  function callEvent(random: Random, world: World): Event | null {
    // An attempt passes some 15 checkpoints, so interruptions stay rare enough to get far.
    if (random.chance(0.72)) {
      return null
    }
    if (random.chance(0.7)) {
      return fault(random, world)
    }
    if (random.chance(0.35)) {
      return { kind: 'delete_part' }
    }
    return { kind: random.pick(['cancel', 'stop', 'stop', 'crash', 'crash'] as const) }
  }

  function idleEvent(random: Random, world: World): Event | null {
    if (random.chance(0.4)) {
      return null
    }
    return random.chance(0.25) ? { kind: 'delete_part' } : fault(random, world)
  }

  async function land(f: PartEffects, runId: string, step: Event, world: World) {
    if (step.kind === 'fault') {
      await f.fixture.fake.fault(step.value)
    } else if (step.kind === 'delete_part') {
      await f.fixture.fake.deletePart(PART)
      world.deleted = true
    } else if (step.kind === 'stop') {
      world.stopping = true
    } else if (step.kind === 'cancel') {
      await transaction(f.fixture.db.pool, (client) =>
        cancelRun(client, runId, f.fixture.identity.actor),
      ).catch(() => undefined)
    } else {
      throw new Crash('crash')
    }
  }

  /** How many writes of each effect's kind InvenTree received. */
  async function writes(f: PartEffects) {
    return {
      part_image: (await f.requests('PATCH', `/api/part/${PART}/`)).length,
      parameter_fill: (await f.requests('PATCH', '/api/parameter/5501/')).length,
      attachments: (await f.requests('POST', '/api/attachment/')).length,
    }
  }

  function writePath(kind: string): keyof Awaited<ReturnType<typeof writes>> {
    return kind === 'part_image' || kind === 'parameter_fill' ? kind : 'attachments'
  }

  /**
   * The invariants after every step:
   * - each effect's write reaches InvenTree at most once;
   * - an effect settles on a deleted Part only once the Part is deleted, and nothing is sent for it
   *   afterwards;
   * - a confirmed or settled effect stays so;
   * - a run holds at most one unknown effect, which leaves it requiring recovery and, with one
   *   attributed record, offers its verification.
   */
  async function invariants(f: PartEffects, runId: string, world: World) {
    const sent = await writes(f)
    assert.ok(sent.part_image <= 1 && sent.parameter_fill <= 1, 'a Part write is sent once')
    assert.ok(sent.attachments <= 2, 'the attachment and the datasheet are each uploaded once')
    const states = await f.states(runId)
    for (const state of states) {
      const before = world.final.get(state.operationKey)
      const now = state.conflict ?? (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      assert.ok(before === undefined || before === now, `${state.kind} stays ${before}`)
      if (now) {
        world.final.set(state.operationKey, now)
      }
      if (MISSING.includes(state.conflict ?? '')) {
        assert.ok(world.deleted, `${state.kind} settles only on a deleted Part`)
        assert.strictEqual(state.certainty, 'none')
        const path = writePath(state.kind)
        const settledAt = world.settledPaths.get(state.operationKey) ?? sent[path]
        world.settledPaths.set(state.operationKey, settledAt)
        if (path !== 'attachments') {
          assert.strictEqual(sent[path], settledAt, `${state.kind} is never sent again`)
        }
      }
    }
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    if (unknowns.length) {
      assert.strictEqual((await f.snapshot(runId)).state, 'recovery_required')
      const [unknown] = unknowns
      const action = offered(states, true).find((choice) => choice.key === unknown.operationKey)
      // A `/4` link has recoveries of its own (`linkRecovery`), which its own sequence test covers.
      if (unknown.kind !== 'link_stock_barcode') {
        assert.strictEqual(
          action?.action,
          unknown.remotePks.length === 1 ? 'verify_effect' : undefined,
          'an attributed unknown is always offered its check',
        )
      }
    }
    return states
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const action = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      ).recovery_action
      return action ? [{ key: state.operationKey, kind: state.kind, action }] : []
    })
  }

  function describeStates(states: SupportedState[]) {
    return states
      .map((state) => `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}`)
      .join(' ')
  }

  /** One attempt, with events between its calls; a stop or crash is how an attempt may end. */
  async function attempt(
    f: PartEffects,
    runId: string,
    recoveryIds: string[],
    world: World,
    random: Random,
    log: string[],
  ) {
    world.stopping = false
    let interrupted = false
    try {
      await f.apply(runId, {
        recoveryIds,
        stopped: () => world.stopping,
        checkpoint: async (phase, kind) => {
          const step = callEvent(random, world)
          if (!step) {
            return
          }
          log.push(`  ${phase}/${kind}: ${step.kind}${'value' in step ? `=${step.value}` : ''}`)
          await land(f, runId, step, world)
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      interrupted = true
      log.push(`  stopped: ${(error as Error).message}`)
    }
    world.stopping = false
    return interrupted
  }

  /**
   * Once faults stop, checking each unknown effect settles or confirms it if its Part is deleted or
   * its write is there, so only an unattributed effect can keep the run and its source blocked.
   */
  async function drain(f: PartEffects, runId: string, world: World, random: Random, log: string[]) {
    await f.fixture.fake.fault('none')
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      const unknown = states.find((state) => state.certainty === 'unknown')
      const choice = offered(states, true).find((item) => item.key === unknown?.operationKey)
      if (!choice) {
        break
      }
      if (random.chance(0.3)) {
        await land(f, runId, { kind: 'delete_part' }, world)
        log.push('drain: delete_part')
      }
      const recovery = await f.recover(runId, choice.key, choice.action)
      await f.apply(runId, { recoveryIds: [recovery] })
      log.push(`drain: ${choice.action} ${choice.kind}`)
      await invariants(f, runId, world)
    }
    const states = await invariants(f, runId, world)
    log.push(`drained -> ${(await f.snapshot(runId)).state} ${describeStates(states)}`)
    const unknown = states.find((state) => state.certainty === 'unknown')
    assert.ok(
      !unknown || unknown.remotePks.length !== 1,
      'an attributed effect settles or confirms once InvenTree answers',
    )
    const later = f.reserve({ operations: [f.stock('b', { part: '29' })] })
    const refusal = await later.then(
      () => null,
      (error: Error) => error.message,
    )
    log.push(`later round: ${refusal ?? 'accepted'}`)
    assert.strictEqual(refusal !== null, unknown !== undefined, 'only an unknown refuses it')
    return states
  }

  async function sequence(version: PartEffectsVersion, seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await partEffectsFixture(version)
    try {
      // Which effects run before which varies, since the first unknown one stops the rest.
      const kinds = PART_EFFECT_KINDS.filter(() => random.chance(0.6))
      const effects = await Promise.all(
        (kinds.length ? kinds : PART_EFFECT_KINDS).map((kind) => partEffect(f, version, kind)),
      )
      const { runId } = await f.reserve({
        evidence: effects.flatMap((effect) => effect.plan.evidence ?? []),
        partAttachments: effects.flatMap((effect) => effect.plan.partAttachments ?? []),
        partImages: effects.flatMap((effect) => effect.plan.partImages ?? []),
        gapsFills: effects.flatMap((effect) => effect.plan.gapsFills ?? []),
      })
      const world: World = {
        version,
        deleted: false,
        stopping: false,
        final: new Map(),
        settledPaths: new Map(),
      }
      let interrupted = false
      for (let round = 0; round < ATTEMPTS; round += 1) {
        const idle = idleEvent(random, world)
        const states = await f.states(runId)
        const choices = offered(states, (await f.snapshot(runId)).state === 'recovery_required')
        const open = choices.filter((choice) => !world.final.has(choice.key))
        let recoveryIds: string[] = []
        if (round > 0) {
          if (!choices.length) {
            break
          }
          const choice = random.pick(open.length ? open : choices)
          log.push(`attempt ${round}: ${choice.action} ${choice.kind}`)
          try {
            recoveryIds = [await f.recover(runId, choice.key, choice.action)]
          } catch (error) {
            log.push(`  refused ${(error as Error).message}`)
            continue
          }
        }
        if (idle) {
          log.push(`  idle: ${idle.kind}${'value' in idle ? `=${idle.value}` : ''}`)
          await land(f, runId, idle, world)
        }
        interrupted = await attempt(f, runId, recoveryIds, world, random, log)
        await f.fixture.fake.fault('none')
        log.push(`  -> ${describeStates(await invariants(f, runId, world))}`)
      }
      if (interrupted) {
        // An interrupted attempt keeps its source reserved until the operator's next one ends.
        const run = await f.snapshot(runId)
        const [choice] = offered(await f.states(runId), run.state === 'recovery_required')
        const recoveryIds = choice ? [await f.recover(runId, choice.key, choice.action)] : []
        log.push(`next attempt: ${choice ? `${choice.action} ${choice.kind}` : 'nothing offered'}`)
        await f.apply(runId, { recoveryIds })
        await invariants(f, runId, world)
      }
      const states = await drain(f, runId, world, random, log)
      if (process.env.DELETED_PART_TRACE) {
        console.log(`/${version} seed ${seed}:\n${log.join('\n')}`)
      }
      return states.flatMap((state) => (state.conflict ? [state.conflict] : []))
    } catch (error) {
      assert.fail(`/${version} seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  for (const version of [3, 4] as const) {
    test(
      `seeded /${version} sequences send each Part write once and settle it once its Part is deleted`,
      { timeout: 900000 },
      async () => {
        const reached = new Set<string>()
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
          for (const conflict of await sequence(version, seed)) {
            reached.add(conflict)
          }
        }
        if (FIRST_SEED === 1 && SEEDS >= 8) {
          assert.deepEqual(
            MISSING.filter((reason) => reached.has(reason)),
            MISSING,
            'the default seeds reach both outcomes',
          )
        }
      },
    )
  }
})
