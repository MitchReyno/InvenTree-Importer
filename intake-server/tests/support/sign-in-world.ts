import { randomBytes, randomUUID } from 'node:crypto'
import { accessChecks } from '#/access/checks.service.ts'
import { serverBinding, type AccessContext } from '#/access/context.ts'
import { signInGate } from '#/access/gate.ts'
import { grantAccess } from '#/access/grants.ts'
import { sessionKeys } from '#/access/keys.ts'
import { neededRoles } from '#/access/manifest.ts'
import { identityProvider } from '#/access/provider.ts'
import { registerAccess } from '#/access/routes.ts'
import type { SignInSettings } from '#/access/settings.ts'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { database } from '#/db/database.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { isolatedDatabase, logTestRole, seedAuthority } from './database.ts'
import { TEST_CLIENT, testIssuer } from './test-issuer.ts'

export const OWN_ORIGIN = 'http://127.0.0.1:4310'
export const TAILNET_ORIGIN = 'https://bench.tailnet.example'
export const OWNER_ID = 7
export const OTHER_USER_ID = 8

/** The app in sign-in mode on its own database and restricted role, with a test issuer. */
export async function signInWorld() {
  const db = await isolatedDatabase()
  const identity = await seedAuthority(db.pool)
  const role = `intake_${randomUUID().replaceAll('-', '')}`
  const password = randomUUID()
  logTestRole(role)
  await db.pool.query(
    `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
  )
  await grantFoundation(db.pool, role)
  await grantAccess(db.pool, role)
  const url = new URL(db.url)
  url.username = role
  url.password = password
  const web = database(url.toString(), 2)
  const issuer = await testIssuer({
    redirectUris: [OWN_ORIGIN, TAILNET_ORIGIN].map((origin) => `${origin}/api/v1/session/callback`),
  })
  const config = devConfig({
    INTAKE_DEV_API_KEY: 'fake-test-key-only',
    INTAKE_CREDENTIAL_REF: 'fixture-v1',
    INTAKE_ACTOR_ID: identity.actor,
    INTAKE_TARGET_ID: identity.target,
    INTAKE_TARGET_CONTEXT_ID: identity.context,
  })
  const settings: SignInSettings = {
    issuer: issuer.issuer,
    clientId: TEST_CLIENT.id,
    publicOrigins: [OWN_ORIGIN, TAILNET_ORIGIN],
  }
  const keySecret = randomBytes(32)
  const apps: { close(): Promise<unknown> }[] = []

  function context(changes: Partial<SignInSettings> = {}, secret = keySecret): AccessContext {
    const used = { ...settings, ...changes }
    return {
      pool: web.pool,
      provider: identityProvider({ ...used, clientSecret: TEST_CLIENT.secret }),
      keys: sessionKeys(secret),
      publicOrigins: used.publicOrigins,
      binding: serverBinding(used, config),
    }
  }

  /** A server process; starting another with changed settings is a restart. */
  function start(access: AccessContext = context()) {
    const checks = accessChecks(access, neededRoles(true))
    const gate = signInGate(access, checks)
    const app = createServer(config, { mediaEnabled: false }, gate)
    registerAccess(app, access, gate, checks)
    app.get('/api/v1/workspace-probe', async () => ({ batch: 'private' }))
    app.post('/api/v1/workspace-probe', async () => ({ batch: 'private' }))
    apps.push(app)
    return app
  }

  return {
    db,
    web,
    issuer,
    config,
    identity,
    context,
    start,
    async dispose() {
      await Promise.all(apps.map((app) => app.close()))
      await issuer.close()
      await web.close()
      await db.pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`)
      await db.dispose()
    },
  }
}

export type SignInWorld = Awaited<ReturnType<typeof signInWorld>>
type App = ReturnType<SignInWorld['start']>

/** A browser at one public origin: keeps cookies as the server sets them. */
export function browser(app: App, publicOrigin = OWN_ORIGIN) {
  const cookies = new Map<string, string>()

  async function send(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: object; csrf?: string; headers?: Record<string, string> } = {},
  ) {
    const reply = await app.inject({
      method,
      url: path,
      headers: {
        host: new URL(OWN_ORIGIN).host,
        ...(method === 'POST' ? { origin: OWN_ORIGIN } : {}),
        ...(publicOrigin === OWN_ORIGIN ? {} : { 'x-intake-public-origin': publicOrigin }),
        ...(cookies.size > 0
          ? { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') }
          : {}),
        ...(options.csrf ? { 'x-intake-csrf': options.csrf } : {}),
        ...options.headers,
      },
      ...(options.body ? { payload: options.body } : {}),
    })
    for (const cookie of reply.cookies) {
      if (cookie.maxAge === 0) {
        cookies.delete(cookie.name)
      } else {
        cookies.set(cookie.name, cookie.value)
      }
    }
    return reply
  }

  return {
    cookies,
    send,
    async bootstrap() {
      const reply = await send('GET', '/api/v1/bootstrap')
      return reply.json() as { status: string; csrf_token: string | null }
    },
    /** Starts a sign-in and returns the InvenTree address. */
    async begin(returnPath = '/') {
      const reply = await send('POST', '/api/v1/session/sign-in', {
        body: { return_path: returnPath },
      })
      return (reply.json() as { authorization_url: string }).authorization_url
    },
    /** Follows InvenTree's redirect back to the app. */
    follow: (callback: URL) => send('GET', `${callback.pathname}${callback.search}`),
  }
}

/** A browser that has signed in, as the owner unless another user is named. */
export async function signedIn(
  world: SignInWorld,
  app: App,
  publicOrigin = OWN_ORIGIN,
  userId = OWNER_ID,
) {
  const tab = browser(app, publicOrigin)
  await tab.follow(world.issuer.approve(await tab.begin(), userId))
  return tab
}
