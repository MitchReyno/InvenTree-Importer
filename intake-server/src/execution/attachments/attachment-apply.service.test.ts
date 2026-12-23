import { testId } from '@invimport/contracts/testing'
import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { selectedAttachmentRecoveries } from '#/execution/apply.service.ts'
import { cancelRun, snapshot } from '#/execution/authority.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { executorRun, PHOTO_BYTES } from '#test/support/executor-run.ts'
import { journalCreate, MEDIA_PLAN, RUN, TWO_FILE_PLAN } from '#test/support/fake-executor.ts'
import type { AnswerInstead } from '#test/support/fake-stock-server.ts'
import { applyAttachments } from './attachment-apply.service.ts'
import { selectAttachmentRecovery } from './attachment-recovery.service.ts'

useSystemClock()

const ARTIFACT = testId('e', 1)
const LINE = MEDIA_PLAN.operations[0]!
const ITEM = '7101'
const UPLOAD = '/api/stock/attachment/'
const LOOKUP = `${UPLOAD}artifact/${ARTIFACT}/`
const DOWNLOAD = `${UPLOAD}8101/download/`
const READ_ITEM = `/api/stock/${ITEM}/`

type Certainty = 'confirmed' | 'unknown' | 'none'

/** A media run whose stock line is `stock`, and the server holding that line's item. */
async function run(
  t: TestHooks,
  {
    answer,
    refuse,
    stock = 'confirmed',
    plan = MEDIA_PLAN,
  }: {
    answer?: AnswerInstead
    refuse?: AnswerInstead
    stock?: Certainty
    plan?: typeof MEDIA_PLAN
  } = {},
) {
  const started = await executorRun(t, { plan, answer, refuse })
  const { client, server, tables, deps, pool, transport } = started
  journalCreate(tables, LINE.operationKey, { id: testId('9', 1), certainty: stock })
  const { part, location, quantity, barcode } = LINE
  server.items.set(ITEM, { pk: ITEM, part, location, quantity, barcode })
  const apply = async (selected: string[] = [], changes: Partial<ApplyDependencies> = {}) => {
    const recoveries = await selectedAttachmentRecoveries(pool, selected)
    await applyAttachments(
      { ...deps, ...changes },
      RUN.runId,
      transport,
      recoveries,
      selected.length > 0,
      deps.writer.check,
    )
    const [attachment] = (await snapshot(client, RUN.runId)).attachments
    return attachment!
  }
  const recover = () => selectAttachmentRecovery(client, RUN.runId, ARTIFACT, RUN.actorId)
  const sent = () => server.requests.map(({ method, url }) => `${method} ${url}`)
  return { ...started, apply, recover, sent }
}
const once = (method: string, url: string, reply: ReturnType<AnswerInstead>): AnswerInstead => {
  let used = false
  return (request) => {
    if (used || request.method !== method || request.url !== url) {
      return undefined
    }
    used = true
    return reply
  }
}

