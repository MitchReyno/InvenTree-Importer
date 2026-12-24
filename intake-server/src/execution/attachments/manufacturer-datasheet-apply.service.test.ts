import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import type { Call, Fields, Instead } from '#test/support/fake-inventory.ts'
import {
  BOOK,
  datasheetPlan,
  HELD_MAKER_PART,
  PAGES,
  placedKeys,
  type DatasheetOn,
} from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

const UNAVAILABLE = { status: 503, body: {} }
const NONE = { status: 200, body: { count: 0, next: null, previous: null, results: [] } }
const asks = ([method, asked]: Call, kind: string) =>
  method === 'matchList' && (asked as { kind: string }).kind === kind
const lists = (call: Call) => asks(call, 'list_manufacturer_part_attachments')

/** A run whose manufacturer part gets a datasheet, and whose replies a test may change as it goes. */
async function start(on: DatasheetOn = 'held', version = BOOK) {
  const { plan } = datasheetPlan(on, version)
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call))
  const { records, calls } = run.inventory
  // `supplier_part.json`'s manufacturer part, cut to what the run reads.
  records.set(`other:${HELD_MAKER_PART}`, { pk: HELD_MAKER_PART, part: '144', MPN: 'MPN-1' })
  const [datasheet, book] = placedKeys(on, version)
  return {
    ...run,
    datasheet: () => run.state(datasheet!),
    book: () => run.state(book!),
    uploads: () => calls.filter(([method]) => method === 'sendManufacturerDatasheet'),
    look: async () => run.apply([await run.recover(datasheet!, 'verify_effect')]),
    /** The files on manufacturer parts, in the order they were added. */
    files: () => [...records.values()].filter((row) => row.model_type === 'manufacturerpart'),
    answer(next: Instead) {
      instead = next
    },
  }
}
/** The existing Part as one that can take its first manufacturer part. */
const partWithNone: Instead = (call) => {
  if (asks(call, 'list_manufacturer_parts')) {
    return NONE
  }
  const [method, asked] = call
  return method === 'read' && (asked as Fields).pk === '144'
    ? { status: 200, body: { pk: 144, name: 'NE555P', locked: false, purchaseable: true } }
    : undefined
}
const file = (comment: string, pk = '900'): Fields => ({
  pk,
  model_type: 'manufacturerpart',
  model_id: HELD_MAKER_PART,
  comment,
  filename: 'other.pdf',
  attachment: '/media/attachments/manufacturerpart/88/other.pdf',
})

describe('manufacturer-datasheet-apply.service', () => {
  test('cut pages and then their book go on the manufacturer part, each proven by download', async () => {
    for (const on of ['new', 'added', 'held'] as const) {
      const run = await start(on, PAGES)
      run.answer(partWithNone)
      assert.strictEqual((await run.apply()).state, 'settled_complete', on)
      assert.deepEqual(
        run.files().map(({ comment }) => comment),
        ['Datasheet', 'Datasheet (full document)'],
      )
      for (const state of [await run.datasheet(), await run.book()]) {
        assert.deepInclude(state, { certainty: 'confirmed', verification: 'matches' })
      }
    }
  })

  test('a new Part gets the same files, under the same comments', async () => {
    const run = await start('new', PAGES)
    await run.apply()
    const onPart = [...run.inventory.records.values()].filter((row) => row.model_type === 'part')
    assert.deepEqual(
      onPart.map(({ comment }) => comment),
      ['Datasheet', 'Datasheet (full document)'],
    )
  })

  test('a datasheet found just before the upload is left, and its book is not sent either', async () => {
    const run = await start('held', PAGES)
    run.inventory.records.set('attachment:900', file('Datasheet from the maker'))
    await run.apply()

    assert.lengthOf(run.uploads(), 0)
    assert.deepInclude(await run.datasheet(), { certainty: 'none', conflict: 'datasheet_present' })
    assert.deepInclude(await run.book(), { certainty: 'none', dependencyConflict: true })
  })

  test('one added between the pages and their book keeps the book off', async () => {
    const run = await start('held', PAGES)
    let listed = 0
    run.answer((call) => {
      if (lists(call) && ++listed === 1) {
        run.inventory.records.set('attachment:900', file('Datasheet'))
      }
      return undefined
    })
    await run.apply()

    assert.lengthOf(run.uploads(), 1)
    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
    assert.strictEqual((await run.book()).conflict, 'datasheet_present')
  })

  test('another file does not count as a datasheet', async () => {
    const run = await start()
    run.inventory.records.set('attachment:900', file('Drawing'))
    await run.apply()
    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
  })

  test('nothing is sent unless the manufacturer part answers and its whole list is read', async () => {
    const part = ([method]: Call) => method === 'readSupported'
    const short = { status: 200, body: { count: 2, next: null, previous: null, results: [] } }
    const unread: [(call: Call) => boolean, ReturnType<Instead>][] = [
      [part, UNAVAILABLE],
      [part, { status: 200, body: { pk: '89' } }],
      [part, { status: 200, body: [] }],
      [part, 'drop'],
      [lists, UNAVAILABLE],
      [lists, { status: 200, body: {} }],
      [lists, short],
      [lists, 'drop'],
    ]
    for (const [asked, reply] of unread) {
      const run = await start()
      run.answer((call) => (asked(call) ? reply : undefined))
      await run.apply()
      assert.lengthOf(run.uploads(), 0)
      assert.deepInclude(await run.datasheet(), { certainty: 'none', conflict: null })
    }
  })

  test('a lost upload stops the run and is never sent again', async () => {
    const run = await start()
    run.answer(([method]) => (method === 'sendManufacturerDatasheet' ? 'drop' : undefined))
    await run.apply()
    await run.apply()

    assert.deepInclude(await run.datasheet(), { certainty: 'unknown', remotePks: [] })
    assert.lengthOf(run.uploads(), 1)
    await expect(run.look()).rejects.toThrow('unattributed_effect_not_verifiable')
  })

  test('a file not proven by its download is looked for, never sent again', async () => {
    const run = await start()
    run.answer(([method]) => (method === 'readPartAttachmentFile' ? UNAVAILABLE : undefined))
    await run.apply()
    assert.deepInclude(await run.datasheet(), { certainty: 'unknown', verification: 'unavailable' })
    run.answer(() => undefined)
    await run.look()

    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
    assert.lengthOf(run.uploads(), 1)
  })

  test('a file deleted along with its manufacturer part is settled', async () => {
    const run = await start()
    run.answer(([method]) => (method === 'readPartAttachmentFile' ? UNAVAILABLE : undefined))
    await run.apply()
    run.answer(() => undefined)
    run.inventory.records.delete('attachment:13001')
    run.inventory.records.delete(`other:${HELD_MAKER_PART}`)
    await run.look()

    assert.deepInclude(await run.datasheet(), {
      certainty: 'none',
      conflict: 'attachment_parent_missing',
    })
  })

  test('no file is read from a server with no media store', async () => {
    const run = await start()
    await expect(run.apply([], { mediaStore: undefined })).rejects.toThrow(
      'media_storage_unavailable',
    )
    assert.lengthOf(run.uploads(), 0)
  })
})
