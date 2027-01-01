import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { createRetainedDatabase } from './retained-database.ts'

/** PostgreSQL's replies to a login it asks no password for. */
const AUTHENTICATED = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0])
const READY = Buffer.from([0x5a, 0, 0, 0, 5, 0x49])

describe('retained-database', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('a dropped connection fails the setup, with the database already named on the log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'retained-database-'))
    const log = join(root, 'allocations.log')
    vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
    let logged = ''
    // A server that accepts the login, then drops the connection on its first statement, by when
    // the name must be findable.
    const server = createServer((socket) => {
      socket.once('data', () => {
        socket.write(Buffer.concat([AUTHENTICATED, READY]))
        socket.once('data', () => {
          void readFile(log, 'utf8').then((text) => {
            logged = text
            socket.destroy()
          })
        })
      })
    }).listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const { port } = server.address() as { port: number }
      const admin = new URL(`postgresql://postgres:x@127.0.0.1:${port}/postgres`)

      await expect(createRetainedDatabase(admin)).rejects.toThrow(/Connection terminated/)
      assert.match(logged, /^intake_dev_[a-f0-9]{32}\n$/)
    } finally {
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
