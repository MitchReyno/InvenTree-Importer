import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test, type TestContext } from 'vitest'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { settleRun } from './apply.service.ts'
import { loadRun } from './authority.service.ts'
import { orderLineKey, orderTag } from '#/inventory/order-requests.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { lastAnswer, onceWaited } from '#test/support/create-answers.ts'
import { keyHash } from '#test/support/effects-fixture.ts'
import {
  ORDER_DRAFT,
  orderEffectsFixture,
  PRICED,
  type OrderEffects,
} from '#test/support/order-effects.ts'
import { assertModelled, assertRefusalsSettled } from '#test/support/part-effects.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'

useSystemClock()

/**
 * Seeded rounds of one purchase order. Someone changes the order in InvenTree, replies are lost and
 * the runner stops, before a round, between its attempts and between any two calls of one.
 */
describe('purchase-order-sequence', () => {
  /** Together these reach every outcome in `REACHED`. */
  const FIXED_SEEDS = [1, 2, 7, 10, 13, 16, 28]
  const SEARCHED = Number(process.env.ORDER_SEQUENCE_SEEDS ?? 0)
  const FIRST_SEED = Number(process.env.ORDER_SEQUENCE_FIRST_SEED ?? 1)
  const SEEDS = SEARCHED
    ? Array.from({ length: SEARCHED }, (_, index) => FIRST_SEED + index)
    : FIXED_SEEDS
  const ROUNDS = 3
  const ATTEMPTS = 4
  const DRAIN_ROUNDS = 24

  const FAULTS = [
    '',
    'order_create_lost',
    'order_malformed',
    'order_line_create_lost',
    'order_line_malformed',
    'order_note_lost',
    'order_issue_lost',
    'order_receive_lost',
    'order_receive_lost',
    'order_complete_lost',
    'read_unavailable',
  ] as const
  const BY_HAND = [
    'issue',
    'complete',
    'hold',
    'cancel',
    'delete_order',
    'delete_line',
    'edit_line',
    'rename',
    'copy',
    'receive',
    'receive',
  ] as const
  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'by_hand'; act: (typeof BY_HAND)[number] }
    | { kind: 'auto_complete' | 'other_window' | 'stop' | 'crash' }

  const AUTO_COMPLETE = { kind: 'auto_complete' } as const

  class Crash extends Error {}
  type LotName = 'a' | 'b'
  type StoredOrder = Awaited<ReturnType<OrderEffects['onlyOrder']>>

  interface World {
    f: OrderEffects
    next: () => number
    log: string[]
    autoComplete: boolean
    stopping: boolean
    /** Orders and lines someone deleted, whose create may have been this app's. */
    deletedOrders: number
    deletedLines: number
    /** The copy someone made of the order, until they put it right. */
    copy: string | null
    /** How many requests InvenTree had answered when someone received a lot's line. */
    receivedAt: Map<LotName, number>
    reached: Set<string>
    /** The rounds that stopped just before a receive. */
    interrupted: Set<string>
  }

  const LOTS: readonly LotName[] = ['a', 'b']
  const reference = (f: OrderEffects, lot: LotName) => orderLineKey(f.stock(lot).barcode)

  /** The batch's order: the first with its tag, since a copy of it comes later. */
  async function heldOrder(f: OrderEffects) {
    const orders = (await f.fake.orders()) as unknown as StoredOrder[]
    return orders.toSorted((left, right) => left.pk - right.pk)[0] ?? null
  }

  const requestCount = async (f: OrderEffects) => (await f.fake.records()).length

  function anyEvent(next: () => number): Event {
    const roll = next()
    if (roll < 0.4) {
      return { kind: 'fault', value: pick(next, FAULTS) }
    }
    if (roll < 0.7) {
      return { kind: 'by_hand', act: pick(next, BY_HAND) }
    }
    return {
      kind: pick(next, ['auto_complete', 'other_window', 'stop', 'crash', 'crash', 'crash']),
    }
  }

  /** What someone does in InvenTree, which does nothing when InvenTree wouldn't allow it. */
  async function byHand({ f, next, ...world }: World, act: (typeof BY_HAND)[number]) {
    const order = await heldOrder(f)
    if (!order) {
      return world
    }
    const pk = String(order.pk)
    const line = order.lines.length ? pick(next, order.lines) : null
    if (act === 'delete_order') {
      await f.fake.deleteOrder(pk)
      return { ...world, deletedOrders: world.deletedOrders + 1 }
    }
    if (act === 'rename') {
      await f.fake.renameOrder(pk, `SO-${await requestCount(f)}`)
    }
    if (act === 'copy' && !world.copy) {
      // InvenTree's own form for a copy keeps the tags.
      return { ...world, copy: await f.addTagged() }
    }
    if (act === 'delete_line' && line) {
      await f.fake.deleteOrderLine(String(line.pk))
      return { ...world, deletedLines: world.deletedLines + 1 }
    }
    if (act === 'edit_line' && line) {
      await f.fake.editOrderLine(String(line.pk), '12')
    }
    if (act === 'receive' && line && order.status_text === 'Placed') {
      const barcode = `by-hand-${await requestCount(f)}`
      const receipt = { order: pk, line: String(line.pk), location: '43', quantity: '1', barcode }
      const lot = LOTS.find((name) => reference(f, name) === line.reference)!
      world.receivedAt.set(lot, world.receivedAt.get(lot) ?? (await requestCount(f)))
      await f.fake.receiveByHand(receipt)
    }
    if (act === 'issue' || act === 'complete' || act === 'hold' || act === 'cancel') {
      await f.fake.changeOrder(pk, act).catch(() => undefined)
    }
    return world
  }

  async function land(world: World, event: Event, at: string) {
    const { f, log } = world
    const detail = 'value' in event ? event.value : 'act' in event ? event.act : ''
    log.push(`  ${at}: ${event.kind} ${detail}`)
    switch (event.kind) {
      case 'fault':
        return f.fake.fault(event.value)
      case 'by_hand': {
        const { copy, deletedOrders, deletedLines } = await byHand(world, event.act)
        return void Object.assign(world, { copy, deletedOrders, deletedLines })
      }
      case 'auto_complete':
        world.autoComplete = !world.autoComplete
        return f.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', world.autoComplete)
      case 'other_window': {
        const refused = await f.reserve({ lots: { a: {} } }).then(
          () => null,
          (error: unknown) => (error as Error).message,
        )
        assert.strictEqual(refused, 'source_reserved', 'one round at a time')
        return
      }
      case 'stop':
        world.stopping = true
        return
      case 'crash':
        throw new Crash('crash')
    }
  }

  /** The statuses an order must have been read with just before each write to it. */
  const TAKES: Record<string, readonly string[]> = {
    create_order_line: ['Pending', 'Placed'],
    issue_order: ['Pending'],
    create_stock: ['Placed'],
    complete_order: ['Placed'],
  }

  /** What a receive is sent after reading, since the write before it. */
  const RECEIVE_READS = ['get_order', 'create_order_line', 'get_order_setting']

  /**
   * Each write to the order follows a read of it, whose status takes that write. A receive, the
   * first or a second, also follows a read of its line and of the settings.
   */
  async function assertOrderTakes({ f }: World, runId: string) {
    const { rows } = await f.fixture.db.pool.query<{
      kind: string
      asked: Buffer
      status: number | null
      answered: Buffer | null
    }>(
      `SELECT i.kind, i.request_bytes AS asked, r.status, r.response_bytes AS answered
       FROM executor_supported_intent i LEFT JOIN executor_supported_result r ON r.intent_id = i.id
       WHERE i.run_id = $1 ORDER BY i.sequence`,
      [runId],
    )
    let shown: string | null = null
    let read = new Set<string>()
    for (const { kind, asked, status, answered } of rows) {
      const request = JSON.parse(asked.toString('utf8')) as { kind: string; order?: string }
      if (kind !== 'create') {
        read.add(request.kind)
        if (request.kind === 'get_order') {
          const read = status === 200 && answered ? JSON.parse(answered.toString('utf8')) : null
          shown = (read as { status_text: string } | null)?.status_text ?? null
        }
        continue
      }
      // Stock with no `order` is created, not received.
      const takes = request.kind === 'create_stock' && !request.order ? null : TAKES[request.kind]
      if (takes) {
        assert.include(takes, shown, `${request.kind} on an order last read as ${shown}`)
      }
      if (request.kind === 'create_stock' && request.order) {
        assert.includeMembers([...read], RECEIVE_READS, 'a receive reads what it needs')
      }
      read = new Set()
    }
  }

  /**
   * After every attempt:
   * - this app made at most one order with the batch's tag, whoever copied it, and one line for a lot on it;
   * - a lot's barcode is on at most one item, and no receive follows a read that showed something
   *   received on its line;
   * - each write to the order follows a read of it that showed a status which takes the write;
   * - a check of the order it made or found never says it changed, whatever someone renamed;
   * - a run holds at most one unknown effect, which leaves it requiring recovery, and a write
   *   InvenTree refused is over.
   */
  async function invariants(world: World, runId: string) {
    const { f } = world
    const records = await f.fake.records()
    const orders = (await f.fake.orders()) as unknown as StoredOrder[]
    const tag = orderTag(f.source.original_key, ORDER_DRAFT)
    const tagged = orders.filter(({ pk, tags }) => tags.includes(tag) && String(pk) !== world.copy)
    assert.ok(tagged.length <= 1, 'one order for a batch')
    for (const { lines } of orders) {
      const references = lines.map((line) => line.reference)
      assert.strictEqual(new Set(references).size, references.length, 'one line for a lot')
    }
    const items = await f.fake.items()
    for (const lot of LOTS) {
      const hash = keyHash(f.stock(lot).barcode)
      assert.ok(
        items.filter((item) => item.barcode_hash === hash).length <= 1,
        'one item for a lot',
      )
    }

    await assertOrderTakes(world, runId)
    await assertReceives(world, records)

    const states = await f.states(runId)
    const made = states.find(({ kind }) => kind === 'create_order')
    if (made?.certainty === 'confirmed' && !world.deletedOrders) {
      assert.notStrictEqual(made.verification, 'missing_or_changed', 'its order is still its own')
    }
    const unknown = states.filter((state) => state.certainty === 'unknown')
    assert.ok(unknown.length <= 1, 'a run holds at most one unknown effect')
    if (unknown.length) {
      assert.strictEqual((await f.snapshot(runId)).state, 'recovery_required')
    }
    // A refused line, action or receive is over only once a read says what it left.
    await assertRefusalsSettled(
      f,
      runId,
      states.filter((state) => state.certainty !== 'unknown'),
    )
    for (const state of states) {
      const end = state.rejected ? 'refused' : (state.conflict ?? state.certainty)
      if (end !== 'none' && end !== 'unknown') {
        world.reached.add(`${state.kind} ${end}`)
      }
    }
  }

  async function assertReceives(
    { f, receivedAt }: World,
    records: Awaited<ReturnType<OrderEffects['fake']['records']>>,
  ) {
    const lotOf = new Map(LOTS.map((lot) => [f.stock(lot).barcode, lot]))
    for (const [index, { path, body }] of records.entries()) {
      if (!path.endsWith('/receive/')) {
        continue
      }
      const { items } = JSON.parse(body.toString('utf8')) as {
        items: { line_item: string; barcode: string }[]
      }
      const [{ line_item: line, barcode }] = items as [(typeof items)[number]]
      const read = records
        .slice(0, index)
        .findLastIndex((sent) => sent.path === `/api/order/po-line/${line}/`)
      assert.ok(read >= 0, 'a receive follows a read of its line')
      const handed = receivedAt.get(lotOf.get(barcode)!)
      assert.ok(handed === undefined || handed > read, 'nothing was received on the line it read')
    }
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const context = { inactive: true, recoveryRequired }
      const { recovery_action: action } = supportedEffectResultState(state, context, states)
      return action ? [{ key: state.operationKey, action, state }] : []
    })
  }

  const described = (states: SupportedState[]) =>
    states
      .map(({ kind, certainty, conflict, rejected, ruledOutBy, targetDeleted }) => {
        const end = conflict ?? (rejected ? 'refused' : certainty)
        return `${kind}:${end}${(ruledOutBy ?? targetDeleted) ? '(ruled out)' : ''}`
      })
      .join(' ')

  /** The write a run last kept. */
  async function lastWrite(f: OrderEffects, runId: string) {
    const { rows } = await f.fixture.db.pool.query<{ asked: Buffer }>(
      `SELECT request_bytes AS asked FROM executor_supported_intent
       WHERE run_id = $1 ORDER BY sequence DESC LIMIT 1`,
      [runId],
    )
    return JSON.parse(rows[0]!.asked.toString('utf8')) as { kind: string; order?: string }
  }

  /** Whether the write about to be sent is a lot's receive. */
  async function receiving(f: OrderEffects, runId: string) {
    const asked = await lastWrite(f, runId)
    return asked.kind === 'create_stock' && Boolean(asked.order)
  }

  async function lostOrder(f: OrderEffects, runId: string) {
    const order = (await f.states(runId)).find(({ kind }) => kind === 'create_order')
    return order?.certainty === 'unknown' && !order.conflict
  }

  async function attempt(world: World, runId: string, recoveryIds: string[], quiet = false) {
    const { f, next, log } = world
    world.stopping = false
    try {
      if (!quiet && next() < 0.3) {
        await land(world, anyEvent(next), 'idle')
      }
      await f.apply(runId, {
        recoveryIds,
        stopped: () => world.stopping,
        checkpoint: async (phase, kind) => {
          const at = `${phase}/${kind}`
          // A receive kept but never sent is what a second one is for, so most rounds have one.
          const sending = at === 'intent_committed/create' && (await receiving(f, runId))
          if (sending && !world.interrupted.has(runId) && next() < 0.5) {
            world.interrupted.add(runId)
            await land(world, { kind: 'crash' }, at)
          }
          const ordering =
            at === 'intent_committed/create' && (await lastWrite(f, runId)).kind === 'create_order'
          if (ordering && next() < 0.35) {
            await land(world, { kind: 'fault', value: 'order_create_lost' }, at)
          }
          // An order changed before its lost create is looked for has to be put right.
          const madeOrder = at === 'result_committed/create' && (await lostOrder(f, runId))
          if (madeOrder && next() < 0.6) {
            await land(world, { kind: 'by_hand', act: pick(next, ['rename', 'copy']) }, at)
          }
          if (!quiet && next() < 0.09) {
            await land(world, anyEvent(next), at)
          }
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      log.push(`  stopped ${(error as Error).message}`)
    }
    await f.fake.fault('')
    await invariants(world, runId)
    const { state } = await f.snapshot(runId)
    log.push(`  -> ${state} ${described(await f.states(runId))}`)
  }

  async function recover(world: World, runId: string, choice: ReturnType<typeof offered>[number]) {
    world.log.push(`select ${choice.action} for ${choice.state.kind}`)
    const chosen = await world.f.recover(runId, choice.key, choice.action)
    if (choice.action === 'resend_receive' && world.next() < 0.6) {
      const change = pick(world.next, ['edit_line', 'hold', 'rename', 'receive', null] as const)
      const event = change ? ({ kind: 'by_hand', act: change } as const) : AUTO_COMPLETE
      await land(world, event, 'chosen')
    }
    return [chosen]
  }

  /** Once nothing else goes wrong, a run always comes to know what it did, and ends. */
  async function drain(world: World, runId: string) {
    const { f, next, log } = world
    const checked = new Set<string>()
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      const unknown = states.find((state) => state.certainty === 'unknown')
      if (!unknown) {
        const unsent = offered(states, false).find(({ action }) => action === 'resume_effect')
        if (!unsent) {
          // A runner that stopped here frees the batch once it is back (`releaseSettledSource`).
          await settleRun(f.fixture.db.pool, await loadRun(f.fixture.db.pool, runId))
          return
        }
        await attempt(world, runId, await recover(world, runId, unsent), true)
        continue
      }
      const choices = offered(states, true).filter(({ key }) => key === unknown.operationKey)
      const looked = checked.has(unknown.operationKey) || !choices.length
      const answer = looked && lastAnswer(unknown)
      if (answer) {
        log.push(`answer ${answer.kind} for ${unknown.kind}`)
        await attempt(world, runId, [await f.recover(runId, unknown.operationKey, answer)], true)
        continue
      }
      checked.add(unknown.operationKey)
      assert.isNotEmpty(choices, `an unknown ${unknown.kind} offers something`)
      await attempt(world, runId, await recover(world, runId, pick(next, choices)), true)
    }
    assert.fail('recoveries and answers settle the run')
  }

  /**
   * The next round, as preparation would plan it from what InvenTree now has: null when it would
   * refuse, or when no lot is left.
   */
  async function nextRound(world: World, rounds: string[]) {
    const { f, next } = world
    const prior = await madeBefore(world, rounds)
    await putRight(world, prior === null)
    const order = await heldOrder(f)
    const status = order?.status_text.toLowerCase()
    if (world.deletedOrders || (status && !['pending', 'placed'].includes(status))) {
      return null
    }
    const items = await f.fake.items()
    const lots = LOTS.filter((lot) => {
      const line = order?.lines.find((held) => held.reference === reference(f, lot))
      const made = items.some((item) => item.barcode_hash === keyHash(f.stock(lot).barcode))
      const asked = String(f.stock(lot).quantity)
      return !made && (!line || (line.received === 0 && String(line.quantity) === asked))
    }).filter((_, index) => index === 0 || next() < 0.6)
    if (!lots.length) {
      return null
    }
    const planned = lots.map((lot) => {
      const row = order?.lines.find((held) => held.reference === reference(f, lot))?.pk
      return [lot, { stock: lot === 'a' ? PRICED : {}, ...(row ? { row: String(row) } : {}) }]
    })
    const receiving = next() < 0.8 ? 'receive' : 'link'
    const input = {
      lots: Object.fromEntries(planned) as NonNullable<Parameters<typeof f.reserve>[0]>['lots'],
      receiving,
      autoComplete: world.autoComplete,
      finishes: receiving === 'receive' && next() < 0.5,
      note: next() < 0.5 ? 'By the batch' : null,
    } as const
    // Preparation finds an order no round is sure of by its tag, and then plans no create for it.
    if (order && !prior) {
      return f.reserve({ ...input, lots: withoutRows(input.lots!) })
    }
    return prior
      ? f.reserve({ ...input, note: null, prior, status: status as 'pending' | 'placed' })
      : f.reserve(input)
  }

  /** Does what the pages ask before a round can use an order found with its tag. */
  async function putRight(world: World, byTag: boolean) {
    const { f, copy } = world
    if (copy) {
      await f.fake.deleteOrder(copy)
      world.copy = null
    }
    const order = await heldOrder(f)
    if (order && byTag) {
      await f.fake.renameOrder(String(order.pk), 'SO-1')
    }
  }

  const withoutRows = (lots: Record<string, object>) =>
    Object.fromEntries(
      Object.entries(lots).map(([lot, fields]) => [lot, { ...fields, row: undefined }]),
    ) as NonNullable<Parameters<OrderEffects['reserve']>[0]>['lots']

  async function madeBefore({ f }: World, rounds: string[]) {
    for (const runId of rounds) {
      const run = f.run(runId)
      const created = (await f.states(runId)).find(({ kind }) => kind === 'create_order')
      if (created?.certainty === 'confirmed') {
        return run.prior()
      }
    }
    return null
  }

  async function sequence(t: TestContext, seed: number) {
    const f = await orderEffectsFixture(t)
    const world: World = {
      f,
      next: seededRandom(seed),
      log: [],
      autoComplete: false,
      stopping: false,
      deletedOrders: 0,
      deletedLines: 0,
      copy: null,
      receivedAt: new Map(),
      reached: new Set(),
      interrupted: new Set(),
    }
    const rounds: string[] = []
    try {
      for (let index = 0; index < ROUNDS; index += 1) {
        const round = await nextRound(world, rounds)
        if (!round) {
          world.log.push('no further round')
          break
        }
        const { runId } = round
        rounds.push(runId)
        world.log.push(`round ${index}`)
        let recoveryIds: string[] | null = []
        for (let tries = 0; tries < ATTEMPTS && recoveryIds; tries += 1) {
          await attempt(world, runId, recoveryIds)
          const required = (await f.snapshot(runId)).state === 'recovery_required'
          const all = offered(await f.states(runId), required)
          const settled = all.filter(({ state }) => state.certainty === 'confirmed')
          const checks = settled.length > 0 && world.next() < 0.25
          const choices = checks ? settled : all.filter((choice) => !settled.includes(choice))
          recoveryIds = choices.length
            ? await recover(world, runId, pick(world.next, choices))
            : null
        }
        if (recoveryIds?.length) {
          await attempt(world, runId, recoveryIds, true)
        }
        await onceWaited(() => drain(world, runId))
        await assertModelled(f, runId)
      }
      if (process.env.ORDER_SEQUENCE_TRACE) {
        console.log(`seed ${seed}: ${[...world.reached].join(', ')}\n${world.log.join('\n')}`)
      }
      return world.reached
    } catch (error) {
      console.error(`purchase-order-sequence seed=${seed}\n${world.log.join('\n')}`)
      throw error
    }
  }

  const REACHED = [
    'create_order confirmed',
    'create_order order_differs',
    'create_order order_not_unique',
    'order_note confirmed',
    'create_order_line confirmed',
    'create_order_line create_not_made',
    'create_order_line order_status_changed',
    'issue_order confirmed',
    'issue_order order_status_changed',
    'create_stock confirmed',
    'create_stock order_line_differs',
    'create_stock order_line_received',
    'create_stock order_settings_changed',
    'create_stock order_status_changed',
    'complete_order confirmed',
  ]

  test(`seeds ${SEEDS.join(', ')} keep every invariant`, { timeout: 600_000 }, async (t) => {
    const reached = new Set<string>()
    for (const seed of SEEDS) {
      for (const outcome of await sequence(t, seed)) {
        reached.add(outcome)
      }
    }
    if (process.env.ORDER_SEQUENCE_TRACE) {
      console.log([...reached].sort().join('\n'))
    }
    if (!SEARCHED) {
      assert.includeMembers([...reached], REACHED)
    }
  })
})
