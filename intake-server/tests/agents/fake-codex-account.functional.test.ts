// The fake CLI's ChatGPT sign-in, which the VM smoke's Codex turn relies on: signed in only when
// `CODEX_HOME/auth.json` holds ChatGPT tokens, as the real CLI requires.
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FIXTURES } from '#test/support/paths.ts'

describe('fake-codex-account', () => {
  const FAKE = join(FIXTURES, 'session-agent.cjs')

  async function accountOf(auth: string | undefined) {
    const home = await mkdtemp(join(tmpdir(), 'fake-codex-home-'))
    try {
      if (auth !== undefined) {
        await writeFile(join(home, 'auth.json'), auth)
      }
      const child = spawn(process.execPath, [FAKE, 'app-server'], {
        cwd: home,
        env: { PATH: process.env.PATH, CODEX_HOME: home },
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      const lines = createInterface({ input: child.stdout })
      child.stdin.write(JSON.stringify({ id: 1, method: 'account/read', params: {} }) + '\n')
      const [line] = (await once(lines, 'line')) as [string]
      child.kill()
      await once(child, 'exit')
      return (JSON.parse(line) as { result: { account: unknown } }).result.account
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }

  test('the fake reports a ChatGPT account only for an auth file holding its tokens', async () => {
    const jwt = (payload: string, signature = 'inert') =>
      ['{"alg":"none"}', payload, signature]
        .map((part) => Buffer.from(part).toString('base64url'))
        .join('.')
    const tokens = {
      access_token: 'a',
      refresh_token: 'r',
      id_token: jwt('{"sub":"fixture"}'),
      account_id: 'x',
    }
    assert.strictEqual(await accountOf(undefined), null, 'no auth file')
    assert.strictEqual(await accountOf('{"canary":"x"}'), null, 'no tokens')
    assert.strictEqual(await accountOf('not json'), null, 'malformed')
    assert.strictEqual(
      await accountOf(JSON.stringify({ tokens: { ...tokens, refresh_token: undefined } })),
      null,
      'no refresh token',
    )
    for (const [name, idToken] of [
      ['no ID token', undefined],
      ['an ID token that is not a JWT', 'inert'],
      ['a JWT with an empty signature', jwt('{"sub":"fixture"}', '')],
      ['a JWT whose payload is not JSON', jwt('not json')],
      ['a JWT whose payload is not an object', jwt('[1]')],
    ] as const) {
      assert.strictEqual(
        await accountOf(JSON.stringify({ tokens: { ...tokens, id_token: idToken } })),
        null,
        name,
      )
    }
    assert.deepEqual(await accountOf(JSON.stringify({ OPENAI_API_KEY: null, tokens })), {
      type: 'chatgpt',
      email: 'fixture@example.invalid',
    })
  })
})
