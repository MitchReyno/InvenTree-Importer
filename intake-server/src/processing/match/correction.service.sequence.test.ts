import { assert, describe, test } from 'vitest'
import { check as checkSequences, fc } from '@invimport/test-kit/sequence'
import type { Finds } from '#test/support/examined-lot-match.ts'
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
  | { kind: 'settle'; finds: Finds }
  | {
      kind:
        | 'empty'
        | 'move'
        | 'unlink'
        | 'back'
        | 'newPart'
        | 'addStock'
        | 'fillGaps'
        | 'edit'
        | 'check'
        | 'leave'
        | 'return'
        | 'leaveOut'
    }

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
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('settle' as const),
      finds: fc.constantFrom(...(['nothing', 'part', 'changed', 'inactive'] as const)),
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({
      kind: fc.constantFrom(
        ...([
          'empty',
          'move',
          'unlink',
          'back',
          'newPart',
          'addStock',
          'fillGaps',
          'edit',
        ] as const),
        'check' as const,
        ...(['leave', 'return', 'leaveOut'] as const),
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

/** InvenTree's Part, which the store's lots can be on. */
const INVENTREE_PART = '144'

async function run(events: readonly Event[]) {
  const lot = operatorLotStore(undefined, 'now')
  await lot.examine(MPNS[0]!)
  await lot.settle()
  const kinds = [lot.identity().kind]
  const reads: string[] = []
  /** What each merged reading names, as the operator's draft would give it. */
  const named = new Map<string, string>()
  /** The decisions Match didn't take: it asks nothing now, or doesn't offer them. */
  const refused: string[] = []
  /** What the operator's draft gives, or gave before a New Part decision. */
  let given: string[] = []
  /** What each draft the operator filled in gives. */
  const gave = new Map<string | null, string[]>()
  /** Whether a New Part decision's draft has yet to be given one, so those before it stand. */
  let kept = false
  /** An add stock decision its photos left with, for what the lot still is. */
  let chosen = false
  /** Whether the last decision the operator gave was to leave the lot out. */
  let out = false

  for (const event of events) {
    const existing = lot.onExistingPart()
    const before = await held(lot)
    const hadStale = lot.hasStale()
    switch (event.kind) {
      case 'draft':
      case 'empty': {
        // Only a draft is filled in or cleared, and one is started filled in.
        if (existing || (event.kind === 'empty' && lot.on() === null)) {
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
        gave.set(lot.on(), given)
        break
      }
      case 'read': {
        const read = await lot.research(event)
        reads.push(read.outcome)
        if (read.outcome === 'merges') {
          named.set(read.id, `${event.maker} ${event.mpn}`)
        }
        break
      }
      case 'examine':
        // Without photos there is nothing for it to read.
        if (!lot.hasPhotos()) {
          continue
        }
        await lot.examine(event.mpn, event.maker)
        break
      case 'leave':
      case 'return': {
        if (lot.hasPhotos() === (event.kind === 'return')) {
          continue
        }
        const decided = existing ? lot.decision()?.decision : undefined
        await lot.photos(event.kind === 'return')
        if (before.identity.kind === 'examine' && decided) {
          const now = lot.decision()?.decision
          const stays = decided === 'add_stock' ? decided : undefined
          assert.strictEqual(now, stays, 'only add stock outlives the photos')
          chosen = stays !== undefined
        }
        break
      }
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
      case 'settle': {
        const unaware = lot.mayLearnInactive()
        await lot.settle(event.finds)
        if (event.finds === 'inactive' && unaware) {
          chosen = false
          assert.notStrictEqual(lot.decision()?.partPk, INVENTREE_PART, 'they are asked first')
        }
        break
      }
      case 'back':
        if (await lot.back()) {
          given = gave.get(lot.on())!
          kept = false
        }
        break
      case 'move':
      case 'unlink':
        given = []
        kept = false
        await lot[event.kind]()
        break
      case 'leaveOut':
        if ((await lot.leaveOut()) === 'refused') {
          refused.push(event.kind)
        } else {
          out = true
        }
        break
      default: {
        if ((await lot[event.kind]()) === 'refused') {
          refused.push(event.kind)
          break
        }
        out = false
        assert.strictEqual(lot.onExistingPart(), event.kind !== 'newPart', 'it decides the Part')
        // A draft left behind takes along what it only confirmed of Examine's identity.
        const leaves = event.kind !== 'newPart' || existing
        given = leaves && before.identity.kind === 'examine' ? [] : given
        kept = event.kind === 'newPart' && (existing || kept)
      }
    }
    chosen &&= ['leave', 'return', 'edit', 'check', 'settle'].includes(event.kind)
    if (chosen && event.kind === 'settle') {
      const stays = { decision: 'add_stock', partPk: INVENTREE_PART, images: 'stock' } as const
      assert.deepEqual(lot.decision(), stays, 'the choice of its Part is kept, and its Part read')
    }
    if (out) {
      assert.isTrue(lot.leftOut(), 'no work starts on a lot left out until the operator says so')
    }
    if (event.kind === 'edit' && !hadStale) {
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
    // Examine's next identity starts without what Research added to the one before.
    const begins = before.identity.kind === 'examine' && lot.identity().kind === 'operator'
    if (own && begins && event.kind !== 'examine' && lot.hasPhotos()) {
      const agreed = (before.identity.amendments ?? []).filter((id) => named.get(id) === own)
      const current = agreed.filter((id) => !lot.isStale(id))
      assert.includeMembers(lot.amendments(), current, 'a correction keeps what agrees with it')
    }
    const searched = JSON.stringify(lot.keys())
    for (const sku of given.filter((item) => item !== own)) {
      assert.include(searched, `"${sku}"`, 'Match searches with what the operator gives')
    }
    if (lot.identity().kind === 'operator') {
      assert.deepEqual(await lot.own(), given, 'a correction is what the operator gives now')
    }
    if (lot.onExistingPart()) {
      assert.isTrue(lot.offersItsPart(), 'a question offers the Part the lot is on')
    }
    assert.isTrue(lot.goesOn(), 'its question takes an answer, or something else moves it on')
    kinds.push(lot.identity().kind)
    assert.isFalse(await lot.sweep(), 'the sweep searches nothing again with nothing changed')
    if (!lot.hasStale()) {
      assert.isFalse(await lot.follow(), 'nor does an edit of something else')
    }
  }
  return { kinds, reads, refused }
}

const draft = (given: Draft = {}): Event => ({ kind: 'draft', name: 'A resistor', ...given })
const read = (given: Reading): Event => ({ kind: 'read', ...given })
const stale: Event = { kind: 'stale', at: 0 }
const examine = (named: string): Event => ({ kind: 'examine', mpn: named })
const plain = (kind: Exclude<Event['kind'], 'draft' | 'read' | 'examine' | 'stale' | 'settle'>) =>
  ({ kind }) as Event
const [empty, newPart, move] = [plain('empty'), plain('newPart'), plain('move')]
const [unlink, edit, check] = [plain('unlink'), plain('edit'), plain('check')]
const [addStock, fillGaps] = [plain('addStock'), plain('fillGaps')]
const [leave, back, leaveOut] = [plain('leave'), plain('return'), plain('leaveOut')]
/** These, each settled before the next: InvenTree has nothing, or the Part. */
const settled = (...events: Event[]) =>
  events.flatMap((event): Event[] => [event, { kind: 'settle', finds: 'nothing' }])
const settledOnPart = (...events: Event[]) =>
  events.flatMap((event): Event[] => [event, { kind: 'settle', finds: 'part' }])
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
  'kept when the lot is decided again as New Part, and Examine reads it again': settledOnPart(
    ...[corrected, fillGaps, newPart, examine('AA-10K')],
  ),
  'kept when the lot is decided again as New Part, and checked': settledOnPart(
    ...[corrected, fillGaps, newPart, check],
  ),
  'kept on InvenTree’s Part while its photos leave and come back': settledOnPart(
    ...[corrected, addStock, leave, back, examine('CC-33K')],
  ),
  'kept as New Part while its photos leave and come back': settledOnPart(
    ...[corrected, fillGaps, leave, newPart, back, examine('CC-33K')],
  ),
  'none of it theirs, as add stock, once its photos leave': settledOnPart(
    ...[check, addStock, leave, check, back],
  ),
  'none of it theirs, as a fill, once its photos leave': settledOnPart(
    ...[check, fillGaps, leave, newPart, back],
  ),
  'none of it theirs, as a fill, then added to the Part it is on': settledOnPart(
    ...[check, fillGaps, leave, addStock, check, back],
  ),
  'added to InvenTree’s Part, which then turns inactive, and added to it again': [
    ...settledOnPart(corrected, addStock),
    ...([check, { kind: 'settle', finds: 'inactive' }, addStock, check] as Event[]),
    { kind: 'settle', finds: 'inactive' },
  ],
  'withdrawn when the lot is taken off the draft that first only confirmed Examine': settled(
    ...[draft({ mpn: 'AA-10K' }), examine('CC-33K'), unlink],
  ),
  'left out, then its photos leave and it is checked': settled(
    ...[draft({ mpn: 'AA-10K', by: 'New Maker' }), leaveOut, leave, check, leaveOut, check],
  ),
  'left out, then another MPN is given and it is checked': settled(
    ...[leaveOut, corrected, check, leaveOut, check, back],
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
      const { kinds, reads, refused } = await run(events)
      assert.include(kinds, 'operator', 'the order makes a correction')
      assert.isEmpty(refused, 'each decision is taken')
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
