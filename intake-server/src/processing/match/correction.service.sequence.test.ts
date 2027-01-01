import { assert, describe, test } from 'vitest'
import { check as checkSequences, fc } from '@invimport/test-kit/sequence'
import { operatorLotStore, type Draft, type Reading } from '#test/support/operator-lot-store.ts'

/** Examine's part number, the two the operator corrects it to, and a closer one. */
const MPNS = ['AA-10K', 'BB-22K', 'CC-33K', 'BB-22K-T5']
const mpn = fc.constantFrom(...MPNS)
/** The names of the last two agree, though they are two companies. */
const maker = fc.constantFrom(
  ...['Yageo', 'New Maker', 'National Instruments', 'National Semiconductor'],
)

type Event =
  | ({ kind: 'draft' } & Draft)
  | ({ kind: 'read' } & Reading)
  | { kind: 'examine'; mpn: string; maker?: string }
  | { kind: 'stale'; at: number }
  | { kind: 'empty' | 'move' | 'newPart' | 'fillGaps' | 'edit' | 'check' | 'settle' }

const EVENTS: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('draft' as const),
      name: fc.constantFrom('A resistor', 'Renamed'),
      mpn: fc.option(mpn, { nil: undefined, freq: 2 }),
      from: fc.constantFrom('Yageo' as const, 'National Instruments' as const),
      by: fc.option(fc.constant('New Maker'), { nil: undefined, freq: 1 }),
      sku: fc.option(fc.constantFrom('S-1', 'S-2'), { nil: undefined, freq: 2 }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('read' as const),
      mpn,
      maker,
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('examine' as const), mpn, maker }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('stale' as const), at: fc.nat(2) }) },
  {
    weight: 8,
    arbitrary: fc.record({
      kind: fc.constantFrom(
        ...(['empty', 'move', 'newPart', 'fillGaps', 'edit', 'check', 'settle'] as const),
      ),
    }),
  },
)

/** Everything an edit that says nothing of the lot must leave as it was. */
const held = async (lot: ReturnType<typeof operatorLotStore>) => ({
  identity: lot.identity(),
  keys: lot.keys(),
  own: await lot.own(),
})

async function run(events: readonly Event[]) {
  const lot = operatorLotStore(undefined, 'now')
  await lot.examine(MPNS[0]!)
  await lot.settle()
  const kinds = [lot.identity().kind]
  const reads: string[] = []
  /** What the operator's draft gives, or gave before a New Part decision. */
  let given: string[] = []
  /** Whether a New Part decision's draft has yet to be given one, so those before it stand. */
  let kept = false

  for (const event of events) {
    const existing = lot.onExistingPart()
    const before = await held(lot)
    switch (event.kind) {
      case 'draft':
      case 'empty': {
        if (existing) {
          continue
        }
        const draft = event.kind === 'draft' ? event : undefined
        const gives = [
          ...(draft?.mpn ? [`${draft.by ?? draft.from ?? 'Yageo'} ${draft.mpn}`] : []),
          ...(draft?.sku ? [draft.sku] : []),
        ]
        given = gives.length || !kept ? gives : given
        kept &&= !gives.length
        await lot.draft(draft)
        break
      }
      case 'read':
        reads.push((await lot.research(event)).outcome)
        break
      case 'examine':
        await lot.examine(event.mpn, event.maker)
        break
      case 'stale': {
        const id = lot.amendments()[event.at]
        await (id ? lot.goesStale(id) : undefined)
        break
      }
      case 'check': {
        const asked = lot.asks()
        const checked = await lot.check()
        if (before.identity.kind === 'operator') {
          assert.include(
            asked ? ['searched', 'refused'] : ['searched'],
            checked,
            'it can be checked',
          )
        }
        break
      }
      case 'edit':
        await lot.follow()
        break
      case 'settle':
        await lot.settle()
        break
      default:
        // Match takes no decision while a search is still to settle.
        if (event.kind !== 'move' && lot.pending()) {
          continue
        }
        // A draft left behind takes along what it only confirmed of Examine's identity.
        if (event.kind === 'move' || before.identity.kind === 'examine') {
          given = event.kind === 'newPart' && !existing ? given : []
        }
        kept = event.kind === 'newPart' ? existing || kept : event.kind !== 'move' && kept
        await lot[event.kind]()
    }
    if (event.kind === 'edit') {
      assert.deepEqual(await held(lot), before, 'an edit of something else changes nothing')
    }
    if (before.identity.kind === 'operator' && given.length) {
      assert.strictEqual(lot.identity().kind, 'operator', 'Examine never undoes a correction')
    }
    const own = given.find((item) => item.includes(' '))
    if (own) {
      const { mpn: named, maker: by } = await lot.part()
      assert.strictEqual(`${by} ${named}`, own, 'the lot is what the operator says it is')
    }
    const searched = JSON.stringify(lot.keys())
    for (const sku of given.filter((item) => item !== own)) {
      assert.include(searched, `"${sku}"`, 'Match searches with what the operator gives')
    }
    if (lot.identity().kind === 'operator') {
      assert.deepEqual(await lot.own(), given, 'a correction is what the operator gives now')
      // With nothing to go by and no decision, only the operator's answer moves the lot on.
      const waiting =
        !lot.keys().some((key) => key.kind !== 'mpn' || key.manufacturer) && !lot.decided()
      const moves = lot.pending() || (waiting ? lot.asks() : lot.bound())
      assert.isTrue(moves, 'its question takes an answer, or a search is asked for')
    }
    kinds.push(lot.identity().kind)
    assert.isFalse(await lot.sweep(), 'the sweep searches nothing again with nothing changed')
    assert.isFalse(await lot.follow(), 'nor does an edit of something else')
  }
  return { kinds, reads }
}

