import { useSystemClock } from '#test/support/clocks.ts'
import { loggedErrorLine } from '#test/support/logs.ts'
import { assert, describe, expect, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { RetireClient } from './credential-command.ts'
import { startCredentialProcess } from './credential-process.ts'
import { VersionStoreUnfinishedChangeError } from './credential-versions.ts'

useSystemClock()

describe('credential-process', () => {
  const startedAt = () => new Date('2026-12-01T02:03:04.005Z')
  /** A turn keeper that must not be asked: a refused store reaches no version. */
  const keeper: RetireClient = {
    retire: async () => assert.fail('the keeper was asked to retire'),
    release: async () => assert.fail('the keeper was asked to release'),
  }

  for (const [provider, op] of [
    ['codex', 'sign_out'],
    ['claude', 'remove_replaced'],
  ] as const) {
    test(`a ${provider} credential process whose store holds a recorded ${op} never reports ready`, async (t) => {
      // Short: a Unix socket path is limited to about 100 bytes.
      const root = await mkdtemp(join(tmpdir(), 'cp-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      const where = {
        claudeStore: join(root, 'store'),
        claudeVersions: join(root, 'claude-versions'),
        codexVersions: join(root, 'codex-versions'),
        codexThreads: join(root, 'codex-threads'),
        codexState: join(root, 'codex'),
        pairDirectory: join(root, 'bench-guest'),
        statusSocket: join(root, 's', 's.sock'),
        commandSocket: join(root, 'c', 'c.sock'),
        catalogSocket: join(root, 'm', 'm.sock'),
        readyFile: join(root, 's', 'ready'),
      }
      await mkdir(where.claudeStore)
      const directory =
        provider === 'codex'
          ? join(where.codexVersions, 'signin')
          : join(where.claudeVersions, 'token')
      const version_id = 'a'.repeat(32)
      // As an earlier build left it: the default with its removal recorded and not finished.
      const stored = {
        epoch: 'e'.repeat(32),
        generation: 1,
        default: provider === 'codex' ? version_id : null,
        pending: { op, version_id },
      }
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'store.json'), JSON.stringify(stored))

      const stopped = await startCredentialProcess(
        provider,
        where,
        async () => undefined,
        keeper,
        startedAt,
      ).then(
        () => undefined,
        (error: unknown) => error,
      )

      assert.instanceOf(stopped, VersionStoreUnfinishedChangeError)
      // What the entry point writes when its start fails.
      const stopRecord = JSON.parse(loggedErrorLine(stopped)) as {
        event: string
        error: { type: string; code: string; context: unknown }
      }
      assert.strictEqual(stopRecord.event, 'process_stopped')
      assert.strictEqual(stopRecord.error.type, 'VersionStoreUnfinishedChangeError')
      assert.strictEqual(stopRecord.error.code, 'version_store_unfinished_change')
      assert.deepEqual(stopRecord.error.context, { op })
      for (const path of [where.readyFile, where.statusSocket, where.commandSocket]) {
        await expect(stat(path)).rejects.toThrow()
      }
      // Nothing rewrote the store on the way to refusing it.
      assert.deepEqual(JSON.parse(await readFile(join(directory, 'store.json'), 'utf8')), stored)
    })
  }
})
