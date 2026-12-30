import { Refusal } from '#/errors/refusal.ts'
import { assert, describe, expect, test } from 'vitest'
import type { Checkpoint } from '#/execution/apply.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { appliedFilesRun, onCall } from '#test/support/record-files-run.ts'

useSystemClock()

const STOCK_FILES = 2
const refused = { status: 400, body: { attachment: ['Refused.'] } }

describe('record-files-apply.service', () => {
  test('each record the round wrote to gets its file, which is read back and downloaded', async () => {
    const { inventory, send, reasons, files, tables, witnessed } = await appliedFilesRun({
      makes: 'each',
      photographed: false,
    })
    const effects = structuredClone(tables.executor_supported_intent)

    assert.deepEqual(await send(), { ended: 'sent' })

    assert.deepEqual(await reasons(), [
      ['company', null],
      ['part', null],
      ['manufacturerpart', null],
      ['supplierpart', null],
      ['stockitem', null],
    ])
    assert.deepEqual(
      inventory.calls.slice(0, 4).map(([method]) => method),
      ['readSupported', 'sendRecordFile', 'readPartAttachmentMetadata', 'readPartAttachmentFile'],
    )
    assert.lengthOf(inventory.calls, 5 * 4)
    assert.lengthOf(witnessed, 5)
    assert.deepEqual(tables.executor_supported_intent, effects)
    const [company] = await files()
    const row = [...inventory.records.values()].find((item) => item.filename === company!.name)
    assert.deepInclude(row, { model_type: 'company', comment: company!.comment })
  })

  test('a round’s files all go in one try to an InvenTree that serves no media, and none twice', async () => {
    const every = 5
    const run = await appliedFilesRun({ makes: 'each', photographed: false })
    run.faults.instead = ([method]) =>
      method === 'readPartAttachmentFile' ? { status: 404, body: {} } : undefined

    await run.send()
    assert.lengthOf(run.uploads(), every)
    await run.send()
    await run.send()

    assert.lengthOf(run.uploads(), every)
    assert.isTrue((await run.reasons()).every(([, reason]) => reason === 'not_known'))

    run.faults.instead = () => undefined
    await run.send()
    assert.lengthOf(run.uploads(), every)
    assert.isTrue((await run.reasons()).every(([, reason]) => reason === null))
  })

  test('sending them again sends nothing', async () => {
    const { send, inventory } = await appliedFilesRun()
    await send()
    inventory.calls.length = 0

    assert.deepEqual(await send(), { ended: 'sent' })
    assert.deepEqual(inventory.calls, [])
  })

  for (const [name, reply, first, second] of [
    ['a refusal, after which the others go on', refused, 'refused', null],
    ['a wrong user', { status: 401, body: {} }, 'not_allowed', 'not_sent'],
    ['no permission', { status: 403, body: {} }, 'not_allowed', 'not_sent'],
    ['a server error', { status: 500, body: {} }, 'not_known', 'not_sent'],
    ['an unknown route', { status: 404, body: {} }, 'not_known', 'not_sent'],
    ['a create with no ID', { status: 201, body: {} }, 'not_known', 'not_sent'],
  ] as const) {
    test(`an upload answered with ${name}`, async () => {
      const run = await appliedFilesRun()
      run.faults.instead = onCall('sendRecordFile', reply)

      await run.send()

      assert.deepEqual(await run.reasons(), [
        ['stockitem', first],
        ['stockitem', second],
      ])
    })
  }

  for (const [method, reply, reason, sent] of [
    ['readSupported', { status: 503, body: {} }, 'not_sent', 0],
    ['readSupported', { status: 200, body: { pk: '999' } }, 'not_sent', 0],
    ['readSupported', 'drop', 'not_sent', 0],
    ['readPartAttachmentMetadata', { status: 503, body: {} }, 'not_known', 1],
    ['readPartAttachmentMetadata', 'drop', 'not_known', 1],
    ['readPartAttachmentFile', { status: 503, body: {} }, 'not_known', 1],
    ['readPartAttachmentFile', 'drop', 'not_known', 1],
  ] as const) {
    test(`${method} answered with ${JSON.stringify(reply)} stops until asked`, async () => {
      const run = await appliedFilesRun()
      run.faults.instead = onCall(method, reply)

      await run.send()

      assert.deepEqual((await run.reasons())[0], ['stockitem', reason])
      assert.deepEqual((await run.reasons())[1], ['stockitem', 'not_sent'])
      assert.lengthOf(run.uploads(), sent)
    })
  }

  for (const [name, method, reply] of [
    ['was taken away', 'readPartAttachmentMetadata', deletedReply('attachment')],
    ['is on another record', 'readPartAttachmentMetadata', { status: 200, body: { pk: 1 } }],
    ['holds other bytes', 'readPartAttachmentFile', { status: 200, body: {} }],
  ] as const) {
    test(`a kept file that ${name} is not attached, and the others go on`, async () => {
      const run = await appliedFilesRun()
      const gone = { status: 404, body: { detail: 'No Attachment matches the given query.' } }
      run.faults.instead = onCall(
        method,
        method.endsWith('Metadata') && reply.status === 404 ? gone : reply,
      )

      await run.send()

      assert.deepEqual(await run.reasons(), [
        ['stockitem', 'changed'],
        ['stockitem', null],
      ])
    })
  }

  test('a kept file at another server’s address is never fetched, and the others go on', async () => {
    const run = await appliedFilesRun()
    const [item] = [...run.inventory.records.keys()].map((key) => key.split(':')[1])
    const elsewhere = {
      pk: 1,
      model_type: 'stockitem',
      model_id: item,
      attachment: 'https://x.invalid/a.json',
    }
    run.faults.instead = onCall('readPartAttachmentMetadata', { status: 200, body: elsewhere })

    await run.send()

    const fetched = run.inventory.calls.filter(([method]) => method === 'readPartAttachmentFile')
    assert.deepEqual(
      fetched.map(([, asked]) => (asked as { partPk: string }).partPk === item),
      [false],
    )
    assert.deepEqual(await run.reasons(), [
      ['stockitem', 'not_known'],
      ['stockitem', null],
    ])
  })

  test('a deleted record’s file is over, and is never asked about again', async () => {
    const run = await appliedFilesRun()
    run.inventory.records.delete([...run.inventory.records.keys()][0]!)

    await run.send()
    run.inventory.calls.length = 0
    await run.send()

    assert.deepEqual(await run.reasons(), [
      ['stockitem', 'record_deleted'],
      ['stockitem', null],
    ])
    assert.deepEqual(run.inventory.calls, [])
  })

  test('told to stop, it finishes the request it has out and sends no more', async () => {
    const run = await appliedFilesRun()
    let stopping = false
    const checkpoint = async (phase: Checkpoint, kind: string) => {
      stopping ||= phase === 'intent_committed' && kind === 'read_back'
    }

    assert.deepEqual(await run.send({ stopped: () => stopping, checkpoint }), { ended: 'gave_way' })
    assert.strictEqual(run.inventory.calls.at(-1)![0], 'readPartAttachmentMetadata')
    assert.deepEqual((await run.reasons())[0], ['stockitem', 'not_known'])

    await run.send()
    assert.lengthOf(run.uploads(), STOCK_FILES, 'the first was found, not sent again')
  })

  test('told to stop after an upload’s intent, it sends nothing and knows so', async () => {
    const run = await appliedFilesRun()
    let stopping = false
    const checkpoint = async (phase: Checkpoint, kind: string) => {
      stopping ||= phase === 'intent_committed' && kind === 'upload'
    }

    await run.send({ stopped: () => stopping, checkpoint })

    assert.lengthOf(run.uploads(), 0)
    assert.deepEqual((await run.reasons())[0], ['stockitem', 'not_sent'])
  })

  for (const failure of [
    new Error('apply_disabled'),
    new Error('external_epoch_mismatch'),
    new Refusal(409, 'deployment_binding_mismatch'),
  ]) {
    test(`a deployment that answers ${failure.message} sends nothing`, async () => {
      const run = await appliedFilesRun()
      const check = () => Promise.reject(failure)

      assert.deepEqual(await run.send({ gate: { ...run.deps.gate, check } }), {
        ended: 'unavailable',
      })
      assert.deepEqual(run.inventory.calls, [])
    })
  }

  test('a profile whose capability isn’t the plan’s sends nothing', async () => {
    const run = await appliedFilesRun()
    const profile = { ...run.deps.profile, effectsCapability: 'owned-fake-effects/4' as const }

    assert.deepEqual(await run.send({ profile }), { ended: 'unavailable' })
    assert.deepEqual(await run.files(), [])
  })

  test('any other failure is thrown, and a basis that isn’t the plan’s is one', async () => {
    const run = await appliedFilesRun()
    const check = () => Promise.reject(new Error('restore_history_missing'))

    await expect(run.send({ gate: { ...run.deps.gate, check } })).rejects.toThrow(
      'restore_history_missing',
    )
    await expect(run.send({}, { basis: '{}' })).rejects.toThrow()
    assert.deepEqual(await run.files(), [])
  })
})
