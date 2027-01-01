import { assert, describe, test } from 'vitest'
import { check as checkSequences, fc } from '@invimport/test-kit/sequence'
import { operatorLotStore, type Draft, type Reading } from '#test/support/operator-lot-store.ts'

/** Examine's part number, the two the operator corrects it to, and a closer one. */
const MPNS = ['AA-10K', 'BB-22K', 'CC-33K', 'BB-22K-T5']
const mpn = fc.constantFrom(...MPNS)

type Event =
  | ({ kind: 'draft' } & Draft)
  | ({ kind: 'read' } & Reading)
  | { kind: 'examine'; mpn: string }
  | { kind: 'stale'; at: number }
  | { kind: 'empty' | 'move' | 'newPart' | 'fillGaps' | 'edit' | 'check' | 'settle' }

const EVENTS: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('draft' as const),
      name: fc.constantFrom('A resistor', 'Renamed'),
      mpn: fc.option(mpn, { nil: undefined, freq: 2 }),
      by: fc.option(fc.constant('New Maker'), { nil: undefined, freq: 1 }),
      sku: fc.option(fc.constantFrom('S-1', 'S-2'), { nil: undefined, freq: 2 }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('read' as const),
      mpn,
      maker: fc.constantFrom('Yageo', 'New Maker'),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('examine' as const), mpn }) },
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
          ...(draft?.mpn ? [`${draft.by ?? 'Yageo'} ${draft.mpn}`] : []),
          ...(draft?.sku ? [draft.sku] : []),
        ]
        given = gives.length || !kept ? gives : given
        kept &&= !gives.length
        await lot.draft(draft)
        break
      }
      case 'read':
        await lot.research(event)
        break
      case 'examine':
        await lot.examine(event.mpn)
        // TODO(#1880): only an edit notices that it contradicts the operator's draft.
        await lot.follow()
        break
      case 'stale': {
        const id = lot.amendments()[event.at]
        await (id ? lot.goesStale(id) : undefined)
        break
      }
      case 'check':
        if (before.identity.kind === 'operator') {
          assert.isTrue(await lot.check(), 'Check again has something to search with')
        } else {
          await lot.check()
        }
        break
      case 'edit':
        await lot.follow()
        break
      default:
        given = event.kind === 'move' ? [] : given
        kept = event.kind === 'newPart' ? existing || kept : event.kind !== 'move' && kept
        await lot[event.kind]()
    }
    if (event.kind === 'edit') {
      assert.deepEqual(await held(lot), before, 'an edit of something else changes nothing')
    }
    if (before.identity.kind === 'operator' && given.length) {
      assert.strictEqual(lot.identity().kind, 'operator', 'Examine never undoes a correction')
    }
    if (lot.identity().kind === 'operator') {
      assert.deepEqual(await lot.own(), given, 'a correction is what the operator gives now')
      const own = given.find((item) => item.includes(' '))
      if (own) {
        const { mpn: named, maker } = await lot.part()
        assert.strictEqual(`${maker} ${named}`, own, 'no finding overrides a correction')
      }
      assert.isTrue(lot.bound(), 'its question takes an answer, or a search is asked for')
    }
    assert.isFalse(await lot.follow(), 'nothing is searched again with nothing changed')
  }
}

const draft = (given: Draft = {}): Event => ({ kind: 'draft', name: 'A resistor', ...given })
const read = (given: Reading): Event => ({ kind: 'read', ...given })
const [empty, newPart, move, edit, fillGaps, check] = (
  ['empty', 'newPart', 'move', 'edit', 'fillGaps', 'check'] as const
).map((kind): Event => ({ kind })) as [Event, Event, Event, Event, Event, Event]
const corrected = draft({ mpn: 'BB-22K' })
const examineAgain: Event = { kind: 'examine', mpn: 'AA-10K' }

const ORDERS: Record<string, Event[]> = {
  'withdrawn, then moved to another draft': [corrected, draft(), move, draft({ name: 'Renamed' })],
  'withdrawn, then read by Research, then something else is edited': [
    ...[corrected, draft(), newPart, read({ mpn: 'CC-33K', maker: 'Yageo' }), edit],
  ],
  'unset with its whole draft': [corrected, empty],
  'its MPN taken back once Research has read the same': [
    draft({ mpn: 'BB-22K', by: 'New Maker', sku: 'S-1' }),
    ...[read({ mpn: 'BB-22K', maker: 'New Maker' }), draft({ sku: 'S-1' })],
  ],
  'kept when the lot is decided again as New Part, and Examine reads it again': [
    ...[corrected, fillGaps, newPart, examineAgain],
  ],
  'kept when the lot is decided again as New Part, and checked': [
    ...[corrected, fillGaps, newPart, check],
  ],
}

describe('correction.service', () => {
  for (const [name, events] of Object.entries(ORDERS)) {
    test(`an operator’s correction of Examine’s lot, ${name}`, () => run(events))
  }

  test('in any order, a correction lasts exactly until the operator withdraws it', async () => {
    await checkSequences(
      'intake/operator-corrections',
      'events',
      [fc.array(EVENTS, { minLength: 1, maxLength: 12 })],
      run,
    )
  })
})
