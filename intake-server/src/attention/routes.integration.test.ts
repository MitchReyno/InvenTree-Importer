import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BatchAttentionDto } from '@invimport/contracts'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerAttention } from '#/attention/routes.ts'
import { CaptureError } from '#/capture/model.ts'
import { describe } from 'node:test'

describe('attention-routes', () => {
  const none = {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  const noSteps = { examine: none, research: none, images: none, inventory: none }

  const batch = '00000000-0000-4000-8000-0000000000b1'
  const config = devConfig({
    INTAKE_ORIGIN: 'http://127.0.0.1:4333',
    INTAKE_CREDENTIAL_REF: 'attention-fixture',
    INTAKE_DEV_API_KEY: 'synthetic-only',
  })

  const empty: BatchAttentionDto = {
    batch_id: batch,
    revision: '1',
    processing: { questions: 0, failed: 0, running: 0, lots: 0, paused: false, steps: noSteps },
    review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: [],
    items_truncated: false,
  }

  test('the attention read uses the host gate, validates the batch id and serializes the contract', async () => {
    const app = createServer(config, undefined, discardLog(systemClock), systemClock)
    const reads: string[] = []
    registerAttention(app, config, async (batchId) => {
      reads.push(batchId)
      return empty
    })
    try {
      const foreign = await app.inject({
        method: 'GET',
        url: `/api/v1/batches/${batch}/attention`,
        headers: { host: 'foreign.invalid' },
      })
      assert.equal(foreign.statusCode, 403)
      const invalid = await app.inject({
        method: 'GET',
        url: '/api/v1/batches/not-an-id/attention',
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(invalid.statusCode, 400)
      assert.deepEqual(reads, [])

      const result = await app.inject({
        method: 'GET',
        url: `/api/v1/batches/${batch}/attention`,
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.json(), empty)
      assert.deepEqual(reads, [batch])
    } finally {
      await app.close()
    }
  })

  test('a missing batch reports its capture error without leaking details', async () => {
    const app = createServer(config, undefined, discardLog(systemClock), systemClock)
    registerAttention(app, config, async () => {
      throw new CaptureError(404, 'batch_not_found')
    })
    try {
      const result = await app.inject({
        method: 'GET',
        url: `/api/v1/batches/${batch}/attention`,
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(result.statusCode, 404)
      assert.equal(result.json().code, 'batch_not_found')
      assert.equal(result.json().message, 'Batch attention is unavailable.')
    } finally {
      await app.close()
    }
  })

  test('an unconfigured setup refuses the read before touching storage', async () => {
    const unconfigured = devConfig({ INTAKE_ORIGIN: 'http://127.0.0.1:4333' })
    const app = createServer(unconfigured, undefined, discardLog(systemClock), systemClock)
    let reads = 0
    registerAttention(app, unconfigured, async () => {
      reads += 1
      return empty
    })
    try {
      const result = await app.inject({
        method: 'GET',
        url: `/api/v1/batches/${batch}/attention`,
        headers: { host: '127.0.0.1:4333' },
      })
      assert.equal(result.statusCode, 503)
      assert.equal(reads, 0)
    } finally {
      await app.close()
    }
  })
})
