import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { deferred } from '@invimport/test-kit'
import { testId } from '@invimport/contracts/testing'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import type { PoolClient } from 'pg'
import { mediaInputs, originalVersion, pagesFrom, selected } from '#test/support/media-inputs.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import type { ManualMaterial } from './model.ts'
import { observePartTransfers, selectedPartTransfers } from './part-attachments.service.ts'
import { partTransferKey, type PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'

useSystemClock()

describe('part-attachments-budgets', () => {
  test('a new Part’s pages bring their whole document unless it is too large for InvenTree', async () => {
    const subject = '20000000-0000-4000-8000-000000000002'
    const book = originalVersion(1, 'application/pdf')
    const large = { ...book, byteSize: String(10 * 1024 * 1024 + 1) }
    const pages = pagesFrom(book, 3)
    const { pool } = fakePool([{ match: /^select/i, reply: () => [] }])
    const files = async (document: typeof book, chosen: typeof book) => {
      const selection = selected(0, subject, chosen, 'part_attachment')
      const { transfers } = await selectedPartTransfers(
        pool as unknown as PoolClient,
        { targetId: 'target', originalSourceKey: 'source' },
        {
          mediaInputs: new Map([[subject, mediaInputs(subject, [document, pages], [selection])]]),
          partDestinations: new Map([[subject, null]]),
        } as unknown as ManualMaterial,
        [{ subjectId: subject, specDigest: 'digest', prior: null } as unknown as PartBinding],
        true,
        true,
      )
      return transfers.map(({ comment, version }) => [comment, version.versionId])
    }

    assert.deepEqual(await files(book, pages), [
      ['Datasheet', pages.versionId],
      ['Datasheet (full document)', book.versionId],
    ])
    assert.deepEqual(await files(large, pages), [['Datasheet', pages.versionId]])
    assert.deepEqual(await files(large, large), [['Datasheet', large.versionId]])
  })

  test('each Part’s pages come before their whole document, and Parts keep their order', async () => {
    const { pool } = fakePool([{ match: /^select/i, reply: () => [] }])
    const orders = new Set<string>()
    for (let batch = 0; batch < 8; batch += 1) {
      const chosen = [0, 1].map((index) => {
        const book = originalVersion(20 * batch + 4 * index + 1, 'application/pdf')
        return {
          subject: testId('5', 2 * batch + index),
          book,
          pages: pagesFrom(book, 20 * batch + 4 * index + 3),
        }
      })
      const { transfers } = await selectedPartTransfers(
        pool as unknown as PoolClient,
        { targetId: 'target', originalSourceKey: 'source' },
        {
          mediaInputs: new Map(
            chosen.map(({ subject, book, pages }, index) => [
              subject,
              mediaInputs(
                subject,
                [book, pages],
                [selected(index, subject, pages, 'part_attachment')],
              ),
            ]),
          ),
          partDestinations: new Map(chosen.map(({ subject }) => [subject, null])),
        } as unknown as ManualMaterial,
        chosen.map(
          ({ subject }) =>
            ({ subjectId: subject, specDigest: 'digest', prior: null }) as unknown as PartBinding,
        ),
        true,
        true,
      )
      const sheets = transfers.filter(({ comment }) => comment === 'Datasheet')
      assert.deepEqual(
        transfers.map(({ partSubjectId, comment }) => [partSubjectId, comment]),
        sheets.flatMap(({ partSubjectId }) => [
          [partSubjectId, 'Datasheet'],
          [partSubjectId, 'Datasheet (full document)'],
        ]),
      )
      const keys = transfers.map(partTransferKey)
      assert.ok(keys[0]! < keys[2]!, 'Parts stay in the order of their keys')
      orders.add(String(keys[0]! < keys[1]!))
    }
    // Some whole document's key sorts first, so the order isn't the keys' own.
    assert.strictEqual(orders.size, 2)
  })

  const fileBytes = Buffer.from('verified part attachment bytes')
  const fileDigest = createHash('sha256').update(fileBytes).digest('hex')

  const transfer: PartTransfer = {
    artifactKey: '10000000-0000-4000-8000-000000000001',
    partSubjectId: '20000000-0000-4000-8000-000000000002',
    destinationKey: 'existing:42',
    part: '42',
    partOperationKey: null,
    version: {
      versionId: '30000000-0000-4000-8000-000000000003',
      evidenceId: '40000000-0000-4000-8000-000000000004',
      blobDigest: fileDigest,
      byteSize: String(fileBytes.length),
      mediaType: 'application/pdf',
      kind: 'original',
      originalVersionId: '30000000-0000-4000-8000-000000000003',
      originalDigest: fileDigest,
      recipeDigest: null,
    },
    prior: {
      pk: '77',
      artifactKey: '10000000-0000-4000-8000-000000000001',
      runId: '50000000-0000-4000-8000-000000000005',
      operationKey: 'part-transfer:1',
      intentId: '60000000-0000-4000-8000-000000000006',
    },
  }

  const input = {
    batchId: '00000000-0000-4000-8000-000000000010',
    commandId: '00000000-0000-4000-8000-000000000011',
    targetId: '00000000-0000-4000-8000-000000000012',
    contextId: '00000000-0000-4000-8000-000000000013',
    originalSourceKey: 'source-key-1',
    transfers: [transfer],
  }

  const earlier = newRecordsPlan({ makes: 'file' }).plan
  const planBytes = Buffer.from(canonical(earlier))
  const original = [planBytes, sha256(planBytes)]

  function transferPool() {
    const outcomes: string[] = []
    const fake = fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
      { match: /^select "kind" from/i, reply: () => [['part_attachment']] },
      // The run that uploaded it, whose plan gave it no comment of its own.
      { match: /^select "executor_approval"."plan_bytes"/i, reply: () => [original] },
      { match: /^insert into "manual_transfer_read_intent"/i, reply: () => [] },
      {
        match: /^insert into "manual_transfer_read_result"/i,
        reply: (values) => {
          outcomes.push(String(values[1]))
          return []
        },
      },
    ])
    return { pool: fake.pool, outcomes }
  }

  const metadataPayload = JSON.stringify({
    pk: '77',
    model_type: 'part',
    model_id: '42',
    filename: 'bench-10000000-0000-4000-8000-000000000001.pdf',
    comment: 'Bench Intake artifact 10000000-0000-4000-8000-000000000001',
    file_size: fileBytes.length,
    attachment: '/media/attachments/77.pdf',
  })

  test('fractional remaining monotonic budget floors to an integer for inventoryBody and verifies cleanly', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { pool, outcomes } = transferPool()
    const deadline = manual.clock.now() + 200
    manual.stepNow(0.3)
    const issues = await observePartTransfers(
      pool,
      {
        async metadata() {
          return new Response(metadataPayload, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        },
        async file() {
          return new Response(fileBytes, {
            status: 200,
            headers: { 'content-type': 'application/pdf' },
          })
        },
      },
      input,
      deadline,
    )
    assert.deepEqual(issues, [])
    assert.deepEqual(outcomes, ['verified', 'verified'])
  })

  // An uncaught cancel failure would end the process; Vitest fails the run on one.
  test('a reply after its deadline is cancelled, and a cancel that fails is ignored', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { pool, outcomes } = transferPool()
    const asked = deferred()
    const reply = deferred<Response>()
    let cancelled = false
    const observed = observePartTransfers(
      pool,
      {
        async metadata() {
          asked.resolve()
          return reply.promise
        },
        async file() {
          throw new Error('unexpected_file_read')
        },
      },
      input,
      manual.clock.now() + 100,
    )
    await asked.promise
    manual.advance(100)
    assert.strictEqual((await observed).length, 1)
    reply.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true
            throw new Error('cancel')
          },
        }),
      ),
    )
    await new Promise((resolve) => setImmediate(resolve))

    assert.ok(cancelled)
    assert.deepEqual(outcomes, ['unavailable'])
  })

  test('sub-1-ms remaining budget cancels response body instead of passing invalid timeout to inventoryBody', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { pool, outcomes } = transferPool()
    const deadline = manual.clock.now() + 100
    let bodyCancelled = false
    let fileCalls = 0
    const issues = await observePartTransfers(
      pool,
      {
        async metadata() {
          // Advance the clock while waiting for headers so only 0.4 ms remains before inventoryBody.
          manual.stepNow(99.6)
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(metadataPayload))
              controller.close()
            },
            cancel() {
              bodyCancelled = true
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        },
        async file() {
          fileCalls += 1
          return new Response(fileBytes, { status: 200 })
        },
      },
      input,
      deadline,
    )
    assert.equal(bodyCancelled, true)
    assert.equal(fileCalls, 0)
    assert.deepEqual(outcomes, ['unavailable'])
    assert.equal(issues.length, 1)
    assert.equal(issues[0].code, 'known_attachment_changed')
  })
})
