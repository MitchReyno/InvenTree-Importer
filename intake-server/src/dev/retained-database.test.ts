import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { createRetainedDatabase } from './retained-database.ts'

describe('retained-database', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('a database is named on the log before the server is asked for it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'retained-database-'))
    const log = join(root, 'allocations.log')
    vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
    let logged = ''
    // A server that hangs up on its first connection, by when the name must be findable.
    const server = createServer((socket) => {
      void readFile(log, 'utf8').then((text) => {
        logged = text
        socket.destroy()
      })
    }).listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const { port } = server.address() as { port: number }
      const admin = new URL(`postgresql://postgres:x@127.0.0.1:${port}/postgres`)

      await expect(createRetainedDatabase(admin)).rejects.toThrow()
      assert.match(logged, /^intake_dev_[a-f0-9]{32}\n$/)
    } finally {
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
