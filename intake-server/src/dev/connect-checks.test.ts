import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterAll, assert, beforeAll, beforeEach, describe, test } from 'vitest'
import { WRITE_ROLES } from '#/access/manifest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { checkAccount, checkAddress, checkClient } from './connect-checks.ts'

useSystemClock()

type Reply = { status?: number; body?: unknown; location?: string }

describe('what connecting asks a server', () => {
  const READER = 'inv-reader'
  const roles = Object.fromEntries(
    ['part', 'part_category', 'stock', 'stock_location', 'purchase_order'].map((ruleset) => [
      ruleset,
      ['view'],
    ]),
  )
  let origin = ''
  let replies: Record<string, Reply> = {}
  let requests: { path: string; authorization: string | undefined; body: string }[] = []

  const discovery = (issuer = `${origin}/o`, endpoints = issuer) => ({
    issuer,
    authorization_endpoint: `${endpoints}/authorize/`,
    token_endpoint: `${endpoints}/token/`,
    jwks_uri: `${endpoints}/.well-known/jwks.json`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
  })

  async function answer(req: IncomingMessage, res: ServerResponse) {
    let body = ''
    for await (const chunk of req) {
      body += String(chunk)
    }
    const path = new URL(req.url!, origin).pathname
    requests.push({ path, authorization: req.headers.authorization, body })
    const reply = replies[path] ?? { status: 404, body: {} }
    res.writeHead(reply.status ?? 200, {
      'content-type': 'application/json',
      ...(reply.location ? { location: reply.location } : {}),
    })
    res.end(JSON.stringify(reply.body ?? {}))
  }

  const server = createServer((req, res) => void answer(req, res))
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))
  beforeEach(() => {
    requests = []
    replies = {
      '/api/': { body: { server: 'InvenTree', version: '1.7.8', apiVersion: 570 } },
      '/o/.well-known/openid-configuration': { body: discovery() },
      '/api/user/me/': { body: { pk: 4, username: 'reader' } },
      '/api/user/me/roles/': { body: { roles } },
    }
  })

  test('an InvenTree with sign-in on is accepted, and is sent no credential', async () => {
    assert.isUndefined(await checkAddress(origin))
    assert.isTrue(requests.every(({ authorization, body }) => !authorization && !body))
  })

  test('a server that hides its version from strangers is accepted', async () => {
    replies['/api/'] = { body: { server: 'InvenTree', version: null } }
    assert.isUndefined(await checkAddress(origin))
  })

  test('each reason nobody could sign in there is told apart', async () => {
    const config = '/o/.well-known/openid-configuration'
    const cases: [string, Record<string, Reply>][] = [
      ['not_inventree', { '/api/': { body: { server: 'Other' } } }],
      ['not_inventree', { '/api/': { status: 302, location: 'https://elsewhere.example/' } }],
      ['too_old', { '/api/': { body: { server: 'InvenTree', version: '1.6.4' } } }],
      ['sign_in_off', { [config]: { status: 302, location: '/web' } }],
      ['address_differs', { [config]: { body: discovery('https://inventree.example/o') } }],
      [
        'sign_in_unusable',
        { [config]: { body: discovery(`${origin}/o`, 'https://elsewhere.example/o') } },
      ],
    ]
    const usual = replies
    for (const [problem, changes] of cases) {
      replies = { ...usual, ...changes }
      assert.strictEqual(await checkAddress(origin), problem, JSON.stringify(changes))
    }
    assert.strictEqual(await checkAddress('http://127.0.0.1:1'), 'unreachable')
  })

  test('a certificate this computer doesn’t trust is named, not called silence', async (t) => {
    const file = (name: string) =>
      readFileSync(
        new URL(`../../tests/fixtures/vm-pairing/a/bench-guest/${name}.pem`, import.meta.url),
      )
    const secure = createTlsServer({ cert: file('cert'), key: file('key') })
    t.onTestFinished(() => void secure.close())
    await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve))
    const { port } = secure.address() as AddressInfo
    assert.strictEqual(await checkAddress(`https://127.0.0.1:${port}`), 'certificate_untrusted')
  })

  test('InvenTree’s complaint about a code never issued says whether the client is right', async () => {
    const client = { clientId: 'bench', clientSecret: 'secret' }
    const check = () => checkClient(origin, client, 'http://127.0.0.1:4330/callback')
    const cases: [Reply, string | undefined][] = [
      [{ status: 400, body: { error: 'invalid_grant' } }, undefined],
      [{ status: 401, body: { error: 'invalid_client' } }, 'client_refused'],
      [{ status: 400, body: { error: 'unauthorized_client' } }, 'client_wrong_kind'],
      [{ status: 500 }, 'unclear'],
      [{ status: 307, location: 'https://elsewhere.example/' }, 'unclear'],
    ]
    for (const [reply, problem] of cases) {
      replies['/o/token/'] = reply
      assert.strictEqual(await check(), problem, JSON.stringify(reply))
    }
    assert.strictEqual(
      await checkClient('http://127.0.0.1:1', client, 'http://127.0.0.1:4330/callback'),
      'unreachable',
    )
  })

  test('a token is checked for who it is and what its role needs', async () => {
    assert.deepStrictEqual(await checkAccount(origin, READER, 'reader'), {
      kind: 'account',
      userId: '4',
      username: 'reader',
      missing: [],
      canBeWritten: true,
    })
    const writer = await checkAccount(origin, READER, 'writer')
    assert.deepInclude(writer, {
      missing: WRITE_ROLES.filter(([, permission]) => permission !== 'view').map((role) =>
        role.join('.'),
      ),
    })
  })

  test('a later release can be read, but not written to until it is supported', async () => {
    replies['/api/'] = { body: { server: 'InvenTree', version: '1.9.0', apiVersion: 700 } }
    assert.deepInclude(await checkAccount(origin, READER, 'reader'), { canBeWritten: false })
  })

  test('an old version hidden from strangers is found with the token', async () => {
    replies['/api/'] = { body: { server: 'InvenTree', version: '1.6.4', apiVersion: 540 } }
    assert.deepStrictEqual(await checkAccount(origin, READER, 'reader'), { kind: 'too_old' })
  })

  test('a refused token and an unreadable answer are told apart', async () => {
    replies['/api/'] = { status: 401 }
    assert.deepStrictEqual(await checkAccount(origin, READER, 'reader'), { kind: 'token_refused' })
    replies['/api/'] = { status: 502 }
    assert.deepStrictEqual(await checkAccount(origin, READER, 'reader'), { kind: 'unreadable' })
  })
})
