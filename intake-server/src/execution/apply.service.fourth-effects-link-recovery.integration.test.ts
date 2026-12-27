import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { linkEffectKey, stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { fourthEffectsFixture, type FourthEffects } from '#test/support/fourth-effects.ts'
import {
  image,
  intentKind,
  stateOf,
  offer,
  deferredLink,
  oneKeyOnOneItem,
} from '#test/support/fourth-effects-runs.ts'

useSystemClock()

describe('recovering a /4 stock link', () => {
  test('a label found by the resend read leaves the sent link unknown, and its late commit confirms it', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.keyItem(item.pk, 'FOREIGN-LABEL-2')
      const resend = await f.recover(runId, key, 'resend_link')
      const stopped = await f.apply(runId, { recoveryIds: [resend] })
      assert.strictEqual(stopped.state, 'recovery_required', JSON.stringify(stopped))
      assert.strictEqual(
        (await f.requests('POST', '/api/barcode/link/')).length,
        1,
        'no link over the label',
      )
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.conflict], ['unknown', null])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      // The first link lands late and replaces the label, as InvenTree's link does.
      assert.strictEqual(await f.fixture.fake.commitDeferredLinks(), 1)
      const verify = await f.recover(runId, key, 'verify_effect')
      const final = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await stateOf(f, runId, key)).certainty, 'confirmed')
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a link is resent once; a resend whose read-back was lost offers verification', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const resend = await f.recover(runId, key, 'resend_link')
      await expect(
        f.apply(runId, {
          recoveryIds: [resend],
          checkpoint: async (phase, kind) => {
            if (phase === 'intent_committed' && kind === 'verify') {
              throw new Error('crash before the read-back')
            }
          },
        }),
      ).rejects.toThrow(/crash before the read-back/)
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.verification], ['unknown', 'missing_or_changed'])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      await expect(f.recover(runId, key, 'resend_link')).rejects.toThrow(/link_not_resendable/)
      const verify = await f.recover(runId, key, 'verify_effect')
      const final = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 2)
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a link that committed but crashed before its result is closed as lost and confirmed by verification', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      await expect(
        f.apply(runId, {
          checkpoint: async (phase, _kind, intentId) => {
            const link = (await intentKind(f, intentId)) === 'link_stock_barcode'
            if (phase === 'response_received' && link) {
              throw new Error('crash after the send')
            }
          },
        }),
      ).rejects.toThrow(/crash after the send/)
      const key = linkEffectKey(f.capture.a.id)
      const [item] = await f.fixture.fake.items()
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.remotePks], ['unknown', [item.pk]])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      const verify = await f.recover(runId, key, 'verify_effect')
      const final = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      const closed = await f.fixture.db.pool.query(
        `SELECT r.outcome FROM executor_supported_result r
       JOIN executor_supported_intent i ON i.id = r.intent_id
       WHERE i.run_id = $1 AND i.operation_key = $2 AND i.kind = 'create'`,
        [runId, key],
      )
      assert.deepEqual(closed.rows, [{ outcome: 'transport_loss' }])
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a key-taken line offers nothing for its link and stock photo', async () => {
    const f = await fourthEffectsFixture()
    try {
      const version = await f.seedVersion('image/png', image('dead'))
      const attachment = f.attachment('a', version)
      const { runId } = await f.reserve({ evidence: [version], attachments: [attachment] })
      await f.fixture.fake.fault('key_taken')
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      for (const key of [
        linkEffectKey(f.capture.a.id),
        stockAttachmentKey(attachment.artifactKey),
      ]) {
        const state = await stateOf(f, runId, key)
        assert.deepEqual([state.certainty, state.ruledOutBy], ['none', 'not_made'])
        assert.strictEqual((await offer(f, runId, state)).recovery_action, null)
        await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow(
          /effect_create_not_recoverable/,
        )
      }
    } finally {
      await f.dispose()
    }
  })

  test('a resent link lost again offers settle_without_link, which keeps the stock unlinked', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      await f.fixture.fake.fault('link_deferred')
      const resend = await f.recover(runId, key, 'resend_link')
      const lost = await f.apply(runId, { recoveryIds: [resend] })
      await f.fixture.fake.fault('')
      assert.strictEqual(lost.state, 'recovery_required', JSON.stringify(lost))
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.verification], ['unknown', 'missing_or_changed'])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'settle_without_link')
      await expect(f.recover(runId, key, 'resend_link')).rejects.toThrow(/link_not_resendable/)
      const settle = await f.recover(runId, key, 'settle_without_link')
      const settled = await f.apply(runId, { recoveryIds: [settle] })
      assert.strictEqual(settled.state, 'settled_incomplete', JSON.stringify(settled))
      const [item] = await f.fixture.fake.items()
      const after = await stateOf(f, runId, key)
      assert.deepEqual(
        [after.certainty, after.conflict, after.remotePks],
        ['none', 'link_not_attributed', [item.pk]],
      )
      assert.strictEqual((await stateOf(f, runId, f.capture.a.id)).certainty, 'confirmed')
      assert.strictEqual((await offer(f, runId, after)).recovery_action, null)
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 2)
      // A lost link landing after the settle is the recorded residual risk: the key reaches the item.
      assert.ok((await f.fixture.fake.commitDeferredLinks()) >= 1)
      await oneKeyOnOneItem(f)
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'link_not_attributed')
    } finally {
      await f.dispose()
    }
  })

  /** A link and its resend both lost, leaving `settle_without_link` as the link's offer. */
  async function settleOffered(f: FourthEffects) {
    const { runId, key } = await deferredLink(f)
    await f.fixture.fake.fault('link_deferred')
    const resend = await f.recover(runId, key, 'resend_link')
    await f.apply(runId, { recoveryIds: [resend] })
    await f.fixture.fake.fault('')
    assert.strictEqual(
      (await offer(f, runId, await stateOf(f, runId, key))).recovery_action,
      'settle_without_link',
    )
    return { runId, key }
  }

  test('a link that landed before the settle’s scan is confirmed instead of settled', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await settleOffered(f)
      assert.strictEqual(
        await f.fixture.fake.commitDeferredLinks(),
        1,
        'the first lands, the resend is refused',
      )
      const settle = await f.recover(runId, key, 'settle_without_link')
      const final = await f.apply(runId, { recoveryIds: [settle] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.conflict], ['confirmed', null])
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('an unreadable scan at settle leaves the link unknown with its offers', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await settleOffered(f)
      await f.fixture.fake.fault('scan_unreadable')
      const settle = await f.recover(runId, key, 'settle_without_link')
      const stopped = await f.apply(runId, { recoveryIds: [settle] })
      await f.fixture.fake.fault('')
      assert.strictEqual(stopped.state, 'recovery_required', JSON.stringify(stopped))
      const link = await stateOf(f, runId, key)
      assert.deepEqual(
        [link.certainty, link.conflict, link.verification],
        ['unknown', null, 'unavailable'],
      )
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      const verify = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(
        (await offer(f, runId, await stateOf(f, runId, key))).recovery_action,
        'settle_without_link',
      )
    } finally {
      await f.dispose()
    }
  })

  test('a settle whose scan reply is lost adds no assessment, and settles when chosen again', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await settleOffered(f)
      await f.fixture.fake.fault('scan_lost')
      const lost = await f.recover(runId, key, 'settle_without_link')
      const stopped = await f.apply(runId, { recoveryIds: [lost] })
      await f.fixture.fake.fault('')
      assert.strictEqual(stopped.state, 'recovery_required', JSON.stringify(stopped))
      const link = await stateOf(f, runId, key)
      // Still the earlier scan's finding, so nothing needs checking before the settle.
      assert.deepEqual(
        [link.certainty, link.conflict, link.verification],
        ['unknown', null, 'missing_or_changed'],
      )
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'settle_without_link')
      const again = await f.recover(runId, key, 'settle_without_link')
      const settled = await f.apply(runId, { recoveryIds: [again] })
      assert.strictEqual(settled.state, 'settled_incomplete', JSON.stringify(settled))
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'link_not_attributed')
    } finally {
      await f.dispose()
    }
  })

  test('a key on another item at settle records attribution_conflict', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await settleOffered(f)
      await f.fixture.fake.fault('key_taken')
      const settle = await f.recover(runId, key, 'settle_without_link')
      const final = await f.apply(runId, { recoveryIds: [settle] })
      await f.fixture.fake.fault('')
      assert.strictEqual(final.state, 'settled_incomplete', JSON.stringify(final))
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.conflict], ['none', 'attribution_conflict'])
    } finally {
      await f.dispose()
    }
  })

  test('a resend proven not sent leaves the one resend unused', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const resend = await f.recover(runId, key, 'resend_link')
      let stopping = false
      await expect(
        f.apply(runId, {
          recoveryIds: [resend],
          stopped: () => stopping,
          checkpoint: async (phase, _kind, intentId) => {
            const link = (await intentKind(f, intentId)) === 'link_stock_barcode'
            if (phase === 'intent_committed' && link) {
              stopping = true
            }
          },
        }),
      ).rejects.toThrow(/apply_stopping/)
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1, 'never sent')
      const link = await stateOf(f, runId, key)
      assert.strictEqual(link.linkFacts?.resent, false)
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resend_link')
      const again = await f.recover(runId, key, 'resend_link')
      const final = await f.apply(runId, { recoveryIds: [again] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await stateOf(f, runId, key)).certainty, 'confirmed')
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a label that stopped the resend offers settle_without_link after a read-back, not another resend', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.keyItem(item.pk, 'FOREIGN-LABEL-3')
      const resend = await f.recover(runId, key, 'resend_link')
      await f.apply(runId, { recoveryIds: [resend] })
      const stopped = await stateOf(f, runId, key)
      assert.strictEqual(stopped.certainty, 'unknown')
      assert.strictEqual((await offer(f, runId, stopped)).recovery_action, 'verify_effect')
      const verify = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })
      const checked = await stateOf(f, runId, key)
      assert.strictEqual((await offer(f, runId, checked)).recovery_action, 'settle_without_link')
      await expect(f.recover(runId, key, 'resend_link')).rejects.toThrow(/link_not_resendable/)
      const settle = await f.recover(runId, key, 'settle_without_link')
      const settled = await f.apply(runId, { recoveryIds: [settle] })
      assert.strictEqual(settled.state, 'settled_incomplete', JSON.stringify(settled))
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'link_not_attributed')
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a link behind a stock line whose inspection was unreadable still resumes and links', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId } = await f.reserve()
      let created = false
      await expect(
        f.apply(runId, {
          checkpoint: async (phase, kind) => {
            if (phase === 'result_committed' && kind === 'create') {
              created = true
            } else if (created && phase === 'before_authorize' && kind === 'read') {
              throw new Error('crash before the item read')
            }
          },
        }),
      ).rejects.toThrow(/crash before the item read/)
      const key = linkEffectKey(f.capture.a.id)
      assert.strictEqual(
        (await offer(f, runId, await stateOf(f, runId, key))).recovery_action,
        'resume_effect',
      )
      await f.fixture.fake.fault('read_unavailable')
      const verify = await f.recover(runId, f.capture.a.id, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })
      await f.fixture.fake.fault('')
      const stock = await stateOf(f, runId, f.capture.a.id)
      assert.deepEqual([stock.certainty, stock.verification], ['confirmed', 'unavailable'])
      const link = await stateOf(f, runId, key)
      assert.strictEqual(link.dependencyUnconfirmed, false)
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resume_effect')
      const resume = await f.recover(runId, key, 'resume_effect')
      const final = await f.apply(runId, { recoveryIds: [resume] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
    } finally {
      await f.dispose()
    }
  })

  /** A lost link with `resend_link` offered, whose stock line a verification then finds as given. */
  async function stockInspected(f: FourthEffects, fault: '' | 'read_unavailable') {
    const { runId, key } = await deferredLink(f)
    const [item] = await f.fixture.fake.items()
    if (fault === '') {
      await f.fixture.fake.takeFromItem(item.pk)
    }
    await f.fixture.fake.fault(fault)
    const verify = await f.recover(runId, f.capture.a.id, 'verify_effect')
    await f.apply(runId, { recoveryIds: [verify] })
    await f.fixture.fake.fault('')
    return { runId, key, item }
  }

  for (const [fault, verification] of [
    ['', 'missing_or_changed'],
    ['read_unavailable', 'unavailable'],
  ] as const) {
    test(`a stock line inspected as ${verification} keeps the resend, which still links`, async () => {
      const f = await fourthEffectsFixture()
      try {
        const { runId, key } = await stockInspected(f, fault)
        const stock = await stateOf(f, runId, f.capture.a.id)
        assert.deepEqual([stock.certainty, stock.verification], ['confirmed', verification])
        // The stock line's own check stays offered beside the resend.
        assert.strictEqual((await offer(f, runId, stock)).recovery_action, 'verify_effect')
        const link = await stateOf(f, runId, key)
        assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resend_link')
        const resend = await f.recover(runId, key, 'resend_link')
        const final = await f.apply(runId, { recoveryIds: [resend] })
        assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
        const linked = await stateOf(f, runId, key)
        assert.deepEqual([linked.certainty, linked.conflict], ['confirmed', null])
        assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 2)
      } finally {
        await f.dispose()
      }
    })
  }

  test('a resend whose item is gone is stopped by its read, and the link then settles', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await deferredLink(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      await f.fixture.fake.dropDeferredLinks()
      const resend = await f.recover(runId, key, 'resend_link')
      await f.apply(runId, { recoveryIds: [resend] })
      const link = await stateOf(f, runId, key)
      assert.strictEqual(link.linkFacts?.resendBlocked !== null, true)
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'verify_effect')
      const verify = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })
      const settle = await f.recover(runId, key, 'settle_without_link')
      const final = await f.apply(runId, { recoveryIds: [settle] })
      assert.strictEqual(final.state, 'settled_incomplete', JSON.stringify(final))
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 1, 'never resent')
    } finally {
      await f.dispose()
    }
  })

  /** A run stopped after its stock create, before its link was ever sent. */
  async function unsentLink(f: FourthEffects) {
    const { runId } = await f.reserve()
    let stopping = false
    await expect(
      f.apply(runId, {
        stopped: () => stopping,
        checkpoint: async (phase, kind) => {
          if (phase === 'result_committed' && kind === 'create') {
            stopping = true
          }
        },
      }),
    ).rejects.toThrow(/apply_stopping/)
    const key = linkEffectKey(f.capture.a.id)
    assert.strictEqual((await stateOf(f, runId, key)).certainty, 'none')
    assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 0)
    return { runId, key }
  }

  test('a link never sent still links after the lot’s quantity changes and is verified', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unsentLink(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.takeFromItem(item.pk)
      const check = await f.recover(runId, f.capture.a.id, 'verify_effect')
      await f.apply(runId, { recoveryIds: [check] })
      assert.strictEqual(
        (await stateOf(f, runId, f.capture.a.id)).verification,
        'missing_or_changed',
      )
      const link = await stateOf(f, runId, key)
      assert.strictEqual(link.dependencyUnconfirmed, false)
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resume_effect')
      const resume = await f.recover(runId, key, 'resume_effect')
      const final = await f.apply(runId, { recoveryIds: [resume] })
      assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
      assert.strictEqual((await stateOf(f, runId, key)).certainty, 'confirmed')
      await oneKeyOnOneItem(f)
    } finally {
      await f.dispose()
    }
  })

  test('a link never sent whose item was deleted settles instead of resuming forever', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unsentLink(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      const resume = await f.recover(runId, key, 'resume_effect')
      const final = await f.apply(runId, { recoveryIds: [resume] })
      assert.strictEqual(final.state, 'settled_incomplete', JSON.stringify(final))
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.conflict], ['none', 'link_item_missing'])
      assert.deepEqual(await offer(f, runId, link), {
        recovery_action: null,
        conflict: 'link_item_missing',
      })
      assert.strictEqual((await f.requests('POST', '/api/barcode/link/')).length, 0)
    } finally {
      await f.dispose()
    }
  })

  test('a link never sent whose item read names an unknown route stays resumable', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unsentLink(f)
      await f.fixture.fake.fault('endpoint_not_found')
      const resume = await f.recover(runId, key, 'resume_effect')
      await f.apply(runId, { recoveryIds: [resume] })
      await f.fixture.fake.fault('')
      const link = await stateOf(f, runId, key)
      assert.deepEqual([link.certainty, link.conflict], ['none', null])
      assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resume_effect')
    } finally {
      await f.dispose()
    }
  })
})
