import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { credentialStore, readClaudeStatus, readClaudeToken } from './claude-credential.ts'

useSystemClock()

describe('claude-credential', () => {
  const token = 'sk-ant-oat01-claude-credential-sentinel'

  /** The pre-`credential_meta` guest image's store code, kept to test upgrade and rollback. */
  function olderImageStore(directory: string) {
    const db = new DatabaseSync(join(directory, 'claude.sqlite'))
    db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS credential (
      id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, token TEXT
    );`)
    db.prepare('INSERT OR IGNORE INTO credential VALUES (1, ?, NULL)').run(randomUUID())
    return {
      revision: () =>
        String(db.prepare('SELECT revision FROM credential WHERE id=1').get()!.revision),
      change: (revision: string, value: string | null) =>
        db
          .prepare('UPDATE credential SET revision=?, token=? WHERE id=1 AND revision=?')
          .run(randomUUID(), value, revision).changes === 1,
      close: () => db.close(),
    }
  }

  async function scratch(t: TestHooks, prefix: string) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  /** The guest's Codex sign-in versions, under `root`. */
  test('the Claude save time is shown only for the revision the newer image recorded it for', async (t) => {
    const directory = await scratch(t, 'claude-meta-')
    const savedAt = new Date('2026-11-23T22:00:00.000Z')
    useClock(t, { ...systemClock, wallNow: () => savedAt })

    // A token saved by an older image has no recorded time.
    const older = olderImageStore(directory)
    assert.strictEqual(older.change(older.revision(), token), true)
    older.close()
    const upgraded = credentialStore(directory)
    assert.deepEqual(readClaudeStatus(directory), {
      configured: true,
      revision: upgraded.status().revision,
      saved_at: null,
    })

    // The newer image records the time in the same transaction as the change.
    assert.strictEqual(upgraded.change(upgraded.status().revision, token + '-new'), true)
    const replaced = upgraded.status().revision
    assert.deepEqual(readClaudeStatus(directory), {
      configured: true,
      revision: replaced,
      saved_at: savedAt.toISOString(),
    })
    // A refused change records nothing.
    assert.strictEqual(upgraded.change('stale-revision', null), false)
    assert.strictEqual(readClaudeStatus(directory).saved_at, savedAt.toISOString())
    upgraded.close()

    // Rolled back, the older image opens the store and replaces the token.
    const rolledBack = olderImageStore(directory)
    assert.strictEqual(rolledBack.revision(), replaced)
    assert.strictEqual(rolledBack.change(replaced, token + '-older'), true)
    rolledBack.close()
    assert.strictEqual(readClaudeToken(directory), token + '-older')

    // Upgraded again, the time recorded for an earlier revision is not shown.
    useClock(t, { ...systemClock, wallNow: () => new Date('2026-11-24T01:00:00.000Z') })
    const reupgraded = credentialStore(directory)
    assert.strictEqual(reupgraded.status().configured, true)
    assert.strictEqual(readClaudeStatus(directory).saved_at, null)
    assert.strictEqual(readClaudeToken(directory), token + '-older')
    reupgraded.close()

    // A removal on the older image reads as not saved after the next upgrade.
    const removal = olderImageStore(directory)
    assert.strictEqual(removal.change(removal.revision(), null), true)
    removal.close()
    credentialStore(directory).close()
    assert.deepEqual(Object.keys(readClaudeStatus(directory)).sort(), [
      'configured',
      'revision',
      'saved_at',
    ])
    assert.strictEqual(readClaudeStatus(directory).configured, false)
    assert.strictEqual(readClaudeStatus(directory).saved_at, null)
  })

  test('a Claude status read is read-only and runs beside a turn reading the token', async (t) => {
    const directory = await scratch(t, 'claude-status-')
    const store = credentialStore(directory)
    testCleanup(t).after(() => store.close())
    assert.strictEqual(readClaudeStatus(directory).configured, false)
    assert.strictEqual(store.change(store.status().revision, token), true)
    // A turn holds its own read-only connection while the status is read.
    const turn = new DatabaseSync(join(directory, 'claude.sqlite'), { readOnly: true })
    testCleanup(t).after(() => turn.close())
    turn.exec('BEGIN')
    assert.strictEqual(turn.prepare('SELECT token FROM credential WHERE id=1').get()!.token, token)
    const before = store.status().revision
    const status = readClaudeStatus(directory)
    turn.exec('COMMIT')
    assert.strictEqual(status.configured, true)
    assert.strictEqual(store.status().revision, before)
    assert.ok(!JSON.stringify(status).includes(token))
  })
})
