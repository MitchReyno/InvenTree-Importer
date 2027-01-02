import { assert, describe, test, type TestContext } from 'vitest'
import {
  isPlaceholderSku,
  roundNeed,
  type ManualPreparationResultDto,
  type ManualPreviewDto,
  type ManualRunDto,
} from '@invimport/contracts'
import { runs } from '@invimport/test-kit'
import { decodeEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { neverMade } from '#/execution/effects/state-rules.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { COMPONENTS } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { linkedBatch } from '#test/support/linked-batch.ts'
import { finishOrderRound, loseOrderSends } from '#test/support/losing-rounds.ts'
import type { ManualFixture } from '#test/support/manual.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { approveOf, importRounds } from '#test/support/rounds.ts'

useSystemClock()

type Random = ReturnType<typeof generator>
type Supplier = { mode: 'clear' | 'inherit' }
type Setting = { missing_sku?: 'link' | 'placeholder'; receiving?: 'link' | 'receive' }

/** The sends a round can lose before InvenTree has them. */
const LOST = {
  order: ['create_order'],
  issue: ['issue_order'],
  number: ['supplier', 'add_supplier_part', 'create_stock'],
  line: ['create_order_line'],
  stock: ['create_stock'],
  completion: ['complete_order'],
}
/** Writes that a later round makes and gets no answer for. */
const REPLIES = [
  'order_create_lost',
  'order_line_create_lost',
  'order_issue_lost',
  'order_receive_lost',
  'order_complete_lost',
]

interface World {
  fixture: ManualFixture
  batchId: string
  lots: string[]
  accepted: (change: object) => Promise<unknown>
  setting: (fields: Setting) => Promise<unknown>
}

/** Three lots of one Part that InvenTree has no supplier part of. */
async function onePart(t: TestContext): Promise<World> {
  const batch = await orderedBatch(t, [], 1)
  const setting = (fields: Setting) => batch.accepted(batch.ordered(fields))
  return { ...batch, setting }
}

/** Three lots on new Parts of their own. Only B's has no number from the supplier. */
async function ownParts(t: TestContext): Promise<World> {
  const batch = await linkedBatch(t)
  const { capture, fixture, edit, settings } = batch
  const third = await batch.addLotIn(String(COMPONENTS))
  await batch.numbered(third, 'M-6116')
  return {
    fixture,
    batchId: capture.batch.id,
    lots: [capture.a.id, capture.b.id, third],
    accepted: edit as World['accepted'],
    setting: (fields) => edit(settings(null, fields)),
  }
}

/** A round, and the steps it planned for the order by what each would do. */
interface Round {
  number: number
  runId: string
  lots: string[]
  /** Those of its lots that were on the order when it was approved. */
  onOrder: string[]
  steps: Map<string, string>
}

async function orderWorld(t: TestContext, { of }: Pick<Opening, 'of'>) {
  const world = await of(t)
  const { fixture, batchId, lots, accepted } = world
  const { fake, db } = fixture
  await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const nameOf = (lot: string) => 'ABC'[lots.indexOf(lot)]
  const setting: Required<Setting> = { missing_sku: 'placeholder', receiving: 'receive' }
  await world.setting(setting)

  const subjects = new Map(
    (await snapshotOf(fixture, batchId)).lots.map((lot) => [lot.part_subject_id, nameOf(lot.id)]),
  )
  const partOwner = (subject: string) => (of === onePart ? 'all' : subjects.get(subject))
  /** What each step of a plan would do, told from what it sends and not from its key. */
  const stepsOf = ({ effects, operations }: EffectsPlan) => {
    const named = effects.flatMap(
      ({ kind, operationKey, partSubjectId, input }): [string, string][] => {
        switch (kind) {
          case 'create_order':
          case 'issue_order':
          case 'complete_order':
            return [[operationKey, kind]]
          case 'create_order_line':
            return [[operationKey, `line of ${nameOf(partSubjectId)}`]]
          default:
            return isPlaceholderSku(input.SKU ?? '')
              ? [[operationKey, `number of ${partOwner(partSubjectId)}`]]
              : []
        }
      },
    )
    const stock = operations.map(
      ({ operationKey }) => [operationKey, `stock of ${nameOf(operationKey)}`] as const,
    )
    return new Map<string, string>([...named, ...stock])
  }
  const planOf = async ({ id }: ManualPreviewDto) => {
    const { rows } = await db.pool.query(
      'SELECT plan_bytes, plan_digest FROM manual_preparation WHERE id = $1',
      [id],
    )
    return decodeEffectsPlan(rows[0].plan_bytes, rows[0].plan_digest)
  }
  const prepare = async (selected: string[], finishes: boolean) => {
    const { revision } = await snapshotOf(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: selected }
    await fixture.http(`/batches/${batchId}/reviews`, scope)
    const body = { ...scope, ...(finishes ? { finishes_order: true } : {}) }
    const { status, value } = await fixture.http(`/batches/${batchId}/preparations`, body)
    const result = value as ManualPreparationResultDto
    return status === 200 && result.status === 'prepared'
      ? { preview: result.preparation }
      : { refused: JSON.stringify(value) }
  }
  /** The round as the operator would prepare it: the order's last one where the lots allow it. */
  const nextRound = async (selected: string[]) => {
    const last = await prepare(selected, true)
    return last.preview ? last : prepare(selected, false)
  }

  const approve = approveOf(fixture)
  const rounds = importRounds(fixture, { prepared: async () => assert.fail('unused'), approve })
  const done: Round[] = []
  /** The lots that left the order. */
  const off = new Set<string>()
  const start = async (selected: string[]) => {
    const { preview, refused } = await nextRound(selected)
    if (!preview) {
      return assert.fail(refused)
    }
    const runId = await rounds.approved(preview)
    const steps = stepsOf(await planOf(preview))
    const onOrder = selected.filter((lot) => !off.has(lot))
    done.push({ number: done.length + 1, runId, lots: selected, onOrder, steps })
    return runId
  }
  /** The lots a round planned a step for: the one it names, or all those on the order. */
  const plannedFor = ({ lots: had, onOrder }: Round, name: string) => {
    const own = had.filter((lot) =>
      [`line of ${nameOf(lot)}`, `stock of ${nameOf(lot)}`].includes(name),
    )
    return own.length ? own : onOrder
  }
  /** The lots no round has: none that had one made its stock. */
  const free = async () => {
    const held = new Set<string>()
    for (const { runId, lots: had } of done) {
      const states = await rounds.states(runId)
      had
        .filter((lot) => !neverMade(states.find(({ operationKey }) => operationKey === lot)!))
        .forEach((lot) => held.add(lot))
    }
    return lots.filter((lot) => !held.has(lot))
  }
  const loseKinds = (runId: string, kinds: readonly string[]) =>
    loseOrderSends(db.pool, rounds, runId, ({ kind }) => kinds.includes(kind))

  const moves = async (lot: string, supplier: Supplier) => {
    const inherit = { mode: 'inherit' } as const
    await accepted({
      kind: 'lot',
      id: lot,
      context: { supplier, purchase_date: inherit, tags: inherit },
    })
    if (supplier.mode === 'clear') {
      off.add(lot)
    } else {
      off.delete(lot)
    }
    return `${nameOf(lot)} ${supplier.mode === 'clear' ? 'left' : 'joined'} the order`
  }
  const set = async (fields: Setting) => {
    Object.assign(setting, fields)
    await world.setting(setting)
    return JSON.stringify(fields)
  }

  const later = async (random: Random, selected: string[]) => {
    const runId = await start(selected)
    const names = selected.map(nameOf).join('')
    const how = random.pick(['made', 'lost', 'unanswered'] as const)!
    if (how === 'lost') {
      const kinds = random.pick(Object.values(LOST))!
      await loseKinds(runId, kinds)
      return `round of ${names} without ${kinds.join()}`
    }
    const reply = how === 'unanswered' ? random.pick(REPLIES)! : 'none'
    await fake.fault(reply)
    await rounds.apply(runId)
    await fake.fault('none')
    await finishOrderRound(db.pool, rounds, runId)
    return `round of ${names}, ${reply}`
  }

  /** What a lot's next round would do, or null for one that preparation refuses for now. */
  const sends = async (lot: string) => {
    const { preview } = await nextRound([lot])
    return preview ? new Set(stepsOf(await planOf(preview)).values()) : null
  }

  /** One change, or a later round of some of the lots that can go into one. */
  const change = async (random: Random, left: string[]) => {
    const kind = random.pick(['round', 'round', 'move', 'move', 'number', 'receiving'] as const)!
    if (kind === 'round' && left.length) {
      const some = left.filter(() => random.chance(0.5))
      return later(random, some.length ? some : [random.pick(left)!])
    }
    switch (kind) {
      case 'number':
        return set({ missing_sku: setting.missing_sku === 'link' ? 'placeholder' : 'link' })
      case 'receiving':
        return set({ receiving: setting.receiving === 'link' ? 'receive' : 'link' })
      default: {
        const lot = random.pick(lots)!
        return moves(lot, { mode: off.has(lot) ? 'inherit' : 'clear' })
      }
    }
  }
  const read = async ({ runId }: Round) => {
    const { status, value } = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(status, 200)
    return value as ManualRunDto
  }
  return {
    ...world,
    change,
    done,
    free,
    later,
    loseKinds,
    moves,
    nameOf,
    plannedFor,
    read,
    rounds,
    sends,
    start,
  }
}

type OrderWorld = Awaited<ReturnType<typeof orderWorld>>

/** How a seed starts: what its first round, of A and B, loses, and what happens around it. */
interface Opening {
  of: typeof onePart
  lost: readonly string[]
  before?: (world: OrderWorld) => Promise<string>
  then: (world: OrderWorld, random: Random) => Promise<string>
}

const LEAVES = { mode: 'clear' } as const
const allLeave = async ({ moves, lots: [a, b] }: OrderWorld) =>
  `${await moves(a!, LEAVES)}; ${await moves(b!, LEAVES)}`
const roundOfC = ({ later, lots: [, , c] }: OrderWorld, random: Random) => later(random, [c!])

const OPENINGS: Opening[] = [
  {
    of: onePart,
    lost: LOST.number,
    before: ({ moves, lots: [, b] }) => moves(b!, LEAVES),
    then: async ({ later, moves, lots: [, b] }, random) =>
      `${await moves(b!, { mode: 'inherit' })}; ${await later(random, [b!])}`,
  },
  { of: ownParts, lost: LOST.issue, then: roundOfC },
  { of: onePart, lost: LOST.order, then: allLeave },
  { of: ownParts, lost: LOST.completion, then: roundOfC },
  { of: onePart, lost: LOST.line, then: ({ moves, lots: [, b] }) => moves(b!, LEAVES) },
  { of: ownParts, lost: LOST.stock, then: allLeave },
]

describe('wanted-by.service', () => {
  for (let seed = 1; seed <= runs('intake/wanted-orders'); seed += 1) {
    test(
      `a step of an order still to be done is never quiet, seed ${seed}`,
      { timeout: 300_000 },
      async (t) => {
        const opening = OPENINGS[(seed - 1) % OPENINGS.length]!
        const world = await orderWorld(t, opening)
        const { done, free, lots, nameOf, plannedFor, read, rounds, sends } = world
        const random = generator(seed)
        const history = opening.before ? [await opening.before(world)] : []
        await world.loseKinds(await world.start(lots.slice(0, 2)), opening.lost)
        history.push(`${opening.lost.join()} lost`)

        const check = async () => {
          const sent = new Map<string, Set<string>>()
          const able: string[] = []
          for (const lot of await free()) {
            const names = await sends(lot)
            // A lot refused for now still has its stock to be added.
            sent.set(lot, names ?? new Set([`stock of ${nameOf(lot)}`]))
            able.push(...(names ? [lot] : []))
          }
          const asking = new Set<string>()
          for (const round of done) {
            const run = await read(round)
            const states = await rounds.states(round.runId)
            for (const [key, name] of round.steps) {
              const step = run.supported_effects!.find(
                ({ operation_key }) => operation_key === key,
              )!
              const state = states.find(({ operationKey }) => operationKey === key)!
              const isAnswered = state.conflict === 'order_left_as_is'
              if (!neverMade(state) && !isAnswered) {
                continue
              }
              const said = `seed ${seed}: ${history.join('; ')}: ${name} of round ${round.number}`

              // Who took it up: a later round that planned the same, with one of this round's lots
              // unless the order itself is what it does that to.
              const isOfOrder = ['create_order', 'issue_order', 'complete_order'].includes(name)
              const after = done.filter(
                ({ number, steps, lots: had }) =>
                  number > round.number &&
                  [...steps.values()].includes(name) &&
                  (isOfOrder || had.some((lot) => round.lots.includes(lot))),
              )
              const taken = after.at(-1)?.number.toString()
              assert.strictEqual(step.prepared_again?.round_number, taken, `${said} is taken up`)

              // Who still wants it: each lot whose next round would send it.
              for (const lot of plannedFor(round, name)) {
                const isSent = Boolean(sent.get(lot)?.has(name))
                if (isSent) {
                  assert.include(step.wanted_by!, lot, `${said} is wanted by ${nameOf(lot)}`)
                }
                const isOffered = Boolean(step.may_prepare_again && step.wanted_by?.includes(lot))
                if (!taken && isSent && !isAnswered) {
                  assert.isTrue(isOffered, `${said} is offered to ${nameOf(lot)}`)
                }
              }

              // It is over for nobody while a lot it was for is still to be added.
              if (step.needs_nobody && !isAnswered) {
                for (const lot of plannedFor(round, name)) {
                  assert.isFalse(sent.has(lot), `${said} needs nobody, with ${nameOf(lot)} to add`)
                }
              }
              const isAsking = !step.prepared_again && !step.needs_nobody
              if (isAsking) {
                assert.isNotNull(roundNeed(run), `${said} keeps its round asking`)
                asking.add(name)
              }
              // What goes on an order this round made has to be done there, whatever its lots do now.
              const made =
                states.find(({ kind }) => kind === 'create_order')?.certainty === 'confirmed'
              if (
                !taken &&
                !isAnswered &&
                made &&
                ['issue_order', 'complete_order'].includes(name)
              ) {
                assert.isTrue(isAsking, `${said} is to be done on its order`)
              }
            }
          }
          for (const [lot, names] of sent) {
            for (const name of names) {
              const isPlanned = done.some(
                (round) =>
                  [...round.steps.values()].includes(name) && plannedFor(round, name).includes(lot),
              )
              if (isPlanned) {
                const said = `seed ${seed}: ${history.join('; ')}: ${name}, which ${nameOf(lot)} would send`
                assert.isTrue(asking.has(name), `${said}, is asked for`)
              }
            }
          }
          return able
        }

        await check()
        history.push(await opening.then(world, random))
        for (let step = 0; step < 2; step += 1) {
          const able = await check()
          history.push(await world.change(random, able))
        }
        await check()
      },
    )
  }
})
