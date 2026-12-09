import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Server } from 'node:net'
import { pairedCertificates } from './support/vm-pairing.ts'
import { startCredentialProcess } from '#/agents/shared-vm/credential-process.ts'
import { CLAUDE_STORE_FILENAME } from '#/agents/shared-vm/claude-credential.ts'

async function scratch(t: TestContext) {
  // Short: a Unix socket path is limited to about 100 bytes.
  const root = await mkdtemp(join(tmpdir(), 'cp-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function closeAll(servers: Server[]) {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
}

for (const provider of ['claude', 'codex'] as const) {
  test(`the ${provider} credential process serves only its paired Unix sockets, no management listener`, async (t) => {
    const root = await scratch(t)
    await pairedCertificates(root)
    // The container mounts the store directory; the process creates the store in it.
    await mkdir(join(root, 'store'))
    const paths = {
      claudeStore: join(root, 'store'),
      codexState: join(root, 'codex'),
      pairDirectory: join(root, 'bench-guest'),
      statusSocket: join(root, 's', 's.sock'),
      commandSocket: join(root, 'c', 'c.sock'),
      catalogSocket: join(root, 'm', 'm.sock'),
    }
    const servers = await startCredentialProcess(provider, paths, async () => undefined)
    t.after(() => closeAll(servers))

    const addresses = servers.map((server) => server.address())
    const expected = [paths.statusSocket, paths.commandSocket]
    if (provider === 'codex') {
      expected.push(paths.catalogSocket)
    }
    // Every listener is a Unix socket for the coordinator: nothing listens on a TCP port, so no
    // browser can reach `/personal-runner/claude` or `/personal-runner/codex`.
    assert.deepEqual(addresses, expected)
    if (provider === 'claude') {
      // The status read opens the store read-only, so the process creates it first.
      assert.ok((await stat(join(paths.claudeStore, CLAUDE_STORE_FILENAME))).isFile())
    }
  })
}

test('a credential process without its pairing serves nothing', async (t) => {
  const root = await scratch(t)
  await mkdir(join(root, 'store'))
  const servers = await startCredentialProcess(
    'claude',
    {
      claudeStore: join(root, 'store'),
      codexState: join(root, 'codex'),
      pairDirectory: join(root, 'missing'),
      statusSocket: join(root, 's.sock'),
      commandSocket: join(root, 'c.sock'),
      catalogSocket: join(root, 'm.sock'),
    },
    async () => undefined,
  )
  assert.deepEqual(servers, [])
})
