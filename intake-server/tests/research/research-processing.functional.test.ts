import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert } from '@invimport/test-kit/assert'
import { expect, afterAll, beforeAll, test, describe } from 'vitest'
import { DBOSClient } from '@dbos-inc/dbos-sdk'
import sharp from 'sharp'
import {
  HISTORY_HEADER,
  type MediaReceiptDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { researchProcessingFixture } from '#test/support/research-processing.ts'
import { literalResearchPdf } from '#test/support/research-input.ts'
import { processingCheckpoint } from '#test/support/processing-process.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { installHostDecoder } from '#test/support/host-decoder.ts'

useSystemClock()

describe('research-processing', () => {
  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  type Fixture = Awaited<ReturnType<typeof researchProcessingFixture>>
  type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

  async function retainArtifacts(fixture: Fixture, capture: Capture, image: string) {
    const png = await sharp(Buffer.from([12, 34, 56]), {
      raw: { width: 1, height: 1, channels: 3 },
    })
      .png()
      .toBuffer()
    const artifacts = [png, literalResearchPdf()]
    const receipts: MediaReceiptDto[] = []
    const bootstrap = (await (await fetch(`${fixture.config.origin}/api/v1/bootstrap`)).json()) as {
      csrf_token: string
      history_id: string
    }
    for (const [index, bytes] of artifacts.entries()) {
      const media = await fixture.http(`/batches/${capture.batch.id}/media`)
      assert.strictEqual(media.status, 200)
      const uploaded = await fetch(
        `${fixture.config.origin}/api/v1/batches/${capture.batch.id}/media/originals`,
        {
          method: 'POST',
          headers: {
            origin: fixture.config.origin,
            ...clientLevel,
            [HISTORY_HEADER]: bootstrap.history_id,
            'x-intake-csrf': bootstrap.csrf_token,
            'idempotency-key': randomUUID(),
            'content-type': 'application/octet-stream',
            'x-intake-media-revision': media.value.revision,
            'x-intake-media-label': encodeURIComponent(`Controlled artifact ${index}`),
          },
          body: new Uint8Array(bytes),
        },
      )
      assert.strictEqual(uploaded.status, 200)
      const receipt = (await uploaded.json()) as MediaReceiptDto
      receipts.push(receipt)
      assert.strictEqual(receipt.version.digest, sha256(bytes).toString('hex'))
      const current = await fixture.http(`/batches/${capture.batch.id}/media`)
      const linked = await fixture.http(`/batches/${capture.batch.id}/media/commands`, {
        expected_revision: current.value.revision,
        change: {
          kind: 'link',
          evidence_id: receipt.evidence_id,
          subject_id: capture.packetA.id,
          linked: true,
        },
      })
      assert.strictEqual(linked.status, 200)
      await decodeQueuedMedia(fixture.db.pool, fixture.store, fixture.config, image)
    }
    const readyMedia = await fixture.http(`/batches/${capture.batch.id}/media`)
    assert.strictEqual(readyMedia.status, 200)
    return receipts
  }

  test(
    'public HTTP and real DBOS deliver exact retained PNG/PDF through a controlled child, human continuation and restart',
    { timeout: 90000 },
    async () => {
      const image = hostDecoder.image
      const fixture = await researchProcessingFixture()
      let scheduler: DBOSClient | undefined
      try {
        const capture = await fixture.seedCapture()
        const receipts = await retainArtifacts(fixture, capture, image!)
        const freshCapture = await fixture.http(`/batches/${capture.batch.id}`)
        const started = await fixture.http(`/batches/${capture.batch.id}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: freshCapture.value.revision,
          subject_ids: [capture.packetA.id],
          stages: ['reading'],
        })
        assert.strictEqual(started.status, 202)
        const firstAttempt = started.value.attempt_ids[0] as string
        await fixture.startWorker()
        const read = async () =>
          (await fixture.http(`/batches/${capture.batch.id}/processing`))
            .value as ProcessingSnapshotDto
        const waiting = await processingCheckpoint(
          read,
          (value) => value.jobs[0].state === 'waiting_for_user',
        )
        assert.strictEqual(fixture.workerAlive, true)
        assert.ok(fixture.output.includes(`RESEARCH_SESSION_REAPED:${firstAttempt}`))
        assert.strictEqual((await fixture.http('/processing-activity')).value.lane_occupied, false)
        const expectedProof = `Controlled child verified exact PNG/PDF: ${receipts
          .map((receipt) => receipt.version.digest)
          .sort()
          .join(',')}`
        assert.strictEqual(waiting.jobs[0].proposals[0].value.summary, expectedProof)
        const question = waiting.jobs[0].questions[0]
        const commandRows = await fixture.db.pool.query(
          `SELECT command.workflow_id,command.payload_bytes FROM command JOIN processing_attempt attempt ON attempt.command_id=command.id WHERE attempt.id=$1`,
          [firstAttempt],
        )
        scheduler = await DBOSClient.create({
          systemDatabaseUrl: fixture.scheduler.url,
          systemDatabasePoolSize: 1,
        })
        const workflow = await scheduler.getWorkflow(commandRows.rows[0].workflow_id)
        assert.strictEqual(workflow?.workflowName, 'intakeCommand')
        assert.deepEqual(workflow?.input, [
          strictJson(commandRows.rows[0].payload_bytes.toString('utf8')),
        ])
        await scheduler.destroy()
        scheduler = undefined
        await fixture.stopWorker()
        await fixture.stop()
        await fixture.start()
        assert.strictEqual((await read()).jobs[0].questions[0].id, question.id)
        const beforeAnswer = await fixture.http(`/batches/${capture.batch.id}`)
        const answer = await fixture.http(
          `/batches/${capture.batch.id}/questions/${question.id}/answers`,
          {
            schema_version: 'bench-intake-answer/1',
            expected_question_revision: question.revision,
            expected_capture_revision: beforeAnswer.value.revision,
            attempt_id: question.attempt_id,
            input_sha256: question.input_sha256,
            value: { kind: 'quantity', value: '17.000001', basis: 'counted' },
          },
        )
        assert.strictEqual(answer.status, 200)
        const continued = await read()
        const nextAttempt = continued.jobs[0].attempt_id
        assert.notStrictEqual(nextAttempt, firstAttempt)
        await fixture.startWorker()
        const complete = await processingCheckpoint(
          read,
          (value) => value.jobs[0].state === 'ready',
        )
        assert.strictEqual(complete.jobs[0].attempt_id, nextAttempt)
        assert.strictEqual(complete.jobs[0].proposals[0].value.summary, expectedProof)
        assert.ok(fixture.output.includes(`RESEARCH_SESSION_REAPED:${nextAttempt}`))
        const starts = [...fixture.output.matchAll(/RESEARCH_SESSION_STARTED:([^\n]+)/g)].map(
          (match) => match[1],
        )
        assert.deepEqual(starts, [firstAttempt, nextAttempt])
        const childPids = [...fixture.output.matchAll(/RESEARCH_CHILD_PID:(\d+)/g)].map((match) =>
          Number(match[1]),
        )
        assert.strictEqual(childPids.length, 2)
        assert.notStrictEqual(childPids[0], childPids[1])
        for (const pid of childPids) {
          expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
        }
        const retainedReceipts = await fixture.db.pool.query(
          'SELECT attempt_id,body_bytes FROM research_receipt ORDER BY attempt_id',
        )
        assert.deepEqual(
          new Set(retainedReceipts.rows.map((row) => row.attempt_id)),
          new Set([firstAttempt, nextAttempt]),
        )
        assert.ok(
          retainedReceipts.rows.every(
            (row) =>
              row.body_bytes.toString() ===
              '{"label":"Controlled fixture Part","model":"part","pk":"7"}',
          ),
        )
        const saved = await fixture.http(`/batches/${capture.batch.id}`)
        assert.deepEqual(
          saved.value.lots.find((lot: { id: string }) => lot.id === capture.packetA.id).quantity,
          { mode: 'set', value: '17.000001' },
        )
        assert.deepEqual(
          saved.value.lots.find((lot: { id: string }) => lot.id === capture.packetB.id).quantity,
          { mode: 'set', value: '23' },
        )
        for (const receipt of receipts) {
          const original = await fetch(
            `${fixture.config.origin}/api/v1/batches/${capture.batch.id}/media/versions/${receipt.version.id}`,
          )
          assert.strictEqual(original.status, 200)
          assert.strictEqual(
            sha256(Buffer.from(await original.arrayBuffer())).toString('hex'),
            receipt.version.digest,
          )
        }
        assert.strictEqual((await fixture.http('/processing-activity')).value.lane_occupied, false)
        const publicBytes = JSON.stringify(complete)
        for (const privateValue of ['never-public', 'body_bytes', fixture.config.channelSecret]) {
          assert.strictEqual(publicBytes.includes(privateValue), false)
        }
        await fixture.stopWorker()
        await fixture.stop()
        await fixture.start()
        assert.deepEqual(await read(), complete)
      } finally {
        await scheduler?.destroy()
        await fixture.dispose()
      }
    },
  )
})
