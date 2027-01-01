import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fileBytes } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import type { Fields, Instead } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'

useSystemClock()

const FILE = '13001'
const PART = '8101'
const UNAVAILABLE = { status: 503, body: {} }

/** A run of new records, whose replies a test may change as it goes. */
async function start() {
  const { plan, keys, transfer } = newRecordsPlan({ makes: 'file' })
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call))
  return {
    ...run,
    keys,
    transfer,
    file: () => run.state(keys.file),
    uploads: () => run.inventory.calls.filter(([method]) => method === 'sendPartAttachment'),
    look: async () => run.apply([await run.recover(keys.file, 'verify_effect')]),
    answer(next: Instead) {
      instead = next
    },
  }
}
const on =
  (method: string, reply: ReturnType<Instead>): Instead =>
  ([called]) =>
    called === method ? reply : undefined

describe('part-attachment-apply.service', () => {
  test('a file is uploaded to its new Part and confirmed by downloading it', async () => {
    const { apply, file, inventory, transfer, uploads } = await start()

    await apply()

    assert.deepInclude(await file(), {
      certainty: 'confirmed',
      remotePks: [FILE],
      verification: 'matches',
    })
    assert.lengthOf(uploads(), 1)
    const row = inventory.records.get(`attachment:${FILE}`)!
    assert.deepInclude(row, { model_type: 'part', model_id: PART })
    assert.include(String(row.filename), transfer.artifactKey)
    assert.isTrue(inventory.files.get(String(row.attachment))!.equals(fileBytes(501)))
  })

  test('nothing is uploaded unless its Part answers for itself', async () => {
    for (const reply of [UNAVAILABLE, { status: 200, body: { pk: '8102' } }, 'drop'] as const) {
      const { answer, apply, keys, state, uploads } = await start()
      answer(([method, asked]) =>
        method === 'read' && (asked as Fields).kind === 'get_part' ? reply : undefined,
      )
      await apply()

      assert.lengthOf(uploads(), 0)
      assert.strictEqual((await state(keys.stock)).certainty, 'none', 'the run stops there')
    }
  })

  test('nothing is uploaded without the approved bytes', async () => {
    const { apply, uploads } = await start()

    await expect(apply([], { mediaStore: undefined })).rejects.toThrow('media_storage_unavailable')
    assert.lengthOf(uploads(), 0)
  })

  test('a file that reads back different, gone or not at all is not confirmed', async () => {
    for (const [method, reply, verification] of [
      ['readPartAttachmentMetadata', { status: 200, body: { pk: FILE } }, 'missing_or_changed'],
      ['readPartAttachmentMetadata', { status: 404, body: {} }, 'missing_or_changed'],
      ['readPartAttachmentMetadata', UNAVAILABLE, 'unavailable'],
      ['readPartAttachmentMetadata', 'drop', null],
      [
        'readPartAttachmentFile',
        { status: 200, body: Buffer.from('another file') },
        'missing_or_changed',
      ],
      ['readPartAttachmentFile', { status: 404, body: {} }, 'missing_or_changed'],
      ['readPartAttachmentFile', UNAVAILABLE, 'unavailable'],
      ['readPartAttachmentFile', 'drop', null],
    ] as const) {
      const { answer, apply, file } = await start()
      answer(on(method, reply))
      await apply()

      const now = await file()
      assert.deepEqual([now.certainty, now.verification], ['unknown', verification], method)
    }
  })

  test('an upload is looked for, never sent again', async () => {
    const { answer, apply, file, look, uploads } = await start()
    answer(on('readPartAttachmentMetadata', 'drop'))
    await apply()
    answer(() => undefined)
    await apply()
    assert.lengthOf(uploads(), 1)

    await look()

    assert.strictEqual((await file()).certainty, 'confirmed')
    assert.lengthOf(uploads(), 1)
  })

  test('a lost upload names no file, so the run waits', async () => {
    const { answer, apply, file, recover, keys, snapshot } = await start()
    answer(on('sendPartAttachment', 'drop'))
    await apply()

    assert.deepInclude(await file(), { certainty: 'unknown', remotePks: [] })
    assert.strictEqual((await snapshot()).state, 'recovery_required')
    await expect(recover(keys.file, 'verify_effect')).rejects.toThrow(
      'unattributed_effect_not_verifiable',
    )
  })

  test('a deleted file is settled, naming whether its Part went too', async () => {
    for (const [partToo, conflict] of [
      [true, 'attachment_parent_missing'],
      [false, 'own_record_missing'],
    ] as const) {
      const { answer, apply, file, inventory, look } = await start()
      answer(on('readPartAttachmentMetadata', 'drop'))
      await apply()
      answer(() => undefined)
      if (partToo) {
        inventory.records.delete(`create_part:${PART}`)
      }
      assert.deepInclude(await file(), { certainty: 'unknown', remotePks: [FILE] })
      inventory.records.delete(`attachment:${FILE}`)
      await look()
      assert.deepInclude(await file(), { certainty: 'none', conflict })
    }
  })
})