const draft = (given: Draft = {}): Event => ({ kind: 'draft', name: 'A resistor', ...given })
const read = (given: Reading): Event => ({ kind: 'read', ...given })
const stale: Event = { kind: 'stale', at: 0 }
const examine = (named: string): Event => ({ kind: 'examine', mpn: named })
const [empty, newPart, move, edit, fillGaps, check, settle] = (
  ['empty', 'newPart', 'move', 'edit', 'fillGaps', 'check', 'settle'] as const
).map((kind): Event => ({ kind })) as [Event, Event, Event, Event, Event, Event, Event]
/** These, each settled before the next. */
const settled = (...events: Event[]) => events.flatMap((event) => [event, settle])
const corrected = draft({ mpn: 'BB-22K' })

const ORDERS: Record<string, Event[]> = {
  'withdrawn, then moved to another draft': settled(
    ...[corrected, draft(), move, draft({ name: 'Renamed' })],
  ),
  'withdrawn, then read by Research, then something else is edited': settled(
    ...[corrected, draft(), newPart, read({ mpn: 'CC-33K', maker: 'Yageo' }), edit],
  ),
  'unset with its whole draft': settled(corrected, empty),
  'its MPN taken back once Research has read the same': settled(
    draft({ mpn: 'BB-22K', by: 'New Maker', sku: 'S-1' }),
    ...[read({ mpn: 'BB-22K', maker: 'New Maker' }), draft({ sku: 'S-1' })],
  ),
  'kept when the lot is decided again as New Part, and Examine reads it again': settled(
    ...[corrected, fillGaps, newPart, examine('AA-10K')],
  ),
  'kept when the lot is decided again as New Part, and checked': settled(
    ...[corrected, fillGaps, newPart, check],
  ),
  'made when Examine reads it again as another part than its draft': settled(
    ...[draft({ mpn: 'AA-10K' }), examine('CC-33K')],
  ),
  'made when the reading its draft agreed with goes stale': settled(
    ...[examine('BB-22K'), read({ mpn: 'BB-22K-T5', maker: 'Yageo' })],
    ...[draft({ mpn: 'BB-22K-T5' }), stale],
  ),
}

describe('correction.service', () => {
  for (const [name, events] of Object.entries(ORDERS)) {
    test(`an operator’s correction of Examine’s lot, ${name}`, async () => {
      const { kinds, reads } = await run(events)
      assert.include(kinds, 'operator', 'the order makes a correction')
      assert.deepEqual([...new Set(reads)], reads.length ? ['merges'] : [], 'each reading acts')
    })
  }

  test('in any order, a correction lasts exactly until the operator withdraws it', async () => {
    await checkSequences(
      'intake/operator-corrections',
      'events',
      [fc.array(EVENTS, { minLength: 1, maxLength: 12 })],
      async (events) => {
        await run(events)
      },
    )
  })
})
