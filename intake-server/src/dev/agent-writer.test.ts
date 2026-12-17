import { mkdtemp, writeFile, symlink, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { AGENT_WRITER_FILE, readAgentWriterUrl, ensureAgentWriter } from '#/dev/agent-writer.ts'

describe('agent-writer', () => {
  const databaseName = `intake_dev_${'a'.repeat(32)}`
  const writerUrl = `postgresql://intake_agent_writer_0123456789abcdef0123456789abcdef:secret@127.0.0.1:55433/${databaseName}`

  async function directory() {
    return mkdtemp(join(tmpdir(), 'agent-writer-'))
  }

  test('a private writer file returns its login for that database', async () => {
    const root = await directory()
    await writeFile(join(root, AGENT_WRITER_FILE), JSON.stringify({ url: writerUrl }), {
      mode: 0o600,
    })
    assert.strictEqual(await readAgentWriterUrl(root, databaseName), writerUrl)
    await rm(root, { recursive: true })
  })

  test('a missing writer file is absent, and a symlink or open file is refused', async () => {
    const root = await directory()
    assert.strictEqual(await readAgentWriterUrl(root, databaseName), undefined)
    await symlink(join(root, 'elsewhere'), join(root, AGENT_WRITER_FILE))
    await expect(readAgentWriterUrl(root, databaseName)).rejects.toThrow(
      /private_agent_writer_required/,
    )
    await rm(join(root, AGENT_WRITER_FILE))
    await writeFile(join(root, AGENT_WRITER_FILE), JSON.stringify({ url: writerUrl }), {
      mode: 0o644,
    })
    await chmod(join(root, AGENT_WRITER_FILE), 0o644)
    await expect(readAgentWriterUrl(root, databaseName)).rejects.toThrow(
      /private_agent_writer_required/,
    )
    await rm(root, { recursive: true })
  })

  test('a writer login for another database is refused', async () => {
    const root = await directory()
    const other = `intake_dev_${'b'.repeat(32)}`
    await writeFile(
      join(root, AGENT_WRITER_FILE),
      JSON.stringify({
        url: `postgresql://intake_agent_writer_0123456789abcdef0123456789abcdef:secret@127.0.0.1:55433/${other}`,
      }),
      { mode: 0o600 },
    )
    await expect(readAgentWriterUrl(root, databaseName)).rejects.toThrow(
      /owned_dev_database_required/,
    )
    await rm(root, { recursive: true })
  })

  test('misplaced API credentials are refused before any privilege-changing query', async () => {
    const root = await directory()
    try {
      const apiUrl = writerUrl.replace(
        'intake_agent_writer_0123456789abcdef0123456789abcdef',
        'intake_api',
      )
      await writeFile(join(root, AGENT_WRITER_FILE), JSON.stringify({ url: apiUrl }), {
        mode: 0o600,
      })
      const { pool, queries } = fakePool([])
      await expect(ensureAgentWriter(pool, root, writerUrl)).rejects.toThrow(
        /dedicated_agent_writer_required/,
      )
      assert.strictEqual(queries.length, 0)
    } finally {
      await rm(root, { recursive: true })
    }
  })

  test('another server or an unbound role is refused before grants or credential use', async () => {
    const root = await directory()
    try {
      await writeFile(join(root, AGENT_WRITER_FILE), JSON.stringify({ url: writerUrl }), {
        mode: 0o600,
      })
      const { pool, queries } = fakePool([
        { match: 'FROM pg_roles WHERE rolname', reply: () => [{ valid: false }] },
      ])
      await expect(
        ensureAgentWriter(pool, root, writerUrl.replace('55433', '55434')),
      ).rejects.toThrow(/agent_writer_binding_mismatch/)
      assert.strictEqual(queries.length, 0)
      await expect(ensureAgentWriter(pool, root, writerUrl)).rejects.toThrow(
        /agent_writer_binding_mismatch/,
      )
      assert.strictEqual(queries.length, 1)
      assert.match(queries[0].text, /^SELECT/)
    } finally {
      await rm(root, { recursive: true })
    }
  })
})
