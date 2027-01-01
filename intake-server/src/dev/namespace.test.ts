import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { provisionNamespace } from './namespace.ts'
import type { RetainedDatabase } from './retained-database.ts'

describe('namespace', () => {
  test('a namespace keeps a login for each process, its photos’ folder and a secret of its own', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-namespace-')))
    try {
      await mkdir(join(root, 'retained'), { mode: 0o700 })
      const { pool } = fakePool([
        { match: 'media_store_identity', reply: () => [{ store_id: testId('b', 1) }] },
        { match: 'to_regclass', reply: ([relation]) => [{ relation, present: true }] },
        { match: 'current_database()', reply: () => [{ name: 'intake_dev_one' }] },
        { match: '', reply: () => [] },
      ])
      const db = {
        pool,
        name: 'intake_dev_one',
        url: 'postgresql://postgres:admin@127.0.0.1:55433/intake_dev_one',
      } as RetainedDatabase

      const made = await provisionNamespace(db, root, { profile: 'protected-read-only' })

      const logins = [made.apiUrl, made.processingUrl, made.mediaUrl, made.schedulerUrl]
      const names = logins.map((url) => new URL(url).username)
      assert.strictEqual(new Set(names).size, logins.length)
      assert.notInclude(names, 'postgres')
      assert.strictEqual(made.databaseName, db.name)
      assert.strictEqual(made.blobRoot, join(root, 'retained/blobs'))
      assert.isNotEmpty(await readdir(made.blobRoot))
      assert.match(made.channelSecret, /^[a-f0-9]{64}$/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
