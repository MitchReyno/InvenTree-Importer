import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, beforeEach, describe, expect, test, vi } from 'vitest'
import { fakeState } from './fake-setup.ts'
import { provisionNamespace } from './namespace.ts'
import { createRetainedDatabase } from './retained-database.ts'
import { readDevState } from './state.ts'

const DATABASE = `intake_dev_${'a'.repeat(32)}`
const ORIGIN = 'http://127.0.0.1:4351'
const ADMIN = new URL('postgresql://postgres:x@127.0.0.1:55433/postgres')

const login = (purpose: string) => `postgresql://intake_${purpose}:x@127.0.0.1:55433/${DATABASE}`

vi.mock('./retained-database.ts', () => ({ createRetainedDatabase: vi.fn() }))
vi.mock('./namespace.ts', () => ({ provisionNamespace: vi.fn() }))
vi.mock('./fake-inventory.ts', () => ({ prepareFakeInventory: async () => ORIGIN }))
vi.mock('./logins.ts', () => ({
  provisionLogin: async (_pool: unknown, _url: string, purpose: string) => login(purpose),
}))

describe('fake-setup', () => {
  const close = vi.fn(async () => {})

  beforeEach(() => {
    close.mockClear()
    const { pool } = fakePool([{ match: '', reply: () => [] }])
    vi.mocked(createRetainedDatabase).mockResolvedValue({
      pool,
      close,
      name: DATABASE,
      url: login('admin'),
    } as never)
    vi.mocked(provisionNamespace).mockImplementation(async (_db, root) => ({
      databaseName: DATABASE,
      identity: { actor: randomUUID(), target: randomUUID(), context: randomUUID() },
      apiUrl: login('api'),
      processingUrl: login('processing'),
      mediaUrl: login('media'),
      schedulerUrl: login('scheduler'),
      blobRoot: join(root, 'retained/blobs'),
      channelSecret: 'c'.repeat(64) as never,
    }))
  })

  async function namespace(work: (root: string) => Promise<void>) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'fake-setup-')))
    try {
      await mkdir(join(root, 'retained'), { mode: 0o700 })
      await work(root)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  test('a start reads back the state first setup made', async () => {
    await namespace(async (root) => {
      const state = await fakeState(root, ADMIN)
      await writeFile(join(root, 'app.json'), JSON.stringify(state), { mode: 0o600 })

      assert.deepEqual(await readDevState(root), state)
      assert.deepInclude(state.runnerConfig, {
        runnerDatabaseUrl: login('runner'),
        applyDatabaseUrl: login('apply'),
        schedulerDatabaseUrl: login('scheduler'),
      })
      assert.strictEqual(state.fakeUrl, login('fake'))
      assert.strictEqual(close.mock.calls.length, 1)
    })
  })

  test('a setup that fails closes its connection', async () => {
    await namespace(async (root) => {
      vi.mocked(provisionNamespace).mockRejectedValue(new Error('store_refused'))

      await expect(fakeState(root, ADMIN)).rejects.toThrow('store_refused')
      assert.strictEqual(close.mock.calls.length, 1)
    })
  })
})
