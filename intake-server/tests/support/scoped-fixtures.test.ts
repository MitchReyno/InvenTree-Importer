import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { access, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { JournalFiles } from '#/agents/shared-vm/journal.ts'
import { testScope } from '#test/support/test-scope.ts'
import { toolWorkerListening } from '#test/support/vm-hops.ts'
import { publicationBarrier, scopedFiles } from '#test/support/detail-clock.ts'
import { describe } from 'node:test'

describe('scoped-fixtures', () => {
  const SHORT_JOINS = { joinMs: { beforeClose: 500, afterClose: 500 } }

  test('a tool worker never connected is cancelled in teardown, and its directory removed', async (t) => {
    let worker: Awaited<ReturnType<typeof toolWorkerListening>> | undefined
    // A test that ends before its supervisor connects: its scope's teardown alone ends the worker,
    // and runs even if this setup fails.
    await t.test('listening, never connected', async (setup) => {
      const scope = testScope(setup, SHORT_JOINS)
      worker = await toolWorkerListening(scope, () => async () => {}, 'claude')
      assert.ok((await readdir(dirname(worker.socketPath))).includes('worker.sock'))
    })
    assert.ok(worker, 'the worker started')
    await assert.rejects(worker.running, /test_scope_cancelled/)
    await assert.rejects(access(dirname(worker.socketPath)), { code: 'ENOENT' })
  })

  test("a late read's held close is joined before its directory is disposed", async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'scoped-fixtures-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'entry.detail')
    await writeFile(path, 'record\n')
    const trace: string[] = []
    await t.test('a read that outlives its turn', async (owner) => {
      const scope = testScope(owner, SHORT_JOINS)
      scope.resource(() => trace.push('disposed'))
      let endRead = () => {}
      const readHeld = new Promise<void>((resolve) => (endRead = resolve))
      // The read ends only in teardown, and its close takes a while after.
      scope.onRelease(() => endRead())
      const held: JournalFiles = {
        ...fs,
        open: async (file, flags, mode) => {
          const handle = await fs.open(file, flags, mode)
          return Object.assign(Object.create(handle) as typeof handle, {
            read: async (...args: Parameters<typeof handle.read>) => {
              await readHeld
              return handle.read(...args)
            },
            close: async () => {
              trace.push('close started')
              await new Promise((resolve) => setTimeout(resolve, 100))
              await handle.close()
              trace.push('close ended')
            },
          })
        },
      }
      const files = scopedFiles(scope, held)
      const handle = await files.open(path, 'r')
      // boundedRecord's and readUpTo's steps (journal.ts): reads until the end, the catch, then
      // the close. Nothing awaits it, as nothing awaits a detail read that ran past its budget.
      const readUpTo = async () => {
        const buffer = Buffer.alloc(16)
        let length = 0
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
          if (bytesRead === 0) {
            break
          }
          length += bytesRead
        }
        return buffer.subarray(0, length)
      }
      void (async () => {
        await readUpTo().catch(() => undefined)
        await handle.close().then(
          () => true,
          () => false,
        )
      })()
    })
    assert.deepEqual(trace, ['close started', 'close ended', 'disposed'])
  })

  test('a detail record that never appears fails its wait with its own error', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'scoped-fixtures-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const scope = testScope(t, SHORT_JOINS)
    const barrier = publicationBarrier(scope)
    await assert.rejects(barrier.published(50), /detail_record_not_published/)

    // A control: a record renamed to its final name ends the wait, through the scope's file I/O.
    const temporary = join(root, 'entry.detail.tmp-1')
    const handle = await barrier.files.open(temporary, 'wx', 0o600)
    await handle.writeFile('record\n')
    await handle.close()
    await barrier.files.rename(temporary, join(root, 'entry.detail'))
    await barrier.published(50)
  })
})
