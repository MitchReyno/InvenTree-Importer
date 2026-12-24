import { assert, describe, test, type TestContext } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { createdText, type Reply } from '#test/support/fake-inventory.ts'
import { mayBeSent, recordRow, sentPart } from './answer-facts.service.ts'

const SENT_AT = new Date('2026-01-01T12:00:00Z')
const facts = { sentAt: SENT_AT, heldBefore: new Set(['7300']) }
const PLAN = { version: 'bench-effects-plan/5' } as const
const request = Buffer.from(
  JSON.stringify({ body: { part: '144', location: '43', quantity: '17', batch: '9402' } }),
)
const row = {
  part: 144,
  location: 43,
  quantity: 17,
  batch: '9402',
  creation_date: createdText(SENT_AT),
}

describe('answer-facts.service', () => {
  test('a read is a record only when it is the one asked for', () => {
    const read = (body: unknown) => recordRow(Buffer.from(JSON.stringify(body)), '7101')

    assert.deepEqual(read({ pk: 7101, name: 'x' }), { pk: 7101, name: 'x' })
    assert.isNull(read({ pk: 7102 }))
    assert.isNull(read({ detail: 'Not found.' }))
    assert.isNull(recordRow(Buffer.from('<html>'), '7101'))
  })

  test('an item may be the one sent only when it holds everything sent and isn’t older', () => {
    const may = (change: Record<string, unknown>, pk = '7101') =>
      mayBeSent(PLAN, request, { pk, row: { ...row, ...change } }, facts)

    assert.isTrue(may({}))
    assert.isFalse(may({ quantity: 16 }))
    assert.isFalse(may({ batch: undefined }))
    assert.isFalse(may({ creation_date: '2025-12-30 09:00' }))
    assert.isFalse(may({}, '7300'), 'preparation had already read it')
  })

  test('a list’s row may lack a field, and is still read to be sure', () => {
    const { batch: _batch, ...listed } = row
    const may = (change: Record<string, unknown>) =>
      mayBeSent(PLAN, request, { pk: '7101', row: { ...listed, ...change } }, facts, 'list')

    assert.isTrue(may({}))
    assert.isFalse(may({ batch: 'other' }))
  })

  test('the Part a stock create was sent for is read from its request', () => {
    assert.strictEqual(sentPart(request), '144')
    assert.isNull(sentPart(Buffer.from('{}')))
  })

  describe('a check of an upload', () => {
    /** The check of an upload that `instead` answers for as it is read back. */
    async function checkedUpload(
      t: TestContext,
      instead: (row: Record<string, unknown>) => Partial<Record<string, Reply>>,
    ) {
      useClock(t, manualClock().clock)
      const run: Awaited<ReturnType<typeof newRecordsRun>> = await newRecordsRun(
        { makes: 'file' },
        ([method]) => {
          const row = run.inventory.records.get('attachment:13001')
          return row && instead(row)[method]
        },
      )
      await run.apply()
      const state = (await run.states()).find(({ certainty }) => certainty === 'unknown')
      return state?.answerFacts?.check
    }

    test('says which of its fields someone changed', async (t) => {
      const check = await checkedUpload(t, (row) => ({
        readPartAttachmentMetadata: { status: 200, body: { ...row, comment: 'Edited' } },
      }))
      assert.deepInclude(check, { found: 'differs', remotePk: '13001', fields: ['comment'] })
    })

    test('says the file differs when InvenTree serves another', async (t) => {
      const check = await checkedUpload(t, () => ({
        readPartAttachmentFile: { status: 200, body: Buffer.from('another file') },
      }))
      assert.deepInclude(check, { found: 'differs', fields: ['attachment'] })
    })

    test('can’t say what the file holds when its download failed', async (t) => {
      const check = await checkedUpload(t, () => ({
        readPartAttachmentFile: { status: 503, body: {} },
      }))
      assert.deepInclude(check, { found: 'unreadable', fields: [] })
    })
  })
})
