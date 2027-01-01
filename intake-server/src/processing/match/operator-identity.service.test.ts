import { assert, describe, test } from 'vitest'
import { operatorLotStore } from '#test/support/operator-lot-store.ts'

const MPN = 'AA-10K-T5'
/** What Research read before that, and another number it gave for the same part. */
const [EARLIER, ALIAS] = ['AA-10K', 'ALT-10K']

/**
 * What each event leaves of the identifiers each holder has: whose they are, whether New Part is
 * still for what the lot is searched by (or Research's reading is asked about), and whether what
 * Research found stays. Design DA-5 says why.
 */
const CELLS = {
  'the operator, kept from before': {
    type: 'SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | stands | none',
    'take back': 'Yageo AA-10K-T5 | stands | none',
    'keep name': 'Yageo AA-10K-T5 | stands | none',
    rename: 'Yageo AA-10K-T5 | stands | none',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | lapses | none',
    'decide again': 'Yageo AA-10K-T5 | stands | none',
    closer: 'Yageo AA-10K-T5 | asks | none',
    stale: 'Yageo AA-10K-T5 | stands | none',
  },
  'the operator, on the draft': {
    type: 'Yageo AA-10K-T5 + SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | stands | none',
    'take back': 'nobody | lapses | none',
    'keep name': 'nobody | lapses | none',
    rename: 'Yageo AA-10K-T5 | stands | none',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | lapses | none',
    'decide again': 'Yageo AA-10K-T5 | stands | none',
    closer: 'Yageo AA-10K-T5 | asks | none',
    stale: 'Yageo AA-10K-T5 | stands | none',
  },
  'the operator, on the draft, by a drafted maker': {
    type: 'New Maker AA-10K-T5 + SHOP-22K | lapses | none',
    confirm: 'New Maker AA-10K-T5 | stands | none',
    'take back': 'nobody | lapses | none',
    'keep name': 'nobody | lapses | none',
    rename: 'New Maker AA-10K-T5 | stands | none',
    replace: 'New Maker OTHER-1 | lapses | none',
    'give its alias': 'New Maker ALT-10K | lapses | none',
    'give what was read earlier': 'New Maker AA-10K | lapses | none',
    move: 'nobody | lapses | none',
    'decide again': 'New Maker AA-10K-T5 | stands | none',
    closer: 'New Maker AA-10K-T5 | asks | none',
    stale: 'New Maker AA-10K-T5 | stands | none',
  },
  Research: {
    type: 'SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | lapses | kept',
    'take back': 'nobody | stands | kept',
    'keep name': 'nobody | lapses | kept',
    rename: 'nobody | lapses | kept',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | stands | kept',
    'decide again': 'nobody | stands | kept',
    closer: 'nobody | lapses | kept',
    stale: 'nobody | lapses | none',
  },
  'Research, by a drafted maker': {
    type: 'SHOP-22K | lapses | none',
    confirm: 'New Maker AA-10K-T5 | stands | kept',
    'take back': 'nobody | stands | kept',
    'keep name': 'nobody | lapses | kept',
    rename: 'nobody | lapses | kept',
    replace: 'New Maker OTHER-1 | lapses | none',
    'give its alias': 'New Maker ALT-10K | lapses | none',
    'give what was read earlier': 'New Maker AA-10K | lapses | none',
    move: 'nobody | stands | kept',
    'decide again': 'nobody | stands | kept',
    closer: 'nobody | lapses | kept',
    stale: 'nobody | lapses | none',
  },
  'Research, on a draft with a name': {
    type: 'SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | lapses | kept',
    'take back': 'nobody | lapses | kept',
    'keep name': 'nobody | stands | kept',
    rename: 'nobody | lapses | kept',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | lapses | kept',
    'decide again': 'nobody | stands | kept',
    closer: 'nobody | lapses | kept',
    stale: 'nobody | lapses | none',
  },
  'both, the operator’s kept from before': {
    type: 'SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | stands | kept',
    'take back': 'Yageo AA-10K-T5 | stands | kept',
    'keep name': 'Yageo AA-10K-T5 | stands | kept',
    rename: 'Yageo AA-10K-T5 | stands | kept',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | lapses | kept',
    'decide again': 'Yageo AA-10K-T5 | stands | kept',
    closer: 'Yageo AA-10K-T5 | asks | kept',
    stale: 'Yageo AA-10K-T5 | lapses | none',
  },
  'both, the operator’s on the draft': {
    type: 'Yageo AA-10K-T5 + SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | stands | kept',
    'take back': 'nobody | lapses | kept',
    'keep name': 'nobody | lapses | kept',
    rename: 'Yageo AA-10K-T5 | stands | kept',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | lapses | kept',
    'decide again': 'Yageo AA-10K-T5 | stands | kept',
    closer: 'Yageo AA-10K-T5 | asks | kept',
    stale: 'Yageo AA-10K-T5 | lapses | none',
  },
  'both, the operator’s on the draft, by a drafted maker': {
    type: 'New Maker AA-10K-T5 + SHOP-22K | lapses | none',
    confirm: 'New Maker AA-10K-T5 | stands | kept',
    'take back': 'nobody | stands | kept',
    'keep name': 'nobody | lapses | kept',
    rename: 'New Maker AA-10K-T5 | stands | kept',
    replace: 'New Maker OTHER-1 | lapses | none',
    'give its alias': 'New Maker ALT-10K | lapses | none',
    'give what was read earlier': 'New Maker AA-10K | lapses | none',
    move: 'nobody | stands | kept',
    'decide again': 'New Maker AA-10K-T5 | stands | kept',
    closer: 'New Maker AA-10K-T5 | lapses | kept',
    stale: 'New Maker AA-10K-T5 | lapses | none',
  },
  nobody: {
    type: 'SHOP-22K | lapses | none',
    confirm: 'Yageo AA-10K-T5 | lapses | none',
    'take back': 'nobody | stands | none',
    'keep name': 'nobody | lapses | none',
    rename: 'nobody | lapses | none',
    replace: 'Yageo OTHER-1 | lapses | none',
    'give its alias': 'Yageo ALT-10K | lapses | none',
    'give what was read earlier': 'Yageo AA-10K | lapses | none',
    move: 'nobody | stands | none',
    'decide again': 'nobody | stands | none',
    closer: 'nobody | lapses | none',
    stale: 'nobody | stands | none',
  },
} as const

