import { systemClock } from '#/time/clock.ts'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { processRedactor } from '#/redaction/secrets.ts'
import { assert, expect, test, type TestContext, describe, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  open,
  type FileHandle,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  MAX_VERSIONS_PER_KIND,
  VersionLimitError,
  VersionStore,
  VersionStoreUnfinishedChangeError,
} from './credential-versions.ts'

useSystemClock()

describe('credential-versions', () => {
  async function kindDirectory(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'versions-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return join(root, 'claude-versions', 'token')
  }

  const clock = () => new Date('2026-12-11T00:00:00.000Z')

  /** A store whose records are stamped with `clock`: it is installed for the rest of the test. */
  function stampedStore(t: TestContext, directory: string) {
    useClock(t, { ...systemClock, wallNow: clock })
    return new VersionStore(directory)
  }

  function tokenVersion(secret: string) {
    return { secret, checked: 'provider' as const, modelCount: 14 }
  }

  test('a mounted credential is registered before the catalogue can log a failure', async (t) => {
    const directory = await kindDirectory(t)
    for (const secret of ['sk-ant-oat01-version-read-only', 'sk-proj-version-read-only']) {
      const store = new VersionStore(directory)
      const id = await store.createSecret(tokenVersion(secret))
      const error = 'cli_error=prefix' + secret
      assert.ok(processRedactor().redact(error).includes(secret))
      assert.strictEqual(await new VersionStore(directory).readSecret(id), secret)
      assert.ok(!processRedactor().redact(error).includes(secret))
    }
  })

  test('a new store starts with no default, generation 0 and a random epoch', async (t) => {
    const first = stampedStore(t, await kindDirectory(t))
    const second = stampedStore(t, await kindDirectory(t))
    const a = await first.list()
    const b = await second.list()
    assert.strictEqual(a.default, null)
    assert.strictEqual(a.generation, 0)
    assert.match(a.epoch, /^[0-9a-f]{32}$/)
    assert.notStrictEqual(a.epoch, b.epoch)
    assert.deepEqual(a.versions, [])
  })

  for (const failure of ['file', 'directory']) {
    test('a failed secret ' + failure + ' sync leaves no published version', async (t) => {
      const directory = await kindDirectory(t)
      const store = new VersionStore(directory)
      await store.list()
      const handle = await open(directory, 'r')
      const prototype = Object.getPrototypeOf(handle) as FileHandle
      await handle.close()
      const sync = prototype.sync
      const secret = 'fixture-key-sync-failure'
      vi.spyOn(prototype, 'sync').mockImplementation(async function (this: FileHandle) {
        const info = await this.stat()
        const staging = (await readdir(directory)).find((name) => name.startsWith('.incoming-'))
        if (staging) {
          const staged = await stat(join(directory, staging))
          const matches =
            failure === 'directory'
              ? info.ino === staged.ino
              : info.isFile() && info.size === secret.length
          if (matches) throw new Error('fixture sync failed')
        }
        await sync.call(this)
      })
      await expect(store.createSecret(tokenVersion(secret))).rejects.toThrow(/fixture sync failed/)
      assert.deepEqual((await new VersionStore(directory).list()).versions, [])
    })
  }

  test('a secret version is created whole, private, and listed without its secret', async (t) => {
    const directory = await kindDirectory(t)
    const store = stampedStore(t, directory)
    const id = await store.createSecret(tokenVersion('sk-ant-oat01-versions-sentinel'))
    assert.match(id, /^[0-9a-f]{32}$/)
    const secretPath = join(directory, id, 'secret')
    assert.strictEqual(await readFile(secretPath, 'utf8'), 'sk-ant-oat01-versions-sentinel')
    assert.strictEqual((await stat(secretPath)).mode & 0o777, 0o600)
    const listed = await store.list()
    assert.deepEqual(listed.versions, [
      {
        version_id: id,
        created_at: clock().toISOString(),
        checked: 'provider',
        model_count: 14,
        owner_id: null,
      },
    ])
    assert.notMatch(JSON.stringify(listed), /sentinel/)
    // The metadata sits beside the version, where a turn mounting the version can't change it.
    assert.ok((await readdir(directory)).includes(`${id}.json`))
    assert.ok(!(await readdir(join(directory, id))).includes(`${id}.json`))
  })

  test('a version left half-made by a crash is never listed, and is swept on the next start', async (t) => {
    const directory = await kindDirectory(t)
    const store = stampedStore(t, directory)
    await store.list()
    await mkdir(join(directory, '.incoming-0123456789abcdef0123456789abcdef'))
    await writeFile(join(directory, '.incoming-0123456789abcdef0123456789abcdef', 'secret'), 'x')
    assert.deepEqual((await store.list()).versions, [])
    // Renamed into place, but its record never written.
    await mkdir(join(directory, 'fedcba9876543210fedcba9876543210'))
    assert.deepEqual((await store.list()).versions, [])
    await stampedStore(t, directory).sweepIncomplete()
    assert.ok(!(await readdir(directory)).includes('fedcba9876543210fedcba9876543210'))
    assert.deepEqual(
      (await readdir(directory)).filter((name) => name.startsWith('.incoming-')),
      [],
    )
  })

  test(`the ${MAX_VERSIONS_PER_KIND + 1}th version of a kind is refused, and nothing is written`, async (t) => {
    const directory = await kindDirectory(t)
    const store = stampedStore(t, directory)
    for (let i = 0; i < MAX_VERSIONS_PER_KIND; i += 1) {
      await store.createSecret(tokenVersion(`sk-ant-oat01-limit-${i}`))
    }
    await expect(store.createSecret(tokenVersion('sk-ant-oat01-one-too-many'))).rejects.toThrow(
      VersionLimitError,
    )
    assert.strictEqual((await store.list()).versions.length, MAX_VERSIONS_PER_KIND)
  })

  test('every change of default bumps the generation within the epoch', async (t) => {
    const store = stampedStore(t, await kindDirectory(t))
    const a = await store.createSecret(tokenVersion('sk-ant-oat01-default-a'))
    const b = await store.createSecret(tokenVersion('sk-ant-oat01-default-b'))
    const { epoch } = await store.list()
    assert.deepEqual(await store.setDefault(a), { epoch, generation: 1, default: a })
    assert.deepEqual(await store.setDefault(b), { epoch, generation: 2, default: b })
    assert.deepEqual(await store.setDefault(null), { epoch, generation: 3, default: null })
    await expect(store.setDefault('f'.repeat(32))).rejects.toThrow(/unknown_version/)
    assert.strictEqual((await store.list()).generation, 3)
  })

  test('the default survives a restart of the store, as the keeper reads it from disk', async (t) => {
    const directory = await kindDirectory(t)
    const store = stampedStore(t, directory)
    const id = await store.createSecret(tokenVersion('sk-ant-oat01-restart'))
    const state = await store.setDefault(id)
    const recorded = JSON.parse(await readFile(join(directory, 'store.json'), 'utf8'))
    // The keeper reads `default`; the intent fields beside it are empty when no change is under way.
    assert.deepEqual(recorded, { ...state, pending: null, completed: [] })
    assert.deepEqual(
      (({ epoch, generation, default: chosen }) => ({ epoch, generation, default: chosen }))(
        await stampedStore(t, directory).list(),
      ),
      state,
    )
  })

  test('remove is idempotent, answers an unknown version as removed, and keeps the default', async (t) => {
    const directory = await kindDirectory(t)
    const store = stampedStore(t, directory)
    const kept = await store.createSecret(tokenVersion('sk-ant-oat01-kept'))
    const gone = await store.createSecret(tokenVersion('sk-ant-oat01-gone'))
    await store.setDefault(kept)
    assert.strictEqual(await store.remove(gone), 'removed')
    assert.strictEqual(await store.remove(gone), 'removed')
    assert.strictEqual(await store.remove('a'.repeat(32)), 'removed')
    assert.deepEqual(
      (await store.list()).versions.map((version) => version.version_id),
      [kept],
    )
    assert.ok(!(await readdir(directory)).includes(`${gone}.json`))
    // The shared default is refused unless allowDefault is explicitly set.
    assert.strictEqual(await store.remove(kept), 'is_default')
    assert.strictEqual(await store.remove(kept, { allowDefault: true }), 'removed')
    assert.strictEqual((await store.list()).default, null)
  })

  test('concurrent changes are applied one at a time', async (t) => {
    const store = stampedStore(t, await kindDirectory(t))
    const ids = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.createSecret(tokenVersion(`sk-ant-oat01-c${i}`))),
    )
    await Promise.all(ids.map((id) => store.setDefault(id)))
    const listed = await store.list()
    assert.strictEqual(listed.versions.length, 8)
    assert.strictEqual(listed.generation, 8)
  })

  /** `store.json` as an earlier build wrote it, with `pending` as its recorded change. */
  async function storeFileWith(directory: string, pending: unknown) {
    await mkdir(directory, { recursive: true })
    const state = { epoch: 'e'.repeat(32), generation: 3, default: null, pending }
    await writeFile(join(directory, 'store.json'), JSON.stringify(state))
    return new VersionStore(directory)
  }

  for (const op of ['sign_out', 'remove_replaced', 'import']) {
    test(`a store that holds a recorded ${op} fails to open with a typed error`, async (t) => {
      const store = await storeFileWith(await kindDirectory(t), { op, version_id: 'a'.repeat(32) })
      const opened = await store.pending().then(
        () => undefined,
        (error: unknown) => error,
      )
      assert.instanceOf(opened, VersionStoreUnfinishedChangeError)
      assert.strictEqual(opened.code, 'version_store_unfinished_change')
      await expect(store.list()).rejects.toThrow(VersionStoreUnfinishedChangeError)
    })
  }

  test('a sign-in an earlier build imported stays the default, whatever else that build recorded', async (t) => {
    const directory = await kindDirectory(t)
    const version_id = 'a'.repeat(32)
    await mkdir(join(directory, version_id), { recursive: true })
    await writeFile(join(directory, version_id, 'secret'), 'sk-ant-oat01-imported')
    const facts = {
      version_id,
      created_at: '2026-12-12T00:00:00.000Z',
      checked: 'imported' as const,
      model_count: null,
      owner_id: null,
    }
    const record = JSON.stringify({ ...facts, content_hash: 'h' })
    await writeFile(join(directory, `${version_id}.json`), record)
    const state = { epoch: 'e'.repeat(32), generation: 1, default: version_id }
    const recorded = { ...state, pending: null, rolled_back: false, completed: [] }
    await writeFile(join(directory, 'store.json'), JSON.stringify(recorded))

    const store = new VersionStore(directory)
    assert.deepEqual(await store.list(), { ...state, versions: [facts] })
    assert.strictEqual(await store.pending(), null)
    assert.strictEqual(await store.readSecret(version_id), 'sk-ant-oat01-imported')
  })

  test('a store whose recorded change names no known step is corrupt, not unfinished', async (t) => {
    const store = await storeFileWith(await kindDirectory(t), {
      op: 'sign_in',
      version_id: 'a'.repeat(32),
    })
    const opened = await store.pending().then(
      () => undefined,
      (error: unknown) => error,
    )
    assert.instanceOf(opened, Error)
    assert.strictEqual(opened.message, 'version_store_corrupt')
    assert.notInstanceOf(opened, VersionStoreUnfinishedChangeError)
  })
})
