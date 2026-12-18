import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CodexAccount, type AccountRpc } from './codex-login.ts'
import { VersionStore } from './credential-versions.ts'
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import { codexModels } from '#/agents/model-catalog/normalise.ts'

useSystemClock()

describe('shared-vm-codex-catalog', async () => {
  const id = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const device = {
    type: 'chatgptDeviceCode',
    loginId: id,
    verificationUrl: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  }
  const owner = '11111111-1111-4111-8111-111111111111'
  const page = JSON.parse(
    await readFile(
      new URL(
        '../../../../tests/fixtures/model-catalog/codex-model-list-0.166.0.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as Record<string, unknown>

  async function signins(t: TestContext, prefix: string) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return new VersionStore(join(root, 'codex-versions', 'signin'))
  }

  /** A signed-in account: a sign-in version that is the store's default. */
  async function signedIn(store: VersionStore) {
    const versionId = await store.create(async (home) => writeFile(join(home, 'auth.json'), '{}'), {
      checked: 'provider',
      modelCount: null,
      contentHash: 'signed-in',
    })
    await store.setDefault(versionId)
    return versionId
  }

  /** The kind's default version, or null for none. */
  async function defaultVersion(store: VersionStore) {
    return (await store.list()).default
  }

  /**
   * An account RPC that records what happens in order, naming each app-server it opens by the order
   * it was opened (`#1`, `#2`, ...), and can hold `model/list` open. As Codex does, a login it
   * confirms writes `auth.json` in its home, and a logout removes it.
   */
  function recordingRpc(events: string[], hold?: Promise<void>) {
    let opened = 0
    return (home: string): AccountRpc => {
      const name = `#${++opened}`
      events.push(`${name} open`)
      let closed = false
      let loggedOut = false
      return {
        completion: { loginId: id, success: true },
        initialize: async () => 'bench_intake/0.166.0 (fixture)',
        async connected() {
          if (!loggedOut) {
            await writeFile(join(home, 'auth.json'), '{}')
          }
          return !loggedOut
        },
        async close() {
          if (!closed) {
            closed = true
            events.push(`${name} closed`)
          }
        },
        async request(method: string) {
          events.push(`${name} ${method}`)
          if (method === 'account/logout') {
            loggedOut = true
            await rm(join(home, 'auth.json'), { force: true })
          }
          if (method === 'model/list') {
            await hold
            return page
          }
          return device
        },
      }
    }
  }

  test('a Codex catalogue read lists models under the sign-in version it read', async (t) => {
    const store = await signins(t, 'codex-catalog-')
    const events: string[] = []
    const account = new CodexAccount(store, recordingRpc(events))
    // A version that doesn't exist reads as signed out, and starts no app-server.
    const missing = 'f'.repeat(32)
    await expect(account.readModels(AbortSignal.timeout(5000), missing)).rejects.toSatisfy(
      (value) =>
        ((error) => {
          return error instanceof CatalogReadError && error.code === 'signed_out'
        })(value) === true,
    )
    assert.deepEqual(events, [])
    assert.strictEqual(await defaultVersion(store), null)

    await account.action('start_sign_in_hold', undefined, owner)
    const held = await account.action('poll_sign_in_hold', id, owner)
    assert.ok(held.state === 'held', JSON.stringify(held))
    assert.match(held.versionId, /^[0-9a-f]{32}$/)
    // A held sign-in is not in use, and its models can still be read.
    assert.strictEqual(await defaultVersion(store), null)

    events.length = 0
    const read = await account.readModels(AbortSignal.timeout(5000), held.versionId)
    assert.strictEqual(read.versionId, held.versionId)
    assert.strictEqual(read.source, 'cli')
    assert.strictEqual(read.cliVersion, '0.166.0')
    assert.strictEqual(codexModels(read.raw as unknown[]).length, 10)
    assert.deepEqual(events, ['#2 open', '#2 model/list', '#2 closed'])
  })

  test('a sign-in change waits for a running catalogue read to stop and reap', async (t) => {
    const store = await signins(t, 'codex-catalog-stop-')
    const version = await signedIn(store)
    const events: string[] = []
    let release!: () => void
    const hold = new Promise<void>((resolve) => (release = resolve))
    const account = new CodexAccount(store, recordingRpc(events, hold))
    const reading = account.readModels(AbortSignal.timeout(5000), version)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(events, ['#1 open', '#1 model/list'])
    const starting = account.action('start_sign_in_hold', undefined, owner)
    const failed = await reading.then(
      () => undefined,
      (error: unknown) => error,
    )
    assert.ok(failed instanceof CatalogReadError)
    await starting
    release()
    // The read's process was reaped before the sign-in change opened its own.
    assert.ok(events.indexOf('#1 closed') < events.indexOf('#2 open'), events.join(', '))
    assert.ok(events.includes('#2 account/login/start'), events.join(', '))
    assert.strictEqual(await defaultVersion(store), version)
    await account.action('cancel_sign_in_hold', id, owner)
  })

  test('an interrupted completion makes no version and leaves the catalogue identity as it was', async (t) => {
    const store = await signins(t, 'codex-catalog-order-')
    const account = new CodexAccount(store, recordingRpc([]))
    await account.action('start_sign_in_hold', undefined, owner)
    const staging = (await readdir(store.directory)).filter((name) => name.startsWith('.incoming-'))
    assert.strictEqual(staging.length, 1)
    // The version's rename fails, as a stop between the two steps would leave it.
    const reserved = staging[0]!.slice('.incoming-'.length)
    await mkdir(join(store.path(reserved), 'in-the-way'), { recursive: true })
    const before = await defaultVersion(store)
    await expect(account.action('poll_sign_in_hold', id, owner)).rejects.toThrow()
    assert.strictEqual(await defaultVersion(store), before)
    assert.deepEqual((await store.list()).versions, [])
  })

  test('a read asked for after its request ended, or racing a sign-in change, starts no app-server', async (t) => {
    const store = await signins(t, 'codex-catalog-race-')
    const version = await signedIn(store)
    const events: string[] = []
    const account = new CodexAccount(store, recordingRpc(events))
    await expect(account.readModels(AbortSignal.abort(), version)).rejects.toThrow(CatalogReadError)
    assert.strictEqual(events.length, 0)

    // The sign-in starts while the read is still checking that its version exists.
    const reading = account.readModels(AbortSignal.timeout(5000), version)
    const starting = account.action('start_sign_in_hold', undefined, owner)
    await expect(reading).rejects.toThrow(CatalogReadError)
    await starting
    assert.ok(!events.some((event) => event.endsWith('model/list')), events.join(', '))
    // The only app-server opened was the sign-in's.
    assert.deepEqual(
      events.filter((event) => event.endsWith(' open')),
      ['#1 open'],
    )
    assert.ok(events.includes('#1 account/login/start'), events.join(', '))
    await account.action('cancel_sign_in_hold', id, owner)
  })
})
