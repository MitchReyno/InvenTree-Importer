import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { ESLint } from 'eslint'
import dataLayerConfig from '../eslint/data-layer.mjs'

const MAP = {
  owners: {},
  functions: {},
  exempt: [],
  fragments: [
    {
      producer: {
        owner: 'capture',
        file: 'src/capture/live.repository.ts',
        name: 'liveBatch',
        fingerprint: 'f',
      },
      constants: [],
      consumers: [
        { file: 'src/review/live.repository.ts', function: 'f', fingerprint: 'c', count: 1 },
      ],
    },
  ],
  joined: [
    {
      file: 'src/review/notes.repository.ts',
      fingerprint: 'j',
      count: 1,
      tables: { capture_batch: 'capture', review_note: 'review' },
      access: 'read',
      constants: ['captureBatches'],
    },
  ],
}

// File: its imports, and the line numbers ESLint must refuse.
const FILES = {
  'capture/schema.ts': ['export const captureBatches = {}'],
  'capture/live.repository.ts': ['export const liveBatch = 1', 'export const otherBatch = 2'],
  'capture/batches.repository.ts': [
    "import { transaction } from '#/db/database.ts'",
    "import { pool } from '../db/database.ts'",
    "import type { Authority } from '../db/authority.ts'",
    "import { appendEvent } from '#/db/authority.ts'",
    "import { readBatch } from './batches.service.ts'",
    "import type { Batch } from './batches.service.ts'",
    "import { routes } from './routes.ts'",
    "import { captureBatches } from './schema.ts'",
  ],
  'capture/batches.service.ts': [
    "import { captureBatches } from './schema.ts'",
    "import type { captureBatches as Batches } from './schema.ts'",
    "import { transaction } from '#/db/database.ts'",
  ],
  'review/summary.ts': [
    "import { liveBatch } from '../capture/live.repository.ts'",
    "import { lockBatch } from '#/capture/batches.repository.ts'",
    "import type { Batch } from '../capture/batches.repository.ts'",
    "import { readBatch } from '../capture/batches.service.ts'",
    "import { captureBatches } from '../capture/schema.ts'",
    "import { older } from '../capture/repository.ts'",
    "import { holds } from '../processing/match/held.repository.ts'",
    "import { jobs } from '../processing/jobs/jobs.repository.ts'",
  ],
  'review/live.repository.ts': [
    "import { liveBatch } from '../capture/live.repository.ts'",
    "import { lockBatch } from '../capture/batches.repository.ts'",
    "import { otherBatch } from '../capture/live.repository.ts'",
    "import { liveBatch as renamed } from '#/capture/live.repository.ts'",
    "import * as live from '../capture/live.repository.ts'",
  ],
  'review/notes.repository.ts': [
    "import { notes } from './schema.ts'",
    "import { captureBatches } from '../capture/schema.ts'",
    "import { captureLots } from '#/capture/schema.ts'",
    "import type { captureLots as Lots } from '../capture/schema.ts'",
  ],
  'processing/schema.ts': ['export const processingJobs = {}'],
  'processing/match/schema.ts': ['export const matches = {}'],
  'processing/match/held.repository.ts': [
    "import { lockBatch } from '../../capture/batches.repository.ts'",
    "import { jobs } from '../jobs.repository.ts'",
    "import { processingJobs } from '../schema.ts'",
    "import { matches } from './schema.ts'",
  ],
  'db/database.ts': ["import * as schema from './schema.ts'"],
  'execution/transaction.ts': [
    "export { pool, transaction as executorTransaction } from '#/db/database.ts'",
  ],
  'execution/runs.repository.ts': [
    "import { executorTransaction } from './transaction.ts'",
    "import { pool } from '#/execution/transaction.ts'",
    "import type { executorTransaction as T } from './transaction.ts'",
    "import { type transaction as U } from '#/db/database.ts'",
  ],
}

const REFUSED = {
  'capture/batches.repository.ts': [1, 4, 5, 6, 7],
  'capture/batches.service.ts': [1],
  'review/summary.ts': [1, 2, 5, 7, 8],
  'review/notes.repository.ts': [3],
  'review/live.repository.ts': [2, 3, 5],
  'processing/match/held.repository.ts': [1, 2, 3],
  'execution/runs.repository.ts': [1],
}

test('the data-layer ESLint rules refuse only the imports the layer rules forbid', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'invimport-data-layer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  write('intake-server/table-ownership.json', JSON.stringify(MAP))
  for (const [file, lines] of Object.entries(FILES)) {
    write(`intake-server/src/${file}`, `${lines.join('\n')}\n`)
  }
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: dataLayerConfig(root),
  })
  const results = await eslint.lintFiles(['intake-server/src'])
  const refused = {}
  for (const result of results) {
    const file = result.filePath.slice(join(root, 'intake-server/src/').length)
    for (const message of result.messages) {
      assert.equal(
        message.ruleId,
        '@typescript-eslint/no-restricted-imports',
        `${file}: ${message.message}`,
      )
      ;(refused[file] ??= []).push(message.line)
    }
  }
  assert.deepEqual(refused, REFUSED)
})

test('the data-layer ESLint rules need the ownership map', () => {
  const root = mkdtempSync(join(tmpdir(), 'invimport-data-layer-'))
  try {
    assert.throws(() => dataLayerConfig(root), /ENOENT/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
