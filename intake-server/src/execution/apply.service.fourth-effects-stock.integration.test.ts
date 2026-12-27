import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { linkEffectKey } from '#/execution/effects/stock-steps.ts'
import { fourthEffectsFixture, keyHash, type FourthEffects } from '#test/support/fourth-effects.ts'
import {
  image,
  intentKind,
  stateOf,
  offer,
  deferredLink,
  oneKeyOnOneItem,
} from '#test/support/fourth-effects-runs.ts'

useSystemClock()

describe('applying a /4 stock line', () => {
  /** The stock line's own requests: scans, links, the create and item reads, in order. */
  const STOCK_STEP = /^\/api\/(barcode\/(link\/)?|stock\/([1-9][0-9]*\/)?)$/

  async function stockSteps(f: FourthEffects) {
    return (await f.requests())
      .filter((record) => STOCK_STEP.test(record.path))
      .map((record) => `${record.method} ${record.path.replace(/\/[1-9][0-9]*\//, '/<pk>/')}`)
  }

  test('an attributed /4 stock line scans, creates without a barcode, links and reads back', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      assert.deepEqual(await stockSteps(f), [
        'POST /api/barcode/',
        'POST /api/stock/',
        'GET /api/stock/<pk>/',
        'POST /api/barcode/link/',
        'POST /api/barcode/',
      ])
      const [create] = await f.requests('POST', '/api/stock/')
      const sent = JSON.parse(create.body.toString('utf8'))
      assert.strictEqual('barcode' in sent, false, 'the create carries no barcode')
      assert.strictEqual(sent.quantity, '17')
      const items = await f.fixture.fake.items()
      assert.strictEqual(items.length, 1)
      assert.strictEqual(items[0].barcode_hash, keyHash(f.stock('a').barcode))
      const stock = await stateOf(f, runId, f.capture.a.id)
      const link = await stateOf(f, runId, linkEffectKey(f.capture.a.id))
      assert.deepEqual([stock.certainty, stock.remotePks], ['confirmed', [items[0].pk]])
      assert.deepEqual([link.certainty, link.remotePks], ['confirmed', [items[0].pk]])
    } finally {
      await f.dispose()
    }
  })

  test('a stock create answered as a one-element list confirms a decimal quantity', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve({ operations: [f.stock('a', { quantity: '2.5' })] })
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.strictEqual(stock.certainty, 'confirmed')
    } finally {
      await f.dispose()
    }
  })

  test('several rows returned keep both PKs unknown and send no link', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      await f.fixture.fake.fault('stock_two_rows')
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'recovery_required')
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.strictEqual(stock.certainty, 'unknown')
      assert.deepEqual(
        stock.remotePks,
        (await f.fixture.fake.items()).map((item) => item.pk),
      )
      assert.strictEqual(stock.remotePks.length, 2)
      assert.deepEqual(await f.requests('POST', '/api/barcode/link/'), [])
      assert.strictEqual((await f.requests('POST', '/api/barcode/')).length, 1, 'no read-back scan')
      await expect(f.recover(runId, f.capture.a.id, 'verify_effect')).rejects.toThrow(
        /unattributed_effect_not_verifiable/,
      )
    } finally {
      await f.dispose()
    }
  })

  test('a lost create with no PK stays unknown and is never adopted by its key', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve({ operations: [f.stock('a'), f.stock('b')] })
      await f.fixture.fake.fault('drop_response')
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'recovery_required')
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.deepEqual([stock.certainty, stock.remotePks], ['unknown', []])
      assert.strictEqual(
        (await f.requests('POST', '/api/stock/')).length,
        1,
        'lot b is not created',
      )
      assert.strictEqual((await f.requests('POST', '/api/barcode/')).length, 1, 'no adopting scan')
      await f.fixture.fake.fault('')
      for (const kind of ['verify_effect', 'resume_effect'] as const) {
        await expect(f.recover(runId, f.capture.a.id, kind)).rejects.toThrow(
          /unattributed_effect_not_verifiable|effect_create_not_recoverable/,
        )
      }
      await expect(
        f.recover(runId, linkEffectKey(f.capture.a.id), 'resume_effect'),
      ).rejects.toThrow(/effect_create_not_recoverable/)
      await expect(f.reserve({ operations: [f.stock('b')] })).rejects.toThrow()
    } finally {
      await f.dispose()
    }
  })

  test('a key already owned before the create settles as attribution_key_taken', async () => {
    const f = await fourthEffectsFixture()
    try {
      const version = await f.seedVersion('image/png', image('taken'))
      const { runId } = await f.reserve({
        evidence: [version],
        attachments: [f.attachment('a', version)],
      })
      await f.fixture.fake.fault('key_taken')
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      assert.deepEqual(await f.requests('POST', '/api/stock/'), [])
      assert.deepEqual(await f.requests('POST', '/api/attachment/'), [])
      const [owner] = await f.fixture.fake.items()
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.deepEqual(
        [stock.certainty, stock.conflict, stock.keyOwner],
        ['none', 'attribution_key_taken', owner.pk],
      )
      assert.deepEqual((await offer(f, runId, stock)).conflict, 'attribution_key_taken')
      await expect(f.recover(runId, f.capture.a.id, 'resume_effect')).rejects.toThrow(
        /effect_conflict_recorded/,
      )
    } finally {
      await f.dispose()
    }
  })

  test('a scan answer that proves nothing sends no create and waits for recovery', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      await f.fixture.fake.fault('scan_unreadable')
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      assert.deepEqual(await f.requests('POST', '/api/stock/'), [])
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.strictEqual(stock.attributionUnreadable, true)
      assert.strictEqual((await offer(f, runId, stock)).recovery_action, 'resume_effect')
      await f.fixture.fake.fault('')
      const resumed = await f.recover(runId, f.capture.a.id, 'resume_effect')
      await f.apply(runId, { recoveryIds: [resumed] })
      const created = await stateOf(f, runId, f.capture.a.id)
      assert.strictEqual(created.certainty, 'confirmed')
      assert.strictEqual(created.attributionUnreadable, false)
      const link = linkEffectKey(f.capture.a.id)
      assert.strictEqual((await stateOf(f, runId, link)).certainty, 'none')
      const linked = await f.recover(runId, link, 'resume_effect')
      const final = await f.apply(runId, { recoveryIds: [linked] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
    } finally {
      await f.dispose()
    }
  })

  test('a lost link response is confirmed by verify_effect when the read-back was unreadable', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      await f.fixture.fake.fault('link_lost')
      const result = await f.apply(runId, {
        checkpoint: async (phase, _kind, intentId) => {
          if (
            phase === 'result_committed' &&
            (await intentKind(f, intentId)) === 'link_stock_barcode'
          ) {
            await f.fixture.fake.fault('scan_unreadable')
          }
        },
      })
      assert.strictEqual(result.state, 'recovery_required')
      const key = linkEffectKey(f.capture.a.id)
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.verification], ['unknown', 'unavailable'])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      await f.fixture.fake.fault('')
      const verify = await f.recover(runId, key, 'verify_effect')
      const final = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a lost link that commits before the resend is refused and confirmed by the scan', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const resend = await f.recover(runId, key, 'resend_link')
      const final = await f.apply(runId, {
        recoveryIds: [resend],
        checkpoint: async (phase, _kind, intentId) => {
          if (
            phase === 'intent_committed' &&
            (await intentKind(f, intentId)) === 'link_stock_barcode'
          ) {
            assert.strictEqual(await f.fixture.fake.commitDeferredLinks(), 1)
          }
        },
      })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 2)
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a lost link that commits after the resend is refused by InvenTree', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const resend = await f.recover(runId, key, 'resend_link')
      const final = await f.apply(runId, { recoveryIds: [resend] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual(await f.fixture.fake.commitDeferredLinks(), 0)
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a link whose own key is already on the item sends nothing and confirms by the scan', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      assert.strictEqual(await f.fixture.fake.commitDeferredLinks(), 1)
      const resend = await f.recover(runId, key, 'resend_link')
      const final = await f.apply(runId, { recoveryIds: [resend] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1)
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('an item keyed before the link settles as attribution_conflict with no link sent', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      const result = await f.apply(runId, {
        checkpoint: async (phase, _kind, intentId) => {
          if (phase === 'result_committed' && (await intentKind(f, intentId)) === 'create_stock') {
            const [item] = await f.fixture.fake.items()
            await f.fixture.fake.keyItem(item.pk, 'FOREIGN-LABEL-1')
          }
        },
      })
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      assert.deepEqual(await f.requests('POST', '/api/barcode/link/'), [])
      const [item] = await f.fixture.fake.items()
      assert.strictEqual(
        item.barcode_hash,
        keyHash('FOREIGN-LABEL-1'),
        'the foreign barcode is kept',
      )
      const link = await stateOf(f, runId, linkEffectKey(f.capture.a.id))
      assert.deepEqual(
        [link.certainty, link.conflict, link.keyOwner],
        ['none', 'attribution_conflict', item.pk],
      )
    } finally {
      await f.dispose()
    }
  })

  test('a read-back naming another item settles the link as attribution_conflict', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      await f.fixture.fake.fault('link_deferred')
      const result = await f.apply(runId, {
        checkpoint: async (phase, _kind, intentId) => {
          if (
            phase === 'result_committed' &&
            (await intentKind(f, intentId)) === 'link_stock_barcode'
          ) {
            await f.fixture.fake.fault('key_taken')
          }
        },
      })
      await f.fixture.fake.fault('')
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      const key = linkEffectKey(f.capture.a.id)
      const link = await stateOf(f, runId, key)
      const owner = (await f.fixture.fake.items()).find(
        (item) => item.barcode_hash === keyHash(f.stock('a').barcode),
      )!
      assert.deepEqual(
        [link.certainty, link.conflict, link.keyOwner],
        ['none', 'attribution_conflict', owner.pk],
      )
      await expect(f.recover(runId, key, 'resend_link')).rejects.toThrow(/effect_conflict_recorded/)
      assert.strictEqual(await f.fixture.fake.commitDeferredLinks(), 0, 'the late link is refused')
    } finally {
      await f.dispose()
    }
  })
})
