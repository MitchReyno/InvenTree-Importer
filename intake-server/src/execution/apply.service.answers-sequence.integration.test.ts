import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test } from 'vitest'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { generator } from '#test/support/continuation.ts'
import { answerEffect, type AnswerOptions } from '#test/support/create-answers.ts'
import { fifthEffectsFixture, type FourthEffects } from '#test/support/fourth-effects.ts'
import { assertModelled, assertRefusalsSettled } from '#test/support/part-effects.ts'

useSystemClock()

/**
 * Two equal stock lines whose creates go wrong, someone else working in the same InvenTree, and an
 * operator who answers for what is left unknown, not always truly.
 */
describe('answers-sequence', () => {
  /** What can land between any two calls an attempt makes, and between attempts. */
  type Event =
    | { kind: 'fault'; value: string }
    /** Someone adds an item: one equal to what the lines send, now or days ago, or another. */
    | { kind: 'equal' | 'equal_old' | 'other' }
    /** What happens to the item a create really made; `land` is one stored long after its send. */
    | { kind: 'delete_made' | 'change_made' | 'land_made' }
    /** Someone deletes the lines' Part with its stock, or gives it a default location. */
    | { kind: 'delete_part' | 'default_location' }
    | { kind: 'cancel' | 'stop' | 'crash' }

  const PART = '144'
  const QUANTITY = '17'
  /** What the lines ask for, unless their run gives no location. */
  const LOCATION = '43'
  const DEFAULT_LOCATION = '55'
  const DAYS_AGO = 3 * 24 * 60 * 60_000

  /** How the focused create goes wrong; each seed takes the next. */
  const FOCUSES = [
    /** The item is made and its reply lost. */
    'lost',
    /** As `lost`, but nothing is there to be found, now or ever. */
    'never_landed',
    /** As `never_landed`, until the item lands during some later call. */
    'lands_late',
    'crash_before_send',
    'crash_after_send',
    /** The reply names the item and nothing else. */
    'malformed',
  ] as const
  type Focus = (typeof FOCUSES)[number]
  const LINES = ['a', 'b'] as const
  type Line = (typeof LINES)[number]

  const REACHED = [
    'named',
    'not_made',
    'contradicted',
    'ruled_out',
    'kept',
    'taken',
    'older',
    'differs',
    'too_early',
    'landed_late',
    'part_deleted',
    'default_location',
    'complete',
  ]
  // CI's count is two passes over the focuses, which reach every outcome. Deep runs ten times it.
  const PROFILE_SEEDS = runs('intake/answers-sequence')
  const SEEDS = Number(process.env.ANSWER_SEQUENCE_SEEDS ?? PROFILE_SEEDS)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.ANSWER_SEQUENCE_FIRST_SEED ?? 1)
  const ATTEMPTS = 8
  const DRAIN_ROUNDS = 20

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  interface World {
    lines: Map<string, Line>
    /** Where both lines ask for their stock, or null for nowhere. */
    location: string | null
    /** Where InvenTree puts an item sent with no location. */
    defaultLocation: string | null
    partDeleted: boolean
    focus: Focus
    focused: boolean
    /** The items the creates really made, by line, whatever the journal knows. */
    made: Map<Line, string>
    /** A send InvenTree has not stored yet. */
    pending: Line | null
    old: Set<string>
    /** The answers given, and the equal items standing when nothing was last said to be made. */
    named: Map<Line, Set<string>>
    kept: Map<Line, Set<string>>
    ruledOut: Map<Line, Set<string>>
    denied: Map<Line, string[]>
    final: Map<string, string>
    stopping: boolean
    reached: Set<string>
  }
  type Item = Awaited<ReturnType<FourthEffects['fixture']['fake']['items']>>[number]

  /** A line that asks for no location takes an item anywhere, since its Part's default may apply. */
  const isEqual = (item: Item, { location }: World) =>
    item.part === PART &&
    (location === null || item.location === location) &&
    item.quantity === QUANTITY
  const of = (sets: Map<Line, Set<string>>, line: Line) => sets.get(line) ?? new Set<string>()
  function keep(sets: Map<Line, Set<string>>, line: Line, pks: readonly string[]) {
    sets.set(line, new Set([...of(sets, line), ...pks]))
  }

  async function madeStands(f: FourthEffects, world: World, line: Line) {
    const pk = world.made.get(line)
    return (await f.fixture.fake.items()).some((item) => item.pk === pk)
  }

  /** The line whose item an event is about: the unknown one, or any that made one. */
  async function madeLine(f: FourthEffects, runId: string, world: World) {
    const unknown = (await f.states(runId)).find(
      (state) => state.certainty === 'unknown' && world.lines.has(state.operationKey),
    )
    const line = unknown ? world.lines.get(unknown.operationKey)! : [...world.made.keys()][0]
    return line && (await madeStands(f, world, line)) ? line : null
  }

  /** The events that add an item. */
  const ADDS: ReadonlySet<Event['kind']> = new Set(['equal', 'equal_old', 'other', 'land_made'])

  async function land(f: FourthEffects, runId: string, step: Event, world: World) {
    const { fake } = f.fixture
    const placed = world.location ?? world.defaultLocation
    const equal = { part: PART, location: placed, quantity: QUANTITY }
    // InvenTree holds no stock of a Part it doesn't have.
    if (world.partDeleted && ADDS.has(step.kind)) {
      world.pending = null
      return
    }
    switch (step.kind) {
      case 'fault':
        return fake.fault(step.value)
      case 'equal':
        await fake.addItem(equal)
        return
      case 'equal_old':
        world.old.add(await fake.addItem({ ...equal, created: new Date(Date.now() - DAYS_AGO) }))
        return
      case 'other':
        await fake.addItem({ ...equal, quantity: '5' })
        return
      case 'delete_made': {
        const line = await madeLine(f, runId, world)
        return line ? fake.deleteItem(world.made.get(line)!) : undefined
      }
      case 'change_made': {
        const line = await madeLine(f, runId, world)
        return line ? fake.takeFromItem(world.made.get(line)!) : undefined
      }
      case 'land_made':
        if (world.pending) {
          world.made.set(world.pending, await fake.addItem(equal))
          world.pending = null
          world.reached.add('landed_late')
        }
        return
      case 'delete_part':
        world.partDeleted = true
        return fake.deletePart(PART)
      case 'default_location':
        world.defaultLocation = DEFAULT_LOCATION
        return fake.setDefaultLocation(PART, DEFAULT_LOCATION)
      case 'stop':
        world.stopping = true
        return
      case 'cancel':
        await transaction(f.fixture.db.pool, (client) =>
          cancelRun(client, runId, f.fixture.identity.actor),
        ).catch(() => undefined)
        return
      case 'crash':
        throw new Crash('crash')
    }
  }

  function anyEvent(random: Random, world: World): Event {
    if (world.pending && random.chance(0.5)) {
      return { kind: 'land_made' }
    }
    if (random.chance(0.1)) {
      return { kind: random.chance(0.5) ? 'delete_part' : 'default_location' }
    }
    if (random.chance(0.6)) {
      const kinds = ['equal', 'equal_old', 'other', 'delete_made', 'change_made'] as const
      return { kind: random.pick(kinds)! }
    }
    if (random.chance(0.5)) {
      return { kind: 'fault', value: random.pick(['read_unavailable', 'none'])! }
    }
    return { kind: random.pick(['cancel', 'stop', 'crash'] as const)! }
  }

  const describeEvent = (step: Event) => ('value' in step ? `fault=${step.value}` : step.kind)

  /** Notes what a create really made, and does to the focused one's item what its focus says. */
  async function received(f: FourthEffects, line: Line, focused: Line, world: World) {
    const known = new Set(world.made.values())
    const { rows } = await f.fixture.db.pool.query<{ pk: string }>(
      'SELECT pk::text FROM fake_stock WHERE request_id IS NOT NULL ORDER BY pk',
    )
    const made = rows.find(({ pk }) => !known.has(pk))
    if (made) {
      world.made.set(line, made.pk)
    }
    if (world.focused || line !== focused) {
      return
    }
    world.focused = true
    await f.fixture.fake.fault('none')
    if (made && (world.focus === 'never_landed' || world.focus === 'lands_late')) {
      await f.fixture.fake.deleteItem(made.pk)
      world.pending = world.focus === 'lands_late' ? line : null
    }
    if (world.focus === 'crash_after_send') {
      throw new Crash('crash')
    }
  }

  const FOCUS_FAULTS: Partial<Record<Focus, string>> = {
    lost: 'drop_response',
    never_landed: 'drop_response',
    lands_late: 'drop_response',
    malformed: 'malformed',
  }

  async function sendingLine(f: FourthEffects, runId: string, world: World, intentId?: string) {
    const own = (await f.states(runId)).find((state) => state.createIntentId === intentId)
    return own && world.lines.get(own.operationKey)
  }

  /** The checkpoint of one attempt: the focus at the focused create, then events by chance. */
  function events(
    f: FourthEffects,
    runId: string,
    world: World,
    random: Random,
    focused: Line,
    log: string[],
  ) {
    return async (phase: string, request: string, intentId?: string) => {
      const line = request === 'create' ? await sendingLine(f, runId, world, intentId) : undefined
      if (line && phase === 'response_received') {
        await received(f, line, focused, world)
      }
      if (line === focused && phase === 'intent_committed' && !world.focused) {
        const fault = FOCUS_FAULTS[world.focus]
        if (fault) {
          await f.fixture.fake.fault(fault)
        }
        if (world.focus === 'crash_before_send') {
          world.focused = true
          throw new Crash('crash')
        }
        return
      }
      if (random.chance(world.focused ? 0.9 : 0.98)) {
        return
      }
      const step = anyEvent(random, world)
      log.push(`  ${phase}/${request}: ${describeEvent(step)}`)
      await land(f, runId, step, world)
    }
  }

  async function posts(f: FourthEffects) {
    return (await f.requests('POST', '/api/stock/')).length
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.map((state) => ({
      state,
      result: supportedEffectResultState(state, { inactive: true, recoveryRequired }, states),
    }))
  }

  /**
   * After every step:
   * - each line's create is sent at most once;
   * - no two lines have the same item;
   * - an item its create's reply didn't name is a line's only when the operator named it, and never
   *   one proven older than the send;
   * - "nothing was made" settles only when the operator said so, past every equal item that stood
   *   throughout and that they weren't shown;
   * - a record is kept as found only when the operator said so of that record;
   * - what is confirmed or settled stays so;
   * - an unknown create always has something the operator can do;
   * - a write InvenTree refused is over (`assertRefusalsSettled`).
   */
  async function invariants(f: FourthEffects, runId: string, world: World) {
    const states = await f.states(runId)
    await assertRefusalsSettled(f, runId, states)
    const lines = states.filter((state) => world.lines.has(state.operationKey))
    assert.isAtMost(await posts(f), lines.filter((state) => state.createIntentId).length)
    const items = lines.flatMap((state) => state.remotePks)
    assert.lengthOf(new Set(items), items.length, 'no item is two lines’')
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    for (const { state, result } of offered(lines, required)) {
      const line = world.lines.get(state.operationKey)!
      const now = state.conflict ?? (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      const before = world.final.get(state.operationKey)
      assert.ok(before === undefined || before === now, `line ${line} stays ${before}`)
      if (now && !before) {
        world.final.set(state.operationKey, now)
        await assertSettled(f, states, state, world)
      }
      if (state.certainty === 'unknown') {
        const answers = result.effect_answers
        assert.ok(answers, `line ${line} has answers`)
        assert.strictEqual(answers.lost !== null, state.remotePks.length === 0)
        assert.ok(answers.lost || result.recovery_action === 'verify_effect')
        if (answers.lost?.matching_stock.length) {
          world.reached.add('contradicted')
        }
        if (answers.check?.found === 'older' || answers.check?.found === 'differs') {
          world.reached.add(answers.check.found)
        }
      }
    }
    return states
  }

  /** The equal items the operator's "nothing was made" had to be about, by what stands now. */
  async function contradicting(
    f: FourthEffects,
    states: SupportedState[],
    line: Line,
    world: World,
  ) {
    const standing = new Set(
      (await f.fixture.fake.items()).filter((item) => isEqual(item, world)).map((item) => item.pk),
    )
    const others = new Set(
      states.flatMap((state) =>
        world.lines.has(state.operationKey) && world.lines.get(state.operationKey) !== line
          ? state.remotePks
          : [],
      ),
    )
    const excused = (pk: string) =>
      world.old.has(pk) || others.has(pk) || of(world.ruledOut, line).has(pk)
    return (world.denied.get(line) ?? []).filter((pk) => standing.has(pk) && !excused(pk))
  }

  async function assertSettled(
    f: FourthEffects,
    states: SupportedState[],
    state: SupportedState,
    world: World,
  ) {
    const line = world.lines.get(state.operationKey)!
    const [pk] = state.remotePks
    if (state.conflict === 'create_not_made') {
      assert.ok(world.denied.has(line), 'the operator said nothing was made')
      assert.deepEqual(await contradicting(f, states, line, world), [])
      world.reached.add(of(world.ruledOut, line).size ? 'ruled_out' : 'not_made')
      if (world.partDeleted) {
        world.reached.add('part_deleted')
      }
    } else if (state.conflict === 'record_kept_as_found') {
      assert.ok(of(world.kept, line).has(pk!), 'the operator kept this item')
      world.reached.add('kept')
    } else if (state.certainty === 'confirmed' && of(world.named, line).has(pk!)) {
      assert.ok(!world.old.has(pk!), 'an older item is no create’s')
      world.reached.add('named')
    } else if (state.certainty === 'confirmed') {
      assert.strictEqual(pk, world.made.get(line), 'only its reply names it')
    }
    if (state.certainty === 'confirmed' && world.location === null) {
      const item = (await f.fixture.fake.items()).find((held) => held.pk === pk)
      if (item?.location === DEFAULT_LOCATION) {
        world.reached.add('default_location')
      }
    }
  }

  /** What an operator who knows what happened says, or null when a check comes first. */
  async function trueAnswer(
    f: FourthEffects,
    states: SupportedState[],
    state: SupportedState,
    world: World,
  ): Promise<GivenAnswer | null> {
    const line = world.lines.get(state.operationKey)!
    const facts = state.answerFacts!
    const made = world.made.get(line)
    const isTheirs = states.some((other) => other !== state && other.remotePks.includes(made ?? ''))
    if (facts.check?.found === 'differs' && facts.check.remotePk === made) {
      return { kind: 'keep_as_found', remotePk: made }
    }
    if (state.remotePks.length) {
      return null
    }
    return made && !isTheirs && (await madeStands(f, world, line))
      ? { kind: 'name_record', remotePk: made }
      : { kind: 'settle_not_made', shownPks: facts.matchingStock.map((item) => item.pk) }
  }

  async function anyAnswer(
    f: FourthEffects,
    state: SupportedState,
    random: Random,
  ): Promise<GivenAnswer | null> {
    const { check, matchingStock } = state.answerFacts!
    if (check?.found === 'differs' && random.chance(0.5)) {
      return { kind: 'keep_as_found', remotePk: check.remotePk }
    }
    const items = await f.fixture.fake.items()
    if (state.remotePks.length) {
      return null
    }
    return items.length && random.chance(0.6)
      ? { kind: 'name_record', remotePk: random.pick(items)!.pk }
      : { kind: 'settle_not_made', shownPks: matchingStock.map((item) => item.pk) }
  }

  /** Gives an answer, noting what it says. It sends no write, whatever lands meanwhile. */
  async function give(
    f: FourthEffects,
    runId: string,
    state: SupportedState,
    answer: GivenAnswer,
    world: World,
    during: Pick<AnswerOptions, 'checkpoint' | 'selected'> = {},
  ) {
    const line = world.lines.get(state.operationKey)!
    if (answer.kind === 'settle_not_made') {
      const early = await f.recover(runId, state.operationKey, answer).then(
        () => null,
        (error: Error) => error.message,
      )
      assert.strictEqual(early, 'effect_answer_not_offered')
      world.reached.add('too_early')
      keep(world.ruledOut, line, answer.shownPks)
      const equal = (await f.fixture.fake.items()).filter((item) => isEqual(item, world))
      world.denied.set(
        line,
        equal.map((item) => item.pk),
      )
    } else {
      keep(answer.kind === 'name_record' ? world.named : world.kept, line, [answer.remotePk])
    }
    const sent = await posts(f)
    try {
      await answerEffect(f, runId, state.operationKey, answer, {
        stopped: () => world.stopping,
        ...during,
      })
    } finally {
      assert.strictEqual(await posts(f), sent, 'an answer sends nothing')
    }
  }

  const describeStates = (states: SupportedState[]) =>
    states
      .map(({ kind, certainty, remotePks, verification, conflict, answerFacts }) =>
        [kind, certainty, remotePks, verification, conflict, answerFacts?.check?.found].join('/'),
      )
      .join(' ')

  /** Runs one attempt, whose crash or refusal is part of the sequence. */
  async function attempt(
    f: FourthEffects,
    world: World,
    log: string[],
    work: () => Promise<unknown>,
  ) {
    world.stopping = false
    try {
      await work()
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      const { message } = error as Error
      log.push(`  stopped: ${message}`)
      if (message === 'record_already_attributed') {
        world.reached.add('taken')
      }
    }
    world.stopping = false
    await f.fixture.fake.fault('none')
  }

  const unknownLine = (states: SupportedState[], world: World) =>
    states.find((state) => state.certainty === 'unknown' && world.lines.has(state.operationKey))

  /** The one recovery to select next besides an answer, or none. */
  async function nextRecovery(f: FourthEffects, runId: string, states: SupportedState[]) {
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    const choices = offered(states, required).flatMap(({ state, result }) => {
      const { recovery_action: action } = result
      const useful = action !== 'verify_effect' || state.certainty === 'unknown'
      return action && useful ? [{ key: state.operationKey, kind: state.kind, action }] : []
    })
    return choices[0]
  }

  /** Once events stop, an operator who answers truly ends the run whatever came before. */
  async function drain(f: FourthEffects, runId: string, world: World, log: string[]) {
    world.focused = true
    const checkpoint = async (phase: string, request: string, intentId?: string) => {
      const sent = phase === 'response_received' && request === 'create'
      const line = sent && (await sendingLine(f, runId, world, intentId))
      if (line) {
        await received(f, line, line, world)
      }
    }
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await invariants(f, runId, world)
      const unknown = unknownLine(states, world)
      const answer = unknown && (await trueAnswer(f, states, unknown, world))
      if (unknown && answer) {
        log.push(`drain: ${JSON.stringify(answer)}`)
        await give(f, runId, unknown, answer, world)
        continue
      }
      const next = await nextRecovery(f, runId, states)
      if (!next) {
        break
      }
      log.push(`drain: ${next.action} ${next.kind}`)
      const recoveryIds = [await f.recover(runId, next.key, next.action)]
      await f.apply(runId, { recoveryIds, checkpoint })
    }
    const states = await invariants(f, runId, world)
    log.push(`drained -> ${describeStates(states)}`)
    assert.ok(!(await nextRecovery(f, runId, states)), 'nothing is left to do')
    assert.notStrictEqual((await f.snapshot(runId)).state, 'recovery_required')
    if (states.every((state) => state.certainty === 'confirmed')) {
      world.reached.add('complete')
    }
  }

  async function sequence(seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await fifthEffectsFixture()
    try {
      const location = random.chance(0.5) ? LOCATION : null
      const { runId } = await f.reserve({
        operations: LINES.map((line) => f.stock(line, { location, quantity: QUANTITY })),
      })
      const focused = random.pick(LINES)!
      const world: World = {
        lines: new Map(LINES.map((line) => [f.capture[line].id, line])),
        location,
        defaultLocation: null,
        partDeleted: false,
        focus: FOCUSES[(seed - 1) % FOCUSES.length]!,
        focused: false,
        made: new Map(),
        pending: null,
        old: new Set(),
        named: new Map(),
        kept: new Map(),
        ruledOut: new Map(),
        denied: new Map(),
        final: new Map(),
        stopping: false,
        reached: new Set(),
      }
      log.push(`focus: ${world.focus} on ${focused}, sent to ${location ?? 'no location'}`)
      if (random.chance(0.5)) {
        await land(f, runId, { kind: 'default_location' }, world)
      }
      if (random.chance(0.7)) {
        await land(f, runId, { kind: 'equal_old' }, world)
      }
      const checkpoint = events(f, runId, world, random, focused, log)
      const stopped = () => world.stopping
      for (let round = 0; round < ATTEMPTS; round += 1) {
        const states = await invariants(f, runId, world)
        log.push(`  -> ${describeStates(states)}`)
        const idle = async () => {
          if (random.chance(0.3)) {
            const step = anyEvent(random, world)
            log.push(`  idle: ${describeEvent(step)}`)
            await land(f, runId, step, world)
          }
        }
        if (round > 0) {
          await attempt(f, world, log, idle)
        }
        const unknown = unknownLine(states, world)
        const answer =
          unknown &&
          (random.chance(0.5)
            ? await trueAnswer(f, states, unknown, world)
            : await anyAnswer(f, unknown, random))
        if (unknown && answer) {
          log.push(`attempt ${round}: ${JSON.stringify(answer)}`)
          await attempt(f, world, log, () =>
            give(f, runId, unknown, answer, world, { checkpoint, selected: idle }),
          )
          continue
        }
        const next = round > 0 ? await nextRecovery(f, runId, states) : undefined
        if (round > 0 && !next) {
          break
        }
        log.push(`attempt ${round}: ${next ? `${next.action} ${next.kind}` : 'start'}`)
        await attempt(f, world, log, async () => {
          const recoveryIds = next ? [await f.recover(runId, next.key, next.action)] : []
          await idle()
          await f.apply(runId, { recoveryIds, stopped, checkpoint })
        })
      }
      await drain(f, runId, world, log)
      await assertModelled(f, runId)
      if (process.env.ANSWER_SEQUENCE_TRACE) {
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
    'seeded sequences send each create once, and an operator’s true answer always settles one',
    { timeout: Math.max(1, SEEDS / 36) * 900_000 },
    async () => {
      const reached = new Set<string>()
      const executed = executedTuples('intake/answers-sequence', 'answers')
      try {
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
          executed.add(seed, ATTEMPTS)
          for (const outcome of await sequence(seed)) {
            reached.add(outcome)
          }
        }
      } finally {
        executed.report()
      }
      if (fullCorpus() && FIRST_SEED === 1 && SEEDS >= PROFILE_SEEDS) {
        assert.deepEqual(
          REACHED.filter((outcome) => reached.has(outcome)),
          REACHED,
          'the profile’s seeds reach every outcome',
        )
      }
    },
  )
})
