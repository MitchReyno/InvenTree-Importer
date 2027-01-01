import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { executorAttachments } from '#/execution/schema.ts'
import { keepInserted } from '#test/support/driver-rows.ts'
import { requireAttachmentIndex, retainAttachmentIndex } from './attachment-index.service.ts'

const RUN = testId('a', 1)

const attachment = (index: number) => ({
  versionId: testId('c', index),
  evidenceId: testId('d', index),
  blobDigest: 'a'.repeat(64),
  byteSize: '512',
  mediaType: 'image/png',
  kind: 'original',
  originalVersionId: testId('c', index),
  originalDigest: 'a'.repeat(64),
  recipeDigest: null,
  artifactKey: testId('e', index),
  stockOperationKey: testId('f', index),
  destination: 'stock_attachment',
})
const planOf = (...attachments: object[]) =>
  ({ version: 'bench-media-plan/1', attachments }) as unknown as ExecutablePlan
const plan = planOf(attachment(1), attachment(2))

function index() {
  const rows: Record<string, unknown>[] = []
  const { pool } = fakePool([
    { match: /^insert into/, reply: keepInserted(executorAttachments, rows) },
    {
      match: /^select/,
      reply: ([run]) =>
        rows
          .filter((row) => row.runId === run)
          .map((row) => [
            row.artifactKey,
            row.stockOperationKey,
            row.requestBytes,
            row.requestDigest,
          ]),
    },
  ])
  return { client: pool as unknown as PoolClient, rows }
}

describe('attachment-index.service', () => {
  test("a run's retained attachments are exactly its plan's", async () => {
    const { client, rows } = index()
    await retainAttachmentIndex(client, RUN, plan)

    assert.lengthOf(rows, 2)
    await requireAttachmentIndex(client, RUN, plan)
    for (const [run, other] of [
      [testId('a', 2), plan],
      [RUN, planOf(attachment(1))],
    ] as const) {
      await expect(requireAttachmentIndex(client, run, other)).rejects.toThrow(
        'attachment_authority_missing',
      )
    }
  })

  test('one retained for another file, line or content is refused', async () => {
    const { client, rows } = index()
    await retainAttachmentIndex(client, RUN, plan)
    const refused = (...changed: object[]) =>
      expect(requireAttachmentIndex(client, RUN, planOf(attachment(1), ...changed))).rejects

    await refused(attachment(3)).toThrow('attachment_authority_mismatch')
    await refused({ ...attachment(2), stockOperationKey: testId('f', 1) }).toThrow(
      'attachment_authority_mismatch',
    )
    await refused({ ...attachment(2), byteSize: '513' }).toThrow('attachment_bytes_mismatch')
    rows[1]!.requestDigest = sha256('other')
    await refused(attachment(2)).toThrow('retained_bytes_corrupt')
  })

  test('a stock plan needs no attachment table', async () => {
    const { pool } = fakePool([])
    const stock = { version: 'bench-stock-plan/1' } as unknown as ExecutablePlan

    await retainAttachmentIndex(pool as unknown as PoolClient, RUN, stock)
    await requireAttachmentIndex(pool as unknown as PoolClient, RUN, stock)
  })
})
