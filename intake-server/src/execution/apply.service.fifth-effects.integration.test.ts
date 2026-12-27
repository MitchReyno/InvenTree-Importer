import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  linkEffectKey,
  stockAttachmentKey,
  tagsEffectKey,
} from '#/execution/effects/stock-steps.ts'
import type { EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import type { StockLineDetails } from '#/execution/effects/stock-line-details.ts'
import type { RecoverySelection } from '#/execution/effects/effects-recovery.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'

useSystemClock()

describe('applying /5 stock details and tags', () => {
  const TAGS = ['NOS', 'shelf 3']

  const DETAILS: StockLineDetails = {
    batch: '9402',
    packaging: 'Tube, sealed',
    status: '50',
    notes: 'Quantity is approximate.\n\nBent lead',
    purchase_price: '0.35',
    purchase_price_currency: 'AUD',
  }

  const DETAILED = { details: DETAILS, tags: TAGS }

  /** One reserved run of lot A's line, and what its tags step does. */
  async function tagged(t: TestContext, line: Partial<EffectsStockOperation> = DETAILED) {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { runId } = await f.reserve({
      operations: [f.stock('a', line)],
    })
    const stockKey = f.capture.a.id
    const key = tagsEffectKey(stockKey)
    const state = async (operationKey: string) =>
      (await f.states(runId)).find((item) => item.operationKey === operationKey)!
    const offer = async (operationKey = key) =>
      supportedEffectResultState(
        await state(operationKey),
        {
          inactive: true,
          recoveryRequired: (await f.snapshot(runId)).state === 'recovery_required',
        },
        await f.states(runId),
      )
    const recover = async (kind: RecoverySelection, operationKey = key) =>
      f.apply(runId, { recoveryIds: [await f.recover(runId, operationKey, kind)] })
    const patches = () =>
      f.fixture.fake
        .records()
        .then((records) => records.filter((record) => record.method === 'PATCH'))
    const item = async () => (await f.fixture.fake.items())[0]!.pk
    return { f, runId, stockKey, key, state, offer, recover, patches, item }
  }

  /** Runs `act` once, before the tags step's update or read of `kind`. */
  const once = (kind: string, phase: string, act: () => Promise<unknown>, skip = 0) => {
    let left = skip
    let done = false
    return async (at: string, of: string) => {
      if (done || at !== phase || of !== kind || left-- > 0) {
        return
      }
      done = true
      await act()
    }
  }

  test('a line is created with its details, linked, then tagged and read back', async (t) => {
    const { f, runId, key, stockKey, state, item } = await tagged(t)
    const result = await f.apply(runId)

    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const steps = (await f.requests())
      .filter(({ path }) => /^\/api\/(barcode|stock\/([1-9]|$))/.test(path))
      .map(({ method, path }) => `${method} ${path.replace(/\/[1-9][0-9]*\//, '/<pk>/')}`)
    assert.deepEqual(steps, [
      'POST /api/barcode/',
      'POST /api/stock/',
      'GET /api/stock/<pk>/',
      'POST /api/barcode/link/',
      'POST /api/barcode/',
      'GET /api/stock/<pk>/?tags=true',
      'PATCH /api/stock/<pk>/?tags=true',
      'GET /api/stock/<pk>/?tags=true',
    ])
    const [create] = await f.requests('POST', '/api/stock/')
    assert.deepEqual(JSON.parse(create.body.toString('utf8')), {
      part: '144',
      location: '43',
      quantity: '17',
      ...DETAILS,
      status: 50,
    })
    const [update] = await f.requests('PATCH')
    assert.deepEqual(JSON.parse(update.body.toString('utf8')), { tags: TAGS })
    assert.sameMembers(await f.fixture.fake.itemTags(await item()), TAGS)
    assert.deepEqual(
      [(await state(key)).certainty, (await state(stockKey)).certainty],
      ['confirmed', 'confirmed'],
    )
  })

  test('a line without details or tags is applied as /4 applies it', async (t) => {
    const { f, runId, patches } = await tagged(t, {})
    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

    assert.deepEqual(await patches(), [])
    const [create] = await f.requests('POST', '/api/stock/')
    assert.hasAllKeys(JSON.parse(create.body.toString('utf8')), ['part', 'location', 'quantity'])
    assert.sameMembers(
      (await f.states(runId)).map((item) => item.kind),
      ['create_stock', 'link_stock_barcode'],
    )
  })

  test('the longest notes are retained and sent whole', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    // Four bytes each, so the operation and its request pass 16 KiB.
    const notes = `Quantity is approximate.\n\n${'😀'.repeat(8192)}`
    const { runId } = await f.reserve({ operations: [f.stock('a', { details: { notes } })] })

    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
    const [create] = await f.requests('POST', '/api/stock/')
    assert.strictEqual(JSON.parse(create.body.toString('utf8')).notes, notes)
  })

  test('an update whose reply was lost is confirmed by its read-back', async (t) => {
    const { f, runId, patches, state, key } = await tagged(t)
    await f.fixture.fake.fault('stock_tags_lost')

    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
    assert.lengthOf(await patches(), 1)
    assert.strictEqual((await state(key)).certainty, 'confirmed')
  })

  test('an update that never landed is sent again only when chosen, and a late one is harmless', async (t) => {
    const { f, runId, patches, state, key, offer, recover, item } = await tagged(t)
    await f.fixture.fake.fault('stock_tags_deferred')
    assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
    assert.strictEqual((await state(key)).certainty, 'unknown')
    assert.strictEqual((await offer()).recovery_action, 'resend_tags')

    // Applying again without a choice sends nothing.
    await f.apply(runId)
    assert.lengthOf(await patches(), 1)

    await f.fixture.fake.fault('')
    assert.strictEqual((await recover('resend_tags')).state, 'settled_complete')
    assert.lengthOf(await patches(), 2)
    assert.strictEqual(await f.fixture.fake.commitDeferredTags(), 1)
    assert.sameMembers(await f.fixture.fake.itemTags(await item()), TAGS)
    assert.strictEqual((await recover('verify_effect')).state, 'settled_complete')
    assert.strictEqual((await state(key)).verification, 'matches')
  })

  test('an update that landed after its read-back is confirmed by the resend’s read', async (t) => {
    const { f, runId, patches, state, key, recover } = await tagged(t)
    await f.fixture.fake.fault('stock_tags_deferred')
    await f.apply(runId)
    await f.fixture.fake.fault('')
    await f.fixture.fake.commitDeferredTags()

    assert.strictEqual((await recover('resend_tags')).state, 'settled_complete')
    assert.lengthOf(await patches(), 1)
    assert.strictEqual((await state(key)).certainty, 'confirmed')
  })

  test('a read-back that proves nothing offers another read, never a resend', async (t) => {
    const { f, runId, patches, state, key, offer, recover } = await tagged(t)
    // The third tagged-item read is the read-back: the create's verification has no tags.
    const checkpoint = once(
      'create',
      'result_committed',
      () => f.fixture.fake.fault('read_unavailable'),
      2,
    )
    assert.strictEqual((await f.apply(runId, { checkpoint })).state, 'recovery_required')
    assert.strictEqual((await state(key)).certainty, 'unknown')
    assert.strictEqual((await offer()).recovery_action, 'verify_effect')
    await expect(f.recover(runId, key, 'resend_tags')).rejects.toThrow('tags_not_resendable')

    await f.fixture.fake.fault('')
    assert.strictEqual((await recover('verify_effect')).state, 'settled_complete')
    assert.lengthOf(await patches(), 1)
  })

  test('tags someone set before the update are kept, and settle the step alone', async (t) => {
    for (const tags of [['theirs'], TAGS]) {
      const f = await fifthEffectsFixture()
      testCleanup(t).after(() => f.dispose())
      const photo = await f.seedVersion('image/png', PART_ATTACHMENT_PNG)
      const { runId } = await f.reserve({
        operations: [f.stock('a', { tags: TAGS })],
        evidence: [photo],
        attachments: [f.attachment('a', photo)],
      })
      // The link's result is the second create to finish.
      const checkpoint = once(
        'create',
        'result_committed',
        async () => {
          const [stock] = await f.fixture.fake.items()
          await f.fixture.fake.tagItem(stock!.pk, tags)
        },
        1,
      )
      const result = await f.apply(runId, { checkpoint })

      assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
      assert.deepEqual(await f.requests('PATCH'), [])
      const states = await f.states(runId)
      const [tagsState] = states.filter((item) => item.kind === 'stock_tags')
      assert.deepEqual([tagsState!.certainty, tagsState!.conflict], ['none', 'tags_conflict'])
      const [upload] = states.filter((item) => item.kind === 'stock_attachment')
      assert.strictEqual(upload!.certainty, 'confirmed')
      const [stock] = await f.fixture.fake.items()
      assert.sameMembers(await f.fixture.fake.itemTags(stock!.pk), tags)
    }
  })

  test('tags someone set after a lost update settle it as a conflict', async (t) => {
    const { f, runId, patches, state, key, offer, recover, item } = await tagged(t)
    await f.fixture.fake.fault('stock_tags_deferred')
    await f.apply(runId)
    await f.fixture.fake.fault('')
    await f.fixture.fake.tagItem(await item(), ['theirs'])

    assert.notStrictEqual((await recover('resend_tags')).state, 'recovery_required')
    assert.lengthOf(await patches(), 1)
    assert.strictEqual((await state(key)).conflict, 'tags_conflict')
    assert.isNull((await offer()).recovery_action)
    assert.deepEqual(await f.fixture.fake.itemTags(await item()), ['theirs'])
  })

  test('a read-back that shows only some of the tags never confirms them', async (t) => {
    const { f, runId, state, key } = await tagged(t)
    await f.fixture.fake.fault('stock_tags_partial')
    await f.apply(runId)

    const found = await state(key)
    assert.notStrictEqual(found.certainty, 'confirmed')
    assert.strictEqual(found.conflict, 'tags_conflict')
  })

  test('an item deleted before its update needs no tags; deleted after, it settles unset', async (t) => {
    const before = await tagged(t)
    await before.f.apply(before.runId, {
      checkpoint: once('verify', 'result_committed', async () =>
        before.f.fixture.fake.deleteItem(await before.item()),
      ),
    })
    const never = await before.state(before.key)
    assert.deepEqual([never.certainty, never.conflict], ['none', null])
    assert.strictEqual((await before.offer()).target_deleted, true)
    assert.deepEqual(await before.patches(), [])

    const after = await tagged(t)
    await after.f.fixture.fake.fault('stock_tags_deferred')
    await after.f.apply(after.runId)
    await after.f.fixture.fake.fault('')
    await after.f.fixture.fake.deleteItem(await after.item())
    assert.notStrictEqual((await after.recover('resend_tags')).state, 'recovery_required')
    assert.strictEqual((await after.state(after.key)).conflict, 'own_record_missing')
    assert.lengthOf(await after.patches(), 1)
    // Nothing holds the source any longer.
    await after.f.reserve({ operations: [after.f.stock('b')] })
  })

  test('confirmed tags stay confirmed once their item is deleted, and say that it went', async (t) => {
    const { f, runId, state, key, offer, recover, item, patches } = await tagged(t)
    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
    await f.fixture.fake.deleteItem(await item())

    await recover('verify_effect')
    const found = await state(key)
    assert.deepEqual(
      [found.certainty, found.conflict, found.parentDeleted, found.targetDeleted],
      ['confirmed', null, true, false],
    )
    assert.strictEqual((await offer()).parent_deleted, true)
    assert.lengthOf(await patches(), 1)
  })

  test('a create whose details were not read back settles once its item is deleted, with its line', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const photo = await f.seedVersion('image/png', PART_ATTACHMENT_PNG)
    const upload = f.attachment('a', photo)
    const line = f.stock('a', { details: DETAILS, tags: TAGS })
    const plan = { operations: [line], evidence: [photo], attachments: [upload] }
    const { runId } = await f.reserve(plan)
    await f.fixture.fake.fault('malformed')
    assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
    await f.fixture.fake.fault('')
    const state = async (key: string) =>
      (await f.states(runId)).find((each) => each.operationKey === key)!
    const create = await state(line.operationKey)
    assert.deepEqual([create.certainty, create.remotePks.length], ['unknown', 1])
    await f.fixture.fake.deleteItem(create.remotePks[0])

    const check = await f.recover(runId, line.operationKey, 'verify_effect')
    const result = await f.apply(runId, { recoveryIds: [check] })

    assert.strictEqual(result.state, 'settled_incomplete')
    assert.strictEqual((await state(line.operationKey)).conflict, 'own_record_missing')
    for (const key of [
      linkEffectKey(line.operationKey),
      tagsEffectKey(line.operationKey),
      stockAttachmentKey(upload.artifactKey),
    ]) {
      await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow(
        /effect_create_not_recoverable/,
      )
    }
    const writes = (await f.requests()).filter(({ method, path }) => {
      return method !== 'GET' && path !== '/api/barcode/'
    })
    assert.deepEqual(
      writes.map(({ path }) => path),
      ['/api/stock/'],
    )
    // Nothing holds the source any longer.
    await f.reserve({ operations: [f.stock('b')] })
  })

  test('an update sent just before a crash is closed as lost, then confirmed by its read-back', async (t) => {
    const { f, runId, patches, state, key, offer, recover } = await tagged(t)
    const crash = once('create', 'response_received', () => Promise.reject(new Error('crash')), 2)
    await expect(f.apply(runId, { checkpoint: crash })).rejects.toThrow('crash')
    assert.lengthOf(await patches(), 1)
    assert.strictEqual((await state(key)).certainty, 'unknown')
    assert.strictEqual((await offer()).recovery_action, 'verify_effect')

    assert.strictEqual((await recover('verify_effect')).state, 'settled_complete')
    assert.lengthOf(await patches(), 1)
  })

  test('nothing follows an unknown tags step, not even its own photo or the next line', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const photo = await f.seedVersion('image/png', PART_ATTACHMENT_PNG)
    const upload = f.attachment('a', photo)
    const { runId } = await f.reserve({
      operations: [f.stock('a', { tags: TAGS }), f.stock('b', { tags: TAGS })],
      evidence: [photo],
      attachments: [upload],
    })
    await f.fixture.fake.fault('stock_tags_deferred')
    assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
    assert.lengthOf(await f.requests('POST', '/api/stock/'), 1)
    const states = new Map((await f.states(runId)).map((item) => [item.operationKey, item]))
    for (const key of [stockAttachmentKey(upload.artifactKey), f.capture.b.id]) {
      assert.strictEqual(states.get(key)!.certainty, 'none')
    }
    assert.strictEqual(states.get(linkEffectKey(f.capture.a.id))!.certainty, 'confirmed')

    await f.fixture.fake.fault('')
    const recoveryIds = [await f.recover(runId, tagsEffectKey(f.capture.a.id), 'resend_tags')]
    // A recovery applies the step it was chosen for; the rest are then the operator's to resume.
    assert.strictEqual((await f.apply(runId, { recoveryIds })).state, 'settled_incomplete')
    const after = await f.states(runId)
    const offers = after.map((item) => [
      item.operationKey,
      supportedEffectResultState(item, { inactive: true, recoveryRequired: false }, after)
        .recovery_action,
    ])
    assert.includeDeepMembers(offers, [
      [stockAttachmentKey(upload.artifactKey), 'resume_effect'],
      [f.capture.b.id, 'resume_effect'],
    ])
    assert.lengthOf(await f.requests('POST', '/api/stock/'), 1)
  })

  test('a price in a currency InvenTree doesn’t offer is a refused create, with nothing after it', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const details = { purchase_price: '1', purchase_price_currency: 'XAU' }
    const { runId } = await f.reserve({
      operations: [f.stock('a', { details, tags: TAGS })],
    })
    assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')
    const states = await f.states(runId)
    const stock = states.find((item) => item.kind === 'create_stock')
    assert.deepInclude(stock, { certainty: 'none', rejected: true, remotePks: [] })
    for (const step of states.filter((item) => item !== stock)) {
      assert.deepInclude(step, { certainty: 'none', ruledOutBy: 'not_made' }, step.kind)
    }
    assert.lengthOf(await f.requests('POST', '/api/barcode/link/'), 0)
    assert.deepEqual(await f.fixture.fake.items(), [])
  })
})
