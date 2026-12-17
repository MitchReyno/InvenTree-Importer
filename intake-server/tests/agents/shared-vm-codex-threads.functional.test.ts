import { useSystemClock } from '#test/support/clocks.ts'
// Codex threads outlive the sign-in they started under (design decision 7): the turn keeper binds
// the durable thread store over the thread paths of the fixed `CODEX_HOME`, so replacing the
// sign-in version, and deleting the old one, leaves every thread resumable. Here a symbolic link
// stands in for the keeper's bind mount (`container-specs.mjs` `versionMounts`).
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, readFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FIXTURES } from '#test/support/paths.ts'
import { controlledProxy } from '#test/support/vm-hops.ts'
import { nativeTurn } from '#/agents/shared-vm/turns/native-turn.ts'
import { laneManifest, laneTurn, laneContext } from '#test/support/vm-lanes.ts'
import { VersionStore } from '#/agents/shared-vm/credentials/credential-versions.ts'

useSystemClock()

describe('shared-vm-codex-threads', () => {
  const FAKE = join(FIXTURES, 'session-agent.cjs')

  /** Sends one request to the fake app-server running with `home` as `CODEX_HOME`, and answers it. */
  async function appServer(home: string, method: string, params: Record<string, unknown>) {
    const child = spawn(process.execPath, [FAKE, 'app-server'], {
      cwd: home,
      env: { PATH: process.env.PATH, CODEX_HOME: home },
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

  async function scratch(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'codex-threads-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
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
    assert.strictEqual(typeof thread?.id, 'string', JSON.stringify(frame))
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
    assert.strictEqual(resumed.error, undefined, JSON.stringify(resumed))
  })

  for (const provider of ['claude', 'codex'] as const) {
    for (const kind of ['plain', 'tools'] as const) {
      test(
        provider +
          ' uses its proxy on ' +
          kind +
          ' and resumes through the guest after key rotation and deletion',
        async (t) => {
          const root = await scratch(t)
          const { port } = await controlledProxy(t, provider, 'api_key')
          const toolProfile = kind === 'tools'
          const settings = { mode: 'resume-only', tools: ['status'], toolProfile, proxyPort: port }
          const keys = new VersionStore(join(root, provider + '-versions', 'key'))
          const cwd = join(root, 'work')
          const executable = join(root, 'provider.cjs')
          await mkdir(cwd, { mode: 0o700 })
          await mkdir(join(root, 'run'))
          await writeFile(join(cwd, 'fake-session.json'), JSON.stringify(settings))
          await writeFile(executable, '#!/usr/bin/env node\n' + (await readFile(FAKE, 'utf8')))
          await chmod(executable, 0o755)
          const name =
            provider === 'claude' ? 'INTAKE_CLAUDE_EXECUTABLE' : 'INTAKE_CODEX_EXECUTABLE'
          for (const [key, value] of [
            [name, executable],
            ['INTAKE_VM_API_KEY_PROVIDER', provider],
          ]) {
            const previous = process.env[key]
            process.env[key] = value
            testCleanup(t).after(() => {
              if (previous === undefined) delete process.env[key]
              else process.env[key] = previous
            })
          }
          const mount = join(root, 'run/api-key')
          const ephemeral = join(root, 'home/node/.claude')
          let forwarded = false
          async function run(secret: string, resume?: string) {
            await mkdir(ephemeral, { recursive: true })
            const id = await keys.createSecret({ secret, checked: 'provider', modelCount: 1 })
            await symlink(keys.path(id), mount)
            const context = laneContext(laneManifest(provider, kind, 'api_key'), {
              credentialVersion: id,
            })
            let thread: unknown
            await nativeTurn(
              { ...context.value, cwd },
              { ...laneTurn, tools: settings.tools, resume },
              async (body) => {
                forwarded ||= JSON.stringify(body).includes(secret)
                if (body.provider)
                  thread = (body.provider as { providerSessionId: string }).providerSessionId
                return {}
              },
              toolProfile,
              'file',
              root,
              port,
            )
            assert.ok(typeof thread === 'string')
            const saved =
              provider === 'codex'
                ? 'run/codex-api/sessions'
                : 'home/node/sessions/provider/claude-projects'
            assert.strictEqual(await readFile(join(root, saved, thread), 'utf8'), 'transcript')
            await rm(ephemeral, { recursive: true })
            await rm(mount)
            await keys.remove(id)
            assert.strictEqual(await keys.readSecret(id), undefined)
            return thread
          }
          const first = await run('fixture-a')
          assert.strictEqual(await run('fixture-b', first), first)
          if (provider === 'claude') {
            await writeFile(
              join(cwd, 'fake-session.json'),
              JSON.stringify({ ...settings, reflectVersion: true }),
            )
            await expect(run('fixture-version')).rejects.toMatchObject({
              code: 'agent_policy_refused',
            })
            assert.strictEqual(forwarded, false)
            await rm(mount)
          }
          await writeFile(
            join(cwd, 'fake-session.json'),
            JSON.stringify({ ...settings, reflectModel: true }),
          )
          await expect(run('fixture-c')).rejects.toMatchObject({ code: 'agent_protocol_invalid' })
          assert.strictEqual(forwarded, false)
        },
      )
    }
  }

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
