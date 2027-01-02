import { assert, describe, expect, test } from 'vitest'
import { operatorReviewClient } from './client-operator-review.ts'
import type { OperatorOutcomeDto, OperatorReviewDto } from './operator-review.ts'
import { TEST_IDS } from './testing/ids.ts'

const { batch, lot, stream } = TEST_IDS
const KEY = 'key-1'
const REVIEW: OperatorReviewDto = {
  batch_id: batch,
  revision: '2',
  lots: [],
  retired_lots: [],
  instructions: [],
  cursor: { stream_id: stream, sequence: '2' },
}
const OUTCOME: OperatorOutcomeDto = {
  status: 'previewed',
  revision: '2',
  impact: {
    invalidated_review_subject_ids: [],
    affected_lot_ids: [lot],
    affected_part_ids: [],
    stale_preparation_ids: [],
    retired_lot_ids: [],
    created_lots: [],
    created_part: null,
  },
}

/** The client of a server that gives `reply`, and what that server was asked. */
function world(reply: unknown) {
  const sent: { route: string; body: unknown; key: string | null }[] = []
  const client = operatorReviewClient('http://127.0.0.1:1', 'token', async (url, init) => {
    sent.push({
      route: `${init?.method} ${new URL(String(url)).pathname}`,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      key: new Headers(init?.headers).get('idempotency-key'),
    })
    return Response.json(reply)
  })
  return { client, sent }
}

const at = (path: string) => `/api/v1/batches/${batch}/${path}`

describe('client-operator-review', () => {
  test('reads a batch’s review', async () => {
    const { client, sent } = world(REVIEW)

    assert.deepEqual(await client.read(batch), REVIEW)
    assert.deepEqual(sent, [{ route: `GET ${at('operator-review')}`, body: undefined, key: null }])
  })

  test('each command goes to its own route, under the caller’s key', async () => {
    const dismissal = {
      expected_batch_revision: '2',
      subject_id: lot,
      code: 'low_confidence',
      dependency_digest: 'a'.repeat(64),
      reason: 'Checked by hand',
    }
    const instruction = { expected_revision: '2', group_id: null, text: 'Two reels', base: '' }
    const edit = {
      expected_revision: '2',
      preview: true as const,
      lot_ids: [lot],
      change: { quantity: { mode: 'unknown' as const } },
    }
    const restructure = {
      expected_revision: '2',
      preview: true as const,
      change: {
        kind: 'move_lots' as const,
        lot_ids: [lot],
        destination: { kind: 'none' as const },
      },
    }
    const review = world(REVIEW)
    const outcome = world(OUTCOME)

    assert.deepEqual(await review.client.dismiss(batch, dismissal, KEY), REVIEW)
    assert.deepEqual(await review.client.instruct(batch, instruction, KEY), REVIEW)
    assert.deepEqual(await outcome.client.bulkEdit(batch, edit, KEY), OUTCOME)
    assert.deepEqual(await outcome.client.restructure(batch, restructure, KEY), OUTCOME)

    assert.deepEqual(review.sent, [
      { route: `POST ${at('issue-dispositions')}`, body: dismissal, key: KEY },
      { route: `POST ${at('instructions')}`, body: instruction, key: KEY },
    ])
    assert.deepEqual(outcome.sent, [
      { route: `POST ${at('bulk-edits')}`, body: edit, key: KEY },
      { route: `POST ${at('restructures')}`, body: restructure, key: KEY },
    ])
  })

  test('an edit that changes nothing is never sent', async () => {
    const { client, sent } = world(OUTCOME)
    const edit = { expected_revision: '2', preview: true as const, lot_ids: [lot], change: {} }

    await expect(client.bulkEdit(batch, edit, KEY)).rejects.toThrow('invalid_contract')
    assert.deepEqual(sent, [])
  })
})
