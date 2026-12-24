import { afterAll, assert, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { TEST_CLIENT, testIssuer, type TestIssuer } from '#test/support/test-issuer.ts'
import { identityProvider } from './provider.ts'

useSystemClock()

describe('identity provider', () => {
  const redirectUri = 'http://127.0.0.1:4310/api/v1/session/callback'
  const login = { state: 's'.repeat(43), nonce: 'n'.repeat(43), verifier: 'v'.repeat(43) }
  const limit = new AbortController().signal
  let issuer: TestIssuer
  beforeAll(async () => {
    issuer = await testIssuer({ redirectUris: [redirectUri] })
  })
  afterAll(() => issuer.close())
  beforeEach(() => {
    delete issuer.faults.intercept
    delete issuer.faults.discovery
  })

  const provider = (clientSecret = TEST_CLIENT.secret) =>
    identityProvider({ issuer: issuer.issuer, clientId: TEST_CLIENT.id, clientSecret })
  const signIn = async (from = provider()) =>
    from.exchange(issuer.approve(await from.authorizationUrl(login, redirectUri), 7), login, limit)

  test('a code becomes tokens that InvenTree says belong to the same user', async () => {
    const from = provider()
    const { tokens, subject } = await signIn(from)
    assert.strictEqual(subject, '7')
    assert.strictEqual(await from.userId(tokens.accessToken), '7')
    const hours = (tokens.expiresAt.getTime() - Date.now()) / 3_600_000
    assert.closeTo(hours, 10, 0.1)
  })

  test('a wrong verifier, state or client secret is refused, with only a fixed reason', async () => {
    const from = provider()
    const address = await from.authorizationUrl(login, redirectUri)
    const attempts = await Promise.allSettled([
      from.exchange(issuer.approve(address, 7), { ...login, verifier: 'w'.repeat(43) }, limit),
      from.exchange(issuer.approve(address, 7), { ...login, state: 'other' }, limit),
      signIn(provider('wrong-secret')),
    ])
    for (const attempt of attempts) {
      assert(attempt.status === 'rejected')
      expect(attempt.reason).toMatchObject({ code: 'provider_refused' })
      assert.isUndefined((attempt.reason as Error).cause)
    }
  })

  test('a refresh says whether its token was used, refused, unsent or in doubt', async () => {
    const from = provider()
    const { tokens } = await signIn(from)
    const refresh = await from.prepareRefresh()
    const first = await refresh(tokens.refreshToken)
    assert(first.kind === 'refreshed')
    assert.notStrictEqual(first.tokens.refreshToken, tokens.refreshToken)
    assert.deepStrictEqual(await refresh(tokens.refreshToken), { kind: 'refused' })
    const wrongSecret = await provider('wrong-secret').prepareRefresh()
    assert.deepStrictEqual(await wrongSecret(first.tokens.refreshToken), {
      kind: 'unspent',
      reason: 'client_refused',
    })
    for (const fail of [
      (res: { writeHead(status: number): { end(body: string): unknown } }) =>
        res.writeHead(429).end('{"error":"rate_limited"}'),
      (res: { destroy(): unknown }) => res.destroy(),
      (res: { writeHead(status: number): { end(body: string): unknown } }) =>
        res.writeHead(503).end('{"error":"temporarily_unavailable"}'),
    ]) {
      issuer.faults.intercept = (_path, res) => {
        fail(res)
        return true
      }
      assert.deepStrictEqual(await refresh(first.tokens.refreshToken), { kind: 'unknown' })
    }
  })

  test('a refresh makes one request, so nothing after its answer can lose the new pair', async () => {
    const from = provider()
    const { tokens } = await signIn(from)
    const refresh = await from.prepareRefresh()
    const before = issuer.requests.length
    issuer.faults.intercept = (path, res) => {
      if (path === '/o/token/') {
        return false
      }
      res.destroy()
      return true
    }
    assert.strictEqual((await refresh(tokens.refreshToken)).kind, 'refreshed')
    assert.deepStrictEqual(
      issuer.requests.slice(before).map(({ path }) => path),
      ['/o/token/'],
    )
  })

  test('an unreachable network counts as unsent only while connecting', async () => {
    const from = provider()
    const refresh = await from.prepareRefresh()
    const failure = (syscall: string) =>
      Object.assign(new Error('unreachable'), { code: 'EHOSTUNREACH', syscall })
    const joined = Object.assign(new AggregateError([failure('connect')]), { code: 'EHOSTUNREACH' })
    for (const [cause, expected] of [
      [failure('connect'), { kind: 'unspent', reason: 'EHOSTUNREACH' }],
      [joined, { kind: 'unspent', reason: 'EHOSTUNREACH' }],
      [failure('read'), { kind: 'unknown' }],
      [failure('write'), { kind: 'unknown' }],
    ] as const) {
      const fetching = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(new TypeError('fetch failed', { cause }))
      const outcome = await refresh('unspent-refresh-token')
      assert.strictEqual(fetching.mock.calls.length, 1)
      fetching.mockRestore()
      assert.deepStrictEqual(outcome, expected)
    }
  })

  test('only a full answer gives roles, and only a gateway error or no answer is an outage', async () => {
    const from = provider()
    const { tokens } = await signIn(from)
    const answer = await from.roles(tokens.accessToken, limit)
    assert(answer.kind === 'roles')
    assert.isTrue(answer.roles.get('stock')?.has('change'))

    const tooLarge = 'x'.repeat(70 * 1024)
    for (const [status, body, kind] of [
      [401, '{}', 'rejected'],
      [403, tooLarge, 'unusable'],
      [500, tooLarge, 'unusable'],
      [200, tooLarge, 'unusable'],
      [200, '{"roles"', 'unusable'],
      [503, '{}', 'unreachable'],
    ] as const) {
      issuer.faults.intercept = (_path, res) => {
        res.writeHead(status, { 'content-type': 'application/json' }).end(body)
        return true
      }
      assert.deepStrictEqual(await from.roles(tokens.accessToken, limit), { kind }, String(status))
    }
    issuer.faults.intercept = (_path, res) => {
      res.destroy()
      return true
    }
    assert.deepStrictEqual(await from.roles(tokens.accessToken, limit), { kind: 'unreachable' })
  })

  test('discovery is tried again after a failure, and then only once', async () => {
    const from = provider()
    issuer.faults.intercept = (_path, res) => {
      res.writeHead(502).end()
      return true
    }
    await expect(from.authorizationUrl(login, redirectUri)).rejects.toMatchObject({
      code: 'provider_unreachable',
    })
    delete issuer.faults.intercept
    const before = issuer.requests.length
    await from.authorizationUrl(login, redirectUri)
    await from.authorizationUrl(login, redirectUri)
    assert.strictEqual(issuer.requests.length - before, 1)
  })

  test('another issuer’s document, or an endpoint on another server, is not used', async () => {
    for (const changes of [
      { issuer: 'https://elsewhere.example/o' },
      { token_endpoint: 'https://elsewhere.example/token' },
      { revocation_endpoint: 'https://elsewhere.example/revoke' },
    ]) {
      issuer.faults.discovery = (document) => ({ ...document, ...changes })
      await expect(
        provider().authorizationUrl(login, redirectUri),
        JSON.stringify(changes),
      ).rejects.toMatchObject({ name: 'Error' })
    }
  })
})
