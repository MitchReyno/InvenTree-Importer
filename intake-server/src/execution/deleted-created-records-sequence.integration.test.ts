import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { generator } from '#test/support/continuation.ts'
import {
  CREATE_KINDS,
  createdPartPlan,
  PARENT_LOCATION,
  deleteCreated,
  MISREAD,
  STOCK_DETAILS,
  type CreateKind,
} from '#test/support/created-part.ts'
import {
  assertModelled,
  laterRun,
  partEffectsFixture,
  UNPROVING_OWN_READS,
  UNPROVING_PART_READS,
  type PartEffects,
  type PartEffectsVersion,
} from '#test/support/part-effects.ts'

useSystemClock()

describe('deleted-created-records-sequence', () => {
  /** What can land between any two calls an attempt makes, and between attempts. */
  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'delete'; record: CreateKind }
    | { kind: 'delete_parent' }
    | { kind: 'cancel' }
    | { kind: 'stop' }
    | { kind: 'crash' }

  /** The records each create is written to or names, which it must read before it is sent. */
  const NEEDS: Record<CreateKind, readonly CreateKind[]> = {
    create_location: [],
    create_company: [],
    create_part: [],
    parameter: ['create_part'],
    manufacturer: ['create_part'],
    supplier: ['create_part', 'manufacturer'],
    create_stock: ['create_part', 'create_location'],
  }
  const PATHS: Record<CreateKind, string> = {
    create_location: '/api/stock/location/',
    create_company: '/api/company/',
    create_part: '/api/part/',
    parameter: '/api/parameter/',
    manufacturer: '/api/company/part/manufacturer/',
    supplier: '/api/company/part/',
    create_stock: '/api/stock/',
  }
  /** What InvenTree deletes along with a record (`deletePart`, `deleteOwnRecord`). */
  const CASCADES: Partial<Record<CreateKind, readonly CreateKind[]>> = {
    create_part: ['parameter', 'manufacturer', 'supplier', 'create_stock'],
    manufacturer: ['supplier'],
  }
  const LOST = [
    'part_drop_response',
    'parameter_fill_drop',
    'record_drop_response',
    'drop_response',
  ]
  const REACHED = ['own_record_missing', 'barred', 'refused', 'orphan']

  /** Each write goes wrong in turn, by seed: a record it needs goes just before it, or its reply. */
  const FOCUSES = CREATE_KINDS.flatMap((kind): { kind: CreateKind; step: Event }[] => [
    { kind, step: { kind: 'fault', value: MISREAD[kind] } },
    ...NEEDS[kind].map((record) => ({ kind, step: { kind: 'delete' as const, record } })),
  ])

  const SEEDS = Number(process.env.CREATED_RECORD_SEEDS ?? FOCUSES.length)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.CREATED_RECORD_FIRST_SEED ?? 1)
  const ATTEMPTS = 10
  // A check and a resume for each of the run's effects.
  const DRAIN_ROUNDS = 24

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  /** What happened outside the journal, and what the journal may not go back on. */
  interface World {
    keys: Map<string, CreateKind>
    focus: (typeof FOCUSES)[number]
    focused: boolean
    /** How many requests InvenTree had received when it deleted each record. */
    deletedAt: Map<CreateKind, number>
    /** Whether the existing location the new one goes in is deleted. */
    parentDeleted: boolean
    stopping: boolean
    final: Map<string, string>
    reached: Set<string>
  }

  const pathOf = (path: string) => path.split('?')[0]!

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const { recovery_action: action } = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      )
      return action ? [{ key: state.operationKey, kind: state.kind, action }] : []
    })
  }

  const recordOf = (states: SupportedState[], world: World, kind: CreateKind) => {
    const state = states.find((item) => world.keys.get(item.operationKey) === kind)!
    return state.remotePks.length === 1 ? state.remotePks[0] : null
  }

  async function exists(f: PartEffects, world: World, kind: CreateKind, pk: string) {
    const { fake } = f.fixture
    if (kind === 'create_part') {
      return !world.deletedAt.has('create_part')
    }
    if (kind === 'create_stock') {
      return (await fake.stocks()).some((item: { pk: string }) => String(item.pk) === pk)
    }
    const model =
      kind === 'create_location' ? 'location' : kind === 'create_company' ? 'company' : kind
    return fake.ownRecordExists(model, pk)
  }

  async function land(f: PartEffects, runId: string, step: Event, world: World) {
    if (step.kind === 'fault') {
      await f.fixture.fake.fault(step.value)
    } else if (step.kind === 'delete') {
      const states = await f.states(runId)
      const pk = recordOf(states, world, step.record)
      if (!pk || !(await exists(f, world, step.record, pk))) {
        return
      }
      const received = (await f.requests()).length
      for (const kind of [step.record, ...(CASCADES[step.record] ?? [])]) {
        if (recordOf(states, world, kind) && !world.deletedAt.has(kind)) {
          world.deletedAt.set(kind, received)
        }
      }
      await deleteCreated(f, step.record, pk)
    } else if (step.kind === 'delete_parent') {
      world.parentDeleted = true
      await f.fixture.fake.deleteOwnRecord('location', PARENT_LOCATION)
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

  /** A record a later create needs goes most often, since only that can put a write on nothing. */
  function deletion(random: Random): Event {
    if (random.chance(0.15)) {
      return { kind: 'delete_parent' }
    }
    const needed = ['create_part', 'create_part', 'manufacturer', 'create_location'] as const
    return {
      kind: 'delete',
      record: random.chance(0.6) ? random.pick(needed) : random.pick(CREATE_KINDS),
    }
  }

  function fault(random: Random): Event {
    const reads = ['mapping_unavailable', ...UNPROVING_PART_READS, ...UNPROVING_OWN_READS]
    return { kind: 'fault', value: random.pick(random.chance(0.75) ? reads : ['none', ...LOST]) }
  }

  function callEvent(random: Random, sending: CreateKind | undefined, world: World): Event | null {
    // After the last check and before the write: the gap no read can close.
    if (sending === world.focus.kind) {
      world.focused = true
      return world.focus.step
    }
    if (sending && random.chance(0.05)) {
      return { kind: 'fault', value: MISREAD[sending] }
    }
    // Mostly quiet until then, so that most sequences reach it.
    if (random.chance(world.focused ? 0.93 : 0.98)) {
      return null
    }
    if (random.chance(0.45)) {
      return deletion(random)
    }
    if (random.chance(0.5)) {
      return fault(random)
    }
    return { kind: random.pick(['cancel', 'stop', 'crash'] as const) }
  }

  function describeEvent(step: Event) {
    return step.kind === 'fault'
      ? `fault=${step.value}`
      : step.kind === 'delete'
        ? `delete=${step.record}`
        : step.kind
  }

  /**
   * Every create is sent at most once, and only after a read of each record it needs that InvenTree
   * answered while it still held that record.
   */
  async function assertSends(f: PartEffects, states: SupportedState[], world: World) {
    const requests = await f.requests()
    for (const kind of CREATE_KINDS) {
      const sends = requests.flatMap(({ method, path }, index) =>
        method === 'POST' && pathOf(path) === PATHS[kind] ? [index] : [],
      )
      assert.ok(sends.length <= 1, `${kind} is sent once`)
      const state = states.find((item) => world.keys.get(item.operationKey) === kind)!
      assert.ok(state.certainty !== 'confirmed' || sends.length === 1, `${kind} was sent`)
      const [sent] = sends
      if (sent === undefined) {
        continue
      }
      const earlier = requests.slice(0, sent)
      const lastWrite = earlier.findLastIndex(({ method, path }) => {
        return method === 'POST' && Object.values(PATHS).includes(pathOf(path))
      })
      for (const needed of NEEDS[kind]) {
        const pk = recordOf(states, world, needed)
        const read = earlier.findLastIndex(({ method, path }) => {
          return method === 'GET' && pathOf(path) === `${PATHS[needed]}${pk}/`
        })
        assert.ok(read > lastWrite, `${kind} reads its ${needed} before it is sent`)
        const deletedAt = world.deletedAt.get(needed)
        assert.ok(
          deletedAt === undefined || deletedAt > read,
          `${kind} is not sent once InvenTree has said its ${needed} is gone`,
        )
        if (kind === 'parameter' && deletedAt !== undefined && deletedAt <= sent) {
          world.reached.add('orphan')
        }
      }
    }
  }

  /**
   * The invariants after every step:
   * - the sends of `assertSends`;
   * - a create settles as `own_record_missing` only once InvenTree no longer holds its record, and
   *   keeps the PK;
   * - an effect is barred only once a record it needs is deleted, and is never offered again;
   * - a confirmed, settled or barred effect stays so;
   * - a run holds at most one unknown effect, which leaves it requiring recovery and, with one
   *   attributed record, offers its check.
   */
  async function invariants(f: PartEffects, runId: string, world: World) {
    const states = await f.states(runId)
    await assertSends(f, states, world)
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    const choices = offered(states, required)
    for (const state of states) {
      const kind = world.keys.get(state.operationKey)
      const now =
        state.conflict ??
        (state.targetDeleted ? 'barred' : undefined) ??
        (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      const before = world.final.get(state.operationKey)
      assert.ok(before === undefined || before === now, `${state.kind} stays ${before}`)
      if (now) {
        world.final.set(state.operationKey, now)
      }
      if (state.targetDeleted) {
        world.reached.add('barred')
        assert.ok(
          kind &&
            (NEEDS[kind].some((needed) => world.deletedAt.has(needed)) ||
              (world.parentDeleted && ['create_location', 'create_stock'].includes(kind))),
          `${state.kind} is barred only by a deleted record`,
        )
        assert.ok(!choices.some((choice) => choice.key === state.operationKey))
      }
      if (state.conflict === 'own_record_missing') {
        world.reached.add('own_record_missing')
        assert.ok(kind && state.certainty === 'none' && state.remotePks.length === 1)
        assert.ok(!(await exists(f, world, kind, state.remotePks[0])), `${kind} is still there`)
      }
      if (state.rejected && kind && NEEDS[kind].some((needed) => world.deletedAt.has(needed))) {
        world.reached.add('refused')
      }
    }
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    assert.strictEqual(required, unknowns.length === 1)
    const [unknown] = unknowns
    // A `/4` link has recoveries of its own, which its own sequence test covers.
    if (unknown && unknown.kind !== 'link_stock_barcode') {
      assert.strictEqual(
        choices.find((choice) => choice.key === unknown.operationKey)?.action,
        unknown.remotePks.length === 1 ? 'verify_effect' : undefined,
        'an attributed unknown is always offered its check',
      )
    }
    return states
  }

  function describeStates(states: SupportedState[]) {
    return states
      .map((state) => {
        const barred = state.targetDeleted ? '/barred' : ''
        return `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}${barred}`
      })
      .join(' ')
  }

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
        checkpoint: async (phase, request, intentId) => {
          let sending: CreateKind | undefined
          if (phase === 'intent_committed' && request === 'create') {
            const states = await f.states(runId)
            const own = states.find((state) => state.createIntentId === intentId)
            sending = own && world.keys.get(own.operationKey)
          }
          const step = callEvent(random, sending, world)
          if (step) {
            log.push(`  ${phase}/${request}: ${describeEvent(step)}`)
            await land(f, runId, step, world)
          }
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      log.push(`  stopped: ${(error as Error).message}`)
      interrupted = true
    }
    world.stopping = false
    await f.fixture.fake.fault('none')
    return interrupted
  }

  /**
   * Once faults and deletions stop, following what the run offers ends it: every effect is
   * confirmed, settled or barred. Only an unknown with no attributed record can hold it, after a
   * lost reply or InvenTree's refusal of a record that went after its last check (#1244).
   */
  async function drain(f: PartEffects, runId: string, world: World, log: string[]) {
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      const choices = offered(states, (await f.snapshot(runId)).state === 'recovery_required')
      const open = choices.find(({ key, action }) => {
        const state = states.find((item) => item.operationKey === key)!
        // A confirmed record whose last check could not read it holds back what needs it.
        return (
          action !== 'verify_effect' ||
          state.certainty === 'unknown' ||
          state.verification === 'unavailable'
        )
      })
      if (!open) {
        break
      }
      log.push(`drain: ${open.action} ${open.kind}`)
      await f.apply(runId, { recoveryIds: [await f.recover(runId, open.key, open.action)] })
      await invariants(f, runId, world)
    }
    let states = await invariants(f, runId, world)
    const moved = states.find(
      (state) => state.certainty === 'unknown' && state.remotePks.length === 1,
    )
    if (moved) {
      // TODO(#1328): a record InvenTree moved when its location went settles only once deleted.
      const kind = world.keys.get(moved.operationKey)
      assert.ok(
        kind === 'create_location'
          ? world.parentDeleted
          : kind === 'create_stock' && world.deletedAt.has('create_location'),
      )
      log.push(`drain: delete=${kind}`)
      await land(f, runId, { kind: 'delete', record: kind as CreateKind }, world)
      const check = await f.recover(runId, moved.operationKey, 'verify_effect')
      await f.apply(runId, { recoveryIds: [check] })
      states = await invariants(f, runId, world)
    }
    log.push(`drained -> ${(await f.snapshot(runId)).state} ${describeStates(states)}`)
    const unknown = states.find((state) => state.certainty === 'unknown')
    assert.ok(!unknown || unknown.remotePks.length === 0, 'an attributed unknown settles')
    assert.ok(
      unknown || !offered(states, false).some((choice) => choice.action === 'resume_effect'),
      'each resume offered is sent, settled or barred',
    )
    const refusal = await laterRun(f).then(
      () => null,
      (error: Error) => error.message,
    )
    log.push(`later round: ${refusal ?? 'accepted'}`)
    assert.strictEqual(refusal !== null, unknown !== undefined, 'only an unknown refuses it')
  }

  async function sequence(version: PartEffectsVersion, seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await partEffectsFixture(version)
    try {
      const made = await createdPartPlan(f, {
        files: 'none',
        companies: true,
        records: true,
        details: version === 5 ? STOCK_DETAILS : undefined,
      })
      const { runId } = await f.reserve(made.fields)
      const world: World = {
        keys: new Map<string, CreateKind>([
          [made.locationKey, 'create_location'],
          [made.companyKey, 'create_company'],
          [made.createKey, 'create_part'],
          [made.parameterKey, 'parameter'],
          [made.manufacturerKey, 'manufacturer'],
          [made.supplierKey, 'supplier'],
          [made.stockKey, 'create_stock'],
        ]),
        focus: FOCUSES[(seed - 1) % FOCUSES.length]!,
        focused: false,
        deletedAt: new Map(),
        parentDeleted: false,
        stopping: false,
        final: new Map(),
        reached: new Set(),
      }
      let interrupted = false
      for (let round = 0; round < ATTEMPTS; round += 1) {
        let recoveryIds: string[] = []
        if (round > 0) {
          const states = await f.states(runId)
          const required = (await f.snapshot(runId)).state === 'recovery_required'
          const choices = offered(states, required)
          if (!choices.length) {
            break
          }
          // The first resume is the one that can send; a later one waits for what it needs.
          const first = choices.find(({ action }) => action === 'resume_effect')
          const choice = first && random.chance(0.7) ? first : random.pick(choices)
          log.push(`attempt ${round}: ${choice.action} ${choice.kind}`)
          recoveryIds = [await f.recover(runId, choice.key, choice.action)]
          // Selected while the record was there, and dispatched after it went.
          if (random.chance(required ? 0.6 : 0.25)) {
            const unknown = world.keys.get(choice.key)
            const step: Event =
              required && unknown ? { kind: 'delete', record: unknown } : deletion(random)
            log.push(`  idle: ${describeEvent(step)}`)
            await land(f, runId, step, world)
          }
        }
        interrupted = await attempt(f, runId, recoveryIds, world, random, log)
        log.push(`  -> ${describeStates(await invariants(f, runId, world))}`)
      }
      if (interrupted) {
        // An interrupted attempt keeps its source reserved until the operator's next one ends.
        const required = (await f.snapshot(runId)).state === 'recovery_required'
        const [choice] = offered(await f.states(runId), required)
        const recoveryIds = choice ? [await f.recover(runId, choice.key, choice.action)] : []
        log.push(`next attempt: ${choice ? `${choice.action} ${choice.kind}` : 'nothing offered'}`)
        await f.apply(runId, { recoveryIds })
        await invariants(f, runId, world)
      }
      await drain(f, runId, world, log)
      await assertModelled(f, runId)
      if (process.env.CREATED_RECORD_TRACE) {
        console.log(
          `/${version} seed ${seed} reached ${[...world.reached].sort().join()}:\n${log.join('\n')}`,
        )
      }
      return world.reached
    } catch (error) {
      assert.fail(`/${version} seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  for (const version of [3, 4, 5] as const) {
    test(
      `seeded /${version} sequences send each create once, on records InvenTree still held at its last check`,
      { timeout: 900000 },
      async () => {
        const reached = new Set<string>()
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
          for (const outcome of await sequence(version, seed)) {
            reached.add(outcome)
          }
        }
        if (FIRST_SEED === 1 && SEEDS >= FOCUSES.length) {
          assert.deepEqual(
            REACHED.filter((outcome) => reached.has(outcome)),
            REACHED,
            'the default seeds reach every outcome',
          )
        }
      },
    )
  }
})
