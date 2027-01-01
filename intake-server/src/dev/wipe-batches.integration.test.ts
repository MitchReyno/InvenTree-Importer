import { cp, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { reconcileWitnesses } from '#/execution/ownership.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { localGateRoot } from './writer-files.ts'

useSystemClock()

const { wipeApp } = createRequire(import.meta.url)('../../../tooling/dev/wipe-batches.cjs')

describe('wipe-batches', () => {
  /** An app that has written once: its database, and its gate at the path `pnpm dev` uses. */
  async function writtenApp(t: Parameters<typeof testCleanup>[0]) {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { runId } = await f.reserve()
    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

    const root = await realpath(await mkdtemp(join(tmpdir(), 'wipe-batches-')))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await mkdir(join(root, 'retained'), { mode: 0o700 })
    const gate = localGateRoot(root)
    await cp(f.fixture.gateRoot, gate, { recursive: true })
    const { pool } = f.fixture.db
    await reconcileWitnesses(pool, gate)
    const { origin } = f.fixture.runnerConfig.profile
    return { pool, root, gate, origin, witnesses: await readdir(join(gate, 'witnesses')) }
  }

  test('an app that has written can write again after its batches are wiped', async (t) => {
    const app = await writtenApp(t)
    assert.isNotEmpty(app.witnesses)
    const client = await app.pool.connect()
    onTestFinished(() => client.release())
    const wipe = (options = {}) =>
      wipeApp({
        client,
        root: app.root,
        state: {
          databaseName: 'intake_dev_example',
          blobRoot: join(app.root, 'retained/blobs'),
          developmentOrigin: app.origin,
        },
        write: true,
        appRunning: false,
        holdApp: async () => async () => {},
        log: () => {},
        ...options,
      })

    // A wipe stopped between its commit and the files: what the runner asks before each write fails.
    const stopped = async () => {
      throw new Error('stopped')
    }
    await expect(wipe({ setAside: stopped })).rejects.toThrow('stopped')
    await expect(reconcileWitnesses(app.pool, app.gate)).rejects.toThrow('restore_history_missing')

    await wipe()
    await reconcileWitnesses(app.pool, app.gate)
    assert.deepEqual(await readdir(join(app.gate, 'witnesses')), [])
    const [folder] = await readdir(join(app.root, 'retained/set-aside-witnesses'))
    const aside = join(app.root, 'retained/set-aside-witnesses', folder!)
    assert.sameMembers(await readdir(aside), app.witnesses)
  })
})
