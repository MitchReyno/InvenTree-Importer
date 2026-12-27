import { assert, describe, expect, test } from 'vitest'
import type { Checkpoint } from '#/execution/apply.service.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { found, notMade } from '#test/support/lost-run.ts'
import { onCall, recordFilesRun } from '#test/support/record-files-run.ts'
import { onCreate } from '#test/support/fake-inventory.ts'

useSystemClock()

const STOCK_FILES = 2
const refused = { status: 400, body: { attachment: ['Refused.'] } }

describe('record-files-apply.service', () => {
  /** A settled round that made two stock items and nothing else. */
  async function settled(...given: Parameters<typeof recordFilesRun>) {
    const run = await recordFilesRun(...given)
    assert.strictEqual((await run.apply()).state, 'settled_complete')
    run.inventory.calls.length = 0
    return run
  }

  test('each record the round wrote to gets its file, which is read back and downloaded', async () => {
    const { apply, inventory, send, reasons, files, tables, witnessed } = await recordFilesRun({
      makes: 'all',
    })
    await apply()
    const effects = structuredClone(tables.executor_supported_intent)
    inventory.calls.length = 0
    witnessed.length = 0

    assert.deepEqual(await send(), { ended: 'sent' })

    assert.deepEqual(await reasons(), [
      ['company', null],
      ['part', null],
      ['manufacturerpart', null],
      ['supplierpart', null],
      ['stockitem', null],
      ['stockitem', null],
    ])
    assert.deepEqual(
      inventory.calls.slice(0, 4).map(([method]) => method),
      ['readSupported', 'sendRecordFile', 'readPartAttachmentMetadata', 'readPartAttachmentFile'],
    )
    assert.lengthOf(inventory.calls, 6 * 4)
    assert.lengthOf(witnessed, 6)
    assert.deepEqual(tables.executor_supported_intent, effects)
    const [company] = await files()
    const row = [...inventory.records.values()].find((item) => item.filename === company!.name)
    assert.deepInclude(row, { model_type: 'company', comment: company!.comment })
  })

  test('sending them again sends nothing', async () => {
    const { send, inventory } = await settled()
    await send()
    inventory.calls.length = 0

    assert.deepEqual(await send(), { ended: 'sent' })
    assert.deepEqual(inventory.calls, [])
  })

  test('a lost upload stops the rest, and is found before it would be sent again', async () => {
    const run = await settled()
    run.faults.instead = onCall('sendRecordFile', 'drop')

    await run.send()
    assert.deepEqual(await run.reasons(), [
      ['stockitem', 'not_known'],
      ['stockitem', 'not_sent'],
    ])

    run.faults.instead = () => undefined
    await run.send()
    assert.deepEqual(await run.reasons(), [
      ['stockitem', null],
      ['stockitem', null],
    ])
    assert.lengthOf(run.uploads(), STOCK_FILES, 'the kept copy was found, not sent twice')
  })

  test('a lost upload InvenTree never got is sent again after the look', async () => {
    const run = await settled()
    run.faults.instead = onCall('sendRecordFile', 'drop')
    await run.send()
    for (const key of [...run.inventory.records.keys()]) {
      if (key.startsWith('attachment:')) {
        run.inventory.records.delete(key)
      }
    }
    run.faults.instead = () => undefined

    await run.send()

    assert.lengthOf(run.uploads(), STOCK_FILES + 1)
    assert.isTrue((await run.reasons()).every(([, reason]) => reason === null))
    // The same bytes, though the first name is taken in the fake's storage.
    const [first, , again] = run.uploads()
    assert.deepEqual(first, again)
  })

  test('a file of the same name with other bytes isn’t ours, and the next is looked at', async () => {
    const run = await settled()
    run.faults.instead = onCall('sendRecordFile', 'drop')
    await run.send()
    const [file] = await run.files()
    const path = `/media/attachments/${file!.recordModel}/${file!.recordPk}/${file!.name}`
    run.inventory.files.set(path, Buffer.from('{}'))
    run.faults.instead = () => undefined

    await run.send()

    assert.lengthOf(run.uploads(), STOCK_FILES + 1)
    assert.isTrue((await run.reasons()).every(([, reason]) => reason === null))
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
      const run = await settled()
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
      const run = await settled()
      run.faults.instead = onCall(method, reply)

      await run.send()

      assert.deepEqual((await run.reasons())[0], ['stockitem', reason])
      assert.deepEqual((await run.reasons())[1], ['stockitem', 'not_sent'])
      assert.lengthOf(run.uploads(), sent)
    })
  }

  for (const reply of [
    'drop',
    { status: 500, body: {} },
    { status: 200, body: { results: 'none' } },
  ] as const) {
    test(`a look answered with ${JSON.stringify(reply)} doesn’t send the file again`, async () => {
      const run = await settled()
      run.faults.instead = onCall('sendRecordFile', 'drop')
      await run.send()
      run.faults.instead = onCall('listNewestAttachments', reply)

      await run.send()

      // The other file, never tried, went first.
      assert.lengthOf(run.uploads(), STOCK_FILES)
      assert.deepEqual(await run.reasons(), [
        ['stockitem', 'not_known'],
        ['stockitem', null],
      ])
    })
  }

  test('a record the writer may not view has no list trusted, and nothing is sent again', async () => {
    const run = await settled()
    run.faults.instead = onCall('sendRecordFile', 'drop')
    await run.send()
    const [file] = await run.files()
    run.inventory.calls.length = 0
    // InvenTree 1.7 answers 403 to the record and an empty list for its attachments.
    run.faults.instead = ([method, , pk]) =>
      method === 'readSupported' && pk === file!.recordPk
        ? { status: 403, body: {} }
        : method === 'listNewestAttachments'
          ? { status: 200, body: { results: [] } }
          : undefined

    await run.send()
    await run.send()

    assert.deepEqual((await run.reasons())[0], ['stockitem', 'not_allowed'])
    assert.isFalse(run.inventory.calls.some(([method]) => method === 'listNewestAttachments'))
    assert.lengthOf(run.uploads(), 1, 'only the other file')
  })

  for (const reply of ['drop', { status: 404, body: {} }] as const) {
    test(`a look whose download answers ${JSON.stringify(reply)} sends nothing`, async () => {
      const run = await settled()
      run.faults.instead = onCall('sendRecordFile', 'drop')
      await run.send()
      const [file] = await run.files()
      run.faults.instead = ([method, asked]) =>
        method === 'readPartAttachmentFile' &&
        (asked as { partPk: string }).partPk === file!.recordPk
          ? reply
          : undefined

      await run.send()
      await run.send()

      const sent = run.uploads().filter(([, body]) => String(body).includes(file!.name))
      assert.lengthOf(sent, 1)
      assert.deepEqual(await run.reasons(), [
        ['stockitem', 'not_known'],
        ['stockitem', null],
      ])
    })
  }

  test('a listed copy at another server’s address is not fetched, and nothing is sent', async () => {
    const run = await settled()
    run.faults.instead = onCall('sendRecordFile', 'drop')
    await run.send()
    const [file] = await run.files()
    const { recordModel, recordPk, name } = file!
    const row = {
      pk: 1,
      model_type: recordModel,
      model_id: recordPk,
      attachment: `https://x.invalid/${name}`,
    }
    run.faults.instead = ([method, , pk]) =>
      method === 'listNewestAttachments' && pk === recordPk
        ? { status: 200, body: { results: [row] } }
        : undefined

    await run.send()
    await run.send()

    assert.deepEqual((await run.reasons())[0], ['stockitem', 'not_known'])
    assert.lengthOf(run.uploads(), STOCK_FILES)
  })

  test('a round’s files all go in one try to an InvenTree that serves no media, and none twice', async () => {
    const every = 6
    const run = await settled({ makes: 'all' })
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

  test('a record whose file always fails holds up nothing past the next try', async () => {
    const run = await settled()
    const [first] = [...run.inventory.records.keys()].map((key) => key.split(':')[1])
    const reads = () =>
      run.inventory.calls.filter(
        ([method, , pk]) => method === 'readSupported' && String(pk) === first,
      ).length
    run.faults.instead = ([method, , pk]) =>
      method === 'readSupported' && String(pk) === first ? { status: 503, body: {} } : undefined

    await run.send()
    assert.deepEqual(await run.reasons(), [
      ['stockitem', 'not_sent'],
      ['stockitem', 'not_sent'],
    ])
    await run.send()

    assert.deepEqual(await run.reasons(), [
      ['stockitem', 'not_sent'],
      ['stockitem', null],
    ])
    assert.strictEqual(reads(), 2, 'it is still tried, after the others')
  })

  test('a server that is down is asked once for each try', async () => {
    const run = await settled()
    run.faults.instead = () => ({ status: 503, body: {} })

    for (const asked of [1, 2, 3]) {
      await run.send()
      assert.lengthOf(run.inventory.calls, asked)
    }
  })

  for (const [name, method, reply] of [
    ['was taken away', 'readPartAttachmentMetadata', deletedReply('attachment')],
    ['is on another record', 'readPartAttachmentMetadata', { status: 200, body: { pk: 1 } }],
    ['holds other bytes', 'readPartAttachmentFile', { status: 200, body: {} }],
  ] as const) {
    test(`a kept file that ${name} is not attached, and the others go on`, async () => {
      const run = await settled()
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
    const run = await settled()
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
    const run = await settled()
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
    const run = await settled()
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
    const run = await settled()
    let stopping = false
    const checkpoint = async (phase: Checkpoint, kind: string) => {
      stopping ||= phase === 'intent_committed' && kind === 'upload'
    }

    await run.send({ stopped: () => stopping, checkpoint })

    assert.lengthOf(run.uploads(), 0)
    assert.deepEqual((await run.reasons())[0], ['stockitem', 'not_sent'])
  })

  for (const code of [
    'apply_disabled',
    'external_epoch_mismatch',
    'deployment_binding_mismatch',
    'earlier_build_fenced',
  ] as const) {
    test(`a deployment that answers ${code} sends nothing`, async () => {
      const run = await settled()
      const check = () => Promise.reject(new Error(code))

      assert.deepEqual(await run.send({ gate: { ...run.deps.gate, check } }), {
        ended: 'unavailable',
      })
      assert.deepEqual(run.inventory.calls, [])
    })
  }

  test('a profile whose capability isn’t the plan’s sends nothing', async () => {
    const run = await settled()
    const profile = { ...run.deps.profile, effectsCapability: 'owned-fake-effects/4' as const }

    assert.deepEqual(await run.send({ profile }), { ended: 'unavailable' })
    assert.deepEqual(await run.files(), [])
  })

  test('any other failure is thrown, and a basis that isn’t the plan’s is one', async () => {
    const run = await settled()
    const check = () => Promise.reject(new Error('restore_history_missing'))

    await expect(run.send({ gate: { ...run.deps.gate, check } })).rejects.toThrow(
      'restore_history_missing',
    )
    await expect(run.send({}, { basis: '{}' })).rejects.toThrow()
    assert.deepEqual(await run.files(), [])
  })

  test('while a step’s outcome is unknown, no file is made', async () => {
    const run = await recordFilesRun({ makes: 'stock' }, onCreate('create_stock', 'drop'))
    assert.strictEqual((await run.apply()).state, 'recovery_required')

    assert.deepEqual(await run.send(), { ended: 'not_settled' })
    assert.deepEqual(await run.files(), [])
  })

  test('an answered create’s file says what the operator said', async () => {
    const run = await recordFilesRun({ makes: 'stock' }, onCreate('create_stock', 'drop'))
    await run.apply()
    const key = (await run.states()).find((state) => state.certainty === 'unknown')!.operationKey
    const [made] = [...run.inventory.records.values()]
    await run.apply([await run.recover(key, found(made!.pk as string))])
    await run.apply([await run.recover(run.keys.stock, 'resume_effect')])

    await run.send()

    const texts = run.tables.executor_record_file!.map((row) => String(row.file_bytes))
    assert.lengthOf(
      texts.filter((text) => text.includes('"named_by":"operator"')),
      1,
    )
  })

  test('a record nothing was made of gets no file', async () => {
    const run = await recordFilesRun({ makes: 'stock' }, onCreate('create_stock', 'drop'))
    await run.apply()
    const key = (await run.states()).find((state) => state.certainty === 'unknown')!.operationKey
    run.inventory.records.clear()
    await run.apply([await run.recover(key, notMade())])

    await run.send()

    assert.isFalse(
      run.tables.executor_record_file!.some((row) => row.record_pk === null),
      'only records with an ID',
    )
  })

  test('a step that ends differently later is due another file, which names the first', async () => {
    const run = await recordFilesRun({ makes: 'stock', stockTags: ['reel'] })
    // The app stops once the first item is linked, before its tags are set.
    const checkpoint = async (phase: Checkpoint) => {
      const linked = (await run.states()).some(
        ({ kind, certainty }) => kind === 'link_stock_barcode' && certainty === 'confirmed',
      )
      if (phase === 'before_authorize' && linked) {
        throw new Error('stopped here')
      }
    }
    await expect(run.apply([], { checkpoint })).rejects.toThrow('stopped here')
    await run.send()
    const before = await run.files()
    assert.lengthOf(before, 1)
    for (;;) {
      const next = (await run.states()).find(resumable)
      if (!next) {
        break
      }
      await run.apply([await run.recover(next.operationKey, 'resume_effect')])
    }
    assert.strictEqual((await run.snapshot()).state, 'settled_complete')

    await run.send()

    const after = await run.files()
    assert.lengthOf(after, 3, 'the first item’s second file, and the second item’s')
    const second = run.tables.executor_record_file!.find((row) => row.follows_id !== null)!
    const first = before.find((file) => file.id === second.follows_id)!
    assert.include(String(second.file_bytes), first.fileDigest.toString('hex'))
    assert.deepEqual(
      after.slice(0, before.length).map(({ fileDigest }) => fileDigest),
      before.map(({ fileDigest }) => fileDigest),
    )
  })
})
