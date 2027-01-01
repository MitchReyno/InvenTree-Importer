import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { accessChecks } from '#/access/checks.service.ts'
import { ownerBinding, type AccessContext } from '#/access/context.ts'
import { signInGate } from '#/access/gate.ts'
import { sessionKeys } from '#/access/keys.ts'
import { neededRoles } from '#/access/manifest.ts'
import { identityProvider } from '#/access/provider.ts'
import { registerAccess } from '#/access/routes.ts'
import { CALLBACK_PATH } from '#/access/sign-in.service.ts'
import { TEST_CLIENT, testIssuer } from './test-issuer.ts'
import type { DevConfig } from '#/config.ts'

/** Sign-in mode for the fixture: its issuer, gate and the owner's browser. */
export async function manualSignIn(config: DevConfig, pool: Pool) {
  const redirectUris: string[] = []
  const publicOrigins: string[] = []
  const issuer = await testIssuer({ redirectUris })
  const settings = {
    issuer: issuer.issuer,
    clientId: TEST_CLIENT.id,
    ownerUserId: '7',
    publicOrigins,
  }
  const keys = sessionKeys(randomBytes(32))
  let cookie = ''

  function serve() {
    const context: AccessContext = {
      pool,
      provider: identityProvider({ ...settings, clientSecret: TEST_CLIENT.secret }),
      keys,
      publicOrigins,
      owner: ownerBinding(settings, config),
    }
    const checks = accessChecks(context, neededRoles(true))
    const gate = signInGate(context, checks)
    const register = (app: FastifyInstance) => registerAccess(app, context, gate, checks)
    return { gate, register }
  }

  async function signIn() {
    // The port is known only once the app listens.
    publicOrigins.splice(0, publicOrigins.length, config.origin)
    redirectUris.splice(0, redirectUris.length, `${config.origin}${CALLBACK_PATH}`)
    const started = await fetch(`${config.origin}/api/v1/session/sign-in`, {
      method: 'POST',
      headers: { origin: config.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ return_path: '/' }),
    })
    const login = started.headers.getSetCookie()[0]!.split(';')[0]!
    const { authorization_url: address } = (await started.json()) as { authorization_url: string }
    const returned = await fetch(issuer.approve(address, 7), {
      headers: { cookie: login },
      redirect: 'manual',
    })
    cookie = returned.headers.getSetCookie()[0]!.split(';')[0]!
  }

  return { issuer, serve, signIn, headers: () => ({ cookie }) }
}
