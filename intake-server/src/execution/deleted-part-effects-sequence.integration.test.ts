import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, test, describe } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { generator } from '#test/support/continuation.ts'
import {
  assertModelled,
  assertRefusalsSettled,
  ownModel,
  PART,
  PART_EFFECT_KINDS,
  partEffect,
  partEffectsFixture,
  UNPROVING_OWN_READS,
  UNPROVING_PART_READS,
  type PartEffects,
  type PartEffectsVersion,
} from '#test/support/part-effects.ts'
import { answerUnknowns } from '#test/support/create-answers.ts'

useSystemClock()

describe('deleted-part-effects-sequence', () => {
  /**
   * What can land between any two calls one attempt makes, and between attempts: the Part being
   * deleted, one of the run's own records being deleted or edited, a changed fake fault, an operator
   * cancel, the supervisor stopping apply, or a crash of the apply child.
   */
  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'delete_part' }
    /** The Part goes after its last check and before the write, whose reply or file is misread. */
    | { kind: 'orphan' }
    | { kind: 'delete_own' }
    /** The write is stored and its reply or file is misread, so it is left unknown with its PK. */
    | { kind: 'misread' }
    /** InvenTree refuses the write; an upload's refusal settles nothing, so none is sent one. */
    | { kind: 'refuse' }
    | { kind: 'change_own' }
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
    'parameter_malformed',
  ]
  const REAL_SERVER_FAULTS = [...WRITE_FAULTS, 'attachment_drop', 'attachment_wrong_bytes']
  const FAULTS: Record<PartEffectsVersion, readonly string[]> = {
    3: [...WRITE_FAULTS, 'part_attachment_drop', 'part_attachment_wrong_content'],
    4: REAL_SERVER_FAULTS,
    5: REAL_SERVER_FAULTS,
  }
  /** The fault that leaves a new attachment or parameter unknown with its PK kept. */
  function misread(version: PartEffectsVersion, kind: string | undefined) {
    if (kind === 'parameter_fill') {
      return 'parameter_malformed'
    }
    return version === 3 ? 'part_attachment_wrong_content' : 'attachment_wrong_bytes'
  }
  const REFUSALS: Record<string, string> = {
    parameter_fill: 'reject_parameter',
    part_image: 'reject_part_image',
  }
  const MISSING = ['part_missing', 'attachment_parent_missing']
  const REACHED = [...MISSING, 'own_record_missing', 'orphan', 'barred', 'refused']

  const SEEDS = Number(process.env.DELETED_PART_SEEDS ?? 12)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.DELETED_PART_FIRST_SEED ?? 1)
  const ATTEMPTS = 8
  // Two checks for each effect the attempts could leave unknown, and more for a cancelled run.
  const DRAIN_ROUNDS = 12

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  /** What happened outside the journal, and what the journal may not go back on. */
  interface World {
    version: PartEffectsVersion
    deleted: boolean
    stopping: boolean
    /** Whether this attempt's misread write keeps its fault, so nothing confirms it at once. */
    misreading: boolean
    /** Settled and confirmed effects, by key. */
    final: Map<string, string>
    /** Whether an effect was left unknown with its own record outliving the deleted Part. */
    orphan: boolean
    /** The planned effects that update a record InvenTree already holds. */
    updates: Set<string>
    /** Which requests are each planned effect's own write, by key. */
    writes: Map<string, (request: Request) => boolean>
    /** Effects that may never be sent again, by key, with the writes each had by then. */
    closed: Map<string, number>
  }

  type Request = Awaited<ReturnType<PartEffects['requests']>>[number]
  type PlannedEffect = Awaited<ReturnType<typeof partEffect>>

  /** Tells one planned effect's write from every other's; an upload names its artifact. */
  function writeOf(effect: PlannedEffect): (request: Request) => boolean {
    const { partAttachments = [], partImages = [], gapsFills = [] } = effect.plan
    if (partImages.length) {
      return ({ method, path }) => method === 'PATCH' && path === `/api/part/${PART}/`
    }
    const [fill] = gapsFills
    if (fill?.kind === 'parameter') {
      return fill.expected.row === null
        ? ({ method, path }) => method === 'POST' && path === '/api/parameter/'
        : ({ method, path }) =>
            method === 'PATCH' && path === `/api/parameter/${fill.expected.row}/`
    }
    const { artifactKey } = fill ?? partAttachments[0]
    return ({ method, path, body }) =>
      method === 'POST' && path === '/api/attachment/' && body.includes(`bench-${artifactKey}.`)
  }

  /** Every write re-reads the Part first, so a refused read is drawn less often than a lost write. */
  function fault(random: Random, world: World): Event {
    const value = random.chance(0.25)
      ? random.pick(['read_unavailable', ...UNPROVING_PART_READS, ...UNPROVING_OWN_READS])
      : random.pick(FAULTS[world.version])
    return { kind: 'fault', value }
  }

  function callEvent(random: Random, world: World, call: string): Event | null {
    if (call === 'intent_committed/create' && random.chance(0.5)) {
      return { kind: random.pick(['orphan', 'misread', 'refuse'] as const) }
    }
    // An attempt passes some 15 checkpoints, so interruptions stay rare enough to get far.
    if (random.chance(0.82)) {
      return null
    }
    if (random.chance(0.7)) {
      return world.misreading ? null : fault(random, world)
    }
    // Nothing is sent once the Part is gone, so deleting it early would end most sequences.
    if (random.chance(0.15)) {
      return { kind: 'delete_part' }
    }
    if (random.chance(0.25)) {
      return { kind: random.pick(['delete_own', 'change_own'] as const) }
    }
    return { kind: random.pick(['cancel', 'stop', 'stop', 'crash', 'crash'] as const) }
  }

  /** Deletions and edits come mostly while an effect is unknown, when they decide its outcome. */
  function idleEvent(random: Random, world: World, states: SupportedState[]): Event | null {
    if (random.chance(0.4)) {
      return null
    }
    const unknown = states.some((state) => state.certainty === 'unknown')
    if (random.chance(unknown ? 0.7 : 0.1)) {
      return {
        kind: random.pick(['delete_part', 'delete_own', 'delete_own', 'change_own'] as const),
      }
    }
    return fault(random, world)
  }

  /** The attachment or parameter an effect is known to have made or filled. */
  function ownRecord(state: SupportedState) {
    const model = ['part_attachment', 'datasheet_fill', 'parameter_fill'].includes(state.kind)
      ? ownModel(state.kind)
      : null
    return model && state.remotePks.length === 1 ? { model, pk: state.remotePks[0] } : null
  }

  /** The unknown effect's own record, or the last one the run made. */
  async function targetRecord(f: PartEffects, runId: string) {
    const states = await f.states(runId)
    const unknown = states.find((state) => state.certainty === 'unknown')
    return (
      (unknown && ownRecord(unknown)) ?? states.flatMap((state) => ownRecord(state) ?? []).at(-1)
    )
  }

  async function land(f: PartEffects, runId: string, step: Event, world: World, intentId?: string) {
    if (step.kind === 'fault') {
      await f.fixture.fake.fault(step.value)
    } else if (step.kind === 'delete_part') {
      await f.fixture.fake.deletePart(PART)
      world.deleted = true
    } else if (step.kind === 'orphan' || step.kind === 'misread') {
      world.misreading = true
      const sending = (await f.states(runId)).find((state) => state.createIntentId === intentId)
      await f.fixture.fake.fault(misread(world.version, sending?.kind))
      if (step.kind === 'orphan') {
        await f.fixture.fake.deletePart(PART)
        world.deleted = true
      }
    } else if (step.kind === 'refuse') {
      const sending = (await f.states(runId)).find((state) => state.createIntentId === intentId)
      await f.fixture.fake.fault(REFUSALS[sending?.kind ?? ''] ?? 'none')
    } else if (step.kind === 'delete_own' || step.kind === 'change_own') {
      const record = await targetRecord(f, runId)
      if (record && step.kind === 'delete_own') {
        await f.fixture.fake.deleteOwnRecord(record.model, record.pk)
      } else if (record && (await f.fixture.fake.ownRecordExists(record.model, record.pk))) {
        await f.fixture.fake.changeOwnRecord(record.model, record.pk)
      }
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

  /** Each planned effect's write reaches InvenTree at most once, and never once it is closed. */
  async function assertSentOnce(f: PartEffects, states: SupportedState[], world: World) {
    const requests = await f.requests()
    for (const state of states) {
      const own = world.writes.get(state.operationKey)
      if (!own) {
        continue
      }
      const sent = requests.filter(own).length
      assert.ok(sent <= 1, `${state.kind} is sent once`)
      const confirmed = state.certainty === 'confirmed'
      assert.ok(!confirmed || sent === 1, `${state.kind} is confirmed only from its own write`)
      const closed = world.closed.get(state.operationKey)
      assert.ok(closed === undefined || closed === sent, `${state.kind} is not sent once closed`)
      if (state.conflict || state.targetDeleted || state.rejected || confirmed) {
        world.closed.set(state.operationKey, sent)
      }
    }
  }

  /**
   * The invariants after every step:
   * - each planned effect's write reaches InvenTree at most once, and never after it is confirmed,
   *   settled or barred by a Part proven deleted (`assertSentOnce`);
   * - an effect is barred only once the Part is deleted, stays barred and is never offered;
   * - an effect settles only once InvenTree holds no attachment or parameter of its own, and on a
   *   deleted Part only once the Part is deleted; nothing is sent for it afterwards;
   * - a confirmed, refused or settled effect stays so (`assertRefusalsSettled`);
   * - a run holds at most one unknown effect, which leaves it requiring recovery and, with one
   *   attributed record, offers its verification.
   */
  async function invariants(f: PartEffects, runId: string, world: World) {
    const states = await f.states(runId)
    await assertSentOnce(f, states, world)
    await assertRefusalsSettled(f, runId, states)
    const choices = offered(states, (await f.snapshot(runId)).state === 'recovery_required')
    for (const state of states) {
      const before = world.final.get(state.operationKey)
      const now =
        state.conflict ??
        (state.targetDeleted ? 'barred' : undefined) ??
        (state.rejected ? 'refused' : undefined) ??
        (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      if (state.targetDeleted) {
        assert.ok(world.deleted, `${state.kind} is barred only by a deleted Part`)
        const offer = choices.find((choice) => choice.key === state.operationKey)
        assert.strictEqual(offer, undefined, `${state.kind} is never offered again`)
      }
      assert.ok(before === undefined || before === now, `${state.kind} stays ${before}`)
      if (now) {
        world.final.set(state.operationKey, now)
      }
      const onDeletedPart = MISSING.includes(state.conflict ?? '')
      if (onDeletedPart || state.conflict === 'own_record_missing') {
        assert.ok(world.deleted || !onDeletedPart, `${state.kind} names a deleted Part`)
        assert.strictEqual(state.certainty, 'none')
        const own = ownRecord(state)
        assert.ok(
          own || (state.kind === 'part_image' && onDeletedPart),
          `${state.kind} settles by its known PK`,
        )
        if (own) {
          const kept = await f.fixture.fake.ownRecordExists(own.model, own.pk)
          assert.ok(!kept, `${state.kind} settles only once its own record is gone`)
        }
      }
    }
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    if (unknowns.length) {
      assert.strictEqual((await f.snapshot(runId)).state, 'recovery_required')
      const [unknown] = unknowns
      const own = ownRecord(unknown)
      world.orphan ||=
        world.deleted && !!own && (await f.fixture.fake.ownRecordExists(own.model, own.pk))
      const action = offered(states, true).find((choice) => choice.key === unknown.operationKey)
      // A `/4` link has recoveries of its own (`linkRecovery`), which its own sequence test covers.
      if (unknown.kind !== 'link_stock_barcode') {
        assert.ok(
          !world.updates.has(unknown.operationKey) || unknown.remotePks.length === 1,
          'an unknown update names its record',
        )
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
    world.misreading = false
    let interrupted = false
    try {
      await f.apply(runId, {
        recoveryIds,
        stopped: () => world.stopping,
        checkpoint: async (phase, kind, intentId) => {
          const step = callEvent(random, world, `${phase}/${kind}`)
          if (!step) {
            return
          }
          log.push(`  ${phase}/${kind}: ${step.kind}${'value' in step ? `=${step.value}` : ''}`)
          await land(f, runId, step, world, intentId)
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

  /** Why a check that InvenTree answered left an effect unknown. */
  async function assertBlocked(f: PartEffects, runId: string, state: SupportedState, world: World) {
    const own = ownRecord(state)
    if (state.kind === 'part_image') {
      // Killed between its commit and its send, it never landed, and only its Part can say so.
      assert.ok(!world.deleted, 'part_image settles once its Part is gone')
      const requests = await f.requests()
      const own = world.writes.get(state.operationKey)!
      assert.ok(!requests.some(own), 'an image that landed is confirmed')
      return
    }
    if (state.kind === 'link_stock_barcode') {
      // A link settles by a resend and then a read-back, so one check can leave it unknown.
      const next = offered(await f.states(runId), true)
      assert.ok(
        next.some(({ key }) => key === state.operationKey),
        'a link offers its next step',
      )
      return
    }
    assert.ok(own, `${state.kind} settles or confirms once InvenTree answers`)
    const kept = await f.fixture.fake.ownRecordExists(own.model, own.pk)
    assert.ok(kept, `${state.kind} settles once its own record is gone`)
  }

  /**
   * Once faults stop, a check leaves an attributed effect unknown only while its own record outlives
   * the Part, was edited, or never got an update interrupted before its send. Deleting it, or
   * keeping it as it is, then settles the effect. An upload or create whose reply was lost, or which
   * was interrupted before its result was kept, takes the operator's word that nothing was made.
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
      if (random.chance(0.3)) {
        await land(f, runId, { kind: 'change_own' }, world)
        log.push('drain: change_own')
      }
      const recovery = await f.recover(runId, choice.key, choice.action)
      await f.apply(runId, { recoveryIds: [recovery] })
      log.push(`drain: ${choice.action} ${choice.kind}`)
      const checked = (await invariants(f, runId, world)).find(
        (item) => item.operationKey === choice.key,
      )
      if (checked?.certainty === 'unknown') {
        await assertBlocked(f, runId, checked, world)
        if (random.chance(0.5) && (await answerUnknowns(f, runId)).length) {
          log.push('drain: kept')
          await invariants(f, runId, world)
          break
        }
        const gone = checked.kind === 'part_image' ? 'delete_part' : 'delete_own'
        log.push(`drain: ${gone}`)
        await land(f, runId, { kind: gone }, world)
      }
    }
    log.push(`answers: ${JSON.stringify(await answerUnknowns(f, runId))}`)
    const states = await invariants(f, runId, world)
    log.push(`drained -> ${(await f.snapshot(runId)).state} ${describeStates(states)}`)
    assert.ok(!states.some((state) => state.certainty === 'unknown'), 'every effect settles')
    await f.reserve({ operations: [f.stock('b', { part: '29' })] })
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
        misreading: false,
        final: new Map(),
        orphan: false,
        updates: new Set(
          effects
            .filter(({ plan }) =>
              plan.gapsFills
                ? plan.gapsFills.some(
                    (fill) => fill.kind === 'parameter' && fill.expected.row !== null,
                  )
                : Boolean(plan.partImages?.length),
            )
            .map(({ key }) => key),
        ),
        writes: new Map(effects.map((effect) => [effect.key, writeOf(effect)])),
        closed: new Map(),
      }
      world.writes.set(
        f.capture.a.id,
        ({ method, path }) => method === 'POST' && path === '/api/stock/',
      )
      let interrupted = false
      for (let round = 0; round < ATTEMPTS; round += 1) {
        const states = await f.states(runId)
        const idle = idleEvent(random, world, states)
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
      await assertModelled(f, runId)
      if (process.env.DELETED_PART_TRACE) {
        console.log(`/${version} seed ${seed}:\n${log.join('\n')}`)
      }
      const conflicts: string[] = states.flatMap((state) => state.conflict ?? [])
      const barred = states.some((state) => state.targetDeleted) ? ['barred'] : []
      const refused = states.some((state) => state.rejected) ? ['refused'] : []
      return [...conflicts, ...barred, ...refused, ...(world.orphan ? ['orphan'] : [])]
    } catch (error) {
      assert.fail(`/${version} seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  for (const version of [3, 4, 5] as const) {
    test(
      `seeded /${version} sequences send each Part write once and settle it once what it wrote is deleted`,
      { timeout: 900000 },
      async () => {
        const reached = new Set<string>()
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
          for (const conflict of await sequence(version, seed)) {
            reached.add(conflict)
          }
        }
        if (FIRST_SEED === 1 && SEEDS >= 12) {
          assert.deepEqual(
            REACHED.filter((outcome) => reached.has(outcome)),
            REACHED,
            'the default seeds reach every outcome, an orphan and an effect barred by a deleted Part',
          )
        }
      },
    )
  }
})
