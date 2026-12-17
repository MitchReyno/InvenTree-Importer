import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { loggedErrorLine } from '#test/support/logs.ts'
import { ensureAgentWriter } from './agent-writer.ts'

useSystemClock()

describe('agent-writer', () => {
  test('a generated writer password is hidden when the statement that sets it fails quoting it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-writer-'))
    let password = ''
    // Fails the role statement with a message that repeats its password bare.
    const pool = {
      query: async (sql: string) => {
        password = /'([0-9a-f]{48})'/.exec(sql)?.[1] ?? ''
        throw new Error(`role statement refused near ${password}`)
      },
    } as unknown as Pool
    try {
      const error = await ensureAgentWriter(
        pool,
        root,
        'postgres://admin@127.0.0.1:5432/intake_credentials',
      ).then(
        () => assert.fail('the writer was created'),
        (failure: unknown) => failure,
      )

      assert.strictEqual(password.length, 48)
      const line = loggedErrorLine(error)
      assert.strictEqual(line.includes(password), false, line)
      assert.match(line, /role statement refused near \[redacted: database password\]/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
