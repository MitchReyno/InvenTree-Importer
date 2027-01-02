import type { PoolClient } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import { captureLot, captureSnapshot, examineIdentity, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, PROPOSAL } from '#test/support/match-results.ts'
import { operatorLotStore } from '#test/support/operator-lot-store.ts'
import { judgedFields } from './operator-identity.service.ts'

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
    closer: 'New Maker AA-10K-T5 | asks | kept',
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

/**
 * A lot decided as New Part whose identifiers have this holder. Research read its earlier MPN
 * before the one the operator then confirmed, as it is asked about a reading of any other.
 */
async function heldBy(holder: string, readEarlier: boolean) {
  const lot = operatorLotStore()
  await lot.start(MPN)
  const by = holder.includes('drafted maker') ? 'New Maker' : undefined
  const maker = by ?? 'Yageo'
  const kept = holder.includes('kept from before')
  const onDraft = holder.includes('on the draft')
  const read = /^(both|Research)/.test(holder)
  const earlier = readEarlier && read
  if (!kept || earlier) {
    await lot.move()
  }
  const before = earlier ? await lot.research({ mpn: EARLIER, maker }) : undefined
  if (onDraft && !earlier) {
    await lot.draft({ mpn: MPN, by })
  }
  let found: string | undefined
  if (read) {
    const applied = await lot.research({ mpn: MPN, maker, ipn: 'IPN-9', alias: ALIAS })
    assert.ok(applied.outcome === 'merges')
    found = applied.id
  }
  if (earlier && (onDraft || kept)) {
    await lot.draft({ mpn: MPN, by })
  }
  if (earlier && kept) {
    await lot.addStock()
  }
  if (holder.includes('with a name')) {
    await lot.draft({})
  }
  await lot.newPart()
  if (before) {
    assert.ok(before.outcome === 'merges')
    assert.include(lot.amendments(), before.id, 'what was read earlier is still there')
  }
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

  test('findings go when the operator gives an earlier maker whose name only agrees', async () => {
    const lot = operatorLotStore()
    await lot.move()
    for (const maker of ['National Instruments', 'National', 'National Semiconductor']) {
      assert.strictEqual((await lot.research({ mpn: MPN, maker })).outcome, 'merges')
    }
    await lot.draft({ mpn: MPN, from: 'National Instruments' })
    assert.isEmpty(lot.amendments())
  })

  test('a decision goes when Research names the lot by what was its alias', async () => {
    const lot = operatorLotStore()
    await lot.move()
    const numbers = [EARLIER, MPN]
    await lot.research({ mpn: EARLIER, maker: 'Yageo', alias: MPN })
    for (const [alias, mpn] of [numbers, [...numbers].reverse(), numbers]) {
      await lot.newPart()
      await lot.research({ mpn: mpn!, maker: 'Yageo', alias })
      assert.deepEqual(await lot.part(), { mpn, maker: 'Yageo' })
      assert.isFalse(lot.stands())
    }
  })

  test('on a lot Examine identified, an MPN confirmed on the draft is the operator’s', async () => {
    const [part, draft_id, at] = [testId('9', 1), testId('7', 1), '2026-11-02T00:00:00.000Z']
    const category = {
      ...{ observation_id: testId('8', 1), target_context_id: testId('d', 1) },
      ...{ model: 'category' as const, pk: '81' },
    }
    const snapshot = captureSnapshot({
      revision: '2',
      lots: [captureLot({ id: LOT, origin: 'agent', part_subject_id: part })],
      parts: [
        {
          ...{ id: part, label: 'A resistor', revision: '1' },
          choice: {
            mode: 'create',
            spec: {
              ...{ name: 'A resistor', category, parameters: [], supplier: null, tags: [] },
              manufacturer: { company: { draft_id, kind: 'manufacturer' }, mpn: MPN },
            },
          },
        },
      ],
      catalogue_drafts: [
        {
          ...{ draft_id, kind: 'manufacturer', value: { name: 'New Maker' } },
          ...{ version: '1', actor_id: testId('e', 1), created_at: at },
        },
      ],
      observations: [
        {
          ...{ id: testId('8', 1), observed_at: at, label: 'Resistors' },
          ...{ target_context_id: testId('d', 1), model: 'category', pk: '81' },
          mapping: { kind: 'category' },
        },
      ],
    })
    const { pool } = fakePool([
      {
        match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
        reply: () => [{ value_bytes: Buffer.from(canonicalRecord(examineIdentity())) }],
      },
    ])
    const row = matchRow({ kind: 'examine', proposal_id: PROPOSAL })
    const fields = await judgedFields(pool as unknown as PoolClient, snapshot, row)
    assert.includeDeepMembers(
      fields.filter(({ stage }) => stage === 'operator'),
      [
        { field: 'mpn', value: MPN, stage: 'operator' },
        { field: 'manufacturer', value: 'New Maker', stage: 'operator' },
      ],
    )
  })

  test('a lot Examine once identified is merged as before, as its keys may be Examine’s', async () => {
    for (const examined of [false, true]) {
      const lot = operatorLotStore(undefined, examined)
      await lot.move()
      await lot.draft({ mpn: EARLIER })
      await lot.research({ mpn: EARLIER, maker: 'Yageo' })
      await lot.fillGaps()
      const closer = await lot.research({ mpn: MPN, maker: 'Yageo' })
      assert.strictEqual(closer.outcome, examined ? 'merges' : 'asks')
      assert.strictEqual((await lot.part()).mpn, examined ? MPN : EARLIER)
    }
  })

  test('no closer reading from before overrides the operator once the later one goes stale', async () => {
    for (const examined of [false, true]) {
      const lot = operatorLotStore(undefined, examined)
      await lot.move()
      await lot.research({ mpn: EARLIER, maker: 'Yageo' })
      await lot.research({ mpn: MPN, maker: 'Yageo' })
      const again = await lot.research({ mpn: EARLIER, maker: 'Yageo' })
      assert.ok(again.outcome === 'merges')
      await lot.draft({ mpn: EARLIER })
      await lot.goesStale(again.id)
      assert.deepEqual(await lot.part(), { mpn: EARLIER, maker: 'Yageo' })
      // The merge protects a lot Examine never identified, so nothing else has to go.
      assert.lengthOf(lot.amendments(), examined ? 0 : 2)
    }
  })

  test('nor when Research named another maker that agrees with the operator’s', async () => {
    for (const examined of [false, true]) {
      const lot = operatorLotStore(undefined, examined)
      const maker = 'National Instruments'
      await lot.move()
      await lot.research({ mpn: EARLIER, maker })
      await lot.research({ mpn: MPN, maker })
      const again = await lot.research({ mpn: EARLIER, maker })
      assert.ok(again.outcome === 'merges')
      await lot.draft({ mpn: EARLIER, from: maker })
      await lot.research({ maker: 'National Semiconductor' })
      await lot.goesStale(again.id)
      assert.strictEqual((await lot.part()).mpn, EARLIER)
    }
  })

  test('findings on a lot Examine once identified stay only while its search keys do', async () => {
    const lot = operatorLotStore(undefined, true)
    await lot.move()
    const read = await lot.research({ mpn: MPN, maker: 'New Maker', ipn: 'IPN-9' })
    assert.ok(read.outcome === 'merges')
    await lot.draft({ mpn: MPN, by: 'New Maker' })
    assert.deepEqual(lot.amendments(), [read.id])
    await lot.draft({ mpn: MPN, by: 'New Maker', sku: 'SHOP-22K' })
    assert.isEmpty(lot.amendments())
  })

  test('a reading that goes stale takes no current one with it, nor the decision', async () => {
    for (const examined of [false, true]) {
      const lot = operatorLotStore(undefined, examined)
      await lot.move()
      await lot.draft({ mpn: MPN, from: 'National Instruments' })
      const reading = { mpn: MPN, maker: 'National Semiconductor', ipn: 'IPN-9' }
      const [first, second] = [await lot.research(reading), await lot.research(reading)]
      assert.ok(first.outcome === 'merges' && second.outcome === 'merges')
      await lot.newPart()
      await lot.goesStale(first.id)
      assert.deepEqual(lot.amendments(), [second.id])
      assert.isTrue(lot.stands())
    }
  })

  test('no maker that only agrees replaces one the operator gave a lot Examine identified', async () => {
    const [theirs, other] = ['National Instruments', 'National Semiconductor']
    for (const mpn of [MPN, 'OTHER-1']) {
      const lot = operatorLotStore(undefined, 'now')
      await lot.examine(MPN, theirs)
      await lot.settle()
      await lot.draft({ mpn, from: 'National Instruments' })
      // Confirming what Examine said leaves the identity Examine's. Another MPN corrects it.
      assert.strictEqual(lot.identity().kind, mpn === MPN ? 'examine' : 'operator')
      await lot.settle()
      const read = await lot.research({ mpn, maker: other })
      assert.strictEqual(read.outcome, 'merges')
      assert.deepEqual(await lot.part(), { mpn, maker: theirs })
      await lot.examine(mpn, other)
      assert.deepEqual(await lot.part(), { mpn, maker: theirs }, 'nor does Examine’s next reading')
    }
  })

  test('correcting Examine’s identity keeps what Research found that says nothing else', async () => {
    const lot = operatorLotStore(undefined, 'now')
    await lot.examine('OTHER-1')
    await lot.settle()
    for (const read of [{ ipn: 'IPN-9' }, { mpn: 'OTHER-1' }]) {
      assert.strictEqual((await lot.research({ maker: 'Yageo', ...read })).outcome, 'merges')
      await lot.settle()
    }
    const [ipn] = lot.amendments()
    await lot.draft({ mpn: MPN })
    assert.deepEqual(lot.identity(), { kind: 'operator', revision: '1', amendments: [ipn] })
    assert.deepEqual(await lot.own(), [`Yageo ${MPN}`])
    assert.include(JSON.stringify(lot.keys()), 'IPN-9')
  })

  test('on an existing Part, a closer MPN than a corrected one is asked about', async () => {
    const lot = operatorLotStore(undefined, 'now')
    await lot.examine('OTHER-1')
    await lot.draft({ mpn: MPN })
    await lot.settle()
    await lot.research({ mpn: MPN, maker: 'Yageo' })
    await lot.settle('part')
    await lot.fillGaps()
    assert.strictEqual((await lot.research({ mpn: `${MPN}-R`, maker: 'Yageo' })).outcome, 'asks')
  })
})
