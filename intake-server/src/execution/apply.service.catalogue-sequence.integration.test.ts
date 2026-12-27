import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import { isCatalogueCreateKind } from '#/execution/effects/catalogue-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { answerOffered, type GivenAnswer } from '#/execution/effects/create-answers.ts'
import { neverSent } from '#/execution/effects/state-rules.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import {
  draftReference,
  DRAFTED_SPEC,
  DRAFTS,
  EXISTING,
  SMALL,
  type CatalogueRecords,
} from '#test/support/catalogue-plan.ts'
import { catalogueRunFixture, draftedRun } from '#test/support/catalogue-run.ts'
import { generator } from '#test/support/continuation.ts'
import { answerEffect, type AnswerOptions } from '#test/support/create-answers.ts'
import type { InProcessApply } from '#test/support/in-process-apply.ts'
import { FIRST_PKS } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { id } from '#test/support/effects-run-plan.ts'
import type { FourthEffects } from '#test/support/fourth-effects.ts'
import { assertModelled, assertRefusalsSettled, laterRun } from '#test/support/part-effects.ts'

useSystemClock()

/**
 * Seeded `/5` runs that create a batch's catalogue records, then a Part and stock on them. Events
 * land between attempts and between any two calls an attempt makes.
 */
describe('catalogue-creates-sequence', () => {
  /** The records a run makes, in the order it makes them. */
  const RECORDS = [
    'memory',
    'eprom',
    'resistance',
    'resistanceLink',
    'acme',
    'createPart',
    'resistanceValue',
    'manufacturerPart',
    'supplierPart',
    'secondPart',
    'stock',
    'secondStock',
  ] as const
  type RecordName = (typeof RECORDS)[number]

  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'delete' | 'twin'; record: RecordName }
    // `stop` ends the attempt after the call it lands in.
    | { kind: 'rename'; record: Named; stop?: true }
    | { kind: 'cancel' | 'stop' | 'crash' }

  /** The records a run makes by name from a draft, and may name in what it makes next. */
  const NAMED = {
    memory: 'category',
    eprom: 'category',
    resistance: 'template',
    acme: 'company',
  } as const
  type Named = keyof typeof NAMED
  const isNamed = (name: RecordName): name is Named => Object.hasOwn(NAMED, name)

  const PATHS: Record<RecordName, string> = {
    memory: '/api/part/category/',
    eprom: '/api/part/category/',
    resistance: '/api/parameter/template/',
    resistanceLink: '/api/part/category/parameters/',
    acme: '/api/company/',
    createPart: '/api/part/',
    resistanceValue: '/api/parameter/',
    manufacturerPart: '/api/company/part/manufacturer/',
    supplierPart: '/api/company/part/',
    secondPart: '/api/part/',
    stock: '/api/stock/',
    secondStock: '/api/stock/',
  }
  /** What each create names, or a Part's plan does, and so must read before it is sent. */
  const NEEDS: Record<RecordName, readonly RecordName[]> = {
    memory: [],
    eprom: ['memory'],
    resistance: [],
    resistanceLink: ['eprom', 'resistance'],
    acme: [],
    createPart: ['eprom', 'resistance', 'resistanceLink', 'acme'],
    resistanceValue: ['resistance', 'createPart'],
    manufacturerPart: ['acme', 'createPart'],
    supplierPart: ['createPart', 'manufacturerPart'],
    secondPart: ['eprom'],
    stock: ['createPart'],
    secondStock: ['secondPart'],
  }
  /** What InvenTree deletes along with a record (`inventree-1.5.0-catalogue-delete.ts`). */
  const CASCADES: Partial<Record<RecordName, readonly RecordName[]>> = {
    eprom: ['resistanceLink'],
    resistance: ['resistanceLink', 'resistanceValue'],
    acme: ['manufacturerPart', 'supplierPart'],
    createPart: ['resistanceValue', 'manufacturerPart', 'supplierPart', 'stock'],
    manufacturerPart: ['supplierPart'],
    secondPart: ['secondStock'],
  }
  /** What InvenTree moves to a deleted category's parent, so that it no longer reads as planned. */
  const MOVES: Partial<Record<RecordName, readonly RecordName[]>> = {
    memory: ['eprom'],
    eprom: ['createPart', 'secondPart'],
  }
  const LOST: Partial<Record<RecordName, string>> = {
    memory: 'category_create_lost',
    eprom: 'category_create_lost',
    resistance: 'template_create_lost',
    resistanceLink: 'category_link_lost',
    acme: 'manufacturer_create_lost',
  }
  const MISREAD: Partial<Record<RecordName, string>> = {
    memory: 'category_malformed',
    eprom: 'category_malformed',
    resistance: 'template_malformed',
    resistanceLink: 'category_link_malformed',
    acme: 'maker_malformed',
  }

  const BARE = { parameters: [], manufacturer: null, supplier: null }
  const SECOND_PART = 'Second Part'
  /** Runs that hold every create between them, and one whose Parts share a new category. */
  const PLANS = {
    categories: { spec: { ...BARE, category: draftReference(DRAFTS.eprom) } },
    parameter: {
      spec: { supplier: null, manufacturer: null, parameters: [DRAFTED_SPEC.parameters[0]!] },
    },
    maker: { spec: { ...SMALL.acme.spec, supplier: DRAFTED_SPEC.supplier } },
    shared: { spec: { ...BARE, category: draftReference(DRAFTS.eprom) } },
  } satisfies Record<string, CatalogueRecords>
  type PlanName = keyof typeof PLANS
  const MADE: Record<PlanName, readonly RecordName[]> = {
    categories: ['memory', 'eprom', 'createPart', 'stock'],
    parameter: [
      'memory',
      'eprom',
      'resistance',
      'resistanceLink',
      'createPart',
      'resistanceValue',
      'stock',
    ],
    maker: ['acme', 'createPart', 'manufacturerPart', 'supplierPart', 'stock'],
    shared: ['memory', 'eprom', 'createPart', 'secondPart', 'stock', 'secondStock'],
  }

  interface Focus {
    plan: PlanName
    kind: RecordName
    step: Event
  }
  const wrong = (plan: PlanName, kind: RecordName, more: Event[] = []): Focus[] =>
    [
      { kind: 'fault' as const, value: MISREAD[kind]! },
      { kind: 'fault' as const, value: LOST[kind]! },
      { kind: 'twin' as const, record: kind },
      ...more,
    ].map((step) => ({ plan, kind, step }))
  const gone = (record: RecordName): Event => ({ kind: 'delete', record })
  /** Each write goes wrong in turn, by seed: its reply, a twin, or a record it names, just before it. */
  const FOCUSES: Focus[] = [
    ...wrong('categories', 'memory'),
    ...wrong('categories', 'eprom', [gone('memory')]),
    { plan: 'categories', kind: 'createPart', step: gone('eprom') },
    ...wrong('parameter', 'resistance'),
    ...wrong('parameter', 'resistanceLink', [gone('eprom'), gone('resistance')]),
    { plan: 'parameter', kind: 'resistanceValue', step: gone('resistance') },
    ...wrong('maker', 'acme'),
    { plan: 'maker', kind: 'manufacturerPart', step: gone('acme') },
    // Renamed, then checked: what still names it must not be offered.
    {
      plan: 'parameter',
      kind: 'createPart',
      step: { kind: 'rename', record: 'resistance', stop: true },
    },
    { plan: 'maker', kind: 'createPart', step: { kind: 'rename', record: 'acme', stop: true } },
    { plan: 'shared', kind: 'createPart', step: gone('eprom') },
    { plan: 'shared', kind: 'secondPart', step: { kind: 'stop' } },
  ]
  const REACHED = [
    'held',
    'own_record_missing',
    'barred',
    'refused',
    'twin',
    'lost',
    'named',
    'not_made',
    'kept',
    'ruled_out',
    'complete',
  ]

  const SEEDS = Number(process.env.CATALOGUE_SEQUENCE_SEEDS ?? FOCUSES.length)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.CATALOGUE_SEQUENCE_FIRST_SEED ?? 1)
  const ATTEMPTS = 6
  const DRAIN_ROUNDS = 24

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  /** What happened outside the journal, and what the journal may not go back on. */
  interface World {
    names: Map<string, RecordName>
    made: readonly RecordName[]
    focus: Focus
    focused: boolean
    /** How many requests InvenTree had received when it deleted each record. */
    deletedAt: Map<RecordName, number>
    twins: Set<RecordName>
    renamed: Set<RecordName>
    stopping: boolean
    final: Map<string, string>
    /** What the operator has said of each effect, as `kind` or `kind pk`. */
    said: Map<string, Set<string>>
    reached: Set<string>
  }

  const pathOf = (path: string) => path.split('?')[0]!
  const bodyOf = (record: { body: Buffer }) =>
    JSON.parse(record.body.toString('utf8')) as Record<string, unknown>
  const needsOf = (world: World, name: RecordName) =>
    NEEDS[name].filter((needed) => world.made.includes(needed))
  const everyNeed = (world: World, name: RecordName): RecordName[] =>
    needsOf(world, name).flatMap((needed) => [needed, ...everyNeed(world, needed)])

  const stateOf = (states: SupportedState[], world: World, name: RecordName) =>
    states.find((item) => world.names.get(item.operationKey) === name)!
  function pkOf(states: SupportedState[], world: World, name: RecordName) {
    const { remotePks } = stateOf(states, world, name)
    return remotePks.length === 1 ? remotePks[0]! : null
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const { recovery_action: action } = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      )
      return action ? [{ key: state.operationKey, action, state }] : []
    })
  }

  async function deleteRecord(f: FourthEffects, name: RecordName, pk: string) {
    const { fake } = f.fixture
    switch (name) {
      case 'memory':
      case 'eprom':
        return fake.deleteCatalogue('category', pk)
      case 'resistance':
        return fake.deleteCatalogue('template', pk)
      case 'resistanceLink':
        return fake.deleteCatalogue('link', pk)
      case 'acme':
        return fake.deleteCatalogue('company', pk)
      case 'createPart':
      case 'secondPart':
        return fake.deletePart(pk)
      case 'resistanceValue':
        return fake.deleteOwnRecord('parameter', pk)
      case 'manufacturerPart':
        return fake.deleteOwnRecord('manufacturer', pk)
      case 'supplierPart':
        return fake.deleteOwnRecord('supplier', pk)
      case 'stock':
      case 'secondStock':
        return fake.deleteItem(pk)
    }
  }

  /** Someone makes the same record in InvenTree, unless what it goes in isn't there yet. */
  async function makeTwin(
    f: FourthEffects,
    states: SupportedState[],
    world: World,
    name: RecordName,
  ) {
    const { fake } = f.fixture
    const pk = 5801 + RECORDS.indexOf(name)
    const parents = needsOf(world, name).map((needed) => Number(pkOf(states, world, needed)))
    const stands =
      parents.every(Boolean) && !needsOf(world, name).some((n) => world.deletedAt.has(n))
    if (world.twins.has(name) || pkOf(states, world, name) || !stands) {
      return
    }
    if (name === 'memory' || name === 'eprom') {
      const parent = name === 'memory' ? EXISTING.categories[0]!.pk : parents[0]!
      await fake.seedMatch({ categories: [{ pk, name: DRAFTS[name].spec.name, parent }] })
    } else if (name === 'resistance') {
      // A template's name is unique in any case.
      const upper = DRAFTS.resistance.spec.name.toUpperCase()
      await fake.seedCatalogue({ templates: [{ pk, name: upper }] })
    } else if (name === 'resistanceLink') {
      const [category, template] = parents as [number, number]
      await fake.seedMatch({ categoryParameters: [{ pk, category, template }] })
    } else if (name === 'acme') {
      const company = { pk, name: DRAFTS.acme.spec.name, is_manufacturer: false, is_supplier: true }
      await fake.seedCatalogue({ companies: [company] })
    } else {
      return
    }
    world.twins.add(name)
  }

  async function land(f: FourthEffects, runId: string, step: Event, world: World) {
    if (step.kind === 'fault') {
      await f.fixture.fake.fault(step.value)
    } else if (step.kind === 'twin') {
      await makeTwin(f, await f.states(runId), world, step.record)
    } else if (step.kind === 'delete') {
      const states = await f.states(runId)
      const pk = world.made.includes(step.record) && pkOf(states, world, step.record)
      if (!pk || world.deletedAt.has(step.record)) {
        return
      }
      const received = (await f.requests()).length
      for (const name of [step.record, ...(CASCADES[step.record] ?? [])]) {
        if (world.made.includes(name) && pkOf(states, world, name) && !world.deletedAt.has(name)) {
          world.deletedAt.set(name, received)
        }
      }
      await deleteRecord(f, step.record, pk)
    } else if (step.kind === 'rename') {
      const pk = world.made.includes(step.record) && pkOf(await f.states(runId), world, step.record)
      if (pk && !world.deletedAt.has(step.record)) {
        await f.fixture.fake.renameCatalogue(NAMED[step.record], pk, `Renamed ${step.record}`)
        world.renamed.add(step.record)
      }
      world.stopping ||= step.stop === true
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

  function anyEvent(random: Random, world: World): Event {
    if (random.chance(0.4)) {
      return gone(random.pick(world.made)!)
    }
    if (random.chance(0.15)) {
      return { kind: 'twin', record: random.pick(world.made)! }
    }
    if (random.chance(0.15)) {
      return { kind: 'rename', record: random.pick(world.made.filter(isNamed))! }
    }
    if (random.chance(0.5)) {
      const reads = ['mapping_unavailable', 'read_unavailable', 'part_read_unknown_route']
      const lost = Object.values(LOST)
      return { kind: 'fault', value: random.pick(random.chance(0.7) ? reads : ['none', ...lost])! }
    }
    return { kind: random.pick(['cancel', 'stop', 'crash'] as const)! }
  }

  function callEvent(random: Random, sending: RecordName | undefined, world: World): Event | null {
    // After the last check and before the write: the gap no read can close.
    if (sending === world.focus.kind && !world.focused) {
      world.focused = true
      return world.focus.step
    }
    // Mostly quiet until then, so that most sequences reach it.
    return random.chance(world.focused ? 0.94 : 0.985) ? null : anyEvent(random, world)
  }

  const describeEvent = (step: Event) =>
    'value' in step
      ? `fault=${step.value}`
      : 'record' in step
        ? `${step.kind}=${step.record}`
        : step.kind

  /** The creates InvenTree received for one record; two of a kind differ by name, or by Part. */
  function sendsOf(
    requests: Awaited<ReturnType<FourthEffects['requests']>>,
    states: SupportedState[],
    world: World,
    name: RecordName,
  ) {
    const own = (body: Record<string, unknown>) => {
      switch (name) {
        case 'memory':
        case 'eprom':
          return body.name === DRAFTS[name].spec.name
        case 'createPart':
        case 'secondPart':
          return (body.name === SECOND_PART) === (name === 'secondPart')
        case 'stock':
        case 'secondStock':
          return String(body.part) === pkOf(states, world, NEEDS[name][0]!)
        default:
          return true
      }
    }
    return requests.flatMap((sent, index) =>
      sent.method === 'POST' && pathOf(sent.path) === PATHS[name] && own(bodyOf(sent))
        ? [index]
        : [],
    )
  }

  /**
   * Every create is sent at most once, naming only confirmed records, each read since the last
   * write and while InvenTree still held it.
   */
  async function assertSends(f: FourthEffects, states: SupportedState[], world: World) {
    const requests = await f.requests()
    const written = (index: number) =>
      requests[index]!.method === 'POST' &&
      Object.values(PATHS).includes(pathOf(requests[index]!.path))
    for (const name of world.made) {
      const sends = sendsOf(requests, states, world, name)
      assert.ok(sends.length <= 1, `${name} is sent once`)
      const { certainty } = stateOf(states, world, name)
      assert.ok(certainty !== 'confirmed' || sends.length === 1, `${name} was sent`)
      const [sent] = sends
      if (sent === undefined) {
        continue
      }
      const lastWrite = requests.slice(0, sent).findLastIndex((_each, index) => written(index))
      for (const needed of needsOf(world, name)) {
        const { certainty: standing, remotePks } = stateOf(states, world, needed)
        assert.strictEqual(standing, 'confirmed', `${name} is sent once its ${needed} is proven`)
        const read = requests.slice(0, sent).findLastIndex(({ method, path }) => {
          return method === 'GET' && pathOf(path) === `${PATHS[needed]}${remotePks[0]}/`
        })
        assert.ok(read > lastWrite, `${name} reads its ${needed} before it is sent`)
        const deletedAt = world.deletedAt.get(needed)
        assert.ok(
          deletedAt === undefined || deletedAt > read,
          `${name} is not sent once InvenTree has said its ${needed} is gone`,
        )
      }
    }
  }

  /**
   * After every step:
   * - the sends of `assertSends`;
   * - a create settles as `own_record_missing` only once its record is deleted, and keeps the PK;
   * - an effect is barred only once a record it needs, or one that needs in turn, is deleted or
   *   settled, and is never offered again;
   * - a refused create made nothing, and rules out what needs it as one the operator says made
   *   nothing or keeps does;
   * - a record the write's reply didn't name, a create settled as never made and a record kept as
   *   found are each what the operator said;
   * - a create is not offered while a catalogue record it names was found changed;
   * - a confirmed, settled or barred effect stays so;
   * - a run holds at most one unknown effect, which leaves it requiring recovery. With one record
   *   attributed it offers a check, and without one it takes the operator's answer.
   */
  async function invariants(f: FourthEffects, runId: string, world: World) {
    const states = await f.states(runId)
    await assertSends(f, states, world)
    await assertRefusalsSettled(f, runId, states)
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    const choices = offered(states, required)
    for (const state of states) {
      const name = world.names.get(state.operationKey)
      const now =
        state.conflict ??
        (neverSent(state) ? 'barred' : undefined) ??
        (state.rejected ? 'refused' : undefined) ??
        (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      const before = world.final.get(state.operationKey)
      assert.ok(before === undefined || before === now, `${state.kind} stays ${before}`)
      if (now) {
        world.final.set(state.operationKey, now)
      }
      const changed =
        name &&
        needsOf(world, name).some((needed) => {
          const { kind, verification } = stateOf(states, world, needed)
          return isCatalogueCreateKind(kind) && verification === 'missing_or_changed'
        })
      if (changed && state.certainty === 'none') {
        world.reached.add('held')
        assert.ok(!choices.some((choice) => choice.key === state.operationKey), `${name} is held`)
      }
      if (state.targetDeleted) {
        world.reached.add('barred')
        assert.ok(!choices.some((choice) => choice.key === state.operationKey))
        assert.ok(
          everyNeed(world, name ?? 'stock').some((needed) => world.deletedAt.has(needed)) || !name,
          `${name} is barred only by a deleted record`,
        )
      }
      if (state.conflict === 'own_record_missing') {
        world.reached.add('own_record_missing')
        assert.ok(name && world.deletedAt.has(name) && state.remotePks.length === 1, name)
      }
      assertSaid(state, world)
      if (state.ruledOutBy) {
        world.reached.add('ruled_out')
        assert.ok(!choices.some((choice) => choice.key === state.operationKey))
        const without = (needed: RecordName) => {
          const { rejected, conflict } = stateOf(states, world, needed)
          return rejected || conflict === 'create_not_made' || conflict === 'record_kept_as_found'
        }
        assert.ok(
          !name || everyNeed(world, name).some(without),
          `${name} is ruled out only by a create that left no record to use`,
        )
      }
      if (state.rejected && name) {
        assert.deepEqual([state.certainty, state.remotePks], ['none', []])
        const twin = world.twins.has(name)
        const missing = needsOf(world, name).some((needed) => world.deletedAt.has(needed))
        assert.ok(twin || missing, `${name} was refused for a reason`)
        world.reached.add(twin ? 'twin' : 'refused')
      } else if (state.certainty === 'unknown' && !state.remotePks.length) {
        world.reached.add('lost')
      }
    }
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    assert.strictEqual(required, unknowns.length === 1)
    const [unknown] = unknowns
    if (unknown && unknown.kind !== 'link_stock_barcode') {
      assert.strictEqual(
        choices.find((choice) => choice.key === unknown.operationKey)?.action,
        unknown.remotePks.length === 1 ? 'verify_effect' : undefined,
        'only an attributed unknown is offered its check',
      )
      assert.strictEqual(
        answerOffered(unknown, 'name_record', new Date()),
        unknown.remotePks.length === 0,
        'any other takes the operator’s answer',
      )
    }
    return states
  }

  /** An outcome the operator's answer makes is one they gave. */
  function assertSaid(state: SupportedState, world: World) {
    const said = world.said.get(state.operationKey)
    const [pk] = state.remotePks
    if (state.conflict === 'create_not_made') {
      assert.ok(said?.has('settle_not_made'), 'the operator said nothing was made')
      world.reached.add('not_made')
    } else if (state.conflict === 'record_kept_as_found') {
      assert.ok(said?.has(`keep_as_found ${pk}`), 'the operator kept that record')
      world.reached.add('kept')
    } else if (state.certainty === 'confirmed' && said?.has(`name_record ${pk}`)) {
      world.reached.add('named')
    }
  }

  const TABLES: Partial<Record<RecordName, string>> = {
    memory: 'fake_match_category',
    eprom: 'fake_match_category',
    resistance: 'fake_template',
    resistanceLink: 'fake_match_category_parameter',
    acme: 'fake_company',
  }

  /** The newest record InvenTree gave a PK itself, which a lost create's is unless it was deleted. */
  async function newestMade(f: FourthEffects, states: SupportedState[], name: RecordName) {
    const table = TABLES[name]
    if (!table) {
      return null
    }
    const { rows } = await f.fixture.db.pool.query<{ pk: string }>(
      `SELECT pk::text FROM ${table} WHERE pk >= $1 ORDER BY pk DESC LIMIT 1`,
      [FIRST_PKS.catalogue],
    )
    const pk = rows[0]?.pk
    return pk && !states.some((state) => state.remotePks.includes(pk)) ? pk : null
  }

  /** What the operator can say of the unknown effect now, or null when it has a check to run. */
  async function answerFor(
    f: FourthEffects,
    states: SupportedState[],
    world: World,
    random: Random,
  ): Promise<{ key: string; answer: GivenAnswer } | null> {
    const unknown = states.find((state) => state.certainty === 'unknown')
    const name = unknown && world.names.get(unknown.operationKey)
    if (!unknown?.answerFacts || !name) {
      return null
    }
    const key = unknown.operationKey
    const { check } = unknown.answerFacts
    if (check?.found === 'differs') {
      return { key, answer: { kind: 'keep_as_found', remotePk: check.remotePk } }
    }
    if (unknown.remotePks.length) {
      return null
    }
    const pk = check ? null : await newestMade(f, states, name)
    return pk && random.chance(0.7)
      ? { key, answer: { kind: 'name_record', remotePk: pk } }
      : { key, answer: { kind: 'settle_not_made', shownPks: [] } }
  }

  /** Notes what the operator says, then applies it. */
  function give(
    f: FourthEffects,
    runId: string,
    { key, answer }: { key: string; answer: GivenAnswer },
    world: World,
    options: AnswerOptions = {},
  ) {
    const said =
      answer.kind === 'settle_not_made' ? answer.kind : `${answer.kind} ${answer.remotePk}`
    world.said.set(key, new Set([...(world.said.get(key) ?? []), said]))
    return answerEffect(f, runId, key, answer, options)
  }

  const describeStates = (states: SupportedState[]) =>
    states
      .map((state) => {
        const barred = state.targetDeleted ? '/barred' : ''
        return `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}${barred}`
      })
      .join(' ')

  async function attempt(
    f: FourthEffects,
    dispatch: (options: InProcessApply) => Promise<unknown>,
    runId: string,
    world: World,
    random: Random,
    log: string[],
  ) {
    world.stopping = false
    try {
      await dispatch({
        stopped: () => world.stopping,
        checkpoint: async (phase, request, intentId) => {
          let sending: RecordName | undefined
          if (phase === 'intent_committed' && request === 'create') {
            const own = (await f.states(runId)).find((state) => state.createIntentId === intentId)
            sending = own && world.names.get(own.operationKey)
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
    }
    world.stopping = false
    await f.fixture.fake.fault('none')
  }

  /**
   * Once events stop, following what the run offers and answering for what is left unknown ends it:
   * every effect is confirmed, settled or barred. A confirmed record InvenTree moved when its
   * category went, or someone renamed, still holds whatever needs it until it is put back.
   */
  async function drain(
    f: FourthEffects,
    runId: string,
    world: World,
    random: Random,
    log: string[],
  ) {
    const tried = new Set<string>()
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      const choices = offered(states, (await f.snapshot(runId)).state === 'recovery_required')
      const facts = describeStates(states)
      const open = choices.find(({ key, action, state }) => {
        const useful =
          action !== 'verify_effect' ||
          state.certainty === 'unknown' ||
          ![null, 'matches'].includes(state.verification)
        return useful && !tried.has(`${key} ${action} ${facts}`)
      })
      if (open) {
        tried.add(`${open.key} ${open.action} ${facts}`)
        log.push(`drain: ${open.action} ${world.names.get(open.key)}`)
        await f.apply(runId, { recoveryIds: [await f.recover(runId, open.key, open.action)] })
      } else {
        const said = await answerFor(f, states, world, random)
        if (!said) {
          break
        }
        log.push(`drain: ${JSON.stringify(said.answer)} ${world.names.get(said.key)}`)
        await give(f, runId, said, world)
      }
      await invariants(f, runId, world)
    }
    const states = await invariants(f, runId, world)
    const moved = Object.entries(MOVES).flatMap(([from, to]) =>
      world.deletedAt.has(from as RecordName) ? to : [],
    )
    log.push(`drained -> ${(await f.snapshot(runId)).state} ${describeStates(states)}`)
    assert.ok(!states.some((state) => state.certainty === 'unknown'), 'every unknown settles')
    const waiting = offered(states, false).filter((choice) => choice.action === 'resume_effect')
    for (const { key } of waiting) {
      const name = world.names.get(key)
      // Stock reads its Part, which may have moved; every other hold is known before it is offered.
      assert.ok(
        name && needsOf(world, name).some((needed) => moved.includes(needed)),
        `${name ?? key} is offered, so it is sent, settled or barred`,
      )
    }
    if (states.every((state) => state.certainty === 'confirmed')) {
      world.reached.add('complete')
    }
    if (world.made.includes('secondStock')) {
      return
    }
    await laterRun(f)
  }

  /** The run a plan reserves; in `shared`, both lots' Parts go in the one new category. */
  async function plannedRun(f: FourthEffects, plan: PlanName) {
    const first = await draftedRun(f, PLANS[plan])
    const own = { ...first.keys, secondPart: '', secondStock: '' }
    if (plan !== 'shared') {
      return { fields: first.fields, keys: own }
    }
    const records = {
      spec: { ...PLANS.shared.spec, name: SECOND_PART },
      subjectId: id(402),
    }
    const second = await draftedRun(f, records, 'b')
    return {
      fields: {
        ...first.fields,
        parts: [...first.fields.parts, ...second.fields.parts],
        operations: [...first.fields.operations, ...second.fields.operations],
      },
      keys: { ...own, secondPart: second.keys.createPart, secondStock: second.keys.stock },
    }
  }

  async function sequence(seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await catalogueRunFixture()
    try {
      const focus = FOCUSES[(seed - 1) % FOCUSES.length]!
      const { fields, keys } = await plannedRun(f, focus.plan)
      const { runId } = await f.reserve(fields)
      const world: World = {
        names: new Map(MADE[focus.plan].map((name) => [keys[name], name])),
        made: MADE[focus.plan],
        focus,
        focused: false,
        deletedAt: new Map(),
        twins: new Set(),
        renamed: new Set(),
        stopping: false,
        final: new Map(),
        said: new Map(),
        reached: new Set(),
      }
      log.push(`focus: ${focus.kind} ${describeEvent(focus.step)}`)
      for (let round = 0; round < ATTEMPTS; round += 1) {
        const states = await f.states(runId)
        const required = (await f.snapshot(runId)).state === 'recovery_required'
        const unknown = states.find((state) => state.certainty === 'unknown')
        const unknownName = unknown && world.names.get(unknown.operationKey)
        // Selected while the record was there, and dispatched after it went.
        const idle = async () => {
          if (random.chance(unknownName ? 0.4 : 0.1)) {
            const step = unknownName ? gone(unknownName) : anyEvent(random, world)
            log.push(`  idle: ${describeEvent(step)}`)
            if (step.kind !== 'crash') {
              await land(f, runId, step, world)
            }
          }
        }
        const said = random.chance(0.6) ? await answerFor(f, states, world, random) : null
        const choices = offered(states, required)
        if (round === 0) {
          await attempt(f, (options) => f.apply(runId, options), runId, world, random, log)
        } else if (said) {
          log.push(`attempt ${round}: ${JSON.stringify(said.answer)} ${unknownName}`)
          const answered = (options: InProcessApply) =>
            give(f, runId, said, world, { ...options, selected: idle })
          await attempt(f, answered, runId, world, random, log)
        } else if (choices.length) {
          const first = choices.find(({ action }) => action === 'resume_effect')
          const renamed = choices.find(
            ({ key, action, state }) =>
              action === 'verify_effect' &&
              world.renamed.has(world.names.get(key)!) &&
              state.verification !== 'missing_or_changed',
          )
          const next = renamed ?? first
          const choice = next && random.chance(0.8) ? next : random.pick(choices)!
          log.push(`attempt ${round}: ${choice.action} ${world.names.get(choice.key)}`)
          const recoveryIds = [await f.recover(runId, choice.key, choice.action)]
          await idle()
          const chosen = (options: InProcessApply) => f.apply(runId, { ...options, recoveryIds })
          await attempt(f, chosen, runId, world, random, log)
        } else {
          break
        }
        log.push(`  -> ${describeStates(await invariants(f, runId, world))}`)
      }
      // An interrupted attempt keeps its source reserved until the operator's next one ends.
      const required = (await f.snapshot(runId)).state === 'recovery_required'
      const [choice] = offered(await f.states(runId), required)
      const last = choice ? [await f.recover(runId, choice.key, choice.action)] : []
      await f.apply(runId, { recoveryIds: last }).catch((error: Error) => {
        // Nothing was left to do: a settled run no longer owns its source.
        assert.strictEqual(error.message, 'source_not_owned')
      })
      await drain(f, runId, world, random, log)
      await assertModelled(f, runId)
      if (process.env.CATALOGUE_SEQUENCE_TRACE) {
        console.log(`seed ${seed} reached ${[...world.reached].sort().join()}:\n${log.join('\n')}`)
      }
      return world.reached
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  test(
    'seeded sequences send each catalogue create once, and nothing on one that isn’t proven',
    { timeout: 900000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        for (const outcome of await sequence(seed)) {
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
})
