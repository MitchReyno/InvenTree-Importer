import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { keeperRetireClient } from './keeper-retire.ts'

const VERSION = 'a1'.repeat(16)

/**
 * A keeper that answers each connection's one line with `answer`, or closes on null. Its answers
 * are `keeper.mjs`'s: `retired` or `released` beside `ok`.
 */
async function keeper(t: TestHooks, answer: string | null) {
  const directory = await mkdtemp(join(tmpdir(), 'retire-'))
  const path = join(directory, 'retire.sock')
  const asked: unknown[] = []
  const server = createServer((socket) => {
    createInterface({ input: socket }).once('line', (line) => {
      asked.push(JSON.parse(line))
      socket.end(answer === null ? '' : `${answer}\n`)
    })
  })
  server.listen(path)
  await once(server, 'listening')
  testCleanup(t).after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  return { client: keeperRetireClient(path), asked }
}

describe('keeper-retire', () => {
  test('a version is retired, or named as in use', async (t) => {
    const free = await keeper(t, '{"ok":true,"retired":true}')
    const busy = await keeper(t, '{"ok":false,"error":"in_use"}')

    assert.strictEqual(await free.client.retire(VERSION), 'retired')
    assert.deepEqual(free.asked, [{ op: 'retire', version_id: VERSION }])
    assert.strictEqual(await busy.client.retire(VERSION), 'in_use')
  })

  test('a released version is confirmed by the keeper', async (t) => {
    const { client, asked } = await keeper(t, '{"ok":true,"released":true}')

    await client.release(VERSION)

    assert.deepEqual(asked, [{ op: 'release', version_id: VERSION }])
  })

  test('any other answer, or none, is a failure', async (t) => {
    const refusing = await keeper(t, '{"ok":false,"error":"invalid_request"}')
    const closing = await keeper(t, null)

    await expect(refusing.client.retire(VERSION)).rejects.toThrow('keeper_retire_failed')
    await expect(refusing.client.release(VERSION)).rejects.toThrow('keeper_release_failed')
    await expect(closing.client.retire(VERSION)).rejects.toThrow('keeper_retire_closed')
  })
})
