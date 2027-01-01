import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import {
  CREATED_PART,
  EXISTING_PART,
  REUSED_PART,
  createdPartWrite,
  everyEffectPlan,
} from '#test/support/effects-run-plan.ts'
import {
  fakeJournal,
  RUN,
  type Journalled,
  type MissingRead,
  type SentWrite,
} from '#test/support/fake-supported-journal.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { provenDeleted, supportedStates } from './effects-state.service.ts'

describe('effects-state', () => {
  const run = everyEffectPlan()
  const { plan, keys } = run
  const PART_GONE = caseNamed('part_read_deleted').response.body

  /** One effect of the run, as derived from a journal holding `journalled`. */
  async function derived(key: string, journalled: Journalled) {
    const { pool, unknown } = fakeJournal(plan, journalled)
    const states = await supportedStates(pool, RUN, plan)
    assert.deepEqual(unknown, [])
    return states.find((state) => state.operationKey === key)!
  }

  test('a created Part since deleted stays confirmed but may not be written to', async () => {
    const journalled: Journalled = {
      sent: [await createdPartWrite(run)],
      missing: [
        {
          operationKey: keys.createdImage,
          kind: 'read',
          request: { kind: 'get_part', pk: CREATED_PART },
          body: PART_GONE,
        },
      ],
    }
    const part = await derived(keys.createPart, journalled)
    assert.strictEqual(part.certainty, 'confirmed')
    assert.ok(part.recordDeleted)
    assert.ok((await derived(keys.parameter, journalled)).targetDeleted)
    assert.ok(!(await derived(keys.existingStock, journalled)).targetDeleted)
  })

  test('a created Part InvenTree still answers for is neither deleted nor blocked', async () => {
    const journalled = { sent: [await createdPartWrite(run)] }
    const part = await derived(keys.createPart, journalled)
    assert.deepEqual([part.certainty, part.recordDeleted], ['confirmed', false])
    assert.ok(!(await derived(keys.parameter, journalled)).targetDeleted)
  })

  test('an unknown write settles once its record, or that and its Part, is recorded as gone', async () => {
    const operationKey = keys.parameterFill
    const PARAMETER = '9101'
    // `parameter_malformed` (tests/fixtures/inventree-1.7.8-fake.ts): the reply names the row and nothing
    // else, so the write has a PK to check but isn't confirmed.
    const sent: SentWrite[] = [
      {
        operationKey,
        body: { template: '201', model_type: 'part', model_id: EXISTING_PART, data: '4.7 kΩ' },
        reply: { status: 201, body: { pk: PARAMETER } },
      },
    ]
    const ownGone: MissingRead = {
      operationKey,
      kind: 'verify',
      request: { kind: 'parameter_fill', pk: PARAMETER },
      // Read from InvenTree 1.5.0's source (`ParameterDetail`, common/api.py), not recorded.
      body: { detail: 'No Parameter matches the given query.' },
      assesses: PARAMETER,
    }
    const parentGone: MissingRead = {
      operationKey,
      kind: 'verify',
      request: { kind: 'get_part', step: 'effect_parent', pk: EXISTING_PART },
      body: PART_GONE,
      settles: 'part_missing',
    }
    const unsettled = await derived(operationKey, { sent, missing: [ownGone] })
    assert.deepEqual(
      [unsettled.certainty, unsettled.remotePks, unsettled.verification],
      ['unknown', [PARAMETER], 'missing_or_changed'],
    )
    const settled = await derived(operationKey, { sent, missing: [ownGone, parentGone] })
    assert.deepEqual([settled.certainty, settled.conflict], ['none', 'part_missing'])

    const alone: MissingRead = { ...ownGone, settles: 'own_record_missing' }
    const onItsOwn = await derived(operationKey, { sent, missing: [alone] })
    assert.deepEqual(
      [onItsOwn.certainty, onItsOwn.conflict, onItsOwn.remotePks],
      ['none', 'own_record_missing', [PARAMETER]],
    )
  })

  /** The answers to one Part image's writes, oldest first; `null` is a lost one. */
  const imageSent = (...replies: SentWrite['reply'][]): SentWrite[] =>
    replies.map((reply) => ({
      operationKey: keys.existingImage,
      body: { pk: EXISTING_PART, image: true },
      updatedPk: EXISTING_PART,
      reply,
    }))
  // DRF's `ImageField` (rest_framework/fields.py), read from its source, not recorded.
  const IMAGE_REFUSED = { status: 400, body: { image: ['Upload a valid image.'] } }

  test('a refused update changed nothing, and still names its record and the refused field', async () => {
    const refused = await derived(keys.existingImage, { sent: imageSent(IMAGE_REFUSED) })
    assert.deepInclude(refused, {
      certainty: 'none',
      rejected: true,
      remotePks: [EXISTING_PART],
      refusedFields: ['image'],
      answerFacts: null,
    })
  })

  test('an update with a lost reply stays unknown, whatever a later send was answered', async () => {
    const sent = imageSent(null, IMAGE_REFUSED)
    const state = await derived(keys.existingImage, { sent })
    assert.deepInclude(state, { certainty: 'unknown', rejected: false, refusedFields: [] })
  })

  /** The read before a write to the reused Part, which found it deleted. */
  const REUSED_GONE: MissingRead = {
    operationKey: keys.reusedStock,
    kind: 'read',
    request: { kind: 'get_tagged_part', pk: REUSED_PART },
    body: PART_GONE,
  }

  test('only the Part a kept reply names is proven deleted', async () => {
    const { pool } = fakeJournal(plan, { missing: [REUSED_GONE] })
    const deleted = await provenDeleted(pool, RUN)
    assert.ok(deleted.has({ model: 'Part', pk: REUSED_PART }))
    assert.ok(!deleted.has({ model: 'Part', pk: EXISTING_PART }))
  })

  /**
   * A check of an upload to the reused Part whose download was answered 404 with a page over
   * 64 KiB, whose body the journal doesn't keep (`attachment_large_404`, not recorded).
   */
  const OVERSIZED: MissingRead = {
    operationKey: keys.reusedAttachment,
    kind: 'verify',
    request: { kind: 'download_part_attachment', pk: '13001', partPk: REUSED_PART },
    body: 'x'.repeat(70_000),
  }
  /** That upload, whose reply names its attachment as `part_attachment_malformed` does. */
  const UPLOADED: SentWrite = {
    operationKey: keys.reusedAttachment,
    body: {},
    reply: { status: 201, body: { pk: '13001' } },
  }
  const sent = [UPLOADED]

  test('a 404 too large to keep proves nothing, and the run still reads', async () => {
    const stock = await derived(keys.reusedStock, { sent, missing: [OVERSIZED] })
    assert.deepEqual([stock.certainty, stock.targetDeleted], ['none', false])
  })

  test('a 404 too large to keep hides no other reply’s proof', async () => {
    // The query fixes no order, so either reply may come first.
    for (const missing of [
      [OVERSIZED, REUSED_GONE],
      [REUSED_GONE, OVERSIZED],
    ]) {
      assert.ok((await derived(keys.reusedStock, { sent, missing })).targetDeleted)
      assert.ok(!(await derived(keys.existingStock, { sent, missing })).targetDeleted)
    }
  })

  test('a retained request or reply that its digest doesn’t vouch for is refused', async () => {
    const other = sha256('another')
    for (const [reply, corrupt, error] of [
      [REUSED_GONE, { response_digest: other }, 'retained_bytes_corrupt'],
      [REUSED_GONE, { response_digest: null }, 'supported_result_authority_missing'],
      [REUSED_GONE, { request_digest: other }, 'retained_bytes_corrupt'],
      [OVERSIZED, { request_digest: other }, 'retained_bytes_corrupt'],
      [OVERSIZED, { response_digest: null }, 'supported_result_authority_missing'],
    ] as const) {
      const { pool } = fakeJournal(plan, { sent, missing: [{ ...reply, corrupt }] })
      await expect(provenDeleted(pool, RUN)).rejects.toThrow(error)
    }
  })
})