describe('attachment-apply.service', () => {
  test('the approved file is uploaded to its item and confirmed by downloading it', async (t) => {
    const { apply, sent, server } = await run(t)

    const attachment = await apply()

    assert.deepInclude(attachment, {
      certainty: 'confirmed',
      remotePk: '8101',
      verification: 'matches',
    })
    assert.deepEqual(sent(), [`GET ${READ_ITEM}`, `POST ${UPLOAD}`, `GET ${DOWNLOAD}`])
    const { receipt, bytes } = server.attachments.get('8101')!
    assert.strictEqual(bytes, PHOTO_BYTES.toString())
    assert.deepInclude(receipt, { artifact: ARTIFACT, stock: ITEM, sha256: sha256Hex(PHOTO_BYTES) })
  })

  test('an upload is witnessed before it is sent, and a confirmed one is not repeated', async (t) => {
    const { apply, tables, witnessed, server } = await run(t)

    await apply()
    const upload = tables.executor_attachment_intent!.find(
      (row) => row.kind === 'create_attachment',
    )!
    assert.deepEqual(witnessed, [{ intentId: upload.id as string, sent: 0 }])

    await apply()
    assert.lengthOf(server.writes(), 1)
  })

  test('nothing is uploaded unless the item is there as approved', async (t) => {
    for (const reply of [
      { status: 404, body: {} },
      { status: 200, body: { pk: ITEM, part: '30', location: '43', quantity: '10', barcode: '' } },
      'drop',
    ] as const) {
      const changed = await run(t, { answer: once('GET', READ_ITEM, reply) })

      assert.strictEqual((await changed.apply()).certainty, 'none')
      assert.lengthOf(changed.server.writes(), 0)
    }
    for (const stock of ['unknown', 'none'] as const) {
      const unconfirmed = await run(t, { stock })
      await unconfirmed.apply()
      assert.deepEqual(unconfirmed.sent(), [])
    }
  })

  test('a lost upload stays unknown until a recovery finds it, and is never sent again', async (t) => {
    const lost = await run(t, { answer: once('POST', UPLOAD, 'drop') })

    assert.deepInclude(await lost.apply(), { certainty: 'unknown', remotePk: null })
    await lost.apply()
    assert.lengthOf(lost.server.writes(), 1)

    const found = await lost.apply([await lost.recover()])

    assert.deepInclude(found, { certainty: 'confirmed', remotePk: '8101' })
    assert.deepEqual(lost.sent().slice(-2), [`GET ${LOOKUP}`, `GET ${DOWNLOAD}`])
    assert.lengthOf(lost.server.writes(), 1)
  })

  test('an upload answered without a full receipt is looked up by its own key', async (t) => {
    const { apply, sent } = await run(t, {
      answer: once('POST', UPLOAD, { status: 201, body: { pk: '8101' } }),
    })

    assert.deepInclude(await apply(), { certainty: 'confirmed', remotePk: '8101' })
    assert.include(sent(), `GET ${LOOKUP}`)
  })

  test('a lookup that fails or finds another file leaves the upload unknown', async (t) => {
    const other = {
      capability: 'owned-fake-media/1',
      pk: '8101',
      artifact: ARTIFACT,
      stock: '7102',
      sha256: sha256Hex(PHOTO_BYTES),
      byte_size: '5',
      media_type: 'image/png',
    }
    for (const [reply, verification] of [
      ['drop', null],
      [{ status: 503, body: {} }, 'unavailable'],
      [{ status: 200, body: other }, 'unavailable'],
    ] as const) {
      const lose = once('POST', UPLOAD, 'drop')
      const look = once('GET', LOOKUP, reply)
      const { apply, recover, sent } = await run(t, {
        answer: (request) => lose(request) ?? look(request),
      })
      await apply()

      assert.deepInclude(await apply([await recover()]), { certainty: 'unknown', verification })
      assert.strictEqual(sent().at(-1), `GET ${LOOKUP}`)
    }
  })

  test('a cancelled run uploads nothing', async (t) => {
    const { apply, client, sent } = await run(t)
    await cancelRun(client, RUN.runId, RUN.actorId)

    assert.strictEqual((await apply()).certainty, 'none')
    assert.deepEqual(sent(), [])
  })

  test('a recovery of one file leaves the others alone', async (t) => {
    const { apply, client, recover, server, tables } = await run(t, { plan: TWO_FILE_PLAN })
    const second = TWO_FILE_PLAN.operations[1]!
    journalCreate(tables, second.operationKey, { id: testId('9', 2), remotePk: '7102' })
    const { part, location, quantity, barcode } = second
    server.items.set('7102', { pk: '7102', part, location, quantity, barcode })

    await apply([await recover()])

    const { attachments } = await snapshot(client, RUN.runId)
    assert.deepEqual(
      attachments.map((attachment) => attachment.certainty),
      ['confirmed', 'none'],
    )
    assert.lengthOf(server.writes(), 1)
  })

  describe('a refusal', () => {
    const refusal = (stock: string) => ({
      status: 409,
      body: {
        capability: 'owned-fake-media/1',
        artifact: ARTIFACT,
        stock,
        sha256: sha256Hex(PHOTO_BYTES),
        byte_size: '5',
        media_type: 'image/png',
        effect: 'none',
        reason: 'fixture_refusal',
      },
    })

    test('naming this exact file proves nothing was stored, so it can be repaired', async (t) => {
      const { apply, recover, server } = await run(t, {
        refuse: once('POST', UPLOAD, refusal(ITEM)),
      })

      assert.strictEqual((await apply()).certainty, 'none')
      assert.strictEqual(server.requests.at(-1)!.method, 'POST')
      assert.strictEqual((await apply([await recover()])).certainty, 'confirmed')
      assert.lengthOf(server.writes(), 2)
    })

    test('naming another item proves nothing', async (t) => {
      const { apply } = await run(t, { refuse: once('POST', UPLOAD, refusal('7102')) })

      assert.deepInclude(await apply(), {
        certainty: 'unknown',
        verification: 'missing_or_changed',
      })
    })
  })

  test('a file that reads back changed, gone or not at all is not confirmed', async (t) => {
    const receipt = {
      capability: 'owned-fake-media/1',
      pk: '8101',
      artifact: ARTIFACT,
      stock: ITEM,
      sha256: sha256Hex(PHOTO_BYTES),
      byte_size: '5',
      media_type: 'image/png',
    }
    const frame = (named: object, bytes: string) =>
      Buffer.from(`${JSON.stringify({ ...receipt, ...named })}\n${bytes}`)
    for (const [reply, verification] of [
      [{ status: 200, body: frame({}, 'phot0') }, 'missing_or_changed'],
      [{ status: 200, body: frame({ stock: '7102' }, 'photo') }, 'missing_or_changed'],
      [{ status: 404, body: {} }, 'missing_or_changed'],
      [{ status: 503, body: {} }, 'unavailable'],
      ['drop', null],
    ] as const) {
      const { apply } = await run(t, { answer: once('GET', DOWNLOAD, reply) })

      assert.deepInclude(await apply(), { certainty: 'unknown', remotePk: '8101', verification })
    }
  })

  test('losing the claim after an intent is recorded as never sent', async (t) => {
    const { client, deps, server, tables, transport } = await run(t)
    let healthy = true

    await applyAttachments(
      {
        ...deps,
        checkpoint: async (phase, kind) => {
          healthy &&= !(phase === 'intent_committed' && kind === 'create_attachment')
        },
      },
      RUN.runId,
      transport,
      [],
      false,
      async () => {
        if (!healthy) {
          throw new Error('writer_connection_lost')
        }
      },
    )

    assert.lengthOf(server.writes(), 0)
    assert.strictEqual(tables.executor_attachment_result!.at(-1)!.outcome, 'proven_not_sent')
    assert.strictEqual((await snapshot(client, RUN.runId)).attachments[0]!.certainty, 'none')
  })

  test('a runner without the upload store sends nothing', async (t) => {
    const { apply, sent } = await run(t)

    await expect(apply([], { mediaStore: undefined })).rejects.toThrow('media_storage_unavailable')
    assert.deepEqual(sent(), [])
  })
})
