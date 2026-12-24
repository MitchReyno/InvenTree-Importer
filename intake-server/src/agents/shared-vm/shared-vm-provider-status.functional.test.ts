import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { CodexAccount } from './credentials/codex-login.ts'
import { VersionStore } from './credentials/credential-versions.ts'

useSystemClock()

describe('shared-vm-provider-status', () => {
  async function scratch(t: TestHooks, prefix: string) {
    const root = await mkdtemp(join(tmpdir(), prefix))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return root
  }

  /** The guest's Codex sign-in versions, under `root`. */
  function signins(root: string) {
    return new VersionStore(join(root, 'codex-versions', 'signin'))
  }

  /** A signed-in account: a new sign-in version, made the default. */
  async function signIn(store: VersionStore) {
    const versionId = await store.create(async (home) => writeFile(join(home, 'auth.json'), '{}'), {
      checked: 'provider',
      modelCount: null,
      contentHash: randomUUID(),
    })
    await store.setDefault(versionId)
    return versionId
  }

  async function waitFor(check: () => boolean | Promise<boolean>, what: string, withinMs = 2000) {
    const until = Date.now() + withinMs
    while (Date.now() < until) {
      if (await check()) {
        return
      }
      await delay(10)
    }
    assert.fail('timed out waiting for ' + what)
  }

  /** Reads until no check is running, without asking for another one. */
  async function checked(account: CodexAccount) {
    let status = await account.readStatus()
    await waitFor(
      async () => {
        status = await account.readStatus()
        const running = status.state === 'checking' || ('refreshing' in status && status.refreshing)
        return !running
      },
      'the Codex check',
      10_000,
    )
    return status
  }

  // A stand-in for the Codex app-server, so the real account RPC runs: every request is logged,
  // and `account/read` can be made to hang.
  const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require('node:fs')
// The account process gets a fixed environment: its log and hang switch sit beside its home.
const log = (line) => appendFileSync(process.env.CODEX_HOME + '/../fake.log', line + '\\n')
const hang = existsSync(process.env.CODEX_HOME + '/../hang')
const refuse = existsSync(process.env.CODEX_HOME + '/../refuse')
log('started ' + process.pid)
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    if (message.method) {
      log(message.method + ' ' + JSON.stringify(message.params ?? null))
    }
    if (message.method === 'initialize') {
      process.stdout.write(JSON.stringify({ id: message.id, result: { userAgent: 'bench_intake/0.166.0' } }) + '\\n')
    }
    if (message.method === 'account/read' && refuse) {
      process.stdout.write(JSON.stringify({ id: message.id, error: { code: -32603, message: 'account store locked' } }) + '\\n')
    }
    if (message.method === 'account/read' && !hang && !refuse) {
      process.stdout.write(JSON.stringify({ id: message.id, result: { account: { type: 'chatgpt', email: 'operator@example.com', planType: 'plus' } } }) + '\\n')
    }
  }
})
`

  /** Puts the fake `codex` on PATH for this test; `codexText` may replace the app-server. */
  async function fakeCodexBin(t: TestHooks, root: string, codexText = FAKE_CODEX) {
    const bin = join(root, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), codexText)
    await chmod(join(bin, 'codex'), 0o755)
    const savedPath = process.env.PATH
    process.env.PATH = bin + ':' + process.env.PATH
    testCleanup(t).after(() => {
      process.env.PATH = savedPath
    })
  }

  async function pidsStarted(log: string) {
    const text = await readFile(log, 'utf8')
    return [...text.matchAll(/started (\d+)/g)].map((match) => Number(match[1]))
  }

  function gone(pid: number) {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }

  test('the real Codex account RPC reads without a refresh, and a check past its timeout is reaped', async (t) => {
    const root = await scratch(t, 'codex-status-rpc-')
    await fakeCodexBin(t, root)
    // The fake's log and hang switch sit beside the version's home, in the store's directory.
    const store = signins(root)
    await signIn(store)
    const state = store.directory
    const log = join(state, 'fake.log')
    await writeFile(log, '')
    // Long enough for the fake app-server to start under load.
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 0 },
    })
    const status = await checked(account)
    assert.strictEqual(status.state, 'signed_in')
    const lines = (await readFile(log, 'utf8')).trim().split('\n')
    assert.ok(lines.includes('account/read {"refreshToken":false}'))
    assert.deepEqual(
      lines.filter((line) => line.startsWith('account/') && !line.startsWith('account/read')),
      [],
    )
    assert.ok(!JSON.stringify(status).includes('operator@example.com'))

    // A forced check that hangs is stopped at its timeout, and its process is gone; the last
    // result stays, with the time it was checked.
    await writeFile(join(state, 'hang'), '')
    await writeFile(log, '')
    const forced = await account.readStatus(true)
    assert.ok(forced.state === 'signed_in' && forced.refreshing)
    await waitFor(async () => (await readFile(log, 'utf8')).includes('account/read'), 'the hang')
    const [pid] = await pidsStarted(log)
    await waitFor(() => gone(pid), 'the hanging check to be reaped', 10_000)
    const kept = await checked(account)
    assert.ok(kept.state === 'signed_in' && status.state === 'signed_in')
    assert.ok(kept.ageMs > status.ageMs)
  })

  test("the real Codex account RPC keeps the app-server's error reply in the check's record", async (t) => {
    const root = await scratch(t, 'codex-status-refused-')
    await fakeCodexBin(t, root)
    const store = signins(root)
    await signIn(store)
    await writeFile(join(store.directory, 'refuse'), '')
    const log = captureLogs(t)
    // A long interval, so the failed check isn't started again while the test waits.
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 60_000 },
    })
    await account.readStatus()
    await waitFor(() => log.records.length > 0, 'the failed check', 10_000)
    assert.containSubset(log.records, [
      {
        event: 'codex_account_check_retrying',
        error: {
          cause: {
            message: 'codex_account_unavailable',
            cause: {
              code: 'codex_rpc_error',
              context: {
                method: 'account/read',
                rpc_error: '{"code":-32603,"message":"account store locked"}',
              },
            },
          },
        },
      },
    ])
  })

  // The account process ignores SIGTERM, so stopping it needs the SIGKILL that follows.
  const STUBBORN_CODEX_LINE = "process.on('SIGTERM', () => {})"

  test('a first Codex check that times out reads as unknown, its stubborn process killed', async (t) => {
    const root = await scratch(t, 'codex-status-kill-')
    await fakeCodexBin(
      t,
      root,
      FAKE_CODEX.replace("let buffer = ''", STUBBORN_CODEX_LINE + "\nlet buffer = ''"),
    )
    const store = signins(root)
    await signIn(store)
    const state = store.directory
    await writeFile(join(state, 'hang'), '')
    const log = join(state, 'fake.log')
    await writeFile(log, '')
    const account = new CodexAccount(store, undefined, {
      status: { refreshTimeoutMs: 3000, minRefreshIntervalMs: 60_000 },
    })
    assert.deepEqual(await account.readStatus(), { state: 'checking' })
    assert.deepEqual(await checked(account), { state: 'timeout' })
    const pids = await pidsStarted(log)
    assert.strictEqual(pids.length, 1)
    assert.ok(gone(pids[0]))
    // A failed check is retried only after the interval, so repeated reads start nothing.
    assert.deepEqual(await account.readStatus(true), { state: 'timeout' })
    assert.strictEqual((await pidsStarted(log)).length, 1)
  })
})
