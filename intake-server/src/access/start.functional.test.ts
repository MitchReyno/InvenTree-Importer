import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { grantAccess } from '#/access/grants.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import { TEST_CLIENT, testIssuer } from '#test/support/test-issuer.ts'
import { CLIENT_SECRET_FILE } from './secret-files.ts'

useSystemClock()

const { createGateway } = createRequire(import.meta.url)('../../../tooling/dev/tailnet.cjs') as {
  createGateway(options: { publicOrigin: string; loopbackOrigin: string; login: string }): Server
}
const TAILNET = 'https://bench.tailnet.example'
const OWNER_LOGIN = 'owner@example.com'

interface Reply {
  status: number
  cookies: string[]
  location: string | undefined
  value: any
}

/** One browser. `through` is the port it connects to, and `headers` what every request carries. */
function browser(through: () => number, headers: Record<string, string>) {
  let cookie = ''
  return async (path: string, body?: object): Promise<Reply> => {
    const req = request({
      host: '127.0.0.1',
      port: through(),
      path,
      method: body ? 'POST' : 'GET',
      headers: {
        ...headers,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
    })
    req.end(body && JSON.stringify(body))
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res) {
      text += chunk
    }
    const cookies: string[] = res.headers['set-cookie'] ?? []
    // The last one set is the session, once signed in.
    cookie =
      cookies.map((line) => line.split(';')[0]!).find((pair) => !pair.endsWith('=')) ?? cookie
    const json = res.headers['content-type']?.includes('json')
    return {
      status: res.statusCode,
      cookies,
      location: res.headers.location,
      value: json ? JSON.parse(text) : undefined,
    }
  }
}

describe('the web process in sign-in mode', () => {
  test(
    'signs in on loopback and through the tailnet gateway, and an incomplete setup lets nobody in',
    { timeout: 120_000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await manualProcess(
        undefined,
        { entry: 'tests/fixtures/sign-in-web.ts' },
        own,
      )
      await grantAccess(fixture.db.pool, fixture.api.name)
      const { origin } = fixture.config
      const issuer = await testIssuer({
        redirectUris: [origin, TAILNET].map((from) => `${from}/api/v1/session/callback`),
      })
      own(() => issuer.close())
      const secretsDir = await realpath(await mkdtemp(join(tmpdir(), 'bench-sign-in-')))
      own(() => rm(secretsDir, { recursive: true }))
      const secretFile = join(secretsDir, CLIENT_SECRET_FILE)
      await writeFile(secretFile, TEST_CLIENT.secret, { mode: 0o600 })
      const env = {
        INTAKE_ACCESS_MODE: 'inventree-login',
        INTAKE_SIGN_IN_ISSUER: issuer.issuer,
        INTAKE_SIGN_IN_CLIENT_ID: TEST_CLIENT.id,
        INTAKE_OWNER_USER_ID: '7',
        INTAKE_PUBLIC_ORIGINS: TAILNET,
        INTAKE_READ_ORIGIN: new URL(issuer.issuer).origin,
        INTAKE_SECRETS_DIR: secretsDir,
      }
      await fixture.startWeb(env)

      const gateway = createGateway({
        publicOrigin: TAILNET,
        loopbackOrigin: origin,
        login: OWNER_LOGIN,
      })
      gateway.listen(0, '127.0.0.1')
      await once(gateway, 'listening')
      own(async () => {
        gateway.closeAllConnections()
        gateway.close()
      })
      const local = browser(() => Number(new URL(origin).port), {
        host: new URL(origin).host,
        origin,
      })
      const phone = browser(() => (gateway.address() as AddressInfo).port, {
        host: new URL(TAILNET).host,
        origin: TAILNET,
        'tailscale-user-login': OWNER_LOGIN,
        // Forged: the gateway replaces it.
        'x-intake-public-origin': origin,
      })

      const readiness = await local('/api/v1/readiness')
      assert.strictEqual(readiness.status, 200)
      assert.strictEqual(readiness.value.identity, 'inventree_login')
      const published = JSON.stringify(readiness.value)
      for (const hidden of [issuer.issuer, TEST_CLIENT.id, TEST_CLIENT.secret]) {
        assert.notInclude(published, hidden)
      }

      for (const [tab, home] of [
        [local, origin],
        [phone, TAILNET],
      ] as const) {
        assert.strictEqual((await tab('/api/v1/bootstrap')).value.status, 'sign_in_required')
        assert.strictEqual((await tab('/api/v1/batches')).status, 401)
        const started = await tab('/api/v1/session/sign-in', { return_path: '/' })
        assert.strictEqual(started.status, 200, JSON.stringify(started.value))
        const back = issuer.approve(started.value.authorization_url, 7)
        assert.strictEqual(back.origin, home)
        const returned = await tab(`${back.pathname}${back.search}`)
        assert.strictEqual(
          returned.cookies.some((line) => line.includes('Secure')),
          home === TAILNET,
        )
        expect((await tab('/api/v1/bootstrap')).value).toMatchObject({ status: 'configured' })
        assert.strictEqual((await tab('/api/v1/batches')).status, 200)
      }

      // The deployment lets approvals write, so reading alone isn't enough.
      issuer.roles.stock = ['view']
      const again = await local('/api/v1/session/sign-in', { return_path: '/' })
      const denied = issuer.approve(again.value.authorization_url, 7)
      await local(`${denied.pathname}${denied.search}`)
      expect((await local('/api/v1/bootstrap')).value).toMatchObject({
        status: 'access_denied',
        missing_permissions: ['stock.add', 'stock.change'],
      })

      await fixture.stopWeb()
      await rm(secretFile)
      await fixture.startWeb(env)
      assert.strictEqual((await local('/api/v1/bootstrap')).value.status, 'setup_required')
      assert.strictEqual((await local('/api/v1/batches')).status, 503)
      assert.strictEqual((await local('/api/v1/readiness')).status, 503)
    },
  )
})
