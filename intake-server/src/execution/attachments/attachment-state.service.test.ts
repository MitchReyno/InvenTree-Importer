import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import {
  fakeExecutor,
  journalUpload,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
} from '#test/support/fake-executor.ts'
import { attachmentStates } from './attachment-state.service.ts'

const ARTIFACT = testId('e', 1)
const [UPLOAD, RETRY] = [testId('8', 1), testId('8', 2)]
const ITEM = {
  operationKey: MEDIA_PLAN.operations[0]!.operationKey,
  certainty: 'confirmed' as const,
  remotePk: '7101',
}

/** What a check records when it did not find the approved file. */
const NOTHING_SEEN = {
  verified_digest: null,
  observed_stock_pk: null,
  observed_artifact_key: null,
}

/** A check of `UPLOAD` that found the approved file on the run's item, but for `changes`. */
const checked = (changes: object = {}) => ({
  id: testId('9', 5),
  create_intent_id: UPLOAD,
  run_id: RUN.runId,
  artifact_key: ARTIFACT,
  outcome: 'matches',
  remote_pk: '8101',
  verified_digest: Buffer.from(MEDIA_PLAN.attachments[0]!.blobDigest, 'hex'),
  observed_stock_pk: ITEM.remotePk,
  observed_artifact_key: ARTIFACT,
  created_at: '2026-01-01T00:01:00.000Z',
  ...changes,
})

/** What the journal says of the photo after `uploads` and `checks`. */
async function photo(
  uploads: Parameters<typeof journalUpload>[2][],
  checks: object[] = [],
  item: Parameters<typeof attachmentStates>[3][number] = ITEM,
) {
  const { client, tables } = fakeExecutor({ plan: MEDIA_PLAN })
  uploads.forEach((upload, index) => {
    journalUpload(tables, [UPLOAD, RETRY][index]!, { attempt: index + 1, ...upload })
  })
  tables.executor_attachment_verification!.push(...(checks as Record<string, unknown>[]))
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
    assert.deepInclude(await photo(SENT, [checked()]), {
      certainty: 'confirmed',
      remotePk: '8101',
      verification: 'matches',
    })
  })

  test('a check proves only the same file, attachment and item', async () => {
    for (const change of [
      { verified_digest: sha256('another photo') },
      { observed_stock_pk: '7102' },
      { outcome: 'missing_or_changed', ...NOTHING_SEEN },
    ]) {
      const { certainty } = await photo(SENT, [checked(change)])
      assert.strictEqual(certainty, 'unknown', JSON.stringify(change))
    }
    const named = [{ certainty: 'unknown' as const, remotePk: '8102' }]
    assert.strictEqual((await photo(named, [checked()])).certainty, 'unknown')
    const itemless = { ...ITEM, certainty: 'unknown' as const }
    assert.strictEqual((await photo(SENT, [checked()], itemless)).certainty, 'unknown')
  })

  test('a file gone later was still stored, and the latest check says it is gone', async () => {
    const gone = checked({
      id: testId('9', 6),
      outcome: 'missing_or_changed',
      ...NOTHING_SEEN,
      created_at: '2026-01-01T00:02:00.000Z',
    })

    assert.deepInclude(await photo(SENT, [gone, checked()]), {
      certainty: 'confirmed',
      verification: 'missing_or_changed',
    })
  })

  test('every upload that may have been stored must be proven', async () => {
    const twice = [...SENT, ...SENT]

    assert.strictEqual((await photo(twice, [checked()])).certainty, 'unknown')
  })

  test('a stock plan has none', async () => {
    const { client, queries } = fakeExecutor()

    assert.deepEqual(await attachmentStates(client, RUN.runId, STOCK_PLAN, []), [])
    assert.lengthOf(queries, 0)
  })
})