/** A lot decided as New Part whose identifiers have this holder. */
async function heldBy(holder: string, readEarlier: boolean) {
  const lot = operatorLotStore()
  await lot.start(MPN)
  const by = holder.includes('drafted maker') ? 'New Maker' : undefined
  const maker = by ?? 'Yageo'
  const onDraft = holder.includes('on the draft')
  const read = /^(both|Research)/.test(holder)
  if (!holder.includes('kept from before')) {
    await lot.move()
  }
  if (readEarlier && read) {
    await lot.research({ mpn: EARLIER, maker })
  }
  if (onDraft) {
    await lot.draft({ mpn: MPN, by })
  }
  let found: string | undefined
  if (read) {
    const applied = await lot.research({ mpn: MPN, maker, ipn: 'IPN-9', alias: ALIAS })
    assert.ok(applied.outcome === 'merges')
    found = applied.id
  }
  if (holder.includes('with a name')) {
    await lot.draft({})
  }
  await lot.newPart()
  return { ...lot, by, maker, found, typed: onDraft ? MPN : undefined }
}

type Lot = Awaited<ReturnType<typeof heldBy>>

const EVENTS: Record<string, (lot: Lot) => Promise<unknown>> = {
  type: ({ draft, typed, by }) => draft({ mpn: typed, by, sku: 'SHOP-22K' }),
  confirm: ({ draft, by }) => draft({ mpn: MPN, by }),
  'take back': ({ draft }) => draft(undefined),
  'keep name': ({ draft }) => draft({}),
  rename: ({ draft, typed, by }) => draft({ name: 'Renamed', mpn: typed, by }),
  replace: ({ draft, by }) => draft({ mpn: 'OTHER-1', by }),
  'give its alias': ({ draft, by }) => draft({ mpn: ALIAS, by }),
  'give what was read earlier': ({ draft, by }) => draft({ mpn: EARLIER, by }),
  move: ({ move }) => move(),
  'decide again': ({ newPart }) => newPart(),
  closer: async ({ research, maker }) =>
    (await research({ mpn: `${MPN}-R`, maker })).outcome === 'asks' ? 'asks' : undefined,
  stale: async ({ found, goesStale }) => {
    if (found) {
      await goesStale(found)
    }
  },
}

describe('operator-identity.service', () => {
  for (const [holder, cells] of Object.entries(CELLS)) {
    test(`what each event leaves of identifiers held by ${holder}`, async () => {
      const left: Record<string, string> = {}
      for (const [event, happens] of Object.entries(EVENTS)) {
        const lot = await heldBy(holder, event === 'give what was read earlier')
        const asked = await happens(lot)
        const own = await lot.own()
        left[event] = [
          own.join(' + ') || 'nobody',
          asked ?? (lot.stands() ? 'stands' : 'lapses'),
          lot.found && lot.amendments().includes(lot.found) ? 'kept' : 'none',
        ].join(' | ')
        assert.isFalse(await lot.follow(), `${event}: searched again with nothing changed`)
      }
      assert.deepEqual(left, { ...cells })
    })
  }

  test('a name a draft gave goes with that draft’s fields, decided or not', async () => {
    for (const decided of [false, true]) {
      const lot = operatorLotStore()
      await lot.move()
      await lot.draft({ name: 'BC547B' })
      assert.strictEqual((await lot.part()).mpn, 'BC547B')
      if (decided) {
        await lot.newPart()
      }
      await lot.draft(undefined)
      assert.isUndefined((await lot.part()).mpn, String(decided))
    }
  })

  test('an MPN the operator takes back is Research’s to refine, and nobody’s once that goes stale', async () => {
    const lot = await heldBy('both, the operator’s on the draft, by a drafted maker', false)
    await lot.draft(undefined)
    assert.isTrue(lot.stands())
    const refined = await lot.research({ mpn: `${MPN}-R`, maker: lot.maker })
    assert.ok(refined.outcome === 'merges')
    assert.strictEqual((await lot.part()).mpn, `${MPN}-R`)
    for (const id of [refined.id, lot.found!]) {
      await lot.goesStale(id)
    }
    assert.isUndefined((await lot.part()).mpn)
    assert.isEmpty(await lot.own())
  })
})
