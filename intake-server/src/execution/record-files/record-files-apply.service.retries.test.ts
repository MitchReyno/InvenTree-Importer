import { assert, describe, expect, test } from 'vitest'
import type { Checkpoint } from '#/execution/apply.service.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { found, notMade } from '#test/support/lost-run.ts'
import { appliedFilesRun, onCall, recordFilesRun } from '#test/support/record-files-run.ts'

useSystemClock()

const STOCK_FILES = 2

/** What a later try does with the files an earlier one, or a step finished since, left. */
describe('record-files-apply.service.retries', () => {
  test('a lost upload stops the rest, and is found before it would be sent again', async () => {
    const run = await appliedFilesRun()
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
    const run = await appliedFilesRun()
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
    const run = await appliedFilesRun()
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

  for (const reply of [
    'drop',
    { status: 500, body: {} },
    { status: 200, body: { results: 'none' } },
  ] as const) {
    test(`a look answered with ${JSON.stringify(reply)} doesn’t send the file again`, async () => {
      const run = await appliedFilesRun()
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
    const run = await appliedFilesRun()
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
      const run = await appliedFilesRun()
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
    const run = await appliedFilesRun()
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

  test('a record whose file always fails holds up nothing past the next try', async () => {
    const run = await appliedFilesRun()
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
    const run = await appliedFilesRun()
    run.faults.instead = () => ({ status: 503, body: {} })

    for (const asked of [1, 2, 3]) {
      await run.send()
      assert.lengthOf(run.inventory.calls, asked)
    }
  })

  test('while a step’s outcome is unknown, no file is made', async () => {
    const run = await appliedFilesRun({ makes: 'stock' }, 'drop')
    assert.strictEqual((await run.snapshot()).state, 'recovery_required')

    assert.deepEqual(await run.send(), { ended: 'not_settled' })
    assert.deepEqual(await run.files(), [])
  })

  test('an answered create’s file says what the operator said', async () => {
    const run = await appliedFilesRun({ makes: 'stock' }, 'drop')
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
    const run = await appliedFilesRun({ makes: 'stock' }, 'drop')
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
    const run = await recordFilesRun({
      makes: 'stock',
      stockTags: ['reel'],
      photographed: false,
    })
    // The app stops once the first item is linked, before its tags are set.
    const linked = async () =>
      (await run.states()).some(
        ({ kind, certainty }) => kind === 'link_stock_barcode' && certainty === 'confirmed',
      )
    const checkpoint = async (phase: Checkpoint) => {
      if (phase === 'before_authorize' && (await linked())) {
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
