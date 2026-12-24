import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import { partTransferKey, type PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import { linkEffectKey, stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fourthEffectsFixture, keyHash, type FourthEffects } from '#test/support/fourth-effects.ts'

useSystemClock()

describe('fourth-effects', () => {
  const image = (label: string) => Buffer.from(`synthetic stock photo ${label}`)
  /** The stock line's own requests: scans, links, the create and item reads, in order. */
  const STOCK_STEP = /^\/api\/(barcode\/(link\/)?|stock\/([1-9][0-9]*\/)?)$/

  async function stockSteps(f: FourthEffects) {
    return (await f.requests())
      .filter((record) => STOCK_STEP.test(record.path))
      .map((record) => `${record.method} ${record.path.replace(/\/[1-9][0-9]*\//, '/<pk>/')}`)
  }

  /** The step a journalled intent is for, read from its retained specification. */
  async function intentKind(f: FourthEffects, intentId: string | undefined) {
    if (!intentId) {
      return null
    }
    const row = (
      await f.fixture.db.pool.query(
        'SELECT request_bytes FROM executor_supported_intent WHERE id=$1',
        [intentId],
      )
    ).rows[0]
    return (JSON.parse(row.request_bytes.toString('utf8')) as { kind?: string }).kind ?? null
  }

  async function stateOf(f: FourthEffects, runId: string, key: string) {
    return (await f.states(runId)).find((state) => state.operationKey === key)!
  }

  const inactive = { inactive: true, recoveryRequired: false }

  /** What Review offers for one effect of an inactive run, judged with the run's other effects. */
  async function offer(f: FourthEffects, runId: string, state: SupportedState) {
    return supportedEffectResultState(state, inactive, await f.states(runId))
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

  /** A link whose reply was lost and which has not committed yet, so its read-back finds no owner. */
  async function deferredLink(f: FourthEffects) {
    const { runId } = await f.reserve()
    await f.fixture.fake.fault('link_deferred')
    const result = await f.apply(runId)
    await f.fixture.fake.fault('')
    assert.strictEqual(result.state, 'recovery_required')
    const key = linkEffectKey(f.capture.a.id)
    const link = await stateOf(f, runId, key)
    assert.deepEqual([link.certainty, link.verification], ['unknown', 'missing_or_changed'])
    assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resend_link')
    return { runId, key }
  }

  async function oneKeyOnOneItem(f: FourthEffects) {
    const items = await f.fixture.fake.items()
    const keyed = items.filter((item) => item.barcode_hash === keyHash(f.stock('a').barcode))
    assert.strictEqual(items.length, 1)
    assert.strictEqual(keyed.length, 1)
  }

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

  test('a stock photo is uploaded to /api/attachment/ and confirmed by its downloaded bytes', async () => {
    const f = await fourthEffectsFixture()
    try {
      const version = await f.seedVersion('image/png', image('attached'))
      const attachment = f.attachment('a', version)
      const { runId } = await f.reserve({ evidence: [version], attachments: [attachment] })
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      const [item] = await f.fixture.fake.items()
      const [upload] = await f.requests('POST', '/api/attachment/')
      const form = upload.body.toString('latin1')
      assert.match(form, /name="model_type"\r\n\r\nstockitem\r\n/)
      assert.match(form, new RegExp(`name="model_id"\\r\\n\\r\\n${item.pk}\\r\\n`))
      const state = await stateOf(f, runId, stockAttachmentKey(attachment.artifactKey))
      assert.strictEqual(state.certainty, 'confirmed')
      assert.deepEqual(await f.requests('POST', '/api/stock/attachment/'), [])
    } finally {
      await f.dispose()
    }
  })

  test('a lost stock attachment upload stays unknown for inspection and is never uploaded again', async () => {
    const f = await fourthEffectsFixture()
    try {
      const version = await f.seedVersion('image/png', image('lost'))
      const attachment = f.attachment('a', version)
      const { runId } = await f.reserve({ evidence: [version], attachments: [attachment] })
      await f.fixture.fake.fault('attachment_drop')
      const result = await f.apply(runId)
      await f.fixture.fake.fault('')
      assert.strictEqual(result.state, 'recovery_required')
      const key = stockAttachmentKey(attachment.artifactKey)
      const state = await stateOf(f, runId, key)
      assert.deepEqual([state.certainty, state.remotePks], ['unknown', []])
      const offered = await offer(f, runId, state)
      assert.isNull(offered.recovery_action)
      assert.strictEqual(offered.effect_answers?.lost?.not_made_ready, false)
      for (const kind of ['verify_effect', 'resume_effect'] as const) {
        await expect(f.recover(runId, key, kind)).rejects.toThrow(
          /unattributed_effect_not_verifiable|effect_create_not_recoverable/,
        )
      }
      assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  for (const fault of ['attachment_wrong_bytes', 'attachment_redirect'] as const) {
    test(`a stock attachment download under ${fault} is never confirmed until verified`, async () => {
      const f = await fourthEffectsFixture()
      try {
        const version = await f.seedVersion('image/png', image(fault))
        const attachment = f.attachment('a', version)
        const { runId } = await f.reserve({ evidence: [version], attachments: [attachment] })
        await f.fixture.fake.fault(fault)
        const result = await f.apply(runId)
        await f.fixture.fake.fault('')
        assert.strictEqual(result.state, 'recovery_required')
        const key = stockAttachmentKey(attachment.artifactKey)
        const state = await stateOf(f, runId, key)
        assert.strictEqual(state.certainty, 'unknown')
        assert.strictEqual(state.remotePks.length, 1)
        assert.strictEqual(
          state.verification,
          fault === 'attachment_wrong_bytes' ? 'missing_or_changed' : null,
        )
        const verify = await f.recover(runId, key, 'verify_effect')
        const final = await f.apply(runId, { recoveryIds: [verify] })
        assert.strictEqual(final.state, 'settled_complete', JSON.stringify(final))
        assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
      } finally {
        await f.dispose()
      }
    })
  }

  test('/4 parameter fills send model_type "part" and confirm against the dotted reply', async () => {
    const f = await fourthEffectsFixture()
    try {
      await f.fixture.fake.seedMatch({
        parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
      })
      const fill = (template: string, value: string, expected: { row: string | null }) => ({
        kind: 'parameter' as const,
        partSubjectId: f.capture.partId,
        part: '144',
        template,
        value,
        expected: expected.row === null ? { row: null } : { row: expected.row, data: '' as const },
      })
      const { runId } = await f.reserve({
        gapsFills: [fill('201', '4.7 kΩ', { row: null }), fill('202', '1%', { row: '5501' })],
      })
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      const [create] = await f.requests('POST', '/api/parameter/')
      assert.deepEqual(JSON.parse(create.body.toString('utf8')), {
        template: '201',
        data: '4.7 kΩ',
        model_type: 'part',
        model_id: '144',
      })
    } finally {
      await f.dispose()
    }
  })

  test('/4 sets an existing Part image and adds its datasheet against the 1.5.0 fake', async () => {
    const f = await fourthEffectsFixture()
    try {
      const picture = await f.seedVersion('image/png', image('part'))
      const datasheet = await f.seedVersion(
        'application/pdf',
        Buffer.from('%PDF-1.7\n% RES-0144\n%%EOF\n'),
      )
      const { runId } = await f.reserve({
        evidence: [picture, datasheet],
        partImages: [
          {
            partSubjectId: f.capture.partId,
            part: '144',
            partOperationKey: null,
            version: picture,
            expected: { image: null },
          },
        ],
        gapsFills: [
          {
            kind: 'datasheet',
            partSubjectId: f.capture.partId,
            part: '144',
            artifactKey: randomUUID(),
            version: datasheet,
            expected: { datasheet: null },
          },
        ],
      })
      const result = await f.apply(runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      const writes = (await f.requests())
        .filter((record) => record.method !== 'GET')
        .map((record) => `${record.method} ${record.path}`)
      // The catalogue effects run before the fixture's stock line is attributed.
      assert.deepEqual(writes, [
        'PATCH /api/part/144/',
        'POST /api/attachment/',
        'POST /api/barcode/',
        'POST /api/stock/',
        'POST /api/barcode/link/',
        'POST /api/barcode/',
      ])
    } finally {
      await f.dispose()
    }
  })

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
        assert.deepEqual([state.certainty, state.dependencyUnconfirmed], ['none', true])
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

  /** A stock attachment left unknown with its PK: the upload's download served other bytes. */
  /** A stock photo uploaded and left unknown; with `another`, a second one waiting behind it. */
  async function unknownStockAttachment(f: FourthEffects, another = false) {
    const names = another ? ['parent', 'sibling'] : ['parent']
    const versions = await Promise.all(names.map((name) => f.seedVersion('image/png', image(name))))
    const attachments = versions.map((version) => f.attachment('a', version))
    const { runId } = await f.reserve({ evidence: versions, attachments })
    await f.fixture.fake.fault('attachment_wrong_bytes')
    const result = await f.apply(runId)
    await f.fixture.fake.fault('')
    assert.strictEqual(result.state, 'recovery_required')
    const photos = (await f.states(runId)).filter((state) => state.kind === 'stock_attachment')
    const sent = photos.find((state) => state.certainty === 'unknown')
    assert.ok(sent, 'the first photo is left unknown')
    assert.strictEqual(sent.conflict, null, 'an item that still exists settles nothing')
    const second = photos.find((state) => state !== sent)?.operationKey
    return { runId, key: sent.operationKey, second }
  }

  test('an unknown stock attachment whose item was deleted settles as never attached', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unknownStockAttachment(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      const verify = await f.recover(runId, key, 'verify_effect')
      const result = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      const state = await stateOf(f, runId, key)
      assert.strictEqual(state.conflict, 'attachment_parent_missing')
      assert.strictEqual(state.certainty, 'none')
      assert.deepEqual(await offer(f, runId, state), {
        recovery_action: null,
        conflict: 'attachment_parent_missing',
      })
      await expect(f.recover(runId, key, 'verify_effect')).rejects.toThrow(
        /effect_conflict_recorded/,
      )
      assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a second photo of a stock item proven deleted is never sent or offered', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key, second } = await unknownStockAttachment(f, true)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      const verify = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })

      const state = await stateOf(f, runId, second!)
      assert.deepEqual([state.certainty, state.targetDeleted], ['none', true])
      assert.deepEqual(await offer(f, runId, state), {
        recovery_action: null,
        target_deleted: true,
      })
      await expect(f.recover(runId, second!, 'resume_effect')).rejects.toThrow(
        /effect_create_not_recoverable/,
      )
      assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
      assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
    } finally {
      await f.dispose()
    }
  })

  test('an unknown stock attachment whose item can’t be read stays unknown and verifiable', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unknownStockAttachment(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      await f.fixture.fake.fault('read_unavailable')
      const unreadable = await f.recover(runId, key, 'verify_effect')
      assert.strictEqual(
        (await f.apply(runId, { recoveryIds: [unreadable] })).state,
        'recovery_required',
      )
      await f.fixture.fake.fault('')
      const state = await stateOf(f, runId, key)
      assert.strictEqual(state.certainty, 'unknown')
      assert.strictEqual(state.conflict, null)
      assert.strictEqual((await offer(f, runId, state)).recovery_action, 'verify_effect')
      const verify = await f.recover(runId, key, 'verify_effect')
      const result = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'attachment_parent_missing')
    } finally {
      await f.dispose()
    }
  })

  test('a stock photo left by its deleted item confirms when it reads back as sent', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unknownStockAttachment(f)
      // Deleting the Part takes its stock item, but not that item's attachments.
      await f.fixture.fake.deletePart('144')
      assert.strictEqual((await f.fixture.fake.items()).length, 0)
      const verify = await f.recover(runId, key, 'verify_effect')
      await f.apply(runId, { recoveryIds: [verify] })
      const state = await stateOf(f, runId, key)
      assert.deepEqual([state.certainty, state.conflict], ['confirmed', null])
      assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a stock photo left by its deleted item stays unknown until it is deleted too', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unknownStockAttachment(f)
      const [pk] = (await stateOf(f, runId, key)).remotePks
      // Deleting the Part takes its stock item, but not that item's attachments.
      await f.fixture.fake.deletePart('144')
      assert.strictEqual((await f.fixture.fake.items()).length, 0)
      for (const fault of ['own_read_unavailable', 'attachment_wrong_bytes']) {
        await f.fixture.fake.fault(fault)
        const verify = await f.recover(runId, key, 'verify_effect')
        await f.apply(runId, { recoveryIds: [verify] })
        await f.fixture.fake.fault('')
        const state = await stateOf(f, runId, key)
        assert.deepEqual([state.certainty, state.conflict], ['unknown', null], fault)
        assert.strictEqual((await offer(f, runId, state)).recovery_action, 'verify_effect')
      }
      await f.fixture.fake.deleteOwnRecord('attachment', pk)
      const verify = await f.recover(runId, key, 'verify_effect')
      const result = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(result.state, 'settled_incomplete')
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'attachment_parent_missing')
    } finally {
      await f.dispose()
    }
  })

  test('an unknown /4 Part attachment whose Part was deleted settles as never attached', async () => {
    const f = await fourthEffectsFixture()
    try {
      const version = await f.seedVersion(
        'application/pdf',
        Buffer.from('%PDF-1.7\n% RES-0144 notes\n%%EOF\n'),
      )
      const transfer: PartTransfer = {
        artifactKey: randomUUID(),
        partSubjectId: f.capture.partId,
        destinationKey: 'existing:144',
        part: '144',
        partOperationKey: null,
        version,
        prior: null,
      }
      const { runId } = await f.reserve({ evidence: [version], partAttachments: [transfer] })
      await f.fixture.fake.fault('attachment_wrong_bytes')
      assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
      await f.fixture.fake.fault('')
      const key = partTransferKey(transfer)
      assert.strictEqual((await stateOf(f, runId, key)).certainty, 'unknown')
      await f.fixture.fake.deletePart('144')
      const verify = await f.recover(runId, key, 'verify_effect')
      const result = await f.apply(runId, { recoveryIds: [verify] })
      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      const state = await stateOf(f, runId, key)
      assert.strictEqual(state.conflict, 'attachment_parent_missing')
      assert.strictEqual(state.certainty, 'none')
      assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
    } finally {
      await f.dispose()
    }
  })

  test('a 404 for a route InvenTree doesn’t know proves neither the attachment nor its item gone', async () => {
    const f = await fourthEffectsFixture()
    try {
      const { runId, key } = await unknownStockAttachment(f)
      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item.pk)
      await f.fixture.fake.fault('own_read_unknown_route')
      const unknownRoute = await f.recover(runId, key, 'verify_effect')
      const stopped = await f.apply(runId, { recoveryIds: [unknownRoute] })
      assert.strictEqual(stopped.state, 'recovery_required')
      const state = await stateOf(f, runId, key)
      assert.deepEqual([state.certainty, state.conflict], ['unknown', null])
      assert.strictEqual((await offer(f, runId, state)).recovery_action, 'verify_effect')

      // Now only the item's read answers it: the attachment settles, without blaming its item.
      await f.fixture.fake.fault('endpoint_not_found')
      const verify = await f.recover(runId, key, 'verify_effect')
      assert.strictEqual(
        (await f.apply(runId, { recoveryIds: [verify] })).state,
        'settled_incomplete',
      )
      assert.strictEqual((await stateOf(f, runId, key)).conflict, 'own_record_missing')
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
