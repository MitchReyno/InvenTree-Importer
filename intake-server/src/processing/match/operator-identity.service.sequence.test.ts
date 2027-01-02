import { assert, describe, test, vi } from 'vitest'
import { sameCompanyName } from '@invimport/contracts'
import { check, fc } from '@invimport/test-kit/sequence'
import { operatorLotStore, type Draft, type Reading } from '#test/support/operator-lot-store.ts'

// Each step reads the same stored text many times, and checking it is most of a step. It is checked
// in full once, and then only parsed.
vi.mock('@invimport/contracts/json', async (original) => {
  const json = await original<typeof import('@invimport/contracts/json')>()
  const checked = new Set<string>()
  const strictJson = (text: string, maxBytes?: number) => {
    if (maxBytes !== undefined) {
      return json.strictJson(text, maxBytes)
    }
    if (checked.has(text)) {
      return JSON.parse(text) as unknown
    }
    const value = json.strictJson(text)
    checked.add(text)
    return value
  }
  return { ...json, strictJson }
})

/** A part number, a closer one, one Research also gives as its alias, and another part's. */
const MPNS = ['AA-10K', 'AA-10K-T5', 'ALT-10K', 'OTHER-1']
const mpn = fc.constantFrom(...MPNS)
/** No identifier: a draft saved with it gives no SKU. */
const MADE_UP = 'NO-SKU-1A2B3C4D'
const rarely = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined, freq: 2 })

const EVENTS: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('draft' as const),
      name: fc.constantFrom('A resistor', 'Renamed'),
      mpn: fc.option(mpn, { nil: undefined, freq: 4 }),
      // The maker InvenTree has is Yageo: a draft can name a new one the same.
      by: rarely(fc.constantFrom('New Maker', 'Yageo')),
      from: fc.constantFrom('Yageo', 'National Instruments'),
      sku: rarely(fc.constantFrom('S-1', 'S-2', MADE_UP)),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('read' as const),
      mpn: fc.option(mpn, { nil: undefined, freq: 6 }),
      // "National" agrees with both of the others that start with it, which are two companies.
      maker: fc.constantFrom(
        ...['Yageo', 'New Maker', 'National Instruments', 'National', 'National Semiconductor'],
      ),
      ipn: rarely(fc.constant('IPN-9')),
      alias: rarely(mpn),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('stale' as const), at: fc.nat(2) }) },
  {
    weight: 9,
    arbitrary: fc.record({
      kind: fc.constantFrom(
        ...([
          'newPart',
          'newPart',
          'empty',
          'move',
          'addStock',
          'fillGaps',
          'edit',
          'settle',
        ] as const),
      ),
    }),
  },
)
type Event =
  | ({ kind: 'draft' } & Draft)
  | ({ kind: 'read' } & Reading)
  | { kind: 'stale'; at: number }
  | { kind: 'newPart' | 'empty' | 'move' | 'addStock' | 'fillGaps' | 'edit' | 'settle' }

async function run([kept, events]: readonly [boolean, readonly Event[]]) {
  const lot = operatorLotStore()
  /** What the operator gave last, and whether the lot's draft was ever given one. */
  let own: { mpn?: string; maker?: string; sku?: string } = {}
  let given = false
  /** The reading merged last, while it's current. */
  let reading: (Reading & { id: string }) | undefined

  if (kept) {
    own = { mpn: MPNS[0], maker: 'Yageo' }
    await lot.start(MPNS[0]!)
  } else {
    await lot.move()
  }

  const gives = ({ name, mpn: gave, from, by, sku: typed }: Draft = {}) => {
    const sku = typed === MADE_UP ? undefined : typed
    if (gave || sku) {
      own = { mpn: gave, maker: gave && (by ?? from ?? 'Yageo'), sku }
      given = true
    } else if (given) {
      own = {}
    }
    return lot.draft(name ? { name, mpn: gave, from, by, sku: typed } : undefined)
  }
  /** Whether the operator gives nothing but what Research read last. */
  const sameAsRead = () =>
    !own.sku && (!own.mpn || (own.mpn === reading?.mpn && own.maker === reading.maker))

  /** Whether the event could change the lot. */
  const act = async (event: Event): Promise<boolean> => {
    if (event.kind === 'read') {
      const applied = await lot.research(event)
      if (applied.outcome !== 'refused' && own.mpn && event.mpn && event.mpn !== own.mpn) {
        assert.strictEqual(
          applied.outcome,
          'asks',
          'another MPN than the operator’s is asked about',
        )
      }
      if (applied.outcome === 'merges') {
        reading = { ...event, id: applied.id }
      }
      return applied.outcome !== 'refused'
    }
    if (event.kind === 'stale') {
      const id = lot.amendments()[event.at]
      if (id) {
        await lot.goesStale(id)
      }
      return id !== undefined
    }
    const existing = lot.onExistingPart()
    if (event.kind === 'draft' || event.kind === 'empty') {
      // An existing Part has no draft to fill in.
      await (existing ? undefined : gives(event.kind === 'draft' ? event : undefined))
      return !existing
    }
    if (event.kind === 'edit') {
      return lot.follow()
    }
    if (event.kind === 'settle') {
      await lot.settle()
    } else {
      if (event.kind === 'move') {
        own = {}
      }
      given = event.kind === 'newPart' && !existing && given
      await lot[event.kind]()
    }
    return true
  }

  let checked = false
  for (const event of events) {
    const held = reading && lot.amendments().includes(reading.id) && sameAsRead()
    const changed = await act(event)
    if (checked && !changed) {
      // The checks below passed on the lot as it still is.
      continue
    }
    checked = true
    const theirs = [...(own.mpn ? [`${own.maker} ${own.mpn}`] : []), ...(own.sku ? [own.sku] : [])]
    assert.deepEqual(await lot.own(), theirs, 'the operator’s are the last they gave')
    if (own.mpn) {
      const { mpn: named, maker } = await lot.part()
      assert.strictEqual(named, own.mpn, 'no finding overrides the operator’s MPN')
      // A reading can shorten or lengthen the same maker's name.
      const same = sameCompanyName(String(maker), own.maker!)
      assert.isTrue(same, `no finding overrides the operator’s maker: ${maker}, ${own.maker}`)
    }
    if (held && sameAsRead() && event.kind !== 'stale' && event.kind !== 'read') {
      assert.include(lot.amendments(), reading!.id, 'a change of owner keeps what Research found')
    }
    assert.isFalse(await lot.follow(), 'nothing is searched again with nothing changed')
  }
}

