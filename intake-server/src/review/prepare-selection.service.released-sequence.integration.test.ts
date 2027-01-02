import { assert, chai, describe, test, type TestContext } from 'vitest'
import {
  roundNeed,
  type CaptureEditDto,
  type HandAnswerDto,
  type ManualPreparationResultDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import { runs } from '@invimport/test-kit'
import { loadRun, snapshot } from '#/execution/authority.service.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { claimsReader, type ClaimChain } from '#/execution/claims.service.ts'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { decodeEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { neverMade } from '#/execution/effects/state-rules.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { releasedCatalogue } from '#test/support/released-catalogue.ts'
import { REFUSED_PRICE, TAKEN_PRICE } from '#test/support/rounds.ts'
import { seedOriginal } from '#test/support/stage-images.ts'
import { selectDatasheet } from '#test/support/stage-preparation.ts'

useSystemClock()

/**
 * Two lots taken through round after round, by an operator who doesn't always answer truly, while
 * someone else works in the same InvenTree and a second window approves its own preparation. They
 * also say of steps to do by hand that they did them, and take that back.
 */
describe('released-sequence', () => {
  const SEEDS = runs('intake/released-rounds')
  const STEPS = 4
  const DRAIN_ROUNDS = 30

  type Random = ReturnType<typeof generator>
  type Batch = Awaited<ReturnType<typeof releasedBatch | typeof releasedCatalogue>>
  class Crash extends Error {}

  interface Round {
    runId: string
    plan: EffectsPlan
    /** How often the operator had confirmed the Part's new value when this round was approved. */
    confirmations: number
  }

  interface World {
    batch: Batch
    lots: string[]
    /** Confirms the change of the existing Part again, or null when the batch has none. */
    confirmChange: (() => Promise<void>) | null
    undoChange: (() => Promise<void>) | null
    /** Clears that change or chooses it again, over what InvenTree has now; null without one. */
    chooseChange: ((value: string | null) => Promise<boolean>) | null
    /** Whether the lot it was chosen for has it cleared. */
    cleared: boolean
    edit: (change: CaptureEditDto['change']) => Promise<void>
    /** Lots the operator has left out. */
    excluded: Set<string>
    /** Gives the new category another name, or its first name back; null when it has none. */
    rename: ((away: boolean) => Promise<void>) | null
    renamed: boolean
    confirmations: number
    rounds: Round[]
    /** The items each lot's creates made and the round that did, whatever the journal knows. */
    items: Map<string, Map<string, string>>
    /** Items that no longer count: ones the operator disowned, or that landed past every look. */
    excused: Set<string>
    /** A create InvenTree has not stored yet, by its lot. */
    pending: Map<string, { item: object; runId: string }>
    /** The lots whose earlier stock the running dispatch has already looked for. */
    looked: Set<string>
    /** A preparation another window made and hasn't approved. */
    rival: ManualPreviewDto | null
    /** Creates of a file that the operator said made nothing. */
    disownedFiles: number
    neverMade: Set<string>
    /** The last thing said by hand of each round's step, and how often the change was confirmed by then. */
    said: Map<string, { answer: HandAnswerDto | null; confirmations: number }>
    /** While a seed's opening runs, nothing happens but what it says. */
    opening: boolean
    reached: Set<string>
    log: string[]
  }

  const nameOf = (world: World, lot: string) => 'ab'[world.lots.indexOf(lot)] ?? lot

  /** The existing Part's lots. When changed, one also has a new value, supplier part and file. */
  async function existingParts(t: TestContext, changed: boolean) {
    const batch = await releasedBatch(t)
    const { fixture, batchId, a, accepted, valueChange, companyPart, company } = batch
    if (changed) {
      await selectDatasheet(
        fixture,
        batchId,
        a,
        await seedOriginal(fixture, batchId, 'application/pdf'),
      )
      await accepted(valueChange(PART_144.tolerance, '1%'))
      const mouser = await company(PART_144.supplier)
      await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
    }
    return {
      batch,
      lots: [a, batch.b],
      confirmChange: () => accepted(valueChange(PART_144.tolerance, '1%', { base: '1%' })),
      undoChange: async () => {
        await batch.setValue(PART_144.tolerance, '5%')
      },
      chooseChange: changed
        ? async (value: string | null) => {
            const { pk } = PART_144.tolerance
            const { rows: held } = await fixture.db.pool.query(
              'SELECT data FROM fake_parameter WHERE pk = $1',
              [pk],
            )
            const now = { ...PART_144.tolerance, data: held[0].data as string }
            // Review refuses a change to what InvenTree has (`parameter_not_changed`).
            if (now.data === value) {
              return false
            }
            await accepted(valueChange(now, value, { base: value === null ? '1%' : null }))
            return true
          }
        : null,
      rename: null,
      edit: accepted,
    }
  }

  async function newParts(t: TestContext) {
    const batch = await releasedCatalogue(t)
    return {
      batch,
      lots: [batch.capture.a.id, batch.capture.b.id],
      confirmChange: null,
      undoChange: null,
      chooseChange: null,
      // The fixture sends the revision it last saved, so every edit has to go through it.
      edit: (change: CaptureEditDto['change']) => batch.edit(change),
      rename: async (away: boolean) => {
        await (away
          ? batch.renameDraft('Memory', 'Memories')
          : batch.renameDraft('Memories', 'Memory'))
      },
    }
  }

  const pool = ({ batch }: World) => batch.fixture.db.pool

  async function rows(world: World, sql: string, values: unknown[] = []) {
    return (await pool(world).query(sql, values)).rows as Record<string, string>[]
  }

  async function approvedRound(world: World, runId: string) {
    const [row] = (
      await pool(world).query(
        `SELECT a.plan_bytes, a.plan_digest FROM executor_run r
         JOIN executor_approval a ON a.id = r.approval_id WHERE r.id = $1`,
        [runId],
      )
    ).rows
    const plan = decodeEffectsPlan(row.plan_bytes, row.plan_digest)
    world.rounds.push({ runId, plan, confirmations: world.confirmations })
  }

  /** Takes a lost create's item away as if InvenTree hadn't stored it yet. */
  async function notYetStored(world: World, lot: string, runId: string, pk: string) {
    const [item] = await rows(
      world,
      'SELECT part, location, quantity, details FROM fake_stock WHERE pk = $1',
      [pk],
    )
    await world.batch.fake.deleteItem(pk)
    world.items.get(lot)?.delete(pk)
    world.pending.set(lot, { item: item!, runId })
  }

  /** Stores a late create's item now. One that lands past a later round's look can't be caught. */
  async function land(world: World) {
    const [entry] = world.pending
    if (!entry) {
      return
    }
    const [lot, { item, runId }] = entry
    world.pending.delete(lot)
    const pk = await world.batch.fake.addItem(item as never)
    itemsOf(world, lot).set(pk, runId)
    if (world.looked.has(lot) || (await sentLater(world, lot, runId))) {
      world.excused.add(pk)
    }
    world.reached.add('landed_late')
    world.log.push(`    landed ${pk} for ${nameOf(world, lot)}`)
  }

  function itemsOf(world: World, lot: string) {
    const items = world.items.get(lot) ?? new Map<string, string>()
    world.items.set(lot, items)
    return items
  }

  async function sentLater(world: World, lot: string, runId: string) {
    const later = world.rounds.slice(world.rounds.findIndex((round) => round.runId === runId) + 1)
    for (const round of later) {
      const states = await world.batch.states(round.runId)
      if (states.find((state) => state.operationKey === lot)?.createIntentId) {
        return true
      }
    }
    return false
  }

  /** What each lot's rounds claim, each Part and draft too. The reader refuses an unsound history. */
  async function claimed(world: World) {
    const claims = claimsReader(pool(world))
    const chains = new Map<string, ClaimChain>()
    const plan = world.rounds.at(-1)!.plan
    const lines = world.rounds.flatMap((round) => round.plan.operations)
    for (const [key, chain] of await claims.lots(plan.targetId, [
      ...new Set(lines.map((line) => line.contributionKey)),
    ])) {
      chains.set(`lot ${key}`, chain)
    }
    const effects = world.rounds.flatMap((round) => round.plan.effects)
    for (const { kind, partSubjectId, input } of effects) {
      const isRecord = kind === 'create_category' || kind === 'create_template'
      const chain =
        kind === 'create_part'
          ? await claims.part(plan, partSubjectId)
          : isRecord || kind === 'create_manufacturer' || kind === 'create_category_link'
            ? await claims.record(plan, partSubjectId)
            : null
      if (chain) {
        chains.set(`${kind} ${partSubjectId}`, chain)
      }
      if (kind === 'part_attachment') {
        for (const [key, upload] of await claims.uploads(plan, input.blob_sha256!)) {
          chains.set(`upload ${key}`, upload)
        }
      }
    }
    return chains
  }

  /**
   * After every step:
   * - only the last round to claim a lot, Part, draft or file can have it, and only that round when
   *   anything it claims was made or may have been;
   * - a step never made stays so, and once its round is over its claim is released;
   * - InvenTree has at most one item of each lot, one new Part, one new category and one file, but
   *   for what the operator wrongly said wasn't there and what landed past the last look;
   * - a change a round made is planned again only once the operator confirmed it again.
   */
  async function invariants(world: World) {
    if (!world.rounds.length) {
      return
    }
    const [guard] = await rows(world, 'SELECT active_run::text AS run FROM executor_guard')
    for (const [key, { claims, live, last }] of await claimed(world)) {
      for (const claim of claims) {
        const step = `${claim.runId}:${claim.operationKey}`
        const over = neverMade(claim.state!)
        assert.ok(over || !world.neverMade.has(step), `${key} stays never made`)
        if (over) {
          world.neverMade.add(step)
        }
        assert.ok(claim === last || over, `${key} was followed only once released`)
      }
      const held =
        guard?.run === last.runId || last.states.some(({ certainty }) => certainty === 'unknown')
      assert.strictEqual(live, held || !neverMade(last.state!) ? last : null, `${key} is claimed`)
      if (!live) {
        world.reached.add(claims.length > 1 ? 'released_twice' : 'released')
      }
      if (last.state?.conflict === 'earlier_stock_found') {
        world.reached.add('earlier_stock_found')
      }
    }

    await assertAsks(world)
    const standing = new Set((await world.batch.fake.items()).map(({ pk }) => pk))
    for (const [lot, items] of world.items) {
      const own = [...items.keys()].filter((pk) => standing.has(pk) && !world.excused.has(pk))
      assert.isAtMost(own.length, 1, `lot ${nameOf(world, lot)} has one item`)
    }
    if ('made' in world.batch && world.rename) {
      const names = await rows(
        world,
        "SELECT name FROM fake_category WHERE name IN ('Memory', 'Memories')",
      )
      assert.isAtMost(names.length, 1, 'one new category')
      const parts = (await newPartRows(world)).map(({ name }) => name)
      assert.lengthOf(new Set(parts), parts.length, 'one of each new Part')
    } else {
      const files = await rows(
        world,
        "SELECT filename FROM fake_attachment WHERE model_type = 'part' AND bytes IS NOT NULL",
      )
      assert.isAtMost(files.length, 1 + world.disownedFiles, 'one file')
      if (files.length > 1) {
        world.reached.add('second_file')
      }
      await assertChangedOnce(world)
    }
  }

  /**
   * A round asks for somebody while a result isn't known, while a lot it let go can be added again,
   * and for what only a person can put on what it made. It asks for nothing once every lot is left out.
   */
  async function assertAsks(world: World) {
    const chains = await lotClaims(world)
    for (const { runId } of world.rounds) {
      const run = await page(world, runId)
      const answered = await assertSaid(world, run)
      const need = roundNeed(run)
      const effects = run.supported_effects!
      const unmade = effects.filter(
        ({ operation_key: key, certainty, conflict, prepared_again: later }) =>
          certainty === 'none' &&
          conflict !== 'record_kept_as_found' &&
          !later &&
          !answered.has(key),
      )
      const lots = run.operations.map(({ operation_key: key }) => ({
        key,
        chain: chains.find(({ last }) => last.operationKey === key)!,
      }))
      const has = ({ chain }: (typeof lots)[number]) => chain.live?.runId === runId
      const says = `round ${run.round_number} asks: ${need}`

      if (effects.some(({ certainty }) => certainty === 'unknown')) {
        assert.isNotNull(need, `${says}, with an unknown result`)
      }
      assertChangeWanted(world, run, (key) => {
        const holder = lots.find((lot) => lot.key === key)?.chain.live?.runId
        return world.rounds.find((round) => round.runId === holder && round.runId !== runId)
      })
      const free = lots.filter(
        ({ key, chain }) => chain.last.runId === runId && !chain.live && !world.excluded.has(key),
      )
      if (free.length) {
        assert.isNotNull(need, `${says}, with a lot to add again`)
      }
      if (lots.every(has) && unmade.some(({ conflict }) => conflict === 'create_not_made')) {
        assert.isNotNull(need, `${says}, with a step to do by hand`)
      }
      if (isOver(run) && unmade.some(({ needs_nobody: settled }) => !settled)) {
        assert.isNotNull(need, `${says}, with a step nobody has answered for`)
      }
      const madeAny = effects.some(
        ({ kind, certainty }) =>
          (kind === 'create_part' || kind === 'create_stock') && certainty === 'confirmed',
      )
      const allExcluded = lots.every(({ key, chain }) => !chain.live && world.excluded.has(key))
      if (run.state === 'settled_incomplete' && allExcluded && !madeAny && need !== 'recover') {
        assert.isNull(need, `${says}, with nothing left to do`)
        world.reached.add('needs_nobody')
      }
    }
  }

  /** What Added reads of a round. */
  async function page(world: World, runId: string) {
    const { status, value } = await world.batch.fixture.http(`/runs/${runId}`)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as ManualRunDto
  }

  const isOver = ({ state }: ManualRunDto) =>
    state === 'settled_complete' || state === 'settled_incomplete'

  /**
   * An answer is shown only as it was last given, for a step that was certainly never made and that
   * no round can send or has taken up, and not once the change was chosen again. Nothing else takes
   * one. Every step a finished round asks for can be answered, or has a lot that can go in again.
   * Gives the steps whose answer counts.
   */
  async function assertSaid(world: World, run: ManualRunDto) {
    const states = await world.batch.states(run.run_id)
    const answered = new Set<string>()
    const chains = await lotClaims(world)
    const isFree = (lot: string) =>
      !world.excluded.has(lot) && !chains.find(({ last }) => last.operationKey === lot)?.live
    for (const step of run.supported_effects!) {
      const { operation_key: key, hand_record: record, hand_answers: offered } = step
      const said = world.said.get(`${run.run_id}:${key}`)
      const isOld = step.kind === 'parameter_change' && said?.confirmations !== world.confirmations
      const state = states.find(({ operationKey }) => operationKey === key)!
      const isUnsent = !state.createIntentId && !state.conflict && state.certainty === 'none'
      // One that waits on stock that may yet be known, or added, isn't over.
      const hasNoStock = states.some(
        (line) =>
          line.kind === 'create_stock' &&
          step.dependencies.includes(line.operationKey) &&
          neverMade(line),
      )
      const madeNothing = neverMade(state) || (isUnsent && hasNoStock)
      const wanted = step.wanted_by ?? []
      const canGo = (wanted.length ? wanted : world.lots).some(isFree)
      const sendable = Boolean((step.may_prepare_again && canGo) || step.prepared_again)
      const says = `${step.kind} of round ${run.round_number}: ${JSON.stringify({ step, said })}`
      if (record || offered) {
        assert.ok(madeNothing, says)
        assert.ok(!sendable && !(record && offered), says)
      }
      const asks = madeNothing && !step.needs_nobody && !step.hand_record && !sendable
      if (isOver(run) && asks) {
        assert.ok(offered || (!step.goes_on && canGo), `${says} has a way to end`)
      }
      if (offered) {
        assert.ok(isOver(run) && !step.needs_nobody, says)
        assert.ok(step.goes_on || !offered.includes('done'), says)
        // A lot's stock goes in with a round, so nobody is asked to answer for it.
        assert.notStrictEqual(step.kind, 'create_stock', says)
        world.reached.add('answer_offered')
      }
      const counts = Boolean(said?.answer && !sendable && !isOld)
      assert.strictEqual(record?.answer, counts ? said!.answer : undefined, says)
      if (counts) {
        answered.add(key)
        world.reached.add('answered')
      } else if (said?.answer && step.may_prepare_again && canGo) {
        world.reached.add('answer_waits')
      } else if (said?.answer && step.prepared_again) {
        world.reached.add('answered_step_taken_up')
      } else if (said?.answer && isOld) {
        world.reached.add('answer_outdated')
      }
    }
    return answered
  }

  /** Says something of one step of any round, or takes that back. What isn't offered is refused. */
  async function say(
    world: World,
    random: Random,
    which: (step: SupportedEffectResultDto) => boolean = () => true,
  ) {
    const steps: { run: ManualRunDto; step: SupportedEffectResultDto }[] = []
    for (const { runId } of world.rounds) {
      const run = await page(world, runId)
      steps.push(...run.supported_effects!.filter(which).map((step) => ({ run, step })))
    }
    const open = steps.filter(({ step }) => step.hand_answers ?? step.hand_record)
    const chosen = random.pick(open.length && random.chance(0.8) ? open : steps)
    if (!chosen) {
      return
    }
    const { run, step } = chosen
    const answer = step.hand_record ? null : random.pick(step.hand_answers ?? (['done'] as const))!
    const { status, value } = await world.batch.fixture.http(`/runs/${run.run_id}/hand-record`, {
      expected_run_revision: run.revision,
      effect_key: step.operation_key,
      answer,
    })
    world.log.push(`    says ${answer} of ${step.kind} of round ${run.round_number}: ${status}`)
    if (status === 200) {
      assert.ok(step.hand_answers ?? step.hand_record, 'only what is offered is taken')
      const { confirmations } = world
      world.said.set(`${run.run_id}:${step.operation_key}`, { answer, confirmations })
      world.reached.add(answer ? 'said' : 'taken_back')
      return
    }
    // Another window's approval can land between the read and the answer.
    assert.include(['hand_answer_not_offered', 'hand_record_not_found'], value.code)
    world.reached.add('answer_refused')
  }

  /**
   * A change its round never made needs nobody once the lot that chose it clears it. While that lot
   * still wants it, only leaving the lot out settles it, a later round that plans it, or one that
   * took the lot after the change was last chosen.
   */
  function assertChangeWanted(
    world: World,
    run: ManualRunDto,
    laterRoundOf: (lot: string) => Round | undefined,
  ) {
    const lot = world.lots[0]!
    const change = run.supported_effects!.find(({ kind }) => kind === 'parameter_change')
    if (!change?.wanted_by) {
      return
    }
    assert.deepEqual(change.wanted_by, world.cleared ? [] : [lot], 'who wants the change')
    const isSettled = Boolean(change.needs_nobody || change.prepared_again)
    if (world.cleared) {
      assert.isTrue(isSettled, 'a cleared change needs nobody')
      world.reached.add('change_cleared')
    } else if (change.needs_nobody) {
      const isLeftOut = laterRoundOf(lot)?.confirmations === world.confirmations
      assert.ok(world.excluded.has(lot) || isLeftOut, 'a wanted change is settled')
    } else if (change.prepared_again) {
      const later = world.rounds.find(({ runId }) => runId === change.prepared_again!.run_id)
      const planned = later?.plan.effects.some(({ kind }) => kind === 'parameter_change')
      assert.ok(planned, 'a later round that plans the change took it up')
    } else {
      world.reached.add('change_wanted')
    }
  }

  async function assertChangedOnce(world: World) {
    let made: Round | null = null
    for (const round of world.rounds) {
      const change = round.plan.effects.find(({ kind }) => kind === 'parameter_change')
      if (!change) {
        continue
      }
      assert.ok(!made || round.confirmations > made.confirmations, 'a made change is done')
      const state = (await world.batch.states(round.runId)).find(
        ({ operationKey }) => operationKey === change.operationKey,
      )
      made = state?.certainty === 'confirmed' ? round : made
    }
  }

  /** Approves a preparation, and gives its run or why not. */
  async function approve(world: World, preview: ManualPreviewDto, by: string) {
    const { status, value } = await world.batch.approve(preview)
    world.log.push(`    ${by} approves: ${status} ${value.code ?? ''}`)
    if (status !== 200) {
      assert.strictEqual(status, 409, JSON.stringify(value))
      return null
    }
    const runId = value.run_id as string
    if (!world.rounds.some((round) => round.runId === runId)) {
      await approvedRound(world, runId)
    }
    return runId
  }

  /** What lands between two calls of one dispatch. */
  function events(world: World, random: Random, runId: string, crashes: boolean) {
    return async (phase: string, request: string, intentId?: string) => {
      const [intent] = intentId
        ? await rows(
            world,
            `SELECT operation_key::text AS key, convert_from(request_bytes, 'UTF8') AS request
             FROM executor_supported_intent WHERE id = $1`,
            [intentId],
          )
        : []
      const lot = world.lots.find((id) => id === intent?.key)
      if (lot && phase === 'intent_committed' && intent?.request?.includes('list_newest_stock')) {
        world.looked.add(lot)
      }
      if (lot && phase === 'response_received' && request === 'create') {
        await received(world, random, runId, lot)
      }
      if (world.opening || random.chance(0.95)) {
        return
      }
      const event = random.pick(['land', 'rival', 'undo', 'crash', 'exclude', 'say'] as const)!
      world.log.push(`    ${phase}/${request}: ${event}`)
      if (event === 'land') {
        await land(world)
      } else if (event === 'rival' && world.rival) {
        // The round holds its source until it is over, so no other can be approved.
        assert.isNull(await approve(world, world.rival, 'rival'))
        world.reached.add('rival_refused_while_held')
      } else if (event === 'undo') {
        await world.undoChange?.()
      } else if (event === 'exclude') {
        await toggleExcluded(world, random)
      } else if (event === 'say') {
        await say(world, random)
      } else if (event === 'crash' && crashes) {
        throw new Crash('crash')
      }
    }
  }

  /** Leaves a lot out, or takes one back in. One that a round has can't be left out. */
  async function toggleExcluded(world: World, random: Random) {
    const lot = random.pick(world.lots)!
    const back = world.excluded.has(lot)
    const event = `${back ? 'includes' : 'excludes'} ${nameOf(world, lot)}`
    try {
      await exclude(world, lot, back ? null : 'Counted twice')
    } catch (error) {
      if (back || !String(error).includes('lot_already_approved')) {
        throw error
      }
      world.log.push(`    ${event}: refused`)
      return
    }
    world.log.push(`    ${event}`)
    if (back) {
      world.excluded.delete(lot)
    } else {
      world.excluded.add(lot)
    }
  }

  const exclude = (world: World, lot: string, reason: string | null) =>
    world.edit({ kind: 'lot_exclusion', lot_id: lot, reason })

  /** Notes the item a stock create made; one whose reply is lost may not be stored yet. */
  async function received(world: World, random: Random, runId: string, lot: string) {
    const known = new Set([...world.items.values()].flatMap((items) => [...items.keys()]))
    const [made] = await rows(
      world,
      `SELECT pk::text FROM fake_stock
       WHERE request_id IS NOT NULL AND NOT pk::text = ANY ($1) ORDER BY pk DESC LIMIT 1`,
      [[...known]],
    )
    const [fault] = await rows(world, 'SELECT fault FROM fake_control')
    if (made) {
      itemsOf(world, lot).set(made.pk!, runId)
      if (fault!.fault !== 'none' && (world.opening || random.chance(0.8))) {
        world.log.push(`    ${made.pk} isn’t stored yet`)
        await notYetStored(world, lot, runId, made.pk!)
      }
    }
  }

  async function apply(
    world: World,
    random: Random,
    runId: string,
    { recoveryIds = [] as string[], settling = false, crashes = true } = {},
  ) {
    world.looked.clear()
    const checkpoint = events(world, random, runId, crashes)
    // Approved while the round is settling, so it lands on either side of the release.
    const racing: Promise<unknown>[] = []
    const lines = world.rounds.find((round) => round.runId === runId)!.plan.operations.length
    let results = 0
    try {
      await world.batch.apply(runId, {
        recoveryIds,
        checkpoint: async (phase, request, intentId) => {
          await checkpoint(phase, request, intentId)
          results += phase === 'result_committed' && request === 'create' ? 1 : 0
          if (settling && world.rival && !racing.length && results >= lines) {
            racing.push(approve(world, world.rival, 'racing rival'))
          }
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      world.log.push(`    stopped: ${(error as Error).message}`)
      // What the runner does once a child that failed is gone (`review/runner/runner.service.ts`).
      await settleRun(pool(world), await loadRun(pool(world), runId))
    }
    await Promise.all(racing)
    world.looked.clear()
    await world.batch.fake.fault('none')
    await invariants(world)
  }

  interface Open {
    runId: string
    state: SupportedState
    action: ReturnType<typeof supportedEffectResultState>['recovery_action']
  }

  /** Each step of any round that an answer or a recovery can still move. */
  async function openSteps(world: World): Promise<Open[]> {
    const open: Open[] = []
    for (const { runId } of world.rounds) {
      const states = await world.batch.states(runId)
      const { state: run } = await snapshot(pool(world), runId)
      const recoveryRequired = run === 'recovery_required'
      const settled = states.every(({ certainty }) => certainty !== 'unknown')
      for (const state of states) {
        const { recovery_action: action } = supportedEffectResultState(
          state,
          { inactive: true, recoveryRequired },
          states,
        )
        // A stopped round that knows every result is over once one of them is checked.
        const useful = action !== 'verify_effect' || (recoveryRequired && settled)
        if (state.certainty === 'unknown' || (action && useful)) {
          open.push({ runId, state, action })
        }
      }
    }
    // A round with an unknown step holds the source, so nothing of another is sent before that.
    const isUnknown = ({ state }: Open) => state.certainty === 'unknown'
    return [...open.filter(isUnknown), ...open.filter((step) => !isUnknown(step))]
  }

  /** The item this round's create made, while it stands. */
  async function ownItem(world: World, runId: string, state: SupportedState) {
    const standing = new Set((await world.batch.fake.items()).map(({ pk }) => pk))
    const items = [...(world.items.get(state.operationKey) ?? [])]
    return items.find(([pk, madeBy]) => madeBy === runId && standing.has(pk))?.[0]
  }

  /** What a lost create really made, of the kinds whose records these batches tell apart. */
  async function landedRecord(world: World, runId: string, state: SupportedState) {
    if (state.kind === 'create_stock') {
      return ownItem(world, runId, state)
    }
    if (state.kind !== 'create_part') {
      return undefined
    }
    const { plan } = world.rounds.find((round) => round.runId === runId)!
    const effect = plan.effects.find(({ operationKey }) => operationKey === state.operationKey)!
    return (await newPartRows(world)).find(({ name }) => name === effect.input.name)?.pk
  }

  /** What to say of an unknown step nothing else settles; a careless operator says it made nothing. */
  async function answerFor(
    world: World,
    { runId, state }: Open,
    careless: boolean,
  ): Promise<GivenAnswer | null> {
    const { check, matchingStock } = state.answerFacts!
    if (check?.found === 'differs') {
      return { kind: 'keep_as_found', remotePk: check.remotePk }
    }
    if (state.remotePks.length) {
      return null
    }
    const own = careless ? undefined : await landedRecord(world, runId, state)
    return own
      ? { kind: 'name_record', remotePk: own }
      : { kind: 'settle_not_made', shownPks: matchingStock.map(({ pk }) => pk) }
  }

  /** Answers or recovers one step of any round, old or new. */
  async function settle(
    world: World,
    random: Random,
    open: Open,
    { careless = false, settling = false } = {},
  ) {
    const { runId, state, action } = open
    const { operationKey: key, kind } = state
    const number = world.rounds.findIndex((round) => round.runId === runId) + 1
    const answer =
      state.certainty === 'unknown' && state.answerFacts
        ? await answerFor(world, open, careless)
        : null
    world.log.push(
      `  round ${number} ${kind}: ${answer ? JSON.stringify(answer) : (action ?? '-')}`,
    )
    if (answer) {
      if (answer.kind === 'settle_not_made') {
        // What the operator was shown and still disowned is theirs to answer for.
        const shown = await ownItem(world, runId, state)
        if (shown && answer.shownPks.includes(shown)) {
          world.excused.add(shown)
        }
        world.disownedFiles += kind === 'part_attachment' ? 1 : 0
      }
      await answerEffect(world.batch, runId, key, answer).catch((error: Error) =>
        world.log.push(`    refused: ${error.message}`),
      )
      await invariants(world)
      return
    }
    if (!action) {
      return
    }
    const recoveryId = await world.batch.recover(runId, key, action).catch((error: Error) => {
      world.log.push(`    refused: ${error.message}`)
      return null
    })
    if (recoveryId) {
      if (number < world.rounds.length) {
        world.reached.add('old_round_resumed')
      }
      await apply(world, random, runId, { recoveryIds: [recoveryId], settling, crashes: false })
    }
  }

  const LOST_STOCK = 'drop_response'
  const RECORD_FAULTS = ['category_create_lost', 'part_drop_response'] as const
  const FILE_FAULTS = ['attachment_drop_part'] as const

  /** Whose reply a round loses, if any: half of the time a stock create's. */
  function nextFault(world: World, random: Random) {
    if (random.chance(0.35)) {
      return 'none'
    }
    const others = world.rename ? RECORD_FAULTS : FILE_FAULTS
    return random.chance(world.rename ? 0.4 : 0.7) ? LOST_STOCK : random.pick<string>(others)!
  }

  /** Prepares a lot, doing what each issue asks of the operator. Null when it can't be added now. */
  async function prepare(world: World, lot: string) {
    for (let tries = 0; tries < 6; tries += 1) {
      const reviewed = await world.batch.review([lot])
      if (reviewed.status !== 200) {
        world.log.push(`  ${nameOf(world, lot)} not reviewed: ${reviewed.value.code}`)
        return null
      }
      const { status, value } = await again(world, lot)
      const result = value as ManualPreparationResultDto
      const issue = status === 200 && result.status === 'blocked' ? result.issues[0]! : null
      if (status === 200 && result.status === 'prepared') {
        return result.preparation
      }
      const code = issue?.code ?? (value as { code: string }).code
      world.log.push(`  ${nameOf(world, lot)} blocked: ${code}`)
      if (!(await fix(world, code))) {
        return null
      }
    }
    return assert.fail('an issue comes back however often it is fixed')
  }

  /** Prepares a lot as it was last reviewed, as a second window does. */
  async function again(world: World, lot: string) {
    const { id } = world.batch.capture.batch
    const { value } = await world.batch.fixture.http(`/batches/${id}`)
    return world.batch.fixture.http(`/batches/${id}/preparations`, {
      expected_batch_revision: value.revision,
      selected_lot_ids: [lot],
    })
  }

  async function fix(world: World, code: string) {
    if (code === 'made_change_undone') {
      world.reached.add(code)
      await world.confirmChange!()
      world.confirmations += 1
      return true
    }
    // An earlier round made the draft's record, or was said not to, under its first name.
    if (world.renamed && (code === 'claim_name_changed' || code === 'prior_record_spec_changed')) {
      world.reached.add(code)
      await world.rename!(false)
      world.renamed = false
      return true
    }
    if (code === 'catalogue_record_exists') {
      // The answer was wrong: InvenTree has the record, which someone now takes out.
      const [row] = await rows(
        world,
        "SELECT pk::text FROM fake_category WHERE name IN ('Memory', 'Memories')",
      )
      await world.batch.fake.deleteCatalogue('category', row!.pk!)
      return true
    }
    return false
  }

  /** Clears the change, or chooses it again, which is a new confirmation. */
  async function chooseOrClear(world: World) {
    if (!world.chooseChange) {
      return
    }
    if (!(await world.chooseChange(world.cleared ? '1%' : null))) {
      world.log.push('    InvenTree has the change already')
      return
    }
    world.confirmations += world.cleared ? 1 : 0
    world.cleared = !world.cleared
    world.log.push(`    the change is ${world.cleared ? 'cleared' : 'chosen again'}`)
  }

  async function idle(world: World, random: Random) {
    const isLate = world.pending.size > 0 && random.chance(0.4)
    const event = isLate
      ? 'land'
      : random.pick(['change', 'change', 'exclude', 'choose', 'say', 'say', 'none'] as const)!
    world.log.push(`  idle: ${event}`)
    if (event === 'land') {
      await land(world)
    } else if (event === 'exclude') {
      await toggleExcluded(world, random)
    } else if (event === 'choose') {
      await chooseOrClear(world)
    } else if (event === 'say') {
      await say(world, random)
    } else if (event === 'change' && world.rename) {
      await world.rename(!world.renamed)
      world.renamed = !world.renamed
    } else if (event === 'change') {
      await world.undoChange?.()
    }
    await invariants(world)
  }

  /** The lots that no round has, as Review offers them. */
  async function freeLots(world: World) {
    const chains = await lotClaims(world)
    const taken = new Set(chains.flatMap(({ live }) => live?.operationKey ?? []))
    return world.lots.filter((lot) => !taken.has(lot) && !world.excluded.has(lot))
  }

  interface RoundPlan {
    lot?: string
    /** Whose reply is lost. */
    fault?: string
    /** Whether InvenTree takes the lot's price. */
    taken?: boolean
    /** What a second window does with its own preparation of the lot. */
    rival?: 'none' | 'races' | 'waits'
    /** What someone does in InvenTree before it is applied. */
    beforehand?: () => Promise<unknown>
  }

  /** A round of a lot in which nothing goes wrong. */
  const calm = (lot: string): RoundPlan => ({ lot, fault: 'none', taken: true, rival: 'none' })

  /** One round of one lot, with whatever goes wrong in it that the plan leaves open. */
  async function round(world: World, random: Random, plan: RoundPlan = {}) {
    const lot = plan.lot ?? random.pick(await freeLots(world))
    if (!lot) {
      return
    }
    const fault = plan.fault ?? nextFault(world, random)
    const taken = plan.taken ?? (fault === LOST_STOCK || random.chance(0.3))
    await world.batch.price(taken ? TAKEN_PRICE : REFUSED_PRICE, lot).catch(() => undefined)
    const preview = await prepare(world, lot)
    if (!preview) {
      return
    }
    const others = plan.rival ?? random.pick(['none', 'none', 'races', 'waits', 'waits'] as const)
    const second = others === 'none' ? null : (await again(world, lot)).value
    const rival = second?.status === 'prepared' ? (second.preparation as ManualPreviewDto) : null
    let runId: string | null
    if (rival && others === 'races') {
      const runs = await Promise.all([
        approve(world, preview, 'one'),
        approve(world, rival, 'other'),
      ])
      const approved = runs.filter((id) => id !== null)
      assert.isAtMost(approved.length, 1, 'one of two preparations is approved')
      if (approved.length) {
        world.reached.add('one_of_two')
      }
      runId = approved[0] ?? null
    } else {
      world.rival = rival ?? world.rival
      runId = await approve(world, preview, 'operator')
    }
    await invariants(world)
    if (!runId) {
      return
    }
    world.log.push(`  round ${world.rounds.length} of ${nameOf(world, lot)}: ${fault}`)
    if (world.opening && world.rival) {
      assert.isNull(await approve(world, world.rival, 'rival'))
      world.reached.add('rival_refused_while_held')
    }
    await plan.beforehand?.()
    if (!world.opening && !plan.lot && 'setValue' in world.batch && random.chance(0.25)) {
      world.log.push('    someone else changes the value')
      await world.batch.setValue(PART_144.tolerance, '2%')
    }
    await world.batch.fake.fault(fault)
    await apply(world, random, runId, {
      settling: !world.opening && random.chance(0.4),
      crashes: !plan.lot,
    })
  }

  /** Settles every step of a kind that an answer or a recovery can move, as a careless operator. */
  async function deny(world: World, random: Random, kind: SupportedState['kind']) {
    for (let count = 0; count < 5; count += 1) {
      const open = (await openSteps(world)).find(
        ({ state }) => state.kind === kind && state.certainty === 'unknown',
      )
      if (!open) {
        return
      }
      await settle(world, random, open, { careless: true })
    }
    assert.fail(`${kind} is denied`)
  }

  /** Resumes what a round can still make, which keeps its claims until then. */
  async function resumeAll(world: World, random: Random) {
    for (let count = 0; count < 5; count += 1) {
      const [open] = await openSteps(world)
      if (!open) {
        return
      }
      await settle(world, random, open)
    }
    assert.fail('a round still has steps to resume')
  }

  /** Has the second window approve what it prepared, and applies it if that is taken. */
  async function approveRival(world: World, random: Random) {
    const { rival } = world
    world.rival = null
    const runId = await approve(world, rival!, 'rival')
    await invariants(world)
    if (runId) {
      world.reached.add('rival_added')
      await apply(world, random, runId)
    }
  }

  interface Opening {
    name: string
    parts: Parts
    /** What it is there to reach, which seeds seldom do. */
    reaches: string[]
    run: (world: World, random: Random) => Promise<void>
  }

  /** Fixed sequences, each ended by an operator who answers truly. */
  const OPENINGS: Opening[] = [
    {
      name: "a denied item that lands is found by the lot's next round",
      parts: 'existing',
      reaches: ['landed_late', 'released_twice', 'earlier_stock_found'],
      run: async (world, random) => {
        const plan = { ...calm(world.lots[1]!), fault: LOST_STOCK }
        await round(world, random, plan)
        await deny(world, random, 'create_stock')
        await land(world)
        await round(world, random, calm(world.lots[1]!))
      },
    },
    {
      name: 'a denied category keeps its name',
      parts: 'new',
      reaches: ['claim_name_changed', 'added_after_release'],
      run: async (world, random) => {
        await round(world, random, { ...calm(world.lots[0]!), fault: 'category_create_lost' })
        await deny(world, random, 'create_category')
        await resumeAll(world, random)
        await world.rename!(true)
        world.renamed = true
        await round(world, random, calm(world.lots[0]!))
      },
    },
    {
      name: 'a second window approves what it prepared before a round that made nothing',
      parts: 'unchanged',
      reaches: ['rival_refused_while_held', 'rival_added', 'released_twice'],
      run: async (world, random) => {
        await round(world, random, { ...calm(world.lots[1]!), taken: false, rival: 'waits' })
        await approveRival(world, random)
      },
    },
    {
      name: 'a refused round needs nobody while its lot is left out',
      parts: 'existing',
      reaches: ['needs_nobody', 'added_after_release'],
      run: async (world, random) => {
        const lot = world.lots[0]!
        await round(world, random, { ...calm(lot), taken: false })
        await exclude(world, lot, 'Counted twice')
        world.excluded.add(lot)
        await invariants(world)
        await exclude(world, lot, null)
        world.excluded.delete(lot)
        await invariants(world)
        await round(world, random, calm(lot))
      },
    },
    {
      name: 'a change InvenTree no longer matched needs nobody once it is cleared',
      parts: 'existing',
      reaches: ['change_wanted', 'change_cleared'],
      run: async (world, random) => {
        const { batch } = world
        assert('setValue' in batch)
        const beforehand = () => batch.setValue(PART_144.tolerance, '2%')
        await round(world, random, { ...calm(world.lots[0]!), beforehand })
        for (let times = 0; times < 2; times += 1) {
          await chooseOrClear(world)
          await invariants(world)
        }
      },
    },
    {
      name: 'a change chosen again after its lot went in without it is asked for',
      parts: 'existing',
      reaches: ['change_wanted', 'change_cleared'],
      run: async (world, random) => {
        const { batch } = world
        assert('setValue' in batch)
        const lot = world.lots[0]!
        const beforehand = () => batch.setValue(PART_144.tolerance, '2%')
        await round(world, random, { ...calm(lot), beforehand, taken: false })
        await chooseOrClear(world)
        await round(world, random, calm(lot))
        await chooseOrClear(world)
        await invariants(world)
      },
    },
    {
      name: 'an answer counts until it is taken back or the change is chosen again',
      parts: 'existing',
      reaches: ['answer_offered', 'answered', 'taken_back', 'answer_outdated'],
      run: async (world, random) => {
        const { batch } = world
        assert('setValue' in batch)
        const isChange = ({ kind }: SupportedEffectResultDto) => kind === 'parameter_change'
        const beforehand = () => batch.setValue(PART_144.tolerance, '2%')
        await round(world, random, { ...calm(world.lots[0]!), beforehand })
        for (let times = 0; times < 3; times += 1) {
          await say(world, random, isChange)
          await invariants(world)
        }
        for (let times = 0; times < 2; times += 1) {
          await chooseOrClear(world)
          await invariants(world)
        }
      },
    },
    {
      name: 'an answer doesn’t count while a round can send its step, or once one has it',
      parts: 'existing',
      reaches: ['answered', 'answer_waits', 'answered_step_taken_up', 'answer_refused'],
      run: async (world, random) => {
        const { batch } = world
        assert('setValue' in batch)
        const lot = world.lots[0]!
        const isChange = ({ kind }: SupportedEffectResultDto) => kind === 'parameter_change'
        const beforehand = () => batch.setValue(PART_144.tolerance, '2%')
        await round(world, random, { ...calm(lot), beforehand, taken: false })
        await say(world, random, isChange)
        await chooseOrClear(world)
        await round(world, random, { ...calm(lot), fault: LOST_STOCK })
        await chooseOrClear(world)
        await say(world, random, isChange)
        await invariants(world)
        await deny(world, random, 'create_stock')
        await round(world, random, calm(lot))
      },
    },
    {
      name: 'two windows approve at once, and a category that was made keeps its name',
      parts: 'new',
      reaches: ['one_of_two', 'prior_record_spec_changed'],
      run: async (world, random) => {
        await round(world, random, { ...calm(world.lots[0]!), rival: 'races' })
        await world.rename!(true)
        world.renamed = true
        await round(world, random, calm(world.lots[1]!))
      },
    },
    {
      name: 'a refused round leaves its change done, and its denied file is sent again',
      parts: 'existing',
      reaches: ['made_change_undone', 'second_file', 'added_after_release'],
      run: async (world, random) => {
        const lot = world.lots[0]!
        await round(world, random, { ...calm(lot), fault: 'attachment_drop_part', taken: false })
        await deny(world, random, 'part_attachment')
        await resumeAll(world, random)
        await world.undoChange!()
        await round(world, random, calm(lot))
      },
    },
  ]

  /** The approved round that holds the source and has not started. */
  async function unstarted(world: World) {
    const [guard] = await rows(world, 'SELECT active_run::text AS run FROM executor_guard')
    const run = guard?.run
    return run && (await snapshot(pool(world), run)).state === 'queued' ? run : null
  }

  async function step(world: World, random: Random) {
    const held = await unstarted(world)
    if (held) {
      world.log.push('  the holding round is applied')
      world.reached.add('rival_added')
      await apply(world, random, held)
      return
    }
    if (world.rival && random.chance(0.35)) {
      await approveRival(world, random)
      return
    }
    const open = await openSteps(world)
    if (open.length && random.chance(0.7)) {
      await settle(world, random, random.pick(open)!, {
        careless: random.chance(0.5),
        settling: random.chance(0.4),
      })
      return
    }
    await round(world, random)
  }

  /** The last claim of each lot any round took. */
  async function lotClaims(world: World) {
    const lines = world.rounds.flatMap(({ plan }) => plan.operations)
    if (!lines.length) {
      return []
    }
    const { targetId } = world.rounds.at(-1)!.plan
    const chains = await claimsReader(pool(world)).lots(targetId, [
      ...new Set(lines.map((line) => line.contributionKey)),
    ])
    return [...chains.values()]
  }

  /** The Parts InvenTree has under the new Parts' names. */
  function newPartRows(world: World) {
    return rows(
      world,
      "SELECT pk::text, name FROM fake_part WHERE name IN ('NMC27C256', 'TMS2716')",
    )
  }

  /** Takes out a new Part that the operator wrongly said wasn't made, which its name now refuses. */
  async function removeDeniedPart(world: World) {
    const own = new Set<string>()
    for (const { runId } of world.rounds) {
      for (const { remotePks } of await world.batch.states(runId)) {
        remotePks.forEach((pk) => own.add(pk))
      }
    }
    for (const { pk } of await newPartRows(world)) {
      if (!own.has(pk!)) {
        world.log.push(`  the denied Part ${pk} is deleted`)
        await world.batch.fake.deletePart(pk!)
      }
    }
  }

  /** A lot no round has, unless its last one found an item the operator now leaves it out for. */
  async function releasedLot(world: World) {
    const chain = (await lotClaims(world)).find(
      ({ live, last }) => !live && last.state?.conflict !== 'earlier_stock_found',
    )
    return chain?.last.operationKey
  }

  /** Once events stop, a truthful operator gets each lot that was let go into InvenTree. */
  async function drain(world: World, random: Random) {
    world.rival = null
    for (let count = 0; count < DRAIN_ROUNDS; count += 1) {
      world.log.push(`drain ${count}`)
      // A round being drained can have a lot left out while it is sent.
      for (const lot of world.excluded) {
        await exclude(world, lot, null)
      }
      world.excluded.clear()
      const held = await unstarted(world)
      const [open] = await openSteps(world)
      const lot = await releasedLot(world)
      if (held) {
        await apply(world, random, held, { crashes: false })
      } else if (open) {
        await settle(world, random, open)
      } else if (lot) {
        await removeDeniedPart(world)
        await round(world, random, calm(lot))
      } else {
        break
      }
      assert.isBelow(count, DRAIN_ROUNDS - 1, 'a truthful operator finishes')
    }
    await invariants(world)
    for (const { claims, live } of await lotClaims(world)) {
      if (live && claims.length > 1 && live.outcome === 'made') {
        world.reached.add('added_after_release')
      }
    }
  }

  type Parts = 'existing' | 'unchanged' | 'new'

  /** Runs one sequence in a batch of its own, whose databases go with it. */
  async function sequence(
    seed: number,
    parts: Parts,
    run: (world: World, random: Random) => Promise<void>,
  ) {
    const random = generator(seed)
    const finished: (() => unknown)[] = []
    const t = {
      onTestFinished: (hook: () => unknown) => finished.push(hook),
    } as unknown as TestContext
    const start = await (parts === 'new' ? newParts(t) : existingParts(t, parts === 'existing'))
    const world: World = {
      ...start,
      renamed: false,
      cleared: false,
      excluded: new Set(),
      confirmations: 0,
      rounds: [],
      items: new Map(),
      excused: new Set(),
      pending: new Map(),
      looked: new Set(),
      rival: null,
      disownedFiles: 0,
      neverMade: new Set(),
      said: new Map(),
      opening: false,
      reached: new Set(),
      log: [],
    }
    try {
      await run(world, random)
      await drain(world, random)
    } catch (error) {
      assert.fail(`seed ${seed}:\n${world.log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      for (const hook of finished) {
        await hook()
      }
    }
    return world
  }

  for (const { name, parts, reaches, run } of OPENINGS) {
    test(name, { timeout: 300000 }, async () => {
      const { reached, log } = await sequence(0, parts, async (world, random) => {
        world.opening = true
        await run(world, random)
      })
      assert.includeMembers([...reached], reaches, log.join('\n'))
    })
  }

  test(
    'seeded sequences never give a lot, Part, record or file to two rounds, or make one twice',
    { timeout: 900000 },
    async () => {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        await sequence(seed, seed % 2 ? 'existing' : 'new', async (world, random) => {
          for (let count = 0; count < STEPS; count += 1) {
            world.log.push(`step ${count}`)
            await step(world, random)
            await idle(world, random)
          }
        })
      }
    },
  )
})
