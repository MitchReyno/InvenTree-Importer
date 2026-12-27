import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import { partTransferKey, type PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { fourthEffectsFixture, type FourthEffects } from '#test/support/fourth-effects.ts'
import { image, stateOf, offer } from '#test/support/fourth-effects-runs.ts'

useSystemClock()

describe('applying /4 fills, images and attachments', () => {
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
})