const draft = (given: Draft = {}): Event => ({ kind: 'draft', name: 'A resistor', ...given })
const read = (given: Reading): Event => ({ kind: 'read', ...given })
const stale = (at: number): Event => ({ kind: 'stale', at })
const [addStock, fillGaps, newPart, empty, move, edit] = (
  ['addStock', 'fillGaps', 'newPart', 'empty', 'move', 'edit'] as const
).map((kind): Event => ({ kind })) as [Event, Event, Event, Event, Event, Event]
const [clear, madeUp] = [draft(), draft({ sku: MADE_UP })]
const [supply, drafted] = [draft({ sku: 'S-1' }), { mpn: 'NM-10K', by: 'New Maker' }]
const both = draft({ mpn: MPNS[0], sku: 'S-2' })
const reading = { mpn: 'NM-10K', maker: 'New Maker', ipn: 'IPN-9' }
const byMaker = (maker: string) => read({ mpn: 'NM-10K', maker })

/** Orders chance seldom gives, each on a lot whose identifiers a decision kept. */
const ORDERS: Record<string, Event[]> = {
  'a made-up SKU, before and after a move to InvenTree’s Part': [
    ...[madeUp, clear, addStock, newPart, madeUp, empty],
  ],
  'Research repeats the kept MPN, then closes in': [
    ...[read({ mpn: MPNS[0]!, maker: 'Yageo' }), newPart, read({ mpn: MPNS[1]!, maker: 'Yageo' })],
  ],
  'a drafted maker’s MPN, kept': [draft(drafted), empty, draft(drafted), addStock, newPart, empty],
  'a supplier’s number, kept': [
    ...[supply, addStock, newPart, clear, madeUp, empty, draft({ sku: 'S-2' }), clear],
  ],
  'both, kept': [both, addStock, newPart, empty, edit, clear, supply, clear],
  'an MPN both gave is taken back, and the lot moved': [
    ...[draft(drafted), read(reading), empty, move, edit, newPart],
    ...[read({ ...reading, mpn: 'NM-10K-T5' }), stale(1), stale(0)],
  ],
  'an MPN both gave is taken back, and given again': [
    ...[draft(drafted), read(reading), empty, newPart, draft(drafted)],
  ],
  'the operator confirms what Research read, and takes it back': [
    ...[move, newPart, read(reading), draft(drafted), empty, draft(drafted), clear, move],
  ],
  'the operator confirms the first of three makers, each of which agrees with the one before': [
    ...[move, ...['National Instruments', 'National', 'National Semiconductor'].map(byMaker)],
    ...[draft({ mpn: 'NM-10K', from: 'National Instruments' }), edit],
  ],
  'an earlier, closer reading outlives the one the operator confirmed': [
    ...[move, read(reading), read({ ...reading, mpn: 'NM-10K-T5' }), read(reading)],
    ...[draft(drafted), stale(2), edit],
  ],
  'Research closes in on a drafted maker’s MPN it has repeated': [
    ...[move, draft(drafted), read(reading), read({ ...reading, mpn: 'NM-10K-T5' })],
  ],
  'Research repeats an MPN, and closes in once the lot is on InvenTree’s Part': [
    ...[read({ mpn: MPNS[0]!, maker: 'Yageo' }), fillGaps],
    read({ mpn: MPNS[1]!, maker: 'Yageo' }),
  ],
  'Research names a maker whose name only agrees with the operator’s': [
    ...[move, draft({ mpn: 'NM-10K', from: 'National Instruments' })],
    byMaker('National Semiconductor'),
  ],
  'the operator gives an alias Research read, then the MPN': [
    ...[move, read({ ...reading, alias: 'ALT-10K' }), draft(drafted)],
    ...[draft({ mpn: 'ALT-10K', by: 'New Maker' }), draft(drafted)],
  ],
}

describe('operator-identity.service', () => {
  for (const [name, events] of Object.entries(ORDERS)) {
    test(`the lot’s identifiers are the last the operator gave: ${name}`, () => run([true, events]))
  }

  test('in any order, no finding Match keeps overrides an identifier the operator gave', async () => {
    await check(
      'intake/operator-identity',
      'events',
      [fc.tuple(fc.boolean(), fc.array(EVENTS, { minLength: 3, maxLength: 12 }))],
      run,
    )
  })
})
