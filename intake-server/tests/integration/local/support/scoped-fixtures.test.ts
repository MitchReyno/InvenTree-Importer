import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { testScope } from '../../../support/test-scope.ts'
import { toolWorkerListening } from '../../../support/vm-hops.ts'
import { publicationBarrier } from '../../../support/detail-clock.ts'

/** A scope whose teardown the test runs itself, with short joins. */
function scopeUnderTest() {
  const hooks: (() => Promise<void>)[] = []
  const scope = testScope(
    { after: (hook) => void hooks.push(hook as () => Promise<void>) },
    { joinMs: { beforeClose: 500, afterClose: 500 } },
  )
  return { scope, teardown: () => hooks[0]() }
}

test('a tool worker never connected is cancelled in teardown, and its directory removed', async () => {
  const { scope, teardown } = scopeUnderTest()
  const worker = await toolWorkerListening(scope, () => async () => {}, 'claude')
  const root = dirname(worker.socketPath)
  assert.ok((await readdir(root)).includes('worker.sock'))

  // A test that fails before its supervisor connects: teardown alone must end the worker.
  await teardown()
  await assert.rejects(worker.running, /test_scope_cancelled/)
  await assert.rejects(access(root), { code: 'ENOENT' }, 'removed once the worker ended')
})

test('a detail record that never appears fails its wait with its own error', async (t) => {
  const { scope, teardown } = scopeUnderTest()
  const root = await mkdtemp(join(tmpdir(), 'scoped-fixtures-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const barrier = publicationBarrier(scope)
  await assert.rejects(barrier.published(50), /detail_record_not_published/)

  // A control: a record renamed to its final name ends the wait, through the scope's file I/O.
  const temporary = join(root, 'entry.detail.tmp-1')
  const handle = await barrier.files.open(temporary, 'wx', 0o600)
  await handle.writeFile('record\n')
  await handle.close()
  await barrier.files.rename(temporary, join(root, 'entry.detail'))
  await barrier.published(50)
  await teardown()
})
