import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedDatabase } from '#test/support/database.ts'
import { ensureAgentWriter, AGENT_WRITER_FILE } from '#/dev/agent-writer.ts'

describe('agent-writer', () => {
  test(
    'writer provisioning reuses its dedicated identity and checks login before restoring grants',
    { timeout: 30000 },
    async () => {
      const db = await isolatedDatabase({ retainedDev: true })
      const root = await mkdtemp(join(tmpdir(), 'writer-provision-'))
      let role: string | undefined
      try {
        const address = await ensureAgentWriter(db.pool, root, db.url)
        role = new URL(address).username
        assert.match(role, /^intake_agent_writer_[a-f0-9]{32}$/)
        assert.strictEqual(await ensureAgentWriter(db.pool, root, db.url), address)
        await db.pool.query(`REVOKE UPDATE(progress) ON agent_session FROM ${role}`)
        const corrupt = new URL(address)
        corrupt.password = 'deliberately-wrong'
        await writeFile(
          join(root, AGENT_WRITER_FILE),
          JSON.stringify({ url: corrupt.toString() }),
          {
            mode: 0o600,
          },
        )
        await expect(ensureAgentWriter(db.pool, root, db.url)).rejects.toThrow(
          /agent_writer_login_failed/,
        )
        const before = await db.pool.query(
          "SELECT has_column_privilege($1, 'agent_session', 'progress', 'UPDATE') AS permitted",
          [role],
        )
        assert.strictEqual(before.rows[0].permitted, false)
        await writeFile(join(root, AGENT_WRITER_FILE), JSON.stringify({ url: address }), {
          mode: 0o600,
        })
        // A privilege an earlier build granted goes when the grants are applied again.
        await db.pool.query(`GRANT UPDATE(binding) ON processing_match_question TO ${role}`)
        await ensureAgentWriter(db.pool, root, db.url)
        const old = await db.pool.query(
          "SELECT has_column_privilege($1, 'processing_match_question', 'binding', 'UPDATE') AS permitted",
          [role],
        )
        assert.strictEqual(old.rows[0].permitted, false)
        const after = await db.pool.query(
          "SELECT has_column_privilege($1, 'agent_session', 'progress', 'UPDATE') AS permitted",
          [role],
        )
        assert.strictEqual(after.rows[0].permitted, true)
      } finally {
        if (role) {
          await db.pool.query(`DROP OWNED BY ${role}`)
          await db.pool.query(`DROP ROLE ${role}`)
        }
        await db.dispose()
        await rm(root, { recursive: true })
      }
    },
  )
})
