import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import {
  fakeExecutor,
  journalCheck,
  journalUpload,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
} from '#test/support/fake-executor.ts'
import { attachmentStates } from './attachment-state.service.ts'

const [UPLOAD, RETRY] = [testId('8', 1), testId('8', 2)]
const ITEM = {
  operationKey: MEDIA_PLAN.operations[0]!.operationKey,
  certainty: 'confirmed' as const,
  remotePk: '7101',
}

/** What a check of the first upload found; an empty one found the approved file. */
type Check = Parameters<typeof journalCheck>[3]

/** What the journal says of the photo after `uploads` and `checks`. */
async function photo(
  uploads: Parameters<typeof journalUpload>[2][],
  checks: Check[] = [],
  item: Parameters<typeof attachmentStates>[3][number] = ITEM,
) {
  const { client, tables } = fakeExecutor({ plan: MEDIA_PLAN })
  uploads.forEach((upload, index) => {
    journalUpload(tables, [UPLOAD, RETRY][index]!, { attempt: index + 1, ...upload })
  })
  // Kept newest first, so only the journal's own order puts them right.
  for (const [index, check] of [...checks.entries()].reverse()) {
    journalCheck(tables, UPLOAD, index + 1, check)
  }
  const [state] = await attachmentStates(client, RUN.runId, MEDIA_PLAN, [item])
  return state!
}
const SENT = [{ certainty: 'unknown' as const }]

describe('attachment-state.service', () => {
  test('an upload is unknown until a check proves it, and one never sent is nothing', async () => {
    assert.deepInclude(await photo([]), { certainty: 'none', remotePk: null, verification: null })
    assert.strictEqual((await photo([{ certainty: 'none' }])).certainty, 'none')
    assert.deepInclude(await photo([{ certainty: 'unknown', remotePk: '8101' }]), {
      certainty: 'unknown',
      remotePk: '8101',
    })
    assert.deepInclude(await photo(SENT, [{}]), {
      certainty: 'confirmed',
      remotePk: '8101',
      verification: 'matches',
    })
  })

  test('a check proves only the same file, attachment and item', async () => {
    // `verifyAttachment` records no such match; the reader still refuses one it finds.
    for (const change of [{ bytes: 'another photo' }, { stock: '7102' }, { missing: true }]) {
      const { certainty } = await photo(SENT, [change])
      assert.strictEqual(certainty, 'unknown', JSON.stringify(change))
    }
    const named = [{ certainty: 'unknown' as const, remotePk: '8102' }]
    assert.strictEqual((await photo(named, [{}])).certainty, 'unknown')
    const itemless = { ...ITEM, certainty: 'unknown' as const }
    assert.strictEqual((await photo(SENT, [{}], itemless)).certainty, 'unknown')
  })

  test('a file gone later was still stored, and the latest check says it is gone', async () => {
    assert.deepInclude(await photo(SENT, [{}, { missing: true }]), {
      certainty: 'confirmed',
      verification: 'missing_or_changed',
    })
  })

  test('every upload that may have been stored must be proven', async () => {
    const twice = [...SENT, ...SENT]

    assert.strictEqual((await photo(twice, [{}])).certainty, 'unknown')
  })

  test('a stock plan has none', async () => {
    const { client, queries } = fakeExecutor()

    assert.deepEqual(await attachmentStates(client, RUN.runId, STOCK_PLAN, []), [])
    assert.lengthOf(queries, 0)
  })
})
