// Codex threads outlive the sign-in they started under (design decision 7): the turn keeper binds
// the durable thread store over the thread paths of the fixed `CODEX_HOME`, so replacing the
// sign-in version, and deleting the old one, leaves every thread resumable. Here a symbolic link
// stands in for the keeper's bind mount (`container-specs.mjs` `versionMounts`).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FIXTURES } from '#test/support/paths.ts'
import { VersionStore } from '#/agents/shared-vm/credential-versions.ts'
import { describe } from 'node:test'

describe('shared-vm-codex-threads', () => {
  const FAKE = join(FIXTURES, 'session-agent.cjs')

  /** Sends one request to the fake app-server running with `home` as `CODEX_HOME`, and answers it. */
  async function appServer(
    home: string,
    method: string,
    params: Record<string, unknown>,
    key?: string,
  ) {
    const child = spawn(process.execPath, [FAKE, 'app-server'], {
      cwd: home,
      env: { PATH: process.env.PATH, CODEX_HOME: home, OPENAI_API_KEY: key },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: child.stdout })
    child.stdin.write(JSON.stringify({ id: 1, method, params }) + '\n')
    for await (const line of lines) {
      const frame = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown }
      if (frame.id === 1) {
        child.kill()
        await once(child, 'exit')
        return frame
      }
    }
    throw new Error('no answer')
  }

  async function scratch(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'codex-threads-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  /** Mounts a sign-in version at the fixed home: its own files, and the thread store if given. */
  async function mountVersion(home: string, account: string, threads?: string) {
    await rm(home, { recursive: true, force: true })
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'auth.json'), JSON.stringify({ account }))
    if (threads) {
      await mkdir(join(threads, 'sessions'), { recursive: true })
      await symlink(join(threads, 'sessions'), join(home, 'sessions'))
    }
  }

  function threadIdOf(frame: { result?: unknown }) {
    const thread = (frame.result as { thread?: { id?: unknown } } | undefined)?.thread
    assert.equal(typeof thread?.id, 'string', JSON.stringify(frame))
    return thread!.id as string
  }

  test('a thread resumes after its sign-in version is replaced and the old one deleted', async (t) => {
    const root = await scratch(t)
    const home = join(root, 'account')
    const threads = join(root, 'codex-threads', 'subscription')
    await mountVersion(home, 'version-a', threads)
    const threadId = threadIdOf(await appServer(home, 'thread/start', {}))
    // Version A is deleted, and version B mounted at the same home with the same thread store.
    await mountVersion(home, 'version-b', threads)
    const resumed = await appServer(home, 'thread/resume', { threadId })
    assert.equal(resumed.error, undefined, JSON.stringify(resumed))
  })

  test('a key thread resumes in the same home after rotation and deletion', async (t) => {
    const root = await scratch(t)
    const keys = new VersionStore(join(root, 'codex-versions', 'key'))
    const home = join(root, 'codex-threads', 'api_key')
    await mkdir(home, { recursive: true })
    const first = await keys.createSecret({
      secret: 'fixture-a',
      checked: 'provider',
      modelCount: 1,
    })
    const threadId = threadIdOf(
      await appServer(home, 'thread/start', {}, await keys.readSecret(first)),
    )
    const second = await keys.createSecret({
      secret: 'fixture-b',
      checked: 'provider',
      modelCount: 1,
    })
    await keys.remove(first)
    assert.equal(await keys.readSecret(first), undefined)
    const resumed = await appServer(
      home,
      'thread/resume',
      { threadId },
      await keys.readSecret(second),
    )
    assert.equal(resumed.error, undefined)
    assert.equal(threadIdOf(resumed), threadId)
  })

  test('without the thread store, the same replacement loses the thread', async (t) => {
    const root = await scratch(t)
    const home = join(root, 'account')
    await mountVersion(home, 'version-a')
    const threadId = threadIdOf(await appServer(home, 'thread/start', {}))
    await mountVersion(home, 'version-b')
    const resumed = await appServer(home, 'thread/resume', { threadId })
    assert.ok(resumed.error, 'a thread kept in the version itself is gone with it')
  })
})
